/* Zooming the document (not the toolbar) in the web viewer and the VS Code preview.
 *
 * The zoom is a factor in the CSS variable --zoom, which styles.css multiplies
 * into the document's font size and text width. Everything in the document is
 * sized in em (headings, KaTeX formulas, TikZ pictures), so it all grows
 * together; diagrams are laid out again for the new size. Printing ignores it.
 *
 *   const zoom = TeXglassZoom.create({ pane, onChange(level) {...} });
 *   zoom.set(1.25); zoom.step(1); zoom.step(-1); zoom.reset();
 */
(function (root) {
  'use strict';

  const LEVELS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];
  const MIN = LEVELS[0];
  const MAX = LEVELS[LEVELS.length - 1];

  const clamp = (z) => Math.min(MAX, Math.max(MIN, Math.round(z * 100) / 100));

  /** The next level up (dir 1) or down (dir -1) from z. */
  function next(z, dir) {
    if (dir > 0) return LEVELS.find((l) => l > z + 0.001) || MAX;
    for (let k = LEVELS.length - 1; k >= 0; k--) if (LEVELS[k] < z - 0.001) return LEVELS[k];
    return MIN;
  }

  /** Parse a stored level, or 1 if it is not one. */
  function parse(v) {
    const z = parseFloat(v);
    return isFinite(z) && z > 0 ? clamp(z) : 1;
  }

  const label = (z) => `${Math.round(z * 100)}%`;

  function create(opts) {
    const pane = opts.pane; // the element that scrolls the document
    const style = (opts.root || document.documentElement).style;
    let level = 1;
    let redraw = 0;
    const win = pane?.ownerDocument.defaultView;
    let settle = null;
    function cancelPinchSettle() {
      if (settle !== null) win.cancelAnimationFrame(settle);
      settle = null;
    }

    // The block at the top of the pane, and how far into it the pane is
    // scrolled (as a fraction), so the same text is at the top after zooming.
    function anchor(y) {
      const top = y ?? pane.getBoundingClientRect().top;
      const doc = opts.document || pane.querySelector('.document') || pane;
      // The blocks are in order down the page: find the first one whose
      // bottom is below the top of the pane by halving (documents have tens of
      // thousands of blocks).
      const kids = doc.children;
      let lo = 0;
      let hi = kids.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (kids[mid].getBoundingClientRect().bottom > top) hi = mid;
        else lo = mid + 1;
      }
      for (let k = lo; k < kids.length; k++) {
        const r = kids[k].getBoundingClientRect();
        if (r.height > 0) return { el: kids[k], at: (top - r.top) / r.height };
      }
      return null;
    }

    function apply(z, keep, point) {
      cancelPinchSettle();
      const a = keep !== false && pane ? (point?.anchor || anchor(point?.y)) : null;
      const frac = pane && pane.scrollHeight > pane.clientHeight ? pane.scrollTop / (pane.scrollHeight - pane.clientHeight) : 0;
      level = z;
      if (z === 1) style.removeProperty('--zoom');
      else style.setProperty('--zoom', String(z));
      if (pane && keep !== false) {
        if (a && a.el.isConnected) {
          const place = () => {
            if (!a.el.isConnected) return;
            const r = a.el.getBoundingClientRect();
            const shift = r.top + a.at * r.height - (point?.y ?? pane.getBoundingClientRect().top);
            if (Math.abs(shift) >= 1) pane.scrollTop += shift;
          };
          place();
          if (point && win) {
            // Safari can still be using old heights for the off-screen blocks
            // above the zoom point. Recheck once that layout has caught up.
            let frames = 5;
            const align = () => {
              place();
              settle = --frames ? win.requestAnimationFrame(align) : null;
            };
            settle = win.requestAnimationFrame(align);
          }
        } else if (frac) {
          pane.scrollTop = frac * (pane.scrollHeight - pane.clientHeight);
        }
      }
      // Commutative diagrams and TikZ pictures are drawn in pixels: draw them
      // again once the new size has settled.
      clearTimeout(redraw);
      redraw = setTimeout(() => { if (root.TeXglassDiagrams) root.TeXglassDiagrams.refresh(); }, 60);
    }

    const api = {
      get level() { return level; },
      label: () => label(level),
      /** Set the zoom; quiet: do not report it (when restoring a saved level). */
      set(z, quiet, point) {
        z = clamp(z);
        if (z === level) return level;
        apply(z, !quiet, point);
        if (!quiet && opts.onChange) opts.onChange(level);
        return level;
      },
      anchor, cancelPinchSettle,
      step(dir) { return api.set(next(level, dir)); },
      reset() { return api.set(1); },
    };
    return api;
  }

  /**
   * Keep direct-touch zoom inside the viewer. A gesture may start on a
   * toolbar button or across two panes, outside the paper pinch handler.
   * Do not stop propagation: the paper and map still handle their own zoom.
   * The viewport meta remains permissive for browser/OS accessibility zoom.
   */
  function lockTouchViewport(doc) {
    const prevent = (e) => { if (e.cancelable) e.preventDefault(); };
    const multi = (e) => { if (e.touches.length > 1) prevent(e); };
    const options = { capture: true, passive: false };
    doc.addEventListener('touchstart', multi, options);
    doc.addEventListener('touchmove', multi, options);
    // WebKit can deliver a separate page-scale gesture, including in the Home Screen app.
    // Do not affect Safari's desktop trackpad gestures.
    const win = doc.defaultView;
    const gesture = (e) => {
      if (win.navigator.maxTouchPoints > 0 || win.matchMedia('(any-pointer: coarse)').matches) prevent(e);
    };
    doc.addEventListener('gesturestart', gesture, options);
    doc.addEventListener('gesturechange', gesture, options);
  }

  /** Two fingers zoom the paper, not the toolbar. Leave single-finger events native. */
  function pinch(pane, zoom, enabled) {
    const win = pane.ownerDocument.defaultView;
    const distance = (a, b) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    let gesture = null, frame = null, pending = null;
    // pan-x and pan-y still allow vertical reading and sideways equation scrolling.
    pane.classList.add('tg-paper-pinch');
    function apply() {
      frame = null;
      if (!pending) return;
      const { level, y, anchor } = pending;
      pending = null;
      zoom.set(level, false, { y, anchor });
    }
    const consume = (e) => { if (e.cancelable) e.preventDefault(); };
    const stop = () => {
      if (frame !== null) win.cancelAnimationFrame(frame);
      apply();
      gesture = null;
    };
    pane.addEventListener('touchstart', (e) => {
      const ts = Array.from(e.touches);
      if (gesture) {
        consume(e);
        if (ts.length !== 2) gesture.finished = true;
        return;
      }
      zoom.cancelPinchSettle();
      if (ts.length !== 2 || !enabled() ||
          ts.some((t) => t.touchType === 'stylus' || !pane.contains(t.target) ||
            t.target.closest?.('button, input, textarea, select, dialog, .tg-drawer-open'))) return;
      const d = distance(ts[0], ts[1]);
      if (!d) return;
      const y = (ts[0].clientY + ts[1].clientY) / 2;
      gesture = { level: zoom.level, d, anchor: zoom.anchor(y), ids: ts.map((t) => t.identifier), finished: false };
      consume(e);
    }, { passive: false });
    pane.addEventListener('touchmove', (e) => {
      if (!gesture) return;
      consume(e);
      if (gesture.finished || e.touches.length !== 2) return;
      const ts = Array.from(e.touches);
      if (!ts.every((t) => gesture.ids.includes(t.identifier))) return;
      const bounds = pane.getBoundingClientRect();
      const y = Math.min(bounds.bottom, Math.max(bounds.top, (ts[0].clientY + ts[1].clientY) / 2));
      pending = { level: gesture.level * distance(ts[0], ts[1]) / gesture.d, y, anchor: gesture.anchor };
      if (frame === null) frame = win.requestAnimationFrame(apply);
    }, { passive: false });
    pane.addEventListener('touchend', (e) => {
      if (!gesture) return;
      consume(e);
      if (e.touches.length < 2) gesture.finished = true;
      if (!e.touches.length) stop();
    }, { passive: false });
    pane.addEventListener('touchcancel', stop, { passive: true });
  }

  /** Ctrl/Cmd with + (or =), - and 0, as in browsers: 1, -1, 0, or null. */
  function keyStep(e) {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return null;
    if (e.key === '+' || e.key === '=' || e.code === 'NumpadAdd') return 1;
    if (e.key === '-' || e.key === '_' || e.code === 'NumpadSubtract') return -1;
    if (e.key === '0' || e.code === 'Numpad0') return 0;
    return null;
  }

  const api = { create, pinch, lockTouchViewport, next, parse, label, keyStep, LEVELS, MIN, MAX };
  root.TeXglassZoom = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
