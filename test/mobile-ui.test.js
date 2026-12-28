'use strict';
// The web viewer on phones and tablets: the compact toolbar, the side panel and
// the margin as drawers (swiped in from the edges), previews in a sheet at the
// bottom opened by a tap, display formulas that break onto more lines, writing
// in the margin with a pen, and the web app manifest. The browser parts run in
// emulated phones and tablets and are skipped where Playwright is not installed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { inkPath, inkSvg } = require('../src/margin.js');
const { PRECACHE } = require('../sw.js');

let playwright = null;
try { playwright = require('playwright'); } catch (e) { /* not installed */ }

const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };

const DOC = String.raw`\documentclass{article}
\usepackage{amsthm}
\newtheorem{theorem}{Theorem}[section]
\newtheorem{lemma}[theorem]{Lemma}
\begin{document}
\section{Introduction}
We study the heat equation $\partial_t u = \Delta u$ on a torus.\marginpar{An author's margin note.} The main result is Theorem~\ref{thm:main}, which relies on Lemma~\ref{lem:a}.
\begin{equation}\label{eq:est}
\|u(t)\|_{L^2} \le e^{-\lambda t}\|u(0)\|_{L^2} + \int_0^t e^{-\lambda(t-s)} \|f(s)\|_{L^2}\,ds + \sum_{k=1}^\infty \frac{1}{k^2} + \sum_{j=1}^\infty \frac{1}{j^3}.
\end{equation}
\section{Estimates}
\begin{lemma}\label{lem:a}
Let $u$ be a smooth solution. Then $\frac{d}{dt}\|u\|^2 \le -2\lambda \|u\|^2$.
\end{lemma}
${Array.from({ length: 12 }, (_, k) => `Filler paragraph ${k} with enough words to make the page scroll on a phone screen.`).join('\n\n')}
\section{Main result}
\begin{theorem}\label{thm:main}
Every solution decays exponentially, by Lemma~\ref{lem:a}.
\end{theorem}
\end{document}`;

test('pen strokes become one compact SVG path, and only well-formed ones are drawn', () => {
  assert.equal(inkPath([[1, 2, 3, 4, 3, 4, 6, 1]]), 'M1 2l2 2 3-3');
  assert.equal(inkPath([[5.4, 5.6]]), 'M5 6l0 0'); // a dot
  assert.equal(inkPath([[0, 0, 1, 1], [10, 10, 9, 12]]), 'M0 0l1 1M10 10l-1 2');
  const svg = inkSvg({ w: 40, h: 20, d: 'M0 0l1 1' });
  assert.match(svg, /^<svg class="tg-ink" viewBox="0 0 40 20"/);
  assert.match(svg, /d="M0 0l1 1"/);
  // notes come from files and gists: anything that is not a plain path is not drawn
  assert.equal(inkSvg({ w: 40, h: 20, d: 'M0 0"/><script>alert(1)</script>' }), '');
  assert.equal(inkSvg({ w: 40, h: 20 }), '');
  assert.equal(inkSvg(null), '');
  assert.match(inkSvg({ w: '1e9', h: -5, d: 'M0 0' }), /viewBox="0 0 4000 1"/);
});

test('the web app manifest names the viewer and its icons, and they are cached for offline use', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.match(html, /<link rel="manifest" href="manifest.webmanifest">/);
  const m = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.webmanifest'), 'utf8'));
  assert.equal(m.name, 'TeXglass');
  assert.equal(m.display, 'standalone');
  assert.equal(m.start_url, './');
  assert.ok(m.icons.some((i) => i.sizes === '512x512' && i.purpose === 'maskable'));
  assert.ok(m.icons.some((i) => i.sizes === '192x192'));
  assert.ok(PRECACHE.includes('manifest.webmanifest'));
  for (const i of m.icons) {
    assert.ok(fs.existsSync(path.join(ROOT, i.src)), i.src);
    assert.ok(PRECACHE.includes(i.src), `${i.src} is not in sw.js PRECACHE`);
  }
});

async function open(browser, device, firstVisit = false, source = DOC) {
  const ctx = await browser.newContext({ ...device, serviceWorkers: 'block' });
  if (firstVisit) await ctx.addInitScript(() => localStorage.setItem('texglass:coach', 'seen'));
  await ctx.addInitScript((d) => {
    if (!localStorage.getItem('texglass:last')) {
      localStorage.setItem('texglass:last', d);
      localStorage.setItem('texglass:last-name', 'heat.tex');
    }
  }, source);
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
  await page.waitForSelector('#preview a.ref');
  await page.waitForTimeout(300);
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

test('on a phone: one row of large buttons, drawers, formulas that fit, previews in a sheet', { skip: !playwright && 'Playwright is not installed' }, async (t) => {
  const browser = await launch(t);
  if (!browser) return;
  try {
    const { page, errors } = await open(browser, playwright.devices['iPhone 13']);

    // the toolbar: one row; the rest is at the top of the "…" menu
    const bar = await page.evaluate(() => ({
      h: document.querySelector('.toolbar').offsetHeight,
      inMenu: !!document.querySelector('#more-compact #mode-preview') && !!document.querySelector('#more-compact .zoom-group'),
      wide: document.documentElement.scrollWidth > innerWidth,
      small: [...document.querySelectorAll('.toolbar > button:not([hidden]), .toolbar .more-button')].filter((b) => b.offsetParent && b.offsetHeight < 44).map((b) => b.id),
    }));
    assert.ok(bar.h < 70, `toolbar is one row (${bar.h}px)`);
    assert.ok(bar.inMenu, 'mode switch and zoom moved into the menu');
    assert.equal(bar.wide, false, 'nothing runs off the side of the page');
    assert.deepEqual(bar.small, [], 'toolbar buttons are at least 44px tall');
    await page.tap('#more');
    assert.equal(await page.locator('#more-compact #mode-preview').isVisible(), true);
    await page.tap('#more-compact #mode-edit');
    assert.equal(await page.locator('#more-menu').isHidden(), true, 'choosing a mode closes the menu');
    assert.equal(await page.getAttribute('#mode-edit', 'aria-pressed'), 'true');
    await page.tap('#more');
    await page.tap('#more-compact #mode-preview');

    // the long display formula breaks onto more lines and fits the screen
    const math = await page.evaluate(() => {
      const el = document.querySelector('#preview .math-display');
      return { reflow: el.classList.contains('tg-reflow'), fits: el.scrollWidth <= el.clientWidth + 1 };
    });
    assert.ok(math.reflow && math.fits, 'the wide display breaks and fits');

    // the margin: a closed drawer over the text, opened by its button, closed by a tap outside
    const before = await page.evaluate(() => document.querySelector('#preview').classList.contains('tg-margin-overlay'));
    assert.ok(before, 'margin is a drawer');
    await page.tap('.tg-margin-toggle');
    await page.waitForSelector('.tg-margin.tg-margin-drawer .tg-mcard-par:not([hidden])');
    await page.waitForTimeout(400); // it slides in
    const drawer = await page.evaluate(() => {
      const r = document.querySelector('.tg-margin').getBoundingClientRect();
      return { right: r.right, vw: document.documentElement.clientWidth };
    });
    assert.ok(Math.abs(drawer.right - drawer.vw) < 2, 'the drawer sits at the right edge ' + JSON.stringify(drawer));
    await page.tap('#preview h2 >> nth=1', { position: { x: 20, y: 5 } });
    assert.equal(await page.locator('.tg-margin-drawer').count(), 0, 'a tap outside closes it');

    // a tap on a reference opens a sheet at the bottom, not a jump
    await page.evaluate(() => { document.getElementById('preview-pane').scrollTop = 0; });
    const link = page.locator('#preview a.ref', { hasText: '3.1' }).first();
    await link.tap();
    await page.waitForSelector('#ref-popover.tg-sheet:not([hidden]) .theorem');
    await page.waitForTimeout(400); // it slides up
    const sheet = await page.evaluate(() => {
      const r = document.querySelector('#ref-popover').getBoundingClientRect();
      return { bottom: r.bottom, left: r.left, width: r.width, vh: innerHeight, vw: document.documentElement.clientWidth, scroll: document.getElementById('preview-pane').scrollTop };
    });
    assert.ok(Math.abs(sheet.bottom - sheet.vh) < 2 && sheet.left === 0 && Math.abs(sheet.width - sheet.vw) < 2, 'a sheet across the bottom');
    assert.equal(sheet.scroll, 0, 'the tap did not jump');
    await page.tap('.tg-sheet-go');
    await page.waitForTimeout(600);
    assert.equal(await page.locator('#ref-popover').isHidden(), true, 'Go there closes the sheet');
    assert.ok(await page.evaluate(() => document.getElementById('preview-pane').scrollTop > 0), 'and goes to the theorem');

    // a tap outside the sheet closes it
    await page.evaluate(() => { document.getElementById('preview-pane').scrollTop = 0; });
    await link.tap();
    await page.waitForSelector('#ref-popover.tg-sheet:not([hidden])');
    await page.tap('#preview h2 >> nth=0', { position: { x: 60, y: 5 } });
    assert.equal(await page.locator('#ref-popover').isHidden(), true, 'a tap outside closes the sheet');

    // a swipe in from the left edge opens the side panel; a swipe back closes it
    const cdp = await page.context().newCDPSession(page);
    const swipe = async (x0, x1, y) => {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x0, y }] });
      for (let k = 1; k <= 8; k++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x0 + ((x1 - x0) * k) / 8, y }] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };
    assert.equal(await page.locator('#toc-pane').isHidden(), true);
    await swipe(4, 200, 400);
    await page.waitForSelector('#toc-pane:not([hidden])');
    await swipe(250, 40, 400);
    await page.waitForSelector('#toc-pane', { state: 'hidden' });
    // from the right edge: the margin
    await swipe(386, 180, 400);
    await page.waitForSelector('.tg-margin.tg-margin-drawer');

    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('on a tablet: a pen writes a note in the margin; the page keeps its layout', { skip: !playwright && 'Playwright is not installed' }, async (t) => {
  const browser = await launch(t);
  if (!browser) return;
  try {
    const { page, errors } = await open(browser, playwright.devices['iPad Mini']);
    // wider than a phone: the toolbar keeps its buttons and the margin is a column
    assert.equal(await page.locator('.toolbar > .mode-switch').count(), 1);
    assert.equal(await page.evaluate(() => document.querySelector('#preview').classList.contains('tg-margin-overlay')), false);

    const at = await page.evaluate(() => {
      const r = document.querySelector('.tg-margin').getBoundingClientRect();
      const c = document.querySelector('.tg-mcard').getBoundingClientRect();
      return { x: r.left + 20, y: c.bottom + 60 };
    });
    const cdp = await page.context().newCDPSession(page);
    const pen = (type, x, y) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, pointerType: 'pen' });
    const scroll = await page.evaluate(() => document.getElementById('preview-pane').scrollTop);
    await pen('mousePressed', at.x, at.y);
    for (let k = 1; k <= 12; k++) await pen('mouseMoved', at.x + k * 5, at.y + (k % 4) * 4);
    await pen('mouseReleased', at.x + 60, at.y);
    await page.waitForSelector('.tg-ink-live path[d^="M"]');
    // written strokes become one note after a pause
    await page.waitForSelector('.tg-mcard-user .tg-ink', { timeout: 4000 });
    const saved = await page.evaluate(() => {
      const k = Object.keys(localStorage).find((n) => n.startsWith('texglass:notes:'));
      return JSON.parse(localStorage.getItem(k)).notes;
    });
    assert.equal(saved.length, 1);
    assert.match(saved[0].ink.d, /^M\d+ \d+l/);
    assert.equal(saved[0].note, '');
    assert.equal(await page.evaluate(() => document.getElementById('preview-pane').scrollTop), scroll, 'the pen did not scroll the page');
    // a mouse in the margin does not draw
    await page.mouse.move(at.x, at.y + 120);
    await page.mouse.down();
    await page.mouse.move(at.x + 40, at.y + 140);
    await page.mouse.up();
    await page.waitForTimeout(1600);
    assert.equal(await page.locator('.tg-mcard-user').count(), 1);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('on a phone: Settings ends with About TeXglass, linking to the repository', { skip: !playwright && 'Playwright is not installed' }, async (t) => {
  const browser = await launch(t);
  if (!browser) return;
  try {
    const { page, errors } = await open(browser, playwright.devices['iPhone 13']);
    // Open is first on a phone; Settings appears at the top of More.
    const first = await page.evaluate(() => [...document.querySelectorAll('.toolbar > button, .toolbar > .more-group')].find((b) => b.offsetParent).id);
    assert.equal(first, 'open');
    assert.equal(await page.locator('#more-compact #settings').count(), 1, 'Settings is in More');
    await page.tap('#more');
    await page.tap('#settings');
    const repo = page.locator('.features-dialog .features-about #about-repo');
    await repo.scrollIntoViewIfNeeded();
    assert.equal(await repo.isVisible(), true, 'the repository link can be reached');
    assert.equal(await repo.getAttribute('href'), 'https://github.com/klepo0/TeXglass');
    assert.equal(await repo.getAttribute('target'), '_blank');
    const version = require('../vscode/package.json').version;
    await page.waitForFunction((v) => document.querySelector('.features-about .about-version').textContent === `Version ${v}.`, version);
    const links = await page.locator('.features-about a').evaluateAll((as) => as.map((a) => a.href));
    assert.ok(links.some((h) => h.endsWith('/docs/GUIDE.md')), 'the guide');
    assert.ok(links.includes('https://buymeacoffee.com/texglass'), 'the support page');
    // Settings fills the screen; its close button and Done are in view, and the
    // phone's Back closes it (and leaves the page where it was)
    await page.evaluate(() => { const l = document.querySelector('.features-list'); l.scrollTop = l.scrollHeight; }); // scrolled to the end
    const inView = await page.evaluate(() => ['.features-back', '.features-done'].map((sel) => {
      const r = document.querySelector('.features-dialog ' + sel).getBoundingClientRect();
      return r.top >= 0 && r.bottom <= innerHeight && r.height >= 44;
    }));
    assert.deepEqual(inView, [true, true], 'Back and Done are on screen and large enough to tap');
    const url = page.url();
    await page.goBack();
    await page.waitForFunction(() => !document.querySelector('.features-dialog').open);
    assert.equal(page.url(), url, 'Back closed Settings without leaving the page');
    await page.tap('#more');
    await page.tap('#settings');
    await page.tap('.features-back');
    assert.equal(await page.evaluate(() => document.querySelector('.features-dialog').open), false, 'the Back arrow closes it');
    await page.waitForTimeout(200);
    assert.equal(await page.evaluate(() => !!(history.state && history.state.tgSettings)), false, 'and drops its history entry');
    await page.tap('#more');
    await page.tap('#settings');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.features-dialog').open);

    // and back on a wide window
    await page.setViewportSize({ width: 1200, height: 800 });
    await page.waitForTimeout(200);
    const order = await page.evaluate(() => {
      const ids = [...document.querySelectorAll('.toolbar > *')].map((e) => e.id);
      return { open: ids.indexOf('open'), settings: ids.indexOf('settings'), hand: ids.indexOf('hand-toggle') };
    });
    assert.ok(order.open >= 0 && order.settings > order.open && order.hand === order.settings + 1, JSON.stringify(order));
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('on an iPhone: Open goes straight to Files, where .tex files can be picked, and a picture picked by mistake is turned away', { skip: !playwright && 'Playwright is not installed' }, async (t) => {
  const browser = await launch(t);
  if (!browser) return;
  try {
    const { page, errors } = await open(browser, playwright.devices['iPhone 13']);
    // iOS matches `accept` by file type and has none for .tex, so ".tex" would grey every .tex file out;
    // no `accept` at all offers Photo Library and Take Photo first. application/octet-stream is
    // public.data there: every file, and no picture or video, so Files opens straight away.
    for (const id of ['file-input', 'archive-input', 'compare-file-input']) {
      assert.equal(await page.getAttribute('#' + id, 'accept'), 'application/octet-stream', `#${id} takes any file`);
    }
    await page.setInputFiles('#file-input', { name: 'photo.png', mimeType: 'image/png', buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47]) });
    await page.waitForFunction(() => /photo\.png is not a \.tex file/.test(document.body.textContent));
    assert.equal(await page.textContent('#file-name'), 'heat.tex', 'the open document stays');
    await page.setInputFiles('#file-input', { name: 'other.tex', mimeType: '', buffer: Buffer.from('\\documentclass{article}\\begin{document}Picked on a phone.\\end{document}') });
    await page.waitForFunction(() => /Picked on a phone/.test(document.getElementById('preview').textContent));
    assert.equal(await page.textContent('#file-name'), 'other.tex');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('on a computer the file inputs keep their filter', { skip: !playwright && 'Playwright is not installed' }, async (t) => {
  const browser = await launch(t);
  if (!browser) return;
  try {
    const { page } = await open(browser, { viewport: { width: 1200, height: 800 } });
    assert.match(await page.getAttribute('#file-input', 'accept'), /\.tex/);
  } finally {
    await browser.close();
  }
});

test('320 and 390 px: Open, Contents, Find and Pins work without More', { skip: !playwright && 'Playwright is not installed' }, async (t) => {
  const browser = await launch(t);
  if (!browser) return;
  try {
    for (const width of [320, 390]) {
      const { ctx, page, errors } = await open(browser, {
        ...playwright.devices['iPhone 13'], viewport: { width, height: 800 },
      });
      page.setDefaultTimeout(8000);
      const toolbar = await page.evaluate(() => {
        const controls = [...document.querySelectorAll('.toolbar > button, .toolbar > .more-group > button')]
          .filter((b) => !b.hidden && b.getClientRects().length);
        return { ids: controls.map((b) => b.id), boxes: controls.map((b) => b.getBoundingClientRect().toJSON()),
          overflow: document.documentElement.scrollWidth > innerWidth };
      });
      assert.deepEqual(toolbar.ids, ['open', 'toc-toggle', 'find', 'pins', 'more'], 'the visual and DOM order agree');
      assert.equal(toolbar.overflow, false);
      assert.ok(toolbar.boxes.every((r, i, list) => r.width >= 44 && r.height >= 44 &&
        r.left >= 0 && r.right <= width && (i === 0 || r.left >= list[i - 1].right)), 'non-overlapping touch targets that fit');

      await page.getByRole('button', { name: 'Open', exact: true }).tap();
      await page.locator('#arxiv-dialog[open]').waitFor();
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.tap('#arxiv-local-file')]);
      await chooser.setFiles({ name: 'mobile-toolbar.tex', mimeType: 'application/octet-stream', buffer: Buffer.from(DOC) });
      await page.waitForFunction(() => document.getElementById('file-name').textContent === 'mobile-toolbar.tex');
      await page.locator('#arxiv-dialog').waitFor({ state: 'hidden' });

      await page.getByRole('button', { name: 'Contents', exact: true }).tap();
      await page.locator('#toc-pane:not([hidden]) [data-side-tab="toc"][aria-selected="true"]').waitFor();
      await page.locator('#toc-pane').getByRole('link', { name: /Estimates/ }).tap();
      await page.locator('#toc-pane').waitFor({ state: 'hidden' });

      await page.getByRole('button', { name: 'Find', exact: true }).tap();
      await page.getByRole('tab', { name: 'Go to', exact: true }).tap();
      await page.fill('.find-input', 'Lemma 2.1');
      await page.locator('.goto-list').getByRole('option').filter({ hasText: 'Lemma 2.1' }).waitFor();
      await page.press('.find-input', 'Enter');
      await page.keyboard.press('Escape');

      await page.evaluate(() => window.TeXglassViewer.insight().pin(document.querySelector('#preview .theorem[data-label="lem:a"]')));
      await page.getByRole('button', { name: /^Pins:/ }).tap();
      await page.locator('.side-pins .tg-pins-go').filter({ hasText: 'Lemma 2.1' }).waitFor();
      // Keyboard/programmatic activation of the dedicated Contents control while
      // Pins is open should switch tabs, not toggle the whole drawer closed.
      await page.locator('#toc-toggle').focus();
      await page.keyboard.press('Enter');
      await page.locator('#toc-pane:not([hidden]) [data-side-tab="toc"][aria-selected="true"]').waitFor();
      await page.tap('#toc-close');
      await page.getByRole('button', { name: /^Pins:/ }).tap();
      await page.locator('.side-pins').waitFor();
      await page.tap('#toc-close');
      await page.getByRole('button', { name: 'Contents', exact: true }).tap();
      await page.locator('#toc-pane:not([hidden]) [data-side-tab="toc"][aria-selected="true"]').waitFor();
      assert.deepEqual(errors, []);
      await ctx.close();
    }
  } finally {
    await browser.close();
  }
});

test('phone More offers Settings, theme and Share to keyboard navigation; desktop gets them back', { skip: !playwright && 'Playwright is not installed' }, async (t) => {
  const browser = await launch(t);
  if (!browser) return;
  try {
    const { page } = await open(browser, { viewport: { width: 390, height: 800 } });
    await page.locator('#more').focus();
    await page.keyboard.press('ArrowDown');
    const focused = () => page.evaluate(() => document.activeElement.id);
    assert.equal(await focused(), 'settings');
    await page.keyboard.press('ArrowDown');
    assert.equal(await focused(), 'theme-toggle');
    await page.keyboard.press('Enter');
    assert.equal(await focused(), 'more');
    assert.equal(await page.locator('#more-menu').isHidden(), true);
    assert.equal(await page.locator('#more-compact #share').getAttribute('role'), 'menuitem');
    await page.setViewportSize({ width: 1200, height: 800 });
    await page.locator('.toolbar > #share').waitFor({ state: 'attached' });
    for (const id of ['settings', 'theme-toggle', 'share']) {
      const action = page.locator('.toolbar > #' + id);
      assert.equal(await action.isVisible(), true);
      assert.equal(await action.getAttribute('role'), null);
    }
    await page.keyboard.press('Control+f');
    assert.equal(await page.locator('.find-input').isVisible(), true);
  } finally {
    await browser.close();
  }
});

async function verifyPhoneZoom(browser) {
  const { ctx, page, errors } = await open(browser, playwright.devices['iPhone 13'], true);
  try {
    assert.equal(await page.locator('.tg-coach-card').count(), 0, 'exercise the phone with no tour open');
    // Count native touch releases and clicks to catch a delayed double activation.
    await page.evaluate(() => {
      window.zoomTapEvents = [];
      for (const id of ['more', 'zoom-in', 'zoom-out', 'zoom-level']) {
        const button = document.getElementById(id);
        button.addEventListener('touchend', (e) => window.zoomTapEvents.push([id, 'release', e.defaultPrevented]));
        button.addEventListener('click', () => window.zoomTapEvents.push([id, 'click']));
      }
    });
    await page.tap('#more', { timeout: 2500 });
    assert.equal(await page.getAttribute('#more', 'aria-expanded'), 'true');
    await page.tap('#zoom-in');
    assert.equal(await page.locator('#zoom-level').textContent(), '110%');
    await page.tap('#zoom-in');
    assert.equal(await page.locator('#zoom-level').textContent(), '125%');
    await page.tap('#zoom-level');
    assert.equal(await page.locator('#zoom-level').textContent(), '100%');
    assert.deepEqual(await page.evaluate(() => window.zoomTapEvents),
      ['more', 'zoom-in', 'zoom-in', 'zoom-level'].flatMap((id) => [[id, 'click'], [id, 'release', true]]));
    const dragWasPrevented = await page.locator('#zoom-in').evaluate((b) => {
      const r = b.getBoundingClientRect();
      const point = { identifier: 1, clientX: r.x + r.width / 2, clientY: r.y + 10 };
      const send = (kind, touches, changedTouches) => {
        const e = new Event(kind, { bubbles: true, cancelable: true });
        Object.defineProperties(e, { touches: { value: touches }, changedTouches: { value: changedTouches } });
        b.dispatchEvent(e);
        return e.defaultPrevented;
      };
      send('touchstart', [point], [point]);
      send('touchmove', [{ ...point, clientY: point.clientY + 30 }], []);
      return send('touchend', [], [point]);
    });
    assert.equal(dragWasPrevented, false);
    assert.equal(await page.locator('#zoom-level').textContent(), '100%');
    await page.locator('#zoom-in').press('Enter');
    assert.equal(await page.locator('#zoom-level').textContent(), '110%');
    await page.locator('#zoom-level').press('Enter');
    assert.equal(await page.locator('#zoom-level').textContent(), '100%');
    await page.tap('#more');

    const zoom = () => page.locator('#zoom-level').textContent();
    const gesture = (kind, points) => page.evaluate(({ kind, points }) => {
      const pane = document.querySelector('#preview-pane');
      const target = pane.querySelector('.document');
      const touches = points.map(([identifier, clientX, clientY]) => ({ target, identifier, clientX, clientY }));
      const event = new Event(kind, { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'touches', { value: touches });
      target.dispatchEvent(event);
      return event.defaultPrevented;
    }, { kind, points });
    // A normal scroll never has its touch events suppressed.
    assert.equal(await gesture('touchstart', [[1, 160, 290]]), false);
    assert.equal(await gesture('touchmove', [[1, 160, 245]]), false);
    await gesture('touchend', []);
    assert.equal(await zoom(), '100%');

    const point = await page.evaluate(() => {
      const pane = document.getElementById('preview-pane');
      const blocks = [...document.getElementById('preview').children].filter((b) => b.getBoundingClientRect().height > 0);
      const block = blocks[Math.floor(blocks.length / 2)];
      pane.scrollTop += block.getBoundingClientRect().top - 245;
      document.body.dataset.zoomTestBlock = String([...block.parentNode.children].indexOf(block));
      return { y: block.getBoundingClientRect().top + block.getBoundingClientRect().height / 2,
        toolbar: document.querySelector('.toolbar').getBoundingClientRect().height };
    });
    const points = (r) => [[1, 195 - r, point.y], [2, 195 + r, point.y]];
    assert.equal(await gesture('touchstart', points(50)), true);
    assert.equal(await gesture('touchmove', points(75)), true);
    // The paper is zoomed before releasing either finger.
    await page.waitForFunction(() => document.getElementById('zoom-level').textContent === '150%');
    assert.equal(await gesture('touchend', points(70).slice(0, 1)), true);
    assert.equal(await gesture('touchmove', [[1, 40, point.y + 25]]), true);
    await gesture('touchend', []);
    assert.equal(await zoom(), '150%');
    // WebKit can commit its scroll offset on the next rendering frame.
    await page.waitForFunction((y) => {
      const block = document.getElementById('preview').children[Number(document.body.dataset.zoomTestBlock)];
      const r = block.getBoundingClientRect();
      return Math.abs(r.top + r.height / 2 - y) < 12;
    }, point.y, { timeout: 2000 });
    const after = await page.evaluate(() => ({
      toolbar: document.querySelector('.toolbar').getBoundingClientRect().height,
      remembered: localStorage.getItem('texglass:zoom'),
    }));
    assert.equal(after.toolbar, point.toolbar, 'only the paper scales');
    assert.equal(after.remembered, '1.5');

    await gesture('touchstart', points(62.5));
    await gesture('touchmove', points(37.5));
    await gesture('touchend', []); // flush any last move before the next frame
    assert.equal(await zoom(), '90%');
    await page.tap('#more');
    assert.equal(await page.getAttribute('#more', 'aria-expanded'), 'true');
    if (browser.browserType().name() === 'chromium') {
      await page.tap('#more');
      const cdp = await ctx.newCDPSession(page);
      const touch = (type, ps) => cdp.send('Input.dispatchTouchEvent', {
        type, touchPoints: ps.map(([id, x, y]) => ({ id, x, y })),
      });
      await touch('touchStart', points(60));
      await touch('touchMove', points(100));
      await touch('touchEnd', []);
      await page.waitForFunction(() => document.getElementById('zoom-level').textContent === '150%');
      const previousScroll = await page.locator('#preview-pane').evaluate((el) => el.scrollTop);
      await touch('touchStart', [[1, 195, 510]]);
      for (const y of [480, 440, 400, 360, 320, 280]) await touch('touchMove', [[1, 195, y]]);
      await touch('touchEnd', []);
      await page.waitForFunction((previous) => document.getElementById('preview-pane').scrollTop > previous + 10, previousScroll);
      assert.equal(await zoom(), '150%', 'a native one-finger scroll does not zoom');
      await cdp.detach();
    }
    const failures = browser.browserType().name() === 'webkit'
      ? errors.filter((e) => e !== 'ResizeObserver loop completed with undelivered notifications.')
      : errors;
    assert.deepEqual(failures, []);
  } finally { await ctx.close(); }
}

test('first visit on a phone: More and zoom respond on the first tap; pinch zoom keeps the text under the fingers', { skip: !playwright && 'Playwright is not installed' }, async (t) => {
  const browser = await launch(t);
  if (!browser) return;
  try { await verifyPhoneZoom(browser); } finally { await browser.close(); }
});

test('first visit and pinch zoom also work in WebKit with the iPhone layout', { skip: !playwright && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await playwright.webkit.launch(); } catch (e) { t.skip('no WebKit: ' + e.message.split('\n')[0]); return; }
  try { await verifyPhoneZoom(browser); } finally { await browser.close(); }
});

test('on a phone: sideways swipes do not move the paper or toolbar; a wide equation scrolls locally', { skip: !playwright && 'Playwright is not installed' }, async (t) => {
  const browser = await launch(t);
  if (!browser) return;
  try {
    const extra = '\n\nA long inline term: $\\underbrace{' + 'abcdefghij'.repeat(12) + '}_{\\text{one term}}$.\n\n' +
      '\\[\\begin{matrix}' + Array(14).fill('12345').join(' & ') + '\\\\' + Array(14).fill('67890').join(' & ') + '\\end{matrix}\\]\n';
    const source = DOC.replace('\\end{document}', extra + '\\end{document}');
    const { ctx, page, errors } = await open(browser, playwright.devices['iPhone 13'], false, source);
    const cdp = await ctx.newCDPSession(page);
    const swipe = async (x, y, dx, dy) => {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      for (let i = 1; i <= 8; i++) {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + dx * i / 8, y: y + dy * i / 8 }] });
      }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await page.waitForTimeout(220);
    };
    const offsets = () => page.evaluate(() => {
      const pane = document.getElementById('preview-pane');
      return [pane.scrollLeft, window.scrollX, document.querySelector('.toolbar').getBoundingClientRect().left,
        document.getElementById('preview').getBoundingClientRect().left, pane.scrollTop];
    });
    // Swipe in the middle of normal prose, not in equation controls or in the
    // edge-swipe areas reserved for opening the drawers.
    const overflow = await page.locator('#preview').evaluate((article) => {
      // Simulate an over-wide object from an imported document, which must
      // never turn the whole reader into a horizontal scroll container.
      const wide = document.createElement('div');
      wide.id = 'wide-fixture';
      wide.style.cssText = 'width: 950px; height: 1px; pointer-events: none';
      article.prepend(wide);
      const pane = document.getElementById('preview-pane');
      return pane.scrollWidth - pane.clientWidth;
    });
    assert.ok(overflow > 100, 'there is a genuine horizontal overflow to contain');
    const before = await offsets();
    await swipe(290, 150, -165, 0);
    assert.deepEqual((await offsets()).slice(0, 4), before.slice(0, 4), 'left swipe');
    await swipe(90, 150, 155, 0);
    assert.deepEqual((await offsets()).slice(0, 4), before.slice(0, 4), 'right swipe');
    await swipe(170, 520, 0, -260);
    assert.ok((await offsets())[4] > before[4] + 20, 'vertical reading scroll is still native');
    await page.locator('#wide-fixture').evaluate((el) => el.remove());
    const matrix = page.locator('#preview .math-display').last();
    await matrix.evaluate((el) => el.scrollIntoView({ block: 'center', inline: 'nearest' }));
    assert.ok(await matrix.evaluate((el) => el.scrollWidth > el.clientWidth + 250), 'matrix is wider than its own box');
    await page.waitForTimeout(400);
    const rect = await matrix.boundingBox();
    const anchored = await offsets();
    await swipe(280, Math.round(rect.y + rect.height / 2), -140, 0);
    assert.ok(await matrix.evaluate((el) => el.scrollLeft > 20), 'the matrix can still be read sideways');
    assert.deepEqual((await offsets()).slice(0, 4), anchored.slice(0, 4), 'the page is not dragged with the matrix');
    assert.equal(anchored[0], 0, 'jumping to the matrix did not pan the paper');
    assert.deepEqual(errors, []);
    await cdp.detach();
  } finally {
    await browser.close();
  }
});

test('the mobile toolbar is opaque and clears the system safe area on phone and iPad', { skip: !playwright && 'Playwright is not installed' }, async (t) => {
  const browser = await launch(t);
  if (!browser) return;
  try {
    for (const name of ['iPhone 13', 'iPad Mini']) {
      const { ctx, page, errors } = await open(browser, playwright.devices[name]);
      const toolbar = page.locator('.toolbar');
      const paint = () => toolbar.evaluate((el) => {
        const s = getComputedStyle(el);
        return [s.backdropFilter, s.backgroundColor, parseFloat(s.paddingTop), parseFloat(s.paddingLeft), parseFloat(s.paddingRight)];
      });
      const normal = await paint();
      const cdp = await ctx.newCDPSession(page);
      await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 34, left: 19, right: 21, bottom: 0 } });
      const [filter, color, top, left, right] = await paint();
      assert.deepEqual([top, left, right], [normal[2] + 34, normal[3] + 19, normal[4] + 21], name + ' adds safe-area space without losing its usual padding');
      assert.equal(filter, 'none', name + ' has no toolbar blur layer');
      assert.match(color, /^rgb\(/, name + ' uses an opaque surface');
      const button = await page.locator('#more').boundingBox();
      assert.ok(button.y >= 34 && button.x >= 19 && button.x + button.width <= await page.evaluate(() => innerWidth - 21));
      await page.tap('#more');
      assert.ok(await page.locator('#more-menu').isVisible(), 'More still opens below the toolbar');
      assert.deepEqual(errors, []);
      await ctx.close();
    }
  } finally {
    await browser.close();
  }
});

for (const engine of ['chromium', 'webkit']) {
  test(`tablet (${engine}): pending handwriting stays with its paper on a quick document switch`, { skip: !playwright && 'Playwright is not installed' }, async (t) => {
    let browser;
    try { browser = await playwright[engine].launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
    try {
      const { page, errors } = await open(browser, playwright.devices['iPad Mini']);
      await page.evaluate(() => {
        const pane = document.querySelector('#preview-pane');
        const margin = document.querySelector('.tg-margin').getBoundingClientRect();
        const authorNote = document.querySelector('.tg-mcard').getBoundingClientRect();
        const x = margin.left + 20, y = authorNote.bottom + 60;
        const fire = (type, id, dx, dy) => document.elementFromPoint(x, y).dispatchEvent(new PointerEvent(type, {
          bubbles: true, cancelable: true, pointerId: id, pointerType: 'pen', button: type === 'pointermove' ? -1 : 0,
          buttons: type === 'pointerdown' || type === 'pointermove' ? 1 : 0, clientX: x + dx, clientY: y + dy,
        }));
        fire('pointerdown', 201, 0, 0);
        fire('pointerdown', 202, 20, 30); // a second contact cannot steal the first
        fire('pointermove', 201, 10, 10);
        fire('lostpointercapture', 201, 0, 0);
        // Leave the first group before its timer can fire. Confirm the group has
        // already been handed off from the active pointer to the saved-note queue.
        const d = pane.querySelector('.tg-ink-live path')?.getAttribute('d');
        if (!/l10 10$/.test(d)) throw new Error('Original stroke was not retained: ' + d);
      });
      await page.setInputFiles('#file-input', { name: 'different.tex', mimeType: 'text/x-tex',
        buffer: Buffer.from(DOC.replace('Introduction', 'A different paper')) });
      await page.waitForFunction(() => document.querySelector('#preview').textContent.includes('A different paper'));
      assert.equal(await page.locator('.tg-ink-live, .tg-mcard-user .tg-ink').count(), 0, 'nothing leaked into the new paper');
      const saved = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('texglass:notes:'))
        .flatMap((k) => JSON.parse(localStorage.getItem(k)).notes).filter((a) => a.ink));
      assert.equal(saved.length, 1, 'saved immediately when switching away from the old paper');
      assert.match(saved[0].ink.d, /l10 10$/);
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });
}

for (const engine of ['chromium', 'webkit']) {
  test(`phone (${engine}): More reaches zoom and bookmarks by keyboard, and the card returns focus`, { skip: !playwright && 'Playwright is not installed' }, async (t) => {
    let browser;
    try { browser = await playwright[engine].launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
    try {
      const { page, errors } = await open(browser, playwright.devices['iPhone 13']);
      const active = () => page.evaluate(() => document.activeElement.id);
      const reach = async (id) => {
        for (let n = 0; n < 45 && await active() !== id; n++) await page.keyboard.press('ArrowDown');
        assert.equal(await active(), id, '#' + id + ' is reachable by arrow keys');
      };
      await page.locator('#more').focus();
      await page.keyboard.press('Enter');
      assert.equal(await page.locator('#more-menu').evaluate(el => el.contains(document.activeElement)), true);
      await reach('zoom-in');
      const zoomBefore = await page.locator('#zoom-level').textContent();
      await page.keyboard.press('Enter');
      assert.notEqual(await page.locator('#zoom-level').textContent(), zoomBefore);
      assert.equal(await page.locator('#more').getAttribute('aria-expanded'), 'true', 'zoom keeps the menu open');
      await reach('bookmark');
      await page.keyboard.press('Enter');
      const input = page.locator('#bookmark-pop .tag-input');
      assert.equal(await input.evaluate(el => el === document.activeElement), true);
      await input.fill('Reading list');
      await page.keyboard.press('Enter');
      await page.locator('#bookmark-done').click();
      assert.equal(await active(), 'more');
      await page.keyboard.press('ArrowDown');
      await reach('bookmark');
      await page.keyboard.press('Enter');
      assert.equal(await active(), 'bookmark-done', 'an existing bookmark opens without focusing the tag field');
      await page.keyboard.press('Escape');
      assert.equal(await active(), 'more');
      assert.equal(await page.locator('#bookmark-pop').isHidden(), true);
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });
}

test('landscape phone: the bookmark card scrolls above a reduced visual viewport', { skip: !playwright && 'Playwright is not installed' }, async (t) => {
  const browser = await launch(t);
  if (!browser) return;
  try {
    const { page, errors } = await open(browser, { viewport: { width: 667, height: 375 }, isMobile: true, hasTouch: true });
    await page.tap('#more');
    await page.tap('#bookmark');
    const card = page.locator('#bookmark-pop');
    const tags = card.locator('.tag-input');
    // Model the area visible above a landscape phone's software keyboard.
    await page.evaluate(() => {
      Object.defineProperty(window.visualViewport, 'height', { value: 145 });
      window.visualViewport.dispatchEvent(new Event('resize'));
    });
    for (let i = 1; i <= 3; i++) {
      await tags.fill('Long tag ' + i + ' stays on its own line');
      await tags.press('Enter');
    }
    const box = await card.evaluate((el) => ({
      top: el.getBoundingClientRect().top,
      bottom: el.getBoundingClientRect().bottom,
      canScroll: el.scrollHeight > el.clientHeight && getComputedStyle(el).overflowY === 'auto',
    }));
    assert.ok(box.top >= 7 && box.bottom <= 138 && box.canScroll, JSON.stringify(box));
    await card.getByRole('button', { name: 'Done' }).tap();
    assert.equal(await card.isHidden(), true);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'more');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

// Safari zooms into a text field under 16px when it gets focus (and stays
// zoomed after), so on touch screens every field is at least 16px: the ones in
// the page, ones in dialogs, and ones scripts make later.
test('on a phone: no text field is small enough for Safari to zoom into it, and double taps do not zoom', { skip: !playwright && 'Playwright is not installed' }, async (t) => {
  const browser = await launch(t);
  if (!browser) return;
  try {
    const { page, errors } = await open(browser, playwright.devices['iPhone 13']);
    const small = () => page.evaluate(() => {
      const sel = 'input:not([type=checkbox], [type=radio], [type=range], [type=button], [type=submit], [type=reset], [type=color], [type=file], [type=image], [type=hidden]), select, textarea, [contenteditable]:not([contenteditable=false])';
      return [...document.querySelectorAll(sel)].filter((e) => parseFloat(getComputedStyle(e).fontSize) < 16)
        .map((e) => `${e.id || e.className || e.tagName} ${getComputedStyle(e).fontSize}`);
    });
    assert.deepEqual(await small(), []);
    // My library's search (where this was first seen)
    await page.tap('#more');
    await page.tap('#library-open');
    assert.equal(await page.locator('#library-dialog').isVisible(), true);
    assert.ok(parseFloat(await page.locator('#library-search').evaluate((e) => getComputedStyle(e).fontSize)) >= 16);
    // fields added later by scripts, styled small
    await page.evaluate(() => {
      const box = document.createElement('div');
      box.style.fontSize = '11px';
      box.innerHTML = '<input class="late-a" style="font-size:12px"><textarea class="late-b"></textarea><select class="late-c"><option>x</option></select><div class="late-d" contenteditable="true">x</div>';
      document.body.append(box);
    });
    assert.deepEqual(await small(), []);
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).touchAction), 'manipulation');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('with a mouse, text fields keep their own sizes', { skip: !playwright && 'Playwright is not installed' }, async (t) => {
  const browser = await launch(t);
  if (!browser) return;
  try {
    const { page } = await open(browser, { viewport: { width: 1200, height: 800 } });
    assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById('library-search')).fontSize), '14px');
  } finally {
    await browser.close();
  }
});
