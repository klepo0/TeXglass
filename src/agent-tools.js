/*
 * What the AI assistant (src/assistant.js) can do in TeXglass: one list of
 * tools, each with a JSON schema the model reads and a run() that does it.
 * The same list can later be offered to other AI clients (an MCP server in
 * FlexTeX or VS Code, the browser's WebMCP), so they all behave alike.
 *
 *   const tools = TeXglassAgentTools.make(host);
 *   tools[0] = { name, description, input_schema, write, confirm(input) → text | null,
 *                run(input) → { result, done?, undo? } (or a promise of it) }
 *
 * result goes back to the model (JSON); done is the line the reader sees
 * ("Added a note at Theorem 2.1"), and undo() takes the change back. A tool
 * with confirm() asks the reader before it runs when it returns a question (it deletes or replaces something). A
 * tool with personal: { kind, what } reads the reader's own study data
 * (notes, pins, decks): the assistant asks the reader before the first such
 * answer is sent to the AI provider. undo() throws (with the reason) rather
 * than overwrite something that changed since the tool ran.
 *
 * host, from the viewer (app.js):
 *   root                      the rendered paper
 *   paper()                   { key, title } of the open paper, or null
 *   toc()                     [{ id, num, title, level }]
 *   textOf(el)                a block's text, its maths as $TeX$
 *   source()                  the LaTeX source shown, or '' (optional)
 *   jumpTo(el)                scroll there and light it up
 *   view()                    { el, section, selection } what is on screen
 *   margin()                  the margin (src/margin.js) or null
 *   insight()                 notation, map and pins (src/insight.js) or null
 *   slides                    { decks(), save(deck), remove(id), open(id, index, grow) (grow: ids of
 *                               boxes whose text changed, refitted once drawn; may return a promise),
 *                               sources(), markdown(id, speaker), print(id), download(id, speaker),
 *                               freeSpot(boxes, w, h), layout(deck) } or null (the last six optional)
 *   settings                  { list(), set(id, on) } the Settings switches
 *   theme                     { get(), set('light' | 'dark') }
 *   openArxiv(id)             open an arXiv paper: a promise of true/false
 *   openTex({ text, name } | { files: { path: base64 }, main, name })
 *                             open LaTeX the AI app sent (text, or a folder's files read
 *                             by `texglass mcp`): a promise of the title shown (optional)
 *   find                      src/find.js (rankTargets, collectTargets)
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TeXglassAgentTools = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MAX = 14000; // characters of paper text in one answer
  const BLOCKS = 'h1, h2, h3, h4, h5, h6, p, li, .theorem, .proof, .math-display, figure, blockquote, .abstract, table';
  const cut = (s, n = MAX) => (s.length > n ? s.slice(0, n) + `\n[… ${s.length - n} more characters left out]` : s);
  const one = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  /** A deck as stored, without its 'updated' stamp: to tell whether it changed since. */
  const snap = (d) => (d ? JSON.stringify(Object.assign({}, d, { updated: undefined })) : null);
  const changedSince = (what) => new Error(`${what} has changed since, so Undo left it as it is.`);
  const newId = () => (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : 'd' + Date.now().toString(36) + Math.random().toString(36).slice(2));

  const str = (description) => ({ type: 'string', description });
  const obj = (properties, required) => ({ type: 'object', properties, required: required || [], additionalProperties: false });
  const SLIDE = obj({
    title: str('The slide title.'),
    text: str('What the slide says: short lines or bullet points ("- "), maths in $…$ or $$…$$.'),
    notes: str('Speaker notes (optional).'),
  }, ['title', 'text']);

  function make(host) {
    const find = host.find;
    const rootEl = host.root;

    /** Blocks of the paper in reading order, outermost only. */
    function blocks() {
      return Array.from(rootEl.querySelectorAll(BLOCKS)).filter((el) => {
        const up = el.parentElement && el.parentElement.closest(BLOCKS);
        return !(up && rootEl.contains(up)) && !el.closest('.ref-popover, .tg-margin, .find-bar');
      });
    }
    const levelOf = (el) => (/^H([1-6])$/.exec(el.tagName) || [])[1] | 0;
    /** A heading's text, its number spaced from its title ("2 Bounds", not "2Bounds"). */
    function headText(h) {
      const num = h.querySelector('.secnum');
      // maths as TeX ("Bounds in $L^p$"), not KaTeX's copies of it
      const all = one(host.textOf ? host.textOf(h) : h.textContent);
      if (!num) return all;
      const n = one(num.textContent);
      return all.startsWith(n) ? one(n + ' ' + all.slice(n.length)) : all;
    }

    /** The element a name points at: "Theorem 2.1", "(3.4)", "§2", "Introduction", a \label key, or "here". */
    function resolve(name) {
      const n = one(name);
      if (!n) return null;
      if (/^(here|this|current)$/i.test(n)) return host.view().el || null;
      const key = (/^\\label\{([^}]+)\}$/.exec(n) || [])[1] || n;
      const byLabel = Array.from(rootEl.querySelectorAll('[data-label]')).find((el) => el.dataset.label === key);
      if (byLabel) return byLabel.closest('.math-display') || byLabel;
      if (!find) return null;
      const hit = find.rankTargets(find.collectTargets(rootEl), n, 1)[0];
      if (hit) return hit.el.closest('.math-display') || hit.el;
      const toc = host.toc().find((t) => one(t.title).toLowerCase() === n.toLowerCase());
      return toc ? rootEl.ownerDocument.getElementById(toc.id) : null;
    }
    function nameOf(el) {
      if (!el) return '';
      if (el.matches('.theorem, [data-number]')) {
        const head = el.querySelector('.thm-name');
        const note = el.querySelector('.thm-note');
        return one((head ? head.textContent : '') + (note ? ' ' + host.textOf(note) : ''));
      }
      if (/^H[1-6]$/.test(el.tagName)) return headText(el);
      const tag = el.querySelector('.tag');
      if (el.matches('.math-display') && tag) return 'Equation ' + one(tag.textContent);
      const h = sectionOf(el);
      return h ? 'a passage in ' + one(h.textContent) : 'a passage';
    }
    function sectionOf(el) {
      let h = null;
      for (const b of blocks()) {
        if (b === el || b.contains(el)) break;
        if (levelOf(b)) h = b;
      }
      return h;
    }
    function sectionText(h) {
      const all = blocks();
      const i = all.indexOf(h);
      if (i < 0) return host.textOf(h);
      const level = levelOf(h);
      const out = [];
      for (let j = i; j < all.length; j++) {
        if (j > i && levelOf(all[j]) && levelOf(all[j]) <= level) break;
        out.push(levelOf(all[j]) ? '\n## ' + headText(all[j]) + '\n' : blockText(all[j]));
      }
      return out.join('\n\n');
    }
    function need(el, name) {
      if (!el) throw new Error(`Could not find “${name}” in the paper. Try paper_overview or find_results for the exact names.`);
      return el;
    }
    const needPaper = () => { if (!host.paper()) throw new Error('No paper is open.'); };
    const notesOn = () => {
      const m = host.margin();
      if (!m || !m.writeNote) throw new Error('Notes are not available here.');
      return m;
    };
    const deckOf = (name) => {
      const decks = host.slides ? host.slides.decks() : [];
      const n = one(name).toLowerCase();
      return decks.find((d) => d.id === name) || decks.find((d) => one(d.title).toLowerCase() === n) || null;
    };
    const slidesOf = (list) => (Array.isArray(list) ? list : []).map((s) => ({
      title: one(s && s.title), text: String((s && s.text) || '').trim(), speaker: String((s && s.notes) || '').trim(), refs: [],
    })).filter((s) => s.title || s.text);

    const clone = (x) => JSON.parse(JSON.stringify(x));
    const needDeck = (name) => {
      needPaper();
      if (!host.slides) throw new Error('Slides are not available here.');
      const found = deckOf(name);
      if (!found) throw new Error(`There is no deck “${name}”. list_slide_decks gives the decks.`);
      // a copy (stored decks can be live objects), with its boxes as the slide builder draws them,
      // so box numbers match what the reader sees and nothing changes until it is saved
      const deck = clone(found);
      if (host.slides.layout) host.slides.layout(deck);
      return deck;
    };
    /** A slide number (1 is the first) as an index, or an error naming the slides there are. */
    const slideAt = (deck, n) => {
      if (!Number.isInteger(n) || n < 1 || n > deck.slides.length) throw new Error(`“${deck.title}” has slides 1–${deck.slides.length}; there is no slide ${n}.`);
      return n - 1;
    };
    /**
     * A slide's boxes, in the order they are numbered. Where the slide builder could not
     * lay a slide out (no layout in this host), its title and text count as two.
     */
    const boxesOf = (s) => (Array.isArray(s.boxes) ? s.boxes
      : [s.title ? { kind: 'title', text: s.title, virtual: true } : null, String(s.text || '').trim() ? { kind: 'text', text: s.text, virtual: true } : null].filter(Boolean));
    const boxAt = (s, n) => {
      const list = boxesOf(s);
      if (!Number.isInteger(n) || n < 1 || n > list.length) throw new Error(list.length ? `That slide has boxes 1–${list.length}; there is no box ${n}.` : 'That slide has no boxes.');
      return n - 1;
    };
    const sourceOf = (id) => (host.slides && host.slides.sources ? host.slides.sources().find((x) => x.id === id) : null);
    function boxView(b, i) {
      if (b.kind !== 'ref') return { box: i + 1, kind: b.kind, heading: b.head ? one(b.head) : undefined, text: String(b.text || '') };
      const x = sourceOf(b.ref);
      return {
        box: i + 1, kind: b.memo ? 'pin note' : x && x.kind === 'note' ? 'reading note' : 'pin', linked: true,
        source: x ? one(x.title) : 'no longer available', text: x ? String((b.memo ? x.memo : x.text) || '') : '',
      };
    }
    /** Pins and notes kept in a slide's speaker notes, as the slide builder lists them under the notes. */
    function speakerLinks(s) {
      const list = (s.refs || []).filter((r) => r.place === 'speaker').map((r) => {
        const x = sourceOf(r.id);
        return { kind: r.memo ? 'pin note' : x && x.kind === 'note' ? 'reading note' : 'pin', source: x ? one(x.title) : 'no longer available', text: x ? String((r.memo ? x.memo : x.text) || '') : '' };
      });
      return list.length ? list : undefined;
    }
    /** Save a changed deck, show it at slide `at`, and give the answer with an Undo that puts `before` back. */
    function saveDeck(deck, before, at, done, result, grow) {
      host.slides.save(deck);
      const opened = host.slides.open(deck.id, at, grow);
      // the snapshot for Undo is taken once the builder has refitted the rewritten boxes
      if (opened && typeof opened.then === 'function') return opened.then(() => answer(deck, before, at, done, result));
      return answer(deck, before, at, done, result);
    }
    function answer(deck, before, at, done, result) {
      const after = snap(deckOf(deck.id));
      return { result, done, undo: () => {
        const now = deckOf(deck.id);
        if (!now) throw new Error('The deck has been deleted since.');
        if (snap(now) !== after) throw changedSince('The deck');
        host.slides.save(before);
        host.slides.open(before.id, Math.min(at, before.slides.length - 1));
      } };
    }

    /** A table as rows of cells ("| a | b |"), so cell and row boundaries survive. */
    function tableText(t) {
      return Array.from(t.rows || t.querySelectorAll('tr'), (r) => '| ' + Array.from(r.cells || r.querySelectorAll('td, th'), (c) => one(host.textOf(c)).replace(/\|/g, '\\|')).join(' | ') + ' |').join('\n');
    }
    /** A block's text; its tables keep their rows and cells, in place among the rest. */
    function blockText(b) {
      if (b.matches('table')) return tableText(b);
      const tables = Array.from(b.querySelectorAll('table')).filter((t) => !t.parentElement.closest('table'));
      if (!tables.length) return host.textOf(b).trim();
      // read a copy with each table swapped for a marker, then put the tables' rows there
      const copy = b.cloneNode(true);
      const inCopy = Array.from(copy.querySelectorAll('table')).filter((t) => !t.parentElement.closest('table'));
      inCopy.forEach((t, i) => t.replaceWith(b.ownerDocument.createTextNode(` \uE000${i}\uE000 `)));
      return host.textOf(copy).replace(/ ?\uE000(\d+)\uE000 ?/g, (m, i) => '\n\n' + tableText(tables[+i]) + '\n\n').replace(/[ \t]*\n[ \t]*/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    }

    /** One page of a long text, from character `from`: ends at a paragraph break where it can. */
    function pageOf(text, from) {
      const start = Math.min(Math.max(0, Math.floor(from || 0)), text.length);
      let end = Math.min(text.length, start + MAX);
      if (end < text.length) {
        const br = text.lastIndexOf('\n\n', end);
        if (br > start + MAX / 2) end = br;
      }
      return { text: text.slice(start, end), from: start, to: end, total: text.length, next: end < text.length ? end : undefined };
    }
    /** A list cut to `limit` items from `from`, with where the next page starts. */
    function listPage(list, from, limit, max) {
      const start = Math.max(0, Math.floor(from || 0));
      const n = Math.min(Math.max(1, Math.floor(limit || max)), max);
      return { total: list.length, from: start, items: list.slice(start, start + n), next: start + n < list.length ? start + n : undefined };
    }
    /** The whole paper in reading order as text: title, authors, abstract, sections, footnotes, references. */
    function paperText() {
      const out = [];
      const SEL = BLOCKS + ', .authors, pre';
      const all = Array.from(rootEl.querySelectorAll(SEL)).filter((el) => {
        const up = el.parentElement && el.parentElement.closest(SEL);
        return !(up && rootEl.contains(up)) && !el.closest('.ref-popover, .tg-margin, .find-bar');
      });
      for (const b of all) {
        const level = levelOf(b);
        if (level) out.push('#'.repeat(level) + ' ' + headText(b));
        else if (b.matches('.theorem')) out.push(`**${nameOf(b)}.** ` + host.textOf(b).trim());
        else if (b.matches('.proof')) out.push('*Proof.* ' + host.textOf(b).trim());
        // code listings (verbatim, lstlisting, minted) keep their lines
        else if (b.matches('pre')) out.push('```\n' + b.textContent.replace(/\s+$/, '') + '\n```');
        else {
          const t = blockText(b);
          if (t) out.push(t);
        }
      }
      return out.join('\n\n');
    }
    /** The heading of the section an element is in ('' before the first one). */
    function headingsOf() {
      const heads = Array.from(rootEl.querySelectorAll('h1, h2, h3, h4, h5, h6')).filter((h) => !h.closest('.ref-popover, .tg-margin, .find-bar, .title-block'));
      return (el) => {
        let h = null;
        for (const x of heads) {
          if (x === el || x.contains(el)) return headText(x);
          if (x.compareDocumentPosition(el) & 4) h = x; else break;
        }
        return h ? headText(h) : '';
      };
    }
    /**
     * An item's own \\label key: a result carries it; an equation or a figure is named by the
     * references that point at it (never a reference inside it to something else).
     */
    function labelOf(el, num) {
      if (el.dataset && el.dataset.label && !el.matches('a')) return el.dataset.label;
      if (el.matches('.theorem, [data-number]')) return undefined;
      const ids = new Set([el.id].concat(Array.from(el.querySelectorAll('[id]'), (x) => x.id)).filter(Boolean));
      if (!ids.size) return undefined;
      // the rows of an align share the display's id: a reference names its row by data-num
      const bare = (x) => String(x || '').replace(/[\s()]/g, '');
      const want = bare(num);
      for (const a of rootEl.querySelectorAll('a.ref[data-label][href^="#"]')) {
        if (!ids.has(decodeURIComponent(a.getAttribute('href').slice(1)))) continue;
        if (want && a.dataset.num != null && bare(a.dataset.num) !== want) continue;
        return a.dataset.label;
      }
      return undefined;
    }
    /** A pinned thing or an item of a pin set, as the tools give it. */
    function pinItem(ins, x) {
      const m = host.margin();
      const out = { key: x.key, kind: x.kind, name: x.name || '' };
      if (x.kind === 'text') {
        const t = m && m.pinnedTexts ? m.pinnedTexts().find((p) => p.id === x.id) : null;
        const quote = (t && t.quote) || (m && m.textOf ? (m.textOf(x.id) || {}).quote : '') || '';
        const el = m && m.textElOf ? m.textElOf(x.id) : null;
        out.name = el && rootEl.contains(el) ? nameOf(el) : 'a passage';
        out.passage = cut(one(quote), 600);
      } else if (x.kind === 'notation') {
        out.tex = x.tex || undefined;
      } else if (x.el && rootEl.contains(x.el)) {
        out.label = labelOf(x.el);
        out.text = cut(host.textOf(x.el.matches('.theorem') ? x.el.querySelector('.thm-body') || x.el : x.el).trim(), 600);
      }
      const note = ins.pinNote ? ins.pinNote(x.key) : '';
      if (note) out.note = note;
      return out;
    }


    // --- pins ------------------------------------------------------------------------
    const insightOn = () => {
      const ins = host.insight();
      if (!ins || !ins.keyOfEl) throw new Error('Pins are not available here.');
      return ins;
    };
    const texOf = (el) => Array.from(el.querySelectorAll('annotation[encoding="application/x-tex"]')).map((a) => a.textContent).join(' ');
    const squash = (t) => String(t || '').replace(/\s+/g, '');
    /** A display (numbered or not) whose TeX holds this formula. */
    function displayWith(formula) {
      const want = squash(formula).replace(/^\$+|\$+$/g, '');
      if (!want) return null;
      return Array.from(rootEl.querySelectorAll('.math-display')).find((el) => !el.closest('.ref-popover, .tg-margin, .find-bar') && squash(texOf(el)).includes(want)) || null;
    }
    /** What a pin of `el` pins: a figure or table by its float, a display by its block. */
    function pinnable(el) {
      if (!el) return el;
      // an equation stays itself, even inside a figure or table
      return el.closest('.math-display') || el.closest('figure.float') || el;
    }
    /** The pin key an item names: a key from list_pins, "proof of Lemma 2.1", "Figure 2", "(3.4)", a \label key… */
    function keyFor(ins, item) {
      const s = one(item);
      if (!s) throw new Error('An item is empty.');
      const known = new Set(ins.pinnedList().map((x) => x.key));
      const m = host.margin();
      if (m && m.pinnedTexts) for (const t of m.pinnedTexts()) known.add('text:' + t.id);
      if (ins.pinSets && ins.setItems) for (const set of ins.pinSets()) for (const x of ins.setItems(set.name)) known.add(x.key);
      if (known.has(s)) return s;
      if (/^text:/.test(s) && m && m.textOf && m.textOf(s.slice(5))) return s;
      const proof = /^(?:the\s+)?proof\s+of\s+(.+)$/i.exec(s);
      if (proof) {
        const k = ins.keyOfEl(pinnable(need(resolve(proof[1]), proof[1])));
        if (!k || !ins.elOfKey('proof:' + k)) throw new Error(`${proof[1]} has no proof to pin.`);
        return 'proof:' + k;
      }
      if (ins.elOfKey && ins.elOfKey(s) && !rootEl.querySelector(`[data-label="${s.replace(/["\\]/g, '\\$&')}"]`)) return s;
      const el = pinnable(need(resolve(s), s));
      const k = ins.keyOfEl(el);
      if (!k) throw new Error(`${nameOf(el)} cannot be pinned this way: for a passage, use pin_text first and give its key ("text:…").`);
      return k;
    }
    /** A saved pin set by name (any case), or null. */
    function setNamed(ins, name) {
      const n = one(name).slice(0, 80); // as insight.js keeps a set's name
      const sets = ins.pinSets ? ins.pinSets() : [];
      const hit = sets.find((x) => x.name === n) || sets.find((x) => x.name.toLowerCase() === n.toLowerCase());
      return hit ? hit.name : null;
    }
    function needSet(ins, name) {
      const hit = setNamed(ins, name);
      // the reader's set names are theirs: list_pins gives them once they agree to share
      if (!hit) throw new Error(`There is no pin set “${one(name)}”. list_pins gives the names.`);
      return hit;
    }
    /** Whether a set and its draft are as they were (setData's other fields say where the reader is, not what the set holds). */
    const setText = (d) => JSON.stringify(d ? [d.saved, d.draft] : null, (k, v) => (k === 't' ? undefined : v));
    const sameSet = (a, b) => setText(a) === setText(b);
    /** Every pinned key now: map pins, Notation rows and passages ("text:<id>"). */
    function workingKeys(ins) {
      const m = host.margin();
      return ins.pinnedList().map((x) => x.key).concat(m && m.pinnedTexts ? m.pinnedTexts().map((x) => 'text:' + x.id) : []);
    }
    /** The pins and their reading order now, to take back what adding to the open set pinned. */
    const workingState = (ins) => ({ active: ins.activeSet ? ins.activeSet() : null, keys: new Set(workingKeys(ins)), order: ins.hasPinOrder && ins.hasPinOrder() ? ins.inReadingOrder(workingKeys(ins)) : null });
    /**
     * An undo that puts a set back as it was, unless it changed again since. Adding to the
     * set open now also pins what was added (src/insight.js addToSet): `working` (workingState
     * from before the change) unpins those again and puts the reading order back.
     */
    function setUndo(ins, name, before, working) {
      const after = ins.setData(name);
      const added = working ? workingKeys(ins).filter((k) => !working.keys.has(k)) : [];
      const orderAfter = working && added.length ? ins.inReadingOrder(workingKeys(ins)) : null;
      return () => {
        if (!sameSet(ins.setData(name), after)) throw changedSince(`The pin set “${name}”`);
        ins.restoreSet(name, before);
        // only while that set is still the one open: another set's pins are left alone
        if (!added.length || working.active !== name || ins.activeSet() !== name) return;
        const m = host.margin();
        const now = new Set(workingKeys(ins));
        const map = added.filter((k) => now.has(k) && !k.startsWith('text:'));
        if (map.length) ins.unpinKeys(map);
        for (const k of added) if (k.startsWith('text:') && now.has(k) && m) m.unpinText(k.slice(5));
        // the order goes back only if the reader has not rearranged the pins since
        if (orderAfter && JSON.stringify(ins.inReadingOrder(workingKeys(ins))) === JSON.stringify(orderAfter.filter((k) => !added.includes(k)))) {
          if (working.order) ins.setPinOrder(working.order.filter((k) => !added.includes(k)));
          else ins.clearPinOrder(); // there was no order of the reader's own: the paper's again
        }
      };
    }
    /** After a pin: its note and the set it joins (optional), with the undo of each. */
    function pinExtras(ins, key, input, undos) {
      const extra = {};
      if (typeof input.note === 'string' && input.note.trim()) {
        const was = ins.pinNote(key);
        ins.setPinNote(key, input.note);
        const now = ins.pinNote(key);
        undos.push(() => { if (ins.pinNote(key) === now) ins.setPinNote(key, was); });
        extra.note = now;
      }
      if (input.set && one(input.set)) {
        let name = setNamed(ins, input.set);
        const before = name ? ins.setData(name) : null;
        const working = workingState(ins);
        if (!name) {
          name = one(input.set).slice(0, 80);
          if (!ins.newSet(name)) throw new Error(`Could not make the pin set “${name}”.`);
        }
        ins.addToSet(name, [key]);
        undos.push(setUndo(ins, name, before, working));
        extra.set = name;
      }
      return extra;
    }
    const undoAll = (undos) => (undos.length ? () => { for (const u of undos.slice().reverse()) u(); } : null);

    const tools = [
      // --- reading -------------------------------------------------------------------
      {
        name: 'paper_overview',
        description: 'The open paper: its title and its sections (numbers and titles), and how many results it has. Start here.',
        input_schema: obj({}),
        run() {
          needPaper();
          const results = find ? find.collectTargets(rootEl).filter((t) => t.type === 'theorem') : [];
          return { result: {
            title: host.paper().title,
            sections: host.toc().map((t) => ({ number: one(t.num), title: one(t.title), level: t.level })),
            results: results.length,
            firstResults: results.slice(0, 40).map((t) => one(`${t.label} ${t.num}${t.title ? ' (' + t.title + ')' : ''}`)),
          } };
        },
      },
      {
        name: 'read_section',
        description: 'The text of one section (with its subsections), maths as TeX. Name it by number ("2.1", "§3") or title.',
        input_schema: obj({ section: str('Section number or title.') }, ['section']),
        run(input, ctx) {
          needPaper();
          const n = one(input.section).replace(/^§\s*/, '');
          const t = host.toc().find((x) => one(x.num) === n || one(x.title).toLowerCase() === n.toLowerCase());
          const h = need(t ? rootEl.ownerDocument.getElementById(t.id) : resolve('§' + n) || resolve(n), input.section);
          return { result: { section: headText(h), text: cut(sectionText(h)), source: ctx?.source(h, nameOf(h)) } };
        },
      },
      {
        name: 'find_results',
        description: 'Find theorems, lemmas, definitions, equations or sections by name or number ("Lemma 3", "main theorem", "(2.4)").',
        input_schema: obj({ query: str('What to look for.'), limit: { type: 'integer', description: 'At most this many (default 8).' } }, ['query']),
        run(input, ctx) {
          needPaper();
          if (!find) throw new Error('Search is not available here.');
          const hits = find.rankTargets(find.collectTargets(rootEl), one(input.query), Math.min(input.limit || 8, 30));
          return { result: hits.map((t) => ({
            name: one(`${t.label} ${t.num}`), title: t.title || undefined,
            source: ctx?.source(t.el.id ? t.el : t.el.closest('.math-display') || t.el, one(`${t.label} ${t.num}`)),
            label: t.type === 'equation' ? labelOf(t.block || t.el, t.num) : labelOf(t.el),
            start: cut(host.textOf(t.el.matches('.theorem') ? t.el.querySelector('.thm-body') || t.el : t.el).trim(), 400),
          })) };
        },
      },
      {
        name: 'read_result',
        description: 'A result’s full statement and proof (maths as TeX), and what it uses and what uses it.',
        input_schema: obj({ result: str('"Theorem 2.1", a \\label key, or "here" for the one on screen.') }, ['result']),
        run(input, ctx) {
          needPaper();
          const el = need(resolve(input.result), input.result);
          const out = { name: nameOf(el), statement: cut(host.textOf(el).trim(), 6000), source: ctx?.source(el, nameOf(el)) };
          // its proof: the next proof before another result or heading (a few paragraphs may come between)
          const all = blocks();
          const i = all.findIndex((b) => b === el || b.contains(el));
          for (let j = i + 1; i >= 0 && j < all.length && j <= i + 4; j++) {
            if (all[j].matches('.proof')) {
              out.proof = cut(host.textOf(all[j]).trim(), 8000);
              out.proofSource = ctx?.source(all[j], 'Proof of ' + nameOf(el), all[j].id ? all[j] : el);
              break;
            }
            if (all[j].matches('.theorem') || levelOf(all[j])) break;
          }
          const ins = host.insight();
          const rel = ins && ins.related ? ins.related(el, { direct: true }) : null;
          if (rel) {
            out.uses = rel.usesEls.slice(0, 20).map(nameOf);
            out.usedBy = rel.usedByEls.slice(0, 20).map(nameOf);
          }
          return { result: out };
        },
      },
      {
        name: 'search_text',
        description: 'Find passages that contain some words (not case-sensitive). Gives each match with its section.',
        input_schema: obj({ query: str('Words to look for.'), limit: { type: 'integer', description: 'At most this many (default 10).' } }, ['query']),
        run(input, ctx) {
          needPaper();
          const q = one(input.query).toLowerCase();
          if (!q) throw new Error('Say what to look for.');
          const out = [];
          let section = '';
          for (const b of blocks()) {
            if (levelOf(b)) { section = headText(b); continue; }
            const text = one(host.textOf(b));
            const i = text.toLowerCase().indexOf(q);
            if (i < 0) continue;
            out.push({ in: section, where: nameOf(b), source: ctx?.source(b, nameOf(b)), text: (i > 160 ? '…' : '') + text.slice(Math.max(0, i - 160), i + q.length + 240) });
            if (out.length >= Math.min(input.limit || 10, 40)) break;
          }
          return { result: out };
        },
      },
      {
        name: 'current_view',
        description: 'What the reader is looking at: the section, the passage at the top of the screen, and any text they selected.',
        input_schema: obj({}),
        run(_input, ctx) {
          needPaper();
          const v = host.view();
          return { result: { source: ctx?.source(v.el, nameOf(v.el)), section: v.section || '', passage: v.el ? cut(host.textOf(v.el).trim(), 3000) : '', on: v.el ? nameOf(v.el) : '', selected: v.selection || '' } };
        },
      },
      {
        name: 'read_paper',
        description: 'The whole paper in reading order, maths as TeX: title, authors, abstract, every section, theorem and proof, figure captions, tables, code listings, footnotes and references. Long papers come in pages: call again with from set to the "next" of the last answer until there is no "next".',
        input_schema: obj({ from: { type: 'integer', description: 'Character to start at (default 0; the "next" of the last page).' } }),
        run(input) {
          needPaper();
          return { result: Object.assign({ title: host.paper().title }, pageOf(paperText(), input && input.from)) };
        },
      },
      {
        name: 'read_source',
        description: 'The paper’s LaTeX source as TeXglass has it (preamble, macros and body). Long sources come in pages: call again with from set to "next".',
        input_schema: obj({ from: { type: 'integer', description: 'Character to start at (default 0; the "next" of the last page).' } }),
        run(input) {
          needPaper();
          const src = host.source ? String(host.source() || '') : '';
          if (!src) throw new Error('The LaTeX source is not available here.');
          return { result: pageOf(src, input && input.from) };
        },
      },
      {
        name: 'list_results',
        description: 'Every numbered result (theorems, lemmas, definitions, remarks…), equation, or figure and table of the paper, in order, with its section, \\label key and the start of its text. Use from to page through long lists.',
        input_schema: obj({
          kind: { type: 'string', enum: ['results', 'equations', 'figures', 'all'], description: 'What to list (default results).' },
          from: { type: 'integer', description: 'Item to start at (default 0; the "next" of the last answer).' },
          limit: { type: 'integer', description: 'At most this many (default and most 100).' },
        }),
        run(input) {
          needPaper();
          if (!find) throw new Error('Listing is not available here.');
          const kind = (input && input.kind) || 'results';
          const types = kind === 'all' ? ['theorem', 'equation', 'figure'] : [{ results: 'theorem', equations: 'equation', figures: 'figure' }[kind] || 'theorem'];
          const section = headingsOf();
          const list = find.collectTargets(rootEl).filter((t) => types.includes(t.type)).map((t) => {
            const el = t.type === 'equation' ? t.block || t.el : t.el;
            const out = { kind: t.type === 'theorem' ? 'result' : t.type, name: one(`${t.label} ${t.num}`), title: t.title || undefined, section: section(el) || undefined, label: labelOf(el, t.type === 'equation' ? t.num : '') };
            const text = t.type === 'theorem' ? host.textOf(el.querySelector('.thm-body') || el) : host.textOf(el);
            out.text = cut(one(text), t.type === 'theorem' ? 300 : 500);
            return out;
          });
          return { result: listPage(list, input && input.from, input && input.limit, 100) };
        },
      },
      {
        name: 'list_references',
        description: 'The paper’s bibliography: each entry’s label and text, and which results cite it.',
        input_schema: obj({
          from: { type: 'integer', description: 'Entry to start at (default 0).' },
          limit: { type: 'integer', description: 'At most this many (default and most 150).' },
        }),
        run(input) {
          needPaper();
          const citedBy = new Map();
          const ins = host.insight();
          try {
            const g = ins && ins.graph ? ins.graph() : null;
            for (const n of (g && g.nodes) || []) {
              for (const c of (n.cites ? n.cites.keys() : [])) {
                if (!c.el) continue;
                if (!citedBy.has(c.el)) citedBy.set(c.el, []);
                citedBy.get(c.el).push(n.name);
              }
            }
          } catch (e) { /* no map: the entries alone */ }
          const list = Array.from(rootEl.querySelectorAll('.bibliography li')).map((li) => {
            const label = li.querySelector('.bib-label');
            const body = li.querySelector('.bib-body') || li;
            const by = citedBy.get(li);
            return { key: li.id || undefined, label: label ? one(label.textContent) : undefined, text: cut(one(host.textOf(body)), 800), citedBy: by && by.length ? by.slice(0, 20) : undefined };
          });
          return { result: listPage(list, input && input.from, input && input.limit, 150) };
        },
      },
      {
        name: 'list_notation',
        description: 'The paper’s notation, as in TeXglass’s Notation tab: each symbol or macro (TeX), what it stands for, the sentence that introduces it, its kind and section.',
        input_schema: obj({
          from: { type: 'integer', description: 'Row to start at (default 0).' },
          limit: { type: 'integer', description: 'At most this many (default and most 150).' },
        }),
        run(input) {
          needPaper();
          const ins = host.insight();
          if (!ins || !ins.notationList) throw new Error('The notation index is not available here.');
          const list = ins.notationList().map((r) => ({
            tex: r.tex, macro: r.macro, means: r.body ? cut(r.body, 300) : undefined, kind: r.kind,
            section: r.section || undefined, said: r.meaning ? cut(r.meaning, 400) : undefined,
          }));
          return { result: listPage(list, input && input.from, input && input.limit, 150) };
        },
      },
      {
        name: 'dependency_map',
        description: 'How the paper’s results depend on each other (TeXglass’s Map): each result with the results and the equations it uses and the works it cites.',
        input_schema: obj({
          from: { type: 'integer', description: 'Result to start at (default 0).' },
          limit: { type: 'integer', description: 'At most this many (default and most 150).' },
        }),
        run(input) {
          needPaper();
          const ins = host.insight();
          const g = ins && ins.graph ? ins.graph() : null;
          if (!g) throw new Error('The map is not available here.');
          /**
           * The standalone equations a result refers to, each by the number its reference names
           * (a row of an align, not the whole display: "Equation (2)", not "Equation (1)(2)").
           */
          const eqNamesOf = (n) => {
            const out = [];
            const named = new Set();
            const add = (x) => { if (x && !out.includes(x)) out.push(x); };
            const eqs = Array.from(n.eqs || []).filter((md) => rootEl.contains(md) && !md.closest('.theorem'));
            if (!eqs.length) return out;
            for (const part of [n.el].concat(n.proofs || [])) {
              if (!part) continue;
              for (const a of part.querySelectorAll('a.ref[href^="#"]')) {
                const target = rootEl.ownerDocument.getElementById(decodeURIComponent(a.getAttribute('href').slice(1)));
                const md = target && target.closest('.math-display');
                if (!md || !eqs.includes(md)) continue;
                const num = String(a.dataset.num || '').replace(/[\s()\u200b]/g, '');
                add(num ? `Equation (${num})` : nameOf(md));
                named.add(md);
              }
            }
            for (const md of eqs) if (!named.has(md)) add(nameOf(md)); // reached some other way
            return out;
          };
          const list = g.nodes.slice().sort((a, b) => a.order - b.order).map((n) => {
            const uses = Array.from(n.uses || []).map((u) => u.name).concat(eqNamesOf(n));
            const cites = Array.from(n.cites ? n.cites.keys() : []).map((c) => one(c.label + (c.who ? ' ' + c.who : '')));
            return { name: n.name, note: n.note || undefined, kind: n.kind, uses, cites: cites.length ? cites : undefined };
          });
          return { result: listPage(list, input && input.from, input && input.limit, 150) };
        },
      },
      {
        name: 'list_notes',
        description: 'The reader’s highlights and margin notes in this paper, with their ids. The reader is asked before they are shared with you; only call it when the task needs their notes.',
        input_schema: obj({}),
        personal: { kind: 'notes', what: 'your highlights and margin notes in this paper' },
        run() {
          needPaper();
          const m = host.margin();
          const list = m ? m.notes() : [];
          return { result: list.filter((a) => typeof a.note === 'string' || a.color).map((a) => ({
            id: a.id, note: a.note || '', highlight: a.color || undefined, on: a.anchor && a.anchor.quote ? cut(one(a.anchor.quote), 200) : '',
          })) };
        },
      },
      {
        name: 'list_pins',
        description: 'What the reader has pinned (results, equations, proofs, figures, notation and passages, with their text and the reader’s note on each) and every saved pin set with what is in it, in the set’s reading order. The reader is asked before they are shared with you.',
        input_schema: obj({ set: str('Only this pin set (its name); leave out for all pins and sets.') }),
        personal: { kind: 'pins', what: 'your pins and pin sets in this paper' },
        run(input) {
          needPaper();
          const ins = host.insight();
          if (!ins || !ins.pinnedList) return { result: { pins: [], sets: [] } };
          const m = host.margin();
          const sets = (ins.pinSets ? ins.pinSets() : []).map((s) => ({
            name: s.name, size: s.size, open: s.active || undefined,
            items: ins.setItems ? ins.setItems(s.name).map((x) => pinItem(ins, x)) : [],
          }));
          const want = input && one(input.set);
          if (want) {
            const set = sets.find((s) => s.name === want) || sets.find((s) => s.name.toLowerCase() === want.toLowerCase());
            if (!set) throw new Error(`There is no pin set “${want}”. Sets: ${sets.map((s) => s.name).join(', ') || 'none'}.`);
            return { result: { sets: [set] } };
          }
          const texts = m && m.pinnedTexts ? m.pinnedTexts().map((t) => ({ key: 'text:' + t.id, kind: 'text', id: t.id })) : [];
          const pins = ins.pinnedList().concat(texts).map((x) => pinItem(ins, x));
          return { result: { pins, sets } };
        },
      },
      {
        name: 'list_slide_decks',
        description: 'The reader’s slide decks for this paper, with the title of each slide. The reader is asked before they are shared with you.',
        input_schema: obj({}),
        personal: { kind: 'decks', what: 'your slide decks for this paper' },
        run() {
          needPaper();
          const decks = host.slides ? host.slides.decks() : [];
          return { result: decks.map((d) => ({ id: d.id, title: d.title, slides: d.slides.map((s, i) => one(s.title) || (s.boxes || []).map((b) => one(b.text)).find(Boolean) || `Slide ${i + 1}`) })) };
        },
      },
      {
        name: 'read_slide_deck',
        description: 'Everything on the slides of one of the reader’s decks (by id or title from list_slide_decks): each slide’s numbered boxes (title, text, or a linked pin or note) and speaker notes. Use the slide and box numbers with edit_slide, remove_slide_box, remove_slides and reorder_slides. With markdown: true, also the deck as Markdown (as Download Markdown in the slide builder gives it). The reader is asked before it is shared with you.',
        input_schema: obj({
          deck: str('The deck’s id or title.'),
          markdown: { type: 'boolean', description: 'Optional: also give the whole deck as Markdown.' },
          speaker_notes: { type: 'boolean', description: 'Optional, with markdown: put the speaker notes in the Markdown too.' },
        }, ['deck']),
        personal: { kind: 'decks', what: 'your slide decks for this paper' },
        run(input) {
          const deck = needDeck(input.deck);
          const out = {
            id: deck.id, title: deck.title,
            slides: deck.slides.map((s, i) => ({ slide: i + 1, boxes: boxesOf(s).map(boxView), notes: String(s.speaker || '') || undefined, linked_notes: speakerLinks(s) })),
          };
          if (input.markdown) {
            if (!host.slides.markdown) throw new Error('Markdown export is not available here.');
            out.markdown = cut(host.slides.markdown(deck.id, !!input.speaker_notes) || '', MAX * 2);
          }
          return { result: out };
        },
      },
      {
        name: 'list_settings',
        description: 'TeXglass settings the assistant can switch, with whether each is on, and the theme.',
        input_schema: obj({}),
        run() {
          return { result: { settings: host.settings.list(), theme: host.theme.get() } };
        },
      },

      // --- doing ---------------------------------------------------------------------
      {
        name: 'go_to',
        description: 'Scroll the paper to a result, equation or section and light it up.',
        input_schema: obj({ target: str('"Lemma 2.3", "(4.1)", "§3", a section title or a \\label key.') }, ['target']),
        write: true,
        run(input) {
          needPaper();
          const el = need(resolve(input.target), input.target);
          host.jumpTo(el);
          return { result: { ok: true, at: nameOf(el) }, done: `Went to ${nameOf(el)}` };
        },
      },

      // --- doing: notes ------------------------------------------------------

      {
        name: 'add_note',
        description: 'Write a margin note. Put it on an exact passage (quote, copied word for word from the paper text) or beside a result or section (target), or on what is on screen. Maths in $…$.',
        input_schema: obj({
          text: str('The note.'),
          target: str('Where: a result, equation or section name, or "here".'),
          quote: str('Optional: exact words from the paper to attach the note to.'),
          color: { type: 'string', enum: ['yellow', 'green', 'blue', 'pink', 'purple'], description: 'Optional highlight colour.' },
        }, ['text']),
        write: true,
        run(input) {
          needPaper();
          const m = notesOn();
          const el = input.target ? need(resolve(input.target), input.target) : host.view().el;
          const id = m.writeNote({ el, quote: input.quote, text: input.text, color: input.color });
          if (!id) throw new Error('Could not place the note there (is a note open for editing, or are notes switched off in Settings?).');
          if (el) host.jumpTo(el);
          const written = m.notes().find((a) => a.id === id);
          return { result: { ok: true, id }, done: `Added a note at ${nameOf(el) || 'the passage'}`, undo: () => {
            const now = m.notes().find((a) => a.id === id);
            if (!now) return;
            if (now.note !== written.note || now.color !== written.color) throw changedSince('The note');
            m.removeNote(id);
          } };
        },
      },
      {
        name: 'edit_note',
        description: 'Change the text of one of the reader’s notes (ids from list_notes).',
        input_schema: obj({ id: str('The note’s id.'), text: str('The new text.') }, ['id', 'text']),
        write: true,
        run(input) {
          needPaper();
          const m = notesOn();
          const before = m.notes().find((a) => a.id === input.id);
          if (!before) throw new Error('There is no note with that id.');
          if (!m.setNoteText(input.id, input.text)) throw new Error('That note is open for editing; ask the reader to close it first.');
          const written = String(input.text || '');
          return { result: { ok: true }, done: 'Changed a note', undo: () => {
            // only the text this change wrote is put back, and only if it is still there
            const now = m.notes().find((a) => a.id === input.id);
            if (!now) throw new Error('The note has been deleted since.');
            if (now.note !== written) throw changedSince('The note');
            if (!m.setNoteText(input.id, before.note || '')) throw new Error('The note is open for editing; close it and try again.');
          } };
        },
      },
      {
        name: 'delete_note',
        description: 'Delete one of the reader’s notes or highlights (ids from list_notes). The reader is asked first.',
        input_schema: obj({ id: str('The note’s id.') }, ['id']),
        write: true,
        confirm(input) {
          const m = host.margin();
          const a = m && m.notes().find((x) => x.id === input.id);
          return a ? `Delete the note “${cut(one(a.note || (a.anchor && a.anchor.quote)), 80)}”?` : 'Delete a note?';
        },
        run(input) {
          needPaper();
          const m = notesOn();
          const before = m.notes().find((a) => a.id === input.id);
          if (!before) throw new Error('There is no note with that id.');
          m.removeNote(input.id);
          return { result: { ok: true }, done: 'Deleted a note', undo: () => {
            if (m.notes().some((a) => a.id === input.id)) return; // back already
            m.restoreNote(before);
          } };
        },
      },

      // --- doing: pins and pin sets ------------------------------------------

      {
        name: 'pin',
        description: 'Pin or unpin a result, an equation (numbered, or an unnumbered display found by its formula), a figure or table, or a proof (pins collect what the reader wants to keep at hand; pin sets and slides are made from them). For a paragraph or some words, use pin_text. Optionally give the pin a note and add it to a pin set.',
        input_schema: obj({
          target: str('"Theorem 2.1", "(3.2)", "Figure 2", "Table 1", "here", a \\label key, or a key from list_pins (e.g. "text:…" to unpin a passage).'),
          formula: str('Instead of target, for an unnumbered display: some of its TeX, e.g. "\\int_0^1 f".'),
          proof: { type: 'boolean', description: 'Pin the proof of the result named by target, not the result.' },
          on: { type: 'boolean', description: 'true pins, false unpins.' },
          note: str('Optional: a one-line note on the pin (up to 200 characters), shown in the Pins tab.'),
          set: str('Optional: also add it to this pin set (made if there is none by that name).'),
        }, ['on']),
        write: true,
        run(input) {
          needPaper();
          const ins = insightOn();
          const on = !!input.on;
          const t = one(input.target);
          // a passage pinned before, by its key
          if (/^text:/.test(t)) {
            const m = notesOn();
            const id = t.slice(5);
            const p = m.textOf && m.textOf(id);
            if (!p) throw new Error('There is no pinned passage with that key.');
            const was = m.pinnedTexts().some((x) => x.id === id);
            if (on) { if (!m.repinText(id)) throw new Error('That passage is gone.'); } else m.unpinText(id);
            const what = `“${cut(one(p.quote), 60)}”`;
            const undos = was === on ? [] : [() => {
              if (on) m.unpinText(id); else if (!m.repinText(id)) throw new Error('The passage is gone.');
            }];
            const extra = on ? pinExtras(ins, t, input, undos) : {};
            const more = extra.set ? ` (in “${extra.set}”)` : '';
            return { result: Object.assign({ ok: true, key: t, pinned: on }, extra), done: `${on ? 'Pinned' : 'Unpinned'} the passage ${what}${more}`, undo: undoAll(undos) };
          }
          let el, key;
          if (!t && input.formula) {
            el = displayWith(input.formula);
            if (!el) throw new Error('No displayed formula has that TeX. Try a shorter piece of it, or list_results with kind "equations".');
            key = ins.keyOfEl(el);
          } else {
            if (!t) throw new Error('Give a target, or a formula for an unnumbered display.');
            key = keyFor(ins, t);
            el = ins.elOfKey(key);
          }
          if (key && input.proof && !key.startsWith('proof:')) {
            if (!ins.elOfKey('proof:' + key)) throw new Error(`${el ? nameOf(el) : t} has no proof to pin.`);
            key = 'proof:' + key;
            el = ins.elOfKey(key);
          }
          if (!key) throw new Error(`${nameOf(el)} cannot be pinned with pin (results, equations, figures, tables and proofs can); use pin_text for a paragraph or some words.`);
          if (!el) {
            // a Notation row, by its key from list_pins
            throw new Error('Notation rows are pinned and unpinned by the reader in the Notation tab.');
          }
          const name = key.startsWith('proof:') ? `the proof of ${nameOf(ins.elOfKey(key.slice(6)))}` : el.matches('figure') ? one((el.querySelector('.caption-head') || {}).textContent || 'the figure').replace(/[.:]\s*$/, '') : nameOf(el);
          const was = ins.isPinned(el);
          const undos = [];
          if (was !== on) {
            if (on) ins.pin(el, 'self'); else ins.unpinKey(key);
            undos.push(() => {
              if (!rootEl.contains(el)) throw new Error('The paper has been redrawn since; pin or unpin it by hand.');
              if (ins.isPinned(el) !== on) return; // already as it was
              if (on) ins.unpinKey(key); else ins.pin(el, 'self');
            });
          }
          const extra = on ? pinExtras(ins, key, input, undos) : {};
          if (on && was !== on) host.jumpTo(el);
          const more = extra.set ? ` (in “${extra.set}”)` : '';
          return { result: Object.assign({ ok: true, key, name, pinned: on }, extra), done: `${on ? 'Pinned' : 'Unpinned'} ${name}${more}`, undo: undoAll(undos) };
        },
      },
      {
        name: 'pin_text',
        description: 'Pin a passage: exact words from the paper (quote, copied word for word from read_paper or read_section), the whole paragraph they are in (paragraph: true), or the text the reader has selected (selection: true). It is highlighted and joins the reader’s pins, with the key "text:<id>" for pin sets. Optionally give it a note and add it to a pin set.',
        input_schema: obj({
          quote: str('Exact words from the paper; maths as it reads in read_paper.'),
          paragraph: { type: 'boolean', description: 'Pin the whole paragraph (list item, display…) holding the quote; without a quote, the paragraph named by target ("here" is the one on screen).' },
          target: str('Optional: a result or section to look for the quote in first, or (with paragraph and no quote) "here".'),
          selection: { type: 'boolean', description: 'Pin what the reader has selected in the paper.' },
          note: str('Optional: a one-line note on the pin (up to 200 characters).'),
          set: str('Optional: also add it to this pin set (made if there is none by that name).'),
        }),
        write: true,
        run(input) {
          needPaper();
          const m = notesOn();
          if (!m.pinPassage) throw new Error('Pinning passages is not available here.');
          const ins = insightOn();
          let o;
          if (input.selection) o = { selection: true };
          else if (input.quote && one(input.quote)) o = { quote: input.quote, whole: !!input.paragraph, el: input.target ? need(resolve(input.target), input.target) : null };
          else if (input.paragraph && input.target) o = { el: need(resolve(input.target), input.target) };
          else throw new Error('Give a quote, paragraph: true with a target, or selection: true.');
          const got = m.pinPassage(o);
          if (!got) {
            throw new Error(input.selection ? 'Nothing is selected in the paper (or a note is open for editing).'
              : 'Could not find those words in the paper (copy them exactly from read_paper), or a note is open for editing.');
          }
          const key = 'text:' + got.id;
          const undos = [];
          if (!got.already) {
            const mine = (m.notes().find((a) => a.id === got.id) || {});
            undos.push(() => {
              const now = m.notes().find((a) => a.id === got.id);
              if (!now) return;
              // a highlight made here goes again, unless the reader has since written on it or recoloured it
              if (got.created && (now.note || '') === (mine.note || '') && now.color === mine.color) m.removeNote(got.id);
              else m.unpinText(got.id);
            });
          }
          const extra = pinExtras(ins, key, input, undos);
          if (m.goTo) m.goTo(got.id);
          const what = `“${cut(one(got.quote), 60)}”`;
          const more = extra.set ? ` (in “${extra.set}”)` : '';
          return { result: Object.assign({ ok: true, key, passage: cut(one(got.quote), 600), pinned: true }, extra), done: `${got.already ? 'Already pinned' : 'Pinned'} the passage ${what}${more}`, undo: undoAll(undos) };
        },
      },
      {
        name: 'save_pin_set',
        description: 'Save a pin set (a named, ordered selection of pins the reader can open, read and turn into slides). With items, make the set (or add to it) from those, in that order: keys from list_pins, or names like "Theorem 2.1", "(3.4)", "Figure 2", "proof of Lemma 3.1"; passages must be pinned with pin_text first (use its "text:…" key). Items need not be pinned. Without items, save everything pinned now under the name; replacing a set that exists asks the reader first.',
        input_schema: obj({
          name: str('The set’s name.'),
          items: { type: 'array', items: { type: 'string' }, description: 'Optional: what goes in, in reading order.' },
        }, ['name']),
        write: true,
        confirm(input) {
          if (input.items && input.items.length) return null;
          const ins = host.insight();
          const name = ins && ins.pinSets ? setNamed(ins, input.name) : null;
          return name ? `Replace the pin set “${name}” with what is pinned now?` : null;
        },
        run(input) {
          needPaper();
          const ins = insightOn();
          const asked = one(input.name).slice(0, 80);
          if (!asked) throw new Error('Give the set a name.');
          let name = setNamed(ins, asked);
          const before = name ? ins.setData(name) : null;
          if (input.items && input.items.length) {
            const keys = Array.from(new Set(input.items.map((x) => keyFor(ins, x))));
            const working = workingState(ins);
            if (!name) { name = asked; if (!ins.newSet(name)) throw new Error(`Could not make the pin set “${name}”.`); }
            const added = ins.addToSet(name, keys) || 0;
            const undo = setUndo(ins, name, before, working);
            const size = (ins.pinSets().find((x) => x.name === name) || {}).size;
            return { result: { ok: true, set: name, added, size }, done: before ? `Added ${added} to the pin set “${name}”` : `Made the pin set “${name}” (${keys.length})`, undo };
          }
          // saved without opening it, so the set (or My pins) open now stays as it is
          if (!ins.replaceSet(name || asked)) throw new Error('Nothing is pinned to save. Pin things first, or give items.');
          name = name || asked;
          const size = (ins.pinSets().find((x) => x.name === name) || {}).size;
          return { result: { ok: true, set: name, size }, done: before ? `Updated the pin set “${name}”` : `Saved the pins as “${name}”`, undo: setUndo(ins, name, before) };
        },
      },
      {
        name: 'remove_from_pin_set',
        description: 'Take items out of a pin set (keys or names as in list_pins). The pins themselves stay.',
        input_schema: obj({ set: str('The set’s name.'), items: { type: 'array', items: { type: 'string' }, description: 'What to take out.' } }, ['set', 'items']),
        write: true,
        run(input) {
          needPaper();
          const ins = insightOn();
          const name = needSet(ins, input.set);
          const before = ins.setData(name);
          const keys = (input.items || []).map((x) => keyFor(ins, x));
          const n = ins.removeFromSet(name, keys);
          if (!n) throw new Error(`None of those are in “${name}”.`);
          return { result: { ok: true, removed: n }, done: `Took ${n} out of “${name}”`, undo: setUndo(ins, name, before) };
        },
      },
      {
        name: 'order_pin_set',
        description: 'Put a pin set’s items in a reading order (keys or names as in list_pins; those left out follow in their old order).',
        input_schema: obj({ set: str('The set’s name.'), items: { type: 'array', items: { type: 'string' }, description: 'The items, in the new order.' } }, ['set', 'items']),
        write: true,
        run(input) {
          needPaper();
          const ins = insightOn();
          const name = needSet(ins, input.set);
          const before = ins.setData(name);
          ins.orderSet(name, Array.from(new Set((input.items || []).map((x) => keyFor(ins, x)))));
          return { result: { ok: true }, done: `Reordered “${name}”`, undo: setUndo(ins, name, before) };
        },
      },
      {
        name: 'delete_pin_set',
        description: 'Delete a pin set (the pins themselves stay). The reader is asked first.',
        input_schema: obj({ set: str('The set’s name.') }, ['set']),
        write: true,
        confirm(input) {
          const ins = host.insight();
          const name = ins && ins.pinSets ? setNamed(ins, input.set) : null;
          return `Delete the pin set “${name || one(input.set)}”?`;
        },
        run(input) {
          needPaper();
          const ins = insightOn();
          const name = needSet(ins, input.set);
          const before = ins.setData(name);
          ins.deleteView(name);
          return { result: { ok: true }, done: `Deleted the pin set “${name}”`, undo: () => {
            if (ins.setData(name)) throw changedSince(`The pin set “${name}”`);
            ins.restoreSet(name, before);
          } };
        },
      },

      // --- doing: slide decks ------------------------------------------------

      {
        name: 'create_slide_deck',
        description: 'Make a new slide deck for this paper and open it in the slide builder. Keep slides short; maths in $…$.',
        input_schema: obj({ title: str('The deck’s title.'), slides: { type: 'array', items: SLIDE, description: 'The slides, in order.' } }, ['title', 'slides']),
        write: true,
        run(input) {
          needPaper();
          if (!host.slides) throw new Error('Slides are not available here.');
          const slides = slidesOf(input.slides);
          if (!slides.length) throw new Error('Give at least one slide.');
          const deck = { id: newId(), set: '', title: one(input.title) || 'Untitled deck', slides };
          host.slides.save(deck);
          host.slides.open(deck.id, 0);
          const after = snap(deckOf(deck.id)); // as laid out by the slide builder
          return { result: { ok: true, id: deck.id, slides: slides.length }, done: `Made the deck “${deck.title}” (${slides.length} slides)`, undo: () => {
            const now = deckOf(deck.id);
            if (!now) return;
            if (snap(now) !== after) throw changedSince('The deck');
            host.slides.remove(deck.id);
          } };
        },
      },
      {
        name: 'add_slides',
        description: 'Add slides to one of the reader’s decks (by id or title from list_slide_decks), at the end or after a given slide.',
        input_schema: obj({
          deck: str('The deck’s id or title.'),
          slides: { type: 'array', items: SLIDE, description: 'The new slides.' },
          after: { type: 'integer', description: 'Optional: put them after this slide (1 is the first); default the end.' },
        }, ['deck', 'slides']),
        write: true,
        run(input) {
          needPaper();
          const deck = deckOf(input.deck);
          if (!deck) throw new Error(`There is no deck “${input.deck}”.`);
          const before = JSON.parse(JSON.stringify(deck));
          const slides = slidesOf(input.slides);
          if (!slides.length) throw new Error('Give at least one slide.');
          const at = Number.isInteger(input.after) ? Math.max(0, Math.min(input.after, deck.slides.length)) : deck.slides.length;
          deck.slides.splice(at, 0, ...slides);
          host.slides.save(deck);
          host.slides.open(deck.id, at);
          const after = snap(deckOf(deck.id));
          return { result: { ok: true, slides: deck.slides.length }, done: `Added ${slides.length} slide${slides.length > 1 ? 's' : ''} to “${deck.title}”`, undo: () => {
            const now = deckOf(deck.id);
            if (!now) throw new Error('The deck has been deleted since.');
            if (snap(now) !== after) throw changedSince('The deck');
            host.slides.save(before);
            host.slides.open(before.id, 0);
          } };
        },
      },
      {
        name: 'edit_slide',
        description: 'Change one slide of a deck: its title, its text, or its speaker notes. Give box (from read_slide_deck) to rewrite that box; text without box rewrites the slide’s only text box (or adds one when it has none). Linked pins and notes follow the paper and cannot be rewritten here: remove the box and add text instead. Maths in $…$ or $$…$$.',
        input_schema: obj({
          deck: str('The deck’s id or title.'),
          slide: { type: 'integer', description: 'The slide (1 is the first).' },
          title: str('Optional: the new slide title.'),
          text: str('Optional: the new text, short lines or bullet points ("- ").'),
          box: { type: 'integer', description: 'Optional: the box to put text in (numbers from read_slide_deck).' },
          notes: str('Optional: the new speaker notes ("" clears them).'),
        }, ['deck', 'slide']),
        write: true,
        run(input) {
          const deck = needDeck(input.deck);
          const i = slideAt(deck, input.slide);
          if (input.title == null && input.text == null && input.notes == null) throw new Error('Say what to change: title, text or notes.');
          if (input.box != null && input.text == null) throw new Error('Give the text for that box.');
          const before = clone(deck);
          const s = deck.slides[i];
          const what = [];
          const grow = []; // boxes whose text changed: the builder makes them taller if it no longer fits
          // the numbered box, found before a new title box moves the numbers
          let target = null;
          if (input.box != null) {
            target = boxesOf(s)[boxAt(s, input.box)];
            if (target.kind === 'ref') throw new Error(`Box ${input.box} is a linked ${target.memo ? 'pin note' : 'pin or note'}: it shows the paper as it is. Remove it with remove_slide_box and add text instead.`);
          }
          if (input.title != null) {
            const t = one(input.title);
            s.title = t;
            if (Array.isArray(s.boxes)) {
              const tb = s.boxes.find((b) => b.kind === 'title');
              if (tb) { tb.text = t; grow.push(tb.id); }
              else if (t) { const nb = { id: newId(), kind: 'title', text: t, x: 5, y: 4, w: 90, h: 12, size: 1 }; s.boxes.unshift(nb); grow.push(nb.id); }
            }
            what.push('title');
          }
          if (input.text != null) {
            const text = String(input.text).trim();
            if (target) {
              const b = target;
              if (b.virtual) { if (b.kind === 'title') s.title = one(text); else s.text = text; }
              else { b.text = b.kind === 'title' ? one(text) : text; if (b.kind === 'title') s.title = b.text; grow.push(b.id); }
            } else if (!Array.isArray(s.boxes)) {
              s.text = text;
            } else {
              const own = s.boxes.filter((b) => b.kind === 'text');
              if (own.length > 1) throw new Error(`Slide ${input.slide} has ${own.length} text boxes: say which with box (numbers from read_slide_deck).`);
              if (own.length) { own[0].text = text; grow.push(own[0].id); }
              else if (text) {
                const h = Math.min(70, 10 + text.split('\n').length * 7);
                const spot = host.slides.freeSpot ? host.slides.freeSpot(s.boxes, 90, h) : { x: 5, y: 20, w: 90, h };
                const nb = Object.assign({ id: newId(), kind: 'text', text, size: 1 }, { w: 90, h }, spot);
                s.boxes.push(nb);
                grow.push(nb.id);
              }
            }
            what.push('text');
          }
          if (input.notes != null) { s.speaker = String(input.notes).trim(); what.push('speaker notes'); }
          return saveDeck(deck, before, i, `Changed the ${what.join(', ')} of slide ${i + 1} in “${deck.title}”`, { ok: true }, grow);
        },
      },
      {
        name: 'reorder_slides',
        description: 'Put a deck’s slides in a new order: order lists every slide number once, in the new order (e.g. [1, 3, 2, 4]); or move one slide with slide and to.',
        input_schema: obj({
          deck: str('The deck’s id or title.'),
          order: { type: 'array', items: { type: 'integer' }, description: 'Every slide number once, in the new order.' },
          slide: { type: 'integer', description: 'Or: the slide to move (1 is the first)…' },
          to: { type: 'integer', description: '…and where it goes (1 makes it the first).' },
        }, ['deck']),
        write: true,
        run(input) {
          const deck = needDeck(input.deck);
          const n = deck.slides.length;
          let order;
          if (Array.isArray(input.order)) {
            order = input.order.map(Number);
            const ok = order.length === n && order.every((k) => Number.isInteger(k) && k >= 1 && k <= n) && new Set(order).size === n;
            if (!ok) throw new Error(`order must list each of the slides 1–${n} exactly once.`);
          } else {
            const from = slideAt(deck, input.slide);
            if (!Number.isInteger(input.to)) throw new Error('Say where the slide goes with to, or give order.');
            const to = Math.max(0, Math.min(n - 1, input.to - 1));
            order = Array.from({ length: n }, (_, k) => k + 1);
            order.splice(from, 1);
            order.splice(to, 0, from + 1);
          }
          const before = clone(deck);
          deck.slides = order.map((k) => deck.slides[k - 1]);
          return saveDeck(deck, before, 0, `Reordered the slides of “${deck.title}”`, { ok: true, order });
        },
      },
      {
        name: 'remove_slide_box',
        description: 'Take one box off a slide (box numbers from read_slide_deck): a title, a text box, or a linked pin or note (the pin or note itself stays).',
        input_schema: obj({
          deck: str('The deck’s id or title.'),
          slide: { type: 'integer', description: 'The slide (1 is the first).' },
          box: { type: 'integer', description: 'The box (numbers from read_slide_deck).' },
        }, ['deck', 'slide', 'box']),
        write: true,
        run(input) {
          const deck = needDeck(input.deck);
          const i = slideAt(deck, input.slide);
          const s = deck.slides[i];
          const b = boxesOf(s)[boxAt(s, input.box)];
          const before = clone(deck);
          if (b.virtual) { if (b.kind === 'title') s.title = ''; else s.text = ''; }
          else {
            s.boxes = s.boxes.filter((x) => x !== b);
            if (b.kind === 'title') s.title = '';
            const same = (x) => x.kind === 'ref' && x.ref === b.ref && !!x.memo === !!b.memo;
            if (b.kind === 'ref' && !s.boxes.some(same)) s.refs = (s.refs || []).filter((r) => !(r.place === 'slide' && r.id === b.ref && !!r.memo === !!b.memo));
          }
          return saveDeck(deck, before, i, `Removed a box from slide ${i + 1} in “${deck.title}”`, { ok: true });
        },
      },
      {
        name: 'remove_slides',
        description: 'Remove slides from a deck (numbers from list_slide_decks or read_slide_deck). The reader is asked first. To remove every slide, delete the deck.',
        input_schema: obj({
          deck: str('The deck’s id or title.'),
          slides: { type: 'array', items: { type: 'integer' }, description: 'The slides to remove (1 is the first).' },
        }, ['deck', 'slides']),
        write: true,
        confirm(input) {
          const deck = deckOf(input.deck);
          const list = (Array.isArray(input.slides) ? input.slides : []).join(', ');
          return `Remove slide${(input.slides || []).length > 1 ? 's' : ''} ${list} from “${deck ? deck.title : input.deck}”?`;
        },
        run(input) {
          const deck = needDeck(input.deck);
          const gone = new Set((Array.isArray(input.slides) ? input.slides : []).map((k) => slideAt(deck, k)));
          if (!gone.size) throw new Error('Say which slides to remove.');
          if (gone.size >= deck.slides.length) throw new Error('That is every slide: to remove them all, delete the deck.');
          const before = clone(deck);
          deck.slides = deck.slides.filter((_, k) => !gone.has(k));
          const first = Math.min(...gone);
          return saveDeck(deck, before, Math.min(first, deck.slides.length - 1), `Removed ${gone.size} slide${gone.size > 1 ? 's' : ''} from “${deck.title}”`, { ok: true, slides: deck.slides.length });
        },
      },
      {
        name: 'export_slide_deck',
        description: 'Export a deck on the reader’s computer: format "pdf" opens the print dialog in TeXglass, one slide to a landscape page, where the reader can save it as a PDF; "markdown" downloads it as a Markdown file. (To read the Markdown yourself, use read_slide_deck with markdown: true.)',
        input_schema: obj({
          deck: str('The deck’s id or title.'),
          format: { type: 'string', enum: ['pdf', 'markdown'], description: 'pdf (print dialog) or markdown (a .md download).' },
          speaker_notes: { type: 'boolean', description: 'Optional, for markdown: include the speaker notes.' },
        }, ['deck', 'format']),
        write: true,
        run(input) {
          const deck = needDeck(input.deck);
          if (input.format === 'pdf') {
            if (!host.slides.print || !host.slides.print(deck.id)) throw new Error('Printing slides is not available here.');
            return { result: { ok: true, note: 'The print dialog is open in TeXglass; the reader chooses Save as PDF (or a printer) there.' }, done: `Opened “${deck.title}” for printing` };
          }
          if (input.format === 'markdown') {
            if (!host.slides.download || !host.slides.download(deck.id, !!input.speaker_notes)) throw new Error('Markdown export is not available here.');
            return { result: { ok: true }, done: `Downloaded “${deck.title}” as Markdown` };
          }
          throw new Error('format is "pdf" or "markdown".');
        },
      },
      {
        name: 'open_slide_deck',
        description: 'Open one of the reader’s decks in the slide builder, at a given slide.',
        input_schema: obj({ deck: str('The deck’s id or title.'), slide: { type: 'integer', description: 'Optional: the slide to show (1 is the first).' } }, ['deck']),
        write: true,
        run(input) {
          needPaper();
          const deck = deckOf(input.deck);
          if (!deck) throw new Error(`There is no deck “${input.deck}”.`);
          host.slides.open(deck.id, Math.max(0, (input.slide || 1) - 1));
          return { result: { ok: true }, done: `Opened “${deck.title}”` };
        },
      },
      {
        name: 'delete_slide_deck',
        description: 'Delete one of the reader’s slide decks. The reader is asked first.',
        input_schema: obj({ deck: str('The deck’s id or title.') }, ['deck']),
        write: true,
        confirm(input) {
          const deck = deckOf(input.deck);
          return `Delete the slide deck “${deck ? deck.title : input.deck}”?`;
        },
        run(input) {
          needPaper();
          const deck = deckOf(input.deck);
          if (!deck) throw new Error(`There is no deck “${input.deck}”.`);
          const before = JSON.parse(JSON.stringify(deck));
          host.slides.remove(deck.id);
          return { result: { ok: true }, done: `Deleted the deck “${deck.title}”`, undo: () => {
            if (deckOf(before.id)) return; // back already
            host.slides.save(before);
          } };
        },
      },

      // --- doing: settings and opening papers --------------------------------

      {
        name: 'change_setting',
        description: 'Switch a TeXglass setting on or off (ids from list_settings), or set the theme with setting "theme" and value "light" or "dark".',
        input_schema: obj({ setting: str('The setting’s id, or "theme".'), on: { type: 'boolean', description: 'For a switch: on or off.' }, value: str('For the theme: light or dark.') }, ['setting']),
        write: true,
        run(input) {
          if (input.setting === 'theme') {
            const was = host.theme.get();
            const v = input.value === 'dark' || (input.value == null && input.on) ? 'dark' : 'light';
            host.theme.set(v);
            return { result: { ok: true, theme: v }, done: `Switched to the ${v} theme`, undo: () => {
              if (host.theme.get() !== v) throw changedSince('The theme');
              host.theme.set(was);
            } };
          }
          if (input.setting === 'assistant') throw new Error('The reader switches the assistant itself off in Settings.');
          const s = host.settings.list().find((x) => x.id === input.setting);
          if (!s) throw new Error(`There is no setting “${input.setting}”.`);
          if (typeof input.on !== 'boolean') throw new Error('Say on: true or false.');
          host.settings.set(s.id, input.on);
          return { result: { ok: true }, done: `${input.on ? 'Turned on' : 'Turned off'} “${s.label}”`, undo: () => {
            const now = host.settings.list().find((x) => x.id === s.id);
            if (now && now.on !== input.on) throw changedSince('That setting');
            host.settings.set(s.id, s.on);
          } };
        },
      },
      {
        name: 'open_tex',
        description: 'Open LaTeX in TeXglass in place of the open paper and render it: give the whole document as tex (with \\documentclass… or just a fragment). This ends the chat: the reader goes on in a new chat about it, so do it last.',
        input_schema: obj({ tex: str('The LaTeX to open.'), name: str('A file name to show, e.g. notes.tex (optional).') }, ['tex']),
        write: true,
        async run(input) {
          if (!host.openTex) throw new Error('Opening LaTeX is not available here.');
          const name = one(input.name).replace(/[\\/]/g, '-').slice(0, 120) || 'untitled.tex';
          let arg;
          if (input.files && typeof input.files === 'object') {
            arg = { files: input.files, main: String(input.main || ''), name };
          } else {
            const text = typeof input.tex === 'string' ? input.tex : '';
            if (!text.trim()) throw new Error('Give the LaTeX to open as tex.');
            if (text.length > 5e6) throw new Error('That LaTeX is too long to open (over 5 million characters).');
            arg = { text, name: /\.(tex|ltx|latex|tmd)$/i.test(name) ? name : name + '.tex' };
          }
          const title = await host.openTex(arg);
          return { result: { ok: true, title: title || arg.name }, done: `Opened ${title || arg.name}` };
        },
      },
      {
        name: 'open_arxiv_paper',
        description: 'Open an arXiv paper in TeXglass in place of the open one. This ends the chat: the reader goes on in a new chat about that paper, so do it last.',
        input_schema: obj({ id: str('The arXiv id or link, e.g. 2301.00001.') }, ['id']),
        write: true,
        async run(input) {
          const ok = await host.openArxiv(input.id);
          if (!ok) throw new Error('That paper could not be opened.');
          return { result: { ok: true }, done: `Opened arXiv ${one(input.id)}` };
        },
      },
    ];
    return tools;
  }

  return { make };
});
