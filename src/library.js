/*
 * The reader's library: bookmarked papers and papers saved for offline reading.
 * The two are separate: a bookmark is a line on a list that follows the reader
 * to their other devices (with tags of their own); an offline copy is the whole
 * paper, kept on one device. A paper can be either, both or neither.
 *
 * An offline copy is kept whole on this device, in IndexedDB (database
 * "texglass-library", store "papers"): its LaTeX source with \input files
 * already inlined, its figures as Blobs, and where it came from, so it opens
 * with no connection, figures and all.
 *
 *   { key, title, name, source, images: { path: Blob }, arxiv?, gh?, saved, bytes }
 *
 * The key is the paper's notes key (src/notes-sync.js paperKey): "arxiv:<id>",
 * "github:<owner>/<repo>/<path>" or "tex:<name>#<hash>".
 *
 * The bookmarks follow the reader to their other devices through the notes
 * gist. They ride there as one more record, under the key "library", whose
 * "notes" are the bookmarked papers:
 *
 *   { id: "<paper key>", kind: "saved", anchor: { title, arxiv?, gh?, tags? }, created, updated }
 *
 * so they merge like notes do: a paper bookmarked on two devices is bookmarked
 * once, and a bookmark removed on one device is removed everywhere; the latest
 * change to a bookmark's tags wins. (Before bookmarks and offline copies were
 * separate, this list was "the saved papers": every paper saved offline was on
 * it, so those papers are bookmarks now and keep their offline copies.)
 *
 * Works in browsers; the list functions also in Node (tests).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TeXglassLibrary = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const LIST_KEY = 'library';
  const DB = 'texglass-library';
  const STORE = 'papers';

  // --- the synced list ---------------------------------------------------------------------

  /** An empty list record (shaped like a paper's notes record, see notes-sync.js). */
  function emptyList() {
    return { paper: LIST_KEY, title: 'Bookmarks', notes: [], deleted: {}, progress: {} };
  }

  const isEntry = (n) => n && typeof n.id === 'string' && n.kind === 'saved' && n.anchor && typeof n.anchor === 'object';

  /**
   * Tags as the list keeps them: trimmed, inner spaces squeezed, at most 40
   * characters each and 20 in all, the same tag (ignoring case) once.
   */
  function cleanTags(tags) {
    const out = [];
    const seen = new Set();
    for (const t of Array.isArray(tags) ? tags : []) {
      const s = String(t == null ? '' : t).replace(/[\s,]+/g, ' ').trim().slice(0, 40);
      if (!s || seen.has(s.toLowerCase())) continue;
      seen.add(s.toLowerCase());
      out.push(s);
      if (out.length >= 20) break;
    }
    return out;
  }

  /** What the list keeps of a bookmarked paper: enough to show it and open it again. */
  function anchorOf(info) {
    const a = { title: String((info && info.title) || '').slice(0, 300) };
    if (info && info.arxiv) a.arxiv = String(info.arxiv);
    if (info && info.gh && typeof info.gh === 'string') {
      a.gh = info.gh;
      if (typeof info.ghRef === 'string' && info.ghRef && typeof info.ghPath === 'string' && info.ghPath) {
        a.ghRef = info.ghRef;
        a.ghPath = info.ghPath;
        if (info.ghRefKind === 'branch' || info.ghRefKind === 'tag') a.ghRefKind = info.ghRefKind;
      }
    }
    const tags = cleanTags(info && info.tags);
    if (tags.length) a.tags = tags;
    return a;
  }

  /** The list with this paper bookmarked ({ key, title, arxiv?, gh?, tags? }); tags left out keep the ones it has. */
  function addEntry(list, info, now) {
    const t = (now || new Date()).toISOString();
    const r = Object.assign(emptyList(), list || {});
    const had = (r.notes || []).find((n) => n.id === info.key);
    const anchor = anchorOf(info.tags === undefined && had && had.anchor ? Object.assign({}, info, { tags: had.anchor.tags }) : info);
    if (had && JSON.stringify(had.anchor) === JSON.stringify(anchor)) return r;
    const notes = (r.notes || []).filter((n) => n.id !== info.key);
    notes.push({ id: info.key, kind: 'saved', anchor, created: (had && had.created) || t, updated: t });
    const deleted = Object.assign({}, r.deleted);
    delete deleted[info.key];
    return Object.assign(r, { notes, deleted });
  }

  /** The list without this paper (remembered as removed, so that reaches other devices). */
  function removeEntry(list, key, now) {
    const t = (now || new Date()).toISOString();
    const r = Object.assign(emptyList(), list || {});
    if (!(r.notes || []).some((n) => n.id === key)) return r;
    return Object.assign(r, {
      notes: r.notes.filter((n) => n.id !== key),
      deleted: Object.assign({}, r.deleted, { [key]: t }),
    });
  }

  /** Is this paper bookmarked? */
  function has(list, key) {
    return ((list && list.notes) || []).some((n) => isEntry(n) && n.id === key);
  }

  /** The list with this bookmark's tags replaced (no bookmark: unchanged). */
  function setTags(list, key, tags, now) {
    const r = Object.assign(emptyList(), list || {});
    const had = (r.notes || []).find((n) => isEntry(n) && n.id === key);
    if (!had) return r;
    const clean = cleanTags(tags);
    if (JSON.stringify(clean) === JSON.stringify(had.anchor.tags || [])) return r;
    const anchor = Object.assign({}, had.anchor);
    if (clean.length) anchor.tags = clean;
    else delete anchor.tags;
    const t = (now || new Date()).toISOString();
    return Object.assign(r, { notes: r.notes.map((n) => (n === had ? Object.assign({}, n, { anchor, updated: t }) : n)) });
  }

  /** The bookmarked papers, most recently bookmarked first: [{ key, title, arxiv?, gh?, tags, saved }]. */
  function entries(list) {
    return ((list && list.notes) || []).filter(isEntry)
      .map((n) => Object.assign({ key: n.id, saved: n.created }, n.anchor, { tags: cleanTags(n.anchor.tags) }))
      .sort((a, b) => (Date.parse(b.saved) || 0) - (Date.parse(a.saved) || 0));
  }

  /** Every tag on the list with how many bookmarks have it, A–Z: [{ tag, count }]. */
  function allTags(list) {
    const by = new Map();
    for (const e of entries(list)) {
      for (const t of e.tags) {
        const k = t.toLowerCase();
        const had = by.get(k);
        if (had) had.count++;
        else by.set(k, { tag: t, count: 1 });
      }
    }
    return [...by.values()].sort((a, b) => a.tag.localeCompare(b.tag, undefined, { sensitivity: 'base' }));
  }

  /** Does this row (anything with tags) carry this tag, ignoring case? */
  const hasTag = (row, tag) => ((row && row.tags) || []).some((t) => t.toLowerCase() === String(tag).toLowerCase());

  /**
   * Bookmarks and offline copies were one thing before ("saved papers"): every
   * offline copy was on the list. Bookmark the offline copies on this device that
   * are not on the list and were not taken off it, so none goes missing from the
   * list. `here`: the offline records ({ key, title, arxiv?, gh? }).
   */
  function migrate(list, here) {
    let r = Object.assign(emptyList(), list || {});
    for (const rec of here || []) {
      if (!rec || !rec.key || has(r, rec.key) || (r.deleted && r.deleted[rec.key])) continue;
      // This is a legacy save, not a new bookmark. Use its original time so a
      // removal on another device still wins even when we haven't fetched it yet.
      const saved = Date.parse(rec.saved);
      r = addEntry(r, rec, new Date(Number.isFinite(saved) ? saved : 0));
    }
    return r;
  }

  // --- naming and sizing -------------------------------------------------------------------

  // TeX accents in titles (Gr\"onwall, Poincar\'e, \v{S}ver\'ak) become letters
  const ACCENTS = { '"': '\u0308', "'": '\u0301', '`': '\u0300', '^': '\u0302', '~': '\u0303', '=': '\u0304', '.': '\u0307',
    u: '\u0306', v: '\u030c', H: '\u030b', c: '\u0327', k: '\u0328', r: '\u030a', d: '\u0323', b: '\u0331' };
  const ACCENT_RE = /\\(["'`^~=.]|[uvHckrdb](?![A-Za-z]))\s*(?:\{\s*(\\i|[A-Za-z])\s*\}|(\\i(?![A-Za-z])|[A-Za-z]))/g;
  // math the page renders (app.js mathText): left exactly as written
  const MATH_SPANS = /(\$\$[^$]+\$\$|\$[^$]*\$|\\\([\s\S]+?\\\))/;
  const LETTERS = { ss: 'ß', ae: 'æ', AE: 'Æ', oe: 'œ', OE: 'Œ', aa: 'å', AA: 'Å', o: 'ø', O: 'Ø', l: 'ł', L: 'Ł', i: 'ı', j: 'ȷ' };
  /**
   * A paper's \title as a line of text for the list: footnotes, \thanks and line
   * breaks dropped, simple font commands unwrapped; $math$ is left for the page
   * to render.
   */
  function plainTitle(title) {
    let s = String(title || '');
    // drop \thanks{…}, \footnote{…} and their (balanced) argument
    for (;;) {
      const m = /\\(?:thanks|footnote|footnotemark|label)\s*(?:\[[^\]]*\]\s*)?\{/.exec(s);
      if (!m) break;
      let depth = 1;
      let i = m.index + m[0].length;
      for (; i < s.length && depth; i++) {
        if (s[i] === '\\') i++;
        else if (s[i] === '{') depth++;
        else if (s[i] === '}') depth--;
      }
      s = s.slice(0, m.index) + s.slice(i);
    }
    // outside $…$, $$…$$ and \(…\): line breaks and font commands go, braces too
    return s.split(MATH_SPANS).map((part, i) => {
      if (i % 2) return part;
      return part
        .replace(/\\\\(\[[^\]]*\])?|\\newline\b/g, ' ')
        .replace(/\\(?:textbf|textit|emph|textsc|textrm|textsf|texttt|mbox|text|bf|it|sc|rm|large|Large|LARGE|huge|Huge|bfseries|itshape|scshape|normalfont)\b\s*/g, '')
        .replace(ACCENT_RE, (m, a, l1, l2) => ((l1 || l2) === '\\i' ? 'i' : (l1 || l2)) + ACCENTS[a])
        .replace(/\\(ss|ae|AE|oe|OE|aa|AA|o|O|l|L|i|j)\b\s*(?:\{\})?/g, (m, c) => LETTERS[c])
        .replace(/~/g, ' ')
        .replace(/\\&/g, '&')
        .replace(/[{}]/g, '');
    }).join('').normalize('NFC').replace(/\s+/g, ' ').trim();
  }

  /** The bytes a saved paper takes: its source and its figures. */
  function sizeOf(rec) {
    let n = String((rec && rec.source) || '').length;
    for (const b of Object.values((rec && rec.images) || {})) n += (b && b.size) || 0;
    return n;
  }

  /** 1234567 -> '1.2 MB'. */
  function formatSize(n) {
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return Math.round(n / 1024) + ' KB';
    return (n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0) + ' MB';
  }

  // --- the papers on this device (IndexedDB) -----------------------------------------------

  /**
   * The saved papers on this device. Resolves to null where IndexedDB is not
   * available (private windows in some browsers, the Node tests).
   */
  function open(idb, name = DB) {
    const factory = idb || (typeof indexedDB !== 'undefined' ? indexedDB : null);
    if (!factory) return Promise.resolve(null);
    return new Promise((resolve) => {
      let req;
      try {
        req = factory.open(name, 1);
      } catch (e) {
        resolve(null);
        return;
      }
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'key' });
      };
      req.onsuccess = () => resolve(wrap(req.result));
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    });
  }

  function wrap(db) {
    const run = (mode, fn) => new Promise((resolve, reject) => {
      let out;
      const tx = db.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      if (req) req.onsuccess = () => { out = req.result; };
      tx.oncomplete = () => resolve(out);
      tx.onerror = () => reject(tx.error || new Error('Could not use the saved papers.'));
      tx.onabort = () => reject(tx.error || new Error('Could not save: the device may be out of space.'));
    });
    return {
      /** Keep a paper (replacing an older copy). */
      put: (rec) => run('readwrite', (s) => s.put(Object.assign({}, rec, { bytes: sizeOf(rec) }))),
      /** One saved paper, or undefined. */
      get: (key) => run('readonly', (s) => s.get(key)),
      /** Every saved paper on this device. */
      all: () => run('readonly', (s) => s.getAll()).then((list) => list || []),
      /** The keys of the saved papers on this device. */
      keys: () => run('readonly', (s) => s.getAllKeys()).then((list) => list || []),
      remove: (key) => run('readwrite', (s) => s.delete(key)),
    };
  }

  return { LIST_KEY, emptyList, cleanTags, addEntry, removeEntry, has, setTags, entries, allTags, hasTag, migrate, plainTitle, MATH_SPANS, sizeOf, formatSize, open, openPrivate: (idb) => open(idb, DB + '-private') };
});
