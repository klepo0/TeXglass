/*
 * Offline cache for the web viewer. After one visit the viewer opens and
 * renders without a connection: its own files and KaTeX (served from
 * vendor/katex) are kept in the browser's cache.
 *
 * The viewer's files are fetched from the network first, so a new version of
 * the site shows up on the next visit; the cache is only the fallback. A
 * network that never answers (a phone in airplane mode with Wi-Fi left on, a
 * plane or hotel Wi-Fi behind a sign-in page, a dead mobile signal) must not
 * hold the page: with no answer within NETWORK_WAIT, or when the device says
 * it is offline, the cached copy is used. KaTeX
 * never changes for a given version, so it comes from the cache first (and so
 * does pdf.js, which is cached the first time a paper with PDF figures needs it).
 * Requests to other sites (arXiv, GitHub) are left alone.
 */
'use strict';

const CACHE = 'texglass-v1';

// How long a file the cache has waits for the network before the cached copy is used.
const NETWORK_WAIT = 3000;

const KATEX_FONTS = [
  'AMS-Regular', 'Caligraphic-Bold', 'Caligraphic-Regular', 'Fraktur-Bold', 'Fraktur-Regular',
  'Main-Bold', 'Main-BoldItalic', 'Main-Italic', 'Main-Regular', 'Math-BoldItalic', 'Math-Italic',
  'SansSerif-Bold', 'SansSerif-Italic', 'SansSerif-Regular', 'Script-Regular', 'Size1-Regular',
  'Size2-Regular', 'Size3-Regular', 'Size4-Regular', 'Typewriter-Regular',
].map((f) => `vendor/katex/fonts/KaTeX_${f}.woff2`);

const PRECACHE = [
  './',
  'index.html',
  // installed on a phone, tablet or computer, it opens as an app (the web app manifest and its icons)
  'manifest.webmanifest',
  ...['icon.svg', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'apple-touch-icon.png'].map((f) => `icons/${f}`),
  'app.js',
  'styles.css',
  // the tour (?tour, Take the tour): a short paper that shows the features
  'examples/tour.tex',
  // the prompt behind "Copy AI prompt for authors"
  'latex/AI-PROMPT.md',
  // the handwritten-notes look, shared with the VS Code extension (Kalam is the web viewer's hand)
  'vscode/media/notes.css',
  ...['kalam-latin-400-normal', 'kalam-latin-ext-400-normal', 'kalam-latin-700-normal', 'kalam-latin-ext-700-normal']
    .map((f) => `vscode/media/fonts/${f}.woff2`),
  // TeXmark (.tmd files), Markdown that's secretly LaTeX
  'vendor/texmark/texmark.js',
  'vendor/katex/katex.min.js',
  'vendor/katex/katex.min.css',
  ...KATEX_FONTS,
  ...['agent-tools', 'arxiv', 'askai', 'assistant', 'bib', 'blockheights', 'cite', 'cited', 'coach', 'copytex', 'diagrams', 'diff', 'editor', 'epub', 'eps', 'export', 'features', 'find', 'github', 'hypotheses', 'insight', 'library', 'collections', 'contrast', 'local', 'openai-math', 'ai-preprints',
    'margin', 'mcp-link', 'mentions', 'pick', 'pins', 'outline', 'slidebuilder', 'scratchpad', 'handfont', 'screenprefs', 'notes-sync', 'params', 'pdf', 'popover', 'progress', 'reader', 'steps', 'render-worker', 'scroll', 'share', 'stats', 'texfallback', 'texglass', 'textwidth', 'tikz', 'touch', 'widemath', 'zoom'].map((f) => `src/${f}.js`),
];

if (typeof module === 'object' && module.exports) module.exports = { CACHE, PRECACHE, NETWORK_WAIT, networkFirst, keep, pageKey, dropOldPages };

if (typeof self !== 'undefined' && self.registration) {
  self.addEventListener('install', (event) => {
    event.waitUntil(caches.open(CACHE).then((c) => c.addAll(PRECACHE)).then(() => self.skipWaiting()));
  });

  self.addEventListener('activate', (event) => {
    event.waitUntil(
      caches.keys()
        .then((keys) => Promise.all(keys.filter((k) => k.startsWith('texglass-') && k !== CACHE).map((k) => caches.delete(k))))
        .then(dropOldPages)
        .then(() => self.clients.claim())
    );
  });

  self.addEventListener('fetch', (event) => {
    const req = event.request;
    if (req.method !== 'GET') return;
    const url = new URL(req.url);
    if (url.origin !== self.location.origin) return;

    // pdf.js (vendor/pdfjs) is large and only needed for papers with PDF figures,
    // so it is not fetched up front; once a paper has used it, it is kept like KaTeX.
    if (url.pathname.includes('/vendor/katex/') || url.pathname.includes('/vendor/pdfjs/')) {
      event.respondWith(caches.match(req).then((hit) => hit || fetch(req).then((res) => keep(req, res))));
      return;
    }

    event.respondWith(networkFirst(req));
  });
}

/**
 * The network's answer, or the cached copy when the network fails, answers
 * "try again later" (503…), does not deliver the whole file within
 * NETWORK_WAIT (no answer, or headers and then a stalled body), or the device
 * is offline. A request that gave up
 * is cancelled, so it does not hold one of the few connections the browser
 * keeps per site, and for the next NETWORK_QUIET the cache answers straight
 * away, so a page and its worker do not wait NETWORK_WAIT once per file.
 * With nothing cached, it waits for the network as long as that takes.
 */
const NETWORK_QUIET = 30000;
let quietUntil = 0;
// answers that mean "try again later": with a cached copy, that copy is used
const RETRY_STATUS = (status) => status === 408 || status === 425 || status === 429 || status >= 500;

function networkFirst(req, wait = NETWORK_WAIT) {
  const navigate = req.mode === 'navigate';
  const cached = () => caches.match(navigate ? pageKey(req.url) : req)
    .then((hit) => hit || (navigate ? caches.match('index.html') : undefined))
    .catch(() => undefined);
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
  if (offline || Date.now() < quietUntil) {
    return cached().then((hit) => hit || fetch(req).then((res) => keep(req, res)).catch(() => Response.error()));
  }
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  const hitAtStart = cached();
  const net = fetch(req, ctrl ? { signal: ctrl.signal } : undefined).then(async (res) => {
    const hit = await hitAtStart;
    if (!hit) return keep(req, res); // nothing to fall back on: pass it on as it comes in
    // a server that is down for a moment (503…): the cached copy is better
    if (RETRY_STATUS(res.status)) throw new Error(`HTTP ${res.status}`);
    if (!res.ok || res.status === 204 || res.status === 205) return res;
    // The headers came, but the body may still stall: only a whole body beats the cache.
    keep(req, res);
    const body = await res.blob();
    return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
  });
  return new Promise((resolve) => {
    let done = false;
    const answer = (res) => { if (!done && res) { done = true; resolve(res); } };
    const giveUp = () => hitAtStart.then((hit) => {
      if (!hit || done) return;
      quietUntil = Date.now() + NETWORK_QUIET;
      if (ctrl) ctrl.abort();
      answer(hit);
    });
    const timer = setTimeout(giveUp, wait);
    net.then(
      (res) => { clearTimeout(timer); quietUntil = 0; answer(res); },
      () => { clearTimeout(timer); if (!done) hitAtStart.then((hit) => answer(hit || Response.error())); }
    );
  });
}

function keep(req, res) {
  if (res && res.ok && res.type === 'basic') {
    const copy = res.clone();
    const key = req.mode === 'navigate' ? pageKey(req.url) : req;
    caches.open(CACHE).then((c) => c.put(key, copy)).catch(() => {}); // a cut-off body is not kept
  }
  return res;
}

/**
 * The page is the same file whatever follows the "?" (?arxiv=…, ?tour, ?gh=…:
 * app.js reads those from the address), so it is kept once, under its address
 * without them. Kept once per query, an old copy stayed under ?tour or
 * ?arxiv=… and, matched ignoring the query, could be served offline in place
 * of the current page: an old index.html with the new app.js, which stopped on
 * a button the old page did not have and left a blank page under the toolbar.
 */
function pageKey(url) {
  const u = new URL(url);
  u.search = '';
  u.hash = '';
  return u.href;
}

/** Copies of the page kept by earlier versions under addresses with a query: removed. */
function dropOldPages() {
  return caches.open(CACHE)
    .then((c) => c.keys().then((reqs) => Promise.all(reqs
      .filter((r) => new URL(r.url).search && /(^|\/)(index\.html)?$/.test(new URL(r.url).pathname))
      .map((r) => c.delete(r)))))
    .catch(() => {});
}
