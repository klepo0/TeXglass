'use strict';
// Editing a block in place in the preview (Alt+click), on the extension's side:
// the box gets the block's stretch of its .tex, what is typed goes into the
// document with WorkspaceEdits (CRLF files keep CRLF), a block made by
// TeXglass or spanning an \input is refused, and the render tells the webview
// where the edited block is now. Uses a stand-in for the vscode module.
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');
const path = require('path');

// --- a minimal vscode module -----------------------------------------------------------
const infos = [];
const commandCalls = [];
let completionAnswer = null;
const docs = new Map(); // fsPath → fake TextDocument
class Position { constructor(line, character) { this.line = line; this.character = character; } }
class Range { constructor(start, end) { this.start = start; this.end = end; } }
class WorkspaceEdit {
  constructor() { this.edits = []; }
  replace(uri, range, text) { this.edits.push({ uri, range, text }); }
}
const uriOf = (p) => ({ scheme: 'file', fsPath: p, path: p, toString: () => 'file://' + p });

function fakeDoc(p, text, eol) {
  const doc = {
    uri: uriOf(p),
    text,
    eol,
    isDirty: false,
    saved: 0,
    getText(range) {
      if (!range) return doc.text;
      return doc.text.slice(doc.offsetAt(range.start), doc.offsetAt(range.end));
    },
    offsetAt(pos) {
      // positions count characters in the line, as VS Code does (\r\n ends a line)
      const lines = doc.text.split('\n');
      let o = 0;
      for (let l = 0; l < pos.line; l++) o += lines[l].length + 1;
      return o + pos.character;
    },
    positionAt(offset) {
      const before = doc.text.slice(0, offset).split('\n');
      return new Position(before.length - 1, before[before.length - 1].length);
    },
    async save() { doc.isDirty = false; doc.saved++; return true; },
  };
  docs.set(p, doc);
  return doc;
}

const vscode = {
  window: { activeTextEditor: null, visibleTextEditors: [], showInformationMessage: (t) => infos.push(t) },
  workspace: {
    isTrusted: true,
    getConfiguration: () => ({ get: (k, d) => d, inspect: () => ({}) }),
    get textDocuments() { return Array.from(docs.values()); },
    openTextDocument: async (uri) => docs.get(uri.fsPath),
    applyEdit: async (edit) => {
      for (const e of edit.edits) {
        const d = docs.get(e.uri.fsPath);
        d.text = d.text.slice(0, d.offsetAt(e.range.start)) + e.text + d.text.slice(d.offsetAt(e.range.end));
        d.isDirty = true;
      }
      return true;
    },
  },
  commands: { executeCommand: async (...args) => commandCalls.push(args) && completionAnswer },
  Uri: { file: uriOf, parse: (s) => uriOf(s.replace(/^file:\/\//, '')) },
  Position,
  Range,
  WorkspaceEdit,
  EndOfLine: { LF: 1, CRLF: 2 },
  TextEditorRevealType: { AtTop: 'top', InCenterIfOutsideViewport: 'center' },
};
const load = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'vscode') return vscode;
  return load.call(this, request, ...rest);
};
const { Preview } = require('../extension.js');
Module._load = load;
const { assemble } = require('../project.js');

const DIR = path.resolve('/paper');
const MAIN = path.join(DIR, 'main.tex');
const PART = path.join(DIR, 'part.tex');

/** A Preview without a panel, showing `files` (path → text as on disk) assembled. */
function makePreview(files, eol = 1) {
  docs.clear();
  infos.length = 0;
  for (const [p, t] of Object.entries(files)) fakeDoc(p, t, eol);
  const p = Object.create(Preview.prototype);
  const sent = [];
  Object.assign(p, {
    ready: true,
    disposed: false,
    uri: uriOf(MAIN),
    panel: { webview: { postMessage: (m) => sent.push(m) } },
  });
  p.reassemble = () => {
    p.project = assemble(MAIN, (f) => (docs.has(f) ? docs.get(f).text : null));
    return p.project;
  };
  p.reassemble();
  return { p, sent, doc: docs.get(MAIN) };
}

const blockAt = (project, needle) => {
  const s = project.text.indexOf(needle);
  return { s, e: s + needle.length };
};
const settle = () => new Promise((r) => setTimeout(r, 0));

const MAIN_TEXT = '\\documentclass{article}\n\\newcommand{\\R}{\\mathbb{R}}\n\\begin{document}\nA first paragraph\nover two lines.\n\nSecond one with $x \\in \\R$.\n\\label{eq:one}\n\n\\input{part}\n\\end{document}\n';

test('the box gets the block\'s source and typing writes it into the document', async () => {
  const { p, sent, doc } = makePreview({ [MAIN]: MAIN_TEXT, [PART]: 'From the part.\n' });
  await p.openInPlace({ ...blockAt(p.project, 'Second one with $x \\in \\R$.'), head: 'one', tail: '', fraction: 0.2 });
  const box = sent.find((m) => m.type === 'edit-source');
  assert.ok(box, 'the box opened');
  assert.equal(box.text, 'Second one with $x \\in \\R$.');
  assert.equal(box.caret, 'Second one'.length);
  assert.match(box.where, /main\.tex, line 7/);
  assert.match(box.context, /\\newcommand\{\\R\}/);
  assert.match(box.context, /\\label\{eq:one\}/);

  p.changeInPlace({ id: box.id, text: 'Second one with $y \\in \\R$.' });
  p.changeInPlace({ id: box.id, text: 'Second one, now with $y \\in \\R$ and more.' });
  for (let k = 0; k < 5; k++) await settle();
  assert.equal(doc.text, MAIN_TEXT.replace('Second one with $x \\in \\R$.', 'Second one, now with $y \\in \\R$ and more.'));
  assert.ok(doc.isDirty);

  // the render after the edit says where the edited block is now
  const project = p.reassemble();
  assert.deepEqual(p.inPlaceRange(project), { id: box.id, ...blockAt(project, 'Second one, now with $y \\in \\R$ and more.') });

  await p.saveInPlace(p.inPlace);
  assert.equal(doc.saved, 1);
});

test('a CRLF file keeps its line endings', async () => {
  const crlf = MAIN_TEXT.replace(/\n/g, '\r\n');
  const { p, sent, doc } = makePreview({ [MAIN]: crlf, [PART]: 'From the part.\r\n' }, vscode.EndOfLine.CRLF);
  await p.openInPlace({ ...blockAt(p.project, 'A first paragraph\nover two lines.'), fraction: 0 });
  const box = sent.find((m) => m.type === 'edit-source');
  assert.equal(box.text, 'A first paragraph\nover two lines.');
  p.changeInPlace({ id: box.id, text: 'A first paragraph\nover three\nlines.' });
  for (let k = 0; k < 5; k++) await settle();
  assert.equal(doc.text, crlf.replace('A first paragraph\r\nover two lines.', 'A first paragraph\r\nover three\r\nlines.'));
  p.changeInPlace({ id: box.id, text: 'Short.' });
  for (let k = 0; k < 5; k++) await settle();
  assert.equal(doc.text, crlf.replace('A first paragraph\r\nover two lines.', 'Short.'));
});

test('a block from an \\input file is edited in that file', async () => {
  const { p, sent } = makePreview({ [MAIN]: MAIN_TEXT, [PART]: 'From the part.\n' });
  await p.openInPlace({ ...blockAt(p.project, 'From the part.'), fraction: 1 });
  const box = sent.find((m) => m.type === 'edit-source');
  assert.match(box.where, /part\.tex, line 1/);
  p.changeInPlace({ id: box.id, text: 'From the edited part.' });
  for (let k = 0; k < 5; k++) await settle();
  assert.equal(docs.get(PART).text, 'From the edited part.\n');
  assert.equal(docs.get(MAIN).text, MAIN_TEXT);
});

test('a range across an \\input is refused, and typing over the block in the editor closes the box', async () => {
  const { p, sent, doc } = makePreview({ [MAIN]: MAIN_TEXT, [PART]: 'From the part.\n' });
  const s = p.project.text.indexOf('Second');
  await p.openInPlace({ s, e: p.project.text.indexOf('part.') + 5 });
  assert.equal(sent.filter((m) => m.type === 'edit-source').length, 0);
  assert.equal(infos.length, 1);

  await p.openInPlace({ ...blockAt(p.project, 'A first paragraph\nover two lines.') });
  const box = sent.find((m) => m.type === 'edit-source');
  doc.text = doc.text.replace('first paragraph', 'paragraph typed in the editor');
  p.changeInPlace({ id: box.id, text: 'Something else.' });
  for (let k = 0; k < 5; k++) await settle();
  assert.ok(sent.some((m) => m.type === 'edit-end' && m.id === box.id));
  assert.equal(p.inPlace, null);
  assert.match(doc.text, /paragraph typed in the editor/);
});

test('opening the next block writes the last text of the one before first', async () => {
  const { p, sent, doc } = makePreview({ [MAIN]: MAIN_TEXT, [PART]: 'From the part.\n' });
  await p.openInPlace({ ...blockAt(p.project, 'A first paragraph\nover two lines.') });
  const first = sent.find((m) => m.type === 'edit-source');
  p.changeInPlace({ id: first.id, text: 'Changed first.' });
  p.changeInPlace({ id: first.id, text: 'Changed first, again.' });
  // the webview sends the next block's offsets as they were in its last render
  p.reassemble();
  await p.openInPlace({ ...blockAt(p.project, 'Second one with $x \\in \\R$.') });
  assert.match(doc.text, /Changed first, again\./);
  const second = sent.filter((m) => m.type === 'edit-source')[1];
  assert.equal(second.text, 'Second one with $x \\in \\R$.');
  assert.notEqual(second.id, first.id);
});

test('VS Code\'s suggestions are asked for at the box\'s caret in the file', async () => {
  const { p, sent, doc } = makePreview({ [MAIN]: MAIN_TEXT, [PART]: 'From the part.\n' });
  await p.openInPlace({ ...blockAt(p.project, 'Second one with $x \\in \\R$.') });
  const box = sent.find((m) => m.type === 'edit-source');
  const typed = 'Second one with $x \\in \\R$. See \\cite{eu';
  const line = MAIN_TEXT.split('\n').findIndex((l) => l.startsWith('Second one'));
  completionAnswer = {
    items: [
      { label: 'euler1748', detail: 'Introductio in analysin infinitorum', range: new Range(new Position(line, typed.length - 2), new Position(line, typed.length)) },
      { label: { label: '\\eqref', description: 'amsmath' }, insertText: { value: '\\eqref{${1:key}}' } },
    ],
  };
  p.changeInPlace({ id: box.id, text: typed });
  await p.completeInPlace({ id: box.id, req: 3, text: typed, pos: typed.length });
  assert.match(doc.text, /See \\cite\{eu\n/, 'the text is written before VS Code is asked');
  const [cmd, uri, pos] = commandCalls[commandCalls.length - 1];
  assert.equal(cmd, 'vscode.executeCompletionItemProvider');
  assert.equal(uri.fsPath, MAIN);
  assert.deepEqual([pos.line, pos.character], [line, typed.length]);
  const answer = sent.find((m) => m.type === 'edit-completions');
  assert.equal(answer.req, 3);
  assert.equal(answer.from, typed.length - 2);
  assert.deepEqual(answer.list.map((it) => [it.name, it.body, it.detail]), [
    ['euler1748', 'euler1748$0', 'Introductio in analysin infinitorum'],
    ['\\eqref', '\\eqref{${1:key}}$0', 'amsmath'],
  ]);
  // an old request (the box moved on) gets nothing
  await p.completeInPlace({ id: box.id, req: 4, text: 'stale', pos: 2 });
  assert.deepEqual(sent.filter((m) => m.type === 'edit-completions')[1].list, []);
});
