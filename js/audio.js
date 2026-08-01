/* ============================================================
   audio.js — audio context, mixer/bus architecture, WAV encoder
   ============================================================
   Everything in here is written so the exact same graph can be
   built inside an OfflineAudioContext, which is what makes
   "Bounce to WAV" possible (see GB.audio.bounce in project.js).
   ============================================================ */
(function (GB) {
  'use strict';

  /* ---------------- small helpers ---------------- */
  const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

  const U = GB.util = {
    midiToFreq: m => 440 * Math.pow(2, (m - 69) / 12),
    noteName: m => NOTE_NAMES[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1),
    pitchClass: m => NOTE_NAMES[((m % 12) + 12) % 12],
    clamp: (v, a, b) => v < a ? a : v > b ? b : v,
    rand: (a, b) => a + Math.random() * (b - a),
    // exponential ramps hate zero
    EPS: 0.0001
  };

  /* ---------------- noise buffers (cached per context) --------- */
  const noiseCache = new WeakMap();
  U.noise = function (ctx, seconds) {
    seconds = seconds || 2;
    let m = noiseCache.get(ctx);
    if (!m) { m = new Map(); noiseCache.set(ctx, m); }
    const key = seconds;
    if (m.has(key)) return m.get(key);
    const len = Math.floor(ctx.sampleRate * seconds);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    m.set(key, buf);
    return buf;
  };

  /* Per-context cache for rendered instrument buffers.
     U.cache  — bounded LRU, for pitched instruments (one buffer per note).
     U.pin    — unbounded, for the drum kit (a small fixed set). */
  const objCache = new WeakMap();
  const pinCache = new WeakMap();
  const CACHE_MAX = 128;

  U.cache = function (ctx, key, make) {
    let m = objCache.get(ctx);
    if (!m) { m = new Map(); objCache.set(ctx, m); }
    if (m.has(key)) {
      const v = m.get(key);
      m.delete(key); m.set(key, v);     // touch: move to the end
      return v;
    }
    const v = make();
    m.set(key, v);
    if (m.size > CACHE_MAX) m.delete(m.keys().next().value);
    return v;
  };

  U.pin = function (ctx, key, make) {
    let m = pinCache.get(ctx);
    if (!m) { m = new Map(); pinCache.set(ctx, m); }
    if (!m.has(key)) m.set(key, make());
    return m.get(key);
  };
  U.pinned = function (ctx, key) {
    const m = pinCache.get(ctx);
    return !!(m && m.has(key));
  };

  /* deterministic PRNG so a given "variant" always renders the same way */
  U.lcg = function (seed) {
    let s = (seed >>> 0) || 1;
    return function () {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return s / 4294967296;
    };
  };

  /* ---------------- reverb impulse response -------------------- */
  function makeImpulse(ctx, seconds, decay) {
    const sr = ctx.sampleRate;
    const pre = Math.floor(sr * 0.012);
    const len = Math.floor(sr * seconds);
    const buf = ctx.createBuffer(2, len, sr);
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < len; i++) {
        if (i < pre) { d[i] = 0; continue; }
        const t = (i - pre) / (len - pre);
        // one-pole lowpassed noise => darker, less "spray can"
        lp = lp + ((Math.random() * 2 - 1) - lp) * 0.42;
        let v = lp * Math.pow(1 - t, decay);
        // a few early reflections give it a room shape
        if (i - pre < sr * 0.09 && Math.random() < 0.0012) v += (Math.random() * 2 - 1) * 0.5;
        d[i] = v;
      }
    }
    return buf;
  }

  U.makeImpulse = makeImpulse;

  /* ---------------- waveshaper curves -------------------------- */
  U.driveCurve = function (amount) {
    const n = 2048, curve = new Float32Array(n);
    const k = amount;
    for (let i = 0; i < n; i++) {
      const x = (i / (n - 1)) * 2 - 1;
      curve[i] = Math.tanh(x * k) / Math.tanh(k);
    }
    return curve;
  };

  /* ============================================================
     Mixer — one per audio context.
     track -> [channel gain] -> [panner] -> master bus
                             \-> reverb send -> convolver -\
                             \-> delay send  -> delay ------> master bus
     ============================================================ */
  class Mixer {
    constructor(ctx, destination, opts) {
      opts = opts || {};
      this.ctx = ctx;
      this.channels = [];

      this.busIn = ctx.createGain();

      this.comp = ctx.createDynamicsCompressor();
      this.comp.threshold.value = -14;
      this.comp.knee.value = 22;
      this.comp.ratio.value = 3;
      this.comp.attack.value = 0.005;
      this.comp.release.value = 0.18;

      this.masterGain = ctx.createGain();
      this.masterGain.gain.value = opts.master != null ? opts.master : 0.85;

      // safety limiter so pile-ups never clip hard
      this.limiter = ctx.createDynamicsCompressor();
      this.limiter.threshold.value = -1.5;
      this.limiter.knee.value = 0;
      this.limiter.ratio.value = 20;
      this.limiter.attack.value = 0.002;
      this.limiter.release.value = 0.06;

      this.busIn.connect(this.comp);
      this.comp.connect(this.masterGain);
      this.masterGain.connect(this.limiter);
      this.limiter.connect(destination);

      // --- reverb bus
      this.reverb = ctx.createConvolver();
      this.reverb.buffer = makeImpulse(ctx, 2.6, 2.4);
      this.reverbPre = ctx.createBiquadFilter();
      this.reverbPre.type = 'highpass';
      this.reverbPre.frequency.value = 240;
      this.reverbReturn = ctx.createGain();
      this.reverbReturn.gain.value = 0.9;
      this.reverbPre.connect(this.reverb);
      this.reverb.connect(this.reverbReturn);
      this.reverbReturn.connect(this.busIn);

      // --- delay bus (tempo synced by transport)
      this.delay = ctx.createDelay(2);
      this.delay.delayTime.value = 0.375;
      this.delayFb = ctx.createGain();
      this.delayFb.gain.value = 0.34;
      this.delayLP = ctx.createBiquadFilter();
      this.delayLP.type = 'lowpass';
      this.delayLP.frequency.value = 2600;
      this.delayReturn = ctx.createGain();
      this.delayReturn.gain.value = 0.85;
      this.delay.connect(this.delayLP);
      this.delayLP.connect(this.delayFb);
      this.delayFb.connect(this.delay);
      this.delay.connect(this.delayReturn);
      this.delayReturn.connect(this.busIn);

      // --- metronome goes straight to the master gain (never bounced)
      this.clickBus = ctx.createGain();
      this.clickBus.gain.value = 0.5;
      this.clickBus.connect(this.masterGain);
    }

    setDelayTime(sec) {
      this._syncSec = sec;
      if (this._delMul == null) this._delMul = 1;
      try { this.delay.delayTime.setTargetAtTime(sec * this._delMul, this.ctx.currentTime, 0.05); }
      catch (e) { this.delay.delayTime.value = sec * this._delMul; }
    }

    /* --- the two send effects, shared by every channel --- */
    setReverb(o) {
      const t = this.ctx.currentTime;
      if (o.size != null || o.decay != null) {
        // a new impulse is the only honest way to change a room's size
        this._revSize = o.size != null ? o.size : (this._revSize || 2.6);
        this._revDecay = o.decay != null ? o.decay : (this._revDecay || 2.4);
        this.reverb.buffer = makeImpulse(this.ctx, U.clamp(this._revSize, 0.2, 6),
          U.clamp(this._revDecay, 0.5, 8));
      }
      if (o.cut != null) {
        try { this.reverbPre.frequency.setTargetAtTime(U.clamp(o.cut, 40, 2000), t, 0.05); }
        catch (e) { }
      }
      if (o.level != null) {
        try { this.reverbReturn.gain.setTargetAtTime(U.clamp(o.level, 0, 2), t, 0.05); }
        catch (e) { }
      }
    }

    setDelay(o) {
      const t = this.ctx.currentTime;
      if (o.mul != null) { this._delMul = o.mul; this.setDelayTime(this._syncSec || 0.375); }
      if (o.fb != null) {
        try { this.delayFb.gain.setTargetAtTime(U.clamp(o.fb, 0, 0.92), t, 0.05); } catch (e) { }
      }
      if (o.tone != null) {
        try { this.delayLP.frequency.setTargetAtTime(U.clamp(o.tone, 300, 16000), t, 0.05); }
        catch (e) { }
      }
      if (o.level != null) {
        try { this.delayReturn.gain.setTargetAtTime(U.clamp(o.level, 0, 2), t, 0.05); } catch (e) { }
      }
    }

    createChannel(withMeter) {
      const ctx = this.ctx;
      const input = ctx.createGain();            // instrument chain plugs in here
      const pan = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
      const vol = ctx.createGain();
      const revSend = ctx.createGain();
      const delSend = ctx.createGain();
      revSend.gain.value = 0;
      delSend.gain.value = 0;

      // --- inserts, in the order a real strip has them:
      //     distortion -> EQ -> chorus -> fader -> sends
      const fx = new Inserts(ctx);
      if (pan) { input.connect(fx.input); fx.output.connect(pan); pan.connect(vol); }
      else { input.connect(fx.input); fx.output.connect(vol); }
      const inputRaw = input;
      // keep the old contract: `input` is still where instruments plug in
      void inputRaw;

      vol.connect(this.busIn);
      vol.connect(revSend); revSend.connect(this.reverbPre);
      vol.connect(delSend); delSend.connect(this.delay);

      const ch = { input, fx, pan, vol, revSend, delSend, analyser: null };

      if (withMeter && ctx.createAnalyser) {
        const an = ctx.createAnalyser();
        an.fftSize = 256;
        an.smoothingTimeConstant = 0.3;
        vol.connect(an);
        ch.analyser = an;
        ch._buf = new Float32Array(an.fftSize);
      }
      this.channels.push(ch);
      return ch;
    }

    channelLevel(ch) {
      if (!ch.analyser) return 0;
      ch.analyser.getFloatTimeDomainData(ch._buf);
      let sum = 0;
      for (let i = 0; i < ch._buf.length; i++) sum += ch._buf[i] * ch._buf[i];
      return Math.sqrt(sum / ch._buf.length);
    }

    dispose() {
      try { this.limiter.disconnect(); } catch (e) { }
    }
  }
  GB.Mixer = Mixer;

  /* ============================================================
     INSERT RACK — one per channel
     ------------------------------------------------------------
     Distortion, a three-band EQ and a chorus, always built but always
     bypassable. Each effect keeps a dry path and a wet path with a
     crossfade between them, rather than being rewired when you switch
     it off: rewiring a live graph clicks, a gain ramp does not.

     Reverb and delay are not here. They are sends on the shared buses
     (see the Mixer above) because every channel should land in the
     same room — that is what makes a mix sound like one space.
     ============================================================ */
  const FX_DEFAULTS = {
    dist: { on: false, drive: 0.35, tone: 0.5, mix: 1 },
    eq: { lo: 0, mid: 0, hi: 0, midF: 900 },
    cho: { on: false, rate: 1.1, depth: 0.4, mix: 0.5 }
  };
  GB.FX_DEFAULTS = FX_DEFAULTS;

  class Inserts {
    constructor(ctx) {
      this.ctx = ctx;
      this.input = ctx.createGain();
      this.output = ctx.createGain();

      /* ---- distortion: pre-gain into a waveshaper, then a tone tilt ---- */
      const d = this.dist = {
        pre: ctx.createGain(),
        shaper: ctx.createWaveShaper(),
        tone: ctx.createBiquadFilter(),
        post: ctx.createGain(),
        wet: ctx.createGain(),
        dry: ctx.createGain()
      };
      d.shaper.oversample = '4x';
      d.tone.type = 'lowpass'; d.tone.Q.value = 0.7;
      d.wet.gain.value = 0; d.dry.gain.value = 1;
      this.input.connect(d.pre); d.pre.connect(d.shaper);
      d.shaper.connect(d.tone); d.tone.connect(d.post); d.post.connect(d.wet);
      this.input.connect(d.dry);

      const distOut = ctx.createGain();
      d.wet.connect(distOut); d.dry.connect(distOut);

      /* ---- EQ: low shelf, sweepable mid bell, high shelf ---- */
      const q = this.eq = {
        lo: ctx.createBiquadFilter(),
        mid: ctx.createBiquadFilter(),
        hi: ctx.createBiquadFilter()
      };
      q.lo.type = 'lowshelf'; q.lo.frequency.value = 180;
      q.mid.type = 'peaking'; q.mid.frequency.value = 900; q.mid.Q.value = 0.9;
      q.hi.type = 'highshelf'; q.hi.frequency.value = 3600;
      distOut.connect(q.lo); q.lo.connect(q.mid); q.mid.connect(q.hi);

      /* ---- chorus: two delay lines an LFO apart, panned opposite ---- */
      const c = this.cho = {
        wet: ctx.createGain(), dry: ctx.createGain(),
        lfo: ctx.createOscillator(), depthA: ctx.createGain(), depthB: ctx.createGain(),
        dA: ctx.createDelay(0.05), dB: ctx.createDelay(0.05),
        pA: ctx.createStereoPanner ? ctx.createStereoPanner() : null,
        pB: ctx.createStereoPanner ? ctx.createStereoPanner() : null
      };
      c.dA.delayTime.value = 0.012;
      c.dB.delayTime.value = 0.019;
      c.lfo.type = 'sine'; c.lfo.frequency.value = FX_DEFAULTS.cho.rate;
      c.depthA.gain.value = 0; c.depthB.gain.value = 0;
      c.lfo.connect(c.depthA); c.depthA.connect(c.dA.delayTime);
      // the second voice runs off the inverted LFO, so the two never
      // detune the same way at the same moment
      const inv = ctx.createGain(); inv.gain.value = -1;
      c.lfo.connect(inv); inv.connect(c.depthB); c.depthB.connect(c.dB.delayTime);
      try { c.lfo.start(); } catch (e) { }

      q.hi.connect(c.dry);
      q.hi.connect(c.dA); q.hi.connect(c.dB);
      if (c.pA) {
        c.pA.pan.value = -0.7; c.pB.pan.value = 0.7;
        c.dA.connect(c.pA); c.pA.connect(c.wet);
        c.dB.connect(c.pB); c.pB.connect(c.wet);
      } else { c.dA.connect(c.wet); c.dB.connect(c.wet); }
      c.wet.gain.value = 0; c.dry.gain.value = 1;
      c.wet.connect(this.output); c.dry.connect(this.output);

      this.set(FX_DEFAULTS);
    }

    /* `s` is a partial state object; anything omitted is left alone */
    set(s) {
      const t = this.ctx.currentTime, ramp = (p, v) => {
        try { p.setTargetAtTime(v, t, 0.02); } catch (e) { p.value = v; }
      };
      if (s.dist) {
        const d = s.dist, on = d.on !== false && d.on !== undefined ? d.on : false;
        if (d.drive != null) {
          // the knob is 0..1; the curve wants an absolute amount
          this.dist.shaper.curve = U.driveCurve(1 + U.clamp(d.drive, 0, 1) * 44);
          // a fuzz gets loud fast; pull it back as it goes up
          ramp(this.dist.pre.gain, 1 + U.clamp(d.drive, 0, 1) * 3);
          ramp(this.dist.post.gain, 1 / (1 + U.clamp(d.drive, 0, 1) * 1.4));
        }
        if (d.tone != null) {
          ramp(this.dist.tone.frequency, 500 * Math.pow(36, U.clamp(d.tone, 0, 1)));
        }
        const mix = on ? (d.mix == null ? 1 : U.clamp(d.mix, 0, 1)) : 0;
        ramp(this.dist.wet.gain, mix);
        ramp(this.dist.dry.gain, 1 - mix);
      }
      if (s.eq) {
        if (s.eq.lo != null) ramp(this.eq.lo.gain, U.clamp(s.eq.lo, -18, 18));
        if (s.eq.mid != null) ramp(this.eq.mid.gain, U.clamp(s.eq.mid, -18, 18));
        if (s.eq.hi != null) ramp(this.eq.hi.gain, U.clamp(s.eq.hi, -18, 18));
        if (s.eq.midF != null) ramp(this.eq.mid.frequency, U.clamp(s.eq.midF, 120, 8000));
      }
      if (s.cho) {
        const c = s.cho, on = !!c.on;
        if (c.rate != null) ramp(this.cho.lfo.frequency, U.clamp(c.rate, 0.05, 8));
        if (c.depth != null) {
          const d = U.clamp(c.depth, 0, 1) * 0.006;
          ramp(this.cho.depthA.gain, d);
          ramp(this.cho.depthB.gain, d);
        }
        const mix = on ? (c.mix == null ? 0.5 : U.clamp(c.mix, 0, 1)) : 0;
        ramp(this.cho.wet.gain, mix * 0.9);
        ramp(this.cho.dry.gain, 1 - mix * 0.4);   // chorus is an add, not a swap
      }
    }
  }
  GB.Inserts = Inserts;

  /* ============================================================
     Live audio singleton
     ============================================================ */
  const audio = GB.audio = {
    ctx: null,
    mixer: null,
    ready: false,

    init() {
      if (this.ready) return this.ctx;
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC({ latencyHint: 'interactive' });
      this.mixer = new Mixer(this.ctx, this.ctx.destination);

      // master meter
      this.meter = this.ctx.createAnalyser();
      this.meter.fftSize = 512;
      this.meter.smoothingTimeConstant = 0.25;
      this.mixer.masterGain.connect(this.meter);
      this._mbuf = new Float32Array(this.meter.fftSize);

      this.ready = true;
      return this.ctx;
    },

    resume() {
      if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume();
    },

    masterLevel() {
      if (!this.meter) return 0;
      this.meter.getFloatTimeDomainData(this._mbuf);
      let peak = 0;
      for (let i = 0; i < this._mbuf.length; i++) {
        const a = Math.abs(this._mbuf[i]);
        if (a > peak) peak = a;
      }
      return peak;
    },

    /* metronome click — bright blip, accented on beat 1 */
    click(when, accent) {
      const ctx = this.ctx, dest = this.mixer.clickBus;
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = 'square';
      o.frequency.value = accent ? 1600 : 1050;
      g.gain.setValueAtTime(0, when);
      g.gain.linearRampToValueAtTime(accent ? 0.5 : 0.28, when + 0.002);
      g.gain.exponentialRampToValueAtTime(U.EPS, when + 0.055);
      o.connect(g); g.connect(dest);
      o.start(when); o.stop(when + 0.07);
    }
  };

  /* ============================================================
     WAV encoding (16-bit PCM stereo)
     ============================================================ */
  GB.encodeWav = function (audioBuffer) {
    const nCh = Math.min(2, audioBuffer.numberOfChannels);
    const len = audioBuffer.length;
    const sr = audioBuffer.sampleRate;
    const chans = [];
    for (let c = 0; c < nCh; c++) chans.push(audioBuffer.getChannelData(c));

    const bytesPerSample = 2;
    const blockAlign = nCh * bytesPerSample;
    const dataSize = len * blockAlign;
    const buffer = new ArrayBuffer(44 + dataSize);
    const view = new DataView(buffer);

    const str = (off, s) => { for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i)); };
    str(0, 'RIFF');
    view.setUint32(4, 36 + dataSize, true);
    str(8, 'WAVE');
    str(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);          // PCM
    view.setUint16(22, nCh, true);
    view.setUint32(24, sr, true);
    view.setUint32(28, sr * blockAlign, true);
    view.setUint16(32, blockAlign, true);
    view.setUint16(34, 16, true);
    str(36, 'data');
    view.setUint32(40, dataSize, true);

    let off = 44;
    for (let i = 0; i < len; i++) {
      for (let c = 0; c < nCh; c++) {
        let s = chans[c][i];
        s = s < -1 ? -1 : s > 1 ? 1 : s;
        view.setInt16(off, s < 0 ? s * 0x8000 : s * 0x7FFF, true);
        off += 2;
      }
    }
    return new Blob([buffer], { type: 'audio/wav' });
  };

  GB.download = function (blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 1000);
  };

})(window.GB = window.GB || {});
