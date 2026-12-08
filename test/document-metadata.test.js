'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const TeXglass = require('../src/texglass.js');

const render = (src) => TeXglass.render(src, { today: 'TODAY' });

test('Springer journal institute metadata stays with the title and preserves distinct affiliations', () => {
  const result = render(String.raw`\documentclass{svjour3}
\begin{document}
\title{A title}
\author{Ada Example \and Sam Example}
\institute{A. Example \at First Institute\\ \email{ada@example.com}
\and S. Example \at Second Institute}
\maketitle
\begin{abstract}Next paragraph.\end{abstract}
\end{document}`);
  assert.match(result.html, /class="author">Ada Example.*class="author">Sam Example/s);
  assert.match(result.html, /class="institutes|class="keywords institutes/);
  assert.match(result.html, /A\. Example<br>First Institute<br>\s*<a href="mailto:ada@example\.com">ada@example\.com<\/a><br><br>S\. Example<br>Second Institute/);
  assert.equal((result.html.match(/First Institute/g) || []).length, 1);
  assert.ok(result.html.indexOf('First Institute') < result.html.indexOf('Next paragraph'));
  for (const name of ['institute', 'at', 'and']) assert.ok(!result.unknownCommands.includes('\\' + name), name);
});

test('a custom institute definition in an ordinary article remains a macro', () => {
  const result = render(String.raw`\documentclass{article}
\newcommand{\institute}[1]{I name #1.}
\begin{document}\institute{Example}\end{document}`);
  assert.match(result.html, /I name Example\./);
});

test('REVTeX places PACS below the abstract and respects its display options', () => {
  function physics(documentClass, opts) {
    return render('\\documentclass[' + opts + ']{' + documentClass + '}\n' + String.raw`\begin{document}
\title{Physics title}
\author{An Author}
\begin{abstract}Abstract body.\end{abstract}
\pacs{04.62.+v, 04.60.-m}
\maketitle
\section{Introduction}Text
\end{document}`);
  }
  const visible = physics('revtex4', 'aps,showpacs,twocolumn');
  assert.match(visible.html, /Physics title.*Abstract body\..*PACS:<\/span> 04\.62\.\+v, 04\.60\.-m.*Introduction/s);
  assert.ok(!visible.unknownCommands.includes('\\pacs'));
  for (const result of [
    physics('revtex4-1', 'aps'), physics('revtex4-1', 'showpacs,noshowpacs'), physics('revtex4-2', 'showpacs'),
  ]) {
    assert.doesNotMatch(result.html, /04\.62|PACS:/);
    assert.ok(!result.unknownCommands.includes('\\pacs'));
  }
});

test('native REVTeX bibliography field wrappers keep values, years, and working links', () => {
  const result = render(String.raw`\begin{document}
See \cite{one}.
\begin{thebibliography}{10}
\providecommand\bibinfo[0]{\@secondoftwo}
\bibitem[Last(2020{\natexlab{a}})]{one}
\BibitemOpen
\bibfield{author}{\bibinfo{author}{\bibfnamefont{A.}~\bibnamefont{Last}}},
\href{\doibase 10.1103/Example.1}{\bibinfo{journal}{A Journal}},
\bibinfo{year}{2020{\natexlab{a}}},
\href@noop{}{Plain} and \Eprint{https://arxiv.org/abs/1910.00257}{arXiv:1910.00257}\BibitemShut{NoStop}
\end{thebibliography}
\end{document}`);
  assert.match(result.html, /href="#bib-\d+">Last\(2020a\)<\/a>/);
  assert.match(result.html, /A\.\s*(?:&nbsp;| )\s*Last/);
  assert.match(result.html, /href="https:\/\/doi\.org\/10\.1103\/Example\.1">A Journal/);
  assert.match(result.html, /2020a, Plain and <a [^>]*href="https:\/\/arxiv\.org\/abs\/1910\.00257">arXiv:1910\.00257<\/a>\./);
  assert.doesNotMatch(result.html, /authorauthor|journalA Journal|year2020|NoStop/);
  assert.equal(result.unknownCommands.length, 0);
});

test('bibliography-only helpers leave unknown commands and custom macros outside their scope alone', () => {
  const src = String.raw`\newcommand{\bibinfo}[2]{#2 (#1)}
\begin{document}
\bibinfo{note}{Before}
\begin{thebibliography}{1}\bibitem{a}\bibinfo{note}{Reference}\end{thebibliography}
\bibinfo{note}{After}. \natexlab{Z}
\end{document}`;
  const result = render(src);
  assert.match(result.html, /Before \(note\).*Reference \(note\).*After \(note\)/s);
  assert.ok(result.unknownCommands.includes('\\natexlab'));
});


test('A&A and LNCS keep affiliation markers attached to authors and institutions', () => {
  for (const cls of ['aa', 'llncs']) {
    const result = render('\\documentclass{' + cls + '}\n' + String.raw`\begin{document}
\title{Example}
\author{Ada\inst{1,2} \and Sam\inst{2}}
\institute{Example A \and {Example B, \email{sam\_research@example.com}}}
\maketitle\end{document}`);
    assert.match(result.html, /Ada<sup>1,2<\/sup>.*Sam<sup>2<\/sup>/s);
    assert.match(result.html, /<sup>1<\/sup> Example A<br><br><sup>2<\/sup> Example B/);
    assert.match(result.html, /href="mailto:sam_research@example\.com"/);
    for (const name of ['inst', 'institute', 'and']) assert.ok(!result.unknownCommands.includes('\\' + name));
  }
});
