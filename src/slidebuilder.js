/*
 * The slide builder: a panel beside the paper where slides are laid out by
 * hand. Each slide is a 16:9 canvas of boxes: a title, your own text and
 * maths, a pin or reading note (linked, so later edits show up), or a copy of
 * a paragraph, theorem or formula dragged in from the paper. Boxes move,
 * resize, snap to each other and to the middle of the slide, and a long one
 * can be split into smaller boxes. The slides of a deck are the drafts of the
 * slide outlines (src/outline.js): the same decks, in the same storage.
 *
 *   const builder = TeXglassSlideBuilder.attach({
 *     document, container,           // the panel goes at the end of `container` (a flex row)
 *     root,                          // the rendered paper, to drag blocks from
 *     paper(), setItems(name), sources(), renderMath(tex, display), download(text, name),
 *     block(el),                     // the paper block under el: { head, text, style } or null
 *     excerpt(range),                // a selection in the paper as text with $…$ maths
 *     paperFont(),                   // optional: the paper's font, for slides
 *   });
 *   builder.open(set, deckId, slideIndex, from, grow); builder.close(); builder.isOpen();
 *   builder.markdown(deckId, speaker); builder.download(deckId, speaker); builder.print(deckId);
 *
 * The pure parts are exported for tests: layout(slide, resolve), splitText(text),
 * splitAt(text, at), snap(rect, others, threshold), markdown(deck, resolve, speaker, paper).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./outline.js'));
  else root.TeXglassSlideBuilder = factory(root.TeXglassOutline);
})(typeof self !== 'undefined' ? self : this, function (Outline) {
  'use strict';

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const line = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const round = (v) => Math.round(v * 10) / 10;
  const MIME = 'application/x-texglass-slide';
  const MIN_W = 8, MIN_H = 6;

  // ---------------------------------------------------------------------------
  // Text: maths stays whole when a box is split
  // ---------------------------------------------------------------------------

  /** Where the formulas are in a text: [from, to) ranges. */
  function mathRanges(text) {
    const out = [];
    const re = /\\[\\$]|\$\$[\s\S]+?\$\$|\$(?:\\[^\n]|[^\\$\n])+\$|\\\[[\s\S]+?\\\]|\\\([^\n]+?\\\)|\\begin\s*\{([a-zA-Z]+\*?)\}[\s\S]*?\\end\s*\{\1\}/g;
    let m;
    while ((m = re.exec(text))) if (m[0].length > 2 || m[0][0] !== '\\') out.push([m.index, m.index + m[0].length]);
    return out;
  }
  const inside = (ranges, at) => ranges.find(([a, b]) => at > a && at < b);
  const isDisplay = (s) => /^(?:\$\$|\\\[|\\begin)/.test(s);

  /**
   * A long text cut into smaller pieces: at blank lines; one paragraph, at
   * displayed formulas and at the ends of sentences. Formulas are never cut.
   * Returns the pieces (one piece if there is nothing to cut).
   */
  function splitText(text) {
    const src = String(text || '').trim();
    if (!src) return [];
    const math = mathRanges(src);
    const cuts = (re, s, ranges) => {
      const parts = [];
      let at = 0, m;
      re.lastIndex = 0;
      while ((m = re.exec(s))) {
        if (inside(ranges, m.index) || inside(ranges, m.index + m[0].length - 1)) continue;
        parts.push(s.slice(at, m.index + (m[1] ? m[1].length : 0)));
        at = m.index + m[0].length;
      }
      parts.push(s.slice(at));
      return parts.map((p) => p.trim()).filter(Boolean);
    };
    // paragraphs, then in each: displayed formulas on their own (and, when
    // that leaves one piece, sentences)
    const pieces = (sentences) => {
      const raw = [];
      const words = (t) => (sentences ? cuts(SENTENCE, t, mathRanges(t)) : [t]);
      for (const para of cuts(/\n[ \t]*\n\s*/g, src, math)) {
        let at = 0;
        for (const [a, b] of mathRanges(para)) {
          const f = para.slice(a, b);
          if (!isDisplay(f)) continue;
          raw.push(...words(para.slice(at, a)), f);
          at = b;
        }
        raw.push(...words(para.slice(at)));
      }
      // a formula stays with the words that lead into it ("… satisfies") and the
      // words that carry on after it ("where …")
      const out = [];
      for (const p of raw.map((x) => x.trim()).filter(Boolean)) {
        const last = out[out.length - 1];
        if (last !== undefined && ((isDisplay(p) && !ENDS.test(last)) || (/^[a-z,;.]/.test(p) && /(?:\$\$|\\\]|\\end\s*\{[^}]*\})$/.test(last)))) {
          out[out.length - 1] = last + '\n' + p;
        } else out.push(p);
      }
      return out;
    };
    const coarse = pieces(false);
    if (coarse.length > 1) return coarse;
    const fine = pieces(true);
    return fine.length ? fine : [src];
  }
  const SENTENCE = /([.!?])["'”’)\]]*\s+(?=["'“‘(\[]?[A-Z0-9\\$])/g;
  const ENDS = /[.!?]["'”’)\]]*$/;

  /** Cut a text in two at `at`, moved past a formula it falls inside. */
  function splitAt(text, at) {
    const src = String(text || '');
    const hit = inside(mathRanges(src), at);
    const cut = hit ? hit[1] : clamp(at, 0, src.length);
    return [src.slice(0, cut).trim(), src.slice(cut).trim()].filter(Boolean);
  }

  // ---------------------------------------------------------------------------
  // Layout: positions in percent of the slide, snapping
  // ---------------------------------------------------------------------------

  /** Line up a moving box's edges and middle with the slide's and the other boxes'. */
  function snap(rect, others, threshold = 1.2) {
    const xs = [0, 50, 100], ys = [0, 50, 100];
    for (const o of others) {
      xs.push(o.x, o.x + o.w / 2, o.x + o.w);
      ys.push(o.y, o.y + o.h / 2, o.y + o.h);
    }
    const best = (edges, lines) => {
      let hit = null;
      for (const [k, e] of edges.entries()) {
        for (const l of lines) {
          const d = l - e;
          if (Math.abs(d) <= threshold && (!hit || Math.abs(d) < Math.abs(hit.d))) hit = { d, line: l, k };
        }
      }
      return hit;
    };
    const hx = best([rect.x, rect.x + rect.w / 2, rect.x + rect.w], xs);
    const hy = best([rect.y, rect.y + rect.h / 2, rect.y + rect.h], ys);
    return {
      x: round(rect.x + (hx ? hx.d : 0)), y: round(rect.y + (hy ? hy.d : 0)), w: rect.w, h: rect.h,
      guides: { x: hx ? hx.line : null, y: hy ? hy.line : null },
    };
  }

  /**
   * Arrange a slide's boxes under its title: one column, or two once there
   * are more than three boxes. Sizes follow how much each box holds.
   */
  function tidy(boxes, weight) {
    const title = boxes.find((b) => b.kind === 'title');
    const rest = boxes.filter((b) => b !== title);
    if (title) Object.assign(title, { x: 5, y: 4, w: 90, h: 13 });
    const top = title ? 20 : 6, bottom = 95, gap = 2.5;
    const cols = rest.length > 3 ? 2 : 1;
    const per = Math.ceil(rest.length / cols);
    for (let c = 0; c < cols; c++) {
      const col = rest.slice(c * per, (c + 1) * per);
      // as tall as what each holds needs (a guess from its length), shrunk together if they do not fit
      const want = col.map((b) => clamp(8 + (weight ? weight(b) : 1) * 12, 10, 70));
      const total = want.reduce((a, b) => a + b, 0);
      const room = bottom - top - gap * (col.length - 1);
      const scale = Math.min(1, room / total);
      let y = top;
      col.forEach((b, k) => {
        const h = Math.max(MIN_H, round(want[k] * scale));
        Object.assign(b, { x: cols === 1 ? 5 : 5 + c * 46, y: round(y), w: cols === 1 ? 90 : 44, h });
        y += h + gap;
      });
    }
    return boxes;
  }

  /** The highest place for a w × h box, left-aligned at 5%, that overlaps no other box (else a little below the title). */
  function freeSpot(boxes, w, h) {
    const top = boxes.some((b) => b.kind === 'title') ? 19 : 5;
    const clear2 = (x, y, w2, h2) => boxes.every((b) => b.x >= x + w2 || b.x + b.w <= x || b.y >= y + h2 || b.y + b.h <= y);
    // the full width first, then the left or right half
    for (const h2 of [h, Math.max(MIN_H, Math.min(h, 10))]) {
      for (const [x, w2] of [[5, w], [5, Math.min(w, 44)], [51, Math.min(w, 44)]]) {
        for (let y = top; y + h2 <= 100; y += 1) if (clear2(x, y, w2, h2)) return { x, y, w: w2, h: h2 };
      }
    }
    const n = boxes.length % 5;
    return { x: 5 + n * 3, y: top + n * 3, w };
  }

  const newId = () => (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : 'b' + Date.now().toString(36) + Math.random().toString(36).slice(2));
  const textWeight = (s) => clamp(String(s || '').length / 160, 0.6, 4);

  /**
   * The boxes of a slide, made from an outline slide (title, text, linked
   * pins and notes) the first time, and kept in step with links added since
   * (a reading note added from All my notes). Changes the slide in place.
   */
  function layout(slide, resolve) {
    let fresh = false;
    if (!Array.isArray(slide.boxes)) {
      fresh = true;
      slide.boxes = [];
      const firstPin = slide.refs.find((r) => r.place === 'slide' && !r.memo && resolve(r.id)?.kind === 'pin');
      const title = line(slide.title) || line(firstPin && resolve(firstPin.id)?.title);
      if (title) slide.boxes.push({ id: newId(), kind: 'title', text: title });
      if (String(slide.text || '').trim()) slide.boxes.push({ id: newId(), kind: 'text', text: slide.text });
    }
    const added = [];
    for (const r of slide.refs) {
      if (r.place !== 'slide') continue;
      if (slide.boxes.some((b) => b.kind === 'ref' && b.ref === r.id && !!b.memo === !!r.memo)) continue;
      const b = { id: newId(), kind: 'ref', ref: r.id, memo: !!r.memo, style: !r.memo && resolve(r.id)?.kind === 'pin' ? 'block' : 'plain' };
      slide.boxes.push(b);
      added.push(b);
    }
    const weight = (b) => {
      if (b.kind !== 'ref') return textWeight(b.text);
      const x = resolve(b.ref);
      return textWeight(x ? (b.memo ? x.memo : x.text) : '');
    };
    if (fresh) tidy(slide.boxes, weight);
    else {
      // new links go in the first free place under what is already there
      for (const b of added) Object.assign(b, freeSpot(slide.boxes.filter((x) => x !== b && x.w), 90, 18));
    }
    for (const b of slide.boxes) {
      b.x = clamp(+b.x || 0, 0, 100 - MIN_W);
      b.y = clamp(+b.y || 0, 0, 100 - MIN_H);
      b.w = clamp(+b.w || 40, MIN_W, 100 - b.x);
      b.h = clamp(+b.h || 20, MIN_H, 100 - b.y);
      if (!(b.size > 0)) b.size = 1;
    }
    return slide.boxes;
  }

  /** The title a slide shows: its title box, else its first box's heading. */
  function slideTitle(slide, resolve) {
    const t = (slide.boxes || []).find((b) => b.kind === 'title');
    if (t && line(t.text)) return line(t.text);
    if (line(slide.title)) return line(slide.title);
    const r = (slide.boxes || []).find((b) => b.kind === 'ref' && !b.memo);
    return r ? line(resolve(r.ref)?.title) : '';
  }

  /** A deck as Markdown: each slide's boxes from top to bottom, left to right. */
  function markdown(deck, resolve, includeSpeaker, paper) {
    const clean = (s) => String(s || '').replace(/^[ \t]*---+[ \t]*$/gm, '\\---');
    const slides = deck.slides.map((s, i) => {
      const boxes = (s.boxes || []).slice().sort((a, b) => (a.y - b.y) || (a.x - b.x));
      const body = ['## ' + clean(slideTitle(s, resolve) || 'Slide ' + (i + 1))];
      for (const b of boxes) {
        if (b.kind === 'title') continue;
        if (b.kind === 'text') {
          if (b.head) body.push('**' + clean(line(b.head)) + '.** ' + clean(b.text));
          else if (String(b.text || '').trim()) body.push(clean(b.text));
          continue;
        }
        const x = resolve(b.ref);
        if (!x) { body.push('_[Source no longer available]_'); continue; }
        const content = b.memo ? x.memo : x.text;
        const name = clean(line(x.citation || x.title)).replace(/[\[\]]/g, '\\$&');
        const source = /^https?:\/\/[^\s<>]+$/i.test(x.url || '') ? '[' + name + '](<' + x.url + '>)' : name;
        body.push((x.kind === 'pin' && !b.memo ? '**' + clean(line(x.title)) + '.** ' : '') + clean(content || '') + '\n\nSource: ' + source);
      }
      if (includeSpeaker) {
        const notes = [];
        if (String(s.speaker || '').trim()) notes.push(clean(s.speaker));
        for (const r of s.refs) {
          if (r.place !== 'speaker') continue;
          const x = resolve(r.id);
          if (x) notes.push(clean(r.memo ? x.memo : x.text));
        }
        if (notes.length) body.push('### Speaker notes\n\n' + notes.join('\n\n'));
      }
      return body.join('\n\n');
    });
    return '# ' + clean(line(deck.title) || 'Untitled deck') + '\n\n' + (paper ? 'Paper: ' + clean(line(paper)) + '\n\n' : '') +
      slides.join('\n\n---\n\n') + '\n';
  }

  // ---------------------------------------------------------------------------
  // The panel
  // ---------------------------------------------------------------------------

  function attach(o) {
    const doc = o.document;
    const win = doc.defaultView;
    const store = Outline.store;
    const mathHtml = (text) => Outline.mathHtml(text, o.renderMath, (part) => esc(part).replace(/\n/g, '<br>'));
    /** Text with $…$ maths: paragraphs at blank lines, "- " lines as bullets. */
    function rich(text) {
      const src = String(text || '').trim();
      if (!src) return '';
      const math = mathRanges(src);
      const paras = [];
      let at = 0;
      const re = /\n[ \t]*\n\s*/g;
      let m;
      while ((m = re.exec(src))) {
        if (inside(math, m.index)) continue;
        paras.push(src.slice(at, m.index));
        at = m.index + m[0].length;
      }
      paras.push(src.slice(at));
      // in a paragraph, a run of lines starting with "- " is a bulleted list
      return paras.map((p) => {
        const pm = mathRanges(p);
        const lines = [];
        let from = 0;
        for (let k = p.indexOf('\n'); k >= 0; k = p.indexOf('\n', k + 1)) {
          if (inside(pm, k)) continue;
          lines.push(p.slice(from, k));
          from = k + 1;
        }
        lines.push(p.slice(from));
        let html = '', text = [], items = [];
        const flushText = () => { if (text.length) html += '<p>' + mathHtml(text.join('\n')) + '</p>'; text = []; };
        const flushItems = () => { if (items.length) html += '<ul>' + items.map((l) => '<li>' + mathHtml(l) + '</li>').join('') + '</ul>'; items = []; };
        for (const l of lines) {
          const m = /^\s*[-*•]\s+(.*)$/s.exec(l);
          if (m) { flushText(); items.push(m[1]); } else { flushItems(); text.push(l); }
        }
        flushText();
        flushItems();
        return html;
      }).join('');
    }

    const panel = doc.createElement('section');
    panel.className = 'tg-sb';
    panel.hidden = true;
    panel.setAttribute('aria-label', 'Slide builder');
    panel.tabIndex = -1;
    o.container.append(panel);
    const grip = doc.createElement('div');
    grip.className = 'tg-sb-resizer';
    grip.setAttribute('role', 'separator');
    grip.setAttribute('aria-orientation', 'vertical');
    grip.setAttribute('aria-label', 'Resize the slide builder');
    grip.tabIndex = 0;
    o.container.insertBefore(grip, panel);
    grip.hidden = true;
    // the handle that drags a paper block onto a slide
    const grab = doc.createElement('button');
    grab.type = 'button';
    grab.className = 'tg-sb-grab';
    grab.draggable = true;
    grab.hidden = true;
    grab.innerHTML = '<span aria-hidden="true">⠿</span> To slide';
    grab.title = 'Drag onto a slide, or click to add it to the current slide';
    doc.body.append(grab);
    // presenting
    const show = doc.createElement('div');
    show.className = 'tg-sb-show';
    show.hidden = true;
    show.tabIndex = -1;
    show.setAttribute('role', 'dialog');
    show.setAttribute('aria-label', 'Presentation');
    doc.body.append(show);

    let paper = null, drafts = [], selected = null, index = 0, cached = new Map();
    let picked = null; // the selected box's id
    let editing = null; // the box being typed in
    let grabbed = null; // the paper block under the handle
    let history = [], future = [];
    const fitting = new Set(); // new boxes, whose height follows what they hold once drawn
    const growing = new Set(); // boxes just typed in: taller if what they hold no longer fits
    let stacking = null; // the pieces of a split box, kept one under another after fitting
    let showAt = 0, showNotes = false;
    const resolve = (id) => cached.get(id);
    const UNSAVED = 'This browser could not save your slides (its storage may be full). They stay here while this tab is open: download or print the deck to keep it.';
    const deck = () => drafts.find((d) => d.id === selected);
    const slide = () => deck().slides[index];
    const box = (id) => slide().boxes.find((b) => b.id === id);
    function refresh() {
      cached = new Map((o.paper()?.key === paper.key ? o.sources() : []).map((x) => [x.id, x]));
    }
    function save() { persist({ save: [selected] }); }
    /**
     * Write only the decks this change touched, on top of what is stored now
     * (decks synced in from another device meanwhile stay as they came), then
     * take the stored list back, keeping the deck being worked on.
     */
    function persist(change) {
      if (!paper) return;
      const ok = store.write(win, paper, drafts, null, change);
      const here = deck();
      drafts = store.read(win, paper).map((d) => (here && d.id === here.id ? here : d));
      // say so at once, so the deck can be downloaded or printed before the tab goes
      const warn = panel.querySelector('.tg-sb-unsaved');
      if (warn && warn.hidden !== ok) warn.hidden = ok;
    }
    /** Remember the slide before a change, for Undo. */
    function remember() {
      history.push(JSON.stringify({ selected, index, slides: deck().slides }));
      if (history.length > 60) history.shift();
      future = [];
    }
    function undo(redo) {
      const from = redo ? future : history, to = redo ? history : future;
      if (!from.length) return;
      to.push(JSON.stringify({ selected, index, slides: deck().slides }));
      const s = JSON.parse(from.pop());
      selected = s.selected;
      deck().slides = s.slides;
      index = clamp(s.index, 0, deck().slides.length - 1);
      picked = editing = null;
      save();
      render();
    }

    // --- drawing a slide -----------------------------------------------------

    function boxInner(b) {
      if (b.kind === 'title') return '<h2 class="tg-sb-title">' + (line(b.text) ? mathHtml(b.text) : '<span class="tg-sb-placeholder">Slide title</span>') + '</h2>';
      if (b.kind === 'text') {
        const head = line(b.head) ? '<div class="tg-sb-head">' + mathHtml(b.head) + '</div>' : '';
        const body = rich(b.text) || (head ? '' : '<p class="tg-sb-placeholder">Type text and $maths$</p>');
        return head + '<div class="tg-sb-body">' + body + '</div>';
      }
      const x = resolve(b.ref);
      if (!x) return '<div class="tg-sb-body"><p class="tg-sb-missing">Source no longer available.</p></div>';
      const label = b.memo ? 'Pin note' : x.kind === 'note' ? '' : x.title;
      return (label ? '<div class="tg-sb-head">' + mathHtml(label) + '</div>' : '') +
        '<div class="tg-sb-body">' + rich(b.memo ? x.memo : x.text) + '</div>' +
        (x.citation && b.cite !== false ? '<small class="tg-sb-cite">' + esc(x.citation) + '</small>' : '');
    }
    function boxStyle(b) {
      return 'left:' + b.x + '%;top:' + b.y + '%;width:' + b.w + '%;height:' + b.h + '%;--tg-sb-size:' + (b.size || 1);
    }
    function boxClass(b) {
      return 'tg-sb-box tg-sb-k-' + b.kind + (b.style === 'block' ? ' tg-sb-block' : '') + (b.kind === 'ref' ? ' tg-sb-linked' : '');
    }
    /** A slide's HTML: boxes on a 16:9 stage. */
    function stageHtml(s, editable) {
      return s.boxes.map((b) => '<div class="' + boxClass(b) + (editable && b.id === picked ? ' tg-sb-picked' : '') + '" data-box="' + esc(b.id) + '"' +
        ' style="' + boxStyle(b) + '"' + (editable ? ' tabindex="0" role="group" aria-label="' + esc(boxName(b)) + '"' : '') + '>' +
        '<div class="tg-sb-inner">' + boxInner(b) + '</div>' +
        (editable ? '<span class="tg-sb-handle" data-resize="se" aria-hidden="true"></span><span class="tg-sb-handle" data-resize="e" aria-hidden="true"></span><span class="tg-sb-handle" data-resize="s" aria-hidden="true"></span>' : '') +
        '</div>').join('');
    }
    function boxName(b) {
      if (b.kind === 'title') return 'Title box';
      if (b.kind === 'ref') { const x = resolve(b.ref); return (b.memo ? 'Pin note' : x?.kind === 'note' ? 'Reading note' : x?.title || 'Linked source') + ' box'; }
      return (line(b.head) || 'Text') + ' box';
    }
    /** New boxes take the height of what they hold (moved up, or the text made smaller, if the slide is too short). */
    function fit() {
      const stage = panel.querySelector('.tg-sb-edit');
      if (!stage) return;
      const H = stage.clientHeight;
      let changed = false;
      for (const id of [...fitting, ...growing]) {
        const b = box(id), el = stage.querySelector('[data-box="' + id + '"]');
        if (!b || !el || el.classList.contains('tg-sb-typing')) continue;
        const grow = !fitting.has(id);
        fitting.delete(id);
        growing.delete(id);
        const inner = el.querySelector('.tg-sb-inner');
        const pad = el.offsetHeight - inner.clientHeight;
        for (let k = 0; k < 6; k++) {
          const need = round((inner.scrollHeight + pad + 2) / H * 100);
          if (grow && need <= b.h + 0.5) break;
          if (need <= 100) {
            b.h = Math.max(MIN_H, need);
            if (b.y + b.h > 100) b.y = round(100 - b.h);
            break;
          }
          // taller than the slide: smaller text
          b.size = round(b.size * 0.85);
          el.style.cssText = boxStyle(Object.assign({}, b, { h: 100 }));
        }
        el.style.cssText = boxStyle(b);
        changed = true;
      }
      if (stacking && [...fitting].some((id) => (stacking.ids || stacking).includes(id))) return; // wait for every piece
      if (stacking) {
        const ids = stacking.ids || stacking;
        const was = stacking.was;
        let y = null;
        for (const id of ids) {
          const b = box(id);
          if (!b) continue;
          if (y === null) y = b.y;
          b.y = round(Math.min(y, 100 - b.h));
          y = b.y + b.h + 1;
          const el = stage.querySelector('[data-box="' + id + '"]');
          if (el) el.style.cssText = boxStyle(b);
        }
        // what sat under the box moves down by as much as the pieces grew
        if (was && y !== null) {
          const grew = y - 1 - (was.y + was.h);
          if (grew > 0.5) {
            for (const b of slide().boxes) {
              if (ids.includes(b.id) || b.y < was.y + was.h - 0.5 || b.x >= was.x + was.w || b.x + b.w <= was.x) continue;
              b.y = round(Math.min(b.y + grew, 100 - b.h));
              const el = stage.querySelector('[data-box="' + b.id + '"]');
              if (el) el.style.cssText = boxStyle(b);
            }
          }
        }
        stacking = null;
      }
      if (changed) {
        save();
        const thumb = panel.querySelector('.tg-sb-strip [data-slide="' + index + '"] .tg-sb-stage');
        if (thumb) thumb.innerHTML = stageHtml(slide(), false);
      }
    }
    /** Mark boxes whose content does not fit, so the reader can enlarge them or shrink the text. */
    function markOverflow(container) {
      for (const el of container.querySelectorAll('.tg-sb-box')) {
        const inner = el.querySelector('.tg-sb-inner');
        const over = inner.scrollHeight > el.clientHeight + 2 || inner.scrollWidth > el.clientWidth + 2;
        el.classList.toggle('tg-sb-overflow', over);
        if (over) el.title = 'This box holds more than fits: drag its corner to make it bigger, make the text smaller, or split it';
        else el.removeAttribute('title');
      }
    }

    const btn = (act, label, extra = '') => '<button type="button" data-sb="' + act + '"' + extra + '>' + label + '</button>';
    function render(focus) {
      const d = deck();
      for (const s of d.slides) layout(s, resolve);
      const s = slide();
      const p = picked && box(picked);
      const sources = [...cached.values()];
      panel.innerHTML =
        '<header class="tg-sb-top">' +
          '<select data-sb-deck aria-label="Deck">' + drafts.map((x) => '<option value="' + esc(x.id) + '"' + (x.id === selected ? ' selected' : '') + '>' + esc(line(x.title) || 'Untitled deck') + '</option>').join('') + '</select>' +
          '<input data-sb-field="deck" aria-label="Deck title" value="' + esc(d.title) + '">' +
          btn('new-deck', 'New deck') + btn('present', '▶ Present', ' class="tg-sb-primary"') +
          '<details class="tg-sb-more"><summary>Export</summary><div>' +
            btn('download', 'Download Markdown') + btn('print', 'Print / save as PDF') +
            '<label><input type="checkbox" data-sb-speaker' + (exportSpeaker() ? ' checked' : '') + '> Speaker notes in Markdown</label>' +
            btn('delete-deck', 'Delete deck') + '</div></details>' +
          btn('close', '×', ' class="tg-sb-close" aria-label="Close the slide builder" title="Close the slide builder"') +
        '</header>' +
        '<div class="tg-sb-work">' +
          '<ol class="tg-sb-strip" aria-label="Slides">' + d.slides.map((x, i) =>
            '<li draggable="true" data-slide="' + i + '"' + (i === index ? ' aria-current="true"' : '') + '>' +
            '<button type="button" data-sb="select-slide" data-index="' + i + '" aria-label="Slide ' + (i + 1) + ': ' + esc(slideTitle(x, resolve) || 'untitled') + '">' +
            '<span class="tg-sb-num">' + (i + 1) + '</span><span class="tg-sb-thumb"><span class="tg-sb-stage">' + stageHtml(x, false) + '</span></span></button></li>').join('') +
            '<li class="tg-sb-strip-add">' + btn('add-slide', '+ Slide') + '</li></ol>' +
          '<div class="tg-sb-main">' +
            '<div class="tg-sb-tools" role="toolbar" aria-label="Slide tools">' +
              btn('add-text', '+ Text box', ' title="An empty box: type text and maths ($x^2$, $$…$$)"') +
              (s.boxes.some((b) => b.kind === 'title') ? '' : btn('add-title', '+ Title')) +
              '<details class="tg-sb-add"><summary>+ Pin or note</summary><div class="tg-sb-sources">' +
                (sources.length ? sources.map((x) => '<button type="button" draggable="true" data-sb="add-source" data-source="' + esc(x.id) + '"><strong>' +
                  esc(x.kind === 'note' ? 'Note' : 'Pin') + '</strong> ' + esc(line(x.title).slice(0, 90)) + '</button>').join('')
                  : '<p>Pin results or write notes in the paper, and they show up here.</p>') +
              '</div></details>' +
              btn('tidy', 'Tidy layout', ' title="Arrange the boxes under the title"') +
              '<span class="tg-sb-sep"></span>' +
              btn('undo', 'Undo', history.length ? '' : ' disabled') +
              btn('dup-slide', 'Duplicate slide') +
              btn('delete-slide', 'Delete slide', d.slides.length > 1 ? '' : ' disabled') +
            '</div>' +
            (p ? '<div class="tg-sb-tools tg-sb-boxtools" role="toolbar" aria-label="Box tools">' +
              '<span class="tg-sb-boxname">' + esc(boxName(p)) + '</span>' +
              (p.kind !== 'ref' ? btn('edit', 'Edit text') : btn('unlink', 'Copy to edit', ' title="Make an editable copy of this pin or note (it stops following later edits)"')) +
              btn('smaller', 'A−', ' aria-label="Smaller text"') + btn('bigger', 'A+', ' aria-label="Larger text"') +
              (p.kind !== 'title' ? btn('style', p.style === 'block' ? 'Plain' : 'Boxed', ' title="Show it plain or in a box with its heading"') : '') +
              (p.kind !== 'title' ? btn('split', 'Split', ' title="Cut it into smaller boxes: at paragraphs, displayed formulas and sentences"') : '') +
              btn('next-slide', 'To next slide', ' title="Move this box to the next slide (a new one after the last); you can also drag it onto a slide in the strip"') +
              btn('front', 'To front') + btn('back', 'To back') +
              (p.kind === 'ref' && resolve(p.ref)?.open ? btn('source', 'Go to source') : '') +
              btn('remove', 'Delete box') + '</div>' : '') +
            '<div class="tg-sb-canvas"><div class="tg-sb-stage tg-sb-edit" aria-label="Slide ' + (index + 1) + ' of ' + d.slides.length + '">' + stageHtml(s, true) +
              '<div class="tg-sb-guide tg-sb-guide-x" hidden></div><div class="tg-sb-guide tg-sb-guide-y" hidden></div>' +
              (s.boxes.length ? '' : '<p class="tg-sb-empty">Drag a paragraph, theorem or formula here from the paper (use the ⠿ To slide handle, or select text and drag it), add a pin or note, or add a text box.</p>') +
            '</div></div>' +
            '<label class="tg-sb-speaker">Speaker notes <small>(not shown when presenting)</small>' +
              '<textarea data-sb-field="speaker" aria-label="Speaker notes" rows="2" placeholder="What will you say on this slide?">' + esc(s.speaker || '') + '</textarea></label>' +
            speakerRefs(s) +
            '<p class="tg-sb-unsaved" role="alert"' + (paper && store.unsaved(paper) ? '' : ' hidden') + '>' + UNSAVED + '</p>' +
            '<div class="tg-sb-status" role="status"></div>' +
          '</div>' +
        '</div>';
      panel.style.setProperty('--tg-sb-font', o.paperFont?.() || '');
      requestAnimationFrame(() => {
        if (fitting.size || growing.size) fit();
        panel.querySelectorAll('.tg-sb-stage').forEach(markOverflow);
      });
      if (editing) startEdit(editing, true);
      if (focus) (panel.querySelector(focus) || panel).focus({ preventScroll: true });
    }
    // the Markdown speaker-notes opt-in holds only for the deck (of the paper) it was ticked for
    let speakerOptIn = '';
    const deckKey = () => (paper ? paper.key : '') + '\n' + selected;
    const exportSpeaker = () => speakerOptIn === deckKey();
    /** Pins and notes kept in the speaker notes: listed under them, with a way back onto the slide. */
    function speakerRefs(s) {
      const refs = s.refs.map((r, i) => ({ r, i })).filter(({ r }) => r.place === 'speaker');
      if (!refs.length) return '';
      return '<ul class="tg-sb-speaker-refs" aria-label="Linked in the speaker notes">' + refs.map(({ r, i }) => {
        const x = resolve(r.id);
        const text = x ? (r.memo ? x.memo : x.text) : '';
        return '<li><div class="tg-sb-speaker-copy"><strong>' + esc(r.memo ? 'Pin note' : x ? (x.kind === 'note' ? 'Reading note' : x.title) : 'Source no longer available') + '</strong> ' +
          (text ? rich(text) : '') + '</div>' +
          btn('ref-to-slide', 'Show on slide', ' data-index="' + i + '"') + btn('ref-remove', 'Remove', ' data-index="' + i + '"') + '</li>';
      }).join('') + '</ul>';
    }
    function status(msg) { const el = panel.querySelector('.tg-sb-status'); if (el) el.textContent = msg; }
    /** Draw the slide again in place, keeping focus where it was. */
    function redraw(focusBox) {
      render(focusBox ? '.tg-sb-edit [data-box="' + focusBox + '"]' : null);
    }

    // --- boxes ---------------------------------------------------------------

    /** Put a new box on the slide at (x, y) percent, sized to what it holds. */
    function place(b, at, remembered) {
      const s = slide();
      if (!remembered) remember();
      const weight = b.kind === 'ref' ? textWeight((() => { const x = resolve(b.ref); return x ? (b.memo ? x.memo : x.text) : ''; })()) : textWeight(b.text);
      b.id = newId();
      b.size = b.size || 1;
      b.w = b.w || (b.kind === 'title' ? 90 : 60);
      b.h = b.h || clamp(round(8 + weight * 12), 10, 70);
      if (at) { b.x = at.x - b.w / 2; b.y = at.y - 4; }
      else if (b.kind === 'title') { b.x = 5; b.y = 4; }
      else Object.assign(b, freeSpot(s.boxes, b.w, b.h));
      b.x = round(clamp(b.x, 0, 100 - b.w));
      b.y = round(clamp(b.y, 0, 100 - Math.min(b.h, 100)));
      b.h = Math.min(b.h, 100 - b.y);
      if (b.kind === 'ref' && !s.refs.some((r) => r.place === 'slide' && r.id === b.ref && !!r.memo === !!b.memo)) s.refs.push({ id: b.ref, place: 'slide', ...(b.memo ? { memo: true } : {}) });
      s.boxes.push(b);
      picked = b.id;
      fitting.add(b.id);
      save();
      redraw(b.id);
      return b;
    }
    /** Move a box to another slide (a new one after the last, for `to` past the end), at the same place. */
    function moveBox(id, to) {
      const from = slide(), b = box(id);
      if (!b || to === index || to < 0) return;
      remember();
      const slides = deck().slides;
      if (to >= slides.length) { slides.push({ title: '', text: '', speaker: '', refs: [], boxes: [] }); to = slides.length - 1; }
      const dest = slides[to];
      layout(dest, resolve);
      from.boxes = from.boxes.filter((x) => x !== b);
      if (b.kind === 'ref') {
        const same = (r) => r.place === 'slide' && r.id === b.ref && !!r.memo === !!b.memo;
        if (!from.boxes.some((x) => x.kind === 'ref' && x.ref === b.ref && !!x.memo === !!b.memo)) from.refs = from.refs.filter((r) => !same(r));
        if (!dest.refs.some(same)) dest.refs.push({ id: b.ref, place: 'slide', ...(b.memo ? { memo: true } : {}) });
      }
      if (b.kind === 'title') {
        // the title goes with its box: the slide it leaves has none now
        from.title = '';
        if (dest.boxes.some((x) => x.kind === 'title')) b.kind = 'text';
        else dest.title = b.text;
      } else if (b.kind !== 'title') {
        // under what the slide already holds, if it fits there
        const spot = freeSpot(dest.boxes, b.w, b.h);
        if (spot.h === b.h) Object.assign(b, { x: spot.x, y: spot.y, w: spot.w });
      }
      dest.boxes.push(b);
      index = to;
      picked = b.id;
      save();
      redraw(b.id);
      status('Moved to slide ' + (to + 1) + '.');
    }
    function removeBox(id) {
      const s = slide(), b = box(id);
      if (!b) return;
      remember();
      s.boxes = s.boxes.filter((x) => x !== b);
      if (b.kind === 'ref' && !s.boxes.some((x) => x.kind === 'ref' && x.ref === b.ref && !!x.memo === !!b.memo)) {
        s.refs = s.refs.filter((r) => !(r.place === 'slide' && r.id === b.ref && !!r.memo === !!b.memo));
      }
      if (b.kind === 'title') s.title = '';
      picked = null;
      save();
      redraw();
    }
    /** A linked pin or note as an editable copy. */
    function unlink(b) {
      const x = resolve(b.ref);
      remember();
      const s = slide();
      const copy = { id: b.id, kind: 'text', head: b.memo ? '' : x && x.kind === 'pin' ? x.title : '', text: x ? (b.memo ? x.memo : x.text) : '',
        style: b.style, x: b.x, y: b.y, w: b.w, h: b.h, size: b.size };
      s.boxes[s.boxes.indexOf(b)] = copy;
      if (!s.boxes.some((y) => y.kind === 'ref' && y.ref === b.ref && !!y.memo === !!b.memo)) {
        s.refs = s.refs.filter((r) => !(r.place === 'slide' && r.id === b.ref && !!r.memo === !!b.memo));
      }
      return copy;
    }
    /** Cut a box into smaller ones, stacked where it was (pieces: or splitText of its text). */
    function split(b, pieces) {
      // work out the pieces first: a box that does not split stays as it is (and linked)
      let parts = pieces;
      if (!parts) {
        const x = b.kind === 'ref' ? resolve(b.ref) : null;
        parts = splitText(b.kind === 'ref' ? (x ? (b.memo ? x.memo : x.text) : '') : b.text);
      }
      if (parts.length < 2) { status('Nothing to split: this box holds a single sentence or formula.'); return; }
      if (b.kind === 'ref') b = unlink(b);
      else remember();
      const s = slide();
      const ws = parts.map(textWeight);
      const total = ws.reduce((a, c) => a + c, 0);
      // the pieces share the box's height, and grow it a little when they need to
      const height = clamp(Math.max(b.h, parts.length * 9), b.h, 100 - b.y);
      let y = b.y;
      const made = parts.map((text, k) => {
        const h = Math.max(MIN_H, round(height * ws[k] / total) - (k < parts.length - 1 ? 1 : 0));
        const n = { id: k ? newId() : b.id, kind: 'text', head: k ? '' : b.head || '', text, style: b.style, x: b.x, y: round(y), w: b.w, h: Math.min(h, 100 - y), size: b.size };
        y += h + 1;
        return n;
      });
      s.boxes.splice(s.boxes.indexOf(b), 1, ...made);
      for (const n of made) fitting.add(n.id);
      stacking = { ids: made.map((n) => n.id), was: { x: b.x, y: b.y, w: b.w, h: b.h } };
      picked = made[0].id;
      save();
      redraw(made[0].id);
      status('Split into ' + made.length + ' boxes. Drag one onto a slide in the strip, or use To next slide, to carry it over.');
    }

    // --- typing in a box -----------------------------------------------------

    function startEdit(id, again) {
      const b = box(id);
      const el = panel.querySelector('.tg-sb-edit [data-box="' + id + '"]');
      if (!b || !el || b.kind === 'ref') return;
      if (!again) remember();
      editing = id;
      picked = id;
      el.classList.add('tg-sb-typing');
      const inner = el.querySelector('.tg-sb-inner');
      inner.innerHTML = (b.kind === 'text' ? '<input class="tg-sb-head-input" aria-label="Heading (optional)" placeholder="Heading (optional), e.g. Theorem 1" value="' + esc(b.head || '') + '">' : '') +
        '<textarea class="tg-sb-text-input" aria-label="' + (b.kind === 'title' ? 'Slide title' : 'Box text') + '" placeholder="' +
        (b.kind === 'title' ? 'Slide title' : 'Text and maths: $x^2$ inline, $$\\int f$$ displayed. A blank line starts a paragraph; - starts a bullet.') + '">' + esc(b.text || '') + '</textarea>' +
        '<div class="tg-sb-typing-bar">' + (b.kind === 'text' ? btn('split-here', 'Split at cursor', ' title="Cut the box in two where the cursor is"') : '') + btn('done', 'Done') + '</div>';
      const ta = inner.querySelector('textarea');
      ta.focus({ preventScroll: true });
      ta.setSelectionRange(ta.value.length, ta.value.length);
    }
    function finishEdit() {
      if (!editing) return;
      const b = box(editing);
      const el = panel.querySelector('.tg-sb-edit [data-box="' + editing + '"]');
      const id = editing;
      editing = null;
      if (b && el) {
        const ta = el.querySelector('.tg-sb-text-input');
        const head = el.querySelector('.tg-sb-head-input');
        if (ta) b.text = ta.value;
        if (head) b.head = head.value;
        if (b.kind === 'title') slide().title = b.text;
        growing.add(id);
      }
      save();
      redraw(id);
    }

    // --- moving and resizing -------------------------------------------------

    let drag = null;
    panel.addEventListener('pointerdown', (e) => {
      const el = e.target.closest('.tg-sb-edit .tg-sb-box');
      if (!el || e.button > 0 || e.target.closest('textarea, input, button')) return;
      if (el.classList.contains('tg-sb-typing')) return;
      const b = box(el.dataset.box);
      if (!b) return;
      if (editing && editing !== b.id) finishEdit();
      const stage = panel.querySelector('.tg-sb-edit');
      const rect = stage.getBoundingClientRect();
      drag = { id: b.id, el, rect, mode: e.target.dataset.resize || 'move', sx: e.clientX, sy: e.clientY, start: { x: b.x, y: b.y, w: b.w, h: b.h }, moved: false, pointer: e.pointerId };
      if (picked !== b.id) {
        picked = b.id;
        panel.querySelectorAll('.tg-sb-picked').forEach((x) => x.classList.remove('tg-sb-picked'));
        el.classList.add('tg-sb-picked');
      }
      el.setPointerCapture(e.pointerId);
      e.preventDefault();
    });
    panel.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.pointer) return;
      const dx = (e.clientX - drag.sx) / drag.rect.width * 100;
      const dy = (e.clientY - drag.sy) / drag.rect.height * 100;
      if (!drag.moved && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) < 4) return;
      if (!drag.moved) { remember(); drag.moved = true; }
      const b = box(drag.id);
      const s0 = drag.start;
      const others = slide().boxes.filter((x) => x !== b);
      let r;
      if (drag.mode === 'move') {
        r = { x: clamp(s0.x + dx, 0, 100 - s0.w), y: clamp(s0.y + dy, 0, 100 - s0.h), w: s0.w, h: s0.h };
        if (!e.altKey) r = snap(r, others);
        r.x = clamp(r.x, 0, 100 - r.w);
        r.y = clamp(r.y, 0, 100 - r.h);
      } else {
        r = { x: s0.x, y: s0.y, w: drag.mode === 's' ? s0.w : clamp(s0.w + dx, MIN_W, 100 - s0.x), h: drag.mode === 'e' ? s0.h : clamp(s0.h + dy, MIN_H, 100 - s0.y) };
        if (!e.altKey) {
          // the dragged edges snap like a moving box's far edges
          const sn = snap({ x: r.x + r.w, y: r.y + r.h, w: 0, h: 0 }, others);
          if (drag.mode !== 's') r.w = clamp(round(sn.x - r.x), MIN_W, 100 - r.x);
          if (drag.mode !== 'e') r.h = clamp(round(sn.y - r.y), MIN_H, 100 - r.y);
          r.guides = sn.guides;
        }
      }
      b.x = round(r.x); b.y = round(r.y); b.w = round(r.w); b.h = round(r.h);
      drag.el.style.cssText = boxStyle(b);
      if (drag.mode === 'move') {
        // over a slide in the strip: it goes there when let go
        const li = doc.elementFromPoint(e.clientX, e.clientY)?.closest('.tg-sb-strip li[data-slide]');
        panel.querySelectorAll('.tg-sb-strip .tg-sb-target').forEach((x) => { if (x !== li) x.classList.remove('tg-sb-target'); });
        if (li && +li.dataset.slide !== index) li.classList.add('tg-sb-target');
      }
      const gx = panel.querySelector('.tg-sb-guide-x'), gy = panel.querySelector('.tg-sb-guide-y');
      const g = r.guides || {};
      gx.hidden = g.x == null; if (g.x != null) gx.style.left = g.x + '%';
      gy.hidden = g.y == null; if (g.y != null) gy.style.top = g.y + '%';
    });
    function endDrag(e) {
      if (!drag || e.pointerId !== drag.pointer) return;
      const d = drag;
      drag = null;
      panel.querySelectorAll('.tg-sb-guide').forEach((g) => { g.hidden = true; });
      const onto = d.moved && d.mode === 'move' && doc.elementFromPoint(e.clientX, e.clientY)?.closest('.tg-sb-strip li[data-slide]');
      panel.querySelectorAll('.tg-sb-strip .tg-sb-target').forEach((x) => x.classList.remove('tg-sb-target'));
      if (onto && +onto.dataset.slide !== index) {
        Object.assign(box(d.id), d.start);
        history.pop(); // moveBox remembers the slide as it was before the drag
        return moveBox(d.id, +onto.dataset.slide);
      }
      if (d.moved) {
        save();
        markOverflow(panel.querySelector('.tg-sb-edit'));
        // the thumbnail follows
        const thumb = panel.querySelector('.tg-sb-strip [data-slide="' + index + '"] .tg-sb-stage');
        if (thumb) thumb.innerHTML = stageHtml(slide(), false);
      } else if (e.type === 'pointerup') {
        redraw(d.id); // picked: show its tools
      }
    }
    panel.addEventListener('pointerup', endDrag);
    panel.addEventListener('pointercancel', endDrag);
    panel.addEventListener('dblclick', (e) => {
      const el = e.target.closest('.tg-sb-edit .tg-sb-box');
      if (el && !el.classList.contains('tg-sb-typing')) startEdit(el.dataset.box);
    });

    // --- buttons, fields, keys ------------------------------------------------

    // a menu (Export, + Pin or note) closes on a click anywhere else, or once a choice in it is made
    doc.addEventListener('click', (e) => {
      for (const d of panel.querySelectorAll('details[open]')) {
        if (!d.contains(e.target) || (e.target.closest('button') && d.querySelector('div').contains(e.target))) d.open = false;
      }
    }, true);
    panel.addEventListener('click', (e) => {
      const b = e.target.closest('[data-sb]');
      if (!b) {
        // a click on the empty slide drops the selection
        if (e.target.closest('.tg-sb-stage.tg-sb-edit') && !e.target.closest('.tg-sb-box') && picked && !editing) { picked = null; redraw(); }
        return;
      }
      const act = b.dataset.sb;
      const p = picked && box(picked);
      switch (act) {
        case 'close': return close();
        case 'present': return present(index);
        case 'new-deck': create(null); return render('[data-sb-field="deck"]');
        case 'download': {
          refresh();
          const name = (line(deck().title).replace(/[^-\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 80) || 'slides') + '.md';
          o.download(markdown(deck(), resolve, exportSpeaker(), paper.title), name);
          return status('Markdown downloaded.');
        }
        case 'print': return printDeck();
        case 'delete-deck': {
          if (!win.confirm('Delete this deck and the text on its slides? Your pins and notes stay.')) return;
          const gone = selected;
          drafts = drafts.filter((d) => d.id !== gone);
          persist({ remove: [gone] });
          if (!drafts.length) create(null);
          selected = drafts[drafts.length - 1].id;
          index = 0; picked = null; history = []; future = []; speakerOptIn = '';
          return render('[data-sb-deck]');
        }
        case 'select-slide': return go(+b.dataset.index);
        case 'add-slide': {
          remember();
          deck().slides.splice(index + 1, 0, { title: '', text: '', speaker: '', refs: [], boxes: [{ id: newId(), kind: 'title', text: '', x: 5, y: 4, w: 90, h: 13, size: 1 }] });
          index++; picked = null;
          save();
          render();
          return startEdit(slide().boxes[0].id, true);
        }
        case 'dup-slide': {
          remember();
          const copy = JSON.parse(JSON.stringify(slide()));
          for (const x of copy.boxes) x.id = newId();
          deck().slides.splice(index + 1, 0, copy);
          index++; picked = null;
          save();
          return render('[aria-current="true"] button');
        }
        case 'delete-slide': {
          if (deck().slides.length < 2) return;
          remember();
          deck().slides.splice(index, 1);
          index = Math.min(index, deck().slides.length - 1);
          picked = null;
          save();
          status('Slide deleted. Undo brings it back.');
          return render('[aria-current="true"] button');
        }
        case 'add-text': { const n = place({ kind: 'text', text: '', w: 60, h: 18 }); return startEdit(n.id, true); }
        case 'add-title': { const n = place({ kind: 'title', text: '', x: 5, y: 4, w: 90, h: 13 }); return startEdit(n.id, true); }
        case 'add-source': {
          const x = resolve(b.dataset.source);
          if (!x) return;
          return place({ kind: 'ref', ref: x.id, style: x.kind === 'pin' ? 'block' : 'plain', w: 80 });
        }
        case 'tidy': {
          remember();
          tidy(slide().boxes, (x) => textWeight(x.kind === 'ref' ? (resolve(x.ref)?.text || '') : x.text));
          save();
          return redraw(picked);
        }
        case 'undo': return undo(false);
        case 'edit': return p && startEdit(p.id);
        case 'done': return finishEdit();
        case 'split-here': {
          const ta = panel.querySelector('.tg-sb-typing .tg-sb-text-input');
          const head = panel.querySelector('.tg-sb-typing .tg-sb-head-input');
          const t = box(editing);
          if (!ta || !t) return;
          t.text = ta.value;
          if (head) t.head = head.value;
          const parts = splitAt(ta.value, ta.selectionStart);
          if (parts.length < 2) {
            // nothing to cut here: keep typing in the same box
            status('Nothing to split here: put the cursor between two sentences or paragraphs.');
            return ta.focus();
          }
          editing = null;
          return split(t, parts);
        }
        case 'unlink': if (p) { unlink(p); save(); redraw(p.id); startEdit(p.id, true); } return;
        case 'smaller': case 'bigger':
          if (!p) return;
          remember();
          p.size = round(clamp((p.size || 1) * (act === 'bigger' ? 1.15 : 1 / 1.15), 0.4, 3));
          save();
          return redraw(p.id);
        case 'style': if (p) { remember(); p.style = p.style === 'block' ? 'plain' : 'block'; save(); redraw(p.id); } return;
        case 'split': return p && split(p);
        case 'front': case 'back': {
          if (!p) return;
          remember();
          const list = slide().boxes;
          list.splice(list.indexOf(p), 1);
          if (act === 'front') list.push(p); else list.unshift(p);
          save();
          return redraw(p.id);
        }
        case 'source': {
          const x = p && resolve(p.ref);
          if (x && x.open) x.open();
          return;
        }
        case 'remove': return p && removeBox(p.id);
        case 'next-slide': return p && moveBox(p.id, index + 1);
        case 'ref-remove': case 'ref-to-slide': {
          const s = slide(), i = +b.dataset.index, r = s.refs[i];
          if (!r) return;
          remember();
          s.refs.splice(i, 1);
          if (act === 'ref-remove') { save(); return redraw(); }
          return place({ kind: 'ref', ref: r.id, memo: !!r.memo, style: 'plain', w: 80 }, null, true);
        }
      }
    });
    panel.addEventListener('input', (e) => {
      const k = e.target.dataset.sbField;
      if (k === 'deck') {
        deck().title = e.target.value;
        const opt = panel.querySelector('[data-sb-deck]').selectedOptions[0];
        if (opt) opt.textContent = line(e.target.value) || 'Untitled deck';
        save();
      } else if (k === 'speaker') {
        slide().speaker = e.target.value;
        save();
      } else if (e.target.matches('.tg-sb-text-input, .tg-sb-head-input') && editing) {
        const b = box(editing);
        if (e.target.matches('.tg-sb-text-input')) b.text = e.target.value; else b.head = e.target.value;
        if (b.kind === 'title') slide().title = b.text;
        save();
      }
    });
    panel.addEventListener('change', (e) => {
      if (e.target.matches('[data-sb-deck]')) {
        selected = e.target.value;
        index = 0; picked = editing = null; history = []; future = []; speakerOptIn = '';
        render('[data-sb-deck]');
      } else if (e.target.matches('[data-sb-speaker]')) speakerOptIn = e.target.checked ? deckKey() : '';
    });
    panel.addEventListener('focusout', (e) => {
      // typing ends when focus leaves the box
      if (!editing || !e.target.closest('.tg-sb-typing')) return;
      setTimeout(() => {
        const el = panel.querySelector('.tg-sb-typing');
        if (editing && el && !el.contains(doc.activeElement)) finishEdit();
      }, 0);
    });
    panel.addEventListener('keydown', (e) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && !e.altKey && (e.key === 'z' || e.key === 'Z' || e.key === 'y') && !e.target.closest('textarea, input')) {
        e.preventDefault();
        return undo(e.key === 'y' || e.shiftKey);
      }
      if (editing && e.target.closest('.tg-sb-typing')) {
        if (e.key === 'Escape' || (e.key === 'Enter' && mod)) { e.preventDefault(); e.stopPropagation(); finishEdit(); }
        return;
      }
      const el = e.target.closest('.tg-sb-edit .tg-sb-box');
      if (el) {
        const b = box(el.dataset.box);
        if (!b) return;
        if (e.key === 'Enter') { e.preventDefault(); return startEdit(b.id); }
        if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); return removeBox(b.id); }
        const step = e.shiftKey ? 5 : 1;
        const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
        const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
        if (dx || dy) {
          e.preventDefault();
          remember();
          if (e.altKey) { b.w = clamp(b.w + dx, MIN_W, 100 - b.x); b.h = clamp(b.h + dy, MIN_H, 100 - b.y); }
          else { b.x = clamp(b.x + dx, 0, 100 - b.w); b.y = clamp(b.y + dy, 0, 100 - b.h); }
          picked = b.id;
          save();
          return redraw(b.id);
        }
        if (e.key === 'Escape') { picked = null; redraw(); }
        return;
      }
      // the strip: Alt+↑/↓ moves the current slide
      if (e.target.closest('.tg-sb-strip') && e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        e.preventDefault();
        moveSlide(index, index + (e.key === 'ArrowUp' ? -1 : 1));
      }
      if (e.key === 'Escape' && !e.target.closest('textarea, input, select, details')) close();
    });
    function go(i) {
      if (editing) finishEdit();
      index = clamp(i, 0, deck().slides.length - 1);
      picked = null;
      render('[aria-current="true"] button');
    }
    function moveSlide(from, to) {
      const slides = deck().slides;
      if (to < 0 || to >= slides.length || from === to) return;
      remember();
      const [s] = slides.splice(from, 1);
      slides.splice(to, 0, s);
      index = to;
      save();
      render('[aria-current="true"] button');
    }

    // --- dragging in: pins and notes, paper blocks, selections, slide order ----

    const payload = (data) => JSON.stringify(data);
    function stagePoint(e) {
      const r = panel.querySelector('.tg-sb-edit').getBoundingClientRect();
      return { x: clamp((e.clientX - r.left) / r.width * 100, 0, 100), y: clamp((e.clientY - r.top) / r.height * 100, 0, 100) };
    }
    function dropData(data, at) {
      if (data.source) {
        const x = resolve(data.source);
        if (x) place({ kind: 'ref', ref: x.id, style: x.kind === 'pin' ? 'block' : 'plain', w: 80 }, at);
      } else if (typeof data.text === 'string' && (data.text.trim() || line(data.head))) {
        place({ kind: 'text', head: line(data.head), text: data.text.trim(), style: data.style === 'block' ? 'block' : 'plain', w: data.wide ? 80 : 60 }, at);
      }
    }
    panel.addEventListener('dragstart', (e) => {
      const src = e.target.closest && e.target.closest('[data-sb="add-source"]');
      const li = e.target.closest && e.target.closest('.tg-sb-strip li[data-slide]');
      if (src) { e.dataTransfer.setData(MIME, payload({ source: src.dataset.source })); e.dataTransfer.effectAllowed = 'copy'; }
      else if (li) { e.dataTransfer.setData(MIME, payload({ slide: +li.dataset.slide })); e.dataTransfer.effectAllowed = 'move'; }
    });
    panel.addEventListener('dragover', (e) => {
      const types = Array.from(e.dataTransfer.types || []);
      const onStage = e.target.closest('.tg-sb-stage.tg-sb-edit, .tg-sb-canvas');
      const onStrip = e.target.closest('.tg-sb-strip li');
      if ((onStage && (types.includes(MIME) || types.includes('text/plain'))) || (onStrip && types.includes(MIME))) {
        e.preventDefault();
        e.dataTransfer.dropEffect = onStrip ? 'move' : 'copy';
        panel.classList.toggle('tg-sb-dropping', !!onStage);
      }
    });
    panel.addEventListener('dragleave', (e) => { if (!panel.contains(e.relatedTarget)) panel.classList.remove('tg-sb-dropping'); });
    panel.addEventListener('drop', (e) => {
      panel.classList.remove('tg-sb-dropping');
      let data = null;
      try { data = JSON.parse(e.dataTransfer.getData(MIME) || 'null'); } catch (err) { data = null; }
      const strip = e.target.closest('.tg-sb-strip li');
      if (strip) {
        e.preventDefault();
        const to = strip.dataset.slide == null ? deck().slides.length - 1 : +strip.dataset.slide;
        if (data && Number.isInteger(data.slide)) return moveSlide(data.slide, to);
        // something else dropped on a thumbnail: it goes onto that slide
        if (data || e.dataTransfer.getData('text/plain')) { go(to); dropData(data || { text: e.dataTransfer.getData('text/plain') }); }
        return;
      }
      if (!e.target.closest('.tg-sb-canvas')) return;
      e.preventDefault();
      if (editing) finishEdit();
      dropData(data && !Number.isInteger(data.slide) ? data : { text: e.dataTransfer.getData('text/plain') }, stagePoint(e));
    });

    // The ⠿ handle by the paper block under the pointer (or the one last tapped)
    function blockAt(target) {
      if (!target || !target.closest || !o.root.contains(target) || target.closest('button, a, input, textarea, .tg-sb-grab')) return null;
      return target.closest('.math-display') || target.closest('.theorem, .proof') ||
        target.closest('p, li.item, blockquote, .abstract, figure, h2, h3, h4');
    }
    function showGrab(el) {
      if (!el || !o.block(el)) { grab.hidden = true; grabbed = null; return; }
      grabbed = el;
      const r = el.getBoundingClientRect();
      const host = o.root.getBoundingClientRect();
      grab.hidden = false;
      // beside the block on the left, or just above its corner when there is no room
      const room = r.left - grab.offsetWidth - 6 >= Math.max(4, host.left - 40);
      grab.style.left = (room ? r.left - grab.offsetWidth - 6 : Math.max(4, r.left)) + 'px';
      grab.style.top = Math.max(host.top, room ? r.top : r.top - grab.offsetHeight - 2) + 'px';
    }
    let grabTimer = 0;
    function onRootMove(e) {
      if (panel.hidden || e.pointerType === 'touch' || drag) return;
      const el = blockAt(e.target);
      if (el === grabbed) return;
      clearTimeout(grabTimer);
      grabTimer = setTimeout(() => showGrab(el), el ? 60 : 400);
    }
    function onRootTap(e) {
      if (panel.hidden || e.pointerType === 'mouse') return; // a finger or a pen
      const el = blockAt(e.target);
      if (el) showGrab(el);
    }
    function onRootScroll() { if (!grab.hidden) { grab.hidden = true; grabbed = null; } }
    grab.addEventListener('pointerenter', () => clearTimeout(grabTimer));
    grab.addEventListener('dragstart', (e) => {
      const data = grabbed && o.block(grabbed);
      if (!data) { e.preventDefault(); return; }
      e.dataTransfer.setData(MIME, payload(data));
      e.dataTransfer.setData('text/plain', (data.head ? data.head + '. ' : '') + data.text);
      e.dataTransfer.effectAllowed = 'copy';
      try { e.dataTransfer.setDragImage(grabbed, 10, 10); } catch (err) { /* only the handle shows */ }
      panel.classList.add('tg-sb-incoming');
    });
    grab.addEventListener('dragend', () => panel.classList.remove('tg-sb-incoming'));
    grab.addEventListener('click', () => {
      const data = grabbed && o.block(grabbed);
      if (!data) return;
      dropData(data);
      grab.hidden = true;
      status('Added to slide ' + (index + 1) + '.');
    });
    // a selection dragged from the paper carries its maths as TeX
    function onRootDragStart(e) {
      if (panel.hidden || e.target === grab) return;
      const sel = win.getSelection();
      if (!sel || sel.isCollapsed || !sel.rangeCount) return;
      const range = sel.getRangeAt(0);
      if (!o.root.contains(range.commonAncestorContainer)) return;
      const text = o.excerpt(range);
      if (text) { e.dataTransfer.setData(MIME, payload({ text })); panel.classList.add('tg-sb-incoming'); }
    }
    function onRootDragEnd() { panel.classList.remove('tg-sb-incoming'); }

    // the panel's width, by dragging its edge
    const WIDTH_KEY = 'texglass:slide-builder-width';
    // kept per kind of screen (src/screenprefs.js)
    const rawLs = {
      get: (k) => win.localStorage.getItem(k),
      set: (k, v) => win.localStorage.setItem(k, v),
      remove: (k) => win.localStorage.removeItem(k),
    };
    const ls = win.TeXglassScreenPrefs ? win.TeXglassScreenPrefs.wrap(rawLs, win) : rawLs;
    try { const w = +ls.get(WIDTH_KEY); if (w >= 25 && w <= 80) panel.style.setProperty('--tg-sb-width', w + '%'); } catch (e) { /* default width */ }
    grip.addEventListener('pointerdown', (e) => {
      const total = o.container.getBoundingClientRect();
      grip.setPointerCapture(e.pointerId);
      const move = (ev) => {
        const w = clamp((total.right - ev.clientX) / total.width * 100, 25, 80);
        panel.style.setProperty('--tg-sb-width', round(w) + '%');
      };
      const up = () => {
        grip.removeEventListener('pointermove', move);
        grip.removeEventListener('pointerup', up);
        try { ls.set(WIDTH_KEY, parseFloat(panel.style.getPropertyValue('--tg-sb-width')) || ''); } catch (err) { /* not kept */ }
        requestAnimationFrame(() => markOverflow(panel.querySelector('.tg-sb-edit')));
      };
      grip.addEventListener('pointermove', move);
      grip.addEventListener('pointerup', up);
    });
    grip.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      const now = parseFloat(panel.style.getPropertyValue('--tg-sb-width')) || 46;
      panel.style.setProperty('--tg-sb-width', clamp(now + (e.key === 'ArrowLeft' ? 3 : -3), 25, 80) + '%');
    });

    // --- presenting ------------------------------------------------------------

    function present(at) {
      if (editing) finishEdit();
      refresh();
      showAt = clamp(at, 0, deck().slides.length - 1);
      // every presentation starts with the speaker notes hidden, whatever the last one ended with
      showNotes = false;
      show.hidden = false;
      show.classList.toggle('tg-sb-show-notes', showNotes);
      drawShow();
      show.focus({ preventScroll: true });
      if (show.requestFullscreen && !doc.fullscreenElement) show.requestFullscreen().catch(() => { /* the window is enough */ });
    }
    function drawShow() {
      const d = deck(), s = d.slides[showAt];
      layout(s, resolve);
      const had = doc.activeElement && show.contains(doc.activeElement) ? doc.activeElement.dataset.show || 'surface' : '';
      const notes = [String(s.speaker || '').trim() ? rich(s.speaker) : '']
        .concat(s.refs.filter((r) => r.place === 'speaker').map((r) => { const x = resolve(r.id); return x ? rich(r.memo ? x.memo : x.text) : ''; }))
        .filter(Boolean).join('');
      show.innerHTML = '<div class="tg-sb-show-stage"><div class="tg-sb-stage tg-sb-big" style="--tg-sb-font:' + esc(o.paperFont?.() || '') + '">' + stageHtml(s, false) + '</div></div>' +
        // the notes are drawn only while shown, so nothing of them is on the audience's screen otherwise
        (showNotes ? '<aside class="tg-sb-show-notes-panel" aria-label="Speaker notes">' + (notes || '<p>No speaker notes on this slide.</p>') + '</aside>' : '') +
        '<nav class="tg-sb-show-bar" aria-label="Presentation controls">' +
          '<button type="button" data-show="prev" aria-label="Previous slide"' + (showAt ? '' : ' disabled') + '>‹</button>' +
          '<span role="status">' + (showAt + 1) + ' / ' + d.slides.length + '</span>' +
          '<button type="button" data-show="next" aria-label="Next slide"' + (showAt < d.slides.length - 1 ? '' : ' disabled') + '>›</button>' +
          '<button type="button" data-show="notes" aria-pressed="' + showNotes + '" title="Speaker notes (N)">Notes</button>' +
          '<button type="button" data-show="exit" title="Exit (Esc)">Exit</button></nav>';
      fitShow();
      // redrawing removed the focused control: put focus back on its new copy, or on the show itself
      if (had) {
        const again = had !== 'surface' && show.querySelector('[data-show="' + had + '"]');
        (again && !again.disabled ? again : show).focus({ preventScroll: true });
      }
    }
    function fitShow() {
      const stage = show.querySelector('.tg-sb-big');
      if (!stage) return;
      const area = show.querySelector('.tg-sb-show-stage').getBoundingClientRect();
      const w = Math.min(area.width, area.height * 16 / 9);
      stage.style.width = w + 'px';
    }
    function endShow() {
      show.hidden = true;
      if (doc.fullscreenElement === show && doc.exitFullscreen) doc.exitFullscreen().catch(() => {});
      if (!panel.hidden) { go(showAt); }
    }
    function step(k) {
      const n = clamp(showAt + k, 0, deck().slides.length - 1);
      if (n !== showAt) { showAt = n; drawShow(); }
    }
    show.addEventListener('click', (e) => {
      const b = e.target.closest('[data-show]');
      if (!b) {
        if (e.target.closest('a')) return;
        // a click on the slide: the right two-thirds go on, the left third goes back
        const r = show.getBoundingClientRect();
        return step(e.clientX - r.left < r.width / 3 ? -1 : 1);
      }
      const a = b.dataset.show;
      if (a === 'prev') step(-1);
      else if (a === 'next') step(1);
      else if (a === 'exit') endShow();
      else if (a === 'notes') { showNotes = !showNotes; drawShow(); }
    });
    show.addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const k = e.key;
      // Enter and Space on a focused control press that control
      if ((k === 'Enter' || k === ' ') && e.target.closest('button, a')) return;
      if (k === 'ArrowRight' || k === 'ArrowDown' || k === 'PageDown' || k === ' ' || k === 'Enter') { e.preventDefault(); step(1); }
      else if (k === 'ArrowLeft' || k === 'ArrowUp' || k === 'PageUp' || k === 'Backspace') { e.preventDefault(); step(-1); }
      else if (k === 'Home') { e.preventDefault(); showAt = 0; drawShow(); }
      else if (k === 'End') { e.preventDefault(); showAt = deck().slides.length - 1; drawShow(); }
      else if (k === 'n' || k === 'N') { e.preventDefault(); showNotes = !showNotes; drawShow(); }
      else if (k === 'Escape') { e.preventDefault(); e.stopPropagation(); endShow(); }
    });
    win.addEventListener('resize', () => { if (!show.hidden) fitShow(); });
    doc.addEventListener('fullscreenchange', () => {
      if (!show.hidden) requestAnimationFrame(fitShow);
      // ended before full screen came through: leave it again, or the screen stays
      // full of a hidden presentation and the page under it cannot be clicked
      else if (doc.fullscreenElement === show && doc.exitFullscreen) doc.exitFullscreen().catch(() => {});
    });

    /** Print the deck, one slide to a landscape page (or save it as a PDF). */
    function printDeck() {
      if (editing) finishEdit();
      refresh();
      const d = deck();
      const sheet = doc.createElement('div');
      sheet.className = 'tg-sb-print';
      sheet.innerHTML = d.slides.map((s) => { layout(s, resolve); return '<div class="tg-sb-stage tg-sb-page">' + stageHtml(s, false) + '</div>'; }).join('');
      sheet.style.setProperty('--tg-sb-font', o.paperFont?.() || '');
      const page = doc.createElement('style');
      page.textContent = '@page { size: 254mm 142.875mm; margin: 0; }';
      doc.head.append(page);
      doc.body.append(sheet);
      doc.body.classList.add('tg-sb-printing');
      const done = () => {
        win.removeEventListener('afterprint', done);
        sheet.remove(); page.remove();
        doc.body.classList.remove('tg-sb-printing');
      };
      win.addEventListener('afterprint', done);
      setTimeout(() => { win.print(); setTimeout(() => { if (sheet.isConnected && !win.matchMedia('print').matches) done(); }, 1000); }, 50);
    }

    // --- opening and closing -----------------------------------------------------

    function create(set) {
      const items = set ? o.setItems(set) : [];
      const d = { id: newId(), set: set || '', title: set || 'Untitled deck', slides: items.map((x) => ({
        title: '', text: '', speaker: '', refs: [{ id: x.id, place: 'slide' }, ...(x.memo ? [{ id: x.id, place: 'speaker', memo: true }] : [])],
      })) };
      if (!d.slides.length) d.slides.push({ title: '', text: '', speaker: '', refs: [] });
      drafts.push(d);
      selected = d.id;
      index = 0;
      speakerOptIn = '';
      save();
    }
    let opener = null;
    /** grow: ids of boxes whose text changed elsewhere (the AI tools), made taller once drawn if it no longer fits. */
    function open(set, deckId, at, from, grow) {
      paper = o.paper();
      if (!paper) return false;
      drafts = store.read(win, paper);
      refresh();
      const existing = deckId ? drafts.find((x) => x.id === deckId)
        : set ? [...drafts].reverse().find((x) => x.set === set) : drafts.find((x) => x.id === selected) || drafts[drafts.length - 1];
      if (existing) selected = existing.id;
      else create(set);
      index = clamp(at || 0, 0, deck().slides.length - 1);
      picked = editing = null;
      history = []; future = []; speakerOptIn = '';
      for (const id of grow || []) growing.add(id);
      panel.hidden = false;
      grip.hidden = false;
      o.root.classList.add('tg-sb-source');
      doc.body.classList.add('tg-sb-open');
      o.root.addEventListener('pointermove', onRootMove);
      o.root.addEventListener('pointerup', onRootTap);
      o.root.addEventListener('dragstart', onRootDragStart);
      o.root.addEventListener('dragend', onRootDragEnd);
      (o.root.closest('.pane') || win).addEventListener('scroll', onRootScroll, { passive: true });
      opener = from || null;
      render();
      save();
      panel.querySelector('[aria-current="true"] button')?.focus({ preventScroll: true });
      return true;
    }
    function close() {
      if (editing) finishEdit();
      panel.hidden = true;
      grip.hidden = true;
      grab.hidden = true;
      grabbed = null;
      o.root.classList.remove('tg-sb-source');
      doc.body.classList.remove('tg-sb-open');
      o.root.removeEventListener('pointermove', onRootMove);
      o.root.removeEventListener('pointerup', onRootTap);
      o.root.removeEventListener('dragstart', onRootDragStart);
      o.root.removeEventListener('dragend', onRootDragEnd);
      (o.root.closest('.pane') || win).removeEventListener('scroll', onRootScroll);
      const back = opener;
      opener = null;
      if (back && !(back.restore && back.restore())) {
        const el = back.el || back;
        if (el && el.isConnected && el.getClientRects && el.getClientRects().length) el.focus({ preventScroll: true });
      }
    }
    /** After the paper is drawn again: links follow, the panel stays. */
    function update() {
      if (panel.hidden || !paper) return;
      if (o.paper()?.key !== paper.key) return close();
      const was = signature();
      refresh();
      // only when a pin or note on the slides changed: drawing again on every render would jump under the pointer
      if (signature() !== was && !editing && !drag) render();
    }
    function signature() {
      return JSON.stringify([...cached.values()].map((x) => [x.id, x.title, x.text, x.memo, x.citation]));
    }
    /**
     * Decks of these papers changed on another device (synced through the
     * notes gist): show them, once nothing is being typed or dragged here.
     */
    let reloadTimer = 0;
    function reload(keys) {
      clearTimeout(reloadTimer);
      if (panel.hidden || !paper || !(keys || []).includes(paper.key)) return;
      if (editing || drag || !show.hidden) { reloadTimer = setTimeout(() => reload(keys), 1000); return; }
      drafts = store.read(win, paper);
      if (!drafts.length) create(null);
      if (!deck()) { selected = drafts[drafts.length - 1].id; index = 0; picked = null; history = []; future = []; speakerOptIn = ''; }
      index = clamp(index, 0, deck().slides.length - 1);
      if (picked && !box(picked)) picked = null;
      history = []; future = [];
      const focus = doc.activeElement && panel.contains(doc.activeElement) && doc.activeElement.matches('[data-sb-field="speaker"], [data-sb-field="deck"]') ? '[data-sb-field="' + doc.activeElement.dataset.sbField + '"]' : null;
      render(focus);
    }

    /** A deck of the open paper as Markdown, whether or not it is open here (for the AI tools). */
    function markdownOf(deckId, speaker) {
      if (editing) finishEdit();
      const p = o.paper();
      const d = p && store.read(win, p).find((x) => x.id === deckId);
      if (!d) return null;
      const sources = new Map(o.sources().map((x) => [x.id, x]));
      const find = (id) => sources.get(id);
      d.slides.forEach((s) => layout(s, find));
      return markdown(d, find, !!speaker, p.title);
    }
    function downloadDeck(deckId, speaker) {
      const text = markdownOf(deckId, speaker);
      if (text == null) return false;
      const d = store.read(win, o.paper()).find((x) => x.id === deckId);
      o.download(text, (line(d.title).replace(/[^-\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 80) || 'slides') + '.md');
      return true;
    }
    /** Open a deck here and print it (Print / save as PDF). */
    function printById(deckId) {
      if (!open(null, deckId, index)) return false;
      if (selected !== deckId) return false;
      printDeck();
      return true;
    }

    return {
      open, close, update, reload, isOpen: () => !panel.hidden, present: (i) => present(i ?? index),
      markdown: markdownOf, download: downloadDeck, print: printById,
    };
  }

  return { attach, layout, tidy, splitText, splitAt, snap, markdown, slideTitle, freeSpot };
});
