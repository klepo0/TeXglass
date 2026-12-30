'use strict';
// The TeXglass plugin for TeXnotes (texnotes-plugin/): the built file runs the
// way TeXnotes runs a plugin, as one script after TeXnotes' own `cairn` object
// (here a stand-in), and draws a paper from notebook files.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { build } = require('../texnotes-plugin/build.js');

let built = null;
/** The built plugin's source (built once, into a temporary folder). */
async function pluginSource() {
  if (!built) {
    const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tg-texnotes-')), 'texglass.js');
    await build(out);
    built = fs.readFileSync(out, 'utf8');
  }
  return built;
}

/** Run the plugin as TeXnotes does (inside an async function, in a worker-like global) and return what it registered. */
async function load() {
  const source = await pluginSource();
  let registered = null;
  const sandbox = { console, TextEncoder, TextDecoder, Blob, URL, setTimeout, clearTimeout };
  sandbox.self = sandbox;
  sandbox.cairn = { latex: { setRenderer: (fn, opts) => (registered = { fn, opts }) } };
  vm.createContext(sandbox);
  await vm.runInContext(`(async () => {\n${source}\n})()`, sandbox, { filename: 'texglass.js' });
  assert.ok(registered, 'the plugin registers a LaTeX renderer');
  return registered;
}

/** A doc for render(): notebook files by path, pictures given addresses. */
function doc(pathName, files) {
  const asked = [];
  return {
    asked,
    path: pathName,
    read: async (p) => (asked.push(p), Object.hasOwn(files, p) && !/\.png$/.test(p) ? files[p] : null),
    imageUrl: async (p) => (Object.hasOwn(files, p) ? `vault://${p}` : null),
  };
}

test('the plugin file starts with the header TeXnotes reads', async () => {
  const src = await pluginSource();
  const head = src.split('\n').slice(0, 8).join('\n');
  assert.match(head, /^\/\/ @name TeXglass$/m);
  assert.match(head, /^\/\/ @permissions render$/m);
  assert.match(head, /^\/\/ @license PolyForm-Noncommercial-1\.0\.0$/m);
  assert.match(head, new RegExp(`^// @version ${require('../package.json').version.replace(/\./g, '\\.')}$`, 'm'));
  assert.ok(src.length < 16 * 1024 * 1024, 'TeXnotes runs plugin files up to 16 MB');
});

test('draws a paper with its \\input files, bibliography and figures from the notebook', async () => {
  const { fn, opts } = await load();
  const d = doc('papers/main.tex', {
    'papers/main.tex': '\\documentclass{article}\\usepackage{amsthm}\\newtheorem{theorem}{Theorem}\\title{A made-up paper}\\begin{document}\\maketitle\n\\input{sections/one}\n\\includegraphics{fig}\n\\bibliographystyle{plain}\\bibliography{refs}\\end{document}',
    'papers/sections/one.tex': '\\begin{theorem}\\label{t}Every $x$ is $x$.\\end{theorem} By Theorem~\\ref{t} and \\cite{knuth}.',
    'papers/refs.bib': '@book{knuth, author={Donald Knuth}, title={The TeXbook}, year={1984}}',
    'papers/fig.png': 'png',
  });
  const page = await fn(d);
  assert.equal(page.title, 'A made-up paper');
  assert.match(page.html, /Theorem 1/);
  assert.match(page.html, /class="katex/);
  assert.match(page.html, /TeXbook/);
  assert.match(page.html, /src="vault:\/\/papers\/fig\.png"/);
  assert.deepEqual([...page.files].sort(), ['papers/fig.png', 'papers/main.tex', 'papers/refs.bib', 'papers/sections/one.tex']);
  assert.ok(d.asked.every((p) => p.startsWith('papers/')), 'reads stay beside the paper');
  assert.equal(typeof opts.css, 'string');
  assert.match(opts.css, /KaTeX_Main/);
  assert.match(opts.css, /url\(data:font\/woff2/, 'the fonts are inside the stylesheet');
  assert.match(opts.script, /TeXglass diagrams, part 2/, 'diagrams.js lays out the pictures in the page');
});

test('never asks for a path above the notebook', async () => {
  const { fn } = await load();
  const d = doc('main.tex', {
    'main.tex': '\\documentclass{article}\\begin{document}\\input{../secret}Hi\\end{document}',
    'secret.tex': 'NOT THIS ONE',
  });
  const page = await fn(d);
  assert.ok(!d.asked.some((p) => p.split('/').includes('..') || p.startsWith('/')), d.asked.join(', '));
  assert.ok(!d.asked.includes('secret.tex'), '../secret is not read as the notebook\'s secret.tex');
  assert.doesNotMatch(page.html, /NOT THIS ONE/);
});

test('files above the paper\'s folder are the notebook\'s, not files beside the paper', async () => {
  const { fn } = await load();
  const d = doc('papers/main.tex', {
    'papers/main.tex': '\\documentclass{article}\\begin{document}\\input{../shared}\n\\includegraphics{../figs/plot}\n\\cite{k}\\bibliographystyle{plain}\\bibliography{../refs}\\end{document}',
    'shared.tex': 'From the shared file.',
    'papers/shared.tex': 'From the wrong file.',
    'figs/plot.png': 'png',
    'refs.bib': '@book{k, author={A. Author}, title={A Made-up Book}, year={2001}}',
  });
  const page = await fn(d);
  assert.match(page.html, /From the shared file/);
  assert.doesNotMatch(page.html, /wrong file/);
  assert.match(page.html, /src="vault:\/\/figs\/plot\.png"/);
  assert.match(page.html, /Made-up Book/);
  assert.deepEqual([...page.files].sort(), ['figs/plot.png', 'papers/main.tex', 'refs.bib', 'shared.tex']);
});

test('\\input of .tikz and .pgf files draws their pictures', async () => {
  const { fn } = await load();
  for (const ext of ['tikz', 'pgf']) {
    const d = doc('main.tex', {
      'main.tex': `\\documentclass{article}\\usepackage{tikz}\\begin{document}\\input{pic.${ext}}\\end{document}`,
      [`pic.${ext}`]: '\\begin{tikzpicture}\\draw (0,0) -- (1,1);\\end{tikzpicture}',
    });
    const page = await fn(d);
    assert.match(page.html, /class="tikz-wrap" data-tikz=/, `.${ext}: ${page.html.slice(0, 200)}`);
    assert.ok(page.files.includes(`pic.${ext}`));
  }
});

test('a figure above the paper\'s folder that is not there stays missing, even with one of that name beside the paper', async () => {
  const { fn } = await load();
  const d = doc('papers/main.tex', {
    'papers/main.tex': '\\documentclass{article}\\begin{document}\\includegraphics{../plot}\\end{document}',
    'papers/plot.png': 'png',
  });
  const page = await fn(d);
  assert.doesNotMatch(page.html, /vault:\/\/papers\/plot\.png/);
  assert.ok(!page.files.includes('papers/plot.png'));
});

test('\\graphicspath in the main file holds for figures in its \\input files', async () => {
  const { fn } = await load();
  const d = doc('main.tex', {
    'main.tex': '\\documentclass{article}\\usepackage{graphicx}\\graphicspath{{figs/}}\\begin{document}\\input{sec}\\end{document}',
    'sec.tex': 'A figure: \\includegraphics{plot}',
    'figs/plot.png': 'png',
  });
  const page = await fn(d);
  assert.match(page.html, /src="vault:\/\/figs\/plot\.png"/);
  assert.ok(page.files.includes('figs/plot.png'));
});

test('\\graphicspath set in an \\input preamble holds for the main file\'s figures', async () => {
  const { fn } = await load();
  const d = doc('main.tex', {
    'main.tex': '\\documentclass{article}\\input{preamble}\\begin{document}\\includegraphics{plot}\\end{document}',
    'preamble.tex': '\\usepackage{graphicx}\\graphicspath{{figs/}}',
    'figs/plot.png': 'png',
  });
  const page = await fn(d);
  assert.match(page.html, /src="vault:\/\/figs\/plot\.png"/);
  assert.ok(page.files.includes('figs/plot.png'));
});

test('\\input of a file with no extension', async () => {
  const { fn } = await load();
  const d = doc('main.tex', {
    'main.tex': '\\documentclass{article}\\begin{document}\\input{section}\\end{document}',
    section: 'Text of the section file.',
  });
  const page = await fn(d);
  assert.match(page.html, /Text of the section file/);
  assert.ok(page.files.includes('section'));
});
