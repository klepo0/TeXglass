'use strict';
// Rendering gaps found on the render dashboard (December 2026 round): each
// case is a made-up example of a construction that papers use.
const test = require('node:test');
const assert = require('node:assert/strict');
const katex = require('katex');
const TeXglass = require('../src/texglass.js');

const render = (body, preamble = '') => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    return TeXglass.render(`\\documentclass{article}\n${preamble}\n\\begin{document}\n${body}\n\\end{document}`, {
      renderMath: (tex, displayMode, macros) => katex.renderToString(tex, { displayMode, macros, throwOnError: true, strict: 'ignore' }),
    }).html;
  } finally {
    console.warn = warn;
  }
};
const clean = (html) => {
  assert.doesNotMatch(html, /math-error|katex-error/);
  // KaTeX draws commands it does not know in red
  assert.doesNotMatch(html, /color:#cc0000/);
};

test('a table whose cells hold diagrams is drawn as a grid with its rules', () => {
  const html = render(String.raw`\[\begin{array}{c|c}
\hline
a & $\begin{tikzcd}[ampersand replacement=\&] X \arrow[r] \& Y \end{tikzcd}$ \\[6pt]
b & \begin{tikzpicture}\draw (0,0) -- (1,1);\end{tikzpicture} \\ \hline
\end{array}\]`, '\\usepackage{tikz-cd}');
  clean(html);
  assert.match(html, /class="diagram-grid"/);
  assert.equal((html.match(/class="diagram-cell"/g) || []).length, 4);
  assert.match(html, /tg-cd/);
  assert.match(html, /tg-tikz/);
  assert.match(html, /border-right:1px solid currentColor/);
  assert.match(html, /border-top:1px solid currentColor/);
});

test('a one-column array of diagrams is still unwrapped', () => {
  const html = render(String.raw`\[\begin{array}{c}\begin{tikzcd} X \arrow[r] & Y \end{tikzcd}\\ \begin{tikzcd} Z \end{tikzcd}\end{array}\]`, '\\usepackage{tikz-cd}');
  clean(html);
  assert.doesNotMatch(html, /diagram-grid/);
});

test('xy-pic pictures (\\xy … \\endxy and the xy environment) are drawn', () => {
  const html = render(String.raw`\[\begin{xy}
0;<1pt,0pt>:<0pt,-1pt>::
(0,0) *+{A} ="a", (60,0) *+{B} ="b", (30,40) *+{C} ="c",
"a", {\ar@{->}, "b"}, {\ar@{~>}, "c"},
\end{xy}\]
\begin{equation}
{\xy (0,0)*{}="T"; (10,-10)*{\circ}="R";
"T";"R" **\dir{--}; "T"+(0,-3)*{_{x}};
(0,5); (8,5)**\crv{(4,8)};
\endxy}
\end{equation}`, '\\usepackage[all]{xy}');
  clean(html);
  assert.equal((html.match(/tg-diagram tg-tikz/g) || []).length, 2);
  assert.doesNotMatch(html, /xy-pic picture/);
});

test('xy-pic it cannot read falls back to its source', () => {
  const html = render(String.raw`\[\xy (0,0)*{A}; \somethingelse \endxy\]`, '\\usepackage[all]{xy}');
  assert.match(html, /xy-pic picture/);
});

test('xy-pic frames, sides and dots are kept; modifiers it cannot draw fall back', () => {
  const T = require('../src/tikz.js');
  assert.match(T.xyToTikz(String.raw`(0,0)*[F-]{A};(10,0)*{B}`), /\\node\[inner sep=1pt,draw\] \(xy0\)[^\n]*\{\$A\$\};\n\\node\[inner sep=1pt\] \(xy1\)/);
  assert.match(T.xyToTikz(String.raw`(0,0)*+[o][F.]{A}`), /\\node\[inner sep=4pt,circle,draw,dotted\]/);
  assert.match(T.xyToTikz(String.raw`(0,0)*!L{A}`), /anchor=west/);
  assert.match(T.xyToTikz(String.raw`(0,0)*\dir{*}`), /\\fill \(0pt,0pt\) circle/);
  for (const bad of [String.raw`(0,0)*[F=]{A}`, String.raw`(0,0)*[Fsomething]{A}`, String.raw`(0,0)*!<2pt,0pt>{A}`, String.raw`(0,0)*\dir{x}`]) assert.equal(T.xyToTikz(bad), null, bad);
  const html = render(String.raw`\[\xy (0,0)*[F-]{A};(10,0)*{B} **\dir{-} \endxy\]`, '\\usepackage[all]{xy}');
  clean(html);
  assert.match(html, /tg-diagram tg-tikz/);
  assert.match(render(String.raw`\[\xy (0,0)*[Fx]{A} \endxy\]`, '\\usepackage[all]{xy}'), /xy-pic picture/);
});

test('pb-diagram diagrams are drawn as commutative diagrams', () => {
  const html = render(String.raw`\begin{equation}
\begin{diagram}
\node[2]{A} \arrow{sw,t}{f} \arrow{s,r,..}{g} \\
\node{B} \arrow{e,b}{h} \node{C}
\end{diagram}
\end{equation}`, '\\usepackage{pb-diagram}');
  clean(html);
  assert.match(html, /tg-cd/);
  assert.match(html, /grid-template-columns:repeat\(2,auto\)/);
  assert.doesNotMatch(html, /commutative diagram\]/);
});

const cdArrows = (html) => {
  const m = /data-cd="([^"]*)"/.exec(html);
  assert.ok(m, 'a tikzcd diagram');
  return JSON.parse(m[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&')).arrows;
};

test('pb-diagram arrow parts keep their heads, tails and invisible shafts', () => {
  const html = render(String.raw`\[\begin{diagram}
\node{A} \arrow{e,t,<>}{f} \node{B} \arrow{e,!} \node{C} \arrow{e,b,1J}{i} \node{D} \\
\node{E} \arrow{e,=} \node{F} \arrow{e,A} \node{G} \arrow{e,tb,T}{u}{v} \node{H}
\end{diagram}\]`, '\\usepackage{pb-diagram}');
  clean(html);
  const a = cdArrows(html);
  assert.equal(a.length, 6);
  assert.deepEqual([a[0].head, a[0].tail], ['to', 'to']);
  assert.equal(a[1].ph, 1);
  assert.equal(a[2].tail, 'hook');
  assert.equal(a[3].dbl, 1);
  assert.equal(a[4].head, '2h');
  assert.equal(a[5].tail, 'bar');
  assert.equal(a[2].L[0].p, 0.25); // 1: the label near the start
  assert.equal(a[5].L.length, 2); // tb: a label on each side
  assert.notEqual(a[5].L[0].s, a[5].L[1].s);
});

test('pb-diagram arrows it cannot draw fall back to the source', () => {
  const html = render(String.raw`\[\begin{diagram}
\node{A} \arrow{e,t,S}{f} \node{B}
\end{diagram}\]`, '\\usepackage{pb-diagram}');
  assert.doesNotMatch(html, /data-cd=/);
  assert.match(html, /commutative diagram\]/);
});

test('diagxy arrows of an unknown kind leave the shape as written', () => {
  const html = render('\\[\\square/~>`->`->`->/[A`B`C`D;f`g`h`k]\\]', '\\usepackage{diagxy}');
  assert.doesNotMatch(html, /tg-cd/);
});

test('diagxy squares and triangles become commutative diagrams; \\square alone stays a symbol', () => {
  // backquotes separate diagxy's objects, so this source is a plain string
  const html = render('$\\square$ and\n' +
    '\\[\\square/>->`->`->>`=/[A`B`C`D;f`g`h`k] \\qquad \\qtriangle<1`1`1;>[X`Y`Z;f`g`h]\\]\n' +
    '\\[\\Atrianglepair[W`X`P`Y;f`h`g`p`q]\\]', '\\usepackage{diagxy}');
  clean(html);
  assert.equal((html.match(/tg-diagram tg-cd/g) || []).length, 3);
  assert.match(html, /math-inline" data-tex="\\square"/);
});

test('inline TikZ symbols inside \\operatorname, with TeX\'s bare "." for 0', () => {
  const html = render(String.raw`$\always p$`, String.raw`\usepackage{tikz}
\providecommand{\boxsym}{\operatorname{%
  \tikz[baseline]{\draw[line width=.12ex] (0ex,-.2ex) -- (0ex,1.3ex) -- (1.5ex,1.3ex) -- (1.5ex,.-.2ex) -- cycle;}}}
\DeclareMathOperator{\always}{\boxsym}`);
  clean(html);
  assert.match(html, /tg-tree|#a5/);
});

test('operators declared through \\expandafter\\DeclareMathOperator\\csname', () => {
  const html = render(String.raw`$\Hom(A,B) \cong \Ext^1(C, D)$`, String.raw`\usepackage{amsmath}
\newcommand{\newoperator}[1]{\expandafter\DeclareMathOperator\csname #1\endcsname{\operatorname{#1}}}
\newoperator{Hom}
\newoperator{Ext}`);
  clean(html);
});

test('an xparse command that draws a diagram picks its branch first', () => {
  const html = render(String.raw`\[\exact*{A}{B}{C}.\]`, String.raw`\usepackage{xparse,tikz-cd}
\DeclareDocumentCommand{\exact}{s mmmm}{\IfBooleanTF{#1}{%
\begin{tikzcd}[ampersand replacement=\&] 1 \& #2 \& #3 \& #4 \& 1#5 \end{tikzcd}}{%
\begin{tikzcd}[ampersand replacement=\&] 0 \& #2 \& #3 \& #4 \& 0#5 \end{tikzcd}}}`);
  clean(html);
  assert.match(html, /tg-cd/);
});

test('counters stepped inside an equation number its tag', () => {
  const html = render(String.raw`\section{One}
\begin{equation} x \end{equation}
\begin{equation*}\subeqn\label{a} a=b \end{equation*}
\[ \subeqn\label{b} c \]
See \eqref{a} and \eqref{b}.`, String.raw`\usepackage{amsmath}
\numberwithin{equation}{section}
\newcounter{subeqn}
\renewcommand{\thesubeqn}{\theequation\alph{subeqn}}
\newcommand{\subeqn}{\refstepcounter{subeqn}\tag{\thesubeqn}}
\makeatletter\@addtoreset{subeqn}{equation}\makeatother`);
  clean(html);
  assert.match(html, />\(1\.1a\)</);
  assert.match(html, />\(1\.1b\)</);
});

test('expl3 look-ahead tests are decided by what follows the macro', () => {
  const html = render(String.raw`Words, \eg more words. A list, \eg. Then \testpeek. and \testpeek next.`, String.raw`\usepackage{expl3}
\ExplSyntaxOn
\newcommand\abbrev[1]{\peek_meaning:NTF . {#1\@}{\peek_catcode:NTF a {#1.\@ }{#1.\@}}}
\newcommand\testpeek{\peek_meaning:NTF . {YES}{NO}}
\ExplSyntaxOff
\def\eg{\abbrev{e.g}}`);
  clean(html);
  assert.match(html, /Words, e\.g\. ?more words/);
  assert.match(html, /A list, e\.g\. Then/);
  assert.doesNotMatch(html, /e\.g\.\./);
  assert.match(html, /Then YES\. and NO ?next/);
  assert.doesNotMatch(html, /class="math/);
});

test('expl3 peeks that cannot be decided are left as they are', () => {
  const html = render(String.raw`A \maybe\relax{} B`, String.raw`\usepackage{expl3}
\ExplSyntaxOn
\newcommand\maybe{\peek_meaning:NTF \relax {YES}{NO}}
\ExplSyntaxOff`);
  assert.match(html, /<code class="tex-undecided">\\peek_meaning:NTF \\relax \{YES\}\{NO\}<\/code>/);
});

test('a \\middle whose \\left is across a diagram', () => {
  const html = render(String.raw`\begin{align*}
N & := \left\{ x \,\middle|\, \begin{tikzcd}[ampersand replacement=\&] A \arrow[r] \& B \end{tikzcd} \right\}
\end{align*}`, '\\usepackage{amsmath,tikz-cd}');
  clean(html);
});

test('references passed to other macros are not maths, and \\hyperref works in formulas', () => {
  const html = render(String.raw`\section{S}\label{sec:a_b}
See \secref{a_b}. $x = 1 \text{ by \hyperref[sec:a_b]{that}}$`, String.raw`\usepackage{hyperref}
\newcommand{\HLink}[2]{\hyperref[#2]{#1~\ref*{#2}}}
\newcommand{\secref}[1]{\HLink{Section}{sec:#1}}`);
  clean(html);
  assert.match(html, /See <a class="ref"/);
});

test('\\definecolor inside a formula draws nothing', () => {
  const html = render(String.raw`\[\definecolor{qq}{rgb}{0.5,0.5,0.5} x\]`, '\\usepackage{xcolor}');
  clean(html);
});

// Older papers (render dashboard set 5): AMS-TeX, plain TeX fonts and displays.
const renderDoc = (src) => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    return TeXglass.render(src, {
      renderMath: (tex, displayMode, macros) => katex.renderToString(tex, { displayMode, macros, throwOnError: true, strict: 'ignore' }),
    }).html;
  } finally {
    console.warn = warn;
  }
};

test('an AMS-TeX paper reads as LaTeX: top matter, heads, statements, proofs, lists and references', () => {
  const html = renderDoc(String.raw`\input amstex
\documentstyle{amsppt}
\define\R{{\Bbb R}}
\redefine\e{\varepsilon}
\topmatter
\title A made-up title\endtitle
\author A. Writer\endauthor
\thanks Supported by a made-up grant.\endthanks
\abstract We look at $\R$.\endabstract
\endtopmatter
\document
\head 1. Start\endhead
\proclaim{Theorem 1.1} Let $x\in\R$ and $\e>0$. Then
$$\align a &= b \tag 1.1\\ c &= \cases 1 & x>0\\ 0 & \text{else}\endcases \tag 1.2\endalign$$
and $\sum\Sb i<j\\ i\ne k\endSb a_{ij} = \pmatrix 1&2\\3&4\endpmatrix$.
\endproclaim
\demo{Proof} See \cite{2}.\enddemo
\definition{Definition 1.2} A word.\enddefinition
\roster
\item first
\item"(b)" second
\endroster
\Refs
\ref\no 1 \by A. Bee \paper On things \jour J. Things \vol 3 \yr 1990 \pages 1--10\endref
\ref\no 2 \bysame \book A book \publ Press \yr 1991\endref
\endRefs
\enddocument`);
  clean(html);
  assert.match(html, /<h1 class="doc-title">A made-up title<\/h1>/);
  // no date (amsppt prints none unless given); the thanks note sits by the names
  assert.doesNotMatch(html, /doc-date/);
  // the abstract under the title, as amsppt sets it
  assert.ok(html.indexOf('doc-title') < html.indexOf('class="abstract"'));
  assert.match(html, /<h2[^>]*>1\. Start<\/h2>/);
  assert.match(html, /class="theorem thm-plain[^"]*"[^>]*><p><span class="thm-head"><span class="thm-name">Theorem 1\.1<\/span>/);
  assert.match(html, /thm-definition[\s\S]*Definition 1\.2/);
  // the author's numbers, \tag 1.1 braced
  assert.match(html, /\\tag\{1\.1\}/);
  assert.match(html, /\\begin\{align\*\}/);
  assert.match(html, /\\begin\{cases\}/);
  assert.match(html, /\\substack\{i&lt;j\\\\ i\\ne k\}/);
  assert.match(html, /\\begin\{pmatrix\}/);
  assert.match(html, /<span class="proof-head">Proof\.<\/span>/);
  // an AMS-TeX proof ends where the author says: no ∎ added
  assert.doesNotMatch(html, /class="qed"/);
  assert.match(html, /<li[^>]*>[\s\S]*\(b\)[\s\S]*second/);
  assert.match(html, /On things/);
  assert.match(html, /<strong>3<\/strong>|<b>3<\/b>/);
  assert.match(html, /class="authors"[\s\S]*made-up grant/);
  assert.doesNotMatch(html, /\\endref|\\endRefs|\\head|amsppt/);
});

test('a copy of amsppt.sty pasted into an AMS-TeX paper is left out', () => {
  const html = renderDoc(String.raw`\input amstex
\def\filename{amsppt.sty}
\def\fileversion{2.1c}
\def\topmatter{\loadextrafonts@ \let\topmatter\relax}
\endinput
\documentstyle{amsppt}
\document
Text with $x^2$.
\enddocument`);
  clean(html);
  assert.match(html, /Text with/);
  assert.doesNotMatch(html, /loadextrafonts|fileversion/);
});

test('AMS-TeX displays in a LaTeX paper', () => {
  const html = render(String.raw`$$\gather a=b\\ c=d\endgather$$
$$x = \alignat 2 a&=b &\quad c&=d\endalignat$$
\[\bigcap\begin{Sb} j=1 \\ j\ne i\end{Sb}^n A_j = {\dsize\sum} \roman{d} x + \fracwithdelims(){a}{b} + \boldkey x\]`);
  clean(html);
  assert.match(html, /\\begin\{gather\*\}/);
  assert.match(html, /\\begin\{alignedat\}\{2\}/);
});

test('plain TeX fonts loaded with \\font draw in their alphabets, also inside a text box', () => {
  const html = render(String.raw`$\germ g + {\tenmsb R} + {\baron C}^N + {\bigbf x}$ and {\bigbf bold} text`,
    String.raw`\font\germ=eufm10 \font\tenmsb=msbm10 scaled\magstep1 \font\bigbf=cmbx10 at 12pt
\newcommand{\baron}[1]{\mbox{\tenmsb #1}}`);
  clean(html);
  assert.match(html, /mathfrak/);
  assert.match(html, /mathbb/);
  assert.match(html, /<strong>bold<\/strong>/);
});

test('plain TeX: \\cases with $…$ in its text column, \\mathaccent, font families and \\newif setters in formulas', () => {
  const html = render(String.raw`$$\chi(s) = \cases{1 &if $s\in A$\cr 0 &otherwise.}$$
$$ {\textfont1=\teneufm\scriptfont1=\seveneufm \gamma} + {\mathaccent"705E x} + \mathaccent20 y + \new z$$
$\mbox{\Bbb R}^n$`, String.raw`\newif\ifold \oldtrue \def\new{\oldfalse}`);
  clean(html);
  assert.match(html, /mtext[\s\S]*otherwise/);
  // \mathaccent"705E is a hat, 20 (hex 14) a check
  assert.match(html, /\^/);
  assert.match(html, /ˇ/);
});

test('literal code showing AMS-TeX is left as written, and does not make a paper AMS-TeX', () => {
  const html = renderDoc(String.raw`\documentclass{article}
\begin{document}
\begin{verbatim}
\input amstex
\define\foo{sample}
\head Sample\endhead
$$\align a&=b\endalign$$
\end{verbatim}
Inline \verb|\cases x\endcases| and \lstinline{\pmatrix 1\endpmatrix} too.
\end{document}`);
  assert.match(html, /\\input amstex\n\\define\\foo\{sample\}\n\\head Sample\\endhead\n\$\$\\align a&amp;=b\\endalign\$\$/);
  assert.match(html, /<code>\\cases x\\endcases<\/code>/);
  assert.match(html, /\\pmatrix 1\\endpmatrix/);
  assert.doesNotMatch(html, /\\section\*|\\def\\foo|begin\{align|begin\{cases\}|begin\{pmatrix\}/);
});

test('AMS-TeX blocks keep their places in the source (sourceMap)', () => {
  const src = '\\input amstex\n\\document\nHello world.\n\n\\head 1. Start\\endhead\nMore text.\n\n' +
    '\\proclaim{Theorem 1} Fine.\\endproclaim\n\n$$\\align a&=b\\tag 1\\endalign$$\n\\enddocument\n';
  const warn = console.warn;
  console.warn = () => {};
  let html;
  try {
    html = TeXglass.render(src, {
      sourceMap: true,
      renderMath: (tex, displayMode, macros) => katex.renderToString(tex, { displayMode, macros, throwOnError: true, strict: 'ignore' }),
    }).html;
  } finally {
    console.warn = warn;
  }
  const blocks = [...html.matchAll(/data-s="(\d+)" data-e="(\d+)"/g)].map((m) => src.slice(+m[1], +m[2]));
  assert.deepEqual(blocks, ['Hello world.', '\\head 1. Start\\endhead', 'More text.',
    '\\proclaim{Theorem 1} Fine.\\endproclaim', '$$\\align a&=b\\tag 1\\endalign$$']);
});

test('commands that journal classes define work in formulas: gtart \\co, REVTeX 3 \\bbox, \\case, \\alt', () => {
  const gt = TeXglass.render('\\documentclass{gtart}\n\\begin{document}\nA map $f\\co X\\to Y$.\n\\end{document}', {
    renderMath: (tex, displayMode, macros) => katex.renderToString(tex, { displayMode, macros, throwOnError: true, strict: 'ignore' }),
  }).html;
  clean(gt);
  assert.match(gt, /:/);
  const rev = TeXglass.render('\\documentstyle[prl,aps]{revtex}\n\\begin{document}\nThe field $\\bbox{v}$ has $\\case{1}{2}$ and $x\\alt 3$.\n\\end{document}', {
    renderMath: (tex, displayMode, macros) => katex.renderToString(tex, { displayMode, macros, throwOnError: true, strict: 'ignore' }),
  }).html;
  clean(rev);
  assert.match(rev, /≲/);
  // the paper's own definition wins over the class's
  const own = TeXglass.render('\\documentclass{gtart}\n\\newcommand{\\co}{\\circ}\n\\begin{document}\n$f\\co g$\n\\end{document}', {
    renderMath: (tex, displayMode, macros) => katex.renderToString(tex, { displayMode, macros, throwOnError: true, strict: 'ignore' }),
  }).html;
  assert.match(own, /∘/);
  // other classes leave \co alone
  const plain = render('$f\\co g$');
  assert.match(plain, /math-error|katex-error/);
});

test('a tabbing environment is a borderless table: stops, \\kill, indents, flush right', () => {
  const html = render(String.raw`\begin{tabbing}
Step \= first \= second \kill
1. \> set $x_0 = 0$ \> start \\
\+ \> loop $x_{n+1} = f(x_n)$ \\
\> stop \- \\
\< back \> one \` \textit{(right)} \\
done, with \a=o
\end{tabbing}`);
  clean(html);
  const rows = html.match(/<tr[^>]*>.*?<\/tr>/g);
  assert.equal(rows.length, 6);
  // the \kill line keeps its widths but is hidden
  assert.match(rows[0], /^<tr style="visibility:collapse" aria-hidden="true">/);
  assert.match(rows[0], />Step<.*>first<.*>second</);
  assert.match(rows[1], /^<tr><td[^>]*>1\.<\/td><td[^>]*>set <span class="math/);
  // \+ indents the lines after it by one stop, \- outdents the ones after it
  assert.match(rows[2], /^<tr><td[^>]*>.*loop/);
  assert.match(rows[3], /^<tr><td colspan="1"><\/td>/);
  // \< starts the line one stop left; \` sets the rest flush right
  assert.match(rows[4], /^<tr><td[^>]*>back<\/td><td[^>]*>one<\/td><td colspan="\d+" style="text-align:right/);
  // \a= is the macron accent
  assert.match(rows[5], /done, with (ō|o\u0304)/);
  assert.doesNotMatch(html, /\\[=>`]/);
});

test('tab controls inside \\verb in a tabbing line stay literal text', () => {
  const html = render(String.raw`\begin{tabbing}
Next \> \verb|\kill| stays \\
Then \> \verb|\>| and \verb|\+| \\
Last \> line
\end{tabbing}`);
  clean(html);
  const rows = html.match(/<tr[^>]*>.*?<\/tr>/g);
  assert.equal(rows.length, 3);
  for (const row of rows) assert.match(row, /^<tr>/); // none collapsed
  assert.match(rows[0], /<code[^>]*>\\kill<\/code> stays/);
  assert.equal((rows[1].match(/<td/g) || []).length, 2);
  assert.match(rows[1], /<code[^>]*>\\&gt;<\/code> and <code[^>]*>\\\+<\/code>/);
  // \+ inside \verb did not indent the next line
  assert.match(rows[2], /^<tr><td[^>]*>Last<\/td>/);
});

test('tabbing keeps blank lines and sets flush-right text at the right margin', () => {
  const html = render(String.raw`\begin{tabbing}
first \= column \\ \\
second \> column \\
left \` right \> more
\end{tabbing}`);
  clean(html);
  const rows = html.match(/<tr[^>]*>.*?<\/tr>/g);
  assert.equal(rows.length, 4);
  // \\ \\ leaves a blank line between the two
  assert.match(rows[1], /^<tr><td colspan="\d+" style="padding:0">&nbsp;<\/td><\/tr>$/);
  // the table spans the line; a filler column takes the spare width
  assert.match(html, /<table class="tabbing" style="[^"]*width:100%/);
  assert.match(rows[2], /style="width:100%;padding:0"><\/td><\/tr>$/);
  // everything after \` sits right-aligned in the last cell
  assert.match(rows[3], /<td[^>]*>left<\/td><td colspan="2" style="text-align:right[^"]*width:100%">right more<\/td>/);
});

test('a tabbing inside a tabbing cell keeps its own indents', () => {
  const html = render(String.raw`\begin{tabbing}
Outer \> \begin{minipage}{5cm}\begin{tabbing}in \= x \+ \\ deeper\end{tabbing}\end{minipage} \\
next \> line
\end{tabbing}`);
  clean(html);
  const outer = html.match(/<table class="tabbing"[^>]*><tbody>(.*)<\/tbody><\/table><\/div>$/s);
  assert.ok(outer);
  // the inner \+ indents the inner "deeper" line, not the outer "next" line
  assert.match(html, /<tr><td colspan="1"><\/td><td[^>]*>deeper<\/td><\/tr>/);
  assert.match(html, /<tr><td[^>]*>next<\/td><td[^>]*>line<\/td><\/tr>/);
});

test('a tabbing line break followed by the word begin is still a line break', () => {
  const html = render(String.raw`\begin{tabbing}
first \= value \\begin{here} \> next \\
last \> row
\end{tabbing}`);
  const rows = html.match(/<tr[^>]*>.*?<\/tr>/g);
  assert.equal(rows.length, 3);
  assert.match(rows[1], /begin.*here.*<\/td><td[^>]*>next<\/td>/);
  assert.match(rows[2], /<td[^>]*>last<\/td><td[^>]*>row<\/td>/);
});

test('a tabbing line break followed by the word verb is still a line break', () => {
  const html = render(String.raw`\begin{tabbing}
first \= value \\verb \> next \\ last \> row
\end{tabbing}`);
  const rows = html.match(/<tr[^>]*>.*?<\/tr>/g);
  assert.equal(rows.length, 3);
  assert.match(rows[1], /verb<\/td><td[^>]*>next<\/td>/);
  assert.match(rows[2], /<td[^>]*>last<\/td><td[^>]*>row<\/td>/);
});

test('a % inside \\url{…} or the address of \\href is part of the address, not a comment', () => {
  const html = render(String.raw`See \url{https://x.org/a_b%20c#top} and \href{https://y.org/?q=a%3Db}{the 50\% page}. After the links.
% a real comment that stays hidden
Next line.`);
  assert.match(html, /<a class="url" href="https:\/\/x\.org\/a_b%20c#top">https:\/\/x\.org\/a_b%20c#top<\/a>/);
  assert.match(html, /href="https:\/\/y\.org\/\?q=a%3Db">the 50% page<\/a>\. After the links\./);
  assert.match(html, /Next line\./);
  assert.ok(!/real comment/.test(html));
});

test('a \\url{… still being typed (no closing brace on its line) leaves the rest of the paper alone', () => {
  const html = render(String.raw`Draft \url{https://x.org/a%20b
% a real comment that stays hidden
Next line. A closed one: \url{https://x.org/c\}d}.`);
  assert.ok(!/real comment/.test(html));
  assert.match(html, /Next line\./);
  let draft = '';
  for (let i = 0; i < 2000; i++) draft += 'see \\url{https://x.org/a%20b\nmore text\n';
  const t = Date.now();
  render(draft);
  assert.ok(Date.now() - t < 3000, 'many unfinished links render quickly');
});

test('\\cite[pre][post]{key} keeps the note before the citation; an empty note adds no comma', () => {
  const html = render(String.raw`\cite[see][Thm.~2]{a}, \citep[cf.][]{a}, \cite[][p.~4]{a}, \cite[]{a}.
\begin{thebibliography}{9}\bibitem{a} A. Author, Title.\end{thebibliography}`);
  assert.match(html, /<span class="cite">\[see <a href="#bib-\d+">1<\/a>, Thm\.&nbsp;2\]<\/span>/);
  assert.match(html, /<span class="cite">\[cf\. <a href="#bib-\d+">1<\/a>\]<\/span>/);
  assert.match(html, /<span class="cite">\[<a href="#bib-\d+">1<\/a>, p\.&nbsp;4\]<\/span>/);
  assert.match(html, /<span class="cite">\[<a href="#bib-\d+">1<\/a>\]<\/span>\./);
});

test('natbib author-year citations: \\citet, \\citep, \\citealt, \\citealp, \\citeauthor, \\citeyear', () => {
  const bib = String.raw`\begin{thebibliography}{9}
\bibitem[Smith(2020)]{a} A. Smith, Title, 2020.
\bibitem[{Jones et~al.(2019a)Jones, Smith, and Lee}]{b} B. Jones, Other, 2019.
\end{thebibliography}`;
  const html = render(String.raw`\citet{a}; \citet[Thm.~2]{a}; \citep{a,b}; \citep[see][p.~3]{b}; \citealt{a}; \citealp{a}; \citeauthor{b}; \citeauthor*{b}; \Citeauthor{a}; \citeyear{b}; \citeyearpar{a}; \cite{a}.
${bib}`, '\\usepackage{natbib}');
  const cites = [...html.matchAll(/<span class="cite">([\s\S]*?)<\/span>/g)].map((m) => m[1].replace(/<a href="#bib-\d+">/g, '<').replace(/<\/a>/g, '>'));
  assert.deepEqual(cites, ['<Smith (2020)>', '<Smith> (2020, Thm.&nbsp;2)', '(<Smith, 2020>; <Jones et al., 2019a>)', '(see <Jones et al., 2019a>, p.&nbsp;3)',
    '<Smith 2020>', '<Smith, 2020>', '<Jones et al.>', '<Jones, Smith, and Lee>', '<Smith>', '<2019a>', '(<2020>)', '<Smith (2020)>']);
  assert.match(html, /<span class="bib-label">Jones et al\. \(2019a\)<\/span>/);
  // set to numbers, natbib numbers the list
  const numbered = render(String.raw`\citet{b}, \citeauthor{b}.
${bib}`, '\\usepackage[numbers]{natbib}');
  assert.match(numbered, /<span class="cite">\[<a href="#bib-\d+">2<\/a>\]<\/span>, <span class="cite"><a href="#bib-\d+">Jones et al\.<\/a><\/span>/);
  assert.match(numbered, /<span class="bib-label">\[2\]<\/span>/);
  // without natbib the label is shown as written
  assert.match(render(String.raw`\cite{a}. ${bib}`), /\[<a href="#bib-\d+">Smith\(2020\)<\/a>\]/);
  // ... except the full natbib form a .bib with apalike gives, shown as apalike prints it
  const plain = render(String.raw`\cite{b}. ${bib}`);
  assert.match(plain, /\[<a href="#bib-\d+">Jones et al\., 2019a<\/a>\]/);
  assert.match(plain, /<span class="bib-label">\[Jones et al\., 2019a\]<\/span>/);
  // REVTeX 4.1/4.2 load natbib in numbers mode
  assert.match(renderDoc(String.raw`\documentclass{revtex4-2}\begin{document}\citet{b}. ${bib}\end{document}`), /\[<a href="#bib-\d+">2<\/a>\]/);
});

test('a title with formulas is plain text for the page title and file names, not KaTeX markup read as text', () => {
  const title = (t) => TeXglass.render(`\\documentclass{article}\\title{${t}}\\begin{document}\\maketitle x\\end{document}`, {
    renderMath: (tex, displayMode, macros) => katex.renderToString(tex, { displayMode, macros, throwOnError: false }),
  }).title;
  assert.equal(title(String.raw`On the $L^2$ norm of $\mathbb{R}^n$`), 'On the L² norm of ℝⁿ');
  assert.equal(title(String.raw`Rock \& Roll $<$ Jazz: $\alpha_1$-stable laws`), 'Rock & Roll < Jazz: α₁-stable laws');
  assert.equal(title(String.raw`Bounds of order $\mathcal{O}(n \log n)$`), 'Bounds of order O(n log n)');
  assert.equal(title(String.raw`The $\hbar$ expansion on $\emptyset$: $f\colon X\to Y$`), 'The ℏ expansion on ∅: f: X→ Y');
  // the paper's own macros are written out first
  const own = (pre, t) => TeXglass.render(`\\documentclass{article}${pre}\\title{${t}}\\begin{document}x\\end{document}`, {}).title;
  assert.equal(own(String.raw`\newcommand{\rate}{\alpha}`, String.raw`Estimating $\rate$`), 'Estimating α');
  assert.equal(own(String.raw`\newcommand{\nrm}[1]{\|#1\|}\newcommand{\Sp}[1][H]{L^2(#1)}`, String.raw`$\nrm{f}$ in $\Sp$`), '‖f‖ in L²(H)');
  assert.equal(own(String.raw`\newcommand{\Sp}[1][H]{L^2(#1)}\newcommand{\Pair}[2][H]{\langle{#2}\rangle_#1}`, String.raw`$\Sp[V]$, $\Pair[V]{x}$, $\Pair{y}$`), 'L²(V), ⟨x⟩_V, ⟨y⟩_H');
});

test('plain TeX \\eqalignno displays and \\newfam maths families', () => {
  const aligned = render(String.raw`$$\eqalignno{f(x) &= x^2 + 1 & (2.1)\cr g(y) &\le y & \cr}$$`);
  clean(aligned);
  assert.match(aligned, /\(2\.1\)/);
  assert.doesNotMatch(aligned, /katex-display leqno/);
  // plain TeX's \crcr ends a row too
  const crcr = render(String.raw`$$\eqalignno{a &= b & (1)\crcr c &= d & (2)\crcr}$$`);
  clean(crcr);
  assert.match(crcr, /\(1\)[\s\S]*\(2\)/);
  // the number column is maths, as in plain TeX
  const mathTag = render(String.raw`$$\eqalignno{a &= b & \alpha\cr c &= d & (1^*)\cr}$$`);
  clean(mathTag);
  assert.match(mathTag, /α/);
  // \leqalignno through the paper's own macro still numbers on the left
  assert.match(render(String.raw`\def\leftsystem#1{\leqalignno{#1}}
$$\leftsystem{a &= b & (1)\cr}$$`), /class="katex-display leqno"/);
  assert.match(render(String.raw`\let\lal\leqalignno
$$\lal{a &= b & (1)\cr}$$`), /class="katex-display leqno"/);
  // \leqalignno (and a lone \leqno) put the numbers on the left
  const left = render(String.raw`$$\leqalignno{u &= v & (3)\cr w &= z & (4)\cr}$$`);
  clean(left);
  assert.match(left, /class="katex-display leqno"/);
  assert.match(left, /\(3\)[\s\S]*\(4\)/);
  assert.match(render(String.raw`$$a = b \leqno (5)$$`), /class="katex-display leqno"/);
  assert.doesNotMatch(render(String.raw`$$a = b \eqno (5)$$`), /leqno/);
  // a family set up with a blackboard font draws its letters; family numbers are dropped
  const fam = render(String.raw`\font\tenmsb=msbm10 \newfam\msbfam \textfont\msbfam=\tenmsb
$x \in {\fam\msbfam R}$, $` + String.raw`{\fam0 sin}\,y$, $` + String.raw`{\fam\z@ d}t$`);
  clean(fam);
  assert.match(fam, /mathbb/);
  // TeX's integer assignment (=, signs) is read as part of the number, not drawn
  const mathml = (html) => Array.from(html.matchAll(/<semantics>([\s\S]*?)<annotation/g), (m) => m[1]).join('');
  for (const f of ['\\fam=-1 R', '\\fam=0 R', '\\fam = 1 R', '\\fam-1 R', '\\fam12 R']) {
    const ml = mathml(render(`$x{${f}}$`));
    assert.match(ml, /<mi>R<\/mi>/, f);
    assert.doesNotMatch(ml, /<mo>(?:=|−|-)<\/mo>|<mn>/, f);
  }
  // also when \fam comes from a macro (KaTeX expands it)
  const viaMacro = mathml(render(String.raw`\def\myfam{\fam=0 }$x{\myfam R}$`));
  assert.match(viaMacro, /<mi>R<\/mi>/);
  assert.doesNotMatch(viaMacro, /<mo>=<\/mo>|<mn>/);
  // an = before a named family keeps the family
  assert.match(mathml(render(String.raw`\font\tenmsb=msbm10 \newfam\msbfam \textfont\msbfam=\tenmsb
$x{\fam=\msbfam R}$`)), /mathvariant="double-struck"/);
  // the family switches the rest of its group, past a \relax, like the \font switch itself
  const bb = (ml) => (ml.match(/mathvariant="double-struck"/g) || []).length;
  const setup = String.raw`\font\tenmsb=msbm10 \newfam\msbfam \textfont\msbfam=\tenmsb
`;
  const group = mathml(render(setup + String.raw`$x+{\fam\msbfam R+Z}+y$`));
  assert.equal(bb(group), 2, group);
  assert.match(group, /<mi>x<\/mi>[\s\S]*<mi>y<\/mi>/);
  assert.doesNotMatch(group, /<mi mathvariant="double-struck">[xy]<\/mi>/);
  assert.equal(bb(mathml(render(setup + String.raw`$ {\fam\msbfam\relax R}$`))), 1);
  assert.equal(bb(mathml(render(setup + String.raw`$ {\tenmsb Q+C}$`))), 2);
  // ... and stops at the end of an array cell
  const cells = mathml(render(setup + String.raw`$\begin{matrix}\tenmsb N & M\end{matrix}$`));
  assert.equal(bb(cells), 1, cells);
  // ... but an environment or \left … \right inside the switch keeps its own cells and delimiters
  const inner = render(setup + String.raw`$ {\tenmsb Q+\begin{matrix}R & Z\\ N & C\end{matrix}}$`);
  clean(inner);
  assert.equal(bb(mathml(inner)), 5);
  const fenced = render(setup + String.raw`$ {\tenmsb Q+\left(R\middle| Z\right)}+y$`);
  clean(fenced);
  assert.equal(bb(mathml(fenced)), 3);
  // ... with \begingroup … \endgroup as a group, and \left/\right that come from macros
  const scoped = mathml(render(setup + String.raw`$\begingroup\tenmsb R\endgroup+x$`));
  assert.equal(bb(scoped), 1, scoped);
  assert.match(scoped, /<mi>x<\/mi>/);
  const viaOpen = render(setup + String.raw`\def\open{\left(}\def\close{\right)}
$\tenmsb R+\open Z\right)+\left(Q\close$`);
  clean(viaOpen);
  assert.equal(bb(mathml(viaOpen)), 3);
  // a definition inside the switch is made before its macro is used
  const defined = render(setup + String.raw`$ {\tenmsb \def\pt{Q}\pt+R}$`);
  clean(defined);
  assert.equal(bb(mathml(defined)), 2);
  // ... and the cell that holds the switch still ends at its own &
  const outer = render(setup + String.raw`$\begin{matrix}\tenmsb Q+\begin{matrix}R & Z\end{matrix} & M\end{matrix}$`);
  clean(outer);
  assert.equal(bb(mathml(outer)), 3);
  // a family the paper never set up stays an error, not a silent guess
  assert.match(render(String.raw`$\fam\nofam R$`), /math-error|katex-error|color:#cc0000/);
});

// --- December 2026 round 2: sets 2 to 4 ---------------------------------------

const mathmlOf = (html) => Array.from(html.matchAll(/<semantics>([\s\S]*?)<annotation/g), (m) => m[1]).join('');

test('a picture under \\underset or \\overset, in cases, or in a minipage in a display is drawn whole', () => {
  const pic = String.raw`\begin{tikzpicture}\draw (0,0) -- (1,1);\end{tikzpicture}`;
  const under = render(String.raw`$$\underset{\Psi(a)}{${pic}} = \overset{top}{${pic}}$$`, '\\usepackage{tikz}');
  clean(under);
  assert.match(under, /diagram-stack-under/);
  assert.match(under, /diagram-stack-over/);
  const cases = render(String.raw`\begin{align*} t &= \begin{cases} \vcenter{\hbox{${pic}}} , & \text{if $x>0$,} \\ 0, & \text{otherwise.} \end{cases} \end{align*}`, '\\usepackage{tikz}');
  clean(cases);
  assert.match(cases, /class="diagram-cases diagram-cases-left"/);
  assert.equal((cases.match(/class="diagram-cell"/g) || []).length, 4);
  const mini = render(String.raw`\begin{align*}\begin{minipage}[b]{0.4\linewidth}\xymatrix{A \ar[r] & B}\end{minipage}\begin{minipage}[b]{0.4\linewidth}\xymatrix{C}\end{minipage}\end{align*}`, '\\usepackage[all]{xy}');
  clean(mini);
  assert.doesNotMatch(mini.replace(/data-tex="[^"]*"/g, ''), /minipage/);
  assert.equal((mini.match(/tg-cd/g) || []).length, 2);
});

test('a glossary sub-entry without a name takes its parent\'s', () => {
  const html = render(String.raw`$a\gls{join}b$ and \gls{join}`, String.raw`\usepackage{glossaries}
\newglossaryentry{joinone}{name={\ensuremath{\uplus}}, description={one}}
\newglossaryentry{join}{
%   name={\ensuremath{\cup}},
  description={two}, parent=joinone}`);
  clean(html);
  assert.match(html, /⊎/);
});

test('physics: spaced words, \\ketbra with one or two arguments, replacing the paper\'s earlier definition', () => {
  const html = render(String.raw`$X \qfor Y \qand Z$, $\ketbra{a}$, $\ketbra{a}{b}_n$`, String.raw`\newcommand{\ketbra}[2]{\ket{#1}\bra{#2}}
\usepackage{physics}`);
  clean(html);
  assert.match(mathmlOf(html), /<mtext>for<\/mtext>/);
  assert.match(mathmlOf(html), /<mtext>and<\/mtext>/);
  // starred forms keep both arguments (normal-size delimiters)
  const starred = render(String.raw`$\ketbra*{a}{b}$ $\dyad*{c}$`, '\\usepackage{physics}');
  clean(starred);
  assert.match(mathmlOf(starred), /<mi>a<\/mi>[\s\S]*<mi>b<\/mi>/);
  assert.doesNotMatch(mathmlOf(starred), /<mo>\*<\/mo>|<mi>\*<\/mi>/);
  // without physics the paper's own two-argument macro stays
  assert.match(render(String.raw`$\ketbra{a}{b}$`, String.raw`\newcommand{\ketbra}[2]{#2#1}`), /<mi>b<\/mi><mi>a<\/mi>/);
  // spaced words too: a definition before \usepackage{physics} is replaced, one after it wins
  const before = render(String.raw`$x \qand y$`, String.raw`\newcommand{\qand}{\text{CUSTOM}}
\usepackage{physics}`);
  assert.doesNotMatch(mathmlOf(before), /CUSTOM/);
  assert.match(mathmlOf(before), /<mtext>and<\/mtext>/);
  assert.match(mathmlOf(render(String.raw`$x \qand y$`, String.raw`\usepackage{physics}
\newcommand{\qand}{\text{CUSTOM}}`)), /CUSTOM/);
  // loading physics again changes nothing (LaTeX loads a package once)
  assert.match(render(String.raw`$\ketbra{a}{b}$`, String.raw`\usepackage{physics}
\renewcommand{\ketbra}[2]{#2#1}
\RequirePackage{physics}`), /<mi>b<\/mi><mi>a<\/mi>/);
});

test('plain TeX symbols by position: msam \\char, the Yoneda よ, \\symbol', () => {
  const html = render(String.raw`$X \leqsim Y \geqsim Z$, $\yo(c)$, $\text{\symbol{65}}$`, String.raw`\font\sym=msam10
\newcommand{\leqsim}{\,\text{\sym \char46}\,}
\newcommand{\geqsim}{\,\text{\sym \char"26}\,}
\newcommand{\yo}{\text{\usefont{U}{min}{m}{n}\symbol{'110}}}`);
  clean(html);
  assert.match(html, /≲/);
  assert.match(html, /≳/);
  assert.match(html, /よ/);
  assert.match(mathmlOf(html), /<mtext>A<\/mtext>/);
  // characters that are commands when escaped come out as themselves
  const specials = render(String.raw`$\symbol{92}\symbol{94}\symbol{126}\symbol{35}$`);
  clean(specials);
  assert.match(mathmlOf(specials), /<mtext>\\\^~#<\/mtext>/);
  // a position with no symbol is shown as an error, not guessed
  assert.match(render(String.raw`$\text{\sym\char57}$`, '\\font\\sym=msam10'), /color:#cc0000/);
});

test('proof.sty from TeX\'s library gives \\infer; tabmac tableaux are drawn', () => {
  clean(render(String.raw`$\infer{C}{A & B}$`, '\\usepackage{proof}'));
  // also in snippets (notation index) and slider redraws
  const opts = { renderMath: (tex, displayMode, macros) => katex.renderToString(tex, { displayMode, macros, throwOnError: true, strict: 'ignore' }) };
  const doc = '\\documentclass{article}\n\\usepackage{proof}\n\\begin{document}\n$\\infer{C}{A & B}$\n\\end{document}';
  clean(TeXglass.renderSnippets(TeXglass.render(doc, opts).defs, [String.raw`\infer{C}{A & B}`], opts)[0]);
  clean(TeXglass.renderLive(doc, { tex: String.raw`\infer{C}{A & B}` }, {}, opts));
  const tab = render(String.raw`$\tableau[Y]{~,1,2|3,4}$ and $\tableau[F]{1,2}$`, String.raw`\def\tb@tableauB{}\def\tableau{\bgroup\tb@tableauB}`);
  clean(tab);
  assert.match(tab, /#a5[0-9a-f]{4}/);
  assert.match(tab, /\[tableau:/);
});

test('class macros (Springer \\E, PASJ \\MO), bare \\mod, \\L in a text box, w{l}{2ex} columns', () => {
  // (only with the class)
  assert.match(render(String.raw`$w\E^{-at}\D x$`), /math-error|color:#cc0000/);
  const html = TeXglass.render(String.raw`\documentclass{svmult}
\begin{document}
$w\E^{-at}$, $\mod$, $a \mod{n}$, $a \mod\left(b, n\right)$, \[a = b \quad \text{by \L{}ojasiewicz}\]
$\begin{array}{w{l}{2ex}W{c}{1ex}l} a & b & c \end{array}$
\end{document}`, { renderMath: (tex, displayMode, macros) => katex.renderToString(tex, { displayMode, macros, throwOnError: true, strict: 'ignore' }) }).html;
  clean(html);
  assert.match(html, /Ł/);
  const pasj = TeXglass.render('\\documentclass{pasj00}\n\\begin{document}\n$10^6 \\MO$\n\\end{document}', { renderMath: (tex, displayMode, macros) => katex.renderToString(tex, { displayMode, macros, throwOnError: true, strict: 'ignore' }) }).html;
  clean(pasj);
  assert.match(pasj, /⊙/);
});

test('## in a definition made by a macro, \\csname in maths, names built from other macros', () => {
  // \##1 is a hash sign, then the argument
  assert.match(render(String.raw`Issue \issue{42}.`, String.raw`\newcommand{\issue}[1]{\##1}`), /Issue #42\./);
  const html = render(String.raw`$\progress(x)$`, String.raw`\newcommand{\ProcNameSty}[1]{\textsc{#1}}
\newcommand{\SetProcNameSty}[1]{\renewcommand{\ProcNameSty}[1]{\textnormal{\csname#1\endcsname{##1}}\unskip}}
\SetProcNameSty{texttt}
\newcommand{\lname}{listofthings}
\expandafter\newcommand\csname\lname\endcsname{x}
\DeclareMathOperator{\progress}{\ProcNameSty{Prog}}`);
  clean(html);
  assert.match(html, /Prog/);
});

test('TikZ: matrix cells that are nodes, \\put, \\foreach remember and evaluate, keys over two lines', () => {
  const T = require('../src/tikz.js');
  const cb = { math: (t) => katex.renderToString(t, { throwOnError: false }), text: (t) => t };
  const ok = (src) => {
    const html = T.tikzpicture(src, cb);
    assert.doesNotMatch(html, /tikz-fallback|tikz-note/, src);
    return html;
  };
  ok(String.raw`[->] \matrix[row sep=1cm,column sep=1cm,ampersand
  replacement=\&]{ \node (a) {$A$}; \& \node[draw] (c) {$C$}; \\ \node (b) {$B$}; \& \node (d) {D};\\ };
  \draw (a) -- (c) node[above,midway]{$K$}; \draw (a)--(b); \draw (c)--(d);`);
  ok(String.raw`[scale=0.7] \setlength{\unitlength}{0.7cm} \draw (0,0) -- (1,1); \put(0.25,0.33){$x$}; \put(2,0){\dots}`);
  ok(String.raw`\foreach \i in {1,...,5} { \node (u\i) at (\i*72:1.5) {}; }
  \foreach \i [remember=\i as \last (initially 5)] in {1,...,5} { \draw (u\last) -- (u\i); }`);
  ok(String.raw`\foreach \a in {-3,-1,...,3} \foreach[evaluate={\z=int(16*\a*\a+9*\b*\b);}] \b in {2}{ \ifnum \z<100 { \fill (\a,\b) circle(0.08); } \fi }`);
  // matrix of math nodes puts a cell's own \node in maths too
  assert.match(ok(String.raw`\matrix[matrix of math nodes] { \node[blue] (s) {\sigma_i^2}; & \node {\text{fixed}}; \\ };`), /\$\\sigma_i\^2\$/);
  // a named matrix's (m-1-1) is the cell's own node, so lines to it stop at its border
  const named = T.tikzpicture(String.raw`\matrix (m) { \node[draw,minimum size=1cm] (a) {A}; & \node[draw] (b) {B}; \\ }; \draw[->] (m-1-1) -- (b);`, cb);
  const data = JSON.parse(named.match(/data-tikz="([^"]*)"/)[1].replace(/&quot;/g, '"'));
  assert.deepEqual(data.paths[0].segs ? data.paths[0].segs[0] : data.paths[0][0], ['M', { n: 0 }]);
  const at = (src) => JSON.parse(T.tikzpicture(src, cb).match(/data-tikz="([^"]*)"/)[1].replace(/&quot;/g, '"')).nodes.map((n) => n.at.join(','));
  // evaluate= may reassign the loop variable
  assert.deepEqual(at(String.raw`\foreach[evaluate={\x=2*\x;}] \x in {1,2} {\node at (\x,0) {\x};}`), ['2,0', '4,0']);
  // \unitlength set in a scope stays there
  assert.deepEqual(at(String.raw`\setlength{\unitlength}{1cm} \begin{scope}\setlength{\unitlength}{2cm}\put(1,1){A}\end{scope} \put(1,1){B}`), ['2,2', '1,1']);
  // \unitlength set in the document before the picture is the unit of \put
  const doc = TeXglass.render('\\documentclass{article}\n\\usepackage{tikz}\n\\begin{document}\n\\setlength{\\unitlength}{1cm}\n' +
    String.raw`\begin{tikzpicture}\draw (0,0)--(1,1);\put(1,1){A}\end{tikzpicture}` + '\n\\end{document}').html;
  assert.deepEqual(JSON.parse(doc.match(/data-tikz="([^"]*)"/)[1].replace(/&quot;/g, '"')).nodes[0].at, [1, 1]);
  // picture drawing commands inside \put are not text: the picture says it is not fully drawn
  assert.match(T.tikzpicture(String.raw`\put(0,0){\circle{10}}`, cb), /tikz-note|tikz-fallback/);
  // a cell with other drawing commands is still not drawn
  assert.match(T.tikzpicture(String.raw`\matrix{ \draw (0,0) -- (1,1); & B \\ };`, cb), /tikz-note|tikz-fallback/);
});

test('a delimited macro whose delimiter only comes after a paragraph is left out, not run over the paper', () => {
  const html = render(String.raw`\makeatletter
\def\@tempa#1\endcsname#2\@nil{\def\later##1{#2}}
\expandafter\@tempa\end{x}\@nil
\makeatother

Text $a+b$ stays.

\newcommand\ZZ{{\mathbb Z}}
$\ZZ$ and \csname relax\endcsname.`);
  clean(html);
  assert.match(html, /Text/);
  assert.match(html, /double-struck/);
});

test('\\ifthenelse with \\equal in text picks a branch (edit macros made with \\csname)', () => {
  const html = render(String.raw`\dkedit{kept words} and \dkcomment{hidden note} end.`, String.raw`\usepackage{ifthen}
\makeatletter
\def\@SuppressEdits{yes}
\newcommand{\@edit}[2]{\ifthenelse{\equal{\@SuppressEdits}{yes}}{#2}{\textcolor{#1}{#2}}}
\newcommand{\@comment}[2]{\ifthenelse{\equal{\@SuppressEdits}{yes}}{}{\textcolor{#1}{#2}}}
\newcommand{\addauthor}[2]{%
\expandafter\def\csname #1edit\endcsname ##1{\@edit{#2}{##1}}
\expandafter\def\csname #1comment\endcsname ##1{\@comment{#2}{##1}}}
\makeatother
\addauthor{dk}{blue}`);
  clean(html);
  assert.match(html, /kept words/);
  assert.doesNotMatch(html, /hidden note|yes/);
  assert.equal((html.match(/kept words/g) || []).length, 1);
  const grouped = render(String.raw`\ifthenelse{\equal{a}{a} \AND \(\equal{b}{b} \OR \equal{c}{d}\)}{VISIBLE}{HIDDEN}`, '\\usepackage{ifthen}');
  assert.match(grouped, /VISIBLE/);
  assert.doesNotMatch(grouped, /HIDDEN/);
  // \AND and \OR have no precedence: (a=a OR b=c) AND d=e is false
  const order = render(String.raw`\ifthenelse{\equal{a}{a} \OR \equal{b}{c} \AND \equal{d}{e}}{TRUE}{FALSE}`, '\\usepackage{ifthen}');
  assert.match(order, /FALSE/);
  assert.doesNotMatch(order, /TRUE/);
  // spaces inside the braces count
  const spaced = render(String.raw`\ifthenelse{\equal{draft }{draft}}{EQUAL}{DIFFERENT}`, '\\usepackage{ifthen}');
  assert.match(spaced, /DIFFERENT/);
  assert.doesNotMatch(spaced, /EQUAL/);
});

test('\\csname…\\endcsname in text, as bibliography styles use it', () => {
  const html = render(String.raw`\btitle{A made-up title} and \csname nosuchname\endcsname done.`, String.raw`\makeatletter
\def\set@bibl@cmd#1{\expandafter\def\csname #1\endcsname##1{{\csname #1@style\endcsname##1}}}
\set@bibl@cmd{btitle}
\let\btitle@style\itshape
\makeatother`);
  clean(html);
  assert.match(html, /<em[^>]*>A made-up title<\/em>|<i[^>]*>A made-up title<\/i>|class="[^"]*it[^"]*"[^>]*>A made-up title/);
  assert.doesNotMatch(html, /style|nosuchname|csname/);
});

test('\\csname…\\endcsname at the top level runs only that command; paragraphs keep their blocks', () => {
  const r = TeXglass.render(String.raw`\documentclass{article}
\newcommand{\greeting}{Hello}
\begin{document}
\csname greeting\endcsname{} world.

Second paragraph.

Third paragraph.
\end{document}`, { sourceMap: true });
  assert.equal((r.html.match(/class="src-block"/g) || []).length, 3);
  assert.doesNotMatch(r.html, /<p>(?:(?!<\/p>)[\s\S])*<p>/, 'no nested paragraphs');
  assert.match(r.html, /Hello world\./);
  // built-in commands by name too; a name nothing handles is \relax
  const built = render(String.raw`\section{Intro}\label{s}
Section \csname ref\endcsname{s}. Note\csname footnote\endcsname{A note.} \csname nosuchname\endcsname end.`);
  assert.match(built, /Section <a class="ref"[^>]*>1<\/a>\./);
  assert.match(built, /class="fn"/);
  assert.match(built, /A note\./);
  assert.doesNotMatch(built, /nosuchname/);
  // decided at the dispatch, before anything is read: a macro holding an unknown command
  // still expands, and an unknown name's group is drawn once
  assert.match(render(String.raw`\sample. \csname sample\endcsname.`, String.raw`\newcommand{\sample}{Before \foreign{content} after}`),
    /Before content after\. Before content after\./);
  const once = render(String.raw`A\csname nosuchname\endcsname{\footnote{once}} B.`);
  assert.equal((once.match(/class="fn"/g) || []).length, 1);
  assert.match(once, /id="fnref-1"/);
});

test('a delimited argument may hold \\par only in a \\long macro', () => {
  const body = String.raw`\boxit First.\par Second.\STOP

After.`;
  for (const prefix of ['\\long', '\\global\\long']) {
    const html = render(body, prefix + String.raw`\def\boxit#1\STOP{\textbf{#1}}`);
    assert.match(html, /<strong>First\.\s*Second\.<\/strong>/, prefix);
  }
  // without \long it is a runaway argument: the macro is left out, the text kept
  const plain = render(body, String.raw`\def\boxit#1\STOP{\textbf{#1}}`);
  assert.doesNotMatch(plain, /<strong>/);
  assert.match(plain, /First\.[\s\S]*Second\.[\s\S]*After\./);
});

test('plain TeX count registers number results and equations, in text and formulas', () => {
  const html = render(String.raw`\Sec
\Prop Text one.
$$a=b\eqlabel$$
\Prop Text two.
$$c=d\eqlabel$$
\Sec\Prop Three, after \number\PropNo\ result in section \the\SecNo.`, String.raw`\newcount\SecNo \newcount\PropNo \newcount\EqNo
\def\Sec{\global\advance\SecNo by 1\global\PropNo=0\global\EqNo=0}
\def\Prop{\global\advance\PropNo by 1%
\setbox0=\hbox{\the\SecNo.\the\PropNo}%
\bigbreak\noindent{\bf Proposition \the\SecNo.\the\PropNo.} \ignorespaces}
\def\eqlabel{\global\advance\EqNo by1 \eqno(\the\SecNo.\number\EqNo)}`);
  clean(html);
  const text = html.replace(/<annotation[\s\S]*?<\/annotation>/g, '').replace(/<span class="katex-html"[\s\S]*?(?=<\/span><\/span><\/div>|<\/span><\/span>\.)/g, '');
  assert.match(html, /Proposition 1\.1\.<\/strong> Text one/);
  assert.match(html, /Proposition 1\.2\.<\/strong> Text two/);
  assert.match(html, /Proposition 2\.1\.<\/strong> Three, after 1 result in section 2\./);
  // the assignments themselves show nothing ("by 1", "=0", the box's "1.1")
  assert.doesNotMatch(text, /by ?1|=0|<span>1\.1<\/span>/);
  // the formulas count with the text: (1.1), then (1.2)
  const mathml = Array.from(html.matchAll(/<semantics>([\s\S]*?)<annotation/g), (m) => m[1].replace(/<[^>]+>/g, '')).join(' ');
  assert.match(mathml, /\(1\.1\)[\s\S]*\(1\.2\)/);
  // \bigbreak starts a new paragraph
  assert.match(render(String.raw`One.\bigbreak Two.\medbreak Three.`), /One\.<\/p>\s*<p>Two\.<\/p>\s*<p>Three\./);
});

test('\\global in formulas: dropped before an assignment, KaTeX\'s own before a definition', () => {
  const html = render(String.raw`$\global\advance\n by 2 \the\n$ and $\global\def\q{Q}\q\global\let\r=\q\r\global\global\edef\s{\q}\s$.`, String.raw`\newcount\n`);
  clean(html);
  const mathml = Array.from(html.matchAll(/<semantics>([\s\S]*?)<annotation/g), (m) => m[1]);
  assert.match(mathml[0], /<mn>2<\/mn>/);
  assert.equal((mathml[1].match(/<mi>Q<\/mi>/g) || []).length, 3);
  // \the of something that is no register stays an unknown command, drawn red
  assert.match(render(String.raw`$\the\textwidth$`, String.raw`\newcount\n`), /color:#cc0000|math-error/);
  // ... also a definition under a built name, as plain TeX labelling macros make them
  const built = render(String.raw`$a=b\slabel{one}$ and $c\slabel{two}$`, String.raw`\newcount\eqnocounter
\def\slabel#1{\global\advance\eqnocounter by1 \global\expandafter\edef\csname eqno#1\endcsname{(\number\eqnocounter)}(\number\eqnocounter)}`);
  clean(built);
  assert.match(built, /<mn>1<\/mn>[\s\S]*<mn>2<\/mn>/);
  // \global before something else stays KaTeX's error: the formula is shown as written
  // (KaTeX told to draw what it can, as in the viewer: the error still stops the formula)
  const lenient = (body, pre = '') => TeXglass.render(`\\documentclass{article}\n${pre}\n\\begin{document}\n${body}\n\\end{document}`, {
    renderMath: (tex, displayMode, macros) => katex.renderToString(tex, { displayMode, macros, throwOnError: false, strict: 'ignore' }),
  }).html;
  for (const f of [String.raw`$\global\advance\dimen0 by 2pt x$`, String.raw`$\global\foo x$`, String.raw`$\global\@endpetrue x$`]) {
    assert.match(lenient(f, String.raw`\newcount\n`), /katex-error|math-error/, f);
  }
  assert.doesNotMatch(lenient(String.raw`$\global\advance\n by 1 x$`, String.raw`\newcount\n`), /katex-error|math-error|color:#cc0000/);
  // \advance of a register the paper never made stays an error too
  assert.match(render(String.raw`$\advance\dimen0 by 2pt x$`, String.raw`\newcount\n`), /color:#cc0000|math-error/);
});

test('count registers: operands through \\the, local and global assignments, boxes shown again', () => {
  const pre = String.raw`\newcount\n \n=2`;
  const ml = (html) => Array.from(html.matchAll(/<semantics>([\s\S]*?)<annotation/g), (m) => m[1].replace(/<[^>]+>/g, '')).join('|');
  // a number read through \the, in a formula and in text
  const expanded = render(String.raw`$$\global\advance\n by \the\n x=\the\n$$ After \the\n. \advance\n by \number\n\ Then \the\n.`, pre);
  clean(expanded);
  assert.equal(ml(expanded), 'x=4');
  assert.match(expanded, /After 4\. *Then 8\./);
  // an assignment is local to its group: braces, an environment, a formula
  const local = render(String.raw`Before \the\n. {\n=9 Inside \the\n.} After \the\n.
\begin{center}\n=5 In \the\n.\end{center} Out \the\n. $$\n=9 x=\the\n$$ Then \the\n.`, pre);
  clean(local);
  assert.match(local, /Before 2\. Inside 9\. After 2\./);
  assert.match(local, /In 5\.[\s\S]*Out 2\./);
  assert.equal(ml(local), 'x=9');
  assert.match(local, /Then 2\./);
  // ... unless \global: kept through the end of every group
  const global = render(String.raw`{\global\n=5} G \the\n. {\n=7 {\global\advance\n by 1 in \the\n} out \the\n} end \the\n. $\global\n=6 x$ last \the\n.`, pre);
  clean(global);
  assert.match(global, /G 5\. in 8 out 8 end 8\./);
  assert.match(global, /last 6\./);
  // what cannot be read changes nothing
  assert.match(render(String.raw`$\n=\relax x$ \the\n.`, pre), /color:#cc0000[\s\S]* 2\./);
  // a box set in text is shown where \copy or \box reads it; \box empties it
  const boxed = render(String.raw`\setbox0=\hbox{A boxed claim.}[\copy0][\box0][\box0]`);
  assert.match(boxed, /\[A boxed claim\.\]\[A boxed claim\.\]\[\]/);
  assert.match(render(String.raw`\setbox2=\hbox{outer}{\setbox2=\hbox{inner}}[\box2]`), /\[outer\]/);
});

test('count registers changed in a formula: headings, references and contents agree', () => {
  // local to the formula, as in TeX: 0 everywhere
  const local = render(String.raw`\tableofcontents $\advance\n by 1 x$ \section{Result \the\n}\label{r} See \nameref{r}.`, String.raw`\newcount\n`);
  assert.doesNotMatch(local, /Result 1/);
  assert.equal((local.match(/Result 0/g) || []).length, 3);
  const html = render(String.raw`\tableofcontents $\global\advance\n by 1 x$ \section{Result \the\n}\label{r} See \nameref{r}.`, String.raw`\newcount\n`);
  assert.doesNotMatch(html, /Result 0/);
  assert.equal((html.match(/Result 1/g) || []).length, 3);
});

test('count registers: \begingroup, text styles and \edef keep TeX\'s timing; boxes are made where set', () => {
  const pre = String.raw`\newcount\n \n=2`;
  const ml = (html) => Array.from(html.matchAll(/<semantics>([\s\S]*?)<annotation/g), (m) => m[1].replace(/<[^>]+>/g, '')).join('|');
  const groups = render(String.raw`\begingroup\n=9 In \the\n.\endgroup{} After \the\n. \textbf{\n=8 Bold \the\n.} Then \the\n. \begingroup\global\n=5\endgroup{} G \the\n.`, pre);
  clean(groups);
  assert.match(groups, /In 9\. *After 2\./);
  assert.match(groups, /Bold 8\.<\/strong> Then 2\./);
  assert.match(groups, /G 5\./);
  // \edef keeps the assignment for where its macro is used
  const edef = render(String.raw`$\edef\later{\n=7\relax}\the\n,\later\the\n$`, pre);
  clean(edef);
  assert.equal(ml(edef), '2,7');
  // a box holds what it was made with: later changes do not reach it, and
  // \global inside it is done once
  const box = render(String.raw`\setbox0=\hbox{Claim \the\n.\global\advance\n by 1}\n=7 [\copy0][\box0] now \the\n.`, pre);
  clean(box);
  assert.match(box, /\[Claim 2\.\]\[Claim 2\.\] now 7\./);
  const once = render(String.raw`\setbox0=\hbox{\global\advance\n by 1}\copy0\copy0\copy0 now \the\n.`, pre);
  assert.match(once, /now 3\./);
});

test('usebox shows a saved box, thispagestyle takes one argument, string begin document is text', () => {
  assert.match(render(String.raw`\setbox1=\hbox{Saved}\leavevmode\rlap{\usebox1}|\usebox{1}|`), /Saved\|Saved\|/);
  assert.match(render(String.raw`\thispagestyle{plain}{\centering Kept} \vspace{1em}{Also}`), /Kept[\s\S]*Also/);
  const html = require('../src/texglass.js').render(String.raw`\documentclass{article}
\def\mytitle#1{\typeout{put \string\mytitle\space before \string\begin{document}}{\centering T: #1}}
\begin{document}
A \mytitle{Made Up} B
\end{document}`, { renderMath: (t) => t }).html;
  assert.match(html, /T: Made Up/);
  clean(render(String.raw`$^{\text{\textregistered}\,\text{\texttrademark}}$`));
});

test('count registers: through macros in the first pass, \ifdefined, symbol names, \tag{\the\n}', () => {
  const pre = String.raw`\newcount\n \n=2 \def\bump{\global\advance\n by1}\def\alias{\bump}`;
  const html = render(String.raw`\tableofcontents $x\alias$ \section{Result \the\n}\label{r} \nameref{r}.`, pre);
  assert.doesNotMatch(html, /Result 2/);
  assert.equal((html.match(/Result 3/g) || []).length, 3);
  assert.match(render(String.raw`\ifdefined\n\else\newcount\n\fi Value \the\n.`, String.raw`\newcount\n \n=3`), /Value 3\./);
  const sym = render(String.raw`\i=2 Value \the\i. $\the\i$`, String.raw`\newcount\i`);
  assert.match(sym, /<p>Value 2\./);
  const tag = render(String.raw`\n=1 \begin{equation}x\tag{\the\n}\label{one}\end{equation} \n=2 See \eqref{one}.`, String.raw`\newcount\n`);
  assert.match(tag, /See <a[^>]*>\(1\)<\/a>/);
});

test('count registers in \ifnum, \ifodd, \ifcase; \box in a group keeps the box empty', () => {
  const pre = String.raw`\newcount\n \n=2`;
  const ml = (html) => Array.from(html.matchAll(/<semantics>([\s\S]*?)<annotation/g), (m) => m[1].replace(/<[^>]+>/g, '')).join('|');
  const text = render(String.raw`[\ifnum\n=2 Yes\else No\fi][\ifodd\n Odd\else Even\fi][\ifcase\n zero\or one\or two\fi][\ifnum\the\n>1 Big\fi]`, pre);
  assert.match(text, /\[Yes\]\[Even\]\[two\]\[Big\]/);
  const math = render(String.raw`$\ifnum\n=2 Y\else N\fi \ifodd\n O\else E\fi \ifcase\n a\or b\or c\fi$`, pre);
  clean(math);
  assert.equal(ml(math), 'YEc');
  assert.match(render(String.raw`\setbox0=\hbox{Saved}[{\box0}][\copy0]`), /\[Saved\]\[\]/);
  // a box set inside the group comes back to the outer one at its end
  assert.match(render(String.raw`\setbox0=\hbox{Outer}{\setbox0=\hbox{Inner}\box0}[\copy0]`), /Inner\[Outer\]/);
});

test('Scientific Word pictures: \FRAME and \special name the picture; other specials show nothing', () => {
  const pre = String.raw`\def\FRAME#1#2#3#4#5#6#7#8{\IFRAME{#2}{#3}{#4}{#7}{#8}{#5}}\def\IFRAME#1#2#3#4#5#6{\GRAPHIC{#5}{#4}{#1}{#2}{#3}}\def\Qcb#1{#1}\def\Qlb#1{#1}`;
  const html = render(String.raw`See Figure \ref{F.a}.
\FRAME{ftbpFU}{2in}{1in}{0pt}{\Qcb{A made-up picture.}}{\Qlb{F.a}}{pic.gif}{\special{language "Scientific Word";type "GRAPHIC";filename 'pic.gif';file-properties "XNPEU";}}
A \special{ps: 1 0 0 setrgbcolor} B $x\special{ps: gsave}y$`, pre);
  clean(html);
  assert.match(html, /<figure[\s\S]*pic\.gif[\s\S]*A made-up picture\.[\s\S]*<\/figure>/);
  assert.match(html, /See Figure <a[^>]*>1<\/a>/);
  assert.doesNotMatch(html.replace(/<annotation[\s\S]*?<\/annotation>/g, '').replace(/data-tex="[^"]*"/g, ''), /setrgbcolor|gsave/);
});

test('count registers: a tag after the row\'s own step, and macros redefined later, agree in both passes', () => {
  const tag = render(String.raw`\begin{equation}\global\advance\n by1 x\tag{\the\n}\label{r}\end{equation} \n=5 See \eqref{r}.`, String.raw`\newcount\n`);
  assert.match(tag, /<mtext>\(1\)<\/mtext>|\(1\)/);
  assert.match(tag, /See <a[^>]*>\(1\)<\/a>/);
  const later = render(String.raw`\tableofcontents $x$ \def\bump{\global\advance\n by1} $\bump x$ \section{Result \the\n}\label{r} \nameref{r}.`, String.raw`\newcount\n \def\bump{x}`);
  assert.doesNotMatch(later, /Result 0/);
  assert.equal((later.match(/Result 1/g) || []).length, 3);
});

test('count registers: operands and steps through the paper macros; layout environments are groups', () => {
  const ml = (html) => Array.from(html.matchAll(/<semantics>([\s\S]*?)<annotation/g), (m) => m[1].replace(/<[^>]+>/g, '')).join('|');
  const ops = render(String.raw`\advance\n by\step Result \the\n. \n=\step A \the\n. $\advance\n by\step x=\the\n$`, String.raw`\newcount\n \n=2 \def\step{3}`);
  clean(ops);
  assert.match(ops, /Result 5\. A 3\./);
  assert.equal(ml(ops), 'x=6');
  const bump = render(String.raw`$\global\bump x$ After \the\n.`, String.raw`\newcount\n \n=2 \def\bump{\advance\n by1}`);
  clean(bump);
  assert.match(bump, /After 3\./);
  const html = require('../src/texglass.js').render(String.raw`\documentclass{article}\newcount\n \n=2
\begin{document}
\begin{spacing}{1}\n=8 In \the\n.\end{spacing}
Out \the\n.
\end{document}`, { sourceMap: true, renderMath: (t) => t }).html;
  assert.match(html, /In 8\.[\s\S]*Out 2\./);
});

test('count registers: each align row keeps its own tag value; \global\setbox lasts past its group', () => {
  const html = render(String.raw`\begin{align}\global\advance\n by1 a\tag{\the\n}\label{a}\\ \global\advance\n by1 b\tag{\the\n}\label{b}\end{align} See \eqref{a} and \eqref{b}.`, String.raw`\newcount\n \n=2`);
  clean(html);
  assert.match(html, /See <a[^>]*>\(3\)<\/a> and <a[^>]*>\(4\)<\/a>/);
  assert.match(render(String.raw`\setbox0=\hbox{Outer}{\global\setbox0=\hbox{Global}}[\copy0]`), /\[Global\]/);
  assert.match(render(String.raw`\setbox0=\hbox{Outer}{\setbox0=\hbox{Local}}[\copy0]`), /\[Outer\]/);
});

test('count registers: \global before a macro holding the step, in text', () => {
  const pre = String.raw`\newcount\n \n=2 \def\bump{\advance\n by1}\def\alias{\bump}`;
  assert.match(render(String.raw`{\global\bump} After \the\n. {\global\alias} Then \the\n. {\bump} Still \the\n.`, pre), /After 3\. *Then 4\. *Still 4\./);
});

test('count registers: tags read through macros keep their row; text boxes in formulas', () => {
  const ml = (html) => Array.from(html.matchAll(/<semantics>([\s\S]*?)<annotation/g), (m) => m[1].replace(/<[^>]+>/g, '')).join('|');
  const rows = render(String.raw`\begin{align}\global\advance\n by1 a\tag{\the\n-\shown}\label{a}\\ \global\advance\n by1 b\tag{\the\n-\shown}\label{b}\end{align} See \eqref{a} and \eqref{b}.`, String.raw`\newcount\n \n=2 \def\shown{\the\n}`);
  clean(rows);
  assert.match(rows, /See <a[^>]*>\(3-3\)<\/a> and <a[^>]*>\(4-4\)<\/a>/);
  const alias = render(String.raw`\n=1\begin{equation}x\tag{\tagno}\label{one}\end{equation}\n=2 See \eqref{one}.`, String.raw`\newcount\n\def\tagno{\the\n}`);
  assert.match(alias, /See <a[^>]*>\(1\)<\/a>/);
  const box = render(String.raw`\setbox0=\hbox{$x$} Text [\copy0]. Math $a+\copy0$. $b+\box0$ [\copy0]`);
  clean(box);
  assert.equal((box.match(/class="mord tg-math-box"/g) || []).length, 2);
  assert.match(box, /\[\]$|\[\]<\/p>/);
});

test('count registers: a macro giving a signed number, in a formula', () => {
  const html = render(String.raw`$\advance\n by\step x=\the\n$ $\n=\step y=\the\n$ $\n=-\step z=\the\n$`, String.raw`\newcount\n \n=2 \def\step{-3}`);
  clean(html);
  const ml = Array.from(html.matchAll(/<annotation[^>]*>([\s\S]*?)<\/annotation>/g), (m) => m[1]);
  assert.equal(ml.length, 3);
  assert.match(html, /x<\/mi><mo>=<\/mo><mo>−<\/mo><mn>1<\/mn>/);
  assert.match(html, /y<\/mi><mo>=<\/mo><mo>−<\/mo><mn>3<\/mn>/);
  assert.match(html, /z<\/mi><mo>=<\/mo><mn>3<\/mn>/);
});

test('count registers: a text box in a formula is the box as typeset, not run again', () => {
  const text = (html) => html.replace(/<annotation[\s\S]*?<\/annotation>|<math[\s\S]*?<\/math>/g, '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ');
  const frozen = render(String.raw`\setbox0=\hbox{$\shown$}\n=8 Text [\copy0]. Math $a+\copy0$.`, String.raw`\newcount\n \n=2 \def\shown{\the\n}`);
  clean(frozen);
  assert.match(text(frozen), /Text \[2\]\. Math a\+2\./);
  const once = render(String.raw`\setbox0=\hbox{$\global\advance\n by1 x=\the\n$}Math $\copy0$, then \the\n.`, String.raw`\newcount\n \n=2`);
  assert.match(text(once), /x=3.*then 3\./);
  const inner = render(String.raw`\setbox0=\hbox{\n=7 Value \the\n} Text [\copy0] Math $\copy0$`, String.raw`\newcount\n \n=2`);
  assert.equal((text(inner).match(/Value 7/g) || []).length, 2);
  const viaMacro = render(String.raw`\setbox0=\hbox{$x$}\def\show{\copy0} $a+\show$`);
  assert.equal((viaMacro.match(/class="mord tg-math-box"/g) || []).length, 1);
});

test('count registers: tag macros that assign run once; \box in a formula empties the box in the first pass too', () => {
  const tagged = render(String.raw`\begin{equation}x\tag{\tagno}\label{r}\end{equation} After \the\n. See \eqref{r}.`, String.raw`\newcount\n\def\tagno{\global\advance\n by1 \the\n}`);
  clean(tagged);
  assert.match(tagged, /After 1\. See <a[^>]*>\(1\)<\/a>/);
  assert.match(tagged, /<mtext>\(1\)<\/mtext>|>\(<\/span><span class="mord">1<\/span>|\(1\)/);
  const taken = render(String.raw`\setbox0=\hbox{Saved} $\box0$ \section{\copy0}\label{r} See \nameref{r}.`);
  assert.doesNotMatch(taken.replace(/<math[\s\S]*?<\/math>/g, ''), /See[^.]*Saved/);
});

test('count registers: \let aliases, table cells as groups, text boxes in scripts', () => {
  const text = (html) => html.replace(/<annotation[\s\S]*?<\/annotation>|<math[\s\S]*?<\/math>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  const alias = render(String.raw`\n=2\let\saved\n Value \the\saved. \advance\saved by1 After \the\n. $\global\advance\saved by1 x=\the\saved$ Then \the\n.`, String.raw`\newcount\n`);
  clean(alias);
  assert.match(text(alias), /Value 2\. After 3\. x ?= ?4 Then 4\./);
  const cells = render(String.raw`\n=2\begin{tabular}{cc}\n=7 Inside \the\n & Next \the\n\\ \global\n=5 A & B \the\n\end{tabular} After \the\n.`, String.raw`\newcount\n`);
  assert.match(text(cells), /Inside 7 Next 2 .*B 5 .*After 5\./);
  const scripts = render(String.raw`\setbox0=\hbox{$x$} $a_{\copy0}$ $a^{\copy0}$ $\frac{\copy0}{2}$`);
  clean(scripts);
  assert.doesNotMatch(scripts, /class="mord rule/);
  assert.equal((scripts.match(/class="mord tg-math-box[^"]*"/g) || []).length, 3);
  assert.doesNotMatch(scripts, /<mspace mathbackground/);
  assert.equal((scripts.match(/<mtext>x<\/mtext>/g) || []).length, 3);
});

test('count registers: a tag that assigns and then reads gives its reference in order', () => {
  const viaMacro = render(String.raw`\begin{equation}x\tag{\bump\the\n}\label{r}\end{equation} After \the\n. See \eqref{r}.`, String.raw`\newcount\n \n=2 \def\bump{\global\advance\n by1}`);
  clean(viaMacro);
  assert.match(viaMacro, /After 3\. See <a[^>]*>\(3\)<\/a>/);
  const direct = render(String.raw`\begin{equation}x\tag{\global\advance\n by1\the\n}\label{r}\end{equation} After \the\n. See \eqref{r}.`, String.raw`\newcount\n \n=2`);
  clean(direct);
  assert.match(direct, /After 3\. See <a[^>]*>\(3\)<\/a>/);
});

test('count registers: alias meaning, undefining an alias, footnotes as groups', () => {
  const text = (html) => html.replace(/<annotation[\s\S]*?<\/annotation>|<math[\s\S]*?<\/math>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  const same = render(String.raw`\let\saved\n \ifx\saved\n Same\else Different\fi. \let\saved\undefined \ifdefined\saved Leaked\else Gone\fi. $\the\n$`, String.raw`\newcount\n \n=2`);
  clean(same);
  assert.match(text(same), /Same\. Gone\./);
  const note = render(String.raw`\n=2\footnote{\n=7 Note \the\n.} After \the\n.\footnote{\global\n=5 G.} Then \the\n.`, String.raw`\newcount\n`);
  assert.match(text(note), /After 2\. .*Then 5\./);
  assert.match(note, /Note 7\./);
});

test('count registers: formulas after a tag with maths see the real registers; space after a braced usebox', () => {
  const text = (html) => html.replace(/<annotation[\s\S]*?<\/annotation>|<math[\s\S]*?<\/math>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  const later = render(String.raw`\begin{equation}x\tag{\the\n-$A$}\end{equation}\n=5 Text \the\n. Math $\the\n$.`, String.raw`\newcount\n\n=2`);
  clean(later);
  assert.match(text(later), /Text 5\. Math 5 \./);
  const used = render(String.raw`\setbox\saved=\hbox{Saved}\usebox{\saved} after. \copy\saved\ next.`, String.raw`\newbox\saved`);
  assert.match(text(used), /Saved after\. Saved next\./);
});

test('count registers: maths in a register tag kept for references; aliases in formula conditionals', () => {
  const tagged = render(String.raw`\begin{equation}x\tag{\the\n-$A$}\label{r}\end{equation} See \eqref{r}.`, String.raw`\newcount\n\n=2`);
  clean(tagged);
  assert.match(tagged, /data-num="2-\$A\$">\(2-<span class="math math-inline" data-tex="A">/);
  const same = render(String.raw`$\ifx\saved\n S\else D\fi$`, String.raw`\newcount\n\let\saved\n`);
  clean(same);
  assert.match(same, /<mi>S<\/mi>/);
});

test('count registers: snippets keep the registers; reachability follows register names', () => {
  const doc = TeXglass.render(String.raw`\documentclass{article}\newcount\n\n=2\let\other\n\def\term{x_{\the\n}}\begin{document}$\term$\end{document}`, {
    renderMath: (tex, displayMode, macros) => katex.renderToString(tex, { displayMode, macros, throwOnError: true, strict: 'ignore' }),
  });
  const [snip] = TeXglass.renderSnippets(JSON.parse(JSON.stringify(doc.defs)), [String.raw`\term + \the\other`], {
    renderMath: (tex, displayMode, macros) => katex.renderToString(tex, { displayMode, macros, throwOnError: true, strict: 'ignore' }),
  });
  assert.doesNotMatch(snip, /math-error/);
  assert.match(snip, /<mn>2<\/mn>[\s\S]*<mo>\+<\/mo><mn>2<\/mn>/);
  const text = (html) => html.replace(/<annotation[\s\S]*?<\/annotation>|<math[\s\S]*?<\/math>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  const swap = render(String.raw`$x$ \let\saved\undefined \let\other\n $\global\other=3 x$ \section{Result \the\n}\label{r} See \nameref{r}.`, String.raw`\newcount\n\n=2\let\saved\n`);
  assert.match(text(swap), /See Result 3/);
});

test('count registers: macro reads in tag maths frozen; a register name given another meaning', () => {
  const tagged = render(String.raw`\begin{equation}x\tag{\the\n-$\shown$}\label{r}\end{equation}\n=5 See \eqref{r}.`, String.raw`\newcount\n\n=2\def\shown{\the\n}`);
  clean(tagged);
  assert.match(tagged, /data-num="2-\$2\$"/);
  const text = (html) => html.replace(/<annotation[\s\S]*?<\/annotation>|<math[\s\S]*?<\/math>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  const gone = render(String.raw`\let\saved\n\let\n\undefined\ifdefined\n Bad\else Good\fi. \advance\saved by1 Still \the\saved. $\the\saved$`, String.raw`\newcount\n\n=2`);
  assert.match(text(gone), /Good\. Still 3\./);
  assert.match(gone, /<mn>3<\/mn>/);
});

test('count registers: \ifcsname sees registers; a global box voided in its group stays void', () => {
  const text = (html) => html.replace(/<annotation[\s\S]*?<\/annotation>|<math[\s\S]*?<\/math>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  const guarded = render(String.raw`\n=3\ifcsname n\endcsname\else\newcount\n\fi Value \the\n.`, String.raw`\newcount\n`);
  assert.match(text(guarded), /Value 3\./);
  const box = render(String.raw`\setbox0=\hbox{Outer}{\setbox0=\hbox{Local}\global\setbox0=\hbox{Global}\box0}[\copy0] {\setbox0=\hbox{In}\box0}[\copy0]`);
  assert.match(text(box), /Global\s*\[\s*\]\s*In\s*\[\s*\]/);
  const kept = render(String.raw`\setbox1=\hbox{Outer}{\global\setbox1=\hbox{G}\setbox1=\hbox{L}}[\copy1] {\setbox2=\hbox{O2}}`);
  assert.match(text(kept), /\[\s*G\s*\]/);
  const counts = render(String.raw`\n=1{\n=2\global\n=5}\the\n {\global\n=6 \n=7}\the\n.`, String.raw`\newcount\n`);
  assert.match(text(counts), /56\./);
});

test('count registers: a \let name keeps its register when the original name moves', () => {
  const text = (html) => html.replace(/<annotation[\s\S]*?<\/annotation>|<math[\s\S]*?<\/math>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  const moved = render(String.raw`\let\saved\n\let\n\m\advance\saved by1 Saved \the\saved. New \the\n. $\global\advance\saved by1 \global\advance\n by1$ \the\saved, \the\m.`, String.raw`\newcount\n\n=2\newcount\m\m=7`);
  assert.match(text(moved), /Saved 3\. New 7\. 4, 8\./);
  const renewed = render(String.raw`\let\saved\n\let\n\relax\newcount\n \n=9 \the\saved, \the\n.`, String.raw`\newcount\n\n=2`);
  assert.match(text(renewed), /2, 9\./);
});

test('count registers: assignments in a register tag formula run once and are left out of its reference', () => {
  const text = (html) => html.replace(/<annotation[\s\S]*?<\/annotation>|<math[\s\S]*?<\/math>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  const tagged = render(String.raw`\begin{equation}x\tag{\the\n-$\global\advance\n by1\relax\the\n$}\label{c}\end{equation} After \the\n. \eqref{c} \eqref{c} Then \the\n.`, String.raw`\newcount\n\n=2`);
  clean(tagged);
  assert.match(tagged, /data-num="2-\$3\$"/);
  assert.match(text(tagged), /After 3\..*Then 3\./);
  const rows = render(String.raw`\begin{align}\global\advance\saved by1 a\tag{\the\saved}\label{a}\\ \global\advance\saved by1 b\tag{\the\saved}\label{b}\end{align} See \eqref{a} and \eqref{b}.`, String.raw`\newcount\n\n=2\let\saved\n\let\n\undefined`);
  clean(rows);
  assert.match(rows, /See <a[^>]*>\(3\)<\/a> and <a[^>]*>\(4\)<\/a>/);
});

test('count registers: \let inside a formula; parbox text is a group', () => {
  const text = (html) => html.replace(/<annotation[\s\S]*?<\/annotation>|<math[\s\S]*?<\/math>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  const local = render(String.raw`$\let\saved\n\advance\saved by1 x=\the\n, y=\the\saved$`, String.raw`\newcount\n\n=2`);
  clean(local);
  assert.match(local, /x<\/mi><mo>=<\/mo><mn>3<\/mn>.*y<\/mi><mo>=<\/mo><mn>3<\/mn>/);
  const box = render(String.raw`\n=2\parbox{2cm}{\n=7 Box \the\n.} After \the\n.`, String.raw`\newcount\n`);
  assert.match(text(box), /Box 7\. After 2\./);
});

test('count registers: groups inside a register tag formula', () => {
  const a = render(String.raw`\begin{equation}a=1\tag{\the\n-$ {\advance\n by1\relax\the\n},\the\n$}\label{a}\end{equation} See \eqref{a}.`, String.raw`\newcount\n\n=2`);
  clean(a);
  assert.match(a, /data-num="2-\$ \{3\},2\$"/);
  const b = render('\\begin{equation}x\\tag{\\the\\n-$' + String.raw`{\n=7}\the\n$}\label{r}\end{equation} See \eqref{r}. After \the\n.`, String.raw`\newcount\n\n=2`);
  clean(b);
  assert.match(b, /data-num="2-\$\{\}2\$"/);
  const c = render(String.raw`\begin{equation}x\tag{$\global\advance\n by1 \the\n$-\the\n}\label{r}\end{equation} See \eqref{r}.`, String.raw`\newcount\n\n=2`);
  clean(c);
  assert.match(c, /data-num="\$ ?3\$-3"/);
});

test('count registers: a row-local value in its tag; other inline maths in register tags', () => {
  const local = render(String.raw`\begin{equation}\advance\n by1 x=\the\n\tag{\the\n}\label{r}\end{equation} See \eqref{r}. After \the\n.`, String.raw`\newcount\n\n=2`);
  clean(local);
  assert.match(local, /See <a[^>]*>\(3\)<\/a>\. After 2\./);
  assert.match(local, /<mtext>\(3\)<\/mtext>|<mn>3<\/mn><mo stretchy="false">\)|\(<\/mtext><mn>3/);
  for (const [math, stored] of [[String.raw`\(A\)`, String.raw`2-\(A\)`], [String.raw`\ensuremath{A}`, String.raw`2-\ensuremath{A}`]]) {
    const html = render(String.raw`\begin{equation}x\tag{\the\n-` + math + String.raw`}\label{r}\end{equation} See \eqref{r}.`, String.raw`\newcount\n\n=2`);
    clean(html);
    assert.ok(html.includes(`data-num="${stored.replace(/\\/g, '\\')}"`), stored);
    assert.match(html, /See <a[^>]*>\(2-<span class="math/);
  }
});

test('count registers: a nested \\ensuremath group in a register tag is kept whole', () => {
  const html = render(String.raw`\begin{equation}x\tag{\the\n-\ensuremath{\frac{1}{\frac{2}{\frac{3}{\the\n}}}}}\label{a}\end{equation} See \eqref{a}.`, String.raw`\newcount\n\n=2`);
  clean(html);
  assert.ok(html.includes(String.raw`data-num="2-\ensuremath{\frac{1}{\frac{2}{\frac{3}{2}}}}"`), html.match(/data-num="[^"]*"/));
  assert.match(html, /See <a[^>]*>\(2-<span class="math/);
});

test('count registers: register tags keep text groups around formulas and follow conditionals', () => {
  const group = render(String.raw`\begin{equation}x\tag{{\n=7 $\the\n$}\the\n}\label{r}\end{equation} See \eqref{r}.`, String.raw`\newcount\n\n=2`);
  clean(group);
  assert.ok(group.includes('data-num="$7$2"'), group.match(/data-num="[^"]*"/));
  const cond = render(String.raw`\begin{equation}x\tag{\the\n-$\iffalse\relax\n=7\relax\fi\the\n$}\label{r}\end{equation} \n=5 See \eqref{r}.`, String.raw`\newcount\n\n=2`);
  clean(cond);
  assert.ok(cond.includes('data-num="2-$2$"'), cond.match(/data-num="[^"]*"/));
  const branch = render(String.raw`\begin{equation}x\tag{$\ifnum\n>1 \advance\n by3 \else \n=0 \fi\the\n$}\label{r}\end{equation} See \eqref{r}.`, String.raw`\newcount\n\n=2`);
  clean(branch);
  assert.match(branch, /data-num="\$\s*5\$"/);
});

test('count registers: \\let names a register for the rest of a tag formula', () => {
  const html = render(String.raw`\begin{equation}x\tag{\the\n-$\let\saved\n\the\saved$}\label{r}\end{equation} See \eqref{r}.`, String.raw`\newcount\n\n=2`);
  clean(html);
  assert.ok(html.includes('data-num="2-$2$"'), html.match(/data-num="[^"]*"/));
  const set = render(String.raw`\begin{equation}x\tag{$\let\saved\n\saved=4 \the\n$}\label{r}\end{equation} See \eqref{r}.`, String.raw`\newcount\n\n=2`);
  clean(set);
  assert.match(set, /data-num="\$\s*4\$"/);
});

test('count registers: macros with arguments: \\global before one, its reads frozen in a tag', () => {
  const bump = render(String.raw`{\global\bump{1}} After \the\n.`, String.raw`\newcount\n\n=2\def\bump#1{\advance\n by#1}`);
  clean(bump);
  assert.match(bump, /After 3\./);
  const shown = render(String.raw`\begin{equation}x\tag{\the\n-$\shown{a}$}\label{r}\end{equation}\n=5 See \eqref{r}.`, String.raw`\newcount\n\n=2\def\shown#1{#1_{\the\n}}`);
  clean(shown);
  assert.ok(shown.includes('data-num="2-$a_{2}$"'), shown.match(/data-num="[^"]*"/));
});

test('count registers: tag aliases end with their group; a tag defines nothing for the document', () => {
  const P = String.raw`\newcount\n\n=2\newcount\m\m=7`;
  for (const [math, stored] of [[String.raw`$ {\let\n\m\the\n},\the\n$`, '2-$ {7},2$'], [String.raw`$ {\let\n\m}\the\n$`, '2-$ {}2$']]) {
    const html = render(String.raw`\begin{equation}x\tag{\the\n-` + math + String.raw`}\label{r}\end{equation} See \eqref{r}.`, P);
    clean(html);
    assert.ok(html.includes('data-num="' + stored + '"'), String(html.match(/data-num="[^"]*"/)));    // the reference reads as the drawn tag does
    const text = html.replace(/<annotation[\s\S]*?<\/annotation>|<math[\s\S]*?<\/math>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, '');
    const m = /x(\([^)]*\))See(\([^)]*\))/.exec(text);
    assert.ok(m && m[1] === m[2], text);
  }
  const leak = render(String.raw`\begin{equation}x\tag{\the\n-\let\saved\n\the\saved}\end{equation}\ifdefined\saved Leaked\else Good\fi`, P);
  clean(leak);
  assert.match(leak, /Good/);
  assert.doesNotMatch(leak, /Leaked/);
});

test('count registers: tag conditionals see formula aliases; \\global through a macro with arguments in maths; \\count255 before \\newcount', () => {
  const cond = render(String.raw`\begin{equation}x\tag{\the\n-$\let\saved\n\ifnum\saved>1 A\else B\fi\the\n$}\label{r}\end{equation} See \eqref{r}.`, String.raw`\newcount\n\n=2`);
  clean(cond);
  assert.match(cond, /data-num="2-\$A\s*2\$"/);
  const bump = render(String.raw`$\global\bump{1}$ After \the\n.`, String.raw`\newcount\n\n=2\def\bump#1{\advance\n by#1}`);
  clean(bump);
  assert.match(bump, /After 3\./);
  const early = render(String.raw`$\global\count255=3$ \newcount\n\n=\count255 \section{Result \the\n}\label{r} See \nameref{r}.`);
  clean(early);
  assert.match(early, /See <a[^>]*>Result 3<\/a>/);
});

test('count registers: a read after another command in a tag formula; a row-local \\let before a tag', () => {
  const P = String.raw`\newcount\n\n=2\newcount\m\m=7`;
  const alpha = render(String.raw`\begin{equation}x\tag{\the\n-$\alpha\the\n$}\label{r}\end{equation}\n=5 See \eqref{r}.`, P);
  clean(alpha);
  assert.ok(alpha.includes(String.raw`data-num="2-$\alpha2$"`), String(alpha.match(/data-num="[^"]*"/)));
  const row = render(String.raw`\begin{equation}\let\n\m x=\the\n\tag{\the\n}\label{r}\end{equation} See \eqref{r}. After \the\n.`, P);
  clean(row);
  assert.ok(row.includes('data-num="7"'), String(row.match(/data-num="[^"]*"/)));
  assert.match(row, /See <a[^>]*>\(7\)<\/a>\. After 2\./);
  assert.match(row.replace(/<annotation[\s\S]*?<\/annotation>/g, ''), /\(<\/span><span class="mord">7<\/span>|\(7\)/);
});

test('count registers: \\the\\count in a tag formula frozen; \\begingroup groups in a tag formula', () => {
  const num = render(String.raw`$\global\count255=3$ \begin{equation}x\tag{\the\n-$\the\count255$}\label{r}\end{equation} $\global\count255=8$ See \eqref{r}.`, String.raw`\newcount\n\n=2`);
  clean(num);
  assert.ok(num.includes('data-num="2-$3$"'), String(num.match(/data-num="[^"]*"/)));
  const grp = render(String.raw`\begin{equation}x\tag{\the\n-$\begingroup{}\n=7\endgroup{}\the\n$}\label{r}\end{equation} See \eqref{r}.`, String.raw`\newcount\n\n=2`);
  clean(grp);
  assert.ok(grp.includes(String.raw`data-num="2-$\begingroup{}\endgroup{}2$"`), String(grp.match(/data-num="[^"]*"/)));
});

test('count registers: numbered registers kept per row and assigned on copies in register tags', () => {
  const P = String.raw`\newcount\n\n=2`;
  const rows = render(String.raw`\begin{align}\global\count255=3 x&=1\tag{\the\n-$\the\count255$}\label{a}\\ \global\count255=8 y&=2\tag{\the\n-$\the\count255$}\label{b}\end{align} \eqref{a} \eqref{b}`, P);
  clean(rows);
  assert.ok(rows.includes('data-num="2-$3$"') && rows.includes('data-num="2-$8$"'), String(rows.match(/data-num="[^"]*"/g)));
  const set = render(String.raw`\begin{equation}x\tag{\the\n-$\global\count255=8\relax\the\count255$}\label{r}\end{equation} See \eqref{r}.`, P);
  clean(set);
  assert.ok(set.includes('data-num="2-$8$"'), String(set.match(/data-num="[^"]*"/)));
  const text = render(String.raw`$\global\count255=8$ After \the\count255, \number\count255.`, P);
  clean(text);
  assert.match(text, /After 8, 8\./);
});

test('count registers: a numbered register still 0 at a row; arithmetic on one in a tag is not replayed', () => {
  const P = String.raw`\newcount\n\n=2`;
  const rows = render(String.raw`\begin{align}x&=1\tag{\the\n-$\the\count255$}\label{a}\\ \global\count255=8 y&=2\tag{\the\n-$\the\count255$}\label{b}\end{align} \eqref{a} \eqref{b}`, P);
  clean(rows);
  assert.ok(rows.includes('data-num="2-$0$"') && rows.includes('data-num="2-$8$"'), String(rows.match(/data-num="[^"]*"/g)));
  const adv = render(String.raw`$\global\count255=3$ \begin{equation}x\tag{\the\n-$\global\advance\count255 by2\relax\the\count255$}\label{r}\end{equation} $\global\count255=8$ See \eqref{r}, \eqref{r}. After \the\count255.`, P);
  clean(adv);
  assert.ok(adv.includes('data-num="2-$5$"'), String(adv.match(/data-num="[^"]*"/)));
  assert.match(adv, /After 8\./);
});

test('count registers: a numbered register as the operand in a register tag', () => {
  for (const by of [String.raw`\count254`, String.raw`\the\count254`]) {
    const html = render(String.raw`$\global\count255=6\global\count254=2$ \begin{equation}x\tag{\the\n-$\global\advance\count255 by` + by + String.raw`\relax\the\count255$}\label{r}\end{equation} $\global\count255=8$ See \eqref{r}, \eqref{r}. After \the\count255.`, String.raw`\newcount\n\n=2`);
    clean(html);
    assert.ok(html.includes('data-num="2-$8$"'), String(html.match(/data-num="[^"]*"/)));
    assert.match(html, /See <a[^>]*>\(2-<span[\s\S]*?<\/a>, <a/);
    assert.match(html, /After 8\./);
  }
});

test('count registers: numbered register assignments are local to their group unless global', () => {
  const P = String.raw`\newcount\n\n=2`;
  for (const [pre, want] of [['', '6'], [String.raw`\global`, '8']]) {
    const html = render(String.raw`$\global\count255=6$ \begin{equation}x\tag{\the\n-$ {` + pre + String.raw`\advance\count255 by2\relax}\the\count255$}\label{r}\end{equation} See \eqref{r}, \eqref{r}. After \the\count255.`, P);
    clean(html);
    const text = html.replace(/<annotation[\s\S]*?<\/annotation>|<math[\s\S]*?<\/math>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, '');
    assert.ok(text.includes('x(2-' + want + ')See(2-' + want + '),(2-' + want + ').After' + want + '.'), text);
  }
});

test('words between two $ inside a formula are text (array cells, displays)', () => {
  const cell = render(String.raw`\[ e = \left\{ \begin{array}{ll} 0 & $if$ \; r < 1 \\ 1 & \mbox{otherwise} \end{array} \right. \]`);
  clean(cell);
  assert.match(cell, /<mtext>if<\/mtext>/);
  const display = render(String.raw`\begin{equation} a = b$ and $c = d \end{equation}`);
  clean(display);
  assert.match(display, /<mtext>\s*and\s*<\/mtext>/);
  // maths between them, or a paragraph break, is left as written (an error to fix by hand)
  for (const body of [String.raw`\[ a$ \alpha $b \]`, String.raw`\[ a$ and

so $b \]`, String.raw`\[ is a maximal subgroup of $G$. The map \]`]) assert.match(render(body), /math-error/);
  // text arguments keep their own maths
  const own = render(String.raw`\[ a = b \quad \text{for $x > 0$} \]`);
  clean(own);
  // the formula is drawn once: a \global assignment in it is made once, as with \text{}
  const counted = render(String.raw`\newcount\n \n=0
\begin{equation}\global\advance\n by1 x = b$ and $c = d\end{equation}
After \the\n.`);
  clean(counted);
  assert.match(counted, /After 1\./);
  // and its macros are the ones it began with: a \gdef after the first read changes nothing before it
  const redefined = render(String.raw`\def\xx{A}
\[ \xx = b \gdef\xx{B} $ and $ c = d \]`);
  clean(redefined);
  assert.match(redefined, /<mi>A<\/mi>/);
  assert.doesNotMatch(redefined, /<mi>B<\/mi>/);
});

test('plain TeX and LaTeX commands in formulas: \\root, \\nolinebreak, moved vertical boxes, \\openup, \\n@space, \\ss', () => {
  const root = render(String.raw`$f(\root n+1 \of{y}) + \root 3\of x$`);
  clean(root);
  assert.equal((root.match(/<mroot>/g) || []).length, 2);
  // the index as written: its text and sizes unchanged
  const index = render(String.raw`$\root\text{abc}\of{x} + \root\kern1pt 3\of{y}$`);
  clean(index);
  assert.match(index, /<mtext>abc<\/mtext>/);
  // a \root with no \of is left as an error
  assert.match(render(String.raw`$\root 3 x$`), /math-error|katex-error/);
  clean(render(String.raw`$a - \nolinebreak 5 + \nolinebreak[2] b$`));
  // a hand-drawn square, lowered: the \vbox inside a \raisebox
  const square = render(String.raw`$\left({\,\lower0.9pt\vbox{\hrule \hbox{\vrule height 0.2 cm \hskip 0.2 cm \vrule height 0.2 cm}\hrule}\,} + u\right)$`);
  clean(square);
  assert.match(square, /\\raisebox\{-0\.9pt\}\{\$\\vbox\{/);
  // (its content in maths again: a \vcenter, a \vbox of rows)
  clean(render(String.raw`$a \raise1pt\vcenter{\hbox{$x$}} \raise1pt\vbox{\hbox{$x$}\hbox{$y$}} b$`));
  // moved by a register (drawn where it is), and a moved box inside a moved box
  clean(render(String.raw`$a \raise\jot\vbox{\hbox{b}} \raise\jot\vcenter{\hbox{$x$}} \raise1pt\vbox{\hbox{\raise2pt\hbox{c}}}$`));
  // a row break before a word that starts the same way is left alone
  const rows = render(String.raw`\[\begin{gathered}a\\lower1 pt \vbox{\hbox{a}}\end{gathered}\]`);
  assert.doesNotMatch(rows, /raisebox/);
  assert.match(rows, /lower1 pt/);
  // and a real \raise/\lower right after the row break is still a box move
  const moved = render(String.raw`\[\begin{gathered}a\\\lower1pt\hbox{b}\\\raise1pt\hbox{c}\end{gathered}\]`);
  clean(moved);
  assert.match(moved, /\\raisebox\{-1pt\}\{b\}/);
  // a paper's own copy of plain TeX's \eqalign
  const eqalign = render(String.raw`$$\eqalign{a&=b\cr c&=d}$$`, String.raw`\makeatletter
\def\eqalign#1{\null\,\vcenter{\openup\jot\m@th
  \ialign{\strut\hfil$\displaystyle{##}$&$\displaystyle{{}##}$\hfil\crcr#1\crcr}}\,}
\makeatother`);
  clean(eqalign);
  assert.match(eqalign, /<mtable/);
  clean(render(String.raw`$\hbox{$\left\{\vcenter{}\right.\n@space$} x$`, String.raw`\makeatletter\makeatother`));
  // a \nulldelimiterspace assignment, with or without =, shows nothing
  const delim = render(String.raw`$\nulldelimiterspace 0pt x \nulldelimiterspace=1pt y$`);
  clean(delim);
  assert.doesNotMatch(delim, /<mi>p<\/mi>/);
  // and read as a size it is still its value
  assert.match(render(String.raw`$\rule{\nulldelimiterspace}{1pt}$`), /border-right-width:0\.12em/);
  const ss = render(String.raw`$p(\ss^\prime)$`);
  clean(ss);
  assert.match(ss, /ß/);
});

test('AMS-TeX \\overset…\\to, \\sideset…\\and…\\to, \\topaligned; plain TeX \\matrix with &&, \\normalbaselines, \\thickmuskip', () => {
  const ams = renderDoc(String.raw`\input amstex
\documentstyle{amsppt}
\define\eqdef{\;\overset\text{def}\to=\;}
\define\sumprime{\sideset \and^{\prime} \to \sum}
\document
$$a \eqdef b + \underset{n}\to{\lim} c_n + \sumprime_{k} x_k$$
$$\align a &= \sum_k \topaligned x &= 1 \\ y &= 2 \endtopaligned \\
b &= \topaligned u &= 3 \\ v &= 4 \endaligned \endalign$$
\enddocument`);
  clean(ams);
  assert.match(ams, /<mover/);
  assert.match(ams, /<munder/);
  assert.match(ams, /<mtext>def<\/mtext>/);
  assert.match(ams, /′|&#x2032;|\\prime/);
  // (KaTeX's aligned takes no [t]: nothing of it shows)
  assert.doesNotMatch(ams, /\[t\]|<mi>t<\/mi><mo stretchy="false">\]/);
  // a paper's own \overset is left to it, and \( \) end a formula
  const own = renderDoc(String.raw`\input amstex
\documentstyle{amsppt}
\define\overset#1#2{#2^{#1}}
\document
\(\overset{a}{b}\) and then \(x \to y\)
\enddocument`);
  clean(own);
  assert.match(own, /<msup><mi>b<\/mi><mi>a<\/mi><\/msup>/);
  assert.match(own, /<mo>→<\/mo>/);
  // (whatever way the paper defines it)
  for (const define of [String.raw`\edef\overset#1#2{#2^{#1}}`, String.raw`\newcommand{\overset}[2]{#2^{#1}}`]) {
    const mine = renderDoc(String.raw`\input amstex
\documentstyle{amsppt}
${define}
\document
\(\overset{a}{b}+x\to y\)
\enddocument`);
    clean(mine);
    assert.match(mine, /<msup><mi>b<\/mi><mi>a<\/mi><\/msup><mo>\+<\/mo><mi>x<\/mi><mo>→<\/mo>/);
  }
  // (a missing \to costs no time: each command name is read whole)
  const started = Date.now();
  const long = renderDoc(String.raw`\input amstex
\documentstyle{amsppt}
\document
$\overset{a}{b} ${'\\alpha '.repeat(40)}$
\enddocument`);
  assert.ok(Date.now() - started < 2000, `took ${Date.now() - started} ms`);
  assert.match(long, /<mi>α<\/mi>/);
  // a plain TeX \matrix the paper copies: && repeats its column, struts above and below go
  const plain = render(String.raw`$$\matrix{ a & 0 & b\cr 0 & a^{-1} & c\cr} \quad \thickmuskip=.5\thickmuskip x \mskip\thinmuskip y$$`, String.raw`\makeatletter
\def\matrix#1{\null\,\vcenter{\normalbaselines
    \ialign{\hfil$##$\hfil&&\quad\hfil$##$\hfil\crcr
      \mathstrut\crcr\noalign{\kern-\baselineskip}
      #1\crcr\mathstrut\crcr\noalign{\kern-\baselineskip}}}\,}
\makeatother`);
  clean(plain);
  assert.equal((plain.match(/<mtr>/g) || []).length, 2);
  assert.equal((plain.match(/<mtd/g) || []).length, 6);
  assert.match(plain, /<msup><mi>a<\/mi>/);
  assert.doesNotMatch(plain, /<mn>\.5<\/mn>|<mi>m<\/mi><mi>u<\/mi>/);
  // a glue assignment with stretch and shrink shows nothing of itself
  const glue = render(String.raw`$\thickmuskip=4mu plus 2mu minus 1mu x$`);
  clean(glue);
  assert.match(glue, /<mrow><mi>x<\/mi><\/mrow>|<semantics><mi>x<\/mi>/);
  // (and a letter l after a finished width is the formula's own)
  const after = render(String.raw`$\thickmuskip=4mu l+x \medmuskip=1mu plus 1fill y$`);
  clean(after);
  assert.match(after, /<mi>l<\/mi><mo>\+<\/mo><mi>x<\/mi>/);
  assert.doesNotMatch(after, /<mi>l<\/mi><mi>y<\/mi>/);
  const filll = render(String.raw`$\medmuskip=1mu plus 1filll minus 1mu x$`);
  clean(filll);
  assert.match(filll, /<semantics><mrow><mi>x<\/mi><\/mrow><annotation/);
  // a strut row of the paper's own (not taken back) stays a row
  const spacer = render(String.raw`$\vcenter{\halign{$#$\cr a\cr\mathstrut\cr b\cr}}$`);
  clean(spacer);
  assert.equal((spacer.match(/<mtr>/g) || []).length, 3);
});

test('figures made with epsf, psfig and epsfig, in text and in formulas', () => {
  const draw = (body) => TeXglass.render(`\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}`, {
    resolveImage: (file) => `files/${file}`,
    renderMath: (tex, displayMode, macros) => katex.renderToString(tex, { displayMode, macros, throwOnError: true, strict: 'ignore' }),
  }).html;
  const imgs = (html) => Array.from(html.matchAll(/<img class="graphic" src="files\/([^"]+)"[^>]*?(?: style="([^"]*)")?>/g), (m) => [m[1], m[2] || '']);
  // \epsfxsize is for the next figure only; a group ends it, \global outlasts it
  const text = draw(String.raw`\begin{figure}\epsfxsize=5cm \epsfbox{wave.eps}\caption{A wave}\end{figure}
\epsfbox[0 0 72 72]{dot.eps} {\epsfysize=1truein} \epsffile{ring.eps}
{\global\epsfxsize=.5\hsize} \epsffile{half.eps}
\psfig{figure=knot.ps,width=3cm,angle=-90} \epsfig{file=braid.eps,height=2cm} \psfig{silent=}`);
  assert.deepEqual(imgs(text), [
    ['wave.eps', 'width:14.226em'], ['dot.eps', ''], ['ring.eps', ''], ['half.eps', 'width:50%'],
    ['knot.ps', 'width:8.536em'], ['braid.eps', 'height:5.691em'],
  ]);
  // nothing of the sizes or keys shows as text; a psfig with no file says what it was
  assert.doesNotMatch(text.replace(/<[^>]*>/g, ''), /5cm|truein|hsize|figure=|72 72/);
  assert.match(text, /\[image: \\psfig\{silent=\}\]/);
  // in a formula: the figure where the formula has it, at \epsfxsize
  const math = draw(String.raw`$\Psi=\epsfbox{cross.eps}$ and $\epsfxsize=2cm \epsffile{cup.eps}$ and $\cdot=\psfig{figure=dot.ps}$`);
  clean(math);
  assert.equal((math.match(/tg-math-figure/g) || []).length, 3);
  assert.match(math, /<img class="graphic" src="files\/cup\.eps" alt="cup\.eps" style="width:5\.691em">/);
  assert.match(math, /src="files\/cross\.eps"/);
  // a size set in a formula ends with its group and with the formula; a figure uses it up
  // (the file and the width the paper asks for)
  const sizes = (body) => Array.from(draw(body).matchAll(/<img[^>]*?src="files\/([^"]+)"[^>]*>/g),
    (m) => `${m[1]} ${(/width:[\d.]+em/.exec(m[0]) || [''])[0]}`.trim());
  assert.deepEqual(sizes(String.raw`$ {\epsfxsize=2cm x} + \epsfbox{f.eps}$`), ['f.eps']);
  assert.deepEqual(sizes(String.raw`$\epsfxsize=3cm x$ \epsfbox{outside.eps}`), ['outside.eps']);
  assert.deepEqual(sizes(String.raw`$\epsfxsize=2cm {\epsfbox{same.eps}} \epsfbox{after.eps}$ $\epsfbox{next.eps}$`),
    ['same.eps width:5.691em', 'after.eps', 'next.eps']);
  // \global in a formula: through its groups and into the text after it
  assert.deepEqual(sizes(String.raw`$\global\epsfxsize=2cm\epsfbox{a.eps}$ $ {\global\epsfxsize=2cm} \epsfbox{b.eps}$ $ {\global\epsfxsize=3cm x}$ \epsfbox{c.eps} \epsfbox{d.eps}`),
    ['a.eps width:5.691em', 'b.eps width:5.691em', 'c.eps width:8.536em', 'd.eps']);
  // (one set in the text before the formula is used there, and used up)
  assert.deepEqual(sizes(String.raw`\epsfxsize=2cm $\epsfbox{m.eps}$ \epsfbox{t.eps}`), ['m.eps width:5.691em', 't.eps']);
  // a paper's own \epsfbox wins
  const own = draw(String.raw`\def\epsfbox#1{(figure #1)}\epsfbox{a.eps}`);
  assert.match(own, /\(figure a\.eps\)/);
  assert.doesNotMatch(own, /<img/);
});

test('plain TeX papers of the 1990s: redefined maths commands, display halves, copied alignments, sized fonts', () => {
  // a maths command the paper made text (\ni as \noindent) leaves its other macros in the text
  const ni = render(String.raw`\def\ni{\noindent}\def\Def{\bigbreak\ni{\bf Definition. }}\def\pr{\ni{\it Proof. }}
\Def A set $X$ is good. \pr Clear.`);
  clean(ni);
  assert.match(ni, /<strong>Definition\. <\/strong>A set/);
  assert.match(ni, /<em class="it">Proof\. <\/em>Clear/);
  // a macro that ends the display it is used in (\eqno… $$), and the $…$ after it still pair up
  const half = render(String.raw`\def\qeddis{\eqno(5) $$}
$$ a = b. \qeddis
Then $y$ and $z$ hold.`);
  clean(half);
  assert.equal((half.match(/math-display/g) || []).length, 1);
  assert.match(half, /<\/div>\s*<p>Then /);
  // (a box with a formula of its own, $\;$, is no half)
  assert.match(render(String.raw`\def\blob{\mbox{$\;\;$\vrule height 1ex}}Text $a \blob$ and $b$.`), /data-tex="a \\blob"[^]*data-tex="b"/);
  // (a $ inside \csname…\endcsname is a name, not maths)
  assert.match(render(String.raw`\newcommand{\reset}{\csname $addtoreset\endcsname}\reset Text $x$ and $y$.`), /data-tex="x"[^]*data-tex="y"/);
  // papers' own copies of plain TeX's \eqalignno and \displaylines with numbers
  const aligned = render(String.raw`\makeatletter
\def\Eqalign#1{\displ@y \tabskip=\centering
\halign to \displaywidth{\hfil$\@lign\displaystyle{##}$\tabskip=0pt
&$\@lign\displaystyle{{}##}$\hfil\tabskip=\centering
&\llap{$\@lign##$}\tabskip=0pt\crcr#1\crcr}}
\def\linesno #1{\displ@y\halign{
\hbox to\displaywidth{$\@lign\hfil\displaystyle##\hfil$}&\llap{$##$}\crcr#1\crcr}}
\makeatother
$$\Eqalign{a &= b & (1)\cr c &= d & (2)\cr}$$
$$\linesno{x = y & (3)\cr z = w \cr}$$`);
  clean(aligned);
  for (const n of ['(1)', '(2)', '(3)']) assert.ok(aligned.includes(n), n);
  // plain TeX's fonts by size and the paper's size switches, in formulas
  clean(render(String.raw`$A_{\hbox{\sixrm R}} + {\eightpoint x} + \leavevmode y$`));
  // a ruled \halign table in a display: \tabskip glue and \omit cells
  const table = render(String.raw`$$\vbox{\tabskip=0pt\offinterlineskip
\halign{\strut#&\vrule#\tabskip=1em plus2em&\hfil#\hfil&\vrule#\tabskip=0pt\cr
&&\omit\hidewidth $g$\hidewidth&\cr && a &\cr}}$$`);
  clean(table);
  assert.doesNotMatch(table.replace(/data-tex="[^"]*"/g, '').replace(/<annotation[^]*?<\/annotation>/g, ''), /tabskip|omit/);
  // \mathchar"XYZZ (AAS-style \lesssim) and LaTeX 2.09's \newfont
  const chars = render(String.raw`\def\spose#1{\hbox to 0pt{#1\hss}}
\def\lta{\mathrel{\spose{\lower 3pt\hbox{$\mathchar"218$}}\raise 2.0pt\hbox{$\mathchar"13C$}}}
\newfont{\Bbbb}{msbm7 scaled 1200}
$a \lta b$, $\mathchar"7141 + \mathchar"0A$ and $\hbox{$\mbox{\Bbbb Z}$}$`);
  clean(chars);
  assert.match(chars, /∼/);
  assert.match(chars, /&lt;/);
  // plain TeX's own \sum is \mathchar"1350 (cmex10), and a slot not read here stays visible
  const sum = render(String.raw`$\mathchar"1350_{i=1}^n x_i$ and $\mathchar"1362$`);
  assert.match(sum, /∑/);
  // literal code shows a dollar macro by its name
  const lit = render(String.raw`\def\D{$}\verb|\D| and
\begin{verbatim}
\D
\end{verbatim}`);
  assert.equal((lit.match(/\\D/g) || []).length, 2);
  // a display half copied with \let is not written out there; plain TeX's \int stays maths
  const copied = render(String.raw`\def\D{$$}\let\saved\D Text $x$ and $y$.`);
  clean(copied);
  assert.match(copied, /data-tex="x"/);
  assert.match(copied, /data-tex="y"/);
  const prim = render(String.raw`\def\int{\intop\nolimits}\def\example{\int f(x) dx}Here \example.`);
  clean(prim);
  assert.match(prim, /∫/);
  // a definition in \iffalse … \fi defines nothing
  const off = render(String.raw`\def\D{Done}\iffalse\def\D{$}\fi \D{} Text $x$ and $y$.`);
  clean(off);
  assert.match(off, /Done/);
  assert.match(off, /data-tex="y"/);
  // a font slot keeps its glyph when the paper redefined the command's name
  const slots = render(String.raw`\def\Gamma{G}\def\ni{\noindent}$\mathchar"7000$ and $a\mathchar"3233 b$`);
  clean(slots);
  assert.match(slots, /Γ/);
  assert.match(slots, /∋/);
  // an \iffalse's \else branch counts; \providecommand of a defined name does nothing
  for (const src of [String.raw`\def\D{$}\iffalse\else\def\D{Done}\fi \D{} Text $x$ and $y$.`,
    String.raw`\def\D{Done}\providecommand{\D}{$}\D{} Text $x$ and $y$.`,
    String.raw`\def\D{$}\let\D\relax Done \D Text $x$ and $y$.`,
    String.raw`\def\D{Done}\def\setup{\def\D{$}}\D{} Text $x$ and $y$.`,
    String.raw`\def\D{Done}\iftrue\else\def\D{$}\fi\D{} Text $x$ and $y$.`,
    String.raw`\def\D{Done}\ifnum1=2 \def\D{$}\fi\D{} Text $x$ and $y$.`,
    String.raw`\def\D{$}\def\hide{\iffalse}\def\D{Done}\def\endhide{\fi}\D{} Text $x$ and $y$.`,
    String.raw`\def\D{$}\verb|\iffalse|\def\D{Done}\verb|\fi| \D{} Text $x$ and $y$.`,
    String.raw`\def\D{$}\def\D#1{Done #1}\D{} Text $x$ and $y$.`]) {
    const out = render(src);
    clean(out);
    assert.match(out, /Done/);
    assert.match(out, /data-tex="y"/);
  }
  // a half defined in a group ends with it
  for (const src of [String.raw`\def\D{Done}{\def\D{$}}\D{} Text $x$ and $y$.`,
    String.raw`\def\D{Done}\begingroup\def\D{$}\endgroup\D{} Text $x$ and $y$.`]) {
    const out = render(src);
    clean(out);
    assert.match(out, /data-tex="x"[^]*data-tex="y"/);
  }
  // a definition shown in \verb defines nothing; a \let copy of \sum stays maths
  const sample = render(String.raw`\def\D{Done}\verb|\def\D{$}| \D{} Text $x$ and $y$.`);
  clean(sample);
  assert.match(sample, /Done/);
  assert.match(sample, /data-tex="y"/);
  const saved = render(String.raw`\let\oldsum\sum\def\sum{\oldsum}\def\expr{\sum a}Here \expr.`);
  clean(saved);
  assert.match(saved, /∑/);
  // a half named in another macro's body is looked up when that macro is used
  const later = render(String.raw`\def\D{$}\def\saved{\D}\def\D{Done}\saved{} Text $x$ and $y$.`);
  clean(later);
  assert.match(later, /Done/);
  assert.match(later, /data-tex="y"/);
  // an alignment whose template adds maths of its own keeps it
  const own = render(String.raw`\makeatletter\def\displ@y{}\def\F#1{\displ@y\halign{$f(##)$\crcr#1\crcr}}\makeatother
$$\F{x\cr y\cr}$$`);
  assert.equal((own.replace(/<annotation[^]*?<\/annotation>/g, '').replace(/<[^>]+>/g, '').match(/f\(/g) || []).length >= 2, true);
  // a length whose name starts with new is still a length
  const glue = render(String.raw`\def\newwidth{2pt}\vskip\newwidth Text.`);
  assert.doesNotMatch(glue, /2pt/);
  assert.match(sum, /color:#cc0000;">\\mathchar&quot;1362</);
  // a length set from another (\jot) does not swallow the definition after it
  clean(render(String.raw`\newdimen\gap \gap\jot
\newif\ifold \oldtrue \def\new{\oldfalse}
$$\new a = b$$`));
});

test('a space command or \\big right before a script, textcomp symbols in text, and TIPA symbols', () => {
  // KaTeX's \, \; \! \quad end in \relax, which a script after them can't take; TeX puts the
  // script on an empty nucleus
  const spaces = render(String.raw`\newcommand{\G}{\mathbb G\,}
$\G_n$ and $a\;^2$ and $b\!_k$ and $c\quad_1 d\qquad^2 e\enskip_3$ and $\text{a\quad b}$ and $x\,-1$`);
  clean(spaces);
  // the same spaces as before where no script follows
  const plain = (tex) => katex.renderToString(tex, { throwOnError: true }).replace(/<annotation[\s\S]*?<\/annotation>/, '');
  assert.equal(plain(String.raw`a\,b\;c\!d\quad e\qquad f\enskip g`),
    plain(String.raw`a\mskip3mu b\mskip5mu c\mskip-3mu d\hskip1em e\hskip2em f\hskip.5em g`));
  // ^\big( : the sized delimiter as the script, as in plain TeX
  clean(render(String.raw`$\vphantom{(^\big(} x^\Bigl[ y_\biggm| z^\big\langle$`));
  // textcomp and textgreek symbols in text, not only in formulas
  const text = render(String.raw`A \textonehalf{} cup, 5\textmu m, \textpm 2, \textgamma-rays.`);
  assert.match(text, /A ½ cup, 5[µμ]m, ±2, γ-rays\./);
  // tipa: its symbols in text and formulas, and its own \textepsilon (ɛ), not textgreek's (ε)
  const ipa = render(String.raw`[\textesh\textschwa\textprimstress t\textopeno\textlengthmark\textglotstop] \textepsilon
$\text{\textyogh}\wedge\textschwa$`, '\\usepackage{tipa}');
  clean(ipa);
  assert.match(ipa, /\[ʃəˈtɔːʔ\] ɛ/);
  assert.match(ipa, />ʒ</);
  assert.match(render(String.raw`\textepsilon`), /ε/);
});

test('upright Greek, \\shortstack, \\vline in a formula, siunitx bytes, marvosym euro and mn2e \\bmath', () => {
  const html = render(String.raw`$\upalpha+\Upgamma+\chiup_K+\varepsilonup\in\varmathbb{N}$ and
$a \mathrel{\shortstack{$>$\\[-2pt]$\sim$}} b$, \shortstack[l]{one\\two}, $f\vline_{x=0}$,
\SI{4}{\giga\byte}, \SI{8}{\bit}, 20\,\EUR{} and $\@bsphack x\@esphack$`);
  clean(html);
  assert.match(html, /α/);
  assert.match(html, /Γ/);
  assert.match(html, /χ/);
  assert.match(html, /<span>one<\/span><span>two<\/span>/);
  // lowercase upright Greek is drawn upright, not in the italic of plain \alpha
  const greek = render(String.raw`$\upalpha\alpha\chiup$`);
  assert.match(greek, /<span class="mord textup">α<\/span>/);
  assert.match(greek, /<span class="mord mathnormal"[^>]*>α<\/span>/);
  assert.match(greek, /<span class="mord textup">χ<\/span>/);
  // \shortstack keeps a row's [gap], also after \\*
  const gaps = render(String.raw`\shortstack{one\\[1em]two} \shortstack{a\\*[-2pt]b} $\shortstack{c\\*[2pt]d}$`);
  clean(gaps);
  assert.match(gaps, /<span style="margin-bottom:1em">one<\/span><span>two<\/span>/);
  assert.match(gaps, /<span style="margin-bottom:-2pt">a<\/span><span>b<\/span>/);
  // a \\ inside a row's own environment or formula stays in that row
  const nested = render(String.raw`\shortstack{$\begin{matrix}a\\b\end{matrix}$\\c} $\shortstack{$\begin{matrix}a\\b\end{matrix}$\\c}$`);
  clean(nested);
  assert.equal((nested.match(/<span>c<\/span>/g) || []).length, 1);
  assert.doesNotMatch(gaps.replace(/data-tex="[^"]*"|<annotation[\s\S]*?<\/annotation>/g, ''), /\*\[/);
  assert.match(html, /GB/);
  assert.match(html, /€/);
  // the paper's own upright Greek wins
  assert.doesNotMatch(render(String.raw`\newcommand{\upalpha}{Q}$\upalpha$`), /α/);
  // mn2e's bold maths
  clean(renderDoc(String.raw`\documentclass{mn2e}\begin{document}$\bmath{e}_1$\end{document}`));
});

test("a paper's own \\big before a script, amscd's \\CD … \\endCD, \\ignorespacesafterend and REVTeX's \\openone", () => {
  // the paper's \big is a word, not the sized delimiter: R^\big_{n} is R^{big}_{n}
  const own = renderDoc(String.raw`\documentclass{article}\def\big{{\operatorname{big}}}\begin{document}
$F^\big_{Q}$ and $R^\big)$ and $x_{\big:}$\end{document}`);
  clean(own);
  assert.match(own, /data-tex="F\^\\big_\{Q\}"/);
  // LaTeX's \big still braced as before
  clean(render(String.raw`$x^\big( y$`));
  // …and so is a paper's \big that is another sized delimiter
  for (const pre of [String.raw`\let\big\Big`, String.raw`\newcommand{\big}[1]{\Big#1}`, String.raw`\def\big{\Big}`,
    String.raw`\newcommand{\myBig}[1]{\Big#1}\newcommand{\big}[1]{\myBig#1}`, String.raw`\newcommand{\big}[1]{\relax\Big#1}`,
    String.raw`\newcommand{\myBig}{\Big}\def\big{\relax\myBig}`, String.raw`\def\big{\protect\Big}`,
    String.raw`\def\big{\csname Big\endcsname}`, String.raw`\def\big{\mathord}`, String.raw`\let\big\operatorname`]) {
    clean(renderDoc(String.raw`\documentclass{article}${pre}\begin{document}$x^\big( y$\end{document}`));
  }
  const cd = renderDoc(String.raw`\documentclass{article}\usepackage{amscd}\begin{document}
$$\CD A @>f>> B \\ @VVV @VVgV \\ C @>>> D \endCD$$ and $$\CD A @>>> \Gamma \endCD$$ and
\begin{equation}\begin{minipage}{3cm}x\end{minipage}\ignorespacesafterend\end{equation}
\end{document}`);
  clean(cd);
  assert.doesNotMatch(cd.replace(/data-tex="[^"]*"|<annotation[\s\S]*?<\/annotation>/g, ''), /endCD|ignorespaces/);
  // a paper's own \CD and \endCD keep their meaning
  for (const pre of [String.raw`\newcommand{\CD}{c}\newcommand{\endCD}{d}`, String.raw`\def\endCD{d}`, String.raw`\newcommand{\CD}{c}`]) {
    const mine = renderDoc(String.raw`\documentclass{article}${pre}\begin{document}$\CD x\endCD$\end{document}`);
    assert.match(mine, /data-tex="\\CD x\\endCD"/);
  }
  for (const pre of [String.raw`\newcommand{\CD}{c}\newcommand{\endCD}{d}`, String.raw`\newcommandx{\CD}{c}\newcommandx{\endCD}{d}`,
    String.raw`\DeclareMathOperator{\CD}{c}\DeclareMathOperator{\endCD}{d}`, String.raw`\NewCommandCopy\CD\alpha\NewCommandCopy\endCD\beta`,
    String.raw`\chardef\CD=99\chardef\endCD=100`]) {
    clean(renderDoc(String.raw`\documentclass{article}${pre}\begin{document}$\CD x\endCD$\end{document}`));
  }
  clean(renderDoc(String.raw`\documentclass{revtex4}\begin{document}$H = a\openone$, $P_\openone$, $\sqrt\openone$\end{document}`));
  // a paper's own \openone wins
  assert.match(renderDoc(String.raw`\documentclass{revtex4-2}\newcommand{\openone}{I}\begin{document}$\openone$\end{document}`), />I</);
});

test('a formula opened with $ and closed with \\), as LaTeX allows', () => {
  const html = render(String.raw`\begin{itemize}\item {$\mathcal{C}_i \gets \left\{\xi : \xi < c\right\}\)} then $y$ and \(z\) and $\text{\(w\)}$.\end{itemize}`);
  clean(html);
  assert.equal((html.match(/class="math math-inline"/g) || []).length, 4);
  assert.match(html.replace(/<span class="katex">[\s\S]*?<\/annotation><\/semantics><\/math><\/span>/g, ''), /then/);
  // the formula ends at the \), which is not part of it
  assert.equal(/data-tex="([^"]*)"/.exec(html)[1], String.raw`\mathcal{C}_i \gets \left\{\xi : \xi &lt; c\right\}`);
  // a paper's own \) (\def\){\right)}) is a command inside the formula, not its end
  const own = render(String.raw`$T = \( n/2 \)^{2/3}$ and $O\(A\)$`, String.raw`\def\({\left(}\def\){\right)}`);
  clean(own);
  assert.deepEqual(Array.from(own.matchAll(/data-tex="([^"]*)"/g), (m) => m[1]), [String.raw`T = \( n/2 \)^{2/3}`, String.raw`O\(A\)`]);
  // \) is taken only when the formula has no $ of its own before its group or paragraph
  // ends, so a \) the formula uses otherwise stays inside it
  for (const [body, first] of [
    [String.raw`$\def\){\right)}\left(x\)$ and $y$.`, String.raw`\def\){\right)}\left(x\)`],
    [String.raw`$\iffalse\)\fi x$ and $y$.`, String.raw`\iffalse\)\fi x`],
    [String.raw`$\def\paren#1\){#1}\paren x\)$ and $y$.`, String.raw`\def\paren#1\){#1}\paren x\)`],
  ]) {
    const html = render(body);
    clean(html);
    assert.deepEqual(Array.from(html.matchAll(/data-tex="([^"]*)"/g), (m) => m[1]), [first, 'y'], body);
  }
  // in a paragraph of its own, $ … \) ends at the \)
  const para = render(String.raw`Then $x^2\) holds.

Next $y$.`);
  clean(para);
  assert.deepEqual(Array.from(para.matchAll(/data-tex="([^"]*)"/g), (m) => m[1]), ['x^2', 'y']);
});
