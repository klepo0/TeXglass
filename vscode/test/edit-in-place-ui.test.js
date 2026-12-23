'use strict';
// Editing a block in place in the VS Code preview (Alt+click), in the webview:
// the box opens where the block was, typing is sent to the extension, renders
// while typing keep the box and fill its preview, Esc puts the block back.
// Runs the webview in Chromium with a stand-in for the VS Code API; skipped
// without Playwright or a browser.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

let playwright = null;
try { playwright = require('playwright'); } catch (e) { /* not installed */ }

const root = path.join(__dirname, '..');

/** The webview page from extension.js html(), with file:// URLs and a recording acquireVsCodeApi.
 *  `bodyAttrs` stands in for what html() puts on <body> (e.g. data-alt-menu). */
function webviewPage(bodyAttrs = '') {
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
    .replace(/<body[^>]*>/, '<body' + bodyAttrs + '><script>window.__sent=[];window.acquireVsCodeApi=()=>({postMessage:(m)=>window.__sent.push(m),getState:()=>window.__state,setState:(s)=>{window.__state=s;}});</script>');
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


// Made-up paper: a few paragraphs and an equation.
const PAPER = (second) => `\\documentclass{article}\n\\begin{document}\n\\section{Start}\n\nFirst paragraph about apples.\n\n${second}\n\n\\begin{equation}\nE = mc^2\n\\end{equation}\n\nLast paragraph about pears.\n\\end{document}\n`;
const SECOND = 'Second paragraph with $a+b$.';

test('Alt+click opens the block in a box, typing is sent, the box follows renders and Esc closes it', { skip: !playwright && 'Playwright is not installed' }, async (t) => {
  const browser = await launch(t);
  if (!browser) return;
  const file = webviewPage();
  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 700 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto('file://' + file);
    await page.waitForFunction(() => window.__sent.some((m) => m.type === 'ready'));
    const post = (m) => page.evaluate((msg) => window.postMessage(msg, '*'), m);
    const sent = (type) => page.evaluate((ty) => window.__sent.filter((m) => m.type === ty), type);
    await post({ type: 'doc', uri: 'file:///paper.tex' });
    let text = PAPER(SECOND);
    await post(renderMessage(text));
    await page.waitForTimeout(300);

    // Alt+click on the second paragraph asks the extension for its source
    const para = page.locator('#preview > .src-block', { hasText: 'Second paragraph' });
    await para.click({ modifiers: ['Alt'], position: { x: 20, y: 5 } });
    const asked = await sent('edit-open');
    assert.equal(asked.length, 1);
    const s = text.indexOf(SECOND);
    assert.equal(asked[0].s, s);
    assert.equal(asked[0].e, s + SECOND.length);
    assert.equal((await sent('reveal-at')).length, 0, 'Alt+click does not jump to the source');

    // the extension answers with the block's LaTeX: the box opens in its place
    const y0 = await para.evaluate((el) => el.getBoundingClientRect().top);
    await post({ type: 'edit-source', id: 7, s, e: s + SECOND.length, text: SECOND, caret: 6, where: 'paper.tex, line 7', context: '' });
    const box = page.locator('#preview > .inline-editor');
    await box.waitFor();
    assert.equal(await box.locator('textarea').inputValue(), SECOND);
    assert.equal(await box.locator('.inline-where').textContent(), 'paper.tex, line 7');
    assert.equal(await page.locator('#preview > .src-block', { hasText: 'Second paragraph' }).count(), 0, 'the block moved into the box');
    assert.equal(await box.locator('.inline-preview .src-block', { hasText: 'Second paragraph' }).count(), 1);
    const boxTop = await box.evaluate((el) => el.getBoundingClientRect().top);
    assert.ok(Math.abs(boxTop - y0) < 30, 'the box opens where the block was');
    assert.equal(await page.evaluate(() => document.activeElement.tagName), 'TEXTAREA');
    assert.deepEqual(await box.locator('textarea').evaluate((ta) => [ta.selectionStart, ta.selectionEnd]), [6, 6]);

    // typing goes to the extension a moment later, as the whole new text
    await page.keyboard.press('End');
    await page.keyboard.type(' And more.');
    await page.waitForTimeout(300);
    const changes = await sent('edit-change');
    assert.ok(changes.length >= 1);
    const now = SECOND + ' And more.';
    assert.deepEqual(changes[changes.length - 1], { type: 'edit-change', id: 7, text: now, ...(changes[0].documentVersion !== undefined ? { documentVersion: changes[0].documentVersion } : {}) });

    // the render of the new text: the box keeps its place and shows the new rendering
    text = PAPER(now);
    const s2 = text.indexOf(now);
    await post({ ...renderMessage(text), editing: { id: 7, s: s2, e: s2 + now.length } });
    await page.waitForTimeout(200);
    assert.equal(await box.locator('.inline-preview').textContent().then((x) => /And more\./.test(x)), true);
    assert.equal(await page.locator('#preview > .inline-editor').count(), 1);
    assert.equal(await box.locator('textarea').inputValue(), now, 'a render leaves the text being typed alone');
    const order = await page.evaluate(() => Array.from(document.querySelectorAll('#preview > *')).map((el) => (el.classList.contains('inline-editor') ? 'BOX' : el.textContent.trim().slice(0, 5))));
    assert.ok(order.indexOf('BOX') > order.findIndex((x) => x.startsWith('First')), 'the box sits after the first paragraph');
    assert.ok(order.indexOf('BOX') < order.findIndex((x) => x.startsWith('Last')), 'and before the last');

    // VS Code's own suggestions join the box's list once the extension answers
    await page.evaluate(() => { window.__sent.length = 0; });
    await page.keyboard.type(' \\cite{eu');
    await page.waitForFunction(() => window.__sent.some((m) => m.type === 'edit-complete'));
    const ask = (await sent('edit-complete')).pop();
    assert.equal(ask.text, now + ' \\cite{eu');
    assert.equal(ask.pos, ask.text.length);
    await post({ type: 'edit-completions', req: ask.req, from: ask.pos - 2, list: [{ name: 'euler1748', label: 'euler1748', detail: 'Euler', body: 'euler1748$0', kind: 'vscode' }] });
    await page.locator('.completion:not([hidden]) li', { hasText: 'euler1748' }).waitFor();
    await page.keyboard.press('Enter');
    assert.equal(await box.locator('textarea').inputValue(), now + ' \\cite{euler1748');
    // with the caret inside a word, the suggestion replaces the provider's whole range: \cite{eu|r} → euler1748
    await box.locator('textarea').evaluate((ta, v) => { ta.value = v; ta.setSelectionRange(v.length, v.length); }, now + ' \\cite{eur}');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    await page.evaluate(() => { window.__sent.length = 0; });
    await page.keyboard.press('Control+Space');
    await page.waitForFunction(() => window.__sent.some((m) => m.type === 'edit-complete'));
    const ask2 = (await sent('edit-complete')).pop();
    assert.equal(ask2.pos, ask2.text.length - 2);
    await post({ type: 'edit-completions', req: ask2.req, from: ask2.pos - 2, list: [{ name: 'euler1748', label: 'euler1748', body: 'euler1748$0', kind: 'vscode', from: ask2.pos - 2, to: ask2.pos + 1 }] });
    await page.locator('.completion:not([hidden]) li', { hasText: 'euler1748' }).waitFor();
    await page.keyboard.press('Enter');
    assert.equal(await box.locator('textarea').inputValue(), now + ' \\cite{euler1748}');

    // a snippet with one stop in two places keeps them in step: \begin{$1} … \end{$1}
    await box.locator('textarea').evaluate((ta, v) => { ta.value = v; ta.setSelectionRange(v.length, v.length); ta.dispatchEvent(new Event('input')); }, now);
    await page.evaluate(() => { window.__sent.length = 0; });
    await page.keyboard.type(' \\begin');
    await page.waitForFunction(() => window.__sent.some((m) => m.type === 'edit-complete' && /begin$/.test(m.text)));
    const ask3 = (await sent('edit-complete')).filter((m) => /begin$/.test(m.text)).pop();
    await post({ type: 'edit-completions', req: ask3.req, from: ask3.pos - 6, list: [{ name: 'begin', label: '\\begin', body: '\\begin{${1:}}\n\t$0\n\\end{${1:}}', detail: 'from VS Code', kind: 'vscode', from: ask3.pos - 6, to: ask3.pos }] });
    const ours = page.locator('.completion:not([hidden]) li', { hasText: 'from VS Code' });
    await ours.waitFor();
    await ours.dispatchEvent('mousedown');
    assert.equal(await box.locator('textarea').inputValue(), now + ' \\begin{}\n  \n\\end{}');
    // no suggestions for the name: answer VS Code with none and close the box's own list
    const calm = async () => {
      for (const m of await sent('edit-complete')) await post({ type: 'edit-completions', req: m.req, from: m.pos, list: [] });
      await page.waitForTimeout(50);
      if (await page.locator('.completion:not([hidden])').count()) await page.keyboard.press('Escape');
    };
    await page.keyboard.type('equation');
    await calm();
    assert.equal(await box.locator('textarea').inputValue(), now + ' \\begin{equation}\n  \n\\end{equation}');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Backspace');
    await page.keyboard.type('*');
    await calm();
    assert.equal(await box.locator('textarea').inputValue(), now + ' \\begin{equati*}\n  \n\\end{equati*}');
    // a click inside the name to fix a letter keeps them linked
    const nameAt = (now + ' \\begin{').length;
    await box.locator('textarea').evaluate((ta, k) => { ta.setSelectionRange(k, k + 1); ta.dispatchEvent(new MouseEvent('click', { bubbles: true })); }, nameAt + 1);
    await page.keyboard.type('X');
    await calm();
    assert.equal(await box.locator('textarea').inputValue(), now + ' \\begin{eXuati*}\n  \n\\end{eXuati*}');
    // and so does a suggestion for the name: plain text, or a snippet
    for (const [name, plain] of [['align', true], ['gather', false]]) {
      await page.evaluate(() => { window.__sent.length = 0; });
      await box.locator('textarea').evaluate((ta, k) => ta.setSelectionRange(k, k), nameAt); // as after Home in the name
      await page.keyboard.press('Control+Space');
      await page.waitForFunction(() => window.__sent.some((m) => m.type === 'edit-complete'));
      const ask4 = (await sent('edit-complete')).pop();
      const value = await box.locator('textarea').inputValue();
      const to = value.indexOf('}', nameAt);
      await post({ type: 'edit-completions', req: ask4.req, from: nameAt, list: [{ name, label: name, detail: 'from VS Code', body: plain ? name : name + '$0', plain, kind: 'vscode', from: nameAt, to }] });
      const item = page.locator('.completion:not([hidden]) li', { hasText: 'from VS Code' });
      await item.waitFor();
      await item.dispatchEvent('mousedown');
      await calm();
      assert.equal(await box.locator('textarea').inputValue(), now + ` \\begin{${name}}\n  \n\\end{${name}}`);
    }
    await page.keyboard.press('Tab'); // to $0, inside the environment
    await page.keyboard.type('x');
    assert.equal(await box.locator('textarea').inputValue(), now + ' \\begin{gather}\n  x\n\\end{gather}');
    await page.waitForFunction(() => window.__sent.some((m) => m.type === 'edit-change' && /x\n\\end\{gather\}$/.test(m.text)));

    // a suggestion inside a stop of its own still opens its own stops: \frac{\sqrt{|}}{}
    const suggest = async (typed, body) => {
      await page.evaluate(() => { window.__sent.length = 0; });
      await page.keyboard.type(typed);
      await page.waitForFunction(() => window.__sent.some((m) => m.type === 'edit-complete'));
      const a = (await sent('edit-complete')).pop();
      const from = a.pos - typed.trim().length;
      await post({ type: 'edit-completions', req: a.req, from, list: [{ name: body, label: body, detail: 'from VS Code', body, kind: 'vscode', from, to: a.pos }] });
      const it = page.locator('.completion:not([hidden]) li', { hasText: 'from VS Code' });
      await it.waitFor();
      await it.dispatchEvent('mousedown');
    };
    await box.locator('textarea').evaluate((ta, v) => { ta.value = v; ta.setSelectionRange(v.length, v.length); ta.dispatchEvent(new Event('input')); }, now);
    await calm();
    await suggest(' \\fra', '\\frac{${1:}}{${2:}}$0');
    await suggest('\\sq', '\\sqrt{${1:}}$0');
    await calm();
    await page.keyboard.type('x');
    assert.equal(await box.locator('textarea').inputValue(), now + ' \\frac{\\sqrt{x}}{}');
    await box.locator('textarea').evaluate((ta, v) => { ta.value = v; ta.dispatchEvent(new Event('input')); }, now);

    // Ctrl+S saves through the extension
    await page.keyboard.press('Control+s');
    assert.equal((await sent('edit-save')).length, 1);

    // Esc closes the box: the block is back in the page, and the extension is told
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#preview > .inline-editor').count(), 0);
    assert.equal(await page.locator('#preview > .src-block', { hasText: 'And more.' }).count(), 1);
    assert.equal((await sent('edit-close')).length, 1);
    // and the blocks after it know their new offsets (a later Alt+click opens the right text)
    const last = page.locator('#preview > .src-block', { hasText: 'Last paragraph' });
    assert.equal(Number(await last.getAttribute('data-s')), text.indexOf('Last paragraph'));

    // a render without the box (the extension ended it) closes it too
    await last.click({ modifiers: ['Alt'], position: { x: 20, y: 5 } });
    const ls = text.indexOf('Last paragraph');
    await post({ type: 'edit-source', id: 8, s: ls, e: ls + 27, text: 'Last paragraph about pears.', caret: 0, where: '', context: '' });
    await box.waitFor();
    await post(renderMessage(text));
    await page.waitForTimeout(200);
    assert.equal(await page.locator('#preview > .inline-editor').count(), 0);
    assert.equal(await page.locator('#preview > .src-block', { hasText: 'Last paragraph' }).count(), 1);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('a copy of the next paragraph pasted above the open box shows up above it', { skip: !playwright && 'Playwright is not installed' }, async (t) => {
  const browser = await launch(t);
  if (!browser) return;
  const file = webviewPage();
  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 700 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto('file://' + file);
    await page.waitForFunction(() => window.__sent.some((m) => m.type === 'ready'));
    const post = (m) => page.evaluate((msg) => window.postMessage(msg, '*'), m);
    const paper = (body) => `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`;
    const BOX = 'Middle paragraph being edited.';
    const NEXT = 'Next paragraph after it.';
    let text = paper(`First paragraph.\n\n${BOX}\n\n${NEXT}\n\nLast paragraph.`);
    await post({ type: 'doc', uri: 'file:///paper.tex' });
    await post(renderMessage(text));
    await page.waitForTimeout(200);
    let s = text.indexOf(BOX);
    await page.locator('#preview > .src-block', { hasText: 'Middle paragraph' }).click({ modifiers: ['Alt'], position: { x: 20, y: 5 } });
    await post({ type: 'edit-source', id: 3, s, e: s + BOX.length, text: BOX, caret: 0, where: '', context: '' });
    await page.locator('#preview > .inline-editor').waitFor();

    // the reader pastes a copy of the next paragraph above the box's block, in the editor
    text = paper(`First paragraph.\n\n${NEXT}\n\n${BOX}\n\n${NEXT}\n\nLast paragraph.`);
    s = text.indexOf(BOX);
    await post({ ...renderMessage(text), editing: { id: 3, s, e: s + BOX.length } });
    await page.waitForTimeout(200);
    const order = await page.evaluate(() => Array.from(document.querySelectorAll('#preview > *'))
      .map((el) => (el.classList.contains('inline-editor') ? ['BOX'] : [el.textContent.trim().slice(0, 4), Number(el.dataset.s)])));
    assert.deepEqual(order.map((x) => x[0]), ['Firs', 'Next', 'BOX', 'Next', 'Last'], 'one copy on each side of the box');
    const offsets = order.filter((x) => x.length === 2).map((x) => x[1]);
    assert.deepEqual(offsets, offsets.slice().sort((a, b) => a - b), 'each block knows its own place in the source');
    assert.equal(offsets[1], text.indexOf(NEXT));
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

/** Opens the webview page with a window keyup counter standing in for VS Code's
 *  key forwarding, and the two-paragraph paper rendered. */
async function altPage(browser, bodyAttrs, platform = 'Win32') {
  const page = await browser.newPage({ viewport: { width: 800, height: 700 } });
  // the webview leaves out macOS by navigator.platform; pin it so the test runs the same anywhere
  await page.addInitScript((p) => Object.defineProperty(Navigator.prototype, 'platform', { get: () => p }), platform);
  await page.goto('file://' + webviewPage(bodyAttrs));
  await page.waitForFunction(() => window.__sent.some((m) => m.type === 'ready'));
  const post = (m) => page.evaluate((msg) => window.postMessage(msg, '*'), m);
  // VS Code's webview hears keys with a listener like this one, on the window
  await page.evaluate(() => { window.__altUps = 0; window.addEventListener('keyup', (e) => { if (e.key === 'Alt') window.__altUps++; }); });
  const text = PAPER(SECOND);
  await post({ type: 'doc', uri: 'file:///paper.tex' });
  await post(renderMessage(text));
  await page.waitForTimeout(200);
  const ups = () => page.evaluate(() => window.__altUps);
  const opens = () => page.evaluate(() => window.__sent.filter((m) => m.type === 'edit-open').length);
  /** Hold Alt, Alt+click the second paragraph, and let go once the box is open. */
  const altClickOpen = async () => {
    const s = text.indexOf(SECOND);
    await page.keyboard.down('Alt');
    await page.locator('#preview > .src-block', { hasText: 'Second paragraph' }).click({ modifiers: ['Alt'], position: { x: 20, y: 5 } });
    const sent = await page.evaluate(() => window.__sent.filter((m) => m.type === 'edit-open').pop());
    assert.ok(sent && sent.s <= s && s < sent.e, 'the click itself asks for the block');
    await post({ type: 'edit-source', id: 4, s, e: s + SECOND.length, text: SECOND, caret: 0, where: '', context: '' });
    await page.locator('#preview > .inline-editor').waitFor();
    await page.keyboard.up('Alt');
  };
  return { page, ups, opens, altClickOpen };
}

test('Alt let go after an Alt+click that opened the box does not reach desktop VS Code (it would focus the menu bar)', { skip: !playwright && 'Playwright is not installed' }, async (t) => {
  const browser = await launch(t);
  if (!browser) return;
  try {
    const { page, ups, opens, altClickOpen } = await altPage(browser, ' data-alt-menu="true"');
    await altClickOpen();
    assert.equal(await ups(), 0, 'VS Code does not hear the Alt of an Alt+click');
    assert.equal(await page.evaluate(() => document.activeElement.tagName), 'TEXTAREA');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#preview > .inline-editor').count(), 0, 'Esc closes the box');
    // Alt on its own still goes to VS Code (its menu bar)
    await page.keyboard.press('Alt');
    assert.equal(await ups(), 1);
    // an Alt+click that opens nothing (outside the paper, a right click) keeps its Alt release
    const before = await opens();
    await page.keyboard.down('Alt');
    await page.mouse.click(790, 690, { modifiers: ['Alt'] });
    await page.keyboard.up('Alt');
    assert.equal(await ups(), 2, 'Alt+click outside the paper');
    await page.keyboard.down('Alt');
    await page.locator('#preview > .src-block', { hasText: 'Second paragraph' }).click({ button: 'right', modifiers: ['Alt'], position: { x: 20, y: 5 } });
    await page.keyboard.up('Alt');
    assert.equal(await ups(), 3, 'Alt+right-click');
    assert.equal(await opens(), before, 'neither asked for a block');
  } finally {
    await browser.close();
  }
});

test('Where Alt has no menu bar to focus (VS Code for the Web, macOS), the Alt release still reaches VS Code', { skip: !playwright && 'Playwright is not installed' }, async (t) => {
  const browser = await launch(t);
  if (!browser) return;
  try {
    for (const [attrs, platform] of [[' data-alt-menu="false"', 'Win32'], [' data-alt-menu="true"', 'MacIntel']]) {
      const { page, ups, altClickOpen } = await altPage(browser, attrs, platform);
      await altClickOpen();
      assert.equal(await ups(), 1, `VS Code hears the release (and clears its modifier state) on ${platform}${attrs}`);
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('#preview > .inline-editor').count(), 0);
      await page.close();
    }
  } finally {
    await browser.close();
  }
});
