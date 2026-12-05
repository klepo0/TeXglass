'use strict';
// A network that never answers (a phone in airplane mode with Wi-Fi on, a
// plane's Wi-Fi behind a sign-in page) must not hold the web viewer: the
// service worker (sw.js) answers from its cache after NETWORK_WAIT. Before,
// it waited for the network forever and the page stayed on "Rendering…".
// The browser part is skipped where Playwright is not installed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const path = require('path');

let playwright = null;
try { playwright = require('playwright'); } catch (e) { /* not installed */ }

const ROOT = path.join(__dirname, '..');
const TYPES = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json',
  '.webmanifest': 'application/manifest+json', '.tex': 'text/plain', '.md': 'text/plain', '.svg': 'image/svg+xml', '.png': 'image/png',
};

/** sw.js's networkFirst with stand-ins for fetch, caches and navigator. */
function withWorkerGlobals({ fetch, hit, onLine = true }, run) {
  const saved = { fetch: global.fetch, caches: global.caches, nav: Object.getOwnPropertyDescriptor(global, 'navigator') };
  global.fetch = fetch;
  global.caches = { match: async () => hit, open: async () => ({ put: async () => {} }) };
  Object.defineProperty(global, 'navigator', { value: { onLine }, configurable: true });
  delete require.cache[require.resolve('../sw.js')];
  const sw = require('../sw.js');
  return Promise.resolve(run(sw)).finally(() => {
    global.fetch = saved.fetch;
    global.caches = saved.caches;
    if (saved.nav) Object.defineProperty(global, 'navigator', saved.nav);
    else delete global.navigator;
    delete require.cache[require.resolve('../sw.js')];
  });
}

test('a silent network: the cached copy after the wait, the request cancelled, the next ones from the cache', async () => {
  const signals = [];
  let calls = 0;
  const silent = (req, init) => {
    calls++;
    signals.push(init && init.signal);
    return new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))));
  };
  const hit = new Response('cached');
  await withWorkerGlobals({ fetch: silent, hit }, async ({ networkFirst }) => {
    const t = Date.now();
    const res = await networkFirst({ mode: 'no-cors', url: 'http://x/app.js' }, 50);
    assert.equal(res, hit);
    assert.ok(Date.now() - t < 1000);
    assert.ok(signals[0].aborted, 'the hanging request is cancelled');
    assert.equal(await networkFirst({ mode: 'no-cors', url: 'http://x/styles.css' }, 5000), hit, 'no second wait');
    assert.equal(calls, 1);
  });
});

test('a working network wins; a failing one or an offline device gets the cache straight away', async () => {
  const fresh = new Response('fresh');
  const hit = new Response('cached');
  await withWorkerGlobals({ fetch: async () => fresh, hit }, async ({ networkFirst }) => {
    assert.equal(await networkFirst({ mode: 'no-cors', url: 'http://x/app.js' }, 50), fresh);
  });
  await withWorkerGlobals({ fetch: async () => { throw new TypeError('Load failed'); }, hit }, async ({ networkFirst }) => {
    assert.equal(await networkFirst({ mode: 'no-cors', url: 'http://x/app.js' }, 5000), hit);
  });
  let calls = 0;
  await withWorkerGlobals({ fetch: () => { calls++; return new Promise(() => {}); }, hit, onLine: false }, async ({ networkFirst }) => {
    assert.equal(await networkFirst({ mode: 'navigate', url: 'http://x/' }, 5000), hit);
    assert.equal(calls, 0);
  });
});

test('nothing cached: it waits for the network rather than failing', async () => {
  const fresh = new Response('fresh');
  await withWorkerGlobals({ fetch: () => new Promise((r) => setTimeout(() => r(fresh), 120)), hit: undefined }, async ({ networkFirst }) => {
    assert.equal(await networkFirst({ mode: 'no-cors', url: 'http://x/new.js' }, 20), fresh);
  });
});

test('the viewer opens the last paper when the network stops answering', { skip: !playwright && 'Playwright is not installed', timeout: 120000 }, async () => {
  let silent = false;
  const server = http.createServer((req, res) => {
    if (silent) return; // never answers
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/+/, '') || 'index.html';
    const file = path.join(ROOT, p);
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://localhost:${server.address().port}/`;
  const browser = await playwright.chromium.launch();
  try {
    const ctx = await browser.newContext({ ...playwright.devices['iPhone 13'] });
    const page = await ctx.newPage();
    await page.goto(base + '?tour');
    await page.waitForSelector('#preview .katex', { timeout: 30000 });
    await page.evaluate(() => navigator.serviceWorker.ready);
    const { PRECACHE } = require('../sw.js');
    await page.waitForFunction(async (n) => (await (await caches.open('texglass-v1')).keys()).length >= n, PRECACHE.length, { timeout: 30000 });
    await page.goto(base);
    await page.waitForSelector('#preview .katex', { timeout: 30000 });
    assert.ok(await page.evaluate(() => !!navigator.serviceWorker.controller));

    silent = true;
    const t = Date.now();
    await page.reload({ waitUntil: 'commit', timeout: 20000 });
    await page.waitForSelector('#preview .katex', { timeout: 20000 });
    assert.ok(Date.now() - t < 15000, `took ${Date.now() - t} ms`);
  } finally {
    silent = false;
    server.closeAllConnections();
    server.close();
    await browser.close();
  }
});
