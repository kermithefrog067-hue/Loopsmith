/* ============================================================
   mixer.js — one strip per channel plus a master strip
   ============================================================ */
(function (GB) {
  'use strict';

  const U = GB.util;
  const M = GB.mixerPanel = { strips: [], host: null };

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  function dbLabel(g) {
    if (g <= 0.0001) return '-inf';
    const db = 20 * Math.log10(g);
    return (db >= 0 ? '+' : '') + db.toFixed(1) + ' dB';
  }

  function strip(track) {
    const s = el('div', 'strip' + (track.id === GB.selectedTrackId ? ' sel' : ''));
    s.addEventListener('mousedown', () => GB.ui.selectTrack(track.id));

    const name = el('div', 'strip-name', track.name);
    name.style.background = track.color;
    name.style.color = '#241202';
    s.appendChild(name);

    const pan = GB.Knob({
      min: -1, max: 1, value: track.pan, def: 0, small: true, label: 'PAN',
      format: v => v === 0 ? 'C' : (v < 0 ? 'L' : 'R') + Math.round(Math.abs(v) * 100),
      onChange: v => { track.pan = v; GB.applyMix(track); GB.dirty(); }
    });
    s.appendChild(pan.el);

    const sends = el('div', 'strip-sends');
    sends.appendChild(GB.Knob({
      min: 0, max: 0.8, value: track.rev, def: 0, small: true, label: 'REV',
      onChange: v => { track.rev = v; GB.applyMix(track); GB.dirty(); }
    }).el);
    sends.appendChild(GB.Knob({
      min: 0, max: 0.8, value: track.del, def: 0, small: true, label: 'DEL',
      onChange: v => { track.del = v; GB.applyMix(track); GB.dirty(); }
    }).el);
    s.appendChild(sends);

    const fw = el('div', 'fader-wrap');
    const val = el('div', 'strip-val', dbLabel(track.vol));
    const fader = GB.Fader({
      min: 0, max: 1.3, value: track.vol, def: 0.8,
      format: dbLabel,
      onChange: v => { track.vol = v; val.textContent = dbLabel(v); GB.applyMix(track); GB.dirty(); }
    });
    const meter = el('div', 'strip-meter');
    const bar = el('i');
    meter.appendChild(bar);
    fw.appendChild(fader.el);
    fw.appendChild(meter);
    s.appendChild(fw);
    s.appendChild(val);

    const btns = el('div', 'strip-btns');
    const mk = (cls, label, on, fn) => {
      const b = el('button', 'cm ' + cls, label);
      if (cls === 'fx') b.dataset.fx = track.id;
      b.classList.toggle('on', on);
      b.addEventListener('mousedown', e => e.stopPropagation());
      b.addEventListener('click', fn);
      return b;
    };
    btns.appendChild(mk('m', 'M', track.mute, () => {
      track.mute = !track.mute; GB.applyAllMix(); GB.ui.refreshRack(); M.refresh(); GB.dirty();
    }));
    btns.appendChild(mk('s', 'S', track.solo, () => {
      track.solo = !track.solo; GB.applyAllMix(); GB.ui.refreshRack(); M.refresh(); GB.dirty();
    }));
    btns.appendChild(mk('fx', 'FX', GB.fxActive(track), () => GB.ui.openFx(track)));
    s.appendChild(btns);

    return { el: s, track, bar, fader, val };
  }

  function masterStrip() {
    const s = el('div', 'strip master');
    const name = el('div', 'strip-name', 'MASTER');
    name.style.background = '#ff9a34';
    name.style.color = '#241202';
    s.appendChild(name);

    const fw = el('div', 'fader-wrap');
    const val = el('div', 'strip-val', dbLabel(GB.project.master));
    const fader = GB.Fader({
      min: 0, max: 1.3, value: GB.project.master, def: 0.85, format: dbLabel,
      onChange: v => {
        GB.project.master = v;
        val.textContent = dbLabel(v);
        GB.audio.mixer.masterGain.gain.setTargetAtTime(v, GB.audio.ctx.currentTime, 0.01);
        GB.dirty();
      }
    });
    const meter = el('div', 'strip-meter');
    const bar = el('i');
    meter.appendChild(bar);
    fw.appendChild(fader.el);
    fw.appendChild(meter);
    s.appendChild(fw);
    s.appendChild(val);
    return { el: s, track: null, bar, fader, val };
  }

  M.mount = function (host) {
    M.host = host;
    M.refresh();
  };

  M.refresh = function () {
    if (!M.host) return;
    M.host.innerHTML = '';
    const wrap = el('div', 'mixer');
    M.strips = [];
    const master = masterStrip();
    M.strips.push(master);
    wrap.appendChild(master.el);
    GB.project.tracks.forEach(t => {
      const s = strip(t);
      M.strips.push(s);
      wrap.appendChild(s.el);
    });
    M.host.appendChild(wrap);
  };

  M.tick = function () {
    if (!M.host || !M.strips.length) return;
    M.strips.forEach(s => {
      let lv;
      if (!s.track) lv = GB.audio.masterLevel();
      else {
        const r = GB.rt.get(s.track.id);
        lv = r ? GB.audio.mixer.channelLevel(r.channel) : 0;
      }
      s.bar.style.height = Math.min(100, Math.pow(lv, 0.55) * 200) + '%';
    });
  };

})(window.GB = window.GB || {});
