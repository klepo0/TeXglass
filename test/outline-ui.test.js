'use strict';
// Open, edit and download a real slide outline in the web viewer at phone width.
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

test('a Pin set becomes a phone-editable outline, with live references and private speaker notes', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, acceptDownloads: true });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await serve(page);
    const open = async () => {
      await page.goto('http://texglass.test/index.html');
      await page.waitForSelector('#preview h1, #preview h2, #preview .section');
      await page.setInputFiles('#file-input', { name: 'outline-paper.tex', mimeType: 'text/x-tex', buffer: Buffer.from(DOC) });
      await page.waitForFunction(() => document.querySelectorAll('#preview .theorem[data-label]').length === 3);
    };
    await open();
    await page.evaluate(() => {
      const g = window.TeXglassViewer.insight();
      g.addPins([['label:first', 'self']]);
      g.setPinNote('label:first', 'Explain the key bound');
      g.saveView('Exam revision');
      window.TeXglassViewer.margin().setAnnotations([{ id: 'own', note: 'Check the $x^2$ estimate.', anchor: { quote: 'First.', prefix: '', suffix: '' } }]);
    });
    await openPins(page);
    await page.locator('.side-pins [data-pins-page="sets"]').first().tap();
    await page.locator('.side-pins [data-pins-open="Exam revision"]').tap();
    const setLaunch = page.locator('.side-pins [data-pins-act="outline-set"]');
    await setLaunch.tap();

    const dialog = page.locator('.tg-outline[open]');
    assert.equal(await dialog.locator('.tg-outline-slides li').count(), 1);
    assert.match(await dialog.locator('.tg-outline-sources').textContent(), /First\./);
    assert.match(await dialog.locator('.tg-outline-sources').textContent(), /Explain the key bound/);
    assert.equal(await dialog.locator('[data-outline-export-speaker]').isChecked(), false);
    await dialog.getByLabel('Slide title', { exact: true }).fill('Bound');
    await dialog.getByLabel('On-slide text', { exact: true }).fill('First compare $x^2$ with $y$.');
    assert.equal(await dialog.locator('.tg-outline-preview .katex').count(), 2);
    await dialog.locator('select[data-outline-source]').selectOption('note:own');
    await dialog.getByRole('button', { name: 'Add to speaker notes' }).tap();
    await dialog.locator('[data-outline-field="speaker"]').fill('Private rehearsal cue.');
    await dialog.getByRole('button', { name: '+ Blank slide' }).tap();
    assert.equal(await dialog.locator('.tg-outline-sources li').count(), 0);
    await dialog.getByLabel('Slide title', { exact: true }).fill('My opening');
    await dialog.getByLabel('On-slide text', { exact: true }).fill('A slide I wrote from scratch.');
    await dialog.getByRole('button', { name: 'Move slide up' }).tap();
    assert.match(await dialog.locator('.tg-outline-slides li').first().textContent(), /My opening/);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);

    const download = async () => {
      const [file] = await Promise.all([page.waitForEvent('download'), dialog.getByRole('button', { name: 'Download Markdown' }).tap()]);
      return fs.readFileSync(await file.path(), 'utf8');
    };
    const plain = await download();
    assert.match(plain, /## My opening[\s\S]+## Bound[\s\S]+First compare \$x\^2\$ with \$y\$\./);
    assert.match(plain, /Source: Sets · first/);
    assert.doesNotMatch(plain, /rehearsal|Explain the key bound|Check the/);
    await dialog.locator('[data-outline-export-speaker]').check();
    const full = await download();
    assert.match(full, /### Speaker notes[\s\S]+Private rehearsal cue[\s\S]+Explain the key bound[\s\S]+Check the/);
    const stored = await page.evaluate(() => Object.entries(localStorage).find(([k]) => k.startsWith('texglass:slide-outlines:'))[1]);
    assert.match(stored, /pin:label:first|note:own/);
    assert.doesNotMatch(stored, /Explain the key bound|Check the/);
    assert.deepEqual(await page.evaluate(() => window.TeXglassViewer.insight().pinnedList().map((x) => x.key)), ['label:first']);

    const before = await setLaunch.elementHandle();
    await page.evaluate(() => window.TeXglassViewer.insight().refreshPins());
    assert.equal(await before.evaluate((el) => el.isConnected), false, 'the set launcher was redrawn');
    await dialog.getByRole('button', { name: 'Close', exact: true }).tap();
    await page.waitForFunction(() => document.activeElement.matches('[data-pins-act="outline-set"]'));
    await open();
    await page.tap('#more');
    await page.tap('#outline-open');
    assert.match(await dialog.locator('.tg-outline-slides li').first().textContent(), /My opening/);
    assert.equal(await dialog.getByLabel('On-slide text', { exact: true }).inputValue(), 'A slide I wrote from scratch.');
    assert.equal(await dialog.locator('[data-outline-export-speaker]').isChecked(), false);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.activeElement.id === 'outline-open');
    assert.equal(await page.locator('#more').getAttribute('aria-expanded'), 'true');
    await page.evaluate(() => window.TeXglassViewer.insight().setPinNote('label:first', 'Updated after creating the outline.'));
    await page.keyboard.press('Enter');
    await dialog.locator('.tg-outline-slides button').nth(1).tap();
    assert.match(await dialog.locator('.tg-outline-sources').textContent(), /Updated after creating the outline/);
    await dialog.getByRole('button', { name: 'Go to source' }).first().tap();
    assert.equal(await dialog.isVisible(), false);
    assert.equal(await page.locator('#preview .theorem[data-label="first"]').evaluate((el) => el.classList.contains('flash')), true);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
