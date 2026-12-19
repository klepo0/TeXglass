'use strict';
// With the margin folded (src/margin.js), each line with a note gets a dot at
// the right edge of the text; notes on one line share a dot, and clicking a dot
// brings the margin back and lights up that note's card. Runs in a real browser
// and is skipped where Playwright and a browser are not installed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const TeXglass = require('../src/texglass.js');

let chromium = null;
try { ({ chromium } = require('playwright')); } catch (e) { /* not installed */ }

const ROOT = path.join(__dirname, '..');
const filler = (n) => Array.from({ length: n }, (_, i) => `Filler paragraph ${i} with some words to take up room on the page.`).join('\n\n');

const DOC = String.raw`\documentclass{article}
\usepackage{todonotes}
\begin{document}
First words.\marginpar{Note one.}

${filler(6)}

Second place.\todo{Todo two.}\marginpar{Same line.}

${filler(6)}

Here is the reader target sentence.

${filler(30)}
\end{document}`;

test('folded margin: a dot beside each noted line, and a click opens the margin on that note', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const r = TeXglass.render(DOC, { sourceMap: true });
    const page = await browser.newPage({ viewport: { width: 1100, height: 700 } });
    await page.setContent(`<style>${fs.readFileSync(path.join(ROOT, 'styles.css'), 'utf8')}</style>` +
      `<main class="panes"><section class="pane" id="pane" style="height:700px;overflow:auto;position:relative"><article id="preview" class="document">${r.blocks.join('\n')}</article></section></main>`);
    await page.addScriptTag({ path: path.join(ROOT, 'src/scroll.js') });
    await page.addScriptTag({ path: path.join(ROOT, 'src/popover.js') });
    await page.addScriptTag({ path: path.join(ROOT, 'src/margin.js') });
    await page.evaluate(() => {
      window.folds = [];
      window.margin = TeXglassMargin.attach({
        pane: document.getElementById('pane'),
        doc: document.getElementById('preview'),
        study: true,
        files: () => ['paper.tex'],
        blocks: () => [],
        collapsed: true,
        onCollapse: (on) => window.folds.push(on),
      });
      window.margin.setAnnotations([{ id: 'mine1', note: 'My own note.', anchor: { quote: 'reader target sentence', prefix: 'Here is the ', suffix: '.' } }]);
    });

    // Four notes on three lines: three dots, the shared one marked as several.
    const dots = page.locator('.tg-mdot');
    await assert.doesNotReject(dots.first().waitFor({ state: 'visible' }));
    assert.equal(await dots.count(), 3);
    assert.deepEqual(await dots.evaluateAll((ds) => ds.map((d) => d.className.replace('tg-mdot ', ''))),
      ['tg-mdot-par', 'tg-mdot-todo tg-mdot-more', 'tg-mdot-mine']);

    // Each dot is level with its line and just right of the text.
    const geo = await page.evaluate(() => {
      const doc = document.getElementById('preview');
      const cs = getComputedStyle(doc);
      const edge = doc.getBoundingClientRect().left + doc.offsetWidth - parseFloat(cs.paddingRight);
      const find = (s) => {
        const w = document.createTreeWalker(doc, NodeFilter.SHOW_TEXT);
        let n;
        while ((n = w.nextNode())) {
          const i = n.data.indexOf(s);
          if (i >= 0) { const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + s.length); return r.getBoundingClientRect(); }
        }
        return null;
      };
      return ['First words', 'Second place', 'reader target'].map((s, i) => {
        const line = find(s);
        const d = document.querySelectorAll('.tg-mdot')[i].getBoundingClientRect();
        return { dy: Math.abs((d.top + d.height / 2) - (line.top + line.height / 2)), dx: d.left + d.width / 2 - edge };
      });
    });
    for (const g of geo) {
      assert.ok(g.dy < 10, 'dot level with its line: ' + JSON.stringify(g));
      assert.ok(g.dx > -4 && g.dx < 16, 'dot at the edge of the text: ' + JSON.stringify(g));
    }

    // No dots while the margin is open.
    await page.evaluate(() => window.margin.setCollapsed(false));
    assert.equal(await page.locator('.tg-mdot:visible').count(), 0);
    await page.evaluate(() => window.margin.setCollapsed(true));

    // Hovering a dot pops its note up beside it, without opening the margin.
    await dots.nth(0).hover();
    const pop = page.locator('.tg-mdot-pop');
    await pop.waitFor({ state: 'visible' });
    assert.match(await pop.textContent(), /Margin note\s*Note one\./);
    assert.equal(await page.evaluate(() => window.margin.collapsed()), true);
    assert.equal(await page.locator('.tg-mdot-pop.tg-sheet').count(), 0);
    const near = await page.evaluate(() => {
      const d = document.querySelectorAll('.tg-mdot')[0].getBoundingClientRect();
      const p = document.querySelector('.tg-mdot-pop .ref-popover-body').getBoundingClientRect();
      return Math.min(Math.abs(p.top - d.bottom), Math.abs(d.top - p.bottom));
    });
    assert.ok(near < 20, 'the popup sits by its dot: ' + near);
    // A shared dot shows every note on its line; the pointer can move into the popup.
    await dots.nth(1).hover();
    await page.waitForFunction(() => /Todo two/.test(document.querySelector('.tg-mdot-pop').textContent));
    assert.match(await pop.textContent(), /Same line\./);
    await pop.locator('.ref-popover-body').hover();
    await page.waitForTimeout(300);
    assert.equal(await pop.isVisible(), true, 'still open with the pointer in it');
    await page.mouse.move(5, 5);
    await pop.waitFor({ state: 'hidden' });
    // The reader's own note, with its highlight colour.
    await dots.nth(2).hover();
    await page.waitForFunction(() => /My own note/.test(document.querySelector('.tg-mdot-pop').textContent));
    assert.match(await pop.textContent(), /Your note/);

    // Clicking the reader's dot opens the margin and lights up that card.
    await dots.nth(2).click();
    await pop.waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(() => window.margin.collapsed()), false);
    assert.deepEqual(await page.evaluate(() => window.folds), [false]);
    const lit = await page.locator('.tg-mcard-pulse').textContent();
    assert.match(lit, /My own note/);
    assert.equal(await page.locator('.tg-mdot:visible').count(), 0);
  } finally {
    await browser.close();
  }
});

test('phone: a tap on a note dot shows the note in a sheet at the bottom', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const r = TeXglass.render(DOC, { sourceMap: true });
    const ctx = await browser.newContext({ viewport: { width: 390, height: 700 }, hasTouch: true, isMobile: true });
    const page = await ctx.newPage();
    await page.setContent(`<meta name="viewport" content="width=device-width, initial-scale=1"><style>${fs.readFileSync(path.join(ROOT, 'styles.css'), 'utf8')}</style>` +
      `<main class="panes"><section class="pane" id="pane" style="height:700px;overflow:auto;position:relative"><article id="preview" class="document">${r.blocks.join('\n')}</article></section></main>`);
    await page.addScriptTag({ path: path.join(ROOT, 'src/scroll.js') });
    await page.addScriptTag({ path: path.join(ROOT, 'src/popover.js') });
    await page.addScriptTag({ path: path.join(ROOT, 'src/margin.js') });
    await page.evaluate(() => {
      window.margin = TeXglassMargin.attach({
        pane: document.getElementById('pane'),
        doc: document.getElementById('preview'),
        study: true,
        files: () => ['paper.tex'],
        blocks: () => [],
      });
      window.margin.setOverlay(true);
      window.margin.setAnnotations([{ id: 'mine1', note: 'My own note.', anchor: { quote: 'reader target sentence', prefix: 'Here is the ', suffix: '.' } }]);
    });
    assert.equal(await page.evaluate(() => TeXglassPopover.sheet(window)), true);
    const dots = page.locator('.tg-mdot');
    await dots.first().waitFor({ state: 'visible' });
    await page.waitForTimeout(200); // the dots are placed again once the page has settled
    await dots.nth(2).tap();
    const sheet = page.locator('.tg-mdot-pop.tg-sheet');
    await sheet.waitFor({ state: 'visible' });
    assert.match(await sheet.textContent(), /My own note/);
    assert.equal(await page.evaluate(() => window.margin.collapsed()), true, 'the drawer stays closed');
    await page.waitForTimeout(300); // it slides up
    const box = await sheet.boundingBox();
    assert.ok(Math.abs(box.y + box.height - 700) < 2 && box.width >= 388, 'a sheet across the bottom: ' + JSON.stringify(box));
    // "Show in margin" opens the drawer on that note.
    await sheet.getByRole('button', { name: 'Show in margin' }).tap();
    await sheet.waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(() => window.margin.collapsed()), false);
    assert.match(await page.locator('.tg-mcard-pulse').textContent(), /My own note/);

    // The sheet follows its notes: a synced edit shows in it, and it closes
    // when they are gone (another paper opened, the note deleted elsewhere).
    await page.evaluate(() => window.margin.setCollapsed(true));
    await page.waitForTimeout(200);
    await dots.nth(2).tap();
    await sheet.waitFor({ state: 'visible' });
    await page.evaluate(() => window.margin.setAnnotations([{ id: 'mine1', note: 'Edited on my laptop.', anchor: { quote: 'reader target sentence', prefix: 'Here is the ', suffix: '.' } }]));
    assert.match(await sheet.textContent(), /Edited on my laptop/);
    assert.doesNotMatch(await sheet.textContent(), /My own note/);
    await page.evaluate(() => window.margin.setAnnotations([]));
    assert.equal(await sheet.isVisible(), false, 'its note was deleted');

    await page.waitForTimeout(200);
    await dots.nth(1).tap(); // the author's notes (the first dot sits under the margin's buttons)
    await sheet.waitFor({ state: 'visible' });
    assert.match(await sheet.textContent(), /Todo two/);
    // another paper, as the viewer opens one: new document, notes view reset, its notes
    await page.evaluate(() => {
      document.getElementById('preview').innerHTML = '<p>Another paper with no notes at all.</p>';
      window.margin.resetNoteView();
      window.margin.setAnnotations([]);
      window.margin.refresh();
    });
    assert.equal(await sheet.isVisible(), false, 'closed for the new paper');
  } finally {
    await browser.close();
  }
});
