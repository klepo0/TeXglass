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

  /** Make `el` focusable when it overflows, and undo that when it fits again. */
  function mark(el) {
    const wide = el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== 'visible';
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

  // Each formula's own box is watched, so a narrower or wider column (the window, a side
  // panel, the text-width grips, zoom) re-checks it even when nothing else on the page changes.
  const sizes = global.ResizeObserver ? new ResizeObserver(() => soon()) : null;
  const watched = new Set();

  function refresh(root) {
    for (const el of watched) if (!el.isConnected) { sizes.unobserve(el); watched.delete(el); }
    (root || doc).querySelectorAll('.math-display').forEach((el) => {
      if (sizes && !watched.has(el)) { watched.add(el); sizes.observe(el); }
      mark(el);
    });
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
