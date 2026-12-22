/*
 * The scratch pad: a blank board beside the paper, docked left or right, for
 * working out the details of a theorem. Write on it with a stylus (Apple
 * Pencil, a Surface pen), a finger or the mouse, in one of four colours and four thicknesses, and
 * rub out with the eraser. Pictures paste or drop onto it, and pinned results,
 * equations and paragraphs of the paper come onto it as cards with their maths
 * drawn, to write over and around.
 *
 * The board stays on this device (IndexedDB, one board per paper) and is never
 * synced. "Save image" draws it as a PNG: the share sheet on a phone or
 * tablet, a download elsewhere. "Save as a note" keeps a copy of it as a note
 * in the paper's margin (src/margin.js), kept on this device with the
 * reader's notes (left out of sync, see notes-sync.js localOnly): strokes as SVG paths, cards as their HTML (no MathML), pictures shrunk
 * to JPEG, the whole at most NOTE_MAX characters. Saving again updates that
 * note while it is there.
 *
 * Palm rejection: once a pen has touched the board, fingers only scroll it and
 * move cards, and only the pen writes (the ⋯ menu can let fingers write again).
 *
 * The eraser: the eraser end or button of a pen rubs out by itself. Safari
 * does not pass the Apple Pencil's double-tap or squeeze to web pages, so the
 * eraser button switches back to the pen you had (one tap each way, like the
 * Pencil's own setting), holding it down with a finger rubs out with the pen
 * until you let go, and E switches on a keyboard.
 *
 * Scribble to erase (on unless ⋯ → Scribble to erase is turned off): a pen
 * stroke that goes quickly back and forth over writing (isScribble) rubs out
 * the strokes under it (scribbledOut) and leaves no ink of its own; one Undo
 * brings them back. A scribble over nothing stays as drawn.
 *
 * ⋯ → Make my handwriting font… opens src/handfont.js, where each character is
 * written once in its own box and becomes a font.
 *
 * Pages: a board has one or more pages ({id, o, h} in board.p, ordered by o);
 * every stroke and item names its page (pg). Boards from before pages have no
 * board.p: they are one page, 'p0', whose strokes and items carry no pg.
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
 *   pad.add({ title, node })  // opens the pad and puts a copy of node on the page in view (Promise of true/false)
 *
 * Pure parts for tests: pathOf(points), nearStroke(stroke, x, y, r), cleanHtml(html), bounds(board),
 * normalize(board), pageRows(board, pageId), isScribble(points), scribbledOut(strokes, scribble), flatten(points).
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
  // pen thicknesses, in board units (the board is W wide); Medium is PEN_W, the width before there was a choice
  const WIDTHS = [[1.2, 'Fine'], [PEN_W, 'Medium'], [4.5, 'Thick'], [8, 'Very thick']];
  const DB = 'texglass-scratch', STORE = 'boards';
  const NOTE_MAX = 200000; // characters of a board kept as a note (notes live in localStorage)
  const NOTE_LINK = 'texglass:scratch-note:'; // + board key: the note it was last saved as
  const KEYS = { side: 'texglass:scratch-side', width: 'texglass:scratch-width', pen: 'texglass:scratch-pen', finger: 'texglass:scratch-finger', colour: 'texglass:scratch-colour', thick: 'texglass:scratch-thick', scribble: 'texglass:scratch-scribble' };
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

  /**
   * The line pathOf draws through the points, as a polyline: each quadratic
   * piece cut into straight bits that stray at most FLAT_ERR from the curve
   * (a quadratic cut into n equal steps strays at most |P0 − 2P1 + P2| / 8n²).
   * Hit tests on it match the ink on screen, not the raw pen samples, which
   * at a quick turn can lie well outside the drawn curve.
   */
  const FLAT_ERR = 0.25;
  function flatten(p) {
    if (!p || p.length < 6) return p ? p.slice() : [];
    const out = [p[0], p[1]];
    let x0 = p[0], y0 = p[1];
    for (let i = 2; i < p.length - 2; i += 2) {
      const cx = p[i], cy = p[i + 1], ex = r1((p[i] + p[i + 2]) / 2), ey = r1((p[i + 1] + p[i + 3]) / 2);
      const n = Math.max(1, Math.ceil(Math.sqrt(Math.hypot(x0 - 2 * cx + ex, y0 - 2 * cy + ey) / (8 * FLAT_ERR))));
      for (let k = 1; k <= n; k++) {
        const t = k / n, u = 1 - t;
        out.push(u * u * x0 + 2 * u * t * cx + t * t * ex, u * u * y0 + 2 * u * t * cy + t * t * ey);
      }
      x0 = ex; y0 = ey;
    }
    out.push(p[p.length - 2], p[p.length - 1]);
    return out;
  }

  // The freehand outline is implicitly closed. A stroke is picked if its
  // rendered centerline is inside or crosses the outline, even between samples.
  function lassoContains(poly, x, y) {
    let inside = false;
    for (let i = 0, j = poly.length - 2; i < poly.length; j = i, i += 2) {
      if (distanceSq(x, y, poly[j], poly[j + 1], poly[i], poly[i + 1]) < 1e-8) return true;
      if ((poly[i + 1] > y) !== (poly[j + 1] > y) &&
          x < (poly[j] - poly[i]) * (y - poly[i + 1]) / (poly[j + 1] - poly[i + 1]) + poly[i]) inside = !inside;
    }
    return inside;
  }

  function lassoHits(poly, points) {
    const p = flatten(points);
    for (let i = 0; i < p.length; i += 2) {
      if (lassoContains(poly, p[i], p[i + 1])) return true;
      if (i > 0) {
        for (let k = 0, j = poly.length - 2; k < poly.length; j = k, k += 2) {
          // The existing swept-eraser helper tests segment intersection.
          if (segmentsCross(p[i - 2], p[i - 1], p[i], p[i + 1], poly[j], poly[j + 1], poly[k], poly[k + 1])) return true;
        }
      }
    }
    return false;
  }

  function distanceSq(x, y, ax, ay, bx, by) {
    const dx = bx - ax, dy = by - ay, len = dx * dx + dy * dy;
    const t = len ? clamp(((x - ax) * dx + (y - ay) * dy) / len, 0, 1) : 0;
    return (ax + t * dx - x) ** 2 + (ay + t * dy - y) ** 2;
  }

  function segmentsCross(px, py, x, y, ax, ay, bx, by) {
    const dx = x - px, dy = y - py, ux = bx - ax, uy = by - ay;
    const det = dx * uy - dy * ux;
    if (!det) return false;
    const t = ((ax - px) * uy - (ay - py) * ux) / det;
    const u = ((ax - px) * dy - (ay - py) * dx) / det;
    return t >= 0 && t <= 1 && u >= 0 && u <= 1;
  }

  /** Whether the eraser's sweep from (px, py) to (x, y) comes within r of the stroke. */
  function nearStroke(s, x, y, r, px = x, py = y) {
    const p = s.p, reach = r + (s.w || PEN_W) / 2, reachSq = reach ** 2;
    if (p.length === 2) return distanceSq(p[0], p[1], px, py, x, y) <= reachSq;
    const left = Math.min(px, x) - reach, right = Math.max(px, x) + reach;
    const top = Math.min(py, y) - reach, bottom = Math.max(py, y) + reach;
    for (let i = 0; i + 3 < p.length; i += 2) {
      const ax = p[i], ay = p[i + 1], bx = p[i + 2], by = p[i + 3];
      if ((ax < left && bx < left) || (ax > right && bx > right) ||
          (ay < top && by < top) || (ay > bottom && by > bottom)) continue;
      if (distanceSq(x, y, ax, ay, bx, by) <= reachSq) return true;
      if (x === px && y === py) continue;
      if (distanceSq(px, py, ax, ay, bx, by) <= reachSq ||
          distanceSq(ax, ay, px, py, x, y) <= reachSq ||
          distanceSq(bx, by, px, py, x, y) <= reachSq) return true;
      // If the nearest points are both interior, the segments either cross
      // or are parallel (the endpoint checks have already covered that case).
      if (segmentsCross(px, py, x, y, ax, ay, bx, by)) return true;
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

  /**
   * Whether the points [x0, y0, x1, y1, …] are a scribble: quick strokes back
   * and forth over the same place, as when crossing something out. Along one
   * axis the line turns round at least SCRIBBLE_TURNS times, each pass going
   * most of the way across, while it moves on little along the other axis
   * (so handwriting such as "mmm" or "www", which turns as often but moves on
   * with every turn, is not one).
   */
  const SCRIBBLE_PASSES = 4, SCRIBBLE_MIN = 10;
  function isScribble(p) {
    if (!p || p.length < 2 * (SCRIBBLE_PASSES + 2)) return false;
    for (const ax of [0, 1]) {
      let lo = Infinity, hi = -Infinity, olo = Infinity, ohi = -Infinity;
      for (let i = 0; i < p.length; i += 2) {
        lo = Math.min(lo, p[i + ax]); hi = Math.max(hi, p[i + ax]);
        olo = Math.min(olo, p[i + 1 - ax]); ohi = Math.max(ohi, p[i + 1 - ax]);
      }
      const extent = hi - lo;
      if (extent < SCRIBBLE_MIN) continue;
      // the passes: runs one way along this axis, turning only after going back T
      const T = Math.max(3, extent * 0.3);
      const passes = [];
      let dir = 0, start = p[ax], peak = p[ax];
      for (let i = ax; i < p.length; i += 2) {
        const v = p[i];
        if (!dir) { if (Math.abs(v - start) >= T) { dir = Math.sign(v - start); peak = v; } continue; }
        if ((v - peak) * dir > 0) peak = v;
        else if ((peak - v) * dir >= T) { passes.push(Math.abs(peak - start)); start = peak; peak = v; dir = -dir; }
      }
      if (dir) passes.push(Math.abs(peak - start));
      const long = passes.filter((d) => d >= extent * 0.5);
      if (long.length < SCRIBBLE_PASSES || long.length < passes.length * 0.7) continue;
      const mean = long.reduce((a, b) => a + b, 0) / long.length;
      if ((ohi - olo) / passes.length <= mean * 0.2) return true;
    }
    return false;
  }

  /** How much of the segment (ax, ay)–(bx, by) lies inside the box: its length there (Liang–Barsky clipping). */
  function lengthInBox(ax, ay, bx, by, box) {
    const dx = bx - ax, dy = by - ay;
    let t0 = 0, t1 = 1;
    for (const [p, q] of [[-dx, ax - box.x0], [dx, box.x1 - ax], [-dy, ay - box.y0], [dy, box.y1 - ay]]) {
      if (!p) { if (q < 0) return 0; continue; }
      const t = q / p;
      if (p < 0) t0 = Math.max(t0, t); else t1 = Math.min(t1, t);
      if (t0 > t1) return 0;
    }
    return (t1 - t0) * Math.hypot(dx, dy);
  }

  /**
   * The strokes a scribble crosses out: those it goes over (its whole line,
   * not only its sampled points), with at least 40% of their length inside
   * the scribble's box, so a long line that a scribble only touches at one
   * end stays, however finely the pen sampled it. A dot counts when it is in
   * the box. The box is padded by at least 4 units, more for thick ink: as
   * far as the stroke's ink and the scribble's can meet. Then the scribble
   * must actually touch the stroke's ink.
   */
  function scribbledOut(strokes, sc) {
    // the lines as drawn (pathOf's curves), not the raw pen samples
    const p = flatten(sc.p), r = (sc.w || PEN_W) / 2;
    const ext = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity }; // the scribble's line, unpadded
    for (let i = 0; i < p.length; i += 2) {
      ext.x0 = Math.min(ext.x0, p[i]); ext.x1 = Math.max(ext.x1, p[i]);
      ext.y0 = Math.min(ext.y0, p[i + 1]); ext.y1 = Math.max(ext.y1, p[i + 1]);
    }
    return strokes.filter((orig) => {
      if (orig === sc) return false;
      const s = { ...orig, p: flatten(orig.p) }, q = s.p;
      // padded by at least 4, or as far as this stroke's ink and the scribble's can meet (thick pens)
      const pad = Math.max(4, (s.w || PEN_W) / 2 + r);
      const box = { x0: ext.x0 - pad, y0: ext.y0 - pad, x1: ext.x1 + pad, y1: ext.y1 + pad };
      let total = 0, inside = 0;
      for (let i = 0; i + 3 < q.length; i += 2) {
        total += Math.hypot(q[i + 2] - q[i], q[i + 3] - q[i + 1]);
        inside += lengthInBox(q[i], q[i + 1], q[i + 2], q[i + 3], box);
      }
      if (total > 0 ? inside < total * 0.4 : !(q[0] >= box.x0 && q[0] <= box.x1 && q[1] >= box.y0 && q[1] <= box.y1)) return false;
      if (p.length === 2) return nearStroke(s, p[0], p[1], r);
      // every segment of the scribble, swept as a whole
      for (let i = 0; i + 3 < p.length; i += 2) if (nearStroke(s, p[i + 2], p[i + 3], r, p[i], p[i + 1])) return true;
      return false;
    });
  }

  const FIRST_PAGE = 'p0';
  /** A board as stored, with its list of pages (old boards: one page, 'p0'). */
  function normalize(b) {
    const out = b && Array.isArray(b.s) && Array.isArray(b.i) ? { ...b } : { v: 1, h: START_H, s: [], i: [] };
    if (!Array.isArray(out.p) || !out.p.length) out.p = [{ id: FIRST_PAGE, o: 0, h: +out.h || START_H }];
    return out;
  }
  /** The board's pages in order. */
  const pageList = (b) => b.p.slice().sort((x, y) => (x.o - y.o) || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
  /** The page a stroke or item is on: its own, or the first page if that one has gone (or it has none). */
  function pageOf(b, row, list) {
    const pages = list || pageList(b);
    return row.pg && pages.some((x) => x.id === row.pg) ? row.pg : pages[0].id;
  }
  /** The strokes and items on one page, as { s, i }. */
  function pageRows(b, id) {
    const list = pageList(b);
    return { s: b.s.filter((r) => pageOf(b, r, list) === id), i: b.i.filter((r) => pageOf(b, r, list) === id) };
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
    const rawLs = {
      get(k) { try { return win.localStorage.getItem(k); } catch (e) { return null; } },
      set(k, v) { try { if (v == null) win.localStorage.removeItem(k); else win.localStorage.setItem(k, String(v)); } catch (e) { /* not kept */ } },
    };
    // the pad's side and width are kept per kind of screen (src/screenprefs.js)
    const ls = win.TeXglassScreenPrefs ? win.TeXglassScreenPrefs.wrap(rawLs, win) : rawLs;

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
          '<button type="button" class="tg-sp-eraser" data-sp-colour="eraser" role="radio" aria-checked="false" aria-label="Eraser" title="Eraser: rub over a stroke to remove it. Tap again for the pen you had; hold it with a finger to rub out with the pen until you let go (E)">' +
            '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8.5 19.5h11M4.6 14.9l8.8-8.8a2 2 0 0 1 2.8 0l2.7 2.7a2 2 0 0 1 0 2.8l-7.7 7.7a2 2 0 0 1-1.4.6H9.4a2 2 0 0 1-1.4-.6l-3.4-3.4a.7.7 0 0 1 0-1Z M9 10.5l5.5 5.5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round"/></svg></button>' +
        '</div>' +
        '<details class="tg-sp-thick"><summary class="tg-sp-icon" aria-label="Pen thickness" title="Pen thickness"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 16c3-7 6-7 8-3s5 4 8-3" fill="none" stroke="currentColor" stroke-linecap="round"/></svg></summary>' +
          '<div class="tg-sp-menu" role="radiogroup" aria-label="Pen thickness">' +
          WIDTHS.map(([w, name]) => '<button type="button" role="radio" aria-checked="false" data-sp-thick="' + w + '"><svg viewBox="0 0 48 16" aria-hidden="true"><path d="M4 8h40" stroke="currentColor" stroke-linecap="round" stroke-width="' + w + '"/></svg>' + name + '</button>').join('') +
          '</div></details>' +
        '<button type="button" class="tg-sp-icon" data-sp="lasso" aria-label="Lasso select" aria-pressed="false" title="Lasso select: circle ink or cards, then drag them together"><svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M7 17c-4-1-5-4-4-7 1-4 6-7 11-6 5 1 8 4 7 8-1 4-5 6-10 6-4 0-6-1-6-3 0-3 6-3 6 1 0 2-2 5-5 5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg></button>' +
        '<button type="button" class="tg-sp-icon" data-sp="undo" aria-label="Undo" title="Undo (Ctrl+Z)" disabled>↶</button>' +
        '<details class="tg-sp-add"><summary title="Add a pinned item, a picture or text from the clipboard">+ Add</summary><div class="tg-sp-menu" role="menu"></div></details>' +
        '<button type="button" class="tg-sp-icon" data-sp="export" aria-label="Save image" title="Save image: the board as a picture (PNG), to share from a phone or tablet or download on a computer">' +
          '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.5v11M7.5 10l4.5 4.5 4.5-4.5M4.5 15.5v3a1.5 1.5 0 0 0 1.5 1.5h12a1.5 1.5 0 0 0 1.5-1.5v-3" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg></button>' +
        (o.saveNote ? '<button type="button" class="tg-sp-icon" data-sp="note" aria-label="Save as a note" title="Save as a note: keep the page on screen in the paper\'s margin, beside where you are reading. Saving the page again updates its note.">' +
          '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 3.5h14v10l-5.5 6.5H5z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M13.5 20v-6.5H19" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M8.5 8.5h7M8.5 12h3" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg></button>' : '') +
        '<details class="tg-sp-more"><summary class="tg-sp-icon" aria-label="More scratch pad options" title="More">⋯</summary><div class="tg-sp-menu" role="menu">' +
          '<button type="button" role="menuitem" data-sp="side"></button>' +
          '<label class="tg-sp-finger"><input type="checkbox" data-sp="finger"> Fingers write too</label>' +
          '<label class="tg-sp-check" title="Go quickly back and forth over writing to rub it out, as when crossing something out. Undo brings it back."><input type="checkbox" data-sp="scribble"> Scribble to erase</label>' +
          '<button type="button" role="menuitem" data-sp="export-all" hidden>Save all pages as images</button>' +
          (o.saveNote ? '<button type="button" role="menuitem" data-sp="note-new">Save as a new note</button>' : '') +
          '<button type="button" role="menuitem" data-sp="clear">Clear this page</button>' +
          (win.TeXglassHandFont ? '<button type="button" role="menuitem" data-sp="hand-font" title="Write each letter once and get a font of your handwriting, to download or to use for the handwritten look">Make my handwriting font…</button>' +
            '<button type="button" role="menuitem" data-sp="hand-font-file" title="Use a font file you have (.ttf, .otf, .woff, .woff2) for the handwritten look; it stays in this browser and is not synced">Load a font file…</button>' : '') +
          '<p class="tg-sp-about">The scratch pad stays on this device: it is not synced, and neither are boards saved as notes. Save it as an image to keep or share it.</p>' +
        '</div></details>' +
        '<button type="button" class="tg-sp-close" data-sp="close" aria-label="Close the scratch pad" title="Close the scratch pad">×</button>' +
      '</div>' +
      '<div class="tg-sp-scroll"><div class="tg-sp-sizer"><div class="tg-sp-board">' +
        '<div class="tg-sp-items"></div><svg class="tg-sp-ink" xmlns="http://www.w3.org/2000/svg"></svg>' +
        '<svg class="tg-sp-lasso-layer" aria-hidden="true"><path class="tg-sp-lasso-loop"></path><rect class="tg-sp-lasso-box" visibility="hidden"></rect></svg>' +
        '<p class="tg-sp-empty">Write here with a pen, finger or mouse. Tap <strong>+ Add</strong> for pinned results and pictures, or a block of the paper and <strong>To scratch pad</strong>.</p>' +
      '</div></div></div>' +
      '<div class="tg-sp-pages" role="group" aria-label="Pages">' +
        '<button type="button" class="tg-sp-icon" data-sp="prev" aria-label="Previous page" title="Previous page">‹</button>' +
        '<span class="tg-sp-pageno"></span>' +
        '<button type="button" class="tg-sp-icon" data-sp="next" aria-label="Next page" title="Next page">›</button>' +
        '<button type="button" data-sp="add-page" title="Add a blank page after this one">+ Page</button>' +
        '<button type="button" data-sp="del-page" title="Delete this page (Undo brings it back)">Delete page</button>' +
      '</div>' +
      '<p class="tg-sp-status" role="status" aria-live="polite"></p>' +
      '<input type="file" accept="image/*" multiple hidden class="tg-sp-file">';
    const scroller = panel.querySelector('.tg-sp-scroll');
    const sizer = panel.querySelector('.tg-sp-sizer');
    const boardEl = panel.querySelector('.tg-sp-board');
    const itemsEl = panel.querySelector('.tg-sp-items');
    const ink = panel.querySelector('.tg-sp-ink');
    const lassoButton = panel.querySelector('[data-sp="lasso"]');
    const lassoLayer = panel.querySelector('.tg-sp-lasso-layer');
    const lassoLoop = lassoLayer.querySelector('path');
    const lassoBox = lassoLayer.querySelector('rect');
    let lassoOn = false, selection = [], selectionBox = null;
    const statusEl = panel.querySelector('.tg-sp-status');
    const fileInput = panel.querySelector('.tg-sp-file');
    const addMenu = panel.querySelector('.tg-sp-add');
    const moreMenu = panel.querySelector('.tg-sp-more');
    const thickMenu = panel.querySelector('.tg-sp-thick');
    const pageNo = panel.querySelector('.tg-sp-pageno');
    const delPageBtn = panel.querySelector('[data-sp="del-page"]');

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
    let board = normalize(null);
    let key = null;
    let cur = FIRST_PAGE; // the page on screen
    let curIndex = 0;
    let colour = COLOURS.some(([c]) => c === ls.get(KEYS.colour)) || ls.get(KEYS.colour) === 'eraser' ? ls.get(KEYS.colour) : 'ink';
    let lastPen = colour === 'eraser' ? 'ink' : colour; // the pen the eraser button switches back to
    // the pen's thickness, kept on this device; anything not offered falls back to Medium
    let penW = WIDTHS.some(([w]) => String(w) === ls.get(KEYS.thick)) ? +ls.get(KEYS.thick) : PEN_W;
    let holdErase = false; // a finger holds the eraser button down: the pen rubs out
    let penSeen = ls.get(KEYS.pen) === '1';
    let fingerWrites = ls.get(KEYS.finger) === '1';
    let scribbleErases = ls.get(KEYS.scribble) !== '0'; // on unless turned off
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
      if (lassoOn) setLasso(false);
      colour = c;
      if (c !== 'eraser') lastPen = c;
      ls.set(KEYS.colour, c);
      for (const b of panel.querySelectorAll('[data-sp-colour]')) b.setAttribute('aria-checked', String(b.dataset.spColour === c));
      thickMenu.querySelector('summary svg').setAttribute('class', 'tg-sp-c-' + lastPen); // the thickness button shows the pen's colour
      showErasing();
    }
    function setThick(w) {
      penW = w;
      ls.set(KEYS.thick, w === PEN_W ? null : String(w));
      for (const b of thickMenu.querySelectorAll('[data-sp-thick]')) {
        b.setAttribute('aria-checked', String(+b.dataset.spThick === w));
        b.tabIndex = +b.dataset.spThick === w ? 0 : -1; // one stop in the radio group; arrows move within it
      }
      const name = WIDTHS.find(([x]) => x === w)[1];
      const sum = thickMenu.querySelector('summary');
      sum.setAttribute('aria-label', 'Pen thickness: ' + name);
      sum.title = 'Pen thickness: ' + name;
      // the icon is drawn as thick as the pen (at 24 units, a little thicker than on the board so Fine still shows)
      sum.querySelector('path').setAttribute('stroke-width', String(r1(1 + w * 0.6)));
    }
    setThick(penW);
    function showErasing() {
      boardEl.classList.toggle('tg-sp-erasing', colour === 'eraser' || holdErase);
      panel.querySelector('.tg-sp-eraser').classList.toggle('tg-sp-held', holdErase);
    }
    /** The eraser button, or E: the eraser, and again back to the pen you had. */
    const toggleEraser = () => setColour(colour === 'eraser' ? lastPen : 'eraser');
    setColour(colour);
    function setFinger(on) {
      fingerWrites = on;
      ls.set(KEYS.finger, on ? '1' : null);
      panel.querySelector('[data-sp="finger"]').checked = on;
    }
    setFinger(fingerWrites);
    function setScribble(on) {
      scribbleErases = on;
      ls.set(KEYS.scribble, on ? null : '0');
      panel.querySelector('[data-sp="scribble"]').checked = on;
    }
    setScribble(scribbleErases);
    const fingersWrite = () => fingerWrites || !penSeen;

    // --- drawing the board ----------------------------------------------------

    // --- pages ----------------------------------------------------------------------

    const pages = () => pageList(board);
    /** The page on screen; if it went (deleted here or in another tab), the one now in its place. */
    function page() {
      const list = pages();
      let pg = list.find((x) => x.id === cur);
      if (!pg) pg = list[Math.min(curIndex, list.length - 1)];
      cur = pg.id;
      curIndex = list.indexOf(pg);
      return pg;
    }
    /** A test for "on the page on screen", for filtering many rows. */
    const onPageTest = () => { const id = page().id, list = pages(); return (row) => pageOf(board, row, list) === id; };
    const pageStrokes = () => board.s.filter(onPageTest());
    const pageItems = () => board.i.filter(onPageTest());
    function showPages() {
      const list = pages(), n = list.length, at = list.indexOf(page()) + 1;
      pageNo.textContent = 'Page ' + at + ' of ' + n;
      panel.querySelector('[data-sp="prev"]').disabled = at <= 1;
      panel.querySelector('[data-sp="next"]').disabled = at >= n;
      delPageBtn.disabled = n <= 1;
      panel.querySelector('[data-sp="export-all"]').hidden = n <= 1;
      disarmDelete();
    }
    function goPage(id, quiet, forExport) {
      if (act || editStart || (exporting && !forExport)) return false;
      const list = pages();
      const pg = list.find((x) => x.id === id);
      if (!pg) return false;
      cur = pg.id;
      curIndex = list.indexOf(pg);
      scroller.scrollTop = 0;
      draw();
      if (!quiet) status('');
      return true;
    }
    function stepPage(d) {
      const list = pages(), i = list.indexOf(page()) + d;
      if (i >= 0 && i < list.length) goPage(list[i].id);
    }
    function addPage() {
      if (act || editStart || exporting) return;
      const list = pages(), here = list.indexOf(page());
      const next = list[here + 1];
      const o = next ? (list[here].o + next.o) / 2 : list[here].o + 1;
      remember();
      const pg = { id: newId(), o, h: START_H };
      board.p = [...board.p, pg];
      changed();
      goPage(pg.id, true);
      status('Page ' + (here + 2) + ' added.');
    }
    let deleteArmed = 0;
    function disarmDelete() {
      clearTimeout(deleteArmed);
      deleteArmed = 0;
      delPageBtn.textContent = 'Delete page';
      delPageBtn.classList.remove('tg-sp-confirm');
    }
    function deletePage() {
      if (act || editStart || exporting) return;
      const list = pages();
      if (list.length <= 1) return;
      const pg = page(), at = list.indexOf(pg) + 1;
      const hasWork = pageStrokes().length || pageItems().length;
      // a page with work on it asks once more, on the button itself
      if (hasWork && !deleteArmed) {
        delPageBtn.textContent = 'Delete page ' + at + '?';
        delPageBtn.classList.add('tg-sp-confirm');
        deleteArmed = setTimeout(disarmDelete, 4000);
        return;
      }
      disarmDelete();
      remember();
      { const on = onPageTest(); board.s = board.s.filter((r) => !on(r)); board.i = board.i.filter((r) => !on(r)); }
      board.p = board.p.filter((x) => x.id !== pg.id);
      curIndex = Math.max(0, at - 2);
      changed();
      draw();
      statusEl.innerHTML = 'Page ' + at + ' deleted. <button type="button" data-sp="undo-status">Undo</button>';
    }

    function fit() {
      const w = scroller.clientWidth;
      const h = page().h;
      scale = w > 0 ? w / W : 1;
      boardEl.style.transform = 'scale(' + scale + ')';
      boardEl.style.height = h + 'px';
      sizer.style.height = h * scale + 'px';
      ink.setAttribute('viewBox', '0 0 ' + W + ' ' + h);
      ink.setAttribute('width', W);
      ink.setAttribute('height', h);
      lassoLayer.setAttribute('width', W);
      lassoLayer.setAttribute('height', h);
    }
    function strokeEl(s) {
      const p = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
      p.setAttribute('d', pathOf(s.p));
      p.setAttribute('class', 'tg-sp-c-' + s.c);
      p.setAttribute('stroke-width', s.w || PEN_W);
      return p;
    }
    function drawInk() {
      ink.replaceChildren(...pageStrokes().map(strokeEl));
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
      itemsEl.replaceChildren(...pageItems().map(itemEl));
    }
    const showEmpty = () => { panel.querySelector('.tg-sp-empty').hidden = !!(pageStrokes().length || pageItems().length) || pages().length > 1; };
    function draw() {
      clearSelection();
      fit();
      drawInk();
      drawItems();
      showEmpty();
      showPages();
      panel.querySelector('[data-sp="undo"]').disabled = !history.length;
    }
    const heights = () => new Map(Array.from(itemsEl.children).map((el) => [el.dataset.id, el.offsetHeight]));
    function grow() {
      const pg = page();
      const need = bounds({ s: pageStrokes(), i: pageItems() }, heights()) + 300;
      if (need > pg.h) {
        const h = Math.ceil(need / GROW) * GROW + START_H - GROW;
        board.p = board.p.map((x) => (x.id === pg.id ? { ...x, h } : x));
        if (pg.id === FIRST_PAGE) board.h = Math.max(board.h || 0, h);
        fit();
      }
    }

    // --- keeping it -------------------------------------------------------------

    const emptyBoard = () => normalize(null);
    const sigS = (x) => x.id || JSON.stringify(x.p); // old boards have no stroke IDs
    const rowKey = (kind, row) => kind === 's' ? sigS(row) : row.id;
    const snapshot = (b) => { const n = normalize(b); return { ...n, s: n.s.map((x) => ({ ...x, p: x.p.slice() })), i: n.i.map((x) => ({ ...x })), p: n.p.map((x) => ({ ...x })) }; };
    const KINDS = ['s', 'i', 'p'];
    const equal = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);
    // Capture only the objects/fields this action changed. No save or Undo
    // writes a copy of unrelated work from an older view of the board.
    function difference(before, after) {
      const changes = [];
      for (const kind of KINDS) {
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
      for (const kind of KINDS) {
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
      if (act || editStart || exporting) return;
      const last = history.pop();
      if (!last) return;
      const inverse = last.map((c) => ({ ...c, from: c.to, to: c.from, undo: true }));
      board = normalize(applyChanges(board, inverse));
      // show the page that changed back, if it is not the one on screen
      const list = pages();
      const there = inverse.map((c) => {
        const row = c.to || c.from;
        return c.kind === 'p' ? (c.to ? row.id : null) : pageOf(board, row, list);
      }).find((id) => id && list.some((x) => x.id === id));
      if (there && there !== cur) { cur = there; curIndex = list.findIndex((x) => x.id === there); scroller.scrollTop = 0; }
      draw();
      status('');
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
            const theirs = normalize(stored);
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
              (board.h !== out.h || !equal(board.s, out.s) || !equal(board.i, out.i) || !equal(board.p, out.p))) {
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
      showEmpty();
      panel.querySelector('[data-sp="undo"]').disabled = !history.length;
    }

    // --- lasso ------------------------------------------------------------------
    function clearSelection() {
      for (const { el, kind } of selection) {
        el.classList.remove('tg-sp-selected');
        if (kind === 's') el.removeAttribute('transform');
        else el.style.transform = '';
      }
      selection = [];
      selectionBox = null;
      lassoLoop.removeAttribute('d');
      lassoBox.setAttribute('visibility', 'hidden');
    }
    function setLasso(on) {
      if (act?.lasso) { act = null; touches.clear(); }
      clearSelection();
      lassoOn = on;
      lassoButton.setAttribute('aria-pressed', String(on));
      boardEl.classList.toggle('tg-sp-lasso-on', on);
      status(on ? 'Circle handwriting or the center of a card, then drag the selection.' : '');
    }
    function showLassoBox(dx = 0, dy = 0) {
      if (!selectionBox) return;
      const { x, y, w, h } = selectionBox;
      for (const [name, value] of Object.entries({ x: x + dx, y: y + dy, width: w, height: h })) lassoBox.setAttribute(name, value);
      lassoBox.setAttribute('visibility', 'visible');
    }
    function selectLasso(poly) {
      clearSelection();
      if (poly.length < 6) { status('Circle handwriting or a card to select it.'); return; }
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      const include = (x, y) => {
        minX = Math.min(minX, x); minY = Math.min(minY, y);
        maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
      };
      let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
      for (let i = 0; i < poly.length; i += 2) {
        left = Math.min(left, poly[i]); top = Math.min(top, poly[i + 1]);
        right = Math.max(right, poly[i]); bottom = Math.max(bottom, poly[i + 1]);
      }
      pageStrokes().forEach((row, i) => {
        // The smoothed path stays inside its control-point bounds.
        let l = Infinity, t = Infinity, rightmost = -Infinity, b = -Infinity;
        for (let j = 0; j < row.p.length; j += 2) {
          l = Math.min(l, row.p[j]); t = Math.min(t, row.p[j + 1]);
          rightmost = Math.max(rightmost, row.p[j]); b = Math.max(b, row.p[j + 1]);
        }
        if (rightmost < left || l > right || b < top || t > bottom || !lassoHits(poly, row.p)) return;
        const el = ink.children[i], r = (row.w || PEN_W) / 2;
        selection.push({ row, el, kind: 's' });
        for (let j = 0; j < row.p.length; j += 2) {
          include(row.p[j] - r, row.p[j + 1] - r);
          include(row.p[j] + r, row.p[j + 1] + r);
        }
      });
      pageItems().forEach((row, i) => {
        const el = itemsEl.children[i];
        if (!lassoContains(poly, row.x + row.w / 2, row.y + el.offsetHeight / 2)) return;
        selection.push({ row, el, kind: 'i' });
        include(row.x, row.y);
        include(row.x + row.w, row.y + el.offsetHeight);
      });
      if (!selection.length) { status('Nothing selected. Circle handwriting or the center of a card.'); return; }
      for (const { el } of selection) el.classList.add('tg-sp-selected');
      const pad = 8;
      selectionBox = { x: minX - pad, y: minY - pad, w: maxX - minX + 2 * pad, h: maxY - minY + 2 * pad };
      showLassoBox();
      status(selection.length + ' selected. Drag inside the outline to move together.');
    }
    function lassoDelta(x, y) {
      const box = selectionBox;
      // Keep a usable part of a wide group on the page. Y can grow the page.
      const left = box.w <= W ? -box.x : 24 - (box.x + box.w);
      const right = box.w <= W ? W - (box.x + box.w) : W - 24 - box.x;
      return { x: r1(clamp(x, Math.min(0, left), Math.max(0, right))),
        y: r1(Math.max(Math.min(0, 8 - box.y), y)) };
    }
    function previewLasso(x, y) {
      for (const { el, kind } of selection) {
        if (kind === 's') el.setAttribute('transform', 'translate(' + x + ' ' + y + ')');
        else el.style.transform = 'translate(' + x + 'px,' + y + 'px)';
      }
      showLassoBox(x, y);
    }
    function commitLasso(dx, dy) {
      previewLasso(0, 0);
      if (!dx && !dy) return;
      remember();
      for (const { row, el, kind } of selection) {
        if (kind === 's') {
          if (!row.id) row.id = newId(); // legacy strokes used their coordinates as their identity
          row.p = row.p.map((n, i) => r1(n + (i % 2 ? dy : dx)));
          el.setAttribute('d', pathOf(row.p));
        } else {
          row.x = r1(row.x + dx); row.y = r1(row.y + dy);
          el.style.left = row.x + 'px'; el.style.top = row.y + 'px';
        }
      }
      selectionBox.x += dx;
      selectionBox.y += dy;
      showLassoBox();
      changed();
      status('Selection moved. Undo moves it back.');
    }
    function cancelLassoGesture() {
      if (!act?.lasso) return;
      lassoLoop.removeAttribute('d');
      if (selectionBox) previewLasso(0, 0);
    }

    // --- pointer: writing, rubbing out, scrolling, moving cards ------------------

    function point(e) {
      const r = boardEl.getBoundingClientRect();
      return { x: r1((e.clientX - r.left) / scale), y: r1((e.clientY - r.top) / scale) };
    }
    let act = null; // what the pointer is doing now
    const touches = new Map();
    boardEl.addEventListener('pointerdown', (e) => {
      let item = e.target.closest('.tg-sp-item');
      if (e.target.closest('.tg-sp-x')) return;
      if (e.button > 0 && e.button !== 5) return;
      if (exporting) { e.preventDefault(); return; } // the board holds still while it is drawn as a picture
      if (statusEl.textContent === SCRIBBLED) status('');
      // While the pen (or the mouse) writes, rubs out or moves a card, other
      // contacts are a resting hand: ignored until it lifts.
      if (act && !act.scroll && act.type !== 'touch') return;
      if (e.pointerType === 'pen') {
        if (!penSeen) { penSeen = true; ls.set(KEYS.pen, '1'); panel.classList.add('tg-sp-pen'); }
        // A palm can land before the tip. Undo its unfinished drawing,
        // erasing or card drag rather than folding it into the pen's edit.
        if (act && act.type === 'touch' && editStart) {
          board = normalize(editStart);
          editStart = null;
          draw();
          const id = item?.dataset.id;
          if (id) item = Array.from(itemsEl.children).find((el) => el.dataset.id === id);
        }
        cancelLassoGesture();
        act = null;
        touches.clear();
      } else if (act?.type === 'touch' && e.pointerType !== 'touch') {
        return;
      }
      if (e.pointerType === 'touch') touches.set(e.pointerId, e.clientY);
      // two fingers: scroll the board, whatever the first one started
      if (e.pointerType === 'touch' && touches.size > 1) {
        cancelLassoGesture();
        if (editStart && act && !act.stroke) changed();
        if (act && act.stroke) { board.s = board.s.filter((x) => x !== act.stroke); act.el.remove(); editStart = null; }
        act = { scroll: true, y: avgY(), top: scroller.scrollTop };
        return;
      }
      if (lassoOn && e.button !== 5 && !(e.buttons & 32) && !holdErase) {
        e.preventDefault();
        boardEl.setPointerCapture(e.pointerId);
        const at = point(e), box = selectionBox;
        const moving = box && at.x >= box.x && at.x <= box.x + box.w && at.y >= box.y && at.y <= box.y + box.h;
        if (!moving) clearSelection();
        act = { id: e.pointerId, type: e.pointerType, lasso: moving ? 'move' : 'draw',
          from: at, poly: [at.x, at.y], dx: 0, dy: 0 };
        return;
      }
      if (lassoOn) setLasso(false);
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
      // the eraser tool, a finger holding the eraser button, or a pen's own eraser end or button
      const own = colour === 'eraser' || e.button === 5 || (e.buttons & 32);
      remember();
      if (own || holdErase) {
        // byHold: rubbing out only while the finger holds the eraser button
        act = { id: e.pointerId, type: e.pointerType, erase: true, byHold: !own, last: at };
        eraseAt(at);
        return;
      }
      const s = { id: newId(), pg: page().id, c: colour, w: penW, p: [at.x, at.y] };
      board.s.push(s);
      const el = strokeEl(s);
      ink.append(el);
      act = { id: e.pointerId, type: e.pointerType, stroke: s, el };
    });
    const avgY = () => { let t = 0; for (const y of touches.values()) t += y; return t / touches.size; };
    function eraseAt(at, from = at) {
      const before = board.s.length;
      const here = page().id, list = pages();
      board.s = board.s.filter((s) => pageOf(board, s, list) !== here || !nearStroke(s, at.x, at.y, ERASE_R, from.x, from.y));
      if (board.s.length !== before) drawInk();
    }
    function movePointer(e) {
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
      if (act.lasso) {
        const at = point(e);
        if (act.lasso === 'move') {
          const delta = lassoDelta(at.x - act.from.x, at.y - act.from.y);
          act.dx = delta.x; act.dy = delta.y;
          previewLasso(act.dx, act.dy);
        } else {
          const p = act.poly;
          if (Math.hypot(p[p.length - 2] - at.x, p[p.length - 1] - at.y) >= 2) p.push(at.x, at.y);
          lassoLoop.setAttribute('d', 'M' + p.join(' ') + 'Z');
        }
        return;
      }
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
        if (act.erase) { eraseAt(at, act.last); act.last = at; continue; }
        if (!act.stroke) break; // a hold-to-erase that ended: nothing more until the pen lifts
        const p = act.stroke.p;
        if (Math.hypot(p[p.length - 2] - at.x, p[p.length - 1] - at.y) < 0.8) continue;
        p.push(at.x, at.y);
      }
      if (act.stroke) act.el.setAttribute('d', pathOf(act.stroke.p));
    }
    boardEl.addEventListener('pointermove', movePointer);
    function endPointer(e) {
      const wasTouch = touches.delete(e.pointerId);
      if (!act) return;
      const was = act;
      if (!was.scroll && e.pointerId !== was.id) return; // the hand lifted; the pen carries on
      if (was.scroll) {
        if (wasTouch) act = touches.size ? { scroll: true, y: avgY(), top: scroller.scrollTop } : null;
        return;
      }
      // On quick flicks the lift can be the only sample after pointerdown.
      // Cancellation/capture loss do not carry a usable final position.
      if (e.type === 'pointerup' && (was.stroke || was.erase || was.lasso)) movePointer(e);
      if (was.lasso) {
        if (e.type !== 'pointerup') cancelLassoGesture();
        act = null;
        if (e.type === 'pointerup') {
          if (was.lasso === 'draw') selectLasso(was.poly);
          else commitLasso(was.dx, was.dy);
        }
        return;
      }
      act = null;
      if (was.endsHold) { holdErase = false; showErasing(); }
      if (was.item) {
        was.el.classList.remove('tg-sp-moving');
        changed();
        return;
      }
      if (was.stroke && e.type === 'pointerup') scribbleOut(was.stroke);
      changed();
    }
    const SCRIBBLED = 'Scribbled out. Undo brings it back.';
    /** A scribble over writing rubs it out and leaves no ink; over nothing it stays. */
    function scribbleOut(sc) {
      if (!scribbleErases || !isScribble(sc.p)) return;
      const here = page().id, list = pages();
      const gone = new Set(scribbledOut(board.s.filter((s) => s !== sc && pageOf(board, s, list) === here), sc));
      if (!gone.size) return;
      board.s = board.s.filter((s) => s !== sc && !gone.has(s));
      drawInk();
      status(SCRIBBLED);
    }
    boardEl.addEventListener('pointerup', endPointer);
    boardEl.addEventListener('pointercancel', endPointer);
    boardEl.addEventListener('lostpointercapture', endPointer);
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
        for (const it of pageItems()) {
          if (it === self) continue;
          const ih = hs.get(it.id) || 80;
          if (y < it.y + ih + 10 && y + h > it.y - 10) { y = it.y + ih + 14; moved = true; }
        }
      }
      return y;
    }
    function viewTop() { return Math.max(0, scroller.scrollTop / scale); }
    /**
     * Put an item on the board: on `dest` ({ key, pg }: the paper's board and
     * page on screen when the paste or picture began), or the page on screen.
     * An item for a page that was turned away from goes there, below what is
     * on it; one for a page deleted meanwhile, or for another paper's board,
     * is not added. Returns its element, true (added to another page) or null
     * (not added).
     */
    const here = () => ({ key, pg: page().id });
    function addItem(it, at, dest) {
      if (dest && dest.key !== key) { status('Not added: another paper was opened before it was ready.'); return null; }
      const pg = (dest && dest.pg) || page().id;
      const list = pages();
      if (!list.some((x) => x.id === pg)) { status('Not added: the page it was for has been deleted.'); return null; }
      if (pg !== page().id) {
        remember();
        it.id = newId();
        it.pg = pg;
        it.x = at ? r1(clamp(at.x - 20, 0, W - 80)) : 20;
        it.y = at ? r1(Math.max(0, at.y - 12)) : r1(pageRows(board, pg).s.length || pageRows(board, pg).i.length ? bounds(pageRows(board, pg)) + 20 : 0);
        board.i.push(it);
        const need = it.y + 600;
        board.p = board.p.map((x) => (x.id === pg && need > x.h ? { ...x, h: Math.ceil(need / GROW) * GROW + START_H - GROW } : x));
        changed();
        status('Added to page ' + (list.findIndex((x) => x.id === pg) + 1) + '.');
        return true;
      }
      remember();
      it.id = newId();
      it.pg = pg;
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
    /**
     * Pictures in a copied block as data: URLs. The viewer shows a paper's
     * figures from blob: URLs that are revoked when another paper opens and are
     * gone after a reload, so a card that kept them would show broken pictures.
     * Large ones are made no wider than 1400px; one that cannot be read is
     * left as it was (an http(s) picture still loads from where it is).
     */
    async function durableImages(node) {
      const imgs = Array.from(node.querySelectorAll('img')).filter((im) => /^blob:/i.test(im.getAttribute('src') || ''));
      await Promise.all(imgs.map(async (im) => {
        const src = im.getAttribute('src');
        let blob = null;
        try { blob = await (await win.fetch(src)).blob(); } catch (e) { return; }
        if (!blob || !blob.size) return;
        const asData = (b) => new Promise((res) => {
          const r = new win.FileReader();
          r.onload = () => res(String(r.result || ''));
          r.onerror = () => res('');
          r.readAsDataURL(b);
        });
        let out = '';
        if (/svg/.test(blob.type) || blob.size <= 300000) out = await asData(blob);
        else {
          const img = await loadImage(win, src);
          if (img && img.naturalWidth) {
            const k = Math.min(1, 1400 / Math.max(img.naturalWidth, img.naturalHeight));
            const c = doc.createElement('canvas');
            c.width = Math.max(1, Math.round(img.naturalWidth * k));
            c.height = Math.max(1, Math.round(img.naturalHeight * k));
            const ctx = c.getContext('2d');
            const png = /png|gif/.test(blob.type);
            if (!png) { ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, c.width, c.height); }
            ctx.drawImage(img, 0, 0, c.width, c.height);
            try { out = c.toDataURL(png ? 'image/png' : 'image/jpeg', 0.88); } catch (e) { out = ''; }
          }
          if (!out) out = await asData(blob);
        }
        if (/^data:image\//.test(out)) { im.setAttribute('src', out); im.removeAttribute('srcset'); }
      }));
    }
    function addCard(c, at, dest) {
      if (!c || !c.node) return false;
      const copy = c.node.cloneNode(true);
      const box = doc.createElement('div');
      box.append(copy);
      if (o.prepare) o.prepare(box);
      cleanNode(box);
      const html = box.innerHTML;
      if (!html.trim()) return false;
      if (addItem({ k: 'card', t: String(c.title || '').slice(0, 120), h: html, w: W - 40 }, at, dest) instanceof win.Element) status('Added ' + (c.title || 'a card') + '.');
      return true;
    }
    function addText(text, at, dest) {
      const t = String(text || '').trim();
      if (!t) return false;
      const html = o.textHtml ? o.textHtml(t) : esc(t).replace(/\n/g, '<br>');
      addItem({ k: 'card', t: 'Text', h: '<p>' + html + '</p>', w: W - 120 }, at, dest);
      return true;
    }
    /** A picture, made no wider than 1400px so the board stays small. */
    function addImage(blob, at, dest) {
      if (!blob || !/^image\//.test(blob.type)) return Promise.resolve(false);
      dest = dest || here(); // reading the picture takes a moment: it goes to the paper and page it was meant for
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
          const added = addItem({ k: 'img', t: 'Picture', src, w: r1(w) }, at, dest);
          if (added instanceof win.Element) status('Picture added.');
          res(!!added);
        };
        img.onerror = () => { URL.revokeObjectURL(url); status('That picture could not be read.'); res(false); };
        img.src = url;
      });
    }
    async function pasteFromClipboard() {
      const clip = win.navigator.clipboard;
      if (!clip) { status('Press Ctrl+V (⌘V) to paste.'); return; }
      const dest = here(); // the paper and page on screen now, whatever is on screen when the clipboard answers
      try {
        if (clip.read) {
          const items = await clip.read();
          for (const item of items) {
            const type = item.types.find((t) => t.startsWith('image/'));
            if (type) { await addImage(await item.getType(type), null, dest); return; }
          }
          for (const item of items) {
            if (item.types.includes('text/plain')) { addText(await (await item.getType('text/plain')).text(), null, dest); return; }
          }
          status('The clipboard has no picture or text.');
          return;
        }
        if (clip.readText) { if (!addText(await clip.readText(), null, dest)) status('The clipboard is empty.'); }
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
      if (dragging) { const d = dragging; dragging = null; add(o.block(d), at); return; }
      const files = Array.from(e.dataTransfer.files || []).filter((f) => /^image\//.test(f.type));
      if (files.length) { files.forEach((f) => addImage(f, at)); return; }
      addText(e.dataTransfer.getData('text/plain'), at);
    });
    let fileDest = null; // the page on screen when the picture was asked for
    fileInput.addEventListener('change', () => {
      for (const f of Array.from(fileInput.files || [])) addImage(f, null, fileDest);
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
    const menus = [addMenu, moreMenu, thickMenu];
    const closeMenus = (but) => { for (const m of menus) if (m !== but) m.open = false; };
    // A choice closes its menu; the focus goes back to the menu's button, not to the
    // page (the chosen item is hidden), so a keyboard user and dialogs opened from it
    // (the font maker gives the focus back on closing) find their place again.
    const closeMenu = (m) => {
      const s = m.querySelector('summary');
      const had = m.contains(doc.activeElement) && doc.activeElement !== s;
      m.open = false;
      if (had) s.focus({ preventScroll: true });
    };
    addMenu.addEventListener('toggle', () => { if (addMenu.open) { closeMenus(addMenu); fillAddMenu(); } });
    moreMenu.addEventListener('toggle', () => { if (moreMenu.open) closeMenus(moreMenu); });
    const thickSummary = thickMenu.querySelector('summary');
    const thickOptions = () => Array.from(thickMenu.querySelectorAll('[data-sp-thick]'));
    let thickByKey = false; // opened with Enter or Space: the checked thickness gets the focus
    thickSummary.addEventListener('click', (e) => { thickByKey = e.detail === 0; });
    thickMenu.addEventListener('toggle', () => {
      if (!thickMenu.open) return;
      closeMenus(thickMenu);
      if (thickByKey) (thickOptions().find((b) => b.getAttribute('aria-checked') === 'true') || thickOptions()[0]).focus();
    });
    /** Pick a thickness and close the picker; focus goes back to its button. */
    function pickThick(w) {
      setThick(w);
      thickMenu.open = false;
      thickSummary.focus();
      if (colour === 'eraser') setColour(lastPen); // picking a pen width means writing next
    }
    thickMenu.querySelector('.tg-sp-menu').addEventListener('keydown', (e) => {
      const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
      const list = thickOptions(), at = list.indexOf(e.target);
      if (at < 0) return;
      if (step) {
        e.preventDefault();
        const next = list[(at + step + list.length) % list.length];
        setThick(+next.dataset.spThick);
        if (colour === 'eraser') setColour(lastPen);
        next.focus();
      } else if (e.key === 'Home' || e.key === 'End') {
        e.preventDefault();
        const next = list[e.key === 'Home' ? 0 : list.length - 1];
        setThick(+next.dataset.spThick);
        if (colour === 'eraser') setColour(lastPen);
        next.focus();
      }
    });

    panel.addEventListener('click', (e) => {
      if (act?.lasso && !e.target.closest('[data-sp="close"]')) { e.preventDefault(); return; }
      if (e.target.closest('[data-sp="lasso"]')) { if (!act && !exporting) setLasso(!lassoOn); return; }
      const th = e.target.closest('[data-sp-thick]');
      if (th) { pickThick(+th.dataset.spThick); return; }
      const sw = e.target.closest('[data-sp-colour]');
      if (sw) {
        if (sw.dataset.spColour !== 'eraser') setColour(sw.dataset.spColour);
        else if (Date.now() < heldUntil) { /* the eraser was held, not tapped */ }
        else toggleEraser();
        return;
      }
      const x = e.target.closest('.tg-sp-x');
      if (x && exporting) return;
      if (x) {
        clearSelection();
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
        closeMenu(addMenu);
        const c = p && p.card();
        if (!c) status('That item is not on screen in this paper.');
        else add(c);
        return;
      }
      const b = e.target.closest('[data-sp]');
      if (!b) return;
      const what = b.dataset.sp;
      if (what !== 'del-page') disarmDelete();
      if (what === 'close') close();
      else if (what === 'undo' || what === 'undo-status') undo();
      else if (what === 'export') exportImage();
      else if (what === 'export-all') { closeMenu(moreMenu); exportAll(); }
      else if (what === 'prev') stepPage(-1);
      else if (what === 'next') stepPage(1);
      else if (what === 'add-page') addPage();
      else if (what === 'del-page') deletePage();
      else if (what === 'note') saveAsNote(false);
      else if (what === 'note-new') { closeMenu(moreMenu); saveAsNote(true); }
      else if (what === 'share-ready') shareReady();
      else if (what === 'hand-font') { closeMenu(moreMenu); win.TeXglassHandFont.open({ document: doc }); }
      else if (what === 'hand-font-file') { closeMenu(moreMenu); win.TeXglassHandFont.open({ document: doc, pickFile: true }); }
      else if (what === 'side') { setSide(side() === 'left' ? 'right' : 'left'); closeMenu(moreMenu); }
      else if (what === 'clear') {
        closeMenu(moreMenu);
        if (exporting) return;
        if (!pageStrokes().length && !pageItems().length) return;
        remember();
        { const on = onPageTest(); board.s = board.s.filter((r) => !on(r)); board.i = board.i.filter((r) => !on(r)); }
        changed();
        draw();
        status((pages().length > 1 ? 'Page' : 'Board') + ' cleared. Undo brings it back.');
      } else if (what === 'paste') { closeMenu(addMenu); pasteFromClipboard(); }
      else if (what === 'image') { closeMenu(addMenu); fileDest = here(); fileInput.click(); }
    });
    // Hold the eraser button down with a finger (the other hand) and the pen
    // rubs out until the finger lets go: a stand-in for the Pencil's
    // double-tap and squeeze, which Safari keeps from web pages.
    let heldUntil = 0, holdTimer = 0, holdId = null;
    const eraserBtn = panel.querySelector('.tg-sp-eraser');
    eraserBtn.addEventListener('pointerdown', (e) => {
      // a finger only: the pen pressing the button a little long is still a tap
      if (e.pointerType !== 'touch' || colour === 'eraser') return;
      holdId = e.pointerId;
      clearTimeout(holdTimer);
      holdTimer = setTimeout(() => { holdErase = true; showErasing(); }, 280);
    });
    const letGo = (e) => {
      if (e.pointerId !== holdId) return;
      holdId = null;
      clearTimeout(holdTimer);
      if (!holdErase) return;
      heldUntil = Date.now() + 600; // the click that may follow the hold is no tap
      // iPadOS may cancel the finger when the Pencil lands: rubbing out
      // then lasts until the Pencil lifts
      if (e.type === 'pointercancel' && act && act.erase) { act.endsHold = true; return; }
      holdErase = false;
      // the finger lifted: the pen stops rubbing out at once, and writes again from its next stroke
      if (act && act.erase && act.byHold) act.erase = false;
      showErasing();
    };
    for (const t of ['pointerup', 'pointercancel', 'lostpointercapture']) eraserBtn.addEventListener(t, letGo);
    eraserBtn.addEventListener('contextmenu', (e) => e.preventDefault());

    panel.addEventListener('change', (e) => {
      if (e.target.matches('[data-sp="finger"]')) setFinger(e.target.checked);
      if (e.target.matches('[data-sp="scribble"]')) setScribble(e.target.checked);
    });
    panel.addEventListener('keydown', (e) => {
      // A held key must not supply the second, deliberate Delete page activation.
      if (e.repeat && e.target === delPageBtn && (e.key === 'Enter' || e.key === ' ')) {
        e.preventDefault();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z' && !e.target.closest('input, textarea')) { e.preventDefault(); undo(); }
      else if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 'e' || e.key === 'E') && !e.target.closest('input, textarea, summary, details')) { e.preventDefault(); toggleEraser(); }
      else if (e.key === 'Escape' && lassoOn && !menus.some((m) => m.open)) {
        e.preventDefault();
        setLasso(false);
        lassoButton.focus();
      }
      else if (!act && !exporting && selectionBox && e.target === lassoButton && /^Arrow(Left|Right|Up|Down)$/.test(e.key)) {
        e.preventDefault();
        const n = e.shiftKey ? 30 : 6;
        const d = lassoDelta(e.key === 'ArrowLeft' ? -n : e.key === 'ArrowRight' ? n : 0,
          e.key === 'ArrowUp' ? -n : e.key === 'ArrowDown' ? n : 0);
        commitLasso(d.x, d.y);
      }
      else if (e.key === 'Escape' && menus.some((m) => m.open)) {
        const back = thickMenu.open && thickMenu.contains(e.target);
        closeMenus();
        if (back) thickSummary.focus();
      }
    });
    doc.addEventListener('pointerdown', (e) => {
      for (const m of menus) if (m.open && !m.contains(e.target)) m.open = false;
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
      const c = o.block(el);
      if (!c) { status('That part of the paper could not be copied.'); return Promise.resolve(false); }
      return add(c);
    }
    /**
     * A card from anywhere (a hover preview, a block of the paper): the pad
     * opens, the board stored for this paper is read first (a card added to the
     * empty board shown while it loads would hide what was there), and the card
     * goes on the page in view, at the top of what shows of it.
     */
    async function add(c, at) {
      if (!c || !c.node) return false;
      const copy = c.node.cloneNode(true); // now: the source may change or go before the board has loaded
      const forKey = 'board:' + ((o.paper() || {}).key || 'untitled');
      open();
      // the paper's figures are blob: URLs that last only while the paper is open: keep their bytes
      const pictures = durableImages(copy);
      await loaded;
      if (panel.hidden || key !== forKey) return false;
      // the page in view now (the board loaded), whatever page shows once the pictures are read
      const dest = here();
      await pictures;
      if (panel.hidden || key !== forKey) return false;
      if (!addCard({ title: c.title, node: copy }, at, dest)) { status('That could not be copied onto the board.'); return false; }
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
      // what is drawn is taken now, before anything waits for pictures
      const strokes = Array.from(ink.children).map((p) => ({ d: p.getAttribute('d'), stroke: win.getComputedStyle(p).stroke, w: +p.getAttribute('stroke-width') || PEN_W }));
      const hs = heights();
      const h = Math.ceil(Math.min(page().h, Math.max(200, bounds({ s: pageStrokes(), i: pageItems() }, hs) + 24)));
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
      for (const p of strokes) {
        ctx.strokeStyle = p.stroke;
        ctx.lineWidth = p.w;
        ctx.stroke(new win.Path2D(p.d));
      }
      return new Promise((res) => {
        try { c.toBlob((b) => res(b), 'image/png'); } catch (e) { res(null); }
      });
    }
    /** scratch-<paper>.png, or scratch-<paper>-p2.png when the board has more than one page. */
    function fileName(n) {
      const t = (o.paper() && (o.paper().title || o.paper().key)) || 'paper';
      const list = pages();
      const at = n || list.indexOf(page()) + 1;
      return 'scratch-' + String(t).replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) + (list.length > 1 ? '-p' + at : '') + '.png';
    }
    // names are taken when saving starts: another paper may open while the pictures are drawn
    const canShareFiles = (files) => {
      const nav = win.navigator;
      const coarse = win.matchMedia && win.matchMedia('(pointer: coarse)').matches;
      try { return coarse && nav.share && nav.canShare && nav.canShare({ files }); } catch (e) { return false; }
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
      const files = [].concat(file);
      if (canShareFiles(files)) {
        try { await win.navigator.share({ files, title: files[0].name }); status(''); return; } catch (e) {
          if (e && e.name === 'AbortError') { status(''); return; }
          if (e && e.name === 'NotAllowedError') {
            ready = files;
            statusEl.innerHTML = (files.length > 1 ? 'The pictures are ready.' : 'The picture is ready.') +
              ' <button type="button" data-sp="share-ready">' + (files.length > 1 ? 'Share images' : 'Share image') + '</button>';
            return;
          }
        }
      }
      for (const [n, f] of files.entries()) {
        if (n) await new Promise((r) => setTimeout(r, 250)); // browsers let one download through at a time
        download(f, f.name);
      }
      status(files.length > 1 ? 'Saved ' + files.length + ' pictures, ' + files[0].name + ' to ' + files[files.length - 1].name + '.' : 'Saved ' + files[0].name + '.');
    }
    function shareReady() { const f = ready; ready = null; if (f) deliver(f); }
    // While a picture is drawn the board holds still: no page turns, writing,
    // undo or paper change (load waits), so the picture is of the page asked for.
    let exporting = false, exportDone = null;
    const startExport = () => { exporting = true; let end; exportDone = new Promise((r) => { end = r; }); return () => { exporting = false; exportDone = null; end(); }; };
    async function exportImage() {
      if (exporting || act || editStart) return;
      const end = startExport();
      const name = fileName();
      status('Drawing the board…');
      try {
        const blob = await render();
        if (!blob) { status('The board could not be drawn as a picture.'); return; }
        const file = new win.File([blob], name, { type: 'image/png' });
        end();
        await deliver(file);
      } finally { if (exporting) end(); }
    }
    /** Every page as its own PNG, drawn one after another on screen, then back to the page you were on. */
    async function exportAll() {
      if (exporting || act || editStart) return;
      const end = startExport();
      const back = cur, top = scroller.scrollTop;
      const files = [];
      try {
        const list = pages();
        const names = list.map((x, n) => fileName(n + 1));
        for (const [n, pg] of list.entries()) {
          status('Drawing page ' + (n + 1) + ' of ' + list.length + '…');
          goPage(pg.id, true, true);
          const blob = await render();
          if (!blob) { status('Page ' + (n + 1) + ' could not be drawn as a picture.'); return; }
          files.push(new win.File([blob], names[n], { type: 'image/png' }));
        }
      } finally {
        goPage(back, true, true);
        scroller.scrollTop = top;
        end();
      }
      if (files.length) await deliver(files);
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
    /** A card's pictures (a figure brought in from the paper) made smaller with the note, like pictures on the board. */
    async function slimCardPictures(html, maxW) {
      if (!/<img/i.test(html)) return html;
      const tpl = doc.createElement('template');
      tpl.innerHTML = html;
      for (const im of tpl.content.querySelectorAll('img')) {
        const src = await shrink(im.getAttribute('src'), maxW);
        if (src) im.setAttribute('src', src);
        else im.remove();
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
        } else i.push({ ...base, h: await slimCardPictures(slimHtml(it.h), Math.max(80, Math.round(it.w * 1.5 * factor))) });
      }
      return { v: 1, h: from.noteH, s, i };
    }
    /** The page on screen as a note, its pictures made smaller until it fits NOTE_MAX; null if it never does. */
    async function boardForNote() {
      // the page as it is now: what changes on screen while pictures shrink is not in this note
      const rows = snapshot({ s: pageStrokes(), i: pageItems() });
      const from = { s: rows.s, i: rows.i, noteH: Math.ceil(Math.min(page().h, Math.max(200, bounds(rows, heights()) + 24))) };
      for (const f of [1, 0.7, 0.5, 0.35, 0.25]) {
        const b = await noteBoard(f, from);
        if (JSON.stringify(b).length <= NOTE_MAX) return b;
        if (!b.i.some((it) => it.k === 'img' || /<img/i.test(it.h || ''))) break; // only pictures shrink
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
      if (!pageStrokes().length && !pageItems().length) { status((pages().length > 1 ? 'This page' : 'The board') + ' is empty: there is nothing to save as a note.'); return; }
      // each page has its own note: page 1 ('p0') keeps the link boards had before pages
      const pg = page().id;
      notingBoard = true;
      status('Saving the board as a note…');
      try {
        const data = await boardForNote();
        if (key !== k || paperKey() !== pk) { status('Another paper opened before the board was saved, so it was not saved as a note.'); return; }
        if (!data) { status('The board is too big to keep as a note. Take a picture or card off it, or use Save image.'); return; }
        const link = NOTE_LINK + k + (pg === FIRST_PAGE ? '' : '#' + pg);
        const was = fresh ? null : ls.get(link);
        const r = o.saveNote(data, was, pk);
        if (!r || r.error) { status((r && r.error) || 'The board could not be saved as a note.'); return; }
        ls.set(link, r.id);
        status(was && r.id === was ? 'The note in the margin is updated.' : 'Saved as a note in the margin, beside where you are reading.');
      } finally { notingBoard = false; }
    }

    // --- open and close --------------------------------------------------------------

    let loading = 0;
    let loaded = Promise.resolve(); // the board read when the pad last opened
    async function load() {
      const n = ++loading;
      while (exportDone) { await exportDone; if (n !== loading) return; }
      const p = o.paper();
      const k = 'board:' + (p && p.key ? p.key : 'untitled');
      if (k !== key) {
        if (key) {
          if (editStart) changed();
          act = null; touches.clear();
          if (!await drain() || n !== loading) return;
        }
        setLasso(false);
        key = k;
        rev = null;
        history = [];
        cur = FIRST_PAGE;
        curIndex = 0;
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
      loaded = load().catch(() => {});
      if (o.onToggle) o.onToggle(true);
      if (o.onLayout) o.onLayout();
      return true;
    }
    function close() {
      if (panel.hidden) return;
      if (editStart) {
        act?.el?.classList.remove('tg-sp-moving');
        changed();
      }
      setLasso(false);
      act = null;
      touches.clear();
      holdId = null;
      clearTimeout(holdTimer);
      holdErase = false;
      showErasing();
      drain();
      panel.hidden = true;
      grip.hidden = true;
      grab.hidden = true;
      grabbed = null;
      closeMenus();
      doc.body.classList.remove('tg-sp-open');
      o.root.removeEventListener('pointermove', onRootMove);
      o.root.removeEventListener('pointerup', onRootTap);
      (o.root.closest('.pane') || win).removeEventListener('scroll', onRootScroll);
      if (o.onToggle) o.onToggle(false);
      if (o.onLayout) o.onLayout();
    }
    /** Another paper opened: its own board shows. */
    function update() { if (!panel.hidden) loaded = load().catch(() => {}); }
    win.addEventListener('pagehide', () => { drain(); });

    return {
      open, close, update, addBlock, add,
      toggle() { if (panel.hidden) open(); else close(); return !panel.hidden; },
      isOpen: () => !panel.hidden,
      board: () => board,
      exportBlob: render,
      pages: () => pages().map((x) => x.id),
      page: () => page().id,
      key: () => key,
      goPage,
      noteBoard: boardForNote,
    };
  }

  return { attach, pathOf, flatten, nearStroke, lassoHits, isScribble, scribbledOut, cleanHtml, bounds, normalize, pageRows, W, NOTE_MAX };
});
