'use strict';
// Small layout checks from a UI audit of the web viewer, in a real browser (skipped
// where Playwright is not installed): nothing marked hidden shows (a CSS display rule
// can override the hidden attribute), every item of the … menu looks like a menu item,
// closing the Navigate bar does not draw the browser's focus ring round the paper, and
// titles with TeX accents read as letters in the bookmark card and My library.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

let playwright = null;
try { playwright = require('playwright'); } catch (e) { /* not installed */ }

const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };

// A made-up paper with an accented title, as the library and bookmark card show it.
const DOC = String.raw`\documentclass{article}
\usepackage{amsthm}
\newtheorem{lemma}{Lemma}
\title{A remark on Poincar\'e's lemma}
\begin{document}
\maketitle
\section{Introduction}
We use Lemma~\ref{lem:a}.
${Array.from({ length: 40 }, (_, k) => `Filler paragraph ${k} with enough words to make the page scroll.`).join('\n\n')}
\begin{lemma}\label{lem:a}
Every closed form is locally exact.
\end{lemma}
\end{document}`;

async function open(browser, device) {
  const ctx = await browser.newContext({ ...device, serviceWorkers: 'block' });
  await ctx.addInitScript((d) => {
    localStorage.setItem('texglass:coach', 'seen');
    if (!localStorage.getItem('texglass:last')) {
      localStorage.setItem('texglass:last', d);
      localStorage.setItem('texglass:last-name', 'poincare.tex');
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
  await page.waitForSelector('#preview a.ref');
  await page.waitForTimeout(300);
  return { ctx, page, errors };
}

const shownButHidden = (page) => page.evaluate(() => [...document.querySelectorAll('[hidden]')]
  .filter((e) => getComputedStyle(e).display !== 'none')
  .map((e) => `${e.tagName.toLowerCase()}#${e.id}.${e.className}`));

test('hidden stays hidden, menu items match, the paper gets no heavy focus ring', { skip: !playwright && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await playwright.chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    for (const device of [{ viewport: { width: 1280, height: 800 } }, playwright.devices['iPhone 13']]) {
      const { ctx, page, errors } = await open(browser, device);
      assert.deepEqual(await shownButHidden(page), [], 'no element marked hidden is displayed');

      // Sync notes with GitHub, signed out: no empty status box with a lone tick
      await page.evaluate(() => document.getElementById('notes-sync-dialog').showModal());
      assert.equal(await page.locator('#notes-sync-state').isVisible(), false);
      await page.evaluate(() => document.getElementById('notes-sync-dialog').close());

      // … menu: "Take the tour" is a link, styled like the buttons around it
      await page.click('#more');
      const look = await page.evaluate(() => {
        const s = (id) => getComputedStyle(document.getElementById(id));
        return { tour: [s('tour').textDecorationLine, s('tour').color, s('tour').paddingLeft], item: [s('coach-open').textDecorationLine, s('coach-open').color, s('coach-open').paddingLeft] };
      });
      assert.deepEqual(look.tour, look.item);
      // in forced colours a keyboard-focused "Take the tour" keeps a real outline
      if (!device.isMobile) {
        await page.emulateMedia({ forcedColors: 'active' });
        await page.focus('#tour');
        await page.keyboard.press('ArrowUp');
        await page.keyboard.press('ArrowDown');
        assert.equal(await page.evaluate(() => document.activeElement.id), 'tour');
        assert.notEqual(await page.evaluate(() => getComputedStyle(document.getElementById('tour')).outlineStyle), 'none');
        await page.emulateMedia({ forcedColors: 'none' });
      }
      assert.deepEqual(await shownButHidden(page), [], 'nothing hidden shows in the open menu');
      await page.keyboard.press('Escape');

      // the bookmark card and library show the title with its accent, not the TeX for it
      if (!device.isMobile) {
        await page.click('#bookmark');
        await page.waitForSelector('#bookmark-pop-title');
        assert.equal(await page.textContent('#bookmark-pop-title'), 'A remark on Poincaré\'s lemma');
        await page.keyboard.press('Escape');
        await page.waitForSelector('#bookmark-pop', { state: 'hidden' });

        // Navigate, then Escape: focus goes back to the page without the browser's outline
        await page.click('#find');
        await page.waitForSelector('.find-input:focus');
        await page.keyboard.press('Escape');
        await page.waitForTimeout(200);
        const ring = await page.evaluate(() => {
          const a = document.activeElement;
          return { id: a.id, outline: getComputedStyle(a).outlineStyle };
        });
        assert.equal(ring.id, 'preview-pane');
        assert.equal(ring.outline, 'none');

        // forced colours drop box-shadow, so the focused paper keeps a real outline there
        await page.emulateMedia({ forcedColors: 'active' });
        assert.notEqual(await page.evaluate(() => getComputedStyle(document.getElementById('preview-pane')).outlineStyle), 'none');
        await page.emulateMedia({ forcedColors: 'none' });

        // a bookmark saved before the fix, with TeX in its stored title, reads right in My library
        await page.evaluate(() => {
          const list = JSON.parse(localStorage.getItem('texglass:library'));
          list.notes.push({ id: 'arxiv:2401.00002', kind: 'saved', anchor: { title: "Old notes on Poincar\\'e duality", arxiv: '2401.00002' }, created: '2026-01-01T00:00:00.000Z', updated: '2026-01-01T00:00:00.000Z' });
          list.notes.push({ id: 'arxiv:2401.00003', kind: 'saved', anchor: { title: 'Bounds for \\(x^{12}\\) after Poincar\\\'e', arxiv: '2401.00003' }, created: '2026-01-01T00:00:00.000Z', updated: '2026-01-01T00:00:00.000Z' });
          localStorage.setItem('texglass:library', JSON.stringify(list));
        });
        await page.click('#more');
        await page.click('#library-open');
        await page.waitForSelector('#library-list .library-item');
        const titles = await page.$$eval('#library-list .preprint-title', (els) => els.map((e) => e.textContent));
        assert.ok(titles.includes('Old notes on Poincaré duality'), titles.join(' | '));
        // math in \(…\) stays math: the exponent is 12, not 1 then 2
        const sup = await page.$$eval('#library-list .preprint-title', (els) => {
          const el = els.find((e) => /Bounds for/.test(e.textContent));
          return el && el.querySelector('.katex .msupsub')?.textContent;
        });
        assert.equal(sup, '12');
        assert.ok(titles.some((t) => /after Poincaré$/.test(t)), titles.join(' | '));
        await page.keyboard.press('Escape');
      }
      assert.deepEqual(errors, []);
      await ctx.close();
    }
  } finally {
    await browser.close();
  }
});
