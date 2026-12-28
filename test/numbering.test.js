'use strict';
// Section, theorem, equation, figure and footnote numbers as pdflatex gives them.
// Every expected number below was read from the .aux file of the same source
// compiled with pdflatex (TeX Live 2023), so TeXglass and the PDF agree.
const test = require('node:test');
const assert = require('node:assert');
const TeXglass = require('../src/texglass.js');

const render = (src) => TeXglass.render(src, { renderMath: (t, d) => `[${d ? 'D' : 'I'}:${t.trim()}]` });
/** The number each \label gives, as \ref prints it. */
function nums(src) {
  const out = {};
  for (const [k, v] of Object.entries(render(src).labels)) out[k] = String(v.num);
  return out;
}
function expect(src, want) {
  const got = nums(src);
  for (const [k, v] of Object.entries(want)) assert.strictEqual(got[k], v, `\\ref{${k}}`);
}

test('subequations: one number for the group, rows 2a, 2b', () => {
  expect(String.raw`\documentclass{article}\usepackage{amsmath}\begin{document}
\begin{equation}x\label{e1}\end{equation}
\begin{subequations}\label{sub}\begin{align}a\label{suba}\\b\label{subb}\end{align}
\begin{equation}c\label{subc}\end{equation}\end{subequations}
\begin{equation}y\label{e3}\end{equation}\end{document}`,
  { e1: '1', sub: '2', suba: '2a', subb: '2b', subc: '2c', e3: '3' });
});

test('a \\label after an unnumbered heading gives the number before it', () => {
  expect(String.raw`\documentclass{article}\begin{document}
\section{One}\subsection{A}\subsubsection{B}\label{sss}\paragraph{P}\label{par}
\section*{Star}\label{star}\end{document}`,
  { sss: '1.1.1', par: '1.1.1', star: '1.1.1' });
});

test('secnumdepth, \\counterwithin and \\counterwithout', () => {
  expect(String.raw`\documentclass{article}\usepackage{amsmath,amsthm}
\setcounter{secnumdepth}{1}\newtheorem{theorem}{Theorem}[subsection]\counterwithin{equation}{section}
\begin{document}\section{One}\label{s1}\subsection{Unnumbered}\label{ss1}
\begin{theorem}\label{t1}x\end{theorem}\begin{equation}a\label{e1}\end{equation}
\section{Two}\counterwithout{equation}{section}\begin{equation}a\label{e2}\end{equation}\end{document}`,
  { s1: '1', ss1: '1', t1: '1.0.1', e1: '1.1', e2: '1' });
});

test('\\@addtoreset resets a counter without changing how it looks; shared equation counter', () => {
  expect(String.raw`\documentclass{article}\usepackage{amsmath,amsthm}
\makeatletter\@addtoreset{equation}{section}\makeatother
\renewcommand{\theequation}{\thesection.\arabic{equation}}
\newtheorem{thm}[equation]{Theorem}\renewcommand{\thesection}{\Roman{section}}
\newcounter{foo}[section]
\begin{document}\setcounter{section}{2}\section{Three}\label{s3}
\begin{equation}a\label{e31}\end{equation}\begin{thm}\label{t32}x\end{thm}\refstepcounter{foo}\label{foo1}
\section{Four}\begin{thm}\label{t41}x\end{thm}\refstepcounter{foo}\label{foo2}\end{document}`,
  { s3: 'III', e31: 'III.1', t32: 'III.2', t41: 'IV.1', foo1: '1', foo2: '1' });
});

test('book classes: \\frontmatter, \\mainmatter, \\backmatter; equations before the first chapter', () => {
  expect(String.raw`\documentclass{book}\usepackage{amsmath}\begin{document}
\frontmatter\chapter{Preface}\begin{equation}a\label{epre}\end{equation}
\mainmatter\chapter{One}\label{c1}\section{S}\label{c1s1}\subsection{SS}\subsubsection{SSS}\label{sss}
\begin{equation}a\label{e11}\end{equation}
\appendix\chapter{App}\label{cA}\begin{equation}a\label{eA1}\end{equation}
\backmatter\chapter{Index}\label{back}\end{document}`,
  { epre: '1', c1: '1', c1s1: '1.1', sss: '1.1.1', e11: '1.1', cA: 'A', eA1: 'A.1', back: 'A' });
});

test('amsbook and memoir number as their classes do', () => {
  expect(String.raw`\documentclass{amsbook}\begin{document}
\chapter{One}\section{S}\label{s11}\subsection{SS}\label{ss111}\begin{equation}a\label{e11}\end{equation}
\chapter{Two}\begin{equation}a\label{e21}\end{equation}\end{document}`,
  { s11: '1', ss111: '1.1', e11: '1', e21: '2' });
  expect(String.raw`\documentclass{memoir}\begin{document}
\chapter{One}\section{S}\label{s11}\subsection{SS}\label{ss111}\end{document}`,
  { s11: '1.1', ss111: '1.1' });
});

test('footnotes: a \\label gives the note number; reports start again in each chapter', () => {
  expect(String.raw`\documentclass{report}\begin{document}
x\footnote{a\label{fn1}}\chapter{One}x\footnote{a\label{fn2}}y\footnote{b\label{fn3}}
\chapter{Two}x\footnote{a\label{fn4}}\end{document}`,
  { fn1: '1', fn2: '1', fn3: '2', fn4: '1' });
});

test('\\ref to a \\tag written in TeX draws it', () => {
  const { html } = render(String.raw`\begin{align}a\tag{$\ast$}\label{a}\end{align}\ref{a}`);
  assert.match(html, /data-label="a"[^>]*><span class="math math-inline" data-tex="\\ast">\[I:\\ast\]<\/span><\/a>/);
});

test('\\intertext in the middle of a row ends the row', () => {
  expect(String.raw`\begin{align}a\notag\\b\label{r1}\intertext{text}c\label{r2}\end{align}`, { r1: '1', r2: '2' });
});

test('thmtools \\declaretheorem', () => {
  expect(String.raw`\documentclass{amsart}\usepackage{amsthm,thmtools}
\declaretheorem[numberwithin=section]{theorem}\declaretheorem[sibling=theorem]{lemma}
\declaretheorem[numbered=no,name=Claim]{claim}\declaretheorem[style=definition]{example}
\begin{document}\begin{theorem}\label{t01}x\end{theorem}\section{One}
\begin{theorem}\label{t11}x\end{theorem}\begin{lemma}\label{l12}x\end{lemma}
\begin{claim}\label{cl}x\end{claim}\begin{example}\label{ex1}x\end{example}\end{document}`,
  { t01: '0.1', t11: '1.1', l12: '1.2', cl: '', ex1: '1' });
});

test('subcaption panels are 1a, 1b; the figure is 1', () => {
  const src = String.raw`\documentclass{article}\usepackage{subcaption}\begin{document}
\begin{figure}\begin{subfigure}{.4\textwidth}\caption{a}\label{sfa}\end{subfigure}
\begin{subfigure}{.4\textwidth}\caption{b}\label{sfb}\end{subfigure}\caption{Both}\label{fig}\end{figure}
\begin{figure}\caption{Next}\label{fig2}\end{figure}\end{document}`;
  expect(src, { sfa: '1a', sfb: '1b', fig: '1', fig2: '2' });
  assert.match(render(src).html, /<span class="caption-head">\(a\)<\/span>/);
});

test('REVTeX: sections I, A, 1; appendix equations A1; tables I; PRL has no section numbers', () => {
  const body = String.raw`\usepackage{amsmath}\begin{document}
\section{Intro}\label{s1}\begin{equation}a\label{e1}\end{equation}\subsection{Sub}\label{ss1}\subsubsection{SS}\label{sss1}
\section{Two}\label{s2}\begin{table}\caption{x}\label{tb1}\end{table}
\appendix\section{App}\label{sA}\begin{equation}a\label{eA1}\end{equation}\subsection{S}\label{ssA}
\section{App two}\begin{equation}a\label{eB1}\end{equation}\end{document}`;
  expect(String.raw`\documentclass[aps,pra]{revtex4-2}` + body, {
    s1: 'I', e1: '1', ss1: 'I\u2009A', sss1: 'I\u2009A\u20091', s2: 'II', tb1: 'I', sA: 'A', eA1: 'A1', ssA: 'A\u20091', eB1: 'B1',
  });
  const prl = nums(String.raw`\documentclass[aps,prl]{revtex4-2}` + body);
  assert.strictEqual(prl.s1, '');
  assert.strictEqual(prl.eA1, '2');
  assert.match(render(String.raw`\documentclass[aps,pra]{revtex4-2}` + body).html, /<span class="secnum">Appendix A<\/span>/);
});

test('LNCS counts each theorem-like environment on its own', () => {
  expect(String.raw`\documentclass{llncs}\begin{document}\section{Intro}
\begin{theorem}\label{t1}x\end{theorem}\begin{lemma}\label{l1}x\end{lemma}\begin{lemma}\label{l2}x\end{lemma}
\subsection{S}\subsubsection{SS}\label{sss}\end{document}`, { t1: '1', l1: '1', l2: '2', sss: '1.1' });
  expect(String.raw`\documentclass[envcountsame]{llncs}\begin{document}
\begin{theorem}\label{t1}x\end{theorem}\begin{lemma}\label{l1}x\end{lemma}\end{document}`, { t1: '1', l1: '2' });
});

test('elsarticle appendices: "Appendix A", equations A.1', () => {
  expect(String.raw`\documentclass{elsarticle}\usepackage{amsmath}\begin{document}
\section{Intro}\begin{equation}a\label{e1}\end{equation}\appendix\section{App}\label{sA}
\begin{equation}a\label{eA1}\end{equation}\end{document}`, { e1: '1', sA: 'Appendix A', eA1: 'A.1' });
});

test('amsart appendix headings read "Appendix A"', () => {
  const { html } = render(String.raw`\documentclass{amsart}\begin{document}\section{One}\appendix\section{Proofs}\end{document}`);
  assert.match(html, /<span class="secnum">Appendix A<\/span>Proofs/);
  assert.match(html, /<span class="secnum">1<\/span>One/);
});

test('a \\label in an unnumbered display or starred theorem gives the number around it', () => {
  expect(String.raw`\documentclass{article}\usepackage{amsmath,amsthm}
\newtheorem{theorem}{Theorem}[section]\newtheorem*{main}{Main}\begin{document}\section{One}
\begin{equation*}x\label{star}\end{equation*}\[w\label{brk}\]
\begin{theorem}\label{t1}x\begin{equation*}z\label{inthm}\end{equation*}\end{theorem}
\begin{main}\label{m}x\end{main}\end{document}`, { star: '1', brk: '1', t1: '1.1', inthm: '1.1', m: '1' });
  // Go to by label must not look for an equation numbered 1
  assert.doesNotMatch(render(String.raw`\section{A}\[w\label{brk}\]\ref{brk}`).html, /data-num=/);
});

test('a \\label on a \\nonumber row goes to the next numbered row', () => {
  expect(String.raw`\begin{equation}x\label{e1}\end{equation}
\begin{align}\label{a}a\notag\\b\\c\notag\end{align}
\begin{eqnarray}\label{b}a&=&b\nonumber\\&=&c\end{eqnarray}`, { e1: '1', a: '2', b: '3' });
});

test('caption package figurewithin=section', () => {
  expect(String.raw`\documentclass{article}\usepackage{caption}\captionsetup[figure]{figurewithin=section}
\begin{document}\section{A}\begin{figure}\caption{x}\label{f1}\end{figure}
\section{B}\begin{figure}\caption{x}\label{f2}\end{figure}\begin{table}\caption{x}\label{t1}\end{table}\end{document}`,
  { f1: '1.1', f2: '2.1', t1: '1' });
});

test('thmtools restatable: \\name* shows it again with the same number, \\name numbers it again', () => {
  const src = String.raw`\documentclass{article}\usepackage{amsthm,thmtools}
\newtheorem{theorem}{Theorem}[section]\newtheorem{proposition}[theorem]{Proposition}
\begin{document}\section{A}\begin{theorem}\label{t1}x\end{theorem}
\begin{restatable}{proposition}{cycles}\label{p2}Cycles.\end{restatable}
\begin{theorem}\label{t3}x\end{theorem}\cycles*\begin{theorem}\label{t4}x\end{theorem}\end{document}`;
  expect(src, { t1: '1.1', p2: '1.2', t3: '1.3', t4: '1.4' });
  const html = render(src).html;
  assert.strictEqual((html.match(/Proposition 1\.2/g) || []).length, 2);
  expect(src.replace('\\cycles*', '\\cycles'), { p2: '1.4', t4: '1.5' });
});

test('\\counterwithin and \\counterwithout keep the look and the resets apart, as the LaTeX kernel does', () => {
  expect(String.raw`\documentclass{article}\usepackage{amsmath}\newcounter{aaa}\newcounter{bbb}
\begin{document}\section{One}\counterwithin[\Alph]{equation}{section}
\begin{equation}x\label{r1}\end{equation}
\renewcommand{\theequation}{X\arabic{equation}}\counterwithout[\Roman]{equation}{section}
\begin{equation}x\label{r2}\end{equation}
\counterwithout{equation}{section}\counterwithin{equation}{aaa}\counterwithin{equation}{bbb}
\stepcounter{bbb}\begin{equation}x\label{r3}\end{equation}
\stepcounter{aaa}\begin{equation}x\label{r4}\end{equation}
\counterwithin*{figure}{section}\section{Two}\begin{figure}\caption{a}\label{f1}\end{figure}
\counterwithout*{figure}{section}\section{Three}\begin{figure}\caption{a}\label{f2}\end{figure}
\numberwithin{table}{section}\begin{table}\caption{a}\label{t1}\end{table}\end{document}`,
  { r1: '1.A', r2: 'II', r3: '1.1', r4: '1.1', f1: '1', f2: '2', t1: '3.1' });
});

test('numbering commands count only where they run: \\iffalse, \\captionof*, \\gdef in a group', () => {
  expect(String.raw`\documentclass{article}\usepackage{caption}\iffalse\captionsetup{figurewithin=section}\fi
\begin{document}\section{A}\begin{figure}\caption{x}\label{f1}\end{figure}\section{B}\begin{figure}\caption{x}\label{f2}\end{figure}\end{document}`,
  { f1: '1', f2: '2' });
  const src = String.raw`\documentclass{article}\usepackage{caption}\begin{document}
\captionof*{figure}{Unnumbered}\captionof{figure}{Numbered}\label{f}\end{document}`;
  expect(src, { f: '1' });
  assert.strictEqual((render(src).html.match(/Figure \d/g) || []).length, 1);
  expect(String.raw`\begingroup\gdef\theequation{\Roman{equation}}\endgroup\begin{equation}x\label{g}\end{equation}`, { g: 'I' });
  expect(String.raw`\begingroup\renewcommand\theequation{\Roman{equation}}\endgroup\begin{equation}x\label{l}\end{equation}`, { l: '1' });
});

test('the first subcaption steps the figure counter; restatable* takes the number of its later \\name', () => {
  expect(String.raw`\documentclass{article}\usepackage{subcaption}\begin{document}
\begin{figure}\begin{subfigure}{.3\textwidth}x\caption{a}\label{s1}\end{subfigure}\end{figure}
\begin{figure}\begin{subfigure}{.3\textwidth}x\caption{a}\label{s2}\end{subfigure}\caption{main}\label{m}\end{figure}\end{document}`,
  { s1: '1a', s2: '2a', m: '2' });
  const src = String.raw`\documentclass{article}\usepackage{amsthm,thmtools}\newtheorem{theorem}{Theorem}\begin{document}
\begin{theorem}\label{t0}x\end{theorem}\begin{restatable*}{theorem}{mainresult}\label{mr}Main.\end{restatable*}
\begin{theorem}\label{t1}x\end{theorem}\mainresult\begin{theorem}\label{t2}x\end{theorem}\end{document}`;
  expect(src, { t0: '1', mr: '3', t1: '2', t2: '4' });
  assert.deepStrictEqual(render(src).html.match(/Theorem \d/g), ['Theorem 1', 'Theorem 3', 'Theorem 2', 'Theorem 3', 'Theorem 4']);
});

test('report: figures and tables before the first chapter have no 0. prefix either', () => {
  expect(String.raw`\documentclass{report}\begin{document}\begin{figure}\caption{Before}\label{f}\end{figure}
\begin{table}\caption{Before}\label{t}\end{table}\chapter{A}\begin{figure}\caption{x}\label{f2}\end{figure}\end{document}`,
  { f: '1', t: '1', f2: '1.1' });
});

test('restatable: an equation inside keeps its own number when the theorem is shown again', () => {
  expect(String.raw`\documentclass{article}\usepackage{amsmath,amsthm,thmtools}\newtheorem{theorem}{Theorem}\begin{document}
\begin{theorem}\label{t0}x\end{theorem}\begin{theorem}\label{t1}x\end{theorem}\begin{equation}a\label{e1}\end{equation}
\begin{restatable*}{theorem}{mainresult}\label{mr}Main \begin{equation}b\label{e2}\end{equation}\end{restatable*}
\mainresult See \eqref{e2}.\begin{equation}c\label{e3}\end{equation}\end{document}`,
  { t0: '1', t1: '2', e1: '1', mr: '3', e2: '2', e3: '3' });
});

test('restatable* in one section, \\name in the next: both show the later equation numbers, as thmtools does', () => {
  const src = String.raw`\documentclass{article}\usepackage{amsmath,amsthm,thmtools}\newtheorem{theorem}{Theorem}
\numberwithin{equation}{section}\begin{document}\section{A}
\begin{restatable*}{theorem}{mainresult}\label{mr}Main \begin{equation}b\label{e2}\end{equation}\end{restatable*}
\section{B}\mainresult See \eqref{e2}.\begin{equation}c\label{e3}\end{equation}\end{document}`;
  expect(src, { mr: '1', e2: '2.1', e3: '2.2' });
  assert.deepStrictEqual(render(src).html.match(/\\tag\{[^}]*\}/g), ['\\tag{2.1}', '\\tag{2.1}', '\\tag{2.2}']);
});

test('shared counter in \\name, aliascnt counter commands, \\footnote[n] look, memoir \\maxsecnumdepth', () => {
  expect(String.raw`\documentclass{article}\usepackage{amsmath,amsthm,thmtools,aliascnt}
\newtheorem{thm}[equation]{Theorem}\newtheorem{ta}{TT}\newaliascnt{lem}{ta}\newtheorem{lem}[lem]{Lemma}\aliascntresetthe{lem}
\begin{document}\begin{restatable}{thm}{foo}\label{r1}x\end{restatable}\begin{equation}a\label{q1}\end{equation}
\foo\begin{equation}a\label{q2}\end{equation}
\setcounter{lem}{9}\begin{ta}\label{a1}x\end{ta}\begin{lem}\label{a2}x\end{lem}
\renewcommand{\thefootnote}{\roman{footnote}}x\footnote[7]{Note\label{f}} y\footnote{N\label{g}}\end{document}`,
  { r1: '3', q1: '2', q2: '4', a1: '10', a2: '11', f: 'vii', g: 'i' });
  expect(String.raw`\documentclass{memoir}\maxsecnumdepth{subsection}\begin{document}\setsecnumdepth{none}\mainmatter
\chapter{One}\label{c}\section{First}\label{s}\subsection{Detail}\label{ss}\end{document}`, { c: '1', s: '1.1', ss: '1.1.1' });
});

test('titlesec \\titleformat, \\titlespacing and \\titlecontents are not headings', () => {
  const r = render(String.raw`\documentclass{article}\usepackage{titlesec,titletoc}
\titleformat{\subsection}[runin]{\normalfont\scshape}{\thesection.\thesubsection}{1em}{}
\titlespacing*{\subsection}{0pt}{1ex}{1em}\titleformat*{\section}{\large}
\titlecontents{section}[0pt]{}{\thecontentslabel. }{}{\contentspage}
\begin{document}\section{One}\label{s1}\subsection{A}\label{ss}\end{document}`);
  assert.deepStrictEqual(r.toc.map((h) => h.num), ['1', '1.1']);
  assert.strictEqual(r.labels.s1.num, '1');
});

test('titlesec commands in the body take only their own arguments: the text after them stays', () => {
  const r = render(String.raw`\documentclass{article}\usepackage{titlesec}\begin{document}
\titleformat*{\section}{\bfseries}{This text must remain.}
\titleformat{\section}[hang]{\bfseries}{\thesection}{1em}{}[\hrule]{So must this.}
\titlespacing*{\section}{0pt}{1ex}{1em}[2em]{And this.}\end{document}`);
  const text = r.html.replace(/<[^>]*>/g, '');
  assert.match(text, /This text must remain\./);
  assert.match(text, /So must this\./);
  assert.match(text, /And this\./);
  assert.doesNotMatch(text, /hang|2em/);
});

test('\\begin{appendix} starts the appendix as \\appendix does', () => {
  expect(String.raw`\documentclass{article}\usepackage{amsmath}\numberwithin{equation}{section}\begin{document}
\section{One}\begin{equation}x\label{e0}\end{equation}
\begin{appendix}\section{Extra}\label{sA}\begin{equation}x\label{eA}\end{equation}\end{appendix}\end{document}`,
  { e0: '1.1', sA: 'A', eA: 'A.1' });
});

test('an environment that opens a theorem by its command form (LyX: {\\pushQED{\\qed}\\examplex}{\\popQED\\endexamplex}) is numbered', () => {
  const src = String.raw`\documentclass{article}\usepackage{amsmath,amsthm}\numberwithin{equation}{section}
\newtheorem{thm}{Theorem}[section]\newtheorem{examplex}[thm]{Example}
\newenvironment{example}{\pushQED{\qed}\renewcommand{\qedsymbol}{$\blacksquare$}\examplex}{\popQED\endexamplex}
\newtheorem{remx}[equation]{Remark}\newenvironment{rem}{\remx}{\endremx}
\newtheorem{tagged}{Assumption}\newenvironment{assumption}[1]{\renewcommand\thetagged{#1}\tagged}{\endtagged}
\begin{document}\section{A}\begin{thm}\label{t1}x\end{thm}\begin{example}\label{x1}y\end{example}\begin{thm}\label{t2}x\end{thm}
\begin{equation}a\label{e1}\end{equation}\begin{rem}\label{r1}z\end{rem}\begin{equation}a\label{e2}\end{equation}
\begin{assumption}{B}\label{asB}w\end{assumption}\end{document}`;
  expect(src, { t1: '1.1', x1: '1.2', t2: '1.3', e1: '1.1', r1: '1.2', e2: '1.3', asB: 'B' });
  assert.doesNotMatch(render(src).html.replace(/<[^>]*>/g, ''), /pushQED|popQED|examplex/);
});

test('a wrapper whose theorem note holds a macro starting with the theorem name opens the theorem itself', () => {
  const src = String.raw`\documentclass{article}\newtheorem{thm}{Theorem}\newcommand{\thmname}{Special}
\newenvironment{special}{\thm[\thmname]}{\endthm}
\begin{document}\begin{special}\label{s}Hi\end{special}\end{document}`;
  expect(src, { s: '1' });
  assert.match(render(src).html, /Special/);
});

test('aliascnt: \\aliascntresetthe keeps the look the counter had then', () => {
  expect(String.raw`\documentclass{amsart}\usepackage{amsthm,aliascnt}
\newcommand{\maketheorem}[3]{\newaliascnt{#1}{#3}\newtheorem{#1}[#1]{#2}\aliascntresetthe{#1}}
\newtheorem{theorem}{Theorem}[subsection]\maketheorem{example}{Example}{theorem}
\renewcommand\thetheorem{\Alph{theorem}}\maketheorem{thml}{Theorem}{theorem}
\begin{document}\section{A}\subsection{B}\begin{theorem}\label{t}x\end{theorem}\begin{example}\label{e}y\end{example}
\begin{thml}\label{l}z\end{thml}\end{document}`,
  { t: 'A', e: '1.1.2', l: 'C' });
});

test('\\setcounter{enumi} before the first \\item', () => {
  expect(String.raw`\documentclass{article}\usepackage{enumitem}\begin{document}
\begin{enumerate}[label=H\arabic{enumi},ref=H\arabic{enumi}]\setcounter{enumi}{1}\item\label{a}x\item\label{b}y\end{enumerate}
\begin{enumerate}\setcounter{enumi}{3}\item\label{c}x\end{enumerate}\end{document}`,
  { a: 'H2', b: 'H3', c: '4' });
});

test('IEEEtran: sections I, II; \\ref to a subsection "II-A", to a subsubsection "II-A1"; tables I, II', () => {
  const src = String.raw`\documentclass[conference]{IEEEtran}\usepackage{amsmath}\begin{document}
\section{One}\label{s1}\subsection{Sub}\label{ss}\subsubsection{SSS}\label{sss}
\begin{equation}x\label{e}\end{equation}\begin{table}\caption{T}\label{t}\end{table}\section{Two}\subsection{B}\label{s2b}\end{document}`;
  expect(src, { s1: 'I', ss: 'I-A', sss: 'I-A1', e: '1', t: 'I', s2b: 'II-A' });
  assert.deepStrictEqual(render(src).toc.map((h) => [h.num, h.ref]), [['I', undefined], ['A', 'I-A'], ['1', 'I-A1'], ['II', undefined], ['A', 'II-A']]);
  expect(String.raw`\documentclass[conference]{IEEEtran}\begin{document}
\section{One}\subsection{S}\subsubsection{T}\paragraph{P}\label{pp}\appendices\section{X}\label{ax}\section{Y}\label{ay}\end{document}`,
  { pp: 'I-A1a', ax: 'A', ay: 'B' });
});

test('a package that only tests for \\chapter does not make an article number by chapter', () => {
  expect(String.raw`\documentclass{article}\makeatletter
\@ifundefined{chapter}{\def\bibsec{\section*{References}}}{\def\bibsec{\chapter*{References}}}\makeatother
\begin{document}\section{One}\label{s1}\subsection{A}\label{ss}\end{document}`,
  { s1: '1', ss: '1.1' });
});

test('an environment whose opening and closing commands are the paper\'s own macros stays as written', () => {
  const html = render(String.raw`\documentclass{article}\newcommand{\note}{\textbf{Editor's note:}}\newcommand{\endnote}{\textit{End of note.}}
\newenvironment{editorial}{\note}{\endnote}\begin{document}\begin{editorial}Text\end{editorial}\end{document}`).html.replace(/<[^>]*>/g, '');
  assert.match(html, /Editor.s note:/);
  assert.match(html, /End of note\./);
  assert.doesNotMatch(html, /Note 1/);
});

test('chapters reached through a preamble macro still number sections within chapters', () => {
  expect(String.raw`\documentclass{extbook}\newcommand{\chap}[1]{\chapter{#1}}\begin{document}
\chap{One}\label{c}\section{First}\label{s}\chap{Two}\label{c2}\end{document}`, { c: '1', s: '1.1', c2: '2' });
});

test('aliascnt: a look frozen inside \\begingroup … \\endgroup ends with the group', () => {
  expect(String.raw`\documentclass{amsart}\usepackage{amsthm,aliascnt}\newtheorem{thm}{Theorem}\newaliascnt{lem}{thm}\newtheorem{lem}[lem]{Lemma}
\begin{document}\begingroup\renewcommand\thethm{\Alph{thm}}\aliascntresetthe{lem}\begin{lem}\label{a}x\end{lem}\endgroup
\begin{lem}\label{b}y\end{lem}\end{document}`, { a: 'A', b: '2' });
});

test('\\@ifundefined{chapter} with its branches on separate lines', () => {
  expect(String.raw`\documentclass{article}\makeatletter
\@ifundefined{chapter}{\def\bibsec{\section*{References}}}
{\def\bibsec{\chapter*{References}}}\makeatother
\begin{document}\section{One}\label{s1}\end{document}`, { s1: '1' });
});
