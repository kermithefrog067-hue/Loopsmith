/* ============================================================
   project.js — song model, per-track audio runtime, save / load,
                and the offline bounce renderer.
   ============================================================ */
(function (GB) {
  'use strict';

  const U = GB.util;
  const STORE_KEY = 'loopsmith.project.v1';
  const LEGACY_KEY = 'garagebands.project.v1';   // pre-rebrand; read once, then retired

  /* The saved song, wherever it still lives. Songs written before the
     rebrand sit under the old key: adopt one the first time we find it
     so nobody loses work to a rename, and drop the old copy once it has
     been carried across. */
  function readStored() {
    try {
      const cur = localStorage.getItem(STORE_KEY);
      if (cur) return cur;
      const old = localStorage.getItem(LEGACY_KEY);
      if (!old) return null;
      localStorage.setItem(STORE_KEY, old);
      localStorage.removeItem(LEGACY_KEY);
      return old;
    } catch (e) { return null; }
  }

  const TYPE_INFO = {
    drums: { color: '#ff9a34', name: 'Drums', preset: 'rock', root: 60 },
    bass: { color: '#9b7bf0', name: 'Bass', preset: 'finger', root: 33 },
    guitar: { color: '#ffd34a', name: 'Guitar', preset: 'clean', root: 52 },
    keys: { color: '#4ad2a0', name: 'Keys', preset: 'grand', root: 60 }
  };
  GB.TYPE_INFO = TYPE_INFO;

  let uid = 1;
  function nextId() { return 't' + (uid++); }

  /* Starting settings for the two shared send buses. Handed out as a
     fresh copy every time so nothing can edit the defaults themselves. */
  function defaultSend() {
    return { rev: { size: 2.6, decay: 2.4, cut: 240, level: 0.9 },
             del: { mul: 1, fb: 0.34, tone: 2600, level: 0.85 } };
  }

  /* A fresh insert rack. Kept as plain data so it saves, loads and
     bounces with the song like everything else. */
  GB.newFx = function () {
    const d = GB.FX_DEFAULTS;
    return {
      dist: { on: d.dist.on, drive: d.dist.drive, tone: d.dist.tone, mix: d.dist.mix },
      eq: { lo: d.eq.lo, mid: d.eq.mid, hi: d.eq.hi, midF: d.eq.midF },
      cho: { on: d.cho.on, rate: d.cho.rate, depth: d.cho.depth, mix: d.cho.mix }
    };
  };

  /* Is anything switched on in this channel's insert rack? Lights the
     FX buttons so you can see which instruments are being processed
     without opening each one.

     Deliberately ignores the reverb and delay sends: every new channel
     starts with a little reverb, so counting those would light every
     button on a brand-new song and tell you nothing. */
  GB.fxActive = function (track) {
    const f = GB.fixFx(track);
    return !!(f.dist.on || f.cho.on || f.eq.lo || f.eq.mid || f.eq.hi);
  };

  /* Songs saved before the insert rack existed have no `fx`, and a
     half-written one is worse than none — fill in whatever is missing. */
  GB.fixFx = function (track) {
    const base = GB.newFx();
    const f = track.fx || {};
    ['dist', 'eq', 'cho'].forEach(k => {
      base[k] = Object.assign(base[k], f[k] || {});
    });
    track.fx = base;
    return base;
  };

  function makeTrack(type, name) {
    const info = TYPE_INFO[type];
    return {
      id: nextId(),
      type,
      name: name || info.name,
      preset: info.preset,
      color: info.color,
      root: info.root,    // pitch a step-sequencer step plays on this channel
      notes: [],          // {b:beat, n:midi, p:padId, v:vel, d:durBeats}
      stepPad: type === 'drums' ? 'kick' : null,   // which pad the rack row edits
      vol: 0.8,
      pan: 0,
      mute: false,
      solo: false,
      rev: type === 'drums' ? 0.06 : 0.16,
      del: 0,
      fx: GB.newFx(),
      armed: false
    };
  }
  GB.makeTrack = makeTrack;

  /* ---------------- default song ---------------- */
  function demoDrums() {
    const n = [];
    const add = (b, p, v) => n.push({ b, p, v, n: null, d: 0.25 });
    for (let bar = 0; bar < 2; bar++) {
      const o = bar * 4;
      add(o + 0, 'kick', 1.0);
      add(o + 0.75, 'kick', 0.72);
      add(o + 2.5, 'kick', 0.9);
      add(o + 1, 'snare', 0.95);
      add(o + 3, 'snare', 0.95);
      for (let i = 0; i < 8; i++) {
        const b = o + i * 0.5;
        if (bar === 1 && i === 7) add(b, 'hho', 0.6);
        else add(b, 'hhc', i % 2 ? 0.5 : 0.8);
      }
    }
    add(0, 'crash', 0.6);
    return n.sort((a, b) => a.b - b.b);
  }

  function defaultProject() {
    uid = 1;
    const p = {
      name: 'Untitled Song',
      bpm: 100,
      bars: 16,
      beatsPerBar: 4,
      key: 'G',
      quantize: 0.25,
      metronome: false,
      countIn: 4,
      master: 0.85,
      swing: 0,
      loop: { on: true, start: 0, end: 8 },
      // the two shared send effects every channel lands in
      send: defaultSend(),
      tracks: [
        makeTrack('drums'),
        makeTrack('bass'),
        makeTrack('guitar', 'Electric Guitar'),
        makeTrack('keys')
      ]
    };
    p.tracks[0].notes = demoDrums();
    p.tracks[0].armed = true;
    return p;
  }
  GB.defaultProject = defaultProject;

  const P = GB.project = defaultProject();
  GB.selectedTrackId = P.tracks[0].id;

  GB.selectedTrack = function () {
    return P.tracks.find(t => t.id === GB.selectedTrackId) || P.tracks[0];
  };
  GB.trackById = id => P.tracks.find(t => t.id === id);

  GB.spb = () => 60 / P.bpm;                       // seconds per beat
  GB.songBeats = () => P.bars * P.beatsPerBar;

  /* ============================================================
     Runtime: mixer channel + instrument chain for each track
     ============================================================ */
  const rt = GB.rt = new Map();

  GB.buildRuntime = function (track) {
    const ctx = GB.audio.ctx;
    const old = rt.get(track.id);
    if (old) { try { old.chain.output.disconnect(); } catch (e) { } }
    const channel = old ? old.channel : GB.audio.mixer.createChannel(true);
    const chain = GB.inst.get(track.type).createChain(ctx, track.preset);
    chain.output.connect(channel.input);
    const r = { channel, chain, preset: track.preset };
    rt.set(track.id, r);
    GB.applyMix(track);
    return r;
  };

  GB.runtimeFor = function (track) {
    let r = rt.get(track.id);
    if (!r || r.preset !== track.preset) r = GB.buildRuntime(track);
    return r;
  };

  GB.anySolo = () => P.tracks.some(t => t.solo);

  GB.applyMix = function (track) {
    const r = rt.get(track.id);
    if (!r) return;
    const ctx = GB.audio.ctx;
    const solo = GB.anySolo();
    const audible = !track.mute && (!solo || track.solo);
    const g = audible ? track.vol : 0;
    r.channel.vol.gain.setTargetAtTime(g, ctx.currentTime, 0.01);
    if (r.channel.pan) r.channel.pan.pan.setTargetAtTime(track.pan, ctx.currentTime, 0.01);
    r.channel.revSend.gain.setTargetAtTime(track.rev * (audible ? 1 : 0), ctx.currentTime, 0.02);
    r.channel.delSend.gain.setTargetAtTime(track.del * (audible ? 1 : 0), ctx.currentTime, 0.02);
    if (r.channel.fx) r.channel.fx.set(GB.fixFx(track));
  };

  /* push the shared send-bus settings at a mixer (live or offline) */
  GB.applySends = function (mixer) {
    const s = P.send;
    if (!s || !mixer) return;
    if (mixer.setReverb) mixer.setReverb(s.rev);
    if (mixer.setDelay) mixer.setDelay(s.del);
  };

  GB.applyAllMix = function () { P.tracks.forEach(GB.applyMix); };

  GB.initRuntime = function () {
    // the scheduler binary-searches these, so they must be in time order
    P.tracks.forEach(t => t.notes.sort((a, b) => a.b - b.b));
    P.tracks.forEach(GB.buildRuntime);
    GB.applySends(GB.audio.mixer);
    GB.audio.mixer.masterGain.gain.value = P.master;
  };

  /* ============================================================
     Note helpers
     ============================================================ */
  GB.sortNotes = t => t.notes.sort((a, b) => a.b - b.b);

  GB.addNote = function (track, note) {
    track.notes.push(note);
    GB.sortNotes(track);
    GB.dirty();
  };

  GB.clearTrack = function (track) {
    track.notes.length = 0;
    GB.dirty();
  };

  /* ---- step-sequencer lanes -------------------------------------
     A drum channel shows one lane per pad; a melodic channel shows a
     single lane that triggers its root note. Notes written by the piano
     roll or by recording light up here too. */
  GB.laneMatch = function (lane, n) {
    return lane.pad ? n.p === lane.pad : (n.n != null && n.n === lane.note);
  };
  GB.laneAny = function (lane, n) {
    return lane.pad ? n.p === lane.pad : n.n != null;
  };
  GB.stepAt = function (track, lane, beat) {
    return track.notes.findIndex(n =>
      Math.abs(n.b - beat) < 0.02 && GB.laneAny(lane, n));
  };
  GB.toggleStep = function (track, lane, beat, on) {
    const idx = GB.stepAt(track, lane, beat);
    if (on && idx < 0) {
      track.notes.push({
        b: beat, n: lane.pad ? null : lane.note, p: lane.pad || null,
        v: 0.9, d: lane.pad ? 0.25 : 1
      });
      GB.sortNotes(track);
    } else if (!on && idx >= 0) {
      track.notes.splice(idx, 1);
    } else return false;
    GB.dirty();
    return true;
  };

  GB.CORE_PADS = ['kick', 'snare', 'hhc', 'hho'];
  GB.rackLanes = function (track) {
    if (track.type !== 'drums') return [{ note: track.root, label: U.noteName(track.root) }];
    const used = new Set(track.notes.map(n => n.p).filter(Boolean));
    const pads = GB.inst.drums.pads.filter(p =>
      track.showAllPads || used.has(p.id) || GB.CORE_PADS.indexOf(p.id) >= 0);
    return pads.map(p => ({ pad: p.id, label: p.name }));
  };

  /* quantize a beat position to the current grid, wrapped into the cycle */
  GB.quantizeBeat = function (b) {
    const q = P.quantize;
    let out = q > 0 ? Math.round(b / q) * q : b;
    if (P.loop.on) {
      const len = P.loop.end - P.loop.start;
      if (len > 0) {
        if (out >= P.loop.end - 1e-6) out = P.loop.start + ((out - P.loop.start) % len);
        if (out < P.loop.start) out = P.loop.start;
      }
    }
    const total = GB.songBeats();
    if (out >= total) out = out % total;
    return Math.max(0, out);
  };

  /* ============================================================
     Persistence
     ============================================================ */
  function serialize() {
    return JSON.stringify({
      v: 2,
      name: P.name, bpm: P.bpm, bars: P.bars, beatsPerBar: P.beatsPerBar,
      key: P.key, quantize: P.quantize, metronome: P.metronome, countIn: P.countIn,
      master: P.master, swing: P.swing || 0, loop: P.loop, send: P.send,
      tracks: P.tracks.map(t => ({
        id: t.id, type: t.type, name: t.name, preset: t.preset, color: t.color,
        vol: t.vol, pan: t.pan, mute: t.mute, solo: t.solo, rev: t.rev, del: t.del,
        armed: t.armed, root: t.root, stepPad: t.stepPad, showAllPads: !!t.showAllPads, fx: t.fx,
        notes: t.notes.map(n => ({ b: +n.b.toFixed(5), n: n.n, p: n.p, v: +(n.v || 1).toFixed(3), d: +(n.d || 0.25).toFixed(4) }))
      }))
    });
  }
  GB.serialize = serialize;

  GB.loadFrom = function (json) {
    const o = typeof json === 'string' ? JSON.parse(json) : json;
    if (!o || !Array.isArray(o.tracks)) throw new Error('Not a Loopsmith project');
    P.name = o.name || 'Untitled Song';
    P.bpm = U.clamp(+o.bpm || 100, 40, 240);
    P.bars = U.clamp(+o.bars || 16, 1, 256);
    P.beatsPerBar = +o.beatsPerBar || 4;
    P.key = o.key || 'G';
    /* `== null` rather than `||` throughout: snap of "none", a swing of 0
       and a loop starting at bar 1 are all legitimate saved values, and a
       falsy test would quietly swap them for the defaults. */
    P.quantize = o.quantize == null ? 0.25 : +o.quantize;
    P.metronome = !!o.metronome;
    P.countIn = o.countIn == null ? 4 : +o.countIn;
    P.master = o.master == null ? 0.85 : +o.master;
    P.swing = o.swing == null ? 0 : +o.swing;
    const L = o.loop || {};
    P.loop = {
      on: !!L.on,
      start: L.start == null ? 0 : +L.start,
      end: L.end == null ? 8 : +L.end
    };
    const dS = defaultSend();
    P.send = {
      rev: Object.assign(dS.rev, (o.send && o.send.rev) || {}),
      del: Object.assign(dS.del, (o.send && o.send.del) || {})
    };

    // drop old runtime
    rt.forEach(r => { try { r.chain.output.disconnect(); } catch (e) { } });
    rt.clear();

    P.tracks = o.tracks.map(t => {
      const base = makeTrack(t.type || 'keys', t.name);
      base.preset = t.preset || base.preset;
      base.color = t.color || base.color;
      base.vol = t.vol == null ? 0.8 : +t.vol;
      base.pan = +t.pan || 0;
      base.mute = !!t.mute; base.solo = !!t.solo;
      base.rev = +t.rev || 0; base.del = +t.del || 0;
      base.armed = !!t.armed;
      base.fx = t.fx; GB.fixFx(base);       // older songs simply have none
      if (t.root != null) base.root = +t.root;
      if (t.stepPad !== undefined) base.stepPad = t.stepPad;
      base.showAllPads = !!t.showAllPads;
      base.notes = (t.notes || []).map(n => ({
        b: +n.b, n: n.n == null ? null : +n.n, p: n.p || null,
        v: n.v == null ? 1 : +n.v, d: n.d == null ? 0.25 : +n.d
      })).sort((a, b) => a.b - b.b);
      return base;
    });
    if (!P.tracks.length) P.tracks.push(makeTrack('drums'));
    GB.selectedTrackId = P.tracks[0].id;
    GB.initRuntime();
    GB.applySends(GB.audio.mixer);
    GB.audio.mixer.masterGain.gain.value = P.master;
  };

  let saveTimer = null;
  GB.dirty = function () {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(GB.saveLocal, 900);
  };

  /* Returns whether the song actually reached storage. A full quota or a
     locked-down private window both fail here, and a save that quietly
     did nothing while the UI said "Saved" is how work goes missing. */
  GB.saveLocal = function () {
    clearTimeout(saveTimer);
    saveTimer = null;
    try {
      localStorage.setItem(STORE_KEY, serialize());
      GB.saveError = null;
      return true;
    } catch (e) {
      GB.saveError = (e && e.name === 'QuotaExceededError')
        ? 'this browser is out of storage space'
        : 'this browser is blocking storage';
      return false;
    }
  };

  /* A pending autosave is up to 900ms away; don't let closing the tab
     beat it. */
  window.addEventListener('beforeunload', function () {
    if (saveTimer) GB.saveLocal();
  });

  GB.hasLocal = function () {
    return !!readStored();
  };
  GB.loadLocal = function () {
    try {
      const s = readStored();
      if (!s) return false;
      GB.loadFrom(s);
      return true;
    } catch (e) { return false; }
  };

  /* ============================================================
     Offline bounce — renders the whole arrangement to a WAV
     ============================================================ */
  GB.bounce = async function (onProgress) {
    const sr = GB.audio.ctx.sampleRate;
    const spb = GB.spb();
    const songSec = GB.songBeats() * spb;
    const tail = 3.0;
    const total = Math.ceil((songSec + tail) * sr);
    const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    const ctx = new OAC(2, total, sr);

    const mixer = new GB.Mixer(ctx, ctx.destination, { master: P.master });
    mixer.setDelayTime(spb * 0.75);
    GB.applySends(mixer);          // the bounce hears the same two buses

    const solo = GB.anySolo();
    P.tracks.forEach(track => {
      const audible = !track.mute && (!solo || track.solo);
      if (!audible || !track.notes.length) return;
      const ch = mixer.createChannel(false);
      ch.vol.gain.value = track.vol;
      if (ch.pan) ch.pan.pan.value = track.pan;
      ch.revSend.gain.value = track.rev;
      ch.delSend.gain.value = track.del;
      if (ch.fx) ch.fx.set(GB.fixFx(track));       // inserts bounce too
      const chain = GB.inst.get(track.type).createChain(ctx, track.preset);
      chain.output.connect(ch.input);
      const I = GB.inst.get(track.type);
      track.notes.forEach(n => {
        const when = n.b * spb;
        if (when >= songSec) return;
        I.play(ctx, chain.input, when, {
          note: n.n, pad: n.p, vel: n.v, preset: track.preset,
          dur: n.d != null ? Math.max(0.05, n.d * spb) : undefined
        });
      });
    });

    if (onProgress) onProgress(0.15);
    const rendered = await ctx.startRendering();
    if (onProgress) onProgress(0.9);
    return GB.encodeWav(rendered);
  };

})(window.GB = window.GB || {});
