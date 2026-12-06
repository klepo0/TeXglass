/*
 * The scratch pad: a blank board beside the paper, docked left or right, for
 * working out the details of a theorem. Write on it with a stylus (Apple
 * Pencil, a Surface pen), a finger or the mouse, in one of four colours, and
 * rub out with the eraser. Pictures paste or drop onto it, and pinned results,
 * equations and paragraphs of the paper come onto it as cards with their maths
 * drawn, to write over and around.
 *
 * The board stays on this device (IndexedDB, one board per paper) and is never
 * synced. "Save image" draws it as a PNG: the share sheet on a phone or
 * tablet, a download elsewhere. "Save as a note" keeps a copy of it as a note
 * in the paper's margin (src/margin.js), which syncs with the reader's other
 * notes: strokes as SVG paths, cards as their HTML (no MathML), pictures shrunk
 * to JPEG, the whole at most NOTE_MAX characters. Saving again updates that
 * note while it is there.
 *
 * Palm rejection: once a pen has touched the board, fingers only scroll it and
 * move cards, and only the pen writes (the ⋯ menu can let fingers write again).
 *
 *   const pad = TeXglassScratch.attach({
 *     document, container,   // the panel goes into `container` (a flex row), docked left or right
 *     root,                  // the rendered paper, whose blocks can be added as cards
 *     paper(),               // { key, title } of the paper on screen, or null
 *     pins(),                // [{ key, kind, name, card() → { title, node } }]: the pinned items
 *     block(el),             // the paper block under el as { title, node }, or null
 *     prepare(node),         // optional: finish a copied block (draw lazily skipped maths)
 *     textHtml(text),        // optional: pasted text with $…$ maths as HTML
 *     onToggle(open), onLayout(), // optional: the panel opened or closed; it moved or resized the paper
 *     saveNote(board, id, paperKey), // optional: keep the board as a note on that paper (in place of note id, if still there): → { id } or { error }
 *   });
 *   pad.open(); pad.close(); pad.toggle(); pad.isOpen(); pad.addBlock(el);
 *
 * Pure parts for tests: pathOf(points), nearStroke(stroke, x, y, r), cleanHtml(html), bounds(board).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TeXglassScratch = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const W = 600; // the board's width in its own units; it is scaled to the panel
  const START_H = 1400, GROW = 800;
  const COLOURS = [['ink', 'Black'], ['blue', 'Blue'], ['red', 'Red'], ['green', 'Green']];
  const PEN_W = 2.4, ERASE_R = 12, MAX_UNDO = 30;
  const DB = 'texglass-scratch', STORE = 'boards';
  const NOTE_MAX = 200000; // characters of a board kept as a note (notes sync through a gist)
  const NOTE_LINK = 'texglass:scratch-note:'; // + board key: the note it was last saved as
  const KEYS = { side: 'texglass:scratch-side', width: 'texglass:scratch-width', pen: 'texglass:scratch-pen', finger: 'texglass:scratch-finger', colour: 'texglass:scratch-colour' };
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const r1 = (v) => Math.round(v * 10) / 10;

  /** An SVG path through the points [x0, y0, x1, y1, …], smoothed through the midpoints. */
  function pathOf(p) {
    if (!p || p.length < 2) return '';
    if (p.length < 4) return 'M' + p[0] + ' ' + p[1] + 'l0.01 0';
    let d = 'M' + p[0] + ' ' + p[1];
    if (p.length < 6) return d + 'L' + p[2] + ' ' + p[3];
    for (let i = 2; i < p.length - 2; i += 2) {
      const mx = r1((p[i] + p[i + 2]) / 2), my = r1((p[i + 1] + p[i + 3]) / 2);
      d += 'Q' + p[i] + ' ' + p[i + 1] + ' ' + mx + ' ' + my;
    }
    return d + 'L' + p[p.length - 2] + ' ' + p[p.length - 1];
  }

  /** Whether the point (x, y) is within r of the stroke's line. */
  function nearStroke(s, x, y, r) {
    const p = s.p, reach = r + (s.w || PEN_W) / 2;
    if (p.length === 2) return Math.hypot(p[0] - x, p[1] - y) <= reach;
    for (let i = 0; i + 3 < p.length; i += 2) {
      const ax = p[i], ay = p[i + 1], bx = p[i + 2], by = p[i + 3];
      const dx = bx - ax, dy = by - ay, len = dx * dx + dy * dy;
      const t = len ? clamp(((x - ax) * dx + (y - ay) * dy) / len, 0, 1) : 0;
      if (Math.hypot(ax + t * dx - x, ay + t * dy - y) <= reach) return true;
    }
    return false;
  }

  /** How far down the board anything goes (its strokes and items, given their heights). */
  function bounds(board, heights) {
    let bottom = 0;
    for (const s of board.s) for (let i = 1; i < s.p.length; i += 2) bottom = Math.max(bottom, s.p[i]);
    for (const it of board.i) bottom = Math.max(bottom, it.y + ((heights && heights.get(it.id)) || 60));
    return bottom;
  }

  const DROP_TAGS = /^(SCRIPT|STYLE|IFRAME|OBJECT|EMBED|BUTTON|INPUT|SELECT|TEXTAREA|FORM|DIALOG|LINK|META|TEMPLATE)$/;
  const DROP_CLASSES = '.tg-pin-btn, .uses-btn, .fold-toggle, .tg-prog, .prog-marker, .tg-stepmark, .tg-step-bar, .text-resizer, .tg-margin, .margin-col, .tg-hlbar, .copy-tex, .tg-sp-grab';
  /** A copied block made safe to keep on the board: no scripts, handlers, ids, buttons or links that go anywhere. */
  function cleanNode(node) {
    const walk = (el) => {
      for (const c of Array.from(el.children)) {
        if (DROP_TAGS.test(c.tagName) || (c.matches && c.matches(DROP_CLASSES))) { c.remove(); continue; }
        for (const a of Array.from(c.attributes)) {
          const n = a.name.toLowerCase();
          if (n.startsWith('on') || n === 'id' || n === 'contenteditable' || n === 'tabindex' || n === 'draggable' || n === 'for' ||
            ((n === 'href' || n === 'src' || n === 'xlink:href') && /^\s*javascript:/i.test(a.value))) c.removeAttribute(a.name);
        }
        if (c.tagName === 'A') c.removeAttribute('href');
        walk(c);
      }
    };
    walk(node);
    return node;
  }
  /** cleanHtml for a string (tests, and HTML read back from storage). */
  function cleanHtml(html, doc) {
    const d = doc || (typeof document !== 'undefined' ? document : null);
    const tpl = d.createElement('template');
    tpl.innerHTML = String(html || '');
    cleanNode(tpl.content);
    const box = d.createElement('div');
    box.append(tpl.content);
    return box.innerHTML;
  }

  // ---------------------------------------------------------------------------
  // Storage: IndexedDB, this device only
  // ---------------------------------------------------------------------------
  function storage(win) {
    let dbp = null;
    const mem = new Map();
    function db() {
      if (!dbp) {
        dbp = new Promise((res) => {
          try {
            const req = win.indexedDB.open(DB, 1);
            req.onupgradeneeded = () => req.result.createObjectStore(STORE);
            req.onsuccess = () => res(req.result);
            req.onerror = () => res(null);
            req.onblocked = () => res(null);
          } catch (e) { res(null); }
        });
      }
      return dbp;
    }
    const tx = async (mode, fn) => {
      const d = await db();
      if (!d) return undefined;
      return new Promise((res) => {
        try {
          const t = d.transaction(STORE, mode);
          const req = fn(t.objectStore(STORE));
          t.oncomplete = () => res(req && req.result);
          t.onerror = t.onabort = () => res(undefined);
        } catch (e) { res(undefined); }
      });
    };
    return {
      async get(key) { const v = await tx('readonly', (s) => s.get(key)); return v === undefined ? mem.get(key) : v; },
      async update(key, apply) {
        const d = await db();
        if (!d) {
          const value = apply(mem.get(key));
          mem.set(key, value);
          return { value, persistent: false };
        }
        // Reads and writes in one readwrite transaction: another tab cannot
        // start its own board update with the same old value.
        return new Promise((resolve, reject) => {
          const t = d.transaction(STORE, 'readwrite');
          const store = t.objectStore(STORE);
          const read = store.get(key);
          let value;
          read.onsuccess = () => {
            try { value = apply(read.result); store.put(value, key); }
            catch (e) { t.abort(); }
          };
          t.oncomplete = () => resolve({ value, persistent: true });
          t.onabort = () => reject(t.error || new Error('Could not save the scratch pad.'));
        });
      },
    };
  }

  // ---------------------------------------------------------------------------
  // Drawing the board as a picture
  // ---------------------------------------------------------------------------
  const transparent = (c) => !c || c === 'transparent' || /rgba\([^)]*,\s*0\)$/.test(c);
  function loadImage(win, src) {
    return new Promise((res) => {
      const img = new win.Image();
      img.onload = () => res(img);
      img.onerror = () => res(null);
      img.src = src;
    });
  }
  /** Paint an element's boxes, text, pictures and SVG onto ctx, in board units. */
  async function paintElement(win, ctx, el, origin, scale) {
    const doc = win.document;
    const box = (r) => ({ x: (r.left - origin.left) / scale, y: (r.top - origin.top) / scale, w: r.width / scale, h: r.height / scale });
    const range = doc.createRange();
    const jobs = [];
    const visit = (node) => {
      if (node.nodeType === 3) {
        const text = node.data;
        if (!text.trim()) return;
        const st = win.getComputedStyle(node.parentElement);
        if (st.visibility === 'hidden') return;
        ctx.font = [st.fontStyle, st.fontWeight, st.fontSize, st.fontFamily].join(' ');
        ctx.fillStyle = st.color;
        ctx.textBaseline = 'alphabetic';
        const draw = (s, r) => {
          const m = ctx.measureText(s);
          const asc = m.fontBoundingBoxAscent ?? parseFloat(st.fontSize) * 0.8;
          const desc = m.fontBoundingBoxDescent ?? parseFloat(st.fontSize) * 0.2;
          const b = box(r);
          ctx.fillText(s, b.x, b.y + (b.h - (asc + desc)) / 2 + asc);
        };
        range.selectNodeContents(node);
        const rects = range.getClientRects();
        if (rects.length === 1) { draw(text.replace(/\s+/g, ' '), rects[0]); return; }
        // wrapped over lines: word by word
        const re = /\S+/g;
        let m;
        while ((m = re.exec(text))) {
          range.setStart(node, m.index);
          range.setEnd(node, m.index + m[0].length);
          const rs = range.getClientRects();
          if (rs.length) draw(m[0], rs[0]);
        }
        return;
      }
      if (node.nodeType !== 1) return;
      const st = win.getComputedStyle(node);
      if (st.display === 'none' || st.visibility === 'hidden' && !node.children.length) return;
      if (node.classList.contains('katex-mathml') || node.matches('.tg-sp-resize, .tg-sp-x, .tg-sp-handle')) return;
      const rects = node.getClientRects();
      for (const r of rects) {
        const b = box(r);
        if (!transparent(st.backgroundColor)) { ctx.fillStyle = st.backgroundColor; ctx.fillRect(b.x, b.y, b.w, b.h); }
        for (const [side, x, y, w, h] of [
          ['Top', b.x, b.y, b.w, null], ['Bottom', b.x, null, b.w, null], ['Left', b.x, b.y, null, b.h], ['Right', null, b.y, null, b.h],
        ]) {
          const bw = parseFloat(st['border' + side + 'Width']) || 0;
          const bc = st['border' + side + 'Color'];
          if (!bw || st['border' + side + 'Style'] === 'none' || transparent(bc)) continue;
          ctx.fillStyle = bc;
          ctx.fillRect(x ?? b.x + b.w - bw, y ?? b.y + b.h - bw, w ?? bw, h ?? bw);
        }
      }
      if (node.tagName === 'IMG') {
        const r = node.getBoundingClientRect();
        if (/^(data:|blob:)/.test(node.currentSrc || node.src) || new URL(node.src, doc.baseURI).origin === win.location.origin) {
          const b = box(r);
          jobs.push(loadImage(win, node.currentSrc || node.src).then((img) => img && ((c) => c.drawImage(img, b.x, b.y, b.w, b.h))));
        }
        return;
      }
      if (node.namespaceURI === 'http://www.w3.org/2000/svg' && node.tagName.toLowerCase() === 'svg') {
        const r = node.getBoundingClientRect();
        if (!r.width || !r.height) return;
        const copy = node.cloneNode(true);
        copy.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
        copy.setAttribute('width', r.width / scale);
        copy.setAttribute('height', r.height / scale);
        // what CSS gave the drawing (KaTeX's currentColor) goes with it
        copy.style.color = st.color;
        if (!copy.getAttribute('fill') && st.fill) copy.setAttribute('fill', st.fill);
        if (!copy.getAttribute('stroke') && st.stroke && st.stroke !== 'none') copy.setAttribute('stroke', st.stroke);
        const b = box(r);
        const src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new win.XMLSerializer().serializeToString(copy));
        jobs.push(loadImage(win, src).then((img) => img && ((c) => c.drawImage(img, b.x, b.y, b.w, b.h))));
        return;
      }
      for (const c of node.childNodes) visit(c);
    };
    visit(el);
    // pictures are drawn once loaded, over what is under them, in order
    const draws = await Promise.all(jobs);
    for (const d of draws) if (d) { try { d(ctx); } catch (e) { /* a picture that would not draw */ } }
  }

  // ---------------------------------------------------------------------------
  // The panel
  // ---------------------------------------------------------------------------
  function attach(o) {
    const doc = o.document;
    const win = doc.defaultView;
    const store = storage(win);
    const ls = {
      get(k) { try { return win.localStorage.getItem(k); } catch (e) { return null; } },
      set(k, v) { try { if (v == null) win.localStorage.removeItem(k); else win.localStorage.setItem(k, String(v)); } catch (e) { /* not kept */ } },
    };

    const panel = doc.createElement('section');
    panel.className = 'tg-sp';
    panel.hidden = true;
    panel.tabIndex = -1;
    panel.setAttribute('aria-label', 'Scratch pad');
    const grip = doc.createElement('div');
    grip.className = 'tg-sp-resizer';
    grip.setAttribute('role', 'separator');
    grip.setAttribute('aria-orientation', 'vertical');
    grip.setAttribute('aria-label', 'Resize the scratch pad');
    grip.tabIndex = 0;
    grip.hidden = true;
    o.container.append(grip, panel);

    const swatches = COLOURS.map(([c, name]) =>
      '<button type="button" class="tg-sp-swatch tg-sp-c-' + c + '" data-sp-colour="' + c + '" role="radio" aria-checked="false" aria-label="' + name + ' pen" title="' + name + ' pen"><span></span></button>').join('');
    panel.innerHTML =
      '<div class="tg-sp-top">' +
        '<div class="tg-sp-tools" role="radiogroup" aria-label="Pen colour or eraser">' + swatches +
          '<button type="button" class="tg-sp-eraser" data-sp-colour="eraser" role="radio" aria-checked="false" aria-label="Eraser" title="Eraser: rub over a stroke to remove it">' +
            '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8.5 19.5h11M4.6 14.9l8.8-8.8a2 2 0 0 1 2.8 0l2.7 2.7a2 2 0 0 1 0 2.8l-7.7 7.7a2 2 0 0 1-1.4.6H9.4a2 2 0 0 1-1.4-.6l-3.4-3.4a.7.7 0 0 1 0-1Z M9 10.5l5.5 5.5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round"/></svg></button>' +
        '</div>' +
        '<button type="button" class="tg-sp-icon" data-sp="undo" aria-label="Undo" title="Undo (Ctrl+Z)" disabled>↶</button>' +
        '<details class="tg-sp-add"><summary title="Add a pinned item, a picture or text from the clipboard">+ Add</summary><div class="tg-sp-menu" role="menu"></div></details>' +
        '<button type="button" class="tg-sp-icon" data-sp="export" aria-label="Save image" title="Save image: the board as a picture (PNG), to share from a phone or tablet or download on a computer">' +
          '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.5v11M7.5 10l4.5 4.5 4.5-4.5M4.5 15.5v3a1.5 1.5 0 0 0 1.5 1.5h12a1.5 1.5 0 0 0 1.5-1.5v-3" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg></button>' +
        (o.saveNote ? '<button type="button" class="tg-sp-icon" data-sp="note" aria-label="Save as a note" title="Save as a note: keep the board in the paper\'s margin, beside where you are reading; it syncs with your notes. Saving again updates that note.">' +
          '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 3.5h14v10l-5.5 6.5H5z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M13.5 20v-6.5H19" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M8.5 8.5h7M8.5 12h3" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg></button>' : '') +
        '<details class="tg-sp-more"><summary class="tg-sp-icon" aria-label="More scratch pad options" title="More">⋯</summary><div class="tg-sp-menu" role="menu">' +
          '<button type="button" role="menuitem" data-sp="side"></button>' +
          '<label class="tg-sp-finger"><input type="checkbox" data-sp="finger"> Fingers write too</label>' +
          (o.saveNote ? '<button type="button" role="menuitem" data-sp="note-new">Save as a new note</button>' : '') +
          '<button type="button" role="menuitem" data-sp="clear">Clear the board</button>' +
          '<p class="tg-sp-about">The scratch pad stays on this device: it is not synced with your notes. Save it as a note to have it in the margin on your other devices, or as an image to keep or share it.</p>' +
        '</div></details>' +
        '<button type="button" class="tg-sp-close" data-sp="close" aria-label="Close the scratch pad" title="Close the scratch pad">×</button>' +
      '</div>' +
      '<div class="tg-sp-scroll"><div class="tg-sp-sizer"><div class="tg-sp-board">' +
        '<div class="tg-sp-items"></div><svg class="tg-sp-ink" xmlns="http://www.w3.org/2000/svg"></svg>' +
        '<p class="tg-sp-empty">Write here with a pen, finger or mouse. Tap <strong>+ Add</strong> for pinned results and pictures, or a block of the paper and <strong>To scratch pad</strong>.</p>' +
      '</div></div></div>' +
      '<p class="tg-sp-status" role="status" aria-live="polite"></p>' +
      '<input type="file" accept="image/*" multiple hidden class="tg-sp-file">';
    const scroller = panel.querySelector('.tg-sp-scroll');
    const sizer = panel.querySelector('.tg-sp-sizer');
    const boardEl = panel.querySelector('.tg-sp-board');
    const itemsEl = panel.querySelector('.tg-sp-items');
    const ink = panel.querySelector('.tg-sp-ink');
    const statusEl = panel.querySelector('.tg-sp-status');
    const fileInput = panel.querySelector('.tg-sp-file');
    const addMenu = panel.querySelector('.tg-sp-add');
    const moreMenu = panel.querySelector('.tg-sp-more');

    // the handle beside a block of the paper that adds it to the board
    const grab = doc.createElement('button');
    grab.type = 'button';
    grab.className = 'tg-sp-grab';
    grab.hidden = true;
    grab.draggable = true;
    grab.innerHTML = '<span aria-hidden="true">✎</span> To scratch pad';
    grab.title = 'Add this to the scratch pad (or drag it there)';
    doc.body.append(grab);

    let ids = 0;
    const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6) + (ids++).toString(36);
    let board = { v: 1, h: START_H, s: [], i: [] };
    let key = null;
    let colour = COLOURS.some(([c]) => c === ls.get(KEYS.colour)) || ls.get(KEYS.colour) === 'eraser' ? ls.get(KEYS.colour) : 'ink';
    let penSeen = ls.get(KEYS.pen) === '1';
    let fingerWrites = ls.get(KEYS.finger) === '1';
    let history = [];
    let scale = 1;
    let saveTimer = 0;

    const status = (msg) => { statusEl.textContent = msg || ''; };
    const side = () => (ls.get(KEYS.side) === 'left' ? 'left' : 'right');
    function setSide(s) {
      ls.set(KEYS.side, s);
      panel.classList.toggle('tg-sp-left', s === 'left');
      grip.classList.toggle('tg-sp-left', s === 'left');
      const b = panel.querySelector('[data-sp="side"]');
      b.textContent = s === 'left' ? 'Move to the right' : 'Move to the left';
      if (o.onLayout) o.onLayout();
    }
    setSide(side());
    try { const w = +ls.get(KEYS.width); if (w >= 20 && w <= 75) panel.style.setProperty('--tg-sp-width', w + '%'); } catch (e) { /* default */ }

    function setColour(c) {
      colour = c;
      ls.set(KEYS.colour, c);
      for (const b of panel.querySelectorAll('[data-sp-colour]')) b.setAttribute('aria-checked', String(b.dataset.spColour === c));
      boardEl.classList.toggle('tg-sp-erasing', c === 'eraser');
    }
    setColour(colour);
    function setFinger(on) {
      fingerWrites = on;
      ls.set(KEYS.finger, on ? '1' : null);
      panel.querySelector('[data-sp="finger"]').checked = on;
    }
    setFinger(fingerWrites);
    const fingersWrite = () => fingerWrites || !penSeen;

    // --- drawing the board ----------------------------------------------------

    function fit() {
      const w = scroller.clientWidth;
      scale = w > 0 ? w / W : 1;
      boardEl.style.transform = 'scale(' + scale + ')';
      boardEl.style.height = board.h + 'px';
      sizer.style.height = board.h * scale + 'px';
      ink.setAttribute('viewBox', '0 0 ' + W + ' ' + board.h);
      ink.setAttribute('width', W);
      ink.setAttribute('height', board.h);
    }
    function strokeEl(s) {
      const p = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
      p.setAttribute('d', pathOf(s.p));
      p.setAttribute('class', 'tg-sp-c-' + s.c);
      p.setAttribute('stroke-width', s.w || PEN_W);
      return p;
    }
    function drawInk() {
      ink.replaceChildren(...board.s.map(strokeEl));
    }
    function itemEl(it) {
      const el = doc.createElement('div');
      el.className = 'tg-sp-item tg-sp-' + it.k;
      el.dataset.id = it.id;
      el.style.left = it.x + 'px';
      el.style.top = it.y + 'px';
      el.style.width = it.w + 'px';
      const bar = '<div class="tg-sp-bar" title="Drag to move"><span class="tg-sp-handle" aria-hidden="true">⠿</span><span class="tg-sp-title">' + esc(it.t || (it.k === 'img' ? 'Picture' : 'Text')) + '</span>' +
        '<button type="button" class="tg-sp-x" aria-label="Remove ' + esc(it.t || 'this') + ' from the board" title="Remove from the board">×</button></div>';
      const body = it.k === 'img'
        ? '<img class="tg-sp-img" alt="' + esc(it.t || 'Picture') + '" draggable="false">'
        : '<div class="document tg-sp-body">' + cleanHtml(it.h, doc) + '</div>';
      el.innerHTML = bar + body + '<span class="tg-sp-resize" title="Drag to resize" aria-hidden="true"></span>';
      if (it.k === 'img') el.querySelector('img').src = /^data:image\//.test(it.src) ? it.src : '';
      return el;
    }
    function drawItems() {
      itemsEl.replaceChildren(...board.i.map(itemEl));
    }
    function draw() {
      fit();
      drawInk();
      drawItems();
      panel.querySelector('.tg-sp-empty').hidden = !!(board.s.length || board.i.length);
      panel.querySelector('[data-sp="undo"]').disabled = !history.length;
    }
    const heights = () => new Map(Array.from(itemsEl.children).map((el) => [el.dataset.id, el.offsetHeight]));
    function grow() {
      const need = bounds(board, heights()) + 300;
      if (need > board.h) { board.h = Math.ceil(need / GROW) * GROW + START_H - GROW; fit(); }
    }

    // --- keeping it -------------------------------------------------------------

    const emptyBoard = () => ({ v: 1, h: START_H, s: [], i: [] });
    const sigS = (x) => x.id || JSON.stringify(x.p); // old boards have no stroke IDs
    const rowKey = (kind, row) => kind === 's' ? sigS(row) : row.id;
    const snapshot = (b) => ({ ...b, s: b.s.map((x) => ({ ...x, p: x.p.slice() })), i: b.i.map((x) => ({ ...x })) });
    const equal = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);
    // Capture only the objects/fields this action changed. No save or Undo
    // writes a copy of unrelated work from an older view of the board.
    function difference(before, after) {
      const changes = [];
      for (const kind of ['s', 'i']) {
        const a = new Map(before[kind].map((row) => [rowKey(kind, row), row]));
        const b = new Map(after[kind].map((row) => [rowKey(kind, row), row]));
        for (const id of new Set([...a.keys(), ...b.keys()])) {
          const from = a.get(id), to = b.get(id);
          if (!from || !to) changes.push({ kind, id, from, to });
          else {
            const fields = [...new Set([...Object.keys(from), ...Object.keys(to)])].filter((f) => !equal(from[f], to[f]));
            if (fields.length) changes.push({ kind, id, from, to, fields });
          }
        }
      }
      return changes;
    }
    function applyChanges(b, changes) {
      const out = { ...b };
      for (const kind of ['s', 'i']) {
        const rows = new Map(b[kind].map((row) => [rowKey(kind, row), row]));
        for (const { kind: k, id, from, to, fields, undo } of changes) {
          if (k !== kind) continue;
          if (!to) rows.delete(id);
          else if (!from) { if (!rows.has(id)) rows.set(id, to); }
          else if (rows.has(id)) {
            const current = rows.get(id);
            const next = { ...current };
            for (const f of fields) {
              if (!undo || equal(current[f], from[f])) next[f] = to[f];
            }
            rows.set(id, next);
          }
        }
        out[kind] = [...rows.values()];
      }
      return out;
    }

    let editStart = null;
    let pending = [];
    let saving = 0;
    let rev = null;
    let writing = Promise.resolve();
    const channel = typeof win.BroadcastChannel === 'function' ? new win.BroadcastChannel('texglass-scratch') : null;
    function remember() { editStart = snapshot(board); }
    function finishEdit(addToHistory = true) {
      if (!editStart) return;
      const changes = difference(editStart, snapshot(board));
      editStart = null;
      if (!changes.length) return;
      if (addToHistory) {
        history.push(changes);
        if (history.length > MAX_UNDO) history.shift();
      }
      queueSave(changes);
    }
    function undo() {
      if (act || editStart) return;
      const last = history.pop();
      if (!last) return;
      const inverse = last.map((c) => ({ ...c, from: c.to, to: c.from, undo: true }));
      board = applyChanges(board, inverse);
      draw();
      queueSave(inverse);
    }
    function queueSave(changes) {
      pending.push(...changes);
      clearTimeout(saveTimer);
      saveTimer = setTimeout(flush, 300);
    }
    function flush() {
      clearTimeout(saveTimer);
      if (!pending.length || !key || saving) return writing;
      const k = key, batch = pending.splice(0), height = board.h;
      saving++;
      writing = writing.then(async () => {
        let result;
        try {
          result = await store.update(k, (stored) => {
            const theirs = stored && Array.isArray(stored.s) && Array.isArray(stored.i) ? stored : emptyBoard();
            const out = applyChanges(theirs, batch);
            return { ...out, h: Math.max(height, +theirs.h || 0), rev: (+theirs.rev || 0) + 1 };
          });
        } catch (e) {
          pending.unshift(...batch);
          status('Could not save the scratch pad. Keep it open and try again.');
        } finally { saving--; }
        if (!result) return false;
        if (!result.persistent) status('This scratch pad is not saved: device storage is unavailable.');
        const out = result.value;
        if (key === k) {
          rev = out.rev;
          if (!pending.length && !act && !editStart &&
              (board.h !== out.h || !equal(board.s, out.s) || !equal(board.i, out.i))) {
            board = snapshot(out);
            if (!panel.hidden) draw();
          }
          if (pending.length) {
            clearTimeout(saveTimer);
            saveTimer = setTimeout(flush, 300);
          }
        }
        if (channel && result.persistent) channel.postMessage({ k, rev: out.rev });
        return true;
      });
      return writing;
    }
    // Drain completed actions when leaving this paper; leave failed writes in
    // memory rather than silently replacing the current board.
    async function drain() {
      if (await flush() === false) return false;
      while (pending.length) if (await flush() === false) return false;
      return true;
    }
    if (channel) channel.onmessage = (e) => {
      const m = e.data || {};
      if (m.k === key && m.rev !== rev && !panel.hidden && !pending.length && !saving && !act && !editStart) load();
    };
    function changed(addToHistory = true) {
      grow();
      finishEdit(addToHistory);
      panel.querySelector('.tg-sp-empty').hidden = !!(board.s.length || board.i.length);
      panel.querySelector('[data-sp="undo"]').disabled = !history.length;
    }

    // --- pointer: writing, rubbing out, scrolling, moving cards ------------------

    function point(e) {
      const r = boardEl.getBoundingClientRect();
      return { x: r1((e.clientX - r.left) / scale), y: r1((e.clientY - r.top) / scale) };
    }
    let act = null; // what the pointer is doing now
    const touches = new Map();
    boardEl.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'pen' && !penSeen) { penSeen = true; ls.set(KEYS.pen, '1'); panel.classList.add('tg-sp-pen'); }
      const item = e.target.closest('.tg-sp-item');
      if (e.target.closest('.tg-sp-x')) return;
      if (e.button > 0 && e.button !== 5) return;
      // While the pen (or the mouse) writes, rubs out or moves a card, other
      // contacts are a resting hand: ignored until it lifts.
      if (act && !act.scroll && act.type !== 'touch') return;
      if (e.pointerType === 'touch') touches.set(e.pointerId, e.clientY);
      // two fingers: scroll the board, whatever the first one started
      if (e.pointerType === 'touch' && touches.size > 1) {
        if (editStart && act && !act.stroke) changed();
        if (act && act.stroke) { board.s = board.s.filter((x) => x !== act.stroke); act.el.remove(); editStart = null; }
        act = { scroll: true, y: avgY(), top: scroller.scrollTop };
        return;
      }
      if (item && (e.target.closest('.tg-sp-bar') || e.target.closest('.tg-sp-resize'))) {
        e.preventDefault();
        const it = board.i.find((x) => x.id === item.dataset.id);
        if (!it) return;
        remember();
        act = { id: e.pointerId, type: e.pointerType, item: it, el: item, resize: !!e.target.closest('.tg-sp-resize'), from: point(e), x: it.x, y: it.y, w: it.w };
        boardEl.setPointerCapture(e.pointerId);
        item.classList.add('tg-sp-moving');
        return;
      }
      if (e.pointerType === 'touch' && !fingersWrite()) {
        act = { scroll: true, y: e.clientY, top: scroller.scrollTop };
        return;
      }
      e.preventDefault();
      boardEl.setPointerCapture(e.pointerId);
      const at = point(e);
      const erasing = colour === 'eraser' || e.button === 5 || (e.buttons & 32);
      remember();
      if (erasing) {
        act = { id: e.pointerId, type: e.pointerType, erase: true };
        eraseAt(at);
        return;
      }
      const s = { id: newId(), c: colour, w: PEN_W, p: [at.x, at.y] };
      board.s.push(s);
      const el = strokeEl(s);
      ink.append(el);
      act = { id: e.pointerId, type: e.pointerType, stroke: s, el };
    });
    const avgY = () => { let t = 0; for (const y of touches.values()) t += y; return t / touches.size; };
    function eraseAt(at) {
      const before = board.s.length;
      board.s = board.s.filter((s) => !nearStroke(s, at.x, at.y, ERASE_R));
      if (board.s.length !== before) drawInk();
    }
    boardEl.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'touch' && touches.has(e.pointerId)) touches.set(e.pointerId, e.clientY);
      if (!act) return;
      if (act.scroll) {
        if (e.pointerType !== 'touch' || !touches.has(e.pointerId)) return;
        const y = touches.size > 1 ? avgY() : e.clientY;
        scroller.scrollTop = act.top - (y - act.y);
        return;
      }
      if (e.pointerId !== act.id) return; // a resting hand, not the pen
      e.preventDefault();
      if (act.item) {
        const at = point(e);
        if (act.resize) {
          act.item.w = r1(clamp(act.w + at.x - act.from.x, 80, W));
          act.el.style.width = act.item.w + 'px';
        } else {
          act.item.x = r1(clamp(act.x + at.x - act.from.x, -act.item.w + 40, W - 40));
          act.item.y = r1(Math.max(0, act.y + at.y - act.from.y));
          act.el.style.left = act.item.x + 'px';
          act.el.style.top = act.item.y + 'px';
        }
        return;
      }
      const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
      for (const ev of evs.length ? evs : [e]) {
        const at = point(ev);
        if (act.erase) { eraseAt(at); continue; }
        const p = act.stroke.p;
        if (Math.hypot(p[p.length - 2] - at.x, p[p.length - 1] - at.y) < 0.8) continue;
        p.push(at.x, at.y);
      }
      if (act.stroke) act.el.setAttribute('d', pathOf(act.stroke.p));
    });
    function endPointer(e) {
      touches.delete(e.pointerId);
      if (!act) return;
      const was = act;
      if (!was.scroll && e.pointerId !== was.id) return; // the hand lifted; the pen carries on
      if (was.scroll) { if (!touches.size) act = null; else act = { scroll: true, y: avgY(), top: scroller.scrollTop }; return; }
      act = null;
      if (was.item) {
        was.el.classList.remove('tg-sp-moving');
        changed();
        return;
      }
      changed();
    }
    boardEl.addEventListener('pointerup', endPointer);
    boardEl.addEventListener('pointercancel', endPointer);
    // Touches on the board are handled above, as pointers: the browser makes no
    // mouse events or clicks of its own out of them (on some it then drops the
    // next tap's click elsewhere).
    boardEl.addEventListener('touchstart', (e) => { if (!e.target.closest('.tg-sp-x')) e.preventDefault(); }, { passive: false });
    // the pen never selects text, opens a menu or drags a picture on the board
    boardEl.addEventListener('contextmenu', (e) => { if (act || e.pointerType === 'pen') e.preventDefault(); });
    boardEl.addEventListener('dragstart', (e) => { if (!e.target.closest || e.target !== grab) e.preventDefault(); });

    // --- adding things ------------------------------------------------------------

    /** Where a new item of height h goes: under what is at the top of the view. */
    function freeY(at, h, self) {
      const hs = heights();
      let y = at;
      for (let moved = true, n = 0; moved && n < 50; n++) {
        moved = false;
        for (const it of board.i) {
          if (it === self) continue;
          const ih = hs.get(it.id) || 80;
          if (y < it.y + ih + 10 && y + h > it.y - 10) { y = it.y + ih + 14; moved = true; }
        }
      }
      return y;
    }
    function viewTop() { return Math.max(0, scroller.scrollTop / scale); }
    function addItem(it, at) {
      remember();
      it.id = newId();
      it.x = at ? r1(clamp(at.x - 20, 0, W - 80)) : 20;
      it.y = at ? r1(Math.max(0, at.y - 12)) : 0;
      board.i.push(it);
      const el = itemEl(it);
      itemsEl.append(el);
      if (!at) {
        const settle = (later = false) => {
          if (later) {
            if (act || editStart || !itemsEl.contains(el)) return;
            const current = board.i.find((x) => x.id === it.id);
            if (!current || current.x !== it.x || current.y !== it.y || current.w !== it.w) return;
            remember();
            it = current;
          }
          it.y = r1(freeY(viewTop() + 16, el.offsetHeight || 80, it));
          el.style.top = it.y + 'px';
          changed(!later);
          const r = el.getBoundingClientRect(), s = scroller.getBoundingClientRect();
          if (r.top < s.top || r.top > s.bottom - 40) scroller.scrollTop = it.y * scale - 16;
        };
        const img = el.querySelector('img');
        if (img && !img.complete) img.addEventListener('load', () => settle(true), { once: true });
        settle();
      } else changed();
      return el;
    }
    function addCard(c, at) {
      if (!c || !c.node) return false;
      const copy = c.node.cloneNode(true);
      const box = doc.createElement('div');
      box.append(copy);
      if (o.prepare) o.prepare(box);
      cleanNode(box);
      const html = box.innerHTML;
      if (!html.trim()) return false;
      addItem({ k: 'card', t: String(c.title || '').slice(0, 120), h: html, w: W - 40 }, at);
      status('Added ' + (c.title || 'a card') + '.');
      return true;
    }
    function addText(text, at) {
      const t = String(text || '').trim();
      if (!t) return false;
      const html = o.textHtml ? o.textHtml(t) : esc(t).replace(/\n/g, '<br>');
      addItem({ k: 'card', t: 'Text', h: '<p>' + html + '</p>', w: W - 120 }, at);
      return true;
    }
    /** A picture, made no wider than 1400px so the board stays small. */
    function addImage(blob, at) {
      if (!blob || !/^image\//.test(blob.type)) return Promise.resolve(false);
      return new Promise((res) => {
        const url = URL.createObjectURL(blob);
        const img = new win.Image();
        img.onload = () => {
          const k = Math.min(1, 1400 / Math.max(img.naturalWidth, img.naturalHeight));
          const c = doc.createElement('canvas');
          c.width = Math.max(1, Math.round(img.naturalWidth * k));
          c.height = Math.max(1, Math.round(img.naturalHeight * k));
          c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
          URL.revokeObjectURL(url);
          const png = blob.type === 'image/png' || blob.type === 'image/gif';
          let src = '';
          try { src = c.toDataURL(png ? 'image/png' : 'image/jpeg', 0.88); } catch (e) { src = ''; }
          if (!src) { status('That picture could not be added.'); return res(false); }
          const w = Math.min(W - 40, Math.max(120, img.naturalWidth * k / 2));
          addItem({ k: 'img', t: 'Picture', src, w: r1(w) }, at);
          status('Picture added.');
          res(true);
        };
        img.onerror = () => { URL.revokeObjectURL(url); status('That picture could not be read.'); res(false); };
        img.src = url;
      });
    }
    async function pasteFromClipboard() {
      const clip = win.navigator.clipboard;
      if (!clip) { status('Press Ctrl+V (⌘V) to paste.'); return; }
      try {
        if (clip.read) {
          const items = await clip.read();
          for (const item of items) {
            const type = item.types.find((t) => t.startsWith('image/'));
            if (type) { await addImage(await item.getType(type)); return; }
          }
          for (const item of items) {
            if (item.types.includes('text/plain')) { addText(await (await item.getType('text/plain')).text()); return; }
          }
          status('The clipboard has no picture or text.');
          return;
        }
        if (clip.readText) { if (!addText(await clip.readText())) status('The clipboard is empty.'); }
      } catch (e) {
        status('The browser did not allow reading the clipboard. Press Ctrl+V (⌘V) instead.');
      }
    }
    doc.addEventListener('paste', (e) => {
      if (panel.hidden) return;
      const t = e.target;
      const inPanel = panel.contains(t);
      if (!inPanel && t && t.closest && t.closest('input, textarea, [contenteditable="true"], [contenteditable=""]')) return;
      if (!inPanel && doc.activeElement && doc.activeElement !== doc.body && !panel.contains(doc.activeElement)) return;
      const files = Array.from(e.clipboardData?.files || []).filter((f) => /^image\//.test(f.type));
      if (files.length) { e.preventDefault(); files.forEach((f) => addImage(f)); return; }
      const text = e.clipboardData?.getData('text/plain');
      if (inPanel && text) { e.preventDefault(); addText(text); }
    });
    boardEl.addEventListener('dragover', (e) => {
      const types = Array.from(e.dataTransfer?.types || []);
      if (types.includes('Files') || dragging || types.includes('text/plain')) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; boardEl.classList.add('tg-sp-dropping'); }
    });
    boardEl.addEventListener('dragleave', (e) => { if (!boardEl.contains(e.relatedTarget)) boardEl.classList.remove('tg-sp-dropping'); });
    boardEl.addEventListener('drop', (e) => {
      boardEl.classList.remove('tg-sp-dropping');
      e.preventDefault();
      const at = point(e);
      if (dragging) { const d = dragging; dragging = null; addCard(o.block(d), at); return; }
      const files = Array.from(e.dataTransfer.files || []).filter((f) => /^image\//.test(f.type));
      if (files.length) { files.forEach((f) => addImage(f, at)); return; }
      addText(e.dataTransfer.getData('text/plain'), at);
    });
    fileInput.addEventListener('change', () => {
      for (const f of Array.from(fileInput.files || [])) addImage(f);
      fileInput.value = '';
    });

    function fillAddMenu() {
      const menu = addMenu.querySelector('.tg-sp-menu');
      const pins = (o.pins && o.pins()) || [];
      menu.innerHTML =
        '<button type="button" role="menuitem" data-sp="paste">Paste (picture or text)</button>' +
        '<button type="button" role="menuitem" data-sp="image">Picture from this device…</button>' +
        '<div class="tg-sp-menu-head">Pinned</div>' +
        (pins.length ? pins.map((p, n) => '<button type="button" role="menuitem" data-sp-pin="' + n + '">' + esc(p.name || p.key) + '</button>').join('')
          : '<p class="tg-sp-about">Nothing pinned yet. Pin a result or equation, or tap a block of the paper and choose <strong>To scratch pad</strong>.</p>');
      menu._pins = pins;
    }
    addMenu.addEventListener('toggle', () => { if (addMenu.open) { moreMenu.open = false; fillAddMenu(); } });
    moreMenu.addEventListener('toggle', () => { if (moreMenu.open) addMenu.open = false; });

    panel.addEventListener('click', (e) => {
      const sw = e.target.closest('[data-sp-colour]');
      if (sw) { setColour(sw.dataset.spColour); return; }
      const x = e.target.closest('.tg-sp-x');
      if (x) {
        const id = x.closest('.tg-sp-item').dataset.id;
        remember();
        board.i = board.i.filter((it) => it.id !== id);
        x.closest('.tg-sp-item').remove();
        changed();
        return;
      }
      const pin = e.target.closest('[data-sp-pin]');
      if (pin) {
        const p = addMenu.querySelector('.tg-sp-menu')._pins?.[+pin.dataset.spPin];
        addMenu.open = false;
        if (!p || !addCard(p.card())) status('That item is not on screen in this paper.');
        return;
      }
      const b = e.target.closest('[data-sp]');
      if (!b) return;
      const what = b.dataset.sp;
      if (what === 'close') close();
      else if (what === 'undo') undo();
      else if (what === 'export') exportImage();
      else if (what === 'note') saveAsNote(false);
      else if (what === 'note-new') { moreMenu.open = false; saveAsNote(true); }
      else if (what === 'share-ready') shareReady();
      else if (what === 'side') { setSide(side() === 'left' ? 'right' : 'left'); moreMenu.open = false; }
      else if (what === 'clear') {
        moreMenu.open = false;
        if (!board.s.length && !board.i.length) return;
        remember();
        board = { v: 1, h: START_H, s: [], i: [] };
        changed();
        draw();
        status('Board cleared. Undo brings it back.');
      } else if (what === 'paste') { addMenu.open = false; pasteFromClipboard(); }
      else if (what === 'image') { addMenu.open = false; fileInput.click(); }
    });
    panel.addEventListener('change', (e) => { if (e.target.matches('[data-sp="finger"]')) setFinger(e.target.checked); });
    panel.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z' && !e.target.closest('input, textarea')) { e.preventDefault(); undo(); }
      else if (e.key === 'Escape' && (addMenu.open || moreMenu.open)) { addMenu.open = moreMenu.open = false; }
    });
    doc.addEventListener('pointerdown', (e) => {
      if (addMenu.open && !addMenu.contains(e.target)) addMenu.open = false;
      if (moreMenu.open && !moreMenu.contains(e.target)) moreMenu.open = false;
    });

    // --- blocks of the paper -----------------------------------------------------

    let grabbed = null, dragging = null, grabTimer = 0;
    function blockAt(target) {
      if (!target || !target.closest || !o.root.contains(target) || target.closest('button, a, input, textarea')) return null;
      return target.closest('.math-display') || target.closest('.theorem, .proof') ||
        target.closest('p, li.item, blockquote, .abstract, figure, h2, h3, h4');
    }
    function showGrab(el) {
      if (!el || !o.block(el)) { grab.hidden = true; grabbed = null; return; }
      grabbed = el;
      grab.hidden = false;
      const r = el.getBoundingClientRect();
      const host = o.root.getBoundingClientRect();
      const room = r.left - grab.offsetWidth - 6 >= Math.max(4, host.left - 40);
      grab.style.left = (room ? r.left - grab.offsetWidth - 6 : Math.max(4, r.left)) + 'px';
      grab.style.top = Math.max(host.top, room ? r.top : r.top - grab.offsetHeight - 2) + 'px';
    }
    function onRootMove(e) {
      if (e.pointerType !== 'mouse') return;
      const el = blockAt(e.target);
      if (el === grabbed) return;
      clearTimeout(grabTimer);
      grabTimer = setTimeout(() => showGrab(el), el ? 60 : 400);
    }
    function onRootTap(e) {
      if (e.pointerType === 'mouse') return;
      const sel = win.getSelection();
      if (sel && !sel.isCollapsed) return;
      const el = blockAt(e.target);
      if (el) showGrab(el); else { grab.hidden = true; grabbed = null; }
    }
    function onRootScroll() { if (!grab.hidden) { grab.hidden = true; grabbed = null; } }
    grab.addEventListener('pointerenter', () => clearTimeout(grabTimer));
    grab.addEventListener('click', () => {
      if (!grabbed) return;
      addBlock(grabbed);
      grab.hidden = true;
    });
    grab.addEventListener('dragstart', (e) => {
      if (!grabbed) { e.preventDefault(); return; }
      dragging = grabbed;
      e.dataTransfer.setData('text/plain', grabbed.textContent.slice(0, 200));
      e.dataTransfer.effectAllowed = 'copy';
      try { e.dataTransfer.setDragImage(grabbed, 10, 10); } catch (err) { /* only the handle shows */ }
    });
    grab.addEventListener('dragend', () => { setTimeout(() => { dragging = null; }, 0); });
    function addBlock(el) {
      if (!open()) return false;
      const c = o.block(el);
      if (!c || !addCard(c)) { status('That part of the paper could not be copied.'); return false; }
      return true;
    }

    // --- the panel's width ---------------------------------------------------------

    grip.addEventListener('pointerdown', (e) => {
      const total = o.container.getBoundingClientRect();
      grip.setPointerCapture(e.pointerId);
      const move = (ev) => {
        const left = side() === 'left';
        const w = clamp((left ? ev.clientX - total.left : total.right - ev.clientX) / total.width * 100, 20, 75);
        panel.style.setProperty('--tg-sp-width', r1(w) + '%');
        fit();
      };
      const up = () => {
        grip.removeEventListener('pointermove', move);
        grip.removeEventListener('pointerup', up);
        ls.set(KEYS.width, parseFloat(panel.style.getPropertyValue('--tg-sp-width')) || null);
      };
      grip.addEventListener('pointermove', move);
      grip.addEventListener('pointerup', up);
    });
    grip.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      const now = parseFloat(panel.style.getPropertyValue('--tg-sp-width')) || 38;
      const wider = (e.key === 'ArrowLeft') === (side() === 'right');
      panel.style.setProperty('--tg-sp-width', clamp(now + (wider ? 3 : -3), 20, 75) + '%');
      ls.set(KEYS.width, parseFloat(panel.style.getPropertyValue('--tg-sp-width')));
      fit();
    });
    const ro = win.ResizeObserver ? new win.ResizeObserver(() => { if (!panel.hidden) fit(); }) : null;
    if (ro) ro.observe(scroller);

    // --- saving as a picture -------------------------------------------------------

    let ready = null; // a picture drawn, waiting for a tap to share (the browser wanted a fresh tap)
    async function render() {
      if (doc.fonts && doc.fonts.ready) { try { await doc.fonts.ready; } catch (e) { /* draw anyway */ } }
      const hs = heights();
      const h = Math.ceil(Math.min(board.h, Math.max(200, bounds(board, hs) + 24)));
      const px = 2;
      const c = doc.createElement('canvas');
      c.width = W * px;
      c.height = h * px;
      const ctx = c.getContext('2d');
      ctx.scale(px, px);
      const bg = win.getComputedStyle(boardEl).backgroundColor;
      ctx.fillStyle = transparent(bg) ? '#ffffff' : bg;
      ctx.fillRect(0, 0, W, h);
      const origin = boardEl.getBoundingClientRect();
      for (const el of itemsEl.children) {
        const r = el.getBoundingClientRect();
        ctx.save();
        ctx.beginPath();
        ctx.rect((r.left - origin.left) / scale, (r.top - origin.top) / scale, r.width / scale, r.height / scale);
        ctx.clip();
        await paintElement(win, ctx, el, origin, scale);
        ctx.restore();
      }
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (const p of ink.children) {
        const st = win.getComputedStyle(p);
        ctx.strokeStyle = st.stroke;
        ctx.lineWidth = +p.getAttribute('stroke-width') || PEN_W;
        ctx.stroke(new win.Path2D(p.getAttribute('d')));
      }
      return new Promise((res) => {
        try { c.toBlob((b) => res(b), 'image/png'); } catch (e) { res(null); }
      });
    }
    function fileName() {
      const t = (o.paper() && (o.paper().title || o.paper().key)) || 'paper';
      return 'scratch-' + String(t).replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) + '.png';
    }
    const canShareFiles = (file) => {
      const nav = win.navigator;
      const coarse = win.matchMedia && win.matchMedia('(pointer: coarse)').matches;
      try { return coarse && nav.share && nav.canShare && nav.canShare({ files: [file] }); } catch (e) { return false; }
    };
    function download(blob, name) {
      const url = URL.createObjectURL(blob);
      const a = doc.createElement('a');
      a.href = url; a.download = name;
      doc.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    }
    async function deliver(file) {
      if (canShareFiles(file)) {
        try { await win.navigator.share({ files: [file], title: file.name }); status(''); return; } catch (e) {
          if (e && e.name === 'AbortError') { status(''); return; }
          if (e && e.name === 'NotAllowedError') {
            ready = file;
            statusEl.innerHTML = 'The picture is ready. <button type="button" data-sp="share-ready">Share image</button>';
            return;
          }
        }
      }
      download(file, file.name);
      status('Saved ' + file.name + '.');
    }
    function shareReady() { const f = ready; ready = null; if (f) deliver(f); }
    let exporting = false;
    async function exportImage() {
      if (exporting) return;
      exporting = true;
      status('Drawing the board…');
      try {
        const blob = await render();
        if (!blob) { status('The board could not be drawn as a picture.'); return; }
        await deliver(new win.File([blob], fileName(), { type: 'image/png' }));
      } finally { exporting = false; }
    }

    // --- saving as a note in the margin -------------------------------------------------

    /** A picture (data URL) at most maxW px wide (and 1600 high), as JPEG; '' if it cannot be read. */
    async function shrink(src, maxW) {
      if (!/^data:image\//.test(src || '')) return '';
      const img = await loadImage(win, src);
      if (!img || !img.naturalWidth) return '';
      const k = Math.min(1, maxW / img.naturalWidth, 1600 / img.naturalHeight);
      const c = doc.createElement('canvas');
      c.width = Math.max(1, Math.round(img.naturalWidth * k));
      c.height = Math.max(1, Math.round(img.naturalHeight * k));
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#ffffff'; // a JPEG has no transparency
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(img, 0, 0, c.width, c.height);
      let out = '';
      try { out = c.toDataURL('image/jpeg', 0.72); } catch (e) { return ''; }
      return k === 1 && /^data:image\/(png|jpeg);base64,/.test(src) && src.length < out.length ? src : out;
    }
    /** A card's HTML without what a note needs not keep: MathML (KaTeX draws it twice), data-* and ids. */
    function slimHtml(html) {
      const tpl = doc.createElement('template');
      tpl.innerHTML = cleanHtml(html, doc);
      for (const m of tpl.content.querySelectorAll('.katex-mathml')) m.remove();
      for (const el of tpl.content.querySelectorAll('*')) {
        for (const a of Array.from(el.attributes)) if (a.name.startsWith('data-') || a.name === 'id') el.removeAttribute(a.name);
      }
      const box = doc.createElement('div');
      box.append(tpl.content);
      return box.innerHTML;
    }
    /** The board as a note keeps it (see TeXglassMargin.boardHtml), pictures at most `factor` × 1.5 times their width on the board. */
    async function noteBoard(factor, from) {
      const s = from.s.filter((x) => x.p.length >= 2).map((x) => ({ c: x.c, w: x.w || PEN_W, d: pathOf(x.p) }));
      const i = [];
      for (const it of from.i) {
        const base = { k: it.k, x: it.x, y: it.y, w: it.w, t: it.t };
        if (it.k === 'img') {
          const src = await shrink(it.src, Math.max(80, Math.round(it.w * 1.5 * factor)));
          if (src) i.push({ ...base, src });
        } else i.push({ ...base, h: slimHtml(it.h) });
      }
      return { v: 1, h: from.noteH, s, i };
    }
    /** The board as a note, its pictures made smaller until it fits NOTE_MAX; null if it never does. */
    async function boardForNote() {
      // the board as it is now: what changes on screen while pictures shrink is not in this note
      const from = { ...snapshot(board), noteH: Math.ceil(Math.min(board.h, Math.max(200, bounds(board, heights()) + 24))) };
      for (const f of [1, 0.7, 0.5, 0.35, 0.25]) {
        const b = await noteBoard(f, from);
        if (JSON.stringify(b).length <= NOTE_MAX) return b;
        if (!b.i.some((it) => it.k === 'img')) break; // only pictures shrink
      }
      return null;
    }
    let notingBoard = false;
    /** The paper on screen, as the key of its board. */
    const paperKey = () => { const p = o.paper(); return p && p.key ? p.key : null; };
    async function saveAsNote(fresh) {
      if (notingBoard || !o.saveNote || !key) return;
      // The board and the paper it belongs to, as they are when Save is tapped. While
      // another paper opens, the board on screen can still be the old one: then nothing.
      const k = key, pk = paperKey();
      if (!pk || k !== 'board:' + pk) { status('The scratch pad is still opening this paper\'s board. Try again in a moment.'); return; }
      if (!board.s.length && !board.i.length) { status('The board is empty: there is nothing to save as a note.'); return; }
      notingBoard = true;
      status('Saving the board as a note…');
      try {
        const data = await boardForNote();
        if (key !== k || paperKey() !== pk) { status('Another paper opened before the board was saved, so it was not saved as a note.'); return; }
        if (!data) { status('The board is too big to keep as a note. Take a picture or card off it, or use Save image.'); return; }
        const link = NOTE_LINK + k;
        const was = fresh ? null : ls.get(link);
        const r = o.saveNote(data, was, pk);
        if (!r || r.error) { status((r && r.error) || 'The board could not be saved as a note.'); return; }
        ls.set(link, r.id);
        status(was && r.id === was ? 'The note in the margin is updated.' : 'Saved as a note in the margin, beside where you are reading.');
      } finally { notingBoard = false; }
    }

    // --- open and close --------------------------------------------------------------

    let loading = 0;
    async function load() {
      const n = ++loading;
      const p = o.paper();
      const k = 'board:' + (p && p.key ? p.key : 'untitled');
      if (k !== key) {
        if (key) {
          if (editStart) changed();
          act = null; touches.clear();
          if (!await drain() || n !== loading) return;
        }
        key = k;
        rev = null;
        history = [];
        board = emptyBoard();
        draw();
      }
      if (pending.length || saving || act || editStart) return;
      const saved = await store.get(k);
      if (n !== loading || k !== key || pending.length || saving || act || editStart) return;
      if (!saved || !Array.isArray(saved.s) || !Array.isArray(saved.i)) return;
      if ((+saved.rev || 0) === rev) return;
      rev = +saved.rev || 0;
      board = snapshot(saved);
      draw();
    }
    function open() {
      if (!panel.hidden) return true;
      panel.hidden = false;
      grip.hidden = false;
      panel.classList.toggle('tg-sp-pen', penSeen);
      doc.body.classList.add('tg-sp-open');
      o.root.addEventListener('pointermove', onRootMove);
      o.root.addEventListener('pointerup', onRootTap);
      (o.root.closest('.pane') || win).addEventListener('scroll', onRootScroll, { passive: true });
      draw();
      load();
      if (o.onToggle) o.onToggle(true);
      if (o.onLayout) o.onLayout();
      return true;
    }
    function close() {
      if (panel.hidden) return;
      drain();
      panel.hidden = true;
      grip.hidden = true;
      grab.hidden = true;
      grabbed = null;
      addMenu.open = moreMenu.open = false;
      doc.body.classList.remove('tg-sp-open');
      o.root.removeEventListener('pointermove', onRootMove);
      o.root.removeEventListener('pointerup', onRootTap);
      (o.root.closest('.pane') || win).removeEventListener('scroll', onRootScroll);
      if (o.onToggle) o.onToggle(false);
      if (o.onLayout) o.onLayout();
    }
    /** Another paper opened: its own board shows. */
    function update() { if (!panel.hidden) load(); }
    win.addEventListener('pagehide', () => { drain(); });

    return {
      open, close, update, addBlock,
      toggle() { if (panel.hidden) open(); else close(); return !panel.hidden; },
      isOpen: () => !panel.hidden,
      board: () => board,
      exportBlob: render,
      noteBoard: boardForNote,
    };
  }

  return { attach, pathOf, nearStroke, cleanHtml, bounds, W, NOTE_MAX };
});
