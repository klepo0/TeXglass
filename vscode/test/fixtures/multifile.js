'use strict';
// Made-up two-file paper for the selection tests: a paragraph of the main file
// pulls in a phrase from part.tex, and a theorem one from thm.tex; each
// renders as one block. multiRanges() gives the blocks and their source
// ranges as the extension sends them (blockRanges in extension.js), loading
// extension.js with a stand-in vscode module when no test has yet.
const path = require('path');
const Module = require('module');

const MAIN = '\\documentclass{article}\n\\begin{document}\nFirst paragraph.\n\nThe phrase \\input{part} ends here.\n\n\\begin{theorem}\nEvery widget \\input{thm} is blue.\n\\end{theorem}\n\nLast paragraph.\n\\end{document}\n';
const PART = 'from the included file';
const THM = 'with a spoke';

function extension() {
  const load = Module._load;
  Module._load = function (request, ...rest) {
    if (request === 'vscode') return { window: {}, workspace: { getConfiguration: () => ({ get: (k, d) => d }) }, Uri: {} };
    return load.call(this, request, ...rest);
  };
  try {
    return require('../../extension.js');
  } finally {
    Module._load = load;
  }
}

function multiRanges() {
  const { assemble } = require('../../project.js');
  const { convert } = require('../../convert.js');
  const { blockRanges } = extension();
  const root = path.resolve('/proj');
  const files = { [path.join(root, 'main.tex')]: MAIN, [path.join(root, 'part.tex')]: PART, [path.join(root, 'thm.tex')]: THM };
  const project = assemble(path.join(root, 'main.tex'), (p) => (files[p] !== undefined ? files[p] : null));
  const r = convert({ text: project.text });
  return { project, blocks: r.blocks, ranges: blockRanges(project, r.blocks), names: project.files.map((f) => path.basename(f)) };
}

module.exports = { multiRanges };
