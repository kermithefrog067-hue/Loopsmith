/* ============================================================
   instruments.js — sound synthesis
   ------------------------------------------------------------
   Every instrument exposes:
     presets            [{id,name}, ...]
     createChain(ctx,p) -> {input, output}   (per-track tone/amp chain)
     play(ctx, dest, when, ev) -> handle|null
   `ev` = {note:midi | pad:'kick', vel:0..1, dur:seconds|undefined}
   A returned handle has .stop(time) for sustained/held notes.

   Acoustic drums and piano use MODAL SYNTHESIS: a bank of two-pole
   resonators struck by a short excitation pulse, rendered to a buffer
   in JS. That is what a real drum head or piano string actually does,
   and it is why these sound like instruments rather than like beeps.
   ============================================================ */
(function (GB) {
  'use strict';

  const U = GB.util;
  const EPS = U.EPS;
  const mtof = U.midiToFreq;

  function gain(ctx, v) { const g = ctx.createGain(); g.gain.value = v; return g; }
  function filter(ctx, type, freq, Q, gainDb) {
    const f = ctx.createBiquadFilter();
    f.type = type; f.frequency.value = freq;
    if (Q != null) f.Q.value = Q;
    if (gainDb != null) f.gain.value = gainDb;
    return f;
  }
  function chainUp(nodes) {
    for (let i = 0; i < nodes.length - 1; i++) nodes[i].connect(nodes[i + 1]);
    return { input: nodes[0], output: nodes[nodes.length - 1] };
  }
  function shaper(ctx, amount) {
    const ws = ctx.createWaveShaper();
    ws.curve = U.driveCurve(amount);
    ws.oversample = '4x';
    return ws;
  }
  function release(param, t, tau) {
    try { param.cancelAndHoldAtTime(t); }
    catch (e) { try { param.cancelScheduledValues(t); } catch (e2) { } }
    param.setTargetAtTime(0, t, Math.max(0.005, tau));
  }
  function noiseSrc(ctx, when, dur) {
    const s = ctx.createBufferSource();
    s.buffer = U.noise(ctx, 2);
    s.loop = true;
    s.playbackRate.value = U.rand(0.92, 1.08);
    s.start(when, Math.random() * 1.5, dur);
    return s;
  }
  function toBuffer(ctx, data) {
    const b = ctx.createBuffer(1, data.length, ctx.sampleRate);
    b.getChannelData(0).set(data);
    return b;
  }

  const inst = GB.inst = {};

  /* ============================================================
     MODAL RENDERER
     ------------------------------------------------------------
     out[n] = Σ_modes  resonator_i( excitation )[n]  +  noise layer

     Each mode is a two-pole resonator whose pole radius sets the
     decay time and whose angle sets the frequency. A frequency bend
     (recomputed every 32 samples) reproduces the pitch drop you hear
     when a struck drum head loses tension.
     ============================================================ */
  function renderModal(sr, spec) {
    const dur = spec.dur;
    const N = Math.ceil(sr * dur);
    const out = new Float32Array(N);
    const rnd = U.lcg(spec.seed || 1);

    /* ---- excitation: a raised-cosine force pulse, optionally noisy.
       A hammer or beater is a smooth bump; a stick on a head is
       broadband. `nz` blends between the two. ---- */
    const eMs = spec.exc.ms || 2;
    const eN = Math.max(2, Math.round(sr * eMs / 1000));
    const exc = new Float32Array(Math.min(N, eN + 2));
    const nz = spec.exc.nz == null ? 1 : spec.exc.nz;
    const lpA = spec.exc.lp == null ? 0.6 : spec.exc.lp;
    let lp = 0;
    for (let i = 0; i < exc.length && i < eN; i++) {
      const w = rnd() * 2 - 1;
      lp += (w - lp) * lpA;
      const win = 0.5 - 0.5 * Math.cos(2 * Math.PI * (i + 0.5) / eN);
      exc[i] = ((1 - nz) * win + nz * lp * win);
    }
    const excN = exc.length;

    /* ---- modal bank ---- */
    const f0 = spec.f0 || 1;
    const bend = spec.bend || 0;
    const bTau = spec.bendTau || 0.02;
    const BLK = 32;
    const nyq = sr * 0.47;

    for (let mi = 0; mi < spec.modes.length; mi++) {
      const m = spec.modes[mi];
      const fBase = m[0] * f0;
      const g = m[1];
      const dec = m[2];
      if (fBase > nyq || dec <= 0) continue;
      const r = Math.pow(10, -3 / (dec * sr));
      const r2 = r * r;
      // A two-pole resonator's impulse response peaks at 1/sin(w), which
      // buries every partial above the first. `ampNorm` cancels that so the
      // gains written in a spec are the gains you actually hear — the piano
      // needs it; the drums are voiced against the raw response.
      const gn = spec.ampNorm ? Math.sin(2 * Math.PI * fBase / sr) : 1;
      let y1 = 0, y2 = 0, n = 0;
      const stop = Math.min(N, Math.ceil(sr * Math.min(dur, dec * 1.25 + 0.05)));
      while (n < stop) {
        const f = bend ? fBase * (1 + bend * Math.exp(-(n / sr) / bTau)) : fBase;
        if (f >= nyq) { n += BLK; continue; }
        const c = 2 * r * Math.cos(2 * Math.PI * f / sr);
        const end = Math.min(stop, n + BLK);
        for (; n < end; n++) {
          const y = c * y1 - r2 * y2 + (n < excN ? exc[n] : 0);
          y2 = y1; y1 = y;
          out[n] += g * gn * y;
        }
      }
    }

    /* ---- broadband layer: snare wires, stick noise, cymbal wash ---- */
    if (spec.noise) {
      const q = spec.noise;
      const lpC = 1 - Math.exp(-2 * Math.PI * (q.lp || 8000) / sr);
      const hpC = 1 - Math.exp(-2 * Math.PI * (q.hp || 200) / sr);
      const l1 = q.l1 == null ? 1 : q.l1, d1 = q.d1 || 0.05;
      const l2 = q.l2 == null ? 0 : q.l2, d2 = q.d2 || 0.2;
      const atk = Math.max(1, Math.round(sr * (q.a || 0.001)));
      let s1 = 0, s2 = 0;
      const stop = Math.min(N, Math.ceil(sr * (Math.max(d1, d2) * 7 + 0.02)));
      for (let n = 0; n < stop; n++) {
        const w = rnd() * 2 - 1;
        s1 += (w - s1) * lpC;          // lowpass
        s2 += (s1 - s2) * hpC;         // its complement is the highpass
        const t = n / sr;
        const env = (n < atk ? n / atk : 1) *
          (l1 * Math.exp(-t / d1) + l2 * Math.exp(-t / d2));
        out[n] += (s1 - s2) * env * q.g;
      }
    }

    /* ---- normalise, then apply the intended level ---- */
    let peak = 1e-9;
    for (let i = 0; i < N; i++) { const a = Math.abs(out[i]); if (a > peak) peak = a; }
    const k = (spec.level == null ? 0.9 : spec.level) / peak;
    for (let i = 0; i < N; i++) out[i] *= k;

    const fade = Math.min(600, N);
    for (let i = 0; i < fade; i++) out[N - fade + i] *= 1 - i / fade;
    return out;
  }
  GB.renderModal = renderModal;   // the piano still uses it

  /* ============================================================
     1. DRUM KIT
     ============================================================ */
  const DRUM_PADS = [
    { id: 'crash', name: 'Crash', key: '1' },
    { id: 'ride', name: 'Ride', key: '2' },
    { id: 'cowbell', name: 'Cowbell', key: '3' },
    { id: 'rim', name: 'Rimshot', key: '4' },
    { id: 'tomlo', name: 'Floor Tom', key: 'q' },
    { id: 'tommid', name: 'Mid Tom', key: 'w' },
    { id: 'tomhi', name: 'Rack Tom', key: 'e' },
    { id: 'clap', name: 'Clap', key: 'r' },
    { id: 'kick', name: 'Kick', key: 'a' },
    { id: 'snare', name: 'Snare', key: 's' },
    { id: 'hhc', name: 'Hat Closed', key: 'd' },
    { id: 'hho', name: 'Hat Open', key: 'f' },
    { id: 'kick2', name: 'Sub Kick', key: 'z' },
    { id: 'stick', name: 'Side Stick', key: 'x' },
    { id: 'shaker', name: 'Shaker', key: 'c' },
    { id: 'tamb', name: 'Tambourine', key: 'v' }
  ];

  /* ============================================================
     DRUM VOICE RENDERER
     ------------------------------------------------------------
     A modal bank alone rings; a real drum HITS. Decomposed, every
     acoustic drum sound is three things, and this renders them as
     three separate layers:

       tones  — the pitched body: a few partials, each with its own
                pitch envelope (heads drop in pitch as they relax)
       noise  — white noise through a real filter chain: snare wires,
                stick contact, cymbal wash
       metal  — for cymbals and hats: dense inharmonic resonators
                driven by a short noise burst, not by an impulse, so
                they wash instead of ping

     Filters are RBJ biquads run per sample in JS, which is what lets
     the noise layers be shaped like a recording rather than like a
     hiss with a volume envelope on it.
     ============================================================ */

  /* RBJ cookbook biquad, direct form 1; returns the per-sample filter */
  function bq(sr, type, f, q) {
    const w = 2 * Math.PI * Math.min(f, sr * 0.45) / sr;
    const cw = Math.cos(w), sw = Math.sin(w), al = sw / (2 * (q || 0.707));
    let b0, b1, b2;
    if (type === 'hp') { b0 = (1 + cw) / 2; b1 = -(1 + cw); b2 = b0; }
    else if (type === 'bp') { b0 = al; b1 = 0; b2 = -al; }
    else { b0 = (1 - cw) / 2; b1 = 1 - cw; b2 = b0; }        // 'lp'
    const a0 = 1 + al, a1 = -2 * cw, a2 = 1 - al;
    const c0 = b0 / a0, c1 = b1 / a0, c2 = b2 / a0, d1 = a1 / a0, d2 = a2 / a0;
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    return x => {
      const y = c0 * x + c1 * x1 + c2 * x2 - d1 * y1 - d2 * y2;
      x2 = x1; x1 = x; y2 = y1; y1 = y;
      return y;
    };
  }

  /* sum of exponentials: a real decay is never a single slope */
  function envAt(t, segs) {
    let e = 0;
    for (let i = 0; i < segs.length; i++) e += segs[i][0] * Math.exp(-t / segs[i][1]);
    return e;
  }

  function addTone(out, sr, L) {
    const dec = L.dec;
    const stop = Math.min(out.length, Math.ceil(sr * dec * 7));
    const fEnd = L.fEnd == null ? L.f : L.fEnd;
    const tau = L.bendTau || 0.02;
    const atk = L.a || 0.0004;
    const dr = L.drive || 0;
    const k = dr ? 1 / Math.tanh(1 + dr) : 1;
    let ph = L.phase || 0;
    for (let n = 0; n < stop; n++) {
      const t = n / sr;
      ph += 2 * Math.PI * (fEnd + (L.f - fEnd) * Math.exp(-t / tau)) / sr;
      let s = Math.sin(ph);
      if (dr) s = Math.tanh(s * (1 + dr)) * k;      // a hard-struck head is not a sine
      out[n] += L.g * s * (1 - Math.exp(-t / atk)) * Math.exp(-t / dec);
    }
  }

  function addNoise(out, sr, L, rnd) {
    const chain = (L.f || []).map(f => bq(sr, f[0], f[1], f[2]));
    const segs = L.env;
    const atk = L.a || 0.0004;
    let longest = 0;
    for (let i = 0; i < segs.length; i++) longest = Math.max(longest, segs[i][1]);
    const stop = Math.min(out.length, Math.ceil(sr * (longest * 7 + 0.01)));
    for (let n = 0; n < stop; n++) {
      let x = rnd() * 2 - 1;
      for (let i = 0; i < chain.length; i++) x = chain[i](x);
      const t = n / sr;
      out[n] += L.g * x * envAt(t, segs) * (1 - Math.exp(-t / atk));
    }
  }

  /* Cymbals: a stick does not deliver an impulse to a plate, it
     delivers a few milliseconds of scrape. Driving the resonators
     with that burst is the difference between a wash and a chime. */
  function addMetal(out, sr, L, rnd) {
    const exN = Math.max(4, Math.ceil(sr * (L.exc || 0.004)));
    const ex = new Float32Array(exN);
    for (let i = 0; i < exN; i++) ex[i] = (rnd() * 2 - 1) * Math.exp(-i / (exN * 0.4));
    const nyq = sr * 0.47;
    for (let mi = 0; mi < L.parts.length; mi++) {
      const p = L.parts[mi], f = p[0], dec = p[2];
      if (f >= nyq || dec <= 0) continue;
      const r = Math.pow(10, -3 / (dec * sr));
      const c = 2 * r * Math.cos(2 * Math.PI * f / sr), r2 = r * r;
      const g = p[1] * L.g * Math.sin(2 * Math.PI * f / sr);
      const stop = Math.min(out.length, Math.ceil(sr * (dec * 1.3 + 0.02)));
      let y1 = 0, y2 = 0;
      for (let n = 0; n < stop; n++) {
        const y = c * y1 - r2 * y2 + (n < exN ? ex[n] : 0);
        y2 = y1; y1 = y;
        out[n] += g * y;
      }
    }
  }

  GB.renderDrum = (sr, spec) => renderDrum(sr, spec);
  function renderDrum(sr, spec) {
    const N = Math.ceil(sr * spec.dur);
    const out = new Float32Array(N);
    const rnd = U.lcg(spec.seed || 1);
    (spec.tones || []).forEach(L => addTone(out, sr, L));
    (spec.noises || []).forEach(L => addNoise(out, sr, L, rnd));
    if (spec.metal) addMetal(out, sr, spec.metal, rnd);

    // Bus saturation. Every drum anyone has heard went through a mic
    // preamp and tape or a converter; a little of it glues the layers
    // into one event instead of three stacked sounds.
    const sat = spec.sat || 0;
    let peak = 1e-9;
    for (let i = 0; i < N; i++) { const a = Math.abs(out[i]); if (a > peak) peak = a; }
    if (sat) {
      const k = 1 / Math.tanh(1 + sat);
      for (let i = 0; i < N; i++) out[i] = Math.tanh(out[i] / peak * (1 + sat)) * k * peak;
      peak = 1e-9;
      for (let i = 0; i < N; i++) { const a = Math.abs(out[i]); if (a > peak) peak = a; }
    }
    const g = (spec.level == null ? 0.9 : spec.level) / peak;
    for (let i = 0; i < N; i++) out[i] *= g;

    const fade = Math.min(700, N);
    for (let i = 0; i < fade; i++) out[N - fade + i] *= 1 - i / fade;
    return out;
  }

  /* dense inharmonic partial set for cymbals, hats and jingles */
  function metalParts(count, fmin, fmax, decHi, decLo, seed) {
    const rnd = U.lcg(seed);
    const out = [];
    for (let i = 0; i < count; i++) {
      const u = i / (count - 1);
      const f = fmin * Math.pow(fmax / fmin, u) * (0.84 + 0.32 * rnd());
      const dec = decHi * Math.pow(decLo / decHi, u) * (0.7 + 0.6 * rnd());
      out.push([f, Math.pow(1 - u, 0.5) * (0.4 + 0.6 * rnd()) + 0.08, dec]);
    }
    return out;
  }

  /* Kit character. `synth` kits keep the classic drum-machine
     oscillator recipes, because an 808 really is a synthesiser. */
  /* ============================================================
     THE KITS
     ------------------------------------------------------------
     Five of these play the same recorded drums. That is not a cheat:
     it is what a genre kit is. One room full of drums, and the choices
     an engineer makes around it — which cymbal, how hard the player
     leans in, how much low end survives, how tightly it is squeezed,
     how much room is left in. Metal is that kit gated and scooped with
     a china; jazz is the same kit played at a quarter of the force
     with the room left open.

       map      pad -> which recorded drum plays it
       velBias  how hard this genre hits (picks the recorded layer)
       tune     playback rate; the same shell tensioned differently
       eq       [highpass, presence Hz, presence dB, lowpass]
       comp     [threshold dB, ratio, attack, release]
     ============================================================ */
  const KITS = {
    rock: {
      name: 'Rock Kit ◉', sampled: true, velBias: 1,
      drive: 1.0, eq: [30, 3800, 1.5, 19000], comp: [-16, 3, 0.005, 0.12],
      room: 0.06, punch: 1
    },
    metal: {
      // scooped mids, no room to speak of, a china instead of a crash,
      // and a player who never touches a soft layer
      name: 'Metal Kit ◉', sampled: true, velBias: 1.45, tune: 1.03,
      map: { crash: 'china', tommid: 'tommid2', tomhi: 'tommid', rim: 'rim' },
      trim: { kick: 1.25, snare: 1.05, hhc: 1.5, crash: 0.95 },
      drive: 1.5, eq: [55, 4200, 5, 19000], mid: [700, -4], comp: [-24, 6, 0.002, 0.06],
      room: 0.02, punch: 1.2
    },
    punk: {
      // fast, bright, cheap-sounding on purpose: overheads up, kick
      // thinned out, everything hit flat out
      name: 'Punk Kit ◉', sampled: true, velBias: 1.6, tune: 1.05,
      map: { crash: 'crash2', snare: 'rim' },
      trim: { kick: 0.9, snare: 1.15, hhc: 1.8, crash: 1.3 },
      drive: 2.0, eq: [70, 6000, 4, 17000], comp: [-20, 5, 0.004, 0.09],
      room: 0.14, punch: 1.15
    },
    funk: {
      // ghost notes live or die here, so the touch is light and the
      // compressor is fast enough to pull the quiet strokes up
      name: 'Funk Kit ◉', sampled: true, velBias: 0.8,
      map: { snare: 'snare2', ride: 'ride2', cowbell: 'bell' },
      trim: { kick: 1.05, snare: 1, hhc: 1.9, hho: 1.6 },
      drive: 1.0, eq: [45, 5000, 2.5, 18000], comp: [-26, 7, 0.003, 0.07],
      room: 0.09, punch: 0.95
    },
    jazz: {
      // brushes were not tracked, so this is the quiet end of the same
      // kit: softest layers, ride-led, and the room left wide open
      name: 'Jazz Kit ◉', sampled: true, velBias: 0.5, tune: 0.98,
      map: { crash: 'crash2', ride: 'ride2', snare: 'snare2', cowbell: 'bell' },
      trim: { kick: 0.8, snare: 0.9, ride: 1.5, hhc: 1.4, crash: 0.85 },
      drive: 1.0, eq: [40, 2500, 1, 15000], comp: [-14, 2, 0.01, 0.2],
      room: 0.3, punch: 0.85
    },

    /* the synthesised kits: two characters plus the fallback */
    vintage: {
      name: 'Vintage Kit (synth)', tune: 0.95, decay: 0.8, bright: 0.7,
      drive: 2.4, eq: [28, 3000, 1, 7200], comp: [-16, 3.5, 0.004, 0.12],
      room: 0.26, punch: 1.15
    },
    electro: {
      name: 'Electro Kit (synth)', synth: true,
      drive: 1.1, eq: [24, 4000, 0, 16000], comp: [-16, 3.5, 0.004, 0.12], room: 0.05
    },
    /* not in the preset list — this is what a sampled kit falls back to
       when the files cannot be read, and what voices the five percussion
       pads the session never tracked */
    acoustic: {
      name: 'Acoustic Kit', hidden: true, tune: 1, decay: 1, bright: 1,
      drive: 1.15, eq: [24, 3500, 1, 16000], comp: [-16, 3.5, 0.004, 0.12],
      room: 0.18, punch: 1
    }
  };

  /* --- one voice per pad; `v` is the round-robin variant index ---
     Numbers here are voiced against real kit pitches: a 22" kick sits
     near 50 Hz, a 14" snare batter near 185, toms a fifth apart. */
  function drumSpec(pad, kit, v) {
    const T = kit.tune * (1 + ((v % 3) - 1) * 0.011);   // no two hits are identical
    const D = kit.decay * (1 + ((v % 2) - 0.5) * 0.05);
    const B = kit.bright;
    const seed = 1000 + v * 977;

    switch (pad) {
      case 'kick': return {
        dur: 1.3 * D + 0.2, level: 1.0, seed, sat: 0.5,
        tones: [
          // 120 Hz for a couple of hundredths, then the 47 Hz body
          { f: 125 * T, fEnd: 47 * T, bendTau: 0.014, dec: 0.40 * D, g: 1, drive: 0.4 },
          { f: 230 * T, fEnd: 98 * T, bendTau: 0.007, dec: 0.05, g: 0.16 }
        ],
        noises: [
          // felt beater on coated head: a mid slap, then the port breathing
          { g: 0.42, a: 0.0002, f: [['hp', 800], ['bp', 3000 * B, 0.7]], env: [[1, 0.0032], [0.16, 0.02]] },
          { g: 0.16, a: 0.0004, f: [['bp', 320, 1.1]], env: [[1, 0.014]] }
        ]
      };
      case 'kick2': return {
        dur: 1.9, level: 0.92, seed, sat: 0.35,
        tones: [
          { f: 96 * T, fEnd: 36 * T, bendTau: 0.035, dec: 0.85, g: 1, drive: 0.2 },
          { f: 150 * T, fEnd: 72 * T, bendTau: 0.01, dec: 0.06, g: 0.1 }
        ],
        noises: [{ g: 0.2, a: 0.0003, f: [['hp', 600], ['bp', 2100 * B, 0.7]], env: [[1, 0.0035]] }]
      };
      case 'snare': return {
        dur: 0.6 * D + 0.15, level: 0.95, seed, sat: 0.55,
        tones: [
          { f: 218 * T, fEnd: 184 * T, bendTau: 0.004, dec: 0.095 * D, g: 0.8 },
          { f: 392 * T, fEnd: 334 * T, bendTau: 0.004, dec: 0.065 * D, g: 0.34 },   // shell air
          { f: 505 * T, dec: 0.035, g: 0.14 }
        ],
        noises: [
          // the wires: they take a moment to answer and buzz on after
          { g: 1.0, a: 0.0011, f: [['hp', 1300], ['bp', 4000 * B, 0.45]], env: [[1, 0.027], [0.42, 0.15 * D]] },
          { g: 0.95, a: 0.00012, f: [['bp', 2400 * B, 0.85]], env: [[1, 0.005]] }   // stick crack
        ]
      };
      case 'rim': return {
        // rimshot: head and hoop struck together
        dur: 0.45, level: 1.0, seed, sat: 0.6,
        tones: [
          { f: 240 * T, fEnd: 192 * T, bendTau: 0.003, dec: 0.075, g: 0.7 },
          { f: 400 * T, dec: 0.05, g: 0.3 }
        ],
        metal: { g: 0.5, exc: 0.0015, parts: [[2150, 1, 0.045], [3380, 0.6, 0.03], [4950, 0.35, 0.02]] },
        noises: [
          { g: 1.0, a: 0.0002, f: [['hp', 1800], ['bp', 5200 * B, 0.6]], env: [[1, 0.012], [0.25, 0.06]] }
        ]
      };
      case 'stick': return {
        // cross-stick: shaft on the hoop, wires off. Wood, not skin.
        dur: 0.22, level: 0.82, seed, sat: 0.3,
        tones: [
          { f: 810 * T, a: 0.00012, dec: 0.045, g: 1 },
          { f: 1190 * T, a: 0.00012, dec: 0.03, g: 0.45 },
          { f: 262 * T, dec: 0.06, g: 0.28 }
        ],
        noises: [{ g: 0.6, a: 0.0001, f: [['bp', 2800 * B, 0.8]], env: [[1, 0.003]] }]
      };
      case 'tomhi': case 'tommid': case 'tomlo': {
        const f = (pad === 'tomhi' ? 168 : pad === 'tommid' ? 124 : 88) * T;
        const dc = (pad === 'tomlo' ? 0.85 : pad === 'tommid' ? 0.7 : 0.58) * D;
        return {
          dur: dc * 2.4 + 0.2, level: 0.88, seed, sat: 0.4,
          tones: [
            { f: f * 1.35, fEnd: f, bendTau: 0.03, dec: dc, g: 1, drive: 0.25 },
            // the resonant head, tuned a touch sharp: the two beat against
            // each other, and that beating is the whole character of a tom
            { f: f * 1.42, fEnd: f * 1.055, bendTau: 0.03, dec: dc * 0.8, g: 0.5 },
            { f: f * 2.62, dec: dc * 0.2, g: 0.14 }
          ],
          noises: [{ g: 0.3, a: 0.00015, f: [['bp', 3000 * B, 0.8]], env: [[1, 0.0035]] }]
        };
      }
      case 'hhc': return {
        dur: 0.16, level: 0.66, seed, sat: 0.25,
        metal: { g: 0.28, exc: 0.0012, parts: metalParts(9, 4800 * B, 13000 * B, 0.03, 0.012, seed) },
        noises: [
          { g: 1, a: 0.00012, f: [['hp', 6800 * B, 0.7], ['bp', 9800 * B, 0.5]], env: [[1, 0.011], [0.18, 0.04]] }
        ]
      };
      case 'hho': return {
        dur: 1.1, level: 0.62, seed, sat: 0.25,
        metal: { g: 0.32, exc: 0.002, parts: metalParts(14, 2700 * B, 11500 * B, 0.5, 0.14, seed) },
        noises: [
          { g: 1, a: 0.0002, f: [['hp', 4400 * B, 0.7], ['bp', 8200 * B, 0.4]], env: [[0.8, 0.05], [0.42, 0.3]] }
        ]
      };
      case 'crash': return {
        dur: 3.6 * D + 0.3, level: 0.74, seed, rate: 0.5, sat: 0.3,
        metal: { g: 0.55, exc: 0.006, parts: metalParts(34, 520, 9800 * B, 3.2 * D, 0.5, seed) },
        noises: [
          // the initial "shhh" of the edge folding, over the long wash
          { g: 1.1, a: 0.0022, f: [['hp', 2200], ['bp', 6000 * B, 0.4]], env: [[0.9, 0.11], [0.45, 1.3 * D]] }
        ]
      };
      case 'ride': return {
        dur: 3.4 * D + 0.3, level: 0.64, seed, rate: 0.5, sat: 0.25,
        metal: {
          g: 0.34, exc: 0.0025,
          parts: metalParts(28, 480, 9200 * B, 3.4 * D, 0.55, seed)
            .concat([[498, 0.85, 1.9], [762, 0.6, 1.4], [1164, 0.4, 1.0], [1608, 0.28, 0.7]])
        },
        noises: [
          // a ride is defined by stick definition sitting on top of the wash
          { g: 1.8, a: 0.00015, f: [['bp', 5600 * B, 0.7]], env: [[1, 0.007]] },
          { g: 0.4, a: 0.001, f: [['hp', 3000], ['bp', 6800 * B, 0.4]], env: [[0.5, 0.35]] }
        ]
      };
      case 'cowbell': return {
        dur: 0.6, level: 0.72, seed, sat: 0.5,
        tones: [
          { f: 542, dec: 0.24, g: 1, drive: 0.6 },
          { f: 802, dec: 0.2, g: 0.85, drive: 0.6 },
          { f: 1310, dec: 0.08, g: 0.22 }
        ],
        noises: [{ g: 0.25, a: 0.0001, f: [['bp', 3200, 0.8]], env: [[1, 0.003]] }]
      };
      case 'clap': return {
        // one pair of hands; the four staggered taps downstream make it a room
        dur: 0.42, level: 0.74, seed,
        noises: [
          { g: 1, a: 0.0004, f: [['hp', 700], ['bp', 1150, 0.55]], env: [[1, 0.009], [0.42, 0.07]] }
        ]
      };
      case 'shaker': return {
        dur: 0.26, level: 0.52, seed,
        noises: [
          // beads arriving over a few milliseconds, not all at once
          { g: 1, a: 0.005, f: [['hp', 5200 * B, 0.7], ['bp', 8200 * B, 0.5]], env: [[1, 0.03], [0.12, 0.07]] }
        ]
      };
      case 'tamb': return {
        dur: 0.7, level: 0.58, seed,
        // jingles ring on well after the frame is struck
        metal: { g: 1.1, exc: 0.0025, parts: metalParts(16, 2800, 12500, 0.42, 0.14, seed + 7) },
        noises: [
          { g: 0.8, a: 0.0006, f: [['hp', 4800 * B, 0.7], ['bp', 9000 * B, 0.5]], env: [[1, 0.014], [0.28, 0.12]] }
        ]
      };
    }
    return null;
  }

  const VARIANTS = { snare: 4, hhc: 4, kick: 3, stick: 3, shaker: 3, ride: 2, tomhi: 2, tommid: 2, tomlo: 2 };
  function nVariants(pad) { return VARIANTS[pad] || 2; }

  function drumBuffer(ctx, kitId, pad, v) {
    const key = 'dr|' + kitId + '|' + pad + '|' + v;
    return U.pin(ctx, key, () => {
      const spec = drumSpec(pad, KITS[kitId], v);
      const sr = ctx.sampleRate * (spec.rate || 1);
      const data = renderDrum(sr, spec);
      const b = ctx.createBuffer(1, data.length, sr);
      b.getChannelData(0).set(data);
      return b;
    });
  }

  /* ============================================================
     THE RECORDED KIT
     ------------------------------------------------------------
     Synthesis has a ceiling. A real kit is a room, fifteen mics and a
     player who never hits the same spot twice, and past a point you
     cannot model your way to that — you have to play the recordings.

     This preset plays MuldjordKit: a rock/metal kit tracked in 2009
     by Lars Muldjord with close mics, overheads and room mics, mixed
     to stereo by FreePats. CC-BY 4.0 — see samples/rock/CREDITS.txt.
     Velocity picks the layer that was actually struck that hard, and
     each layer has alternate takes so repeated hits are never clones.

     A browser cannot read files off disk from a file:// page, so if
     the studio was opened by double-clicking index.html the fetch
     fails and every pad falls back to the synthesised kit. Run
     start.cmd to serve the folder and hear the real one.
     ============================================================ */
  const SAMPLE_DIR = 'samples/rock/';

  /* One entry per recorded drum on disk: the velocity range each layer
     was struck at, and how many alternate takes it has.
     src -> [[velLo, velHi, takes], ...]   layer 0 = softest */
  const SAMPLE_SRC = {
    kick: [[0, 8, 2], [36, 44, 2], [81, 89, 2], [123, 127, 2]],
    kick2: [[0, 8, 2], [54, 62, 2], [123, 127, 2]],
    snare: [[0, 8, 2], [36, 44, 2], [81, 89, 2], [122, 127, 2]],
    rim: [[0, 8, 2], [54, 62, 2], [122, 127, 2]],
    snare2: [[0, 11, 2], [62, 74, 2], [122, 127, 2]],
    hhc: [[0, 8, 2], [36, 44, 2], [81, 89, 2], [122, 127, 2]],
    hho: [[0, 8, 2], [54, 62, 2], [122, 127, 2]],
    tomhi: [[0, 13, 2], [56, 69, 2], [123, 127, 2]],
    tommid: [[0, 11, 2], [62, 74, 2], [122, 127, 2]],
    tommid2: [[0, 9, 2], [60, 70, 2], [125, 127, 2]],
    tomlo: [[0, 8, 2], [54, 62, 2], [123, 127, 2]],
    crash: [[0, 15, 2], [31, 47, 2], [90, 127, 2]],
    crash2: [[0, 11, 2], [60, 71, 2], [123, 127, 2]],
    china: [[0, 11, 2], [60, 71, 2], [124, 127, 2]],
    ride: [[0, 15, 2], [64, 79, 2], [123, 127, 2]],
    ride2: [[0, 15, 2], [64, 79, 2], [123, 127, 2]],
    bell: [[0, 20, 2], [94, 127, 2]]
  };

  /* These are raw close-mic takes at their recorded levels, which is not
     a balance — a hi-hat mic peaks a long way below a snare mic. This is
     the static trim a session engineer sets before touching anything. */
  const SAMPLE_TRIM = {
    kick: 1, kick2: 0.95, snare: 1, rim: 0.9, snare2: 1,
    hhc: 1.7, hho: 1.5, tomhi: 0.9, tommid: 0.9, tommid2: 0.9, tomlo: 0.85,
    crash: 1.15, crash2: 1.15, china: 1.05, ride: 1.3, ride2: 1.3, bell: 1.1
  };

  const sBuf = Object.create(null);
  const sBusy = Object.create(null);
  let sampleErr = false;

  function sample(ctx, src, li, ri) {
    const key = src + '|' + li + '|' + ri;
    if (sBuf[key]) return sBuf[key];
    if (sampleErr || sBusy[key]) return null;
    sBusy[key] = true;
    fetch(SAMPLE_DIR + src + '/v' + li + '-rr' + ri + '.flac')
      .then(r => r.ok ? r.arrayBuffer() : Promise.reject(r.status))
      .then(a => new Promise((ok, no) => ctx.decodeAudioData(a, ok, no)))
      .then(b => { sBuf[key] = b; })
      .catch(() => {
        sBusy[key] = false;
        if (!sampleErr) {
          sampleErr = true;
          if (GB.toast) GB.toast(location.protocol === 'file:'
            ? 'Recorded kits need a served folder — run start.cmd. Using the synth kit.'
            : 'Could not load samples/rock — using the synth kit.');
        }
      });
    return null;
  }

  /* the layer that was actually struck about this hard */
  function pickLayer(src, vel) {
    const L = SAMPLE_SRC[src], m = U.clamp(vel, 0, 1.3) * 127;
    let best = 0, bd = 1e9;
    for (let i = 0; i < L.length; i++) {
      const d = Math.abs((L[i][0] + L[i][1]) / 2 - m);
      if (d < bd) { bd = d; best = i; }
    }
    return best;
  }

  const lastTake = {};
  function playSampled(ctx, dest, when, ev, v, kit) {
    const src = (kit.map && kit.map[ev.pad]) || ev.pad;
    const layers = SAMPLE_SRC[src];
    if (!layers) return false;                  // never tracked; synth it

    // How hard this genre hits. A metal player leans on the kit and a
    // jazz player does not, and that shows up as which recorded layer
    // gets chosen — not as a volume knob.
    const li = pickLayer(src, v * (kit.velBias || 1));
    const L = layers[li];
    let ri = 0;
    if (L[2] > 1) {
      ri = Math.floor(Math.random() * L[2]);
      if (ri === lastTake[src]) ri = (ri + 1) % L[2];
      lastTake[src] = ri;
    }
    const buf = sample(ctx, src, li, ri);
    if (!buf) return false;                     // still loading; synth it

    const g = gain(ctx, 0);
    // The take already carries almost all of the dynamic. This only
    // fills the gap between two recorded layers.
    const c = (L[0] + L[1]) / 254;
    const trim = (kit.trim && kit.trim[ev.pad]) || SAMPLE_TRIM[src] || 1;
    g.gain.setValueAtTime(U.clamp(1 + (v - c) * 0.5, 0.4, 1.3) * trim, when);
    g.connect(dest);

    const s = ctx.createBufferSource();
    s.buffer = buf;
    // a small tuning offset per kit: the same shell, tensioned differently
    s.playbackRate.value = (kit.tune || 1) * Math.pow(2, U.rand(-0.005, 0.005));
    s.connect(g);
    s.start(when);
    choke(dest, ev.pad, g, when);
    return null;
  }

  /* closed hat chokes an open hat, the way a real pedal does */
  function choke(dest, pad, g, when) {
    if (pad !== 'hhc' && pad !== 'hho') return;
    const prev = chokeMap.get(dest);
    if (prev && prev.pad === 'hho' && prev.when <= when) {
      try { release(prev.gain.gain, when, 0.008); } catch (e) { }
    }
    chokeMap.set(dest, { pad, gain: g, when });
  }

  /* the kit as the overheads hear it, from behind the drummer */
  const KIT_PAN = {
    kick: 0, kick2: 0, snare: -0.12, rim: -0.12, stick: -0.12,
    tomhi: -0.24, tommid: 0.06, tomlo: 0.34,
    hhc: -0.46, hho: -0.46, crash: -0.5, ride: 0.44,
    cowbell: 0.22, clap: 0, shaker: 0.28, tamb: -0.3
  };

  /* the clap is four hands, not one: stagger copies of the buffer */
  const CLAP_TAPS = [[0, 0.55], [0.011, 0.62], [0.021, 0.5], [0.032, 1]];

  const lastVariant = {};
  function pickVariant(pad) {
    const n = nVariants(pad);
    if (n < 2) return 0;
    let v = Math.floor(Math.random() * n);
    if (v === lastVariant[pad]) v = (v + 1) % n;
    lastVariant[pad] = v;
    return v;
  }

  /* ---- the electro kit stays synthetic (that is the point of it) ---- */
  const ELECTRO = {
    kick(ctx, d, t, v) {
      const o = ctx.createOscillator(); o.type = 'sine';
      const g = gain(ctx, 0);
      o.frequency.setValueAtTime(400, t);
      o.frequency.exponentialRampToValueAtTime(52, t + 0.05);
      o.frequency.exponentialRampToValueAtTime(40, t + 0.4);
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(v, t + 0.003);
      g.gain.exponentialRampToValueAtTime(EPS, t + 0.9);
      o.connect(g); g.connect(d); o.start(t); o.stop(t + 0.95);
    },
    snare(ctx, d, t, v) {
      const n = noiseSrc(ctx, t, 0.3);
      const bp = filter(ctx, 'bandpass', 2400, 0.6);
      const ng = gain(ctx, 0);
      ng.gain.setValueAtTime(v * 0.8, t);
      ng.gain.exponentialRampToValueAtTime(EPS, t + 0.22);
      n.connect(bp); bp.connect(ng); ng.connect(d);
      [238, 476].forEach((f, i) => {
        const o = ctx.createOscillator(); o.type = 'triangle'; o.frequency.value = f;
        const g = gain(ctx, 0);
        g.gain.setValueAtTime(v * (i ? 0.2 : 0.5), t);
        g.gain.exponentialRampToValueAtTime(EPS, t + 0.09);
        o.connect(g); g.connect(d); o.start(t); o.stop(t + 0.12);
      });
    },
    metal(ctx, d, t, v, dec) {
      const out = gain(ctx, 0);
      const hp = filter(ctx, 'highpass', 7000, 0.8);
      const bp = filter(ctx, 'bandpass', 10500, 1.1);
      hp.connect(bp); bp.connect(out); out.connect(d);
      [2, 3, 4.16, 5.43, 6.79, 8.21].forEach(r => {
        const o = ctx.createOscillator(); o.type = 'square'; o.frequency.value = 40 * r;
        o.connect(hp); o.start(t); o.stop(t + dec + 0.05);
      });
      out.gain.setValueAtTime(0, t);
      out.gain.linearRampToValueAtTime(v * 0.5, t + 0.002);
      out.gain.exponentialRampToValueAtTime(EPS, t + dec);
    },
    tom(ctx, d, t, v, f) {
      const o = ctx.createOscillator(); o.type = 'sine';
      o.frequency.setValueAtTime(f * 2, t);
      o.frequency.exponentialRampToValueAtTime(f, t + 0.1);
      const g = gain(ctx, 0);
      g.gain.setValueAtTime(v * 0.9, t);
      g.gain.exponentialRampToValueAtTime(EPS, t + 0.5);
      o.connect(g); g.connect(d); o.start(t); o.stop(t + 0.55);
    },
    play(ctx, dest, t, pad, v) {
      switch (pad) {
        case 'kick': case 'kick2': return ELECTRO.kick(ctx, dest, t, v);
        case 'snare': case 'clap': case 'rim': case 'stick': return ELECTRO.snare(ctx, dest, t, v);
        case 'hhc': return ELECTRO.metal(ctx, dest, t, v, 0.055);
        case 'hho': return ELECTRO.metal(ctx, dest, t, v, 0.4);
        case 'crash': return ELECTRO.metal(ctx, dest, t, v, 1.6);
        case 'ride': return ELECTRO.metal(ctx, dest, t, v, 1.1);
        case 'shaker': case 'tamb': return ELECTRO.metal(ctx, dest, t, v * 0.7, 0.08);
        case 'cowbell': return ELECTRO.metal(ctx, dest, t, v * 0.8, 0.3);
        case 'tomhi': return ELECTRO.tom(ctx, dest, t, v, 220);
        case 'tommid': return ELECTRO.tom(ctx, dest, t, v, 160);
        case 'tomlo': return ELECTRO.tom(ctx, dest, t, v, 110);
      }
    }
  };

  inst.drums = {
    type: 'drums',
    label: 'Drum Kit',
    pads: DRUM_PADS,
    _spec: (pad, kitId, v) => drumSpec(pad, (KITS[kitId] && !KITS[kitId].sampled) ? KITS[kitId] : KITS.acoustic, v || 0),
    _pianoSpec: null,   // filled in below, for offline analysis
    _loaded: () => Object.keys(sBuf).length,
    presets: Object.keys(KITS).filter(id => !KITS[id].hidden)
      .map(id => ({ id, name: KITS[id].name })),

    /* The kit bus: this is where a genre actually lives. Same drums in,
       a different record out. */
    createChain(ctx, presetId) {
      const k = KITS[presetId] || KITS.acoustic;
      const eq = k.eq || [24, 3500, 1, 16000];
      const cp = k.comp || [-16, 3.5, 0.004, 0.12];

      const input = gain(ctx, 0.95);
      const drive = shaper(ctx, k.drive);
      const hp = filter(ctx, 'highpass', eq[0], 0.7);
      const pres = filter(ctx, 'peaking', eq[1], 1.1, eq[2]);   // stick and snap
      const lp = filter(ctx, 'lowpass', eq[3], 0.7);
      const glue = ctx.createDynamicsCompressor();
      glue.threshold.value = cp[0]; glue.knee.value = 14; glue.ratio.value = cp[1];
      glue.attack.value = cp[2]; glue.release.value = cp[3];
      const out = gain(ctx, 0.85);

      input.connect(drive); drive.connect(hp); hp.connect(pres);
      let tail = pres;
      if (k.mid) {                       // the metal scoop
        const scoop = filter(ctx, 'peaking', k.mid[0], 0.9, k.mid[1]);
        pres.connect(scoop); tail = scoop;
      }
      tail.connect(lp); lp.connect(glue); glue.connect(out);

      // the room around the kit. A recorded kit arrives with its own,
      // so these send far less than the synthesised ones.
      if (k.room > 0 && ctx.createConvolver) {
        const room = ctx.createConvolver();
        room.buffer = U.makeImpulse(ctx, k.room > 0.2 ? 0.85 : 0.42, 4.2);
        const wet = gain(ctx, k.room);
        const rlp = filter(ctx, 'lowpass', 6500, 0.7);
        lp.connect(room); room.connect(rlp); rlp.connect(wet); wet.connect(glue);
      }
      return { input, output: out };
    },

    /* work list for warming the buffer cache without freezing the UI */
    warmup(ctx, presetId) {
      const kit = KITS[presetId] || KITS.acoustic;
      if (kit.synth) return [];
      const jobs = [];
      if (kit.sampled) {
        // only the drums this kit actually maps to
        const want = {};
        DRUM_PADS.forEach(p => {
          const src = (kit.map && kit.map[p.id]) || p.id;
          if (SAMPLE_SRC[src]) want[src] = 1;
        });
        Object.keys(want).forEach(src => {
          SAMPLE_SRC[src].forEach((L, li) => {
            for (let ri = 0; ri < L[2]; ri++) jobs.push(() => sample(ctx, src, li, ri));
          });
        });
        return jobs;
      }
      // the four sounds a beat actually starts with, first
      const order = DRUM_PADS.slice().sort((a, b) =>
        (['kick', 'snare', 'hhc', 'hho'].indexOf(b.id) >= 0) -
        (['kick', 'snare', 'hhc', 'hho'].indexOf(a.id) >= 0));
      order.forEach(p => {
        for (let v = 0; v < nVariants(p.id); v++) {
          if (!U.pinned(ctx, 'dr|' + presetId + '|' + p.id + '|' + v)) {
            jobs.push(() => drumBuffer(ctx, presetId, p.id, v));
          }
        }
      });
      return jobs;
    },

    play(ctx, dest, when, ev) {
      let kitId = KITS[ev.preset] ? ev.preset : 'acoustic';
      let kit = KITS[kitId];
      const v = U.clamp(ev.vel == null ? 1 : ev.vel, 0.05, 1.3);
      if (kit.synth) { ELECTRO.play(ctx, dest, when, ev.pad, v); return null; }

      if (kit.sampled) {
        // a recording if we have one; the synth kit covers the pads the
        // session never tracked (and everything, until the files land)
        if (playSampled(ctx, dest, when, ev, v, kit) !== false) return null;
        kitId = 'acoustic';
        kit = KITS.acoustic;
      }

      const variant = pickVariant(ev.pad);
      const buf = drumBuffer(ctx, kitId, ev.pad, variant);

      // Where the drum sits under the overheads. A kit heard in a room is
      // spread across a couple of metres, and mono drums always read as
      // a machine no matter how good the individual hits are.
      let node = dest;
      if (ctx.createStereoPanner) {
        const pan = ctx.createStereoPanner();
        pan.pan.value = U.clamp((KIT_PAN[ev.pad] || 0) + U.rand(-0.03, 0.03), -1, 1);
        pan.connect(dest);
        node = pan;
      }

      // Velocity does two things on a real drum: it gets louder, and it
      // gets brighter. A single gain only does the first.
      if (v < 0.97) {
        const dst = node;
        const tone = filter(ctx, 'lowpass', U.clamp(1300 * Math.pow(15, v), 700, 19000), 0.6);
        tone.connect(dst);
        node = tone;
      }
      const g = gain(ctx, 0);
      g.gain.setValueAtTime(Math.pow(v, 1.45) * (kit.punch || 1), when);
      g.connect(node);

      const taps = ev.pad === 'clap' ? CLAP_TAPS : [[0, 1]];
      taps.forEach(([off, lvl]) => {
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.playbackRate.value = Math.pow(2, U.rand(-0.022, 0.022));
        if (off) {
          const tg = gain(ctx, lvl);
          src.connect(tg); tg.connect(g);
        } else if (lvl !== 1) {
          const tg = gain(ctx, lvl);
          src.connect(tg); tg.connect(g);
        } else src.connect(g);
        src.start(when + off);
      });

      choke(dest, ev.pad, g, when);
      return null;
    }
  };
  const chokeMap = new WeakMap();

  /* ============================================================
     2. PLUCKED STRING MODEL (Karplus–Strong, extended)
     ============================================================ */
  function renderString(sr, freq, o) {
    const L = sr / freq;
    const size = Math.max(4, Math.ceil(L) + 2);
    const dur = Math.min(o.sustain * 1.15 + 0.2, 6);
    const total = Math.ceil(sr * dur);

    const raw = new Float32Array(size);
    let last = 0;
    for (let i = 0; i < size; i++) {
      const w = Math.random() * 2 - 1;
      last += (w - last) * o.exciteLp;
      raw[i] = last;
    }
    const buf = new Float32Array(size);
    const off = Math.max(1, Math.round(size * o.pluckPos));
    let peak = 1e-9;
    for (let i = 0; i < size; i++) {
      buf[i] = raw[i] - raw[(i - off + size) % size];
      const a = Math.abs(buf[i]);
      if (a > peak) peak = a;
    }
    for (let i = 0; i < size; i++) buf[i] /= peak;

    const g = Math.pow(10, -3 / (freq * o.sustain));
    const lp = o.lp;

    const out = new Float32Array(total);
    let w = 0, y = 0, dcY = 0, dcX = 0;
    for (let n = 0; n < total; n++) {
      let rp = w - L;
      while (rp < 0) rp += size;
      const i0 = Math.floor(rp) % size;
      const i1 = (i0 + 1) % size;
      const fr = rp - Math.floor(rp);
      const x = buf[i0] * (1 - fr) + buf[i1] * fr;

      dcY = x - dcX + 0.9965 * dcY;
      dcX = x;
      out[n] = dcY;

      y = lp * x + (1 - lp) * y;
      buf[w] = g * y;
      w = (w + 1) % size;
    }
    const fade = Math.min(1500, total);
    for (let i = 0; i < fade; i++) out[total - fade + i] *= 1 - i / fade;
    return out;
  }

  function stringBuffer(ctx, cacheKey, midi, opts) {
    return U.cache(ctx, cacheKey + '|' + midi, () =>
      toBuffer(ctx, renderString(ctx.sampleRate, mtof(midi), opts)));
  }

  function playString(ctx, dest, when, midi, vel, dur, opts, cacheKey, level, pickNoise) {
    const m = U.clamp(Math.round(midi), 12, 108);
    const buf = stringBuffer(ctx, cacheKey, m, opts);
    const v = U.clamp(vel == null ? 0.9 : vel, 0.05, 1.2);

    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = Math.pow(2, U.rand(-0.0025, 0.0025));

    const g = gain(ctx, 0);
    const a = Math.pow(v, 1.35) * (level || 0.55);
    g.gain.setValueAtTime(0, when);
    g.gain.linearRampToValueAtTime(a, when + 0.002);

    // softer playing is duller, as on a real string
    let head = g;
    if (v < 0.95) {
      const tone = filter(ctx, 'lowpass', U.clamp(900 * Math.pow(20, v), 600, 18000), 0.6);
      g.connect(tone); tone.connect(dest);
    } else g.connect(dest);
    src.connect(g);
    src.start(when);

    // pick / finger noise on the string — small, but it is a lot of
    // what tells the ear that something physical was touched
    if (pickNoise) {
      const n = noiseSrc(ctx, when, 0.02);
      const bp = filter(ctx, 'bandpass', U.clamp(mtof(m) * 8, 900, 5200), 1.4);
      const ng = gain(ctx, 0);
      ng.gain.setValueAtTime(v * pickNoise, when);
      ng.gain.exponentialRampToValueAtTime(EPS, when + 0.016);
      n.connect(bp); bp.connect(ng); ng.connect(dest);
    }

    let stopped = false;
    const stopAll = t => {
      if (stopped) return;
      stopped = true;
      release(head.gain, t, 0.045);
      try { src.stop(t + 0.35); } catch (e) { }
    };
    if (dur != null) stopAll(when + Math.max(0.05, dur));
    return { stop: stopAll };
  }

  /* ---------------- amp / body chains ---------------- */
  function acousticBody(ctx, bright) {
    const input = gain(ctx, 1);
    const hp = filter(ctx, 'highpass', 78, 0.7);
    const b1 = filter(ctx, 'peaking', 112, 1.1, 5);      // main air resonance
    const b2 = filter(ctx, 'peaking', 240, 1.4, 3);      // top plate
    const b3 = filter(ctx, 'peaking', 390, 1.3, -4);     // boxiness out
    const b4 = filter(ctx, 'peaking', 2600, 0.8, bright);
    const lp = filter(ctx, 'lowpass', 9000, 0.7);
    const out = gain(ctx, 1);
    return chainUp([input, hp, b1, b2, b3, b4, lp, out]);
  }
  function ampChain(ctx, o) {
    const input = gain(ctx, 1);
    const pre = gain(ctx, o.pre);
    const hp = filter(ctx, 'highpass', o.hp, 0.7);
    const mid = filter(ctx, 'peaking', o.midF, 1.0, o.midG);
    const ws = shaper(ctx, o.drive);
    const cab1 = filter(ctx, 'lowpass', o.cab, 0.9);
    const cab2 = filter(ctx, 'peaking', 3200, 1.4, o.presence || 0);
    const cab3 = filter(ctx, 'peaking', 120, 1.2, -3);
    const out = gain(ctx, o.post);
    return chainUp([input, hp, pre, mid, ws, cab1, cab2, cab3, out]);
  }

  /* ============================================================
     3. GUITAR
     ============================================================ */
  const GUITAR_TUNING = [40, 45, 50, 55, 59, 64];

  const GUITAR_PRESETS = {
    acoustic: { name: 'Steel Acoustic', s: { sustain: 3.4, lp: 0.72, exciteLp: 0.55, pluckPos: 0.27 }, level: 0.5, pick: 0.10 },
    nylon: { name: 'Nylon Classical', s: { sustain: 2.4, lp: 0.42, exciteLp: 0.3, pluckPos: 0.35 }, level: 0.55, pick: 0.05 },
    clean: { name: 'Electric Clean', s: { sustain: 4.0, lp: 0.60, exciteLp: 0.5, pluckPos: 0.20 }, level: 0.5, pick: 0.09 },
    crunch: { name: 'Electric Crunch', s: { sustain: 4.4, lp: 0.63, exciteLp: 0.55, pluckPos: 0.18 }, level: 0.45, pick: 0.07 },
    lead: { name: 'Overdrive Lead', s: { sustain: 5.0, lp: 0.68, exciteLp: 0.6, pluckPos: 0.16 }, level: 0.4, pick: 0.05 },
    muted: { name: 'Palm Muted', s: { sustain: 0.42, lp: 0.34, exciteLp: 0.45, pluckPos: 0.10 }, level: 0.75, pick: 0.13 }
  };

  inst.guitar = {
    type: 'guitar',
    label: 'Guitar',
    tuning: GUITAR_TUNING,
    frets: 12,
    presets: Object.keys(GUITAR_PRESETS).map(id => ({ id, name: GUITAR_PRESETS[id].name })),
    createChain(ctx, presetId) {
      switch (presetId) {
        case 'nylon': return acousticBody(ctx, 1.5);
        case 'clean': return ampChain(ctx, { pre: 1.3, hp: 95, midF: 1500, midG: 3, drive: 1.6, cab: 6200, presence: 2, post: 0.85 });
        case 'crunch': return ampChain(ctx, { pre: 4.5, hp: 115, midF: 800, midG: 4, drive: 4.5, cab: 4000, presence: 3, post: 0.42 });
        case 'lead': return ampChain(ctx, { pre: 11, hp: 140, midF: 950, midG: 6, drive: 9, cab: 3500, presence: 4, post: 0.3 });
        case 'muted': return ampChain(ctx, { pre: 2.6, hp: 90, midF: 700, midG: 3, drive: 3, cab: 3000, presence: 1, post: 0.7 });
        default: return acousticBody(ctx, 4);
      }
    },
    play(ctx, dest, when, ev) {
      const p = GUITAR_PRESETS[ev.preset] || GUITAR_PRESETS.acoustic;
      return playString(ctx, dest, when, ev.note, ev.vel, ev.dur, p.s,
        'gtr|' + (ev.preset || 'acoustic'), p.level, p.pick);
    }
  };

  const CHORDS = {
    'C': [null, 3, 2, 0, 1, 0], 'Cmaj7': [null, 3, 2, 0, 0, 0], 'C7': [null, 3, 2, 3, 1, 0],
    'D': [null, null, 0, 2, 3, 2], 'Dm': [null, null, 0, 2, 3, 1], 'D7': [null, null, 0, 2, 1, 2],
    'Dsus4': [null, null, 0, 2, 3, 3],
    'E': [0, 2, 2, 1, 0, 0], 'Em': [0, 2, 2, 0, 0, 0], 'E7': [0, 2, 0, 1, 0, 0],
    'Em7': [0, 2, 0, 0, 0, 0],
    'F': [1, 3, 3, 2, 1, 1], 'Fmaj7': [null, null, 3, 2, 1, 0],
    'G': [3, 2, 0, 0, 0, 3], 'G7': [3, 2, 0, 0, 0, 1],
    'A': [null, 0, 2, 2, 2, 0], 'Am': [null, 0, 2, 2, 1, 0], 'A7': [null, 0, 2, 0, 2, 0],
    'Am7': [null, 0, 2, 0, 1, 0], 'Asus4': [null, 0, 2, 2, 3, 0],
    'B7': [null, 2, 1, 2, 0, 2], 'Bm': [null, 2, 4, 4, 3, 2], 'Bb': [null, 1, 3, 3, 3, 1],
    'F#m': [2, 4, 4, 2, 2, 2], 'C#m': [null, 4, 6, 6, 5, 4], 'G#m': [4, 6, 6, 4, 4, 4],
    'Gm': [3, 5, 5, 3, 3, 3], 'Cm': [null, 3, 5, 5, 4, 3], 'Dsus2': [null, null, 0, 2, 3, 0]
  };
  const KEY_CHORDS = {
    'C': ['C', 'Dm', 'Em', 'F', 'G', 'Am', 'G7', 'Cmaj7'],
    'G': ['G', 'Am', 'Bm', 'C', 'D', 'Em', 'D7', 'Cmaj7'],
    'D': ['D', 'Em', 'F#m', 'G', 'A', 'Bm', 'A7', 'Dsus4'],
    'A': ['A', 'Bm', 'C#m', 'D', 'E', 'F#m', 'E7', 'Asus4'],
    'E': ['E', 'F#m', 'G#m', 'A', 'B7', 'C#m', 'E7', 'Em'],
    'F': ['F', 'Gm', 'Am', 'Bb', 'C', 'Dm', 'C7', 'Fmaj7'],
    'Am': ['Am', 'Dm', 'Em', 'F', 'G', 'C', 'E7', 'Am7'],
    'Em': ['Em', 'Am', 'Bm', 'C', 'D', 'G', 'B7', 'Em7']
  };
  inst.chords = CHORDS;
  inst.keyChords = KEY_CHORDS;

  /* ============================================================
     4. BASS
     ============================================================ */
  const BASS_TUNING = [28, 33, 38, 43];
  const BASS_PRESETS = {
    finger: { name: 'Finger Bass', s: { sustain: 4.2, lp: 0.36, exciteLp: 0.35, pluckPos: 0.22 }, level: 0.75, pick: 0.05 },
    pick: { name: 'Pick Bass', s: { sustain: 3.4, lp: 0.52, exciteLp: 0.55, pluckPos: 0.12 }, level: 0.65, pick: 0.14 },
    upright: { name: 'Upright Bass', s: { sustain: 2.0, lp: 0.26, exciteLp: 0.22, pluckPos: 0.40 }, level: 0.85, pick: 0.08 },
    synth: { name: 'Synth Bass', synth: true, level: 0.5 }
  };

  inst.bass = {
    type: 'bass',
    label: 'Bass',
    tuning: BASS_TUNING,
    frets: 12,
    presets: Object.keys(BASS_PRESETS).map(id => ({ id, name: BASS_PRESETS[id].name })),
    createChain(ctx, presetId) {
      const input = gain(ctx, 1);
      const hp = filter(ctx, 'highpass', 32, 0.7);
      const lowB = filter(ctx, 'peaking', 80, 1.0, 5);
      const mid = filter(ctx, 'peaking', 700, 1.0, presetId === 'pick' ? 3 : -2);
      const ws = shaper(ctx, presetId === 'pick' ? 2.4 : 1.6);
      const lp = filter(ctx, 'lowpass', presetId === 'upright' ? 1600 : 3000, 0.8);
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -20; comp.ratio.value = 4; comp.attack.value = 0.006; comp.release.value = 0.12;
      const out = gain(ctx, 0.9);
      return chainUp([input, hp, lowB, mid, ws, lp, comp, out]);
    },
    play(ctx, dest, when, ev) {
      const p = BASS_PRESETS[ev.preset] || BASS_PRESETS.finger;
      if (!p.synth) {
        return playString(ctx, dest, when, ev.note, ev.vel, ev.dur, p.s,
          'bass|' + (ev.preset || 'finger'), p.level, p.pick);
      }
      const f = mtof(ev.note);
      const v = U.clamp(ev.vel == null ? 0.9 : ev.vel, 0.05, 1.2);
      const env = gain(ctx, 0);
      const lp = filter(ctx, 'lowpass', 300, 7);
      lp.connect(env); env.connect(dest);
      const o1 = ctx.createOscillator(); o1.type = 'sawtooth'; o1.frequency.value = f;
      const o2 = ctx.createOscillator(); o2.type = 'sine'; o2.frequency.value = f / 2;
      const g2 = gain(ctx, 0.6);
      o1.connect(lp); o2.connect(g2); g2.connect(lp);
      lp.frequency.setValueAtTime(f * 9 + 400, when);
      lp.frequency.exponentialRampToValueAtTime(Math.max(120, f * 2.2), when + 0.22);
      env.gain.setValueAtTime(0, when);
      env.gain.linearRampToValueAtTime(v * 0.45, when + 0.006);
      env.gain.setTargetAtTime(v * 0.32, when + 0.02, 0.25);
      o1.start(when); o2.start(when);
      let stopped = false;
      const stop = t => {
        if (stopped) return; stopped = true;
        release(env.gain, t, 0.05);
        try { o1.stop(t + 0.4); o2.stop(t + 0.4); } catch (e) { }
      };
      if (ev.dur != null) stop(when + Math.max(0.05, ev.dur));
      else setTimeout(() => stop(ctx.currentTime), 8000);
      return { stop };
    }
  };

  /* ============================================================
     5. KEYS
     ------------------------------------------------------------
     The piano is modal too: each partial is a resonator, struck by a
     felt-hammer pulse. Two slightly detuned strings per partial give
     the slow beating a real unison has, and the partials are stretched
     by string stiffness (inharmonicity), which is the single most
     recognisable thing about a piano's tone.
     ============================================================ */
  /* Notes below the top octave have no content near Nyquist, so they are
     rendered at half rate and left for the buffer source to resample.
     Same sound, a quarter of the work and half the memory. */
  function pianoRate(sr, midi) { return midi <= 74 ? sr / 2 : sr; }

  function pianoSpec(midi, sr) {
    const f0 = mtof(midi);
    const T0 = 11 * Math.pow(2, -(midi - 21) / 34) + 0.45;
    const dur = Math.min(T0 * 0.8, 5);
    const B = 0.00028 + 0.010 * Math.exp(-(midi - 19) / 9);   // string stiffness
    const detune = midi >= 40 ? 0.9 : 0;                       // cents, unison spread
    const modes = [];
    for (let k = 1; k <= 18; k++) {
      const fk = f0 * k * Math.sqrt(1 + B * k * k);
      if (fk > sr * 0.45) break;
      let g = Math.pow(k, -0.9);
      if (k > 1 && k % 7 === 0) g *= 0.55;                     // striking-point notch
      const Tk = T0 / Math.pow(k, 0.58);
      if (detune && k <= 8) {
        modes.push([fk * Math.pow(2, -detune / 2400), g * 0.55, Tk]);
        modes.push([fk * Math.pow(2, detune / 2400), g * 0.55, Tk * 0.96]);
      } else {
        modes.push([fk, g, Tk]);
      }
    }
    return {
      f0: 1, dur, level: 0.85, seed: 7 + midi, ampNorm: true,
      modes,
      // felt hammers are wide and soft on the bass strings, hard on top
      exc: { ms: 1.1 * Math.pow(2, -(midi - 21) / 60), lp: 0.55, nz: 0.2 },
      noise: { g: 0.05, lp: 5200, hp: 400, a: 0.0004, l1: 1, d1: 0.006, l2: 0.05, d2: 0.03 }
    };
  }

  function pianoBuffer(ctx, midi) {
    return U.cache(ctx, 'pf|' + midi, () => {
      const rsr = pianoRate(ctx.sampleRate, midi);
      const data = renderModal(rsr, pianoSpec(midi, rsr));
      const b = ctx.createBuffer(1, data.length, rsr);
      b.getChannelData(0).set(data);
      return b;
    });
  }

  const KEY_PRESETS = [
    { id: 'grand', name: 'Grand Piano' },
    { id: 'rhodes', name: 'Electric Piano' },
    { id: 'organ', name: 'Drawbar Organ' },
    { id: 'pad', name: 'Warm Pad' },
    { id: 'lead', name: 'Synth Lead' },
    { id: 'bells', name: 'Bells' }
  ];

  const KEYS = {
    grand(ctx, dest, when, midi, v) {
      const m = U.clamp(Math.round(midi), 21, 108);
      const src = ctx.createBufferSource();
      src.buffer = pianoBuffer(ctx, m);
      src.playbackRate.value = Math.pow(2, U.rand(-0.0006, 0.0006));
      const env = gain(ctx, 0);
      env.gain.setValueAtTime(0, when);
      env.gain.linearRampToValueAtTime(Math.pow(v, 1.4) * 0.9, when + 0.002);
      // harder playing opens the tone up
      const tone = filter(ctx, 'lowpass', U.clamp(1100 * Math.pow(17, v), 700, 19000), 0.6);
      src.connect(env); env.connect(tone); tone.connect(dest);
      src.start(when);
      return { out: env, oscs: [src], natural: src.buffer.duration, rel: 0.14 };
    },
    rhodes(ctx, dest, when, midi, v) {
      const f = mtof(midi);
      const out = gain(ctx, 1); out.connect(dest);
      const car = ctx.createOscillator(); car.type = 'sine'; car.frequency.value = f;
      const mod = ctx.createOscillator(); mod.type = 'sine'; mod.frequency.value = f * 2;
      const idx = gain(ctx, 0);
      idx.gain.setValueAtTime(f * 3.2 * v, when);
      idx.gain.exponentialRampToValueAtTime(Math.max(EPS, f * 0.12), when + 0.55);
      mod.connect(idx); idx.connect(car.frequency);
      const env = gain(ctx, 0);
      const a = v * 0.42;
      env.gain.setValueAtTime(0, when);
      env.gain.linearRampToValueAtTime(a, when + 0.005);
      env.gain.exponentialRampToValueAtTime(Math.max(EPS, a * 0.02), when + 4.2);
      car.connect(env); env.connect(out);
      const b = ctx.createOscillator(); b.type = 'triangle'; b.frequency.value = f * 6;
      const bg = gain(ctx, 0);
      bg.gain.setValueAtTime(v * 0.09, when);
      bg.gain.exponentialRampToValueAtTime(EPS, when + 0.12);
      b.connect(bg); bg.connect(out);
      car.start(when); mod.start(when); b.start(when);
      b.stop(when + 0.2);
      car.stop(when + 4.5); mod.stop(when + 4.5);
      return { out: env, oscs: [car, mod], natural: 4.5, rel: 0.22 };
    },
    organ(ctx, dest, when, midi, v) {
      const f = mtof(midi);
      const env = gain(ctx, 0);
      env.connect(dest);
      const bars = [[0.5, 0.5], [1, 1], [1.5, 0.42], [2, 0.55], [3, 0.24], [4, 0.28], [6, 0.14], [8, 0.16]];
      const oscs = [];
      const nyq = ctx.sampleRate * 0.45;
      bars.forEach(([r, a]) => {
        const pf = f * r;
        if (pf > nyq) return;
        const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.value = pf;
        const g = gain(ctx, a * 0.13 * v);
        o.connect(g); g.connect(env);
        o.start(when); oscs.push(o);
      });
      env.gain.setValueAtTime(0, when);
      env.gain.linearRampToValueAtTime(1, when + 0.012);
      const n = noiseSrc(ctx, when, 0.012);
      const hp = filter(ctx, 'highpass', 3000, 0.7);
      const ng = gain(ctx, 0);
      ng.gain.setValueAtTime(v * 0.10, when);
      ng.gain.exponentialRampToValueAtTime(EPS, when + 0.012);
      n.connect(hp); hp.connect(ng); ng.connect(dest);
      return { out: env, oscs, natural: null, rel: 0.05 };
    },
    pad(ctx, dest, when, midi, v) {
      const f = mtof(midi);
      const env = gain(ctx, 0);
      const lp = filter(ctx, 'lowpass', 500, 3);
      lp.connect(env); env.connect(dest);
      const oscs = [];
      [-7, 0, 7].forEach(cents => {
        const o = ctx.createOscillator();
        o.type = 'sawtooth';
        o.frequency.value = f * Math.pow(2, cents / 1200);
        const g = gain(ctx, 0.22);
        o.connect(g); g.connect(lp);
        o.start(when); oscs.push(o);
      });
      const sub = ctx.createOscillator(); sub.type = 'sine'; sub.frequency.value = f / 2;
      const sg = gain(ctx, 0.10); sub.connect(sg); sg.connect(lp);
      sub.start(when); oscs.push(sub);
      lp.frequency.setValueAtTime(400, when);
      lp.frequency.linearRampToValueAtTime(f * 4 + 800, when + 1.4);
      env.gain.setValueAtTime(0, when);
      env.gain.linearRampToValueAtTime(v * 0.4, when + 0.55);
      return { out: env, oscs, natural: null, rel: 0.9 };
    },
    lead(ctx, dest, when, midi, v) {
      const f = mtof(midi);
      const env = gain(ctx, 0);
      const lp = filter(ctx, 'lowpass', 800, 9);
      lp.connect(env); env.connect(dest);
      const o1 = ctx.createOscillator(); o1.type = 'sawtooth'; o1.frequency.value = f;
      const o2 = ctx.createOscillator(); o2.type = 'square'; o2.frequency.value = f;
      o2.detune.value = 9;
      const g1 = gain(ctx, 0.3), g2 = gain(ctx, 0.18);
      o1.connect(g1); g1.connect(lp);
      o2.connect(g2); g2.connect(lp);
      lp.frequency.setValueAtTime(f * 10 + 1200, when);
      lp.frequency.exponentialRampToValueAtTime(Math.max(200, f * 3), when + 0.35);
      env.gain.setValueAtTime(0, when);
      env.gain.linearRampToValueAtTime(v * 0.42, when + 0.012);
      env.gain.setTargetAtTime(v * 0.3, when + 0.02, 0.4);
      o1.start(when); o2.start(when);
      return { out: env, oscs: [o1, o2], natural: null, rel: 0.15 };
    },
    bells(ctx, dest, when, midi, v) {
      const f = mtof(midi);
      const out = gain(ctx, 1); out.connect(dest);
      const car = ctx.createOscillator(); car.type = 'sine'; car.frequency.value = f;
      const mod = ctx.createOscillator(); mod.type = 'sine'; mod.frequency.value = f * 3.5;
      const idx = gain(ctx, 0);
      idx.gain.setValueAtTime(f * 4 * v, when);
      idx.gain.exponentialRampToValueAtTime(Math.max(EPS, f * 0.05), when + 1.6);
      mod.connect(idx); idx.connect(car.frequency);
      const env = gain(ctx, 0);
      env.gain.setValueAtTime(0, when);
      env.gain.linearRampToValueAtTime(v * 0.34, when + 0.004);
      env.gain.exponentialRampToValueAtTime(EPS, when + 3.4);
      car.connect(env); env.connect(out);
      car.start(when); mod.start(when);
      car.stop(when + 3.6); mod.stop(when + 3.6);
      return { out: env, oscs: [car, mod], natural: 3.6, rel: 0.3 };
    }
  };

  inst.keys = {
    type: 'keys',
    label: 'Keys',
    presets: KEY_PRESETS,
    warmup(ctx, presetId) {
      if (presetId !== 'grand') return [];
      const jobs = [];
      for (let m = 48; m <= 76; m++) jobs.push(() => pianoBuffer(ctx, m));
      return jobs;
    },
    createChain(ctx, presetId) {
      const input = gain(ctx, 1);
      const t0 = ctx.currentTime;
      if (presetId === 'rhodes') {
        const trem = gain(ctx, 1);
        const lfo = ctx.createOscillator(); lfo.type = 'sine'; lfo.frequency.value = 4.6;
        const amt = gain(ctx, 0.22);
        lfo.connect(amt); amt.connect(trem.gain);
        lfo.start(t0);
        const tone = filter(ctx, 'peaking', 2400, 1.0, 3);
        const out = gain(ctx, 1);
        return chainUp([input, tone, trem, out]);
      }
      if (presetId === 'organ') {
        const dly = ctx.createDelay(0.05);
        dly.delayTime.value = 0.006;
        const lfo = ctx.createOscillator(); lfo.type = 'sine'; lfo.frequency.value = 5.8;
        const amt = gain(ctx, 0.0022);
        lfo.connect(amt); amt.connect(dly.delayTime);
        const trem = gain(ctx, 1);
        const lfo2 = ctx.createOscillator(); lfo2.type = 'sine'; lfo2.frequency.value = 5.8;
        const amt2 = gain(ctx, 0.14);
        lfo2.connect(amt2); amt2.connect(trem.gain);
        lfo.start(t0); lfo2.start(t0);
        const dry = gain(ctx, 0.6), wet = gain(ctx, 0.75);
        const out = gain(ctx, 1);
        input.connect(dry); dry.connect(trem);
        input.connect(dly); dly.connect(wet); wet.connect(trem);
        trem.connect(out);
        return { input, output: out };
      }
      if (presetId === 'pad' || presetId === 'bells') {
        const out = gain(ctx, 1);
        const dry = gain(ctx, 0.7);
        input.connect(dry); dry.connect(out);
        [[0.014, 0.31, 0.0035], [0.021, 0.23, 0.0028]].forEach(([base, rate, depth]) => {
          const d = ctx.createDelay(0.1); d.delayTime.value = base;
          const l = ctx.createOscillator(); l.type = 'sine'; l.frequency.value = rate;
          const a = gain(ctx, depth);
          l.connect(a); a.connect(d.delayTime); l.start(t0);
          const w = gain(ctx, 0.4);
          input.connect(d); d.connect(w); w.connect(out);
        });
        return { input, output: out };
      }
      if (presetId === 'lead') {
        const drv = shaper(ctx, 2.2);
        const lp = filter(ctx, 'lowpass', 8000, 0.7);
        const out = gain(ctx, 0.8);
        return chainUp([input, drv, lp, out]);
      }
      // grand: a little soundboard lift and air
      const hp = filter(ctx, 'highpass', 40, 0.7);
      const body = filter(ctx, 'peaking', 210, 1.1, 2);
      const air = filter(ctx, 'peaking', 6000, 0.9, 2.5);
      const out = gain(ctx, 1);
      return chainUp([input, hp, body, air, out]);
    },
    play(ctx, dest, when, ev) {
      const fn = KEYS[ev.preset] || KEYS.grand;
      const v = U.clamp(ev.vel == null ? 0.85 : ev.vel, 0.05, 1.2);
      const voice = fn(ctx, dest, when, ev.note, v, ev.dur);
      let stopped = false;
      const stop = t => {
        if (stopped) return; stopped = true;
        release(voice.out.gain, t, voice.rel / 3);
        const off = t + voice.rel * 4 + 0.05;
        voice.oscs.forEach(o => { try { o.stop(off); } catch (e) { } });
      };
      if (ev.dur != null) {
        stop(when + Math.max(0.05, ev.dur));
      } else if (voice.natural == null) {
        setTimeout(() => stop(ctx.currentTime), 20000);
      }
      return { stop };
    }
  };

  /* ---------------- registry ---------------- */
  inst.byType = { drums: inst.drums, guitar: inst.guitar, bass: inst.bass, keys: inst.keys };
  inst.get = t => inst.byType[t] || inst.drums;

  inst.drums._pianoSpec = pianoSpec;

  /* collect the render jobs needed to make a track instant to play */
  inst.warmupJobs = function (ctx, type, preset) {
    const I = inst.get(type);
    return I.warmup ? I.warmup(ctx, preset) : [];
  };

})(window.GB = window.GB || {});
