'use strict';
// TikZ pictures drawn in a real browser: clips, hatching, pictures in nodes and
// fitting to the column. Skipped where Playwright and a browser are not installed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const TeXglass = require('../src/texglass.js');

let chromium = null;
try { ({ chromium } = require('playwright')); } catch (e) { /* not installed */ }

const ROOT = path.join(__dirname, '..');
// a 20×10 PNG
const PNG = 'data:image/png;base64,' + Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000140000000a0802000000' + '3b37e9b1' +
  '0000001549444154789c63fccf4003302109a08a1ab5000097ba1101df0bc4d40000000049454e44ae426082', 'hex').toString('base64');

test('tikz pictures: \\clip, patterns, pictures under the drawing, and wide pictures fit the column', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const { html } = TeXglass.render(String.raw`\begin{document}
\begin{tikzpicture}
\path (0,0) rectangle (4,3);
\begin{scope}
  \clip (0,0) rectangle (2,2);
  \node[overlay,anchor=south west] at (0,0) {\includegraphics[width=4cm]{a.png}};
  \draw[pattern=north east lines] (0,0) rectangle (3,3);
\end{scope}
\end{tikzpicture}

\begin{tikzpicture}\draw (0,0) -- (30,0);\end{tikzpicture}

\resizebox{\linewidth}{!}{\begin{tikzpicture}\draw (0,0) -- (2,1);\end{tikzpicture}}
\end{document}`, { renderMath: (s) => s, resolveImage: () => PNG });
    const page = await browser.newPage({ viewport: { width: 600, height: 800 } });
    await page.setContent(`<style>${fs.readFileSync(path.join(ROOT, 'styles.css'), 'utf8')}</style><article id="doc" style="width:500px">${html}</article>`);
    await page.addScriptTag({ path: path.join(ROOT, 'src/diagrams.js') });
    await page.waitForFunction(() => document.querySelectorAll('.tikz-svg').length === 3);
    const r = await page.evaluate(() => new Promise((done) => setTimeout(() => {
      const [a, b, c] = document.querySelectorAll('.tikz-wrap');
      const img = a.querySelector('img');
      const node = img.closest('.tikz-node');
      const box = (e) => { const q = e.getBoundingClientRect(); return [Math.round(q.width), Math.round(q.height)]; };
      done({
        clipPaths: a.querySelectorAll('clipPath').length,
        clipped: a.querySelectorAll('path[clip-path]').length,
        pattern: !!a.querySelector('pattern line') && /url\(#/.test(a.querySelector('path[clip-path]').getAttribute('style')),
        under: getComputedStyle(node).zIndex,
        nodeClip: node.style.clipPath,
        imgW: Math.round(img.getBoundingClientRect().width),
        em: parseFloat(getComputedStyle(a).fontSize),
        a: box(a), b: box(b), c: box(c),
      });
    }, 300)));
    assert.equal(r.clipPaths, 1);
    assert.equal(r.clipped, 2); // the hatching and the outline
    assert.ok(r.pattern, 'the rectangle is hatched');
    assert.equal(r.under, '-1');
    assert.match(r.nodeClip, /^inset\(/);
    assert.ok(Math.abs(r.imgW - 4 * 2.8453 * r.em) < 2, `the picture is 4cm wide (${r.imgW}px)`);
    // the overlay picture does not widen the drawing: 4cm and a margin
    assert.ok(r.a[0] < 4.2 * 2.8453 * r.em, `${r.a[0]}px`);
    assert.ok(r.b[0] <= 501, `a 30cm line is scaled to the 500px column (${r.b[0]}px)`);
    assert.ok(Math.abs(r.c[0] - 500) <= 1, `\\resizebox{\\linewidth} fills the column (${r.c[0]}px)`);
  } finally {
    await browser.close();
  }
});

test('picture: a figure put a little below the picture keeps its bottom edge', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    // as in \put(0cm,-0.1cm){…} under a picture as tall as the figure
    const { html } = TeXglass.render(String.raw`\begin{document}
\begin{picture}(6cm,1.5cm)
\put(0cm,-0.3cm){\includegraphics[width=6cm,height=1.5cm]{a.png}}
\put(2cm,0.5cm){label}
\end{picture}
\end{document}`, { renderMath: (s) => s, resolveImage: () => PNG });
    const page = await browser.newPage({ viewport: { width: 600, height: 800 } });
    await page.setContent(`<style>${fs.readFileSync(path.join(ROOT, 'styles.css'), 'utf8')}</style><article id="doc" style="width:500px">${html}</article>`);
    await page.addScriptTag({ path: path.join(ROOT, 'src/diagrams.js') });
    await page.waitForFunction(() => document.querySelectorAll('.tikz-svg').length === 1);
    const r = await page.evaluate(() => new Promise((done) => setTimeout(() => {
      const img = document.querySelector('.tikz-wrap img');
      const i = img.getBoundingClientRect();
      // the lowest edge still painted: inside every box that cuts what overflows it
      let bottom = i.bottom;
      for (let e = img.parentElement; e && e.id !== 'doc'; e = e.parentElement) {
        const s = getComputedStyle(e);
        if (s.overflow !== 'visible' || s.overflowY !== 'visible') bottom = Math.min(bottom, e.getBoundingClientRect().bottom);
        const inset = /^inset\(([-\d.]+)px ([-\d.]+)px ([-\d.]+)px/.exec(e.style.clipPath || '');
        if (inset) bottom = Math.min(bottom, e.getBoundingClientRect().bottom - parseFloat(inset[3]));
      }
      done({ img: i.bottom, shown: bottom, h: i.height });
    }, 300)));
    assert.ok(r.h > 10, `the figure is drawn (${r.h}px tall)`);
    assert.ok(r.shown >= r.img - 1, `the bottom edge shows: figure ends at ${r.img}, painted to ${r.shown}`);
  } finally {
    await browser.close();
  }
});

test('a quarter-turned node is placed by its own anchors (rotate=90,anchor=south sits left of the point)', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const { html } = TeXglass.render(String.raw`\begin{document}
\begin{tikzpicture}
\draw (0,0) -- (0,4);
\coordinate (p) at (0,2);
\node[rotate=90,anchor=south] at (p) {a long label};
\end{tikzpicture}

\begin{tikzpicture}[font=\tiny]
\node[inner sep=0] at (0,0) {\includegraphics[width=4cm,height=1cm]{a.png}};
\end{tikzpicture}
\end{document}`, { renderMath: (s) => s, resolveImage: () => PNG });
    const page = await browser.newPage({ viewport: { width: 600, height: 800 } });
    await page.setContent(`<style>${fs.readFileSync(path.join(ROOT, 'styles.css'), 'utf8')}</style><article id="doc" style="width:500px">${html}</article>`);
    await page.addScriptTag({ path: path.join(ROOT, 'src/diagrams.js') });
    await page.waitForFunction(() => document.querySelectorAll('.tikz-svg').length === 2);
    const r = await page.evaluate(() => new Promise((done) => setTimeout(() => {
      const line = document.querySelector('.tikz-svg path').getBoundingClientRect();
      const label = document.querySelector('.tikz-node').getBoundingClientRect();
      const img = document.querySelectorAll('.tikz-wrap')[1].querySelector('img').getBoundingClientRect();
      done({ imgW: img.width, imgH: img.height, lineX: line.left + line.width / 2, lineMid: line.top + line.height / 2, right: label.right, mid: label.top + label.height / 2, tall: label.height > label.width });
    }, 300)));
    assert.ok(r.tall, 'the label runs upwards');
    // width and height both follow the picture, not the tiny node font: 4cm by 1cm
    assert.ok(Math.abs(r.imgW / r.imgH - 4) < 0.1, `image ${r.imgW}x${r.imgH}`);
    assert.ok(r.imgW > 120, `image ${r.imgW} px wide`);
    assert.ok(Math.abs(r.right - r.lineX) < 4, `label's right edge ${r.right} at the line ${r.lineX}`);
    assert.ok(Math.abs(r.mid - r.lineMid) < 4, `label centred on the point: ${r.mid} vs ${r.lineMid}`);
  } finally {
    await browser.close();
  }
});

test('opacity: paths get stroke-/fill-opacity, arrow tips fade with the line, nodes with their text', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const { html } = TeXglass.render(String.raw`\begin{document}
\begin{tikzpicture}
\filldraw[fill=red, fill opacity=0.5, draw opacity=0.2] (0,0) rectangle (1,1);
\draw[->, opacity=0.3] (0,0) -- (2,0);
\node[draw, fill=blue, fill opacity=0.4, text opacity=0.7] at (3,0) {A};
\end{tikzpicture}
\end{document}`, { renderMath: (s) => s });
    const page = await browser.newPage({ viewport: { width: 600, height: 800 } });
    await page.setContent(`<style>${fs.readFileSync(path.join(ROOT, 'styles.css'), 'utf8')}</style><article id="doc" style="width:500px">${html}</article>`);
    await page.addScriptTag({ path: path.join(ROOT, 'src/diagrams.js') });
    await page.waitForFunction(() => document.querySelectorAll('.tikz-svg').length === 1);
    const r = await page.evaluate(() => new Promise((done) => setTimeout(() => {
      const cs = (e) => getComputedStyle(e);
      const paths = [...document.querySelectorAll('.tikz-svg > path')];
      const rect = document.querySelector('.tikz-svg > rect');
      done({
        square: [cs(paths[0]).strokeOpacity, cs(paths[0]).fillOpacity],
        line: [cs(paths[1]).strokeOpacity, cs(paths[1]).fillOpacity],
        tips: paths.slice(2).map((p) => cs(p).opacity),
        box: rect && [cs(rect).strokeOpacity, cs(rect).fillOpacity],
        text: cs(document.querySelector('.tikz-node')).opacity,
      });
    }, 300)));
    assert.deepEqual(r.square, ['0.2', '0.5']);
    assert.deepEqual(r.line, ['0.3', '0.3']);
    assert.ok(r.tips.length && r.tips.every((o) => o === '0.3'), `tips ${r.tips}`);
    assert.deepEqual(r.box, ['1', '0.4']);
    assert.equal(r.text, '0.7');
  } finally {
    await browser.close();
  }
});
