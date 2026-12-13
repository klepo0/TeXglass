'use strict';
// Archive in the Notation tab (src/insight.js): an archived symbol or macro
// leaves the list, the "Used in …" strip and notation on hover, waits folded
// under Archived at the end of the list, comes back from there, and is kept
// with the paper's notes. A made-up paper.
// The browser part is skipped where Playwright and a browser are not installed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const NotesSync = require('../src/notes-sync.js');
const { archiveKeyOf, archiveTwin } = require('../src/insight.js');

let chromium = null;
try { ({ chromium } = require('playwright')); } catch (e) { /* not installed */ }

const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json' };

const DOC = `\\documentclass{article}
\\newtheorem{theorem}{Theorem}
\\newcommand{\\R}{\\mathbb{R}}
\\newcommand{\\cH}{\\mathcal{H}}
\\newcommand{\\norm}[1]{\\lVert #1\\rVert}
\\begin{document}
\\section{Introduction}
Let $\\cH$ be a separable Hilbert space. We denote by $\\mu$ the Gaussian measure on $\\cH$.
\\section{Setting}
Let $P$ and $Q$ be fixed real parameters. Then $P+Q$ is real.
\\begin{theorem} For all $x\\in\\cH, t \\in \\R$, $\\norm{x} \\le t$. \\end{theorem}
\\end{document}`;

test('a macro and its symbol share one archive entry, so the newest decision wins after a merge', () => {
  assert.equal(archiveKeyOf('s:\\cH'), 'm:cH');
  assert.equal(archiveKeyOf('m:cH'), 'm:cH');
  assert.equal(archiveKeyOf('s:x_n'), 's:x_n');
  assert.equal(archiveTwin('m:cH'), 's:\\cH');
  assert.equal(archiveTwin('s:\\cH'), 'm:cH');
  assert.equal(archiveTwin('s:x_n'), null);
  // A archives the macro, B (offline) archives the symbol, then A unarchives: unarchived on both
  const at = (k, h, t) => ({ map: { hide: { [archiveKeyOf(k)]: { h, t } } } });
  const a = at('m:cH', false, '2026-12-13T10:03:00Z');
  const b = at('s:\\cH', true, '2026-12-13T10:02:00Z');
  for (const m of [NotesSync.mergeMap(a.map, b.map), NotesSync.mergeMap(b.map, a.map)]) {
    assert.deepEqual(Object.keys(m.hide), ['m:cH']);
    assert.equal(m.hide['m:cH'].h, false);
  }
});

test('archive a notation: out of the list and hover, back from Archived', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 700 } });
    await page.route('http://texglass.test/**', (route) => {
      const p = new URL(route.request().url()).pathname.replace(/^\//, '') || 'index.html';
      const file = path.join(ROOT, p);
      if (p === 'sw.js' || !fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
      route.fulfill({ body: fs.readFileSync(file), contentType: TYPES[path.extname(p)] || 'application/octet-stream' });
    });
    const load = async () => {
      await page.goto('http://texglass.test/index.html');
      await page.waitForSelector('#preview h1, #preview h2, #preview .section');
      await page.evaluate((doc) => window.TeXglassViewer.reshow(doc), DOC);
      await page.waitForFunction(() => document.querySelectorAll('#preview .theorem').length >= 1);
      await page.click('[data-side-tab="notation"]');
      await page.waitForSelector('.side-insight .insight-group');
    };
    await load();
    const main = '.side-insight .insight-group:not(.insight-group-archived):not(.insight-group-pinned):not(.insight-group-used)';
    const listed = () => page.locator(`${main} code`).allTextContents().then((x) => x.join(' '));
    /** The notes the hover preview of the theorem's formula with \cH gives, as text. */
    const hoverNotes = async () => {
      await page.mouse.move(5, 650);
      await page.waitForTimeout(300);
      const f = page.locator('#preview .theorem .math[data-tex*="cH"]').first();
      const b = await f.boundingBox();
      await page.mouse.move(b.x + 1, b.y + b.height / 2);
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 3 });
      await page.waitForSelector('.insight-popover:not([hidden]) .insight-pop-body', { timeout: 5000 });
      return page.locator('.insight-popover:not([hidden]) .insight-pop-body').textContent();
    };

    assert.match(await listed(), /\\cH/);
    assert.equal(await page.locator('.side-insight .insight-group-archived').count(), 0, 'no Archived group while nothing is archived');
    assert.match(await hoverNotes(), /mathcal\{H\}/);

    // archive from the hover preview: the note gives way to an Undo line
    const popArchive = '.insight-popover:not([hidden]) [data-pop-archive="m:cH"]';
    await page.click(popArchive);
    await page.waitForSelector('.insight-popover:not([hidden]) .insight-note-archived [data-pop-unarchive="m:cH"]');
    await page.waitForSelector('.side-insight .insight-group-archived');
    assert.doesNotMatch(await listed(), /\\cH/);
    assert.equal(await page.evaluate(() => document.activeElement.dataset.popUnarchive), 'm:cH', 'Undo takes the keyboard');
    // Undo there brings it back, note and all
    await page.click('.insight-popover:not([hidden]) [data-pop-unarchive="m:cH"]');
    await page.waitForSelector(popArchive);
    assert.equal(await page.locator('.side-insight .insight-group-archived').count(), 0);
    assert.match(await listed(), /\\cH/);
    // archived from the preview, it is gone from the next one
    await page.click(popArchive);
    assert.doesNotMatch(await hoverNotes(), /mathcal\{H\}/);
    await page.mouse.move(5, 650);
    await page.evaluate(() => { const g = document.querySelector('.side-insight .insight-group-archived'); if (g) g.open = true; });
    await page.click('.side-insight .insight-group-archived [data-archive="m:cH"]');
    await page.waitForFunction(() => !document.querySelector('.side-insight .insight-group-archived'));
    await load(); // a fresh list: Archived folded again

    /** Open the preview of the formula whose TeX holds `tex`; its notes as text. */
    const hoverOn = async (tex) => {
      await page.mouse.move(5, 650);
      await page.waitForTimeout(300);
      const b = await page.locator(`#preview .math[data-tex*="${tex}"]`).first().boundingBox();
      await page.mouse.move(b.x + 1, b.y + b.height / 2);
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 3 });
      await page.waitForSelector('.insight-popover:not([hidden]) .insight-pop-body', { timeout: 5000 });
      return page.locator('.insight-popover:not([hidden]) .insight-pop-body').textContent();
    };
    const inPop = (sel) => page.locator(`.insight-popover:not([hidden]) ${sel}`);
    // one sentence introduces P and Q: archiving P keeps Q in the preview
    await hoverOn('P+Q');
    await inPop('[data-pop-archive="s:P"]').click();
    await inPop('[data-pop-unarchive="s:P"]').waitFor();
    assert.equal(await inPop('[data-pop-archive="s:Q"]').count(), 1, 'Q is still there');
    await inPop('[data-pop-unarchive="s:P"]').click();
    await inPop('[data-pop-archive="s:P"]').waitFor();
    // archive P and Q, undo P, then Q by keyboard: they come back in one row, which takes the focus
    await inPop('[data-pop-archive="s:P"]').click();
    await inPop('[data-pop-archive="s:Q"]').click();
    await inPop('[data-pop-unarchive="s:P"]').click();
    await inPop('[data-pop-unarchive="s:Q"]').focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => !document.querySelector('.insight-popover:not([hidden]) [data-pop-unarchive]'));
    assert.ok(await page.evaluate(() => !!document.activeElement.closest('.insight-popover')), 'focus stays in the preview');
    assert.ok(await page.evaluate(() => !!document.activeElement.dataset.popArchive), 'on the returned row\'s Archive');

    // two archives in one preview: undoing one keeps the other's Undo
    await hoverOn('cH, t');
    await inPop('[data-pop-pin="m:cH"]').click(); // pinned first: Undo pins it again
    assert.equal(await inPop('[data-pop-pin="m:cH"]').getAttribute('aria-pressed'), 'true');
    await inPop('[data-pop-archive="m:cH"]').click();
    await inPop('[data-pop-unarchive="m:cH"]').waitFor();
    await inPop('[data-pop-archive="m:R"]').click();
    await inPop('[data-pop-unarchive="m:R"]').waitFor();
    await inPop('[data-pop-unarchive="m:R"]').click();
    await inPop('[data-pop-archive="m:R"]').waitFor();
    assert.equal(await inPop('[data-pop-unarchive="m:cH"]').count(), 1, 'the other Undo stays');
    await inPop('[data-pop-unarchive="m:cH"]').click();
    await inPop('[data-pop-archive="m:cH"]').waitFor();
    assert.equal(await inPop('[data-pop-pin="m:cH"]').getAttribute('aria-pressed'), 'true', 'pinned again after Undo');
    await inPop('[data-pop-pin="m:cH"]').click(); // unpin for what follows
    await page.mouse.move(5, 650);
    await load();

    // pin \cH, then archive it: it leaves the list and its pin
    await page.click(`${main} [data-pin="m:cH"]`);
    await page.waitForSelector('.side-insight .insight-group-pinned');
    await page.click(`${main} [data-archive="m:cH"]`);
    await page.waitForSelector('.side-insight .insight-group-archived');
    assert.doesNotMatch(await listed(), /\\cH/);
    assert.equal(await page.locator('.side-insight .insight-group-pinned').count(), 0, 'archiving unpins');
    const arch = page.locator('.side-insight .insight-group-archived');
    assert.equal(await arch.evaluate((d) => d.open), false, 'Archived starts folded');
    // the macro and the symbol "Let \\cH be…" introduces go together
    assert.match(await arch.locator('summary').textContent(), /Archived\s*2/);
    assert.equal(await arch.locator('[data-archive="s:\\\\cH"]').count(), 1);
    assert.match(await arch.textContent(), /\\cH/);

    // no pin on a row out of sight
    await arch.locator('summary').click();
    assert.equal(await arch.locator('[data-pin]').count(), 0, 'no Pin in Archived');
    await arch.locator('summary').click();

    // not on hover any more (the other macros of the formula still are)
    const notes = await hoverNotes();
    assert.doesNotMatch(notes, /mathcal\{H\}/);
    assert.match(notes, /mathbb\{R\}/);
    // nor in "Used in …"
    const chips = await page.locator('.side-insight .insight-chip').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')));
    assert.ok(!chips.includes('\\cH'), chips.join(' '));

    // kept with the paper's notes for the next visit; opened by hand it stays open
    await load();
    await page.waitForSelector('.side-insight .insight-group-archived');
    assert.doesNotMatch(await listed(), /\\cH/);
    await page.click('.side-insight .insight-group-archived > summary');
    await page.click('.side-insight [data-order="kind"]');
    assert.equal(await page.locator('.side-insight .insight-group-archived').evaluate((d) => d.open), true);

    // the keyboard stays in the list: Enter on Archive moves on to the next row
    const focused = () => page.evaluate(() => { const a = document.activeElement; return a && a.closest('.side-insight') ? (a.dataset.archive || a.tagName) : null; });
    await page.focus(`${main} [data-archive="m:norm"]`);
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => !document.querySelector('.side-insight .insight-group:not(.insight-group-archived) [data-archive="m:norm"]'));
    const next = await focused();
    assert.ok(next && next !== 'm:norm', `focus stays in the list (${next})`);
    // and Enter on Unarchive lands on the row brought back
    await page.focus('.side-insight .insight-group-archived [data-archive="m:norm"]');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => !document.querySelector('.side-insight .insight-group-archived [data-archive="m:norm"]'));
    assert.equal(await focused(), 'm:norm');

    // with a search on, focus skips rows the search hides
    await page.fill('.side-insight .insight-filter', 'norm');
    await page.focus(`${main} [data-archive="m:norm"]`);
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => !document.querySelector('.side-insight .insight-group:not(.insight-group-archived) [data-archive="m:norm"]'));
    assert.ok(await page.evaluate(() => { const a = document.activeElement; return !!a && !!a.closest('.side-insight') && !a.closest('[hidden]') && a.getClientRects().length > 0; }), 'focus lands on something visible in the list');
    await page.fill('.side-insight .insight-filter', '');
    await page.click('.side-insight .insight-group-archived > summary').catch(() => {});
    await page.evaluate(() => { const g = document.querySelector('.side-insight .insight-group-archived'); if (g) g.open = true; });
    await page.click('.side-insight .insight-group-archived [data-archive="m:norm"]');
    await page.waitForFunction(() => !document.querySelector('.side-insight .insight-group-archived [data-archive="m:norm"]'));

    // back from Archived
    await page.click('.side-insight .insight-group-archived [data-archive="m:cH"]');
    await page.waitForFunction(() => !document.querySelector('.side-insight .insight-group-archived'));
    assert.match(await listed(), /\\cH/);
    assert.match(await hoverNotes(), /mathcal\{H\}/);

    // a pin set holding an archived row: reverting to it brings the row back, pinned
    await page.click(`${main} [data-pin="m:R"]`);
    await page.waitForSelector('.side-insight .insight-group-pinned');
    await page.evaluate(() => window.TeXglassViewer.insight().saveView('Set A'));
    await page.click(`${main} [data-archive="m:R"]`);
    await page.waitForSelector('.side-insight .insight-group-archived');
    assert.equal(await page.locator('.side-insight .insight-group-pinned').count(), 0);
    await page.evaluate(() => window.TeXglassViewer.insight().loadView('Set A', true));
    await page.waitForSelector('.side-insight .insight-group-pinned [data-pin="m:R"]');
    assert.equal(await page.locator('.side-insight .insight-group-archived').count(), 0, 'no longer archived');
    assert.match(await listed(), /\\R/);
    // unpinning it then leaves it in the list: the restore settled the archive
    await page.click('.side-insight .insight-group-pinned [data-pin="m:R"]');
    await page.waitForFunction(() => !document.querySelector('.side-insight .insight-group-pinned'));
    assert.equal(await page.locator('.side-insight .insight-group-archived').count(), 0, 'not archived again');
    assert.match(await listed(), /\\R/);

    // From sync or import (merged copies, then refreshEdits): the newer of pin and archive wins, with nothing written
    const merged = (pinT, hideT) => page.evaluate(([pinT, hideT]) => {
      const key = Object.keys(localStorage).find((k) => k.startsWith('texglass:loose-map:'));
      const mine = JSON.parse(localStorage.getItem(key));
      const other = { pin: { 'm:cH': { d: 'self', t: pinT } }, hide: { 'm:cH': { h: true, t: hideT } } };
      const m = window.TeXglassNotesSync.mergeMap(mine, other);
      localStorage.setItem(key, JSON.stringify(m));
      const insight = window.TeXglassViewer.insight();
      insight.refreshEdits();
      return {
        pinned: insight.pinnedList().some((x) => x.key === 'm:cH'),
        stored: JSON.parse(localStorage.getItem(key)).hide['m:cH'],
      };
    }, [pinT, hideT]);
    // pinned after it was archived: pinned, in the list
    let r = await merged('2099-01-01T00:00:02Z', '2099-01-01T00:00:01Z');
    assert.equal(r.pinned, true);
    assert.equal(await page.locator('.side-insight .insight-group-pinned [data-pin="m:cH"]').count(), 1);
    assert.equal(await page.locator('.side-insight .insight-group-archived').count(), 0);
    assert.equal(r.stored.t, '2099-01-01T00:00:01Z', 'the archive entry is left as it came');
    // a newer synced pin, then unpinned here: stays in the list
    await page.click('.side-insight .insight-group-pinned [data-pin="m:cH"]');
    await page.waitForFunction(() => !document.querySelector('.side-insight .insight-group-pinned [data-pin="m:cH"]'));
    assert.equal(await page.locator('.side-insight .insight-group-archived').count(), 0, 'not archived again after unpinning');
    // archived after it was pinned: archived, out of the pins
    r = await merged('2099-01-01T00:00:03Z', '2099-01-01T00:00:04Z');
    assert.equal(r.pinned, false);
    assert.equal(await page.locator('.side-insight .insight-group-pinned [data-pin="m:cH"]').count(), 0);
    assert.equal(await page.locator('.side-insight .insight-group-archived [data-archive="m:cH"]').count(), 1);
    // …and Unarchive does not bring back the pin the archive overrode
    await page.evaluate(() => { const g = document.querySelector('.side-insight .insight-group-archived'); if (g) g.open = true; });
    await page.click('.side-insight .insight-group-archived [data-archive="m:cH"]');
    await page.waitForFunction(() => !document.querySelector('.side-insight .insight-group-archived'));
    assert.equal(await page.locator('.side-insight .insight-group-pinned [data-pin="m:cH"]').count(), 0, 'the old pin stays gone');
    assert.equal(await page.evaluate(() => window.TeXglassViewer.insight().pinnedList().some((x) => x.key === 'm:cH')), false);

    // a newer synced pin over an older archive, then Unpin everything: not archived again
    r = await merged('2099-01-01T00:00:06Z', '2099-01-01T00:00:05Z');
    assert.equal(r.pinned, true);
    await page.evaluate(() => window.TeXglassViewer.insight().unpinAll());
    await page.waitForFunction(() => !document.querySelector('.side-insight .insight-group-pinned'));
    assert.equal(await page.locator('.side-insight .insight-group-archived').count(), 0, 'Clear all leaves it in the list');
    assert.match(await listed(), /\\cH/);

    // Undo and redo show what was shown, even when every replayed entry gets the same stamp
    const step = (what) => page.evaluate((what) => {
      const was = Date.prototype.toISOString;
      Date.prototype.toISOString = () => '2099-06-01T00:00:00.000Z'; // one clock tick for the whole replay
      try { window.TeXglassViewer.insight()[what](); } finally { Date.prototype.toISOString = was; }
      const i = window.TeXglassViewer.insight();
      return {
        pinned: i.pinnedList().some((x) => x.key === 'm:cH'),
        archived: !!document.querySelector('.side-insight .insight-group-archived [data-archive="m:cH"]'),
      };
    }, what);
    const openArchived = () => page.evaluate(() => { const g = document.querySelector('.side-insight .insight-group-archived'); if (g) g.open = true; });
    // the archive won the merge: Unarchive, Undo → archived (not the old pin), Redo → in the list, unpinned
    r = await merged('2099-01-01T00:00:07Z', '2099-01-01T00:00:08Z');
    await openArchived();
    await page.click('.side-insight .insight-group-archived [data-archive="m:cH"]');
    await page.waitForFunction(() => !document.querySelector('.side-insight .insight-group-archived'));
    assert.deepEqual(await step('undo'), { pinned: false, archived: true });
    assert.deepEqual(await step('redo'), { pinned: false, archived: false });
    // the pin won the merge: Unpin, Undo → pinned (not the old archive), Redo → in the list, unpinned
    r = await merged('2099-01-01T00:00:11Z', '2099-01-01T00:00:10Z');
    await page.click('.side-insight .insight-group-pinned [data-pin="m:cH"]');
    await page.waitForFunction(() => !document.querySelector('.side-insight .insight-group-pinned'));
    assert.deepEqual(await step('undo'), { pinned: true, archived: false });
    assert.deepEqual(await step('redo'), { pinned: false, archived: false });
  } finally {
    await browser.close();
  }
});
