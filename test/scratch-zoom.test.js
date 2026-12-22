'use strict';
// Safari on iPad zoomed the whole page when the reader tapped the scratch pad's
// buttons quickly or pinched on it, and when a field of the handwriting-font maker
// got focus (text under 16px). The pad and the maker keep the page at its scale.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

let chromium = null, devices = {};
try { ({ chromium, devices } = require('playwright')); } catch (e) { /* not installed */ }

const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };
const DOC = '\\documentclass{article}\n\\begin{document}\n\\section{Start}\nA short made-up paper with $x^2 + y^2 = 1$.\n\\end{document}';

test('iPad: the scratch pad and the font maker do not zoom the page', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const ipad = devices['iPad Pro 11 landscape'] || { viewport: { width: 1194, height: 834 }, hasTouch: true, isMobile: true };
    const context = await browser.newContext(ipad);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('http://texglass.test/**', (route) => {
      const p = new URL(route.request().url()).pathname.replace(/^\//, '') || 'index.html';
      const file = path.join(ROOT, p);
      if (p === 'sw.js' || !fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
      route.fulfill({ body: fs.readFileSync(file), contentType: TYPES[path.extname(p)] || 'application/octet-stream' });
    });
    await page.goto('http://texglass.test/index.html');
    await page.waitForSelector('#preview h1, #preview h2, #preview .section');
    await page.setInputFiles('#file-input', { name: 'zoom-paper.tex', mimeType: 'text/x-tex', buffer: Buffer.from(DOC) });
    await page.waitForSelector('#preview .section, #preview h2');

    await page.tap('#scratch');
    const panel = page.getByRole('region', { name: 'Scratch pad' });
    await panel.waitFor();
    const action = (sel) => page.$eval(sel, (el) => getComputedStyle(el).touchAction);
    // touch-action is not inherited, but holds for every touch that starts inside.
    // (Chromium does not double-tap or pinch zoom a width=device-width page, so check the rule.)
    for (const sel of ['.tg-sp']) {
      const ta = await action(sel);
      assert.ok(ta === 'none' || !/auto|pinch-zoom|manipulation/.test(ta), `${sel}: touch-action ${ta} lets Safari zoom the page`);
    }

    // pan-x pan-y stops the pinch, but WebKit drops its double-tap zoom only for none or
    // manipulation, so every control the reader taps carries one of those.
    const loose = async (root) => root.locator('button, summary').evaluateAll((els) => els
      .filter((el) => el.getClientRects().length && !/^(none|manipulation)$/.test(getComputedStyle(el).touchAction))
      .map((el) => (el.className || el.tagName) + ': ' + getComputedStyle(el).touchAction));
    assert.deepEqual(await loose(panel), [], 'pad controls Safari can double-tap zoom on');
    // Both taps of a quick double tap still count: the thickness menu opens and closes again.
    const thick = panel.locator('.tg-sp-thick');
    await thick.locator('summary').tap();
    await thick.locator('summary').tap();
    assert.equal(await thick.evaluate((d) => d.open), false, 'second tap of a double tap was lost');
    assert.equal(await page.evaluate(() => visualViewport.scale), 1);

    await panel.locator('.tg-sp-more summary').tap();
    assert.deepEqual(await loose(panel), [], 'menu controls Safari can double-tap zoom on');
    await panel.locator('.tg-sp-more summary').tap();
    await page.tap('#more');
    await page.getByRole('menuitem', { name: 'Make my handwriting font…' }).tap();
    const maker = page.locator('.tg-hf');
    await maker.waitFor();
    assert.ok(!/auto|pinch-zoom|manipulation/.test(await action('.tg-hf')), 'font maker lets Safari zoom');
    const small = await maker.locator('select, input[type="text"]').evaluateAll((els) =>
      els.filter((el) => parseFloat(getComputedStyle(el).fontSize) < 16).map((el) => el.dataset.hf || el.tagName));
    assert.deepEqual(small, [], 'fields under 16px make iOS zoom in when they get focus');
    assert.deepEqual(await loose(maker), [], 'font-maker controls Safari can double-tap zoom on');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
