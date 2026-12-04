'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { inflateRawSync } = require('node:zlib');

let chromium;
try { ({ chromium } = require('playwright')); } catch (e) { /* optional */ }

const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2' };
const DOC = String.raw`\documentclass{article}
\newtheorem{lemma}{Lemma}
\begin{document}
\section{Examples}
\begin{lemma}\label{chosen} The selected example.\end{lemma}
\begin{lemma}\label{other} The separate example.\end{lemma}
\end{document}`;

function epubText(data) {
  const chapters = [];
  for (let p = 0; data.readUInt32LE(p) === 0x04034b50;) {
    const method = data.readUInt16LE(p + 8);
    const size = data.readUInt32LE(p + 18);
    const nameEnd = p + 30 + data.readUInt16LE(p + 26);
    const offset = nameEnd + data.readUInt16LE(p + 28);
    if (data.toString('utf8', p + 30, nameEnd).endsWith('.xhtml')) {
      const bytes = data.subarray(offset, offset + size);
      chapters.push((method === 8 ? inflateRawSync(bytes) : bytes).toString('utf8'));
    }
    p = offset + size;
  }
  return chapters.join('\n');
}

test('the whole-paper exports stay whole while reading a one-result pin set', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, acceptDownloads: true });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('http://texglass.test/**', (route) => {
      const name = new URL(route.request().url()).pathname.slice(1) || 'index.html';
      const file = path.join(ROOT, name);
      if (!fs.existsSync(file) || name === 'sw.js') return route.fulfill({ status: 404, body: '' });
      return route.fulfill({ body: fs.readFileSync(file), contentType: TYPES[path.extname(file)] || 'application/octet-stream' });
    });
    await page.goto('http://texglass.test/');
    await page.waitForSelector('#preview h1, #preview h2');
    await page.setInputFiles('#file-input', { name: 'examples.tex', mimeType: 'text/x-tex', buffer: Buffer.from(DOC) });
    await page.locator('#preview [data-label="other"]').waitFor();
    await page.evaluate(() => {
      const graph = window.TeXglassViewer.insight();
      graph.addPins([['label:chosen', 'self']]);
      graph.setPinNote('label:chosen', 'Important for revision.');
      graph.saveView('Revision');
    });
    await page.locator('#pins').tap();
    await page.locator('.side-pins [data-pins-page="sets"]').tap();
    await page.locator('.side-pins [data-pins-open="Revision"]').tap();
    await page.locator('.side-pins [data-pins-act="read-set"]').tap();

    const other = page.locator('#preview [data-label="other"]');
    await other.waitFor({ state: 'hidden' });
    const download = async (button) => {
      const [file] = await Promise.all([page.waitForEvent('download'), button.tap()]);
      return { name: file.suggestedFilename(), bytes: fs.readFileSync(await file.path()) };
    };
    await page.locator('#more').tap();
    const group = page.getByRole('group', { name: 'Present & export' });
    const formats = group.getByRole('menuitem', { name: 'Export as…' });
    await formats.tap();
    const full = await download(group.getByRole('menuitem', { name: 'Full paper as EPUB' }));
    assert.match(epubText(full.bytes), /The selected example/);
    assert.match(epubText(full.bytes), /The separate example/);
    assert.doesNotMatch(epubText(full.bytes), /Important for revision/);

    await page.locator('#more').tap();
    assert.equal(await formats.getAttribute('aria-expanded'), 'false');
    await formats.tap();
    const html = await download(group.getByRole('menuitem', { name: 'Full paper as HTML', exact: true }));
    assert.match(html.bytes.toString(), /The selected example/);
    assert.match(html.bytes.toString(), /The separate example/);

    const out = page.locator('.pick-bar').getByRole('button', { name: /Export handout/ });
    await out.tap();
    const handout = await download(page.locator('.pick-bar').getByRole('menuitem', { name: 'Handout as EPUB' }));
    assert.match(handout.name, /-handout\.epub$/);
    assert.match(epubText(handout.bytes), /The selected example/);
    assert.match(epubText(handout.bytes), /Important for revision/);
    assert.doesNotMatch(epubText(handout.bytes), /The separate example/);
    assert.equal(await out.evaluate((el) => el === el.ownerDocument.activeElement), true);

    // Inspect print CSS at the moment the real menu handler calls print.
    await page.evaluate(() => {
      window.print = () => {
        const preview = document.getElementById('preview');
        const visible = (el) => !!el?.getClientRects().length;
        window.printed = {
          chosen: visible(preview.querySelector('[data-label="chosen"]')),
          other: visible(preview.querySelector('[data-label="other"]')),
          memo: visible(preview.querySelector('.pick-memo')),
          handout: preview.querySelector('.pick-handout')?.textContent || '',
        };
        window.dispatchEvent(new Event('afterprint'));
      };
    });
    await page.emulateMedia({ media: 'print' });
    await page.evaluate(() => document.getElementById('print').click());
    assert.deepEqual(await page.evaluate(() => window.printed), { chosen: true, other: true, memo: false, handout: '' });
    await page.evaluate(() => {
      delete window.printed;
      document.querySelector('.pick-bar [data-act="print"]').click();
    });
    await page.waitForFunction(() => window.printed);
    const printed = await page.evaluate(() => window.printed);
    assert.match(printed.handout, /The selected example/);
    assert.doesNotMatch(printed.handout, /The separate example/);
    await page.emulateMedia({ media: 'screen' });
    assert.equal(await other.isVisible(), false, 'export and print did not leave the pin set');
    assert.match(await page.locator('.pick-bar .uses-what').textContent(), /Revision/);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
