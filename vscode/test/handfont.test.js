'use strict';
// The handwritten notes look in the reader's own handwriting (texglass.notes.handwriting
// "mine"): the font the web viewer's font maker made, read from the notes gist
// (texglass-handfont.json) or picked as a font file, reaches the preview as CSS
// with the font inside. The gist is played by a fake api.github.com; the webview
// runs in Chromium with a stand-in for the VS Code API (skipped without Playwright).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

let playwright = null;
try { playwright = require('playwright'); } catch (e) { /* not installed */ }

const root = path.join(__dirname, '..');
require(path.join(root, 'scripts', 'copy-shared.js'));
const H = require('../shared/handfont.js');
const S = require('../shared/notes-sync.js');

const files = new Map(); // a stand-in for vscode.workspace.fs
const settings = {}; // texglass.* settings the tests set
const vscode = {
  window: { setStatusBarMessage() {}, showWarningMessage() {}, showInformationMessage: async () => undefined },
  workspace: {
    isTrusted: true,
    getConfiguration: () => ({ get: (k, d) => (k in settings ? settings[k] : d), inspect: () => ({}) }),
    fs: {
      readFile: async (u) => { if (!files.has(u.path)) throw new Error('no file'); return files.get(u.path); },
      writeFile: async (u, b) => { files.set(u.path, b); },
    },
  },
  authentication: { getSession: async () => ({ accessToken: 't0k' }) },
  Uri: { parse: (s) => ({ path: s }), file: (s) => ({ path: s }), joinPath: (u, ...p) => ({ path: [u.path, ...p].join('/') }) },
  Range: class {}, Position: class {}, Selection: class {}, ThemeColor: class {},
  TextEditorRevealType: {},
};
const load = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'vscode') return vscode;
  return load.call(this, request, ...rest);
};
const { myHandFont, fetchMyHand, Preview } = require('../extension.js');
Module._load = load;

function context(state = {}) {
  const kept = new Map(Object.entries(state));
  return {
    globalStorageUri: { path: '/storage' },
    globalState: { get: (k, d) => (kept.has(k) ? kept.get(k) : d), update: async (k, v) => { if (v === undefined) kept.delete(k); else kept.set(k, v); } },
    secrets: { get: async () => undefined },
    kept,
  };
}

/** A fake api.github.com with one account's gists (as in test/notes-sync.test.js). */
function fakeGitHub(token) {
  const gists = new Map();
  let n = 0;
  const calls = [];
  const reply = (status, body) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
  async function fetch(url, init) {
    const method = (init && init.method) || 'GET';
    calls.push(method + ' ' + url.replace('https://api.github.com', ''));
    if (init.headers.Authorization !== 'Bearer ' + token) return reply(401, {});
    const u = new URL(url);
    const body = init.body ? JSON.parse(init.body) : null;
    if (u.pathname === '/gists' && method === 'GET') return reply(200, [...gists.values()].map((g) => ({ id: g.id, public: false, files: Object.fromEntries(Object.keys(g.files).map((f) => [f, {}])) })));
    if (u.pathname === '/gists' && method === 'POST') {
      const g = { id: 'g' + ++n, public: false, files: {} };
      for (const [f, v] of Object.entries(body.files)) g.files[f] = { content: v.content };
      gists.set(g.id, g);
      return reply(201, g);
    }
    const m = /^\/gists\/(\w+)$/.exec(u.pathname);
    const g = m && gists.get(m[1]);
    if (!g) return reply(404, {});
    if (method === 'GET') return reply(200, g);
    if (method === 'PATCH') {
      for (const [f, v] of Object.entries(body.files)) g.files[f] = { content: v.content };
      return reply(200, g);
    }
    return reply(405, {});
  }
  return { fetch, gists, calls };
}

const T = (d) => new Date(Date.now() - (10 - d) * 86400000).toISOString();
// made-up strokes: an "a"-ish loop, an "l", and a ≠ (two bars and a slash)
const FONT = {
  name: 'Test hand', weight: 'regular', st: T(1),
  glyphs: {
    a: [[400, 520, 300, 500, 260, 640, 330, 790, 420, 700, 430, 520, 440, 800]],
    l: [[300, 100, 300, 800]],
    '≠': [[200, 450, 600, 450], [200, 600, 600, 600], [500, 350, 300, 700]],
  },
  t: { a: T(1), l: T(1), '≠': T(1) }, gone: {},
};

test('no font yet: nothing to put in the preview', async () => {
  assert.equal(await myHandFont(context()), null);
});

test('the font from the notes gist: read only, built into a .ttf inside CSS, kept until the gist changes', async () => {
  const gh = fakeGitHub('t0k');
  const realFetch = globalThis.fetch;
  globalThis.fetch = gh.fetch;
  try {
    // the web viewer syncs the font, with "Also sync my handwriting font" ticked
    const web = S.gist('t0k', { fetch: gh.fetch });
    await web.sync(H.SYNC_KEY, H.toRecord(FONT), { privateOnly: true, file: S.HANDFONT_FILE });
    assert.ok(gh.gists.get(web.id()).files[S.HANDFONT_FILE]);

    const off = context();
    assert.equal(await fetchMyHand(off), 'off', 'notes sync off: GitHub is not asked');

    const c = context({ 'texglass.gistSync': true, 'texglass.gistId': web.id() });
    const writes = () => gh.calls.filter((x) => !x.startsWith('GET')).length;
    const before = writes();
    assert.equal(await fetchMyHand(c), 'changed');
    assert.equal(writes(), before, 'VS Code never writes the font file');
    assert.deepEqual(Object.keys(c.kept.get('texglass.handFont').glyphs).sort(), ['a', 'l', '≠']);
    assert.equal(await fetchMyHand(c), 'same');

    const f = await myHandFont(c);
    assert.match(f.css, /font-family: "TeXglass My Hand"/);
    const b64 = /url\(data:font\/ttf;base64,([A-Za-z0-9+/=]+)\)/.exec(f.css)[1];
    const bytes = Buffer.from(b64, 'base64');
    assert.deepEqual([...bytes.subarray(0, 4)], [0, 1, 0, 0], 'a TrueType font');
    assert.deepEqual(bytes, Buffer.from(H.buildFont({ ...FONT, name: H.FAMILY })), 'the same font the web viewer builds');
    assert.equal(f.has, '≠', 'whole ≠ written, ∉ not');
    assert.equal(await myHandFont(c), f, 'built once');

    // a letter cleared in the web viewer goes here too
    const later = H.mergeFonts(FONT, { gone: { l: T(5) } });
    await web.sync(H.SYNC_KEY, H.toRecord(later), { privateOnly: true, file: S.HANDFONT_FILE });
    assert.equal(await fetchMyHand(c), 'changed');
    assert.deepEqual(Object.keys(c.kept.get('texglass.handFont').glyphs).sort(), ['a', '≠']);
    assert.notEqual((await myHandFont(c)).id, f.id);

    // every character cleared on the web (Clear all): the record stays, with only deletions,
    // and VS Code drops the old font too
    const cleared = H.mergeFonts(later, { gone: { a: T(6), '≠': T(6) } });
    assert.deepEqual(cleared.glyphs, {});
    await web.sync(H.SYNC_KEY, H.toRecord(cleared), { privateOnly: true, file: S.HANDFONT_FILE });
    assert.equal(await fetchMyHand(c), 'changed');
    assert.deepEqual(c.kept.get('texglass.handFont').glyphs, {});
    assert.equal(await myHandFont(c), null, 'no font left to draw with');
    assert.equal(await fetchMyHand(c), 'same');

    // a gist without the font: nothing found, nothing kept is wiped
    const empty = fakeGitHub('t0k');
    globalThis.fetch = empty.fetch;
    await S.gist('t0k', { fetch: empty.fetch }).sync('arxiv:1', S.empty('arxiv:1'));
    assert.equal(await fetchMyHand(context({ 'texglass.gistSync': true })), 'none');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('a font file the reader picked wins over the synced font', async () => {
  const ttf = H.buildFont({ ...FONT, name: 'Picked' });
  files.set('/storage/my-handwriting.woff2', ttf);
  const c = context({ 'texglass.handFont': FONT, 'texglass.handFontFile': { ext: 'woff2', name: 'mine.woff2', stamp: 1 } });
  const f = await myHandFont(c);
  assert.match(f.css, /url\(data:font\/woff2;base64,/);
  assert.equal(f.has, '', 'which characters a picked font has whole is not known');
  // the file is gone (deleted by hand): no font rather than a broken one
  files.delete('/storage/my-handwriting.woff2');
  assert.equal(await myHandFont(context({ 'texglass.handFontFile': { ext: 'woff2', name: 'x', stamp: 2 } })), null);
});

test('an ordinary background notes sync also brings a changed font (at most once a minute)', async (t) => {
  const gh = fakeGitHub('t0k');
  const realFetch = globalThis.fetch;
  globalThis.fetch = gh.fetch;
  Object.assign(settings, { previewStyle: 'handwritten', 'notes.handwriting': 'mine' });
  try {
    const web = S.gist('t0k', { fetch: gh.fetch });
    await web.sync(H.SYNC_KEY, H.toRecord(FONT), { privateOnly: true, file: S.HANDFONT_FILE });
    const c = context({ 'texglass.gistSync': true, 'texglass.gistId': web.id() });
    // a preview whose paper's notes sync after an edit (Preview.syncGist), past the last font read
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 120000 });
    const p = Object.create(Preview.prototype);
    p.context = c;
    p.paperKey = async () => 'tex:paper.tex';
    p.takeNotes = async () => {};
    await p.syncGist(false, { work: Promise.resolve(), record: S.empty('tex:paper.tex') });
    for (let i = 0; i < 100 && !c.kept.get('texglass.handFont'); i++) await new Promise((r) => setImmediate(r));
    assert.deepEqual(Object.keys(c.kept.get('texglass.handFont').glyphs).sort(), ['a', 'l', '≠']);
  } finally {
    globalThis.fetch = realFetch;
    for (const k of Object.keys(settings)) delete settings[k];
  }
});

/** The webview page from extension.js html(), with file:// URLs and a recording acquireVsCodeApi. */
function webviewPage() {
  const ext = fs.readFileSync(path.join(root, 'extension.js'), 'utf8');
  let html = ext.slice(ext.indexOf('return `<!doctype html>') + 8);
  html = html.slice(0, html.indexOf('</html>`') + 7);
  const file = (args) => 'file://' + path.join(root, ...args.split(',').map((s) => s.trim().replace(/^'|'$/g, '')));
  const look = { look: 'notes', paper: 'grid', hand: 'mine', handMath: 'on', ink: 'ballpoint', inkTexture: 'off', contrast: 'standard' };
  html = html
    .replace(/\$\{res\(([^)]*)\)\}/g, (_, a) => file(a))
    .replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, '')
    .replace(/\$\{INK_FILTERS\}/, '')
    .replace(/\$\{nonce\}/g, 'n')
    .replace(/\$\{look\.(\w+)\}/g, (_, k) => look[k])
    .replace(/<body[^>]*>/, '<body><script>window.__sent=[];window.acquireVsCodeApi=()=>({postMessage:(m)=>window.__sent.push(m),getState:()=>window.__state,setState:(s)=>{window.__state=s;}});</script>');
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tg-hand-')), 'preview.html');
  fs.writeFileSync(out, html);
  return out;
}

test('the preview writes the paper in the reader\'s handwriting once the font arrives', { skip: !playwright && 'Playwright not installed' }, async (t) => {
  let browser = null;
  for (const options of [{}, ...(process.env.CHROMIUM_PATH ? [{ executablePath: process.env.CHROMIUM_PATH }] : [])]) {
    try { browser = await playwright.chromium.launch(options); break; } catch (e) { /* the next */ }
  }
  if (!browser) { t.skip('no browser'); return; }
  try {
    const page = await browser.newPage();
    await page.goto('file://' + webviewPage());
    const { convert } = require('../convert.js');
    const r = convert({ text: '\\documentclass{article}\n\\begin{document}\nall lal $a \\ne l$\n\\end{document}\n' });
    const post = (m) => page.evaluate((msg) => window.postMessage(msg, '*'), m);
    await post({ type: 'render', blocks: r.blocks, lines: r.blocks.map(() => [0, 0, 0]), toc: r.toc, labels: r.labels, warnings: r.warnings, defs: r.defs, files: ['paper.tex'] });
    await page.waitForSelector('#preview p');
    const f = await myHandFont(context({ 'texglass.handFont': FONT }));
    await post({ type: 'my-hand', css: f.css, has: f.has });
    await page.waitForFunction(() => document.fonts.check('16px "TeXglass My Hand"', 'al'));
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('DOM.enable'); await cdp.send('CSS.enable');
    const { root: doc } = await cdp.send('DOM.getDocument');
    const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: doc.nodeId, selector: '#preview p' });
    const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId });
    assert.ok(fonts.some((x) => x.familyName === 'TeXglass My Hand'), 'the text is drawn with the reader\'s font: ' + JSON.stringify(fonts));
    assert.equal(await page.evaluate(() => document.documentElement.dataset.handHas), '≠');
    // another hand chosen: the font is taken out
    await post({ type: 'my-hand', css: '', has: '' });
    assert.equal(await page.evaluate(() => !!document.getElementById('tg-my-hand') || 'handHas' in document.documentElement.dataset), false);
  } finally {
    await browser.close();
  }
});
