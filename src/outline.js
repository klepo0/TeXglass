/* Slide outlines in the web viewer. Drafts keep references to paper notes and
 * pins; present in the viewer or download a Markdown snapshot. No writes to notes or sets. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TeXglassOutline = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const line = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const http = (s) => /^https?:\/\/[^\s<>]+$/i.test(s || '') ? s : '';
  const blank = () => ({ title: '', text: '', speaker: '', refs: [] });
  // Keep inequality signs usable in TeX without emitting raw HTML in Markdown.
  function* formulas(text) {
    // Consume escaped dollars and backslashes without consuming the character
    // before real math: two formulas may immediately follow each other.
    const pattern = /\\[\\$]|\$\$([\s\S]+?)\$\$|\$((?:\\[^\n]|[^\\$\n])+)\$|\\\[([\s\S]+?)\\\]|\\\(([^\n]+?)\\\)|\\begin\s*\{((?:alignat|align|equation|gather|split|aligned|gathered)\*?)\}[\s\S]*?\\end\s*\{\5\}/g;
    for (const m of text.matchAll(pattern)) {
      const tex = m[1] ?? m[2] ?? m[3] ?? m[4] ?? (m[5] ? m[0] : null);
      if (tex !== null) yield { from: m.index, raw: m[0], tex, display: !!(m[1] || m[3] || m[5]) };
    }
  }
  function clean(s) {
    const text = String(s || '');
    const literal = (part) => part.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
    let result = '', at = 0;
    for (const part of formulas(text)) {
      result += literal(text.slice(at, part.from)) + part.raw.replace(/[<>]/g, (c) => c === '<' ? '\\lt{}' : '\\gt{}');
      at = part.from + part.raw.length;
    }
    return (result + literal(text.slice(at))).replace(/^[ \t]*---+[ \t]*$/gm, '\\---');
  }

  function markdown(outline, resolve, includeSpeaker, paper) {
    const source = (x) => {
      const name = clean(line(x.citation || x.title)).replace(/[\[\]]/g, '\\$&');
      return http(x.url) ? '[' + name + '](<' + x.url + '>)' : name;
    };
    const slides = outline.slides.map((slide, i) => {
      const body = ['## ' + clean(line(slide.title) || 'Slide ' + (i + 1))];
      if (slide.text.trim()) body.push(clean(slide.text));
      const speakers = [];
      if (slide.speaker.trim()) speakers.push(clean(slide.speaker));
      for (const ref of slide.refs) {
        if (ref.place === 'speaker' && !includeSpeaker) continue;
        const x = resolve(ref.id);
        const target = ref.place === 'speaker' ? speakers : body;
        if (!x) { target.push('_[Source no longer available]_'); continue; }
        const content = ref.memo ? x.memo : x.text;
        if (content) target.push(clean(content) + '\n\nSource: ' + source(x));
        else if (!ref.memo) target.push('Source: ' + source(x));
      }
      if (includeSpeaker && speakers.length) body.push('### Speaker notes\n\n' + speakers.join('\n\n'));
      return body.join('\n\n');
    });
    return '# ' + clean(line(outline.title) || 'Untitled outline') + '\n\n' +
      (paper ? 'Paper: ' + clean(line(paper)) + '\n\n' : '') + slides.join('\n\n---\n\n') + '\n';
  }

  function mathHtml(text, renderMath, literal = esc) {
    const src = String(text || '');
    let html = '', at = 0;
    for (const part of formulas(src)) {
      html += literal(src.slice(at, part.from));
      try { html += renderMath ? renderMath(part.tex, part.display) : literal(part.raw); }
      catch (e) { html += literal(part.raw); }
      at = part.from + part.raw.length;
    }
    return html + literal(src.slice(at));
  }

  /**
   * The drafts of each paper, shared by the outline dialog and the slide
   * builder (src/slidebuilder.js): in this browser, or only for this session
   * for a private paper.
   */
  const sessions = new Map();
  // papers whose latest drafts are only in this tab, because saving them failed
  const dirty = new Set();
  const PREFIX = 'texglass:slide-outlines:';
  const GONE = 'texglass:slide-outlines-deleted';
  const storeKey = (paper) => PREFIX + paper.key;
  const tryGet = (win, k) => { try { return win.localStorage.getItem(k); } catch (e) { return null; } };
  const parse = (text, fallback) => { try { return JSON.parse(text || 'null') || fallback; } catch (e) { return fallback; } };
  const validDecks = (value) => Array.isArray(value) ? value.filter((d) => d && d.id && Array.isArray(d.slides) && d.slides.length) : [];
  /** A deck without its 'updated' stamp, for comparing contents. */
  const bare = (d) => { const c = Object.assign({}, d); delete c.updated; return JSON.stringify(c); };
  const SYNC_KEY = 'slides';
  const KEEP_DELETED = 180 * 864e5;
  const listeners = new Set();
  const store = {
    failed: false,
    /** The gist record key for slide decks (see src/notes-sync.js). */
    SYNC_KEY,
    unsaved(paper) { return dirty.has(paper.key); },
    read(win, paper) {
      if (paper.localOnly || dirty.has(paper.key)) return sessions.get(paper.key) || [];
      try {
        return validDecks(JSON.parse(win.localStorage.getItem(storeKey(paper)) || '[]'));
      } catch (e) { return sessions.get(paper.key) || []; }
    },
    /**
     * Keep a paper's decks. Each deck is stamped 'updated' when it changed and a
     * deleted deck is remembered (for 180 days), so that other devices can be
     * brought up to date through the notes gist.
     *
     * With change = { save: [ids], remove: [ids] } only those decks are written
     * or deleted, on top of what is stored now: decks that came in from another
     * device since `drafts` was read are kept as they are. Without it, `drafts`
     * is the whole list.
     */
    write(win, paper, drafts, now, change) {
      if (paper.localOnly) { sessions.set(paper.key, drafts); return true; }
      const t = (now || new Date()).toISOString();
      const stored = validDecks(parse(tryGet(win, storeKey(paper)), []));
      let list = drafts;
      if (change) {
        const base = dirty.has(paper.key) ? (sessions.get(paper.key) || stored) : stored;
        const mine = new Map(drafts.map((d) => [d.id, d]));
        const save = new Set(change.save || []), remove = new Set(change.remove || []);
        list = base.filter((d) => !remove.has(d.id)).map((d) => (save.has(d.id) && mine.has(d.id) ? mine.get(d.id) : d));
        for (const id of save) if (mine.has(id) && !remove.has(id) && !list.some((d) => d.id === id)) list.push(mine.get(id));
      }
      sessions.set(paper.key, list);
      try {
        const before = new Map(stored.map((d) => [d.id, d]));
        const gone = parse(win.localStorage.getItem(GONE), {});
        for (const d of list) {
          const old = before.get(d.id);
          before.delete(d.id);
          d.updated = old && old.updated && bare(old) === bare(d) ? old.updated : t;
          delete gone[d.id];
        }
        for (const id of before.keys()) gone[id] = { paper: paper.key, t };
        win.localStorage.setItem(storeKey(paper), JSON.stringify(list));
        win.localStorage.setItem(GONE, JSON.stringify(gone));
        store.failed = false; dirty.delete(paper.key);
      } catch (e) { store.failed = true; dirty.add(paper.key); }
      if (!store.failed) for (const f of listeners) f(paper.key);
      return !store.failed;
    },
    /** Be told (with the paper's key) when decks are saved here. */
    onChange(f) { listeners.add(f); return () => listeners.delete(f); },
    /**
     * Every deck in this browser as one notes-gist record: its "notes" are the
     * decks, { id, kind: 'deck', anchor: { paper, deck }, updated }, so that it
     * merges like notes do (the later edit of a deck wins; a deck deleted on one
     * device goes everywhere).
     */
    list(win, now) {
      const notes = [];
      const deleted = {};
      const ls = win.localStorage;
      for (let i = 0; i < ls.length; i++) {
        const k = ls.key(i);
        if (!k || !k.startsWith(PREFIX)) continue;
        const paper = k.slice(PREFIX.length);
        if (dirty.has(paper)) continue;
        for (const d of validDecks(parse(ls.getItem(k), []))) {
          const deck = Object.assign({}, d);
          delete deck.updated;
          notes.push({ id: d.id, kind: 'deck', anchor: { paper, deck }, created: d.updated || '', updated: d.updated || '' });
        }
      }
      const cut = (now || new Date()).getTime() - KEEP_DELETED;
      for (const [id, g] of Object.entries(parse(ls.getItem(GONE), {}))) {
        if (g && g.t && Date.parse(g.t) > cut) deleted[id] = g.t;
      }
      return { paper: SYNC_KEY, title: 'Slide decks', notes, deleted, progress: {} };
    },
    /**
     * Take in a merged record (from store.list and the gist): decks new or
     * changed elsewhere are added or replaced, deleted ones removed. Returns
     * the keys of the papers whose decks changed.
     */
    apply(win, record) {
      const ls = win.localStorage;
      const theirs = new Map();
      for (const n of (record && record.notes) || []) {
        const a = n && n.kind === 'deck' && n.anchor;
        if (!a || typeof a.paper !== 'string' || !a.deck || a.deck.id !== n.id || !validDecks([a.deck]).length) continue;
        if (!theirs.has(a.paper)) theirs.set(a.paper, new Map());
        theirs.get(a.paper).set(n.id, Object.assign({}, a.deck, { updated: n.updated || '' }));
      }
      const deleted = (record && record.deleted) || {};
      const papers = new Set(theirs.keys());
      for (let i = 0; i < ls.length; i++) { const k = ls.key(i); if (k && k.startsWith(PREFIX)) papers.add(k.slice(PREFIX.length)); }
      const changed = [];
      const gone = parse(ls.getItem(GONE), {});
      for (const id of Object.keys(gone)) if (!deleted[id]) delete gone[id];
      for (const key of papers) {
        if (dirty.has(key)) continue;
        const mine = validDecks(parse(ls.getItem(PREFIX + key), []));
        const in_ = theirs.get(key) || new Map();
        const out = [];
        for (const d of mine) {
          if (deleted[d.id] && !in_.has(d.id)) { gone[d.id] = { paper: key, t: deleted[d.id] }; continue; }
          const t = in_.get(d.id);
          out.push(t && (Date.parse(t.updated) || 0) > (Date.parse(d.updated) || 0) ? t : d);
          in_.delete(d.id);
        }
        for (const d of in_.values()) out.push(d);
        if (JSON.stringify(out) === JSON.stringify(mine)) continue;
        try {
          if (out.length) ls.setItem(PREFIX + key, JSON.stringify(out)); else ls.removeItem(PREFIX + key);
          sessions.set(key, out);
          changed.push(key);
        } catch (e) { /* kept as it was: the next sync tries again */ }
      }
      try { ls.setItem(GONE, JSON.stringify(gone)); } catch (e) { /* not kept */ }
      return changed;
    },
  };

  function attach(o) {
    const doc = o.document;
    const win = doc.defaultView;
    const dialog = doc.createElement('dialog');
    dialog.className = 'tg-outline';
    dialog.setAttribute('aria-labelledby', 'tg-outline-heading');
    doc.body.append(dialog);
    let paper, drafts, selected, index, cached, opener, restoreFocus, storageError, exportSpeaker = false;
    let editorScroll = 0, linkingNote = null;
    const deck = () => drafts.find((d) => d.id === selected);
    const slide = () => deck().slides[index];
    const newId = () => win.crypto.randomUUID ? win.crypto.randomUUID() : String(Date.now()) + Math.random().toString(36).slice(2);
    function save() {
      if (!paper) return;
      storageError = !store.write(win, paper, drafts);
      const status = dialog.querySelector('[data-outline-status]');
      if (status) status.textContent = storageError ? 'Could not save in this browser. Download your outline to keep it.' : '';
    }
    const read = () => store.read(win, paper);
    function create(set) {
      const initial = set ? o.setItems(set) : [];
      const d = { id: newId(), set: set || '', title: set || 'Untitled deck', slides: initial.map((x) => ({
        ...blank(), refs: [{ id: x.id, place: 'slide' }, ...(x.memo ? [{ id: x.id, place: 'speaker', memo: true }] : [])],
      })) };
      if (!d.slides.length) d.slides.push(blank());
      drafts.push(d);
      selected = d.id;
      index = 0;
      save();
    }
    function refreshSources() {
      cached = new Map((o.paper()?.key === paper.key ? o.sources() : []).map((x) => [x.id, x]));
    }
    const resolve = (id) => cached.get(id);
    const formText = (x) => esc(x);
    function usePaperFont() {
      dialog.style.setProperty('--tg-outline-paper-font', o.paperFont?.() || '');
    }
    const button = (act, label, extra = '') => '<button type="button" data-outline-act="' + act + '"' + extra + '>' + esc(label) + '</button>';
    function refHtml(ref, i) {
      const x = resolve(ref.id);
      return '<li><div><strong>' + esc(x ? x.title : 'Source no longer available') + '</strong>' +
        '<span class="tg-outline-placement">' + (ref.place === 'speaker' ? 'Speaker notes' : 'On slide') +
        (ref.memo ? ' · Pin note' : '') + '</span>' +
        (x && (ref.memo ? x.memo : x.text) ? '<p class="tg-outline-copy">' + mathHtml(ref.memo ? x.memo : x.text, o.renderMath) + '</p>' : '') +
        (x && x.citation ? '<small>' + esc(x.citation) + '</small>' : '') + '</div>' +
        '<div class="tg-outline-row">' +
        (x && x.open ? button('source-jump', 'Go to source', ' data-index="' + i + '"') : '') +
        button('flip', ref.place === 'speaker' ? 'Move to slide' : 'Move to speaker notes', ' data-index="' + i + '"') +
        button('remove', 'Remove', ' data-index="' + i + '"') + '</div></li>';
    }
    function audienceSlide() {
      const d = deck(), s = slide();
      // Filter before resolving anything: a speaker-only source must not even
      // supply the title or citation for a slide with no audience material.
      const refs = s.refs.filter((ref) => ref.place === 'slide').map((ref) => ({ ref, source: resolve(ref.id) }));
      const fallback = refs.find(({ ref, source }) => !ref.memo && source?.kind === 'pin')?.source.title;
      const title = line(s.title) || line(fallback) || 'Slide ' + (index + 1);
      const frame = dialog.querySelector('.tg-presentation-slide');
      frame.innerHTML = '<h3>' + mathHtml(title, o.renderMath) + '</h3>' +
        (s.text.trim() ? '<div class="tg-presentation-copy">' + mathHtml(s.text, o.renderMath) + '</div>' : '') +
        refs.map(({ ref, source }) => {
          if (!source) return '<p class="tg-presentation-source">Source no longer available.</p>';
          const label = ref.memo ? 'Pin note' : source.kind === 'note' ? 'Reading note' : source.title;
          const content = ref.memo ? source.memo : source.text;
          return '<section class="tg-presentation-source">' +
            (label && label !== title ? '<h4>' + mathHtml(label, o.renderMath) + '</h4>' : '') +
            (content ? '<div class="tg-presentation-copy">' + mathHtml(content, o.renderMath) + '</div>' : '') +
            (source.citation ? '<small>' + esc(source.citation) + '</small>' : '') + '</section>';
        }).join('');
      dialog.querySelector('[data-presentation-position]').textContent = (index + 1) + ' / ' + d.slides.length;
      const previous = dialog.querySelector('[data-outline-act="previous"]');
      const next = dialog.querySelector('[data-outline-act="next"]');
      const focused = doc.activeElement;
      previous.disabled = index === 0;
      next.disabled = index === d.slides.length - 1;
      if ((focused === previous && previous.disabled) || (focused === next && next.disabled)) {
        dialog.querySelector('.tg-presentation-stage').focus({ preventScroll: true });
      }
      dialog.querySelector('.tg-presentation-stage').scrollTop = 0;
    }
    function present() {
      usePaperFont();
      refreshSources();
      editorScroll = dialog.scrollTop;
      dialog.classList.add('tg-presentation');
      dialog.innerHTML = '<header><h2 id="tg-outline-heading">' + esc(line(deck().title) || 'Untitled outline') + '</h2>' +
        button('exit', 'Exit') + '</header>' +
        '<div class="tg-presentation-stage" role="region" aria-label="Current slide" tabindex="0"><article class="tg-presentation-slide"></article></div>' +
        '<footer><nav aria-label="Presentation controls">' + button('previous', 'Previous') +
        '<span data-presentation-position role="status"></span>' + button('next', 'Next') + '</nav></footer>';
      audienceSlide();
      dialog.querySelector('[data-outline-act="exit"]').focus();
    }
    function exitPresentation() {
      dialog.classList.remove('tg-presentation');
      render();
      dialog.scrollTop = editorScroll;
      dialog.querySelector('[data-outline-act="present"]').focus({ preventScroll: true });
    }
    function movePresentation(step) {
      const next = index + step;
      if (next < 0 || next >= deck().slides.length) return;
      index = next;
      audienceSlide();
    }
    function addReference(id, place) {
      if (slide().refs.some((r) => r.id === id && r.place === place && !r.memo)) return false;
      slide().refs.push({ id, place });
      return true;
    }
    function renderNoteLink(focus) {
      const note = resolve(linkingNote), d = deck();
      const target = d ? '<label>Deck<select data-outline-draft aria-label="Deck">' + drafts.map((x) =>
        '<option value="' + esc(x.id) + '"' + (x.id === selected ? ' selected' : '') + '>' +
        esc(line(x.title) || 'Untitled deck') + '</option>').join('') + '</select></label>' +
        '<label>Slide<select data-outline-target aria-label="Slide">' + d.slides.map((s, i) => {
          const ref = s.refs.find((r) => r.place === 'slide');
          const title = line(s.title) || (ref && resolve(ref.id)?.title) || 'Untitled slide';
          return '<option value="' + i + '"' + (i === index ? ' selected' : '') + '>' + (i + 1) + '. ' + esc(title) + '</option>';
        }).join('') + '</select></label>' :
        '<p>No slide decks for this paper yet.</p>' + button('new-to-link', 'New deck');
      dialog.classList.add('tg-outline-link');
      dialog.innerHTML = '<header><h2 id="tg-outline-heading">Add reading note</h2>' + button('close', 'Cancel') + '</header>' +
        '<section class="tg-outline-editor">' +
        '<p class="tg-outline-linked-note tg-outline-copy" aria-label="Reading note preview">' +
        (note ? mathHtml(note.text, o.renderMath) : 'This reading note is no longer available.') + '</p>' +
        '<p>Link this note to a slide. Later edits to the note will appear in the outline.</p>' +
        (note ? target : '') +
        (note && d ? '<div class="tg-outline-row">' + button('link-slide', 'Show on slide') +
          button('link-speaker', 'Keep in speaker notes') + '</div><small>Speaker notes are hidden in Present.</small>' : '') +
        '<div data-outline-status role="status"></div></section>';
      if (focus) dialog.querySelector(focus)?.focus();
    }
    function finishNoteLink(place) {
      refreshSources();
      if (!resolve(linkingNote)) {
        renderNoteLink('[data-outline-act="close"]');
        return;
      }
      if (!addReference(linkingNote, place)) return notify('This note is already in that part of the slide.');
      linkingNote = null;
      dialog.classList.remove('tg-outline-link');
      save();
      if (o.afterLink) {
        // the slide builder takes over, on the slide the note went to
        const at = { deck: selected, index }, back = { el: opener, restore: restoreFocus };
        opener = restoreFocus = null;
        dialog.close();
        o.afterLink(at.deck, at.index, back);
        return;
      }
      render('[data-outline-act="present"]');
      notify(place === 'slide' ? 'Reading note added to the slide.' : 'Reading note added to speaker notes.');
    }
    function speakerPreview(text) {
      return formulas(text).next().done ? '' : mathHtml(text, o.renderMath);
    }
    function render(focus) {
      const d = deck(), s = slide();
      const opts = (values) => values.map((x) => '<option value="' + esc(x.id) + '">' + esc(line(x.title).slice(0, 120)) + '</option>').join('');
      const pins = [...cached.values()].filter((x) => x.kind === 'pin');
      const notes = [...cached.values()].filter((x) => x.kind === 'note');
      dialog.innerHTML = '<header><h2 id="tg-outline-heading">Slide outline</h2><div class="tg-outline-row">' +
        button('present', 'Present') + button('close', 'Close') + '</div></header>' +
        '<div class="tg-outline-work">' +
        '<nav aria-label="Slides"><div class="tg-outline-row">' + button('new', 'New blank outline') + '</div>' +
        '<label>Outline<select data-outline-draft aria-label="Outline">' + drafts.map((x) => '<option value="' + esc(x.id) + '"' +
          (x.id === selected ? ' selected' : '') + '>' + esc(line(x.title) || 'Untitled outline') + '</option>').join('') + '</select></label>' +
        '<ol class="tg-outline-slides">' + d.slides.map((x, i) => '<li>' +
          button('select-slide', (i + 1) + '. ' + (line(x.title) || (x.refs[0] && resolve(x.refs[0].id)?.title) || 'Untitled slide'),
            ' data-index="' + i + '"' + (i === index ? ' aria-current="step"' : '')) + '</li>').join('') + '</ol>' +
        '<div class="tg-outline-row">' + button('add-slide', '+ Blank slide') + '</div></nav>' +
        '<section class="tg-outline-editor" aria-label="Edit slide">' +
        '<label>Outline title<input data-outline-field="outline" value="' + formText(d.title) + '"></label>' +
        '<label>Slide title<input data-outline-field="title" value="' + formText(s.title) + '"></label>' +
        '<label>On-slide text<textarea data-outline-field="text" aria-label="On-slide text" rows="4" placeholder="Write your own explanation. Use $…$ for math.">' + formText(s.text) + '</textarea></label>' +
        '<div class="tg-outline-preview tg-outline-copy" aria-label="On-slide text preview">' + mathHtml(s.text, o.renderMath) + '</div>' +
        '<label>Speaker notes <small>Not included in downloads unless you choose to include them.</small>' +
        '<textarea data-outline-field="speaker" aria-label="Speaker notes" rows="3" placeholder="What will you say about this slide?">' + formText(s.speaker) + '</textarea></label>' +
        '<div class="tg-outline-preview tg-outline-copy" data-outline-speaker-preview aria-label="Speaker notes math preview">' + speakerPreview(s.speaker) + '</div>' +
        '<fieldset><legend>Referenced material</legend>' +
        (s.refs.length ? '<ul class="tg-outline-sources">' + s.refs.map(refHtml).join('') + '</ul>' : '<p>No references on this slide.</p>') +
        ((pins.length || notes.length) ? '<label>Source<select data-outline-source><option value="">Choose a pin or reading note</option>' +
          (pins.length ? '<optgroup label="Pins and Pin sets">' + opts(pins) + '</optgroup>' : '') +
          (notes.length ? '<optgroup label="Reading notes">' + opts(notes) + '</optgroup>' : '') + '</select></label>' +
          '<div class="tg-outline-row">' + button('add-source', 'Add to slide') + button('add-speaker', 'Add to speaker notes') + '</div>' : '') +
        '</fieldset><div class="tg-outline-row">' + button('up', 'Move slide up', index ? '' : ' disabled') +
        button('down', 'Move slide down', index < d.slides.length - 1 ? '' : ' disabled') +
        button('delete-slide', 'Delete slide', d.slides.length > 1 ? '' : ' disabled') + '</div></section></div>' +
        '<footer><div class="tg-outline-row"><label class="tg-outline-check"><input type="checkbox" data-outline-export-speaker' +
        (exportSpeaker ? ' checked' : '') + '> Include speaker notes in download</label>' +
        button('download', 'Download Markdown') + button('delete-outline', 'Delete outline') + '</div><small>' +
        (paper.localOnly ? 'Private paper: this outline stays in this session.' : 'Drafts are saved in this browser, not synced.') +
        '</small><div data-outline-status role="status">' + (storageError ? 'Could not save in this browser. Download your outline to keep it.' : '') + '</div></footer>';
      if (focus) dialog.querySelector(focus)?.focus();
    }
    function notify(msg) { dialog.querySelector('[data-outline-status]').textContent = msg; }
    function handleInput(e) {
      const k = e.target.dataset.outlineField;
      if (!k) return;
      if (k === 'outline') {
        deck().title = e.target.value;
        dialog.querySelector('select[data-outline-draft]').selectedOptions[0].textContent = line(e.target.value) || 'Untitled outline';
      } else {
        slide()[k] = e.target.value;
        if (k === 'text') dialog.querySelector('.tg-outline-preview').innerHTML = mathHtml(e.target.value, o.renderMath);
        if (k === 'speaker') dialog.querySelector('[data-outline-speaker-preview]').innerHTML = speakerPreview(e.target.value);
        if (k === 'title') {
          const ref = slide().refs[0];
          dialog.querySelector('[aria-current="step"]').textContent = (index + 1) + '. ' +
            (line(e.target.value) || (ref && resolve(ref.id)?.title) || 'Untitled slide');
        }
      }
      save();
    }
    dialog.addEventListener('input', handleInput);
    dialog.addEventListener('change', (e) => {
      if (e.target.matches('[data-outline-export-speaker]')) exportSpeaker = e.target.checked;
      if (linkingNote && e.target.matches('[data-outline-target]')) { index = Number(e.target.value); return; }
      if (!e.target.matches('[data-outline-draft]')) return;
      selected = e.target.value;
      index = 0;
      if (linkingNote) renderNoteLink('[data-outline-draft]');
      else render('[data-outline-draft]');
    });
    dialog.addEventListener('keydown', (e) => {
      if (!dialog.classList.contains('tg-presentation') || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        exitPresentation();
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        e.stopPropagation();
        movePresentation(e.key === 'ArrowLeft' ? -1 : 1);
      }
    });
    dialog.addEventListener('cancel', (e) => {
      if (!dialog.classList.contains('tg-presentation')) return;
      e.preventDefault();
      exitPresentation();
    });
    dialog.addEventListener('close', () => {
      if (dialog.open) return;
      const from = opener;
      const restore = restoreFocus;
      opener = restoreFocus = null;
      linkingNote = null;
      dialog.classList.remove('tg-outline-link');
      if (!restore?.() && from?.isConnected && from.getClientRects().length) from.focus({ preventScroll: true });
    });
    dialog.addEventListener('click', (e) => {
      const b = e.target.closest('[data-outline-act]');
      if (!b) return;
      const act = b.dataset.outlineAct;
      const num = Number(b.dataset.index);
      if (act === 'present') return present();
      if (act === 'exit') return exitPresentation();
      if (act === 'previous' || act === 'next') return movePresentation(act === 'previous' ? -1 : 1);
      if (act === 'close') return dialog.close();
      if (act === 'new-to-link') {
        refreshSources();
        if (!resolve(linkingNote)) return renderNoteLink('[data-outline-act="close"]');
        create(null);
        return renderNoteLink('[data-outline-target]');
      }
      if (act === 'link-slide' || act === 'link-speaker') return finishNoteLink(act === 'link-slide' ? 'slide' : 'speaker');
      if (act === 'new') { create(null); return render('[data-outline-field="outline"]'); }
      if (act === 'select-slide') { index = num; return render('[aria-current="step"]'); }
      if (act === 'delete-outline') {
        if (!win.confirm('Delete this outline and its slide text? The original notes and pins will stay.')) return;
        drafts = drafts.filter((d) => d.id !== selected);
        selected = drafts.at(-1)?.id;
        index = 0;
        if (!selected) { save(); return dialog.close(); }
        save();
        return render('[data-outline-draft]');
      }
      if (act === 'source-jump') {
        refreshSources();
        const x = resolve(slide().refs[num].id);
        if (!x?.open) { render(); return notify('This source is not in the current version of the paper.'); }
        // Avoid stealing focus back to the outline button after jumping into the paper.
        opener = restoreFocus = null;
        dialog.close();
        x.open();
        return;
      }
      if (act === 'download') {
        refreshSources();
        const file = markdown(deck(), resolve, exportSpeaker, paper.title);
        o.download(file, (line(deck().title).replace(/[^-\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 80) || 'slide-outline') + '.md');
        return notify('Markdown downloaded.');
      }
      let focus = '[data-outline-field="title"]';
      if (act === 'add-slide') { deck().slides.push(blank()); index = deck().slides.length - 1; }
      else if (act === 'delete-slide') {
        if (!win.confirm('Delete this slide and its text? The original notes and pins will stay.')) return;
        deck().slides.splice(index, 1);
        index = Math.min(index, deck().slides.length - 1);
      } else if (act === 'up' || act === 'down') {
        const j = index + (act === 'up' ? -1 : 1);
        const slides = deck().slides;
        [slides[j], slides[index]] = [slides[index], slides[j]];
        index = j;
        focus = '[aria-current="step"]';
      } else if (act === 'add-source' || act === 'add-speaker') {
        const select = dialog.querySelector('[data-outline-source]');
        const id = select.value;
        const place = act === 'add-source' ? 'slide' : 'speaker';
        if (!cached.has(id)) { select.focus(); return notify('Choose a source first.'); }
        if (!addReference(id, place)) return notify('That source is already here.');
        focus = '[data-outline-source]';
      } else if (act === 'flip') {
        const ref = slide().refs[num];
        ref.place = ref.place === 'slide' ? 'speaker' : 'slide';
        focus = '[data-outline-act="flip"][data-index="' + num + '"]';
      } else if (act === 'remove') slide().refs.splice(num, 1);
      else return;
      save();
      render(focus);
    });
    function open(set, from, restore) {
      paper = o.paper();
      if (!paper) return false;
      usePaperFont();
      opener = from || doc.activeElement;
      restoreFocus = restore;
      drafts = read();
      const existing = set ? [...drafts].reverse().find((x) => x.set === set) : drafts.find((x) => x.id === selected) || drafts.at(-1);
      if (existing) { selected = existing.id; index = 0; }
      else create(set);
      refreshSources();
      exportSpeaker = false;
      render();
      if (!dialog.open) dialog.showModal();
      dialog.querySelector('[data-outline-field="title"]').focus();
      return true;
    }
    function openNote(id, from, restore) {
      if (dialog.open) return false;
      paper = o.paper();
      if (!paper) return false;
      refreshSources();
      if (resolve(id)?.kind !== 'note') return false;
      drafts = read();
      selected = (drafts.find((x) => x.id === selected) || drafts.at(-1))?.id;
      index = 0;
      linkingNote = id;
      usePaperFont();
      opener = from || doc.activeElement;
      restoreFocus = restore;
      exportSpeaker = false;
      renderNoteLink();
      dialog.showModal();
      dialog.scrollTop = 0;
      dialog.querySelector(deck() ? '[data-outline-draft]' : '[data-outline-act="new-to-link"]').focus();
      return true;
    }
    return { open, openNote };
  }
  return { attach, markdown, mathHtml, store };
});
