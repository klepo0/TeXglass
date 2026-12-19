/*
 * The margin column of the preview, in the web viewer and the VS Code preview.
 *
 * It holds two kinds of notes side by side:
 *
 *  - the author's: \marginpar, \marginnote and \todo. The converter leaves them
 *    in the text as <span class="mnote"> (src/texglass.js); here they are
 *    lifted into the margin, level with the line they were written on.
 *  - the reader's (study tools): highlights and notes made on the preview. A
 *    selection gets a small bar to highlight it or write a note on it, and a
 *    note pad at the bottom right (movable by its handle) can be dragged onto any line. Notes in the
 *    margin can be dragged to another line too.
 *
 * Reader notes never touch the .tex: they are anchored by the text they mark
 * (the quote, with some text before and after it) and the source line it was
 * on. After an edit the quote is looked for again in the rendered text, and
 * the line only decides between equal matches, so notes stay put while the
 * document changes around them. The host stores them (VS Code: in a sidecar
 * file next to the .tex, paper.texglass.json).
 *
 *   const margin = TeXglassMargin.attach({
 *     pane, doc,                       // the scrolling pane and the document in it
 *     blocks: () => [{ el, line, file }], // top-level blocks and their source lines
 *     files: () => ['main.tex', ...],  // names of the source files, by number
 *     save(list) {},                   // the reader's notes changed
 *     renderNote(text) -> html or Promise<html>, // optional: LaTeX in notes
 *     study: true,                     // the study tools are on
 *     width: 220,                      // optional: the margin's width in px, as dragged before
 *     onWidth(px) {},                  // its divider was dragged (null: back to automatic)
 *     collapsed: false,                // optional: start with the margin folded away
 *     onCollapse(folded) {},           // its fold button was used
 *     filter: 'all', onFilter(kind) {}, // optional: which notes N jumps between, and when it changes
 *     keys: true,                      // N / Shift+N jump to the next / previous note
 *     padAt: { right, bottom },        // optional: where the note pad was moved to (px from the corner)
 *     onPadMove(at) {},                // the note pad was moved by its handle (null: back to the corner)
 *     onAsk(range, rect) {},           // optional: the bar gets an askAI button (src/askai.js)
 *     canOutlineNote() {}, onOutlineNote(id, from, restoreFocus) {}, // optional: link a reading note to a slide
 *     reveal(el) {},                   // optional: unfold the proof or section hiding el, before a jump to it
 *   });
 *   margin.refresh();                  // after the document was rendered again
 *   margin.setAnnotations(list); margin.setStudy(on);
 *   margin.setCollapsed(on);           // fold the margin away, or bring it back
 *   margin.setPadAt(at);               // put the note pad where it was moved to before
 *   margin.next(); margin.previous();  // jump to the next or previous note (N, Shift+N)
 *   margin.setFilter('todo');          // jump between these only: 'all', 'par', 'todo' or 'mine'
 *   margin.setOverlay(on);             // a phone: the margin is a drawer over the text, closed at first
 *
 * Folded (or closed on a phone), each line with a note gets a dot at the right
 * edge of the text (.tg-mdot); clicking one opens the margin on that note.
 *
 * Handwritten notes: with the study tools on, a pen (Apple Pencil, a stylus)
 * writes in the margin column; a finger still scrolls, and a mouse still
 * selects. The first touch of a pen opens the margin column even when there is
 * no note yet. Strokes written one soon after another make one note, anchored
 * to the line beside where it starts, and kept as one SVG path (`ink`:
 * { w, h, d }) with the reader's other notes, so it syncs like them.
 *
 * Scratch pad notes: the scratch pad (src/scratchpad.js) can keep its board
 * as a note (`board`, see boardHtml): pen strokes as paths, cards and shrunk
 * pictures, shown scaled to the margin and large when tapped. For now it
 * stays on the device: notes-sync.js leaves such notes out of the gist.
 *
 * The anchoring functions (describe, locate) work on plain strings and are
 * exported for tests.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TeXglassMargin = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const NOTE_EXCERPT = 120; // limit in visible text, not in TeX source characters
  const CONTEXT = 32; // characters of text kept before and after a quote
  const COLORS = ['yellow', 'green', 'pink', 'blue'];
  const GAP = 6; // between cards in the margin
  const FOLD_AT = 70; // the margin's divider dragged narrower than this (px) folds it away

  // ---------------------------------------------------------------------------
  // Anchoring in plain text
  // ---------------------------------------------------------------------------

  /** The anchor for text[start, end): the quote and its surroundings. */
  function describe(text, start, end) {
    return {
      quote: text.slice(start, end),
      prefix: text.slice(Math.max(0, start - CONTEXT), start),
      suffix: text.slice(end, end + CONTEXT),
    };
  }

  function commonTail(a, b) {
    let n = 0;
    while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n++;
    return n;
  }
  function commonHead(a, b) {
    let n = 0;
    while (n < a.length && n < b.length && a[n] === b[n]) n++;
    return n;
  }

  function occurrences(text, s, limit) {
    const out = [];
    if (!s) return out;
    for (let i = text.indexOf(s); i >= 0 && out.length < limit; i = text.indexOf(s, i + 1)) out.push(i);
    return out;
  }

  /**
   * Find an anchor in `text`. `hint` is where it is expected (an offset in
   * text, from its source line), or null. Returns { start, end, exact } or
   * null. A point (empty quote) is found by the text around it.
   */
  function locate(text, anchor, hint) {
    const quote = anchor.quote || '';
    const prefix = anchor.prefix || '';
    const suffix = anchor.suffix || '';
    const score = (s, e) => {
      const before = commonTail(text.slice(Math.max(0, s - prefix.length), s), prefix);
      const after = commonHead(text.slice(e, e + suffix.length), suffix);
      // Context decides; the source line only breaks ties (and near-ties).
      const far = hint == null ? 0 : Math.min(8, Math.abs(s - hint) / 4000);
      return before + after - far;
    };
    const best = (cands) => {
      let top = null;
      for (const c of cands) {
        const v = score(c.start, c.end);
        if (!top || v > top.v) top = Object.assign({ v }, c);
      }
      return top ? { start: top.start, end: top.end, exact: top.exact } : null;
    };
    if (quote) {
      const at = occurrences(text, quote, 500);
      if (at.length) return best(at.map((s) => ({ start: s, end: s + quote.length, exact: true })));
      // The quote was edited: find its first and last words, close together.
      const k = Math.min(16, Math.floor(quote.length / 3));
      if (k >= 4) {
        const head = quote.slice(0, k);
        const tail = quote.slice(-k);
        const cands = [];
        for (const s of occurrences(text, head, 200)) {
          const e = text.indexOf(tail, s + k);
          if (e >= 0 && e + k - s <= quote.length * 1.5 + 8) cands.push({ start: s, end: e + k, exact: false });
        }
        if (cands.length) return best(cands);
      }
      // Fall back to the text around it.
      const around = locate(text, { quote: '', prefix, suffix }, hint);
      return around ? { start: around.start, end: around.start, exact: false } : null;
    }
    const both = occurrences(text, prefix + suffix, 500);
    if (both.length && (prefix || suffix)) {
      return best(both.map((s) => ({ start: s + prefix.length, end: s + prefix.length, exact: true })));
    }
    const p = prefix.length >= 8 ? occurrences(text, prefix, 200).map((s) => ({ start: s + prefix.length, end: s + prefix.length, exact: false })) : [];
    const q = suffix.length >= 8 ? occurrences(text, suffix, 200).map((s) => ({ start: s, end: s, exact: false })) : [];
    return best(p.concat(q));
  }

  // ---------------------------------------------------------------------------
  // The document's text, with whitespace collapsed, and back to DOM positions
  // ---------------------------------------------------------------------------

  // Not part of the reading text: MathML copies of formulas, buttons, notes.
  const SKIP = '.katex-mathml, .fold-toggle, .mnote, .sync-mark, .tg-margin, .pick-sheet, .pick-memo, script, style, textarea';
  const BLOCKISH = 'p, li, h1, h2, h3, h4, h5, h6, div, figcaption, td, th, dd, dt, blockquote, pre, figure, .math-display, .katex-display';
  const isSpace = (c) => c === ' ' || c === '\n' || c === '\t' || c === '\r' || c === '\f' || c === ' ';

  function buildIndex(doc) {
    const parts = [];
    const nodes = []; // { node, start, end, ws, top }
    let length = 0;
    let ws = true;
    let lastBlock = null;
    const tops = new Map(); // top-level element of doc -> offset of its first text
    const walker = doc.ownerDocument.createTreeWalker(doc, 4 /* SHOW_TEXT */, {
      acceptNode(n) {
        const p = n.parentElement;
        return p && !p.closest(SKIP) ? 1 : 2;
      },
    });
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const block = n.parentElement.closest(BLOCKISH);
      if (block !== lastBlock && !ws) {
        parts.push(' ');
        length++;
        ws = true;
      }
      lastBlock = block;
      let top = n.parentElement;
      while (top && top.parentElement !== doc) top = top.parentElement;
      if (top && !tops.has(top)) tops.set(top, length);
      const start = length;
      const before = ws;
      const d = n.data;
      let out = '';
      for (let i = 0; i < d.length; i++) {
        const c = d[i];
        if (isSpace(c)) {
          if (!ws) { out += ' '; ws = true; }
        } else {
          out += c;
          ws = false;
        }
      }
      parts.push(out);
      length += out.length;
      nodes.push({ node: n, start, end: length, ws: before, top });
    }
    return { text: parts.join(''), nodes, tops };
  }

  /** The DOM position of offset `i` in the index. */
  function toDom(index, i, preferEnd) {
    const nodes = index.nodes;
    if (!nodes.length) return null;
    let lo = 0;
    let hi = nodes.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (nodes[mid].start < i || (!preferEnd && nodes[mid].start === i)) lo = mid;
      else hi = mid - 1;
    }
    let n = nodes[lo];
    if (preferEnd && n.end < i && lo + 1 < nodes.length) n = nodes[lo + 1];
    if (i < n.start) return { node: n.node, offset: 0 };
    const k = i - n.start;
    const d = n.node.data;
    let count = 0;
    let ws = n.ws;
    for (let j = 0; j < d.length; j++) {
      if (count >= k) return { node: n.node, offset: j };
      if (isSpace(d[j])) {
        if (!ws) { count++; ws = true; }
      } else {
        count++;
        ws = false;
      }
    }
    return { node: n.node, offset: d.length };
  }

  /** The offset in the index of a DOM position (container, offset). */
  function fromDom(index, container, offset) {
    const nodes = index.nodes;
    if (!nodes.length) return 0;
    const own = container.nodeType === 3 ? nodes.findIndex((n) => n.node === container) : -1;
    if (own >= 0) {
      const n = nodes[own];
      const d = container.data;
      let count = 0;
      let ws = n.ws;
      for (let j = 0; j < Math.min(offset, d.length); j++) {
        if (isSpace(d[j])) {
          if (!ws) { count++; ws = true; }
        } else {
          count++;
          ws = false;
        }
      }
      return n.start + count;
    }
    // Elsewhere (an element, or text that is not indexed): the first indexed
    // text at or after it.
    const r = container.ownerDocument.createRange();
    r.setStart(container, offset);
    r.collapse(true);
    let lo = 0;
    let hi = nodes.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (r.comparePoint(nodes[mid].node, 0) < 0) lo = mid + 1;
      else hi = mid;
    }
    if (lo >= nodes.length) return index.text.length;
    return nodes[lo].start;
  }

  // ---------------------------------------------------------------------------
  // The margin
  // ---------------------------------------------------------------------------

  const ICONS = {
    note: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 2.5h10v7l-3.5 4H3z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M9.5 13.5v-4H13" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M5.5 5.5h5M5.5 8h3" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>',
    pin: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6 1.5h4l-.6 4.2 2.6 2.6v1.2H4V8.3l2.6-2.6z M8 9.5V14.5" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" stroke-linecap="round"/></svg>',
    expand: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M9.5 2.5h4v4M13.5 2.5 9 7M6.5 13.5h-4v-4M2.5 13.5 7 9" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" stroke-linecap="round"/></svg>',
    trash: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.7 8.5h5.6l.7-8.5" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" stroke-linecap="round"/></svg>',
    edit: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 13l.6-2.6L10.5 3.5l2 2-6.9 6.9z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>',
  };

  const escapeHtml = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const plainHtml = (t) => escapeHtml(t).replace(/\n/g, '<br>');
  const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

  /** Pen strokes ([[x, y, x, y, …], …], in px) as one compact SVG path: absolute moves, relative lines. */
  function inkPath(strokes) {
    let d = '';
    for (const st of strokes) {
      if (st.length < 2) continue;
      let px = Math.round(st[0]);
      let py = Math.round(st[1]);
      d += `M${px} ${py}`;
      let line = '';
      for (let k = 2; k < st.length; k += 2) {
        const x = Math.round(st[k]);
        const y = Math.round(st[k + 1]);
        if (x === px && y === py) continue;
        line += ` ${x - px} ${y - py}`;
        px = x;
        py = y;
      }
      d += line ? 'l' + line.trim() : 'l0 0'; // a dot is a line of length 0, drawn by the round cap
    }
    return d.replace(/ -/g, '-');
  }

  /** A stored handwritten note as SVG, or '' when it is not a well-formed one (notes come from files and gists). */
  function inkSvg(ink) {
    if (!ink || typeof ink.d !== 'string' || !/^[Ml0-9 .-]*$/.test(ink.d) || ink.d.length > 200000) return '';
    const w = Math.max(1, Math.min(4000, Number(ink.w) || 0));
    const h = Math.max(1, Math.min(8000, Number(ink.h) || 0));
    return `<svg class="tg-ink" viewBox="0 0 ${w} ${h}" style="max-width:${w}px" role="img" aria-label="Handwritten note"><path d="${ink.d}" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/></svg>`;
  }

  // ---------------------------------------------------------------------------
  // A scratch pad board kept in a note (src/scratchpad.js, "Save as a note")
  // ---------------------------------------------------------------------------
  //
  // note.board = { v: 1, h, s: [{ c, w, d }], i: [{ k: 'card', x, y, w, t, h } | { k: 'img', x, y, w, t, src }] }
  // in the board's own units (600 wide): strokes as SVG paths in one of the pen
  // colours, cards as the HTML of the paper's blocks (maths drawn), pictures as
  // data URLs. Notes come from files and gists, so all of it is checked again
  // here, and card HTML keeps only plain tags and attributes.

  const BOARD_W = 600;
  const BOARD_COLOURS = ['ink', 'blue', 'red', 'green'];
  const BOARD_IMG = /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/;
  const BOARD_DROP = new Set(['script', 'style', 'iframe', 'frame', 'frameset', 'object', 'embed', 'template', 'noscript', 'form', 'input', 'button', 'select', 'option', 'textarea', 'link', 'meta', 'base', 'title', 'foreignobject', 'image', 'use', 'animate', 'set', 'animatetransform', 'animatemotion', 'audio', 'video', 'source', 'track', 'canvas', 'dialog', 'portal', 'slot']);
  const BOARD_TAGS = new Set(('div span p em strong b i u s sub sup br small big code pre blockquote ol ul li dl dt dd h1 h2 h3 h4 h5 h6 hr ' +
    'table thead tbody tfoot tr td th caption colgroup col figure figcaption img svg g path line rect circle ellipse polyline polygon text tspan defs marker').split(' '));
  const BOARD_ATTRS = new Set(('class style width height viewbox preserveaspectratio d x y x1 y1 x2 y2 dx dy cx cy r rx ry points transform fill stroke stroke-width ' +
    'stroke-linecap stroke-linejoin stroke-dasharray stroke-opacity stroke-miterlimit fill-opacity fill-rule opacity font-size font-family font-style font-weight ' +
    'text-anchor dominant-baseline colspan rowspan align valign aria-hidden role alt start type lang dir src markerwidth markerheight refx refy orient').split(' '));
  const num = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };

  /** Card HTML from a stored board made plain: known tags and attributes only (others unwrapped or dropped). */
  function cleanBoardHtml(html, page) {
    const tpl = page.createElement('template');
    tpl.innerHTML = String(html || '');
    const walk = (el) => {
      for (const c of Array.from(el.children)) {
        const tag = c.localName.toLowerCase();
        if (BOARD_DROP.has(tag)) { c.remove(); continue; }
        walk(c);
        if (!BOARD_TAGS.has(tag)) { c.replaceWith(...c.childNodes); continue; }
        for (const a of Array.from(c.attributes)) {
          const n = a.name.toLowerCase();
          const bad = !BOARD_ATTRS.has(n) ||
            (n === 'src' && !(tag === 'img' && (BOARD_IMG.test(a.value) || /^https:\/\/[^\s"'<>]+$/.test(a.value)))) ||
            (n === 'style' && /url\s*\(|expression|javascript:|@import|\\|position\s*:\s*(fixed|sticky)|behavior/i.test(a.value));
          if (bad) c.removeAttribute(a.name);
        }
      }
    };
    walk(tpl.content);
    const box = page.createElement('div');
    box.append(tpl.content);
    return box.innerHTML;
  }

  /** A board saved in a note as HTML (a box 600 units wide, scaled to fit by fitBoards), or '' when it is not one. */
  function boardHtml(b, page) {
    if (!b || typeof b !== 'object' || !Array.isArray(b.s) || !Array.isArray(b.i)) return '';
    const h = Math.round(num(b.h, 40, 20000, 400));
    const paths = b.s.slice(0, 5000).map((s) => {
      if (!s || typeof s.d !== 'string' || s.d.length > 100000 || !/^[MLQl0-9 .e-]*$/.test(s.d)) return '';
      const c = BOARD_COLOURS.includes(s.c) ? s.c : 'ink';
      return `<path class="tg-sp-c-${c}" d="${s.d}" stroke-width="${num(s.w, 0.5, 20, 2.4)}"/>`;
    }).join('');
    const items = b.i.slice(0, 200).map((it) => {
      if (!it || (it.k !== 'card' && it.k !== 'img')) return '';
      if (it.k === 'img' && !(typeof it.src === 'string' && BOARD_IMG.test(it.src))) return '';
      const title = escapeHtml(String(it.t || (it.k === 'img' ? 'Picture' : 'Text')).slice(0, 120));
      const style = `left:${num(it.x, -BOARD_W, BOARD_W, 0)}px;top:${num(it.y, 0, h, 0)}px;width:${num(it.w, 40, BOARD_W, 300)}px`;
      const body = it.k === 'img'
        ? `<img class="tg-sp-img" src="${it.src}" alt="${title}" draggable="false">`
        : `<div class="document tg-sp-body">${cleanBoardHtml(it.h, page)}</div>`;
      return `<div class="tg-sp-item tg-sp-${it.k}" style="${style}"><div class="tg-sp-bar"><span class="tg-sp-title">${title}</span></div>${body}</div>`;
    }).join('');
    if (!paths && !items) return '';
    return `<div class="tg-board" role="img" aria-label="Scratch pad board" style="aspect-ratio:${BOARD_W} / ${h}"><div class="tg-board-in" style="height:${h}px">` +
      `<div class="tg-sp-items">${items}</div><svg class="tg-sp-ink" viewBox="0 0 ${BOARD_W} ${h}" width="${BOARD_W}" height="${h}" aria-hidden="true">${paths}</svg></div></div>`;
  }

  /** Scale each board under root to its box's width (and again whenever that changes). */
  function fitBoards(root, ro) {
    if (!root) return;
    for (const b of root.querySelectorAll('.tg-board')) {
      const inner = b.firstElementChild;
      if (inner) inner.style.transform = `scale(${b.clientWidth / BOARD_W})`;
      if (ro) ro.observe(b);
    }
  }

  function attach(opts) {
    const { pane, doc } = opts;
    const page = doc.ownerDocument;
    const win = page.defaultView;
    const blocksOf = opts.blocks || (() => []);
    const filesOf = opts.files || (() => []);
    let study = !!opts.study;
    let list = []; // the reader's annotations, as stored
    let index = null; // text index of the document, until it changes
    let placed = new Map(); // annotation id -> { start, end, exact } where it is now
    let noteHtml = new Map(); // note text -> rendered HTML for the current preamble
    // a board's HTML, made once per stored board (its cards are cleaned on the way)
    const boards = new WeakMap();
    function boardOf(a) {
      const b = a.board;
      if (!b || typeof b !== 'object') return '';
      if (!boards.has(b)) boards.set(b, boardHtml(b, page));
      return boards.get(b);
    }
    const boardRO = typeof win.ResizeObserver === 'function'
      ? new win.ResizeObserver((entries) => {
        for (const e of entries) if (e.target.firstElementChild) e.target.firstElementChild.style.transform = `scale(${e.target.clientWidth / BOARD_W})`;
      })
      : null;
    let noteRenderKey;
    let editing = null; // id of the note being edited
    let draft = null; // a new note, not included in saved annotations until Save
    let dismissEditor = null;
    let editingInList = false; // the editor is open in a row of All my notes
    let readEditorDraft = null;
    let incoming = null; // notes that came in (sync) while one was being written: taken in when it closes
    let provisionalCard = null;
    const forLayout = () => draft ? list.concat(draft) : list;
    let penSeen = false; // a pen has touched the page: the margin column shows, to write in (below)
    let inkLive = null; // { svg, path, strokes, timer } while a pen writes in the margin

    const layer = page.createElement('aside');
    layer.className = 'tg-margin document';
    layer.setAttribute('aria-label', 'Margin notes');
    pane.appendChild(layer);

    // The divider between the text and the margin: drag it to widen or narrow
    // the margin, arrow keys too; a double-click goes back to the automatic width.
    let userW = opts.width > 0 ? opts.width : null;
    const grip = page.createElement('div');
    grip.className = 'tg-margin-grip';
    grip.setAttribute('role', 'separator');
    grip.setAttribute('aria-orientation', 'vertical');
    grip.setAttribute('aria-label', 'Resize the margin');
    grip.tabIndex = 0;
    grip.title = 'Drag to resize the margin, or right to fold it away · double-click to reset';
    layer.appendChild(grip);
    const maxW = () => Math.max(160, Math.round(pane.clientWidth * 0.5));
    const setUserW = (w, save) => {
      userW = w == null ? null : Math.round(Math.min(maxW(), Math.max(110, w)));
      layout();
      if (save && opts.onWidth) opts.onWidth(userW);
    };
    grip.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      grip.setPointerCapture(e.pointerId);
      const start = e.clientX;
      const width = marginW;
      const before = userW;
      page.body.classList.add('tg-margin-resizing');
      // Dragged narrower than the narrowest margin, it folds away; back out, it opens again.
      // Pointer moves come faster than frames: lay the margin out at most once a frame.
      let x = start;
      let frame = 0;
      const apply = () => {
        frame = 0;
        const want = width + start - x;
        if (want < FOLD_AT) {
          if (!collapsed) { collapsed = true; layout(); }
          return;
        }
        collapsed = false;
        setUserW(want, false);
      };
      const move = (ev) => {
        x = ev.clientX;
        if (!frame) frame = win.requestAnimationFrame(apply);
      };
      const up = () => {
        if (frame) { win.cancelAnimationFrame(frame); apply(); }
        grip.removeEventListener('pointermove', move);
        grip.removeEventListener('pointerup', up);
        grip.removeEventListener('pointercancel', up);
        grip.removeEventListener('lostpointercapture', up);
        if (!page.body.classList.contains('tg-margin-resizing')) return;
        page.body.classList.remove('tg-margin-resizing');
        if (collapsed) {
          userW = before; // opened again, it has the width it had
          setCollapsed(true, true, true);
        } else {
          setUserW(marginW, true);
        }
      };
      grip.addEventListener('pointermove', move);
      grip.addEventListener('pointerup', up);
      grip.addEventListener('pointercancel', up);
      grip.addEventListener('lostpointercapture', up, { once: true });
    });
    grip.addEventListener('dblclick', () => setUserW(null, true));
    grip.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      setUserW(marginW + (e.key === 'ArrowLeft' ? 20 : -20), true);
    });

    // The fold button: it hides the margin, and the text takes the room back. The
    // notes stay marked in the text (a dot); clicking one brings the margin back.
    let collapsed = !!opts.collapsed;
    // On a phone (setOverlay) the margin is a drawer over the text: closed at first,
    // opened by its button, a note's dot or a swipe, and closed again by a tap
    // outside it. Its open or closed state there is not remembered.
    let overlay = false;
    let wideCollapsed = collapsed; // the reader's choice for wider windows, kept while overlaid
    const toggle = page.createElement('button');
    toggle.type = 'button';
    toggle.className = 'tg-margin-toggle';
    const setCollapsed = (on, save, force) => {
      on = !!on;
      if (overlay) save = false;
      const was = collapsed;
      collapsed = on;
      if (on) notesOpener = null;
      if (was && !on && noteMode === 'mine' && study) fillNotebook();
      layout();
      if (save && (force || was !== on) && opts.onCollapse) opts.onCollapse(on);
    };
    // Folded, the button is a handle too: drag it left to pull the margin out.
    let dragged = false;
    toggle.addEventListener('pointerdown', (e) => {
      dragged = false;
      if (!collapsed || e.button !== 0) return;
      toggle.setPointerCapture(e.pointerId);
      const start = e.clientX;
      const move = (ev) => {
        const want = start - ev.clientX;
        if (!dragged && Math.abs(want) < 6) return;
        dragged = true;
        page.body.classList.add('tg-margin-resizing');
        if (want < FOLD_AT) {
          if (!collapsed) { collapsed = true; layout(); }
          return;
        }
        collapsed = false;
        setUserW(want, false);
      };
      const up = () => {
        toggle.removeEventListener('pointermove', move);
        toggle.removeEventListener('pointerup', up);
        toggle.removeEventListener('pointercancel', up);
        page.body.classList.remove('tg-margin-resizing');
        if (!dragged) return;
        if (collapsed) {
          layout();
        } else {
          setUserW(marginW, true);
          if (opts.onCollapse) opts.onCollapse(false);
        }
      };
      toggle.addEventListener('pointermove', move);
      toggle.addEventListener('pointerup', up);
      toggle.addEventListener('pointercancel', up);
    });
    toggle.addEventListener('click', (e) => {
      e.preventDefault();
      if (dragged) { dragged = false; return; }
      setCollapsed(!collapsed, true);
    });
    doc.addEventListener('click', (e) => {
      if (!collapsed || !e.target.closest || !e.target.closest('.mnote')) return;
      showNoteMode('passage');
      setCollapsed(false, true);
    });
    // The button (and the note arrows under it, below) stay put on screen while the
    // document scrolls: they sit in a sticky box that runs down a rail as tall as the
    // text, so the browser keeps them still itself instead of chasing each scroll.
    const rail = page.createElement('div');
    rail.className = 'tg-margin-rail';
    const stick = page.createElement('div');
    stick.className = 'tg-margin-stick';
    rail.appendChild(stick);

    const noteModes = page.createElement('div');
    noteModes.className = 'tg-note-modes';
    noteModes.setAttribute('role', 'group');
    noteModes.setAttribute('aria-label', 'Margin view');
    noteModes.innerHTML = '<button type="button" data-note-mode="passage" aria-pressed="true">This passage</button>' +
      '<button type="button" data-note-mode="mine" aria-pressed="false">All my notes</button>';
    const notebook = page.createElement('section');
    notebook.className = 'tg-notebook';
    notebook.setAttribute('aria-label', 'All my notes');
    notebook.hidden = true;
    notebook.innerHTML = '<label>Search my notes<input type="search" placeholder="Note, result or section" autocomplete="off"></label>' +
      '<p class="tg-note-search-status" role="status"></p><ol class="tg-note-list" aria-label="Reading notes"></ol>';
    const noteSearch = notebook.querySelector('input');
    const noteStatus = notebook.querySelector('.tg-note-search-status');
    const noteList = notebook.querySelector('.tg-note-list');
    let noteMode = 'passage';
    let notesOpener = null;
    let notebookRows = []; // { a, found, pos, searchable, el }, in paper order
    // Long papers with many notes: where each note sits (result, section) is worked
    // out once per placing of the notes, and each row is drawn once until its note
    // changes; searching only shows and hides rows.
    let contexts = new Map(); // annotation id -> noteContext(), until the notes are placed again
    let rowEls = new Map(); // annotation id -> { sig, el }
    let headings = null; // the paper's section headings, in order, until it changes
    let headingNames = new Map(); // heading -> its number and title, as shown in the list

    const hasReadingNote = (a) => (typeof a.note === 'string' && a.note.trim()) || a.ink || a.board;
    const searchText = (s) => String(s || '').normalize('NFKD').replace(/\p{M}/gu, '').toLocaleLowerCase();
    const linkedPassage = (a, at) => !!at && (!a.anchor?.quote || at.end > at.start);

    function fillNotebook() {
      const seen = new Set();
      const canOutline = opts.canOutlineNote?.() === true;
      notebookRows = list.filter(hasReadingNote).map((a) => {
        const at = placed.get(a.id);
        const found = linkedPassage(a, at);
        let ctx = contexts.get(a.id);
        if (!ctx) contexts.set(a.id, ctx = noteContext(a));
        const { where, quote, quoteHtml } = ctx;
        const html = noteBody(a);
        const addToOutline = canOutline && typeof a.note === 'string' && !!a.note.trim();
        const sig = [found, where, quote, quoteHtml, a.note || '', a.color || '', html, addToOutline].join('\u0000');
        let row = rowEls.get(a.id);
        if (!row || row.sig !== sig) rowEls.set(a.id, row = { sig, el: noteRow({ a, found, where, quoteHtml, addToOutline }, html) });
        seen.add(a.id);
        return { a, found, pos: found ? at.start : Infinity, el: row.el,
          // search the whole saved passage; the row shows it shortened
          searchable: searchText([a.note, a.ink ? 'handwritten note' : '', a.board ? 'scratch pad board' : '', where, a.anchor?.quote || quote].join(' ')) };
      }).sort((a, b) => (a.pos - b.pos) || ((a.a.anchor?.line || 0) - (b.a.anchor?.line || 0)));
      for (const id of rowEls.keys()) if (!seen.has(id)) rowEls.delete(id);
      // Put the rows in only where the order or the set changed.
      const want = notebookRows.map((r) => r.el);
      const have = noteList.children;
      if (have.length !== want.length || want.some((el, i) => have[i] !== el)) noteList.replaceChildren(...want);
      paintNotebook();
      fitBoards(noteList, boardRO);
    }

    function paintNotebook() {
      const words = searchText(noteSearch.value).trim().split(/\s+/).filter(Boolean);
      let shown = 0;
      for (const r of notebookRows) {
        // the note being edited in its row stays, whatever the search
        const on = (editingInList && r.a.id === editing) || words.every((word) => r.searchable.includes(word));
        if (r.el.hidden === on) r.el.hidden = !on;
        if (on) shown++;
      }
      noteStatus.textContent = shown
        ? shown + (words.length ? (shown === 1 ? ' matching note' : ' matching notes') : (shown === 1 ? ' note' : ' notes'))
        : words.length ? 'No notes match your search.' : 'No reading notes yet. Select a passage and choose Add note.';
    }

    function noteRow(r, html) {
      const row = page.createElement('li');
      row.className = 'tg-note-list-row';
      // the note wears its highlight colour, like its card in the margin
      row.style.setProperty('--note-c', `var(--tg-hl-${COLORS.includes(r.a.color) ? r.a.color : 'yellow'})`);
      const content = page.createElement('div');
      content.className = 'tg-note-list-content';
      content.innerHTML = html;
      const context = page.createElement('div');
      context.className = 'tg-note-list-context';
      context.textContent = r.found ? r.where : 'Passage not found';
      row.append(context, content);
      if (r.quoteHtml) {
        // the paper's words, set apart from the reader's own: a muted quote under the note
        const quote = page.createElement('blockquote');
        quote.className = 'tg-note-list-quote';
        quote.innerHTML = r.quoteHtml;
        row.append(quote);
      }
      const summary = (r.a.note?.trim() || (r.a.board ? 'Scratch pad board' : 'Handwritten note')).replace(/\s+/g, ' ').slice(0, 64);
      if (r.found) {
        const go = page.createElement('button');
        go.type = 'button';
        go.className = 'tg-note-list-jump';
        go.dataset.noteJump = r.a.id;
        go.textContent = 'Go to passage';
        go.setAttribute('aria-label', 'Go to passage: ' + r.where + ' — ' + summary);
        row.append(go);
      }
      if (typeof r.a.note === 'string') {
        const ed = page.createElement('button');
        ed.type = 'button';
        ed.className = 'tg-note-list-outline tg-note-list-edit';
        ed.dataset.noteEdit = r.a.id;
        ed.textContent = 'Edit';
        ed.setAttribute('aria-label', 'Edit note: ' + summary);
        row.append(ed);
      }
      if (r.a.board && boardOf(r.a)) {
        const open = page.createElement('button');
        open.type = 'button';
        open.className = 'tg-note-list-outline tg-note-list-board';
        open.dataset.noteBoard = r.a.id;
        open.textContent = 'Open board';
        open.setAttribute('aria-label', 'Open board: ' + (r.found ? r.where : 'passage not found'));
        row.append(open);
      }
      if (r.addToOutline) {
        const add = page.createElement('button');
        add.type = 'button';
        add.className = 'tg-note-list-outline';
        add.dataset.noteOutline = r.a.id;
        add.textContent = 'Add to slide…';
        add.setAttribute('aria-label', 'Add to slide: ' + r.a.note.replace(/\s+/g, ' ').trim().slice(0, 64));
        row.append(add);
      }
      const del = page.createElement('button');
      del.type = 'button';
      del.className = 'tg-note-list-delete';
      del.dataset.noteDelete = r.a.id;
      del.textContent = 'Delete';
      del.setAttribute('aria-label', 'Delete note: ' + summary);
      row.append(del);
      return row;
    }

    function showNoteMode(mode) {
      if (mode === noteMode || editing) return;
      noteMode = mode;
      if (mode === 'passage') notesOpener = null;
      for (const button of noteModes.querySelectorAll('button')) {
        button.setAttribute('aria-pressed', String(button.dataset.noteMode === mode));
      }
      if (mode === 'mine') {
        showMenu(false);
        fillNotebook();
      } else {
        noteSearch.value = '';
        notebookRows = [];
        rowEls = new Map();
        noteList.replaceChildren();
        noteStatus.textContent = '';
      }
      layout();
    }

    noteModes.addEventListener('click', (e) => {
      const button = e.target.closest('[data-note-mode]');
      if (button) showNoteMode(button.dataset.noteMode);
    });
    noteSearch.addEventListener('input', paintNotebook);
    function focusNotebookControl(key, id) {
      if (notebook.hidden) return false;
      const row = rowEls.get(id)?.el;
      const control = row && !row.hidden ? row.querySelector(key) : null;
      (control || noteSearch).focus({ preventScroll: true });
      if (control) control.scrollIntoView({ block: 'nearest' });
      return true;
    }
    let armedDelete = null; // the Delete button waiting for its second tap
    let armedTimer = 0;
    function disarmDelete() {
      clearTimeout(armedTimer);
      if (armedDelete) {
        armedDelete.textContent = 'Delete';
        armedDelete.classList.remove('tg-note-list-confirm');
        armedDelete.setAttribute('aria-label', armedDelete.dataset.label);
        armedDelete = null;
        if (!notebook.hidden) paintNotebook(); // the count again, not the question
      }
    }
    function armDelete(del, a) {
      disarmDelete();
      armedDelete = del;
      del.dataset.label = del.getAttribute('aria-label');
      const keeps = a.color || a.pin ? ' Its highlight or pin will stay.' : '';
      del.textContent = 'Delete note?';
      del.classList.add('tg-note-list-confirm');
      del.setAttribute('aria-label', 'Delete this reading note? Choose again to delete.' + keeps);
      noteStatus.textContent = 'Choose Delete note? again to delete this reading note.' + keeps;
      armedTimer = setTimeout(disarmDelete, 4000);
    }
    // A held Enter repeats its keydown, and each one clicks: only a fresh press may answer the question.
    noteList.addEventListener('keydown', (e) => {
      if (e.repeat && e.target.closest?.('[data-note-delete]')) e.preventDefault();
    });
    noteList.addEventListener('focusout', (e) => {
      if (armedDelete && e.target === armedDelete && !armedDelete.contains(e.relatedTarget)) disarmDelete();
    });
    noteList.addEventListener('click', (e) => {
      const del = e.target.closest('[data-note-delete]');
      if (del) {
        const a = byId(del.dataset.noteDelete);
        if (!a || !hasReadingNote(a)) return;
        // Ask once more on the button itself: VS Code's webview does not show confirm().
        if (armedDelete !== del) {
          armDelete(del, a);
          return;
        }
        disarmDelete();
        const shown = notebookRows.filter((r) => !r.el.hidden);
        const at = shown.findIndex((r) => r.a.id === a.id);
        const nextId = (shown[at + 1] || shown[at - 1])?.a.id;
        if (a.color || a.pin) {
          // The annotation can also own a highlight or pin. Delete only the reading note.
          delete a.note;
          delete a.ink;
          delete a.board;
          changed();
        } else remove(a.id);
        focusNotebookControl('[data-note-delete]', nextId);
        return;
      }
      const board = e.target.closest('[data-note-board], .tg-board');
      if (board) {
        const row = board.closest('.tg-note-list-row');
        const control = row && row.querySelector('[data-note-board]');
        const id = control && control.dataset.noteBoard;
        if (id) openBoard(byId(id), control, () => focusNotebookControl('[data-note-board]', id));
        return;
      }
      const ed = e.target.closest('[data-note-edit]');
      if (ed) {
        const id = ed.dataset.noteEdit;
        const row = ed.closest('.tg-note-list-row');
        edit(byId(id), ed, () => focusNotebookControl('[data-note-edit]', id), undefined, row);
        return;
      }
      const add = e.target.closest('[data-note-outline]');
      if (add) {
        const id = add.dataset.noteOutline;
        opts.onOutlineNote?.(id, add, () => focusNotebookControl('[data-note-outline]', id));
        return;
      }
      const button = e.target.closest('[data-note-jump]');
      if (!button) return;
      const id = button.dataset.noteJump;
      const a = byId(id);
      if (!a || !linkedPassage(a, placed.get(id))) return;
      // On a wide screen the list stays open beside the text, with the search, so
      // the reader can go on from note to note; on a phone the drawer covers the
      // passage, so it gives way to it.
      if (!overlay) { goTo(id); return; }
      showNoteMode('passage');
      setCollapsed(true);
      if (goTo(id) && e.detail === 0) {
        const marker = overlay ? Array.from(dots.children).find((el) => el.dataset.note === id) :
          cards.find((c) => c.id === id)?.el.querySelector('.tg-mcard-edit');
        (marker || toggle).focus({ preventScroll: true });
      }
    });


    const highlights = win.CSS && win.CSS.highlights && typeof win.Highlight === 'function' ? win.CSS.highlights : null;

    // --- the index, and annotations placed in it ----------------------------------

    function getIndex() {
      if (!index) index = buildIndex(doc);
      return index;
    }

    /** Where in the text the anchor's source line starts (for hints). Lines are counted from 1. */
    function hintFor(anchor) {
      const files = filesOf();
      const file = Math.max(0, anchor.file ? files.indexOf(anchor.file) : 0);
      const line = (anchor.line || 1) - 1;
      let best = null;
      for (const b of blocksOf()) {
        if ((b.file || 0) !== file) continue;
        if (b.line <= line || !best) best = b;
        if (b.line > line) break;
      }
      if (!best) return null;
      const t = getIndex().tops.get(best.el);
      return t == null ? null : t;
    }

    /** The source file and line of the block holding offset i. */
    function sourceAt(i) {
      const ix = getIndex();
      const at = toDom(ix, i);
      if (!at) return { file: filesOf()[0] || '', line: 1 };
      const blocks = blocksOf();
      const b = blocks.find((x) => x.el.contains(at.node));
      const files = filesOf();
      return b ? { file: files[b.file || 0] || '', line: b.line + 1 } : { file: files[0] || '', line: 1 };
    }

    function place() {
      placed = new Map();
      contexts = new Map();
      headings = null;
      headingNames = new Map();
      const objects = forLayout();
      if (!objects.length) return;
      const ix = getIndex();
      for (const a of objects) {
        const at = locate(ix.text, a.anchor || {}, hintFor(a.anchor || {}));
        if (at) placed.set(a.id, at);
      }
    }

    function rangeOf(start, end) {
      const ix = getIndex();
      const s = toDom(ix, start);
      const e = end === start ? s : toDom(ix, end, true);
      if (!s || !e) return null;
      const r = page.createRange();
      try {
        r.setStart(s.node, s.offset);
        r.setEnd(e.node, e.offset);
      } catch (err) {
        return null;
      }
      return r;
    }

    function paintHighlights() {
      if (!highlights) return;
      for (const c of COLORS) highlights.delete('tg-hl-' + c);
      if (!study) return;
      const by = {};
      for (const a of list) {
        const at = placed.get(a.id);
        if (!a.color || !at || at.end <= at.start) continue;
        const r = rangeOf(at.start, at.end);
        if (r) (by[a.color] = by[a.color] || []).push(r);
      }
      for (const c of Object.keys(by)) highlights.set('tg-hl-' + (COLORS.includes(c) ? c : 'yellow'), new win.Highlight(...by[c]));
    }

    function flash(a) {
      if (!highlights) return;
      highlights.delete('tg-hl-focus');
      const at = a && placed.get(a.id);
      if (!at) return;
      let { start, end } = at;
      if (end <= start) {
        // A note on a point: light up the word there.
        const text = getIndex().text;
        end = start;
        while (end < text.length && end - start < 24 && !isSpace(text[end])) end++;
        while (start > 0 && at.start - start < 24 && !isSpace(text[start - 1])) start--;
      }
      const r = rangeOf(start, end);
      if (r) highlights.set('tg-hl-focus', new win.Highlight(r));
    }

    // --- cards in the margin ------------------------------------------------------------

    let cards = []; // { el, top(): number | null }

    function texCards() {
      return Array.from(doc.querySelectorAll('.mnote')).map((m) => {
        const el = page.createElement('div');
        el.className = 'tg-mcard tg-mcard-tex ' + (m.classList.contains('mnote-todo') ? 'tg-mcard-todo' : 'tg-mcard-par');
        const c = m.style.getPropertyValue('--note-c');
        if (c) el.style.setProperty('--note-c', c);
        const body = m.querySelector('.mnote-body');
        el.innerHTML = body ? body.innerHTML : '';
        return { el, src: m, top: () => rectTop(m.getClientRects()[0]) };
      });
    }

    function noteBody(a) {
      const ink = inkSvg(a.ink) + boardOf(a);
      if (ink) return ink + ((a.note || '').trim() ? `<div class="tg-ink-text">${noteText(a)}</div>` : '');
      return noteText(a);
    }
    /** A board note shown large, in a dialog over the page. */
    function openBoard(a, opener, onClose) {
      const html = a && boardOf(a);
      if (!html) return;
      const dlg = page.createElement('dialog');
      dlg.className = 'tg-board-dialog';
      dlg.setAttribute('aria-label', 'Scratch pad note');
      dlg.innerHTML = '<div class="tg-board-dialog-top"><strong>Scratch pad note</strong><button type="button" class="tg-board-close" aria-label="Close" title="Close">×</button></div>' +
        html + ((a.note || '').trim() ? `<div class="tg-ink-text">${noteText(a)}</div>` : '');
      page.body.appendChild(dlg);
      const done = () => {
        dlg.remove();
        if (onClose) onClose();
        else if (opener && opener.isConnected) opener.focus({ preventScroll: true });
      };
      dlg.addEventListener('close', done);
      dlg.addEventListener('click', (e) => { if (e.target === dlg || e.target.closest('.tg-board-close')) dlg.close(); });
      if (dlg.showModal) dlg.showModal(); else dlg.setAttribute('open', '');
      fitBoards(dlg, boardRO);
      dlg.querySelector('.tg-board-close').focus({ preventScroll: true });
    }
    const hasNoteMarkup = (text) => /[$\\]/.test(text) || opts.noteLinks && /\]\(#/.test(text);
    // Hosts that do not draw note links (VS Code) show "[Lemma 2](#lem%3Aa)" as its title only.
    const NOTE_LINK = /\[([^\[\]\n]+)\]\(#[A-Za-z0-9_.:%~-]+\)/g;
    const shownNote = (text) => (opts.noteLinks ? text : text.replace(NOTE_LINK, '$1'));
    function renderNoteText(text) {
      const key = opts.noteRenderKey?.();
      if (key !== noteRenderKey) {
        noteRenderKey = key;
        noteHtml = new Map();
      }
      text = shownNote(text);
      if (noteHtml.has(text)) return noteHtml.get(text);
      const plain = plainHtml(text);
      if (!opts.renderNote || !hasNoteMarkup(text)) return plain;
      const cache = noteHtml;
      try {
        const result = opts.renderNote(text);
        if (typeof result === 'string') {
          cache.set(text, result);
          return result;
        }
        cache.set(text, plain);
        Promise.resolve(result).then((html) => {
          if (cache !== noteHtml || !cache.has(text) || typeof html !== 'string') return;
          cache.set(text, html);
          build();
        }, () => {});
      } catch (e) { /* keep the original note readable */ }
      return plain;
    }
    function noteText(a) {
      const text = a.note || '';
      return text.trim() ? renderNoteText(text) : '<span class="tg-mcard-empty">Empty note</span>';
    }

    function readerCards() {
      if (!study) return [];
      const out = [];
      for (const a of forLayout()) {
        const at = placed.get(a.id);
        const hasNote = typeof a.note === 'string' || a.id === provisionalCard;
        const lost = !at || (a.anchor && a.anchor.quote && at.end <= at.start);
        if (!hasNote && !lost) continue; // a highlight alone has no card
        const el = page.createElement('div');
        el.className = 'tg-mcard tg-mcard-user' + (lost ? ' tg-mcard-lost' : '');
        el.dataset.id = a.id;
        el.style.setProperty('--note-c', `var(--tg-hl-${COLORS.includes(a.color) ? a.color : 'yellow'})`);
        el.title = 'Drag to another line';
        el.innerHTML = `${lost ? '<div class="tg-mcard-tag">Text not found</div>' : ''}<span class="tg-mcard-tools">${a.board && boardOf(a) ? `<button type="button" class="tg-mcard-board" aria-label="Open the board large" title="Open the board large">${ICONS.expand}</button>` : ''}${hasNote ? `<button type="button" class="tg-mcard-edit" aria-label="Edit note" title="Edit note">${ICONS.edit}<span>Edit</span></button>` : ''}<button type="button" class="tg-mcard-del" aria-label="Delete" title="Delete">${ICONS.trash}</button></span>` +
          `<div class="tg-mcard-body">${lost && !hasNote ? `Highlight: “${escapeHtml((a.anchor.quote || '').slice(0, 80))}”` : noteBody(a)}</div>`;
        const top = () => {
          const p = placed.get(a.id);
          if (p) {
            const r = rangeOf(p.start, p.start);
            if (r) return rectTop(firstRect(r));
          }
          // Not found: by its source line.
          const h = hintFor(a.anchor || {});
          if (h == null) return null;
          const r = rangeOf(h, h);
          return r ? rectTop(firstRect(r)) : null;
        };
        out.push({ el, top, id: a.id });
      }
      return out;
    }

    function firstRect(r) {
      const rects = r.getClientRects();
      if (rects.length) return rects[0];
      const n = r.startContainer.nodeType === 3 ? r.startContainer.parentElement : r.startContainer;
      return n && n.getClientRects().length ? n.getBoundingClientRect() : null;
    }

    function rectTop(rect) {
      if (!rect || (!rect.width && !rect.height && !rect.top && !rect.left)) return null;
      return rect.top - pane.getBoundingClientRect().top + pane.scrollTop;
    }

    /** Make the cards again (the document or the notes changed). */
    function build() {
      if (editing) return; // not under the reader's typing; done when they finish
      const liveText = new Set(list.map((note) => note.note));
      for (const text of noteHtml.keys()) if (!liveText.has(text)) noteHtml.delete(text);
      const active = page.activeElement;
      const editFocus = active && layer.contains(active) && active.matches('.tg-mcard-edit')
        ? active.closest('.tg-mcard-user').dataset.id : null;
      const searchFocus = active === noteSearch;
      const modeFocus = noteModes.contains(active) ? active : null;
      const jumpFocus = noteList.contains(active) ? active.dataset.noteJump : null;
      const outlineFocus = noteList.contains(active) ? active.dataset.noteOutline : null;
      const editListFocus = noteList.contains(active) ? active.dataset.noteEdit : null;
      const deleteFocus = noteList.contains(active) ? active.dataset.noteDelete : null;
      const listScroll = noteList.scrollTop;
      // Swap the cards only: the rail (with the list of notes, which can be long)
      // stays where it is, as taking it out and back costs a whole layout.
      if (cards.length && cards[0].el.parentNode === layer && grip.parentNode === layer) {
        // the old cards sit together before the grip: take them out in one go
        const old = page.createRange();
        old.setStartBefore(cards[0].el);
        old.setEndBefore(grip);
        old.deleteContents();
      }
      cards = texCards().concat(readerCards());
      refreshDotPop();
      const keep = [grip, rail, dots].concat(inkLive ? [inkLive.svg] : []);
      for (const el of Array.from(layer.children)) if (!keep.includes(el)) el.remove();
      for (const el of keep) if (el.parentNode !== layer) layer.appendChild(el);
      const fixed = [toggle, nav, navMenu, noteModes, notebook];
      if (stick.children.length !== fixed.length || fixed.some((el, i) => stick.children[i] !== el)) stick.replaceChildren(...fixed);
      const fresh = page.createDocumentFragment();
      for (const c of cards) fresh.appendChild(c.el);
      layer.insertBefore(fresh, layer.firstChild);
      cards.forEach((c) => ro && ro.observe(c.el));
      if (noteMode === 'mine' && study && !collapsed) fillNotebook();
      layout();
      fitBoards(layer, boardRO);
      noteList.scrollTop = listScroll;
      if (searchFocus && !notebook.hidden) noteSearch.focus({ preventScroll: true });
      if (modeFocus && !noteModes.hidden) modeFocus.focus({ preventScroll: true });
      if (jumpFocus) focusNotebookControl('[data-note-jump]', jumpFocus);
      if (outlineFocus) focusNotebookControl('[data-note-outline]', outlineFocus);
      if (editListFocus) focusNotebookControl('[data-note-edit]', editListFocus);
      if (deleteFocus && rowEls.has(deleteFocus)) focusNotebookControl('[data-note-delete]', deleteFocus);
      if (editFocus) cards.find((c) => c.id === editFocus)?.el.querySelector('.tg-mcard-edit')?.focus({ preventScroll: true });
    }

    let frame = 0;
    function layoutSoon() {
      if (!frame) frame = win.requestAnimationFrame(() => { frame = 0; layout(); });
    }

    let marginW = 0;
    function placeToggle() {
      if (layer.hidden) return;
      // The sticky box stops where the text ends.
      rail.style.height = doc.offsetHeight + 'px';
    }

    function layout() {
      const on = (study && !collapsed && noteMode === 'mine') || cards.length > 0 || (penSeen && study) || !!inkLive;
      doc.classList.toggle('tg-with-margin', on);
      doc.classList.toggle('tg-margin-collapsed', on && collapsed);
      doc.classList.toggle('tg-margin-overlay', on && overlay);
      layer.classList.toggle('tg-margin-folded', collapsed);
      layer.classList.toggle('tg-margin-drawer', overlay && !collapsed);
      layer.classList.toggle('tg-drawer-open', overlay && !collapsed);
      layer.style.height = '';
      layer.hidden = !on;
      noteModes.hidden = !on || !study || collapsed || !!editing;
      const showNotebook = on && study && !collapsed && noteMode === 'mine' && (!editing || editingInList);
      notebook.hidden = !showNotebook;
      layer.classList.toggle('tg-margin-notebook', showNotebook);
      if (!on) return;
      const n = cards.length;
      const what = n === 1 ? '1 margin note' : n + ' margin notes';
      toggle.setAttribute('aria-expanded', String(!collapsed));
      toggle.title = collapsed ? 'Show the margin (' + what + ')' : 'Hide the margin';
      toggle.setAttribute('aria-label', toggle.title);
      updateNav();
      toggle.innerHTML = collapsed
        ? '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M10 3.5 5.5 8l4.5 4.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg><span class="tg-margin-count">' + n + '</span>'
        : '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
      dots.replaceChildren();
      if (dotPopFor && !dotPop.hidden && !dotPop.classList.contains('tg-sheet')) hideDotPop();
      if (collapsed) {
        // A strip at the right of the text, for the button and a dot per noted line.
        const cs = win.getComputedStyle(doc);
        layer.style.left = doc.offsetLeft + doc.offsetWidth - parseFloat(cs.paddingRight) + 6 + 'px';
        layer.style.width = '0px';
        placeToggle();
        placeDots();
        return;
      }
      const zoom = (parseFloat(win.getComputedStyle(doc).fontSize) || 18) / 18;
      const w = overlay
        ? Math.round(Math.min(320, pane.clientWidth * 0.8))
        : userW != null
          ? Math.min(userW, maxW())
          : Math.round(Math.min(240 * zoom, Math.max(130, pane.clientWidth * 0.26)));
      if (w !== marginW) {
        marginW = w;
        if (!overlay) doc.style.setProperty('--tg-margin-w', w + 'px');
      }
      const cs = win.getComputedStyle(doc);
      if (overlay) {
        // over the right of the text, the whole height of the document
        layer.style.left = pane.clientWidth - w + 'px';
        layer.style.height = Math.max(doc.offsetHeight, pane.clientHeight) + 'px';
      } else {
        layer.style.left = doc.offsetLeft + doc.offsetWidth - parseFloat(cs.paddingRight) + 20 + 'px';
      }
      layer.style.width = w + 'px';
      stick.style.setProperty('--tg-note-panel-w', w + 'px');
      const modesH = noteModes.offsetHeight;
      notebook.style.setProperty('--tg-note-modes-h', (modesH + 4) + 'px');
      notebook.style.setProperty('--tg-note-panel-h', Math.max(120, pane.clientHeight - modesH - 24) + 'px');
      grip.style.height = doc.offsetHeight + 'px';
      grip.setAttribute('aria-valuenow', String(w));
      placeToggle();
      // The cards are hidden under the list: placing them would only cost time.
      if (showNotebook) return;
      const want = cards.map((c) => ({ c, y: c.top() }));
      want.sort((a, b) => (a.y == null) - (b.y == null) || a.y - b.y);
      // All the reads first, then all the writes: a height read between two
      // moves would lay the page out again for every card.
      for (const { c, y } of want) c.el.hidden = y == null;
      for (const w of want) w.h = w.y == null ? 0 : w.c.el.offsetHeight;
      let bottom = noteModes.hidden ? -Infinity : noteModes.offsetHeight + 10 - GAP;
      for (const { c, y, h } of want) {
        if (y == null) continue;
        const top = Math.max(y, bottom + GAP);
        c.el.style.top = top + 'px';
        bottom = top + h;
      }
    }

    // --- dots beside the text, while the margin is folded ------------------------------
    //
    // Folded, each line with a note gets a small dot at the right edge of the
    // text (notes on the same line share one). Clicking or tapping a dot brings
    // the margin back and lights up that note's card.

    const dots = page.createElement('div');
    dots.className = 'tg-margin-dots';
    dots.addEventListener('pointerdown', (e) => e.stopPropagation());
    dots.addEventListener('click', (e) => {
      const b = e.target.closest && e.target.closest('.tg-mdot');
      if (!b) return;
      e.preventDefault();
      e.stopPropagation();
      // On a touch screen a tap shows the note in a sheet at the bottom first;
      // its "Show in margin" button opens the margin as a click does elsewhere.
      if (dotSheet()) {
        if (dotPopFor !== b || dotPop.hidden) showDotPop(b, true);
        return;
      }
      openFromDot(cards[Number(b.dataset.card)], e.detail === 0);
    });
    /** Open the margin on a dot's note and light it up (keyboard: focus its Edit button). */
    /** The card of the same note in the current cards (they are made again on an edit, a sync, a new paper). */
    const sameCard = (card) => card && (cards.includes(card) ? card : cards.find((x) => (card.src ? x.src === card.src : !!x.id && x.id === card.id)));
    function openFromDot(card, viaKeyboard) {
      hideDotPop();
      const c = sameCard(card);
      showNoteMode('passage');
      setCollapsed(false, true);
      if (!c) return;
      const t = c.src ? { key: c.src, mnote: c.src } : { key: c.id, note: list.find((a) => a.id === c.id) };
      current = { key: t.key, scroll: pane.scrollTop };
      pulse(t);
      if (viaKeyboard) c.el.querySelector('.tg-mcard-edit')?.focus({ preventScroll: true });
    }

    const kindOf = (c) => (c.src ? (c.src.classList.contains('mnote-todo') ? 'todo' : 'par') : 'mine');
    const DOT_KIND = { par: 'margin note', todo: 'todo note', mine: 'note of yours' };

    function placeDots() {
      const want = [];
      cards.forEach((c, i) => {
        const y = c.top();
        if (y != null) want.push({ c, i, y });
      });
      want.sort((a, b) => a.y - b.y);
      const groups = [];
      for (const w of want) {
        const g = groups[groups.length - 1];
        if (g && w.y - g[0].y < 12) g.push(w);
        else groups.push([w]);
      }
      for (const g of groups) {
        const first = g[0];
        const b = page.createElement('button');
        b.type = 'button';
        b.className = 'tg-mdot tg-mdot-' + kindOf(first.c);
        b.dataset.card = String(first.i);
        b.dataset.cards = g.map((w) => w.i).join(',');
        if (first.c.id) b.dataset.note = first.c.id;
        const c = first.c.el.style.getPropertyValue('--note-c');
        if (c) b.style.setProperty('--note-c', c);
        if (g.length > 1) b.classList.add('tg-mdot-more');
        b.style.top = first.y + 'px';
        const text = (first.c.el.querySelector('.tg-mcard-body') || first.c.el).textContent.trim().replace(/\s+/g, ' ');
        const what = g.length > 1 ? g.length + ' notes' : DOT_KIND[kindOf(first.c)];
        const label = 'Show the margin: ' + what + (text ? ' (“' + (text.length > 60 ? text.slice(0, 59) + '…' : text) + '”)' : '');
        // where the note itself pops up on hover, a tooltip would only cover it
        if (!popoverApi()) b.title = label;
        b.setAttribute('aria-label', label);
        dots.appendChild(b);
      }
    }

    // --- the note of a dot, without opening the margin ---------------------------------
    //
    // Hovering a dot (mouse, trackpad) pops its note up beside it; on a touch
    // screen a tap shows it in a sheet at the bottom of the window. Both use
    // src/popover.js where the host loads it; a click (or "Show in margin" in
    // the sheet) still opens the margin on the note.

    const popoverApi = () => (win.TeXglassPopover && typeof win.TeXglassPopover.place === 'function' ? win.TeXglassPopover : null);
    const dotSheet = () => !!(popoverApi() && popoverApi().sheet && popoverApi().sheet(win));
    const dotPop = page.createElement('div');
    dotPop.className = 'ref-popover tg-mdot-pop';
    dotPop.hidden = true;
    dotPop.setAttribute('role', 'dialog');
    dotPop.setAttribute('aria-label', 'Note');
    const dotPopBody = page.createElement('div');
    dotPopBody.className = 'ref-popover-body';
    dotPop.appendChild(dotPopBody);
    let dotPopFor = null;
    let dotPopGroup = []; // the cards shown
    let dotHide = 0;
    const KIND_LABEL = { par: 'Margin note', todo: 'Todo', mine: 'Your note' };

    function hideDotPop() {
      win.clearTimeout(dotHide);
      dotHide = 0;
      dotPopFor = null;
      dotPopGroup = [];
      if (!dotPop.hidden) dotPop.hidden = true;
    }
    /**
     * The notes were made again (new paper, notes synced or edited): show what
     * the open popup or sheet showed as it is now, or close it when its notes are gone.
     */
    function refreshDotPop() {
      if (dotPop.hidden || !dotPopGroup.length) return;
      const group = dotPopGroup.map(sameCard).filter(Boolean);
      if (!group.length || !dotPop.isConnected) {
        hideDotPop();
        return;
      }
      fillDotPop(group, dotPop.classList.contains('tg-sheet'));
    }
    function hideDotPopSoon() {
      win.clearTimeout(dotHide);
      dotHide = win.setTimeout(hideDotPop, 200);
    }
    dotPop.addEventListener('tg-sheet-close', () => { dotPopFor = null; dotPopGroup = []; });

    /** One note of a dot, as it reads in its card (without the card's buttons). */
    function dotNote(c) {
      const kind = kindOf(c);
      const box = page.createElement('div');
      box.className = 'tg-mdot-note tg-mdot-note-' + kind;
      const color = c.el.style.getPropertyValue('--note-c');
      if (color) box.style.setProperty('--note-c', color);
      const head = page.createElement('div');
      head.className = 'tg-mdot-note-kind';
      head.textContent = KIND_LABEL[kind];
      const body = page.createElement('div');
      body.className = 'tg-mdot-note-body';
      const src = c.src ? c.el : c.el.querySelector('.tg-mcard-body');
      body.innerHTML = src ? src.innerHTML : '';
      box.append(head, body);
      return box;
    }

    function showDotPop(b, asSheet) {
      const api = popoverApi();
      if (!api) return;
      const group = (b.dataset.cards || b.dataset.card || '').split(',').map(Number).map((i) => cards[i]).filter(Boolean);
      if (!group.length) return;
      win.clearTimeout(dotHide);
      dotHide = 0;
      fillDotPop(group, asSheet);
      if (dotPop.parentNode !== page.body) page.body.appendChild(dotPop);
      // in the paper's own type, at its zoom, as the note reads in the margin
      const docStyle = win.getComputedStyle(doc);
      dotPop.style.fontFamily = docStyle.fontFamily;
      dotPop.style.fontSize = 'calc(16px * ' + ((parseFloat(docStyle.fontSize) || 18) / 18) + ')';
      dotPop.style.width = Math.min(380, win.innerWidth - 32) + 'px';
      dotPop.hidden = false;
      dotPopFor = b;
      dotPopBody.scrollTop = 0;
      fitBoards(dotPopBody, boardRO);
      api.place(dotPop, b, { sheet: !!asSheet });
    }

    function fillDotPop(group, asSheet) {
      dotPopGroup = group;
      const parts = [];
      if (asSheet) {
        const head = page.createElement('div');
        head.className = 'tg-sheet-head';
        const go = page.createElement('button');
        go.type = 'button';
        go.className = 'tg-sheet-go';
        go.textContent = 'Show in margin';
        go.addEventListener('click', (e) => {
          e.preventDefault();
          openFromDot(dotPopGroup[0], false);
        });
        head.appendChild(go);
        parts.push(head);
      }
      for (const c of group) parts.push(dotNote(c));
      const keep = dotPopBody.scrollTop;
      dotPopBody.replaceChildren(...parts);
      dotPopBody.scrollTop = keep;
      if (!dotPop.hidden) fitBoards(dotPopBody, boardRO);
    }

    dots.addEventListener('mouseover', (e) => {
      if (dotSheet()) return; // a tap shows it there (above)
      const b = e.target.closest && e.target.closest('.tg-mdot');
      if (!b) return;
      if (dotPopFor === b && !dotPop.hidden) {
        win.clearTimeout(dotHide);
        return;
      }
      showDotPop(b, false);
    });
    dots.addEventListener('mouseout', (e) => {
      if (dotSheet() || dotPop.hidden) return;
      const b = e.target.closest && e.target.closest('.tg-mdot');
      if (!b || b.contains(e.relatedTarget) || dotPop.contains(e.relatedTarget)) return;
      hideDotPopSoon();
    });
    dots.addEventListener('focusin', (e) => {
      const b = e.target.closest && e.target.closest('.tg-mdot');
      if (b && !dotSheet() && b.matches(':focus-visible')) showDotPop(b, false);
    });
    dots.addEventListener('focusout', () => { if (!dotSheet()) hideDotPopSoon(); });
    dotPop.addEventListener('mouseenter', () => win.clearTimeout(dotHide));
    dotPop.addEventListener('mouseleave', (e) => {
      if (dotPop.classList.contains('tg-sheet') || (dotPopFor && dotPopFor.contains(e.relatedTarget))) return;
      hideDotPopSoon();
    });
    // a link in a note (to a result, an equation) goes there, as it does in the margin
    dotPop.addEventListener('click', (e) => {
      if (e.target.closest && e.target.closest('a[href^="#"]')) hideDotPop();
    });
    page.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !dotPop.hidden && !dotPop.classList.contains('tg-sheet')) hideDotPop();
    });
    pane.addEventListener('scroll', () => {
      if (!dotPop.hidden && !dotPop.classList.contains('tg-sheet')) hideDotPop();
    }, { passive: true });

    const ro = typeof win.ResizeObserver === 'function' ? new win.ResizeObserver(layoutSoon) : null;
    if (ro) {
      ro.observe(doc);
      ro.observe(pane);
    } else {
      win.addEventListener('resize', layoutSoon);
    }

    // --- jumping from note to note ---------------------------------------------------------
    //
    // Two arrows under the fold button (and N, Shift+N) go to the next or the
    // previous note, in the order of the text: the author's \marginpar and \todo
    // notes and the reader's own notes and highlights. A menu (or the filter
    // button) narrows the jumps to one kind; the other cards fade meanwhile.

    const KINDS = [
      { id: 'all', label: 'All notes' },
      { id: 'par', label: 'Margin notes' },
      { id: 'todo', label: 'Todo notes' },
      { id: 'mine', label: 'My notes and highlights' },
    ];
    let filter = KINDS.some((k) => k.id === opts.filter) ? opts.filter : 'all';
    let current = null; // { key, scroll }: the note jumped to last, and where the pane was then
    let pulseTimer = 0;
    const svg = (d) => `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="${d}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
    const nav = page.createElement('div');
    nav.className = 'tg-margin-nav';
    nav.setAttribute('role', 'group');
    nav.setAttribute('aria-label', 'Jump between notes');
    nav.innerHTML =
      `<button type="button" class="tg-mnav-prev">${svg('M3.5 10 8 5.5l4.5 4.5')}</button>` +
      `<button type="button" class="tg-mnav-next">${svg('M3.5 6 8 10.5 12.5 6')}</button>` +
      `<button type="button" class="tg-mnav-filter" aria-haspopup="menu" aria-expanded="false">${svg('M2.5 4h11M4.5 8h7M6.5 12h3')}</button>`;
    const navMenu = page.createElement('div');
    navMenu.className = 'tg-mnav-menu';
    navMenu.setAttribute('role', 'menu');
    navMenu.setAttribute('aria-label', 'Jump between');
    navMenu.hidden = true;
    const prevBtn = nav.querySelector('.tg-mnav-prev');
    const nextBtn = nav.querySelector('.tg-mnav-next');
    const filterBtn = nav.querySelector('.tg-mnav-filter');
    // Clicks here are not clicks on the text below.
    nav.addEventListener('pointerdown', (e) => e.stopPropagation());
    navMenu.addEventListener('pointerdown', (e) => e.stopPropagation());
    prevBtn.addEventListener('click', (e) => { e.preventDefault(); go(-1); });
    nextBtn.addEventListener('click', (e) => { e.preventDefault(); go(1); });
    filterBtn.addEventListener('click', (e) => {
      e.preventDefault();
      showMenu(navMenu.hidden);
    });
    navMenu.addEventListener('click', (e) => {
      const b = e.target.closest && e.target.closest('[data-kind]');
      if (!b) return;
      setFilter(b.dataset.kind, true);
      showMenu(false);
      filterBtn.focus();
    });
    navMenu.addEventListener('keydown', (e) => {
      const items = Array.from(navMenu.querySelectorAll('[data-kind]'));
      const i = items.indexOf(page.activeElement);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        showMenu(false);
        filterBtn.focus();
      } else if (e.key === 'Tab') {
        showMenu(false);
      }
    });
    page.addEventListener('pointerdown', () => { if (!navMenu.hidden) showMenu(false); });

    /** The kind of each note there is, in the order of the text: { kind, key, range, card }. */
    function targets() {
      const out = [];
      doc.querySelectorAll('.mnote').forEach((m) => {
        const r = page.createRange();
        r.setStartBefore(m);
        r.collapse(true);
        out.push({ kind: m.classList.contains('mnote-todo') ? 'todo' : 'par', key: m, mnote: m, range: r });
      });
      if (study) {
        for (const a of list) {
          const at = placed.get(a.id);
          if (!at) continue;
          const r = rangeOf(at.start, at.end);
          if (r) out.push({ kind: 'mine', key: a.id, note: a, range: r });
        }
      }
      out.sort((x, y) => x.range.compareBoundaryPoints(win.Range.START_TO_START, y.range));
      return out;
    }

    /** Where a note is, in the pane's scrolled coordinates; its block's top if it is not laid out. */
    function rectOf(t) {
      let rect = t.mnote ? t.mnote.getClientRects()[0] : firstRect(t.range);
      if (!rect || (!rect.width && !rect.height && !rect.top && !rect.left)) {
        let n = t.range.startContainer;
        if (n.nodeType !== 1) n = n.parentElement;
        while (n && n.parentElement && n.parentElement !== doc) n = n.parentElement;
        rect = n && n.getBoundingClientRect ? n.getBoundingClientRect() : null;
      }
      return rect;
    }

    const matches = (t) => filter === 'all' || t.kind === filter;

    function counts(all) {
      const c = { all: all.length, par: 0, todo: 0, mine: 0 };
      for (const t of all) c[t.kind]++;
      return c;
    }

    function updateNav() {
      const c = counts(targets());
      if (filter !== 'all' && !c[filter]) filter = 'all';
      const kinds = KINDS.filter((k) => k.id !== 'all' && c[k.id]).length;
      layer.dataset.filter = filter;
      const what = filter === 'all' ? 'note' : { par: 'margin note', todo: 'todo note', mine: 'note of yours' }[filter];
      prevBtn.title = `Previous ${what} (Shift+N)`;
      nextBtn.title = `Next ${what} (N)`;
      prevBtn.setAttribute('aria-label', prevBtn.title);
      nextBtn.setAttribute('aria-label', nextBtn.title);
      prevBtn.disabled = nextBtn.disabled = !c[filter];
      // Only one kind of note: nothing to choose between.
      filterBtn.hidden = kinds < 2 && filter === 'all';
      const label = KINDS.find((k) => k.id === filter).label;
      filterBtn.title = `Jump between: ${label.toLowerCase()}`;
      filterBtn.setAttribute('aria-label', filterBtn.title);
      filterBtn.classList.toggle('tg-mnav-on', filter !== 'all');
      navMenu.innerHTML = KINDS.filter((k) => k.id === 'all' || c[k.id]).map((k) =>
        `<button type="button" role="menuitemradio" aria-checked="${k.id === filter}" data-kind="${k.id}"><span>${k.label}</span><span class="tg-mnav-n">${c[k.id]}</span></button>`).join('');
    }

    function showMenu(on) {
      navMenu.hidden = !on;
      filterBtn.setAttribute('aria-expanded', String(on));
      if (on) {
        updateNav();
        const sel = navMenu.querySelector('[aria-checked="true"]') || navMenu.querySelector('button');
        if (sel) sel.focus();
      }
    }

    function setFilter(kind, save) {
      if (!KINDS.some((k) => k.id === kind)) kind = 'all';
      filter = kind;
      current = null;
      updateNav();
      if (save && opts.onFilter) opts.onFilter(filter);
    }

    /** Jump to the next (dir 1) or the previous (dir -1) note of the kind chosen. Returns the note, or null. */
    function go(dir) {
      if (layer.hidden) return null;
      if (noteMode === 'mine') showNoteMode('passage');
      const all = targets().filter(matches);
      if (!all.length) return null;
      let i = -1;
      const at = current && (current.scroll == null || Math.abs(pane.scrollTop - current.scroll) < 4)
        ? all.findIndex((t) => t.key === current.key) : -1;
      if (at >= 0) {
        i = at + dir;
      } else {
        // From the middle of the pane, where a jump puts a note.
        const p = pane.getBoundingClientRect();
        const mid = p.top + pane.clientHeight / 2;
        const ys = all.map((t) => { const r = rectOf(t); return r ? r.top + r.height / 2 : null; });
        if (dir > 0) i = ys.findIndex((y) => y != null && y > mid + 8);
        else for (let k = ys.length - 1; k >= 0; k--) if (ys[k] != null && ys[k] < mid - 8) { i = k; break; }
        if (i < 0) i = dir > 0 ? all.length : -1;
      }
      // Past the last note, around to the first (and back).
      i = (i + all.length) % all.length;
      const t = all[i];
      current = { key: t.key, scroll: null };
      const done = () => { if (current && current.key === t.key) current.scroll = pane.scrollTop; };
      const target = { getBoundingClientRect: () => rectOf(t) || { top: 0, height: 0 } };
      if (win.TeXglassScroll) win.TeXglassScroll.to(pane, target, { align: 'center', smooth: true, done });
      else {
        const r = target.getBoundingClientRect();
        const p = pane.getBoundingClientRect();
        pane.scrollTop += r.top + r.height / 2 - (p.top + pane.clientHeight / 2);
        done();
      }
      pulse(t);
      return { kind: t.kind, index: i, count: all.length };
    }

    /** Light up the note jumped to: its card, and its place in the text. */
    function pulse(t) {
      win.clearTimeout(pulseTimer);
      layer.querySelectorAll('.tg-mcard-pulse').forEach((el) => el.classList.remove('tg-mcard-pulse'));
      doc.querySelectorAll('.tg-mnote-pulse').forEach((el) => el.classList.remove('tg-mnote-pulse'));
      const card = cards.find((c) => (t.mnote ? c.src === t.mnote : c.id === t.key));
      if (card) {
        void card.el.offsetWidth; // start the animation again
        card.el.classList.add('tg-mcard-pulse');
      }
      if (t.mnote) t.mnote.classList.add('tg-mnote-pulse');
      if (t.note) flash(t.note);
      pulseTimer = win.setTimeout(() => {
        layer.querySelectorAll('.tg-mcard-pulse').forEach((el) => el.classList.remove('tg-mcard-pulse'));
        doc.querySelectorAll('.tg-mnote-pulse').forEach((el) => el.classList.remove('tg-mnote-pulse'));
        if (t.note && highlights) highlights.delete('tg-hl-focus');
      }, 1600);
    }

    // N and Shift+N, outside text fields and dialogs.
    const typing = (el) => !!el && (el.isContentEditable || /^(TEXTAREA|SELECT)$/.test(el.tagName) ||
      (el.tagName === 'INPUT' && !/^(checkbox|radio|button|submit|reset|range|color|file|image)$/i.test(el.type)));
    if (opts.keys !== false) {
      page.addEventListener('keydown', (e) => {
        if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || (e.key !== 'n' && e.key !== 'N')) return;
        if (typing(e.target) || page.querySelector('dialog[open]') || layer.hidden) return;
        if (!go(e.shiftKey ? -1 : 1)) return;
        e.preventDefault();
      });
    }

    // --- changing annotations -----------------------------------------------------------

    function changed() {
      place();
      paintHighlights();
      build();
      if (opts.save) opts.save(list.map((a) => Object.assign({}, a)));
      if (opts.onPins) opts.onPins();
    }

    function anchorFor(start, end) {
      const ix = getIndex();
      const src = sourceAt(start);
      return Object.assign({ file: src.file, line: src.line }, describe(ix.text, start, end));
    }

    function add(start, end, fields) {
      const a = Object.assign({ id: newId(), anchor: anchorFor(start, end), created: new Date().toISOString() }, fields);
      list.push(a);
      return a;
    }

    const byId = (id) => list.find((a) => a.id === id);

    function remove(id) {
      list = list.filter((a) => a.id !== id);
      changed();
    }

    // --- the selection bar ----------------------------------------------------------------

    const bar = page.createElement('div');
    bar.className = 'tg-hlbar';
    bar.hidden = true;
    bar.setAttribute('role', 'toolbar');
    bar.setAttribute('aria-label', 'Highlight');
    bar.innerHTML = COLORS.map((c) => `<button type="button" class="tg-swatch" data-color="${c}" style="--sw: var(--tg-hl-${c})" aria-label="Highlight ${c}" title="Highlight ${c}"></button>`).join('') +
      `<button type="button" class="tg-hlbar-note" aria-label="Add note" title="Add note">${ICONS.note}<span>Add note</span></button>` +
      `<button type="button" class="tg-hlbar-pin" aria-pressed="false" aria-label="Pin this text" title="Pin this text: it joins My pins in the Pins tab, to come back to">${ICONS.pin}<span class="tg-hlbar-pin-t">Pin</span></button>` +
      `<button type="button" class="tg-hlbar-del" aria-label="Remove highlight" title="Remove highlight">${ICONS.trash}</button>` +
      (opts.onAsk ? '<button type="button" class="tg-hlbar-ask" title="askAI: copy a prompt about this passage (with the statement, definitions and notation it needs) for Claude or ChatGPT">askAI</button>' : '');
    pane.appendChild(bar);
    let barFor = null; // { start, end } of a selection, or { id } of a highlight

    // The system's own menu for a selection (copy, look up, share on phones and
    // tablets; Edge's mini menu on a computer) opens above the selected text, with
    // drag handles under it on a touch screen. So the bar goes below the selection,
    // past the handles on a touch screen, and above it only when there is no room
    // below, then far enough up to clear that menu.
    const BAR_GAP = 8;
    const BAR_GAP_TOUCH = 36; // under the selection handles
    const NATIVE_MENU = 56; // room the system's menu takes above a selection
    let lastPointer = 'mouse';
    const touchy = () => lastPointer === 'touch' || lastPointer === 'pen' ||
      !!(win.matchMedia && win.matchMedia('(hover: none) and (pointer: coarse)').matches);

    /** The bar's top (in the window) for a selection at `rect`: below it, else above. */
    function barTop(rect, h, viewTop, viewBottom, touch) {
      const below = rect.bottom + (touch ? BAR_GAP_TOUCH : BAR_GAP);
      if (below + h <= viewBottom - 4) return below;
      const above = rect.top - h - (touch ? NATIVE_MENU + BAR_GAP : BAR_GAP);
      if (above >= viewTop + 4) return above;
      // a selection taller than the window: the bottom edge of what is in view
      return Math.max(viewTop + 4, viewBottom - h - 4);
    }

    function showBar(rect, target) {
      barFor = target;
      bar.classList.toggle('tg-hlbar-existing', !!target.id);
      const pinOn = !!(target.id && byId(target.id) && byId(target.id).pin);
      const pinB = bar.querySelector('.tg-hlbar-pin');
      pinB.setAttribute('aria-pressed', String(pinOn));
      pinB.setAttribute('aria-label', pinOn ? 'Unpin this text' : 'Pin this text');
      pinB.title = pinOn ? 'Pinned: click to unpin (the highlight stays)' : 'Pin this text: it joins My pins in the Pins tab, to come back to';
      bar.hidden = false;
      const p = pane.getBoundingClientRect();
      const w = bar.offsetWidth;
      const left = Math.max(4, Math.min(rect.left + rect.width / 2 - w / 2 - p.left + pane.scrollLeft, pane.clientWidth - w - 4));
      const vv = win.visualViewport;
      const viewTop = Math.max(p.top, vv ? vv.offsetTop : 0);
      const viewBottom = Math.min(p.bottom, vv ? vv.offsetTop + vv.height : win.innerHeight);
      const top = barTop(rect, bar.offsetHeight, viewTop, viewBottom, touchy());
      bar.style.left = left + 'px';
      bar.style.top = top - p.top + pane.scrollTop + 'px';
    }
    function hideBar() {
      bar.hidden = true;
      barFor = null;
    }

    function selectionInDoc() {
      const sel = win.getSelection();
      if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
      const r = sel.getRangeAt(0);
      if (!doc.contains(r.commonAncestorContainer)) return null;
      const ix = getIndex();
      let start = fromDom(ix, r.startContainer, r.startOffset);
      let end = fromDom(ix, r.endContainer, r.endOffset);
      while (start < end && isSpace(ix.text[start])) start++;
      while (end > start && isSpace(ix.text[end - 1])) end--;
      if (end <= start) return null;
      return { start, end, rect: r.getBoundingClientRect() };
    }

    function onPointerUp(e) {
      if (e.pointerType) lastPointer = e.pointerType;
      if (!study || e.button !== 0 || bar.contains(e.target)) return;
      setTimeout(() => {
        const s = selectionInDoc();
        if (s) {
          showBar(s.rect, { start: s.start, end: s.end });
          return;
        }
        if (e.target.closest && e.target.closest('a, button, .fold-toggle')) return hideBar();
        // A click on a highlight: change its colour, add a note or remove it.
        const i = offsetAtPoint(e.clientX, e.clientY, false);
        const hit = i == null ? null : list.find((a) => {
          const at = placed.get(a.id);
          return a.color && at && at.start <= i && i < at.end;
        });
        if (hit) {
          const at = placed.get(hit.id);
          const r = rangeOf(at.start, at.end);
          showBar(r ? r.getBoundingClientRect() : { left: e.clientX, top: e.clientY, width: 0, bottom: e.clientY }, { id: hit.id });
        } else {
          hideBar();
        }
      }, 0);
    }
    doc.addEventListener('pointerup', onPointerUp);
    doc.addEventListener('pointerdown', (e) => { if (e.pointerType) lastPointer = e.pointerType; });
    page.addEventListener('keyup', (e) => {
      if (!study || !e.shiftKey) return;
      const s = selectionInDoc();
      if (s) showBar(s.rect, { start: s.start, end: s.end });
    });
    // A long press selects text on a touch screen without a pointerup the page
    // sees, and the handles change it afterwards: show the bar once it settles.
    let settle = null;
    page.addEventListener('selectionchange', () => {
      const s = selectionInDoc();
      if (barFor && !barFor.id && !s) hideBar();
      clearTimeout(settle);
      if (!study || !s || !touchy()) return;
      settle = setTimeout(() => {
        const now = selectionInDoc();
        if (now) showBar(now.rect, { start: now.start, end: now.end });
      }, 350);
    });
    page.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !bar.hidden) hideBar();
    });
    // Keep the selection while the bar is clicked.
    bar.addEventListener('mousedown', (e) => e.preventDefault());
    bar.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b || !barFor) return;
      const target = barFor;
      let a = target.id ? byId(target.id) : null;
      if (b.dataset.color) {
        if (a) a.color = b.dataset.color;
        else a = add(target.start, target.end, { color: b.dataset.color });
        win.getSelection().removeAllRanges();
        hideBar();
        changed();
      } else if (b.classList.contains('tg-hlbar-note')) {
        if (editing) return;
        if (!a) a = newNote(target.start, target.end, { color: 'yellow' });
        win.getSelection().removeAllRanges();
        hideBar();
        edit(a, b);
      } else if (b.classList.contains('tg-hlbar-pin')) {
        // a pinned passage is a highlight (yellow unless it has a colour) marked pin: it syncs with the notes
        const fresh = !a; // Undo on the pin list's bar takes a new highlight away again
        if (!a) a = add(target.start, target.end, { color: 'yellow', pin: true });
        else if (a.pin) delete a.pin;
        else a.pin = true;
        win.getSelection().removeAllRanges();
        hideBar();
        changed();
        // the pin list offers a note and a set for it at once (src/pins.js)
        if (a.pin && typeof win.CustomEvent === 'function') page.dispatchEvent(new win.CustomEvent('texglass:pinned', { detail: { key: 'text:' + a.id, created: fresh } }));
      } else if (b.classList.contains('tg-hlbar-del') && a) {
        hideBar();
        remove(a.id);
      } else if (b.classList.contains('tg-hlbar-ask') && opts.onAsk) {
        // askAI (src/askai.js): the selection, or the highlight clicked
        const at = a ? placed.get(a.id) : target;
        const r = at && rangeOf(at.start, at.end);
        const rect = bar.getBoundingClientRect();
        hideBar();
        if (r) opts.onAsk(r, rect);
      }
    });

    // --- where a point on screen is in the text ---------------------------------------------

    function caretAt(x, y) {
      if (page.caretPositionFromPoint) {
        const p = page.caretPositionFromPoint(x, y);
        return p ? { node: p.offsetNode, offset: p.offset } : null;
      }
      if (page.caretRangeFromPoint) {
        const r = page.caretRangeFromPoint(x, y);
        return r ? { node: r.startContainer, offset: r.startOffset } : null;
      }
      return null;
    }

    /** The start of the word at offset i (a note on a point goes before a word, not inside it). */
    function wordStart(i) {
      if (i == null) return i;
      const text = getIndex().text;
      let j = i;
      while (j > 0 && i - j < 40 && !isSpace(text[j - 1])) j--;
      return j > 0 && !isSpace(text[j - 1]) ? i : j;
    }

    /** The text offset at a point; with clamp, a point in the margin counts as the end of that line. */
    function offsetAtPoint(x, y, clamp) {
      if (clamp) {
        const r = doc.getBoundingClientRect();
        const cs = win.getComputedStyle(doc);
        const left = r.left + parseFloat(cs.paddingLeft) + 2;
        const right = r.right - parseFloat(cs.paddingRight) - 2;
        x = Math.max(left, Math.min(right, x));
      }
      const c = caretAt(x, y);
      if (!c || !doc.contains(c.node)) {
        if (!clamp) return null;
        // Between paragraphs: the block at that height.
        const el = page.elementFromPoint(x, y);
        const block = el && el.closest && el.closest('.src-block');
        if (!block || !doc.contains(block)) return null;
        const t = getIndex().tops.get(block);
        return t == null ? null : t;
      }
      return fromDom(getIndex(), c.node, c.offset);
    }

    // --- editing a note ----------------------------------------------------------------

    function newNote(start, end, fields) {
      draft = Object.assign({ id: newId(), anchor: anchorFor(start, end), created: new Date().toISOString(), note: '' }, fields);
      return draft;
    }

    /** Copy only the equation drawing and plain passage text, never the paper's controls. */
    function passageExcerpt(a, at) {
      const ix = at && getIndex();
      const saved = a.anchor?.quote || '';
      const quote = saved || (at ? ix.text.slice(at.start, at.start + NOTE_EXCERPT + 1) : '');
      const clipped = quote.length > NOTE_EXCERPT;
      const shorten = (text) => clipped ? text.slice(0, NOTE_EXCERPT - 3).trimEnd() + '…' : text;
      const plain = { quote: shorten(quote), quoteHtml: escapeHtml(shorten(quote)) };
      if (!linkedPassage(a, at)) return plain;
      const end = saved ? at.end : ix.text.length;
      const truncated = end - at.start > NOTE_EXCERPT;
      const limit = Math.min(end, at.start + (truncated ? NOTE_EXCERPT - 3 : NOTE_EXCERPT));
      const range = rangeOf(at.start, limit);
      if (!range || range.collapsed) return plain;
      // A highlight may start or stop inside KaTeX's visual glyphs. Do not
      // split the drawing, even if the text excerpt ends within the formula.
      const mathAt = (node) => (node.nodeType === 1 ? node : node.parentElement)?.closest('.math');
      const firstMath = mathAt(range.startContainer);
      const lastMath = mathAt(range.endContainer);
      if (firstMath) range.setStartBefore(firstMath);
      if (lastMath) range.setEndAfter(lastMath);
      const fragment = range.cloneContents();
      if (!fragment.querySelector('.katex')) return plain;
      let hasMath = false;
      function read(node) {
        if (node.nodeType === 3) return escapeHtml(node.data.replace(/\s+/g, ' '));
        if (node.matches?.(SKIP + ', button, .tg-progress-mark, .ref-preview')) return '';
        if (node.matches?.('.katex-display')) {
          const drawing = node.querySelector(':scope > .katex');
          if (drawing) return '<span class="katex-display">' + read(drawing) + '</span>';
        }
        if (node.matches?.('.katex')) {
          hasMath = true;
          // On long papers the viewer may have put away the visual markup of
          // an offscreen equation; this is its original KaTeX HTML, not TeX.
          const lazy = node.querySelector(':scope > .katex-html.tg-lazy');
          return lazy?.dataset.h == null ? node.outerHTML : '<span class="katex">' + lazy.dataset.h + '</span>';
        }
        const text = Array.from(node.childNodes, read).join('');
        return node.matches?.(BLOCKISH) ? text + ' ' : text;
      }
      const html = read(fragment).trim();
      if (!hasMath) return plain;
      return { quote: plain.quote, quoteHtml: html + (truncated ? '…' : '') };
    }

    function noteContext(a) {
      const at = placed.get(a.id);
      const point = at && toDom(getIndex(), at.start);
      const el = point && (point.node.nodeType === 1 ? point.node : point.node.parentElement);
      const proof = el?.closest('.proof');
      let result = el?.closest('.theorem');
      if (!result && proof) {
        const before = proof.closest('.src-block')?.previousElementSibling || proof.previousElementSibling;
        result = before?.matches('.theorem') ? before : before?.querySelector('.theorem');
      }
      const name = result?.querySelector('.thm-name')?.textContent.trim();
      let head, section;
      if (el) {
        // the last heading that holds el or comes before it (headings are in document order)
        if (!headings) headings = Array.from(doc.querySelectorAll(':is(h1, h2, h3, h4, h5, h6):is(.part, .chapter, .section, .subsection, .subsubsection, .appendix)'));
        const upTo = (h) => h.contains(el) || !!(h.compareDocumentPosition(el) & win.Node.DOCUMENT_POSITION_FOLLOWING);
        let lo = 0;
        let hi = headings.length;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (upTo(headings[mid])) lo = mid + 1;
          else hi = mid;
        }
        head = headings[lo - 1];
      }
      if (head) {
        section = headingNames.get(head);
        if (section == null) {
          const num = head.querySelector('.secnum');
          const all = head.textContent;
          const rest = num ? all.replace(num.textContent, '') : all;
          section = [num?.textContent.trim(), rest.trim()].filter(Boolean).join(' ');
          headingNames.set(head, section);
        }
      }
      const where = [proof && name ? 'Proof of ' + name : name, section].filter(Boolean).join(' · ');
      return { where: where || (proof ? 'Proof' : 'This passage'), ...passageExcerpt(a, at) };
    }

    /**
     * Open the note editor. listRow: a row of All my notes; on a wide screen the editor
     * opens in that row (the margin cards are hidden behind the list), and saving keeps
     * the list open on a phone too.
     */
    function edit(a, opener, onFinish, draftText, listRow) {
      if (!a || editing) return;
      const wasCollapsed = collapsed;
      const scrollTop = pane.scrollTop;
      const mobile = overlay;
      const fresh = typeof a.note !== 'string' || draft === a;
      place();
      const inRow = !mobile && listRow && listRow.isConnected ? listRow : null;
      if (!mobile && !inRow) {
        provisionalCard = a.id;
        build();
        if (collapsed) setCollapsed(false, false);
      }
      const card = inRow ? null : cards.find((c) => c.id === a.id)?.el;
      if (!mobile && !inRow && !card) { draft = null; provisionalCard = null; return; }
      editing = a.id;
      editingInList = !!inRow;
      const editor = page.createElement(mobile ? 'dialog' : 'div');
      editor.className = 'tg-mnote-editor' + (mobile ? ' tg-mnote-sheet' : '');
      editor.setAttribute('aria-label', fresh ? 'Add note' : 'Edit note');
      const { where, quoteHtml } = noteContext(a);
      const ink = inkSvg(a.ink) + boardOf(a);
      editor.innerHTML = '<strong class="tg-mnote-title">' + (fresh ? 'Add note' : 'Edit note') + '</strong>' +
        '<div class="tg-mnote-where">' + escapeHtml(where) + '</div>' +
        (quoteHtml ? '<blockquote class="tg-mnote-quote">' + quoteHtml + '</blockquote>' : '') + ink +
        '<label class="tg-mnote-label">Note text<textarea aria-label="Note text" class="tg-mcard-input" rows="3" placeholder="$…$ inline · $$…$$ on its own line"></textarea></label>' +
        (opts.renderNote ? '<div class="tg-mnote-preview" role="region" aria-label="Note math preview" hidden></div>' : '') +
        '<div class="tg-mnote-actions"><button type="button" class="tg-mnote-cancel">Cancel</button><button type="button" class="tg-mnote-save">Save</button></div>';
      const ta = editor.querySelector('textarea');
      const originalText = (a.note || '').trimEnd();
      ta.value = draftText ?? a.note ?? '';
      readEditorDraft = () => ta.value.trimEnd() === originalText ? null
        : { note: { ...a }, fresh: draft === a, text: ta.value };
      const mathPreview = editor.querySelector('.tg-mnote-preview');
      let mathTimer;
      function previewMath() {
        if (!mathPreview) return;
        win.clearTimeout(mathTimer);
        const text = ta.value;
        mathPreview.hidden = true;
        if (!mobile) layoutSoon();
        if (!hasNoteMarkup(text)) return;
        mathTimer = win.setTimeout(async () => {
          try {
            const html = await opts.renderNote(shownNote(text));
            if (!editor.isConnected || ta.value !== text || typeof html !== 'string') return;
            mathPreview.innerHTML = html;
            mathPreview.hidden = !mathPreview.querySelector('.katex, [data-tg-note-source]');
            if (!mobile) layoutSoon();
          } catch (e) { /* keep the plain-text editor available */ }
        }, 120);
      }
      ta.addEventListener('input', previewMath);
      const vv = win.visualViewport;
      const sizeSheet = () => {
        if (!mobile || !vv) return;
        editor.style.setProperty('--tg-keyboard-inset', Math.max(0, win.innerHeight - vv.height - vv.offsetTop) + 'px');
        editor.style.setProperty('--tg-visual-height', vv.height + 'px');
      };
      function closeEditor() {
        win.clearTimeout(mathTimer);
        if (mobile) {
          vv?.removeEventListener('resize', sizeSheet);
          vv?.removeEventListener('scroll', sizeSheet);
          editor.close();
        }
        editor.remove();
        if (inRow) {
          inRow.classList.remove('tg-note-list-editing');
          rowEls.delete(a.id); // drawn again from the note as it is now
        }
        editing = null;
        editingInList = false;
        dismissEditor = null;
        readEditorDraft = null;
        provisionalCard = null;
        draft = null;
      }
      dismissEditor = closeEditor;
      function finish(keep) {
        if (dismissEditor !== closeEditor) return;
        const wasDraft = draft === a;
        const value = ta.value.trimEnd();
        const changedText = keep && value !== originalText;
        const tookIncoming = !!incoming;
        if (incoming) {
          // Notes came in while this one was being written: take them in, then apply this edit to them.
          list = cleanAnnotations(incoming);
          incoming = null;
          if (!wasDraft) {
            const now = byId(a.id);
            if (now) {
              a = now;
            } else if (changedText) list.push(a); // a deliberate edit can restore this note
          }
        }
        if (changedText) {
          if (value || a.ink || a.board) {
            a.note = value;
            if (wasDraft) list.push(a);
          } else if (!wasDraft) {
            if (a.color || a.pin) delete a.note;
            else list = list.filter((x) => x !== a);
          }
        }
        closeEditor();
        if (mobile && keep && !listRow) setCollapsed(true);
        else if (!keep && wasCollapsed) setCollapsed(true);
        if (changedText && (!wasDraft || value)) changed();
        else if (tookIncoming) { refresh(); if (opts.onPins) opts.onPins(); }
        else { place(); build(); }
        pane.scrollTop = scrollTop;
        if (onFinish?.()) return;
        const trigger = collapsed ? Array.from(dots.children).find((b) => b.dataset.note === a.id) :
          cards.find((c) => c.id === a.id)?.el.querySelector('.tg-mcard-edit');
        (trigger || (opener?.isConnected && !opener.closest('[hidden]') ? opener : pad)).focus({ preventScroll: true });
      }
      editor.querySelector('.tg-mnote-save').addEventListener('click', () => finish(true));
      editor.querySelector('.tg-mnote-cancel').addEventListener('click', () => finish(false));
      editor.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) {
          e.preventDefault();
          e.stopPropagation();
          finish(e.key !== 'Escape');
        }
      });
      if (mobile) {
        editor.addEventListener('cancel', (e) => { e.preventDefault(); finish(false); });
        vv?.addEventListener('resize', sizeSheet);
        vv?.addEventListener('scroll', sizeSheet);
        sizeSheet();
        page.body.appendChild(editor);
        editor.showModal();
      } else {
        if (inRow) {
          inRow.replaceChildren(editor);
          inRow.classList.add('tg-note-list-editing');
        } else {
          card.querySelector('.tg-mcard-body').replaceChildren(editor);
          card.classList.add('tg-mcard-editing');
        }
        const grow = () => {
          ta.style.height = 'auto';
          ta.style.height = ta.scrollHeight + 'px';
          layoutSoon();
        };
        ta.addEventListener('input', grow);
        grow();
        layout();
      }
      pane.scrollTop = scrollTop;
      fitBoards(editor, boardRO);
      ta.focus({ preventScroll: true });
      previewMath();
    }

    layer.addEventListener('click', (e) => {
      const card = e.target.closest('.tg-mcard-user');
      if (!card) return;
      if (e.target.closest('.tg-mcard-del')) remove(card.dataset.id);
      else if (e.target.closest('.tg-mcard-board, .tg-board')) openBoard(byId(card.dataset.id), card.querySelector('.tg-mcard-board'));
      else if (e.target.closest('.tg-mcard-edit')) edit(byId(card.dataset.id), e.target.closest('.tg-mcard-edit'));
    });
    layer.addEventListener('dblclick', (e) => {
      const card = e.target.closest('.tg-mcard-user');
      if (card && !card.classList.contains('tg-mcard-editing') && typeof (byId(card.dataset.id) || {}).note === 'string') edit(byId(card.dataset.id), card.querySelector('.tg-mcard-edit'));
    });
    layer.addEventListener('mouseover', (e) => {
      const card = e.target.closest('.tg-mcard-user');
      flash(card ? byId(card.dataset.id) : null);
    });
    layer.addEventListener('mouseleave', () => flash(null));

    // --- dragging notes: from the pad onto the page, and from line to line ----------------

    const pad = page.createElement('button');
    pad.type = 'button';
    pad.className = 'tg-note-pad';
    pad.title = 'Drag onto the page to add a note';
    pad.setAttribute('aria-label', 'Add a note: drag onto the page');
    pad.innerHTML = ICONS.note;
    // The pad sits in a dock with a handle on top: drag the handle to move the
    // pad out of the way (the pad itself drags a new note onto the page).
    const dock = page.createElement('div');
    dock.className = 'tg-note-dock';
    dock.hidden = !study;
    const padGrip = page.createElement('div');
    padGrip.className = 'tg-note-dock-grip';
    padGrip.tabIndex = 0;
    padGrip.setAttribute('role', 'button');
    padGrip.title = 'Drag to move the note pad · double-click to put it back';
    padGrip.setAttribute('aria-label', 'Move the note pad (arrow keys)');
    dock.append(padGrip, pad);
    page.body.appendChild(dock);
    let padAt = null; // { right, bottom } in px, or null: the corner the stylesheet gives
    function placePad() {
      if (!padAt) {
        dock.style.removeProperty('--tg-note-pad-right');
        dock.style.bottom = '';
        return;
      }
      const w = dock.offsetWidth || 36;
      const h = dock.offsetHeight || 46;
      const right = Math.round(Math.max(2, Math.min(win.innerWidth - w - 2, padAt.right)));
      const bottom = Math.round(Math.max(2, Math.min(win.innerHeight - h - 2, padAt.bottom)));
      dock.style.setProperty('--tg-note-pad-right', right + 'px');
      dock.style.bottom = bottom + 'px';
    }
    function setPadAt(at, save) {
      padAt = at && isFinite(at.right) && isFinite(at.bottom) ? { right: +at.right, bottom: +at.bottom } : null;
      placePad();
      if (padAt) padAt = { right: parseFloat(dock.style.getPropertyValue('--tg-note-pad-right')), bottom: parseFloat(dock.style.bottom) };
      if (save && opts.onPadMove) opts.onPadMove(padAt && Object.assign({}, padAt));
    }
    const padNow = () => {
      const r = dock.getBoundingClientRect();
      return { right: win.innerWidth - r.right, bottom: win.innerHeight - r.bottom };
    };
    padGrip.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      padGrip.setPointerCapture(e.pointerId);
      const sx = e.clientX;
      const sy = e.clientY;
      const from = padNow();
      let moved = false;
      dock.classList.add('tg-note-dock-moving');
      const move = (ev) => {
        if (Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy) > 2) moved = true;
        setPadAt({ right: from.right - (ev.clientX - sx), bottom: from.bottom - (ev.clientY - sy) }, false);
      };
      const up = () => {
        padGrip.removeEventListener('pointermove', move);
        padGrip.removeEventListener('pointerup', up);
        padGrip.removeEventListener('pointercancel', up);
        dock.classList.remove('tg-note-dock-moving');
        if (moved) setPadAt(padAt, true);
      };
      padGrip.addEventListener('pointermove', move);
      padGrip.addEventListener('pointerup', up);
      padGrip.addEventListener('pointercancel', up);
    });
    padGrip.addEventListener('dblclick', () => setPadAt(null, true));
    padGrip.addEventListener('keydown', (e) => {
      const d = { ArrowLeft: [20, 0], ArrowRight: [-20, 0], ArrowUp: [0, 20], ArrowDown: [0, -20] }[e.key];
      if (!d) return;
      e.preventDefault();
      const at = padNow();
      setPadAt({ right: at.right + d[0], bottom: at.bottom + d[1] }, true);
    });
    win.addEventListener('resize', () => { if (padAt) placePad(); });

    function startDrag(e, from, onDrop) {
      e.preventDefault();
      flash(null);
      hideBar();
      const ghost = page.createElement('div');
      ghost.className = 'tg-mcard tg-mcard-user tg-mcard-ghost';
      ghost.style.width = (marginW || 180) + 'px';
      ghost.innerHTML = from ? from.innerHTML : '<div class="tg-mcard-body"><span class="tg-mcard-empty">New note</span></div>';
      if (from) {
        ghost.style.setProperty('--note-c', from.style.getPropertyValue('--note-c'));
        from.classList.add('tg-mcard-dragging');
      }
      page.body.appendChild(ghost);
      const line = page.createElement('div');
      line.className = 'tg-drop-line';
      pane.appendChild(line);
      let moved = false;
      const sx = e.clientX;
      const sy = e.clientY;
      const move = (ev) => {
        if (Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy) > 4) moved = true;
        ghost.style.left = ev.clientX + 8 + 'px';
        ghost.style.top = ev.clientY - 10 + 'px';
        // Show the line it would go on.
        const i = offsetAtPoint(ev.clientX, ev.clientY, true);
        const r = i == null ? null : rangeOf(i, i);
        const rect = r && firstRect(r);
        line.hidden = !rect;
        if (rect) {
          const p = pane.getBoundingClientRect();
          const dr = doc.getBoundingClientRect();
          line.style.top = rect.top - p.top + pane.scrollTop + 'px';
          line.style.height = rect.height + 'px';
          const cs = win.getComputedStyle(doc);
          line.style.left = dr.left - p.left + pane.scrollLeft + parseFloat(cs.paddingLeft) - 6 + 'px';
          line.style.width = doc.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) + 12 + 'px';
        }
      };
      const up = (ev) => {
        page.removeEventListener('pointermove', move);
        page.removeEventListener('pointerup', up);
        page.removeEventListener('pointercancel', up);
        ghost.remove();
        line.remove();
        if (from) from.classList.remove('tg-mcard-dragging');
        const pr = pane.getBoundingClientRect();
        const inside = ev.type === 'pointerup' && ev.clientX >= pr.left && ev.clientX <= pr.right && ev.clientY >= pr.top && ev.clientY <= pr.bottom;
        onDrop(moved && inside ? offsetAtPoint(ev.clientX, ev.clientY, true) : null, moved);
      };
      page.addEventListener('pointermove', move);
      page.addEventListener('pointerup', up);
      page.addEventListener('pointercancel', up);
      move(e);
    }

    function noteFromPad(i, moved) {
      if (!study || editing) return;
      if (!moved) {
        const s = selectionInDoc();
        if (s) {
          const a = newNote(s.start, s.end, { color: 'yellow' });
          win.getSelection().removeAllRanges();
          edit(a, pad);
          return;
        }
        const p = pane.getBoundingClientRect();
        i = offsetAtPoint(p.left + p.width / 2, p.top + p.height / 2, true);
      }
      i = wordStart(i);
      if (i != null) edit(newNote(i, i), pad);
    }
    pad.addEventListener('pointerdown', (e) => {
      if (e.button === 0 && !editing) startDrag(e, null, noteFromPad);
    });
    // Pointer activation is handled by startDrag; keyboard activation has no drag.
    pad.addEventListener('click', (e) => { if (e.detail === 0) noteFromPad(null, false); });

    /** Is `el` inside a box (up to `stop`) that overflows and scrolls sideways? */
    function inSideScroller(el, stop) {
      for (let n = el; n && n !== stop; n = n.parentElement) {
        if (n.scrollWidth > n.clientWidth + 1 && /auto|scroll/.test(win.getComputedStyle(n).overflowX)) return true;
      }
      return false;
    }
    layer.addEventListener('pointerdown', (e) => {
      const head = e.target.closest('.tg-mcard-user:not(.tg-mcard-editing)');
      if (!head || e.button !== 0 || e.target.closest('button')) return;
      // A wide formula in the note scrolls sideways: pressing on it (its scrollbar, or a
      // finger panning it) scrolls the formula and must not also pick the note up.
      if (inSideScroller(e.target, head)) return;
      const card = head;
      const a = byId(card.dataset.id);
      if (!a) return;
      startDrag(e, card, (i) => {
        i = wordStart(i);
        if (i == null) return;
        if (a.anchor && a.anchor.quote && a.color) {
          // A note on a highlight leaves the highlight where it is.
          const note = a.note;
          delete a.note;
          add(i, i, { note, color: a.color });
        } else {
          a.anchor = anchorFor(i, i);
        }
        changed();
      });
    });

    // --- the margin as a drawer (a phone) ------------------------------------------------

    function setOverlay(on) {
      on = !!on;
      if (on === overlay) return;
      if (on) {
        wideCollapsed = collapsed;
        overlay = true;
        collapsed = true;
      } else {
        overlay = false;
        collapsed = wideCollapsed;
      }
      layout();
    }
    // a tap outside the open drawer closes it (a note's dot opens it: see above)
    page.addEventListener('pointerdown', (e) => {
      if (!overlay || collapsed || editing || layer.contains(e.target) || bar.contains(e.target) || dock.contains(e.target)) return;
      // A modal opened from a note is a detour, not a tap away from the notebook.
      if (e.target.closest?.('.mnote, dialog[open]')) return;
      setCollapsed(true);
    }, true);
    page.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented || collapsed || editing || e.target.closest?.('dialog[open]')) return;
      const opener = notesOpener;
      if (overlay) setCollapsed(true);
      else if (opener && noteMode === 'mine') showNoteMode('passage');
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    });
    if (win.TeXglassTouch) {
      win.TeXglassTouch.swipeAway(layer, { edge: 'right', enabled: () => overlay && !collapsed, onSwipe: () => setCollapsed(true) });
    }

    // --- writing with a pen in the margin -------------------------------------------------
    //
    // A pen that touches the margin column draws there. Its strokes are kept in
    // margin coordinates while it writes; a pause (or a stroke far from the
    // others) makes them a note on the line beside the first stroke.

    const INK_PAUSE = 1300; // ms without the pen before the strokes become a note
    let pen = null; // the stroke being drawn: { id, points }
    let penBlocks = false; // the touch that follows this pen's pointerdown must not scroll

    function marginRect() {
      if (layer.hidden || collapsed || noteMode === 'mine') return null;
      const r = layer.getBoundingClientRect();
      const d = doc.getBoundingClientRect();
      const p = pane.getBoundingClientRect();
      return { left: r.left - 10, right: r.left + marginW + 10, top: Math.max(p.top, d.top), bottom: Math.min(p.bottom, d.bottom) };
    }
    function inMargin(x, y) {
      const m = marginRect();
      return !!m && x >= m.left && x <= m.right && y >= m.top && y <= m.bottom;
    }
    function toLayer(e) {
      const r = layer.getBoundingClientRect();
      return [e.clientX - r.left, e.clientY - r.top];
    }
    function drawLive() {
      const all = inkLive.strokes.concat(pen ? [pen.points] : []);
      inkLive.path.setAttribute('d', inkPath(all));
    }
    function startInk() {
      const svg = page.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('class', 'tg-ink-live');
      svg.setAttribute('aria-hidden', 'true');
      svg.style.height = Math.max(doc.offsetHeight, pane.clientHeight) + 'px';
      const path = page.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('fill', 'none');
      path.setAttribute('stroke', 'currentColor');
      path.setAttribute('stroke-width', '1.7');
      path.setAttribute('stroke-linecap', 'round');
      path.setAttribute('stroke-linejoin', 'round');
      svg.appendChild(path);
      layer.appendChild(svg);
      inkLive = { svg, path, strokes: [], timer: 0, line: null };
    }
    function boxOf(strokes) {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const st of strokes) {
        for (let k = 0; k < st.length; k += 2) {
          x0 = Math.min(x0, st[k]); x1 = Math.max(x1, st[k]);
          y0 = Math.min(y0, st[k + 1]); y1 = Math.max(y1, st[k + 1]);
        }
      }
      return { x0, y0, x1, y1 };
    }
    /** The text offset on the line level with y (layer coordinates), while that line is on screen. */
    function inkLine(y) {
      const lr = layer.getBoundingClientRect();
      const p = pane.getBoundingClientRect();
      const at = lr.top + y + 6;
      if (at < p.top || at > p.bottom) return null;
      return wordStart(offsetAtPoint(lr.left - 40, at, true));
    }
    /** The strokes written so far become a note on the line beside the first of them. */
    function commitInk() {
      if (!inkLive) return;
      const live = inkLive;
      clearTimeout(live.timer);
      inkLive = null;
      live.svg.remove();
      if (!live.strokes.length) return layout();
      const b = boxOf(live.strokes);
      const pad = 3;
      const ox = Math.max(0, b.x0 - pad);
      const oy = b.y0 - pad;
      const strokes = live.strokes.map((st) => st.map((v, k) => (k % 2 ? v - oy : v - ox)));
      const ink = { w: Math.ceil(b.x1 - ox + pad), h: Math.ceil(b.y1 - oy + pad), d: inkPath(strokes) };
      // the line level with the top of the writing, or, when the page has
      // scrolled it out of sight since, the line found when the pen last lifted
      const i = inkLine(b.y0) ?? live.line;
      if (i == null) return layout();
      add(i, i, { note: '', ink });
      changed();
    }

    pane.addEventListener('pointerdown', (e) => {
      if (pen) return; // a second contact cannot replace the active stroke
      penBlocks = false;
      if (e.pointerType !== 'pen' || e.button !== 0 || !study) return;
      // The margin opens, to write in, once this pen contact is over: opened
      // now, it would move the text under the pen, and a tap on a reference
      // would land somewhere else.
      if (!penSeen && !revealing) openAfterTap(e.pointerId);
      if (e.target.closest && e.target.closest('button, textarea, input, a, .tg-mcard-user, .tg-margin-nav, .tg-mnav-menu')) return;
      if (!inMargin(e.clientX, e.clientY)) return;
      e.preventDefault();
      e.stopPropagation();
      penBlocks = true;
      hideBar();
      const at = toLayer(e);
      if (inkLive) {
        clearTimeout(inkLive.timer);
        // far from what is being written: that note is done, this starts another
        const b = boxOf(inkLive.strokes);
        if (inkLive.strokes.length && (at[1] < b.y0 - 60 || at[1] > b.y1 + 60)) commitInk();
      }
      if (!inkLive) startInk();
      pen = { id: e.pointerId, points: at };
      try { pane.setPointerCapture(e.pointerId); } catch (err) { /* already gone */ }
      drawLive();
    }, true);
    let revealing = false; // the first pen contact is down: the margin opens after it
    function openAfterTap(id) {
      revealing = true;
      let done = false, timer = 0;
      // only this pen's own lift and click count: a finger or a palm lifting meanwhile does not
      const go = (e) => {
        if (done || (e && e.pointerId != null && e.pointerId !== id)) return;
        done = true;
        win.removeEventListener('click', go, true);
        clearTimeout(timer);
        win.setTimeout(() => {
          revealing = false;
          penSeen = true;
          layout();
        }, 0);
      };
      const up = (e) => {
        if (e.pointerId !== id) return;
        win.removeEventListener('pointerup', up, true);
        win.removeEventListener('pointercancel', up, true);
        win.addEventListener('click', go, true);
        timer = win.setTimeout(go, 400); // a contact that makes no click
      };
      win.addEventListener('pointerup', up, true);
      win.addEventListener('pointercancel', up, true);
    }
    function movePen(e) {
      if (!pen || e.pointerId !== pen.id) return;
      e.preventDefault();
      const evs = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
      for (const ev of evs.length ? evs : [e]) {
        const [x, y] = toLayer(ev);
        const n = pen.points.length;
        if (Math.abs(x - pen.points[n - 2]) + Math.abs(y - pen.points[n - 1]) >= 1.5) pen.points.push(x, y);
      }
      drawLive();
    }
    pane.addEventListener('pointermove', movePen);
    function finishPen() {
      if (!pen) return;
      inkLive.strokes.push(pen.points);
      pen = null;
      penBlocks = false;
    }
    const penUp = (e) => {
      if (!pen || e.pointerId !== pen.id) return;
      if (e.type === 'pointerup') movePen(e);
      finishPen();
      drawLive();
      // where the note goes, found now, while the writing is on screen
      const line = inkLine(boxOf(inkLive.strokes).y0);
      if (line != null) inkLive.line = line;
      inkLive.timer = setTimeout(commitInk, INK_PAUSE);
    };
    // on the window: a pen whose capture failed still ends its stroke where it lifts
    win.addEventListener('pointerup', penUp);
    win.addEventListener('pointercancel', penUp);
    pane.addEventListener('lostpointercapture', penUp);
    // Pointer events come first: when that pen is writing, its touch must not scroll the page.
    pane.addEventListener('touchstart', (e) => { if (penBlocks) e.preventDefault(); }, { passive: false });
    pane.addEventListener('touchmove', (e) => { if (pen) e.preventDefault(); }, { passive: false });

    // --- the host's side --------------------------------------------------------------------

    function refresh() {
      index = null;
      if (barFor) hideBar();
      place();
      paintHighlights();
      build();
    }

    // ticks of the hypothesis checker travel with the notes but are not shown here
    const cleanAnnotations = (next) => (Array.isArray(next) ? next.filter((a) => a && typeof a.id === 'string' && a.anchor && a.kind !== 'check') : []);

    function setAnnotations(next) {
      if (dismissEditor) {
        // Not under the reader's typing: Save or Cancel takes these in.
        incoming = next;
        return;
      }
      list = cleanAnnotations(next);
      editing = null;
      refresh();
      if (opts.onPins) opts.onPins();
    }

    function setStudy(on) {
      study = !!on;
      if (!study && dismissEditor) {
        dismissEditor();
        if (incoming) { list = cleanAnnotations(incoming); incoming = null; refresh(); if (opts.onPins) opts.onPins(); }
      }
      if (!study) showNoteMode('passage');
      dock.hidden = !study;
      if (study) placePad();
      if (!study) hideBar();
      paintHighlights();
      build();
    }

    function notes() {
      return list.map((a) => Object.assign({}, a));
    }

    /** The passages pinned from the selection bar: [{ id, quote, placed }] in the order of the text. */
    function pinnedTexts() {
      const out = list.filter((a) => a.pin && a.anchor && a.anchor.quote).map((a) => ({ id: a.id, quote: a.anchor.quote, placed: placed.has(a.id), at: placed.has(a.id) ? placed.get(a.id).start : Infinity }));
      return out.sort((x, y) => x.at - y.at).map(({ id, quote, placed: p }) => ({ id, quote, placed: p }));
    }
    /** Scroll to a note or highlight by its id, and light it up; false if it is not in the text. */
    function goTo(id, options) {
      const a = byId(id);
      const at = a && placed.get(id);
      const r = at && rangeOf(at.start, at.end);
      if (!r) return false;
      if (opts.reveal) {
        // a folded proof or section hides the passage: open it before measuring where it is
        const n = r.startContainer;
        const el = n.nodeType === 1 ? n : n.parentElement;
        if (el) opts.reveal(el);
      }
      const t = { kind: 'mine', key: id, note: a, range: r };
      current = { key: id, scroll: null };
      const target = { getBoundingClientRect: () => rectOf(t) || { top: 0, height: 0 } };
      if (win.TeXglassScroll) win.TeXglassScroll.to(pane, target, { align: 'center', smooth: true, onBack: options?.onBack });
      else {
        const rr = target.getBoundingClientRect();
        const p = pane.getBoundingClientRect();
        pane.scrollTop += rr.top + rr.height / 2 - (p.top + pane.clientHeight / 2);
      }
      pulse(t);
      return true;
    }
    /**
     * The paragraphs (or list items, displays…) holding pinned passages, for
     * "Read pinned items" (src/pick.js) to keep in view.
     */
    function blockAt(at) {
      const r = at && rangeOf(at.start, at.end);
      if (!r) return null;
      let n = r.startContainer;
      if (n.nodeType !== 1) n = n.parentElement;
      const el = n && (n.closest('p, li, blockquote, pre, .math-display, figure, table, h1, h2, h3, h4, h5, h6, header') || n.closest('.theorem, .proof'));
      return el && doc.contains(el) ? el : null;
    }
    const BLOCKS = 'p, li, blockquote, pre, .math-display, figure, table, h1, h2, h3, h4, h5, h6, header';
    /**
     * Every block a passage runs through, in order: one paragraph, or all of
     * them when the selection spanned several (the outermost blocks, so an item
     * comes whole, not paragraph by paragraph inside it).
     */
    function blocksAt(at) {
      const first = blockAt(at);
      const r = at && rangeOf(at.start, at.end);
      if (!r) return first ? [first] : [];
      let c = r.commonAncestorContainer;
      if (c && c.nodeType !== 1) c = c.parentElement;
      if (!c || (first && (first === c || first.contains(c)))) return first ? [first] : [];
      const ends = (el) => {
        // a selection that stops right at the start of a block does not take it
        if (!el.contains(r.endContainer)) return false;
        const pre = page.createRange();
        pre.setStart(el, 0);
        pre.setEnd(r.endContainer, r.endOffset);
        return !pre.toString().trim();
      };
      let els = Array.from(c.querySelectorAll(BLOCKS)).filter((el) => r.intersectsNode(el) && !el.closest(SKIP) && !ends(el));
      els = els.filter((el) => !els.some((o) => o !== el && o.contains(el)));
      if (first && !els.some((el) => el === first || el.contains(first))) els.unshift(first);
      return els.filter((el) => doc.contains(el));
    }
    function pinnedTextEls() {
      const out = [];
      for (const a of list) {
        if (!a.pin) continue;
        for (const el of blocksAt(placed.get(a.id))) if (!out.includes(el)) out.push(el);
      }
      return out;
    }

    // --- pinned text in a shared view (src/share.js) ---
    const SHARE_QUOTE = 400; // longer passages are shared by their start
    const SHARE_CONTEXT = 16;
    /** The pinned passages as short anchors { q, a, b } (quote, text before, text after), to put in a link; id: the note's. */
    function sharedTexts() {
      const out = [];
      for (const a of list) {
        if (!a.pin || !a.anchor || !a.anchor.quote) continue;
        out.push({ id: a.id, q: a.anchor.quote.slice(0, SHARE_QUOTE), a: (a.anchor.prefix || '').slice(-SHARE_CONTEXT), b: a.anchor.quote.length > SHARE_QUOTE ? '' : (a.anchor.suffix || '').slice(0, SHARE_CONTEXT) });
      }
      return out;
    }
    const findShared = (t) => (t && t.q ? locate(getIndex().text, { quote: String(t.q), prefix: String(t.a || ''), suffix: String(t.b || '') }, null) : null);
    /** The paragraphs (or items, displays…) that hold these shared passages. */
    function textElsFor(texts) {
      const out = [];
      for (const t of texts || []) {
        for (const el of blocksAt(findShared(t))) if (!out.includes(el)) out.push(el);
      }
      return out;
    }
    /** Pin these shared passages here too (those not pinned already): the number pinned. ids (an array) gets each one's note id. */
    function pinTexts(texts, ids) {
      let n = 0;
      (texts || []).forEach((t, i) => {
        const at = findShared(t);
        if (!at || at.end <= at.start) return;
        const same = list.find((a) => { const p = placed.get(a.id); return p && p.start === at.start && p.end === at.end; });
        if (same) {
          if (ids) ids[i] = same.id;
          if (!same.pin) { same.pin = true; n++; }
          return;
        }
        const a = add(at.start, at.end, { color: 'yellow', pin: true });
        if (ids && a) ids[i] = a.id;
        n++;
      });
      if (n) changed();
      return n;
    }
    /** Pin exactly these passages (by id; for a pin set): the others are unpinned, their highlights stay. */
    function setPinnedTexts(ids) {
      const want = new Set(ids || []);
      let n = 0;
      for (const a of list) {
        if (!a.anchor || !a.anchor.quote) continue;
        const on = want.has(a.id);
        if (!!a.pin === on) continue;
        if (on) a.pin = true;
        else delete a.pin;
        n++;
      }
      if (n) changed();
      return n;
    }
    /**
     * Where exact words are in the text: { start, end } or null. The first match
     * from block `el` on (else anywhere). Words copied from the AI tools' text
     * (src/agent-tools.js, maths as $TeX$ or $$TeX$$) are found too: each
     * formula counts as its TeX, and a match takes whole formulas.
     */
    function findQuote(ix, quote, el) {
      quote = String(quote || '').replace(/\s+/g, ' ').trim();
      if (!quote) return null;
      let from = 0;
      if (el) {
        const first = ix.nodes.find((x) => el.contains(x.node) && x.end > x.start);
        if (first) from = first.start;
      }
      const flat = ix.text.replace(/\s/g, ' ');
      let i = flat.indexOf(quote, from);
      if (i < 0) i = flat.indexOf(quote);
      if (i >= 0) return { start: i, end: i + quote.length };
      if (!quote.includes('$')) return null;
      // the text as the tools give it, spaces left out, each character with the span it stands for
      let t = '';
      const pos = [];
      let math = null, mathAt = -1, prev = 0;
      const text = (a, b) => {
        for (let k = a; k < b; k++) if (!isSpace(ix.text[k])) { t += ix.text[k]; pos.push([k, k + 1]); }
      };
      for (const n of ix.nodes) {
        const m = n.node.parentElement && n.node.parentElement.closest('.math[data-tex]');
        if (m && m === math) {
          for (let k = mathAt; k < pos.length; k++) pos[k][1] = n.end;
          prev = n.end;
          continue;
        }
        text(prev, n.start);
        if (m) {
          const tex = (m.querySelector('annotation[encoding="application/x-tex"]') || {}).textContent || m.dataset.tex || '';
          const d = m.matches('.math-display') ? '$$' : '$';
          math = m;
          mathAt = pos.length;
          // by UTF-16 code unit, as indexOf counts (a 𝔽 is two)
          const f = (d + tex + d).replace(/\s/g, '');
          for (let k = 0; k < f.length; k++) { t += f[k]; pos.push([n.start, n.end]); }
        } else {
          math = null;
          text(n.start, n.end);
        }
        prev = n.end;
      }
      const q = quote.replace(/\s/g, '');
      let j = -1;
      for (let k = t.indexOf(q); k >= 0; k = t.indexOf(q, k + 1)) {
        if (j < 0) j = k;
        if (pos[k][0] >= from) { j = k; break; }
      }
      return j < 0 ? null : { start: pos[j][0], end: pos[j + q.length - 1][1] };
    }

    /**
     * Pin a passage without the selection bar (the AI tools, src/agent-tools.js):
     * o.selection, the reader's selection in the paper; o.quote, exact words
     * (first match inside block o.el, or anywhere); o.whole, the whole paragraph
     * (list item, display…) that holds the quote, or o.el itself when there is
     * no quote. A highlight already on exactly that text is pinned rather than
     * doubled. { id, created, quote }, or null (study tools off, a note being
     * written, the words not found).
     */
    function pinPassage(o) {
      o = o || {};
      if (!study || editing) return null;
      const ix = getIndex();
      const el = o.el && doc.contains(o.el) ? o.el : null;
      let at = null;
      if (o.selection) {
        at = selectionInDoc();
      } else {
        const quote = String(o.quote || '').trim();
        if (quote) at = findQuote(ix, quote, el);
        const block = at && o.whole ? blockAt(at) : !at && !quote && el ? el : null;
        if (block) {
          const inside = ix.nodes.filter((x) => block.contains(x.node) && x.end > x.start);
          at = inside.length ? { start: inside[0].start, end: inside[inside.length - 1].end } : null;
        }
      }
      if (!at) return null;
      let { start, end } = at;
      while (start < end && isSpace(ix.text[start])) start++;
      while (end > start && isSpace(ix.text[end - 1])) end--;
      if (end <= start) return null;
      let a = list.find((x) => { const p = placed.get(x.id); return p && p.start === start && p.end === end; });
      const created = !a;
      if (a) { if (a.pin) return { id: a.id, created: false, already: true, quote: a.anchor.quote }; a.pin = true; }
      else a = add(start, end, { color: 'yellow', pin: true });
      changed();
      return { id: a.id, created, quote: a.anchor.quote };
    }
    /** Unpin a passage (its highlight stays). */
    function unpinText(id) {
      const a = byId(id);
      if (!a || !a.pin) return;
      delete a.pin;
      changed();
    }

    return {
      refresh, setAnnotations, setStudy, layout, notes,
      openNotes(from) {
        if (!study || editing) return false;
        setCollapsed(false);
        showNoteMode('mine');
        // Focus the heading control, not the search input: no unsolicited phone keyboard.
        noteModes.querySelector('[data-note-mode="mine"]').focus({ preventScroll: true });
        notesOpener = from;
        return true;
      },
      canAddAt: () => study && !editing,
      addAt(el, onFinish, draftText) {
        if (!study || editing || !el || !doc.contains(el)) return false;
        const ix = getIndex();
        const body = el.querySelector('.thm-body') || el;
        const i = ix.nodes.findIndex((x) => body.contains(x.node) && x.end > x.start);
        if (i < 0) return false;
        const node = ix.nodes[i];
        const paragraph = node.node.parentElement.closest(BLOCKISH);
        let end = node.end;
        if (paragraph && body.contains(paragraph)) {
          for (let j = i + 1; end < node.start + 80 && ix.nodes[j] && paragraph.contains(ix.nodes[j].node); j++) end = ix.nodes[j].end;
        }
        showNoteMode('passage');
        edit(newNote(node.start, Math.min(end, node.start + 80)), null, onFinish, draftText);
        return true;
      },
      /**
       * Keep a scratch pad board (see boardHtml) as a note: in place of the board
       * of note `id` when there still is one, else as a new note beside the start
       * of the block `el`. Its id, or null (study tools off, a note being written,
       * no text there).
       */
      putBoard(board, where) {
        if (!study || !board || !boardHtml(board, page)) return null;
        const had = where && where.id && byId(where.id);
        if (had && editing !== had.id) {
          had.board = board;
          if (typeof had.note !== 'string') had.note = '';
          changed();
          goTo(had.id);
          return had.id;
        }
        const el = where && where.el;
        if (editing || !el || !doc.contains(el)) return null;
        const ix = getIndex();
        const node = ix.nodes.find((x) => el.contains(x.node) && x.end > x.start);
        if (!node) return null;
        const a = add(node.start, node.start, { note: '', board });
        changed();
        goTo(a.id);
        return a.id;
      },
      /**
       * Write a note without the editor (the AI assistant, src/assistant.js):
       * on the passage `quote` (first match inside block `el`, or anywhere when
       * there is no el), else beside the first words of `el`. Its id, or null
       * (study tools off, a note being written, nothing to anchor it to).
       */
      writeNote(o) {
        const text = String((o && o.text) || '').trim();
        if (!study || editing || !text) return null;
        const ix = getIndex();
        const el = o.el && doc.contains(o.el) ? o.el : null;
        let start = -1, end = -1;
        const found = findQuote(ix, o.quote, el);
        if (found) ({ start, end } = found);
        if (start < 0 && el) {
          const node = ix.nodes.find((x) => el.contains(x.node) && x.end > x.start);
          if (node) { start = node.start; end = Math.min(node.end, node.start + 80); }
        }
        if (start < 0) return null;
        const fields = { note: text };
        if (o.color && COLORS.includes(o.color)) fields.color = o.color;
        const a = add(start, end, fields);
        changed();
        return a.id;
      },
      /** Change the text of note `id` (the AI assistant): false if there is no such note. */
      setNoteText(id, text) {
        const a = byId(id);
        if (!a || editing === id) return false;
        a.note = String(text || '');
        changed();
        return true;
      },
      /** Put a note back as it was (Undo of an assistant's change), or add it again. */
      restoreNote(record) {
        if (!record || !record.id) return;
        list = list.filter((a) => a.id !== record.id).concat([Object.assign({}, record)]);
        changed();
      },
      /** Take note `id` away (the AI assistant, after the reader agreed). */
      removeNote: (id) => { if (byId(id)) remove(id); },
      /** Whether note `id` is still in the margin. */
      has: (id) => !!byId(id),
      readNoteDraft: () => readEditorDraft?.(),
      restoreNoteDraft(saved) {
        if (!study || editing || !saved) return false;
        let a = saved.fresh ? null : byId(saved.note.id);
        if (!a) {
          // The original note may have been deleted in another tab. Do not
          // resurrect it implicitly; let the reader save this as a new note.
          // A new note keeps what it was started with (a highlight's colour).
          const kept = saved.fresh ? { ...saved.note } : { anchor: saved.note.anchor };
          draft = a = Object.assign(kept, { id: newId(), created: new Date().toISOString(), note: '' });
        }
        showNoteMode('passage');
        edit(a, null, null, saved.text);
        return editing === a.id;
      },
      // Pending annotations and the draft belong only to the previous document.
      closeNoteEditor() {
        dismissEditor?.();
        incoming = null;
      },
      // A new paper should not inherit another paper's search or margin view.
      resetNoteView: () => {
        hideDotPop();
        showNoteMode('passage');
      },
      finishHandwriting() {
        finishPen();
        commitInk();
      },
      pinnedTexts, pinnedTextEls, goTo, unpinText, setPinnedTexts, pinPassage,
      /** Pin a passage again (Undo of unpinning it): false if it is gone. */
      repinText(id) { const a = byId(id); if (!a) return false; if (!a.pin) { a.pin = true; changed(); } return true; },
      /** Take a highlight away altogether (Undo of a pin that made it). */
      removeText: (id) => { if (byId(id)) remove(id); },
      /** The ids of the pinned passages. */
      pinnedTextIds: () => list.filter((a) => a.pin && a.anchor && a.anchor.quote).map((a) => a.id),
      /** The paragraph (or item, display…) holding one passage, by its id. */
      textElOf: (id) => blockAt(placed.get(id)),
      /** The exact range of a placed passage, for retaining its math on slides. */
      textRangeOf: (id) => {
        const at = placed.get(id);
        return at && at.end > at.start ? rangeOf(at.start, at.end) : null;
      },
      /** Every block a passage runs through (several when it spans paragraphs), by its id. */
      textElsOf: (id) => blocksAt(placed.get(id)),
      /** A passage by its id, pinned or not: { id, quote, placed } (null: none with a quote). */
      textOf: (id) => { const a = byId(id); return a && a.anchor && a.anchor.quote ? { id, quote: a.anchor.quote, placed: placed.has(id) } : null; },
      /** Pinned text in a shared view: anchors to put in a link, the blocks they are in, pin them here. */
      sharedTexts, textElsFor, pinTexts,
      /** The margin's width in px (null: automatic). */
      setWidth: (w) => setUserW(w > 0 ? w : null, false),
      /** Fold the margin away (true) or bring it back. */
      setCollapsed: (on) => setCollapsed(on, false),
      collapsed: () => collapsed,
      /** Put the note pad at { right, bottom } px from the window's corner (null: the default corner). */
      setPadAt: (at) => setPadAt(at, false),
      width: () => marginW,
      /** Jump to the next or the previous note (of the kind chosen); null when there is none. */
      next: () => go(1),
      previous: () => go(-1),
      /** Which notes to jump between: 'all', 'par' (\marginpar), 'todo' or 'mine' (the reader's). */
      setFilter: (kind) => setFilter(kind, false),
      filter: () => filter,
      /** A phone: the margin becomes a drawer over the text (true), or a column beside it again. */
      setOverlay,
      overlay: () => overlay,
      /** Open (or close) the margin; in the drawer this is not remembered. */
      open: (on) => setCollapsed(on === false, true),
      /** Whether the margin has anything to show (notes, or a pen to write with). */
      shown: () => !layer.hidden,
    };
  }

  return { attach, describe, locate, buildIndex, toDom, fromDom, COLORS, inkPath, inkSvg, boardHtml, cleanBoardHtml };
});
