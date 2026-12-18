'use strict';
// A calm first screen and the presets in Settings (src/features.js): a new
// browser starts from Reader (the paper, Contents, Search and the scratch pad),
// Student and Author bring out their tools, pins show up once something is
// pinned, and the tour paper shows everything. Skipped where Playwright and a
// browser are not installed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

let chromium = null;
try { ({ chromium } = require('playwright')); } catch (e) { /* not installed */ }

const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json', '.tex': 'text/plain' };
const DOC = [
  '\\documentclass{article}',
  '\\newtheorem{theorem}{Theorem}[section]',
  '\\newtheorem{lemma}[theorem]{Lemma}',
  '\\begin{document}',
  '\\section{Basics}',
  'Let $G$ be a gadget.',
  '\\begin{lemma}\\label{lem:base} Every gadget is small.\\end{lemma}',
  '\\begin{theorem}\\label{thm:main} By Lemma~\\ref{lem:base}, gadgets tile.\\end{theorem}',
  '\\begin{proof} Use Lemma~\\ref{lem:base}.\\end{proof}',
  '\\end{document}',
].join('\n') + '\n';

async function serve(context) {
  await context.route('http://texglass.test/**', (route) => {
    const p = new URL(route.request().url()).pathname.replace(/^\//, '') || 'index.html';
    const file = path.join(ROOT, p);
    if (p === 'sw.js' || !fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
    route.fulfill({ body: fs.readFileSync(file), contentType: TYPES[path.extname(p)] || 'application/octet-stream' });
  });
}

const tab = (page, k) => page.locator(`[data-side-tab="${k}"]`);

test('a new browser starts calm, and presets bring the tools out', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const context = await browser.newContext({ viewport: { width: 1300, height: 900 } });
    await serve(context);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    // a browser that has never opened TeXglass (the viewer leaves this key to tests run by a robot)
    await page.addInitScript((doc) => {
      if (!localStorage.getItem('texglass:first-view')) {
        localStorage.setItem('texglass:first-view', 'reader');
        localStorage.setItem('texglass:last', doc);
        localStorage.setItem('texglass:last-name', 'gadgets.tex');
        localStorage.setItem('texglass:toc', 'on');
      }
    }, DOC);
    await page.goto('http://texglass.test/index.html');
    await page.waitForSelector('#preview .theorem');

    // the first screen: the paper, Contents, Search and the scratch pad
    assert.equal(await page.isVisible('#toc-toggle'), true);
    assert.equal(await page.isVisible('#find'), true);
    assert.equal(await page.isVisible('#scratch'), true);
    assert.equal(await page.isVisible('#pins'), false);
    for (const k of ['deps', 'notation', 'pins']) assert.equal(await tab(page, k).isHidden(), true, k);
    assert.equal(await page.locator('.tg-ai-fab').isVisible(), false);
    assert.equal(await page.locator('#preview .uses-btn:visible').count(), 0);
    await page.click('#more');
    assert.equal(await page.isVisible('#outline-open'), false);
    assert.equal(await page.isVisible('#ai-prompt'), false);
    assert.equal(await page.isVisible('#notes-export'), true);
    await page.keyboard.press('Escape');
    // previews on hover stay
    await page.locator('#preview .theorem a.ref').first().hover();
    await page.waitForSelector('#ref-popover:not([hidden])');
    await page.mouse.move(5, 880);

    // Settings: Reader is ticked; Advanced is folded
    await page.click('#settings');
    const preset = (id) => page.locator(`.features-dialog input[name="tg-preset"][value="${id}"]`);
    assert.equal(await preset('reader').isChecked(), true);
    assert.equal(await page.isVisible('.features-dialog input[data-id="citeLookup"]'), false);
    assert.deepEqual(await page.$$eval('.features-list > fieldset > legend, .features-list > details > summary', (l) => l.map((x) => x.textContent)),
      ['Presets', 'Reading', 'Contrast', 'Notes and sync', 'Your notes', 'Sign-ins and keys', 'Advanced', 'About TeXglass']);

    // Student: the map, notation, pins, progress
    await preset('student').check();
    assert.equal(await page.isVisible('.features-dialog input[data-id="dependencyMap"]:checked'), true);
    await page.click('.features-done');
    for (const k of ['deps', 'notation', 'pins']) assert.equal(await tab(page, k).isHidden(), false, k);
    assert.equal(await page.isVisible('#pins'), true);
    assert.ok(await page.locator('#preview .rp-marks').count() > 0);

    // Author: slides and the AI prompt, no reading progress
    await page.click('#settings');
    await preset('author').check();
    await page.click('.features-done');
    assert.equal(await page.locator('#preview .rp-marks').count(), 0);
    await page.click('#more');
    assert.equal(await page.isVisible('#outline-open'), true);
    assert.equal(await page.isVisible('#ai-prompt'), true);
    await page.keyboard.press('Escape');

    // one switch changed: the reader's own mix, no preset ticked
    await page.click('#settings');
    await page.locator('.features-dialog input[data-id="progress"]').check();
    assert.equal(await page.locator('.features-dialog input[name="tg-preset"]:checked').count(), 0);
    assert.equal(await page.isVisible('.presets-custom'), true);

    // back to Reader, then pin something from a preview: the pins show up
    await preset('reader').check();
    await page.click('.features-done');
    assert.equal(await page.isVisible('#pins'), false);
    await page.locator('#preview .proof a.ref').first().hover();
    await page.waitForSelector('#ref-popover:not([hidden]) .tg-ref-pin');
    await page.click('#ref-popover .tg-ref-pin');
    await page.waitForSelector('#pins:not([hidden])');
    assert.equal(await tab(page, 'pins').isHidden(), false);
    assert.equal(await tab(page, 'deps').isHidden(), true);

    // kept after a reload
    await page.reload();
    await page.waitForSelector('#preview .theorem');
    assert.equal(await tab(page, 'deps').isHidden(), true);
    assert.equal(await page.isVisible('#pins'), true);

    // a new browser on the tour paper: everything the reader has not switched off shows
    const fresh = await browser.newContext({ viewport: { width: 1300, height: 900 } });
    await serve(fresh);
    const tour = await fresh.newPage();
    tour.on('pageerror', (e) => errors.push(e.message));
    await tour.addInitScript(() => {
      if (!localStorage.getItem('texglass:first-view')) localStorage.setItem('texglass:first-view', 'reader');
    });
    await tour.goto('http://texglass.test/index.html?tour');
    await tour.waitForFunction(() => document.getElementById('file-name').textContent === 'tour.tex');
    await tour.waitForSelector('#preview .theorem');
    assert.equal(await tab(tour, 'deps').isHidden(), false);
    assert.equal(await tab(tour, 'notation').isHidden(), false);
    assert.equal(await tour.isVisible('#pins'), true);
    // and calm again on another paper
    await tour.setInputFiles('#file-input', { name: 'gadgets.tex', mimeType: 'text/x-tex', buffer: Buffer.from(DOC) });
    await tour.waitForFunction(() => document.getElementById('file-name').textContent === 'gadgets.tex');
    assert.equal(await tab(tour, 'deps').isHidden(), true);
    assert.equal(await tour.isVisible('#pins'), false);
    // a file of the reader's own that happens to be named tour.tex is not the tour
    await tour.setInputFiles('#file-input', { name: 'tour.tex', mimeType: 'text/x-tex', buffer: Buffer.from(DOC) });
    await tour.waitForFunction(() => document.getElementById('file-name').textContent === 'tour.tex');
    await tour.waitForSelector('#preview .theorem');
    assert.equal(await tab(tour, 'deps').isHidden(), true);
    assert.equal(await tour.locator('.tg-ai-fab').isVisible(), false);

    // a preset chosen on the tour paper is kept whole for the next paper
    for (const [name, slides] of [['student', false], ['author', true], ['everything', true]]) {
      await tour.goto('http://texglass.test/index.html?tour');
      await tour.waitForFunction(() => document.getElementById('file-name').textContent === 'tour.tex');
      await tour.waitForSelector('#preview .theorem');
      await tour.click('#settings');
      // Settings shows the reader's own choice (not the tour's temporary everything), and says so
      if (name === 'student') {
        assert.equal(await tour.locator('.features-dialog input[name="tg-preset"][value="reader"]').isChecked(), true);
        assert.equal(await tour.isVisible('.features-notice'), true);
      }
      await tour.locator(`.features-dialog input[name="tg-preset"][value="${name}"]`).check();
      await tour.click('.features-done');
      await tour.setInputFiles('#file-input', { name: 'gadgets.tex', mimeType: 'text/x-tex', buffer: Buffer.from(DOC) });
      await tour.waitForFunction(() => document.getElementById('file-name').textContent === 'gadgets.tex');
      await tour.waitForSelector('#preview .theorem');
      assert.equal(await tab(tour, 'deps').isHidden(), false, name);
      assert.equal(await tour.locator('.tg-ai-fab').isVisible(), true, name);
      await tour.click('#more');
      assert.equal(await tour.isVisible('#outline-open'), slides, name);
      await tour.keyboard.press('Escape');
      await tour.click('#settings');
      assert.equal(await tour.locator(`.features-dialog input[name="tg-preset"][value="${name}"]`).isChecked(), true, name);
      await tour.click('.features-done');
    }

    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
