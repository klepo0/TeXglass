'use strict';
// Each paper reopens where it was left, with a place of its own per kind of screen
// (app.js "where the reader left off"; texglass:places in src/screenprefs.js KEYS).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

let chromium = null;
try { ({ chromium } = require('playwright')); } catch (e) { /* not installed */ }

const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json' };
// A long made-up paper: 60 sections of a few paragraphs.
const PAPER = '\\documentclass{article}\n\\begin{document}\n' + Array.from({ length: 60 }, (_, i) =>
  `\\section{Part ${i + 1}}\nParagraph ${i + 1}a. ` + ('Some words about $x_{' + i + '}^2$ and more. ').repeat(30) +
  `\n\nParagraph ${i + 1}b. ` + 'Further words. '.repeat(40)).join('\n\n') + '\n\\end{document}\n';

test('a paper reopens where it was left, separately on a laptop and on a big monitor', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 700 } });
    await page.route('http://texglass.test/**', (route) => {
      const p = new URL(route.request().url()).pathname.replace(/^\//, '') || 'index.html';
      const file = path.join(ROOT, p);
      if (p === 'sw.js' || !fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
      route.fulfill({ body: fs.readFileSync(file), contentType: TYPES[path.extname(p)] || 'application/octet-stream' });
    });
    await page.addInitScript((paper) => {
      const [w, h] = JSON.parse(localStorage.getItem('test:screen') || '[1440, 900]');
      Object.defineProperty(screen, 'width', { get: () => w });
      Object.defineProperty(screen, 'height', { get: () => h });
      if (!localStorage.getItem('test:seeded')) {
        localStorage.setItem('test:seeded', '1');
        localStorage.setItem('texglass:last', paper);
        localStorage.setItem('texglass:last-name', 'long.tex');
      }
    }, PAPER);
    const onScreen = async (w, h) => {
      await page.evaluate(([a, b]) => localStorage.setItem('test:screen', JSON.stringify([a, b])), [w, h]);
      await page.reload();
    };
    const ready = () => page.waitForFunction(() => /Part 60/.test(document.getElementById('preview').textContent));
    // the section heading at (or just above) the top of the pane
    const topSection = () => page.evaluate(() => {
      const pane = document.getElementById('preview-pane').getBoundingClientRect().top;
      let last = null;
      for (const h of document.querySelectorAll('#preview h2')) if (h.getBoundingClientRect().top <= pane + 30) last = h.textContent;
      return last;
    });
    const scrollTo = async (part) => {
      await page.evaluate((n) => {
        const h = Array.from(document.querySelectorAll('#preview h2')).find((x) => (/Part (\d+)/.exec(x.textContent) || [])[1] === String(n));
        if (!h) throw new Error('no heading ' + n + ': ' + document.querySelectorAll('#preview h2').length + ' ' + document.getElementById('preview').textContent.slice(0, 300));
        const pane = document.getElementById('preview-pane');
        for (let i = 0; i < 4; i++) pane.scrollTop += h.getBoundingClientRect().top - pane.getBoundingClientRect().top;
        pane.dispatchEvent(new Event('scroll'));
      }, part);
      await page.waitForFunction((n) => (JSON.parse(localStorage.getItem('texglass:places') || '{}') && Object.values(JSON.parse(localStorage.getItem('texglass:places') || '{}')).length > 0
        && document.getElementById('preview-pane').scrollTop > 0), part);
      await page.waitForTimeout(700); // the place is saved half a second after scrolling stops
    };
    const settles = async (part) => {
      await page.waitForFunction((n) => {
        const pane = document.getElementById('preview-pane').getBoundingClientRect().top;
        let last = null;
        for (const h of document.querySelectorAll('#preview h2')) if (h.getBoundingClientRect().top <= pane + 30) last = h.textContent;
        return last && last.includes('Part ' + n) && !last.includes('Part ' + n + '0');
      }, part, { timeout: 5000 }).catch(() => {});
      return topSection();
    };

    await page.goto('http://texglass.test/index.html');
    await ready();
    assert.equal(await page.evaluate(() => document.getElementById('preview-pane').scrollTop), 0, 'opens at the top the first time');
    await scrollTo(37);
    assert.match(await topSection(), /Part 37\b/);

    // Reloading comes back to Part 37.
    await page.reload();
    await ready();
    assert.match(await settles(37), /Part 37\b/);

    // A narrower text width: still Part 37.
    await page.setViewportSize({ width: 800, height: 700 });
    await page.reload();
    await ready();
    assert.match(await settles(37), /Part 37\b/);
    await page.setViewportSize({ width: 1200, height: 700 });

    // A big monitor, first time: starts from the laptop's place, then reads on to Part 12... back up.
    await onScreen(2560, 1440);
    await ready();
    assert.match(await settles(37), /Part 37\b/);
    await scrollTo(12);

    // The laptop keeps its own place; the monitor its own.
    await onScreen(1440, 900);
    await ready();
    assert.match(await settles(37), /Part 37\b/);
    await onScreen(2560, 1440);
    await ready();
    assert.match(await settles(12), /Part 12\b/);

    // Scrolled back to the very top: opens at the top.
    await page.evaluate(() => { document.getElementById('preview-pane').scrollTop = 0; });
    await page.waitForTimeout(800);
    await page.reload();
    await ready();
    await page.waitForTimeout(600);
    assert.equal(await page.evaluate(() => document.getElementById('preview-pane').scrollTop), 0);

    // Two unrelated untitled main.tex files don't share a place, also when they begin
    // with the same long template and differ only further down.
    const TEMPLATE = PAPER.replace('\\begin{document}\n', '% ' + 'template line\n% '.repeat(400) + '\n\\begin{document}\n');
    await page.evaluate((src) => { localStorage.setItem('texglass:last', src); localStorage.setItem('texglass:last-name', 'main.tex'); }, TEMPLATE);
    await page.reload();
    await ready();
    await scrollTo(30);
    await page.evaluate((src) => { localStorage.setItem('texglass:last', src); }, TEMPLATE.replace('Paragraph 40b.', 'Another project.'));
    await page.reload();
    await ready();
    await page.waitForTimeout(800);
    assert.equal(await page.evaluate(() => document.getElementById('preview-pane').scrollTop), 0, 'another main.tex opens at the top');
  } finally {
    await browser.close();
  }
});

test('a tab left alone does not put back its older place over one another tab saved', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 700 } });
    await ctx.route('http://texglass.test/**', (route) => {
      const p = new URL(route.request().url()).pathname.replace(/^\//, '') || 'index.html';
      const file = path.join(ROOT, p);
      if (p === 'sw.js' || !fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
      route.fulfill({ body: fs.readFileSync(file), contentType: TYPES[path.extname(p)] || 'application/octet-stream' });
    });
    await ctx.addInitScript((paper) => {
      if (!localStorage.getItem('test:seeded')) {
        localStorage.setItem('test:seeded', '1');
        localStorage.setItem('texglass:last', paper);
        localStorage.setItem('texglass:last-name', 'long.tex');
      }
    }, PAPER);
    const open = async () => {
      const page = await ctx.newPage();
      await page.goto('http://texglass.test/index.html');
      await page.waitForFunction(() => /Part 60/.test(document.getElementById('preview').textContent));
      return page;
    };
    const scrollTo = (page, n) => page.evaluate((k) => {
      const h = Array.from(document.querySelectorAll('#preview h2')).find((x) => (/Part (\d+)/.exec(x.textContent) || [])[1] === String(k));
      const pane = document.getElementById('preview-pane');
      for (let i = 0; i < 4; i++) pane.scrollTop += h.getBoundingClientRect().top - pane.getBoundingClientRect().top;
    }, n);
    const stored = () => a.evaluate(() => Object.values(JSON.parse(localStorage.getItem('texglass:places') || '{}'))[0]?.at);
    const a = await open();
    await scrollTo(a, 15);
    await a.waitForTimeout(900);
    const atA = await stored();
    const b = await open();
    await b.waitForTimeout(800);
    await scrollTo(b, 38);
    await b.waitForTimeout(900);
    const atB = await stored();
    assert.ok(atB > atA, 'B saved its place further on');
    await a.goto('about:blank'); // A closes without having moved again
    await b.waitForTimeout(200);
    assert.equal(await b.evaluate(() => Object.values(JSON.parse(localStorage.getItem('texglass:places') || '{}'))[0]?.at), atB);
    await ctx.close();
  } finally {
    await browser.close();
  }
});
