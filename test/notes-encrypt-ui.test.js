'use strict';
// Encrypting the notes gist from the web viewer's sync dialog: one passphrase
// field, the notes move to a new gist holding only ciphertext, another device
// is asked for the passphrase once and then remembers a key (IndexedDB).
// api.github.com is played by a fake. Served from https://texglass.test, since
// WebCrypto needs a secure page. Skipped where Playwright is not installed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

let chromium = null;
try { ({ chromium } = require('playwright')); } catch (e) { /* not installed */ }

const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json' };
const DOC = '\\documentclass{article}\n\\title{A Paper on Bounds}\n\\begin{document}\n\\maketitle\n\\section{Intro}\nThe main difficulty is renormalisation. We work on the torus.\n\\end{document}\n';
const PASS = 'long enough passphrase';

async function serve(context) {
  await context.route('https://texglass.test/**', (route) => {
    const p = new URL(route.request().url()).pathname.replace(/^\//, '') || 'index.html';
    const file = path.join(ROOT, p);
    if (p === 'sw.js' || !fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
    route.fulfill({ body: fs.readFileSync(file), contentType: TYPES[path.extname(p)] || 'application/octet-stream' });
  });
}

/** One gist account behind https://api.github.com, shared by every device of the test. */
function fakeGist(gists, context, token) {
  return context.route('https://api.github.com/**', (route) => {
    const req = route.request();
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const json = (status, body) => route.fulfill({ status, headers: cors, contentType: 'application/json', body: JSON.stringify(body) });
    if (req.headers().authorization !== 'Bearer ' + token) return json(401, {});
    const u = new URL(req.url());
    const body = req.postData() ? JSON.parse(req.postData()) : null;
    if (u.pathname === '/gists' && req.method() === 'GET') return json(200, [...gists.values()]);
    if (u.pathname === '/gists' && req.method() === 'POST') {
      const g = { id: 'g' + (gists.n = (gists.n || 0) + 1), public: false, files: {} };
      for (const [f, v] of Object.entries(body.files)) g.files[f] = { content: v.content };
      gists.set(g.id, g);
      return json(201, g);
    }
    const g = gists.get(u.pathname.split('/')[2]);
    if (!g) return json(404, {});
    if (req.method() === 'DELETE') { gists.delete(g.id); return route.fulfill({ status: 204, headers: cors, body: '' }); }
    if (req.method() === 'PATCH') {
      for (const [f, v] of Object.entries(body.files)) {
        if (v === null) delete g.files[f];
        else g.files[f] = { content: v.content };
      }
    }
    return json(200, g);
  });
}

async function device(browser, gists, { extension = false, notesSync = null } = {}) {
  const context = await browser.newContext();
  await serve(context);
  if (notesSync) await context.route('https://texglass.test/src/notes-sync.js', (route) => route.fulfill({ body: notesSync, contentType: 'text/javascript' }));
  await fakeGist(gists, context, 'tok');
  const page = await context.newPage();
  if (extension) {
    // the browser extension's own sync (chrome.storage.sync), played in the page
    await page.addInitScript(() => {
      const items = {};
      window.__syncItems = items;
      window.chrome = { runtime: { id: 'test' }, storage: { sync: {
        get: async (k) => (k == null ? { ...items } : { [k]: items[k] }),
        set: async (o) => { Object.assign(items, JSON.parse(JSON.stringify(o))); },
        remove: async (ks) => { for (const k of [].concat(ks)) delete items[k]; },
      }, onChanged: { addListener() {} } } };
    });
  }
  await page.addInitScript((doc) => {
    if (!localStorage.getItem('texglass:last')) {
      localStorage.setItem('texglass:last', doc);
      localStorage.setItem('texglass:last-name', 'bounds.tex');
    }
  }, DOC);
  await page.goto('https://texglass.test/index.html');
  await page.waitForSelector('#preview .section, #preview h2');
  return page;
}

async function highlight(page, words) {
  await page.evaluate((w) => {
    const p = [...document.querySelectorAll('#preview p')].find((x) => x.textContent.includes(w));
    const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
    let t;
    while ((t = walker.nextNode()) && !t.data.includes(w));
    const r = document.createRange();
    r.setStart(t, t.data.indexOf(w));
    r.setEnd(t, t.data.indexOf(w) + w.length);
    getSelection().removeAllRanges();
    getSelection().addRange(r);
    p.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));
  }, words);
  await page.waitForFunction(() => !document.querySelector('.tg-hlbar').hidden);
  await page.click('.tg-hlbar .tg-swatch[data-color="green"]');
}

async function signIn(page) {
  await page.click('#more');
  await page.click('#notes-sync');
  await page.fill('#notes-sync-token', 'tok');
  await page.click('#notes-sync-go');
  await page.waitForFunction(() => /Signed in/.test(document.getElementById('notes-sync-message').textContent));
}

const everything = (gists) => [...gists.values()].map((g) => Object.values(g.files).map((f) => f.content).join('\n')).join('\n');

test('encrypt the notes gist with a passphrase; another device unlocks it once', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const gists = new Map();
    const laptop = await device(browser, gists, { extension: true });
    await highlight(laptop, 'main difficulty');
    await laptop.waitForFunction(() => Object.keys(window.__syncItems).some((k) => k.startsWith('notes:')));
    await signIn(laptop);
    assert.match(everything(gists), /main difficulty/);
    const oldId = [...gists.keys()][0];

    // one link, one field
    assert.equal(await laptop.isVisible('#notes-sync-encrypt'), true);
    assert.equal(await laptop.isVisible('#notes-sync-pass'), false);
    await laptop.click('#notes-sync-encrypt');
    assert.equal(await laptop.textContent('#notes-sync-go'), 'Encrypt');
    assert.match(await laptop.textContent('#notes-sync-lock-about'), /cannot be recovered/);
    await laptop.fill('#notes-sync-pass', 'short');
    await laptop.click('#notes-sync-go');
    await laptop.waitForFunction(() => /at least 8/.test(document.getElementById('notes-sync-message').textContent));
    await laptop.fill('#notes-sync-pass', PASS);
    await laptop.click('#notes-sync-go');
    await laptop.waitForFunction(() => /^Encrypted\./.test(document.getElementById('notes-sync-message').textContent), null, { timeout: 20000 });
    assert.match(await laptop.textContent('#notes-sync-message'), /old gist is kept/);
    assert.ok(gists.get(oldId).files['texglass-moved.json']);
    const vaultOf = () => [...gists.values()].find((g) => g.files['texglass-notes.encrypted.json']);
    assert.doesNotMatch(Object.values(vaultOf().files).map((f) => f.content).join(''), /main difficulty|bounds\.tex/);
    // the old plain copy goes when the reader says every device is updated (asked twice)
    assert.match(await laptop.textContent('#notes-sync-lock-about'), /older gist still holds/);
    await laptop.click('#notes-sync-strays');
    assert.match(await laptop.textContent('#notes-sync-strays'), /every device is updated/);
    await laptop.click('#notes-sync-strays');
    await laptop.waitForFunction(() => /^Deleted 1 old copy/.test(document.getElementById('notes-sync-message').textContent));
    assert.equal(gists.has(oldId), false);
    assert.equal(gists.size, 1);
    assert.equal(await laptop.isVisible('#notes-sync-strays'), false);
    assert.doesNotMatch(everything(gists), /main difficulty|bounds\.tex/);
    assert.match(await laptop.textContent('#notes-sync-state'), /encrypted/);
    // the browser's own sync keeps no readable copy any more, also of notes made from now on
    await laptop.waitForFunction(() => !Object.keys(window.__syncItems).some((k) => k.startsWith('notes:')));
    await laptop.click('#notes-sync-go');
    await highlight(laptop, 'the torus');
    await laptop.waitForTimeout(3500);
    assert.equal(JSON.stringify(await laptop.evaluate(() => window.__syncItems)).includes('torus'), false);
    await laptop.click('#more');
    await laptop.click('#notes-sync');
    assert.equal(await laptop.isVisible('#notes-sync-decrypt'), true);
    assert.equal(await laptop.textContent('#notes-sync-go'), 'Done');
    // the passphrase is kept nowhere; the key is in IndexedDB, not readable out
    const kept = await laptop.evaluate(() => JSON.stringify(localStorage));
    assert.ok(!kept.includes(PASS));
    assert.equal(await laptop.evaluate(() => new Promise((resolve) => {
      const open = indexedDB.open('texglass-keys', 1);
      open.onsuccess = () => {
        const req = open.result.transaction('keys').objectStore('keys').get('notes-key');
        req.onsuccess = () => resolve(req.result.key instanceof CryptoKey && req.result.key.extractable === false);
      };
    })), true);

    // the phone signs in: asked for the passphrase in the same dialog, once
    const phone = await device(browser, gists);
    await phone.click('#more');
    await phone.click('#notes-sync');
    await phone.fill('#notes-sync-token', 'tok');
    await phone.click('#notes-sync-go');
    await phone.waitForFunction(() => /encrypted: enter your passphrase/.test(document.getElementById('notes-sync-message').textContent));
    assert.equal(await phone.textContent('#notes-sync-go'), 'Unlock');
    assert.equal(await phone.isVisible('#notes-sync-lost'), true);
    await phone.fill('#notes-sync-pass', 'not the passphrase');
    await phone.click('#notes-sync-go');
    await phone.waitForFunction(() => /does not open/.test(document.getElementById('notes-sync-message').textContent), null, { timeout: 20000 });
    await phone.fill('#notes-sync-pass', PASS);
    await phone.click('#notes-sync-go');
    await phone.waitForFunction(() => /^Unlocked/.test(document.getElementById('notes-sync-message').textContent), null, { timeout: 20000 });
    await phone.waitForFunction(() => CSS.highlights.get('tg-hl-green') && CSS.highlights.get('tg-hl-green').size === 2);
    await phone.click('#notes-sync-go');

    // after a reload nothing is asked: the key is remembered on this device
    await phone.reload();
    await phone.waitForSelector('#preview .section, #preview h2');
    await phone.waitForFunction(() => localStorage.getItem('texglass:gist-encrypted') === '1' && !localStorage.getItem('texglass:gist-locked'));
    await phone.click('#more');
    await phone.click('#notes-sync');
    assert.match(await phone.textContent('#notes-sync-state'), /Syncing automatically, encrypted/);

    // turning encryption off puts the notes back in plain text, and the laptop follows
    await phone.click('#notes-sync-decrypt');
    await phone.waitForFunction(() => /Encryption is off/.test(document.getElementById('notes-sync-message').textContent));
    assert.match(everything(gists), /main difficulty/);
    await laptop.reload();
    await laptop.waitForSelector('#preview .section, #preview h2');
    await laptop.waitForFunction(() => localStorage.getItem('texglass:gist-synced') && localStorage.getItem('texglass:gist-encrypted') === '');
  } finally {
    await browser.close();
  }
});

test('an older cached notes-sync.js does not sync at all (it would not know the encrypted gist)', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let old;
  try {
    old = require('child_process').execFileSync('git', ['show', 'origin/main:src/notes-sync.js'], { cwd: __dirname, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch (e) { t.skip('base file not available'); return; }
  if (/deriveLock/.test(old)) { t.skip('main has this change already'); return; }
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const gists = new Map();
    const page = await device(browser, gists, { notesSync: old });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.evaluate(() => { localStorage.setItem('texglass:gist-token', 'tok'); });
    await page.reload();
    await page.waitForSelector('#preview .section, #preview h2');
    await highlight(page, 'main difficulty');
    await page.locator('#status').getByText(/partly updated/).waitFor();
    await page.waitForTimeout(3500);
    assert.deepEqual(errors, []);
    assert.equal(gists.size, 0, 'nothing sent');
  } finally {
    await browser.close();
  }
});

test('extension writes nothing readable while the first encrypted account lookup is pending', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const S = require('../src/notes-sync.js');
    const lock = await S.deriveLock(PASS);
    const gists = new Map([['remote-vault', { id: 'remote-vault', public: false, files: {
      [S.encryptedName(S.GIST_FILE)]: { content: await S.seal(lock, S.toStore({}), S.GIST_FILE) },
    } }]]);
    const phone = await device(browser, gists, { extension: true });
    let release;
    const blocked = new Promise((resolve) => { release = resolve; });
    await phone.context().route('https://api.github.com/gists?**', async (route) => {
      await blocked;
      return route.fallback();
    });
    try {
      await phone.evaluate(() => localStorage.setItem('texglass:gist-token', 'tok'));
      await highlight(phone, 'renormalisation');
      await phone.waitForTimeout(3000);
      assert.equal(await phone.evaluate(() => localStorage.getItem('texglass:gist-locked')), null, 'cloud mode not known yet');
      assert.doesNotMatch(JSON.stringify(await phone.evaluate(() => window.__syncItems)), /renormalisation/);
    } finally { release(); }
    await phone.waitForFunction(() => localStorage.getItem('texglass:gist-locked') === 'needed');
    assert.doesNotMatch(everything(gists), /renormalisation/);
  } finally { await browser.close(); }
});

test('an old gist kept for the reader\'s own files stays flagged after a reload and on another device', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const gists = new Map();
    const laptop = await device(browser, gists);
    await highlight(laptop, 'main difficulty');
    await signIn(laptop);
    const oldId = [...gists.keys()][0];
    gists.get(oldId).files['my-own.txt'] = { content: 'hello' };
    await laptop.click('#notes-sync-encrypt');
    await laptop.fill('#notes-sync-pass', PASS);
    await laptop.click('#notes-sync-go');
    await laptop.waitForFunction(() => /^Encrypted\./.test(document.getElementById('notes-sync-message').textContent), null, { timeout: 20000 });
    await laptop.click('#notes-sync-strays');
    await laptop.click('#notes-sync-strays');
    await laptop.waitForFunction(() => /history on GitHub still shows/.test(document.getElementById('notes-sync-message').textContent));
    assert.equal(gists.get(oldId).files['my-own.txt'].content, 'hello');
    const flagged = async (page) => {
      assert.equal(await page.isVisible('#notes-sync-retained'), true);
      assert.match(await page.textContent('#notes-sync-retained'), /history on GitHub still shows your old notes/);
      assert.equal(await page.getAttribute('#notes-sync-retained a', 'href'), 'https://gist.github.com/' + oldId);
      assert.match(await page.textContent('#notes-sync-lock-about'), /scrambled data, except below/);
    };
    await flagged(laptop);
    await laptop.reload();
    await laptop.waitForSelector('#preview .section, #preview h2');
    await laptop.click('#more');
    await laptop.click('#notes-sync');
    await flagged(laptop);

    // another device learns it from the encrypted gist
    const phone = await device(browser, gists);
    await phone.click('#more');
    await phone.click('#notes-sync');
    await phone.fill('#notes-sync-token', 'tok');
    await phone.click('#notes-sync-go');
    await phone.waitForFunction(() => /encrypted: enter your passphrase/.test(document.getElementById('notes-sync-message').textContent));
    await phone.fill('#notes-sync-pass', PASS);
    await phone.click('#notes-sync-go');
    await phone.waitForFunction(() => /^Unlocked/.test(document.getElementById('notes-sync-message').textContent), null, { timeout: 20000 });
    await phone.waitForFunction(() => localStorage.getItem('texglass:gist-retained'), null, { timeout: 10000 });
    await phone.click('#notes-sync-go');
    await phone.click('#more');
    await phone.click('#notes-sync');
    await flagged(phone);
  } finally {
    await browser.close();
  }
});

test('encrypted sync preserves the extension copy until it can save the notes locally', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const gists = new Map();
    const page = await device(browser, gists, { extension: true });
    await highlight(page, 'main difficulty');
    await signIn(page);
    await page.evaluate(() => {
      const k = Object.keys(localStorage).find((key) => key.startsWith('texglass:notes:'));
      const extensionOnly = JSON.parse(localStorage.getItem(k));
      window.__syncItems['notes:tex:quota-test'] = extensionOnly;
      const set = Storage.prototype.setItem;
      window.__failNoteSave = true;
      Storage.prototype.setItem = function (key, value) {
        if (window.__failNoteSave && key === 'texglass:notes:tex:quota-test') throw new DOMException('Full', 'QuotaExceededError');
        return set.call(this, key, value);
      };
    });
    await page.click('#notes-sync-encrypt');
    await page.fill('#notes-sync-pass', PASS);
    await page.click('#notes-sync-go');
    await page.waitForFunction(() => /^Encrypted\./.test(document.getElementById('notes-sync-message').textContent), null, { timeout: 20000 });
    assert.equal(await page.evaluate(() => !!window.__syncItems['notes:tex:quota-test']), true);
    assert.equal(await page.evaluate(() => localStorage.getItem('texglass:notes:tex:quota-test')), null);
    await page.evaluate(() => { window.__failNoteSave = false; });
    await page.click('#notes-sync-now');
    await page.waitForFunction(() => !window.__syncItems['notes:tex:quota-test']);
    assert.match(await page.evaluate(() => localStorage.getItem('texglass:notes:tex:quota-test')), /main difficulty/);
  } finally { await browser.close(); }
});
