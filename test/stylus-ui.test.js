'use strict';
// A pen (Apple Pencil, a stylus: pointerType 'pen') across the viewer: margin
// ink notes, references, the scratch pad's eraser button, the slide builder's
// handle and the dependency map. The pen is driven through the DevTools
// protocol (Input.dispatchMouseEvent with pointerType 'pen'). Skipped where
// Playwright and a browser are not installed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

let playwright = null;
try { playwright = require('playwright'); } catch (e) { /* not installed */ }

const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };
let body = '';
for (let i = 1; i <= 24; i++) {
  body += `\\section{Part ${i}}\nWords about part ${i} with $x_${i}^2 + y = z$, long enough to wrap over several lines of the page. ` +
    'More filler words here. '.repeat(16) + `\n\\begin{lemma}\\label{l${i}} Claim ${i} holds for $n>${i}$.\\end{lemma}\n` +
    (i > 1 ? `\\begin{proof} By Lemma~\\ref{l${i - 1}}.\\end{proof}\n` : '') + '\n';
}
const DOC = '\\documentclass{article}\n\\newtheorem{lemma}{Lemma}\n\\begin{document}\n' + body + '\\end{document}';
const IPAD = playwright && (playwright.devices['iPad Pro 11 landscape'] || { viewport: { width: 1194, height: 834 }, hasTouch: true, isMobile: true });

async function open(t, device) {
  let browser;
  try { browser = await playwright.chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return null; }
  const ctx = await browser.newContext({ ...device, serviceWorkers: 'block' });
  await ctx.addInitScript((d) => {
    localStorage.setItem('texglass:coach', 'seen');
    if (!localStorage.getItem('texglass:last')) {
      localStorage.setItem('texglass:last', d);
      localStorage.setItem('texglass:last-name', 'pen.tex');
    }
  }, DOC);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('http://texglass.test/**', (route) => {
    const p = new URL(route.request().url()).pathname.replace(/^\//, '') || 'index.html';
    const file = path.join(ROOT, p);
    if (p === 'sw.js' || !fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
    route.fulfill({ body: fs.readFileSync(file), contentType: TYPES[path.extname(p)] || 'application/octet-stream' });
  });
  await page.route(/^https?:\/\/(?!texglass\.test)/, (route) => route.fulfill({ status: 503, body: '' }));
  await page.goto('http://texglass.test/index.html');
  await page.waitForSelector('#preview .theorem');
  await page.waitForTimeout(300);
  const cdp = await ctx.newCDPSession(page);
  const pen = (type, x, y) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, pointerType: 'pen' });
  const tap = async (x, y, hold = 0) => { await pen('mousePressed', x, y); if (hold) await page.waitForTimeout(hold); await pen('mouseReleased', x, y); };
  return { browser, page, errors, pen, tap };
}

const notes = (page) => page.evaluate(() => {
  const k = Object.keys(localStorage).find((n) => n.startsWith('texglass:notes:'));
  return k ? JSON.parse(localStorage.getItem(k)).notes : [];
});

test('iPad: the first pen tap on a reference opens its preview; a pen note survives scrolling on straight away', { skip: !playwright && 'Playwright is not installed' }, async (t) => {
  const o = await open(t, IPAD);
  if (!o) return;
  const { browser, page, errors, pen, tap } = o;
  try {
    // the first touch of the pen opens the margin, but only once the pen lifts:
    // the text does not move under a tap on a reference
    const ref = page.locator('#preview a.ref').nth(2);
    await ref.scrollIntoViewIfNeeded();
    await page.waitForTimeout(200);
    const a = await ref.boundingBox();
    await tap(a.x + 3, a.y + a.height / 2);
    await page.waitForFunction(() => { const s = document.querySelector('.tg-sheet'); return s && !s.hidden; }, null, { timeout: 3000 });
    await page.waitForFunction(() => document.querySelector('.tg-margin').getBoundingClientRect().width > 100, null, { timeout: 3000 });
    await page.keyboard.press('Escape');

    // write in the margin, then scroll the page away before the pause is over
    const pane = page.locator('#preview-pane');
    await pane.evaluate((e) => { e.scrollTop = 0; });
    await page.waitForTimeout(200);
    const x = await page.evaluate(() => document.querySelector('.tg-margin').getBoundingClientRect().left + 20);
    const y = 300;
    await pen('mousePressed', x, y);
    for (let k = 1; k <= 12; k++) await pen('mouseMoved', x + k * 5, y + (k % 4) * 4);
    await pen('mouseReleased', x + 60, y);
    await pane.evaluate((e) => { e.scrollTop += 3000; });
    await page.waitForFunction(() => {
      const k = Object.keys(localStorage).find((n) => n.startsWith('texglass:notes:'));
      return k && JSON.parse(localStorage.getItem(k)).notes.length === 1;
    }, null, { timeout: 4000 });
    const [note] = await notes(page);
    assert.ok(note.ink && /^M/.test(note.ink.d), 'the handwriting is kept');
    // beside the line it was written next to, near the top of the paper
    await pane.evaluate((e) => { e.scrollTop = 0; });
    await page.waitForTimeout(400);
    const card = await page.locator('.tg-mcard-user').first().boundingBox();
    assert.ok(card && Math.abs(card.y - y) < 150, `note placed where it was written (${card && card.y})`);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('iPad: another contact lifting while the first pen touch is down does not open the margin under the pen', { skip: !playwright && 'Playwright is not installed' }, async (t) => {
  const o = await open(t, IPAD);
  if (!o) return;
  const { browser, page, errors, pen } = o;
  try {
    const ref = page.locator('#preview a.ref').nth(2);
    await ref.scrollIntoViewIfNeeded();
    await page.waitForTimeout(200);
    const a = await ref.boundingBox();
    const marginW = () => page.evaluate(() => document.querySelector('.tg-margin').getBoundingClientRect().width);
    await pen('mousePressed', a.x + 3, a.y + a.height / 2);
    // a finger (or a palm) lifts, and clicks, elsewhere while the pen is still down
    await page.evaluate(() => {
      const opts = { bubbles: true, cancelable: true, pointerId: 99, pointerType: 'touch', isPrimary: false, clientX: 20, clientY: 700 };
      document.body.dispatchEvent(new PointerEvent('pointerup', opts));
      document.body.dispatchEvent(new PointerEvent('click', opts));
    });
    await page.waitForTimeout(600);
    assert.equal(await marginW(), 0, 'the margin waits for the pen');
    await pen('mouseReleased', a.x + 3, a.y + a.height / 2);
    await page.waitForFunction(() => { const s = document.querySelector('.tg-sheet'); return s && !s.hidden; }, null, { timeout: 3000 });
    await page.waitForFunction(() => document.querySelector('.tg-margin').getBoundingClientRect().width > 100, null, { timeout: 3000 });
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('iPad: a slow pen tap on the scratch pad eraser picks it; a pen tap on a block shows the slide handle', { skip: !playwright && 'Playwright is not installed' }, async (t) => {
  const o = await open(t, IPAD);
  if (!o) return;
  const { browser, page, errors, tap } = o;
  try {
    await page.tap('#scratch');
    const eraser = page.locator('.tg-sp-eraser');
    await eraser.waitFor();
    const e = await eraser.boundingBox();
    // held a little long: still a tap (holding to rub out is for a finger of the other hand)
    await tap(e.x + e.width / 2, e.y + e.height / 2, 450);
    await page.waitForTimeout(100);
    assert.equal(await eraser.getAttribute('aria-checked'), 'true');
    await tap(e.x + e.width / 2, e.y + e.height / 2);
    await page.waitForTimeout(100);
    assert.equal(await eraser.getAttribute('aria-checked'), 'false', 'tapped again: back to the pen');
    await page.getByRole('button', { name: 'Close the scratch pad' }).tap();

    await page.evaluate(() => document.getElementById('outline-open').click());
    await page.waitForSelector('.tg-sb:not([hidden])');
    const block = await page.locator('#preview .theorem').first().boundingBox();
    await tap(block.x + 40, block.y + 8);
    await page.waitForFunction(() => !document.querySelector('.tg-sb-grab').hidden, null, { timeout: 2000 });
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('map: a pen holds still before it moves a result, so a quick stroke does not', { skip: !playwright && 'Playwright is not installed' }, async (t) => {
  const o = await open(t, { viewport: { width: 1200, height: 800 } });
  if (!o) return;
  const { browser, page, errors, pen } = o;
  try {
    const doc = '\\documentclass{article}\n\\newtheorem{lemma}{Lemma}\n\\begin{document}\n\\section{Start}\n' +
      '\\begin{lemma}\\label{a} First.\\end{lemma}\n\\begin{lemma}\\label{b} Second, by Lemma~\\ref{a}.\\end{lemma}\n\\end{document}';
    await page.setInputFiles('#file-input', { name: 'map-pen.tex', mimeType: 'text/x-tex', buffer: Buffer.from(doc) });
    await page.waitForFunction(() => document.querySelectorAll('#preview .theorem').length === 2);
    await page.keyboard.press('m');
    await page.waitForSelector('.insight-dialog[open] .dep-map');
    const rect = page.locator('.insight-dialog .dep-node', { hasText: 'Lemma 1' }).first().locator('rect');
    const drag = async (hold) => {
      const b = await rect.boundingBox();
      await pen('mousePressed', b.x + 10, b.y + 10);
      if (hold) await page.waitForTimeout(450);
      for (let k = 1; k <= 8; k++) await pen('mouseMoved', b.x + 10, b.y + 10 + k * 15);
      await pen('mouseReleased', b.x + 10, b.y + 130);
      await page.waitForTimeout(600);
      return (await rect.boundingBox()).y - b.y;
    };
    assert.equal(await drag(false), 0, 'a quick pen stroke leaves the result where it is');
    assert.ok(await drag(true) > 100, 'held first, the pen moves it');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
