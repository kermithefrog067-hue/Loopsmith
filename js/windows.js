/* ============================================================
   windows.js — the floating window manager
   ------------------------------------------------------------
   Every panel of the studio lives in its own window: drag it by the
   title bar, resize it from any edge or corner, roll it up, maximise
   it, close it, and bring it back from the taskbar. The layout is
   saved as you go, so the desk you set up is the desk you come back to.

   The windows are declared in index.html and only *adopted* here —
   their bodies keep the element ids the rest of the app already binds
   to (#rack-body, #page-roll, #timeline …), so nothing else has to
   know that panels became windows.
   ============================================================ */
(function (GB) {
  'use strict';

  const U = GB.util;
  const W = GB.win = { list: [], byId: {}, top: 20, focused: null };
  const STORE = 'loopsmith.layout.v2';          // v1 held viewport-offset coords
  const LEGACY = 'garagebands.layout.v2';       // pre-rebrand; read once, then retired

  /* Same story as the song itself: a desk laid out under the old name is
     adopted the first time we look for it, so the rebrand doesn't reset
     anyone's windows. */
  function readLayout() {
    try {
      const cur = localStorage.getItem(STORE);
      if (cur) return cur;
      const old = localStorage.getItem(LEGACY);
      if (!old) return null;
      localStorage.setItem(STORE, old);
      localStorage.removeItem(LEGACY);
      return old;
    } catch (e) { return null; }
  }
  const $ = id => document.getElementById(id);

  /* Where each window sits the first time you ever open the studio.
     Fractions of the workspace, so it lands sensibly on any screen. */
  const DEFAULTS = {
    rack: { x: 0.00, y: 0.00, w: 0.42, h: 0.52, open: true },
    playlist: { x: 0.42, y: 0.00, w: 0.58, h: 0.52, open: true },
    inst: { x: 0.00, y: 0.52, w: 0.66, h: 0.48, open: true },
    mixer: { x: 0.66, y: 0.52, w: 0.34, h: 0.48, open: true },
    roll: { x: 0.10, y: 0.14, w: 0.72, h: 0.62, open: false },
    fx: { x: 0.28, y: 0.10, w: 0.44, h: 0.66, open: false }
  };
  const MINW = 260, MINH = 120, HEAD = 26;

  /* The desk in its OWN coordinates. Windows are absolutely positioned
     inside it, so `top: 0` is the top of the desk — measuring from the
     viewport instead would leave a dead strip the height of the toolbar
     that no window could be dragged into. */
  function area() {
    const d = $('desk');
    return { x: 0, y: 0, w: d.clientWidth, h: d.clientHeight };
  }

  /* ------------------------------------------------------------
     geometry
     ------------------------------------------------------------ */
  function place(win, g) {
    const a = area();
    // keep at least a corner of the title bar reachable, always
    const w = Math.max(MINW, Math.min(g.w, a.w));
    const h = Math.max(MINH, Math.min(g.h, a.h));
    const x = U.clamp(g.x, a.x - w + 90, a.x + a.w - 60);
    const y = U.clamp(g.y, a.y, a.y + a.h - HEAD);
    Object.assign(win.geom, { x, y, w, h });
    if (win.max) {
      win.el.style.left = a.x + 'px';
      win.el.style.top = a.y + 'px';
      win.el.style.width = a.w + 'px';
      win.el.style.height = a.h + 'px';
    } else {
      win.el.style.left = x + 'px';
      win.el.style.top = y + 'px';
      win.el.style.width = w + 'px';
      win.el.style.height = h + 'px';
    }
  }

  function fromFraction(f) {
    const a = area();
    return { x: a.x + f.x * a.w, y: a.y + f.y * a.h, w: f.w * a.w, h: f.h * a.h };
  }

  /* Canvas panels size themselves off their container, so anything that
     changes a window's box has to tell them. */
  let geomTimer = null;
  function reflow(now) {
    clearTimeout(geomTimer);
    const run = () => {
      try { if (GB.ui && GB.ui.layout) GB.ui.layout(); } catch (e) { }
      try { if (GB.roll && GB.roll.layout && W.visible('roll')) GB.roll.layout(); } catch (e) { }
    };
    if (now) run(); else geomTimer = setTimeout(run, 30);
  }
  W.reflow = reflow;

  /* ------------------------------------------------------------
     the windows themselves
     ------------------------------------------------------------ */
  W.adopt = function (id, opts) {
    const el = $('fwin-' + id);
    if (!el) return null;
    const win = {
      id, el,
      head: el.querySelector('.fwin-head'),
      body: el.querySelector('.fwin-body'),
      geom: { x: 0, y: 0, w: 0, h: 0 },
      max: false, rolled: false, open: true,
      title: (opts && opts.title) || id.toUpperCase(),
      onShow: opts && opts.onShow
    };
    W.list.push(win);
    W.byId[id] = win;

    /* --- title-bar buttons --- */
    const tools = el.querySelector('.fwin-btns');
    const mk = (cls, txt, tip, fn) => {
      const b = document.createElement('button');
      b.className = 'fwb ' + cls; b.textContent = txt; b.title = tip;
      b.addEventListener('mousedown', e => e.stopPropagation());
      b.addEventListener('click', e => { e.stopPropagation(); fn(); });
      tools.appendChild(b);
      return b;
    };
    mk('roll', '—', 'Roll up / down', () => W.rollup(id));
    mk('max', '□', 'Maximise / restore', () => W.maximise(id));
    mk('close', '×', 'Close (bring it back from the taskbar)', () => W.close(id));

    /* --- drag by the head --- */
    win.head.addEventListener('mousedown', ev => {
      if (ev.button !== 0) return;
      W.focus(id);
      if (win.max) return;                     // a maximised window does not move
      const sx = ev.clientX, sy = ev.clientY;
      const ox = win.geom.x, oy = win.geom.y;
      const move = e => {
        place(win, { x: ox + e.clientX - sx, y: oy + e.clientY - sy, w: win.geom.w, h: win.geom.h });
      };
      const up = () => {
        window.removeEventListener('mousemove', move);
        window.removeEventListener('mouseup', up);
        W.save(); reflow();
      };
      window.addEventListener('mousemove', move);
      window.addEventListener('mouseup', up);
      ev.preventDefault();
    });
    win.head.addEventListener('dblclick', () => W.maximise(id));

    /* --- resize from any edge or corner --- */
    ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'].forEach(dir => {
      const g = document.createElement('i');
      g.className = 'grip g-' + dir;
      g.addEventListener('mousedown', ev => {
        if (ev.button !== 0 || win.max) return;
        ev.stopPropagation(); ev.preventDefault();
        W.focus(id);
        const sx = ev.clientX, sy = ev.clientY;
        const o = Object.assign({}, win.geom);
        const move = e => {
          const dx = e.clientX - sx, dy = e.clientY - sy;
          const n = Object.assign({}, o);
          if (dir.indexOf('e') >= 0) n.w = o.w + dx;
          if (dir.indexOf('s') >= 0) n.h = o.h + dy;
          if (dir.indexOf('w') >= 0) { n.w = o.w - dx; n.x = o.x + dx; }
          if (dir.indexOf('n') >= 0) { n.h = o.h - dy; n.y = o.y + dy; }
          if (n.w < MINW) { if (dir.indexOf('w') >= 0) n.x = o.x + o.w - MINW; n.w = MINW; }
          if (n.h < MINH) { if (dir.indexOf('n') >= 0) n.y = o.y + o.h - MINH; n.h = MINH; }
          place(win, n);
          reflow(true);
        };
        const up = () => {
          window.removeEventListener('mousemove', move);
          window.removeEventListener('mouseup', up);
          W.save(); reflow(true);
        };
        window.addEventListener('mousemove', move);
        window.addEventListener('mouseup', up);
      });
      el.appendChild(g);
    });

    el.addEventListener('mousedown', () => W.focus(id));
    return win;
  };

  /* ------------------------------------------------------------
     open / close / focus
     ------------------------------------------------------------ */
  W.focus = function (id) {
    const win = W.byId[id];
    if (!win || !win.open) return;
    if (W.focused === id && +win.el.style.zIndex === W.top) return;
    win.el.style.zIndex = ++W.top;
    W.list.forEach(w => w.el.classList.toggle('active', w.id === id));
    W.focused = id;
    if (GB.ui) GB.ui.tab = id;      // the frame loop asks what is in front
    syncBar();
  };

  W.open = function (id, noFocus) {
    const win = W.byId[id];
    if (!win) return;
    win.open = true;
    win.el.hidden = false;
    if (!noFocus) W.focus(id);
    if (win.onShow) { try { win.onShow(); } catch (e) { } }
    reflow(true);
    syncBar(); W.save();
  };

  W.close = function (id) {
    const win = W.byId[id];
    if (!win) return;
    win.open = false;
    win.el.hidden = true;
    if (W.focused === id) {
      const next = W.list.filter(w => w.open).pop();
      W.focused = null;
      if (next) W.focus(next.id);
    }
    syncBar(); W.save();
  };

  W.toggle = function (id) {
    const win = W.byId[id];
    if (!win) return;
    // clicking the taskbar button of a buried window raises it rather
    // than hiding it — that is what everyone expects it to do
    if (win.open && W.focused !== id) { W.focus(id); return; }
    if (win.open) W.close(id); else W.open(id);
  };

  W.visible = id => !!(W.byId[id] && W.byId[id].open && !W.byId[id].rolled);

  W.maximise = function (id) {
    const win = W.byId[id];
    if (!win) return;
    win.max = !win.max;
    win.el.classList.toggle('maxed', win.max);
    if (win.rolled) { win.rolled = false; win.el.classList.remove('rolled'); }
    place(win, win.geom);
    W.focus(id); reflow(true); W.save();
  };

  W.rollup = function (id) {
    const win = W.byId[id];
    if (!win || win.max) return;
    win.rolled = !win.rolled;
    win.el.classList.toggle('rolled', win.rolled);
    reflow(); W.save();
  };

  /* ------------------------------------------------------------
     taskbar
     ------------------------------------------------------------ */
  function syncBar() {
    const bar = $('taskbar-wins');
    if (!bar) return;
    [].forEach.call(bar.children, b => {
      const w = W.byId[b.dataset.win];
      if (!w) return;
      b.classList.toggle('on', w.open);
      b.classList.toggle('front', W.focused === w.id);
    });
  }

  function buildBar() {
    const bar = $('taskbar-wins');
    bar.innerHTML = '';
    W.list.forEach(w => {
      const b = document.createElement('button');
      b.className = 'tbtn';
      b.dataset.win = w.id;
      b.textContent = w.title;
      b.addEventListener('click', () => W.toggle(w.id));
      bar.appendChild(b);
    });
    syncBar();
  }

  /* ------------------------------------------------------------
     layout persistence
     ------------------------------------------------------------ */
  W.save = function () {
    const o = {};
    W.list.forEach(w => {
      o[w.id] = { x: w.geom.x, y: w.geom.y, w: w.geom.w, h: w.geom.h, open: w.open, max: w.max, rolled: w.rolled };
    });
    try { localStorage.setItem(STORE, JSON.stringify({ o, top: W.top })); } catch (e) { }
  };

  W.reset = function () {
    try { localStorage.removeItem(STORE); localStorage.removeItem(LEGACY); } catch (e) { }
    W.list.forEach(w => {
      const d = DEFAULTS[w.id] || { x: 0.2, y: 0.2, w: 0.5, h: 0.5, open: false };
      w.max = false; w.rolled = false;
      w.el.classList.remove('maxed', 'rolled');
      place(w, fromFraction(d));
      w.open = d.open;
      w.el.hidden = !d.open;
    });
    const first = W.list.filter(w => w.open)[0];
    if (first) W.focus(first.id);
    syncBar(); reflow(true); W.save();
    if (GB.toast) GB.toast('Window layout reset');
  };

  W.restore = function () {
    let saved = null;
    try { saved = JSON.parse(readLayout() || 'null'); } catch (e) { }
    W.list.forEach(w => {
      const s = saved && saved.o && saved.o[w.id];
      const d = DEFAULTS[w.id] || { x: 0.2, y: 0.2, w: 0.5, h: 0.5, open: false };
      w.max = !!(s && s.max);
      w.rolled = !!(s && s.rolled);
      w.el.classList.toggle('maxed', w.max);
      w.el.classList.toggle('rolled', w.rolled);
      place(w, s ? { x: s.x, y: s.y, w: s.w, h: s.h } : fromFraction(d));
      w.open = s ? !!s.open : d.open;
      w.el.hidden = !w.open;
      w.el.style.zIndex = ++W.top;
    });
    const front = W.list.filter(w => w.open).pop();
    if (front) W.focus(front.id);
    syncBar();
  };

  /* ------------------------------------------------------------
     boot
     ------------------------------------------------------------ */
  W.init = function (defs) {
    defs.forEach(d => W.adopt(d.id, d));
    buildBar();
    W.restore();

    $('btn-reset-layout').addEventListener('click', W.reset);
    $('btn-tile').addEventListener('click', W.tile);

    // keep every window inside the desk when the desk changes size
    let rt = null;
    window.addEventListener('resize', () => {
      clearTimeout(rt);
      rt = setTimeout(() => {
        W.list.forEach(w => place(w, w.geom));
        reflow(true);
      }, 80);
    });
  };

  /* lay the open windows out in a grid — the "I have made a mess" button */
  W.tile = function () {
    const open = W.list.filter(w => w.open && !w.max);
    if (!open.length) return;
    const a = area();
    const cols = Math.ceil(Math.sqrt(open.length));
    const rows = Math.ceil(open.length / cols);
    open.forEach((w, i) => {
      const c = i % cols, r = Math.floor(i / cols);
      w.rolled = false; w.el.classList.remove('rolled');
      place(w, {
        x: a.x + (c * a.w) / cols, y: a.y + (r * a.h) / rows,
        w: a.w / cols, h: a.h / rows
      });
    });
    reflow(true); W.save();
  };

})(window.GB = window.GB || {});
