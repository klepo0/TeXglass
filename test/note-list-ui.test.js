'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
let chromium;
try { ({ chromium } = require('playwright')); } catch (e) { /* optional */ }

const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json' };
const lines = Array.from({ length: 38 }, (_, i) => 'Intervening paragraph ' + i + ' to push the result down.\n\n').join('');
const TEX = '\\documentclass{article}\n\\newtheorem{theorem}{Theorem}\n\\begin{document}\n' +
  '\\section{Warmup}\nFirst recorded line.\\marginpar{Author reminder.}\\todo{Author todo.}\n\n' +
  'Colored passage only.\n\nInk anchor.\n\nThe old prefix kept its ending.\n\n' + lines +
  '\\section{Reliability}\n\\begin{theorem}[Stable bound] Second recorded line.\\end{theorem}\n\n' + lines + '\\end{document}';
const RECORDS = [
  { id: 'two', note: 'Check the error in the final estimate.', anchor: { quote: 'Second recorded line.' } },
  { id: 'one', note: 'Context for the opening argument.', anchor: { quote: 'First recorded line.' } },
  { id: 'lost', note: 'This question outlived the old draft.', anchor: { quote: 'Deleted proposition.', prefix: 'The old prefix', suffix: ' kept its ending.' } },
  { id: 'ink', ink: { w: 30, h: 20, d: 'M0 0l20 12' }, anchor: { quote: 'Ink anchor.' } },
  { id: 'highlight', color: 'green', pin: true, anchor: { quote: 'Colored passage only.' } },
];

async function withReader(t, opts, fn) {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ serviceWorkers: 'block', ...opts });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('http://texglass.test/**', (route) => {
      const name = new URL(route.request().url()).pathname.slice(1) || 'index.html';
      const file = path.join(ROOT, name);
      if (!fs.existsSync(file) || name === 'sw.js') return route.fulfill({ status: 404, body: '' });
      return route.fulfill({ body: fs.readFileSync(file), contentType: TYPES[path.extname(file)] || 'application/octet-stream' });
    });
    await page.route(/^https?:\/\/(?!texglass\.test)/, (route) => route.fulfill({ status: 503, body: '' }));
    await page.goto('http://texglass.test/index.html');
    await page.waitForSelector('#preview h1, #preview h2');
    await page.setInputFiles('#file-input', { name: 'reading-notes.tex', mimeType: 'text/x-tex', buffer: Buffer.from(TEX) });
    await page.locator('#preview .theorem').filter({ hasText: 'Second recorded line.' }).waitFor({ state: 'attached' });
    await page.evaluate((notes) => window.TeXglassViewer.margin().setAnnotations(notes), RECORDS);
    if (!(await page.getByRole('button', { name: 'All my notes', exact: true }).isVisible())) {
      await page.getByRole('button', { name: /^Show the margin \(/ }).click();
    }
    await page.getByRole('button', { name: 'All my notes', exact: true }).click();
    const notebook = page.getByRole('region', { name: 'All my notes' });
    await notebook.waitFor();
    await fn(page, notebook);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
}

test('phone: browse reading notes in paper order, search, and go back to the passage', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  await withReader(t, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }, async (page, notebook) => {
    const rows = notebook.getByRole('listitem');
    assert.equal(await rows.count(), 4);
    assert.match(await rows.nth(0).textContent(), /Warmup.*opening argument/s);
    assert.equal(await rows.nth(1).getByRole('img', { name: 'Handwritten note' }).count(), 1);
    assert.match(await rows.nth(2).textContent(), /Theorem 1.*Reliability.*final estimate/s);
    assert.match(await rows.nth(3).textContent(), /Passage not found.*outlived the old draft/s);
    assert.equal(await rows.nth(3).getByRole('button').count(), 0, 'fallback to surrounding words does not enable a jump');
    assert.doesNotMatch(await notebook.textContent(), /Author reminder|Author todo|Colored passage only/);
    const search = notebook.getByRole('searchbox', { name: 'Search my notes' });
    for (const q of ['estimate', 'THEOREM 1', 'reliability', 'Second recorded']) {
      await search.fill(q);
      assert.equal(await rows.count(), 1, q);
      assert.match(await rows.first().textContent(), /final estimate/, q);
    }
    await search.fill('no such note');
    assert.match(await notebook.getByRole('status').textContent(), /No notes match/);
    await search.fill('reliability');
    await rows.first().getByRole('button', { name: /Go to passage/ }).tap();
    await notebook.waitFor({ state: 'hidden' });
    await page.waitForFunction(() => {
      const pane = document.getElementById('preview-pane').getBoundingClientRect();
      const result = document.querySelector('#preview .theorem').getBoundingClientRect();
      return result.bottom > pane.top && result.top < pane.bottom;
    });
    assert.equal(await page.evaluate(() => document.querySelector('.tg-margin').classList.contains('tg-margin-folded')), true);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
    assert.deepEqual(await page.evaluate(() => window.TeXglassViewer.margin().notes().map((a) => [a.id, !!a.pin])), RECORDS.map((a) => [a.id, !!a.pin]));
  });
});

test('desktop: the list stays open beside the passage it jumps to, and keyboard can return to This passage', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  await withReader(t, { viewport: { width: 1280, height: 800 } }, async (page, notebook) => {
    const search = notebook.getByRole('searchbox', { name: 'Search my notes' });
    await search.fill('estimate');
    assert.equal(await notebook.getByRole('listitem').count(), 1);
    await search.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.noteJump), 'two');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => {
      const pane = document.getElementById('preview-pane').getBoundingClientRect();
      const result = document.querySelector('#preview .theorem').getBoundingClientRect();
      return result.bottom > pane.top && result.top < pane.bottom;
    });
    assert.equal(await notebook.isVisible(), true, 'the list stays open on a wide screen');
    assert.equal(await search.inputValue(), 'estimate', 'and keeps the search');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.noteJump), 'two', 'focus stays on the row');
    // Searching shows and hides the rows drawn once, and a redraw of the margin keeps them.
    const before = await page.evaluate(() => { window.__row = document.querySelector('[data-note-jump="one"]').closest('li'); return window.__row.hidden; });
    assert.equal(before, true);
    await search.fill('');
    await page.evaluate(() => window.TeXglassViewer.margin().refresh());
    assert.equal(await page.evaluate(() => document.querySelector('[data-note-jump="one"]').closest('li') === window.__row && !window.__row.hidden), true);
    assert.equal(await notebook.getByRole('listitem').count(), 4);
    await search.fill('opening');
    await page.getByRole('button', { name: 'This passage', exact: true }).focus();
    await page.keyboard.press('Enter');
    await notebook.waitFor({ state: 'hidden' });
    assert.equal(await page.getByRole('button', { name: 'This passage', exact: true }).getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('.tg-mcard-par').filter({ hasText: 'Author reminder' }).isVisible(), true);
    assert.equal(await page.locator('.tg-mcard-todo').filter({ hasText: 'Author todo' }).isVisible(), true);
    await page.getByRole('button', { name: 'All my notes', exact: true }).click();
    await search.fill('opening');
    const other = '\\documentclass{article}\\begin{document}\\section{Other paper} An author note.\\marginpar{Other reminder.}\\end{document}';
    await page.setInputFiles('#file-input', { name: 'different-paper.tex', mimeType: 'text/x-tex', buffer: Buffer.from(other) });
    await page.locator('#preview h2', { hasText: 'Other paper' }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'This passage', exact: true }).getAttribute('aria-pressed'), 'true');
    await page.getByRole('button', { name: 'All my notes', exact: true }).click();
    assert.equal(await search.inputValue(), '');
    assert.match(await notebook.getByRole('status').textContent(), /No reading notes yet/);
  });
});
