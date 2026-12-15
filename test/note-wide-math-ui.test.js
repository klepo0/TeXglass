'use strict';
// A wide display formula inside a margin note scrolls sideways; pressing on it must not
// also pick the note up and drag it to another line.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
let chromium;
try { ({ chromium } = require('playwright')); } catch (e) { /* optional */ }

const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json' };
const TEX = '\\documentclass{article}\n\\begin{document}\n\\section{Start}\nFirst anchored line.\n\nSecond line of text.\n\n\\end{document}';
const WIDE = Array.from({ length: 30 }, (_, i) => 'a_{' + i + '}').join(' + ');
const RECORDS = [{ id: 'wide', note: 'See $$' + WIDE + '$$ above.', anchor: { quote: 'First anchored line.' } }];

test('margin note: a wide formula scrolls without dragging the note', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ serviceWorkers: 'block', viewport: { width: 1400, height: 900 } });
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
    await page.setInputFiles('#file-input', { name: 'wide-note.tex', mimeType: 'text/x-tex', buffer: Buffer.from(TEX) });
    await page.locator('#preview h2').first().waitFor();
    await page.evaluate((notes) => window.TeXglassViewer.margin().setAnnotations(notes), RECORDS);
    const card = page.locator('.tg-mcard-user[data-id="wide"]');
    if (!(await card.isVisible())) await page.getByRole('button', { name: /^Show the margin \(/ }).click();
    const box = card.locator('.katex-display');
    await box.waitFor();
    assert.ok(await box.evaluate((el) => el.scrollWidth > el.clientWidth + 1), 'the formula overflows its note');

    // Press on the formula and move: the formula is the target, the note stays put.
    const at = await box.evaluate((el) => {
      const r = el.getBoundingClientRect();
      for (let f = 0.9; f > 0.1; f -= 0.1) {
        const x = r.left + r.width * f, y = r.top + r.height / 2;
        if (el.contains(document.elementFromPoint(x, y))) return { x, y };
      }
      return null;
    });
    assert.ok(at, 'a point on the formula can be pressed');
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await page.mouse.move(at.x - 40, at.y + 30, { steps: 4 });
    assert.equal(await page.locator('.tg-mcard-ghost').count(), 0, 'no drag ghost over a wide formula');
    assert.equal(await card.evaluate((el) => el.classList.contains('tg-mcard-dragging')), false);
    await page.mouse.up();

    // The rest of the note still drags.
    const t0 = await card.evaluate((el) => {
      const r = el.getBoundingClientRect();
      for (let x = r.right - 8; x > r.left; x -= 8) {
        const hit = document.elementFromPoint(x, r.top + 8);
        if (el.contains(hit) && !hit.closest('.katex-display, button')) return { x, y: r.top + 8 };
      }
      return null;
    });
    assert.ok(t0, 'a point on the note text can be pressed');
    await page.mouse.move(t0.x, t0.y);
    await page.mouse.down();
    await page.mouse.move(t0.x - 40, t0.y + 60, { steps: 4 });
    assert.equal(await page.locator('.tg-mcard-ghost').count(), 1, 'the note text still drags the note');
    await page.mouse.up();
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
