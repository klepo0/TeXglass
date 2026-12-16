'use strict';
// The list of papers saved for offline reading (src/library.js): it merges
// like notes do (src/notes-sync.js), so it can ride along in the notes gist.
const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../src/library.js');
const N = require('../src/notes-sync.js');

const t1 = new Date('2026-11-01T10:00:00Z');
const t2 = new Date('2026-11-02T10:00:00Z');
const t3 = new Date('2026-11-03T10:00:00Z');

test('papers go on the list and come off it, most recent first', () => {
  let list = L.addEntry(null, { key: 'arxiv:2401.00001', title: 'First', arxiv: '2401.00001' }, t1);
  list = L.addEntry(list, { key: 'github:o/r/main.tex', title: 'Second', gh: 'https://github.com/o/r/blob/main/main.tex' }, t2);
  assert.deepEqual(L.entries(list).map((e) => e.key), ['github:o/r/main.tex', 'arxiv:2401.00001']);
  assert.equal(L.entries(list)[1].arxiv, '2401.00001');
  assert.equal(L.entries(list)[0].gh, 'https://github.com/o/r/blob/main/main.tex');
  // saving again keeps one entry, and when it was first saved
  list = L.addEntry(list, { key: 'arxiv:2401.00001', title: 'First, revised', arxiv: '2401.00001' }, t3);
  assert.equal(L.entries(list).length, 2);
  assert.equal(L.entries(list).find((e) => e.key === 'arxiv:2401.00001').title, 'First, revised');
  assert.equal(L.entries(list).find((e) => e.key === 'arxiv:2401.00001').saved, t1.toISOString());
  list = L.removeEntry(list, 'arxiv:2401.00001', t3);
  assert.deepEqual(L.entries(list).map((e) => e.key), ['github:o/r/main.tex']);
  assert.ok(list.deleted['arxiv:2401.00001']);
  // nothing to remove: unchanged
  assert.deepEqual(L.removeEntry(list, 'tex:none', t3), list);
});

test('two devices\' lists merge: saved on either is saved, removed after saving is removed', () => {
  const laptop = L.addEntry(L.addEntry(null, { key: 'arxiv:a', title: 'A' }, t1), { key: 'arxiv:b', title: 'B' }, t1);
  let phone = N.merge(L.emptyList(), laptop);
  phone = L.removeEntry(phone, 'arxiv:a', t2);
  phone = L.addEntry(phone, { key: 'arxiv:c', title: 'C' }, t2);
  const merged = N.merge(laptop, phone);
  assert.deepEqual(L.entries(merged).map((e) => e.key).sort(), ['arxiv:b', 'arxiv:c']);
  // saved again later on the laptop (after it synced): back on the list
  const again = N.merge(L.addEntry(merged, { key: 'arxiv:a', title: 'A' }, t3), phone);
  assert.deepEqual(L.entries(again).map((e) => e.key).sort(), ['arxiv:a', 'arxiv:b', 'arxiv:c']);
});

test('the list survives the gist\'s file', () => {
  const list = L.addEntry(null, { key: 'arxiv:2401.00001', title: 'On $L^2$ bounds', arxiv: '2401.00001' }, t1);
  const back = N.parseFile(N.toStore({ [L.LIST_KEY]: list, 'arxiv:x': { notes: [], deleted: {}, progress: {} } }));
  assert.deepEqual(Object.keys(back), [L.LIST_KEY]);
  assert.deepEqual(L.entries(back[L.LIST_KEY]), L.entries(list));
});

test('titles as one line of text, math left alone', () => {
  assert.equal(L.plainTitle('On the \\emph{heat} equation\\\\ on a torus\\thanks{Funded by {X}.}'), 'On the heat equation on a torus');
  assert.equal(L.plainTitle('Bounds for $\\{x_n\\}$ \\& friends'), 'Bounds for $\\{x_n\\}$ & friends');
  assert.equal(L.plainTitle(''), '');
  // TeX accents and special letters become the letters they stand for
  assert.equal(L.plainTitle('Gr\\"onwall\'s inequality'), 'Grönwall\'s inequality');
  assert.equal(L.plainTitle('Poincar\\\'e, \\v{S}ver\\\'ak and Erd\\H{o}s'), 'Poincaré, Šverák and Erdős');
  assert.equal(L.plainTitle('na\\"{\\i}ve Stra\\ss e \\c{c} \\left'), 'naïve Straße ç \\left');
  // math in \(…\) and $$…$$ is left for the page too, even beside accents
  assert.equal(L.plainTitle('Bounds for \\(x^{12}\\) by Poincar\\\'e'), 'Bounds for \\(x^{12}\\) by Poincaré');
  assert.equal(L.plainTitle('On $$a_{n}$$ and \\emph{b}'), 'On $$a_{n}$$ and b');
  // punctuation is kept as typed: a command in \texttt stays copyable
  assert.equal(L.plainTitle('The \\texttt{--help} option --- and ``quotes\'\''), 'The --help option --- and ``quotes\'\'');
});

test('sizes', () => {
  assert.equal(L.formatSize(500), '500 B');
  assert.equal(L.formatSize(2048), '2 KB');
  assert.equal(L.formatSize(1.5 * 1024 * 1024), '1.5 MB');
  assert.equal(L.sizeOf({ source: 'abcd', images: { a: { size: 10 } } }), 14);
});

test('no IndexedDB (Node): no saved papers, no error', async () => {
  assert.equal(await L.open(), null);
});

test('bookmarks carry tags: cleaned, kept when bookmarked again, merged like notes', () => {
  let list = L.addEntry(null, { key: 'arxiv:a', title: 'A', tags: [' to read ', 'Heat', 'heat', ''] }, t1);
  assert.deepEqual(L.entries(list)[0].tags, ['to read', 'Heat']);
  assert.ok(L.has(list, 'arxiv:a'));
  assert.ok(!L.has(list, 'arxiv:b'));
  // bookmarking again without tags keeps them
  list = L.addEntry(list, { key: 'arxiv:a', title: 'A, revised' }, t2);
  assert.deepEqual(L.entries(list)[0].tags, ['to read', 'Heat']);
  // tags changed on one device win over the older list on another
  const other = N.merge(L.emptyList(), list);
  const tagged = L.setTags(list, 'arxiv:a', ['Heat', 'SPDE'], t3);
  assert.equal(tagged.notes[0].updated, t3.toISOString());
  assert.deepEqual(L.entries(N.merge(other, tagged))[0].tags, ['Heat', 'SPDE']);
  // no change: unchanged; no bookmark: unchanged
  assert.deepEqual(L.setTags(tagged, 'arxiv:a', ['Heat', 'SPDE'], new Date()).notes, tagged.notes);
  assert.deepEqual(L.setTags(tagged, 'arxiv:none', ['x'], t3).notes, tagged.notes);
  // all tags, A–Z, counted ignoring case
  const two = L.addEntry(tagged, { key: 'arxiv:b', title: 'B', tags: ['spde'] }, t3);
  assert.deepEqual(L.allTags(two), [{ tag: 'Heat', count: 1 }, { tag: 'spde', count: 2 }]); // spelled as on the latest bookmark
  assert.ok(L.hasTag(L.entries(two)[0], 'Spde'));
  // removing every tag
  assert.deepEqual(L.entries(L.setTags(two, 'arxiv:a', [], t3)).find((e) => e.key === 'arxiv:a').tags, []);
  assert.equal(L.cleanTags(Array.from({ length: 30 }, (_, i) => 't' + i)).length, 20);
  assert.equal(L.cleanTags(['x'.repeat(60)])[0].length, 40);
});

test('offline copies from before bookmarks become bookmarks, unless taken off the list', () => {
  let list = L.addEntry(null, { key: 'arxiv:a', title: 'A' }, t1);
  list = L.removeEntry(L.addEntry(list, { key: 'arxiv:gone', title: 'Gone' }, t1), 'arxiv:gone', t2);
  const after = L.migrate(list, [
    { key: 'arxiv:a', title: 'A' },
    { key: 'arxiv:gone', title: 'Gone' },
    { key: 'tex:mine.tex', title: 'Mine', saved: t1.toISOString() },
  ], t3);
  assert.deepEqual(L.entries(after).map((e) => e.key).sort(), ['arxiv:a', 'tex:mine.tex']);
  assert.equal(L.entries(after).find((e) => e.key === 'tex:mine.tex').saved, t1.toISOString());
  assert.deepEqual(L.migrate(after, [{ key: 'tex:mine.tex', title: 'Mine' }], t3), after);
});

test('a stale device cannot revive a bookmark after the deletion is six months old', () => {
  const info = { key: 'arxiv:a', title: 'A' };
  const stale = L.addEntry(null, info, t1);
  const removed = L.removeEntry(stale, info.key, t2);
  const later = new Date('2027-07-01T00:00:00Z');
  const cloud = N.merge(L.emptyList(), removed, later);
  const stored = N.parseFile(N.toStore({ library: cloud })).library;
  assert.equal(stored.deleted[info.key], t2.toISOString());
  assert.equal(L.has(N.merge(stale, stored, later), info.key), false);
  assert.equal(L.has(N.merge(L.addEntry(stored, info, later), stored, later), info.key), true);
});

test('migrating a legacy offline copy does not timestamp it as a new bookmark', () => {
  const info = { key: 'arxiv:a', title: 'A' };
  const removed = L.removeEntry(L.addEntry(null, info, t1), info.key, t2);
  // The old device upgrades before it sees the removal from the other device.
  const migrated = L.migrate(L.emptyList(), [{ ...info, saved: t1.toISOString() }]);
  assert.equal(migrated.notes[0].updated, t1.toISOString());
  assert.equal(L.has(N.merge(migrated, removed, t3), info.key), false);
  const undated = L.migrate(L.emptyList(), [info]);
  assert.equal(L.has(N.merge(undated, removed, t3), info.key), false);
});
