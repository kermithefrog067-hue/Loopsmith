/* ============================================================
   pianoroll.js — note editor for the selected channel
   ------------------------------------------------------------
   Melodic channels get pitch rows; a drum channel gets one row per
   pad, which is how you actually want to edit drums.
   Draw with left-click, drag to move, drag the right edge to resize,
   right-click to erase, Alt+drag to set velocity.
   ============================================================ */
(function (GB) {
  'use strict';

  const U = GB.util;
  const KEYW = 54;       // width of the keyboard gutter
  const RULER = 18;
  const ROWH = 13;
  const LO = 24, HI = 96;

  const roll = GB.roll = {
    pxPerBar: 128,
    vel: 0.9,
    lastLen: 1,
    track: null,
    canvas: null,
    _wrap: null
  };

  function rows(track) {
    if (track.type === 'drums') {
      return GB.inst.drums.pads.map(p => ({ pad: p.id, label: p.name }));
    }
    const out = [];
    for (let m = HI; m >= LO; m--) out.push({ note: m, label: U.noteName(m) });
    return out;
  }

  function rowOf(track, n) {
    const rs = roll._rows;
    for (let i = 0; i < rs.length; i++) {
      if (rs[i].pad ? rs[i].pad === n.p : rs[i].note === n.n) return i;
    }
    return -1;
  }

  const beatToX = b => KEYW + (b / GB.project.beatsPerBar) * roll.pxPerBar;
  const xToBeat = x => ((x - KEYW) / roll.pxPerBar) * GB.project.beatsPerBar;

  function snap(b) {
    const q = GB.project.quantize;
    return q > 0 ? Math.round(b / q) * q : b;
  }

  roll.mount = function (host) {
    host.innerHTML = '';
    const wrap = document.createElement('div');
    wrap.className = 'roll';

    const head = document.createElement('div');
    head.className = 'roll-head';
    const title = document.createElement('span');
    head.appendChild(title);
    roll._title = title;

    const velKnob = GB.Knob({
      min: 0.1, max: 1.2, value: roll.vel, def: 0.9, small: true, label: 'VEL',
      onChange: v => { roll.vel = v; }
    });
    head.appendChild(velKnob.el);

    const zoomOut = document.createElement('button');
    zoomOut.className = 'wb'; zoomOut.textContent = '−';
    zoomOut.addEventListener('click', () => { roll.pxPerBar = U.clamp(roll.pxPerBar * 0.8, 40, 600); roll.layout(); });
    const zoomIn = document.createElement('button');
    zoomIn.className = 'wb'; zoomIn.textContent = '+';
    zoomIn.addEventListener('click', () => { roll.pxPerBar = U.clamp(roll.pxPerBar * 1.25, 40, 600); roll.layout(); });
    head.appendChild(zoomOut); head.appendChild(zoomIn);

    const hint = document.createElement('span');
    hint.style.marginLeft = 'auto';
    hint.textContent = 'draw · drag to move · right edge to resize · right-click erases · alt-drag sets velocity';
    head.appendChild(hint);

    const body = document.createElement('div');
    body.className = 'roll-body';
    const c = document.createElement('canvas');
    c.id = 'rollcanvas';
    body.appendChild(c);

    wrap.appendChild(head);
    wrap.appendChild(body);
    host.appendChild(wrap);

    roll.canvas = c;
    roll.g = c.getContext('2d');
    roll._wrap = body;
    bind();
    roll.setTrack(GB.selectedTrack());
  };

  roll.setTrack = function (track) {
    roll.track = track;
    roll._rows = rows(track);
    if (roll._title) {
      roll._title.textContent = track.name.toUpperCase() +
        (track.type === 'drums' ? '  ·  drum lanes' : '  ·  ' + track.notes.length + ' notes');
    }
    roll.layout();
    // centre the view on whatever is already there
    if (roll._wrap && track.type !== 'drums') {
      const ns = track.notes.filter(n => n.n != null);
      const mid = ns.length ? ns.reduce((a, n) => a + n.n, 0) / ns.length : track.root;
      const y = (HI - mid) * ROWH + RULER - roll._wrap.clientHeight / 2;
      roll._wrap.scrollTop = Math.max(0, y);
    }
  };

  roll.layout = function () {
    const c = roll.canvas;
    if (!c) return;
    const P = GB.project;
    const w = KEYW + (P.bars) * roll.pxPerBar + 4;
    const h = RULER + roll._rows.length * ROWH + 4;
    const dpr = window.devicePixelRatio || 1;
    c.style.width = w + 'px';
    c.style.height = h + 'px';
    c.width = Math.round(w * dpr);
    c.height = Math.round(h * dpr);
    roll.g.setTransform(dpr, 0, 0, dpr, 0, 0);
    roll._w = w; roll._h = h;
    roll.draw();
  };

  roll.draw = function () {
    const g = roll.g, track = roll.track;
    if (!g || !track) return;
    const P = GB.project;
    const W = roll._w, H = roll._h;
    const bpb = P.beatsPerBar;
    const pxBeat = roll.pxPerBar / bpb;
    const rs = roll._rows;
    const scroll = roll._wrap ? roll._wrap.scrollLeft : 0;

    g.clearRect(0, 0, W, H);
    g.fillStyle = '#262626';
    g.fillRect(0, 0, W, H);

    // row stripes — black keys shaded, drum lanes alternating
    for (let i = 0; i < rs.length; i++) {
      const y = RULER + i * ROWH;
      let dark;
      if (rs[i].pad) dark = i % 2 === 1;
      else dark = [1, 3, 6, 8, 10].indexOf(((rs[i].note % 12) + 12) % 12) >= 0;
      g.fillStyle = dark ? '#212121' : '#2b2b2b';
      g.fillRect(KEYW, y, W - KEYW, ROWH - 1);
    }

    // cycle region
    if (P.loop.on && P.loop.end > P.loop.start) {
      g.fillStyle = 'rgba(255,138,30,0.06)';
      g.fillRect(beatToX(P.loop.start), RULER, beatToX(P.loop.end) - beatToX(P.loop.start), H - RULER);
    }

    // grid
    const total = P.bars * bpb;
    const q = P.quantize || 0.25;
    for (let b = 0; b <= total; b += q) {
      const x = Math.round(beatToX(b)) + 0.5;
      const isBar = Math.abs(b % bpb) < 1e-6;
      const isBeat = Math.abs(b % 1) < 1e-6;
      if (!isBeat && pxBeat < 26) continue;
      g.strokeStyle = isBar ? '#4a4a4a' : isBeat ? '#343434' : '#2e2e2e';
      g.beginPath(); g.moveTo(x, RULER); g.lineTo(x, H); g.stroke();
    }

    // notes
    const col = track.color;
    track.notes.forEach(n => {
      const r = rowOf(track, n);
      if (r < 0) return;
      const x = beatToX(n.b);
      const w = Math.max(4, beatToX(n.b + (n.d || 0.25)) - x - 1);
      const y = RULER + r * ROWH;
      const a = 0.35 + 0.65 * U.clamp(n.v || 1, 0, 1);
      g.fillStyle = hexA(col, a);
      g.fillRect(x, y + 1, w, ROWH - 3);
      g.strokeStyle = 'rgba(0,0,0,.55)';
      g.lineWidth = 1;
      g.strokeRect(x + .5, y + 1.5, w - 1, ROWH - 4);
      g.fillStyle = 'rgba(255,255,255,.28)';
      g.fillRect(x, y + 1, w, 1);
    });

    // playhead
    if (GB.transport.playing) {
      const px = Math.round(beatToX(GB.transport.nowBeat())) + 0.5;
      g.strokeStyle = '#fff';
      g.lineWidth = 1;
      g.beginPath(); g.moveTo(px, RULER); g.lineTo(px, H); g.stroke();
    }

    // ---- sticky gutter: keyboard / lane names ----
    g.save();
    g.translate(scroll, 0);
    g.fillStyle = '#1e1e1e';
    g.fillRect(0, 0, KEYW, H);
    for (let i = 0; i < rs.length; i++) {
      const y = RULER + i * ROWH;
      const black = !rs[i].pad && [1, 3, 6, 8, 10].indexOf(((rs[i].note % 12) + 12) % 12) >= 0;
      g.fillStyle = rs[i].pad ? (i % 2 ? '#333' : '#3b3b3b') : (black ? '#1a1a1a' : '#d8d8d8');
      g.fillRect(0, y, KEYW - 1, ROWH - 1);
      if (rs[i].pad || !black) {
        g.fillStyle = rs[i].pad ? '#bdbdbd' : '#444';
        g.font = '8.5px "Segoe UI",sans-serif';
        g.textBaseline = 'middle';
        g.fillText(rs[i].label, 4, y + ROWH / 2);
      } else {
        g.fillStyle = '#8a8a8a';
        g.font = '8px "Segoe UI",sans-serif';
        g.textBaseline = 'middle';
        g.fillText(rs[i].label, 4, y + ROWH / 2);
      }
    }
    // ruler above the gutter
    g.fillStyle = '#303030';
    g.fillRect(0, 0, KEYW, RULER);
    g.restore();

    // ---- ruler ----
    g.fillStyle = '#303030';
    g.fillRect(KEYW, 0, W - KEYW, RULER);
    g.strokeStyle = '#1a1a1a';
    g.beginPath(); g.moveTo(0, RULER + .5); g.lineTo(W, RULER + .5); g.stroke();
    g.font = '9px Consolas,monospace';
    g.textBaseline = 'middle';
    for (let bar = 0; bar <= P.bars; bar++) {
      const x = Math.round(beatToX(bar * bpb)) + 0.5;
      g.strokeStyle = '#4e4e4e';
      g.beginPath(); g.moveTo(x, 5); g.lineTo(x, RULER); g.stroke();
      if (roll.pxPerBar >= 44 || bar % 4 === 0) {
        g.fillStyle = '#9a9a9a';
        g.fillText(String(bar + 1), x + 3, RULER / 2 + 1);
      }
    }
    if (GB.transport.playing) {
      const px = Math.round(beatToX(GB.transport.nowBeat())) + 0.5;
      g.fillStyle = '#ff8a1e';
      g.beginPath();
      g.moveTo(px - 4, 0); g.lineTo(px + 4, 0); g.lineTo(px, 7); g.closePath(); g.fill();
    }
  };

  function hexA(hex, a) {
    const n = parseInt(hex.slice(1), 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
  }

  /* ---------------- interaction ---------------- */
  function hit(track, x, y) {
    const r = Math.floor((y - RULER) / ROWH);
    if (r < 0 || r >= roll._rows.length) return null;
    const beat = xToBeat(x);
    let found = null;
    track.notes.forEach(n => {
      if (rowOf(track, n) !== r) return;
      const d = n.d || 0.25;
      if (beat >= n.b && beat <= n.b + d) {
        const rightEdge = beatToX(n.b + d) - x < 7;
        found = { note: n, row: r, edge: rightEdge };
      }
    });
    return found || { note: null, row: r, beat };
  }

  function bind() {
    const c = roll.canvas;
    let mode = null;

    c.addEventListener('contextmenu', ev => {
      ev.preventDefault();
      const track = roll.track;
      if (!track) return;
      const r = c.getBoundingClientRect();
      const h = hit(track, ev.clientX - r.left, ev.clientY - r.top);
      if (h && h.note) {
        track.notes.splice(track.notes.indexOf(h.note), 1);
        GB.dirty();
        refreshAll();
      }
    });

    c.addEventListener('mousedown', ev => {
      if (ev.button !== 0) return;
      const track = roll.track;
      if (!track) return;
      const rect = c.getBoundingClientRect();
      const x = ev.clientX - rect.left, y = ev.clientY - rect.top;
      if (y < RULER) { GB.transport.locate(Math.max(0, xToBeat(x))); return; }
      ev.preventDefault();

      const h = hit(track, x, y);
      if (!h) return;

      if (h.note) {
        if (ev.altKey) {
          mode = { kind: 'vel', note: h.note, y0: ev.clientY, v0: h.note.v || 0.9 };
        } else if (h.edge) {
          mode = { kind: 'len', note: h.note };
        } else {
          mode = { kind: 'move', note: h.note, dx: xToBeat(x) - h.note.b, row0: h.row };
        }
        audition(track, h.note);
      } else {
        const lane = roll._rows[h.row];
        const b = Math.max(0, snap(h.beat));
        const n = {
          b, n: lane.pad ? null : lane.note, p: lane.pad || null,
          v: roll.vel, d: lane.pad ? 0.25 : roll.lastLen
        };
        track.notes.push(n);
        GB.sortNotes(track);
        GB.dirty();
        audition(track, n);
        mode = { kind: 'len', note: n, fresh: true };
      }
      refreshAll();
    });

    window.addEventListener('mousemove', ev => {
      if (!mode) return;
      const track = roll.track;
      const rect = c.getBoundingClientRect();
      const x = ev.clientX - rect.left, y = ev.clientY - rect.top;

      if (mode.kind === 'len') {
        const end = Math.max(mode.note.b + (GB.project.quantize || 0.25), snap(xToBeat(x)));
        mode.note.d = end - mode.note.b;
        if (!mode.note.p) roll.lastLen = mode.note.d;
      } else if (mode.kind === 'move') {
        mode.note.b = Math.max(0, snap(xToBeat(x) - mode.dx));
        const r = U.clamp(Math.floor((y - RULER) / ROWH), 0, roll._rows.length - 1);
        const lane = roll._rows[r];
        if (lane.pad) mode.note.p = lane.pad; else mode.note.n = lane.note;
      } else if (mode.kind === 'vel') {
        mode.note.v = U.clamp(mode.v0 + (mode.y0 - ev.clientY) / 120, 0.1, 1.2);
      }
      roll.draw();
    });

    window.addEventListener('mouseup', () => {
      if (!mode) return;
      const track = roll.track;
      mode = null;
      if (track) GB.sortNotes(track);
      GB.dirty();
      refreshAll();
    });

    roll._wrap.addEventListener('scroll', () => roll.draw());
    roll._wrap.addEventListener('wheel', ev => {
      if (!ev.ctrlKey) return;
      ev.preventDefault();
      roll.pxPerBar = U.clamp(roll.pxPerBar * (ev.deltaY < 0 ? 1.15 : 0.87), 40, 600);
      roll.layout();
    }, { passive: false });
  }

  function audition(track, n) {
    if (GB.transport.playing) return;
    const ctx = GB.audio.ctx;
    const r = GB.runtimeFor(track);
    GB.inst.get(track.type).play(ctx, r.chain.input, ctx.currentTime, {
      note: n.n, pad: n.p, vel: n.v, preset: track.preset,
      dur: Math.min(0.6, (n.d || 0.25) * GB.spb())
    });
  }

  function refreshAll() {
    roll.draw();
    if (GB.ui && GB.ui.refreshRack) GB.ui.refreshRack();
    if (GB.ui && GB.ui.draw) GB.ui.draw();
    if (roll._title && roll.track) {
      roll._title.textContent = roll.track.name.toUpperCase() +
        (roll.track.type === 'drums' ? '  ·  drum lanes' : '  ·  ' + roll.track.notes.length + ' notes');
    }
  }
  roll.refresh = refreshAll;

})(window.GB = window.GB || {});
