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

  /** Does `el` overflow its column? (A read: it lays the page out if needed.) */
  const isWide = (el) => el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== 'visible';

  /** Make `el` focusable when it overflows (`wide`), and undo that when it fits again. */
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

  /** Check `els`: all the reads first, then the writes, so the page is laid out once. */
  function check(els) {
    const wide = els.map(isWide);
    els.forEach((el, i) => mark(el, wide[i]));
  }

  // Each formula's own box is watched, so a narrower or wider column (the window, a side
  // panel, the text-width grips, zoom) re-checks it even when nothing else on the page
  // changes. Only the formulas whose box changed are checked: formulas far off screen
  // (content-visibility: auto, styles.css) are not laid out and are left alone, as
  // measuring one would lay out its whole section.
  const changed = new Set();
  const sizes = global.ResizeObserver ? new ResizeObserver((entries) => {
    for (const en of entries) changed.add(en.target);
    later();
  }) : null;
  const watched = new Set();

  /** Check every formula under `root` (the whole page by default), watching new ones. */
  function refresh(root) {
    const els = [];
    for (const el of watched) if (!el.isConnected) { sizes.unobserve(el); watched.delete(el); }
    (root || doc).querySelectorAll('.math-display').forEach((el) => {
      if (sizes && !watched.has(el)) { watched.add(el); sizes.observe(el); } // the observer checks it
      else els.push(el);
    });
    check(els);
  }

  // While a divider or text-width grip is dragged the formulas change size every frame;
  // what can be reached with Tab only matters once the drag ends.
  const dragging = () => !!doc.body && /\b(side|text|tg-margin)-resizing\b/.test(doc.body.className);
  let frame = 0;
  let all = false;
  function flush() {
    frame = 0;
    if (dragging()) { frame = global.setTimeout(flush, 150); return; }
    if (all) { all = false; changed.clear(); refresh(); return; }
    // a formula in a section far off screen is not laid out: it is checked when its
    // section is drawn and its box gets its real size
    const els = [...changed].filter((el) => el.isConnected && !(el.checkVisibility && !el.checkVisibility({ contentVisibilityAuto: true })));
    changed.clear();
    check(els);
  }
  function later() {
    if (!frame) frame = global.requestAnimationFrame(flush);
  }
  function soon() {
    all = true;
    later();
  }

  function start() {
    new MutationObserver((records) => {
      for (const r of records) {
        for (const n of r.addedNodes) {
          if (n.nodeType === 1 && (n.matches('.math-display') || n.querySelector('.math-display') || n.closest('.math-display'))) { soon(); return; }
        }
      }
    }).observe(doc.body, { childList: true, subtree: true });
    // (a resized window resizes the formulas, and the observer above sees that)
    soon();
  }

  global.TeXglassWideMath = { refresh };
  if (doc.body) start(); else doc.addEventListener('DOMContentLoaded', start);
})(typeof window !== 'undefined' ? window : globalThis);
