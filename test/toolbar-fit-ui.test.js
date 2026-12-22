'use strict';
// The web viewer's toolbar stays on one row at every width above the phone
// layout: when the buttons do not fit, the least used ones move to the top of
// the "…" menu (app.js fitToolbar) and come back as the window widens. On a
// phone the menu's buttons sit two to a row. Skipped without Playwright.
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
Some text with a proof.
\begin{proof}Clear.\end{proof}
\end{document}`;

async function open(browser, opts, name = 'fit.tex') {
  const ctx = await browser.newContext({ ...opts, serviceWorkers: 'block' });
  await ctx.addInitScript(([d, n]) => {
    if (!localStorage.getItem('texglass:last')) {
      localStorage.setItem('texglass:last', d);
      localStorage.setItem('texglass:last-name', n);
      localStorage.setItem('texglass:coach', 'done');
    }
  }, [DOC, name]);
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
  await page.waitForTimeout(300);
  return { ctx, page, errors };
}

const rows = (page) => page.evaluate(() => {
  const kids = [...document.querySelector('.toolbar').children].filter((el) => el.getClientRects().length && !el.classList.contains('status'));
  return new Set(kids.map((el) => Math.round(el.getBoundingClientRect().top / 10))).size;
});
const layout = (page) => page.$$eval('.toolbar > *', (a) => a.filter((e) => e.getClientRects().length).map((e) => (e.id || e.className) + '@' + Math.round(e.getBoundingClientRect().top)).join(' '));
const inMenu = (page) => page.$$eval('#more-compact > *', (a) => a.map((e) => e.id || e.className));

async function launch(t) {
  try { return await playwright.chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return null; }
}

test('the toolbar keeps one row from 761px up, moving buttons into … and back', { skip: !playwright && 'Playwright is not installed' }, async (t) => {
  const browser = await launch(t);
  if (!browser) return;
  try {
    const { ctx, page, errors } = await open(browser, { viewport: { width: 1440, height: 800 } });
    assert.deepEqual(await inMenu(page), [], 'a wide window keeps every button in the toolbar');
    assert.equal(await page.locator('#support-bar').isVisible(), true);
    for (const w of [1200, 1024, 900, 800, 761]) {
      await page.setViewportSize({ width: w, height: 800 });
      await page.waitForTimeout(300);
      assert.equal(await rows(page), 1, `one toolbar row at ${w}px (in the menu: ${(await inMenu(page)).join(', ')})`);
    }
    // at 761px some buttons are in the menu; they still work from there and close it
    const moved = await inMenu(page);
    assert.ok(moved.includes('fold-proofs'), 'Hide proofs moved: ' + moved.join(', '));
    assert.equal(await page.locator('#support-bar').isVisible(), false, 'the Support pill gave way');
    await page.click('#more');
    assert.equal(await page.locator('#more-menu #support').isVisible(), true, '… keeps the Support link');
    assert.equal(await page.getAttribute('#more-compact #fold-proofs', 'role'), 'menuitem');
    await page.click('#more-compact #fold-proofs');
    assert.equal(await page.getAttribute('#fold-proofs', 'aria-pressed'), 'true');
    assert.equal(await page.locator('#more-menu').isVisible(), false, 'using a moved button closes the menu');
    // opening … from the keyboard keeps focus in the menu (refitting must not move the focused button)
    await page.focus('#more');
    await page.keyboard.press('ArrowDown');
    await page.waitForTimeout(300);
    const first = await page.evaluate(() => document.activeElement.id);
    assert.ok(await page.evaluate(() => document.getElementById('more-menu').contains(document.activeElement)), 'focus in the menu: ' + first);
    await page.keyboard.press('ArrowDown');
    assert.notEqual(await page.evaluate(() => document.activeElement.id), first, 'arrow keys still move through the menu');
    await page.keyboard.press('Escape');
    // a refit keeps focus on a moved button: in the open menu across a resize, and back in the toolbar
    await page.setViewportSize({ width: 780, height: 800 });
    await page.waitForTimeout(300);
    await page.click('#more');
    await page.focus('#more-compact #zoom-in');
    await page.setViewportSize({ width: 781, height: 800 });
    await page.waitForTimeout(300);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'zoom-in', 'Zoom in keeps focus after a refit in the open menu');
    const zoom = await page.textContent('#zoom-level');
    await page.keyboard.press('Enter');
    assert.notEqual(await page.textContent('#zoom-level'), zoom, 'and still works from the keyboard');
    await page.setViewportSize({ width: 1440, height: 800 });
    await page.waitForTimeout(300);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'zoom-in', 'Zoom in keeps focus when it moves back to the toolbar');
    // focused in the toolbar, then moved into the closed menu: focus goes to …
    await page.mouse.click(700, 500); // closes the menu
    assert.equal(await page.locator('#more-menu').isVisible(), false);
    await page.focus('#zoom-in');
    await page.setViewportSize({ width: 780, height: 800 });
    await page.waitForTimeout(300);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'more', 'focus moves to … with the button');
    // wide again: everything back, in its own place
    await page.setViewportSize({ width: 1440, height: 800 });
    await page.waitForTimeout(300);
    assert.deepEqual(await inMenu(page), []);
    assert.equal(await page.evaluate(() => document.getElementById('fold-proofs').previousElementSibling.className), 'zoom-group');
    assert.equal(await page.getAttribute('#fold-proofs', 'role'), null);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally {
    await browser.close();
  }
});

test('a long file name moves buttons into … rather than wrapping the toolbar', { skip: !playwright && 'Playwright is not installed' }, async (t) => {
  const browser = await launch(t);
  if (!browser) return;
  try {
    const { ctx, page, errors } = await open(browser, { viewport: { width: 1280, height: 800 } }, 'a-very-long-file-name-for-a-paper-with-many-authors-v3-final.tex');
    assert.equal(await rows(page), 1);
    // narrower still, Add to library goes into … too; its card then hangs under …, not in the corner
    await page.setViewportSize({ width: 780, height: 800 });
    await page.waitForTimeout(300);
    assert.equal(await rows(page), 1, await layout(page));
    assert.ok((await inMenu(page)).includes('bookmark'), 'in the menu: ' + (await inMenu(page)).join(', '));
    await page.click('#more');
    await page.click('#more-compact #bookmark');
    await page.waitForSelector('#bookmark-pop:not([hidden])');
    await page.waitForTimeout(300);
    const pos = await page.evaluate(() => ({ pop: document.getElementById('bookmark-pop').getBoundingClientRect(), more: document.getElementById('more').getBoundingClientRect() }));
    assert.ok(pos.pop.top >= pos.more.bottom && pos.pop.right >= pos.more.left, `the card is under … (card ${pos.pop.left},${pos.pop.top}; … ${pos.more.left},${pos.more.bottom})`);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally {
    await browser.close();
  }
});

test('on a phone the … menu keeps its buttons two to a row', { skip: !playwright && 'Playwright is not installed' }, async (t) => {
  const browser = await launch(t);
  if (!browser) return;
  try {
    const { ctx, page, errors } = await open(browser, playwright.devices['iPhone 13']);
    await page.click('#more');
    const box = await page.evaluate(() => {
      const r = (id) => document.getElementById(id).getBoundingClientRect();
      return { s: r('settings'), t: r('theme-toggle'), share: r('share'), lib: r('bookmark'), menu: document.getElementById('more-compact').getBoundingClientRect() };
    });
    assert.ok(Math.abs(box.s.top - box.t.top) < 2, 'Settings and the theme share a row');
    assert.ok(Math.abs(box.share.top - box.lib.top) < 2, 'Share and Add to library share a row');
    assert.ok(Math.abs(box.s.width - box.t.width) < 2 && box.s.width < box.menu.width * 0.6, 'even half-width columns');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally {
    await browser.close();
  }
});
