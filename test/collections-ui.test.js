'use strict';
// Sets across papers (collections, src/pins.js, app.js): pins from one paper
// added to a set across papers in the Pins tab, then from a second paper; My
// library's Sets tab lists both papers, with each paper's own pin sets, and a
// click on an item in the other paper opens that paper (its saved copy) at the
// item. Skipped where Playwright and a browser are not installed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

let chromium = null;
try { ({ chromium } = require('playwright')); } catch (e) { /* not installed */ }

const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json' };
const filler = 'Filler text that only takes room on the page, so that a jump has somewhere to go.\n\n'.repeat(30);
const docOf = (title, name) => '\\documentclass{article}\n\\title{' + title + '}\n\\newtheorem{theorem}{Theorem}\n\\begin{document}\n\\maketitle\n\\section{Start}\n' + filler +
  '\\begin{theorem}[' + name + ']\\label{main} Statement.\\end{theorem}\n\\end{document}';

async function serve(page) {
  await page.route('http://texglass.test/**', (route) => {
    const p = new URL(route.request().url()).pathname.replace(/^\//, '') || 'index.html';
    const file = path.join(ROOT, p);
    if (p === 'sw.js' || !fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
    route.fulfill({ body: fs.readFileSync(file), contentType: TYPES[path.extname(p)] || 'application/octet-stream' });
  });
}

test('a collection gathers pins from two papers and opens either', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 760 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await serve(page);
    await page.goto('http://texglass.test/index.html');
    await page.waitForSelector('#preview h1, #preview h2, #preview .section');
    const open = async (title, name) => {
      await page.setInputFiles('#file-input', { name: title + '.tex', mimeType: 'text/x-tex', buffer: Buffer.from(docOf(title, name)) });
      await page.waitForFunction((n) => (document.querySelector('#preview .theorem') || {}).textContent?.includes(n), name);
    };
    const pinMain = async () => {
      await page.hover('#preview .theorem[data-label="main"]');
      await page.evaluate(() => document.querySelector('#preview .theorem[data-label="main"] .tg-pin-btn').click());
    };
    const P = '.side-pins ';

    const L = '#library-sets ';
    const library = async () => {
      await page.click(P + '[data-coll-act="library"]');
      await page.waitForSelector('#library-dialog[open] #library-sets:not([hidden])');
    };

    // the first paper: kept offline, its theorem pinned and put in "Talk"
    await open('Alpha', 'Alpha bound');
    await page.click('#bookmark');
    await page.check('#bookmark-offline');
    await page.waitForFunction(() => document.getElementById('save-offline').getAttribute('aria-pressed') === 'true');
    await page.click('#bookmark-done');
    await page.click('[data-side-tab="pins"]');
    await page.click(P + '.tg-pins-top [data-pins-page="sets"]'); // sets across papers sit with the pin sets
    assert.match(await page.textContent(P + '.tg-coll-part'), /A set across papers gathers pins/);
    await pinMain();
    await page.click(P + '[data-coll-act="add"]');
    await page.fill(P + '.tg-coll-name', 'Talk');
    await page.keyboard.press('Enter');
    assert.match(await page.textContent(P + '.tg-coll-part'), /One set across papers: “Talk”/);

    // the second paper: the same, into the same set
    await open('Bravo', 'Bravo estimate');
    await page.click('[data-side-tab="pins"]');
    await page.click(P + '.tg-pins-top [data-pins-page="sets"]');
    await pinMain();
    await page.click(P + '[data-coll-act="add"]');
    assert.equal(await page.inputValue(P + '.tg-coll-name'), 'Talk', 'the set there is offered');
    await page.keyboard.press('Enter');

    // My library lists it under Sets, with both papers
    await library();
    assert.equal(await page.getAttribute('#library-tab-sets', 'aria-selected'), 'true');
    assert.match(await page.textContent(L + 'details[data-coll="Talk"] summary'), /2 from 2 papers/);
    if (!(await page.$eval(L + 'details[data-coll="Talk"]', (d) => d.open))) await page.click(L + 'details[data-coll="Talk"] summary .tg-sets-name');
    assert.deepEqual(await page.$$eval(L + 'details .tg-coll-paper', (d) => d.map((x) => x.textContent.trim())), ['Alpha', 'Bravo open']);

    // a click on the first paper's theorem opens that paper (saved copy) there
    await page.click(L + '.tg-coll-row:has-text("Theorem 1 (Alpha bound)") .tg-coll-go');
    await page.waitForFunction(() => (document.querySelector('#preview .theorem') || {}).textContent?.includes('Alpha bound'));
    assert.equal(await page.$eval('#library-dialog', (d) => d.open), false, 'the library closed');
    await page.waitForTimeout(800);
    const top = await page.$eval('#preview .theorem[data-label="main"]', (el) => el.getBoundingClientRect().top);
    assert.ok(top > 0 && top < 700, 'at the theorem: ' + top);

    // × takes one out; the set's × deletes it
    await page.click('[data-side-tab="pins"]');
    await page.click(P + '.tg-pins-top [data-pins-page="sets"]');
    await library();
    if (!(await page.$eval(L + 'details[data-coll="Talk"]', (d) => d.open))) await page.click(L + 'details[data-coll="Talk"] summary .tg-sets-name');
    await page.click(L + '.tg-coll-row:has-text("Bravo estimate") [data-coll-x]');
    assert.match(await page.textContent(L + 'details[data-coll="Talk"] summary'), /1 from 1 paper/);
    await page.click(L + '[data-coll-del="Talk"]');
    assert.equal(await page.locator(L + 'details[data-coll]').count(), 0);
    await page.click('#library-close');
    // kept for the next visit
    const kept = await page.evaluate(() => JSON.parse(localStorage.getItem('texglass:collections')).notes.length);
    assert.equal(kept, 0);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('My library lists each paper’s pin sets and opens one in its paper', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 760 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await serve(page);
    await page.goto('http://texglass.test/index.html');
    await page.waitForSelector('#preview h1, #preview h2, #preview .section');
    const open = async (title, name) => {
      await page.setInputFiles('#file-input', { name: title + '.tex', mimeType: 'text/x-tex', buffer: Buffer.from(docOf(title, name)) });
      await page.waitForFunction((n) => (document.querySelector('#preview .theorem') || {}).textContent?.includes(n), name);
    };
    // Alpha: in the library with an offline copy, its theorem in the pin set "Exam"
    await open('Alpha', 'Alpha bound');
    await page.click('#bookmark');
    assert.equal(await page.getAttribute('#bookmark', 'aria-label'), 'In library');
    await page.check('#bookmark-offline');
    await page.waitForFunction(() => document.getElementById('save-offline').getAttribute('aria-pressed') === 'true');
    await page.click('#bookmark-done');
    await page.hover('#preview .theorem[data-label="main"]');
    await page.evaluate(() => document.querySelector('#preview .theorem[data-label="main"] .tg-pin-btn').click());
    const select = page.locator('.tg-pin-toast').getByLabel('Add to set…');
    await select.focus();
    await select.selectOption({ label: 'New set…' });
    const input = select.locator('xpath=ancestor::*[contains(@class,"tg-set-choice")]').getByLabel('Set name');
    await input.fill('Exam');
    await input.press('Enter');
    await page.keyboard.press('Escape');

    // Bravo open; My library → Sets lists Alpha's "Exam"
    await open('Bravo', 'Bravo estimate');
    await page.click('#more');
    await page.click('#library-open');
    await page.click('#library-tab-sets');
    assert.match(await page.textContent('#library-tab-sets'), /Sets \(1\)/);
    assert.equal(await page.isVisible('#library-list'), false, 'the papers are on the other tab');
    const go = page.locator('#library-sets .library-set-go[data-set="Exam"]');
    assert.match(await go.textContent(), /Exam\s+1 item/);
    await go.click();
    await page.waitForFunction(() => (document.querySelector('#preview .theorem') || {}).textContent?.includes('Alpha bound'));
    await page.waitForSelector('.side-pins .tg-pins-settitle');
    assert.equal(await page.textContent('.side-pins .tg-pins-settitle'), 'Exam');

    // Remove from library: off the list, and the offline copy goes too
    await page.click('#bookmark');
    await page.click('#bookmark-remove');
    await page.waitForFunction(() => document.getElementById('save-offline').getAttribute('aria-pressed') === 'false');
    assert.equal(await page.getAttribute('#bookmark', 'aria-label'), 'Add to library');
    assert.equal(await page.isVisible('#save-offline'), false, 'one library button in the toolbar');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('an offline copy the browser cannot delete stays shown, and Remove from library says so', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 760 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await serve(page);
    await page.goto('http://texglass.test/index.html');
    await page.waitForSelector('#preview h1, #preview h2, #preview .section');
    await page.setInputFiles('#file-input', { name: 'Alpha.tex', mimeType: 'text/x-tex', buffer: Buffer.from(docOf('Alpha', 'Alpha bound')) });
    await page.waitForFunction(() => (document.querySelector('#preview .theorem') || {}).textContent?.includes('Alpha bound'));
    await page.click('#bookmark');
    await page.check('#bookmark-offline');
    await page.waitForFunction(() => document.getElementById('save-offline').getAttribute('aria-pressed') === 'true');
    // from now on IndexedDB refuses to delete
    await page.evaluate(() => { IDBObjectStore.prototype.delete = function () { throw new DOMException('refused', 'UnknownError'); }; });
    const stored = () => page.evaluate(async () => (await (await window.TeXglassLibrary.open()).all()).length);

    // unticking: the box stays ticked, and the reader is told
    await page.uncheck('#bookmark-offline').catch(() => {}); // Playwright notices the box re-ticked
    await page.waitForFunction(() => /could not be deleted/.test(document.getElementById('status').textContent));
    assert.equal(await page.isChecked('#bookmark-offline'), true);
    assert.equal(await page.getAttribute('#save-offline', 'aria-pressed'), 'true');

    // Remove from library: off the synced list, the copy still shown as here
    await page.click('#bookmark-remove');
    await page.waitForFunction(() => /Removed from your synced library, but the offline copy/.test(document.getElementById('status').textContent));
    assert.equal(await page.getAttribute('#bookmark', 'aria-pressed'), 'false');
    assert.equal(await page.getAttribute('#save-offline', 'aria-pressed'), 'true');
    assert.equal(await stored(), 1, 'the copy is still on the device');

    // My library's Remove copy: the row stays, with a warning
    await page.click('#more');
    await page.click('#library-open');
    await page.click('#library-list .library-remove');
    await page.waitForFunction(() => /could not be deleted/.test(document.getElementById('library-message').textContent));
    assert.equal(await page.locator('#library-list .library-item').count(), 1);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('an in-flight Gist reply cannot roll back a collection edit', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage();
    await serve(page);
    await page.goto('http://texglass.test/index.html');
    await page.waitForSelector('#preview h1, #preview h2, #preview .section');
    await page.evaluate(() => {
      const N = window.TeXglassNotesSync;
      const C = window.TeXglassCollections;
      const item = (key) => ({ paper: 'tex:a', key });
      const original = C.add(C.emptyList(), 'Talk', [item('old')]);
      localStorage.setItem('texglass:collections', JSON.stringify(original));
      const token = 'tok';
      localStorage.setItem('texglass:gist-token', token);
      const copies = [];
      let resolve;
      const wait = new Promise((done) => { resolve = done; });
      window.__collectionsSends = copies;
      window.__editCollection = () => {
        const list = C.add(C.remove(original, [original.notes[0].id]), 'Talk', [item('new')]);
        localStorage.setItem('texglass:collections', JSON.stringify(list));
        resolve();
      };
      N.gist = () => ({
        id: () => 'g1',
        encrypted: () => false,
        turnedOff: () => false,
        async sync(key, record) {
          if (key !== C.LIST_KEY) return record;
          copies.push(record.notes.map((n) => n.anchor.key));
          if (copies.length === 1) await wait;
          return record; // the first call returns its stale snapshot
        },
      });
    });
    await page.click('#more');
    await page.click('#notes-sync');
    await page.click('#notes-sync-now');
    await page.waitForFunction(() => window.__collectionsSends.length === 1);
    await page.evaluate(() => window.__editCollection());
    await page.waitForFunction(() => window.__collectionsSends.length === 2);
    assert.deepEqual(await page.evaluate(() => window.__collectionsSends), [['old'], ['new']]);
    assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('texglass:collections')).notes.map((n) => n.anchor.key)), ['new']);
  } finally { await browser.close(); }
});
