/* ============================================================
   transport.js — clock, look-ahead scheduler, live note routing
   ============================================================ */
(function (GB) {
  'use strict';

  const U = GB.util;
  const LOOKAHEAD = 0.13;    // seconds of audio scheduled in advance
  const TICK_MS = 20;        // how often the scheduler wakes up
  const CHUNK = 0.125;       // beats scheduled per inner iteration

  function lowerBound(notes, b) {
    let lo = 0, hi = notes.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (notes[mid].b < b) lo = mid + 1; else hi = mid;
    }
    return lo;
  }

  const T = GB.transport = {
    playing: false,
    recording: false,
    playheadBeat: 0,      // where the playhead sits when stopped
    startBeat: 0,
    startTime: 0,
    cursorBeat: 0,
    cursorTime: 0,
    anchor: { t: 0, b: 0 },
    anchors: [],
    _timer: null,
    onStateChange: null,

    /* ---------- clock ---------- */
    nowBeat() {
      if (!this.playing) return this.playheadBeat;
      const ctx = GB.audio.ctx;
      const now = ctx.currentTime;
      if (now < this.startTime) return this.startBeat;
      while (this.anchors.length && this.anchors[0].t <= now) this.anchor = this.anchors.shift();
      const P = GB.project;
      let b = this.anchor.b + (now - this.anchor.t) / GB.spb();
      if (P.loop.on) {
        const len = P.loop.end - P.loop.start;
        if (len > 0 && b >= P.loop.end) b = P.loop.start + ((b - P.loop.start) % len);
      }
      return b;
    },

    inCountIn() {
      return this.playing && GB.audio.ctx.currentTime < this.startTime;
    },

    /* ---------- start / stop ---------- */
    start(opts) {
      opts = opts || {};
      if (this.playing) return;
      GB.audio.resume();
      const ctx = GB.audio.ctx;
      const P = GB.project;
      const spb = GB.spb();

      let from = this.playheadBeat;
      if (P.loop.on && (from < P.loop.start || from >= P.loop.end)) from = P.loop.start;
      if (from >= GB.songBeats()) from = 0;

      this.recording = !!opts.record;
      const countBeats = (this.recording && P.countIn) ? P.countIn : 0;
      const t0 = ctx.currentTime + 0.08;

      // count-in clicks live entirely before the transport starts
      for (let i = 0; i < countBeats; i++) {
        GB.audio.click(t0 + i * spb, i % P.beatsPerBar === 0);
      }

      this.startTime = t0 + countBeats * spb;
      this.startBeat = from;
      this.cursorBeat = from;
      this.cursorTime = this.startTime;
      this.anchor = { t: this.startTime, b: from };
      this.anchors = [];
      this.playing = true;

      GB.audio.mixer.setDelayTime(spb * 0.75);

      this._timer = setInterval(() => this._schedule(), TICK_MS);
      this._schedule();
      this._changed();
    },

    stop(rewind) {
      if (!this.playing) {
        if (rewind) { this.playheadBeat = GB.project.loop.on ? GB.project.loop.start : 0; this._changed(); }
        return;
      }
      const b = this.nowBeat();
      clearInterval(this._timer);
      this._timer = null;
      this.playing = false;
      this.recording = false;
      this.playheadBeat = rewind ? (GB.project.loop.on ? GB.project.loop.start : 0) : b;
      GB.releaseAll();
      this._changed();
    },

    toggle() { this.playing ? this.stop(false) : this.start(); },

    record() {
      if (this.playing && this.recording) { this.recording = false; this._changed(); return; }
      if (this.playing) this.stop(false);
      this.start({ record: true });
    },

    locate(beat) {
      const was = this.playing, rec = this.recording;
      if (was) this.stop(false);
      this.playheadBeat = U.clamp(beat, 0, GB.songBeats());
      if (was) this.start({ record: rec });
      this._changed();
    },

    _changed() { if (this.onStateChange) this.onStateChange(); },

    /* ---------- the look-ahead scheduler ---------- */
    _schedule() {
      const ctx = GB.audio.ctx;
      const P = GB.project;
      const spb = GB.spb();
      const horizon = ctx.currentTime + LOOKAHEAD;
      const songEnd = GB.songBeats();
      let guard = 0;

      while (this.cursorTime < horizon && guard++ < 400) {
        const loopOn = P.loop.on && P.loop.end > P.loop.start;
        let end = this.cursorBeat + CHUNK;
        let wrap = false;

        if (loopOn && end >= P.loop.end) { end = P.loop.end; wrap = true; }
        if (!loopOn && this.cursorBeat >= songEnd) {
          // arrangement finished — let the tails ring, then stop
          const stopAt = this.cursorTime;
          setTimeout(() => { if (this.playing) this.stop(true); },
            Math.max(0, (stopAt - ctx.currentTime) * 1000) + 400);
          return;
        }
        if (!loopOn && end > songEnd) end = songEnd;

        if (end > this.cursorBeat) {
          this._scheduleRange(this.cursorBeat, end, this.cursorTime, spb);
          this.cursorTime += (end - this.cursorBeat) * spb;
          this.cursorBeat = end;
        }

        if (wrap) {
          this.cursorBeat = P.loop.start;
          this.anchors.push({ t: this.cursorTime, b: P.loop.start });
        }
      }
    },

    _scheduleRange(b0, b1, t0, spb) {
      const ctx = GB.audio.ctx;
      const P = GB.project;

      // metronome
      if (P.metronome) {
        const first = Math.ceil(b0 - 1e-9);
        for (let b = first; b < b1; b++) {
          GB.audio.click(t0 + (b - b0) * spb, ((b % P.beatsPerBar) + P.beatsPerBar) % P.beatsPerBar === 0);
        }
      }

      const solo = GB.anySolo();
      for (const track of P.tracks) {
        if (track.mute || (solo && !track.solo)) continue;
        if (!track.notes.length) continue;
        const I = GB.inst.get(track.type);
        const r = GB.runtimeFor(track);
        const notes = track.notes;
        let i = lowerBound(notes, b0);
        for (; i < notes.length && notes[i].b < b1; i++) {
          const n = notes[i];
          if (n._skip) continue;
          I.play(ctx, r.chain.input, t0 + (n.b - b0) * spb, {
            note: n.n, pad: n.p, vel: n.v, preset: track.preset,
            dur: n.d != null ? Math.max(0.05, n.d * spb) : undefined
          });
        }
      }
    }
  };

  /* ============================================================
     Live playing — routes user input to the instrument and,
     when armed + recording, writes it onto the track.
     ============================================================ */
  let voiceId = 0;
  const live = new Map();

  function recordingInto(track) {
    return T.playing && T.recording && track.armed && !T.inCountIn();
  }

  GB.noteOn = function (track, opts) {
    GB.audio.resume();
    const ctx = GB.audio.ctx;
    const r = GB.runtimeFor(track);
    const when = ctx.currentTime;
    const I = GB.inst.get(track.type);
    const handle = I.play(ctx, r.chain.input, when, {
      note: opts.note, pad: opts.pad, vel: opts.vel == null ? 0.9 : opts.vel,
      preset: track.preset
    });
    const id = ++voiceId;
    live.set(id, {
      handle, track, t0: when,
      startBeat: recordingInto(track) ? T.nowBeat() : null,
      opts
    });
    return id;
  };

  /* opts.minRing keeps a plucked string ringing even on a quick click */
  GB.noteOff = function (id, opts) {
    const v = live.get(id);
    if (!v) return;
    live.delete(id);
    const ctx = GB.audio.ctx;
    const minRing = (opts && opts.minRing) || 0;
    const held = ctx.currentTime - v.t0;
    const extra = Math.max(0, minRing - held);
    if (v.handle && v.handle.stop) v.handle.stop(ctx.currentTime + extra);
    if (v.startBeat == null) return;

    const spb = GB.spb();
    let dur = T.nowBeat() - v.startBeat;
    if (dur < 0) dur += Math.max(0.001, GB.project.loop.end - GB.project.loop.start);
    dur = U.clamp(Math.max(dur, minRing / spb), 0.1, 16);
    GB.addNote(v.track, {
      b: GB.quantizeBeat(v.startBeat),
      n: v.opts.note == null ? null : v.opts.note,
      p: v.opts.pad || null,
      v: v.opts.vel == null ? 0.9 : v.opts.vel,
      d: dur
    });
    if (GB.onNoteRecorded) GB.onNoteRecorded(v.track);
  };

  /* fire-and-forget note with a known length — used by strumming */
  GB.strike = function (track, o) {
    GB.audio.resume();
    const ctx = GB.audio.ctx;
    const r = GB.runtimeFor(track);
    const spb = GB.spb();
    const offset = o.offset || 0;
    GB.inst.get(track.type).play(ctx, r.chain.input, ctx.currentTime + offset, {
      note: o.note, vel: o.vel, preset: track.preset,
      dur: (o.dur || 2) * spb
    });
    if (recordingInto(track)) {
      GB.addNote(track, {
        b: GB.quantizeBeat(T.nowBeat() + offset / spb),
        n: o.note, p: null, v: o.vel, d: o.dur || 2
      });
      if (GB.onNoteRecorded) GB.onNoteRecorded(track);
    }
  };

  /* one-shot (drum pad) — plays and records in a single call */
  GB.hit = function (track, pad, vel) {
    GB.audio.resume();
    const ctx = GB.audio.ctx;
    const r = GB.runtimeFor(track);
    GB.inst.get(track.type).play(ctx, r.chain.input, ctx.currentTime, {
      pad, vel, preset: track.preset
    });
    if (recordingInto(track)) {
      GB.addNote(track, { b: GB.quantizeBeat(T.nowBeat()), n: null, p: pad, v: vel, d: 0.25 });
      if (GB.onNoteRecorded) GB.onNoteRecorded(track);
    }
  };

  GB.releaseAll = function () {
    const ctx = GB.audio.ctx;
    live.forEach((v, id) => {
      if (v.handle && v.handle.stop) v.handle.stop(ctx.currentTime);
    });
    live.clear();
  };

})(window.GB = window.GB || {});
