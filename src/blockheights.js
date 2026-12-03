/* TeXglass: a scrollbar that stays under the pointer.
 *
 * The blocks of a long document skip layout while off screen (content-visibility: auto,
 * styles.css) and stand in at an estimated height until they are first drawn. Each one
 * drawn while scrolling then took its real height, so the page grew or shrank under a
 * dragged scrollbar and the thumb drifted away from the pointer.
 *
 * So each block is measured once, in idle moments soon after it is added, and keeps that
 * height as its stand-in size (contain-intrinsic-size). A block drawn on screen records
 * its height as it changes (a figure that loads, formulas drawn late on phones). When the
 * column's width changes (window, side panel, text-width grips, zoom), the blocks are
 * measured again once the change is over. Nothing is measured while a mouse button is
 * held, so a scrollbar being dragged never sees the page change under it.
 *
 * Loads on its own in the web viewer (index.html), the VS Code preview
 * (vscode/extension.js) and the Overleaf panel (browser/src/overleaf.html).
 */
(function (global) {
  'use strict';

  const doc = global.document;
  if (!doc || global.TeXglassBlockHeights || !global.ResizeObserver) return;
  const MEASURING = 'tg-measuring'; // styles.css: laid out as on screen, while measured
  const BUDGET = 8; // ms of measuring per slice, where there is no requestIdleCallback

  let preview = null;
  const done = new WeakMap(); // block → the column (width, font) its stand-in height was measured in
  const twice = new WeakMap(); // block with diagrams → the column it was measured again in
  const DIAGRAMS = '[data-cd], [data-tikz]';
  const queue = new Set();
  let width = ''; // the column's width and font, which the heights depend on
  let down = 0; // mouse buttons held
  const anchoring = !!(global.CSS && CSS.supports && CSS.supports('overflow-anchor', 'auto'));

  const isBlock = (el) => el.nodeType === 1 && el.parentNode === preview && el.classList.contains('src-block');
  /**
   * Is `el` laid out now (on screen or near it), not skipped? Asked of its first child:
   * checkVisibility only looks at the ancestors. (A hidden child says no, and the block
   * is then measured instead, which is right either way.)
   */
  function drawn(el) {
    const c = el.firstElementChild;
    return !c || !c.checkVisibility || c.checkVisibility({ contentVisibilityAuto: true });
  }
  // Formulas put away on phones (app.js stripMath) are not their real height; such a
  // block is measured when it is drawn on screen instead.
  const lazy = (el) => !!el.querySelector('.tg-lazy');
  const busy = () => down > 0 || (!!doc.body && /\b(side|text|tg-margin)-resizing\b/.test(doc.body.className));

  /** The element that scrolls the document. */
  function scroller() {
    for (let e = preview && preview.parentElement; e && e !== doc.body; e = e.parentElement) {
      if (/auto|scroll/.test(getComputedStyle(e).overflowY)) return e;
    }
    return doc.scrollingElement || doc.documentElement;
  }

  /** The column's width and font: when one changes, so do the heights. */
  function column() {
    const cs = getComputedStyle(preview);
    return [preview.clientWidth, cs.fontSize, cs.lineHeight, cs.fontFamily].join('|');
  }

  /**
   * Keep `h` as the height `el` stands in at while skipped. Not `auto <h>`: a size the
   * browser remembered would win over a height measured again for a new width.
   */
  function keep(el, h) {
    el.style.containIntrinsicSize = `${Math.max(0, Math.round(h * 100) / 100)}px`;
    done.set(el, width);
  }

  const sizes = new ResizeObserver((entries) => {
    const w = preview && preview.clientWidth ? column() : width;
    if (w !== width) {
      width = w;
      // the column changed width: every height is stale; the drawn ones record theirs below
      for (const el of preview.children) if (isBlock(el)) queue.add(el);
    }
    for (const en of entries) {
      const el = en.target;
      if (!el.isConnected || el.parentNode !== preview) continue;
      if (drawn(el)) {
        const box = en.borderBoxSize && en.borderBoxSize[0];
        if (!lazy(el)) { keep(el, box ? box.blockSize : el.getBoundingClientRect().height); queue.delete(el); }
      } else if (done.get(el) !== width) queue.add(el);
    }
    if (queue.size) later();
  });

  let idle = 0;
  const ric = global.requestIdleCallback ? (f) => global.requestIdleCallback(f, { timeout: 500 }) : (f) => global.setTimeout(() => f(null), 50);
  function later() {
    if (!idle) idle = ric(work);
  }

  let batch = 4; // blocks laid out together, grown while that stays quick
  /** Measure queued blocks for a few milliseconds, then come back. */
  function work(deadline) {
    idle = 0;
    if (!preview || !queue.size) return;
    if (busy()) { idle = global.setTimeout(() => { idle = 0; later(); }, 200); return; }
    const t0 = global.performance.now();
    // the whole idle period when the browser has one, else a few milliseconds
    const end = deadline && deadline.timeRemaining ? () => deadline.timeRemaining() < 2 : () => global.performance.now() - t0 > BUDGET;
    const sc = scroller();
    while (queue.size && !end()) {
      const els = [];
      for (const el of queue) {
        queue.delete(el);
        if (!el.isConnected || el.parentNode !== preview || done.get(el) === width || lazy(el)) continue;
        els.push(el);
        if (els.length >= batch) break;
      }
      if (!els.length) continue;
      // all the writes, one layout for the reads, then the writes again
      const top = anchoring ? 0 : sc.getBoundingClientRect().top;
      const before = anchoring ? null : els.map((el) => el.getBoundingClientRect());
      const t1 = global.performance.now();
      els.forEach((el) => el.classList.add(MEASURING));
      const hs = els.map((el) => el.getBoundingClientRect().height);
      els.forEach((el, i) => { keep(el, hs[i]); el.classList.remove(MEASURING); });
      // Diagrams fit themselves to their size once laid out (src/diagrams.js), a frame
      // later: measure their blocks once more after that.
      for (const el of els) {
        if (twice.get(el) === width || !el.querySelector(DIAGRAMS)) continue;
        twice.set(el, width);
        global.setTimeout(() => { if (done.get(el) === width) { done.delete(el); queue.add(el); later(); } }, 250);
      }
      // Without scroll anchoring (Safari), a block above the screen that changed height
      // would move the text being read: scroll by as much.
      if (!anchoring) {
        let shift = 0;
        els.forEach((el, i) => { if (before[i].bottom <= top + 1) shift += hs[i] - before[i].height; });
        if (shift) sc.scrollTop += shift;
      }
      const dt = global.performance.now() - t1;
      batch = dt < 2 ? Math.min(64, batch * 2) : dt > 6 ? Math.max(1, batch >> 1) : batch;
    }
    if (queue.size) later();
  }

  /** Watch the blocks of the document; new ones are measured in idle moments. */
  function watch(nodes) {
    for (const n of nodes) {
      if (!isBlock(n)) continue;
      sizes.observe(n); // its first report queues it, or records it if it is on screen
    }
  }

  function start() {
    preview = doc.getElementById('preview');
    if (!preview) return;
    width = column();
    sizes.observe(preview);
    watch(preview.children);
    new MutationObserver((records) => {
      for (const r of records) {
        watch(r.addedNodes);
        for (const n of r.removedNodes) if (n.nodeType === 1) { sizes.unobserve(n); queue.delete(n); }
      }
    }).observe(preview, { childList: true });
    // A web font that arrives late changes every height.
    if (doc.fonts && doc.fonts.addEventListener) {
      doc.fonts.addEventListener('loadingdone', () => {
        for (const el of preview.children) if (isBlock(el)) { done.delete(el); queue.add(el); }
        later();
      });
    }
  }

  // A held button is likely a scrollbar being dragged. In case a browser does not send
  // the release after a scrollbar drag, a move with no button held counts as one too.
  // (Not scrollend: that comes whenever a held thumb stops moving.)
  global.addEventListener('pointerdown', () => { down++; }, true);
  const up = () => { if (!down) return; down = 0; if (queue.size) later(); };
  global.addEventListener('pointerup', up, true);
  global.addEventListener('pointercancel', up, true);
  global.addEventListener('mousemove', (e) => { if (!e.buttons) up(); }, true);
  global.addEventListener('blur', up);

  global.TeXglassBlockHeights = {
    /** Measure every block again (testing, or after a change this file cannot see). */
    refresh() { if (!preview) return; for (const el of preview.children) if (isBlock(el)) { done.delete(el); queue.add(el); } later(); },
    /** Blocks waiting to be measured. */
    pending: () => queue.size,
  };
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', start); else start();
})(typeof window !== 'undefined' ? window : globalThis);
