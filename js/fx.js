/* ============================================================
   fx.js — the effects window
   ------------------------------------------------------------
   Two halves, because there are two kinds of effect in a mix:

     INSERTS   distortion, EQ and chorus, on the selected channel
               only. These change what that instrument *is*.
     SENDS     reverb and delay, on shared buses every channel
               feeds. These decide what room the record is in, and
               they are shared precisely so the whole mix lands in
               one space rather than six different ones.

   Everything here writes into plain project data and then asks the
   audio graph to catch up, so it saves, loads and bounces like the
   rest of the song.
   ============================================================ */
(function (GB) {
  'use strict';

  const U = GB.util;
  const F = GB.fxPanel = { host: null };

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  function apply(track) {
    if (track) GB.applyMix(track);
    if (GB.ui && GB.ui.syncFxLights) GB.ui.syncFxLights();
    GB.dirty();
  }

  /* a titled block with an optional on/off switch in its header */
  function unit(title, opts) {
    const box = el('div', 'fx-unit');
    const head = el('div', 'fx-unit-head');
    head.appendChild(el('span', 'fx-unit-title', title));
    if (opts && opts.toggle) {
      const b = el('button', 'fx-power', 'ON');
      const paint = () => {
        b.classList.toggle('on', !!opts.get());
        b.textContent = opts.get() ? 'ON' : 'OFF';
      };
      b.addEventListener('click', () => { opts.set(!opts.get()); paint(); });
      paint();
      head.appendChild(b);
      box.power = b;
    }
    box.appendChild(head);
    const row = el('div', 'fx-row');
    box.appendChild(row);
    box.row = row;
    return box;
  }

  function knob(row, o) {
    const k = GB.Knob(o);
    row.appendChild(k.el);
    return k;
  }

  const hz = v => v >= 1000 ? (v / 1000).toFixed(1) + 'k' : Math.round(v) + '';
  const db = v => (v > 0 ? '+' : '') + v.toFixed(1) + ' dB';
  const pct = v => Math.round(v * 100) + '%';

  /* ------------------------------------------------------------
     INSERTS — per channel
     ------------------------------------------------------------ */
  function inserts(track) {
    const fx = GB.fixFx(track);
    const wrap = el('div', 'fx-col');

    const head = el('div', 'fx-chan');
    const dot = el('i');
    dot.style.background = track.color;
    head.appendChild(dot);
    head.appendChild(el('b', null, track.name));
    head.appendChild(el('span', 'fx-chan-sub', 'INSERTS'));
    wrap.appendChild(head);

    /* --- distortion --- */
    const d = unit('DISTORTION', {
      toggle: true,
      get: () => fx.dist.on,
      set: v => { fx.dist.on = v; apply(track); }
    });
    knob(d.row, {
      min: 0, max: 1, value: fx.dist.drive, def: 0.35, label: 'DRIVE', format: pct,
      onChange: v => { fx.dist.drive = v; apply(track); }
    });
    knob(d.row, {
      min: 0, max: 1, value: fx.dist.tone, def: 0.5, label: 'TONE',
      format: v => hz(500 * Math.pow(36, v)) + 'Hz',
      onChange: v => { fx.dist.tone = v; apply(track); }
    });
    knob(d.row, {
      min: 0, max: 1, value: fx.dist.mix, def: 1, label: 'MIX', format: pct,
      onChange: v => { fx.dist.mix = v; apply(track); }
    });
    wrap.appendChild(d);

    /* --- EQ --- */
    const q = unit('EQUALISER');
    knob(q.row, {
      min: -18, max: 18, value: fx.eq.lo, def: 0, label: 'LOW', format: db,
      onChange: v => { fx.eq.lo = v; apply(track); }
    });
    knob(q.row, {
      min: -18, max: 18, value: fx.eq.mid, def: 0, label: 'MID', format: db,
      onChange: v => { fx.eq.mid = v; apply(track); }
    });
    knob(q.row, {
      min: 120, max: 8000, value: fx.eq.midF, def: 900, label: 'MID Hz',
      format: v => hz(v) + 'Hz', log: true,
      onChange: v => { fx.eq.midF = v; apply(track); }
    });
    knob(q.row, {
      min: -18, max: 18, value: fx.eq.hi, def: 0, label: 'HIGH', format: db,
      onChange: v => { fx.eq.hi = v; apply(track); }
    });
    wrap.appendChild(q);

    /* --- chorus --- */
    const c = unit('CHORUS', {
      toggle: true,
      get: () => fx.cho.on,
      set: v => { fx.cho.on = v; apply(track); }
    });
    knob(c.row, {
      min: 0.05, max: 8, value: fx.cho.rate, def: 1.1, label: 'RATE',
      format: v => v.toFixed(2) + ' Hz',
      onChange: v => { fx.cho.rate = v; apply(track); }
    });
    knob(c.row, {
      min: 0, max: 1, value: fx.cho.depth, def: 0.4, label: 'DEPTH', format: pct,
      onChange: v => { fx.cho.depth = v; apply(track); }
    });
    knob(c.row, {
      min: 0, max: 1, value: fx.cho.mix, def: 0.5, label: 'MIX', format: pct,
      onChange: v => { fx.cho.mix = v; apply(track); }
    });
    wrap.appendChild(c);

    /* --- how much of this channel goes to the shared buses --- */
    const s = unit('SENDS FROM THIS CHANNEL');
    knob(s.row, {
      min: 0, max: 0.8, value: track.rev, def: 0, label: 'REVERB', format: pct,
      onChange: v => { track.rev = v; apply(track); if (GB.mixerPanel) GB.mixerPanel.refresh(); }
    });
    knob(s.row, {
      min: 0, max: 0.8, value: track.del, def: 0, label: 'DELAY', format: pct,
      onChange: v => { track.del = v; apply(track); if (GB.mixerPanel) GB.mixerPanel.refresh(); }
    });
    wrap.appendChild(s);

    const note = el('div', 'fx-note',
      'Inserts belong to this channel. Reverb and delay are shared buses — the knobs ' +
      'above set how much of this channel is sent into them, and the panel on the right ' +
      'shapes the room itself.');
    wrap.appendChild(note);
    return wrap;
  }

  /* ------------------------------------------------------------
     SEND BUSES — shared by the whole mix
     ------------------------------------------------------------ */
  const DIVS = [
    [0.25, '1/16'], [0.3333, '1/8T'], [0.5, '1/8'], [0.6667, '1/4T'],
    [1, '1/4'], [1.5, '1/4.'], [2, '1/2'], [4, '1 bar']
  ];

  function sends() {
    const P = GB.project;
    const S = P.send;
    const wrap = el('div', 'fx-col');

    const head = el('div', 'fx-chan');
    const dot = el('i');
    dot.style.background = '#8ad0ff';
    head.appendChild(dot);
    head.appendChild(el('b', null, 'Send buses'));
    head.appendChild(el('span', 'fx-chan-sub', 'WHOLE MIX'));
    wrap.appendChild(head);

    const push = () => { GB.applySends(GB.audio.mixer); GB.dirty(); };

    /* --- reverb --- */
    const r = unit('REVERB');
    knob(r.row, {
      min: 0.3, max: 6, value: S.rev.size, def: 2.6, label: 'SIZE',
      format: v => v.toFixed(1) + ' s',
      // rebuilding the impulse is not free, so only on mouse-up
      onChange: v => { S.rev.size = v; }, onDone: push
    });
    knob(r.row, {
      min: 0.6, max: 8, value: S.rev.decay, def: 2.4, label: 'DECAY',
      format: v => v.toFixed(1),
      onChange: v => { S.rev.decay = v; }, onDone: push
    });
    knob(r.row, {
      min: 40, max: 2000, value: S.rev.cut, def: 240, label: 'LOW CUT',
      format: v => hz(v) + 'Hz', log: true,
      onChange: v => { S.rev.cut = v; push(); }
    });
    knob(r.row, {
      min: 0, max: 2, value: S.rev.level, def: 0.9, label: 'RETURN', format: pct,
      onChange: v => { S.rev.level = v; push(); }
    });
    wrap.appendChild(r);

    /* --- delay --- */
    const d = unit('DELAY');
    const timeLbl = el('div', 'fx-note', '');
    const paintTime = () => {
      const div = DIVS.reduce((a, b) => Math.abs(b[0] - S.del.mul) < Math.abs(a[0] - S.del.mul) ? b : a);
      timeLbl.textContent = 'Delay time follows the tempo — currently ' + div[1] +
        ' (' + Math.round(GB.spb() * 0.75 * S.del.mul * 1000) + ' ms at ' + GB.project.bpm + ' BPM).';
    };
    knob(d.row, {
      min: 0.25, max: 4, value: S.del.mul, def: 1, label: 'TIME',
      format: v => DIVS.reduce((a, b) => Math.abs(b[0] - v) < Math.abs(a[0] - v) ? b : a)[1],
      onChange: v => {
        // snap to the musical divisions; a delay off the grid is a flam
        S.del.mul = DIVS.reduce((a, b) => Math.abs(b[0] - v) < Math.abs(a[0] - v) ? b : a)[0];
        push(); paintTime();
      }
    });
    knob(d.row, {
      min: 0, max: 0.92, value: S.del.fb, def: 0.34, label: 'FEEDBACK', format: pct,
      onChange: v => { S.del.fb = v; push(); }
    });
    knob(d.row, {
      min: 300, max: 16000, value: S.del.tone, def: 2600, label: 'TONE',
      format: v => hz(v) + 'Hz', log: true,
      onChange: v => { S.del.tone = v; push(); }
    });
    knob(d.row, {
      min: 0, max: 2, value: S.del.level, def: 0.85, label: 'RETURN', format: pct,
      onChange: v => { S.del.level = v; push(); }
    });
    wrap.appendChild(d);
    paintTime();
    wrap.appendChild(timeLbl);

    const note = el('div', 'fx-note',
      'Every channel feeds these two. Turn a channel up into them with its REVERB and ' +
      'DELAY send knobs, here or in the mixer.');
    wrap.appendChild(note);
    return wrap;
  }

  /* ------------------------------------------------------------ */
  F.mount = function (host) {
    F.host = host;
    F.refresh();
  };

  /* Every instrument has its own rack, so the first thing this window
     needs to answer is "which one am I editing?". A lit tab means that
     channel has something switched on. */
  function picker(current) {
    const bar = el('div', 'fx-picker');
    bar.appendChild(el('span', 'fx-picker-lbl', 'CHANNEL'));
    GB.project.tracks.forEach(t => {
      const b = el('button', 'fx-tab' + (t.id === current.id ? ' sel' : ''));
      b.dataset.fx = t.id;
      const dot = el('i');
      dot.style.background = t.color;
      b.appendChild(dot);
      b.appendChild(document.createTextNode(t.name));
      if (GB.fxActive(t)) b.classList.add('lit');
      b.title = GB.fxActive(t) ? t.name + ' — effects active' : t.name + ' — no effects yet';
      b.addEventListener('click', () => {
        if (t.id !== GB.selectedTrackId) GB.ui.selectTrack(t.id);
        F.refresh();
      });
      bar.appendChild(b);
    });
    return bar;
  }

  F.refresh = function () {
    if (!F.host) return;
    const track = GB.selectedTrack();
    F.host.innerHTML = '';
    F.host.appendChild(picker(track));
    const grid = el('div', 'fx-grid');
    grid.appendChild(inserts(track));
    grid.appendChild(sends());
    F.host.appendChild(grid);
    const sub = document.getElementById('fx-sub');
    if (sub) sub.textContent = track.name + ' · inserts and shared sends';
  };

})(window.GB = window.GB || {});
