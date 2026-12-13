'use strict';
// Ctrl+click in the preview (Preview.reveal in extension.js) lights up the
// line the editor's cursor lands on, briefly, with the theme's range highlight.
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');

const types = [];
const window = {
  activeTextEditor: null,
  visibleTextEditors: [],
  createTextEditorDecorationType(o) {
    const t = { options: o, disposed: false, dispose() { this.disposed = true; } };
    types.push(t);
    return t;
  },
  showTextDocument: async (doc) => window.visibleTextEditors.find((e) => e.document === doc),
};
const vscode = {
  window,
  workspace: { isTrusted: true, getConfiguration: () => ({ get: (k, d) => d, inspect: () => ({}) }) },
  Uri: { parse: (s) => s, file: (s) => s, joinPath: (u) => u },
  Range: class { constructor(a, b, c, d) { this.start = { line: a, character: b }; this.end = { line: c, character: d }; } },
  Position: class { constructor(l, c) { this.line = l; this.character = c; } },
  Selection: class { constructor(a, b) { this.anchor = a; this.active = b; } },
  ThemeColor: class { constructor(id) { this.id = id; } },
  TextEditorRevealType: { AtTop: 'top', InCenterIfOutsideViewport: 'center' },
};
const load = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'vscode') return vscode;
  return load.call(this, request, ...rest);
};
const { Preview } = require('../extension.js');
Module._load = load;

function setup() {
  const decorations = [];
  const doc = { validatePosition: (p) => p };
  const ed = {
    document: doc,
    viewColumn: 1,
    revealRange() {},
    setDecorations(t, ranges) { decorations.push({ t, ranges }); },
  };
  window.visibleTextEditors = [ed];
  const p = Object.create(Preview.prototype);
  p.editor = () => ed;
  p.holdPreview = () => {};
  return { p, ed, decorations };
}

test('jumping to the source lights up the whole line, then clears it', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { p, ed, decorations } = setup();
  await p.reveal(0, 12, 3);
  assert.equal(ed.selection.active.line, 12);
  assert.equal(decorations.length, 1);
  const { t: type, ranges } = decorations[0];
  assert.equal(type.options.isWholeLine, true);
  assert.equal(type.options.backgroundColor.id, 'editor.rangeHighlightBackground');
  // High-contrast themes give the range highlight only a border.
  assert.equal(type.options.outlineColor.id, 'editor.rangeHighlightBorder');
  assert.equal(type.options.outlineStyle, 'solid');
  assert.equal(type.options.outlineWidth, '1px');
  assert.equal(ranges[0].start.line, 12);
  assert.equal(type.disposed, false);
  t.mock.timers.tick(1300);
  assert.equal(type.disposed, true, 'the flash is gone after about a second');
});

test('a second jump clears the first flash at once', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { p, decorations } = setup();
  await p.reveal(0, 3, 0);
  await p.reveal(0, 40, 0);
  assert.equal(decorations[0].t.disposed, true);
  assert.equal(decorations[1].t.disposed, false);
  assert.equal(decorations[1].ranges[0].start.line, 40);
  t.mock.timers.tick(1300);
  assert.equal(decorations[1].t.disposed, true);
});
