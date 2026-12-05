'use strict';
// Slide decks follow the reader to other devices through the notes gist:
// src/outline.js keeps every deck in one record (store.list), merged like notes
// (src/notes-sync.js), and takes the merged record back in (store.apply).
const test = require('node:test');
const assert = require('node:assert/strict');

function fakeWin() {
  const m = new Map();
  return { localStorage: {
    get length() { return m.size; },
    key: (i) => [...m.keys()][i] ?? null,
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
  } };
}
// each device loads its own copy of the module, as each browser does
const fresh = () => {
  for (const k of Object.keys(require.cache)) if (/outline\.js$|notes-sync\.js$/.test(k)) delete require.cache[k];
  return { store: require('../src/outline.js').store, NotesSync: require('../src/notes-sync.js') };
};
const deck = (id, title) => ({ id, set: '', title, slides: [{ title: '', text: '', speaker: '', refs: [] }] });
const paper = { key: 'tex:made-up.tex#1' };
const titles = (win, key = paper.key) => JSON.parse(win.localStorage.getItem('texglass:slide-outlines:' + key) || '[]').map((d) => d.title);

test('decks made, changed and deleted on one device reach another through a merged record', () => {
  const a = fresh(), b = fresh();
  const wa = fakeWin(), wb = fakeWin();
  const gist = {};
  const sync = (dev, win, now) => {
    const merged = dev.NotesSync.merge(gist.slides, dev.store.list(win, now));
    gist.slides = merged;
    return dev.store.apply(win, merged);
  };

  a.store.write(wa, paper, [deck('d1', 'Seminar talk'), deck('d2', 'Reading group')], new Date('2026-12-01T10:00:00Z'));
  b.store.write(wb, { key: 'tex:other.tex#2' }, [deck('d3', 'Other paper')], new Date('2026-12-01T10:01:00Z'));
  assert.deepEqual(sync(a, wa), []);
  assert.deepEqual(sync(b, wb), [paper.key]);
  assert.deepEqual(titles(wb), ['Seminar talk', 'Reading group']);
  assert.deepEqual(sync(a, wa), ['tex:other.tex#2']);
  assert.deepEqual(titles(wa, 'tex:other.tex#2'), ['Other paper']);

  // a rename on B and a deletion on A both arrive, whichever syncs first
  const onB = JSON.parse(wb.localStorage.getItem('texglass:slide-outlines:' + paper.key));
  onB[0].title = 'Seminar talk (final)';
  b.store.write(wb, paper, onB, new Date('2026-12-02T09:00:00Z'));
  const onA = JSON.parse(wa.localStorage.getItem('texglass:slide-outlines:' + paper.key));
  a.store.write(wa, paper, onA.filter((d) => d.id !== 'd2'), new Date('2026-12-02T09:05:00Z'));
  sync(b, wb); sync(a, wa); sync(b, wb);
  assert.deepEqual(titles(wa), ['Seminar talk (final)']);
  assert.deepEqual(titles(wb), ['Seminar talk (final)']);

  // writing the same decks again changes no stamp, so nothing travels
  const before = JSON.stringify(a.store.list(wa));
  a.store.write(wa, paper, JSON.parse(wa.localStorage.getItem('texglass:slide-outlines:' + paper.key)), new Date('2026-12-03T00:00:00Z'));
  assert.equal(JSON.stringify(a.store.list(wa)), before);
});

test('a paper kept only for the session never goes into the record', () => {
  const { store } = fresh();
  const w = fakeWin();
  store.write(w, { key: 'github:private', localOnly: true }, [deck('p1', 'Private')]);
  assert.deepEqual(store.list(w).notes, []);
});

test('saving one deck from an older snapshot keeps decks that came in from another device', () => {
  const { store } = fresh();
  const w = fakeWin();
  store.write(w, paper, [deck('A', 'Alpha'), deck('B', 'Beta')], new Date('2026-12-01T10:00:00Z'));
  const snapshot = store.read(w, paper); // what the builder holds while typing in A
  // B changed and C added elsewhere, taken in by a sync
  const incoming = store.list(w);
  incoming.notes = incoming.notes.map((n) => (n.id === 'B' ? Object.assign({}, n, { updated: '2026-12-02T10:00:00.000Z', anchor: { paper: paper.key, deck: Object.assign({}, n.anchor.deck, { title: 'Beta (synced)' }) } }) : n));
  incoming.notes.push({ id: 'C', kind: 'deck', anchor: { paper: paper.key, deck: deck('C', 'Gamma') }, updated: '2026-12-02T10:00:00.000Z' });
  store.apply(w, incoming);
  // the builder saves its edit to A from the old snapshot
  snapshot[0].title = 'Alpha (edited)';
  store.write(w, paper, snapshot, new Date('2026-12-03T10:00:00Z'), { save: ['A'] });
  assert.deepEqual(titles(w), ['Alpha (edited)', 'Beta (synced)', 'Gamma']);
  const rec = store.list(w);
  assert.equal(rec.notes.find((n) => n.id === 'B').updated, '2026-12-02T10:00:00.000Z', 'B keeps the synced stamp');
  assert.deepEqual(Object.keys(rec.deleted), [], 'C is not marked deleted');
  // deleting is explicit
  store.write(w, paper, snapshot, new Date('2026-12-03T11:00:00Z'), { remove: ['B'] });
  assert.deepEqual(titles(w), ['Alpha (edited)', 'Gamma']);
  assert.deepEqual(Object.keys(store.list(w).deleted), ['B']);
});

test('an answer from the gist that left before a local save or delete does not undo it', () => {
  const { store, NotesSync } = fresh();
  const w = fakeWin();
  store.write(w, paper, [deck('A', 'Alpha'), deck('B', 'Beta')], new Date('2026-12-01T10:00:00Z'));
  const answer = NotesSync.merge(null, store.list(w)); // the gist's answer, as sent
  // meanwhile: A deleted, B edited here
  store.write(w, paper, store.read(w, paper), new Date('2026-12-01T10:00:05Z'), { remove: ['A'] });
  const b = store.read(w, paper).find((d) => d.id === 'B');
  b.title = 'Beta (newer)';
  store.write(w, paper, [b], new Date('2026-12-01T10:00:06Z'), { save: ['B'] });
  // what app.js does with the answer: merge it with the list as it is now
  store.apply(w, NotesSync.merge(store.list(w), answer));
  assert.deepEqual(titles(w), ['Beta (newer)']);
  assert.deepEqual(Object.keys(store.list(w).deleted), ['A']);
  // and an older deletion in an answer does not remove a newer edit
  const old = NotesSync.merge(null, store.list(w));
  old.notes = [];
  old.deleted = Object.assign({}, old.deleted, { B: '2026-12-01T10:00:03.000Z' });
  store.apply(w, NotesSync.merge(store.list(w), old));
  assert.deepEqual(titles(w), ['Beta (newer)']);
});

/** One gist on a fake GitHub that keeps its history; GETs can be held to make two devices read the same version. */
function fakeGitHub() {
  const versions = [];
  const gist = { id: 'g1', public: false };
  const put = (files) => { versions.unshift({ version: 'v' + (versions.length + 1), files }); };
  put({ 'texglass-notes.json': JSON.stringify({ texglass: 1, papers: {} }) });
  const view = (v) => ({ id: gist.id, public: gist.public, history: versions.map((x) => ({ version: x.version })).slice(versions.indexOf(v)),
    files: Object.fromEntries(Object.entries(v.files).map(([f, c]) => [f, { content: c }])) });
  let hold = null;
  const fetch = async (url, init) => {
    const u = new URL(url);
    const method = (init && init.method) || 'GET';
    const ok = (body) => ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) });
    if (u.pathname === '/gists' && method === 'GET') return ok([{ id: gist.id, files: { 'texglass-notes.json': {} } }]);
    const [, , gid, ver] = u.pathname.split('/');
    if (gid !== gist.id) return { ok: false, status: 404, json: async () => ({}) };
    if (method === 'PATCH') {
      // GitHub changes only the files named
      const files = Object.assign({}, versions[0].files);
      for (const [f, v] of Object.entries(JSON.parse(init.body).files)) files[f] = v.content;
      put(files);
      return ok(view(versions[0]));
    }
    if (ver) return ok(view(versions.find((x) => x.version === ver)));
    const answer = view(versions[0]);
    if (hold) await hold;
    return ok(answer);
  };
  const file = (f) => (versions[0].files[f] ? JSON.parse(versions[0].files[f]).papers : {});
  return { fetch, holdGets(p) { hold = p; }, papers: () => file('texglass-slides.json'), notes: () => file('texglass-notes.json') };
}

test('two devices writing the gist at once both keep their decks', async () => {
  const gh = fakeGitHub();
  const { store, NotesSync } = fresh();
  const wa = fakeWin(), wb = fakeWin();
  store.write(wa, paper, [deck('A', 'Laptop deck')], new Date('2026-12-01T10:00:00Z'));
  store.write(wb, paper, [deck('B', 'Tablet deck')], new Date('2026-12-01T10:00:01Z'));
  let release;
  gh.holdGets(new Promise((r) => { release = r; }));
  const a = NotesSync.gist('tok', { fetch: gh.fetch });
  const b = NotesSync.gist('tok', { fetch: gh.fetch });
  const ra = a.sync(store.SYNC_KEY, store.list(wa), { privateOnly: true, file: NotesSync.SLIDES_FILE });
  const rb = b.sync(store.SYNC_KEY, store.list(wb), { privateOnly: true, file: NotesSync.SLIDES_FILE });
  await new Promise((r) => setTimeout(r, 20)); // both have asked for the same version
  gh.holdGets(null);
  release();
  const [ma, mb] = await Promise.all([ra, rb]);
  const ids = (r) => r.notes.map((n) => n.id).sort();
  assert.deepEqual(ids(gh.papers().slides), ['A', 'B'], 'the gist keeps both decks');
  assert.deepEqual(ids(mb.notes.length > ma.notes.length ? mb : ma), ['A', 'B']);
});

test('an older client that rewrites the notes file from an old snapshot leaves slide decks alone', async () => {
  const gh = fakeGitHub();
  const { store, NotesSync } = fresh();
  const w = fakeWin();
  // an older client (one gist file, rewritten whole) reads first and is held
  let release;
  gh.holdGets(new Promise((r) => { release = r; }));
  const old = NotesSync.gist('tok', { fetch: gh.fetch });
  const stale = old.read();
  await new Promise((r) => setTimeout(r, 10));
  gh.holdGets(null);
  // the new client syncs a deck and finishes
  store.write(w, paper, [deck('A', 'Seminar talk')], new Date('2026-12-01T10:00:00Z'));
  await NotesSync.gist('tok', { fetch: gh.fetch }).sync(store.SYNC_KEY, store.list(w), { privateOnly: true, file: NotesSync.SLIDES_FILE });
  assert.deepEqual(gh.papers().slides.notes.map((n) => n.id), ['A']);
  // the older client now saves a note from what it read before
  release();
  const all = await stale;
  all['tex:made-up.tex#1'] = NotesSync.merge(null, { paper: 'tex:made-up.tex#1', title: '', notes: [{ id: 'n1', anchor: { quote: 'x' }, note: 'hi', updated: '2026-12-01T10:00:02.000Z' }], deleted: {}, progress: {} });
  await gh.fetch('https://api.github.com/gists/g1', { method: 'PATCH', body: JSON.stringify({ files: { 'texglass-notes.json': { content: NotesSync.toStore(all) } } }) });
  assert.ok(gh.notes()['tex:made-up.tex#1'], 'the note is there');
  assert.deepEqual(gh.papers().slides.notes.map((n) => n.id), ['A'], 'and so is the deck');
});
