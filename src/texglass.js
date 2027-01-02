/*
 * TeXglass — render LaTeX documents to HTML, the way a Markdown previewer
 * renders Markdown.
 *
 * The converter is a small, forgiving, single-file LaTeX-to-HTML translator.
 * It does not try to be TeX: it understands the commands that matter for
 * reading mathematical writing (sectioning, math, theorem-like environments,
 * \label/\ref, lists, footnotes, bibliographies, simple tables) and falls back
 * to showing the content of anything it does not know.
 *
 * Math is handed to a pluggable `renderMath(tex, displayMode, macros)`
 * function (KaTeX in the browser and in the CLI).
 *
 * Cross references are resolved with two passes: the first pass numbers
 * everything and collects labels, citations and the table of contents; the
 * second pass renders with that information, so forward references work.
 *
 * Works in the browser (window.TeXglass) and in Node (require).
 */
(function (root, factory) {
  // The BibTeX reader (src/bib.js) is looked up when needed, so it may load after this file.
  if (typeof module === 'object' && module.exports) module.exports = factory(() => require('./bib.js'));
  else root.TeXglass = factory(() => root.TeXglassBib);
})(typeof self !== 'undefined' ? self : this, function (loadBib) {
  'use strict';

  /** src/bib.js, or null where it is not available. */
  const bibReader = () => {
    try {
      return (loadBib && loadBib()) || null;
    } catch (e) {
      return null;
    }
  };

  // ---------------------------------------------------------------------------
  // Small helpers
  // ---------------------------------------------------------------------------

  /** A data-tex attribute holding a formula's LaTeX as written, for copying it from the page. */
  const texAttr = (tex) => {
    const t = String(tex).replace(/\\label\s*(?:\[[^\]]*\]\s*)?\{(?:[^{}]|\{[^{}]*\})*\}/g, '').replace(/\\(nonumber|notag)\b[ \t]*/g, '').replace(/[ \t]+$/gm, '').trim();
    return t ? ` data-tex="${escapeHtml(t)}"` : '';
  };

  /**
   * A picture drawn only in part, or not at all, keeps its LaTeX source in
   * data-tg-source, so a host with a TeX installation can draw it instead
   * (src/texfallback.js). Pictures drawn in full carry nothing extra.
   */
  const withSource = (html, env, body) =>
    /class="(?:tikz-note|graphic-placeholder)|tikz-fallback/.test(html)
      ? html.replace(/^<(span|div)\b/, (m) => `${m} data-tg-source="${escapeHtml(`\\begin{${env}}${body}\\end{${env}}`)}"`)
      : html;

  /**
   * The arguments of \multirow{rows}[struts]{width}[fixup]{text} (the multirow
   * package), read from i (just after the name): the rows, the text and where
   * it ends, or null. A negative count (rows above) is drawn as one row.
   */
  function multirowArgs(src, i) {
    const n = readArg(src, i);
    if (!/^\s*-?\d+\s*$/.test(n.content)) return null;
    let j = n.end;
    const o1 = readOpt(src, j);
    if (o1) j = o1.end;
    j = readArg(src, j).end; // the width
    const o2 = readOpt(src, j);
    if (o2) j = o2.end;
    const text = readArg(src, j);
    return { rows: Math.max(1, parseInt(n.content, 10)), text: text.content, end: text.end };
  }

  const escapeHtml = (s) =>
    String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

  const stripTags = (html) =>
    String(html)
      .replace(/<[^>]*>/g, '')
      .replace(/&nbsp;/g, ' ')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&amp;/g, '&');

  const isLetter = (c) => c !== undefined && /[A-Za-z@]/.test(c);

  /** The diagram module (src/tikz.js), if it is loaded. */
  function tikz() {
    if (typeof module === 'object' && module.exports && typeof require === 'function') {
      try { return require('./tikz.js'); } catch (e) { return null; }
    }
    return typeof self !== 'undefined' && self.TeXglassTikz ? self.TeXglassTikz : null;
  }


  // --- live parameters (texglass.sty \tgparam, \tgvalue; src/params.js) ---------

  const NUMBER_RE = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?$/i;
  // Commands LaTeX already has, which \tgparam leaves alone (\@ifundefined in texglass.sty)
  const LATEX_HAS = /^(a|b|c|d|H|i|j|k|l|L|o|O|P|r|S|t|u|v|aa|AA|ae|AE|oe|OE|ss|dh|DH|dj|DJ|ng|NG|th|TH|arg|cos|cot|coth|csc|deg|det|dim|exp|gcd|hom|inf|ker|lg|lim|ln|log|max|min|Pr|sec|sin|sinh|sup|tan|tanh|to|top|wp|ell|hbar|Re|Im|aleph|beth|mho|bot|vee|wedge|cap|cup|div|mid|ne|neq|le|leq|ge|geq|ll|gg|in|ni|pm|mp|cdot|times|star|ast|circ|bullet|prime|forall|exists|emptyset|nabla|partial|infty|sum|prod|int|oint|sqrt|frac|over|left|right|big|Big|line|par|item|label|ref|cite|text|mbox|hat|bar|vec|dot|ddot|tilde|check|breve|acute|grave|alpha|beta|gamma|delta|epsilon|varepsilon|zeta|eta|theta|vartheta|iota|kappa|lambda|mu|nu|xi|pi|varpi|rho|varrho|sigma|tau|upsilon|phi|varphi|chi|psi|omega|Gamma|Delta|Theta|Lambda|Xi|Pi|Sigma|Upsilon|Phi|Psi|Omega)$/;
  const GREEK = /^(alpha|beta|gamma|delta|epsilon|varepsilon|zeta|eta|theta|vartheta|iota|kappa|lambda|mu|nu|xi|pi|varpi|rho|varrho|sigma|tau|upsilon|phi|varphi|chi|psi|omega|Gamma|Delta|Theta|Lambda|Xi|Pi|Sigma|Upsilon|Phi|Psi|Omega)$/;

  /** A step of about a hundredth of the range, rounded to 1, 2 or 5 times a power of ten. */
  function niceStep(range) {
    if (!(range > 0)) return 1;
    const raw = range / 100;
    const pow = Math.pow(10, Math.floor(Math.log10(raw)));
    const f = raw / pow;
    return (f >= 5 ? 5 : f >= 2 ? 2 : 1) * pow;
  }

  /**
   * \tgparam[start]{name}{min}{max} or \tgparam[start=2, step=0.5, label={$p$}]{name}{min}{max}
   * at src[i] (just after the command name): { param, end }, param null if it makes no sense.
   */
  function readParam(src, i) {
    const o = readOpt(src, i);
    const n = readArg(src, o ? o.end : i);
    const lo = readArg(src, n.end);
    const hi = readArg(src, lo.end);
    const name = n.content.trim().replace(/^\\/, '');
    const min = lo.content.trim();
    const max = hi.content.trim();
    if (!/^[A-Za-z]+$/.test(name) || !NUMBER_RE.test(min) || !NUMBER_RE.test(max) || +min >= +max) return { param: null, end: hi.end };
    const p = { name, min, max, start: null, step: null, label: null };
    const opt = o ? o.content.trim() : '';
    if (opt.includes('=')) {
      for (const part of splitTop(opt, (s, k) => (s[k] === ',' ? 1 : 0))) {
        const m = /^\s*(start|step|label)\s*=\s*([\s\S]*?)\s*$/.exec(part);
        if (m) p[m[1]] = m[2].replace(/^\{([\s\S]*)\}$/, '$1').trim();
      }
    } else if (opt) p.start = opt;
    if (p.start !== null && !NUMBER_RE.test(p.start)) p.start = null;
    if (p.step !== null && !(NUMBER_RE.test(p.step) && +p.step > 0)) p.step = null;
    if (p.start !== null) p.start = String(Math.min(+max, Math.max(+min, +p.start)));
    return { param: p, end: hi.end };
  }

  /** Every \tgparam of the document, by name (the first one of each name counts). */
  function scanParams(src) {
    const out = new Map();
    for (const m of src.matchAll(/\\tgparam(?![A-Za-z@])/g)) {
      const r = readParam(src, m.index + m[0].length);
      if (r.param && !out.has(r.param.name)) out.set(r.param.name, r.param);
    }
    return out;
  }

  /** Set the definitions of \name in TeX code (\def, \newcommand, \pgfmathsetmacro …) to value. */
  function setDefinitions(tex, name, value) {
    const cs = '\\\\' + name + '(?![A-Za-z@])';
    return tex
      .replace(new RegExp('(\\\\(?:[egx]?def)\\s*' + cs + '\\s*)\\{(?:[^{}]|\\{[^{}]*\\})*\\}', 'g'), (_, a) => `${a}{${value}}`)
      .replace(new RegExp('(\\\\(?:newcommand|renewcommand|providecommand)\\*?\\s*(?:\\{\\s*' + cs + '\\s*\\}|' + cs + ')\\s*)\\{(?:[^{}]|\\{[^{}]*\\})*\\}', 'g'), (_, a) => `${a}{${value}}`)
      .replace(new RegExp('(\\\\pgfmath(set|truncate)macro\\s*(?:\\{\\s*' + cs + '\\s*\\}|' + cs + ')\\s*)\\{(?:[^{}]|\\{[^{}]*\\})*\\}', 'g'),
        (_, a, kind) => `${a}{${kind === 'truncate' ? Math.trunc(+value) : value}}`);
  }

  // the brace of cases around a grid of pictures, stretched to its height
  const CASES_BRACE = '<svg class="diagram-brace" viewBox="0 0 10 100" preserveAspectRatio="none" aria-hidden="true">' +
    '<path d="M9 1 Q4 1 4 8 L4 42 Q4 50 1 50 Q4 50 4 58 L4 92 Q4 99 9 99" fill="none" stroke="currentColor" stroke-width="1.2" vector-effect="non-scaling-stroke"/></svg>';
  const DIAGRAM_RE = /\\begin\s*\{(tikzcd|tikzpicture|diagram|picture|xy)\}|\\xymatrix(?![A-Za-z])|\\xy(?![A-Za-z])/;

  // --- diagrams inside maths: where they end, unwrapping, balancing ----------

  /**
   * A \left or \right whose partner is on the other side of a diagram
   * (t_S\left( <picture> \right)): drawn as a big delimiter on its own.
   */
  function loneDelimiters(t) {
    const re = /(?<!\\)\\(left|right)(?![A-Za-z@])\s*(\\[A-Za-z]+|\\[{}|]|[^\s\\])/g;
    // matched pairs are left alone; the rest become \Biggl and \Biggr
    const pairs = new Set();
    const stack = [];
    for (const m of t.matchAll(re)) {
      if (m[1] === 'left') stack.push(m.index);
      else if (stack.length) { pairs.add(stack.pop()); pairs.add(m.index); }
    }
    if (!stack.length && pairs.size === [...t.matchAll(re)].length) return middles(t);
    let out = '';
    let last = 0;
    for (const m of t.matchAll(re)) {
      if (pairs.has(m.index)) continue;
      out += t.slice(last, m.index) + (m[2] === '.' ? '' : `\\Bigg${m[1] === 'left' ? 'l' : 'r'}${m[2]}`);
      last = m.index + m[0].length;
    }
    return middles(out + t.slice(last));
  }

  /** A \middle whose \left is on the other side of a diagram: a big relation on its own. */
  function middles(t) {
    if (!/\\middle(?![A-Za-z])/.test(t)) return t;
    let depth = 0;
    return t.replace(/(?<!\\)\\(left|right|middle)(?![A-Za-z@])/g, (m, w) => {
      if (w === 'left') depth++;
      else if (w === 'right') depth = Math.max(0, depth - 1);
      else if (!depth) return '\\Biggm';
      return m;
    });
  }

  /** Where the diagram starting at match m of DIAGRAM_RE in s ends. */
  function diagramEnd(s, m) {
    const at = m.index + m[0].length;
    if (m[1]) return findEnvEnd(s, at, m[1]).end;
    if (m[0] === '\\xy') { const e = xyEnd(s, at); return e < 0 ? s.length : e + '\\endxy'.length; }
    const open = s.indexOf('{', at);
    if (open < 0) return s.length;
    let depth = 0;
    for (let k = open; k < s.length; k++) {
      if (s[k] === '\\') { k++; continue; }
      if (s[k] === '{') depth++;
      else if (s[k] === '}' && --depth === 0) return k + 1;
    }
    return s.length;
  }

  /** Where the \\endxy that closes an \\xy starting at i is (-1: none). */
  function xyEnd(s, i) {
    const re = /\\endxy(?![A-Za-z])/g;
    re.lastIndex = i;
    const m = re.exec(s);
    return m ? m.index : -1;
  }

  /**
   * A piece of math cut out from around a diagram may hold half of a group
   * (\fbox{ … }, \left( … \right)); drop the unmatched halves.
   */
  function balanceMath(t) {
    const drop = new Set();
    const open = [];
    for (let k = 0; k < t.length; k++) {
      if (t[k] === '\\') { k++; continue; }
      if (t[k] === '{') open.push(k);
      else if (t[k] === '}') { if (open.length) open.pop(); else drop.add(k); }
    }
    for (const k of open) drop.add(k);
    let out = '';
    for (let k = 0; k < t.length; k++) if (!drop.has(k)) out += t[k];
    if (open.length) out = out.replace(/\\(fbox|mbox|hbox|vbox|vcenter|text|boxed|raisebox|scalebox|resizebox|makebox|framebox|colorbox)\s*(\{[^{}]*\}\s*|\[[^\]]*\]\s*)*$/, '');
    // row and column breaks belonged to an outer layout
    if (!/\\begin\b/.test(out)) out = out.replace(/\\\\(\s*\[[^\]]*\])?/g, ' ').replace(/(^|[^\\])&/g, '$1 ');
    const lefts = (out.match(/\\left(?![a-z])/g) || []).length;
    const rights = (out.match(/\\right(?![a-z])/g) || []).length;
    if (lefts !== rights) out = out.replace(/\\(left|right)(?![a-z])\s*\.?/g, '');
    return out;
  }

  /**
   * Remove wrappers such as \begin{array}{c} … \end{array} or gathered around
   * diagrams (they would be cut in half), turning their row breaks into spaces.
   */
  function unwrapDiagrams(tex) {
    const re = /\\begin\s*\{(array|gathered|aligned|matrix|split|minipage)(\*?)\}/g;
    let m;
    for (let guard = 0; guard < 50 && (m = re.exec(tex)); guard++) {
      const name = m[1] + m[2];
      const e = findEnvEnd(tex, m.index + m[0].length, name);
      let body = tex.slice(m.index + m[0].length, e.contentEnd);
      if (!DIAGRAM_RE.test(body)) continue;
      if (m[1] === 'array') body = body.replace(/^\s*\{[^}]*\}/, '');
      // a minipage around pictures in a display: its position and width
      if (m[1] === 'minipage') body = body.replace(/^\s*(?:\[[^\]]*\]\s*)*\{[^{}]*\}/, '');
      // a table (columns or rules) is drawn as a grid by mathWithDiagrams
      if (/^(?:array|matrix)$/.test(name) && isDiagramGrid(body)) continue;
      // row breaks outside the diagrams become spaces
      let out = '';
      let rest = body;
      for (let d; (d = DIAGRAM_RE.exec(rest)); ) {
        const end = diagramEnd(rest, d);
        out += rest.slice(0, d.index).replace(/\\\\(\[[^\]]*\])?|&/g, ' ') + rest.slice(d.index, end);
        rest = rest.slice(end);
      }
      out += rest.replace(/\\\\(\[[^\]]*\])?|&/g, ' ');
      tex = tex.slice(0, m.index) + out + tex.slice(e.end);
      re.lastIndex = m.index;
    }
    return tex;
  }

  /** An array or matrix body with columns or rules around its diagrams: kept as a grid. */
  function isDiagramGrid(body) {
    const rows = splitTop(body, rowSep);
    return /\\[hc]line(?![A-Za-z])/.test(body) || rows.some((r) => splitTop(r, cellSep).length > 1);
  }

  /**
   * Whether a label on side a(bove), b(elow), l(eft) or r(ight) of an arrow
   * going dx columns right and dy rows down is where tikzcd puts it: on the
   * left of the arrow's way (else it needs a ').
   */
  /**
   * pb-diagram arrow parts (`..` dotted, `=` double, `!` invisible shaft; `-` no head,
   * `<>` both heads, `A` two heads, `'` `` ` `` half heads; tails `V` `J` `L` `T`; the label
   * at part 1, 2 or 3 of 4) as tikzcd keys, with the label's position (`label`, a digit or
   * ''); null for parts tikzcd cannot draw (the squiggle tail `S`, anything unknown).
   */
  function pbArrowParts(parts) {
    const keys = [];
    keys.label = '';
    const MAP = { '..': 'dotted', '--': 'dashed', '=': 'Rightarrow', '!': 'phantom', '-': 'dash', '<>': '<->', A: 'two heads', "'": 'harpoon', '`': "harpoon'", V: 'tail', J: 'hook', L: "hook'", T: 'maps to' };
    for (let i = 0; i < parts.length;) {
      if (/[1-3]/.test(parts[i])) { keys.label = parts[i++]; continue; }
      const two = parts.slice(i, i + 2);
      const tok = MAP[two] && two.length === 2 ? two : MAP[parts[i]] ? parts[i] : null;
      if (!tok) return null;
      keys.push(MAP[tok]);
      i += tok.length;
    }
    return keys;
  }

  function cdLabelLeft(side, dx, dy) {
    // the left of the way, on screen (rows grow downwards), is (dy, -dx)
    if (side === 'l') return dy ? dy < 0 : true;
    if (side === 'r') return dy ? dy > 0 : true;
    if (side === 'a') return dx ? dx > 0 : true;
    if (side === 'b') return dx ? dx < 0 : true;
    return true;
  }

  // diagxy's shapes: where each object sits (row, column) and the arrows between them
  // (from, to, the side of the label: a above, b below, l left, r right)
  const DIAGXY = {
    square: { at: [[0, 0], [0, 1], [1, 0], [1, 1]], arrows: [[0, 1, 'a'], [0, 2, 'l'], [1, 3, 'r'], [2, 3, 'b']] },
    ptriangle: { at: [[0, 0], [0, 1], [1, 0]], arrows: [[0, 1, 'a'], [0, 2, 'l'], [1, 2, 'r']] },
    qtriangle: { at: [[0, 0], [0, 1], [1, 1]], arrows: [[0, 1, 'a'], [0, 2, 'l'], [1, 2, 'r']] },
    btriangle: { at: [[0, 0], [1, 0], [1, 1]], arrows: [[0, 1, 'l'], [0, 2, 'r'], [1, 2, 'b']] },
    dtriangle: { at: [[0, 1], [1, 0], [1, 1]], arrows: [[0, 1, 'l'], [0, 2, 'r'], [1, 2, 'b']] },
    Atriangle: { at: [[0, 1], [1, 0], [1, 2]], arrows: [[0, 1, 'l'], [0, 2, 'r'], [1, 2, 'b']] },
    Vtriangle: { at: [[0, 0], [0, 2], [1, 1]], arrows: [[0, 1, 'a'], [0, 2, 'l'], [1, 2, 'r']] },
    Atrianglepair: { at: [[0, 1], [1, 0], [1, 1], [1, 2]], arrows: [[0, 1, 'l'], [0, 2, 'r'], [0, 3, 'r'], [1, 2, 'b'], [2, 3, 'b']] },
    Vtrianglepair: { at: [[0, 0], [0, 1], [0, 2], [1, 1]], arrows: [[0, 1, 'a'], [1, 2, 'a'], [0, 3, 'l'], [1, 3, 'r'], [2, 3, 'r']] },
  };

  /**
   * diagxy's \square[A`B`C`D;f`g`h`k] and triangles (\qtriangle[A`B`C;f`g`h]
   * …) as tikzcd, with their (x,y), |labels|, /arrows/ and <sizes> options
   * read: the label sides and arrow kinds kept, positions and sizes left to
   * the grid.
   */
  function diagxyShapes(tex) {
    if (!/\\(?:square|[pqbdAV]triangle|[AV]trianglepair)\s*[[(|/<]/.test(tex)) return tex;
    const re = /\\(square|[pqbdAV]triangle|[AV]trianglepair)(?![A-Za-z@])/g;
    let out = '';
    let last = 0;
    for (let m; (m = re.exec(tex)); ) {
      const shape = DIAGXY[m[1]];
      let j = skipWhite(tex, m.index + m[0].length);
      let sides = null;
      let kinds = null;
      // (x,y) |alrb| /->`->`->/ <dx,dy> in any order before [objects;labels]
      for (let guard = 0; guard < 6; guard++) {
        const c = tex[j];
        const close = { '(': ')', '|': '|', '/': '/', '<': '>' }[c];
        if (!close) break;
        const e = tex.indexOf(close, j + 1);
        if (e < 0) break;
        if (c === '|') sides = tex.slice(j + 1, e).trim();
        if (c === '/') kinds = splitTop(tex.slice(j + 1, e), (t, k) => (t[k] === '`' ? 1 : 0));
        j = skipWhite(tex, e + 1);
      }
      if (tex[j] !== '[') continue;
      const o = readOpt(tex, j);
      if (!o) continue;
      const [objs, labs] = splitTop(o.content, (t, k) => (t[k] === ';' ? 1 : 0));
      const objects = splitTop(objs, (t, k) => (t[k] === '`' ? 1 : 0)).map((x) => x.trim());
      const labels = labs === undefined ? [] : splitTop(labs, (t, k) => (t[k] === '`' ? 1 : 0)).map((x) => x.trim());
      if (objects.length !== shape.at.length) continue;
      const rows = Math.max(...shape.at.map((p) => p[0])) + 1;
      const cols = Math.max(...shape.at.map((p) => p[1])) + 1;
      const cells = Array.from({ length: rows }, () => Array(cols).fill(''));
      shape.at.forEach(([r, c], k) => { cells[r][c] = `{${objects[k]}}`; });
      // an arrow kind or label side tikzcd can't draw leaves the shape as written
      const KINDS = { '': 'phantom', '{}': 'phantom', '->': null, '=': 'equal', '>->': 'tail', '->>': 'two heads', '<-': '<-', '-->': 'dashed', '.>': 'dotted', '-': 'dash' };
      let ok = true;
      shape.arrows.forEach(([from, to, side], k) => {
        const [r0, c0] = shape.at[from];
        const [r1, c1] = shape.at[to];
        const dir = (c1 > c0 ? 'r'.repeat(c1 - c0) : 'l'.repeat(c0 - c1)) + (r1 > r0 ? 'd'.repeat(r1 - r0) : 'u'.repeat(r0 - r1));
        const keys = [dir];
        const kind = (kinds && kinds[k] !== undefined ? kinds[k] : '->').replace(/\s+/g, '').replace(/^@\{(.*)\}$/, '$1');
        if (!Object.hasOwn(KINDS, kind)) ok = false;
        else if (KINDS[kind]) keys.push(KINDS[kind]);
        const where = sides && sides[k] ? sides[k] : side;
        if (!/^[albr]$/.test(where)) ok = false;
        if (labels[k]) keys.push(`"{${labels[k]}}"${cdLabelLeft(where, c1 - c0, r1 - r0) ? '' : "'"}`);
        cells[r0][c0] += ` \\arrow[${keys.join(', ')}]`;
      });
      if (!ok) continue;
      out += tex.slice(last, m.index) + `\\begin{tikzcd}${cells.map((r) => r.join(' & ')).join(' \\\\ ')}\\end{tikzcd}`;
      last = o.end;
      re.lastIndex = o.end;
    }
    return out + tex.slice(last);
  }

  // --- small text helpers: ids, links, numbering, chemistry, acronyms --------

  /** Element id for a \hypertarget name. */
  function hyperId(name) {
    return 'ht-' + name.trim().replace(/\s+/g, '-');
  }

  function safeUrl(url) {
    const u = String(url).trim();
    if (/^(https?:|mailto:|#|\.{0,2}\/)/i.test(u) || !/^[a-z][a-z0-9+.-]*:/i.test(u)) return u;
    return '#';
  }

  function alpha(n, upper) {
    let s = '';
    while (n > 0) {
      n--;
      s = String.fromCharCode(97 + (n % 26)) + s;
      n = Math.floor(n / 26);
    }
    return upper ? s.toUpperCase() : s;
  }

  /**
   * mhchem's \ce{…} as maths, for the usual formulas: upright element symbols,
   * numbers after an element or bracket as subscripts (H2O), ^ charges,
   * reaction arrows, and $…$ left as maths.
   */
  function chemTex(src, inScript) {
    let out = '';
    let k = 0;
    const s = String(src).trim();
    const script = () => {
      // _{…} / ^{…} / _x / ^2- after a symbol
      const mark = s[k++];
      if (s[k] === '{') {
        const g = readGroup(s, k);
        k = g.end;
        return `${mark}${chemTex(g.content, true)}`;
      }
      const m = /^(?:\d*[+-]|\d+|[A-Za-z])/.exec(s.slice(k)) || [s[k] || ''];
      k += m[0].length;
      return `${mark}{\\mathrm{${m[0]}}}`;
    };
    while (k < s.length) {
      const rest = s.slice(k);
      const arrow = /^(<=>|<->|->|<-)/.exec(rest);
      if (arrow) { out += { '<=>': '\\rightleftharpoons ', '<->': '\\leftrightarrow ', '->': '\\rightarrow ', '<-': '\\leftarrow ' }[arrow[1]]; k += arrow[1].length; continue; }
      if (s[k] === '$') {
        const e = s.indexOf('$', k + 1);
        if (e < 0) { k++; continue; }
        out += `{${s.slice(k + 1, e)}}`;
        k = e + 1;
        continue;
      }
      if (s[k] === '_' || s[k] === '^') { out += script(); continue; }
      if (s[k] === '\\') {
        const cs = /^\\(?:[A-Za-z]+|.)/.exec(rest)[0];
        out += cs + ' ';
        k += cs.length;
        continue;
      }
      const letters = /^[A-Za-z]+/.exec(rest);
      if (letters) { out += `\\mathrm{${letters[0]}}`; k += letters[0].length; continue; }
      const digits = /^\d+(?:\.\d+)?/.exec(rest);
      if (digits) {
        // H2O, (SO4)3: an index after a symbol or a bracket; else a stoichiometric number
        out += /[A-Za-z)\]}]$/.test(s.slice(0, k).trimEnd() === s.slice(0, k) ? s.slice(0, k) : '') ? `_{${digits[0]}}` : digits[0];
        k += digits[0].length;
        continue;
      }
      if (/\s/.test(s[k])) { out += '\\ '; k++; continue; }
      // Na+, Cl-, NH4+: a sign right after a species, before a space or the end, is its charge
      if (!inScript && (s[k] === '+' || s[k] === '-') && /[A-Za-z0-9)\]]$/.test(s.slice(0, k)) && /^[+-]?(?:\s|$)/.test(s.slice(k + 1))) {
        const sign = s[k + 1] === s[k] ? s[k] + s[k] : s[k];
        out += `^{${sign.replace(/-/g, '\\text{-}')}}`;
        k += sign.length;
        continue;
      }
      out += s[k] === '-' ? '\\text{-}' : s[k];
      k++;
    }
    return `{${out}}`;
  }

  /** A diagram's \tag as maths: in brackets unless starred; a tag with $…$ in it is text, as in LaTeX. */
  function diagramTagTex(label, star) {
    const tex = star ? label : `(${label})`;
    return /(?<!\\)\$/.test(label) ? `\\text{${tex}}` : tex;
  }

  /** acronym's \acro / \acrodef / \newacro{key}[short]{long} definitions, by key. */
  function scanAcronyms(src) {
    const out = Object.create(null);
    const re = /\\(?:acro|acrodef|newacro)\s*\{([^{}]*)\}\s*(?:\[((?:[^[\]{}]|\{[^{}]*\})*)\])?\s*\{((?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*)\}/g;
    for (const m of src.matchAll(re)) {
      const key = m[1].trim();
      if (!(key in out)) out[key] = { short: m[2] != null ? m[2].trim() : key, long: m[3].trim() };
    }
    return out;
  }

  /** The text of acronym's \ac, \acs, \acl, \acf and their plural (…p) and capitalised (\Ac…) forms. */
  function acronymText(acronyms, name, key) {
    const entry = acronyms[key] || { short: key, long: key };
    const kind = name.replace(/^A/, 'a').replace(/p$/, '');
    const plural = /p$/.test(name) ? 's' : '';
    let long = entry.long + plural;
    if (/^A/.test(name)) long = long.replace(/^[a-z]/, (c) => c.toUpperCase());
    if (kind === 'acl') return long;
    if (kind === 'acf') return `${long} (${entry.short}${plural})`;
    return entry.short + plural;
  }
  const ACRONYM_COMMANDS = ['ac', 'acs', 'acl', 'acf', 'acp', 'acsp', 'aclp', 'acfp', 'Ac', 'Acl', 'Acf', 'Acp', 'Aclp', 'Acfp'];

  // complexity: its classes (sans serif) and functions (roman); \newclass and
  // friends are read as \newcommand (see the text commands)
  /**
   * TIPA's phonetic symbols (\usepackage{tipa}), as the IPA characters they
   * draw, in text and formulas. They are defined only for a paper that loads
   * tipa, whose \textepsilon (ɛ) and \textphi (ɸ) are not textgreek's.
   */
  const TIPA_SYMBOLS = {
    textbaru: 'ʉ', textbari: 'ɨ', textturnv: 'ʌ', textrevepsilon: 'ɜ', textturnh: 'ɥ', textturna: 'ɐ',
    textturnscripta: 'ɒ', textramshorns: 'ɤ', textbaro: 'ɵ', textreve: 'ɘ', textschwa: 'ə', textscripta: 'ɑ',
    textbeta: 'β', textctc: 'ɕ', textepsilon: 'ɛ', textphi: 'ɸ', textgamma: 'ɣ', texthth: 'ɦ', textsci: 'ɪ',
    textctj: 'ʝ', textinvscr: 'ʁ', textturny: 'ʎ', textltailm: 'ɱ', textopeno: 'ɔ', textglotstop: 'ʔ',
    textrevglotstop: 'ʕ', textfishhookr: 'ɾ', textesh: 'ʃ', texttheta: 'θ', textupsilon: 'ʊ', textscriptv: 'ʋ',
    textturnm: 'ɯ', textchi: 'χ', textscy: 'ʏ', textyogh: 'ʒ', textprimstress: 'ˈ', textsecstress: 'ˌ',
    textlengthmark: 'ː', texthalflength: 'ˑ', textpipe: 'ǀ', textdoublepipe: 'ǁ', textscb: 'ʙ', texthtb: 'ɓ',
    texthtd: 'ɗ', textrtaild: 'ɖ', texthtg: 'ɠ', textscg: 'ɢ', textcrh: 'ħ', textbardotlessj: 'ɟ',
    texthtbardotlessj: 'ʄ', textltilde: 'ɫ', textbeltl: 'ɬ', textrtaill: 'ɭ', textturnmrleg: 'ɰ', textrtailn: 'ɳ',
    textscn: 'ɴ', textltailn: 'ɲ', textbullseye: 'ʘ', textrtailr: 'ɽ', textturnr: 'ɹ', textturnrrtail: 'ɻ',
    textscr: 'ʀ', textrtails: 'ʂ', textrtailt: 'ʈ', textturnw: 'ʍ', textrtailz: 'ʐ', textctz: 'ʑ', textthorn: 'þ',
    texthvlig: 'ƕ', textsca: 'ᴀ', texthtc: 'ƈ', textstretchc: 'ʗ', textdyoghlig: 'ʤ', textteshlig: 'ʧ',
    texttslig: 'ʦ', textdzlig: 'ʣ', textrhookschwa: 'ɚ', textcloseepsilon: 'ʚ', textcloserevepsilon: 'ɞ',
    textrhookrevepsilon: 'ɝ', texthtscg: 'ʛ', texththeng: 'ɧ', textiota: 'ɩ', texthtk: 'ƙ', textscl: 'ʟ',
    textlyoghlig: 'ɮ', textcloseomega: 'ɷ', texthtp: 'ƥ', texthtq: 'ʠ', textlonglegr: 'ɼ', textturnlonglegr: 'ɺ',
    texthtt: 'ƭ', textscoelig: 'ɶ', textturnt: 'ʇ', textscu: 'ᴜ', textinvglotstop: 'ʖ', textbarglotstop: 'ʡ',
    textbarrevglotstop: 'ʢ', textwynn: 'ƿ', textcrb: 'ƀ', textcrd: 'đ', textctd: 'ȡ', textctn: 'ȵ', textctt: 'ȶ',
    textsce: 'ᴇ', textscj: 'ᴊ', textg: 'ɡ', textturnk: 'ʞ', textbarl: 'ƚ', textcrlambda: 'ƛ', textcrtwo: 'ƻ',
    textcrg: 'ǥ', textlambda: 'λ', textomega: 'ω', textctesh: 'ʆ', textctyogh: 'ʓ', textrevyogh: 'ƹ',
    textsoftsign: 'ь', texthardsign: 'ъ', textrhoticity: '˞', textraiseglotstop: 'ˀ', textdownstep: 'ꜜ',
    textupstep: 'ꜛ', textglobrise: '↗', textglobfall: '↘', textctdctzlig: 'ʥ', texttctclig: 'ʨ',
  };
  const TIPA_DEFS = Object.entries(TIPA_SYMBOLS).map(([name, ch]) => `\\providecommand{\\${name}}{${ch}}`).join('\n');

  const COMPLEXITY_DEFS = [
    ...['P', 'NP', 'coNP', 'PSPACE', 'NPSPACE', 'EXP', 'NEXP', 'EXPSPACE', 'L', 'NL', 'coNL', 'PH', 'BPP', 'RP', 'coRP', 'ZPP', 'BQP', 'PP',
      'AC', 'NC', 'TC', 'ACC', 'SL', 'RL', 'MA', 'AM', 'IP', 'PCP', 'NEXPTIME', 'EXPTIME', 'FP', 'FNP', 'TFNP', 'PPAD', 'PLS', 'UP', 'AP', 'APX', 'PTAS', 'FPTAS']
      .map((c) => `\\providecommand{\\${c}}{\\ensuremath{\\mathsf{${c}}}}`),
    ...['SPACE', 'TIME', 'DTIME', 'NTIME', 'DSPACE', 'NSPACE', 'poly', 'polylog', 'negl']
      .map((c) => `\\providecommand{\\${c}}{\\ensuremath{\\mathrm{${c}}}}`),
  ].join('\n');

  function roman(n, upper) {
    if (n <= 0) return String(n);
    const table = [
      [1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'],
      [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i'],
    ];
    let s = '';
    for (const [v, r] of table) while (n >= v) { s += r; n -= v; }
    return upper ? s.toUpperCase() : s;
  }

  const VERBATIM_ENVS = ['verbatim', 'verbatim*', 'Verbatim', 'lstlisting', 'minted'];

  // --- reading the source: comments, groups, arguments, environments ---------

  /**
   * Read a delimiter-based inline code span without consuming the following
   * line. \lstinline also takes {code}, closed by }.
   */
  function inlineCode(src, i, braces = false) {
    i = skipWhite(src, i);
    const delim = src[i];
    if (!delim || /\s/.test(delim)) return { content: '', end: i };
    const close = src.indexOf(braces && delim === '{' ? '}' : delim, i + 1);
    const newline = src.indexOf('\n', i + 1);
    const limit = newline < 0 ? src.length : newline;
    const stop = close < 0 || close >= limit ? limit : close;
    return { content: src.slice(i + 1, stop), end: stop < limit ? stop + 1 : stop };
  }

  /**
   * Where the {…} group at `at` ends, if it closes on the same line: the index
   * just past its closing brace, else -1. \{ and \} are not braces.
   */
  function closeOnLine(src, at) {
    if (src[at] !== '{') return -1;
    let depth = 0;
    for (let i = at; i < src.length; i++) {
      const c = src[i];
      if (c === '\n' || (c === '\\' && src[i + 1] === '\n')) return -1;
      if (c === '\\') i++;
      else if (c === '{') depth++;
      else if (c === '}' && --depth === 0) return i + 1;
    }
    return -1;
  }

  /**
   * Remove % comments, keeping \% and literal code intact.
   * Returns the stripped text and, for each character, its original offset.
   */
  function stripCommentsMap(src) {
    const verbatim = new Set(VERBATIM_ENVS);
    const commands = /\\(?:(begin)\s*\{([^{}]+)\}|(verb|lstinline)(?![A-Za-z@])\*?|(newtcblisting)(?![A-Za-z@])|(url|nolinkurl|href)(?![A-Za-z@])\s*(?=\{))/y;
    const out = [];
    const map = [];
    const copy = (from, to) => {
      for (let k = from; k < to; k++) { out.push(src[k]); map.push(k); }
    };
    for (let i = 0; i < src.length;) {
      const c = src[i];
      if (c === '\\' && i + 1 < src.length) {
        commands.lastIndex = i;
        const m = commands.exec(src);
        let end = i + 2;
        if (m && m[1] && (verbatim.has(m[2]) || m[2] === 'comment')) {
          const closing = '\\end{' + m[2] + '}';
          const at = src.indexOf(closing, commands.lastIndex);
          end = at < 0 ? src.length : at + closing.length;
          if (m[2] === 'comment') { i = end; continue; }
        } else if (m && m[3]) {
          const start = skipWhite(src, commands.lastIndex);
          const opt = m[3] === 'lstinline' ? readOpt(src, start) : null;
          end = inlineCode(src, opt ? opt.end : start, m[3] === 'lstinline').end;
        } else if (m && m[4]) {
          const start = commands.lastIndex;
          const opt = readOpt(src, start);
          const name = readArg(src, opt ? opt.end : start).content.trim();
          if (/^[\w*-]+$/.test(name)) verbatim.add(name);
        } else if (m && m[5]) {
          // \url{…}, and the address of \href{…}{text}, read % and # as part of the
          // address (url.sty, hyperref): the % of …/a%20b starts no comment. Only an
          // address that closes on its own line, so a stray brace eats no more than that.
          const close = closeOnLine(src, commands.lastIndex);
          if (close > 0) end = close;
        }
        copy(i, end);
        i = end;
      } else if (c === '%') {
        // A comment also swallows the newline and the next line's indentation.
        const next = src.indexOf('\n', i);
        i = next < 0 ? src.length : next + 1;
        while (src[i] === ' ' || src[i] === '\t') i++;
        // \ee%⏎is: the comment ended the command's name, so the next line's letters stay apart
        // (an odd run of backslashes: in top\\some%⏎thing the \\ is a line break, not a command)
        const word = /(\\+)[A-Za-z@]+$/.exec(out.slice(-32).join(''));
        if (/[A-Za-z]/.test(src[i] || '') && word && word[1].length % 2 === 1) { out.push(' '); map.push(i); }
      } else {
        copy(i, i + 1);
        i++;
      }
    }
    map.push(src.length);
    return { text: out.join(''), map };
  }

  function stripComments(src) {
    return stripCommentsMap(src).text;
  }

  /**
   * Plain TeX's \raise<size>\hbox{…} and \lower<size>\vbox{…} in a formula as
   * \raisebox{±size}{…}. Moved by a register whose value is unavailable, the box
   * is drawn at its baseline.
   */
  function movedBoxes(tex) {
    // (an even run of backslashes before it: \\\lower is a row break and \lower,
    // \\lower a row break and the word)
    const re = /(?<=(?:^|[^\\])(?:\\\\)*)\\(raise|lower)(?![A-Za-z@])\s*([+-]?\s*(?:\d+(?:\.\d*)?|\.\d+)\s*(?:pt|pc|in|bp|cm|mm|dd|cc|sp|em|ex)|\\[A-Za-z@]+)\s*\\(hbox|vbox|vtop|vcenter)(?![A-Za-z@])\s*(?=\{)/g;
    let out = '';
    let last = 0;
    for (let m; (m = re.exec(tex));) {
      const [all, direction, size, box] = m;
      let length = size.replace(/\s/g, '');
      if (direction === 'lower') length = length[0] === '-' ? length.slice(1) : '-' + length.replace(/^\+/, '');
      if (box === 'hbox') {
        // the \hbox's group is the \raisebox's text as it stands
        out += tex.slice(last, m.index) + (size[0] === '\\' ? '\\hbox' : `\\raisebox{${length}}`);
        last = m.index + all.length;
        continue;
      }
      // a vertical box goes inside the \raisebox's text, in maths again (as \vcenter
      // needs, and a \vbox of rows, drawn as an array)
      // (boxes moved inside it too)
      const body = readGroup(tex, m.index + all.length);
      const content = movedBoxes(body.content);
      // (moved by a register: the box where it is, still in maths)
      out += tex.slice(last, m.index) + (size[0] === '\\' ? `{\\${box}{${content}}}` : `\\raisebox{${length}}{$\\${box}{${content}}$}`);
      last = re.lastIndex = body.end;
    }
    return last ? out + tex.slice(last) : tex;
  }

  /** Read a balanced {...} group starting at src[i] === '{'. */
  function readGroup(src, i) {
    let depth = 0;
    for (let j = i; j < src.length; j++) {
      const c = src[j];
      if (c === '\\') { j++; continue; }
      if (c === '{') depth++;
      else if (c === '}') {
        depth--;
        if (depth === 0) return { content: src.slice(i + 1, j), end: j + 1 };
      }
    }
    return { content: src.slice(i + 1), end: src.length };
  }

  /** Skip spaces and at most one newline (not a paragraph break). */
  function skipWhite(src, i) {
    while (i < src.length && (src[i] === ' ' || src[i] === '\t')) i++;
    if (src[i] === '\n') {
      let j = i + 1;
      while (j < src.length && (src[j] === ' ' || src[j] === '\t')) j++;
      if (src[j] !== '\n') i = j;
    }
    return i;
  }

  /** Read a mandatory argument: {group}, \command, or a single character. */
  function readArg(src, i) {
    i = skipWhite(src, i);
    if (src[i] === '{') return readGroup(src, i);
    if (src[i] === '\\') {
      let j = i + 1;
      if (isLetter(src[j])) while (isLetter(src[j])) j++;
      else j++;
      return { content: src.slice(i, j), end: j };
    }
    if (i >= src.length) return { content: '', end: i };
    return { content: src[i], end: i + 1 };
  }

  /** Read an optional [argument]; returns null if there is none. */
  function readOpt(src, i) {
    const j = skipWhite(src, i);
    if (src[j] !== '[') return null;
    let depth = 0;
    for (let k = j + 1; k < src.length; k++) {
      const c = src[k];
      if (c === '\\') { k++; continue; }
      if (c === '{') depth++;
      else if (c === '}') depth--;
      else if (c === ']' && depth === 0) return { content: src.slice(j + 1, k), end: k + 1 };
    }
    return null;
  }

  function readStar(src, i) {
    return src[i] === '*' ? { star: true, end: i + 1 } : { star: false, end: i };
  }

  /** Find the matching \end{name} for an environment whose body starts at `from`. */
  function findEnvEnd(src, from, name) {
    const re = /\\(begin|end)\s*\{([^}]*)\}/g;
    re.lastIndex = from;
    let depth = 1;
    let m;
    while ((m = re.exec(src))) {
      if (m[2] !== name) continue;
      if (m[1] === 'begin') depth++;
      else if (--depth === 0) return { contentEnd: m.index, end: m.index + m[0].length };
    }
    return { contentEnd: src.length, end: src.length };
  }

  /**
   * Split `src` at top level (outside braces and nested environments).
   * `sep(src, i)` returns the length of a separator at i, or 0.
   */
  /**
   * Papers of the 1990s copied plain TeX's display alignments into macros of
   * their own (\def\Eqalign#1{\displ@y\tabskip=\centering\halign to\displaywidth{…##…&…\crcr#1\crcr}}).
   * TeX's alignment internals mean nothing to KaTeX, so such a body becomes the
   * plain TeX display it copies, told by its template: one or two columns, and
   * a last column set with \llap for the equation numbers. Null for other bodies.
   */
  function plainAlignment(body) {
    const m = /^\s*(?:\\[A-Za-z@]+(?:true|false)\s*)*\\displ@y(?![A-Za-z@])[^{}]*?\\halign(?:\s*to\s*\\displaywidth)?\s*\{([^]*?)\\crcr\s*#1\s*\\crcr\s*\}\s*$/.exec(body);
    if (!m) return null;
    const cols = splitTop(m[1], (s, i) => (s[i] === '&' && s[i - 1] !== '\\' ? 1 : 0));
    // only plain TeX's own scaffolding around each cell (\hfil$\@lign\displaystyle{##}$\tabskip…):
    // a template that adds maths of its own ($f(##)$) is a different alignment
    const scaffold = (c) => c.replace(TABSKIP, '').replace(/\\kern(?![A-Za-z@])\s*-?\s*(?:\\[A-Za-z@]+|[\d.]+\s*[a-z]{2})/g, '').replace(/\\hbox(?![A-Za-z@])\s*(?:to\s*(?:\\[A-Za-z@]+|[\d.]+\s*[a-z]{2}))?/g, '').replace(/\\(?:hfil+|hss|displaystyle|textstyle|@lign|strut|quad|qquad|relax|llap|rlap|hidewidth)(?![A-Za-z@])/g, '').replace(/[\s${}]/g, '');
    if (cols.some((c) => !/^#{1,2}$/.test(scaffold(c)))) return null;
    const numbered = cols.length > 1 && /\\llap(?![A-Za-z@])/.test(cols[cols.length - 1]);
    const n = cols.length - (numbered ? 1 : 0);
    if (n === 1) return numbered ? '\\texglassLinesNo{#1}' : '\\displaylines{#1}';
    if (n === 2) return numbered ? '\\eqalignno{#1}' : '\\eqalign{#1}';
    return null;
  }

  function splitTop(src, sep) {
    const parts = [];
    let depth = 0;
    let envDepth = 0;
    let start = 0;
    for (let i = 0; i < src.length; i++) {
      if (depth === 0 && envDepth === 0) {
        const len = sep(src, i);
        if (len) {
          parts.push(src.slice(start, i));
          start = i + len;
          i = start - 1;
          continue;
        }
      }
      const c = src[i];
      if (c === '\\') {
        if (src.startsWith('\\begin', i) && !isLetter(src[i + 6])) envDepth++;
        else if (src.startsWith('\\end', i) && !isLetter(src[i + 4])) envDepth--;
        i++;
        continue;
      }
      if (c === '{') depth++;
      else if (c === '}') depth--;
    }
    parts.push(src.slice(start));
    return parts;
  }

  // --- KaTeX macros for package commands KaTeX lacks (MATH_MACROS) -----------

  /** KaTeX macros for commands from common packages that KaTeX lacks. */
  // Plain TeX fonts loaded by name (\font\germ=eufm10): the switch each stands for
  const PLAIN_FONTS = {
    cmr: '\\rm', cmdunh: '\\rm', cmu: '\\rm', cmfib: '\\rm', cmbx: '\\bf', cmb: '\\bf', cmssbx: '\\bf', cmbxsl: '\\bf', cmbxti: '\\bf',
    cmsl: '\\it', cmti: '\\it', cmmi: '\\it', cmssi: '\\sf', cmss: '\\sf', cmssdc: '\\sf', cmtt: '\\tt', cmsltt: '\\tt', cmcsc: '',
    cmmib: '\\bf', cmbsy: '\\bf', cmsy: '\\cal', msbm: '\\Bbb', msym: '\\Bbb', bbold: '\\Bbb', eufm: '\\frak',
    eufb: '\\frak', eusm: '\\cal', eusb: '\\cal', rsfs: '\\mathscr',
  };
  // KaTeX has its maths alphabets in maths only: in a text box (\mbox{\msbm C}) the switch is left out
  for (const [font, sw] of Object.entries(PLAIN_FONTS)) {
    if (/^\\(?:Bbb|frak|cal|mathscr)$/.test(sw)) PLAIN_FONTS[font] = `\\texglassMathOnly{${sw}}`;
  }

  const MATH_MACROS = {
    '\\texttrademark': '\\text{™}',
    '\\hdots': '\\ldots',
    '\\boxbar': '\\mathbin{\\text{◫}}',
    '\\Tilde': '\\tilde{#1}',
    '\\Bar': '\\bar{#1}',
    '\\upshape': '',
    '\\normalfont': '',
    '\\textperthousand': '\\text{‰}',
    // plain TeX: / followed by a breakpoint, an empty box, and a zero-width strut
    '\\slash': '/',
    '\\null': '',
    '\\strut': '\\rule[-3.5pt]{0pt}{12pt}',
    // LaTeX's internal form of \\ in center-like environments; noexpand keeps
    // \renewcommand{\\}{\@centercr} in algorithm.sty from recursing
    '\\@centercr': () => ({ tokens: [{ text: '\\\\', noexpand: true }], numArgs: 0 }),
    // symbols from fdsymbol/MnSymbol and amsmath spacing that KaTeX lacks
    '\\shortleftarrow': '\\mathrel{\\scriptstyle\\leftarrow}',
    '\\shortrightarrow': '\\mathrel{\\scriptstyle\\rightarrow}',
    '\\mspace': '\\mskip#1',
    // KaTeX ends \, \: \; \! and \quad, \qquad, \enskip with \relax, and a
    // following ^ or _ then fails ("group of unknown type 'internal'"). In
    // TeX `\,^p` is a script on an empty nucleus; the same spaces without
    // the \relax draw identically and take the script. \mskip and a braced
    // \hskip read no plus/minus, so nothing after them is swallowed.
    '\\tmspace': '\\TextOrMath{\\kern#1#3}{\\mskip#1#2}',
    '\\enskip': '\\hskip{.5em}',
    '\\quad': '\\hskip{1em}',
    '\\qquad': '\\hskip{2em}',
    // more package symbols KaTeX lacks: centernot, mathabx/txfonts, stmaryrd, wasysym, revtex
    '\\centernot': '\\not',
    '\\bigtimes': '\\mathop{\\vcenter{\\Large\\times}}',
    '\\bigsqcap': '\\mathop{\\vcenter{\\Large\\sqcap}}',
    '\\longhookrightarrow': '\\mathrel{\\xhookrightarrow{\\,}}',
    '\\longhookleftarrow': '\\mathrel{\\xhookleftarrow{\\,}}',
    '\\arrowvert': '\\vert',
    '\\Arrowvert': '\\Vert',
    '\\varolessthan': '\\mathbin{\\text{⧀}}',
    '\\varogreaterthan': '\\mathbin{\\text{⧁}}',
    '\\lightning': '\\mathord{\\text{↯}}',
    '\\checked': '\\checkmark',
    '\\mathsection': '\\S',
    '\\agt': '\\gtrsim',
    // rules that stretch to fill a box: drawn at a fixed width in a formula
    '\\hrulefill': '\\rule[0.25em]{1.5em}{0.4pt}',
    '\\leftarrowfill': '\\xleftarrow{\\quad}',
    '\\rightarrowfill': '\\xrightarrow{\\quad}',
    '\\leftarrowfill@': '\\xleftarrow{\\quad}',
    '\\rightarrowfill@': '\\xrightarrow{\\quad}',
    // amsmath internals and traditional TeX constants (ordinary 10pt style)
    '\\nmlimits@': '\\limits',
    '\\displaylimits': '\\limits',
    '\\ex@': '1pt',
    '\\jot': '3pt',
    '\\z@': '0pt',
    '\\p@': '1pt',
    '\\tw@': '2',
    '\\@ne': '1',
    '\\thr@@': '3',
    '\\m@ne': '-1',
    // extarrows: long arrows with labels use KaTeX's extensible versions
    '\\xlongleftarrow': '\\xleftarrow{#1}',
    '\\xlongrightarrow': '\\xrightarrow{#1}',
    '\\overunderset': '\\overset{#1}{\\underset{#2}{#3}}',
    // iopart's bold italic and Roman differential/index letters
    '\\bi': '\\boldsymbol{#1}',
    '\\mathbold': '\\boldsymbol{#1}',
    '\\overrightharpoonup': '\\overrightharpoon{#1}',
    '\\overleftharpoonup': '\\overleftharpoon{#1}',
    '\\arcmin': '\\text{′}',
    '\\arcsec': '\\text{″}',
    '\\degr': '\\text{°}',
    '\\rmi': '\\mathrm{i}',
    '\\rmd': '\\mathrm{d}',
    '\\expandafter': '',
    // plain TeX displays: \eqalign{a &= b\cr …} and \displaylines{…\cr …}
    '\\eqalign': '\\begin{aligned}#1\\end{aligned}',
    '\\displaylines': '\\begin{gathered}#1\\end{gathered}',
    // \xspace adds nothing in a formula (\ensuremath: see below)
    '\\xspace': '',
    // amsmath \sideset{_a^b}{^*}\sum: scripts beside the operator, its limits still above and below
    '\\sideset': '\\mathop{{}#1#3\\nolimits#2}',
    '\\MoveEqLeft': '',
    // vertical space between the rows of an array: the row gaps are KaTeX's own
    '\\smallskip': '',
    '\\medskip': '',
    '\\bigskip': '',
    '\\intertext': '\\text{#1}',
    // \mbox{…} in a formula is a box of text, which may hold maths of its own
    // ($x = \mbox{$y$ if $z>0$}$); KaTeX has no \mbox, but its \text works the same.
    '\\mbox': '\\text{#1}',
    // more boxes of text that may hold maths of their own: \parbox[t]{15em}{… $x$ …},
    // \textsc{$\lambda$-terms} (KaTeX has no small capitals), \rotatebox{-90}{$\to$}
    // (drawn unturned)
    // (a \parbox of several lines, perhaps centred, is a column of lines of text)
    '\\parbox': (ctx) => {
      optBracket(ctx);
      optBracket(ctx);
      optBracket(ctx);
      ctx.consumeArgs(1);
      const content = group(ctx);
      const align = /\\(?:centering|begin\s*\{center\})/.test(content) ? 'c' : /\\(?:raggedleft|begin\s*\{flushright\})/.test(content) ? 'r' : 'l';
      const body = content.replace(/\\(?:begin|end)\s*\{(?:center|flushleft|flushright)\}|\\(?:centering|raggedright|raggedleft|noindent|par)(?![A-Za-z@])/g, '');
      const lines = splitTop(body, rowSep).map((l) => l.trim()).filter(Boolean);
      if (lines.length < 2) return `\\text{${body}}`;
      return `\\begin{array}{${align}}${lines.map((l) => `\\text{${l}}`).join('\\\\')}\\end{array}`;
    },
    '\\textsc': '\\text{#1}',
    // KaTeX draws these with \html@mathml{…}{…}, two tokens, so V^\imath or \mathbin\lrcorner would
    // take only the first: the same, braced
    '\\imath': '{\\html@mathml{\\@imath}{\u0131}}',
    '\\jmath': '{\\html@mathml{\\@jmath}{\u0237}}',
    '\\ulcorner': '{\\html@mathml{\\@ulcorner}{\\mathop{\\char"231c}}}',
    '\\urcorner': '{\\html@mathml{\\@urcorner}{\\mathop{\\char"231d}}}',
    '\\llcorner': '{\\html@mathml{\\@llcorner}{\\mathop{\\char"231e}}}',
    '\\lrcorner': '{\\html@mathml{\\@lrcorner}{\\mathop{\\char"231f}}}',
    // amsxtra's capital accents and the triple and quadruple dots above
    '\\Vec': '\\vec{#1}',
    '\\Dot': '\\dot{#1}',
    '\\Ddot': '\\ddot{#1}',
    '\\Hat': '\\hat{#1}',
    '\\Check': '\\check{#1}',
    '\\Acute': '\\acute{#1}',
    '\\Grave': '\\grave{#1}',
    '\\dddot': '{\\overset{\\raisebox{-0.45em}{\\text{\\small...}}}{#1}}',
    '\\ddddot': '{\\overset{\\raisebox{-0.45em}{\\text{\\small....}}}{#1}}',
    // symbols from other packages: Tate-Shafarevich Ш, stmaryrd's \sslash, txfonts' ⟜, stix's ▭
    '\\Sha': '\\text{\u0428}',
    '\\sslash': '\\mathbin{/\\mkern-6mu/}',
    '\\multimapinv': '\\mathrel{\\circ\\mkern-3mu\\relbar}',
    '\\hrectangle': '\\text{\u25ad}',
    // stmaryrd's big operators
    '\\bigboxplus': '\\mathop{\\vcenter{\\Large\\boxplus}}',
    '\\bigboxtimes': '\\mathop{\\vcenter{\\Large\\boxtimes}}',
    '\\bigboxdot': '\\mathop{\\vcenter{\\Large\\boxdot}}',
    '\\bigboxminus': '\\mathop{\\vcenter{\\Large\\boxminus}}',
    '\\bigcurlyvee': '\\mathop{\\vcenter{\\Large\\curlyvee}}',
    '\\bigcurlywedge': '\\mathop{\\vcenter{\\Large\\curlywedge}}',
    // complexity's #P
    '\\sharpP': '\\mathsf{\\#P}',
    '\\trianglelefteqslant': '\\trianglelefteq',
    '\\trianglerighteqslant': '\\trianglerighteq',
    '\\ntrianglelefteqslant': '\\ntrianglelefteq',
    '\\ntrianglerighteqslant': '\\ntrianglerighteq',
    // the hook of \hookrightarrow, put before an arrow with \joinrel
    '\\lhook': '\\mathrel{\\subset\\mkern-2mu}',
    '\\rhook': '\\mathrel{\\mkern-2mu\\supset}',
    // relsize, and fonts KaTeX has no copy of: the nearest it has
    '\\mathsmaller': '{\\scriptstyle #1}',
    '\\mathpzc': '\\mathscr{#1}',
    '\\mathbbold': '\\mathbb{#1}',
    '\\mathbbl': '\\mathbb{#1}',
    // svjour's blackboard letters
    '\\bbbc': '\\mathbb{C}', '\\bbbf': '\\mathbb{F}', '\\bbbh': '\\mathbb{H}', '\\bbbk': '\\mathbb{K}',
    '\\bbbm': '\\mathbb{M}', '\\bbbn': '\\mathbb{N}', '\\bbbp': '\\mathbb{P}', '\\bbbq': '\\mathbb{Q}',
    '\\bbbr': '\\mathbb{R}', '\\bbbs': '\\mathbb{S}', '\\bbbt': '\\mathbb{T}', '\\bbbz': '\\mathbb{Z}',
    // faktor's quotient \faktor{G}{H}: G over H with a slanted bar
    '\\faktor': '{\\raisebox{0.25em}{$#1$}\\mkern-2mu/\\mkern-2mu\\raisebox{-0.25em}{$#2$}}',
    // mathtools: brackets under and over, boxes of a width, indices on the left
    '\\underbracket': (ctx) => { optBracket(ctx); optBracket(ctx); return `\\underbrace{${group(ctx)}}`; },
    '\\overbracket': (ctx) => { optBracket(ctx); optBracket(ctx); return `\\overbrace{${group(ctx)}}`; },
    '\\mathmakebox': (ctx) => { optBracket(ctx); optBracket(ctx); return `{${group(ctx)}}`; },
    '\\leftindex': (ctx) => {
      let scripts = '';
      for (let k = 0; k < 2; k++) {
        const t = peekText(ctx);
        if (t !== '^' && t !== '_') break;
        ctx.popToken();
        scripts += `${t}{${group(ctx)}}`;
      }
      return `{}${scripts}{${group(ctx)}}`;
    },
    // tensor's \tensor[^a_b]{T}{^c_d}: the indices beside the letter
    '\\tensor': (ctx) => {
      const pre = optBracket(ctx);
      const base = group(ctx);
      // each index in a place of its own, so _a^b_c staggers instead of doubling a subscript
      const slots = (idx) => tensorIndices(idx || '').map((x) => `{}${x}`).join('');
      return `${slots(pre)}{${base}}${slots(group(ctx))}`;
    },
    // graphicx's mirror image, drawn as it is (\reflectbox{$\ddots$} is the dots the other way)
    '\\reflectbox': (ctx) => {
      const body = group(ctx);
      return /^\s*\$?\s*\\ddots\s*\$?\s*$/.test(body) ? '\\iddots' : `\\text{${body}}`;
    },
    // xy-pic's \txt{line\\ line} (also \txt<8em>{…}): centred lines of text
    '\\txt': (ctx) => {
      if (peekText(ctx) === '<') { ctx.popToken(); ctx.consumeArg(['>']); }
      const lines = splitTop(group(ctx), rowSep).map((l) => l.trim()).filter(Boolean);
      return lines.length < 2 ? `\\text{${lines[0] || ''}}` : `\\begin{array}{c}${lines.map((l) => `\\text{${l}}`).join('\\\\')}\\end{array}`;
    },
    '\\centerline': '{#1}',
    // booktabs rules in an array: plain rules (\cmidrule under some columns only: none)
    '\\toprule': (ctx) => { optBracket(ctx); return '\\hline'; },
    '\\midrule': (ctx) => { optBracket(ctx); return '\\hline'; },
    '\\bottomrule': (ctx) => { optBracket(ctx); return '\\hline'; },
    '\\cmidrule': (ctx) => {
      optBracket(ctx);
      if (peekText(ctx) === '(') ctx.consumeArg([')']);
      group(ctx);
      return '';
    },
    '\\addlinespace': (ctx) => { optBracket(ctx); return ''; },
    // TeX settings with no effect on a single formula
    '\\nonscript': '',
    '\\everymath': (ctx) => { if (peekText(ctx) === '=') ctx.popToken(); group(ctx); return ''; },
    // the text font switches in a formula
    '\\itshape': '\\it',
    '\\bfseries': '\\bf',
    '\\ttfamily': '\\tt',
    '\\sffamily': '\\sf',
    '\\rmfamily': '\\rm',
    '\\mdseries': '',
    // text super- and subscripts, which LaTeX also allows in a formula (spin\textsuperscript{$c$})
    // (\textsubscript is set further down; both open maths when used inside a \text box)
    '\\textsuperscript': (ctx) => {
      const content = '{}^{\\text{' + group(ctx) + '}}';
      return ctx.mode === 'text' ? '$' + content + '$' : content;
    },
    // \href{url}{label} in a formula (a link in a \cite note, say): KaTeX draws links only when trusted, so the label, in the mode around it
    '\\href': (ctx) => {
      group(ctx);
      // braced in either mode, so a \\bf in the label stays inside it
      return `{${group(ctx)}}`;
    },
    // nicematrix's \Cdots[options] and friends as plain dots (a paper's own definitions win)
    '\\Cdots': (ctx) => { optBracket(ctx); return '\\cdots'; },
    '\\Ldots': (ctx) => { optBracket(ctx); return '\\ldots'; },
    '\\Vdots': (ctx) => { optBracket(ctx); return '\\vdots'; },
    '\\Ddots': (ctx) => { optBracket(ctx); return '\\ddots'; },
    '\\Iddots': (ctx) => { optBracket(ctx); return '\\iddots'; },
    '\\rotatebox': (ctx) => { optBracket(ctx); ctx.consumeArgs(1); return `\\text{${group(ctx)}}`; },
    // \framebox[width][pos]{…} and \makebox[width][pos]{…}: a framed or plain box of text
    '\\framebox': (ctx) => { optBracket(ctx); optBracket(ctx); return `\\fbox{${group(ctx)}}`; },
    '\\makebox': (ctx) => { optBracket(ctx); optBracket(ctx); return `\\text{${group(ctx)}}`; },
    // minibox's \minibox[c][frame]{line \\ line}: lines of text, which may hold maths of their own
    '\\minibox': (ctx) => {
      const opts = [optBracket(ctx), optBracket(ctx)].filter(Boolean).join(',');
      const align = /(?:^|,)\s*r\s*(?:,|$)/.test(opts) ? 'r' : /(?:^|,)\s*c\s*(?:,|$)/.test(opts) ? 'c' : 'l';
      const lines = splitTop(group(ctx), rowSep)
        .map((l) => l.trim()).filter(Boolean);
      const box = lines.length < 2 ? `\\text{${lines[0] || ''}}`
        : `\\begin{array}{${align}}${lines.map((l) => `\\text{${l}}`).join('\\\\')}\\end{array}`;
      if (/frame/.test(opts)) return `\\fbox{$${box}$}`;
      // inside a \text box the lines' array needs maths around it
      return ctx.mode === 'text' && lines.length > 1 ? `$${box}$` : box;
    },
    // \ooalign{$\preceq$\cr\hidewidth\raise0.2ex\hbox{$\cdot$}\cr}: symbols drawn over each other
    '\\ooalign': (ctx) => {
      const text = ctx.mode === 'text';
      const rows = group(ctx)
        .split(/\\cr(?![A-Za-z@])/)
        .map((r) => {
          r = r.replace(/\\hidewidth(?![A-Za-z@])/g, '')
            .replace(/\\(raise|lower)\s*(-?[\d.]+\s*[a-z]{2})\s*\\hbox\s*/g, (_, w, d) => `\\raisebox{${w === 'lower' ? '-' : ''}${d.replace(/\s/g, '')}}`)
            .trim();
          // inside \hbox{…} (\mathrel{\hbox{\ooalign{$\vert$\cr$\smile$}}}) the layers stay text, with their $…$
          return text ? r : r.replace(/^\$([\s\S]*)\$$/, '$1');
        })
        .filter(Boolean);
      return rows.slice(1).map((r) => (text ? `\\rlap{${r}}` : `\\mathrlap{${r}}`)).join('') + (rows[0] || '');
    },
    // \boldmath switches the maths inside a box to bold; KaTeX has no such switch.
    '\\boldmath': '',
    '\\unboldmath': '',
    // dsfont's double-struck letters; KaTeX's \mathbb is the closest.
    '\\mathds': '\\mathbb{#1}',
    // \lefteqn{…}: its content takes no width, so the next line can start further left.
    '\\lefteqn': '\\mathrlap{\\displaystyle #1}',
    '\\shortintertext': '\\text{#1}',
    // esint: the averaged integral ⨏
    '\\fint': '\\mathop{\\rlap{\\hspace{0.32em}\\raisebox{0.05em}{\\text{-}}}{\\int}}\\nolimits',
    '\\dashint': '\\fint',
    '\\iiiint': '\\mathop{\\int\\!\\!\\int\\!\\!\\int\\!\\!\\int}\\nolimits',
    '\\dprod': '\\displaystyle\\prod',
    '\\pmqty': '\\begin{pmatrix}#1\\end{pmatrix}',
    '\\bmqty': '\\begin{bmatrix}#1\\end{bmatrix}',
    '\\vmqty': '\\begin{vmatrix}#1\\end{vmatrix}',
    // Conventional asymptotic notation used by CS papers without a local definition.
    '\\poly': '\\operatorname{poly}',
    '\\mathlarger': '{\\displaystyle #1}',
    '\\EuScript': '\\mathcal{#1}',
    // AMS-TeX's \Cal takes one argument, like \bold and \Bbb.
    '\\Cal': '{\\mathcal{#1}}',
    // what draws only in maths (a maths alphabet from \font\tenmsb=msbm10, inside \mbox too)
    // (a switch with nothing after it in its group, as {\germ}, is left out too)
    '\\texglassMathOnly': (ctx) => {
      const body = group(ctx);
      const next = ctx.future().text;
      if (ctx.mode !== 'math' || next === '}' || next === 'EOF' || next === '&') return '';
      // a font switch: the rest of its group in that alphabet ({\tenmsb R+Z}), as
      // KaTeX's \Bbb and \frak take one argument; a \relax after the switch ends nothing
      return `${body}{${restOfGroup(ctx).replace(/^\s*(?:\\relax(?![A-Za-z@])\s*)+/, '')}}`;
    },
    // yfrak's Fraktur in text, used in formulas
    '\\textfrak': '\\mathfrak{#1}',
    '\\textswab': '\\mathfrak{#1}',
    '\\textgoth': '\\mathfrak{#1}',
    // more of AMS-TeX: style switches, fonts, fractions with delimiters
    '\\dsize': '\\displaystyle',
    '\\tsize': '\\textstyle',
    '\\ssize': '\\scriptstyle',
    '\\sssize': '\\scriptscriptstyle',
    '\\roman': '\\mathrm{#1}',
    '\\italic': '\\mathit{#1}',
    '\\slanted': '\\mathit{#1}',
    '\\boldkey': '\\boldsymbol{#1}',
    '\\Bold': '\\mathbf{#1}',
    '\\hdots': '\\ldots',
    '\\fracwithdelims': '\\genfrac{#1}{#2}{}{}{#3}{#4}',
    '\\thickfrac': '\\genfrac{}{}{1pt}{}{#1}{#2}',
    '\\thickfracwithdelims': '\\genfrac{#1}{#2}{1pt}{}{#3}{#4}',
    '\\spreadlines': (ctx) => { group(ctx); return ''; },
    '\\spreadmatrixlines': (ctx) => { group(ctx); return ''; },

    // allrunes: KaTeX has no runic font family. Keep medieval-runic text
    // readable, and draw the two calendar bind-runes as their Unicode
    // symbols (U+16EF RUNIC TVIMADUR SYMBOL, U+16F0 RUNIC BELGTHOR SYMBOL).
    '\\textarm': '\\text{#1}',
    '\\tvimadur': '\\text{\u16EF}',
    '\\belgthor': '\\text{\u16F0}',
    // mathtools: left scripts at the height of the base, both right-aligned
    // against it. A phantom pair takes the wider script's width; each script
    // is then lapped back over it, with the other kept as a phantom so the
    // two sit at the heights they would have together.
    '\\prescript': '\\mathop{}\\mathopen{{\\vphantom{#3}}^{\\hphantom{#1}}_{\\hphantom{#2}}'
      + '\\mathllap{{\\vphantom{#3}}^{#1}_{\\vphantom{#2}}}\\mathllap{{\\vphantom{#3}}^{\\vphantom{#1}}_{#2}}}#3',
    '\\sc': '', // KaTeX has no small capitals
    '\\em': '\\it', // the old emphasis switch, as italics
    // plain TeX's pieces for long arrows (\relbar\joinrel\rightarrow)
    '\\relbar': '\\mathrel{\\smash{-}}',
    '\\Relbar': '\\mathrel{=}',
    // Remaining joins after the composed arrows in plainTexMath
    '\\joinrel': '',
    '\\break': '',
    '\\textomega': '\\omega',
    '\\sp': '^',
    '\\sb': '_',
    '\\hfill': '\\quad',
    '\\vspace': (ctx) => { optStar(ctx); ctx.consumeArgs(1); return ''; },
    // \cline and \hhline draw partial rules, which KaTeX arrays cannot draw.
    '\\cline': (ctx) => { ctx.consumeArgs(1); return ''; },
    '\\hyperref': (ctx) => { optBracket(ctx); return group(ctx); },
    // a colour defined inside a formula (GeoGebra's pictures): the paper's colours are read from its source
    '\\definecolor': (ctx) => { optBracket(ctx); ctx.consumeArgs(3); return ''; },
    '\\hhline': (ctx) => { ctx.consumeArgs(1); return ''; },
    '\\CancelColor': '\\color{black}',
    // a \label that reaches KaTeX through a user macro: drop it
    '\\label': (ctx) => {
      // cleveref's \label[type]{key}: drop the [type] too
      if (ctx.future().text === '[') { let t; do t = ctx.popToken(); while (t.text !== ']' && t.text !== 'EOF'); }
      ctx.consumeArgs(1);
      return '';
    },
    // bbm: \mathbbm{1} is the indicator 𝟙; KaTeX's \mathbb has no digits or small letters.
    '\\mathbbm': (ctx) => {
      const arg = ctx.consumeArgs(1)[0].slice().reverse().map((t) => t.text).join('');
      return Array.from(arg.replace(/\s+/g, ''))
        .map((c) => {
          if (/[0-9]/.test(c)) return `\\text{${String.fromCodePoint(0x1d7d8 + +c)}}`;
          if (/[a-z]/.test(c)) return `\\text{${String.fromCodePoint(0x1d552 + c.charCodeAt(0) - 97)}}`;
          return `\\mathbb{${c}}`;
        })
        .join('');
    },
  };
  MATH_MACROS['\\mathbbmss'] = MATH_MACROS['\\mathbbm'];
  // plain TeX's \mathchar"XYZZ (class X, family Y, slot ZZ), as old macros use it
  // (\mathchar"13C for <, \mathchar"218 for ∼ in AAS's \lesssim): the symbol of
  // Computer Modern's maths fonts at that slot, in its class
  const CMSY = ('- \\cdot \\times \\ast \\div \\diamond \\pm \\mp \\oplus \\ominus \\otimes \\oslash \\odot \\bigcirc \\circ \\bullet ' +
    '\\asymp \\equiv \\subseteq \\supseteq \\leq \\geq \\preceq \\succeq \\sim \\approx \\subset \\supset \\ll \\gg \\prec \\succ ' +
    '\\leftarrow \\rightarrow \\uparrow \\downarrow \\leftrightarrow \\nearrow \\searrow \\simeq \\Leftarrow \\Rightarrow \\Uparrow \\Downarrow \\Leftrightarrow \\nwarrow \\swarrow \\propto ' +
    '\\prime \\infty \\in \\ni \\bigtriangleup \\bigtriangledown / | \\forall \\exists \\neg \\emptyset \\Re \\Im \\top \\bot ' +
    '\\aleph ' + 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((c) => `\\mathcal{${c}}`).join(' ') + ' \\cup \\cap \\uplus \\wedge \\vee ' +
    '\\vdash \\dashv \\lfloor \\rfloor \\lceil \\rceil \\lbrace \\rbrace \\langle \\rangle | \\| \\updownarrow \\Updownarrow \\backslash \\wr ' +
    '\\surd \\amalg \\nabla \\smallint \\sqcup \\sqcap \\sqsubseteq \\sqsupseteq \\S \\dagger \\ddagger \\P \\clubsuit \\diamondsuit \\heartsuit \\spadesuit').split(' ');
  const GREEK_CAPS = '\\Gamma \\Delta \\Theta \\Lambda \\Xi \\Pi \\Sigma \\Upsilon \\Phi \\Psi \\Omega'.split(' ');
  const CMMI = GREEK_CAPS.map((g) => `\\mathit{${g}}`).concat(('\\alpha \\beta \\gamma \\delta \\epsilon \\zeta \\eta \\theta \\iota \\kappa \\lambda \\mu \\nu \\xi \\pi \\rho \\sigma \\tau \\upsilon \\phi \\chi \\psi \\omega ' +
    '\\varepsilon \\vartheta \\varpi \\varrho \\varsigma \\varphi \\leftharpoonup \\leftharpoondown \\rightharpoonup \\rightharpoondown ` \' \\triangleright \\triangleleft ' +
    '0 1 2 3 4 5 6 7 8 9 . , < / > \\star \\partial').split(' '),
  'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split(''), '\\flat \\natural \\sharp \\smile \\frown \\ell'.split(' '), 'abcdefghijklmnopqrstuvwxyz'.split(''), '\\imath \\jmath \\wp'.split(' '));
  // cmex10: the big operators plain TeX's \sum, \prod, \int … are (\mathchar"1350 is \sum)
  const CMEX = { 0x46: '\\bigsqcup', 0x47: '\\bigsqcup', 0x48: '\\oint', 0x49: '\\oint', 0x4a: '\\bigodot', 0x4b: '\\bigodot', 0x4c: '\\bigoplus', 0x4d: '\\bigoplus', 0x4e: '\\bigotimes', 0x4f: '\\bigotimes', 0x50: '\\sum', 0x51: '\\prod', 0x52: '\\int', 0x53: '\\bigcup', 0x54: '\\bigcap', 0x55: '\\biguplus', 0x56: '\\bigwedge', 0x57: '\\bigvee', 0x58: '\\sum', 0x59: '\\prod', 0x5a: '\\int', 0x5b: '\\bigcup', 0x5c: '\\bigcap', 0x5d: '\\biguplus', 0x5e: '\\bigwedge', 0x5f: '\\bigvee', 0x60: '\\coprod', 0x61: '\\coprod' };
  // the character each symbol command of these tables draws (\ni → ∋), used where the paper
  // redefined that name: the slot is still the glyph
  const MATHCHAR_GLYPHS = new Map(('cdot⋅ times× ast∗ div÷ diamond⋄ pm± mp∓ oplus⊕ ominus⊖ otimes⊗ oslash⊘ odot⊙ bigcirc◯ circ∘ bullet∙' +
    ' ' + 'asymp≍ equiv≡ subseteq⊆ supseteq⊇ leq≤ geq≥ preceq⪯ succeq⪰ sim∼ approx≈ subset⊂ supset⊃ ll≪ gg≫' +
    ' ' + 'prec≺ succ≻ leftarrow← rightarrow→ uparrow↑ downarrow↓ leftrightarrow↔ nearrow↗ searrow↘ simeq≃' +
    ' ' + 'Leftarrow⇐ Rightarrow⇒ Uparrow⇑ Downarrow⇓ Leftrightarrow⇔ nwarrow↖ swarrow↙ propto∝ prime′ infty∞' +
    ' ' + 'in∈ ni∋ bigtriangleup△ bigtriangledown▽ forall∀ exists∃ neg¬ emptyset∅ Reℜ Imℑ top⊤ bot⊥ alephℵ cup∪' +
    ' ' + 'cap∩ uplus⊎ wedge∧ vee∨ vdash⊢ dashv⊣ lfloor⌊ rfloor⌋ lceil⌈ rceil⌉ langle⟨ rangle⟩ updownarrow↕' +
    ' ' + 'Updownarrow⇕ wr≀ surd√ amalg⨿ nabla∇ smallint∫ sqcup⊔ sqcap⊓ sqsubseteq⊑ sqsupseteq⊒ S§ dagger†' +
    ' ' + 'ddagger‡ P¶ clubsuit♣ diamondsuit♢ heartsuit♡ spadesuit♠ GammaΓ DeltaΔ ThetaΘ LambdaΛ XiΞ PiΠ SigmaΣ' +
    ' ' + 'UpsilonΥ PhiΦ PsiΨ OmegaΩ alphaα betaβ gammaγ deltaδ epsilonϵ zetaζ etaη thetaθ iotaι kappaκ lambdaλ' +
    ' ' + 'muμ nuν xiξ piπ rhoρ sigmaσ tauτ upsilonυ phiϕ chiχ psiψ omegaω varepsilonε varthetaϑ varpiϖ varrhoϱ' +
    ' ' + 'varsigmaς varphiφ leftharpoonup↼ leftharpoondown↽ rightharpoonup⇀ rightharpoondown⇁ triangleright▹' +
    ' ' + 'triangleleft◃ star⋆ partial∂ flat♭ natural♮ sharp♯ smile⌣ frown⌢ ellℓ imathı jmathȷ wp℘ bigsqcup⨆' +
    ' ' + 'oint∮ bigodot⨀ bigoplus⨁ bigotimes⨂ sum∑ prod∏ int∫ bigcup⋃ bigcap⋂ biguplus⨄ bigwedge⋀ bigvee⋁' +
    ' ' + 'coprod∐').split(' ').map((w) => { const c = Array.from(w); return ['\\' + c.slice(0, -1).join(''), c[c.length - 1]]; }));
  const mathcharGlyph = (name) => MATHCHAR_GLYPHS.get(name) || name;
  const MATHCHAR_CLASS = ['', '\\mathop', '\\mathbin', '\\mathrel', '\\mathopen', '\\mathclose', '\\mathpunct', ''];
  MATH_MACROS['\\mathchar'] = (ctx) => {
    ctx.consumeSpaces();
    let digits = '';
    let base = 10;
    const t = ctx.future().text;
    if (t === '"') { ctx.popToken(); base = 16; } else if (t === "'") { ctx.popToken(); base = 8; }
    const ok = base === 16 ? /^[0-9A-F]$/ : base === 8 ? /^[0-7]$/ : /^[0-9]$/;
    while (digits.length < 6 && ok.test(ctx.future().text)) digits += ctx.popToken().text;
    const code = parseInt(digits, base);
    if (!isFinite(code)) return '\\textcolor{#cc0000}{\\text{\\textbackslash mathchar}}';
    const cls = (code >> 12) & 7;
    const fam = (code >> 8) & 15;
    const slot = code & 255;
    let sym = fam === 3 ? CMEX[slot] : fam === 2 ? CMSY[slot] : fam === 1 ? CMMI[slot] : fam === 0 && slot < 11 ? GREEK_CAPS[slot] : null;
    if (!sym && fam === 0 && slot >= 32 && slot < 127 && !/[#$%&_{}^~\\]/.test(String.fromCharCode(slot))) sym = String.fromCharCode(slot);
    // a slot not read here is shown, as KaTeX shows a command it does not know
    if (!sym) return `\\textcolor{#cc0000}{\\text{\\textbackslash mathchar"${code.toString(16).toUpperCase()}}}`;
    // a font slot is that glyph, whatever the paper made of the command's name (\def\ni{\noindent})
    sym = sym.replace(/\\[A-Za-z]+/g, (name) => (ctx.macros.has(name) ? mathcharGlyph(name) : name));
    if (fam === 3) return sym; // already an operator, with its limits
    return MATHCHAR_CLASS[cls] ? `${MATHCHAR_CLASS[cls]}{${sym}}` : `{${sym}}`;
  };
  // plain TeX's own macros that papers copied into theirs (\eqalign's \displ@y, \halign's \crcr)
  MATH_MACROS['\\leavevmode'] = '';
  MATH_MACROS['\\crcr'] = '\\cr';
  MATH_MACROS['\\displ@y'] = '';
  // Plain TeX's fonts by size (\sevenrm, \eightbf, \seveni) and the size switches papers of
  // that time define (\eightpoint): the style is kept, the size left to the formula
  for (const size of ['five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve']) {
    for (const [style, sw] of [['rm', '\\rm'], ['bf', '\\bf'], ['it', '\\it'], ['sl', '\\it'], ['tt', '\\tt'], ['sf', '\\sf'], ['i', '\\it'], ['sy', ''], ['ex', ''], ['point', ''], ['pt', '']]) {
      if (!(`\\${size}${style}` in MATH_MACROS)) MATH_MACROS[`\\${size}${style}`] = sw;
    }
  }
  // nicefrac / xfrac: a slanted fraction ¹⁄₂, with nicefrac's optional font argument ignored.
  const niceFrac = (ctx) => {
    ctx.consumeSpaces();
    if (ctx.future().text === '[') {
      for (let depth = 0; ;) {
        const t = ctx.popToken();
        if (t.text === 'EOF') break;
        if (t.text === '{') depth++;
        else if (t.text === '}') depth--;
        else if (t.text === ']' && depth === 0) break;
      }
    }
    return '\\texglassNiceFrac';
  };
  MATH_MACROS['\\nicefrac'] = niceFrac;
  MATH_MACROS['\\sfrac'] = niceFrac;
  MATH_MACROS['\\texglassNiceFrac'] = '{}^{#1}\\!/\\!{}_{#2}';
  // slashed (Feynman slash notation): a stroke through the argument.
  MATH_MACROS['\\slashed'] = '\\cancel{#1}';
  // mathtools: \adjustlimits\lim_a\sup_b only lines up the limits.
  MATH_MACROS['\\adjustlimits'] = '';
  // \mathpalette\cmd{x} calls \cmd with the current style, as in
  // \newcommand\dotop{\mathpalette\dotop@{.6}}; \m@th only resets \mathsurround.
  MATH_MACROS['\\mathpalette'] = '\\mathchoice{#1\\displaystyle{#2}}{#1\\textstyle{#2}}{#1\\scriptstyle{#2}}{#1\\scriptscriptstyle{#2}}';
  MATH_MACROS['\\m@th'] = '';
  // upgreek: upright Greek letters (\uptau, \Upgamma)
  for (const g of ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'varepsilon', 'zeta', 'eta', 'theta', 'vartheta',
    'iota', 'kappa', 'lambda', 'mu', 'nu', 'xi', 'pi', 'varpi', 'rho', 'varrho', 'sigma', 'varsigma', 'tau',
    'upsilon', 'phi', 'varphi', 'chi', 'psi', 'omega']) {
    MATH_MACROS['\\up' + g] = `\\mathrm{\\${g}}`;
  }
  for (const g of ['Gamma', 'Delta', 'Theta', 'Lambda', 'Xi', 'Pi', 'Sigma', 'Upsilon', 'Phi', 'Psi', 'Omega']) {
    MATH_MACROS['\\Up' + g.toLowerCase()] = `\\${g}`;
    MATH_MACROS['\\Up' + g] = `\\${g}`;
  }
  // stmaryrd's tall white bar ⫾ (KaTeX's fonts lack it; drawn as a double bar)
  MATH_MACROS['\\talloblong'] = '\\mathbin{\\Vert}';
  // \protect only matters to LaTeX's moving arguments
  MATH_MACROS['\\protect'] = '';
  // mathabx / MnSymbol double angle brackets ⟪ ⟫, which KaTeX lacks: two
  // angles (see doubleAngles for \left\llangle, \big\llangle, …)
  MATH_MACROS['\\llangle'] = '\\langle\\mkern-4mu\\langle';
  MATH_MACROS['\\rrangle'] = '\\rangle\\mkern-4mu\\rangle';
  // The triple-bar norm delimiter ⦀ (fourier's \VERT, \vvvert), which KaTeX lacks:
  // drawn as three bars (see TRIPLE_BAR and tripleBars).
  const TRIPLE_BAR = '\\vert\\mkern-2mu\\vert\\mkern-2mu\\vert';
  MATH_MACROS['\\vvvert'] = `{${TRIPLE_BAR}}`;
  MATH_MACROS['\\VERT'] = MATH_MACROS['\\vvvert'];

  // --- sized, doubled and triple-bar delimiters ------------------------------

  /** Names (with backslash) of delimiters that are drawn as three bars. */
  const DEFAULT_TRIPLE = ['\\vvvert', '\\VERT'];

  /**
   * One delimiter: wrap('\\vert') gives e.g. '\\left\\vert' or '\\mathopen{\\vert}'.
   * A triple bar becomes three of them in a row. (Not one \\mathopen{…} round
   * all three: KaTeX's MathML for that nests <mspace/> inside <mo>, which the
   * HTML parser reads as an unclosed element that swallows the rest of the page.)
   */
  function sizedDelim(wrap, d, triple) {
    if (!triple.includes(d.trim())) return wrap(d);
    return [0, 1, 2].map(() => wrap('\\vert')).join('\\mkern-2mu');
  }

  /**
   * \left\llangle … \right\rrangle, \big\llangle, …: KaTeX sizes one delimiter
   * at a time, so size both angles.
   */
  function doubleAngles(tex) {
    if (!/\\(ll|rr)angle/.test(tex)) return tex;
    return tex.replace(/(\\(?:left|right|middle|[bB]igg?[lrm]?))\s*\\(ll|rr)angle(?![A-Za-z@])/g, (_, pre, d) => {
      const a = d === 'll' ? '\\langle' : '\\rangle';
      return `${pre}${a}\\mkern-4mu${pre}${a}`;
    });
  }

  /**
   * \left\llbracket … \right\rrbracket (stmaryrd's ⟦ ⟧, and \lBrace ⦃ ⦄), \bigl\llbracket, …:
   * KaTeX draws these with \html@mathml, which \left and \big cannot take, so
   * size two brackets, as KaTeX itself draws them at normal size.
   */
  const DOUBLE_BRACKETS = { llbracket: ['[', 3.2], rrbracket: [']', 3.2], lBrace: ['\\{', 3.2], rBrace: ['\\}', 3.2] };
  function doubleBrackets(tex) {
    if (!/\\(llbracket|rrbracket|lBrace|rBrace)|[\u27e6\u27e7]/.test(tex)) return tex;
    return tex.replace(/(\\(?:left|right|middle|[bB]igg?[lrm]?))\s*(?:\\(llbracket|rrbracket|lBrace|rBrace)(?![A-Za-z@])|([\u27e6\u27e7]))/g, (_, pre, name, ch) => {
      const key = name || (ch === '\u27e6' ? 'llbracket' : 'rrbracket');
      const [d, mu] = DOUBLE_BRACKETS[key];
      const inner = key === 'lBrace' ? '[' : key === 'rBrace' ? ']' : d;
      // ⦃ is a brace then a bracket, ⦄ a bracket then a brace
      const [a, b] = key === 'rBrace' ? [inner, d] : [d, inner];
      return `${pre}${a}\\mkern-${mu}mu${pre}${b}`;
    });
  }

  /**
   * Write KaTeX's empty MathML elements (<mspace/>, …) with an end tag. KaTeX
   * sometimes nests them inside <mo> or <mi> (\mathrel{\rlap{…}\mkern2mu…}),
   * where the HTML parser reads tags as HTML, so `<mspace/>` opens an element
   * that is never closed: it swallows the rest of the page, which nests deeper
   * at every formula and makes the page take seconds to parse.
   */
  function closeEmptyMathml(html) {
    return typeof html === 'string' && html.includes('/>')
      ? html.replace(/<(mspace|mglyph|malignmark|mprescripts|none)\b([^<>]*?)\s*\/>/g, '<$1$2></$1>')
      : html;
  }

  /**
   * \left\vvvert … \right\vvvert (or \bigl, \Big, …) for a triple-bar delimiter:
   * KaTeX takes a single delimiter after \left, so put three bars in a row.
   */
  function tripleBars(tex, triple) {
    for (const d of triple) {
      if (!tex.includes(d)) continue;
      const re = new RegExp(`(\\\\(?:left|right|middle|[bB]igg?[lrm]?))\\s*${d.replace(/\\/g, '\\\\')}(?![A-Za-z@])`, 'g');
      tex = tex.replace(re, (_, pre) => sizedDelim((x) => pre + x, d, triple));
    }
    return tex;
  }

  // --- KaTeX macros that read arguments: boxes, registers, colours, siunitx --

  // graphicx boxes around math, as in \[ \resizebox{\linewidth}{!}{$\displaystyle …$} \]:
  // the content at its own size (a formula too wide for the page scrolls instead).
  const boxedMath = (n) => (ctx) => {
    const args = ctx.consumeArgs(n);
    const content = tokText(args[n - 1]);
    // Keep inner math shifts in text nested inside the box.
    if (ctx.mode === 'text') return content;
    const unwrapped = unwrapMathShift(content);
    return unwrapped === content && content.includes('$') ? `\\text{${content}}` : unwrapped;
  };
  // Plain TeX counting loops in a paper's macros, as in an arrow drawn #1 dashes
  // long: \count255=0 \loop \relbar \advance\count255 by1 \ifnum\count255<#1\repeat.
  // KaTeX has no registers or loops, so the loop is run here and its maths written out.
  // The registers belong to one document (one Renderer): countMacros(counts) gives
  // \count and \loop working on `counts`, and the paper's own registers (\newcount\EqNo,
  // `names`) with \advance, \multiply, \divide, \the and \number, shared with the text.
  // a register group's mark for "keep the value it has at the end" (after \global)
  const KEEP = Symbol('keep');
  const countMacros = (counts, names = [], onGlobal = null, onTag = null, aliases = null) => {
    const macros = {};
    // \let\saved\n: \saved is the register \n under another name
    const canon = (n) => (aliases && aliases.get(n)) || n;
    // a package's internal registers (\eq@lines, with @) are left to KaTeX, as before
    const own = new Set(names.filter((n) => !n.includes('@')));
    const register = (ctx) => {
      // \count255 (a register number) as its name
      let n = '';
      while (/^[0-9]$/.test(peekText(ctx))) n += ctx.popToken().text;
      return n;
    };
    const number = (ctx) => {
      let sign = 1;
      let n = '';
      while (/^[-+]$/.test(peekText(ctx))) if (ctx.popToken().text === '-') sign = -sign;
      while (/^[0-9]$/.test(ctx.future().text)) n += ctx.popToken().text;
      return sign * (parseInt(n, 10) || 0);
    };
    // (a numbered register is local to its group as a named one is: $ {\count255=2}$;
    // `set` and `get` below, defined before any formula runs)
    macros['\\count'] = (ctx) => {
      const r = register(ctx);
      if (peekText(ctx) === '=') ctx.popToken();
      set(ctx, r, number(ctx));
      return '';
    };
    // The paper's registers in a formula: a formula is a TeX group, and so is every
    // {…} in it, so an assignment is kept in KaTeX's own (grouped) macro table and
    // is gone at the end of its group; after \global (see MATH_MACROS['\\global'])
    // it goes to `counts` through onGlobal, for the rest of the paper.
    // the register a control sequence is now, in the formula's own macro table (so a
    // \let in the formula counts too: $\let\saved\n \advance\saved by1$); null if none
    const regOf = (ctx, cs) => {
      if (!/^\\[A-Za-z@]+$/.test(cs)) return null;
      const m = ctx.macros.get(cs);
      return m && m.texglassRegister && own.has(m.texglassRegister) ? m.texglassRegister : null;
    };
    const slot = (n) => '\\texglass count ' + canon(n);
    const get = (ctx, n) => {
      const v = ctx.macros.get(slot(n));
      return v && v.texglassCount !== undefined ? v.texglassCount : counts[canon(n)] || 0;
    };
    let globalNext = false;
    macros['\\texglass global'] = () => {
      globalNext = true;
      return '';
    };
    const numbered = new Set();
    const set = (ctx, n, v) => {
      if (/^\d+$/.test(n)) numbered.add(n);
      if (globalNext) {
        globalNext = false;
        ctx.macros.set(slot(n), undefined, true);
        if (onGlobal) onGlobal(canon(n), v);
        else counts[canon(n)] = v;
      } else ctx.macros.set(slot(n), { tokens: [], numArgs: 0, texglassCount: v });
    };
    const CONSTANTS = { '\\z@': 0, '\\@ne': 1, '\\tw@': 2, '\\thr@@': 3, '\\m@ne': -1 };
    // the number an assignment reads: digits, a register (\EqNo, \count255), \the or
    // \number of one, or plain TeX's \z@ … \m@ne; null if it is none of these
    const value = (ctx) => {
      ctx.consumeSpaces();
      if (ctx.future().text === '=') ctx.popToken();
      let sign = 1;
      const signs = () => {
        for (;;) {
          ctx.consumeSpaces();
          if (!/^[-+]$/.test(peekText(ctx))) return;
          if (ctx.popToken().text === '-') sign = -sign;
        }
      };
      signs();
      let t = peekText(ctx);
      // a macro of the paper's that gives the number (\def\step{3}, or {-3}): expanded first
      for (let k = 0; k < 8 && userMacro(ctx, t); k++) {
        ctx.expandOnce();
        signs();
        t = peekText(ctx);
      }
      if (t === '\\the' || t === '\\number') {
        const cs = ctx.popToken();
        const v = value(ctx);
        if (v === null) { ctx.pushToken(cs); return null; }
        return sign * v;
      }
      if (t === '\\count') { ctx.popToken(); return sign * get(ctx, register(ctx)); }
      if (regOf(ctx, t)) { const r = regOf(ctx, t); ctx.popToken(); return sign * get(ctx, r); }
      if (Object.prototype.hasOwnProperty.call(CONSTANTS, t)) { ctx.popToken(); return sign * CONSTANTS[t]; }
      if (!/^\d$/.test(t)) return null;
      return sign * number(ctx);
    };
    // what TeX cannot do here stays as an unknown command, drawn red, and changes nothing
    const unknown = (name) => `\\textcolor{#cc0000}{\\text{\\textbackslash ${name}}}`;
    // An assignment is done by a second macro the register's own one gives, marked
    // unexpandable: an \edef then keeps \EqNo=7 (\advance …) in what it defines, to be
    // done where that is used, as TeX does, instead of doing it while defining.
    const later = (cs) => (ctx) => ({ tokens: [new (ctx.future().constructor)(cs)], numArgs: 0, unexpandable: true });
    if (own.size) {
      for (const name of own) {
        macros['\\' + name] = Object.assign(later('\\texglass set ' + name), { texglassCount: 'register', texglassRegister: name, texglassValue: (ctx) => get(ctx, name) });
        macros['\\texglass set ' + name] = Object.assign((ctx) => {
          const v = value(ctx);
          if (v === null) { globalNext = false; return unknown(name); }
          set(ctx, name, v);
          return '';
        }, { texglassCount: 'register' });
      }
      // a \let name is the register's own macro, so \ifx\saved\n sees one meaning
      // (only while that name still is the register: after \let\n\m, \saved is not \n)
      for (const name of own) if (canon(name) !== name && own.has(canon(name)) && canon(canon(name)) === canon(name)) macros['\\' + name] = macros['\\' + canon(name)];
      for (const op of ['advance', 'multiply', 'divide']) {
        macros['\\' + op] = Object.assign(later('\\texglass ' + op), { texglassCount: 'op' });
        macros['\\texglass ' + op] = Object.assign((ctx) => {
          const t = peekText(ctx);
          const isCount = t === '\\count';
          const r = isCount ? (ctx.popToken(), register(ctx)) : regOf(ctx, t) ? (ctx.popToken(), regOf(ctx, t)) : null;
          if (r === null) { globalNext = false; return unknown(op); }
          if (/^b$/i.test(peekText(ctx))) {
            const b = ctx.popToken();
            if (/^y$/i.test(ctx.future().text)) ctx.popToken();
            else ctx.pushToken(b);
          }
          const v = value(ctx);
          if (v === null) { globalNext = false; return unknown(op); }
          const was = get(ctx, r);
          const now = op === 'advance' ? was + v : op === 'multiply' ? was * v : v ? Math.trunc(was / v) : was;
          set(ctx, r, now);
          return '';
        }, { texglassCount: 'op' });
      }
      // a register-numbered \tag's mark (see numberRow): the values where it is drawn
      // (it stands at the end of the row, inside its group: \advance\n by1 … \tag{\the\n}
      // reads the row's own value, which \texglasstaguse puts back where KaTeX draws the
      // tag, after the row's group has ended); so does what a name means there
      // (\let\n\m x=\the\n\tag{\the\n}: binds, the names that are another register there)
      const snaps = new Map();
      macros['\\texglasstagmark'] = (ctx) => {
        const mark = Number(ctx.consumeArg().tokens.map((x) => x.text).reverse().join(''));
        const values = Object.fromEntries([...own].map((n) => [canon(n), get(ctx, n)]));
        // (numbered registers too, as they are there: \global\count255=3 … \tag{$\the\count255$})
        for (const k of new Set([...Object.keys(counts), ...numbered])) if (/^\d+$/.test(k)) values[k] = get(ctx, k);
        const binds = {};
        for (const n of own) {
          const r = regOf(ctx, '\\' + n);
          if (r && r !== n) binds[n] = r;
        }
        snaps.set(mark, { values, binds });
        if (onTag) onTag(mark, values, binds);
        return '';
      };
      macros['\\texglasstaguse'] = (ctx) => {
        const mark = Number(ctx.consumeArg().tokens.map((x) => x.text).reverse().join(''));
        const snap = snaps.get(mark) || { values: {}, binds: {} };
        for (const [k, v] of Object.entries(snap.values)) ctx.macros.set('\\texglass count ' + k, { tokens: [], numArgs: 0, texglassCount: v });
        for (const [n, r] of Object.entries(snap.binds)) ctx.macros.set('\\' + n, ctx.macros.get('\\' + r));
        return '';
      };
      for (const cs of ['the', 'number']) {
        macros['\\' + cs] = (ctx) => {
          const t = peekText(ctx);
          if (regOf(ctx, t)) { const r = regOf(ctx, t); ctx.popToken(); return String(get(ctx, r)); }
          if (t === '\\count') { ctx.popToken(); return String(get(ctx, register(ctx))); }
          if (cs === 'number' && /^[-+\d]$/.test(t)) return String(number(ctx));
          return unknown(cs);
        };
      }
    }
    macros['\\loop'] = (ctx) => {
      const toks = [];
      for (let t = ctx.popToken(); t.text !== '\\repeat' && t.text !== 'EOF'; t = ctx.popToken()) toks.push(t);
      const body = tokText(toks.slice().reverse());
      const test = /\\ifnum\s*(\\count\s*(\d+)|[+-]?\d+)\s*([<=>])\s*(\\count\s*(\d+)|[+-]?\d+)/.exec(body);
      if (!test) return body;
      const before = body.slice(0, test.index);
      const after = body.slice(test.index + test[0].length);
      const value = (whole, reg) => (reg !== undefined ? get(ctx, reg) : parseInt(whole, 10));
      // \advance\count255 by1 changes the register and draws nothing
      const step = (s) => s.replace(/(\\global\s*)?\\advance\s*\\count\s*(\d+)\s*(?:by)?\s*([+-]?\s*\d+)/g, (_, global, reg, by) => {
        globalNext = !!global;
        set(ctx, reg, get(ctx, reg) + parseInt(by.replace(/\s/g, ''), 10));
        return '';
      });
      let out = '';
      for (let guard = 0; guard < 100; guard++) {
        out += step(before);
        const a = value(test[1], test[2]);
        const b = value(test[4], test[5]);
        if (!(test[3] === '<' ? a < b : test[3] === '>' ? a > b : a === b)) break;
        out += step(after);
      }
      return out;
    };
    return macros;
  };

  MATH_MACROS['\\resizebox'] = boxedMath(3);
  MATH_MACROS['\\scalebox'] = boxedMath(2);

  // --- KaTeX macros: token helpers, physics package, TikZ in formulas -------

  // physics package: \abs, \norm, \qty, \dd, \dv, \pdv, \expval, … (a user's own
  // definition, e.g. with \DeclarePairedDelimiter, takes precedence over these).
  // Token helpers: KaTeX hands arguments over last-first.
  const tokText = (toks) =>
    toks
      .slice()
      .reverse()
      .map((t) => (/^\\[A-Za-z@]+$/.test(t.text) ? t.text + ' ' : t.text))
      .join('');
  const peekText = (ctx) => {
    ctx.consumeSpaces();
    return ctx.future().text;
  };
  const optStar = (ctx) => {
    if (peekText(ctx) !== '*') return false;
    ctx.popToken();
    return true;
  };
  const optBracket = (ctx) => (peekText(ctx) === '[' ? (ctx.popToken(), tokText(ctx.consumeArg([']']).tokens)) : null);
  const group = (ctx) => tokText(ctx.consumeArgs(1)[0]);
  const optGroup = (ctx) => (peekText(ctx) === '{' ? group(ctx) : null);
  /**
   * A body's rows at its own level: [[row, gap], …], gap the [size] after its \\ or \\* ('' if none),
   * null after the last. A \\ inside a group, an environment or a formula ($…$, \(…\), \[…\]) is that one's.
   */
  const splitRows = (body) => {
    const rows = [];
    let depth = 0, envs = 0, dollar = false, start = 0;
    const math = [];
    for (let i = 0; i < body.length; i++) {
      const c = body[i];
      if (c === '{') depth++;
      else if (c === '}') depth--;
      else if (c === '$') dollar = !dollar;
      else if (c === '\\' && /^\\begin(?![A-Za-z])/.test(body.slice(i, i + 7))) { envs++; i += 5; }
      else if (c === '\\' && /^\\end(?![A-Za-z])/.test(body.slice(i, i + 5))) { envs--; i += 3; }
      else if (c === '\\' && (body[i + 1] === '(' || body[i + 1] === '[')) { math.push(body[i + 1]); i++; }
      else if (c === '\\' && (body[i + 1] === ')' || body[i + 1] === ']')) { math.pop(); i++; }
      else if (c === '\\' && body[i + 1] === '\\' && depth === 0 && envs <= 0 && !dollar && !math.length) {
        const star = /^\s*\*/.exec(body.slice(i + 2));
        const after = i + 2 + (star ? star[0].length : 0);
        const gap = /^\s*\[[^\]]*\]/.exec(body.slice(after));
        rows.push([body.slice(start, i), gap ? gap[0].trim() : '']);
        i = after - 1 + (gap ? gap[0].length : 0);
        start = i + 1;
      } else if (c === '\\') i++;
    }
    rows.push([body.slice(start), null]);
    return rows;
  };
  /** tensor's index list ^a_{bc}^d as its scripts, one each: ['^{a}', '_{bc}', '^{d}'] (text without scripts as it is). */
  const tensorIndices = (s) => {
    const out = [];
    for (let i = 0; i < s.length;) {
      const c = s[i];
      if (c !== '^' && c !== '_') { if (!/\s/.test(c)) out.push(`{${c}}`); i++; continue; }
      let j = i + 1;
      while (/\s/.test(s[j] || '')) j++;
      let arg;
      if (s[j] === '{') { const g = readGroup(s, j); arg = g.content; j = g.end; }
      else if (s[j] === '\\') { const m = /^\\(?:[A-Za-z@]+|.)/.exec(s.slice(j)); arg = m[0]; j += m[0].length; }
      else { arg = s[j] || ''; j++; }
      out.push(`${c}{${arg}}`);
      i = j;
    }
    return out;
  };
  /**
   * KaTeX's tokens up to the end of the current group (an unmatched } or
   * \endgroup, &, \\, \cr, \crcr, \end, \right or \middle, or the end of the
   * formula), as TeX source; the token
   * that ends it is left in place.
   */
  const restOfGroup = (ctx) => {
    let out = '';
    // braces and \begingroup … \endgroup, environments and \left … \right opened
    // inside keep their own ends, &, \\, \cr, \middle
    let depth = 0;
    let envs = 0;
    let lefts = 0;
    // macros are expanded on the way, so a \left or \right one brings counts; after a
    // definition (\def\x{…}\x) the rest is taken as written, to be expanded after it
    let raw = false;
    for (let n = 0; n < 4000; n++) {
      const t = raw ? ctx.popToken() : ctx.expandNextToken();
      const x = t.text;
      if (x === 'EOF') { ctx.pushToken(t); break; }
      if (depth === 0 && (x === '}' || x === '\\endgroup'
        || (!envs && /^(?:&|\\\\|\\cr|\\crcr|\\end)$/.test(x))
        || (!lefts && /^\\(?:right|middle)$/.test(x)))) {
        ctx.pushToken(t);
        break;
      }
      if (x === '{' || x === '\\begingroup') depth++;
      else if (x === '}' || x === '\\endgroup') depth--;
      else if (x === '\\begin') envs++;
      else if (x === '\\end') envs--;
      else if (x === '\\left') lefts++;
      else if (x === '\\right') lefts--;
      else if (/^\\(?:[gex]?def|let|futurelet|global|long|(?:re|provide)?newcommand|DeclareMathOperator|newenvironment)$/.test(x)) raw = true;
      out += /^\\[A-Za-z@]+$/.test(x) ? x + ' ' : x;
      // a text box's arguments as written: what is in them expands in text mode, later
      if (!raw && /^\\(?:text[a-z]*|mbox|hbox|vbox|vtop|fbox|framebox|makebox|raisebox|parbox|operatorname\*?)$/.test(x)) {
        for (let a = 0; a < 4; a++) {
          ctx.consumeSpaces();
          const open = ctx.future().text;
          if (open !== '{' && open !== '[') break;
          const close = open === '{' ? '}' : ']';
          let d = 0;
          for (let m = 0; m < 4000; m++) {
            const u = ctx.popToken();
            if (u.text === 'EOF') { ctx.pushToken(u); break; }
            if (u.text === open) d++;
            else if (u.text === close) d--;
            out += /^\\[A-Za-z@]+$/.test(u.text) ? u.text + ' ' : u.text;
            if (d === 0) break;
          }
        }
      }
    }
    return out;
  };
  /** KaTeX's tokens up to and with the next ';' outside braces, as TeX source (a TikZ statement), or null. */
  const tikzStatement = (ctx) => {
    let out = '';
    let depth = 0;
    for (let n = 0; n < 4000; n++) {
      const t = ctx.popToken();
      if (t.text === 'EOF') { ctx.pushToken(t); return null; }
      if (t.text === '{') depth++;
      else if (t.text === '}') depth--;
      out += /^\\[A-Za-z@]+$/.test(t.text) ? t.text + ' ' : t.text;
      if (t.text === ';' && depth === 0) return out;
    }
    return null;
  };

  // amsgen's test is on the supplied tokens, not their expansion.
  MATH_MACROS['\\@ifempty'] = (ctx) => {
    const [no, yes, test] = ctx.consumeArgs(3);
    return { tokens: tokText(test).trim() ? no : yes, numArgs: 0 };
  };

  // Plain TeX's \penalty takes a signed number and draws nothing. \index also
  // produces no output; its optional argument is the index's name (imakeidx).
  // amsmidx's two-argument \index{name}{entry} is set up in katexMacros, only
  // for papers that load it.
  MATH_MACROS['\\penalty'] = (ctx) => {
    ctx.consumeSpaces();
    if (/^[-+]$/.test(ctx.future().text)) {
      ctx.popToken();
      ctx.consumeSpaces();
    }
    // a number written as a constant: \penalty\@M, \penalty\@m
    if (/^\\@(?:M|m|MM|ne)$/.test(ctx.future().text)) ctx.popToken();
    else while (/^\d$/.test(ctx.future().text)) ctx.popToken();
    return '';
  };
  MATH_MACROS['\\linebreak'] = (ctx) => { optBracket(ctx); return ''; };
  MATH_MACROS['\\nolinebreak'] = MATH_MACROS['\\linebreak'];
  // plain TeX's \root 3\of{x}: \sqrt[3]{x} (a \root with no \of stays an error)
  // (the index's own tokens, as written: its text and sizes stay as they are)
  MATH_MACROS['\\root'] = (ctx) => {
    const Token = ctx.future().constructor;
    const index = [];
    for (let depth = 0; ;) {
      const t = ctx.popToken();
      if (t.text === 'EOF') throw new Error('\\root without \\of');
      if (depth === 0 && t.text === '\\of') break;
      if (t.text === '{') depth++;
      else if (t.text === '}') depth--;
      index.push(t);
    }
    const tokens = [new Token('\\sqrt'), new Token('['), new Token('{'), ...index, new Token('}'), new Token(']')];
    return { tokens: tokens.reverse(), numArgs: 0 };
  };
  // \ss in a formula: LaTeX prints ß there (with a warning), as in text
  MATH_MACROS['\\texglassSs'] = () => ({ tokens: [{ text: '\\ss', noexpand: true }], numArgs: 0 });
  MATH_MACROS['\\ss'] = (ctx) => (ctx.mode === 'math' ? '\\text{\\texglassSs}' : '\\texglassSs');
  MATH_MACROS['\\index'] = (ctx) => {
    optBracket(ctx);
    group(ctx);
    return '';
  };
  const amsmidxIndex = (ctx) => {
    group(ctx);
    group(ctx);
    return '';
  };
  // Box measurements and glue affect layout, not visible math. The commands
  // are dropped so register values need not be simulated for simple fallbacks.
  for (const name of ['settowidth', 'settoheight', 'settodepth', 'setlength', 'addtolength']) {
    MATH_MACROS['\\' + name] = (ctx) => { group(ctx); group(ctx); return ''; };
  }
  MATH_MACROS['\\newlength'] = (ctx) => { group(ctx); return ''; };
  for (const name of ['hss', 'vss', 'vfill', 'hfil', 'vfil']) MATH_MACROS['\\' + name] = '';
  MATH_MACROS['\\makecell'] = (ctx) => {
    optBracket(ctx);
    const table = `\\begin{gathered}${group(ctx)}\\end{gathered}`;
    return ctx.mode === 'text' ? `$${table}$` : table;
  };
  MATH_MACROS['\\markright'] = (ctx) => { group(ctx); return ''; };

  // Zapf Dingbats' check/cross marks and the two sets of circled numbers.
  // Unknown numbers stay a visible \ding error instead of a wrong glyph.
  const DINGBATS = Object.assign({},
    Object.fromEntries(['✓', '✔', '✕', '✖', '✗', '✘'].map((c, i) => [51 + i, c])),
    Object.fromEntries(['❶', '❷', '❸', '❹', '❺', '❻', '❼', '❽', '❾', '❿'].map((c, i) => [182 + i, c])),
    Object.fromEntries(['➀', '➁', '➂', '➃', '➄', '➅', '➆', '➇', '➈', '➉'].map((c, i) => [192 + i, c])));
  // xcolor mixes in a formula (\color{black!33}, \textcolor{red!50!blue}{…}):
  // KaTeX takes only names and hex, so the mix is worked out as a hex colour.
  const XCOLOR_RGB = {
    black: [0, 0, 0], white: [255, 255, 255], red: [255, 0, 0], green: [0, 255, 0], blue: [0, 0, 255],
    cyan: [0, 255, 255], magenta: [255, 0, 255], yellow: [255, 255, 0], gray: [128, 128, 128],
    darkgray: [64, 64, 64], lightgray: [191, 191, 191], brown: [191, 128, 64], lime: [191, 255, 0],
    olive: [128, 128, 0], orange: [255, 128, 0], pink: [255, 191, 191], purple: [191, 0, 64],
    teal: [0, 128, 128], violet: [128, 0, 128],
  };
  // \color, \textcolor and \colorbox with a mix or a [model]{values} colour, rewritten in the
  // formula's text (KaTeX drops a \color macro after each formula, so not as a macro).
  const XCOLOR_ARG = /\\(color|textcolor|colorbox)\s*(?:\[\s*(rgb|RGB|HTML|gray)\s*\])?\s*\{([^{}]*)\}/g;
  const mathColors = (tex) => (!/\\(?:color|textcolor|colorbox)\b/.test(tex) ? tex : tex.replace(XCOLOR_ARG, (all, cmd, model, spec) => {
    const v = spec.split(',').map((x) => parseFloat(x));
    let hex = null;
    if (model === 'HTML' && /^\s*[0-9A-Fa-f]{6}\s*$/.test(spec)) hex = '#' + spec.trim();
    else if (model === 'rgb' && v.length === 3) hex = '#' + v.map((x) => Math.round(Math.max(0, Math.min(1, x)) * 255).toString(16).padStart(2, '0')).join('');
    else if (model === 'RGB' && v.length === 3) hex = '#' + v.map((x) => Math.round(Math.max(0, Math.min(255, x))).toString(16).padStart(2, '0')).join('');
    else if (model === 'gray' && v.length === 1) hex = '#' + Math.round(Math.max(0, Math.min(1, v[0])) * 255).toString(16).padStart(2, '0').repeat(3);
    else if (!model) hex = mathColor(spec);
    return hex && hex !== spec ? `\\${cmd}{${hex}}` : all;
  }));
  const mathColor = (spec) => {
    // TikZ's own colour form, as quiver writes it: rgb,255:red,0;green,14;blue,204
    const tikzRgb = /^\s*rgb\s*,\s*([\d.]+)\s*:\s*red\s*,\s*([\d.]+)\s*;\s*green\s*,\s*([\d.]+)\s*;\s*blue\s*,\s*([\d.]+)\s*$/.exec(spec);
    if (tikzRgb) {
      const max = parseFloat(tikzRgb[1]) || 1;
      return '#' + tikzRgb.slice(2).map((x) => Math.round(Math.max(0, Math.min(1, parseFloat(x) / max)) * 255).toString(16).padStart(2, '0')).join('');
    }
    const parts = spec.trim().split('!').map((p) => p.trim());
    if (parts.length < 2 || !XCOLOR_RGB[parts[0]]) return spec;
    let c = XCOLOR_RGB[parts[0]];
    for (let k = 1; k < parts.length; k += 2) {
      const pct = Math.max(0, Math.min(100, parseFloat(parts[k]) || 0)) / 100;
      const other = k + 1 < parts.length ? XCOLOR_RGB[parts[k + 1]] : XCOLOR_RGB.white;
      if (!other) return spec;
      c = c.map((v, n) => Math.round(v * pct + other[n] * (1 - pct)));
    }
    return '#' + c.map((v) => v.toString(16).padStart(2, '0')).join('');
  };
  MATH_MACROS['\\texglassDing'] = () => ({ tokens: [{ text: '\\ding', noexpand: true }], numArgs: 0 });
  MATH_MACROS['\\ding'] = (ctx) => {
    const code = group(ctx).trim();
    return DINGBATS[code] ? `\\text{${DINGBATS[code]}}` : `\\texglassDing{${code}}`;
  };

  // siunitx quantities. Prefixes attach directly to units; \square and \cubic
  // exponentiate the following unit, and \per is a solidus between unit parts.
  const SI_UNITS = {
    nano: 'n', micro: '\\text{μ}', milli: 'm', centi: 'c', kilo: 'k', mega: 'M', giga: 'G', tera: 'T',
    meter: 'm', metre: 'm', hertz: 'Hz', cm: 'cm', volt: 'V', second: 's', kelvin: 'K',
    gram: 'g', joule: 'J', mole: 'mol', atom: 'atom', eV: 'eV', meV: 'meV', percent: '\\%', AA: '\\text{Å}',
    pico: 'p', femto: 'f', deci: 'd', hecto: 'h', peta: 'P', exa: 'E',
    kilogram: 'kg', ampere: 'A', candela: 'cd', tesla: 'T', gauss: 'G', angstrom: '\\text{Å}', electronvolt: 'eV',
    watt: 'W', newton: 'N', pascal: 'Pa', ohm: '\\Omega', coulomb: 'C', farad: 'F', henry: 'H', siemens: 'S',
    weber: 'Wb', becquerel: 'Bq', gray: 'Gy', sievert: 'Sv', lumen: 'lm', lux: 'lx', radian: 'rad', steradian: 'sr',
    liter: 'L', litre: 'L', tonne: 't', bar: 'bar', barn: 'b', decibel: 'dB', minute: 'min', hour: 'h', day: 'd',
    degree: '{}^{\\circ}', arcminute: '\\text{′}', arcsecond: '\\text{″}', degreeCelsius: '{}^{\\circ}\\mathrm{C}',
    astronomicalunit: 'au', parsec: 'pc', dalton: 'Da', molar: 'M', dB: 'dB', elementarycharge: '\\mathit{e}',
    planckbar: '\\hbar', electronmass: '\\mathit{m}_\\mathrm{e}', speedoflight: '\\mathit{c}', bohr: '\\mathit{a}_0',
    keV: 'keV', MeV: 'MeV', GeV: 'GeV', TeV: 'TeV', nm: 'nm', um: '\\text{μ}m', mm: 'mm', km: 'km', ms: 'ms', us: '\\text{μ}s',
    ns: 'ns', ps: 'ps', fs: 'fs', Hz: 'Hz', kHz: 'kHz', MHz: 'MHz', GHz: 'GHz', mA: 'mA', kV: 'kV', mV: 'mV', mW: 'mW',
    kW: 'kW', MW: 'MW', GW: 'GW', K: 'K', mK: 'mK', g: 'g', kg: 'kg', mg: 'mg', mol: 'mol', mmol: 'mmol', L: 'L', mL: 'mL',
    s: 's', m: 'm', V: 'V', A: 'A', W: 'W', J: 'J', N: 'N', T: 'T', Pa: 'Pa', kPa: 'kPa', MPa: 'MPa', GPa: 'GPa',
    byte: 'B', bit: 'bit', kibi: 'Ki', mebi: 'Mi', gibi: 'Gi', tebi: 'Ti',
  };
  const SI_POWER = new RegExp('\\\\(square|cubic)\\s*((?:\\\\(?:nano|micro|milli|centi|kilo|mega|giga|tera)\\s*)?\\\\[A-Za-z]+\\s*)', 'g');
  const siUnit = (units) => {
    const unit = units.replace(SI_POWER, (_, power, prefixAndUnit) => `${prefixAndUnit.trim()}^{${power === 'square' ? 2 : 3}}`)
      .replace(/\\per(?![A-Za-z])/g, '/')
      .replace(/\\([A-Za-z]+)(?![A-Za-z])/g, (all, name) => SI_UNITS[name] || all)
      .replace(/\s+/g, '');
    return `\\mathrm{${unit}}`;
  };
  // siunitx numbers: 1.2e3 as 1.2 × 10³ and a ± uncertainty; anything else as it is.
  const siNumber = (number) => number.trim()
    .replace(/^([-+]?[\d.]+)\s*[eE]\s*([-+]?\d+)$/, (_, m, e) => `${m}\\times 10^{${e}}`)
    .replace(/\s*\+-\s*/, '\\pm ');
  const siQuantity = (number, units) => `${siNumber(number)}\\,${siUnit(units)}`;
  const inMath = (ctx, tex) => (ctx.mode === 'text' ? `$${tex}$` : tex);
  // \SI{n}{u} / \qty (v3), \si{u} / \unit (v3), \num{n}, \ang{n}, \SIrange{a}{b}{u};
  // options in [...] are dropped. The units package's \unit[value]{unit} has its
  // value in brackets instead, and is told apart by that.
  MATH_MACROS['\\SI'] = (ctx) => {
    optBracket(ctx);
    const number = group(ctx);
    optBracket(ctx);
    return inMath(ctx, siQuantity(number, group(ctx)));
  };
  MATH_MACROS['\\si'] = (ctx) => { optBracket(ctx); return inMath(ctx, siUnit(group(ctx))); };
  MATH_MACROS['\\unit'] = (ctx) => {
    // siunitx's options are key=value (per-mode=symbol); the units package's value is not
    let value = optBracket(ctx);
    if (value !== null && /=/.test(value)) value = null;
    const unit = siUnit(group(ctx));
    return inMath(ctx, value !== null ? `${siNumber(value)}\\,${unit}` : unit);
  };
  MATH_MACROS['\\unitfrac'] = (ctx) => {
    const value = optBracket(ctx);
    const unit = `${siUnit(group(ctx))}/${siUnit(group(ctx))}`;
    return inMath(ctx, value !== null ? `${siNumber(value)}\\,${unit}` : unit);
  };
  MATH_MACROS['\\num'] = (ctx) => { optBracket(ctx); return inMath(ctx, siNumber(group(ctx))); };
  MATH_MACROS['\\ang'] = (ctx) => {
    optBracket(ctx);
    const parts = group(ctx).split(';');
    const marks = ['^{\\circ}', '\\text{′}', '\\text{″}'];
    return inMath(ctx, parts.map((p, k) => (p.trim() ? siNumber(p) + marks[k] : '')).join(''));
  };
  MATH_MACROS['\\SIrange'] = (ctx) => {
    optBracket(ctx);
    const a = group(ctx);
    const b = group(ctx);
    const u = siUnit(group(ctx));
    return inMath(ctx, `${siNumber(a)}\\,${u}\\text{ to }${siNumber(b)}\\,${u}`);
  };
  MATH_MACROS['\\numrange'] = (ctx) => {
    optBracket(ctx);
    const a = group(ctx);
    return inMath(ctx, `${siNumber(a)}\\text{ to }${siNumber(group(ctx))}`);
  };

  // Text symbols that KaTeX knows only inside \text (textcomp, textgreek), so
  // a formula that uses them directly ($\textmu$m, \text{\textgamma}) works.
  const TEXT_SYMBOLS = {
    textless: '<', textgreater: '>', textendash: '–', textemdash: '—', textdegree: '°', textmu: 'µ',
    textonehalf: '½', textonequarter: '¼', textthreequarters: '¾', texttimes: '×', textdiv: '÷', textpm: '±',
    textminus: '−', textcelsius: '℃', textohm: 'Ω', textlnot: '¬', textsterling: '£', texteuro: '€',
    // marvosym's euro signs
    EUR: '€', EURtm: '€', EURhv: '€', EURcr: '€', EURdig: '€',
  };
  const TEXT_GREEK = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta', 'theta', 'iota', 'kappa', 'lambda', 'mu',
    'nu', 'xi', 'omicron', 'pi', 'rho', 'sigma', 'tau', 'upsilon', 'phi', 'chi', 'psi', 'omega'];
  TEXT_GREEK.forEach((g, k) => {
    const lower = String.fromCharCode((k < 17 ? 0x3b1 : 0x3b2) + k);
    TEXT_SYMBOLS['text' + g] = lower;
    TEXT_SYMBOLS['text' + g[0].toUpperCase() + g.slice(1)] = lower.toUpperCase();
  });
  for (const [name, ch] of Object.entries(TEXT_SYMBOLS)) MATH_MACROS['\\' + name] = `\\text{${ch}}`;
  // Upright Greek: upgreek's \upalpha, \Upgamma and txfonts/pxfonts' \alphaup, \varepsilonup
  // (the paper's own definitions win, as for every default here)
  TEXT_GREEK.forEach((g, k) => {
    const lower = String.fromCharCode((k < 17 ? 0x3b1 : 0x3b2) + k);
    MATH_MACROS['\\up' + g] = `\\mathord{\\textup{${lower}}}`;
    MATH_MACROS['\\' + g + 'up'] = `\\mathord{\\textup{${lower}}}`;
    MATH_MACROS['\\Up' + g] = `\\mathrm{${lower.toUpperCase()}}`;
  });
  for (const [g, ch] of Object.entries({ varepsilon: 'ε', vartheta: 'ϑ', varpi: 'ϖ', varrho: 'ϱ', varsigma: 'ς', varphi: 'φ' })) {
    MATH_MACROS['\\up' + g] = `\\mathord{\\textup{${ch}}}`;
    MATH_MACROS['\\' + g + 'up'] = `\\mathord{\\textup{${ch}}}`;
  }
  // (upright ε and φ: upgreek's \upepsilon and \upphi are ϵ and ϕ, as \epsilon and \phi are)
  // Lowercase Greek goes through \textup: KaTeX's \mathrm has no lowercase Greek and falls back to italic.
  MATH_MACROS['\\upepsilon'] = MATH_MACROS['\\epsilonup'] = '\\mathord{\\textup{ϵ}}';
  MATH_MACROS['\\upphi'] = MATH_MACROS['\\phiup'] = '\\mathord{\\textup{ϕ}}';
  Object.assign(MATH_MACROS, {
    // txfonts' other blackboard letters, drawn as amssymb's
    '\\varmathbb': '\\mathbb{#1}',
    // LaTeX's \shortstack[pos]{row \\ row}: its rows (text) one above the other, centred
    '\\shortstack': (ctx) => {
      const col = { l: 'l', r: 'r' }[(optBracket(ctx) || '').trim()] || 'c';
      const rows = splitRows(group(ctx)).map(([row, gap]) => `\\text{${row}}${gap === null ? '' : `\\\\${gap}`}`);
      return inMath(ctx, `\\begin{array}{${col}}${rows.join('')}\\end{array}`);
    },
    // \vline in a formula (f\vline_{x=0}, an evaluation bar): a rule the height of a line
    '\\vline': '\\mathord{\\rule[-3.5pt]{0.4pt}{12pt}}',
    // LaTeX's space-keeping pair around \cite and \label internals: nothing to draw
    '\\@bsphack': '',
    // LaTeX's \ignorespacesafterend at the end of an environment's code: nothing to draw
    '\\ignorespacesafterend': '',
    '\\@esphack': '',
  });
  Object.assign(MATH_MACROS, {
    '\\textsl': '\\textit{#1}',
    // plain TeX's \oalign{x\cr\hidewidth.\hidewidth}: drawn like \ooalign, one over the other
    '\\oalign': MATH_MACROS['\\ooalign'],
    // cancel's \cancelto{value}{x}: struck out, with the value it tends to
    // hyperref's \texorpdfstring{TeX}{bookmark text}: the TeX
    '\\texorpdfstring': (ctx) => { const tex = group(ctx); group(ctx); return `{${tex}}`; },
    '\\cancelto': '{\\cancel{#2}}^{\\,#1}',
    // babel: the language changes nothing in a formula
    '\\selectlanguage': (ctx) => { group(ctx); return ''; },
    '\\foreignlanguage': (ctx) => { optBracket(ctx); group(ctx); return `\\text{${group(ctx)}}`; },
    // old font switches: \sl (slanted) and \mit (math italic); \got / \goth (fraktur)
    '\\sl': '\\it',
    '\\mit': '\\it',
    '\\Breve': '\\breve{#1}',
    '\\boxempty': '\\Box',
    '\\leftsquigarrow': '\\mathrel{\\text{⇜}}',
    '\\mapsfrom': '\\mathrel{\\text{↤}}',
    '\\Mapsfrom': '\\mathrel{\\text{⤆}}',
    '\\longmapsfrom': '\\mathrel{\\text{⟻}}',
    '\\iddots': '\\mathinner{\\text{⋰}}',
    // astronomy: wasysym/marvosym bodies, aastex and MNRAS/A&A shorthands
    '\\Earth': '\\mathord{\\text{♁}}',
    '\\earth': '\\mathord{\\text{♁}}',
    '\\Moon': '\\mathord{\\text{☾}}',
    '\\leftmoon': '\\mathord{\\text{☾}}',
    '\\Sun': '\\odot',
    '\\sun': '\\odot',
    '\\arcdeg': '{}^{\\circ}',
    '\\fdg': '\\mathrlap{.}{}^{\\circ}',
    '\\farcm': '\\mathrlap{.}\\text{′}',
    '\\farcs': '\\mathrlap{.}\\text{″}',
    '\\la': '\\lesssim',
    '\\ga': '\\gtrsim',
    // plain TeX's \cases{…\cr…}, \matrix{…} and \pmatrix{…}
    '\\cases': '\\begin{cases}#1\\end{cases}',
    '\\matrix': '\\begin{matrix}#1\\end{matrix}',
    '\\pmatrix': '\\begin{pmatrix}#1\\end{pmatrix}',
    // layout that draws nothing in a formula
    '\\ignorespaces': '',
    '\\noindent': '',
    '\\thicklines': '',
    '\\thinlines': '',
    // \MakeUppercase{iv} (Roman numerals in a subscript): the letters, not commands, in capitals
    // (\MakeUppercase{\romannumeral 2}: II)
    '\\MakeUppercase': (ctx) => {
      const body = group(ctx);
      const n = /^\s*\\romannumeral\s*(\d+)\s*$/.exec(body);
      if (n) return `\\mathrm{${roman(+n[1]).toUpperCase()}}`;
      return body.replace(/(\\[A-Za-z@]+)|[a-z]+/g, (m, cs) => cs || m.toUpperCase());
    },
    '\\MakeLowercase': (ctx) => group(ctx).replace(/(\\[A-Za-z@]+)|[A-Z]+/g, (m, cs) => cs || m.toLowerCase()),
    '\\offinterlineskip': '',
    '\\nointerlineskip': '',
    '\\selectfont': '',
    '\\discretionary': (ctx) => ({ tokens: ctx.consumeArgs(3)[2], numArgs: 0 }),
    '\\arraystretch': '1',
    '\\typeout': (ctx) => { group(ctx); return ''; },
    '\\addtocounter': (ctx) => { group(ctx); group(ctx); return ''; },
    '\\fontsize': (ctx) => { group(ctx); group(ctx); return ''; },
    // the Yoneda embedding's よ, from the Japanese min font (\usefont{U}{min}{m}{n}\symbol{'110})
    '\\usefont': (ctx) => {
      const [enc, fam] = ctx.consumeArgs(4).map(tokText);
      if (enc.trim() !== 'U' || fam.trim() !== 'min' || peekText(ctx) !== '\\symbol') return '';
      ctx.popToken();
      const code = tokText(ctx.consumeArgs(1)[0]).trim();
      if (code === "'110" || code === "'210" || code === '72' || code === '"48') return ctx.mode === 'text' ? '\u3088' : '\\text{\u3088}';
      return `\\textcolor{#cc0000}{\\text{\\textbackslash symbol}}`;
    },
    // \symbol{65}, {'101} or {"41}: the character at that position (ASCII and Latin-1)
    '\\symbol': (ctx) => {
      const code = tokText(ctx.consumeArgs(1)[0]).trim();
      const m = /^(?:'([0-7]+)|"([0-9A-Fa-f]+)|(\d+))$/.exec(code);
      const n = m && (m[1] ? parseInt(m[1], 8) : m[2] ? parseInt(m[2], 16) : +m[3]);
      if (!n || n < 32 || n > 255 || n === 127) return `\\textcolor{#cc0000}{\\text{\\textbackslash symbol}}`;
      const ch = String.fromCharCode(n);
      // \ ^ ~ have no escaped form in text (\\ is a line break, \^ and \~ accents)
      const special = { '\\': '\\textbackslash', '^': '\\textasciicircum', '~': '\\textasciitilde' };
      return `\\text{${special[ch] || (/[{}#$%&_]/.test(ch) ? '\\' + ch : ch)}}`;
    },
    '\\unskip': '',
    // \csname texttt\endcsname: the command of that name (a name of letters)
    '\\csname': (ctx) => {
      let name = '';
      for (let guard = 0; guard < 60; guard++) {
        const t = ctx.popToken().text;
        if (t === '\\endcsname' || t === 'EOF') break;
        name += t;
      }
      name = name.trim();
      return /^[A-Za-z@]+$/.test(name) ? `\\${name} ` : `\\textcolor{#cc0000}{\\text{\\textbackslash csname}}`;
    },
    // amsmath's \mod{m}, and a bare $\mod$ (the word, as TeX sets it with nothing to take)
    '\\mod': (ctx) => {
      const next = peekText(ctx);
      if (next === 'EOF' || next === '}' || next === '&' || next === '\\\\') return '\\mathrm{mod}';
      const arg = group(ctx);
      // braced only when written braced: \mod\left(…\right) keeps \left next to its delimiter
      return `\\mathchoice{\\kern18mu}{\\kern12mu}{\\kern12mu}{\\kern12mu}{\\rm mod}\\,\\,${next === '{' ? `{${arg}}` : arg}`;
    },
    // \* (a breakpoint showing × only at a line break) shows nothing
    '\\*': '',
    '\\marginpar': (ctx) => { optBracket(ctx); group(ctx); return ''; },
  });

  // --- KaTeX macros: l3fp arithmetic, leaders, \ifthenelse, loops ------------

  // l3fp's \fpeval{415.1/60} and \inteval{3*4}: plain arithmetic is worked out (anything else stays as written)
  const arithmetic = (src) => {
    let i = 0;
    const s = src.replace(/\s+/g, '');
    const num = () => {
      if (s[i] === '(') { i++; const v = sum(); if (s[i++] !== ')') throw new Error('paren'); return v; }
      if (s[i] === '-') { i++; return -num(); }
      if (s[i] === '+') { i++; return num(); }
      const m = /^(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/i.exec(s.slice(i));
      if (!m) throw new Error('number');
      i += m[0].length;
      return parseFloat(m[0]);
    };
    const prod = () => { let v = num(); while (s[i] === '*' || s[i] === '/') v = s[i++] === '*' ? v * num() : v / num(); return v; };
    const sum = () => { let v = prod(); while (s[i] === '+' || s[i] === '-') v = s[i++] === '+' ? v + prod() : v - prod(); return v; };
    const v = sum();
    if (i !== s.length || !Number.isFinite(v)) throw new Error('rest');
    return v;
  };
  for (const [name, round] of [['fpeval', false], ['inteval', true]]) {
    MATH_MACROS['\\' + name] = (ctx) => {
      const expr = group(ctx);
      try {
        const v = arithmetic(expr);
        return String(round ? Math.round(v) : Number(v.toPrecision(15)));
      } catch (e) {
        return `{${expr}}`;
      }
    };
  }
  // \got / \goth: the old fraktur switch, {\got g} or \text{\got R}
  MATH_MACROS['\\got'] = MATH_MACROS['\\goth'] = (ctx) => inMath(ctx, `\\mathfrak{${group(ctx)}}`);
  // scalerel's \scaleto{x}{3pt}: x at its own size
  MATH_MACROS['\\scaleto'] = (ctx) => { const x = group(ctx); group(ctx); return `{${x}}`; };
  for (const name of ['fontencoding', 'fontfamily', 'fontseries', 'fontshape']) MATH_MACROS['\\' + name] = (ctx) => { group(ctx); return ''; };

  // PASJ's \timeform{1h23m45.6s} and \timeform{-0D.375}: hours, minutes and
  // seconds as raised letters, D as a degree sign, ' and '' as primes.
  MATH_MACROS['\\timeform'] = (ctx) => group(ctx).replace(/\s+/g, '')
    .replace(/''/g, '\\text{″}').replace(/'/g, '\\text{′}')
    .replace(/D/g, '{}^{\\circ}').replace(/([hms])/g, '{}^{\\mathrm{$1}}');

  // \cleaders\hbox{$=$}\hfill (and \leaders, \xleaders): a box repeated to fill
  // a space; in a formula the space has no width to fill, so draw the box once.
  const leaders = (ctx) => {
    const box = ctx.popToken().text;
    const content = /^\\(?:hbox|mbox|text)$/.test(box) ? `\\text{${group(ctx)}}` : box;
    const next = peekText(ctx);
    if (/^\\(?:hfill|hfil|hss)$/.test(next)) ctx.popToken();
    else if (next === '\\hskip') {
      ctx.popToken();
      while (/^[-+\d.]$|^[a-z]$/i.test(peekText(ctx))) ctx.popToken();
    }
    return content;
  };
  for (const name of ['cleaders', 'leaders', 'xleaders']) MATH_MACROS['\\' + name] = leaders;

  // Length registers: \arraycolsep=0.4\arraycolsep inside a formula sets them
  // (dropped: KaTeX keeps its own spacing); anywhere else they are their usual value.
  const LENGTHS = {
    arraycolsep: '5pt', tabcolsep: '6pt', fboxsep: '3pt', fboxrule: '0.4pt', arrayrulewidth: '0.4pt',
    doublerulesep: '2pt', mathsurround: '0pt', lineskip: '1pt', lineskiplimit: '0pt', baselineskip: '12pt',
    nulldelimiterspace: '1.2pt', scriptspace: '0.5pt', parindent: '15pt', parskip: '0pt',
  };
  for (const [name, value] of Object.entries(LENGTHS)) {
    MATH_MACROS['\\' + name] = (ctx) => {
      const next = peekText(ctx);
      if (next !== '=' && !/^[-+\d.]$/.test(next)) return value;
      if (next === '=') ctx.popToken();
      // a factor or length: -0.4, 2pt, 0.4\arraycolsep, 1.5ex plus 1pt
      while (/^[-+\d.,]$/.test(peekText(ctx))) ctx.popToken();
      const unit = peekText(ctx);
      if (/^\\[A-Za-z@]+$/.test(unit) && (LENGTHS[unit.slice(1)] || /^\\(?:[pz]@|ex@)$/.test(unit))) ctx.popToken();
      else if (/^[a-z]$/.test(unit)) {
        ctx.popToken();
        if (/^[a-z]$/.test(peekText(ctx))) ctx.popToken();
      }
      return '';
    };
  }
  // \varlim@{\displaystyle}{\rightarrowfill@}: lim above its arrow, within
  // the operator itself, so the caller can still attach a printed limit index.
  MATH_MACROS['\\varlim@'] = (ctx) => {
    group(ctx);
    const arrow = group(ctx);
    return `\\mathop{\\begin{gathered}\\operatorname{lim}\\\\{${arrow}}\\end{gathered}}`;
  };

  // \raisebox is a text box in LaTeX. KaTeX normally handles that itself, but
  // a box in an arrow label is parsed in math mode: keep $…$ inside \text there.
  // KaTeX's \raisebox has no [height][depth]: a zero one becomes \smash, any
  // other is dropped (it only changes the spacing around the box).
  const zeroLength = (len) => len !== null && /^\s*[-+]?(?:0+\.?0*|\.0+)\s*(?:[a-z]{2})?\s*$/.test(len);
  MATH_MACROS['\\texglassRaisebox'] = () => ({ tokens: [{ text: '\\raisebox', noexpand: true }], numArgs: 0 });
  MATH_MACROS['\\raisebox'] = (ctx) => {
    const shift = group(ctx);
    const height = optBracket(ctx);
    const depth = optBracket(ctx);
    const content = group(ctx);
    // raised by its own size (\raisebox{\depth}{…}, from a macro that gives only the shift):
    // the box at the baseline, as raiseBySize does with the box in sight
    if (/\\(?:height|depth|totalheight|width)(?![A-Za-z@])/.test(shift)) return `\\hbox{${content}}`;
    const body = ctx.mode !== 'text' && content.includes('$') ? `\\text{${content}}` : content;
    const box = `\\texglassRaisebox{${shift}}{${body}}`;
    const top = zeroLength(height);
    const bottom = zeroLength(depth);
    if (!top && !bottom) return box;
    const smash = `\\smash${top && bottom ? '' : top ? '[t]' : '[b]'}{${box}}`;
    return ctx.mode === 'text' ? `$${smash}$` : smash;
  };

  // ifthen's tests, used by macros that take an optional suffix: \equal,
  // \isempty (xifthen), \not, \AND, \OR and \( … \). A simple macro used as a
  // string is resolved (\newcommand{\default}{none}). A test that cannot be
  // decided here (\boolean, numbers, \lengthtest…) stays an error rather than
  // a guess, so a wrong branch never shows silently.
  const mathString = (ctx, value) => {
    let text = value.trim();
    for (let i = 0; i < 8; i++) {
      const m = /^\\[A-Za-z@]+\s*$/.exec(text);
      if (!m) break;
      const body = ctx.macros.get(m[0].trim());
      if (typeof body !== 'string' || body === text) break;
      text = body.trim();
    }
    return text;
  };
  const ifthenTest = (ctx, src) => {
    let i = 0;
    const word = () => {
      i = skipWhite(src, i);
      const m = /^\\([A-Za-z]+|[()])/.exec(src.slice(i));
      return m ? m[1] : null;
    };
    const take = (w) => { i = skipWhite(src, i) + w.length + 1; };
    let disjunction;
    const atom = () => {
      const w = word();
      if (w === 'not' || w === 'NOT') { take(w); const v = atom(); return v === null ? null : !v; }
      if (w === '(') {
        take(w);
        const v = disjunction();
        if (v === null || word() !== ')') return null;
        take(')');
        return v;
      }
      if (w === 'equal') {
        take(w);
        const x = readArg(src, i);
        const y = readArg(src, x.end);
        i = y.end;
        return mathString(ctx, x.content) === mathString(ctx, y.content);
      }
      if (w === 'isempty') {
        take(w);
        const x = readArg(src, i);
        i = x.end;
        return mathString(ctx, x.content) === '';
      }
      return null;
    };
    // ifthen gives \AND and \OR no precedence: read left to right
    disjunction = () => {
      let v = atom();
      for (let w = word(); v !== null && (w === 'AND' || w === 'OR'); w = word()) {
        take(w);
        const b = atom();
        v = b === null ? null : w === 'AND' ? v && b : v || b;
      }
      return v;
    };
    const value = disjunction();
    return value !== null && skipWhite(src, i) >= src.length ? value : null;
  };
  MATH_MACROS['\\ifthenelse'] = (ctx) => {
    const test = ifthenTest(ctx, group(ctx));
    const yes = group(ctx);
    const no = group(ctx);
    if (test === null) return { tokens: [{ text: '\\ifthenelse', noexpand: true }], numArgs: 0 };
    return test ? yes : no;
  };

  // etoolbox's string tests, as macros with an optional argument use them
  // (\newcommand{\Int}[2][]{\mathsf{int}\ifblank{#1}{}{_{#1}}(#2)})
  const stringTest = (test) => (ctx) => {
    const args = [];
    for (let k = test.length; k > 0; k--) args.push(group(ctx));
    const yes = group(ctx);
    const no = group(ctx);
    return test(...args) ? yes : no;
  };
  MATH_MACROS['\\ifblank'] = stringTest((a) => !a.trim());
  MATH_MACROS['\\ifstrempty'] = stringTest((a) => !a);
  MATH_MACROS['\\ifstrequal'] = stringTest((a, b) => a === b);
  // pdfTeX's \pdfstrcmp{a}{b}: 0 when the strings are the same, as \ifnum tests it
  // compares the expanded strings, as pdfTeX does (\def\one{1}: \pdfstrcmp{\one}{1} is 0)
  const expandedGroup = (ctx) => {
    const toks = ctx.consumeArgs(1)[0];
    if (!ctx.expandTokens) return tokText(toks);
    try {
      return tokText(ctx.expandTokens(toks).reverse());
    } catch (e) {
      return tokText(toks);
    }
  };
  MATH_MACROS['\\pdfstrcmp'] = (ctx) => {
    const a = expandedGroup(ctx);
    const b = expandedGroup(ctx);
    return a === b ? '0' : a < b ? '-1' : '1';
  };
  // LaTeX's list loops, as macros in formulas use them: \@for\x:=a,b,c\do{…\x…}
  // runs the body once per comma-separated item, \@tfor\x:=abc\do{…} once per
  // token or group, each time with \x set to the item
  const listLoop = (comma) => (ctx) => {
    ctx.consumeSpaces();
    const cs = ctx.popToken().text;
    if (!/^\\[A-Za-z@]+$/.test(cs)) return '';
    ctx.consumeSpaces();
    if (ctx.future().text === ':') ctx.popToken();
    if (ctx.future().text === '=') ctx.popToken();
    let list = tokText(ctx.consumeArg(['\\do']).tokens).trim();
    const body = group(ctx);
    // \@for expands the list once: \@for\x:=\mylist\do
    const named = /^\\[A-Za-z@]+$/.test(list) && ctx.macros.get(list);
    if (comma && named && typeof named === 'string') list = named;
    let items = [];
    if (comma) items = splitTop(list, (s, k) => (s[k] === ',' ? 1 : 0)).filter((x) => x.trim()).map((x) => x.trim());
    else {
      for (let k = skipWhite(list, 0); k < list.length; k = skipWhite(list, k)) {
        if (list[k] === '{') { const g = readGroup(list, k); items.push(g.content); k = g.end; continue; }
        const word = /^\\(?:[A-Za-z@]+|.)/.exec(list.slice(k));
        const item = word ? word[0] : list[k];
        items.push(item);
        k += item.length;
      }
    }
    return items.slice(0, 200).map((x) => `\\def${cs}{${x}}${body}`).join('');
  };
  // diagbox's corner of a table, in an array: \diagbox{lower left}{upper right}, the
  // labels as scripts on either side of a diagonal
  MATH_MACROS['\\diagbox'] = (ctx) => {
    optBracket(ctx);
    // two parts: lower left, upper right; three: lower left, middle, upper right
    const parts = [group(ctx), group(ctx)];
    if (peekText(ctx) === '{') parts.push(group(ctx));
    const box = (t) => `\\text{${t}}`;
    const mid = parts.length === 3 ? `${box(parts[1])}\\!\\diagdown\\!` : '';
    const tex = `{}_{${box(parts[0])}}\\!\\diagdown\\!${mid}{}^{${box(parts[parts.length - 1])}}`;
    return ctx.mode === 'text' ? `$${tex}$` : tex;
  };
  // \mathchardef\nn=12854 in a formula (a box trick's own name for a symbol): the
  // negation slash of the symbol font, other symbols draw nothing
  MATH_MACROS['\\mathchardef'] = (ctx) => {
    ctx.consumeSpaces();
    const cs = ctx.popToken().text;
    ctx.consumeSpaces();
    if (ctx.future().text === '=') ctx.popToken();
    let code = katexNumber(ctx);
    if (code === null && ctx.future().text === '"') {
      ctx.popToken();
      let hex = '';
      while (/^[0-9A-F]$/.test(ctx.future().text)) hex += ctx.popToken().text;
      code = hex ? parseInt(hex, 16) : null;
    }
    if (/^\\[A-Za-z@]+$/.test(cs)) ctx.macros.set(cs, code !== null && (code & 0xfff) === 0x236 ? '\\not' : '');
    return '';
  };
  MATH_MACROS['\\@for'] = listLoop(true);
  MATH_MACROS['\\@tfor'] = listLoop(false);

  // LaTeX allows rules in text boxes. An optional raise of zero and widths of
  // 1em/0.4pt are visible fallbacks for a register whose value is unavailable.
  const unmeasuredDimension = (ctx, s) => {
    if (s === null) return false;
    const match = /^\s*[+-]?(?:\d+\.?\d*|\.\d+)?\s*(\\[A-Za-z@]+\s*)$/.exec(s);
    // A user macro is already known to KaTeX and must resolve normally;
    // only an unnamed length register gets the layout fallback.
    return !!match && ctx.macros.get(match[1].trim()) === undefined;
  };
  MATH_MACROS['\\texglassRule'] = () => ({ tokens: [{ text: '\\rule', noexpand: true }], numArgs: 0 });
  MATH_MACROS['\\rule'] = (ctx) => {
    const shift = optBracket(ctx);
    const width = group(ctx);
    const height = group(ctx);
    const raise = unmeasuredDimension(ctx, shift) ? '[0pt]' : shift === null ? '' : `[${shift}]`;
    const w = unmeasuredDimension(ctx, width) ? '1em' : width;
    const h = unmeasuredDimension(ctx, height) ? '0.4pt' : height;
    return (ctx.mode === 'text' ? '$\\rule' : '\\texglassRule') + raise + `{${w}}{${h}}` + (ctx.mode === 'text' ? '$' : '');
  };
  // A command that only works in math, reached in a text box inside a formula
  // (\text{\ensuremath{\vec\psi}}, \tag*{\qed}): set as math there.
  const mathIn = (tex) => (ctx) => (ctx.mode === 'text' ? '$' + tex + '$' : tex);
  // \ensuremath{…} is just its argument in math; in a text box it is math again.
  MATH_MACROS['\\ensuremath'] = (ctx) => {
    const body = group(ctx);
    return ctx.mode === 'text' ? '$' + body + '$' : body;
  };
  // KaTeX reads the character · in a text box as \cdotp, which is a math symbol.
  MATH_MACROS['\\cdotp'] = (ctx) => (ctx.mode === 'text' ? '\\char183{}' : '\\mathpunct{\\cdot}');
  for (const n of ['\\hrulefill', '\\leftarrowfill', '\\rightarrowfill', '\\strut']) MATH_MACROS[n] = mathIn(MATH_MACROS[n]);
  MATH_MACROS['\\qed'] = mathIn('\\square');
  // \L and \l (Ł, ł) are text letters, but TeX prints them in a formula too
  // (KaTeX's text mode has no \L or \l: the letters themselves)
  MATH_MACROS['\\L'] = (ctx) => (ctx.mode === 'text' ? '\u0141' : '\\text{\u0141}');
  MATH_MACROS['\\l'] = (ctx) => (ctx.mode === 'text' ? '\u0142' : '\\text{\u0142}');
  MATH_MACROS['\\O'] = (ctx) => (ctx.mode === 'text' ? { tokens: [{ text: '\\O', noexpand: true }], numArgs: 0 } : '\\text{\u00d8}');
  MATH_MACROS['\\o'] = (ctx) => (ctx.mode === 'text' ? { tokens: [{ text: '\\o', noexpand: true }], numArgs: 0 } : '\\text{\u00f8}');
  MATH_MACROS['\\qedsymbol'] = mathIn('\\square');
  /**
   * Maths commands that a document class defines, set up when the paper loads
   * that class: Geometry & Topology's gtart/agtart \co (a colon with a thin
   * space after it, for maps f\co X\to Y) and REVTeX 3's \bbox (bold maths),
   * \case (a small fraction) and \alt (less than or about).
   */
  // physics' spaced words (\qand is \quad and \quad)
  const PHYSICS_QWORDS = ['if', 'then', 'else', 'otherwise', 'unless', 'given', 'using', 'assume', 'since', 'let', 'for', 'all', 'even', 'odd', 'integer', 'and', 'or', 'as', 'in'];
  // the physics package's commands that TeXglass draws (MATH_MACROS); one list for
  // registering them and for \usepackage{physics} replacing a paper's earlier definitions
  const PHYSICS_COMMANDS = ['abs', 'absolutevalue', 'norm', 'qty', 'pqty', 'bqty', 'vqty', 'Bqty', 'order', 'dd', 'dv', 'derivative',
    'pdv', 'partialderivative', 'ketbra', 'dyad', 'outerproduct', 'expval', 'ev', 'mel', 'matrixel', 'comm', 'commutator',
    'acomm', 'anticommutator', 'tr', 'Tr', 'rank', 'vb', 'vu', 'grad', 'curl', 'divergence', 'laplacian', 'cross', 'vdot', 'qq', 'qc', 'qcc', ...PHYSICS_QWORDS.map((w) => 'q' + w)];
  // (braced, so it is one symbol as a script or an argument: P_\openone, \sqrt\openone)
  const OPENONE = '{\\mathord{\\text{\\small 1}\\kern-3.3pt\\text{1}}}';
  const SPRINGER = { E: { nargs: 0, body: '\\mathrm{e}' }, D: { nargs: 0, body: '\\mathrm{d}' }, I: { nargs: 0, body: '\\mathrm{i}' } };
  const CLASS_MACROS = {
    gtart: { co: { nargs: 0, body: '\\colon\\thinspace' } },
    agtart: { co: { nargs: 0, body: '\\colon\\thinspace' } },
    // Springer's classes: upright e, d and i (\E^{x}, \D x, \I)
    svmult: SPRINGER, svmono: SPRINGER,
    // PASJ: the solar mass
    // MNRAS's old class: \bmath{x}, bold maths
    mn2e: { bmath: { nargs: 1, body: '\\boldsymbol{#1}' } },
    pasj00: { MO: { nargs: 0, body: 'M_\\odot' }, Mo: { nargs: 0, body: 'M_\\odot' } },
    pasj01: { MO: { nargs: 0, body: 'M_\\odot' }, Mo: { nargs: 0, body: 'M_\\odot' } },
    revtex: {
      bbox: { nargs: 1, body: '\\boldsymbol{#1}' },
      case: { nargs: 2, body: '{\\textstyle\\frac{#1}{#2}}' },
      alt: { nargs: 0, body: '\\lesssim' },
      openone: { nargs: 0, body: OPENONE },
    },
    // REVTeX 4's identity operator, as its ltxmath draws it: a small 1 against a 1
    revtex4: { openone: { nargs: 0, body: OPENONE } },
    'revtex4-1': { openone: { nargs: 0, body: OPENONE } },
    'revtex4-2': { openone: { nargs: 0, body: OPENONE } },
  };
  // the end-of-proof box of journal classes (gtart and others), for \tag*{\proofbox}
  MATH_MACROS['\\proofbox'] = mathIn('\\square');
  MATH_MACROS['\\qEd'] = mathIn('\\square'); // lmcs.cls
  // \b{o}, LaTeX's bar-under accent, which TeX also sets in a formula
  MATH_MACROS['\\b'] = '\\underline{#1}';
  // the dotless i and j of text, written in a formula
  MATH_MACROS['\\i'] = (ctx) => (ctx.mode === 'text' ? { tokens: [{ text: '\\i', noexpand: true }], numArgs: 0 } : '\\imath');
  MATH_MACROS['\\j'] = (ctx) => (ctx.mode === 'text' ? { tokens: [{ text: '\\j', noexpand: true }], numArgs: 0 } : '\\jmath');
  // \noalign{\medskip} between the rows of an array (as computer algebra
  // systems write matrices): KaTeX keeps its own row gaps.
  MATH_MACROS['\\noalign'] = (ctx) => { ctx.consumeArgs(1); return ''; };
  // page breaks inside a display mean nothing on a web page
  MATH_MACROS['\\displaybreak'] = (ctx) => { optBracket(ctx); return ''; };
  MATH_MACROS['\\allowdisplaybreaks'] = (ctx) => { optBracket(ctx); return ''; };
  // adjustbox's \adjustbox{scale=0.8}{…}: a box of its content, unscaled
  MATH_MACROS['\\adjustbox'] = (ctx) => {
    ctx.consumeArgs(1);
    ctx.consumeSpaces();
    return ctx.future().text === 'EOF' ? '' : `\\hbox{${group(ctx)}}`;
  };
  // glue that fills a box (\hbox{\hfil$\sim$\hfil}): boxes in KaTeX are only as wide as what they hold
  // paragraph alignment inside a box in a formula
  for (const n of ['centering', 'raggedright', 'raggedleft']) MATH_MACROS['\\' + n] = '';
  MATH_MACROS['\\hfil'] = '';
  MATH_MACROS['\\hss'] = '';

  // --- plain TeX in maths: rules, boxes, \halign, \vbox ----------------------

  /** em per unit, in a 10pt font; the sizes of plain TeX rules. */
  const EM_PER = { pt: 0.1, bp: 0.10037, mm: 0.28453, cm: 2.8453, in: 7.227, pc: 1.2, dd: 0.107, cc: 1.284, sp: 0.1 / 65536, em: 1, ex: 0.431, mu: 1 / 18 };
  /** The next tokens, if they spell one of words (height, depth, width): the word; else nothing is read. */
  function katexKeyword(ctx, words) {
    ctx.consumeSpaces();
    const read = [];
    let s = '';
    for (;;) {
      const t = ctx.future();
      if (!/^[a-z]$/i.test(t.text) || !words.some((w) => w.startsWith(s + t.text.toLowerCase()))) break;
      read.push(ctx.popToken());
      s += t.text.toLowerCase();
      if (words.includes(s)) return s;
    }
    for (let k = read.length - 1; k >= 0; k--) ctx.pushToken(read[k]);
    return null;
  }
  /**
   * The size of an assignment in a formula (\epsfxsize=3cm, \epsfxsize 0.5\hsize), as
   * written: the tokens are read. Null when no size follows.
   */
  function katexLengthText(ctx) {
    ctx.consumeSpaces();
    if (ctx.future().text === '=') { ctx.popToken(); ctx.consumeSpaces(); }
    let s = '';
    for (let t = ctx.future(); /^[-+0-9.,]$/.test(t.text); t = ctx.future()) { s += t.text === ',' ? '.' : t.text; ctx.popToken(); }
    ctx.consumeSpaces();
    const t = ctx.future();
    if (/^\\[A-Za-z@]+$/.test(t.text)) return s + ctx.popToken().text;
    if (!s) return null;
    katexKeyword(ctx, ['true']);
    const unit = katexKeyword(ctx, ['pt', 'pc', 'in', 'bp', 'cm', 'mm', 'dd', 'cc', 'sp', 'em', 'ex']);
    return unit ? s + unit : null;
  }
  /**
   * A TeX size after a keyword (height 1.6ex, width.4pt, depth -0.5em), in em.
   * A size made from a box or register (0.9\ht0) is read and gives null.
   */
  function katexDimen(ctx) {
    ctx.consumeSpaces();
    if (ctx.future().text === '=') { ctx.popToken(); ctx.consumeSpaces(); }
    let s = '';
    for (let t = ctx.future(); /^[-+0-9.,]$/.test(t.text); t = ctx.future()) { s += t.text === ',' ? '.' : t.text; ctx.popToken(); }
    ctx.consumeSpaces();
    const t = ctx.future();
    if (/^\\[A-Za-z@]+$/.test(t.text)) {
      ctx.popToken();
      // \ht0, \wd\mybox: the box's number or name too
      if (/^\\(ht|wd|dp)$/.test(t.text)) {
        ctx.consumeSpaces();
        if (/^\\/.test(ctx.future().text)) ctx.popToken();
        else while (/^\d$/.test(ctx.future().text)) ctx.popToken();
      }
      return null;
    }
    const unit = katexKeyword(ctx, Object.keys(EM_PER));
    const n = parseFloat(s === '-' || s === '+' || s === '' ? s + '1' : s);
    return unit && !isNaN(n) ? n * EM_PER[unit] : null;
  }
  // Plain TeX rules in a formula (\def\restriction{\vrule height 1.6ex depth 0pt
  // width 0.13ex\vrule height 0.13ex width 1.3ex}): KaTeX's \rule of the same
  // size. TeX stretches a rule with no height to the line; here it is a strut's.
  const plainRule = (vertical) => (ctx) => {
    const size = vertical ? { width: 0.04, height: 0.75, depth: 0.25 } : { width: 1, height: 0.04, depth: 0 };
    for (let word; (word = katexKeyword(ctx, ['height', 'depth', 'width'])); ) {
      const v = katexDimen(ctx);
      if (v !== null) size[word] = v;
    }
    const r = (x) => Math.round(x * 1000) / 1000;
    return `\\rule[${r(-size.depth)}em]{${r(Math.max(0, size.width))}em}{${r(Math.max(0, size.height + size.depth))}em}`;
  };
  // Plain TeX box registers in a formula (\setbox1=\hbox{$x$} … \box1): the
  // box's content is kept and put back. A register is a KaTeX macro, so it is
  // local to its group and to the formula; \box empties it, \copy does not.
  // Their sizes (\wd1) are not known.
  const boxNumber = (ctx) => {
    ctx.consumeSpaces();
    let t = ctx.popToken();
    if (/^\\/.test(t.text)) return t.text;
    let n = '';
    while (/^\d$/.test(t.text)) { n += t.text; t = ctx.popToken(); }
    ctx.pushToken(t);
    return n;
  };
  const boxKey = (n) => '\\texglassBox@' + n;
  MATH_MACROS['\\setbox'] = (ctx) => {
    const n = boxNumber(ctx);
    ctx.consumeSpaces();
    if (ctx.future().text === '=') ctx.popToken();
    ctx.consumeSpaces();
    const kind = ctx.future().text;
    if (!/^\\(hbox|vbox|vtop)$/.test(kind)) return '';
    ctx.popToken();
    ctx.macros.set(boxKey(n), { tokens: [], numArgs: 0, texglassBox: group(ctx) });
    return '';
  };
  // \box empties the box it reads, also after the group it is read in ends (the
  // same box object is emptied, so an outer box another group set stays)
  const useBox = (empty) => (ctx) => {
    const box = ctx.macros.get(boxKey(boxNumber(ctx)));
    if (!box || box.texglassBox === undefined) return '';
    const content = box.texglassBox;
    if (empty) box.texglassBox = undefined;
    return `\\hbox{${content}}`;
  };
  MATH_MACROS['\\box'] = useBox(true);
  MATH_MACROS['\\copy'] = useBox(false);
  // \ht2=0pt, \baselineskip=5pt: sizes of boxes and lines, which KaTeX sets itself
  const assignment = (box) => (ctx) => {
    if (box) boxNumber(ctx);
    ctx.consumeSpaces();
    if (ctx.future().text === '=') katexDimen(ctx);
    return '';
  };
  for (const n of ['ht', 'wd', 'dp']) MATH_MACROS['\\' + n] = assignment(true);
  for (const n of ['baselineskip', 'lineskip', 'lineskiplimit']) MATH_MACROS['\\' + n] = assignment(false);
  // \openup\jot (plain \eqalign's extra space between rows, in a paper's own copy of
  // it) and \n@space (no space beside a \right.): KaTeX spaces rows and delimiters itself
  MATH_MACROS['\\openup'] = (ctx) => {
    katexDimen(ctx);
    return '';
  };
  MATH_MACROS['\\n@space'] = '';
  // \normalbaselines (in a paper's own copy of plain TeX's \matrix or \cases): KaTeX's own rows
  MATH_MACROS['\\normalbaselines'] = '';
  // the math glue registers: set (\thickmuskip=.5\thickmuskip) dropped, as KaTeX
  // spaces atoms itself; read (\mskip\thinmuskip), their usual widths
  for (const [name, width] of Object.entries({ thinmuskip: 3, medmuskip: 4, thickmuskip: 5 })) {
    MATH_MACROS['\\' + name] = (ctx) => {
      const next = peekText(ctx);
      if (next !== '=' && !/^[-+\d.]$/.test(next)) return width + 'mu';
      if (next === '=') ctx.popToken();
      // a factor or a width (.5\thickmuskip, 4mu), then its stretch and shrink (plus 2mu minus 1mu)
      const glue = () => {
        while (/^[-+\d.,]$/.test(peekText(ctx))) ctx.popToken();
        const unit = peekText(ctx);
        if (/^\\(?:thin|med|thick)muskip$/.test(unit)) ctx.popToken();
        // (fil, fill, filll: up to two more l, and only after fil, as TeX reads them)
        else if (katexKeyword(ctx, ['mu', 'fil']) === 'fil' && katexKeyword(ctx, ['l'])) katexKeyword(ctx, ['l']);
      };
      glue();
      for (const word of ['plus', 'minus']) if (katexKeyword(ctx, [word])) glue();
      return '';
    };
  }
  // Plain TeX's \halign{template\cr rows} and \ialign (\halign with no
  // \tabskip), as macros use them to stack symbols: the rows as an array, each
  // cell put into its column's template (# in it) as a box, so a cell's $…$ is
  // maths again; \hfil on one side of # aligns the column. \noalign rows only
  // add space.
  // \tabskip=1em plus2em (glue between an alignment's columns), which the array's own spacing stands for
  const TABSKIP = /\\tabskip(?![A-Za-z@])\s*=?\s*(?:[-+]?\s*(?:\d+\.?\d*|\.\d+)?\s*(?:true\s*)?(?:pt|pc|in|bp|cm|mm|dd|cc|sp|em|ex|mu|fil+)\b|[-+]?\s*(?:\d+\.?\d*|\.\d+)?\s*\\[A-Za-z@]+)(?:\s*plus\s*[-+]?\s*(?:\d+\.?\d*|\.\d+)?\s*(?:pt|em|ex|cm|mm|in|fil+\b|\\[A-Za-z@]+))?(?:\s*minus\s*[-+]?\s*(?:\d+\.?\d*|\.\d+)?\s*(?:pt|em|ex|cm|mm|in|fil+\b|\\[A-Za-z@]+))?/g;
  const halign = (ctx) => {
    const body = group(ctx).replace(TABSKIP, '');
    const rows = splitTop(body, (s, i) => commandSep('crcr')(s, i) || commandSep('cr')(s, i));
    // a definition's ## may still be doubled here
    const template = splitTop((rows.shift() || '').replace(/##/g, '#'), cellSep);
    // && in the template: the columns after it repeat for as many cells as a row has
    // (plain TeX's \matrix: \hfil$#$\hfil&&\quad\hfil$#$\hfil); a template entry has a #,
    // so an empty one is where the && was
    const loop = template.findIndex((t, k) => k < template.length - 1 && !t.trim());
    if (loop >= 0) template.splice(loop, 1);
    const column = (k) => (loop < 0 || k < template.length ? Math.min(k, template.length - 1) : loop + ((k - loop) % (template.length - loop)));
    // a row holding only a strut that the next row takes back (\mathstrut\cr\noalign{\kern-\baselineskip}:
    // plain TeX's \matrix, above and below its rows) is left out; any other strut row stays
    const strut = /^\s*\\(?:math)?strut\s*$/;
    const takenBack = /^\s*\\noalign\s*\{\s*\\kern\s*-\s*\\baselineskip\s*\}/;
    const cells = rows
      .filter((row, k) => !(strut.test(row) && takenBack.test(rows[k + 1] || '')))
      .map((row) => row.replace(/\\noalign\s*\{(?:[^{}]|\{[^{}]*\})*\}/g, ''))
      .filter((row) => row.trim())
      .map((row) => splitTop(row, cellSep).map((cell, k) => {
        // \omit: this cell without its column's template
        const omit = /^\s*\\omit(?![A-Za-z@])/.exec(cell);
        const t = omit ? '#' : template[column(k)] || '#';
        if (omit) cell = cell.slice(omit[0].length);
        const filled = t.includes('#') ? t.replace('#', () => cell) : cell;
        return `\\hbox{${filled.replace(/\\(?:hfil{1,3}|hss|hidewidth)(?![A-Za-z@])/g, '')}}`;
      }).join('&'));
    if (!cells.length) return '';
    const width = Math.max(template.length, ...cells.map((row) => splitTop(row, cellSep).length));
    const cols = Array.from({ length: loop < 0 ? template.length : width }, (_, k) => template[column(k)]).map((t) => {
      const at = t.indexOf('#');
      const before = /\\(?:hfil|hss|hidewidth)(?![A-Za-z@])/.test(t.slice(0, Math.max(at, 0)));
      const after = /\\(?:hfil|hss|hidewidth)(?![A-Za-z@])/.test(t.slice(at + 1));
      return before && !after ? 'r' : after && !before ? 'l' : 'c';
    }).join('');
    // (less the array's padding at both ends, which \halign does not have)
    return `{\\kern-5pt\\def\\arraystretch{0.7}\\begin{array}{${cols}}${cells.join('\\cr ')}\\end{array}\\kern-5pt}`;
  };
  // xy-pic's \save … \restore draws extras beside an entry (a pullback corner,
  // say): left out, the entry stays
  MATH_MACROS['\\save'] = (ctx) => {
    for (let k = 0; k < 500; k++) {
      const t = ctx.popToken();
      if (t.text === '\\restore' || t.text === 'EOF') break;
    }
    return '';
  };
  // mhchem
  MATH_MACROS['\\ce'] = (ctx) => chemTex(group(ctx));
  // listings' inline code in a formula: \lstinline{x_1}, \lstinline[opts]|x|
  MATH_MACROS['\\lstinline'] = (ctx) => {
    optBracket(ctx);
    let code = '';
    if (peekText(ctx) === '{') code = group(ctx);
    else {
      const delim = ctx.popToken().text;
      for (let k = 0; k < 500; k++) {
        const t = ctx.popToken();
        if (t.text === delim || t.text === 'EOF') break;
        code += /^\\[A-Za-z@]+$/.test(t.text) ? t.text + ' ' : t.text;
      }
    }
    const esc = { '\\': '\\textbackslash{}', '{': '\\{', '}': '\\}', _: '\\_', '#': '\\#', $: '\\$', '%': '\\%', '&': '\\&', '~': '\\textasciitilde{}', '^': '\\textasciicircum{}' };
    return `\\texttt{${code.trim().replace(/[\\{}_#$%&~^]/g, (c) => esc[c])}}`;
  };
  // amssymb's older name
  MATH_MACROS['\\dasharrow'] = '\\dashrightarrow';
  // a footnote mark in a formula: the footnote's text follows the formula
  MATH_MACROS['\\footnotemark'] = (ctx) => { optBracket(ctx); return ''; };
  // \romannumeral 3 (iii), also after macro expansion
  MATH_MACROS['\\romannumeral'] = (ctx) => {
    let digits = '';
    ctx.consumeSpaces();
    while (/^\d$/.test(ctx.future().text)) digits += ctx.popToken().text;
    return digits ? `\\mathrm{${roman(+digits)}}` : '';
  };
  // \sbox\z@{…}: a box saved to be measured, which draws nothing
  MATH_MACROS['\\sbox'] = (ctx) => { ctx.consumeArgs(2); return ''; };
  MATH_MACROS['\\halign'] = halign;
  MATH_MACROS['\\ialign'] = halign;
  // \vtop{\box1\box2} and \vbox{\hbox{…}\hbox{…}}: the boxes stacked, one per row
  const vbox = (ctx) => {
    const body = group(ctx).replace(TABSKIP, '');
    // a box around an alignment: the alignment itself (an array, see halign)
    if (/\\[hi]align(?![A-Za-z@])/.test(body) && !/\\hbox(?![A-Za-z@])/.test(body.split(/\\[hi]align(?![A-Za-z@])/)[0])) return `{${body}}`;
    const rows = [];
    const re = /\\(?:box|copy)\s*(?:\d+|\\[A-Za-z@]+)|\\hbox\s*(?=\{)/y;
    let k = 0;
    for (;;) {
      while (/\s/.test(body[k] || '')) k++;
      if (k >= body.length) break;
      re.lastIndex = k;
      const m = re.exec(body);
      if (!m) { rows.length = 0; break; }
      if (/^\\hbox/.test(m[0])) {
        const g = readGroup(body, re.lastIndex);
        rows.push(`\\hbox{${g.content}}`);
        k = g.end;
      } else {
        rows.push(m[0]);
        k = re.lastIndex;
      }
    }
    if (rows.length < 2) return `\\hbox{${body}}`;
    return `{\\def\\arraystretch{0.7}\\begin{array}{c}${rows.join('\\\\')}\\end{array}}`;
  };
  MATH_MACROS['\\vtop'] = vbox;
  MATH_MACROS['\\vbox'] = vbox;
  MATH_MACROS['\\vrule'] = plainRule(true);
  MATH_MACROS['\\hrule'] = plainRule(false);

  // --- diagram arrows, inference rules, physics delimiters, derivatives ------

  // diagrams.sty horizontal arrows outside a diagram's grid. The older
  // braced labels and the newer superscript/subscript syntax are equivalent.
  function diagramMathArrow([symbol, stretchy]) {
    return (ctx) => {
      optBracket(ctx);
      let above = optGroup(ctx);
      let below = above === null ? null : optGroup(ctx);
      for (let mark; /^[\^_]$/.test(mark = peekText(ctx));) {
        ctx.popToken();
        if (mark === '^') above = group(ctx);
        else below = group(ctx);
      }
      if (!above && !below) return symbol;
      if (stretchy) return stretchy + (below ? '[{' + below + '}]' : '') + '{' + (above || '') + '}';
      const lower = below ? '\\underset{' + below + '}{' + symbol + '}' : symbol;
      return '\\mathrel{' + (above ? '\\overset{' + above + '}{' + lower + '}' : lower) + '}';
    };
  }
  // settings that change nothing KaTeX draws: \mathversion{bold}, \setlength{\arraycolsep}{0pt}
  MATH_MACROS['\\mathversion'] = (ctx) => { group(ctx); return ''; };
  MATH_MACROS['\\setlength'] = (ctx) => { ctx.consumeArgs(2); return ''; };
  // scalerel: \scalerel*{\Huge K}{\big(} draws its first argument at about the size of the second
  // (the unstarred form prints the second argument after it; [width] is ignored)
  MATH_MACROS['\\scalerel'] = (ctx) => {
    const starred = peekText(ctx) === '*';
    if (starred) ctx.popToken();
    optBracket(ctx);
    const symbol = group(ctx).replace(/\\(?:tiny|scriptsize|footnotesize|small|normalsize|large|Large|LARGE|huge|Huge)(?![A-Za-z])/g, '');
    const reference = group(ctx);
    // the reference as it is, so an operator such as \sum keeps its limits
    return '{\\large ' + symbol + '}' + (starred ? '' : ' ' + reference);
  };
  MATH_MACROS['\\textsubscript'] = (ctx) => {
    const content = '_{\\text{' + group(ctx) + '}}';
    return ctx.mode === 'text' ? '$' + '{}' + content + '$' : content;
  };
  MATH_MACROS['\\ifstrempty'] = (ctx) => {
    const value = group(ctx);
    const empty = group(ctx);
    const nonempty = group(ctx);
    return value === '' ? empty : nonempty;
  };
  // For nested KaTeX arrays, reserve the columns occupied by the cell.
  MATH_MACROS['\\multicolumn'] = (ctx) => {
    const count = Math.max(1, Math.min(100, Number.parseInt(group(ctx), 10) || 1));
    const alignment = group(ctx);
    const text = group(ctx);
    const left = alignment.includes('r') ? count - 1 : alignment.includes('c') ? Math.floor((count - 1) / 2) : 0;
    return '&'.repeat(left) + text + '&'.repeat(count - 1 - left);
  };
  function inferenceRule(ctx, mathpartir) {
    const mark = peekText(ctx);
    if (mark === '*' || (!mathpartir && (mark === '=' || mark === '-'))) ctx.popToken();
    const label = optBracket(ctx);
    const first = group(ctx);
    const second = group(ctx);
    const upper = mathpartir ? first : second;
    const lower = mathpartir ? second : first;
    // mathpartir's premises are parted by \\, \and or its own \+
    const premises = splitTop(mathpartir ? upper.replace(/\\and(?![A-Za-z@])|\\\+/g, '\\\\') : upper, mathpartir ? rowSep : cellSep).join('\\qquad ');
    const rule = mark === '='
      ? `\\begin{array}{c}${premises}\\\\[-.5ex]\\hline\\hline ${lower}\\end{array}`
      : `\\dfrac{${premises}}{${lower}}`;
    return label ? `{${rule}\\;{\\scriptstyle ${label}}}` : rule;
  }
  /** Read up to the matching `close` (for \qty(…), \qty|…|), nesting on `open`. */
  const until = (ctx, open, close) => {
    const out = [];
    for (let depth = 0; ;) {
      const t = ctx.popToken();
      if (t.text === 'EOF') break;
      if (t.text === close && depth === 0) break;
      if (t.text === open && open !== close) depth++;
      else if (t.text === close) depth--;
      out.push(t);
    }
    return tokText(out.reverse());
  };
  const SIZES = /^\\(big|Big|bigg|Bigg)$/;
  /** Delimiters round `body`: auto-sized, plain with a star, or \big-sized. */
  const delimited = (open, close, body, star, size) => {
    if (star) return `\\mathopen{${open}}${body}\\mathclose{${close}}`;
    if (size) return `\\mathopen{${size}l${open}}${body}\\mathclose{${size}r${close}}`;
    return `\\left${open} ${body} \\right${close}`;
  };
  const physDelim = (open, close) => (ctx) => {
    const star = optStar(ctx);
    const size = SIZES.test(peekText(ctx)) ? ctx.popToken().text : '';
    return delimited(open, close, group(ctx), star, size);
  };
  MATH_MACROS['\\abs'] = physDelim('\\lvert', '\\rvert');
  MATH_MACROS['\\absolutevalue'] = MATH_MACROS['\\abs'];
  MATH_MACROS['\\norm'] = physDelim('\\lVert', '\\rVert');
  MATH_MACROS['\\pqty'] = physDelim('(', ')');
  MATH_MACROS['\\bqty'] = physDelim('[', ']');
  MATH_MACROS['\\vqty'] = physDelim('\\lvert', '\\rvert');
  MATH_MACROS['\\Bqty'] = physDelim('\\{', '\\}');
  MATH_MACROS['\\qty'] = (ctx) => {
    const star = optStar(ctx);
    const size = SIZES.test(peekText(ctx)) ? ctx.popToken().text : '';
    const t = peekText(ctx);
    const pairs = { '(': ')', '[': ']', '|': '|' };
    if (pairs[t]) {
      ctx.popToken();
      const open = t === '|' ? '\\lvert' : t;
      const close = t === '|' ? '\\rvert' : pairs[t];
      return delimited(open, close, until(ctx, t, pairs[t]), star, size);
    }
    return delimited('\\{', '\\}', group(ctx), star, size);
  };
  MATH_MACROS['\\order'] = (ctx) => `\\mathcal{O}${MATH_MACROS['\\qty'](ctx)}`;
  MATH_MACROS['\\eval'] = (ctx) => {
    const t = peekText(ctx);
    if (t === '(' || t === '[') {
      ctx.popToken();
      return `\\left${t} ${until(ctx, t, '|')} \\right\\rvert`;
    }
    return `\\left. ${group(ctx)} \\right\\rvert`;
  };
  // derivatives: \dd x, \dd[n]{x}, \dv{f}{x}, \dv[n]{f}{x}, \dv{x}, \pdv{f}{x}{y}
  const D = '\\mathrm{d}';
  MATH_MACROS['\\dd'] = (ctx) => {
    const n = optBracket(ctx);
    const x = optGroup(ctx);
    return `\\mathop{}\\!${D}${n ? `^{${n}}` : ''}${x !== null ? `{${x}}` : ''}`;
  };
  const derivative = (d) => (ctx) => {
    const star = optStar(ctx);
    const n = optBracket(ctx);
    const pow = n ? `^{${n}}` : '';
    const a = group(ctx);
    const b = optGroup(ctx);
    if (b === null) return star ? `${d}${pow}/${d}{${a}}${pow}` : `\\frac{${d}${pow}}{${d}{${a}}${pow}}`;
    const c = d === '\\partial' ? optGroup(ctx) : null;
    if (c !== null) return `\\frac{${d}^{2} {${a}}}{${d}{${b}}\\,${d}{${c}}}`;
    return star ? `${d}${pow}{${a}}/${d}{${b}}${pow}` : `\\frac{${d}${pow}{${a}}}{${d}{${b}}${pow}}`;
  };
  MATH_MACROS['\\dv'] = derivative(D);
  MATH_MACROS['\\derivative'] = MATH_MACROS['\\dv'];
  MATH_MACROS['\\pdv'] = derivative('\\partial');
  MATH_MACROS['\\partialderivative'] = MATH_MACROS['\\pdv'];
  // plain TeX's \eqalignno{a &= b & (7)\cr …}: aligned rows, the third
  // column the row's number, set in maths as TeX does (\leqalignno: on the
  // left, by KaTeX's leqno look, which renderMathBody adds once it has run)
  let leftTagsSeen = false;
  const eqalignno = (ctx) => {
    const rows = splitTop(group(ctx), (t, k) => commandSep('crcr')(t, k) || commandSep('cr')(t, k)).filter((r) => r.trim());
    const out = rows.map((r) => {
      const [a = '', b = '', ...tag] = splitTop(r, cellSep);
      const t = tag.join('&').trim();
      return `${a}&${b}${t ? ` \\tag*{$${t}$}` : ''}`;
    });
    return `\\begin{align*}${out.join('\\\\')}\\end{align*}`;
  };
  MATH_MACROS['\\eqalignno'] = eqalignno;
  // a paper's own copy of plain TeX's centred lines with numbers at the right (see plainAlignment)
  MATH_MACROS['\\texglassLinesNo'] = (ctx) => {
    const rows = splitTop(group(ctx), (t, k) => commandSep('crcr')(t, k) || commandSep('cr')(t, k)).filter((r) => r.trim());
    const out = rows.map((r) => {
      const [a = '', ...tag] = splitTop(r, cellSep);
      const t = tag.join('&').trim();
      return `${a}${t ? ` \\tag*{$${t}$}` : ''}`;
    });
    return `\\begin{gather*}${out.join('\\\\')}\\end{gather*}`;
  };
  MATH_MACROS['\\leqalignno'] = (ctx) => {
    leftTagsSeen = true;
    return eqalignno(ctx);
  };
  // plain TeX's \fam: a family number (\fam0, \fam\z@, \fam\itfam) is
  // left out; a family a paper set up with a font (\fam\msbfam) is that
  // font's alphabet, by the family's own macro, which is read next
  // \global before an assignment to one of the paper's own registers (\global\advance\EqNo
  // by 1, \global\PropNo=0 in a numbering macro; also \count255) is left
  // out, as these last for the whole paper here anyway. Before anything else it is KaTeX's
  // own \global, through its internal \\globallong, which reads what follows as \global
  // does (expanding macros: \global\tag@false with \def\tag@false{\let…}); so do a
  // package's internal registers (see countMacros).
  /**
   * A macro that is the paper's own (or KaTeX's, as a string or token list), not one
   * of the register macros: an assignment reads on through it.
   */
  function userMacro(ctx, name, withArgs) {
    if (!/^\\[A-Za-z@]+$/.test(name)) return false;
    const m = ctx.macros.get(name);
    if (m === undefined) return false;
    if (typeof m === 'function') return typeof m.texglassBody === 'string' && (withArgs || !/#/.test(m.texglassBody));
    if (typeof m === 'string') return true;
    return !!m.tokens && (withArgs || !m.numArgs) && m.texglassCount === undefined && !m.unexpandable;
  }

  // \special{…} is for the DVI driver and shows nothing, except Scientific Word's
  // graphics (tcilatex \FRAME, \GRAPHIC): \special{language "Scientific Word";…
  // filename 'fig.gif';…} is that picture (see specialPicture)
  MATH_MACROS['\\special'] = (ctx) => {
    const text = ctx.consumeArg().tokens.map((t) => t.text).reverse().join('');
    const file = specialPicture(text);
    return file ? `\\includegraphics{${file}}` : '';
  };
  MATH_MACROS['\\global'] = (ctx) => {
    ctx.consumeSpaces();
    // a macro of the paper's before an assignment (\def\bump{\advance\n by1}: \global\bump)
    // is opened first, a step at a time, as TeX reads on to the assignment (one with
    // arguments too, which it takes: \def\bump#1{\advance\n by#1}, \global\bump{1})
    for (let k = 0; k < 8 && userMacro(ctx, ctx.future().text, true); k++) {
      const name = ctx.future().text;
      const body = ctx.macros.get(name);
      const text = typeof body === 'string' ? body : typeof body === 'function' ? body.texglassBody : body && body.tokens ? body.tokens.map((x) => x.text).reverse().join('') : '';
      // only one that leads to one of the paper's registers (else KaTeX's \global reads it)
      if (!/\\(?:advance|multiply|divide|count)(?![A-Za-z@])/.test(text) && !/^\s*\\[A-Za-z@]+/.test(text)) break;
      ctx.expandOnce();
      ctx.consumeSpaces();
    }
    const t = ctx.future();
    // \global\epsfxsize=…: for the rest of the formula and after it (see the epsf macros)
    if (ctx.macros.get(t.text)?.texglassEpsf) return { tokens: [new t.constructor('\\texglass@epsfglobal', t.loc)], numArgs: 0, unexpandable: true };
    const mark = (cs) => ctx.macros.get(cs)?.texglassCount;
    const mine = (cs) => mark(cs) === 'register' || cs === '\\count';
    let drop = mine(t.text);
    if (!drop && mark(t.text) === 'op') {
      const op = ctx.popToken();
      ctx.consumeSpaces();
      drop = mine(ctx.future().text);
      ctx.pushToken(op);
    }
    // the assignment that follows is told it is global
    // (unexpandable: an \edef keeps \global in what it defines, as TeX does)
    if (drop) return { tokens: [new t.constructor('\\texglass global', t.loc)], numArgs: 0, unexpandable: true };
    return { tokens: [new t.constructor('\\\\globallong', t.loc)], numArgs: 0, unexpandable: true };
  };
  MATH_MACROS['\\fam'] = (ctx) => {
    // TeX's integer assignment: an optional =, signs, then the number
    const skip = (re) => {
      ctx.consumeSpaces();
      if (!re.test(ctx.future().text)) return false;
      ctx.popToken();
      return true;
    };
    skip(/^=$/);
    while (skip(/^[+-]$/));
    ctx.consumeSpaces();
    if (/^\d$/.test(ctx.future().text)) {
      while (/^\d$/.test(ctx.future().text)) ctx.popToken();
    } else skip(/^\\(?:z@|@ne|tw@|thr@@|m@ne|itfam|bffam|ttfam|slfam)$/);
    return '';
  };
  // quantum notation (\bra, \ket and \braket are KaTeX's own)
  // \ketbra{a}{b} (also \dyad, \outerproduct) is |a⟩⟨b|, and |a⟩⟨a| with one argument
  // (starred: delimiters at their normal size)
  MATH_MACROS['\\ketbra'] = (ctx) => {
    const star = peekText(ctx) === '*';
    if (star) ctx.popToken();
    const a = group(ctx);
    const b = peekText(ctx) === '{' ? group(ctx) : a;
    return star ? `\\vert ${a} \\rangle\\!\\langle ${b} \\vert` : `\\left\\vert ${a} \\middle\\rangle\\!\\middle\\langle ${b} \\right\\vert`;
  };
  MATH_MACROS['\\dyad'] = MATH_MACROS['\\ketbra'];
  MATH_MACROS['\\outerproduct'] = MATH_MACROS['\\ketbra'];
  MATH_MACROS['\\expval'] = (ctx) => {
    const a = group(ctx);
    const b = optGroup(ctx);
    return b === null ? `\\left\\langle ${a} \\right\\rangle` : `\\left\\langle ${b} \\middle\\vert ${a} \\middle\\vert ${b} \\right\\rangle`;
  };
  MATH_MACROS['\\ev'] = MATH_MACROS['\\expval'];
  MATH_MACROS['\\mel'] = '\\left\\langle #1 \\middle\\vert #2 \\middle\\vert #3 \\right\\rangle';
  MATH_MACROS['\\matrixel'] = MATH_MACROS['\\mel'];
  MATH_MACROS['\\comm'] = '\\left[ #1 , #2 \\right]';
  MATH_MACROS['\\commutator'] = MATH_MACROS['\\comm'];
  MATH_MACROS['\\acomm'] = '\\left\\{ #1 , #2 \\right\\}';
  MATH_MACROS['\\anticommutator'] = MATH_MACROS['\\acomm'];
  MATH_MACROS['\\tr'] = '\\operatorname{tr}';
  MATH_MACROS['\\Tr'] = '\\operatorname{Tr}';
  MATH_MACROS['\\rank'] = '\\operatorname{rank}';
  // vectors: \vb{x} upright bold (\vb*{x} italic bold), \vu{x} a unit vector
  MATH_MACROS['\\vb'] = (ctx) => (optStar(ctx) ? `\\boldsymbol{${group(ctx)}}` : `\\mathbf{${group(ctx)}}`);
  MATH_MACROS['\\vu'] = (ctx) => (optStar(ctx) ? `\\hat{\\boldsymbol{${group(ctx)}}}` : `\\hat{\\mathbf{${group(ctx)}}}`);
  MATH_MACROS['\\grad'] = '\\nabla';
  MATH_MACROS['\\curl'] = '\\nabla\\times';
  MATH_MACROS['\\divergence'] = '\\nabla\\cdot';
  MATH_MACROS['\\laplacian'] = '\\nabla^2';
  MATH_MACROS['\\cross'] = '\\times';
  MATH_MACROS['\\vdot'] = '\\cdot';
  MATH_MACROS['\\qq'] = '\\quad\\text{#1}\\quad';
  MATH_MACROS['\\qc'] = ',\\quad';
  // physics' spaced words: \qand is \quad and \quad, \qcc the complex conjugate
  for (const w of PHYSICS_QWORDS) {
    MATH_MACROS['\\q' + w] = `\\quad\\text{${w}}\\quad`;
  }
  MATH_MACROS['\\qcc'] = '\\quad\\text{c.c.}\\quad';
  // ulem inside formulas (as in \text{\uline{…}}); KaTeX has \underline and \sout
  MATH_MACROS['\\uline'] = '\\underline{#1}';
  MATH_MACROS['\\uuline'] = '\\underline{\\underline{#1}}';
  MATH_MACROS['\\uwave'] = '\\underline{#1}';
  MATH_MACROS['\\dashuline'] = '\\underline{#1}';
  MATH_MACROS['\\dotuline'] = '\\underline{#1}';
  MATH_MACROS['\\xout'] = '\\sout{#1}';

  // --- array specs, paired delimiters, user and xparse macros for KaTeX ------

  /**
   * KaTeX's array takes only l, c, r and | columns: drop @{…}, !{…}, >{…}, <{…}
   * from the column spec (\begin{array}{l@{}l} becomes {ll}) and read p{…} as l.
   */
  function arraySpecs(tex) {
    const re = /\\begin\s*\{d?array\}\s*(?:\[[^\]]*\]\s*)?\{/g;
    let out = '';
    let last = 0;
    let m;
    while ((m = re.exec(tex))) {
      const open = m.index + m[0].length - 1;
      let depth = 0;
      let k = open;
      for (; k < tex.length; k++) {
        if (tex[k] === '{') depth++;
        else if (tex[k] === '}' && --depth === 0) break;
      }
      if (k >= tex.length) break;
      let spec = tex.slice(open + 1, k);
      for (let guard = 0; guard < 10 && /[@!<>]\s*\{/.test(spec); guard++) {
        spec = spec.replace(/[@!<>]\s*\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\}/g, '');
      }
      // array's w{c}{2em} and W{l}{1ex}: a column of that alignment (its width left out)
      spec = spec.replace(/[wW]\s*\{\s*([lcr])\s*\}\s*\{[^{}]*\}/g, '$1');
      spec = spec.replace(/[pmbw]\s*\{[^{}]*\}/g, 'l');
      // *{20}{c}: twenty c columns, written out (KaTeX has no * in a column spec)
      spec = spec.replace(/\*\s*\{\s*(\d+)\s*\}\s*\{([^{}]*)\}/g, (_, n, cols) => cols.repeat(Math.min(Number(n), 64)));
      // KaTeX has no [t]/[b] placement for an array: drop it
      out += tex.slice(last, m.index) + m[0].replace(/\[[^\]]*\]\s*/, '') + spec + '}';
      last = k + 1;
      re.lastIndex = last;
    }
    return out + tex.slice(last);
  }


  /**
   * A KaTeX macro for a mathtools \DeclarePairedDelimiter: \cmd{x} puts plain
   * delimiters, \cmd*{x} \left…\right ones, \cmd[\big]{x} \bigl…\bigr ones.
   */
  function pairedMacro(p, triple) {
    triple = triple || DEFAULT_TRIPLE;
    return (ctx) => {
      ctx.consumeSpaces();
      let size = '';
      let star = false;
      const t = ctx.future();
      if (t.text === '*') {
        ctx.popToken();
        star = true;
      } else if (t.text === '[') {
        ctx.popToken();
        const toks = [];
        let depth = 0;
        for (;;) {
          const k = ctx.popToken();
          if (k.text === 'EOF') break;
          if (k.text === '{') depth++;
          else if (k.text === '}') depth--;
          else if (k.text === ']' && depth === 0) break;
          toks.push(k.text);
        }
        size = toks.join(' ').trim();
      }
      let open;
      let close;
      let mid;
      if (star) {
        open = sizedDelim((x) => `\\left${x}`, p.open, triple);
        close = sizedDelim((x) => `\\right${x}`, p.close, triple);
        mid = '\\middle';
      } else if (size) {
        const big = /^\\(big|Big|bigg|Bigg)$/.test(size);
        open = sizedDelim((x) => `${size}${big ? 'l' : ''}${x}`, p.open, triple);
        close = sizedDelim((x) => `${size}${big ? 'r' : ''}${x}`, p.close, triple);
        mid = size;
      } else {
        open = sizedDelim((x) => `\\mathopen{${x}}`, p.open, triple);
        close = sizedDelim((x) => `\\mathclose{${x}}`, p.close, triple);
        mid = '';
      }
      const body = p.body.replace(/\\delimsize\b/g, mid);
      return `${p.pre}${open} ${body} ${close}${p.post}`;
    };
  }

  const YOUNG_LENGTH = /^(\d+(?:\.\d+)?|\.\d+)\s*(pt|em|ex)(?![a-z])/i;
  const youngLength = (s) => {
    const m = YOUNG_LENGTH.exec(s.trim());
    if (!m) return null;
    const em = Number(m[1]) * {pt: 0.1, em: 1, ex: 0.431}[m[2].toLowerCase()];
    return em >= 0.15 && em <= 5 ? { em, chars: m[0].length } : null;
  };

  /** Recognize the AMS-style two-row operator over an arrow, not arbitrary TeX boxes. */
  function arrowOperator(mac, definitions) {
    if (mac.nargs || mac.delims) return null;
    const outer = /^\\mathop\s*\{\s*\\mathpalette\s*\\([A-Za-z@]+)\s*\{\s*\\(left|right)arrowfill@\s*\\scriptscriptstyle\s*\}\s*\}\s*\\nmlimits@\s*$/.exec(mac.body.trim());
    if (!outer) return null;
    const helper = definitions[outer[1]];
    // The AMS helper is supplied by the package even if absent from the source.
    const pattern = /^\\vtop\s*\{\s*\\m@th\s*\\ialign\s*\{\s*##\s*\\cr\s*\\hfil\s*\$#1\s*\\operator@font\s+([A-Za-z]+)\s*\$\s*\\hfil\s*\\cr\s*\\noalign\s*\{\s*\\nointerlineskip\s*\\kern\s*[\d.]+\s*\\ex@\s*\}\s*#2\s*\\cr(?:\s*\\noalign\s*\{\s*\\nointerlineskip\s*\\kern\s*-\\ex@\s*\}\s*\\cr)?\s*\}\s*\}\s*$/;
    const label = helper ? helper.nargs === 2 && pattern.exec(helper.body.trim())?.[1] : outer[1] === 'varlim@' && 'lim';
    if (!label) return null;
    return `\\mathop{\\under${outer[2]}arrow{\\mathrm{${label}}}}\\displaylimits`;
  }

  /** Recognize the delimited matrix helper that splits literal commas and semicolons. */
  function delimitedMatrix(mac, definitions) {
    if (mac.nargs !== 1 || mac.def !== null || mac.delims) return null;
    const compact = (s) => s.replace(/\s+/g, '');
    const match = /^\\begin\{(pmatrix|bmatrix|matrix|vmatrix|Bmatrix|Vmatrix)\}\\([A-Za-z@]+)@r#1;\\@bye;\\\2@r\\end\{\1\}$/.exec(compact(mac.body));
    if (!match) return null;
    const [, env, prefix] = match;
    const cmd = '\\' + prefix + '@';
    const expected = {
      r: [';', `\\@bye#1${cmd}z\\@bye${cmd}s#1,\\@bye,`],
      s: [',', `#1${cmd}t`],
      t: [',', `\\@bye#1${cmd}y\\@bye\\@firstofone{&#1}${cmd}t`],
      y: [cmd + 't', `\\\\${cmd}r`],
      z: [cmd + 'r', ''],
    };
    for (const [suffix, [delimiter, body]] of Object.entries(expected)) {
      const def = definitions[prefix + '@' + suffix];
      if (def?.nargs !== 1 || def.delims?.join('') !== delimiter || compact(def.body) !== body) return null;
    }
    const bye = definitions['@bye'];
    if (bye?.nargs !== 1 || bye.delims?.join('') !== '\\@bye' || bye.body.trim()) return null;
    return (ctx) => {
      const split = (s, sep) => splitTop(s, (t, k) => t[k] === sep ? 1 : 0);
      const rows = split(group(ctx), ';').map((row) => split(row, ',').join('&')).join('\\\\');
      return `\\begin{${env}}${rows}\\end{${env}}`;
    };
  }

  /**
   * A KaTeX macro for a user command that takes arguments. A plain string
   * body would not do: KaTeX counts the arguments from the #n it finds, so
   * an argument the body never uses is left behind in the formula, and it
   * has no notion of a default for the first one (\newcommand{\c}[2][x]{…}).
   * The default is handled by pushing `{default}` (or `{what was in […]}`)
   * back onto the input, where KaTeX then reads it as argument #1.
   */
  /**
   * xparse argument specs (\NewDocumentCommand{\x}{s m O{1} o}{…}) as a list:
   * s (a star), t<char> (that token), m (a group), g (an optional group),
   * o / O{default} (an optional [argument]), r<open><close> / R…{default}
   * (required delimited) and d<open><close> / D…{default} (optional delimited).
   * Other types (v, b, e…) are read as m. The + and ! prefixes are dropped.
   */
  /** The cells of one \ytableaushort row: single characters, {groups} or \none (no box). */
  function ytableauCells(row, prefix) {
    const out = [];
    const src = row.trim();
    for (let i = 0; i < src.length;) {
      if (/\s/.test(src[i])) { i++; continue; }
      if (src[i] === '{') { const g = readGroup(src, i); out.push(prefix + g.content); i = g.end; continue; }
      if (src[i] === '\\') {
        const m = /^\\([A-Za-z@]+|.)/.exec(src.slice(i));
        out.push(m[1] === 'none' ? null : prefix + m[0]);
        i += m[0].length;
        continue;
      }
      out.push(prefix + src[i]);
      i++;
    }
    return out;
  }

  function parseXparseSpec(spec) {
    const out = [];
    let i = 0;
    const str = spec;
    // a token after t, r, d, R or D: one character or a control sequence (t\foo)
    const token = () => {
      const cs = /^\\(?:[A-Za-z@]+|.)/.exec(str.slice(i));
      const t = cs ? cs[0] : str[i];
      i += t ? t.length : 1;
      return t;
    };
    while (i < str.length) {
      const c = str[i++];
      if (/\s/.test(c)) continue;
      // modifiers before an argument type: long (+), no space before it (!),
      // processors (>{…}, ={…}); a test or delimiter token is never one
      if (c === '+' || c === '!') continue;
      if (c === '>' || c === '=') { i = readArg(str, i).end; continue; }
      if (c === 's' || c === 'm' || c === 'o' || c === 'g') out.push({ type: c });
      else if (c === 't') out.push({ type: 't', char: token() });
      else if (c === 'O' || c === 'G') {
        const g = readArg(str, i);
        out.push({ type: c.toLowerCase(), def: g.content });
        i = g.end;
      } else if (c === 'r' || c === 'd') {
        const open = token();
        out.push({ type: c, open, close: token() });
      } else if (c === 'R' || c === 'D') {
        const open = token();
        const close = token();
        const g = readArg(str, i);
        out.push({ type: c.toLowerCase(), open, close, def: g.content });
        i = g.end;
      } else if (c === 'e' || c === 'E') {
        i = readArg(str, i).end; // embellishments: not read
        if (c === 'E') i = readArg(str, i).end;
      } else out.push({ type: 'm' });
    }
    return out;
  }

  /**
   * A macro body with its arguments put in. An argument that ends in a control
   * word stays one token before letters that follow it in the body (#1suffix with
   * #1 = \\short is \\short{}suffix, not \\shortsuffix).
   */
  function putArgs(body, args) {
    // ## is a # of a definition made inside the body (\renewcommand{\x}[1]{…##1…})
    // (\\ and \# are kept as they are: \##1 is a hash sign before the argument)
    return body.replace(/\\[\\#]|##|#(\d)/g, (all, d, at) => {
      if (all[0] === '\\') return all;
      if (all === '##') return '#';
      let a = args[d - 1] !== undefined ? args[d - 1] : '';
      // \csname#1 with #1 = texttt stays \csname texttt, not \csnametexttt, and so does
      // \endcsname#1 (only there:
      // \ifx#1i with letters is a token test the converter can't run, better left unknown)
      if (/^[A-Za-z@]/.test(a) && /(^|[^\\])(\\\\)*\\(end)?csname$/.test(body.slice(Math.max(0, at - 40), at))) a = ' ' + a;
      return /\\[A-Za-z@]+$/.test(a) && /^[A-Za-z@]/.test(body.slice(at + 2)) ? a + '{}' : a;
    });
  }

  /**
   * expl3's look-ahead test at the end of a macro body (\newcommand\eg{e.g\peek_meaning:NTF .{}{.}}),
   * like \@ifnextchar: { at, kind, remove, spaces, test, branches }, or null
   * when more of the body follows. A control sequence as the test is kept and
   * never matched.
   */
  function peekTail(body) {
    const m = /\\peek_(meaning|charcode|catcode)(_remove)?(_ignore_spaces)?:N(TF|T|F)(?![A-Za-z@_:])/.exec(body);
    if (!m) return null;
    let j = skipWhite(body, m.index + m[0].length);
    // a control sequence as the test (\peek_meaning:NTF \relax) is kept, never matched
    const cs = /^\\(?:[A-Za-z@_:]+|.)/.exec(body.slice(j));
    const test = cs ? cs[0] : body[j];
    if (!test || /^[{}%#]/.test(test)) return null;
    j += test.length;
    const branches = { T: '', F: '' };
    for (const k of m[4]) {
      const g = readArg(body, j);
      if (g.end === j) return null;
      branches[k] = g.content;
      j = g.end;
    }
    if (body.slice(j).trim()) return null;
    return { at: m.index, kind: m[1], remove: !!m[2], spaces: !!m[3], test, branches };
  }

  /**
   * Whether the character next meets a peek test: the same character for
   * meaning/charcode, a letter for a letter's catcode and an other character
   * for an other character's; null when it can't be told here.
   */
  function peekMatch(p, next) {
    if (p.test.length > 1) return null;
    if (next === undefined) return false; // end of the text: no character follows
    if (next === '\\' || next === '{' || next === '}') return false; // a control sequence or a brace
    if (p.kind !== 'catcode') return next === p.test;
    const cat = (c) => (/[A-Za-z]/.test(c) ? 'letter' : /[\s$&#^_%~]/.test(c) ? 'special' : 'other');
    const want = cat(p.test);
    if (want === 'special') return null;
    return cat(next) === want;
  }

  const NO_VALUE = '-NoValue-';
  /**
   * An xparse command's body with its arguments put in and its \IfBooleanTF,
   * \IfNoValueTF and \IfValueTF tests decided (stars are \BooleanTrue or
   * \BooleanFalse, missing optional arguments -NoValue-).
   */
  function xparseBody(body, args) {
    let out = putArgs(body, args);
    const re = /\\(IfBoolean|IfNoValue|IfValue)(TF|T|F)(?![A-Za-z@])/;
    for (let guard = 0; guard < 200; guard++) {
      const m = re.exec(out);
      if (!m) break;
      const test = readArg(out, m.index + m[0].length);
      let j = test.end;
      const branches = [];
      for (const k of m[2]) {
        const b = readArg(out, j);
        branches.push([k, b.content]);
        j = b.end;
      }
      const value = test.content.trim();
      let yes;
      if (m[1] === 'IfBoolean') yes = value === '\\BooleanTrue';
      else if (m[1] === 'IfNoValue') yes = value === NO_VALUE;
      else yes = value !== NO_VALUE;
      const pick = branches.find(([k]) => k === (yes ? 'T' : 'F'));
      out = out.slice(0, m.index) + (pick ? pick[1] : '') + out.slice(j);
    }
    return out;
  }

  /** Reads an xparse command's arguments from source text at i: { args, end }. */
  function readXparseArgs(spec, src, i) {
    const args = [];
    let j = i;
    for (const a of spec) {
      const at = skipWhite(src, j);
      if (a.type === 's' || a.type === 't') {
        const ch = a.type === 's' ? '*' : a.char;
        const hit = !!ch && src.startsWith(ch, at) && !(/^\\[A-Za-z@]/.test(ch) && /[A-Za-z@]/.test(src[at + ch.length] || ''));
        args.push(hit ? '\\BooleanTrue' : '\\BooleanFalse');
        if (hit) j = at + ch.length;
      } else if (a.type === 'o') {
        const o = readOpt(src, j);
        args.push(o ? o.content : a.def !== undefined ? a.def : NO_VALUE);
        if (o) j = o.end;
      } else if (a.type === 'g') {
        if (src[at] === '{') { const g = readArg(src, j); args.push(g.content); j = g.end; } else args.push(a.def !== undefined ? a.def : NO_VALUE);
      } else if (a.type === 'r' || a.type === 'd') {
        // the delimiters may be control sequences (r\langle\rangle): whole tokens
        const isTok = (k, tok) => !!tok && src.startsWith(tok, k) && !(/^\\[A-Za-z@]/.test(tok) && /[A-Za-z@]/.test(src[k + tok.length] || ''));
        if (isTok(at, a.open)) {
          let e = at + a.open.length;
          for (;;) {
            e = findDelim(src, e, a.close);
            if (e >= src.length || isTok(e, a.close)) break;
            e += a.close.length;
          }
          args.push(src.slice(at + a.open.length, e).trim());
          j = Math.min(src.length, e + a.close.length);
        } else args.push(a.def !== undefined ? a.def : NO_VALUE);
      } else {
        const g = readArg(src, j);
        args.push(g.content);
        j = g.end;
      }
    }
    return { args, end: j };
  }

  /** The same, read by KaTeX from a formula. */
  function xparseMathMacro(m) {
    return (ctx) => {
      const args = [];
      for (const a of m.xparse) {
        const next = peekText(ctx);
        if (a.type === 's' || a.type === 't') {
          const hit = next === (a.type === 's' ? '*' : a.char);
          if (hit) ctx.popToken();
          args.push(hit ? '\\BooleanTrue' : '\\BooleanFalse');
        } else if (a.type === 'o') {
          const o = optBracket(ctx);
          args.push(o !== null ? o : a.def !== undefined ? a.def : NO_VALUE);
        } else if (a.type === 'g') {
          args.push(next === '{' ? group(ctx) : a.def !== undefined ? a.def : NO_VALUE);
        } else if (a.type === 'r' || a.type === 'd') {
          if (next === a.open) {
            ctx.popToken();
            args.push(tokText(ctx.consumeArg([a.close]).tokens));
          } else args.push(a.def !== undefined ? a.def : NO_VALUE);
        } else if (next === 'EOF') args.push('');
        else args.push(group(ctx));
      }
      return xparseBody(m.body, args);
    };
  }

  function userMathMacro(m) {
    let body = null;
    let mode = null;
    let delimiters = null;
    const lex = (ctx, s) => {
      const lexer = new ctx.lexer.constructor(s, ctx.settings);
      const out = [];
      for (let t = lexer.lex(); t.text !== 'EOF'; t = lexer.lex()) out.push(t);
      return out;
    };
    // (texglassBody, for one with arguments: what it says, for \global, which looks
    // through it to an assignment, see userMacro)
    const draw = (ctx) => {
      if (!body || mode !== ctx.mode) {
        // A macro such as AV${}_\infty$ or $x$ leaves and re-enters math in
        // text, but the shifts are redundant already in math. Do not apply
        // this inside a text box or where the macro holds a box/environment.
        const inTextBox = /\\(?:text[a-z]*|mbox|[hv]box|vcenter|fbox|f?colorbox|raisebox|rotatebox|scalebox|resizebox|makebox|framebox|parbox|begin|mathrel|mathpalette|mathchoice|[rl]?lap)(?![A-Za-z@])/.test(m.body);
        const source = ctx.mode === 'math' && !inTextBox ? m.body.replace(/(?<!\\)\$/g, '') : m.body;
        body = lex(ctx, source).reverse();
        mode = ctx.mode;
        if (m.delims) {
          delimiters = m.delims.map((d) => lex(ctx, d).map((t) => t.text).filter((t) => t !== ' '));
          // An undelimited parameter (#1#2) has an empty list.
          if (!delimiters.some((d) => d.length)) delimiters = null;
        }
      }
      if (m.def !== null && m.def !== undefined) {
        ctx.consumeSpaces();
        const braces = lex(ctx, '{}'); // [ '{', '}' ]
        let arg;
        if (ctx.future().text === '[') {
          ctx.popToken();
          arg = ctx.consumeArg([']']).tokens; // already in stack order
        } else {
          arg = lex(ctx, m.def).reverse();
        }
        ctx.pushToken(braces[1]);
        ctx.pushTokens(arg);
        ctx.pushToken(braces[0]);
      }
      if (!delimiters && m.nargs) {
        // a command written without its arguments at the end of a formula ($\outunfold$,
        // naming the command in a sentence): TeX would read on past the formula; here they are empty
        ctx.consumeSpaces();
        if (ctx.future().text === 'EOF') {
          const braces = lex(ctx, '{}');
          for (let k = m.def !== null && m.def !== undefined ? 1 : 0; k < m.nargs; k++) { ctx.pushToken(braces[1]); ctx.pushToken(braces[0]); }
        }
      }
      return { tokens: body, numArgs: m.nargs, delimiters: delimiters || undefined };
    };
    return m.nargs || m.delims ? Object.assign(draw, { texglassBody: m.body }) : draw;
  }

  // --- maths or text: hand-drawn letters, math-only commands, separators -----

  /**
   * Old papers draw blackboard-bold letters by hand, a roman letter with a
   * rule through it: \def\C{{\mathchoice{\setbox0=\hbox{$\displaystyle\rm C$}
   * \hbox{\hbox to0pt{\kern0.4\wd0\vrule height0.9\ht0\hss}\box0}}…}}. The
   * letter they stand for (\mathbb{C}), or null for another macro.
   */
  function handDrawnLetter(body) {
    // the letter is measured, overlaid with a rule and put back with \box0
    if (!/\\setbox/.test(body) || !/\\vrule/.test(body) || !/\\box\s*0(?!\d)/.test(body)) return null;
    const letters = new Set();
    // the measured letter, the zero-width boxes with the rules, and the letter put back
    let rest = body
      .replace(/\\setbox\s*0\s*=?\s*\\hbox\s*\{([^{}]*)\}/g, (_, t) => { letters.add(t.replace(/\\[A-Za-z@]+/g, '').replace(/[\s$]/g, '')); return ''; })
      .replace(/\\hbox\s*to\s*0\s*pt\s*\{([^{}]*)\}/g, (m, t) => (/^\s*(?:\\kern\s*-?[\d.]*\s*\\wd\s*0\s*)?\\vrule(?:\s*(?:height|depth|width)\s*-?[\d.]*\s*(?:\\(?:ht|wd|dp)\s*0|pt|em|ex)\s*)*\\hss\s*$/.test(t) ? '' : m))
      .replace(/\\raise\s*-?[\d.]*\s*\\ht\s*0/g, '')
      .replace(/\\box\s*0(?!\d)|\\hbox(?![A-Za-z@])|\\mathchoice(?![A-Za-z@])/g, '');
    rest = rest.replace(/[\s{}]/g, '');
    if (rest || letters.size !== 1) return null;
    const [letter] = letters;
    if (/^[A-Z]$/.test(letter)) return `\\mathbb{${letter}}`;
    if (/^[a-z0-9]$/.test(letter)) return `\\mathbbm{${letter}}`;
    return null;
  }


  /**
   * Commands that only make sense in math. A user macro whose body uses one
   * of these is set as math when it appears in running text (\R, \eps,
   * \abs{x}), as it would have to be wrapped in \ensuremath to work in TeX.
   */
  const MATH_ONLY = new RegExp(
    '(?<!\\\\)[\\^_]|\\\\(?:' +
      [
        'math[a-z]*', 'operatorname\\*?', 'bm', 'boldsymbol', 'pmb',
        'v?[aA]lpha', 'beta', '[gG]amma', '[dD]elta', 'v?epsilon', 'varepsilon', 'zeta', 'eta', 'v?[tT]heta',
        'iota', 'kappa', 'varkappa', '[lL]ambda', 'mu', 'nu', '[xX]i', 'v?pi', '[pP]i', 'v?rho', 'v?[sS]igma',
        'tau', '[uU]psilon', 'v?[pP]hi', 'varphi', 'chi', '[pP]si', '[oO]mega', 'digamma',
        'frac', 'dfrac', 'tfrac', 'binom', 'sqrt', 'left', 'right', 'big[lr]?', 'Big[lr]?', 'bigg[lr]?', 'Bigg[lr]?',
        '[lr]vert', '[lr]Vert', '[lr]angle', 'langle', 'rangle', '[lr]floor', '[lr]ceil', 'mid', 'vert', 'Vert',
        'infty', 'partial', 'nabla', 'sum', 'prod', 'coprod', 'int', 'intop', 'ointop', 'limits', 'nolimits', 'displaylimits', 'iint', 'oint', 'bigcup', 'bigcap',
        'bigoplus', 'bigotimes', 'cup', 'cap', 'oplus', 'otimes', 'circ', 'cdot', 'cdots', 'times', 'setminus',
        'le', 'leq', 'ge', 'geq', 'neq', 'ne', 'approx', 'sim', 'simeq', 'cong', 'equiv', 'subset', 'subseteq',
        'supset', 'supseteq', 'in', 'notin', 'ni', 'to', 'mapsto', 'rightarrow', 'leftarrow', 'Rightarrow',
        'hookrightarrow', 'twoheadrightarrow', 'longrightarrow', 'emptyset', 'varnothing', 'forall', 'exists',
        'hat', 'widehat', 'tilde', 'widetilde', 'bar', 'overline', 'vec', 'dot', 'ddot', 'check',
        'overrightarrow', 'underbrace', 'overbrace', 'ell', 'wp', 'Re', 'Im', 'aleph', 'hbar',
        'lim', 'sup', 'inf', 'max', 'min', 'log', 'ln', 'exp', 'sin', 'cos', 'tan', 'det', 'dim', 'ker', 'deg',
      ].join('|') +
      ')(?![A-Za-z])'
  );

  const rowSep = (s, i) => {
    if (!s.startsWith('\\\\', i)) return 0;
    let j = i + 2;
    if (s[j] === '*') j++;
    const opt = readOpt(s, j);
    return (opt ? opt.end : j) - i;
  };
  const cellSep = (s, i) => (s[i] === '&' ? 1 : 0);
  const commandSep = (name) => (s, i) =>
    s.startsWith('\\' + name, i) && !isLetter(s[i + name.length + 1]) ? name.length + 1 : 0;

  // ---------------------------------------------------------------------------
  // Tables of known commands
  // ---------------------------------------------------------------------------

  const SYMBOLS = {
    ldots: '…', dots: '…', textellipsis: '…', LaTeX: '<span class="latex-logo">L<sup>a</sup>T<sub>e</sub>X</span>',
    TeX: '<span class="latex-logo">T<sub>e</sub>X</span>', LaTeXe: '<span class="latex-logo">L<sup>a</sup>T<sub>e</sub>X 2<sub>ε</sub></span>',
    textbackslash: '\\', S: '§', P: '¶', copyright: '©', textcopyright: '©', dag: '†', ddag: '‡',
    textendash: '–', textemdash: '—', textasciitilde: '~', textasciicircum: '^', textbar: '|',
    textless: '&lt;', textgreater: '&gt;', textbullet: '•', textdegree: '°', textperthousand: '‰', pounds: '£', euro: '€',
    quad: ' ', qquad: '  ', enspace: ' ', thinspace: ' ', enskip: ' ',
    ss: 'ß', ae: 'æ', AE: 'Æ', oe: 'œ', OE: 'Œ', o: 'ø', O: 'Ø', l: 'ł', L: 'Ł', aa: 'å', AA: 'Å',
    i: 'ı', j: 'ȷ', textquoteleft: '‘', textquoteright: '’', textquotedblleft: '“', textquotedblright: '”',
    qed: '<span class="qed">∎</span>', checkmark: '✓', hfill: ' ', hfil: ' ', dotfill: ' ',
  };

  /** xcolor names a \todo colour may use that CSS knows by the same name. */
  const NOTE_COLORS = new Set(['red', 'green', 'blue', 'cyan', 'magenta', 'yellow', 'orange', 'purple', 'violet',
    'pink', 'brown', 'gray', 'olive', 'teal', 'lime']);

  /**
   * A note for the margin (\marginpar, \todo). It sits in the text where it was
   * written; the viewers lift it into the margin column (src/margin.js), and
   * without them (export, print) it floats to the right of the text.
   */
  function marginNote(body, kind, style) {
    return `<span class="mnote mnote-${kind}"${style}><span class="mnote-body">${body}</span></span>`;
  }

  const NOOPS = new Set([
    'noindent', 'indent', 'centering', 'raggedright', 'raggedleft', 'vfill', 'null', 'relax', 'protect',
    'clearpage', 'cleardoublepage', 'newpage', 'pagebreak', 'nopagebreak', 'smallskip', 'medskip', 'bigskip',
    'frenchspacing', 'nonfrenchspacing', 'sloppy', 'fussy', 'flushbottom', 'raggedbottom', 'maketitle_',
    'makeatletter', 'makeatother', 'normalsize', 'selectfont', 'onecolumn', 'twocolumn', 'mainmatter',
    'frontmatter', 'backmatter', 'printbibliography', 'listoffigures', 'listoftables', 'qedhere', 'xspace',
    'ignorespaces', 'unskip', 'allowbreak', 'break', 'nolinebreak', 'leavevmode', 'displaybreak',
    'long', 'outer', 'listoftodos', 'reversemarginpar', 'normalmarginpar', 'expandafter',
    // imsart (IMS journals) wraps the preamble's definitions in these
    'startlocaldefs', 'endlocaldefs',
  ]);

  /** Commands texglass.sty defines: TeXglass reads them itself, so a copy of the package never redefines them. */
  // Plain TeX \font\cs=wncyr10: the Washington Cyrillic fonts, typed in
  // Latin letters (OT2 transliteration), as in \text{\Shafont SH} for Ш.
  const CYRILLIC = [
    ['shch', 'щ'], ['sh', 'ш'], ['ch', 'ч'], ['zh', 'ж'], ['kh', 'х'], ['yu', 'ю'], ['ya', 'я'], ['yo', 'ё'],
    ['a', 'а'], ['b', 'б'], ['v', 'в'], ['g', 'г'], ['d', 'д'], ['e', 'е'], ['z', 'з'], ['i', 'и'], ['j', 'й'], ['k', 'к'],
    ['l', 'л'], ['m', 'м'], ['n', 'н'], ['o', 'о'], ['p', 'п'], ['r', 'р'], ['s', 'с'], ['t', 'т'], ['u', 'у'], ['f', 'ф'],
    ['x', 'х'], ['c', 'ц'], ['y', 'ы'], ['h', 'х'],
  ];
  /** Latin letters as the wncyr fonts draw them: "SH" -> "Ш", "Shch" -> "Щ". */
  function cyrillic(text) {
    let out = '';
    for (let i = 0; i < text.length;) {
      const rest = text.slice(i).toLowerCase();
      const hit = CYRILLIC.find(([l]) => rest.startsWith(l));
      if (!hit) { out += text[i++]; continue; }
      out += text[i] === text[i].toUpperCase() && /[A-Za-z]/.test(text[i]) ? hit[1].toUpperCase() : hit[1];
      i += hit[0].length;
    }
    return out;
  }
  // \texglassCyr: the letters after it, up to the end of the group, in Cyrillic
  // The AMS symbol font msam by position (\font\sym=msam10 … {\sym\char46} is \lesssim)
  const MSAM = ('boxdot boxplus boxtimes square blacksquare centerdot lozenge blacklozenge circlearrowright circlearrowleft ' +
    'rightleftharpoons leftrightharpoons boxminus Vdash Vvdash vDash twoheadrightarrow twoheadleftarrow leftleftarrows ' +
    'rightrightarrows upuparrows downdownarrows upharpoonright downharpoonright upharpoonleft downharpoonleft rightarrowtail ' +
    'leftarrowtail leftrightarrows rightleftarrows Lsh Rsh rightsquigarrow leftrightsquigarrow looparrowleft looparrowright ' +
    'circeq succsim gtrsim gtrapprox multimap therefore because doteqdot triangleq precsim lesssim lessapprox eqslantless ' +
    'eqslantgtr curlyeqprec curlyeqsucc preccurlyeq leqq leqslant lessgtr backprime - risingdotseq fallingdotseq succcurlyeq ' +
    'geqq geqslant gtrless sqsubset sqsupset vartriangleright vartriangleleft trianglerighteq trianglelefteq bigstar between ' +
    'blacktriangledown blacktriangleright blacktriangleleft dashrightarrow dashleftarrow vartriangle blacktriangle triangledown ' +
    'eqcirc lesseqgtr gtreqless lesseqqgtr gtreqqless yen Rrightarrow Lleftarrow checkmark veebar barwedge doublebarwedge angle ' +
    'measuredangle sphericalangle varpropto smallsmile smallfrown Subset Supset Cup Cap curlywedge curlyvee leftthreetimes ' +
    'rightthreetimes subseteqq supseteqq bumpeq Bumpeq lll ggg ulcorner urcorner circledR circledS pitchfork dotplus backsim ' +
    'backsimeq llcorner lrcorner maltese complement intercal circledcirc circledast circleddash').split(' ');
  /** \char's number after it: 46, '56 (octal) or "2E (hex); null without one. */
  const charCode = (ctx) => {
    if (peekText(ctx) !== '\\char') return null;
    ctx.popToken();
    let base = 10;
    let t = peekText(ctx);
    if (t === "'" || t === '"') { base = t === "'" ? 8 : 16; ctx.popToken(); }
    let digits = '';
    const ok = base === 16 ? /^[0-9A-F]$/ : base === 8 ? /^[0-7]$/ : /^[0-9]$/;
    while (ok.test((t = ctx.future().text))) { digits += t; ctx.popToken(); }
    return digits ? parseInt(digits, base) : null;
  };
  MATH_MACROS['\\texglassMsam'] = (ctx) => {
    const n = charCode(ctx);
    if (n == null) return '';
    const name = MSAM[n];
    if (!name || name === '-') return `\\textcolor{#cc0000}{\\text{\\textbackslash char${n}}}`;
    return ctx.mode === 'text' ? `$\\${name}$` : `\\${name}`;
  };
  MATH_MACROS['\\texglassCyr'] = (ctx) => {
    let letters = '';
    while (/^[ A-Za-z]$/.test(ctx.future().text)) {
      const t = ctx.popToken().text;
      if (t !== ' ' || letters) letters += t;
    }
    return letters.trim() ? `\\text{${cyrillic(letters.trim())}}` : '';
  };

  // the marks of \thanks notes, as LaTeX's \fnsymbol
  const FN_SYMBOLS = ['∗', '†', '‡', '§', '¶', '‖', '∗∗', '††', '‡‡'];

  const TG_COMMANDS = new Set(['tgdefine', 'tguses', 'tgparam', 'tgvalue', 'tgstep', 'tghide', 'tgonly']);
  // LaTeX's own \begin and \end (and \csname) as packages shipped with a paper redefine them
  // (breqn: \def\end#1{\csname end#1\endcsname…}): the converter reads environments itself
  const KERNEL_COMMANDS = new Set(['begin', 'end', 'csname', 'endcsname']);
  const TG_ENVS = new Set(['tghide', 'tgonly']);
  /** HTML of only the empty markers they leave. */
  const TG_MARKERS = /^(?:<span class="tg-(?:define|param|stepmark)"[^>]*><\/span>\s*)+$/;

  /** The symbol of \tgdefine{…}: TeX for a formula, with any $…$ or \(…\) around it taken off. */
  function tgSymbol(s) {
    s = String(s).trim();
    const m = /^\$([^$]*)\$$/.exec(s) || /^\\\(([\s\S]*)\\\)$/.exec(s);
    return (m ? m[1] : s).trim();
  }

  /**
   * Plain TeX in formulas that KaTeX does not read: \eqno and \leqno (an
   * equation number, as \tag), \buildrel A \over B (as \stackrel), and the
   * corners \ulcorner … \urcorner after \left and \right (KaTeX does not
   * stretch them, so they are drawn at their own size).
   */
  /** Six-digit hex colours written in text, with or without # (KaTeX takes both), as #rrggbb. */
  function hexColors(text) {
    return new Set(Array.from(String(text).matchAll(/(?<![0-9A-Za-z])#?([0-9A-Fa-f]{6})(?![0-9A-Za-z])/g), (m) => '#' + m[1].toLowerCase()));
  }

  // --- rewriting maths for KaTeX: environments, arrays, plain TeX maths ------

  /**
   * An array or matrix written straight in a text box of a formula
   * (\text{\begin{array}{c}…\end{array}}, \mbox{\begin{array}…}): TeX lets an
   * array start there in text, KaTeX wants it in maths, so it goes in $…$.
   */
  function mathEnvsInText(tex) {
    const box = /(?<!\\)\\(?:text[a-z]*|mbox|hbox|raisebox\s*\{[^{}]*\}\s*(?:\[[^\]]*\]\s*){0,2})\s*(?=\{)/g;
    const env = /\\begin\s*\{(array|[pbvBV]?matrix|smallmatrix|aligned|gathered|cases)\}/g;
    let out = '';
    let last = 0;
    for (let m, guard = 0; guard < 200 && (m = box.exec(tex)); guard++) {
      const at = m.index + m[0].length;
      const g = readGroup(tex, at);
      let content = '';
      let k = 0;
      let math = false;
      for (let e; (env.lastIndex = k, e = env.exec(g.content)); ) {
        // only where the box is text: not inside its own $…$
        const before = g.content.slice(k, e.index);
        math = (before.replace(/\\\$/g, '').match(/\$/g) || []).length % 2 ? !math : math;
        const end = findEnvEnd(g.content, e.index + e[0].length, e[1]);
        if (!end) break;
        content += before + (math || inMathGroup(g.content, e.index) ? g.content.slice(e.index, end.end) : `$${g.content.slice(e.index, end.end)}$`);
        k = end.end;
      }
      if (!k) continue;
      out += tex.slice(last, at) + '{' + content + g.content.slice(k) + '}';
      last = g.end;
      box.lastIndex = g.end;
    }
    return out + tex.slice(last);
  }

  /** Is position i of s inside \ensuremath{…} or \(…\)? */
  function inMathGroup(s, i) {
    for (const m of s.slice(0, i).matchAll(/\\ensuremath\s*(?=\{)/g)) {
      const g = readGroup(s, m.index + m[0].length);
      if (g.end > i) return true;
    }
    const head = s.slice(0, i);
    return head.lastIndexOf('\\(') > head.lastIndexOf('\\)');
  }

  /**
   * \raisebox{-0.5\height}{…} centres a box (a picture, a figure) on the line:
   * KaTeX knows no \height, so a box lowered by about half its height is
   * centred with \vcenter, and other moves by its own size are dropped.
   */
  function raiseBySize(tex) {
    const re = /(?<!\\)\\raisebox\s*\{\s*([+-]?\s*(?:\d+(?:\.\d*)?|\.\d+)?)\s*\\(height|depth|totalheight|width)(?![A-Za-z@])\s*\}\s*(?:\[[^\]]*\]\s*){0,2}/g;
    let out = '';
    let last = 0;
    for (const m of tex.matchAll(re)) {
      if (m.index < last) continue;
      const at = m.index + m[0].length;
      if (tex[at] !== '{') continue;
      const box = readGroup(tex, at);
      const f = parseFloat((m[1] || '1').replace(/\s/g, '').replace(/^([+-])$/, '$11'));
      const centre = /height/.test(m[2]) && f <= -0.3 && f >= -0.7;
      out += tex.slice(last, m.index) + (centre ? `\\vcenter{\\hbox{${box.content}}}` : `\\hbox{${box.content}}`);
      last = box.end;
    }
    return out + tex.slice(last);
  }

  /**
   * Text environments written inside a formula. A tabular becomes an array
   * whose cells are text with maths in them; \begin{small} … \end{small} a
   * size switch in a group.
   */
  function textEnvsInMath(tex) {
    tex = tex.replace(/\\begin\s*\{(tiny|scriptsize|footnotesize|small|normalsize|large|Large|LARGE|huge|Huge)\}/g, '{\\$1 ')
      .replace(/\\end\s*\{(?:tiny|scriptsize|footnotesize|small|normalsize|large|Large|LARGE|huge|Huge)\}/g, '}');
    // a minipage of text in a formula (often an align row that is a sentence): its
    // lines as text, stacked; the width and position are KaTeX's
    const mini = /\\begin\s*\{minipage\}\s*(?:\[[^\]]*\]\s*){0,3}/g;
    let p;
    for (let guard = 0; guard < 20 && (p = mini.exec(tex)); guard++) {
      const at = p.index + p[0].length;
      if (tex[at] !== '{') continue;
      const width = readGroup(tex, at);
      const e = findVerbatimAwareEnd(tex, width.end, 'minipage') || { contentEnd: tex.length, end: tex.length };
      const lines = splitTop(tex.slice(width.end, e.contentEnd).replace(/\n\s*\n/g, '\\\\'), rowSep)
        .map((l) => l.replace(/\\(?:noindent|par|centering|raggedright)(?![A-Za-z@])/g, '').trim()).filter(Boolean);
      const box = `\\begin{array}{@{}l@{}}${lines.map((l) => `\\text{${l}}`).join('\\\\')}\\end{array}`;
      tex = tex.slice(0, p.index) + box + tex.slice(e.end);
      mini.lastIndex = p.index + 1;
    }
    const re = /\\begin\s*\{tabular\}\s*(?:\[[^\]]*\]\s*)?/g;
    let m;
    for (let guard = 0; guard < 50 && (m = re.exec(tex)); guard++) {
      const at = m.index + m[0].length;
      if (tex[at] !== '{') continue;
      const spec = readGroup(tex, at);
      const e = findVerbatimAwareEnd(tex, spec.end, 'tabular') || { contentEnd: tex.length, end: tex.length };
      const cell = (c) => {
        // rules before the row stay outside the text
        const lead = /^(\s*(?:\\hline|\\cline\s*\{[^{}]*\}|\\toprule|\\midrule|\\bottomrule)\s*)*/.exec(c)[0];
        // (also \multicolumn2c* with single-token arguments)
        let body = c.slice(lead.length).replace(/\\multicolumn\s*(?:\{[^{}]*\}|[^\s{}\\])\s*(?:\{[^{}]*\}|[^\s{}\\])\s*(?:\{((?:[^{}]|\{[^{}]*\})*)\}|([^\s{}\\]))/g, (_, g, t) => (g !== undefined ? g : t));
        // text, with its $…$ maths and groups as they are
        return lead + (body.trim() ? `\\text{${body}}` : body);
      };
      // \verb|…| in a cell is literal: kept out of the way while the table is split
      const verbs = [];
      let body = '';
      const raw = tex.slice(spec.end, e.contentEnd);
      for (let k = 0; k < raw.length; k++) {
        if (raw[k] !== '\\') { body += raw[k]; continue; }
        const v = verbEnd(raw, k);
        if (v > 0) { body += `\u0000${verbs.length}\u0000`; verbs.push(raw.slice(k, v)); k = v - 1; continue; }
        // a control symbol (\\, \&) is one unit, so \\verb is a row break and the text verb
        body += raw.slice(k, k + 2);
        k++;
      }
      const restore = (t) => t.replace(/\u0000(\d+)\u0000/g, (_, n) => verbs[n]);
      const rows = splitTop(body, rowSep).map((row) => splitTop(row, cellSep).map((c) => restore(cell(c))).join('&'));
      const array = `\\begin{array}{${spec.content}}${rows.join('\\\\')}\\end{array}`;
      tex = tex.slice(0, m.index) + array + tex.slice(e.end);
      re.lastIndex = m.index + 1;
    }
    return tex;
  }

  /**
   * The blkarray package's labelled matrices: \begin{blockarray}{cccc} with
   * header rows and \begin{block}{(cccc)} … \end{block} parts in brackets.
   * KaTeX has no such table, so it becomes one array with a narrow column at
   * each place a block puts a bracket: the bracket, as tall as the block's
   * rows, sits in the block's middle row and takes no room of its own.
   */
  function blockArrays(tex) {
    const re = /\\begin\s*\{blockarray\}\s*(?:\[[^\]]*\]\s*)?/g;
    // the columns of a spec, and the bracket opening before / closing after column k
    const columns = (spec) => {
      const cols = [];
      const open = {};
      const close = {};
      const s = spec.replace(/[@!<>]\s*\{[^{}]*\}|\\BA[A-Za-z]+\s*(?:\{[^{}]*\}\s*)*/g, '');
      for (let i = 0; i < s.length; i++) {
        if (/[lcr]/.test(s[i])) { cols.push(s[i]); continue; }
        if (/[pmb]/.test(s[i]) && s[i + 1] === '{') { cols.push('c'); i = readGroup(s, i + 1).end - 1; continue; }
        let d = null;
        if (s.startsWith('\\{', i) || s.startsWith('\\}', i)) { d = s.slice(i, i + 2); i++; } else if ('()[]|'.includes(s[i])) d = s[i];
        if (!d) continue;
        // ( [ \{ open the columns after them, ) ] \} close those before;
        // a bar opens before the first column and closes after a later one
        const closing = d === ')' || d === ']' || d === '\\}' || (d === '|' && cols.length > 0);
        if (closing) close[cols.length] = d;
        else open[cols.length] = d;
      }
      return { cols, open, close };
    };
    let m;
    for (let guard = 0; guard < 20 && (m = re.exec(tex)); guard++) {
      const at = m.index + m[0].length;
      if (tex[at] !== '{') continue;
      const spec = readGroup(tex, at);
      const e = findEnvEnd(tex, spec.end, 'blockarray');
      const body = tex.slice(spec.end, e.contentEnd);
      // the header rows and the blocks, in order
      const parts = [];
      const block = /\\begin\s*\{(block\*?)\}\s*/g;
      let last = 0;
      let b;
      while ((b = block.exec(body))) {
        const bat = b.index + b[0].length;
        if (body[bat] !== '{') continue;
        const bspec = readGroup(body, bat);
        const be = findEnvEnd(body, bspec.end, b[1]);
        parts.push({ rows: body.slice(last, b.index) });
        parts.push({ rows: body.slice(bspec.end, be.contentEnd), spec: columns(bspec.content) });
        last = be.end;
        block.lastIndex = be.end;
      }
      parts.push({ rows: body.slice(last) });
      const outer = columns(spec.content).cols;
      const n = Math.max(outer.length, ...parts.map((p) => (p.spec ? p.spec.cols.length : 0)));
      const align = outer.concat(Array(Math.max(0, n - outer.length)).fill('c'));
      // the places where some block draws a bracket get a column of their own
      const marks = new Set();
      for (const p of parts) if (p.spec) for (const k of Object.keys(p.spec.open).concat(Object.keys(p.spec.close))) marks.add(+k);
      let colSpec = '';
      for (let k = 0; k <= n; k++) {
        if (marks.has(k)) colSpec += '@{}c@{}';
        if (k < n) colSpec += align[k];
      }
      const rows = [];
      for (const p of parts) {
        const lines = splitTop(p.rows, rowSep).filter((r) => r.trim());
        const mid = Math.floor((lines.length - 1) / 2);
        // a strut as tall as the rows, centred on the maths axis, sizes the bracket
        const height = lines.length * 1.2;
        const strut = `\\rule[${(0.25 - height / 2).toFixed(2)}em]{0pt}{${height.toFixed(2)}em}`;
        const bracket = (d, left) => {
          const del = left ? `\\left${d}${strut}\\right.` : `\\left.${strut}\\right${d}`;
          // in an even number of rows the middle falls between two of them
          return lines.length % 2 ? `\\smash{${del}}` : `\\smash{\\raisebox{-0.6em}{$${del}$}}`;
        };
        lines.forEach((line, i) => {
          const cells = splitTop(line, cellSep);
          const out = [];
          for (let k = 0; k <= n; k++) {
            if (marks.has(k)) {
              let d = '';
              if (p.spec && i === mid) {
                if (p.spec.close[k] && k > 0) d += bracket(p.spec.close[k], false);
                if (p.spec.open[k] && k < n) d += bracket(p.spec.open[k], true);
              }
              out.push(d);
            }
            if (k < n) out.push(cells[k] || '');
          }
          rows.push(out.join('&'));
        });
      }
      const array = `\\begin{array}{${colSpec}}${rows.join('\\\\')}\\end{array}`;
      tex = tex.slice(0, m.index) + array + tex.slice(e.end);
      re.lastIndex = m.index + 1;
    }
    return tex;
  }

  /** mathtools' cases*: like cases, but the second column is ordinary text. */
  function caseStarEnvs(tex) {
    const re = /\\begin\s*\{cases\*\}/g;
    for (let m, guard = 0; guard < 50 && (m = re.exec(tex)); guard++) {
      const e = findEnvEnd(tex, m.index + m[0].length, 'cases*');
      const rows = splitTop(tex.slice(m.index + m[0].length, e.contentEnd), rowSep)
        .map((row) => {
          const cells = splitTop(row, cellSep);
          return cells.length < 2 ? row : cells[0] + ' & \\text{' + cells.slice(1).join('&') + '}';
        }).join(' \\\\ ');
      tex = tex.slice(0, m.index) + '\\begin{cases}' + rows + '\\end{cases}' + tex.slice(e.end);
      re.lastIndex = m.index + 1;
    }
    return tex;
  }

  /** Simple \vcenter{\offinterlineskip\halign{…}} tables (one object per row). */
  function vcenterHalign(tex) {
    const re = /\\vcenter\s*\{\s*\\offinterlineskip\s*/g;
    for (let m, guard = 0; guard < 20 && (m = re.exec(tex)); guard++) {
      const at = m.index + m[0].length;
      if (!tex.startsWith('\\halign', at)) continue;
      const open = tex.indexOf('{', at + 7);
      if (open < 0) continue;
      const h = readGroup(tex, open);
      if (tex[h.end] !== '}') continue;
      const parts = splitTop(h.content, commandSep('cr'));
      const preamble = parts.shift() || '';
      if (!/\$\s*##\s*\$/.test(preamble) || parts.some((r) => r.includes('&'))) continue;
      const rows = parts.map((row) => {
        let out = '';
        let last = 0;
        for (const n of row.matchAll(/\\noalign\s*\{/g)) {
          const g = readGroup(row, n.index + n[0].length - 1);
          out += row.slice(last, n.index);
          last = g.end;
        }
        return out + row.slice(last);
      }).filter((row) => row.trim());
      const replacement = `\\begin{gathered}${rows.join(' \\\\ ')}\\end{gathered}`;
      tex = tex.slice(0, m.index) + replacement + tex.slice(h.end + 1);
      re.lastIndex = m.index + replacement.length;
    }
    return tex;
  }

  // KaTeX can draw the natural width of TeX math glue, but cannot stretch a
  // formula line. Convert the standard math-skip registers and omit stretch
  // and shrink amounts, retaining the actual spacing between atoms.
  function mathGlue(tex) {
    if (!/\\(?:mskip|mkern|nonscript)\b/.test(tex)) return tex;
    const widths = { thinmuskip: 3, medmuskip: 4, thickmuskip: 5 };
    return tex
      .replace(/(?<!\\)\\nonscript(?![A-Za-z@])\s*(?=\\m(?:skip|kern)(?![A-Za-z@]))/g, '')
      .replace(/(?<!\\)(\\m(?:skip|kern))(?![A-Za-z@])\s*(?:([+-]?)\s*\\(thinmuskip|medmuskip|thickmuskip)(?![A-Za-z@])|([+-]?\s*(?:\d+(?:\.\d*)?|\.\d+)\s*mu))(?:\s*(?:plus|minus)\s*[+-]?\s*(?:\d+(?:\.\d*)?|\.\d+)\s*mu){0,2}(?:\s*\\relax(?![A-Za-z@]))?/g,
        (_, cmd, sign, register, literal) => cmd + (literal ? literal.replace(/\s/g, '') : (sign || '') + widths[register] + 'mu'));
  }

  // Mathtools' centered fenced variants use the same script-size matrix
  // content and automatic fences. Leave the starred alignment variants to
  // the normal parser rather than discarding their explicit layout.
  const SMALL_MATRIX_FENCES = { p: ['(', ')'], b: ['[', ']'], B: ['\\{', '\\}'], v: ['\\lvert', '\\rvert'], V: ['\\lVert', '\\rVert'] };
  // Read command by command, so \verb|…| stays literal and a row break \\
  // is one unit (in \\\end the \end is a command, not an escaped one).
  function fencedSmallMatrices(tex) {
    if (!/smallmatrix/.test(tex)) return tex;
    let out = '';
    for (let k = 0; k < tex.length; k++) {
      if (tex[k] !== '\\') { out += tex[k]; continue; }
      const v = verbEnd(tex, k);
      if (v > 0) { out += tex.slice(k, v); k = v - 1; continue; }
      const m = /^\\(begin|end)\s*\{([pbBvV])smallmatrix\}/.exec(tex.slice(k, k + 40));
      if (m) {
        const pair = SMALL_MATRIX_FENCES[m[2]];
        out += m[1] === 'begin' ? '\\left' + pair[0] + ' \\begin{smallmatrix}' : '\\end{smallmatrix}\\right' + pair[1] + ' ';
        k += m[0].length - 1;
        continue;
      }
      const cmd = /^\\(?:[A-Za-z@]+|[^])?/.exec(tex.slice(k, k + 64));
      out += cmd[0];
      k += cmd[0].length - 1;
    }
    return out;
  }

  const NICE_FENCES = { '': ['', ''], p: ['\\left(', '\\right)'], b: ['\\left[', '\\right]'], v: ['\\left|', '\\right|'], V: ['\\left\\|', '\\right\\|'], B: ['\\left\\{', '\\right\\}'] };

  /** Plain TeX's \cases{…}: a second column with $…$ in it is text there (KaTeX reads both columns as maths). */
  function plainCasesText(tex) {
    const re = /\\cases(?![A-Za-z@])\s*(?=\{)/g;
    let out = '';
    let last = 0;
    for (let m; (m = re.exec(tex));) {
      const g = readGroup(tex, m.index + m[0].length);
      const rows = splitTop(g.content, (t, k) => commandSep('cr')(t, k) || rowSep(t, k));
      const seps = [];
      // the separators between rows, kept as written
      let at = 0;
      for (const row of rows.slice(0, -1)) {
        at += row.length;
        const len = commandSep('cr')(g.content, at) || rowSep(g.content, at);
        seps.push(g.content.slice(at, at + len));
        at += len;
      }
      const body = rows.map((row, n) => {
        const cells = splitTop(row, cellSep);
        if (cells.length === 2 && /\$/.test(cells[1])) cells[1] = `\\text{${cells[1].replace(/^\s+|\s+$/g, '')}}`;
        return cells.join('&') + (seps[n] || '');
      }).join('');
      out += tex.slice(last, m.index) + `\\cases{${body}}`;
      last = re.lastIndex = g.end;
    }
    return out + tex.slice(last);
  }

  /**
   * Whether the paper's own \big (or \Big, …) is a word of its own (\def\big{{\operatorname{big}}}),
   * not another sized delimiter, which still needs braces as a script. Conservatively a word only
   * when it takes no arguments and its body (and the paper's own macros it uses, in turn) holds
   * nothing but text and font or word commands such as \operatorname, \mathrm, \text; anything
   * else (\let\big\Big, \def\big{\protect\Big}, \csname Big\endcsname, a wrapper) keeps the braces.
   */
  // (and its body is one braced group, so it is self-contained: {\operatorname{big}})
  const WORD_COMMANDS = /^(?:operatorname|mathrm|mathit|mathbf|mathsf|mathtt|mathcal|mathfrak|mathbb|mathscr|text|textrm|textit|textbf|textsf|texttt|textup|textnormal|mbox|hbox|rm|it|bf|sf|tt|cal|mathop|mathord|mathrel|mathbin|scriptstyle|textstyle|scriptscriptstyle|displaystyle|[,;:!]|quad|qquad)$/;
  const ownWord = (own, name) => {
    const has = (n) => Object.prototype.hasOwnProperty.call(own, n) && own[n];
    if (!has(name)) return false;
    const seen = new Set();
    const todo = [name];
    while (todo.length) {
      const n = todo.pop();
      if (seen.has(n)) continue;
      seen.add(n);
      if (seen.size > 16) return false;
      const mac = own[n];
      if (mac.nargs || mac.xparse || mac.def) return false;
      const body = String(mac.body || '').trim();
      if (n === name && !(body[0] === '{' && readGroup(body, 0).end === body.length)) return false;
      for (const [, used] of body.matchAll(/\\([A-Za-z@]+|[^A-Za-z@])/g)) {
        if (has(used) && used !== n) todo.push(used);
        else if (!WORD_COMMANDS.test(used)) return false;
      }
    }
    return true;
  };
  /** own: the paper's own macros (by name), which a rewrite here must leave alone. */
  function plainTexMath(tex, display, own = {}) {
    tex = mathColors(fencedSmallMatrices(tex));
    // ytableau's environment, drawn by the \texglassYtableau macro (see katexMacros)
    tex = tex.replace(/\\begin\s*\{ytableau\}([\s\S]*?)\\end\s*\{ytableau\}/g, (_, body) => `\\texglassYtableau{${body}}`);
    // amscd arrows right after a command (E^\hbar@>>>): @ is not a letter in a paper's text, but KaTeX
    // would read \hbar@ as one name
    if (/\\begin\s*\{CD\}/.test(tex)) {
      tex = tex.replace(/\\begin\s*\{CD\}[\s\S]*?\\end\s*\{CD\}/g, (cd) => cd.replace(/(\\[A-Za-z]+)@(?=[<>=|.AV)(])/g, '$1 @'));
    }
    // \mathop\bigwedge: TeX takes the operator as the atom's content; KaTeX wants it braced
    tex = tex.replace(/(\\math(?:op|bin|rel|ord|open|close|punct|inner)(?![A-Za-z@]))\s*(\\(?:big(?:wedge|vee|cup|cap|oplus|otimes|odot|uplus|sqcup)|sum|prod|coprod|i{0,3}nt|oint|oiint|oiiint|intop|smallint)(?![A-Za-z@]))/g, '$1{$2}');
    // (^\big( : plain TeX's \big is a braced box, so a script takes it whole; KaTeX wants the braces;
    // not when the paper has its own \big, as in \def\big{{\operatorname{big}}} … R^\big_{n})
    tex = tex.replace(/(?<!\\)([_^])\s*(\\([Bb]igg?[lrm]?)(?![A-Za-z@])\s*(?:\\[A-Za-z]+(?![A-Za-z@])|\\[^A-Za-z]|[^\s{}\\]))/g,
      (m, script, big, name) => (ownWord(own, name) ? m : `${script}{${big}}`));
    // \begin{centering} … \end{centering} around a diagram in a display: the display is centred anyway
    tex = tex.replace(/\\(?:begin|end)\s*\{(?:centering|center)\}/g, '');
    // mathtools' multlined (lines one under another; its position and width are dropped)
    tex = tex.replace(/\\begin\s*\{multlined\}(?:\s*\[[^\]]*\]){0,2}/g, '\\begin{gathered}').replace(/\\end\s*\{multlined\}/g, '\\end{gathered}');
    // nicematrix: its matrices as amsmath's (\Cdots and friends are fallback macros)
    if (/NiceMatrix|NiceArray/.test(tex)) {
      tex = tex.replace(/\\begin\s*\{([pbvBV]?)NiceMatrix\}(?:\s*\[[^\]]*\])?/g, (_, f) => `\\begin{${f}matrix}`)
        .replace(/\\end\s*\{([pbvBV]?)NiceMatrix\}/g, (_, f) => `\\end{${f}matrix}`)
        .replace(/\\begin\s*\{([pbvBV]?)NiceArray\}\s*(\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\})(?:\s*\[[^\]]*\])?/g, (_, f, spec) => `${NICE_FENCES[f][0]}\\begin{array}${spec}`)
        .replace(/\\end\s*\{([pbvBV]?)NiceArray\}/g, (_, f) => `\\end{array}${NICE_FENCES[f][1]}`);
      // the arrays just made still need their column specs cleaned (*{n}{c}, @{}, p{…})
      tex = arraySpecs(tex);
    }
    // Plain TeX's \aligned … \endaligned spelling for an AMS sub-display.
    tex = tex.replace(/(?<!\\)\\aligned(?![A-Za-z@])([\s\S]*?)(?<!\\)\\endaligned(?![A-Za-z@])/g, '\\begin{aligned}$1\\end{aligned}');
    if (/\\vcenter\s*\{\s*\\offinterlineskip\s*\\halign/.test(tex)) tex = vcenterHalign(tex);
    if (/\\begin\s*\{cases\*\}/.test(tex)) tex = caseStarEnvs(tex);
    // Plain TeX's composed hooked arrows (the other joins take only spacing).
    tex = tex.replace(/\\lhook\s*\\joinrel\s*\\relbar\s*\\joinrel\s*\\rightarrow/g, '\\hookrightarrow')
      .replace(/\\lhook\s*\\joinrel\s*\\rightarrow/g, '\\hookrightarrow')
      .replace(/\\lhook\s*\\joinrel\s*\\xrightarrow(?![A-Za-z@])/g, '\\xhookrightarrow')
      .replace(/\\rhook\s*\\joinrel\s*\\relbar/g, '\\hookrightarrow');
    tex = tex.replace(/(?<!\\)\\[hm]box\s*\{\s*\\eufm(?![A-Za-z@])\s*([^{}]*)\}/g, '\\mathfrak{$1}');
    // a maths alphabet as the whole of a text box (\mbox{\Bbb R}): KaTeX has those in maths only
    tex = tex.replace(/(?<!\\)\\(?:[hm]box|text)\s*\{\s*\\(Bbb|mathbb|frak|mathfrak|Cal|mathcal|cal|mathscr|boldsymbol)(?![A-Za-z@])\s*(\{[^{}]*\}|[^{}]*)\}/g, '\\$1{$2}');
    // plain TeX's \cases{… & if $x>0$\cr …}: its second column is text, so one with $…$ in it stays text
    if (/\\cases\s*\{[^]*\$/.test(tex)) tex = plainCasesText(tex);
    // old LaTeX amstex.sty's stacked limits, \sum\begin{Sb} i<j \\ j\ne k \end{Sb}
    tex = tex.replace(/\\begin\s*\{(Sb|Sp)\}([\s\S]*?)\\end\s*\{\1\}/g, (_, w, body) => `${w === 'Sb' ? '_' : '^'}{\\substack{${body.trim()}}}`);
    // a plain TeX font family set for the formula (\textfont1=\teneufm \scriptfont1=\seveneufm): left out
    tex = tex.replace(/\\(?:text|script|scriptscript)font\s*\d+\s*=?\s*\\[A-Za-z@]+/g, '');
    // \mathaccent"7016 x: the accent by its place in the font
    tex = tex.replace(/\\mathaccent\s*(?:"([0-9A-Fa-f]+)|'([0-7]+)|(\d+))\s*/g, (all, hex, oct, dec) => {
      const code = parseInt(hex || oct || dec, hex ? 16 : oct ? 8 : 10) & 0xff;
      const accent = { 0x12: 'grave', 0x13: 'acute', 0x14: 'check', 0x15: 'breve', 0x16: 'bar', 0x17: 'mathring', 0x5e: 'hat', 0x5f: 'dot', 0x7e: 'tilde', 0x7f: 'ddot', 0x7d: 'H' }[code];
      return accent ? `\\${accent} ` : all;
    });
    // TeX accepts a decimal comma in dimensions; KaTeX expects a decimal point.
    tex = tex.replace(/(\\(?:mskip|mkern|[hv]skip|hspace|kern)\s*(?:\{\s*)?[+-]?\d+),(\d+\s*(?:mu|pt|pc|in|bp|cm|mm|dd|cc|sp|em|ex))/g, '$1.$2');
    // "true" dimensions (\hskip .5truein) ignore \magnification, which KaTeX does not have
    tex = tex.replace(/(\\(?:[hv]skip|hspace\*?|kern|hglue|vglue)\s*(?:\{\s*)?[+-]?(?:\d+(?:\.\d*)?|\.\d+))\s*true\s*(?=(?:pt|pc|in|bp|cm|mm|dd|cc|sp)(?![A-Za-z]))/g, '$1');
    // An old font switch as a script, h^\cal N: TeX takes the switch and the
    // letter after it as the script; KaTeX wants them braced.
    tex = tex.replace(/([_^])\s*(\\(?:cal|bf|rm|it|sf|tt|mit|frak|Bbb|bb)(?![A-Za-z@]))\s*(\\[A-Za-z]+|[A-Za-z0-9])/g, '$1{$2 $3}');
    tex = mathGlue(tex);
    // Braced inline TikZ stays inside its math atom (often an operator or subscript).
    // Leave unbraced and explicitly redefined forms to the ordinary parser.
    tex = tex.replace(/(?<!\\)\\tikz(?![A-Za-z@])(?=\s*(?:\[[^\]]*\]\s*)?\{)/g, '\\texglassInlineTikz');
    // LaTeX accepts a braced delimiter argument; KaTeX expects a single token.
    tex = tex.replace(/(?<!\\)(\\(?:[bB]ig(?:g)?[lmr]?|left|middle|right)(?![A-Za-z@]))\s*\{\s*(\\(?:[A-Za-z@]+|[{}|])|[()[\]|./<>])\s*\}/g, '$1 $2 ');
    // A size taken from a box register (\kern0.22\wd0, \lower.9\ht0) after \setbox0\hbox{…}:
    // boxes are not measured here, so a letter's size (0.6em wide, 0.7em high, 0.2em deep).
    // Not an assignment (\ht0=0pt), which the \ht macro reads.
    if (/\\(?:wd|ht|dp)(?![A-Za-z@])/.test(tex)) {
      tex = tex.replace(/([+-]?\s*(?:\d+(?:\.\d*)?|\.\d+))?\s*(?<!\\)\\(wd|ht|dp)\s*(\d+|\\[A-Za-z@]+)(?![A-Za-z@\d])(?!\s*=)/g, (_, f, which, box) => {
        const size = { wd: 0.6, ht: 0.7, dp: 0.2 }[which] * (f ? parseFloat(f.replace(/\s/g, '')) : 1);
        return `${Math.round(size * 1000) / 1000}em`;
      });
      // \hbox to0pt{\hss…\hss}: a box of no width, the content centred on its place (or to one side)
      tex = tex.replace(/(?<!\\)\\hbox\s*to\s*0\s*(?:pt|em|ex|mm|cm)?\s*\{\s*(\\hss(?![A-Za-z@]))?((?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*?)(\\hss\s*)?\}/g, (all, before, body, after) => {
        const lap = before && after ? 'clap' : before ? 'llap' : after ? 'rlap' : null;
        return lap ? `\\hbox{\\${lap}{${body}}}` : all;
      });
    }
    // Plain TeX moves a box (\hbox, or \vbox, \vtop, \vcenter: a hand-drawn square)
    // by a size or a named length register (see movedBoxes)
    tex = movedBoxes(tex);
    // \hbox to 0pt{…} and \hbox spread 1em{…}: KaTeX's boxes are as wide as what they hold
    tex = tex.replace(/(?<!\\)\\hbox(?![A-Za-z@])\s*(?:to|spread)\s*(?:[+-]?\s*(?:\d+(?:\.\d*)?|\.\d+)\s*(?:pt|pc|in|bp|cm|mm|dd|cc|sp|em|ex)|[+-]?\s*(?:\d+(?:\.\d*)?|\.\d+)?\s*\\[A-Za-z@]+\s*\d*)\s*(?=\{)/g, '\\hbox');
    // space that fills the line (\hspace*{\fill} before an end-of-proof mark)
    tex = tex.replace(/(?<!\\)\\hspace\*?\s*\{\s*(?:\\(?:h?fill|hfil)|\\stretch\s*\{[^{}]*\})\s*\}/g, '\\quad');
    // A horizontal space from an unavailable length register has no useful
    // measurement here (for example 0.3\widebarargheight): use zero width.
    tex = tex.replace(/(?<!\\)\\hspace\*?\s*\{\s*(?:\d+\.?\d*|\.\d+)?\s*\\[A-Za-z@]+\s*\}/g, '');
    if (/\\raisebox\s*\{[^{}]*\\(?:height|depth|totalheight|width)(?![A-Za-z@])/.test(tex)) tex = raiseBySize(tex);
    // \raisebox{1em}{\begin{array}…}: the box holds text, so maths written straight in it goes in $…$
    if (/\\raisebox/.test(tex)) {
      const re = /(?<!\\)\\raisebox\s*\{[^{}]*\}\s*(?:\[[^\]]*\]\s*){0,2}(?=\{)/g;
      for (let m, guard = 0; guard < 50 && (m = re.exec(tex)); guard++) {
        const box = readGroup(tex, m.index + m[0].length);
        if (!/^\s*\\begin\s*\{(array|[pbvBV]?matrix|smallmatrix|aligned|gathered|cases)\}/.test(box.content)) continue;
        tex = tex.slice(0, m.index + m[0].length) + `{$${box.content}$}` + tex.slice(box.end);
      }
    }
    if (/\\(?:text[a-z]*|mbox|hbox|raisebox)\s*\{[^]*\\begin\s*\{(?:array|[pbvBV]?matrix|smallmatrix|aligned|gathered|cases)\}/.test(tex)) tex = mathEnvsInText(tex);
    if (/\\l?eqno(?![A-Za-z@])/.test(tex)) {
      const tags = tex.match(/\\l?eqno(?![A-Za-z@])/g).length;
      tex = tex.replace(/\\l?eqno(?![A-Za-z@])\s*((?:[^\\]|\\(?!\\|cr(?![A-Za-z@])|end(?![A-Za-z@])))*)/g, (_, num) => {
        const n = num.trim();
        if (!n) return '';
        // one number on a whole display: an equation tag; several (one per row), text at the row's end
        if (display && tags === 1) return `\\tag{${n.replace(/^\(([\s\S]*)\)$/, '$1').replace(/^\$([\s\S]*)\$$/, '$1')}}`;
        return `\\qquad ${n}`;
      });
    }
    // a superscript or subscript on a space (\fix^{k} with \newcommand{\fix}{\theta\,}):
    // TeX puts it on an empty box, KaTeX stops with an error
    tex = tex.replace(/(?<!\\)(\\(?:[,;:!>]|(?:q?quad|thinspace|medspace|thickspace|enspace|negthinspace|negmedspace|negthickspace)(?![A-Za-z@])))(\s*)(?=[\^_']|$)/g, '$1{}$2');
    tex = tex.replace(/(?<!\\)(\\hspace\*?\s*\{[^{}]*\})(\s*)(?=[\^_'])/g, '$1{}$2');
    // font-family settings (\fam0, and \afterassignment\gobble\fam0 in a range of
    // references): KaTeX has no font families by number, so they draw nothing
    tex = tex.replace(/(?<!\\)\\afterassignment\s*\\[A-Za-z@]+/g, '').replace(/(?<!\\)\\fam\s*=?\s*(?:[+-]\s*)*\d+\s*/g, '');
    // KaTeX already inserts no space for a null delimiter.
    tex = tex.replace(/(?<!\\)\\kern\s*[+-]?\s*\\nulldelimiterspace(?![A-Za-z@])/g, '');
    // The table still has KaTeX's default column padding.
    tex = tex.replace(/(?<!\\)\\arraycolsep\s*=?\s*[+-]?(?:\d+(?:\.\d*)?|\.\d+)\s*(?:pt|em|ex|cm|mm|in|bp|pc|sp|dd|cc)\b/g, '');
    // \uppercase\expandafter{\romannumeral 2} (II) and \romannumeral 2 (ii)
    if (/\\romannumeral/.test(tex)) {
      tex = tex.replace(/\\uppercase\s*(?:\\expandafter\s*)?\{\s*\\romannumeral\s*(\d+)\s*\}/g, (_, n) => `\\mathrm{${roman(+n).toUpperCase()}}`)
        .replace(/\\romannumeral\s*(\d+)/g, (_, n) => `\\mathrm{${roman(+n)}}`);
    }
    if (/\\buildrel(?![A-Za-z@])/.test(tex)) {
      tex = tex.replace(/\\buildrel(?![A-Za-z@])\s*((?:[^\\]|\\(?!over(?![A-Za-z@])))*?)\\over(?![A-Za-z@])\s*(\\[A-Za-z@]+|\{[^{}]*\}|\S)/g,
        (_, top, rel) => `\\stackrel{${top.trim()}}{${rel}}`);
    }
    if (/\\(?:left|right)\s*\\(?:ul|ur|ll|lr)corner/.test(tex)) {
      tex = tex.replace(/\\left\s*\\((?:ul|ll|ur|lr)corner)(?![A-Za-z@])/g, '\\mathopen{\\$1}').replace(/\\right\s*\\((?:ul|ll|ur|lr)corner)(?![A-Za-z@])/g, '\\mathclose{\\$1}');
    }
    return tex;
  }

  // --- more tables: lengths, styles, accents, sections, environments, theorems 

  /** TeX length registers set in preambles, as in \textwidth 16cm or \topmargin=-1in. */
  const TEX_LENGTHS = new Set([
    'textwidth', 'textheight', 'oddsidemargin', 'evensidemargin', 'topmargin', 'headheight', 'headsep',
    'footskip', 'marginparwidth', 'marginparsep', 'marginparpush', 'hoffset', 'voffset', 'columnsep',
    'columnseprule', 'parindent', 'parskip', 'baselineskip', 'lineskip', 'lineskiplimit', 'topskip',
    'footnotesep', 'arraycolsep', 'tabcolsep', 'arrayrulewidth', 'doublerulesep', 'jot', 'mathindent',
    'abovedisplayskip', 'belowdisplayskip', 'abovedisplayshortskip', 'belowdisplayshortskip',
    'labelsep', 'labelwidth', 'leftmargin', 'rightmargin', 'itemsep', 'itemindent', 'listparindent',
    'partopsep', 'topsep', 'emergencystretch', 'hsize', 'vsize', 'unitlength', 'fboxsep', 'fboxrule',
    'leftmargini', 'leftmarginii', 'leftmarginiii', 'textfloatsep', 'floatsep', 'intextsep', 'parfillskip',
  ]);
  /** Plain TeX spacing commands that take a size without braces. */
  const TEX_SKIPS = new Set(['vskip', 'hskip', 'kern', 'mkern', 'vglue', 'hglue', 'moveleft', 'moveright']);

  /** Where a formula keeps the epsf sizes it sets (as KaTeX macros, scoped by its groups). */
  const EPSF_MATH = '\\texglass@';
  /** An epsf size as written (=5cm, 2truein, .5\hsize), tidied; '' for none (0pt). */
  function epsfSize(size) {
    const value = String(size).replace(/^\s*=?\s*/, '').replace(/true\s*(?=[a-z])/, '').replace(/\s+/g, ' ').trim();
    return !value || /^[-+]?(?:0*\.?0*)\s*(?:pt|pc|in|bp|cm|mm|dd|cc|sp|em|ex)?$/.test(value) ? '' : value;
  }

  /**
   * psfig's and epsfig's keys (figure=f.ps,width=3cm,angle=-90): the file, and the
   * \includegraphics options that carry over (width, height, angle).
   */
  function psfigKeys(text) {
    const keys = {};
    for (const part of String(text).split(',')) {
      const m = /^\s*([A-Za-z]+)\s*(?:=\s*([\s\S]*?))?\s*$/.exec(part);
      if (m) keys[m[1].toLowerCase()] = (m[2] || '').replace(/^\{([\s\S]*)\}$/, '$1').trim();
    }
    const opts = ['width', 'height', 'angle'].filter((k) => keys[k]).map((k) => `${k}=${keys[k].replace(/true\s*(?=[a-z])/, '')}`);
    return { file: keys.figure || keys.file || '', opts: opts.join(',') };
  }

  /** The end of a TeX size after src[i], as in "=-1in", " 2pt plus 1pt minus 1fil" or " 0.5\textwidth". */
  function skipGlue(src, i) {
    const num = '[-+]?\\s*(?:\\d+(?:[.,]\\d*)?|[.,]\\d+)';
    const unit = '(?:true\\s*)?(?:pt|cm|mm|in|em|ex|bp|pc|sp|dd|cc|mu|fil+)\\b';
    // a size given by another register (\parskip\baselineskip); never a definition or a
    // conditional that only follows it (\jot \newif\ifold), which TeX would not take as one
    // (a definer or test is not a value: \newif, \newcommand, \ifold; \newwidth, a paper's length, is)
    const register = '\\\\(?!(?:(?:re)?new(?:command|environment|theorem|length|counter|if|count|dimen|skip|muskip|toks|box|read|write|font|line|page|savebox|columntype|tcolorbox|tcblisting|acronym)|provide(?:command|environment)|catcode|makeatletter|makeatother|[gex]?def|let|else|fi|or|begin|end|par|global|long)(?![A-Za-z@])|if)[A-Za-z@]+';
    const size = `(?:${num}\\s*(?:${unit}|${register})|[-+]?\\s*${register})`;
    const re = new RegExp(`^\\s*=?\\s*${size}(?:\\s*plus\\s*${size})?(?:\\s*minus\\s*${size})?`);
    const m = re.exec(src.slice(i, i + 200));
    return m ? i + m[0].length : i;
  }

  // KaTeX's own alphabets, which a paper's font set-up keeps
  const KATEX_ALPHABETS = new Set(['mathrm', 'mathit', 'mathbf', 'mathsf', 'mathtt', 'mathcal', 'mathscr', 'mathfrak', 'mathbb', 'mathnormal', 'boldsymbol', 'bm']);

  /**
   * The KaTeX alphabet nearest a font named in \DeclareMathAlphabet (encoding, family,
   * series, shape) or \DeclareSymbolFontAlphabet (a symbol font: AMSb, operators …).
   */
  function mathAlphabetFont(parts) {
    if (parts.length === 1) {
      const f = parts[0];
      return /^(?:AMSb|bbold|bbm|msb|dsrom|bbb)$/i.test(f) ? 'mathbb' : /^(?:operators)$/.test(f) ? 'mathrm'
        : /^(?:letters)$/.test(f) ? 'mathit' : /^(?:symbols|cal)$/i.test(f) ? 'mathcal' : /^(?:AMSa|eus|rsfs|scr)$/i.test(f) ? 'mathscr'
        : /^(?:frak|euf|yfrak)$/i.test(f) ? 'mathfrak' : null;
    }
    const [, family = '', series = '', shape = ''] = parts;
    if (/^(?:bbold|bbm|msb|dsrom|ds|bbb|fplmbb|txmia|ntxmia|BOONDOXds|stixbb|lmsb)$/i.test(family) || /bb$/i.test(family)) return 'mathbb';
    if (/^(?:pzc|rsfs|mrsfs|rsfso|eus|calligra|boondoxo|BOONDOX-cal|BOONDOX-calo|esstixcal|dutchcal|mathc|zplm|ccr|cmbrs|stixscr)$/i.test(family) || /(?:scr|cal)/i.test(family)) return 'mathscr';
    if (/^(?:euf|yfrak|ygoth|yswab|frak)$/i.test(family) || /frak/i.test(family)) return 'mathfrak';
    if (/^(?:cmsy|lmsy|ntxsy)$/i.test(family)) return 'mathcal';
    if (/tt$/i.test(family)) return 'mathtt';
    if (/ss$/i.test(family) || /sf/i.test(family)) return 'mathsf';
    if (/^b/.test(series)) return 'mathbf';
    if (/^(?:it|sl)$/.test(shape)) return 'mathit';
    if (family) return 'mathrm';
    return null;
  }

  /**
   * How many {…} arguments some of DROP_ARGS take: a group after them is the text's own
   * (\thispagestyle{plain}{\center …}). The others drop every group that follows.
   */
  const DROP_ARG_COUNT = {
    pagestyle: 1, thispagestyle: 1, vspace: 1, hspace: 1, phantom: 1, hphantom: 1, vphantom: 1,
    markright: 1, pagenumbering: 1, linespread: 1, newlength: 1, bibliographystyle: 1, typeout: 1,
    hyphenation: 1, pushQED: 1, popQED: 0,
    setlength: 2, addtolength: 2, markboth: 2, settowidth: 2,
    // titlesec / titletoc (\titleformat* takes two)
    titleformat: 5, titlespacing: 4, titlelabel: 1, titleclass: 2, titlecontents: 5, dottedcontents: 4,
  };
  /** Of those, the ones with a final [optional] argument after the last group (\titleformat…[after]). */
  const DROP_TRAILING_OPT = new Set(['titleformat', 'titlespacing', 'titleclass', 'titlecontents']);

  /** Commands whose arguments are dropped entirely. */
  const DROP_ARGS = new Set([
    'usepackage', 'RequirePackage', 'setlength', 'addtolength', 'vspace', 'hspace', 'pagestyle',
    'thispagestyle', 'bibliographystyle', 'bibliography', 'addbibresource', 'input', 'include', 'includeonly',
    'graphicspath', 'hypersetup', 'geometry', 'index', 'nocite', 'addcontentsline', 'markboth', 'markright',
    'pagenumbering', 'linespread', 'colorlet', 'definecolor', 'crefname', 'Crefname', 'creflabelformat',
    'allowdisplaybreaks', 'captionsetup', 'lstset', 'newtheoremstyle', 'setcounter_', 'phantom', 'hphantom',
    'vphantom', 'newlength', 'settowidth', 'tikzset', 'pgfplotsset', 'renewenvironment_',
    'usetikzlibrary', 'tikzcdset', 'SelectTips', 'xyoption', 'pgfdeclarelayer', 'pgfsetlayers', 'CompileMatrices',
    'DeclareGraphicsExtensions', 'urlstyle', 'keywords', 'subjclass', 'address', 'email', 'curraddr',
    'dedicatory', 'translator', 'setcopyright', 'raisebox_', 'enlargethispage', 'looseness', 'spacing',
    'DeclareFontEncoding', 'DeclareFontSubstitution', 'DeclareFontFamily',
    'DeclareFontShape', 'SetMathAlphabet',
    'setuptodonotes', 'presetkeys',
    // titlesec / titletoc: how headings and contents lines look, not headings themselves
    'titleformat', 'titlespacing', 'titlelabel', 'titleclass', 'titlecontents', 'dottedcontents',
    'ProvidesPackage', 'ProvidesClass', 'hyphenation', 'typeout',
    // amsthm's end-of-environment mark set by hand (\pushQED{\qed} … \popQED)
    'pushQED', 'popQED',
    // imsart / elsarticle front matter: running heads, e-mail labels, affiliations
    'runtitle', 'runauthor', 'affiliation', 'ead', 'printead', 'printaddresses', 'ead_',
  ]);

  const TEXT_STYLES = {
    textbf: ['strong'], textit: ['em', 'it'], emph: ['em'], textsl: ['em', 'sl'], texttt: ['code'],
    textsc: ['span', 'sc'], underline: ['u'], uline: ['u'], textrm: ['span'], textsf: ['span', 'sf'],
    textup: ['span'], textnormal: ['span'], textmd: ['span'], mbox: ['span'], hbox: ['span'], text: ['span'],
    textsuperscript: ['sup'], textsubscript: ['sub'], textcolor_: ['span'], fbox: ['span', 'fbox'],
    framebox: ['span', 'fbox'], makebox: ['span'], textup_: ['span'], sout: ['s'], st: ['s'],
    // ulem (and soul's \ul)
    uuline: ['u', 'uuline'], uwave: ['u', 'uwave'], dashuline: ['u', 'dashuline'], dotuline: ['u', 'dotuline'],
    xout: ['s', 'xout'], ul: ['u'],
    // imsart author names: \fnms{first} \snm{last}
    fnms: ['span'], snm: ['span'],
  };

  const DECLARATIONS = {
    bf: ['strong'], bfseries: ['strong'], it: ['em', 'it'], itshape: ['em', 'it'], sl: ['em', 'sl'],
    slshape: ['em', 'sl'], em: ['em'], tt: ['code'], ttfamily: ['code'], sc: ['span', 'sc'],
    scshape: ['span', 'sc'], rm: ['span'], rmfamily: ['span'], normalfont: ['span'], upshape: ['span'],
    sffamily: ['span', 'sf'], sf: ['span', 'sf'], mdseries: ['span'],
    tiny: ['span', 'size-tiny'], scriptsize: ['span', 'size-scriptsize'], footnotesize: ['span', 'size-footnotesize'],
    small: ['span', 'size-small'], large: ['span', 'size-large'], Large: ['span', 'size-Large'],
    LARGE: ['span', 'size-LARGE'], huge: ['span', 'size-huge'], Huge: ['span', 'size-Huge'],
  };

  const ACCENTS = {
    "'": '́', '`': '̀', '^': '̂', '"': '̈', '~': '̃', '=': '̄', '.': '̇',
    u: '̆', v: '̌', H: '̋', c: '̧', r: '̊', k: '̨', d: '̣', b: '̱',
  };

  const COUNTER_STYLES = {
    arabic: (v) => String(v), roman: (v) => roman(v), Roman: (v) => roman(v, true), alph: (v) => alpha(v), Alph: (v) => alpha(v, true),
  };

  const SECTIONS = { part: 0, chapter: 1, section: 2, subsection: 3, subsubsection: 4, paragraph: 5, subparagraph: 6 };

  /**
   * Environments that only change line spacing, line numbering or line breaking (setspace,
   * lineno, \begin{sloppypar}): name → the arguments \begin takes ('{}' required, '[]'
   * optional). The viewer draws nothing for them: their content is drawn as a group of
   * its own, without a box, and at the top of a paper its blocks stay top-level blocks.
   */
  const LAYOUT_ONLY_ENVS = new Map([
    ['spacing', '{}'], ['singlespace', ''], ['singlespace*', ''], ['onehalfspace', ''], ['doublespace', ''],
    ['linenumbers', '[]'], ['linenumbers*', '[]'], ['runninglinenumbers', '[]'], ['runninglinenumbers*', '[]'],
    ['pagewiselinenumbers', ''], ['sloppypar', ''],
  ]);
  /** Where the content of a layout-only environment starts: after its arguments. */
  function layoutBodyStart(name, src, i) {
    for (const a of LAYOUT_ONLY_ENVS.get(name).match(/\{\}|\[\]/g) || []) {
      if (a === '{}') i = readArg(src, i).end;
      else { const o = readOpt(src, i); if (o) i = o.end; }
    }
    return i;
  }

  const MATH_ENVS = new Set([
    'equation', 'equation*', 'align', 'align*', 'gather', 'gather*', 'multline', 'multline*', 'flalign',
    'flalign*', 'alignat', 'alignat*', 'eqnarray', 'eqnarray*', 'displaymath', 'dmath', 'dmath*',
  ]);

  // Theorem-like environments known without a \newtheorem (they all share one
  // counter). A document's own \newtheorem declarations take precedence.
  const DEFAULT_THEOREMS = {
    theorem: ['Theorem', 'plain'], thm: ['Theorem', 'plain'], lemma: ['Lemma', 'plain'], lem: ['Lemma', 'plain'],
    proposition: ['Proposition', 'plain'], prop: ['Proposition', 'plain'], corollary: ['Corollary', 'plain'],
    cor: ['Corollary', 'plain'], conjecture: ['Conjecture', 'plain'], conj: ['Conjecture', 'plain'],
    claim: ['Claim', 'plain'], fact: ['Fact', 'plain'], observation: ['Observation', 'plain'],
    hypothesis: ['Hypothesis', 'plain'], assumption: ['Assumption', 'definition'],
    definition: ['Definition', 'definition'], defn: ['Definition', 'definition'], dfn: ['Definition', 'definition'],
    example: ['Example', 'definition'], ex: ['Example', 'definition'], exercise: ['Exercise', 'definition'],
    problem: ['Problem', 'definition'], question: ['Question', 'definition'], notation: ['Notation', 'definition'],
    remark: ['Remark', 'remark'], rem: ['Remark', 'remark'], note: ['Note', 'remark'],
  };

  // LNCS environments that the shared list above lacks
  const LLNCS_THEOREMS = { case: ['Case', 'remark'], property: ['Property', 'remark'], solution: ['Solution', 'remark'] };

  const KIND_NAMES = {
    // [cref, Cref/autoref]
    equation: ['eq.', 'Equation'], figure: ['fig.', 'Figure'], table: ['tab.', 'Table'], algorithm: ['algorithm', 'Algorithm'], listing: ['listing', 'Listing'],
    section: ['section', 'Section'], subsection: ['section', 'Section'], subsubsection: ['section', 'Section'],
    chapter: ['chapter', 'Chapter'], part: ['part', 'Part'], item: ['item', 'Item'], footnote: ['footnote', 'Footnote'],
    appendix: ['appendix', 'Appendix'],
  };

  // ---------------------------------------------------------------------------
  // The renderer (one instance per pass)
  // ---------------------------------------------------------------------------

  // Limits on user macro expansion (see expandMacro).
  const MACRO_NESTING = 4;
  const MACRO_EXPANSIONS = 200000;
  const MACRO_DEPTH = 60;

  class Renderer {
    constructor(options, known) {
      this.options = options;
      this.known = known; // results of the first pass, or null during it
      this.noDraw = () => '';
      this.renderMathFn = known ? options.renderMath || defaultRenderMath : this.noDraw;
      this.labels = Object.create(null);
      this.toc = [];
      this.cites = Object.create(null);
      this.footnotes = [];
      this.fnSymbols = [];
      this.warnings = [];
      this.macros = Object.create(null); // name (without backslash) -> {nargs, def, body}
      this.glossary = Object.create(null); // label -> TeX name from \newglossaryentry
      this.acronyms = null; // acronym package entries (scanAcronyms), when loaded
      this.toggles = Object.create(null); // etoolbox \newtoggle, by name
      this.params = new Map(); // \tgparam by name (scanParams); values set by sliders in options.params
      this.liveValues = options.params || null;
      this.inPicture = 0; // inside a TikZ picture, whose maths goes with the picture
      this.standardMathLetters = true; // LaTeX's default OML/cmm/m/it symbol font
      this.paired = Object.create(null); // \DeclarePairedDelimiter definitions
      this.triple = DEFAULT_TRIPLE.slice(); // delimiters drawn as three bars (\vvvert)
      this.envs = Object.create(null); // \newenvironment definitions
      this.verbatim = new Set(VERBATIM_ENVS);
      this.theorems = Object.create(null);
      this.thmStyle = 'plain';
      this.counters = Object.create(null);
      for (const c of ['part', 'chapter', 'section', 'subsection', 'subsubsection', 'paragraph', 'subparagraph', 'equation', 'figure', 'table', 'footnote', '__thm']) {
        this.newCounter(c, null);
      }
      this.counters.section.parent = null;
      this.counters.subsection.parent = 'section';
      this.counters.subsubsection.parent = 'subsection';
      this.counters.paragraph.parent = 'subsubsection';
      this.counters.subparagraph.parent = 'paragraph';
      // headings deeper than this LaTeX level (section 1, subsection 2, …) get no number: \setcounter{secnumdepth}
      this.counters.secnumdepth = { value: 3, parent: null };
      this.topLevel = 'section';
      this.mainmatter = true; // book classes: \frontmatter and \backmatter chapters get no number
      this.appendix = false;
      this.target = null; // what a \label currently refers to
      this.ids = 0;
      this.depth = 0;
      this.expanding = new Map(); // macro name -> how many of its expansions are open
      this.nesting = 0; // macro expansions open, all macros together
      this.peekAfter = []; // where the text goes on after each open macro expansion (expl3 peeks)
      this.expansions = 0;
      this.listDepth = 0;
      this.listDefaults = new Map();
      this.enumLists = new Set();
      this.enumStack = [];
      this.enumResume = new Map();
      this.floatKind = null;
      this.meta = { title: null, author: null, date: null };
      this.titleShown = false;
      this.thanksTexts = Object.create(null); // imsart \thankstext / elsarticle \fntext, by key
      this.srcMap = null; // original-source offsets, set when options.sourceMap is on
      this.trackDepth = -1;
      // \newif flags (and a few that packages set), by their \if… name
      this.flags = new Map(Object.entries(DEFAULT_FLAGS));
      this.isCond = (n) => PRIMITIVE_IFS.has(n) || /^if@/.test(n) || this.flags.has(n);
    }

    // --- counters ----------------------------------------------------------

    // aliascnt: \newaliascnt{lem}{thm} makes lem another name of the counter thm
    counterName(name) {
      return (this.counterAlias && this.counterAlias[name]) || name;
    }

    newCounter(name, parent) {
      if (!this.counters[name]) this.counters[name] = { value: 0, parent: parent || null };
    }

    step(name) {
      this.newCounter(name, null);
      this.counters[name].value++;
      // a counter is reset by the counter it is numbered within (parent, unless
      // \counterwithout* kept only the look) and by those of \@addtoreset / \counterwithin*
      const seen = new Set([name]);
      const reset = (p) => {
        for (const k in this.counters) {
          const c = this.counters[k];
          if (!seen.has(k) && ((c.parent === p && !c.keepValue) || (c.resets && c.resets.includes(p)))) {
            seen.add(k);
            this.counters[k].value = 0;
            reset(k);
          }
        }
      };
      reset(name);
    }

    fmt(name, own = this.macros['the' + name]) {
      const c = this.counters[name];
      if (!c) return '';
      // \renewcommand{\thesection}{\Roman{section}} and the like.
      if (own && !own.nargs && (this.fmtDepth || 0) < 5) {
        this.fmtDepth = (this.fmtDepth || 0) + 1;
        try {
          return stripTags(this.flow(own.body, true)).trim();
        } finally {
          this.fmtDepth--;
        }
      }
      // c.style: how the class writes this counter (REVTeX: sections I, II, subsections A, B)
      let v = c.style ? COUNTER_STYLES[c.style](c.value) : String(c.value);
      if (this.appendix && name === this.topLevel) v = alpha(c.value, true);
      if (name === 'part' && !c.style) v = roman(c.value, true);
      if (c.zeroParent === false && c.parent && this.counters[c.parent] && !this.counters[c.parent].value) return v;
      return c.parent && this.counters[c.parent] ? this.fmt(c.parent) + (c.sep ?? '.') + v : v;
    }

    /**
     * What \ref prints for a counter: its number, after the numbers of the levels above when
     * the class puts them only in references (REVTeX: heading "A", reference "II A").
     */
    refNum(name) {
      const c = this.counters[name];
      if (!c || !c.refParent || !this.counters[c.refParent]) return this.fmt(name);
      return this.refNum(c.refParent) + (c.refSep ?? '\u2009') + this.fmt(name);
    }

    newId(prefix) {
      return `${prefix}-${++this.ids}`;
    }

    setLabel(key, info) {
      key = key.trim();
      if (!key || this.noLabels) return;
      if (this.labels[key] && !this.known) this.warnings.push(`Label "${key}" is defined more than once.`);
      this.labels[key] = info;
    }

    // --- references --------------------------------------------------------

    lookup(key) {
      const table = this.known ? this.known.labels : this.labels;
      const label = key.trim();
      return Object.prototype.hasOwnProperty.call(table, label) ? table[label] : undefined;
    }

    refHtml(cmd, keys) {
      // \cref{a,b} refers to two labels, but a label may hold commas itself
      const parts = this.lookup(keys) ? [keys.trim()] : keys.split(',').map((k) => k.trim()).filter(Boolean);
      return parts
        .map((key) => {
          const info = this.lookup(key);
          if (!info) {
            if (this.known) this.warnings.push(`Undefined reference "${key}".`);
            return `<span class="ref ref-missing" title="Undefined label: ${escapeHtml(key)}">??</span>`;
          }
          let text = info.refTex == null ? this.numHtml(info) : this.listRefHtml(info.refTex);
          if (cmd === 'eqref') text = `(${text})`;
          else if (cmd === 'nameref') text = info.name || text;
          else if (cmd === 'cref' || cmd === 'Cref' || cmd === 'autoref' || cmd === 'Autoref') {
            const kind = KIND_NAMES[info.kind];
            let name = info.kindName || (kind ? kind[1] : '');
            if (cmd === 'cref' && !this.crefCap) name = kind ? kind[0] : name.toLowerCase();
            if (info.kind === 'equation' && cmd !== 'autoref' && cmd !== 'Autoref') text = `(${text})`;
            text = (name ? escapeHtml(name) + '&nbsp;' : '') + text;
          }
          return `<a class="ref" href="#${info.id}" data-label="${escapeHtml(key)}"${eqNumAttr(info)}>${text}</a>`;
        })
        .join(', ');
    }

    /** A label's number as HTML: a \tag written in TeX (\tag{$\ast$}) is drawn as the PDF draws it. */
    numHtml(info) {
      if (!isTagTex(info) || (this.tagRefDepth || 0) >= 3) return escapeHtml(info.num);
      this.tagRefDepth = (this.tagRefDepth || 0) + 1;
      try {
        return this.flow(info.num, true).replace(/<a\b[^>]*>|<\/a>/g, '');
      } finally {
        this.tagRefDepth--;
      }
    }

    /** \hyperref[key]{html}: the given text as a link to the label's target. */
    labelLink(key, html) {
      key = key.trim();
      const info = this.lookup(key);
      if (!info) {
        if (this.known) this.warnings.push(`Undefined reference "${key}".`);
        return `<span class="ref-missing" title="Undefined label: ${escapeHtml(key)}">${html}</span>`;
      }
      return `<a class="ref" href="#${info.id}" data-label="${escapeHtml(key)}"${eqNumAttr(info)}>${html}</a>`;
    }

    /** Resolve \ref-like commands inside math to plain text. */
    mathRefs(tex, missing) {
      return outsideMathVerb(tex, (part) => part.replace(/\\(eqref|ref|cref|Cref|autoref)\s*\{([^}]*)\}/g, (original, cmd, key) => {
        const info = this.lookup(key);
        if (!info && missing) missing.add(key.trim());
        // Let KaTeX expand a math-only marker in the actual mode at this site.
        if ((cmd === 'ref' || cmd === 'eqref') && listRefMath(info) != null) return original;
        // a \tag written in TeX (\tag{$\ast$}, \tag{\ref{a}$'$}) is text-mode TeX, as amsmath sets it
        if (info && info.refTex == null && isTagTex(info) && (this.tagRefDepth || 0) < 3) {
          this.tagRefDepth = (this.tagRefDepth || 0) + 1;
          try {
            const inner = this.mathRefs(info.num);
            return `\\text{${cmd === 'eqref' ? `(${inner})` : inner}}`;
          } finally {
            this.tagRefDepth--;
          }
        }
        let num = !info ? '??' : info.refTex == null ? info.num : listRefText(this.listRefHtml(info.refTex));
        if (cmd === 'eqref') num = `(${num})`;
        return `\\text{${num.replace(/([{}\\#$%&_^~])/g, '\\$1')}}`;
      }));
    }

    // --- maths through KaTeX: renderMath, environments, the macros KaTeX gets 

    renderMath(tex, display) {
      // the paper's environments first, so what they bring in (\ref, \footnote) is read like the rest
      tex = this.mathEnvs(tex);
      if (/\\begin\s*\{blockarray\}/.test(tex)) tex = blockArrays(tex);
      if (/\\begin\s*\{(?:tabular|minipage|tiny|scriptsize|footnotesize|small|normalsize|large|Large|LARGE|huge|Huge)\}/.test(tex)) tex = textEnvsInMath(tex);
      if (/\\footnote(?![A-Za-z@])/.test(tex)) tex = this.mathFootnotes(tex);
      const missing = this.options.sourceMap && this.known ? new Set() : null;
      tex = this.sizeDoubles(tripleBars(arraySpecs(this.mathRefs(tex, missing)), this.triple));
      // references a macro brings in are looked up while KaTeX expands it (see katexMacros)
      const outerMissing = this.mathRefMissing;
      const outerImages = this.mathImages;
      const outerTex = this.mathImageTex;
      this.mathRefMissing = missing;
      this.mathImages = null;
      this.mathImageTex = tex;
      try {
        const html = markNegations(this.renderMathBody(tex, display, missing));
        if (this.registerTags && this.registerTags.length) this.resolveRegisterTags();
        return html;
      } finally {
        this.mathRefMissing = outerMissing;
        this.mathImages = outerImages;
        this.mathImageTex = outerTex;
      }
    }

    /**
     * What draws a formula. The first pass draws none, but a formula that touches one of
     * the paper's count registers (\advance\EqNo by 1) is still run there, its drawing
     * thrown away, so that headings, references and contents see the same numbers.
     */
    mathDraw(tex) {
      if (this.renderMathFn !== this.noDraw) return this.renderMathFn;
      // (\count255 before any \newcount too: $\global\count255=3$ \newcount\n\n=\count255)
      const registers = this.registers && this.registers.size ? this.registerReach().test(tex) : /\\count(?![A-Za-z@])/.test(tex);
      // (and one that empties a box saved in text, \box0, also through a macro)
      const boxes = !registers && this.boxes && Object.values(this.boxes).some((b) => b != null) && this.registerReach().box.test(tex);
      if (!registers && !boxes) return this.renderMathFn;
      const draw = this.options.renderMath || defaultRenderMath;
      return (t, d, m) => {
        try { draw(t, d, m); } catch (e) { /* drawn (and its error shown) in the second pass */ }
        return '';
      };
    }

    /**
     * A pattern for the registers, and the paper's macros that reach one (\def\bump{\global
     * \advance\n by1}\def\alias{\bump}: $x\alias$ counts too). Worked out again when a
     * register or any macro is added or redefined.
     */
    registerReach() {
      const entries = Object.entries(this.macros);
      // (the names themselves: one \let name can go and another come, same count)
      const size = this.registers ? [...this.registers].join(' ') : '';
      const seen = this.registerPattern && this.registerPattern.seen;
      const same = seen && seen.registers === size && seen.macros.size === entries.length && entries.every(([n, m]) => seen.macros.get(n) === m);
      if (!same) {
        const pattern = (start) => {
          const reach = new Set(start);
          const word = /\\([A-Za-z@]+)/g;
          for (let grew = true; grew; ) {
            grew = false;
            for (const [n, m] of entries) {
              if (reach.has(n) || !m || typeof m.body !== 'string') continue;
              for (const w of m.body.matchAll(word)) {
                if (reach.has(w[1])) { reach.add(n); grew = true; break; }
              }
            }
          }
          const names = [...reach].map((n) => n.replace(/[@]/g, '\\$&'));
          return new RegExp('\\\\(?:' + names.join('|') + ')(?![A-Za-z@])');
        };
        // .box: the same for \box, which empties a box (\def\take{\box0})
        this.registerPattern = Object.assign(pattern(['count', ...(this.registers || [])]), { box: pattern(['box']), seen: { registers: size, macros: new Map(entries) } });
      }
      return this.registerPattern;
    }

    renderMathBody(tex, display, missing) {
      tex = outsideMathVerb(tex, (part) => part.replace(/\\(qedhere|nonumber|notag)\b/g, '').replace(/\\label\s*(?:\[[^\]]*\]\s*)?\{(?:[^{}]|\{[^{}]*\})*\}/g, ''));
      // a formula that uses a \tgparam: a mark with its TeX, to draw it again when a slider moves
      const live = this.params.size && !this.inPicture ? this.liveMark(tex, display ? ' data-tg-display=""' : '') : '';
      if (this.params.size) tex = this.putValues(tex);
      // plain TeX's left-hand numbers (\leqalignno, one \leqno): KaTeX's leqno look
      const leftTags = display && (/\\leqalignno(?![A-Za-z@])/.test(tex)
        || (/\\leqno(?![A-Za-z@])/.test(tex) && tex.match(/\\l?eqno(?![A-Za-z@])/g).length === 1));
      tex = plainTexMath(tex, display, this.macros);
      const refs = () => (missing ? Array.from(missing, (key) => `<span hidden data-math-ref-missing="${escapeHtml(key)}"></span>`).join('') : '');
      try {
        // the paper's own definitions (macros, paired delimiters, …) win over the probes
        let macros = this.mathProbe ? Object.assign({}, this.mathProbe, this.katexMacros(tex)) : this.katexMacros(tex);
        // (also when a macro of the paper's reads the box: \def\show{\copy0})
        if (this.boxes && Object.values(this.boxes).some((b) => b != null)) macros = Object.assign({}, macros, this.textBoxes());
        leftTagsSeen = false;
        let html = null;
        let failed = null;
        // registers, boxes and tag values as they are before the draw: a retry below
        // starts from them, so the failed try's assignments are not made twice
        // (the macros too: a \gdef in the failed try is made again by the retry)
        const before = tex.includes('$') ? this.registerState() : null;
        const macrosBefore = before ? Object.assign({}, macros) : null;
        // (epsf sizes a figure in the formula used up: the formula's only, see epsfOptions)
        const dropEpsf = () => { delete macros[EPSF_MATH + 'epsfxsize']; delete macros[EPSF_MATH + 'epsfysize']; };
        try {
          html = closeEmptyMathml(this.mathDraw(tex)(tex, display, macros));
        } catch (e) {
          if (!SHIFT_IN_MATH.test(e.message || '')) throw e;
          failed = e;
        } finally {
          dropEpsf();
        }
        // a formula KaTeX refuses for a $ in it: words between two of them are text, if
        // that is what they are (see wordsBetweenShifts), else the error stands
        if (tex.includes('$') && (html === null || SHIFT_IN_MATH.test(html))) {
          const words = wordsBetweenShifts(tex);
          if (words === tex && failed) throw failed;
          if (words !== tex) {
            this.restoreRegisterState(before);
            for (const name of Object.keys(macros)) delete macros[name];
            Object.assign(macros, macrosBefore);
            tex = words;
            try {
              html = closeEmptyMathml(this.mathDraw(tex)(tex, display, macros));
            } finally {
              dropEpsf();
            }
          }
        }
        if (leftTags || leftTagsSeen) html = html.replace(/class="katex-display"/, 'class="katex-display leqno"');
        let out = this.trees && /color:#a5[0-9a-f]{4}/.test(html) ? this.putTrees(html) : html;
        if (this.mathImages && this.mathImages.size) out = this.putImages(out);
        return out + refs() + live;
      } catch (e) {
        return `<span class="math-error" title="${escapeHtml(e.message || e)}">${escapeHtml(tex)}</span>` + refs() + live;
      }
    }

    /**
     * The paper's own environments inside a formula, written out
     * (\newenvironment{stack}{\begin{array}[t]{l}}{\end{array}}), since KaTeX
     * knows only its own.
     */
    mathEnvs(tex) {
      if (!/\\begin/.test(tex)) return tex;
      const re = /\\begin\s*\{([^{}]+)\}/g;
      let m;
      for (let guard = 0; guard < 200 && (m = re.exec(tex)); guard++) {
        const name = m[1].trim();
        const e = Object.prototype.hasOwnProperty.call(this.envs, name) ? this.envs[name] : null;
        if (!e) continue;
        const at = m.index + m[0].length;
        const end = findEnvEnd(tex, at, m[1]);
        const args = [];
        let j = at;
        for (let k = 0; k < e.nargs; k++) {
          if (k === 0 && e.def !== null) {
            const o = readOpt(tex, j);
            args.push(o ? o.content : e.def);
            if (o) j = o.end;
            continue;
          }
          const a = readArg(tex, j);
          args.push(a.content);
          j = a.end;
        }
        const sub = (t) => t.replace(/#(\d)/g, (_, d) => args[d - 1] || '');
        // an environment is a group, as in LaTeX, that keeps the spacing of what it holds
        // (\begingroup, not braces); spaces keep \alpha from running into x
        tex = tex.slice(0, m.index) + '\\begingroup ' + sub(e.begin) + ' ' + tex.slice(j, end.contentEnd) + ' ' + sub(e.end) + '\\endgroup ' + tex.slice(end.end);
        // look again from here: the written-out text may hold more of the paper's environments
        re.lastIndex = m.index;
      }
      return tex;
    }

    /** A hidden mark for a formula or picture (tex) that uses parameters, read by src/params.js. */
    liveMark(tex, extra) {
      const u = this.paramUses(tex);
      if (!u.params.length || this.liveOnly) return '';
      let defs = this.liveDefs(u.macros, u.arrows);
      // diagrams.sty arrows (\rTo) inferred from a diagram, not the preamble: the redraw needs them too
      const arrowIn = (t) => /\\[lr][A-Z]/.test(t);
      if (this.taylorDiagrams && (arrowIn(tex) || u.macros.some((n) => arrowIn(String(this.macros[n]?.body || ''))))) defs = '\\diagramstyle' + (defs ? '\n' + defs : '');
      return `<span class="tg-live" hidden data-tg-params="${u.params.join(' ')}" data-tg-tex="${escapeHtml(tex)}"${defs ? ` data-tg-defs="${escapeHtml(defs)}"` : ''}${extra}></span>`;
    }

    /**
     * A \footnote inside a formula (often after the last symbol of a display)
     * goes with the other footnotes; the formula keeps its number.
     */
    mathFootnotes(tex) {
      const notes = this.mathNotes || (this.mathNotes = new Map());
      let out = '';
      let last = 0;
      for (const m of tex.matchAll(/\\footnote(?![A-Za-z@])\s*(?:\[[^\]]*\]\s*)?(?=\{)/g)) {
        if (m.index < last) continue;
        const g = readGroup(tex, m.index + m[0].length);
        // the same formula may be drawn more than once; its note is made once
        if (!notes.has(g.content)) {
          this.footnote(g.content);
          notes.set(g.content, this.footnotes.length);
        }
        out += tex.slice(last, m.index) + `{}^{${this.fnLabel(notes.get(g.content))}}`;
        last = g.end;
      }
      return out + tex.slice(last);
    }

    /** \left\llangle, \big\llbracket, …, unless the paper defines these delimiters itself. */
    sizeDoubles(tex) {
      if (typeof tex !== 'string') return tex;
      if (!this.macros.llangle && !this.macros.rrangle) tex = doubleAngles(tex);
      if (!this.macros.llbracket && !this.macros.rrbracket) tex = doubleBrackets(tex);
      return tex;
    }

    // --- count and box registers: local and \global assignments, groups -----

    /** Text with \the / \number of the paper's registers written as their values now. */
    registerValues(tex, values, binds) {
      // (the paper's macros in it read the same values: \tag{\the\n-\shown}); what they
      // assign (\def\tagno{\global\advance\n by1 \the\n}) is done on copies, since the
      // formula's own drawing does it
      // (and formula macros built meanwhile would hold the copies: the cache is put back too)
      // (definitions too: \tag{\let\saved\n\the\saved} names nothing in the document after it)
      const saved = { counts: this.counts, boxes: this.boxes, frames: this.countFrames, global: this.countGlobalNext, katex: this._katexMacros, macros: this.macros, registers: this.registers, aliases: this.registerAliases, flags: this.flags };
      this.counts = Object.assign({}, saved.counts, values || {});
      // (a row's values hold every numbered register there was then: one that came later
      // was still 0 at the row)
      if (values) for (const k of Object.keys(this.counts)) if (/^\d+$/.test(k) && !(k in values)) this.counts[k] = 0;
      if (saved.boxes) this.boxes = Object.assign({}, saved.boxes);
      this.countFrames = [];
      this.macros = Object.assign(Object.create(null), saved.macros);
      if (saved.registers) this.registers = new Set(saved.registers);
      if (saved.aliases) this.registerAliases = new Map(saved.aliases);
      if (saved.flags) this.flags = new Map(saved.flags);
      // (names that were another register where the tag was drawn: binds, see countMacros)
      for (const [a, b] of Object.entries(binds || {})) {
        (this.registers || (this.registers = new Set())).add(a);
        (this.registerAliases || (this.registerAliases = new Map())).set(a, this.regName(b));
      }
      try {
        // read left to right, as TeX does: \tag{\bump\the\n} reads \n after \bump
        if (!/\\/.test(tex)) return tex.trim();
        // formulas in it stay TeX (a reference draws them, as for \tag{2-$A$}); the text
        // around them and they are read in turn, a formula's register reads given the
        // values reached there and its assignments done on the copies and left out
        // (the paper's macros that read a register are written out first: $\shown$)
        const reach = this.registerReach();
        // (one with arguments too, its arguments put in: $\shown{a}$ with \def\shown#1{#1_{\the\n}})
        const expand = (t) => {
          for (let k = 0; k < 8; k++) {
            let next = '';
            let last = 0;
            const re = /\\([A-Za-z@]+)(?![A-Za-z@])|\\./g;
            for (let x; (x = re.exec(t));) {
              const n = x[1];
              const mac = n && this.macros[n];
              if (!mac || mac.delims || typeof mac.body !== 'string' || !reach.test(x[0]) || (this.registers && this.registers.has(n))) continue;
              const args = [];
              let j = re.lastIndex;
              for (let a = 0; a < (mac.nargs || 0); a++) {
                if (a === 0 && mac.def !== null && mac.def !== undefined) {
                  const o = readOpt(t, j);
                  args.push(o ? o.content : mac.def);
                  if (o) j = o.end;
                  continue;
                }
                const g = readArg(t, j);
                args.push(g.content);
                j = g.end;
              }
              next += t.slice(last, x.index) + putArgs(mac.body, args);
              last = re.lastIndex = j;
            }
            next += t.slice(last);
            if (next === t) break;
            t = next;
          }
          return t;
        };
        const isReg = (n) => this.registers && this.registers.has(n);
        const name = '\\\\([A-Za-z@]+)(?![A-Za-z@])';
        // (a numbered register too: by\count254, by\the\count254)
        const operand = `[-+\\s]*(?:\\d+|(?:\\\\(?:the|number)\\s*)?\\\\count\\s*\\d+|\\\\(?:the|number)\\s*\\\\[A-Za-z@]+(?![A-Za-z@])|\\\\[A-Za-z@]+(?![A-Za-z@]))`;
        // (a read first: \the\n is not an assignment to \the)
        const step = new RegExp(`\\\\(?:the|number)\\s*${name}|(\\\\global\\s*)?(?:\\\\(?:advance|multiply|divide)\\s*${name}\\s*(?:by)?|${name}\\s*=?)(${operand})(\\s*\\\\relax(?![A-Za-z@]))?`, 'g');
        // (a formula is a group, and so is each {…} in it: \tag{…$ {\n=7}\the\n$} reads 2)
        const formula = (m) => {
          const depth = this.openCountFrame();
          try {
            // (conditionals are decided as they are reached, so a skipped branch neither
            // assigns nor reads: $\iffalse\n=7\fi\the\n$; \ifmmode is true here)
            const src = expand(m);
            // (\let in it names a register for the rest of the formula: $\let\saved\n\the\saved$,
            // or stops a name being one: $\let\n\relax$), up to the end of its group
            let local = new Map();
            const scopes = [];
            const regOf = (n) => (local.has(n) ? local.get(n) : isReg(n) ? n : null);
            // (a conditional's test sees them too: $\let\saved\n\ifnum\saved>1 …$; the names
            // are copies here, see above)
            const withLocal = (fn) => {
              const names = this.registers;
              const aliases = this.registerAliases;
              this.registers = new Set(names || []);
              this.registerAliases = new Map(aliases || []);
              for (const [a, b] of local) {
                if (b) { this.registers.add(a); this.registerAliases.set(a, this.regName(b)); } else this.registers.delete(a);
              }
              try { return fn(); } finally { this.registers = names; this.registerAliases = aliases; }
            };
            const scan = new RegExp(`(?:\\\\global\\s*)?(?:\\\\(?:advance|multiply|divide)\\s*\\\\count\\s*\\d+\\s*(?:by)?|\\\\count\\s*\\d+\\s*=?)(?:${operand})(?:\\s*\\\\relax(?![A-Za-z@]))?|\\\\(?:the|number)\\s*\\\\count\\s*\\d+|\\\\(?:begin|end)group(?![A-Za-z@])|\\\\let\\s*\\\\[A-Za-z@]+\\s*=?\\s*\\\\[A-Za-z@]+(?![A-Za-z@])|\\\\(if[A-Za-z@]*|else|or|fi)(?![A-Za-z@])|\\\\[{}]|[{}]|${step.source}`, 'g');
            let out = '';
            let last = 0;
            let open = 0;
            const jump = (j) => { last = scan.lastIndex = j; };
            for (let x; (x = scan.exec(src));) {
              const [t, cond, read, global, op, reg] = x;
              out += src.slice(last, x.index);
              last = scan.lastIndex;
              // (\the\count255 reads the numbered register; \begingroup … \endgroup is a group
              // as {…} is)
              // (and an assignment to one is done on the copies and left out:
              // $\global\count255=8\relax\the\count255$)
              // (\advance\count255 by2 and the like too)
              const setting = /^(?:\\global\s*)?(?:\\(advance|multiply|divide)\s*)?\\count\s*(\d+)\s*(?:by|=)?/.exec(t);
              if (setting) {
                const v = this.countNumber(t, setting[0].length);
                const was = (this.counts || {})[setting[2]] || 0;
                const op = setting[1];
                // (local to its group, as in the drawing: $ {\advance\count255 by2}\the\count255$)
                if (v) { this.setRegister('c:' + setting[2], op === 'advance' ? was + v.value : op === 'multiply' ? was * v.value : op === 'divide' ? (v.value ? Math.trunc(was / v.value) : was) : v.value, /^\\global/.test(t)); continue; }
              }
              const numbered = /^\\(?:the|number)\s*\\count\s*(\d+)$/.exec(t);
              if (numbered) { out += String((this.counts || {})[numbered[1]] || 0); continue; }
              if (t === '\\begingroup') { this.openCountFrame(); scopes.push(local); local = new Map(local); out += t; continue; }
              if (t === '\\endgroup') { if (this.countFrames.length > depth + 1) this.closeCountFrame(); if (scopes.length) local = scopes.pop(); out += t; continue; }
              if (/^\\let(?![A-Za-z@])/.test(t)) {
                const [, a, b] = /^\\let\s*\\([A-Za-z@]+)\s*=?\s*\\([A-Za-z@]+)/.exec(t);
                if (regOf(b) || regOf(a)) local.set(a, regOf(b));
                else out += t;
                continue;
              }
              if (cond !== undefined) {
                if (cond === 'fi' && open) open--;
                else if ((cond === 'else' || cond === 'or') && open) {
                  open--;
                  const s = skipConditional(src, last, false, this.isCond);
                  jump(s ? s.end : src.length);
                } else if (/^if/.test(cond) && this.isCond(cond)) {
                  const j = cond === 'ifmmode' ? last : withLocal(() => this.conditional(cond, src, last));
                  if (src.slice(j - 3, j) !== '\\fi') open++;
                  jump(j);
                } else out += t;
                continue;
              }
              if (t === '{') { this.openCountFrame(); scopes.push(local); local = new Map(local); out += t; continue; }
              if (t === '}') { if (this.countFrames.length > depth + 1) this.closeCountFrame(); if (scopes.length) local = scopes.pop(); out += t; continue; }
              if (t[0] === '\\' && (t[1] === '{' || t[1] === '}') && t.length === 2) { out += t; continue; }
              if (read !== undefined) { out += regOf(read) ? String((this.counts || {})[this.regName(regOf(read))] || 0) : t; continue; }
              // (a command that is no register is only itself: $\alpha\the\n$ still reads \n)
              if (!regOf(op || reg)) {
                if (reg !== undefined && op === undefined && !global) { out += '\\' + reg; jump(x.index + 1 + reg.length); continue; }
                out += t;
                continue;
              }
              // (an alias's assignment is its register's; a read in the operand likewise)
              this.flow(t.replace(/\\([A-Za-z@]+)(?![A-Za-z@])/g, (w, n) => (local.has(n) && local.get(n) ? '\\' + local.get(n) : w)), true);
            }
            return out + src.slice(last);
          } finally {
            while (this.countFrames.length > depth) this.closeCountFrame();
          }
        };
        let out = '';
        let at = 0;
        // ($…$, \(…\) and \ensuremath{…})
        const maths = /\$[^$]*\$|\\\([\s\S]*?\\\)|\\ensuremath\s*(?=\{)/g;
        const parts = [];
        for (let m; (m = maths.exec(tex));) {
          let end = m.index + m[0].length;
          if (m[0][1] === 'e') end = readGroup(tex, end).end;
          parts.push({ text: tex.slice(at, m.index) }, { math: tex.slice(m.index, end) });
          at = maths.lastIndex = end;
        }
        parts.push({ text: tex.slice(at) });
        // a text group around a formula ({\n=7 $\the\n$}\the\n) is one group: its braces,
        // which open in one piece of text and close in another, are a register group here
        const across = parts.map(() => new Set());
        const stack = [];
        parts.forEach((p, k) => {
          for (let i = 0; p.text !== undefined && i < p.text.length; i++) {
            const c = p.text[i];
            if (c === '\\') i++;
            else if (c === '{') stack.push([k, i]);
            else if (c === '}' && stack.length) {
              const [ok, oi] = stack.pop();
              if (ok !== k) { across[ok].add(oi); across[k].add(i); }
            }
          }
        });
        let spanning = 0;
        parts.forEach((p, k) => {
          if (p.math !== undefined) { out += formula(p.math); return; }
          let from = 0;
          for (const i of [...across[k]].sort((a, b) => a - b)) {
            out += stripTags(this.flow(p.text.slice(from, i), true));
            if (p.text[i] === '{') { this.openCountFrame(); spanning++; } else if (spanning) { this.closeCountFrame(); spanning--; }
            from = i + 1;
          }
          out += stripTags(this.flow(p.text.slice(from), true));
        });
        return out.trim();
      } finally {
        Object.assign(this, { counts: saved.counts, boxes: saved.boxes, countFrames: saved.frames, countGlobalNext: saved.global, _katexMacros: saved.katex, macros: saved.macros, registers: saved.registers, registerAliases: saved.aliases, flags: saved.flags });
      }
    }

    /** The numbers of equations tagged \tag{\the\EqNo}, once their formula is drawn. */
    resolveRegisterTags() {
      for (const r of this.registerTags.splice(0)) {
        // the values where its row's tag was drawn (rows of one display are drawn together)
        const seen = (this.tagValues && this.tagValues.get(r.mark)) || {};
        if (this.tagValues) this.tagValues.delete(r.mark);
        const num = this.registerValues(r.tex, seen.values, seen.binds);
        for (const key of [...r.keys, ...r.pending]) {
          const info = this.labels[key.trim()];
          if (info && info.kind === 'equation' && !info.outer) Object.assign(info, { num, name: num });
        }
      }
    }

    /** A register's own name, for one \let gave another (\let\saved\n: n). */
    regName(n) {
      return (this.registerAliases && this.registerAliases.get(n)) || n;
    }

    /** Was the assignment being read prefixed with \global? (and forget it) */
    takeGlobal() {
      const g = !!this.countGlobalNext;
      this.countGlobalNext = false;
      return g;
    }

    /**
     * A register's new value. Local: the group being read (countGroup) puts the old
     * value back at its end. Global: kept through the end of every group.
     */
    setCount(n, v, global) {
      n = this.regName(n);
      this.setRegister('c:' + n, v, global);
    }

    setBox(n, content, global) {
      this.setRegister('b:' + n, content, !!global);
    }

    /**
     * Boxes saved in text, for \box and \copy in formulas (MATH_MACROS['\\setbox'] keeps
     * the same shape): \box there empties the text box too. A formula gets the box as it
     * was typeset when it was set (a marker swapped for its HTML, see boxMarker), so
     * nothing in it is run again.
     */
    textBoxes() {
      const out = {};
      for (const [n, content] of Object.entries(this.boxes)) {
        if (content == null) continue;
        const renderer = this;
        out['\\texglassBox@' + n] = {
          tokens: [],
          numArgs: 0,
          get texglassBox() { return renderer.boxes[n] == null ? undefined : renderer.boxMarker(renderer.boxes[n].html); },
          set texglassBox(v) { if (v === undefined) renderer.voidBox(n); },
        };
      }
      return out;
    }

    /**
     * \box N used: the register is void from here on, at the level it was set — as in
     * TeX nothing is saved for the group being read, so its end does not bring the box back.
     */
    voidBox(n) {
      if (this.boxes) this.boxes[n] = null;
    }

    setRegister(slot, v, global) {
      const store = slot[0] === 'c' ? this.counts || (this.counts = {}) : this.boxes || (this.boxes = {});
      const key = slot.slice(2);
      const frames = this.countFrames || [];
      const now = () => (Object.prototype.hasOwnProperty.call(store, key) ? store[key] : undefined);
      if (global) {
        // as TeX: a groups' saved value gives way to the global one, which stays at their
        // end whatever happens to it later (\global\setbox0 … \box0 leaves it void)
        for (const f of frames) if (f.has(slot)) f.set(slot, KEEP);
      } else if (frames.length && (!frames[frames.length - 1].has(slot) || frames[frames.length - 1].get(slot) === KEEP)) {
        // (a local one after it saves the global value again)
        frames[frames.length - 1].set(slot, now());
      }
      if (v === undefined) delete store[key];
      else store[key] = v;
    }

    /** The registers, boxes, open groups and tag values now, for restoreRegisterState. */
    registerState() {
      return {
        counts: this.counts ? Object.assign({}, this.counts) : null,
        boxes: this.boxes ? Object.assign({}, this.boxes) : null,
        frames: this.countFrames ? this.countFrames.map((f) => Object.assign(new Map(f), { semi: f.semi })) : null,
        tags: this.tagValues ? new Map(this.tagValues) : null,
        leftTags: leftTagsSeen,
      };
    }

    /**
     * Put back a registerState, in place (countMacros and textBoxes hold on to the
     * same objects): to draw a formula again as if its first try never ran.
     */
    restoreRegisterState(state) {
      const put = (store, saved) => {
        if (!store) return;
        for (const name of Object.keys(store)) delete store[name];
        if (saved) Object.assign(store, saved);
      };
      put(this.counts, state.counts);
      put(this.boxes, state.boxes);
      if (this.countFrames) {
        this.countFrames.length = 0;
        for (const f of state.frames || []) this.countFrames.push(Object.assign(new Map(f), { semi: f.semi }));
      }
      if (this.tagValues) {
        this.tagValues.clear();
        for (const [mark, v] of state.tags || []) this.tagValues.set(mark, v);
      }
      leftTagsSeen = state.leftTags;
    }

    /** Run fn as a TeX group: register assignments made in it that were not \global end with it. */
    countGroup(fn) {
      const depth = this.openCountFrame();
      try {
        return fn();
      } finally {
        // (a \begingroup left open inside ends here too)
        while (this.countFrames.length > depth) this.closeCountFrame();
      }
    }

    /** Start a group (semi: \begingroup, which only \endgroup ends); the depth before it. */
    openCountFrame(semi) {
      const frames = this.countFrames || (this.countFrames = []);
      frames.push(Object.assign(new Map(), { semi: !!semi }));
      return frames.length - 1;
    }

    closeCountFrame() {
      for (const [slot, old] of this.countFrames.pop()) {
        if (old === KEEP) continue;
        const store = slot[0] === 'c' ? this.counts : this.boxes;
        if (old === undefined) delete store[slot.slice(2)];
        else store[slot.slice(2)] = old;
      }
    }

    /**
     * The number a count assignment reads at i (\EqNo=-3, \advance\EqNo by \SecNo):
     * optional =, signs, then digits, one of the paper's registers or \count N, \the or
     * \number of one, or \z@ … \m@ne.
     * { value, end } or null.
     */
    countNumber(src, i) {
      const head = /^\s*=?\s*((?:[+-]\s*)*)/.exec(src.slice(i));
      const sign = (head[1].match(/-/g) || []).length % 2 ? -1 : 1;
      const j = i + head[0].length;
      const d = /^(\d+) ?/.exec(src.slice(j, j + 20));
      if (d) return { value: sign * parseInt(d[1], 10), end: j + d[0].length };
      const t = readToken(src, j);
      if (t.tok === '\\the' || t.tok === '\\number') {
        const v = this.countNumber(src, t.end);
        return v && { value: sign * v.value, end: v.end };
      }
      const CONSTANTS = { '\\z@': 0, '\\@ne': 1, '\\tw@': 2, '\\thr@@': 3, '\\m@ne': -1 };
      if (Object.prototype.hasOwnProperty.call(CONSTANTS, t.tok)) return { value: sign * CONSTANTS[t.tok], end: t.end + /^[ \t]*/.exec(src.slice(t.end, t.end + 40))[0].length };
      if (t.tok === '\\count') {
        const n = /^(\d+) ?/.exec(src.slice(t.end, t.end + 20));
        if (n) return { value: sign * ((this.counts || {})[n[1]] || 0), end: t.end + n[0].length };
      }
      // (spaces after a control word are not text)
      const past = (k) => k + /^[ \t]*/.exec(src.slice(k, k + 40))[0].length;
      // a macro of the paper's that gives the number (\def\step{3}: \advance\n by\step)
      const mac = /^\\[A-Za-z@]+$/.test(t.tok) && this.macros[t.tok.slice(1)];
      if (mac && !mac.nargs && !mac.delims && typeof mac.body === 'string' && (this.countDepth || 0) < 8) {
        this.countDepth = (this.countDepth || 0) + 1;
        try {
          const body = mac.body.trim();
          const v = this.countNumber(body, 0);
          if (v && body.slice(v.end).trim() === '') return { value: sign * v.value, end: past(t.end) };
        } finally {
          this.countDepth--;
        }
      }
      if (this.registers && this.registers.has(t.tok.slice(1))) return { value: sign * (this.counts[this.regName(t.tok.slice(1))] || 0), end: past(t.end) };
      return null;
    }

    // --- KaTeX macros for formulas: the paper's definitions, packages, probes -----

    katexMacros(tex) {
      if (!this._katexMacros) {
        const m = Object.assign({}, MATH_MACROS, CONDITIONAL_MACROS, countMacros(this.counts || (this.counts = {}), this.registers ? [...this.registers] : [], (n, v) => this.setRegister('c:' + n, v, true), (mark, values, binds) => (this.tagValues || (this.tagValues = new Map())).set(mark, { values, binds }), this.registerAliases));
        if (this.amsmidx) m['\\index'] = amsmidxIndex;
        if (this.taylorDiagrams) {
          const arrows = tikz()?.taylorMathArrows?.(this.diagramArrows) || {
            '\\rTo': ['\\rightarrow', '\\xrightarrow'],
            '\\lTo': ['\\leftarrow', '\\xleftarrow'],
          };
          for (const [name, shape] of Object.entries(arrows)) m[name] = diagramMathArrow(shape);
        }
        m['\\cite'] = (ctx) => {
          const note = optBracket(ctx);
          const postnote = optBracket(ctx);
          const cites = this.known ? this.known.cites : this.cites;
          const labels = group(ctx).split(',').map((key) => {
            const id = key.trim();
            return (cites[id] ? cites[id].label : id).replace(/([{}\\#$%&_^~])/g, '\\$1');
          });
          const citation = '[' + (note && postnote !== null ? note + ', ' : '') + labels.join(', ') + (note && postnote === null ? ', ' + note : '') + (postnote ? ', ' + postnote : '') + ']';
          return ctx.mode === 'text' ? citation : '\\text{' + citation + '}';
        };
        // natbib's parenthetical and textual citation forms in a formula
        for (const name of ['citep', 'citet']) m['\\' + name] = m['\\cite'];
        if (Object.keys(this.glossary).length) {
          const glossaryName = (ctx, addOnly) => {
            optStar(ctx);
            optBracket(ctx);
            const key = group(ctx).trim();
            const label = this.glossary[key];
            if (label === undefined) {
              const safe = key.replace(/([{}\\#$%&_^~])/g, '\\$1');
              // Use the same red command marker as an undefined KaTeX
              // macro so unresolved entries remain visible to the dashboard.
              const command = addOnly ? 'glsadd' : 'gls';
              const missing = `\\textcolor{#cc0000}{\\text{\\textbackslash ${command}}}\\text{[unknown entry: ${safe}]}`;
              return ctx.mode === 'text' ? '$' + missing + '$' : missing;
            }
            // Indexing a glossary entry does not typeset anything in LaTeX.
            if (addOnly) return '';
            if (ctx.mode === 'text') return label;
            // Don't force an explicitly mathematical name into a text box:
            // keep its math style (for example in a subscript).
            const at = /^\\ensuremath\s*\{/.exec(label);
            if (at && readGroup(label, at[0].length - 1).end === label.length) return label;
            return `\\text{${label}}`;
          };
          m['\\gls'] = (ctx) => glossaryName(ctx, false);
          m['\\glsadd'] = (ctx) => glossaryName(ctx, true);
        }
        if (this.acronyms) {
          for (const name of ACRONYM_COMMANDS) {
            m['\\' + name] = (ctx) => {
              optStar(ctx);
              const text = acronymText(this.acronyms, name, group(ctx).trim());
              return ctx.mode === 'text' ? text : `\\text{${text}}`;
            };
          }
        }
        for (const cs of ['iftoggle', 'nottoggle']) {
          m['\\' + cs] = (ctx) => {
            const [name, yes, no] = ctx.consumeArgs(3);
            const on = !!(this.toggles && this.toggles[tokText(name).trim()]) === (cs === 'iftoggle');
            return { tokens: on ? yes : no, numArgs: 0 };
          };
        }
        // figures in a formula, also from a macro: drawn after KaTeX (see mathImage). These and
        // the references below come before the paper's macros, which may define them itself.
        m['\\includegraphics'] = (ctx) => {
          optStar(ctx);
          const opts = optBracket(ctx);
          return this.mathImage(opts, group(ctx).trim());
        };
        // plain TeX's epsf (\epsfxsize=3cm \epsfbox{f.eps}) and psfig/epsfig (\psfig{figure=f.ps,width=3cm})
        // (a size set in the formula is KaTeX's, ending with its group and with the formula;
        // a figure there uses it up, for the rest of the formula and after it, as epsf does)
        for (const cmd of ['epsfbox', 'epsffile']) {
          m['\\' + cmd] = (ctx) => {
            optBracket(ctx);
            const file = group(ctx).trim();
            return this.mathImage(this.epsfOptions(ctx), file);
          };
        }
        for (const cmd of ['psfig', 'epsfig']) {
          m['\\' + cmd] = (ctx) => {
            const fig = psfigKeys(group(ctx));
            return this.mathImage(fig.opts, fig.file);
          };
        }
        // (\global\epsfxsize: in the whole formula, and in the text after it)
        m['\\texglass@epsfglobal'] = () => {
          this.epsfGlobalNext = true;
          return '';
        };
        for (const cmd of ['epsfxsize', 'epsfysize']) {
          m['\\' + cmd] = Object.assign((ctx) => {
            const global = !!this.epsfGlobalNext;
            this.epsfGlobalNext = false;
            const size = katexLengthText(ctx);
            if (size === null) return '';
            ctx.macros.set(EPSF_MATH + cmd, epsfSize(size) || 'none', global);
            if (global) this.setEpsfSize(cmd, size, true);
            return '';
          }, { texglassEpsf: true });
        }
        // \eqref and \ref that reach KaTeX through a macro (\def\eq#1{\eqref{#1}}): the number as text
        for (const cmd of ['ref', 'eqref']) {
          m['\\' + cmd] = (ctx) => {
            const key = group(ctx).trim();
            const info = this.lookup(key);
            if (!info && this.mathRefMissing) this.mathRefMissing.add(key);
            const math = listRefMath(info);
            if (math != null) {
              const body = cmd === 'eqref' ? '(' + math + ')' : math;
              return ctx.mode === 'text' ? '$' + body + '$' : '{' + body + '}';
            }
            let num = !info ? '??' : info.refTex == null ? info.num : listRefText(this.listRefHtml(info.refTex));
            if (cmd === 'eqref') num = `(${num})`;
            num = String(num).replace(/([{}\\#$%&_^~])/g, '\\$1');
            return ctx.mode === 'text' ? num : `\\text{${num}}`;
          };
        }
        // \theclaim and other counters in a formula (\newcommand{\qedc}{\qed~Claim~\theclaim}): the number now
        for (const name in this.counters) {
          m['\\the' + name] = (ctx) => {
            const num = this.fmt(name).replace(/([{}\\#$%&_^~])/g, '\\$1');
            return ctx.mode === 'text' ? num : `\\text{${num}}`;
          };
        }
        for (const [flag, value] of this.flags) {
          m['\\' + flag] = value ? '\\iftrue' : '\\iffalse';
          m['\\' + flag.slice(2) + 'true'] = '';
          m['\\' + flag.slice(2) + 'false'] = '';
        }
        const lowLevel = new Map();
        const isLowLevel = (name, depth) => {
          if (lowLevel.has(name)) return lowLevel.get(name);
          lowLevel.set(name, false);
          const mac = this.macros[name];
          let v = !!mac && LOW_LEVEL.test(mac.body);
          if (mac && !v && depth < 6) {
            for (const r of mac.body.matchAll(/\\([A-Za-z@]+)/g)) if (r[1] !== name && isLowLevel(r[1], depth + 1)) { v = true; break; }
          }
          lowLevel.set(name, v);
          return v;
        };
        // macros made only of category-code changes and other settings for
        // verbatim text (\catcode`\^^M=\active\let^^M=\par, \ttfamily, …), maybe
        // through other such macros: they draw nothing in a formula
        const setupOnly = new Map(); // name -> { pure: only settings, cat: changes catcodes }
        const setupOf = (name, depth) => {
          if (setupOnly.has(name)) return setupOnly.get(name);
          const v = { pure: false, cat: false };
          setupOnly.set(name, v);
          const mac = this.macros[name];
          if (!mac || mac.nargs || mac.delims || depth > 6) return v;
          v.cat = /\\catcode(?![A-Za-z@])/.test(mac.body);
          let rest = mac.body
            .replace(/\\catcode\s*`\s*(?:\\\^\^.|\^\^.|\\.|.)\s*=?\s*(?:\d+|\\active|\\other)/g, '')
            .replace(/\\let\s*(?:\^\^.|\\[A-Za-z@]+|\\.|.)\s*=?\s*(?:\\[A-Za-z@]+|\\.|.)/g, '')
            .replace(/\\@makeother\s*\\./g, '')
            .replace(/\\(?:par(?:sep|indent|skip)|baselineskip|leftskip|rightskip)\s*=?\s*-?[\d.]+\s*[a-z]{2}/g, '')
            .replace(/\\def\s*\\.\s*\{(?:[^{}]|\{[^{}]*\})*\}/g, '')
            .replace(/\\(?:ttfamily|tt|frenchspacing|nonfrenchspacing|obeylines|obeyspaces|relax)(?![A-Za-z@])/g, '');
          rest = rest.replace(/\\([A-Za-z@]+)/g, (c, n) => {
            const sub = n !== name && setupOf(n, depth + 1);
            if (!sub || !sub.pure) return c;
            if (sub.cat) v.cat = true;
            return '';
          });
          v.pure = !rest.replace(/[\s{}%]/g, '');
          return v;
        };
        const isSetupOnly = (name) => { const v = setupOf(name, 0); return v.pure && v.cat; };
        // whether a command's body leads back to it through other commands of the paper
        // (not through TeX tests, which can end the loop)
        const leadsBack = (name) => {
          const seen = new Set([name]);
          const walk = (body, depth) => {
            if (depth > 6 || /\\fi(?![A-Za-z@])/.test(body)) return false;
            // only what expands right away: names inside braces may be arguments a macro drops
            let level = 0;
            const top = body.replace(/\\[{}]|[{}]|[^{}\\]+|\\[A-Za-z@]+|\\./g, (t) => { if (t === '{') { level++; return ' '; } if (t === '}') { level--; return ' '; } return level > 0 ? ' ' : t; });
            for (const r of top.matchAll(/\\([A-Za-z@]+)/g)) {
              if (r[1] === name) return depth > 0;
              if (seen.has(r[1]) || !this.macros[r[1]] || this.macros[r[1]].let) continue;
              seen.add(r[1]);
              if (walk(this.macros[r[1]].body, depth + 1)) return true;
            }
            return false;
          };
          return walk(this.macros[name].body, 0);
        };
        const keep = new Set();
        for (const name in this.macros) {
          const mac = this.macros[name];
          const target = mac.let && mac.body.slice(1);
          // (only when the new body uses the saved copy: \let\underdot\d then a new \d of its own is fine)
          if (target && this.macros[target] && !this.macros[target].let && /^[A-Za-z@]+$/.test(name) &&
            new RegExp(`\\\\${name}(?![A-Za-z@])`).test(this.macros[target].body)) keep.add(target);
          // \let\saved\degree … \let\degree\saved: copies of each other that lead
          // back to themselves mean the command's own meaning, KaTeX's
          let at = mac;
          for (let k = 0; k < 8 && at && at.let; k++) {
            const next = at.body.slice(1);
            if (next === name) { keep.add(name); break; }
            at = this.macros[next];
          }
        }
        for (const name in this.macros) {
          // KaTeX's own macros use \char (\neq does), so a paper's \char stays out of formulas
          if (name === 'char') continue;
          // package code redefines \\ for a moment (authblk's \def\\{, \ignorespaces} in a
          // group); a formula's rows always end with the real one
          if (name === '\\') continue;
          // \begin and \end made by package code that builds environment names
          // (\def\csname end#2\endcsname) are never the paper's own
          if (name === 'begin' || name === 'end') continue;
          let mac = this.macros[name];
          const structural = arrowOperator(mac, this.macros) || delimitedMatrix(mac, this.macros);
          if (structural) { m['\\' + name] = structural; continue; }
          // a conditional or \else redefined by package code: keep ours
          if (CONDITIONAL_MACROS['\\' + name] !== undefined) continue;
          // \let\oldcirc\circ before \renewcommand{\circ}{…\oldcirc…} would loop
          // in KaTeX, which cannot keep the old meaning apart: both are KaTeX's own \circ
          if (keep.has(name)) continue;
          // a command without arguments that uses itself (\DeclareRobustCommand\em{\@nomath\em …},
          // where TeX's tests end it) only loops in KaTeX: KaTeX's own, or none, is used
          if (!mac.nargs && !mac.delims && !mac.let && /^[A-Za-z@]+$/.test(name) && new RegExp(`\\\\${name}(?![A-Za-z@])`).test(mac.body)) continue;
          // the same through other commands of the paper (\protected\def\mathbb{\math@bb} after
          // \DeclareSymbolFontAlphabet made \math@bb a \mathbb): KaTeX's own is used
          if (!mac.nargs && !mac.delims && !mac.let && /^[A-Za-z@]+$/.test(name) && leadsBack(name)) continue;
          // a letter drawn by hand from box registers (\setbox0\hbox{\rm C}…\vrule…\box0): KaTeX has
          // no boxes to measure, so the blackboard letter it stands for
          const letter = !mac.nargs && !mac.delims && handDrawnLetter(mac.body);
          if (letter) { m['\\' + name] = letter; continue; }
          // the TeX FAQ's average integral, \def\XXint#1#2#3{{\setbox0=\hbox{$#1{#2#3}{\int}$}
          // \vcenter{\hbox{$#2#3$}}\kern-.5\wd0}} used by \Xint- before \!\int: the
          // dash or = laid over the integral sign that follows
          if (mac.nargs === 3 && /\\setbox\s*0\s*=?\s*\\hbox\s*\{\s*\$\s*#1\s*\{#2#3\}\s*\{?\s*\\int/.test(mac.body) && /\\kern\s*-[\d.]+\s*\\wd\s*0/.test(mac.body)) {
            m['\\' + name] = (ctx) => {
              const [outer, style, sign] = ctx.consumeArgs(3).map(tokText);
              const kern = /display/.test(outer) ? 7 : /scriptscript/.test(outer) ? 2.5 : /script/.test(outer) ? 3 : 4.5;
              return `\\mathrlap{\\mkern${kern}mu\\vcenter{\\hbox{$${style}{${sign}}$}}}`;
            };
            continue;
          }
          // a macro that changes category codes (\catcode`\^^M=\active…, set up for
          // verbatim code) draws nothing in a formula
          if (isSetupOnly(name)) { m['\\' + name] = ''; continue; }
          // a test of whether the argument is empty (\def\ifempty#1{\ifx\@empty#1\@empty
          // \expandafter\@firstoftwo\else…\fi}, or with \@car#1@\@nil, \relax#1\relax or
          // \detokenize): KaTeX has no \ifx, so the branch is picked here
          const emptyTest = mac.nargs === 1 && !mac.delims && /^\s*(?:\\expandafter\s*)?\\ifx?\s*(?:\\@empty\s*#1\s*\\@empty|\\relax\s*#1\s*\\relax|\\relax\s*\\detokenize\s*\{#1\}\s*\\relax|\\@car\s*#1\s*@\s*\\@nil\s*@\s*\\@empty)([^]*?)\\else(?![A-Za-z@])([^]*?)\\fi\s*$/.exec(mac.body);
          if (emptyTest) {
            const branch = (b) => b.replace(/\\expandafter(?![A-Za-z@])\s*/g, '').trim();
            m['\\' + name] = (ctx) => (group(ctx).trim() ? branch(emptyTest[2]) : branch(emptyTest[1]));
            continue;
          }
          // a test of the paper's own that it never made with \newif: false (not
          // etoolbox's \ifdef{…}{…}{…} and the like, which have no \fi)
          if (/\\fi(?![A-Za-z@])/.test(mac.body)) for (const r of mac.body.matchAll(/\\(if[A-Za-z@]*)/g)) {
            if (!m['\\' + r[1]] && !this.macros[r[1]] && !/^if(f|thenelse)$/.test(r[1]) && !this.flags.has(r[1]) && !PRIMITIVE_IFS.has(r[1])) m['\\' + r[1]] = '\\iffalse';
          }
          // \newcommand{\bk}[1]{\left\llbracket#1\right\rrbracket}: KaTeX expands the
          // body itself, so size double brackets and angles in it here. KaTeX
          // also reads a space from the body between a command and its argument
          // ({…}\n {…} after \mathchoice), which TeX skips.
          // the paper's environments inside it (\newcommand{\cs}[2]{\begin{stack}…}) written out too
          // A \relax that opens the body (\newcommand{\Spinc}{\relax\ifmmode…}) does nothing in
          // TeX, which skips it before a superscript's or argument's math (V^\Spinc); KaTeX would
          // take it as the superscript, so it goes.
          const body = plainTexMath(this.sizeDoubles(/\\begin/.test(mac.body) ? arraySpecs(this.mathEnvs(/\\begin\s*\{(?:tabular|minipage)\}/.test(mac.body) ? textEnvsInMath(mac.body) : mac.body)) : mac.body).replace(/\}\s+(?=\{)/g, '}'), false, this.macros)
            .replace(/^\s*\\relax(?![A-Za-z@])\s*/, '');
          if (body !== mac.body) mac = Object.assign({}, mac, { body });
          // A zero array stretch is used to pack figure tables tightly. TeX
          // allows this; KaTeX rejects exactly zero for every array. A tiny
          // positive multiplier leaves the row sized by its contents.
          const zeroStretch = name === 'arraystretch' && !mac.nargs && !mac.delims
            && /^\s*\+?(?:0+(?:\.0*)?|\.0+)\s*$/.test(mac.body);
          const own = zeroStretch ? '0.000001'
            : mac.xparse ? xparseMathMacro(mac)
            : mac.nargs || mac.delims || mac.body.includes('$') ? userMathMacro(mac)
            // an array made by a macro used in a text box (\tag{\asterism}, the array a
            // tabular became): maths there
            : /\\begin\s*\{(?:array|[pbvBV]?matrix|smallmatrix|aligned|gathered|cases)\}/.test(mac.body) ? ((b) => (ctx) => (ctx.mode === 'text' ? `$${b}$` : b))(mac.body)
            : mac.body;
          const low = isLowLevel(name, 0);
          if (low && name === 'infer' && this.macros['@infer']) m['\\infer'] = (ctx) => inferenceRule(ctx, false);
          else if (name === 'inferrule' && this.macros['mpr@inferrule']) m['\\inferrule'] = (ctx) => inferenceRule(ctx, true);
          else m['\\' + name] = low ? lowLevelMacro('\\' + name, own) : own;
        }
        // proof.sty loaded from TeX's own library (not shipped with the paper): \infer as it draws it
        if (this.proofSty && !this.macros.infer) m['\\infer'] = (ctx) => inferenceRule(ctx, false);
        // Frank Pfenning's macros for proof trees build rules from box registers and \halign,
        // which KaTeX has not got: \inrulean{premises}{conclusion}{label} is a fraction with the
        // label beside it, \inrulegap a gap with a label, \vcalignhbox rules side by side
        const RULE = '{\\dfrac{\\displaystyle #1}{\\displaystyle #2}\\;{\\scriptstyle #3}}';
        const TREES = {
          inrulean: [3, RULE], ginruleanl: [3, RULE], hinruleanl: [4, RULE],
          inrulegap: [3, '{\\begin{array}{c}\\displaystyle #1\\\\\\displaystyle #3\\\\\\displaystyle #2\\end{array}}'],
        };
        for (const [name, [nargs, body]] of Object.entries(TREES)) {
          if (this.macros[name] && isLowLevel(name, 0)) m['\\' + name] = userMathMacro({ body, nargs, def: null });
        }
        if (this.macros.vcalignhbox && /\\valign(?![A-Za-z@])/.test(this.macros.vcalignhbox.body)) {
          m['\\vcalignhbox'] = (ctx) => group(ctx).split(/\\cr(?![A-Za-z@])/).filter((t) => t.trim()).join('\\qquad ');
        }
        // a paper's own \text may be made of \mbox ({\mbox{#1}}): then \mbox is KaTeX's \textrm
        if (this.macros.text) m['\\mbox'] = '\\textrm{#1}';
        for (const name in this.paired) {
          const paired = pairedMacro(this.paired[name], this.triple);
          m['\\' + name] = (ctx) => this.sizeDoubles(paired(ctx));
        }
        for (const d of this.triple) if (!m[d]) m[d] = `{${TRIPLE_BAR}}`;
        m['\\texglassTree'] = (ctx) => {
          const name = ctx.consumeArgs(1)[0].slice().reverse().map((t) => t.text).join('').trim();
          return this.treeMarker(name);
        };
        if (this.youngtab) {
          const key = '\\texglassYoungDim';
          m[key] = String(this.youngBox ?? 1);
          m['\\Yboxdim'] = (ctx) => {
            const token = peekText(ctx);
            let length = null;
            if (token === '{') length = youngLength(group(ctx));
            else if (token.startsWith('\\')) {
              const def = this.macros[token.slice(1)];
              length = def && !def.nargs && youngLength(def.body);
              if (length) ctx.popToken();
            } else {
              let size = '';
              while (/^[.0-9]$/.test(ctx.future().text) && size.length < 12) size += ctx.popToken().text;
              ctx.consumeSpaces();
              for (let i = 0; i < 2 && /^[a-z]$/i.test(ctx.future().text); i++) size += ctx.popToken().text;
              length = youngLength(size);
            }
            if (length) { ctx.macros.set(key, String(length.em)); return ''; }
            return '\\text{[unsupported Young diagram size]}';
          };
          m['\\yng'] = (ctx) => {
            if (peekText(ctx) !== '(') return '\\text{[unsupported Young diagram]}';
            ctx.popToken();
            const rows = tokText(ctx.consumeArg([')']).tokens).trim();
            const drawing = this.youngDiagram(rows, Number(ctx.macros.get(key)));
            return drawing || '\\text{[unsupported Young diagram]}';
          };
        }
        // ytableau: \ydiagram{3,1+2}, \ytableaushort{ab,c} and \begin{ytableau} a & b \\ c \end{ytableau}
        // (written as \texglassYtableau by plainTexMath), drawn as TikZ boxes with their entries
        if (!this.macros.ydiagram) {
          const sizeKey = '\\texglassYtableauBox';
          m[sizeKey] = String(this.ytableauBox || 1.2);
          const draw = (ctx, rows) => this.youngTableau(rows, Number(ctx.macros.get(sizeKey))) || '\\text{[unsupported Young tableau]}';
          m['\\ytableausetup'] = (ctx) => {
            const opts = group(ctx);
            const box = /(?:^|,)\s*boxsize\s*=\s*([\d.]+)\s*(em|pt|ex)/.exec(opts);
            if (/(?:^|,)\s*smalltableaux/.test(opts)) ctx.macros.set(sizeKey, '0.6', true);
            else if (/(?:^|,)\s*(?:nosmalltableaux|boxsize\s*=\s*normal)/.test(opts)) ctx.macros.set(sizeKey, '1.2', true);
            else if (box) ctx.macros.set(sizeKey, String(parseFloat(box[1]) * (box[2] === 'pt' ? 0.1 : box[2] === 'ex' ? 0.43 : 1)), true);
            return '';
          };
          m['\\ydiagram'] = (ctx) => {
            optBracket(ctx);
            const spec = group(ctx);
            return draw(ctx, spec.split(',').map((part) => {
              const r = /^\s*(?:(\d+)\s*\+\s*)?(\d+)\s*$/.exec(part);
              return r ? Array(Number(r[1] || 0)).fill(null).concat(Array(Number(r[2])).fill('')) : [];
            }));
          };
          m['\\ytableaushort'] = (ctx) => {
            const prefix = optBracket(ctx) || '';
            return draw(ctx, splitTop(group(ctx), (t, k) => (t[k] === ',' ? 1 : 0)).map((row) => ytableauCells(row, prefix)));
          };
          m['\\texglassYtableau'] = (ctx) => draw(ctx, splitTop(group(ctx), rowSep)
            .map((row) => splitTop(row, cellSep).map((c) => (/^\s*\\none\s*$/.test(c) ? null : c.replace(/^\s*\*\([^)]*\)/, '').trim()))));
        }
        // Glenn Tesler's tabmac.sty (shipped with the paper): \tableau[opts]{a,b|c} as a Young
        // tableau, ~ / \sk / \bl cells without a box; Ferrers diagrams and special cells left as source
        if (this.macros.tableau && /tb@/.test(this.macros.tableau.body || '')) {
          m['\\tableau'] = (ctx) => {
            const star = optStar(ctx);
            const opts = optBracket(ctx) || '';
            const body = group(ctx);
            const unsupported = `\\text{[tableau: \\texttt{${body.replace(/[\\{}#$%&_^~]/g, (c) => `\\char${c.charCodeAt(0)}`)}}]}`;
            if (/F/.test(opts) || /\\(?:overlay|tf|fl|arrow|bullet)(?![A-Za-z])|[@*]/.test(body)) return unsupported;
            const rows = splitTop(body, (t, k) => (!star && t[k] === '|' ? 1 : rowSep(t, k)));
            if (rows.length > 1 && !rows[rows.length - 1].trim()) rows.pop();
            const cells = rows.map((r) => splitTop(r, (t, k) => (!star && t[k] === ',' ? 1 : cellSep(t, k)))
              .map((c) => (/^\s*(?:~|\\sk|\\bl)\s*$/.test(c) ? null : c.trim())));
            const side = /s/.test(opts) ? 0.9 : /l/.test(opts) ? 1.8 : 1.2;
            return this.youngTableau(cells, side) || unsupported;
          };
        }
        if (this.siunitxQty && !this.macros.qty) m['\\qty'] = MATH_MACROS['\\SI'];
        // KaTeX's own (undefined) \tikz, for pictures drawn no other way
        m['\\texglassTikzRaw'] = () => ({ tokens: [{ text: '\\tikz', noexpand: true }], numArgs: 0 });
        m['\\texglassInlineTikz'] = this.macros.tikz ? '\\tikz' : (ctx) => {
          const opts = optBracket(ctx);
          let raw = optGroup(ctx);
          // \tikz[…]\draw …; without braces (\newcommand{\tk}{\tikz[baseline]} then \tk\draw …;): one statement
          if (raw === null && /^\\(?:draw|filldraw|fill|path|node)$/.test(peekText(ctx))) raw = tikzStatement(ctx);
          if (raw === null) return '\\texglassTikzRaw' + (opts === null ? '' : '[' + opts + ']');
          const fallback = '\\texglassTikzRaw' + (opts === null ? '' : '[' + opts + ']') + '{' + raw + '}';
          if (this.inPicture || this.params.size || !tikz()) return fallback;
          // Inline math pictures: paths, nodes and coordinates (\circled{1} as
          // \tikz[baseline=(char.base)]{\node[circle,draw] (char) {#1};}). Styles
          // with TeX bodies and nested pictures are left unsupported rather than
          // rendered misleadingly; so is a picture TikZ support cannot fully draw.
          if (!/^\s*\\(?:draw|filldraw|fill|path|node|coordinate)(?![A-Za-z@])/.test(raw) ||
              /#|\\(?:tikz|begin|foreach|pgf[A-Za-z]*|def|newcommand|tikzset|pic)(?![A-Za-z@])/.test(raw)) return fallback;
          const options = opts?.replace(/(^|,)\s*baseline\s*(?=,|$)/g, '$1baseline=0pt');
          return this.inlineTikzMarker((options != null ? '[' + options + ']' : '') + raw) || fallback;
        };
        if (!this.macros.tikz) m['\\tikz'] = m['\\texglassInlineTikz'];
        // \newif\ifold's setters (\oldtrue, \oldfalse) in a formula, as from \def\new{\oldfalse}: they draw nothing
        for (const flag of this.flags.keys()) {
          for (const v of ['true', 'false']) if (!m['\\' + flag.slice(2) + v]) m['\\' + flag.slice(2) + v] = '';
        }
        this._katexMacros = m;
      }
      // KaTeX only writes to the macros object for global definitions, so the
      // shared table is safe to hand over unless the formula makes one. (A copy
      // per formula costs O(macros) each time, which adds up in long papers.)
      return /\\(gdef|global|xdef)\b/.test(tex) ? Object.assign({}, this._katexMacros) : this._katexMacros;
    }

    // --- top level ---------------------------------------------------------

    /**
     * Definitions that come from packages the preamble loads: acronym's \ac{key}
     * (short form or key, in text and formulas) and complexity's classes and
     * functions (\P, \NP, \SPACE …), which a paper can redefine.
     */
    packageDefs(src, pre) {
      const loads = (name) => new RegExp(String.raw`\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\]\s*)?\{(?:[^{}]*,)?\s*${name}\s*(?:,[^{}]*)?\}`).test(pre);
      this.acronyms = loads('acronym') ? scanAcronyms(src) : null;
      this.toggles = Object.create(null);
      if (loads('complexity')) this.flow(COMPLEXITY_DEFS, false);
      if (loads('tipa')) this.flow(TIPA_DEFS, false);
    }

    setPreamble(pre) {
      this.preamble = pre;
      // proof.sty's \infer (also for redraws and snippets, see renderLive/renderSnippets)
      this.proofSty = /\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\]\s*)?\{(?:[^{}]*,)?\s*proof\s*(?:,[^{}]*)?\}/.test(pre);
      // natbib set to numbers (\usepackage[numbers]{natbib}, \setcitestyle{numbers}, or a class
      // that loads it so, as elsarticle does unless told authoryear): bracketed labels, not names
      const cls = /\\documentclass\s*(?:\[([^\]]*)\])?\s*\{\s*([^{}]*?)\s*\}/.exec(pre);
      this.natbibNumbers = /\\(?:usepackage|RequirePackage)\s*\[[^\]]*\b(?:numbers|super)\b[^\]]*\]\s*\{[^{}]*\bnatbib\b/.test(pre) ||
        /\\setcitestyle\s*\{[^{}]*\b(?:numbers|super)\b/.test(pre) ||
        !!(cls && (/\b(?:numbers|super)\b/.test(cls[1] || '') || /^revtex/.test(cls[2]) || (cls[2] === 'elsarticle' && !/\bauthoryear\b/.test(cls[1] || ''))));
      // natbib loaded, by the paper or by its class: its \bibitem[Jones et al.(2019)…] labels give names and years
      this.natbib = /\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\]\s*)?\{[^{}]*\bnatbib\b/.test(pre) ||
        !!(cls && /^(?:revtex[\w-]*|elsarticle|aa|mnras|agujournal\w*|jss|copernicus|cas-sc|cas-dc)$/.test(cls[2])) ||
        // biblatex's author-year styles cite the same way (\textcite, \parencite)
        /\\usepackage\s*\[[^\]]*\b(?:bib)?style\s*=\s*(?:authoryear|apa)[^\]]*\]\s*\{\s*biblatex\s*\}/.test(pre);
      this.enumShortLabels = /\\(?:usepackage|RequirePackage)\s*\[[^\]]*\bshortlabels\b[^\]]*\]\s*\{[^{}]*\benumitem\b[^{}]*\}/.test(pre);
      this.taylorDiagrams = /\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\]\s*)?\{(?:[^{}]*,)?\s*diagrams\s*(?:,[^{}]*)?\}|\\input(?:\s*\{\s*(?:\.\/)*diagrams(?:\.tex)?\s*\}|\s+(?:\.\/)*diagrams(?:\.tex)?(?=\s|$))/.test(pre);
    }

    run(src) {
      let pre = '';
      let body = src;
      let bodyStart = 0;
      const begin = documentMark(src, 'begin');
      if (begin) {
        pre = src.slice(0, begin.at);
        bodyStart = begin.at + begin.length;
        body = src.slice(bodyStart);
        const end = documentMark(body, 'end');
        if (end) body = body.slice(0, end.at);
      }
      this.setPreamble(pre);
      // AMS and REVTeX classes print the abstract under the title, even if the
      // source puts it before \maketitle.
      this.holdAbstract = /\\documentclass\s*(?:\[[^\]]*\])?\s*\{\s*(?:ams(?:art|proc)|revtex4(?:-[12])?)\s*\}/.test(pre) && /\\maketitle\b/.test(body);
      this.heldAbstract = '';
      // cleveref's capitalise option: \cref says "Lemma 2.1", as \Cref does
      this.enumitem = /\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\]\s*)?\{(?:[^{}]*,)?\s*enumitem\s*(?:,[^{}]*)?\}/.test(pre);
      this.crefCap = /\\usepackage\s*\[[^\]]*\bcapitali[sz]e\b[^\]]*\]\s*\{[^}]*\bcleveref\b[^}]*\}/.test(pre);
      this.startParams(src);
      this.ulemEmph = /\\usepackage\s*(?:\[(?![^\]]*\bnormalem\b)[^\]]*\])?\s*\{[^}]*\bulem\b[^}]*\}/.test(pre);
      this.youngtab = /\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\])?\s*\{(?:[^{}]*,)?\s*youngtab\s*(?:,[^{}]*)?\}/.test(pre);
      // amsmidx: \index{name}{entry} takes two arguments
      // siunitx v3's \qty{3}{\metre}, unless the physics package (whose \qty is a bracket) is loaded
      this.siunitxQty = /\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\]\s*)?\{(?:[^{}]*,)?\s*siunitx\s*(?:,[^{}]*)?\}/.test(pre)
        && !/\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\]\s*)?\{(?:[^{}]*,)?\s*physics\s*(?:,[^{}]*)?\}/.test(pre);
      this.amsmidx = /\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\]\s*)?\{(?:[^{}]*,)?\s*amsmidx\s*(?:,[^{}]*)?\}/.test(pre);
      // a \chapter anywhere (also in a macro of the preamble), but not in what a package does
      // only when \chapter exists: \@ifundefined{chapter}{…}{…here…}
      if (/\\chapter\b/.test(withoutChapterTests(src.replace(/(^|[^\\])%.*$/gm, '$1')))) {
        this.topLevel = 'chapter';
        this.counters.section.parent = 'chapter';
      }
      this.inPreamble = true;
      this.packageDefs(src, pre);
      this.flow(pre, false); // preamble: definitions only, output discarded
      this.inPreamble = false;
      this.defineParams();
      this.trackDepth = this.depth + 1;
      this.trackBase = bodyStart;
      this.trackText = src;
      this.blocks = null;
      let html = this.flow(body, false);
      this.trackDepth = -1;
      if (this.footnotes.length) {
        const notes =
          '<section class="footnotes"><ol>' +
          this.footnotes.map((f, k) => {
            const label = this.fnLabel(k + 1);
            const mark = label === String(k + 1) ? '' : /^\d+$/.test(label) ? ` value="${label}"` : ` class="fn-symbol" data-mark="${escapeHtml(label)}"`;
            return `<li id="fn-${k + 1}"${mark}>${f} <a class="fn-back" href="#fnref-${k + 1}">↩</a></li>`;
          }).join('') +
          '</ol></section>';
        html += '\n' + notes;
        if (this.blocks) this.blocks.push(notes);
      }
      if (this.tgPreamble && this.tgPreamble.length) {
        // texglass.sty hints from the preamble hold for the whole paper
        const marks = this.tgPreamble.join('');
        html += '\n' + marks;
        if (this.blocks) this.blocks.push(marks);
      }
      const params = this.paramMarks();
      if (params) {
        html += '\n' + params;
        if (this.blocks) this.blocks.push(params);
      }
      return html;
    }

    // --- live parameters (texglass.sty \tgparam; sliders in src/params.js) --

    /** Read every \tgparam first, so that uses before the declaration count too. */
    startParams(src) {
      this.params = /\\tgparam(?![A-Za-z@])/.test(src) ? scanParams(src) : new Map();
      this.locked = new Set(); // params set by a slider (options.params)
      this.ownParamDefs = new Set(); // params the paper defines as macros itself
      this.paramCs = new Set(); // params whose macro \name is the parameter
      if (!this.liveValues) return;
      for (const [name, v] of Object.entries(this.liveValues)) {
        if (this.params.has(name) && NUMBER_RE.test(String(v))) this.locked.add(name);
      }
    }

    /** A definition of \key that a slider's value overrides (true: leave it out). */
    lockedDef(key) {
      if (!this.params.size || !this.params.has(key)) return false;
      this.ownParamDefs.add(key);
      return this.locked.has(key);
    }

    /**
     * As texglass.sty does at \begin{document}: \name holds the start value
     * unless the paper defines \name itself (or LaTeX has it). A slider's value
     * wins over both.
     */
    defineParams() {
      for (const [name, p] of this.params) {
        const own = this.ownParamDefs.has(name) || !!this.macros[name];
        if (!own && LATEX_HAS.test(name)) continue; // \name stays LaTeX's: only \tgvalue{name} is the parameter
        this.paramCs.add(name);
        if (this.locked.has(name)) this.macros[name] = { nargs: 0, def: null, body: String(this.liveValues[name]) };
        else if (!this.macros[name]) this.macros[name] = { nargs: 0, def: null, body: p.start !== null ? p.start : p.min };
        else continue;
        this._katexMacros = null;
      }
    }

    /** The value \tgvalue{name} prints: the slider's, else the start value (else the minimum). */
    paramValue(name) {
      const p = this.params.get(name);
      if (!p) return null;
      if (this.locked.has(name)) return String(this.liveValues[name]);
      return p.start !== null ? p.start : p.min;
    }

    /** \tgvalue{name} in TeX code, replaced by the value. */
    putValues(tex) {
      if (!this.params.size || !/\\tgvalue/.test(tex)) return tex;
      return tex.replace(/\\tgvalue\s*\{\s*([A-Za-z]+)\s*\}/g, (all, n) => {
        const v = this.paramValue(n);
        return v === null ? '??' : v;
      });
    }

    /**
     * The parameters TeX code depends on: \tgvalue{name}, \name, or a macro
     * of the paper that uses one, along with the macro and arrow definitions it reaches.
     */
    paramUses(tex) {
      const params = new Set();
      const macros = [];
      const arrows = new Set();
      if (!this.params.size) return { params: [], macros, arrows };
      const seen = new Set();
      const visit = (t, depth) => {
        if (depth > 20) return;
        for (const m of t.matchAll(/\\([A-Za-z]+)(?:\s*\{\s*([A-Za-z]+)\s*\})?/g)) {
          const cs = m[1];
          if (cs === 'tgvalue') { if (m[2] && this.params.has(m[2])) params.add(m[2]); continue; }
          if (this.paramCs.has(cs)) { params.add(cs); continue; }
          if (/^[lr]/.test(cs) && this.diagramArrows?.[cs.slice(1)]) arrows.add(cs.slice(1));
          if (seen.has(cs) || !this.macros[cs] || typeof this.macros[cs].body !== 'string') continue;
          seen.add(cs);
          visit(this.macros[cs].body, depth + 1);
          macros.push(cs);
        }
      };
      visit(tex, 0);
      return { params: Array.from(params), macros, arrows };
    }

    /** The paper's definitions of the macros a live piece uses, as TeX, to render it again on its own. */
    liveDefs(names, arrows) {
      const arrowDefs = Array.from(arrows, (name) => {
        const parts = this.diagramArrows[name].map((part) => '{' + part + '}').join('');
        return '\\newarrow{' + name + '}' + parts;
      });
      const macros = names.map((n) => {
        const m = this.macros[n];
        if (!m || m.delims || m.let) return '';
        return `\\renewcommand{\\${n}}${m.nargs ? `[${m.nargs}]` : ''}${m.nargs && m.def !== null ? `[${m.def}]` : ''}{${m.body}}`;
      });
      return arrowDefs.concat(macros).filter(Boolean).join('\n');
    }

    /** The parameters, for the sliders: hidden marks at the end of the page. */
    paramMarks() {
      if (!this.params.size || this.liveOnly) return '';
      const attr = (k, v) => (v === null || v === undefined ? '' : ` data-${k}="${escapeHtml(String(v))}"`);
      const label = (p) => {
        this.inPicture++; // no live marks in a label
        try {
          if (p.label) return this.flow(p.label, true).trim();
          const tex = p.name.length === 1 ? p.name : GREEK.test(p.name) ? '\\' + p.name : `\\mathrm{${p.name}}`;
          return this.renderMath(tex, false);
        } finally {
          this.inPicture--;
        }
      };
      const marks = Array.from(this.params.values()).map((p) => {
        // where the slider starts: the start value, else what the paper's \name holds, else the minimum
        const body = this.paramCs.has(p.name) && this.macros[p.name] ? String(this.macros[p.name].body).trim() : '';
        const value = p.start !== null ? p.start : p.seen || (NUMBER_RE.test(body) ? body : p.min);
        const step = p.step || String(+niceStep(+p.max - +p.min).toPrecision(1));
        return `<span class="tg-param"${attr('name', p.name)}${attr('min', p.min)}${attr('max', p.max)}${attr('value', value)}${attr('step', step)}${attr('label', label(p))}></span>`;
      });
      return `<div class="tg-params" hidden>${marks.join('')}</div>`;
    }

    // --- the main loop -----------------------------------------------------

    /**
     * Convert LaTeX source to HTML. In block mode, blank lines make paragraphs
     * and block elements (sections, environments, display math) stand alone;
     * in inline mode everything stays on one line.
     */
    flow(src, inline) {
      if (++this.depth > 200) {
        this.depth--;
        return escapeHtml(src);
      }
      const out = [];
      let para = '';
      // Length of `para` when it last ended with a space. Checking this
      // instead of para.endsWith(' ') avoids flattening the growing string on
      // every space, which is quadratic in the length of a long paragraph.
      let spaceAt = -1;
      // With a source map, remember which part of the source made each
      // top-level block, so the viewer can edit it in place.
      const track = !inline && this.srcMap && this.depth === this.trackDepth;
      const spans = [];
      let paraStart = -1;
      const flush = (pos) => {
        const t = para.trim();
        if (t) {
          // a paragraph of nothing but texglass.sty markers is no paragraph
          out.push(inline ? para : TG_MARKERS.test(t) ? t : `<p>${t}</p>`);
          if (track) spans[out.length - 1] = [paraStart, pos];
        } else if (inline && para) out.push(para);
        para = '';
        spaceAt = -1;
        paraStart = -1;
      };
      const emit = (r, pos) => {
        if (r.parbreak) {
          if (inline) add(' ');
          else flush(pos);
        }
        if (!r.html && !r.parts) return;
        if (r.parts && !inline) {
          // blocks already carrying their source ranges (a layout-only environment)
          flush(pos);
          out.push(...r.parts);
          return;
        }
        if (r.block && !inline) {
          flush(pos);
          out.push(r.html);
          if (track) spans[out.length - 1] = [pos, r.end];
        } else add(r.html);
      };
      const add = (html) => {
        para += html;
        if (html.endsWith(' ')) spaceAt = para.length;
      };
      const space = () => {
        if (para && para.length !== spaceAt) {
          para += ' ';
          spaceAt = para.length;
        }
      };

      const n = src.length;
      let i = 0;
      while (i < n) {
        const c = src[i];
        const d = src[i + 1];
        if (track && paraStart < 0 && c !== ' ' && c !== '\n' && c !== '\t' && c !== '\r') paraStart = i;
        switch (c) {
          case '\n': {
            let j = i + 1;
            while (j < n && (src[j] === ' ' || src[j] === '\t' || src[j] === '\r')) j++;
            if (src[j] === '\n') {
              while (j < n && /\s/.test(src[j])) j++;
              emit({ parbreak: true }, i);
            } else space();
            i = j;
            continue;
          }
          case ' ': case '\t': case '\r':
            space();
            i++;
            continue;
          case '~':
            para += '&nbsp;';
            i++;
            continue;
          case '`':
            if (d === '`') { para += '“'; i += 2; } else { para += '‘'; i++; }
            continue;
          case "'":
            if (d === "'") { para += '”'; i += 2; } else { para += '’'; i++; }
            continue;
          case '-':
            if (d === '-' && src[i + 2] === '-') { para += '—'; i += 3; }
            else if (d === '-') { para += '–'; i += 2; }
            else { para += '-'; i++; }
            continue;
          case '{': {
            const g = readGroup(src, i);
            add(this.countGroup(() => this.flow(g.content, true)));
            i = g.end;
            continue;
          }
          case '}': case '&':
            i++;
            continue;
          case '$': {
            const at = i;
            const display = d === '$';
            const start = i + (display ? 2 : 1);
            // (\) closes it too, unless the paper made \) a command of its own: \def\){\right)})
            const end = findMathEnd(src, display ? '$$' : '$', start, !display && !this.macros[')']);
            let tex = src.slice(start, end);
            i = end + (display || src.startsWith('\\)', end) ? 2 : 1);
            // a list starting inside $…$ (a stray $ before it): TeX ends the formula
            // there, so the rest of the paper keeps its $ in pairs
            const cut = display ? -1 : listInMath(tex);
            if (cut >= 0) { tex = tex.slice(0, cut); i = start + cut; }
            if (display) emit({ block: true, html: this.displayMath('displaymath', tex), end: i }, at);
            else para += this.inlineMath(tex);
            continue;
          }
          case '\\': {
            if (d === '(' || d === '[') {
              const at = i;
              const close = d === '(' ? '\\)' : '\\]';
              const end = findUnescaped(src, close, i + 2);
              const tex = src.slice(i + 2, end);
              i = end + 2;
              if (d === '[') emit({ block: true, html: this.displayMath('displaymath', tex), end: i }, at);
              else para += this.inlineMath(tex);
              continue;
            }
            if (isLetter(d)) {
              let j = i + 1;
              while (isLetter(src[j])) j++;
              const name = src.slice(i + 1, j);
              const r = this.command(name, src, skipAfterWord(src, j), inline);
              emit(r, i);
              i = r.end;
              continue;
            }
            const r = this.symbolCommand(d, src, i + 2);
            add(r.html);
            i = r.end;
            continue;
          }
          default:
            para += escapeHtml(c);
            i++;
        }
      }
      flush(n);
      this.depth--;
      if (track) {
        this.blocks = out.map((html, k) => (spans[k] ? this.wrapSpan(html, spans[k]) : html));
        return this.blocks.join('\n');
      }
      return out.join(inline ? '' : '\n');
    }

    /** Wrap a top-level block with the range of the original source it came from. */
    wrapSpan(html, [s, e]) {
      const text = this.trackText;
      const base = this.trackBase;
      while (e > s && /\s/.test(text[base + e - 1])) e--;
      if (e <= s) return html;
      const from = this.srcMap[base + s];
      const to = this.srcMap[base + e - 1] + 1;
      return `<div class="src-block" data-s="${from}" data-e="${to}">${html}</div>`;
    }

    /** Whether a user macro eventually reaches a diagram environment. */
    hasDiagramMacro(name, depth, seen) {
      const mac = this.macros[name];
      if (!mac || depth > 6) return false;
      if (DIAGRAM_RE.test(mac.body)) return true;
      seen = seen || new Set();
      if (seen.has(name)) return false;
      seen.add(name);
      for (const m of mac.body.matchAll(/\\([A-Za-z@]+)/g)) if (m[1] !== name && this.hasDiagramMacro(m[1], depth + 1, seen)) return true;
      return false;
    }

    /** Expand user macros that contain a whole diagram, before inline/display
     * detection. KaTeX would otherwise meet the environment during expansion,
     * too late for mathWithDiagrams to draw it. */
    expandDiagramMacros(tex) {
      tex = diagxyShapes(tex);
      for (let guard = 0; guard < 50; guard++) {
        const re = /\\([A-Za-z@]+)/g;
        let m;
        let mac;
        do {
          m = re.exec(tex);
          if (!m) break;
          mac = this.macros[m[1]];
        } while (!mac || mac.delims || !this.hasDiagramMacro(m[1], 0));
        if (!m) break;
        let j = m.index + m[0].length;
        if (mac.xparse) {
          const read = readXparseArgs(mac.xparse, tex, j);
          tex = tex.slice(0, m.index) + xparseBody(mac.body, read.args) + tex.slice(read.end);
          continue;
        }
        const args = [];
        for (let k = 0; k < mac.nargs; k++) {
          if (k === 0 && mac.def !== null) {
            const o = readOpt(tex, j);
            j = o ? o.end : j;
            args.push(o ? o.content : mac.def);
          } else {
            const a = readArg(tex, j);
            j = a.end;
            args.push(a.content);
          }
        }
        const body = mac.body.replace(/#(\d)/g, (_, n) => args[n - 1] || '');
        tex = tex.slice(0, m.index) + body + tex.slice(j);
      }
      return tex;
    }

    inlineMath(tex) {
      const src = texAttr(tex);
      tex = this.expandDiagramMacros(tex);
      if (DIAGRAM_RE.test(tex) && tikz()) return `<span class="math math-inline"${src}>${this.mathWithDiagrams(tex)}</span>`;
      return `<span class="math math-inline"${src}>${this.renderMath(tex, false)}</span>`;
    }

    /** Commands made of a backslash and one non-letter. */
    symbolCommand(c, src, i) {
      if (c === '\\') {
        let j = src[i] === '*' ? i + 1 : i;
        const opt = src[j] === '[' ? readOpt(src, j) : null;
        return { html: '<br>', end: opt ? opt.end : j };
      }
      if (ACCENTS[c] !== undefined && c !== 'c') {
        const a = readArg(src, i);
        let base = a.content === '\\i' ? 'ı' : a.content === '\\j' ? 'ȷ' : a.content;
        return { html: escapeHtml((base + ACCENTS[c]).normalize('NFC')), end: a.end };
      }
      const map = { ',': ' ', ';': ' ', ':': ' ', '!': '', ' ': ' ', '/': '', '-': '­', '@': '', '\n': ' ' };
      if (c in map) return { html: map[c], end: i };
      if (c === undefined) return { html: '', end: i };
      return { html: escapeHtml(c), end: i }; // \% \& \$ \# \_ \{ \}
    }

    // --- commands ----------------------------------------------------------

    command(name, src, i, inline) {
      const res = (html, end, extra) => Object.assign({ html, end }, extra);
      // asked by \csname…\endcsname whether anything handles this name (only this dispatch)
      const probe = this.csnameProbe === name;
      this.csnameProbe = null;

      if (name === 'begin') {
        const a = readArg(src, i);
        const env = a.content.trim();
        // Line spacing, line numbers, sloppy breaking draw nothing: at the top of a paper
        // (\begin{spacing}{1} around all of it), what such an environment holds is split
        // into top-level blocks as usual, so the viewer still redraws and lays out a block
        // at a time and skips off-screen ones, instead of the whole paper at once.
        if (this.layoutOnly(env) && !inline && this.srcMap && this.depth === this.trackDepth) {
          const from = layoutBodyStart(env, src, a.end);
          const e = findEnvEnd(src, from, env);
          const saved = { depth: this.trackDepth, base: this.trackBase, blocks: this.blocks, target: this.target };
          this.trackDepth = this.depth + 1;
          this.trackBase = saved.base + from;
          let parts;
          try {
            // a group: what it sets ends with it (count and box registers too, see countGroup)
            this.countGroup(() => this.flow(src.slice(from, e.contentEnd), false));
            parts = this.blocks || [];
          } finally {
            this.trackDepth = saved.depth;
            this.trackBase = saved.base;
            this.blocks = saved.blocks;
            this.target = saved.target; // labels are scoped like TeX groups
          }
          return res(parts.join('\n'), e.end, { block: true, parts });
        }
        return this.countGroup(() => this.environment(env, src, a.end, inline));
      }
      if (name === 'end') return res('', readArg(src, i).end);

      // TeX conditionals: run the branch the test picks (see skipConditional)
      if (name === 'fi' && !this.macros.fi) return res('', i);
      if ((name === 'else' || name === 'or') && !this.macros[name]) {
        const s = skipConditional(src, i, false, this.isCond);
        return res('', s ? s.end : i);
      }
      if (this.isCond(name)) return res('', this.conditional(name, src, i));
      if (name === 'newif') {
        const t = readToken(src, i);
        if (/^\\if[A-Za-z@]+$/.test(t.tok) && t.tok !== '\\iftexglass') {
          this.flags.set(t.tok.slice(1), false);
          this._katexMacros = null;
        }
        return res('', t.end);
      }
      {
        const f = /^(.+)(true|false)$/.exec(name);
        if (f && this.flags.has('if' + f[1]) && !this.macros[name]) {
          if (f[1] !== 'texglass') this.flags.set('if' + f[1], f[2] === 'true');
          this._katexMacros = null;
          return res('', i);
        }
      }

      if (name in SECTIONS) return this.section(name, src, i);

      if (name.length === 1 && ACCENTS[name] !== undefined && /[cuvHrkdb]/.test(name) && !(this.registers && this.registers.has(name))) {
        const a = readArg(src, i);
        const base = a.content === '\\i' ? 'ı' : a.content === '\\j' ? 'ȷ' : a.content;
        return res(escapeHtml((base + ACCENTS[name]).normalize('NFC')), a.end);
      }
      // \def\l{\label}: the paper's short name for \label or \ref wins over the symbol of that name (ł)
      {
        const mac = this.macros[name];
        const alias = mac && !mac.nargs && !mac.delims && /^\s*\\(label|ref|eqref|cref|Cref)\s*$/.exec(mac.body);
        if (alias && name !== alias[1]) return this.command(alias[1], src, i, inline);
      }
      // (a register of the paper's own, \newcount\i, is not the symbol: see count registers)
      if (name in SYMBOLS && !(this.registers && this.registers.has(name))) return res(SYMBOLS[name], i);
      // textcomp and textgreek symbols (\textonehalf, \textmu): the same as in a formula
      if (name in TEXT_SYMBOLS && !this.macros[name]) return res(escapeHtml(TEXT_SYMBOLS[name]), i);
      if ((name === 'begingroup' || name === 'endgroup') && !this.macros[name]) {
        // \begingroup\renewcommand\thetheo{\Alph{theo}} … \endgroup: how counters look is set back
        // at the end of the group (\the… commands only; counter values are global in LaTeX)
        const stack = this.groupStack || (this.groupStack = []);
        const theMacros = () => Object.keys(this.macros).filter((k) => /^the[A-Za-z@]/.test(k));
        // count and box registers: as in any group (see countGroup)
        if (name === 'begingroup') this.openCountFrame(true);
        else if (this.countFrames && this.countFrames.length && this.countFrames[this.countFrames.length - 1].semi) this.closeCountFrame();
        // (aliascnt looks frozen by \aliascntresetthe go back too, kept beside the macros)
        if (name === 'begingroup') stack.push(Object.assign(Object.fromEntries(theMacros().map((k) => [k, this.macros[k]])), { '\0alias': this.aliasThe ? Object.assign(Object.create(null), this.aliasThe) : null }));
        else if (stack.length) {
          const saved = stack.pop();
          this.aliasThe = saved['\0alias'];
          delete saved['\0alias'];
          for (const k of theMacros()) if (!(k in saved)) delete this.macros[k];
          Object.assign(this.macros, saved);
          this._katexMacros = null;
        }
        return res('', i);
      }
      if ((name === 'frontmatter' || name === 'mainmatter' || name === 'backmatter') && !this.macros[name]) {
        // book classes: chapters in the front and back matter have no number
        this.mainmatter = name === 'mainmatter';
        if (name === 'mainmatter' && this.maxSecnum != null) this.counters.secnumdepth.value = this.maxSecnum;
        return res('', i);
      }
      if ((name === 'captionsetup' || name === 'usepackage' || name === 'RequirePackage') && !this.macros[name]) {
        // caption package: figurewithin=section (as a package option or in \captionsetup) numbers
        // figures 2.1, 2.2; read when the command runs, so one under \iffalse changes nothing
        const o = readOpt(src, readStar(src, i).end);
        const a = readArg(src, o ? o.end : readStar(src, i).end);
        const opts = name === 'captionsetup' ? `${o ? o.content : ''},${a.content}`
          : /(^|,)\s*(caption|subcaption)\s*(,|$)/.test(a.content) && o ? o.content : '';
        // physics declares its commands with \DeclareDocumentCommand, replacing
        // the paper's own definitions made before it is loaded
        // (only the first time: LaTeX doesn't load a package twice)
        if (name !== 'captionsetup' && !this.physicsLoaded && /(^|,)\s*physics\s*(,|$)/.test(a.content)) {
          this.physicsLoaded = true;
          for (const n of PHYSICS_COMMANDS) if (this.macros[n]) { delete this.macros[n]; this._katexMacros = null; }
        }
        for (const m of opts.matchAll(/\b(figure|table)within\s*=\s*\{?\s*([A-Za-z]+)/g)) {
          const c = this.counters[m[1]];
          if (m[2] === 'none') Object.assign(c, { parent: null, resets: [] });
          else if (this.counters[m[2]]) { c.parent = m[2]; delete c.zeroParent; }
        }
        return res('', a.end);
      }
      // \csname name\endcsname in text is \name (a name with nothing behind it is \relax:
      // nothing), as bibliography styles use it: {\csname btitle@style\endcsname #1}
      if (name === 'csname' && !this.macros[name]) {
        const e = src.indexOf('\\endcsname', i);
        const nm = e >= 0 ? src.slice(i, e).trim() : '';
        if (/^[A-Za-z@]+$/.test(nm)) {
          const after = e + '\\endcsname'.length;
          // just that command with its own arguments (the rest of the paper keeps its blocks),
          // a built-in one (\ref, \footnote) too; a name nothing handles means \relax
          // (command() tells at its own dispatch, before reading any arguments)
          this.csnameProbe = nm;
          const r = this.command(nm, src, skipAfterWord(src, after), inline);
          return r.relax ? res('', after) : r;
        }
      }
      // ifthen's \ifthenelse{\equal{\x}{yes}}{…}{…} in text: \equal and \isempty
      // (with \not, \AND, \OR) compare the words after argument-free macros are expanded;
      // any other test is left as written
      if (name === 'ifthenelse' && !this.macros[name]) {
        const t = readArg(src, i);
        const value = this.ifthenText(t.content);
        if (value !== null) {
          const yes = readArg(src, t.end);
          const no = readArg(src, yes.end);
          return res(this.flow(value ? yes.content : no.content, true), no.end);
        }
      }
      if (NOOPS.has(name)) return res('', i);

      if (name in TEXT_STYLES) {
        if (name === 'textcolor' || name === 'colorbox') readArg(src, i);
        const a = readArg(src, i);
        // ulem without [normalem] underlines \emph instead of slanting it
        const [tag, cls] = name === 'emph' && this.ulemEmph ? ['u'] : TEXT_STYLES[name];
        return res(`<${tag}${cls ? ` class="${cls}"` : ''}>${this.countGroup(() => this.flow(a.content, true))}</${tag}>`, a.end);
      }
      if (name in DECLARATIONS) {
        const [tag, cls] = name === 'em' && this.ulemEmph ? ['u'] : DECLARATIONS[name];
        const tagName = inline || tag !== 'span' ? tag : 'div';
        const body = this.flow(src.slice(i), inline);
        const html = `<${tagName}${cls ? ` class="${cls}"` : ''}>${body}</${tagName}>`;
        return res(html, src.length, { block: !inline });
      }
      // graphicx: \resizebox{\linewidth}{!}{…} around a picture fits it to the column
      // (the viewer scales the drawing, see diagrams.js); other sizes keep the content as it is.
      if (name === 'resizebox' || name === 'scalebox') {
        let j = readStar(src, i).end;
        let fit = null;
        if (name === 'resizebox') {
          const w = readArg(src, j);
          j = readArg(src, w.end).end;
          const m = /^\s*([\d.]*)\s*\\(linewidth|textwidth|columnwidth|hsize)\s*$/.exec(w.content);
          if (m) fit = parseFloat(m[1] || '1') || 1;
        } else {
          j = readArg(src, j).end;
          const o = readOpt(src, j);
          if (o) j = o.end;
        }
        const a = readArg(src, j);
        const body = this.flow(a.content, true);
        return res(fit !== null ? `<span class="tg-resize" data-fit="${fit}">${body}</span>` : body, a.end);
      }
      if (name === 'textcolor' || name === 'colorbox') {
        const col = readArg(src, readOpt(src, i) ? readOpt(src, i).end : i);
        const a = readArg(src, col.end);
        return res(`<span>${this.flow(a.content, true)}</span>`, a.end);
      }
      if (name === 'color') return res('', readArg(src, i).end);
      // \fontsize{size}{baselineskip}: the sizes are dropped, not printed.
      if (name === 'fontsize') return res('', readArg(src, readArg(src, i).end).end);

      // TikZ styles and colours, kept for tikzpicture.
      if (name === 'pgfplotsset') {
        const a = readArg(src, i);
        this.pgfplotsStyles = (this.pgfplotsStyles ? this.pgfplotsStyles + ',' : '') + a.content;
        return res('', a.end);
      }
      if (name === 'tikzset') {
        const a = readArg(src, i);
        this.inlineTikzCache = null;
        this.tikzStyles = (this.tikzStyles ? this.tikzStyles + ',' : '') + a.content;
        return res('', a.end);
      }
      if (name === 'definecolor' || name === 'colorlet') {
        const n = readArg(src, i);
        const m = name === 'definecolor' ? readArg(src, n.end) : null;
        const v = readArg(src, m ? m.end : n.end);
        this.inlineTikzCache = null;
        (this.tikzColors || (this.tikzColors = {}))[n.content.trim()] = m ? [m.content.trim(), v.content.trim()] : ['alias', v.content.trim()];
        return res('', v.end);
      }
      if (name === 'setlength') {
        // \unitlength, for the picture environments that follow
        const unit = /^\s*\{?\s*\\unitlength\s*\}?\s*\{([^{}]*)\}/.exec(src.slice(i, i + 80));
        if (unit) this.unitlength = this.nextUnit(this.unitlength, unit[1]);
      }
      if (name === 'email' && this.inInstitute && !this.macros[name]) {
        const a = readArg(src, i);
        const email = a.content.trim().replace(/\\_/g, '_');
        return res(/^[\w.+%-]+@[A-Za-z0-9.-]+$/.test(email)
          ? `<a href="mailto:${escapeHtml(email)}">${escapeHtml(email)}</a>`
          : this.flow(email, true), a.end);
      }
      if (DROP_ARGS.has(name)) {
        const count = name === 'titleformat' && src[i] === '*' ? 2 : DROP_ARG_COUNT[name];
        let end = dropArgs(src, i, count);
        if (DROP_TRAILING_OPT.has(name) && src[skipInline(src, end)] === '[') {
          const o = readOpt(src, skipInline(src, end));
          if (o) end = o.end;
        }
        return res('', end);
      }

      // plain TeX's epsf (\epsfxsize=5cm \epsfbox{f.eps}) and psfig/epsfig (\psfig{figure=f.ps,width=5cm}):
      // the figure, as \includegraphics draws it (unless the paper defines these itself)
      if ((name === 'epsfxsize' || name === 'epsfysize') && !this.macros[name]) {
        const end = skipGlue(src, i);
        const global = this.takeGlobal();
        if (end > i) this.setEpsfSize(name, src.slice(i, end), global);
        return res('', end);
      }
      if ((name === 'epsfbox' || name === 'epsffile') && !this.macros[name]) {
        const o = readOpt(src, i);
        const a = readArg(src, o ? o.end : i);
        return res(this.flow(`\\includegraphics[${this.epsfOptions()}]{${a.content.trim()}}`, true), a.end);
      }
      if ((name === 'psfig' || name === 'epsfig') && !this.macros[name]) {
        const a = readArg(src, i);
        const fig = psfigKeys(a.content);
        // (no figure= or file=: what was written, rather than a guess)
        if (!fig.file) return res(`<span class="graphic-placeholder">[image: ${escapeHtml(`\\${name}{${a.content}}`)}]</span>`, a.end);
        return res(this.flow(`\\includegraphics[${fig.opts}]{${fig.file}}`, true), a.end);
      }

      switch (name) {
        // diagrams.sty, unless the paper defines a command of that name itself
        case 'diagramstyle':
          if (this.macros[name]) break;
          this.taylorDiagrams = true;
          this._katexMacros = null;
          return res('', readOpt(src, i)?.end || i);
        case 'newarrow': {
          if (this.macros[name]) break;
          const bare = /^[A-Za-z]+/.exec(src.slice(i));
          const arrow = bare ? { content: bare[0], end: i + bare[0].length } : readArg(src, i);
          if (!/^[A-Za-z]+$/.test(arrow.content)) break;
          const parts = [];
          let end = arrow.end;
          for (let k = 0; k < 5; k++) {
            const part = readArg(src, end);
            parts.push(part.content.trim());
            end = part.end;
          }
          (this.diagramArrows ||= Object.create(null))[arrow.content] = parts;
          this.taylorDiagrams = true;
          this._katexMacros = null;
          return res('', end);
        }

        // --- texglass.sty hints and pgfmath values ---------------------------

        // texglass.sty (docs/GUIDE.md, "Hints for TeXglass in your own papers"):
        // hints that ordinary LaTeX ignores, read here.
        case 'tgdefine': {
          // \tgdefine{symbol}{meaning}: what a symbol means, for notation hovers and the index
          const s = readArg(src, i);
          const m = readArg(src, s.end);
          const sym = tgSymbol(s.content);
          if (!sym) return res('', m.end);
          // the meaning goes in an attribute, so that it is no running text of the page
          const meaning = escapeHtml(this.flow(m.content, true).trim());
          if (this.inPreamble) {
            (this.tgPreamble || (this.tgPreamble = [])).push(`<span class="tg-define" data-tg-sym="${escapeHtml(sym)}" data-tg-meaning="${meaning}" data-tg-scope="document"></span>`);
            return res('', m.end);
          }
          return res(`<span class="tg-define" data-tg-sym="${escapeHtml(sym)}" data-tg-meaning="${meaning}"></span>`, m.end);
        }
        case 'tguses': {
          // \tguses{lem:a,thm:b}: links for the dependency map that the text does not state
          const a = readArg(src, i);
          const links = a.content.split(',').map((k) => k.trim()).filter(Boolean).map((key) => {
            const info = this.lookup(key);
            if (!info) {
              if (this.known) this.warnings.push(`Undefined reference "${key}" in \\tguses.`);
              return '';
            }
            return `<a class="ref tg-uses" href="#${info.id}" data-label="${escapeHtml(key)}"${eqNumAttr(info)} aria-hidden="true" tabindex="-1"></a>`;
          });
          return res(links.join(''), a.end);
        }
        case 'tgparam': {
          // \tgparam[start]{name}{min}{max}: a parameter readers may vary with a slider.
          // All of them were read first (startParams); their marks go at the end of the page.
          const r = readParam(src, i);
          if (!r.param && this.known) this.warnings.push('A \\tgparam needs a name of letters and numbers min < max.');
          return res('', r.end);
        }
        case 'tgvalue': {
          // \tgvalue{name}: the parameter's value, which a slider changes (src/params.js)
          const a = readArg(src, i);
          const n = a.content.trim();
          const v = this.paramValue(n);
          if (v === null) {
            if (this.known) this.warnings.push(`Unknown parameter "${n}" in \\tgvalue.`);
            return res('??', a.end);
          }
          return res(this.inPicture ? v : `<span class="tg-value" data-tg-param="${escapeHtml(n)}">${escapeHtml(v)}</span>`, a.end);
        }
        case 'pgfmathsetmacro': case 'pgfmathtruncatemacro': {
          // \pgfmathsetmacro{\r}{2*\a} outside a picture: \r holds the number
          const nm = readArg(src, i);
          const val = readArg(src, nm.end);
          const key = nm.content.trim().replace(/^\\/, '');
          if (!/^[A-Za-z@]+$/.test(key) || this.lockedDef(key)) return res('', val.end);
          let body = this.putValues(val.content);
          const T = tikz();
          if (T && T._ && T._.evaluate) {
            try {
              const sub = body.replace(/\\([A-Za-z@]+)/g, (all, cs) => (this.macros[cs] && !this.macros[cs].nargs && NUMBER_RE.test(this.macros[cs].body.trim()) ? `(${this.macros[cs].body.trim()})` : all));
              const v = T._.evaluate(sub).v;
              if (typeof v === 'number' && isFinite(v)) body = String(name === 'pgfmathtruncatemacro' ? Math.trunc(v) : +v.toFixed(5));
            } catch (e) { /* keep the text */ }
          }
          this.macros[key] = { nargs: 0, def: null, body };
          this._katexMacros = null;
          return res('', val.end);
        }
        case 'tgstep': {
          // \tgstep[title]: an author's step break in a proof, for stepping through it (src/steps.js)
          const o = readOpt(src, i);
          const title = o ? stripTags(this.flow(o.content, true)).replace(/\s+/g, ' ').trim() : '';
          return res(`<span class="tg-stepmark" data-tg-step="${escapeHtml(title)}"></span>`, o ? o.end : i);
        }
        case 'tghide': {
          // \tghide{…}: in the PDF only
          const a = readArg(src, i);
          return res('', a.end);
        }
        case 'tgonly': {
          // \tgonly{…}: in TeXglass only (LaTeX leaves it out)
          const a = readArg(src, i);
          const pad = (re) => (re.test(a.content) ? ' ' : '');
          return res(pad(/^\s/) + this.flow(a.content, true).trim() + pad(/\s$/), a.end);
        }

        // --- labels, references and citations --------------------------------

        case 'label': {
          // cleveref's \label[type]{key}: the [type] only changes how \cref names it
          const o = readOpt(src, i);
          const a = readArg(src, o ? o.end : i);
          const t = this.target || { num: '', kind: 'none', id: this.newId('label') };
          this.setLabel(a.content, Object.assign({}, t));
          // a theorem's first label names it on the page (reading progress, src/progress.js)
          if (this.target && /^thm-/.test(t.id) && a.content.trim()) {
            if (!this.thmLabels) this.thmLabels = Object.create(null);
            if (!this.thmLabels[t.id]) this.thmLabels[t.id] = a.content.trim();
          }
          return res(this.target ? '' : `<span id="${t.id}"></span>`, a.end);
        }
        case 'ref': case 'eqref': case 'cref': case 'Cref': case 'autoref': case 'Autoref': case 'nameref':
        case 'pageref': case 'vref': case 'cpageref': {
          const s = readStar(src, i);
          const a = readArg(src, s.end);
          const cmd = name === 'pageref' || name === 'cpageref' ? 'ref' : name === 'vref' ? 'ref' : name;
          return res(this.refHtml(cmd, a.content), a.end);
        }
        case 'cite': case 'citep': case 'citet': case 'citealp': case 'citealt': case 'citeauthor': case 'citeyear': case 'citeyearpar':
        case 'Citep': case 'Citet': case 'Citealp': case 'Citealt': case 'Citeauthor': case 'parencite':
        case 'textcite': case 'autocite': {
          const star = readStar(src, i);
          let j = star.end;
          const opts = [];
          let o;
          while ((o = readOpt(src, j))) { opts.push(o.content); j = o.end; }
          const a = readArg(src, j);
          const named = this.citeAuthorYear(name, star.star, a.content, opts[opts.length - 1], opts.length > 1 ? opts[0] : '');
          if (named) return res(named, a.end);
          // natbib and biblatex: \cite[post]{k}, or \cite[pre][post]{k} with a note before as well
          return res(this.citeHtml(a.content, opts[opts.length - 1], opts.length > 1 ? opts[0] : ''), a.end);
        }
        case 'cites': case 'parencites': case 'textcites': case 'autocites': case 'citeps': {
          // amsrefs \cites{a,b} and biblatex \cites[pre][post]{a}[post]{b}: one bracket of citations.
          let j = i;
          const keys = [];
          let note;
          for (;;) {
            let k = j;
            const opts = [];
            let o;
            while ((o = readOpt(src, k))) { opts.push(o.content); k = o.end; }
            const at = skipInline(src, k);
            if (src[at] !== '{') break;
            const a = readArg(src, k);
            keys.push(a.content);
            if (opts.length) note = opts[opts.length - 1];
            j = a.end;
          }
          if (!keys.length) return res('', i);
          return res(this.citeHtml(keys.join(','), keys.length === 1 ? note : undefined), j);
        }

        // --- margin notes, footnotes, links, verbatim ------------------------

        case 'todo': {
          // todonotes: \todo{text} goes in the margin, \todo[inline]{text} in the line.
          const o = readOpt(src, i);
          const a = readArg(src, o ? o.end : i);
          const opts = o ? o.content : '';
          if (/(^|,)\s*disable\s*(,|$)/.test(opts)) return res('', a.end);
          const body = this.flow(a.content, true);
          const c = /(?:^|,)\s*(?:background)?colou?r\s*=\s*\{?([A-Za-z]+)/.exec(opts);
          const color = c && NOTE_COLORS.has(c[1].toLowerCase()) ? ` style="--note-c:${c[1].toLowerCase()}"` : '';
          if (/(^|,)\s*inline\s*(,|$)/.test(opts)) return res(`<span class="todo"${color}>${body}</span>`, a.end);
          return res(marginNote(body, 'todo', color), a.end);
        }
        case 'marginpar': {
          // \marginpar[left text]{right text}: the margin column is on the right.
          const o = readOpt(src, i);
          const a = readArg(src, o ? o.end : i);
          return res(marginNote(this.flow(a.content, true), 'par', ''), a.end);
        }
        case 'marginnote': {
          // marginnote package: \marginnote{text}[vertical offset].
          const a = readArg(src, i);
          const o = readOpt(src, a.end);
          return res(marginNote(this.flow(a.content, true), 'par', ''), o ? o.end : a.end);
        }
        case 'missingfigure': {
          const o = readOpt(src, i);
          const a = readArg(src, o ? o.end : i);
          return res(`<span class="todo">[missing figure: ${this.flow(a.content, true)}]</span>`, a.end);
        }
        case 'footnote': {
          const o = readOpt(src, i);
          const a = readArg(src, o ? o.end : i);
          return res(this.footnote(a.content, false, o ? o.content : null), a.end);
        }
        case 'thanks': {
          const a = readArg(src, i);
          return res(this.footnote(a.content, true), a.end);
        }
        case 'texorpdfstring': {
          const tex = readArg(src, i);
          const pdf = readArg(src, tex.end);
          return res(this.flow(tex.content, inline), pdf.end);
        }
        case 'url': case 'nolinkurl': {
          const a = readArg(src, i);
          return res(`<a class="url" href="${escapeHtml(safeUrl(a.content))}">${escapeHtml(a.content)}</a>`, a.end);
        }
        case 'href': {
          const u = readArg(src, i);
          const t = readArg(src, u.end);
          const doi = this.inBibliography && !this.macros.doibase && /^\s*\\doibase\s*(10\.\d{4,9}\/\S+)\s*$/.exec(u.content);
          return res(`<a class="href" href="${escapeHtml(safeUrl(doi ? 'https://doi.org/' + doi[1] : u.content))}">${this.flow(t.content, true)}</a>`, t.end);
        }
        case 'hyperref': {
          // \hyperref[label]{text}: link text to a \label, like \ref.
          const o = readOpt(src, i);
          if (o) {
            const a = readArg(src, o.end);
            return res(this.labelLink(o.content, this.flow(a.content, true)), a.end);
          }
          // \hyperref{url}{category}{name}{text} links to url#category.name.
          const u = readArg(src, i);
          const c = readArg(src, u.end);
          const n = readArg(src, c.end);
          const t = readArg(src, n.end);
          const frag = [c.content.trim(), n.content.trim()].filter(Boolean).join('.');
          const url = u.content.trim() + (frag ? '#' + frag : '');
          return res(`<a class="href" href="${escapeHtml(safeUrl(url))}">${this.flow(t.content, true)}</a>`, t.end);
        }
        case 'hypertarget': {
          const n = readArg(src, i);
          const t = readArg(src, n.end);
          return res(`<span id="${escapeHtml(hyperId(n.content))}">${this.flow(t.content, true)}</span>`, t.end);
        }
        case 'hyperlink': {
          const n = readArg(src, i);
          const t = readArg(src, n.end);
          return res(`<a class="ref" href="#${escapeHtml(hyperId(n.content))}">${this.flow(t.content, true)}</a>`, t.end);
        }
        case 'verb': case 'lstinline': {
          const s = readStar(src, i);
          const opt = name === 'lstinline' ? readOpt(src, s.end) : null;
          const code = inlineCode(src, opt ? opt.end : s.end, name === 'lstinline');
          return res(`<code>${escapeHtml(code.content)}</code>`, code.end);
        }

        // --- package commands in running text (etoolbox, glossaries, acronym, siunitx…) 

        // etoolbox's \forcsvlist{\cmd}{a,b,c}: \cmd{a}\cmd{b}\cmd{c}, as when a paper defines
        // \cA … \cZ in one go
        case 'forcsvlist': {
          if (this.macros[name]) break;
          const cmd = readArg(src, i);
          const list = readArg(src, cmd.end);
          const items = splitTop(list.content, (t, k) => (t[k] === ',' ? 1 : 0)).map((x) => x.trim()).filter(Boolean);
          return res(this.flow(items.map((x) => `${cmd.content.trim()}{${x}}`).join(''), true), list.end);
        }
        // diagbox's table corner \diagbox[opts]{lower left}{upper right} (or three parts):
        // the labels on either side of a diagonal line
        case 'diagbox': {
          if (this.macros[name]) break;
          const opt = readOpt(src, i);
          const parts = [readArg(src, opt ? opt.end : i)];
          parts.push(readArg(src, parts[0].end));
          const third = src[skipWhite(src, parts[1].end)] === '{' ? readArg(src, parts[1].end) : null;
          if (third) parts.push(third);
          const cell = (p, cls) => `<span class="${cls}">${this.flow(p.content.trim(), true)}</span>`;
          const html = third
            ? cell(parts[0], 'diagbox-ll') + cell(parts[1], 'diagbox-mid') + cell(parts[2], 'diagbox-ur')
            : cell(parts[1], 'diagbox-ur') + cell(parts[0], 'diagbox-ll');
          return res(`<span class="diagbox">${html}</span>`, parts[parts.length - 1].end);
        }
        case 'newglossaryentry': {
          if (this.macros[name]) break;
          const key = readArg(src, i);
          const fields = readArg(src, key.end);
          const vals = {};
          for (const field of splitTop(fields.content.replace(/(^|[^\\])%.*$/gm, '$1'), (s, pos) => s[pos] === ',' ? 1 : 0)) {
            const found = /^\s*(name|parent)\s*=\s*([\s\S]*)$/.exec(field);
            if (!found || vals[found[1]] !== undefined) continue;
            const value = found[2].trim();
            vals[found[1]] = value[0] === '{' ? readGroup(value, 0).content : value;
          }
          // a sub-entry without a name (a homograph) takes its parent's name
          const parent = vals.parent !== undefined && this.glossary[vals.parent.trim()];
          const label = vals.name !== undefined ? vals.name : parent;
          if (label !== undefined && label !== false) {
            this.glossary[key.content.trim()] = label;
            this._katexMacros = null;
          }
          return res('', fields.end);
        }
        // mhchem's \ce{H2O} in running text: the formula as maths
        case 'ce': {
          if (this.macros[name]) break;
          const a = readArg(src, i);
          return res(this.inlineMath(chemTex(a.content)), a.end);
        }
        // A maths alphabet made from a font (\DeclareMathAlphabet{\mathpzc}{OT1}{pzc}{m}{it},
        // \DeclareSymbolFontAlphabet{\math@bb}{AMSb}): the nearest alphabet KaTeX has
        case 'DeclareMathAlphabet': case 'DeclareSymbolFontAlphabet': {
          const cs = readArg(src, i);
          let end = cs.end;
          const parts = [];
          for (let k = name === 'DeclareMathAlphabet' ? 4 : 1; k > 0; k--) {
            const a = readArg(src, end);
            if (!a) break;
            parts.push(a.content.trim());
            end = a.end;
          }
          const key = cs.content.trim().replace(/^\\/, '');
          const font = mathAlphabetFont(parts);
          if (font && /^[A-Za-z@]+$/.test(key) && !KATEX_ALPHABETS.has(key) && !this.lockedDef(key)) {
            this.macros[key] = { nargs: 1, def: null, body: `\\${font}{#1}` };
            this._katexMacros = null;
          }
          return res('', end);
        }
        // complexity's \newclass{\NP}{NP} and \newfunc{\poly}{poly}: commands for maths names
        case 'newclass': case 'renewclass': case 'newfunc': case 'renewfunc': case 'newlang': case 'renewlang': {
          if (this.macros[name]) break;
          const cs = readArg(src, i);
          const text = readArg(src, cs.end);
          const font = /class$/.test(name) ? 'mathsf' : /func$/.test(name) ? 'mathrm' : 'textsc';
          this.flow(`\\${/^re/.test(name) ? 'renewcommand' : 'newcommand'}{${cs.content.trim()}}{\\ensuremath{\\${font}{${text.content}}}}`, false);
          return res('', text.end);
        }
        case 'ac': case 'acs': case 'acl': case 'acf': case 'acp': case 'acsp': case 'aclp': case 'acfp':
        case 'Ac': case 'Acl': case 'Acf': case 'Acp': case 'Aclp': case 'Acfp': {
          if (!this.acronyms || this.macros[name]) break;
          const key = readArg(src, readStar(src, i).end);
          return res(this.flow(acronymText(this.acronyms, name, key.content.trim()), true), key.end);
        }
        case 'acrodef': case 'newacro': {
          if (!this.acronyms || this.macros[name]) break;
          const key = readArg(src, i);
          const opt = readOpt(src, key.end);
          const long = readArg(src, opt ? opt.end : key.end);
          // what runs wins over the scan: one a macro made (\newcommand{\defac}[2]{\acrodef{#1}{#2}}),
          // not one in a skipped \iffalse branch
          const k = key.content.trim();
          this.acronyms[k] = { short: opt ? opt.content.trim() : k, long: long.content.trim() };
          this._katexMacros = null;
          return res('', long.end);
        }
        case 'acused': case 'acresetall': case 'acreset': {
          if (!this.acronyms || this.macros[name]) break;
          return res('', name === 'acresetall' ? i : readArg(src, i).end);
        }
        // etoolbox's toggles
        case 'newtoggle': case 'toggletrue': case 'togglefalse': case 'settoggle': {
          if (this.macros[name]) break;
          const t = readArg(src, i);
          let end = t.end;
          let value = name === 'toggletrue';
          if (name === 'settoggle') {
            const v = readArg(src, end);
            value = v.content.trim() === 'true';
            end = v.end;
          }
          this.toggles[t.content.trim()] = value;
          this._katexMacros = null;
          return res('', end);
        }
        case 'iftoggle': case 'nottoggle': {
          if (this.macros[name]) break;
          const t = readArg(src, i);
          const yes = readArg(src, t.end);
          const no = readArg(src, yes.end);
          const on = !!this.toggles[t.content.trim()] === (name === 'iftoggle');
          const branch = on ? yes.content : no.content;
          // a branch with paragraphs, sections or environments keeps them
          if (!inline && /\n[ \t]*\n|\\(?:(?:sub)*section|chapter|par)\b|\\begin\s*\{|\\\[/.test(branch)) {
            return res(this.flow(branch, false), no.end, { block: true });
          }
          return res(this.flow(branch, true), no.end);
        }
        case 'gls': case 'glsadd': {
          if (this.macros[name]) break;
          const end = readStar(src, i).end;
          const key = readArg(src, readOpt(src, end)?.end || end);
          const label = this.glossary[key.content.trim()];
          if (label === undefined) break;
          return res(name === 'gls' ? this.flow(label, true) : '', key.end);
        }
        case 'ensuremath': {
          const a = readArg(src, i);
          return res(this.inlineMath(a.content), a.end);
        }
        // siunitx and units quantities in running text: set as the maths they are
        // (MATH_MACROS), with their [options] and {arguments} (a paper's own
        // \unit or \num is a user macro and never gets here).
        // ytableau in running text: the drawings are maths pictures; the setup sets the box size for those that follow
        case 'ydiagram': case 'ytableaushort': {
          if (this.macros[name]) break;
          let j = i;
          const o = readOpt(src, j);
          if (o) j = o.end;
          const a = readArg(src, j);
          return res(this.inlineMath(`\\${name}${src.slice(i, a.end)}`), a.end);
        }
        case 'ytableausetup': {
          if (this.macros[name]) break;
          const a = readArg(src, i);
          const box = /(?:^|,)\s*boxsize\s*=\s*([\d.]+)\s*(em|pt|ex)/.exec(a.content);
          if (/(?:^|,)\s*smalltableaux/.test(a.content)) this.ytableauBox = 0.6;
          else if (/(?:^|,)\s*(?:nosmalltableaux|boxsize\s*=\s*normal)/.test(a.content)) this.ytableauBox = 1.2;
          else if (box) this.ytableauBox = parseFloat(box[1]) * (box[2] === 'pt' ? 0.1 : box[2] === 'ex' ? 0.43 : 1);
          this._katexMacros = null;
          return res('', a.end);
        }
        case 'raisebox': {
          // \raisebox{2pt}{…} in running text: moved up or down; one lowered by
          // about half its own height (\raisebox{-.5\height}{\includegraphics…}) is
          // centred on the line, other moves by its own size are dropped
          if (this.macros[name]) break;
          const lift = readArg(src, i);
          if (lift.end === i) break;
          let j = lift.end;
          for (let k = 0; k < 2; k++) { const o = readOpt(src, j); if (o) j = o.end; }
          const box = readArg(src, j);
          if (box.end === j) break;
          const v = lift.content.replace(/\s+/g, '');
          const len = /^([+-]?(?:\d+\.?\d*|\.\d+))(pt|bp|em|ex|cm|mm|in)$/.exec(v);
          const rel = /^([+-]?(?:\d+\.?\d*|\.\d+)?)\\(?:height|totalheight)$/.exec(v);
          const f = rel ? parseFloat(rel[1].replace(/^([+-]?)$/, '$11')) : 0;
          const style = len ? `position:relative;top:${-parseFloat(len[1])}${len[2] === 'bp' ? 'pt' : len[2]}`
            : rel && f <= -0.3 && f >= -0.7 ? 'vertical-align:middle' : '';
          const html = this.flow(box.content, true);
          return res(style ? `<span style="display:inline-block;${style}">${html}</span>` : html, box.end);
        }
        // \shortstack[pos]{row \\ row} in running text: its rows one above the other, the last on the line
        case 'shortstack': {
          if (this.macros[name]) break;
          const pos = readOpt(src, i);
          const body = readArg(src, pos ? pos.end : i);
          if (body.end === (pos ? pos.end : i)) break;
          const align = { l: 'flex-start', r: 'flex-end' }[(pos ? pos.content : '').trim()] || 'center';
          // a row's [gap] (\\[1em], \\*[-2pt]) is extra space below it, as in LaTeX
          const rows = splitRows(body.content).map(([row, gap]) => {
            const len = /^\[\s*([+-]?(?:\d+\.?\d*|\.\d+))\s*(pt|bp|em|ex|cm|mm|in)\s*\]$/.exec(gap || '');
            const style = len ? ` style="margin-bottom:${parseFloat(len[1])}${len[2] === 'bp' ? 'pt' : len[2]}"` : '';
            return `<span${style}>${this.flow(row, true)}</span>`;
          }).join('');
          return res(`<span style="display:inline-flex;flex-direction:column;align-items:${align};vertical-align:bottom">${rows}</span>`, body.end);
        }
        case 'SI': case 'si': case 'unit': case 'unitfrac': case 'num': case 'ang': case 'SIrange': case 'numrange': case 'qty': {
          if (this.macros[name] || (name === 'qty' && !this.siunitxQty)) break;
          const groups = { SI: 2, qty: 2, si: 1, unit: 1, unitfrac: 2, num: 1, ang: 1, SIrange: 3, numrange: 2 }[name];
          let j = i;
          for (let k = 0; k < groups; k++) {
            const o = readOpt(src, j);
            if (o) j = o.end;
            const a = readArg(src, j);
            if (a.end === j) break;
            j = a.end;
          }
          return res(this.inlineMath(`\\${name}${src.slice(i, j)}`), j);
        }

        // --- paragraphs, title block, captions, graphics, document class -----

        case 'par':
          return res('', i, { parbreak: true });
        // plain TeX's \par with a space and a good page break before what follows
        case 'bigbreak': case 'medbreak': case 'smallbreak':
          if (this.macros[name]) break;
          return res('', i, { parbreak: true });
        case 'newline': case 'linebreak':
          return res('<br>', readOpt(src, i) ? readOpt(src, i).end : i);
        case 'today':
          return res(escapeHtml(this.options.today || formatToday()), i);
        case 'item': {
          // Stray \item outside a list.
          const o = readOpt(src, i);
          return res(o ? `<strong>${this.flow(o.content, true)}</strong> ` : '• ', o ? o.end : i);
        }
        case 'title': case 'author': case 'date': {
          const o = readOpt(src, i);
          const a = readArg(src, o ? o.end : i);
          // amsart (and others) take one \author per author: each adds one
          if (name === 'author' && this.meta.author && a.content.trim()) this.meta.author += ' \\and ' + a.content;
          else this.meta[name] = a.content;
          return res('', a.end);
        }
        case 'institute': {
          if (this.macros[name] || !['svjour3', 'llncs', 'aa'].includes(this.documentClass)) break;
          const a = readArg(src, i);
          this.meta.institute = a.content;
          return res('', a.end);
        }
        case 'inst': {
          if (this.macros[name] || !this.inAuthor || !['llncs', 'aa'].includes(this.documentClass)) break;
          const a = readArg(src, i);
          const marks = a.content.split(',').map((n) => n.trim());
          if (marks.some((n) => !/^[1-9]\d*$/.test(n))) break;
          return res(`<sup>${marks.join(',')}</sup>`, a.end);
        }
        case 'pacs': {
          if (this.macros[name] || !this.revtex) break;
          const a = readArg(src, i);
          this.meta.pacs = a.content;
          return res('', a.end);
        }
        case 'maketitle': {
          this.titleShown = true;
          const held = this.heldAbstract || '';
          this.heldAbstract = '';
          const pacs = this.showPacs && this.meta.pacs && this.meta.pacs.trim()
            ? `<div class="keywords"><span class="keywords-head">PACS:</span> ${this.flow(this.meta.pacs, true)}</div>`
            : '';
          return res(this.titleBlock() + held + pacs, i, { block: true });
        }
        case 'thankstext': case 'tnotetext': case 'fntext': case 'cortext': {
          // imsart \thankstext{key}{text}, elsarticle \fntext[key]{text}: the
          // note that \thanksref{key} / \fnref{key} attach to a name
          const o = readOpt(src, i);
          const k = o ? null : readArg(src, i);
          const a = readArg(src, o ? o.end : k.end);
          this.thanksTexts[(o ? o.content : k.content).trim()] = a.content;
          return res('', a.end);
        }
        case 'thanksref': case 'tnoteref': case 'fnref': case 'corref': {
          const a = readArg(src, i);
          const notes = a.content.split(',').map((k) => this.thanksTexts[k.trim()]).filter((t) => t !== undefined);
          return res(notes.map((t) => this.footnote(t)).join(''), a.end);
        }
        case 'tableofcontents':
          return res(this.tocHtml(), i, { block: true });
        case 'appendices': // IEEEtran
          if (this.macros[name]) break;
        // falls through
        case 'appendix':
          this.appendix = true;
          this.counters[this.topLevel].value = 0;
          if (this.revtexNumbers) {
            // REVTeX: appendices A, B with subsections 1, 2 and subsubsections a, b; equations (A1), (A2) in each
            for (const c of ['subsection', 'subsubsection']) this.counters[c].value = 0;
            this.counters.subsection.style = 'arabic';
            this.counters.subsubsection.style = 'alph';
            Object.assign(this.counters.equation, { parent: 'section', sep: '' });
          } else if (this.documentClass === 'elsarticle') {
            // elsarticle: equations (A.1), (A.2) in each appendix
            this.counters.equation.parent = 'section';
          }
          return res('', i);
        case 'caption': {
          const o = readOpt(src, i);
          const a = readArg(src, o ? o.end : i);
          return res(this.caption(a.content), a.end, { block: true });
        }
        case 'captionof': {
          // caption/capt-of: \captionof{figure}{…} outside a float, numbered as a figure
          if (this.macros[name]) break;
          const s = readStar(src, i);
          const t = readArg(src, s.end);
          const o = readOpt(src, t.end);
          const a = readArg(src, o ? o.end : t.end);
          const kind = t.content.trim();
          if (!/^[A-Za-z]+$/.test(kind)) return res('', a.end);
          // \captionof*: a caption with no number, nothing stepped, nothing to label
          if (s.star) return res(`<div class="caption">${this.flow(a.content, true)}</div>`, a.end, { block: true });
          const saved = [this.floatKind, this.floatState, this.subFloat];
          this.floatKind = kind;
          this.floatState = null;
          this.subFloat = false;
          this.newCounter(kind, null);
          try {
            return res(this.caption(a.content), a.end, { block: true });
          } finally {
            [this.floatKind, this.floatState, this.subFloat] = saved;
          }
        }
        case 'includegraphics': {
          const s = readStar(src, i);
          const o = readOpt(src, s.end);
          const a = readArg(src, o ? o.end : s.end);
          const file = a.content.trim();
          const expanded = this.options.resolveImage ? this.graphicsFilename(file) : file;
          const resolved = this.options.resolveImage
            ? this.options.resolveImage(expanded) || (expanded !== file && this.options.resolveImage(file)) : null;
          // width=0.5\textwidth (or \linewidth, \columnwidth) becomes a percentage.
          const w = o && /(?:^|,)\s*width\s*=\s*([\d.]*)\s*\\(?:textwidth|linewidth|columnwidth|hsize)/.exec(o.content);
          const pct = w ? Math.min(100, Math.round(parseFloat(w[1] || '1') * 100)) : null;
          // width=4.85cm (or height=3cm): an absolute size, in em of a 10pt font
          const abs = !pct && o && /(?:^|,)\s*(width|height)\s*=\s*([\d.]+)\s*(cm|mm|in|pt|bp|em)\s*(?:,|$)/.exec(o.content);
          const absEm = abs ? Math.round((parseFloat(abs[2]) * { cm: 28.4528, mm: 2.84528, in: 72.27, pt: 1, bp: 1.00375, em: 10 }[abs[3]]) / 10 * 1000) / 1000 : 0;
          const em = (m) => Math.round((parseFloat(m[1]) * { cm: 28.4528, mm: 2.84528, in: 72.27, pt: 1, bp: 1.00375, em: 10 }[m[2]]) / 10 * 1000) / 1000;
          const sizeOf = (k) => o && new RegExp(`(?:^|,)\\s*${k}\\s*=\\s*([\\d.]+)\\s*(cm|mm|in|pt|bp|em)\\s*(?:,|$)`).exec(o.content);
          // both width and height, without keepaspectratio: stretched to that box, as LaTeX does
          const both = !pct && !/(?:^|,)\s*keepaspectratio\s*(?:=\s*true\s*)?(?:,|$)/.test(o ? o.content : '') && !!sizeOf('width') && !!sizeOf('height');
          const style = pct ? ` style="width:${pct}%"` : both ? ` style="width:${em(sizeOf('width'))}em;height:${em(sizeOf('height'))}em"` : absEm ? ` style="${abs[1]}:${absEm}em"` : '';
          const html = resolved
            ? `<img class="graphic" src="${escapeHtml(resolved)}" alt="${escapeHtml(a.content)}"${style}>`
            : `<span class="graphic-placeholder">[image: ${escapeHtml(a.content.trim())}]</span>`;
          return res(html, a.end);
        }
        case 'documentstyle':
        case 'documentclass': {
          const o = readOpt(src, i);
          const a = readArg(src, o ? o.end : i);
          this.documentClass = a.content.trim();
          this.revtex = /^revtex4(?:-[12])?$/.test(this.documentClass);
          const classOpts = (o ? o.content : '').split(',').map((x) => x.trim());
          if (this.revtex) {
            if (classOpts.includes('prl')) this.counters.secnumdepth.value = -10; // PRL: no section numbers
            else if (!classOpts.includes('secnumarabic')) {
              // sections I, II; subsections A, B; subsubsections 1, 2; paragraphs a, b; \ref{…} "II A 1"
              this.revtexNumbers = true;
              this.counters.secnumdepth.value = 4;
              const own = (c, style, up) => Object.assign(this.counters[c], { style, parent: null, resets: up ? [up] : [], refParent: up });
              own('section', 'Roman', null);
              own('subsection', 'Alph', 'section');
              own('subsubsection', 'arabic', 'subsection');
              own('paragraph', 'alph', 'subsubsection');
            }
            this.counters.table.style = 'Roman';
          }
          if (/^(?:IEEEtran|ieeeaccess|IEEEconf)$/.test(this.documentClass) && !classOpts.includes('compsoc')) {
            // IEEEtran: sections I, II; subsections A, B; subsubsections 1, 2; \ref{…} "II-A", "II-A1"
            this.counters.secnumdepth.value = 4;
            const own = (c, style, up, sep) => Object.assign(this.counters[c], { style, parent: null, resets: up ? [up] : [], refParent: up, refSep: sep });
            own('section', 'Roman', null);
            own('subsection', 'Alph', 'section', '-');
            own('subsubsection', 'arabic', 'subsection', '');
            own('paragraph', 'alph', 'subsubsection', '');
            if (this.documentClass === 'IEEEtran') this.counters.table.style = 'Roman';
          }
          // amsart, amsproc and amsbook number parts 1, 2
          if (/^ams(?:art|proc|book)$/.test(this.documentClass)) this.counters.part.style = 'arabic';
          if (this.documentClass === 'llncs') {
            // LNCS: theorem, lemma, … each counted on its own, unless envcountsame; envcountsect numbers them in sections
            this.llncs = { same: classOpts.includes('envcountsame'), sect: classOpts.includes('envcountsect') };
            this.counters.secnumdepth.value = 2;
          }
          // REVTeX 4.2 no longer prints PACS even with showpacs.
          this.showPacs = this.revtex && this.documentClass !== 'revtex4-2' &&
            (o?.content.split(',').map((s) => s.trim()).filter((s) => s === 'showpacs' || s === 'noshowpacs').at(-1) === 'showpacs');
          // IOP cancels the class's display indent with \fl. The web
          // renderer has no such indent; keep the formula in its own column.
          if (a.content.trim() === 'iopart' && !this.macros.fl) {
            this.macros.fl = { nargs: 0, def: null, body: '' };
            this._katexMacros = null;
          }
          // commands the class itself defines (the paper's own definitions,
          // read later, still win)
          const own = CLASS_MACROS[a.content.trim()];
          if (own) {
            for (const [key, m] of Object.entries(own)) if (!this.macros[key]) this.macros[key] = Object.assign({ def: null }, m);
            this._katexMacros = null;
          }
          if (/^(book|report|memoir|amsbook|scrbook|scrreprt)$/.test(a.content.trim())) {
            // book and report number down to subsections only (amsbook to subsubsections)
            const cls = a.content.trim();
            this.counters.secnumdepth.value = cls === 'amsbook' ? 3 : cls === 'memoir' ? 1 : 2;
            if (cls === 'memoir') this.maxSecnum = 1; // memoir's \mainmatter sets the depth back to this
            this.topLevel = 'chapter';
            this.counters.section.parent = 'chapter';
            if (cls === 'amsbook') {
              // amsbook: sections 1, 2 in each chapter; equations numbered through the book; figures,
              // tables and footnotes start again in each chapter, without the chapter's number
              this.counters.section = { value: 0, parent: null, resets: ['chapter'] };
              this.counters.footnote.resets = ['chapter'];
              for (const c of ['figure', 'table']) this.counters[c] = { value: 0, parent: null, resets: ['chapter'] };
              return res('', a.end);
            }
            // equation 1.2, but 2 before the first chapter (\theequation tests \c@chapter)
            for (const c of ['equation', 'figure', 'table']) Object.assign(this.counters[c], { parent: 'chapter', zeroParent: false });
            this.counters.footnote.resets = ['chapter'];
          }
          return res('', a.end);
        }
        case 'Yvcentermath':
          if (this.youngtab && !this.macros[name]) {
            const v = readArg(src, i);
            if (/^[01]$/.test(v.content.trim())) {
              this.youngCentered = v.content.trim() === '1';
              return res('', v.end);
            }
          }
          break;
        case 'Yboxdim': {
          if (!this.youngtab || this.macros[name]) break;
          const a = readArg(src, i);
          const def = a.content.startsWith('\\') && this.macros[a.content.slice(1)];
          const direct = youngLength(src.slice(skipWhite(src, i)));
          const length = direct || youngLength(def && !def.nargs ? def.body : a.content);
          if (!length) break;
          this.youngBox = length.em;
          this._katexMacros = null;
          return res('', direct ? skipWhite(src, i) + direct.chars : a.end);
        }
        case 'newmuskip': {
          const a = readArg(src, i);
          const register = /^\\([A-Za-z@]+)$/.exec(a.content.trim());
          if (!register) return res('', i);
          // A new math glue register is 0mu until assigned. Expose its
          // natural width to KaTeX's size parser, including from macros.
          this.macros[register[1]] = { nargs: 0, def: null, body: '0mu', muskip: true };
          this._katexMacros = null;
          return res('', a.end);
        }

        // --- defining commands: \newcommand, xparse, \def, \let, maths symbols and fonts 

        case 'newcommand': case 'renewcommand': case 'providecommand': case 'DeclareRobustCommand':
        case 'newcommandx': {
          const s = readStar(src, i);
          let nm = readArg(src, s.end);
          // \expandafter\newcommand\csname name\endcsname{…}: a name built from text
          if (nm && nm.content === '\\csname') {
            const e = src.indexOf('\\endcsname', nm.end);
            const cs = e >= 0 && src.slice(nm.end, e).trim();
            if (cs && /^[A-Za-z@]+$/.test(cs)) nm = { content: '\\' + cs, end: e + '\\endcsname'.length };
            // a name made from other macros: defined out of the way, never as \csname itself
            else if (e >= 0) nm = { content: '\\texglass@csname', end: e + '\\endcsname'.length };
          }
          let j = nm.end;
          const nargs = readOpt(src, j);
          if (nargs) j = nargs.end;
          const def = readOpt(src, j);
          if (def) j = def.end;
          const body = readArg(src, j);
          let nameSource = nm.content.trim();
          // Some old macro files brace the command name twice: \newcommand{{\foo}}{…}.
          if (nameSource[0] === '{' && readGroup(nameSource, 0).end === nameSource.length) nameSource = readGroup(nameSource, 0).content.trim();
          // The same files also put the argument count inside that group:
          // \newcommand{\pic[1]}{…}, which TeX reads as one argument to \pic.
          let implicitNargs = null;
          const oldStyle = /^(\\[A-Za-z@]+)\s*\[(\d+)\]$/.exec(nameSource);
          if (oldStyle) { implicitNargs = Number(oldStyle[2]); nameSource = oldStyle[1]; }
          const key = nameSource.replace(/^\\/, '');
          if (TG_COMMANDS.has(key) || KERNEL_COMMANDS.has(key) || this.lockedDef(key)) return res('', body.end);
          // newcommandx's optional arguments anywhere: \newcommandx{\x}[3][1=,3=]{…}
          const xopts = name === 'newcommandx' && def && /^\s*\d+\s*=/.test(def.content) ? def.content : null;
          if (xopts && (name !== 'providecommand' || !this.macros[key])) {
            const defaults = {};
            for (const part of splitTop(xopts, (t, k) => (t[k] === ',' ? 1 : 0))) {
              const kv = /^\s*(\d+)\s*=([^]*)$/.exec(part);
              if (kv) defaults[kv[1]] = kv[2].trim().replace(/^\{([^]*)\}$/, '$1');
            }
            const n = nargs ? parseInt(nargs.content, 10) || 0 : 0;
            const xparse = Array.from({ length: n }, (_, k) => (defaults[k + 1] !== undefined ? { type: 'o', def: defaults[k + 1] } : { type: 'm' }));
            this.macros[key] = { nargs: 0, def: null, body: body.content, xparse };
            this._katexMacros = null;
          } else if (name !== 'providecommand' || !this.macros[key]) {
            this.macros[key] = { nargs: implicitNargs ?? (nargs ? parseInt(nargs.content, 10) || 0 : 0), def: def ? def.content : null, body: body.content };
            this._katexMacros = null;
          }
          return res('', body.end);
        }
        // xparse: \NewDocumentCommand{\x}{s m O{1}}{…} and its siblings
        case 'NewDocumentCommand': case 'RenewDocumentCommand': case 'ProvideDocumentCommand':
        case 'DeclareDocumentCommand': case 'NewExpandableDocumentCommand': case 'DeclareExpandableDocumentCommand':
        case 'RenewExpandableDocumentCommand': case 'ProvideExpandableDocumentCommand': {
          const nm = readArg(src, i);
          const spec = readArg(src, nm.end);
          const body = readArg(src, spec.end);
          let nameSource = nm.content.trim();
          if (nameSource[0] === '{' && readGroup(nameSource, 0).end === nameSource.length) nameSource = readGroup(nameSource, 0).content.trim();
          const key = nameSource.replace(/^\\/, '');
          if (!/^[A-Za-z@]+$/.test(key) || TG_COMMANDS.has(key) || KERNEL_COMMANDS.has(key) || this.lockedDef(key)) return res('', body.end);
          if (!/^Provide/.test(name) || !this.macros[key]) {
            const xparse = parseXparseSpec(spec.content);
            // only mandatory arguments: an ordinary macro
            if (xparse.every((a) => a.type === 'm') && !/\\If(?:Boolean|NoValue|Value)(?:TF|T|F)(?![A-Za-z@])/.test(body.content)) {
              this.macros[key] = { nargs: xparse.length, def: null, body: body.content };
            } else this.macros[key] = { nargs: 0, def: null, body: body.content, xparse };
            this._katexMacros = null;
          }
          return res('', body.end);
        }
        case 'def': case 'gdef': case 'edef': case 'xdef': {
          let nm = readArg(src, i);
          // \expandafter\def\csname name\endcsname{…}: a name built from text
          // (the \expandafter itself is dropped as an unknown command)
          if (nm && nm.content === '\\csname') {
            const e = src.indexOf('\\endcsname', nm.end);
            const cs = e >= 0 && src.slice(nm.end, e).trim();
            if (cs && /^[A-Za-z@]+$/.test(cs)) nm = { content: '\\' + cs, end: e + '\\endcsname'.length };
            // a name made from other macros: defined out of the way, never as \csname itself
            else if (e >= 0) nm = { content: '\\texglass@csname', end: e + '\\endcsname'.length };
          }
          let j = nm.end;
          // The parameter text runs up to the body's brace. Besides #1#2 it
          // may hold delimiters, as in \def\pair(#1,#2){…}.
          let k = j;
          while (k < src.length && src[k] !== '{') k += src[k] === '\\' ? 2 : 1;
          const params = src.slice(j, k);
          const parts = params.split(/#[1-9]/);
          const body = readArg(src, k);
          const mac = { nargs: parts.length - 1, def: null, body: body.content };
          if (parts.some((p) => p.trim())) mac.delims = parts.map((p) => p.trim());
          // \long\def (also \global\long, \long\protected…): its delimited arguments may hold a \par
          const at = src.lastIndexOf('\\' + name, i);
          if (at >= 0 && /\\long(?![A-Za-z@])(?:\s*\\(?:global|protected|outer)(?![A-Za-z@]))*\s*$/.test(src.slice(Math.max(0, at - 60), at))) mac.long = true;
          // Tree symbols in the style of regularity structures papers:
          // \DeclareSymbol{name}{baseline}{TikZ} with \def\<#1>{\csname …#1\endcsname}.
          // KaTeX has no \csname, so \<b0> goes through \texglassTree, which
          // draws the symbol (see treeMarker).
          if (nm.content === '\\<' && /\\csname/.test(mac.body)) mac.body = '\\texglassTree{#1}';
          const plain = !mac.delims && mac.nargs === 1 && plainAlignment(mac.body);
          if (plain) mac.body = plain;
          if (TG_COMMANDS.has(nm.content.replace(/^\\/, '')) || KERNEL_COMMANDS.has(nm.content.replace(/^\\/, '')) || this.lockedDef(nm.content.replace(/^\\/, ''))) return res('', body.end);
          this.macros[nm.content.replace(/^\\/, '')] = mac;
          if (nm.content === '\\arraystretch' && (name === 'gdef' || name === 'xdef')) this.arrayStretchGlobal = mac;
          // a global \the… outlives the groups it is made in (see begingroup)
          if ((name === 'gdef' || name === 'xdef') && this.groupStack) {
            for (const saved of this.groupStack) saved[nm.content.replace(/^\\/, '')] = mac;
          }
          this._katexMacros = null;
          return res('', body.end);
        }
        case 'NewCommandCopy': {
          const a = readArg(src, i);
          const b = readArg(src, a.end);
          const key = a.content.trim().replace(/^\\/, '');
          const target = b.content.trim();
          const original = this.macros[target.replace(/^\\/, '')];
          this.macros[key] = original ? Object.assign({}, original) : { nargs: 0, def: null, body: target, let: true };
          this._katexMacros = null;
          return res('', b.end);
        }
        case 'chardef': case 'mathchardef': {
          const m = /^\s*\\([A-Za-z@]+)\s*=\s*(?:"([0-9a-fA-F]+)|'([0-7]+)|([0-9]+))/.exec(src.slice(i));
          if (!m) return res('', i);
          const code = parseInt(m[2] || m[3] || m[4], m[2] ? 16 : m[3] ? 8 : 10);
          // Plain-text code points can be drawn directly. Math-font encodings
          // are not Unicode, so do not guess for larger values.
          if (code >= 32 && code < 127) this.macros[m[1]] = { nargs: 0, def: null, body: String.fromCharCode(code) };
          this._katexMacros = null;
          return res('', i + m[0].length);
        }
        case 'let': {
          const m = /^\s*\\([A-Za-z@]+)\s*=?\s*(\\[A-Za-z@]+|.)/.exec(src.slice(i));
          if (!m) return res('', i);
          // \let\cmd\@undefined (or \undefined) forgets \cmd, as before redefining it
          const target = m[2].replace(/^\\/, '');
          // \let\saved\n of a register: the same register under another name
          const register = m[2][0] === '\\' && this.registers && this.registers.has(target) && !this.macros[target] ? this.regName(target) : null;
          // a register's name (its own or a \let one) given another meaning stops being one;
          // the register stays, under the other names it has (\let\saved\n \let\n\undefined)
          if (this.registers && this.registers.has(m[1])) {
            if (this.registerAliases) this.registerAliases.delete(m[1]);
            this.registers.delete(m[1]);
            this._katexMacros = null;
          }
          if (register) {
            const own = register;
            (this.registerAliases || (this.registerAliases = new Map())).set(m[1], own);
            this.registers.add(m[1]);
            delete this.macros[m[1]];
            this._katexMacros = null;
            return res('', i + m[0].length);
          }
          if (/^\\(@undefined|undefined)$/.test(m[2])) delete this.macros[m[1]];
          // \let\ifdone\iftrue: a flag set by hand
          else if (/^if[A-Za-z@]+$/.test(m[1]) && (target === 'iftrue' || target === 'iffalse')) this.flags.set(m[1], target === 'iftrue');
          // \let\a\b copies what \b means now, so \renewcommand{\b}{…\a…} does not loop
          else if (m[2][0] === '\\' && this.macros[target]) this.macros[m[1]] = Object.assign({}, this.macros[target]);
          else this.macros[m[1]] = { nargs: 0, def: null, body: m[2], let: m[2][0] === '\\' };
          this._katexMacros = null;
          return res('', i + m[0].length);
        }
        case 'DeclareSymbol': {
          // \DeclareSymbol{b0}{-3}{\node[bxi]{};}: a tree symbol, used as \<b0>.
          const nm = readArg(src, i);
          const bl = readArg(src, nm.end);
          const body = readArg(src, bl.end);
          (this.treeSymbols || (this.treeSymbols = Object.create(null)))[nm.content.trim()] = { baseline: bl.content.trim(), body: body.content };
          return res('', body.end);
        }
        case 'texglassCyr': {
          const m = /^[ \t]*([A-Za-z]+)/.exec(src.slice(i));
          return m ? res(escapeHtml(cyrillic(m[1])), i + m[0].length) : res('', i);
        }
        case 'texglassTree': {
          const a = readArg(src, i);
          return res(this.inlineMath(`\\texglassTree{${a.content}}`), a.end);
        }
        case 'definealphabet': {
          // \definealphabet{mc}{\mathcal}{A}{Z} defines \mcA ... \mcZ (a common
          // expl3 helper in authors' own .sty files).
          const pre = readArg(src, i);
          const cmd = readArg(src, pre.end);
          const from = readArg(src, cmd.end);
          const to = readArg(src, from.end);
          const a = from.content.trim().codePointAt(0);
          const b = to.content.trim().codePointAt(0);
          if (/^[A-Za-z@]+$/.test(pre.content.trim()) && a && b && b - a < 64) {
            for (let c = a; c <= b; c++) {
              const ch = String.fromCodePoint(c);
              if (!/[A-Za-z]/.test(ch)) continue;
              this.macros[pre.content.trim() + ch] = { nargs: 0, def: null, body: `${cmd.content.trim()}{${ch}}` };
            }
            this._katexMacros = null;
          }
          return res('', to.end);
        }
        case 'DeclareMathOperator': {
          const s = readStar(src, i);
          let nm = readArg(src, s.end);
          // \expandafter\DeclareMathOperator\csname Hom\endcsname{Hom}: a name built from text
          if (nm && nm.content === '\\csname') {
            const e = src.indexOf('\\endcsname', nm.end);
            const cs = e >= 0 && src.slice(nm.end, e).trim();
            if (cs && /^[A-Za-z@]+$/.test(cs)) nm = { content: '\\' + cs, end: e + '\\endcsname'.length };
            // a name made from other macros: defined out of the way, never as \csname itself
            else if (e >= 0) nm = { content: '\\texglass@csname', end: e + '\\endcsname'.length };
          }
          const body = readArg(src, nm.end);
          this.macros[nm.content.trim().replace(/^\\/, '')] = {
            nargs: 0, def: null, body: `\\operatorname${s.star ? '*' : ''}{${body.content}}`,
          };
          this._katexMacros = null;
          return res('', body.end);
        }
        case 'DeclareSymbolFont': case 'SetSymbolFont': {
          const family = readArg(src, i);
          let j = family.end;
          const version = name === 'SetSymbolFont' ? readArg(src, j) : null;
          if (version) j = version.end;
          const args = [];
          for (let k = 0; k < 4; k++) {
            const arg = readArg(src, j);
            args.push(arg.content.trim());
            j = arg.end;
          }
          // TeXglass renders normal math. A bold or custom version does not
          // change the normal letter declarations, even in the same preamble.
          if (family.content.trim() === 'letters' && (!version || version.content.trim() === 'normal')) {
            // A replacement family can put unrelated signs at the same slots.
            this.standardMathLetters = args.join('/') === 'OML/cmm/m/it';
            if (!this.standardMathLetters) {
              for (const key of Object.keys(this.macros)) {
                if (this.macros[key].omlGreek) delete this.macros[key];
              }
            }
            this._katexMacros = null;
          }
          return res('', j);
        }
        case 'DeclareMathSymbol': {
          const sym = readArg(src, i);
          const type = readArg(src, sym.end);
          const family = readArg(src, type.end);
          const arg = readArg(src, family.end);
          const command = /^\\([A-Za-z@]+)$/.exec(sym.content.trim());
          const slot = arg.content.trim();
          const n = /^"[0-9a-f]+$/i.test(slot) ? parseInt(slot.slice(1), 16) :
            /^'[0-7]+$/.test(slot) ? parseInt(slot.slice(1), 8) :
            /^\d+$/.test(slot) ? Number(slot) : -1;
          const greek = 'ΓΔΘΛΞΠΣΥΦΨΩ'[n];
          if (!command || !greek || type.content.trim() !== '\\mathalpha' ||
              family.content.trim() !== 'letters' || !this.standardMathLetters) break;
          if (!this.lockedDef(command[1])) {
            // Use the glyph, not \varGamma etc.: KaTeX's variant macros call
            // back into \Gamma, which the paper can redefine to this symbol.
            this.macros[command[1]] = { nargs: 0, def: null, body: '\\mathit{' + greek + '}', omlGreek: true };
            this._katexMacros = null;
          }
          return res('', arg.end);
        }
        case 'DeclareMathDelimiter': {
          // \DeclareMathDelimiter{\cs}{type}{font}{slot}{largefont}{slot} on slot 152 of a fourier font
          // is the usual way to get the triple bar ⦀. Other glyphs from
          // font slots can't be known, so only the triple bar is drawn.
          const nm = readArg(src, i);
          const args = [];
          let j = nm.end;
          for (let k = 0; k < 5; k++) { const a = readArg(src, j); args.push(a.content.trim()); j = a.end; }
          const cs = nm.content.trim();
          if (/^\\(v?vvert|Vvert|VERT|tvert|tnorm|triplevert|vertiii)$/.test(cs) || (/fourier/i.test(args[1]) && args[2] === '152')) {
            if (!this.triple.includes(cs)) this.triple.push(cs);
            this._katexMacros = null;
          }
          return res('', j);
        }
        case 'DeclarePairedDelimiter': case 'DeclarePairedDelimiterX': case 'DeclarePairedDelimiterXPP': {
          // mathtools: \norm{x}, \norm*{x} (\left…\right) and \norm[\big]{x}.
          const nm = readArg(src, i);
          let j = nm.end;
          const x = name !== 'DeclarePairedDelimiter';
          let nargs = 1;
          if (x) {
            const n = readOpt(src, j);
            if (n) j = n.end;
            nargs = n ? parseInt(n.content, 10) || 0 : 0;
          }
          const take = () => { const a = readArg(src, j); j = a.end; return a.content; };
          const pre = name === 'DeclarePairedDelimiterXPP' ? take() : '';
          const open = take();
          const close = take();
          const post = name === 'DeclarePairedDelimiterXPP' ? take() : '';
          const body = x ? take() : '#1';
          this.paired[nm.content.trim().replace(/^\\/, '')] = { nargs, pre, open, close, post, body };
          this._katexMacros = null;
          return res('', j);
        }
        case 'font': {
          // Plain TeX font declarations used as text selectors in math boxes.
          const font = /^\\([A-Za-z@]+)\s*=\s*([a-z]+?)(\d+)(?![A-Za-z0-9])(?:\s*(?:at\s*[\d.]+\s*(?:pt|truept)|scaled\s*(?:\\magstep\s*h?\d*|\d+)))?/.exec(src.slice(i));
          const body = font && (/^wncy[rbi]$/.test(font[2]) ? '\\texglassCyr' : font[2] === 'msam' ? '\\texglassMsam' : PLAIN_FONTS[font[2]]);
          if (body == null || this.macros[font[1]] && !this.macros[font[1]].plainFont) break;
          this.macros[font[1]] = { nargs: 0, def: null, body, plainFont: true };
          this._katexMacros = null;
          return res('', i + font[0].length);
        }
        case 'newfont': {
          // LaTeX's \newfont{\cs}{msbm7 scaled 1200}: as \font\cs=msbm7
          const cs = readArg(src, i);
          const spec = cs && readArg(src, cs.end);
          const name = cs && /^\s*\\([A-Za-z@]+)\s*$/.exec(cs.content);
          const font = spec && /^\s*([a-z]+?)(\d+)(?![A-Za-z0-9])/.exec(spec.content);
          const body = name && font && (/^wncy[rbi]$/.test(font[1]) ? '\\texglassCyr' : font[1] === 'msam' ? '\\texglassMsam' : PLAIN_FONTS[font[1]]);
          if (body == null || this.macros[name[1]] && !this.macros[name[1]].plainFont) break;
          this.macros[name[1]] = { nargs: 0, def: null, body, plainFont: true };
          this._katexMacros = null;
          return res('', spec.end);
        }
        case 'textfont': case 'scriptfont': case 'scriptscriptfont': {
          // plain TeX's maths family set up with a font (\newfam\msbfam
          // \textfont\msbfam=\tenmsb): \fam\msbfam then switches to that
          // font's alphabet, as \tenmsb does
          const m = /^\\([A-Za-z@]+)\s*=?\s*\\([A-Za-z@]+)/.exec(src.slice(i));
          if (!m) break;
          const font = this.macros[m[2]];
          if (name === 'textfont' && font && font.plainFont && (!this.macros[m[1]] || this.macros[m[1]].plainFont)) {
            this.macros[m[1]] = { nargs: 0, def: null, body: font.body, plainFont: true };
            this._katexMacros = null;
          }
          return res('', i + m[0].length);
        }
        case 'newfam':
          if (/^\\[A-Za-z@]+/.test(src.slice(i))) return res('', i + /^\\[A-Za-z@]+/.exec(src.slice(i))[0].length);
          break;
        case 'newtcblisting': {
          const init = readOpt(src, i);
          const listing = readArg(src, init ? init.end : i);
          const nargs = readOpt(src, listing.end);
          const def = nargs ? readOpt(src, nargs.end) : null;
          const settings = readArg(src, def ? def.end : nargs ? nargs.end : listing.end);
          this.verbatim.add(listing.content.trim());
          return res('', settings.end);
        }

        // --- defining environments, theorems, counters and lists -------------

        case 'newenvironment': {
          const s = readStar(src, i);
          const nm = readArg(src, s.end);
          let j = nm.end;
          const nargs = readOpt(src, j);
          if (nargs) j = nargs.end;
          const def = readOpt(src, j);
          if (def) j = def.end;
          const begin = readArg(src, j);
          const end = readArg(src, begin.end);
          if (TG_ENVS.has(nm.content.trim())) return res('', end.end);
          this.envs[nm.content.trim()] = {
            nargs: nargs ? parseInt(nargs.content, 10) || 0 : 0, def: def ? def.content : null,
            begin: begin.content, end: end.content,
          };
          return res('', end.end);
        }
        case 'newtheorem': {
          const s = readStar(src, i);
          const env = readArg(src, s.end);
          let j = env.end;
          const shared = readOpt(src, j);
          if (shared) j = shared.end;
          const title = readArg(src, j);
          j = title.end;
          const within = shared ? null : readOpt(src, j);
          if (within) j = within.end;
          const key = env.content.trim();
          let counter = null;
          let alias = null;
          if (!s.star) {
            if (shared) {
              let sh = shared.content.trim();
              if (this.counterAlias && this.counterAlias[sh]) { alias = sh; sh = this.counterAlias[sh]; }
              counter = this.theorems[sh] ? this.theorems[sh].counter : sh;
              this.newCounter(counter, null);
            } else {
              counter = key;
              this.counters[key] = { value: 0, parent: within ? within.content.trim() : null };
            }
          }
          this.theorems[key] = { title: title.content, counter, style: this.thmStyle };
          if (alias) this.theorems[key].alias = alias;
          return res('', j);
        }
        case 'declaretheorem': {
          // thmtools: \declaretheorem[name=…, numberwithin=section, sibling=theorem, numbered=no, style=…]{env},
          // or the newer \declaretheorem{env}[…]
          if (this.macros[name]) break;
          let o = readOpt(src, i);
          const a = readArg(src, o ? o.end : i);
          let end = a.end;
          if (!o) { o = readOpt(src, a.end); if (o) end = o.end; }
          const opts = Object.create(null);
          for (const part of splitTop(o ? o.content : '', (t, k) => (t[k] === ',' ? 1 : 0))) {
            const eq = part.indexOf('=');
            const k = (eq < 0 ? part : part.slice(0, eq)).trim();
            const v = eq < 0 ? '' : part.slice(eq + 1).trim().replace(/^\{([\s\S]*)\}$/, '$1');
            if (k) opts[k] = v;
          }
          for (const key of a.content.split(',').map((x) => x.trim()).filter(Boolean)) {
            const title = opts.name ?? opts.title ?? opts.heading ?? key.charAt(0).toUpperCase() + key.slice(1);
            const sibling = (opts.sibling ?? opts.numberlike ?? opts.sharenumber ?? '').trim();
            const within = (opts.numberwithin ?? opts.parent ?? opts.within ?? '').trim();
            let counter = null;
            if (!/^(?:no|false)$/.test(opts.numbered ?? '')) {
              if (sibling) {
                counter = this.theorems[sibling] ? this.theorems[sibling].counter : sibling;
                this.newCounter(counter, null);
              } else {
                counter = key;
                this.counters[key] = { value: 0, parent: within || null };
              }
            }
            const style = opts.style ? opts.style.trim() : this.thmStyle;
            this.theorems[key] = { title, counter, style: /^(?:plain|definition|remark)$/.test(style) ? style : this.thmStyle, blankLabel: !counter };
          }
          return res('', end);
        }
        case 'theoremstyle': {
          const a = readArg(src, i);
          this.thmStyle = a.content.trim();
          return res('', a.end);
        }
        case 'numberwithin': case 'counterwithin': case 'counterwithout': {
          // As the LaTeX kernel (ltcounts) and amsmath do it, with what resets a counter and how
          // it looks kept apart: \counterwithin[\Alph]{a}{b} adds b to a's resets and sets
          // \thea to \theb.\Alph{a}; \counterwithout[\Roman]{a}{b} takes b out and sets \thea to
          // \Roman{a}; the starred forms change only the resets. The format defaults to \arabic.
          const st = name === 'numberwithin' ? { star: false, end: i } : readStar(src, i);
          const star = st.star;
          const o = readOpt(src, st.end);
          const a = readArg(src, o ? o.end : st.end);
          const b = readArg(src, a.end);
          const key = a.content.trim();
          const within = b.content.trim();
          this.newCounter(key, null);
          const c = this.counters[key];
          if (name === 'counterwithout') {
            if (c.resets) c.resets = c.resets.filter((r) => r !== within);
            if (c.parent === within) c.keepValue = true;
          } else if (!(c.resets || (c.resets = [])).includes(within) && !(c.parent === within && !c.keepValue)) {
            c.resets.push(within);
          }
          if (!star) {
            const f = /^\s*\\(arabic|alph|Alph|roman|Roman)\s*$/.exec(o ? o.content : '');
            const fmt = `\\${f ? f[1] : 'arabic'}{${key}}`;
            this.macros['the' + key] = { nargs: 0, def: null, body: name === 'counterwithout' ? fmt : `\\the${within}.${fmt}` };
            this._katexMacros = null;
          }
          return res('', b.end);
        }
        case '@addtoreset': case '@removefromreset': {
          // \@addtoreset{equation}{section}: section resets equation; how it looks is \theequation's business
          const a = readArg(src, i);
          const b = readArg(src, a.end);
          const key = a.content.trim();
          const within = b.content.trim();
          this.newCounter(key, null);
          const c = this.counters[key];
          if (name === '@addtoreset') (c.resets || (c.resets = [])).push(within);
          else {
            if (c.resets) c.resets = c.resets.filter((r) => r !== within);
            if (c.parent === within) c.keepValue = true;
          }
          return res('', b.end);
        }
        case 'newcounter': {
          // \newcounter{foo}[section]: section resets foo, but \thefoo stays \arabic{foo}
          const a = readArg(src, i);
          const o = readOpt(src, a.end);
          const key = a.content.trim();
          this.newCounter(key, null);
          if (o && o.content.trim()) (this.counters[key].resets || (this.counters[key].resets = [])).push(o.content.trim());
          return res('', o ? o.end : a.end);
        }
        case 'newaliascnt': {
          // aliascnt: \newaliascnt{lem}{thm}; \newtheorem{lem}[lem]{Lemma} then counts with thm
          if (this.macros[name]) break;
          const a = readArg(src, i);
          const b = readArg(src, a.end);
          let to = b.content.trim();
          if (this.counterAlias && this.counterAlias[to]) to = this.counterAlias[to];
          if (this.theorems[to] && this.theorems[to].counter) to = this.theorems[to].counter;
          (this.counterAlias || (this.counterAlias = Object.create(null)))[a.content.trim()] = to;
          return res('', b.end);
        }
        case 'aliascntresetthe': {
          // \theLem becomes what \theThm is now; a later \renewcommand{\thethm} leaves it as it is
          if (this.macros[name]) break;
          const a = readArg(src, i);
          const key = a.content.trim();
          const to = this.counterAlias && this.counterAlias[key];
          if (to) (this.aliasThe || (this.aliasThe = Object.create(null)))[key] = { own: this.macros['the' + to] || null };
          return res('', a.end);
        }
        case 'setsecnumdepth': case 'maxsecnumdepth': {
          // memoir: \setsecnumdepth{subsection}
          if (this.macros[name]) break;
          const a = readArg(src, i);
          const v = a.content.trim();
          const depth = v in SECTIONS ? SECTIONS[v] - 1 : v === 'all' ? 10 : v === 'none' ? -10 : null;
          // \maxsecnumdepth is the depth \mainmatter brings back (and the depth now, in the main matter)
          if (depth != null && name === 'maxsecnumdepth') this.maxSecnum = depth;
          if (depth != null && (name === 'setsecnumdepth' || this.mainmatter)) this.counters.secnumdepth.value = depth;
          return res('', a.end);
        }
        case 'setcounter': case 'addtocounter': {
          const a = readArg(src, i);
          const b = readArg(src, a.end);
          const v = parseInt(b.content, 10);
          const key = this.counterName(a.content.trim());
          this.newCounter(key, null);
          if (!isNaN(v)) this.counters[key].value = name === 'setcounter' ? v : this.counters[key].value + v;
          return res('', b.end);
        }
        case 'stepcounter': case 'refstepcounter': {
          const a = readArg(src, i);
          const key = this.counterName(a.content.trim());
          this.step(key);
          if (name === 'refstepcounter') this.target = { num: this.fmt(key), kind: key, id: this.newId(key) };
          return res(name === 'refstepcounter' ? `<span id="${this.target.id}"></span>` : '', a.end);
        }
        case 'newlist': case 'renewlist': {
          const a = readArg(src, i);
          const b = readArg(src, a.end);
          const c = readArg(src, b.end);
          const list = a.content.trim();
          if (/^[A-Za-z]+$/.test(list) && b.content.trim() === 'enumerate' && /^[1-9]\d?$/.test(c.content.trim())) {
            this.enumLists.add(list);
          }
          return res('', c.end);
        }
        case 'setlist': case 'setenumerate': case 'setitemize': case 'setdescription': {
          const star = readStar(src, i);
          const o = readOpt(src, star.end);
          const a = readArg(src, o ? o.end : star.end);
          const parts = (o?.content || '').split(',').map((s) => s.trim()).filter(Boolean);
          const levels = parts.filter((s) => /^[1-9]\d?$/.test(s)).map(Number);
          const names = name === 'setlist' ? parts.filter((s) => /^[A-Za-z]+\*?$/.test(s)) : [name.slice(3)];
          const keys = listKeys(a.content);
          for (const type of names.length ? names : ['']) {
            for (const level of levels.length ? levels : [0]) {
              const key = type + ':' + level;
              this.listDefaults.set(key, star.end !== i ? mergeListKeys(this.listDefaults.get(key), keys) : keys);
            }
          }
          return res('', a.end);
        }
        case 'arabic': case 'roman': case 'Roman': case 'alph': case 'Alph': case 'value': {
          const a = readArg(src, i);
          const c = this.counters[a.content.trim()];
          const v = c ? c.value : 0;
          const f = { arabic: String(v), value: String(v), roman: roman(v), Roman: roman(v, true), alph: alpha(v), Alph: alpha(v, true) };
          return res(f[name], a.end);
        }

        // --- bibliography entries --------------------------------------------

        case 'bibitem':
          return res('', readArg(src, readOpt(src, i) ? readOpt(src, i).end : i).end);
        case 'bibinfo': case 'bibfield': case 'href@noop': {
          if (!this.inBibliography || this.macros[name]) break;
          // The first group is an internal field name (or unused link target).
          const field = readArg(src, i);
          const value = readArg(src, field.end);
          return res(this.flow(value.content, true), value.end);
        }
        case 'natexlab': case 'bibnamefont': case 'bibfnamefont': case 'citenamefont': {
          if (!this.inBibliography || this.macros[name]) break;
          // Keep the year disambiguator and the actual names, not print styling.
          const value = readArg(src, i);
          return res(this.flow(value.content, true), value.end);
        }
        case 'BibitemOpen':
          if (this.inBibliography && !this.macros[name]) return res('', i);
          break;
        case 'BibitemShut': {
          if (!this.inBibliography || this.macros[name]) break;
          const a = readArg(src, i);
          if (a.content.trim() === 'NoStop') return res('.', a.end);
          if (a.content.trim() === 'Stop') return res('', a.end);
          break;
        }
        case 'Eprint': {
          if (!this.inBibliography || this.macros[name]) break;
          return this.command('href', src, i, inline);
        }
      }

      // --- not in the switch: counters, user macros, lengths, unknown commands 

      if (name.startsWith('the') && this.counters[name.slice(3)]) return res(escapeHtml(this.fmt(name.slice(3))), i);

      // plain TeX count registers (\newcount\EqNo, \EqNo=0, \global\advance\EqNo by 1,
      // \the\EqNo): kept in this.counts, which formulas share (see countMacros); TeX
      // shows none of it but what \the and \number give. An assignment is local to its
      // group ({…}, an environment, a formula) unless \global comes first (setCount).
      if (name === 'newcount' && !this.macros.newcount) {
        const t = readToken(src, i);
        if (/^\\[A-Za-z@]+$/.test(t.tok)) {
          const n = t.tok.slice(1);
          (this.registers || (this.registers = new Set())).add(n);
          // (what \let made of the name before is gone)
          if (this.macros[n] && this.macros[n].let) delete this.macros[n];
          this.counts = this.counts || {};
          // a new register; if a \let name still holds the old one under this key, the new
          // one gets a key of its own (\let\saved\n \let\n\relax \newcount\n)
          if (this.registerAliases) this.registerAliases.delete(n);
          if (this.registerAliases && [...this.registerAliases.values()].includes(n)) {
            let k = 2;
            while (Object.prototype.hasOwnProperty.call(this.counts, `${n}@${k}`)) k++;
            this.registerAliases.set(n, `${n}@${k}`);
            this.counts[`${n}@${k}`] = 0;
          } else this.counts[n] = 0;
          this._katexMacros = null;
          return res('', t.end);
        }
      }
      // \global before an assignment to a register (before anything else \global is
      // left to what handled it until now)
      // (and before \setbox: the box lasts past the group, see setBox)
      if (name === 'global' && !this.macros.global && !this.macros.setbox && /^\s*\\setbox(?![A-Za-z@])/.test(src.slice(i, i + 40))) {
        this.countGlobalNext = true;
        return res('', i);
      }
      if (name === 'global' && !this.macros.global && /^\s*\\epsf[xy]size(?![A-Za-z@])/.test(src.slice(i, i + 40))) {
        this.countGlobalNext = true;
        return res('', i);
      }
      if (name === 'global' && !this.macros.global && this.registers) {
        let t = readToken(src, i);
        // a macro of the paper's that starts with the assignment (\def\bump{\advance\n by1}:
        // \global\bump, or \def\bump#1{\advance\n by#1}: \global\bump{1}) is looked through,
        // as TeX reads on to the assignment
        for (let k = 0, mac; k < 8 && /^\\[A-Za-z@]+$/.test(t.tok) && (mac = this.macros[t.tok.slice(1)]) && typeof mac.body === 'string'; k++) {
          const look = readToken(mac.body, skipInline(mac.body, 0));
          const next = /^\\(?:advance|multiply|divide)$/.test(look.tok) ? readToken(mac.body, look.end).tok : '';
          if (this.registers.has(look.tok.slice(1)) || this.registers.has(next.slice(1))) {
            this.countGlobalNext = true;
            return res('', i);
          }
          t = { tok: look.tok, end: t.end };
        }
        t = readToken(src, i);
        const after = /^\\(?:advance|multiply|divide)$/.test(t.tok) ? readToken(src, t.end).tok : '';
        if (this.registers.has(t.tok.slice(1)) || this.registers.has(after.slice(1))) {
          this.countGlobalNext = true;
          return res('', i);
        }
      }
      if (this.registers) {
        if (this.registers.has(name) && !this.macros[name]) {
          const v = this.countNumber(src, i);
          const global = this.takeGlobal();
          if (!v) return res('', i);
          this.setCount(name, v.value, global);
          return res('', v.end);
        }
        if (/^(?:advance|multiply|divide)$/.test(name) && !this.macros[name]) {
          const t = readToken(src, i);
          const r = this.registers.has(t.tok.slice(1)) && this.regName(t.tok.slice(1));
          if (r) {
            const by = /^\s*by/i.exec(src.slice(t.end, t.end + 8));
            const v = this.countNumber(src, by ? t.end + by[0].length : t.end);
            const global = this.takeGlobal();
            if (v) {
              const was = this.counts[r] || 0;
              // (r is the register's own key already: not looked up again, \let\n\m may have moved \n)
              this.setRegister('c:' + r, name === 'advance' ? was + v.value : name === 'multiply' ? was * v.value : v.value ? Math.trunc(was / v.value) : was, global);
              return res('', v.end);
            }
          }
        }
        if ((name === 'the' || name === 'number') && !this.macros[name]) {
          const t = readToken(src, i);
          if (this.registers.has(t.tok.slice(1))) return res(String(this.counts[this.regName(t.tok.slice(1))] || 0), t.end);
          // (\the\count255 too: a numbered register)
          if (t.tok === '\\count') {
            const v = this.countNumber(src, i);
            if (v) return res(String(v.value), v.end);
          }
        }
      }
      // --- more text commands not in the switch: \special, box registers ------

      // \special{…}: for the DVI driver, nothing to show (but see specialPicture)
      if (name === 'special' && !this.macros.special && src[skipInline(src, i)] === '{') {
        const a = readArg(src, i);
        const file = specialPicture(a.content);
        return res(file ? this.flow(`\\includegraphics{${file}}`, true) : '', a.end);
      }
      // box registers in text: \setbox0=\hbox{…} shows nothing where it is set; \box0
      // and \copy0 (\unhbox, \unhcopy) show what it holds (\box empties it). As in TeX
      // the box is made where it is set, once, as a group of its own; reading it shows
      // what was made then. Local to the group, like counts.
      if (name === 'setbox' && !this.macros.setbox) {
        const m = /^\s*(\d+|\\[A-Za-z@]+)\s*=?\s*\\(?:hbox|vbox|vtop)(?![A-Za-z@])(?:\s*(?:to|spread)[^{]*)?\s*(?=\{)/.exec(src.slice(i));
        if (m) {
          const g = readGroup(src, i + m[0].length);
          const global = this.takeGlobal();
          // (formulas get the same typeset box, see textBoxes)
          this.setBox(m[1], { html: this.countGroup(() => this.flow(g.content, true)) }, global);
          return res('', g.end);
        }
      }
      if (/^(?:box|copy|unhbox|unhcopy|unvbox|unvcopy|usebox)$/.test(name) && !this.macros[name] && this.boxes) {
        // (\usebox{\name} as \copy\name)
        const m = name === 'usebox' ? /^\s*\{\s*(\d+|\\[A-Za-z@]+)\s*\}|^\s*(\d+|\\[A-Za-z@]+)/.exec(src.slice(i)) : /^\s*(\d+|\\[A-Za-z@]+)/.exec(src.slice(i));
        if (m && m[1] === undefined) m[1] = m[2];
        if (m && Object.prototype.hasOwnProperty.call(this.boxes, m[1])) {
          const content = this.boxes[m[1]];
          // \box leaves the register void (null), which shows nothing
          if (/^(?:box|unhbox|unvbox)$/.test(name)) this.voidBox(m[1]);
          // (the space after a number or a name ends it; after \usebox{…} it is the text's)
          const end = /\}$/.test(m[0]) ? i + m[0].length : skipInline(src, i + m[0].length);
          return res(content == null ? '' : content.html, end);
        }
      }

      // a thmtools restatable theorem shown again: \name numbers it anew, \name* repeats the
      // numbers of the last \name (or of the restatable environment), see restate
      if (this.restated && this.restated[name] && !this.macros[name]) {
        const star = readStar(src, i);
        return res(this.restate(name, !star.star), star.end, { block: true });
      }

      // A parameter's macro in text: its value, which a slider changes
      if (this.paramCs && this.paramCs.has(name) && !this.inPicture && this.macros[name] && !this.macros[name].nargs) {
        return res(`<span class="tg-value" data-tg-param="${escapeHtml(name)}">${this.flow(this.macros[name].body, true)}</span>`, i);
      }

      if (this.macros[name]?.muskip) {
        const length = /^\s*=?\s*([+-]?\s*(?:\d+(?:[.,]\d*)?|[.,]\d+))\s*mu(?![A-Za-z@])/.exec(src.slice(i));
        if (length) {
          this.macros[name] = { ...this.macros[name], body: length[1].replace(/\s/g, '').replace(',', '.') + 'mu' };
          this._katexMacros = null;
          return res('', skipGlue(src, i));
        }
      }
      // Scientific Word's pictures (tcilatex): \FRAME{ftbpFU}{w}{h}{depth}{\Qcb{caption}}
      // {\Qlb{label}}{name}{\special{… filename 'fig.gif' …}} is a figure; tcilatex's own
      // \FRAME builds it from boxes and driver specials, which draw nothing here
      if (name === 'FRAME' && this.macros.FRAME && /\\(?:IFRAME|DFRAME|GRAPHIC|QCBOptA)(?![A-Za-z@])/.test(this.macros.FRAME.body)) {
        const args = [];
        let end = i;
        for (let k = 0; k < 8 && src[skipInline(src, end)] === '{'; k++) {
          const a = readArg(src, end);
          args.push(a.content);
          end = a.end;
        }
        if (args.length === 8) {
          const unwrap = (text, cs) => {
            const m = new RegExp(String.raw`^\s*\\${cs}\s*\{([\s\S]*)\}\s*$`).exec(text);
            return (m ? m[1] : text).trim();
          };
          const file = specialPicture(args[7]) || args[6].trim();
          const width = /^[\d.]+(?:in|cm|mm|pt)$/.test(args[1].trim()) ? `[width=${args[1].trim()}]` : '';
          const picture = `\\includegraphics${width}{${file}}`;
          const caption = unwrap(args[4], 'Qcb');
          const label = unwrap(args[5], 'Qlb');
          if (!/f/.test(args[0])) return res(this.flow(picture, true), end);
          const body = `\\begin{figure}\\centering ${picture}${caption ? `\\caption{${caption}}` : ''}${label ? `\\label{${label}}` : ''}\\end{figure}`;
          return res(this.flow(body, inline), end, { block: !inline });
        }
      }
      // User macros used in text.
      if (this.macros[name]) {
        const mac = this.macros[name];
        // another name for a command of ours, as in \newcommand{\newcom}{\newcommand}
        // or \let\eps\varepsilon: that command, reading its own arguments
        const alias = !mac.nargs && !mac.delims && /^\s*\\([A-Za-z@]+)\s*$/.exec(mac.body);
        if (alias && alias[1] !== name && !this.isMathBody(mac.body, 0) && !this.macros[alias[1]] && !this.isCond(alias[1])) return this.command(alias[1], src, i, inline);
        const listEnd = this.defineLetterList(mac, src, i);
        if (listEnd !== null) return res('', listEnd);
        return this.expandMacro(mac, src, i, inline, name);
      }

      // Page-layout lengths and plain TeX spacing (\textwidth 16cm, \vskip 2pt plus 1pt):
      // nothing to show, and their sizes must not end up in the text.
      if (TEX_LENGTHS.has(name) || TEX_SKIPS.has(name)) return res('', skipGlue(src, i));
      if (name === 'newblock') return res(' ', i);
      if (name === 'romannumeral' || name === 'uppercase') {
        const m = /^\s*(?:\\expandafter\s*)?(\{\s*\\romannumeral\s*)?(\d+)\s*(\})?/.exec(src.slice(i));
        if (m && (name === 'romannumeral' ? !m[1] : m[1] && m[3])) {
          const r = roman(+m[2]);
          return res(name === 'uppercase' ? r.toUpperCase() : r, i + m[0].length);
        }
      }
      if (name === 'centerline') {
        const a = readArg(src, i);
        if (a) return res(`<span class="center" style="display:block">${this.flow(a.content, true)}</span>`, a.end);
      }
      if (name === 'parbox' && !this.macros.parbox) {
        // \parbox[pos][height][inner]{width}{text}: the text, without the width
        let j = i;
        for (let k = 0; k < 3; k++) { const o = readOpt(src, skipInline(src, j)); if (!o) break; j = o.end; }
        const w = readArg(src, j);
        const k = w ? skipInline(src, w.end) : -1;
        if (w && src[k] === '{') {
          const g = readGroup(src, k);
          // (its text is a group: \n=7 in it is gone after it)
          return res(`<span class="parbox">${this.countGroup(() => this.flow(g.content, true))}</span>`, g.end);
        }
      }

      if (name === 'multirow' && !this.macros.multirow) {
        // \multirow away from the start of a table cell: its text only
        const mr = multirowArgs(src, i);
        if (mr) return res(this.flow(mr.text, true), mr.end);
      }

      // Unknown command: drop the name, show its arguments (a name made by \csname
      // that nothing handles is \relax: nothing is read)
      if (probe) return res('', i, { relax: true });
      let j = readStar(src, i).end;
      let html = '';
      for (;;) {
        const o = readOpt(src, j);
        if (o) { j = o.end; continue; }
        const k = skipInline(src, j);
        if (src[k] !== '{') break;
        const g = readGroup(src, k);
        html += this.flow(g.content, true);
        j = g.end;
      }
      if (!this.known) this.warnings.push(`Unknown command \\${name}.`);
      return res(html, j);
    }

    /** The words of text once argument-free macros are expanded (null if anything else is left). */
    plainWords(text) {
      let out = text;
      for (let k = 0; k < 20 && /\\[A-Za-z@]+/.test(out); k++) {
        let stuck = false;
        out = out.replace(/\\([A-Za-z@]+)\s*/g, (all, n) => {
          const m = this.macros[n];
          if (m && !m.nargs && m.body != null && !m.def) return m.body;
          stuck = true;
          return all;
        });
        if (stuck) return null;
      }
      // (spaces inside the braces count, as in ifthen: {draft } is not {draft})
      return /[\\{}$]/.test(out) ? null : out;
    }

    /** ifthen's test in text: \equal, \isempty, \not, \AND, \OR; null when it can't be decided. */
    ifthenText(test) {
      let i = 0;
      // ifthen groups its tests with \( … \)
      const TOKEN = /^\s*(\\[A-Za-z]+|\\?\(|\\?\))/;
      const word = () => { const m = TOKEN.exec(test.slice(i)); return m ? m[1].replace(/^\\/, '') : null; };
      const take = () => { i += TOKEN.exec(test.slice(i))[0].length; };
      let disjunction;
      const atom = () => {
        const w = word();
        if (w === 'not' || w === 'NOT') { take(); const v = atom(); return v === null ? null : !v; }
        if (w === '(') { take(); const v = disjunction(); if (v === null || word() !== ')') return null; take(); return v; }
        if (w === 'equal' || w === 'isempty') {
          take();
          const x = readArg(test, i);
          const a = this.plainWords(x.content);
          if (w === 'isempty') { i = x.end; return a === null ? null : a === ''; }
          const y = readArg(test, x.end);
          i = y.end;
          const b = this.plainWords(y.content);
          return a === null || b === null ? null : a === b;
        }
        return null;
      };
      // \AND and \OR have no precedence in ifthen: read left to right
      disjunction = () => {
        let v = atom();
        for (let w = word(); v !== null && (w === 'AND' || w === 'OR'); w = word()) { take(); const b = atom(); v = b === null ? null : w === 'AND' ? v && b : v || b; }
        return v;
      };
      const v = disjunction();
      return v !== null && !test.slice(i).trim() ? v : null;
    }

    /** Run the test of a conditional that starts at i; returns where reading goes on. */
    conditional(name, src, i) {
      let value = false;
      let j = i;
      switch (name) {
        case 'iftrue': case 'ifhmode': value = true; break;
        case 'iffalse': case 'ifmmode': case 'ifinner': case 'ifvmode': break;
        case 'ifx': {
          // \expandafter\ifx\csname foo\endcsname\relax: an unknown name made by
          // \csname means \relax
          const csname = (from) => {
            const t = readToken(src, from);
            if (t.tok !== '\\csname') return { tok: t.tok, mean: this.meaning(t.tok), end: t.end };
            const e = src.indexOf('\\endcsname', t.end);
            if (e < 0) return { tok: t.tok, mean: 'csname', end: t.end };
            const name = src.slice(t.end, e).trim();
            return { tok: '\\' + name, mean: this.macros[name] || (this.registers && this.registers.has(name)) ? this.meaning('\\' + name) : 'prim:relax', end: e + '\\endcsname'.length };
          };
          const a = csname(j);
          const b = csname(a.end);
          j = b.end;
          value = a.tok === b.tok || a.mean === b.mean;
          break;
        }
        case 'if': case 'ifcat': {
          const a = readToken(src, j);
          const b = readToken(src, a.end);
          j = b.end;
          value = a.tok === b.tok;
          break;
        }
        case 'ifdefined': {
          const a = readToken(src, j);
          j = a.end;
          value = this.meaning(a.tok) !== 'undefined';
          break;
        }
        case 'ifcsname': {
          const e = src.indexOf('\\endcsname', j);
          if (e >= 0) {
            // (one of the paper's registers is defined too: \ifcsname n\endcsname)
            const cs = src.slice(j, e).trim();
            value = !!this.macros[cs] || !!(this.registers && this.registers.has(cs));
            j = e + '\\endcsname'.length;
          }
          break;
        }
        case 'ifnum': case 'ifodd': {
          // (a number may be one of the paper's count registers: \ifnum\EqNo>2)
          const readNumber = (s, k) => (this.registers && this.countNumber(s, k)) || readNumberText(s, k);
          const a = readNumber(src, j);
          if (!a) break;
          if (name === 'ifodd') { value = a.value % 2 !== 0; j = a.end; break; }
          const rel = /^\s*([<=>])/.exec(src.slice(a.end, a.end + 8));
          const b = rel && readNumber(src, a.end + rel[0].length);
          if (b) {
            value = rel[1] === '<' ? a.value < b.value : rel[1] === '>' ? a.value > b.value : a.value === b.value;
            j = b.end;
          }
          break;
        }
        case 'ifcase': {
          const a = (this.registers && this.countNumber(src, j)) || readNumber(src, j);
          let n = a ? a.value : 0;
          j = a ? a.end : j;
          while (n-- > 0) {
            const s = skipConditional(src, j, true, this.isCond);
            if (!s) return j;
            j = s.end;
            if (s.at !== 'or') break;
          }
          return j;
        }
        default:
          value = !!this.flags.get(name);
      }
      if (value) return j;
      const s = skipConditional(src, j, true, this.isCond);
      return s ? s.end : j;
    }

    /** What a token means, for \ifx: equal strings mean the same thing. */
    meaning(tok) {
      for (let k = 0; k < 8 && tok[0] === '\\'; k++) {
        const name = tok.slice(1);
        if (name === 'undefined' || name === '@undefined') return 'undefined';
        if (name === 'empty' || name === '@empty') return 'macro:0:';
        const m = this.macros[name];
        // (a register under a \let name means the register itself: \ifx\saved\n)
        if (!m && this.registers && this.registers.has(name)) return 'prim:' + this.regName(name);
        if (!m) return this.isCond(name) || name in SYMBOLS || NOOPS.has(name) || name in TEXT_STYLES || name in SECTIONS ? 'prim:' + name : 'undefined';
        // \let\a\b: \a means what \b means
        if (m.let) { tok = m.body; continue; }
        return `macro:${m.nargs}:${m.delims ? m.delims.join('#') : ''}:${m.body}`;
      }
      return 'char:' + tok;
    }

    // A filename is not formatted text: grouping braces are transparent,
    // escaped punctuation is literal, and simple macros can supply stems.
    // Leave unsupported or unbalanced input to the original lookup.
    graphicsFilename(name) {
      if (!/[\\{}]/.test(name)) return name;
      let budget = 96;
      let valid = true;
      const active = new Set();
      const macros = this.macros;
      // \newcommand{\figdir}{figs/} and \newcommand{\si}[1]{#1} in names: \figdir\si{plot}
      function expand(src) {
        let depth = 0;
        let out = '';
        const re = /\\([A-Za-z@]+)[ \t\r\n]*|\\([\s\S])|[{}]/g;
        let last = 0;
        for (let t; valid && (t = re.exec(src)); ) {
          out += src.slice(last, t.index);
          last = re.lastIndex;
          const [token, cmd, symbol] = t;
          if (token === '{') { depth++; continue; }
          if (token === '}') { if (--depth < 0) valid = false; continue; }
          if (symbol && /[_#%&\x24{} ]/.test(symbol)) { out += symbol; continue; }
          const m = cmd && Object.hasOwn(macros, cmd) && macros[cmd];
          if (!m || m.nargs > 9 || m.def !== null && m.def !== undefined || m.delims || m.xparse || m.body.length > 4096 || active.has(cmd) || budget <= 0) {
            valid = false;
            break;
          }
          const args = [];
          for (let k = 0; k < m.nargs; k++) {
            const g = readArg(src, last);
            args.push(g.content);
            last = g.end;
          }
          re.lastIndex = last;
          budget--;
          active.add(cmd);
          out += expand(putArgs(m.body, args));
          active.delete(cmd);
        }
        out += src.slice(last);
        if (depth !== 0) valid = false;
        return out;
      }
      const expanded = expand(name);
      return valid ? expanded : name;
    }

    defineLetterList(iterator, src, i) {
      // A delimited literal-list iterator used by old math preambles. Match
      // the whole idiom, not the macro's name; no arbitrary \csname, loop, or
      // macro body is evaluated. All other macros follow the normal path.
      if (iterator.nargs !== 1 || iterator.def !== null || iterator.delims || !/\\csname\s+[A-Za-z@]+#1/.test(iterator.body)) return null;
      const template = /^\\expandafter\\def\\csname(?<prefix>[A-Za-z@]+)#1\\endcsname##1\{\\def\\(?<item>[A-Za-z@]+)\{##1\}\\ifx\\\k<item>\\(?<stop>[A-Za-z@]+)\\def\\(?<next>[A-Za-z@]+)\{\\relax\}\\else\\csname#1\\endcsname\{##1\}\\def\\\k<next>\{\\csname\k<prefix>#1\\endcsname\}\\fi\\\k<next>\}\\csname\k<prefix>#1\\endcsname$/;
      const form = template.exec(iterator.body.replace(/\s+/g, ''));
      const stop = form && this.macros[form.groups.stop];
      if (!stop || stop.nargs || stop.delims || stop.body.trim() !== ';') return null;
      const call = readArg(src, i);
      const list = /^\s*([A-Za-z]{1,52});/.exec(src.slice(call.end, call.end + 128));
      const apply = /^[A-Za-z@]+$/.test(call.content.trim()) && this.macros[call.content.trim()];
      if (!list || !apply || apply.nargs !== 1 || apply.def !== null || apply.delims) return null;
      const spec = /^\\expandafter\\def\\csname([A-Za-z@]+)#1\\endcsname\{\{\\(mathcal|mathbb|mathbf|mathsf|mathfrak|mathrm|mathit|cal|bf|sf)#1\}\}$/.exec(apply.body.replace(/\s+/g, ''));
      if (!spec) return null;
      const font = ({ cal: 'mathcal', bf: 'mathbf', sf: 'mathsf' })[spec[2]] || spec[2];
      for (const ch of list[1]) {
        const name = spec[1] + ch;
        if (!this.lockedDef(name) && !TG_COMMANDS.has(name)) this.macros[name] = { nargs: 0, def: null, body: '\\' + font + '{' + ch + '}' };
      }
      this._katexMacros = null;
      return call.end + list[0].length;
    }

    expandMacro(m, src, i, inline, name, nameEnd = i) {
      if (m.xparse) {
        const read = readXparseArgs(m.xparse, src, i);
        return this.expandMacro({ nargs: 0, def: null, body: xparseBody(m.body, read.args) }, src, read.end, inline, name, i);
      }
      const args = [];
      let j = i;
      if (m.delims) {
        // \def with delimited parameters: each argument runs up to the text
        // that follows it in the definition.
        const lead = m.delims[0];
        const at = skipWhite(src, j);
        if (lead) {
          if (!src.startsWith(lead, at)) return { html: '', end: j };
          j = at + lead.length;
        }
      }
      for (let k = 0; k < m.nargs; k++) {
        const stop = m.delims && m.delims[k + 1];
        if (stop) {
          const e = findDelim(src, j, stop);
          // TeX ends a (non-\long) macro's argument at a paragraph: a delimiter
          // only found after a blank line is a runaway argument (package code such
          // as breqn's \expandafter\@tempa\end{#1}\@nil, which takes its text from
          // an expansion), so the macro is left out rather than eat the paper
          if (!m.long && /\n[ \t]*\n|\\par(?![A-Za-z@])/.test(src.slice(j, e))) return { html: '', end: i };
          args.push(src.slice(j, e).trim());
          j = Math.min(src.length, e + stop.length);
          continue;
        }
        if (k === 0 && m.def !== null) {
          const o = readOpt(src, j);
          args.push(o ? o.content : m.def);
          if (o) j = o.end;
          continue;
        }
        const a = readArg(src, j);
        args.push(a.content);
        j = a.end;
      }
      // A macro that calls itself (often package code that wraps the old
      // meaning of a command we cannot keep apart, as \let\old\cmd then
      // \def\cmd{...\old...}) would expand forever, or exponentially often
      // when it calls itself twice. Stop at a few nested expansions of the same
      // macro, and after a generous number of expansions in all. A macro that
      // redefines itself and then runs (package loops like \edef\x{…\x}\x)
      // is a new definition each time, so count by name; and stop at a depth
      // the browser's stack (smaller in a worker) can hold whatever the macros.
      const key = name || m;
      const open = this.expanding.get(key) || 0;
      if (open >= MACRO_NESTING || this.nesting >= MACRO_DEPTH || ++this.expansions > MACRO_EXPANSIONS) {
        if (!this.expansionWarned) {
          this.expansionWarned = true;
          this.warnings.push('A macro expands without end; its deeper expansions are left out.');
        }
        return { html: '', end: j };
      }
      this.expanding.set(key, open + 1);
      this.nesting++;
      try {
        let body = putArgs(m.body, args);
        // TeX skips spaces after a control word that read no arguments
        const after = { src, end: j, skip: j === nameEnd && /^[A-Za-z@]/.test(name || '') };
        // a chosen branch may end with another peek: \peek_meaning:NTF .{…}{\peek_catcode:NTF a{…}{…}}
        for (let peek, guard = 0; guard < 8 && (peek = peekTail(body)); guard++) {
          const r = this.resolvePeek(peek, after);
          if (!r) break;
          body = body.slice(0, peek.at) + r.branch;
          j = after.end = r.end;
        }
        // one that can't be decided (a control-sequence test, or text out of reach) is shown as written
        const undecided = peekTail(body);
        if (undecided) {
          this.warnings.push('An expl3 look-ahead (\\peek_…) could not be decided; it is shown as written.');
          const code = `<code class="tex-undecided">${escapeHtml(body.slice(undecided.at))}</code>`;
          return { html: this.flow(body.slice(0, undecided.at), true) + code, end: j };
        }
        this.peekAfter.push(after);
        try {
          // Math-only macros (\R -> \mathbb{R}) are sometimes used in text; TeX
          // would complain, we just render them as math.
          if (this.isMathBody(body, 0)) return { html: this.inlineMath(body), end: j };
          return { html: this.flow(body, true), end: j };
        } finally {
          this.peekAfter.pop();
        }
      } finally {
        this.expanding.set(key, open);
        this.nesting--;
      }
    }

    /**
     * The branch of an expl3 peek that ends a macro body, decided by what
     * follows the macro in the text: { branch, end } (end moved past a removed
     * token), or null when that can't be told. A macro at the very end of
     * another macro's body looks at what follows the outer one.
     */
    resolvePeek(p, after) {
      let ctx = after;
      let k = ctx.end;
      for (let level = this.peekAfter.length; ; ) {
        if (ctx.skip || p.spaces) k = skipWhite(ctx.src, k);
        if (k < ctx.src.length || !level) break;
        if (p.remove) return null; // can't take a token out of the outer text
        ctx = this.peekAfter[--level];
        k = ctx.end;
      }
      const yes = peekMatch(p, ctx.src[k]);
      if (yes === null) return null;
      const end = yes && p.remove && ctx === after ? k + 1 : after.end;
      return { branch: p.branches[yes ? 'T' : 'F'], end };
    }

    /**
     * Whether a macro body only makes sense as math, directly or through
     * another user macro (\newcommand{\RR}{\R}). Bodies that switch to math
     * themselves ($…$, \ensuremath) or hold links are left as text.
     */
    isMathBody(body, depth, seen) {
      if (/\$|\\\(|(?<!\\)\\\[|\\(?:ensuremath|url|href|text[a-z]*|begin|(?:sub)*section|paragraph|chapter|item)(?![A-Za-z])/.test(body)) return false;
      // a macro that defines others (\expandafter\newcommand\csname c#1\endcsname{\mathcal{#1}}) draws nothing
      if (/\\(?:(?:re)?newcommand|providecommand|DeclareRobustCommand|[gex]?def|DeclareMathOperator)(?![A-Za-z@])/.test(body)) return false;
      // keys of labels, references and citations are names, not maths (sec:related_work)
      // (twice: \hyperref[key]{Figure~\ref*{key}} holds a reference)
      for (let k = 0; k < 2; k++) body = body.replace(/\\(?:label|[cC]?ref|eqref|autoref|pageref|hyperref|cite[a-zA-Z]*|nocite|includegraphics|input|include)\*?\s*(?:\[[^\]]*\]\s*)*\{[^{}]*\}/g, '');
      // a label key passed on to another macro (\figref{x} as \HLink{Figure}{fig:x}) is a name too
      body = body.replace(/\{[A-Za-z]{2,}:[A-Za-z0-9_:.\-]*\}/g, '{}');
      // expl3 names (\peek_meaning:NTF) are code, not subscripts
      body = body.replace(/\\[A-Za-z@]+(?:_[A-Za-z@]+)+:[A-Za-z]*/g, '');
      // a maths command the paper redefined counts for what its new body is (\def\ni{\noindent}),
      // which the walk below looks into
      // (a \let copy keeps the meaning it was given: \let\oldsum\sum is \sum even after \def\sum{\oldsum})
      if (MATH_ONLY.test(body.replace(/\\([A-Za-z@]+)/g, (t, name) => {
        const mac = this.macros[name];
        return !mac ? t : mac.let && typeof mac.body === 'string' ? mac.body : '';
      }))) return true;
      if (depth > 8) return false;
      // Each macro is looked into once: package code (an author's own copy of
      // a .sty) has macros that use many others, and walking every path
      // through them takes exponential time.
      seen = seen || new Set();
      const re = /\\([A-Za-z@]+)/g;
      let m;
      while ((m = re.exec(body))) {
        if (seen.has(m[1])) continue;
        seen.add(m[1]);
        const mac = this.macros[m[1]];
        if (mac && this.isMathBody(mac.body, depth + 1, seen)) return true;
      }
      return false;
    }

    // --- footnotes, citations, title, toc ----------------------------------

    /**
     * A footnote; its mark is the next number, or for `symbol` (\thanks in the
     * title) the next of LaTeX's footnote symbols, which leave the numbers alone.
     */
    footnote(text, symbol, given) {
      this.footnotes.push(null);
      const k = this.footnotes.length;
      if (symbol) (this.fnSymbols || (this.fnSymbols = []))[k - 1] = FN_SYMBOLS[this.fnSymbols.filter(Boolean).length % FN_SYMBOLS.length];
      else {
        // the footnote counter (\setcounter{footnote}, reset by chapters in books,
        // \thefootnote redefined); \footnote[7]{…} sets that number and steps nothing
        if (given != null && /^\s*\d+\s*$/.test(given)) {
          // \footnote[7]: that number in the look of \thefootnote, the counter left as it was
          const c = this.counters.footnote;
          const value = c.value;
          c.value = parseInt(given, 10);
          (this.fnMarks || (this.fnMarks = []))[k - 1] = this.fmt('footnote');
          c.value = value;
        }
        else {
          this.step('footnote');
          (this.fnMarks || (this.fnMarks = []))[k - 1] = this.fmt('footnote');
        }
      }
      // a \label in the note gives the note's number
      const saved = this.target;
      this.target = { num: this.fnLabel(k), kind: 'footnote', id: `fn-${k}`, name: '' };
      try {
        // (the note is a group: \n=7 in it is gone after it)
        this.footnotes[k - 1] = this.countGroup(() => this.flow(text, true));
      } finally {
        this.target = saved;
      }
      return `<sup class="fn"><a href="#fn-${k}" id="fnref-${k}">${escapeHtml(this.fnLabel(k))}</a></sup>`;
    }

    /** The mark of footnote k (from 1): its symbol, or its number among the numbered ones. */
    fnLabel(k) {
      const syms = this.fnSymbols || [];
      if (syms[k - 1]) return syms[k - 1];
      if (this.fnMarks && this.fnMarks[k - 1]) return this.fnMarks[k - 1];
      return String(k - syms.slice(0, k - 1).filter(Boolean).length);
    }

    /**
     * natbib's author-year forms when every key has an author-year label (see
     * bibliography): \citet "Jones et al. (2019)", \citep "(Jones et al., 2019)",
     * \citealt, \citealp without the parentheses, \citeauthor, \citeyear,
     * \citeyearpar; a star gives the full list of names, a capital the first
     * letter up. \cite is \citet, \parencite and \autocite are \citep. null otherwise.
     */
    citeAuthorYear(name, star, keys, note, pre) {
      const table = this.known ? this.known.cites : this.cites;
      const list = keys.split(',').map((k) => k.trim()).filter(Boolean);
      if (!list.length || !list.every((k) => table[k] && table[k].year)) return null;
      const form = { cite: 't', citet: 't', textcite: 't', citep: 'p', parencite: 'p', autocite: 'p', citealt: 'alt', citealp: 'alp',
        citeauthor: 'author', citeyear: 'year', citeyearpar: 'yearpar' }[name.toLowerCase()];
      if (list.some((k) => table[k].numeric) && !['author', 'year', 'yearpar'].includes(form)) return null;
      const up = /^[A-Z]/.test(name);
      const who = (c, k) => {
        const n = escapeHtml(star && c.longAuthor ? c.longAuthor : c.author);
        return up && k === 0 ? n.charAt(0).toUpperCase() + n.slice(1) : n;
      };
      const post = note && note.trim() ? this.flow(note, true) : '';
      const before = pre && pre.trim() ? this.flow(pre, true) + ' ' : '';
      const link = (c, text) => `<a href="#${c.id}">${text}</a>`;
      const last = list.length - 1;
      const parts = list.map((k, n) => {
        const c = table[k];
        const year = escapeHtml(c.year);
        switch (form) {
          case 't': return n === last && post ? `${link(c, who(c, n))} (${year}, ${post})` : link(c, `${who(c, n)} (${year})`);
          case 'alt': return link(c, `${who(c, n)} ${year}`);
          case 'author': return link(c, who(c, n));
          case 'year': case 'yearpar': return link(c, year);
          default: return link(c, `${who(c, n)}, ${year}`);
        }
      });
      const tail = post && form !== 't' ? `, ${post}` : '';
      const body = parts.join(form === 'author' || form === 'year' || form === 'yearpar' ? ', ' : '; ');
      const out = form === 'p' || form === 'yearpar' ? `(${before}${body}${tail})` : `${before}${body}${tail}`;
      return `<span class="cite">${out}</span>`;
    }

    citeHtml(keys, note, pre) {
      const table = this.known ? this.known.cites : this.cites;
      const parts = keys.split(',').map((k) => k.trim()).filter(Boolean).map((k) => {
        const c = table[k];
        if (!c) {
          if (this.known && Object.keys(table).length) this.warnings.push(`Undefined citation "${k}".`);
          return `<span class="cite-key">${escapeHtml(k)}</span>`;
        }
        return `<a href="#${c.id}">${escapeHtml(c.label)}</a>`;
      });
      if (note && note.trim()) parts.push(this.flow(note, true));
      const before = pre && pre.trim() ? this.flow(pre, true) + ' ' : '';
      return `<span class="cite">[${before}${parts.join(', ')}]</span>`;
    }

    titleBlock() {
      const m = this.meta;
      if (!m.title && !m.author) return '';
      let html = '<header class="title-block">';
      if (m.title) html += `<h1 class="doc-title">${this.flow(m.title, true)}</h1>`;
      if (m.author) {
        // A name, then lines of affiliation after \\ (in the text's own font, not the name's small capitals).
        const lineSep = (t, i) => {
          const b = /^\\\\\*?(?:\s*\[[^\]]*\])?/.exec(t.slice(i, i + 40));
          return b ? b[0].length : 0;
        };
        this.inAuthor = true;
        const authors = splitTop(m.author, commandSep('and')).map((a) => {
          const [name, ...lines] = splitTop(a.trim(), lineSep).map((l) => l.trim()).filter(Boolean);
          const affil = lines.map((l) => `<span class="affil">${this.flow(l, true)}</span>`).join('');
          return `<span class="author">${this.flow(name || '', true)}${affil}</span>`;
        });
        this.inAuthor = false;
        html += `<div class="authors">${authors.join('')}</div>`;
      }
      if (m.institute) {
        const and = commandSep('and'), at = commandSep('at');
        const rows = splitTop(m.institute, and).filter((s) => s.trim());
        const numbered = ['llncs', 'aa'].includes(this.documentClass) && rows.length > 1;
        this.inInstitute = true;
        const institutes = rows.map((s, j) => {
          const body = splitTop(s, at).map((line) => this.flow(line.trim(), true)).join('<br>');
          return (numbered ? `<sup>${j + 1}</sup> ` : '') + body;
        });
        this.inInstitute = false;
        html += `<div class="keywords institutes" style="margin-top:0.4em">${institutes.join('<br><br>')}</div>`;
      }
      const date = m.date === null ? this.options.today || formatToday() : this.flow(m.date, true);
      if (date) html += `<div class="doc-date">${m.date === null ? escapeHtml(date) : date}</div>`;
      return html + '</header>';
    }

    tocHtml() {
      const toc = this.known ? this.known.toc : [];
      if (!toc.length) return '';
      const items = toc
        .map((t) => `<li class="toc-l${t.level}"><a href="#${t.id}">${t.num ? `<span class="toc-num">${escapeHtml(t.num)}</span>` : ''}${t.title}</a></li>`)
        .join('');
      return `<nav class="toc"><h2>Contents</h2><ul>${items}</ul></nav>`;
    }

    // --- sectioning --------------------------------------------------------

    section(name, src, i) {
      const s = readStar(src, i);
      const o = readOpt(src, s.end);
      const a = readArg(src, o ? o.end : s.end);
      const title = this.flow(a.content, true);
      const id = this.newId('sec');
      const level = SECTIONS[name];
      let num = '';
      // LaTeX numbers a heading when its level (part -1, chapter 0, section 1, …) is at most
      // secnumdepth; chapters only in \mainmatter, and only in classes that have them
      const numbered = !s.star && level - 1 <= this.counters.secnumdepth.value &&
        (name !== 'chapter' || (this.topLevel === 'chapter' && this.mainmatter));
      let refNum = '';
      if (numbered) {
        this.step(name);
        num = this.fmt(name);
        refNum = this.refNum(name);
        // elsarticle: \ref to an appendix gives "Appendix A", as its heading says
        if (this.appendix && this.documentClass === 'elsarticle' && name === 'section') num = refNum = 'Appendix ' + num;
      }
      const kind = this.appendix && name === this.topLevel ? 'appendix' : name;
      // an unnumbered heading sets no number: a \label after it gives the number before it, as in the PDF
      const before = this.target;
      this.target = numbered || !before ? { num: refNum, kind, id, name: stripTags(title) }
        : Object.assign({}, before, { id, name: stripTags(title) });
      if (level >= 5) {
        const runNum = num ? `<span class="secnum">${escapeHtml(num)}</span>` : '';
        return { html: `<strong class="run-in" id="${id}">${runNum}${title}</strong> `, end: a.end, parbreak: true };
      }
      // The contents entry is itself a link: links in the title (\eqref, \cite) become plain text,
      // since a link inside a link breaks the entry apart.
      const tocTitle = (o ? this.flow(o.content, true) : title).replace(/<a\b[^>]*>|<\/a>/g, '');
      if (!s.star || level <= 2) {
        // ref: the number \ref prints, when the class writes more there than in the heading (REVTeX, IEEEtran "II-A")
        this.toc.push(refNum && refNum !== num ? { level, num, ref: refNum, title: tocTitle, id } : { level, num, title: tocTitle, id });
      }
      const tag = 'h' + Math.min(6, Math.max(1, level));
      // "Appendix A", as the PDF heads book appendices and those of amsart, amsproc and REVTeX
      const word = this.appendix && name === this.topLevel &&
        (name === 'chapter' || this.revtex || /^ams(?:art|proc)$/.test(this.documentClass || '')) ? 'Appendix ' : '';
      const prefix = num ? `<span class="secnum">${word}${escapeHtml(num)}</span>` : '';
      return { html: `<${tag} id="${id}" class="${name}">${prefix}${title}</${tag}>`, end: a.end, block: true };
    }

    caption(text) {
      const kind = this.floatKind || 'figure';
      if (this.subFloat && this.floatState) {
        // the float's own number, which its \caption (usually later) takes, then a, b, …
        const c = this.counters[kind];
        const letter = alpha(++this.floatState.sub);
        // as subcaption does: the first subcaption steps the float's counter, its \caption then does not
        if (!this.floatState.captioned && !this.floatState.reserved) { this.step(kind); this.floatState.reserved = true; }
        const base = this.fmt(kind);
        const id = this.newId(kind);
        this.target = { num: base + letter, kind, id, name: '' };
        return `<div class="caption subcaption" id="${id}"><span class="caption-head">(${letter})</span> ${this.countGroup(() => this.flow(text, true))}</div>`;
      }
      const reserved = this.floatState && this.floatState.reserved && !this.floatState.captioned;
      if (this.floatState) this.floatState.captioned = true;
      if (!reserved) this.step(kind);
      const num = this.fmt(kind);
      const id = this.newId(kind);
      const kindName = { table: 'Table', algorithm: 'Algorithm', listing: 'Listing' }[kind] || 'Figure';
      this.target = { num, kind, id, name: '' };
      return `<div class="caption" id="${id}"><span class="caption-head">${kindName} ${escapeHtml(num)}.</span> ${this.countGroup(() => this.flow(text, true))}</div>`;
    }

    // --- environments ------------------------------------------------------

    environment(name, src, i, inline) {
      const isVerbatim = this.verbatim.has(name);
      let body;
      let end;
      if (isVerbatim) {
        const close = src.indexOf(`\\end{${name}}`, i);
        const stop = close < 0 ? src.length : close;
        body = src.slice(i, stop);
        end = close < 0 ? src.length : close + name.length + 6;
      } else {
        const e = findEnvEnd(src, i, name);
        body = src.slice(i, e.contentEnd);
        end = e.end;
      }
      const saved = this.target;
      const html = this.environmentHtml(name, body, isVerbatim, inline);
      this.target = saved; // labels are scoped like TeX groups
      const isInline = name === 'math';
      return { html, end, block: !isInline };
    }

    environmentHtml(name, body, isVerbatim, inline) {
      if (isVerbatim) {
        let code = body;
        if (name === 'minted') code = code.replace(/^\s*(\[[^\]]*\])?\s*\{[^}]*\}/, '');
        if (name === 'lstlisting' || name === 'Verbatim') code = code.replace(/^\s*\[[^\]]*\]/, '');
        return `<pre class="verbatim"><code>${escapeHtml(code.replace(/^\n/, '').replace(/\s+$/, ''))}</code></pre>`;
      }
      if (name === 'math') return this.inlineMath(body);
      if (name === 'ytableau' && !this.envs?.ytableau) return this.inlineMath(`\\begin{ytableau}${body}\\end{ytableau}`);
      if (name === 'mathpar' && this.macros['mpr@inferrule']) {
        const o = readOpt(body, 0);
        const content = o ? body.slice(o.end) : body;
        const and = commandSep('and');
        return splitTop(content, (src, i) => and(src, i) || (src[i] === '\n' ? (/^\n[ \t]*\n/.exec(src.slice(i)) || [''])[0].length : 0))
          .filter((rule) => rule.trim()).map((rule) => this.displayMath('displaymath', rule)).join('\n');
      }
      if (MATH_ENVS.has(name)) return this.displayMath(name, body);
      if (this.enumLists.has(name)) return this.list(name, body);
      if ((name === 'equ' || name === 'equs') && !this.envs[name]) return this.mhequ(name, body);

      // AMS-TeX's \proclaim{Theorem 2.1} … \endproclaim and friends (see amsTex): the title as written
      if (name === 'texglassproclaim') {
        const style = readArg(body, 0);
        const title = readArg(body, style.end);
        return this.theorem('theorem', { title: title.content, counter: null, style: style.content.trim() }, body.slice(title.end));
      }
      if (name === 'proof' || name === 'texglassdemo') {
        const demo = name === 'texglassdemo' ? readArg(body, 0) : null;
        if (demo) body = `[${demo.content}]` + body.slice(demo.end);
        const o = readOpt(body, 0);
        const head = o ? this.flow(o.content, true) : 'Proof';
        const content = this.flow(o ? body.slice(o.end) : body, false);
        const hasQed = /class="qed"/.test(content);
        let html = attachHead(`<span class="proof-head">${head}.</span> `, content);
        // an AMS-TeX \demo ends where the author put \qed, if anywhere
        if (!hasQed && !demo) {
          const qed = '<span class="qed">∎</span>';
          html = html.endsWith('</p>') ? html.slice(0, -4) + qed + '</p>' : html + `<p class="qed-line">${qed}</p>`;
        }
        return `<div class="proof">${html}</div>`;
      }

      const thm = this.theoremDef(name);
      if (thm) return this.theorem(name, thm, body);

      if (this.envs[name]) {
        const e = this.envs[name];
        const args = [];
        let j = 0;
        for (let k = 0; k < e.nargs; k++) {
          if (k === 0 && e.def !== null) {
            const o = readOpt(body, j);
            args.push(o ? o.content : e.def);
            if (o) j = o.end;
            continue;
          }
          const a = readArg(body, j);
          args.push(a.content);
          j = a.end;
        }
        const sub = (s) => s.replace(/#(\d)/g, (_, d) => args[d - 1] || '');
        let begin = sub(e.begin);
        let finish = e.end;
        // \newenvironment{rem}{…\remx}{…\endremx}: another environment opened by its
        // command form, written here as \begin{remx} … \end{remx} so it is numbered and closed
        const inner = /\\([A-Za-z]+)(?![A-Za-z@])\s*$/.exec(begin.replace(/(\[[^\]]*\])\s*$/, ''));
        if (inner && inner[1] !== name && new RegExp(`\\\\end${inner[1]}(?![A-Za-z@])`).test(finish) &&
          // only environments the paper declared (or proof), and not when \X or \endX is the paper's own macro
          !this.macros[inner[1]] && !this.macros['end' + inner[1]] &&
          ((this.theorems && this.theorems[inner[1]]) || inner[1] === 'proof' || this.envs[inner[1]] || this.enumLists.has(inner[1]))) {
          const at = inner.index; // the opening command itself, not a \X… inside its [note]
          begin = `${begin.slice(0, at)}\\begin{${inner[1]}}${begin.slice(at + inner[1].length + 1)}`;
          finish = finish.replace(new RegExp(`\\\\end${inner[1]}(?![A-Za-z@])`), `\\end{${inner[1]}}`);
        }
        return `<div class="env env-${escapeHtml(name)}">${this.flow(begin + '\n' + body.slice(j) + '\n' + finish, false)}</div>`;
      }

      if (this.layoutOnly(name)) {
        return `<div class="env env-${escapeHtml(name.replace(/\*/g, ''))}">${this.flow(body.slice(layoutBodyStart(name, body, 0)), false)}</div>`;
      }

      switch (name) {
        case 'document':
          return this.flow(body, false);
        case 'tghide': // texglass.sty: in the PDF only
          return '';
        case 'empheq': {
          // empheq: \begin{empheq}[left=\empheqlbrace]{align} … numbered as that environment
          // (the box or brace around it is not drawn)
          const o = readOpt(body, 0);
          const a = readArg(body, o ? o.end : 0);
          const m = /^\s*([A-Za-z]+\*?)\s*(?:=\s*(\d+))?\s*$/.exec(a.content);
          if (!m || !MATH_ENVS.has(m[1])) break;
          return this.displayMath(m[1], (m[2] ? `{${m[2]}}` : '') + body.slice(a.end));
        }
        case 'restatable': case 'restatable*': {
          // thmtools: \begin{restatable}[note]{theorem}{name} … \end{restatable}, a theorem that
          // \name* later shows again with the same numbers (\name: numbered again, as a new theorem);
          // restatable* takes its numbers from a later \name
          const o = readOpt(body, 0);
          const env = readArg(body, o ? o.end : 0);
          const mac = readArg(body, env.end);
          const envName = env.content.trim();
          const def = this.theoremDef(envName);
          if (!def) break;
          const content = (o ? `[${o.content}]` : '') + body.slice(mac.end);
          const key = mac.content.trim().replace(/^\\/, '');
          if (!/^[A-Za-z@]+$/.test(key)) return this.theorem(envName, def, content);
          (this.restated || (this.restated = Object.create(null)))[key] = { envName, def, content };
          return this.restate(key, !name.endsWith('*'));
        }
        case 'subequations': {
          // amsmath: one equation number for the group, its rows numbered 3a, 3b, …;
          // a \label before the first row names the whole group
          // as amsmath does it: \theparentequation is the group's number, \theequation
          // \theparentequation\alph{equation} (which the paper may change inside), the count starts again
          this.step('equation');
          const id = this.newId('eq');
          const parent = this.fmt('equation');
          const eq = this.counters.equation;
          const saved = { value: eq.value, the: this.macros.theequation, parentMacro: this.macros.theparentequation };
          this.macros.theparentequation = { nargs: 0, def: null, body: parent.replace(/([{}\\#$%&_^~])/g, '\\$1') };
          this.macros.theequation = { nargs: 0, def: null, body: '\\theparentequation\\alph{equation}' };
          eq.value = 0;
          this._katexMacros = null;
          this.target = { num: parent, kind: 'equation', id, name: parent };
          try {
            return `<div class="env env-subequations" id="${id}">${this.flow(body, false)}</div>`;
          } finally {
            eq.value = saved.value;
            for (const [k, v] of [['theequation', saved.the], ['theparentequation', saved.parentMacro]]) {
              if (v) this.macros[k] = v;
              else delete this.macros[k];
            }
            this._katexMacros = null;
          }
        }
        case 'tgonly': // texglass.sty: in TeXglass only
          return this.flow(body, false);
        case 'frontmatter': {
          // imsart, elsarticle: \title, \author, … and the abstract inside, with
          // no \maketitle (the class sets the title at the end of the environment)
          const html = this.flow(body, false);
          if (this.titleShown) return html;
          this.titleShown = true;
          if (this.meta.date === null) this.meta.date = ''; // these classes print no date
          return this.titleBlock() + html;
        }
        case 'keyword': {
          // imsart: \begin{keyword}[class=MSC] \kwd[Primary ]{60H10} \kwd{60G99} \end{keyword};
          // elsarticle: \begin{keyword} a \sep b \MSC[2010] 60H10 \end{keyword}
          const o = readOpt(body, 0);
          const cls = o && /class\s*=\s*([A-Za-z]+)/.exec(o.content);
          let rest = o ? body.slice(o.end) : body;
          const items = [];
          if (/\\kwd(?![A-Za-z])/.test(rest)) {
            const re = /\\kwd(?![A-Za-z])/g;
            let m;
            while ((m = re.exec(rest))) {
              const p = readOpt(rest, m.index + 4);
              const a = readArg(rest, p ? p.end : m.index + 4);
              items.push((p ? p.content : '') + a.content.trim());
              re.lastIndex = a.end;
            }
          } else {
            rest = rest.replace(/\\(?:MSC|PACS|JEL)\s*(\[[^\]]*\])?/g, (t) => `\\sep ${t.replace(/^\\/, '').replace(/[\[\]]/g, ' ').trim()} `);
            for (const t of splitTop(rest, commandSep('sep'))) if (t.trim()) items.push(t.trim());
          }
          const head = cls ? `${cls[1]} subject classifications` : 'Keywords';
          return `<div class="keywords"><span class="keywords-head">${escapeHtml(head)}:</span> ${items.map((t) => this.flow(t, true)).join(', ')}</div>`;
        }
        // \begin{appendix} … \end{appendix} (LaTeX runs \appendix), appendix package's appendices
        case 'appendix': case 'appendices':
          return this.flow(`\\appendix ${body}`, false);
        case 'abstract': {
          const html = `<div class="abstract"><div class="abstract-title">Abstract</div>${this.flow(body, false)}</div>`;
          if (this.holdAbstract && !this.titleShown) {
            this.heldAbstract = (this.heldAbstract || '') + html;
            return '';
          }
          return html;
        }
        case 'itemize': case 'enumerate': case 'description': case 'compactitem': case 'compactenum':
        case 'inparaenum': case 'asparaenum':
          return this.list(name, body);
        case 'thebibliography':
          return this.bibliography(body);
        case 'bibdiv': case 'biblist': {
          // amsrefs: \bib{key}{type}{fields} records, turned into a thebibliography.
          const Bib = bibReader();
          if (!Bib) return '';
          const alpha = /\\usepackage\s*\[[^\]]*\balphabetic\b[^\]]*\]\s*\{amsrefs\}/.test(this.preamble || '');
          return this.bibliography(Bib.amsrefsBibliography(body, alpha));
        }
        case 'figure': case 'figure*': case 'table': case 'table*': case 'wrapfigure': case 'algorithm': case 'algorithm*':
        case 'listing': case 'listing*': {
          const prev = this.floatKind;
          const prevFloat = this.floatState;
          // algorithm floats (algorithm package) and minted's listing floats count on their own: Algorithm 1, Listing 1
          this.floatKind = name.startsWith('table') ? 'table' : name.startsWith('algorithm') ? 'algorithm'
            : name.startsWith('listing') ? 'listing' : 'figure';
          this.newCounter(this.floatKind, null);
          this.floatState = { captioned: false, sub: 0 };
          const kind = this.floatKind;
          const stretch = this.macros.arraystretch;
          const globalStretch = this.arrayStretchGlobal;
          let content;
          try {
            content = this.flow(body.replace(/^\s*\[[^\]]*\]/, ''), false);
          } finally {
            const outside = this.arrayStretchGlobal === globalStretch ? stretch : this.arrayStretchGlobal;
            if (this.macros.arraystretch !== outside) {
              if (outside) this.macros.arraystretch = outside;
              else delete this.macros.arraystretch;
              this._katexMacros = null;
            }
            this.floatKind = prev;
            this.floatState = prevFloat;
          }
          return `<figure class="float float-${kind}">${content}</figure>`;
        }
        case 'subfigure': case 'subtable': {
          // subcaption: a panel whose \caption is (a), (b), … and whose \label gives 1a
          if (!this.floatState) break;
          const outer = this.subFloat;
          this.subFloat = true;
          try {
            return `<div class="subfloat">${this.flow(body.replace(/^\s*\[[^\]]*\]/, '').replace(/^\s*\{[^{}]*\}/, ''), false)}</div>`;
          } finally {
            this.subFloat = outer;
          }
        }
        case 'tabular': case 'tabular*': case 'tabularx': case 'array': case 'longtable':
          return this.tabular(name, body);
        case 'tabbing':
          return this.tabbing(body);
        case 'center':
          return `<div class="center">${this.flow(body, false)}</div>`;
        case 'flushleft': case 'flushright':
          return `<div class="${name}">${this.flow(body, false)}</div>`;
        case 'quote': case 'quotation': case 'verse':
          return `<blockquote>${this.flow(body, false)}</blockquote>`;
        case 'minipage': {
          const o = readOpt(body, 0);
          const w = readArg(body, o ? o.end : 0);
          return `<div class="minipage">${this.flow(body.slice(w.end), false)}</div>`;
        }
        case 'tikzcd':
          if (tikz()) return tikz().tikzcd(body, (t, display) => this.renderMath(t, display));
          return `<div class="graphic-placeholder">[tikzcd diagram]</div>`;
        case 'diagram':
          return this.taylorDiagram(body);
        case 'tikzpicture':
          return withSource(this.tikzpicture(body), name, body);
        case 'picture':
          return withSource(this.picture(body), name, body);
        case 'pgfpicture': case 'axis':
          return withSource(`<div class="graphic-placeholder">[${escapeHtml(name)} diagram]</div>`, name, body);
        default:
          return `<div class="env env-${escapeHtml(name.replace(/\*/g, ''))}">${this.flow(body.replace(/^\s*\[[^\]]*\]/, ''), false)}</div>`;
      }
    }

    /** A layout-only environment (LAYOUT_ONLY_ENVS) that the document did not define itself. */
    layoutOnly(name) {
      return LAYOUT_ONLY_ENVS.has(name) && !this.envs[name] && !this.theoremDef(name);
    }

    // --- theorems and lists ------------------------------------------------

    theoremDef(name) {
      if (this.theorems[name]) return this.theorems[name];
      const starred = name.endsWith('*');
      const base = starred ? name.slice(0, -1) : name;
      // a paper's own \newenvironment{remark} wins over the built-in theorem of that name
      const known = this.envs[base] ? null : DEFAULT_THEOREMS[base] || (this.llncs && LLNCS_THEOREMS[base]);
      let counter = '__thm';
      if (known && this.llncs) {
        // the class's own environments (see documentclass)
        counter = this.llncs.same || base === 'theorem' ? 'theorem' : base;
        if (base === 'claim') counter = null;
        if (counter) this.newCounter(counter, this.llncs.sect ? 'section' : null);
      }
      const def = this.theorems[base] || (known && { title: known[0], counter, style: known[1] });
      if (!def) return null;
      return starred ? Object.assign({}, def, { counter: null }) : def;
    }

    /**
     * One showing of a thmtools restatable theorem. The one that counts (`own`: the
     * restatable environment or \name) steps the counters, defines its labels and keeps the
     * counters it started from; the others (restatable*, \name*) show the number and the
     * equations of the last one that counted (from the first pass, as thmtools reads them
     * from the .aux file), define no labels and leave the counters as they were.
     */
    restate(key, own) {
      const r = this.restated[key];
      const saved = this.target;
      let html;
      if (own) {
        (this.restateData || (this.restateData = Object.create(null)))[key] =
          Object.fromEntries(Object.entries(this.counters).map(([k, c]) => [k, c && c.value]));
        html = this.theorem(r.envName, r.def, r.content);
        (this.restateNums || (this.restateNums = Object.create(null)))[key] = (/data-number="([^"]*)"/.exec(html) || [])[1] || '';
      } else {
        const data = this.known?.restateData?.[key] || this.restateData?.[key];
        const num = this.known?.restateNums?.[key] ?? this.restateNums?.[key] ?? '';
        const values = Object.fromEntries(Object.entries(this.counters).map(([k, c]) => [k, c && c.value]));
        if (data) for (const [k, v] of Object.entries(data)) if (this.counters[k] && v != null) this.counters[k].value = v;
        const noLabels = this.noLabels;
        this.noLabels = true;
        try {
          html = this.theorem(r.envName, r.def, r.content, num);
        } finally {
          this.noLabels = noLabels;
          for (const [k, v] of Object.entries(values)) if (this.counters[k] && v != null) this.counters[k].value = v;
        }
      }
      this.target = saved;
      return html;
    }

    theorem(name, def, body, given) {
      const o = readOpt(body, 0);
      let num = '';
      if (given != null) num = given; // a restated theorem shows the number it had
      else if (def.counter) {
        this.step(def.counter);
        // aliascnt: \aliascntresetthe{lem} froze how lem looks (\thethm as it was then)
        const frozen = def.alias && this.aliasThe && this.aliasThe[def.alias];
        num = frozen ? this.fmt(def.counter, frozen.own) : this.fmt(def.counter);
      }
      const id = this.newId('thm');
      const titleHtml = this.flow(def.title, true);
      const note = o ? this.flow(o.content, true) : '';
      // amsthm's \newtheorem*: a \label inside gives the number around it, as in the PDF
      // (thmtools' numbered=no clears it)
      const refNum = num || def.blankLabel || !this.target ? num : this.target.num;
      this.target = { num: refNum, kind: name, kindName: stripTags(titleHtml), id, name: stripTags(note) || stripTags(titleHtml) + (num ? ' ' + num : '') };
      const head =
        `<span class="thm-head"><span class="thm-name">${titleHtml}${num ? ' ' + escapeHtml(num) : ''}</span>` +
        (note ? ` <span class="thm-note">(${note})</span>` : '') +
        '.</span> ';
      const content = this.flow(o ? body.slice(o.end) : body, false);
      const style = /^(plain|definition|remark)$/.test(def.style) ? def.style : 'plain';
      const cls = `theorem thm-${style} thm-env-${escapeHtml(name.replace(/\*/g, ''))}`;
      const label = this.thmLabels && this.thmLabels[id];
      return `<div class="${cls}" id="${id}" data-number="${escapeHtml(num)}"${label ? ` data-label="${escapeHtml(label)}"` : ''}>${attachHead(head, content)}</div>`;
    }

    listRefHtml(tex) {
      if ((this.listRefDepth || 0) >= 8) return '??';
      this.listRefDepth = (this.listRefDepth || 0) + 1;
      try {
        // The label may itself refer to a theorem. Do not nest links.
        return this.flow(tex, true).replace(/<\/?a(?:\s[^>]*)?>/g, '');
      } finally {
        this.listRefDepth--;
      }
    }

    list(name, body) {
      const cloned = this.enumLists.has(name);
      const isEnum = cloned || /enum/.test(name);
      const kind = isEnum ? 'enumerate' : name === 'description' ? 'description' : 'itemize';
      const o = readOpt(body, 0);
      if (o) body = body.slice(o.end);
      this.listDepth++;
      const family = cloned ? name : kind;
      const ancestors = this.enumStack.filter((frame) => frame.family === family);
      const depth = isEnum ? ancestors.length + 1 : this.listDepth;
      const counter = (cloned ? name : 'enum') + roman(depth);
      const get = (name, level) => this.listDefaults.get(name + ':' + level);
      const local = listKeys(o?.content || '');
      if (isEnum && this.enumShortLabels && o && !('label' in local || 'label*' in local)) {
        const first = Object.keys(local)[0];
        if (first && local[first] === '' && !first.includes('\\')) {
          const markers = { a: '\\alph*', A: '\\Alph*', i: '\\roman*', I: '\\Roman*', 1: '\\arabic*' };
          const short = first.replace(/\b([aAiI1])\b/, (k) => markers[k]);
          if (short !== first) local.label = short;
        }
      }
      const slot = family + ':' + depth;
      const defaults = mergeListKeys(get('', 0), get('', this.listDepth), get(family, 0), get(family, depth));
      const resumeStar = 'resume*' in local;
      const resume = local.resume ?? defaults.resume;
      const series = (resumeStar ? local['resume*'] : resume) || '';
      const prev = isEnum && (resumeStar || resume != null)
        ? this.enumResume.get(series ? 'series:' + series : slot) : null;
      const keys = mergeListKeys(defaults, resumeStar && prev ? prev.format : null, local);
      const template = keys.label ?? keys['label*'];
      const legacy = template == null && o && !/=/.test(o.content)
        && /\\(alph|Alph|roman|Roman|arabic)\*?|\b[aAiI1]\b/.test(o.content) ? o.content : null;
      const outer = ancestors[ancestors.length - 1];
      const outsideTarget = this.target;
      const frame = { family, counter, labelTex: '', ownRef: '' };
      if (isEnum) {
        this.newCounter(counter, null);
        // Local keys apply in order ([start=7,resume] resumes, [resume,start=7] starts at 7), after
        // \setlist presets, so resuming continues the count even when a preset sets start=.
        const order = Object.keys(local);
        const localStart = /^-?\d+$/.test(local.start || '')
          && order.indexOf('start') > Math.max(order.indexOf('resume'), order.indexOf('resume*'));
        const start = localStart || !prev ? keys.start : null;
        this.counters[counter].value = /^-?\d+$/.test(start || '') ? Number(start) - 1 : prev ? prev.value : 0;
        this.enumStack.push(frame);
      }
      try {
        let lastNumbered = outsideTarget;
        const parts = splitTop(body, commandSep('item'));
        // \setcounter{enumi}{1} before the first \item: LaTeX counts on from there
        if (isEnum && /\\(?:set|addto)counter\b/.test(parts[0])) this.flow(parts[0], true);
        const items = parts.slice(1);
        const out = items.map((item) => {
          this.target = lastNumbered;
          const io = readOpt(item, 0);
          const id = this.newId('item');
          let label;
          if (isEnum && !io) {
            const v = ++this.counters[counter].value;
            const formatted = formatEnum(depth, v, legacy);
            const fill = (tex) => fillEnum(tex, v, (key) => this.counters[key]?.value,
              (key) => this.enumStack.find((parent) => parent !== frame && parent.counter === key)?.ownRef
                // Freeze \thesection and the like here, so a reference elsewhere shows the item's value.
                ?? (this.counters[key] ? this.fmt(key) : null));
            const custom = this.macros['label' + counter];
            const customRef = this.macros['the' + counter];
            frame.labelTex = template != null ? fill(template)
              : custom && !custom.nargs ? fill(custom.body)
                : customRef && !customRef.nargs && !legacy ? formatEnum(depth, v, null, fill(customRef.body)).label
                  : legacy && /\\/.test(legacy) ? fill(legacy) : formatted.label;
            if ('label*' in keys && outer) frame.labelTex = '{' + outer.labelTex + '}' + frame.labelTex;
            label = this.flow(frame.labelTex, true);
            // [(i)] with enumitem's shortlabels: \ref gives the whole label, as label= does
            const shortLabel = legacy && formatted.counter != null && this.enumitem;
            frame.ownRef = 'ref' in keys ? fill(keys.ref)
              : template != null || shortLabel ? frame.labelTex
                : customRef && !customRef.nargs ? fill(customRef.body)
                  : legacy && /\\/.test(legacy) ? frame.labelTex.replace(/\.$/, '')
                    : legacy && formatted.counter != null ? formatted.counter : formatted.ref;
            const parents = ancestors.map((f, i) => i === 1 ? '(' + f.ownRef + ')' : f.ownRef).join('');
            const refTex = ('ref' in keys || template != null || shortLabel ? '' : parents) + frame.ownRef;
            const num = listRefText(this.listRefHtml(refTex));
            lastNumbered = this.target = { num, refTex, kind: 'item', id, name: '' };
          } else if (io) {
            label = this.flow(io.content, true);
            // An explicitly marked item does not step the enumeration.
            if (isEnum && lastNumbered) this.target = { ...lastNumbered, id };
          } else {
            label = 'label' in keys ? this.flow(keys.label, true) : ['•', '–', '∗', '·'][(depth - 1) % 4];
          }
          const content = this.flow(io ? item.slice(io.end) : item, false);
          return `<li class="item" id="${id}"><span class="item-label">${label}</span><div class="item-body">${content}</div></li>`;
        });
        if (isEnum) {
          const format = Object.create(null);
          for (const key of ['label', 'label*', 'ref']) if (key in keys) format[key] = keys[key];
          const saved = { value: this.counters[counter].value, format };
          this.enumResume.set(slot, saved);
          if (local.series) this.enumResume.set('series:' + local.series, saved);
          // Named resumes update the count, not the format captured by series=.
          else if (series && prev) this.enumResume.set('series:' + series, { value: saved.value, format: prev.format });
        }
        return `<ul class="list ${kind}">${out.join('')}</ul>`;
      } finally {
        if (isEnum) this.enumStack.pop();
        this.target = outsideTarget;
        this.listDepth--;
      }
    }

    bibliography(body) {
      const w = readArg(body, 0); // widest label
      const items = splitTop(body.slice(w.end), commandSep('bibitem')).slice(1);
      let k = 0;
      const wasInBibliography = this.inBibliography;
      this.inBibliography = true;
      const out = items.map((item) => {
        k++;
        const o = readOpt(item, 0);
        const key = readArg(item, o ? o.end : 0);
        let label = o ? stripTags(this.flow(o.content, true)) : String(k);
        const id = this.newId('bib');
        // natbib's author-year labels, \bibitem[Jones et al.(2019)Jones, Smith, and Lee]{key}:
        // the short names, the year and the full names
        const ay = o ? /^\s*([^()]*?\S)\s*\(([^()]*)\)\s*([\s\S]*?)\s*$/.exec(label) : null;
        const entry = { label, id };
        const year = ay && /\d{4}|n\.\s?d\.|in press|forthcoming|submitted|preprint/i.test(ay[2]);
        if (year && !this.natbib && ay[3]) {
          // the same labels without natbib (a .bib with apalike, say): "Jones et al., 2019", as apalike prints them
          entry.label = label = `${ay[1]}, ${ay[2]}`;
        } else if (year && this.natbib) {
          Object.assign(entry, { author: ay[1], year: ay[2], longAuthor: ay[3] || ay[1] });
          // natbib in numbers mode numbers the list; \citeauthor and \citeyear still read the names
          if (this.natbibNumbers) entry.numeric = true;
          entry.label = label = this.natbibNumbers ? String(k) : `${ay[1]} (${ay[2]})`;
        }
        this.cites[key.content.trim()] = entry;
        if (entry.year && !entry.numeric) return `<li id="${id}"><span class="bib-label">${escapeHtml(label)}</span><div class="bib-body">${this.flow(item.slice(key.end), true)}</div></li>`;
        return `<li id="${id}"><span class="bib-label">[${escapeHtml(label)}]</span><div class="bib-body">${this.flow(item.slice(key.end), true)}</div></li>`;
      });
      this.inBibliography = wasInBibliography;
      const heading = this.topLevel === 'chapter' ? 'Bibliography' : 'References';
      return `<section class="bibliography"><h2>${heading}</h2><ol>${out.join('')}</ol></section>`;
    }

    /**
     * LaTeX's tabbing environment as a borderless table: \= and \> move to the
     * next tab stop (a column), \\ ends a line, a line ended by \kill only
     * sets the stops (kept as a collapsed row, so its widths still count),
     * \+ and \- indent or outdent the lines after it by a stop, \< starts a
     * line one stop further left, and \` sets the rest of the line flush
     * right. \a=, \a' and \a` are the accents \=, \' and \` that tabbing
     * takes over. Columns are as wide as their widest entry, not measured
     * stops, and \' (text flush right before a stop) is left as written.
     */
    tabbing(body) {
      // literal code (\verb|\>|, verbatim) is set aside first, so the tab
      // controls inside it stay text
      // so are environments inside (a minipage holding another tabbing): their
      // own renderer reads their tab controls
      const literal = [];
      let masked = '';
      let last = 0;
      const spans = literalSpans(body);
      // read control sequences in order, so the \\ of a line break is not
      // taken for the start of \begin; only an environment that ends is set aside
      for (let i = 0; i < body.length; i++) {
        if (body[i] !== '\\') continue;
        const inLiteral = spans.find(([from, to]) => i >= from && i < to);
        if (inLiteral) {
          i = inLiteral[1] - 1;
          continue;
        }
        const m = /^\\begin\s*\{([^{}]+)\}/.exec(body.slice(i, i + 200));
        if (!m) {
          i++; // the escaped character, so \\ is read as one pair
          continue;
        }
        const e = findEnvEnd(body, i + m[0].length, m[1].trim());
        if (e.contentEnd === body.length) {
          i += m[0].length - 1;
          continue;
        }
        spans.push([i, e.end]);
        i = e.end - 1;
      }
      spans.sort((a, b) => a[0] - b[0]);
      for (const [from, to] of spans) {
        if (from < last) continue;
        masked += body.slice(last, from) + `\u0002${literal.length}\u0002`;
        literal.push(body.slice(from, to));
        last = to;
      }
      body = masked + body.slice(last);
      const restore = (t) => t.replace(/\u0002(\d+)\u0002/g, (m, n) => literal[Number(n)]);
      const stop = (s, i) => (s[i] === '\\' && (s[i + 1] === '=' || s[i + 1] === '>' || s[i + 1] === '`') ? 2 : 0);
      // lines end at \\ or at \kill, which drops the line it ends
      const killed = [];
      const rows = splitTop(body, (s, i) => {
        const n = rowSep(s, i);
        if (n) {
          killed.push(false);
          return n;
        }
        if (s.startsWith('\\kill', i) && !isLetter(s[i + 5])) {
          killed.push(true);
          return 5;
        }
        return 0;
      });
      let indent = 0;
      const lines = [];
      for (let [r, row] of rows.entries()) {
        let at = indent;
        const lead = /^\s*\\<\s*/.exec(row);
        if (lead) {
          at = Math.max(0, at - 1);
          row = row.slice(lead[0].length);
        }
        row = row.replace(/\\([+-])/g, (m, sign) => {
          indent = Math.max(0, indent + (sign === '+' ? 1 : -1));
          return '';
        });
        // the empty piece after the last \\ is no line; an empty line ended
        // by \\ (as in \\ \\) is a blank line
        if (!row.trim() && !killed[r]) {
          if (r === rows.length - 1) continue;
          lines.push({ at: 0, cells: [], flush: -1, blank: true });
          continue;
        }
        let flush = -1;
        let k = 0;
        const cells = splitTop(row, (s, i) => {
          const n = stop(s, i);
          if (n && s[i + 1] === '`' && flush < 0) flush = k + 1;
          if (n) k++;
          return n;
        }).map((part) => restore(part.replace(/\\a([='`])/g, '\\$1')));
        lines.push({ at, cells, flush, kill: killed[r] });
      }
      // with a flush-right line the table spans the line, and a last filler
      // column takes the spare width so the tab stops keep their widths
      const flushing = lines.some((l) => l.flush >= 0);
      const stops = Math.max(1, ...lines.map((l) => l.at + (l.flush >= 0 ? l.flush : l.cells.length)));
      const width = stops + (flushing ? 1 : 0);
      const trs = lines.map((l) => {
        if (l.blank) return `<tr><td colspan="${width}" style="padding:0">&nbsp;</td></tr>`;
        const tds = [];
        if (l.at) tds.push(`<td colspan="${l.at}"></td>`);
        const shown = l.flush >= 0 ? l.cells.slice(0, l.flush) : l.cells;
        shown.forEach((cell) => tds.push(`<td style="text-align:left;padding:0 1em 0 0;white-space:nowrap">${this.flow(cell.trim(), true)}</td>`));
        const used = l.at + shown.length;
        if (l.flush >= 0) {
          // everything after \` is set flush right, to the end of the line
          const html = this.flow(l.cells.slice(l.flush).join(' ').trim(), true);
          const span = width - used;
          tds.push(`<td${span > 1 ? ` colspan="${span}"` : ''} style="text-align:right;padding:0;white-space:nowrap;width:100%">${html}</td>`);
        } else if (flushing && used < width) {
          tds.push(`<td${width - used > 1 ? ` colspan="${width - used}"` : ''} style="width:100%;padding:0"></td>`);
        }
        // a \kill line keeps its widths (the tab stops) but is not shown
        return l.kill ? `<tr style="visibility:collapse" aria-hidden="true">${tds.join('')}</tr>` : `<tr>${tds.join('')}</tr>`;
      });
      return `<div class="table-wrap"><table class="tabbing" style="border-collapse:collapse;margin:0.5em 0${flushing ? ';width:100%' : ''}"><tbody>${trs.join('')}</tbody></table></div>`;
    }

    tabular(name, body, mathCells) {
      let j = 0;
      if (name === 'tabular*' || name === 'tabularx') j = readArg(body, 0).end;
      const o = readOpt(body, j);
      if (o) j = o.end;
      const spec = readArg(body, j);
      const aligns = [];
      const specStr = spec.content.replace(/[@!<>]\{[^}]*\}|\*\{[^}]*\}\{[^}]*\}/g, '');
      for (let k = 0; k < specStr.length; k++) {
        const ch = specStr[k];
        if (/[lcrX]/.test(ch)) aligns.push(ch === 'c' ? 'center' : ch === 'r' ? 'right' : 'left');
        else if (/[pmb]/.test(ch) && specStr[k + 1] === '{') {
          aligns.push('left');
          k = readGroup(specStr, k + 1).end - 1;
        }
      }
      const content = body.slice(spec.end).replace(/\\(hline|toprule|midrule|bottomrule|endhead|endfirsthead|endfoot|endlastfoot)\b/g, '').replace(/\\(cline|cmidrule)(\([^)]*\))?\{[^}]*\}/g, '');
      const rows = splitTop(content, rowSep).filter((r) => r.trim());
      if (name === 'array' && !mathCells) {
        return this.displayMath('displaymath', `\\begin{array}{${spec.content}}${body.slice(spec.end)}\\end{array}`);
      }
      // \multirow{n}{width}{text}: for each column, the rows below this one that
      // a cell above still covers
      let down = [];
      const trs = rows.map((r) => {
        const cells = splitTop(r, cellSep);
        const next = down.map((d) => Math.max(0, d - 1));
        let col = 0;
        const tds = cells.map((cell) => {
          let span = 1;
          let rows = 1;
          let align = aligns[col] || 'left';
          let text = cell.trim();
          const mc = /^\\multicolumn\s*\{(\d+)\}\s*\{([^}]*)\}/.exec(text);
          if (mc) {
            span = parseInt(mc[1], 10);
            align = /c/.test(mc[2]) ? 'center' : /r/.test(mc[2]) ? 'right' : 'left';
            text = readArg(text, mc[0].length).content.trim();
          }
          const mr = /^\\multirow(?![A-Za-z@])/.test(text) && !this.macros.multirow && multirowArgs(text, 9);
          if (mr) {
            rows = mr.rows;
            text = (mr.text + text.slice(mr.end)).trim();
          }
          const at = col;
          col += span;
          // an empty cell under a \multirow is part of it
          if (!text && down[at] > 0) return '';
          if (rows > 1) for (let c = at; c < at + span; c++) next[c] = rows - 1;
          // (each cell is a TeX group: \n=7 in one is gone in the next)
          const html = this.countGroup(() => (mathCells && !/\\begin\s*\{minipage\}/.test(text) ? this.inlineMath(text) : this.flow(text, true)));
          const attrs = (span > 1 ? ` colspan="${span}"` : '') + (rows > 1 ? ` rowspan="${rows}"` : '');
          return `<td${attrs} style="text-align:${align}${rows > 1 ? ';vertical-align:middle' : ''}">${html}</td>`;
        });
        down = next;
        return `<tr>${tds.join('')}</tr>`;
      });
      return `<div class="table-wrap"><table class="tabular"><tbody>${trs.join('')}</tbody></table></div>`;
    }

    // --- display math with equation numbering -----------------------------

    /**
     * A display. A \label on a row without a number (\nonumber) goes to the next numbered row
     * of the display, as in LaTeX; with none left, to the number around the display.
     */
    displayMath(name, body) {
      const outer = this.pendingEqLabels;
      const outerPeek = this.eqnarrayPeek;
      this.pendingEqLabels = [];
      // LaTeX's eqnarray steps the equation counter before each row and takes it back after an
      // unnumbered one, so a \label on such a row (or in eqnarray*) gives the next number
      this.eqnarrayPeek = /^eqnarray\*?$/.test(name);
      try {
        return this.displayMathRows(name, body);
      } finally {
        const around = this.eqnarrayPeek ? this.peekEquation() : this.target ? this.target.num : '';
        this.eqnarrayPeek = outerPeek;
        for (const p of this.pendingEqLabels) this.setLabel(p.key, around ? { num: around, kind: 'equation', id: p.id, name: '', outer: true } : { num: '', kind: 'equation', id: p.id, name: '' });
        this.pendingEqLabels = outer;
      }
    }

    displayMathRows(name, body) {
      const psbox = /^\s*(?:\\hspace\*?\s*\{[^{}]*\}\s*)?(?:\\psannotate\s*\{\s*)?\\psboxto\s*\([^()]*\)\s*\{([^{}]+)\}\s*(?:\}\s*\{\s*\})?\s*$/.exec(body);
      if (name === 'displaymath' && psbox) return `<div class="math-display">${this.flow(`\\includegraphics{${psbox[1]}}`, true)}</div>`;
      const starred = name.endsWith('*') || name === 'displaymath';
      const base = name.replace(/\*$/, '');
      const id = this.newId('eq');
      // The source to copy: the formula as written, with the environment kept
      // where its rows need it (align, gather, ...).
      const src = texAttr(/^(align|gather|flalign|alignat|eqnarray|multline)$/.test(base) ? `\\begin{${name}}${body}\\end{${name}}` : body);
      body = this.expandDiagramMacros(body);
      if (name === 'displaymath' && /\\(?:multicolumn(?![A-Za-z@])|begin\s*\{minipage\})/.test(body)) {
        const array = /^\s*\\begin\s*\{array\}/.exec(body);
        if (array) {
          const end = findEnvEnd(body, array[0].length, 'array');
          if (end.contentEnd < body.length && !body.slice(end.end).trim()) {
            return this.tabular('array', body.slice(array[0].length, end.contentEnd), true);
          }
        }
      }
      const mini = /^((?:\s*\\label\s*\{[^{}]*\})*)\s*\\begin\s*\{minipage\}/.exec(body);
      if (mini) {
        // a display that is a minipage of text (with its own maths), numbered as an equation
        const e = findEnvEnd(body, mini[0].length, 'minipage');
        const r = this.numberRow(mini[1] + body.slice(e.end), !starred && base !== 'displaymath', id);
        if (!r.tex.trim()) {
          let inner = body.slice(mini[0].length, e.contentEnd);
          for (let k = 0; k < 2; k++) { const o = readOpt(inner, skipWhite(inner, 0)); if (o) inner = inner.slice(o.end); }
          inner = inner.slice(readArg(inner, 0).end);
          const t = /\\tag(\*?)\{([\s\S]*)\}$/.exec(r.tag);
          const label = t ? unwrapMathShift(t[2]) : '';
          const tag = `<span class="diagram-tag">${t ? this.renderMath(diagramTagTex(label, t[1]), false) : ''}</span>`;
          return `<div class="math math-display diagram-display" id="${id}"${src}><span class="diagram-row"><span class="minipage">${this.flow(inner, false)}</span></span>${tag}</div>`;
        }
      }
      const drawDiagram = (id, tex, tag) => {
        const t = /\\tag(\*?)\{([\s\S]*)\}$/.exec(tag);
        // with no number, an empty tag still balances the spacer on the left, so the diagram is centred
        const label = t ? unwrapMathShift(t[2]) : '';
        const tagHtml = `<span class="diagram-tag">${t ? this.renderMath(diagramTagTex(label, t[1]), false) : ''}</span>`;
        return `<div class="math math-display diagram-display" id="${id}"${src}><span class="diagram-row">${this.mathWithDiagrams(tex)}</span>${tagHtml}</div>`;
      };
      const multiRow = /^(align|gather|flalign|alignat|eqnarray)$/.test(base);
      if (!multiRow && DIAGRAM_RE.test(body) && tikz()) {
        // A diagram (with maybe some math around it and an equation number).
        const r = this.numberRow(body.replace(/\\\\\s*$/, ''), !starred && base !== 'displaymath', id);
        return drawDiagram(id, r.tex, r.tag);
      }
      let tex;
      if (!multiRow) {
        const r = this.numberRow(body, !starred && base !== 'displaymath', id);
        let inner = r.tex;
        if (base === 'equation' && inner.includes('$$')) {
          // Some sources split one numbered equation with a plain-TeX display break.
          const rows = splitTop(inner, (s, i) => s.startsWith('$$', i) ? /^\$\$\s*\$\$/.exec(s.slice(i))?.[0].length || 0 : 0);
          if (rows.length > 1) inner = `\\begin{gathered}${rows.join(' \\\\ ')}\\end{gathered}`;
        }
        if (base === 'multline') inner = `\\begin{gathered}${inner}\\end{gathered}`;
        if (base === 'displaymath' && inner.includes('&') && inner.includes('\\\\')) {
          const rows = splitTop(inner, rowSep);
          if (rows.length > 1 && rows.some((row) => splitTop(row, cellSep).length > 1)) {
            inner = `\\begin{aligned}${rows.join(' \\\\ ')}\\end{aligned}`;
          }
        }
        tex = inner + r.tag;
      } else {
        let lead = '';
        if (base === 'alignat') {
          const a = readArg(body, 0);
          lead = `{${a.content}}`;
          body = body.slice(a.end);
        }
        // \intertext in the middle of a row ends that row first, as amsmath does
        const rows = splitTop(body, rowSep).flatMap((row) => {
          const m = /\\(?:short)?intertext\s*(?=\{)/.exec(row);
          return m && row.slice(0, m.index).trim() ? [row.slice(0, m.index), row.slice(m.index)] : [row];
        });
        const env = base === 'gather' ? 'gather*' : base === 'alignat' ? 'alignat*' : 'align*';
        // \intertext{…} between rows: end the display, put the text, start another.
        const parts = [];
        let group = [];
        let groupId = id;
        rows.forEach((row, k) => {
          const it = /^\s*\\(?:short)?intertext\s*(?=\{)/.exec(row);
          if (it) {
            const a = readArg(row, it[0].length);
            if (group.length) parts.push({ id: groupId, rows: group });
            parts.push({ text: a.content });
            group = [];
            groupId = this.newId('eq');
            row = row.slice(a.end);
          }
          // an empty last row: dropped, except in eqnarray, where LaTeX numbers it (a trailing \\)
          if (!row.trim() && k === rows.length - 1 && (base !== 'eqnarray' || starred || k === 0)) return;
          if (base === 'eqnarray') {
            // a & = & b  ->  a &= {} b
            const cells = splitTop(row, cellSep);
            if (cells.length >= 3) row = `${cells[0]} &${cells[1]}{} ${cells.slice(2).join(' ')}`;
          }
          if (DIAGRAM_RE.test(row) && tikz()) {
            if (group.length) {
              parts.push({ id: groupId, rows: group });
              group = [];
              groupId = this.newId('eq');
            }
            const r = this.numberRow(row, !starred, groupId);
            parts.push({ id: groupId, diagram: r.tex, tag: r.tag });
            groupId = this.newId('eq');
          } else {
            const r = this.numberRow(row, !starred, groupId);
            group.push(r.tex + r.tag);
          }
        });
        if (group.length) parts.push({ id: groupId, rows: group });
        if (parts.length === 1 && parts[0].diagram !== undefined) return drawDiagram(parts[0].id, parts[0].diagram, parts[0].tag);
        if (parts.length > 1 || (parts[0] && parts[0].text !== undefined)) {
          return parts
            .map((g) =>
              g.text !== undefined
                ? `<p class="intertext">${this.flow(g.text, true)}</p>`
                : g.diagram !== undefined
                ? drawDiagram(g.id, g.diagram, g.tag)
                : `<div class="math math-display" id="${g.id}"${src}>${this.renderMath(`\\begin{${env}}${lead}${g.rows.join(' \\\\ ')}\\end{${env}}`, true)}</div>`
            )
            .join('');
        }
        tex = `\\begin{${env}}${lead}${(parts[0] ? parts[0].rows : []).join(' \\\\ ')}\\end{${env}}`;
      }
      return `<div class="math math-display" id="${id}"${src}>${this.renderMath(tex, true)}</div>`;
    }

    // --- pictures inside maths: trees, Young diagrams, images, TikZ markers --

    /**
     * KaTeX source for the tree symbol \<name>: a rule of the picture's size,
     * tinted with a colour that names it, so putTrees can swap the drawing in.
     * Unknown symbols, or ones the TikZ reader cannot draw, show as ⟨name⟩.
     */
    treeMarker(name) {
      const fallback = `{\\scriptstyle\\langle\\mathtt{${name.replace(/[\\{}$&#^_%~]/g, '')}}\\rangle}`;
      const syms = this.treeSymbols || {};
      // \<b0s> and \<b0ss> are the same symbol made smaller for sub- and superscripts.
      const key = syms[name] ? name : syms[name.replace(/s$/, '')] ? name.replace(/s$/, '') : syms[name.replace(/ss$/, '')] ? name.replace(/ss$/, '') : null;
      if (!key || !tikz()) return fallback;
      this.trees = this.trees || { byName: Object.create(null), list: [] };
      let t = this.trees.byName[key];
      if (t === undefined) {
        t = this.trees.byName[key] = this.treePicture(syms[key]);
        if (t) {
          t.color = `#a5${this.trees.list.length.toString(16).padStart(4, '0')}`;
          this.trees.list.push(t);
        }
      }
      if (!t) return fallback;
      return `\\textcolor{${t.color}}{\\rule[${t.raise}em]{${t.width}em}{${t.height}em}}`;
    }

    /** Empty Young diagrams: retain the exact row lengths, including ragged edges. */
    youngDiagram(rows, side) {
      if (!/^\d+(?:\s*,\s*\d+)*$/.test(rows) || !Number.isFinite(side) || side < 0.15 || side > 5) return null;
      const lengths = rows.split(',').map(Number);
      if (!lengths.every((n) => n >= 1 && n <= 64) || lengths.reduce((sum, n) => sum + n, 0) > 128) return null;
      const coord = (n) => (n * side).toFixed(4) + 'em';
      const y = this.youngCentered ? -lengths.length * side / 2 - 0.25 : -lengths.length * side;
      const baseline = `${y.toFixed(4)}em`;
      const cells = [];
      lengths.forEach((n, y) => {
        for (let x = 0; x < n; x++) cells.push(`\\draw (${coord(x)},${coord(-y)}) rectangle (${coord(x + 1)},${coord(-y - 1)});`);
      });
      return this.inlineTikzMarker(`[baseline=${baseline}]${cells.join('')}`);
    }

    /** A Young tableau: rows of cells, each an entry ('' for an empty box) or null for no box. */
    youngTableau(rows, side) {
      if (!Number.isFinite(side) || side < 0.15 || side > 5 || !rows.length || rows.length > 64) return null;
      const count = rows.reduce((n, r) => n + r.length, 0);
      if (!count || count > 256) return null;
      const coord = (n) => (n * side).toFixed(4) + 'em';
      const cells = [];
      rows.forEach((row, y) => row.forEach((entry, x) => {
        if (entry === null) return;
        cells.push(`\\draw (${coord(x)},${coord(-y)}) rectangle (${coord(x + 1)},${coord(-y - 1)});`);
        if (entry.trim()) cells.push(`\\node at (${coord(x + 0.5)},${coord(-y - 0.5)}) {$${entry.trim()}$};`);
      }));
      const baseline = `${(-rows.length * side / 2 - 0.25).toFixed(4)}em`;
      return this.inlineTikzMarker(`[baseline=${baseline}]${cells.join('')}`);
    }

    inlineTikzMarker(body) {
      this.trees ||= { byName: Object.create(null), list: [] };
      const cache = this.inlineTikzCache ||= new Map();
      // A paper can repeat the same symbol hundreds of times, but never
      // cache unbounded numbers of distinct pictures during a render.
      if (!cache.has(body)) {
        if (cache.size >= 128 || this.trees.list.length >= 65536) return null;
        const picture = this.mathPicture(body);
        if (picture) {
          picture.color = `#a5${this.trees.list.length.toString(16).padStart(4, '0')}`;
          this.trees.list.push(picture);
        }
        cache.set(body, picture);
      }
      const t = cache.get(body);
      return t ? `\\textcolor{${t.color}}{\\rule[${t.raise}em]{${t.width}em}{${t.height}em}}` : null;
    }

    /** Draw one \DeclareSymbol with the options of the document's own \DeclareSymbol, if it has one. */
    treePicture(sym) {
      let opts = 'baseline=#2,scale=0.15,draw=symbols,line join=round,line cap=round';
      const own = this.macros.DeclareSymbol && /\\tikz\s*\[([^\]]*#2[^\]]*)\]/.exec(this.macros.DeclareSymbol.body);
      if (own) opts = own[1];
      const baseline = /^[+-]?[\d.]+$/.test(sym.baseline) ? `${sym.baseline}pt` : sym.baseline;
      return this.mathPicture(`[${opts.replace(/#2/g, baseline)}]${sym.body}`);
    }

    /** Measure a supported drawing using its actual TikZ bounding box. */
    mathPicture(body) {
      const html = this.tikzpicture(body);
      const m = /data-tikz="([^"]*)"/.exec(html);
      if (!m || /tikz-fallback|tikz-note/.test(html)) return null;
      let data;
      try {
        data = JSON.parse(m[1].replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'));
      } catch (e) {
        return null;
      }
      const S = 2.8453; // em per cm
      const [x0, y0, x1, y1] = data.bbox;
      const base = typeof data.baseline === 'number' ? data.baseline : y0;
      const r = (x) => Math.round(x * 1000) / 1000;
      return {
        html: html.replace('class="tg-diagram tg-tikz"', 'class="tg-diagram tg-tikz tg-tree"'),
        width: r((x1 - x0) * S + 0.1),
        height: r((y1 - y0) * S + 0.1),
        raise: r((y0 - base) * S - 0.05),
      };
    }

    /**
     * A figure inside a formula (\vcenter{\hbox{\includegraphics[height=3cm]{f}}},
     * or from a macro): KaTeX holds a rule of its size, tinted with a colour
     * that names it, and putImages swaps the image in.
     */
    mathImage(opts, file) {
      opts = (opts || '').replace(/\s+/g, ' ');
      const size = (key) => {
        const m = new RegExp(`(?:^|,)\\s*${key}\\s*=\\s*(\\d+(?:\\.\\d*)?|\\.\\d+)\\s*(cm|mm|in|pt|bp|em|ex)`).exec(opts);
        return m ? parseFloat(m[1]) * EM_PER[m[2]] : 0;
      };
      const r = (x) => Math.round(x * 1000) / 1000;
      const width = size('width');
      const height = size('height') || size('totalheight');
      // with no size given, a figure about as tall as a few lines
      const h = height || (width ? width * 0.75 : 3);
      const w = width || h * 1.33;
      let html = this.flow(`\\includegraphics[${opts}]{${file}}`, true);
      if (!width && !height) html = html.replace(/^<img /, `<img style="height:${r(h)}em" `);
      const list = this.mathImages || (this.mathImages = new Map());
      const color = this.markerColor(list);
      list.set(color, { html, size: `border-right-width:${r(w)}em;border-top-width:${r(h)}em;` });
      return `\\textcolor{${color}}{\\rule{${r(w)}em}{${r(h)}em}}`;
    }

    /**
     * epsf's sizes for the next figure (\epsfxsize=5cm, \epsfysize=.3\hsize), as
     * \includegraphics options; epsf sets them back to zero once a figure has used them.
     * They are kept as registers, so a group ends what it sets, as in TeX.
     */
    epsfOptions(ctx) {
      const counts = this.counts || {};
      const size = (name) => {
        // in a formula, a size the formula set comes first ('none' when it set it to zero)
        const own = ctx && ctx.macros.get(EPSF_MATH + name);
        if (typeof own === 'string') return own === 'none' ? '' : own;
        return counts['texglass ' + name];
      };
      const width = size('epsfxsize');
      const height = size('epsfysize');
      this.setEpsfSize('epsfxsize', '', true);
      this.setEpsfSize('epsfysize', '', true);
      // (and in the formula, through its groups; taken out when the formula ends, see renderMath)
      if (ctx) for (const name of ['epsfxsize', 'epsfysize']) ctx.macros.set(EPSF_MATH + name, 'none', true);
      return [width && `width=${width}`, height && `height=${height}`].filter(Boolean).join(',');
    }

    /** \epsfxsize or \epsfysize set to a size as written (0pt, or '', for none). */
    setEpsfSize(name, size, global) {
      this.setRegister('c:texglass ' + name, epsfSize(size) || undefined, global);
    }

    /**
     * A colour for an image marker that neither this formula nor the paper's
     * macros write anywhere, so a rule the paper tints itself is never taken
     * for a marker. It follows from the formula, so the same formula gives the
     * same HTML each time.
     */
    markerColor(used) {
      const tex = this.mathImageTex || '';
      if (this._markerMacros !== this._katexMacros) {
        this._markerMacros = this._katexMacros;
        this._macroColors = hexColors(JSON.stringify(this.macros) + JSON.stringify(this.paired || {}));
      }
      const own = hexColors(tex);
      let h = 2166136261;
      for (let k = 0; k < tex.length; k++) h = Math.imul(h ^ tex.charCodeAt(k), 16777619);
      for (let n = used.size; ; n++) {
        // a letter first: KaTeX would read # and a digit in a macro's result as a parameter
        const x = Math.imul(h ^ n, 2654435761) >>> 0;
        const c = '#' + 'abcdef'[x % 6] + ((x >>> 3) & 0xfffff).toString(16).padStart(5, '0');
        if (!used.has(c) && !own.has(c) && !this._macroColors.has(c) && !/^#a5/.test(c)) return c;
      }
    }

    /** A text box in a formula: a rule tinted as mathImage's, which putImages swaps for the box. */
    boxMarker(html) {
      const list = this.mathImages || (this.mathImages = new Map());
      const color = this.markerColor(list);
      const r = (x) => Math.round(x * 1000) / 1000;
      // about the box's width, for how KaTeX spaces it; the HTML takes its own room
      const text = stripTags(html.replace(/<math[\s\S]*?<\/math>/g, '')).replace(/\s+/g, ' ').trim();
      const w = r(Math.max(0.5, text.length * 0.5));
      list.set(color, { html, text, size: `border-right-width:${w}em;border-top-width:0.7em;`, cls: 'tg-math-box' });
      // (KaTeX's hex colour without '#': a macro's result reads # as a parameter)
      return `\\textcolor{${color.slice(1)}}{\\rule{${w}em}{0.7em}}`;
    }

    /** Put the figures where mathImage left their rules in KaTeX's output. */
    putImages(html) {
      // (in scripts and fractions KaTeX adds mtight or sizing classes, kept on what is put in)
      html = html.replace(/<span class="mord rule((?: [A-Za-z0-9-]+)*)" style="color:(#[0-9a-f]{6});([^"]*)"><\/span>/g, (m, classes, color, style) => {
        // only this formula's markers, by colour and size
        const img = this.mathImages.get(color);
        return img && style.startsWith(img.size) ? `<span class="mord ${img.cls || 'tg-math-figure'}${classes}">${img.html}</span>` : m;
      });
      // a text box's words in the MathML too, for screen readers and copying
      return html.replace(/<mspace mathbackground="(#[0-9a-f]{6})"[^>]*>(?:<\/mspace>)?/g, (m, color) => {
        const img = this.mathImages.get(color);
        return img && img.text !== undefined ? `<mtext>${escapeHtml(img.text)}</mtext>` : m;
      });
    }

    /** Put the drawings of tree symbols where treeMarker left their rules in KaTeX's output. */
    putTrees(html) {
      return html.replace(/<span class="mord rule( mtight)?" style="color:(#a5[0-9a-f]{4});[^"]*"><\/span>/g, (m, tight, color) => {
        const t = this.trees.list[parseInt(color.slice(3), 16)];
        return t ? `<span class="mord${tight || ''}">${t.html}</span>` : m;
      });
    }

    /**
     * Martin Hairer's mhequ package: \begin{equ}[label] and \begin{equs}[n][label].
     * An equation gets a number only when it has a label; in equs a [label]
     * numbers the whole block once, otherwise each row with a \label is numbered.
     */
    mhequ(name, body) {
      let label = null;
      for (let k = 0; k < (name === 'equs' ? 2 : 1); k++) {
        const o = readOpt(body, 0);
        if (!o) break;
        const c = o.content.trim();
        if (!(name === 'equs' && /^\d+$/.test(c))) label = c;
        body = body.slice(o.end);
      }
      body = body.replace(/\\(?:minilab|setlabtype)\s*\{[^}]*\}/g, '').replace(/\\multicol\s*\{\d+\}/g, '');
      const lab = label ? `\\label{${label}}` : '';
      if (name === 'equ') {
        return this.displayMath(label || /\\(label|tag)\s*(?:\[[^\]]*\]\s*)?\{/.test(body) ? 'equation' : 'equation*', body + lab);
      }
      if (label) {
        // One number for the block: the rows go in an aligned inside an equation.
        const tags = [];
        body = body.replace(/\\(?:nonumber|notag)\b/g, '').replace(/\\tag\*?\s*\{[^}]*\}/g, (t) => { tags.push(t); return ''; });
        return this.displayMath('equation', `\\begin{aligned}${body}\\end{aligned}${lab}${tags.slice(0, 1).join('')}`);
      }
      const rows = splitTop(body, rowSep).map((r) => (!r.trim() || /\\(label|tag)\s*(?:\[[^\]]*\]\s*)?\{/.test(r) ? r : `${r} \\nonumber`));
      return this.displayMath('align', rows.join(' \\\\ '));
    }

    // --- diagrams in maths and picture environments (diagrams.sty, xy-pic, TikZ) 

    /** Math that contains tikzcd, xymatrix or tikzpicture: diagrams between pieces of KaTeX. */
    mathWithDiagrams(tex) {
      const T = tikz();
      const math = (t, display) => this.renderMath(t, display);
      const out = [];
      let rest = unwrapDiagrams(tex.replace(/\\index\s*\{[^}]*\}|\\SelectTips\s*\{[^}]*\}\s*\{[^}]*\}/g, ''));
      rest = rest.replace(/\\begin\s*\{xy\}(\s*\\xymatrix[\s\S]*?)\\end\s*\{xy\}/g, '$1');
      // \xymatrixcolsep{…} and \xymatrixrowsep{…} apply to the next \xymatrix
      // (again for each one, as in \xymatrixcolsep{…}\xymatrixrowsep{…}\xymatrix)
      for (let k = 0, before = ''; k < 10 && before !== rest; k++) {
        before = rest;
        rest = rest.replace(/\\xymatrix(col|row)sep\s*\{([^}]*)\}\s*([\s\S]*?)\\xymatrix(?![A-Za-z])/g, (m, w, v, between) =>
          `${between}\\xymatrix@${w === 'col' ? 'C' : 'R'}=${v}`);
      }
      const piece = (t) => {
        // boxes and settings left open in front of a diagram (\vcenter{\hbox{\setlength{\unitlength}{1pt}…)
        t = balanceMath(t).replace(/(?:\\(?:vcenter|[hv]box|mbox|fbox|raisebox\s*\{[^{}]*\}|scalebox\s*\{[^{}]*\}(?:\s*\[[^\]]*\])?|resizebox\*?\s*\{[^{}]*\}\s*\{[^{}]*\}|setlength\s*\{[^{}]*\}\s*\{[^{}]*\})\s*)+$/, '').replace(/\\(?=[\n\r\t])/g, '\\ ').replace(/^\s+/, '').replace(/(?<!\\)\s+$/, '');
        t = loneDelimiters(t);
        if (t.trim()) out.push(`<span class="diagram-math">${this.renderMath(`\\displaystyle ${t}`, false)}</span>`);
      };
      for (let guard = 0; guard < 100; guard++) {
        const m = DIAGRAM_RE.exec(rest);
        if (!m) break;
        // A diagram can be a numerator or denominator. Render each complete
        // argument, so neither the fraction nor its diagrams are cut in half.
        let fraction = null;
        // \underset{below}{picture} and \overset{above}{picture} stack the same way, without the bar
        for (const f of rest.matchAll(/\\(frac|dfrac|tfrac|underset|overset|stackrel)\s*(?=\{)/g)) {
          if (f.index >= m.index) break;
          const numerator = readGroup(rest, f.index + f[0].length);
          const bottom = skipWhite(rest, numerator.end);
          if (rest[bottom] !== '{') continue;
          const denominator = readGroup(rest, bottom);
          if (rest[denominator.end - 1] !== '}' || m.index >= denominator.end) continue;
          fraction = f[1] === 'underset'
            ? { at: f.index, numerator: denominator, denominator: numerator, end: denominator.end, stack: 'under' }
            : { at: f.index, numerator, denominator, end: denominator.end, stack: /frac/.test(f[1]) ? '' : 'over' };
          break;
        }
        // A table with diagrams in its cells (an array with rules between
        // pictures): each cell drawn on its own, in a grid.
        let grid = null;
        // Cases with a picture in a case: the same grid, with the brace.
        for (const g of rest.matchAll(/\\begin\s*\{(array|matrix|cases|dcases|rcases)\}/g)) {
          if (g.index >= m.index) break;
          const e = findEnvEnd(rest, g.index + g[0].length, g[1]);
          if (m.index >= e.contentEnd) continue;
          let body = rest.slice(g.index + g[0].length, e.contentEnd);
          let spec = /cases/.test(g[1]) ? 'll' : '';
          if (g[1] === 'array') {
            const at = skipWhite(body, 0);
            if (body[at] === '{') { const s = readGroup(body, at); spec = s.content; body = body.slice(s.end); }
          }
          if (/cases/.test(g[1]) || isDiagramGrid(body)) grid = { at: g.index, end: e.end, spec, body, brace: /cases/.test(g[1]) ? (g[1] === 'rcases' ? 'right' : 'left') : '' };
          break;
        }
        if (grid && (!fraction || grid.at < fraction.at)) {
          piece(rest.slice(0, grid.at));
          const table = this.diagramGrid(grid.spec, grid.body);
          out.push(grid.brace ? `<span class="diagram-cases diagram-cases-${grid.brace}">${CASES_BRACE}${table}</span>` : table);
          rest = rest.slice(grid.end);
          continue;
        }
        if (fraction) {
          piece(rest.slice(0, fraction.at));
          const top = this.mathWithDiagrams(fraction.numerator.content);
          const bottom = this.mathWithDiagrams(fraction.denominator.content);
          out.push(`<span class="diagram-fraction${fraction.stack ? ` diagram-stack-${fraction.stack}` : ''}"><span>${top}</span><span>${bottom}</span></span>`);
          rest = rest.slice(fraction.end);
          continue;
        }
        piece(rest.slice(0, m.index));
        if (m[1]) {
          const at = m.index + m[0].length;
          const e = findEnvEnd(rest, at, m[1]);
          const body = rest.slice(at, e.contentEnd);
          if (m[1] === 'diagram' && /\\node\s*(?:\[\s*\d+\s*\]\s*)?\{/.test(body)) out.push(this.pbDiagram(body));
          else if (m[1] === 'diagram') out.push(this.taylorDiagram(body));
          else if (m[1] === 'xy') out.push(this.xyPicture(body));
          else if (m[1] === 'picture') {
            // \setlength{\unitlength}{…} just before it, in the same formula, sets its unit
            const units = [...rest.slice(0, m.index).matchAll(/\\setlength\s*\{?\s*\\unitlength\s*\}?\s*\{([^{}]*)\}/g)];
            out.push(this.picture(body, units.length ? units.reduce((u, x) => this.nextUnit(u, x[1]), this.unitlength) : null));
          }
          else out.push(m[1] === 'tikzcd' ? T.tikzcd(body, math) : this.tikzpicture(body));
          rest = rest.slice(e.end);
        } else if (m[0] === '\\xy') {
          const at = m.index + m[0].length;
          const e = xyEnd(rest, at);
          out.push(this.xyPicture(rest.slice(at, e < 0 ? rest.length : e)));
          rest = e < 0 ? '' : rest.slice(e + '\\endxy'.length);
        } else {
          const r = T.xymatrix(rest.slice(m.index + m[0].length), math);
          if (!r) { piece(rest.slice(m.index, m.index + m[0].length)); rest = rest.slice(m.index + m[0].length); continue; }
          out.push(r.html);
          rest = rest.slice(m.index + m[0].length + r.end);
        }
      }
      piece(rest);
      return out.join('');
    }

    /**
     * An array or matrix whose cells hold diagrams: an HTML grid, each cell
     * drawn by mathWithDiagrams, with the column rules of the array's spec
     * and its \hline rules.
     */
    diagramGrid(spec, body) {
      const cols = [];
      let bar = false;
      for (const c of spec.replace(/@\{[^{}]*\}|[<>!]\{[^{}]*\}|[pmb]\{[^{}]*\}/g, 'l')) {
        if (c === '|') { if (cols.length) cols[cols.length - 1].right = true; else bar = true; }
        else if (/[lcr]/.test(c)) cols.push({ align: c, left: bar, right: false }), bar = false;
      }
      const rows = splitTop(body, rowSep);
      if (rows.length > 1 && !rows[rows.length - 1].replace(/\\(?:hline|cline\s*\{[^{}]*\})/g, '').trim()) {
        if (/\\hline/.test(rows[rows.length - 1])) rows.lineBelow = true;
        rows.pop();
      }
      const align = { l: 'left', c: 'center', r: 'right' };
      let html = '';
      let lineAbove = false;
      rows.forEach((row, r) => {
        // \hline at the start of a row draws a rule above it
        row = row.replace(/^(\s*\\(?:hline|cline\s*\{[^{}]*\}))+/, (h) => { if (/hline/.test(h)) lineAbove = true; return ''; });
        const cells = splitTop(row, cellSep);
        cells.forEach((cell, k) => {
          const col = cols[k] || { align: 'c' };
          // $…$ around a cell's picture ($\begin{tikzcd}…\end{tikzcd}$) is a mistake TeX forgives
          const t = cell.trim().replace(/^\$([\s\S]*)\$$/, '$1');
          const style = [`grid-area:${r + 1}/${k + 1}`, `text-align:${align[col.align] || 'center'}`];
          if (col.left && k === 0) style.push('border-left:1px solid currentColor');
          if (col.right) style.push('border-right:1px solid currentColor');
          if (lineAbove) style.push('border-top:1px solid currentColor');
          if (r === rows.length - 1 && rows.lineBelow) style.push('border-bottom:1px solid currentColor');
          html += `<span class="diagram-cell" style="${style.join(';')}">${t ? this.mathWithDiagrams(t) : ''}</span>`;
        });
        lineAbove = false;
      });
      return `<span class="diagram-grid">${html}</span>`;
    }

    /**
     * pb-diagram's diagram (\\node[n]{X} \\arrow[k]{se,t,..}{label}, rows split
     * by \\\\), drawn as the tikzcd diagram it describes: \\node[n] is n columns
     * after the last node of its row, an arrow's direction letters (e, w, n, s,
     * repeated, times k) say where it goes, t/b/l/r on which side its label is,
     * and .. -- - its line.
     */
    pbDiagram(body) {
      const T = tikz();
      const fallback = () => withSource('<span class="graphic-placeholder">[commutative diagram]</span>', 'diagram', body);
      if (!T) return fallback();
      const src = body.replace(/(^|[^\\])%.*$/gm, '$1').replace(/\\setlength\s*\{?\s*\\dg[A-Z]+\s*\}?\s*\{[^{}]*\}/g, '');
      const grid = [];
      let width = 0;
      for (const [r, row] of splitTop(src, rowSep).entries()) {
        const cells = grid[r] = [];
        let col = -1;
        let at = null;
        for (let j = 0; j < row.length;) {
          j = skipWhite(row, j);
          if (j >= row.length) break;
          const cmd = /^\\(node|arrow)(?![A-Za-z@])/.exec(row.slice(j));
          if (!cmd) return fallback();
          j += cmd[0].length;
          const o = readOpt(row, skipWhite(row, j));
          if (o) j = o.end;
          const times = o ? parseInt(o.content, 10) : 1;
          if (!(times >= 1 && times <= 9)) return fallback();
          const a = readArg(row, j);
          j = a.end;
          if (cmd[1] === 'node') {
            col += times;
            at = cells[col] = { obj: a.content.trim(), arrows: [] };
            width = Math.max(width, col + 1);
            continue;
          }
          if (!at) return fallback();
          const fields = a.content.split(',').map((x) => x.trim());
          const dir = fields[0];
          if (!/^[ewns]+$/.test(dir || '') || fields.length > 3) return fallback();
          // {ne,..}: no label side, just the arrow parts; t1/b3: label near the start/end
          const lab = /^([1-3]?)(tb|lr|[tblr])([1-3]?)$/.exec(fields[1] || '');
          const parts = lab ? fields[2] || '' : fields[1] || '';
          if (!lab && fields.length > 2) return fallback();
          const style = pbArrowParts(parts);
          if (!style) return fallback();
          const labels = [];
          if (lab) {
            for (const s of lab[2]) { const l = readArg(row, j); labels.push([s, l.content]); j = l.end; }
          }
          let dx = 0;
          let dy = 0;
          for (const c of dir) { if (c === 'e') dx++; else if (c === 'w') dx--; else if (c === 's') dy++; else dy--; }
          const keys = ['r'.repeat(Math.max(0, dx) * times) + 'l'.repeat(Math.max(0, -dx) * times) + 'd'.repeat(Math.max(0, dy) * times) + 'u'.repeat(Math.max(0, -dy) * times), ...style];
          const digit = (lab && (lab[1] || lab[3])) || style.label;
          if (digit && /\\dgARROWPARTS/.test(body)) return fallback();
          const near = { 1: '{near start}', 3: '{near end}' }[digit] || '';
          for (const [s, l] of labels) {
            if (l.trim()) keys.push(`"{${l}}"${cdLabelLeft({ t: 'a', b: 'b', l: 'l', r: 'r' }[s], dx, dy) ? '' : "'"}${near}`);
          }
          at.arrows.push(`\\arrow[${keys.join(', ')}]`);
        }
      }
      if (!width) return fallback();
      const cd = grid.map((cells) => Array.from({ length: width }, (_, k) => (cells[k] ? `${cells[k].obj} ${cells[k].arrows.join(' ')}` : '')).join(' & ')).join(' \\\\\n');
      return T.tikzcd(cd, (t, display) => this.renderMath(t, display));
    }

    /** An xy-pic picture (\\xy … \\endxy): drawn through TikZ, else its source. */
    xyPicture(body) {
      const T = tikz();
      const pic = T && T.xyToTikz && T.xyToTikz(body);
      const html = pic && this.tikzpicture(pic);
      if (html && !/tikz-fallback|tikz-note/.test(html)) return html;
      return withSource('<span class="graphic-placeholder">[xy-pic picture]</span>', 'diagram', body);
    }

    taylorDiagram(body) {
      // A diagram means diagrams.sty, even without \usepackage: cells such as
      // \rTo^f B draw \rTo as an inline arrow.
      if (!this.taylorDiagrams) { this.taylorDiagrams = true; this._katexMacros = null; }
      // footnotes in the cells are made while drawing; a diagram that falls back to source takes them back
      // (and the labels in them)
      const notes = this.footnotes.length;
      const symbols = this.fnSymbols ? this.fnSymbols.length : 0;
      const fnCount = this.counters.footnote.value;
      const labels = Object.assign(Object.create(null), this.labels);
      // An arrow with no inline form, reached while KaTeX expands a cell, is
      // reported by a probe macro, not read from the drawn markup.
      const T = tikz();
      let hit = false;
      const probe = Object.create(null);
      for (const name of T?.taylorBlockArrows?.(this.diagramArrows) || []) {
        if (!this.macros[name]) probe['\\' + name] = () => { hit = true; return '\\square'; };
      }
      const outer = this.mathProbe;
      this.mathProbe = probe;
      // the first pass skips maths, but whether this grid is kept decides its footnotes' labels
      const draw = this.renderMathFn;
      if (!this.known) this.renderMathFn = this.options.renderMath || defaultRenderMath;
      let html;
      try {
        html = T?.taylorDiagram(body, (tex) => this.renderMath(tex, false), this.diagramArrows,
          (name) => this.macros[name] || this.paired[name] || null, () => hit);
      } finally {
        this.mathProbe = outer;
        this.renderMathFn = draw;
      }
      if (!html && this.footnotes.length > notes) {
        this.footnotes.length = notes;
        if (this.fnSymbols) this.fnSymbols.length = Math.min(symbols, this.fnSymbols.length);
        if (this.fnMarks) this.fnMarks.length = Math.min(notes, this.fnMarks.length);
        this.counters.footnote.value = fnCount;
        for (const [key, k] of this.mathNotes || []) if (k > notes) this.mathNotes.delete(key);
        for (const key of Object.keys(this.labels)) if (!(key in labels)) delete this.labels[key];
        Object.assign(this.labels, labels);
      }
      return html || withSource('<span class="graphic-placeholder">[commutative diagram]</span>', 'diagram', body);
    }

    /**
     * \unitlength after \setlength{\unitlength}{value}, from `prev` (null: TeX's
     * 1pt): in points when it can be read, so 2\unitlength doubles the old value;
     * else as written, which the picture then reports.
     */
    nextUnit(prev, value) {
      const T = tikz();
      if (!T || !T.picLength) return value;
      const before = prev ? T.picLength(prev, NaN) : 1;
      const pt = T.picLength(value, before);
      return pt > 0 ? `${pt}pt` : value;
    }

    /** LaTeX's picture environment, drawn as a TikZ picture (unit: \unitlength as written). */
    picture(body, unit) {
      const T = tikz();
      if (!T || !T.pictureToTikz) return '<span class="graphic-placeholder">[picture diagram]</span>';
      // coordinates and lengths it cannot read would put things in the wrong place
      // or squash a figure to a few points, so the picture says so
      const unread = [];
      const given = unit || this.unitlength;
      let pt = given ? T.picLength(given, NaN) : 1;
      if (!(pt > 0)) {
        unread.push(String(given).trim());
        pt = 1;
      }
      const html = this.tikzpicture(T.pictureToTikz(body, pt, unread));
      if (!unread.length || /tikz-note/.test(html)) return html;
      const list = [...new Set(unread)].slice(0, 3).map((t) => escapeHtml(t)).join(', ');
      const note = `<span class="tikz-note">This picture may be drawn at the wrong size: TeXglass could not read ${list}.</span>`;
      return html.replace(/<\/(span|div)>$/, (m) => note + m);
    }

    tikzpicture(body) {
      const T = tikz();
      if (T && T.tikzpicture) {
        let live = '';
        if (this.params.size && !this.inPicture) {
          // a picture that uses a \tgparam is drawn again when a slider moves (src/params.js)
          live = this.liveMark(body, ' data-tg-picture=""');
          for (const name of this.paramCs) {
            const p = this.params.get(name);
            const own = new RegExp('\\\\(?:[egx]?def|pgfmathsetmacro|(?:re)?newcommand)\\s*\\{?\\s*\\\\' + name + '(?![A-Za-z@])\\s*\\}?\\s*\\{\\s*([-+]?(?:\\d+\\.?\\d*|\\.\\d+))\\s*\\}').exec(body);
            if (own && p.seen === undefined) p.seen = own[1];
            if (this.locked.has(name)) body = setDefinitions(body, name, this.paramValue(name));
          }
          body = this.putValues(body);
        }
        this.inPicture++;
        let html;
        try {
          html = T.tikzpicture(body, {
            math: (t, display) => this.renderMath(t, display),
            text: (t) => this.flow(t, true),
            styles: this.tikzStyles || '',
            pgfplots: this.pgfplotsStyles || '',
            colors: this.tikzColors || null,
            macros: this.macros,
            // the document's \unitlength, for \put inside a TikZ picture
            unitlength: this.unitlength || null,
          });
        } finally {
          this.inPicture--;
        }
        // the mark goes inside the picture's element, which src/params.js replaces
        return live ? html.replace(/^(<(?:span|div) class="tg-diagram[^"]*">)/, (m) => m + live) : html;
      }
      return `<span class="graphic-placeholder">[tikzpicture diagram]</span>`;
    }

    // --- equation tags and numbers -------------------------------------------

    /** Expand user macros that stand for a \tag (\newcommand{\mytag}[1]{\tag{…}}), so the row is not numbered twice. */
    expandTagMacros(row) {
      const re = /\\([A-Za-z]+)/g;
      let m;
      while ((m = re.exec(row))) {
        const mac = this.macros[m[1]];
        if (!mac || !/\\tag\b/.test(mac.body)) continue;
        let j = m.index + m[0].length;
        const args = [];
        for (let k = 0; k < mac.nargs; k++) {
          if (k === 0 && mac.def !== null) {
            const o = readOpt(row, j);
            if (o) j = o.end;
            args.push(o ? o.content : mac.def);
          } else {
            const a = readArg(row, j);
            j = a.end;
            args.push(a.content);
          }
        }
        const body = mac.body.replace(/#(\d)/g, (_, d) => args[d - 1] || '');
        row = row.slice(0, m.index) + body + row.slice(j);
        re.lastIndex = m.index + body.length;
      }
      return row;
    }

    /** The number the next equation will get. */
    peekEquation() {
      const c = this.counters.equation;
      c.value++;
      try { return this.fmt('equation'); } finally { c.value--; }
    }

    /** Number one equation row, registering its labels. */
    numberRow(row, numbered, id) {
      let labels = [];
      // the paper's own names for these: \def\lb{\label}, \def\no{\nonumber}, \newcommand{\nn}{\notag}
      row = row.replace(/\\([A-Za-z@]+)(?![A-Za-z@])/g, (m, n) => {
        const mac = this.macros[n];
        const alias = mac && !mac.nargs && /^\s*\\(nonumber|notag|label)\s*$/.exec(mac.body);
        return alias ? '\\' + alias[1] : m;
      });
      row = row.replace(/\\label\s*(?:\[[^\]]*\]\s*)?\{((?:[^{}]|\{[^{}]*\})*)\}/g, (_, l) => { labels.push(l); return ''; });
      const numberedEnv = numbered;
      if (/\\(nonumber|notag)\b/.test(row)) {
        numbered = false;
        row = row.replace(/\\(nonumber|notag)\b/g, '');
      }
      row = this.expandTagMacros(row);
      // counters stepped in the row (\refstepcounter{subeqn}\tag{\thesubeqn}): stepped here, as TeX would
      row = row.replace(/\\(?:ref)?stepcounter\s*\{([A-Za-z@]+)\}/g, (_, c) => { this.step(c); return ''; });
      let tag = '';
      let num = '';
      const t = /\\tag(\*?)\s*(?=\{)/.exec(row);
      if (t) {
        // the tag may hold braces of its own: \tag*{$\mathsf{R_{ab}}$}
        const g = readGroup(row, t.index + t[0].length);
        row = row.slice(0, t.index) + row.slice(g.end);
        num = g.content;
        // a counter's value: \tag{\thesubeqn}, \tag{\arabic{n}}
        if (/^\s*(?:\\the[A-Za-z@]+|\\(?:arabic|alph|Alph|roman|Roman)\s*\{[A-Za-z@]+\})(?:\s*(?:\\the[A-Za-z@]+|\\(?:arabic|alph|Alph|roman|Roman)\s*\{[A-Za-z@]+\}|[-.,:()a-zA-Z0-9]))*\s*$/.test(num) &&
            [...num.matchAll(/\\the([A-Za-z@]+)|\{([A-Za-z@]+)\}/g)].every((x) => this.counters[x[1] || x[2]])) {
          num = stripTags(this.flow(num, true)).trim();
        }
        // a register's value: \tag{\the\EqNo} is drawn by KaTeX after what the row does
        // first (\global\advance\EqNo by1 … \tag{\the\EqNo}); references get the value
        // it has once the formula is drawn (see resolveRegisterTags), not a later one
        // (also through the paper's macros: \tag{\tagno} with \def\tagno{\the\n})
        const registerTag = this.registers && this.registers.size && this.registerReach().test(num);
        tag = `\\tag${t[1]}{${num}}`;
        if (registerTag) {
          // \texglasstagmark notes the registers where KaTeX draws this row's tag
          const mark = (this.tagMarks = (this.tagMarks || 0) + 1);
          const tex = num;
          tag = `\\texglasstagmark{${mark}}\\tag${t[1]}{\\texglasstaguse{${mark}}${num}}`;
          num = this.registerValues(tex);
          (this.registerTags || (this.registerTags = [])).push({ keys: labels.slice(), pending: this.pendingEqLabels ? this.pendingEqLabels.map((p) => p.key) : [], id, tex, mark });
        }
      } else if (numbered) {
        this.step('equation');
        num = this.fmt('equation');
        tag = `\\tag{${num}}`;
      }
      const pending = this.pendingEqLabels;
      if (pending && !tag && numberedEnv) {
        // \nonumber row in a numbered display: its \label waits for the next number (see displayMath)
        for (const l of labels) pending.push({ key: l, id });
        labels = [];
      } else if (pending && tag && pending.length) {
        for (const p of pending.splice(0)) this.setLabel(p.key, { num, kind: 'equation', id: p.id, name: num });
      }
      // a \label in an unnumbered display (equation*, \[…\]) gives the number around it, as in the PDF
      const outer = tag ? null : this.eqnarrayPeek ? this.peekEquation() : this.target ? this.target.num : null;
      for (const l of labels) this.setLabel(l, outer ? { num: outer, kind: 'equation', id, name: '', outer: true } : { num, kind: 'equation', id, name: num });
      return { tex: row, tag };
    }
  }

  // ---------------------------------------------------------------------------
  // More helpers
  // ---------------------------------------------------------------------------

  /**
   * A reference to an equation carries its number (data-num), so Go to by
   * label finds the right row of an align from the page alone, whatever the
   * link says ("Equation 2", \hyperref text).
   */
  /** An equation label whose number is a \tag holding TeX (a command or maths), not plain text. */
  function isTagTex(info) {
    return info.kind === 'equation' && /[\\$]/.test(info.num || '');
  }

  function eqNumAttr(info) {
    return info.kind === 'equation' && info.num && !info.outer ? ` data-num="${escapeHtml(info.num)}"` : '';
  }

  /**
   * Replace every match of `re` (global) in text by what fn(match) returns:
   * null to keep the match, a string, or a list of parts. A part is a string of
   * new text, a [from, to] span of `text` kept as it is (with its own source
   * offsets), or { text, map } carried from elsewhere. `map` (source offsets,
   * as from stripCommentsMap) is kept in step: new text before the first kept
   * span maps to the start of the match, new text after it to the match's last
   * character (so a block keeps the match's whole range), and new text between
   * spans to the end of the span before it. The match has `indices` (flag d).
   */
  function editMapped(text, map, re, fn) {
    if (!re.flags.includes('d')) re = new RegExp(re.source, re.flags + 'd');
    const out = [];
    const outMap = map ? [] : null;
    let last = 0;
    for (const m of text.matchAll(re)) {
      const r = fn(m);
      if (r == null) continue;
      const parts = (typeof r === 'string' ? [r] : r).filter((x) => x !== '');
      const str = parts.map((x) => (typeof x === 'string' ? x : Array.isArray(x) ? text.slice(x[0], x[1]) : x.text)).join('');
      if (str === m[0]) continue;
      const end = m.index + m[0].length;
      out.push(text.slice(last, m.index), str);
      if (outMap) {
        for (let k = last; k < m.index; k++) outMap.push(map[k]);
        const kept = parts.some((x) => typeof x !== 'string');
        const startAt = map[m.index] ?? map[map.length - 1] ?? 0;
        const endAt = map[Math.max(m.index, end - 1)] ?? startAt;
        let seen = false;
        let prev = startAt;
        parts.forEach((x, n) => {
          if (typeof x === 'string') {
            const after = seen && !parts.slice(n + 1).some((y) => typeof y !== 'string');
            for (let k = 0; k < x.length; k++) {
              outMap.push(!kept ? (n === parts.length - 1 && k === x.length - 1 ? endAt : startAt) : after ? endAt : seen ? prev : startAt);
            }
          } else if (Array.isArray(x)) {
            for (let k = x[0]; k < x[1]; k++) outMap.push(map[k]);
            if (x[1] > x[0]) prev = map[x[1] - 1];
            seen = true;
          } else {
            for (let k = 0; k < x.text.length; k++) outMap.push(x.map ? x.map[k] : startAt);
            if (x.map && x.map.length) prev = x.map[x.map.length - 1];
            seen = true;
          }
        });
      }
      last = end;
    }
    if (!out.length) return { text, map };
    out.push(text.slice(last));
    if (outMap) for (let k = last; k < text.length; k++) outMap.push(map[k]);
    return { text: out.join(''), map: outMap };
  }

  /** A capture group's span with the spaces around it left out, as a part for editMapped. */
  function trimmedSpan(m, group) {
    let [from, to] = m.indices[group] || [m.index, m.index];
    const t = m.input;
    while (from < to && /\s/.test(t[from])) from++;
    while (to > from && /\s/.test(t[to - 1])) to--;
    return [from, to];
  }

  /**
   * Literal code (verbatim environments, \verb, \lstinline) in a text, as
   * [from, to] spans, so source rewrites leave it as written.
   */
  function literalSpans(text) {
    const verbatim = new Set(VERBATIM_ENVS);
    const spans = [];
    const re = /\\(?:begin\s*\{([^{}]+)\}|(verb|lstinline)(?![A-Za-z@])\*?|newtcblisting(?![A-Za-z@])\s*(?:\[[^\]]*\]\s*)?\{([\w*-]+)\})/g;
    for (let m; (m = re.exec(text));) {
      // the second backslash of \\ (a line break) starts no command
      let slashes = 0;
      while (m.index - slashes > 0 && text[m.index - slashes - 1] === '\\') slashes++;
      if (slashes % 2) { re.lastIndex = m.index + 1; continue; }
      if (m[3]) { verbatim.add(m[3]); continue; }
      if (m[1] && verbatim.has(m[1].trim())) {
        const closing = '\\end{' + m[1].trim() + '}';
        const at = text.indexOf(closing, re.lastIndex);
        const end = at < 0 ? text.length : at + closing.length;
        spans.push([m.index, end]);
        re.lastIndex = end;
      } else if (m[2]) {
        const opt = m[2] === 'lstinline' ? readOpt(text, skipWhite(text, re.lastIndex)) : null;
        const end = inlineCode(text, opt ? opt.end : re.lastIndex, m[2] === 'lstinline').end;
        spans.push([m.index, end]);
        re.lastIndex = Math.max(end, re.lastIndex);
      }
    }
    return spans;
  }

  /** Whether a source is written in AMS-TeX (\input amstex, \documentstyle{amsppt}, \proclaim … \endproclaim). */
  function isAmsTex(text) {
    return /\\input\s*\{?\s*amstex(?![A-Za-z@])|\\documentstyle\s*(?:\[[^\]]*\])?\s*\{\s*amsppt\s*\}|\\end(?:topmatter|proclaim|demo)(?![A-Za-z@])/.test(text);
  }

  // AMS-TeX's \name … \endname displays, written as amsmath environments
  // (the display form is used when the whole $$ … $$ is one of them).
  const AMSTEX_DISPLAYS = { align: 'align*', gather: 'gather*', multline: 'multline*', alignat: 'alignat*' };
  const AMSTEX_INNER = {
    align: 'aligned', gather: 'gathered', alignat: 'alignedat', aligned: 'aligned', gathered: 'gathered', alignedat: 'alignedat',
    split: 'split', multline: 'gathered', cases: 'cases', matrix: 'matrix', pmatrix: 'pmatrix', bmatrix: 'bmatrix',
    vmatrix: 'vmatrix', Vmatrix: 'Vmatrix', smallmatrix: 'smallmatrix',
    // amscd's diagram written as commands (\CD … \endCD), as LaTeX allows for any environment
    CD: 'CD',
  };
  // \proclaim{Theorem 1} … \endproclaim and its friends in amsppt: the style of the statement
  const AMSTEX_STATEMENTS = { proclaim: 'plain', definition: 'definition', remark: 'remark', example: 'remark' };
  // Fields of an AMS-TeX reference (\ref \no 3 \by A. Author \paper Title \jour … \endref), as text
  const AMSTEX_REF_FIELDS = {
    by: (t) => `${t}, `, bysame: () => '\\rule[0.25em]{3em}{0.4pt}, ', paper: (t) => `\\emph{${t}}, `, book: (t) => `\\emph{${t}}, `,
    inbook: (t) => `in: ${t}, `, jour: (t) => `${t} `, vol: (t) => `\\textbf{${t}} `, yr: (t) => `(${t}), `, issue: (t) => `no. ${t}, `,
    pages: (t) => `${t}, `, page: (t) => `p. ${t}, `, publ: (t) => `${t}, `, publaddr: (t) => `${t}, `, eds: (t) => `${t} (eds.), `,
    ed: (t) => `${t} (ed.), `, procinfo: (t) => `${t}, `, finalinfo: (t) => `${t}, `, toappear: () => 'to appear, ', lang: (t) => `(${t}) `,
    transl: (t) => `${t}, `, moreref: () => '; ', paperinfo: (t) => `${t}, `, bookinfo: (t) => `${t}, `, miscnote: (t) => `${t}, `,
    lang_: () => '', yrtext: (t) => `${t}, `, x: () => '', manyby: (t) => `${t}, `,
  };

  /** One AMS-TeX reference (the text between \ref and \endref) as a \bibitem. */
  function amsTexRef(body) {
    let key = '';
    const parts = [];
    const fields = /\\([A-Za-z]+)(?![A-Za-z])/g;
    // fields start at their command and run to the next field command
    const starts = [];
    for (const m of body.matchAll(fields)) {
      if (m[1] === 'no' || m[1] === 'key' || AMSTEX_REF_FIELDS[m[1]]) {
        // only a field when not inside braces
        let depth = 0;
        for (let k = 0; k < m.index; k++) {
          if (body[k] === '\\') { k++; continue; }
          if (body[k] === '{') depth++; else if (body[k] === '}') depth--;
        }
        if (depth === 0) starts.push(m);
      }
    }
    for (const [n, m] of starts.entries()) {
      const end = n + 1 < starts.length ? starts[n + 1].index : body.length;
      const value = body.slice(m.index + m[0].length, end).trim().replace(/^\{([\s\S]*)\}$/, (all, inner) => readGroup(all, 0).end === all.length ? inner : all).trim();
      if (m[1] === 'no' || m[1] === 'key') key = key || value;
      else parts.push(AMSTEX_REF_FIELDS[m[1]](value));
    }
    const text = parts.join('').replace(/,\s*$/, '.');
    const k = key.replace(/[{}\s]/g, '');
    return `\\bibitem[${key}]{${k}} ${text}\n`;
  }

  /**
   * An AMS-TeX paper (\input amstex, \documentstyle{amsppt}) written out as the
   * LaTeX it stands for, so the rest of the converter reads it: \define as \def,
   * the top matter, \head … \endhead sections, \proclaim … \endproclaim
   * statements, \demo proofs, \roster lists, the \Refs list, and AMS-TeX's
   * displays (\align … \endalign, \cases … \endcases, \pmatrix …, \Sb … \endSb)
   * and unbraced \tag 2.1. The displays are written out in any paper, since
   * their \endname closers say what they are.
   */
  function amsTex(text, map) {
    let s = { text, map };
    const edit = (re, fn) => { s = editMapped(s.text, s.map, re, fn); };
    // literal code is set aside first (each piece as one placeholder) and put back at the end
    const literals = [];
    if (!/[\u0000\u0001]/.test(text)) {
      const out = [];
      const outMap = map ? [] : null;
      let last = 0;
      for (const [from, to] of literalSpans(text)) {
        const mark = `\u0000${literals.length}\u0001`;
        literals.push({ text: text.slice(from, to), map: map && map.slice(from, to) });
        out.push(text.slice(last, from), mark);
        if (outMap) {
          for (let k = last; k < from; k++) outMap.push(map[k]);
          for (let k = 0; k < mark.length; k++) outMap.push(map[k < mark.length - 1 ? from : to - 1]);
        }
        last = to;
      }
      if (literals.length) {
        out.push(text.slice(last));
        if (outMap) for (let k = last; k < text.length; k++) outMap.push(map[k]);
        s = { text: out.join(''), map: outMap };
      }
    }
    const has = (name) => new RegExp(String.raw`\\end${name}(?![A-Za-z@])`).test(s.text);
    // a command the paper defines itself (\def\CD, \newcommand{\endCD}), which keeps its own meaning
    const own = (name) => new RegExp(String.raw`\\(?:define|redefine|[egx]?def|let|(?:re)?newcommandx?\*?|providecommandx?\*?|DeclareRobustCommand\*?|DeclareMathOperator\*?|(?:New|Renew|Provide|Declare)(?:Expandable)?DocumentCommand|(?:New|Renew|Declare)CommandCopy|(?:New|Renew|Declare)EnvironmentCopy|LetLtxMacro|(?:math)?chardef|countdef|dimendef|skipdef|toksdef|font)\s*\{?\s*\\${name}(?![A-Za-z@])`).test(s.text);
    // \name … \endname, innermost first, so nested ones are written out too
    const pairs = (name, fn) => {
      if (!has(name)) return;
      const re = new RegExp(String.raw`\\${name}(?![A-Za-z@])((?:(?!\\${name}(?![A-Za-z@]))[\s\S])*?)\\end${name}(?![A-Za-z@])`, 'g');
      for (let pass = 0; pass < 8 && re.test(s.text); pass++) { re.lastIndex = 0; edit(re, fn); re.lastIndex = 0; }
    };
    // a group's span, after an optional {title} at its start: [titleSpan|null, restSpan]
    const titled = (m, g) => {
      const [from, to] = m.indices[g];
      let at = from;
      while (at < to && /\s/.test(m.input[at])) at++;
      if (m.input[at] !== '{') return [null, [from, to]];
      const tEnd = readGroup(m.input, at).end;
      return [[at + 1, tEnd - 1], [tEnd, to]];
    };
    const amstex = isAmsTex(s.text);
    if (amstex) {
      // a copy of amsppt.sty pasted into the paper: the converter reads AMS-TeX itself
      edit(/\\def\\filename\{amsppt\.sty\}[\s\S]*?\n[ \t]*\\endinput[ \t]*(?=\n)/g, () => '');
      edit(/\\input\s*\{?\s*amstex(?:\.tex)?\s*\}?/g, () => '');
      edit(/\\documentstyle\s*(?:\[[^\]]*\])?\s*\{\s*amsppt\s*\}/g, () => '\\documentclass{amsart}');
      if (!/\\documentclass/.test(s.text)) {
        const prefix = '\\documentclass{amsart}\n';
        s = { text: prefix + s.text, map: s.map && Array(prefix.length).fill(s.map[0] ?? 0).concat(s.map) };
      }
      edit(/\\(define|redefine|predefine)(?![A-Za-z@])/g, (m) => (m[1] === 'predefine' ? '\\let' : '\\def'));
      // set-up switches with nothing to show
      edit(/\\(?:NoBlackBoxes|TagsOnRight|TagsOnLeft|TagsAsMath|TagsAsText|NoRunningHeads|nologo|CenteredTagsOnSplits|TopOrBottomTagsOnSplits|LimitsOnSums|NoLimitsOnSums|LimitsOnInts|NoLimitsOnInts|LimitsOnNames|NoLimitsOnNames|UseAMSsymbols|loadbold|loadmsam|loadmsbm|loadeufm|loadeurm|loadeusm|loadeufb|loadeurb|loadeusb|loadeuex|BlackBoxes|refstyle\s*\{?\s*[A-C]\s*\}?|widestnumber\s*\\[A-Za-z]+\s*\{[^{}]*\}|keyformat\s*\{(?:[^{}]|\{[^{}]*\})*\}|(?:left|right)headtext\s*\{(?:[^{}]|\{[^{}]*\})*\}|(?:left|right)headtext(?=\s)[^\n]*?\\endheadtext|(?:page(?:width|height)|[hv]correction)\s*\{[^{}]*\})(?![A-Za-z@])/g, () => '');
      // the page's head and foot lines (\footline={\hss\tenrm\folio\hss}) are not drawn
      edit(/\\(?:foot|head)line\s*=?\s*\{(?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*\}/g, () => '');
      // \thanks … \endthanks in the top matter is an unmarked note on the first page: as LaTeX's
      // \thanks on the first author, so its mark sits by the names
      const thanks = [];
      if (/\\endauthor(?![A-Za-z@])/.test(s.text)) {
        edit(/\\thanks(?![A-Za-z@])\s*((?:(?!\\thanks(?![A-Za-z@]))[\s\S])*?)\\endthanks(?![A-Za-z@])/g, (m) => {
          const [from, to] = trimmedSpan(m, 1);
          thanks.push({ text: s.text.slice(from, to), map: s.map && s.map.slice(from, to) });
          return [''];
        });
      }
      edit(/\\author(?![A-Za-z@])\s*((?:(?!\\author(?![A-Za-z@]))[\s\S])*?)\\endauthor(?![A-Za-z@])/g,
        (m) => ['\\author{', trimmedSpan(m, 1), ...thanks.splice(0).flatMap((t) => ['\\thanks{', t, '}']), '}']);
      // the rest of the top matter: \title … \endtitle and the like, as LaTeX's one-argument commands
      edit(/\\(title|address|curraddr|email|urladdr|affil|thanks|date|keywords|subjclass|dedicatory|translator)(?![A-Za-z@])\s*((?:(?!\\\1(?![A-Za-z@]))[\s\S])*?)\\end\1(?![A-Za-z@])/g,
        (m) => [`\\${m[1]}{`, trimmedSpan(m, 2), '}']);
      edit(/\\abstract(?![A-Za-z@])\s*(?:\{\s*(?:\\[A-Za-z]+\s*)*(?:abstract|ABSTRACT|Abstract)\.?\s*\}\s*)?([\s\S]*?)\\endabstract(?![A-Za-z@])/g,
        (m) => ['\\begin{abstract}', m.indices[1], '\\end{abstract}']);
      const top = /\\topmatter(?![A-Za-z@])/.exec(s.text);
      const doc = /\\document(?![A-Za-z@])/.exec(s.text);
      if (top && !documentMark(s.text, 'begin')) {
        // the body starts at the top matter; \endtopmatter makes the title.
        // amsppt prints no date unless the paper gives one
        const date = /\\date(?![A-Za-z@])/.test(s.text) ? '' : '\\date{}';
        edit(/\\topmatter(?![A-Za-z@])/g, (m) => (m.index === top.index ? '\\begin{document}' + date : ''));
        edit(/\\endtopmatter(?![A-Za-z@])/g, () => '\\maketitle');
        edit(/\\document(?![A-Za-z@])/g, () => '');
      } else if (doc && !documentMark(s.text, 'begin')) {
        edit(/\\document(?![A-Za-z@])/g, (m) => (m.index === doc.index ? '\\begin{document}' : ''));
      }
      edit(/\\enddocument(?![A-Za-z@])/g, () => '\\end{document}');
      // section heads, with the numbers the author typed
      edit(/\\(specialhead|head|subhead|subsubhead)(?![A-Za-z@])\s*([\s\S]*?)\\end\1(?![A-Za-z@])/g, (m) => {
        const cmd = { specialhead: 'section', head: 'section', subhead: 'subsection', subsubhead: 'subsubsection' }[m[1]];
        return [`\\${cmd}*{`, trimmedSpan(m, 2), '}'];
      });
      // statements and proofs
      for (const [w, style] of Object.entries(AMSTEX_STATEMENTS)) {
        pairs(w, (m) => {
          const [title, rest] = titled(m, 1);
          const name = { proclaim: 'Theorem', definition: 'Definition', remark: 'Remark', example: 'Example' }[w];
          return [`\\begin{texglassproclaim}{${style}}{`, title || name, '}', rest, '\\end{texglassproclaim}'];
        });
      }
      pairs('demo', (m) => {
        const [title, rest] = titled(m, 1);
        return ['\\begin{texglassdemo}{', title || 'Proof', '}', rest, '\\end{texglassdemo}'];
      });
      pairs('pf', (m) => ['\\begin{texglassdemo}{Proof}', m.indices[1], '\\end{texglassdemo}']);
      // \roster \item … \endroster: items numbered (1), (2), …, or \item"(a)" with its own label
      if (has('roster')) {
        edit(/\\(?:item|itemitem)\s*"([^"\n]*)"/g, (m) => ['\\item[', m.indices[1], ']']);
        edit(/\\itemitem(?![A-Za-z@])/g, () => '\\item');
      }
      pairs('roster', (m) => ['\\begin{enumerate}[label=(\\arabic*)]', m.indices[1], '\\end{enumerate}']);
      // the list of references: each \ref … \endref keeps its own place in the source
      if (/\\endRefs(?![A-Za-z@])/.test(s.text)) {
        edit(/\\Refs(?![A-Za-z@])([\s\S]*?)\\endRefs(?![A-Za-z@])/g, (m) => {
          const [from] = m.indices[1];
          const parts = ['\\begin{thebibliography}{99}\n'];
          for (const r of m[1].matchAll(/\\ref(?![A-Za-z@])([\s\S]*?)\\endref(?![A-Za-z@])/g)) {
            const a = from + r.index;
            const b = a + r[0].length;
            const item = amsTexRef(r[1]);
            parts.push({ text: item, map: s.map && Array.from(item, (c, k) => (k === item.length - 1 ? s.map[b - 1] : s.map[a])) });
          }
          parts.push('\\end{thebibliography}');
          return parts;
        });
      }
      // \tag 2.1 without braces, up to the end of its line in the display
      edit(/\\tag(?![A-Za-z@])[ \t]*(?![ \t{])((?:[^\\$&\n{}\u0000]|\\[A-Za-z@]+|\{[^{}]*\})+?)[ \t]*(?=\\\\|\\cr(?![A-Za-z@])|\\end|\$|\n|&)/g,
        (m) => ['\\tag{', trimmedSpan(m, 1), '}']);
      edit(/\\flushpar(?![A-Za-z@])/g, () => '\\noindent ');
      // AMS-TeX's delimited forms: \overset X\to Y, \underset X\to Y and \sideset X\and Y\to\sum
      // as amsmath's \overset{X}Y, \underset{X}Y, \sideset{X}{Y}\sum (X, Y within one
      // formula, with balanced braces)
      // (\( \) \[ \] end a formula too; a paper that defines these commands itself keeps its own)
      const part = String.raw`((?:[^{}\\$]|\\(?!(?:to|and)(?![A-Za-z@]))[A-Za-z@]+(?![A-Za-z@])|\\[^A-Za-z@()[\]]|\{(?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*\})*?)`;
      if (/\\(?:over|under)set(?![A-Za-z@])/.test(s.text) && !own('overset') && !own('underset')) {
        edit(new RegExp(String.raw`\\(overset|underset)(?![A-Za-z@])${part}\\to(?![A-Za-z@])`, 'g'), (m) => [`\\${m[1]}{`, trimmedSpan(m, 2), '}']);
      }
      if (/\\sideset(?![A-Za-z@])/.test(s.text) && !own('sideset')) {
        edit(new RegExp(String.raw`\\sideset(?![A-Za-z@])${part}\\and(?![A-Za-z@])${part}\\to(?![A-Za-z@])`, 'g'), (m) => ['\\sideset{', trimmedSpan(m, 1), '}{', trimmedSpan(m, 2), '}']);
      }
    }
    // whole displays: $$\align … \endalign$$ as align* (numbered rows keep their \tag)
    for (const [w, env] of Object.entries(AMSTEX_DISPLAYS)) {
      if (!has(w)) continue;
      // \alignat3 or \alignat{3}: the number of column pairs
      const count = w === 'alignat' ? String.raw`(\s*\{\s*\d+\s*\}|\s*\d+)` : '()';
      edit(new RegExp(String.raw`\$\$\s*\\${w}(?![A-Za-z@])${count}((?:(?!\\${w}(?![A-Za-z@]))[\s\S])*?)\\end${w}(?![A-Za-z@])\s*\$\$`, 'g'),
        (m) => [`\\begin{${env}}${w === 'alignat' ? `{${m[1] ? m[1].replace(/[\s{}]/g, '') : '1'}}` : ''}`, m.indices[2], `\\end{${env}}`]);
    }
    // \topaligned … \endtopaligned, \botaligned: an aligned, centred on its line (KaTeX's
    // aligned takes no [t] or [b]); a \topaligned closed by \endaligned too, as AMS-TeX allows
    pairs('topaligned', (m) => ['\\begin{aligned}', m.indices[1], '\\end{aligned}']);
    pairs('botaligned', (m) => ['\\begin{aligned}', m.indices[1], '\\end{aligned}']);
    if (has('aligned')) edit(/\\(top|bot)aligned(?![A-Za-z@])/g, () => '\\aligned');
    // the rest are inside a formula
    for (const [w, env] of Object.entries(AMSTEX_INNER)) {
      // amscd's \CD … \endCD only while the paper has no \CD or \endCD of its own (defined or copied),
      // and only a body with amscd's arrows (@>>>, @VVV, @=), so what it is is read from its content
      if (w === 'CD' && (own('CD') || own('endCD'))) continue;
      pairs(w, (m) => {
        if (w === 'CD' && !/@(?:[<>VA=|.])/.test(m[1])) return [m.indices[0]];
        if (env !== 'alignedat') return [`\\begin{${env}}`, m.indices[1], `\\end{${env}}`];
        const n = /^\s*\{?\s*(\d+)\s*\}?/.exec(m[1]);
        const [from, to] = m.indices[1];
        return [`\\begin{alignedat}{${n ? n[1] : '1'}}`, [from + (n ? n[0].length : 0), to], '\\end{alignedat}'];
      });
    }
    // \sum\Sb i<j \\ i\ne k\endSb: stacked limits
    pairs('Sb', (m) => ['_{\\substack{', trimmedSpan(m, 1), '}}']);
    pairs('Sp', (m) => ['^{\\substack{', trimmedSpan(m, 1), '}}']);
    // the literal code back in its place
    if (literals.length) edit(/\u0000(\d+)\u0001/g, (m) => [literals[+m[1]]]);
    return s;
  }

  /**
   * Where \begin{document} (or \end{document}) is: { at, length }, or null.
   * Some papers hide it behind a macro of their own, as in
   * \newcommand{\bd}{\begin{document}} … \bd, so the first use of such a macro counts too.
   */
  function documentMark(src, which) {
    // the first one that is not inside such a definition
    for (const m of src.matchAll(new RegExp(String.raw`\\${which}\s*\{document\}`, 'g'))) {
      const line = src.slice(src.lastIndexOf('\n', m.index) + 1, m.index);
      // \string\begin{document} in a message (\typeout{… \string\begin{document}}) is text
      if (/\\(?:string|noexpand)\s*$/.test(line)) continue;
      if (!/\\(?:(?:re)?newcommand|providecommand|[gex]?def)(?![A-Za-z@])/.test(line)) return { at: m.index, length: m[0].length };
    }
    const def = new RegExp(String.raw`\\(?:(?:re)?newcommand\*?\s*\{?\s*|def\s*)\\([A-Za-z]+)\s*\}?\s*\{\s*\\${which}\s*\{document\}\s*\}`).exec(src);
    if (!def) return null;
    const use = new RegExp(String.raw`\\${def[1]}(?![A-Za-z@])`, 'g');
    use.lastIndex = def.index + def[0].length;
    const m = use.exec(src);
    return m ? { at: m.index, length: m[0].length } : null;
  }

  /**
   * Macros that stand for half of an environment, as in \def\be{\begin{equation}}
   * and \def\ee{\end{equation}}, are written out in the source first, so the
   * environment is seen whole. (Expanded one at a time, \be would make an empty
   * equation.) Also follows a paper's own name for \newcommand, as in
   * \newcommand{\newcom}{\newcommand}. `map` (source offsets, as from
   * stripCommentsMap) is kept in step: written-out text maps to the macro it came from.
   */
  /** Where the group around text[i] closes (its } or \endgroup), or text.length at the top level. */
  function groupClose(text, i) {
    let depth = 0;
    for (let k = i; k < text.length; k++) {
      const c = text[k];
      if (c === '\\') {
        if (depth === 0 && text.startsWith('\\endgroup', k) && !/[A-Za-z@]/.test(text[k + 9] || '')) return k;
        if (text.startsWith('\\begingroup', k) && !/[A-Za-z@]/.test(text[k + 11] || '')) depth++;
        else if (text.startsWith('\\endgroup', k) && !/[A-Za-z@]/.test(text[k + 9] || '')) depth--;
        k++;
      } else if (c === '%') { while (k < text.length && text[k] !== '\n') k++; }
      else if (c === '{') depth++;
      else if (c === '}') { if (depth === 0) return k; depth--; }
    }
    return text.length;
  }

  /**
   * The conditionals of a text: the branches TeX skips for sure (\iffalse's first, \iftrue's
   * \else) as skipped, and every other conditional (\ifnum1=2, a \newif flag), which this pass
   * does not decide, as uncertain: [from, to] spans each. Nested \if… \fi are counted.
   */
  function conditionals(text, literal = []) {
    const skipped = [];
    const uncertain = [];
    const open = [];
    const re = /\\(if[A-Za-z@]*|else|fi)(?![A-Za-z@])/g;
    for (const m of text.matchAll(re)) {
      if (literal.some(([a, b]) => m.index >= a && m.index < b)) continue; // \verb|\iffalse| is only shown
      if (m[1] === 'else') { if (open.length && open[open.length - 1].elseAt < 0) open[open.length - 1].elseAt = m.index; continue; }
      if (m[1] !== 'fi') { open.push({ kind: m[1], from: m.index, elseAt: -1 }); continue; }
      const c = open.pop();
      if (!c) continue;
      const end = m.index + m[0].length;
      if (c.kind === 'iffalse') skipped.push([c.from, c.elseAt < 0 ? end : c.elseAt]);
      else if (c.kind === 'iftrue') { if (c.elseAt >= 0) skipped.push([c.elseAt, end]); }
      else uncertain.push([c.from, end]);
    }
    return { skipped, uncertain };
  }

  function expandEnvShorthands(text, map) {
    const DEFINERS = ['newcommand', 'renewcommand', 'providecommand', 'def', 'gdef', 'edef', 'xdef'];
    // a paper's own name for \begin or \end (\def\bg{\begin}, then \def\be{\bg{equation}}):
    // written out first, so the shorthands that use it are seen as halves of environments
    const names = /\\(?:(?:re)?newcommand\*?|[gex]?def)\s*(?:\{\s*\\([A-Za-z@]+)\s*\}|\\([A-Za-z@]+))\s*\{\s*\\(begin|end)\s*\}/g;
    for (const n of [...text.matchAll(names)]) {
      const name = n[1] || n[2];
      const use = new RegExp(String.raw`\\${name}(?![A-Za-z@])(?=\s*\{)`, 'g');
      const out = [];
      const outMap = map ? [] : null;
      let last = 0;
      for (const m of text.matchAll(use)) {
        if (/\\(?:(?:re)?newcommand|providecommand)\*?\s*\{?\s*$|\\(?:[gex]?def|let)\s*$/.test(text.slice(Math.max(0, m.index - 24), m.index))) continue;
        const word = '\\' + n[3];
        out.push(text.slice(last, m.index), word);
        if (outMap) {
          for (let k = last; k < m.index; k++) outMap.push(map[k]);
          for (let k = 0; k < word.length; k++) outMap.push(map[m.index]);
        }
        last = m.index + m[0].length;
      }
      if (!out.length) continue;
      out.push(text.slice(last));
      if (outMap) {
        for (let k = last; k < text.length; k++) outMap.push(map[k]);
        map = outMap;
      }
      text = out.join('');
    }
    for (let pass = 0; pass < 3; pass++) {
      const definers = DEFINERS.slice();
      const alias = /\\(?:(?:re)?newcommand\*?\s*\{\s*\\([A-Za-z@]+)\s*\}\s*\{\s*|let\s*\\([A-Za-z@]+)\s*=?\s*)\\((?:re)?newcommand|providecommand|[gex]?def)(?![A-Za-z@])\s*\}?/g;
      for (const m of text.matchAll(alias)) definers.push(m[1] || m[2]);
      const def = new RegExp(String.raw`\\(?:${definers.join('|')})\*?(?![A-Za-z@])\s*(?:\{\s*\\([A-Za-z@]+)\s*\}|\\([A-Za-z@]+))\s*(?=\{)`, 'g');
      const defs = Object.create(null); // name -> [{ from, body }] in source order
      let found = false;
      // definitions TeX skips (\iffalse … \fi) define nothing
      const shown = literalSpans(text); // and those in literal code (\verb|\def\D{$}|) are only shown
      // (a conditional written in a macro's body runs only when the macro does: \def\hide{\iffalse})
      const deferred = [...text.matchAll(def)].map((m) => [m.index, readGroup(text, m.index + m[0].length).end]);
      const { skipped, uncertain } = conditionals(text, shown.concat(deferred));
      const bodies = []; // where definitions' bodies stand
      for (const m of text.matchAll(def)) {
        if (skipped.some(([a, b]) => m.index >= a && m.index < b) || shown.some(([a, b]) => m.index >= a && m.index < b)) continue;
        const g = readGroup(text, m.index + m[0].length);
        const name = m[1] || m[2];
        // \providecommand of a name already defined does nothing
        if (/^\\providecommand/.test(m[0]) && defs[name]) continue;
        const counts = Object.create(null);
        let first = null;
        for (const e of g.content.matchAll(/\\(begin|end)\s*\{([^}]*)\}/g)) {
          if (!first) first = e[1];
          counts[e[2]] = (counts[e[2]] || 0) + (e[1] === 'begin' ? 1 : -1);
        }
        // also a formula's half (\def\qed{\eqno\square $$}, ending the display it is used in)
        // (\$ and other escapes left out, but as a space, so $\;$ stays two single dollars)
        const dollars = g.content.replace(/\\csname(?![A-Za-z@])[^]*?\\endcsname/g, '').replace(/\\./g, ' ');
        const doubles = (dollars.match(/\$\$/g) || []).length;
        // (a paper's own, not package internals such as \gdef\@@display{$$}, which \let copies,
        // or \def\endtabular{… $\egroup} closing a group the package opened)
        // (a definition inside another macro's body happens only when that macro runs)
        // (and one under a test this pass cannot decide, \ifnum1=2 … \fi, is left to the renderer)
        const nested = bodies.some(([a, b]) => m.index > a && m.index < b) || uncertain.some(([a, b]) => m.index > a && m.index < b);
        const halfMath = !nested && !/@/.test(name + g.content) && !/\\(?:[eb]group|begingroup|endgroup|[gex]?def|let|newcommand)(?![A-Za-z@])/.test(g.content) && (doubles % 2 === 1 || (dollars.replace(/\$\$/g, '').match(/\$/g) || []).length % 2 === 1);
        const unbalanced = first === 'end' || halfMath || Object.values(counts).some((c) => c !== 0);
        const list = defs[name] || (defs[name] = []);
        const before = list.length ? list[list.length - 1] : null;
        list.push({ from: g.end, body: unbalanced ? g.content : null, half: halfMath && !(first === 'end' || Object.values(counts).some((c) => c !== 0)) });
        // a formula half defined inside a group ({\def\D{$}} …) ends with that group, as in TeX,
        // unless it is global (\gdef, \global\def)
        if (halfMath && !/^\\(?:[gx]def)/.test(m[0]) && !/\\global\s*$/.test(text.slice(Math.max(0, m.index - 12), m.index))) {
          const close = groupClose(text, g.end);
          if (close < text.length) list.push({ from: close, body: before ? before.body : null, half: before ? before.half : false });
        }
        bodies.push([m.index, g.end]);
        if (unbalanced) found = true;
      }
      if (!found) break;
      // a name given another meaning later (\let\D\relax, \def\D#1{…} with parameters) is no
      // longer the shorthand from there on
      for (const m of text.matchAll(/\\(?:let\s*\\([A-Za-z@]+)(?![A-Za-z@])|[gex]?def\s*\\([A-Za-z@]+)(?![A-Za-z@])\s*(?=[^\s{]))/g)) {
        const name = m[1] || m[2];
        if (!defs[name] || skipped.some(([a, b]) => m.index >= a && m.index < b) || shown.some(([a, b]) => m.index >= a && m.index < b)) continue;
        defs[name].push({ from: m.index + m[0].length, body: null });
        defs[name].sort((a, b) => a.from - b.from);
      }
      const out = [];
      const outMap = map ? [] : null;
      let last = 0;
      let changed = false;
      // literal code (\verb|\D|, verbatim) shows the name as written
      const literal = literalSpans(text);
      for (const m of text.matchAll(/\\([A-Za-z@]+)|\\./g)) {
        const list = m[1] && defs[m[1]];
        if (!list) continue;
        if (literal.some(([a, b]) => m.index >= a && m.index < b)) continue;
        let d = null;
        for (const x of list) if (x.from <= m.index) d = x;
        if (!d || d.body === null) continue;
        // a formula half named in another macro's body is that macro's when it is used
        // (\def\saved{\D} keeps \D, which may be redefined before \saved is used)
        if (d.half && bodies.some(([a, b]) => m.index > a && m.index < b)) continue;
        // the name in a later \renewcommand{\be}… stays as it is
        // (nor the macro \let copies: \let\saved\D)
        if (/\\(?:(?:re)?newcommand|providecommand)\*?\s*\{?\s*$|\\(?:[gex]?def|let)\s*$|\\let\s*\\[A-Za-z@]+\s*=?\s*$/.test(text.slice(Math.max(0, m.index - 64), m.index))) continue;
        out.push(text.slice(last, m.index), d.body);
        if (outMap) {
          for (let k = last; k < m.index; k++) outMap.push(map[k]);
          for (let k = 0; k < d.body.length; k++) outMap.push(map[m.index]);
        }
        last = m.index + m[0].length;
        changed = true;
      }
      if (!changed) break;
      out.push(text.slice(last));
      if (outMap) {
        for (let k = last; k < text.length; k++) outMap.push(map[k]);
        map = outMap;
      }
      text = out.join('');
    }
    return { text, map };
  }

  // --- TeX conditionals --------------------------------------------------------
  //
  // Authors' macros, and the copies of package code that come with some
  // papers, test things with \ifx, \ifmmode, \ifnum or flags made with \newif,
  // then pick a branch with \else … \fi. Both in text and inside formulas
  // (through KaTeX macros) one branch is chosen, as TeX would, where the
  // test can be worked out; tests about TeX's internals (\ifdim, \ifvoid …)
  // count as false.

  const PRIMITIVE_IFS = new Set([
    'if', 'ifcat', 'ifnum', 'ifdim', 'ifodd', 'ifvmode', 'ifhmode', 'ifmmode', 'ifinner', 'ifvoid', 'ifhbox',
    'ifvbox', 'ifx', 'ifeof', 'iftrue', 'iffalse', 'ifcase', 'ifdefined', 'ifcsname', 'iffontchar', 'ifincsname',
  ]);
  // Flags that common packages (ifpdf, ifxetex, ifluatex, …) set, as TeXglass would answer them.
  const DEFAULT_FLAGS = {
    ifpdf: true, ifPDFTeX: true, ifpdftex: true, ifxetex: false, ifXeTeX: false, ifluatex: false, ifLuaTeX: false,
    ifvtex: false, iftutex: false, ifdraft: false,
    // texglass.sty: false in LaTeX, true here (\newif\iftexglass and \texglassfalse leave it so)
    iftexglass: true,
  };

  /** Read one token: a control sequence (with the spaces after a word) or a character. */
  function readToken(src, i) {
    while (i < src.length && /\s/.test(src[i])) i++;
    if (src[i] !== '\\') return { tok: src[i] || '', end: Math.min(src.length, i + 1) };
    let j = i + 1;
    if (isLetter(src[j])) {
      while (isLetter(src[j])) j++;
      return { tok: src.slice(i, j), end: skipInline(src, j) };
    }
    return { tok: src.slice(i, j + 1), end: j + 1 };
  }

  /** The picture a Scientific Word \special names (filename 'fig.gif'), or null. */
  function specialPicture(text) {
    if (!/language\s*"Scientific Word"/.test(text)) return null;
    const m = /filename\s*'([^']+)'/.exec(text) || /filename\s*"([^"]+)"/.exec(text);
    return m && /^[\w./-]+$/.test(m[1]) ? m[1] : null;
  }

  /** A whole number written out, as in \ifnum 3>2 or \ifcase 1: { value, end }, or null. */
  function readNumber(src, i) {
    const m = /^\s*([+-]?\s*\d+)\s?/.exec(src.slice(i, i + 40));
    return m ? { value: parseInt(m[1].replace(/\s/g, ''), 10), end: i + m[0].length } : null;
  }
  const readNumberText = readNumber;

  /**
   * From inside a conditional, skip to its \fi (or, with `stop`, to an \else or
   * \or at the same level): { end, at } with `at` the word found, or null if
   * there is none, in which case nothing should be skipped.
   */
  function skipConditional(src, i, stop, isCond) {
    const re = /\\([A-Za-z@]+)|\\./g;
    re.lastIndex = i;
    let depth = 0;
    let m;
    while ((m = re.exec(src))) {
      const n = m[1];
      if (!n) continue;
      if (isCond(n)) depth++;
      else if (n === 'fi') {
        if (depth-- === 0) return { end: m.index + m[0].length, at: 'fi' };
      } else if (stop && depth === 0 && (n === 'else' || n === 'or')) {
        // the branch starts after the spaces that end the control word (\else Even)
        const end = m.index + m[0].length;
        return { end: end + /^[ \t]*/.exec(src.slice(end, end + 40))[0].length, at: n };
      }
    }
    return null;
  }

  /** The same skip inside KaTeX, on its tokens. Returns the word it stopped at. */
  function katexSkip(ctx, stop) {
    let depth = 0;
    for (;;) {
      const t = ctx.popToken();
      if (t.text === 'EOF') { ctx.pushToken(t); return null; }
      if (t.text[0] !== '\\') continue;
      const n = t.text.slice(1);
      if (katexIsCond(ctx, n)) depth++;
      else if (n === 'fi') {
        if (depth-- === 0) return 'fi';
      } else if (stop && depth === 0 && (n === 'else' || n === 'or')) return n;
    }
  }

  function katexIsCond(ctx, n) {
    if (PRIMITIVE_IFS.has(n) || /^if@/.test(n)) return true;
    const m = /^if/.test(n) && ctx.macros.get('\\' + n);
    return m === '\\iftrue' || m === '\\iffalse';
  }

  const katexPop = (ctx) => {
    let t = ctx.popToken();
    while (t.text === ' ') t = ctx.popToken();
    return t;
  };

  /** What a token means, for \ifx: equal strings mean the same thing. */
  function katexMeaning(ctx, t) {
    if (t.text[0] !== '\\') return 'char:' + t.text;
    if (/^\\(@?undefined)$/.test(t.text)) return 'undefined';
    const m = ctx.macros.get(t.text);
    if (m === undefined) return ctx.isDefined(t.text) ? 'prim:' + t.text : 'undefined';
    if (typeof m === 'string') return 'macro:' + m;
    return m;
  }

  /** A whole number from KaTeX's tokens (digits, spaces), or null. */
  function katexNumber(ctx) {
    let s = '';
    let t = katexPop(ctx);
    // a command that gives the number (\pdfstrcmp{a}{b}) is expanded first, as TeX does
    if (/^\\[A-Za-z@]+$/.test(t.text) && typeof ctx.macros.get(t.text) === 'function' && NUMBER_MACROS.has(t.text)) {
      ctx.pushToken(t);
      t = ctx.expandNextToken();
      while (t.text === ' ') t = ctx.popToken();
    }
    if (t.text === '-' || t.text === '+') { s = t.text; t = katexPop(ctx); }
    // one of the paper's count registers, or \the / \number of one (see countMacros)
    const register = (tok) => {
      const m = ctx.macros.get(tok.text);
      return m && m.texglassCount === 'register' && m.texglassValue ? m.texglassValue(ctx) : null;
    };
    if (t.text === '\\the' || t.text === '\\number') {
      const next = katexPop(ctx);
      const v = register(next);
      if (v !== null) return s === '-' ? -v : v;
      ctx.pushToken(next);
    } else {
      const v = register(t);
      if (v !== null) return s === '-' ? -v : v;
    }
    while (/^\d$/.test(t.text)) { s += t.text; t = ctx.popToken(); }
    if (t.text !== ' ') ctx.pushToken(t);
    return /\d/.test(s) ? parseInt(s, 10) : null;
  }

  const NUMBER_MACROS = new Set(['\\pdfstrcmp']);

  const katexBranch = (ctx, value) => {
    if (!value) katexSkip(ctx, true);
    return '';
  };

  const CONDITIONAL_MACROS = {
    '\\iftrue': '',
    '\\iffalse': (ctx) => katexBranch(ctx, false),
    '\\else': (ctx) => { katexSkip(ctx, false); return ''; },
    '\\or': (ctx) => { katexSkip(ctx, false); return ''; },
    '\\fi': '',
    '\\ifmmode': '\\iftrue',
    '\\ifinner': '\\iffalse',
    '\\ifvmode': '\\iffalse',
    '\\ifhmode': '\\iffalse',
    '\\ifx': (ctx) => {
      const a = katexPop(ctx);
      const b = katexPop(ctx);
      return katexBranch(ctx, a.text === b.text || katexMeaning(ctx, a) === katexMeaning(ctx, b));
    },
    '\\if': (ctx) => katexBranch(ctx, katexPop(ctx).text === katexPop(ctx).text),
    '\\ifcat': (ctx) => katexBranch(ctx, katexPop(ctx).text === katexPop(ctx).text),
    '\\ifdefined': (ctx) => {
      const t = katexPop(ctx);
      return katexBranch(ctx, katexMeaning(ctx, t) !== 'undefined');
    },
    '\\ifcsname': (ctx) => {
      let name = '';
      for (let t = ctx.popToken(); t.text !== '\\endcsname' && t.text !== 'EOF'; t = ctx.popToken()) name += t.text;
      return katexBranch(ctx, ctx.isDefined('\\' + name.trim()));
    },
    '\\ifnum': (ctx) => {
      const a = katexNumber(ctx);
      const rel = a === null ? null : katexPop(ctx).text;
      const b = rel && /^[<=>]$/.test(rel) ? katexNumber(ctx) : null;
      return katexBranch(ctx, b !== null && (rel === '<' ? a < b : rel === '>' ? a > b : a === b));
    },
    '\\ifodd': (ctx) => {
      const a = katexNumber(ctx);
      return katexBranch(ctx, a !== null && a % 2 !== 0);
    },
    '\\ifcase': (ctx) => {
      let n = katexNumber(ctx) || 0;
      while (n-- > 0) {
        const at = katexSkip(ctx, true);
        if (at !== 'or') break;
      }
      return '';
    },
  };
  for (const n of ['ifdim', 'ifvoid', 'ifhbox', 'ifvbox', 'ifeof', 'iffontchar', 'ifincsname']) {
    CONDITIONAL_MACROS['\\' + n] = (ctx) => katexBranch(ctx, false);
  }

  // Low-level TeX that KaTeX cannot run. A paper that redefines a command
  // KaTeX already has (tcilatex: \def\alpha{{\Greekmath 010B}}, with
  // \mathchar inside) with these keeps KaTeX's own.
  const LOW_LEVEL = /\\(?:mathchar|mathcode|char|count|countdef|setbox|box|wd|ht|dp|advance|multiply|divide|loop|fam|mathgroup|csname|expandafter|futurelet|afterassignment|edef|xdef|aftergroup|uppercase|lowercase|string|number|romannumeral|the|chardef|mathchardef|vbox|vtop)(?![A-Za-z@])/;

  // Scientific WorkPlace's tcilatex builds these integrals with \futurelet; what they draw:
  const LOW_LEVEL_FALLBACK = {};
  for (const [k, v] of Object.entries({ int: '\\int', iint: '\\iint', iiint: '\\iiint', oint: '\\oint' })) {
    LOW_LEVEL_FALLBACK['d' + k] = '\\displaystyle' + v;
    LOW_LEVEL_FALLBACK['t' + k] = '\\textstyle' + v;
  }

  /**
   * A macro built from TeX internals KaTeX cannot run (see LOW_LEVEL). If it
   * redefines a command KaTeX has, KaTeX's own is used, here and in the rest of
   * the paper's formulas: the paper's definition is taken out of the shared
   * table (as a global \let would). Otherwise it is tried as written, since
   * the internals may sit in a branch a conditional skips.
   */
  function lowLevelMacro(key, own) {
    // (texglassBody: what it says, for readers that look through it, see userMacro)
    return Object.assign((ctx) => {
      const mine = ctx.macros.get(key);
      ctx.macros.set(key, undefined, true);
      if (ctx.isDefined(key)) return key;
      ctx.macros.set(key, mine, true);
      if (LOW_LEVEL_FALLBACK[key.slice(1)]) return LOW_LEVEL_FALLBACK[key.slice(1)];
      return typeof own === 'function' ? own(ctx) : own;
    }, { texglassBody: typeof own === 'string' ? own : own && own.texglassBody });
  }

  function attachHead(head, content) {
    // Put a run-in heading ("Theorem 1.2.") inside the first paragraph.
    if (content.startsWith('<p>')) return '<p>' + head + content.slice(3);
    return `<p class="thm-head-only">${head}</p>${content}`;
  }

  /**
   * Words set between two $ inside a formula, as in an array cell `0 & $if$ r<1` (where
   * TeX leaves maths for the cell's text) or a display `a=b$ and $c=d`: text there
   * (\text{if}). Only when every such stretch is plain words, the formula holds no
   * paragraph break and its own part reads as maths, not prose; otherwise (a formula that
   * runs on into the paper's text, `is a subgroup of $G$. The map`, as after a macro that
   * closes a display itself) it is left as written, and shown as an error.
   * Arguments of text commands (\text{… $x$ …}, \mbox, \hbox) keep theirs.
   */
  // (KaTeX's message, also as it stands escaped in an error's title)
  const SHIFT_IN_MATH = /Can(?:'|&#x27;|&#39;)t use function (?:'|&#x27;|&#39;)\$(?:'|&#x27;|&#39;) in math mode/;
  function wordsBetweenShifts(tex) {
    if (/\n[ \t]*\n|\\par(?![A-Za-z@])/.test(tex)) return tex;
    // (only the formula's own: one in a group is an argument's, as in \node{$a$})
    const shifts = [];
    let depth = 0;
    for (let i = 0; i < tex.length; i++) {
      const c = tex[i];
      if (c === '{') depth++;
      else if (c === '}') depth--;
      else if (c === '\\') {
        const w = /^\\([A-Za-z@]+)\s*/.exec(tex.slice(i, i + 40));
        if (w && /^(?:text[a-z]*|mbox|hbox|fbox|makebox|framebox|intertext|shortintertext|tag)$/.test(w[1]) && tex[i + w[0].length] === '{') {
          i = readGroup(tex, i + w[0].length).end - 1;
          continue;
        }
        i += w ? w[0].length - 1 : 1;
      } else if (c === '$' && depth === 0) shifts.push(i);
    }
    if (!shifts.length || shifts.length % 2) return tex;
    let out = '';
    let at = 0;
    for (let k = 0; k < shifts.length; k += 2) {
      const words = tex.slice(shifts[k] + 1, shifts[k + 1]);
      if (!/^[\p{L}\p{N}\s.,;:!?'()\-]*$/u.test(words) || !/\p{L}/u.test(words)) return tex;
      out += tex.slice(at, shifts[k]) + '\\text{' + words + '}';
      at = shifts[k + 1] + 1;
    }
    // (three words in a row outside them: prose)
    let own = tex.slice(0, shifts[0]);
    for (let k = 1; k < shifts.length - 1; k += 2) own += ' ' + tex.slice(shifts[k] + 1, shifts[k + 1]);
    own += ' ' + tex.slice(shifts[shifts.length - 1] + 1);
    if (/(?:^|[^\p{L}])\p{L}{2,}\s+\p{L}{2,}\s+\p{L}{2,}(?![\p{L}])/u.test(own.replace(/\\[A-Za-z@]+/g, ' \\ '))) return tex;
    return out + tex.slice(at);
  }

  function unwrapMathShift(src) {
    const tex = src.trim();
    if (tex[0] === '$' && tex.endsWith('$') && findMathEnd(tex, '$', 1) === tex.length - 1) {
      return tex.slice(1, -1);
    }
    return src;
  }

  // --- where a formula ends: findMathEnd, \verb, lists in a formula -----------

  /**
   * Where $…$ (or $$…$$) that starts at `from` ends: the first unescaped
   * token outside braces, so $x^{\text{$a$}}$ stays one formula. Unbalanced
   * braces fall back to the first unescaped token.
   */
  /** Where a list (\begin{enumerate}, \item) starts in a formula, outside its groups and environments, or -1. */
  function listInMath(tex) {
    if (!/\\(?:item|begin\s*\{(?:enumerate|itemize|description)\})(?![A-Za-z@])/.test(tex)) return -1;
    let depth = 0;
    let envs = 0;
    for (let i = 0; i < tex.length; i++) {
      const c = tex[i];
      if (c === '{') depth++;
      else if (c === '}') depth--;
      else if (c === '\\') {
        const rest = tex.slice(i, i + 40);
        if (!depth && !envs && /^\\(?:item(?![A-Za-z@])|begin\s*\{(?:enumerate|itemize|description)\})/.test(rest)) return i;
        if (/^\\begin(?![A-Za-z@])/.test(rest)) envs++;
        else if (/^\\end(?![A-Za-z@])/.test(rest)) envs--;
        i++;
      }
    }
    return -1;
  }

  function findMathEnd(src, token, from, parenCloses = false) {
    let depth = 0;
    let parenAt = -1;
    let environments = 0;
    for (let i = from; i < src.length; i++) {
      const c = src[i];
      if (c === '\\') {
        // \verb|…| is literal text, whatever it holds
        const verb = verbEnd(src, i);
        if (verb > 0) { i = verb - 1; continue; }
        // a table inside the formula has text cells with $…$ of their own: skip it
        // whole, when it is closed
        const table = /^\\begin\s*\{(tabular\*?|minipage)\}/.exec(src.slice(i, i + 30));
        if (table) {
          const e = findVerbatimAwareEnd(src, i + table[0].length, table[1]);
          if (e) { i = e.end - 1; continue; }
        }
        // $ … \) : LaTeX's \) ends any inline formula, also one opened with $; it is taken only
        // when the formula has no $ of its own before its group or paragraph ends (below), so
        // a \) the formula uses otherwise ($\iffalse\)\fi$, $\char`\)$, \let\x\)) is left as it was
        if (parenAt < 0 && parenCloses && token === '$' && src[i + 1] === ')' && depth === 0) parenAt = i;
        if (src.startsWith('\\begin{', i)) environments++;
        else if (src.startsWith('\\end{', i)) environments--;
        i++;
        continue;
      }
      if (c === '{') depth++;
      else if (c === '}') { if (--depth < 0) break; }
      else if (depth === 0 && src.startsWith(token, i)) return i;
      // Comment-only lines in a multiline array can leave blank lines.
      else if (c === '\n' && depth === 0 && environments === 0 && token === '$' && /^\n[ \t]*\n/.test(src.slice(i, i + 40))) break;
    }
    if (parenAt >= 0) return parenAt;
    return findUnescaped(src, token, from);
  }

  /**
   * If src[i] starts \verb|…| (or \verb*), the index just after its closing
   * delimiter, which must be on the same line, as TeX wants; else -1.
   */
  function verbEnd(src, i) {
    // \verb takes any delimiter but a letter, space or *; \verb* any but a space (as KaTeX)
    const m = /^\\verb(?:\*(\S)|([^A-Za-z\s*]))/.exec(src.slice(i, i + 7));
    if (!m) return -1;
    const from = i + m[0].length;
    const close = src.indexOf(m[1] || m[2], from);
    const line = src.indexOf('\n', from);
    return close >= 0 && (line < 0 || close < line) ? close + 1 : -1;
  }

  // Apply selected math rewrites without interpreting literal TeX examples.
  function outsideMathVerb(src, edit) {
    if (!src.includes('\\verb')) return edit(src);
    let from = 0, out = '';
    for (let i = 0; i < src.length; i++) {
      if (src[i] !== '\\') continue;
      const end = verbEnd(src, i);
      if (end < 0) { i++; continue; } // includes a row break written as two backslashes
      out += edit(src.slice(from, i)) + src.slice(i, end);
      from = end;
      i = end - 1;
    }
    return out + edit(src.slice(from));
  }

  /** findEnvEnd that does not count \begin or \end written inside \verb; null when the environment is not closed. */
  function findVerbatimAwareEnd(src, from, name) {
    let depth = 1;
    const re = /\\(begin|end)\s*\{([^}]*)\}/y;
    for (let i = from; i < src.length; i++) {
      if (src[i] !== '\\') continue;
      const v = verbEnd(src, i);
      if (v > 0) { i = v - 1; continue; }
      re.lastIndex = i;
      const m = re.exec(src);
      if (!m) { i++; continue; }
      if (m[2] === name) {
        if (m[1] === 'begin') depth++;
        else if (--depth === 0) return { contentEnd: i, end: i + m[0].length };
      }
      i += m[0].length - 1;
    }
    return null;
  }

  function findUnescaped(src, token, from) {
    for (let i = from; i < src.length; i++) {
      if (src.startsWith(token, i)) return i;
      if (src[i] === '\\') i++;
    }
    return src.length;
  }

  function skipAfterWord(src, i) {
    // TeX ignores spaces (and one newline) after a control word.
    return skipWhite(src, i);
  }

  /** Where `delim` next occurs in src from i, outside braces (src.length if nowhere). */
  function findDelim(src, i, delim) {
    let depth = 0;
    for (let k = i; k < src.length; k++) {
      const c = src[k];
      if (depth === 0 && src.startsWith(delim, k)) return k;
      if (c === '\\') { k++; continue; }
      if (c === '{') depth++;
      else if (c === '}') depth--;
    }
    return src.length;
  }

  function skipInline(src, i) {
    while (src[i] === ' ' || src[i] === '\t') i++;
    return i;
  }

  /** src without the branch \@ifundefined{chapter}{…}{…} takes when chapters exist. */
  function withoutChapterTests(src) {
    const re = /\\@ifundefined\s*\{\s*chapter\s*\}/g;
    let out = '';
    let last = 0;
    let m;
    const skip = (i) => { while (/\s/.test(src[i] || '')) i++; return i; };
    while ((m = re.exec(src))) {
      const at = skip(m.index + m[0].length);
      const yes = src[at] === '{' ? readGroup(src, at) : null;
      const no = yes && src[skip(yes.end)] === '{' ? readGroup(src, skip(yes.end)) : null;
      if (!no) continue;
      out += src.slice(last, m.index);
      last = no.end;
      re.lastIndex = no.end;
    }
    return out + src.slice(last);
  }

  function dropArgs(src, i, count) {
    let j = readStar(src, i).end;
    for (let n = 0; count === undefined || n < count; ) {
      const k = skipInline(src, j);
      if (src[k] === '[') {
        const o = readOpt(src, k);
        if (!o) break;
        j = o.end;
      } else if (src[k] === '{') {
        j = readGroup(src, k).end;
        n++;
      } else break;
    }
    return j;
  }

  /** enumitem options as {key: value}; braces around a value are dropped, bare keys map to ''. */
  function listKeys(opt) {
    const keys = Object.create(null);
    for (const part of splitTop(opt, (src, i) => (src[i] === ',' ? 1 : 0))) {
      const eq = findDelim(part, 0, '=');
      const key = part.slice(0, eq).trim();
      if (!key) continue;
      let val = eq < part.length ? part.slice(eq + 1).trim() : '';
      if (val[0] === '{') {
        const g = readGroup(val, 0);
        if (g.end >= val.length) val = g.content;
      }
      keys[key] = val;
    }
    return keys;
  }

  function mergeListKeys(...layers) {
    const out = Object.create(null);
    for (const keys of layers) {
      if (!keys) continue;
      for (const key of Object.keys(keys)) {
        if (key === 'label' || key === 'label*') {
          delete out.label;
          delete out['label*'];
          delete out.ref;
        }
        if (key !== 'ref') out[key] = keys[key];
      }
      if ('ref' in keys) out.ref = keys.ref;
    }
    return out;
  }

  function listRefMath(info) {
    const tex = info?.refTex;
    if (!tex) return null;
    const raw = tex.trim();
    const m = /^(?:\$([^$]+)\$|\\\(([\s\S]+)\\\))$/.exec(raw);
    if (m) return m[1] ?? m[2];
    // Text with math in it (H\ensuremath{\alpha_1}, H$_1$): keep the math as math inside \text.
    if (!/\$|\\\(|\\ensuremath(?![A-Za-z])/.test(raw)) return null;
    let out = '';
    for (let i = 0; i < raw.length;) {
      const e = /^\\ensuremath(?![A-Za-z])/.exec(raw.slice(i));
      if (e) {
        const a = readArg(raw, i + e[0].length);
        out += '$' + a.content + '$';
        i = a.end;
      } else if (raw.startsWith('\\(', i) || raw.startsWith('\\)', i)) {
        out += '$';
        i += 2;
      } else if (raw[i] === '\\') {
        out += raw.slice(i, i + 2);
        i += 2;
      } else out += raw[i++];
    }
    return '\\text{' + out + '}';
  }

  function listRefText(html) {
    // Prefer KaTeX's visible output over its duplicate MathML and TeX annotation.
    return stripTags(html.replace(/<span class="katex-mathml">[\s\S]*?<\/span>/g, '')).replace(/\u200b/g, '').trim();
  }

  /** Replace starred counters and freeze explicit counter values at the item. */
  function fillEnum(template, v, counterValue, parentRef) {
    const format = (key, n) => ({ alph: alpha(n), Alph: alpha(n, true), roman: roman(n),
      Roman: roman(n, true), arabic: String(n), value: String(n) })[key];
    return outsideMathVerb(template, (part) => part
      .replace(/\\(alph|Alph|roman|Roman|arabic|value)(?:\*|\s*\{([A-Za-z@]+)\})/g,
        (all, key, name) => {
          const n = name ? counterValue(name) : v;
          return n == null ? all : format(key, n);
        })
      .replace(/\\the([A-Za-z@]+)(?![A-Za-z@])/g, (all, key) => {
        const ref = parentRef(key);
        return ref == null ? all : '{' + ref + '}';
      }));
  }

  function formatEnum(depth, v, template, counterText) {
    if (template) {
      const map = { alph: alpha(v), Alph: alpha(v, true), roman: roman(v), Roman: roman(v, true), arabic: String(v) };
      let label;
      if (/\\(alph|Alph|roman|Roman|arabic)/.test(template)) {
        label = template.replace(/\\(alph|Alph|roman|Roman|arabic)\*?/g, (_, k) => map[k]);
      } else {
        // enumerate package style: [(a)], [i.], [A)]
        let counter = null;
        label = template.replace(/\b([aAiI1])\b/, (k) => (counter = ({ a: map.alph, A: map.Alph, i: map.roman, I: map.Roman, 1: map.arabic })[k]));
        label = label.replace(/[{}]/g, '').replace(/\\/g, '');
        // \ref gives the counter alone with the enumerate and paralist packages (i, 1a), the whole label with enumitem
        return { label, ref: label.replace(/\.$/, ''), counter };
      }
      label = label.replace(/[{}]/g, '').replace(/\\/g, '');
      return { label, ref: label.replace(/\.$/, '') };
    }
    const formats = [String(v), alpha(v), roman(v), alpha(v, true)];
    const level = (depth - 1) % formats.length;
    const ref = counterText ?? formats[level];
    return { label: level === 1 ? '(' + ref + ')' : ref + '.', ref };
  }

  function formatToday() {
    const d = new Date();
    const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    return `${months[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
  }

  /**
   * KaTeX draws ≠ (\ne, \neq) and ∉ (\notin) from pieces: a slash over = or ∈. Each gets a
   * class and the character it stands for (data-tg-char), so a handwriting font that has
   * that character can show it whole (vscode/media/notes.css). Nothing else changes.
   */
  // a KaTeX span of a class, as \color (style="color:…") or \boldsymbol (another class, mathbf) may leave it
  const kspan = (cls) => `<span class="${cls}(?: [\\w-]+)*"(?: style="[^"]*")?>`;
  const NEG_TAIL = {
    // the whole relation and nothing more: the slash (in its own mrel), the = after it, the end of
    // the marked span (\mathrel{\not= x} puts more in it, and is left alone)
    '≠': kspan('mrel') + kspan('mord vbox') + kspan('thinbox') + kspan('rlap') + '<span class="strut" style="[^"]*"></span><span class="inner">' +
      kspan('mord') + kspan('mrel') + '\ue020</span></span></span><span class="fix"></span></span></span></span></span>' + kspan('mrel') + '=</span></span>',
    '∉': kspan('mord') + kspan('mrel') + '∈</span></span>' + kspan('mord vbox') + kspan('thinbox') + kspan('llap') +
      '<span class="strut" style="[^"]*"></span><span class="inner">' + kspan('mord') + kspan('mord') + '/</span>' + kspan('mspace') +
      '</span></span></span><span class="fix"></span></span></span></span></span>',
  };
  const NEG_PATTERNS = Object.entries(NEG_TAIL).map(([c, tail]) => [new RegExp('<span class="mrel((?: [\\w-]+)*)"((?: style="[^"]*")?)>(?=' + tail + ')', 'g'), c]);
  function markNegations(html) {
    if (typeof html !== 'string' || (!html.includes('\ue020') && !html.includes('∈'))) return html;
    for (const [re, c] of NEG_PATTERNS) html = html.replace(re, (m, cls, style) => `<span class="mrel${cls} tg-neg"${style} data-tg-char="${c}">`);
    return html;
  }

  function defaultRenderMath(tex, display, macros) {
    const k = typeof katex !== 'undefined' ? katex : null; // eslint-disable-line no-undef
    if (k) return k.renderToString(tex, { displayMode: display, throwOnError: false, macros, strict: 'ignore' });
    return `<code class="math-src">${escapeHtml(tex)}</code>`;
  }

  // ---------------------------------------------------------------------------
  // Public API
  // ---------------------------------------------------------------------------

  /**
   * Render a LaTeX document to HTML.
   *
   * options.renderMath(tex, displayMode, macros) -> html   (defaults to global katex)
   * options.resolveImage(path) -> url | null
   * options.today  string used for \today
   * options.sourceMap  wrap each top-level block in <div class="src-block"
   *   data-s data-e> giving its range in the (newline-normalised) source
   *
   * Returns { html, title, labels, toc, warnings }, plus with sourceMap
   * `blocks`: the top-level blocks whose HTML, joined by newlines, is `html`
   * (the viewer uses them to update only the blocks that changed).
   */
  // --- the title as plain text (the page's <title>, file names, e-book metadata) ---
  const TITLE_SYMBOLS = { langle: '⟨', rangle: '⟩', alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε', zeta: 'ζ', eta: 'η', theta: 'θ', vartheta: 'ϑ',
    iota: 'ι', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π', rho: 'ρ', sigma: 'σ', tau: 'τ', upsilon: 'υ', phi: 'φ',
    varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω', Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π', Sigma: 'Σ',
    Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω', infty: '∞', partial: '∂', nabla: '∇', times: '×', le: '≤', leq: '≤', ge: '≥', geq: '≥',
    ne: '≠', neq: '≠', to: '→', rightarrow: '→', in: '∈', subset: '⊂', cdot: '·', pm: '±', ell: 'ℓ', sim: '∼', approx: '≈',
    // more of the symbols titles use, so no command name shows as a word
    varpi: 'ϖ', varrho: 'ϱ', varsigma: 'ς', Upsilon: 'Υ', digamma: 'ϝ', aleph: 'ℵ', beth: 'ℶ', hbar: 'ℏ', hslash: 'ℏ', imath: 'ı', jmath: 'ȷ',
    wp: '℘', Re: 'ℜ', Im: 'ℑ', emptyset: '∅', varnothing: '∅', forall: '∀', exists: '∃', nexists: '∄', neg: '¬', lnot: '¬',
    land: '∧', wedge: '∧', lor: '∨', vee: '∨', cap: '∩', cup: '∪', bigcap: '⋂', bigcup: '⋃', setminus: '∖', notin: '∉', ni: '∋',
    subseteq: '⊆', supset: '⊃', supseteq: '⊇', subsetneq: '⊊', oplus: '⊕', otimes: '⊗', bigoplus: '⨁', bigotimes: '⨂', odot: '⊙',
    circ: '∘', bullet: '•', ast: '∗', star: '⋆', dagger: '†', ddagger: '‡', div: '÷', mp: '∓', cong: '≅', equiv: '≡', simeq: '≃',
    propto: '∝', ll: '≪', gg: '≫', prec: '≺', succ: '≻', preceq: '⪯', succeq: '⪰', lesssim: '≲', gtrsim: '≳', perp: '⊥', parallel: '∥',
    mid: '∣', vdash: '⊢', models: '⊨', top: '⊤', bot: '⊥', leftarrow: '←', gets: '←', leftrightarrow: '↔', Rightarrow: '⇒',
    Leftarrow: '⇐', Leftrightarrow: '⇔', implies: '⟹', iff: '⟺', mapsto: '↦', longrightarrow: '⟶', longmapsto: '⟼', hookrightarrow: '↪',
    uparrow: '↑', downarrow: '↓', sum: '∑', prod: '∏', coprod: '∐', int: '∫', oint: '∮', iint: '∬', sqrt: '√', surd: '√',
    dots: '…', ldots: '…', cdots: '⋯', vdots: '⋮', ddots: '⋱', prime: '′', angle: '∠', triangle: '△', square: '□', Box: '□',
    lfloor: '⌊', rfloor: '⌋', lceil: '⌈', rceil: '⌉', lVert: '‖', rVert: '‖', Vert: '‖', vert: '|', lvert: '|', rvert: '|',
    flat: '♭', natural: '♮', sharp: '♯', degree: '°', S: '§', P: '¶', copyright: '©', dag: '†', ddag: '‡', colon: ':' };
  const TITLE_DOUBLE = { C: 'ℂ', H: 'ℍ', N: 'ℕ', P: 'ℙ', Q: 'ℚ', R: 'ℝ', Z: 'ℤ' };
  const TITLE_SUP = { 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹', n: 'ⁿ', '+': '⁺', '-': '⁻' };
  const TITLE_SUB = { 0: '₀', 1: '₁', 2: '₂', 3: '₃', 4: '₄', 5: '₅', 6: '₆', 7: '₇', 8: '₈', 9: '₉' };
  /** A formula as plain text: L^2 → L², \mathbb{R}^n → ℝⁿ, \alpha → α; anything else loses its backslashes and braces. */
  /** The paper's own macros (Renderer.macros: name -> { nargs, body }) written out in a formula, a few rounds deep. */
  function expandTitleMacros(tex, macros) {
    if (!macros) return tex;
    for (let round = 0; round < 8; round++) {
      let changed = false;
      tex = tex.replace(/\\([A-Za-z@]+)((?:\s*\[[^\]]*\])?(?:\s*\{(?:[^{}]|\{[^{}]*\})*\})*)/g, (m, name, rest) => {
        const mac = Object.prototype.hasOwnProperty.call(macros, name) ? macros[name] : null;
        if (!mac || mac.delims || mac.let || typeof mac.body !== 'string') return m;
        const n = mac.nargs || 0;
        const args = [];
        const re = /\s*\{((?:[^{}]|\{[^{}]*\})*)\}/y;
        let at = 0;
        if (mac.def != null && n) {
          // an optional first argument: the one given, else its default
          const opt = readOpt(rest, 0);
          args.push(opt ? opt.content : String(mac.def));
          if (opt) at = opt.end;
        }
        while (args.length < n) {
          re.lastIndex = at;
          const a = re.exec(rest);
          if (!a) return m;
          args.push(a[1]);
          at = re.lastIndex;
        }
        changed = true;
        return '{' + mac.body.replace(/#(\d)/g, (x, d) => args[d - 1] ?? '') + '}' + rest.slice(at);
      });
      if (!changed) break;
    }
    return tex;
  }

  function mathPlain(tex) {
    const script = (map) => (m, a, b) => { const t = a ?? b; return [...t].every((c) => map[c]) ? [...t].map((c) => map[c]).join('') : m; };
    return String(tex)
      .replace(/\\\|/g, '‖')
      .replace(/\\mathbb\s*\{?\s*([A-Z])\s*\}?/g, (m, c) => TITLE_DOUBLE[c] || c)
      .replace(/\\([A-Za-z]+)/g, (m, w) => TITLE_SYMBOLS[w] ?? (/^(math\w+|text\w*|operatorname|boldsymbol|bm|left|right|big+l?r?|Big+l?r?|displaystyle|,|;|!|quad|qquad)$/.test(w) ? '' : w))
      .replace(/\^\s*\{([^{}]*)\}|\^\s*([0-9n+-])/g, script(TITLE_SUP))
      .replace(/_\s*\{([^{}]*)\}|_\s*([0-9])/g, script(TITLE_SUB))
      .replace(/\\([{}$%&#_])/g, '$1').replace(/[{}]/g, '').replace(/~/g, ' ').replace(/\s+/g, ' ').trim();
  }
  /** The title's text, with each formula in it as mathPlain gives it (not KaTeX's markup read as text). */
  function plainTitle(renderer, title) {
    const draw = renderer.renderMathFn;
    renderer.renderMathFn = (tex) => escapeHtml(mathPlain(expandTitleMacros(tex, renderer.macros)));
    try { return stripTags(renderer.flow(title, true)).replace(/\s+/g, ' ').trim(); } finally { renderer.renderMathFn = draw; }
  }

  function render(source, options) {
    options = options || {};
    const comments = stripCommentsMap(String(source).replace(/\r\n?/g, '\n'));
    const bare = amsTex(comments.text, comments.map);
    const stripped = expandEnvShorthands(bare.text, bare.map);
    const src = stripped.text;
    const first = new Renderer(options, null);
    first.run(src);
    const known = { labels: first.labels, toc: first.toc, cites: first.cites, restateNums: first.restateNums, restateData: first.restateData };
    const second = new Renderer(options, known);
    if (options.sourceMap) second.srcMap = stripped.map;
    const html = second.run(src);
    const warnings = Array.from(new Set(first.warnings.filter((w) => !/^Unknown command/.test(w)).concat(second.warnings)));
    return {
      html,
      blocks: options.sourceMap ? second.blocks || [] : undefined,
      title: second.meta.title ? plainTitle(second, second.meta.title) : null,
      labels: second.labels,
      toc: second.toc,
      // Math definitions for the notation index (src/insight.js) and renderSnippets.
      defs: {
        macros: second.macros, paired: second.paired, triple: second.triple, glossary: second.glossary, envs: second.envs,
        acronyms: second.acronyms, toggles: second.toggles, proofSty: second.proofSty,
        taylorDiagrams: second.taylorDiagrams, diagramArrows: second.diagramArrows,
        // the paper's count registers (\newcount), their values at the end and \let names
        registers: second.registers ? { names: [...second.registers], counts: Object.assign({}, second.counts), aliases: second.registerAliases ? [...second.registerAliases] : [] } : undefined,
      },
      warnings,
      unknownCommands: Array.from(new Set(first.warnings.filter((w) => /^Unknown command/.test(w)).map((w) => w.slice(16, -1)))),
    };
  }

  /**
   * Render small formulas with a document's macros (render(...).defs), such
   * as the symbols of its notation index. Returns one piece of HTML per formula.
   * Set options.displayMode for display equations instead of inline math.
   * Pass options.labels (render(...).labels) to resolve paper references.
   */
  function renderSnippets(defs, texs, options) {
    const labels = options?.labels || Object.create(null);
    const r = new Renderer(options || {}, { labels, toc: [], cites: Object.create(null) });
    if (defs) {
      Object.assign(r.macros, defs.macros || {});
      Object.assign(r.paired, defs.paired || {});
      Object.assign(r.glossary, defs.glossary || {});
      r.acronyms = defs.acronyms || null;
      Object.assign(r.toggles, defs.toggles || {});
      Object.assign(r.envs, defs.envs || {});
      if (defs.triple) r.triple = defs.triple.slice();
      r.taylorDiagrams = defs.taylorDiagrams === true;
      r.proofSty = defs.proofSty === true;
      if (defs.diagramArrows) r.diagramArrows = Object.assign(Object.create(null), defs.diagramArrows);
      if (defs.registers && Array.isArray(defs.registers.names)) {
        r.registers = new Set(defs.registers.names);
        r.counts = Object.assign({}, defs.registers.counts || {});
        if (Array.isArray(defs.registers.aliases) && defs.registers.aliases.length) r.registerAliases = new Map(defs.registers.aliases);
      }
    }
    return texs.map((t) => r.renderMath(String(t), !!options?.displayMode));
  }

  /**
   * Draw one formula or picture again with parameter values from the sliders
   * (src/params.js). source is the whole document (its preamble gives the
   * macros); piece is what a .tg-live mark holds: { tex, defs, display, picture };
   * values maps parameter names to numbers. Returns its HTML.
   */
  function renderLive(source, piece, values, options) {
    const opts = Object.assign({}, options || {}, { params: values || {} });
    const comments = stripCommentsMap(String(source).replace(/\r\n?/g, '\n'));
    const bare = amsTex(comments.text, comments.map);
    const src = expandEnvShorthands(bare.text, bare.map).text;
    const r = new Renderer(opts, { labels: Object.create(null), toc: [], cites: Object.create(null) });
    r.liveOnly = true;
    const begin = documentMark(src, 'begin');
    r.setPreamble(begin ? src.slice(0, begin.at) : '');
    r.startParams(src);
    r.inPreamble = true;
    r.packageDefs(src, r.preamble);
    r.flow(r.preamble, false);
    if (piece.defs) r.flow(String(piece.defs), false);
    r.inPreamble = false;
    r.defineParams();
    const tex = String(piece.tex || '');
    if (piece.picture) return r.tikzpicture(tex);
    return r.renderMath(tex, !!piece.display);
  }

  return { render, renderSnippets, renderLive, stripComments, escapeHtml };
});
