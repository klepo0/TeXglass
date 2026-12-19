'use strict';
// A network that never answers (a phone in airplane mode with Wi-Fi on, a
// plane's Wi-Fi behind a sign-in page), stops halfway through a file, or a
// server that answers 503 must not hold the web viewer: the service worker
// (sw.js) answers from its cache. Before, it waited for the network forever
// and the page stayed on "Rendering…".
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
    assert.equal(await (await networkFirst({ mode: 'no-cors', url: 'http://x/app.js' }, 50)).text(), 'fresh');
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

test('a server that answers "try again later" (503): the cached copy; with nothing cached, the 503 itself', async () => {
  const hit = new Response('cached');
  await withWorkerGlobals({ fetch: async () => new Response('busy', { status: 503 }), hit }, async ({ networkFirst }) => {
    assert.equal(await networkFirst({ mode: 'no-cors', url: 'http://x/app.js' }, 5000), hit);
  });
  await withWorkerGlobals({ fetch: async () => new Response('busy', { status: 503 }), hit: undefined }, async ({ networkFirst }) => {
    assert.equal((await networkFirst({ mode: 'no-cors', url: 'http://x/app.js' }, 5000)).status, 503);
  });
  await withWorkerGlobals({ fetch: async () => new Response('gone', { status: 404 }), hit }, async ({ networkFirst }) => {
    assert.equal((await networkFirst({ mode: 'no-cors', url: 'http://x/old.js' }, 5000)).status, 404, 'a real answer stands');
  });
});

test('headers and then a stalled body: the cached copy after the wait, the download cancelled', async () => {
  let signal = null;
  const stalled = (req, init) => {
    signal = init.signal;
    const body = new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode('(function () {'));
        init.signal.addEventListener('abort', () => c.error(new Error('aborted')));
      },
    });
    return Promise.resolve(new Response(body, { status: 200 }));
  };
  const hit = new Response('cached');
  await withWorkerGlobals({ fetch: stalled, hit }, async ({ networkFirst }) => {
    const t = Date.now();
    assert.equal(await networkFirst({ mode: 'no-cors', url: 'http://x/app.js' }, 50), hit);
    assert.ok(Date.now() - t < 1000);
    assert.ok(signal.aborted);
  });
  await withWorkerGlobals({ fetch: async () => new Response('fresh'), hit }, async ({ networkFirst }) => {
    assert.equal(await (await networkFirst({ mode: 'no-cors', url: 'http://x/app.js' }, 5000)).text(), 'fresh', 'a whole body still wins');
  });
});

test('nothing cached: it waits for the network rather than failing', async () => {
  const fresh = new Response('fresh');
  await withWorkerGlobals({ fetch: () => new Promise((r) => setTimeout(() => r(fresh), 120)), hit: undefined }, async ({ networkFirst }) => {
    assert.equal(await networkFirst({ mode: 'no-cors', url: 'http://x/new.js' }, 20), fresh);
  });
});

// silent: no answer at all; stall: app.js sends its headers and half its body, then nothing;
// busy: app.js answers 503.
for (const [mode, what] of [['silent', 'the network stops answering'], ['stall', 'app.js stalls halfway'], ['busy', 'the server answers 503 for app.js']]) {
  test(`the viewer opens the last paper when ${what}`, { skip: !playwright && 'Playwright is not installed', timeout: 120000 }, async () => {
    let trouble = false;
    const server = http.createServer((req, res) => {
      const p = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/+/, '') || 'index.html';
      if (trouble && mode === 'silent') return; // never answers
      if (trouble && p === 'app.js' && mode === 'busy') {
        res.writeHead(503);
        res.end('busy');
        return;
      }
      const file = path.join(ROOT, p);
      if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(200, { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream' });
      if (trouble && p === 'app.js' && mode === 'stall') {
        const text = fs.readFileSync(file);
        res.write(text.subarray(0, text.length >> 1)); // and nothing more
        return;
      }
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

      trouble = true;
      const t = Date.now();
      await page.reload({ waitUntil: 'commit', timeout: 20000 });
      await page.waitForSelector('#preview .katex', { timeout: 20000 });
      assert.ok(Date.now() - t < 15000, `took ${Date.now() - t} ms`);
    } finally {
      trouble = false;
      server.closeAllConnections();
      server.close();
      await browser.close();
    }
  });
}

// The page is kept once, under its address without the query (?tour, ?arxiv=…).
// Kept once per query, an old copy stayed under ?tour and was served offline in
// place of the current page, with the current app.js: a blank page under an old
// toolbar (an iPhone that had not opened ?tour since an update).
test('the page is kept under its address without the query, and old copies kept with a query go', async () => {
  const { pageKey } = require('../sw.js');
  assert.equal(pageKey('https://x.io/TeXglass/?arxiv=2106.10340#s2'), 'https://x.io/TeXglass/');
  assert.equal(pageKey('https://x.io/TeXglass/index.html?tour'), 'https://x.io/TeXglass/index.html');

  const store = new Map();
  const cache = {
    put: async (key, res) => { store.set(typeof key === 'string' ? key : key.url, res); },
    keys: async () => [...store.keys()].map((url) => ({ url })),
    delete: async (r) => store.delete(r.url),
  };
  const saved = global.caches;
  global.caches = { open: async () => cache };
  const answer = (text) => ({ ok: true, type: 'basic', text, clone() { return this; } }); // as a same-site fetch gives
  delete require.cache[require.resolve('../sw.js')];
  try {
    const { keep, dropOldPages } = require('../sw.js');
    keep({ mode: 'navigate', url: 'https://x.io/TeXglass/?tour' }, answer('page'));
    keep({ mode: 'no-cors', url: 'https://x.io/TeXglass/app.js?v=2' }, answer('app'));
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual([...store.keys()].sort(), ['https://x.io/TeXglass/', 'https://x.io/TeXglass/app.js?v=2']);

    store.set('https://x.io/TeXglass/?arxiv=2106.10340', answer('old page'));
    store.set('https://x.io/TeXglass/index.html?tour', answer('old page'));
    await dropOldPages();
    assert.deepEqual([...store.keys()].sort(), ['https://x.io/TeXglass/', 'https://x.io/TeXglass/app.js?v=2'], 'only page copies with a query go');
  } finally {
    global.caches = saved;
    delete require.cache[require.resolve('../sw.js')];
  }
});

test('offline after an update, the current page opens, not an old copy kept under ?tour', { skip: !playwright && 'Playwright is not installed', timeout: 120000 }, async () => {
  let old = true; // serve an "old" index.html until the site is updated
  const server = http.createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/+/, '') || 'index.html';
    const file = path.join(ROOT, p);
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'cache-control': 'no-store' });
    let body = fs.readFileSync(file);
    if (p === 'index.html') body = Buffer.from(String(body).replace('<body>', `<body data-version="${old ? 'old' : 'new'}">`));
    res.end(body);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://localhost:${server.address().port}/`;
  const browser = await playwright.chromium.launch();
  try {
    const ctx = await browser.newContext({ ...playwright.devices['iPhone 13'] });
    const page = await ctx.newPage();
    await page.goto(base);
    await page.evaluate(() => navigator.serviceWorker.ready);
    const { PRECACHE } = require('../sw.js');
    await page.waitForFunction(async (n) => (await (await caches.open('texglass-v1')).keys()).length >= n, PRECACHE.length, { timeout: 30000 });
    await page.goto(base + '?tour');
    await page.waitForSelector('#preview .katex', { timeout: 30000 });

    old = false; // the site is updated; the reader opens it online once
    await page.goto(base);
    await page.waitForSelector('#preview .katex', { timeout: 30000 });
    assert.equal(await page.evaluate(() => document.body.dataset.version), 'new');

    await ctx.setOffline(true);
    await page.reload();
    await page.waitForSelector('#preview .katex', { timeout: 20000 });
    assert.equal(await page.evaluate(() => document.body.dataset.version), 'new', 'the current page, not the copy kept under ?tour');
  } finally {
    server.closeAllConnections();
    server.close();
    await browser.close();
  }
});
