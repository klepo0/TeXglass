'use strict';
// Archive in the Notation tab (src/insight.js): an archived symbol or macro
// leaves the list, the "Used in …" strip and notation on hover, waits folded
// under Archived at the end of the list, comes back from there, and is kept
// with the paper's notes. A made-up paper.
// The browser part is skipped where Playwright and a browser are not installed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

let chromium = null;
try { ({ chromium } = require('playwright')); } catch (e) { /* not installed */ }

const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json' };

const DOC = `\\documentclass{article}
\\newtheorem{theorem}{Theorem}
\\newcommand{\\R}{\\mathbb{R}}
\\newcommand{\\cH}{\\mathcal{H}}
\\newcommand{\\norm}[1]{\\lVert #1\\rVert}
\\begin{document}
\\section{Introduction}
Let $\\cH$ be a separable Hilbert space. We denote by $\\mu$ the Gaussian measure on $\\cH$.
\\section{Setting}
\\begin{theorem} For all $x\\in\\cH, t \\in \\R$, $\\norm{x} \\le t$. \\end{theorem}
\\end{document}`;

test('archive a notation: out of the list and hover, back from Archived', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 700 } });
    await page.route('http://texglass.test/**', (route) => {
      const p = new URL(route.request().url()).pathname.replace(/^\//, '') || 'index.html';
      const file = path.join(ROOT, p);
      if (p === 'sw.js' || !fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
      route.fulfill({ body: fs.readFileSync(file), contentType: TYPES[path.extname(p)] || 'application/octet-stream' });
    });
    const load = async () => {
      await page.goto('http://texglass.test/index.html');
      await page.waitForSelector('#preview h1, #preview h2, #preview .section');
      await page.evaluate((doc) => window.TeXglassViewer.reshow(doc), DOC);
      await page.waitForFunction(() => document.querySelectorAll('#preview .theorem').length >= 1);
      await page.click('[data-side-tab="notation"]');
      await page.waitForSelector('.side-insight .insight-group');
    };
    await load();
    const main = '.side-insight .insight-group:not(.insight-group-archived):not(.insight-group-pinned):not(.insight-group-used)';
    const listed = () => page.locator(`${main} code`).allTextContents().then((x) => x.join(' '));
    /** The notes the hover preview of the theorem's formula with \cH gives, as text. */
    const hoverNotes = async () => {
      await page.mouse.move(5, 650);
      await page.waitForTimeout(300);
      const f = page.locator('#preview .theorem .math[data-tex*="cH"]').first();
      const b = await f.boundingBox();
      await page.mouse.move(b.x + 1, b.y + b.height / 2);
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 3 });
      await page.waitForSelector('.insight-popover:not([hidden]) .insight-pop-body', { timeout: 5000 });
      return page.locator('.insight-popover:not([hidden]) .insight-pop-body').textContent();
    };

    assert.match(await listed(), /\\cH/);
    assert.equal(await page.locator('.side-insight .insight-group-archived').count(), 0, 'no Archived group while nothing is archived');
    assert.match(await hoverNotes(), /mathcal\{H\}/);

    // pin \cH, then archive it: it leaves the list and its pin
    await page.click(`${main} [data-pin="m:cH"]`);
    await page.waitForSelector('.side-insight .insight-group-pinned');
    await page.click(`${main} [data-archive="m:cH"]`);
    await page.waitForSelector('.side-insight .insight-group-archived');
    assert.doesNotMatch(await listed(), /\\cH/);
    assert.equal(await page.locator('.side-insight .insight-group-pinned').count(), 0, 'archiving unpins');
    const arch = page.locator('.side-insight .insight-group-archived');
    assert.equal(await arch.evaluate((d) => d.open), false, 'Archived starts folded');
    // the macro and the symbol "Let \\cH be…" introduces go together
    assert.match(await arch.locator('summary').textContent(), /Archived\s*2/);
    assert.equal(await arch.locator('[data-archive="s:\\\\cH"]').count(), 1);
    assert.match(await arch.textContent(), /\\cH/);

    // not on hover any more (the other macros of the formula still are)
    const notes = await hoverNotes();
    assert.doesNotMatch(notes, /mathcal\{H\}/);
    assert.match(notes, /mathbb\{R\}/);
    // nor in "Used in …"
    const chips = await page.locator('.side-insight .insight-chip').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')));
    assert.ok(!chips.includes('\\cH'), chips.join(' '));

    // kept with the paper's notes for the next visit; opened by hand it stays open
    await load();
    await page.waitForSelector('.side-insight .insight-group-archived');
    assert.doesNotMatch(await listed(), /\\cH/);
    await page.click('.side-insight .insight-group-archived > summary');
    await page.click('.side-insight [data-order="kind"]');
    assert.equal(await page.locator('.side-insight .insight-group-archived').evaluate((d) => d.open), true);

    // back from Archived
    await page.click('.side-insight .insight-group-archived [data-archive="m:cH"]');
    await page.waitForFunction(() => !document.querySelector('.side-insight .insight-group-archived'));
    assert.match(await listed(), /\\cH/);
    assert.match(await hoverNotes(), /mathcal\{H\}/);
  } finally {
    await browser.close();
  }
});
