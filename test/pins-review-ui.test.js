'use strict';
// Pins (src/pins.js, src/margin.js): the bulk Add to set picker comes back with
// the search's matches; Undo on the Pinned bar takes away a highlight the pin
// made, and leaves one that was there; a passage kept in a set stays usable
// after it is unpinned from My pins. Skipped where Playwright and a browser are
// not installed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

let chromium = null;
try { ({ chromium } = require('playwright')); } catch (e) { /* not installed */ }

const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json' };

const DOC = '\\documentclass{article}\n\\title{Review}\n\\newtheorem{lemma}{Lemma}[section]\n\\begin{document}\n\\maketitle\n\\section{Start}\n' +
  'Alpha words begin here and run on for a while.\n\nBravo words follow in a second paragraph.\n\n' +
  [1, 2, 3, 4, 5, 6, 7].map((i) => `\\begin{lemma}\\label{l${i}} Claim ${i}.\\end{lemma}\n`).join('') + '\\end{document}';

async function serve(page) {
  await page.route('http://texglass.test/**', (route) => {
    const p = new URL(route.request().url()).pathname.replace(/^\//, '') || 'index.html';
    const file = path.join(ROOT, p);
    if (p === 'sw.js' || !fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
    route.fulfill({ body: fs.readFileSync(file), contentType: TYPES[path.extname(p)] || 'application/octet-stream' });
  });
}

test('pins: search keeps the bulk picker, Undo restores the highlight state, saved passages outlive unpinning', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 760 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await serve(page);
    await page.goto('http://texglass.test/index.html');
    await page.waitForSelector('#preview h1, #preview h2, #preview .section');
    await page.setInputFiles('#file-input', { name: 'review.tex', mimeType: 'text/x-tex', buffer: Buffer.from(DOC) });
    await page.waitForFunction(() => document.querySelectorAll('#preview .theorem').length === 7);
    const panel = page.locator('.side-pins');
    const toast = page.locator('.tg-pin-toast');
    const yellow = () => page.evaluate(() => (CSS.highlights.get('tg-hl-yellow') || { size: 0 }).size);
    const select = async (words) => {
      await page.keyboard.press('Escape');
      const box = await page.locator('#preview p', { hasText: words }).first().boundingBox();
      await page.mouse.move(box.x + 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + 120, box.y + box.height / 2, { steps: 5 });
      await page.mouse.up();
      await page.waitForSelector('.tg-hlbar:not([hidden])');
    };

    // Undo after pinning fresh text: no highlight is left behind
    await select('Alpha words');
    await page.click('.tg-hlbar-pin');
    await toast.waitFor();
    assert.equal(await yellow(), 1);
    await toast.getByRole('button', { name: 'Undo' }).click();
    assert.equal(await yellow(), 0, 'the highlight the pin made is gone');
    // Undo after pinning a highlight that was there: it stays, unpinned
    await select('Bravo words');
    await page.click('.tg-hlbar .tg-swatch[data-color="yellow"]');
    assert.equal(await yellow(), 1);
    const hl = await page.locator('#preview p', { hasText: 'Bravo words' }).first().boundingBox();
    await page.mouse.click(hl.x + 30, hl.y + hl.height / 2);
    await page.waitForSelector('.tg-hlbar.tg-hlbar-existing:not([hidden])');
    await page.click('.tg-hlbar-pin');
    await toast.waitFor();
    await toast.getByRole('button', { name: 'Undo' }).click();
    assert.equal(await yellow(), 1, 'a highlight that was there stays');
    assert.equal(await page.$eval('#pins .tg-pins-badge', (b) => (b.hidden ? '' : b.textContent)), '');

    // a passage in a set, unpinned from My pins: still named, reachable and readable from the set
    await select('Alpha words');
    await page.click('.tg-hlbar-pin');
    await toast.waitFor();
    const dest = toast.getByLabel('Add to set…');
    await dest.focus();
    await dest.selectOption({ label: 'New set…' });
    await toast.getByLabel('Set name').fill('Quotes');
    await toast.getByLabel('Set name').press('Enter');
    await page.click('#pins');
    await panel.locator('.tg-pins-row .tg-pins-more').first().click();
    await panel.locator('.tg-pins-rowmenu [data-pins-unpin]').click();
    await panel.locator('.tg-pins-top [data-pins-page="sets"]').click();
    await panel.locator('[data-pins-open="Quotes"]').click();
    assert.match(await panel.locator('.tg-pins-row .tg-pins-go').textContent(), /Alpha words/);
    assert.equal(await panel.locator('.tg-pins-row .tg-pins-go').isEnabled(), true);
    await panel.locator('[data-pins-act="read-set"]').click();
    await page.waitForSelector('#preview.pick-view');
    assert.equal(await page.locator('#preview p', { hasText: 'Alpha words' }).first().isVisible(), true);
    assert.equal(await page.locator('#preview p', { hasText: 'Bravo words' }).first().isVisible(), false);
    await page.keyboard.press('Escape');

    // the bulk picker: match → no match → match
    await panel.locator('.tg-pins-top [data-pins-page="mine"]').click();
    for (let i = 1; i <= 7; i++) {
      await page.hover(`#preview .theorem[data-label="l${i}"]`);
      await page.evaluate((l) => document.querySelector(`#preview .theorem[data-label="${l}"] .tg-pin-btn`).click(), `l${i}`);
    }
    await page.keyboard.press('Escape');
    const search = panel.getByRole('searchbox', { name: 'Search pins' });
    const picker = panel.locator('.tg-pins-actions select');
    await search.fill('Lemma 1.2');
    assert.equal(await picker.getAttribute('aria-label'), 'Add these to…');
    await search.fill('nothing like this');
    assert.equal(await picker.count(), 0);
    await search.fill('');
    assert.equal(await picker.count(), 1, 'back with the rows');
    await search.fill('Lemma 1.3');
    assert.equal(await picker.getAttribute('aria-label'), 'Add these to…');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
