'use strict';
// Wide display formulas (src/widemath.js, styles.css): the scrollbar is hidden until
// hover or focus, and a formula that overflows can be reached with Tab and scrolled with
// the arrow keys; one that fits adds no Tab stop. Runs in a real browser and is skipped
// where Playwright and a browser are not installed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { PRECACHE } = require('../sw.js');

let playwright = null;
try { playwright = require('playwright'); } catch (e) { /* not installed */ }

const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json', '.svg': 'image/svg+xml' };

const WIDE = Array.from({ length: 40 }, (_, k) => `x_{${k}}`).join(' + ');
const DOC = String.raw`\documentclass{article}
\begin{document}
\section{One}
A short one: \[ a + b = c. \]
A wide one:
\[ ${WIDE} \]
The end.
\end{document}`;

test('widemath.js is loaded by the viewer, the VS Code preview and the Overleaf panel, and cached offline', () => {
  assert.ok(PRECACHE.includes('src/widemath.js'));
  assert.match(fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8'), /src="src\/widemath\.js"/);
  assert.match(fs.readFileSync(path.join(ROOT, 'browser/src/overleaf.html'), 'utf8'), /src="src\/widemath\.js"/);
  assert.match(fs.readFileSync(path.join(ROOT, 'vscode/extension.js'), 'utf8'), /res\('shared', 'widemath\.js'\)/);
  assert.match(fs.readFileSync(path.join(ROOT, 'vscode/scripts/copy-shared.js'), 'utf8'), /'src\/widemath\.js'/);
});

test('the viewer: Tab reaches a wide formula, the arrow keys scroll it, its bar shows only on hover or focus', { skip: !playwright && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await playwright.chromium.launch({ ignoreDefaultArgs: ['--hide-scrollbars'] }); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const ctx = await browser.newContext({ viewport: { width: 3000, height: 800 }, serviceWorkers: 'block' });
    await ctx.addInitScript((d) => {
      localStorage.setItem('texglass:last', d);
      localStorage.setItem('texglass:last-name', 'paper.tex');
      localStorage.setItem('texglass:coach-seen', '1');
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
    await page.waitForSelector('#preview .math-display');
    await page.waitForFunction(() => document.querySelector('#preview .math-display[data-tg-wide]'));

    const info = await page.evaluate(() => [...document.querySelectorAll('#preview .math-display')].map((el) => ({
      tab: el.getAttribute('tabindex'), label: el.getAttribute('aria-label'), wide: el.scrollWidth > el.clientWidth + 1,
    })));
    assert.equal(info.length, 2);
    assert.deepEqual(info[0], { tab: null, label: null, wide: false }, 'a formula that fits adds no Tab stop');
    assert.equal(info[1].wide, true);
    assert.equal(info[1].tab, '0');
    assert.ok(info[1].label);

    const wide = page.locator('#preview .math-display[data-tg-wide]');
    const thumb = () => wide.evaluate((el) => getComputedStyle(el).scrollbarColor.split(/\s(?=rgba?\(|color\()/)[0]);
    await page.mouse.move(5, 795);
    assert.match(await thumb(), /rgba\(0, 0, 0, 0\)|transparent/, 'hidden at rest');
    const height = await wide.evaluate((el) => el.offsetHeight);

    let reached = false;
    for (let k = 0; k < 80 && !reached; k++) {
      await page.keyboard.press('Tab');
      reached = await page.evaluate(() => !!document.activeElement && document.activeElement.hasAttribute('data-tg-wide'));
    }
    assert.ok(reached, 'Tab reaches the wide formula');
    assert.doesNotMatch(await thumb(), /rgba\(0, 0, 0, 0\)/, 'shown on focus');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(300);
    assert.ok(await wide.evaluate((el) => el.scrollLeft) > 0, 'the arrow keys scroll it');
    await page.keyboard.press('End');
    await page.waitForTimeout(300);

    await page.evaluate(() => document.activeElement.blur());
    await wide.hover();
    assert.doesNotMatch(await thumb(), /rgba\(0, 0, 0, 0\)/, 'shown on hover');
    assert.equal(await wide.evaluate((el) => el.offsetHeight), height, 'nothing moves when the bar shows');

    // Only the column's width changes (as the text-width grips or the side panel do): no
    // window resize, no new nodes. The formula fits and leaves the Tab order, then comes back.
    const widen = (w) => page.evaluate((v) => document.documentElement.style.setProperty('--tg-text-width', v), w);
    await widen('2900px');
    await page.waitForFunction(() => !document.querySelector('#preview .math-display[tabindex]'));
    assert.equal(await page.locator('#preview .math-display[role], #preview .math-display[aria-label]').count(), 0);
    assert.equal(await page.evaluate(() => [...document.querySelectorAll('#preview .math-display')].some((el) => el.scrollWidth > el.clientWidth + 1)), false);
    await widen('500px');
    await page.waitForFunction(() => document.querySelector('#preview .math-display[tabindex="0"][aria-label]'));
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

// Dragging the side panel's divider on a long paper used to lag (up to a second a
// frame): every frame re-measured every display formula on the page, which laid out
// the sections far off screen too (content-visibility: auto). Now a drag measures no
// formula at all, the width changes once a frame, and the Tab stops are set once it ends.
const LONG = String.raw`\documentclass{article}
\begin{document}
${Array.from({ length: 30 }, (_, s) => `\\section{Part ${s}}\n` + Array.from({ length: 6 }, (_, k) => `Text ${k} around a formula, with words enough to wrap. \\[ \\sum_{n=1}^{\\infty} a_{${s},${k}} n^{-2} = \\int_0^1 f(x)\\,dx. \\]\n\n`).join('')).join('')}
A wide one at the end: \[ ${WIDE} \]
\end{document}`;

test('dragging the side panel divider measures no formula and sets the width once a frame', { skip: !playwright && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await playwright.chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const ctx = await browser.newContext({ viewport: { width: 1000, height: 800 }, serviceWorkers: 'block' });
    await ctx.addInitScript((d) => {
      localStorage.setItem('texglass:last', d);
      localStorage.setItem('texglass:last-name', 'long.tex');
      localStorage.setItem('texglass:coach', 'done');
    }, LONG);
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
    await page.waitForTimeout(500);
    if (!(await page.isVisible('.side-resizer'))) await page.click('#toc-btn');
    await page.waitForSelector('.side-resizer');
    // Count formula measurements and width changes from here on.
    await page.evaluate(() => {
      window.reads = 0;
      window.sets = 0;
      const d = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollWidth');
      Object.defineProperty(Element.prototype, 'scrollWidth', { configurable: true, get() { if (this.classList.contains('math-display')) window.reads++; return d.get.call(this); } });
      const pane = document.querySelector('.toc-pane');
      new MutationObserver(() => window.sets++).observe(pane, { attributes: true, attributeFilter: ['style'] });
    });
    const box = await page.locator('.side-resizer').boundingBox();
    const x = box.x + box.width / 2;
    const y = box.y + 200;
    // the text-width grip by the pane's left edge leaves the divider free to grab
    assert.ok(await page.evaluate(([px, py]) => !!document.elementFromPoint(px, py).closest('.side-resizer'), [x, y]), 'the divider is on top at its own line');
    await page.mouse.move(x, y);
    await page.mouse.down();
    // many moves in one go, as a mouse sends them: they share frames
    await page.evaluate(([x0, y0]) => {
      const grip = document.querySelector('.side-resizer');
      for (let k = 1; k <= 40; k++) grip.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: x0 + 4 * k, clientY: y0, pointerId: 1, isPrimary: true }));
    }, [x, y]);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await page.mouse.move(x + 200, y, { steps: 10 });
    assert.equal(await page.evaluate(() => window.reads), 0, 'no formula is measured while dragging');
    assert.ok(await page.evaluate(() => window.sets) <= 12, 'the width changes at most once a frame, not once a move');
    assert.equal(await page.evaluate(() => document.querySelector('.toc-pane').style.getPropertyValue('--side-width')), Math.round(await page.evaluate(() => document.querySelector('.toc-pane').getBoundingClientRect().width)) + 'px', 'set on the panel, not on <body>');
    assert.equal(await page.evaluate(() => document.body.style.getPropertyValue('--side-width')), '');
    await page.mouse.up();
    // once the drag ends and it is scrolled to, the wide formula is reachable with Tab
    await page.evaluate(() => [...document.querySelectorAll('#preview .math-display')].pop().scrollIntoView({ block: 'center' }));
    await page.waitForFunction(() => document.querySelector('#preview .math-display[data-tg-wide]'));
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
