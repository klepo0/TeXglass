'use strict';
// AI companies' math preprints (src/ai-preprints.js): the Anthropic list read
// from made-up README files, the Open-dialog prefixes, search, and opening;
// then the Open dialog in a real browser, with GitHub answered by fakes.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const A = require('../src/ai-preprints.js');

let chromium;
try { ({ chromium } = require('playwright')); } catch (e) { /* not installed */ }

const ARAW = 'https://raw.githubusercontent.com/anthropics/formal-math/main';
const ORAW = 'https://raw.githubusercontent.com/openai/math/main';

const ROOT_README = `# formal-math

| Project | Statement | Lean / Mathlib |
|---|---|---|
| [\`zeta/\`](zeta/) | A theorem of other people (Someone, arXiv:2601.00001) | \`v4\` |
| [\`walks/\`](walks/) | Every lazy walk mixes (Claude, [paper](walks/paper.pdf) in the folder) | \`v4\` |
| [\`knots/\`](knots/) | Two papers on knots (Claude, [papers](knots/papers/) in the folder) | \`v4\` |
`;
const WALKS = `# Lazy walks on *n* vertices mix

Every lazy random walk on a connected graph with *n* vertices
mixes in polynomial time.

The result was found by a model.
`;
const KNOTS = `# Two papers on knots

This folder holds two papers on knots.

| Paper | Title | Start at |
|---|---|---|
| 1 | [Unknotting by crossing changes](papers/01-unknotting.pdf) | x |
| 2 | [Bridge numbers of satellites](papers/02-bridges.pdf) | y |
`;
const WALKS_TEX = '\\documentclass{amsart}\n\\begin{document}\n\\section{Mixing}Lazy walks mix.\n\\end{document}\n';

const OPENAI_CONTENTS = `# Mathematics manuscript collection

**001. Ramsey numbers.** Bounds for small Ramsey numbers.

&emsp;[New bounds for R(5,5)](preprints/Ramsey-May-1-2026/paper.pdf) — draft

We improve the bounds for $\`R(5,5)\`$.
`;

function fakeFetch(files) {
  const seen = [];
  const f = async (url) => {
    seen.push(url);
    const body = files[url];
    if (body === undefined) return { ok: false, status: 404 };
    if (body instanceof Error) throw body;
    if (typeof body === 'number') return { ok: false, status: body };
    return { ok: true, status: 200, text: async () => body, json: async () => body, blob: async () => new Blob([body]) };
  };
  f.seen = seen;
  return f;
}

const ANTHROPIC_FILES = {
  [`${ARAW}/README.md`]: ROOT_README,
  [`${ARAW}/walks/README.md`]: WALKS,
  [`${ARAW}/knots/README.md`]: KNOTS,
  [`${ARAW}/walks/paper.tex`]: WALKS_TEX,
};

test('prefixes: oai/openai with a space, anthropic: and ai: only with a colon', () => {
  assert.deepEqual(A.parsePrefix('oai ramsey numbers'), { source: 'openai', query: 'ramsey numbers' });
  assert.deepEqual(A.parsePrefix('OpenAI: zeta'), { source: 'openai', query: 'zeta' });
  assert.deepEqual(A.parsePrefix('oai'), { source: 'openai', query: '' });
  assert.deepEqual(A.parsePrefix('anthropic: knots'), { source: 'anthropic', query: 'knots' });
  assert.deepEqual(A.parsePrefix('ai: walks'), { source: '', query: 'walks' });
  assert.equal(A.parsePrefix('anthropic principle'), null);
  assert.equal(A.parsePrefix('ai safety'), null);
  assert.equal(A.parsePrefix('oaisis'), null);
  assert.equal(A.parsePrefix('2401.00001'), null);
});

test('the Anthropic list keeps only papers by Claude, with titles, abstracts and their .tex', async () => {
  assert.deepEqual(A.parseFormalMathIndex(ROOT_README), [{ folder: 'walks', pdf: 'paper.pdf' }, { folder: 'knots', pdf: 'papers/' }]);
  const cat = await A.loadCatalogue('anthropic', { fetch: fakeFetch(ANTHROPIC_FILES) });
  assert.equal(cat.families.length, 2);
  const [walks, knots] = cat.families;
  assert.equal(walks.title, 'Lazy walks on <i>n</i> vertices mix');
  assert.equal(walks.manuscripts.length, 1);
  assert.match(walks.manuscripts[0].abstract, /^Every lazy random walk .* polynomial time\.$/);
  assert.equal(walks.manuscripts[0].tex, 'walks/paper.tex');
  assert.equal(walks.manuscripts[0].source, 'anthropic');
  assert.equal(knots.description, 'This folder holds two papers on knots.');
  assert.deepEqual(knots.manuscripts.map((m) => [m.title, m.pdf, m.tex]), [
    ['Unknotting by crossing changes', 'papers/01-unknotting.pdf', null],
    ['Bridge numbers of satellites', 'papers/02-bridges.pdf', null],
  ]);
  assert.equal(A.links(knots.manuscripts[1]).pdf, 'https://github.com/anthropics/formal-math/blob/main/knots/papers/02-bridges.pdf');
});

test('a paper with LaTeX opens; a PDF-only paper says so', async () => {
  const fetch = fakeFetch(ANTHROPIC_FILES);
  const cat = await A.loadCatalogue('anthropic', { fetch });
  const file = await A.openManuscript(cat.families[0].manuscripts[0], { fetch });
  assert.equal(file.path, 'walks/paper.tex');
  assert.match(file.source, /Lazy walks mix/);
  assert.equal(A.sourceName(file.manuscript), 'anthropics/formal-math');
  await assert.rejects(A.openManuscript(cat.families[1].manuscripts[0], { fetch }), (e) => e.pdfOnly && /only the PDF/.test(e.message));
  assert.ok(!fetch.seen.some((u) => /api\.github\.com/.test(u)), 'no API requests');
});

test('a failed .tex lookup is not "PDF only": it stays unknown and opening says to try again', async () => {
  for (const failure of [503, new TypeError('Failed to fetch')]) {
    // GitHub fails for walks/paper.tex while it answers for everything else.
    const files = { ...ANTHROPIC_FILES, [`${ARAW}/walks/paper.tex`]: failure };
    const fetch = fakeFetch(files);
    const cat = await A.loadCatalogue('anthropic', { fetch });
    const walks = cat.families[0].manuscripts[0];
    assert.equal(walks.tex, undefined, 'unknown, not null');
    assert.equal(cat.families[1].manuscripts[0].tex, null, 'every place answered 404: PDF only');
    await assert.rejects(A.openManuscript(walks, { fetch }), (e) => !e.pdfOnly && /Could not look for the LaTeX source.*Try again/.test(e.message));
    assert.equal(walks.tex, undefined);
    // Once GitHub answers again, the same paper opens.
    files[`${ARAW}/walks/paper.tex`] = WALKS_TEX;
    const file = await A.openManuscript(walks, { fetch });
    assert.equal(file.path, 'walks/paper.tex');
  }
  // A folder README that cannot be read fails the whole list (so it is retried) rather than dropping papers.
  const fetch = fakeFetch({ ...ANTHROPIC_FILES, [`${ARAW}/knots/README.md`]: 503 });
  await assert.rejects(A.loadCatalogue('anthropic', { fetch }), /Could not read the list of anthropics\/formal-math/);
});

test('search spans the collections, title hits first', async () => {
  const fetch = fakeFetch({ ...ANTHROPIC_FILES, [`${ORAW}/CONTENTS.md`]: OPENAI_CONTENTS });
  const cats = { openai: await A.loadCatalogue('openai', { fetch }), anthropic: await A.loadCatalogue('anthropic', { fetch }) };
  assert.equal(cats.openai.families[0].manuscripts[0].source, 'openai');
  assert.deepEqual(A.search(cats, 'ramsey').map((h) => h.manuscript.title), ['New bounds for R(5,5)']);
  assert.deepEqual(A.search(cats, 'knots').map((h) => h.manuscript.title), ['Unknotting by crossing changes', 'Bridge numbers of satellites']);
  assert.deepEqual(A.search(cats, 'bridge').map((h) => h.manuscript.title), ['Bridge numbers of satellites']);
  assert.equal(A.search(cats, '').length, 4);
  assert.equal(A.search({ anthropic: cats.anthropic }, 'ramsey').length, 0);
});

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json' };

test('Open dialog: "oai" and "ai:" search the preprints, and a result opens', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
    await page.route('http://texglass.test/**', (route) => {
      const p = new URL(route.request().url()).pathname.replace(/^\//, '') || 'index.html';
      const file = path.join(ROOT, p);
      if (p === 'sw.js' || !fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
      route.fulfill({ body: fs.readFileSync(file), contentType: TYPES[path.extname(p)] || 'application/octet-stream' });
    });
    const files = { ...ANTHROPIC_FILES, [`${ORAW}/CONTENTS.md`]: OPENAI_CONTENTS };
    const api = [];
    await page.route('https://api.github.com/**', (route) => { api.push(route.request().url()); route.fulfill({ status: 403, body: '' }); });
    await page.route('https://raw.githubusercontent.com/**', (route) => {
      const body = files[route.request().url()];
      if (typeof body === 'number') return route.fulfill({ status: body, headers: { 'access-control-allow-origin': '*' }, body: '' });
      route.fulfill(body === undefined
        ? { status: 404, headers: { 'access-control-allow-origin': '*' }, body: '' }
        : { headers: { 'access-control-allow-origin': '*' }, contentType: 'text/plain', body });
    });
    await page.goto('http://texglass.test/index.html');
    await page.click('#open');
    assert.equal(await page.isVisible('#arxiv-ai-openai'), true, 'the Open dialog offers the AI preprints');

    await page.fill('#arxiv-input', 'oai ramsey');
    assert.equal(await page.textContent('#arxiv-go'), 'Search');
    await page.press('#arxiv-input', 'Enter');
    await page.waitForSelector('#arxiv-results .preprint-open');
    assert.equal(await page.locator('#arxiv-results .preprint-open').count(), 1);
    assert.match(await page.textContent('#arxiv-results .preprint-title'), /New bounds/);
    assert.match(await page.textContent('#arxiv-message'), /1 OpenAI preprint matches/);
    // The abstract stays folded until its Abstract button is pressed.
    assert.equal(await page.isVisible('#arxiv-results .preprint-abstract'), false);
    await page.hover('#arxiv-results .preprint-open');
    assert.equal(await page.isVisible('#arxiv-results .preprint-abstract'), false, 'hovering does not unfold it');
    await page.click('#arxiv-results .preprint-abstract-toggle');
    assert.equal(await page.isVisible('#arxiv-results .preprint-abstract'), true);
    assert.equal(await page.getAttribute('#arxiv-results .preprint-abstract-toggle', 'aria-expanded'), 'true');
    assert.equal(await page.evaluate(() => document.getElementById('arxiv-dialog').open), true, 'the toggle does not open the paper');

    // One collection failing: the other's results stay, and the message says which was not searched.
    const readme = files[`${ARAW}/README.md`];
    files[`${ARAW}/README.md`] = 503;
    await page.fill('#arxiv-input', 'ai: lazy walks');
    await page.press('#arxiv-input', 'Enter');
    await page.waitForFunction(() => /could not be loaded/.test(document.getElementById('arxiv-message').textContent));
    const msg = await page.textContent('#arxiv-message');
    assert.match(msg, /^No OpenAI preprints match that search\. Anthropic's list could not be loaded \(.*503.*\), so it was not searched\. Search again to retry\.$/);
    await page.fill('#arxiv-input', 'ai: ramsey');
    await page.press('#arxiv-input', 'Enter');
    await page.waitForFunction(() => /^1 OpenAI preprint matches.*Anthropic's list could not be loaded/.test(document.getElementById('arxiv-message').textContent));
    assert.equal(await page.locator('#arxiv-results .preprint-open').count(), 1, 'partial results are kept');
    files[`${ARAW}/README.md`] = readme;
    await page.fill('#arxiv-input', 'ai: lazy walks');
    await page.press('#arxiv-input', 'Enter');
    await page.waitForFunction(() => /^1 OpenAI and Anthropic preprint matches\. Click/.test(document.getElementById('arxiv-message').textContent));

    await page.fill('#arxiv-input', 'ai: knots');
    await page.press('#arxiv-input', 'Enter');
    await page.waitForFunction(() => /2 OpenAI and Anthropic preprints/.test(document.getElementById('arxiv-message').textContent));
    assert.match(await page.textContent('#arxiv-results .arxiv-result-meta'), /Anthropic · Two papers on knots · PDF only/);
    // A PDF-only paper explains itself in the dialog.
    await page.click('#arxiv-results .preprint-open');
    await page.waitForFunction(() => /only the PDF/.test(document.getElementById('arxiv-message').textContent));
    assert.equal(await page.evaluate(() => document.getElementById('arxiv-dialog').open), true);

    await page.fill('#arxiv-input', 'anthropic: lazy walks');
    await page.press('#arxiv-input', 'Enter');
    await page.waitForFunction(() => /1 Anthropic preprint matches/.test(document.getElementById('arxiv-message').textContent));
    await page.screenshot({ path: process.env.AI_PREPRINTS_SHOT || path.join(require('os').tmpdir(), 'ai-preprints-open.png') });
    await page.click('#arxiv-results .preprint-open');
    await page.waitForFunction(() => /Lazy walks mix/.test(document.body.innerText));
    assert.equal(await page.evaluate(() => document.getElementById('arxiv-dialog').open), false);

    // The browse dialog switches collections.
    await page.click('#more');
    await page.click('#preprints');
    await page.selectOption('#preprints-source', 'anthropic');
    await page.waitForFunction(() => /3 papers/.test(document.getElementById('preprints-message').textContent));
    // Only the clicked abstract unfolds; opening another folds the first.
    const toggles = page.locator('#preprints-list .preprint-abstract-toggle');
    assert.equal(await toggles.count(), 1, 'only the paper with an abstract has a toggle');
    assert.equal(await page.locator('#preprints-list .preprint-abstract:visible').count(), 0);
    await toggles.first().click();
    assert.equal(await page.locator('#preprints-list .preprint-abstract:visible').count(), 1);
    await toggles.first().click();
    assert.equal(await page.locator('#preprints-list .preprint-abstract:visible').count(), 0);
    assert.equal(await page.textContent('#preprints-repo'), 'anthropics/formal-math on GitHub');
    assert.equal(await page.isVisible('#preprints-discipline'), false);
    await page.selectOption('#preprints-source', 'openai');
    await page.waitForFunction(() => /1 manuscript in 1 result family/.test(document.getElementById('preprints-message').textContent));
    assert.deepEqual(api, [], 'the catalogues need no GitHub API requests');
  } finally {
    await browser.close();
  }
});

const ROOT = path.join(__dirname, '..');
