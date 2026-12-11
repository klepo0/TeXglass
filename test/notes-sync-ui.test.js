'use strict';
// The web viewer keeps the reader's highlights and notes per paper, exports
// and imports them, and syncs them through a gist (app.js + src/notes-sync.js).
// api.github.com is played by a fake here. Skipped where Playwright and a
// browser are not installed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

let chromium, webkit;
try { ({ chromium, webkit } = require('playwright')); } catch (e) { /* not installed */ }

const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json' };
const DOC = '\\documentclass{article}\n\\title{A Paper on Bounds}\n\\begin{document}\n\\maketitle\n\\section{Intro}\nThe main difficulty is renormalisation. We work on the torus.\n\n' +
  'A second paragraph says something else entirely.\n\\end{document}\n';

async function serve(context) {
  await context.route('http://texglass.test/**', (route) => {
    const p = new URL(route.request().url()).pathname.replace(/^\//, '') || 'index.html';
    const file = path.join(ROOT, p);
    if (p === 'sw.js' || !fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
    route.fulfill({ body: fs.readFileSync(file), contentType: TYPES[path.extname(p)] || 'application/octet-stream' });
  });
}

/** One gist account behind https://api.github.com, shared by every page of the test. */
function fakeGist(context, token) {
  const gists = new Map();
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
      const g = { id: 'g' + (gists.size + 1), files: {} };
      for (const [f, v] of Object.entries(body.files)) g.files[f] = { content: v.content };
      gists.set(g.id, g);
      return json(201, g);
    }
    const g = gists.get(u.pathname.split('/')[2]);
    if (!g) return json(404, {});
    if (req.method() === 'PATCH') for (const [f, v] of Object.entries(body.files)) g.files[f] = { content: v.content };
    return json(200, g);
  }).then(() => gists);
}

async function openDoc(page) {
  await page.addInitScript((doc) => {
    if (!localStorage.getItem('texglass:last')) {
      localStorage.setItem('texglass:last', doc);
      localStorage.setItem('texglass:last-name', 'bounds.tex');
    }
  }, DOC);
  await page.goto('http://texglass.test/index.html');
  await page.waitForSelector('#preview .section, #preview h2');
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

const stored = (page) => page.evaluate(() => {
  const k = Object.keys(localStorage).find((x) => x.startsWith('texglass:notes:'));
  return k ? { key: k, record: JSON.parse(localStorage.getItem(k)) } : null;
});

test('notes in the web viewer: kept per paper, exported, imported and synced through a gist', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    // --- the laptop ---
    const laptop = await browser.newContext({ acceptDownloads: true });
    await serve(laptop);
    const gists = await fakeGist(laptop, 'tok');
    const page = await laptop.newPage();
    await openDoc(page);
    assert.equal(await page.getAttribute('#notes-toggle', 'aria-checked'), 'true');
    await highlight(page, 'main difficulty');
    const s = await stored(page);
    assert.match(s.key, /^texglass:notes:tex:bounds\.tex#[0-9a-f]{8}$/);
    assert.equal(s.record.notes[0].anchor.quote, 'main difficulty');
    assert.equal(s.record.notes[0].color, 'green');

    // Kept after a reload.
    await page.reload();
    await page.waitForSelector('#preview .section, #preview h2');
    await page.waitForFunction(() => CSS.highlights.get('tg-hl-green') && CSS.highlights.get('tg-hl-green').size === 1);

    // Export.
    await page.click('#more');
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#notes-export')]);
    assert.equal(dl.suggestedFilename(), 'bounds.texglass.json');
    const exported = JSON.parse(fs.readFileSync(await dl.path(), 'utf8'));
    assert.equal(exported.paper, s.key.slice('texglass:notes:'.length));
    assert.equal(exported.notes.length, 1);

    // Sign in to the gist: the note goes up.
    await page.click('#more');
    await page.click('#notes-sync');
    await page.fill('#notes-sync-token', 'tok');
    await page.click('#notes-sync-go');
    // The dialog stays to say that, from now on, syncing is automatic.
    await page.waitForFunction(() => !document.getElementById('notes-sync-state').hidden);
    assert.match(await page.textContent('#notes-sync-state'), /^Syncing automatically · last synced just now$/);
    assert.match(await page.textContent('#notes-sync-message'), /Signed in/);
    assert.equal(await page.textContent('#notes-sync-go'), 'Done');
    assert.equal(await page.isVisible('#notes-sync-token'), false);
    assert.equal(await page.isVisible('#notes-sync-now'), true);
    await page.click('#notes-sync-go');
    await page.waitForFunction(() => !document.getElementById('notes-sync-dialog').open);
    // The … menu shows it is on, and its tooltip when it last synced.
    assert.match(await page.textContent('#notes-sync'), /Syncing with GitHub/);
    assert.match(await page.getAttribute('#notes-sync', 'title'), /^Syncing automatically · last synced just now/);
    // Opening the dialog again shows the state, not a sign-in form.
    await page.click('#more');
    await page.click('#notes-sync');
    assert.equal(await page.textContent('#notes-sync-title'), 'Syncing with GitHub');
    await page.click('#notes-sync-now');
    await page.waitForFunction(() => document.getElementById('notes-sync-message').textContent === 'Up to date.');
    await page.click('#notes-sync-go');
    assert.equal(gists.size, 1);
    const g = [...gists.values()][0];
    assert.ok(g.files['texglass-notes.json'].content.includes('main difficulty'));

    // --- another device: same paper, same token; gets the laptop's note and adds one ---
    const phone = await browser.newContext();
    await serve(phone);
    await fakeGist(phone, 'tok').then((m) => { for (const [k, v] of gists) m.set(k, v); });
    const p2 = await phone.newPage();
    await p2.addInitScript(() => { if (!localStorage.getItem('texglass:gist-token')) localStorage.setItem('texglass:gist-token', 'tok'); });
    await openDoc(p2);
    await p2.waitForFunction(() => CSS.highlights.get('tg-hl-green') && CSS.highlights.get('tg-hl-green').size === 1);
    await highlight(p2, 'second paragraph');
    await p2.waitForFunction(() => CSS.highlights.get('tg-hl-green').size === 2);
    // pushed a moment after the change
    const t0 = Date.now();
    while (!g.files['texglass-notes.json'].content.includes('second paragraph') && Date.now() - t0 < 8000) await p2.waitForTimeout(200);
    assert.ok(g.files['texglass-notes.json'].content.includes('second paragraph'), 'the phone pushed its note');
    // and the laptop gets it when it opens the paper again
    await page.reload();
    await page.waitForFunction(() => CSS.highlights.get('tg-hl-green') && CSS.highlights.get('tg-hl-green').size === 2);

    // Import the exported file into a fresh browser: the note appears.
    const fresh = await browser.newContext();
    await serve(fresh);
    const p3 = await fresh.newPage();
    await openDoc(p3);
    assert.equal(await stored(p3), null);
    const file = path.join(os.tmpdir(), 'tg-notes-import.json');
    fs.writeFileSync(file, JSON.stringify(exported));
    await p3.setInputFiles('#notes-file', file);
    await p3.waitForFunction(() => CSS.highlights.get('tg-hl-green') && CSS.highlights.get('tg-hl-green').size === 1);
    assert.equal((await stored(p3)).record.notes.length, 1);

    // Study tools off: no bar, notes kept.
    await p3.click('#more');
    await p3.click('#notes-toggle');
    assert.equal(await p3.getAttribute('#notes-toggle', 'aria-checked'), 'false');
    assert.equal(await p3.evaluate(() => localStorage.getItem('texglass:study')), '0');
  } finally {
    await browser.close();
  }
});

for (const [name, engine] of Object.entries({ chromium, webkit })) {
  test(name + ': editing a note does not restore unrelated notes deleted in a second tab', { skip: !engine && 'Playwright is not installed' }, async (t) => {
    let browser;
    try { browser = await engine.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
    try {
      const NotesSync = require('../src/notes-sync.js');
      const paper = NotesSync.paperKey({ name: 'bounds.tex', source: DOC });
      const key = 'texglass:notes:' + paper;
      const a = { id: 'a', note: 'Original A', anchor: { quote: 'main difficulty' } };
      const b = { id: 'b', note: 'Delete B', anchor: { quote: 'second paragraph' } };
      const c = { id: 'c', note: 'Delete C', pin: true, color: 'green', anchor: { quote: 'torus' } };
      for (const keep of [true, false]) {
        const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1260, height: 800 } });
        try {
          await serve(context);
          await context.route(/^https?:\/\/(?!texglass\.test)/, (route) => route.fulfill({ status: 503, body: '' }));
          const first = await context.newPage();
          await openDoc(first);
          const record = NotesSync.track(NotesSync.empty(paper), [a, b, c], new Date(2000, 0, 1));
          await first.evaluate(({ key, record }) => localStorage.setItem(key, JSON.stringify(record)), { key, record });
          await first.reload();
          await first.waitForSelector('#preview h2');
          const second = await context.newPage();
          await openDoc(second);
          await second.getByRole('button', { name: 'All my notes', exact: true }).click();
          await first.bringToFront();
          const input = first.locator('.tg-mcard-input');
          await first.locator('.tg-mcard-user[data-id="a"] .tg-mcard-edit').evaluate((btn) => btn.click());
          await input.fill('Updated A');
          assert.equal(await input.evaluate((el) => el === document.activeElement), true);

          // Track the real event after the app's storage listener; no timing sleep
          // or synthetic storage event. Keep the first tab's typing focus.
          await first.evaluate((key) => {
            window.addEventListener('storage', (e) => {
              if (e.key !== key || !e.newValue) return;
              const r = JSON.parse(e.newValue);
              if (r.deleted.b && r.notes.some((a) => a.id === 'c' && !a.note)) {
                document.body.dataset.testNotesReceived = 'yes';
              }
            });
          }, key);
          await second.evaluate(() => {
            for (const id of ['b', 'c']) {
              const btn = document.querySelector('[data-note-delete="' + id + '"]');
              btn.click(); btn.click();
            }
          });
          await first.waitForFunction(() => document.body.dataset.testNotesReceived === 'yes');
          assert.equal(await input.evaluate((el) => el === document.activeElement), true);
          assert.equal(await input.inputValue(), 'Updated A');
          await first.locator(keep ? '.tg-mnote-save' : '.tg-mnote-cancel').click();
          await input.waitFor({ state: 'detached' });

          const check = (result) => {
            assert.deepEqual(result.notes.map(({ id, note, pin, color }) => [id, note, pin, color]).sort(), [
              ['a', keep ? 'Updated A' : 'Original A', undefined, undefined],
              ['c', undefined, true, 'green'],
            ]);
          };
          assert.ok((await stored(first)).record.deleted.b, 'saving a different note must not clear the tombstone');
          check((await stored(first)).record);
          const notesInMargin = () => first.evaluate(() => window.TeXglassViewer.margin().notes());
          check({ notes: await notesInMargin() });
          await first.reload();
          await first.waitForSelector('#preview h2');
          check({ notes: await notesInMargin() });
        } finally { await context.close(); }
      }
    } finally { await browser.close(); }
  });
}

for (const reload of [false, true]) {
test('offline notes sync for the original paper after switching' + (reload ? ', reloading,' : '') + ' and reconnecting', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const context = await browser.newContext();
    await serve(context);
    const gists = await fakeGist(context, 'tok');
    const page = await context.newPage();
    await page.addInitScript(() => localStorage.setItem('texglass:gist-token', 'tok'));
    await openDoc(page);
    await page.waitForFunction(() => !!localStorage.getItem('texglass:gist-synced'));
    await context.setOffline(true);
    await highlight(page, 'main difficulty');
    const first = await stored(page);
    assert.equal(first.record.notes.length, 1);
    await page.setInputFiles('#file-input', {
      name: 'second.tex', mimeType: 'text/plain',
      buffer: Buffer.from(DOC.replace('A Paper on Bounds', 'A Different Paper').replace('main difficulty', 'central argument')),
    });
    await page.waitForFunction(() => document.querySelector('#preview').textContent.includes('central argument'));
    if (reload) {
      // Serve the viewer shell from the test routes, as the service worker would.
      // Keep the app's network status offline through the reload.
      await page.addInitScript(() => {
        if (sessionStorage.getItem('test-offline')) Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
      });
      await page.evaluate(() => sessionStorage.setItem('test-offline', '1'));
      await context.setOffline(false);
      await page.reload();
      await page.waitForFunction(() => document.querySelector('#preview').textContent.includes('central argument'));
      assert.equal(await page.evaluate(() => navigator.onLine), false);
      await page.evaluate(() => {
        sessionStorage.removeItem('test-offline');
        delete navigator.onLine;
        window.dispatchEvent(new Event('online'));
      });
    } else await context.setOffline(false);
    const text = () => [...gists.values()][0]?.files['texglass-notes.json']?.content || '';
    for (let n = 0; n < 50 && !text().includes('main difficulty'); n++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(text().includes('main difficulty'), 'the original paper was uploaded without reopening it');
    const papers = JSON.parse(text()).papers;
    assert.equal(papers[first.record.paper]?.notes[0]?.anchor.quote, 'main difficulty');
    assert.ok(Object.keys(papers).every((k) => !k.includes('second.tex')));
    assert.ok(await page.locator('#preview').textContent().then((s) => s.includes('central argument')));
  } finally { await browser.close(); }
});
}

test('Save without edits does not restore the same note after it was deleted in another tab', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const ns = require('../src/notes-sync.js');
    const paper = ns.paperKey({ name: 'bounds.tex', source: DOC });
    const key = 'texglass:notes:' + paper;
    const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1260, height: 800 } });
    await serve(context);
    const first = await context.newPage();
    await openDoc(first);
    const record = ns.track(ns.empty(paper), [{ id: 'a', note: 'Original', anchor: { quote: 'main difficulty' } }], new Date(2000, 0, 1));
    await first.evaluate(({ key, record }) => localStorage.setItem(key, JSON.stringify(record)), { key, record });
    await first.reload();
    const second = await context.newPage();
    await openDoc(second);
    await second.getByRole('button', { name: 'All my notes', exact: true }).click();
    await first.bringToFront();
    await first.locator('.tg-mcard-user[data-id="a"] .tg-mcard-edit').evaluate((el) => el.click());
    assert.equal(await first.locator('.tg-mcard-input').inputValue(), 'Original');
    await first.evaluate((key) => {
      addEventListener('storage', (e) => {
        if (e.key === key && JSON.parse(e.newValue || '{}').deleted?.a) document.body.dataset.receivedDelete = 'yes';
      });
    }, key);
    await second.evaluate(() => {
      const el = document.querySelector('[data-note-delete="a"]');
      el.click(); el.click();
    });
    await first.waitForFunction(() => document.body.dataset.receivedDelete === 'yes');
    await first.locator('.tg-mnote-save').click();
    const result = (await stored(first)).record;
    assert.equal(result.notes.length, 0);
    assert.ok(result.deleted.a);
    assert.deepEqual(await first.evaluate(() => window.TeXglassViewer.notes()), []);
  } finally { await browser.close(); }
});

test('importing a multi-paper backup syncs imported notes without opening those papers', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const ns = require('../src/notes-sync.js');
    const context = await browser.newContext({ serviceWorkers: 'block' });
    await serve(context);
    const gists = await fakeGist(context, 'tok');
    const page = await context.newPage();
    await page.addInitScript(() => localStorage.setItem('texglass:gist-token', 'tok'));
    await openDoc(page);
    await page.waitForFunction(() => !!localStorage.getItem('texglass:gist-synced'));
    const papers = Object.fromEntries(['second.tex', 'third.tex'].map((name) => {
      const key = ns.paperKey({ name, source: DOC });
      return [key, ns.track(ns.empty(key), [{ id: name, note: name, anchor: { quote: 'main difficulty' } }])];
    }));
    await page.setInputFiles('#notes-file', {
      name: 'backup.texglass.json', mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ papers })),
    });
    await page.waitForFunction(() => /Imported notes for 2 papers/.test(document.querySelector('#status').textContent));
    const remote = () => JSON.parse([...gists.values()][0]?.files['texglass-notes.json']?.content || '{}').papers || {};
    for (let n = 0; n < 60 && Object.keys(remote()).length < 2; n++) await new Promise((r) => setTimeout(r, 100));
    for (const [key, record] of Object.entries(papers)) assert.equal(remote()[key]?.notes[0]?.note, record.notes[0].note);
    await page.waitForFunction(() => !Object.keys(localStorage).some((k) => k.startsWith('texglass:notes-outbox:')));
    assert.deepEqual(await page.evaluate(() => window.TeXglassViewer.notes()), []);
  } finally { await browser.close(); }
});

test('one-paper Gist backups retain their paper key, while a per-paper export imports here', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const ns = require('../src/notes-sync.js');
    const context = await browser.newContext({ serviceWorkers: 'block' });
    await serve(context);
    const page = await context.newPage();
    await openDoc(page);
    const b = ns.paperKey({ name: 'bounds.tex', source: DOC });
    const a = ns.paperKey({ name: 'other.tex', source: DOC });
    const read = (key) => page.evaluate((key) => JSON.parse(localStorage.getItem('texglass:notes:' + key)), key);
    const file = (name, text) => page.setInputFiles('#notes-file', { name, mimeType: 'application/json', buffer: Buffer.from(text) });
    for (const bookmarks of [false, true]) {
      const note = { id: 'backup-' + bookmarks, note: 'Only on the original paper', anchor: { quote: 'main difficulty' } };
      const papers = { [a]: ns.track(ns.empty(a), [note]) };
      if (bookmarks) papers.library = { notes: [] };
      await file('backup.texglass.json', JSON.stringify({ papers }));
      await page.waitForFunction(({ a, id }) =>
        JSON.parse(localStorage.getItem('texglass:notes:' + a))?.notes.some((n) => n.id === id),
      { a, id: note.id }, { timeout: 4000 });
      assert.ok((await read(a))?.notes.some((n) => n.id === note.id));
      assert.equal(await read(b), null);
    }
    const copy = { id: 'ordinary-export', note: 'Copy here', anchor: { quote: 'main difficulty' } };
    await file('ordinary.texglass.json', ns.toFile(ns.track(ns.empty(a), [copy])));
    await page.waitForFunction(() => window.TeXglassViewer.notes().some((n) => n.id === 'ordinary-export'));
    assert.equal((await read(b)).notes[0].id, copy.id);
  } finally { await browser.close(); }
});
