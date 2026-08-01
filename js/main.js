/* ============================================================
   main.js — boot, global keyboard routing, shortcuts
   ============================================================ */
(function (GB) {
  'use strict';

  const $ = id => document.getElementById(id);

  function isTyping(e) {
    const t = e.target;
    return t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
  }

  function boot(restore) {
    GB.audio.init();
    if (restore) {
      try { GB.loadLocal(); } catch (e) { GB.initRuntime(); }
    } else {
      GB.initRuntime();
    }
    $('splash').classList.add('hidden');
    GB.ui.init();
    bindKeys();
    GB.toast(restore
      ? 'Restored your last session'
      : 'Space plays the demo beat · arm a channel (●) and Shift+Space to record');
  }

  function bindKeys() {
    const T = GB.transport;

    window.addEventListener('keydown', e => {
      if (isTyping(e)) return;
      const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;

      // Transport shortcuts take a modifier so every letter key stays
      // free for playing the instrument.
      if (e.code === 'Space') {
        e.preventDefault();
        if (e.repeat) return;
        if (e.shiftKey) T.record(); else T.toggle();
        GB.ui.syncTransport();
        return;
      }
      if (e.key === 'Enter') { e.preventDefault(); T.stop(true); GB.ui.syncTransport(); return; }
      if (e.key === 'F8') { e.preventDefault(); GB.ui.setTab('inst'); return; }
      if (e.key === 'F7') { e.preventDefault(); GB.ui.setTab('roll'); return; }
      if (e.key === 'F9') { e.preventDefault(); GB.ui.setTab('mixer'); return; }
      if (e.key === 'F10') { e.preventDefault(); GB.ui.setTab('fx'); return; }
      if (e.key === 'F6') { e.preventDefault(); GB.ui.setTab('rack'); return; }
      if (e.key === 'F5') { e.preventDefault(); GB.ui.setTab('playlist'); return; }
      if (e.shiftKey && k === 'l') {
        GB.project.loop.on = !GB.project.loop.on;
        GB.ui.syncTransport(); GB.ui.renderRack(); GB.dirty();
        return;
      }
      if (e.shiftKey && k === 'k') {
        GB.project.metronome = !GB.project.metronome;
        GB.ui.syncTransport(); GB.dirty();
        return;
      }
      if (e.ctrlKey && k === 's') { e.preventDefault(); GB.saveLocal(); GB.toast('Saved'); return; }
      if (e.key === 'Tab') {
        e.preventDefault();
        const P = GB.project;
        const i = P.tracks.findIndex(t => t.id === GB.selectedTrackId);
        const n = P.tracks[(i + (e.shiftKey ? -1 : 1) + P.tracks.length) % P.tracks.length];
        GB.ui.selectTrack(n.id);
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      if (e.repeat) return;
      const s = GB.ui.surface;
      if (s && s.keyDown && s.keyDown(k, e)) e.preventDefault();
    });

    window.addEventListener('keyup', e => {
      if (isTyping(e)) return;
      const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      const s = GB.ui.surface;
      if (s && s.keyUp) s.keyUp(k, e);
    });

    window.addEventListener('blur', () => GB.releaseAll());
  }

  window.addEventListener('DOMContentLoaded', () => {
    const start = $('splash-start');
    if (GB.hasLocal()) {
      start.textContent = 'CONTINUE SESSION';
      const fresh = document.createElement('button');
      fresh.id = 'splash-fresh';
      fresh.textContent = 'START A NEW SONG';
      start.parentNode.insertBefore(fresh, start.nextSibling);
      fresh.addEventListener('click', () => boot(false));
      start.addEventListener('click', () => boot(true));
    } else {
      start.addEventListener('click', () => boot(false));
    }
  });

})(window.GB = window.GB || {});
