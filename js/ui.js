/* ============================================================
   ui.js — toolbar, channel rack, playlist, dock
   ============================================================ */
(function (GB) {
  'use strict';

  const U = GB.util;
  const RULER = 24;
  const ROW = 46;

  const ui = GB.ui = {
    pxPerBar: 84,
    surface: null,
    tab: 'inst',
    canvas: null,
    g: null
  };
  const $ = id => document.getElementById(id);

  /* ---------------- toast ---------------- */
  let toastT = null;
  GB.toast = function (msg, ms) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastT);
    toastT = setTimeout(() => t.classList.remove('show'), ms || 2400);
  };

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function hexA(hex, a) {
    const n = parseInt(hex.slice(1), 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
  }
  function shade(hex, f) {
    const n = parseInt(hex.slice(1), 16);
    const c = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map(v => Math.round(U.clamp(v * f, 0, 255)));
    return '#' + c.map(v => v.toString(16).padStart(2, '0')).join('');
  }

  /* ============================================================
     Background render queue — keeps first-play hitches off the
     main thread's critical path.
     ============================================================ */
  const warm = { jobs: [], running: false, done: 0, total: 0 };

  ui.enqueueWarmup = function (track) {
    const jobs = GB.inst.warmupJobs(GB.audio.ctx, track.type, track.preset);
    if (!jobs.length) return;
    warm.jobs.push.apply(warm.jobs, jobs);
    warm.total += jobs.length;
    if (!warm.running) drainWarm();
  };

  function drainWarm() {
    warm.running = true;
    const step = () => {
      const t0 = performance.now();
      // render until we have used up a frame's worth of time
      while (warm.jobs.length && performance.now() - t0 < 9) {
        try { warm.jobs.shift()(); } catch (e) { }
        warm.done++;
      }
      updateRackSub();
      if (warm.jobs.length) setTimeout(step, 16);
      else { warm.running = false; warm.done = warm.total = 0; updateRackSub(); }
    };
    setTimeout(step, 30);
  }

  function updateRackSub() {
    const P = GB.project;
    const bars = P.loop.on ? Math.max(1, Math.round((P.loop.end - P.loop.start) / P.beatsPerBar)) : 2;
    const from = Math.floor((P.loop.on ? P.loop.start : 0) / P.beatsPerBar) + 1;
    let s = `steps = bars ${from}–${from + Math.min(bars, 4) - 1} of the cycle · 1/16 grid`;
    if (warm.jobs.length) s = `preparing instruments… ${warm.total - warm.jobs.length}/${warm.total}`;
    const e = $('rack-sub');
    if (e) e.textContent = s;
  }

  /* ============================================================
     Channel rack
     ============================================================ */
  function stepRegion() {
    const P = GB.project;
    let base = 0, bars = 2;
    if (P.loop.on && P.loop.end > P.loop.start) {
      base = P.loop.start;
      bars = U.clamp(Math.round((P.loop.end - P.loop.start) / P.beatsPerBar), 1, 4);
    }
    return { base, steps: bars * 16 };
  }

  let painting = false, paintVal = true;
  window.addEventListener('mouseup', () => { painting = false; });

  function buildSteps(track, lane) {
    const { base, steps } = stepRegion();
    const box = el('div', 'chan-steps');
    box.style.setProperty('--sc', track.color);
    box.style.setProperty('--sc2', shade(track.color, 0.62));
    let grp = null;
    for (let s = 0; s < steps; s++) {
      if (s % 4 === 0) { grp = el('div', 'stepgrp'); box.appendChild(grp); }
      const b = el('button', 'step');
      b.dataset.step = s;
      const beat = base + s * 0.25;
      if (GB.stepAt(track, lane, beat) >= 0) b.classList.add('on');
      b.addEventListener('mousedown', ev => {
        ev.preventDefault();
        ev.stopPropagation();
        painting = true;
        paintVal = !b.classList.contains('on');
        applyStep(track, lane, beat, b);
      });
      b.addEventListener('mouseenter', () => {
        if (painting) applyStep(track, lane, beat, b);
      });
      grp.appendChild(b);
    }
    return box;
  }

  function applyStep(track, lane, beat, btn) {
    if (!GB.toggleStep(track, lane, beat, paintVal)) return;
    btn.classList.toggle('on', paintVal);
    if (paintVal) {
      const ctx = GB.audio.ctx;
      const r = GB.runtimeFor(track);
      GB.inst.get(track.type).play(ctx, r.chain.input, ctx.currentTime, {
        note: lane.note, pad: lane.pad, vel: 0.9, preset: track.preset,
        dur: lane.pad ? undefined : 0.3
      });
    }
    if (GB.win.visible('roll')) GB.roll.draw();
    ui.draw();
  }

  ui.renderRack = function () {
    const host = $('rack-body');
    const scroll = host.scrollTop;
    host.innerHTML = '';

    GB.project.tracks.forEach(track => {
      const row = el('div', 'chan' + (track.id === GB.selectedTrackId ? ' sel' : ''));
      row.addEventListener('mousedown', () => ui.selectTrack(track.id));

      const led = el('div', 'chan-led');
      track._led = led;
      row.appendChild(led);

      const name = el('input', 'chan-name');
      name.value = track.name;
      name.addEventListener('mousedown', e => e.stopPropagation());
      name.addEventListener('change', () => {
        track.name = name.value || track.name;
        GB.dirty(); ui.updateDockMeta(); GB.mixerPanel.refresh();
      });
      row.appendChild(name);

      const mini = el('div', 'chan-mini');
      const mk = (cls, label, on, fn, title) => {
        const b = el('button', 'cm ' + cls, label);
        b.classList.toggle('on', on);
        b.title = title;
        b.addEventListener('mousedown', e => e.stopPropagation());
        b.addEventListener('click', fn);
        return b;
      };
      mini.appendChild(mk('m', 'M', track.mute, () => {
        track.mute = !track.mute; GB.applyAllMix(); ui.renderRack(); GB.mixerPanel.refresh(); GB.dirty();
      }, 'Mute'));
      mini.appendChild(mk('s', 'S', track.solo, () => {
        track.solo = !track.solo; GB.applyAllMix(); ui.renderRack(); GB.mixerPanel.refresh(); GB.dirty();
      }, 'Solo'));
      mini.appendChild(mk('r', '●', track.armed, () => {
        track.armed = !track.armed; ui.renderRack(); GB.dirty();
      }, 'Record enable'));
      row.appendChild(mini);

      row.appendChild(GB.Knob({
        min: -1, max: 1, value: track.pan, def: 0, small: true, label: 'PAN',
        format: v => v === 0 ? 'C' : (v < 0 ? 'L' : 'R') + Math.round(Math.abs(v) * 100),
        onChange: v => { track.pan = v; GB.applyMix(track); GB.dirty(); GB.mixerPanel.refresh(); }
      }).el);
      row.appendChild(GB.Knob({
        min: 0, max: 1.3, value: track.vol, def: 0.8, small: true, label: 'VOL',
        onChange: v => { track.vol = v; GB.applyMix(track); GB.dirty(); GB.mixerPanel.refresh(); }
      }).el);

      const mtr = el('div', 'chan-meter');
      const bar = el('i');
      mtr.appendChild(bar);
      track._meterEl = bar;
      row.appendChild(mtr);

      if (track.type === 'drums') {
        const all = el('button', 'cm', track.showAllPads ? '16' : '4');
        all.title = 'Show all 16 pads / just the busy ones';
        all.addEventListener('mousedown', e => e.stopPropagation());
        all.addEventListener('click', () => { track.showAllPads = !track.showAllPads; ui.renderRack(); });
        row.appendChild(all);
      }

      // every channel has its own insert rack; this is the way in
      const fxb = el('button', 'cm fx', 'FX');
      fxb.dataset.fx = track.id;
      fxb.classList.toggle('on', GB.fxActive(track));
      fxb.title = 'Effects for ' + track.name;
      fxb.addEventListener('mousedown', e => e.stopPropagation());
      fxb.addEventListener('click', () => ui.openFx(track));
      row.appendChild(fxb);

      const del = el('button', 'chan-del', '×');
      del.title = 'Delete channel';
      del.addEventListener('mousedown', e => e.stopPropagation());
      del.addEventListener('click', () => ui.deleteTrack(track));
      row.appendChild(del);

      const lanes = GB.rackLanes(track);
      if (track.type !== 'drums') row.appendChild(buildSteps(track, lanes[0]));
      host.appendChild(row);

      if (track.type === 'drums') {
        lanes.forEach(lane => {
          const r = el('div', 'chan lane' + (track.id === GB.selectedTrackId ? ' sel' : ''));
          r.style.height = '26px';
          r.addEventListener('mousedown', () => ui.selectTrack(track.id));
          const sp = el('div');
          sp.style.cssText = 'flex:0 0 150px;font-size:10px;color:#9a9a9a;padding-left:22px;' +
            'white-space:nowrap;overflow:hidden;text-overflow:ellipsis';
          sp.textContent = lane.label;
          r.appendChild(sp);
          r.appendChild(buildSteps(track, lane));
          host.appendChild(r);
        });
      }
    });

    host.scrollTop = scroll;
    updateRackSub();
  };

  ui.refreshRack = function () {
    // cheap path: only recolour the step buttons
    const { base } = stepRegion();
    const host = $('rack-body');
    if (!host) return;
    let ti = 0;
    const rowsEls = host.querySelectorAll('.chan');
    let idx = 0;
    GB.project.tracks.forEach(track => {
      const lanes = GB.rackLanes(track);
      const laneList = track.type === 'drums' ? lanes : [lanes[0]];
      const rowCount = track.type === 'drums' ? 1 + lanes.length : 1;
      for (let i = 0; i < rowCount; i++) {
        const rowEl = rowsEls[idx + i];
        if (!rowEl) continue;
        const box = rowEl.querySelector('.chan-steps');
        if (!box) continue;
        const lane = track.type === 'drums' ? laneList[i - 1] : laneList[0];
        if (!lane) continue;
        box.querySelectorAll('.step').forEach(b => {
          const beat = base + (+b.dataset.step) * 0.25;
          b.classList.toggle('on', GB.stepAt(track, lane, beat) >= 0);
        });
      }
      idx += rowCount;
      ti++;
    });
  };

  ui.deleteTrack = function (track) {
    const P = GB.project;
    if (P.tracks.length <= 1) { GB.toast('The song needs at least one channel'); return; }
    if (track.notes.length && !confirm('Delete "' + track.name + '" and its ' + track.notes.length + ' notes?')) return;
    const r = GB.rt.get(track.id);
    if (r) { try { r.chain.output.disconnect(); r.channel.vol.gain.value = 0; } catch (e) { } GB.rt.delete(track.id); }
    P.tracks = P.tracks.filter(t => t !== track);
    if (GB.selectedTrackId === track.id) GB.selectedTrackId = P.tracks[0].id;
    ui.renderRack();
    ui.mountSurface();
    GB.mixerPanel.refresh();
    ui.layout();
    GB.dirty();
  };

  ui.addTrack = function (type) {
    const t = GB.makeTrack(type);
    GB.project.tracks.push(t);
    GB.buildRuntime(t);
    GB.selectedTrackId = t.id;
    ui.enqueueWarmup(t);
    ui.renderRack();
    ui.mountSurface();
    GB.mixerPanel.refresh();
    ui.layout();
    GB.dirty();
    GB.toast(t.name + ' channel added');
  };

  ui.selectTrack = function (id) {
    if (GB.selectedTrackId === id) return;
    GB.selectedTrackId = id;
    ui.renderRack();
    ui.mountSurface();
    GB.mixerPanel.refresh();
    if (GB.win.visible('fx')) GB.fxPanel.refresh();
    if (GB.win.visible('roll')) GB.roll.setTrack(GB.selectedTrack());
    ui.draw();
  };

  /* ============================================================
     Dock
     ============================================================ */
  ui.updateDockMeta = function () {
    const t = GB.selectedTrack();
    $('stage-type').textContent = GB.inst.get(t.type).label.toUpperCase();
    $('stage-name').textContent = t.name;
  };

  ui.mountSurface = function () {
    const track = GB.selectedTrack();
    const body = $('page-inst');
    const extra = $('stage-extra');
    if (ui.surface && ui.surface.destroy) ui.surface.destroy();
    body.innerHTML = '';
    ui.updateDockMeta();

    const sel = $('sel-preset');
    sel.innerHTML = '';
    GB.inst.get(track.type).presets.forEach(p => {
      const o = document.createElement('option');
      o.value = p.id; o.textContent = p.name;
      if (p.id === track.preset) o.selected = true;
      sel.appendChild(o);
    });

    ui.surface = GB.makeSurface(body, track, extra);
    $('stage-hint').textContent = ui.surface.hint || '';
  };

  /* Panels are windows now, so "show me the mixer" means open it and
     raise it rather than swap a tab. */
  /* Relight every FX button in the app. Cheap enough to call on each
     knob move, and it means you can see which channels are processed
     without opening them one at a time. */
  ui.syncFxLights = function () {
    document.querySelectorAll('[data-fx]').forEach(b => {
      const t = GB.trackById(b.dataset.fx);
      if (!t) return;
      const on = GB.fxActive(t);
      b.classList.toggle('on', on);
      b.classList.toggle('lit', on);
    });
  };

  /* open the effects window on a specific channel */
  ui.openFx = function (track) {
    if (track && track.id !== GB.selectedTrackId) ui.selectTrack(track.id);
    GB.win.open('fx');
    GB.fxPanel.refresh();
  };

  ui.setTab = function (tab) {
    ui.tab = tab;
    if (GB.win && GB.win.byId[tab]) GB.win.open(tab);
    if (tab === 'roll') { GB.roll.setTrack(GB.selectedTrack()); GB.roll.layout(); }
    if (tab === 'mixer') GB.mixerPanel.refresh();
    if (tab === 'fx') GB.fxPanel.refresh();
  };

  /* ============================================================
     Playlist canvas
     ============================================================ */
  ui.layout = function () {
    const wrap = $('playlist-wrap');
    const c = ui.canvas;
    if (!c || !wrap) return;
    const P = GB.project;
    const cssW = Math.max(wrap.clientWidth, P.bars * ui.pxPerBar + 2);
    const cssH = Math.max(wrap.clientHeight, RULER + P.tracks.length * ROW + 2);
    const dpr = window.devicePixelRatio || 1;
    c.style.width = cssW + 'px';
    c.style.height = cssH + 'px';
    c.width = Math.round(cssW * dpr);
    c.height = Math.round(cssH * dpr);
    ui.g.setTransform(dpr, 0, 0, dpr, 0, 0);
    ui._w = cssW; ui._h = cssH;
    ui.draw();
  };

  const beatToX = b => (b / GB.project.beatsPerBar) * ui.pxPerBar;
  const xToBeat = x => (x / ui.pxPerBar) * GB.project.beatsPerBar;

  ui.draw = function () {
    const g = ui.g;
    if (!g) return;
    const P = GB.project;
    const W = ui._w, H = ui._h;
    const bpb = P.beatsPerBar;
    const pxBeat = ui.pxPerBar / bpb;
    const songW = beatToX(P.bars * bpb);

    g.clearRect(0, 0, W, H);
    g.fillStyle = '#2b2b2b';
    g.fillRect(0, 0, W, H);
    g.fillStyle = '#242424';
    g.fillRect(songW, 0, W - songW, H);

    if (P.loop.on && P.loop.end > P.loop.start) {
      g.fillStyle = 'rgba(255,138,30,0.06)';
      g.fillRect(beatToX(P.loop.start), RULER, beatToX(P.loop.end) - beatToX(P.loop.start), H - RULER);
    }

    P.tracks.forEach((t, i) => {
      const y = RULER + i * ROW;
      g.fillStyle = i % 2 ? '#2f2f2f' : '#2a2a2a';
      g.fillRect(0, y, songW, ROW);
      if (t.id === GB.selectedTrackId) {
        g.fillStyle = 'rgba(255,138,30,0.05)';
        g.fillRect(0, y, songW, ROW);
      }
      g.strokeStyle = '#222';
      g.lineWidth = 1;
      g.beginPath(); g.moveTo(0, y + ROW + .5); g.lineTo(W, y + ROW + .5); g.stroke();
    });

    const totalBeats = P.bars * bpb;
    for (let b = 0; b <= totalBeats; b++) {
      const x = Math.round(beatToX(b)) + 0.5;
      const isBar = b % bpb === 0;
      if (!isBar && pxBeat < 15) continue;
      g.strokeStyle = isBar ? '#3d3d3d' : '#303030';
      g.beginPath(); g.moveTo(x, RULER); g.lineTo(x, H); g.stroke();
    }

    // clips + notes
    P.tracks.forEach((track, i) => {
      const y0 = RULER + i * ROW;
      if (!track.notes.length) return;
      let minB = Infinity, maxB = -Infinity;
      track.notes.forEach(n => {
        if (n.b < minB) minB = n.b;
        const e = n.b + (n.n != null ? (n.d || 0.25) : 0.25);
        if (e > maxB) maxB = e;
      });
      const rx = beatToX(minB), rw = Math.max(6, beatToX(maxB) - rx);
      g.fillStyle = hexA(track.color, 0.16);
      g.strokeStyle = hexA(track.color, 0.65);
      g.lineWidth = 1;
      g.fillRect(rx + 1, y0 + 2, rw - 2, ROW - 5);
      g.strokeRect(rx + 1.5, y0 + 2.5, rw - 3, ROW - 6);
      g.fillStyle = hexA(track.color, 0.85);
      g.fillRect(rx + 1, y0 + 2, rw - 2, 2);

      const pad = 7, h = ROW - pad * 2;
      if (track.type === 'drums') {
        const pads = GB.inst.drums.pads;
        const laneH = h / pads.length;
        track.notes.forEach(n => {
          const li = pads.findIndex(p => p.id === n.p);
          if (li < 0) return;
          g.fillStyle = hexA(track.color, 0.4 + 0.6 * U.clamp(n.v || 1, 0, 1));
          g.fillRect(beatToX(n.b), y0 + pad + li * laneH, Math.max(2, pxBeat * 0.14), Math.max(1.5, laneH - 0.5));
        });
      } else {
        let lo = 127, hi = 0;
        track.notes.forEach(n => { if (n.n != null) { if (n.n < lo) lo = n.n; if (n.n > hi) hi = n.n; } });
        if (hi - lo < 12) { const c = (hi + lo) / 2; lo = c - 6; hi = c + 6; }
        const span = hi - lo;
        track.notes.forEach(n => {
          if (n.n == null) return;
          const x = beatToX(n.b);
          const w = Math.max(2.5, beatToX(n.d || 0.25) - 1);
          const yy = y0 + pad + (1 - (n.n - lo) / span) * (h - 3);
          g.fillStyle = hexA(track.color, 0.5 + 0.5 * U.clamp(n.v || 1, 0, 1));
          g.fillRect(x, yy, w, 3);
        });
      }
    });

    // ruler
    g.fillStyle = '#303030';
    g.fillRect(0, 0, W, RULER);
    g.strokeStyle = '#1a1a1a';
    g.beginPath(); g.moveTo(0, RULER + .5); g.lineTo(W, RULER + .5); g.stroke();
    if (P.loop.on && P.loop.end > P.loop.start) {
      const lx = beatToX(P.loop.start), lw = beatToX(P.loop.end) - lx;
      g.fillStyle = '#ff8a1e';
      g.fillRect(lx, 0, lw, 4);
      g.fillStyle = 'rgba(255,138,30,0.12)';
      g.fillRect(lx, 0, lw, RULER);
    }
    g.font = '9px Consolas,monospace';
    g.textBaseline = 'middle';
    for (let bar = 0; bar <= P.bars; bar++) {
      const x = Math.round(beatToX(bar * bpb)) + 0.5;
      g.strokeStyle = '#4e4e4e';
      g.beginPath(); g.moveTo(x, 7); g.lineTo(x, RULER); g.stroke();
      if (ui.pxPerBar >= 44 || bar % 4 === 0) {
        g.fillStyle = '#9a9a9a';
        g.fillText(String(bar + 1), x + 3, RULER - 7);
      }
    }

    const beat = GB.transport.nowBeat();
    const px = Math.round(beatToX(beat)) + 0.5;
    g.strokeStyle = GB.transport.recording ? '#ff5c5c' : '#ffffff';
    g.lineWidth = 1;
    g.beginPath(); g.moveTo(px, 0); g.lineTo(px, H); g.stroke();
    g.fillStyle = GB.transport.recording ? '#ff5c5c' : '#ff8a1e';
    g.beginPath();
    g.moveTo(px - 5, 0); g.lineTo(px + 5, 0); g.lineTo(px, 8); g.closePath(); g.fill();
  };

  function bindCanvas() {
    const c = ui.canvas;
    let dragging = null;

    c.addEventListener('mousedown', ev => {
      const r = c.getBoundingClientRect();
      const x = ev.clientX - r.left, y = ev.clientY - r.top;
      if (y < RULER) { dragging = { x0: x, moved: false }; return; }
      const idx = Math.floor((y - RULER) / ROW);
      const track = GB.project.tracks[idx];
      if (track) ui.selectTrack(track.id);
    });

    window.addEventListener('mousemove', ev => {
      if (!dragging) return;
      const r = c.getBoundingClientRect();
      const x = ev.clientX - r.left;
      if (Math.abs(x - dragging.x0) > 4) dragging.moved = true;
      if (!dragging.moved) return;
      const P = GB.project, bpb = P.beatsPerBar;
      const a = Math.max(0, Math.round(xToBeat(Math.min(dragging.x0, x)) / bpb) * bpb);
      let b = Math.max(0, Math.round(xToBeat(Math.max(dragging.x0, x)) / bpb) * bpb);
      if (b <= a) b = a + bpb;
      P.loop.start = a; P.loop.end = b; P.loop.on = true;
      ui.syncTransport();
      ui.renderRack();
      GB.dirty();
    });

    window.addEventListener('mouseup', ev => {
      if (!dragging) return;
      if (!dragging.moved) {
        const r = c.getBoundingClientRect();
        GB.transport.locate(Math.max(0, xToBeat(ev.clientX - r.left)));
      }
      dragging = null;
    });

    c.addEventListener('contextmenu', ev => {
      ev.preventDefault();
      const r = c.getBoundingClientRect();
      const x = ev.clientX - r.left, y = ev.clientY - r.top;
      if (y < RULER) return;
      const idx = Math.floor((y - RULER) / ROW);
      const track = GB.project.tracks[idx];
      if (!track || !track.notes.length) return;
      const beat = xToBeat(x);
      let best = -1, bestD = 0.4;
      track.notes.forEach((n, i) => {
        const d = Math.abs(n.b - beat);
        if (d < bestD) { bestD = d; best = i; }
      });
      if (best >= 0) {
        track.notes.splice(best, 1);
        GB.dirty();
        ui.refreshRack();
        if (GB.win.visible('roll')) GB.roll.draw();
        GB.toast('Note erased');
      }
    });

    $('playlist-wrap').addEventListener('wheel', ev => {
      if (!ev.ctrlKey) return;
      ev.preventDefault();
      ui.pxPerBar = U.clamp(ui.pxPerBar * (ev.deltaY < 0 ? 1.15 : 0.87), 26, 400);
      ui.layout();
    }, { passive: false });
  }

  /* ============================================================
     Toolbar
     ============================================================ */
  ui.syncTransport = function () {
    const T = GB.transport, P = GB.project;
    $('btn-play').classList.toggle('on', T.playing);
    $('btn-record').classList.toggle('on', T.recording);
    $('btn-loop').classList.toggle('on', P.loop.on);
    $('btn-metro').classList.toggle('on', P.metronome);
  };

  ui.bind = function () {
    const P = GB.project, T = GB.transport;

    $('btn-play').addEventListener('click', () => { T.toggle(); ui.syncTransport(); });
    $('btn-record').addEventListener('click', () => { T.record(); ui.syncTransport(); });
    $('btn-rewind').addEventListener('click', () => { T.stop(true); ui.syncTransport(); });
    $('btn-loop').addEventListener('click', () => {
      P.loop.on = !P.loop.on;
      ui.syncTransport(); ui.renderRack(); ui.draw(); GB.dirty();
    });
    $('btn-metro').addEventListener('click', () => { P.metronome = !P.metronome; ui.syncTransport(); GB.dirty(); });

    // tempo: drag the LCD, FL style
    const setBpm = v => {
      P.bpm = U.clamp(Math.round(v), 40, 300);
      $('lcd-bpm').textContent = P.bpm;
      GB.audio.mixer.setDelayTime(GB.spb() * 0.75);
      GB.dirty();
    };
    $('lcd-bpm').textContent = P.bpm;
    GB.dragY($('tempo-drag'), (dy, fine) => setBpm(P.bpm + dy * (fine ? 0.25 : 1)));
    $('tempo-drag').addEventListener('wheel', ev => {
      ev.preventDefault();
      setBpm(P.bpm - Math.sign(ev.deltaY) * (ev.shiftKey ? 0.25 : 1));
    }, { passive: false });
    $('tempo-drag').addEventListener('dblclick', () => {
      const v = prompt('Tempo (BPM)', String(P.bpm));
      if (v) setBpm(parseFloat(v) || P.bpm);
    });

    const bars = $('inp-bars');
    bars.value = P.bars;
    bars.addEventListener('change', () => {
      P.bars = U.clamp(parseInt(bars.value, 10) || 16, 1, 128);
      bars.value = P.bars;
      ui.layout();
      if (GB.win.visible('roll')) GB.roll.layout();
      GB.dirty();
    });

    $('sel-quant').value = String(P.quantize);
    $('sel-quant').addEventListener('change', e => {
      P.quantize = parseFloat(e.target.value);
      GB.dirty();
      if (GB.win.visible('roll')) GB.roll.draw();
    });
    $('sel-countin').value = String(P.countIn);
    $('sel-countin').addEventListener('change', e => { P.countIn = parseFloat(e.target.value); GB.dirty(); });

    // swing + master knobs — kept on `ui` so a loaded song can move them
    ui.kSwing = GB.Knob({
      min: 0, max: 0.6, value: P.swing || 0, def: 0, label: 'SWING',
      format: v => Math.round(v * 100) + '%',
      onChange: v => { P.swing = v; GB.dirty(); }
    });
    $('k-swing').appendChild(ui.kSwing.el);
    ui.kMaster = GB.Knob({
      min: 0, max: 1.3, value: P.master, def: 0.85, label: 'MASTER',
      onChange: v => {
        P.master = v;
        GB.audio.mixer.masterGain.gain.setTargetAtTime(v, GB.audio.ctx.currentTime, 0.01);
        GB.dirty();
        GB.mixerPanel.refresh();
      }
    });
    $('k-master').appendChild(ui.kMaster.el);

    $('sel-preset').addEventListener('change', e => {
      const t = GB.selectedTrack();
      t.preset = e.target.value;
      GB.buildRuntime(t);
      ui.enqueueWarmup(t);
      ui.mountSurface();
      GB.dirty();
    });

    $('btn-add-channel').addEventListener('click', ev => { ev.stopPropagation(); ui.addTrackMenu(); });

    $('btn-clear-track').addEventListener('click', () => {
      const t = GB.selectedTrack();
      if (!t.notes.length) { GB.toast('That channel is already empty'); return; }
      if (!confirm('Erase all ' + t.notes.length + ' notes on "' + t.name + '"?')) return;
      GB.clearTrack(t);
      ui.renderRack();
      ui.draw();
      if (GB.win.visible('roll')) GB.roll.refresh();
      GB.toast('Channel cleared');
    });



    $('btn-save').addEventListener('click', () => {
      if (GB.saveLocal()) GB.toast('Saved to this browser');
      else GB.toast('Save failed — ' + GB.saveError + '. Export a .json instead.');
    });
    $('btn-export-json').addEventListener('click', () => {
      GB.download(new Blob([GB.serialize()], { type: 'application/json' }),
        (P.name || 'song').replace(/\s+/g, '-').toLowerCase() + '.json');
    });
    $('btn-import').addEventListener('click', () => $('file-import').click());
    $('file-import').addEventListener('change', ev => {
      const f = ev.target.files[0];
      if (!f) return;
      const fr = new FileReader();
      fr.onload = () => {
        try { GB.loadFrom(fr.result); ui.afterLoad(); GB.toast('Loaded ' + f.name); }
        catch (e) { GB.toast('Could not read that file'); }
      };
      fr.readAsText(f);
      ev.target.value = '';
    });

    $('btn-bounce').addEventListener('click', async () => {
      const btn = $('btn-bounce');
      if (!P.tracks.some(t => t.notes.length)) { GB.toast('Nothing recorded yet'); return; }
      btn.disabled = true;
      btn.textContent = 'RENDERING…';
      try {
        const blob = await GB.bounce();
        GB.download(blob, (P.name || 'song').replace(/\s+/g, '-').toLowerCase() + '.wav');
        GB.toast('Rendered to WAV');
      } catch (e) {
        console.error(e);
        GB.toast('Render failed: ' + e.message);
      }
      btn.disabled = false;
      btn.textContent = 'RENDER WAV';
    });

    // (the rack/playlist splitter is gone — every panel is its own window now)

    window.addEventListener('resize', () => {
      ui.layout();
      if (GB.win.visible('roll')) GB.roll.layout();
    });
    T.onStateChange = () => ui.syncTransport();
  };

  ui.addTrackMenu = function () {
    const menu = $('add-menu');
    if (!menu.hidden) { menu.hidden = true; return; }
    menu.innerHTML = '';
    ['drums', 'bass', 'guitar', 'keys'].forEach(type => {
      const info = GB.TYPE_INFO[type];
      const b = el('button');
      const sw = el('span', 'sw');
      sw.style.background = info.color;
      b.appendChild(sw);
      b.appendChild(document.createTextNode(info.name));
      b.addEventListener('click', () => { menu.hidden = true; ui.addTrack(type); });
      menu.appendChild(b);
    });
    menu.hidden = false;
    const close = ev => {
      if (menu.contains(ev.target)) return;
      menu.hidden = true;
      window.removeEventListener('mousedown', close);
    };
    setTimeout(() => window.addEventListener('mousedown', close), 0);
  };

  ui.afterLoad = function () {
    $('lcd-bpm').textContent = GB.project.bpm;
    $('inp-bars').value = GB.project.bars;
    $('sel-quant').value = String(GB.project.quantize);
    $('sel-countin').value = String(GB.project.countIn);
    if (ui.kSwing) ui.kSwing.set(GB.project.swing || 0);
    if (ui.kMaster) ui.kMaster.set(GB.project.master);
    ui.renderRack();
    ui.mountSurface();
    GB.mixerPanel.refresh();
    ui.layout();
    ui.syncTransport();
    GB.project.tracks.forEach(ui.enqueueWarmup);
    if (GB.win.visible('roll')) GB.roll.setTrack(GB.selectedTrack());
  };

  /* ============================================================
     Animation loop
     ============================================================ */
  function fmt(n, w) { return String(n).padStart(w, '0'); }

  function frame() {
    const T = GB.transport;
    const P = GB.project;
    const beat = T.nowBeat();

    if (T.inCountIn()) {
      $('lcd-bar').textContent = '---';
      $('lcd-beat').textContent = '-';
      $('lcd-tick').textContent = '--';
    } else {
      $('lcd-bar').textContent = fmt(Math.floor(beat / P.beatsPerBar) + 1, 3);
      $('lcd-beat').textContent = String(Math.floor(beat % P.beatsPerBar) + 1);
      $('lcd-tick').textContent = fmt(Math.floor((beat % 1) * 100), 2);
    }

    ui.draw();

    if (T.playing) {
      const wrap = $('playlist-wrap');
      const x = beatToX(beat);
      if (x > wrap.scrollLeft + wrap.clientWidth - 80) wrap.scrollLeft = x - wrap.clientWidth * 0.55;
      else if (x < wrap.scrollLeft) wrap.scrollLeft = Math.max(0, x - 30);
    }

    const peak = GB.audio.masterLevel();
    const pct = Math.min(100, Math.pow(peak, 0.6) * 118);
    $('meter-l').style.width = pct + '%';
    $('meter-r').style.width = pct * 0.94 + '%';

    P.tracks.forEach(t => {
      const r = GB.rt.get(t.id);
      if (!r) return;
      const lv = GB.audio.mixer.channelLevel(r.channel);
      if (t._meterEl) t._meterEl.style.height = Math.min(100, Math.pow(lv, 0.55) * 210) + '%';
      if (t._led) t._led.classList.toggle('lit', lv > 0.012);
    });

    // step playhead in the rack
    const reg = stepRegion();
    const s = Math.floor((beat - reg.base) / 0.25);
    if (s !== ui._lastStep) {
      ui._lastStep = s;
      document.querySelectorAll('#rack-body .step').forEach(b => {
        b.classList.toggle('play', T.playing && +b.dataset.step === s);
      });
    }

    // windows are not exclusive any more: whatever is open, update it
    if (GB.win.visible('inst') && ui.surface && ui.surface.tick) ui.surface.tick(beat);
    if (GB.win.visible('roll')) GB.roll.draw();
    if (GB.win.visible('mixer')) GB.mixerPanel.tick();

    requestAnimationFrame(frame);
  }

  ui.init = function () {
    ui.canvas = $('timeline');
    ui.g = ui.canvas.getContext('2d');
    bindCanvas();
    ui.bind();
    ui.renderRack();
    ui.mountSurface();
    GB.roll.mount($('page-roll'));
    GB.mixerPanel.mount($('page-mixer'));
    GB.fxPanel.mount($('page-fx'));
    GB.win.init([
      { id: 'rack', title: 'RACK' },
      { id: 'playlist', title: 'PLAYLIST' },
      { id: 'inst', title: 'INSTRUMENT' },
      { id: 'roll', title: 'PIANO ROLL', onShow: () => { GB.roll.setTrack(GB.selectedTrack()); GB.roll.layout(); } },
      { id: 'mixer', title: 'MIXER', onShow: () => GB.mixerPanel.refresh() },
      { id: 'fx', title: 'EFFECTS', onShow: () => GB.fxPanel.refresh() }
    ]);
    ui.layout();
    ui.syncTransport();
    GB.project.tracks.forEach(ui.enqueueWarmup);
    requestAnimationFrame(frame);
  };

  GB.onNoteRecorded = function () {
    ui.refreshRack();
    if (GB.win.visible('roll')) GB.roll.draw();
  };

})(window.GB = window.GB || {});
