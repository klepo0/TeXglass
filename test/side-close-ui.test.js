'use strict';
// The side panel's close button (×): it sits in the panel's head row in every
// host (web viewer and browser extension, Overleaf, VS Code, the exported reader
// page), closes the panel, and the Contents button opens it again, on a
// computer and on a phone. The browser parts are skipped without Playwright.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

let playwright = null;
try { playwright = require('playwright'); } catch (e) { /* not installed */ }

const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };

const DOC = String.raw`\documentclass{article}
\begin{document}
\section{Introduction}
${Array.from({ length: 10 }, (_, k) => `Filler paragraph ${k} with enough words to make the page scroll a little.`).join('\n\n')}
\section{More}
Some more text.
\end{document}`;

test('every host puts the close button in the side panel head and handles it', () => {
  const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
  for (const f of ['index.html', 'browser/src/overleaf.html', 'vscode/extension.js', 'src/export.js']) {
    assert.match(read(f), /<div class="toc-pane-head">[\s\S]*?<button id="toc-close" class="toc-close"[^>]*aria-label="Close the side panel"/, f);
  }
  for (const f of ['app.js', 'browser/src/overleaf-panel.js', 'vscode/media/preview.js', 'src/reader.js']) {
    assert.match(read(f), /'toc-close'\)/, f);
  }
});

async function open(browser, device) {
  const ctx = await browser.newContext({ ...device, serviceWorkers: 'block' });
  await ctx.addInitScript((d) => {
    if (!localStorage.getItem('texglass:last')) {
      localStorage.setItem('texglass:last', d);
      localStorage.setItem('texglass:last-name', 'close.tex');
      localStorage.setItem('texglass:coach', 'done');
    }
  }, DOC);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('http://texglass.test/**', (route) => {
    const p = new URL(route.request().url()).pathname.replace(/^\//, '') || 'index.html';
    const file = path.join(ROOT, p);
    if (p === 'sw.js' || !fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
    route.fulfill({ body: fs.readFileSync(file), contentType: TYPES[path.extname(p)] || 'application/octet-stream' });
  });
  await page.route(/^https?:\/\/(?!texglass\.test)/, (route) => route.fulfill({ status: 503, body: '' }));
  await page.goto('http://texglass.test/index.html');
  await page.waitForSelector('#preview h2');
  await page.waitForTimeout(200);
  return { ctx, page, errors };
}

async function launch(t) {
  try {
    return await playwright.chromium.launch();
  } catch (e) {
    t.skip('no browser: ' + e.message.split('\n')[0]);
    return null;
  }
}

test('on a computer: × closes the side panel, remembered; Contents opens it again', { skip: !playwright && 'Playwright is not installed' }, async (t) => {
  const browser = await launch(t);
  if (!browser) return;
  try {
    const { ctx, page, errors } = await open(browser, { viewport: { width: 1280, height: 800 } });
    assert.equal(await page.locator('#toc-pane').isVisible(), true, 'the panel starts open');
    // the × is inside the panel, at the end of the head row, and the tabs still fit one row
    const head = await page.evaluate(() => {
      const b = document.getElementById('toc-close').getBoundingClientRect();
      const p = document.getElementById('toc-pane').getBoundingClientRect();
      const tabs = document.querySelector('.side-tabs');
      return { inside: b.left >= p.left && b.right <= p.right + 1 && b.width > 0, stacked: tabs.classList.contains('side-tabs-stacked'), last: document.querySelector('.toc-pane-head').lastElementChild.id };
    });
    assert.ok(head.inside, 'the × is inside the panel');
    assert.equal(head.last, 'toc-close');
    assert.equal(head.stacked, false, 'the tabs still fit one row at the default width');

    await page.click('#toc-close');
    assert.equal(await page.locator('#toc-pane').isHidden(), true, '× closes the panel');
    assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.id), 'toc-toggle', 'focus goes back to Contents');
    assert.equal(await page.getAttribute('#toc-toggle', 'aria-pressed'), 'false');
    assert.equal(await page.evaluate(() => localStorage.getItem('texglass:toc')), 'off', 'closed is remembered');

    await page.reload();
    await page.waitForSelector('#preview p');
    await page.waitForTimeout(200);
    assert.equal(await page.locator('#toc-pane').isHidden(), true, 'stays closed after a reload');

    await page.click('#toc-toggle');
    assert.equal(await page.locator('#toc-pane').isVisible(), true, 'Contents opens it again');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally {
    await browser.close();
  }
});

test('on a phone: × closes the side panel drawer', { skip: !playwright && 'Playwright is not installed' }, async (t) => {
  const browser = await launch(t);
  if (!browser) return;
  try {
    const { ctx, page, errors } = await open(browser, playwright.devices['iPhone 13']);
    assert.equal(await page.locator('#toc-pane').isHidden(), true, 'the drawer starts closed');
    await page.tap('#more');
    await page.tap('#more-compact #toc-toggle');
    await page.waitForTimeout(150);
    assert.equal(await page.locator('#toc-pane').isVisible(), true, 'Contents in the … menu opens the drawer');
    const box = await page.locator('#toc-close').boundingBox();
    assert.ok(box && box.x >= 0 && box.x + box.width <= 390 + 1, 'the × is on screen');
    await page.tap('#toc-close');
    await page.waitForTimeout(150);
    assert.equal(await page.locator('#toc-pane').isHidden(), true, '× closes the drawer');

    // from the keyboard: focus goes back to the visible … button, not into the closed menu
    await page.tap('#more');
    await page.tap('#more-compact #toc-toggle');
    await page.waitForTimeout(150);
    await page.focus('#toc-close');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(150);
    assert.equal(await page.locator('#toc-pane').isHidden(), true, 'Enter on × closes the drawer');
    assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.id), 'more', 'focus is on the … button');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally {
    await browser.close();
  }
});
