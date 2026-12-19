'use strict';
// Exercises the real viewer, including note persistence and a narrow visual viewport.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

let chromium;
try { ({ chromium } = require('playwright')); } catch (e) { /* optional */ }
const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json' };
const PASSAGE = 'Apply the square estimate to the remainder.';
const TEX = '\\documentclass{article}\n\\title{Anchored note test}\n\\newtheorem{lemma}{Lemma}\n\\begin{document}\n\\maketitle\n\\section{Estimates}\n' +
  Array.from({ length: 24 }, (_, n) => 'Earlier line ' + n + ' with context.\n\n').join('') +
  '\\begin{lemma}[Error bound]\\label{bound} The remainder is small.\\end{lemma}\n\\begin{proof}' + PASSAGE +
  ' Then pass to the limit.\\end{proof}\n\n' +
  Array.from({ length: 24 }, (_, n) => 'Later line ' + n + ' with context.\n\n').join('') + '\\end{document}';

async function open(browser, options) {
  const page = await browser.newPage({ serviceWorkers: 'block', ...options });
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('http://texglass.test/**', (route) => {
    const name = new URL(route.request().url()).pathname.slice(1) || 'index.html';
    const file = path.join(ROOT, name);
    if (!fs.existsSync(file) || name === 'sw.js') return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ body: fs.readFileSync(file), contentType: TYPES[path.extname(file)] || 'application/octet-stream' });
  });
  await page.route(/^https?:\/\/(?!texglass\.test)/, (route) => route.fulfill({ status: 503, body: '' }));
  const load = async () => {
    await page.goto('http://texglass.test/index.html');
    await page.waitForSelector('#preview h1, #preview h2');
    await page.setInputFiles('#file-input', { name: 'anchored-note.tex', mimeType: 'text/x-tex', buffer: Buffer.from(TEX) });
    await page.locator('#preview .proof').filter({ hasText: PASSAGE }).waitFor();
    await page.locator('#preview .proof').filter({ hasText: PASSAGE }).scrollIntoViewIfNeeded();
  };
  await load();
  return { page, load, errors };
}

async function selectPassage(page, keyboard) {
  await page.evaluate(({ passage, keyboard }) => {
    const proof = [...document.querySelectorAll('#preview .proof')].find((p) => p.textContent.includes(passage));
    const w = document.createTreeWalker(proof, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = w.nextNode())) {
      const start = node.data.indexOf(passage);
      if (start === -1) continue;
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, start + passage.length);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      if (keyboard) document.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowRight', shiftKey: true }));
      return;
    }
    throw Error('The passage was not found');
  }, { passage: PASSAGE, keyboard });
  return page.getByRole('button', { name: 'Add note', exact: true });
}

test('phone: write, reopen, and edit one anchored math note without creating a pin', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const { page, load, errors } = await open(browser, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const notes = () => page.evaluate(() => window.TeXglassViewer.notes());
    const jumpTop = () => page.locator('#preview-pane').evaluate((p) => p.scrollTop);
    const pinCount = () => page.evaluate(() => window.TeXglassViewer.insight().pinEntries().length);
    const opener = await selectPassage(page, false);
    await opener.waitFor();
    const before = await jumpTop();
    await opener.tap();
    const sheet = page.locator('.tg-mnote-sheet:visible');
    const input = sheet.getByRole('textbox', { name: 'Note text' });
    await input.fill('Discard this draft.');
    await sheet.getByRole('button', { name: 'Cancel', exact: true }).tap();
    await sheet.waitFor({ state: 'hidden' });
    assert.equal((await notes()).length, 0);
    assert.equal(await page.locator('.tg-mdot-mine').count(), 0);
    await selectPassage(page, false);
    await opener.tap();
    await input.fill('Why does $x^2 \\le y$ here?');
    await sheet.getByRole('region', { name: 'Note math preview' }).locator('.katex').waitFor();
    const text = await sheet.textContent();
    assert.match(text, /Proof of Lemma 1|Lemma 1.*Estimates/s);
    assert.match(text, /Apply the square estimate to the remainder/);
    assert.equal((await notes()).length, 0, 'no unsaved note persisted');
    await page.setViewportSize({ width: 390, height: 480 });
    const save = sheet.getByRole('button', { name: 'Save', exact: true });
    assert.ok((await save.boundingBox()).y + (await save.boundingBox()).height <= 480);
    await save.tap();
    await sheet.waitFor({ state: 'hidden' });
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await pinCount(), 0);
    assert.equal((await notes())[0].anchor.quote, PASSAGE);
    assert.equal((await notes())[0].note, 'Why does $x^2 \\le y$ here?');
    assert.ok(Math.abs((await jumpTop()) - before) < 50, 'editing did not take the reader to another part of the paper');

    const dot = page.locator('.tg-mdot-mine');
    if (await dot.isVisible()) {
      // the dot shows the note in a sheet; "Show in margin" opens the margin on it
      await dot.tap();
      await page.getByRole('button', { name: 'Show in margin', exact: true }).tap();
    }
    const edit = page.getByRole('button', { name: 'Edit note', exact: true });
    await page.locator('.tg-mcard-user .katex').waitFor({ state: 'attached' });
    await edit.tap();
    assert.equal(await input.inputValue(), 'Why does $x^2 \\le y$ here?');
    await input.fill('The remainder is smaller than $y$.');
    await save.tap();
    await sheet.waitFor({ state: 'hidden' });
    await load();
    await page.waitForFunction(() => window.TeXglassViewer.notes().some((n) => n.note === 'The remainder is smaller than $y$.'));
    assert.equal((await notes()).length, 1);
    assert.equal(await pinCount(), 0);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('desktop: open the margin editor and save by keyboard, then cancel an edit', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const { page, errors } = await open(browser, { viewport: { width: 1200, height: 800 } });
    const opener = await selectPassage(page, true);
    await opener.focus();
    await page.keyboard.press('Enter');
    const editor = page.locator('.tg-mnote-editor:visible');
    const input = editor.getByRole('textbox', { name: 'Note text' });
    await input.fill('Keep this proof idea.');
    assert.equal(await editor.getByRole('button', { name: 'Save', exact: true }).isVisible(), true);
    await input.press('Control+Enter');
    const edit = page.getByRole('button', { name: 'Edit note', exact: true });
    await edit.focus();
    await page.keyboard.press('Enter');
    await input.fill('Discard this edit.');
    await input.press('Escape');
    await editor.waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(() => window.TeXglassViewer.notes()[0].note), 'Keep this proof idea.');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

for (const width of [1200, 390]) {
  test(`a draft stays unsaved and resumes on its own paper (${width}px)`, { skip: !chromium && 'Playwright is not installed' }, async (t) => {
    let browser;
    try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
    try {
      const { page, errors } = await open(browser, { viewport: { width, height: 800 }, isMobile: width < 500, hasTouch: width < 500 });
      const input = page.locator('.tg-mcard-input');
      const loadFile = (name, text) => page.setInputFiles('#file-input', { name, mimeType: 'text/x-tex', buffer: Buffer.from(text) });
      const original = () => loadFile('anchored-note.tex', TEX);
      const other = () => loadFile('other-paper.tex', TEX.replace('Anchored note test', 'Another paper').replace(PASSAGE, 'Different proof.'));
      await (await selectPassage(page, width >= 500)).click();
      await input.fill('Draft that belongs only to the first paper');
      await other();
      await page.locator('#preview .proof').filter({ hasText: 'Different proof.' }).waitFor();
      assert.equal(await page.locator('.tg-mnote-editor').count(), 0);
      await page.locator('#status').getByText('Note draft kept in this tab.', { exact: false }).waitFor();
      assert.deepEqual(await page.evaluate(() => window.TeXglassViewer.notes()), []);

      await original();
      await input.waitFor();
      assert.equal(await input.inputValue(), 'Draft that belongs only to the first paper');
      assert.deepEqual(await page.evaluate(() => window.TeXglassViewer.notes()), [], 'reopening did not save the draft');
      await page.locator('.tg-mnote-save').click();
      assert.equal(await page.evaluate(() => window.TeXglassViewer.notes()[0].note), 'Draft that belongs only to the first paper');
      assert.equal(await page.evaluate(() => window.TeXglassViewer.notes()[0].color), 'yellow', 'a resumed highlight note keeps its highlight');

      // An edit resumes as an edit, and explicit Cancel still discards it.
      if (width < 500) {
        // a tap on the note's dot shows it in a sheet; "Show in margin" opens the margin on it
        await page.locator('.tg-mdot-mine').tap();
        await page.locator('.tg-mdot-pop.tg-sheet').getByText('Draft that belongs only to the first paper').waitFor();
        await page.getByRole('button', { name: 'Show in margin', exact: true }).tap();
      }
      await page.getByRole('button', { name: 'Edit note', exact: true }).click();
      await input.fill('Unsaved revision');
      await other();
      await input.waitFor({ state: 'detached' });
      await original();
      await input.waitFor();
      assert.equal(await input.inputValue(), 'Unsaved revision');
      await page.locator('.tg-mnote-cancel').click();
      assert.equal(await page.evaluate(() => window.TeXglassViewer.notes()[0].note), 'Draft that belongs only to the first paper');
      await other();
      await page.locator('#preview .proof').filter({ hasText: 'Different proof.' }).waitFor();
      await original();
      await page.locator('#preview .proof').filter({ hasText: PASSAGE }).waitFor();
      assert.equal(await input.count(), 0);
      assert.deepEqual(errors, []);
    } finally { await browser.close(); }
  });
}

test('a note import that finishes after a paper switch cannot attach a note to the new paper', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const { page, errors } = await open(browser, { viewport: { width: 1200, height: 800 } });
    await page.evaluate(() => {
      const text = File.prototype.text;
      File.prototype.text = function () {
        if (this.name !== 'delayed.texglass.json') return text.call(this);
        return new Promise((resolve) => { window.finishFixtureImport = () => text.call(this).then(resolve); });
      };
    });
    await page.setInputFiles('#notes-file', {
      name: 'delayed.texglass.json', mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify([{ id: 'import-a', note: 'First paper only', anchor: { quote: PASSAGE } }])),
    });
    await page.waitForFunction(() => typeof window.finishFixtureImport === 'function');
    await page.setInputFiles('#file-input', {
      name: 'other-paper.tex', mimeType: 'text/x-tex',
      buffer: Buffer.from(TEX.replace('Anchored note test', 'Another paper')),
    });
    await page.locator('#preview').getByText('Another paper', { exact: true }).waitFor();
    await page.evaluate(() => window.finishFixtureImport());
    await page.waitForFunction(() => /import finished|Imported/.test(document.querySelector('#status').textContent));
    assert.deepEqual(await page.evaluate(() => window.TeXglassViewer.notes()), []);
    assert.match(await page.locator('#status').textContent(), /paper changed/);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
