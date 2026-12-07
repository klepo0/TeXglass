'use strict';
// "Save as a note" on the scratch pad (src/scratchpad.js): the board kept as a
// note in the paper's margin (src/margin.js boardHtml), which syncs like the
// reader's other notes: strokes as paths, cards as cleaned HTML, pictures shrunk.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

let chromium = null;
try { ({ chromium } = require('playwright')); } catch (e) { /* not installed */ }

const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };
const DOC = '\\documentclass{article}\n\\newtheorem{theorem}{Theorem}[section]\n\\begin{document}\n\\section{Start}\n' +
  'Let $f$ be a smooth function on the line, and let $g$ be another one.\n\n' +
  '\\begin{theorem}\\label{main} Every smooth $f$ satisfies $\\|f\\|_\\infty \\le \\sqrt{C}$.\\end{theorem}\n\\begin{proof} Clear.\\end{proof}\n' +
  Array.from({ length: 30 }, (_, i) => `Paragraph ${i + 1} says something about $x_{${i}}$ and moves on.\n\n`).join('') + '\\end{document}';

async function serve(page) {
  await page.route('http://texglass.test/**', (route) => {
    const p = new URL(route.request().url()).pathname.replace(/^\//, '') || 'index.html';
    const file = path.join(ROOT, p);
    if (p === 'sw.js' || !fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
    route.fulfill({ body: fs.readFileSync(file), contentType: TYPES[path.extname(p)] || 'application/octet-stream' });
  });
}
const record = (page) => page.evaluate(() => {
  const k = Object.keys(localStorage).find((x) => x.startsWith('texglass:notes:'));
  return k ? JSON.parse(localStorage.getItem(k)) : null;
});

test('Save as a note: the board goes into the margin beside where you read, updates, opens large, and is cleaned', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const context = await browser.newContext({ viewport: { width: 1300, height: 850 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.addInitScript(() => localStorage.setItem('texglass:study', '1'));
    await serve(page);
    await page.goto('http://texglass.test/index.html');
    await page.waitForSelector('#preview h1, #preview h2, #preview .section');
    await page.setInputFiles('#file-input', { name: 'note-paper.tex', mimeType: 'text/x-tex', buffer: Buffer.from(DOC) });
    await page.waitForFunction(() => document.querySelectorAll('#preview .theorem[data-label]').length === 1);
    await page.evaluate(() => window.TeXglassViewer.insight().addPins([['label:main', 'self']]));

    await page.click('#scratch');
    const panel = page.getByRole('region', { name: 'Scratch pad' });
    await panel.waitFor();
    const board = panel.locator('.tg-sp-board');

    // empty: nothing to save
    await panel.getByRole('button', { name: 'Save as a note' }).click();
    await page.waitForFunction(() => /empty/.test(document.querySelector('.tg-sp-status').textContent));

    // a blue stroke, the pinned theorem and a big picture
    await panel.getByRole('radio', { name: 'Blue pen' }).click();
    const box = await board.boundingBox();
    await page.mouse.move(box.x + 40, box.y + 400);
    await page.mouse.down();
    for (let k = 1; k <= 12; k++) await page.mouse.move(box.x + 40 + k * 10, box.y + 400 + (k % 4) * 8);
    await page.mouse.up();
    await panel.locator('.tg-sp-add summary').click();
    await panel.getByRole('menuitem', { name: /Theorem 1\.1/ }).click();
    await board.locator('.tg-sp-card').waitFor();
    await page.evaluate(async () => {
      // a noisy 1400×1000 photo: large as a PNG
      const c = document.createElement('canvas'); c.width = 1400; c.height = 1000;
      const x = c.getContext('2d');
      const d = x.createImageData(1400, 1000);
      for (let i = 0; i < d.data.length; i++) d.data[i] = (i * 2654435761) >>> 24;
      x.putImageData(d, 0, 0);
      const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
      const dt = new DataTransfer();
      dt.items.add(new File([blob], 'p.png', { type: 'image/png' }));
      document.querySelector('.tg-sp-scroll').focus();
      document.querySelector('.tg-sp').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true }));
    });
    await board.locator('.tg-sp-img img').waitFor();

    // read a little way down, then save
    await page.evaluate(() => { const p = [...document.querySelectorAll('#preview p')].find((e) => /Paragraph 6 /.test(e.textContent)); p.scrollIntoView({ block: 'start' }); });
    await panel.getByRole('button', { name: 'Save as a note' }).click();
    const card = page.locator('.tg-mcard-user').filter({ has: page.locator('.tg-board') });
    await card.waitFor();
    assert.match(await panel.locator('.tg-sp-status').textContent(), /Saved as a note/);

    let r = await record(page);
    let notes = r.notes.filter((a) => a.board);
    assert.equal(notes.length, 1);
    const b = notes[0].board;
    assert.ok(JSON.stringify(b).length <= 200000, 'small enough for a note: ' + JSON.stringify(b).length);
    assert.equal(b.s.length, 1);
    assert.equal(b.s[0].c, 'blue');
    assert.match(b.s[0].d, /^M[\d. ]+Q/);
    assert.deepEqual(b.i.map((x) => x.k).sort(), ['card', 'img']);
    const img = b.i.find((x) => x.k === 'img');
    assert.match(img.src, /^data:image\/jpeg;base64,/, 'picture shrunk to JPEG');
    const card0 = b.i.find((x) => x.k === 'card');
    assert.ok(!/katex-mathml|<math|data-|\sid=/.test(card0.h), 'no MathML, data- or ids kept');
    assert.match(notes[0].anchor.quote + notes[0].anchor.suffix, /Paragraph [5-7] /, 'beside where the reader was: ' + notes[0].anchor.suffix);

    // drawn in the margin: scaled to the card, strokes coloured, maths drawn
    const shown = await card.evaluate((el) => {
      const bd = el.querySelector('.tg-board');
      const path = bd.querySelector('path.tg-sp-c-blue');
      return { w: bd.getBoundingClientRect().width, inner: bd.firstElementChild.getBoundingClientRect().width, stroke: getComputedStyle(path).stroke, katex: bd.querySelectorAll('.katex-html').length, img: bd.querySelector('img').naturalWidth };
    });
    assert.ok(Math.abs(shown.w - shown.inner) < 2, 'board scaled to the card: ' + JSON.stringify(shown));
    assert.notEqual(shown.stroke, 'none');
    assert.ok(shown.katex >= 1);
    assert.ok(shown.img > 0);
    // tapping it opens it large
    await card.locator('.tg-board').click();
    const dlg = page.getByRole('dialog', { name: 'Scratch pad note' });
    await dlg.waitFor();
    assert.ok((await dlg.locator('.tg-board').boundingBox()).width > 500);
    await page.keyboard.press('Escape');
    await dlg.waitFor({ state: 'detached' });

    // saving again updates that note; "Save as a new note" makes another
    await page.mouse.move(box.x + 40, box.y + 500);
    await page.mouse.down();
    await page.mouse.move(box.x + 140, box.y + 520);
    await page.mouse.up();
    await panel.getByRole('button', { name: 'Save as a note' }).click();
    await page.waitForFunction(() => /updated/.test(document.querySelector('.tg-sp-status').textContent));
    r = await record(page);
    notes = r.notes.filter((a) => a.board);
    assert.equal(notes.length, 1);
    assert.equal(notes[0].board.s.length, 2);
    await panel.locator('.tg-sp-more summary').click();
    await panel.getByRole('menuitem', { name: 'Save as a new note' }).click();
    await page.waitForFunction(() => document.querySelectorAll('.tg-mcard-user .tg-board').length === 2);

    // with the note deleted, Save as a note makes a new one again
    await card.first().locator('.tg-mcard-del').click();
    await page.waitForFunction(() => document.querySelectorAll('.tg-mcard-user .tg-board').length === 1);

    // All my notes: each board has an Open board button, also when its passage is gone; focus comes back to it
    await page.evaluate(() => {
      const m = window.TeXglassViewer.margin();
      const notes = m.notes();
      const b = notes.find((a) => a.board);
      m.setAnnotations(notes.concat([{ ...b, id: 'lostboard', anchor: { quote: 'words that are nowhere in this paper', prefix: '', suffix: '' } }]));
    });
    await page.getByRole('button', { name: 'All my notes', exact: true }).click();
    const list = page.locator('.tg-notebook');
    await list.waitFor();
    const opens = list.getByRole('button', { name: /^Open board/ });
    assert.equal(await opens.count(), 2);
    for (const name of [/^Open board: (?!passage not found)/, 'Open board: passage not found']) {
      await list.getByRole('button', { name }).click();
      await dlg.waitFor();
      assert.ok((await dlg.locator('.tg-board').boundingBox()).width > 500);
      await page.keyboard.press('Escape');
      await dlg.waitFor({ state: 'detached' });
      assert.match(await page.evaluate(() => document.activeElement.getAttribute('aria-label') || ''), /^Open board/);
    }
    // the thumbnail in the list opens it too
    await list.locator('.tg-board').first().click();
    await dlg.waitFor();
    await page.keyboard.press('Escape');
    await dlg.waitFor({ state: 'detached' });

    // a hostile board from a gist or file is drawn without its scripts, handlers or links
    const clean = await page.evaluate(() => {
      const html = window.TeXglassMargin.boardHtml({ v: 1, h: 300, s: [{ c: 'red', w: 2, d: 'M0 0L10 10' }, { c: 'x', d: 'M0 0"/><script>alert(1)</script>' }],
        i: [{ k: 'card', x: 0, y: 0, w: 300, t: '<b>t</b>', h: '<p onclick="x()">ok <a href="javascript:x()">a</a><img src="x" onerror="x()"><img src="https://example.org/f.png"><script>x()</script><iframe src="/"></iframe><span style="background:url(http://e)">s</span><svg><use href="#a"/><path d="M0 0"/></svg></p>' },
          { k: 'img', x: 0, y: 0, w: 100, src: 'javascript:alert(1)' }] }, document);
      const box = document.createElement('div');
      box.innerHTML = html;
      return { html, imgs: [...box.querySelectorAll('img')].map((i) => i.getAttribute('src')), paths: box.querySelectorAll('path').length };
    });
    assert.ok(!/script|onclick|onerror|javascript|iframe|url\(|<use|<a\b/i.test(clean.html), clean.html);
    assert.deepEqual(clean.imgs, [null, 'https://example.org/f.png']);
    assert.match(clean.html, /&lt;b&gt;t&lt;\/b&gt;/);
    assert.equal(clean.paths, 2, 'the good stroke and the card\'s own path; the broken stroke is dropped');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('Save as a note: a save in flight stays with its paper, and a note the browser could not store is not shown as saved', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const context = await browser.newContext({ viewport: { width: 1300, height: 850 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.addInitScript(() => localStorage.setItem('texglass:study', '1'));
    await serve(page);
    await page.goto('http://texglass.test/index.html');
    await page.waitForSelector('#preview h1, #preview h2, #preview .section');
    const open = async (name, doc) => {
      await page.setInputFiles('#file-input', { name, mimeType: 'text/x-tex', buffer: Buffer.from(doc) });
      await page.waitForFunction((n) => document.getElementById('file-name')?.textContent.includes(n), name);
      await page.waitForSelector('#preview .theorem');
    };
    await open('paper-a.tex', DOC);
    await page.click('#scratch');
    const panel = page.getByRole('region', { name: 'Scratch pad' });
    await panel.waitFor();
    const status = panel.locator('.tg-sp-status');
    const allBoards = () => page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('texglass:notes:'))
      .reduce((n, k) => n + JSON.parse(localStorage.getItem(k)).notes.filter((a) => a.board).length, 0));

    // a picture on paper A's board; its shrinking is slowed down, and paper B opens meanwhile
    await page.evaluate(async () => {
      const c = document.createElement('canvas'); c.width = 300; c.height = 200;
      c.getContext('2d').fillRect(0, 0, 300, 200);
      const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
      const dt = new DataTransfer();
      dt.items.add(new File([blob], 'a.png', { type: 'image/png' }));
      document.querySelector('.tg-sp-scroll').focus();
      document.querySelector('.tg-sp').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true }));
    });
    await panel.locator('.tg-sp-img img').waitFor();
    await page.evaluate(() => {
      const Img = window.Image;
      window.Image = class extends Img { set onload(f) { super.onload = () => setTimeout(f, 1500); } get onload() { return super.onload; } };
    });
    await panel.getByRole('button', { name: 'Save as a note' }).click();
    await open('paper-b.tex', DOC.replace('Start', 'Other start'));
    await page.waitForFunction(() => /Another paper opened/.test(document.querySelector('.tg-sp-status').textContent), null, { timeout: 8000 });
    assert.equal(await allBoards(), 0, 'no note under either paper');
    assert.equal(await page.locator('.tg-mcard-user .tg-board').count(), 0);
    assert.equal(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('texglass:scratch-note:')).length), 0, 'no link kept');

    // the browser's storage is full: no note shown as saved, and Save image offered
    await page.evaluate(() => {
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (k, v) {
        if (String(k).startsWith('texglass:notes:') && String(v).includes('"board"')) throw new DOMException('full', 'QuotaExceededError');
        return set.call(this, k, v);
      };
    });
    const box = await panel.locator('.tg-sp-board').boundingBox();
    await page.mouse.move(box.x + 40, box.y + 300);
    await page.mouse.down();
    await page.mouse.move(box.x + 160, box.y + 320);
    await page.mouse.up();
    await panel.getByRole('button', { name: 'Save as a note' }).click();
    await page.waitForFunction(() => /storage is full/.test(document.querySelector('.tg-sp-status').textContent), null, { timeout: 8000 });
    assert.match(await status.textContent(), /Save image/);
    assert.equal(await page.locator('.tg-mcard-user .tg-board').count(), 0, 'the note was taken back');
    assert.equal(await allBoards(), 0);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('Save as a note with pages: the note keeps only the page on screen, and each page updates its own note', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const context = await browser.newContext({ viewport: { width: 1300, height: 850 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.addInitScript(() => localStorage.setItem('texglass:study', '1'));
    await serve(page);
    await page.goto('http://texglass.test/index.html');
    await page.waitForSelector('#preview h1, #preview h2, #preview .section');
    await page.setInputFiles('#file-input', { name: 'note-pages.tex', mimeType: 'text/x-tex', buffer: Buffer.from(DOC) });
    await page.waitForFunction(() => document.querySelectorAll('#preview .theorem[data-label]').length === 1);
    await page.click('#scratch');
    const panel = page.getByRole('region', { name: 'Scratch pad' });
    await panel.waitFor();
    const board = panel.locator('.tg-sp-board');
    const line = async (y, colour) => {
      await panel.getByRole('radio', { name: colour + ' pen' }).click();
      const b = await board.boundingBox();
      await page.mouse.move(b.x + 40, b.y + y);
      await page.mouse.down();
      await page.mouse.move(b.x + 160, b.y + y + 10, { steps: 5 });
      await page.mouse.up();
    };
    const boards = async () => (await record(page)).notes.filter((a) => a.board).map((a) => a.board.s.map((x) => x.c).join(','));

    await line(200, 'Blue');
    await panel.getByRole('button', { name: '+ Page' }).click();
    await line(200, 'Red');
    await line(260, 'Red');
    await panel.getByRole('button', { name: 'Save as a note' }).click();
    await page.waitForFunction(() => /Saved as a note/.test(document.querySelector('.tg-sp-status').textContent));
    assert.deepEqual(await boards(), ['red,red'], 'page 2 only');

    await panel.getByRole('button', { name: 'Previous page' }).click();
    await panel.getByRole('button', { name: 'Save as a note' }).click();
    await page.waitForFunction(() => document.querySelectorAll('.tg-mcard-user .tg-board').length === 2);
    assert.deepEqual((await boards()).sort(), ['blue', 'red,red'], 'page 1 is a note of its own');

    // saving page 1 again updates page 1's note, not page 2's
    await line(320, 'Green');
    await panel.getByRole('button', { name: 'Save as a note' }).click();
    await page.waitForFunction(() => /updated/.test(document.querySelector('.tg-sp-status').textContent));
    assert.deepEqual((await boards()).sort(), ['blue,green', 'red,red']);
    const links = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('texglass:scratch-note:')).sort());
    assert.equal(links.length, 2);
    assert.ok(!links[0].includes('#') && links[1].includes('#'), 'page 1 keeps the link boards had before pages: ' + links);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
