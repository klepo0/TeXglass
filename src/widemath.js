/* TeXglass: wide display formulas that can be reached from the keyboard.
 *
 * A display formula wider than its column scrolls sideways (styles.css, .math-display),
 * with its scrollbar shown only on hover or focus. So that a keyboard reader can reach it
 * too, each formula that overflows gets tabindex="0" and an accessible name: Tab focuses
 * it, the bar shows, and the arrow keys scroll it. Formulas that fit get neither, so they
 * add no stops to the Tab order.
 *
 * Loads on its own, watching the whole page, in the web viewer (index.html), the VS Code
 * preview (vscode/extension.js) and the Overleaf panel (browser/src/overleaf.html).
 */
(function (global) {
  'use strict';

  const doc = global.document;
  if (!doc || global.TeXglassWideMath) return;
  const MARK = 'data-tg-wide'; // set on the formulas this file made focusable

  /** Whether `el` overflows its box sideways. Reads layout only. */
  function isWide(el) {
    return el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== 'visible';
  }

  /** Make `el` focusable when it is wide, and undo that when it fits again. Writes only. */
  function mark(el, wide) {
    if (wide && !el.hasAttribute(MARK)) {
      if (el.hasAttribute('tabindex')) return; // someone else's
      el.setAttribute(MARK, '');
      el.tabIndex = 0;
      el.setAttribute('role', 'group');
      if (!el.hasAttribute('aria-label')) el.setAttribute('aria-label', 'Wide formula, scroll sideways with the arrow keys');
    } else if (!wide && el.hasAttribute(MARK)) {
      el.removeAttribute(MARK);
      el.removeAttribute('tabindex');
      el.removeAttribute('role');
      el.removeAttribute('aria-label');
    }
  }

  // Only formulas on or near the screen are measured. Long papers let the browser skip the
  // layout of blocks that are off screen (content-visibility in styles.css); measuring a
  // formula in one of those makes the browser lay it out there and then, which on a paper
  // with a thousand formulas took seconds after every render. A formula is checked when it
  // comes within a couple of screens of the view, which is before Tab or scrolling can reach it.
  const sizes = global.ResizeObserver ? new ResizeObserver(() => soon()) : null;
  const near = new Set(); // formulas within reach of the screen
  const seen = new WeakSet(); // formulas handed to `close`
  const close = global.IntersectionObserver ? new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (e.isIntersecting) { near.add(e.target); if (sizes) sizes.observe(e.target); }
      else if (near.delete(e.target) && sizes) sizes.unobserve(e.target);
    }
    soon();
  }, { rootMargin: '200% 0px', scrollMargin: '200% 0px' }) : null; // scrollMargin: the paper scrolls inside a pane

  // All the measuring comes first and all the marking after it, so the page is laid out
  // once per pass rather than once per formula.
  function refresh(root) {
    for (const el of near) if (!el.isConnected) { near.delete(el); if (close) close.unobserve(el); if (sizes) sizes.unobserve(el); }
    const all = [...(root || doc).querySelectorAll('.math-display')];
    for (const el of all) if (close && !seen.has(el)) { seen.add(el); close.observe(el); }
    const list = close ? all.filter((el) => near.has(el)) : all;
    const wide = list.map(isWide);
    list.forEach((el, i) => mark(el, wide[i]));
  }

  let frame = 0;
  function soon() {
    if (!frame) frame = global.requestAnimationFrame(() => { frame = 0; refresh(); });
  }

  function start() {
    new MutationObserver((records) => {
      for (const r of records) {
        for (const n of r.addedNodes) {
          if (n.nodeType === 1 && (n.matches('.math-display') || n.querySelector('.math-display') || n.closest('.math-display'))) { soon(); return; }
        }
      }
    }).observe(doc.body, { childList: true, subtree: true });
    global.addEventListener('resize', soon);
    soon();
  }

  global.TeXglassWideMath = { refresh };
  if (doc.body) start(); else doc.addEventListener('DOMContentLoaded', start);
})(typeof window !== 'undefined' ? window : globalThis);
