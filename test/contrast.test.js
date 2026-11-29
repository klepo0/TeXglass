'use strict';
// The contrast setting (src/contrast.js): five steps for every theme and look, the
// slider in Settings, kept in the browser, never in print. The browser parts run in
// a real browser and are skipped where Playwright and a browser are not installed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const C = require('../src/contrast.js');

const ROOT = path.join(__dirname, '..');

// The themes' own colours, read from the stylesheets so the test follows them.
function tokens(css, selector) {
  const i = css.indexOf(selector + ' {');
  assert.ok(i >= 0, 'no ' + selector);
  const body = css.slice(i, css.indexOf('}', i));
  const out = {};
  for (const m of body.matchAll(/--([\w-]+):\s*([^;]+);/g)) out[m[1]] = m[2].trim();
  return out;
}
const styles = fs.readFileSync(path.join(ROOT, 'styles.css'), 'utf8');
const notes = fs.readFileSync(path.join(ROOT, 'vscode/media/notes.css'), 'utf8');
const light = tokens(styles, ':root');
const dark = { ...light, ...tokens(styles, ':root[data-theme="dark"]') };
const resolve = (t) => { const o = { ...t }; for (const k in o) { const m = /^var\(--([\w-]+)\)$/.exec(o[k]); if (m) o[k] = o[m[1]]; } return o; };
const notesLight = resolve({ ...light, ...tokens(notes, ':root[data-look="notes"]') });
const notesDark = resolve({ ...dark, ...tokens(notes, ':root[data-look="notes"][data-theme="dark"]') });
const THEMES = { light, dark, 'notes (paper)': notesLight, 'notes (board)': notesDark };

const at = (t, n) => ({ ...t, ...C.adjust(t, n) });
const textRatio = (t) => C.ratio(C.parse(t.ink), C.parse(t.paper));

test('each step moves text contrast the same way in every theme and look', () => {
  for (const [name, t] of Object.entries(THEMES)) {
    const r = [-2, -1, 0, 1, 2].map((n) => textRatio(at(t, n)));
    for (let i = 1; i < r.length; i++) assert.ok(r[i] > r[i - 1], `${name}: ${r.map((x) => x.toFixed(1)).join(' < ')}`);
    assert.ok(r[0] >= 5, `${name}: Softest text still easy to read (${r[0].toFixed(2)})`);
    assert.ok(r[4] >= 15, `${name}: Highest is near black on white (${r[4].toFixed(2)})`);
  }
});

test('softer never takes quieter text below AA, and keeps it quieter than the text when higher', () => {
  for (const [name, t] of Object.entries(THEMES)) {
    for (const n of [-2, -1]) {
      const o = at(t, n);
      for (const k of ['muted', 'accent', 'warn', 'missing']) {
        const before = C.ratio(C.parse(t[k]), C.parse(t.paper));
        const after = C.ratio(C.parse(o[k]), C.parse(o.paper));
        assert.ok(after >= Math.min(4.5, before) - 0.03, `${name} ${n} --${k}: ${after.toFixed(2)}`);
      }
    }
    const o = at(t, 2);
    assert.ok(C.ratio(C.parse(o.muted), C.parse(o.paper)) < textRatio(o) - 3, `${name}: muted still quieter at Highest`);
  }
});

// Text is not only on the page: the side panel's tabs put --muted on --bg and the
// selected one --accent on --accent-soft; theorem boxes, code and filled buttons too.
test('no step takes text below 4.5:1 (or what it had) on any surface it sits on, selected tabs included', () => {
  const surfaces = ['paper', 'bg', 'accent-soft', 'thm-bg', 'def-bg', 'code-bg', 'on-accent'];
  for (const [name, t] of Object.entries(THEMES)) {
    for (const n of [-2, -1, 1, 2]) {
      const o = at(t, n);
      for (const k of ['ink', 'muted', 'accent', 'warn', 'missing']) {
        for (const s of surfaces) {
          if (!C.parse(t[s]) || C.parse(t[s]).a < 1 || !C.parse(t[k])) continue;
          const before = C.ratio(C.parse(t[k]), C.parse(t[s]));
          const after = C.ratio(C.parse(o[k]), C.parse(o[s]));
          assert.ok(after >= Math.min(4.5, before) - 0.03, `${name} step ${n}: --${k} on --${s} ${before.toFixed(2)} → ${after.toFixed(2)}`);
        }
      }
      // the side panel tabs, named
      const r = (fg, bg) => C.ratio(C.parse(o[fg]), C.parse(o[bg]));
      assert.ok(r('accent', 'accent-soft') >= Math.min(4.5, C.ratio(C.parse(t.accent), C.parse(t['accent-soft']))) - 0.03, `${name} ${n}: selected tab`);
      assert.ok(r('muted', 'bg') >= Math.min(4.5, C.ratio(C.parse(t.muted), C.parse(t.bg))) - 0.03, `${name} ${n}: inactive tab`);
    }
  }
});

test('Standard changes nothing; higher steps stop dimming figures; the sheet is for the screen only', () => {
  assert.deepEqual(C.adjust(dark, 0), {});
  assert.equal(C.stylesheet(dark, 'standard'), '');
  assert.equal(C.adjust(dark, 1)['img-filter'], 'none');
  assert.equal(C.adjust(dark, -1)['img-filter'], undefined);
  const sheet = C.stylesheet(dark, 'higher');
  assert.match(sheet, /^@media screen \{ :root \{ /);
  assert.match(sheet, /--ink: #[0-9a-f]{6} !important;/);
  assert.match(sheet, /--tg-img-filter: none !important;/);
  // tinted boxes keep their difference from the page
  const o = at(dark, 2);
  assert.notEqual(o['thm-bg'], o.paper);
});

test('kept as texglass:contrast, unknown values read as Standard', () => {
  const m = new Map();
  const store = { get: (k) => (m.has(k) ? m.get(k) : null), set: (k, v) => m.set(k, v) };
  assert.equal(C.read(store), 'standard');
  C.write(store, 'higher');
  assert.equal(m.get('texglass:contrast'), 'higher');
  assert.equal(C.read(store), 'higher');
  m.set('texglass:contrast', 'loud');
  assert.equal(C.read(store), 'standard');
  assert.deepEqual(C.LEVELS.map((l) => l.id), ['softest', 'softer', 'standard', 'higher', 'highest']);
});

test('the VS Code setting offers the same steps', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'vscode/package.json'), 'utf8'));
  const s = pkg.contributes.configuration.properties['texglass.contrast'] ||
    [].concat(pkg.contributes.configuration).map((c) => c.properties && c.properties['texglass.contrast']).find(Boolean);
  assert.ok(s, 'texglass.contrast');
  assert.deepEqual(s.enum, C.LEVELS.map((l) => l.id));
  assert.equal(s.default, 'standard');
});

// --- in the web viewer ------------------------------------------------------------------

let playwright = null;
try { playwright = require('playwright'); } catch (e) { /* not installed */ }
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json', '.svg': 'image/svg+xml' };
const DOC = String.raw`\documentclass{article}
\begin{document}
\section{One}\label{a}
Some words. See Section~\ref{a}.
\end{document}`;

test('web viewer: the Settings slider changes contrast at once, follows the theme, is kept, and leaves print alone', { skip: !playwright && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await playwright.chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message); return; }
  try {
    const ctx = await browser.newContext({ serviceWorkers: 'block', colorScheme: 'light' });
    await ctx.addInitScript((d) => {
      if (!localStorage.getItem('texglass:last')) {
        localStorage.setItem('texglass:last', d);
        localStorage.setItem('texglass:last-name', 'paper.tex');
        localStorage.setItem('texglass:coach-seen', '1');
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
    await page.waitForSelector('#preview a.ref');

    const ratio = () => page.evaluate(() => {
      const lum = (c) => {
        const [r, g, b] = c.match(/[\d.]+/g).map(Number).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const p = document.querySelector('#preview p');
      const probe = document.createElement('span');
      probe.style.color = 'var(--paper)';
      document.body.appendChild(probe);
      const bg = getComputedStyle(probe).color;
      probe.remove();
      const [x, y] = [lum(getComputedStyle(p).color), lum(bg)];
      return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
    });
    const setTheme = (theme) => page.evaluate((th) => { document.documentElement.dataset.theme = th; }, theme);

    await setTheme('dark');
    const darkStandard = await ratio();
    await page.evaluate(() => {
      const b = document.getElementById('coach-close') || null;
      if (b) b.click();
    });
    await page.click('#settings');
    const range = page.locator('#tg-contrast-range');
    await range.waitFor();
    assert.equal(await page.locator('.contrast-value').textContent(), 'Standard');
    await range.fill('4'); // Highest
    assert.equal(await page.locator('.contrast-value').textContent(), 'Highest');
    const darkHighest = await ratio();
    assert.ok(darkHighest > darkStandard + 4, `dark: ${darkStandard.toFixed(1)} → ${darkHighest.toFixed(1)}`);
    assert.equal(await page.evaluate(() => localStorage.getItem('texglass:contrast')), 'highest');

    // switching theme or look works it out again
    await setTheme('light');
    const lightHighest = await ratio();
    assert.ok(lightHighest > 19, `light highest ${lightHighest.toFixed(1)}`);
    // print keeps black on white
    await page.emulateMedia({ media: 'print' });
    const ink = await page.evaluate(() => getComputedStyle(document.querySelector('#preview p')).color);
    assert.equal(ink, 'rgb(0, 0, 0)');
    await page.emulateMedia({ media: 'screen' });

    await page.evaluate(() => { document.documentElement.dataset.look = 'notes'; });
    const notesHighest = await ratio();
    await range.fill('0'); // Softest
    const notesSoftest = await ratio();
    assert.ok(notesHighest > notesSoftest + 8, `notes: ${notesSoftest.toFixed(1)} … ${notesHighest.toFixed(1)}`);
    assert.ok(notesSoftest >= 5, `notes softest ${notesSoftest.toFixed(1)}`);

    // Back to standard: the sheet goes away
    await page.click('.contrast-reset');
    assert.equal(await page.locator('#tg-contrast').count(), 0);
    assert.equal(await page.evaluate(() => localStorage.getItem('texglass:contrast')), 'standard');

    // kept across a reload
    await range.fill('3');
    await page.reload();
    await page.waitForSelector('#preview a.ref');
    assert.equal(await page.evaluate(() => document.documentElement.dataset.contrast), 'higher');
    assert.equal(await page.locator('#tg-contrast').count(), 1);
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { await browser.close(); }
});

test('contrast.js is loaded by the viewer, the Overleaf panel and the VS Code preview, and cached offline', () => {
  const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
  assert.match(read('index.html'), /src="src\/contrast\.js"/);
  assert.match(read('browser/src/overleaf.html'), /src="src\/contrast\.js"/);
  assert.match(read('vscode/extension.js'), /res\('shared', 'contrast\.js'\)/);
  assert.match(read('vscode/scripts/copy-shared.js'), /'src\/contrast\.js'/);
  assert.ok(require('../sw.js').PRECACHE.includes('src/contrast.js'));
});
