'use strict';
// The preview and the editor stay in step while you edit: the preview lands on
// the editor's line even though blocks off screen only take their real height
// once scrolled to, and a re-render (as you type) does not scroll the editor.
// The webview runs in Chromium with a stand-in for the VS Code API; skipped
// without Playwright or a browser.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

let playwright = null;
try { playwright = require('playwright'); } catch (e) { /* not installed */ }

const root = path.join(__dirname, '..');

/** The webview page from extension.js html(), with file:// URLs and a recording acquireVsCodeApi. */
function webviewPage() {
  const ext = fs.readFileSync(path.join(root, 'extension.js'), 'utf8');
  let html = ext.slice(ext.indexOf('return `<!doctype html>') + 8);
  html = html.slice(0, html.indexOf('</html>`') + 7);
  const file = (args) => 'file://' + path.join(root, ...args.split(',').map((s) => s.trim().replace(/^'|'$/g, '')));
  html = html
    .replace(/\$\{res\(([^)]*)\)\}/g, (_, a) => file(a))
    .replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, '')
    .replace(/\$\{INK_FILTERS\}/, '')
    .replace(/\$\{nonce\}/g, 'n')
    .replace(/\$\{look\.(\w+)\}/g, '')
    .replace(/<body[^>]*>/, '<body><script>window.__sent=[];window.acquireVsCodeApi=()=>({postMessage:(m)=>window.__sent.push(m),getState:()=>window.__state,setState:(s)=>{window.__state=s;}});</script>');
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tg-sync-')), 'preview.html');
  fs.writeFileSync(out, html);
  return out;
}

/** A 'render' message for `text`, as Preview.render in extension.js sends it (one file). */
function renderMessage(text) {
  const { convert } = require('../convert.js');
  const r = convert({ text });
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1);
  const lineOf = (o) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= o) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  const lines = r.blocks.map((h) => {
    const m = /^<div class="src-block" data-s="(\d+)" data-e="(\d+)">/.exec(h);
    if (!m) return null;
    const a = lineOf(Number(m[1]));
    return [a, Math.max(a, lineOf(Math.max(Number(m[1]), Number(m[2]) - 1))), 0];
  });
  return { type: 'render', blocks: r.blocks, lines, toc: r.toc, labels: r.labels, warnings: r.warnings, defs: r.defs, files: ['paper.tex'] };
}

// Made-up paper: numbered paragraphs of two source lines each, some sections and equations.
const paragraph = (k, extra) => `Paragraph ${k}: ${'words and more words that fill a line of text '.repeat(3)}${extra || ''}\nwith a second source line and $x_${k}^2 + y = ${k}$.`;
const paper = (extra = {}) => `\\documentclass{article}\n\\begin{document}\n${Array.from({ length: 80 }, (_, k) =>
  (k % 10 === 0 ? `\\section{Part ${k}}\n\n` : '')
  + (k % 7 === 3 ? `\\begin{equation}\n\\int_0^${k} f(t)\\,dt = ${k}\n\\end{equation}\n\n` : '')
  + paragraph(k, extra[k])).join('\n\n')}\n\\end{document}\n`;

/** The source line at the top of the preview, from the block there and how far down it is. */
async function lineAtTop(page, message) {
  const at = await page.evaluate(() => {
    const pane = document.getElementById('preview-pane');
    const y = pane.getBoundingClientRect().top + 8;
    const blocks = Array.from(document.querySelectorAll('#preview > .src-block'));
    const i = blocks.findIndex((b) => b.getBoundingClientRect().bottom > y);
    const r = blocks[i].getBoundingClientRect();
    return { i, t: (y - r.top) / r.height };
  });
  const range = message.lines.filter(Boolean)[at.i];
  return range[0] + at.t * (range[1] - range[0] + 1);
}

async function launch(t) {
  const tries = [{}];
  if (process.env.CHROMIUM_PATH) tries.push({ executablePath: process.env.CHROMIUM_PATH });
  for (const options of tries) {
    try {
      return await playwright.chromium.launch(options);
    } catch (e) { /* the next */ }
  }
  t.skip('no browser');
  return null;
}

test('scrolling with the editor lands on its line, and edits do not scroll the editor', { skip: !playwright && 'Playwright is not installed' }, async (t) => {
  const browser = await launch(t);
  if (!browser) return;
  const file = webviewPage();
  try {
    const page = await browser.newPage({ viewport: { width: 700, height: 700 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto('file://' + file);
    await page.waitForFunction(() => window.__sent.some((m) => m.type === 'ready'));
    const post = (m) => page.evaluate((msg) => window.postMessage(msg, '*'), m);
    await post({ type: 'doc', uri: 'file:///paper.tex' });
    let text = paper();
    let message = renderMessage(text);
    await post(message);
    await page.waitForTimeout(300);

    // The editor's top line is the second line of paragraph 40, far down: the
    // blocks on the way are at their estimated height until scrolled to.
    const top = text.split('\n').findIndex((l) => l.startsWith('Paragraph 40:')) + 1;
    await post({ type: 'scroll-to', line: top, file: 0 });
    await page.waitForTimeout(400);
    const landed = await lineAtTop(page, message);
    assert.ok(Math.abs(landed - top) < 0.5, `the preview shows line ${top} at the top (it shows ${landed.toFixed(1)})`);

    // Typing in paragraphs 38 and 40: each keystroke re-renders. The blocks
    // above grow, and the preview must not send the editor elsewhere.
    await page.evaluate(() => { window.__sent.length = 0; });
    const edits = {};
    for (let i = 0; i < 20; i++) {
      edits[38] = 'more words '.repeat(i * 2);
      edits[40] = 'typed '.repeat(i * 3);
      text = paper(edits);
      message = renderMessage(text);
      await post(message);
      // the extension sends the editor's place again once the new version is drawn (followEditor)
      await post({ type: 'scroll-to', line: top, file: 0 });
      await page.waitForTimeout(60);
    }
    await page.waitForTimeout(500);
    const scrolls = await page.evaluate(() => window.__sent.filter((m) => m.type === 'scroll').length);
    assert.equal(scrolls, 0, 'redrawing does not scroll the editor');
    const after = await lineAtTop(page, message);
    assert.ok(Math.abs(after - top) < 0.5, `still line ${top} at the top after the edits (it shows ${after.toFixed(1)})`);

    // A re-render on its own (no scroll-to after it) does not scroll the editor either.
    await page.evaluate(() => { window.__sent.length = 0; });
    edits[39] = 'and a longer paragraph just above the top '.repeat(6);
    await post(renderMessage(paper(edits)));
    await page.waitForTimeout(500);
    assert.equal(await page.evaluate(() => window.__sent.filter((m) => m.type === 'scroll').length), 0, 'a re-render alone does not scroll the editor');

    // A click (or a key) that does not scroll is not the reader scrolling: a
    // redraw or the editor's scroll right after it must not move the editor.
    await page.evaluate(() => { window.__sent.length = 0; });
    await page.mouse.click(300, 300);
    await page.keyboard.press('Shift');
    edits[39] = 'a click and then the paragraph above grows '.repeat(8);
    await post(renderMessage(paper(edits)));
    await page.waitForTimeout(100);
    await post({ type: 'scroll-to', line: top + 3, file: 0 });
    await page.waitForTimeout(500);
    assert.deepEqual(await page.evaluate(() => window.__sent.filter((m) => m.type === 'scroll' && m.user)), [], 'a click is not a scroll by the reader');
    // and a scroll made by the page itself, even right after a click, is not one either
    await page.mouse.click(300, 300);
    await page.evaluate(() => { document.getElementById('preview-pane').scrollTop += 300; });
    await page.waitForTimeout(300);
    assert.deepEqual(await page.evaluate(() => window.__sent.filter((m) => m.type === 'scroll' && m.user)), [], 'a scroll by the page after a click is not the reader\'s');

    // Ctrl + wheel zooms: not the reader scrolling either, so a scroll by the
    // page (or the zoom keeping its place) and a redraw right after stay quiet.
    await page.evaluate(() => { window.__sent.length = 0; });
    await page.mouse.move(350, 350);
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, -100);
    await page.keyboard.up('Control');
    await page.evaluate(() => { document.getElementById('preview-pane').scrollTop += 300; });
    edits[39] = 'zoomed and then the paragraph above grows again '.repeat(8);
    await post(renderMessage(paper(edits)));
    await page.waitForTimeout(500);
    assert.deepEqual(await page.evaluate(() => window.__sent.filter((m) => m.type === 'scroll' && m.user)), [], 'Ctrl + wheel is not a scroll by the reader');
    await page.keyboard.press('Control+0'); // zoom back to 100%
    await page.waitForTimeout(200);

    // Scrolling the preview yourself still moves the editor, even right after
    // a redraw, and says it was the reader (so the extension lets it through).
    await page.evaluate(() => { window.__sent.length = 0; });
    edits[41] = 'one more edit ';
    await post(renderMessage(paper(edits)));
    await page.mouse.move(350, 350);
    await page.mouse.wheel(0, 400);
    await page.waitForTimeout(300);
    const mine = await page.evaluate(() => window.__sent.filter((m) => m.type === 'scroll'));
    assert.ok(mine.length > 0, 'scrolling the preview moves the editor');
    assert.ok(mine.every((m) => m.user === true), 'as the reader\'s scroll');
    // the scroll keys count too
    await page.evaluate(() => { window.__sent.length = 0; document.getElementById('preview-pane').tabIndex = -1; document.getElementById('preview-pane').focus(); });
    await page.keyboard.press('PageDown');
    await page.waitForTimeout(400);
    const keyed = await page.evaluate(() => window.__sent.filter((m) => m.type === 'scroll'));
    assert.ok(keyed.length > 0 && keyed.every((m) => m.user === true), 'Page Down scrolls as the reader');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    fs.rmSync(path.dirname(file), { recursive: true, force: true });
  }
});

test('the extension holds the editor still while you type and puts the preview back after each render', () => {
  const ext = fs.readFileSync(path.join(root, 'extension.js'), 'utf8');
  assert.match(ext, /preview\.edited\(d\.uri[,)]/, 'edits go through Preview.edited');
  assert.match(ext, /this\.flushLine\(\);\s*this\.followEditor\(seq\);/, 'each render follows the edited editor');
  assert.match(ext, /async syncFromPreview[\s\S]{0,700}this\.lastEdit/, 'the preview does not scroll the editor right after an edit');
});

test('text selected in the editor lights up its blocks, and stays lit across a redraw', { skip: !playwright && 'Playwright is not installed' }, async (t) => {
  const browser = await launch(t);
  if (!browser) return;
  const file = webviewPage();
  try {
    const page = await browser.newPage({ viewport: { width: 700, height: 700 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto('file://' + file);
    await page.waitForFunction(() => window.__sent.some((m) => m.type === 'ready'));
    const post = (m) => page.evaluate((msg) => window.postMessage(msg, '*'), m);
    await post({ type: 'doc', uri: 'file:///paper.tex' });
    const text = paper();
    const message = renderMessage(text);
    await post(message);
    await page.waitForTimeout(200);
    const lines = text.split('\n');
    const at = (k) => lines.findIndex((l) => l.startsWith(`Paragraph ${k}:`));
    // the lit blocks, by the paragraph number they start with
    const lit = () => page.evaluate(() => Array.from(document.querySelectorAll('#preview > .src-block.editor-sel'))
      .map((b) => (/Paragraph (\d+):/.exec(b.textContent) || [, b.textContent.slice(0, 20)])[1]));

    // a few words in paragraph 1
    await post({ type: 'selection', ranges: [{ file: 0, from: at(1), to: at(1) }] });
    assert.deepEqual(await lit(), ['1']);
    // from paragraph 1's second line into paragraph 2: both
    await post({ type: 'selection', ranges: [{ file: 0, from: at(1) + 1, to: at(2) }] });
    assert.deepEqual(await lit(), ['1', '2']);
    // the ring is drawn (not clipped away by the block's paint containment)
    const shadow = await page.evaluate(() => getComputedStyle(document.querySelector('.editor-sel')).boxShadow);
    assert.notEqual(shadow, 'none');
    // a redraw (typing) keeps it on the new blocks
    await post(renderMessage(paper({ 5: 'typed ' })));
    await page.waitForTimeout(100);
    assert.deepEqual(await lit(), ['1', '2']);
    // another file of the document: nothing here
    await post({ type: 'selection', ranges: [{ file: 1, from: at(1), to: at(2) }] });
    assert.deepEqual(await lit(), []);
    // the selection goes away: so does the box
    await post({ type: 'selection', ranges: [{ file: 0, from: at(3), to: at(3) }] });
    assert.deepEqual(await lit(), ['3']);
    await post({ type: 'selection', ranges: [] });
    assert.deepEqual(await lit(), []);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    fs.rmSync(path.dirname(file), { recursive: true, force: true });
  }
});

test('text selected in an \\input file lights up the main-file paragraph or theorem it sits in', { skip: !playwright && 'Playwright is not installed' }, async (t) => {
  const browser = await launch(t);
  if (!browser) return;
  const file = webviewPage();
  try {
    const { multiRanges } = require('./fixtures/multifile.js');
    const { blocks, ranges, names } = multiRanges();
    const page = await browser.newPage({ viewport: { width: 700, height: 700 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto('file://' + file);
    await page.waitForFunction(() => window.__sent.some((m) => m.type === 'ready'));
    const post = (m) => page.evaluate((msg) => window.postMessage(msg, '*'), m);
    await post({ type: 'doc', uri: 'file:///proj/main.tex' });
    await post({ type: 'render', blocks, lines: ranges, toc: [], labels: {}, warnings: [], defs: null, files: names });
    await page.waitForTimeout(200);
    const lit = () => page.evaluate(() => Array.from(document.querySelectorAll('#preview > .src-block.editor-sel')).map((b) => b.textContent.replace(/\s+/g, ' ').trim()));
    // the phrase in part.tex (its only line)
    await post({ type: 'selection', ranges: [{ file: names.indexOf('part.tex'), from: 0, to: 0 }] });
    let got = await lit();
    assert.equal(got.length, 1);
    assert.match(got[0], /The phrase from the included file ends here/);
    // the words in thm.tex: the theorem
    await post({ type: 'selection', ranges: [{ file: names.indexOf('thm.tex'), from: 0, to: 0 }] });
    got = await lit();
    assert.equal(got.length, 1);
    assert.match(got[0], /Every widget with a spoke is blue/);
    // the main file's own line of that paragraph still works
    await post({ type: 'selection', ranges: [{ file: 0, from: 4, to: 4 }] });
    got = await lit();
    assert.equal(got.length, 1);
    assert.match(got[0], /The phrase/);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    fs.rmSync(path.dirname(file), { recursive: true, force: true });
  }
});
