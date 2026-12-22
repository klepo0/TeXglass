'use strict';
// The API for a host's own source pane beside the preview (FlexTeX): places,
// scroll events, edits from the host and sources the host did not give.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

let chromium = null;
try { ({ chromium } = require('playwright')); } catch (e) { /* not installed */ }

const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json' };

const DOC = '\\documentclass{article}\n\\usepackage{amsmath}\n\\begin{document}\n' +
  Array.from({ length: 60 }, (_, k) => `\\section{Part ${k + 1}}\n` + `Words about part ${k + 1}. `.repeat(40 + (k % 5) * 30) + '\n\n\\[ x_{' + k + '} = \\sum_{n} a_n \\]\n').join('\n') +
  '\\end{document}\n';

test('a host source pane: places round-trip, reader scrolls, host edits', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
    await page.route('http://texglass.test/**', (route) => {
      const p = new URL(route.request().url()).pathname.replace(/^\//, '') || 'index.html';
      const file = path.join(ROOT, p);
      if (p === 'sw.js' || !fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
      route.fulfill({ body: fs.readFileSync(file), contentType: TYPES[path.extname(p)] || 'application/octet-stream' });
    });
    await page.addInitScript((doc) => { localStorage.setItem('texglass:last', doc); localStorage.setItem('texglass:coach', 'done'); }, DOC);
    await page.goto('http://texglass.test/index.html');
    await page.locator('#preview h2', { hasText: 'Part 60' }).waitFor({ state: 'attached' });
    const V = 'window.TeXglassViewer';
    assert.equal(await page.evaluate(`${V}.version`), 2);

    const starts = await page.evaluate(`${V}.blockStarts()`);
    assert.ok(starts.length >= 60, 'a block per section at least');
    assert.deepEqual(starts, [...starts].sort((a, b) => a - b));

    // showPlace then placeAt gives the same place back, far down too (estimated heights on the way)
    for (const [k, f] of [[10, 0.25], [45, 0.5], [3, 0]]) {
      await page.evaluate(([at, f]) => window.TeXglassViewer.showPlace(at, f), [starts[k], f]);
      await page.waitForTimeout(150);
      const p = await page.evaluate(`${V}.placeAt()`);
      assert.equal(p.at, starts[k], `block ${k}`);
      assert.ok(Math.abs(p.f - f) < 0.02, `fraction ${p.f} for ${f}`);
    }
    // toEnd 1 is the very end
    await page.evaluate(([at]) => window.TeXglassViewer.showPlace(at, 0, 1), [starts[20]]);
    await page.waitForTimeout(150);
    assert.equal((await page.evaluate(`${V}.placeAt()`)).rest, 0);

    // scroll events: the host's own moves are not the reader's, a wheel is
    await page.evaluate(() => { window.seen = []; window.TeXglassViewer.on('scroll', (e) => window.seen.push(e.reader)); });
    await page.evaluate(([at]) => window.TeXglassViewer.showPlace(at, 0), [starts[5]]);
    await page.waitForTimeout(150);
    assert.ok((await page.evaluate('window.seen')).length > 0);
    assert.ok((await page.evaluate('window.seen')).every((r) => r === false));
    await page.evaluate(() => { window.seen = []; });
    await page.mouse.move(500, 400);
    await page.mouse.wheel(0, 300);
    await page.waitForTimeout(200);
    assert.ok((await page.evaluate('window.seen')).some((r) => r === true));

    // the host's edits render and mark the file unsaved, and do not come back as 'source'
    await page.evaluate(() => { window.sources = []; window.TeXglassViewer.on('source', (s) => window.sources.push(s)); });
    await page.evaluate((doc) => window.TeXglassViewer.setSource(doc.replace('Part 1}', 'Opening part}')), DOC);
    await page.locator('#preview h2', { hasText: 'Opening part' }).waitFor({ state: 'attached' });
    assert.equal(await page.evaluate(`${V}.dirty()`), true);
    assert.equal((await page.evaluate('window.sources')).length, 0);

    // an edit made in the page reaches the host
    await page.click('#mode-edit');
    await page.locator('#preview h2', { hasText: 'Opening part' }).click();
    await page.fill('#inline-source', '\\section{Edited in the page}');
    await page.waitForFunction(() => window.sources.length > 0);
    assert.ok((await page.evaluate('window.sources'))[0].includes('Edited in the page'));
    await page.click('#mode-preview');

    // a click in the paper says where it is in the source
    await page.evaluate(() => { window.picks = []; window.TeXglassViewer.on('pick', (e) => window.picks.push(e.at)); });
    await page.evaluate(([at]) => window.TeXglassViewer.showPlace(at, 0), [starts[30]]);
    await page.waitForTimeout(150);
    await page.locator('#preview p', { hasText: 'Words about part 31.' }).first().click({ position: { x: 40, y: 8 } });
    const at = (await page.evaluate('window.picks'))[0];
    const src = await page.evaluate(`${V}.source()`);
    // while a host edit waits to render, the old blocks' offsets would point into the new text: no pick
    await page.evaluate(() => { window.picks = []; const V = window.TeXglassViewer; V.setSource(V.source().replace('\\begin{document}\n', '\\begin{document}\nTwenty-one more chars\n\n')); });
    await page.locator('#preview p', { hasText: 'Words about part 31.' }).first().click({ position: { x: 40, y: 8 } });
    assert.deepEqual(await page.evaluate('window.picks'), []);
    // once rendered, the same click lands in the same text, moved by the insertion
    await page.locator('#preview p', { hasText: 'Twenty-one more chars' }).waitFor({ state: 'attached' });
    await page.locator('#preview p', { hasText: 'Words about part 31.' }).first().click({ position: { x: 40, y: 8 } });
    assert.equal((await page.evaluate('window.picks'))[0], at + 'Twenty-one more chars\n\n'.length);
    assert.ok(at >= src.indexOf('\\section{Part 31}') && at < src.indexOf('\\section{Part 32}'), `pick at ${at}`);
  } finally {
    await browser.close();
  }
});

test('a save that finishes after a newer host edit leaves that edit unsaved, and the next save writes it', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage();
    await page.route('http://texglass.test/**', (route) => {
      const p = new URL(route.request().url()).pathname.replace(/^\//, '') || 'index.html';
      const file = path.join(ROOT, p);
      if (p === 'sw.js' || !fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
      route.fulfill({ body: fs.readFileSync(file), contentType: TYPES[path.extname(p)] || 'application/octet-stream' });
    });
    await page.addInitScript(() => localStorage.setItem('texglass:coach', 'done'));
    await page.goto('http://texglass.test/index.html');
    await page.waitForFunction(() => window.TeXglassViewer);
    await page.evaluate(async () => {
      // a file whose writes wait until the test lets them finish
      window.disk = 'start';
      window.gates = [];
      const handle = {
        kind: 'file',
        name: 'slow.tex',
        async getFile() { return new File([window.disk], 'slow.tex', { lastModified: 1 }); },
        async createWritable() {
          let text = '';
          return {
            async write(d) { text += d; },
            close() { return new Promise((resolve) => window.gates.push(() => { window.disk = text; resolve(); })); },
          };
        },
      };
      await window.TeXglassViewer.openHandle(handle);
    });
    const V = 'window.TeXglassViewer';
    await page.evaluate(`${V}.setSource('first edit')`);
    const first = page.evaluate(`${V}.save()`);
    await page.waitForFunction(() => window.gates.length === 1);
    await page.evaluate(`${V}.setSource('second edit')`);
    const second = page.evaluate(`${V}.save()`); // queued behind the first
    await page.waitForTimeout(100);
    assert.equal(await page.evaluate('window.gates.length'), 1, 'the second write waits for the first');
    await page.evaluate('window.gates[0]()');
    await first;
    assert.equal(await page.evaluate('window.disk'), 'first edit');
    await page.waitForFunction(() => window.gates.length === 2);
    assert.equal(await page.evaluate(`${V}.dirty()`), true, 'the second edit is not saved yet');
    await page.evaluate('window.gates[1]()');
    await second;
    assert.equal(await page.evaluate('window.disk'), 'second edit');
    assert.equal(await page.evaluate(`${V}.dirty()`), false);
  } finally {
    await browser.close();
  }
});

test('a save whose file was swapped for another while it finished leaves the new file alone', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage();
    await page.route('http://texglass.test/**', (route) => {
      const p = new URL(route.request().url()).pathname.replace(/^\//, '') || 'index.html';
      const file = path.join(ROOT, p);
      if (p === 'sw.js' || !fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
      route.fulfill({ body: fs.readFileSync(file), contentType: TYPES[path.extname(p)] || 'application/octet-stream' });
    });
    await page.addInitScript(() => localStorage.setItem('texglass:coach', 'done'));
    await page.goto('http://texglass.test/index.html');
    await page.waitForFunction(() => window.TeXglassViewer);
    await page.evaluate(async () => {
      // the old file: after its write, the read of its time waits for the test
      window.metaGate = null;
      let reads = 0;
      const old = {
        kind: 'file', name: 'old.tex',
        getFile() {
          if (++reads === 1) return Promise.resolve(new File(['old text'], 'old.tex', { lastModified: 10 }));
          return new Promise((resolve) => { window.metaGate = () => resolve(new File(['saved text'], 'old.tex', { lastModified: 44 })); });
        },
        async createWritable() { return { async write() {}, async close() {} }; },
      };
      window.newWrites = 0;
      window.fresh = {
        kind: 'file', name: 'new.tex',
        async getFile() { return new File(['new text'], 'new.tex', { lastModified: 200 }); },
        async createWritable() { window.newWrites++; return { async write() {}, async close() {} }; },
      };
      await window.TeXglassViewer.openHandle(old);
      window.TeXglassViewer.setSource('saved text');
      window.saving = window.TeXglassViewer.save();
    });
    await page.waitForFunction(() => window.metaGate);
    await page.evaluate(async () => {
      await window.TeXglassViewer.openHandle(window.fresh);
      window.TeXglassViewer.setSource('saved text'); // the same text the old file was saved with
      window.metaGate();
      await window.saving;
    });
    assert.equal(await page.evaluate(() => window.TeXglassViewer.dirty()), true, 'the new file was never written');
    assert.equal(await page.evaluate('window.newWrites'), 0);
  } finally {
    await browser.close();
  }
});
