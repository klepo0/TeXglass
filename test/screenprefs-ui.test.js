'use strict';
// The web viewer remembers settings and the last paper per kind of screen (src/screenprefs.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

let chromium = null;
try { ({ chromium } = require('playwright')); } catch (e) { /* not installed */ }

const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json' };

test('a laptop screen and a big monitor each keep their own last paper and theme', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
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
    // The screen this page is on: test:screen, [width, height] (moving the window to another monitor).
    await page.addInitScript(() => {
      const [w, h] = JSON.parse(localStorage.getItem('test:screen') || '[1440, 900]');
      Object.defineProperty(screen, 'width', { get: () => w });
      Object.defineProperty(screen, 'height', { get: () => h });
      if (!localStorage.getItem('test:seeded')) {
        localStorage.setItem('test:seeded', '1');
        localStorage.setItem('texglass:last', 'A laptop paragraph.');
        localStorage.setItem('texglass:theme', 'light');
      }
    });
    const onScreen = async (w, h) => {
      await page.evaluate(([a, b]) => localStorage.setItem('test:screen', JSON.stringify([a, b])), [w, h]);
      await page.reload();
    };
    const shows = (text) => page.locator('#preview .src-block > p', { hasText: text }).waitFor();
    const theme = () => page.evaluate(() => document.documentElement.dataset.theme);

    await page.goto('http://texglass.test/index.html');
    await shows('A laptop paragraph.');
    assert.equal(await theme(), 'light');

    // On the monitor for the first time: starts from what the laptop used.
    await onScreen(2560, 1440);
    await shows('A laptop paragraph.');
    assert.equal(await theme(), 'light');
    // ... then reads another paper in the dark there.
    await page.keyboard.press('Control+e');
    await page.locator('#preview .src-block > p', { hasText: 'A laptop paragraph.' }).click();
    await page.fill('#inline-source', 'A monitor paragraph.');
    await page.click('#mode-preview');
    await shows('A monitor paragraph.');
    await page.click('#theme-toggle');
    assert.equal(await theme(), 'dark');
    await page.waitForFunction(() => localStorage.getItem('texglass:last') === 'A monitor paragraph.');

    // Back on the laptop: its own paper and theme.
    await onScreen(1440, 900);
    await shows('A laptop paragraph.');
    assert.equal(await theme(), 'light');

    // And the monitor again.
    await onScreen(2560, 1440);
    await shows('A monitor paragraph.');
    assert.equal(await theme(), 'dark');
  } finally {
    await browser.close();
  }
});
