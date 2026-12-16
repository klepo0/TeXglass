'use strict';
// Bookmarks and offline copies in the web viewer (app.js + src/library.js):
// "Save offline" keeps an arXiv paper with its figures on the device, it opens
// from "My library…" and when arXiv can't be reached; "Bookmark" (separate)
// puts it on a list, with tags, that follows the reader to another device
// through the notes gist. arXiv and
// api.github.com are played by fakes. Skipped where Playwright is not installed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

let chromium = null;
try { ({ chromium } = require('playwright')); } catch (e) { /* not installed */ }

const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json' };
// a 1×1 PNG
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

function tar(files) {
  const blocks = [];
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content);
    const h = Buffer.alloc(512);
    h.write(name, 0);
    h.write('0000644\0', 100);
    h.write(data.length.toString(8).padStart(11, '0') + '\0', 124);
    h.write('0', 156);
    h.write('ustar\0' + '00', 257);
    blocks.push(h, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return Buffer.concat(blocks);
}

const TEX = '\\documentclass{article}\n\\usepackage{graphicx}\n\\title{Saved \\emph{heat} bounds\\thanks{Thanks.}}\n\\begin{document}\n\\maketitle\n\\section{Kept offline}\nA figure:\n\n\\includegraphics{fig}\n\\end{document}\n';
const TARBALL = zlib.gzipSync(tar({ 'main.tex': TEX, 'fig.png': PNG }));

// Open is directly available on a phone.
async function openOnPhone(page) {
  await page.click('#open');
}

async function serve(context, arxiv) {
  await context.route('http://texglass.test/**', (route) => {
    const p = new URL(route.request().url()).pathname.replace(/^\//, '') || 'index.html';
    const file = path.join(ROOT, p);
    if (p === 'sw.js' || !fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
    route.fulfill({ body: fs.readFileSync(file), contentType: TYPES[path.extname(p)] || 'application/octet-stream' });
  });
  await context.route('https://arxiv.org/src/**', (route) => {
    if (!arxiv.up) return route.abort('internetdisconnected');
    arxiv.hits++;
    route.fulfill({ headers: { 'access-control-allow-origin': '*' }, contentType: 'application/gzip', body: TARBALL });
  });
}

/** One gist account behind https://api.github.com, shared by every context given the same map. */
function fakeGist(context, token, gists) {
  return context.route('https://api.github.com/**', (route) => {
    const req = route.request();
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const json = (status, body) => route.fulfill({ status, headers: cors, contentType: 'application/json', body: JSON.stringify(body) });
    if (req.headers().authorization !== 'Bearer ' + token) return json(401, {});
    const u = new URL(req.url());
    const body = req.postData() ? JSON.parse(req.postData()) : null;
    if (u.pathname === '/gists' && req.method() === 'GET') return json(200, [...gists.values()]);
    if (u.pathname === '/gists' && req.method() === 'POST') {
      const g = { id: 'g' + (gists.size + 1), files: {} };
      for (const [f, v] of Object.entries(body.files)) g.files[f] = { content: v.content };
      gists.set(g.id, g);
      return json(201, g);
    }
    const g = gists.get(u.pathname.split('/')[2]);
    if (!g) return json(404, {});
    if (req.method() === 'PATCH') for (const [f, v] of Object.entries(body.files)) g.files[f] = { content: v.content };
    return json(200, g);
  });
}

const figureShown = (page) => page.waitForFunction(() => {
  const img = document.querySelector('#preview img.graphic');
  return img && img.src.startsWith('blob:') && img.complete && img.naturalWidth === 1;
});

test('saving papers for offline reading, opening them offline, and the list on another device', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const gists = new Map();
    const arxiv = { up: true, hits: 0 };
    const phone = await browser.newContext({ viewport: { width: 390, height: 800 }, hasTouch: true });
    await serve(phone, arxiv);
    await fakeGist(phone, 'tok', gists);
    const page = await phone.newPage();
    await page.addInitScript(() => { if (!localStorage.getItem('texglass:gist-token')) localStorage.setItem('texglass:gist-token', 'tok'); });
    await page.goto('http://texglass.test/index.html?arxiv=2401.00001');
    await page.waitForFunction(() => /Kept offline/.test(document.getElementById('preview').textContent));
    await figureShown(page);

    // On a phone the pin has the toolbar's place; Bookmark and Save offline are at the top of the … menu.
    assert.equal(await page.isVisible('#save-offline'), false);
    assert.equal(await page.isVisible('#bookmark'), false);
    assert.equal(await page.isVisible('.toolbar > #pins'), true);
    const bar = await page.evaluate(() => {
      const b = document.getElementById('pins').getBoundingClientRect();
      return { right: b.right, width: innerWidth, scroll: document.querySelector('.toolbar').scrollWidth - document.querySelector('.toolbar').clientWidth };
    });
    assert.ok(bar.right <= bar.width && bar.scroll <= 0, 'the toolbar fits: ' + JSON.stringify(bar));
    assert.equal(await page.getAttribute('#save-offline', 'aria-pressed'), 'false');
    await page.screenshot({ path: process.env.LIBRARY_BAR_SHOT || path.join(require('os').tmpdir(), 'library-bar.png') });
    await page.click('#more');
    assert.equal(await page.isVisible('#more-compact #save-offline .tb-label'), true, 'with its name in the menu');
    assert.equal(await page.isVisible('#more-compact #bookmark .tb-label'), true, 'Bookmark too');
    await page.click('#save-offline');
    await page.waitForFunction(() => document.getElementById('save-offline').getAttribute('aria-pressed') === 'true');
    assert.match(await page.textContent('#status'), /Saved for offline reading \(\d+ B\)/);
    assert.equal(await page.getAttribute('#save-offline', 'aria-label'), 'Saved offline');
    assert.equal(await page.locator('#library-save').count(), 0);
    // saving offline is not bookmarking
    assert.equal(await page.getAttribute('#bookmark', 'aria-pressed'), 'false');
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('texglass:library') || '{"notes":[]}').notes.length), 0);

    // Bookmark it, with two tags typed in its card.
    await page.click('#more');
    await page.click('#bookmark');
    await page.waitForSelector('#bookmark-pop:not([hidden]) .tag-input');
    assert.equal(await page.getAttribute('#bookmark', 'aria-pressed'), 'true');
    const pop = await page.evaluate(() => { const r = document.getElementById('bookmark-pop').getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, w: innerWidth }; });
    assert.ok(pop.left >= 0 && pop.right <= pop.w && pop.top > 0, 'the card fits on the phone: ' + JSON.stringify(pop));
    assert.equal(await page.textContent('#bookmark-offline'), 'Saved offline on this device');
    await page.fill('#bookmark-tags .tag-input', 'to read');
    await page.press('#bookmark-tags .tag-input', 'Enter');
    await page.fill('#bookmark-tags .tag-input', 'heat');
    await page.press('#bookmark-tags .tag-input', 'Enter');
    assert.deepEqual(await page.$$eval('#bookmark-tags .tag-chip', (els) => els.map((e) => e.firstChild.textContent)), ['to read', 'heat']);
    await page.screenshot({ path: process.env.BOOKMARK_SHOT || path.join(require('os').tmpdir(), 'bookmark-pop.png') });
    await page.click('#bookmark-done');
    assert.equal(await page.isVisible('#bookmark-pop'), false);

    // The bookmark goes up to the gist, tags and all (not the paper).
    const t0 = Date.now();
    const gistText = () => { const g = [...gists.values()][0]; return g ? g.files['texglass-notes.json'].content : ''; };
    while (!gistText().includes('heat') && Date.now() - t0 < 8000) await page.waitForTimeout(200);
    const inGist = JSON.parse(gistText()).papers.library;
    assert.ok(inGist, 'the list is in the gist');
    assert.equal(inGist.notes[0].id, 'arxiv:2401.00001');
    assert.equal(inGist.notes[0].anchor.title, 'Saved heat bounds');
    assert.deepEqual(inGist.notes[0].anchor.tags, ['to read', 'heat']);
    assert.ok(!gistText().includes('Kept offline'), 'the paper itself stays on the device');

    // My library…: one paper, bookmarked and offline, with its size and tags.
    await page.click('#more');
    await page.click('#library-open');
    await page.waitForSelector('#library-list .library-item');
    assert.equal(await page.locator('#library-list .library-item').count(), 1);
    assert.equal(await page.textContent('#library-list .preprint-title'), 'Saved heat bounds');
    assert.match(await page.textContent('#library-list .arxiv-result-meta'), /arXiv:2401\.00001 · offline, \d+ B · bookmarked/);
    assert.deepEqual(await page.$$eval('#library-list .library-tags .tag-chip', (els) => els.map((e) => e.textContent)), ['to read', 'heat']);
    assert.deepEqual(await page.$$eval('#library-tagbar .tag-filter', (els) => els.map((e) => e.textContent)), ['heat1', 'to read1']);
    assert.match(await page.textContent('#library-foot'), /1 bookmarked · 1 saved offline on this device/);
    await page.screenshot({ path: process.env.LIBRARY_SHOT || path.join(require('os').tmpdir(), 'library.png') });
    await page.click('#library-close');
    // Another paper is opened; then, with no connection, the saved one opens from the Open dialog.
    await page.evaluate(() => { localStorage.setItem('texglass:last', '\\section{Something else}'); localStorage.setItem('texglass:last-name', 'other.tex'); localStorage.setItem('texglass:last-saved', ''); });
    await page.goto('http://texglass.test/index.html');
    await page.waitForFunction(() => /Something else/.test(document.getElementById('preview').textContent));
    arxiv.up = false;
    const hits = arxiv.hits;
    await phone.setOffline(true);
    await openOnPhone(page);
    await page.waitForSelector('#library-recent-list .library-recent-open');
    assert.equal(await page.textContent('#library-recent-list .library-recent-title'), 'Saved heat bounds', 'the Open dialog lists the saved papers');
    await page.screenshot({ path: process.env.LIBRARY_OPEN_SHOT || path.join(require('os').tmpdir(), 'library-open.png') });
    await page.fill('#arxiv-input', '2401.00001');
    await page.press('#arxiv-input', 'Enter');
    await page.waitForFunction(() => /Kept offline/.test(document.getElementById('preview').textContent));
    await figureShown(page);
    assert.equal(arxiv.hits, hits, 'arXiv was not asked');
    assert.match(await page.textContent('#status'), /opened your saved copy/i);
    await phone.setOffline(false);

    // A reload keeps the saved copy open, figure included.
    await page.reload();
    await page.waitForFunction(() => /Kept offline/.test(document.getElementById('preview').textContent));
    await figureShown(page);

    // arXiv unreachable while online: the saved copy too.
    await page.evaluate(() => { localStorage.setItem('texglass:last-saved', ''); });
    await page.goto('http://texglass.test/index.html?arxiv=2401.00001v2');
    await page.waitForFunction(() => /Kept offline/.test(document.getElementById('preview').textContent));
    await figureShown(page);
    arxiv.up = true;

    // --- a laptop with the same gist: the bookmark is there, to open or save offline ---
    const laptop = await browser.newContext();
    await serve(laptop, arxiv);
    await fakeGist(laptop, 'tok', gists);
    const p2 = await laptop.newPage();
    await p2.addInitScript(() => { if (!localStorage.getItem('texglass:gist-token')) localStorage.setItem('texglass:gist-token', 'tok'); });
    await p2.goto('http://texglass.test/index.html');
    await p2.waitForSelector('#preview h2');
    await p2.click('#more');
    await p2.click('#library-open');
    await p2.waitForSelector('#library-list .library-elsewhere');
    assert.match(await p2.textContent('#library-list .arxiv-result-meta'), /not saved offline here · bookmarked/);
    // the tags came along; a tag filters the list
    await p2.click('#library-tagbar .tag-filter[data-tag="heat"]');
    await p2.waitForSelector('#library-tagbar .tag-filter[data-tag="heat"][aria-pressed="true"]');
    assert.equal(await p2.locator('#library-list .library-item').count(), 1);
    await p2.click('#library-kinds [data-kind="offline"]');
    await p2.waitForFunction(() => !document.querySelector('#library-list .library-item'));
    assert.match(await p2.textContent('#library-message'), /No paper matches/);
    await p2.click('#library-kinds [data-kind="all"]');
    // a third tag, added here, reaches the gist too
    await p2.click('#library-list .library-tags-edit');
    await p2.fill('#library-list .tag-input', 'SPDE');
    await p2.press('#library-list .tag-input', 'Enter');
    await p2.click('#library-list .library-tags-done');
    await p2.waitForFunction(() => document.querySelectorAll('#library-list .library-tags .tag-chip').length === 3);
    const t2 = Date.now();
    while (!gistText().includes('SPDE') && Date.now() - t2 < 8000) await p2.waitForTimeout(200);
    assert.deepEqual(JSON.parse(gistText()).papers.library.notes[0].anchor.tags, ['to read', 'heat', 'SPDE']);
    // Save offline downloads it and keeps it here
    await p2.click('#library-list .library-download');
    await p2.waitForFunction(() => /Kept offline/.test(document.getElementById('preview').textContent));
    await p2.waitForFunction(() => document.getElementById('save-offline').getAttribute('aria-pressed') === 'true');
    assert.equal(await p2.getAttribute('#bookmark', 'aria-pressed'), 'true');
    await p2.click('#more');
    await p2.click('#library-open');
    await p2.waitForSelector('#library-list .library-item:not(.library-elsewhere)');

    // Bookmark removed on the laptop: off the list everywhere, the offline copy stays.
    await p2.click('#library-list .library-bookmark');
    await p2.waitForSelector('#library-list .library-bookmark[aria-pressed="false"]');
    assert.equal(await p2.locator('#library-list .library-item').count(), 1);
    const t1 = Date.now();
    while (JSON.parse(gistText()).papers.library.notes.length && Date.now() - t1 < 8000) await p2.waitForTimeout(200);
    assert.equal(JSON.parse(gistText()).papers.library.notes.length, 0);
    assert.equal(await p2.getAttribute('#bookmark', 'aria-pressed'), 'false');
    assert.equal(await p2.getAttribute('#save-offline', 'aria-pressed'), 'true');
    // and Remove copy deletes the copy
    await p2.click('#library-list .library-remove');
    await p2.waitForFunction(() => !document.querySelector('#library-list .library-item'));
    assert.match(await p2.textContent('#library-message'), /No papers yet/);
    // the bookmark's card on a computer: under the button; Remove bookmark
    await p2.click('#library-close');
    await p2.click('#bookmark');
    await p2.waitForSelector('#bookmark-pop:not([hidden])');
    const under = await p2.evaluate(() => document.getElementById('bookmark-pop').getBoundingClientRect().top - document.getElementById('bookmark').getBoundingClientRect().bottom);
    assert.ok(under >= 0 && under < 20, 'the card is under the button: ' + under);
    await p2.keyboard.press('Escape');
    assert.equal(await p2.isVisible('#bookmark-pop'), false);
    await p2.click('#bookmark');
    await p2.click('#bookmark-remove');
    assert.equal(await p2.getAttribute('#bookmark', 'aria-pressed'), 'false');
  } finally {
    await browser.close();
  }
});

test('the Open dialog lists at most 5 saved papers, the most recently saved or opened first', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const ctx = await browser.newContext();
    await serve(ctx, { up: false, hits: 0 });
    const page = await ctx.newPage();
    await page.goto('http://texglass.test/index.html');
    await page.waitForSelector('#preview h2');
    // seven saved papers, saved a day apart; paper 2 was opened most recently
    await page.evaluate(async () => {
      const db = await TeXglassLibrary.open();
      for (let i = 1; i <= 7; i++) {
        await db.put({ key: 'tex:p' + i + '.tex', title: 'Paper ' + i, name: 'p' + i + '.tex', source: '\\section{Paper ' + i + '}', images: {}, saved: new Date(Date.UTC(2026, 10, i)).toISOString() });
      }
      localStorage.setItem('texglass:library-opened', JSON.stringify({ 'tex:p2.tex': new Date(Date.UTC(2026, 10, 20)).toISOString() }));
    });
    await page.click('#open');
    await page.waitForFunction(() => document.querySelectorAll('#library-recent-list .library-recent-open').length === 5);
    const titles = await page.$$eval('#library-recent-list .library-recent-title', (els) => els.map((e) => e.textContent));
    assert.deepEqual(titles, ['Paper 2', 'Paper 7', 'Paper 6', 'Paper 5', 'Paper 4']);
    assert.equal(await page.textContent('#arxiv-library'), 'My library');
    // one opens from there
    await page.click('#library-recent-list .library-recent-open[data-key="tex:p5.tex"]');
    await page.waitForFunction(() => /Paper 5/.test(document.getElementById('preview').textContent));
    assert.equal(await page.evaluate(() => document.getElementById('arxiv-dialog').open), false);
    assert.equal(await page.getAttribute('#save-offline', 'aria-pressed'), 'true');
    // and now comes first
    await page.click('#open');
    await page.waitForFunction(() => document.querySelector('#library-recent-list .library-recent-open').dataset.key === 'tex:p5.tex');
    // "My library" opens the full list
    await page.click('#arxiv-library');
    await page.waitForFunction(() => document.getElementById('library-dialog').open);
    await page.waitForFunction(() => document.querySelectorAll('#library-list .library-item').length === 7);
    // offline only, none bookmarked
    assert.equal(await page.locator('#library-list .library-bookmarked').count(), 0);
    // once, on the first start with bookmarks: papers saved offline before become bookmarks too
    await page.evaluate(() => localStorage.removeItem('texglass:bookmarks-migrated'));
    await page.reload();
    await page.waitForFunction(() => document.getElementById('bookmark').getAttribute('aria-pressed') === 'true');
    const list = await page.evaluate(() => JSON.parse(localStorage.getItem('texglass:library')).notes.map((n) => n.id).sort());
    assert.deepEqual(list, [1, 2, 3, 4, 5, 6, 7].map((i) => 'tex:p' + i + '.tex'));
    assert.equal(await page.getAttribute('#save-offline', 'aria-pressed'), 'true', 'and keep their offline copies');
  } finally {
    await browser.close();
  }
});

test('bookmark edits made while a sync is out are kept, and remote tags are not lost by an open tag box', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const gists = new Map();
    const ctx = await browser.newContext();
    await serve(ctx, { up: true, hits: 0 });
    await fakeGist(ctx, 'tok', gists);
    // the gist answers only when the test lets it (registered last, so Playwright asks it first)
    let hold = null;
    await ctx.route('https://api.github.com/**', async (route) => {
      const h = hold;
      if (h && route.request().method() !== 'OPTIONS') { h.held(); await h.promise; }
      return route.fallback();
    });
    const page = await ctx.newPage();
    await page.addInitScript(() => { if (!localStorage.getItem('texglass:gist-token')) localStorage.setItem('texglass:gist-token', 'tok'); });
    await page.goto('http://texglass.test/index.html?arxiv=2401.00001');
    await page.waitForFunction(() => /Kept offline/.test(document.getElementById('preview').textContent));
    const gistText = () => { const g = [...gists.values()][0]; return g ? g.files['texglass-notes.json'].content : ''; };
    const waitGist = async (re) => { const t0 = Date.now(); while (!re.test(gistText()) && Date.now() - t0 < 10000) await page.waitForTimeout(150); };
    const localTags = () => page.evaluate(() => JSON.parse(localStorage.getItem('texglass:library')).notes[0].anchor.tags);

    await page.click('#bookmark');
    await page.waitForSelector('#bookmark-pop:not([hidden]) .tag-input');
    await page.fill('#bookmark-tags .tag-input', 'one');
    await page.press('#bookmark-tags .tag-input', 'Enter');
    await waitGist(/"one"/);

    // a sync goes out and is held; a tag is added meanwhile; then the sync answers
    let release;
    let isHeld;
    const heldNow = new Promise((r) => { isHeld = r; });
    hold = { promise: new Promise((r) => { release = r; }), held: isHeld };
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await heldNow; // a request is out and waiting
    await page.fill('#bookmark-tags .tag-input', 'two');
    await page.press('#bookmark-tags .tag-input', 'Enter');
    hold = null;
    release();
    await waitGist(/"two"/);
    assert.deepEqual(await localTags(), ['one', 'two'], 'the tag added during the sync stays here');
    assert.deepEqual(JSON.parse(gistText()).papers.library.notes[0].anchor.tags, ['one', 'two'], 'and reaches the gist');

    // another device adds a tag; it arrives here while the tag box is open, then a tag is typed
    const file = JSON.parse(gistText());
    const n = file.papers.library.notes[0];
    n.anchor.tags = ['one', 'two', 'remote'];
    n.updated = new Date(Date.now() + 1000).toISOString();
    [...gists.values()][0].files['texglass-notes.json'].content = JSON.stringify(file);
    await page.focus('#bookmark-tags .tag-input');
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await page.waitForFunction(() => /remote/.test(localStorage.getItem('texglass:library')));
    await page.waitForTimeout(1500);
    await page.fill('#bookmark-tags .tag-input', 'three');
    await page.press('#bookmark-tags .tag-input', 'Enter');
    assert.deepEqual(await localTags(), ['one', 'two', 'remote', 'three']);

    // Backspace in the empty box takes off the last tag shown, not one that arrived unseen
    await waitGist(/"three"/);
    const f3 = JSON.parse(gistText());
    const n3 = f3.papers.library.notes[0];
    n3.anchor.tags = ['one', 'two', 'remote', 'three', 'unseen'];
    n3.updated = new Date(Date.now() + 5000).toISOString();
    [...gists.values()][0].files['texglass-notes.json'].content = JSON.stringify(f3);
    await page.focus('#bookmark-tags .tag-input');
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await page.waitForFunction(() => /unseen/.test(localStorage.getItem('texglass:library')));
    await page.waitForTimeout(500);
    assert.equal(await page.locator('#bookmark-tags .tag-chip').count(), 4, 'the open box still shows the four it had');
    await page.press('#bookmark-tags .tag-input', 'Backspace');
    assert.deepEqual(await localTags(), ['one', 'two', 'remote', 'unseen']);
  } finally {
    await browser.close();
  }
});

test('bookmarks update the toolbar and open My Library in another tab without GitHub', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const ctx = await browser.newContext({ viewport: { width: 1250, height: 800 }, serviceWorkers: 'block' });
    await serve(ctx, { up: true, hits: 0 });
    const first = await ctx.newPage();
    const second = await ctx.newPage();
    for (const page of [first, second]) {
      await page.goto('http://texglass.test/index.html?arxiv=2401.00001');
      await page.waitForFunction(() => /Kept offline/.test(document.querySelector('#preview').textContent));
    }
    await second.click('#more');
    await second.click('#library-open');
    await second.waitForFunction(() => /No papers yet/.test(document.querySelector('#library-message').textContent));
    await first.click('#bookmark');
    await second.waitForSelector('#library-list .library-bookmarked', { timeout: 2500 });
    assert.equal(await second.getAttribute('#bookmark', 'aria-pressed'), 'true');
    await first.click('#bookmark-remove');
    await second.locator('#library-list .library-bookmarked').waitFor({ state: 'detached', timeout: 2500 });
    assert.equal(await second.getAttribute('#bookmark', 'aria-pressed'), 'false');
  } finally { await browser.close(); }
});

test('My Library keeps the active search visible when removing one of seven bookmarks', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const ctx = await browser.newContext({ viewport: { width: 1250, height: 800 }, serviceWorkers: 'block' });
    await serve(ctx, { up: true, hits: 0 });
    const page = await ctx.newPage();
    await page.goto('http://texglass.test/index.html');
    await page.evaluate(() => {
      const L = window.TeXglassLibrary;
      let list = L.emptyList();
      for (let n = 1; n <= 7; n++) {
        const id = '2401.0000' + n;
        list = L.addEntry(list, { key: 'arxiv:' + id, arxiv: id, title: n === 1 ? 'Matching title' : 'Paper ' + n });
      }
      localStorage.setItem('texglass:library', JSON.stringify(list));
    });
    await page.click('#more');
    await page.click('#library-open');
    const search = page.locator('#library-search');
    await search.fill('Matching title');
    await page.waitForFunction(() => document.querySelectorAll('#library-list .library-item').length === 1);
    await page.locator('#library-list [data-key="arxiv:2401.00001"] .library-bookmark').click();
    await page.waitForFunction(() => /No paper matches/.test(document.querySelector('#library-message').textContent));
    assert.equal(await search.isVisible(), true);
    await search.fill('');
    await page.waitForFunction(() => document.querySelectorAll('#library-list .library-item').length === 6);
  } finally { await browser.close(); }
});

test('a bookmark that cannot be saved locally is not reported as saved', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const ctx = await browser.newContext({ viewport: { width: 1250, height: 800 }, serviceWorkers: 'block' });
    await serve(ctx, { up: true, hits: 0 });
    const page = await ctx.newPage();
    await page.goto('http://texglass.test/index.html?arxiv=2401.00001');
    await page.waitForFunction(() => /Kept offline/.test(document.querySelector('#preview').textContent));
    await page.evaluate(() => {
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key === 'texglass:library') throw new DOMException('Fixture quota', 'QuotaExceededError');
        return set.call(this, key, value);
      };
    });
    await page.click('#bookmark');
    assert.match(await page.locator('#status').textContent(), /could not save the bookmark/i);
    assert.equal(await page.getAttribute('#bookmark', 'aria-pressed'), 'false');
    assert.equal(await page.locator('#bookmark-pop').isVisible(), false);
  } finally { await browser.close(); }
});

test('Sync now reports a bookmark upload failure and retry keeps the bookmark', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const gists = new Map();
    const context = await browser.newContext({ viewport: { width: 1250, height: 850 } });
    await serve(context, { up: true, hits: 0 });
    await fakeGist(context, 'tok', gists);
    let rejectBookmark = true;
    await context.route('https://api.github.com/**', (route) => {
      if (!rejectBookmark || route.request().method() !== 'PATCH' ||
          !route.request().postData()?.includes('Test bookmark')) return route.fallback();
      return route.fulfill({ status: 503, headers: { 'access-control-allow-origin': '*' }, body: '{}' });
    });
    const page = await context.newPage();
    await page.addInitScript(() => {
      localStorage.setItem('texglass:gist-token', 'tok');
      localStorage.setItem('texglass:library', JSON.stringify({
        paper: 'library', notes: [{ id: 'arxiv:2501.01234', kind: 'saved',
          anchor: { title: 'Test bookmark', arxiv: '2501.01234' }, updated: '2026-01-01T00:00:00Z' }],
        progress: {}, deleted: {},
      }));
    });
    await page.goto('http://texglass.test/');
    await page.click('#more');
    await page.click('#notes-sync');
    await page.click('#notes-sync-now');
    await page.waitForFunction(() => /Could not sync:.*503/.test(document.querySelector('#notes-sync-message').textContent));
    assert.match(await page.evaluate(() => localStorage.getItem('texglass:library')), /Test bookmark/);
    rejectBookmark = false;
    await page.click('#notes-sync-now');
    await page.waitForFunction(() => document.querySelector('#notes-sync-message').textContent === 'Up to date.');
    assert.match([...gists.values()][0].files['texglass-notes.json'].content, /Test bookmark/);
  } finally { await browser.close(); }
});
