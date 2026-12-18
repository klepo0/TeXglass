'use strict';
// Settings → Sign-ins and keys (app.js accountsSection): every sign-in of the
// web viewer in one place (notes sync, private GitHub repositories, the AI
// assistant's keys), with its state, a button to its own form and one to sign
// out, and "Sign out of everything". api.github.com is played by a fake.
// Skipped where Playwright and a browser are not installed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

let chromium;
try { ({ chromium } = require('playwright')); } catch (e) { /* not installed */ }

const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json' };
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
const DOC = '\\documentclass{article}\n\\title{A Paper on Bounds}\n\\begin{document}\n\\maketitle\n\\section{Intro}\nWe work on the torus.\n\\end{document}\n';

async function serve(page) {
  await page.route('http://texglass.test/**', (route) => {
    const p = new URL(route.request().url()).pathname.replace(/^\//, '') || 'index.html';
    const file = path.join(ROOT, p);
    if (p === 'sw.js' || !fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
    route.fulfill({ body: fs.readFileSync(file), contentType: TYPES[path.extname(p)] || 'application/octet-stream' });
  });
  await page.route('https://api.github.com/**', (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    const auth = req.headers().authorization || '';
    const u = new URL(req.url());
    if (u.pathname === '/user/repos' && auth === 'Bearer github_pat_repo') {
      return route.fulfill({ headers: CORS, json: [{ full_name: 'ada/notes', private: true, default_branch: 'main' }] });
    }
    if (u.pathname === '/gists' && auth === 'Bearer ghp_gist') return route.fulfill({ headers: CORS, json: [] });
    if (auth === 'Bearer ghp_gist') return route.fulfill({ headers: CORS, status: 201, json: { id: 'g1', files: {} } });
    return route.fulfill({ status: 401, headers: CORS, json: {} });
  });
}

const rowState = (page, id) => page.locator(`#settings-accounts [data-account="${id}"] .account-state`).textContent();

test('Settings lists every sign-in in one place, and signs out of each or all', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 844 }, serviceWorkers: 'block' });
    await serve(page);
    await page.addInitScript((doc) => {
      if (sessionStorage.getItem('seeded')) return;
      sessionStorage.setItem('seeded', '1');
      localStorage.setItem('texglass:last', doc);
      localStorage.setItem('texglass:last-name', 'bounds.tex');
    }, DOC);
    await page.goto('http://texglass.test/index.html');
    await page.waitForSelector('#preview h2, #preview .section');

    // … → Sign-ins and keys… opens Settings at the section: nothing signed in yet
    await page.click('#more');
    await page.click('#accounts-open');
    const section = page.locator('#settings-accounts');
    await section.waitFor();
    assert.match(await rowState(page, 'sync'), /Not signed in/);
    assert.match(await rowState(page, 'github'), /Not connected/);
    assert.match(await rowState(page, 'ai'), /No key/);
    assert.equal(await section.locator('.accounts-all').isDisabled(), true);
    assert.equal(await section.locator('[data-act="out"]:visible').count(), 0);
    assert.ok(await section.evaluate((el) => el.contains(document.activeElement)), 'focus moves into the section');

    // switching the assistant off and on above updates its row at once
    const aiSwitch = page.locator('.features-dialog input[data-id="assistant"]');
    await aiSwitch.uncheck();
    assert.match(await rowState(page, 'ai'), /switched off above/);
    assert.equal(await section.locator('[data-account="ai"] [data-act="open"]').isVisible(), false);
    await aiSwitch.check();
    assert.doesNotMatch(await rowState(page, 'ai'), /switched off/);
    assert.equal(await section.locator('[data-account="ai"] [data-act="open"]').isVisible(), true);
    // … and the Everything preset too
    await aiSwitch.uncheck();
    await page.locator('input[name="tg-preset"][value="everything"]').check();
    assert.doesNotMatch(await rowState(page, 'ai'), /switched off/);
    assert.equal(await section.locator('[data-account="ai"] [data-act="open"]').isVisible(), true);

    // Connect… leads to the private-repository form; connect there
    await section.locator('[data-account="github"] [data-act="open"]').click();
    await page.locator('#github-browser-dialog').waitFor();
    await page.locator('#github-repo-token').fill('github_pat_repo');
    await page.click('#github-connect');
    await page.locator('#github-repo-list').getByText('ada/notes').waitFor();
    await page.click('#github-browser-close');

    // notes sync: Sign in… opens the sync dialog
    await page.click('#settings');
    await section.locator('[data-account="sync"] [data-act="open"]').click();
    await page.locator('#notes-sync-dialog').waitFor();
    await page.locator('#notes-sync-token').fill('ghp_gist');
    await page.click('#notes-sync-go');
    await page.waitForFunction(() => localStorage.getItem('texglass:gist-token') === 'ghp_gist');
    await page.keyboard.press('Escape');

    // an AI key for this session (set as the assistant's form does)
    await page.evaluate(() => sessionStorage.setItem('texglass:ai-key:anthropic', 'sk-ant-test'));

    await page.click('#settings');
    assert.match(await rowState(page, 'sync'), /GitHub Gist/);
    assert.match(await rowState(page, 'github'), /Connected for this tab/);
    assert.match(await rowState(page, 'ai'), /Anthropic key, for this session/);
    assert.equal(await section.locator('[data-account="sync"] [data-act="open"]').textContent(), 'Manage…');
    assert.equal(await section.locator('[data-account="github"] [data-act="open"]').textContent(), 'Browse…');

    // sign out of one: only that one goes
    await section.locator('[data-account="ai"] [data-act="out"]').click();
    assert.match(await rowState(page, 'ai'), /No key/);
    assert.equal(await page.evaluate(() => sessionStorage.getItem('texglass:ai-key:anthropic')), null);
    assert.match(await rowState(page, 'github'), /Connected/);

    // Sign out of everything asks first, then forgets the rest; notes stay
    await section.locator('.accounts-all').click();
    await section.locator('.accounts-confirm').waitFor();
    await section.locator('.accounts-cancel').click();
    assert.match(await rowState(page, 'sync'), /GitHub Gist/);
    await section.locator('.accounts-all').click();
    await section.locator('.accounts-go').click();
    assert.match(await section.locator('.accounts-done').textContent(), /Signed out of everything/);
    assert.match(await rowState(page, 'sync'), /Not signed in/);
    assert.match(await rowState(page, 'github'), /Not connected/);
    assert.equal(await page.evaluate(() => localStorage.getItem('texglass:gist-token')), null);
    assert.equal(await page.evaluate(() => localStorage.getItem('texglass:last-name')), 'bounds.tex');
    assert.equal(await section.locator('.accounts-all').isDisabled(), true);
  } finally {
    await browser.close();
  }
});

test('on a phone the section scrolls into view in full-screen Settings', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 760 }, hasTouch: true, isMobile: true, serviceWorkers: 'block' });
    await serve(page);
    await page.addInitScript((doc) => {
      localStorage.setItem('texglass:last', doc);
      localStorage.setItem('texglass:last-name', 'bounds.tex');
      localStorage.setItem('texglass:coach-seen', '1');
    }, DOC);
    await page.goto('http://texglass.test/index.html');
    await page.waitForSelector('#preview h2, #preview .section');
    await page.click('#more');
    await page.locator('#accounts-open').scrollIntoViewIfNeeded();
    await page.click('#accounts-open');
    const section = page.locator('#settings-accounts');
    await section.waitFor();
    await page.waitForTimeout(100);
    const box = await section.boundingBox();
    assert.ok(box.y >= 0 && box.y < 760, 'section in view, at ' + box.y);
    const btn = await section.locator('[data-account="sync"] [data-act="open"]').boundingBox();
    assert.ok(btn.x + btn.width <= 390, 'buttons fit the phone width');
  } finally {
    await browser.close();
  }
});
