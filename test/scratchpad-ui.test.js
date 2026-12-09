'use strict';
// The scratch pad (src/scratchpad.js): a board beside the paper to write on
// with a pen, docked left or right, with pinned results and pasted pictures,
// kept on this device and saved as a PNG.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const S = require('../src/scratchpad.js');

let chromium = null, webkit = null, devices = {};
try { ({ chromium, webkit, devices } = require('playwright')); } catch (e) { /* not installed */ }

const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };
const DOC = '\\documentclass{article}\n\\newtheorem{theorem}{Theorem}[section]\n\\newcommand{\\R}{\\mathbb{R}}\n\\begin{document}\n\\section{Start}\n' +
  'Let $f\\colon \\R \\to \\R$ be smooth.\n\\begin{equation}\\label{eq:a} \\int_0^1 f(x)\\,dx = \\frac{a}{b} \\end{equation}\n' +
  '\\begin{theorem}\\label{main} Every smooth $f$ satisfies $\\|f\\|_\\infty \\le \\sqrt{C}$.\\end{theorem}\n\\begin{proof} Clear.\\end{proof}\n\\end{document}';

test('pathOf, nearStroke, bounds and cleanHtml', () => {
  assert.equal(S.pathOf([1, 2]), 'M1 2l0.01 0');
  assert.equal(S.pathOf([0, 0, 10, 0]), 'M0 0L10 0');
  assert.match(S.pathOf([0, 0, 10, 0, 20, 10, 30, 10]), /^M0 0Q10 0 15 5Q20 10 25 10L30 10$/);
  const s = { c: 'ink', w: 2, p: [0, 0, 100, 0] };
  assert.equal(S.nearStroke(s, 50, 5, 5), true);
  assert.equal(S.nearStroke(s, 50, 20, 5), false);
  assert.equal(S.nearStroke(s, 50, 20, 5, 50, -20), true, 'fast sweep crosses the stroke');
  assert.equal(S.nearStroke(s, 90, 20, 5, 10, 20), false, 'parallel swipe does not erase distant ink');
  assert.equal(S.nearStroke({ p: [50, 5] }, 90, 0, 5, 10, 0), true, 'fast sweep can erase a dot');
  assert.equal(S.nearStroke({ p: [10, 10] }, 12, 12, 5), true);
  assert.equal(S.bounds({ s: [s, { p: [0, 0, 5, 300] }], i: [{ id: 'a', y: 100 }] }, new Map([['a', 50]])), 300);
  assert.equal(S.bounds({ s: [], i: [{ id: 'a', y: 400 }] }, new Map([['a', 50]])), 450);
});

test('lasso geometry follows the outline rather than its bounding rectangle', () => {
  const outline = [10, 10, 50, 10, 50, 20, 20, 20, 20, 50, 10, 50];
  assert.equal(S.lassoHits(outline, [0, 15, 80, 15]), true, 'both stroke samples are outside but the ink crosses');
  assert.equal(S.lassoHits(outline, [30, 30, 45, 45]), false, 'stroke inside the bounding box but outside the lasso');
  assert.equal(S.lassoHits(outline, [15, 35]), true, 'a dot in the lasso');
});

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
  await page.setInputFiles('#file-input', { name: 'scratch-paper.tex', mimeType: 'text/x-tex', buffer: Buffer.from(DOC) });
  await page.waitForFunction(() => document.querySelectorAll('#preview .theorem[data-label]').length === 1);
}

test('iPad: pen writes, fingers scroll, pinned theorem and pasted picture as cards, left/right, kept, PNG', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const ipad = devices['iPad Pro 11 landscape'] || { viewport: { width: 1194, height: 834 }, hasTouch: true, isMobile: true };
    const context = await browser.newContext({ ...ipad, acceptDownloads: true });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await serve(page);
    await openDoc(page);
    await page.evaluate(() => window.TeXglassViewer.insight().addPins([['label:main', 'self']]));

    await page.tap('#scratch');
    const panel = page.getByRole('region', { name: 'Scratch pad' });
    await panel.waitFor();
    assert.equal(await page.getAttribute('#scratch', 'aria-pressed'), 'true');
    const order = await page.evaluate(() => [...document.getElementById('panes').children].filter((e) => !e.hidden && e.getClientRects().length)
      .sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left).map((e) => e.className.split(' ')[0]));
    assert.equal(order[order.length - 1], 'tg-sp', 'docked on the right at first');

    const board = panel.locator('.tg-sp-board');
    const box = await board.boundingBox();
    const cdp = await context.newCDPSession(page);
    const pen = (type, x, y) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, pointerType: 'pen' });
    const x0 = box.x + 60, y0 = box.y + 300;
    await pen('mousePressed', x0, y0);
    for (let k = 1; k <= 10; k++) await pen('mouseMoved', x0 + k * 8, y0 + (k % 3) * 6);
    await pen('mouseReleased', x0 + 80, y0);
    assert.equal(await board.locator('.tg-sp-ink path').count(), 1);
    assert.match(await board.locator('.tg-sp-ink path').getAttribute('d'), /^M\S+ \S+Q/);

    // once a pen has written, a finger does not write: it scrolls
    const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id: id + 7 })) });
    await touch('touchStart', [[x0, y0 + 200]]);
    for (let k = 1; k <= 6; k++) await touch('touchMove', [[x0, y0 + 200 - k * 30]]);
    await touch('touchEnd', []);
    assert.equal(await board.locator('.tg-sp-ink path').count(), 1, 'the palm wrote nothing');
    assert.ok(await panel.locator('.tg-sp-scroll').evaluate((e) => e.scrollTop) > 0, 'the finger scrolled the board');
    await panel.locator('.tg-sp-scroll').evaluate((e) => { e.scrollTop = 0; });

    // a hand coming down while the pen writes does not stop the stroke
    await pen('mousePressed', x0, y0 + 60);
    for (let k = 1; k <= 3; k++) await pen('mouseMoved', x0 + k * 10, y0 + 60);
    const partial = (await board.locator('.tg-sp-ink path').last().getAttribute('d')).length;
    await touch('touchStart', [[x0 + 200, y0 + 250]]);
    await touch('touchMove', [[x0 + 200, y0 + 230]]);
    for (let k = 4; k <= 9; k++) await pen('mouseMoved', x0 + k * 10, y0 + 60 + k);
    await touch('touchEnd', []);
    await pen('mouseMoved', x0 + 100, y0 + 70);
    await pen('mouseReleased', x0 + 100, y0 + 70);
    assert.equal(await board.locator('.tg-sp-ink path').count(), 2, 'one new stroke, nothing from the hand');
    assert.ok((await board.locator('.tg-sp-ink path').last().getAttribute('d')).length > partial + 40, 'the stroke went on after the hand landed');
    assert.equal(await panel.locator('.tg-sp-scroll').evaluate((e) => e.scrollTop), 0, 'the hand did not scroll');
    await panel.getByRole('button', { name: 'Undo' }).tap();
    assert.equal(await board.locator('.tg-sp-ink path').count(), 1);

    // red pen, then the eraser rubs out the first stroke
    await panel.getByRole('radio', { name: 'Red pen' }).tap();
    await pen('mousePressed', x0, y0 + 120);
    for (let k = 1; k <= 6; k++) await pen('mouseMoved', x0 + k * 10, y0 + 120);
    await pen('mouseReleased', x0 + 60, y0 + 120);
    assert.equal(await board.locator('.tg-sp-ink path.tg-sp-c-red').count(), 1);
    await panel.getByRole('radio', { name: 'Eraser' }).tap();
    await pen('mousePressed', x0 + 40, y0 - 20);
    for (let k = 1; k <= 8; k++) await pen('mouseMoved', x0 + 40, y0 - 20 + k * 6);
    await pen('mouseReleased', x0 + 40, y0 + 30);
    assert.equal(await board.locator('.tg-sp-ink path').count(), 1);
    assert.equal(await board.locator('.tg-sp-ink path.tg-sp-c-red').count(), 1, 'only the black stroke went');
    await panel.getByRole('button', { name: 'Undo' }).tap();
    assert.equal(await board.locator('.tg-sp-ink path').count(), 2, 'undo brings it back');

    // the pinned theorem, maths drawn
    await panel.locator('.tg-sp-add summary').tap();
    await panel.getByRole('menuitem', { name: /Theorem 1\.1/ }).tap();
    const card = board.locator('.tg-sp-card').first();
    await card.waitFor();
    assert.match(await card.locator('.tg-sp-title').textContent(), /Theorem 1\.1/);
    assert.ok(await card.locator('.katex .katex-html').count() >= 2, 'maths drawn on the card');
    assert.equal(await card.locator('[id], button:not(.tg-sp-x)').count(), 0, 'no ids or paper buttons copied');

    // a block of the paper: tap it, then To scratch pad
    await page.locator('#preview .math-display').first().tap();
    await page.locator('.tg-sp-grab').tap();
    assert.equal(await board.locator('.tg-sp-card').count(), 2);
    assert.match(await board.locator('.tg-sp-card').nth(1).locator('.tg-sp-title').textContent(), /Equation|Formula/);

    // a picture pasted
    await page.evaluate(async () => {
      const c = document.createElement('canvas'); c.width = 40; c.height = 30;
      const x = c.getContext('2d'); x.fillStyle = '#d00'; x.fillRect(0, 0, 40, 30);
      const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
      const dt = new DataTransfer();
      dt.items.add(new File([blob], 'p.png', { type: 'image/png' }));
      document.querySelector('.tg-sp-scroll').focus();
      document.querySelector('.tg-sp').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true }));
    });
    await board.locator('.tg-sp-img img').waitFor();
    assert.match(await board.locator('.tg-sp-img img').getAttribute('src'), /^data:image\/png/);

    // cards move by their bar
    const before = await card.boundingBox();
    const bar = await card.locator('.tg-sp-bar').boundingBox();
    await touch('touchStart', [[bar.x + 60, bar.y + 8]]);
    for (let k = 1; k <= 5; k++) await touch('touchMove', [[bar.x + 60, bar.y + 8 + k * 20]]);
    await touch('touchEnd', []);
    assert.ok((await card.boundingBox()).y > before.y + 60, 'card moved down');

    // to the left, and remembered
    await panel.locator('.tg-sp-more summary').tap();
    await panel.getByRole('menuitem', { name: 'Move to the left' }).tap();
    const left = await page.evaluate(() => document.querySelector('.tg-sp').getBoundingClientRect().left);
    assert.ok(left < 5, 'docked on the left');

    // PNG of the board, with the cards' maths drawn (dark pixels inside the card)
    const png = await page.evaluate(async () => {
      const pad = document.querySelector('.tg-sp');
      const blob = await window.TeXglassViewer.scratch().exportBlob();
      const img = await createImageBitmap(blob);
      const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
      const x = c.getContext('2d'); x.drawImage(img, 0, 0);
      const card = pad.querySelector('.tg-sp-card');
      const b = pad.querySelector('.tg-sp-board').getBoundingClientRect(), r = card.getBoundingClientRect();
      const s = 1200 / b.width;
      const d = x.getImageData((r.left - b.left) * s, (r.top - b.top) * s + 40, r.width * s, Math.max(1, r.height * s - 40)).data;
      let dark = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] < 200) dark++;
      return { type: blob.type, w: img.width, dark };
    });
    assert.equal(png.type, 'image/png');
    assert.equal(png.w, 1200);
    assert.ok(png.dark > 200, 'text and maths painted: ' + png.dark);
    const download = page.waitForEvent('download');
    await panel.getByRole('button', { name: 'Save image' }).click();
    assert.match((await download).suggestedFilename(), /^scratch-.*\.png$/);

    // closed and opened again after a reload: the same board, on the left
    await panel.getByRole('button', { name: 'Close the scratch pad' }).tap();
    await page.waitForTimeout(500);
    await page.reload();
    await page.setInputFiles('#file-input', { name: 'scratch-paper.tex', mimeType: 'text/x-tex', buffer: Buffer.from(DOC) });
    await page.waitForSelector('#preview .theorem');
    await page.tap('#scratch');
    await page.waitForFunction(() => document.querySelectorAll('.tg-sp-item').length === 3 && document.querySelectorAll('.tg-sp-ink path').length === 2);
    assert.ok(await page.evaluate(() => document.querySelector('.tg-sp').getBoundingClientRect().left) < 5);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('two tabs: a tab that never wrote does not wipe the board; both tabs\' strokes are kept', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const context = await browser.newContext({ viewport: { width: 1200, height: 800 } });
    const [a, b] = [await context.newPage(), await context.newPage()];
    for (const page of [a, b]) { await serve(page); await openDoc(page); await page.click('#scratch'); await page.waitForSelector('.tg-sp-board'); }
    const strokes = (page) => page.evaluate(() => window.TeXglassViewer.scratch().board().s.length);
    async function scribble(page, dy) {
      const box = await page.locator('.tg-sp-board').boundingBox();
      await page.mouse.move(box.x + 40, box.y + 100 + dy);
      await page.mouse.down();
      for (let k = 1; k <= 6; k++) await page.mouse.move(box.x + 40 + k * 12, box.y + 100 + dy + (k % 2) * 6);
      await page.mouse.up();
    }
    const saved = (page) => page.evaluate(() => new Promise((res) => {
      const req = indexedDB.open('texglass-scratch', 1);
      req.onsuccess = () => {
        const all = req.result.transaction('boards').objectStore('boards').getAll();
        all.onsuccess = () => res(all.result.map((x) => x.s.length));
      };
    }));
    // A writes; B, open since before, closes its untouched pad
    await scribble(a, 0);
    await a.click('[data-sp="close"]');
    await a.waitForFunction(() => true);
    await a.waitForTimeout(300);
    assert.deepEqual(await saved(a), [1]);
    await b.click('[data-sp="close"]');
    await b.waitForTimeout(300);
    assert.deepEqual(await saved(b), [1], 'the untouched tab wrote nothing');
    // B opens again: it reads A's stroke
    await b.click('#scratch');
    await b.waitForFunction(() => window.TeXglassViewer.scratch().board().s.length === 1);
    // both write without seeing each other's latest: both strokes are kept
    await a.click('#scratch');
    await a.waitForFunction(() => window.TeXglassViewer.scratch().board().s.length === 1);
    await a.evaluate(() => { window.BroadcastChannel = undefined; });
    await scribble(a, 80);
    await scribble(b, 160);
    await a.click('[data-sp="close"]');
    await a.waitForTimeout(300);
    await b.click('[data-sp="close"]');
    await b.waitForTimeout(400);
    assert.deepEqual(await saved(b), [3], 'A\'s and B\'s new strokes both saved');
    assert.equal(await strokes(b), 3, 'and B shows A\'s stroke too');
  } finally { await browser.close(); }
});

const openBoard = async ctx => { const p=await ctx.newPage(); await serve(p); await openDoc(p); await p.click('#scratch'); await p.waitForTimeout(240); return p; };
const ink = p => p.locator('.tg-sp-ink path');
async function stroke(p, y, release=true) {
  const b=await p.locator('.tg-sp-board').boundingBox();
  await p.mouse.move(b.x+75,b.y+y); await p.mouse.down(); await p.mouse.move(b.x+130,b.y+y+15,{steps:4});
  if(release) await p.mouse.up();
}
test('undo only the stroke this tab drew, after merging both tabs', { skip: !chromium && 'Playwright is not installed' }, async (t)=>{
  let br;
  try { br=await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const ctx=await br.newContext({viewport:{width:1440,height:900}});
    const a=await openBoard(ctx),b=await openBoard(ctx);
    await stroke(a,140,false);
    await stroke(b,230);
    const c=await openBoard(ctx); await ink(c).waitFor({timeout:4500});
    const expected=await ink(c).getAttribute('d');
    await a.mouse.up();
    await a.waitForFunction(()=>document.querySelectorAll('.tg-sp-ink path').length===2);
    await a.getByRole('button',{name:'Undo',exact:true}).click();
    await a.waitForTimeout(650);
    const d=await openBoard(ctx);
    assert.deepEqual(await ink(d).evaluateAll(els=>els.map(e=>e.getAttribute('d'))),[expected]);
  } finally {await br.close();}
});
test('simultaneous scratchpad writes keep both strokes in the actual IndexedDB', { skip: !chromium && 'Playwright is not installed' }, async (t)=>{
  let br;
  try { br=await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const ctx=await br.newContext({viewport:{width:1440,height:900}});
    const a=await openBoard(ctx),b=await openBoard(ctx);
    for(const p of [a,b]) await p.evaluate(()=>{
      const real=IDBDatabase.prototype.transaction;
      IDBDatabase.prototype.transaction=function(name,mode,...rest){
        const tx=real.call(this,name,mode,...rest);
        if(this.name==='texglass-scratch'&&mode==='readwrite'&&!window.releaseScratchRead) {
          window.releaseScratchRead=()=>{}; // atomic writer does not need a read barrier
        }
        if(this.name==='texglass-scratch'&&mode==='readonly'&&!window.releaseScratchRead){
          Object.defineProperty(tx,'oncomplete',{set(fn){tx.addEventListener('complete',(e)=>{window.releaseScratchRead=()=>fn.call(tx,e);},{once:true});}});
        }
        return tx;
      };
    });
    await stroke(a,140); await stroke(b,230);
    await Promise.all([a,b].map(p=>p.waitForFunction(()=>typeof window.releaseScratchRead==='function')));
    await Promise.all([a,b].map(p=>p.evaluate(()=>window.releaseScratchRead())));
    await b.waitForTimeout(650);
    const c=await openBoard(ctx);
    assert.equal(await ink(c).count(),2);
  } finally {await br.close();}
});

test('an existing card move from one tab is not undone by writing ink in the other', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const context = await browser.newContext({viewport:{width:1440,height:900}});
    const open = async () => { const p=await context.newPage(); await serve(p); await openDoc(p); await p.click('#scratch'); return p; };
    const a=await open();
    await a.evaluate(() => window.TeXglassViewer.scratch().addBlock(document.querySelector('#preview .math-display')));
    const card=p=>p.locator('.tg-sp-card').first();
    const top=p=>card(p).evaluate(el=>parseFloat(el.style.top));
    const aY=await top(a);
    await a.waitForTimeout(450);
    const b=await open();
    await card(b).waitFor({timeout:4000});
    assert.equal(await top(b),aY);
    const r=await card(a).locator('.tg-sp-bar').boundingBox();
    await a.mouse.move(r.x+56,r.y+9); await a.mouse.down(); await a.mouse.move(r.x+56,r.y+95,{steps:4}); await a.mouse.up();
    const moved=await top(a);
    assert.ok(moved>aY+30);
    await a.waitForTimeout(650);
    const c=await open();
    await card(c).waitFor({timeout:4000});
    assert.equal(await top(c),moved,'the drag was persisted before the other tab writes');
    const bb=await b.locator('.tg-sp-board').boundingBox();
    await b.mouse.move(bb.x+70,bb.y+250); await b.mouse.down(); await b.mouse.move(bb.x+130,bb.y+268,{steps:5}); await b.mouse.up();
    await b.waitForTimeout(650);
    const d=await open();
    await card(d).waitFor({timeout:4000});
    assert.equal(await top(d),moved,'writing ink in another tab should not revert the persisted position');
  } finally { await browser.close(); }
});

test('normalize and pageRows: old one-page boards and rows whose page has gone', () => {
  const old = S.normalize({ v: 1, h: 2200, s: [{ p: [0, 0] }], i: [{ id: 'a', y: 0 }] });
  assert.deepEqual(old.p, [{ id: 'p0', o: 0, h: 2200 }]);
  assert.equal(S.pageRows(old, 'p0').s.length, 1);
  const b = S.normalize({ s: [{ pg: 'x', p: [0, 0] }, { pg: 'gone', p: [1, 1] }, { p: [2, 2] }], i: [], p: [{ id: 'x', o: 1, h: 1400 }, { id: 'p0', o: 0, h: 1400 }] });
  assert.equal(S.pageRows(b, 'x').s.length, 1);
  assert.equal(S.pageRows(b, 'p0').s.length, 2, 'a stroke on a deleted page shows on the first page');
});

test('pages: add, go between, delete with confirm and undo, old board kept, each page its own PNG; pen eraser button and eraser toggling', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const context = await browser.newContext({ viewport: { width: 1300, height: 900 }, acceptDownloads: true });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await serve(page);
    await openDoc(page);
    // a board saved before pages existed: no page list, no page on its strokes
    await page.click('#scratch');
    const panel = page.getByRole('region', { name: 'Scratch pad' });
    await panel.waitFor();
    await page.evaluate(() => new Promise((res) => {
      const key = window.TeXglassViewer.scratch().key();
      const req = indexedDB.open('texglass-scratch', 1);
      req.onsuccess = () => {
        const tx = req.result.transaction('boards', 'readwrite');
        tx.objectStore('boards').put({ v: 1, h: 1400, rev: 3, s: [{ c: 'green', w: 2.4, p: [40, 500, 200, 520] }], i: [] }, key);
        tx.oncomplete = () => { req.result.close(); res(); };
      };
    }));
    await page.click('#scratch');
    await page.click('#scratch');
    await page.waitForFunction(() => document.querySelectorAll('.tg-sp-ink path.tg-sp-c-green').length === 1);
    const pad = () => page.evaluate(() => { const s = window.TeXglassViewer.scratch(); return { pages: s.pages(), page: s.page(), s: s.board().s.length, p: s.board().p.length }; });
    const pageNo = panel.locator('.tg-sp-pageno');
    assert.equal(await pageNo.textContent(), 'Page 1 of 1');
    assert.ok(await panel.getByRole('button', { name: 'Delete page' }).isDisabled(), 'the only page cannot be deleted');

    const board = panel.locator('.tg-sp-board');
    async function scribble(y, opts = {}) {
      const b = await board.boundingBox();
      await page.mouse.move(b.x + 60, b.y + y);
      await page.mouse.down(opts);
      await page.mouse.move(b.x + 160, b.y + y + 10, { steps: 6 });
      await page.mouse.up(opts);
    }
    await scribble(200);
    assert.equal(await board.locator('.tg-sp-ink path').count(), 2, 'the old board\'s stroke and a new one');

    // a second page, after this one: empty, and the first keeps its stroke
    await panel.getByRole('button', { name: '+ Page' }).click();
    assert.equal(await pageNo.textContent(), 'Page 2 of 2');
    assert.equal(await board.locator('.tg-sp-ink path').count(), 0);
    await scribble(150);
    await scribble(260);
    assert.equal(await board.locator('.tg-sp-ink path').count(), 2);
    await panel.getByRole('button', { name: 'Previous page' }).click();
    assert.equal(await pageNo.textContent(), 'Page 1 of 2');
    assert.equal(await board.locator('.tg-sp-ink path').count(), 2);
    // the eraser rubs out only this page's strokes
    await panel.getByRole('radio', { name: 'Eraser' }).click();
    await scribble(200);
    assert.equal(await board.locator('.tg-sp-ink path').count(), 1);
    assert.equal((await pad()).s, 3, 'page 2 untouched');
    // tapping the eraser again: back to the pen you had
    await panel.getByRole('radio', { name: 'Eraser' }).click();
    assert.equal(await panel.getByRole('radio', { name: 'Black pen' }).getAttribute('aria-checked'), 'true');
    await panel.getByRole('radio', { name: 'Blue pen' }).click();
    await page.keyboard.press('e');
    assert.equal(await panel.getByRole('radio', { name: 'Eraser' }).getAttribute('aria-checked'), 'true', 'E: the eraser');
    await page.keyboard.press('e');
    assert.equal(await panel.getByRole('radio', { name: 'Blue pen' }).getAttribute('aria-checked'), 'true', 'E again: the blue pen');
    await panel.getByRole('button', { name: 'Undo' }).click();
    assert.equal(await board.locator('.tg-sp-ink path').count(), 2, 'undo brings the rubbed-out stroke back');

    // a pen's eraser end (button 5, buttons 32) rubs out without choosing the eraser
    await page.evaluate(() => {
      // CDP cannot press a pen's eraser button: dispatch it as the browser would
      const el = document.querySelector('.tg-sp-board'), r = el.getBoundingClientRect();
      el.setPointerCapture = () => {}; // no real pointer to capture
      const ev = (type, y, buttons) => el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 41, pointerType: 'pen', isPrimary: true, button: type === 'pointermove' ? -1 : 5, buttons, clientX: r.left + 110, clientY: r.top + y }));
      ev('pointerdown', 180, 32);
      for (let y = 184; y <= 240; y += 4) ev('pointermove', y, 32);
      ev('pointerup', 240, 0);
    });
    assert.equal(await board.locator('.tg-sp-ink path').count(), 1, 'the eraser end rubbed out the stroke');
    assert.equal(await panel.getByRole('radio', { name: 'Blue pen' }).getAttribute('aria-checked'), 'true', 'and the pen is still blue');
    await panel.getByRole('button', { name: 'Undo' }).click();

    // holding the eraser button down (a finger) makes the pen rub out until it lets go
    await page.evaluate(async () => {
      const btn = document.querySelector('.tg-sp-eraser');
      btn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 9, pointerType: 'touch', isPrimary: true, buttons: 1 }));
      await new Promise((r) => setTimeout(r, 400));
    });
    assert.ok(await board.evaluate((e) => e.classList.contains('tg-sp-erasing')));
    await scribble(200);
    assert.equal(await board.locator('.tg-sp-ink path').count(), 1, 'held: the pen rubbed out');
    await page.evaluate(() => document.querySelector('.tg-sp-eraser').dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 9, pointerType: 'touch', isPrimary: true })));
    await page.evaluate(() => document.querySelector('.tg-sp-eraser').click()); // the click a lift can make is no tap
    assert.equal(await panel.getByRole('radio', { name: 'Blue pen' }).getAttribute('aria-checked'), 'true', 'let go: the blue pen again');
    await scribble(320);
    assert.equal(await board.locator('.tg-sp-ink path.tg-sp-c-blue').count(), 1, 'and it writes');

    // a finger lifting mid-stroke stops the rubbing out at once: the rest of that stroke rubs out nothing
    await page.evaluate(async () => {
      document.querySelector('.tg-sp-eraser').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 10, pointerType: 'touch', isPrimary: true, buttons: 1 }));
      await new Promise((r) => setTimeout(r, 400));
    });
    {
      const bb = await board.boundingBox();
      await page.mouse.move(bb.x + 110, bb.y + 312);
      await page.mouse.down();
      await page.mouse.move(bb.x + 110, bb.y + 340, { steps: 6 });
      assert.equal(await board.locator('.tg-sp-ink path.tg-sp-c-blue').count(), 0, 'held: the blue stroke rubbed out');
      await page.evaluate(() => document.querySelector('.tg-sp-eraser').dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 10, pointerType: 'touch', isPrimary: true })));
      await page.mouse.move(bb.x + 110, bb.y + 450, { steps: 12 });
      await page.mouse.up();
      assert.equal(await board.locator('.tg-sp-ink path.tg-sp-c-green').count(), 1, 'after the finger lifted, the same stroke did not rub out the green one');
      assert.equal(await board.locator('.tg-sp-ink path').count(), 1, 'and wrote nothing');
    }
    await panel.getByRole('button', { name: 'Undo' }).click();
    assert.equal(await board.locator('.tg-sp-ink path.tg-sp-c-blue').count(), 1);

    // each page as its own picture
    await panel.locator('.tg-sp-more summary').click();
    const downloads = [];
    page.on('download', (d) => downloads.push(d.suggestedFilename()));
    const files = [];
    page.on('download', async (d) => files.push([d.suggestedFilename(), fs.readFileSync(await d.path())]));
    // turning the page while the pictures are drawn changes nothing in them
    await page.evaluate(() => {
      document.querySelector('[data-sp="export-all"]').click();
      document.querySelector('[data-sp="next"]').click();
      document.querySelector('[data-sp="prev"]').click();
    });
    await page.waitForFunction(() => /Saved 2 pictures/.test(document.querySelector('.tg-sp-status').textContent));
    await page.waitForTimeout(500);
    assert.equal(downloads.length, 2);
    files.sort((x, y) => (x[0] < y[0] ? -1 : 1));
    assert.ok(!files[0][1].equals(files[1][1]), 'page 1 and page 2 are different pictures');
    assert.match(downloads.sort()[0], /^scratch-.+-p1\.png$/);
    assert.match(downloads[1], /^scratch-.+-p2\.png$/);
    assert.equal(await pageNo.textContent(), 'Page 1 of 2', 'back on the page you were on');

    // deleting a page with work on it asks once more on the button, then Undo brings it back
    await panel.getByRole('button', { name: 'Next page' }).click();
    await panel.getByRole('button', { name: 'Delete page' }).click();
    assert.equal(await pageNo.textContent(), 'Page 2 of 2', 'not yet');
    await panel.getByRole('button', { name: 'Delete page 2?' }).click();
    assert.equal(await pageNo.textContent(), 'Page 1 of 1');
    assert.equal((await pad()).s, 2, 'its strokes went with it');
    await panel.locator('.tg-sp-status').getByRole('button', { name: 'Undo' }).click();
    assert.equal(await pageNo.textContent(), 'Page 2 of 2', 'undo: the page is back, on screen');
    assert.equal(await board.locator('.tg-sp-ink path').count(), 2);

    // kept after a reload, in order
    await page.waitForTimeout(500);
    await page.reload();
    await page.setInputFiles('#file-input', { name: 'scratch-paper.tex', mimeType: 'text/x-tex', buffer: Buffer.from(DOC) });
    await page.waitForSelector('#preview .theorem');
    await page.click('#scratch');
    await page.waitForFunction(() => document.querySelector('.tg-sp-pageno').textContent === 'Page 1 of 2');
    assert.equal(await board.locator('.tg-sp-ink path').count(), 2, 'page 1: the old board\'s stroke and the blue one');
    await panel.getByRole('button', { name: 'Next page' }).click();
    assert.equal(await board.locator('.tg-sp-ink path').count(), 2);

    // a picture pasted on page 2 lands on page 2, even if page 1 is on screen by the time it is read
    await page.evaluate(async () => {
      const c = document.createElement('canvas'); c.width = 40; c.height = 30;
      c.getContext('2d').fillRect(0, 0, 40, 30);
      const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
      const dt = new DataTransfer();
      dt.items.add(new File([blob], 'p.png', { type: 'image/png' }));
      document.querySelector('.tg-sp-scroll').focus();
      document.querySelector('.tg-sp').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true }));
      document.querySelector('[data-sp="prev"]').click();
    });
    await page.waitForFunction(() => /Added to page 2/.test(document.querySelector('.tg-sp-status').textContent));
    assert.equal(await pageNo.textContent(), 'Page 1 of 2');
    assert.equal(await board.locator('.tg-sp-item.tg-sp-img').count(), 0, 'nothing landed on page 1');
    await panel.getByRole('button', { name: 'Next page' }).click();
    assert.equal(await board.locator('.tg-sp-item.tg-sp-img').count(), 1, 'it is on page 2');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('another paper opened while a paste or a Save image is pending: the paste is not put on its board, the picture keeps its own name', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const context = await browser.newContext({ viewport: { width: 1300, height: 900 }, acceptDownloads: true });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await serve(page);
    await openDoc(page);
    const openPaper = async (name) => {
      await page.setInputFiles('#file-input', { name, mimeType: 'text/x-tex', buffer: Buffer.from(DOC.replace('Start', name)) });
      await page.waitForFunction((n) => (document.querySelector('#preview').textContent || '').includes(n), name);
    };
    await openPaper('alpha-paper.tex');
    await page.click('#scratch');
    await page.waitForSelector('.tg-sp-board');
    const keyA = await page.evaluate(() => window.TeXglassViewer.scratch().key());

    // pictures and canvases take their time from here on
    await page.evaluate(() => {
      const Real = window.Image;
      window.Image = function () {
        const img = new Real();
        let onload = null;
        Object.defineProperty(img, 'onload', { set(fn) { onload = fn; }, get() { return onload; } });
        img.addEventListener('load', () => setTimeout(() => onload && onload.call(img), 1200));
        return img;
      };
      const toBlob = HTMLCanvasElement.prototype.toBlob;
      HTMLCanvasElement.prototype.toBlob = function (cb, ...rest) { return toBlob.call(this, (b) => setTimeout(() => cb(b), 1200), ...rest); };
    });

    // Save image on A, then B opens before the picture is ready
    const download = page.waitForEvent('download');
    await page.click('[data-sp="export"]');
    // a paste on A, then B opens before the picture is read
    await page.evaluate(async () => {
      const c = document.createElement('canvas'); c.width = 40; c.height = 30;
      c.getContext('2d').fillRect(0, 0, 40, 30);
      const blob = await new Promise((r) => HTMLCanvasElement.prototype.toBlob.call(c, r, 'image/png'));
      const dt = new DataTransfer();
      dt.items.add(new File([blob], 'p.png', { type: 'image/png' }));
      document.querySelector('.tg-sp-scroll').focus();
      document.querySelector('.tg-sp').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true }));
    });
    await openPaper('beta-paper.tex');
    const name = (await download).suggestedFilename();
    assert.match(name, /alpha/i, 'the picture of A is named after A: ' + name);
    await page.waitForFunction((k) => window.TeXglassViewer.scratch().key() !== k, keyA);
    await page.waitForFunction(() => /another paper/.test(document.querySelector('.tg-sp-status').textContent), null, { timeout: 5000 });
    assert.equal(await page.locator('.tg-sp-item').count(), 0, 'nothing of A\'s on B\'s board');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('isScribble and scribbledOut: back and forth over writing, not handwriting', () => {
  // back and forth across x = 0…60, drifting down 2 per pass
  const zig = (passes, w = 60, drift = 2) => {
    const p = [];
    for (let k = 0; k <= passes; k++) for (let j = 0; j < 6; j++) {
      const t = j / 6, x = k % 2 ? w * (1 - t) : w * t;
      p.push(100 + x, 100 + (k + t) * drift);
    }
    return p;
  };
  assert.equal(S.isScribble(zig(6)), true, 'six passes across');
  assert.equal(S.isScribble(zig(2)), false, 'there and back twice is not a scribble');
  assert.equal(S.isScribble(zig(6, 6)), false, 'too small to be meant');
  // vertical scribble
  assert.equal(S.isScribble(zig(6).map((v, i, a) => (i % 2 ? a[i - 1] : a[i + 1]))), true, 'up and down works too');
  // "mmmm": many turns, but every turn moves on
  const m = [];
  for (let k = 0; k < 12; k++) m.push(100 + k * 5, k % 2 ? 100 : 115);
  assert.equal(S.isScribble(m), false, 'handwriting that turns but moves on');
  assert.equal(S.isScribble([0, 0, 50, 0, 100, 0]), false, 'a line');

  const word = { c: 'ink', w: 2.4, p: [110, 103, 130, 106, 150, 104] };
  const far = { c: 'ink', w: 2.4, p: [400, 400, 420, 410] };
  const long = { c: 'ink', w: 2.4, p: [150, 104, 300, 104, 400, 104, 500, 104, 600, 104] }; // only touched at one end
  const sc = { c: 'ink', w: 2.4, p: zig(6) };
  assert.deepEqual(S.scribbledOut([word, far, long, sc], sc), [word]);

  // a long line grazed at one end stays, however finely it was sampled
  const fast = { c: 'ink', w: 2.4, p: [] };
  for (let k = 0; k <= 6; k++) fast.p.push(k % 2 ? 120 : 0, k * 3); // fast: only the turning points sampled
  assert.equal(S.isScribble(fast.p), true);
  const line = (n) => { const q = []; for (let k = 0; k <= n; k++) q.push(120 + (380 * k) / n, 15); return { c: 'ink', w: 2.4, p: q }; };
  for (const n of [1, 4, 19, 380]) assert.deepEqual(S.scribbledOut([line(n)], fast), [], 'grazed line kept, sampled with ' + (n + 1) + ' points');
  // the same short stroke, however it is sampled, is crossed out
  for (const n of [1, 3, 10]) {
    const q = []; for (let k = 0; k <= n; k++) q.push(30, 2 + (10 * k) / n);
    const s = { c: 'ink', w: 2.4, p: q };
    assert.deepEqual(S.scribbledOut([s], fast), [s], 'a stroke crossed between the scribble\'s samples (away from its ends and middle), ' + (n + 1) + ' points');
  }
  const dot = { c: 'ink', w: 2.4, p: [30, 6] }; // where the drawn curve passes x = 30
  assert.deepEqual(S.scribbledOut([dot], fast), [dot], 'a dot under the scribble');
  assert.deepEqual(S.scribbledOut([{ c: 'ink', w: 2.4, p: [300, 9] }], fast), [], 'a dot outside it');

  // hit tests follow the drawn (smoothed) line, not the raw samples: at a quick
  // turn a sample is a control point outside the curve on screen
  const turn = { c: 'ink', w: 2.4, p: [100, 100, 140, 102, 100, 104, 140, 106, 100, 108, 140, 110, 100, 112] };
  assert.equal(S.isScribble(turn.p), true);
  const tip = { c: 'ink', w: 2.4, p: [140, 106] }, under = { c: 'ink', w: 2.4, p: [115, 103.5] };
  assert.deepEqual(S.scribbledOut([tip, under], turn), [under], 'only ink under the drawn curve goes');
  // a very thick dot just outside the box whose ink meets a very thick scribble goes; one whose ink it does not meet stays
  const thickTurn = { ...turn, w: 8 };
  const edge = { c: 'ink', w: 8, p: [94, 100] }, apart = { c: 'ink', w: 8, p: [85, 100] };
  assert.deepEqual(S.scribbledOut([edge, apart], thickTurn), [edge], 'thick ink that visibly overlaps the scribble');
  assert.deepEqual(S.scribbledOut([{ c: 'ink', w: 2.4, p: [94, 100] }], turn), [], 'the same spot in fine ink does not touch a fine scribble');
  const dash = { c: 'ink', w: 8, p: [93, 112, 95, 112] }; // a short thick dash at the scribble's last cap
  assert.deepEqual(S.scribbledOut([dash], thickTurn), [dash], 'a short thick dash goes like a thick dot');
  assert.deepEqual(S.scribbledOut([{ ...dash, w: 2.4 }], turn), [], 'the same dash in fine ink is not touched by a fine scribble');
  const grazed = { c: 'ink', w: 8, p: [125, 115, 200, 115, 300, 115, 400, 115] }; // thick, its end under the scribble
  assert.deepEqual(S.scribbledOut([grazed], thickTurn), [], 'a long thick line grazed at one end stays');
  // flatten follows pathOf's curve within a quarter unit
  const flat = S.flatten(turn.p);
  for (let i = 0; i < flat.length; i += 2) assert.ok(flat[i] <= 130.01, 'the drawn line turns at x = 130, not 140: ' + flat[i]);
  assert.deepEqual(S.flatten([1, 2, 3, 4]), [1, 2, 3, 4]);
});

test('scribble to erase: crosses writing out, Undo brings it back, ⋯ turns it off', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const context = await browser.newContext({ viewport: { width: 1300, height: 900 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await serve(page);
    await openDoc(page);
    await page.click('#scratch');
    const panel = page.getByRole('region', { name: 'Scratch pad' });
    await panel.waitFor();
    const board = panel.locator('.tg-sp-board');
    const paths = () => board.locator('.tg-sp-ink path').count();
    async function line(x, y, dx) {
      const b = await board.boundingBox();
      await page.mouse.move(b.x + x, b.y + y);
      await page.mouse.down();
      await page.mouse.move(b.x + x + dx, b.y + y + 4, { steps: 6 });
      await page.mouse.up();
    }
    async function scribbleOver(x, y) {
      const b = await board.boundingBox();
      await page.mouse.move(b.x + x - 10, b.y + y - 6);
      await page.mouse.down();
      for (let k = 1; k <= 7; k++) await page.mouse.move(b.x + x + (k % 2 ? 70 : -10), b.y + y - 6 + k * 2, { steps: 4 });
      await page.mouse.up();
    }
    await line(100, 200, 60);
    await line(100, 400, 60);
    assert.equal(await paths(), 2);
    await scribbleOver(100, 200);
    assert.equal(await paths(), 1, 'the scribbled-over stroke and the scribble went');
    assert.match(await panel.locator('.tg-sp-status').textContent(), /Scribbled out/);
    await panel.getByRole('button', { name: 'Undo' }).click();
    assert.equal(await paths(), 2, 'one Undo brings the stroke back, without the scribble');

    // a scribble over nothing is ink
    await scribbleOver(300, 600);
    assert.equal(await paths(), 3, 'a scribble on a blank spot stays');

    // turned off: a scribble is ink
    await panel.locator('.tg-sp-more summary').click();
    await panel.getByLabel('Scribble to erase').uncheck();
    assert.equal(await page.evaluate(() => localStorage.getItem('texglass:scratch-scribble')), '0');
    await panel.locator('.tg-sp-more summary').click();
    await scribbleOver(100, 400);
    assert.equal(await paths(), 4, 'with Scribble to erase off, the scribble is drawn and nothing is rubbed out');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

for (const [engine, browserType] of Object.entries({ chromium, webkit })) {
  test(`scratch pad (${engine}): a pen takes over from a resting hand and recovers from lost capture`, { skip: !browserType && 'Playwright is not installed' }, async (t) => {
    let browser;
    try { browser = await browserType.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
    try {
      const page = await browser.newPage({ ...devices['iPad Pro 11 landscape'] });
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await serve(page);
      await openDoc(page);
      await page.tap('#scratch');
      const paths = await page.locator('.tg-sp-board').evaluate((el) => {
        el.setPointerCapture = () => {}; // multiple synthetic contacts, including capture loss
        const box = el.getBoundingClientRect();
        const fire = (type, id, pointerType, x, y) => el.dispatchEvent(new PointerEvent(type, {
          bubbles: true, cancelable: true, pointerId: id, pointerType, isPrimary: true,
          button: type === 'pointermove' ? -1 : 0, buttons: /up|lost/.test(type) ? 0 : 1,
          clientX: box.left + x, clientY: box.top + y,
        }));
        const strokePaths = () => [...el.querySelectorAll('.tg-sp-ink path')].map((p) => p.getAttribute('d'));
        fire('pointerdown', 101, 'touch', 20, 250); // a finger can still ink before a pen is seen
        fire('pointermove', 101, 'touch', 40, 260);
        const before = strokePaths();
        fire('pointerdown', 102, 'pen', 60, 160);
        fire('pointermove', 101, 'touch', 20, 310);
        fire('pointerup', 101, 'touch', 20, 310);
        fire('pointerup', 102, 'pen', 110, 175); // no pen move: lift must supply the endpoint
        const after = strokePaths();
        fire('pointerdown', 103, 'pen', 60, 200);
        fire('pointermove', 103, 'pen', 85, 215);
        fire('lostpointercapture', 103, 'pen', 0, 0);
        fire('pointerdown', 104, 'pen', 100, 250);
        fire('pointerup', 104, 'pen', 110, 260);
        const final = strokePaths();
        el.closest('.tg-sp').querySelector('.tg-sp-eraser').click();
        fire('pointerdown', 105, 'pen', 30, 168);
        fire('pointerup', 105, 'pen', 145, 168);
        return { before, after, final, erased: strokePaths() };
      });
      assert.equal(paths.before.length, 1, 'finger ink still works before using a pen');
      assert.equal(paths.after.length, 1, 'unfinished palm mark is replaced by the pen stroke');
      assert.match(paths.after[0], /^M[\d.]+ [\d.]+L[\d.]+ [\d.]+$/, 'includes the pen lift coordinate');
      assert.notEqual(paths.after[0], paths.before[0]);
      assert.equal(paths.final.length, 3, 'capture loss finishes the stroke and permits the next one');
      assert.doesNotMatch(paths.final[1], /[QL]-/, 'capture loss does not append a stray coordinate');
      assert.deepEqual(paths.erased, paths.final.slice(1), 'a quick sweep erases only the stroke it crossed');
      await page.getByRole('button', { name: 'Undo' }).click();
      assert.deepEqual(await page.locator('.tg-sp-ink path').evaluateAll((els) => els.map((el) => el.getAttribute('d')).sort()), paths.final.slice().sort());
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });
}

test('pen thickness: four presets, new strokes take it, old strokes keep theirs, kept on this device, picking one leaves the eraser', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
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
    const panel = page.getByRole('region', { name: 'Scratch pad' });
    await panel.waitFor();
    const board = panel.locator('.tg-sp-board');
    const box = await board.boundingBox();
    const cdp = await context.newCDPSession(page);
    const pen = (type, x, y) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, pointerType: 'pen' });
    const line = async (y) => {
      const x0 = box.x + 60, y0 = box.y + y;
      await pen('mousePressed', x0, y0);
      for (let k = 1; k <= 6; k++) await pen('mouseMoved', x0 + k * 10, y0);
      await pen('mouseReleased', x0 + 60, y0);
    };
    const widths = () => board.locator('.tg-sp-ink path').evaluateAll((ps) => ps.map((p) => +p.getAttribute('stroke-width')));

    const thick = panel.locator('.tg-sp-thick summary');
    assert.equal(await thick.getAttribute('aria-label'), 'Pen thickness: Medium');
    await line(100);
    await thick.tap();
    const choices = panel.getByRole('radiogroup', { name: 'Pen thickness' }).getByRole('radio');
    assert.deepEqual(await choices.allInnerTexts(), ['Fine', 'Medium', 'Thick', 'Very thick']);
    assert.equal(await panel.getByRole('radio', { name: 'Medium' }).getAttribute('aria-checked'), 'true');
    // on the eraser, picking a thickness goes back to the pen
    await page.keyboard.press('Escape');
    await panel.getByRole('radio', { name: 'Eraser' }).tap();
    await thick.tap();
    await panel.getByRole('radio', { name: 'Very thick' }).tap();
    assert.equal(await panel.locator('.tg-sp-thick').evaluate((d) => d.open), false, 'the menu closes');
    assert.equal(await panel.getByRole('radio', { name: 'Black pen' }).getAttribute('aria-checked'), 'true');
    assert.equal(await thick.getAttribute('aria-label'), 'Pen thickness: Very thick');
    await line(160);
    assert.deepEqual(await widths(), [2.4, 8], 'the new stroke is thick, the old one is not');

    // kept on this device: a reload opens with the same thickness, and the strokes keep theirs
    await page.waitForTimeout(800);
    assert.equal(await page.evaluate(() => localStorage.getItem('texglass:scratch-thick')), '8');
    await openDoc(page);
    if (!(await panel.isVisible())) await page.tap('#scratch');
    await panel.waitFor();
    await board.locator('.tg-sp-ink path').nth(1).waitFor({ state: 'attached' });
    assert.equal(await thick.getAttribute('aria-label'), 'Pen thickness: Very thick');
    assert.deepEqual(await widths(), [2.4, 8]);
    await thick.tap();
    await panel.getByRole('radio', { name: 'Fine' }).tap();
    await line(220);
    assert.deepEqual(await widths(), [2.4, 8, 1.2]);
    // keyboard: opening puts focus on the checked thickness, arrows move and pick, Enter or Escape go back to the button
    await thick.focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.activeElement.textContent === 'Fine'); // the toggle event comes a moment later
    await page.keyboard.press('ArrowDown');
    assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Medium');
    assert.equal(await panel.getByRole('radio', { name: 'Medium' }).getAttribute('aria-checked'), 'true');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowUp');
    assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Very thick', 'arrows wrap round');
    await page.keyboard.press('Enter');
    assert.equal(await panel.locator('.tg-sp-thick').evaluate((d) => d.open), false);
    assert.equal(await page.evaluate(() => document.activeElement.matches('.tg-sp-thick summary')), true, 'focus back on the button after picking');
    assert.equal(await thick.getAttribute('aria-label'), 'Pen thickness: Very thick');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.activeElement.textContent === 'Very thick');
    await page.keyboard.press('Tab');
    assert.notEqual(await page.evaluate(() => document.activeElement.textContent), 'Fine', 'one Tab stop in the group');
    await page.keyboard.press('Shift+Tab');
    assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Very thick');
    await page.keyboard.press('ArrowDown'); // wraps to Fine
    await page.keyboard.press('Escape');
    assert.equal(await panel.locator('.tg-sp-thick').evaluate((d) => d.open), false);
    assert.equal(await page.evaluate(() => document.activeElement.matches('.tg-sp-thick summary')), true, 'focus back on the button after Escape');
    assert.equal(await thick.getAttribute('aria-label'), 'Pen thickness: Fine');
    // Medium is the default: choosing it again forgets the setting
    await thick.tap();
    await panel.getByRole('radio', { name: 'Medium' }).tap();
    assert.equal(await page.evaluate(() => localStorage.getItem('texglass:scratch-thick')), null);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

for (const [engine, browserType] of Object.entries({ chromium, webkit })) {
  test('lasso (' + engine + '): moves ink and a note together, cancels safely, undoes and persists', { skip: !browserType && 'Playwright unavailable' }, async (t) => {
    let browser;
    try { browser = await browserType.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
    try {
      const page = await browser.newPage(devices['iPad Pro 11 landscape']);
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await serve(page);
      await openDoc(page);
      await page.tap('#scratch');
      const board = page.locator('.tg-sp-board');
      const lasso = page.getByRole('button', { name: 'Lasso select' });
      const loop = board.locator('.tg-sp-lasso-box');
      const note = board.locator('.tg-sp-item');
      await page.evaluate(() => {
        const dt = new DataTransfer();
        dt.setData('text/plain', 'A note about this proof');
        document.querySelector('.tg-sp').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true }));
      });
      await note.waitFor();
      const gestures = async (points, end = 'pointerup', pointerType = 'pen') => {
        await board.evaluate((el, { points, end, pointerType }) => {
          el.setPointerCapture = () => {}; // the events here simulate a stylus
          const m = el.querySelector('.tg-sp-ink').getScreenCTM();
          const fire = (kind, [x, y]) => {
            const pos = new DOMPoint(x, y).matrixTransform(m);
            el.dispatchEvent(new PointerEvent(kind, { pointerId: 8, pointerType, isPrimary: true, bubbles: true,
              cancelable: true, button: kind === 'pointermove' ? -1 : 0, buttons: kind === 'pointerup' ? 0 : 1, clientX: pos.x, clientY: pos.y }));
          };
          fire('pointerdown', points[0]);
          for (const p of points.slice(1, -1)) fire('pointermove', p);
          fire(end, points.at(-1));
        }, { points, end, pointerType });
      };
      await gestures([[45, 130], [80, 131]]);
      await gestures([[540, 130], [550, 130]]);
      const state = () => board.evaluate((el) => ({
        p: Array.from(el.querySelectorAll('.tg-sp-ink path'), (p) => p.getAttribute('d')),
        x: el.querySelector('.tg-sp-item').style.left,
        y: el.querySelector('.tg-sp-item').style.top
      }));
      const before = await state();
      assert.equal(before.p.length, 2);
      const { x, y } = await note.evaluate((el) => ({ x: el.offsetLeft + el.offsetWidth / 2, y: el.offsetTop + el.offsetHeight / 2 }));
      const poly = [[30, Math.max(0, y - 30)], [x + 30, Math.max(0, y - 30)], [x + 30, 160], [30, 160]];
      await lasso.tap();
      assert.equal(await lasso.getAttribute('aria-pressed'), 'true');
      await gestures(poly);
      assert.equal(await loop.getAttribute('visibility'), 'visible');
      assert.match(await page.locator('.tg-sp-status').textContent(), /^2 selected/);
      const move = [[60, 130], [90, 160], [120, 190]];
      await gestures(move, 'pointercancel');
      assert.deepEqual(await state(), before, 'cancel changes no persisted geometry');
      assert.equal(await board.locator('.tg-sp-ink path').first().getAttribute('transform'), 'translate(0 0)');
      await gestures(move);
      const after = await state();
      assert.deepEqual(after, { p: ['M105 190L140 191', before.p[1]], x: parseFloat(before.x) + 60 + 'px', y: parseFloat(before.y) + 60 + 'px' });
      await page.getByRole('button', { name: 'Undo', exact: true }).tap();
      assert.deepEqual(await state(), before, 'one undo restores both');
      await gestures(poly, 'pointerup', 'touch');
      await gestures(move, 'pointerup', 'touch');
      assert.deepEqual(await state(), after);
      await lasso.focus();
      await page.keyboard.press('Escape');
      assert.equal(await lasso.getAttribute('aria-pressed'), 'false');
      await page.waitForTimeout(550); // wait for the debounced IndexedDB save
      await openDoc(page);
      if (!(await lasso.isVisible())) await page.tap('#scratch');
      await board.locator('.tg-sp-ink path').nth(1).waitFor({ state: 'attached' });
      assert.deepEqual(await state(), after, 'transferred ink and note survive a reload');
      assert.equal(await loop.getAttribute('visibility'), 'hidden');
      assert.deepEqual(errors, []);
    } finally { await browser.close(); }
  });
}

for (const [engine, browserType] of Object.entries({ chromium, webkit })) {
  test('Delete page (' + engine + '): holding Enter never confirms a deletion', { skip: !browserType && 'Playwright unavailable' }, async (t) => {
    let browser;
    try { browser = await browserType.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
      await serve(page);
      await openDoc(page);
      await page.click('#scratch');
      const panel = page.getByRole('region', { name: 'Scratch pad' });
      const pageNo = panel.locator('.tg-sp-pageno');
      const del = panel.locator('[data-sp="del-page"]');
      const ink = panel.locator('.tg-sp-ink path');
      for (let i = 1; i <= 3; i++) {
        if (i > 1) await panel.getByRole('button', { name: '+ Page' }).click();
        const box = await panel.locator('.tg-sp-board').boundingBox();
        await page.mouse.click(box.x + 30 * i, box.y + 120);
        assert.equal(await ink.count(), 1, 'each page contains a stroke');
      }
      await del.focus();
      await page.keyboard.down('Enter');
      assert.equal(await del.textContent(), 'Delete page 3?');
      for (let i = 0; i < 3; i++) await page.keyboard.down('Enter');
      await page.keyboard.up('Enter');
      assert.equal(await pageNo.textContent(), 'Page 3 of 3', 'repeated activation cannot delete any page');
      assert.equal(await ink.count(), 1);
      await del.press('Enter');
      assert.equal(await pageNo.textContent(), 'Page 2 of 2', 'a fresh activation deletes one page');
      await panel.locator('[data-sp="undo-status"]').click();
      assert.equal(await pageNo.textContent(), 'Page 3 of 3');
      assert.equal(await ink.count(), 1);
      await del.click();
      assert.equal(await del.textContent(), 'Delete page 3?', 'pointer activation still arms');
      await page.waitForFunction(() => document.querySelector('[data-sp="del-page"]').textContent === 'Delete page');
      assert.equal(await pageNo.textContent(), 'Page 3 of 3', 'timeout does not delete');
    } finally { await browser.close(); }
  });
}
