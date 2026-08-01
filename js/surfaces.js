/* ============================================================
   surfaces.js — the playable instrument UIs
   ------------------------------------------------------------
   Each surface is a factory: fn(rootEl, track, extraEl) -> {
     destroy(), keyDown(key, e), keyUp(key), tick(beat), refresh(), hint
   }
   ============================================================ */
(function (GB) {
  'use strict';

  const U = GB.util;
  const S = GB.surfaces = {};

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  /* shared computer-keyboard -> semitone map (piano layout) */
  const WHITE_KEYS = ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l', ';'];
  const WHITE_OFF = [0, 2, 4, 5, 7, 9, 11, 12, 14, 16];
  const BLACK_MAP = { w: 1, e: 3, t: 6, y: 8, u: 10, o: 13, p: 15 };
  const KEYMAP = {};
  WHITE_KEYS.forEach((k, i) => KEYMAP[k] = WHITE_OFF[i]);
  Object.keys(BLACK_MAP).forEach(k => KEYMAP[k] = BLACK_MAP[k]);

  /* ============================================================
     DRUMS — a playable drawn kit; the step grid lives in the rack
     ============================================================ */
  const SVGNS = 'http://www.w3.org/2000/svg';
  function sv(tag, attrs, parent) {
    const e = document.createElementNS(SVGNS, tag);
    if (attrs) for (const k in attrs) e.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(e);
    return e;
  }

  /* A drum drawn in three-quarter view: the shell wall below, the head
     on top, a chrome hoop around it and lugs down the side. */
  function shellDrum(p, cx, cy, rx, ry, h, o) {
    o = o || {};
    const g = sv('g', null, p);
    sv('path', {
      class: 'shell', fill: o.shell || 'url(#woodShell)',
      d: 'M ' + (cx - rx) + ' ' + cy + ' L ' + (cx - rx) + ' ' + (cy + h) +
        ' A ' + rx + ' ' + ry + ' 0 0 0 ' + (cx + rx) + ' ' + (cy + h) +
        ' L ' + (cx + rx) + ' ' + cy + ' Z'
    }, g);
    // lugs: the chrome castings that hold the tension rods
    const n = o.lugs == null ? 6 : o.lugs;
    for (let i = 0; i < n; i++) {
      const a = Math.PI * (0.08 + 0.84 * (i / (n - 1)));
      sv('rect', {
        class: 'lug', x: cx - rx * Math.cos(a) - 4, y: cy + ry * Math.sin(a) * 0.35 + h * 0.28,
        width: 8, height: h * 0.42, rx: 2
      }, g);
    }
    sv('ellipse', { class: 'hoop', cx, cy: cy + h, rx, ry }, g);
    sv('ellipse', { class: 'head', cx, cy, rx, ry, fill: o.head || 'url(#headSkin)' }, g);
    sv('ellipse', { class: 'hoop', cx, cy, rx, ry }, g);
    sv('ellipse', { class: 'hl', cx, cy, rx: rx - 3, ry: Math.max(2, ry - 3) }, g);
    return g;
  }

  /* A cymbal: a shallow tilted ellipse with lathing rings and a bell. */
  function cymbal(p, cx, cy, rx, ry, tilt, o) {
    o = o || {};
    const g = sv('g', { transform: 'rotate(' + tilt + ' ' + cx + ' ' + cy + ')' }, p);
    sv('ellipse', { class: 'plate', cx, cy, rx, ry }, g);
    for (let i = 1; i <= 4; i++) {
      sv('ellipse', { class: 'lathe', cx, cy, rx: rx * (i / 5), ry: ry * (i / 5) }, g);
    }
    sv('ellipse', { class: 'bell', cx, cy: cy - ry * 0.18, rx: rx * 0.17, ry: ry * 0.45 }, g);
    sv('ellipse', { class: 'hl', cx, cy, rx, ry }, g);
    if (o.stand !== false) {
      sv('line', { class: 'rod', x1: cx, y1: cy - ry * 0.5, x2: cx, y2: cy + (o.stand || 260) }, g);
    }
    return g;
  }

  S.drums = function (root, track, extra) {
    const wrap = el('div', 'drum-wrap');
    const padWrap = el('div', 'kit');
    const padEls = {};
    const keyToPad = {};
    let lastFlashBeat = -1;

    const PADNAME = {};
    GB.inst.drums.pads.forEach(p => { PADNAME[p.id] = p; keyToPad[p.key] = p.id; });

    const svg = sv('svg', {
      class: 'kit-svg', viewBox: '0 0 1250 580',
      preserveAspectRatio: 'xMidYMid meet'
    }, padWrap);

    /* ---- shading ---- */
    const defs = sv('defs', null, svg);
    function grad(id, stops, o) {
      const lg = sv('linearGradient', Object.assign({ id, x1: 0, y1: 0, x2: 0, y2: 1 }, o || {}), defs);
      stops.forEach(s => sv('stop', { offset: s[0], 'stop-color': s[1] }, lg));
    }
    function rgrad(id, stops, o) {
      const rg = sv('radialGradient', Object.assign({ id, cx: '38%', cy: '30%', r: '78%' }, o || {}), defs);
      stops.forEach(s => sv('stop', { offset: s[0], 'stop-color': s[1] }, rg));
    }
    grad('woodShell', [[0, '#8a4a1e'], [0.18, '#c9762f'], [0.55, '#7c3f18'], [1, '#3d1d0a']], { x2: 1, y2: 0 });
    grad('blackShell', [[0, '#2c2c2c'], [0.2, '#585858'], [0.6, '#2a2a2a'], [1, '#121212']], { x2: 1, y2: 0 });
    rgrad('headSkin', [[0, '#fdfcf7'], [0.6, '#e6e2d6'], [1, '#b6b1a4']]);
    rgrad('brassPlate', [[0, '#f7e3a8'], [0.35, '#d6ac52'], [0.75, '#a87f2e'], [1, '#7d5c1d']]);

    /* ---- the kit, drawn back to front ---- */
    const layer = sv('g', null, svg);

    function piece(id, drawer, hotspot) {
      const p = PADNAME[id];
      const g = sv('g', { class: 'kit-piece', 'data-pad': id }, layer);
      drawer(g);
      // a generous invisible hit area, so thin cymbals stay easy to click
      if (hotspot) sv(hotspot.tag, Object.assign({ class: 'hotspot' + (hotspot.ring ? ' ring' : '') }, hotspot.at), g);
      g.addEventListener('mousedown', ev => {
        ev.preventDefault();
        const r = g.getBoundingClientRect();
        const vel = U.clamp(0.5 + 0.55 * ((ev.clientY - r.top) / (r.height || 1)), 0.25, 1.05);
        hit(id, vel);
      });
      const t = sv('text', {
        class: 'kit-label' + (hotspot.onHead ? ' on-head' : ''),
        x: hotspot.labelX != null ? hotspot.labelX : (hotspot.at.cx || hotspot.at.x),
        y: hotspot.label
      }, g);
      t.textContent = p.name.toUpperCase() + '  ' + p.key.toUpperCase();
      padEls[id] = g;
      return g;
    }

    /* cymbals and hats at the back */
    piece('crash', g => cymbal(g, 250, 130, 92, 23, -11, { stand: 300 }),
      { tag: 'ellipse', at: { cx: 250, cy: 130, rx: 96, ry: 34 }, label: 92 });
    piece('ride', g => cymbal(g, 780, 165, 104, 26, 8, { stand: 280 }),
      { tag: 'ellipse', at: { cx: 780, cy: 165, rx: 108, ry: 36 }, label: 122 });

    /* hi-hat: one stand, two plates — the top one is the open sound */
    const hh = sv('g', null, layer);
    sv('line', { class: 'rod', x1: 78, y1: 200, x2: 78, y2: 500 }, hh);
    piece('hho', g => cymbal(g, 78, 214, 62, 15, -6, { stand: false }),
      { tag: 'ellipse', at: { cx: 78, cy: 210, rx: 66, ry: 22 }, label: 178 });
    piece('hhc', g => cymbal(g, 78, 252, 62, 15, 3, { stand: false }),
      { tag: 'ellipse', at: { cx: 78, cy: 254, rx: 66, ry: 22 }, label: 292 });

    /* kick, dead centre and biggest */
    piece('kick', g => {
      sv('circle', { class: 'kick-shell', cx: 500, cy: 430, r: 118 }, g);
      sv('circle', { class: 'head', cx: 500, cy: 430, r: 106, fill: 'url(#headSkin)' }, g);
      sv('circle', { class: 'hoop', cx: 500, cy: 430, r: 106, fill: 'none' }, g);
      sv('circle', { class: 'port', cx: 500, cy: 452, r: 26 }, g);
      for (let i = 0; i < 10; i++) {
        const a = Math.PI * 2 * (i / 10) - Math.PI / 2;
        sv('rect', {
          class: 'lug', x: 500 + Math.cos(a) * 112 - 4, y: 430 + Math.sin(a) * 112 - 7,
          width: 8, height: 14, rx: 2,
          transform: 'rotate(' + (a * 180 / Math.PI + 90) + ' ' + (500 + Math.cos(a) * 112) + ' ' + (430 + Math.sin(a) * 112) + ')'
        }, g);
      }
      sv('ellipse', { class: 'hl', cx: 500, cy: 430, rx: 104, ry: 104 }, g);
    }, { tag: 'circle', at: { cx: 500, cy: 430, r: 116 }, label: 400, onHead: true });

    /* rack toms, mounted over the kick */
    piece('tomhi', g => shellDrum(g, 412, 262, 54, 19, 62, { lugs: 5 }),
      { tag: 'ellipse', at: { cx: 412, cy: 268, rx: 56, ry: 34 }, label: 232 });
    piece('tommid', g => shellDrum(g, 570, 256, 62, 22, 70, { lugs: 5 }),
      { tag: 'ellipse', at: { cx: 570, cy: 264, rx: 64, ry: 38 }, label: 222 });

    /* floor tom on legs, stage right */
    piece('tomlo', g => {
      [-58, 58].forEach(dx => sv('line', { class: 'leg', x1: 838 + dx, y1: 400, x2: 838 + dx * 1.35, y2: 545 }, g));
      shellDrum(g, 838, 372, 74, 26, 112, { lugs: 6 });
    }, { tag: 'ellipse', at: { cx: 838, cy: 380, rx: 76, ry: 44 }, label: 334 });

    /* snare on its stand; the hoop is its own pad (rimshot) */
    piece('snare', g => {
      [-52, 0, 52].forEach(dx => sv('line', { class: 'leg', x1: 212, y1: 420, x2: 212 + dx * 1.5, y2: 545 }, g));
      shellDrum(g, 212, 368, 70, 25, 58, { shell: 'url(#blackShell)', lugs: 6 });
    }, { tag: 'ellipse', at: { cx: 212, cy: 368, rx: 52, ry: 18 }, label: 334 });
    piece('rim', g => {
      sv('ellipse', { class: 'rimring', cx: 212, cy: 368, rx: 70, ry: 25 }, g);
      sv('ellipse', { class: 'hl hlring', cx: 212, cy: 368, rx: 70, ry: 25 }, g);
      // only the hoop itself is clickable, so the head underneath stays reachable
    }, { tag: 'ellipse', at: { cx: 212, cy: 368, rx: 70, ry: 25 }, ring: true, label: 470, labelX: 320 });

    /* ---- hand percussion, racked off to the side of the kit ---- */
    const auxDraw = {
      kick2: (g, x, y) => {
        sv('circle', { class: 'kick-shell', cx: x, cy: y, r: 44 }, g);
        sv('circle', { class: 'head', cx: x, cy: y, r: 37, fill: 'url(#headSkin)' }, g);
        sv('circle', { class: 'port', cx: x, cy: y + 8, r: 10 }, g);
        sv('ellipse', { class: 'hl', cx: x, cy: y, rx: 37, ry: 37 }, g);
      },
      stick: (g, x, y) => {
        [-10, 10].forEach((dy, i) => sv('path', {
          class: 'stick', transform: 'rotate(' + (i ? 13 : -13) + ' ' + x + ' ' + y + ')',
          d: 'M ' + (x - 42) + ' ' + (y + dy) + ' L ' + (x + 30) + ' ' + (y + dy) +
            ' q 13 0 13 4 q 0 4 -13 4 L ' + (x - 42) + ' ' + (y + dy + 8) + ' Z'
        }, g));
        sv('ellipse', { class: 'hl', cx: x, cy: y, rx: 48, ry: 24 }, g);
      },
      cowbell: (g, x, y) => {
        sv('path', {
          class: 'bellbody',
          d: 'M ' + (x - 21) + ' ' + (y - 32) + ' L ' + (x + 21) + ' ' + (y - 32) +
            ' L ' + (x + 31) + ' ' + (y + 30) + ' L ' + (x - 31) + ' ' + (y + 30) + ' Z'
        }, g);
        sv('path', {
          class: 'bellface',
          d: 'M ' + (x - 14) + ' ' + (y - 28) + ' L ' + (x - 2) + ' ' + (y - 28) +
            ' L ' + (x - 10) + ' ' + (y + 26) + ' L ' + (x - 25) + ' ' + (y + 26) + ' Z'
        }, g);
        sv('ellipse', { class: 'hl', cx: x, cy: y, rx: 33, ry: 33 }, g);
      },
      clap: (g, x, y) => {
        [-1, 1].forEach(s => sv('ellipse', {
          class: 'hand', cx: x + s * 14, cy: y, rx: 16, ry: 32,
          transform: 'rotate(' + (s * 18) + ' ' + (x + s * 14) + ' ' + y + ')'
        }, g));
        sv('ellipse', { class: 'hl', cx: x, cy: y, rx: 36, ry: 34 }, g);
      },
      shaker: (g, x, y) => {
        sv('rect', { class: 'shakerbody', x: x - 18, y: y - 34, width: 36, height: 68, rx: 16 }, g);
        sv('rect', { class: 'shakerband', x: x - 18, y: y - 6, width: 36, height: 9 }, g);
        sv('ellipse', { class: 'hl', cx: x, cy: y, rx: 21, ry: 36 }, g);
      },
      tamb: (g, x, y) => {
        sv('circle', { class: 'tambframe', cx: x, cy: y, r: 38 }, g);
        sv('circle', { class: 'head', cx: x, cy: y, r: 28, fill: 'url(#headSkin)' }, g);
        for (let i = 0; i < 8; i++) {
          const a = Math.PI * 2 * i / 8;
          sv('circle', { class: 'jingle', cx: x + Math.cos(a) * 34, cy: y + Math.sin(a) * 34, r: 6 }, g);
        }
        sv('ellipse', { class: 'hl', cx: x, cy: y, rx: 38, ry: 38 }, g);
      }
    };
    const AUX = [
      ['kick2', 1055, 130], ['stick', 1185, 130],
      ['cowbell', 1055, 300], ['clap', 1185, 300],
      ['shaker', 1055, 465], ['tamb', 1185, 465]
    ];
    sv('line', { class: 'rail', x1: 985, y1: 60, x2: 985, y2: 545 }, layer);
    AUX.forEach(([id, x, y]) => piece(id, g => auxDraw[id](g, x, y),
      { tag: 'ellipse', at: { cx: x, cy: y, rx: 56, ry: 46 }, label: y + 62 }));

    function flash(id) {
      const b = padEls[id];
      if (!b) return;
      b.classList.add('hit');
      setTimeout(() => b.classList.remove('hit'), 90);
    }
    function hit(id, vel) {
      flash(id);
      GB.hit(track, id, vel == null ? 0.9 : vel);
      if (GB.ui && GB.ui.refreshRack) GB.ui.refreshRack();
    }

    /* ---- info panel; the step grid now lives in the channel rack ---- */
    const info = el('div', 'pad-info');
    info.appendChild(el('b', null, 'PLAYING'));
    [
      'Click a drum to play it — every key is printed on the kit.',
      'Hit a drum low, near its rim, for a harder and brighter stroke;',
      'velocity opens the tone up the way striking a real head harder does.',
      'The snare hoop is its own sound — that is the rimshot.',
      '',
      'Arm this channel (●) and hit record to play a take in. Steps for each pad',
      'are in the CHANNEL RACK; the PIANO ROLL gives every pad its own lane.',
      '',
      'The Rock Kit preset plays real recordings — drum samples provided by',
      'DrumGizmo.org, CC BY 4.0. Credit them if you release the music.'
    ].forEach(line => {
      const d = el('div', null, line || ' ');
      info.appendChild(d);
    });

    wrap.appendChild(padWrap);
    wrap.appendChild(info);
    root.appendChild(wrap);

    extra.innerHTML = '';

    return {
      hint: 'Click the kit or use the printed keys · strike low on a drum for a harder hit',
      destroy() { },
      refresh() { },
      keyDown(k) {
        const pad = keyToPad[k];
        if (!pad) return false;
        hit(pad, 0.95);
        return true;
      },
      keyUp() { },
      tick(beat) {
        if (GB.transport.playing) {
          if (beat < lastFlashBeat) lastFlashBeat = beat - 0.001;   // cycle wrapped
          track.notes.forEach(n => {
            if (!n.p) return;
            if (n.b <= beat && n.b > lastFlashBeat && beat - n.b < 0.3) flash(n.p);
          });
          lastFlashBeat = beat;
        } else lastFlashBeat = -1;
      }
    };
  };

  /* ============================================================
     FRETBOARD — guitar & bass
     ============================================================ */
  function fretboardSurface(root, track, extra, cfg) {
    const I = GB.inst.get(track.type);
    const tuning = I.tuning;
    const nFrets = I.frets;
    const nStrings = tuning.length;

    const wrap = el('div', 'fret-wrap');

    /* ---- chord bar (guitar only) ---- */
    let chordBar = null, chordBtns = [];
    if (cfg.chords) {
      chordBar = el('div', 'chordbar');
      wrap.appendChild(chordBar);
    }

    /* ---- board ---- */
    const board = el('div', 'fretboard' + (cfg.electric ? ' electric' : ''));
    wrap.appendChild(board);
    const markers = el('div', 'fb-markers');
    wrap.appendChild(markers);
    root.appendChild(wrap);

    const cellEls = [];   // [stringIdx][fret]
    for (let s = nStrings - 1; s >= 0; s--) {
      const row = el('div', 'fb-row');
      cellEls[s] = [];
      for (let f = 0; f <= nFrets; f++) {
        const c = el('div', 'fb-cell');
        const str = el('div', 'str');
        str.style.height = (1 + (nStrings - 1 - s) * 0.5) + 'px';
        c.appendChild(str);
        c.appendChild(el('div', 'dotmark'));
        const midi = tuning[s] + f;
        c.appendChild(el('div', 'nm', U.pitchClass(midi)));
        if (s === Math.floor(nStrings / 2) && [3, 5, 7, 9].indexOf(f) >= 0) c.appendChild(el('div', 'fb-inlay'));
        if (f === 12 && (s === nStrings - 2 || s === 1)) c.appendChild(el('div', 'fb-inlay'));
        c.dataset.s = s; c.dataset.f = f;
        cellEls[s][f] = c;
        row.appendChild(c);
      }
      board.appendChild(row);
    }
    for (let f = 0; f <= nFrets; f++) {
      markers.appendChild(el('div', null, f === 0 ? 'open' : String(f)));
    }

    /* ---- playing ---- */
    const stringVoice = {};   // one ringing note per string
    let mouseDown = false;

    /* ---- lighting: manual plucks + chord shape + playback ---- */
    const manualLit = new Set();      // "s:f"
    let shapeLit = new Set();
    let playLit = new Set();          // midi numbers
    let lastSig = '';

    function paint() {
      const sig = [...manualLit].sort().join() + '|' + [...shapeLit].sort().join() + '|' + [...playLit].sort().join();
      if (sig === lastSig) return;
      lastSig = sig;
      for (let s = 0; s < nStrings; s++) {
        for (let f = 0; f <= nFrets; f++) {
          const k = s + ':' + f;
          const on = manualLit.has(k) || shapeLit.has(k) || playLit.has(tuning[s] + f);
          cellEls[s][f].classList.toggle('lit', on);
        }
      }
    }

    function pluck(s, f, vel) {
      const midi = tuning[s] + f;
      if (stringVoice[s] != null) GB.noteOff(stringVoice[s], { minRing: 0.55 });
      const id = GB.noteOn(track, { note: midi, vel: vel == null ? 0.9 : vel });
      stringVoice[s] = id;
      const k = s + ':' + f;
      manualLit.add(k);
      paint();
      setTimeout(() => { manualLit.delete(k); paint(); }, 240);
    }

    board.addEventListener('mousedown', ev => {
      const c = ev.target.closest('.fb-cell');
      if (!c) return;
      ev.preventDefault();
      mouseDown = true;
      pluck(+c.dataset.s, +c.dataset.f, 0.95);
    });
    board.addEventListener('mouseover', ev => {
      if (!mouseDown) return;
      const c = ev.target.closest('.fb-cell');
      if (!c) return;
      pluck(+c.dataset.s, +c.dataset.f, 0.8);   // drag = strum across strings
    });
    const upH = () => {
      if (!mouseDown) return;
      mouseDown = false;
      Object.keys(stringVoice).forEach(s => {
        GB.noteOff(stringVoice[s], { minRing: 1.2 });
        delete stringVoice[s];
      });
    };
    window.addEventListener('mouseup', upH);

    /* ---- chords & strumming ---- */
    let curKey = GB.project.key;
    let heldChord = null;

    function showShape(shape, on) {
      shapeLit = new Set();
      if (on && shape) {
        shape.forEach((f, s) => {
          if (f == null || f > nFrets) return;
          shapeLit.add(s + ':' + f);
        });
      }
      paint();
    }

    function strum(name, dir, vel) {
      const shape = GB.inst.chords[name];
      if (!shape) return;
      heldChord = name;   // A–H then pick individual strings of this chord
      const order = [];
      for (let s = 0; s < nStrings; s++) order.push(s);
      if (dir === 'up') order.reverse();
      const gap = dir === 'up' ? 0.011 : 0.016;
      let i = 0;
      order.forEach(s => {
        const f = shape[s];
        if (f == null) return;
        const v = vel * (dir === 'down' ? (1 - i * 0.03) : (0.82 + i * 0.02));
        GB.strike(track, {
          note: tuning[s] + f,
          vel: U.clamp(v, 0.2, 1.1),
          dur: 2,
          offset: i * gap
        });
        i++;
      });
      showShape(shape, true);
      clearTimeout(strum._t);
      strum._t = setTimeout(() => showShape(null, false), 420);
    }

    function buildChords() {
      if (!chordBar) return;
      chordBar.innerHTML = '';
      chordBtns = [];
      const names = GB.inst.keyChords[curKey] || GB.inst.keyChords.C;
      names.forEach((nm, i) => {
        const b = el('button', 'chord');
        b.appendChild(document.createTextNode(nm));
        b.appendChild(el('small', null, 'key ' + (i + 1)));
        b.addEventListener('mousedown', ev => {
          ev.preventDefault();
          strum(nm, ev.shiftKey || ev.button === 2 ? 'up' : 'down', 0.95);
          b.classList.add('hit');
          setTimeout(() => b.classList.remove('hit'), 200);
        });
        b.addEventListener('contextmenu', ev => ev.preventDefault());
        chordBar.appendChild(b);
        chordBtns.push(b);
      });
      const note = el('span', 'strum-note', 'Shift-click = up-stroke · drag across the strings to strum');
      chordBar.appendChild(note);
    }

    /* ---- extras (key selector) ---- */
    extra.innerHTML = '';
    if (cfg.chords) {
      const f = el('label', 'fld');
      f.appendChild(document.createTextNode('Key'));
      const sel = el('select');
      Object.keys(GB.inst.keyChords).forEach(k => {
        const o = el('option', null, k);
        o.value = k;
        if (k === curKey) o.selected = true;
        sel.appendChild(o);
      });
      sel.addEventListener('change', () => {
        curKey = sel.value;
        GB.project.key = curKey;
        buildChords();
        GB.dirty();
      });
      f.appendChild(sel);
      extra.appendChild(f);
    }
    buildChords();

    /* ---- computer keyboard ---- */
    const held = {};

    return {
      hint: cfg.chords
        ? 'Keys 1–8 strum chords (Shift = up-stroke) · A S D F G H pluck strings · click the fretboard'
        : 'Keys A S D F G H J K L play the scale · W E T Y U for sharps · click or drag the fretboard',
      destroy() { window.removeEventListener('mouseup', upH); },
      refresh() { },
      keyDown(k, ev) {
        if (cfg.chords && /^[1-8]$/.test(k)) {
          const names = GB.inst.keyChords[curKey] || GB.inst.keyChords.C;
          const nm = names[+k - 1];
          if (nm) {
            strum(nm, ev.shiftKey ? 'up' : 'down', 0.95);
            const b = chordBtns[+k - 1];
            if (b) { b.classList.add('hit'); setTimeout(() => b.classList.remove('hit'), 200); }
          }
          return true;
        }
        if (cfg.chords) {
          // A S D F G H = individual strings, low to high
          const idx = ['a', 's', 'd', 'f', 'g', 'h'].indexOf(k);
          if (idx >= 0 && idx < nStrings) {
            if (held[k]) return true;
            const shape = heldChord ? GB.inst.chords[heldChord] : null;
            const f = shape && shape[idx] != null ? shape[idx] : 0;
            pluck(idx, f, 0.9);
            held[k] = true;
            return true;
          }
          return false;
        }
        // bass: piano-style mapping from the lowest string
        const semi = KEYMAP[k];
        if (semi == null || held[k]) return semi != null;
        const midi = tuning[0] + 12 + semi;
        held[k] = GB.noteOn(track, { note: midi, vel: 0.9 });
        return true;
      },
      keyUp(k) {
        if (held[k]) {
          if (typeof held[k] === 'number') GB.noteOff(held[k], { minRing: 1.0 });
          delete held[k];
        }
      },
      tick(beat) {
        // light up whatever the arrangement is playing on this track
        const lit = new Set();
        if (GB.transport.playing) {
          track.notes.forEach(n => {
            if (n.n == null) return;
            if (n.b <= beat && beat < n.b + Math.min(n.d || 0.25, 1)) lit.add(n.n);
          });
        }
        playLit = lit;
        paint();
      }
    };
  }

  S.guitar = (root, track, extra) =>
    fretboardSurface(root, track, extra, {
      chords: true,
      electric: ['clean', 'crunch', 'lead', 'muted'].indexOf(track.preset) >= 0
    });

  S.bass = (root, track, extra) =>
    fretboardSurface(root, track, extra, { chords: false, electric: true });

  /* ============================================================
     PIANO KEYBOARD
     ============================================================ */
  S.keys = function (root, track, extra) {
    const wrap = el('div', 'piano-wrap');
    const piano = el('div', 'piano');
    wrap.appendChild(piano);
    root.appendChild(wrap);

    let octave = 4;
    const OCTAVES = 2;
    const WHITE_PC = [0, 2, 4, 5, 7, 9, 11];
    const keyEls = {};       // midi -> element
    let mouseDown = false;
    const held = {};         // pointerKey -> voice id
    const heldMidi = new Set();

    function base() { return 12 * (octave + 1); }

    function build() {
      piano.innerHTML = '';
      for (const m in keyEls) delete keyEls[m];
      const nWhite = OCTAVES * 7;
      const b = base();
      for (let i = 0; i < nWhite; i++) {
        const midi = b + Math.floor(i / 7) * 12 + WHITE_PC[i % 7];
        const w = el('div', 'wkey');
        w.appendChild(el('span', null, U.noteName(midi)));
        w.dataset.midi = midi;
        piano.appendChild(w);
        keyEls[midi] = w;
      }
      for (let i = 0; i < nWhite; i++) {
        const pc = WHITE_PC[i % 7];
        if ([0, 2, 5, 7, 9].indexOf(pc) < 0) continue;
        const midi = b + Math.floor(i / 7) * 12 + pc + 1;
        const k = el('div', 'bkey');
        k.dataset.midi = midi;
        k.style.left = `calc(${(i + 1) * 100 / nWhite}% - 13px)`;
        piano.appendChild(k);
        keyEls[midi] = k;
      }
    }

    function down(midi, vel, tag) {
      if (held[tag] != null) return;
      held[tag] = GB.noteOn(track, { note: midi, vel });
      heldMidi.add(midi);
      const e = keyEls[midi];
      if (e) e.classList.add('down');
    }
    function up(tag, midi) {
      if (held[tag] == null) return;
      GB.noteOff(held[tag], { minRing: 0.05 });
      delete held[tag];
      heldMidi.delete(midi);
      const e = keyEls[midi];
      if (e) e.classList.remove('down');
    }

    piano.addEventListener('mousedown', ev => {
      const t = ev.target.closest('[data-midi]');
      if (!t) return;
      ev.preventDefault();
      mouseDown = true;
      const r = t.getBoundingClientRect();
      const vel = U.clamp(0.45 + 0.6 * ((ev.clientY - r.top) / r.height), 0.25, 1.05);
      down(+t.dataset.midi, vel, 'mouse');
      piano._m = +t.dataset.midi;
    });
    piano.addEventListener('mouseover', ev => {
      if (!mouseDown) return;
      const t = ev.target.closest('[data-midi]');
      if (!t || +t.dataset.midi === piano._m) return;
      up('mouse', piano._m);
      down(+t.dataset.midi, 0.85, 'mouse');
      piano._m = +t.dataset.midi;
    });
    const upH = () => {
      if (!mouseDown) return;
      mouseDown = false;
      up('mouse', piano._m);
    };
    window.addEventListener('mouseup', upH);

    /* ---- extras: octave + sustain ---- */
    extra.innerHTML = '';
    const oc = el('div', 'oct-ctl');
    oc.appendChild(el('span', 'fld', 'Octave'));
    const dn = el('button', null, '−'), lbl = el('span', 'fld', 'C' + octave), upB = el('button', null, '+');
    dn.addEventListener('click', () => { octave = U.clamp(octave - 1, 0, 7); lbl.textContent = 'C' + octave; build(); });
    upB.addEventListener('click', () => { octave = U.clamp(octave + 1, 0, 7); lbl.textContent = 'C' + octave; build(); });
    oc.appendChild(dn); oc.appendChild(lbl); oc.appendChild(upB);
    extra.appendChild(oc);

    build();

    return {
      hint: 'A S D F G H J K L = white keys · W E T Y U = black keys · Z / X shift octave',
      destroy() { window.removeEventListener('mouseup', upH); },
      refresh() { },
      keyDown(k) {
        if (k === 'z') { octave = U.clamp(octave - 1, 0, 7); lbl.textContent = 'C' + octave; build(); return true; }
        if (k === 'x') { octave = U.clamp(octave + 1, 0, 7); lbl.textContent = 'C' + octave; build(); return true; }
        const semi = KEYMAP[k];
        if (semi == null) return false;
        down(base() + semi, 0.9, 'k' + k);
        return true;
      },
      keyUp(k) {
        const semi = KEYMAP[k];
        if (semi == null) return;
        up('k' + k, base() + semi);
      },
      tick(beat) {
        const lit = new Set(heldMidi);
        if (GB.transport.playing) {
          track.notes.forEach(n => {
            if (n.n == null) return;
            if (n.b <= beat && beat < n.b + (n.d || 0.25)) lit.add(n.n);
          });
        }
        for (const m in keyEls) keyEls[m].classList.toggle('down', lit.has(+m));
      }
    };
  };

  GB.makeSurface = function (root, track, extra) {
    const f = S[track.type] || S.drums;
    return f(root, track, extra);
  };

})(window.GB = window.GB || {});
