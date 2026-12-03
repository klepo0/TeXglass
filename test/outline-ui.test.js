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

    const present = dialog.getByRole('button', { name: 'Present', exact: true });
    const audience = page.locator('.tg-presentation[open]');
    const stage = audience.getByRole('region', { name: 'Current slide' });
    const position = audience.getByRole('status');
    const prev = audience.getByRole('button', { name: 'Previous' });
    const next = audience.getByRole('button', { name: 'Next' });
    await present.tap();
    assert.equal(await position.textContent(), '1 / 2');
    assert.ok(await prev.isDisabled());
    assert.match(await stage.textContent(), /My opening.*A slide I wrote from scratch/s);
    assert.equal(await audience.locator('textarea, select').count(), 0, 'editor controls and notes are absent from the audience DOM');
    assert.equal(await audience.evaluate((el) => el.getBoundingClientRect().width), 390);
    await page.keyboard.press('ArrowLeft');
    assert.equal(await position.textContent(), '1 / 2', 'do not wrap');
    await next.tap();
    assert.equal(await position.textContent(), '2 / 2');
    assert.ok(await next.isDisabled());
    assert.match(await stage.textContent(), /Bound.*First compare.*First\./s);
    assert.equal(await stage.locator('.katex').count(), 2);
    assert.match(await stage.textContent(), /Sets · first/);
    assert.doesNotMatch(await audience.textContent(), /rehearsal|Explain the key bound|Check the/,
      'even when the download checkbox includes notes');
    await page.keyboard.press('ArrowRight');
    assert.equal(await position.textContent(), '2 / 2');
    await page.keyboard.press('Escape');
    assert.equal(await audience.count(), 0);
    assert.equal(await dialog.getByLabel('Slide title', { exact: true }).inputValue(), 'Bound');
    assert.ok(await present.evaluate((el) => el === document.activeElement));
    await page.keyboard.press('Enter');
    assert.equal(await position.textContent(), '2 / 2', 'starts at the selected slide');
    await page.keyboard.press('ArrowLeft');
    await audience.getByRole('button', { name: 'Exit', exact: true }).tap();
    assert.equal(await dialog.getByLabel('Slide title', { exact: true }).inputValue(), 'My opening');
    assert.ok(await present.evaluate((el) => el === document.activeElement));
    assert.equal(await page.evaluate(() => Object.entries(localStorage).find(([k]) => k.startsWith('texglass:slide-outlines:'))[1]), stored);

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

test('desktop audience view keeps controls reachable on a long slide and displays only audience material', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 640 } });
    await serve(page);
    await page.goto('http://texglass.test/index.html');
    await page.setInputFiles('#file-input', { name: 'audience.tex', mimeType: 'text/x-tex', buffer: Buffer.from(DOC) });
    await page.waitForFunction(() => document.querySelectorAll('#preview .theorem[data-label]').length === 3);
    await page.evaluate(() => {
      window.TeXglassViewer.margin().setAnnotations([
        { id: 'private', note: 'Private note title', anchor: { quote: 'First.', prefix: '', suffix: '' } },
        { id: 'audience', note: 'Public explanation: $x < y$.', anchor: { quote: 'Second.', prefix: '', suffix: '' } },
      ]);
    });
    await page.click('#more');
    await page.click('#outline-open');
    const dialog = page.locator('.tg-outline[open]');
    const source = dialog.locator('[data-outline-source]');
    await source.selectOption('note:private');
    await dialog.getByRole('button', { name: 'Add to speaker notes' }).click();
    await source.selectOption('note:audience');
    await dialog.getByRole('button', { name: 'Add to slide', exact: true }).click();
    await dialog.getByLabel('On-slide text', { exact: true }).fill('<em>Literal text</em>\n' + 'Long discussion of the proof.\n'.repeat(60) + '\n$$x^2 \\le y$$');
    await dialog.getByRole('button', { name: 'Present', exact: true }).click();
    const audience = page.locator('.tg-presentation[open]');
    const stage = audience.getByRole('region', { name: 'Current slide' });
    assert.equal(await stage.getByRole('heading', { level: 3 }).textContent(), 'Slide 1');
    assert.match(await stage.textContent(), /<em>Literal text<\/em>/);
    assert.equal(await stage.locator('em').count(), 0);
    assert.doesNotMatch(await audience.textContent(), /Private note title/);
    assert.match(await stage.textContent(), /Public explanation/);
    assert.equal(await stage.locator('.katex-display').count(), 1);
    assert.equal(await stage.locator('.katex').count(), 2);
    assert.equal(await audience.getByRole('status').textContent(), '1 / 1');
    assert.ok(await audience.getByRole('button', { name: 'Previous' }).isDisabled());
    assert.ok(await audience.getByRole('button', { name: 'Next' }).isDisabled());
    assert.ok(await stage.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
      return el.scrollTop > 0;
    }));
    for (const name of ['Exit', 'Next']) {
      const box = await audience.getByRole('button', { name, exact: true }).boundingBox();
      assert.ok(box.y >= 0 && box.y + box.height <= 640 && box.height >= 44);
    }
    await page.keyboard.press('Escape');
    assert.ok(await dialog.getByRole('button', { name: 'Present', exact: true }).isVisible());
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.activeElement.id === 'outline-open');
  } finally {
    await browser.close();
  }
});

test('a pin set preserves pinned display equations and math inside a pinned passage', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await serve(page);
    await page.goto('http://texglass.test/index.html');
    await page.setInputFiles('#file-input', { name: 'pin-math.tex', mimeType: 'text/x-tex', buffer: Buffer.from(DOC) });
    await page.waitForFunction(() => document.querySelector('#preview .math-display[data-tex] .katex'));
    const pins = await page.evaluate(() => {
      const p = Array.from(document.querySelectorAll('#preview p')).find((el) => el.textContent.includes('be smooth.'));
      // Start the selection inside a formula and finish in the following prose.
      const q = p.querySelector('.katex-html').textContent.trim().slice(1) + ' be smooth.';
      const viewer = window.TeXglassViewer;
      const count = viewer.margin().pinTexts([{ q }]);
      const g = viewer.insight();
      g.pin(document.querySelector('#preview .math-display[data-tex]'));
      g.saveView('Equations and passages');
      return { count, entries: g.pinnedList().map((x) => x.kind) };
    });
    assert.equal(pins.count, 1);
    assert.ok(pins.entries.includes('equation'));

    await openPins(page);
    await page.locator('.side-pins [data-pins-page="sets"]').first().tap();
    await page.locator('.side-pins [data-pins-open="Equations and passages"]').tap();
    await page.locator('.side-pins [data-pins-act="outline-set"]').tap();
    const dialog = page.locator('.tg-outline[open]');
    const slides = dialog.locator('[data-outline-act="select-slide"]');
    const source = dialog.locator('.tg-outline-sources .tg-outline-copy');
    const audience = page.getByRole('region', { name: 'Current slide' });
    const font = (el) => el.evaluate((node) => getComputedStyle(node).fontFamily);
    const paperFont = await font(page.locator('#preview'));
    assert.equal(await slides.count(), 2);
    for (let i = 0; i < 2; i++) {
      await slides.nth(i).tap();
      assert.equal(await source.locator('.katex').count(), 1);
      assert.equal(await font(source), paperFont);
      const display = await source.locator('.katex-display').count();
      const written = '\\begin{align*}a&=b\\\\c&=d\\end{align*}';
      await dialog.getByLabel('On-slide text', { exact: true }).fill(written);
      assert.equal(await dialog.locator('[aria-label="On-slide text preview"] .katex-display').count(), 1);
      await dialog.getByRole('button', { name: 'Present', exact: true }).tap();
      assert.equal(await audience.locator('.katex').count(), 2);
      assert.equal(await font(audience.getByRole('heading', { level: 3 })), paperFont);
      assert.equal(await font(audience.locator('.tg-presentation-copy').first()), paperFont);
      assert.notEqual(await font(dialog.getByRole('button', { name: 'Exit', exact: true })), paperFont);
      assert.equal(await audience.locator('.katex-display').count(), 1 + display);
      assert.equal(await audience.locator('.math-error, .katex-error').count(), 0);
      await page.keyboard.press('Escape');
    }
  } finally {
    await browser.close();
  }
});
