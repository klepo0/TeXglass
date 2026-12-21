#!/usr/bin/env node
/* Copy the converter, the BibTeX reader, the HTML export and the stylesheet from the web viewer into the extension,
 * so both stay one source. Runs before packaging (vscode:prepublish). */
'use strict';
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', '..');
const out = path.join(__dirname, '..', 'shared');
fs.mkdirSync(out, { recursive: true });
for (const [from, to] of [
  ['src/texglass.js', 'texglass.js'],
  ['src/export.js', 'export.js'],
  ['src/epub.js', 'epub.js'],
  ['src/tikz.js', 'tikz.js'],
  ['src/diagrams.js', 'diagrams.js'],
  ['styles.css', 'styles.css'],
  ['src/find.js', 'find.js'],
  ['src/texfallback.js', 'texfallback.js'],
  ['src/texfallback-node.js', 'texfallback-node.js'],
  ['src/zoom.js', 'zoom.js'],
  ['src/scroll.js', 'scroll.js'],
  ['src/popover.js', 'popover.js'],
  ['src/mentions.js', 'mentions.js'],
  ['src/copytex.js', 'copytex.js'],
  ['src/editor.js', 'editor.js'],
  ['src/margin.js', 'margin.js'],
  ['src/askai.js', 'askai.js'],
  ['src/notes-sync.js', 'notes-sync.js'],
  ['src/handfont.js', 'handfont.js'],
  ['src/insight.js', 'insight.js'],
  ['src/pick.js', 'pick.js'],
  ['src/pins.js', 'pins.js'],
  ['src/progress.js', 'progress.js'],
  ['src/steps.js', 'steps.js'],
  ['src/params.js', 'params.js'],
  ['src/hypotheses.js', 'hypotheses.js'],
  ['src/cite.js', 'cite.js'],
  ['src/features.js', 'features.js'],
  ['src/contrast.js', 'contrast.js'],
  ['src/coach.js', 'coach.js'],
  ['src/textwidth.js', 'textwidth.js'],
  ['src/widemath.js', 'widemath.js'],
  ['src/blockheights.js', 'blockheights.js'],
  ['src/diff.js', 'diff.js'],
  ['src/cited.js', 'cited.js'],
  ['src/arxiv.js', 'arxiv.js'],
  ['src/bib.js', 'bib.js'],
  ['src/eps.js', 'eps.js'],
  ['src/pdf.js', 'pdf.js'],
  ['vendor/texmark/texmark.js', 'texmark.js'],
]) {
  const src = path.join(root, from);
  if (fs.existsSync(src)) fs.copyFileSync(src, path.join(out, to));
}
// pdf.js, for PDF figures; src/pdf.js finds it at ../vendor/pdfjs/ from shared/
const pdfjs = path.join(__dirname, '..', 'vendor', 'pdfjs');
fs.mkdirSync(pdfjs, { recursive: true });
for (const f of ['pdf.min.js', 'pdf.worker.min.js', 'LICENSE']) fs.copyFileSync(path.join(root, 'vendor', 'pdfjs', f), path.join(pdfjs, f));
console.log('Copied the shared files into', path.relative(process.cwd(), out) || '.');
