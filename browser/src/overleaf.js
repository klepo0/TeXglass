/*
 * TeXglass for Overleaf: the preview panel on Overleaf project pages.
 *
 * Adds a panel on the right of the page holding the extension's
 * overleaf.html, which renders the file open in Overleaf's editor as you
 * type. The editor's text comes from overleaf-page.js, which runs in the
 * page itself; this script only makes the panel, opens and closes it, and
 * lets the reader resize it.
 *
 * Open or close it with the "TeXglass" tab on the right edge of the page,
 * the toolbar button, or Alt+Shift+K. The page is narrowed to make room, so
 * Overleaf's editor and PDF stay visible beside it.
 *
 * "Full page" (a button in the panel) lays the panel over Overleaf's editor
 * and PDF instead, leaving Overleaf's own toolbar and left sidebar (its rail
 * of icons and the file tree) uncovered, so the file tree can still be
 * opened, closed and used to switch files. The editor stays alive under the
 * panel, so the preview keeps reading it.
 */
(function () {
  'use strict';
  const api = globalThis.browser || globalThis.chrome;
  if (document.documentElement.dataset.texglassOverleaf || !/^\/project\/[0-9a-f]{8,}\/?$/i.test(location.pathname)) return;
  document.documentElement.dataset.texglassOverleaf = '1';

  const TAG = 'texglass-overleaf';
  const FRAME_ID = 'texglass-overleaf-frame';
  const MIN = 260;
  const store = (api.storage && api.storage.local) || null;

  let panel = null;
  let frame = null;
  let tab = null;
  let width = Math.round(Math.min(560, window.innerWidth * 0.4));
  let open = false;
  let full = false; // the panel covers Overleaf's editor and PDF
  let watched = null; // the element whose box the full-page panel takes (ResizeObserver)
  let observer = null;

  const clampWidth = (w) => Math.round(Math.max(MIN, Math.min(window.innerWidth - 320, w)));

  function setWidth(w) {
    width = clampWidth(w);
    document.documentElement.style.setProperty('--texglass-ol-w', width + 'px');
  }

  function build() {
    panel = document.createElement('div');
    panel.id = 'texglass-overleaf-panel';
    panel.setAttribute('role', 'complementary');
    panel.setAttribute('aria-label', 'TeXglass preview');

    const grip = document.createElement('div');
    grip.className = 'texglass-ol-grip';
    grip.title = 'Drag to resize the TeXglass preview';
    grip.addEventListener('pointerdown', startResize);
    grip.addEventListener('dblclick', () => { setWidth(window.innerWidth * 0.4); remember(); relayout(); });

    frame = document.createElement('iframe');
    frame.id = FRAME_ID;
    frame.title = 'TeXglass preview';
    frame.allow = 'clipboard-write'; // click a formula to copy its LaTeX
    frame.src = api.runtime.getURL('overleaf.html');
    frame.dataset.open = '0';
    frame.addEventListener('load', tellPanel);

    panel.append(grip, frame);
    // Beside <body>, not in it: the page is narrowed by narrowing <body> (see overleaf.css).
    document.documentElement.appendChild(panel);
  }

  function makeTab() {
    tab = document.createElement('button');
    tab.type = 'button';
    tab.id = 'texglass-overleaf-tab';
    tab.textContent = 'TeXglass';
    tab.title = 'Show a live TeXglass preview of the open file (Alt+Shift+K)';
    tab.addEventListener('click', () => setOpen(true));
    document.documentElement.appendChild(tab);
  }

  /** Overleaf lays out its panes when the window resizes; tell it the room it has changed. */
  function relayout() {
    window.dispatchEvent(new Event('resize'));
  }

  function remember() {
    try {
      if (store) store.set({ overleafOpen: open, overleafWidth: width, overleafFull: full });
    } catch (e) { /* the extension was updated since this page loaded */ }
  }

  function setOpen(on) {
    open = !!on;
    if (open && !panel) build();
    if (panel) panel.hidden = !open;
    if (frame) frame.dataset.open = open ? '1' : '0';
    if (tab) tab.hidden = open;
    document.documentElement.classList.toggle('texglass-ol-open', open);
    applyFull();
    remember();
    relayout();
  }

  // --- full page ---------------------------------------------------------------------
  //
  // The panel takes the box of Overleaf's editor and PDF. In Overleaf's current
  // editor that is #ide-redesign-editor-and-pdf-panel, right of the rail and
  // whatever the rail has open (file tree, search, ...), below the toolbar. In
  // an editor without it, the panel starts right of the file tree's column.

  /** The element the full-page panel covers, or what lies left of it, and its edges. */
  function fullArea() {
    const main = document.getElementById('ide-redesign-editor-and-pdf-panel') ||
      document.querySelector('[data-panel-id="ide-redesign-editor-and-pdf-panel"]');
    if (main) {
      const r = main.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) return { el: main, left: r.left, top: r.top };
    }
    // Older layouts: the widest box around the file tree that is still a side column.
    const tree = document.querySelector('.file-tree [role="tree"], [role="tree"], .file-tree');
    let col = null;
    for (let el = tree; el && el !== document.body; el = el.parentElement) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.width > window.innerWidth * 0.5 || r.left > 4) break;
      col = el;
    }
    if (col) {
      const r = col.getBoundingClientRect();
      return { el: col, left: r.right, top: r.top };
    }
    return { el: null, left: 0, top: 0 };
  }

  let retry = 0;
  function placeFull() {
    if (!open || !full) return;
    const a = fullArea();
    // Overleaf may not have drawn its editor yet: look again shortly.
    clearTimeout(retry);
    if (!a.el) retry = setTimeout(placeFull, 1000);
    const root = document.documentElement.style;
    root.setProperty('--texglass-ol-left', Math.max(0, Math.round(a.left)) + 'px');
    root.setProperty('--texglass-ol-top', Math.max(0, Math.round(a.top)) + 'px');
    if (a.el !== watched) {
      if (observer) observer.disconnect();
      watched = a.el;
      if (watched && observer) observer.observe(watched);
    }
  }

  /** Lay the panel over the editor and PDF (or beside them) as `full` says, and tell the panel. */
  function applyFull() {
    const on = open && full;
    document.documentElement.classList.toggle('texglass-ol-full', on);
    if (on) {
      if (!observer && typeof ResizeObserver === 'function') observer = new ResizeObserver(placeFull);
      placeFull();
      // Overleaf lays out again once the page is its full width: measure once that is done.
      requestAnimationFrame(() => requestAnimationFrame(placeFull));
      setTimeout(placeFull, 400);
    } else if (observer) {
      observer.disconnect();
      watched = null;
    }
    tellPanel();
  }

  function setFull(on) {
    full = !!on;
    if (full && !open) { setOpen(true); return; }
    applyFull();
    remember();
    relayout();
  }

  function tellPanel() {
    if (!frame || !frame.contentWindow) return;
    try {
      frame.contentWindow.postMessage({ texglass: TAG, type: 'layout', full }, new URL(api.runtime.getURL('')).origin);
    } catch (e) { /* the extension was updated since this page loaded */ }
  }

  function startResize(e) {
    e.preventDefault();
    const grip = e.currentTarget;
    grip.setPointerCapture(e.pointerId);
    document.documentElement.classList.add('texglass-ol-resizing');
    const move = (ev) => setWidth(window.innerWidth - ev.clientX);
    const up = () => {
      grip.removeEventListener('pointermove', move);
      grip.removeEventListener('pointerup', up);
      grip.removeEventListener('pointercancel', up);
      document.documentElement.classList.remove('texglass-ol-resizing');
      remember();
      relayout();
    };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', up);
    grip.addEventListener('pointercancel', up);
  }

  // The preview's close button.
  window.addEventListener('message', (e) => {
    const d = e.data;
    if (!frame || e.source !== frame.contentWindow || !d || d.texglass !== TAG) return;
    if (d.type === 'close') setOpen(false);
    else if (d.type === 'full') setFull(d.on);
  });

  // The toolbar button and its keyboard shortcut.
  try {
    api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
      if (msg && msg.type === 'texglass-overleaf-toggle') {
        setOpen(!open);
        sendResponse({ open });
      }
      return false;
    });
  } catch (e) { /* no runtime: nothing to listen to */ }

  window.addEventListener('resize', () => {
    if (open && clampWidth(width) !== width) setWidth(width);
    placeFull();
  });
  // Opening or closing the file tree (or a dialog's layout change) may move the editor without a resize.
  document.addEventListener('click', () => { if (open && full) setTimeout(placeFull, 50); }, true);

  function start() {
    makeTab();
    const begin = (saved) => {
      saved = saved || {};
      setWidth(saved.overleafWidth || width);
      full = !!saved.overleafFull;
      if (saved.overleafOpen) setOpen(true);
      else tab.hidden = false;
    };
    try {
      if (store) {
        store.get({ overleafOpen: false, overleafWidth: 0, overleafFull: false }).then(begin, () => begin(null));
      } else begin(null);
    } catch (e) {
      begin(null);
    }
  }

  if (document.body) start();
  else document.addEventListener('DOMContentLoaded', start);
})();
