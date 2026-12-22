'use strict';
// The reader's notes as a portable file, merged by note id, and synced
// through a private gist (src/notes-sync.js). The gist is played by a fake
// api.github.com here; no request leaves the machine.
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../src/notes-sync.js');

const note = (id, extra) => Object.assign({ id, anchor: { quote: id, prefix: '', suffix: '' }, created: '2026-01-01T00:00:00.000Z' }, extra);
const at = (iso) => new Date(iso);

test('a paper has the same key on every device', () => {
  assert.equal(S.paperKey({ name: 'arXiv-2301.00001v3.tex' }), 'arxiv:2301.00001');
  assert.equal(S.paperKey({ arxiv: '2301.00001' }), 'arxiv:2301.00001');
  assert.equal(S.paperKey({ name: 'arXiv-math-0501001v1.tex' }), 'arxiv:math-0501001');
  assert.equal(S.paperKey({ github: 'me/thesis/ch1/main.tex', name: 'main.tex' }), 'github:me/thesis/ch1/main.tex');
  const src = '\\documentclass{article}\n\\title{On   a\n  Bound}% draft\n\\begin{document}x\\end{document}';
  const k = S.paperKey({ name: 'C:\\papers\\main.tex', source: src });
  assert.match(k, /^tex:main\.tex#[0-9a-f]{8}$/);
  // the same title, laid out differently, in a file of the same name elsewhere
  assert.equal(S.paperKey({ name: 'main.tex', source: '\\title{On a Bound}' }), k);
  assert.notEqual(S.paperKey({ name: 'main.tex', source: '\\title{Another}' }), k);
  assert.equal(S.paperKey({ name: 'notes.tex', source: 'no title' }), 'tex:notes.tex');
  assert.equal(S.paperKey({ name: 'welcome.tex' }), null);
  assert.equal(S.paperKey({}), null);
  assert.equal(S.titleOf('\\title[Short]{A {nested} title}'), 'A {nested} title');
});

test('track stamps changed notes and remembers deleted ones', () => {
  let r = S.empty('arxiv:1');
  r = S.track(r, [note('a'), note('b')], at('2026-02-01T00:00:00Z'));
  assert.deepEqual(r.notes.map((n) => n.updated), ['2026-02-01T00:00:00.000Z', '2026-02-01T00:00:00.000Z']);
  // b is edited, a is not; then a is deleted
  r = S.track(r, [note('a'), note('b', { note: 'why?' })], at('2026-02-02T00:00:00Z'));
  assert.deepEqual(r.notes.map((n) => n.updated), ['2026-02-01T00:00:00.000Z', '2026-02-02T00:00:00.000Z']);
  r = S.track(r, [r.notes[1]], at('2026-02-03T00:00:00Z'));
  assert.deepEqual(r.notes.map((n) => n.id), ['b']);
  assert.deepEqual(r.deleted, { a: '2026-02-03T00:00:00.000Z' });
});

test('two devices editing at once: merged by id, later edits win, deletions stick', () => {
  const now = at('2026-03-01T00:00:00Z');
  const base = S.track(S.empty('k'), [note('a'), note('b'), note('c')], at('2026-02-01T00:00:00Z'));
  // laptop: edits a, deletes b, adds d
  const laptop = S.track(base, [note('a', { note: 'laptop' }), note('c'), note('d')], at('2026-02-10T00:00:00Z'));
  // phone: edits a later, edits c, adds e
  const phone = S.track(base, [note('a', { note: 'phone' }), note('b'), note('c', { color: 'pink' }), note('e')], at('2026-02-11T00:00:00Z'));
  const m1 = S.merge(laptop, phone, now);
  const m2 = S.merge(phone, laptop, now);
  const ids = (r) => r.notes.map((n) => n.id).sort();
  assert.deepEqual(ids(m1), ['a', 'c', 'd', 'e']);
  assert.deepEqual(ids(m2), ids(m1));
  assert.ok(S.equal(m1, m2));
  assert.equal(m1.notes.find((n) => n.id === 'a').note, 'phone');
  assert.equal(m1.notes.find((n) => n.id === 'c').color, 'pink');
  assert.ok(m1.deleted.b);
  // a note changed after another device deleted it comes back
  const revived = S.track(base, [note('b', { note: 'still needed' })], at('2026-02-20T00:00:00Z'));
  const m3 = S.merge(m1, revived, now);
  assert.ok(m3.notes.some((n) => n.id === 'b'));
  assert.equal(m3.deleted.b, undefined);
  // old deletions are forgotten
  assert.deepEqual(S.merge({ notes: [], deleted: { z: '2025-01-01T00:00:00Z' } }, null, now).deleted, {});
});

test('two different versions stamped the same moment: every device keeps the same one', () => {
  const t = '2026-03-01T10:00:00.000Z';
  const a = { notes: [note('n', { note: 'from the laptop', updated: t })], progress: { 'Theorem 1': { s: 'read', t } }, map: { pin: { 'Lemma 2': { d: 'uses', t } } } };
  const b = { notes: [note('n', { note: 'from the phone', updated: t })], progress: { 'Theorem 1': { s: 'understood', t } }, map: { pin: { 'Lemma 2': { d: 'both', t } } } };
  const ab = S.merge(a, b);
  const ba = S.merge(b, a);
  assert.ok(S.equal(ab, ba));
  assert.deepEqual(ab.notes.map((n) => n.note), ba.notes.map((n) => n.note));
  assert.deepEqual(ab.progress, ba.progress);
  assert.deepEqual(ab.map, ba.map);
});

test('a pin set deleted on one device and edited on another at the same moment stays deleted', () => {
  const t = '2026-03-01T10:00:00.000Z';
  const gone = { map: { view: { Seminar: { p: null, t } } } };
  const edited = { map: { view: { Seminar: { p: { 'label:thm': 'self' }, t } } } };
  assert.equal(S.merge(gone, edited).map.view.Seminar.p, null);
  assert.equal(S.merge(edited, gone).map.view.Seminar.p, null);
  const later = { map: { view: { Seminar: { p: { 'label:thm': 'self' }, t: '2026-03-01T10:00:01.000Z' } } } };
  assert.deepEqual(S.merge(gone, later).map.view.Seminar.p, { 'label:thm': 'self' });
});

test('the file: one paper, a bare list, or many papers', () => {
  const r = S.track(S.empty('arxiv:2301.00001', 'A title'), [note('a')], at('2026-02-01T00:00:00Z'));
  const back = S.parseFile(S.toFile(r));
  assert.deepEqual(Object.keys(back), ['arxiv:2301.00001']);
  assert.equal(back['arxiv:2301.00001'].title, 'A title');
  assert.equal(back['arxiv:2301.00001'].notes[0].id, 'a');
  // VS Code's older paper.texglass.json had no key: the caller's is used
  const old = JSON.stringify({ version: 1, notes: [note('x'), { bad: true }] });
  assert.deepEqual(Object.keys(S.parseFile(old, 'tex:p.tex')), ['tex:p.tex']);
  assert.equal(S.parseFile(old, 'tex:p.tex')['tex:p.tex'].notes.length, 1);
  assert.equal(S.parseFile(JSON.stringify([note('y')]), 'k').k.notes[0].id, 'y');
  const store = S.parseFile(S.toStore({ p1: r, p2: S.empty('p2') }));
  assert.deepEqual(Object.keys(store), ['p1']); // empty papers are left out
  assert.throws(() => S.parseFile('{"hello": 1}'), /not a TeXglass notes file/);
  assert.throws(() => S.parseFile('nope'), SyntaxError);
});

/** A fake api.github.com with one account's gists. */
function fakeGitHub(token) {
  const gists = new Map();
  let n = 0;
  const calls = [];
  const reply = (status, body) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
  async function fetch(url, init) {
    const method = (init && init.method) || 'GET';
    calls.push(method + ' ' + url.replace('https://api.github.com', ''));
    if (init.headers.Authorization !== 'Bearer ' + token) return reply(401, {});
    const u = new URL(url);
    const body = init.body ? JSON.parse(init.body) : null;
    if (u.pathname === '/gists' && method === 'GET') return reply(200, [...gists.values()].map((g) => ({ id: g.id, files: Object.fromEntries(Object.keys(g.files).map((f) => [f, {}])) })));
    if (u.pathname === '/gists' && method === 'POST') {
      assert.equal(body.public, false);
      const g = { id: 'g' + ++n, files: {} };
      for (const [f, v] of Object.entries(body.files)) g.files[f] = { content: v.content };
      gists.set(g.id, g);
      return reply(201, g);
    }
    const m = /^\/gists\/(\w+)$/.exec(u.pathname);
    const g = m && gists.get(m[1]);
    if (!g) return reply(404, {});
    if (method === 'GET') return reply(200, g);
    if (method === 'PATCH') {
      for (const [f, v] of Object.entries(body.files)) g.files[f] = { content: v.content };
      return reply(200, g);
    }
    return reply(405, {});
  }
  return { fetch, gists, calls };
}

test('sync through a private gist: made once, found again, merged both ways', async () => {
  const gh = fakeGitHub('t0k');
  const laptop = S.gist('t0k', { fetch: gh.fetch });
  const a = S.track(S.empty('arxiv:1'), [note('a')], at('2026-02-01T00:00:00Z'));
  const out1 = await laptop.sync('arxiv:1', a);
  assert.deepEqual(out1.notes.map((x) => x.id), ['a']);
  assert.equal(gh.gists.size, 1);
  assert.ok(gh.gists.get(laptop.id()).files['texglass-notes.json'].content.includes('"arxiv:1"'));

  // Another device finds the same gist, adds a note, and gets the laptop's.
  const phone = S.gist('t0k', { fetch: gh.fetch });
  const b = S.track(S.empty('arxiv:1'), [note('b')], at('2026-02-02T00:00:00Z'));
  const out2 = await phone.sync('arxiv:1', b);
  assert.equal(gh.gists.size, 1);
  assert.deepEqual(out2.notes.map((x) => x.id).sort(), ['a', 'b']);
  // and the laptop now sees both
  const out3 = await laptop.sync('arxiv:1', out1);
  assert.deepEqual(out3.notes.map((x) => x.id).sort(), ['a', 'b']);

  // Nothing new: no write.
  const before = gh.calls.filter((c) => c.startsWith('PATCH')).length;
  await laptop.sync('arxiv:1', out3);
  assert.equal(gh.calls.filter((c) => c.startsWith('PATCH')).length, before);

  // Every paper at once.
  const all = await phone.sync(null, { 'tex:x.tex': S.track(S.empty('tex:x.tex'), [note('x')], at('2026-02-03T00:00:00Z')) });
  assert.deepEqual(Object.keys(all), ['tex:x.tex']);
  assert.deepEqual(Object.keys(await laptop.read()).sort(), ['arxiv:1', 'tex:x.tex']);
});

test('scratch pad boards kept as notes stay on this device: never in the gist, never deleted by its absence', async () => {
  const gh = fakeGitHub('t0k');
  const laptop = S.gist('t0k', { fetch: gh.fetch });
  const board = { v: 1, h: 300, s: [{ c: 'blue', w: 2.4, d: 'M0 0L10 10' }], i: [] };
  const mine = S.track(S.empty('arxiv:1'), [note('a'), note('b', { note: '', board })], at('2026-02-01T00:00:00Z'));
  const out = await laptop.sync('arxiv:1', mine);
  assert.deepEqual(out.notes.map((x) => x.id).sort(), ['a', 'b'], 'kept here');
  const stored = gh.gists.get(laptop.id()).files['texglass-notes.json'].content;
  assert.ok(!stored.includes('"board"') && !stored.includes('"b"'), 'not in the gist');
  // nothing new to write on the next sync, though the gist lacks the board
  const before = gh.calls.filter((c) => c.startsWith('PATCH')).length;
  const again = await laptop.sync('arxiv:1', out);
  assert.equal(gh.calls.filter((c) => c.startsWith('PATCH')).length, before);
  assert.ok(again.notes.some((x) => x.board));
  // another device (an older viewer included) never sees it, so cannot delete it
  const phone = S.gist('t0k', { fetch: gh.fetch });
  const theirs = await phone.sync('arxiv:1', S.track(S.empty('arxiv:1'), [note('c')], at('2026-02-02T00:00:00Z')));
  assert.deepEqual(theirs.notes.map((x) => x.id).sort(), ['a', 'c']);
  assert.ok((await laptop.sync('arxiv:1', again)).notes.some((x) => x.id === 'b' && x.board));
  assert.deepEqual(S.withoutLocalOnly({ k: again }).k.notes.map((x) => x.id), ['a']);
});

test('sync: a wrong token says so, and a deleted gist is made again', async () => {
  const gh = fakeGitHub('right');
  await assert.rejects(S.gist('wrong', { fetch: gh.fetch }).sync('k', S.empty('k')), (e) => e.auth && /Sign in again/.test(e.message));
  const g = S.gist('right', { fetch: gh.fetch, gistId: 'gone' });
  const out = await g.sync('k', S.track(S.empty('k'), [note('a')]));
  assert.equal(out.notes.length, 1);
  assert.notEqual(g.id(), 'gone');
  assert.equal(gh.gists.size, 1);
});

test('reading progress rides along: merged result by result, later wins, kept in files and the gist', () => {
  const a = Object.assign(S.empty('arxiv:1'), {
    progress: { 'label:lem:a': { s: 'read', t: '2026-11-01T00:00:00Z' }, 'label:thm': { s: 'skimmed', q: true, t: '2026-11-03T00:00:00Z' } },
  });
  const b = Object.assign(S.empty('arxiv:1'), {
    progress: { 'label:lem:a': { s: 'understood', t: '2026-11-02T00:00:00Z' }, 'label:thm': { s: 'read', t: '2026-11-02T00:00:00Z' }, bad: { s: 'nonsense' } },
  });
  const m = S.merge(a, b);
  assert.deepEqual(m.progress, {
    'label:lem:a': { s: 'understood', t: '2026-11-02T00:00:00Z' },
    'label:thm': { s: 'skimmed', q: true, t: '2026-11-03T00:00:00Z' },
  });
  assert.equal(S.equal(m, a), false);
  assert.equal(S.equal(m, S.merge(m, a)), true);
  // a record with only progress is worth keeping, and survives a file and the gist's store
  assert.equal(S.isEmpty(m), false);
  assert.equal(S.isEmpty(S.empty('x')), true);
  const back = S.parseFile(S.toFile(m), 'arxiv:1')['arxiv:1'];
  assert.deepEqual(back.progress, m.progress);
  const store = S.parseFile(S.toStore({ 'arxiv:1': m }));
  assert.deepEqual(store['arxiv:1'].progress, m.progress);
  // notes changing do not lose it
  const tracked = S.track(m, []);
  assert.deepEqual(tracked.progress, m.progress);
});

test('the map changes ride along with the notes and merge entry by entry', () => {
  const N = require('../src/notes-sync.js');
  const a = { notes: [], map: {
    pos: { 'label:a': { x: 10, y: 20, t: '2026-01-01T00:00:00Z' } },
    pin: { 'label:main': { d: 'uses', t: '2026-01-01T00:00:00Z' }, bogus: { d: 'sideways' } },
    view: { Proof: { p: { 'label:main': 'uses', 'eq:(2)': 'self' }, t: '2026-01-01T00:00:00Z' } },
  } };
  const b = { notes: [], map: {
    pos: { 'label:a': { t: '2026-01-02T00:00:00Z' } }, // moved back later on another device
    pin: { 'label:main': { d: '', t: '2025-12-01T00:00:00Z' } }, // an older unpin loses
    link: { 'label:b > label:main': { s: 'add', t: '2026-01-01T00:00:00Z' }, nolink: { s: 'add' } },
  } };
  const m = N.merge(a, b).map;
  assert.equal(m.pos['label:a'].x, undefined);
  assert.equal(m.pin['label:main'].d, 'uses');
  assert.equal(m.pin.bogus, undefined);
  assert.equal(m.link['label:b > label:main'].s, 'add');
  assert.equal(m.link.nolink, undefined);
  assert.deepEqual(m.view.Proof.p, { 'label:main': 'uses', 'eq:(2)': 'self' });
  assert.equal(N.isEmpty({ notes: [], map: {} }), true);
  assert.equal(N.isEmpty({ notes: [], map: { pin: { k: { d: 'self' } } } }), false);
  const back = Object.values(N.parseFile(N.toFile({ paper: 'tex:x', notes: [], map: m })))[0];
  assert.deepEqual(back.map, N.cleanMap(m));
  assert.ok(!N.equal({ notes: [], map: {} }, { notes: [], map: m }));
  const store = JSON.parse(N.toStore({ k: { notes: [], map: m } }));
  assert.ok(store.papers.k.map.view.Proof);
});

test('pin sets, the reading order and notes on pins ride along too', () => {
  const N = require('../src/notes-sync.js');
  const a = { notes: [], map: {
    pin: { 'm:R': { d: 'self', t: '2026-01-01T00:00:00Z' } }, // a Notation row is a pin like the others
    note: { 'label:main': { n: '  start   here ', o: 1, t: '2026-01-01T00:00:00Z' }, 'text:n1': { n: 'x'.repeat(300), o: 0, t: '2026-01-01T00:00:00Z' } },
    view: { Talk: { p: { 'label:main': 'self', 'm:R': 'self' }, x: ['n1', 'n1', 7], o: ['text:n1', 'label:main'], t: '2026-01-01T00:00:00Z' } },
  } };
  const b = { notes: [], map: {
    note: { 'label:main': { n: 'start with the proof', o: 'first', t: '2026-01-02T00:00:00Z' } }, // later wins; a bad order goes
  } };
  const m = N.merge(a, b).map;
  assert.deepEqual(m.pin['m:R'], { d: 'self', t: '2026-01-01T00:00:00Z' });
  assert.deepEqual(m.note['label:main'], { n: 'start with the proof', o: null, t: '2026-01-02T00:00:00Z' });
  assert.equal(m.note['text:n1'].n.length, 200, 'a note is one line');
  assert.deepEqual(m.view.Talk.x, ['n1'], 'passages by id, once');
  assert.deepEqual(m.view.Talk.o, ['text:n1', 'label:main']);
  assert.deepEqual(N.cleanMap({ note: { k: { n: 'a\nb' } } }).note.k, { n: 'a b', o: null });
});

test('clearing a paper wins every merge, so it reaches every synced device', () => {
  const T = '2026-01-01T00:00:00.000Z';
  const rec = {
    paper: 'arxiv:2601.00001',
    notes: [note('a'), note('b', { pin: true }), note('c', { kind: 'check' })],
    deleted: {},
    progress: { 'label:thm': { s: 'read', t: T } },
    map: {
      pin: { 'label:thm': { d: 'self', t: T }, 'm:R': { d: 'self', t: T } },
      pos: { 'label:thm': { x: 1, y: 2, t: T } },
      hide: { 'label:lem': { h: true, t: T } },
      link: { 'a > b': { s: 'add', t: T } },
      view: { Talk: { p: { 'label:thm': 'self' }, t: T } },
      note: { 'label:thm': { n: 'start here', o: 0, t: T } },
    },
  };
  assert.deepEqual(S.counts(rec), { notes: 2, pins: 3, sets: 1, progress: 1, checks: 1, map: 3 });
  const now = at('2026-02-01T00:00:00Z');
  const c = S.clear(rec, null, now);
  assert.deepEqual(c.notes, []);
  assert.deepEqual(Object.keys(c.deleted).sort(), ['a', 'b', 'c']);
  assert.ok(S.isBlank(c), 'nothing left to see');
  assert.ok(!S.isEmpty(c), 'but the tombstones are kept for sync');
  assert.deepEqual(S.counts(c), { notes: 0, pins: 0, sets: 0, progress: 0, checks: 0, map: 0 });
  // Another device still has the old copy: merging either way keeps it cleared.
  for (const m of [S.merge(rec, c), S.merge(c, rec)]) {
    assert.ok(S.isBlank(m));
    assert.deepEqual(S.counts(m), S.counts(c));
  }
  // ... and through the gist's file
  const back = S.parseFile(S.toStore({ [rec.paper]: c }))[rec.paper];
  assert.ok(S.isBlank(S.merge(rec, back)));
  // A note made after the clearing (on another device) stays.
  const later = note('d', { created: '2026-03-01T00:00:00.000Z' });
  const m2 = S.merge(c, Object.assign({}, rec, { notes: rec.notes.concat(later) }));
  assert.deepEqual(m2.notes.map((n) => n.id), ['d']);
});

test('clearing only some parts leaves the rest', () => {
  const T = '2026-01-01T00:00:00.000Z';
  const rec = {
    notes: [note('a'), note('b', { pin: true }), note('c', { kind: 'check' })],
    progress: { 'label:thm': { s: 'read', t: T } },
    map: { pin: { 'label:thm': { d: 'self', t: T } } },
  };
  const now = at('2026-02-01T00:00:00Z');
  const pins = S.clear(rec, { pins: true }, now);
  assert.deepEqual(pins.notes.map((n) => n.id), ['a', 'b', 'c'], 'notes stay');
  assert.ok(!pins.notes[1].pin, 'a pinned passage is unpinned, its highlight stays');
  assert.equal(pins.notes[1].updated, now.toISOString());
  assert.equal(pins.map.pin['label:thm'].d, '');
  assert.equal(pins.progress['label:thm'].s, 'read');
  const notes = S.clear(rec, { notes: true }, now);
  assert.deepEqual(notes.notes.map((n) => n.id), ['c'], 'ticks belong to progress');
  assert.equal(notes.map.pin['label:thm'].d, 'self');
  const prog = S.clear(rec, { progress: true }, now);
  assert.deepEqual(prog.notes.map((n) => n.id), ['a', 'b']);
  assert.equal(prog.progress['label:thm'].s, 'unread');
  // Something changed after the moment of clearing is left alone.
  const newer = { notes: [note('x', { updated: '2026-03-01T00:00:00.000Z' })], map: { pin: { k: { d: 'self', t: '2026-03-01T00:00:00.000Z' } } } };
  const kept = S.clear(newer, null, now);
  assert.deepEqual(kept.notes.map((n) => n.id), ['x']);
  assert.equal(kept.map.pin.k.d, 'self');
  // The saved-papers list shares the gist but is not a paper.
  assert.ok(S.isPaperKey('arxiv:1') && S.isPaperKey('tex:a.tex#1') && S.isPaperKey('github:o/r/p.tex'));
  assert.ok(!S.isPaperKey('library'));
});

test('normal Gist sync leaves unreadable or incomplete remote notes untouched', async () => {
  for (const stored of [
    { content: '{"papers":{"arxiv:1":' },
    { content: S.toStore({}), truncated: true },
  ]) {
    const gh = fakeGitHub('tok');
    const gist = S.gist('tok', { fetch: gh.fetch });
    await gist.read();
    const file = gh.gists.get(gist.id()).files;
    file['texglass-notes.json'] = stored;
    const key = 'arxiv:1';
    const local = S.track(S.empty(key), [note('local')]);
    await assert.rejects(gist.sync(key, local), /Could not read/);
    assert.equal(gh.calls.filter((c) => c.startsWith('PATCH')).length, 0);
    assert.deepEqual(file['texglass-notes.json'], stored);
  }
});

test('a big notes file that GitHub sends truncated is fetched from raw_url without a token header', async () => {
  // GitHub's API cuts files over 1 MB short and points to raw_url. The raw host
  // refuses the CORS preflight that an Authorization header needs, so a browser
  // fails such a fetch outright ("Could not reach GitHub").
  const gh = fakeGitHub('tok');
  const key = 'arxiv:1';
  await S.gist('tok', { fetch: gh.fetch }).sync(key, S.track(S.empty(key), [note('there')]));
  const g = [...gh.gists.values()][0];
  const full = g.files['texglass-notes.json'].content;
  g.files['texglass-notes.json'] = { content: full.slice(0, 10), truncated: true, raw_url: 'https://gist.githubusercontent.com/me/' + g.id + '/raw/abc/texglass-notes.json' };
  const raw = [];
  const browser = async (url, init) => {
    if (!url.startsWith('https://gist.githubusercontent.com/')) return gh.fetch(url, init);
    raw.push(url);
    if (init && init.headers && Object.keys(init.headers).length) throw new TypeError('Failed to fetch');
    return { ok: true, status: 200, text: async () => full };
  };
  const out = await S.gist('tok', { fetch: browser }).sync(key, S.track(S.empty(key), [note('here')]));
  assert.equal(raw.length > 0, true);
  assert.deepEqual(out.notes.map((x) => x.id).sort(), ['here', 'there']);
});

test('sync carries the newer deletion time, even when both copies deleted the same note', async () => {
  const gh = fakeGitHub('tok');
  const g = S.gist('tok', { fetch: gh.fetch });
  const k = 'arxiv:1';
  const now = new Date();
  const earlier = new Date(now.getTime() - 2000).toISOString();
  const latest = now.toISOString();
  const deleted = (t) => ({ ...S.empty(k), deleted: { a: t } });
  await g.sync(k, deleted(earlier));
  await g.sync(k, deleted(latest));
  assert.equal((await g.read())[k].deleted.a, latest);
});

test('bookmark sync rebases before PATCH when another device has already changed the gist', async () => {
  const L = require('../src/library.js');
  const a = { key: 'arxiv:a', title: 'Removed on phone' };
  const base = L.addEntry(null, a, at('2026-01-01T00:00:00Z'));
  const laptop = L.addEntry(base, { key: 'arxiv:b', title: 'Added on laptop' }, at('2026-01-03T00:00:00Z'));
  const phone = L.addEntry(L.removeEntry(base, a.key, at('2026-01-02T00:00:00Z')),
    { key: 'arxiv:c', title: 'Added on phone' }, at('2026-01-02T00:00:00Z'));
  let reads = 0;
  const patches = [];
  const gist = S.gist('tok', { gistId: 'g1', fetch: async (url, init) => {
    assert.equal(url, 'https://api.github.com/gists/g1');
    let response;
    if (init.method === 'GET') {
      const first = ++reads === 1;
      response = { id: 'g1', history: first ? [{ version: 'v1' }] : [{ version: 'v2' }, { version: 'v1' }],
        files: { [S.GIST_FILE]: { content: S.toStore({ library: first ? base : phone }) } } };
    } else {
      const files = JSON.parse(init.body).files;
      patches.push(S.parseFile(files[S.GIST_FILE].content).library);
      response = { id: 'g1', history: [{ version: 'v3' }, { version: 'v2' }, { version: 'v1' }], files };
    }
    return { ok: true, status: 200, json: async () => response };
  } });
  const merged = await gist.sync(L.LIST_KEY, laptop);
  const ids = (r) => L.entries(r).map((e) => e.key).sort();
  assert.deepEqual(ids(merged), ['arxiv:b', 'arxiv:c']);
  assert.equal(patches.length, 1);
  assert.deepEqual(ids(patches[0]), ['arxiv:b', 'arxiv:c'], 'the stale snapshot is never uploaded');
  assert.equal(patches[0].deleted[a.key], phone.deleted[a.key]);
});

test('bookmark sync reports continuous contention instead of claiming success', async () => {
  const L = require('../src/library.js');
  let reads = 0;
  let writes = 0;
  const gist = S.gist('tok', { gistId: 'g1', fetch: async (url, init) => {
    if (init.method === 'PATCH') writes++;
    const version = String(++reads);
    return { ok: true, status: 200, json: async () => ({ id: 'g1', history: [{ version }],
      files: { [S.GIST_FILE]: { content: S.toStore({}) } } }) };
  } });
  await assert.rejects(gist.sync(L.LIST_KEY, L.addEntry(null, { key: 'arxiv:a' })), /Another device kept changing/);
  assert.equal(writes, 0);
});
