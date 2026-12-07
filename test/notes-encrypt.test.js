'use strict';
// End-to-end encryption of the notes gist (src/notes-sync.js): the gist holds
// only ciphertext, devices without the passphrase are told so and write
// nothing, older clients cannot overwrite it, and papers from private
// repositories reach the gist only while it is encrypted. The gist is played
// by a fake api.github.com; no request leaves the machine.
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../src/notes-sync.js');

const note = (id, extra) => Object.assign({ id, anchor: { quote: id, prefix: '', suffix: '' }, created: '2026-01-01T00:00:00.000Z' }, extra);
const at = (iso) => new Date(iso);
const rec = (key, ids, iso) => S.track(S.empty(key), ids.map((i) => note(i)), at(iso || '2026-02-01T00:00:00Z'));

function fakeGitHub(token) {
  const gists = new Map();
  const snaps = new Map(); // version -> files, as GitHub keeps every revision
  let n = 0;
  let v = 0;
  const commit = (g) => {
    const version = 'v' + ++v;
    snaps.set(version, JSON.parse(JSON.stringify(g.files)));
    g.history = [{ version }].concat(g.history || []);
  };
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
      const g = { id: 'g' + ++n, public: false, files: {} };
      for (const [f, x] of Object.entries(body.files)) g.files[f] = { content: x.content };
      commit(g);
      gists.set(g.id, g);
      return reply(201, g);
    }
    const past = /^\/gists\/(\w+)\/(\w+)$/.exec(u.pathname);
    if (past && method === 'GET') return snaps.has(past[2]) ? reply(200, { id: past[1], files: snaps.get(past[2]) }) : reply(404, {});
    const m = /^\/gists\/(\w+)$/.exec(u.pathname);
    const g = m && gists.get(m[1]);
    if (!g) return reply(404, {});
    if (method === 'GET') {
      const copy = reply(200, JSON.parse(JSON.stringify(g)));
      if (hooks.afterGet) hooks.afterGet(g);
      return copy;
    }
    if (method === 'DELETE') { gists.delete(g.id); return reply(204, null); }
    if (method === 'PATCH' && hooks.failPatch && hooks.failPatch(g, body)) return reply(502, {});
    if (method === 'PATCH') {
      for (const [f, x] of Object.entries(body.files)) {
        if (x === null) delete g.files[f];
        else g.files[f] = { content: x.content };
      }
      commit(g);
      if (hooks.afterPatch) hooks.afterPatch(g);
      return reply(200, g);
    }
    return reply(405, {});
  }
  const only = () => [...gists.values()][0];
  const hooks = {};
  /** As another device writing to a gist: a new revision. */
  const edit = (gid, name, content) => { const g = gists.get(gid); g.files[name] = { content }; commit(g); };
  return { fetch, gists, calls, only, hooks, edit };
}

const everything = (g) => Object.values(g.files).map((f) => f.content).join('\n');

test('a lock from a passphrase: same salt, same key; can be exported and imported (VS Code)', async () => {
  const a = await S.deriveLock('correct horse', null, true);
  assert.equal(a.iterations, S.KDF_ITERATIONS);
  const b = await S.deriveLock('correct horse', { salt: a.salt, iterations: a.iterations }, true);
  const env = S.envelopeOf(await S.seal(a, 'hello', 'texglass-notes.json'));
  assert.equal(await S.unseal(b, env, 'texglass-notes.json'), 'hello');
  // the file name is bound in: an envelope cannot stand in for another file
  await assert.rejects(S.unseal(b, env, 'texglass-slides.json'), (e) => e.locked === 'wrong');
  const c = await S.deriveLock('wrong horse', { salt: a.salt }, false);
  await assert.rejects(S.unseal(c, env, 'texglass-notes.json'), (e) => e.locked === 'wrong');
  const back = await S.importLock(await S.exportLock(a));
  assert.equal(await S.unseal(back, env, 'texglass-notes.json'), 'hello');
  // a tampered file cannot weaken the key
  await assert.rejects(S.deriveLock('x', { salt: a.salt, iterations: 1000 }), /unsafe/);
});

test('turning encryption on moves the notes into a new encrypted gist; the plain one is kept until removed', async () => {
  const gh = fakeGitHub('t');
  const laptop = S.gist('t', { fetch: gh.fetch });
  await laptop.sync('arxiv:1', rec('arxiv:1', ['secret-note']));
  const oldId = laptop.id();
  assert.match(everything(gh.only()), /secret-note/);

  const lock = await S.deriveLock('pass phrase');
  const r = await laptop.encrypt(lock);
  assert.equal(r.kept, oldId);
  assert.ok(gh.gists.get(oldId).files['texglass-moved.json'], 'the old gist is marked as moved, its notes kept');
  assert.match(everything(gh.gists.get(oldId)), /secret-note/);
  assert.deepEqual(laptop.strays(), [oldId]);
  const g = gh.gists.get(laptop.id());
  assert.notEqual(g.id, oldId);
  assert.doesNotMatch(everything(g), /secret-note|arxiv:1/);
  assert.ok(g.files['texglass-notes.encrypted.json']);
  // no plain file at all: an older TeXglass does not find this gist
  assert.equal(g.files['texglass-notes.json'], undefined);
  assert.equal(laptop.encrypted(), true);
  // and syncing goes on, encrypted
  const out = await laptop.sync('arxiv:1', rec('arxiv:1', ['another'], '2026-02-02T00:00:00Z'));
  assert.deepEqual(out.notes.map((x) => x.id).sort(), ['another', 'secret-note']);
  assert.doesNotMatch(everything(g), /secret-note|another/);
  // the reader removes the plain copy (after updating every device)
  assert.deepEqual(await laptop.removeStrays(), { removed: 1, retained: 0, kept: 0 });
  assert.deepEqual([...gh.gists.keys()], [g.id]);
});

test('another device without the passphrase is told, writes nothing, and opens it with the passphrase', async () => {
  const gh = fakeGitHub('t');
  const laptop = S.gist('t', { fetch: gh.fetch });
  await laptop.sync('arxiv:1', rec('arxiv:1', ['a']));
  await laptop.encrypt(await S.deriveLock('pass phrase'));

  const phone = S.gist('t', { fetch: gh.fetch });
  const patches = gh.calls.filter((c) => c.startsWith('PATCH')).length;
  await assert.rejects(phone.sync('arxiv:1', rec('arxiv:1', ['b'])), (e) => e.locked === 'needed');
  assert.equal(gh.calls.filter((c) => c.startsWith('PATCH')).length, patches, 'nothing written');
  await assert.rejects(phone.unlock('wrong'), (e) => e.locked === 'wrong');
  const lock = await phone.unlock('pass phrase');
  assert.ok(lock && lock.key);
  const out = await phone.sync('arxiv:1', rec('arxiv:1', ['b'], '2026-02-02T00:00:00Z'));
  assert.deepEqual(out.notes.map((x) => x.id).sort(), ['a', 'b']);

  // a third device remembers the lock (as a browser keeps the key in IndexedDB)
  const tablet = S.gist('t', { fetch: gh.fetch, lock });
  assert.deepEqual(Object.keys(await tablet.read()), ['arxiv:1']);
});

test('plain text found in an encrypted gist is taken in and removed', async () => {
  const gh = fakeGitHub('t');
  const lock = await S.deriveLock('pass phrase');
  const laptop = S.gist('t', { fetch: gh.fetch, lock });
  await laptop.sync('arxiv:1', rec('arxiv:1', ['a']));
  const g = gh.only();
  assert.deepEqual(Object.keys(g.files), ['texglass-notes.encrypted.json']);
  g.files['texglass-notes.json'] = { content: S.toStore({ 'arxiv:2': rec('arxiv:2', ['by-hand']) }) };
  await laptop.sync(null, {});
  const read = await S.gist('t', { fetch: gh.fetch, lock }).read();
  assert.deepEqual(Object.keys(read).sort(), ['arxiv:1', 'arxiv:2']);
  assert.equal(gh.only().files['texglass-notes.json'], undefined, 'plain copy removed');
});

test('scratch pad boards kept as notes stay on this device while the gist is encrypted too', async () => {
  const gh = fakeGitHub('t');
  const g = S.gist('t', { fetch: gh.fetch });
  await g.sync('arxiv:1', rec('arxiv:1', ['a']));
  await g.encrypt(await S.deriveLock('pass phrase'));
  const board = { v: 1, h: 300, s: [{ c: 'red', w: 2.4, d: 'M0 0L10 10' }], i: [] };
  const mine = S.track(S.empty('arxiv:1'), [note('a'), note('b', { note: '', board })], at('2026-02-03T00:00:00Z'));
  const out = await g.sync('arxiv:1', mine);
  assert.ok(out.notes.some((x) => x.board), 'kept here');
  const back = await g.read();
  assert.deepEqual(back['arxiv:1'].notes.map((x) => x.id), ['a'], 'not in the encrypted gist');
});

test('private papers go to the gist only while it is encrypted', async () => {
  const key = S.paperKey({ github: 'me/thesis/main.tex', private: true });
  assert.equal(key, 'private:github:me/thesis/main.tex');
  assert.ok(S.isPaperKey(key) && S.isPrivateKey(key));
  const bookmarks = { paper: 'library', title: '', notes: [
    { id: key, kind: 'saved', anchor: { title: 'Thesis' }, created: '2026-01-01T00:00:00Z' },
    { id: 'arxiv:1', kind: 'saved', anchor: { title: 'Public' }, created: '2026-01-01T00:00:00Z' },
  ], deleted: { 'private:github:me/old/main.tex': '2026-01-01T00:00:00Z' } };
  const collected = { paper: 'collections', notes: [{ id: 'c|' + key + '|thm:1', kind: 'collect', anchor: { paper: key, key: 'thm:1' }, created: '2026-01-01T00:00:00Z' }], deleted: {} };

  const gh = fakeGitHub('t');
  const plain = S.gist('t', { fetch: gh.fetch });
  const out = await plain.sync(null, { [key]: rec(key, ['p']), library: bookmarks, collections: collected });
  // kept locally (what sync returns), never sent
  assert.ok(out[key] && out.library.notes.length === 2);
  assert.doesNotMatch(everything(gh.only()), /thesis|Thesis/);
  assert.match(everything(gh.only()), /Public/);

  await plain.encrypt(await S.deriveLock('pass phrase'));
  await plain.sync(null, { [key]: rec(key, ['p']), library: bookmarks });
  const back = await plain.read();
  assert.ok(back[key]);
  assert.equal(back.library.notes.length, 2);

  // turning encryption off leaves private papers out of the plain file again
  await plain.decrypt();
  assert.doesNotMatch(everything(gh.only()), /thesis|Thesis/);
  assert.match(everything(gh.only()), /Public/);
});

test('turning encryption off reaches devices that hold the key; a forged marker does not', async () => {
  const gh = fakeGitHub('t');
  const lock = await S.deriveLock('pass phrase');
  const laptop = S.gist('t', { fetch: gh.fetch, lock });
  await laptop.sync('arxiv:1', rec('arxiv:1', ['a']));
  const phone = S.gist('t', { fetch: gh.fetch, lock });
  await phone.read();
  assert.equal(phone.encrypted(), true);

  await laptop.decrypt();
  assert.match(gh.only().files['texglass-notes.json'].content, /"a"/);
  await phone.read();
  assert.equal(phone.encrypted(), false);
  assert.equal(phone.turnedOff(), true, 'the phone should forget its key');
  // a device without a key just syncs in plain text
  const fresh = S.gist('t', { fetch: gh.fetch });
  assert.deepEqual(Object.keys(await fresh.read()), ['arxiv:1']);

  // someone with only the token deletes the encrypted file or forges "off": a device with the key keeps encrypting
  const gh2 = fakeGitHub('t');
  const dev = S.gist('t', { fetch: gh2.fetch, lock });
  await dev.sync('arxiv:1', rec('arxiv:1', ['a']));
  const g = gh2.only();
  delete g.files['texglass-notes.encrypted.json'];
  await dev.sync('arxiv:1', rec('arxiv:1', ['a', 'b'], '2026-02-03T00:00:00Z'));
  assert.ok(g.files['texglass-notes.encrypted.json'], 'encrypted again');
  assert.doesNotMatch(everything(g), /"b"/);
  const other = await S.deriveLock('attacker');
  g.files['texglass-notes.encrypted.json'] = { content: await S.seal(other, '{"off":true}', 'texglass-notes.json', true) };
  await assert.rejects(dev.read(), (e) => e.locked === 'changed');
});

test('a lost passphrase: start again from this device, discarding what cannot be opened', async () => {
  const gh = fakeGitHub('t');
  await S.gist('t', { fetch: gh.fetch, lock: await S.deriveLock('forgotten') }).sync('arxiv:1', rec('arxiv:1', ['a']));
  const dev = S.gist('t', { fetch: gh.fetch });
  const fresh = await S.deriveLock('new one');
  await assert.rejects(dev.encrypt(fresh), (e) => e.locked === 'needed');
  await dev.encrypt(fresh, { discard: true });
  assert.equal(gh.gists.size, 2, 'the unreadable one is kept until removed');
  const out = await dev.sync('arxiv:2', rec('arxiv:2', ['mine']));
  assert.deepEqual(out.notes.map((x) => x.id), ['mine']);
  assert.deepEqual(Object.keys(await dev.read()), ['arxiv:2']);
  // a device looking afresh finds the new one, not the one marked as moved
  const other = S.gist('t', { fetch: gh.fetch, lock: fresh });
  assert.deepEqual(Object.keys(await other.read()), ['arxiv:2']);
});

test('slide decks are encrypted too', async () => {
  const gh = fakeGitHub('t');
  const lock = await S.deriveLock('pass phrase');
  const g = S.gist('t', { fetch: gh.fetch, lock });
  const decks = { paper: 'slides', title: 'Slide decks', notes: [{ id: 'd1', kind: 'deck', anchor: { paper: 'arxiv:1', deck: { id: 'd1', title: 'Talk' } }, created: '2026-01-01T00:00:00Z' }], deleted: {} };
  await g.sync('slides', decks, { file: S.SLIDES_FILE, privateOnly: true });
  const files = gh.only().files;
  assert.ok(files['texglass-slides.encrypted.json']);
  assert.doesNotMatch(everything(gh.only()), /Talk/);
  const back = await S.gist('t', { fetch: gh.fetch, lock }).read(S.SLIDES_FILE);
  assert.equal(back.slides.notes[0].anchor.deck.title, 'Talk');
});

test('a plain gist is not written again and again for private papers it must not hold', async () => {
  const gh = fakeGitHub('t');
  const g = S.gist('t', { fetch: gh.fetch });
  const key = 'private:github:me/thesis/main.tex';
  const bookmarks = { paper: 'library', title: '', notes: [{ id: key, kind: 'saved', anchor: { title: 'Thesis' }, created: '2026-01-01T00:00:00Z' }], deleted: {} };
  await g.sync(null, { 'arxiv:1': rec('arxiv:1', ['a']), library: bookmarks });
  const patches = () => gh.calls.filter((c) => c.startsWith('PATCH')).length;
  const before = patches();
  await g.sync(key, rec(key, ['p']));
  await g.sync('library', bookmarks);
  assert.equal(patches(), before);
});

// The client of the base branch (before encryption), to check mixed versions.
function baseClient() {
  try {
    const src = require('child_process').execFileSync('git', ['show', 'origin/main:src/notes-sync.js'], { cwd: __dirname, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    if (/deriveLock/.test(src)) return null; // main has this change already
    const m = { exports: {} };
    new Function('module', 'exports', 'self', src)(m, m.exports, undefined);
    return m.exports;
  } catch (e) {
    return null;
  }
}

test('an older TeXglass never writes into the encrypted gist; its own plain gist is taken in and deleted', async (t) => {
  const Old = baseClient();
  if (!Old) { t.skip('base client not available'); return; }
  const gh = fakeGitHub('t');
  // both devices sync in plain text first
  const phone = Old.gist('t', { fetch: gh.fetch });
  await phone.sync('arxiv:1', rec('arxiv:1', ['a']));
  const oldPhoneId = phone.id();
  const laptop = S.gist('t', { fetch: gh.fetch });
  await laptop.sync('arxiv:1', rec('arxiv:1', ['a']));
  const lock = await S.deriveLock('pass phrase');
  await laptop.encrypt(lock);
  const vault = laptop.id();
  const vaultBefore = JSON.stringify(gh.gists.get(vault).files);

  // the old phone, with the old gist id remembered, makes its routine edit
  const phone2 = Old.gist('t', { fetch: gh.fetch, gistId: oldPhoneId });
  await phone2.sync('arxiv:1', rec('arxiv:1', ['a', 'old-edit'], '2026-03-01T00:00:00Z'));
  assert.notEqual(phone2.id(), vault, 'it did not find the encrypted gist');
  assert.equal(JSON.stringify(gh.gists.get(vault).files), vaultBefore, 'the encrypted gist was not touched');

  // the next sync of a current device takes that in, and keeps it (the old device may write again)
  const tablet = S.gist('t', { fetch: gh.fetch, lock, sweep: true });
  const got = await tablet.sync('arxiv:1', rec('arxiv:1', ['a']));
  assert.deepEqual(got.notes.map((x) => x.id).sort(), ['a', 'old-edit']);
  assert.ok(gh.gists.has(phone2.id()));
  assert.ok(tablet.strays().includes(phone2.id()));
  assert.doesNotMatch(everything(gh.gists.get(vault)), /old-edit/);
});

test('removing the plain copies loses no edit written to them meanwhile', async () => {
  const gh = fakeGitHub('t');
  const laptop = S.gist('t', { fetch: gh.fetch });
  await laptop.sync('arxiv:1', rec('arxiv:1', ['a']));
  const oldId = laptop.id();
  const lock = await S.deriveLock('pass phrase');
  await laptop.encrypt(lock);
  const vault = laptop.id();
  // an older device writes to the old gist right after it is read for the first time
  let once = true;
  gh.hooks.afterGet = (g) => {
    if (g.id !== oldId || !once) return;
    once = false;
    gh.edit(oldId, 'texglass-notes.json', S.toStore({ 'arxiv:1': rec('arxiv:1', ['a', 'late-edit'], '2026-03-01T00:00:00Z') }));
  };
  assert.equal((await laptop.removeStrays()).removed, 1);
  assert.equal(gh.gists.has(oldId), false);
  const back = await S.gist('t', { fetch: gh.fetch, lock }).read();
  assert.deepEqual(back['arxiv:1'].notes.map((x) => x.id).sort(), ['a', 'late-edit']);
});

test('a current device remembering the old gist asks for the passphrase and writes nothing there', async () => {
  const gh = fakeGitHub('t');
  const laptop = S.gist('t', { fetch: gh.fetch });
  await laptop.sync('arxiv:1', rec('arxiv:1', ['a']));
  const oldId = laptop.id();
  // the old gist holds a file of the reader's own, so it is kept anyway
  gh.edit(oldId, 'my-own.txt', 'hello');
  await laptop.encrypt(await S.deriveLock('pass phrase'));
  const before = JSON.stringify(gh.gists.get(oldId).files);
  const phone = S.gist('t', { fetch: gh.fetch, gistId: oldId, verify: true });
  await assert.rejects(phone.sync('arxiv:1', rec('arxiv:1', ['a', 'phone'], '2026-03-01T00:00:00Z')), (e) => e.locked === 'needed');
  assert.equal(JSON.stringify(gh.gists.get(oldId).files), before, 'nothing written in plain text');
  // even without the check asked for, the moved marker stops it
  const tablet = S.gist('t', { fetch: gh.fetch, gistId: oldId });
  await assert.rejects(tablet.sync('arxiv:1', rec('arxiv:1', ['x'])), (e) => e.locked === 'needed');
  assert.equal(JSON.stringify(gh.gists.get(oldId).files), before);
});

test('turning encryption on stops when a file of the old gist cannot be read', async () => {
  const gh = fakeGitHub('t');
  const g = S.gist('t', { fetch: gh.fetch });
  await g.sync('arxiv:1', rec('arxiv:1', ['a']));
  const oldId = g.id();
  // GitHub sends big files truncated, to fetch from raw_url; that fails once
  const file = gh.only().files['texglass-notes.json'];
  file.truncated = true;
  file.raw_url = 'https://gist.githubusercontent.com/raw/x';
  const failing = async (url, init) => (url.startsWith('https://gist.githubusercontent.com/')
    ? { ok: false, status: 503, text: async () => '' }
    : gh.fetch(url, init));
  const dev = S.gist('t', { fetch: failing, gistId: oldId });
  await assert.rejects(dev.encrypt(await S.deriveLock('pass phrase')), /Could not read texglass-notes\.json/);
  assert.deepEqual([...gh.gists.keys()], [oldId], 'the old gist is kept, no new one');
});

test('turning encryption off keeps private papers encrypted in an archive, and they come back', async () => {
  const gh = fakeGitHub('t');
  const lock = await S.deriveLock('pass phrase');
  const key = 'private:github:me/thesis/main.tex';
  // the laptop has a private paper's notes in the encrypted gist
  await S.gist('t', { fetch: gh.fetch, lock }).sync(key, rec(key, ['secret']));
  // the phone, which never opened that paper, turns encryption off
  const phone = S.gist('t', { fetch: gh.fetch, lock });
  const keptOff = await phone.decrypt();
  assert.ok(keptOff.papers[key], 'handed to the phone to keep');
  const g = gh.only();
  assert.doesNotMatch(g.files['texglass-notes.json'].content, /thesis|secret/);
  assert.ok(g.files[S.ARCHIVE_FILE]);
  assert.doesNotMatch(everything(g), /thesis|secret/);
  // on again from another device with the same passphrase: the private paper is back
  const fresh = await S.deriveLock('pass phrase');
  const tablet = S.gist('t', { fetch: gh.fetch });
  await tablet.encrypt(fresh, { passphrase: 'pass phrase' });
  const back = await tablet.read();
  assert.deepEqual(back[key].notes.map((x) => x.id), ['secret']);
  // with another passphrase the archive is carried over unopened
  const gh2 = fakeGitHub('t');
  await S.gist('t', { fetch: gh2.fetch, lock }).sync(key, rec(key, ['secret']));
  await S.gist('t', { fetch: gh2.fetch, lock }).decrypt();
  const other = S.gist('t', { fetch: gh2.fetch });
  await other.encrypt(await S.deriveLock('different one'), { passphrase: 'different one' });
  assert.ok(gh2.only().files[S.ARCHIVE_FILE]);
});

test('a device with the previous passphrase follows rotations before unlocking or writing', async () => {
  const gh = fakeGitHub('t');
  const first = S.gist('t', { fetch: gh.fetch });
  await first.sync('arxiv:1', rec('arxiv:1', ['initial']));
  const oldLock = await S.deriveLock('first long passphrase');
  await first.encrypt(oldLock);
  const oldId = first.id();
  const stale = S.gist('t', { fetch: gh.fetch, gistId: oldId, lock: oldLock });
  await stale.read();
  const reset = S.gist('t', { fetch: gh.fetch, gistId: oldId });
  await reset.encrypt(await S.deriveLock('second long passphrase'), { discard: true });
  const oldRevision = gh.gists.get(oldId).history[0].version;
  await assert.rejects(stale.sync('arxiv:1', rec('arxiv:1', ['new edit'])), (e) => e.locked === 'changed');
  assert.equal(gh.gists.get(oldId).history[0].version, oldRevision);
  const fresh = S.gist('t', { fetch: gh.fetch, gistId: oldId });
  await assert.rejects(fresh.unlock('first long passphrase'), (e) => e.locked === 'wrong');
  await fresh.unlock('second long passphrase');
  assert.equal(fresh.id(), reset.id());
  assert.equal((await fresh.sync('arxiv:1', rec('arxiv:1', ['new edit']))).notes[0].id, 'new edit');
});

test('turning encryption on and off with a second passphrase does not overwrite the first archive', async () => {
  const gh = fakeGitHub('t');
  const vault = S.gist('t', { fetch: gh.fetch });
  const a = 'first archive passphrase', b = 'second archive passphrase';
  const first = 'private:github:owner/repo/a.tex', second = 'private:github:owner/repo/b.tex';
  await vault.encrypt(await S.deriveLock(a), { passphrase: a });
  await vault.sync(first, rec(first, ['first private note']));
  await vault.decrypt();
  await vault.encrypt(await S.deriveLock(b), { passphrase: b });
  await vault.sync(second, rec(second, ['second private note']));
  await vault.decrypt();
  const active = gh.gists.get(vault.id());
  assert.ok(active.files[S.ARCHIVE_FILE] && active.files['texglass-archive.1.encrypted.json']);
  const newDevice = S.gist('t', { fetch: gh.fetch });
  await newDevice.encrypt(await S.deriveLock(a), { passphrase: a });
  assert.equal((await newDevice.read())[first].notes[0].id, 'first private note');
  await newDevice.decrypt();
  await newDevice.encrypt(await S.deriveLock(b), { passphrase: b });
  assert.equal((await newDevice.read())[second].notes[0].id, 'second private note');
  for (const g of gh.gists.values()) assert.doesNotMatch(everything(g), /first private note|second private note/);
});

test('partitioned bookmarks and collections never put private metadata in the legacy record', () => {
  const priv = 'private:github:owner/repo/a.tex';
  const pub = 'arxiv:1234.5678';
  const r = { notes: [
    { id: priv, anchor: { title: 'private bookmark' } },
    { id: 'saved|' + priv, anchor: { paper: priv, excerpt: 'private snippet' } },
    { id: pub, anchor: { title: 'public bookmark' } },
  ], deleted: { ['deleted|' + priv]: '2026-12-05', ['deleted|' + pub]: '2026-12-05' } };
  const legacy = S.withoutPrivate({ list: r }).list;
  const hidden = S.privateList(r);
  assert.doesNotMatch(JSON.stringify(legacy), /private/);
  assert.equal(legacy.notes.length, 1);
  assert.equal(hidden.notes.length, 2);
  assert.equal(Object.keys(hidden.deleted).length, 1);
});

test('a source edit during staging leaves the original gist active and unchanged by migration', async () => {
  const gh = fakeGitHub('t');
  const laptop = S.gist('t', { fetch: gh.fetch });
  const key = 'arxiv:1';
  await laptop.sync(key, rec(key, ['old']));
  const old = laptop.id();
  gh.hooks.afterGet = (g) => {
    if (g.id === old || !g.files['texglass-pending.json']) return;
    delete gh.hooks.afterGet;
    gh.edit(old, S.GIST_FILE, S.toStore({ [key]: rec(key, ['a late edit']) }));
  };
  await assert.rejects(laptop.encrypt(await S.deriveLock('long passphrase')), /source gist changed/);
  assert.equal(gh.gists.size, 1);
  assert.match(everything(gh.gists.get(old)), /a late edit/);
  assert.equal(gh.gists.get(old).files['texglass-moved.json'], undefined);
  const fresh = S.gist('t', { fetch: gh.fetch });
  assert.equal((await fresh.read())[key].notes[0].id, 'a late edit');
});

test('a staged replacement is discoverable after the source moves even if marker cleanup fails', async () => {
  const gh = fakeGitHub('t');
  const laptop = S.gist('t', { fetch: async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : {};
    if (init?.method === 'PATCH' && body.files?.['texglass-pending.json'] === null) {
      return { ok: false, status: 503 };
    }
    return gh.fetch(url, init);
  } });
  const key = 'arxiv:1';
  await laptop.sync(key, rec(key, ['old']));
  const old = laptop.id();
  await laptop.encrypt(await S.deriveLock('long passphrase'));
  assert.ok(gh.gists.get(laptop.id()).files['texglass-pending.json']);
  assert.ok(gh.gists.get(old).files['texglass-moved.json']);
  const fresh = S.gist('t', { fetch: gh.fetch });
  await fresh.unlock('long passphrase');
  assert.equal(fresh.id(), laptop.id());
  assert.equal((await fresh.read())[key].notes[0].id, 'old');
});

test('on, off and on again: the retired vault is cleaned up too, its archive kept', async () => {
  const gh = fakeGitHub('t');
  const key = 'private:github:me/thesis/main.tex';
  const dev = S.gist('t', { fetch: gh.fetch });
  await dev.sync('arxiv:1', rec('arxiv:1', ['a']));
  const first = await S.deriveLock('first passphrase');
  await dev.encrypt(first);
  await dev.sync(key, rec(key, ['secret']));
  const retired = dev.id();
  await dev.decrypt();
  // readable notes written while it was off
  await dev.sync('arxiv:1', rec('arxiv:1', ['a', 'while-off'], '2026-03-01T00:00:00Z'));
  const second = await S.deriveLock('second passphrase');
  await dev.encrypt(second, { passphrase: 'second passphrase' });
  const vault = dev.id();
  assert.ok(dev.strays().includes(retired), 'the retired vault is listed');
  const archive = gh.gists.get(retired).files[S.ARCHIVE_FILE].content;
  const n = (await dev.removeStrays()).removed;
  assert.equal(n, 2, 'the first plain gist and the retired vault');
  assert.deepEqual([...gh.gists.keys()], [vault]);
  const v = gh.gists.get(vault);
  assert.ok(Object.values(v.files).some((f) => f.content === archive), 'its archive (first passphrase) is kept, unchanged');
  assert.doesNotMatch(everything(v), /while-off|thesis|secret/);
  const back = await S.gist('t', { fetch: gh.fetch, lock: second }).read();
  assert.deepEqual(back['arxiv:1'].notes.map((x) => x.id).sort(), ['a', 'while-off']);
});

test('cleanup waits until the encrypted gist no longer depends on its source', async () => {
  const gh = fakeGitHub('t');
  const dev = S.gist('t', { fetch: gh.fetch });
  await dev.sync('arxiv:1', rec('arxiv:1', ['a']));
  const oldId = dev.id();
  // GitHub fails the last step of encrypting: the new gist stays pending
  gh.hooks.failPatch = (g, body) => body.files && body.files['texglass-pending.json'] === null;
  const lock = await S.deriveLock('pass phrase');
  await dev.encrypt(lock);
  const vault = dev.id();
  assert.ok(gh.gists.get(vault).files['texglass-pending.json']);
  // still failing: nothing is deleted, and the error says to try again
  await assert.rejects(dev.removeStrays(), /not finished/);
  assert.ok(gh.gists.has(oldId));
  const fresh = S.gist('t', { fetch: gh.fetch, lock });
  assert.ok(await fresh.read(), 'a fresh client still finds the encrypted notes');
  assert.equal(fresh.id(), vault);
  // GitHub works again: the step is finished first, then the source goes
  gh.hooks.failPatch = null;
  assert.equal((await dev.removeStrays()).removed, 1);
  assert.equal(gh.gists.get(vault).files['texglass-pending.json'], undefined);
  assert.deepEqual([...gh.gists.keys()], [vault]);
  const again = S.gist('t', { fetch: gh.fetch, lock });
  assert.deepEqual(Object.keys(await again.read()), ['arxiv:1']);
});

test('an edit made while the encrypted gist is being finished is taken in before the source goes', async () => {
  const gh = fakeGitHub('t');
  const dev = S.gist('t', { fetch: gh.fetch });
  await dev.sync('arxiv:1', rec('arxiv:1', ['a']));
  const oldId = dev.id();
  gh.hooks.failPatch = (g, body) => body.files && body.files['texglass-pending.json'] === null;
  const lock = await S.deriveLock('pass phrase');
  await dev.encrypt(lock);
  gh.hooks.failPatch = null;
  // another device saves a note on the old gist just as cleanup finishes the encrypted one
  gh.hooks.afterPatch = (g, ) => {
    if (g.files['texglass-pending.json'] || !gh.gists.has(oldId) || gh.hooks.done) return;
    gh.hooks.done = true;
    gh.edit(oldId, 'texglass-notes.json', S.toStore({ 'arxiv:1': rec('arxiv:1', ['a', 'during-finalize'], '2026-03-01T00:00:00Z') }));
  };
  const r = await dev.removeStrays();
  assert.ok(gh.hooks.done, 'the edit happened during cleanup');
  assert.equal(r.removed, 1);
  const back = await S.gist('t', { fetch: gh.fetch, lock }).read();
  assert.deepEqual(back['arxiv:1'].notes.map((x) => x.id).sort(), ['a', 'during-finalize']);
});

test('a gist kept for files of the reader\'s own is not reported as deleted', async () => {
  const gh = fakeGitHub('t');
  const dev = S.gist('t', { fetch: gh.fetch });
  await dev.sync('arxiv:1', rec('arxiv:1', ['a']));
  const oldId = dev.id();
  gh.edit(oldId, 'my-own.txt', 'hello');
  await dev.encrypt(await S.deriveLock('pass phrase'));
  const r = await dev.removeStrays();
  assert.deepEqual(r, { removed: 0, retained: 1, kept: 0 });
  assert.deepEqual(dev.retained(), [oldId]);
  assert.deepEqual(Object.keys(gh.gists.get(oldId).files), ['my-own.txt']);
  assert.match(S.cleanupSummary(r), /No old copy was deleted.*history on GitHub still shows your notes/);
});

test('a kept gist with readable history stays listed on a fresh client until it is deleted on GitHub', async () => {
  const gh = fakeGitHub('t');
  const dev = S.gist('t', { fetch: gh.fetch });
  await dev.sync('arxiv:1', rec('arxiv:1', ['a']));
  const oldId = dev.id();
  gh.edit(oldId, 'my-own.txt', 'hello');
  const lock = await S.deriveLock('pass phrase');
  await dev.encrypt(lock);
  assert.equal((await dev.removeStrays()).retained, 1);
  assert.equal(gh.gists.get(oldId).files['my-own.txt'].content, 'hello', 'the reader\'s own file is untouched');
  // another session (or device): the list comes back from the encrypted gist
  const fresh = S.gist('t', { fetch: gh.fetch, lock, sweep: true });
  await fresh.sync('arxiv:2', rec('arxiv:2', ['b']));
  assert.deepEqual(fresh.retained(), [oldId]);
  const other = S.gist('t', { fetch: gh.fetch, lock });
  await other.read();
  assert.deepEqual(await other.checkRetained(), [oldId]);
  // the reader deletes it on GitHub: it drops off the list
  gh.gists.delete(oldId);
  assert.deepEqual(await other.checkRetained(), []);
  assert.equal(gh.gists.get(other.id()).files['texglass-retained.json'], undefined);
  const back = await S.gist('t', { fetch: gh.fetch, lock }).read();
  assert.deepEqual(Object.keys(back).filter((k) => k.startsWith('arxiv:')).sort(), ['arxiv:1', 'arxiv:2']);
});

test('a gist with files of the reader\'s own is put on the kept list before anything is taken out of it', async () => {
  const gh = fakeGitHub('t');
  const dev = S.gist('t', { fetch: gh.fetch });
  await dev.sync('arxiv:1', rec('arxiv:1', ['a']));
  const oldId = dev.id();
  gh.edit(oldId, 'my-own.txt', 'hello');
  const lock = await S.deriveLock('pass phrase');
  await dev.encrypt(lock);
  // saving the list fails: the old gist must be left as it was, still found as an old copy
  gh.hooks.failPatch = (g, body) => body.files && 'texglass-retained.json' in body.files;
  await assert.rejects(dev.removeStrays(), /502/);
  gh.hooks.failPatch = null;
  assert.ok(gh.gists.get(oldId).files['texglass-notes.json'], 'TeXglass files still there');
  const fresh = S.gist('t', { fetch: gh.fetch, lock, sweep: true });
  await fresh.sync('arxiv:2', rec('arxiv:2', ['b']));
  assert.deepEqual(fresh.strays(), [oldId]);
  // next time it works: the link is saved first, then the files go
  assert.equal((await fresh.removeStrays()).retained, 1);
  const again = S.gist('t', { fetch: gh.fetch, lock });
  await again.read();
  assert.deepEqual(await again.checkRetained(), [oldId]);
  assert.deepEqual(Object.keys(gh.gists.get(oldId).files), ['my-own.txt']);
});
