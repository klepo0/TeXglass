'use strict';
// Pins and pin sets (src/pins.js, src/insight.js, src/pick.js): My pins in the
// reading order, each row the item · where it is with its note, a … menu for the
// rest; themed pin sets holding one pin in several, opened without changing My
// pins; Read pinned items for the pins or a set; Pinned · Add note · Add to set…
// · Undo after each pin. Kept with the notes. Skipped where Playwright and a browser are not installed.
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

const DOC = '\\documentclass{article}\n\\title{Sets}\n\\newtheorem{lemma}{Lemma}[section]\n\\newtheorem{theorem}[lemma]{Theorem}\n\\newcommand{\\R}{\\mathbb{R}}\n\\begin{document}\n\\maketitle\n\\section{Start}\n' +
  'Let $f\\colon \\R \\to \\R$ be smooth.\n\\begin{equation}\\label{eq:a} a = b \\end{equation}\n' +
  '\\begin{lemma}[Bound]\\label{first} First.\\end{lemma}\\begin{proof} Clear.\\end{proof}\n' +
  '\\begin{lemma}\\label{second} Second.\\end{lemma}\\begin{proof} Clear.\\end{proof}\n' +
  '\\begin{theorem}\\label{main} Last.\\end{theorem}\\begin{proof} By Lemmas~\\ref{first} and~\\ref{second}.\\end{proof}\n\\end{document}';

async function serve(page) {
  await page.route('http://texglass.test/**', (route) => {
    const p = new URL(route.request().url()).pathname.replace(/^\//, '') || 'index.html';
    const file = path.join(ROOT, p);
    if (p === 'sw.js' || !fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
    route.fulfill({ body: fs.readFileSync(file), contentType: TYPES[path.extname(p)] || 'application/octet-stream' });
  });
}

test('My pins: rows in the reading order, Move up / down and a note from the … menu, Read pinned items', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 760 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await serve(page);
    const open = async () => {
      await page.goto('http://texglass.test/index.html');
      await page.waitForSelector('#preview h1, #preview h2, #preview .section');
      await page.setInputFiles('#file-input', { name: 'sets.tex', mimeType: 'text/x-tex', buffer: Buffer.from(DOC) });
      await page.waitForFunction(() => document.querySelectorAll('#preview .theorem').length >= 3);
    };
    await open();
    const badge = () => page.$eval('#pins .tg-pins-badge', (b) => (b.hidden ? '' : b.textContent));
    const pinThm = async (label) => {
      await page.hover(`#preview .theorem[data-label="${label}"]`);
      await page.waitForSelector(`#preview .theorem[data-label="${label}"] .tg-pin-btn`, { state: 'attached' });
      await page.evaluate((l) => document.querySelector(`#preview .theorem[data-label="${l}"] .tg-pin-btn`).click(), label);
    };
    const rows = () => page.$$eval('.side-pins .tg-pins-row', (rs) => rs.map((r) => r.dataset.key));
    const menu = async (key) => {
      const more = `.side-pins [data-pins-more="${key}"]`;
      if (await page.getAttribute(more, 'aria-expanded') !== 'true') await page.click(more);
    };

    // pin two results and the equation
    await pinThm('main');
    await pinThm('first');
    await page.hover('#preview .math-display:has-text("(1)")');
    await page.waitForSelector('#preview .math-display .tg-pin-btn', { state: 'attached' });
    await page.evaluate(() => document.querySelector('#preview .math-display .tg-pin-btn').click());
    assert.equal(await badge(), '3');

    // My pins and Pin sets on top; the rows in the paper's order, each with where it is
    await openPins(page);
    assert.equal(await page.getAttribute('.side-pins .tg-pins-top [data-pins-page="mine"]', 'aria-pressed'), 'true');
    assert.match(await page.textContent('.side-pins .tg-pins-top [data-pins-page="mine"]'), /My pins\s*3/);
    assert.deepEqual(await rows(), ['eq:(1)', 'label:first', 'label:main']);
    assert.match(await page.textContent('.tg-pins-row[data-key="label:first"] .tg-pins-go'), /Lemma 1\.1.*· §1/);
    // nothing but the item and its … button on a row
    assert.equal(await page.locator('.side-pins .tg-pins-row').first().locator('button').count(), 2);

    // Move up from the … menu (the menu stays open for another move)
    await menu('label:main');
    await page.click('.side-pins [data-pins-move="-1"][data-key="label:main"]');
    await page.click('.side-pins [data-pins-move="-1"][data-key="label:main"]');
    assert.deepEqual(await rows(), ['label:main', 'eq:(1)', 'label:first']);
    await menu('label:first');
    await page.click('.side-pins [data-pins-move="-1"][data-key="label:first"]');
    await page.click('.side-pins [data-pins-move="-1"][data-key="label:first"]');
    assert.deepEqual(await rows(), ['label:first', 'label:main', 'eq:(1)']);
    assert.equal(await page.locator('.side-pins [data-pins-move="-1"][data-key="label:first"]').count(), 0, 'no Move up on the first row');

    // a one-line note, shown under the item
    await menu('label:main');
    await page.click('.side-pins .tg-pins-rowmenu [data-pins-memo="label:main"]');
    await page.fill('.tg-pins-memo-in', 'start the talk here');
    await page.keyboard.press('Enter');
    assert.equal(await page.textContent('.tg-pins-row[data-key="label:main"] .tg-pins-memo'), 'start the talk here');
    assert.equal(await page.isVisible('.side-pins'), true, 'Enter keeps the list open');

    // Read pinned items: the study sheet, in order, with the note
    await page.click('.side-pins [data-pins-act="show"]');
    await page.waitForSelector('#preview.pick-view .pick-sheet');
    assert.match(await page.textContent('.pick-sheet'), /Reading order/);
    const sheet = await page.$$eval('.pick-sheet li', (li) => li.map((x) => x.textContent));
    assert.equal(sheet.length, 3);
    assert.match(sheet[0], /Lemma 1\.1/);
    assert.match(sheet[1], /Theorem 1\.3.*start the talk here/);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#preview .pick-sheet, #preview .pick-memo').count(), 0, 'the sheet goes with the view');

    // kept with the notes: open the paper again
    await open();
    assert.equal(await badge(), '3');
    await openPins(page);
    assert.deepEqual(await rows(), ['label:first', 'label:main', 'eq:(1)']);
    assert.equal(await page.textContent('.tg-pins-row[data-key="label:main"] .tg-pins-memo'), 'start the talk here');
    // Unpin from the … menu
    await menu('eq:(1)');
    await page.click('.side-pins [data-pins-unpin="eq:(1)"]');
    assert.deepEqual(await rows(), ['label:first', 'label:main']);
    const stored = await page.evaluate(() => Object.keys(localStorage).map((k) => localStorage.getItem(k)).join('\n'));
    assert.match(stored, /"note":\{[^]*"n":"start the talk here"/);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('themed pin sets: one pin in several sets, a set opens without changing My pins, read a set, Pinned · Add note · Add to set… · Undo', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 760 } });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await serve(page);
    await page.goto('http://texglass.test/index.html');
    await page.waitForSelector('#preview h1, #preview h2, #preview .section');
    await page.setInputFiles('#file-input', { name: 'study.tex', mimeType: 'text/x-tex', buffer: Buffer.from(DOC) });
    await page.waitForFunction(() => document.querySelectorAll('#preview .theorem').length >= 3);
    const theorem = (key) => page.locator(`#preview .theorem[data-label="${key}"]`);
    const pin = async (el) => { await el.hover(); await el.locator('.tg-pin-btn').first().evaluate((b) => b.click()); };
    const panel = page.locator('.side-pins');
    const toast = page.locator('.tg-pin-toast');
    const keys = () => panel.locator('.tg-pins-row').evaluateAll((rows) => rows.map((r) => r.dataset.key));
    const badge = () => page.locator('#pins .tg-pins-badge').textContent();
    const newSetFrom = async (select, name) => {
      await select.focus();
      await select.selectOption({ label: 'New set…' });
      const input = select.locator('xpath=ancestor::*[contains(@class,"tg-set-choice")]').getByLabel('Set name');
      await input.fill(name);
      await input.press('Enter');
    };

    // pin: Pinned · Add note · Add to set… · Undo, at once
    await pin(theorem('first'));
    await toast.waitFor();
    assert.match(await toast.textContent(), /Pinned Lemma 1\.1/);
    await toast.getByRole('button', { name: 'Add note' }).click();
    await toast.getByRole('textbox').fill('Use this bound in my proof');
    await toast.getByRole('textbox').press('Enter');
    assert.match(await toast.textContent(), /Note saved/);
    await page.keyboard.press('Escape');
    await pin(theorem('main'));
    await newSetFrom(toast.getByLabel('Add to set…'), 'Exam revision');
    assert.match(await toast.textContent(), /Added to “Exam revision”/);
    // Undo takes the pin away, and out of the set it was just added to
    await pin(theorem('second'));
    await toast.getByLabel('Add to set…').focus();
    await toast.getByLabel('Add to set…').selectOption({ label: 'Exam revision' });
    await toast.getByRole('button', { name: 'Undo' }).click();
    assert.equal(await badge(), '2');
    assert.equal(await toast.isVisible(), false);

    await openPins(page);
    assert.match(await panel.locator('.tg-pins-row[data-key="label:first"] .tg-pins-memo').textContent(), /Use this bound in my proof/);
    // the lemma in two themes, from its … menu
    await panel.locator('[data-pins-more="label:first"]').click();
    await newSetFrom(panel.locator('.tg-pins-rowmenu').getByLabel('Add to set…'), 'Proof techniques');
    assert.match(await panel.locator('.tg-pins-rowmenu').textContent(), /Added to “Proof techniques”/);
    await panel.locator('.tg-pins-rowmenu').getByLabel('Add to set…').focus();
    await panel.locator('.tg-pins-rowmenu').getByLabel('Add to set…').selectOption({ label: 'Exam revision' });
    assert.match(await panel.locator('.tg-pins-rowmenu .tg-pins-in').textContent(), /In Proof techniques, Exam revision|In Exam revision, Proof techniques/);

    // Pin sets: the themes; open one: My pins stay as they are, the set is named, a way back
    await panel.locator('.tg-pins-top [data-pins-page="sets"]').click();
    assert.deepEqual(await panel.locator('[data-pins-open]').evaluateAll((b) => b.map((x) => x.dataset.pinsOpen)), ['Exam revision', 'Proof techniques']);
    assert.match(await panel.locator('[data-pins-open="Exam revision"]').textContent(), /2/);
    await panel.locator('[data-pins-open="Exam revision"]').click();
    assert.equal(await panel.locator('.tg-pins-settitle').textContent(), 'Exam revision');
    assert.deepEqual(await keys(), ['label:main', 'label:first'], 'in the order they were added');
    assert.equal(await badge(), '2', 'opening a set leaves My pins alone');
    // the note is the pin's own, in every set
    assert.match(await panel.locator('.tg-pins-row[data-key="label:first"] .tg-pins-memo').textContent(), /Use this bound/);
    // Read pinned items: only the set's items, then Done
    await panel.locator('[data-pins-act="read-set"]').click();
    await page.waitForSelector('#preview.pick-view');
    assert.match(await page.locator('.pick-bar').textContent(), /Exam revision: 2 items/);
    assert.equal(await theorem('second').isVisible(), false);
    await page.locator('.pick-bar [data-act="done"]').click();
    assert.equal(await theorem('second').isVisible(), true);
    // Remove from this set: the pin stays pinned
    await panel.locator('[data-pins-more="label:main"]').click();
    await panel.locator('[data-pins-remove="label:main"]').click();
    assert.deepEqual(await keys(), ['label:first']);
    assert.equal(await badge(), '2');
    // back to My pins
    await panel.getByRole('button', { name: 'Back to My pins' }).click();
    assert.deepEqual(await keys(), ['label:first', 'label:main']);
    // a new, empty set; delete it again (its pins stay)
    await panel.locator('.tg-pins-top [data-pins-page="sets"]').click();
    await panel.locator('[data-pins-act="new"]').click();
    await panel.locator('[data-pins-newname]').fill('Later');
    await panel.locator('[data-pins-newname]').press('Enter');
    assert.equal(await panel.locator('.tg-pins-settitle').textContent(), 'Later');
    await panel.locator('[data-pins-act="delete"]').click();
    await panel.locator('[data-pins-act="delete-ok"]').click();
    assert.deepEqual(await panel.locator('[data-pins-open]').evaluateAll((b) => b.map((x) => x.dataset.pinsOpen)), ['Exam revision', 'Proof techniques']);
    assert.equal(await badge(), '2');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('a direct dependency view expands one branch and saves the visible subset', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 760 } });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await serve(page);
    await page.goto('http://texglass.test/index.html');
    await page.waitForSelector('#preview h1, #preview h2, #preview .section');
    const source = DOC.replace('Second.\\end{lemma}\\begin{proof} Clear.', 'Second.\\end{lemma}\\begin{proof} By Lemma~\\ref{first}.')
      .replace('By Lemmas~\\ref{first} and~\\ref{second}.', 'By Lemma~\\ref{second}.');
    await page.setInputFiles('#file-input', { name: 'branches.tex', mimeType: 'text/x-tex', buffer: Buffer.from(source) });
    const theorem = (key) => page.locator(`#preview .theorem[data-label="${key}"]`);
    await theorem('main').hover();
    await theorem('main').getByRole('button', { name: 'What does this use?' }).click();
    const bar = page.locator('.pick-bar');
    const direct = bar.getByRole('button', { name: 'Direct', exact: true });
    assert.equal(await theorem('first').isVisible(), true);
    await direct.click();
    assert.equal(await theorem('first').isVisible(), false);
    assert.equal(await theorem('second').isVisible(), true);
    await theorem('second').getByRole('button', { name: /Expand branch/ }).click();
    assert.equal(await theorem('first').isVisible(), true);
    await theorem('second').getByRole('button', { name: /Collapse branch/ }).click();
    assert.equal(await theorem('first').isVisible(), false);
    await bar.locator('[data-act="keep-menu"]').click();
    await bar.getByRole('menuitem', { name: 'Save as pin set' }).click();
    await bar.locator('[data-act="done"]').click();
    await openPins(page);
    await page.click('.side-pins .tg-pins-top [data-pins-page="sets"]');
    const set = page.locator('.side-pins [data-pins-open]').filter({ hasText: 'selected branches' });
    await set.click();
    assert.deepEqual(await page.locator('.side-pins .tg-pins-row').evaluateAll((rows) => rows.map((r) => r.dataset.key).sort()), ['label:main', 'label:second']);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
