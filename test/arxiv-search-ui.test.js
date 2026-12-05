'use strict';
// Searching arXiv from the arXiv dialog in a real browser, with OpenAlex and
// arxiv.org answered by fakes. Skipped where Playwright and a browser are not installed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

let chromium, webkit;
try { ({ chromium, webkit } = require('playwright')); } catch (e) { /* not installed */ }

const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json' };

test('typing words in the arXiv dialog searches, and a result opens the paper', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
    const searches = [];
    await page.route('http://texglass.test/**', (route) => {
      let p = new URL(route.request().url()).pathname.replace(/^\//, '') || 'index.html';
      const file = path.join(ROOT, p);
      if (p === 'sw.js' || !fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
      route.fulfill({ body: fs.readFileSync(file), contentType: TYPES[path.extname(p)] || 'application/octet-stream' });
    });
    // Only DataCite answers, as when OpenAlex pauses keyless search and Semantic Scholar rate-limits.
    await page.route(/api\.(openalex|semanticscholar)\.org/, (route) => route.fulfill({ status: 503, body: '' }));
    await page.route('https://api.datacite.org/**', (route) => {
      searches.push(route.request().url());
      route.fulfill({
        contentType: 'application/vnd.api+json',
        headers: { 'access-control-allow-origin': '*' },
        body: JSON.stringify({
          meta: { total: 1 },
          data: [{
            id: '10.48550/arxiv.2401.00001',
            attributes: {
              doi: '10.48550/arxiv.2401.00001',
              identifiers: [{ identifier: '2401.00001', identifierType: 'arXiv' }],
              titles: [{ title: 'Signatures of $p$-variation paths' }],
              creators: [{ name: 'Lovelace, Ada', givenName: 'Ada', familyName: 'Lovelace' }],
              publicationYear: 2024,
              descriptions: [{ description: 'We study $L^2$', descriptionType: 'Abstract' }],
            },
          }],
        }),
      });
    });
    const tex = '\\documentclass{article}\\begin{document}\\section{Found it}Hello.\\end{document}';
    await page.route('https://arxiv.org/src/**', (route) => route.fulfill({
      headers: { 'access-control-allow-origin': '*' }, contentType: 'application/gzip', body: zlib.gzipSync(Buffer.from(tex)),
    }));
    await page.goto('http://texglass.test/index.html');
    await page.click('#open');
    await page.fill('#arxiv-input', 'p-variation signatures');
    assert.equal(await page.textContent('#arxiv-go'), 'Search');
    await page.press('#arxiv-input', 'Enter');
    await page.waitForSelector('#arxiv-results .preprint-open');
    assert.equal(searches.length, 1);
    assert.match(searches[0], /query=p-variation%20signatures/);
    assert.equal(await page.isVisible('#arxiv-results'), true);
    assert.equal(await page.locator('#arxiv-results .preprint-title .katex').count(), 1, 'maths in the title is rendered');
    assert.match(await page.textContent('#arxiv-results .arxiv-result-meta'), /Ada Lovelace · 2024 · arXiv:2401\.00001/);
    assert.match(await page.textContent('#arxiv-message'), /1 paper on arXiv/);
    await page.screenshot({ path: process.env.ARXIV_SHOT || path.join(require('os').tmpdir(), 'arxiv-search.png') });
    // An id still imports directly.
    await page.fill('#arxiv-input', '2401.00001');
    assert.equal(await page.textContent('#arxiv-go'), 'Import');
    // Clicking a result opens it.
    await page.click('#arxiv-results .preprint-open');
    await page.waitForFunction(() => /Found it/.test(document.body.innerText));
    assert.equal(await page.evaluate(() => document.getElementById('arxiv-dialog').open), false);
  } finally {
    await browser.close();
  }
});

for (const [name, engine] of [['Chromium', chromium], ['WebKit', webkit]]) {
  test(name + ': phone search and filters work with five recent papers and a short visual viewport',
    { skip: !engine && 'Playwright is not installed' }, async (t) => {
    let browser;
    try { browser = await engine.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
    try {
      const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
      const errors = [], requests = [], criteria = [];
      page.on('pageerror', (e) => errors.push(e.message));
      // A phone keyboard reduces the visual viewport, not necessarily the
      // layout viewport. Keep width and layout height while emulating that.
      await page.addInitScript(() => {
        const viewport = Object.assign(new EventTarget(), { height: 844, offsetTop: 0 });
        Object.defineProperty(window, 'visualViewport', { value: viewport });
        window.shrinkForKeyboard = () => {
          Object.assign(viewport, { height: 358, offsetTop: 42 });
          viewport.dispatchEvent(new Event('resize'));
        };
      });
      await page.route('http://texglass.test/**', (route) => {
        const file = path.join(ROOT, new URL(route.request().url()).pathname.slice(1) || 'index.html');
        if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return route.fulfill({ status: 404, body: '' });
        return route.fulfill({ body: fs.readFileSync(file), contentType: TYPES[path.extname(file)] || 'application/octet-stream' });
      });
      await page.route(/api\.(openalex|semanticscholar)\.org/, (route) => route.fulfill({ status: 503, body: '' }));
      let letLateReplyGo;
      const lateReply = new Promise((resolve) => { letLateReplyGo = resolve; });
      await page.route('https://api.datacite.org/**', async (route) => {
        const url = new URL(route.request().url());
        const batch = Number(url.searchParams.get('page[number]')) || 1;
        requests.push(batch);
        criteria.push([url.searchParams.get('query'), url.searchParams.get('sort'), batch]);
        if (url.searchParams.get('query') === 'late reply') await lateReply;
        const records = Array.from({ length: batch === 1 ? 25 : 5 }, (_, i) => {
          const n = (batch - 1) * 25 + i + 1;
          const id = '2401.' + String(n).padStart(5, '0');
          return {
            id: '10.48550/arxiv.' + id,
            attributes: {
              doi: '10.48550/arxiv.' + id,
              identifiers: [{ identifier: id, identifierType: 'arXiv' }],
              titles: [{ title: 'Matching paper ' + n }],
              creators: [{ name: 'Lovelace, Ada' }],
              publicationYear: 2024,
              descriptions: [{ description: 'A readable abstract about $L^2$ estimates. '.repeat(4), descriptionType: 'Abstract' }],
            },
          };
        });
        await route.fulfill({ json: { meta: { total: 30 }, data: records }, headers: { 'access-control-allow-origin': '*' } });
      });
      await page.route('https://arxiv.org/src/**', (route) => route.fulfill({
        headers: { 'access-control-allow-origin': '*' }, contentType: 'application/gzip',
        body: zlib.gzipSync(Buffer.from('\\documentclass{article}\\begin{document}\\section{Opened from the phone results}Hello.\\end{document}')),
      }));
      await page.goto('http://texglass.test/index.html');
      await page.locator('#preview h2').first().waitFor();
      await page.evaluate(async () => {
        const db = await TeXglassLibrary.open();
        for (let i = 1; i <= 5; i++) {
          await db.put({ key: 'tex:recent' + i + '.tex', title: 'Recent paper ' + i, name: 'recent' + i + '.tex',
            source: '\\section{Saved}', images: {}, saved: new Date(Date.UTC(2026, 10, i)).toISOString() });
        }
      });
      await page.locator('#open').tap();
      const input = page.locator('#arxiv-input');
      const recents = page.locator('#library-recent');
      const results = page.locator('#arxiv-results');
      const body = page.locator('#arxiv-content');
      const search = page.getByRole('button', { name: 'Search', exact: true });
      const recentItems = recents.locator('.library-recent-open');
      await recentItems.last().waitFor();
      assert.equal(await recentItems.count(), 5);
      await page.evaluate(() => window.shrinkForKeyboard());
      await input.fill('path signatures');
      await search.tap();
      await results.locator('.preprint-open').first().waitFor();
      assert.equal(await recents.isVisible(), false, 'the phone prioritizes results instead of overlapping them with recents');
      const bounds = await page.locator('#arxiv-dialog').boundingBox();
      assert.ok(bounds.y >= 42 && bounds.y + bounds.height <= 400, JSON.stringify(bounds));
      const sizes = await body.evaluate((el) => [el.clientHeight, el.scrollHeight, ...['arxiv-dialog','arxiv-form','arxiv-input','arxiv-message','arxiv-results','arxiv-go'].map((id) => [id,document.getElementById(id).getBoundingClientRect().height,document.getElementById(id).getBoundingClientRect().top])]);
      assert.ok(sizes[0] >= 80 && sizes[1] > sizes[0], JSON.stringify(sizes));
      assert.ok(await search.isVisible());
      const myLibrary = page.getByRole('button', { name: 'My library', exact: true });
      assert.ok(await myLibrary.isVisible());
      await results.getByRole('button', { name: 'Show more' }).tap();
      await results.getByText('Matching paper 30', { exact: true }).waitFor({ state: 'attached' });
      assert.deepEqual(requests, [1, 2]);
      assert.ok(await body.evaluate((el) => el.scrollTop > 0), 'paginating does not reset the scroll position');
      await input.fill('');
      await recentItems.first().waitFor();
      assert.equal(await results.isVisible(), false);
      // Clearing while a search is pending must not let the old response cover recents.
      await input.fill('late reply');
      const lateRequest = page.waitForRequest((r) => r.url().includes('query=late%20reply'));
      await search.tap();
      await lateRequest;
      await input.fill('');
      const lateResponse = page.waitForResponse((r) => r.url().includes('query=late%20reply'));
      letLateReplyGo();
      await (await lateResponse).finished();
      assert.ok(await recents.isVisible());
      assert.equal(await results.isVisible(), false);
      await myLibrary.tap();
      await page.getByRole('dialog', { name: 'My library', exact: true }).waitFor();
      await page.locator('#library-close').tap();
      await page.locator('#open').tap();
      const summary = page.locator('#arxiv-filters summary');
      const author = page.getByLabel('Author name');
      const apply = page.getByRole('button', { name: 'Apply filters', exact: true });
      await input.fill('Riemann hypothesis');
      await summary.tap();
      await author.fill('Ada Lovelace');
      await page.getByLabel('From year').fill('2025');
      await page.getByLabel('To year').fill('2023');
      await apply.tap();
      assert.match(await page.locator('#arxiv-message').textContent(), /From year must not be after/);
      assert.equal(await page.locator('#arxiv-year-from').evaluate((e) => e === document.activeElement), true);
      await page.getByLabel('From year').fill('2020');
      await page.getByLabel('To year').fill('2025');
      await page.getByLabel('Sort by').selectOption('title');
      await apply.tap();
      const filtered = '(Riemann hypothesis) AND creators.name:("Ada Lovelace" OR "Lovelace, Ada") AND publicationYear:[2020 TO 2025]';
      await results.locator('.preprint-open').first().waitFor();
      assert.deepEqual(criteria.at(-1), [filtered, 'title', 1]);
      assert.match(await summary.textContent(), /Ada Lovelace.*2020.*2025.*Title A–Z/);
      assert.equal(await author.isVisible(), false);
      await results.getByRole('button', { name: 'Show more' }).tap();
      await results.getByText('Matching paper 30', { exact: true }).waitFor({ state: 'attached' });
      assert.deepEqual(criteria.at(-1), [filtered, 'title', 2]);

      await input.fill('');
      await summary.tap();
      await apply.tap();
      await results.locator('.preprint-open').first().waitFor();
      assert.deepEqual(criteria.at(-1), ['creators.name:("Ada Lovelace" OR "Lovelace, Ada") AND publicationYear:[2020 TO 2025]', 'title', 1]);

      await input.fill('gh latex');
      assert.equal(await summary.isVisible(), false, 'arXiv-only controls do not appear for GitHub');
      await input.fill('path signatures');
      await summary.tap();
      await page.getByRole('button', { name: 'Clear filters', exact: true }).tap();
      await results.locator('.preprint-open').first().waitFor();
      assert.deepEqual(criteria.at(-1), ['path signatures', 'relevance', 1]);
      // Main-box shortcuts use the same filters and stay applied on page 2.
      await input.fill('Riemann hypothesis a= Ada Lovelace y=2025-2026');
      await search.tap();
      await results.locator('.preprint-open').first().waitFor();
      const aliased = '(Riemann hypothesis) AND creators.name:("Ada Lovelace" OR "Lovelace, Ada") AND publicationYear:[2025 TO 2026]';
      assert.deepEqual(criteria.at(-1), [aliased, 'relevance', 1]);
      assert.equal(await input.inputValue(), 'Riemann hypothesis');
      assert.match(await summary.textContent(), /Ada Lovelace.*2025.*2026/);
      await results.getByRole('button', { name: 'Show more' }).tap();
      await results.getByText('Matching paper 30', { exact: true }).waitFor({ state: 'attached' });
      assert.deepEqual(criteria.at(-1), [aliased, 'relevance', 2]);
      await input.fill('');
      assert.match(await summary.textContent(), /Ada Lovelace.*2025.*2026/, 'retained filters stay visible when the topic is erased');
      await input.fill('geometry');
      assert.match(await summary.textContent(), /Ada Lovelace.*2025.*2026/, 'the reader can see filters before the next search');
      await input.fill('Riemann hypothesis');
      await summary.tap();
      assert.equal(await author.inputValue(), 'Ada Lovelace');
      await page.getByRole('button', { name: 'Clear filters', exact: true }).tap();
      await results.locator('.preprint-open').first().waitFor();
      assert.deepEqual(criteria.at(-1), ['Riemann hypothesis', 'relevance', 1]);

      const beforeInvalid = requests.length;
      await input.fill('y=2026-2025');
      await search.tap();
      assert.match(await page.locator('#arxiv-message').textContent(), /earlier year first/);
      assert.equal(requests.length, beforeInvalid, 'invalid shortcut never sends a request');
      await input.fill('y=2025-2026');
      await search.tap();
      await results.locator('.preprint-open').first().waitFor();
      assert.deepEqual(criteria.at(-1), ['publicationYear:[2025 TO 2026]', 'relevance', 1]);
      await input.fill('a=Tao');
      await search.tap();
      await results.locator('.preprint-open').first().waitFor();
      assert.deepEqual(criteria.at(-1), ['creators.name:("Tao")', 'relevance', 1]);
      assert.match(await summary.textContent(), /Tao/);
      assert.doesNotMatch(await summary.textContent(), /2025|2026/);
      await input.fill('y=2025');
      await search.tap();
      await results.locator('.preprint-open').first().waitFor();
      assert.deepEqual(criteria.at(-1), ['publicationYear:[2025 TO 2025]', 'relevance', 1]);
      assert.doesNotMatch(await summary.textContent(), /Tao/);
      await results.locator('.preprint-open').last().tap();
      await page.locator('#preview').getByRole('heading', { name: /Opened from the phone results/ }).waitFor();
      assert.deepEqual(errors, []);
    } finally { await browser.close(); }
  });
}
