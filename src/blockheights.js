/* Keep a long paper's native scrollbar steady while its thumb is held.
 *
 * Offscreen blocks skip layout and stand in at an estimated height (styles.css).
 * Remember heights as the browser naturally lays blocks out. Do not lay out the
 * whole paper just to calculate those estimates. While the scrollbar is held,
 * keep the paper's total height fixed. Releasing at the estimated end means
 * "go to the end", even if drawing the last blocks changes the real height.
 *
 * Shared by the web viewer, VS Code preview and Overleaf panel.
 */
(function (global) {
  'use strict';

  const doc = global.document;
  if (!doc || global.TeXglassBlockHeights || !global.ResizeObserver) return;

  const END_TOLERANCE = 2; // scrollTop can be fractional, scrollHeight cannot
  // Figures, fonts and diagrams near the end can finish well after release.
  const END_MAX_MS = 1500;
  let preview;
  let held = null;
  let stopEnd = null;

  const isBlock = (el) => el.nodeType === 1 && el.parentNode === preview && el.classList.contains('src-block');
  const gap = (sc) => sc.scrollHeight - sc.clientHeight - sc.scrollTop;

  function scroller() {
    for (let e = preview.parentElement; e && e !== doc.body; e = e.parentElement) {
      if (/auto|scroll/.test(global.getComputedStyle(e).overflowY)) return e;
    }
    return doc.scrollingElement || doc.documentElement;
  }

  const sizes = new global.ResizeObserver((entries) => {
    for (const en of entries) {
      const el = en.target;
      if (!isBlock(el)) continue;
      // Use the first child: checkVisibility considers skipped ancestors, not
      // the block's own content-visibility. Lazy math is not its final height.
      const child = el.firstElementChild;
      if (child?.checkVisibility && !child.checkVisibility({ contentVisibilityAuto: true, checkVisibilityCSS: true })) continue;
      if (el.querySelector('.tg-lazy')) continue;
      const h = en.borderBoxSize?.[0]?.blockSize ?? el.getBoundingClientRect().height;
      const size = `${Math.max(0, Math.round(h * 100) / 100)}px`;
      if (el.style.containIntrinsicSize !== size) el.style.containIntrinsicSize = size;
    }
  });

  function start() {
    preview = doc.getElementById('preview');
    if (!preview) return;
    const watch = (nodes) => { for (const n of nodes) if (isBlock(n)) sizes.observe(n); };
    watch(preview.children);
    new global.MutationObserver((records) => {
      for (const r of records) {
        for (const n of r.removedNodes) if (n.nodeType === 1) sizes.unobserve(n);
        watch(r.addedNodes);
      }
    }).observe(preview, { childList: true });
  }

  function onScrollbar(e, sc) {
    const root = sc === doc.scrollingElement || sc === doc.documentElement;
    if (!root && e.target !== sc) return false;
    const r = sc.getBoundingClientRect();
    const edge = root ? global.innerWidth : r.right - sc.clientLeft;
    const gutter = root ? global.innerWidth - doc.documentElement.clientWidth : sc.offsetWidth - sc.clientWidth - 2 * sc.clientLeft;
    // With an overlay scrollbar there may be no gutter; the event still has
    // to target the pane rather than a paper element.
    if (!gutter && root && e.target !== sc && e.target !== doc.body) return false;
    return e.clientX >= edge - (gutter || 16) && e.clientX <= edge;
  }

  function cancelEnd() {
    if (stopEnd) stopEnd();
  }

  // Keep the reader at the end while the last blocks settle. Follow every
  // height change of the paper (ResizeObserver runs after layout, before
  // paint, so nothing jumps) until the time cap, any new input, or a scroll
  // that leaves the end without the paper growing (an app jump, say).
  function stayAtEnd(sc) {
    cancelEnd();
    let pinned = sc.scrollTop;
    const pin = () => {
      if (gap(sc) > END_TOLERANCE) sc.scrollTop = sc.scrollHeight - sc.clientHeight;
      pinned = sc.scrollTop;
    };
    const onScroll = () => {
      if (gap(sc) <= END_TOLERANCE) pinned = sc.scrollTop;
      else if (sc.scrollTop < pinned - END_TOLERANCE) cancelEnd();
    };
    const grow = new global.ResizeObserver(pin);
    const target = sc === doc.scrollingElement || sc === doc.documentElement ? global : sc;
    const timer = global.setTimeout(cancelEnd, END_MAX_MS);
    stopEnd = () => {
      stopEnd = null;
      grow.disconnect();
      target.removeEventListener('scroll', onScroll);
      global.clearTimeout(timer);
    };
    grow.observe(preview);
    target.addEventListener('scroll', onScroll, { passive: true });
    pin();
  }

  function freeze(e) {
    cancelEnd();
    if (!preview || held || e.button !== 0 || (e.pointerType && e.pointerType !== 'mouse')) return;
    const sc = scroller();
    if (!onScrollbar(e, sc) || sc.scrollHeight <= sc.clientHeight) return;
    preview.style.setProperty('--tg-frozen-h', preview.getBoundingClientRect().height + 'px');
    preview.classList.add('tg-frozen');
    sc.classList.add('tg-scrollbar-held');
    held = { sc, start: sc.scrollTop };
  }

  function thaw(atRelease) {
    if (!held) return;
    const { sc, start } = held;
    // A click that didn't move the pane should not initiate a bottom seek.
    const end = atRelease && sc.scrollTop !== start && gap(sc) <= END_TOLERANCE;
    held = null;
    preview.classList.remove('tg-frozen');
    sc.classList.remove('tg-scrollbar-held');
    preview.style.removeProperty('--tg-frozen-h');
    // Near the end, newly visible text and figures can still change the height
    // in the next few frames. Stop at once if the reader starts another action.
    if (end) stayAtEnd(sc);
  }

  global.addEventListener('pointerdown', freeze, true);
  global.addEventListener('pointerup', () => thaw(true), true);
  global.addEventListener('pointercancel', () => thaw(false), true);
  // Some browsers consume the native scrollbar's pointerup. The next move
  // with no button held is also evidence that the drag has ended.
  global.addEventListener('mousemove', (e) => { if (!e.buttons) thaw(true); }, true);
  for (const event of ['wheel', 'touchstart', 'keydown']) {
    global.addEventListener(event, cancelEnd, { capture: true, passive: true });
  }
  global.addEventListener('blur', () => { cancelEnd(); thaw(false); });

  global.TeXglassBlockHeights = true;
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', start);
  else start();
})(typeof window !== 'undefined' ? window : globalThis);
