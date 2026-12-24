'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const katex = require('katex');
const TeXglass = require('../src/texglass.js');

// Render math as a readable marker so tests can see exactly what KaTeX would get.
const plain = (src) => TeXglass.render(src, { renderMath: (t, d) => `[${d ? 'D' : 'I'}:${t.trim()}]`, today: 'TODAY' });
const text = (html) => html.replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ');

test('numbers theorems within sections with a shared counter', () => {
  const { html } = plain(String.raw`
\newtheorem{theorem}{Theorem}[section]
\newtheorem{lemma}[theorem]{Lemma}
\begin{document}
\section{One}
\begin{lemma}A\end{lemma}
\begin{theorem}[Big]B\end{theorem}
\section{Two}
\begin{theorem}C\end{theorem}
\end{document}`);
  const t = text(html);
  assert.match(t, /Lemma 1\.1\. A/);
  assert.match(t, /Theorem 1\.2 \(Big\)\. B/);
  assert.match(t, /Theorem 2\.1\. C/);
});

test('\\ref, \\eqref and \\cref resolve labels, including forward references', () => {
  const { html, warnings } = plain(String.raw`
\newtheorem{thm}{Theorem}
\newtheorem{lem}[thm]{Lemma}
See Lemma~\ref{lem:a}, \cref{lem:a}, \Cref{eq:x} and \eqref{eq:x}.
\begin{thm}x\end{thm}
\begin{lem}\label{lem:a}
\begin{equation}\label{eq:x} a = b \end{equation}
\end{lem}`);
  const t = text(html);
  assert.match(t, /See Lemma 2, lemma 2, Equation \(1\) and \(1\)\./);
  assert.deepEqual(warnings, []);
  assert.match(html, /<div class="theorem[^"]*" id="(thm-\d+)"[^>]*>.*Lemma 2/);
});

test('label inside a theorem after an equation still refers to the theorem', () => {
  const { html } = plain(String.raw`
\begin{theorem}
\begin{equation} x \end{equation}
\label{t}
\end{theorem}
Theorem \ref{t}.`);
  assert.match(text(html), /Theorem 1\.$/m);
});

test('default theorem environments work without \\newtheorem', () => {
  const t = text(plain(String.raw`\begin{theorem}a\end{theorem}\begin{definition}b\end{definition}\begin{remark*}c\end{remark*}`).html);
  assert.match(t, /Theorem 1\. a/);
  assert.match(t, /Definition 2\. b/);
  assert.match(t, /Remark\. c/);
});

test('unnumbered theorems via \\newtheorem*', () => {
  const t = text(plain(String.raw`\newtheorem*{claim}{Claim}\begin{claim}x\end{claim}`).html);
  assert.match(t, /Claim\. x/);
});

test('sections are numbered and \\appendix switches to letters', () => {
  const { html } = plain(String.raw`
\section{A}\label{s:a}\subsection{B}\label{s:b}\section*{Unnumbered}\appendix\section{Extra}\label{s:x}
\ref{s:a} \ref{s:b} \ref{s:x}`);
  const t = text(html);
  assert.match(t, /1A/);
  assert.match(t, /1\.1B/);
  assert.match(t, /AExtra/);
  assert.match(t, /1 1\.1 A/);
});

test('align numbers each row, honours \\nonumber and \\tag', () => {
  const { html } = plain(String.raw`
\begin{align}
 a &= b \label{r1} \\
 c &= d \nonumber \\
 e &= f \tag{$*$} \label{r3}
\end{align}
\eqref{r1} \eqref{r3}`);
  assert.match(html, /\[D:\\begin\{align\*\}\s*a &= b\s*\\tag\{1\} \\\\\s*c &= d\s*\\\\\s*e &= f\s*\\tag\{\$\*\$\}\\end\{align\*\}\]/);
  // the tag's maths is drawn, as in the PDF, not shown as TeX
  assert.match(text(html), /\(1\) \(\[I:\*\]\)/);
});

test('\\numberwithin{equation}{section}', () => {
  const { html } = plain(String.raw`\numberwithin{equation}{section}\section{S}\begin{equation}\label{e}x\end{equation}\ref{e}`);
  assert.match(html, /\\tag\{1\.1\}/);
  assert.match(text(html), /1\.1$/m);
});

test('inline and display math delimiters', () => {
  const { html } = plain(String.raw`a $x$ b \(y\) c $$z$$ d \[w\] e \begin{equation*}v\end{equation*}`);
  for (const m of ['[I:x]', '[I:y]', '[D:z]', '[D:w]', '[D:v]']) assert.ok(html.includes(m), m);
});

test('refs inside math become text', () => {
  const { html } = plain(String.raw`\begin{equation}\label{a}x\end{equation} $\stackrel{\eqref{a}}{=}$`);
  assert.ok(html.includes('[I:\\stackrel{\\text{(1)}}{=}]'));
});

test('missing references are flagged', () => {
  const { html, warnings } = plain(String.raw`See \ref{nope}.`);
  assert.match(html, /ref-missing/);
  assert.deepEqual(warnings, ['Undefined reference "nope".']);
});

test('enumerate items can be labelled and referenced', () => {
  const t = text(plain(String.raw`
\begin{enumerate}[label=(\alph*)]
\item\label{i1} one
\item\label{i2} two
\end{enumerate}
\begin{enumerate}\item x \begin{enumerate}\item\label{n} y\end{enumerate}\end{enumerate}
\ref{i2} \ref{n}`).html);
  assert.match(t, /\(a\)\s*one/);
  assert.match(t, /\(b\) \(1a\)|\(b\) 1a/);
});

test('user macros reach KaTeX and expand in text', () => {
  let seen = null;
  const r = TeXglass.render(String.raw`\newcommand{\R}{\mathbb{R}}\newcommand{\ie}{i.e.}\DeclareMathOperator{\Hom}{Hom} $\R \Hom$ \ie`, {
    renderMath: (t, d, macros) => { seen = macros; return 'M'; },
  });
  assert.equal(seen['\\R'], '\\mathbb{R}');
  assert.equal(seen['\\Hom'], '\\operatorname{Hom}');
  assert.match(text(r.html), /M i\.e\./);
});

// Render with real KaTeX and drop the source annotation, so a formula using
// user macros can be compared with the same formula written out by hand.
const katexOpts = { throwOnError: true, strict: 'ignore' };
const dropAnnotation = (html) => html.replace(/<annotation[^]*?<\/annotation>/g, '');
const renderKaTeX = (tex, displayMode, macros) =>
  dropAnnotation(katex.renderToString(tex, Object.assign({ displayMode, macros }, katexOpts)));
// the drawn part of KaTeX's output, without its MathML
const visible = (html) => html.replace(/<span class="katex-mathml">[\s\S]*?<\/math><\/span>/g, '');
const realMath = (src) => TeXglass.render(src, { renderMath: renderKaTeX });
const handMath = (tex) => dropAnnotation(katex.renderToString(tex, Object.assign({ displayMode: false }, katexOpts)));

test('declared math glue registers work through macros and keep their natural width', () => {
  const { html, unknownCommands, defs } = realMath(String.raw`\newmuskip\uappskip
\newmuskip\padding
\padding=2.5mu plus 1mu minus 0.5mu
\DeclareMathOperator{\OpApp}{\mkern\uappskip\underline{\mkern-\padding\mathsf{call}\mkern-\padding}\mkern\padding}
\begin{document}$x\OpApp y$\end{document}`);
  const expected = String.raw`x\operatorname{\mkern0mu\underline{\mkern-2.5mu\mathsf{call}\mkern-2.5mu}\mkern2.5mu}y`;
  assert.doesNotMatch(html, /math-error/);
  assert.ok(visible(html).includes(visible(handMath(expected))));
  assert.ok(!unknownCommands.includes('\\newmuskip'));
  const [snippet] = TeXglass.renderSnippets(JSON.parse(JSON.stringify(defs)), [String.raw`x\OpApp y`], { renderMath: renderKaTeX });
  assert.equal(visible(snippet), visible(handMath(expected)));
});

test('a figure may pack rows with zero arraystretch without changing subsequent arrays', () => {
  const array = String.raw`\begin{array}{c} x \\ y \end{array}`;
  const src = String.raw`\renewcommand{\arraystretch}{1.5}
\begin{document}\begin{figure}\renewcommand{\arraystretch}{0}$` + array +
    String.raw`$\end{figure}Outside: $` + array + String.raw`$\end{document}`;
  const { html } = realMath(src);
  const compact = handMath(String.raw`\def\arraystretch{0.000001}` + array);
  const outside = handMath(String.raw`\def\arraystretch{1.5}` + array);
  assert.doesNotMatch(html, /math-error/);
  assert.ok(html.includes(compact));
  assert.ok(html.includes(outside));
  assert.notEqual(compact, outside);
});

test('rules inside text boxes render without changing the surrounding math shifts', () => {
  const src = String.raw`\Gamma\mbox{$\,$\rule[2pt]{11pt}{0.2pt}$\triangleright\,$}\Gamma`;
  const expected = String.raw`\Gamma\text{$\,$$\rule[2pt]{11pt}{0.2pt}$$\triangleright\,$}\Gamma`;
  assert.ok(realMath('$' + src + '$').html.includes(handMath(expected)));
  const rule = String.raw`\rule{1em}{1pt}`;
  assert.ok(realMath('$' + rule + '$').html.includes(handMath(rule)));
});

test('a paper\'s own \\newarrow command is not read as diagrams.sty', () => {
  const t = text(plain(String.raw`\newcommand{\newarrow}[1]{\textbf{#1}}\begin{document}\newarrow{go} Next sentence.\end{document}`).html);
  assert.match(t, /go Next sentence\./);
});

test('diagrams.sty arrows keep both labels outside a diagram', () => {
  const pre = String.raw`\usepackage{amsmath, diagrams}
\newarrow{Mono}>--->
\newarrow{Epic}----{>>}
\begin{document}`;
  const texs = [
    String.raw`A\rTo^{f}_{g}B`,
    String.raw`B\lTo{u}{v}A`,
    String.raw`A\rMono^{f}_{g}B`,
    String.raw`B\lMono A`,
    String.raw`B\lEpic^{h}A`,
  ];
  const expected = [
    String.raw`A\xrightarrow[{g}]{f}B`,
    String.raw`B\xleftarrow[{v}]{u}A`,
    String.raw`A\mathrel{\overset{f}{\underset{g}{\rightarrowtail}}}B`,
    String.raw`B\leftarrowtail A`,
    String.raw`B\xtwoheadleftarrow{h}A`,
  ].map(handMath);
  const { html, defs } = realMath(pre + texs.map((tex) => '$' + tex + '$').join(' and ') + '\\end{document}');
  for (const arrow of expected) assert.ok(html.includes(arrow));
  assert.doesNotMatch(html, /math-error/);
  assert.deepEqual(TeXglass.renderSnippets(JSON.parse(JSON.stringify(defs)), texs, { renderMath: renderKaTeX }), expected);
});

test('diagrams.sty arrows defined with braced heads such as {->} work in ordinary math and in diagrams', () => {
  const pre = String.raw`\usepackage{diagrams}
\newarrow{To}----{->}
\newarrow{Inj}>---{->}
\begin{document}`;
  const { html } = realMath(pre + String.raw`$A\rTo^{f}B$ and $A\rInj B$
\begin{diagram} A & \rTo^{f} & B \\ \dInj && \dTo \\ C & \rTo & D \end{diagram}\end{document}`);
  assert.ok(html.includes(handMath(String.raw`A\xrightarrow{f}B`)));
  assert.ok(html.includes(handMath(String.raw`A\rightarrowtail B`)));
  assert.doesNotMatch(html, /math-error|graphic-placeholder/);
});

test('a diagrams.sty cell with an arrow next to an object is drawn as maths, not as source', () => {
  const { html } = realMath(String.raw`\usepackage{diagrams}\begin{document}
\begin{diagram} & X \rTo^{f} & Y & \rTo^{g} Z & \end{diagram}\end{document}`);
  assert.doesNotMatch(html, /math-error|graphic-placeholder/);
  assert.ok(html.includes(handMath(String.raw`\displaystyle X \xrightarrow{f}`).replace(/^<span class="katex">/, '')));
});

test('a paper\'s own environments are written out inside a formula', () => {
  const { html } = realMath(String.raw`\newenvironment{stackAux}[2]{\setlength{\arraycolsep}{0pt}\begin{array}[#1]{#2}}{\end{array}}
\newenvironment{stackTL}{\begin{stackAux}{t}{l}}{\end{stackAux}}
\begin{document}$x = \begin{stackTL} a \\ b \end{stackTL}$\end{document}`);
  assert.doesNotMatch(html, /math-error/);
  assert.ok(visible(html).includes(visible(handMath(String.raw`x = \begin{array}{l} a \\ b \end{array}`))));
});

test('a paper\'s environment in a formula is a group, and its \\ref and token edges are kept', () => {
  const { html } = realMath(String.raw`\newenvironment{colored}{\color{red}}{}
\newenvironment{al}{\alpha}{}
\newenvironment{see}{\text{see \eqref{eq:a}}}{}
\begin{document}\begin{equation}\label{eq:a}a=b\end{equation}
$a+\begin{colored}b\end{colored}+c$ and $\begin{al}x\end{al}$ and $\begin{see}\end{see}$\end{document}`);
  assert.doesNotMatch(html, /math-error|eq:a/);
  assert.ok(visible(html).includes(visible(handMath(String.raw`a+\begingroup\color{red}b\endgroup+c`))));
  assert.ok(visible(html).includes(visible(handMath(String.raw`\alpha x`))));
  // relations keep their spacing across the environment's edges
  const { html: rel } = realMath(String.raw`\newenvironment{rel}{}{}\begin{document}$A\begin{rel}=\end{rel}B$\end{document}`);
  assert.ok(visible(rel).includes(visible(handMath('A=B'))));
});

test('\\scalerel keeps the second object unless starred, and skips a width', () => {
  const { html } = realMath(String.raw`\begin{document}$\scalerel{X}{Y}$ and $\scalerel*[2ex]{X}{Y}$\end{document}`);
  assert.doesNotMatch(html, /math-error/);
  assert.ok(html.includes(handMath(String.raw`{\large X} Y`)));
  // an operator reference keeps its limits
  const { html: sum } = realMath(String.raw`\begin{document}\[\scalerel{X}{\sum}_{i=1}^n\]\end{document}`);
  assert.match(sum, /<munderover>/);
  assert.ok(html.includes(handMath(String.raw`{\large X}`)));
});

test('a diagrams.sty cell reads TeX commands: a row break before letters is no arrow', () => {
  const { html } = realMath(String.raw`\usepackage{diagrams}\begin{document}
\begin{diagram} A & \rTo & \begin{matrix}1\\dTo\end{matrix} \end{diagram}\end{document}`);
  assert.doesNotMatch(html, /graphic-placeholder/);
});

test('a diagrams.sty cell is judged by what its macros expand to', () => {
  const { html } = realMath(String.raw`\usepackage{diagrams}\newarrow{Dotted}....>
\newcommand{\object}{\ifmmode B\else\rDotted^f\fi}\begin{document}
\begin{diagram} A\object & \rTo & C \end{diagram}\end{document}`);
  assert.doesNotMatch(html, /graphic-placeholder/);
});

test('a diagrams.sty grid falls back only for arrows it knows, named by KaTeX itself', () => {
  for (const cell of [String.raw`A\rHeading`, String.raw`A\text{Undefined control sequence: \textbackslash rDotted}`,
    String.raw`A\textcolor{#cc0000}{\text{\textbackslash rDotted}}`]) {
    const { html } = realMath(String.raw`\usepackage{diagrams}\newarrow{Dotted}....>\begin{document}
\begin{diagram} ` + cell + String.raw` & \rTo & B \end{diagram}\end{document}`);
    assert.doesNotMatch(html, /graphic-placeholder/, cell);
  }
});

test('a diagrams.sty probe never replaces the paper\'s own paired delimiter', () => {
  const { html } = realMath(String.raw`\usepackage{diagrams,mathtools}\DeclarePairedDelimiter{\dTo}{\langle}{\rangle}\begin{document}
\begin{diagram} A\dTo{x} & \rTo & B \end{diagram}\end{document}`);
  assert.doesNotMatch(html, /graphic-placeholder/);
  assert.match(html, /⟨/);
});

test('a diagrams.sty grid that falls back to source takes back its footnotes', () => {
  const { html } = realMath(String.raw`\usepackage{diagrams}\newarrow{Dotted}....>\begin{document}
\begin{diagram} A\footnote{Diagram note} & \rTo & B\rDotted^f \end{diagram}
Text.\footnote{Visible note}\end{document}`);
  assert.match(html, /graphic-placeholder/);
  assert.doesNotMatch(html, /Diagram note<\/|id="fn-2"/);
  assert.match(html, /id="fnref-1"/);
  // and its number: the visible note is 1
  assert.match(html, /id="fnref-1"[^>]*>(?:<[^>]+>)*1</);
  // a label inside the discarded note is gone too
  const { html: ref } = realMath(String.raw`\usepackage{diagrams}\newarrow{Dotted}....>\begin{document}
\begin{diagram} A\footnote{Hidden note\label{fn:hidden}} & \rTo & B\rDotted^f \end{diagram}
See \ref{fn:hidden}.\end{document}`);
  assert.doesNotMatch(ref, /href="#label-/);
});

test('a diagrams.sty cell with an arrow that has no inline form keeps the diagram source', () => {
  for (const cell of [String.raw`\rDotted^f B`, String.raw`B \rDotted^f`, String.raw`B\dotmap{f}`, String.raw`B\optmap`]) {
    const { html } = realMath(String.raw`\usepackage{diagrams}\newarrow{Dotted}....>\newcommand{\dotmap}[1]{\rDotted^{#1}}
\newcommand{\optmap}[1][\rDotted^f]{#1}\begin{document}
\begin{diagram} A & ` + cell + String.raw` \end{diagram}\end{document}`);
    assert.match(html, /graphic-placeholder/, cell);
    assert.doesNotMatch(html, /math-error/, cell);
  }
});

test('package symbols KaTeX lacks render', () => {
  const { html } = realMath(String.raw`\begin{document}
$x \centernot\equiv y$, $\bigtimes_i X_i$, $\bigsqcap_a C$, $a\cdotp b$, $A \longhookrightarrow B$,
$f\arrowvert_U$, $a \varolessthan b$, $\checked \lightning \mathsection$, $T \agt 1$,
$\textnormal{\mathversion{bold}$x$}$, $\scalerel*{\Huge K}{\big(}$
\end{document}`);
  assert.doesNotMatch(html, /math-error/);
  assert.ok(html.includes(handMath(String.raw`x \not\equiv y`)));
  assert.ok(html.includes(handMath(String.raw`T \gtrsim 1`)));
});

const MACRO_PREAMBLE = String.raw`
\newcommand{\R}{\mathbb{R}}
\newcommand{\pair}[2][x]{\langle #1, #2\rangle}
\newcommand\abs[1]{\lvert #1\rvert}
\newcommand{\second}[2]{#2}
\renewcommand{\phi}{\varphi}
\def\eps{\varepsilon}
\def\inner#1#2{(#1|#2)}
\def\pr(#1,#2){P(#1\mid #2)}
\DeclareMathOperator{\Hom}{Hom}
\DeclareMathOperator*{\argmax}{arg\,max}
\newcommand{\RR}{\R}
\newcommand{\name}[1][World]{Hello #1}
`;

test('\\ensuremath in user macros works inside math, and graphicx boxes and @{} columns reach KaTeX cleanly', () => {
  const pre = String.raw`\newcommand{\X}{\ensuremath{\mathbb{X}}\xspace}\def\Y{\ensuremath\alpha}`;
  const cases = [
    [String.raw`\X^2`, String.raw`\mathbb{X}^2`],
    [String.raw`\Y_1`, String.raw`\alpha_1`],
    [String.raw`\resizebox{\linewidth}{!}{$\displaystyle \frac{a}{b}=1$}`, String.raw`\displaystyle \frac{a}{b}=1`],
    [String.raw`\scalebox{0.5}{$x$}`, 'x'],
    [String.raw`\begin{array}{l@{}l} a & b\end{array}`, String.raw`\begin{array}{ll} a & b\end{array}`],
    [String.raw`\begin{array}{>{\displaystyle}c|p{2cm}} a & b\end{array}`, String.raw`\begin{array}{c|l} a & b\end{array}`],
  ];
  for (const [use, hand] of cases) {
    const { html } = realMath(pre + `\\begin{document}$${use}$\\end{document}`);
    assert.ok(html.includes(handMath(hand)), `${use} should render as ${hand}`);
  }
  // in text, \ensuremath still makes math
  assert.match(plain(pre + String.raw`\begin{document}a \X b\end{document}`).html, /\[I:\\mathbb\{X\}\]/);
});

test('\\includegraphics with an absolute width, and \\resizebox around a picture', () => {
  const r = TeXglass.render(String.raw`\begin{document}\includegraphics[width=4.85cm]{a.png} \includegraphics[height=2in]{b.png}
\resizebox{0.96\linewidth}{!}{\begin{tikzpicture}\draw (0,0) -- (1,1);\end{tikzpicture}}
\resizebox{3cm}{!}{text}\end{document}`, { renderMath: (t) => t, resolveImage: (p) => p });
  assert.ok(r.html.includes('style="width:13.8em"'), 'width=4.85cm is 13.8em at 10pt');
  assert.ok(r.html.includes('style="height:14.454em"'));
  assert.match(r.html, /<span class="tg-resize" data-fit="0\.96"><span class="tg-diagram tg-tikz">/);
  assert.doesNotMatch(text(r.html), /!|linewidth|3cm/);
});

test('user macros in math: arguments, defaults, \\def and operators', () => {
  const cases = [
    [String.raw`\pair{y}`, String.raw`\langle x, y\rangle`],
    [String.raw`\pair[z]{w}+1`, String.raw`\langle z, w\rangle+1`],
    [String.raw`\pair {y}`, String.raw`\langle x, y\rangle`],
    [String.raw`\abs{\pair{y}}`, String.raw`\lvert \langle x, y\rangle\rvert`],
    [String.raw`\second{A}{B}C`, 'BC'],
    [String.raw`\phi\eps`, String.raw`\varphi\varepsilon`],
    [String.raw`\inner{a}{b}`, '(a|b)'],
    [String.raw`\pr(a,b)`, String.raw`P(a\mid b)`],
    [String.raw`\Hom(A,B)`, String.raw`\operatorname{Hom}(A,B)`],
    [String.raw`\argmax_x f`, String.raw`\operatorname*{arg\,max}_x f`],
    [String.raw`\RR^n`, String.raw`\mathbb{R}^n`],
  ];
  for (const [use, hand] of cases) {
    const { html } = realMath(MACRO_PREAMBLE + `\\begin{document}$${use}$\\end{document}`);
    assert.ok(html.includes(handMath(hand)), `${use} should render as ${hand}`);
  }
});

test('user macros in text: defaults, math bodies and delimited \\def', () => {
  const { html, warnings } = realMath(MACRO_PREAMBLE + String.raw`\begin{document}
\name, \name[You]; \R, \RR, \eps, \abs{t}, \pair{y}, \Hom; \pr(a,b); file\_name.
\end{document}`);
  const t = text(html.replace(/<span class="katex">[^]*?<\/math>/g, ''));
  assert.match(t, /Hello World, Hello You;/);
  assert.match(t, /file_name\./);
  const hands = [String.raw`\mathbb{R}`, String.raw`\varepsilon`, String.raw`\lvert t\rvert`, String.raw`\langle x, y\rangle`, String.raw`\operatorname{Hom}`, String.raw`P(a\mid b)`];
  for (const hand of hands) assert.ok(html.includes(handMath(hand)), `text should contain ${hand}`);
  assert.deepEqual(warnings, []);
});

test('\\renewcommand of \\thesection changes numbers and references', () => {
  const t = text(plain(String.raw`\renewcommand{\thesection}{\Roman{section}}
\newtheorem{thm}{Theorem}[section]
\begin{document}
\section{A}\label{s}
\section{B}
\begin{thm}\label{t} x \end{thm}
See \ref{s} and \ref{t}.
\end{document}`).html);
  assert.match(t, /Theorem II\.1\. x/);
  assert.match(t, /See I and II\.1\./);
});

test('text formatting, footnotes, quotes and dashes', () => {
  const { html } = plain("\\textbf{b} \\emph{e} ``q'' a--b a---b x\\footnote{note} 50\\% \\'e");
  assert.ok(html.includes('<strong>b</strong>'));
  assert.ok(html.includes('<em>e</em>'));
  assert.ok(html.includes('“q”'));
  assert.ok(html.includes('a–b') && html.includes('a—b'));
  assert.ok(html.includes('id="fn-1">note'));
  assert.ok(html.includes('50%'));
  assert.ok(html.includes('é'));
});

test('comments are stripped but \\% is kept', () => {
  const t = text(plain('a % hidden\nb 5\\% c').html);
  assert.ok(!t.includes('hidden'));
  assert.ok(t.includes('5% c'));
});

test('HTML in the source is escaped', () => {
  const { html } = plain('<script>alert(1)</script> \\href{javascript:alert(1)}{x}');
  assert.ok(!html.includes('<script>'));
  assert.ok(!html.includes('javascript:'));
});

test('bibliography and citations', () => {
  const t = text(plain(String.raw`\cite{b,a} \cite[Thm.~2]{a}
\begin{thebibliography}{9}\bibitem{a} Alpha.\bibitem{b} Beta.\end{thebibliography}`).html);
  assert.match(t, /\[2, 1\] \[1, Thm\. 2\]/);
});

test('figures and tables get numbered captions', () => {
  const t = text(plain(String.raw`\begin{figure}\caption{F}\label{f}\end{figure}\begin{table}\caption{T}\label{t}\end{table}\ref{f}/\ref{t}`).html);
  assert.match(t, /Figure 1\. F/);
  assert.match(t, /Table 1\. T/);
  assert.match(t, /1\/1/);
});

test('the tour renders with KaTeX without warnings', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'examples', 'tour.tex'), 'utf8');
  const errors = [];
  const r = TeXglass.render(src, {
    renderMath: (tex, displayMode, macros) => {
      try {
        return katex.renderToString(tex, { displayMode, macros, throwOnError: true, strict: 'ignore' });
      } catch (e) {
        errors.push(`${e.message} in ${tex}`);
        return '';
      }
    },
  });
  assert.deepEqual(errors, []);
  assert.deepEqual(r.warnings, []);
  const t = text(r.html);
  assert.match(t, /Theorem 2\.3 \(Stability\)/);
  assert.match(t, /\(2\.1\)/);
  // cleveref's [capitalise]: \cref says "Lemma 2.2", as LaTeX does
  assert.match(t, /inequality \(Lemma 2\.2\)/);
  // the "Try it" notes (tgonly) show; the PDF-only pointer (tghide) does not
  assert.match(t, /Try it\./);
  assert.doesNotMatch(t, /to see notes on what to try/);
  // the texglass.sty hints the tour shows off
  assert.match(r.html, /tg-define/);
  assert.match(r.html, /tg-stepmark/);
  assert.match(r.html, /tg-uses/);
  assert.match(r.html, /tg-param/);
});

test('amsart: an abstract before \\maketitle goes under the title', () => {
  const doc = (cls) => text(plain(String.raw`\documentclass{${cls}}\title{The Title}
\begin{document}\begin{abstract}The abstract.\end{abstract}\maketitle\section{One}x\end{document}`).html);
  assert.match(doc('amsart'), /The Title[\s\S]*The abstract[\s\S]*One/);
  assert.match(doc('article'), /The abstract[\s\S]*The Title/);
});

test('cleveref with [capitalise] capitalises \\cref', () => {
  const doc = (opt) => text(plain(String.raw`\usepackage${opt}{cleveref}
\newtheorem{lemma}{Lemma}
\begin{document}\begin{lemma}\label{a}x\end{lemma}See \cref{a}.\end{document}`).html);
  assert.match(doc('[capitalise]'), /See Lemma 1\./);
  assert.match(doc('[nameinlink,capitalize]'), /See Lemma 1\./);
  assert.match(doc(''), /See lemma 1\./);
});

test('sourceMap marks each top-level block with its range in the original source', () => {
  const src = '\\begin{document}\n\\section{Intro}\nSome text % a comment\nmore text.\n\n\\begin{theorem}\\label{t}$x$\\end{theorem}\n\n$$y$$\n\\end{document}\n';
  const r = TeXglass.render(src, { sourceMap: true, renderMath: () => 'M' });
  const spans = Array.from(r.html.matchAll(/data-s="(\d+)" data-e="(\d+)"/g)).map((m) => src.slice(+m[1], +m[2]));
  assert.deepEqual(spans, [
    '\\section{Intro}',
    'Some text % a comment\nmore text.',
    '\\begin{theorem}\\label{t}$x$\\end{theorem}',
    '$$y$$',
  ]);
  assert.ok(!plain(src).html.includes('data-s'), 'off by default');
});

test('mathtools paired delimiters, \\mathbbm, \\hdots, \\intertext and \\tag macros', () => {
  const real = (src) =>
    TeXglass.render(src, {
      renderMath: (tex, displayMode, macros) => katex.renderToString(tex, { displayMode, macros, throwOnError: true, strict: 'ignore' }),
    });
  const warn = console.warn;
  console.warn = () => {}; // KaTeX has no metrics for the 𝟙 glyph
  let html;
  try {
    ({ html } = real(String.raw`
\DeclarePairedDelimiter{\norm}{\lVert}{\rVert}
\DeclarePairedDelimiter\abs\lvert\rvert
\DeclarePairedDelimiterX{\inp}[2]{\langle}{\rangle}{#1, #2}
\DeclarePairedDelimiterX\set[1]\lbrace\rbrace{\def\given{\;\delimsize\vert\;} #1}
\newcommand*{\Gtag}[1]{\tag{G$#1$}}
\begin{document}
$\norm{x}_p + \norm*{\frac ab} + \norm[\Big]{y} + \abs{z} + \inp{u}{v} + \set*{x \given x>0} + \mathbbm{1}_A + 1,\hdots,n$
\begin{align}
a &= b \label{e1}\\\shortintertext{and}
c &= d \label{e2}
\end{align}
\begin{equation}\Gtag{1} X = 1\end{equation}
\eqref{e1} \eqref{e2}
\end{document}`));
  } finally {
    console.warn = warn;
  }
  assert.doesNotMatch(html, /cc0000|katex-error/);
  assert.match(html, /𝟙/);
  assert.match(html, /<p class="intertext">and<\/p>/);
  const t = text(html);
  assert.match(t, /\(1\)\s*\(2\)/);
});

test('\\hyperref, \\hyperlink and \\hypertarget make links', () => {
  const { html, warnings } = plain(String.raw`\begin{enumerate}\item\label{ass.sewing.R} a\end{enumerate}
See \hyperref[ass.sewing.R]{(R)}, \hyperref[nope]{X}, \hyperlink{t}{go}, \hypertarget{t}{here} and \hyperref{http://a.b/c}{sec}{2}{ext}.`);
  assert.match(html, /<a class="ref" href="#item-1" data-label="ass.sewing.R">\(R\)<\/a>/);
  assert.match(html, /<span class="ref-missing" title="Undefined label: nope">X<\/span>/);
  assert.match(html, /<a class="ref" href="#ht-t">go<\/a>/);
  assert.match(html, /<span id="ht-t">here<\/span>/);
  assert.match(html, /<a class="href" href="http:\/\/a\.b\/c#sec\.2">ext<\/a>/);
  assert.deepEqual(warnings, ['Undefined reference "nope".']);
});

test('each formula carries its LaTeX as written, for click-to-copy', () => {
  const { html } = plain(String.raw`\newcommand{\R}{\mathbb{R}}
\begin{document}
Let $x \in \R$ and \(a<b\).
\begin{equation}\label{eq:one} e^{i\pi} + 1 = 0 \end{equation}
\begin{align}
  a &= b \label{eq:a} \\
  c &= d \nonumber
\end{align}
\[ f(x) = "q" \]
See \eqref{eq:one}.
\end{document}`);
  const tex = Array.from(html.matchAll(/class="math [^"]*"(?: id="[^"]*")? data-tex="([^"]*)"/g), (m) =>
    m[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
  assert.deepEqual(tex, [
    String.raw`x \in \R`,
    'a<b',
    String.raw`e^{i\pi} + 1 = 0`,
    String.raw`\begin{align}
  a &= b  \\
  c &= d
\end{align}`,
    'f(x) = "q"',
  ]);
});

test('mhequ: equ and equs are display math, numbered when labelled', () => {
  const { html } = plain(String.raw`\begin{document}
\begin{equ}[e:one]
a = b
\end{equ}
\begin{equ}
c = d
\end{equ}
\begin{equs}[e:block]
x &= y \\ \nonumber
z &= w
\end{equs}
\begin{equs}
p &= q \label{e:row}\\
r &= s
\end{equs}
See \eqref{e:one}, \eqref{e:block} and \eqref{e:row}.
\end{document}`);
  const t = text(html).replace(/\s+/g, ' ');
  assert.match(t, /\[D:a = b \\tag\{1\}\]/);
  assert.match(t, /\[D:c = d\]/);
  assert.match(t, /\[D:\\begin\{aligned\} x &= y \\\\ z &= w \\end\{aligned\}\\tag\{2\}\]/);
  assert.match(t, /\[D:\\begin\{align\*\} p &= q \\tag\{3\} \\\\ r &= s \\end\{align\*\}\]/);
  assert.match(t, /See \(1\), \(2\) and \(3\)\./);
  assert.doesNotMatch(t, /e:one|e:block/);
});

test('\\definealphabet defines one macro per letter', () => {
  const { html } = plain(String.raw`\definealphabet{mc}{\mathcal}{A}{C}
\begin{document}$\mcB + \mcC$\end{document}`);
  assert.equal(html.includes('[I:\\mcB + \\mcC]'), true);
  const r = TeXglass.render(String.raw`\definealphabet{mc}{\mathcal}{A}{C}
\begin{document}$\mcB$\end{document}`, { renderMath: (t, d, m) => katex.renderToString(t, { macros: m, throwOnError: true }) });
  assert.match(r.html, /mathcal/);
});

test('tree symbols \\<name> from \\DeclareSymbol are drawn inside the formula', () => {
  const r = TeXglass.render(String.raw`\tikzset{bxi/.style={circle,fill=Cyan,draw=symbols,inner sep=0pt,minimum size=1.1mm}}
\tikzset{txi/.style={regular polygon,regular polygon sides=3,draw=symbols,minimum size=1.3mm}}
\makeatletter
\def\DeclareSymbol#1#2#3{\expandafter\gdef\csname MH@symb@#1\endcsname{\tikz[baseline=#2,scale=0.15,draw=symbols]{#3}}}
\def\<#1>{\csname MH@symb@#1\endcsname}
\makeatother
\DeclareSymbol{b0}{-3}{\node[bxi]{};}
\DeclareSymbol{t1}{0}{\draw (0,0) -- (0,1.5) node[txi] {};}
\begin{document}$\mathcal{H}_{\<b0>} + \<t1> + \<b0s> + \<nope>$\end{document}`, { renderMath: (t, d, m) => katex.renderToString(t, { displayMode: d, macros: m, throwOnError: true }) });
  assert.doesNotMatch(r.html, /math-error|katex-error/);
  const pics = Array.from(r.html.matchAll(/class="tg-diagram tg-tikz tg-tree"><span class="tikz-wrap" data-tikz="([^"]*)"/g), (m) => JSON.parse(m[1].replace(/&quot;/g, '"')));
  assert.equal(pics.length, 3);
  assert.equal(pics[0].nodes[0].fill, '#00aeef');
  assert.ok(Math.abs(pics[0].baseline + 3 / 28.4527) < 1e-3);
  assert.equal(pics[1].nodes[0].shape, 'poly');
  assert.equal(pics[1].nodes[0].sides, 3);
  assert.doesNotMatch(r.html, /color:#a5/);
  assert.match(r.html, /mathtt[^>]*>nope/);
});

test('a $ inside \\text{…} does not end inline math', () => {
  const { html } = plain(String.raw`\begin{document}Norm $|x|_s^{\text{\tiny $\wedge$}}$ here.\end{document}`);
  assert.match(text(html), /\[I:\|x\|_s\^\{\\text\{\\tiny \$\\wedge\$\}\}\] here\./);
});

const realKatex = (src) => TeXglass.render(src, {
  renderMath: (t, d, m) => katex.renderToString(t, { displayMode: d, macros: m, throwOnError: true, strict: 'ignore' }),
});

test('nicefrac, slashed, \\adjustlimits and \\mathpalette macros render', () => {
  const r = realKatex(String.raw`
\makeatletter
\newcommand*\tinydot{{\mathpalette\tinydot@{.5}}}
\newcommand*\tinydot@[2]{\mathbin{\vcenter{\hbox{\scalebox{#2}{$\m@th#1\bullet$}}}}}
\makeatother
\begin{document}
$s\in(\nicefrac12,1]$, $\sfrac{3}{4}$, $\nicefrac[\mathrm]{a}{b}$, $\slashed{\partial}\phi=\slashed A$,
$x_\tinydot$ and $f\tinydot g$.
\[ \adjustlimits\lim_{n\to\infty}\sup_{m\ge n} c_{m} \]
\end{document}`);
  assert.doesNotMatch(r.html, /math-error|katex-error/);
  assert.match(r.html, /∙/);
});

test('plain text commands and nested math in raised boxes render in formulas', () => {
  const r = realKatex(String.raw`\usepackage{amsmidx}
\newcommand{\Idl}{\mathrm{Idl}}
\renewcommand{\\}{\@centercr}
\begin{document}
$G\slash H$ and $\null x\strut y\penalty-100 z$ and $\text{\normalfont normal}$.
$\index{symbols}{Idl(a)@$\Idl(a)$}\Idl(a)=x$.
$\xrightarrow{\raisebox{-.3ex}[0pt][0pt]{\scriptsize $a$}}$.
$\begin{aligned}a\@centercr b\end{aligned}$, $\textperthousand$ and $a\linebreak[2]b$.
\end{document}`);
  assert.doesNotMatch(r.html, /math-error|katex-error|cc0000/);
});

test('ifthen string comparisons choose a branch inside formula macros', () => {
  const r = realMath(String.raw`\newcommand{\dummy}{QWERTYU}
\newcommand{\vecopt}[3][\dummy]{\ifthenelse{\equal{#1}{\dummy}}{\boldsymbol{#2}_{#3}}{\boldsymbol{#2}_{#3}^{(#1)}}}
\newcommand{\set}[2][]{\left\{#2\ifthenelse{\equal{#1}{}}{}{, #1}\right\}}
\begin{document}$\vecopt{u}{i}+\vecopt[2]{u}{i}+\set{x}+\set[y]{x}$\end{document}`);
  assert.doesNotMatch(r.html, /math-error|katex-error|cc0000/);
  const expected = handMath(String.raw`\boldsymbol{u}_{i}+\boldsymbol{u}_{i}^{(2)}+\left\{ x \right\}+\left\{ x , y \right\}`);
  assert.ok(r.html.includes(expected));
});

test('ifthen \\not, \\isempty, \\AND and \\OR choose the right branch; other tests stay errors', () => {
  const r = realMath(String.raw`\newcommand{\up}[2][]{#2\ifthenelse{\not\equal{#1}{}}{^{(#1)}}{}}
\newcommand{\dn}[2][]{#2\ifthenelse{\isempty{#1}}{}{_{#1}}}
\newcommand{\both}[2]{\ifthenelse{\equal{#1}{a} \AND \(\equal{#2}{b} \OR \isempty{#2}\)}{p}{q}}
\begin{document}$\up[k]{x}+\up{y}+\dn[j]{z}+\dn{w}+\both{a}{}+\both{a}{c}$\end{document}`);
  assert.ok(r.html.includes(handMath(String.raw`x^{(k)}+y+z_{j}+w+p+q`)));
  const unknown = TeXglass.render(String.raw`\newcommand{\f}{\ifthenelse{\boolean{draft}}{a}{b}}
\begin{document}$\f$\end{document}`, { renderMath: (t, d, m) => {
    try { return katex.renderToString(t, { displayMode: d, macros: m, throwOnError: true, strict: 'ignore' }); } catch (e) { return `<span class="math-error">${e.message}</span>`; }
  } });
  assert.match(unknown.html, /math-error[^<]*\\ifthenelse/);
});

test('\\raisebox height and depth are not printed; zero ones smash the box', () => {
  const r = realMath(String.raw`\begin{document}$\xrightarrow{\raisebox{-.3ex}[0pt][0pt]{$a$}}$ $\raisebox{2pt}[3pt]{b}$ \raisebox{1pt}[0pt]{c}\textperthousand\end{document}`);
  assert.doesNotMatch(text(r.html), /pt\]/);
  assert.match(r.html, /‰/);
  assert.ok(r.html.includes(handMath(String.raw`\xrightarrow{\smash{\raisebox{-.3ex}{\text{$a$}}}}`)));
});

test('\\penalty takes a signed number or a constant like \\@M', () => {
  const r = realMath(String.raw`\begin{document}$a\penalty\@M b\penalty-\@m c\penalty- 100 d\penalty + 5e$\end{document}`);
  assert.ok(r.html.includes(handMath('abcde')));
});

test('\\index takes one argument, and two only with amsmidx', () => {
  const plain = realMath(String.raw`\begin{document}$\index{entry}{x+y}$ $\index[names]{Gauss}z$\end{document}`);
  assert.ok(plain.html.includes(handMath('{x+y}')));
  assert.ok(plain.html.includes(handMath('z')));
  const multi = realMath(String.raw`\usepackage{amsmidx}
\begin{document}$\index{symbols}{Idl@$Idl$}x+y$\end{document}`);
  assert.ok(multi.html.includes(handMath('x+y')));
});

test('AMS arrows, over-under scripts, cases* and composed hooked arrows render', () => {
  const r = realMath(String.raw`\newcommand{\appropto}{\mathrel{\vcenter{\offinterlineskip\halign{\hfil$##$\cr
  \propto\cr\noalign{\kern2pt}\sim\cr\noalign{\kern-2pt}}}}}
\begin{document}
$A\xlongrightarrow{f}B + A\xlongleftarrow{g}B + \overunderset{t}{b}{X}$.
$\lhook\joinrel\relbar\joinrel\rightarrow$ and $x\appropto\mskip -4,5mu y+\bi{r}+\rmi+\rmd+\hspace{0.3\unknownlength}z+\rule[\unknownheight]{0.95\unknownwidth}{0.1ex}+\rule[-1\gdrop]{0ex}{1\gvert}$ and $\varlim@{\displaystyle}{\rightarrowfill@}\nmlimits@_{n\to\infty}$.
$x\citep[see][p.~2]{key}$ and $x\citep[see][]{key}$.
$\mathbold{x} + \overrightharpoonup{v} + \overleftharpoonup{w} + 2\degr + 3\arcmin + 4\arcsec$.
\[\begin{cases*} 0 & if $j=0$ \\ \frac{x}{2} & otherwise, \end{cases*}\]
\end{document}`);
  assert.doesNotMatch(r.html, /math-error|katex-error|cc0000/);
  assert.match(r.html, /↪/);
  assert.match(text(r.html), /see/);
  assert.match(text(r.html), /key/);
  assert.match(text(r.html), /p.{0,2}2/);
  assert.doesNotMatch(r.html, /\[key, see\]/);
  assert.match(r.html, /\[see,\s*key\]/);
  assert.match(r.html, /otherwise,/);
  assert.match(r.html, /<mtext>/);
});

test('a diagram produced by a user macro is found before math rendering', () => {
  const r = realKatex(String.raw`\newcommand{\pic}[2][0]{\begin{tikzpicture}\draw (#1,0) -- (#1,#2);\end{tikzpicture}}
\newcommand{\seg[1]}{\begin{tikzpicture}\draw (0,0) -- (#1,1);\end{tikzpicture}}
\newcommand{\capseg}{{\,\seg{1}\,}}
\begin{document}
$x+\pic{1}$ and $\capseg$ and \[y+\pic[2]{1}\]
\end{document}`);
  assert.equal((r.html.match(/class="tg-diagram/g) || []).length, 3);
  assert.doesNotMatch(r.html, /math-error|katex-error|graphic-placeholder|tikz-note/);
});

test('a diagram in an aligned equation keeps its own row and equation number', () => {
  const r = realKatex(String.raw`\newcommand{\pic}{\begin{tikzpicture}\draw (0,0) -- (1,1);\end{tikzpicture}}
\begin{align}
x &= 1 \label{eq:x} \\
y &= \pic \label{eq:y}
\end{align}
See $\eqref{eq:x}$ and $\eqref{eq:y}$.
\end{document}`);
  assert.match(text(r.html), /\(1\)[\s\S]*\(2\)/);
  assert.equal((r.html.match(/class="tg-diagram/g) || []).length, 1);
});

test('a single diagram row in an align still reaches its diagram output', () => {
  const r = realKatex(String.raw`\newcommand{\pic}{\begin{tikzpicture}\draw (0,0) -- (1,1);\end{tikzpicture}}
\begin{align}y &= \pic \label{eq:y}\end{align}
See $\eqref{eq:y}$.
\end{document}`);
  assert.match(text(r.html), /\(1\)/);
  assert.equal((r.html.match(/class="tg-diagram/g) || []).length, 1);
});

test('resolved dimension macros are not replaced by a fallback rule width', () => {
  const r = realMath(String.raw`\newcommand{\mywidth}{0pt}
\begin{document}$\rule{\mywidth}{1ex} + \rule{\z@}{1ex}$\end{document}`);
  assert.doesNotMatch(r.html, /math-error|katex-error|cc0000/);
  assert.doesNotMatch(r.html, /border-right-width:1em/);
});

test('a user macro does not need $ shifts again inside math', () => {
  const r = realMath('\\newcommand{\\avi}{AV${}_\\infty$}\\begin{document}$\\avi$ and $\\mbox{$\\lambda$}$\\end{document}');
  assert.doesNotMatch(r.html, /math-error|katex-error|cc0000/);
  assert.match(r.html, /∞/);
  assert.match(r.html, /λ/);
});

test('NewCommandCopy and doubled braces around a macro name define usable commands', () => {
  const r = realMath(String.raw`\NewCommandCopy{\oldsetminus}{\setminus}
\newcommand{{\logbasic}}{{\sf ITL}^0_\diamond}
\mathchardef\mhyphen="2D
\begin{document}$A\oldsetminus B + {\logbasic} + A\mhyphen B$\end{document}`);
  assert.doesNotMatch(r.html, /math-error|katex-error|cc0000/);
});

test('dingbats, makecell and siunitx quantities render their symbols and units', () => {
  const r = realMath(String.raw`\begin{document}
$\text{\ding{51}}\text{\ding{55}}\text{\ding{182}}\text{\ding{192}}$.
$\makecell{h_1 \succ h_2 \\ h_2 \succ h_1}$ and $\o + \textomega$.
$\SI{500}{\nano\meter}$, $\SI{185}{\tera\hertz}$, $\SI{20}{\square\cm\per\volt\per\second}$,
$\SI{5.65}{\gram\per\cubic\cm}$, $\SI{0.75}{\eV}$ and $\SI{34}{\percent}$.
$\SI{2}{\square\kilo\meter}$.
\end{document}`);
  assert.doesNotMatch(r.html, /math-error|katex-error|cc0000/);
  assert.match(r.html, /✓✗❶➀/);
  assert.ok(r.html.includes(handMath(String.raw`500\,\mathrm{nm}`)));
  assert.ok(r.html.includes(handMath(String.raw`185\,\mathrm{THz}`)));
  assert.ok(r.html.includes(handMath(String.raw`20\,\mathrm{cm^{2}/V/s}`)));
  assert.ok(r.html.includes(handMath(String.raw`5.65\,\mathrm{g/cm^{3}}`)));
  assert.ok(r.html.includes(handMath(String.raw`0.75\,\mathrm{eV}`)));
  assert.ok(r.html.includes(handMath(String.raw`2\,\mathrm{km^{2}}`)));
});

test('a triple-bar delimiter from \\DeclareMathDelimiter works in paired delimiters and \\left', () => {
  const r = realKatex(String.raw`
\DeclareFontEncoding{FMS}{}{}
\DeclareSymbolFont{fouriersymbols}{FMS}{fxyz}{m}{n}
\DeclareMathDelimiter{\tribar}{\mathord}{fouriersymbols}{152}{fourierlargesymbols}{147}
\DeclarePairedDelimiter{\tn}{\tribar}{\tribar}
\begin{document}
$\tn{u} + \tn*{\frac ab} + \tn[\Big]{v} + \left\tribar w \right\tribar + \tribar z\tribar + \vvvert y \vvvert$
\end{document}`);
  assert.doesNotMatch(r.html, /math-error|katex-error/);
  assert.equal(r.unknownCommands.length, 0);
  // KaTeX's MathML for \mathopen{a\mkern…b} nests <mspace/> in <mo>, which
  // the HTML parser does not close: it would swallow the rest of the page.
  assert.doesNotMatch(r.html, /<mo[^>]*>(?:(?!<\/mo>).)*<mspace/);
  assert.equal(plain(String.raw`\DeclareMathDelimiter{\tribar}{\mathord}{fouriersymbols}{152}{fourierlargesymbols}{147}\begin{document}$\left\tribar x\right\tribar$\end{document}`).html.match(/\\left\\vert/g).length, 3);
});

test('\\long\\def, \\cites and \\todo', () => {
  const { html, unknownCommands } = plain(String.raw`
\long\def\remark#1{\textbf{#1}}
\begin{document}
\remark{Hi} as in \cites{alpha,beta}. \todo[color=red]{fix} Done.
\end{document}`);
  const t = text(html);
  assert.match(t, /Hi as in \[alpha, beta\]\. fix Done\./);
  assert.match(html, /class="mnote mnote-todo" style="--note-c:red"/);
  assert.equal(unknownCommands.length, 0);
});

test('\\marginpar, \\marginnote and \\todo go to the margin; \\todo[inline] stays in the line', () => {
  const { html, unknownCommands } = plain(String.raw`\begin{document}
Text.\marginpar[left]{A note with $x$.} More\marginnote{Side}[2cm] and \todo{Fix} \todo[inline, color=blue]{Here} \todo[disable]{Gone} \reversemarginpar end.
\end{document}`);
  assert.equal((html.match(/class="mnote mnote-par"/g) || []).length, 2);
  assert.match(html, /<span class="mnote mnote-par"><span class="mnote-body">A note with <span class="math/);
  assert.doesNotMatch(html, /left/);
  assert.doesNotMatch(html, /2cm/);
  assert.match(html, /<span class="mnote mnote-todo"><span class="mnote-body">Fix<\/span><\/span>/);
  assert.match(html, /<span class="todo" style="--note-c:blue">Here<\/span>/);
  assert.doesNotMatch(html, /Gone/);
  assert.equal(unknownCommands.length, 0);
});

test('physics-package commands render like their written-out forms', () => {
  const cases = [
    [String.raw`\abs{x}`, String.raw`\left\lvert x \right\rvert`],
    [String.raw`\abs*{x}`, String.raw`\mathopen{\lvert}x\mathclose{\rvert}`],
    [String.raw`\abs\big{x}`, String.raw`\mathopen{\bigl\lvert}x\mathclose{\bigr\rvert}`],
    [String.raw`\norm{\frac{u}{2}}`, String.raw`\left\lVert \frac{u}{2} \right\rVert`],
    [String.raw`\qty(\frac ab)`, String.raw`\left( \frac ab \right)`],
    [String.raw`\qty[x]+\qty|y|+\qty{z}`, String.raw`\left[ x \right]+\left\lvert y \right\rvert+\left\{ z \right\}`],
    [String.raw`\order{h^2}`, String.raw`\mathcal{O}\left\{ h^2 \right\}`],
    [String.raw`\dv{f}{x}+\dv[2]{f}{t}+\dv{s}`, String.raw`\frac{\mathrm{d}{f}}{\mathrm{d}{x}}+\frac{\mathrm{d}^{2}{f}}{\mathrm{d}{t}^{2}}+\frac{\mathrm{d}}{\mathrm{d}{s}}`],
    [String.raw`\pdv{f}{x}{y}`, String.raw`\frac{\partial^{2} {f}}{\partial{x}\,\partial{y}}`],
    [String.raw`\int g\dd{x}`, String.raw`\int g\mathop{}\!\mathrm{d}{x}`],
    [String.raw`\expval{A}{\psi}`, String.raw`\left\langle \psi \middle\vert A \middle\vert \psi \right\rangle`],
    [String.raw`\mel{m}{B}{n}+\comm{P}{Q}`, String.raw`\left\langle m \middle\vert B \middle\vert n \right\rangle+\left[ P , Q \right]`],
    [String.raw`\eval{x^2}_0^1`, String.raw`\left. x^2 \right\rvert_0^1`],
    [String.raw`\tr\rho+\vb{v}+\vu{e}`, String.raw`\operatorname{tr}\rho+\mathbf{v}+\hat{\mathbf{e}}`],
  ];
  for (const [src, hand] of cases) {
    const r = realMath(String.raw`\begin{document}$` + src + String.raw`$\end{document}`);
    assert.doesNotMatch(r.html, /math-error|katex-error/, src);
    assert.ok(r.html.includes(handMath(hand)), src);
  }
});

test("a document's own \\abs and \\norm win over the physics-package ones", () => {
  const r = realMath(String.raw`\usepackage{mathtools}
\DeclarePairedDelimiter\norm{\lVert}{\rVert}
\newcommand{\abs}[1]{|#1|}
\begin{document}$\abs{x}+\norm{y}$\end{document}`);
  assert.ok(r.html.includes(handMath(String.raw`|x|+\mathopen{\lVert} y \mathclose{\rVert}`)));
});

test('ulem underlines, strike-outs and underlined \\emph', () => {
  const r = TeXglass.render(String.raw`\usepackage{ulem}
\begin{document}\uline{a} \uuline{b} \uwave{c} \sout{d} \xout{e} \dashuline{f} \dotuline{g} \emph{h} {\em i}\end{document}`);
  assert.match(r.html, /<u>a<\/u> <u class="uuline">b<\/u> <u class="uwave">c<\/u> <s>d<\/s> <s class="xout">e<\/s>/);
  assert.match(r.html, /<u class="dashuline">f<\/u> <u class="dotuline">g<\/u> <u>h<\/u> <u>i<\/u>/);
  const n = TeXglass.render(String.raw`\usepackage[normalem]{ulem}
\begin{document}\emph{h}\end{document}`);
  assert.match(n.html, /<em>h<\/em>/);
  const m = realMath(String.raw`\begin{document}$\text{\uline{a} and \uwave{b}}$\end{document}`);
  assert.doesNotMatch(m.html, /math-error|katex-error/);
});

test('amsart: each \\author adds an author to the title block', () => {
  const src = '\\documentclass{amsart}\n\\title{T}\n\\author{Ada Writer}\n\\address{Somewhere}\n\\author{Bo Reader}\n\\email{b@example.org}\n\\begin{document}\n\\maketitle\nText.\n\\end{document}';
  const html = TeXglass.render(src, { renderMath: (t) => t }).html;
  assert.match(html, /<span class="author">Ada Writer<\/span><span class="author">Bo Reader<\/span>/);
});

test('a macro that calls itself does not hang the renderer', () => {
  // \\let then \\def wrapping the old meaning, as package code does; calling
  // itself twice made the old renderer expand it 2^200 times.
  const src = '\\documentclass{article}\n\\def\\twice{a\\twice b\\twice c}\n\\def\\loop{\\loop}' +
    '\n\\begin{document}\nStart \\twice{} \\loop{} end.\n\\end{document}';
  const t = Date.now();
  const out = plain(src);
  assert.ok(Date.now() - t < 2000, 'renders quickly');
  assert.match(text(out.html), /Start a+/);
  assert.match(text(out.html), /end\./);
  assert.ok(out.warnings.some((w) => /expands without end/.test(w)));
});

test('a long chain of macros, each calling the next, stops before the stack runs out', () => {
  // Package code (an author's copy of biblatex) nests hundreds of different
  // macros; a worker's stack ran out ("Maximum call stack size exceeded").
  let defs = '';
  for (let k = 0; k < 3000; k++) defs += `\\def\\c${k.toString(26).replace(/\d/g, (d) => 'qrstuvwxyz'[d])}{${k + 1 < 3000 ? `\\c${(k + 1).toString(26).replace(/\d/g, (d) => 'qrstuvwxyz'[d])}` : 'end'}}\n`;
  const out = plain(`\\documentclass{article}\n${defs}\\begin{document}\nStart \\cq{} done.\n\\end{document}`);
  assert.match(text(out.html), /Start\s+done\./);
  assert.ok(out.warnings.some((w) => /expands without end/.test(w)));
});

test('a macro that makes a fresh copy of itself each time it runs is still stopped', () => {
  // \\let\\again\\tmp inside \\tmp makes a new definition of \\again on every
  // run, so counting nested runs per definition let it go hundreds deep.
  const src = '\\documentclass{article}\n\\def\\tmp{x\\let\\again\\tmp\\again}\\let\\again\\tmp' +
    '\n\\begin{document}\nStart \\again{} end.\n\\end{document}';
  const out = plain(src);
  assert.match(text(out.html), /Start x{1,8}\s*end\./);
});

test('a math-only check over many macros that use each other stays fast', () => {
  // Each \\mK uses the previous one twice: the math-only check used to walk every path.
  let defs = '\\def\\mA{x}\n';
  const names = 'ABCDEFGHIJKLMNOP';
  for (let k = 1; k < names.length; k++) defs += `\\def\\m${names[k]}{\\m${names[k - 1]}\\relax\\m${names[k - 1]}}\n`;
  const t = Date.now();
  plain(`\\documentclass{article}\n${defs}\\begin{document}\nHi \\mB.\n\\end{document}`);
  assert.ok(Date.now() - t < 2000, 'renders quickly');
});

test('KaTeX MathML with an empty element inside <mo> still closes it, so it cannot swallow the page', () => {
  // \mathrel{\rlap{…}\mkern2mu…} (a common "independent" symbol): KaTeX puts
  // <mspace/> inside <mo>, where the HTML parser reads it as an open element.
  const r = realKatex(String.raw`
\newcommand\indep{\protect\mathpalette{\protect\independenT}{\perp}}
\def\independenT#1#2{\mathrel{\rlap{$#1#2$}\mkern2mu{#1#2}}}
\begin{document}
$X \indep Y$ and $\mathrel{a\mkern2mu b}$.
\end{document}`);
  assert.doesNotMatch(r.html, /katex-error|math-error/);
  assert.doesNotMatch(r.html, /<mspace[^>]*\/>/);
  assert.match(r.html, /<mspace[^>]*><\/mspace>/);
});

test('\\let\\cmd\\@undefined forgets a command, and double angle brackets render', () => {
  const r = realKatex(String.raw`
\makeatletter
\let\llangle\@undefined
\let\rrangle\@undefined
\DeclareMathDelimiter{\llangle}{\mathopen}{MnLargeSymbols}{'164}{MnLargeSymbols}{'164}
\DeclareMathDelimiter{\rrangle}{\mathclose}{MnLargeSymbols}{'171}{MnLargeSymbols}{'171}
\makeatother
\begin{document}
$\llangle x \rrangle + \big\llangle y \bigr\rrangle_q + \left\llangle \frac ab \right\rrangle$
\end{document}`);
  assert.doesNotMatch(r.html, /katex-error|math-error/);
  const tex = plain(String.raw`\let\foo\undefined\begin{document}$\left\llangle a \right\rrangle$\end{document}`).html;
  assert.match(tex, /\\left\\langle\\mkern-4mu\\left\\langle a \\right\\rangle\\mkern-4mu\\right\\rangle/);
});

test('stmaryrd double brackets render after \\left and \\big, also inside macros', () => {
  const r = realKatex(String.raw`
\newcommand{\bk}[1]{\left\llbracket#1\right\rrbracket}
\DeclarePairedDelimiter{\sem}{\llbracket}{\rrbracket}
\begin{document}
$\left\llbracket \frac ab \right\rrbracket + \bigl\llbracket x \bigr\rrbracket + \bk{\frac ab}_{m}
+ \sem*{\frac ab} + \sem[\Big]{y} + \sem{z} + \Bigl\lBrace w \Bigr\rBrace + \llbracket v \rrbracket$
\end{document}`);
  assert.doesNotMatch(r.html, /katex-error|math-error/);
  const tex = plain(String.raw`\begin{document}$\left\llbracket a \right\rrbracket$\end{document}`).html;
  assert.match(tex, /\\left\[\\mkern-3\.2mu\\left\[ a \\right\]\\mkern-3\.2mu\\right\]/);
});

test('cleveref \\label[type]{key} labels the key', () => {
  const { html, warnings, labels } = plain(String.raw`\newtheorem{lemma}{Lemma}
\begin{document}
\begin{lemma}\label[lemma]{lem:a} x \end{lemma}
\begin{equation}\label[equation]{eq:b} y \end{equation}
See \cref{lem:a} and \eqref{eq:b}.
\end{document}`);
  assert.deepEqual(warnings, []);
  assert.deepEqual(Object.keys(labels).sort(), ['eq:b', 'lem:a']);
  assert.match(text(html), /See lemma 1 and \(1\)\./i);
  assert.doesNotMatch(html, /\[lemma\]|\[equation\]/);
});

test('upgreek letters and \\talloblong render', () => {
  const r = realKatex(String.raw`\begin{document}$\uptau + \upalpha_{\Upgamma} + \talloblong x \talloblong_p$\end{document}`);
  assert.doesNotMatch(r.html, /katex-error|math-error/);
});

test('a label with commas in it is one label, while \\cref{a,b} still lists two', () => {
  const { html, warnings } = plain(String.raw`\begin{document}
\section{A}\label{sec:a}
\begin{equation}x\label{eq:x,y,z}\end{equation}
See \eqref{eq:x,y,z} and \cref{sec:a,eq:x,y,z}.
\end{document}`);
  assert.deepEqual(warnings.filter((w) => /Undefined reference/.test(w)), ['Undefined reference "eq:x".', 'Undefined reference "y".', 'Undefined reference "z".']);
  assert.match(text(html), /See \(1\) and/);
});

test('imsart / elsarticle front matter: title block, thanks notes, keywords; running heads dropped', () => {
  const { html, title } = plain(String.raw`\documentclass{imsart}
\startlocaldefs
\newcommand\R{\mathbb R}
\endlocaldefs
\begin{document}
\begin{frontmatter}
\title{A Study of Things}
\runtitle{Short Things}
\author{\fnms{Ada} \snm{Lovelace}\ead[label=e1]{ada@example.org}\thanksref{t1}}
\thankstext{t1}{Supported by a grant.}
\address{Somewhere \\ \printead{e1}}
\affiliation{Some University}
\author{\fnms{Alan} \snm{Turing}\corref{}}
\runauthor{A. Lovelace and A. Turing}
\begin{abstract}We study $\R$.\end{abstract}
\begin{keyword}[class=MSC]
\kwd[Primary ]{60H10}
\kwd{60G99}
\end{keyword}
\begin{keyword}
\kwd{first word}
\kwd{second}
\end{keyword}
\end{frontmatter}
\section{Intro}
Text.
\end{document}`);
  const t = text(html);
  assert.equal(title, 'A Study of Things');
  assert.match(html, /<h1 class="doc-title">A Study of Things<\/h1>/);
  assert.match(t, /Ada Lovelace1/);
  assert.match(t, /Alan Turing/);
  assert.match(t, /Supported by a grant\./);
  assert.match(t, /MSC subject classifications: Primary 60H10, 60G99/);
  assert.match(t, /Keywords: first word, second/);
  assert.doesNotMatch(t, /Short Things|A\. Lovelace and|Some University|ada@example|t1|TODAY/);
  assert.ok(html.indexOf('doc-title') < html.indexOf('abstract'), 'title before the abstract');

  // elsarticle: \fntext[key]{…} with \fnref, keywords split by \sep
  const els = text(plain(String.raw`\begin{document}\begin{frontmatter}
\title{T}\author{B. Name\fnref{f1}}\fntext[f1]{Note one.}
\begin{keyword} alpha \sep beta \end{keyword}
\end{frontmatter}\end{document}`).html);
  assert.match(els, /B\. Name1/);
  assert.match(els, /Note one\./);
  assert.match(els, /Keywords: alpha, beta/);
});

test('\\mbox in maths is a text box that may hold maths of its own; \\boldmath, \\mathds and \\lefteqn render', () => {
  const cases = [
    [String.raw`f(x)=1 \mbox{ if $x>0$, and } \mbox{0 otherwise}`, String.raw`f(x)=1 \text{ if $x>0$, and } \text{0 otherwise}`],
    [String.raw`x_{\mbox{\scriptsize max}}`, String.raw`x_{\text{\scriptsize max}}`],
    [String.raw`\mbox{\boldmath $v$}\cdot w`, String.raw`\text{$v$}\cdot w`],
    [String.raw`\mathds{1}_A`, String.raw`\mathbb{1}_A`],
    [String.raw`\lefteqn{a+b}`, String.raw`\mathrlap{\displaystyle a+b}`],
  ];
  for (const [src, hand] of cases) {
    const r = realMath(String.raw`\begin{document}$` + src + String.raw`$\end{document}`);
    assert.doesNotMatch(r.html, /math-error|katex-error/, src);
    assert.ok(r.html.includes(handMath(hand)), src);
  }
  // the $ inside the box does not end the formula around it
  const d = realMath(String.raw`\begin{document}\[ |x| = \mbox{$x$ for $x\ge 0$} \]\end{document}`);
  assert.doesNotMatch(d.html, /math-error|katex-error/);
  assert.equal((d.html.match(/class="katex-display"/g) || []).length, 1);
});

test('\\begin{document} inside a macro definition is not where the document starts; the macro is', () => {
  const r = plain(String.raw`\documentclass{article}
\newcommand{\bd}{\begin{document}}
\newcommand{\ed}{\end{document}}
\newcommand{\R}{\mathbb{R}}
\begin{document}
Hello $\R$.
\end{document}`);
  assert.match(text(r.html), /Hello \[I:\\R\]\./);
  // and a paper that only ever starts it through the macro
  const s = plain(String.raw`\def\bd{\begin{document}}
\title{T}
\bd
Body text.
\end{document}`);
  assert.match(text(s.html), /Body text\./);
  assert.doesNotMatch(text(s.html), /\\bd/);
});

test('a paper\'s own \\text made of \\mbox, and its own \\char, do not send KaTeX round in circles', () => {
  const r = realMath(String.raw`\newcommand{\text}[1]{\mbox{#1}}\def\char{{\rm char}}
\newcommand{\top}{\mbox{\footnotesize$\Lambda$}}\begin{document}$\top + \text{a} \neq b$\end{document}`);
  assert.doesNotMatch(r.html, /math-error|katex-error/);
});

test('enumitem labels with commands, nested braces, \\ref, ref=, start= and resume render cleanly', () => {
  const { html, warnings } = plain(String.raw`
\begin{theorem}\label{thm:x} Claim.\end{theorem}
\begin{enumerate}[wide,itemsep=2pt,label={\upshape(\ref{thm:x}\alph*)}]
\item\label{p1} first
\item second
\end{enumerate}
\begin{enumerate}[resume*]
\item\label{p3} third
\end{enumerate}
\begin{enumerate}[label=\textbf{Step \arabic*.}, ref=S\arabic*, start=4]
\item\label{s4} go
\end{enumerate}
\begin{enumerate}[label={\upshape(\roman*)}]
\item\label{r1} one
\item two
\end{enumerate}
\begin{enumerate}[resume]
\item\label{r3} three
\end{enumerate}
See \ref{p1}, \ref{p3}, \ref{s4}, \ref{r1}, \ref{r3}.`);
  const t = text(html);
  assert.doesNotMatch(t, /upshape|textbf|alph|roman/);
  assert.match(t, /\(1a\)\s*first/);
  assert.match(t, /\(1b\)\s*second/);
  assert.match(t, /\(1c\)\s*third/);
  assert.match(html, /<strong>Step 4\.<\/strong>/);
  assert.match(t, /\(i\)\s*one/);
  assert.match(t, /\(ii\)\s*two/);
  assert.match(t, /3\.\s*three/); // plain resume keeps the count, not the label
  assert.match(t, /See \(1a\), \(1c\), S4, \(i\), 3\./);
  assert.deepEqual(warnings, []);
});

// Render with real KaTeX and fail on any formula it cannot draw.
const strictKatex = (src) => TeXglass.render(src, {
  renderMath: (t, d, m) => katex.renderToString(t, { displayMode: d, macros: m, throwOnError: true, strict: 'ignore' }),
});
const noMathErrors = (html) => assert.doesNotMatch(html, /math-error/);

test('TeX conditionals in text run one branch', () => {
  const { html } = plain(String.raw`
\newif\ifdraft
\newif\iflong \longtrue
\makeatletter
\def\pick{\ifx\opt\undefined NONE\else SOME\fi}
\makeatother
\begin{document}
\iffalse hidden \else shown \fi
\ifdraft DRAFT\else FINAL\fi, \iflong LONG\fi{} \pick; \def\opt{x}\pick{}
\ifnum 3>2 big\else small\fi, \ifcase 2 zero\or one\or two\else many\fi
\ifmmode MATH\else TEXT\fi \if@twocolumn TWO\fi \ifpdf PDF\fi
\end{document}`);
  const t = text(html);
  assert.match(t, /shown FINAL, LONG NONE; SOME big, two TEXT PDF/);
  assert.doesNotMatch(t, /hidden|DRAFT|small|zero|one|many|MATH|TWO/);
});

test('TeX conditionals in macros run one branch inside formulas', () => {
  const { html } = strictKatex(String.raw`
\newif\ifbold
\def\vect#1{\ifbold\mathbf{#1}\else\vec{#1}\fi}
\def\sym{\relax\ifmmode\alpha\else$\alpha$\fi}
\def\opt#1{\ifx\relax#1\relax\emptyset\else#1\fi}
\makeatletter
\def\old{\if@compatibility X\else\beta\fi}
\def\boxsize{\ifdim\wd0>1pt\mathrm{wide}\else\mathrm{narrow}\fi}
\makeatother
\begin{document}
$\vect{v} + \sym + \opt{} + \opt{y} + \old + \boxsize$
\end{document}`);
  noMathErrors(html);
  assert.match(text(html), /narrow/);
  assert.doesNotMatch(text(html), /wide/);
});

test('a command KaTeX knows, redefined with TeX internals, keeps its KaTeX meaning', () => {
  // Scientific WorkPlace's tcilatex: \def\delta{{\Greekmath 010E}}, \Greekmath built from \mathchar
  const { html } = strictKatex(String.raw`
\makeatletter
\def\Greekmath#1#2#3#4{\if@compatibility\mathchar"#1#2#3#4\else\mathchar"#1#2#3#4\fi}
\def\delta{{\Greekmath 010E}}
\def\dint{\msi@int\displaystyle\int}
\def\msi@int#1#2{\futurelet\@nextcs\@int}
\let\oldcirc=\circ
\renewcommand{\circ}{\mathchoice
    {\mathbin{\scriptstyle\oldcirc}}{\mathbin{\scriptstyle\oldcirc}}
    {\mathbin{\scriptscriptstyle\oldcirc}}{\mathbin{\scriptscriptstyle\oldcirc}}}
\makeatother
\begin{document}
$\delta^{2} + \dint_0^1 f\circ g$
\end{document}`);
  noMathErrors(html);
  assert.match(html, /δ/);
  assert.match(html, /∘/);
});

test('macros for half an environment (\\be … \\ee) make the whole environment', () => {
  const { html } = plain(String.raw`
\def\beqa{\begin{eqnarray}}
\def\eeqa{\end{eqnarray}}
\newcommand{\newcom}{\newcommand}
\newcom{\be}{\begin{equation}}
\newcom{\ee}{\end{equation}}
\def\f{\frac}
\begin{document}
p \beqa V=\f{1}{2} \eeqa q
\be\label{e} x=1 \ee
See (\ref{e}).
\end{document}`);
  const t = text(html);
  assert.match(t, /\[D:\\begin\{align\*\} V=\\f\{1\}\{2\} \\tag\{1\}\\end\{align\*\}\]\s*q/);
  assert.match(t, /\[D:x=1\s*\\tag\{2\}\]/);
  assert.match(t, /See \(2\)\./);
});

test('text with $…$ in a formula: \\footnote, \\parbox, \\textsc, \\ooalign, \\tag*', () => {
  const { html } = strictKatex(String.raw`
\newcommand\preceqdot{\mathrel{\ooalign{$\preceq$\cr\hidewidth\raise0.225ex\hbox{$\cdot\mkern0.5mu$}\cr}}}
\begin{document}
\begin{equation} a = b,\footnote{Here $b$ is fixed.} \end{equation}
$x\preceqdot y$, $\textsc{$\lambda$-terms}$, $\inf\{t;\ \parbox[t]{8em}{done in $t$ steps}\}$
\[ z \tag*{$\mathsf{R_{ab}}(A)$} \]
\end{document}`);
  noMathErrors(html);
  assert.match(text(html), /Here .* is fixed/);
});

test('plain TeX in formulas: \\eqno, \\buildrel, \\eqalign, corners after \\left, a space before ^', () => {
  const { html } = strictKatex(String.raw`
\newcommand{\fix}{\theta\,}
\newcommand{\norm}[1]{\left\ulcorner #1\right\urcorner}
\def\defemb#1#2{\expandafter\def\csname #1\endcsname{\relax\ifmmode #2\else\hbox{$#2$}\fi}}
\defemb{cP}{{\cal P}}
\begin{document}
$\fix^{k}$, $x\,_{n}$, $\norm{t}$, $\cP$, $a \buildrel \rm def \over = b$, $\mspace{3mu} a \shortleftarrow b$
\[ x = y \eqno(3.1) \]
$$\eqalign{a&=b\cr c&=d\cr}$$
$$\displaylines{a\cr b}$$
regions $\uppercase\expandafter{\romannumeral4}$ and \uppercase\expandafter{\romannumeral2}
\end{document}`);
  noMathErrors(html);
  assert.match(html, /mathrm[^]*IV|>IV</);
  assert.match(html, /and II/);
  assert.match(html, /\(3\.1\)/, 'the \\eqno number becomes the equation tag');
});

test('page sizes and plain TeX spacing leave no sizes in the text; \\centerline and \\newblock', () => {
  const { html, unknownCommands } = plain(String.raw`
\textwidth 16cm \oddsidemargin=-0.5in \topmargin -1in
\begin{document}
A \vskip 2pt plus 1pt minus 1pt B \hskip-.5\parindent C \kern 3pt D \textheight 20cm E.
\centerline{Centred line}
\begin{thebibliography}{9}\bibitem{a} X. \newblock Title.\end{thebibliography}
\end{document}`);
  assert.doesNotMatch(text(html), /\d(cm|pt|in)|plus|minus/);
  assert.match(html, /class="center"[^>]*>Centred line/);
  assert.deepEqual(unknownCommands, []);
});

test('listings leave percent signs, dollar signs and braces in code', () => {
  const source = String.raw`\newtcblisting{example}{listing only}
\begin{document}
\lstinline[language=sh]|echo "$item" 100%| and \verb|a%b| and \lstinline{x%y}.
\begin{example}
  echo "$value" 42% {unmatched
  \alpha
\end{example}
After the listing, $x+1$.
\end{document}`;
  const { html, blocks } = TeXglass.render(source, {
    sourceMap: true,
    renderMath: (tex) => katex.renderToString(tex),
  });
  assert.match(html, /<code>echo &quot;\$item&quot; 100%<\/code> and <code>a%b<\/code> and <code>x%y<\/code>\./);
  assert.match(html, /<pre class="verbatim"><code>  echo &quot;\$value&quot; 42% \{unmatched\n  \\alpha<\/code>/);
  assert.match(html, /After the listing/);
  assert.equal((html.match(/class="katex"/g) || []).length, 1);
  const listing = blocks.find((block) => block.includes('<pre'));
  const [, start] = /data-s="(\d+)"/.exec(listing);
  assert.equal(Number(start), source.indexOf('\\begin{example}'));
});

test('dashboard math renders braced delimiters, physics matrices and shifted TeX boxes', () => {
  const { html } = strictKatex(String.raw`
\def\shift{\lower\boxheight\hbox{$+$}}
\font\smallSans=cmss8 scaled\magstep1
\begin{document}
\begin{equation}\label{display}
\pmqty{a & b \\ c & d} \Bigg{|} f(x)$$
$$\EuScript{F}\sp 2 \shift \mbox{\smallSans text}
\end{equation}
See \eqref{display}.
\end{document}`);
  noMathErrors(html);
  assert.match(html, /class="ref"[^>]*>\(1\)<\/a>/);
  assert.match(html, /text/);
  assert.match(html, /<mtable/);
});

test('dashboard formulas preserve scripts, delimiters and citations inside math', () => {
  const { html } = strictKatex(String.raw`
\DeclareMathOperator{\op}{\hspace{-0.2em}^{\mathsf{op}}}
\newcommand{\restr}[1]{\left.\kern-\nulldelimiterspace #1\right|}
\begin{document}
$x\, '$, $X\op$, $\restr{f}$ and $\text{see \cite[Ch.~2]{ref}}$.
$\arraycolsep=1.5pt\begin{array}{c}a\\
% blank lines before an inner math shift

\text{for $b$}\end{array}$.
\begin{thebibliography}{9}\bibitem{ref} A reference.\end{thebibliography}
\end{document}`);
  noMathErrors(html);
  assert.match(text(html), /see\s*\[1,\s*Ch/);
  assert.match(html, /<mtable/);
});

test('proof.sty and mathpartir rules render their premises and conclusions', () => {
  const { html } = strictKatex(String.raw`
\def\infer{\@infer}
\def\@infer#1#2{\global\setbox0=\hbox{#2}}
\def\mpr@inferrule#1#2{\setbox0=\hbox{#1}}
\let\inferrule\mpr@inferrule
\begin{document}
$\infer[\text{rule}]{C}{A & B}$
\begin{mathpar}
\inferrule{P \\ Q}{R} \and \inferrule{H}{I}
\end{mathpar}
\end{document}`);
  noMathErrors(html);
  assert.equal((html.match(/<mfrac>/g) || []).length, 3);
});

test('plain TeX Cyrillic fonts (\\font\\cs=wncyr10) and amsmath \\sideset render', () => {
  const { html } = strictKatex(String.raw`
\font\cyr=wncyr10
\newcommand{\Sha}{\text{\cyr SH}}
\begin{document}
The group $\Sha(E/K)$ and {\cyr Shch} in text.
$$\sideset{}{^\ast}\sum_{n\le N} a_n \qquad \sideset{_a}{'}\prod_k b_k$$
\end{document}`);
  noMathErrors(html);
  assert.doesNotMatch(html, /color:#cc0000/); // no undefined commands
  const t = text(html);
  assert.match(t, /Ш/);
  assert.match(t, /Щ in text/);
  assert.match(html, /∗/);
});

test('\\thanks in the title gets a symbol, not a number; affiliations after \\\\ are separate lines', () => {
  const { html } = strictKatex(String.raw`\title{On Widgets}
\author{Ann Smith$^{1}$\thanks{Funded by a made-up grant.}\\[6pt]
\small $^1$Department of Widgets,\\[-2pt] \small Some Town \and Bob Jones\thanks{Also funded.}}
\begin{document}
\maketitle
Text\footnote{The first real note.} and $x\footnote{A note in math.}$.
\end{document}`);
  noMathErrors(html);
  const marks = (html.match(/<sup class="fn"><a [^>]*>([^<]*)<\/a><\/sup>/g) || []).map((m) => />([^<]*)<\/a>/.exec(m)[1]);
  assert.deepEqual(marks, ['∗', '†', '1']); // the math note is a KaTeX superscript
  assert.match(html, /<li id="fn-1" class="fn-symbol" data-mark="∗">Funded/);
  assert.match(html, /<li id="fn-3" value="1">The first real note/);
  assert.match(html, /<li id="fn-4" value="2">A note in math/);
  const author = /<span class="author">(.*?)<\/span><span class="author">/.exec(html)[1];
  assert.equal((author.match(/class="affil"/g) || []).length, 2);
  assert.match(text(author), /Department of Widgets,/);
  assert.doesNotMatch(text(author), /\[6pt\]|\[-2pt\]/);
});

test('a section title with a reference makes a contents entry without a link inside', () => {
  const { toc } = strictKatex(String.raw`\begin{document}
\begin{equation}\label{e1} a=b \end{equation}
\subsection{How \texorpdfstring{\eqref{e1}}{(1)} is used}
\end{document}`);
  const entry = toc.find((t) => /How/.test(t.title));
  assert.doesNotMatch(entry.title, /<a\b/);
  assert.match(text(entry.title), /How \(1\) is used/);
});

test('\\fontsize{size}{skip} prints nothing, in the title or in the text', () => {
  const { html } = plain(String.raw`\title{\fontsize{20}{24}\selectfont\bfseries Big title}\begin{document}\maketitle
Some {\fontsize{9pt}{11pt}\selectfont small} words.\end{document}`);
  assert.doesNotMatch(text(html), /20|24|9pt|11pt/);
  assert.match(text(html), /Big title/);
  assert.match(text(html), /Some small words\./);
});

test('math array spans preserve the cell content and following columns', () => {
  const { html } = strictKatex(String.raw`
\[\begin{array}{ccc}\multicolumn{2}{c}{x} & y\\ a & b & c\end{array}\]
$\begin{array}{ccc}\multicolumn{2}{r}{z} & w\end{array}$`);
  noMathErrors(html);
  assert.match(html, /<td colspan="2" style="text-align:center">[^]*?data-tex="x"/);
  const cells = [...html.matchAll(/<mtd[^>]*>(.*?)<\/mtd>/g)].map((m) => m[1]);
  assert.equal(cells.length, 3);
  assert.doesNotMatch(cells[0], /<mi>/);
  assert.match(cells[1], /<mi>z<\/mi>/);
  assert.match(cells[2], /<mi>w<\/mi>/);
});

test('bare alignment rows and Plain TeX aligned commands render inside displays', () => {
  const { html } = strictKatex(String.raw`
\[ a &:=& b\\ c &:=& d \]
\begin{equation}\aligned x &= y\\ z &= 1 \endaligned \end{equation}`);
  noMathErrors(html);
  assert.equal((html.match(/<mtable rowspacing=/g) || []).length, 2);
});

test('text subscripts, upright operators, old Fraktur fonts and accent aliases render in formulas', () => {
  const { html } = strictKatex(String.raw`
\def\log{\mathop{\text{\upshape log}}}
\def\frak#1{\hbox{\eufm#1}}
$p\textsubscript{NMT}$, $\text{A\textsubscript{0}}$, $\log x$,
$\frak{g} + \Tilde{\gamma} + \Bar{D} + \ifstrempty{}{u}{v}$.`);
  noMathErrors(html);
  assert.match(html, /<msub>/);
  assert.match(html, /mathvariant="fraktur"/);
  assert.match(html, /<mi>u<\/mi>/);
});

// KaTeX with throwOnError, so a formula it cannot read fails the test
const strict = (src, options) => {
  const warn = console.warn;
  console.warn = () => {}; // KaTeX has no metrics for some text glyphs (·)
  try {
    return TeXglass.render(src, Object.assign({
      renderMath: (tex, displayMode, macros) => katex.renderToString(tex, { displayMode, macros, throwOnError: true, strict: 'ignore' }),
    }, options));
  } finally {
    console.warn = warn;
  }
};
const mathErrors = (html) => (html.match(/class="math-error"[^>]*title="[^"]*"/g) || []);
const redMacros = (html) => (html.match(/color:#cc0000[^>]*>[^<]*/g) || []).map((m) => m.replace(/.*>/, ''));

test('plain TeX rules, boxes and hand-drawn letters in formulas', () => {
  const { html } = strict(String.raw`
\newcommand{\restr}{\mathbin{\vrule height 1.6ex depth 0pt width 0.13ex\vrule height 0.13ex depth 0pt width 1.3ex}}
\def\K{{\mathchoice {\setbox0=\hbox{$\displaystyle\rm K$}\hbox{\hbox
to0pt{\kern0.4\wd0\vrule height0.9\ht0\hss}\box0}}
{\setbox0=\hbox{$\textstyle\rm K$}\hbox{\hbox to0pt{\kern0.4\wd0\vrule height0.9\ht0\hss}\box0}}
{\setbox0=\hbox{$\scriptstyle\rm K$}\hbox{\hbox to0pt{\kern0.4\wd0\vrule height0.9\ht0\hss}\box0}}
{\setbox0=\hbox{$\scriptscriptstyle\rm K$}\hbox{\hbox to0pt{\kern0.4\wd0\vrule height0.9\ht0\hss}\box0}}}}
\def\wave#1{\setbox1=\hbox{$#1$}\hbox to\wd1{\hfil$\sim$\hfil}}
{\catcode${'`'}\^^M=\active\gdef\eolpar{\catcode${'`'}\^^M=\active\let^^M=\par}}
\def\code{\eolpar\tt}
\begin{document}
$\mu \restr A$, $\K^n$, $\wave{y}$, $\code f$ and $\vrule\,x$.
\[ M = \left[\begin{array}{cc} 0&1\\ \noalign{\medskip}1&0 \end{array}\right] \]
\end{document}`);
  assert.deepEqual(mathErrors(html), []);
  assert.deepEqual(redMacros(html), []);
  // the two rules of the restriction sign, 0.13ex wide and 1.3ex long
  assert.match(html, /border-right-width:0\.056em;border-top-width:0\.69em/);
  assert.match(html, /border-right-width:0\.56em;border-top-width:0\.056em/);
  // the hand-drawn K is the blackboard K
  assert.match(html, /mathbb\{K\}|<span class="mord mathbb">K<\/span>/);
});

test('figures, tables and text environments inside formulas', () => {
  const { html } = strict(String.raw`
\newcommand{\pic}[1]{\includegraphics[height=1em]{#1}}
\begin{document}
\[ x = \raisebox{-0.5\height}{\includegraphics[height=2cm]{fig/a.png}} + \vcenter{\hbox{\includegraphics[width=1cm, angle=0]{b.png}}} + \pic{c.png} \]
\[ \begin{tabular}{|c|c|} \hline \multicolumn{1}{l|}{} & $y_j$ \\ \hline $x_i$ & sum $z$ \\ \hline \end{tabular} \]
\[ \begin{small} \begin{matrix} a & b \end{matrix} \end{small} \quad \text{\ensuremath{\vec\psi=}} \frac{\text{cells·mL}}{\text{day}} \]
\end{document}`, { resolveImage: (p) => 'img/' + p });
  assert.deepEqual(mathErrors(html), []);
  assert.deepEqual(redMacros(html), []);
  const figures = html.match(/<span class="mord tg-math-figure"><img class="graphic" src="img\/[^"]*"/g) || [];
  assert.deepEqual(figures.map((f) => f.replace(/.*src="|"$/g, '')), ['img/fig/a.png', 'img/b.png', 'img/c.png']);
  assert.match(html, /style="height:5\.691em"/); // height=2cm in em of a 10pt font
  assert.doesNotMatch(html, /class="mord rule"/); // every marker swapped
  // the tabular's cells: text, with the maths in it
  assert.match(html, /sum/);
  assert.doesNotMatch(html.replace(/data-tex="[^"]*"/g, ''), /tabular|multicolumn/);
  assert.match(html, /<mtext>cells·<\/mtext>/);
});

test('figures resolve escaped filenames and simple filename macros in text, math and TikZ', () => {
  const source = String.raw`
\newcommand{\imgdir}{Figs/}
\newcommand{\geneNameI}{ANKLE2}
\newcommand{\figbase}{\imgdir\geneNameI}
\begin{document}
\includegraphics{c\_top\_below.pdf}
\includegraphics{\figbase.png}
$x=\includegraphics[height=1em]{\figbase.png}$
\begin{tikzpicture}
  \node at (0,0) {\includegraphics[width=4cm]{\figbase.png}};
\end{tikzpicture}
\end{document}`;
  const images = new Map([['c_top_below.pdf', 'pdf-figure'], ['Figs/ANKLE2.png', 'gene-plot']]);
  const { html } = strict(source, { resolveImage: (name) => images.get(name) ?? null });
  assert.equal((html.match(/<img class="graphic" src="pdf-figure"/g) || []).length, 1);
  assert.equal((html.match(/<img class="graphic" src="gene-plot"/g) || []).length, 3);
  assert.doesNotMatch(html, /graphic-placeholder|tikz-note/);
  assert.deepEqual(mathErrors(html), []);
});

test('figure filename macros accept nested groups while escaped braces stay literal', () => {
  const source = String.raw`
\newcommand{\imgdir}{{Figs}/}
\newcommand{\stem}{{{chart}}\_1}
\begin{document}
\includegraphics{\imgdir\stem.png}
$x=\includegraphics[height=1em]{\imgdir\stem.png}$
\begin{tikzpicture}
  \node at (0,0) {\includegraphics[width=4cm]{\imgdir\stem.png}};
\end{tikzpicture}
\includegraphics{curve\{a\}.png}
\includegraphics{{legacy}.png}
\end{document}`;
  const images = new Map([
    ['Figs/chart_1.png', 'chart-figure'],
    ['curve{a}.png', 'escaped-braces'],
    ['{legacy}.png', 'legacy-braces'],
  ]);
  const { html } = strict(source, { resolveImage: (name) => images.get(name) ?? null });
  assert.equal((html.match(/<img class="graphic" src="chart-figure"/g) || []).length, 3);
  assert.match(html, /<img class="graphic" src="escaped-braces"/);
  assert.match(html, /<img class="graphic" src="legacy-braces"/);
  assert.doesNotMatch(html, /graphic-placeholder|tikz-note/);
  assert.deepEqual(mathErrors(html), []);
});

test('filename expansion leaves unsupported and recursive macros unresolved', () => {
  const { html } = strict(String.raw`
\def\cyclic{\cyclic}
\newcommand{\withOpt}[1][x]{#1}
\begin{document}
\includegraphics{\cyclic.png}
\includegraphics{\withOpt{plain}.png}
\end{document}`, { resolveImage: (name) => name === 'plain.png' ? 'figure' : null });
  assert.equal((html.match(/graphic-placeholder/g) || []).length, 2);
  assert.doesNotMatch(html, /<img /);
});

test('filename expansion puts in the arguments of macros (\\si{figs/plot})', () => {
  const { html } = strict(String.raw`
\newcommand{\si}[1]{#1}
\newcommand{\figdir}{figs}
\begin{document}
\includegraphics{\si {figs/plot}}
\includegraphics{\figdir/\si{other}}
\end{document}`, { resolveImage: (name) => /^figs\/(plot|other)$/.test(name) ? 'figure' : null });
  assert.doesNotMatch(html, /graphic-placeholder/);
  assert.equal((html.match(/<img /g) || []).length, 2);
});

test('references, proof marks and breaks reached through macros inside formulas', () => {
  const { html } = strict(String.raw`
\def\see#1{(see \eqref{#1})}
\begin{document}
\begin{equation}\label{first} a = b \end{equation}
\begin{align*} a &= b \displaybreak[0] \\ c &= d \text{ \see{first}} \hspace*{\fill} \tag*{\qed} \end{align*}
$\i^2 = -1$ and $\adjustbox{scale=0.5}{$y$}$.
\end{document}`);
  assert.deepEqual(mathErrors(html), []);
  assert.deepEqual(redMacros(html), []);
  assert.match(text(html), /\(see[\s\u00a0]*\(1\)\)/);
});

test('box registers stay in their formula and group; \\box empties, \\copy keeps', () => {
  const draw = (src) => text(strict(`\\begin{document}\n${src}\n\\end{document}`).html);
  assert.match(draw(String.raw`$\setbox87=\hbox{Q}\copy87\copy87$`), /QQ/);
  assert.doesNotMatch(draw(String.raw`$\setbox87=\hbox{Q}\box87\box87$`), /QQ/);
  // nothing left over from another formula or document
  assert.doesNotMatch(draw(String.raw`$\copy87 R$`), /Q/);
  // a group's assignment ends with the group
  assert.match(draw(String.raw`$\setbox5=\hbox{A}{\setbox5=\hbox{B}}\copy5$`), /A/);
});

test('only the hand-drawn-letter idiom and setup-only macros are replaced', () => {
  const { html } = strict(String.raw`
\def\decorated{\setbox0=\hbox{$A$}\box0\vrule width0.5pt + B}
\def\printed{\ifmmode X\else\catcode92=12\fi}
\newcommand{\includegraphics}[1]{\boxed{#1}}
\begin{document}
$\decorated$ and $\printed+Y$ and $\includegraphics{Q}$
\end{document}`);
  assert.deepEqual(mathErrors(html), []);
  const t = text(html);
  assert.match(t, /\+B/);
  assert.doesNotMatch(html, /mathbb/);
  assert.match(t, /X\+Y/);
  assert.match(html, /boxed|fbox/);
  assert.doesNotMatch(html, /tg-math-figure/);
});

test('tabular cells keep their groups; macro references report misses; tinted rules stay rules', () => {
  const { html } = strict(String.raw`
\def\see#1{\eqref{#1}}
\begin{document}
\[ \begin{tabular}{l} \textbf{value $x^2$} \end{tabular} \]
$\see{missing}$ and $\includegraphics{a.png}$ and $\textcolor{#a60000}{\rule{1em}{1em}}$
\end{document}`, { sourceMap: true, resolveImage: (p) => p });
  assert.deepEqual(mathErrors(html), []);
  assert.match(html, /data-math-ref-missing="missing"/);
  assert.equal((html.match(/tg-math-figure/g) || []).length, 1);
});

test('a box read in a group stays empty; a rule sized by a letter stays a rule; tables in inline maths; tinted rules of an image size', () => {
  const draw = (src, options) => strict(`\\begin{document}\n${src}\n\\end{document}`, options).html;
  assert.doesNotMatch(text(draw(String.raw`$\setbox6=\hbox{Q}{\box6}\copy6$`)), /QQ/);
  assert.match(text(draw(String.raw`$\setbox6=\hbox{Q}{\setbox6=\hbox{R}\box6}\copy6$`)), /RQ/);
  const rule = draw(String.raw`\def\justrule{\setbox0=\hbox{$A$}\hbox to0pt{\vrule height0.8\ht0\hss}}
$\justrule$`);
  assert.doesNotMatch(rule, /mathbb/);
  const inline = draw(String.raw`$\begin{tabular}{l}$x$\end{tabular}$`);
  assert.deepEqual(mathErrors(inline), []);
  assert.equal((inline.match(/class="katex"/g) || []).length, 1);
  const tinted = draw(String.raw`$\includegraphics[width=1em,height=1em]{a.png}+\textcolor{#a60000}{\rule{1em}{1em}}$`, { resolveImage: (p) => p });
  assert.equal((tinted.match(/tg-math-figure/g) || []).length, 1);
  assert.match(tinted, /class="mord rule" style="color:#a60000/);
});

test('the formula scanner skips \\verb and only closed tables; bare hex colours are kept apart from image markers', () => {
  const draw = (src, options) => strict(`\\begin{document}\n${src}\n\\end{document}`, options).html;
  const verb = draw(String.raw`$x^{\text{$a$}}\verb|\begin{tabular}|$ after`);
  assert.equal((verb.match(/class="katex"/g) || []).length, 1);
  const spaced = draw(String.raw`$\begin {tabular}{l}$x$\end {tabular}$`);
  assert.equal((spaced.match(/class="katex"/g) || []).length, 1);
  // a colour the paper writes without #, as KaTeX allows, is never a marker's
  const src = String.raw`$\includegraphics[width=1em,height=1em]{a.png}+\textcolor{\shadecolor}{\rule{1em}{1em}}$`;
  const first = draw(`\\def\\shadecolor{000000}\n${src}`, { resolveImage: (p) => p });
  const marker = /mathcolor="#([0-9a-f]{6})"/.exec(first)[1]; // the image marker's colour for this formula
  const tinted = draw(`\\def\\shadecolor{${marker}}\n${src}`, { resolveImage: (p) => p });
  assert.equal((tinted.match(/tg-math-figure/g) || []).length, 1);
  assert.match(tinted, new RegExp(`class="mord rule" style="color:#${marker}`));
});

test('\\verb in formulas: closed on its own line only, and literal inside a table', () => {
  const draw = (src) => strict(`\\begin{document}\n${src}\n\\end{document}`).html;
  const live = draw('$x\\verb|bad$.\nLater $y$ and $\\verb|ok|$.');
  assert.ok((live.match(/class="katex"/g) || []).length >= 2, 'the later formulas still render');
  assert.match(text(live), /Later/);
  const table = draw(String.raw`$\begin{tabular}{ll}\verb|\end{tabular}| & $x$\end{tabular}$`);
  assert.deepEqual(mathErrors(table), []);
  assert.equal((table.match(/class="katex"/g) || []).length, 1);
});

test('\\verb* takes a letter delimiter; \\\\ before the text verb stays a row break', () => {
  const draw = (src) => strict(`\\begin{document}\n${src}\n\\end{document}`).html;
  const starred = draw(String.raw`$\begin{tabular}{ll}\verb*A\end{tabular}A & $x$\end{tabular}$`);
  assert.deepEqual(mathErrors(starred), []);
  assert.equal((starred.match(/class="katex"/g) || []).length, 1);
  const rows = draw(String.raw`$\begin{tabular}{l} first\\verb|text|\\second \end{tabular}$`);
  assert.deepEqual(mathErrors(rows), []);
  assert.match(rows, /<mtr>(?:(?!<mtr>)[\s\S])*<mtr>(?:(?!<mtr>)[\s\S])*<mtr>/); // three rows
});

test('blkarray: blocks with bracket columns become one array with tall brackets', () => {
  const { html } = plain(String.raw`\[\begin{blockarray}{ccc} & a & b \\ \begin{block}{c(cc)} x & 1 & 2 \\ y & 3 & 4 \\ \end{block} \end{blockarray}\]`);
  const tex = /\[D:([^\]]*\])*[^\]]*\]/.exec(html)[0];
  assert.match(tex, /\\begin\{array\}\{ccccc\}/);
  assert.match(tex, /\\left\(\\rule/);
  assert.match(tex, /\\right\)/);
  assert.doesNotMatch(tex, /blockarray|\\begin\{block\}/);
  assert.equal(realMath(String.raw`\[\begin{blockarray}{ccc} & a & b \\ \begin{block}{c(cc)} x & 1 & 2 \\ y & 3 & 4 \\ \end{block} \end{blockarray}\]`).html.includes('katex-error'), false);
});

test('the picture environment: lines, circles and text placed with \\put, sized by \\unitlength', () => {
  const { html } = plain(String.raw`\setlength{\unitlength}{2pt}\begin{picture}(20,10)\put(0,0){\line(1,0){20}}\put(5,5){\circle{4}}\multiput(0,10)(5,0){3}{\vector(0,-1){2}}\put(2,2){Hi}\end{picture}`);
  assert.match(html, /tg-tikz/);
  assert.doesNotMatch(html, /tikz-note|tikz-fallback/);
  const m = JSON.parse(/data-tikz="([^"]*)"/.exec(html)[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
  assert.equal(m.paths.filter((p) => p.head && p.head !== 'none').length, 3, 'three arrows');
  assert.equal(m.nodes.length, 1);
  assert.match(html, /Hi/);
  // the declared box, 20 × 10 units of 2pt, is the picture's size
  assert.ok(Math.abs(m.bbox[2] - 40 / 28.4528) < 0.01 && Math.abs(m.bbox[3] - 20 / 28.4528) < 0.01, JSON.stringify(m.bbox));
});

test('the picture environment: coordinates and sizes written as dimensions (2cm, 0.5\\linewidth)', () => {
  const model = (html) => JSON.parse(/data-tikz="([^"]*)"/.exec(html)[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
  // a made-up figure with labels, all in centimetres, as LaTeX has allowed since 2020
  const { html } = plain(String.raw`\begin{picture}(8cm,3cm)\put(0cm,-0.1cm){\includegraphics[width=8cm,height=3cm]{plot.pdf}}\put(2.5cm,3.2cm){$a$}\put(1cm,0cm){\line(1,0){2cm}}\end{picture}`);
  assert.doesNotMatch(html, /tikz-note|tikz-fallback/);
  const m = model(html);
  // 8cm × 3cm (the label sits a little above), not 8pt × 3pt
  assert.ok(Math.abs(m.bbox[2] - m.bbox[0] - 8) < 0.05, JSON.stringify(m.bbox));
  assert.ok(m.bbox[3] - m.bbox[1] > 3, JSON.stringify(m.bbox));
  const line = m.paths.find((p) => p.segs && p.segs.length);
  assert.ok(line, 'the line is drawn');
  // \linewidth and \unitlength multiples
  const w = model(plain(String.raw`\setlength{\unitlength}{0.01\linewidth}\begin{picture}(100,10)\put(0,0){\line(1,0){100}}\end{picture}`).html);
  assert.ok(Math.abs((w.bbox[2] - w.bbox[0]) * 28.4528 - 345) < 1, JSON.stringify(w.bbox));
});

test('the picture environment: a size it cannot read gives a render warning', () => {
  const { html } = plain(String.raw`\begin{picture}(\mywidth,2cm)\put(0,0){\line(1,0){20}}\end{picture}`);
  assert.match(html, /class="tikz-note">This picture may be drawn at the wrong size[^<]*\\mywidth/);
  const odd = plain(String.raw`\setlength{\unitlength}{\figunit}\begin{picture}(20,10)\put(0,0){\line(1,0){20}}\end{picture}`).html;
  assert.match(odd, /tikz-note[^<]*\\figunit/);
});

test('\\multirow spans rows in a table and leaves no stray width', () => {
  const { html } = plain(String.raw`\begin{tabular}{|c|c|}\hline \multirow{2}{80pt}{left} & a \\ \cline{2-2} & b \\ \hline c & d \\ \hline\end{tabular}`);
  assert.match(html, /<td rowspan="2"[^>]*>left<\/td>/);
  assert.doesNotMatch(html, /80pt/);
  const rows = html.split('<tr>').slice(1);
  assert.equal((rows[1].match(/<td/g) || []).length, 1, 'the covered cell is left out');
  assert.equal((rows[2].match(/<td/g) || []).length, 2);
  assert.doesNotMatch(plain(String.raw`Text \multirow{3}*{word} here.`).html, /\*|3/);
  // a cell two columns wide and two rows tall: both covered columns of the next row are left out
  const wide = plain(String.raw`\begin{tabular}{lll}\multicolumn{2}{l}{\multirow{2}{*}{AB}} & C1 \\ & & C2 \\ A3 & B3 & C3\end{tabular}`).html;
  const r = wide.split('<tr>').slice(1);
  assert.match(r[0], /<td colspan="2" rowspan="2"[^>]*>AB<\/td>/);
  assert.equal((r[1].match(/<td/g) || []).length, 1, r[1]);
  assert.match(r[1], /C2/);
  assert.equal((r[2].match(/<td/g) || []).length, 3);
});

test('the picture environment: \\setlength{\\unitlength}{2\\unitlength} doubles the unit before it', () => {
  const model = (html) => JSON.parse(/data-tikz="([^"]*)"/.exec(html)[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
  const { html } = plain(String.raw`\setlength{\unitlength}{1cm}\setlength{\unitlength}{2\unitlength}\begin{picture}(4,2)\put(0,0){\line(1,0){4}}\end{picture}`);
  assert.doesNotMatch(html, /tikz-note/);
  const m = model(html);
  assert.ok(Math.abs(m.bbox[2] - m.bbox[0] - 8) < 0.05, JSON.stringify(m.bbox));
});

test('the picture environment: labels outside the picture are not cut with its figures', () => {
  const { html } = plain(String.raw`\begin{picture}(5cm,2cm)\put(0,0){\includegraphics[width=5cm]{plot.pdf}}\put(0,3cm){\makebox(1cm,1cm){Top label}}\end{picture}`);
  const m = JSON.parse(/data-tikz="([^"]*)"/.exec(html)[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
  // the clip holds the figure only; the label is drawn after it, outside that scope
  assert.equal((m.clips || []).length, 1);
  const label = m.nodes.find((n) => !n.ov);
  assert.ok(label && label.clip === undefined, JSON.stringify(m.nodes));
  assert.ok(m.bbox[3] >= 3.4, JSON.stringify(m.bbox));
});

test('\\count and \\loop … \\repeat in formulas repeat their body', () => {
  const html = realMath(String.raw`$\count1=0 \loop\ifnum\count1<3 x\advance\count1 by 1 \repeat$`).html;
  assert.ok(visible(html).includes(visible(handMath('xxx'))), html);
});

test('a list started inside an unclosed $ ends the formula there, as TeX recovers', () => {
  const t = text(plain(String.raw`Text $a+b. \begin{itemize}\item one\end{itemize}`).html);
  assert.match(t, /\[I:a\+b\.\]/);
  assert.match(t, /one/);
});

test('\\count registers belong to one document: separate renders do not share them', () => {
  const loop = String.raw`$\loop\ifnum\count1<3 x\advance\count1 by1\repeat$`;
  const before = visible(realMath(loop).html);
  realMath(String.raw`$\count1=2$`);
  assert.equal(visible(realMath(loop).html), before, 'an assignment in another document does not leak');
  assert.ok(before.includes(visible(handMath('xxx'))));
  // within one document a \global assignment carries over from formula to formula; a
  // local one ends with its formula, which is a TeX group
  assert.ok(visible(realMath(String.raw`$\global\count1=2$ ${loop}`).html).includes(visible(handMath('x'))));
  assert.ok(!visible(realMath(String.raw`$\global\count1=2$ ${loop}`).html).includes(visible(handMath('xx'))));
  assert.ok(visible(realMath(String.raw`$\count1=2$ ${loop}`).html).includes(visible(handMath('xxx'))));
});

test('preserves math shifts inside rotatebox in a user macro', () => {
  const src = String.raw`\newcommand{\unfsym}{\rotatebox[origin=c]{-90}{$\rightarrow$}}
\begin{document}
$x\unfsym$
\end{document}`;
  const { html } = TeXglass.render(src, {
    renderMath: (tex, displayMode, macros) => katex.renderToString(tex, { displayMode, macros, throwOnError: false }),
  });
  assert.doesNotMatch(html, /color:#cc0000/);
  assert.match(html, /→/);
});

for (const box of [String.raw`\fbox`, String.raw`\colorbox{yellow}`, String.raw`\fcolorbox{black}{yellow}`]) {
  test(`preserves math shifts inside ${box} in a user macro`, () => {
    const { html } = realMath(String.raw`\newcommand{\boxedmath}{${box}{$\alpha$}}
\begin{document}
$x\boxedmath$
\end{document}`);
    assert.doesNotMatch(html, /color:#cc0000/);
    assert.match(html, /α/);
  });
}

test('a paper wrapped in \\begin{spacing}{1} … is still split into blocks, with no stray argument', () => {
  // One block for the whole paper would make the viewer lay out all of it again on
  // every width change (text-width drag, side panel, window), and draw it all at once.
  for (const [begin, end] of [[String.raw`\begin{spacing}{1.2}`, String.raw`\end{spacing}`], [String.raw`\begin{doublespace}`, String.raw`\end{doublespace}`], [String.raw`\begin{linenumbers}[7]`, String.raw`\end{linenumbers}`]]) {
    const src = String.raw`\documentclass{article}
\usepackage{setspace,lineno}
\begin{document}
${begin}
\section{One}
First paragraph.

Second paragraph with $x$.
\[ y = 2 \]
${end}
After.
\end{document}`;
    for (const sourceMap of [true, false]) {
      const r = TeXglass.render(src, { sourceMap, renderMath: () => 'M' });
      if (sourceMap) {
        assert.ok(r.blocks.length >= 5, `${begin}: ${r.blocks.length} blocks`);
        assert.equal(r.blocks.join('\n'), r.html);
        assert.doesNotMatch(r.html, /env-(?:spacing|doublespace|linenumbers)/);
      }
      assert.doesNotMatch(text(r.html), /1\.2|\[7\]/, `${begin}: no stray argument`);
      assert.match(text(r.html), /Second paragraph with M\./);
      assert.match(r.html, /<p>After\.<\/p>/, `${begin}: its own paragraph after the environment`);
    }
  }
  // a document's own environment or theorem of that name still wins
  const own = plain(String.raw`\newenvironment{spacing}[1]{<#1>}{}
\begin{document}
\begin{spacing}{X}Body\end{spacing}
\end{document}`);
  assert.match(text(own.html), /&lt;X&gt;\s*Body/);
  const thm = TeXglass.render(String.raw`\newtheorem{sloppypar}{Lemma}
\begin{document}
\begin{sloppypar}Body.\end{sloppypar}
\end{document}`, { sourceMap: true, renderMath: () => 'M' });
  assert.match(text(thm.html), /Lemma 1\.\s*Body/);
});

test('a layout-only environment at the top of a paper is still a group', () => {
  const r = TeXglass.render(String.raw`\begin{document}
\section{Outer}
\begin{doublespace}\bfseries Inside.\end{doublespace} After.
\begin{spacing}{1}\section{Inner}Body.\end{spacing}\label{after} See \ref{after}.
\end{document}`, { sourceMap: true, renderMath: () => 'M' });
  assert.match(r.html, /<p>After\.<\/p>/, 'a font switch ends with the environment, which ends the paragraph');
  assert.doesNotMatch(r.html, /<(?:b|strong)[^>]*>[^<]*After/);
  assert.match(text(r.html), /See 1\./, 'a \\label after it refers to the section outside');
});

test('math snippets keep paper macro overrides, environments and equation references', () => {
  const { defs, labels } = realMath(String.raw`\renewcommand{\Re}{\mathbb{R}}
\newenvironment{vstack}{\begin{matrix}}{\end{matrix}}
\begin{document}
\begin{equation}\label{bound}x=y\end{equation}
\end{document}`);
  const [snippet] = TeXglass.renderSnippets(defs, [String.raw`\Re,\ \begin{vstack}x\\y\end{vstack},\ \eqref{bound}`], {
    labels, displayMode: true,
    renderMath: (tex, displayMode, macros) => katex.renderToString(tex, { displayMode, macros }),
  });
  assert.doesNotMatch(snippet, /math-error|katex-error|\?\?/);
  assert.match(snippet, /<mi mathvariant="double-struck">R<\/mi>/);
  assert.match(snippet, /<mtable[\s>]/);
  assert.match(snippet, /<mtext>\s*\(1\)<\/mtext>/);
  const [missing] = TeXglass.renderSnippets(defs, [String.raw`\eqref{missing}`], {
    labels, renderMath: (tex, displayMode, macros) => katex.renderToString(tex, { displayMode, macros }),
  });
  assert.match(missing, /\(\?\?\)/);
});

test('glossary index markers do not appear in equations; missing keys and overrides stay visible', () => {
  const eq = String.raw`\newglossaryentry{link}{name={linking number}}
\begin{document}
\[\glsadd[format=unused]{link}x=y\]
\[\glsadd{typo}z=w\]
\end{document}`;
  const { html } = realMath(eq);
  assert.ok(visible(html).includes(visible(handMath('x=y'))), 'indexing has no visual output');
  assert.match(html, /unknown.+entry.+typo/);
  const own = realMath(String.raw`\newglossaryentry{link}{name={linking number}}
\newcommand{\glsadd}[1]{A}
\begin{document}$\glsadd{link}x$\end{document}`);
  assert.ok(visible(own.html).includes(visible(handMath('Ax'))));
});

test('renders glossary names, including grouped commas and math, in prose and formulas', () => {
  const src = String.raw`\newcommand{\G}{\mathbb G}
\newglossaryentry{gr}{description={Contains {nested, text}},name={\ensuremath{\G(i,j)}}}
\newglossaryentry{label}{name={graded module, left},description={Nothing printed}}
\begin{document}
See \gls*{gr}. \glsadd{label}\gls{label}. $V_{\gls*[hyper=false]{gr}}$, $\gls{label}$.
\end{document}`;
  const { html, defs } = realMath(src);
  assert.doesNotMatch(html, /math-error|katex-error|color:#cc0000|Nothing printed|Contains/);
  assert.match(html, /graded module, left/);
  assert.ok(visible(html).includes(visible(handMath(String.raw`V_{\mathbb G(i,j)}`))));
  const [snippet] = TeXglass.renderSnippets(defs, [String.raw`\gls{gr}`], {
    renderMath: (tex, displayMode, macros) => katex.renderToString(tex, { displayMode, macros, throwOnError: false }),
  });
  assert.doesNotMatch(snippet, /katex-error|color:#cc0000/);
  assert.ok(visible(snippet).includes(visible(handMath(String.raw`\mathbb G(i,j)`))));
});

test('plain TeX math glue keeps its natural width without printing stretch and shrink', () => {
  const src = String.raw`\newcommand{\co}{\nobreak\mskip2mu\mathpunct{}\nonscript
  \mkern-\thinmuskip{:}\penalty300\mskip6muplus1mu minus .5mu\relax}
\begin{document}$f\co X\to Y$\end{document}`;
  const { html } = realMath(src);
  assert.doesNotMatch(html, /math-error|katex-error|color:#cc0000|plus|minus/);
  assert.ok(visible(html).includes(visible(handMath(String.raw`f\nobreak\mskip2mu\mathpunct{}\mkern-3mu{:}\mskip6mu X\to Y`))));
});

test('poly is an operator unless the document defines it itself', () => {
  assert.ok(visible(realMath(String.raw`$\poly(n)$`).html).includes(visible(handMath(String.raw`\operatorname{poly}(n)`))));
  assert.ok(visible(realMath(String.raw`\newcommand{\poly}{P}$\poly(n)$`).html).includes(visible(handMath('P(n)'))));
});


test('undefined glossary labels remain visible as rendering issues', () => {
  const src = String.raw`\newglossaryentry{gr}{name={graded module}}$\gls{typo}$`;
  const { html } = realMath(src);
  assert.match(html, /class="mord text" style="color:#cc0000;">[^]*?>\\gls</);
  assert.match(html, /unknown.+entry.+typo/);
});

test('default OML Greek symbols render even when the paper replaces KaTeX Greek commands', () => {
  const source = String.raw`
\DeclareSymbolFont{letters}{OML}{cmm}{m}{it}
\DeclareMathSymbol{\Gammait}{\mathalpha}{letters}{"00}
\DeclareMathSymbol{\Lambdait}{\mathalpha}{letters}{3}
\DeclareMathSymbol{\Omegait}{\mathalpha}{letters}{'12}
\let\Gamma\undefined
\newcommand{\Gamma}{\Gammait}
\begin{document}
$\Gamma + \Lambdait + \Omegait$
\end{document}`;
  const { html, unknownCommands } = strictKatex(source);
  noMathErrors(html);
  assert.doesNotMatch(html, /color:#cc0000/);
  const greek = html.match(/class="mord mathit">[ΓΛΩ]<\/span>/g) || [];
  assert.equal(greek.length, 3);
  assert.ok(!unknownCommands.includes('\\DeclareMathSymbol'));
});

test('math font slots outside the supported Greek mapping remain diagnosable', () => {
  for (const declaration of [
    String.raw`\DeclareMathSymbol{\mysymbol}{\mathalpha}{letters}{"20}`,
    String.raw`\DeclareMathSymbol{\mysymbol}{\mathbin}{letters}{"00}`,
    String.raw`\DeclareMathSymbol{\mysymbol}{\mathalpha}{operators}{"00}`,
    String.raw`\DeclareSymbolFont{letters}{OML}{custom}{m}{it}
\DeclareMathSymbol{\mysymbol}{\mathalpha}{letters}{"00}`,
  ]) {
    const result = strictKatex(declaration + String.raw`\begin{document}$\mysymbol$\end{document}`);
    assert.ok(result.unknownCommands.includes('\\DeclareMathSymbol'), declaration);
    assert.match(result.html, /math-error/, declaration);
    assert.doesNotMatch(result.html, /class="mord mathit">Γ/);
  }
  const overridden = strictKatex(String.raw`
\DeclareMathSymbol{\mysymbol}{\mathalpha}{letters}{"00}
\SetSymbolFont{letters}{normal}{OML}{custom}{m}{it}
\begin{document}$\mysymbol$\end{document}`);
  assert.match(overridden.html, /math-error/);
});

test('IOP flush-left marker is scoped to iopart and paper definitions can override it', () => {
  const formula = String.raw`\begin{document}
\begin{eqnarray}\fl x&=&1\\\fl y&=&2\end{eqnarray}
\end{document}`;
  const prefix = String.raw`\documentclass[12pt]{iopart}`;
  const result = strictKatex(prefix + formula);
  noMathErrors(result.html);
  assert.match(result.html, /<mi>x<\/mi>/);
  assert.match(result.html, /<mi>y<\/mi>/);
  assert.match(strictKatex(String.raw`\documentclass{article}` + formula).html, /math-error/);
  const overridden = strictKatex(prefix + String.raw`\renewcommand{\fl}{\alpha}` + formula);
  noMathErrors(overridden.html);
  assert.match(overridden.html, /<mi>α<\/mi>/);
});

test('bold math font setup does not change normal OML letters in either declaration order', () => {
  const bold = String.raw`\SetSymbolFont{letters}{bold}{OML}{cmm}{b}{it}`;
  const decl = String.raw`\DeclareMathSymbol{\myGamma}{\mathalpha}{letters}{"00}`;
  for (const pre of [bold + decl, decl + bold]) {
    const { html } = strictKatex(pre + String.raw`\begin{document}$\myGamma$\end{document}`);
    noMathErrors(html);
    assert.match(html, /class="mord mathit">Γ/);
  }
});

test('TeX arrow-under colimit operators retain their label and limits', () => {
  const pre = String.raw`
\newcommand{\colim@}[2]{\vtop{\m@th\ialign{##\cr
  \hfil$#1\operator@font colim$\hfil\cr
  \noalign{\nointerlineskip\kern1.5\ex@}#2\cr
  \noalign{\nointerlineskip\kern-\ex@}\cr}}}
\newcommand{\colim}{\mathop{\mathpalette\colim@{\rightarrowfill@\scriptscriptstyle}}\nmlimits@}`;
  const formula = String.raw`\[\colim_{i\in I} X_i\]`;
  const html = strictKatex(pre + formula).html;
  noMathErrors(html);
  assert.match(html, /<munder>/);
  assert.match(html, /colim/);
  assert.match(html, /→/);
  assert.match(strictKatex(pre.replace('1.5\\ex@', '1pt') + formula).html, /math-error/);
});

test('recursive delimiter-based matrices preserve grouped commas and the matrix body', () => {
  const pre = String.raw`
\newcommand{\matrixExpr}[1]{\begin{pmatrix}\m@r #1;\@bye;\m@r\end{pmatrix}}
\def\m@r #1;{\@bye #1\m@z\@bye\m@s #1,\@bye, }
\def\m@s #1,{#1\m@t }
\def\m@t #1,{\@bye #1\m@y\@bye\@firstofone {&#1}\m@t}
\def\m@y #1\m@t{\\ \m@r }
\def\m@z #1\m@r{}
\def\@bye #1\@bye{}`;
  const html = strictKatex(pre + String.raw`$\matrixExpr{{a,b},c;d,e}$`).html;
  noMathErrors(html);
  assert.equal((html.match(/<mtr>/g) || []).length, 2);
  assert.equal((html.match(/<mtd>/g) || []).length, 4);
  assert.match(html, /<mi>a<\/mi><mo[^>]*>,<\/mo><mi>b<\/mi>/);
  const unaffected = strictKatex(String.raw`\newcommand{\matrixExpr}[1]{#1}$\matrixExpr{z}$`).html;
  assert.doesNotMatch(unaffected, /<mtable>/);
});

test('amsgen ifempty selects an alignment token only in the nonempty branch', () => {
  const source = String.raw`
\newcommand{\entry}[1]{\begin{smallmatrix}a\@ifempty{#1}{}{&#1}\\ b\end{smallmatrix}}
$\entry{c}$ $\entry{}$`;
  const { html } = strictKatex(source);
  noMathErrors(html);
  assert.match(html, /<mi>c<\/mi>/);
  assert.equal((html.match(/<mtable/g) || []).length, 2);
});

test('braced inline TikZ path drawings survive expansion as math operators', () => {
  const src = String.raw`
\newcommand{\ltlCircle}{\operatorname{\tikz[baseline]{\draw (0,0) circle (.8ex);}}}
$A\ltlCircle B$ $C_{\ltlCircle}$`;
  const { html } = realMath(src);
  assert.doesNotMatch(html, /katex-error|math-error|color:#cc0000/);
  assert.equal((html.match(/tg-diagram tg-tikz tg-tree/g) || []).length, 2);
  assert.match(html, /data-tikz="/);
  // a node with its label, as in \circled{1}, is drawn too
  const circled = realMath(String.raw`
\newcommand*\circled[1]{\tikz[baseline=(char.base)]{\node[shape=circle,draw,inner sep=1pt] (char) {#1};}}
$A\circled{1}B$`).html;
  assert.doesNotMatch(circled, /katex-error|math-error|color:#cc0000/);
  assert.match(circled, /tg-tree[^]*data-tikz="[^"]*circle[^]*class="tikz-node"/);
  // loops and nested pictures are not
  const unsupported = realMath(String.raw`$A\tikz{\foreach \i in {1,2} \node (n) at (\i,0) {x};}B$`).html;
  assert.match(unsupported, /color:#cc0000|katex-error|math-error/);
  assert.doesNotMatch(unsupported, /data-tikz=/);
  const defined = strictKatex(String.raw`\newcommand{\tikz}[1]{#1}$\tikz{z}$`).html;
  assert.match(defined, /<mi>z<\/mi>/);
});

test('youngtab renders the actual ragged shape with local size changes in a macro', () => {
  const src = String.raw`
\usepackage{youngtab}
\Yvcentermath1
\def\fullsize{8pt}\Yboxdim\fullsize
\def\smallyoung#1{\Yboxdim5pt\yng(#1)\Yboxdim\fullsize}
\begin{document}
$\yng(3,1,2)$ $Z^{\smallyoung{2,1}}$ $\yng(2,1)$
\end{document}`;
  const { html, unknownCommands } = realMath(src);
  assert.doesNotMatch(html, /katex-error|math-error|unsupported Young diagram/);
  assert.ok(!unknownCommands.includes('\\Yboxdim'));
  const diagrams = [...html.matchAll(/data-tikz="([^"]+)"/g)].map((m) => JSON.parse(m[1].replace(/&quot;/g, '"')));
  assert.deepEqual(diagrams.map((d) => d.paths.length), [6, 3, 3]);
  assert.ok(diagrams[1].bbox[2] < diagrams[2].bbox[2]);
});

test('verbatim math leaves reference and numbering commands literal after a row break', () => {
  const { defs, labels } = realMath(String.raw`\begin{equation}\label{bound}x=y\end{equation}`);
  const [html] = TeXglass.renderSnippets(defs,
    [String.raw`\begin{gathered}x\\\verb|\notag|+\verb*;\label{bound};+\verb|\eqref{missing}|+\eqref{bound}\end{gathered}`],
    { labels, displayMode: true, renderMath: renderKaTeX });
  assert.doesNotMatch(html, /math-error|katex-error|\?\?/);
  assert.deepEqual(Array.from(html.matchAll(/<mtext mathvariant="monospace">(.*?)<\/mtext>/g), (m) => m[1]),
    [String.raw`\notag`, String.raw`\label{bound}`, String.raw`\eqref{missing}`]);
  assert.match(html, /<mtext>\(1\)<\/mtext>/);
});

test('AMS-TeX \\Cal and mathtools left scripts render as math', () => {
  const { html } = realMath(String.raw`\begin{document}
  $\Cal A B + \Cal{D}_n$ $g\prescript{1}{100}{\leftarrow}h$
  \end{document}`);
  assert.doesNotMatch(html, /math-error|katex-error|#cc0000/);
  // \Cal reads one argument: only A and D are calligraphic
  assert.match(html, /<mi mathvariant="script">A<\/mi><mi>B<\/mi>/);
  assert.match(html, /<mi mathvariant="script">D<\/mi><mi>n<\/mi>/);
  // scripts of unequal width are right-aligned against the base, as in
  // mathtools: each is lapped back from the end of the wider one
  const lapped = '<mpadded lspace="-1width" width="0px"><msubsup>';
  assert.ok(html.includes(lapped + '<mpadded width="0px"><mphantom><mo>←</mo></mphantom></mpadded><mpadded width="0px"><mphantom><mn>100</mn></mphantom></mpadded><mn>1</mn></msubsup>'));
  assert.ok(html.includes(lapped + '<mpadded width="0px"><mphantom><mo>←</mo></mphantom></mpadded><mn>100</mn><mpadded width="0px"><mphantom><mn>1</mn></mphantom></mpadded></msubsup>'));
  assert.match(html, /<\/msubsup><\/mpadded><\/mo><mo>←<\/mo>/);
});

test('allrunes medieval text and calendar bind-runes have a readable math fallback', () => {
  const { html } = realMath(String.raw`\usepackage{allrunes}
  \begin{document}
  $\textarm{abc}$ $a \left. \textarm{\belgthor} \right. b$ $\textarm{\tvimadur}$
  \end{document}`);
  assert.doesNotMatch(html, /math-error|katex-error|#cc0000/);
  assert.match(html, /abc/);
  assert.ok(html.includes('ᛰ'), 'belgthor is U+16F0 RUNIC BELGTHOR SYMBOL');
  assert.ok(html.includes('ᛯ'), 'tvimadur is U+16EF RUNIC TVIMADUR SYMBOL');
});

test('mathtools compact matrices preserve fences, entries and local definitions', () => {
  const { html } = realMath(String.raw`\usepackage{mathtools}
  \newenvironment{bsmallmatrix}{\begin{smallmatrix}}{\end{smallmatrix}}
  \begin{document}
  $\begin{psmallmatrix}a&b\\c&d\end{psmallmatrix}$
  $\begin{bsmallmatrix}x&y\end{bsmallmatrix}$
  $\begin{Bsmallmatrix}u&v\end{Bsmallmatrix}$
  \end{document}`);
  assert.doesNotMatch(html, /math-error|katex-error|#cc0000/);
  assert.equal((html.match(/<mtable\b/g) || []).length, 3);
  assert.match(html, /<mo fence="true">\(<\/mo>/);
  assert.match(html, /<mo fence="true">\{<\/mo>/);
  assert.doesNotMatch(html, /<mo fence="true">\[/);
  for (const v of 'abcdxyuv') assert.match(html, new RegExp('<mi>' + v + '</mi>'));
});

test('compact matrices: \\verb stays literal and a closing \\end after a row break is read', () => {
  const { html } = realMath(String.raw`\begin{document}
  $\verb|\begin{psmallmatrix}|$
  $\begin{psmallmatrix}a&b\\c&d\\\end{psmallmatrix}$
  \end{document}`);
  assert.doesNotMatch(html, /math-error|katex-error|#cc0000/);
  assert.match(html, /<mtext mathvariant="monospace">\\begin\{psmallmatrix\}<\/mtext>/);
  assert.equal((html.match(/<mo fence="true">\(<\/mo>/g) || []).length, 1);
  assert.equal((html.match(/<mo fence="true">\)<\/mo>/g) || []).length, 1);
});

test('literal letter iterators define the author’s chosen letters and fonts', () => {
  const { html } = realMath(String.raw`\def\stop{;}
  \def\letterloop#1{%
    \expandafter\def\csname list#1\endcsname##1{%
      \def\cur{##1}\ifx\cur\stop
      \def\again{\relax}\else
      \csname #1\endcsname{##1}
      \def\again{\csname list#1\endcsname}\fi\again}
    \csname list#1\endcsname}
  \def\scriptOf#1{\expandafter\def\csname a#1\endcsname{{\mathcal #1}}}
  \def\sansOf#1{\expandafter\def\csname s#1\endcsname{{\sf #1}}}
  \letterloop{scriptOf}ZQ;
  \letterloop{sansOf}B;
  \begin{document}$\aZ+\aQ+\sB$ body
  \renewcommand\aZ{\mathbf{X}} $\aZ$
  \end{document}`);
  assert.doesNotMatch(html, /math-error|katex-error|#cc0000|ZQ;/);
  for (const [variant, letter] of [['script', 'Z'], ['script', 'Q'], ['sans-serif', 'B'], ['bold', 'X']]) {
    assert.ok(html.includes('<mi mathvariant="' + variant + '">' + letter + '</mi>'), variant + ' ' + letter);
  }
  assert.match(html, /body/);
});

test('enumitem setlist labels and ref templates follow their scope and link forward', () => {
  const { html, labels, warnings } = realMath(String.raw`\documentclass{article}
\usepackage{enumitem}
\setlist[enumerate,1]{label={[X\Alph*].},ref=X\Alph*}
\setlist[enumerate,2]{label=(\roman*)}
\begin{document}
Ahead: \ref{one}, \ref{child}, \ref{local}, \ref{next}; math: $\ref{child}$.
\begin{enumerate}
\item\label{one} One.
\begin{enumerate}
\item\label{child} Nested.
\end{enumerate}
\end{enumerate}
\begin{enumerate}[label=Step \arabic*., start=3]
\item\label{local} Third.
\item[Aside]\label{aside} Extra.
\item\label{next} Fourth.
\end{enumerate}
\end{document}`);
  assert.deepEqual(['one', 'child', 'local', 'aside', 'next'].map((key) => labels[key].num), ['XA', '(i)', 'Step 3.', 'Step 3.', 'Step 4.']);
  for (const key of ['one', 'child', 'local', 'next']) {
    assert.ok(html.includes(`href="#${labels[key].id}" data-label="${key}"`));
    assert.ok(html.includes(`<li class="item" id="${labels[key].id}">`));
  }
  assert.match(html, /class="item-label">\[XA\]\.<\/span>/);
  assert.match(html, /class="item-label">Aside<\/span>/);
  assert.match(html, /<mtext>\(i\)<\/mtext>/);
  assert.deepEqual(warnings, []);
});

test('enumitem label* uses the parent marker; nested local ref= is not prefixed', () => {
  const { html, labels, warnings } = realMath(String.raw`
\begin{enumerate}[label=(\alph*),ref=\alph*]
\item\label{outer} Outer.
  \begin{itemize}
  \item Bullet.
    \begin{enumerate}
    \item\label{default} Default.
    \end{enumerate}
    \begin{enumerate}[label*=(\roman*)]
    \item\label{star} Concatenated.
    \end{enumerate}
    \begin{enumerate}[label*=(\roman*),ref=\theenumi.\roman*]
    \item\label{explicit} Explicit.
    \end{enumerate}
  \end{itemize}
\end{enumerate}
\begin{itemize}\item Bullet
  \begin{enumerate}\item\label{fresh} First-level enumeration.\end{enumerate}
\end{itemize}`);
  assert.deepEqual(['outer', 'default', 'star', 'explicit', 'fresh'].map((key) => labels[key].num), ['a', 'aa', '(a)(i)', 'a.i', '1']);
  assert.equal((html.match(/class="item-label">\(a\)\(i\)<\/span>/g) || []).length, 2);
  assert.deepEqual(warnings, []);
});

test('named enumitem lists, resumed series, and math in markers and references', () => {
  const { html, labels, warnings } = realMath(String.raw`
\newlist{conditions}{enumerate}{2}
\setlist[conditions,1]{label={$H_{\arabic*}$}}
\begin{document}
See \ref{second} and $q_{\ref{second}}$.
\begin{conditions}[series=hyp,start=4]
\item\label{first} First.
\end{conditions}
\begin{enumerate}\item\label{plain} Other list.\end{enumerate}
\begin{conditions}[resume*=hyp]
\item\label{second} Second.
\end{conditions}
\end{document}`);
  assert.equal(labels.plain.num, '1');
  assert.match(html, /<a class="ref"[^>]*data-label="second"[^>]*><span class="math math-inline"[^>]*><span class="katex">/);
  const markers = Array.from(html.matchAll(/class="item-label"[^>]*>([\s\S]*?)<\/span><div class="item-body"/g), (m) => m[1]);
  assert.match(markers[0], /data-tex="H_\{4\}"/);
  assert.match(markers[2], /data-tex="H_\{5\}"/);
  assert.match(html, /<msub><mi>q<\/mi><msub><mi>H<\/mi><mn>5<\/mn><\/msub><\/msub>/);
  assert.deepEqual(warnings, []);
});

test('enumitem shortlabels retain punctuation and numbering with other options', () => {
  const { html, labels } = plain(String.raw`\documentclass{article}
\usepackage[shortlabels]{enumitem}
\begin{document}
\begin{enumerate}[(i),start=2]
\item\label{s1} first
\begin{enumerate}[(A),nosep]
\item\label{s2} child
\end{enumerate}
\end{enumerate}
\begin{enumerate}[resume*]
\item\label{s3} resumed
\end{enumerate}
\end{document}`);
  assert.deepEqual(['s1', 's2', 's3'].map((k) => labels[k].num), ['(ii)', '(A)', '(iii)']);
  for (const num of ['(ii)', '(A)', '(iii)']) assert.ok(html.includes('class="item-label">' + num + '</span>'));
});

test('enumitem named resumes advance the count without replacing the declared series format', () => {
  const { html, labels, warnings } = plain(String.raw`\usepackage{enumitem}
\begin{document}
\begin{enumerate}[series=assumptions,label=(H\arabic*),ref=H\arabic*]
\item\label{h1} First.
\end{enumerate}
\begin{enumerate}[resume=assumptions,label=(J\arabic*),ref=J\arabic*]
\item\label{j2} Second.
\end{enumerate}
\begin{enumerate}[resume*=assumptions]
\item\label{h3} Third.
\end{enumerate}
\begin{enumerate}[resume*=assumptions,label=(K\arabic*),ref=K\arabic*]
\item\label{k4} Fourth.
\end{enumerate}
\begin{enumerate}[resume*=assumptions]
\item\label{h5} Fifth.
\end{enumerate}
See \ref{h1}, \ref{j2}, \ref{h3}, \ref{k4}, \ref{h5}.
\end{document}`);
  for (const [key, number] of [['h1', 'H1'], ['j2', 'J2'], ['h3', 'H3'], ['k4', 'K4'], ['h5', 'H5']]) {
    assert.equal(labels[key].num, number, key);
    assert.ok(html.includes('id="' + labels[key].id + '"><span class="item-label">(' + number + ')</span>'), key);
    assert.ok(html.includes('href="#' + labels[key].id + '" data-label="' + key + '">' + number + '</a>'), key);
  }
  assert.deepEqual(warnings, []);
});

test('enumitem resumes counts from setlist presets as well as local options', () => {
  const { html, labels } = plain(String.raw`\usepackage{enumitem}
\setlist[enumerate]{resume}
\begin{document}
\begin{enumerate}\item\label{one} One.\end{enumerate}
\begin{enumerate}\item\label{two} Two.\end{enumerate}
See \ref{one}, \ref{two}.
\end{document}`);
  assert.equal(labels.one.num, '1');
  assert.equal(labels.two.num, '2');
  assert.match(html, /class="item-label">2\.<\/span>/);
  assert.match(html, /data-label="two">2<\/a>/);
});

test('enumitem resume continues the count over a start= preset from setlist', () => {
  const { labels } = plain(String.raw`\usepackage{enumitem}
\setlist[enumerate]{start=1}
\begin{document}
\begin{enumerate}\item\label{a} A. \item B.\end{enumerate}
\begin{enumerate}[resume]\item\label{c} C.\end{enumerate}
\begin{enumerate}[resume,start=7]\item\label{d} D.\end{enumerate}
\begin{enumerate}\item\label{e} E.\end{enumerate}
\end{document}`);
  assert.deepEqual(['a', 'c', 'd', 'e'].map((k) => labels[k].num), ['1', '3', '7', '1']);
});

test('enumitem labels freeze outside counters at the item, not at the reference', () => {
  const { html, labels, warnings } = realMath(String.raw`\documentclass{article}
\usepackage{enumitem}
\setlist[enumerate]{label=(\thesection.\arabic*)}
\begin{document}
Before: \ref{it}, $\ref{it}$.
\section{One}
\begin{enumerate}\item\label{it} Item.\end{enumerate}
\section{Two}
After: \ref{it}, $\ref{it}$.
\end{document}`);
  assert.equal(labels.it.num, '(1.1)');
  assert.equal((html.match(/data-label="it">\(1\.1\)<\/a>/g) || []).length, 2);
  assert.equal((html.match(/<mtext>\(1\.1\)<\/mtext>/g) || []).length, 2);
  assert.doesNotMatch(html, /\((?:0|2)\.1\)/);
  assert.deepEqual(warnings, []);
});

test('enumitem start= and resume apply in the order they are written', () => {
  const { labels } = plain(String.raw`\usepackage{enumitem}
\begin{document}
\begin{enumerate}\item A. \item B. \item C.\end{enumerate}
\begin{enumerate}[start=7,resume]\item\label{four} D.\end{enumerate}
\begin{enumerate}[resume,start=7]\item\label{seven} E.\end{enumerate}
\end{document}`);
  assert.equal(labels.four.num, '4');
  assert.equal(labels.seven.num, '7');
});

test('enumitem references keep math from mixed text-and-math markers in equations', () => {
  const { html, labels, warnings } = realMath(String.raw`\documentclass{article}
\usepackage{enumitem}
\begin{document}
\begin{enumerate}[label={H\ensuremath{\alpha_{\arabic*}}}]
\item\label{item} Item.
\end{enumerate}
$x+\ref{item}$ and \ref{item}.
\end{document}`);
  assert.equal(labels.item.num.replace(/\s/g, ''), 'Hα1');
  assert.match(html, /<mo>\+<\/mo><mrow><mtext>H<\/mtext>(?:<mstyle[^>]*>)?<msub><mi>α<\/mi><mn>1<\/mn><\/msub>/);
  assert.doesNotMatch(html, /<mtext>Hα1<\/mtext>/);
  assert.deepEqual(warnings, []);
});

// --- render dashboard: package commands in formulas (made-up examples) -------

const docOf = (pre, body) => `\\documentclass{article}\n${pre}\n\\begin{document}\n${body}\n\\end{document}`;
const katexErrors = (html) => (html.match(/class="math-error[^"]*"[^>]*title="[^"]*"/g) || []);

test('siunitx and units quantities render in formulas and in running text', () => {
  const { html } = strictKatex(docOf('\\usepackage{siunitx}',
    String.raw`Fields $H=\SI{5.6}{\tesla}$, $a=\SI{7.5}{\angstrom}$, $E=\SI{60}{\MeV}$, $\unit[10]{Oe}$,
$v=\unit{\meter\per\second}$, $\num{1.2e3}$; in text \SI{3}{\kilo\gram}, \si{\hertz}, \ang{30;5;2} and \SIrange{1}{2}{\meter}.`));
  assert.deepEqual(katexErrors(html), []);
  const t = visible(html).replace(/<[^>]+>/g, '');
  for (const s of ['5.6', 'T', 'A', 'MeV', 'Oe', 'm/s', '3', 'kg', 'Hz', '30']) assert.ok(t.includes(s), s);
  assert.doesNotMatch(t, /\\SI|\\si\b|\\ang/);
  // l3fp arithmetic inside a number
  assert.match(strictKatex(docOf('\\usepackage{siunitx}', 'Took \\num{\\fpeval{415.1/60}} min, $\\inteval{3*(4+1)}$.')).html, /6\.918333[^]*15/);
  // a paper's own \num stays its own
  const own = strictKatex(docOf('\\newcommand{\\num}[2]{#1e#2}', 'Value \\num{2.69}{-7} and $\\num{1}{2}$.')).html;
  assert.deepEqual(katexErrors(own), []);
  assert.match(own, /2\.69e-7/);
});

test('xparse commands with stars and optional arguments work in formulas and text', () => {
  const { html } = strictKatex(docOf(String.raw`\usepackage{xparse}
\NewDocumentCommand\nrm{s m o}{\IfBooleanTF{#1}{|#2|}{\left|#2\right|}\IfNoValueF{#3}{_{#3}}}
\DeclareDocumentCommand{\pair}{m m O{X}}{\langle #1, #2 \rangle_{#3}}
\NewDocumentCommand{\word}{m}{[#1]}`, String.raw`$\nrm{x}[A] + \nrm*{y} + \pair{a}{b} + \pair{a}{b}[Y]$ and \word{hi}.`));
  assert.deepEqual(katexErrors(html), []);
  const t = visible(html).replace(/<[^>]+>/g, '');
  assert.match(t, /\[hi\]/);
  assert.ok(t.includes('X') && t.includes('Y'));
  assert.doesNotMatch(t, /IfBoolean|NoValue/);
});

test('text symbols, colour mixes, old font switches and astronomy shorthands render in formulas', () => {
  const { html } = strictKatex(docOf('\\usepackage{xcolor}\\newcommand{\\dum}{\\mathord{\\color{black!33}\\bullet}}',
    String.raw`$\textmu\textgamma \text{\textGamma} \textless \textendash$, $\mit x$, $ {\sl y}$, $\text{\got g}$,
$12\fdg8 \la 13\arcdeg$, $\Earth\Moon$, $\timeform{-0D.375}$, $\boxempty \iddots \mapsfrom \leftsquigarrow$,
$\dum$ then $|\dum|$, $\textcolor[rgb]{1,0,0.5}{z}$, $\cases{a & b\cr c & d}$, $\pmatrix{1&2\cr3&4}$,
$\text{\tiny\arraycolsep=0.4\arraycolsep$\begin{array}{cc}1&2\end{array}$}\hspace{\arraycolsep}$,
$\renewcommand{\arraystretch}{1.5}\begin{array}{c}a\end{array}$, $\fontsize{8}{9}\selectfont x\discretionary{}{}{y}\ignorespaces$,
$\stackrel{\rm def}{\hbox{\cleaders\hbox{$=$}\hfill}}$`));
  assert.deepEqual(katexErrors(html), []);
  assert.match(html, /color:#ababab/);
  assert.match(html, /color:#ff0080/);
});

test('the average integral built from box registers and a package that redefines \\\\ keep their formulas', () => {
  const { html } = strictKatex(docOf(String.raw`\def\Xint#1{\mathchoice
{\XXint\displaystyle\textstyle{#1}}%
{\XXint\textstyle\scriptstyle{#1}}%
{\XXint\scriptstyle\scriptscriptstyle{#1}}%
{\XXint\scriptscriptstyle\scriptscriptstyle{#1}}%
\!\int}
\def\XXint#1#2#3{{\setbox0=\hbox{$#1{#2#3}{\int}$ }
\vcenter{\hbox{$#2#3$ }}\kern-.6\wd0}}
\def\avint{\Xint-}
\makeatletter
\newcommand\names{{\def\\{, \ignorespaces}A\\B}}
\makeatother`, String.raw`$\avint_B f\,dx$ and \names.
\begin{align}
a &= b \label{one}\\=& c
\end{align}`));
  assert.deepEqual(katexErrors(html), []);
  const t = visible(html).replace(/<[^>]+>/g, '').replace(/\s/g, '');
  assert.ok(t.includes('(1)') && t.includes('(2)'), 'both rows numbered');
});

test('a saved copy made with \\let does not keep a new definition of the command out of formulas', () => {
  const { html } = strictKatex(docOf(String.raw`\let\underdot=\d
\renewcommand{\d}[1]{\mathrm{d}#1\,}
\let\savedeg\degree \let\degree\relax \let\degree\savedeg`, String.raw`$\int f\d{x}$ and $90\degree$`));
  assert.deepEqual(katexErrors(html), []);
  assert.match(html, /<mi mathvariant="normal">d<\/mi>/);
});

test('a paper name for \\begin still makes environment shorthands', () => {
  const out = plain(docOf(String.raw`\def\bg{\begin}\def\be{\bg{equation}}\def\ee{\end{equation}}\def\fr{\frac}`,
    String.raw`Text
\be\label{e1}
a = \fr{1}{2}
\ee
more.`));
  assert.match(out.html, /\[D:[^\]]*\\fr\{1\}\{2\}/);
});

test('minipage text inside an align row is set as text', () => {
  const { html } = strictKatex(docOf('', String.raw`\begin{align*}
a &= b \quad \begin{minipage}{300pt}
for each $x\le y$ there is

a second line\end{minipage}
\end{align*}`));
  assert.deepEqual(katexErrors(html), []);
  assert.match(visible(html).replace(/<[^>]+>/g, ''), /for\seach[^]*there\sis[^]*a\ssecond\sline/);
});

test('ytableau diagrams and tableaux are drawn, with their entries', () => {
  const { html } = strictKatex(docOf('\\usepackage{ytableau}',
    String.raw`$\ydiagram{3,1+2}$ and \ytableaushort{ab\none,c{10}} and
\begin{ytableau} 1 & 2 \\ 3 \end{ytableau} \ytableausetup{smalltableaux} \ydiagram{2}.`));
  assert.deepEqual(katexErrors(html), []);
  assert.doesNotMatch(html, /unsupported Young tableau|color:#cc0000/);
  const pictures = [...html.matchAll(/data-tikz="([^"]+)"/g)].map((m) => JSON.parse(m[1].replace(/&quot;/g, '"')));
  assert.equal(pictures.length, 4);
  assert.deepEqual(pictures.map((p) => p.paths.length), [5, 4, 3, 2]);
  assert.deepEqual(pictures.map((p) => p.nodes.length), [0, 4, 3, 0]);
  // smalltableaux halves the boxes of the diagrams after it
  assert.ok(pictures[3].bbox[2] - pictures[3].bbox[0] < (pictures[0].bbox[2] - pictures[0].bbox[0]) / 2);
});

test('newcommandx optional arguments, multi-line parboxes, \\cancelto and babel commands work in formulas', () => {
  const { html } = strictKatex(docOf(String.raw`\usepackage{newcommandx,cancel,babel}
\newcommandx{\lg}[3][1=,3=]{\log_{#1}^{#3}(#2)}`, String.raw`$\lg{n}^{O(1)} + \lg[2]{n}[3]$ and \lg{x}.
$\left\langle\parbox{60pt}{\begin{center}
3 vertices \\ $A$, $B$
\end{center}}\right\rangle$, $\cancelto{0}{x}$, $\selectlanguage{english}\foreignlanguage{french}{oui}$`));
  assert.deepEqual(katexErrors(html), []);
  assert.match(visible(html).replace(/<[^>]+>/g, ''), /3\svertices[^]*A/);
});

test('a wrapper macro around a section with an underscore in its label stays text', () => {
  const out = plain(docOf('\\newcommand{\\rev}[1]{#1}', '\\rev{\\section{Related}\\label{sec:a_b}} \\rev{see Section~\\ref{sec:a_b}}.'));
  assert.match(out.html, /<h2[^>]*>[^]*Related/);
  assert.doesNotMatch(out.html, /\[I:\\section/);
  assert.match(text(out.html), /see Section\s*1/);
});

test('a macro whose body is a display \\[…\\] stays a display when its argument is maths', () => {
  const { html } = strictKatex(docOf('\\newcommand{\\showrule}[1]{\\[#1\\]}', 'Rules: {\\showrule{\\frac{a}{b}}} and \\showrule{c}.'));
  assert.deepEqual(katexErrors(html), []);
  assert.equal((html.match(/katex-display/g) || []).length, 2);
});

test('a paper\'s own test for an empty argument picks its branch in formulas', () => {
  const { html } = strictKatex(docOf(String.raw`\long\def\@first#1#2{#1}
\long\def\@second#1#2{#2}
\long\def\ifblank#1{\expandafter\ifx\@car#1@\@nil @\@empty
  \expandafter\@first\else\expandafter\@second\fi}
\newcommand{\opt}[1]{\ifblank{#1}{\varnothing}{\{#1\}}}`, String.raw`$\opt{} \ne \opt{x}$ and $\texorpdfstring{\alpha}{alpha}$`));
  assert.deepEqual(katexErrors(html), []);
  const t = visible(html).replace(/<[^>]+>/g, '');
  assert.match(t, /∅/);
  assert.match(t, /\{x\}/);
  assert.doesNotMatch(t, /alpha/);
});

test('\\raisebox in running text moves its box instead of printing the length', () => {
  const out = plain(docOf('', 'A \\raisebox{2pt}{up} B \\raisebox{-.5\\height}{mid} C \\raisebox{1ex}[0pt][0pt]{z}.'));
  assert.doesNotMatch(text(out.html), /2pt|height|0pt/);
  assert.match(out.html, /top:-2pt">up/);
  assert.match(out.html, /vertical-align:middle">mid/);
  assert.match(out.html, /top:-1ex">z/);
});

test('xparse test tokens such as t! are kept, not read as modifiers', () => {
  const { html } = strictKatex(docOf(String.raw`\usepackage{xparse}
\NewDocumentCommand{\markx}{t!m}{\IfBooleanTF{#1}{YES}{NO}:#2}
\NewDocumentCommand{\plus}{+t+ m}{\IfBooleanTF{#1}{P}{Q}#2}`, String.raw`A \markx!{hit} B \markx{miss} C $\markx!{in}$ \plus+{y}`));
  assert.deepEqual(katexErrors(html), []);
  const t = visible(html).replace(/<[^>]+>/g, '');
  assert.match(t, /YES:hit/);
  assert.match(t, /NO:miss/);
  assert.match(t, /YES:in/);
  assert.match(t, /Py/);
  assert.doesNotMatch(t, /!/);
});

test('siunitx \\unit options are not printed as a value; units \\unit[10] and physics \\qty still work', () => {
  const si = strictKatex(docOf('\\usepackage{siunitx}', 'A \\unit[per-mode=symbol]{\\metre\\per\\second} $\\unit[per-mode=symbol]{\\metre\\per\\second}$ \\qty{3}{\\metre} $\\qty{4}{\\second}$'));
  assert.deepEqual(katexErrors(si.html), []);
  const t = visible(si.html).replace(/<[^>]+>/g, '');
  assert.doesNotMatch(t, /per|mode|symbol/);
  assert.match(t, /3\s*m/);
  assert.match(t, /4\s*s/);
  const old = strictKatex(docOf('\\usepackage{units,physics}', '\\unit[10]{Oe} and $\\qty(x)$'));
  assert.deepEqual(katexErrors(old.html), []);
  const u = visible(old.html).replace(/<[^>]+>/g, '');
  assert.match(u, /10\s*Oe/);
  assert.match(u, /\(x\)/);
});

test('\\ytableaushort splits rows only at top-level commas', () => {
  const { html } = strictKatex(docOf('\\usepackage{ytableau}', String.raw`$\ytableaushort{{a,b}c,d}$`));
  assert.deepEqual(katexErrors(html), []);
  const [pic] = [...html.matchAll(/data-tikz="([^"]+)"/g)].map((m) => JSON.parse(m[1].replace(/&quot;/g, '"')));
  assert.equal(pic.nodes.length, 3);
  const rows = new Map();
  for (const n of pic.nodes) rows.set(n.at[1].toFixed(3), (rows.get(n.at[1].toFixed(3)) || 0) + 1);
  assert.deepEqual([...rows.values()].sort(), [1, 2]);
  assert.match(html, /a,b/);
});

test('xparse delimiters that are control sequences are read whole, in text and in formulas', () => {
  const { html } = strictKatex(docOf(String.raw`\usepackage{xparse}
\NewDocumentCommand{\grab}{r\langle\rangle m}{A#1B#2C}
\NewDocumentCommand{\pick}{d() m}{\IfNoValueTF{#1}{N}{V#1}:#2}`, String.raw`T: \grab\langle x\rangle{y} and \pick(u){w} \pick{z}. M: $\grab\langle p\rangle{q}$`));
  assert.deepEqual(katexErrors(html), []);
  const t = visible(html).replace(/<[^>]+>/g, '');
  assert.match(t, /T: AxByC/);
  assert.match(t, /Vu:w N:z/);
  assert.match(t, /M: ApBqC/);
  assert.doesNotMatch(t, /NoValue|⟨|⟩/);
});

test('a control-word argument stays separate from letters after it in the body', () => {
  const { html } = strictKatex(docOf(String.raw`\usepackage{xparse}
\newcommand{\short}{Z}
\NewDocumentCommand{\testword}{O{q}m}{#2suffix (#1)}
\newcommand{\plainword}[1]{#1tail}`, String.raw`P: \testword{\short} and \plainword{\short}. M: $\testword{\short}$`));
  assert.deepEqual(katexErrors(html), []);
  const t = visible(html).replace(/<[^>]+>/g, '');
  assert.match(t, /P: Zsuffix \(q\) and Ztail\./);
  assert.match(t, /M: Zsuffix\s*\(q\)/);
});

test('plain TeX \\halign and \\ialign in a macro stack their rows in a formula', () => {
  const { html } = strictKatex(docOf('', String.raw`\newcommand{\ringT}{\mathrel{\vbox{\offinterlineskip\ialign{%
    \hfil##\hfil\cr
    $\scriptscriptstyle\circ$\cr
    \noalign{\kern0.1ex}
    $T$\cr}}}}
\def\multi#1{\vbox{\baselineskip=0pt\halign{\hfil$\scriptstyle##$\hfil\cr#1\crcr}}}
$a \ringT b$ and $\prod_{\multi{S\subset A\cr S\neq T}} x$`));
  assert.deepEqual(katexErrors(html), []);
  assert.match(html, /∘/);
});

test('a package that builds environment names does not redefine \\end in formulas', () => {
  const { html } = strictKatex(docOf(String.raw`\makeatletter
\long\def\@mkenv#1#2{\expandafter\long\expandafter\def\csname end#1\endcsname{#2}}
\@mkenv{thing}{}
\makeatother`, String.raw`$\begin{array}{c} a \end{array}$`));
  assert.deepEqual(katexErrors(html), []);
});

test('acronym, complexity and etoolbox toggles in text and in formulas', () => {
  const { html } = strictKatex(docOf(String.raw`\usepackage{acronym}\usepackage{complexity}\usepackage{etoolbox}
\newtoggle{long}\toggletrue{long}
\newclass{\NEWC}{NEWC}
\newfunc{\cost}{cost}`, String.raw`\acrodef{XYZ}{Example Yearly Zone}
T: \ac{XYZ}, \acl{XYZ}, \acf{XYZ}, \acp{XYZ}, \iftoggle{long}{yes}{no}.
M: $L_{\ac{XYZ}}$, $\SPACE(n) \subseteq \PSPACE \subseteq \NEWC$, $\cost(m)$, $x = \iftoggle{long}{a}{b}$`));
  assert.deepEqual(katexErrors(html), []);
  const t = visible(html).replace(/<[^>]+>/g, '');
  assert.match(t, /T: XYZ, Example Yearly Zone, Example Yearly Zone \(XYZ\), XYZs, yes\./);
  assert.doesNotMatch(t, /no\.|Example Yearly ZoneExample/);
  assert.match(t, /x=a/);
  assert.match(html, /\\mathsf\{NEWC\}|NEWC/);
});

test('acronyms defined through a macro', () => {
  const { html } = strictKatex(docOf(String.raw`\usepackage{acronym}\newcommand{\defac}[2]{\acrodef{#1}{#2}}`,
    String.raw`\iffalse\acrodef{CPU}{disabled expansion}\fi\defac{CPU}{central processing unit}\acl{CPU} and $\ac{CPU}$`));
  assert.match(visible(html).replace(/<[^>]+>/g, ''), /central processing unit and/);
});

test('acronyms and toggles in notation snippets and live redraws', () => {
  const doc = docOf(String.raw`\usepackage{acronym}\usepackage{etoolbox}
\newtoggle{long}\toggletrue{long}`, String.raw`\acrodef{XYZ}{Example Yearly Zone}
$L_{\ac{XYZ}}$`);
  const { defs } = strictKatex(doc);
  const texs = [String.raw`L_{\ac{XYZ}}`, String.raw`\iftoggle{long}{a}{b}`];
  const [ac, tg] = TeXglass.renderSnippets(JSON.parse(JSON.stringify(defs)), texs, { renderMath: renderKaTeX });
  assert.deepEqual(katexErrors(ac), []);
  assert.match(ac, /XYZ/);
  assert.match(tg, />a</);
  // a live redraw replays the preamble, toggles included
  const live = TeXglass.renderLive(doc, { tex: texs[1] }, {}, { renderMath: renderKaTeX });
  assert.match(live, />a</);
  assert.match(TeXglass.renderLive(doc, { tex: texs[0] }, {}, { renderMath: renderKaTeX }), /XYZ/);
});

test('mhchem \\ce formulas in text and in formulas', () => {
  const { html } = strictKatex(docOf('\\usepackage{mhchem}', String.raw`Water \ce{H2O}, \ce{SO4^2-}, \ce{Se$_{0.3}$}, \ce{2H2 + O2 -> 2H2O}; $V_{\ce{O}}$.`));
  assert.deepEqual(katexErrors(html), []);
  const { html: m } = plain(String.raw`\ce{H2O} and \ce{(SO4)3}`);
  assert.match(m, /\\mathrm\{H\}_\{2\}\\mathrm\{O\}/);
  assert.match(m, /\)_\{3\}/);
  // charges: a sign stuck to a species; spaced + and arrows stay
  const { html: ions } = plain(String.raw`\ce{Na+ + Cl- -> NaCl} \ce{NH4+}`);
  assert.match(ions, /\\mathrm\{Na\}\^\{\+\}\\ \+\\ \\mathrm\{Cl\}\^\{\\text\{-\}\}\\ \\rightarrow/);
  assert.match(ions, /_\{4\}\^\{\+\}/);
  const { html: braced } = plain(String.raw`\ce{Fe^{3+}}`);
  assert.match(braced, /\^\{3\+\}/);
});

test('etoolbox: \\nottoggle in formulas, toggle branches with paragraphs', () => {
  const { html } = strictKatex(docOf(String.raw`\usepackage{etoolbox}\newtoggle{show}\toggletrue{show}`,
    String.raw`$x = \nottoggle{show}{a}{b}$

\iftoggle{show}{First paragraph.

Second paragraph.}{Hidden.}`));
  assert.deepEqual(katexErrors(html), []);
  const t = visible(html);
  assert.match(t.replace(/<[^>]+>/g, ''), /x=b/);
  assert.match(t, /<p>First paragraph\.<\/p>\s*<p>Second paragraph\.<\/p>/);
  assert.doesNotMatch(t, /Hidden/);
});

test('small plain TeX and package pieces in formulas', () => {
  const { html } = strictKatex(docOf(String.raw`\newcommand{\RomanCaps}[1]{\MakeUppercase{\romannumeral #1}}
\def\bigsp{\hskip .5truein}`, String.raw`$t_{\RomanCaps{2}}$, $X \dasharrow Y$, $h^\cal N$, $a\footnotemark b$, $a\bigsp b$, $\lstinline{x_1} = \lstinline|y^2|$`));
  assert.deepEqual(katexErrors(html), []);
  assert.match(visible(html), />II</);
});

test('a diagram\'s \\tag with $…$ in it', () => {
  const { html } = plain(String.raw`\begin{equation}\begin{tikzcd} A \arrow[r] & B \end{tikzcd}\tag{$\alpha$1}\end{equation}`);
  assert.match(html, /\[I:\\text\{\(\$\\alpha\$1\)\}\]/);
});

test('dashboard round: text boxes, links and font switches inside formulas', () => {
  const { html } = strictKatex(docOf(String.raw`\usepackage{minibox}
\newcommand{\why}[2]{\underset{\mathclap{\minibox[c]{$\uparrow$\\ \fbox{\footnotesize #2}}}}{#1}}
\newcommand{\tagref}[1]{\cite[Tag~\href{https://example.org/tag/#1}{#1}]{book}}`,
  String.raw`\[ a \why{=}{by $x>0$} b \why{\cong}{see \tagref{01AB}} c \]
$\textsuperscript{$n$}x$, $x \itshape y \bfseries z \ttfamily w$, $\minibox[frame]{one}$,
$\href{https://example.org}{x^2} + \href{https://example.org}{\mathbb{Z}}$`));
  assert.deepEqual(katexErrors(html), []);
  assert.doesNotMatch(html, /cc0000/);
  assert.match(visible(html), /01AB/);
});

test('dashboard round: a \\bf in a link label stays inside it, and a paper\'s own \\Cdots wins', () => {
  const { html } = strictKatex(docOf(String.raw`\newcommand{\Cdots}[1]{C_{#1}}`,
  String.raw`$\text{before \href{https://example.org}{\bf bold} after}$ and $\Cdots{x}$,
$\text{spin\textsuperscript{c}}$, $\minibox{a\textsuperscript{2}\\ b\textsubscript{0}}$,
$\text{label: \minibox{first\\second}}$, $\minibox{x \minibox{y\\z}\\ w}$`));
  assert.deepEqual(katexErrors(html), []);
  assert.match(html, /<mtext mathvariant="bold">bold<\/mtext><mtext>[ \u00a0]after<\/mtext>/);
  assert.match(html, /<msub><mi>C<\/mi><mi>x<\/mi><\/msub>/);
  assert.doesNotMatch(html, /⋯/);
});

test('dashboard round: a \\relax that opens a macro, and two-token KaTeX symbols as scripts', () => {
  const { html } = strictKatex(docOf(String.raw`\newcommand{\Grp}{\mathrm{Grp}}
\newcommand{\Grpk}{\relax\ifmmode{\Grp^k}\else Grp\textsuperscript{$k$}\fi}
\def\Bigand{\displaystyle \mathop \bigwedge}`,
  String.raw`$V^\Grpk_n$, $u_{W^\Grpk}$, $x^\imath + y_\jmath$, $v\mathbin\lrcorner w$, $\Bigand_{i} A_i$, and \Grpk{} in text.`));
  assert.deepEqual(katexErrors(html), []);
  assert.match(html, /and Grp<sup>/);
});

test('dashboard round: commands defined in a loop with \\forcsvlist and \\csname', () => {
  const { html } = strictKatex(docOf(String.raw`\usepackage{etoolbox}
\newcommand{\Alphabets}[1]{\expandafter\newcommand\csname c#1\endcsname{\mathcal{#1}}%
  \expandafter\newcommand\csname b#1\endcsname{\mathbb{#1}}}
\forcsvlist{\Alphabets}{A,B,Q}`, String.raw`$\cA \cB \bQ$`));
  assert.deepEqual(katexErrors(html), []);
  assert.doesNotMatch(html, /cc0000/);
  assert.match(html, /mathcal/);
  assert.match(html, /mathbb/);
});

test('dashboard round: maths alphabets declared from fonts', () => {
  const { html } = strictKatex(docOf(String.raw`\makeatletter
\DeclareSymbolFontAlphabet{\math@bb}{AMSb}
\def\Ff{\math@bb{F}}
\makeatother
\DeclareMathAlphabet{\mathpzc}{OT1}{pzc}{m}{it}
\DeclareMathAlphabet{\mathcal}{OMS}{cmsy}{m}{n}`, String.raw`$\Ff_q \mathpzc{C} \mathcal{D}$`));
  assert.deepEqual(katexErrors(html), []);
  assert.match(html, /mord mathbb/);
  assert.match(html, /mord mathscr/);
  assert.match(html, /mord mathcal/);
});

test('dashboard round: package symbols and environments KaTeX lacks', () => {
  const { html } = strictKatex(docOf('', String.raw`$\dddot x + \Vec{v} + \Hat{a} + \Sha(E) + a \sslash b + \hrectangle$,
$\mathsmaller{x} \mathpzc{A} \mathbbold{1} \bbbr \faktor{G}{H} \tensor[^a]{T}{_b^c} \tensor{R}{_a^b_c^{de}} \tensor[_i^j_k]{\Gamma}{^\mu} \leftindex^a_b{X}$,
$I \trianglelefteqslant G$, $A \lhook\joinrel\xrightarrow{f} B$, $\underbracket[1pt]{ab}$, $\mathmakebox[2em][l]{x}$,
$\reflectbox{$\ddots$}$, $\textcolor{rgb,255:red,0;green,14;blue,204}{x}$, $\bigboxplus_i A_i$
\[ \begin{array}{cc}\toprule a & b \\ \midrule c & d \\ \cmidrule(lr){1-2} e & f \\ \bottomrule\end{array} \]
\[ P = \det\left( {\begin{array}{*{3}{c}} a & b & c \end{array}} \right) \]
\[ M = \begin{pNiceMatrix}[margin] a & \Cdots & b \\ \Vdots & \Ddots & c \end{pNiceMatrix},\quad
\begin{bNiceArray}{cc}[first-row] x & y \\ 1 & 2 \end{bNiceArray},\quad
\begin{pNiceArray}{*{2}{c}@{}p{2cm}} a & b & c \end{pNiceArray} \]
\[ a = \begin{multlined}[t][.7\linewidth] b + c \\ + d \end{multlined} \]
\[ \begin{CD} 0 @>>> E^\hbar@>>> F \end{CD} \]
\[ \begin{centering} x = y \end{centering} \]
\[ \xymatrix{ \txt{two\\ lines} \ar[r] & \txt<5em>{one} } \]`));
  assert.deepEqual(katexErrors(html), []);
  assert.doesNotMatch(html, /cc0000/);
  assert.match(html, /color:#000ecc/);
});

test('dashboard round: \\ooalign layers inside \\hbox in a formula', () => {
  const { html } = strictKatex(docOf(String.raw`\def\indep{\mathrel{\raise0.2ex\hbox{\ooalign{\hidewidth$\vert$\hidewidth\cr\raise-0.9ex\hbox{$\smile$}}}}}
\newcommand{\indepover}[1][]{\mathrel{\mathop{\vcenter{\hbox{\oalign{\noalign{\kern-.3ex}\hfil$\vert$\hfil\cr
  \noalign{\kern-.7ex}$\smile$\cr\noalign{\kern-.3ex}}}}}\displaylimits_{#1}}}`,
    String.raw`$A \indep_C B$ and $A \indepover[C] B$`));
  assert.deepEqual(katexErrors(html), []);
  assert.doesNotMatch(html, /cc0000/);
});

test('dashboard round: a comment after a command keeps the next line apart', () => {
  const { html } = plain(String.raw`\def\be{\begin{equation}}\def\ee{\end{equation}}
\begin{document}
\be x = 1\ee%
is a line.
\end{document}`);
  assert.match(text(html), /is a line\./);
  assert.match(html, /\[D:x = 1\]|x = 1/);
});

test('a comment after a \\\\ line break still joins the next line\'s word', () => {
  const { html } = plain(String.raw`\begin{document}
\begin{tabular}{l}top\\some%
thing\end{tabular}
\end{document}`);
  assert.match(text(html), /something/);
});

test('dashboard round: \\tikz statements without braces in formulas, from a macro', () => {
  const { html } = strictKatex(docOf(String.raw`\usepackage{tikz}
\newcommand{\arrowlen}{2em}
\newcommand{\tk}{\tikz[baseline]}
\def\longto{\;\tk\draw[->] (0,0.5ex) -- (\arrowlen,0.5ex);\;}`, String.raw`$A \longto B$ and $\tikz\draw (0,0) circle (1pt);$`));
  assert.deepEqual(katexErrors(html), []);
  assert.doesNotMatch(html, /cc0000/);
  assert.equal((html.match(/tg-tree/g) || []).length, 2);
});

test('dashboard round: symbols built from box sizes, list loops, etoolbox tests and arrays in text boxes', () => {
  const { html } = strictKatex(docOf(String.raw`\makeatletter
\def\vint{\mathop{\mathchoice{\setbox0\hbox{$\displaystyle\intop$}\kern 0.22\wd0\vcenter{\hrule width 0.6\wd0}\kern -0.82\wd0}{\setbox0\hbox{$\textstyle\intop$}\kern 0.2\wd0\vcenter{\hrule width 0.6\wd0}\kern -0.8\wd0}{}{}}\!\int}
\def\Ind{\setbox0=\hbox{$x$}\kern\wd0\hbox to 0pt{\hss$\mid$\hss}\lower.9\ht0\hbox to 0pt{\hss$\smile$\hss}\kern\wd0}
\def\Notind{\setbox0=\hbox{$x$}\kern\wd0\hbox to 0pt{\mathchardef\nn=12854\hss$\nn$\kern1.4\wd0\hss}\hbox to0pt{\hss$\mid$\hss}\lower.9\ht0 \hbox to 0pt{\hss$\smile$\hss}\kern\wd0}
\def\ind{\mathop{\mathpalette\Ind{}}}
\def\nind{\mathop{\mathpalette\Notind{}}}
\newcommand{\dd}[1]{\@for\@tok:={#1}\do{\partial_{\@tok}}}
\newcommand{\letters}[1]{\@tfor\@c:=#1\do{[\@c]}}
\newcommand{\Int}[2][]{\mathsf{int}\ifblank{#1}{}{_{#1}}(#2)}
\newcommand{\pw}[1]{\ifnum\pdfstrcmp{#1}{1}=0 \else^{#1}\fi}
\def\one{1}
\DeclareRobustCommand*{\RaiseByDepth}{\raisebox{\depth}}
\newcommand{\tinymat}[1]{\text{{\tiny\ensuremath
    {\begin{pmatrix}#1\end{pmatrix}}}}}
\newcommand{\asterism}{\smash{\raisebox{-.5ex}{\setlength{\tabcolsep}{.5pt}\begin{tabular}{@{}cc@{}}\multicolumn2c*\\[-1.7ex]*&*\end{tabular}}}}
\makeatother`, String.raw`$\vint_B u$, $a \ind_C b$, $a \nind b$, $\dd{x,y}$, $\letters{ab}$, $\Int{A}$, $\Int[\tau]{A}$,
$x\pw{1} y\pw{2}$, $z\pw{\one}w$, $\ifstrequal{a}{ a}{SAME}{DIFF}\ifstrequal{a}{a}{SAME}{DIFF}$, $\RaiseByDepth{Q}$, $\left\{ x \left| \text{\begin{array}{c}a\\b\end{array}} \right.\right\}$,
\[ x \tag{\asterism} \] $g=\tinymat{1&0\\0&1}$`));
  assert.deepEqual(katexErrors(html), []);
  assert.doesNotMatch(html, /cc0000/);
  const t = text(html);
  assert.match(t, /∂x∂y/);
  assert.match(t, /\[a\]\[b\]/);
  assert.match(t, /int\(A\)/);
  assert.match(t, /intτ\(A\)/);
  assert.match(t, /xy2/);
  assert.doesNotMatch(t, /x1y2/);
  assert.match(t, /zw/);
  assert.doesNotMatch(t, /z1w/);
  assert.match(t, /DIFFSAME/);
});

test('dashboard round: a command that leads back to itself through another keeps KaTeX\'s own', () => {
  const { html } = strictKatex(docOf(String.raw`\makeatletter
\DeclareSymbolFontAlphabet{\math@bb}{AMSb}
\AtBeginDocument{\protected\def\mathbb{\math@bb}}
\def\FF{{\mathbb{F}}}
\def\foo{\chooseone{\bar}{x}}\def\chooseone#1#2{#2}\def\bar{\foo}
\makeatother`, String.raw`$\FF_q$ and $\mathbb{R}$, $\foo$`));
  assert.deepEqual(katexErrors(html), []);
  assert.match(html, /mathbb/);
});

test('diagbox: a table corner with a diagonal, in text and in arrays', () => {
  const { html } = strictKatex(docOf(String.raw`\usepackage{diagbox}`, String.raw`\begin{tabular}{c|cc}\diagbox{$n$}{$g$} & 0 & 1\\ 1 & a & b\end{tabular}
$\begin{array}{c|c}\hbox{\diagbox{$s_2$}{$s_1$}} & 0\end{array}$ $\diagbox{LL}{MID}{UR}$`));
  assert.deepEqual(katexErrors(html), []);
  assert.doesNotMatch(html, /cc0000/);
  assert.match(html, /class="diagbox"><span class="diagbox-ur">/);
  assert.match(html, /╲/);
  for (const w of ['LL', 'MID', 'UR']) assert.match(html.replace(/<annotation[^]*?<\/annotation>/g, ''), new RegExp(`>${w}<`));
});

test('includegraphics with both width and height stretches to that box unless keepaspectratio', () => {
  const img = (o) => TeXglass.render(`\\documentclass{article}\\begin{document}\\includegraphics[${o}]{a.png}\\end{document}`, { resolveImage: (f) => 'x/' + f }).html.match(/<img[^>]*>/)[0];
  assert.match(img('width=6cm,height=3cm'), /style="width:17\.072em;height:8\.536em"/);
  assert.match(img('height=3cm,width=6cm,keepaspectratio'), /style="height:8\.536em"/);
  assert.match(img('width=6cm,height=3cm,keepaspectratio=false'), /style="width:17\.072em;height:8\.536em"/);
  assert.match(img('width=6cm'), /style="width:17\.072em"/);
});
