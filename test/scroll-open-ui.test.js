'use strict';
// Opening and scrolling a long paper stays smooth: what is far off screen is not laid
// out. Blocks of #preview skip layout off screen (content-visibility: auto, styles.css);
// measuring anything in one lays the whole block out, and measuring every formula or
// picture lays out the whole paper (seconds on a long one, with the page frozen).
// src/widemath.js, src/diagrams.js and app.js reflowMath measure only what is near the
// screen and catch up as the reader scrolls. Runs in a real browser and is skipped where
// Playwright and a browser are not installed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

let playwright = null;
try { playwright = require('playwright'); } catch (e) { /* not installed */ }

const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json', '.svg': 'image/svg+xml' };

const WIDE = Array.from({ length: 30 }, (_, k) => `x_{${k}}`).join(' + ');
const SECTIONS = 120;
const DOC = String.raw`\documentclass{article}
\usepackage{tikz}
\begin{document}
` + Array.from({ length: SECTIONS }, (_, k) => String.raw`\section{Part ${k + 1}}
Some text about part ${k + 1}, long enough to fill a line or two of the column so that the paper is long. \[ ${WIDE} = ${k} \]
\begin{center}\begin{tikzpicture}\draw (0,0) -- (2,1); \node at (0,0) {$a_{${k}}$}; \node at (2,1) {$b$};\end{tikzpicture}\end{center}
More text after the picture.
`).join('\n') + String.raw`
\end{document}`;

// Counts measurements of formulas and pictures in the last third of the paper.
function instrument() {
  window.__farReads = 0;
  const far = (el) => {
    const pv = document.getElementById('preview');
    if (!pv || !pv.contains(el)) return false;
    let b = el; while (b && b.parentNode !== pv) b = b.parentNode;
    if (!b) return false;
    const blocks = pv.children;
    return Array.prototype.indexOf.call(blocks, b) > (blocks.length * 2) / 3;
  };
  const wrap = (proto, name, test) => {
    const d = Object.getOwnPropertyDescriptor(proto, name);
    Object.defineProperty(proto, name, { ...d, get() { if (test(this) && far(this)) window.__farReads++; return d.get.call(this); } });
  };
  wrap(Element.prototype, 'scrollWidth', (el) => el.classList.contains('math-display'));
  const gbcr = Element.prototype.getBoundingClientRect;
  Element.prototype.getBoundingClientRect = function () {
    if (this.hasAttribute('data-tikz') && far(this)) window.__farReads++;
    return gbcr.call(this);
  };
}

async function open(browser, options) {
  const ctx = await browser.newContext({ ...options, serviceWorkers: 'block' });
  await ctx.addInitScript((d) => {
    localStorage.setItem('texglass:last', d);
    localStorage.setItem('texglass:last-name', 'paper.tex');
    localStorage.setItem('texglass:coach-seen', '1');
  }, DOC);
  await ctx.addInitScript(instrument);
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
  await page.waitForFunction((n) => document.querySelectorAll('#preview [data-tikz]').length === n, SECTIONS);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(800);
  return { ctx, page, errors };
}

/** Scroll to the end in screenfuls, the way a reader would, and let the page catch up. */
async function scrollThrough(page) {
  for (let k = 0; k < 400; k++) {
    const end = await page.evaluate(() => {
      const pane = document.getElementById('preview-pane');
      const sc = pane.scrollHeight > pane.clientHeight + 4 ? pane : document.scrollingElement;
      sc.scrollTop += sc.clientHeight * 0.8;
      return sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 2;
    });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    if (end) break;
  }
  await page.waitForTimeout(300);
}

// A picture is drawn once its nodes are placed (layoutTikz sets left/top).
const lastPicture = () => {
  const pics = document.querySelectorAll('#preview [data-tikz]');
  const node = pics[pics.length - 1].querySelector('.tikz-node');
  return !!node && node.style.left !== '';
};

test('a long paper opens without measuring what is far off screen, and is ready as it is scrolled to', { skip: !playwright && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await playwright.chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    // a computer: wide formulas scroll sideways and can be reached with Tab
    {
      const { ctx, page, errors } = await open(browser, { viewport: { width: 1200, height: 800 } });
      assert.equal(await page.evaluate(() => window.__farReads), 0, 'nothing far down the paper is measured at open');
      assert.equal(await page.evaluate(lastPicture), false, 'the last picture waits until it nears the screen');
      // something with a formula appears elsewhere on the page (a hover preview, a note)
      await page.evaluate((w) => {
        const div = document.createElement('div');
        div.innerHTML = `<div class="math-display">${katex.renderToString(w, { displayMode: true })}</div>`;
        document.body.appendChild(div);
      }, WIDE);
      await page.waitForTimeout(200);
      assert.equal(await page.evaluate(() => window.__farReads), 0, 'a formula added elsewhere does not re-measure the paper');
      await scrollThrough(page);
      assert.equal(await page.evaluate(lastPicture), true, 'the last picture is drawn by the time it is reached');
      const last = await page.evaluate(() => { const all = document.querySelectorAll('#preview .math-display'); return all[all.length - 1].hasAttribute('data-tg-wide'); });
      assert.equal(last, true, 'the last wide formula can be reached with Tab once it is on screen');
      // another paper in its place, twice, before its pictures were scrolled to:
      // the old pictures and blocks are let go
      for (const n of [1, 2]) {
        await page.evaluate((n) => window.TeXglassViewer.reshow(window.TeXglassViewer.source().replace(/(?:Paper \d+ part|Part) (\d+)/g, `Paper ${n} part $1`).replace(/\(0,0\) -- \(\d,1\)/g, `(0,0) -- (${n + 2},1)`)), n);
        await page.waitForFunction((n) => document.getElementById('preview').textContent.includes(`Paper ${n} part`), n);
        await page.evaluate(() => { document.getElementById('preview-pane').scrollTop = 0; });
      }
      await page.waitForTimeout(600);
      const held = await page.evaluate(() => ({ ...TeXglassDiagrams._.held(), pictures: document.querySelectorAll('[data-tikz]').length }));
      assert.equal(held.detached, 0, 'no picture or block of an earlier paper is kept');
      assert.equal(held.observed, held.pictures, 'only the pictures on the page are watched');
      assert.deepEqual(errors, []);
      await ctx.close();
    }
    // a phone: wide formulas break onto more lines instead
    {
      const { ctx, page, errors } = await open(browser, { ...playwright.devices['iPhone 13'] });
      assert.equal(await page.evaluate(() => window.__farReads), 0, 'nothing far down the paper is measured at open on a phone');
      const first = await page.evaluate(() => document.querySelector('#preview .math-display').classList.contains('tg-reflow'));
      assert.equal(first, true, 'the first wide formula breaks onto more lines');
      await scrollThrough(page);
      const reflowed = await page.evaluate(() => [...document.querySelectorAll('#preview .math-display')].filter((e) => e.classList.contains('tg-reflow')).length);
      assert.equal(reflowed, SECTIONS, 'every wide formula has broken onto more lines by the time it is reached');
      assert.deepEqual(errors, []);
      await ctx.close();
    }
  } finally {
    await browser.close();
  }
});
