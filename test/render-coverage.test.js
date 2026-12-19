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
