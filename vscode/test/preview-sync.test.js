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

function setupNotes(p, stubGist = true) {
  setupPanel(p);
  const stored = {};
  p.context.globalState = {
    get: (key, fallback) => key in stored ? stored[key] : fallback,
    update: async (key, value) => { stored[key] = value; },
  };
  if (stubGist) p.syncGist = () => {};
  vscode.workspace.textDocuments = [];
  vscode.window.showWarningMessage = async () => undefined;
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
  await tick();
  p.setDocument(secondPaper());
  releaseRead();
  await pending;
  assert.equal(p.notesRecord, null);
  assert.equal(p.noteSession().key, null);
  assert.deepEqual(sent.filter((m) => m.type === 'annotations'), []);
  assert.equal(stored['texglass.notes'], undefined);
});

test('a transient sidecar read error preserves notes; a real file deletion still clears them', async () => {
  const { p, sent } = makePreview();
  setupNotes(p);
  const key = 'tex:main.tex';
  const state = p.noteSession();
  state.key = key;
  state.text = JSON.stringify([sampleNote]);
  state.record = { paper: key, notes: [sampleNote], deleted: {}, progress: {}, map: {} };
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
  clearTimeout(state.gistTimer);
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

test('a cold note save and pending progress write stay with their original paper', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { p } = makePreview();
  const stored = setupNotes(p);
  let resume;
  const reads = [];
  const writes = new Map();
  vscode.workspace.fs = {
    readFile: (uri) => {
      reads.push(uri.path);
      if (uri.path === '/paper/main.tex') return new Promise((resolve) => { resume = resolve; });
      if (uri.path === '/paper/main.texglass.json') return Promise.resolve(Buffer.from(JSON.stringify([{ ...sampleNote, id: 'unseen' }])));
      if (uri.path.endsWith('.texglass.json')) return Promise.reject(Object.assign(new Error('Missing'), { code: 'FileNotFound' }));
      return Promise.resolve(Buffer.from(''));
    },
    writeFile: async (uri, bytes) => { writes.set(uri.path, JSON.parse(new TextDecoder().decode(bytes))); },
  };
  const first = p.noteSession();
  const saving = p.saveNotes([sampleNote]);
  const progress = p.saveProgress({ lemma: { s: 'read', t: '2026-01-01T00:00:00.000Z' } });
  await Promise.resolve();
  assert.equal(typeof resume, 'function');
  const retired = p.documentVersion ?? 0;
  p.setDocument(secondPaper());
  const second = p.noteSession();
  await p.saveNotes([{ ...sampleNote, id: 'second', note: 'This belongs to the second paper' }]);
  p.onMessage({ type: 'annotations', documentVersion: retired, list: [sampleNote] });
  resume(Buffer.from(''));
  await Promise.all([saving, progress]);
  await second.work;
  assert.deepEqual(reads, ['/paper/main.tex', '/other/second.tex', '/other/second.texglass.json', '/paper/main.texglass.json']);
  assert.deepEqual(writes.get('/paper/main.texglass.json').notes.map((n) => n.id), ['old', 'unseen']);
  assert.equal(writes.get('/paper/main.texglass.json').progress.lemma.s, 'read');
  assert.deepEqual(writes.get('/other/second.texglass.json').notes.map((n) => n.id), ['second']);
  assert.deepEqual(stored['texglass.notes']['tex:main.tex'].notes.map((n) => n.id), ['old', 'unseen']);
  assert.deepEqual(stored['texglass.notes']['tex:second.tex'].notes.map((n) => n.id), ['second']);
  assert.notEqual(first, second);
});

test('switching before the Gist debounce still syncs the paper that was saved', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { p, sent } = makePreview();
  const stored = setupNotes(p, false);
  stored['texglass.gistSync'] = true;
  vscode.authentication = { getSession: async () => ({ accessToken: 'mock-test-token' }) };
  const NotesSync = require('../shared/notes-sync.js');
  const calls = [];
  t.mock.method(NotesSync, 'gist', () => ({
    sync: async (key, record) => {
      calls.push([key, record.notes.map((n) => n.id)]);
      return NotesSync.merge(record, { notes: [{ ...sampleNote, id: 'from-gist', note: 'Only on the first paper' }] });
    },
    id: () => 'fixture', turnedOff: () => false, encrypted: () => false,
  }));
  vscode.workspace.fs = { readFile: async () => Buffer.from(''), writeFile: async () => {} };
  const first = p.noteSession();
  await p.saveNotes([sampleNote]);
  p.setDocument(secondPaper());
  p.ready = true;
  t.mock.timers.tick(2499);
  assert.deepEqual(calls, []);
  t.mock.timers.tick(1);
  await p.gistSyncing;
  assert.deepEqual(calls, [['tex:main.tex', ['old']]]);
  assert.deepEqual(first.record.notes.map((n) => n.id), ['old', 'from-gist']);
  assert.equal(p.notesRecord, null);
  assert.deepEqual(sent.filter((m) => m.type === 'annotations'), []);
});

for (const bad of ['unreadable', 'malformed', 'empty']) test(bad + ' sidecar shows cached notes, offers Retry, and later merges the readable file', async () => {
  const { p, sent } = makePreview();
  const stored = setupNotes(p);
  stored['texglass.notes'] = { 'tex:main.tex': { notes: [sampleNote] } };
  const onDisk = { ...sampleNote, id: 'disk', note: 'Stored only in the sidecar' };
  let readable = false;
  let clickRetry;
  const writes = [];
  vscode.window.showWarningMessage = (message, action) => {
    assert.match(message, /Showing any cached notes/);
    assert.equal(action, 'Retry');
    return new Promise((resolve) => { clickRetry = () => resolve('Retry'); });
  };
  vscode.workspace.fs = {
    readFile: async (uri) => {
      if (!uri.path.endsWith('.json')) return Buffer.from('');
      if (!readable) {
        if (bad === 'unreadable') throw Object.assign(new Error('Offline'), { code: 'Unavailable' });
        return Buffer.from(bad === 'malformed' ? '{"notes":[' : '');
      }
      return Buffer.from(JSON.stringify([onDisk]));
    },
    writeFile: async (uri, bytes) => { writes.push(JSON.parse(new TextDecoder().decode(bytes))); },
  };
  await p.loadNotes();
  const state = p.noteSession();
  assert.deepEqual(sent.find((m) => m.type === 'annotations').list.map((n) => n.id), ['old']);
  await p.saveNotes([{ ...sampleNote, note: 'Edited the cached note' }]);
  clearTimeout(state.gistTimer);
  assert.deepEqual(writes, [], 'do not replace an unreadable sidecar');
  readable = true;
  const warning = state.warning;
  clickRetry();
  await warning;
  assert.deepEqual(p.notesRecord.notes.map((n) => n.id), ['disk', 'old']);
  assert.equal(writes[0].notes.find((n) => n.id === 'old').note, 'Edited the cached note');
  assert.equal(state.unavailable, false);
});

test('the editor\'s selection goes to the preview as line ranges, once per change', () => {
  const { p, sent } = makePreview();
  const sel = (a, b, c, d) => ({ start: { line: a, character: b }, end: { line: c, character: d }, isEmpty: a === c && b === d });
  const ed = (selections, uri = FILE) => ({ document: { uri: uriOf(uri) }, selections });
  const ranges = () => sent.filter((m) => m.type === 'selection').map((m) => m.ranges);
  p.showSelection(ed([sel(3, 2, 5, 4)]));
  p.showSelection(ed([sel(3, 2, 5, 4)])); // the same lines: nothing new to send
  p.showSelection(ed([sel(3, 0, 6, 0)])); // whole lines 3–5 end at the start of line 6
  p.showSelection(ed([sel(8, 1, 8, 1), sel(9, 0, 9, 3)])); // only the cursor with text selected counts
  p.showSelection(ed([sel(8, 1, 8, 1)])); // just a cursor: no box
  p.showSelection(ed([sel(1, 0, 2, 0)], 'file:///other.tex')); // not this document: no box either
  assert.deepEqual(ranges(), [
    [{ file: 0, from: 3, to: 5 }], // (sent once for both selections ending on lines 3–5)
    [{ file: 0, from: 9, to: 9 }],
    [], // (the cursor alone, then the other file: one message)
  ]);
});

const { multiRanges } = require('./fixtures/multifile.js');

test('a block made from two files has its lines in each, and still scrolls to the main file', () => {
  const { project, blocks, ranges } = multiRanges();
  const part = project.files.findIndex((f) => f.endsWith('part.tex'));
  const thm = project.files.findIndex((f) => f.endsWith('thm.tex'));
  const at = (re) => blocks.findIndex((h) => re.test(h));
  const para = ranges[at(/from the included file/)];
  assert.deepEqual(para.slice(0, 3), [4, 4, 0], 'scrolling uses the main file\'s line');
  assert.ok(para[3].some(([from, to, file]) => file === part && from === 0 && to === 0), 'and its line in part.tex is there too');
  assert.ok(para[3].some(([, , file]) => file === 0));
  const theorem = ranges[at(/with a spoke/)];
  assert.ok(theorem[3] && theorem[3].some(([from, , file]) => file === thm && from === 0), 'the theorem has its line in thm.tex');
  // blocks of one file only carry no extra list
  assert.equal(ranges[at(/First paragraph/)].length, 3);
});
