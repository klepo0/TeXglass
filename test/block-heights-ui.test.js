'use strict';
// A dragged scrollbar stays under the pointer (src/blockheights.js): the blocks of a long
// document skip layout off screen (content-visibility: auto) and used to stand in at a
// 120px guess, so the page grew under the thumb as each one was drawn. Now every block is
// measured in idle moments and keeps its real height, so scrolling through the whole
// document no longer changes its length. Runs in a real browser and is skipped where
// Playwright and a browser are not installed.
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
\end{document}`;

test('blockheights.js is loaded by the viewer, the VS Code preview and the Overleaf panel, and cached offline', () => {
  assert.ok(PRECACHE.includes('src/blockheights.js'));
  assert.match(fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8'), /src="src\/blockheights\.js"/);
  assert.match(fs.readFileSync(path.join(ROOT, 'browser/src/overleaf.html'), 'utf8'), /src="src\/blockheights\.js"/);
  assert.match(fs.readFileSync(path.join(ROOT, 'vscode/extension.js'), 'utf8'), /res\('shared', 'blockheights\.js'\)/);
  assert.match(fs.readFileSync(path.join(ROOT, 'vscode/scripts/copy-shared.js'), 'utf8'), /'src\/blockheights\.js'/);
});

async function open(t, width, { init, scrollbars, doc = LONG } = {}) {
  let browser;
  // Playwright hides scrollbars by default; a real one is needed to drag it
  try { browser = await playwright.chromium.launch(scrollbars ? { ignoreDefaultArgs: ['--hide-scrollbars'] } : {}); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return null; }
  const ctx = await browser.newContext({ viewport: { width, height: 800 }, serviceWorkers: 'block' });
  await ctx.addInitScript((d) => {
    localStorage.setItem('texglass:last', d);
    localStorage.setItem('texglass:last-name', 'long.tex');
    localStorage.setItem('texglass:coach', 'done');
  }, doc);
  if (init) await ctx.addInitScript(init);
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

/**
 * Wait until every block has been measured. Measuring lays out formulas that may need a
 * KaTeX font not loaded yet, and a font that arrives has every block measured again, so
 * wait until the fonts are in and nothing is queued, twice in a row.
 */
async function settled(page) {
  const quiet = () => page.waitForFunction(() => window.TeXglassBlockHeights && !TeXglassBlockHeights.pending()
    && document.fonts.status === 'loaded'
    && [...document.querySelectorAll('#preview > .src-block')].every((b) => b.style.containIntrinsicSize), null, { timeout: 30000 });
  await quiet();
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(300);
  await quiet();
}

/** The document's length at each tenth of the way through it. */
const lengths = (page) => page.evaluate(async () => {
  const pane = document.getElementById('preview-pane');
  const out = [];
  for (let k = 0; k <= 10; k++) {
    pane.scrollTop = (k / 10) * (pane.scrollHeight - pane.clientHeight);
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    out.push(pane.scrollHeight);
  }
  return out;
});

/** The height each block stands in at, before a scroll through. */
const kept = (page) => page.evaluate(() => [...document.querySelectorAll('#preview > .src-block')].map((b) => b.style.containIntrinsicSize));
/**
 * For a failure: the blocks whose height changed once drawn (blocks on screen record their
 * drawn height), and what they hold.
 */
const changed = (page, before) => page.evaluate((was) => {
  const out = [];
  document.querySelectorAll('#preview > .src-block').forEach((b, i) => {
    if (b.style.containIntrinsicSize === was[i]) return;
    out.push(`block ${i} kept ${was[i]} drawn ${b.style.containIntrinsicSize} (${b.querySelector('[data-cd], [data-tikz]') ? 'diagram' : 'text'}: ${b.textContent.trim().slice(0, 30)})`);
  });
  return out.length ? out.join('; ') : 'no block changed its kept height';
}, before);

test('the document keeps its length while it is scrolled through', { skip: !playwright && 'Playwright is not installed' }, async (t) => {
  const s = await open(t, 1000);
  if (!s) return;
  const { browser, page, errors } = s;
  try {
    await settled(page);
    const k = await kept(page);
    const h = await lengths(page);
    assert.ok(Math.max(...h) - Math.min(...h) <= 4, `length changed while scrolling: ${h.join(' ')}; ${await changed(page, k)}`);
    // each block stands in at its own height, not the guess
    const sizes = await page.evaluate(() => [...document.querySelectorAll('#preview > .src-block')].map((b) => b.style.containIntrinsicSize));
    assert.ok(new Set(sizes).size > 5, `few different heights: ${[...new Set(sizes)].join(' ')}`);
    // blocks with diagrams were measured after the diagrams had fitted themselves
    const diagrams = await page.evaluate(async () => {
      const pane = document.getElementById('preview-pane');
      const out = [];
      for (const b of document.querySelectorAll('#preview > .src-block')) {
        if (!b.querySelector('[data-cd], [data-tikz]')) continue;
        const kept = parseFloat(b.style.containIntrinsicSize);
        pane.scrollTop = b.offsetTop - 100;
        for (let k = 0; k < 4; k++) await new Promise((r) => requestAnimationFrame(r));
        out.push([kept, b.getBoundingClientRect().height]);
      }
      return out;
    });
    assert.ok(diagrams.length >= 3, 'the document has diagrams');
    for (const [kept, real] of diagrams) assert.ok(Math.abs(kept - real) <= 1, `a diagram's block kept ${kept}px but is ${real}px`);

    // a narrower column: measured again, and still steady
    await page.setViewportSize({ width: 700, height: 800 });
    await page.waitForTimeout(300);
    await settled(page);
    const k2 = await kept(page);
    const h2 = await lengths(page);
    assert.ok(Math.max(...h2) - Math.min(...h2) <= 4, `length changed while scrolling after a resize: ${h2.join(' ')}; ${await changed(page, k2)}`);
    assert.ok(h2[0] > h[0], 'a narrower column makes a longer page');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('nothing is measured while a mouse button is held (a scrollbar being dragged)', { skip: !playwright && 'Playwright is not installed' }, async (t) => {
  const s = await open(t, 1000);
  if (!s) return;
  const { browser, page, errors } = s;
  try {
    await settled(page);
    await page.mouse.move(500, 400);
    await page.mouse.down();
    // forget every height and ask for them again, with the button held
    await page.evaluate(() => {
      document.querySelectorAll('#preview > .src-block').forEach((b) => b.style.removeProperty('contain-intrinsic-size'));
      TeXglassBlockHeights.refresh();
    });
    await page.waitForTimeout(800);
    const unmeasured = () => [...document.querySelectorAll('#preview > .src-block')].filter((b) => !b.style.containIntrinsicSize).length;
    const total = await page.evaluate(() => document.querySelectorAll('#preview > .src-block').length);
    const held = await page.evaluate(unmeasured);
    // blocks drawn on screen keep their size; the rest wait for the release
    assert.ok(held >= total - 10, `measured while held: ${total - held} of ${total}`);
    await page.mouse.up();
    await settled(page);
    assert.equal(await page.evaluate(unmeasured), 0);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('the document keeps its length while its scrollbar is dragged before the blocks are measured', { skip: !playwright && 'Playwright is not installed' }, async (t) => {
  // no idle moments: nothing gets measured, every block off screen is still a guess
  const s = await open(t, 1000, { scrollbars: true, init: () => { window.requestIdleCallback = () => 1; } });
  if (!s) return;
  const { browser, page, errors } = s;
  try {
    await page.waitForTimeout(300);
    const box = await page.evaluate(() => {
      const pane = document.getElementById('preview-pane');
      const r = pane.getBoundingClientRect();
      return { x: r.right - pane.clientLeft - (pane.offsetWidth - pane.clientWidth - 2 * pane.clientLeft) / 2, top: r.top, h: pane.clientHeight, bar: pane.offsetWidth - pane.clientWidth };
    });
    assert.ok(box.bar > 0, 'the pane shows a scrollbar');
    assert.ok(await page.evaluate(() => TeXglassBlockHeights.pending() > 20), 'blocks wait to be measured');
    const length = () => page.evaluate(() => [document.getElementById('preview-pane').scrollHeight, document.getElementById('preview-pane').scrollTop]);
    const [h0] = await length();
    // grab the thumb at the top and drag it to the bottom
    const y0 = box.top + box.bar + 6;
    await page.mouse.move(box.x, y0);
    await page.mouse.down();
    const seen = [];
    for (let k = 1; k <= 15; k++) {
      await page.mouse.move(box.x, y0 + (k * (box.h - 2 * box.bar - 20)) / 15, { steps: 3 });
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      seen.push(await length());
    }
    assert.ok(seen[seen.length - 1][1] > h0 / 2, `the drag scrolled the pane: ${seen.map((x) => x[1]).join(' ')}`);
    for (const [h] of seen) assert.equal(h, h0, `length changed during the drag: ${seen.map((x) => x[0]).join(' ')}`);
    await page.mouse.up();
    // released: the document takes its real length again
    assert.equal(await page.evaluate(() => document.getElementById('preview').classList.contains('tg-frozen')), false);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('blocks are still measured when every idle callback times out', { skip: !playwright && 'Playwright is not installed' }, async (t) => {
  // a busy page: each callback comes late, with no idle time left
  const s = await open(t, 1000, { init: () => { window.requestIdleCallback = (f) => setTimeout(() => f({ didTimeout: true, timeRemaining: () => 0 }), 20); } });
  if (!s) return;
  const { browser, page, errors } = s;
  try {
    await settled(page);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

// Many diagrams in a row: blocks with diagrams stay laid out for two frames before they are
// measured, and those count against the same batch, so a long run of them is spread out
// rather than all laid out in one frame.
const DIAGRAMMED = String.raw`\documentclass{article}
\usepackage{tikz-cd}
\begin{document}
${Array.from({ length: 80 }, (_, k) => `Diagram ${k}: \\[ \\begin{tikzcd} A_{${k}} \\arrow[r] & B \\end{tikzcd} \\]\n\n`).join('')}
\end{document}`;

test('blocks with diagrams are laid out a batch at a time, even when idle callbacks time out', { skip: !playwright && 'Playwright is not installed' }, async (t) => {
  const s = await open(t, 1000, {
    doc: DIAGRAMMED,
    init: () => {
      window.requestIdleCallback = (f) => setTimeout(() => f({ didTimeout: true, timeRemaining: () => 0 }), 20);
      window.mostLaidOut = 0;
      const count = () => {
        window.mostLaidOut = Math.max(window.mostLaidOut, document.querySelectorAll('#preview > .src-block.tg-measuring').length);
        requestAnimationFrame(count);
      };
      requestAnimationFrame(count);
    },
  });
  if (!s) return;
  const { browser, page, errors } = s;
  try {
    await settled(page);
    const total = await page.evaluate(() => document.querySelectorAll('#preview > .src-block [data-cd], #preview > .src-block [data-tikz]').length);
    assert.ok(total >= 60, `the document has many diagrams: ${total}`);
    const most = await page.evaluate(() => window.mostLaidOut);
    assert.ok(most > 0 && most <= 8, `at most a batch laid out at once, not ${most}`);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
