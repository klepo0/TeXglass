'use strict';
// The command line, bin/texglass.js: a paper in several files becomes one page
// (\input files, the bibliography from its .bib, figures named without their
// extension), and the npm package carries every file the command loads.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const CLI = path.join(ROOT, 'bin/texglass.js');

function paper() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-cli-'));
  fs.mkdirSync(path.join(dir, 'chapters'));
  fs.mkdirSync(path.join(dir, 'figs'));
  fs.writeFileSync(path.join(dir, 'main.tex'), String.raw`\documentclass{article}
\graphicspath{{figs/}}
\begin{document}
\input{chapters/intro}
See \cite{k}.
\includegraphics{plot}
\bibliographystyle{plain}
\bibliography{refs}
\end{document}
`);
  fs.writeFileSync(path.join(dir, 'chapters/intro.tex'), 'The included chapter says hello.\n');
  fs.writeFileSync(path.join(dir, 'refs.bib'), '@article{k, author={Ann Smith}, title={A Made-up Title}, year=2020}\n');
  fs.writeFileSync(path.join(dir, 'figs/plot.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"/>');
  return dir;
}

test('the command line puts in \\input files, builds the bibliography and finds figures without an extension', () => {
  const dir = paper();
  fs.mkdirSync(path.join(dir, 'out'));
  // options may come before the file
  execFileSync(process.execPath, [CLI, '-o', path.join(dir, 'out/page.html'), path.join(dir, 'main.tex')], { stdio: 'pipe' });
  const html = fs.readFileSync(path.join(dir, 'out/page.html'), 'utf8');
  assert.match(html, /The included chapter says hello\./);
  assert.match(html, /<span class="cite">\[<a href="#bib-\d+">1<\/a>\]<\/span>/);
  assert.match(html, /A Made-up Title/);
  assert.match(html, /<img class="graphic" src="\.\.\/figs\/plot\.svg"/);
});

test('the command line keeps verbatim examples, ignores another paper\'s .bbl and follows ../ paths only inside --root', () => {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-cli-'));
  const dir = path.join(top, 'paper');
  fs.mkdirSync(dir);
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"/>';
  fs.writeFileSync(path.join(top, 'plot.svg'), svg);
  fs.writeFileSync(path.join(dir, 'plot.svg'), svg);
  fs.writeFileSync(path.join(dir, 'b.tex'), String.raw`\documentclass{article}
\begin{document}
\includegraphics{../plot.svg}
\begin{verbatim}
\input{example}
\end{verbatim}
See \cite{k} and \cite{s}.
\input{../common}
\bibliographystyle{plain}
\bibliography{b,../shared}
\end{document}
`);
  fs.writeFileSync(path.join(dir, 'example.tex'), 'The example file was put in.\n');
  fs.writeFileSync(path.join(top, 'common.tex'), 'The shared chapter from the folder above.\n');
  fs.writeFileSync(path.join(dir, 'common.tex'), 'The wrong local chapter.\n');
  fs.writeFileSync(path.join(dir, 'b.bib'), '@article{k, author={Ann Smith}, title={The Right Reference}, year=2020}\n');
  fs.writeFileSync(path.join(top, 'shared.bib'), '@article{s, author={Bo Lee}, title={The Shared Reference}, year=2021}\n');
  fs.writeFileSync(path.join(dir, 'shared.bib'), '@article{s, author={Bo Lee}, title={The Local Decoy}, year=2021}\n');
  fs.writeFileSync(path.join(dir, 'a.bbl'), '\\begin{thebibliography}{1}\\bibitem{z} The other paper\'s reference.\\end{thebibliography}\n');
  // by default nothing above the paper's folder is read
  execFileSync(process.execPath, [CLI, path.join(dir, 'b.tex'), '-o', path.join(dir, 'own.html')], { stdio: 'pipe' });
  const own = fs.readFileSync(path.join(dir, 'own.html'), 'utf8');
  assert.doesNotMatch(own, /shared chapter from the folder above/);
  assert.doesNotMatch(own, /wrong local chapter/);
  assert.match(own, /<img class="graphic" src="\.\.\/plot\.svg"/);
  // --root names the project folder the paper may read from
  execFileSync(process.execPath, [CLI, path.join(dir, 'b.tex'), '--root', top, '-o', path.join(dir, 'b.html')], { stdio: 'pipe' });
  const html = fs.readFileSync(path.join(dir, 'b.html'), 'utf8');
  assert.match(html, /\\input\{example\}/);
  assert.doesNotMatch(html, /example file was put in/);
  assert.match(html, /The Right Reference/);
  assert.doesNotMatch(html, /other paper/);
  assert.match(html, /<img class="graphic" src="\.\.\/plot\.svg"/);
  assert.match(html, /shared chapter from the folder above/);
  assert.match(html, /The Shared Reference/);
  assert.doesNotMatch(html, /Local Decoy/);
  assert.doesNotMatch(html, /wrong local chapter/);
});

test('a .bib named above the paper\'s folder is not swapped for a local one when --root is not given', () => {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-cli-'));
  const dir = path.join(top, 'paper');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(top, 'shared.bib'), '@article{s, author={Bo Lee}, title={The Shared Reference}, year=2021}\n');
  fs.writeFileSync(path.join(dir, 'decoy.bib'), '@article{s, author={Bo Lee}, title={The Local Decoy}, year=2021}\n');
  fs.writeFileSync(path.join(dir, 'p.tex'), String.raw`\documentclass{article}
\begin{document}
See \cite{s}.
\bibliographystyle{plain}
\bibliography{../shared}
\end{document}
`);
  execFileSync(process.execPath, [CLI, path.join(dir, 'p.tex'), '-o', path.join(dir, 'p.html')], { stdio: 'pipe' });
  const html = fs.readFileSync(path.join(dir, 'p.html'), 'utf8');
  assert.doesNotMatch(html, /Local Decoy/);
  assert.doesNotMatch(html, /Shared Reference/);
});

test('an EPUB takes figures from inside the project folder only, links included', () => {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-cli-'));
  const dir = path.join(top, 'paper');
  fs.mkdirSync(dir);
  const svg = (label) => `<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><title>${label}</title></svg>`;
  fs.writeFileSync(path.join(top, 'outside.svg'), svg('OUTSIDE-BYTES'));
  fs.writeFileSync(path.join(dir, 'inside.svg'), svg('INSIDE-BYTES'));
  let linked = true;
  fs.writeFileSync(path.join(top, 'target.svg'), svg('LINKED-OUTSIDE-BYTES'));
  try { fs.symlinkSync(path.join(top, 'target.svg'), path.join(dir, 'sneaky.svg')); } catch (e) { linked = false; }
  fs.writeFileSync(path.join(dir, 'p.tex'), String.raw`\documentclass{article}
\begin{document}
\includegraphics{inside}
\includegraphics{../outside.svg}
\includegraphics{sneaky.svg}
\end{document}
`);
  const out = path.join(top, 'p.epub');
  execFileSync(process.execPath, [CLI, path.join(dir, 'p.tex'), '--epub', '-o', out], { stdio: 'pipe' });
  const zip = require('zlib');
  const bytes = fs.readFileSync(out);
  // the entries are stored or deflated: look for each figure's text in either form
  const text = (() => {
    let all = bytes.toString('latin1');
    for (let i = 0; i < bytes.length - 30; i++) {
      if (bytes.readUInt32LE(i) !== 0x04034b50) continue;
      const method = bytes.readUInt16LE(i + 8);
      const size = bytes.readUInt32LE(i + 18);
      const start = i + 30 + bytes.readUInt16LE(i + 26) + bytes.readUInt16LE(i + 28);
      if (method === 8) { try { all += zip.inflateRawSync(bytes.subarray(start, start + size)).toString('latin1'); } catch (e) { /* skip */ } }
    }
    return all;
  })();
  assert.match(text, /INSIDE-BYTES/);
  assert.doesNotMatch(text, /OUTSIDE-BYTES/);
  if (!linked) return;
  // a link inside the folder that points outside it is outside too
  assert.doesNotMatch(text, /LINKED-OUTSIDE-BYTES/);
});

test('-o without a file name says so instead of failing', () => {
  const dir = paper();
  const r = spawnSync(process.execPath, [CLI, path.join(dir, 'main.tex'), '-o'], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /-o needs a file name/);
});

test('the npm package holds every source file the command line and its modules load', () => {
  const files = new Set(require('../package.json').files);
  const seen = new Set();
  const visit = (rel) => {
    if (seen.has(rel)) return;
    seen.add(rel);
    assert.ok(files.has(rel), rel + ' is loaded but not in package.json "files"');
    const text = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    for (const m of text.matchAll(/require\('(\.{1,2}\/[^']+)'\)/g)) {
      visit(path.relative(ROOT, path.resolve(path.dirname(path.join(ROOT, rel)), m[1])).split(path.sep).join('/'));
    }
  };
  visit('bin/texglass.js');
});
