'use strict';
// Fixes from an audit of the map and the notation index (src/insight.js):
// a proof of a cited result is no result's proof here; names and notes with
// formulas read as on the page; ranges of results ("Lemmas 2.1–2.3") name each
// one; a proof far from its result (in an appendix) is named after its result;
// and Ctrl+Z still undoes after Hide from map redraws the side panel's map.
// The page parts are skipped where Playwright and a browser are not installed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const Insight = require('../src/insight.js');

let chromium = null;
try { ({ chromium } = require('playwright')); } catch (e) { /* not installed */ }

const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json' };

test('a range of results names every result in it', () => {
  const byNumber = new Map(['2.1', '2.2', '2.3', '2.4', '3'].map((n) => [n, { name: 'Lemma ' + n }]));
  const found = (text) => Insight.mentionsIn(text, byNumber, () => null).map((m) => m.node.name);
  assert.deepEqual(found('By Lemmas 2.1–2.3 we are done.'), ['Lemma 2.1', 'Lemma 2.2', 'Lemma 2.3']);
  assert.deepEqual(found('By Lemmas 2.2-2.4.'), ['Lemma 2.2', 'Lemma 2.3', 'Lemma 2.4']);
  // ends of different shapes: just the ends
  assert.deepEqual(found('By Lemmas 2.1–3.'), ['Lemma 2.1', 'Lemma 3']);
  // padded numbers keep their spelling
  const padded = new Map(['2.01', '2.02', '2.03', '2.1'].map((n) => [n, { name: 'Lemma ' + n }]));
  assert.deepEqual(Insight.mentionsIn('By Lemmas 2.01–2.03.', padded, () => null).map((m) => m.node.name), ['Lemma 2.01', 'Lemma 2.02', 'Lemma 2.03']);
  const why = Insight.mentionsIn('By Lemmas 2.1–2.3 we are done.', byNumber, () => null).map((m) => m.why);
  assert.deepEqual(why, ['Lemmas 2.1–2.3', 'Lemmas 2.1–2.3', 'Lemmas 2.1–2.3']);
});

const DOC = String.raw`\documentclass{article}
\usepackage{amsthm}
\newtheorem{theorem}{Theorem}[section]
\newtheorem{lemma}[theorem]{Lemma}
\begin{document}
\section{Tools}
\begin{lemma}[$L^2$ bound]\label{l2} Small things are small. \end{lemma}
\begin{lemma}\label{aux} Another tool, by Lemma~\ref{l2}. \end{lemma}
\section{The \texorpdfstring{$\beta$}{beta} case}
Let $\beta$ denote the weight.
\begin{theorem}\label{main} The main result. \end{theorem}
\begin{proof}[Proof of {\cite[Theorem 2.1]{other}}]
We reprove the cited theorem with Lemma~\ref{aux}.
\end{proof}
\begin{lemma}\label{credited} A lemma proved as elsewhere. \end{lemma}
\begin{proof}[Proof (following \cite{other})]
As there, with Lemma~\ref{l2}.
\end{proof}
\begin{lemma}\label{credited2} Another lemma proved as elsewhere. \end{lemma}
\begin{proof}[Proof (following {\cite[Theorem 2.1]{other}})]
As there, with Lemma~\ref{l2}.
\end{proof}
\begin{theorem}\label{late} A result proved at the end, with Lemma~\ref{aux}. \end{theorem}
\appendix
\section{Proofs}
\begin{proof}[Proof of Theorem~\ref{late}]
Let $\kappa_0 := 1/2$. By Theorem~\ref{main}, since $\kappa_0 < 1$.
\end{proof}
\begin{thebibliography}{9}
\bibitem{other} A. Writer, Another paper, 2020.
\end{thebibliography}
\end{document}`;

test('the map and the notation read proofs, notes and section names as on the page', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const context = await browser.newContext({ viewport: { width: 1300, height: 900 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('http://texglass.test/**', (route) => {
      const p = new URL(route.request().url()).pathname.replace(/^\//, '') || 'index.html';
      const file = path.join(ROOT, p);
      if (p === 'sw.js' || !fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
      route.fulfill({ body: fs.readFileSync(file), contentType: TYPES[path.extname(p)] || 'application/octet-stream' });
    });
    await page.goto('http://texglass.test/index.html');
    await page.waitForSelector('#preview h1, #preview h2, #preview .section');
    await page.setInputFiles('#file-input', { name: 'audit.tex', mimeType: 'text/x-tex', buffer: Buffer.from(DOC) });
    await page.waitForFunction(() => document.querySelectorAll('#preview .theorem').length >= 4);

    const graph = await page.evaluate(() => {
      const g = window.TeXglassViewer.insight().graph();
      return Object.fromEntries(g.nodes.map((n) => [n.name, { note: n.note, key: n.key, proofs: n.proofs.length, uses: [...n.uses].map((m) => m.name) }]));
    });
    // "Proof of [1, Theorem 2.1]" proves the cited paper's theorem, not this paper's Theorem 2.1
    assert.equal(graph['Theorem 2.1'].proofs, 0);
    assert.deepEqual(graph['Theorem 2.1'].uses, []);
    // a note with a formula reads as on the page, not with KaTeX's hidden TeX
    // a proof that only credits a source stays the proof of the result before it
    assert.equal(graph['Lemma 2.2'].proofs, 1);
    assert.deepEqual(graph['Lemma 2.2'].uses, ['Lemma 1.1']);
    // also when the credited source names a result
    assert.equal(graph['Lemma 2.3'].proofs, 1);
    assert.deepEqual(graph['Lemma 2.3'].uses, ['Lemma 1.1']);
    assert.equal(graph['Lemma 1.1'].note, 'L2 bound');
    assert.equal(graph['Lemma 1.1'].key, 'label:l2');
    assert.deepEqual(graph['Theorem 2.4'].uses, ['Lemma 1.2', 'Theorem 2.1']);

    // Notation: the section with a formula in its title, and the appendix proof named after its result
    await page.evaluate(() => { if (document.getElementById('toc-pane').hidden) document.getElementById('toc-toggle').click(); });
    await page.click('[data-side-tab="notation"]');
    await page.waitForSelector('#toc-pane [data-go]');
    const wheres = await page.evaluate(() => Array.from(document.querySelectorAll('#toc-pane [data-go]')).map((a) => a.textContent));
    assert.ok(wheres.includes('§2 The β case'), wheres.join(' | '));
    assert.ok(!wheres.some((w) => /\\beta/.test(w)), wheres.join(' | '));
    const kappa = page.locator('#preview .proof .math[data-tex$="< 1"]');
    await kappa.scrollIntoViewIfNeeded();
    await kappa.hover();
    await page.waitForFunction(() => /Proof of/.test((document.querySelector('.insight-popover') || {}).textContent || ''));
    const pop = await page.evaluate(() => document.querySelector('.insight-popover').textContent.replace(/\s+/g, ' '));
    assert.match(pop, /Defined in Proof of Theorem 2\.4/);

    // Map: Hide from map redraws the map; Ctrl+Z right after brings the result back
    await page.mouse.move(5, 5);
    await page.click('[data-side-tab="deps"]');
    const count = () => page.locator('#toc-pane .dep-node').count();
    const before = await count();
    await page.locator('#toc-pane .dep-node', { hasText: 'Lemma 1.1' }).click();
    await page.click('#toc-pane [data-mhide="1"]');
    await page.waitForFunction((n) => document.querySelectorAll('#toc-pane .dep-node').length < n, before);
    assert.ok(await page.evaluate(() => document.activeElement.matches('#toc-pane [data-undo]')), 'focus goes to Undo');
    await page.keyboard.press('Control+z');
    await page.waitForFunction((n) => document.querySelectorAll('#toc-pane .dep-node').length === n, before);

    // × on one of two links: focus goes to Undo, never to the × of the other link
    await page.locator('#toc-pane .dep-node', { hasText: 'Lemma 1.2' }).click();
    await page.click('#toc-pane [data-link-edit]');
    const xs = await page.locator('#toc-pane [data-unlink]').count();
    assert.ok(xs >= 2, 'Lemma 1.2 has two links to take away');
    await page.locator('#toc-pane [data-unlink]').first().click();
    await page.waitForFunction((n) => document.querySelectorAll('#toc-pane [data-unlink]').length === n - 1, xs);
    assert.ok(await page.evaluate(() => document.activeElement.matches('#toc-pane [data-undo]')), 'focus goes to Undo');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
