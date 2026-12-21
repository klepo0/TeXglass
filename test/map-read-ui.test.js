'use strict';
// Reading from the dependency map (select → understand → read): one tap picks a
// result and shows its direct links (Uses (n) / Used in (n)); picking one from
// the list moves there; Read result opens it in the paper and Back returns to
// the map as it was (same result picked, zoom and place), from the side panel's
// Map tab and the larger map, on a phone and with the keyboard. Pin pins just
// that result, through the usual Pinned · Add note · Add to set… · Undo.
// Skipped where Playwright and a browser are not installed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

let chromium = null;
try { ({ chromium } = require('playwright')); } catch (e) { /* not installed */ }

const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json' };

const filler = Array.from({ length: 14 }, (_, i) => `Filler paragraph ${i}, long enough to need scrolling between the results of this made-up paper.\n\n`).join('');
const DOC = '\\documentclass{article}\n\\newtheorem{lemma}{Lemma}[section]\n\\newtheorem{theorem}[lemma]{Theorem}\n\\newtheorem{corollary}[lemma]{Corollary}\n\\begin{document}\n' +
  '\\section{Tools}\n' +
  `\\begin{lemma}[Squares]\\label{sq} Squares are not negative.\\end{lemma}\\begin{proof} Clear.\\end{proof}\n${filler}` +
  `\\begin{lemma}[Sums]\\label{sum} Sums of squares are not negative.\\end{lemma}\\begin{proof} By Lemma~\\ref{sq}.\\end{proof}\n${filler}` +
  `\\begin{lemma}\\label{alone} A lemma nothing refers to.\\end{lemma}\n${filler}` +
  '\\section{Results}\n' +
  `\\begin{theorem}[Main]\\label{main} The form is positive.\\end{theorem}\\begin{proof} By Lemmas~\\ref{sq} and~\\ref{sum}.\\end{proof}\n${filler}` +
  '\\begin{corollary}\\label{cor} So is its double.\\end{corollary}\\begin{proof} By Theorem~\\ref{main}.\\end{proof}\n\\end{document}';

async function openPaper(browser, o, doc = DOC, name = 'map-read.tex') {
  const context = await browser.newContext(o);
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
  // opened as a file, so that the paper has notes to keep the pins with
  await page.setInputFiles('#file-input', { name, mimeType: 'text/x-tex', buffer: Buffer.from(doc) });
  await page.waitForFunction(() => document.querySelectorAll('#preview .theorem').length >= 5);
  const inView = (words) => page.evaluate((words) => {
    const pane = document.getElementById('preview-pane').getBoundingClientRect();
    const el = Array.from(document.querySelectorAll('#preview .theorem')).find((x) => x.textContent.includes(words));
    const r = el.getBoundingClientRect();
    return r.bottom > pane.top && r.top < pane.bottom;
  }, words);
  const pins = () => page.evaluate(() => JSON.stringify(window.TeXglassViewer.insight().pinEntries()));
  return { page, errors, inView, pins };
}

test('on a phone: one tap picks, Uses lists the lemma, Read result and Back return to the map', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const { page, errors, inView, pins } = await openPaper(browser, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const pinsBefore = await pins();
    await page.tap('#more');
    await page.tap('#toc-toggle');
    await page.waitForSelector('#toc-pane:not([hidden])');
    await page.tap('[data-side-tab="deps"]');
    await page.waitForSelector('#toc-pane .dep-map');
    const side = page.locator('#toc-pane');
    const layout = () => page.evaluate(() => Array.from(document.querySelectorAll('#toc-pane .dep-node rect'), (r) => r.getAttribute('x') + ',' + r.getAttribute('y')).join(' '));
    const placed = await layout();

    // one tap on the theorem: picked, its direct links lit, the rest dimmed but still there
    await side.locator('.dep-node', { hasText: 'Theorem 2.1' }).tap();
    await page.waitForSelector('#toc-pane .dep-detail-head');
    assert.match(await side.locator('.dep-node.dep-sel').textContent(), /Theorem 2\.1/);
    assert.equal(await side.locator('.dep-sel-ring').count(), 1, 'a ring around the picked result');
    assert.equal(await side.locator('.dep-node.dep-up').count(), 2, 'the two lemmas it uses');
    assert.equal(await side.locator('.dep-node.dep-down').count(), 1, 'the corollary that uses it');
    assert.equal(await side.locator('.dep-band text').first().isVisible(), true, 'section labels stay');
    assert.match(await side.locator('.dep-detail-head').innerText(), /Theorem 2\.1[\s\S]*Main[\s\S]*§2 Results[\s\S]*Read result[\s\S]*Pin/);
    assert.equal(await layout(), placed, 'a tap moves nothing');
    assert.equal(await pins(), pinsBefore, 'picking pins nothing');

    // the sheet's lists start folded: Uses (2), then the lemma in it
    const uses = side.locator('.dep-list[data-list="uses"]');
    assert.match(await uses.locator('summary').innerText(), /Uses \(2\)/i);
    assert.equal(await uses.evaluate((d) => d.open), false);
    await uses.locator('summary').tap();
    assert.match(await uses.innerText(), /Lemma 1\.2[\s\S]*in proof/);
    await uses.locator('.dep-li', { hasText: 'Lemma 1.2' }).tap();
    assert.match(await side.locator('.dep-node.dep-sel').textContent(), /Lemma 1\.2/);
    assert.match(await side.locator('.dep-detail-title').innerText(), /Lemma 1\.2/);
    const at = await page.evaluate(() => { const w = document.querySelector('#toc-pane .dep-wrap'); return { l: w.scrollLeft, t: w.scrollTop }; });

    // Read result: the panel gives way to the lemma in the text
    await side.locator('[data-read]').tap();
    await page.waitForSelector('#toc-pane', { state: 'hidden' });
    await page.waitForTimeout(900);
    assert.equal(await inView('Sums of squares'), true, 'reading the lemma');
    // Back: the map again, the lemma still picked, where it was
    await page.tap('.tg-history-back');
    await page.waitForSelector('#toc-pane:not([hidden]) .dep-node.dep-sel');
    assert.match(await side.locator('.dep-node.dep-sel').textContent(), /Lemma 1\.2/);
    assert.deepEqual(await page.evaluate(() => { const w = document.querySelector('#toc-pane .dep-wrap'); return { l: w.scrollLeft, t: w.scrollTop }; }), at);
    assert.equal(await layout(), placed, 'nothing moved');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390, 'no sideways scrolling');

    // the larger map does the same
    await side.locator('.dep-larger').tap();
    await page.waitForSelector('.insight-dialog[open] .dep-node.dep-sel');
    const dlg = page.locator('.insight-dialog');
    assert.match(await dlg.locator('.dep-node.dep-sel').textContent(), /Lemma 1\.2/);
    await dlg.locator('[data-read]').tap();
    await page.waitForFunction(() => !document.querySelector('.insight-dialog').open);
    await page.tap('.tg-history-back');
    await page.waitForSelector('.insight-dialog[open] .dep-node.dep-sel');
    assert.match(await dlg.locator('.dep-node.dep-sel').textContent(), /Lemma 1\.2/);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390, 'no sideways scrolling');
    assert.equal(await pins(), pinsBefore, 'still nothing pinned');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('desktop, keyboard: pick, read and come back to the larger map at the same zoom', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const { page, errors, inView } = await openPaper(browser, { viewport: { width: 1200, height: 800 } });
    await page.keyboard.press('m');
    await page.waitForSelector('.insight-dialog[open] .dep-map');
    const dlg = page.locator('.insight-dialog');
    await dlg.locator('[data-zoom="1"]').click(); // 125%
    const zoom = await dlg.locator('.dep-zoom-level').textContent();
    assert.notEqual(zoom, '100%');

    // Tab to a node, Enter picks it; the inspector sits beside the map
    await dlg.locator('.dep-node', { hasText: 'Theorem 2.1' }).focus();
    await page.keyboard.press('Enter');
    await page.waitForSelector('.insight-dialog .dep-detail-head');
    const map = await dlg.locator('.dep-wrap').boundingBox();
    const detail = await dlg.locator('.dep-detail').boundingBox();
    assert.ok(detail.x >= map.x + map.width - 1, 'the inspector is beside the map');
    assert.equal(await dlg.locator('.dep-list[data-list="uses"]').evaluate((d) => d.open), true, 'lists open on a desktop');
    assert.equal(await dlg.locator('.dep-list[data-list="usedBy"] .dep-li').count(), 1);

    // Tab reaches the list (no trap on the way); Enter on a lemma picks it and moves the focus to its detail
    const tabTo = async (sel) => {
      for (let i = 0; i < 60; i++) {
        await page.keyboard.press('Tab');
        if (await page.evaluate((sel) => !!document.activeElement.closest(sel), sel)) return true;
      }
      return false;
    };
    assert.ok(await tabTo('.dep-li'), 'Tab reaches the Uses list');
    await page.keyboard.press('Enter');
    assert.match(await dlg.locator('.dep-node.dep-sel').textContent(), /Lemma 1\.1/);
    assert.equal(await page.evaluate(() => document.activeElement.classList.contains('dep-detail-title')), true);
    assert.ok(await tabTo('[data-read]'), 'Tab reaches Read result');
    const at = await page.evaluate(() => { const w = document.querySelector('.insight-dialog .dep-wrap'); w.scrollLeft = 40; return { l: w.scrollLeft, t: w.scrollTop }; });
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => !document.querySelector('.insight-dialog').open);
    await page.waitForTimeout(900);
    assert.equal(await inView('Squares are not negative'), true);

    // Alt+Left: the larger map again, same result, zoom and place; the focus on Read result
    await page.keyboard.press('Alt+ArrowLeft');
    await page.waitForSelector('.insight-dialog[open] .dep-node.dep-sel');
    assert.match(await dlg.locator('.dep-node.dep-sel').textContent(), /Lemma 1\.1/);
    assert.equal(await dlg.locator('.dep-zoom-level').textContent(), zoom);
    assert.deepEqual(await page.evaluate(() => { const w = document.querySelector('.insight-dialog .dep-wrap'); return { l: w.scrollLeft, t: w.scrollTop }; }), at);
    assert.equal(await page.evaluate(() => document.activeElement.matches('[data-read]')), true);
    // zoom keys and Fit still work
    await page.keyboard.press('f');
    assert.notEqual(await dlg.locator('.dep-zoom-level').textContent(), zoom);
    await page.keyboard.press('Escape');

    // the side panel's Map tab: Read result, then Back keeps the panel's pick
    if (await page.locator('#toc-pane').isHidden()) await page.click('#toc-toggle');
    await page.click('[data-side-tab="deps"]');
    const side = page.locator('#toc-pane');
    await side.locator('.dep-node', { hasText: 'Corollary 2.2' }).click();
    await side.locator('[data-read]').click();
    await page.waitForTimeout(900);
    assert.equal(await inView('So is its double'), true);
    await page.keyboard.press('Alt+ArrowLeft');
    await page.waitForTimeout(600);
    assert.match(await side.locator('.dep-node.dep-sel').textContent(), /Corollary 2\.2/);
    assert.equal(await page.evaluate(() => document.querySelector('.insight-dialog').open), false, 'the larger map stays shut');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('Pin pins just the picked result, once, with a note and in an existing set', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const { page, errors, pins } = await openPaper(browser, { viewport: { width: 1200, height: 800 } });
    await page.evaluate(() => window.TeXglassViewer.insight().newSet('Exam revision'));
    const pinsBefore = await pins();
    await page.keyboard.press('m');
    await page.waitForSelector('.insight-dialog[open] .dep-map');
    assert.equal(await pins(), pinsBefore, 'opening the map pins nothing');
    const dlg = page.locator('.insight-dialog');
    await dlg.locator('.dep-node', { hasText: 'Theorem 2.1' }).click();
    await dlg.locator('.dep-li', { hasText: 'Lemma 1.2' }).click();
    assert.equal(await pins(), pinsBefore, 'picking pins nothing');

    await dlg.locator('.dep-pin-one').click();
    // the toast shows over the larger map
    const toast = page.locator('.insight-dialog .tg-pin-toast');
    await toast.waitFor();
    assert.match(await toast.innerText(), /Pinned\s+Lemma 1\.2/);
    assert.equal(await dlg.locator('.dep-pin-one').getAttribute('aria-pressed'), 'true');
    assert.match(await dlg.locator('.dep-pin-one').innerText(), /Pinned/);
    await toast.getByRole('button', { name: 'Add note' }).click();
    await toast.locator('input').fill('Key estimate');
    await toast.locator('input').press('Enter');
    const dest = toast.getByLabel('Add to set…');
    await dest.focus();
    await dest.selectOption({ label: 'Exam revision' });
    await page.waitForFunction(() => /Added to/.test(document.querySelector('.tg-pin-toast').textContent));

    const entries = JSON.parse(await pins());
    const mine = entries.filter((e) => JSON.stringify(e).includes('sum'));
    assert.equal(entries.length, 1, 'only the lemma: nothing it rests on came along');
    assert.equal(mine.length, 1);
    const ins = await page.evaluate(() => { const i = window.TeXglassViewer.insight(); const k = i.keyOfEl(document.getElementById(i.graph().nodes.find((n) => /Sums/.test(n.note)).id)); return { note: i.pinNote(k), sets: i.setsWith(k) }; });
    assert.deepEqual(ins, { note: 'Key estimate', sets: ['Exam revision'] });

    // My pins lists it once, with the note
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.insight-dialog').open);
    await page.click('#pins');
    const rows = page.locator('.side-pins .tg-pins-row', { hasText: 'Lemma 1.2' });
    assert.equal(await rows.count(), 1);
    assert.match(await rows.innerText(), /Key estimate/);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('Forward keeps Back to the map after reading a result already on screen', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const { page, inView } = await openPaper(browser, { viewport: { width: 1200, height: 800 } });
    assert.equal(await inView('Squares are not negative'), true, 'the first lemma is already visible');
    await page.keyboard.press('m');
    const dlg = page.locator('.insight-dialog');
    await dlg.locator('.dep-node', { hasText: 'Lemma 1.1' }).click();
    await dlg.locator('[data-read]').click();

    const back = page.locator('.tg-history-back');
    await back.click();
    assert.match(await dlg.locator('.dep-node.dep-sel').textContent(), /Lemma 1\.1/);
    await dlg.getByRole('button', { name: 'Close' }).click();
    await page.locator('.tg-history-fwd').click();
    await back.click({ timeout: 3000 });
    assert.equal(await dlg.evaluate((d) => d.open), true);
    assert.match(await dlg.locator('.dep-node.dep-sel').textContent(), /Lemma 1\.1/);
    // A second map jump from the same text position must not replace the first pick.
    await dlg.locator('[data-read]').click();
    await page.keyboard.press('m');
    await dlg.locator('.dep-node', { hasText: 'Lemma 1.2' }).click();
    await dlg.locator('[data-read]').click();
    await back.click();
    assert.match(await dlg.locator('.dep-node.dep-sel').textContent(), /Lemma 1\.2/);
    await dlg.getByRole('button', { name: 'Close' }).click();
    await back.click({ timeout: 3000 });
    assert.match(await dlg.locator('.dep-node.dep-sel').textContent(), /Lemma 1\.1/);
  } finally {
    await browser.close();
  }
});

test('keyboard focus stays on Pin when the larger map redraws', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const { page, pins } = await openPaper(browser, { viewport: { width: 1200, height: 800 } });
    await page.keyboard.press('m');
    const dlg = page.locator('.insight-dialog');
    await dlg.locator('.dep-node', { hasText: 'Lemma 1.1' }).focus();
    await page.keyboard.press('Enter');
    const pin = dlg.locator('.dep-pin-one');
    // the button itself may be drawn again at any moment: ask which control has the keyboard
    const onPin = () => page.evaluate(() => !!document.activeElement?.matches('.insight-dialog .dep-pin-one'));
    await pin.focus();
    // reading progress repaints the picked result's detail when the page settles
    // (at an idle moment, so sometimes just here): the keyboard must stay on Pin
    await page.evaluate(() => window.TeXglassViewer.insight().repaint());
    assert.equal(await onPin(), true);
    await page.keyboard.press('Enter');
    assert.equal(await pin.getAttribute('aria-pressed'), 'true');
    assert.equal(await onPin(), true);
    await page.keyboard.press('Enter');
    assert.equal(await pin.getAttribute('aria-pressed'), 'false');
    assert.equal(await onPin(), true);
    assert.deepEqual(JSON.parse(await pins()), []);
  } finally {
    await browser.close();
  }
});


test('keyboard stays on the same citation when progress from another tab changes the links before it', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const doc = DOC.replace('By Lemmas~\\ref{sq} and~\\ref{sum}.', 'By Lemmas~\\ref{sq} and~\\ref{sum}, as in~\\cite{ref1}.')
      .replace('\\end{document}', '\\begin{thebibliography}{9}\\bibitem{ref1} A. Writer, A made-up book, 2001.\\end{thebibliography}\n\\end{document}');
    const { page, errors } = await openPaper(browser, { viewport: { width: 1200, height: 800 } }, doc, 'map-cite.tex');
    await page.keyboard.press('m');
    const dlg = page.locator('.insight-dialog');
    await dlg.locator('.dep-node', { hasText: 'Theorem 2.1' }).focus();
    await page.keyboard.press('Enter');
    // Not yet understood lists both lemmas, before the Cites row
    const detail = dlg.locator('.dep-detail');
    assert.equal(await detail.locator('.rp-detail a[data-pick]').count(), 2);
    await detail.locator('a[data-cite]').focus();
    const focused = () => page.evaluate(() => {
      const a = document.activeElement;
      return a && a.closest('.insight-dialog .dep-detail') ? a.outerHTML.replace(/ data-go=""/, '') : null;
    });
    const before = await focused();
    assert.match(before, /data-cite/);
    // another tab changes the first lemma's status (its notes arrive, then its progress
    // repaints the detail): one link fewer, or one more, before the citation
    const fromOtherTab = (s) => page.evaluate((s) => {
      const key = Object.keys(localStorage).find((k) => k.startsWith('texglass:notes:tex:map-cite.tex'))
        || 'texglass:notes:' + window.TeXglassNotesSync.paperKey({ name: 'map-cite.tex', source: '' });
      const rec = JSON.parse(localStorage.getItem(key) || 'null') || window.TeXglassNotesSync.empty(key.slice('texglass:notes:'.length));
      rec.progress = Object.assign({}, rec.progress, { 'label:sq': { s, t: new Date().toISOString() } });
      localStorage.setItem(key, JSON.stringify(rec));
      window.dispatchEvent(new StorageEvent('storage', { key, storageArea: localStorage }));
    }, s);
    const links = () => detail.locator('.rp-detail a[data-pick]').count();
    await fromOtherTab('understood');
    assert.equal(await links(), 1);
    assert.equal(await focused(), before);
    await fromOtherTab('unread');
    assert.equal(await links(), 2);
    assert.equal(await focused(), before);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('phone: More opens an empty notebook, and Find links to the map and a reading note', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const { page, errors, pins } = await openPaper(browser, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await page.locator('#more').tap();
    await page.getByRole('menuitem', { name: 'All my notes' }).tap();
    const notebook = page.getByRole('region', { name: 'All my notes' });
    await notebook.waitFor();
    assert.match(await notebook.getByRole('status').textContent(), /No reading notes yet/);
    const noteSearch = notebook.getByRole('searchbox');
    await noteSearch.pressSequentially('abc');
    assert.equal(await noteSearch.inputValue(), 'abc');
    assert.equal(await noteSearch.evaluate((el) => el === el.ownerDocument.activeElement), true);
    await page.keyboard.press('Escape');
    await notebook.waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(() => document.activeElement.id), 'more');

    await page.locator('#find').tap();
    const search = page.locator('.find-input');
    await page.locator('.find-bar').getByRole('tab', { name: 'Go to' }).tap();
    await search.fill('main');
    const actions = page.getByRole('group', { name: 'Selected result actions' });
    await actions.getByRole('button', { name: 'Show on map' }).tap();
    const map = page.locator('.insight-dialog[open]');
    await map.waitFor();
    assert.match(await map.locator('.dep-detail-title').textContent(), /Theorem.*Main/);
    const mapNote = map.getByRole('button', { name: 'Add note' });
    await mapNote.tap();
    const mapEditor = page.locator('.tg-mnote-sheet[open]');
    await mapEditor.getByRole('button', { name: 'Cancel' }).tap();
    await mapNote.waitFor();
    assert.equal(await mapNote.evaluate((el) => el === el.ownerDocument.activeElement), true);
    assert.match(await map.locator('.dep-detail-title').textContent(), /Theorem.*Main/);
    await map.getByRole('button', { name: 'Read result' }).tap();
    await page.locator('.tg-history-back').tap();
    await map.waitFor();
    await map.getByRole('button', { name: 'Close' }).tap();
    assert.equal(await search.inputValue(), 'main');
    await actions.getByRole('button', { name: 'Add note' }).tap();
    const editor = page.locator('.tg-mnote-sheet[open]');
    await editor.getByRole('textbox', { name: 'Note text' }).fill('Why is this positive?');
    assert.match(await editor.textContent(), /Theorem.*Results/s);
    await editor.getByRole('button', { name: 'Save' }).tap();
    assert.deepEqual(JSON.parse(await pins()), []);
    await page.locator('#more').tap();
    await page.getByRole('menuitem', { name: 'All my notes' }).tap();
    assert.match(await notebook.textContent(), /Why is this positive/);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('phone: Back from reading a pinned result restores its set and row', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const { page, errors } = await openPaper(browser, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await page.evaluate(() => {
      const insight = window.TeXglassViewer.insight();
      const el = [...document.querySelectorAll('#preview .theorem')].find((t) => t.textContent.includes('The form is positive'));
      insight.togglePin(el);
      insight.saveView('Revision');
    });
    await page.locator('#pins').tap();
    const panel = page.locator('#toc-pane');
    await panel.getByRole('button', { name: /^Pin sets/ }).tap();
    await panel.locator('[data-pins-open="Revision"]').tap();
    const row = panel.locator('[data-pins-go]').first();
    await row.tap();
    await panel.waitFor({ state: 'hidden' });
    await page.locator('.tg-history-back').tap();
    await row.waitFor();
    assert.equal(await row.evaluate((el) => el === el.ownerDocument.activeElement), true);
    await panel.locator('[data-pins-more]').first().tap();
    const noteAction = panel.getByRole('menuitem', { name: 'Add note', exact: true });
    await noteAction.tap();
    const editor = page.locator('.tg-mnote-sheet[open]');
    await editor.getByRole('textbox', { name: 'Note text' }).fill('Review this proof before class.');
    await editor.getByRole('button', { name: 'Save' }).tap();
    await noteAction.waitFor();
    assert.equal(await noteAction.evaluate((el) => el === el.ownerDocument.activeElement), true);
    assert.equal(await panel.getByRole('list', { name: 'Revision' }).isVisible(), true);
    assert.match(JSON.stringify(await page.evaluate(() => window.TeXglassViewer.margin().notes())), /Review this proof before class/);
    const beforeRefresh = await noteAction.elementHandle();
    await page.evaluate(() => {
      const margin = window.TeXglassViewer.margin();
      margin.setAnnotations(margin.notes().concat({
        id: 'incoming-note', note: 'Synced reading note', anchor: { quote: 'Squares are not negative.' },
      }));
    });
    assert.equal(await beforeRefresh.evaluate((el) => el.isConnected), false, 'incoming notes redraw the menu');
    assert.equal(await noteAction.evaluate((el) => el === el.ownerDocument.activeElement), true,
      'the refreshed Pins menu keeps keyboard focus on Add note');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('keyboard: read a selected search result and return to the same result', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const { page, errors, pins } = await openPaper(browser, { viewport: { width: 1280, height: 800 } });
    await page.keyboard.press('Control+g');
    const search = page.locator('.find-input');
    await search.fill('Lemma');
    await search.press('ArrowDown');
    const selected = page.locator('.goto-list [aria-selected="true"]');
    const result = await selected.textContent();
    const actions = page.getByRole('group', { name: 'Selected result actions' });
    await actions.getByRole('button', { name: 'Pin', exact: true }).click();
    assert.equal(JSON.parse(await pins()).length, 1);
    await search.press('Enter');
    await page.locator('.find-bar').waitFor({ state: 'hidden' });
    await page.keyboard.press('Alt+ArrowLeft');
    assert.equal(await search.inputValue(), 'Lemma');
    assert.equal(await selected.textContent(), result);
    assert.equal(await search.evaluate((el) => el === el.ownerDocument.activeElement), true);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('desktop: saving a reading note from the map restores the map action', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const { page, errors, pins } = await openPaper(browser, { viewport: { width: 1280, height: 800 } });
    await page.keyboard.press('Control+g');
    await page.locator('.find-input').fill('main');
    await page.getByRole('button', { name: 'Show on map' }).click();
    const map = page.locator('.insight-dialog[open]');
    const add = map.getByRole('button', { name: 'Add note' });
    await add.click();
    const note = page.getByRole('textbox', { name: 'Note text' });
    await note.fill('Revisit the positivity argument.');
    await note.press('Control+Enter');
    await add.waitFor();
    assert.equal(await add.evaluate((el) => el === el.ownerDocument.activeElement), true);
    assert.match(await map.locator('.dep-detail-title').textContent(), /Theorem.*Main/);
    assert.deepEqual(JSON.parse(await pins()), []);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
