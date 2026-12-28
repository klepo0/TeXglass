'use strict';
// dashboard/numbering.js: reading pdfLaTeX's .aux file and comparing its numbers
// with TeXglass's. The end-to-end test runs only where pdflatex is installed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const N = require('../dashboard/numbering.js');

const AUX = String.raw`\relax
\providecommand\hyper@newdestlabel[2]{}
\@writefile{toc}{\contentsline {section}{\numberline {1}Start}{1}{section.1}\protected@file@percent }
\newlabel{sec:start}{{1}{1}{Start}{section.1}{}}
\newlabel{thm:main}{{1.2}{1}{}{theorem.1.2}{}}
\newlabel{thm:main@cref}{{[theorem][2][1]1.2}{[1][1][]1}}
\newlabel{eq:wave}{{\textup  {(1.3)}}{2}{}{equation.1.3}{}}
\newlabel{sub@fig:a}{{a}{2}}
\newlabel{fig:a}{{1a}{2}}
\newlabel{it:two}{{(ii)}{2}{}{Item.2}{}}
\newlabel{app:A}{{A\,1}{3}}
\@writefile{toc}{\contentsline {subsection}{\numberline {1.1}More}{2}{subsection.1.1}\protected@file@percent }
\@writefile{toc}{\contentsline {section}{Unnumbered}{2}{section*.2}\protected@file@percent }
\@writefile{toc}{\contentsline {part}{I\hspace {1em}Part}{2}{part.1}\protected@file@percent }
\@writefile{toc}{\contentsline {section}{\tocsection {Appendix}{A}{Extra}}{3}{appendix.A}\protected@file@percent }
\newlabel{LastPage}{{}{3}}
`;

test('auxLabels reads \\newlabel numbers and leaves out bookkeeping labels', () => {
  assert.deepEqual(N.auxLabels(AUX), {
    'sec:start': '1', 'thm:main': '1.2', 'eq:wave': '\\textup  {(1.3)}', 'fig:a': '1a', 'it:two': '(ii)', 'app:A': 'A\\,1',
  });
});

test('auxHeadings reads numbered contents lines in order (amsart \\tocsection too), not parts or starred ones', () => {
  assert.deepEqual(N.auxHeadings(AUX), [
    { level: 'section', num: '1' }, { level: 'subsection', num: '1.1' }, { level: 'section', num: 'A' },
  ]);
});

test('clean makes TeX and TeXglass numbers comparable', () => {
  assert.equal(N.clean('\\textup  {(1.3)}'), '(1.3)');
  assert.equal(N.clean('A\\,1'), N.clean('A\u20091'));
  assert.equal(N.clean('II~A'), 'II A');
  assert.equal(N.clean('<span class="x">3</span>'), '3');
  assert.equal(N.clean('$\\star$'), '\\star');
});

test('compare lists labels and headings whose numbers differ', () => {
  const pdf = { labels: N.auxLabels(AUX), headings: N.auxHeadings(AUX) };
  const tg = {
    labels: { 'sec:start': { num: '1' }, 'thm:main': { num: '2', kind: 'theorem' }, 'eq:wave': { num: '(1.3)' }, 'fig:a': { num: '1a' }, 'it:two': { num: '(ii)' }, 'app:A': { num: 'A\u20091' } },
    toc: [{ level: 0, num: 'I' }, { level: 2, num: '1' }, { level: 3, num: '1.1' }, { level: 2, num: 'B' }],
  };
  const c = N.compare(tg, pdf);
  assert.equal(c.labels, 6);
  assert.equal(c.same, 5);
  assert.deepEqual(c.differ, [{ key: 'thm:main', pdf: '1.2', texglass: '2', kind: 'theorem' }]);
  assert.deepEqual(c.missing, []);
  assert.equal(c.headingsSame, 2);
  assert.deepEqual(c.headingDiffer, [{ index: 2, level: 'section', pdfLevel: 'section', texglassLevel: 'section', pdf: 'A', texglass: 'B' }]);
  // \ref inside a number, on both sides
  assert.deepEqual(N.compare({ labels: { e1: { num: '1' }, e2: { num: "\\ref{e1}'" } }, toc: [] },
    { labels: { e1: '1', e2: "\\ref {e1}'" }, headings: [] }).differ, []);
  delete tg.labels['fig:a'];
  assert.deepEqual(N.compare(tg, pdf).missing, ['fig:a']);
});

test('compare: a heading at another level is a difference, with both levels kept', () => {
  const c = N.compare({ labels: {}, toc: [{ level: 3, num: '1' }] }, { labels: {}, headings: [{ level: 'section', num: '1' }] });
  assert.equal(c.headingsSame, 0);
  assert.deepEqual(c.headingDiffer, [{ index: 0, level: 'section', pdfLevel: 'section', texglassLevel: 'subsection', pdf: '1', texglass: '1' }]);
  assert.equal(N.statusOf(c), 'differs');
  const papers = [Object.assign({ id: 'x', status: 'differs' }, c)];
  assert.match(N.stepSummary({ set: 1, summary: N.summarise(papers).summary, papers }), /heading #1 section 1 → subsection 1/);
});

test('compare: TeXglass headings with none in the PDF are unchecked, so the paper is partial, not nolabels', () => {
  const c = N.compare({ labels: {}, toc: [{ level: 2, num: '1' }] }, { labels: {}, headings: [] });
  assert.deepEqual(c.headingDiffer, []);
  assert.equal(c.headingsUnchecked, 1);
  assert.equal(N.statusOf(c), 'partial');
  assert.equal(N.statusOf(N.compare({ labels: {}, toc: [] }, { labels: {}, headings: [] })), 'nolabels');
  // labels that agree, but headings only TeXglass has: still partial
  assert.equal(N.statusOf(N.compare({ labels: { a: { num: '1' } }, toc: [{ level: 2, num: '1' }] }, { labels: { a: '1' }, headings: [] })), 'partial');
});

test('readLog tells missing files from other TeX errors', () => {
  const log = "! LaTeX Error: File `fancyfont.sty' not found.\nType X to quit\n! Emergency stop.\n";
  assert.deepEqual(N.readLog(log), { missing: ['fancyfont.sty'], errors: ["LaTeX Error: File `fancyfont.sty' not found.", 'Emergency stop.'], fatal: true });
  assert.equal(N.readLog('! Undefined control sequence.\n').fatal, false);
  // -file-line-error style
  assert.deepEqual(N.readLog('./main.tex:2: Undefined control sequence.\nl.2 \\nosuch\n').errors, ['Undefined control sequence.']);
  assert.deepEqual(N.readLog("./main.tex:1: LaTeX Error: File `odd.sty' not found.\n").missing, ['odd.sty']);
});

test('readAux puts an \\include\'d .aux where its \\@input stands', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-aux-'));
  try {
    fs.writeFileSync(path.join(dir, 'main.aux'), 'A\n\\@input{second.aux}\nC\n');
    fs.writeFileSync(path.join(dir, 'second.aux'), 'B\n');
    assert.equal(N.readAux(dir, 'main.aux').replace(/\n+/g, ' ').trim(), 'A B C');
    // names from the .aux cannot reach outside the paper's folder, other kinds of file or links
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-aux-out-'));
    fs.writeFileSync(path.join(outside, 'secret.aux'), 'SECRET\n');
    fs.mkdirSync(path.join(dir, 'paper'));
    fs.symlinkSync(path.join(outside, 'secret.aux'), path.join(dir, 'paper', 'link.aux'));
    fs.writeFileSync(path.join(dir, 'paper', 'notes.txt'), 'TXT\n');
    fs.writeFileSync(path.join(dir, 'paper', 'main.aux'), `A\n\\@input{../main.aux}\\@input{${path.join(outside, 'secret.aux')}}\\@input{link.aux}\\@input{notes.txt}\\@input{main.aux}\nZ\n`);
    const text = N.readAux(path.join(dir, 'paper'), 'main.aux', path.join(dir, 'paper'));
    assert.doesNotMatch(text, /SECRET|TXT|\bB\b|\bC\b/);
    assert.match(text, /^A[\s\S]*Z/);
    fs.rmSync(outside, { recursive: true, force: true });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('unpack drops archive paths that would leave the folder', () => {
  const A = require('../src/arxiv.js');
  const files = N.unpack(zlib.gzipSync(Buffer.from('\\documentclass{article}')), A);
  assert.deepEqual(Object.keys(files), ['main.tex']);
  const fake = { untar: () => ({ 'a.tex': new Uint8Array(1), '../x.tex': new Uint8Array(1), '/etc/y': new Uint8Array(1), 'd/../b.tex': new Uint8Array(1) }) };
  const tarLike = Buffer.alloc(600);
  tarLike.write('ustar', 257, 'latin1');
  assert.deepEqual(Object.keys(N.unpack(tarLike, fake)).sort(), ['a.tex', 'b.tex']);
});

test('summarise counts statuses and the files that stopped pdfLaTeX', () => {
  const papers = [
    { id: 'a', status: 'same', labels: 3, same: 3, differ: [], missing: [] },
    { id: 'b', status: 'differs', labels: 2, same: 1, differ: [{ key: 'k', pdf: '1', texglass: '2' }], missing: ['m'], texErrors: ['x'] },
    { id: 'c', status: 'nobuild', missing: ['odd.sty'] },
    { id: 'e', status: 'partial', labels: 2, same: 1, differ: [], unsure: [], missing: ['x'] },
    { id: 'd', status: 'nobuild', missing: ['odd.sty', 'fig.pdf'] },
  ];
  const prev = { papers: [{ id: 'a', status: 'differs', differ: [{}] }, { id: 'b', status: 'same' }] };
  const { summary, changes } = N.summarise(papers, prev);
  assert.equal(summary.same, 1);
  assert.equal(summary.differs, 1);
  assert.equal(summary.nobuild, 2);
  assert.equal(summary.labelsDiffer, 1);
  assert.equal(summary.partial, 1);
  assert.equal(summary.labelsMissing, 2);
  assert.equal(summary.withTexErrors, 1);
  assert.deepEqual(summary.missingFiles[0], { file: 'odd.sty', papers: 2 });
  assert.deepEqual(changes.map((c) => [c.id, c.change]), [['a', 'better'], ['b', 'worse']]);
  assert.match(N.stepSummary({ set: 1, summary, papers }), /\| \[b\]\(https:\/\/arxiv.org\/abs\/b\) \| `k` 1 → 2 \(TeX errors\) \|/);
});

const haveTex = N.hasPdflatex();

test('checkPaper builds a made-up paper with pdflatex and finds the numbers agree', { skip: !haveTex && 'pdflatex is not installed' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-numtest-'));
  const src = String.raw`\documentclass{article}\usepackage{amsmath,amsthm}
\newtheorem{thm}{Theorem}[section]\newtheorem{lem}[thm]{Lemma}\numberwithin{equation}{section}
\begin{document}\section{Start}\label{s1}\begin{thm}\label{t1}x\end{thm}
\begin{equation}a\label{e1}\end{equation}\subsection{More}\begin{lem}\label{l1}y\end{lem}
\begin{enumerate}\item\label{i1}p\item\label{i2}q\end{enumerate}
\appendix\section{Extra}\label{sA}\begin{align}b\label{eA}\\c\nonumber\end{align}\end{document}`;
  const file = path.join(dir, 'paper.gz');
  fs.writeFileSync(file, zlib.gzipSync(Buffer.from(src)));
  try {
    const r = await N.checkPaper('2101.00001', file, { timeout: 60 });
    assert.equal(r.status, 'same', JSON.stringify(r));
    assert.equal(r.labels, 8);
    assert.equal(r.headings, 3);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('checkPaper reports a paper pdfLaTeX cannot build as nobuild, with the missing file', { skip: !haveTex && 'pdflatex is not installed' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-numtest-'));
  const file = path.join(dir, 'paper.gz');
  fs.writeFileSync(file, zlib.gzipSync(Buffer.from('\\documentclass{article}\\usepackage{nosuchpackagexyz}\\begin{document}\\section{A}\\label{a}\\end{document}')));
  try {
    const r = await N.checkPaper('2101.00002', file, { timeout: 60 });
    assert.equal(r.status, 'nobuild');
    assert.deepEqual(r.missing, ['nosuchpackagexyz.sty']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/** checkPaper on a made-up source: { 'main.tex': text, … } (one file is gzipped as arXiv does; more are tarred). */
async function checkFiles(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-numtest-'));
  const file = path.join(dir, 'paper.src');
  const names = Object.keys(files);
  if (names.length === 1) fs.writeFileSync(file, zlib.gzipSync(Buffer.from(files[names[0]])));
  else {
    const blocks = [];
    for (const [name, text] of Object.entries(files)) {
      const data = Buffer.from(text);
      const h = Buffer.alloc(512);
      h.write(name, 0);
      h.write('0000644\0', 100); h.write('0000000\0', 108); h.write('0000000\0', 116);
      h.write(data.length.toString(8).padStart(11, '0') + '\0', 124);
      h.write('00000000000\0', 136); h.write('        ', 148); h.write('0', 156); h.write('ustar\0', 257); h.write('00', 263);
      let sum = 0;
      for (const b of h) sum += b;
      h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
      blocks.push(h, data, Buffer.alloc((512 - (data.length % 512)) % 512));
    }
    blocks.push(Buffer.alloc(1024));
    fs.writeFileSync(file, zlib.gzipSync(Buffer.concat(blocks)));
  }
  try {
    return await N.checkPaper('2101.00003', file, { timeout: 60 });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('checkPaper keeps headings of \\include\'d files in order', { skip: !haveTex && 'pdflatex is not installed' }, async () => {
  const r = await checkFiles({
    'main.tex': '\\documentclass{article}\\begin{document}\\section{First}\\label{a}\\include{second}\\section{Third}\\label{c}\\end{document}',
    'second.tex': '\\section{Second}\\label{b}',
  });
  assert.equal(r.status, 'same', JSON.stringify(r));
  assert.equal(r.headingsSame, 3);
});

test('checkPaper marks a paper built with a non-fatal TeX error', { skip: !haveTex && 'pdflatex is not installed' }, async () => {
  const r = await checkFiles({ 'main.tex': '\\documentclass{article}\\begin{document}\n\\nosuchcommandxyz\\section{A}\\label{a}\\end{document}' });
  assert.equal(r.status, 'same', JSON.stringify(r));
  assert.ok(r.texErrors && r.texErrors.some((e) => /Undefined control sequence/.test(e)), JSON.stringify(r.texErrors));
});

test('checkPaper: a label TeXglass does not find makes the paper partial, not same', { skip: !haveTex && 'pdflatex is not installed' }, async () => {
  // a \newlabel written straight to the .aux, which TeXglass has no way to see
  const r = await checkFiles({ 'main.tex': '\\documentclass{article}\\begin{document}\\section{A}\\label{a}\\makeatletter\\immediate\\write\\@auxout{\\string\\newlabel{zz}{{9}{1}}}\\makeatother\\end{document}' });
  assert.equal(r.status, 'partial', JSON.stringify(r));
  assert.deepEqual(r.missing, ['zz']);
  assert.equal(r.same, 1);
});

test('checkPaper reads an \\include\'d file with a UTF-8 name', { skip: !haveTex && 'pdflatex is not installed' }, async () => {
  const r = await checkFiles({
    'main.tex': '\\documentclass{article}\\begin{document}\\section{A}\\label{a}\\include{résultats}\\end{document}',
    'résultats.tex': '\\section{B}\\label{b}',
  });
  assert.equal(r.status, 'same', JSON.stringify(r));
  assert.equal(r.labels, 2, JSON.stringify(r));
  assert.equal(r.headingsSame, 2);
});

test('checkPaper builds a main file in a folder whose \\input paths start at the archive root', { skip: !haveTex && 'pdflatex is not installed' }, async () => {
  const r = await checkFiles({
    'src/main.tex': '\\documentclass{article}\\begin{document}\\section{A}\\label{a}\\input{sections/intro}\\end{document}',
    'sections/intro.tex': '\\section{B}\\label{b}',
  });
  assert.equal(r.status, 'same', JSON.stringify(r));
  assert.equal(r.labels, 2);
});

test('checkPaper reads UTF-8 label keys from the .aux', { skip: !haveTex && 'pdflatex is not installed' }, async () => {
  const r = await checkFiles({ 'main.tex': '\\documentclass{article}\\usepackage[utf8]{inputenc}\\begin{document}\\section{A}\\label{sec:résultats}\\end{document}' });
  assert.equal(r.status, 'same', JSON.stringify(r));
  assert.equal(r.labels, 1);
});
