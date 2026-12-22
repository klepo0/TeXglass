'use strict';
// The toolbar's one Open button and dialog: arXiv, "github <words>" searching
// GitHub, GitHub links; and the "…" menu holding Save, Export and Print.
// GitHub is answered by fakes. Skipped where Playwright and a browser are not installed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

let chromium = null;
try { ({ chromium } = require('playwright')); } catch (e) { /* not installed */ }

const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json' };
const CORS = { 'access-control-allow-origin': '*' };

// The remembered GitHub token's record in IndexedDB (texglass-keys/keys/github-token),
// changed first when edit is given: { olderThan6Months: true } or { otherKey: true }
// (no functions passed in: the page's CSP forbids eval).
function githubRecord(page, edit = null) {
  return page.evaluate((edit) => new Promise((resolve, reject) => {
    const open = indexedDB.open('texglass-keys', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('keys');
    open.onerror = () => reject(open.error);
    open.onsuccess = async () => {
      const db = open.result;
      const get = () => new Promise((done) => { db.transaction('keys').objectStore('keys').get('github-token').onsuccess = (e) => done(e.target.result); });
      let record = await get();
      if (record && edit) {
        if (edit.otherKey) record.key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
        if (edit.olderThan6Months) {
          const old = new Date();
          old.setMonth(old.getMonth() - 6);
          old.setDate(old.getDate() - 1);
          record.savedAt = old.getTime();
        }
        await new Promise((done) => { const tx = db.transaction('keys', 'readwrite'); tx.objectStore('keys').put(record, 'github-token'); tx.oncomplete = done; });
      }
      db.close();
      resolve(record ? {
        id: record.id, savedAt: record.savedAt, fields: Object.keys(record).sort().join(','),
        dataIsBuffer: record.data instanceof ArrayBuffer, extractable: record.key.extractable,
        text: new TextDecoder().decode(record.data),
      } : null);
    };
  }), edit);
}

async function serve(page) {
  // https too: Remember on this device needs a secure context (WebCrypto)
  await page.route(/^https?:\/\/texglass\.test\//, (route) => {
    const p = new URL(route.request().url()).pathname.replace(/^\//, '') || 'index.html';
    const file = path.join(ROOT, p);
    if (p === 'sw.js' || !fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
    route.fulfill({ body: fs.readFileSync(file), contentType: TYPES[path.extname(p)] || 'application/octet-stream' });
  });
}

test('browse a private repository and open an included chapter from a pinned commit', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 844 }, serviceWorkers: 'block' });
    await serve(page);
    const token = 'github_pat_mock_private_browse';
    const headers = { ...CORS, 'access-control-allow-headers': 'authorization' };
    const files = [];
    let reviewHead = 'review-commit';
    let shadowAvailable = false;
    let publicRaw = 0;
    await page.route('https://raw.githubusercontent.com/**', (route) => {
      publicRaw++;
      return route.abort();
    });
    await page.route('https://api.github.com/**', (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      const json = (data) => route.fulfill({ json: data, headers });
      const bytes = (body, contentType = 'text/plain') => route.fulfill({ body, contentType, headers });
      if (req.headers().authorization !== 'Bearer ' + token) return route.fulfill({ status: 401, headers });
      if (url.pathname === '/user/repos') return json([{ full_name: 'ada/private-notes', private: true, default_branch: 'main' }]);
      const endpoint = url.pathname.replace('/repos/ada/private-notes', '');
      if (endpoint === '') return json({ full_name: 'ada/private-notes', private: true, default_branch: 'main' });
      if (endpoint === '/commits/draft' && shadowAvailable) return json({ sha: 'shadow-commit', commit: { tree: { sha: 'shadow-tree' } } });
      if (endpoint === '/commits/draft%2Freview' || endpoint === '/commits/heads%2Fdraft%2Freview') return json({ sha: reviewHead, commit: { tree: { sha: 'review-tree' } } });
      if (endpoint === '/git/ref/heads/draft/review') return json({ object: { sha: reviewHead } });
      if (endpoint === '/branches') return json([{ name: 'main', commit: { sha: 'main-commit' } }, { name: 'draft/review', commit: { sha: 'review-commit' } }]);
      if (endpoint === '/git/commits/main-commit') return json({ tree: { sha: 'main-tree' } });
      if (endpoint === '/git/commits/review-commit') return json({ tree: { sha: 'review-tree' } });
      if (endpoint === '/git/trees/main-tree') return json({ tree: [] });
      if (endpoint === '/git/trees/review-tree') {
        return json({ tree: [{ type: 'tree', path: 'drafts', sha: 'draft-folder' }] });
      }
      if (endpoint === '/git/trees/draft-folder') return json({ tree: [{ type: 'blob', path: 'chapter 1.tex' }, { type: 'blob', path: 'paper.tex' }, { type: 'blob', path: 'notes.md' }] });
      if (endpoint.startsWith('/contents/')) {
        const path = decodeURIComponent(endpoint.slice('/contents/'.length));
        // asked for metadata (does this file exist at that commit?), not the file itself
        if (req.headers().accept === 'application/vnd.github.object+json') return json({ type: 'file', path });
        files.push([path, url.searchParams.get('ref'), req.headers().accept]);
        if (path === 'review/drafts/paper.tex') return bytes('A different paper on a shorter branch.');
        if (path === 'drafts/chapter 1.tex') return bytes('% !TEX root = paper.tex\n\\section{Private Chapter}A private paragraph.' + (url.searchParams.get('ref') === 'new-review-commit' ? '\n\nNew private revision.' : ''));
        if (path === 'drafts/paper.tex') return bytes('\\documentclass{article}\\begin{document}\n\\input{chapter 1}\\includegraphics{figure.png}\\bibliography{paper}\\end{document}');
        if (path === 'drafts/paper.bbl') return bytes('\\begin{thebibliography}{9}\\bibitem{private}Private citation.\\end{thebibliography}');
        if (path === 'drafts/figure.png') return bytes(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+rNioAAAAASUVORK5CYII=', 'base64'), 'image/png');
      }
      return route.fulfill({ status: 404, headers });
    });
    // a draft of the reader's own, kept from an earlier visit
    await page.addInitScript(() => {
      if (sessionStorage.getItem('seeded')) return;
      sessionStorage.setItem('seeded', '1');
      localStorage.setItem('texglass:last', '\\section{My draft}My own unsaved words.');
      localStorage.setItem('texglass:last-name', 'draft.tex');
    });
    await page.goto('http://texglass.test/index.html');
    await page.locator('#preview').getByText('My own unsaved words.').waitFor();
    await page.click('#open');
    await page.getByRole('button', { name: 'Browse my GitHub repositories' }).click();
    await page.locator('#github-repo-token').fill(token);
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    await page.getByRole('button', { name: 'ada/private-notes (private)', exact: true }).waitFor();
    assert.equal(await page.evaluate(() => document.activeElement.id), 'github-repo-filter', 'with a mouse, the filter gets focus');
    await page.getByRole('button', { name: 'ada/private-notes (private)', exact: true }).click();
    await page.getByText('No TeX files or subfolders in this folder.').waitFor();
    await page.selectOption('#github-branch-select', { label: 'draft/review' });
    await page.getByRole('button', { name: 'drafts/', exact: true }).click();
    assert.equal(await page.getByRole('button', { name: 'notes.md' }).count(), 0);
    await page.getByRole('button', { name: 'Up a folder' }).click();
    await page.getByRole('button', { name: 'drafts/', exact: true }).click();
    await page.getByRole('button', { name: 'chapter 1.tex', exact: true }).click();
    await page.locator('#preview').getByText('A private paragraph.').waitFor();
    await page.locator('#preview').getByText('Private citation.').waitFor();
    assert.equal(await page.locator('#preview img[src^="blob:"]').count(), 1);
    assert.equal(await page.locator('#github-browser-dialog').evaluate((dialog) => dialog.open), false);
    assert.equal(publicRaw, 0);
    assert.deepEqual(files.map(([path]) => path).sort(), ['drafts/chapter 1.tex', 'drafts/figure.png', 'drafts/paper.bbl', 'drafts/paper.tex']);
    assert.ok(files.every(([, commit, accept]) => commit === 'review-commit' && accept === 'application/vnd.github.raw+json'));
    // nothing passes the paper on: no share link (askAI is hidden too)
    assert.equal(await page.locator('#share').isDisabled(), true, 'share is off for a private paper');
    assert.match(await page.locator('#share').getAttribute('title'), /private repository/);
    assert.equal(await page.evaluate(() => document.documentElement.hasAttribute('data-private-paper')), true);
    // but it can be bookmarked and saved on this device, and says its bookmark stays here
    for (const id of ['bookmark', 'save-offline']) {
      const b = page.locator('#' + id);
      if (await b.count()) {
        assert.equal(await b.isDisabled(), false, id + ' works for a private paper');
        assert.match(await b.getAttribute('title'), /private paper/);
      }
    }
    assert.match(await page.locator('#bookmark').getAttribute('title'), /kept on this device only/);
    // while connected, a link typed in Open goes through the token too
    const fetched = files.length;
    await page.click('#open');
    await page.fill('#arxiv-input', 'https://github.com/ada/private-notes/blob/draft/review/drafts/paper.tex');
    await page.click('#arxiv-go');
    await page.locator('#status').getByText('Opened drafts/paper.tex from ada/private-notes').waitFor();
    await page.locator('#preview').getByText('A private paragraph.').waitFor();
    assert.ok(files.length > fetched, 'the link was read through the token');
    assert.equal(publicRaw, 0);
    const persisted = await page.evaluate(() => JSON.stringify(localStorage));
    for (const secret of [token, 'private-notes', 'A private paragraph.']) assert.ok(!persisted.includes(secret));
    // A stable tab reads the old bookmark key and offline database directly.
    // Save through the current UI, then inspect exactly what that older tab sees.
    await page.evaluate(() => document.querySelector('#bookmark').click());
    await page.evaluate(() => document.querySelector('#save-offline').click());
    await page.waitForFunction(() => document.querySelector('#save-offline').getAttribute('aria-pressed') === 'true');
    const copies = await page.evaluate(async () => {
      const lib = window.TeXglassLibrary;
      return {
        publicList: localStorage.getItem('texglass:library'),
        privateList: localStorage.getItem('texglass:library:private'),
        publicPapers: await (await lib.open()).all(),
        privatePapers: await (await lib.openPrivate()).all(),
      };
    });
    assert.doesNotMatch(JSON.stringify([copies.publicList, copies.publicPapers]), /ada\/private-notes|A private paragraph/);
    assert.match(copies.privateList, /ada\/private-notes/);
    assert.match(JSON.stringify(copies.privatePapers), /A private paragraph/);
    await page.evaluate(() => {
      const text = [...document.querySelectorAll('#preview p')].find((el) => el.textContent.includes('A private paragraph.'));
      const r = document.createRange();
      r.selectNodeContents(text);
      getSelection().removeAllRanges();
      getSelection().addRange(r);
      text.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));
    });
    await page.locator('.tg-hlbar .tg-swatch[data-color="green"]').click();
    const storedNotes = await page.evaluate(() => Object.fromEntries(Object.entries(localStorage).filter(([k]) => /^texglass:(private-)?notes:/.test(k))));
    assert.equal(Object.keys(storedNotes).filter((key) => key.startsWith('texglass:notes:private:')).length, 0);
    assert.match(JSON.stringify(storedNotes), /texglass:private-notes:private:.*A private paragraph/);

    // Refresh resolves the branch again, then reads every project asset from
    // the new commit without a raw/public fallback or changing the paper key.
    // The same link text can now name a different file on the shorter
    // branch "draft". Refresh must keep the known "draft/review" ref.
    shadowAvailable = true;
    reviewHead = 'new-review-commit';
    const previousReads = files.length;
    await page.click('#more');
    await page.getByRole('menuitem', { name: 'Refresh from GitHub' }).click();
    await page.locator('#preview').getByText('New private revision.').waitFor();
    assert.deepEqual(files.slice(previousReads).map(([path]) => path).sort(),
      ['drafts/chapter 1.tex', 'drafts/figure.png', 'drafts/paper.bbl', 'drafts/paper.tex']);
    assert.ok(files.slice(previousReads).every(([, commit]) => commit === reviewHead));
    assert.equal(publicRaw, 0);
    assert.equal(await page.locator('#share').isDisabled(), true);
    assert.match(JSON.stringify(await page.evaluate(() => window.TeXglassViewer.notes())), /A private paragraph/);
    assert.doesNotMatch(await page.evaluate(() => JSON.stringify(localStorage)), /New private revision/);
    assert.doesNotMatch(JSON.stringify(await page.evaluate(async () => (await window.TeXglassLibrary.openPrivate()).all())), /New private revision/);

    // The offline copy remains at the old revision and needs no GitHub request.
    const openInLibrary = async () => {
      await page.click('#more');
      await page.click('#library-open');
      await page.locator('#library-list .preprint-open').click();
    };
    const beforeOffline = files.length;
    await openInLibrary();
    await page.locator('#preview').getByText('A private paragraph.').waitFor();
    await page.locator('#preview').getByText('New private revision.').waitFor({ state: 'detached' });
    assert.equal(files.length, beforeOffline);

    // A different branch can share the same paper/notes key. It is not the bookmark's copy.
    await page.evaluate(async () => {
      const db = await window.TeXglassLibrary.openPrivate();
      const [entry] = await db.all();
      const rec = await db.get(entry.key);
      window.__bookmarkGh = rec.gh;
      await db.put({ ...rec, source: 'Copy from main.', gh: { ...rec.gh, ref: 'main' } });
    });
    const beforeMismatch = files.length;
    await openInLibrary();
    await page.waitForFunction(() => /New private revision|Copy from main/.test(document.querySelector('#preview').textContent));
    assert.match(await page.locator('#preview').textContent(), /New private revision/);
    assert.ok(files.length > beforeMismatch);

    await page.evaluate(() => Object.defineProperty(navigator, 'onLine', { configurable: true, value: false }));
    await openInLibrary();
    await page.locator('#library-message').getByText(/offline copy is from main/i).waitFor();
    assert.match(await page.locator('#preview').textContent(), /New private revision/);
    await page.getByRole('button', { name: 'Open offline copy (main)', exact: true }).click();
    await page.locator('#preview').getByText('Copy from main.').waitFor();
    await page.evaluate(() => { delete navigator.onLine; });

    // A tag copy with the same ref name and path is another source: not opened for this branch bookmark.
    await page.evaluate(async () => {
      const db = await window.TeXglassLibrary.openPrivate();
      const [entry] = await db.all();
      const rec = await db.get(entry.key);
      await db.put({ ...rec, source: 'Copy from a same-named tag.', gh: { ...window.__bookmarkGh, refKind: 'tag' } });
    });
    await openInLibrary();
    await page.waitForFunction(() => /New private revision|same-named tag/.test(document.querySelector('#preview').textContent));
    assert.match(await page.locator('#preview').textContent(), /New private revision/);
    await page.click('#more');
    await page.click('#library-open');
    await page.locator('#library-list').getByRole('button', { name: /^Open offline copy \(tag / }).waitFor();
    await page.keyboard.press('Escape');

    // Without the offline copy the same bookmark must still use the picker branch.
    await page.click('#more');
    await page.click('#library-open');
    await page.locator('#library-list .library-remove').click();
    await page.locator('#library-list .library-download').waitFor();
    await page.locator('#library-list .preprint-open').click();
    await page.waitForFunction(() => /New private revision|different paper on a shorter branch/.test(document.querySelector('#preview').textContent));
    assert.match(await page.locator('#preview').textContent(), /New private revision/);
    assert.ok(files.length > beforeOffline);
    assert.ok(files.slice(beforeOffline).every(([, commit]) => commit === reviewHead));
    assert.equal(publicRaw, 0);

    await page.click('#open');
    await page.getByRole('button', { name: 'Browse my GitHub repositories' }).click();
    await page.getByRole('button', { name: 'Disconnect' }).click();
    await page.locator('#github-connect-form').waitFor();
    assert.equal(await page.locator('#github-repo-token').inputValue(), '');
    // disconnecting goes back to the draft, still in storage
    await page.locator('#preview').getByText('My own unsaved words.').waitFor();
    assert.equal(await page.evaluate(() => localStorage.getItem('texglass:last')), '\\section{My draft}My own unsaved words.');
    assert.equal(await page.evaluate(() => localStorage.getItem('texglass:last-name')), 'draft.tex');
  } finally {
    await browser.close();
  }
});

test('a token GitHub no longer accepts does not block public links', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 844 }, serviceWorkers: 'block' });
    await serve(page);
    const headers = { ...CORS, 'access-control-allow-headers': 'authorization' };
    let expired = false;
    let publicFile = true;
    await page.route('https://api.github.com/**', (route) => {
      const req = route.request();
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      if (expired || !req.headers().authorization) return route.fulfill({ status: 401, headers });
      return route.fulfill({ json: [{ full_name: 'ada/notes', private: true, default_branch: 'main' }], headers });
    });
    await page.route('https://raw.githubusercontent.com/**', (route) => (publicFile
      ? route.fulfill({ body: '\\section{Open to all}A public paragraph.', headers: CORS })
      : route.fulfill({ status: 404, headers: CORS })));
    await page.goto('http://texglass.test/index.html');
    await page.click('#open');
    await page.getByRole('button', { name: 'Browse my GitHub repositories' }).click();
    await page.locator('#github-repo-token').fill('github_pat_mock_expiring');
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    await page.locator('#github-repo-list').waitFor();
    await page.click('#github-browser-close');
    expired = true;
    // when the public route fails as well, the token's own error is the one shown
    publicFile = false;
    await page.click('#open');
    await page.fill('#arxiv-input', 'https://github.com/someone/public/blob/main/other.tex');
    await page.click('#arxiv-go');
    await page.locator('#arxiv-message').getByText('Reconnect with a valid token').waitFor();
    // the refused token is dropped; public links open without it
    publicFile = true;
    await page.fill('#arxiv-input', 'https://github.com/someone/public/blob/main/paper.tex');
    await page.click('#arxiv-go');
    await page.locator('#preview').getByText('A public paragraph.').waitFor();
    await page.click('#open');
    await page.getByRole('button', { name: 'Browse my GitHub repositories' }).click();
    await page.locator('#github-connect-form').waitFor();
  } finally {
    await browser.close();
  }
});

test('Remember on this device keeps the token until GitHub refuses it, Disconnect or 6 months', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const context = await browser.newContext({ viewport: { width: 1100, height: 844 }, serviceWorkers: 'block' });
    const page = await context.newPage();
    await serve(page);
    const headers = { ...CORS, 'access-control-allow-headers': 'authorization' };
    const token = 'github_pat_mock_remembered';
    let expired = false;
    await page.route('https://api.github.com/**', (route) => {
      const req = route.request();
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      if (expired || req.headers().authorization !== 'Bearer ' + token) return route.fulfill({ status: 401, headers });
      return route.fulfill({ json: [{ full_name: 'ada/notes', private: true, default_branch: 'main' }], headers });
    });
    const saved = () => githubRecord(page);
    const openBrowser = async () => {
      if (await page.locator('#github-browser-dialog').evaluate((dialog) => dialog.open)) await page.click('#github-browser-close');
      await page.click('#open');
      await page.getByRole('button', { name: 'Browse my GitHub repositories' }).click();
    };
    const connect = async (remember) => {
      await openBrowser();
      await page.locator('#github-repo-token').fill(token);
      if (remember) await page.locator('#github-remember').check();
      await page.getByRole('button', { name: 'Connect', exact: true }).click();
      await page.locator('#github-repo-list').getByText('ada/notes').waitFor();
    };
    await page.goto('https://texglass.test/index.html');
    // the Create a token link asks GitHub for read-only access and an expiry
    const create = new URL(await page.locator('#github-connect-form a', { hasText: 'Create a token' }).getAttribute('href'));
    assert.equal(create.searchParams.get('contents'), 'read');
    assert.equal(create.searchParams.get('metadata'), 'read');
    assert.equal(create.searchParams.get('expires_in'), '180');
    // unticked: nothing kept
    await connect(false);
    assert.equal(await saved(), null);
    await page.getByRole('button', { name: 'Disconnect' }).click();
    // ticked: kept, and connected again after a reload
    await connect(true);
    const record = await saved();
    assert.equal(record.fields, 'data,id,iv,key,savedAt', 'key and ciphertext in one record');
    assert.ok(record.dataIsBuffer && !record.text.includes(token), 'only ciphertext is stored');
    assert.equal(record.extractable, false);
    assert.ok(Date.now() - record.savedAt < 60000);
    assert.ok(!(await page.evaluate(() => JSON.stringify(localStorage))).includes(token));
    await page.locator('#github-remembered').getByText(/remembered on this device until/).waitFor();
    assert.equal(await page.locator('#github-remember').isChecked(), false, 'the box is unticked for the next token');
    await page.reload();
    await openBrowser();
    await page.locator('#github-repo-list').getByText('ada/notes').waitFor();
    assert.equal(await page.locator('#github-connect-form').isHidden(), true);
    // Disconnect forgets it
    await page.getByRole('button', { name: 'Disconnect' }).click();
    assert.equal(await saved(), null);
    // GitHub no longer accepting it: asked for again, and forgotten
    await connect(true);
    await page.reload();
    expired = true;
    await openBrowser();
    await page.locator('#github-browser-message').getByText(/no longer accepts this token/).waitFor();
    await page.locator('#github-connect-form').waitFor();
    assert.equal(await saved(), null);
    // a key that does not fit the ciphertext: forgotten, asked for again
    expired = false;
    await connect(true);
    await githubRecord(page, { otherKey: true });
    await page.reload();
    await openBrowser();
    await page.locator('#github-browser-message').getByText(/could not read the token saved on this device/).waitFor();
    await page.locator('#github-connect-form').waitFor();
    assert.equal(await saved(), null);
    // 6 months after saving: forgotten without asking GitHub
    await connect(true);
    await githubRecord(page, { olderThan6Months: true });
    await page.reload();
    await openBrowser();
    await page.locator('#github-browser-message').getByText(/forgot the token you saved 6 months ago/).waitFor();
    await page.locator('#github-connect-form').waitFor();
    assert.equal(await saved(), null);
  } finally {
    await browser.close();
  }
});

test('a remembered token saved at a month end is kept to the last day of the target month', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 844 }, serviceWorkers: 'block', locale: 'en-GB', timezoneId: 'Europe/London' });
    await serve(page);
    const headers = { ...CORS, 'access-control-allow-headers': 'authorization' };
    const token = 'github_pat_mock_month_end';
    let withToken = 0;
    await page.route('https://api.github.com/**', (route) => {
      const req = route.request();
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      if (req.headers().authorization) withToken++;
      if (req.headers().authorization !== 'Bearer ' + token) return route.fulfill({ status: 401, headers });
      return route.fulfill({ json: [{ full_name: 'ada/notes', private: true, default_branch: 'main' }], headers });
    });
    // saved at noon on 31 August 2026 (London): remembered until 28 February 2027, not 3 March
    await page.clock.setSystemTime(new Date('2026-08-31T12:00:00+01:00'));
    await page.goto('https://texglass.test/index.html');
    await page.click('#open');
    await page.getByRole('button', { name: 'Browse my GitHub repositories' }).click();
    await page.locator('#github-repo-token').fill(token);
    await page.locator('#github-remember').check();
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    await page.locator('#github-remembered').getByText('until 28 February 2027').waitFor();
    await page.click('#github-browser-close');
    // still used on 28 February just before noon, forgotten once noon passes
    await page.clock.setSystemTime(new Date('2027-02-28T11:00:00Z'));
    await page.reload();
    await page.click('#open');
    await page.getByRole('button', { name: 'Browse my GitHub repositories' }).click();
    await page.locator('#github-repo-list').getByText('ada/notes').waitFor();
    await page.click('#github-browser-close');
    await page.clock.setSystemTime(new Date('2027-02-28T13:00:00Z'));
    const before = withToken;
    await page.click('#open');
    await page.getByRole('button', { name: 'Browse my GitHub repositories' }).click();
    await page.locator('#github-browser-message').getByText(/forgot the token you saved 6 months ago/).waitFor();
    await page.locator('#github-connect-form').waitFor();
    assert.equal(withToken, before);
    assert.equal(await githubRecord(page), null);
  } finally {
    await browser.close();
  }
});

test('a remembered token stops in an open tab: 6 months pass, GitHub refuses it, storage fails', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 844 }, serviceWorkers: 'block' });
    await serve(page);
    const headers = { ...CORS, 'access-control-allow-headers': 'authorization' };
    const token = 'github_pat_mock_open_tab';
    let expired = false;
    let withToken = 0;
    await page.route('https://api.github.com/**', (route) => {
      const req = route.request();
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      if (req.headers().authorization) withToken++;
      if (expired || req.headers().authorization !== 'Bearer ' + token) return route.fulfill({ status: 401, headers });
      if (new URL(req.url()).pathname === '/user/repos') return route.fulfill({ json: [{ full_name: 'ada/notes', private: true, default_branch: 'main' }], headers });
      return route.fulfill({ status: 404, headers });
    });
    await page.route('https://raw.githubusercontent.com/**', (route) => route.fulfill({ body: '\\section{Open to all}Public ' + route.request().url().split('/').pop(), headers: CORS }));
    const saved = () => githubRecord(page);
    const openBrowser = async () => {
      if (await page.locator('#github-browser-dialog').evaluate((dialog) => dialog.open)) await page.click('#github-browser-close');
      await page.click('#open');
      await page.getByRole('button', { name: 'Browse my GitHub repositories' }).click();
    };
    const connect = async () => {
      await openBrowser();
      await page.locator('#github-repo-token').fill(token);
      await page.locator('#github-remember').check();
      await page.getByRole('button', { name: 'Connect', exact: true }).click();
      await page.locator('#github-repo-list').getByText('ada/notes').waitFor();
      await page.click('#github-browser-close');
    };
    const openLink = async (name) => {
      await page.click('#open');
      await page.fill('#arxiv-input', 'https://github.com/someone/public/blob/main/' + name);
      await page.click('#arxiv-go');
      await page.locator('#preview').getByText('Public ' + name).waitFor();
    };
    await page.goto('https://texglass.test/index.html');

    // 6 months pass without a reload: the token is not sent again and is forgotten
    await connect();
    await page.evaluate(() => {
      const now = Date.now;
      Date.now = () => now() + 7 * 31 * 24 * 3600 * 1000;
    });
    const before = withToken;
    await openLink('one.tex');
    assert.equal(withToken, before, 'no request carried the token after its date');
    assert.equal(await saved(), null);
    await openBrowser();
    await page.locator('#github-browser-message').getByText(/forgot the token you saved 6 months ago/).waitFor();
    await page.locator('#github-connect-form').waitFor();

    // GitHub refuses it on a link: the public copy opens, the session is dropped
    await page.reload();
    await connect();
    expired = true;
    await openLink('two.tex');
    assert.equal(await saved(), null);
    await openBrowser();
    await page.locator('#github-browser-message').getByText(/no longer accepts your token/).waitFor();
    await page.locator('#github-connect-form').waitFor();
    assert.equal(await page.locator('#github-repo-browser').isHidden(), true);

    // the record cannot be written (storage full): said, and kept for this tab only
    expired = false;
    await page.evaluate(() => {
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (value, key) {
        if (key === 'github-token') throw new DOMException('full', 'QuotaExceededError');
        return put.call(this, value, key);
      };
    });
    await openBrowser();
    await page.locator('#github-repo-token').fill(token);
    await page.locator('#github-remember').check();
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    await page.locator('#github-browser-message').getByText(/keeps it in this tab only/).waitFor();
    assert.equal(await page.locator('#github-remembered').isHidden(), true);
    assert.equal(await saved(), null);
  } finally {
    await browser.close();
  }
});

test('a stale tab cleans up only its own remembered token; older HTML connects for the tab only', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const context = await browser.newContext({ viewport: { width: 1100, height: 844 }, serviceWorkers: 'block' });
    const headers = { ...CORS, 'access-control-allow-headers': 'authorization' };
    const valid = new Set(['github_pat_mock_old', 'github_pat_mock_new']);
    let oldHtml = null;
    const setUp = async () => {
      const page = await context.newPage();
      await serve(page);
      await page.route('https://texglass.test/index.html', (route) => (oldHtml
        ? route.fulfill({ body: oldHtml, contentType: 'text/html' }) : route.fallback()));
      await page.route('https://api.github.com/**', (route) => {
        const req = route.request();
        if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
        const auth = (req.headers().authorization || '').replace('Bearer ', '');
        if (!valid.has(auth)) return route.fulfill({ status: 401, headers });
        if (new URL(req.url()).pathname === '/user/repos') return route.fulfill({ json: [{ full_name: 'ada/notes', private: true, default_branch: 'main' }], headers });
        return route.fulfill({ status: 404, headers });
      });
      await page.route('https://raw.githubusercontent.com/**', (route) => route.fulfill({ body: '\\section{Open to all}Public ' + route.request().url().split('/').pop(), headers: CORS }));
      await page.goto('https://texglass.test/index.html');
      return page;
    };
    const openBrowser = async (page) => {
      if (await page.locator('#github-browser-dialog').evaluate((dialog) => dialog.open)) await page.click('#github-browser-close');
      await page.click('#open');
      await page.getByRole('button', { name: 'Browse my GitHub repositories' }).click();
    };
    const connect = async (page, token, remember) => {
      await openBrowser(page);
      await page.locator('#github-repo-token').fill(token);
      if (remember) await page.locator('#github-remember').check();
      await page.getByRole('button', { name: 'Connect', exact: true }).click();
      await page.locator('#github-repo-list').getByText('ada/notes').waitFor();
      await page.click('#github-browser-close');
    };

    const a = await setUp();
    await connect(a, 'github_pat_mock_old', true);
    const b = await setUp();
    await openBrowser(b);
    await b.locator('#github-repo-list').getByText('ada/notes').waitFor(); // restored the old token
    await b.getByRole('button', { name: 'Disconnect' }).click();
    assert.equal(await githubRecord(b), null, 'Disconnect forgets what is remembered');
    await connect(b, 'github_pat_mock_new', true);
    const newer = await githubRecord(b);
    // GitHub now refuses the old token, still used in tab A
    valid.delete('github_pat_mock_old');
    await a.click('#open');
    await a.fill('#arxiv-input', 'https://github.com/someone/public/blob/main/a.tex');
    await a.click('#arxiv-go');
    await a.locator('#preview').getByText('Public a.tex').waitFor();
    await openBrowser(a);
    await a.locator('#github-connect-form').waitFor();
    assert.equal((await githubRecord(a))?.id, newer.id, 'tab B’s newer token is kept');
    // tab B still reconnects with it after a reload
    await b.reload();
    await openBrowser(b);
    await b.locator('#github-repo-list').getByText('ada/notes').waitFor();
    await b.close();

    // an older cached index.html without the Remember controls: Connect works for the tab
    oldHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8')
      .replace(/<label class="github-remember">[\s\S]*?<\/p>\n/, '')
      .replace(/<p id="github-remembered" hidden><\/p>\n/, '');
    assert.ok(!oldHtml.includes('github-remember'));
    const c = await setUp();
    const errors = [];
    c.on('pageerror', (e) => errors.push(e.message));
    await connect(c, 'github_pat_mock_new', false);
    assert.equal(await c.locator('#github-remember').count(), 0);
    assert.equal((await githubRecord(c))?.id, newer.id, 'older HTML leaves the remembered token alone');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('one Open button; "github <words>" searches GitHub and a result opens', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
    await serve(page);
    const searches = [];
    await page.route('https://api.github.com/**', (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === '/search/repositories') {
        searches.push(url.searchParams.get('q'));
        return route.fulfill({
          contentType: 'application/json', headers: CORS,
          body: JSON.stringify({
            total_count: 1,
            items: [{ name: 'notes', full_name: 'ada/notes', owner: { login: 'ada' }, description: 'Lecture notes on $L^2$ spaces', stargazers_count: 12, pushed_at: '2026-03-01T00:00:00Z', html_url: 'https://github.com/ada/notes', default_branch: 'main' }],
          }),
        });
      }
      if (url.pathname === '/repos/ada/notes') return route.fulfill({ contentType: 'application/json', headers: CORS, body: JSON.stringify({ default_branch: 'main' }) });
      if (url.pathname.startsWith('/repos/ada/notes/git/trees')) {
        return route.fulfill({ contentType: 'application/json', headers: CORS, body: JSON.stringify({ tree: [{ path: 'main.tex', type: 'blob' }], truncated: false }) });
      }
      route.fulfill({ status: 404, headers: CORS, body: '' });
    });
    await page.route('https://raw.githubusercontent.com/**', (route) => {
      if (/\/ada\/notes\/main\/main\.tex$/.test(route.request().url())) {
        return route.fulfill({ headers: CORS, contentType: 'text/plain', body: '\\documentclass{article}\\begin{document}\\section{From GitHub}Hi.\\end{document}' });
      }
      route.fulfill({ status: 404, headers: CORS, body: '' });
    });
    await page.goto('http://texglass.test/index.html');
    await page.waitForSelector('#preview h1, #preview h2, #preview .section');

    // The arXiv and GitHub buttons are gone; Open opens the one dialog.
    assert.equal(await page.locator('#arxiv, #github').count(), 0);
    await page.click('#open');
    assert.equal(await page.evaluate(() => document.getElementById('arxiv-dialog').open), true);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'arxiv-input');

    // The button says what Enter will do.
    await page.fill('#arxiv-input', '2401.00001');
    assert.equal(await page.textContent('#arxiv-go'), 'Import');
    await page.fill('#arxiv-input', 'https://github.com/ada/notes');
    assert.equal(await page.textContent('#arxiv-go'), 'Open');
    await page.fill('#arxiv-input', 'gh:ada/notes');
    assert.equal(await page.textContent('#arxiv-go'), 'Open');
    await page.fill('#arxiv-input', 'gh ada/notes');
    assert.equal(await page.textContent('#arxiv-go'), 'Open');
    await page.fill('#arxiv-input', 'ghost stories');
    assert.equal(await page.textContent('#arxiv-go'), 'Search');
    await page.fill('#arxiv-input', 'gh lecture notes');
    assert.equal(await page.textContent('#arxiv-go'), 'Search');

    await page.press('#arxiv-input', 'Enter');
    await page.waitForSelector('#arxiv-results .preprint-open');
    assert.deepEqual(searches, ['lecture notes language:TeX']);
    assert.match(await page.textContent('#arxiv-results .preprint-title'), /ada\/notes/);
    assert.match(await page.textContent('#arxiv-results .arxiv-result-meta'), /★ 12 · updated 2026 · GitHub/);
    assert.match(await page.textContent('#arxiv-message'), /1 LaTeX repository on GitHub/);

    await page.click('#arxiv-results .preprint-open');
    await page.waitForFunction(() => /From GitHub/.test(document.getElementById('preview').textContent));
    assert.equal(await page.evaluate(() => document.getElementById('arxiv-dialog').open), false);
    assert.equal(await page.isVisible('#original-pdf'), false);

    // "github" alone asks for words.
    await page.click('#open');
    await page.fill('#arxiv-input', 'github');
    await page.press('#arxiv-input', 'Enter');
    assert.match(await page.textContent('#arxiv-message'), /after gh/);

    // "gh:owner/repo" opens the repository.
    await page.evaluate(() => { document.getElementById('preview').textContent = ''; });
    await page.fill('#arxiv-input', 'gh:ada/notes');
    await page.press('#arxiv-input', 'Enter');
    await page.waitForFunction(() => /From GitHub/.test(document.getElementById('preview').textContent));
    assert.equal(await page.evaluate(() => document.getElementById('arxiv-dialog').open), false);
  } finally {
    await browser.close();
  }
});

test('render warnings jump to the affected content and arXiv imports keep a PDF link', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
    await serve(page);
    const tex = String.raw`\documentclass{article}
\begin{document}
\section{Broken examples}
See \ref{missing-result}.

$\frac{a}$ and $\unknowncommand$ and $\eqref{missing-equation}$.

\includegraphics{missing.png}
\end{document}`;
    await page.route('https://arxiv.org/src/**', (route) => {
      const pdfOnly = route.request().url().endsWith('2401.00001v3');
      return route.fulfill({ headers: CORS, contentType: pdfOnly ? 'application/pdf' : 'text/plain', body: pdfOnly ? '%PDF-' : tex });
    });
    await page.goto('http://texglass.test/index.html?arxiv=math/0601001v2');
    await page.waitForSelector('#more[data-render-warnings="5"]');
    await page.click('#preview .section .fold-toggle');
    assert.equal(await page.isVisible('.graphic-placeholder'), false);
    await page.click('#more');
    assert.equal(await page.textContent('#render-warnings'), '5 render warnings');
    assert.equal(await page.getAttribute('#original-pdf', 'href'), 'https://arxiv.org/pdf/math/0601001v2');
    const pdfBounds = await page.locator('#original-pdf').boundingBox();
    assert.ok(pdfBounds.x >= 0 && pdfBounds.x + pdfBounds.width <= 390, 'the PDF link fits on a phone');

    await page.click('#render-warnings');
    const dialog = page.getByRole('dialog', { name: 'Rendering warnings' });
    assert.equal(await dialog.getByRole('button', { name: 'Undefined reference "missing-result".' }).count(), 1);
    assert.equal(await dialog.getByRole('button', { name: 'Undefined math command \\unknowncommand' }).count(), 1);
    assert.equal(await dialog.getByRole('button', { name: 'Undefined reference "missing-equation".' }).count(), 1);
    assert.equal(await dialog.getByRole('button', { name: /^Math could not be rendered/ }).count(), 1);
    await dialog.getByRole('button', { name: 'Missing figure: missing.png' }).click();
    assert.equal(await dialog.isVisible(), false);
    assert.equal(await page.locator('.graphic-placeholder').evaluate((el) => el === document.activeElement), true);
    assert.equal(await page.isVisible('.graphic-placeholder'), true);
    await page.setViewportSize({ width: 1200, height: 800 });
    await page.waitForSelector('.toolbar > #render-actions #original-pdf');
    assert.equal(await page.getByRole('button', { name: '5 render warnings' }).isVisible(), true);
    await page.setViewportSize({ width: 390, height: 800 });
    await page.waitForSelector('#more-compact #render-actions', { state: 'attached' });

    await page.goto('http://texglass.test/index.html');
    await page.waitForSelector('#original-pdf:not([hidden])', { state: 'attached' });
    assert.equal(await page.getAttribute('#original-pdf', 'href'), 'https://arxiv.org/pdf/math/0601001v2');
    await page.evaluate(() => localStorage.removeItem('texglass:last-arxiv'));
    await page.reload();
    await page.waitForSelector('#original-pdf:not([hidden])', { state: 'attached' });
    assert.equal(await page.getAttribute('#original-pdf', 'href'), 'https://arxiv.org/pdf/math/0601001v2');

    await page.click('#open');
    await page.fill('#arxiv-input', '2401.00001v3');
    await page.press('#arxiv-input', 'Enter');
    await page.waitForSelector('#arxiv-original-pdf:not([hidden])');
    assert.match(await page.textContent('#arxiv-message'), /only a PDF/);
    assert.equal(await page.getAttribute('#arxiv-original-pdf', 'href'), 'https://arxiv.org/pdf/2401.00001v3');
    await page.fill('#arxiv-input', '2401.00002');
    assert.equal(await page.isVisible('#arxiv-original-pdf'), false);
    await page.click('#arxiv-cancel');
    await page.waitForSelector('#arxiv-dialog', { state: 'hidden' });
    await page.setInputFiles('#file-input', [
      { name: 'local.tex', mimeType: 'text/plain', buffer: Buffer.from(String.raw`\documentclass{article}\begin{document}\includegraphics{broken.svg}\end{document}`) },
      { name: 'broken.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('broken image') },
    ]);
    await page.waitForSelector('#preview img.graphic');
    await page.waitForSelector('#more[data-render-warnings="1"]');
    await page.click('#more');
    assert.equal(await page.isVisible('#original-pdf'), false);
    await page.click('#render-warnings');
    await dialog.getByRole('button', { name: 'Figure could not load: broken.svg' }).click();
    assert.equal(await page.locator('img.graphic').evaluate((el) => el === document.activeElement), true);
  } finally {
    await browser.close();
  }
});

test('edits that leave every warning as it was do not rebuild the warning list', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
    await serve(page);
    await page.goto('http://texglass.test/index.html');
    await page.waitForSelector('#preview .src-block');
    const doc = (clean, broken) => String.raw`\documentclass{article}
\begin{document}
${clean}

${broken}
\end{document}`;
    const shows = (text) => page.waitForFunction((t) => document.getElementById('preview').textContent.includes(t), text);
    await page.evaluate((text) => window.TeXglassViewer.reshow(text),
      doc('Clean text.', String.raw`Broken $\unknowncommand$.`));
    await page.click('#mode-edit');
    const edit = async (before, after) => {
      await page.locator('#preview .src-block > p', { hasText: before }).click();
      await page.fill('#inline-source', after);
      await page.press('#inline-source', 'Escape');
    };
    await page.waitForSelector('#render-warnings:has-text("1 render warning")');
    // The list's text node is kept as long as the list is not built again.
    await page.evaluate(() => { window.listedText = document.getElementById('render-warnings').firstChild; });
    const rebuilt = () => page.evaluate(() => document.getElementById('render-warnings').firstChild !== window.listedText);

    // An edit away from the warning: nothing to build.
    await edit('Clean text.', 'Clean text, edited.');
    await shows('Clean text, edited.');
    assert.equal(await rebuilt(), false);

    // An edit to the block with the warning: built again.
    await edit('Broken', String.raw`Broken again $\unknowncommand$.`);
    await shows('Broken again');
    assert.equal(await rebuilt(), true);
    assert.equal(await page.textContent('#render-warnings'), '1 render warning');

    // An edit that makes a new warning elsewhere: built again.
    await page.evaluate(() => { window.listedText = document.getElementById('render-warnings').firstChild; });
    await edit('Clean text, edited.', String.raw`Clean text, $\alsounknown$.`);
    await page.waitForSelector('#render-warnings:has-text("2 render warnings")');
    assert.equal(await rebuilt(), true);

    // Fixing both: no warnings left.
    await edit('Clean text,', 'Clean text.');
    await edit('Broken again', 'Fixed.');
    await page.waitForSelector('#render-warnings', { state: 'hidden' });
  } finally {
    await browser.close();
  }
});

test('the More menu scrolls on a short laptop screen and groups file formats under Export as', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 405 } });
    await serve(page);
    await page.goto('http://texglass.test/index.html');
    await page.waitForSelector('#preview h1, #preview h2, #preview .section');
    for (const id of ['save', 'export', 'print']) assert.equal(await page.isVisible('#' + id), false, id + ' is hidden until the menu opens');

    await page.click('#more');
    assert.equal(await page.getAttribute('#more', 'aria-expanded'), 'true');
    const menu = page.locator('#more-menu');
    const bounds = await menu.boundingBox();
    assert.ok(bounds.y + bounds.height <= 397, JSON.stringify(bounds));
    for (const id of ['save', 'more-export-toggle', 'print']) assert.equal(await page.isVisible('#' + id), true, id + ' shows in the menu');
    assert.equal(await page.isVisible('#export'), false, 'the format options start collapsed');
    assert.ok(await menu.evaluate((el) => el.scrollHeight > el.clientHeight));
    await page.mouse.move(bounds.x + 16, bounds.y + bounds.height / 2);
    await page.mouse.wheel(0, 900);
    await page.waitForFunction(() => {
      const el = document.getElementById('more-menu');
      return el.scrollTop > 0 && el.scrollTop + el.clientHeight >= el.scrollHeight - 1;
    });
    const tour = await page.locator('#tour').boundingBox();
    assert.ok(tour.y + tour.height < 405, JSON.stringify(tour));
    assert.equal(await page.evaluate(() => document.scrollingElement.scrollTop), 0, 'scrolling stays inside More');
    await page.setViewportSize({ width: 1100, height: 370 });
    await page.waitForFunction(() => document.getElementById('more-menu').getBoundingClientRect().bottom <= 362);

    // Escape closes it and gives focus back; ArrowDown opens it on the first item.
    await page.keyboard.press('Escape');
    assert.equal(await page.isVisible('#more-menu'), false);
    await page.focus('#more');
    await page.keyboard.press('ArrowDown');
    // (the menu starts with Papers: OAI preprints, then Saved papers)
    assert.equal(await page.evaluate(() => document.activeElement.id), 'preprints');
    await page.keyboard.press('ArrowDown');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'library-open');
    await page.keyboard.press('Escape');
    assert.equal(await page.isVisible('#more-menu'), false);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'more');

    // A click outside closes it (beside the menu, wherever the toolbar puts …).
    await page.click('#more');
    const box = await page.locator('#more-menu').boundingBox();
    await page.mouse.click(box.x + box.width + 40 < 1100 ? box.x + box.width + 40 : box.x - 40, 300);
    assert.equal(await page.isVisible('#more-menu'), false);

    // Keyboard navigation opens the format group and collapses it without closing More.
    await page.click('#more');
    const exportToggle = page.locator('#more-export-toggle');
    await exportToggle.focus();
    await page.keyboard.press('ArrowRight');
    assert.equal(await exportToggle.getAttribute('aria-expanded'), 'true');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'export');
    assert.equal(await page.isVisible('#convert-tex'), false, 'Convert to .tex only applies to TeXmark');
    assert.equal(await page.isVisible('#export-reader'), true);
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'more-export-toggle');
    assert.equal(await exportToggle.getAttribute('aria-expanded'), 'false');
    assert.equal(await page.isVisible('#more-menu'), true);
    await exportToggle.click();
    assert.equal(await exportToggle.getAttribute('aria-expanded'), 'true');
    const [download] = await Promise.all([page.waitForEvent('download'), page.click('#export')]);
    assert.match(download.suggestedFilename(), /\.html$/);
    assert.equal(await page.isVisible('#more-menu'), false);
  } finally {
    await browser.close();
  }
});

test('phone: browse and filter all authorized repositories past the first GitHub page', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 415 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
    await page.addInitScript(() => localStorage.setItem('texglass:coach', 'seen'));
    await serve(page);
    const headers = { ...CORS, 'access-control-allow-headers': 'authorization' };
    const calls = [];
    const repos = Array.from({ length: 124 }, (_, i) => ({
      full_name: 'ada/' + (i === 123 ? 'z-last-manuscript' : 'repo-' + String(i).padStart(3, '0')), private: true, default_branch: 'main',
    }));
    await page.route('https://api.github.com/**', (route) => {
      const req = route.request(), url = new URL(req.url());
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      const json = (data) => route.fulfill({ json: data, headers });
      if (url.pathname === '/user/repos') {
        const p = Number(url.searchParams.get('page'));
        calls.push(p);
        return json(repos.slice((p - 1) * 100, p * 100));
      }
      if (url.pathname === '/repos/ada/z-last-manuscript/branches') return json([{ name: 'main', commit: { sha: 'last' } }]);
      if (url.pathname === '/repos/ada/z-last-manuscript/git/commits/last') return json({ tree: { sha: 'last-tree' } });
      if (url.pathname === '/repos/ada/z-last-manuscript/git/trees/last-tree') return json({ tree: [{ type: 'blob', path: 'paper.tex' }] });
      return route.fulfill({ status: 404, headers });
    });
    await page.goto('http://texglass.test/index.html');
    await page.tap('#open');
    await page.getByRole('button', { name: 'Browse my GitHub repositories' }).tap();
    await page.locator('#github-repo-token').fill('github_pat_mock_long_list');
    await page.getByRole('button', { name: 'Connect', exact: true }).tap();
    const list = page.getByRole('list', { name: 'Repositories' });
    await list.waitFor();
    const rows = list.getByRole('button');
    assert.equal(await rows.count(), 124);
    assert.deepEqual(calls, [1, 2]);
    const rect = await list.boundingBox();
    assert.ok(rect.height > 60 && rect.y + rect.height < 415, 'the scroll region fits the dialog');
    const cdp = await page.context().newCDPSession(page);
    const x = Math.round(rect.x + 80), y = Math.round(rect.y + rect.height - 12);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    for (const dy of [12, 24, 36, 48, 60]) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y - dy }] });
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForFunction(() => document.getElementById('github-repo-list').scrollTop > 20);
    const last = list.getByRole('button', { name: 'ada/z-last-manuscript (private)' });
    await last.focus(); // keyboard users can reach the same off-screen row
    assert.equal(await last.evaluate((el) => el === document.activeElement), true);

    const filter = page.getByRole('searchbox', { name: 'Find a repository' });
    await filter.fill('no-match');
    await page.getByText('No repositories match.', { exact: false }).waitFor();
    assert.equal(await rows.count(), 0);
    await filter.fill('ADA last-manuscript');
    assert.equal(await rows.count(), 1);
    await last.tap();
    await page.getByRole('button', { name: 'paper.tex', exact: true }).waitFor();
    assert.equal(await page.locator('#github-branch-select').inputValue(), '0');
    await page.getByRole('button', { name: 'Change repository', exact: true }).tap();
    assert.equal(await filter.inputValue(), 'ADA last-manuscript');
    assert.equal(await last.evaluate((el) => el === document.activeElement), true);
    await page.getByRole('button', { name: 'Close', exact: true }).tap();
    await cdp.detach();
  } finally {
    await browser.close();
  }
});

test('phone: refresh the exact public GitHub file and keep the current copy on failure or edits', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
    await serve(page);
    const paths = [];
    let revision = 1, unavailable = false;
    await page.route('https://raw.githubusercontent.com/**', (route) => {
      const url = new URL(route.request().url());
      const fresh = url.searchParams.has('texglass_refresh');
      const current = fresh ? revision : 1;
      paths.push([url.pathname, fresh]);
      const reply = (body, status = 200, contentType = 'text/plain') => route.fulfill({ body, status, contentType, headers: CORS });
      if (url.pathname.endsWith('/main.tex')) return reply('\\documentclass{article}\\begin{document}\\section{Same paper}\\input{intro}\\includegraphics{fig.svg}\\end{document}');
      if (url.pathname.endsWith('/intro.tex')) return unavailable ? reply('', 503) : reply('Revision ' + current + ' text.');
      if (url.pathname.endsWith('/fig.svg')) return reply('<svg xmlns="http://www.w3.org/2000/svg" width="' + current + '" height="1"/>', 200, 'image/svg+xml');
      return reply('', 404);
    });
    let listings = 0;
    await page.route('https://api.github.com/**', (route) => {
      listings++;
      return route.fulfill({ status: 404, headers: CORS });
    });
    const viewer = 'https://texglass.test/index.html?gh=';
    const base = 'https://github.com/ada/notes/blob/';
    await page.goto(viewer + encodeURIComponent(base + 'draft/review/chapters/main.tex'));
    const preview = page.locator('#preview');
    await preview.getByText('Revision 1 text.').waitFor();
    await page.waitForFunction(() => document.querySelector('#preview img')?.naturalWidth === 1);
    const pull = async () => {
      await page.tap('#more');
      await page.getByRole('menuitem', { name: 'Refresh from GitHub' }).tap();
    };
    const before = paths.length;
    revision = 2;
    await pull();
    await preview.getByText('Revision 2 text.').waitFor();
    await page.waitForFunction(() => document.querySelector('#preview img')?.naturalWidth === 2);
    assert.equal(listings, 0);
    assert.ok(paths.slice(before).every(([path, fresh]) => fresh && path.startsWith('/ada/notes/draft/review/chapters/')));
    assert.equal(await page.locator('#more-menu').isVisible(), false);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'more');

    unavailable = true;
    await pull();
    await page.locator('#status').getByText(/Could not refresh from GitHub/).waitFor();
    assert.equal(await preview.getByText('Revision 2 text.').count(), 1);

    await page.evaluate(() => window.TeXglassViewer.setMode('edit'));
    await preview.getByText('Revision 2 text.').tap();
    const edit = page.locator('#preview textarea');
    await edit.fill((await edit.inputValue()) + ' Local edits.');
    const requests = paths.length;
    await pull();
    await page.locator('#status').getByText(/Save your TeX edits/).waitFor();
    assert.equal(paths.length, requests);
    assert.match(await page.evaluate(() => window.TeXglassViewer.source()), /Local edits/);

    unavailable = false;
    await page.goto(viewer + encodeURIComponent(base + 'a'.repeat(40) + '/chapters/main.tex'));
    await preview.getByText('Revision 1 text.').waitFor();
    assert.equal(await page.locator('#github-refresh').getAttribute('hidden'), '');
  } finally {
    await browser.close();
  }
});

test('refreshing a known public GitHub branch never falls through to the same URL on a shorter branch', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 800 }, serviceWorkers: 'block' });
    await serve(page);
    let revision = 'first', fail = false, raw = 0;
    const reads = [];
    const first = '1'.repeat(40), second = '2'.repeat(40);
    let resolutions = 0;
    await page.route('https://raw.githubusercontent.com/**', (route) => {
      const match = /^\/ada\/notes\/([a-f0-9]{40}|refs\/heads\/draft\/review)\/(.*)$/.exec(new URL(route.request().url()).pathname);
      if (match) {
        if (match[2] !== 'paper.tex') return route.fulfill({ status: 404, headers: CORS });
        const name = match[1] === first ? 'first' : match[1] === second ? 'second' : match[1].startsWith('refs/') ? 'branch' : 'unexpected';
        reads.push(name);
        return route.fulfill({ body: '\\documentclass{article}\\begin{document}Correct paper, revision ' + name + '.\\end{document}', headers: CORS });
      }
      raw++;
      return route.fulfill({ body: 'The wrong paper from the shorter branch.', headers: CORS });
    });
    await page.route('https://api.github.com/**', (route) => {
      const req = route.request(), url = new URL(req.url());
      const reply = (data, status = 200) => route.fulfill({ json: data, status, headers: CORS });
      // once known to be a branch, it is asked for as heads/draft/review
      if (url.pathname === '/repos/ada/notes/commits/draft%2Freview' || url.pathname === '/repos/ada/notes/commits/heads%2Fdraft%2Freview') {
        resolutions++;
        return fail ? reply({}, 429) : reply({ sha: revision === 'first' ? first : second, commit: { tree: { sha: 'tree' } } });
      }
      // the first open learns that draft/review is a branch
      if (url.pathname === '/repos/ada/notes/git/ref/heads/draft/review') return reply({ object: { sha: revision === 'first' ? first : second } });
      return reply({}, 404);
    });
    await page.goto('http://texglass.test/index.html');
    await page.evaluate(() => {
      const L = window.TeXglassLibrary;
      const row = { key: 'github:ada/notes/paper.tex', title: 'Known branch', gh: 'https://github.com/ada/notes/blob/draft/review/paper.tex', ghRef: 'draft/review', ghPath: 'paper.tex' };
      localStorage.setItem('texglass:library', JSON.stringify(L.addEntry(L.emptyList(), row)));
    });
    await page.click('#more');
    await page.click('#library-open');
    await page.locator('#library-list .preprint-open').click();
    const preview = page.locator('#preview');
    await preview.getByText('Correct paper, revision first.').waitFor();
    await page.waitForFunction(() => /"ghRefKind":"branch"/.test(localStorage.getItem('texglass:library')));
    const refresh = async () => {
      await page.click('#more');
      await page.getByRole('menuitem', { name: 'Refresh from GitHub' }).click();
    };
    revision = 'second';
    await refresh();
    await page.waitForFunction(() => /revision second|wrong paper|Could not refresh/.test(document.querySelector('#preview').textContent + document.querySelector('#status').textContent));
    assert.match(await preview.textContent(), /Correct paper, revision second/);
    assert.deepEqual(reads, ['first', 'second']);
    assert.equal(resolutions, 2);
    assert.equal(raw, 0);
    fail = true;
    await refresh();
    // A rate-limited lookup reads refs/heads/<branch>, which only that branch can spell.
    await preview.getByText('Correct paper, revision branch.').waitFor();
    assert.equal(raw, 0, 'a rate-limited branch lookup does not fall through to an ambiguous raw URL');
    assert.deepEqual(reads, ['first', 'second', 'branch']);
  } finally { await browser.close(); }
});

test('My library’s Sets opens a GitHub paper’s set on the synced branch, not an offline copy of another branch', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await serve(page);
    const sha = '1'.repeat(40);
    await page.route('https://raw.githubusercontent.com/**', (route) => {
      const m = /^\/ada\/notes\/([a-f0-9]{40}|refs\/heads\/draft\/review)\/paper\.tex$/.exec(new URL(route.request().url()).pathname);
      return m ? route.fulfill({ body: '\\documentclass{article}\\newtheorem{theorem}{Theorem}\\begin{document}\\section{One}The draft branch.\\begin{theorem}\\label{x} Pinned.\\end{theorem}\\end{document}', headers: CORS })
        : route.fulfill({ status: 404, headers: CORS });
    });
    await page.route('https://api.github.com/**', (route) => {
      const url = new URL(route.request().url());
      const reply = (data, status = 200) => route.fulfill({ json: data, status, headers: CORS });
      if (/^\/repos\/ada\/notes\/commits\/(heads%2F)?draft%2Freview$/.test(url.pathname)) return reply({ sha, commit: { tree: { sha: 'tree' } } });
      if (url.pathname === '/repos/ada/notes/git/ref/heads/draft/review') return reply({ object: { sha } });
      return reply({}, 404);
    });
    await page.goto('http://texglass.test/index.html');
    await page.waitForSelector('#preview h1, #preview h2, #preview .section');
    const key = 'github:ada/notes/paper.tex';
    // synced: the draft/review branch; on this device: a copy from main, same notes key; one set
    await page.evaluate(async (key) => {
      const L = window.TeXglassLibrary;
      localStorage.setItem('texglass:library', JSON.stringify(L.addEntry(L.emptyList(), { key, title: 'Two branches', gh: 'https://github.com/ada/notes/blob/draft/review/paper.tex', ghRef: 'draft/review', ghPath: 'paper.tex' })));
      localStorage.setItem('texglass:bookmarks-migrated', '1');
      localStorage.setItem('texglass:notes:' + key, JSON.stringify({ paper: key, title: 'Two branches', notes: [], deleted: {}, progress: {}, map: { view: { Exam: { p: { 'label:x': 'self' }, t: '2026-12-01T00:00:00Z' } } } }));
      const db = await L.open();
      await db.put({ key, title: 'Two branches', name: 'paper.tex', source: '\\documentclass{article}\\begin{document}The main branch.\\end{document}', images: {},
        gh: { links: { view: 'https://github.com/ada/notes/blob/main/paper.tex' }, ref: 'main', filePath: 'paper.tex', refKind: 'branch' }, saved: new Date().toISOString() });
    }, key);
    await page.reload();
    await page.waitForSelector('#preview h1, #preview h2, #preview .section');
    await page.click('#more');
    await page.click('#library-open');
    await page.click('#library-tab-sets');
    await page.click('#library-sets .library-set-go[data-set="Exam"]');
    await page.locator('#preview').getByText('The draft branch.').waitFor();
    assert.doesNotMatch(await page.textContent('#preview'), /The main branch/);
    await page.waitForSelector('.side-pins .tg-pins-settitle');
    assert.equal(await page.textContent('.side-pins .tg-pins-settitle'), 'Exam');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('learning a bookmark’s ref kind never overwrites a bookmark another tab retargeted meanwhile', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 800 }, serviceWorkers: 'block' });
    await serve(page);
    const sha = '3'.repeat(40);
    let release;
    const held = new Promise((r) => { release = r; });
    await page.route('https://raw.githubusercontent.com/**', (route) =>
      route.fulfill({ body: '\\documentclass{article}\\begin{document}Review branch text.\\end{document}', headers: CORS }));
    await page.route('https://api.github.com/**', async (route) => {
      const url = new URL(route.request().url());
      const reply = (data, status = 200) => route.fulfill({ json: data, status, headers: CORS });
      if (url.pathname === '/repos/ada/notes/commits/draft%2Freview') {
        await held;
        return reply({ sha, commit: { tree: { sha: 'tree' } } });
      }
      if (url.pathname === '/repos/ada/notes/git/ref/heads/draft/review') return reply({ object: { sha } });
      return reply({}, 404);
    });
    await page.goto('http://texglass.test/index.html');
    const key = 'github:ada/notes/paper.tex';
    await page.evaluate((key) => {
      const L = window.TeXglassLibrary;
      const row = { key, title: 'Moving bookmark', gh: 'https://github.com/ada/notes/blob/draft/review/paper.tex', ghRef: 'draft/review', ghPath: 'paper.tex' };
      localStorage.setItem('texglass:library', JSON.stringify(L.addEntry(L.emptyList(), row)));
    }, key);
    await page.click('#more');
    await page.click('#library-open');
    await page.locator('#library-list .preprint-open').click();
    await page.waitForFunction(() => /Downloading/.test(document.querySelector('#library-message')?.textContent || document.querySelector('#status').textContent));
    // the other tab points the same paper's bookmark at main
    await page.evaluate((key) => {
      const L = window.TeXglassLibrary;
      const list = JSON.parse(localStorage.getItem('texglass:library'));
      const row = { key, title: 'Moving bookmark', gh: 'https://github.com/ada/notes/blob/main/paper.tex', ghRef: 'main', ghPath: 'paper.tex' };
      localStorage.setItem('texglass:library', JSON.stringify(L.addEntry(list, row)));
    }, key);
    release();
    await page.locator('#preview').getByText('Review branch text.').waitFor();
    await page.waitForTimeout(300);
    const entry = await page.evaluate((key) => window.TeXglassLibrary.entries(JSON.parse(localStorage.getItem('texglass:library'))).find((e) => e.key === key), key);
    assert.equal(entry.ghRef, 'main');
    assert.equal(entry.ghRefKind, undefined);
  } finally { await browser.close(); }
});

test('Refresh from GitHub waits while a note is being written, so the draft never loses its passage', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 800 }, serviceWorkers: 'block' });
    await serve(page);
    let revision = 1, reads = 0;
    await page.route('https://raw.githubusercontent.com/**', (route) => {
      reads++;
      return route.fulfill({ body: '\\documentclass{article}\\begin{document}A steady passage to annotate.\n\nRevision ' + revision + ' line.\\end{document}', headers: CORS });
    });
    await page.route('https://api.github.com/**', (route) => route.fulfill({ status: 404, headers: CORS }));
    await page.goto('https://texglass.test/index.html?gh=' + encodeURIComponent('https://github.com/ada/notes/blob/main/paper.tex'));
    const preview = page.locator('#preview');
    await preview.getByText('Revision 1 line.').waitFor();
    await page.evaluate(() => {
      const p = [...document.querySelectorAll('#preview p')].find((el) => el.textContent.includes('steady passage'));
      const r = document.createRange();
      r.selectNodeContents(p);
      getSelection().removeAllRanges();
      getSelection().addRange(r);
      p.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));
    });
    await page.locator('.tg-hlbar-note').click();
    const input = page.locator('.tg-mcard-input');
    await input.fill('Half-written thought');
    const refresh = async () => {
      await page.click('#more');
      await page.getByRole('menuitem', { name: 'Refresh from GitHub' }).click();
    };
    const before = reads;
    revision = 2;
    await refresh();
    await page.locator('#status').getByText('Save or cancel the note you are writing, then refresh.').waitFor();
    assert.equal(reads, before, 'nothing was downloaded');
    assert.equal(await input.inputValue(), 'Half-written thought');
    assert.equal(await preview.getByText('Revision 1 line.').count(), 1);

    // A note started while the download is held is protected as well.
    let release;
    const held = new Promise((r) => { release = r; });
    await page.unroute('https://raw.githubusercontent.com/**');
    await page.route('https://raw.githubusercontent.com/**', async (route) => {
      reads++;
      await held;
      return route.fulfill({ body: '\\documentclass{article}\\begin{document}A steady passage to annotate.\n\nRevision ' + revision + ' line.\\end{document}', headers: CORS });
    });
    await page.locator('.tg-mnote-cancel').click();
    await refresh();
    await page.waitForFunction(() => /Refreshing/.test(document.querySelector('#status').textContent));
    await page.evaluate(() => {
      const p = [...document.querySelectorAll('#preview p')].find((el) => el.textContent.includes('steady passage'));
      const r = document.createRange();
      r.selectNodeContents(p);
      getSelection().removeAllRanges();
      getSelection().addRange(r);
      p.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));
    });
    await page.locator('.tg-hlbar-note').click();
    await input.fill('Started during the download');
    release();
    await page.locator('#status').getByText(/Refresh canceled to keep the note you are writing/).waitFor();
    assert.equal(await input.inputValue(), 'Started during the download');
    assert.equal(await preview.getByText('Revision 1 line.').count(), 1);

    await page.locator('.tg-mnote-save').click();
    await refresh();
    await preview.getByText('Revision 2 line.').waitFor();
    assert.equal(await page.evaluate(() => window.TeXglassViewer.notes()[0].note), 'Started during the download');
  } finally { await browser.close(); }
});
