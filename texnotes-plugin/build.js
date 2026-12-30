#!/usr/bin/env node
/*
 * Builds the TeXglass plugin for TeXnotes: one file, texnotes-plugin/dist/texglass-texnotes-plugin.js,
 * holding KaTeX, the converter (with TikZ and the bibliography reader), the
 * viewer's stylesheet with KaTeX's fonts inside it, the script that lays out
 * diagrams in the page (src/diagrams.js), and plugin.js.
 *
 *   node texnotes-plugin/build.js [out.js]
 *
 * In TeXnotes: Settings → Plugins → Install from file…, then turn it on.
 * The version is package.json's; the file is never renamed by version.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const TeXglassExport = require('../src/export.js');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

// The scripts the worker runs, in order: each defines a global the next ones use.
const SCRIPTS = ['vendor/katex/katex.min.js', 'src/bib.js', 'src/tikz.js', 'src/texglass.js', 'src/arxiv.js', 'src/local.js'];

// --- the stylesheet ---

// TeXnotes shows the page in a frame of its own (with data-theme on <html>,
// as the viewer has it), which scrolls as a whole: the viewer's fixed panes and
// its content-visibility guesses (made for its own scrollbar) are not needed.
const HOST_CSS = `
html, body { height: auto; overflow: visible; }
body { display: block; }
#preview { padding-bottom: 30vh; }
#preview > .src-block { content-visibility: visible; }
`;

async function stylesheet() {
  const katexCss = await TeXglassExport.embedKatexFonts(read('vendor/katex/katex.min.css'), (name) =>
    fs.readFileSync(path.join(root, 'vendor/katex/fonts', name)).toString('base64')
  );
  return `${katexCss}\n${read('styles.css')}\n${HOST_CSS}`;
}

// --- the plugin file ---

async function build(out) {
  const pkg = JSON.parse(read('package.json'));
  const header = [
    '// @name TeXglass',
    '// @id texglass',
    `// @version ${pkg.version}`,
    '// @author Khoa Le',
    `// @license ${pkg.license}`,
    '// @description Draws .tex files with TeXglass: theorems, TikZ, the bibliography and the paper\'s own macros.',
    '// @permissions render',
    '',
  ].join('\n');
  const plugin = read('texnotes-plugin/plugin.js')
    .replace(
      '{ css: __TEXGLASS_CSS__, script: __TEXGLASS_PAGE_SCRIPT__, version: __TEXGLASS_VERSION__ }',
      () => `{ css: ${JSON.stringify(stylesheet.css)}, script: ${JSON.stringify(read('src/diagrams.js'))}, version: ${JSON.stringify(pkg.version)} }`
    );
  if (plugin.includes('__TEXGLASS_')) throw new Error('plugin.js: a placeholder was left in');
  const parts = SCRIPTS.map((s) => `// ---- ${s} ----\n${read(s)}\n`);
  const text = `${header}/* TeXglass ${pkg.version} for TeXnotes. ${pkg.license}; KaTeX: MIT. Built by texnotes-plugin/build.js. */\n${parts.join('\n')}\n// ---- texnotes-plugin/plugin.js ----\n${plugin}`;
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, text);
  return out;
}

async function main() {
  stylesheet.css = await stylesheet();
  const out = path.resolve(process.argv[2] || path.join(__dirname, 'dist', 'texglass-texnotes-plugin.js'));
  await build(out);
  console.log(`${path.relative(process.cwd(), out)} (${(fs.statSync(out).size / 1024 / 1024).toFixed(1)} MB)`);
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}

module.exports = { build: async (out) => ((stylesheet.css = await stylesheet()), build(out)) };
