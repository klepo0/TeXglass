'use strict';
// The real native scrollbar keeps its range while held and a drag to the
// estimated end still reaches the final text when offscreen blocks expand.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { PRECACHE } = require('../sw.js');

let playwright = null;
try { playwright = require('playwright'); } catch (e) { /* not installed */ }

const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json', '.svg': 'image/svg+xml' };

// Paragraphs of different lengths, so that no block is near the 120px guess, and a few
// diagrams, which fit themselves to the column a frame after they are laid out.
const LONG = String.raw`\documentclass{article}
\usepackage{tikz-cd}
\begin{document}
${Array.from({ length: 40 }, (_, s) => `\\section{Part ${s}}\n`
    + Array.from({ length: 4 }, (_, k) => `Words around a formula, enough of them to wrap. `.repeat(1 + ((s * 7 + k) % 9))
      + `\\begin{align} \\sum_{n=1}^{\\infty} a_{${s},${k}} n^{-2} &= \\int_0^1 f(x)\\,dx \\\\ b &= \\frac{1}{2} \\end{align}\n\n`).join('')
    + (s % 10 === 3 ? `\\[ \\begin{tikzcd} A \\arrow[r, "f"] \\arrow[d] & B \\arrow[d, "g"] \\\\ C \\arrow[r] & D \\end{tikzcd} \\]\n\n` : '')).join('')}
\begin{thebibliography}{99}
${Array.from({ length: 45 }, (_, k) => '\\bibitem{ref' + k + '} Author. A long entry that wraps across several lines at a narrower text width. An example of a bibliography that is longer than the initial offscreen estimate.\n').join('')}
\end{thebibliography}
Final marker at the actual end of the paper.
\end{document}`;

test('blockheights.js is loaded by the viewer, the VS Code preview and the Overleaf panel, and cached offline', () => {
  assert.ok(PRECACHE.includes('src/blockheights.js'));
  assert.match(fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8'), /src="src\/blockheights\.js"/);
  assert.match(fs.readFileSync(path.join(ROOT, 'browser/src/overleaf.html'), 'utf8'), /src="src\/blockheights\.js"/);
  assert.match(fs.readFileSync(path.join(ROOT, 'vscode/extension.js'), 'utf8'), /res\('shared', 'blockheights\.js'\)/);
  assert.match(fs.readFileSync(path.join(ROOT, 'vscode/scripts/copy-shared.js'), 'utf8'), /'src\/blockheights\.js'/);
});

async function open(t, width, { scrollbars, doc = LONG } = {}) {
  let browser;
  // Playwright hides scrollbars by default; a real one is needed to drag it
  try { browser = await playwright.chromium.launch(scrollbars ? { ignoreDefaultArgs: ['--hide-scrollbars'] } : {}); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return null; }
  const ctx = await browser.newContext({ viewport: { width, height: 800 }, serviceWorkers: 'block' });
  await ctx.addInitScript((d) => {
    localStorage.setItem('texglass:last', d);
    localStorage.setItem('texglass:last-name', 'long.tex');
    localStorage.setItem('texglass:coach', 'done');
  }, doc);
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
  await page.waitForSelector('#preview .math-display');
  return { browser, page, errors };
}

const frames = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
/**
 * Move the held pointer a pixel and back, as a hand on the thumb does. On a busy
 * machine Chrome can apply a drag's last pointer move against the thumb geometry of the
 * frame before; the thumb then stops some way short (about 17 px of travel, or 1,100 px
 * of a long paper) and stays there until the pointer moves again. A test pointer never
 * moves again, so without this the drag ends short however long it is held.
 */
async function settle(page, x, y) {
  for (const d of [-1, 0]) { await page.mouse.move(x, y + d); await frames(page); }
}
const state = (page) => page.evaluate(() => {
  const pane = document.getElementById('preview-pane');
  const edge = pane.getBoundingClientRect();
  const bar = pane.offsetWidth - pane.clientWidth - 2 * pane.clientLeft;
  const x = edge.left + pane.clientLeft + pane.clientWidth + bar / 2;
  const top = edge.top + pane.clientTop;
  const blocks = document.querySelectorAll('#preview > .src-block');
  const tail = blocks[blocks.length - 1];
  const last = tail.getBoundingClientRect();
  return {
    height: pane.scrollHeight, scroll: pane.scrollTop, gap: pane.scrollHeight - pane.clientHeight - pane.scrollTop,
    bar, x, top, bottom: top + pane.clientHeight, blocks: blocks.length,
    known: [...blocks].filter((b) => b.style.containIntrinsicSize).length,
    frozen: document.getElementById('preview').classList.contains('tg-frozen'),
    ending: last.top < top + pane.clientHeight && last.bottom > top &&
      tail.textContent.includes('Final marker at the actual end of the paper.'),
  };
});

test('the viewer remembers heights it sees without laying out all offscreen blocks', { skip: !playwright && 'Playwright is not installed' }, async (t) => {
  const s = await open(t, 1000);
  if (!s) return;
  const { browser, page, errors } = s;
  try {
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(450);
    const first = await state(page);
    assert.ok(first.known > 0 && first.known < first.blocks / 3, JSON.stringify(first));
    // Let a clearly offscreen block come into view and wait for its measured height.
    const end = page.locator('#preview > .src-block').last();
    assert.equal(await end.evaluate((b) => b.style.containIntrinsicSize), '');
    await end.evaluate((b) => b.scrollIntoView());
    await page.waitForFunction(() => [...document.querySelectorAll('#preview > .src-block')].at(-1).style.containIntrinsicSize !== '');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

async function dragToEnd(page, { quick = false } = {}) {
  const first = await state(page);
  assert.ok(first.bar > 0, 'the pane shows a native scrollbar');
  assert.ok(first.known < first.blocks / 3, 'most of the paper is still offscreen and unmeasured');
  const from = first.top + first.bar + 6;
  await page.mouse.move(first.x, from);
  await page.mouse.down();
  assert.ok((await state(page)).frozen, 'a native scrollbar press freezes the range');
  const steps = quick ? 1 : 12;
  for (let i = 1; i <= steps; i++) {
    await page.mouse.move(first.x, from + i * (first.bottom - 1 - from) / steps, { steps: 2 });
    await frames(page);
    const held = await state(page);
    assert.ok(held.frozen);
    assert.equal(held.height, first.height, 'the scroll range must not change while held');
  }
  await settle(page, first.x, first.bottom - 1);
  assert.ok((await state(page)).gap <= 2, 'the pointer reached the end of the frozen range');
  await page.mouse.up();
  await page.mouse.move(first.x - 30, first.bottom - 16);
  return first;
}

test('a first native scrollbar drag to the end reaches the final text after release and can return to the top', { skip: !playwright && 'Playwright is not installed' }, async (t) => {
  const s = await open(t, 1000, { scrollbars: true });
  if (!s) return;
  const { browser, page, errors } = s;
  try {
    const first = await dragToEnd(page, { quick: true });
    await page.waitForTimeout(250);
    const end = await state(page);
    assert.ok(end.height > first.height, 'test must exercise a growing scroll range');
    assert.ok(end.ending && end.gap <= 2 && !end.frozen, JSON.stringify(end));
    await page.mouse.move(end.x, end.bottom - end.bar - 6);
    await page.mouse.down();
    await page.mouse.move(end.x, end.top + 1, { steps: 15 });
    await frames(page);
    await settle(page, end.x, end.top + 2);
    await page.mouse.up();
    await page.mouse.move(end.x - 30, end.top + 16);
    await frames(page);
    const start = await state(page);
    assert.ok(start.scroll <= 2 && !start.frozen, JSON.stringify(start));
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('positioned paper content cannot extend the frozen scroll range', { skip: !playwright && 'Playwright is not installed' }, async (t) => {
  const s = await open(t, 1000, { scrollbars: true });
  if (!s) return;
  const { browser, page, errors } = s;
  try {
    const first = await state(page);
    await page.mouse.move(first.x, first.top + first.bar + 6);
    await page.mouse.down();
    const frozen = await state(page);
    assert.ok(frozen.frozen);
    await page.evaluate((height) => {
      const node = document.createElement('div');
      node.id = 'late-positioned-content';
      node.style.cssText = 'position:absolute;left:0;height:50px;top:' + (height + 5000) + 'px';
      document.getElementById('preview').append(node);
    }, frozen.height);
    await frames(page);
    assert.equal((await state(page)).height, frozen.height);
    await page.evaluate(() => document.getElementById('late-positioned-content').remove());
    await page.mouse.up();
    assert.equal((await state(page)).frozen, false);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('the end is followed when a figure near it grows well after release', { skip: !playwright && 'Playwright is not installed' }, async (t) => {
  const s = await open(t, 1000, { scrollbars: true });
  if (!s) return;
  const { browser, page, errors } = s;
  try {
    await dragToEnd(page);
    // Far more than a few frames later, as a figure loading from the network would
    const grow = (px) => page.evaluate((h) => {
      const late = document.createElement('div');
      late.style.height = h + 'px';
      document.getElementById('preview').append(late);
    }, px);
    for (const wait of [150, 350]) {
      await page.waitForTimeout(wait);
      const before = await state(page);
      await grow(16000);
      await frames(page);
      const after = await state(page);
      assert.ok(after.height >= before.height + 16000 && after.gap <= 2 && !after.frozen, JSON.stringify({ wait, before, after }));
    }
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('a new user scroll cancels end following', { skip: !playwright && 'Playwright is not installed' }, async (t) => {
  const s = await open(t, 1000, { scrollbars: true });
  if (!s) return;
  const { browser, page, errors } = s;
  try {
    const first = await dragToEnd(page);
    await page.mouse.move(first.x - 275, first.bottom - 120);
    await page.mouse.wheel(0, -550);
    // A late figure can still increase the real height. Do not undo the user's wheel scroll.
    await page.evaluate(() => {
      const p = document.getElementById('preview');
      const late = document.createElement('div');
      late.style.height = '180px';
      p.append(late);
    });
    await page.waitForTimeout(250);
    const left = await state(page);
    assert.ok(left.gap >= 400 && !left.frozen, JSON.stringify(left));
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
