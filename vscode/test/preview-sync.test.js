'use strict';
// Scroll sync in the extension while you edit (Preview in extension.js), with
// a stand-in for the vscode module: the preview follows the editor after the
// render of the latest edit, and the reader's own preview scrolls still move
// the editor right after an edit.
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');

// --- a minimal vscode module -----------------------------------------------------------
const config = { scrollSync: true, enabled: false }; // (enabled: the reader's LaTeX, off)
const window = { activeTextEditor: null, visibleTextEditors: [] };
const uriOf = (s) => ({ scheme: 'file', fsPath: s.replace(/^file:\/\//, ''), path: s.replace(/^file:\/\//, ''), with: ({ path }) => uriOf('file://' + path), toString: () => s });
const vscode = {
  window,
  workspace: {
    isTrusted: true,
    getConfiguration: () => ({ get: (k, d) => (k in config ? config[k] : d), inspect: () => ({}) }),
  },
  Uri: { parse: uriOf, file: (p) => uriOf('file://' + p), joinPath: (u) => u },
  Range: class { constructor(a, b, c, d) { this.start = { line: a, character: b }; this.end = { line: c, character: d }; } },
  Position: class { constructor(l, c) { this.line = l; this.character = c; } },
  TextEditorRevealType: { AtTop: 'top', InCenterIfOutsideViewport: 'center' },
};
const load = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'vscode') return vscode;
  return load.call(this, request, ...rest);
};
const { Preview } = require('../extension.js');
Module._load = load;

const FILE = 'file:///paper/main.tex';

/** A Preview without a real panel: `render` waits on `release()` for each converter call. */
function makePreview() {
  const p = Object.create(Preview.prototype);
  const sent = [];
  const waiting = [];
  Object.assign(p, {
    ready: true,
    disposed: false,
    uri: uriOf(FILE),
    context: {},
    lastEditorScroll: 0,
    lastPreviewScroll: 0,
    text: 'v0',
    panel: { title: '', webview: { postMessage: (m) => sent.push(m), asWebviewUri: (u) => u } },
    converter: { render: () => new Promise((resolve) => waiting.push(resolve)) },
  });
  // the document is one file; its text is whatever the editor holds now
  p.assembleProject = async () => ({ text: p.text, files: ['/paper/main.tex'], texts: { '/paper/main.tex': p.text }, offsets: [0], map: [], warnings: [] });
  p.fileIndex = (u) => (String(u) === FILE ? 0 : -1);
  p.compareWith = () => null;
  const release = () => waiting.shift()({ result: { blocks: [], toc: [], labels: {}, warnings: [], defs: null } });
  return { p, sent, release, waiting };
}

function editorAt(line) {
  const ed = { document: { uri: uriOf(FILE), lineCount: 1000 }, visibleRanges: [{ start: { line } }], revealed: [], revealRange(r) { this.revealed.push(r.start.line); } };
  window.activeTextEditor = ed;
  window.visibleTextEditors = [ed];
  return ed;
}

const tick = () => new Promise((r) => setTimeout(r, 0));
const scrollTos = (sent) => sent.filter((m) => m.type === 'scroll-to');

test('a render started before a newer edit leaves the follow to that edit\'s render', async () => {
  const { p, sent, release, waiting } = makePreview();
  const ed = editorAt(40);
  // edit A, its render starts and waits in the converter
  p.text = 'A';
  p.edited(uriOf(FILE));
  clearTimeout(p.timer);
  const renderA = p.render();
  await tick();
  await tick();
  assert.equal(waiting.length, 1, 'A is being converted');
  // edit B while A converts; the editor has moved on
  p.text = 'AB';
  ed.visibleRanges = [{ start: { line: 42 } }];
  p.edited(uriOf(FILE));
  clearTimeout(p.timer);
  p.render(); // busy: queued as `again`
  release();
  await renderA;
  assert.equal(scrollTos(sent).length, 0, 'A\'s render does not use up the follow B needs');
  // B's own render (started when A's ended)
  await tick();
  await tick();
  assert.equal(waiting.length, 1, 'B is being converted');
  release();
  await tick();
  await tick();
  const follows = scrollTos(sent);
  assert.equal(follows.length, 1, 'B\'s render follows the editor');
  assert.equal(follows[0].line, 42);
});

test('a render after one edit follows the editor once', async () => {
  const { p, sent, release } = makePreview();
  editorAt(10);
  p.text = 'one';
  p.edited(uriOf(FILE));
  clearTimeout(p.timer);
  const r = p.render();
  await tick();
  await tick();
  release();
  await r;
  assert.deepEqual(scrollTos(sent).map((m) => m.line), [10]);
  // a later render with no new edit (a .bib changed on disk) does not
  p.text = 'one, again';
  const r2 = p.render();
  await tick();
  await tick();
  release();
  await r2;
  assert.equal(scrollTos(sent).length, 1);
});

test('right after an edit, the reader\'s own preview scroll moves the editor, a redraw\'s does not', async () => {
  const { p } = makePreview();
  const ed = editorAt(10);
  p.lastEdit = Date.now() - 600; // edited 600 ms ago
  await p.syncFromPreview(30, 0, false);
  assert.deepEqual(ed.revealed, [], 'a scroll from redrawing does not move the editor');
  await p.syncFromPreview(30, 0, true);
  assert.deepEqual(ed.revealed, [30], 'the reader scrolling does');
  // and the preview does not then pull itself back to the editor after the next render
  p.editSeq = 1;
  p.editedUri = FILE;
  const before = [];
  p.post = (m) => before.push(m);
  p.followEditor(1);
  assert.equal(before.filter((m) => m.type === 'scroll-to').length, 0, 'the reader leads while scrolling the preview');
});

test('the webview tells the reader\'s scrolls from a redraw\'s', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'media', 'preview.js'), 'utf8');
  assert.match(src, /postMessage\(\{ type: 'scroll', line: at\.line, file: at\.file, user: scrollByReader \}\)/);
  assert.match(require('fs').readFileSync(require('path').join(__dirname, '..', 'extension.js'), 'utf8'), /this\.syncFromPreview\(m\.line, m\.file \|\| 0, !!m\.user\)/);
});

const secondPaper = () => uriOf('file:///other/second.tex');
function setupPanel(p) {
  p.context.extensionUri = uriOf('file:///extension');
  p.html = () => '<html></html>';
}

test('switching papers during project assembly never posts the old paper to the new preview', async () => {
  const { p, sent } = makePreview();
  setupPanel(p);
  let releaseFirst;
  p.assembleProject = () => {
    const path = p.uri.path;
    const project = { text: path, files: [path], texts: { [path]: path }, warnings: [] };
    if (path === '/paper/main.tex') return new Promise((resolve) => { releaseFirst = () => resolve(project); });
    return Promise.resolve(project);
  };
  const converted = [];
  p.converter.render = async ({ text }) => {
    converted.push(text);
    return { result: { blocks: [], toc: [], labels: {}, warnings: [], defs: null } };
  };
  const firstRender = p.render();
  p.setDocument(secondPaper());
  p.ready = true; // the replacement webview sent ready
  const secondRender = p.render();
  releaseFirst();
  await Promise.all([firstRender, secondRender]);
  await tick();
  assert.deepEqual(converted, ['/other/second.tex']);
  assert.deepEqual(sent.filter((m) => m.type === 'render').map((m) => m.files), [['second.tex']]);
  assert.equal(p.project.text, '/other/second.tex');
});

test('a paper switch clears comparisons and ignores one still rendering', async () => {
  const { p, release } = makePreview();
  setupPanel(p);
  p.compareBase = { text: 'Previous draft' };
  const comparing = p.startCompare({ text: 'Older draft' }, { old: 'Earlier', new: 'Now' });
  p.setDocument(secondPaper());
  assert.equal(p.compareBase, null, 'the new document is not compared with an unrelated draft');
  release();
  await comparing;
  assert.equal(p.compareBase, null, 'an older compare request cannot restart after switching');
});

function setupNotes(p) {
  setupPanel(p);
  const stored = {};
  p.context.globalState = {
    get: (key, fallback) => key in stored ? stored[key] : fallback,
    update: async (key, value) => { stored[key] = value; },
  };
  p.syncGist = () => {};
  return stored;
}
const sampleNote = { id: 'old', note: 'A note that belongs only to the first paper', anchor: { quote: 'A passage' } };

test('a sidecar read that finishes after switching papers cannot show or store the old notes', async () => {
  const { p, sent } = makePreview();
  const stored = setupNotes(p);
  let releaseRead;
  vscode.workspace.textDocuments = [];
  vscode.workspace.fs = {
    readFile: (uri) => uri.path.endsWith('main.texglass.json')
      ? new Promise((resolve) => { releaseRead = () => resolve(Buffer.from(JSON.stringify([sampleNote]))); })
      : Promise.resolve(Buffer.from('')),
  };
  const pending = p.loadNotes();
  p.setDocument(secondPaper());
  releaseRead();
  await pending;
  assert.equal(p.notesRecord, null);
  assert.equal(p.notesKey, null);
  assert.deepEqual(sent.filter((m) => m.type === 'annotations'), []);
  assert.equal(stored['texglass.notes'], undefined);
});

test('a transient sidecar read error preserves notes; a real file deletion still clears them', async () => {
  const { p, sent } = makePreview();
  setupNotes(p);
  const key = 'tex:main.tex';
  p.notesKey = key;
  p.notesText = JSON.stringify([sampleNote]);
  p.notesRecord = { paper: key, notes: [sampleNote], deleted: {}, progress: {}, map: {} };
  let code = 'Unavailable';
  vscode.workspace.fs = { readFile: async () => { throw Object.assign(new Error(code), { code }); } };
  let written = 0;
  p.writeNotes = async () => { written++; };
  await p.loadNotes();
  assert.deepEqual(p.notesRecord.notes, [sampleNote]);
  assert.deepEqual(sent, []);
  assert.equal(written, 0);

  code = 'FileNotFound';
  await p.loadNotes();
  clearTimeout(p.gistTimer);
  assert.deepEqual(p.notesRecord.notes, []);
  assert.ok(p.notesRecord.deleted.old);
  assert.equal(written, 1);
});

test('a cancelled comparison stays closed when the worker finishes', async () => {
  const { p, release } = makePreview();
  p.render = () => assert.fail('the cancelled comparison must not rerender');
  const comparing = p.startCompare({ text: 'Older draft' }, { old: 'Earlier', new: 'Now' });
  p.stopCompare();
  release();
  await comparing;
  assert.equal(p.compareBase, undefined);
});

test('note math from the previous webview cannot answer a new editor with the same request id', async () => {
  const { p, sent, waiting } = makePreview();
  setupPanel(p);
  const pending = p.renderNote(1, '$x$');
  p.setDocument(secondPaper());
  waiting.shift()({ result: { html: '<p>Old note</p>' } });
  await pending;
  assert.deepEqual(sent.filter((m) => m.type === 'note-html'), []);
  const current = p.renderNote(1, '$y$');
  waiting.shift()({ result: { html: '<p>New note</p>' } });
  await current;
  assert.deepEqual(sent.filter((m) => m.type === 'note-html'), [{ type: 'note-html', id: 1, html: '<p>New note</p>' }]);
});
