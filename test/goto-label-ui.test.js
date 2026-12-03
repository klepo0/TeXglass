'use strict';
// Go to by \label key (src/find.js): typing a key, whole or in part, lists the
// theorem, equation or section it labels, and picking it jumps there. With the
// renderer's label table, and from the page alone (labels on theorems and the
// references). Runs in a real browser and is skipped where Playwright is not installed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const katex = require('katex');
const TeXglass = require('../src/texglass.js');

let chromium = null;
try { ({ chromium } = require('playwright')); } catch (e) { /* not installed */ }

const ROOT = path.join(__dirname, '..');
const renderMath = (tex, displayMode, macros) => katex.renderToString(tex, { displayMode, macros, throwOnError: false, strict: 'ignore' });

const DOC = String.raw`\documentclass{article}
\newtheorem{theorem}{Theorem}
\newtheorem{lemma}{Lemma}
\begin{document}
\section{Opening}\label{sec:open}
Some words.
\begin{lemma}\label{lem:widget} Widgets exist. \end{lemma}
\begin{align}
  a &= b \label{eq:first} \\
  c &= d \label{eq:second}
\end{align}
\section{Later}
\begin{theorem}[Big one]\label{thm:main} Every widget is blue. \end{theorem}
By Lemma~\ref{lem:widget}, \autoref{eq:second} and \hyperref[eq:first]{the first line}.
\begin{lemma}[Helper]\label{lem:helper} A helper. \end{lemma}
\begin{lemma}[Helpers galore]\label{lem:zz} Another. \end{lemma}
\end{document}`;

test('Go to finds theorems, equations and sections by their \\label keys', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const r = TeXglass.render(DOC, { renderMath });
    const css = fs.readFileSync(path.join(ROOT, 'styles.css'), 'utf8');
    const p = await browser.newPage({ viewport: { width: 900, height: 600 } });
    await p.setContent(`<style>${css}</style><section id="pane" style="height:100vh;overflow:auto"><article id="doc" class="document">${r.html}</article></section>`);
    await p.addScriptTag({ path: path.join(ROOT, 'src/find.js') });
    const results = (q, withTable) => p.evaluate(({ q, labels, withTable }) => {
      if (window.finder) window.finder.element.remove();
      window.finder = TeXglassFind.attach({ root: document.getElementById('doc'), scroller: document.getElementById('pane'), labels: withTable ? () => labels : undefined });
      window.finder.open('goto', q);
      return {
        names: window.finder.state().results,
        keys: Array.from(document.querySelectorAll('.goto-list li')).map((li) => (li.querySelector('.goto-key') || {}).textContent || ''),
      };
    }, { q, labels: r.labels, withTable });

    let got = await results('thm:main', true);
    assert.equal(got.names[0], 'Theorem 1');
    assert.equal(got.keys[0], 'thm:main');
    got = await results('widget', true);
    assert.ok(got.names.includes('Lemma 1'), got.names.join());
    got = await results('eq:sec', true);
    assert.deepEqual(got.names, ['Equation (2)']);
    got = await results('eq:', true);
    assert.deepEqual(got.names.slice(0, 2), ['Equation (1)', 'Equation (2)']);
    got = await results('sec:open', true);
    assert.equal(got.names[0], 'Section 1');
    // numbers and names still work, and labels come after them
    got = await results('Lemma 1', true);
    assert.equal(got.names[0], 'Lemma 1');

    // a name match keeps its place when the key also matches part of what was typed
    got = await results('helper', true);
    assert.equal(got.names[0], 'Lemma 2');
    assert.equal(got.keys[0], 'lem:helper');
    assert.equal(got.names[1], 'Lemma 3');

    // without the table: the theorem's own label and the referenced ones
    got = await results('thm:main', false);
    assert.equal(got.names[0], 'Theorem 1');
    // \autoref says "Equation 2", \hyperref says anything: the row comes from data-num
    got = await results('eq:second', false);
    assert.equal(got.names[0], 'Equation (2)');
    got = await results('eq:first', false);
    assert.equal(got.names[0], 'Equation (1)');
    got = await results('sec:open', false);
    assert.ok(!got.keys.includes('sec:open'));

    // picking it jumps there
    await results('thm:main', true);
    await p.keyboard.press('Enter');
    const seen = await p.evaluate(() => {
      const el = document.querySelector('[data-label="thm:main"]');
      const b = el.getBoundingClientRect();
      return b.top >= 0 && b.bottom <= innerHeight && !window.finder.isOpen();
    });
    assert.ok(seen);
  } finally {
    await browser.close();
  }
});
