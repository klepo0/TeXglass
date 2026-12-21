'use strict';
// Syncing the handwriting font (src/handfont.js) through the notes gist: opt-in,
// a file of its own (texglass-handfont.json) that older viewers never read or
// write, merged character by character, encrypted with the rest when encryption
// is on. The gist is played by a fake api.github.com; no request leaves the machine.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const H = require('../src/handfont.js');
const S = require('../src/notes-sync.js');

let chromium = null;
try { ({ chromium } = require('playwright')); } catch (e) { /* not installed */ }

const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };
// recent times: NotesSync forgets deletions after 180 days
const NOW = Math.floor(Date.now() / 86400000) * 86400000;
const T = (d) => new Date(NOW - (10 - d) * 86400000).toISOString();

test('mergeFonts: the later change of each character wins, and the later name and thickness', () => {
  const a = { name: 'Laptop', weight: 'bold', st: T(3), glyphs: { a: [[1, 2, 3, 4]], b: [[5, 6]] }, t: { a: T(1), b: T(5) }, gone: { c: T(4) } };
  const b = { name: 'Tablet', weight: 'light', st: T(2), glyphs: { a: [[9, 9, 8, 8]], b: [[7, 7]], c: [[1, 1]], d: [[2, 2]] }, t: { a: T(2), b: T(4), c: T(3) }, gone: {} };
  const m = H.mergeFonts(a, b);
  assert.deepEqual(m.glyphs, { a: [[9, 9, 8, 8]], b: [[5, 6]], d: [[2, 2]] });
  assert.deepEqual(m.gone, { c: T(4) }, 'cleared after it was written elsewhere: stays cleared');
  assert.equal(m.name, 'Laptop');
  assert.equal(m.weight, 'bold');
  assert.deepEqual(H.mergeFonts(b, a), m, 'the same whichever way round');
  // writing a character again after it was cleared brings it back
  const again = H.mergeFonts(m, { glyphs: { c: [[4, 4]] }, t: { c: T(6) } });
  assert.deepEqual(again.glyphs.c, [[4, 4]]);
  assert.equal(again.gone.c, undefined);
});

test('a font as a notes record and back; NotesSync.merge agrees with mergeFonts', () => {
  const a = { name: 'Mine', weight: 'light', st: T(2), glyphs: { x: [[10, 20, 30, 40]], '"': [[1, 2]] }, t: { x: T(1), '"': T(1) }, gone: { y: T(3) } };
  const b = { glyphs: { x: [[50, 60]], y: [[7, 8]] }, t: { x: T(2), y: T(2) }, gone: { '"': T(5) } };
  const ra = H.toRecord(a);
  assert.equal(ra.paper, H.SYNC_KEY);
  assert.ok(ra.notes.every((n) => typeof n.id === 'string' && n.anchor && typeof n.anchor === 'object'), 'every note is one NotesSync keeps');
  assert.deepEqual(H.fromRecord(ra), H.mergeFonts(a, {}));
  const viaGist = H.fromRecord(S.merge(ra, H.toRecord(b)));
  assert.deepEqual(viaGist, H.mergeFonts(a, b));
  assert.deepEqual(Object.keys(viaGist.glyphs), ['x'], 'y cleared after it was written, " cleared later still');
});

test('whatever a gist holds, the font read from it is safe to build', () => {
  const r = {
    notes: [
      { id: 'g97', kind: 'glyph', anchor: { c: 'a', s: [[1e9, -1e9, 'x', 5, NaN, 2, 3]] }, updated: T(1) },
      { id: 'g98', kind: 'glyph', anchor: { c: 'b', s: 'nonsense' }, updated: T(1) },
      { id: 'g99', kind: 'glyph', anchor: { c: 'x', s: [[1, 2]] }, updated: T(1) }, // id and character disagree
      { id: 'g100', kind: 'glyph', anchor: { c: 'dd', s: [[1, 2]] }, updated: T(1) },
      { id: 'settings', kind: 'handfont', anchor: { name: 'x'.repeat(500), weight: 'huge' }, updated: T(1) },
      null, { id: 7 },
    ],
    deleted: { gzz: T(1), g120: 'yesterday' },
  };
  const f = H.fromRecord(r);
  assert.deepEqual(Object.keys(f.glyphs), ['a']);
  assert.deepEqual(f.glyphs.a, [[1500, -500]]);
  assert.ok(f.name.length <= 60);
  assert.equal(f.weight, 'regular');
  assert.ok(H.buildFont(f).length > 0);
  assert.deepEqual(H.fromRecord(null).glyphs, {});
});

function fakeGitHub(token) {
  const gists = new Map();
  let n = 0;
  const reply = (status, body) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
  async function fetch(url, init) {
    const method = (init && init.method) || 'GET';
    if (init.headers.Authorization !== 'Bearer ' + token) return reply(401, {});
    const u = new URL(url);
    const body = init.body ? JSON.parse(init.body) : null;
    if (u.pathname === '/gists' && method === 'GET') return reply(200, [...gists.values()]);
    if (u.pathname === '/gists' && method === 'POST') {
      const g = { id: 'g' + ++n, public: body.public, description: body.description, files: {} };
      for (const [f, v] of Object.entries(body.files)) if (v) g.files[f] = { content: v.content };
      gists.set(g.id, g);
      return reply(201, g);
    }
    const g = gists.get(u.pathname.split('/')[2]);
    if (!g) return reply(404, {});
    if (method === 'PATCH') for (const [f, v] of Object.entries(body.files)) { if (v) g.files[f] = { content: v.content }; else delete g.files[f]; }
    return reply(200, g);
  }
  return { fetch, gists, only: () => [...gists.values()][0] };
}

test('the font goes to a file of its own, which older viewers never read; encrypted when encryption is on', async () => {
  const font = { name: 'Secret Hand', st: T(1), glyphs: { q: [[100, 200, 300, 400]] }, t: { q: T(1) } };
  const plain = fakeGitHub('t');
  const g = S.gist('t', { fetch: plain.fetch });
  await g.sync('arxiv:1', S.track(S.empty('arxiv:1'), [{ id: 'n1', anchor: { quote: 'q' }, created: T(1) }]));
  await g.sync(H.SYNC_KEY, H.toRecord(font), { privateOnly: true, file: S.HANDFONT_FILE, what: 'Your handwriting font syncs' });
  const files = plain.only().files;
  assert.ok(files['texglass-handfont.json']);
  assert.doesNotMatch(files['texglass-notes.json'].content, /handfont|Secret Hand/, 'the notes file older viewers read is untouched');
  const back = await S.gist('t', { fetch: plain.fetch }).read(S.HANDFONT_FILE);
  assert.deepEqual(H.fromRecord(back[H.SYNC_KEY]).glyphs, { q: [[100, 200, 300, 400]] });

  const enc = fakeGitHub('t');
  const lock = await S.deriveLock('pass phrase');
  await S.gist('t', { fetch: enc.fetch, lock }).sync(H.SYNC_KEY, H.toRecord(font), { privateOnly: true, file: S.HANDFONT_FILE });
  assert.ok(enc.only().files['texglass-handfont.encrypted.json']);
  assert.doesNotMatch(JSON.stringify(enc.only().files), /Secret Hand|100,200/);
  const r = await S.gist('t', { fetch: enc.fetch, lock }).read(S.HANDFONT_FILE);
  assert.equal(H.fromRecord(r[H.SYNC_KEY]).name, 'Secret Hand');

  // never to a public gist
  const pub = fakeGitHub('t');
  pub.gists.set('g9', { id: 'g9', public: true, description: 'TeXglass notes (highlights and notes made in TeXglass; unlisted)', files: { 'texglass-notes.json': { content: S.toStore({}) } } });
  await assert.rejects(S.gist('t', { fetch: pub.fetch }).sync(H.SYNC_KEY, H.toRecord(font), { privateOnly: true, file: S.HANDFONT_FILE, what: 'Your handwriting font syncs' }), /Your handwriting font syncs only to an unlisted GitHub Gist/);
});

async function device(browser, gists, on) {
  const context = await browser.newContext({ viewport: { width: 1300, height: 860 } });
  await context.route('https://api.github.com/**', (route) => {
    const req = route.request();
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const json = (status, body) => route.fulfill({ status, headers: cors, contentType: 'application/json', body: JSON.stringify(body) });
    if (!/^Bearer tok$/.test(req.headers().authorization || '')) return json(401, {});
    const u = new URL(req.url());
    const body = req.postData() ? JSON.parse(req.postData()) : null;
    if (u.pathname === '/gists' && req.method() === 'GET') return json(200, [...gists.values()]);
    if (u.pathname === '/gists' && req.method() === 'POST') {
      const g = { id: 'g' + (gists.size + 1), public: body.public, files: {} };
      for (const [f, v] of Object.entries(body.files)) g.files[f] = { content: v.content };
      gists.set(g.id, g);
      return json(201, g);
    }
    const g = gists.get(u.pathname.split('/')[2]);
    if (!g) return json(404, {});
    if (req.method() === 'PATCH') for (const [f, v] of Object.entries(body.files)) { if (v) g.files[f] = { content: v.content }; else delete g.files[f]; }
    return json(200, g);
  });
  await context.route('http://texglass.test/**', (route) => {
    const p = new URL(route.request().url()).pathname.replace(/^\//, '') || 'index.html';
    const file = path.join(ROOT, p);
    if (p === 'sw.js' || !fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
    route.fulfill({ body: fs.readFileSync(file), contentType: TYPES[path.extname(p)] || 'application/octet-stream' });
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.errors = errors;
  await page.addInitScript((o) => {
    if (!localStorage.getItem('texglass:gist-token')) localStorage.setItem('texglass:gist-token', 'tok');
    if (o.on && localStorage.getItem('texglass:sync-handfont') === null) localStorage.setItem('texglass:sync-handfont', o.tag);
  }, { on, tag: 'on:' + S.hash('tok') });
  await page.goto('http://texglass.test/index.html');
  await page.waitForSelector('#preview h1, #preview h2, #preview .section');
  return page;
}
async function openMaker(page) {
  if (!(await page.isVisible('.tg-sp'))) await page.click('#scratch');
  const panel = page.getByRole('region', { name: 'Scratch pad' });
  await panel.waitFor();
  await panel.locator('.tg-sp-more summary').click();
  await panel.getByRole('menuitem', { name: 'Make my handwriting font…' }).click();
  const maker = page.getByRole('dialog', { name: 'My handwriting font' });
  await maker.waitFor();
  await page.waitForFunction(() => !document.querySelector('.tg-hf').hasAttribute('aria-busy'));
  return maker;
}
async function write(page, maker, c, pts) {
  const box = await maker.locator('.tg-hf-cell[data-char="' + c + '"] .tg-hf-box').boundingBox();
  const at = ([x, y]) => [box.x + (x / 1000) * box.width, box.y + (y / 1000) * box.height];
  await page.mouse.move(...at(pts[0]));
  await page.mouse.down();
  for (const p of pts.slice(1)) await page.mouse.move(...at(p), { steps: 3 });
  await page.mouse.up();
}

test('the handwriting font follows the reader to another device only when they tick it', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const gists = new Map();
    const inGist = () => { const g = [...gists.values()][0]; const f = g && g.files['texglass-handfont.json']; return f ? JSON.parse(f.content).papers[H.SYNC_KEY] : null; };
    const until = async (f, what) => { const t0 = Date.now(); while (!f() && Date.now() - t0 < 10000) await new Promise((r) => setTimeout(r, 200)); assert.ok(f(), what); };
    const N = H.CHARS.length;

    // off until ticked: writing with only notes sync on stays on the device
    const quiet = await device(browser, gists, false);
    await quiet.waitForFunction(() => localStorage.getItem('texglass:gist-synced'));
    let maker = await openMaker(quiet);
    assert.match(await maker.textContent(), /sync your notes with GitHub/);
    await write(quiet, maker, 'q', [[500, 300], [500, 790]]);
    await maker.getByText('1 of ' + N + ' written').waitFor();
    await maker.getByRole('button', { name: 'Close the font maker' }).click();
    await quiet.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await quiet.waitForTimeout(3500);
    assert.equal(inGist(), null, 'no font without the opt-in');
    // the opt-in is in the sync dialog, off, and says what goes up
    await quiet.click('#more');
    await quiet.click('#notes-sync');
    const box = quiet.getByLabel('Also sync my handwriting font');
    assert.equal(await box.isChecked(), false);
    assert.match(await quiet.textContent('#notes-sync-dialog'), /characters you wrote in the font maker/);
    // ticking it sends what this device has
    await box.check();
    await until(() => inGist() && inGist().notes.some((n) => n.id === 'g113'), 'the q reaches the gist');
    assert.deepEqual(quiet.errors, []);
    await quiet.context().close();

    const laptop = await device(browser, gists, true);
    maker = await openMaker(laptop);
    assert.match(await maker.textContent(), /syncs to your other devices/);
    await maker.getByText('1 of ' + N + ' written').waitFor(); // the q came from the gist
    await write(laptop, maker, 'l', [[500, 120], [500, 790]]);
    await maker.getByText('2 of ' + N + ' written').waitFor();
    await maker.getByRole('button', { name: 'Close the font maker' }).click();
    await until(() => inGist() && inGist().notes.some((n) => n.id === 'g108'), 'the l reaches the gist when the maker closes');

    // the tablet gets both, clears the q; the laptop loses it at its next sync, keeps the l
    const tablet = await device(browser, gists, true);
    maker = await openMaker(tablet);
    await maker.getByText('2 of ' + N + ' written').waitFor();
    await maker.getByRole('button', { name: 'Clear q' }).click();
    await maker.getByText('1 of ' + N + ' written').waitFor();
    await maker.getByRole('button', { name: 'Close the font maker' }).click();
    await until(() => inGist() && (inGist().deleted || {}).g113 && !inGist().notes.some((n) => n.id === 'g113'), 'the clearing reaches the gist');
    // the laptop's maker is open while that comes in: it shows it straight away
    maker = await openMaker(laptop);
    await maker.getByText('2 of ' + N + ' written').waitFor();
    await laptop.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await maker.getByText('1 of ' + N + ' written').waitFor();
    assert.equal(await maker.locator('.tg-hf-cell[data-char="l"] .tg-hf-ink path').count(), 1);
    assert.equal(await maker.locator('.tg-hf-cell[data-char="q"] .tg-hf-ink path').count(), 0);
    assert.deepEqual(laptop.errors, []);
    assert.deepEqual(tablet.errors, []);
  } finally {
    await browser.close();
  }
});
