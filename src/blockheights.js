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
  const SETTLE_MAX = 8; // blocks with diagrams laid out at a time: each one draws its diagrams
  const BUDGET = 8; // ms of measuring per slice, where there is no requestIdleCallback

  let preview = null;
  const done = new WeakMap(); // block → the column (width, font) its stand-in height was measured in
  const DIAGRAMS = '[data-cd], [data-tikz]';
  const queue = new Set();
  let width = ''; // the column's width and font, which the heights depend on
  let down = 0; // mouse buttons held
  let frozen = false; // the document's length held still while its scrollbar is dragged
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
    // The whole idle period when the browser has one, else (no requestIdleCallback, or it
    // timed out on a busy page, with no time left) a few milliseconds: at least one batch
    // either way, so the queue always moves.
    const idleTime = deadline && deadline.timeRemaining && !deadline.didTimeout;
    const end = idleTime ? () => deadline.timeRemaining() < 2 : () => global.performance.now() - t0 > BUDGET;
    const sc = scroller();
    const canSettle = !settleFrame; // blocks with diagrams already waiting get their two frames first
    let first = true;
    while (queue.size && (first || !end())) {
      first = false;
      // Blocks with diagrams count against the same batch, and at most a batch of them
      // waits laid out at a time: a long run of them is spread over idle moments too.
      const els = [];
      let started = 0;
      for (const el of queue) {
        if (!el.isConnected || el.parentNode !== preview || done.get(el) === width || lazy(el) || settling.has(el)) { queue.delete(el); continue; }
        if (el.querySelector(DIAGRAMS)) {
          if (!canSettle || settling.size >= Math.min(batch, SETTLE_MAX)) continue; // its turn comes once those are measured
          queue.delete(el);
          // Diagrams fit themselves to their box a frame after they are laid out
          // (src/diagrams.js): their blocks stay laid out until then, and are measured after.
          settle(el, sc);
          started++;
        } else {
          queue.delete(el);
          els.push(el);
        }
        if (els.length + started >= batch) break;
      }
      if (!els.length) break; // only diagrams left, waiting their turn (settle comes back)
      // all the writes, one layout for the reads, then the writes again
      const top = anchoring ? 0 : sc.getBoundingClientRect().top;
      const before = anchoring ? null : els.map((el) => el.getBoundingClientRect());
      const t1 = global.performance.now();
      els.forEach((el) => el.classList.add(MEASURING));
      const hs = els.map((el) => el.getBoundingClientRect().height);
      els.forEach((el, i) => { keep(el, hs[i]); el.classList.remove(MEASURING); });
      if (!anchoring) compensate(sc, top, els, before, hs);
      const dt = global.performance.now() - t1;
      batch = dt < 2 ? Math.min(64, batch * 2) : dt > 6 ? Math.max(1, batch >> 1) : batch;
    }
    // blocks with diagrams being laid out call back once measured
    if (queue.size && !settling.size) later();
  }

  /**
   * Without scroll anchoring (Safari), a block above the screen that changed height would
   * move the text being read: scroll by as much.
   */
  function compensate(sc, top, els, before, hs) {
    let shift = 0;
    els.forEach((el, i) => { if (before[i].bottom <= top + 1) shift += hs[i] - before[i].height; });
    if (shift) sc.scrollTop += shift;
  }

  const settling = new Set(); // blocks with diagrams, laid out until their diagrams have fitted
  let settleFrame = 0;
  /** Lay out a block with diagrams now and measure it two frames later. */
  function settle(el, sc) {
    const top = anchoring ? 0 : sc.getBoundingClientRect().top;
    const before = anchoring ? null : el.getBoundingClientRect();
    el.classList.add(MEASURING);
    settling.add(el);
    el._tgBefore = { top, before };
    if (settleFrame) return;
    // the diagrams' ResizeObserver runs in the first frame, after its animation frames
    settleFrame = global.requestAnimationFrame(() => {
      settleFrame = global.requestAnimationFrame(() => {
        settleFrame = 0;
        const els = [...settling].filter((e) => e.isConnected);
        const hs = els.map((e) => e.getBoundingClientRect().height);
        els.forEach((e, i) => { keep(e, hs[i]); e.classList.remove(MEASURING); });
        if (!anchoring) {
          els.forEach((e, i) => { const b = e._tgBefore; if (b) compensate(sc, b.top, [e], [b.before], [hs[i]]); });
        }
        for (const e of settling) { settling.delete(e); delete e._tgBefore; }
        if (queue.size) later();
      });
    });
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

  /** Was the press `e` on the document's vertical scrollbar (or where an overlay one shows)? */
  function onScrollbar(e, sc) {
    const page = sc === doc.scrollingElement || sc === doc.documentElement;
    // a classic bar starts where the page's width ends; an overlay one is over its last pixels
    if (page) return e.clientX >= Math.min(doc.documentElement.clientWidth, global.innerWidth - 16);
    if (e.target !== sc) return false;
    const r = sc.getBoundingClientRect();
    const bar = Math.max(16, sc.offsetWidth - sc.clientWidth - sc.clientLeft * 2);
    return e.clientX >= r.right - bar;
  }

  /**
   * While the scrollbar is dragged, hold the document at its length: a block drawn for the
   * first time before it was measured would otherwise change it under the thumb. What grows
   * past the end is clipped until the release (styles.css, #preview.tg-frozen).
   */
  function freeze(e) {
    if (!preview || frozen || !queue.size && !settling.size) return;
    const sc = scroller();
    if (!onScrollbar(e, sc)) return;
    preview.style.setProperty('--tg-frozen-h', preview.getBoundingClientRect().height + 'px');
    preview.classList.add('tg-frozen');
    frozen = true;
  }
  function thaw() {
    if (!frozen) return;
    frozen = false;
    preview.classList.remove('tg-frozen');
    preview.style.removeProperty('--tg-frozen-h');
  }

  // A held button may be a scrollbar being dragged: nothing is measured meanwhile. In case
  // a browser does not send the release after a scrollbar drag, a move with no button
  // held counts as one too. (Not scrollend: that comes whenever a held thumb stops moving.)
  global.addEventListener('pointerdown', (e) => { down++; freeze(e); }, true);
  const up = () => { if (!down) return; down = 0; thaw(); if (queue.size) later(); };
  global.addEventListener('pointerup', up, true);
  global.addEventListener('pointercancel', up, true);
  global.addEventListener('mousemove', (e) => { if (!e.buttons) up(); }, true);
  global.addEventListener('blur', up);

  global.TeXglassBlockHeights = {
    /** Measure every block again (testing, or after a change this file cannot see). */
    refresh() { if (!preview) return; for (const el of preview.children) if (isBlock(el)) { done.delete(el); queue.add(el); } later(); },
    /** Blocks waiting to be measured, or being measured (blocks with diagrams). */
    pending: () => queue.size + settling.size,
  };
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', start); else start();
})(typeof window !== 'undefined' ? window : globalThis);
