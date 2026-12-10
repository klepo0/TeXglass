'use strict';
// "To scratch pad" in a hover preview: the referenced equation or theorem lands
// on the scratch pad as a card, on the page in view, opening the pad if needed,
// without hiding what the board already held.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

let chromium = null, devices = {};
try { ({ chromium, devices } = require('playwright')); } catch (e) { /* not installed */ }

const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };
const DOC = '\\documentclass{article}\n\\newtheorem{theorem}{Theorem}[section]\n\\begin{document}\n\\section{Start}\n' +
  '\\begin{equation}\\label{eq:a} \\int_0^1 g(x)\\,dx = \\frac{p}{q} \\end{equation}\n' +
  '\\begin{theorem}\\label{main} Every bounded $g$ satisfies $\\|g\\|_1 \\le 7$.\\end{theorem}\n' +
  'Some words in between.\n\\section{Later}\nBy Theorem~\\ref{main} and \\eqref{eq:a} we are done, unlike Section~\\ref{sec:x}.\n' +
  '\\section{Other}\\label{sec:x} Text.\n\\end{document}';

async function serve(page) {
  await page.route('http://texglass.test/**', (route) => {
    const p = new URL(route.request().url()).pathname.replace(/^\//, '') || 'index.html';
    const file = path.join(ROOT, p);
    if (p === 'sw.js' || !fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
    route.fulfill({ body: fs.readFileSync(file), contentType: TYPES[path.extname(p)] || 'application/octet-stream' });
  });
}
async function openDoc(page) {
  await page.goto('http://texglass.test/index.html');
  await page.waitForSelector('#preview h1, #preview h2, #preview .section');
  await page.setInputFiles('#file-input', { name: 'pad-preview.tex', mimeType: 'text/x-tex', buffer: Buffer.from(DOC) });
  await page.waitForFunction(() => document.querySelectorAll('#preview .theorem[data-label]').length === 1);
}
async function refHref(page, kind) {
  return page.evaluate((kind) => {
    const links = [...document.querySelectorAll('#preview a.ref')];
    const a = links.find((l) => {
      const t = document.getElementById(l.getAttribute('href').slice(1));
      return t && (kind === 'thm' ? t.closest('.theorem') : kind === 'eq' ? t.closest('.math-display') : /^H\d$/.test(t.tagName) || t.closest('h2, h3, .section'));
    });
    return a && a.getAttribute('href');
  }, kind);
}

test('desktop: hover a reference, To scratch pad opens the pad with the theorem and the equation as cards; kept board not hidden', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 1300, height: 850 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await serve(page);
    await openDoc(page);

    // a board already kept for this paper (one stroke), from an earlier visit
    await page.click('#scratch');
    const board = page.locator('.tg-sp-board');
    await board.waitFor();
    const bb = await board.boundingBox();
    await page.mouse.move(bb.x + 60, bb.y + 200);
    await page.mouse.down();
    for (let k = 1; k <= 8; k++) await page.mouse.move(bb.x + 60 + k * 10, bb.y + 200 + (k % 2) * 6);
    await page.mouse.up();
    await page.waitForTimeout(400);
    await page.click('#scratch'); // closed
    await page.reload();
    await page.waitForSelector('#preview .theorem[data-label]');
    assert.equal(await page.locator('.tg-sp:not([hidden])').count(), 0, 'pad closed after the reload');

    const thm = await refHref(page, 'thm');
    assert.ok(thm, 'a link to the theorem');
    await page.hover(`#preview a.ref[href="${thm}"]`);
    const btn = page.locator('#ref-popover:not([hidden]) .tg-ref-scratch');
    await btn.waitFor();
    assert.match(await btn.getAttribute('title'), /To scratch pad.*Theorem/);
    await btn.click();
    await page.waitForFunction(() => document.querySelectorAll('.tg-sp-card').length === 1);
    assert.equal(await page.locator('#ref-popover').isHidden(), true, 'the preview closed so the pad shows');
    assert.match(await page.locator('.tg-sp-card .tg-sp-title').first().textContent(), /Theorem 1\.1/);
    assert.ok(await page.locator('.tg-sp-card .katex').count() > 0, 'maths drawn on the card');
    assert.equal(await page.locator('.tg-sp-ink path').count(), 1, 'the stroke kept from before is still there');

    const eq = await refHref(page, 'eq');
    await page.mouse.move(5, 5);
    await page.hover(`#preview a[href="${eq}"]`);
    await page.locator('#ref-popover:not([hidden]) .tg-ref-scratch').click();
    await page.waitForFunction(() => document.querySelectorAll('.tg-sp-card').length === 2);
    assert.match(await page.locator('.tg-sp-card .tg-sp-title').nth(1).textContent(), /Equation|Formula/);

    // a section reference has no such button
    const sec = await refHref(page, 'sec');
    if (sec) {
      await page.mouse.move(5, 5);
      await page.hover(`#preview a[href="${sec}"]`);
      await page.locator('#ref-popover:not([hidden])').waitFor();
      assert.equal(await page.locator('#ref-popover .tg-ref-scratch').count(), 0);
    }
    // kept after a reload
    await page.waitForTimeout(400);
    await page.reload();
    await page.waitForSelector('#preview .theorem[data-label]');
    await page.click('#scratch');
    await page.waitForFunction(() => document.querySelectorAll('.tg-sp-card').length === 2 && document.querySelectorAll('.tg-sp-ink path').length === 1);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('iPad: tap a reference, the sheet\'s To scratch pad puts the theorem on the page in view', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const ipad = devices['iPad Pro 11 landscape'] || { viewport: { width: 1194, height: 834 }, hasTouch: true, isMobile: true };
    const context = await browser.newContext(ipad);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await serve(page);
    await openDoc(page);
    await page.tap('#scratch');
    await page.locator('.tg-sp-board').waitFor();
    await page.locator('[data-sp="add-page"]').tap();
    await page.waitForFunction(() => window.TeXglassViewer.scratch().pages().length === 2);
    const second = await page.evaluate(() => window.TeXglassViewer.scratch().page());

    const thm = await refHref(page, 'thm');
    await page.locator(`#preview a.ref[href="${thm}"]`).tap();
    const btn = page.locator('#ref-popover:not([hidden]) .tg-ref-scratch');
    await btn.waitFor();
    const size = await btn.boundingBox();
    assert.ok(size.width >= 36 && size.height >= 36, 'big enough for a finger');
    await btn.tap();
    await page.waitForFunction(() => document.querySelectorAll('.tg-sp-card').length === 1);
    const pg = await page.evaluate(() => window.TeXglassViewer.scratch().board().i[0].pg);
    assert.equal(pg, second, 'on the page in view');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

const { execFileSync } = require('child_process');
const os = require('os');
const hasZip = (() => { try { execFileSync('zip', ['-v'], { stdio: 'ignore' }); return true; } catch (e) { return false; } })();
// a 2×1 PNG
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEUlEQVR4nGP4z8DwHwyBDAAk/wX7NhAUGwAAAABJRU5ErkJggg==', 'base64');

test('a figure from a .zip keeps its picture on the board after a reload (no blob: URL kept)', { skip: (!chromium && 'Playwright is not installed') || (!hasZip && 'no zip command') }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-sp-fig-'));
  try {
    fs.mkdirSync(path.join(tmp, 'paper'));
    fs.writeFileSync(path.join(tmp, 'paper', 'main.tex'), '\\documentclass{article}\n\\usepackage{graphicx}\n\\begin{document}\n\\section{One}\n' +
      '\\begin{figure}\\includegraphics[width=3cm]{dot.png}\\caption{A dot.}\\label{fig:dot}\\end{figure}\n\\section{Two}\nSee Figure~\\ref{fig:dot}.\n\\end{document}\n');
    fs.writeFileSync(path.join(tmp, 'paper', 'dot.png'), PNG);
    execFileSync('zip', ['-qr', 'paper.zip', 'paper'], { cwd: tmp });
    const zip = path.join(tmp, 'paper.zip');
    const page = await browser.newPage({ viewport: { width: 1300, height: 850 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await serve(page);
    await page.goto('http://texglass.test/index.html');
    await page.waitForSelector('#preview .section');
    const openZip = async () => {
      await page.setInputFiles('#file-input', zip);
      await page.waitForFunction(() => { const im = document.querySelector('#preview figure img'); return im && im.complete && im.naturalWidth > 0; });
    };
    await openZip();
    assert.match(await page.getAttribute('#preview figure img', 'src'), /^blob:/, 'the paper shows it from a blob: URL');
    await page.hover('#preview a.ref[href]');
    await page.locator('#ref-popover:not([hidden]) .tg-ref-scratch').click();
    await page.waitForFunction(() => document.querySelectorAll('.tg-sp-card img').length === 1);
    assert.match(await page.getAttribute('.tg-sp-card img', 'src'), /^data:image\/png;base64,/);
    await page.waitForTimeout(400);
    await page.reload();
    await page.waitForSelector('#preview .section');
    await openZip();
    await page.click('#scratch');
    await page.waitForFunction(() => { const im = document.querySelector('.tg-sp-card img'); return im && im.complete; });
    assert.ok(await page.$eval('.tg-sp-card img', (im) => im.naturalWidth) > 0, 'the picture still draws');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('offline: a cited theorem kept from before gets its To scratch pad button and goes on the board', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const context = await browser.newContext({ viewport: { width: 1300, height: 850 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await serve(page);
    await page.goto('http://texglass.test/index.html');
    await page.waitForSelector('#preview .section');
    // a statement converted on an earlier visit, kept in the browser's own storage
    await page.evaluate(() => localStorage.setItem('texglass:cited-results', JSON.stringify({ v: 1, items: {
      '2401.00001|theorem 4.1': { h: '<div class="theorem"><span class="thm-head">Theorem 4.1.</span> Every finite <span class="kept-mark">widget</span> is round.</div>', n: 'Theorem 4.1', t: Date.now() },
    } })));
    await context.setOffline(true);
    const doc = '\\documentclass{article}\n\\begin{document}\n\\section{Uses}\nBy \\cite[Theorem 4.1]{w} we are done.\n' +
      '\\begin{thebibliography}{1}\n\\bibitem{w} A. Writer, Round widgets, arXiv:2401.00001.\n\\end{thebibliography}\n\\end{document}';
    await page.setInputFiles('#file-input', { name: 'cited-pad.tex', mimeType: 'text/x-tex', buffer: Buffer.from(doc) });
    await page.waitForSelector('#preview .cite a');
    await page.hover('#preview .cite a');
    await page.waitForSelector('#ref-popover:not([hidden]) .cited-result');
    const btn = page.locator('#ref-popover .cited-result .tg-ref-scratch');
    assert.equal(await btn.count(), 1, 'the kept statement has its button at once');
    assert.match(await btn.getAttribute('title'), /Theorem 4\.1 of arXiv:2401\.00001/);
    await btn.click();
    await page.waitForFunction(() => document.querySelectorAll('.tg-sp-card').length === 1);
    assert.match(await page.textContent('.tg-sp-card'), /Every finite widget is round/);
    assert.match(await page.textContent('.tg-sp-card .tg-sp-title'), /Theorem 4\.1 of arXiv:2401\.00001/);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('a figure whose picture is still being read goes on the page in view when the button was clicked', { skip: (!chromium && 'Playwright is not installed') || (!hasZip && 'no zip command') }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-sp-gate-'));
  try {
    fs.mkdirSync(path.join(tmp, 'paper'));
    fs.writeFileSync(path.join(tmp, 'paper', 'main.tex'), '\\documentclass{article}\n\\usepackage{graphicx}\n\\begin{document}\n\\section{One}\n' +
      '\\begin{figure}\\includegraphics[width=3cm]{dot.png}\\caption{A dot.}\\label{fig:dot}\\end{figure}\n\\section{Two}\nSee Figure~\\ref{fig:dot}.\n\\end{document}\n');
    fs.writeFileSync(path.join(tmp, 'paper', 'dot.png'), PNG);
    execFileSync('zip', ['-qr', 'paper.zip', 'paper'], { cwd: tmp });
    const page = await browser.newPage({ viewport: { width: 1300, height: 850 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await serve(page);
    await page.goto('http://texglass.test/index.html');
    await page.waitForSelector('#preview .section');
    await page.setInputFiles('#file-input', path.join(tmp, 'paper.zip'));
    await page.waitForFunction(() => { const im = document.querySelector('#preview figure img'); return im && im.complete && im.naturalWidth > 0; });
    await page.click('#scratch');
    await page.locator('[data-sp="add-page"]').click();
    await page.waitForFunction(() => window.TeXglassViewer.scratch().pages().length === 2);
    const [first, second] = await page.evaluate(() => window.TeXglassViewer.scratch().pages());
    await page.evaluate((id) => window.TeXglassViewer.scratch().goPage(id), first);
    assert.equal(await page.evaluate(() => window.TeXglassViewer.scratch().page()), first);
    // reading the figure's bytes waits until released
    await page.evaluate(() => {
      const real = window.fetch;
      let open;
      window.__gate = new Promise((res) => { open = res; });
      window.__release = () => open();
      window.fetch = async (u, ...rest) => { if (/^blob:/.test(String(u))) await window.__gate; return real(u, ...rest); };
    });
    await page.hover('#preview a.ref[href]');
    await page.locator('#ref-popover:not([hidden]) .tg-ref-scratch').click();
    await page.evaluate((id) => window.TeXglassViewer.scratch().goPage(id), second);
    await page.evaluate(() => window.__release());
    await page.waitForFunction(() => window.TeXglassViewer.scratch().board().i.length === 1);
    assert.equal(await page.evaluate(() => window.TeXglassViewer.scratch().board().i[0].pg), first, 'on page 1, in view at the click');
    assert.match(await page.evaluate(() => window.TeXglassViewer.scratch().board().i[0].h), /src="data:image\/png;base64,/);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
});
