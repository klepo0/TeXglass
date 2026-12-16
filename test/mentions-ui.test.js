'use strict';
// Where a reference is cited: resting on a number in the reference list lists
// every citation of it (where it is, the words around it), a click on a line
// jumps there, and a citation's own preview lists the other places. Skipped
// where Playwright and a browser are not installed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

let chromium = null;
try { ({ chromium } = require('playwright')); } catch (e) { /* not installed */ }

const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json' };

const DOC = String.raw`\documentclass{article}
\newtheorem{theorem}{Theorem}
\begin{document}
\begin{abstract}We extend the results of \cite{alpha}.\end{abstract}
\section{Introduction}
Widgets were first studied long ago. The first bound on widgets was proved in \cite{alpha,beta} using a clever trick with $x^2 + y^2$ and much more text that goes on for a while after the citation.
\section{Main result}
\begin{theorem}\label{main}By \cite[Theorem 2]{alpha}, every widget is round.\end{theorem}
\begin{proof}This follows from \cite{beta}.\end{proof}
\begin{thebibliography}{9}
\bibitem{alpha} A. Author, On widgets.
\bibitem{beta} B. Author, More widgets.
\bibitem{gamma} C. Author, Never cited.
\end{thebibliography}
\end{document}`;

test('mentions: lines for each citation of a reference', () => {
  const M = require('../src/mentions.js');
  assert.equal(typeof M.note, 'function');
  assert.equal(M.ANCHOR, '.bibliography li > .bib-label');
});

test('resting on a reference number lists where it is cited, and a click jumps there', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
    await page.route('http://texglass.test/**', (route) => {
      const p = new URL(route.request().url()).pathname.replace(/^\//, '') || 'index.html';
      const file = path.join(ROOT, p);
      if (p === 'sw.js' || !fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
      route.fulfill({ body: fs.readFileSync(file), contentType: TYPES[path.extname(p)] || 'application/octet-stream' });
    });
    await page.addInitScript(() => { try { localStorage.setItem('texglass:feature-citeLookup', '0'); } catch (e) { /* */ } });
    await page.goto('http://texglass.test/index.html');
    await page.waitForSelector('#preview h1, #preview h2, #preview .section');
    await page.evaluate((doc) => window.TeXglassViewer.reshow(doc), DOC);
    await page.waitForSelector('#preview .bibliography li');

    const label = '#preview .bibliography li:first-child > .bib-label';
    await page.locator(label).scrollIntoViewIfNeeded();
    await page.hover(label);
    await page.waitForSelector('#ref-popover:not([hidden]) .tg-mentions');
    const pop = await page.evaluate(() => {
      const box = document.querySelector('#ref-popover .tg-mentions');
      return {
        head: box.querySelector('.tg-mentions-head').textContent,
        where: Array.from(box.querySelectorAll('.tg-mention-where')).map((e) => e.textContent),
        text: Array.from(box.querySelectorAll('.tg-mention-text')).map((e) => e.textContent),
        marks: box.querySelectorAll('mark').length,
        ids: box.querySelectorAll('[id]').length,
        hrefs: box.querySelectorAll('a[href]').length,
      };
    });
    assert.equal(pop.head, 'Cited 3 times');
    assert.deepEqual(pop.where, ['Abstract', '§1 Introduction', '§2 Main result · Theorem 1']);
    assert.equal(pop.marks, 3);
    assert.equal(pop.ids, 0);
    assert.equal(pop.hrefs, 0);
    // the sentence the citation is in, not the one before; cut after it
    assert.match(pop.text[1], /^The first bound on widgets was proved in \[1, 2\]/);
    assert.doesNotMatch(pop.text[1], /long ago/);
    assert.match(pop.text[1], /…$/);
    assert.match(pop.text[2], /\[1, Theorem 2\]/);

    // a click on the theorem's line jumps to that citation
    await page.click('#ref-popover .tg-mention >> nth=2');
    await page.waitForSelector('#ref-popover', { state: 'hidden' });
    await page.waitForFunction(() => document.querySelector('#preview .theorem .cite.flash'));
    const inView = await page.evaluate(() => {
      const r = document.querySelector('#preview .theorem .cite').getBoundingClientRect();
      return r.top >= 0 && r.bottom <= window.innerHeight;
    });
    assert.ok(inView, 'the citation is on screen');

    // a reference nobody cites says so
    await page.locator('#preview .bibliography li:nth-child(3) > .bib-label').scrollIntoViewIfNeeded();
    await page.hover('#preview .bibliography li:nth-child(3) > .bib-label');
    await page.waitForFunction(() => /Not cited/.test(document.querySelector('#ref-popover:not([hidden]) .tg-mentions-head')?.textContent || ''));

    // a citation's preview lists the other places citing the same reference
    await page.mouse.move(5, 650);
    await page.waitForSelector('#ref-popover', { state: 'hidden' });
    const proofCite = '#preview .proof .cite a';
    await page.locator(proofCite).scrollIntoViewIfNeeded();
    await page.hover(proofCite);
    await page.waitForSelector('#ref-popover:not([hidden]) .tg-mentions');
    const also = await page.evaluate(() => {
      const box = document.querySelector('#ref-popover .tg-mentions');
      return { head: box.querySelector('.tg-mentions-head').textContent, n: box.querySelectorAll('.tg-mention').length, entry: !!document.querySelector('#ref-popover .bib-body') };
    });
    assert.equal(also.entry, true, 'the entry is still shown');
    assert.equal(also.head, 'Also cited once more');
    assert.equal(also.n, 1);
  } finally {
    await browser.close();
  }
});
