'use strict';
// Keyboard focus checks from a second UI audit of the web viewer (skipped where Playwright
// is not installed). After a dialog or panel closes, the focus goes back to what opened it,
// not to the page's body: a dialog opened from the … menu (whose item is hidden by then),
// the first-run tour, the font maker opened from the scratch pad's ⋯ menu, and a paragraph
// being edited in Edit mode (the paper takes it). The side panel's tabs follow the arrow keys.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

let playwright = null;
try { playwright = require('playwright'); } catch (e) { /* not installed */ }

const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };

// A made-up paper.
const DOC = String.raw`\documentclass{article}
\usepackage{amsthm}
\newtheorem{lemma}{Lemma}
\title{Notes on a made-up lemma}
\begin{document}
\maketitle
\section{Introduction}
We use Lemma~\ref{lem:a} below.

${Array.from({ length: 30 }, (_, k) => `Filler paragraph ${k} with enough words to make the page scroll.`).join('\n\n')}
\begin{lemma}\label{lem:a}
Every bounded monotone sequence converges.
\end{lemma}
\end{document}`;

async function open(browser, device, doc = DOC) {
  const ctx = await browser.newContext({ ...device, serviceWorkers: 'block' });
  await ctx.addInitScript((d) => {
    localStorage.setItem('texglass:coach', 'seen');
    if (!localStorage.getItem('texglass:last')) {
      localStorage.setItem('texglass:last', d);
      localStorage.setItem('texglass:last-name', 'lemma.tex');
    }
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
  await page.waitForSelector('#preview p');
  await page.waitForTimeout(300);
  return { ctx, page, errors };
}

const focused = (page) => page.evaluate(() => {
  const a = document.activeElement;
  return a === document.body ? 'body' : a.id ? '#' + a.id : a.tagName.toLowerCase() + '.' + a.className;
});

test('focus comes back after dialogs, the tour, the font maker and the block editor', { skip: !playwright && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await playwright.chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    for (const device of [{ viewport: { width: 1280, height: 800 } }, playwright.devices['iPhone 13']]) {
      const { ctx, page, errors } = await open(browser, device);
      const where = device.isMobile ? 'phone' : 'desktop';

      // dialogs opened from the … menu give the focus back to More
      for (const item of ['#library-open', '#compare-open', '#notes-sync', '#accounts-open']) {
        await page.click('#more');
        await page.click('#more-menu ' + item);
        await page.waitForSelector('dialog[open]');
        await page.keyboard.press('Escape');
        await page.waitForSelector('dialog[open]', { state: 'detached' }).catch(() => {});
        await page.waitForFunction(() => !document.querySelector('dialog[open]'));
        assert.equal(await focused(page), '#more', `${where}: ${item} then Esc`);
      }

      // the tour, started from the … menu and ended with Esc
      await page.click('#more');
      await page.click('#more-menu #coach-open');
      await page.waitForSelector('.tg-coach-card, [data-coach="next"]');
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('[data-coach="next"]'));
      assert.equal(await focused(page), '#more', `${where}: tour then Esc`);

      if (!device.isMobile) {
        // the side panel's tabs: arrow keys move along them and show each
        await page.focus('[data-side-tab="toc"]');
        await page.keyboard.press('ArrowRight');
        const next = await page.evaluate(() => [document.activeElement.dataset.sideTab, document.activeElement.getAttribute('aria-selected')]);
        assert.notEqual(next[0], 'toc');
        assert.equal(next[1], 'true');
        await page.keyboard.press('ArrowLeft');
        assert.equal(await page.evaluate(() => document.activeElement.dataset.sideTab), 'toc');
        await page.keyboard.press('End');
        assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-selected')), 'true');
        await page.keyboard.press('Home');
        assert.equal(await page.evaluate(() => document.querySelector('[data-side-tab="toc"]').getAttribute('aria-selected')), 'true');

        // the font maker, opened from the scratch pad's ⋯ menu: Esc gives the focus to ⋯
        await page.click('#scratch');
        await page.click('.tg-sp-more > summary');
        await page.click('[data-sp="hand-font"]');
        await page.waitForSelector('.tg-hf-close:focus');
        await page.keyboard.press('Escape');
        await page.waitForSelector('.tg-hf', { state: 'detached' });
        assert.equal(await page.evaluate(() => document.activeElement === document.querySelector('.tg-sp-more > summary')), true, 'focus on ⋯ after the font maker');
        await page.click('[data-sp="close"]');

        // Edit mode: Esc after editing a paragraph leaves the focus on the paper
        await page.click('#mode-edit');
        await page.locator('#preview p', { hasText: 'Filler paragraph 3 ' }).click();
        await page.waitForSelector('#inline-source:focus');
        await page.keyboard.press('Escape');
        await page.waitForSelector('#inline-source', { state: 'detached' });
        assert.equal(await focused(page), '#preview-pane');
        await page.click('#mode-preview');
      }

      assert.deepEqual(errors, []);
      await ctx.close();
    }
  } finally {
    await browser.close();
  }
});

// A paper that fits without scrolling: its pane is no scroll container, so no engine makes it
// focusable on its own (Safari never does). Esc in the block editor must still leave the focus
// on the paper, and the pane must not stay in the Tab order afterwards.
const SHORT = String.raw`\documentclass{article}
\begin{document}
A short note that fits on the screen.

A second paragraph.
\end{document}`;

test('Edit mode: Esc focuses a short paper that does not scroll', { skip: !playwright && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await playwright.chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const { ctx, page, errors } = await open(browser, { viewport: { width: 1280, height: 800 } }, SHORT);
    assert.equal(await page.evaluate(() => { const p = document.getElementById('preview-pane'); return p.scrollHeight > p.clientHeight; }), false, 'the paper fits');
    await page.click('#mode-edit');
    await page.locator('#preview p', { hasText: 'A second paragraph' }).click();
    await page.waitForSelector('#inline-source:focus');
    await page.keyboard.press('Escape');
    await page.waitForSelector('#inline-source', { state: 'detached' });
    assert.equal(await focused(page), '#preview-pane');
    await page.click('#mode-preview');
    assert.equal(await page.evaluate(() => document.getElementById('preview-pane').hasAttribute('tabindex')), false, 'tabindex goes once the focus leaves');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally {
    await browser.close();
  }
});
