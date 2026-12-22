/*
 * The reader's highlights and notes (src/margin.js) as a portable file, and
 * their sync between devices through a private GitHub gist.
 *
 * One paper's notes are a small JSON file:
 *
 *   { "about": "...", "version": 1, "paper": "arxiv:2301.00001", "title": "...",
 *     "notes": [ { id, anchor: { quote, prefix, suffix, file, line }, color?, note?, created, updated? } ],
 *     "deleted": { "<id>": "<when>" } }
 *
 * The paper key names the paper on every device: "arxiv:<id>" (no version, so
 * notes carry over to a revision), "github:<owner>/<repo>/<path>", or, for a
 * .tex file, "tex:<file name>" plus a hash of its \title when it has one.
 * Notes are anchored by the text they mark, not by a position, so they find
 * their place again in a revised paper (see margin.js).
 *
 * The reader's reading progress on the paper's results (src/progress.js) rides
 * along in the same record, as "progress": { "<result key>": { s, q, t } }, with
 * s the status (unread, skimmed, read, understood), q the "?" flag and t when it
 * was set. Results are keyed by their \label, so progress survives a revision.
 * Two copies are merged result by result: the later setting wins.
 *
 * The reader's changes to the dependency map (src/insight.js) ride along too,
 * as "map": { pos, pin, hide, link, view, note }, each keyed like progress (a result's
 * key, "cite:…" for a cited work, "eq:(3.4)" for a numbered equation; a link
 * is "<from> > <to>", an arrow from the result used to the one using it):
 *   pos:  { key: { x, y, t } }       where the reader dragged it (no x: back in place)
 *   pin:  { key: { d, t } }          pinned: d 'self', 'uses', 'usedBy', 'both' ('' unpinned)
 *   hide: { key: { h, t } }          hidden from the map (h false: shown again)
 *                                    (a Notation row's key, "m:<macro>" / "s:<symbol>": archived)
 *   link: { "a > b": { s, t } }      s 'add' (the reader's own arrow), 'del' (a link
 *                                    of the paper taken away) or '' (as the paper has it)
 *   view: { name: { p, s, x, o, t } } a pin set: p the map's pins { key: d } (null: deleted),
 *                                    s pinned Notation rows, x ids of pinned passages,
 *                                    o the reading order (keys)
 *   note: { key: { n, o, t } }       a pin's one-line note n and place o in the reading
 *                                    order (any pinned thing: "m:…" a Notation row, "text:<id>" a passage)
 * Two copies are merged entry by entry, the later one winning, as for progress.
 *
 * Two copies of a paper's notes are merged by note id: of two versions of a
 * note the later one wins, and a deleted note stays deleted (the "deleted"
 * list remembers it), so nothing is lost when two devices edit at once.
 *
 * The gist holds every paper in one file, texglass-notes.json:
 *   { "about": "...", "version": 1, "papers": { "<key>": { title, notes, deleted } } }
 * It is created on the first sync, private, in the reader's own GitHub account.
 * No server of ours is involved: the browser (or VS Code) talks to
 * api.github.com with the reader's own token.
 *
 * Works in browsers, the VS Code extension host and Node 18+ (fetch).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TeXglassNotesSync = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const VERSION = 1;
  const GIST_FILE = 'texglass-notes.json';
  /** Slide decks: a file of their own in the same gist (see sync's opts.file). */
  const SLIDES_FILE = 'texglass-slides.json';
  /** The reader's handwriting font (src/handfont.js), also a file of its own: viewers from before it never read or write it. */
  const HANDFONT_FILE = 'texglass-handfont.json';
  const GIST_DESCRIPTION = 'TeXglass notes (highlights and notes made in TeXglass; unlisted)';
  const API = 'https://api.github.com';
  const KEEP_DELETED_DAYS = 180; // how long a deletion is remembered, so it reaches every device
  /** Paper keys of papers from private repositories begin with this. */
  const PRIVATE = 'private:';

  // --- naming a paper ----------------------------------------------------------------------

  /** A short, stable hash of a string (FNV-1a, 32 bits, as 8 hex digits). */
  function hash(s) {
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(16).padStart(8, '0');
  }

  /** The text of the first \title{...} in a LaTeX source, with spaces tidied, or ''. */
  function titleOf(source) {
    const s = String(source || '');
    const m = /\\title\s*(?:\[[^\]]*\]\s*)?\{/.exec(s);
    if (!m) return '';
    let depth = 1;
    let i = m.index + m[0].length;
    const start = i;
    for (; i < s.length && depth; i++) {
      if (s[i] === '\\') i++;
      else if (s[i] === '{') depth++;
      else if (s[i] === '}') depth--;
    }
    return s.slice(start, i - 1).replace(/%[^\n]*/g, '').replace(/\s+/g, ' ').trim();
  }

  /**
   * The key that names a paper on every device, or null when its notes should
   * not be kept (nothing open, the welcome page).
   *   { arxiv: '2301.00001v2' } -> 'arxiv:2301.00001'
   *   { github: 'owner/repo/path/main.tex' } -> 'github:owner/repo/path/main.tex'
   *   { github: …, private: true } -> 'private:github:owner/repo/path/main.tex' (a private
   *     repository: kept on this device, and synced only into an encrypted gist)
   *   { name: 'paper.tex', source } -> 'tex:paper.tex#<hash of its title>' (or 'tex:paper.tex')
   * A name like the web viewer's 'arXiv-2301.00001v2.tex' counts as arXiv too.
   */
  function paperKey(info) {
    const o = info || {};
    let id = o.arxiv || '';
    const name = String(o.name || '').split(/[\\/]/).pop();
    if (!id) {
      const m = /^arXiv-(.+)\.tex$/i.exec(name);
      if (m) id = m[1];
    }
    if (id) return 'arxiv:' + String(id).replace(/^arxiv:\s*/i, '').replace(/v\d+$/i, '').replace(/\//g, '-').toLowerCase();
    if (o.github) return (o.private ? PRIVATE : '') + 'github:' + String(o.github).replace(/^\/+/, '');
    if (!name || name === 'welcome.tex') return null;
    const title = titleOf(o.source);
    return 'tex:' + name + (title ? '#' + hash(title) : '');
  }

  // --- one paper's notes -------------------------------------------------------------------

  const isNote = (a) => a && typeof a.id === 'string' && a.anchor && typeof a.anchor === 'object';
  const when = (a) => Date.parse((a && (a.updated || a.created)) || '') || 0;
  const same = (a, b) => JSON.stringify(strip(a)) === JSON.stringify(strip(b));
  /**
   * Whether version b should replace a: the later one wins, and two different
   * versions stamped the same moment are settled the same way on every device,
   * so two devices never keep swapping them.
   */
  const newer = (b, a, time) => time(b) > time(a) || (time(b) === time(a) && JSON.stringify(b) > JSON.stringify(a));
  /** A note without its 'updated' stamp, for comparing contents. */
  function strip(a) {
    const o = Object.assign({}, a);
    delete o.updated;
    return o;
  }

  /** An empty record for a paper. */
  function empty(key, title) {
    return { paper: key || null, title: title || '', notes: [], deleted: {}, progress: {}, map: {} };
  }

  // --- reading progress --------------------------------------------------------------------

  const STATUSES = ['unread', 'skimmed', 'read', 'understood'];
  const isMark = (m) => m && typeof m === 'object' && STATUSES.includes(m.s || 'unread');

  /** A progress map with only well-formed entries. */
  function cleanProgress(p) {
    const out = {};
    if (!p || typeof p !== 'object' || Array.isArray(p)) return out;
    for (const [k, m] of Object.entries(p)) {
      if (!k || !isMark(m)) continue;
      const e = { s: m.s || 'unread' };
      if (m.q) e.q = true;
      if (m.t) e.t = String(m.t);
      out[k] = e;
    }
    return out;
  }

  /** Two progress maps merged result by result: the later setting wins. */
  function mergeProgress(a, b) {
    const out = cleanProgress(a);
    for (const [k, m] of Object.entries(cleanProgress(b))) {
      const had = out[k];
      if (!had || newer(m, had, (x) => Date.parse(x.t || '') || 0)) out[k] = m;
    }
    return out;
  }

  /** Whether a record holds any reading progress worth keeping. */
  const hasProgress = (r) => !!(r && r.progress && Object.keys(r.progress).length);

  // --- the reader's changes to the dependency map ---------------------------------------------

  const PIN_DIRS = ['', 'self', 'uses', 'usedBy', 'both'];
  const LINK_STATES = ['', 'add', 'del'];
  const NOTE_MAX = 200; // a pin's note: one line
  /** Each part of the map's changes: how to clean one entry (null drops it). */
  const MAP_PARTS = {
    pos: (e) => (Number.isFinite(e.x) && Number.isFinite(e.y) ? { x: Math.round(e.x * 10) / 10, y: Math.round(e.y * 10) / 10 } : {}),
    pin: (e) => (PIN_DIRS.includes(e.d || '') ? { d: e.d || '' } : null),
    hide: (e) => ({ h: !!e.h }),
    link: (e, k) => (LINK_STATES.includes(e.s || '') && / > /.test(k) ? { s: e.s || '' } : null),
    // a pin set (a saved map): p the map's pins { key: d }, s the Notation tab's pinned rows,
    // x the ids of pinned passages (notes), o the reading order (keys); { p: null } once deleted
    view: (e) => {
      if (!e.p || typeof e.p !== 'object' || Array.isArray(e.p)) return { p: null };
      const p = {};
      for (const [k, d] of Object.entries(e.p)) if (k && PIN_DIRS.includes(d) && d) p[k] = d;
      const out = { p };
      for (const f of ['s', 'x', 'o']) {
        if (Array.isArray(e[f])) out[f] = Array.from(new Set(e[f].filter((k) => typeof k === 'string' && k && k.length <= 300))).slice(0, 500);
      }
      return out;
    },
    // a pin's place in the reading order (o) and its one-line note (n)
    note: (e) => {
      const n = typeof e.n === 'string' ? e.n.replace(/\s+/g, ' ').trim().slice(0, NOTE_MAX) : '';
      return { n, o: Number.isFinite(e.o) ? e.o : null };
    },
  };

  /**
   * Whether map entry e should replace had: the later one wins. On the same
   * moment a deleted pin set ({ p: null }) wins, as a deleted note does, so a
   * set removed on one device never comes back; other ties go by content.
   */
  function laterEntry(part, e, had) {
    const time = (x) => Date.parse(x.t || '') || 0;
    if (part === 'view' && time(e) === time(had) && (e.p === null) !== (had.p === null)) return e.p === null;
    return newer(e, had, time);
  }

  /** The map's changes with only well-formed entries: { pos, pin, hide, link, view, note }, parts left out when empty. */
  function cleanMap(m) {
    const out = {};
    if (!m || typeof m !== 'object' || Array.isArray(m)) return out;
    for (const [part, clean] of Object.entries(MAP_PARTS)) {
      const src = m[part];
      if (!src || typeof src !== 'object' || Array.isArray(src)) continue;
      const kept = {};
      for (const [k, e] of Object.entries(src)) {
        if (!k || !e || typeof e !== 'object') continue;
        const c = clean(e, k);
        if (!c) continue;
        if (e.t) c.t = String(e.t);
        kept[k] = c;
      }
      if (Object.keys(kept).length) out[part] = kept;
    }
    return out;
  }

  /** Two copies of the map's changes merged entry by entry: the later one wins. */
  function mergeMap(a, b) {
    const out = cleanMap(a);
    const other = cleanMap(b);
    for (const part of Object.keys(MAP_PARTS)) {
      if (!other[part]) continue;
      const into = out[part] || (out[part] = {});
      for (const [k, e] of Object.entries(other[part])) {
        const had = into[k];
        if (!had || laterEntry(part, e, had)) into[k] = e;
      }
    }
    return out;
  }

  /** Whether a record holds changes to the map worth keeping. */
  const hasMap = (r) => !!(r && r.map && Object.keys(cleanMap(r.map)).length);
  /** Whether a record holds anything worth keeping: notes, deletions, progress or map changes. */
  const isEmpty = (r) => !r || (!(r.notes || []).length && !Object.keys(r.deleted || {}).length && !hasProgress(r) && !hasMap(r));

  /**
   * After the reader changed the notes (margin.js save(list)): the paper's new
   * record. Notes that are new or changed get updated = now; notes that went
   * away are remembered as deleted.
   */
  function track(record, list, now) {
    const t = (now || new Date()).toISOString();
    const prev = new Map(((record && record.notes) || []).map((a) => [a.id, a]));
    const deleted = Object.assign({}, (record && record.deleted) || {});
    const notes = [];
    for (const a of (list || []).filter(isNote)) {
      const old = prev.get(a.id);
      prev.delete(a.id);
      if (old && same(old, a)) notes.push(Object.assign({}, a, old.updated ? { updated: old.updated } : {}));
      else notes.push(Object.assign({}, a, { updated: t }));
      delete deleted[a.id];
    }
    for (const [id, a] of prev) {
      // ticks of the hypothesis checker are not the margin's to remove (see setCheck)
      if (isCheck(a)) notes.push(a);
      else deleted[id] = t;
    }
    return Object.assign({}, record || empty(), { notes, deleted });
  }

  /** A tick of the hypothesis checker (src/hypotheses.js), kept with the notes so it syncs with them. */
  const isCheck = (a) => !!(a && a.kind === 'check');

  /**
   * The paper's record with one hypothesis ticked (on) or unticked. A tick is
   * a note { id, kind: 'check', anchor: { result, quote, at }, created }: the
   * margin leaves it alone, and it merges and syncs like any note. `info`:
   * { result, text, at } from the checker, to read the file by.
   */
  function setCheck(record, id, on, info, now) {
    const t = (now || new Date()).toISOString();
    const r = Object.assign({}, record || empty());
    const notes = (r.notes || []).filter((a) => a.id !== id);
    const deleted = Object.assign({}, r.deleted || {});
    const had = (r.notes || []).some((a) => a.id === id);
    if (on) {
      const i = info || {};
      notes.push({ id, kind: 'check', anchor: { result: String(i.result || ''), quote: String(i.text || '').slice(0, 300), at: String(i.at || '') }, created: t, updated: t });
      delete deleted[id];
    } else if (had) deleted[id] = t;
    return Object.assign(r, { notes, deleted });
  }

  /** The ids of the ticks in a record (or a list of notes). */
  function checks(record) {
    const list = Array.isArray(record) ? record : (record && record.notes) || [];
    return new Set(list.filter(isCheck).map((a) => a.id));
  }

  // --- clearing --------------------------------------------------------------------------------

  /** What can be cleared: the margin's notes, the reader's pins and map, their progress. */
  const CLEAR_PARTS = ['notes', 'pins', 'progress'];

  /** Whether a key names a paper (the gist also keeps the saved-papers list, "library"). */
  const isPaperKey = (k) => /^(private:)?(arxiv|github|tex):/.test(String(k || ''));

  /** A map entry put back as if the reader had never touched it. */
  const NEUTRAL = {
    pos: () => ({}),
    pin: () => ({ d: '' }),
    hide: () => ({ h: false }),
    link: () => ({ s: '' }),
    view: () => ({ p: null }),
    note: () => ({ n: '', o: null }),
  };

  /**
   * The record with what the reader made cleared (Settings → Clear notes):
   *   parts.notes     highlights, notes, handwritten notes and pinned passages
   *   parts.pins      pins, pin sets, the reading order and pin notes, and every
   *                   other change to the dependency map (pinned passages are
   *                   unpinned, their highlight stays unless notes go too)
   *   parts.progress  reading progress and ticked hypotheses
   * (all three when parts is left out). Nothing is simply dropped: notes are
   * remembered as deleted and map and progress entries are set back to "as the
   * paper has it", stamped now, so the clearing wins every merge and reaches every
   * device through sync, also ones on an older TeXglass. Anything changed after
   * `now` (it came from another device meanwhile) is left alone.
   */
  function clear(record, parts, now) {
    const want = (p) => !parts || !!parts[p];
    const d = now || new Date();
    const t = d.toISOString();
    const at = d.getTime();
    const r = Object.assign(empty(), record || {});
    const newer = (e) => (Date.parse((e && e.t) || '') || 0) > at;
    const deleted = Object.assign({}, r.deleted || {});
    const notes = [];
    for (const a of (r.notes || []).filter(isNote)) {
      const gone = isCheck(a) ? want('progress') : want('notes');
      if (when(a) > at) notes.push(a);
      else if (gone) deleted[a.id] = t;
      else if (a.pin && want('pins')) {
        const b = Object.assign({}, a, { updated: t });
        delete b.pin;
        notes.push(b);
      } else notes.push(a);
    }
    let progress = cleanProgress(r.progress);
    if (want('progress')) {
      const out = {};
      for (const [k, m] of Object.entries(progress)) out[k] = newer(m) ? m : { s: 'unread', t };
      progress = out;
    }
    let map = cleanMap(r.map);
    if (want('pins')) {
      const out = {};
      for (const [part, entries] of Object.entries(map)) {
        out[part] = {};
        for (const [k, e] of Object.entries(entries)) out[part][k] = newer(e) ? e : Object.assign(NEUTRAL[part](), { t });
      }
      map = out;
    }
    return Object.assign(r, { notes, deleted, progress, map });
  }

  /**
   * How much the reader made on a paper, to say what clearing takes away:
   * { notes, pins, sets, progress, checks, map } (map: results moved, hidden or linked on the map).
   */
  function counts(record) {
    const r = record || {};
    const list = (r.notes || []).filter(isNote);
    const map = cleanMap(r.map);
    const textPins = list.filter((a) => a.pin && !isCheck(a)).length;
    return {
      notes: list.filter((a) => !isCheck(a)).length,
      pins: Object.values(map.pin || {}).filter((e) => e.d).length + textPins,
      sets: Object.values(map.view || {}).filter((e) => e.p).length,
      progress: Object.values(cleanProgress(r.progress)).filter((m) => m.s !== 'unread' || m.q).length,
      checks: list.filter(isCheck).length,
      map: ['pos', 'hide', 'link'].reduce((n, part) => n + Object.values(map[part] || {}).filter((e) => !neutral(part, e)).length, 0),
    };
  }

  /** Whether a map entry is "as the paper has it". */
  const neutral = (part, e) => JSON.stringify(Object.assign({}, e, { t: undefined })) === JSON.stringify(NEUTRAL[part]());

  /**
   * Whether a record holds nothing the reader would see: no notes, and its map
   * and progress only "as the paper has it" (left by clearing). Its deletions
   * still matter to sync, but a file of it is not worth keeping.
   */
  function isBlank(r) {
    if (!r || (r.notes || []).some(isNote)) return false;
    const c = counts(r);
    if (c.progress) return false;
    const map = cleanMap(r.map);
    return Object.entries(map).every(([part, entries]) => Object.values(entries).every((e) => neutral(part, e)));
  }

  /** Forget deletions older than KEEP_DELETED_DAYS. */
  function prune(deleted, now) {
    const limit = (now ? now.getTime() : Date.now()) - KEEP_DELETED_DAYS * 864e5;
    const out = {};
    for (const [id, t] of Object.entries(deleted || {})) if ((Date.parse(t) || 0) >= limit) out[id] = t;
    return out;
  }

  /**
   * Two records of the same paper merged by note id: the later version of a
   * note wins, and a note deleted after its last change stays deleted.
   */
  function merge(a, b, now) {
    a = a || empty();
    b = b || empty();
    const paper = a.paper || b.paper || null;
    const deleted = Object.assign({}, a.deleted);
    for (const [id, t] of Object.entries(b.deleted || {})) {
      if (!deleted[id] || Date.parse(t) > Date.parse(deleted[id])) deleted[id] = t;
    }
    const byId = new Map();
    const order = [];
    for (const n of [...(a.notes || []), ...(b.notes || [])].filter(isNote)) {
      const had = byId.get(n.id);
      if (!had) order.push(n.id);
      if (!had || newer(n, had, when)) byId.set(n.id, n);
    }
    const notes = [];
    for (const id of order) {
      const n = byId.get(id);
      const gone = deleted[id];
      if (gone && (Date.parse(gone) || 0) >= when(n)) continue;
      if (gone) delete deleted[id]; // changed again after it was deleted elsewhere: keep it
      notes.push(n);
    }
    return {
      paper,
      title: a.title || b.title || '',
      notes,
      // A device can keep a stale bookmark indefinitely. Without a record of
      // which devices saw each deletion, expiring it would bring the bookmark back.
      deleted: paper === 'library' ? deleted : prune(deleted, now),
      progress: mergeProgress(a.progress, b.progress),
      map: mergeMap(a.map, b.map),
    };
  }

  /** Whether two records hold the same notes and deletions. */
  function equal(a, b) {
    const norm = (r) => JSON.stringify({
      notes: ((r && r.notes) || []).slice().sort((x, y) => (x.id < y.id ? -1 : 1)),
      deleted: Object.entries((r && r.deleted) || {}).sort((x, y) => (x[0] < y[0] ? -1 : 1)),
      progress: Object.entries(cleanProgress(r && r.progress)).sort((x, y) => (x[0] < y[0] ? -1 : 1)),
      map: sortedMap(r && r.map),
    });
    return norm(a) === norm(b);
  }

  /** The map's changes as sorted entries, for comparing. */
  function sortedMap(m) {
    const c = cleanMap(m);
    return Object.keys(c).sort().map((part) => [part, Object.entries(c[part]).sort((x, y) => (x[0] < y[0] ? -1 : 1))]);
  }

  // --- the file ----------------------------------------------------------------------------

  /** The JSON text of one paper's notes, for export (and VS Code's paper.texglass.json). */
  function toFile(record, about) {
    const r = record || empty();
    const out = {
      about: about || 'Highlights and notes made in TeXglass, anchored to the text of the paper. Import this file in TeXglass to see them again.',
      version: VERSION,
      paper: r.paper || undefined,
      title: r.title || undefined,
      notes: r.notes || [],
    };
    if (r.deleted && Object.keys(r.deleted).length) out.deleted = r.deleted;
    if (hasProgress(r)) out.progress = cleanProgress(r.progress);
    if (hasMap(r)) out.map = cleanMap(r.map);
    return JSON.stringify(out, null, 2) + '\n';
  }

  /**
   * The papers in a notes file's text: { key: record }. Reads one paper's file
   * (the key is its "paper", or `fallbackKey`), a bare list of notes, and the
   * gist's file with many papers. Throws on text that is not a notes file.
   */
  function parseFile(text, fallbackKey) {
    const data = JSON.parse(text);
    const out = {};
    const one = (key, d) => {
      const notes = (Array.isArray(d) ? d : (d && Array.isArray(d.notes) ? d.notes : [])).filter(isNote);
      const deleted = d && !Array.isArray(d) && d.deleted && typeof d.deleted === 'object' ? Object.assign({}, d.deleted) : {};
      const title = d && !Array.isArray(d) && typeof d.title === 'string' ? d.title : '';
      const progress = d && !Array.isArray(d) ? cleanProgress(d.progress) : {};
      const map = d && !Array.isArray(d) ? cleanMap(d.map) : {};
      return { paper: key || null, title, notes, deleted, progress, map };
    };
    if (data && !Array.isArray(data) && data.papers && typeof data.papers === 'object') {
      for (const [k, d] of Object.entries(data.papers)) out[k] = one(k, d);
      return out;
    }
    if (Array.isArray(data) || (data && (Array.isArray(data.notes) || (data.progress && typeof data.progress === 'object') || (data.map && typeof data.map === 'object')))) {
      const key = (!Array.isArray(data) && typeof data.paper === 'string' && data.paper) || fallbackKey || '';
      out[key] = one(key || null, data);
      return out;
    }
    throw new Error('This is not a TeXglass notes file.');
  }

  /** The gist's file text for many papers. Papers with neither notes nor deletions are left out. */
  function toStore(papers) {
    const out = {};
    for (const k of Object.keys(papers || {}).sort()) {
      const r = papers[k];
      if (isEmpty(r)) continue;
      out[k] = { title: r.title || undefined, notes: r.notes || [] };
      if (Object.keys(r.deleted || {}).length) out[k].deleted = r.deleted;
      if (hasProgress(r)) out[k].progress = cleanProgress(r.progress);
      if (hasMap(r)) out[k].map = cleanMap(r.map);
    }
    return JSON.stringify({
      about: 'Highlights and notes made in TeXglass, by paper. Kept here by TeXglass to sync them between your devices.',
      version: VERSION,
      papers: out,
    }, null, 1) + '\n';
  }

  // --- private papers ------------------------------------------------------------------------

  /** Whether a paper key names a paper from a private repository. */
  const isPrivateKey = (k) => String(k || '').startsWith(PRIVATE);
  /** Whether a note (a bookmark, a collected item, a slide deck…) is about a private paper. */
  const aboutPrivate = (n) => {
    if (!n) return false;
    if (String(n.id || '').split('|').some(isPrivateKey)) return true;
    const a = n.anchor;
    return !!(a && typeof a === 'object' && Object.values(a).some((v) => typeof v === 'string' && isPrivateKey(v)));
  };
  /**
   * The papers with nothing about private papers left in them: their records,
   * and entries of the lists (bookmarks, collections, slide decks) that name
   * one. What goes to a gist that is not encrypted.
   */
  function privateList(record) {
    return Object.assign({}, record, {
      notes: (record.notes || []).filter(aboutPrivate),
      deleted: Object.fromEntries(Object.entries(record.deleted || {}).filter(([id]) => id.split('|').some(isPrivateKey))),
    });
  }
  function withoutPrivate(papers) {
    const out = {};
    for (const [k, r] of Object.entries(papers || {})) {
      if (isPrivateKey(k) || !r) continue;
      const notes = (r.notes || []).filter((n) => !aboutPrivate(n));
      const deleted = {};
      for (const [id, t] of Object.entries(r.deleted || {})) if (!String(id).split('|').some(isPrivateKey)) deleted[id] = t;
      out[k] = Object.assign({}, r, { notes, deleted });
    }
    return out;
  }

  /**
   * Notes that stay on this device: scratch pad boards kept as notes (`board`,
   * src/margin.js). Viewers from before them would show one as an empty note,
   * and saving or clearing that would delete it everywhere, so they are left
   * out of what goes to the gist (plain or encrypted); a merge keeps the copy
   * here, as a note missing from the gist is not a deleted one.
   */
  const localOnly = (n) => !!(n && n.board);
  function withoutLocalOnly(papers) {
    const out = {};
    for (const [k, r] of Object.entries(papers || {})) {
      out[k] = r && (r.notes || []).some(localOnly) ? Object.assign({}, r, { notes: r.notes.filter((n) => !localOnly(n)) }) : r;
    }
    return out;
  }
  /** The papers as they go to the gist: without notes that stay here, and in a plain gist without private papers. */
  const forGist = (papers, encrypted) => (encrypted ? withoutLocalOnly(papers) : withoutPrivate(withoutLocalOnly(papers)));

  // --- end-to-end encryption -----------------------------------------------------------------
  // With encryption on, each file of the gist (texglass-notes.json, texglass-slides.json)
  // is kept as <name>.encrypted.json instead:
  //   { "about": "...", "texglass": "encrypted", "version": 1,
  //     "kdf": { "name": "PBKDF2", "hash": "SHA-256", "iterations": 600000, "salt": "<base64>" },
  //     "cipher": "AES-GCM", "iv": "<base64>", "data": "<base64>" }
  // data is the plain file's text, encrypted with AES-GCM (256 bits) under a key
  // derived from the reader's passphrase (PBKDF2-SHA-256); the file's name is
  // bound in as additional data, so files cannot be swapped. GitHub, and anyone
  // with the token, sees only this. An encrypted gist holds no plain
  // texglass-notes.json, so an older TeXglass does not find it (it makes a plain
  // gist of its own, which the next sync of a newer one takes in and deletes).
  // Turning encryption off leaves { ..., "off": true } in texglass-notes.encrypted.json,
  // sealed with the key, so devices that hold the key stop encrypting only when
  // the reader really turned it off (someone with just the token cannot), and keeps
  // everything, private papers included, in texglass-archive.encrypted.json.
  // A device remembers the derived key (a "lock" { key, salt, iterations }), never the passphrase.

  const ENCRYPTED = 'encrypted';
  const KDF_ITERATIONS = 600000; // OWASP's advice for PBKDF2-HMAC-SHA256 (2023)
  const KDF_MAX = 10000000;
  const encryptedName = (file) => String(file || GIST_FILE).replace(/\.json$/, '') + '.encrypted.json';
  /** Where turning encryption off keeps, encrypted, everything the gist held (private papers included). */
  const ARCHIVE_FILE = 'texglass-archive.encrypted.json';
  /** Left in the plain gist the notes moved out of when encryption was turned on: it is no longer where notes go. */
  const MOVED_FILE = 'texglass-moved.json';
  const PENDING_FILE = 'texglass-pending.json';
  // In the encrypted gist: ids of old gists cleanup kept for the reader's own
  // files, whose history on GitHub still shows notes. Only ids, no notes.
  const RETAINED_FILE = 'texglass-retained.json';
  const safeGistId = (s) => typeof s === 'string' && /^[a-z0-9_-]{1,64}$/i.test(s);
  const archiveName = (name) => name === ARCHIVE_FILE || /^texglass-archive\.[0-9]+\.encrypted\.json$/.test(name);

  function webcrypto() {
    const g = typeof globalThis !== 'undefined' ? globalThis : self;
    if (g.crypto && g.crypto.subtle) return g.crypto;
    try {
      // Node 18 has it only under require('crypto')
      if (typeof require === 'function') {
        const w = require('crypto').webcrypto;
        if (w && w.subtle) return w;
      }
    } catch (e) { /* not Node */ }
    throw new Error('This browser cannot encrypt here (it needs a secure https page).');
  }
  /** Whether this browser can encrypt (WebCrypto, which needs https). */
  function canEncrypt() {
    try { return !!webcrypto(); } catch (e) { return false; }
  }

  function toB64(bytes) {
    const u = new Uint8Array(bytes);
    let s = '';
    for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
    return btoa(s);
  }
  function fromB64(text) {
    const s = atob(String(text || ''));
    const u = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
    return u;
  }

  /** An error saying the gist is encrypted and this device cannot open it: locked is 'needed', 'changed' or 'wrong'. */
  const lockedError = (locked, msg) => Object.assign(new Error(msg), { locked });

  /**
   * A lock (the key to the reader's notes) from their passphrase. kdf: the
   * envelope's, to open notes encrypted elsewhere; left out, a new salt (turning
   * encryption on). extractable: the key can be exported (VS Code keeps it in its
   * SecretStorage); browsers keep a key that cannot be read out.
   */
  async function deriveLock(passphrase, kdf, extractable) {
    const c = webcrypto();
    const salt = kdf && kdf.salt ? String(kdf.salt) : toB64(c.getRandomValues(new Uint8Array(16)));
    const iterations = kdf && kdf.iterations ? Number(kdf.iterations) : KDF_ITERATIONS;
    if (!(iterations >= KDF_ITERATIONS && iterations <= KDF_MAX)) throw new Error('The encrypted notes ask for an unsafe key setting, so TeXglass did not use them.');
    const base = await c.subtle.importKey('raw', new TextEncoder().encode(String(passphrase).normalize('NFC')), 'PBKDF2', false, ['deriveKey']);
    const key = await c.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: fromB64(salt), iterations }, base,
      { name: 'AES-GCM', length: 256 }, !!extractable, ['encrypt', 'decrypt']);
    return { key, salt, iterations };
  }
  /** A lock as JSON-able data (only for an extractable key): { raw, salt, iterations }. */
  async function exportLock(lock) {
    const raw = await webcrypto().subtle.exportKey('raw', lock.key);
    return { raw: toB64(raw), salt: lock.salt, iterations: lock.iterations };
  }
  /** A lock from exportLock's data, or null when it is not one. */
  async function importLock(data) {
    if (!data || typeof data.raw !== 'string' || typeof data.salt !== 'string') return null;
    const key = await webcrypto().subtle.importKey('raw', fromB64(data.raw), { name: 'AES-GCM' }, true, ['encrypt', 'decrypt']);
    return { key, salt: data.salt, iterations: Number(data.iterations) || KDF_ITERATIONS };
  }

  const aad = (file, off) => new TextEncoder().encode('texglass:' + (file || GIST_FILE) + (off ? ':off' : ''));

  /** The encrypted file's text for `text`, the plain file `file` (off: the "encryption turned off" marker). */
  async function seal(lock, text, file, off) {
    const c = webcrypto();
    const iv = c.getRandomValues(new Uint8Array(12));
    const data = await c.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad(file, off) }, lock.key, new TextEncoder().encode(text));
    const out = {
      about: off
        ? 'TeXglass notes are no longer encrypted: they are in ' + (file || GIST_FILE) + ' again.'
        : 'Highlights and notes made in TeXglass, end-to-end encrypted with your passphrase. Open them in TeXglass.',
      texglass: ENCRYPTED,
      version: 1,
      kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: lock.iterations, salt: lock.salt },
      cipher: 'AES-GCM',
    };
    if (off) out.off = true;
    out.iv = toB64(iv);
    out.data = toB64(data);
    return JSON.stringify(out, null, 1) + '\n';
  }

  /** The encrypted file in a text, or null when it is not one. */
  function envelopeOf(text) {
    let d;
    try { d = JSON.parse(text); } catch (e) { return null; }
    if (!d || d.texglass !== ENCRYPTED || !d.kdf || typeof d.kdf.salt !== 'string' || typeof d.iv !== 'string' || typeof d.data !== 'string') return null;
    return d;
  }

  /** The plain text inside an envelope; throws (locked 'wrong') when the lock does not open it. */
  async function unseal(lock, env, file) {
    try {
      const plain = await webcrypto().subtle.decrypt({ name: 'AES-GCM', iv: fromB64(env.iv), additionalData: aad(file, env.off) }, lock.key, fromB64(env.data));
      return new TextDecoder().decode(plain);
    } catch (e) {
      throw lockedError('wrong', 'The key kept on this device does not open your encrypted notes. Enter your passphrase again.');
    }
  }

  /** What removing the old plain copies did, in words (removeStrays' result). */
  function cleanupSummary(r) {
    const n = (k, one, many) => (k === 1 ? one : many.replace('#', k));
    const out = [];
    out.push(r.removed ? n(r.removed, 'Deleted 1 old copy.', 'Deleted # old copies.') : 'No old copy was deleted.');
    if (r.retained) {
      out.push(n(r.retained, '1 old gist also holds files of your own, so it was kept with TeXglass’s files taken out. Its history on GitHub still shows your notes: delete that gist on GitHub to remove them.',
        '# old gists also hold files of your own, so they were kept with TeXglass’s files taken out. Their history on GitHub still shows your notes: delete those gists on GitHub to remove them.'));
    }
    if (r.kept) out.push(n(r.kept, '1 was written to meanwhile and is kept: a device may still use it. Try again later.', '# were written to meanwhile and are kept: a device may still use them. Try again later.'));
    return out.join(' ');
  }

  // --- the gist ----------------------------------------------------------------------------

  /**
   * An unlisted gist holding texglass-notes.json, reached with the reader's token
   * (a GitHub token allowed to use gists). opts.fetch replaces fetch (tests);
   * opts.gistId: the gist found before, to skip looking for it; opts.lock: the
   * key to the reader's encrypted notes kept on this device (deriveLock), if any;
   * opts.sweep: while encrypted, look for plain notes gists (the old one, or one
   * an older TeXglass made) and take their notes in (once per sync session);
   * opts.verify: before writing in plain text to the remembered gist, check that
   * the notes have not moved to an encrypted gist (once per sync session).
   *
   * Whether the gist is encrypted is the gist's own state, read on every read:
   * a device without the lock gets an error with locked 'needed' (or 'changed'
   * when its lock is for another passphrase) and writes nothing. A device with
   * a lock keeps encrypting, also when the encrypted file went missing, until
   * it reads the sealed "turned off" marker (then turnedOff() is true and the
   * device should forget its lock). Papers from private repositories go to the
   * gist only while it is encrypted.
   */
  function gist(token, opts) {
    const o = opts || {};
    const doFetch = o.fetch || (typeof fetch === 'function' ? fetch.bind(typeof self !== 'undefined' ? self : globalThis) : null);
    let id = o.gistId || null;
    let lock = o.lock || null;
    let mode = null; // 'encrypted' or 'plain', once read
    let off = false; // the reader turned encryption off (read with the lock)
    let swept = !o.sweep;
    let verified = !o.verify; // a remembered gist id was checked to still be where notes go
    let strays = []; // plain gists with TeXglass notes beside the encrypted one (taken in, kept until removeStrays)
    const retainedIds = []; // gists kept for the reader's own files after TeXglass's were taken out: history still readable
    const mustWrite = new Set(); // files whose stored form is out of date (plain text in an encrypted gist)
    const plainThere = new Set(); // plain files the encrypted gist holds (removed on the next write)

    async function call(method, path, body) {
      let res;
      try {
        res = await doFetch(API + path, {
          method,
          headers: Object.assign({
            Accept: 'application/vnd.github+json',
            Authorization: 'Bearer ' + token,
            'X-GitHub-Api-Version': '2022-11-28',
          }, body ? { 'Content-Type': 'application/json' } : {}),
          body: body ? JSON.stringify(body) : undefined,
          cache: 'no-store',
        });
      } catch (e) {
        throw new Error('Could not reach GitHub. Check your connection.');
      }
      if (res.status === 401) throw Object.assign(new Error('GitHub did not accept the token. Sign in again.'), { auth: true });
      if (res.status === 403 || res.status === 404) {
        const err = new Error(path.startsWith('/gists/') && res.status === 404
          ? 'The notes gist is gone.'
          : 'GitHub refused (' + res.status + '). The token needs permission to use gists.');
        err.status = res.status;
        if (res.status === 403) err.auth = true;
        throw err;
      }
      if (!res.ok) throw new Error('GitHub answered ' + res.status + '.');
      return res.status === 204 ? null : res.json();
    }

    const ENC_NOTES = encryptedName(GIST_FILE);
    const FILES = [GIST_FILE, SLIDES_FILE, HANDFONT_FILE];
    const ours = (name) => archiveName(name) || name === MOVED_FILE || name === PENDING_FILE || name === RETAINED_FILE || FILES.some((f) => name === f || name === encryptedName(f));
    const isStray = (g) => !!(g && g.files && !g.files[ENC_NOTES] && FILES.some((f) => g.files[f]));

    // --- finding the gist and reading its files ------------------------------

    /** The files a new gist starts with. An encrypted one has no plain file: an older TeXglass does not find it. */
    async function firstFiles() {
      if (!lock) return { [GIST_FILE]: { content: toStore({}) } };
      return { [ENC_NOTES]: { content: await seal(lock, toStore({}), GIST_FILE) } };
    }

    /** Every gist of the reader's (the first 1000), as GitHub lists them. */
    async function listAll() {
      const out = [];
      for (let page = 1; page <= 10; page++) {
        const list = await call('GET', '/gists?per_page=100&page=' + page);
        out.push(...(list || []));
        if (!list || list.length < 100) break;
      }
      return out;
    }

    /**
     * The id of the notes gist: found among the reader's gists (one with
     * encrypted notes first), or made now.
     */
    async function find() {
      if (id) return id;
      const all = await listAll();
      const live = all.filter((g) => g.files && !g.files[MOVED_FILE] && !g.files[PENDING_FILE]);
      const encrypted = live.find((g) => g.files[ENC_NOTES]);
      if (encrypted) return (id = encrypted.id);
      // A crash after marking the source but before clearing the destination's
      // pending marker must not make the new vault undiscoverable.
      for (const candidate of all.filter((g) => g.files?.[PENDING_FILE] && !g.files[MOVED_FILE])) {
        const full = await call('GET', '/gists/' + candidate.id);
        if (await pendingConfirmed(full)) return (id = full.id);
      }
      const plain = live.find((g) => g.files[GIST_FILE]);
      if (all.some((g) => g.files?.[MOVED_FILE])) throw movedError();
      if (plain) return (id = plain.id);
      const made = await call('POST', '/gists', { description: GIST_DESCRIPTION, public: false, files: await firstFiles() });
      return (id = made.id);
    }

    let isPublic = null;
    /** The text of a file of a gist (or of one of its past versions), or '' when there is no such file. Throws when it cannot be read. */
    async function fileText(g, name) {
      const f = g && g.files && g.files[name];
      if (!f) return '';
      if (f.truncated) {
        if (!f.raw_url) throw new Error('GitHub did not provide the complete ' + name + '.');
        let res;
        try {
          // No Authorization header: gist.githubusercontent.com refuses the CORS
          // preflight a custom header needs (403), so the browser would fail the
          // fetch outright. The raw URL of an unlisted gist needs no token.
          res = await doFetch(f.raw_url, { cache: 'no-store' });
        } catch (e) {
          throw new Error('Could not reach GitHub. Check your connection.');
        }
        if (!res.ok) throw new Error('GitHub answered ' + res.status + ' for ' + name + '.');
        return res.text();
      }
      return f.content || '';
    }
    /** The papers of a plain file. strict: a file that is there but cannot be read throws (a missing one is empty). */
    async function plainPapers(g, file, strict) {
      const name = file || GIST_FILE;
      if (!(g && g.files && g.files[name])) return {};
      let text;
      try {
        text = await fileText(g, name);
      } catch (e) {
        // never take a failed download for an empty file: a write would then drop what is there
        throw new Error('Could not read ' + name + ' in your gist (' + e.message + '), so nothing was changed.');
      }
      try {
        return parseFile(text);
      } catch (e) {
        if (!strict) return {};
        throw new Error('Could not read ' + name + ' in your gist (it is not a notes file), so nothing was changed.');
      }
    }

    /**
     * Whether the gist (as GitHub answered it) is to be read and written
     * encrypted. Throws (locked) when it is encrypted and this device cannot open it.
     */
    async function modeOf(g) {
      off = false;
      const env = envelopeOf(await fileText(g, ENC_NOTES));
      if (!env) {
        if (g.files?.[ENC_NOTES]) throw new Error('Could not read the encrypted notes file. Nothing was written.');
        return lock ? 'encrypted' : 'plain';
      }
      if (env.off) {
        if (!lock) return 'plain';
        if (env.kdf.salt === lock.salt) {
          try {
            await unseal(lock, env, GIST_FILE);
            off = true;
            return 'plain';
          } catch (e) { /* not sealed with this key: not the reader's doing */ }
        }
        throw lockedError('changed', 'Encryption of your synced notes was turned off with another passphrase. Turn encryption off on this device too, or enter the passphrase in use.');
      }
      if (!lock) throw lockedError('needed', 'Your synced notes are encrypted. Enter your passphrase to sync them on this device.');
      if (env.kdf.salt !== lock.salt) throw lockedError('changed', 'Your synced notes are now encrypted with another passphrase. Enter it to go on syncing on this device.');
      return 'encrypted';
    }

    /**
     * The papers in a gist (or one of its past versions) as GitHub answered it.
     * lenient: a past version that cannot be opened counts as empty.
     * strict: a file that is there but cannot be read throws (before changing anything).
     */
    async function papersOf(g, file, lenient, strict) {
      const f = file || GIST_FILE;
      const plain = await plainPapers(g, f, strict);
      if (mode !== 'encrypted') return plain;
      let papers = {};
      const env = envelopeOf(await fileText(g, encryptedName(f)));
      if (strict && g.files && g.files[encryptedName(f)] && !env) throw new Error('Could not read ' + encryptedName(f) + ' in your gist, so nothing was changed.');
      if (env && !env.off) {
        try {
          if (env.kdf.salt !== lock.salt) throw lockedError('changed', 'Your synced notes are now encrypted with another passphrase. Enter it to go on syncing on this device.');
          papers = parseFile(await unseal(lock, env, f));
        } catch (e) {
          if (lenient) return {};
          throw e;
        }
      }
      if (lenient) return papers;
      if (!env || env.off) mustWrite.add(f);
      // plain text in an encrypted gist (written by hand, or by a client from before the change): taken in, and removed on the next write
      if (g.files && g.files[f]) { plainThere.add(f); mustWrite.add(f); }
      for (const [k, r] of Object.entries(plain)) papers[k] = merge(papers[k], Object.assign({}, r, { paper: k }));
      return papers;
    }
    const versionOf = (g) => (g && Array.isArray(g.history) && g.history[0] && g.history[0].version) || null;
    // the version of the gist the last read() saw: a write checks nobody wrote in between
    let seen = null;

    /** The gist as GitHub has it now (found again if it was deleted). */
    async function fetchRememberedGist() {
      try {
        return await call('GET', '/gists/' + (await find()));
      } catch (e) {
        if (e.status !== 404 || !id) throw e;
        id = null; // deleted on GitHub: look again (or make a new one)
        return call('GET', '/gists/' + (await find()));
      }
    }

    const movedError = () => new Error('Your notes moved to an encrypted gist that TeXglass cannot find now, so nothing was written. Try again later.');

    async function markerOf(g, name) {
      const text = await fileText(g, name);
      try { return JSON.parse(text); } catch (e) { return null; }
    }

    async function pendingConfirmed(g) {
      const pending = await markerOf(g, PENDING_FILE);
      if (!safeGistId(pending?.source)) return false;
      let source;
      try { source = await call('GET', '/gists/' + pending.source); }
      catch (e) { if (e.status === 404) return false; throw e; }
      return (await markerOf(source, MOVED_FILE))?.destination === g.id;
    }

    // Follow rotation before looking at vault mode or trying a key. In particular,
    // a valid old key must never make a moved encrypted vault writable.
    async function fetchGist() {
      let g = await fetchRememberedGist();
      const visited = new Set();
      while (g.files && g.files[MOVED_FILE]) {
        if (visited.has(g.id) || visited.size >= 20) throw movedError();
        visited.add(g.id);
        const next = (await markerOf(g, MOVED_FILE))?.destination;
        if (!safeGistId(next)) return verify(g); // legacy moved marker has no destination
        try { g = await call('GET', '/gists/' + next); }
        catch (e) { if (e.status !== 404) throw e; throw movedError(); }
        id = g.id;
      }
      if (g.files?.[PENDING_FILE] && !await pendingConfirmed(g)) throw movedError();
      return g;
    }

    /**
     * Before anything is written in plain text to a remembered gist: is it still
     * where notes go? Another device may have moved them into an encrypted gist.
     * Resolves to the gist to use (maybe another one); throws rather than write
     * where it cannot tell.
     */
    async function verify(g) {
      const moved = !!(g.files && g.files[MOVED_FILE]);
      const others = (await listAll()).filter((x) => x.id !== g.id && x.files && x.files[ENC_NOTES] && !x.files[MOVED_FILE] && !x.files[PENDING_FILE]);
      for (const x of others) {
        const full = await call('GET', '/gists/' + x.id);
        const env = envelopeOf(await fileText(full, ENC_NOTES));
        if (env) { id = x.id; verified = true; return full; }
      }
      if (moved) throw movedError();
      verified = true;
      return g;
    }

    /** Every paper in the gist (or in another file of it): { key: record }. */
    async function read(file) {
      let g = await fetchGist();
      mode = await modeOf(g);
      if (mode === 'plain' && !verified) {
        g = await verify(g);
        mode = await modeOf(g);
      }
      isPublic = typeof g.public === 'boolean' ? g.public : null;
      seen = versionOf(g);
      mustWrite.delete(file || GIST_FILE);
      plainThere.delete(file || GIST_FILE);
      return papersOf(g, file, false, true);
    }

    // --- writing the gist ----------------------------------------------------

    /** The files to write for these papers: encrypted (plain copies removed) or plain. */
    async function filesFor(papers, file) {
      const f = file || GIST_FILE;
      const encrypted = mode ? mode === 'encrypted' : !!lock;
      if (!encrypted) return { [f]: { content: toStore(forGist(papers, false)) } };
      const files = { [encryptedName(f)]: { content: await seal(lock, toStore(forGist(papers, true)), f) } };
      if (plainThere.has(f)) files[f] = null;
      return files;
    }

    /**
     * Replace the gist's file with these papers. Resolves to the versions
     * another device wrote between the last read and this write (whose changes
     * this write replaced), newest first: [] when there were none, null when
     * that cannot be told. If the preflight sees a newer revision, return it
     * instead of uploading a stale snapshot.
     */
    const stoppedError = () => Object.assign(new Error('Stopped: this sync was turned off.'), { stopped: true });
    async function write(papers, file, allowed) {
      // Encrypt first, then recheck the destination immediately before sending.
      // GitHub's Gist API has no conditional PATCH; keep the old copy on rotation.
      const files = await filesFor(papers, file);
      const target = await find();
      const current = await call('GET', '/gists/' + target);
      if (current.files?.[MOVED_FILE] || (current.files?.[PENDING_FILE] && !await pendingConfirmed(current))) throw movedError();
      const currentMode = await modeOf(current);
      if (mode && currentMode !== mode) throw new Error('Encryption changed while syncing. Try again; your local notes are kept.');
      const currentVersion = versionOf(current);
      if (seen && currentVersion && currentVersion !== seen) {
        seen = currentVersion;
        mustWrite.delete(file || GIST_FILE);
        plainThere.delete(file || GIST_FILE);
        return { current: await papersOf(current, file, false, true) };
      }
      if (allowed && !allowed()) throw stoppedError();
      const g = await call('PATCH', '/gists/' + target, { files });
      mustWrite.delete(file || GIST_FILE);
      plainThere.delete(file || GIST_FILE);
      const history = (g && Array.isArray(g.history) ? g.history : []).map((h) => h && h.version);
      const was = seen;
      seen = history[0] || null;
      if (!was || !history.length) return [];
      const at = history.indexOf(was);
      return at < 0 ? null : history.slice(1, at);
    }

    /** Take away TeXglass's files from another gist: delete it when they are all it holds. */
    async function removeOurs(gid, files) {
      const names = Object.keys(files || {});
      if (names.every(ours)) return call('DELETE', '/gists/' + gid).then(() => true);
      const drop = {};
      for (const n of names) if (ours(n)) drop[n] = null;
      await call('PATCH', '/gists/' + gid, { files: drop });
      return false;
    }

    // --- other gists: strays, retained gists, archives -----------------------

    /** Take a plain gist's notes into the encrypted one, through the same merge as any sync. Resolves to the version taken in. */
    async function importStray(sid) {
      const full = await call('GET', '/gists/' + sid);
      for (const f of FILES) {
        if (!full.files || !full.files[f]) continue;
        const theirs = await plainPapers(full, f, true);
        if (Object.keys(theirs).length) await sync(null, theirs, { file: f });
      }
      return versionOf(full);
    }

    /**
     * While encrypted: plain gists with TeXglass notes (the one the notes moved
     * out of, or one an older TeXglass made because it cannot see the encrypted
     * gist) are taken into the encrypted gist. They are left as they are, since
     * an older device may still write to them: strays() lists them, and
     * removeStrays() deletes them when the reader says so.
     */
    async function sweep() {
      swept = true;
      strays = await findStrays();
      for (const sid of strays) await importStray(sid);
      await checkRetained();
      return strays.length;
    }

    /** The retained list as the encrypted gist keeps it. */
    async function storedRetained(v) {
      let list = [];
      try { list = JSON.parse(await fileText(v, RETAINED_FILE) || '{}').gists || []; } catch (e) { list = []; }
      return list.filter((x) => typeof x === 'string' && /^[0-9a-zA-Z]+$/.test(x));
    }

    /** Keep `list` in the encrypted gist (only when it differs). */
    async function storeRetained(v, list) {
      const had = await storedRetained(v);
      if (had.length === list.length && had.every((x, i) => x === list[i])) return;
      await call('PATCH', '/gists/' + id, { files: { [RETAINED_FILE]: list.length ? { content: JSON.stringify({ gists: list }) + '\n' } : null } });
    }

    /** Put `gid` on the retained list in the encrypted gist, and check it is there. */
    async function rememberRetained(gid) {
      const v = await call('GET', '/gists/' + id);
      const list = await storedRetained(v);
      if (list.includes(gid)) return;
      await storeRetained(v, list.concat(gid));
      if (!(await storedRetained(await call('GET', '/gists/' + id))).includes(gid)) {
        throw new Error('Could not save the list of kept gists. Nothing was taken out; try again.');
      }
      if (!retainedIds.includes(gid)) retainedIds.push(gid);
    }

    /**
     * The old gists cleanup kept for the reader's own files (their history
     * still shows notes), as the encrypted gist remembers them across devices
     * and sessions. Each is looked up: one the reader deleted on GitHub drops
     * off the list. Resolves to their ids (also retained()).
     */
    async function checkRetained() {
      if (mode !== 'encrypted' || !id) return retainedIds.slice();
      const v = await call('GET', '/gists/' + id);
      const list = [];
      for (const gid of new Set([...await storedRetained(v), ...retainedIds])) {
        try {
          await call('GET', '/gists/' + gid);
          list.push(gid);
        } catch (e) {
          if (e.status !== 404) list.push(gid); // can't tell: keep it listed
        }
      }
      await storeRetained(v, list);
      retainedIds.splice(0, retainedIds.length, ...list);
      return list;
    }

    /**
     * The gists other than the encrypted one where notes are readable: plain
     * gists (the one the notes moved out of, one an older TeXglass made) and
     * retired vaults, where encryption was turned off (plain files beside the
     * sealed "off" marker) before it was turned on again elsewhere. A gist still
     * pending (a vault being made) is never one.
     */
    async function findStrays() {
      const out = [];
      const candidates = (await listAll()).filter((g) => g.id !== id && g.files && !g.files[PENDING_FILE] && FILES.some((f) => g.files[f]));
      for (const g of candidates) {
        if (!g.files[ENC_NOTES]) { out.push(g.id); continue; }
        const full = await call('GET', '/gists/' + g.id);
        const env = envelopeOf(await fileText(full, ENC_NOTES));
        if (env && env.off) out.push(g.id);
      }
      return out;
    }

    /**
     * Before any source is removed, the encrypted gist must stand on its own: no
     * longer pending (found only through its source's marker). Finishes that
     * step if GitHub missed it; throws, removing nothing, when it cannot.
     */
    async function finalize() {
      const v = await call('GET', '/gists/' + id);
      if (!(v.files && v.files[PENDING_FILE])) return v;
      if (!(await pendingConfirmed(v))) throw movedError();
      try { await call('PATCH', '/gists/' + id, { files: { [PENDING_FILE]: null } }); } catch (e) { /* checked below */ }
      const again = await call('GET', '/gists/' + id);
      if (again.files && again.files[PENDING_FILE]) {
        throw new Error('Your encrypted gist is not finished on GitHub yet, so nothing was deleted. Try again in a moment.');
      }
      return again;
    }

    /**
     * Copy a source's encrypted archives (left when encryption was turned off,
     * perhaps under another passphrase) into the encrypted gist, unchanged, and
     * check they arrived. Throws when they did not: the source is then kept.
     */
    async function keepArchives(source) {
      const names = Object.keys((source && source.files) || {}).filter(archiveName);
      if (!names.length) return;
      let vault = await call('GET', '/gists/' + id);
      const taken = new Set(Object.keys(vault.files || {}));
      const have = new Set();
      for (const n of [...taken].filter(archiveName)) have.add(await fileText(vault, n));
      const add = {};
      let i = 1;
      for (const n of names) {
        const text = await fileText(source, n);
        if (!envelopeOf(text)) throw new Error('Could not read ' + n + ' in an old gist, so it was kept.');
        if (have.has(text)) continue;
        let name;
        do { name = 'texglass-archive.' + i++ + '.encrypted.json'; } while (taken.has(name));
        taken.add(name);
        have.add(text);
        add[name] = { content: text };
      }
      if (!Object.keys(add).length) return;
      await call('PATCH', '/gists/' + id, { files: add });
      vault = await call('GET', '/gists/' + id);
      for (const [name, f] of Object.entries(add)) {
        if (await fileText(vault, name) !== f.content) throw new Error('An encrypted archive could not be copied, so its old gist was kept.');
      }
    }

    /**
     * Delete the plain gists, once the reader updated TeXglass on every device.
     * For each: its notes are taken in, its archives copied and the encrypted
     * gist finished first; then the gist is read again, and only if nothing was
     * written to it since it was taken in is it deleted at once (otherwise taken
     * in again, up to three times; still changing: kept, a device is writing to it).
     * GitHub cannot delete only if unchanged, so a write in the moment between
     * that last read and the delete is the one gap left; the guide says to
     * update every device first.
     * A gist that also holds files of the reader's own is not deleted: only
     * TeXglass's files are taken out, and since its history on GitHub still
     * shows the notes, it is listed in retained() for the reader to delete.
     * Resolves to { removed, retained, kept }: counts of gists deleted, emptied
     * of TeXglass's files but kept (history readable), and left as they were.
     */
    async function removeStrays() {
      await read();
      if (mode !== 'encrypted') throw new Error('Your synced notes are not encrypted.');
      await finalize();
      swept = true;
      strays = await findStrays();
      let removed = 0;
      const left = [];
      for (const sid of strays) {
        let done = false;
        for (let round = 0; round < 3 && !done; round++) {
          const v = await importStray(sid);
          let now = await call('GET', '/gists/' + sid);
          if (versionOf(now) !== v) continue; // written meanwhile: take that in too
          await keepArchives(now);
          await finalize(); // the encrypted gist stands on its own before the source goes
          // those took a while: anything written since it was taken in is taken in first
          now = await call('GET', '/gists/' + sid);
          if (versionOf(now) !== v) continue;
          // a gist that also holds the reader's own files is kept, its history
          // readable: it goes on the list (saved and read back) before anything is taken out
          if (!Object.keys(now.files || {}).every(ours)) await rememberRetained(sid);
          if (await removeOurs(sid, now.files)) removed++;
          else if (!retainedIds.includes(sid)) retainedIds.push(sid);
          done = true;
        }
        if (!done) left.push(sid);
      }
      strays = left;
      await checkRetained(); // remembered in the encrypted gist, so every device keeps showing it
      return { removed, retained: retainedIds.length, kept: left.length };
    }

    // --- one sync: read, merge, write ----------------------------------------

    /**
     * Merge `local` (one paper's record, or { key: record } when `key` is null)
     * with the gist and write back what changed. Resolves to the merged
     * record(s), to keep locally. With opts.privateOnly, a gist that GitHub
     * says is public is neither read into nor written to (it throws).
     * opts.file keeps these records in another file of the same gist (slide
     * decks do, so that clients which rewrite texglass-notes.json whole, older
     * ones included, never drop them).
     *
     * Two devices can read the same version and both write: GitHub keeps the
     * second. So after writing, the versions written in between are read and
     * merged in, and the result written again, until no one wrote in between.
     */
    /**
     * opts.allowed, when given, is asked just before each write and before the
     * answer is returned: once it says no (the reader turned this sync off, or
     * signed out), nothing more is written and sync resolves to null.
     */
    async function sync(key, local, opts) {
      try { return await syncing(key, local, opts); } catch (e) { if (e && e.stopped) return null; throw e; }
    }
    async function syncing(key, local, opts) {
      const file = (opts && opts.file) || GIST_FILE;
      const allowed = opts && opts.allowed;
      let all = await read(file);
      if (opts && opts.privateOnly && isPublic !== false) throw new Error((opts.what || 'Slide decks sync') + ' only to an unlisted GitHub Gist.');
      if (mode === 'encrypted' && !swept) {
        if (await sweep()) all = await read(file);
      }
      const mine = key == null ? local || {} : { [key]: local };
      let changed = mustWrite.has(file);
      // whether the gist lacks something of `merged`: only what may go there counts
      // (in a plain gist, nothing about private papers), so that is not written again and again
      const differs = (k, merged) => {
        const sent = forGist({ [k]: merged }, mode === 'encrypted')[k];
        return !!sent && !equal(sent, all[k] || empty());
      };
      const out = {};
      for (const [k, r] of Object.entries(mine)) {
        const merged = merge(all[k], Object.assign({}, r, { paper: k }));
        if (differs(k, merged)) changed = true;
        all[k] = out[k] = merged;
      }
      for (let round = 0; changed && round < 5; round++) {
        const between = await write(all, file, allowed);
        if (between?.current) {
          const current = between.current;
          changed = mustWrite.has(file);
          for (const k of new Set([...Object.keys(current), ...Object.keys(all)])) {
            const merged = merge(current[k], all[k]);
            const sent = forGist({ [k]: merged }, mode === 'encrypted')[k];
            if (sent && !equal(sent, current[k] || empty())) changed = true;
            all[k] = merged;
            if (k in out) out[k] = merged;
          }
          continue;
        }
        if (between && !between.length) { changed = false; break; }
        let theirs = [];
        if (between) {
          for (const v of between) theirs.push(await papersOf(await call('GET', '/gists/' + (await find()) + '/' + v), file, true));
        } else {
          // the version read is no longer in the history GitHub shows: merge the latest instead
          const latest = await read(file);
          theirs = [latest];
        }
        changed = mustWrite.has(file);
        for (const other of theirs) {
          for (const [k, r] of Object.entries(other)) {
            const merged = merge(all[k], Object.assign({}, r, { paper: k }));
            if (differs(k, merged)) changed = true;
            all[k] = merged;
            if (k in out) out[k] = merged;
          }
        }
      }
      if (changed) throw new Error('Another device kept changing the gist. Try syncing again; your local changes are kept.');
      if (allowed && !allowed()) return null;
      return key == null ? out : out[key];
    }

    // --- the passphrase: unlock, encrypt, decrypt ----------------------------

    /**
     * The lock for the gist's encrypted notes from the reader's passphrase
     * (another device turned encryption on). Throws (locked 'wrong') when the
     * passphrase does not open them; resolves to null when the gist is not encrypted.
     */
    async function unlock(passphrase, extractable) {
      const g = await fetchGist();
      const env = envelopeOf(await fileText(g, ENC_NOTES));
      if (!env) return null;
      const l = await deriveLock(passphrase, env.kdf, extractable);
      try {
        await unseal(l, env, GIST_FILE);
      } catch (e) {
        throw lockedError('wrong', 'That passphrase does not open your synced notes. Check it and try again.');
      }
      lock = l;
      mode = null;
      return env.off ? null : l;
    }

    /** The papers in a gist's encrypted archive (kept when encryption was turned off), if this passphrase opens it; else null. */
    async function openArchive(g, name, passphrase) {
      const text = await fileText(g, name);
      const env = envelopeOf(text);
      if (!env || !passphrase) return null;
      try {
        const l = await deriveLock(passphrase, env.kdf);
        return parseFile(await unseal(l, env, ARCHIVE_FILE));
      } catch (e) {
        return null;
      }
    }

    /**
     * Turn encryption on with a new lock. The gist's history on GitHub still
     * holds every earlier version in plain text, so the notes move into a new
     * gist, encrypted. The old gist is kept (marked as moved) so that nothing an
     * older device still writes there is lost; it is taken in on each sync and
     * deleted by removeStrays() when the reader says so.
     * Nothing is removed unless every file of the old gist was read and the new
     * gist was read back and opens to the same papers.
     * opts.discard: the gist is encrypted with a passphrase the reader lost:
     * start again without what is in it (this device's own notes are synced in
     * afterwards). opts.passphrase: the new passphrase, to open the archive left
     * when encryption was turned off (its private papers come back when it is the same).
     * Resolves to { kept }: the old gist's id.
     */
    async function encrypt(newLock, opts) {
      const op = opts || {};
      const old = await fetchGist();
      const old0 = old.files || {};
      let readable = true;
      try {
        mode = await modeOf(old);
      } catch (e) {
        if (!e.locked || !op.discard) throw e;
        readable = false;
        mode = 'plain';
      }
      const content = {};
      for (const f of FILES) {
        if (f !== GIST_FILE && !old0[f] && !old0[encryptedName(f)]) continue;
        content[f] = readable ? await papersOf(old, f, false, true) : await plainPapers(old, f, true);
      }
      const files = {};
      for (const name of Object.keys(old0).filter(archiveName)) {
        const archived = await openArchive(old, name, op.passphrase);
        if (archived) {
          for (const [k, r] of Object.entries(archived)) content[GIST_FILE][k] = merge(content[GIST_FILE][k], Object.assign({}, r, { paper: k }));
        } else files[name] = { content: await fileText(old, name) }; // another passphrase: carry unchanged
      }
      for (const [f, papers] of Object.entries(content)) files[encryptedName(f)] = { content: await seal(newLock, toStore(papers), f) };
      if (old0[RETAINED_FILE]) files[RETAINED_FILE] = { content: await fileText(old, RETAINED_FILE) };
      files[PENDING_FILE] = { content: JSON.stringify({ source: old.id }) + '\n' };
      const made = await call('POST', '/gists', { description: GIST_DESCRIPTION, public: false, files });
      // read the new gist back before anything is removed
      try {
        const back = await call('GET', '/gists/' + made.id);
        for (const name of Object.keys(files).filter(archiveName)) {
          if (await fileText(back, name) !== files[name].content) throw new Error('archive mismatch');
        }
        for (const [f, papers] of Object.entries(content)) {
          const env = envelopeOf(await fileText(back, encryptedName(f)));
          if (!env || await unseal(newLock, env, f) !== toStore(papers)) throw new Error('mismatch');
        }
      } catch (e) {
        try { await call('DELETE', '/gists/' + made.id); } catch (e2) { /* left behind; the old gist is still found first */ }
        throw new Error('The encrypted copy could not be checked on GitHub, so nothing was changed. Try again.');
      }
      const oldId = old.id;
      const marker = { about: 'TeXglass notes moved. Update TeXglass before syncing again.', texglass: 'moved', version: 1, destination: made.id };
      const beforeMove = await call('GET', '/gists/' + oldId);
      if (beforeMove.files?.[MOVED_FILE] || versionOf(beforeMove) !== versionOf(old)) {
        try { await call('DELETE', '/gists/' + made.id); } catch (e) { /* remains pending, not used */ }
        throw new Error('The source gist changed during encryption. Sync and try again; the source was kept.');
      }
      try {
        await call('PATCH', '/gists/' + oldId, { files: { [MOVED_FILE]: { content: JSON.stringify(marker) + '\n' } } });
      } catch (e) {
        // The server might have applied the move even if its reply was lost.
        // Leave both copies intact if we cannot verify it. Never delete either one.
        let confirmed = false;
        try {
          const source = await call('GET', '/gists/' + oldId);
          confirmed = JSON.parse(await fileText(source, MOVED_FILE)).destination === made.id;
        } catch (ignored) { /* no confirmed move */ }
        if (!confirmed) throw new Error('Could not confirm the old gist was retired. Both copies were kept; try again before syncing.');
      }
      // If this cleanup fails, discovery still verifies the source marker.
      try { await call('PATCH', '/gists/' + made.id, { files: { [PENDING_FILE]: null } }); } catch (e) { /* safe to retry later */ }
      id = made.id;
      lock = newLock;
      mode = 'encrypted';
      off = false;
      mustWrite.clear();
      plainThere.clear();
      seen = versionOf(made);
      strays = FILES.some((f) => old0[f]) ? [oldId] : []; // readable there (plain, or a retired vault)
      swept = true;
      return { kept: oldId };
    }

    /**
     * Turn encryption off: the notes go back into the plain files (papers from
     * private repositories left out), the encrypted notes file becomes the
     * sealed "turned off" marker, which tells the reader's other devices, and
     * everything that was in it stays in an encrypted archive file (opened again
     * when encryption is turned on with the same passphrase), so the private
     * papers' records are kept without putting them in plain text. Resolves to
     * { papers, slides }: everything the gist held, for this device to keep.
     */
    async function decrypt() {
      const g = await fetchGist();
      mode = await modeOf(g);
      if (mode !== 'encrypted') { lock = null; return { papers: {}, slides: {} }; }
      const gf = g.files || {};
      const files = {};
      const kept = {};
      for (const f of FILES) {
        if (f !== GIST_FILE && !gf[f] && !gf[encryptedName(f)]) continue;
        kept[f] = await papersOf(g, f, false, true);
        files[f] = { content: toStore(forGist(kept[f], false)) };
        files[encryptedName(f)] = f === GIST_FILE ? { content: await seal(lock, '{"off":true}', f, true) } : null;
      }
      // Preserve every archive encrypted under a previous passphrase.
      let name = ARCHIVE_FILE;
      for (let n = 1; gf[name]; n++) name = 'texglass-archive.' + n + '.encrypted.json';
      files[name] = { content: await seal(lock, toStore(kept[GIST_FILE]), ARCHIVE_FILE) };
      const current = await call('GET', '/gists/' + g.id);
      if ((current.files && current.files[MOVED_FILE]) || versionOf(current) !== versionOf(g)) {
        throw new Error('The notes gist changed while turning encryption off. Sync and try again.');
      }
      await call('PATCH', '/gists/' + (await find()), { files });
      mode = 'plain';
      lock = null;
      off = true;
      mustWrite.clear();
      plainThere.clear();
      return { papers: kept[GIST_FILE] || {}, slides: kept[SLIDES_FILE] || {} };
    }

    return {
      find, read, write, sync, unlock, encrypt, decrypt, removeStrays,
      /** Plain gists with notes beside the encrypted one (after a sync that looked): their ids. */
      strays: () => strays.slice(),
      /** Gists kept (they hold other files) whose history on GitHub still shows notes: for the reader to delete. */
      retained: () => retainedIds.slice(),
      checkRetained,
      id: () => id,
      isPublic: () => isPublic,
      /** Whether the gist was read (or written) encrypted. */
      encrypted: () => mode === 'encrypted',
      /** Whether the last read found that the reader turned encryption off: forget the lock. */
      turnedOff: () => off,
      lock: () => lock,
    };
  }

  return { VERSION, GIST_FILE, SLIDES_FILE, HANDFONT_FILE, PRIVATE, cleanupSummary, KDF_ITERATIONS, isPrivateKey, withoutPrivate, withoutLocalOnly, privateList, canEncrypt, deriveLock, exportLock, importLock, seal, unseal, envelopeOf, encryptedName, ARCHIVE_FILE, STATUSES, CLEAR_PARTS, paperKey, isPaperKey, clear, counts, isBlank, titleOf, hash, empty, track, setCheck, checks, isCheck, merge, mergeProgress, cleanProgress, mergeMap, cleanMap, isEmpty, equal, toFile, parseFile, toStore, gist };
});
