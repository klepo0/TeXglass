'use strict';
// The AI tools that pin (src/agent-tools.js): results, numbered and unnumbered
// equations, figures, proofs, passages, paragraphs and the reader's selection,
// with a note and a pin set; and the tools that save, edit and delete pin
// sets. Each change has an Undo. Run in the real viewer (Playwright); skipped
// where Playwright and a browser are not installed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

let chromium = null;
try { ({ chromium } = require('playwright')); } catch (e) { /* not installed */ }

const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json' };

const DOC = '\\documentclass{article}\n\\title{Hats}\n\\newtheorem{lemma}{Lemma}[section]\n\\newtheorem{theorem}[lemma]{Theorem}\n\\begin{document}\n\\maketitle\n\\section{Brims}\n' +
  'Alpha words begin here and run on for a while.\n\nBravo words follow in a second paragraph, longer than the first.\n\nLet $x^2$ be positive here. Over $𝔽_q$ too.\n\n' +
  '\\begin{equation}\\label{eq:a} a = b \\end{equation}\n\\[ x^2 + y^2 = r^2 \\]\n' +
  '\\begin{figure}\\centering\\fbox{A hat}\\caption{A round hat.}\\label{fig:hat}\\end{figure}\n' +
  '\\begin{figure}\\begin{equation}\\label{eq:in} c = d \\end{equation}\\caption{An equation in a figure.}\\end{figure}\n' +
  '\\begin{lemma}[Bound]\\label{first} First.\\end{lemma}\\begin{proof} Clear.\\end{proof}\n' +
  '\\begin{theorem}\\label{main} Last.\\end{theorem}\\begin{proof} By Lemma~\\ref{first}.\\end{proof}\n\\end{document}';

async function serve(page) {
  await page.route('http://texglass.test/**', (route) => {
    const p = new URL(route.request().url()).pathname.replace(/^\//, '') || 'index.html';
    const file = path.join(ROOT, p);
    if (p === 'sw.js' || !fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
    route.fulfill({ body: fs.readFileSync(file), contentType: TYPES[path.extname(p)] || 'application/octet-stream' });
  });
}

test('AI tools pin equations, figures, proofs, passages and the selection, and keep pin sets', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await serve(page);
    await page.goto('http://texglass.test/index.html');
    await page.waitForSelector('#preview h1, #preview h2, #preview .section');
    await page.setInputFiles('#file-input', { name: 'hats.tex', mimeType: 'text/x-tex', buffer: Buffer.from(DOC) });
    await page.waitForFunction(() => document.querySelectorAll('#preview .theorem').length >= 2 && document.querySelector('#preview figure.float'));
    await page.evaluate(() => {
      const V = window.TeXglassViewer;
      const preview = document.getElementById('preview');
      const list = window.TeXglassAgentTools.make({
        root: preview, find: window.TeXglassFind, paper: () => ({ key: 'k', title: 'Hats' }), toc: () => [],
        textOf: (el) => el.textContent, jumpTo: () => {}, view: () => ({ el: null }),
        margin: () => V.margin(), insight: () => V.insight(),
        settings: { list: () => [], set() {} }, theme: { get: () => 'light', set() {} },
      });
      const tools = Object.fromEntries(list.map((x) => [x.name, x]));
      const undos = [];
      window.__call = (name, input) => {
        try {
          const out = tools[name].run(input || {});
          if (out.undo) undos.push(out.undo);
          return { result: out.result, done: out.done, undo: !!out.undo };
        } catch (e) { return { error: e.message }; }
      };
      window.__confirm = (name, input) => (tools[name].confirm ? tools[name].confirm(input || {}) : null);
      window.__undo = () => { try { undos.pop()(); return true; } catch (e) { return e.message; } };
    });
    const call = (name, input) => page.evaluate(([n, i]) => window.__call(n, i), [name, input]);
    const undo = () => page.evaluate(() => window.__undo());
    const keys = () => page.evaluate(() => window.TeXglassViewer.insight().pinnedList().map((x) => x.key));
    const texts = () => page.evaluate(() => window.TeXglassViewer.margin().pinnedTexts().map((x) => x.quote));

    // a numbered equation with a note, into a new set
    let r = await call('pin', { target: '(1)', on: true, note: 'The key identity.', set: 'Talk' });
    assert.equal(r.error, undefined, r.error);
    assert.equal(r.result.key, 'eq:(1)');
    assert.equal(r.result.set, 'Talk');
    assert.equal(await page.evaluate(() => window.TeXglassViewer.insight().pinNote('eq:(1)')), 'The key identity.');
    // an unnumbered display, by its formula
    r = await call('pin', { formula: 'x^2 + y^2', on: true });
    assert.equal(r.error, undefined, r.error);
    assert.match(r.result.key, /^eq:~/);
    // a figure by its name, a proof by its result
    r = await call('pin', { target: 'Figure 1', on: true });
    assert.equal(r.error, undefined, r.error);
    assert.equal(r.result.key, 'fig:Figure 1');
    r = await call('pin', { target: 'Lemma 1.1', proof: true, on: true });
    assert.equal(r.error, undefined, r.error);
    assert.match(r.result.key, /^proof:/);
    const proofKey = r.result.key;
    assert.equal((await keys()).length, 4);

    // a passage by its words, a whole paragraph by some of its words, the selection
    r = await call('pin_text', { quote: 'Alpha words begin here' });
    assert.equal(r.error, undefined, r.error);
    assert.match(r.result.key, /^text:/);
    const alpha = r.result.key;
    r = await call('pin_text', { quote: 'second paragraph', paragraph: true, note: 'Context.' });
    assert.equal(r.error, undefined, r.error);
    assert.match(r.result.passage, /^Bravo words follow.*than the first\.$/);
    assert.equal((await call('pin_text', { quote: 'words nowhere in the paper' })).error !== undefined, true);
    assert.match((await call('pin_text', { selection: true })).error, /Nothing is selected/);
    await page.evaluate(() => {
      const p = Array.from(document.querySelectorAll('#preview p')).find((x) => /Alpha words/.test(x.textContent));
      const node = p.firstChild;
      const range = document.createRange();
      range.setStart(node, node.textContent.indexOf('run on'));
      range.setEnd(node, node.textContent.indexOf('run on') + 'run on'.length);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
    });
    r = await call('pin_text', { selection: true });
    assert.equal(r.error, undefined, r.error);
    assert.equal(r.result.passage, 'run on');
    assert.deepEqual(await texts(), ['Alpha words begin here', 'run on', 'Bravo words follow in a second paragraph, longer than the first.']);
    // Undo of the selection pin takes its new highlight away
    assert.equal(await undo(), true);
    assert.deepEqual((await texts()).length, 2);

    // a set from items in an order, keys and names mixed
    r = await call('save_pin_set', { name: 'Reading', items: ['Theorem 1.2', alpha, 'proof of Lemma 1.1', '(1)'] });
    assert.equal(r.error, undefined, r.error);
    assert.equal(r.result.size, 4);
    const setKeys = (name) => page.evaluate((n) => window.TeXglassViewer.insight().setItems(n).map((x) => x.key), name);
    const reading = await setKeys('Reading');
    assert.equal(reading[1], alpha);
    assert.equal(reading[2], proofKey);
    assert.equal(reading[3], 'eq:(1)');
    // list_pins gives keys to use
    const listed = await call('list_pins', { set: 'reading' });
    assert.deepEqual(listed.result.sets[0].items.map((x) => x.key), reading);
    // reorder, take one out, undo each
    r = await call('order_pin_set', { set: 'Reading', items: ['(1)'] });
    assert.equal(r.error, undefined, r.error);
    assert.equal((await setKeys('Reading'))[0], 'eq:(1)');
    r = await call('remove_from_pin_set', { set: 'reading', items: [alpha] });
    assert.equal(r.result.removed, 1);
    assert.equal((await setKeys('Reading')).length, 3);
    assert.equal(await undo(), true);
    assert.equal((await setKeys('Reading')).length, 4);
    assert.equal(await undo(), true);
    assert.deepEqual(await setKeys('Reading'), reading);

    // everything pinned now as a set; replacing a set asks first
    assert.equal(await page.evaluate(() => window.__confirm('save_pin_set', { name: 'Everything' })), null);
    r = await call('save_pin_set', { name: 'Everything' });
    assert.equal(r.error, undefined, r.error);
    assert.equal(r.result.size, 6);
    assert.match(await page.evaluate(() => window.__confirm('save_pin_set', { name: 'everything' })), /Replace the pin set “Everything”/);
    // a name longer than a set's name can be is cut before it is looked up, so replacing still asks
    const long = 'L'.repeat(80);
    assert.equal((await call('save_pin_set', { name: long })).error, undefined);
    assert.match(await page.evaluate((n) => window.__confirm('save_pin_set', { name: n + ' more' }), long), /Replace the pin set/);
    // delete asks, Undo brings it back
    assert.match(await page.evaluate(() => window.__confirm('delete_pin_set', { set: 'Everything' })), /Delete the pin set/);
    r = await call('delete_pin_set', { set: 'Everything' });
    assert.equal(r.error, undefined, r.error);
    assert.ok(!(await page.evaluate(() => window.TeXglassViewer.insight().pinSets().map((s) => s.name))).includes('Everything'));
    assert.equal(await undo(), true);
    assert.equal((await setKeys('Everything')).length, 6);

    // unpin: an equation, a passage by its key
    r = await call('pin', { target: 'eq:(1)', on: false });
    assert.equal(r.error, undefined, r.error);
    assert.ok(!(await keys()).includes('eq:(1)'));
    r = await call('pin', { target: alpha, on: false });
    assert.equal(r.error, undefined, r.error);
    assert.ok(!(await texts()).includes('Alpha words begin here'));
    assert.equal(await undo(), true);
    assert.ok((await texts()).includes('Alpha words begin here'));
    // words with maths, as read_paper gives them ($TeX$)
    r = await call('pin_text', { quote: 'Let $x^2$ be positive' });
    assert.equal(r.error, undefined, r.error);
    const mathKey = r.result.key;
    assert.match(r.result.passage, /^Let .*be positive$/);
    // a formula with a character outside the BMP
    r = await call('pin_text', { quote: 'Over $𝔽_q$ too' });
    assert.equal(r.error, undefined, r.error);
    assert.match(r.result.passage, /^Over .*too$/);
    assert.equal(await undo(), true);
    // the reader writes on the new highlight: Undo then only unpins it, the note stays
    await page.evaluate((id) => window.TeXglassViewer.margin().setNoteText(id, 'Mine.'), mathKey.slice(5));
    assert.equal(await undo(), true);
    const kept = await page.evaluate((id) => window.TeXglassViewer.margin().notes().find((a) => a.id === id), mathKey.slice(5));
    assert.equal(kept.note, 'Mine.');
    assert.ok(!kept.pin);
    // a passage by its key, into a set with a note
    r = await call('pin', { target: mathKey, on: true, set: 'Talk', note: 'Positivity.' });
    assert.equal(r.error, undefined, r.error);
    assert.equal(r.result.set, 'Talk');
    assert.ok((await setKeys('Talk')).includes(mathKey));
    assert.equal(await page.evaluate((k) => window.TeXglassViewer.insight().pinNote(k), mathKey), 'Positivity.');
    assert.equal(await undo(), true);
    assert.ok(!(await setKeys('Talk')).includes(mathKey));
    assert.ok(!(await texts()).some((q) => /positive/.test(q)));
    // adding to the set open now pins the item too; Undo unpins it again
    await page.evaluate(() => window.TeXglassViewer.insight().loadView('Talk'));
    const openKeys = await keys();
    assert.ok(!openKeys.includes('fig:Figure 1'));
    r = await call('save_pin_set', { name: 'Talk', items: ['Figure 1'] });
    assert.equal(r.error, undefined, r.error);
    assert.ok((await keys()).includes('fig:Figure 1'));
    assert.equal(await undo(), true);
    assert.deepEqual(await keys(), openKeys);
    assert.ok(await page.evaluate(() => window.TeXglassViewer.insight().setIsOn('Talk')));
    // after opening another set that holds the item too, Undo leaves that set's pins alone
    assert.equal((await call('save_pin_set', { name: 'Talk', items: ['Figure 1'] })).error, undefined);
    await page.evaluate(() => { const ins = window.TeXglassViewer.insight(); ins.newSet('Other'); ins.addToSet('Other', ['fig:Figure 1']); ins.loadView('Other'); });
    assert.ok((await keys()).includes('fig:Figure 1'));
    assert.equal(await undo(), true);
    assert.ok((await keys()).includes('fig:Figure 1'));
    assert.ok(!(await setKeys('Talk')).includes('fig:Figure 1'));
    await page.evaluate(() => window.TeXglassViewer.insight().loadView('Talk'));
    // the reader rearranges the pins after the addition: Undo keeps their order
    const order = () => page.evaluate(() => { const ins = window.TeXglassViewer.insight(); return ins.inReadingOrder(ins.pinnedList().map((x) => x.key).concat(window.TeXglassViewer.margin().pinnedTexts().map((x) => 'text:' + x.id))); });
    await page.evaluate(() => { const ins = window.TeXglassViewer.insight(); for (const el of document.querySelectorAll('#preview .theorem')) ins.pin(el, 'self'); ins.setPinOrder(ins.inReadingOrder(ins.pinnedList().map((x) => x.key)).reverse()); });
    assert.equal((await call('save_pin_set', { name: 'Talk', items: ['Figure 1'] })).error, undefined);
    await page.evaluate(() => { const ins = window.TeXglassViewer.insight(); const keys = ins.pinnedList().map((x) => x.key).filter((k) => k !== 'fig:Figure 1').sort(); ins.setPinOrder(keys); });
    const mine = (await order()).filter((k) => k !== 'fig:Figure 1');
    assert.ok(mine.length >= 3);
    assert.equal(await undo(), true);
    assert.deepEqual(await order(), mine);
    // an equation inside a figure is pinned as the equation
    r = await call('pin', { target: '(2)', on: true });
    assert.equal(r.error, undefined, r.error);
    assert.equal(r.result.key, 'eq:(2)');
    assert.equal(await undo(), true);
    // saving everything under a new name leaves the set open now as it is
    const active = () => page.evaluate(() => window.TeXglassViewer.insight().activeSet());
    const was = await active();
    assert.equal((await call('save_pin_set', { name: 'Copy' })).error, undefined);
    assert.equal(await active(), was);
    assert.equal(await undo(), true);
    assert.equal(await active(), was);
    // with no order of the reader's own, Undo of an addition leaves the pins in the paper's order
    await page.evaluate(() => window.TeXglassViewer.insight().clearPinOrder());
    const paperOrder = await order();
    assert.equal((await call('save_pin_set', { name: 'Talk', items: ['Figure 1'] })).error, undefined);
    assert.equal(await undo(), true);
    assert.equal(await page.evaluate(() => window.TeXglassViewer.insight().hasPinOrder()), false);
    assert.deepEqual(await order(), paperOrder);
    // deleting the open set and Undo: it is the open set again
    await page.evaluate(() => window.TeXglassViewer.insight().loadView('Talk'));
    assert.equal(await active(), 'Talk');
    assert.equal((await call('delete_pin_set', { set: 'Talk' })).error, undefined);
    assert.equal(await active(), null);
    assert.equal(await undo(), true);
    assert.equal(await active(), 'Talk');
    // deleted, then the reader opened My pins: Undo brings the set back without opening it
    await page.evaluate(() => { const ins = window.TeXglassViewer.insight(); ins.loadView('Talk'); });
    assert.equal((await call('delete_pin_set', { set: 'Talk' })).error, undefined);
    const switched = await page.evaluate(() => window.TeXglassViewer.insight().loadView(null));
    assert.equal(await undo(), true);
    assert.equal(switched, true);
    assert.equal(await active(), null);
    await page.evaluate(() => window.TeXglassViewer.insight().loadView('Talk'));
    // a repeated item does not show twice
    const before = (await setKeys('Reading')).length;
    assert.equal((await call('order_pin_set', { set: 'Reading', items: ['(1)', 'eq:(1)', '(1)'] })).error, undefined);
    assert.equal((await setKeys('Reading')).length, before);
    // the reader's unsaved changes to a set they left stay after Undo of an addition to it
    const draftOf = (n) => page.evaluate((x) => window.TeXglassViewer.insight().pinSets().find((s) => s.name === x).draft, n);
    await page.evaluate(() => {
      const ins = window.TeXglassViewer.insight();
      ins.loadView('Reading');
      ins.togglePin(document.querySelector('#preview .theorem'));
      ins.loadView('Talk');
    });
    assert.equal(await draftOf('Reading'), true);
    assert.equal((await call('save_pin_set', { name: 'Reading', items: ['Figure 1'] })).error, undefined);
    assert.equal(await undo(), true);
    assert.equal(await draftOf('Reading'), true);
    // a paragraph is not pinned with pin
    assert.match((await call('pin', { target: 'Brims', on: true })).error, /cannot be pinned|pin_text/);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
