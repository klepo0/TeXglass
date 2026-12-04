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
