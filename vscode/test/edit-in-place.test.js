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
    version: 1,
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

let current = null; // the Preview under test, told of every change as VS Code would
/** Change [from, to) of a document's raw text, as typing in the editor would. */
function change(d, from, to, text) {
  d.text = d.text.slice(0, from) + text + d.text.slice(to);
  d.isDirty = true;
  d.version++;
  if (current) current.edited(d.uri, [{ rangeOffset: from, rangeLength: to - from, text }], d.version);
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
        change(d, d.offsetAt(e.range.start), d.offsetAt(e.range.end), e.text);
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
  p.update = () => {};
  // a render: the preview now shows the files as they are
  p.reassemble = () => {
    p.project = assemble(MAIN, (f) => (docs.has(f) ? docs.get(f).text : null));
    p.renderedChanges(p.changeSeq || 0);
    return p.project;
  };
  current = p;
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
  const k = doc.text.indexOf('first paragraph');
  change(doc, k, k + 'first paragraph'.length, 'paragraph typed in the editor');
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
    ['euler1748', 'euler1748', 'Introductio in analysin infinitorum'], // plain text: no snippet
    ['\\eqref', '\\eqref{${1:key}}$0', 'amsmath'],
  ]);
  // an old request (the box moved on) gets nothing
  await p.completeInPlace({ id: box.id, req: 4, text: 'stale', pos: 2 });
  assert.deepEqual(sent.filter((m) => m.type === 'edit-completions')[1].list, []);
});

test('a block that changed in the editor since the render is refused, not guessed (two equal paragraphs)', async () => {
  const twin = 'The same words twice.';
  const text = `\\begin{document}\n${twin}\n\n${twin}\n\nEnd.\n\\end{document}\n`;
  const { p, sent, doc } = makePreview({ [MAIN]: text });
  const s = p.project.text.indexOf(twin);
  // the reader changes the first copy in the editor; the preview still shows the old one
  change(doc, doc.text.indexOf(twin), doc.text.indexOf(twin) + 3, 'Now');
  await p.openInPlace({ s, e: s + twin.length });
  assert.equal(sent.filter((m) => m.type === 'edit-source').length, 0, 'no box on the second copy');
  assert.equal(infos.length, 1);
  // or deletes it
  const { p: p2, sent: sent2, doc: doc2 } = makePreview({ [MAIN]: text });
  const s2 = p2.project.text.indexOf(twin);
  change(doc2, doc2.text.indexOf(twin), doc2.text.indexOf(twin) + twin.length + 2, '');
  await p2.openInPlace({ s: s2, e: s2 + twin.length });
  assert.equal(sent2.filter((m) => m.type === 'edit-source').length, 0);
  // the second copy, with the first changed above it, still opens where it is now
  const { p: p3, sent: sent3, doc: doc3 } = makePreview({ [MAIN]: text });
  const second = p3.project.text.indexOf(twin, p3.project.text.indexOf(twin) + 1);
  change(doc3, doc3.text.indexOf(twin), doc3.text.indexOf(twin) + 3, 'A changed');
  await p3.openInPlace({ s: second, e: second + twin.length });
  const box = sent3.find((m) => m.type === 'edit-source');
  assert.equal(box.text, twin);
  p3.changeInPlace({ id: box.id, text: 'Edited second.' });
  for (let k = 0; k < 5; k++) await settle();
  assert.equal(doc3.text, `\\begin{document}\nA changed same words twice.\n\nEdited second.\n\nEnd.\n\\end{document}\n`);
});

test('a suggestion replaces its whole range, also past the caret', async () => {
  const { p, sent, doc } = makePreview({ [MAIN]: MAIN_TEXT, [PART]: 'From the part.\n' });
  await p.openInPlace({ ...blockAt(p.project, 'Second one with $x \\in \\R$.') });
  const box = sent.find((m) => m.type === 'edit-source');
  const typed = 'Second one with $x \\in \\R$. See \\cite{eur}.';
  const caret = typed.indexOf('eur') + 2; // \cite{eu|r}
  const line = MAIN_TEXT.split('\n').findIndex((l) => l.startsWith('Second one'));
  const at = (c) => new Position(line, c);
  completionAnswer = {
    items: [
      { label: 'euler1748', range: { inserting: new Range(at(caret - 2), at(caret)), replacing: new Range(at(caret - 2), at(caret + 1)) } },
      { label: 'outside', range: new Range(new Position(line - 1, 0), at(caret)) }, // reaches out of the box: left out
      { label: 'eureka' }, // no range: the word around the caret
    ],
  };
  p.changeInPlace({ id: box.id, text: typed });
  await p.completeInPlace({ id: box.id, req: 9, text: typed, pos: caret });
  const answer = sent.filter((m) => m.type === 'edit-completions').pop();
  assert.deepEqual(answer.list.map((it) => [it.name, it.from, it.to]), [
    ['euler1748', caret - 2, caret + 1],
    ['eureka', caret - 2, caret + 1],
  ]);
  assert.equal(answer.from, caret - 2);
});

test('a refused Alt+click keeps the open box working, and a range starting before the box is left out', async () => {
  const { p, sent, doc } = makePreview({ [MAIN]: MAIN_TEXT, [PART]: 'From the part.\n' });
  await p.openInPlace({ ...blockAt(p.project, 'A first paragraph\nover two lines.') });
  const box = sent.find((m) => m.type === 'edit-source');
  const s = p.project.text.indexOf('Second');
  await p.openInPlace({ s, e: p.project.text.indexOf('part.') + 5 }); // across the \input: refused
  assert.equal(p.inPlace && p.inPlace.id, box.id);
  p.changeInPlace({ id: box.id, text: 'AA\\cite{eur}' });
  for (let k = 0; k < 5; k++) await settle();
  assert.match(doc.text, /\nAA\\cite\{eur\}\n/);
  // a provider range from inside the line but before the box ("…A|A\cite{" ) must not count
  const line = doc.text.split('\n').findIndex((l) => l.startsWith('AA'));
  const raw = doc.text.split('\n')[line];
  // the box starts at column 0 here; make one that starts after "AA" instead
  change(doc, doc.text.indexOf('AA\\cite'), doc.text.indexOf('AA\\cite') + raw.length, 'AA\\cite{eur}');
  p.reassemble();
  completionAnswer = { items: [{ label: 'euler', range: { replacing: new Range(new Position(line, 1), new Position(line, raw.length - 1)) } }, { label: 'eureka' }] };
  // (that edit in the editor closed the box; this one holds "\cite{eur}" only, after "AA")
  p.inPlace = { id: box.id, uri: doc.uri, name: MAIN, start: new Position(line, 2), at: doc.offsetAt(new Position(line, 2)), text: '\\cite{eur}', crlf: false };
  await p.completeInPlace({ id: box.id, req: 11, text: '\\cite{eur}', pos: 8 });
  const answer = sent.filter((m) => m.type === 'edit-completions').pop();
  assert.deepEqual(answer.list.map((it) => it.name), ['eureka']);
});

test('a box answer for a paper the preview has left is dropped', async () => {
  const { p, sent } = makePreview({ [MAIN]: MAIN_TEXT, [PART]: 'From the part.\n' });
  p.documentVersion = 1;
  const open = vscode.workspace.openTextDocument;
  vscode.workspace.openTextDocument = async (uri) => { p.documentVersion = 2; return open(uri); }; // another paper meanwhile
  try {
    await p.openInPlace({ ...blockAt(p.project, 'A first paragraph\nover two lines.') });
  } finally {
    vscode.workspace.openTextDocument = open;
  }
  assert.equal(sent.filter((m) => m.type === 'edit-source').length, 0);
  assert.equal(p.inPlace, undefined);
});

test('typing in the editor above the open box moves it along; typing into its block closes it', async () => {
  const twin = 'The same words twice.';
  const text = `\\begin{document}\n${twin}\n\nEnd.\n\\end{document}\n`;
  const { p, sent, doc } = makePreview({ [MAIN]: text });
  await p.openInPlace({ ...blockAt(p.project, twin) });
  const box = sent.find((m) => m.type === 'edit-source');
  // an identical paragraph pasted right above the one being edited
  const at = doc.text.indexOf(twin);
  change(doc, at, at, `${twin}\n\n`);
  p.changeInPlace({ id: box.id, text: 'Edited.' });
  for (let k = 0; k < 5; k++) await settle();
  assert.equal(doc.text, `\\begin{document}\n${twin}\n\nEdited.\n\nEnd.\n\\end{document}\n`, 'the box\'s own paragraph changed, not the pasted one');
  // a change inside the block closes the box
  const k = doc.text.indexOf('Edited.');
  change(doc, k, k + 1, 'e');
  assert.equal(p.inPlace, null);
  assert.ok(sent.some((m) => m.type === 'edit-end' && m.id === box.id));
});

test('a suggestion answer for a paper the preview has left is not sent', async () => {
  const { p, sent } = makePreview({ [MAIN]: MAIN_TEXT, [PART]: 'From the part.\n' });
  p.documentVersion = 1;
  await p.openInPlace({ ...blockAt(p.project, 'A first paragraph\nover two lines.') });
  const box = sent.find((m) => m.type === 'edit-source');
  const exec = vscode.commands.executeCommand;
  vscode.commands.executeCommand = async () => { p.documentVersion = 2; p.inPlace = null; return { items: [{ label: 'old' }] }; };
  try {
    await p.completeInPlace({ id: box.id, req: 1, text: box.text, pos: 2 });
  } finally {
    vscode.commands.executeCommand = exec;
  }
  assert.equal(sent.filter((m) => m.type === 'edit-completions').length, 0);
});

test('the next block opens right when a render lands while the last box is still writing', async () => {
  const { p, sent } = makePreview({ [MAIN]: MAIN_TEXT, [PART]: 'From the part.\n' });
  await p.openInPlace({ ...blockAt(p.project, 'A first paragraph\nover two lines.') });
  const first = sent.find((m) => m.type === 'edit-source');
  const second = blockAt(p.project, 'Second one with $x \\in \\R$.'); // offsets from the render on screen
  p.changeInPlace({ id: first.id, text: 'A first paragraph, now much longer than it was before,\nover two lines.' });
  const opening = p.openInPlace({ ...second });
  await settle();
  p.reassemble(); // a newer render arrives during the wait
  await opening;
  const box = sent.filter((m) => m.type === 'edit-source')[1];
  assert.equal(box.text, 'Second one with $x \\in \\R$.');
});

test('VS Code snippets are put in the form the box reads', async () => {
  const { p, sent } = makePreview({ [MAIN]: MAIN_TEXT, [PART]: 'From the part.\n' });
  await p.openInPlace({ ...blockAt(p.project, 'Second one with $x \\in \\R$.') });
  const box = sent.find((m) => m.type === 'edit-source');
  const typed = box.text + ' \\fr';
  completionAnswer = {
    items: [
      { label: '\\frac', insertText: { value: '\\\\frac{${1}}{${2:den}}' } },
      { label: '\\begin', insertText: { value: '\\\\begin{${1|itemize,enumerate|}}' } },
      { label: 'literal', insertText: { value: 'cost \\$1 ${1:x}' } },
      { label: 'digit', insertText: { value: 'x^{${1}2}' } },
      { label: 'beginend', insertText: { value: '\\begin{$1}\n\t${0:${TM_SELECTED_TEXT}}\n\\end{$1}' } },
    ],
  };
  p.changeInPlace({ id: box.id, text: typed });
  await p.completeInPlace({ id: box.id, req: 5, text: typed, pos: typed.length });
  const answer = sent.filter((m) => m.type === 'edit-completions').pop();
  const by = Object.fromEntries(answer.list.map((it) => [it.label, [it.body, !!it.plain]]));
  assert.deepEqual(by['\\frac'], ['\\frac{${1:}}{${2:den}}$0', false]);
  assert.deepEqual(by.digit, ['x^{${1:}2}$0', false], '${1}2 is stop 1 and a literal 2');
  assert.deepEqual(by['\\begin'], ['\\begin{${1:itemize}}$0', false]);
  assert.deepEqual(by.literal, ['cost $1 x', true]);
  // LaTeX Workshop's Insert begin/end places its own final stop: no second one after \end
  assert.deepEqual(by.beginend, ['\\begin{${1:}}\n\t${0:}\n\\end{${1:}}', false]);
});

test('a render older than the box\'s last writes keeps the box and finds it', async () => {
  const text = '\\begin{document}\nOnly paragraph.\n\\end{document}\n';
  const { p, sent } = makePreview({ [MAIN]: text });
  const older = p.project;
  await p.openInPlace({ ...blockAt(older, 'Only paragraph.') });
  const box = sent.find((m) => m.type === 'edit-source');
  p.changeInPlace({ id: box.id, text: 'Only paragraph, ' + 'and a great deal more text pasted in. '.repeat(10) });
  for (let k = 0; k < 5; k++) await settle();
  // the render of `older` finishes now: the box is where it was in that text
  assert.deepEqual(p.inPlaceRange(older), { id: box.id, ...blockAt(older, 'Only paragraph.') });
});

test('a render running while a long paste goes into the box shows only the box\'s block in it', async () => {
  const text = '\\begin{document}\nEdited paragraph.\n\nNext one.\n\nAnd another.\n\\end{document}\n';
  const { p, sent } = makePreview({ [MAIN]: text });
  const older = p.project; // the render still being drawn
  await p.openInPlace({ ...blockAt(older, 'Edited paragraph.') });
  const box = sent.find((m) => m.type === 'edit-source');
  p.changeInPlace({ id: box.id, text: 'Edited paragraph.' + ' Pasted words.'.repeat(5) });
  for (let k = 0; k < 5; k++) await settle();
  assert.deepEqual(p.inPlaceRange(older), { id: box.id, ...blockAt(older, 'Edited paragraph.') });
});

test('text deleted in the editor right after the box stays out of an older render\'s box', async () => {
  const text = '\\begin{document}\nEdited paragraph.\n\nNext one.\n\nAnd another.\n\\end{document}\n';
  const { p, sent, doc } = makePreview({ [MAIN]: text });
  const older = p.project; // the render still being drawn
  await p.openInPlace({ ...blockAt(older, 'Edited paragraph.') });
  const box = sent.find((m) => m.type === 'edit-source');
  const k = doc.text.indexOf('\n\nNext one.');
  change(doc, k, k + '\n\nNext one.'.length, ''); // deleted in the editor, not in the box
  assert.ok(p.inPlace, 'the box stays open');
  assert.deepEqual(p.inPlaceRange(older), { id: box.id, ...blockAt(older, 'Edited paragraph.') });
});

test('words the box deletes at its end are still its own in an older render', async () => {
  const text = '\\begin{document}\nEdited paragraph.\n\nNext one.\n\\end{document}\n';
  const { p, sent } = makePreview({ [MAIN]: text });
  const older = p.project;
  await p.openInPlace({ ...blockAt(older, 'Edited paragraph.') });
  const box = sent.find((m) => m.type === 'edit-source');
  p.changeInPlace({ id: box.id, text: 'Edited' });
  for (let k = 0; k < 5; k++) await settle();
  assert.deepEqual(p.inPlaceRange(older), { id: box.id, ...blockAt(older, 'Edited paragraph.') });
});

test('a suggestion without a range replaces the whole key around the caret, digits too', async () => {
  const { p, sent } = makePreview({ [MAIN]: MAIN_TEXT, [PART]: 'From the part.\n' });
  await p.openInPlace({ ...blockAt(p.project, 'Second one with $x \\in \\R$.') });
  const box = sent.find((m) => m.type === 'edit-source');
  const typed = 'Second one with $x \\in \\R$. See \\cite{euler1748}.';
  const caret = typed.indexOf('1748') + 2; // \cite{euler17|48}
  completionAnswer = { items: [{ label: 'euler1748' }] };
  p.changeInPlace({ id: box.id, text: typed });
  await p.completeInPlace({ id: box.id, req: 12, text: typed, pos: caret });
  const answer = sent.filter((m) => m.type === 'edit-completions').pop();
  const key = typed.indexOf('euler1748');
  assert.deepEqual(answer.list.map((it) => [it.name, it.from, it.to]), [['euler1748', key, key + 'euler1748'.length]]);
  // a command name stops at a digit, as TeX reads it: \frac12
  const typed2 = 'Second one with $x \\in \\R$. $\\frac12$';
  const caret2 = typed2.indexOf('frac') + 4;
  completionAnswer = { items: [{ label: '\\frac' }] };
  p.changeInPlace({ id: box.id, text: typed2 });
  await p.completeInPlace({ id: box.id, req: 13, text: typed2, pos: caret2 });
  const answer2 = sent.filter((m) => m.type === 'edit-completions').pop();
  assert.deepEqual(answer2.list.map((it) => [it.from, it.to]), [[caret2 - 5, caret2]]);
  // an expl3 name keeps its _ and : (\cs|_set:Npn)
  const typed3 = 'Second one with $x \\in \\R$. \\cs_set:Npn';
  const caret3 = typed3.indexOf('\\cs') + 3;
  completionAnswer = { items: [{ label: '\\cs_set:Npn' }] };
  p.changeInPlace({ id: box.id, text: typed3 });
  await p.completeInPlace({ id: box.id, req: 14, text: typed3, pos: caret3 });
  const answer3 = sent.filter((m) => m.type === 'edit-completions').pop();
  assert.deepEqual(answer3.list.map((it) => [it.from, it.to]), [[caret3 - 3, typed3.length]]);
});
