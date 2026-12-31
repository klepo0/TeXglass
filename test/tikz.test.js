'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const TeXglass = require('../src/texglass.js');
const Tikz = require('../src/tikz.js');

// Math comes back as a readable marker, as in texglass.test.js.
const plain = (src) => TeXglass.render(src, { renderMath: (t, d) => `[${d ? 'D' : 'I'}:${t.trim()}]` });
const unq = (s) => s.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const models = (html, attr) => [...html.matchAll(new RegExp(`${attr}="([^"]*)"`, 'g'))].map((m) => JSON.parse(unq(m[1])));

test('tikzcd: cells, arrows, label sides and arrow styles', () => {
  const { html } = plain(String.raw`\begin{document}
\begin{tikzcd}[column sep=large]
A \arrow[r, "f"] \arrow[d, "g"', hook] \arrow[dr, phantom, "\lrcorner", very near start] & B \arrow[d, two heads, "h" description] \\
C \arrow[r, dashed, bend right=20] & D
\end{tikzcd}
\end{document}`);
  assert.match(html, /column-gap:3\.2em/); // large = 2.7em, plus the cell padding allowance
  assert.match(html, /data-rc="1-1">\[I:\\displaystyle A\]/);
  assert.match(html, /data-rc="2-2">\[I:\\displaystyle D\]/);
  const [cd] = models(html, 'data-cd');
  const byEnds = (f, t) => cd.arrows.find((a) => a.f === f && a.t === t);
  assert.deepEqual(byEnds('1-1', '1-2').L, [{ k: 0, p: 0.5, s: 'l' }]);
  const g = byEnds('1-1', '2-1');
  assert.equal(g.tail, 'hook');
  assert.equal(g.L[0].s, 'r');
  const corner = byEnds('1-1', '2-2');
  assert.equal(corner.ph, 1);
  assert.equal(corner.L[0].p, 0.125);
  assert.match(html, /\[I:\\displaystyle \\lrcorner\]/); // phantom labels are full size
  const h = byEnds('1-2', '2-2');
  assert.equal(h.head, '2h');
  assert.equal(h.L[0].d, 1);
  assert.match(html, /\[I:\\scriptstyle h\]/);
  const k = byEnds('2-1', '2-2');
  assert.equal(k.dash, 'dashed');
  assert.equal(k.bend, -20);
});

test('tikzcd: named labels for 2-cells, from/to, aliases and legacy syntax', () => {
  const [cd] = models(plain(String.raw`\begin{tikzcd}
|[alias=X]| A \arrow[r, bend left, "f", ""{name=U, below}] \arrow[r, bend right, ""{name=D}] & B \arrow[from=X, to=2-2, Rightarrow] \\
& C \rar{u}
\arrow[Rightarrow, from=U, to=D, "\alpha"]
\end{tikzcd}`).html, 'data-cd');
  const two = cd.arrows.find((a) => a.f === 'U');
  assert.equal(two.t, 'D');
  assert.equal(two.dbl, 1);
  const up = cd.arrows.find((a) => a.bend === 30);
  assert.ok(up.L.some((l) => l.n === 'U' && l.k === -1 && l.s === 'below'));
  assert.ok(cd.arrows.some((a) => a.f === '1-1' && a.t === '2-2' && a.dbl === 1));
  assert.ok(cd.arrows.some((a) => a.f === '2-2' && a.t === '2-3' && a.L && a.L.length === 1));
});

test('tikzcd inside numbered display math keeps the equation number and the math around it', () => {
  const { html, labels } = plain(String.raw`\begin{document}
\begin{equation}\label{eq:d}
F = \begin{tikzcd} A \arrow[r] & B \end{tikzcd}.
\end{equation}
See \eqref{eq:d}.
\end{document}`);
  assert.equal(labels['eq:d'].num, '1');
  assert.match(html, /class="math math-display diagram-display"/);
  assert.match(html, /<span class="diagram-math">\[I:\\displaystyle F =\]<\/span><span class="tg-diagram tg-cd">/);
  assert.match(html, /<span class="diagram-math">\[I:\\displaystyle \.\]<\/span>/);
  assert.match(html, /<span class="diagram-tag">\[I:\(1\)\]<\/span>/);
});

test('diagrams.sty connects the objects around arrow cells and keeps equation labels', () => {
  const { html, labels } = plain(String.raw`\usepackage{diagrams}
\newarrow {Mono} >--->
\begin{document}
\begin{equation}\label{eq:square}
  \begin{diagram}[width=1em]
  A & & \rTo^{f} & B \\
  \dMono_g & & & \dTo<h \\
  C & \lTo{k}{l} & & D
  \end{diagram}
\end{equation}
\end{document}`);
  assert.equal(labels['eq:square'].num, '1');
  const [cd] = models(html, 'data-cd');
  assert.deepEqual(cd.arrows.map(({ f, t, tail, L }) => [f, t, tail, L.map((l) => l.s)]), [
    ['1-1', '1-4', 'none', ['above']],
    ['1-1', '3-1', 'tail', ['right']],
    ['1-4', '3-4', 'none', ['left']],
    ['3-4', '3-1', 'none', ['above', 'below']],
  ]);
  assert.match(html, /\[I:\\scriptstyle f\]/);
  assert.match(html, /\[I:\\scriptstyle l\]/);
  assert.match(html, /<span class="diagram-tag">\[I:\(1\)\]<\/span>/);
});

test('an unsupported diagrams.sty arrow keeps the diagram source for fallback', () => {
  const { html } = plain(String.raw`\begin{diagram} A & \rUnknown & B \end{diagram}`);
  assert.match(html, /data-tg-source="\\begin\{diagram\} A &amp; \\rUnknown &amp; B \\end\{diagram\}"/);
  assert.match(html, /class="graphic-placeholder"/);
});

test('a diagrams.sty cell such as \\lVert x\\rVert is an object, not an unknown arrow', () => {
  const { html } = plain(String.raw`\begin{diagram} \lVert x\rVert & \rTo^f & B \end{diagram}`);
  assert.doesNotMatch(html, /graphic-placeholder/);
  const [cd] = models(html, 'data-cd');
  assert.deepEqual(cd.arrows.map(({ f, t }) => [f, t]), [['1-1', '1-3']]);
  assert.match(html, /\[I:\\displaystyle \\lVert x\\rVert\]/);
});

test('diagrams.sty: the paper\'s own \\lObj{A} is an object', () => {
  const { html } = plain(String.raw`\newcommand{\lObj}[1]{\mathcal{#1}}
\begin{document}\begin{diagram} \lObj{A} & \rTo^f & B \end{diagram}\end{document}`);
  assert.doesNotMatch(html, /graphic-placeholder/);
  const [cd] = models(html, 'data-cd');
  assert.deepEqual(cd.arrows.map(({ f, t }) => [f, t]), [['1-1', '1-3']]);
});

test('diagrams.sty: a macro that stands for an arrow still connects its objects', () => {
  const { html } = plain(String.raw`\newcommand{\incl}{\rTo^i}
\begin{document}\begin{diagram} A & \incl & B \end{diagram}\end{document}`);
  const [cd] = models(html, 'data-cd');
  assert.deepEqual(cd.arrows.map(({ f, t, L }) => [f, t, L.length]), [['1-1', '1-3', 1]]);
  assert.match(html, /\[I:\\scriptstyle i\]/);
});

test('diagrams.sty: \\let aliases and arrow macros with arguments connect their objects', () => {
  for (const [def, cell] of [
    [String.raw`\let\incl\rTo`, String.raw`\incl^i`],
    [String.raw`\newcommand{\incl}[1]{\rTo^{#1}}`, String.raw`\incl{i}`],
    [String.raw`\newcommand{\incl}[1][i]{\rTo^{#1}}`, String.raw`\incl`],
    [String.raw`\newcommand{\incl}[1]{\rTo^{#1}}`, String.raw`\incl i`],
    [String.raw`\newcommand{\incl}[1]{\rTo^{#1}}`, String.raw`\incl\alpha`],
  ]) {
    const { html } = plain(def + String.raw`\begin{document}\begin{diagram} A & ` + cell + String.raw` & B \end{diagram}\end{document}`);
    const [cd] = models(html, 'data-cd');
    assert.deepEqual(cd.arrows.map(({ f, t, L }) => [f, t, L.length]), [['1-1', '1-3', 1]], def);
  }
});

test('diagrams.sty: [A] after a line break is the first object, not options', () => {
  const { html } = plain(String.raw`\begin{diagram}
[A]/R & \rTo^f & B
\end{diagram}`);
  assert.match(html, /\[I:\\displaystyle \[A\]\/R\]/);
});

test('xymatrix: spacing, labels, hooks, curves and 2-cells', () => {
  const { html } = plain(String.raw`\[\xymatrix@C=3pc{
X \ar[r]^{f} \ar@{^{(}->}[d]_g & Y \ar@{=}[d] \ar@/^/[dl]|{s} \\
Z \ar@{-->}[r]^-{u} \rtwocell^{p}_{q}{\alpha} & W
}\]`);
  const [cd] = models(html, 'data-cd');
  const find = (f, t) => cd.arrows.filter((a) => a.f === f && a.t === t);
  assert.equal(find('1-1', '1-2')[0].L[0].s, 'l');
  assert.equal(find('1-1', '2-1')[0].tail, 'hook');
  assert.equal(find('1-1', '2-1')[0].L[0].s, 'r');
  const eq = find('1-2', '2-2')[0];
  assert.equal(eq.dbl, 1);
  assert.equal(eq.head, 'none');
  const curved = find('1-2', '2-1')[0];
  assert.equal(curved.bend, 30);
  assert.equal(curved.L[0].d, 1);
  assert.equal(find('2-1', '2-2').find((a) => a.dash).dash, 'dashed');
  // \rtwocell: two bent arrows and a double arrow between their named midpoints
  assert.equal(find('2-1', '2-2').filter((a) => a.bend).length, 2);
  assert.ok(cd.arrows.some((a) => /^_tc\d+u$/.test(a.f) && a.dbl === 1));
  assert.match(html, /column-gap:/);
});

test('xymatrix omits the curved arrows without losing the 2-cell or its label', () => {
  const { html } = plain(String.raw`\[\xymatrix{A \drtwocell\omit{\alpha} & B\\ C & D}\]`);
  const [cd] = models(html, 'data-cd');
  assert.equal(cd.arrows.filter((a) => a.ph && a.bend).length, 2);
  assert.ok(cd.arrows.some((a) => a.dbl === 1 && a.L.length));
  assert.match(html, /\\alpha/);
  assert.doesNotMatch(html, /\[I:[^\]]*\\omit/);
});

test('tikzpicture: paths, nodes, styles from \\tikzset and \\foreach', () => {
  const { html } = plain(String.raw`\tikzset{dot/.style={circle, fill, inner sep=1pt}}
\begin{document}
\begin{tikzpicture}[scale=2]
  \draw[->, thick, red] (0,0) -- (1,0) node[right] {$x$};
  \node[dot] (a) at (0,1) {};
  \node[draw, circle] (b) at (1,1) {$b$};
  \draw[->] (a) to[bend left] node[above] {$f$} (b);
  \foreach \i in {1,...,3} \fill (\i, -1) circle (2pt);
  \draw (0,0) circle (0.5) (2,0) arc (0:90:1);
\end{tikzpicture}
\end{document}`);
  const [m] = models(html, 'data-tikz');
  assert.equal(m.paths[0].draw, Tikz._.color('red'));
  assert.equal(m.paths[0].lw, 0.8);
  assert.equal(m.paths[0].head, 'to');
  assert.deepEqual(m.paths[0].segs, [['M', [0, 0]], ['L', [2, 0]]]); // scale=2
  const dot = m.nodes.find((n) => n.name === 'a');
  assert.equal(dot.shape, 'circle');
  assert.equal(dot.fill, 'currentColor');
  assert.deepEqual(dot.at, [0, 2]);
  const edge = m.paths.find((p) => p.segs[0][1] && p.segs[0][1].n === 1);
  assert.equal(edge.segs[1][0], 'C'); // bend left
  assert.deepEqual(edge.segs[1][3], { n: 2 });
  const f = m.nodes.find((n) => n.on);
  assert.equal(f.anchor, 'south');
  assert.equal(f.on.t, 0.5);
  assert.equal(m.paths.filter((p) => p.fill === 'currentColor').length, 3);
  assert.match(html, /<span class="tikz-node" data-k="0"><span class="math math-inline" data-tex="x">\[I:x\]<\/span>/);
  assert.doesNotMatch(html, /tikz-note/);
});

test('tikzpicture: plots, calc coordinates and expressions', () => {
  const { html } = plain(String.raw`\begin{tikzpicture}
\coordinate (A) at (0,0);
\coordinate (B) at (4,2);
\draw[domain=0:2, samples=3] plot (\x, {\x*\x});
\fill ($(A)!0.5!(B)$) circle (1pt);
\draw ({2*cos(60)}, {sqrt(4)}) -- (30:2);
\end{tikzpicture}`);
  const [m] = models(html, 'data-tikz');
  assert.deepEqual(m.paths[0].segs, [['M', [0, 0]], ['L', [1, 1]], ['L', [2, 4]]]);
  assert.deepEqual(m.paths[2].segs[0][1], [1, 2]);
  const p = m.paths[2].segs[1][1];
  assert.ok(Math.abs(p[0] - Math.sqrt(3)) < 1e-3 && Math.abs(p[1] - 1) < 1e-3);
  // the circle around the midpoint (2, 1)
  const xs = m.paths[1].segs.filter((s) => s[0] === 'C').map((s) => s[3][0]);
  assert.ok(Math.abs((Math.max(...xs) + Math.min(...xs)) / 2 - 2) < 1e-3);
});

test('tikzpicture: unsupported pictures fall back to their source', () => {
  const { html } = plain(String.raw`\begin{tikzpicture}\begin{polaraxis}\addplot {x^2};\end{polaraxis}\end{tikzpicture}`);
  assert.match(html, /tikz-fallback/);
  assert.match(html, /<details><summary>Source<\/summary><pre>/);
  const partial = plain(String.raw`\begin{tikzpicture}\draw (0,0) -- (1,1); \pic {foo};\end{tikzpicture}`).html;
  assert.match(partial, /tikz-note/);
  assert.match(partial, /data-tikz/);
});

test('colours follow the theme: black is the text colour, white the page, named colours a theme tint', () => {
  const { color } = Tikz._;
  assert.equal(color('black'), 'currentColor');
  assert.equal(color('white'), 'var(--paper, #fff)');
  assert.equal(color('blue!20'), 'color-mix(in srgb, var(--tg-blue, #2f6fdd) 20%, var(--paper, #fff))');
  assert.equal(color('red!50!black'), 'color-mix(in srgb, var(--tg-red, #e53935) 50%, currentColor)');
  assert.match(color('gray'), /currentColor 50%/);
});

test('expressions and \\foreach lists', () => {
  const { evaluate, expandList } = Tikz._;
  assert.equal(evaluate('2*3+1').v, 7);
  assert.ok(Math.abs(evaluate('sin(30)').v - 0.5) < 1e-9);
  assert.ok(Math.abs(evaluate('cos(pi r)').v + 1) < 1e-9);
  assert.equal(evaluate('2^3^2').v, 512);
  const cm = evaluate('1cm + 10mm');
  assert.ok(cm.unit && Math.abs(cm.v - 2) < 1e-9);
  assert.deepEqual(expandList('1,...,4'), ['1', '2', '3', '4']);
  assert.deepEqual(expandList('0,0.5,...,2'), ['0', '0.5', '1', '1.5', '2']);
  assert.deepEqual(expandList('a,...,d'), ['a', 'b', 'c', 'd']);
});

test('a diagram wrapped in an array or \\fbox keeps the math around it balanced', () => {
  const { html } = plain(String.raw`\[\begin{array}{c}\xymatrix{A \ar[r] & B}\end{array}\qquad \fbox{\xymatrix{C}}\]`);
  assert.doesNotMatch(html.replace(/ data-tex="[^"]*"/g, ''), /\\begin\{array\}|\\fbox/); // rendered, not as source
  assert.equal(models(html, 'data-cd').length, 2);
});

test('an exported page carries the diagram script only when it has diagrams', () => {
  const Export = require('../src/export.js');
  const js = 'window.X = "</script>";';
  const withD = Export.page({ body: plain(String.raw`\begin{tikzcd}A\end{tikzcd}`).html, diagramsJs: js });
  assert.match(withD, /<script>window\.X = "<\\\/script>";<\/script>/);
  assert.doesNotMatch(Export.page({ body: '<p>x</p>', diagramsJs: js }), /window\.X/);
});

test('tikzpicture: macros with arguments, and path macros defined before the picture', () => {
  const { html } = plain(String.raw`\begin{document}
\def\edge{(0,0) -- (1,2)}
\begin{tikzpicture}
\def\branches#1{\draw[#1] (0,0) -- (3,0);\draw[#1] (0,1) -- (3,1);}
\newcommand{\dot}[1]{\fill (#1) circle (1pt);}
\branches{red}
\dot{2,2}
\draw \edge;
\foreach \e in {\edge} \draw[blue] \e;
\end{tikzpicture}
\end{document}`);
  const [m] = models(html, 'data-tikz');
  assert.doesNotMatch(html, /tikz-note/);
  assert.equal(m.paths.filter((p) => p.draw === 'var(--tg-red, #e53935)').length, 2);
  assert.deepEqual(m.paths[0].segs, [['M', [0, 0]], ['L', [3, 0]]]);
  assert.deepEqual(m.paths.find((p) => p.draw === 'var(--tg-blue, #2f6fdd)').segs, [['M', [0, 0]], ['L', [1, 2]]]);
  assert.deepEqual(m.bbox, [0, 0, 3, 2.035]);
});

test('tikzpicture: \\clip cuts later paths and pictures in its scope; overlay nodes take no room', () => {
  const { html } = plain(String.raw`\begin{document}\begin{tikzpicture}
\path (0,0) rectangle (4,3);
\begin{scope}
  \clip (0,0) rectangle (2,2);
  \node[overlay,anchor=south west] at (0,0) {\includegraphics[width=10cm]{a.png}};
  \begin{scope}[shift={(1,0)},x=0.01cm,y=-0.01cm]
    \clip (0,-100) rectangle (50,0);
    \draw (0,0) -- (500,-500);
  \end{scope}
\end{scope}
\draw (0,0) -- (1,1);
\end{tikzpicture}\end{document}`);
  const [m] = models(html, 'data-tikz');
  assert.equal(m.clips.length, 2);
  assert.equal(m.clips[1].parent, 0);
  const cut = m.paths.find((p) => p.clip === 1);
  assert.deepEqual(cut.segs[1], ['L', [6, 5]]);
  assert.equal(m.nodes[0].ov, 1);
  assert.equal(m.nodes[0].clip, 0);
  assert.deepEqual(m.bbox, [0, 0, 4, 3]); // not the 10cm picture, nor the clipped line
});

test('tikzpicture: font sizes, hatching patterns and braces', () => {
  const { html } = plain(String.raw`\begin{document}\begin{tikzpicture}[every node/.style={font=\fontsize{8}{10}\selectfont}]
\node at (0,0) {a};
\node[font=\small] at (1,0) {\tiny{$0$}};
\draw[pattern=north west lines, pattern color=blue, opacity=0.2] (0,0) rectangle (1,1);
\draw[decorate,decoration={brace,amplitude=4pt,mirror}] (0,0) -- (2,0);
\end{tikzpicture}\end{document}`);
  const [m] = models(html, 'data-tikz');
  assert.doesNotMatch(html, /tikz-note/);
  assert.equal(m.nodes[0].scale, 0.8);
  assert.equal(m.nodes[1].scale, 0.45);
  assert.match(html, /data-k="1"><span[^>]*>\[I:0\]/); // the size command is gone
  assert.deepEqual(m.paths[0].pat, { c: 'var(--tg-blue, #2f6fdd)', k: 'north west lines' });
  const brace = m.paths[1].segs;
  assert.equal(brace.length, 8);
  assert.deepEqual(brace[0], ['M', [0, 0]]);
  assert.deepEqual(brace[3][3], [1, -0.141]); // the tip, 4pt below the middle (mirrored)
  assert.deepEqual(brace[7][3], [2, 0]);
});

test('diagram fractions keep both arguments and support math tags and uniform xymatrix spacing', () => {
  const { html } = plain(String.raw`\[
F=\dfrac{\xymatrix@!=0.5pc{A \ar[r] & B}}{\xymatrix@!{C}}
\tag*{$\mathsf{R_{ab}}$}
\]`);
  assert.match(html, /class="diagram-fraction"/);
  assert.match(html, /class="diagram-tag">\[I:\\mathsf\{R_\{ab\}\}\]/);
  const diagrams = models(html, 'data-cd');
  assert.equal(diagrams.length, 2);
  assert.equal(diagrams[0].arrows[0].t, '1-2');
});

test('\\tikzstyle needs no semicolon, and \\pgfmathsetmacro in a \\foreach body', () => {
  const tikz = (body) => Tikz.tikzpicture(body, { math: (t) => t, text: (t) => t });
  const styled = tikz(String.raw`
\tikzstyle{dot}=[circle,fill,inner sep=1.5pt]
\node[dot] (a) {};
\node[dot] (b) [right of=a] {};
\draw (a) -- (b);`);
  assert.doesNotMatch(styled, /tikz-note|tikz-fallback/);
  const [m] = models(styled, 'data-tikz');
  assert.equal(m.nodes.length, 2);
  assert.equal(m.nodes[0].shape, 'circle');
  const looped = tikz(String.raw`
\foreach \k in {1,2,3} {
  \pgfmathsetmacro{\ang}{90 + 120*(\k - 1)}
  \node (n\k) at (\ang:1) {};
}
\draw (n1) -- (n2) -- (n3) -- cycle;`);
  assert.doesNotMatch(looped, /tikz-note|tikz-fallback/);
  assert.equal(models(looped, 'data-tikz')[0].nodes.length, 3);
});

test('\\shade and shading options are drawn as gradients', () => {
  const opts = { math: (t) => t, text: (t) => t };
  const html = Tikz.tikzpicture(String.raw`\shade[ball color=blue] (0,0) circle (1); \draw (0,0) -- (1,0);`, opts);
  const [m] = models(html, 'data-tikz');
  assert.equal(m.paths.length, 2);
  assert.ok(m.paths[0].fill, 'filled, for anything that cannot draw gradients');
  assert.equal(m.paths[0].sh.k, 'radial');
  assert.ok(m.paths[0].sh.ball);
  assert.doesNotMatch(html, /tikz-note|tikz-fallback/);
  const lin = models(Tikz.tikzpicture(String.raw`\shadedraw[left color=red, right color=white] (0,0) rectangle (2,1);`, opts), 'data-tikz')[0];
  assert.equal(lin.paths[0].sh.k, 'linear');
  assert.equal(lin.paths[0].sh.stops.length, 2);
  assert.ok(lin.paths[0].draw, 'shadedraw also draws the outline');
});

test('snake, zigzag and coil decorations are drawn as waves', () => {
  const opts = { math: (t) => t, text: (t) => t };
  for (const d of ['snake', 'zigzag', 'coil', 'bumps']) {
    const html = Tikz.tikzpicture(String.raw`\draw[decorate, decoration={${d}, amplitude=1mm, segment length=4mm}] (0,0) -- (3,0);`, opts);
    assert.doesNotMatch(html, /tikz-note|tikz-fallback/, d);
    const [m] = models(html, 'data-tikz');
    assert.ok(m.paths[0].segs.length > 6, `${d}: many pieces`);
    assert.ok(m.bbox[3] - m.bbox[1] > 0.1, `${d}: goes up and down`);
  }
});

test('a TikZ \\matrix of math nodes becomes named nodes that paths connect, whatever the picture scale', () => {
  const { html } = plain(String.raw`\begin{document}
\begin{tikzpicture}[scale=3]
\matrix (m) [matrix of math nodes, row sep=3em, column sep=2em] { A & B \\ C & D \\ };
\path[->] (m-1-1) edge node[above] {$f$} (m-1-2) edge (m-2-1) (m-1-2) edge (m-2-2) (m-2-1) edge (m-2-2);
\end{tikzpicture}
\end{document}`);
  assert.doesNotMatch(html, /tikz-note|tikz-fallback/);
  const [pic] = models(html, 'data-tikz');
  const names = pic.nodes.map((n) => n.name).filter(Boolean).sort();
  assert.deepEqual(names, ['m-1-1', 'm-1-2', 'm-2-1', 'm-2-2']);
  const at = Object.fromEntries(pic.nodes.filter((n) => n.name).map((n) => [n.name, n.at]));
  assert.ok(at['m-1-1'][0] < at['m-1-2'][0] && at['m-1-1'][1] > at['m-2-1'][1]);
  assert.ok(Math.abs(at['m-1-1'][0] - at['m-2-1'][0]) < 1e-6);
  // row sep 3em is about a centimetre: not scaled by scale=3
  assert.ok(at['m-1-1'][1] - at['m-2-1'][1] < 2);
  assert.ok(pic.paths.length >= 4);
  assert.match(html, /\[I:A\][^]*\[I:D\]/);
});

test('perpendicular coordinates, \\foreach options before the variable and font-size environments are drawn', () => {
  const { html } = plain(String.raw`\begin{document}
\begin{tikzpicture}
\node (a) at (2,0) {}; \node (b) at (0,3) {};
\node (c) at (a|-b) {}; \draw (a) -- (b -| a);
\foreach[count=\i] \j in {1,2,3} \node at (\i,1) {$\j$};
\begin{scriptsize}\draw (0,0) -- (1,1);\end{scriptsize}
\end{tikzpicture}
\end{document}`);
  assert.doesNotMatch(html, /tikz-note|tikz-fallback/);
  const [pic] = models(html, 'data-tikz');
  const c = pic.nodes.find((n) => n.name === 'c');
  assert.deepEqual(c.at, [2, 3]);
  assert.equal(pic.nodes.filter((n) => !n.name).length, 3);
  assert.equal(pic.paths.length, 2);
});

test('a TikZ \\matrix with draw gets an outline around its cells', () => {
  const pic = (o) => {
    const { html } = plain(String.raw`\begin{document}
\begin{tikzpicture}
\matrix (m) [matrix of math nodes${o}] { a & b \\ c & d \\ };
\end{tikzpicture}
\end{document}`);
    assert.doesNotMatch(html, /tikz-note|tikz-fallback/);
    return models(html, 'data-tikz')[0];
  };
  assert.equal(pic('').paths.length, 0);
  const boxed = pic(',draw');
  assert.equal(boxed.paths.length, 1);
  assert.ok(boxed.paths[0].draw);
  const cells = boxed.nodes.filter((n) => n.name);
  assert.equal(cells.length, 4);
  assert.ok(cells.every((n) => !n.draw), 'the cells themselves are not boxed');
});

test('xymatrix: @R+= spacing, xymatrixcolsep and rowsep together, \\save … \\restore in an entry', () => {
  const { html } = plain(String.raw`\newcommand{\corner}{\save*!/dr-1.2pc/dr:(-1,1)@^{|-}\restore}
\[\xymatrix@R+=15pt@C+=40pt{ A \ar@{=>}[r] & B }\]
\[\xymatrixcolsep{5pt}\xymatrixrowsep{10pt}\xymatrix{C \ar[r] & D}\]`);
  const cds = models(html, 'data-cd');
  assert.equal(cds.length, 2);
  assert.doesNotMatch(html, /math-error/);
  assert.match(html, /row-gap:1\.3em;column-gap:1\.1em/);
});

const draw = (body) => Tikz.tikzpicture(body, { math: (t) => `[${t}]`, text: (t) => t });
const partial = (html) => /tikz-note|tikz-fallback/.test(html);

test('TikZ trees: children placed by level and sibling distance, edges and edge labels', () => {
  const html = draw(String.raw`[level distance=10mm, level 1/.style={sibling distance=20mm}]
\node[circle,draw] (r) {a} child { node {b} child {node {c} edge from parent[draw=none]} child {node {d}} } child { node {e} edge from parent node[right] {x} } child[missing];`);
  assert.ok(!partial(html), html);
  const [model] = models(html, 'data-tikz');
  const at = (name) => model.nodes.find((n) => n.name === name).at;
  assert.deepEqual(at('r'), [0, 0]);
  // level 1: 20mm apart, 10mm down; level 2: the default 15mm apart
  assert.deepEqual(model.nodes.filter((n) => n.at && /^tgtree/.test(n.name) && n.at[1] === -1).map((n) => n.at[0]).sort((a, b) => a - b), [-2, 0]);
  assert.deepEqual(model.nodes.filter((n) => n.at && n.at[1] === -2).map((n) => n.at[0]).sort((a, b) => a - b), [-2.75, -1.25]);
  assert.equal(model.paths.length, 3); // one edge per child, none for draw=none or the missing one
  // options between a node and its children hold for its subtree
  const [wide] = models(draw(String.raw`\node (r) {a} [sibling distance=40mm] child {node (p) {b}} child {node (q) {c}};`), 'data-tikz');
  assert.deepEqual(wide.nodes.filter((n) => n.at && n.at[1] === -1.5).map((n) => n.at[0]).sort((a, b) => a - b), [-2, 2]);
  // tree options on the root node
  const [right] = models(draw(String.raw`\node[grow=right,level distance=2cm] (r) {A} child {node (c) {B}};`), 'data-tikz');
  assert.deepEqual(right.nodes.find((n) => n.name === 'c').at, [2, 0]);
  const [scoped] = models(draw(String.raw`\begin{scope}[grow=right,level distance=2cm]\node (r) {R} child {node (c) {C}};\end{scope}`), 'data-tikz');
  assert.deepEqual(scoped.nodes.find((n) => n.name === 'c').at, [2, 0]);
  const [styled] = models(draw(String.raw`\tikzset{mytree/.style={grow=right,level distance=2cm}}\node[mytree] (r) {A} child {node (c) {B}};`), 'data-tikz');
  assert.deepEqual(styled.nodes.find((n) => n.name === 'c').at, [2, 0]);
  const [chained] = models(draw(String.raw`\node (r) {A} child[grow=right,level distance=2cm] {node (c) {B} child {node (d) {C}}};`), 'data-tikz');
  assert.deepEqual(chained.nodes.find((n) => n.name === 'd').at, [4, 0]);
  const [scaled] = models(draw(String.raw`[x=2cm,grow=right,level distance=1cm]\node (r) {A} child {node (c) {B}};`), 'data-tikz');
  assert.deepEqual(scaled.nodes.find((n) => n.name === 'c').at, [1, 0]);
  const [onNode] = models(draw(String.raw`\node (r) {R} child {node[grow=right,level distance=2cm] (c) {C} child {node (d) {D}}};`), 'data-tikz');
  assert.deepEqual(onNode.nodes.find((n) => n.name === 'd').at, [2, -1.5]);
  const [global] = models(draw(String.raw`\tikzset{level 1/.style={level distance=2cm,sibling distance=4cm}}\node (r) {R} child {node (a) {A}} child {node (b) {B}};`), 'data-tikz');
  assert.deepEqual(['a', 'b'].map((k) => global.nodes.find((n) => n.name === k).at), [[-2, -2], [2, -2]]);
  // a shifted tree keeps its shape
  const [moved] = models(draw(String.raw`\begin{scope}[xshift=3cm]\node (r) {A} child {node (c) {B} child {node (d) {C}}};\end{scope}`), 'data-tikz');
  assert.deepEqual(['r', 'c', 'd'].map((k) => moved.nodes.find((n) => n.name === k).at[0]), [3, 3, 3]);
});

test('TikZ: 3D coordinates, colours defined in the picture, rand and arithmetic macros', () => {
  assert.ok(!partial(draw(String.raw`\definecolor{qqff}{rgb}{0,0,1}\colorlet{mine}{qqff}\draw[color=mine] (0,0,0) -- (1,0,1);`)));
  assert.ok(!partial(draw(String.raw`\draw (0,0) -- ({(rand)*2-1},1);`)));
  const html = Tikz.tikzpicture(String.raw`\node at (2,0.25+\doubleshift) {X};`,
    { math: (t) => t, text: (t) => t, macros: { shift: { body: '-2.5' }, doubleshift: { body: '2*\\shift' } } });
  assert.ok(!partial(html));
});

test('\\ifnum … \\else … \\fi in a \\foreach body picks a branch', () => {
  const { html } = plain(String.raw`\begin{document}
\begin{tikzpicture}
  \foreach \n in {1,...,6}{
    \pgfmathtruncatemacro{\odd}{mod(\n,2)}
    \ifnum\odd>0
      \ifnum\n=3 \fill[red] (\n,0) circle (0.2); \else \fill[blue] (\n,0) circle (0.2); \fi
    \else
      \draw (\n,0) circle (0.2);
    \fi
  }
  \ifodd 3 \draw (0,1) -- (1,1); \fi
  \ifnum 1=1\relax \draw (0,2) -- (1,2); \fi
  \ifnum 0=1 \node at (0,3) {$A\iff B$}; \else \draw (0,3) -- (1,3); \fi
\end{tikzpicture}
\end{document}`);
  assert.doesNotMatch(html, /tikz-note/);
  const [pic] = models(html, 'data-tikz');
  assert.equal(pic.paths.length, 9);
  assert.doesNotMatch(JSON.stringify(pic), /iff/);
  assert.deepEqual(pic.paths.slice(0, 6).map((p) => (p.fill ? /red/.test(p.fill) ? 'r' : 'b' : '-')), ['b', '-', 'r', '-', 'b', '-']);
});

// One picture's model, and whether it was marked as only partly drawn.
const picture = (body) => {
  const { html } = plain(`\\begin{document}\n\\begin{tikzpicture}\n${body}\n\\end{tikzpicture}\n\\end{document}`);
  const [pic] = models(html, 'data-tikz');
  return { pic, partial: /tikz-note|tikz-fallback/.test(html) };
};
const ends = (pic) => pic.paths.map((p) => p.segs.filter((g) => g[0] === 'L').map((g) => g[1].join(',')).join(' '));

test('\\ifnum with a \\pgfmathtruncatemacro number: true and false, with and without \\else', () => {
  const run = (show, rest) => picture(`\\pgfmathtruncatemacro{\\show}{${show}}\n${rest}`);
  // true, no \else: the line is drawn
  let r = run(1, String.raw`\ifnum\show=1 \draw (0,0) -- (1,1); \fi`);
  assert.equal(r.partial, false);
  assert.deepEqual(ends(r.pic), ['1,1']);
  // false, no \else: nothing from the conditional, the rest still drawn
  r = run(0, String.raw`\ifnum\show=1 \draw (0,0) -- (1,1); \fi \draw (0,0) -- (2,0);`);
  assert.equal(r.partial, false);
  assert.deepEqual(ends(r.pic), ['2,0']);
  // true and false with \else
  r = run(1, String.raw`\ifnum\show=1 \draw (0,0) -- (1,1); \else \draw (0,0) -- (3,3); \fi`);
  assert.deepEqual([r.partial, ends(r.pic)], [false, ['1,1']]);
  r = run(0, String.raw`\ifnum\show=1 \draw (0,0) -- (1,1); \else \draw (0,0) -- (3,3); \fi`);
  assert.deepEqual([r.partial, ends(r.pic)], [false, ['3,3']]);
  // < and >, no spaces around the test
  r = run(2, String.raw`\ifnum\show<3\draw (0,0) -- (1,0);\fi\ifnum\show>3\draw (0,0) -- (0,1);\fi`);
  assert.deepEqual([r.partial, ends(r.pic)], [false, ['1,0']]);
});

test('\\ifnum in \\foreach bodies: braced, unbraced, nested loops, \\pgfmathparse and \\numexpr', () => {
  let r = picture(String.raw`\foreach \i in {1,2,3} { \pgfmathtruncatemacro{\show}{\i-1} \ifnum\show=1 \draw (\i,0) -- (\i,1); \else \draw (\i,0) -- (\i,2); \fi }`);
  assert.deepEqual([r.partial, ends(r.pic)], [false, ['1,2', '2,1', '3,2']]);
  r = picture(String.raw`\foreach \i in {1,2,3} \ifnum\i>1 \draw (\i,0) -- (\i,1); \fi`);
  assert.deepEqual([r.partial, ends(r.pic)], [false, ['2,1', '3,1']]);
  r = picture(String.raw`\foreach \i in {1,2} \ifthenelse{\i=1}{\draw (0,0) -- (1,1);}{\draw (0,0) -- (2,2);} \draw (0,0) -- (3,0);`);
  assert.deepEqual([r.partial, ends(r.pic)], [false, ['1,1', '2,2', '3,0']]);
  r = picture(String.raw`\foreach \i in {1,2,3} { \foreach \j in {1,2,3} { \ifnum\i<\j \draw (\i,\j) -- (\j,\i); \fi } }`);
  assert.deepEqual([r.partial, ends(r.pic)], [false, ['2,1', '3,1', '3,2']]);
  r = picture(String.raw`\foreach \i in {1,2,3} { \pgfmathparse{mod(\i,2)} \ifnum\pgfmathresult=1 \draw (0,0) -- (\i,0); \fi }`);
  assert.deepEqual([r.partial, ends(r.pic)], [false, ['1,0', '3,0']]);
  r = picture(String.raw`\foreach \i in {1,...,4} { \ifnum\numexpr\i-2\relax>0 \draw (0,0) -- (\i,0); \fi }`);
  assert.deepEqual([r.partial, ends(r.pic)], [false, ['3,0', '4,0']]);
  // \numexpr division rounds (halves away from zero), as e-TeX does
  r = picture(String.raw`\ifnum\numexpr1/2\relax=1 \draw (0,0) -- (1,0); \else \draw (0,0) -- (2,0); \fi
\ifnum\numexpr-3/2\relax=-2 \draw (0,0) -- (3,0); \fi \ifnum\numexpr7/3*3\relax=6 \draw (0,0) -- (4,0); \fi`);
  assert.deepEqual([r.partial, ends(r.pic)], [false, ['1,0', '3,0', '4,0']]);
  // \dimexpr is not worked out here: the picture says so rather than guess
  r = picture(String.raw`\ifdim\dimexpr 1pt/3\relax>0.3pt \draw (0,0) -- (1,0); \fi \draw (0,0) -- (2,0);`);
  assert.equal(r.partial, true);
});

test('\\ifdim, \\ifx, \\iftrue/\\iffalse, \\ifthenelse and conditionals between path operations', () => {
  let r = picture(String.raw`\pgfmathsetmacro{\r}{0.5} \ifdim\r pt>0.2pt \draw (0,0) -- (1,0); \else \draw (0,0) -- (2,0); \fi`);
  assert.deepEqual([r.partial, ends(r.pic)], [false, ['1,0']]);
  r = picture(String.raw`\def\a{x}\def\b{x}\def\c{y} \ifx\a\b \draw (0,0) -- (1,0); \fi \ifx\a\c \draw (0,0) -- (2,0); \fi`);
  assert.deepEqual([r.partial, ends(r.pic)], [false, ['1,0']]);
  r = picture(String.raw`\iftrue \draw (0,0) -- (1,0); \fi \iffalse \draw (0,0) -- (2,0); \else \draw (0,0) -- (3,0); \fi`);
  assert.deepEqual([r.partial, ends(r.pic)], [false, ['1,0', '3,0']]);
  r = picture(String.raw`\foreach \i in {1,...,4} { \ifthenelse{\i>2 \AND \NOT \equal{\i}{4}}{\draw (0,0) -- (\i,0);}{\draw (0,0) -- (0,\i);} }`);
  assert.deepEqual([r.partial, ends(r.pic)], [false, ['0,1', '0,2', '3,0', '0,4']]);
  // \AND and \OR share one precedence, left to right: (1=1 \OR 1=0) \AND 1=0 is false
  r = picture(String.raw`\ifthenelse{1=1 \OR 1=0 \AND 1=0}{\draw (0,0) -- (1,1);}{\draw (0,0) -- (2,2);}
\ifthenelse{1=0 \AND 1=1 \OR 1=1}{\draw (0,0) -- (3,3);}{\draw (0,0) -- (4,4);}
\ifthenelse{1=1 \OR \(1=0 \AND 1=0\)}{\draw (0,0) -- (5,5);}{\draw (0,0) -- (6,6);}`);
  assert.deepEqual([r.partial, ends(r.pic)], [false, ['2,2', '3,3', '5,5']]);
  r = picture(String.raw`\draw (0,0) \foreach \i in {1,2,3} { \ifnum\i=2 -- (\i,1) \else -- (\i,0) \fi };`);
  assert.deepEqual([r.partial, ends(r.pic)], [false, ['1,0 2,1 3,0']]);
  // the path's ';' inside the branches
  r = picture(String.raw`\draw (0,0) \ifnum1=1 -- (1,0); \else -- (2,0); \fi \draw (0,0) \ifnum1=0 -- (3,0); \else -- (4,0); \fi`);
  assert.deepEqual([r.partial, ends(r.pic)], [false, ['1,0', '4,0']]);
  r = picture(String.raw`\draw (0,0) \ifnum1=1 --(1,1)\fi \ifnum1=2 --(2,0); \else --(3,0); \fi \draw (4,0)--(4,1);`);
  assert.deepEqual([r.partial, ends(r.pic)], [false, ['1,1 3,0', '4,1']]);
  // \ifx compares the parameter text too
  r = picture(String.raw`\def\a#1x{#1}\def\b#1y{#1}\def\c#1x{#1} \ifx\a\b \draw (0,0) -- (1,0); \fi \ifx\a\c \draw (0,0) -- (2,0); \fi`);
  assert.deepEqual([r.partial, ends(r.pic)], [false, ['2,0']]);
  // an \ifthenelse branch holding the path's ';'
  r = picture(String.raw`\draw[red] (0,0) \ifthenelse{1=1}{--(1,0);}{--(2,0);} \draw[blue, opacity=0.2] (3,0)--(4,0);`);
  assert.deepEqual([r.partial, ends(r.pic), r.pic.paths.map((p) => p.dop)], [false, ['1,0', '4,0'], [undefined, 0.2]]);
  // a path \foreach's tests use each pass's value, not a macro of the same name defined before
  r = picture(String.raw`\def\i{0}\draw (0,0) \foreach \i in {1,2,3} \ifnum\i=2 -- (\i,1) \else -- (\i,0) \fi;`);
  assert.deepEqual([r.partial, ends(r.pic)], [false, ['1,0 2,1 3,0']]);
  // after a braced path \foreach, a later conditional holding the ';' is still decided first
  r = picture(String.raw`\draw (0,0) \foreach \i in {1,2} {--(\i,0)} \ifthenelse{1=1}{--(3,0);}{--(4,0);} \draw[blue] (0,0)--(5,0);`);
  assert.deepEqual([r.partial, ends(r.pic)], [false, ['1,0 2,0 3,0', '5,0']]);
  // a test with no relation is rejected quickly
  const t0 = Date.now();
  r = picture(String.raw`\ifthenelse{1` + '\\unknown'.repeat(30) + String.raw`}{\draw (0,0) -- (1,0);}{} \draw (0,0) -- (2,0);`);
  assert.equal(r.partial, true);
  assert.ok(Date.now() - t0 < 1000, `took ${Date.now() - t0} ms`);
  // a chain of the picture's own macros, defined in either order
  r = picture(String.raw`\def\a{\b}\def\b{draft} \ifthenelse{\equal{\a}{draft}}{\draw (0,0) -- (1,0);}{\draw (0,0) -- (2,0);}`);
  assert.deepEqual([r.partial, ends(r.pic)], [false, ['1,0']]);
  // spaces in \equal's arguments count, as in ifthen
  r = picture(String.raw`\ifthenelse{\equal{draft }{draft}}{\draw (0,0) -- (1,0);}{\draw (0,0) -- (2,0);}`);
  assert.deepEqual([r.partial, ends(r.pic)], [false, ['2,0']]);
  // a test that can't be worked out still marks the picture
  r = picture(String.raw`\ifnum\unknown=1 \draw (0,0) -- (1,0); \fi \draw (0,0) -- (2,0);`);
  assert.equal(r.partial, true);
});

test('opacity, draw opacity, fill opacity and text opacity on paths, scopes and nodes', () => {
  const { pic, partial } = picture(String.raw`\draw[opacity=0.3] (0,0) -- (1,0);
\filldraw[fill opacity=0.5, draw opacity=0.2] (0,0) circle (1);
\draw[->, opacity=0] (0,0) -- (2,0);
\fill[semitransparent] (0,0) rectangle (1,1);
\begin{scope}[opacity=0.4] \draw (0,0) -- (3,0); \end{scope}
\draw (0,0) -- (4,0);
\node[fill=red, fill opacity=0.3, text opacity=0.9] at (0,0) {A};
\node[draw, opacity=0.6] at (1,0) {B};`);
  assert.equal(partial, false);
  const op = pic.paths.map((p) => [p.dop, p.fop]);
  assert.deepEqual(op, [[0.3, 0.3], [0.2, 0.5], [0, 0], [0.5, 0.5], [0.4, 0.4], [undefined, undefined]]);
  assert.deepEqual(pic.nodes.map((n) => [n.dop, n.fop, n.top]), [[undefined, 0.3, 0.9], [0.6, 0.6, 0.6]]);
});

test('conditionals in a picture read text macros the document defined', () => {
  const { html } = plain(String.raw`\def\mode{draft}\newcommand{\other}{final}\def\chain{\currentmode}
\begin{document}
\begin{tikzpicture}
\ifthenelse{\equal{\mode}{draft}}{\draw (0,0) -- (1,0);}{\draw (0,0) -- (2,0);}
\ifthenelse{\equal{\other}{draft}}{\draw (0,0) -- (3,0);}{\draw (0,0) -- (4,0);}
\def\here{draft} \ifx\here\mode \draw (0,0) -- (5,0); \fi
\def\currentmode{draft} \ifthenelse{\equal{\chain}{draft}}{\draw (0,0) -- (6,0);}{\draw (0,0) -- (7,0);}
\end{tikzpicture}
\end{document}`);
  const [pic] = models(html, 'data-tikz');
  assert.doesNotMatch(html, /tikz-note/);
  assert.deepEqual(ends(pic), ['1,0', '4,0', '5,0', '6,0']);
});

test('a document macro that copies itself leaves the test undecided instead of growing without end', () => {
  const t0 = Date.now();
  const { html } = plain(String.raw`\def\mode{\mode\mode}
\begin{document}
\begin{tikzpicture}
\ifthenelse{\equal{\mode}{draft}}{\draw (0,0) -- (1,0);}{\draw (0,0) -- (2,0);} \draw (0,0) -- (3,0);
\end{tikzpicture}
\end{document}`);
  assert.match(html, /tikz-note/);
  assert.ok(Date.now() - t0 < 2000, `took ${Date.now() - t0} ms`);
});

test('labels fade with their scope and take their own opacity keys', () => {
  const { pic } = picture(String.raw`\begin{scope}[opacity=0] \node[label=above:A] at (0,0) {B}; \end{scope}
\node[label={[fill opacity=0.4]below:C}] at (1,0) {D};`);
  assert.deepEqual(pic.nodes.map((n) => [n.dop, n.fop, n.top]), [[0, 0, 0], [0, 0, 0], [undefined, undefined, undefined], [undefined, 0.4, 0.4]]);
});

test('fill opacity also fades a node\'s text unless text opacity is given', () => {
  const { pic } = picture(String.raw`\node[fill=blue, fill opacity=0.2] at (0,0) {a};
\node[fill=blue, fill opacity=0.2, text opacity=1] at (1,0) {b};
\begin{scope}[fill opacity=0.5] \node at (2,0) {c}; \end{scope}
\begin{scope}[text opacity=0.7] \node[fill opacity=0.2] at (3,0) {d}; \end{scope}
\node[text opacity=1, opacity=0] at (4,0) {e};`);
  assert.deepEqual(pic.nodes.map((n) => [n.fop, n.top]), [[0.2, 0.2], [0.2, undefined], [0.5, 0.5], [0.2, 0.7], [0, undefined]]);
});

test('pgfplots: axes, ticks, plots from coordinates, tables and expressions, legends', () => {
  const { html } = plain(String.raw`\begin{document}
\begin{tikzpicture}
\begin{axis}[xlabel={$x$}, ylabel={Error}, xmin=0, xmax=2, ymin=0, ymax=4, grid=major, legend pos=north west]
\addplot coordinates {(0,0) (1,1) (2,4)};
\addplot[red, thick, domain=0:2, samples=5] {x^2 + (x>=1)*0};
\addplot[blue, mark=square*] table[x=a, y=b] {
a b
0 1
2 3
};
\draw (axis cs:1,1) -- (axis cs:2,1) node[right] {$1$};
\legend{data, $x^2$, table}
\end{axis}
\end{tikzpicture}
\end{document}`);
  assert.doesNotMatch(html, /tikz-fallback|tikz-note/);
  const [pic] = models(html, 'data-tikz');
  const text = JSON.stringify(pic);
  // the three plots, the grid, the box and the legend are drawn
  assert.ok(pic.paths.length > 20, String(pic.paths.length));
  assert.match(html, /\[I:x\]/); // the x label
  assert.match(html, /\[I:x\^2\]/); // a legend entry
  assert.match(html, />data</);
  // y ticks 0…4 and x ticks 0, 0.5, … 2 as labels
  for (const t of ['0', '1', '2', '4', '0.5']) assert.ok(html.includes(`[I:${t}]`), t);
  // the ylabel is turned on its side
  assert.ok(pic.nodes.some((n) => n.rot === 90));
  assert.ok(!/NaN/.test(text));
});

test('pgfplots: log axes, bars on symbolic coordinates, closed fills and groupplots', () => {
  const log = plain(String.raw`\begin{document}\begin{tikzpicture}
\begin{loglogaxis}[xlabel=$h$]
\addplot coordinates {(0.01,1e-4) (0.1,1e-2) (1,1)};
\end{loglogaxis}\end{tikzpicture}\end{document}`).html;
  assert.doesNotMatch(log, /tikz-fallback|tikz-note/);
  assert.ok(log.includes('[I:10^{-2}]'));
  const bars = plain(String.raw`\begin{document}\begin{tikzpicture}
\begin{axis}[ybar, symbolic x coords={one,two,three}, xtick=data]
\addplot coordinates {(one,1) (two,3) (three,2)};
\addplot coordinates {(one,2) (two,1) (three,2)};
\end{axis}\end{tikzpicture}\end{document}`).html;
  assert.doesNotMatch(bars, /tikz-fallback|tikz-note/);
  assert.match(bars, />two</);
  const [b] = models(bars, 'data-tikz');
  assert.ok(b.paths.filter((p) => p.fill && p.draw).length >= 6);
  const fill = plain(String.raw`\begin{document}\begin{tikzpicture}
\begin{axis}[domain=0:1]
\addplot[red, pattern=north east lines, pattern color=red] {x} \closedcycle;
\addplot[name path=A, domain=0:1] {x};
\addplot[name path=B, domain=0:1] {0};
\addplot[blue!20] fill between[of=A and B];
\end{axis}\end{tikzpicture}\end{document}`).html;
  assert.doesNotMatch(fill, /tikz-fallback|tikz-note/);
  const [f] = models(fill, 'data-tikz');
  assert.ok(f.paths.some((p) => p.pat));
  const group = plain(String.raw`\begin{document}\begin{tikzpicture}
\begin{groupplot}[group style={group size=2 by 1}, width=5cm, height=4cm]
\nextgroupplot[title={left}]
\addplot coordinates {(0,0) (1,1)};
\nextgroupplot[title={right}]
\addplot coordinates {(0,1) (1,0)};
\end{groupplot}\end{tikzpicture}\end{document}`).html;
  assert.doesNotMatch(group, /tikz-fallback|tikz-note/);
  assert.match(group, />left</);
  assert.match(group, />right</);
  // a plot from a file the paper did not ship is left out, and the picture says so
  const missing = plain(String.raw`\begin{document}\begin{tikzpicture}\begin{axis}
\addplot table {nosuchfile.dat};
\end{axis}\end{tikzpicture}\end{document}`).html;
  assert.match(missing, /tikz-note/);
});

test('pgfmath comparisons and logic: <=, >=, ==, !=, && and ||', () => {
  const { evaluate } = Tikz._;
  assert.equal(evaluate('2 <= 2').v, 1);
  assert.equal(evaluate('3 >= 4').v, 0);
  assert.equal(evaluate('1 == 1 && 2 != 3').v, 1);
  assert.equal(evaluate('0 || 1 < 0').v, 0);
  assert.equal(evaluate('2*(0.5<.75) + 3*(0.5>=.75)').v, 2);
  assert.equal(evaluate('3!').v, 6);
});

test('pgfplots: \\addplot+, bar baselines, picture-only axes and node text kept', () => {
  const conv = (body, opts = '') => Tikz._.pgfplotsToTikz(`\\begin{axis}[${opts}]${body}\\end{axis}`);
  const plus = conv('\\addplot+[red] coordinates {(0,0) (1,1)};');
  assert.equal(plus.partial, false);
  assert.match(plus.src, /\\draw\[red\] \(0,0\) -- /);
  // the value axis of a bar chart starts at 0, so the first bar is not flat
  const bars = conv('\\addplot coordinates {(1,10) (2,20)};', 'ybar');
  const heights = [...bars.src.matchAll(/\\filldraw[^\n]*\(([\d.]+),([\d.]+)\) rectangle \(([\d.]+),([\d.]+)\)/g)].map((m) => +m[4] - +m[2]);
  assert.equal(heights.length, 2);
  assert.ok(heights[0] > 2.5 && Math.abs(heights[1] - 2 * heights[0]) < 0.01, String(heights));
  // an axis with only a picture takes the picture's limits
  const pic = conv('\\addplot graphics[xmin=10,xmax=20,ymin=30,ymax=40]{map.png};');
  assert.match(pic.src, /at \(0,0\) \{\\includegraphics/);
  assert.match(pic.src, /\{\$20\$\}/);
  // coordinates in node text stay as written
  const note = conv('\\addplot coordinates {(0,0) (10,10)};\\node at (axis cs:5,5) {Point $(1,2)$};', 'xmin=0,xmax=10,ymin=0,ymax=10');
  assert.match(note.src, /\\node at \([\d.]+,[\d.]+\) \{Point \$\(1,2\)\$\}/);
});

test('pgfplots: plot-level bars, tick labels, row separators, macros and preamble settings', () => {
  const conv = (body, opts = '', ctx) => Tikz._.pgfplotsToTikz(`\\begin{axis}[${opts}]${body}\\end{axis}`, ctx);
  const hbar = conv('\\addplot[xbar] coordinates {(10,1) (20,2)};');
  const boxes = [...hbar.src.matchAll(/\\filldraw[^\n]*\(([\d.]+),([\d.]+)\) rectangle \(([\d.]+),([\d.]+)\)/g)];
  assert.equal(boxes.length, 2);
  assert.ok(boxes.every((m) => +m[1] === 0 && +m[3] > 3), 'horizontal bars from 0');
  const ticks = conv('\\addplot coordinates {(0,0) (2,2)};', 'xmin=1,xmax=2,xtick={0,1,2},xticklabels={zero,one,two}');
  assert.deepEqual(ticks.src.match(/\{(zero|one|two)\}/g), ['{one}', '{two}']);
  const rows = conv('\\addplot[red] table[row sep=\\\\] {x y\\\\0 0\\\\1 1\\\\};');
  assert.equal(rows.partial, false);
  assert.match(rows.src, /\\draw\[red\]/);
  const mac = Tikz._.pgfplotsToTikz('\\def\\a{2}\\pgfmathsetmacro{\\b}{\\a*2}\\begin{axis}\\addplot[red] coordinates {(0,0) (1,\\a) (2,\\b)};\\end{axis}');
  assert.match(mac.src, /\\draw\[red\] \(0,0\) -- \([\d.]+,3\) -- \(6\.87,6\)/);
  const pre = conv('\\addplot[red] coordinates {(0,0) (1,1)};', '', { styles: 'compat=1.18,xmin=0,xmax=10,ymin=0,ymax=10' });
  assert.match(pre.src, /\\draw\[red\] \(0,0\) -- \(0\.687,0\.6\)/);
  assert.equal(Tikz._.evaluate('1 || 0 && 0').v, 1);
});

test('pgfplots: scatter plots, log tick values, macros redefined between plots', () => {
  const conv = (body, opts = '', env = 'axis') => Tikz._.pgfplotsToTikz(`\\begin{${env}}[${opts}]${body}\\end{${env}}`);
  const dots = conv('\\addplot[only marks] coordinates {(0,0) (1,1)};');
  assert.equal((dots.src.match(/circle/g) || []).length, 2);
  assert.doesNotMatch(dots.src, /\(0,0\) -- \(6\.87,6\)/);
  const log = conv('\\addplot coordinates {(1,1) (100,2)};', 'xmin=1,xmax=100,xtick={2,5,10,20,50}', 'semilogxaxis');
  for (const l of ['{$2$}', '{$5$}', '{$10^{1}$}', '{$20$}', '{$50$}']) assert.ok(log.src.includes(l), l);
  const re = Tikz._.pgfplotsToTikz('\\begin{axis}[ymin=0,ymax=10]\\def\\a{1}\\addplot[red] coordinates {(0,0) (1,\\a)};\\def\\a{10}\\addplot[blue] coordinates {(0,0) (1,\\a)};\\end{axis}');
  assert.match(re.src, /\\draw\[red\] \(0,0\) -- \(6\.87,0\.6\)/);
  assert.match(re.src, /\\draw\[blue\] \(0,0\) -- \(6\.87,6\)/);
});

test('pgfplots: draw=none helper paths and \\pgfplotsset in source order', () => {
  const helper = Tikz._.pgfplotsToTikz('\\begin{axis}\\addplot[draw=none,name path=A] coordinates {(0,0) (1,1)};\\addplot[red,name path=B] coordinates {(0,1) (1,2)};\\addplot[blue!20] fill between[of=A and B];\\end{axis}');
  assert.equal(helper.partial, false);
  assert.equal((helper.src.match(/\\draw\[(black|red)\] \(0,/g) || []).length, 1);
  assert.match(helper.src, /\\fill\[fill=blue!20\]/);
  const order = Tikz._.pgfplotsToTikz('\\pgfplotsset{ymin=0,ymax=1}\\begin{axis}\\addplot[red] coordinates {(0,0) (1,1)};\\end{axis}\\pgfplotsset{ymax=10}\\begin{axis}\\addplot[blue] coordinates {(0,0) (1,1)};\\end{axis}');
  assert.match(order.src, /\\draw\[red\] \(0,0\) -- \(6\.87,6\)/);
  assert.match(order.src, /\\draw\[blue\] \(0,0\) -- \(6\.87,0\.6\)/);
});

test('pgfplots: gaps in curves, \\pgfplotsextra, every axis plot styles, unfilled outlines', () => {
  const conv = (body, opts = '') => Tikz._.pgfplotsToTikz(`\\begin{axis}[${opts}]${body}\\end{axis}`);
  const root = conv('\\addplot[red,domain=-1:1,samples=5] {sqrt(x)};');
  assert.equal(root.partial, false);
  assert.match(root.src, /\\draw\[red\] \(0,0\) -- \([\d.]+,[\d.]+\) -- \(6\.87,6\)/);
  const jump = conv('\\addplot[red,unbounded coords=jump] coordinates {(0,0) (1,1) (2,nan) (3,1) (4,0)};');
  assert.equal((jump.src.match(/\\draw\[red\]/g) || []).length, 2);
  const extra = conv('\\pgfplotsextra{\\draw (0,0);}\\addplot[red] coordinates {(0,0) (1,1)};');
  assert.match(extra.src, /\\draw\[red\]/);
  const every = conv('\\addplot coordinates {(0,0) (1,1)};', 'every axis plot/.append style={no marks,thick}');
  assert.match(every.src, /\\draw\[blue,thick\]/);
  assert.doesNotMatch(every.src, /circle/);
  const cc = conv('\\addplot[draw=none,fill=blue] coordinates {(0,0) (1,1)} \\closedcycle;');
  assert.match(cc.src, /\\filldraw\[draw=none,fill=blue\]/);
});

test('pgfplots: legend entries option, reversed axes, gaps in tables and on log axes', () => {
  const conv = (body, opts = '', env = 'axis') => Tikz._.pgfplotsToTikz(`\\begin{${env}}[${opts}]${body}\\end{${env}}`);
  const leg = conv('\\addplot[red] coordinates {(0,0) (1,1)};\\addplot[blue] coordinates {(0,1) (1,0)};', 'legend entries={One,Two}');
  assert.match(leg.src, /\{One\}/);
  assert.match(leg.src, /\{Two\}/);
  const own = conv('\\addplot[red] coordinates {(0,0) (1,1)};\\legend{Mine}', 'legend entries={One}');
  assert.match(own.src, /\{Mine\}/);
  assert.doesNotMatch(own.src, /\{One\}/);
  const rev = conv('\\addplot[red] coordinates {(0,0) (1,1)};', 'xmin=0,xmax=1,ymin=0,ymax=1,x dir=reverse');
  assert.equal(rev.partial, false);
  assert.match(rev.src, /\\draw\[red\] \(6\.87,0\) -- \(0,6\)/);
  assert.match(rev.src, /at \(6\.87,0\) \{\$0\$\}/);
  const table = conv('\\addplot[red] table {\nx y\n0 0\n1 1\n2 nan\n3 1\n4 0\n};', 'unbounded coords=jump');
  assert.equal((table.src.match(/\\draw\[red\]/g) || []).length, 2);
  const log = conv('\\addplot[red] coordinates {(1,1) (2,2) (3,-1) (4,3) (5,4)};', 'unbounded coords=jump', 'semilogyaxis');
  assert.equal((log.src.match(/\\draw\[red\]/g) || []).length, 2);
});

test('pgfplots: error bars and stacked bars fall back instead of drawing misleading data', () => {
  const fixtures = {
    "err": "\\begin{axis}\\addplot[red,error bars/.cd,y dir=both,y explicit] coordinates {(1,10) +- (0,2) (2,12) +- (0,3)};\\end{axis}",
    "rawErr": "\\begin{axis}\\addplot[red] coordinates {(1,10) +- (0,2) (2,12) +- (0,3)};\\end{axis}",
    "tab": "\\begin{axis}\\addplot[red] table[x=x,y=y,y error=err] {x y err\n1 10 2\n2 12 3\n};\\end{axis}",
    "stack": "\\begin{axis}[ybar stacked]\\addplot[red] coordinates {(1,2) (2,3)};\\end{axis}",
    "control": "\\begin{axis}\\addplot[red] coordinates {(1,10) (2,12)};\\end{axis}",
    "asymmetric": "\\begin{axis}\\addplot[red] coordinates {(1,10) [meta] += (0,2) -= (0,1) (2,12) +- (0,3)};\\end{axis}",
    "inherited": "\\begin{axis}[every axis plot/.append style={error bars/y dir=both,error bars/y fixed=2}]\\addplot[red] coordinates {(1,10) (2,12)};\\end{axis}",
    "stackPlots": "\\begin{axis}[stack plots=y]\\addplot[red] coordinates {(1,1) (2,2)} \\closedcycle;\\addplot[blue] coordinates {(1,1) (2,2)} \\closedcycle;\\end{axis}",
    "mixed": "\\begin{axis}\\addplot[red] coordinates {(1,10) +- (0,2)};\\end{axis}\\node at (3,8) {Label};\\draw (0,0)--(5,5);",
    "group": "\\begin{groupplot}[group style={group size=2 by 1}]\\nextgroupplot\\addplot[red] coordinates {(1,1) (2,2)};\\nextgroupplot\\addplot[blue,error bars/.cd,y dir=both,y explicit] coordinates {(1,1) +- (0,1)};\\end{groupplot}"
  };
  for (const [name, src] of Object.entries(fixtures)) {
    if (name === 'control') continue;
    const converted = Tikz._.pgfplotsToTikz(src);
    assert.equal(converted.partial, true, name);
    assert.equal(converted.omit, true, name);
    const { html } = plain('\\begin{document}\\begin{tikzpicture}' + src + '\\end{tikzpicture}\\end{document}');
    assert.match(html, /tikz-fallback/, name);
    assert.match(html, /<summary>Source<\/summary>/, name);
    assert.doesNotMatch(html, /data-tikz=/, name);
  }
  const converted = Tikz._.pgfplotsToTikz(fixtures.control);
  assert.equal(converted.partial, false);
  assert.match(converted.src, /\\draw\[red\]/);
  const unstacked = Tikz._.pgfplotsToTikz('\\begin{axis}[stack plots=false]\\addplot[red] coordinates {(1,1) (2,2)};\\end{axis}');
  assert.equal(unstacked.partial, false);
});

test('pgfplots: only active error-bar directions hide ordinary plots', () => {
  const points = String.raw`\addplot[red] coordinates {(0,1) (1,2)};`;
  const fixtures = [
    String.raw`\begin{axis}[error bars/y dir=none]${points}\end{axis}`,
    String.raw`\begin{axis}\addplot[red,error bars/.cd,y dir=none] coordinates {(0,1) (1,2)};\end{axis}`,
    String.raw`\pgfplotsset{error bars/error bar style={red}}\begin{axis}[x dir=reverse]${points}\end{axis}`,
  ];
  for (const src of fixtures) {
    const { html } = plain(String.raw`\begin{document}\begin{tikzpicture}${src}\end{tikzpicture}\end{document}`);
    assert.match(html, /data-tikz=/);
    assert.doesNotMatch(html, /tikz-fallback/);
  }
  const enabled = String.raw`\begin{axis}\addplot[red,/pgfplots/error bars/.cd,y dir=both,y fixed=.25] coordinates {(0,1) (1,2)};\end{axis}`;
  assert.equal(Tikz._.pgfplotsToTikz(enabled).omit, true);
});

test('pgfplots: qualified stacked-bar keys fall back to source', () => {
  for (const key of ['/pgfplots/ybar stacked', '/pgfplots/xbar stacked=minus']) {
    const src = String.raw`\begin{document}\begin{tikzpicture}\begin{axis}[${key}]\addplot[red] coordinates {(1,2) (2,3)};\addplot[blue] coordinates {(1,3) (2,4)};\end{axis}\end{tikzpicture}\end{document}`;
    const { html } = plain(src);
    assert.match(html, /tikz-fallback/, key);
    assert.match(html, /<summary>Source<\/summary>/, key);
    assert.doesNotMatch(html, /data-tikz=/, key);
  }
});

test('tikzpicture: \\foreach inside a path is written out as the path operations it stands for', () => {
  const { html } = plain(String.raw`\begin{document}
\begin{tikzpicture}
  \draw (0,0) \foreach \x in {1,2,3} { -- (\x,\x) };
  \draw (0,1) node {} \foreach \a/\b [count=\n] in {1/2,3/4} { -- (\a,\b) node {\n} };
\end{tikzpicture}
\end{document}`);
  assert.doesNotMatch(html, /tikz-note|tikz-fallback/);
  const [m] = models(html, 'data-tikz');
  assert.deepEqual(m.paths[0].segs, [['M', [0, 0]], ['L', [1, 1]], ['L', [2, 2]], ['L', [3, 3]]]);
  assert.deepEqual(m.paths[1].segs.map((s) => s[1]), [[0, 1], [1, 2], [3, 4]]);
  // count=\i from 5 numbers the copies from 5
  const from = plain(String.raw`\begin{document}
\begin{tikzpicture}
  \draw (0,0) \foreach \x [count=\i from 5] in {2,4} { -- (\x,\i) node {count\i} };
\end{tikzpicture}
\end{document}`).html;
  assert.doesNotMatch(from, /tikz-note|tikz-fallback/);
  assert.deepEqual(models(from, 'data-tikz')[0].paths[0].segs.map((s) => s[1]), [[0, 0], [2, 5], [4, 6]]);
  assert.match(from, /count5/);
  // a transformation inside a pass is that pass's: not read here, so the picture says so
  const shifted = plain(String.raw`\begin{document}
\begin{tikzpicture}
  \draw (0,0) \foreach \x in {1,2} {[xshift=1cm] -- (\x,0)} -- (3,0);
\end{tikzpicture}
\end{document}`).html;
  assert.match(shifted, /tikz-note|tikz-fallback/);
  assert.match(from, /count6/);
});

test('tikzpicture: a paper\'s macros with delimited arguments, inside and outside the picture, draw', () => {
  const { html } = plain(String.raw`\def \spot #1 (#2,#3){
  \node[draw] (#1) at (#2, #3) {#1};
}
\def \link(#1,#2){ (#1) edge (#2) }
\def\frame (#1) (#2){\draw (#1) rectangle (#2);}
\def\scene{\spot a (0,0)
  \spot b (2,1)}
\begin{document}
\begin{tikzpicture}
  \def\boxed[#1,#2]{\node at (#1,#2) {box};}
  \def\big{\node[circle]}
  \scene
  \path \link(a,b);
  \frame
     (a.south west)
     (b.north east)
  \boxed[1,3]
  \big (c) at (4,0) {c};
\end{tikzpicture}
\end{document}`);
  assert.doesNotMatch(html, /tikz-note|tikz-fallback/);
  const [m] = models(html, 'data-tikz');
  assert.deepEqual(['a', 'b', 'c'].map((n) => m.nodes.find((x) => x.name === n).at), [[0, 0], [2, 1], [4, 0]]);
  assert.ok(m.nodes.some((x) => !x.name && x.at && x.at[0] === 1 && x.at[1] === 3), 'the node of \\boxed[1,3]');
  assert.equal(m.nodes.find((x) => x.name === 'c').shape, 'circle');
  // a space in the parameter text ends an argument; a macro that only names such a start is followed
  const more = plain(String.raw`\def\base{\node[circle]}\def\alias{\base}
\begin{document}
\begin{tikzpicture}
  \def\putlabel[#1 #2]{\node at (0,0) {#1/#2};}
  \putlabel[Alpha Beta]
  \alias (d) at (4,2) {Delta};
\end{tikzpicture}
\end{document}`).html;
  assert.doesNotMatch(more, /tikz-note|tikz-fallback/);
  assert.match(more, /Alpha\/Beta/);
  assert.match(more, /Delta/);
  const d = models(more, 'data-tikz')[0].nodes.find((x) => x.name === 'd');
  assert.deepEqual([d.at, d.shape], [[4, 2], 'circle']);
  // a command is one token for a delimiter; a text macro starting with a number macro stays text
  const tok = plain(String.raw`\def\foo{Alpha}\def\one{1}\newcommand{\labeltext}[1][World]{\one Hello #1}
\begin{document}
\begin{tikzpicture}
  \def\putlabel#1o{\node at (0,0) {#1};}
  \putlabel\foo o
  \node at (0,1) {\labeltext};
  \node at (0,2) {\labeltext[Earth]};
\end{tikzpicture}
\end{document}`).html;
  assert.match(tok, /Alpha/);
  assert.match(tok, /1Hello World/);
  assert.match(tok, /1Hello Earth/);
  assert.doesNotMatch(tok, /\[Earth\]/);
});

// --- circle and arc radii with x= / y= units ---------------------------------

/** Width and height (cm) of the first path of a picture, from its segment end points. */
function pathBox(body, opts = '') {
  const m = models(Tikz.tikzpicture(`${opts}${body}`, { math: (t) => t, text: (t) => t }), 'data-tikz')[0];
  const pts = m.paths[0].segs.filter((g) => g[0] === 'C' || g[0] === 'M').map((g) => g[g.length - 1]);
  const xs = pts.map((p) => p[0]); const ys = pts.map((p) => p[1]);
  return [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
}
const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 0.01, `${msg}: ${a} vs ${b}`); // the model rounds to 0.01
const PT = 2.54 / 72.27; // cm

test('circle: a radius with a unit ignores x= and y=', () => {
  for (const body of [String.raw`\fill (0,0) circle (2pt);`, String.raw`\fill (0,0) circle [radius=2pt];`]) {
    const plainBox = pathBox(body);
    const custom = pathBox(body, '[x=11cm,y=70cm]');
    near(custom[0], plainBox[0], 'width');
    near(custom[1], plainBox[1], 'height');
    near(custom[0], 4 * PT, 'diameter');
  }
});

test('circle: a unitless radius scales with x= and y=', () => {
  const [w, h] = pathBox(String.raw`\draw (0,0) circle (0.5);`, '[x=2cm,y=3cm]');
  near(w, 2, 'width');
  near(h, 3, 'height');
  const [w2, h2] = pathBox(String.raw`\draw (0,0) ellipse [x radius=1, y radius=0.5];`, '[x=2cm,y=3cm]');
  near(w2, 4, 'x radius');
  near(h2, 3, 'y radius');
});

test('TeXglass compatibility, not TikZ: circle (2pt and 1) draws each axis by its own rule', () => {
  // native TikZ takes one radius for circle and refuses to mix dimensioned and unitless radii
  const [w, h] = pathBox(String.raw`\draw (0,0) circle (2pt and 1);`, '[x=11cm,y=3cm]');
  near(w, 4 * PT, 'dimensioned x radius');
  near(h, 6, 'unitless y radius');
});

test('arc and circle: unitless radii use the whole x= and y= vectors', () => {
  const m = models(Tikz.tikzpicture(String.raw`[x={(1cm,1cm)},y={(0cm,2cm)}]\draw (0,0) arc (0:90:1) -- (-1cm,1cm);`, { math: (t) => t, text: (t) => t }), 'data-tikz')[0];
  const segs = m.paths[0].segs;
  const arcEnd = segs.filter((g) => g[0] === 'C').pop()[3];
  near(arcEnd[0], -1, 'arc end x'); // y - x = (-1, 1), as in native TikZ
  near(arcEnd[1], 1, 'arc end y');
  const last = segs[segs.length - 1][1];
  near(last[0], -1, 'line end x');
  near(last[1], 1, 'line end y');
  // a circle of radius 1 around the origin passes through x and y
  const c = models(Tikz.tikzpicture(String.raw`[x={(1cm,1cm)},y={(0cm,2cm)}]\draw (0,0) circle (1);`, { math: (t) => t, text: (t) => t }), 'data-tikz')[0];
  const pts = c.paths[0].segs.filter((g) => g[0] === 'C').map((g) => g[3]);
  assert.ok(pts.some((p) => Math.abs(p[0] - 1) < 0.01 && Math.abs(p[1] - 1) < 0.01), 'through x');
  assert.ok(pts.some((p) => Math.abs(p[0]) < 0.01 && Math.abs(p[1] - 2) < 0.01), 'through y');
});

test('arc: unitless radii follow x= and y=, radii with units do not', () => {
  // quarter arc from angle 0 to 90 around the centre (-rx, 0): spans rx by ry
  const [w, h] = pathBox(String.raw`\draw (0,0) arc (0:90:1);`, '[x=2cm,y=3cm]');
  near(w, 2, 'unitless width');
  near(h, 3, 'unitless height');
  const [w1, h1] = pathBox(String.raw`\draw (0,0) arc [start angle=0, end angle=90, x radius=1, y radius=0.5];`, '[x=2cm,y=3cm]');
  near(w1, 2, 'x radius');
  near(h1, 1.5, 'y radius');
  const [w2, h2] = pathBox(String.raw`\draw (0,0) arc (0:90:1cm);`, '[x=2cm,y=3cm]');
  const [w3, h3] = pathBox(String.raw`\draw (0,0) arc (0:90:1cm);`);
  near(w2, w3, 'dimensioned width');
  near(h2, h3, 'dimensioned height');
  near(w2, 1, 'dimensioned radius');
});
