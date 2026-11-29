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

  function refresh(root) {
    (root || doc).querySelectorAll('.math-display').forEach(mark);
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
    // The column narrows or widens: the window, a side panel, the text width, zoom.
    if (global.ResizeObserver) new ResizeObserver(soon).observe(doc.body);
    global.addEventListener('resize', soon);
    soon();
  }

  global.TeXglassWideMath = { refresh };
  if (doc.body) start(); else doc.addEventListener('DOMContentLoaded', start);
})(typeof window !== 'undefined' ? window : globalThis);
