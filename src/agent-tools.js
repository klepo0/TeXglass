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
 * with confirm() asks the reader before it runs (it deletes something). A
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
 *   jumpTo(el)                scroll there and light it up
 *   view()                    { el, section, selection } what is on screen
 *   margin()                  the margin (src/margin.js) or null
 *   insight()                 notation, map and pins (src/insight.js) or null
 *   slides                    { decks(), save(deck), remove(id), open(id, index) } or null
 *   settings                  { list(), set(id, on) } the Settings switches
 *   theme                     { get(), set('light' | 'dark') }
 *   openArxiv(id)             open an arXiv paper: a promise of true/false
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
        return one((head ? head.textContent : '') + (note ? ' ' + note.textContent : ''));
      }
      if (/^H[1-6]$/.test(el.tagName)) return one(el.textContent);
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
        out.push(levelOf(all[j]) ? '\n## ' + one(all[j].textContent) + '\n' : host.textOf(all[j]).trim());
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
          return { result: { section: one(h.textContent), text: cut(sectionText(h)), source: ctx?.source(h, nameOf(h)) } };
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
            label: (t.el.closest('[data-label]') || t.el.querySelector('[data-label]') || {}).dataset?.label,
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
            if (levelOf(b)) { section = one(b.textContent); continue; }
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
        description: 'What the reader has pinned (results and equations) and their saved pin sets. The reader is asked before they are shared with you.',
        input_schema: obj({}),
        personal: { kind: 'pins', what: 'your pins and pin sets in this paper' },
        run() {
          needPaper();
          const ins = host.insight();
          if (!ins || !ins.pinEntries) return { result: { pins: [], sets: [] } };
          const pins = ins.pinEntries().map(([k]) => ins.elOfKey(k)).filter(Boolean).map(nameOf);
          const sets = ins.pinSets ? ins.pinSets().map((s) => ({ name: s.name, size: s.size })) : [];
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
      {
        name: 'pin',
        description: 'Pin or unpin a result or numbered equation (pins collect what the reader wants to keep at hand, and make slides).',
        input_schema: obj({ target: str('"Theorem 2.1", "(3.2)" or a \\label key.'), on: { type: 'boolean', description: 'true pins, false unpins.' } }, ['target', 'on']),
        write: true,
        run(input) {
          needPaper();
          const ins = host.insight();
          const el = need(resolve(input.target), input.target);
          if (!ins || !ins.keyOfEl || !ins.keyOfEl(el)) throw new Error(`${nameOf(el)} cannot be pinned (only results and numbered equations can).`);
          const was = ins.isPinned(el);
          if (was !== !!input.on) ins.togglePin(el);
          return { result: { ok: true, pinned: !!input.on }, done: `${input.on ? 'Pinned' : 'Unpinned'} ${nameOf(el)}`, undo: was === !!input.on ? null : () => {
            if (!rootEl.contains(el)) throw new Error('The paper has been redrawn since; pin or unpin it by hand.');
            if (ins.isPinned(el) !== !!input.on) return; // already as it was
            ins.togglePin(el);
          } };
        },
      },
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
