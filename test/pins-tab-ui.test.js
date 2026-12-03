'use strict';
// The side panel's Pins tab (src/pins.js panel, src/insight.js sidePanel): My
// pins and Pin sets at the top; rows in the reading order with where each is
// and its note, a … menu for the rest; a click goes to the item. Also: a proof's pin sits
// by its title, and text pinned across paragraphs keeps them all in Show only
// these. Skipped where Playwright and a browser are not installed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

let chromium = null;
try { ({ chromium } = require('playwright')); } catch (e) { /* not installed */ }

const ROOT = path.join(__dirname, '..');

/** The pin opens the side panel's Pins tab; a second click would close it again. */
async function openPins(page) {
  if (!(await page.isVisible('.side-pins'))) await page.click('#pins');
  await page.waitForSelector('.side-pins', { state: 'visible' });
}

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json' };

const DOC = '\\documentclass{article}\n\\title{Tab}\n\\newtheorem{lemma}{Lemma}[section]\n\\newtheorem{theorem}[lemma]{Theorem}\n\\begin{document}\n\\maketitle\n\\section{Start}\n' +
  'Alpha words begin here and run on for a while.\n\nBravo words follow in a second paragraph.\n\nCharlie words stay out.\n' +
  'Filler text that only takes room on the page, so that a jump has somewhere to go.\n\n'.repeat(30) +
  '\\begin{equation}\\label{eq:a} a = b \\end{equation}\n\\[ x^2 + y^2 = r^2 \\]\n' +
  '\\begin{lemma}[Bound]\\label{first} First.\\end{lemma}\\begin{proof} Clear.\\end{proof}\n' +
  '\\begin{theorem}\\label{main} Last.\\end{theorem}\\begin{proof} By Lemma~\\ref{first}.\\end{proof}\n\\end{document}';

async function serve(page) {
  await page.route('http://texglass.test/**', (route) => {
    const p = new URL(route.request().url()).pathname.replace(/^\//, '') || 'index.html';
    const file = path.join(ROOT, p);
    if (p === 'sw.js' || !fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
    route.fulfill({ body: fs.readFileSync(file), contentType: TYPES[path.extname(p)] || 'application/octet-stream' });
  });
}

test('the Pins tab, the proof pin by its title, and text pinned over paragraphs', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 760 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await serve(page);
    await page.goto('http://texglass.test/index.html');
    await page.waitForSelector('#preview h1, #preview h2, #preview .section');
    await page.setInputFiles('#file-input', { name: 'tab.tex', mimeType: 'text/x-tex', buffer: Buffer.from(DOC) });
    await page.waitForFunction(() => document.querySelectorAll('#preview .theorem').length >= 2);
    const badge = () => page.$eval('#pins .tg-pins-badge', (b) => (b.hidden ? '' : b.textContent));

    // the proof's pin: right after "Proof.", not at the block's far right
    const proof = page.locator('#preview .theorem[data-label="main"] + .proof, #preview .proof:has-text("By Lemma")').first();
    await proof.hover();
    await page.waitForSelector('#preview .proof .tg-pin-btn', { state: 'attached' });
    const where = await proof.evaluate((p) => {
      const b = p.querySelector('.tg-pin-btn');
      const h = p.querySelector('.proof-head');
      return { after: b.previousElementSibling === h || (h.compareDocumentPosition(b) & 4) !== 0, sameLine: b.parentElement === h.parentElement, pos: getComputedStyle(b).position };
    });
    assert.deepEqual(where, { after: true, sameLine: true, pos: 'static' });

    // pin two results, put them in order, save a set
    const pinThm = async (label) => {
      await page.hover(`#preview .theorem[data-label="${label}"]`);
      await page.waitForSelector(`#preview .theorem[data-label="${label}"] .tg-pin-btn`, { state: 'attached' });
      await page.evaluate((l) => document.querySelector(`#preview .theorem[data-label="${l}"] .tg-pin-btn`).click(), label);
    };
    await pinThm('main');
    await pinThm('first');
    // the Pins tab: My pins under My pins | Pin sets, in the paper's order
    await openPins(page);
    const P = '.side-pins ';
    const rowsIn = () => page.$$eval(P + '.tg-pins-row', (r) => r.map((x) => x.dataset.key));
    const menu = async (key) => {
      const more = P + `[data-pins-more="${key}"]`;
      if (await page.getAttribute(more, 'aria-expanded') !== 'true') await page.click(more);
    };
    assert.deepEqual(await rowsIn(), ['label:first', 'label:main']);
    // reorder and note from a row's … menu
    await menu('label:first');
    await page.click(P + '[data-pins-move="1"][data-key="label:first"]');
    assert.deepEqual(await rowsIn(), ['label:main', 'label:first']);
    await menu('label:main');
    await page.click(P + '.tg-pins-rowmenu [data-pins-memo="label:main"]');
    await page.fill('.tg-pins-memo-in', 'the point of it all');
    await page.keyboard.press('Enter');
    assert.match(await page.textContent(P + '.tg-pins-row[data-key="label:main"]'), /Theorem 1\.2 · §1\s*the point of it all/);
    // a click goes there
    await page.evaluate(() => { document.getElementById('preview-pane').scrollTop = 0; });
    await page.waitForTimeout(200);
    const before = await page.$eval('#preview .theorem[data-label="main"]', (el) => el.getBoundingClientRect().top);
    assert.ok(before > 760, 'out of sight first: ' + before);
    await page.click(P + '.tg-pins-row[data-key="label:main"] .tg-pins-go');
    await page.waitForTimeout(700);
    const top = await page.$eval('#preview .theorem[data-label="main"]', (el) => el.getBoundingClientRect().top);
    assert.ok(top > 0 && top < 700, 'jumped to Theorem 1.2: ' + top);
    // Unpin from the menu; pin again
    await menu('label:first');
    await page.click(P + '[data-pins-unpin="label:first"]');
    assert.equal(await badge(), '1');
    assert.deepEqual(await rowsIn(), ['label:main']);
    await pinThm('first');
    assert.equal(await badge(), '2');
    // Clear all asks first, then unpins everything; Undo on the map brings nothing back here, so pin again
    await page.click(P + '[data-pins-act="clear"]');
    await page.click(P + '[data-pins-act="clear-cancel"]');
    assert.equal(await badge(), '2');
    await page.click(P + '[data-pins-act="clear"]');
    await page.click(P + '[data-pins-act="clear-ok"]');
    assert.equal(await badge(), '');
    assert.match(await page.textContent(P + '.tg-pins-empty'), /Nothing pinned yet/);
    await pinThm('main');
    await pinThm('first');
    assert.equal(await badge(), '2');
    // Read pinned items from the tab
    await page.click(P + '[data-pins-act="show"]');
    await page.waitForSelector('#preview.pick-view');
    await page.keyboard.press('Escape');

    // text over two paragraphs: Show only these keeps both
    await page.evaluate(() => { document.getElementById('preview-pane').scrollTop = 0; });
    await page.waitForTimeout(200);
    const a = await page.locator('#preview p', { hasText: 'Alpha words' }).first().boundingBox();
    const b = await page.locator('#preview p', { hasText: 'Bravo words' }).first().boundingBox();
    await page.mouse.move(a.x + 2, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + 120, b.y + b.height / 2, { steps: 6 });
    await page.mouse.up();
    await page.waitForSelector('.tg-hlbar:not([hidden])');
    await page.click('.tg-hlbar-pin');
    assert.equal(await badge(), '3');
    await openPins(page);
    await page.click('.side-pins [data-pins-act="show"]');
    await page.waitForSelector('#preview.pick-view');
    const seen = async (txt) => page.locator('#preview p', { hasText: txt }).first().isVisible();
    assert.equal(await seen('Alpha words'), true);
    assert.equal(await seen('Bravo words'), true, 'the second paragraph of the passage stays too');
    assert.equal(await seen('Charlie words'), false);
    await page.keyboard.press('Escape');

    // an unnumbered display has a pin too
    const disp = page.locator('#preview .math-display', { hasText: 'r' }).filter({ hasNot: page.locator('.tag') }).first();
    await disp.scrollIntoViewIfNeeded();
    await disp.hover();
    await page.waitForSelector('#preview .math-display:not(:has(.tag)) .tg-pin-btn', { state: 'attached' });
    await page.evaluate(() => document.querySelector('#preview .math-display:not(:has(.tag)) .tg-pin-btn').click());
    assert.equal(await badge(), '4');
    await openPins(page);
    assert.match(await page.textContent('.side-pins'), /Unnumbered equation \(x\^2 \+ y\^2 = r\^2\)/);
    await page.click('.side-pins [data-pins-act="show"]');
    await page.waitForSelector('#preview.pick-view');
    assert.equal(await page.locator('#preview .math-display:not(:has(.tag))').first().isVisible(), true, 'shown under Show only these');
    await page.keyboard.press('Escape');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('the Pins tab follows the view on screen: What does this use? lists its set there, and the header names the pin set', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 760 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await serve(page);
    await page.goto('http://texglass.test/index.html');
    await page.waitForSelector('#preview h1, #preview h2, #preview .section');
    await page.setInputFiles('#file-input', { name: 'tab-view.tex', mimeType: 'text/x-tex', buffer: Buffer.from(DOC) });
    await page.waitForFunction(() => document.querySelectorAll('#preview .theorem').length >= 2);
    // pin Lemma 1.1 and save the pins as a set
    await page.hover('#preview .theorem[data-label="first"]');
    await page.waitForSelector('#preview .theorem[data-label="first"] .tg-pin-btn', { state: 'attached' });
    await page.evaluate(() => document.querySelector('#preview .theorem[data-label="first"] .tg-pin-btn').click());
    await openPins(page);
    const pins = page.locator('.side-pins');
    await pins.locator('[data-pins-more="label:first"]').click();
    const toReview = pins.locator('.tg-pins-rowmenu').getByLabel('Add to set…');
    await toReview.focus();
    await toReview.selectOption({ label: 'New set…' });
    const reviewName = pins.getByRole('textbox', { name: 'Set name' });
    await reviewName.fill('Review');
    await reviewName.press('Enter');
    const head = () => page.evaluate(() => {
      const h = document.querySelector('.side-pins .tg-pins-panel .tg-pins-head');
      return h && Array.from(h.children).map((c) => c.textContent.trim()).join(' ');
    });
    // What does this use? on the theorem: the tab shows its set, not the reader's pins
    await page.hover('#preview .theorem[data-label="main"]');
    await page.waitForSelector('#preview .theorem[data-label="main"] .uses-btn', { state: 'attached' });
    await page.evaluate(() => document.querySelector('#preview .theorem[data-label="main"] .uses-btn').click());
    await page.waitForFunction(() => document.querySelector('.side-pins .tg-pins-head-view'));
    assert.match(await head(), /^Showing 2 Theorem 1\.2 with what it uses$/);
    const rows = () => page.$$eval('.side-pins .tg-pins-panel .tg-pins-go', (bs) => bs.map((b) => b.textContent));
    assert.deepEqual(await rows(), ['Lemma 1.1', 'Theorem 1.2']);
    assert.match(await page.textContent('.side-pins .tg-pins-viewnote'), /your 1 pin comes back/);
    const addAll = pins.getByRole('combobox', { name: 'Add all to…' });
    assert.equal(await pins.getByRole('button', { name: 'Add to my pins' }).count(), 0);
    await addAll.focus();
    await addAll.selectOption({ label: 'Review' });
    assert.match(await pins.locator('.tg-pins-actions .tg-set-feedback').textContent(), /Added to “Review”/);
    await addAll.selectOption({ label: 'Review' });
    assert.match(await pins.locator('.tg-pins-actions .tg-set-feedback').textContent(), /Already in “Review”/);
    // switching to "Used in" moves the tab along
    await page.click('.pick-bar [data-dir="usedBy"]');
    await page.waitForFunction(() => /what uses it/.test(document.querySelector('.side-pins .tg-pins-head').textContent));
    assert.deepEqual(await rows(), ['Theorem 1.2']);
    await page.click('.pick-bar [data-dir="uses"]');
    // × takes one out of the view (not out of the pins)
    await page.click('.side-pins .tg-pins-panel .tg-pins-x >> nth=0');
    await page.waitForFunction(() => document.querySelectorAll('.side-pins .tg-pins-panel .tg-pins-go').length === 1);
    assert.equal(await page.evaluate(() => document.querySelector('#preview .theorem[data-label="first"]').offsetParent), null);
    assert.match(await page.textContent('.pick-bar .uses-what'), /changed/);
    await addAll.focus();
    await addAll.selectOption({ label: 'New set…' });
    const subsetName = pins.getByRole('textbox', { name: 'Set name' });
    await subsetName.fill('Filtered dependencies');
    await subsetName.press('Enter');
    // Done: back to the reader's own pins
    await page.click('.side-pins [data-pins-act="view-done"]');
    await page.waitForFunction(() => !document.querySelector('.side-pins .tg-pins-head-view'));
    assert.deepEqual(await page.$$eval('.side-pins .tg-pins-row', (r) => r.map((x) => x.dataset.key)), ['label:first']);
    assert.equal(await page.evaluate(() => document.getElementById('preview').classList.contains('pick-view')), false);
    await pins.locator('.tg-pins-top [data-pins-page="sets"]').click();
    await pins.locator('[data-pins-open="Review"]').click();
    assert.deepEqual(await rows(), ['Lemma 1.1 (Bound) · §1', 'Theorem 1.2 · §1']);
    await pins.locator('.tg-pins-back').click();
    await pins.locator('[data-pins-open="Filtered dependencies"]').click();
    assert.deepEqual(await rows(), ['Theorem 1.2 · §1']);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
