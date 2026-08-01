/* ============================================================
   widgets.js — rotary knobs and channel faders
   ------------------------------------------------------------
   Both are drag-vertically controls, the way a hardware-style DAW
   expects: drag up/down to change, Shift for fine, double-click to
   reset, wheel to nudge.
   ============================================================ */
(function (GB) {
  'use strict';
  const U = GB.util;

  function drag(el, onDelta, onDone) {
    el.addEventListener('mousedown', ev => {
      if (ev.button !== 0) return;
      ev.preventDefault();
      ev.stopPropagation();
      let last = ev.clientY;
      document.body.style.cursor = 'ns-resize';
      const move = e => {
        const dy = last - e.clientY;
        last = e.clientY;
        onDelta(dy, e.shiftKey);
      };
      const up = () => {
        document.body.style.cursor = '';
        window.removeEventListener('mousemove', move);
        window.removeEventListener('mouseup', up);
        if (onDone) onDone();
      };
      window.addEventListener('mousemove', move);
      window.addEventListener('mouseup', up);
    });
  }

  /* ---------------- rotary knob ---------------- */
  GB.Knob = function (o) {
    const min = o.min == null ? 0 : o.min;
    const max = o.max == null ? 1 : o.max;
    const def = o.def == null ? o.value : o.def;
    let value = U.clamp(o.value == null ? min : o.value, min, max);

    const root = document.createElement('div');
    root.className = 'knob' + (o.wide ? ' wide' : '');
    const dial = document.createElement('div');
    dial.className = 'knob-dial' + (o.small ? ' small' : '');
    const ptr = document.createElement('i');
    dial.appendChild(ptr);
    root.appendChild(dial);
    if (o.label) {
      const l = document.createElement('div');
      l.className = 'knob-lbl';
      l.textContent = o.label;
      root.appendChild(l);
    }

    /* A frequency knob has to move in octaves, not in hertz, or the
       bottom two octaves live in the first two degrees of travel. */
    const logMode = !!o.log && min > 0;
    const toU = v => logMode ? Math.log(v / min) / Math.log(max / min) : (v - min) / (max - min);
    const toV = u => logMode ? min * Math.pow(max / min, u) : min + u * (max - min);

    function paint() {
      const u = toU(value);
      ptr.style.transform = 'rotate(' + (-135 + u * 270) + 'deg)';
      dial.title = (o.label ? o.label + ': ' : '') +
        (o.format ? o.format(value) : value.toFixed(2));
    }
    function set(v, fire) {
      const nv = U.clamp(v, min, max);
      if (nv === value && fire !== true) { paint(); return; }
      value = nv;
      paint();
      if (o.onChange) o.onChange(value);
    }

    const bump = (du) => set(toV(U.clamp(toU(value) + du, 0, 1)));
    drag(dial, (dy, fine) => bump(dy / (fine ? 600 : 130)), o.onDone);
    dial.addEventListener('dblclick', ev => {
      ev.preventDefault(); set(def); if (o.onDone) o.onDone();
    });
    dial.addEventListener('wheel', ev => {
      ev.preventDefault();
      bump(-Math.sign(ev.deltaY) / (ev.shiftKey ? 200 : 40));
      if (o.onDone) o.onDone();
    }, { passive: false });

    paint();
    return { el: root, set: v => { value = U.clamp(v, min, max); paint(); }, get: () => value };
  };

  /* ---------------- vertical fader ---------------- */
  GB.Fader = function (o) {
    const min = o.min == null ? 0 : o.min;
    const max = o.max == null ? 1 : o.max;
    const def = o.def == null ? o.value : o.def;
    let value = U.clamp(o.value == null ? min : o.value, min, max);

    const el = document.createElement('div');
    el.className = 'fader';
    const cap = document.createElement('div');
    cap.className = 'fader-cap';
    el.appendChild(cap);

    function paint() {
      const u = (value - min) / (max - min);
      cap.style.bottom = 'calc(' + (u * 100) + '% - ' + (u * 16) + 'px)';
      el.title = (o.format ? o.format(value) : value.toFixed(2));
    }
    function set(v) {
      const nv = U.clamp(v, min, max);
      if (nv === value) return;
      value = nv;
      paint();
      if (o.onChange) o.onChange(value);
    }
    drag(el, (dy, fine) => set(value + dy * (max - min) / (fine ? 400 : 110)));
    el.addEventListener('dblclick', ev => { ev.preventDefault(); set(def); });
    el.addEventListener('wheel', ev => {
      ev.preventDefault();
      set(value - Math.sign(ev.deltaY) * (max - min) / 40);
    }, { passive: false });

    paint();
    return { el, set: v => { value = U.clamp(v, min, max); paint(); }, get: () => value };
  };

  GB.dragY = drag;

})(window.GB = window.GB || {});
