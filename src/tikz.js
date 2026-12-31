/*
 * TeXglass diagrams, part 1: parse tikzcd, xymatrix and simple tikzpicture
 * source into HTML that src/diagrams.js lays out and draws in the page.
 *
 * Nothing here touches the DOM, so it runs wherever the converter runs (the
 * page, a web worker, Node). Math and text inside a diagram are handed back to
 * the caller (`math(tex, display)` and `text(src)`), which renders them with
 * KaTeX like everything else, so user macros work inside diagrams too.
 *
 * Geometry that depends on the size of rendered text (where an arrow leaves a
 * node, where a label sits) is left to the page: the HTML carries the diagram
 * as JSON in a data attribute, plus the rendered cells and labels.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TeXglassTikz = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const esc = (s) =>
    String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  // ---------------------------------------------------------------------------
  // Scanning helpers
  // ---------------------------------------------------------------------------

  /** Index just past the group that opens at s[i] ('{', '[' or '('), or s.length. */
  function matchGroup(s, i) {
    const open = s[i];
    const close = open === '{' ? '}' : open === '[' ? ']' : ')';
    let depth = 0;
    let brace = 0;
    for (let j = i; j < s.length; j++) {
      const c = s[j];
      if (c === '\\') { j++; continue; }
      if (open !== '{') {
        if (c === '{') { brace++; continue; }
        if (c === '}') { brace--; continue; }
        if (brace > 0) continue;
      }
      if (c === open) depth++;
      else if (c === close && --depth === 0) return j + 1;
    }
    return s.length;
  }

  function skipWs(s, i) {
    while (i < s.length && /\s/.test(s[i])) i++;
    return i;
  }

  /**
   * Split at top level on `sep` (a string), outside braces, brackets and
   * \begin…\end pairs; with `quotes`, also outside "…" (tikzcd labels).
   */
  function splitTop(s, sep, quotes) {
    const out = [];
    const all = sep === ',' || sep === ';'; // also respect [ ] and ( )
    let depth = 0; // braces, plus brackets and parens when `all`
    let brace = 0;
    const opened = [];
    let env = 0;
    let inQ = false;
    let last = 0;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      const top = depth === 0 && env === 0 && !inQ;
      if (c === '\\') {
        if (s.startsWith('\\begin', i)) env++;
        else if (s.startsWith('\\end', i)) env--;
        else if (top && sep === '\\\\' && s[i + 1] === '\\') {
          out.push(s.slice(last, i));
          last = i + 2;
        } else if (top && sep === '\\&' && s[i + 1] === '&') {
          out.push(s.slice(last, i));
          last = i + 2;
        }
        i++;
        continue;
      }
      // a group closes what was opened inside it: {cos(x r))} leaves the depth as it found it
      if (c === '{') { opened.push(depth); depth++; brace++; continue; }
      if (c === '}') { depth = opened.length ? opened.pop() : depth - 1; brace--; continue; }
      if (inQ) {
        if (c === '"' && brace === 0) inQ = false;
        continue;
      }
      if (all && (c === '[' || c === '(')) { depth++; continue; }
      if (all && (c === ']' || c === ')')) { depth--; continue; }
      if (quotes && c === '"' && depth === 0) { inQ = true; continue; }
      if (top && c === sep) {
        out.push(s.slice(last, i));
        last = i + 1;
      }
    }
    out.push(s.slice(last));
    return out;
  }

  /** "key=value" (value may be braced) -> [key, value|null]. */
  function keyVal(opt) {
    let depth = 0;
    for (let i = 0; i < opt.length; i++) {
      const c = opt[i];
      if (c === '{') depth++;
      else if (c === '}') depth--;
      // (spaces in a key's name are one space to pgfkeys: "ampersand<newline>replacement")
      else if (c === '=' && depth === 0) return [opt.slice(0, i).trim().replace(/\s+/g, ' '), unbrace(opt.slice(i + 1).trim())];
    }
    return [opt.trim().replace(/\s+/g, ' '), null];
  }

  function unbrace(s) {
    s = s.trim();
    while (s[0] === '{' && matchGroup(s, 0) === s.length) s = s.slice(1, -1).trim();
    return s;
  }

  // ---------------------------------------------------------------------------
  // Lengths (1em = 10pt, as in a 10pt document)
  // ---------------------------------------------------------------------------

  const PT = { pt: 1, bp: 1.00375, cm: 28.4528, mm: 2.84528, in: 72.27, pc: 12, em: 10, ex: 4.3, mu: 10 / 18, sp: 1 / 65536, dd: 1.07, cc: 12.84 };

  /** A TeX dimension in em, or null. Bare numbers count as `unit`. */
  function toEm(str, unit) {
    const m = /^\s*([+-]?(?:\d+\.?\d*|\.\d+))\s*([a-z]{2})?/.exec(String(str));
    if (!m) return null;
    const u = m[2] && PT[m[2]] ? m[2] : unit || 'em';
    return (parseFloat(m[1]) * PT[u]) / 10;
  }

  // ---------------------------------------------------------------------------
  // Colours (xcolor names and mixes). Black becomes the text colour and white
  // the page colour, so pictures follow the light/dark theme.
  // ---------------------------------------------------------------------------

  // The basic names go through --tg-<name> (styles.css), which the dark theme
  // sets to softer tints; without the stylesheet (EPUB) the fallback is used.
  const BASIC = {
    red: '#e53935', green: '#2e9d3a', blue: '#2f6fdd', cyan: '#17a2b8', magenta: '#d81b9b', yellow: '#e6b800',
    orange: '#f08c00', violet: '#7b3fbf', purple: '#9c27b0', brown: '#8d5a3b', pink: '#f06292', teal: '#008080',
    olive: '#808000', lime: '#8bc34a',
  };
  const COLORS = { black: 'currentColor', white: 'var(--paper, #fff)' };
  for (const [name, hex] of Object.entries(BASIC)) COLORS[name] = `var(--tg-${name}, ${hex})`;
  const GRAYS = { gray: 50, darkgray: 75, lightgray: 25 };
  // xcolor's dvipsnames (capitalised), common in hand-made symbol packages.
  Object.assign(COLORS, {
    Cyan: '#00aeef', YellowOrange: '#faa21a', Violet: '#58429b', Orange: '#f58137', RoyalBlue: '#0071bc',
    ForestGreen: '#009b55', BrickRed: '#b6321c', Maroon: '#af3235', Plum: '#92268f', Red: '#ed1b23',
    Blue: '#2d2f92', Green: '#00a64f', Magenta: '#ec008c', Purple: '#99479b', Emerald: '#00a99d',
    Goldenrod: '#ffdf42', Mulberry: '#a93c93', NavyBlue: '#006eb8', OliveGreen: '#3c8031', Peach: '#f7965a',
    RedOrange: '#f26035', Sepia: '#671800', Tan: '#da9d76', Turquoise: '#00b4ce', CadetBlue: '#74729a',
  });

  function color(spec) {
    if (!spec) return null;
    spec = String(spec).trim();
    const html = /^\{?HTML\}?\{?([0-9A-Fa-f]{6})\}?$/.exec(spec);
    if (html) return '#' + html[1];
    const parts = spec.split('!').map((p) => p.trim());
    const base = (name) => {
      if (COLORS[name]) return COLORS[name];
      if (GRAYS[name] !== undefined) return `color-mix(in srgb, currentColor ${GRAYS[name]}%, var(--paper, #fff))`;
      return /^[a-z]+$/i.test(name) ? name.toLowerCase() : null;
    };
    let c = base(parts[0]);
    if (!c) return null;
    for (let k = 1; k < parts.length; k += 2) {
      const pct = Math.max(0, Math.min(100, parseFloat(parts[k]) || 0));
      const other = k + 1 < parts.length ? base(parts[k + 1]) : COLORS.white;
      if (!other) break;
      c = `color-mix(in srgb, ${c} ${pct}%, ${other})`;
    }
    return c;
  }

  const isColor = (name) => /^[a-z]+(![\d.]+(![a-z]+)?)*$/i.test(name) && color(name.split('!')[0]) !== null &&
    (COLORS[name.split('!')[0]] || GRAYS[name.split('!')[0]] !== undefined);

  // ---------------------------------------------------------------------------
  // Commutative diagrams: one model for tikzcd and xymatrix
  //
  //   { rs, cs, rows, cols, cells: [{r, c, html}], labels: [html],
  //     arrows: [{ f, t, head, tail, dbl, dash, sq, bend, sh, xs, ys, s0, s1,
  //                cross, ph, col, lw, sa, ea, L: [{k, p, s, d, sl, n}] }] }
  //
  // f/t are "r-c" cell keys or label names; head is to|2h|harp|harp2|none;
  // tail is none|to|hook|hook2|tail|bar; label side s is l|r|c or a compass
  // word; d marks a "description" label (on the arrow, over a gap).
  // ---------------------------------------------------------------------------

  const CD_SEP = { tiny: 0.45, small: 0.9, scriptsize: 1.35, normal: 1.8, large: 2.7, Large: 3.6, LARGE: 4.5, huge: 5.4, Huge: 6.3 };
  const POS = { 'at start': 0, 'very near start': 0.125, 'near start': 0.25, midway: 0.5, 'near end': 0.75, 'very near end': 0.875, 'at end': 1 };

  function cdSep(v, dflt) {
    v = unbrace(String(v || '')).split(',')[0].trim();
    if (CD_SEP[v] !== undefined) return CD_SEP[v];
    const e = toEm(v);
    return e === null ? dflt : e;
  }

  function dirOffset(dir) {
    let dr = 0;
    let dc = 0;
    for (const ch of dir) {
      if (ch === 'u') dr--;
      else if (ch === 'd') dr++;
      else if (ch === 'l') dc--;
      else if (ch === 'r') dc++;
    }
    return [dr, dc];
  }

  function newArrow() {
    return { f: null, t: null, dir: null, head: 'to', tail: 'none', dbl: 0, dash: '', sq: 0, bend: 0, sh: 0, xs: 0, ys: 0, s0: 0, s1: 0, cross: 0, ph: 0, col: null, lw: 1, sa: null, ea: null, L: [], swap: false, desc: false, pos: 0.5 };
  }

  /** Arrow shapes shared by tikzcd option names and TikZ arrow specs. */
  function applyArrowStyle(a, name) {
    switch (name) {
      case 'to': case 'rightarrow': case '->': a.head = 'to'; a.tail = 'none'; return true;
      case 'leftarrow': case '<-': case 'from': a.head = 'none'; a.tail = 'to'; return true;
      case 'leftrightarrow': case '<->': a.head = 'to'; a.tail = 'to'; return true;
      case 'Rightarrow': case 'Rrightarrow': a.dbl = 1; a.head = 'to'; a.tail = 'none'; return true;
      case 'Leftarrow': case 'Lleftarrow': a.dbl = 1; a.head = 'none'; a.tail = 'to'; return true;
      case 'Leftrightarrow': a.dbl = 1; a.head = 'to'; a.tail = 'to'; return true;
      case 'equal': case 'equals': case 'Equal': a.dbl = 1; a.head = 'none'; a.tail = 'none'; return true;
      case 'no head': case 'dash': case '-': case 'no tail': a.head = 'none'; if (name !== 'no tail') a.tail = 'none'; return true;
      case 'mapsto': case 'maps to': case '|->': a.tail = 'bar'; return true;
      case 'mapsfrom': a.tail = 'none'; a.head = 'bar'; return true;
      case 'hook': case 'hookrightarrow': case 'hook->': a.tail = 'hook'; return true;
      case "hook'": a.tail = 'hook2'; return true;
      case 'hookleftarrow': a.head = 'hook'; a.tail = 'to'; return true;
      case 'tail': case 'rightarrowtail': case '>->': a.tail = 'tail'; return true;
      case 'two heads': case 'twoheadrightarrow': case '->>': a.head = '2h'; return true;
      case 'twoheadleftarrow': a.head = 'none'; a.tail = '2h'; return true;
      case 'harpoon': case 'rightharpoonup': a.head = 'harp'; return true;
      case "harpoon'": case 'rightharpoondown': a.head = 'harp2'; return true;
      case 'leftharpoonup': a.head = 'none'; a.tail = 'harp2'; return true;
      case 'leftharpoondown': a.head = 'none'; a.tail = 'harp'; return true;
      case 'squiggly': case 'rightsquigarrow': a.sq = 1; return true;
      case 'leftrightsquigarrow': a.sq = 1; a.tail = 'to'; return true;
      case 'dashrightarrow': a.dash = 'dashed'; return true;
      case 'dashleftarrow': a.dash = 'dashed'; a.head = 'none'; a.tail = 'to'; return true;
      case 'dashed': case 'densely dashed': case 'loosely dashed': a.dash = 'dashed'; return true;
      case 'dotted': case 'densely dotted': case 'loosely dotted': a.dash = 'dotted'; return true;
      case 'solid': a.dash = ''; return true;
      case 'thick': case 'semithick': a.lw = 1.5; return true;
      case 'very thick': case 'ultra thick': a.lw = 2.2; return true;
      case 'thin': a.lw = 1; return true;
      default: return false;
    }
  }

  function readLabel(tok) {
    // "text" (closing quote at brace depth 0), then ', words or {options}.
    let depth = 0;
    let j = 1;
    for (; j < tok.length; j++) {
      const c = tok[j];
      if (c === '\\') { j++; continue; }
      if (c === '{') depth++;
      else if (c === '}') depth--;
      else if (c === '"' && depth === 0) break;
    }
    const text = tok.slice(1, j);
    let rest = tok.slice(j + 1).trim();
    const L = { tex: text, swap: false, opts: [] };
    if (rest[0] === "'") { L.swap = true; rest = rest.slice(1).trim(); }
    while (rest) {
      if (rest[0] === '{') {
        const e = matchGroup(rest, 0);
        for (const o of splitTop(rest.slice(1, e - 1), ',')) if (o.trim()) L.opts.push(o.trim());
        rest = rest.slice(e).trim();
      } else {
        L.opts.push(rest);
        rest = '';
      }
    }
    return L;
  }

  function applyLabelOpt(L, o, out) {
    const [k, v] = keyVal(o);
    if (k === "'" || k === 'swap') L.swap = !L.swap;
    else if (k === 'description') out.d = 1;
    else if (k === 'marking') out.s = 'c';
    else if (POS[k] !== undefined) out.p = POS[k];
    else if (k === 'pos') out.p = parseFloat(v) || 0.5;
    else if (k === 'name') out.n = v;
    else if (k === 'sloped') out.sl = 1;
    else if (/^(above|below|left|right)( (left|right))?$/.test(k)) out.s = k;
    else if (k === 'inner sep' || k === 'outer sep' || k === 'anchor' || k === 'font') { /* ignored */ }
    else if (isColor(k)) out.col = color(k);
  }

  /** Apply one tikzcd arrow option (or a "label"). */
  function cdOption(a, tok, labels, math) {
    tok = tok.trim();
    if (!tok) return;
    if (tok[0] === '"') {
      const L = readLabel(tok);
      const out = { k: -1, p: null, s: null, d: 0 };
      for (const o of L.opts) applyLabelOpt(L, o, out);
      if (L.tex.trim()) {
        out.k = labels.length;
        out.tex = L.tex;
        labels.push('');
      }
      out.swap = L.swap;
      a.L.push(out);
      return;
    }
    if (/^[udlr]+$/.test(tok)) { a.dir = tok; return; }
    if (applyArrowStyle(a, tok)) return;
    if (POS[tok] !== undefined) { a.pos = POS[tok]; return; }
    const [k, v] = keyVal(tok);
    switch (k) {
      case 'from': a.f = v; return;
      case 'to': a.t = v; return;
      case 'out': a.out = parseFloat(v) || 0; return;
      case 'in': a.in = parseFloat(v) || 0; return;
      case 'looseness': a.loose = parseFloat(v) || 1; return;
      case 'bend left': a.bend = v ? parseFloat(v) || 30 : 30; return;
      case 'bend right': a.bend = -(v ? parseFloat(v) || 30 : 30); return;
      case 'shift left': a.sh += 0.24 * (v ? cdShift(v) : 1); return;
      case 'shift right': a.sh -= 0.24 * (v ? cdShift(v) : 1); return;
      case 'xshift': a.xs += toEm(v, 'pt') || 0; return;
      case 'yshift': a.ys -= toEm(v, 'pt') || 0; return;
      case 'shorten': a.s0 = a.s1 = toEm(v.replace(/^=/, ''), 'pt') || 0; return;
      case 'shorten <': a.s0 = toEm(v, 'pt') || 0; return;
      case 'shorten >': a.s1 = toEm(v, 'pt') || 0; return;
      case 'shorten <=': a.s0 = toEm(v, 'pt') || 0; return;
      case 'shorten >=': a.s1 = toEm(v, 'pt') || 0; return;
      case 'crossing over': a.cross = 1; return;
      case 'phantom': a.ph = 1; return;
      case 'swap': case "'": a.swap = true; return;
      case 'description': a.desc = true; return;
      case 'labels': if (/description/.test(v || '')) a.desc = true; if (/swap|'/.test(v || '')) a.swap = true; return;
      case 'pos': a.pos = parseFloat(v) || 0.5; return;
      case 'start anchor': a.sa = anchorWord(v); return;
      case 'end anchor': a.ea = anchorWord(v); return;
      case 'color': case 'draw': a.col = color(v); return;
      case 'line width': a.lw = Math.max(0.5, (toEm(v, 'pt') || 0.04) / 0.04); return;
      case 'dash pattern': a.dash = 'dashed'; return;
      default:
        if (/^[<>|]*-[<>|]*$/.test(k) || /^-?\{?[A-Za-z]+/.test(k)) {
          const sp = arrowSpec(k);
          if (sp) { a.tail = sp[0]; a.head = sp[1]; return; }
        }
        if (isColor(k)) a.col = color(k);
    }
  }

  function cdShift(v) {
    const n = parseFloat(v);
    if (/[a-z]{2}\s*$/.test(v.trim())) return (toEm(v, 'pt') || 0) / 0.24;
    return isNaN(n) ? 1 : n;
  }

  function anchorWord(v) {
    // the baseline anchors (base, base west, mid east, …) as the nearest box anchor
    const w = unbrace(v || '').replace(/^\[[^\]]*\]/, '').trim()
      .replace(/^base(?: (?=west|east)|$)/, 'south ').replace(/^mid(?: (?=west|east)|$)/, 'center ').replace(/^center (west|east)$/, '$1').trim();
    return /^(north|south|east|west|north east|north west|south east|south west|center)$/.test(w) ? w : null;
  }

  /** TikZ arrow spec "<->", "|->", "-{Stealth}", "-latex" -> [tail, head]. */
  function arrowSpec(spec) {
    const m = /^(.*?)-(?!.*-)(.*)$/.exec(spec.replace(/\s+/g, ''));
    if (!m) return null;
    const tip = (t, end) => {
      t = t.replace(/^\{|\}$/g, '').replace(/\[[^\]]*\]/g, '');
      if (!t) return 'none';
      if (/^(>|<)$/.test(t)) return 'to';
      if (/^(>>|<<)$/.test(t)) return '2h';
      if (t === '|') return 'bar';
      if (/^(stealth|Stealth|latex|Latex|Triangle|triangle\s*\d*|LaTeX)'?$/i.test(t)) return 'stealth';
      if (/^(to|To|Straight\s*Barb|cm\s*to|Computer\s*Modern\s*Rightarrow|angle\s*\d+|Classical\s*TikZ\s*Rightarrow)$/i.test(t)) return 'to';
      if (/^(\|>|>\|)$/.test(t)) return 'stealth';
      if (/^(o|Circle|\*)$/.test(t)) return t === 'o' ? 'circle' : 'dot';
      if (/^(Hooks?|hook)/i.test(t)) return 'hook';
      return end ? 'to' : 'to';
    };
    return [tip(m[1], false), tip(m[2], true)];
  }

  /** Arrows in one cell of a tikzcd; returns { text, arrows }. */
  function cdCellArrows(cell, labels, math) {
    const arrows = [];
    let text = '';
    const re = /\\(arrow|ar|[udlr]{1,2}ar)(?![A-Za-z])/g;
    let last = 0;
    let m;
    while ((m = re.exec(cell))) {
      text += cell.slice(last, m.index);
      const a = newArrow();
      if (m[1] !== 'arrow' && m[1] !== 'ar') a.dir = m[1].slice(0, -2);
      let i = skipWs(cell, re.lastIndex);
      let hadOpts = false;
      if (cell[i] === '[') {
        const e = matchGroup(cell, i);
        for (const tok of splitTop(cell.slice(i + 1, e - 1), ',', true)) cdOption(a, tok, labels, math);
        i = e;
        hadOpts = true;
      }
      // Legacy syntax: \arrow{r}{f}, \rar{f}.
      for (let n = 0; n < 2; n++) {
        const j = skipWs(cell, i);
        if (cell[j] !== '{' || (hadOpts && a.dir)) break;
        const e = matchGroup(cell, j);
        const arg = cell.slice(j + 1, e - 1);
        if (!a.dir && /^\s*[udlr]+\s*$/.test(arg)) a.dir = arg.trim();
        else if (arg.trim()) cdOption(a, `"${arg}"`, labels, math);
        i = e;
      }
      // Labels of phantom arrows (pullback corners) are full size.
      for (const l of a.L) if (l.k >= 0) labels[l.k] = math(`${a.ph ? '\\displaystyle' : '\\scriptstyle'} ${l.tex}`);
      arrows.push(a);
      last = i;
      re.lastIndex = i;
    }
    text += cell.slice(last);
    return { text, arrows };
  }

  function finishArrows(arrows, aliases) {
    const out = [];
    const cellKey = (v, r, c) => {
      if (v === null || v === undefined) return null;
      const s = String(v).trim();
      const rc = /^(\d+)-(\d+)$/.exec(s);
      if (rc) return `${rc[1]}-${rc[2]}`;
      if (aliases[s]) return aliases[s];
      if (/^[udlr]+$/.test(s)) {
        const [dr, dc] = dirOffset(s);
        return `${r + dr}-${c + dc}`;
      }
      return s; // a label name, resolved in the page
    };
    for (const { a, r, c } of arrows) {
      let f = cellKey(a.f, r, c) || `${r}-${c}`;
      let t = cellKey(a.t, r, c);
      if (!t) {
        if (!a.dir) continue;
        const [dr, dc] = dirOffset(a.dir);
        if (!dr && !dc) continue;
        t = `${r + dr}-${c + dc}`;
      }
      if (a.t && !a.f && a.dir) {
        // \arrow[to=Z, ...] keeps the current cell as the start.
        f = `${r}-${c}`;
      }
      const L = a.L.map((l) => {
        const s = l.s || (l.d || a.desc ? 'c' : (l.swap !== a.swap) ? 'r' : 'l');
        const o = { k: l.k, p: l.p === null ? a.pos : l.p, s };
        if (l.d || (a.desc && !l.s)) o.d = 1;
        if (a.ph) { o.s = 'c'; o.d = 0; }
        if (l.sl) o.sl = 1;
        if (l.n) o.n = l.n;
        if (l.col) o.col = l.col;
        return o;
      });
      const m = { f, t, head: a.head, tail: a.tail };
      for (const k of ['dbl', 'sq', 'bend', 'sh', 'xs', 'ys', 's0', 's1', 'cross', 'ph', 'loose']) if (a[k]) m[k] = round(a[k]);
      if (a.out !== undefined && a.in !== undefined) { m.out = a.out; m.in = a.in; }
      if (a.dash) m.dash = a.dash;
      if (a.col) m.col = a.col;
      if (a.lw !== 1) m.lw = a.lw;
      if (a.sa) m.sa = a.sa;
      if (a.ea) m.ea = a.ea;
      if (L.length) m.L = L;
      out.push(m);
    }
    return out;
  }

  const round = (x) => Math.round(x * 1000) / 1000;
  /** Trim, but keep the space of a trailing control space (\ ). */
  const trimTex = (t) => t.replace(/^\s+/, '').replace(/(?<!\\)\s+$/, '').replace(/\\\s+$/, '\\ ');

  function parseTikzcd(body, math) {
    let s = body;
    let i = skipWs(s, 0);
    let rs = 1.8;
    let cs = 1.8;
    let amp = '&';
    if (s[i] === '[') {
      const e = matchGroup(s, i);
      for (const tok of splitTop(s.slice(i + 1, e - 1), ',')) {
        const [k, v] = keyVal(tok);
        if (k === 'row sep') rs = cdSep(v, rs);
        else if (k === 'column sep') cs = cdSep(v, cs);
        else if (k === 'sep') rs = cs = cdSep(v, rs);
        else if (k === 'ampersand replacement') amp = (v || '').trim() || '&';
        else if (k === 'cramped') { rs *= 0.8; cs *= 0.8; }
      }
      s = s.slice(e);
    }
    const labels = [];
    const cells = [];
    const arrows = [];
    const aliases = Object.create(null);
    const rows = splitTop(s, '\\\\');
    if (rows.length > 1 && !rows[rows.length - 1].trim()) rows.pop();
    let cols = 0;
    rows.forEach((row, ri) => {
      row = row.replace(/^\s*\[[^\]]*\]/, '');
      const parts = splitTop(row, amp === '&' ? '&' : '\\&');
      cols = Math.max(cols, parts.length);
      parts.forEach((cell, ci) => {
        const r = ri + 1;
        const c = ci + 1;
        const al = /^\s*\|\[([^\]]*)\]\|/.exec(cell);
        if (al) {
          cell = cell.slice(al[0].length);
          const name = /(?:^|,)\s*(?:alias|name)\s*=\s*([^,]+)/.exec(al[1]);
          if (name) aliases[name[1].trim()] = `${r}-${c}`;
        }
        const res = cdCellArrows(cell, labels, math);
        for (const a of res.arrows) arrows.push({ a, r, c });
        const tex = trimTex(res.text);
        cells.push({ r, c, html: tex ? math(`\\displaystyle ${tex}`) : '' });
      });
    });
    return { rs, cs, rows: rows.length, cols, cells, labels, arrows: finishArrows(arrows, aliases) };
  }

  // --- Paul Taylor's diagrams.sty ------------------------------------------------

  const TAYLOR_ARROWS = {
    To: ['-', '-', '-', '-', '>'],
    Line: ['-', '-', '-', '-', '-'],
    Eq: ['=', '=', '=', '=', '='],
  };

  const TAYLOR_HEADS = new Map([['>', 'to'], ['>>', '2h'], ['|', 'bar']]);
  const TAYLOR_TAILS = new Map([['>', 'tail'], ['<', 'to'], ['<<', '2h'], ['|', 'bar'], ['C', 'hook']]);

  // Other heads and tails diagrams.sty draws, such as {->} or {>->}, read by their main mark.
  const taylorEnd = (mark, ends, back) => ends.get(mark)
    ?? (/>>|<</.test(mark) ? '2h' : /[>]/.test(mark) ? (back ? 'tail' : 'to') : /</.test(mark) ? 'to' : /\|/.test(mark) ? 'bar' : undefined);

  function taylorArrowStyle(parts) {
    const [tail, before, middle, after, head] = parts.map((part) => String(part ?? '').replace(/\s+/g, ''));
    const style = {
      head: head === after || !head ? 'none' : taylorEnd(head, TAYLOR_HEADS, false),
      tail: tail === before || !tail ? 'none' : taylorEnd(tail, TAYLOR_TAILS, true),
      dbl: 0,
      dash: '',
    };
    if (!style.head || !style.tail || (middle && middle !== before && middle !== after)) return null;
    if (before === '=' && after === '=') style.dbl = 1;
    else if (before === 'dash' || after === 'dash') style.dash = 'dashed';
    else if (before === '.' && after === '.') style.dash = 'dotted';
    else if (before !== '-' || after !== '-') return null;
    return style;
  }

  // KaTeX symbols for right and left arrows, with stretchy forms where available.
  // Styles without an equivalent stay as source in ordinary math.
  const TAYLOR_MATH_SHAPES = {
    'none/to/solid': [['\\rightarrow', '\\xrightarrow'], ['\\leftarrow', '\\xleftarrow']],
    'none/2h/solid': [['\\twoheadrightarrow', '\\xtwoheadrightarrow'], ['\\twoheadleftarrow', '\\xtwoheadleftarrow']],
    'to/none/solid': [['\\leftarrow', '\\xleftarrow'], ['\\rightarrow', '\\xrightarrow']],
    'tail/to/solid': [['\\rightarrowtail'], ['\\leftarrowtail']],
    'hook/to/solid': [['\\hookrightarrow', '\\xhookrightarrow'], ['\\hookleftarrow', '\\xhookleftarrow']],
    'bar/to/solid': [['\\mapsto', '\\xmapsto'], ['\\mathrel{\\leftarrow\\mkern-6mu\\vert}']],
    'to/to/solid': [['\\leftrightarrow', '\\xleftrightarrow'], ['\\leftrightarrow', '\\xleftrightarrow']],
    'none/none/solid': [['\\mathrel{-}'], ['\\mathrel{-}']],
    'none/none/double': [['=', '\\xlongequal'], ['=', '\\xlongequal']],
    'none/to/double': [['\\Rightarrow', '\\xRightarrow'], ['\\Leftarrow', '\\xLeftarrow']],
    'to/none/double': [['\\Leftarrow', '\\xLeftarrow'], ['\\Rightarrow', '\\xRightarrow']],
    'to/to/double': [['\\Leftrightarrow', '\\xLeftrightarrow'], ['\\Leftrightarrow', '\\xLeftrightarrow']],
    'none/to/dashed': [['\\dashrightarrow'], ['\\dashleftarrow']],
  };

  function taylorMathArrows(definitions) {
    const arrows = {};
    for (const [name, parts] of Object.entries({ ...TAYLOR_ARROWS, ...definitions })) {
      const style = taylorArrowStyle(parts);
      if (!style) continue;
      const shapes = TAYLOR_MATH_SHAPES[style.tail + '/' + style.head + '/' + (style.dbl ? 'double' : style.dash || 'solid')];
      if (!shapes) continue;
      arrows['\\r' + name] = shapes[0];
      arrows['\\l' + name] = shapes[1];
    }
    return arrows;
  }

  /** The diagrams.sty arrows (\\rDotted, \\uDotted, …) that have no form inside a formula. */
  function taylorBlockArrows(definitions) {
    const inline = taylorMathArrows(definitions);
    const out = [];
    for (const base of Object.keys({ ...TAYLOR_ARROWS, ...definitions })) {
      for (const dir of ['l', 'r', 'u', 'd', 'ul', 'ur', 'dl', 'dr', 'lu', 'ld', 'ru', 'rd']) {
        if (!inline['\\' + dir + base]) out.push(dir + base);
      }
    }
    return out;
  }

  /** Whether an arrow such as \\rTo can be drawn inside a formula (horizontal, with a KaTeX shape). */
  function taylorInline(name, definitions) {
    return Object.prototype.hasOwnProperty.call(taylorMathArrows(definitions), '\\' + name);
  }

  function taylorArrow(tex, definitions, macro) {
    const m = /^\\([ud]?[lr]|[lr]?[ud])([A-Z][A-Za-z]*)(?![A-Za-z@])/.exec(tex);
    if (!m) return null;
    // The paper's own macro, such as \lObj{A}, is an object.
    if (!definitions?.[m[2]] && macro?.(m[1] + m[2])) return null;
    const parts = definitions?.[m[2]] || TAYLOR_ARROWS[m[2]];
    // An unknown name followed by more than labels is a node, such as \lVert x\rVert.
    const fail = parts ? false : null;
    const style = parts ? taylorArrowStyle(parts) : {};
    if (!style) return false;
    const a = Object.assign(newArrow(), style, { dir: m[1] });

    let i = skipWs(tex, m[0].length);
    if (tex[i] === '[') i = skipWs(tex, matchGroup(tex, i));
    const [dr, dc] = dirOffset(a.dir);
    const above = !dr ? 'above' : !dc || dr !== dc ? 'left' : 'right';
    const below = !dr ? 'below' : above === 'left' ? 'right' : 'left';
    const sides = { '^': above, _: below, '<': 'left', '>': 'right', '~': 'c' };
    const labels = [];
    for (let braces = 0; i < tex.length;) {
      const mark = tex[i];
      const side = mark === '{' && braces < 2 ? (braces++ === 0 ? above : below) : sides[mark];
      // A known arrow followed by an object, as in \rTo^f B: the cell is drawn as
      // ordinary maths, where \rTo is an inline arrow.
      if (!side) return parts && taylorInline(m[1] + m[2], definitions) ? null : fail;
      if (mark !== '{') i = skipWs(tex, i + 1);
      if (i >= tex.length) return fail;
      const end = tex[i] === '{' ? matchGroup(tex, i) : i + (/^\\(?:[A-Za-z@]+|.)/.exec(tex.slice(i))?.[0].length || 1);
      const label = tex[i] === '{' ? tex.slice(i + 1, end - 1) : tex.slice(i, end);
      if (label.trim()) labels.push({ tex: label, s: side });
      i = skipWs(tex, end);
    }
    // An arrow style this renderer does not know: show the diagram's source.
    if (!parts) return false;
    return { a, dr, dc, labels };
  }

  /**
   * A cell that starts with the paper's macros, with those macros written out:
   * \let\incl\rTo, \newcommand{\incl}{\rTo^i} or \newcommand{\incl}[1]{\rTo^{#1}}.
   */
  function taylorAlias(tex, macro) {
    let t = tex;
    for (let k = 0; k < 10 && macro; k++) {
      const m = /^\\([A-Za-z@]+)(?![A-Za-z@])/.exec(t);
      const d = m && macro(m[1]);
      if (!d || typeof d.body !== 'string' || d.delims) break;
      if (d.let && !/^\\[A-Za-z@]+$/.test(d.body.trim())) break;
      let i = m[0].length;
      const args = [];
      const nargs = d.let ? 0 : d.nargs || 0;
      if (nargs && d.def !== null && d.def !== undefined) {
        const at = skipWs(t, i);
        if (t[at] === '[') {
          const end = matchGroup(t, at);
          args.push(t.slice(at + 1, end - 1));
          i = end;
        } else args.push(d.def);
      }
      while (args.length < nargs) {
        const at = skipWs(t, i);
        if (at >= t.length || t[at] === '}') return tex;
        // a braced group, or one token: \incl{i}, \incl i, \incl\alpha
        const end = t[at] === '{' ? matchGroup(t, at) : at + (/^\\(?:[A-Za-z@]+|.)/.exec(t.slice(at))?.[0].length || 1);
        args.push(t[at] === '{' ? t.slice(at + 1, end - 1) : t.slice(at, end));
        i = end;
      }
      t = d.body.trim().replace(/#([1-9])/g, (all, n) => (n <= args.length ? args[n - 1] : all)) + t.slice(i);
    }
    return t;
  }

  /** Taylor arrows sit between their endpoints, with empty cells along the way. */
  function taylorDiagram(body, math, definitions, macro, broken) {
    // Options come right after \begin{diagram}; after a space, [A] starts the first object.
    const end = body[0] === '[' ? matchGroup(body, 0) : 0;
    const opts = end === 0 ? {} : Object.fromEntries(splitTop(body.slice(1, end - 1), ',').map(keyVal));
    const rows = splitTop(body.slice(end), '\\\\').map((row) => splitTop(row, '&').map(trimTex));
    if (rows.length > 1 && rows[rows.length - 1].every((cell) => !cell)) rows.pop();
    const cols = rows.reduce((max, row) => Math.max(max, row.length), 0);
    const nodes = new Map();
    const arrows = [];
    for (const [r, row] of rows.entries()) {
      for (const [c, tex] of row.entries()) {
        let arrow = taylorArrow(tex, definitions, macro);
        // A macro of the paper that stands for an arrow, such as \incl for \rTo^i.
        if (arrow === null) {
          const alias = taylorAlias(tex, macro);
          if (alias !== tex) arrow = taylorArrow(alias, definitions, macro) ?? null;
        }
        if (arrow === false) return null;
        if (arrow) arrows.push({ ...arrow, r, c });
        else if (tex) {
          // an object cell drawn as a formula: any arrow in it needs an inline form
          nodes.set(r * cols + c, tex);
        }
      }
    }

    const endpoint = (r, c, dr, dc) => {
      for (r += dr, c += dc; r >= 0 && r < rows.length && c >= 0 && c < cols; r += dr, c += dc) {
        if (nodes.has(r * cols + c)) return (r + 1) + '-' + (c + 1);
      }
      return null;
    };
    const labels = [];
    for (const arrow of arrows) {
      const { a, r, c, dr, dc } = arrow;
      a.f = endpoint(r, c, -dr, -dc);
      a.t = endpoint(r, c, dr, dc);
      if (!a.f || !a.t) return null;
      for (const label of arrow.labels) {
        a.L.push({ k: labels.length, p: null, s: label.s, d: label.s === 'c' });
        labels.push(math('\\scriptstyle ' + label.tex));
      }
    }
    const cells = Array.from(nodes, ([at, tex]) => ({
      r: Math.floor(at / cols) + 1,
      c: at % cols + 1,
      html: math('\\displaystyle ' + tex),
    }));
    // An object cell drawn as a formula may reach an arrow with no inline form,
    // written there or through the paper's macros: broken() says whether drawing
    // the cells expanded one, and the diagram then shows its source instead.
    if (broken?.()) return null;
    const rs = cdSep(opts.height || opts.size, 0.8);
    const cs = cdSep(opts.width || opts.size, 0.8);
    return cdHtml({ rs, cs, rows: rows.length, cols, cells, labels, arrows: finishArrows(arrows, {}) });
  }

  // --- xymatrix ----------------------------------------------------------------

  /** An xy arrow style such as "->", "-->", "^{(}->", "=>", "|->", ".>" . */
  function xyStyle(a, st) {
    st = st.replace(/\s+/g, '');
    if (!st) { a.ph = 1; return; }
    let m;
    if ((m = /^([\^_])\{\(\}/.exec(st))) { a.tail = m[1] === '^' ? 'hook' : 'hook2'; st = st.slice(m[0].length); }
    else if ((m = /^([\^_]?)\(/.exec(st)) && st.length > 2) { a.tail = m[1] === '_' ? 'hook2' : 'hook'; st = st.slice(m[0].length); }
    if (st[0] === '|' && st.length > 1) { a.tail = 'bar'; st = st.slice(1); }
    else if (st.startsWith('>') && st.length > 1 && /[-.~=:]/.test(st[1])) { a.tail = 'tail'; st = st.slice(1); }
    else if (st.startsWith('<') && st.length > 1) { a.tail = st[1] === '<' ? '2h' : 'to'; st = st.replace(/^<<?/, ''); }
    let head = 'none';
    if (st.endsWith('>>')) { head = '2h'; st = st.slice(0, -2); }
    else if (st.endsWith('>')) { head = 'to'; st = st.slice(0, -1); }
    else if (st.endsWith('|') && st.length > 1) { head = 'bar'; st = st.slice(0, -1); }
    a.head = head;
    if (/^(==?|::?)$/.test(st)) { a.dbl = 1; if (st[0] === ':') a.dash = 'dotted'; }
    else if (/^(--|-\s*-)$/.test(st)) a.dash = 'dashed';
    else if (/^\.\.?$/.test(st)) a.dash = 'dotted';
    else if (/^~~?$/.test(st)) a.sq = 1;
    if (head === 'none' && a.tail === 'none' && !st) a.ph = 1;
  }

  /** Read one xy label after ^, _ or |: returns [tex, pos, end]. */
  function xyLabel(s, i) {
    let pos = null;
    if (s[i] === '<') { pos = 0.25; i++; if (s[i] === '<') { pos = 0.15; i++; } }
    else if (s[i] === '>') { pos = 0.75; i++; if (s[i] === '>') { pos = 0.85; i++; } }
    else if (s[i] === '-') { pos = 0.5; i++; }
    else if (s[i] === '(') { const e = matchGroup(s, i); pos = parseFloat(s.slice(i + 1, e - 1)) || 0.5; i = e; }
    i = skipWs(s, i);
    if (s[i] === '{') {
      const e = matchGroup(s, i);
      return [s.slice(i + 1, e - 1), pos, e];
    }
    if (s[i] === '\\') {
      const m = /^\\([A-Za-z]+|.)/.exec(s.slice(i));
      return [m[0], pos, i + m[0].length];
    }
    return [s[i] || '', pos, i + 1];
  }

  function xyCellArrows(cell, labels, math) {
    const arrows = [];
    let text = '';
    const re = /\\(?:ar|([udlr]+)(upper|lower|compos)?twocell)(?![A-Za-z])/g;
    let last = 0;
    let m;
    while ((m = re.exec(cell))) {
      text += cell.slice(last, m.index);
      if (m[1]) {
        const end = xyTwocell(cell, m.index + m[0].length, m[1], m[2], arrows, labels, math);
        last = end;
        re.lastIndex = end;
        continue;
      }
      const a = newArrow();
      let i = m.index + 3;
      for (;;) {
        i = skipWs(cell, i);
        if (cell[i] === '@') {
          i++;
          if (cell[i] === '{') { const e = matchGroup(cell, i); xyStyle(a, cell.slice(i + 1, e - 1)); i = e; }
          else if (/[23]/.test(cell[i])) {
            a.dbl = 1; i++;
            if (cell[i] === '{') { const e = matchGroup(cell, i); const d = a.dbl; xyStyle(a, cell.slice(i + 1, e - 1)); a.dbl = d; i = e; }
          } else if (cell[i] === '/') {
            const e = cell.indexOf('/', i + 1);
            const spec = cell.slice(i + 1, e < 0 ? cell.length : e);
            const sign = spec[0] === '_' ? -1 : 1;
            const d = toEm(spec.slice(1), 'pt');
            a.bend = sign * (d === null ? 30 : Math.min(70, Math.max(10, d * 18)));
            i = e < 0 ? cell.length : e + 1;
          } else if (cell[i] === '<') {
            const e = cell.indexOf('>', i);
            a.sh += toEm(cell.slice(i + 1, e), 'pt') || 0;
            i = e < 0 ? cell.length : e + 1;
          } else if (cell[i] === '(') {
            i = matchGroup(cell, i); // loops: not drawn
            a.ph = 1;
          } else if (cell[i] === '*' && cell[i + 1] === '{') {
            i = matchGroup(cell, i + 1);
          } else if (/[!?]/.test(cell[i])) i++;
          else if (cell[i] === '-' || cell[i] === '=' || cell[i] === '.') { xyStyle(a, cell[i] + '>'); i++; }
          continue;
        }
        // '[d] and `[d]: a point the arrow passes by (to break it where another
        // crosses); drawn straight to its target instead
        if ((cell[i] === "'" || cell[i] === '`') && cell[skipWs(cell, i + 1)] === '[') {
          i = matchGroup(cell, skipWs(cell, i + 1));
          continue;
        }
        if (cell[i] === '[') {
          const e = matchGroup(cell, i);
          const d = cell.slice(i + 1, e - 1).trim();
          if (/^[udlr]*$/.test(d)) a.dir = d;
          i = e;
          continue;
        }
        if (cell[i] === '^' || cell[i] === '_' || cell[i] === '|') {
          const side = cell[i] === '^' ? 'l' : cell[i] === '_' ? 'r' : 'c';
          const [tex, pos, e] = xyLabel(cell, i + 1);
          const L = { k: -1, p: pos, s: side, d: side === 'c' ? 1 : 0 };
          if (tex.trim()) { L.k = labels.length; labels.push(math(`\\scriptstyle ${tex}`)); }
          a.L.push(L);
          i = e;
          continue;
        }
        if (cell[i] === '"' ) { // "name" or "a";"b" — skip
          const e = cell.indexOf('"', i + 1);
          i = e < 0 ? cell.length : e + 1;
          continue;
        }
        break;
      }
      if (a.ph) a.L.forEach((l) => { l.s = 'c'; l.d = 0; });
      arrows.push(a);
      last = i;
      re.lastIndex = i;
    }
    text += cell.slice(last);
    return { text, arrows };
  }

  let twocells = 0;

  /**
   * xy's 2-cells: \rtwocell^{f}_{g}{\alpha} draws two curved arrows to the
   * right and a double arrow between them (\ruppertwocell and \rlowertwocell
   * pair one curved arrow with a straight one drawn elsewhere).
   */
  function xyTwocell(cell, i, dir, kind, arrows, labels, math) {
    const lab = { up: null, down: null };
    i = skipWs(cell, i);
    if (cell[i] === '<') { const e = cell.indexOf('>', i); i = e < 0 ? i + 1 : e + 1; }
    for (;;) {
      i = skipWs(cell, i);
      if (cell[i] === '^' || cell[i] === '_') {
        const [tex, , e] = xyLabel(cell, i + 1);
        lab[cell[i] === '^' ? 'up' : 'down'] = tex;
        i = e;
        continue;
      }
      break;
    }
    const omitCurves = /^\\omit(?![A-Za-z])/.test(cell.slice(i));
    if (omitCurves) i = skipWs(cell, i + '\\omit'.length);
    let alpha = null;
    if (cell[i] === '{') {
      const e = matchGroup(cell, i);
      alpha = cell.slice(i + 1, e - 1).trim();
      i = e;
    }
    const id = ++twocells;
    const U = `_tc${id}u`;
    const D = `_tc${id}d`;
    const curved = (bend, tex, name) => {
      const a = newArrow();
      a.dir = dir;
      a.bend = bend;
      if (tex && tex.trim()) { a.L.push({ k: labels.length, p: null, s: bend > 0 ? 'l' : 'r', d: 0 }); labels.push(math(`\\scriptstyle ${tex}`)); }
      a.L.push({ k: -1, p: null, s: bend > 0 ? 'r' : 'l', d: 0, n: name });
      return a;
    };
    const straight = (name) => {
      const a = newArrow();
      a.dir = dir;
      a.ph = 1;
      a.L.push({ k: -1, p: null, s: 'c', d: 0, n: name });
      return a;
    };
    const up = kind === 'lower' ? straight(U) : curved(32, lab.up, U);
    const down = kind === 'upper' ? straight(D) : curved(-32, lab.down, D);
    if (omitCurves) {
      up.ph = down.ph = 1;
    }
    arrows.push(up, down);
    if (alpha !== null && !/^\\omit\b/.test(alpha)) {
      const two = newArrow();
      two.f = U;
      two.t = D;
      two.dbl = 1;
      two.s0 = two.s1 = 0.12;
      if (alpha) { two.L.push({ k: labels.length, p: null, s: 'l', d: 0 }); labels.push(math(`\\scriptstyle ${alpha}`)); }
      arrows.push(two);
    }
    return i;
  }

  /** Strip xy object modifiers (*+[F]{x}, *!<..>{x}) from a cell. */
  function xyObject(text) {
    let t = text.trim();
    // \txt{line\\line}: text lines
    const txt = /^(\*[^{]*?)?\\txt\s*(<[^>]*>)?\s*\{/.exec(t);
    if (txt) {
      const open = txt[0].length - 1;
      const e = matchGroup(t, open);
      const lines = splitTop(t.slice(open + 1, e - 1), '\\\\').map((l) => `\\text{${l.trim()}}`);
      return `\\begin{matrix}${lines.join('\\\\')}\\end{matrix}${t.slice(e)}`;
    }
    if (t[0] !== '*') return text;
    let i = 1;
    while (i < t.length && t[i] !== '{') {
      if (t[i] === '[') i = matchGroup(t, i);
      else if (t[i] === '<') { const e = t.indexOf('>', i); i = e < 0 ? t.length : e + 1; }
      else i++;
    }
    if (t[i] !== '{') return text;
    const e = matchGroup(t, i);
    return t.slice(i + 1, e - 1) + t.slice(e);
  }

  /** `src` starts just after \xymatrix; returns { model, end }. */
  function parseXymatrix(src, math) {
    let i = 0;
    let rs = 2.4;
    let cs = 2.4;
    for (;;) {
      i = skipWs(src, i);
      if (src[i] !== '@') break;
      i++;
      // @!, @!R and @!C select uniform spacing. @!=... also sets its size.
      const uniform = /^!(?:[RC](?!=)|0)?/.exec(src.slice(i));
      if (uniform) {
        i += uniform[0].length;
        if (!/^[RC]?[=+-]/.test(src.slice(i))) continue;
      }
      // @R=d sets a spacing, @R+d / @R-d change it, @R+=d / @R-=d make it at least / at most d
      const m = /^([RCMWHL]?)([+-]=|[=+-]?)\s*(\{[^}]*\}|[+-]?\d*\.?\d+\s*[a-z]{2}|\d*\.?\d+)?/.exec(src.slice(i));
      if (src[i] === '*' && src[i + 1] === '[') { i = matchGroup(src, i + 1); continue; }
      if (!m || !m[0]) { i++; continue; }
      i += m[0].length;
      const v = m[3] ? toEm(unbrace(m[3]), 'pt') : null;
      if (v === null) continue;
      const apply = (old) => (m[2] === '+' ? old + v : m[2] === '-' ? old - v : m[2] === '+=' ? Math.max(old, v) : m[2] === '-=' ? Math.min(old, v) : v);
      if (m[1] === 'R') rs = apply(rs);
      else if (m[1] === 'C') cs = apply(cs);
      else if (!m[1]) { rs = apply(rs); cs = apply(cs); }
    }
    if (src[i] !== '{') return null;
    const e = matchGroup(src, i);
    const body = src.slice(i + 1, e - 1);
    const labels = [];
    const cells = [];
    const arrows = [];
    const rows = splitTop(body, '\\\\');
    if (rows.length > 1 && !rows[rows.length - 1].trim()) rows.pop();
    let cols = 0;
    rows.forEach((row, ri) => {
      const parts = splitTop(row, '&');
      cols = Math.max(cols, parts.length);
      parts.forEach((cell, ci) => {
        const res = xyCellArrows(cell, labels, math);
        for (const a of res.arrows) arrows.push({ a, r: ri + 1, c: ci + 1 });
        const tex = trimTex(xyObject(res.text));
        cells.push({ r: ri + 1, c: ci + 1, html: tex ? math(`\\displaystyle ${tex}`) : '' });
      });
    });
    // xy measures between centres; leave room for the cells themselves.
    rs = Math.max(0.6, rs - 0.6);
    cs = Math.max(0.6, cs - 0.8);
    return { model: { rs, cs, rows: rows.length, cols, cells, labels, arrows: finishArrows(arrows, {}) }, end: e };
  }

  // Spans throughout, so a diagram can sit inside a paragraph (inline math).
  function cdHtml(d) {
    const data = { arrows: d.arrows };
    const cells = d.cells
      .map((c) => `<span class="cd-cell" style="grid-area:${c.r}/${c.c}"><span class="cd-node${c.html ? '' : ' cd-empty'}" data-rc="${c.r}-${c.c}">${c.html}</span></span>`)
      .join('');
    const labels = d.labels.map((h, k) => `<span class="cd-label" data-k="${k}">${h}</span>`).join('');
    return (
      `<span class="tg-diagram tg-cd"><span class="cd-wrap" data-cd="${esc(JSON.stringify(data))}">` +
      `<span class="cd-grid" style="grid-template-columns:repeat(${d.cols},auto);row-gap:${round(d.rs + 0.7)}em;column-gap:${round(d.cs + 0.5)}em">${cells}</span>` +
      `${labels}</span></span>`
    );
  }

  // ---------------------------------------------------------------------------
  // tikzpicture: a subset of TikZ (paths, nodes, scopes, \foreach, plots)
  //
  // The model is in TikZ units (cm, y up):
  //   { paths: [{ segs, draw, fill, lw, dash, head, tail, op }],
  //     nodes: [{ k, at | on | of, anchor, dx, dy, shape, draw, fill, col, is,
  //               mw, mh, lw, name, scale, multi }], bbox, partial }
  // A segment is ['M', p] | ['L', p] | ['C', c1, c2, p] | ['Z'], where a point
  // is [x, y] or a node reference { n, a?, dx?, dy? } that the page resolves
  // (and clips to the node's border) once it knows how big the node is.
  // ---------------------------------------------------------------------------

  const CM_PER_PT = 1 / 28.4528;
  const LINE_WIDTHS = { 'ultra thin': 0.1, 'very thin': 0.2, thin: 0.4, semithick: 0.6, thick: 0.8, 'very thick': 1.2, 'ultra thick': 1.6 };
  const DASHES = {
    dashed: [3, 3], 'densely dashed': [3, 2], 'loosely dashed': [3, 6], dotted: [0, 2], 'densely dotted': [0, 1], 'loosely dotted': [0, 4],
    'dash dot': [3, 2, 0, 2], 'dashdotted': [3, 2, 0, 2], 'densely dash dot': [3, 1, 0, 1], 'dash pattern': [3, 3],
  };
  const FONT_SCALE = { tiny: 0.5, scriptsize: 0.7, footnotesize: 0.8, small: 0.9, normalsize: 1, large: 1.2, Large: 1.44, LARGE: 1.73, huge: 2.07, Huge: 2.49 };
  const COMPASS = {
    north: 90, south: 270, east: 0, west: 180, 'north east': 45, 'north west': 135, 'south east': 315, 'south west': 225,
    above: 90, below: 270, right: 0, left: 180, 'above right': 45, 'above left': 135, 'below right': 315, 'below left': 225,
  };
  const OPPOSITE = { above: 'south', below: 'north', left: 'east', right: 'west', 'above left': 'south east', 'above right': 'south west', 'below left': 'north east', 'below right': 'north west' };
  const UNSUPPORTED = /\\(pic|graph|datavisualization|pgfplot|addplot|tdplot\w*|spy)\b|\\begin\s*\{(axis|semilogyaxis|semilogxaxis|loglogaxis|polaraxis|groupplot)\}|\bpath picture\b/;

  // --- expressions (pgfmath subset) -------------------------------------------

  const DEG = Math.PI / 180;
  const FUNCS = {
    sin: (x) => Math.sin(x * DEG), cos: (x) => Math.cos(x * DEG), tan: (x) => Math.tan(x * DEG),
    asin: (x) => Math.asin(x) / DEG, acos: (x) => Math.acos(x) / DEG, atan: (x) => Math.atan(x) / DEG,
    atan2: (y, x) => Math.atan2(y, x) / DEG, sqrt: Math.sqrt, abs: Math.abs, exp: Math.exp, ln: Math.log, log10: Math.log10,
    log2: Math.log2, min: Math.min, max: Math.max, pow: Math.pow, mod: (a, b) => a % b, Mod: (a, b) => ((a % b) + b) % b,
    int: Math.trunc, floor: Math.floor, ceil: Math.ceil, round: Math.round, sign: Math.sign, deg: (x) => x / DEG,
    rad: (x) => x * DEG, veclen: (x, y) => Math.hypot(x, y), sinh: Math.sinh, cosh: Math.cosh, tanh: Math.tanh,
    real: (x) => x, frac: (x) => x - Math.floor(x), neg: (x) => -x,
  };
  const CONSTS = { pi: Math.PI, e: Math.E, true: 1, false: 0 };
  // pgfmath's rand (in [-1, 1]) and rnd (in [0, 1]): from a fixed seed, so a
  // picture looks the same each time it is drawn
  let seed = 1;
  const random = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
  const RANDOM = { rand: () => 2 * random() - 1, rnd: random };

  /** Evaluate an expression. Returns { v, unit } (unit: the value had a dimension; v is then in cm). */
  function evaluate(src) {
    const s = String(src).replace(/\\(?=[a-zA-Z])/g, '');
    let i = 0;
    let hadUnit = false;
    const ws = () => { while (i < s.length && /\s/.test(s[i])) i++; };
    const fail = () => { throw new Error('bad expression: ' + src); };
    function primary() {
      ws();
      const c = s[i];
      if (c === '(' || c === '{') {
        i++;
        const v = expr();
        ws();
        if (s[i] === ')' || s[i] === '}') i++;
        return post(v);
      }
      if (c === '-') { i++; return -power(); }
      if (c === '+') { i++; return power(); }
      // a bare '.' is TeX's 0 (.-.2ex is -0.2ex)
      const num = /^(\d+\.?\d*|\.\d+|\.(?![\d.]))(e[+-]?\d+)?/i.exec(s.slice(i));
      if (num) {
        i += num[0].length;
        let v = num[1] === '.' ? 0 : parseFloat(num[0]);
        ws();
        const u = /^(pt|cm|mm|in|em|ex|bp|pc|sp)(?![a-z])/.exec(s.slice(i));
        if (u) { i += u[0].length; v = (v * PT[u[1]]) * CM_PER_PT; hadUnit = true; }
        return post(v);
      }
      const id = /^[A-Za-z_][A-Za-z0-9_]*/.exec(s.slice(i));
      if (id) {
        i += id[0].length;
        const name = id[0];
        ws();
        if (FUNCS[name]) {
          const args = [];
          if (s[i] === '(') {
            i++;
            for (;;) { args.push(expr()); ws(); if (s[i] === ',') { i++; continue; } if (s[i] === ')') i++; break; }
          } else args.push(power());
          return post(FUNCS[name](...args));
        }
        if (name in CONSTS) return post(CONSTS[name]);
        if (RANDOM[name]) { if (s.startsWith('()', i)) i += 2; return post(RANDOM[name]()); }
        fail();
      }
      fail();
      return 0;
    }
    function post(v) {
      ws();
      if (s[i] === 'r' && !/[A-Za-z]/.test(s[i + 1] || '')) { i++; v = v / DEG; } // radians -> degrees
      if (s[i] === '!' && s[i + 1] !== '=') { i++; let f = 1; for (let k = 2; k <= v; k++) f *= k; v = f; }
      return v;
    }
    function power() {
      const b = primary();
      ws();
      if (s[i] === '^') { i++; return Math.pow(b, power()); }
      return b;
    }
    function term() {
      let v = power();
      for (;;) {
        ws();
        if (s[i] === '*') { i++; v *= power(); } else if (s[i] === '/') { i++; v /= power(); } else return v;
      }
    }
    function sum() {
      let v = term();
      for (;;) {
        ws();
        if (s[i] === '+') { i++; v += term(); } else if (s[i] === '-') { i++; v -= term(); } else return v;
      }
    }
    function cmp() {
      let v = sum();
      ws();
      const op = /^(<=|>=|==|!=|<|>)/.exec(s.slice(i));
      if (op) {
        i += op[0].length;
        const w = sum();
        v = { '<': v < w, '>': v > w, '<=': v <= w, '>=': v >= w, '==': v === w, '!=': v !== w }[op[0]] ? 1 : 0;
      }
      return v;
    }
    // && binds tighter than ||, as in pgfmath
    function conj() {
      let v = cmp();
      for (;;) {
        ws();
        if (s.startsWith('&&', i)) { i += 2; const w = cmp(); v = v && w ? 1 : 0; } else return v;
      }
    }
    function logic() {
      let v = conj();
      for (;;) {
        ws();
        if (s.startsWith('||', i)) { i += 2; const w = conj(); v = v || w ? 1 : 0; } else return v;
      }
    }
    function expr() {
      const c = logic();
      ws();
      if (s[i] === '?') { i++; const a = expr(); ws(); if (s[i] === ':') i++; const b = expr(); return c ? a : b; }
      return c;
    }
    const v = expr();
    ws();
    // pgfmath lets a stray closing parenthesis at the end go
    while (s[i] === ')') { i++; ws(); }
    if (i < s.length || !isFinite(v)) fail();
    return { v, unit: hadUnit };
  }

  // --- affine transforms: [a, b, c, d, e, f] maps (x, y) to (ax+cy+e, bx+dy+f)

  const ID = [1, 0, 0, 1, 0, 0];
  const compose = (m, n) => [
    m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
  ];
  const apply = (m, p) => [m[0] * p[0] + m[2] * p[1] + m[4], m[1] * p[0] + m[3] * p[1] + m[5]];
  const linear = (m, p) => [m[0] * p[0] + m[2] * p[1], m[1] * p[0] + m[3] * p[1]];

  // --- the parser -----------------------------------------------------------

  function TikzParser(cb) {
    this.cb = cb;
    this.paths = [];
    this.nodes = [];
    this.labels = [];
    this.names = Object.create(null); // node name -> index
    this.coords = Object.create(null); // \coordinate name -> point
    this.styles = Object.create(null);
    this.colors = Object.create(null);
    this.partial = false;
    this.clips = []; // \clip regions: { segs, parent }
    this.budget = 20000; // statements, against runaway \foreach
    if (cb.colors) for (const k in cb.colors) this.defineColor(k, ...cb.colors[k]);
  }

  /**
   * A TikZ tree as plain statements: `node … child [opts] { node … child … edge
   * from parent … }` becomes a \node for each entry, placed level distance
   * below its parent (or towards grow=) and sibling distance apart, and a \draw
   * from parent to child. Returns null for what it does not read (child
   * foreach, a tree that starts at a coordinate).
   */
  TikzParser.prototype.tree = function (text, draw, scopeOpts) {
    text = text.replace(/(^|[^\\])%.*$/gm, '$1');
    let k = 0;
    const ws = () => { k = skipWs(text, k); };
    const group = () => { const e = matchGroup(text, k); const g = text.slice(k + 1, e - 1); k = e; return g; };
    // tree settings: the picture's, the scope's, the statement's, the root node's, then each level's style
    const settings = { level: 1.5, sibling: 1.5, grow: [0, -1], flip: false };
    const len = (v) => { try { return evaluate(v).v; } catch (e) { return null; } };
    // named styles (\tikzset{mytree/.style={grow=right}}) opened up, for the settings they hold
    const opened = (opts, depth = 0) => splitTop(opts || '', ',').flatMap((o) => {
      const key = o.trim();
      return this.styles[key] !== undefined && depth < 8 ? opened(this.styles[key], depth + 1) : [o];
    });
    const apply = (opts, into) => {
      for (const o of opened(opts)) {
        const [key, v] = keyVal(o);
        if (key === 'level distance' && len(v) !== null) into.level = len(v);
        else if (key === 'sibling distance' && len(v) !== null) into.sibling = len(v);
        else if (/^grow'?$/.test(key)) {
          const dir = { down: [0, -1], south: [0, -1], up: [0, 1], north: [0, 1], right: [1, 0], east: [1, 0], left: [-1, 0], west: [-1, 0] }[String(v).trim()];
          if (dir) { into.grow = dir; into.flip = key === "grow'"; }
        }
      }
    };
    const levelStyles = {};
    // \tikzset{level 1/.style={…}} before the picture
    for (const key in this.styles) {
      const m = /^level\s+(\d+)$/.exec(key);
      if (m) levelStyles[m[1]] = this.styles[key];
    }
    const findLevels = (opts) => {
      for (const o of opened(opts)) {
        const [key, v] = keyVal(o);
        const m = /^level\s+(\d+)\s*\/\.style$/.exec(key);
        if (m) levelStyles[m[1]] = v;
      }
    };
    for (const o of [this.pictureOpts, scopeOpts]) { findLevels(o); apply(o, settings); }
    ws();
    let pathOpts = '';
    if (text[k] === '[') { pathOpts = group(); findLevels(pathOpts); apply(pathOpts, settings); ws(); }
    const out = [];
    let count = 0;
    // node [opts] (name) at (x,y) {text}, in any order before the text
    const readNode = () => {
      ws();
      const kind = /^(node|coordinate)\b/.exec(text.slice(k));
      if (!kind) return null;
      k += kind[0].length;
      const n = { opts: [], name: null, at: null, text: null, kind: kind[1] };
      for (let guard = 0; guard < 10; guard++) {
        ws();
        if (text[k] === '[') n.opts.push(group());
        else if (text[k] === '(') n.name = group().trim();
        else if (text.startsWith('at', k) && /^at\s*\(/.test(text.slice(k))) { k = skipWs(text, k + 2); n.at = text.slice(k, matchGroup(text, k)); k = matchGroup(text, k); }
        else break;
      }
      if (n.kind === 'node') { if (text[k] !== '{') return null; n.text = group(); }
      if (!n.name) n.name = `tgtree${count++}`;
      return n;
    };
    const emit = (n, pos, extra) => {
      const opts = [...extra, ...n.opts].filter((o) => o.trim()).join(',');
      out.push(n.kind === 'node'
        ? `\\node[${opts}] (${n.name}) at ${pos} {${n.text}};`
        : `\\coordinate (${n.name}) at ${pos};`);
    };
    // the children after a node, at depth d (the node's own depth); options
    // between the node and its children ([sibling distance=…]) hold for the
    // whole subtree
    const children = (parent, d, src, inherited, base) => {
      const saved = [text, k];
      text = src; k = 0;
      const kids = [];
      const sub = Object.assign({}, base);
      for (;;) {
        ws();
        if (text[k] === '[') { apply(group(), sub); continue; }
        if (!/^child\b/.test(text.slice(k))) break;
        k += 5;
        ws();
        const opts = text[k] === '[' ? group() : '';
        ws();
        if (/^foreach\b/.test(text.slice(k))) { text = saved[0]; k = saved[1]; return false; }
        // child[missing] needs no braces
        kids.push({ opts, body: text[k] === '{' ? group() : '' });
      }
      const rest = text.slice(k);
      text = saved[0]; k = saved[1];
      // anything else after the children is not read here
      if (rest.trim()) return false;
      const lv = Object.assign({}, sub);
      apply(levelStyles[d + 1], lv);
      kids.forEach((kid, idx) => {
        const here = Object.assign({}, lv);
        apply(kid.opts, here);
        if (/(^|,)\s*missing\s*(,|$)/.test(kid.opts)) return;
        const off = (idx - (kids.length - 1) / 2) * here.sibling * (here.flip ? -1 : 1);
        const [gx, gy] = here.grow;
        // along the growth direction by level distance; siblings across it, left to right
        const dx = gx * here.level + (gy ? off : 0);
        const dy = gy * here.level + (gx ? -off : 0);
        // minus (0,0): the offset is a vector, so a shifted scope moves it only once
        // in cm: level and sibling distances are lengths, whatever x= and y= say
        const pos = `($(${parent})+(${+dx.toFixed(4)}cm,${+dy.toFixed(4)}cm)-(0,0)$)`;
        const saved2 = [text, k];
        text = kid.body; k = 0;
        let node = readNode();
        if (!node) { node = { kind: 'coordinate', name: `tgtree${count++}`, opts: [] }; k = 0; }
        const after = text.slice(k);
        text = saved2[0]; k = saved2[1];
        const style = [levelStyles[d + 1] ? `${levelStyles[d + 1]}` : '', kid.opts].filter(Boolean)
          .map((o) => splitTop(o, ',').filter((x) => !/^\s*(level distance|sibling distance|grow'?|missing)\b/.test(x) && !/\/\.style/.test(x)).join(','));
        emit(node, pos, [...inherited, ...style]);
        // edge from parent [opts] node {label}
        let edgeOpts = '';
        let label = '';
        let body = after;
        // (this child's own: not one inside its children's braces)
        let efp = null;
        for (let depth = 0, j = 0; j < body.length && !efp; j++) {
          if (body[j] === '\\') { j++; continue; }
          if (body[j] === '{' || body[j] === '[') depth++;
          else if (body[j] === '}' || body[j] === ']') depth--;
          else if (!depth && body[j] === 'e') efp = /^edge\s+from\s+parent\b/.exec(body.slice(j)) && { index: j, 0: /^edge\s+from\s+parent\b/.exec(body.slice(j))[0] };
        }
        if (efp) {
          // edge from parent [opts] node[…]{label}: what follows (more options,
          // the children) stays with the child
          const tail = body.slice(efp.index + efp[0].length);
          body = body.slice(0, efp.index);
          let j = skipWs(tail, 0);
          if (tail[j] === '[') { const e = matchGroup(tail, j); edgeOpts = tail.slice(j + 1, e - 1); j = skipWs(tail, e); }
          while (/^node\b/.test(tail.slice(j))) {
            const from = j;
            j = skipWs(tail, j + 4);
            while (tail[j] === '[' || tail[j] === '(') j = skipWs(tail, matchGroup(tail, j));
            if (tail[j] !== '{') break;
            j = matchGroup(tail, j);
            label += tail.slice(from, j) + ' ';
            j = skipWs(tail, j);
          }
          body += ' ' + tail.slice(j);
        }
        if (!/(^|,)\s*draw\s*=\s*none\b/.test(edgeOpts)) {
          out.push(`\\draw[${[...style, edgeOpts].filter((o) => o.trim()).join(',')}] (${parent}) -- ${label}(${node.name});`);
        }
        // a child's own options ([grow=right]) hold for its subtree too
        const kidSub = Object.assign({}, sub);
        apply(kid.opts, kidSub);
        for (const o of node.opts) apply(o, kidSub);
        if (children(node.name, d + 1, body, inherited, kidSub) === false) throw new Error('tree');
      });
      return true;
    };
    const root = readNode();
    if (!root) return null;
    // tree options on the root node ([grow=right, level distance=2cm]) hold for the whole tree
    for (const o of root.opts) { findLevels(o); apply(o, settings); }
    root.opts = root.opts.map((o) => splitTop(o, ',').filter((x) => !/^\s*(level distance|sibling distance|grow'?)\b/.test(x) && !/\/\.style/.test(x)).join(','));
    emit(root, root.at ? `(${root.at.slice(1, -1)})` : '(0,0)', []);
    try {
      if (children(root.name, 0, text.slice(k), [], settings) === false) return null;
    } catch (e) {
      return null;
    }
    const scope = [pathOpts, draw ? '' : ''].filter((o) => o.trim()).join(',');
    return `\\begin{scope}[${scope}]${out.join('\n')}\\end{scope}`;
  };

  /** An xcolor colour by name: \definecolor{name}{model}{values}, or an alias (\colorlet). */
  TikzParser.prototype.defineColor = function (k, model, v) {
    const n = v.split(',').map((x) => parseFloat(x));
    let css = null;
    if (model === 'alias') css = this.color(v);
    else if (model === 'RGB') css = `rgb(${n.slice(0, 3).join(',')})`;
    else if (model === 'rgb') css = `rgb(${n.slice(0, 3).map((x) => Math.round(x * 255)).join(',')})`;
    else if (model === 'HTML') css = '#' + v.replace(/^#/, '');
    else if (model === 'gray') css = `rgb(${[n[0], n[0], n[0]].map((x) => Math.round(x * 255)).join(',')})`;
    else if (model === 'cmyk') css = `rgb(${[0, 1, 2].map((j) => Math.round(255 * (1 - n[j]) * (1 - n[3]))).join(',')})`;
    if (css) this.colors[k] = css;
  };

  TikzParser.prototype.color = function (spec) {
    spec = String(spec || '').trim();
    const head = spec.split('!')[0].trim();
    if (this.colors[head]) {
      if (head === spec) return this.colors[head];
      // a mix with a user colour: substitute and mix
      const parts = spec.split('!');
      let c = this.colors[head];
      for (let k = 1; k < parts.length; k += 2) {
        const other = k + 1 < parts.length ? this.colors[parts[k + 1].trim()] || color(parts[k + 1]) : COLORS.white;
        c = `color-mix(in srgb, ${c} ${parseFloat(parts[k]) || 0}%, ${other})`;
      }
      return c;
    }
    return color(spec);
  };

  TikzParser.prototype.isColor = function (k) {
    return isColor(k) || !!this.colors[k.split('!')[0].trim()];
  };

  /** Fresh drawing state. */
  function baseState() {
    return {
      tf: ID.slice(), ux: [1, 0], uy: [0, 1], draw: null, fill: null, col: null, lw: 0.4, dash: null, head: 'none', tail: 'none',
      arrow: 'to', node: [], dop: 1, fop: 1, top: null, text: null, every: { node: [], label: [] }, font: 1, round: 0,
    };
  }

  // (fill opacity also fades the text of nodes, unless text opacity says otherwise)
  const OPACITY_KEYS = {
    opacity: ['dop', 'fop'], 'draw opacity': ['dop'], 'fill opacity': ['fop'], 'text opacity': ['top'],
  };
  // the opacity keys that take no value, as TikZ defines them
  const OPACITY_NAMED = {
    transparent: 0, 'ultra nearly transparent': 0.05, 'very nearly transparent': 0.1, 'nearly transparent': 0.25, semitransparent: 0.5,
    'nearly opaque': 0.75, 'very nearly opaque': 0.9, 'ultra nearly opaque': 0.95, opaque: 1,
  };

  for (const k in OPACITY_NAMED) OPACITY_KEYS[k] = OPACITY_KEYS.opacity;

  /** An opacity value (0 to 1, maybe a formula), or null when it can't be read. */
  function opacityValue(v) {
    let x;
    try { x = evaluate(String(v || '').trim()).v; } catch (e) { return null; }
    return typeof x === 'number' && isFinite(x) ? Math.max(0, Math.min(1, x)) : null;
  }

  /** Expand user styles in an option list. */
  TikzParser.prototype.expand = function (opts, depth) {
    const out = [];
    for (const raw of splitTop(opts, ',')) {
      const o = raw.trim();
      if (!o) continue;
      const [k, v] = keyVal(o);
      const st = /^(.*?)\/\.(style|append style)$/.exec(k);
      if (st) {
        const name = st[1].trim();
        this.styles[name] = (st[2] === 'append style' && this.styles[name] ? this.styles[name] + ',' : '') + (v || '');
        continue;
      }
      if (this.styles[k] !== undefined && (depth || 0) < 8) {
        const body = v !== null ? this.styles[k].replace(/#1/g, v) : this.styles[k].replace(/#1/g, '');
        out.push(...this.expand(body, (depth || 0) + 1));
        continue;
      }
      out.push(o);
    }
    return out;
  };

  /** Apply path options to a state (in place). Node-only options are collected into st.nodeOpts. */
  TikzParser.prototype.pathOptions = function (st, opts) {
    const nodeOpts = [];
    for (const o of this.expand(opts)) {
      const [k, v] = keyVal(o);
      if (this.transformOption(st, k, v)) continue;
      if (k === 'nodes') { st.every.node = st.every.node.concat(this.expand(v || '')); continue; }
      if (k === 'draw') { st.draw = v ? this.color(v) : (st.col || 'currentColor'); continue; }
      if (k === 'fill') { st.fill = v ? this.color(v) : (st.col || 'currentColor'); continue; }
      if (k === 'color') { st.col = this.color(v); if (st.draw) st.draw = st.col; continue; }
      if (k === 'text') { st.text = this.color(v); continue; }
      if (k === 'line width') { st.lw = (toEm(v, 'pt') || 0.04) * 10; continue; }
      if (LINE_WIDTHS[k] !== undefined) { st.lw = LINE_WIDTHS[k]; continue; }
      if (DASHES[k]) { st.dash = DASHES[k]; continue; }
      if (k === 'solid') { st.dash = null; continue; }
      if (k === '>') { const t = arrowSpec('-' + (v || '')); if (t) st.arrow = t[1]; continue; }
      // opacity= sets the draw, fill and text opacity at once; each may also be set alone
      const op = OPACITY_KEYS[k];
      if (op) { const x = k in OPACITY_NAMED ? OPACITY_NAMED[k] : opacityValue(v); if (x !== null) for (const c of op) st[c] = x; continue; }
      if (k === 'rounded corners') { st.round = v ? toEm(v, 'pt') || 0.4 : 0.4; continue; }
      if (k === 'sharp corners') { st.round = 0; continue; }
      if (k === 'font') { st.font = fontScale(v); continue; }
      // shadings: left color= and the rest shade the path (a gradient), as in TikZ
      const shade = /^(left|right|top|bottom|middle|ball|inner|outer) color$/.exec(k || '');
      if (shade) {
        st.shade = Object.assign({}, st.shade, { [shade[1]]: this.color(v) });
        if (!st.fill) st.fill = st.shade[shade[1]];
        continue;
      }
      if (k === 'shading angle') { st.shade = Object.assign({}, st.shade, { angle: parseFloat(v) || 0 }); continue; }
      if (k === 'shading') { st.shade = Object.assign({}, st.shade, { name: (v || '').trim() }); continue; }
      // patterns library: hatching drawn in the pattern colour
      if (k === 'pattern') { st.pattern = Object.assign({ c: 'currentColor' }, st.pattern, { k: (v || '').trim() }); continue; }
      if (k === 'pattern color') { st.pattern = Object.assign({ k: 'north east lines' }, st.pattern, { c: this.color(v) }); continue; }
      // decorations: the brace of decorations.pathreplacing and the waves of decorations.pathmorphing
      if (k === 'decorate') { st.decorate = true; continue; }
      if (k === 'decoration') {
        const d = {};
        for (const x of splitTop(unbrace(v || ''), ',')) {
          const [dk, dv] = keyVal(x);
          if (dk === 'amplitude' || dk === 'raise') d[dk] = toEm(dv, 'pt') / 2.8453;
          else if (dk === 'segment length') d.segment = toEm(dv, 'pt') / 2.8453;
          else if (dk === 'mirror') d.mirror = true;
          else if (!dv && dk) d.name = dk;
          else if (dk === 'name') d.name = dv;
        }
        st.decoration = d;
        continue;
      }
      if (/^[<>|]*-[<>|]*$/.test(k) || /^(\{.*\}|[A-Za-z<>|]*)-(\{.*\}|[A-Za-z<>|]*)$/.test(k)) {
        const t = arrowSpec(k);
        if (t) {
          const def = st.arrow;
          st.tail = /^</.test(k) || /^\{?>/.test(k) ? (t[0] === 'to' ? def : t[0]) : t[0];
          st.head = /->|>$/.test(k) ? (t[1] === 'to' ? def : t[1]) : t[1];
          if (k.endsWith('-')) st.head = 'none';
          continue;
        }
      }
      if (this.isColor(k)) { st.col = this.color(k); continue; }
      nodeOpts.push(o);
    }
    st.nodeOpts = nodeOpts;
    return st;
  };

  function fontScale(v) {
    // \fontsize{8}{10}\selectfont: 8pt against the 10pt the picture is set in
    const f = /\\fontsize\s*\{\s*([\d.]+)\s*(pt)?\s*\}/.exec(v || '');
    if (f && parseFloat(f[1]) > 0) return round(parseFloat(f[1]) / 10);
    const m = /\\(tiny|scriptsize|footnotesize|small|normalsize|large|Large|LARGE|huge|Huge)\b/.exec(v || '');
    return m ? FONT_SCALE[m[1]] : 1;
  }

  /** Coordinate transformations; true if `k` was one. */
  TikzParser.prototype.transformOption = function (st, k, v) {
    const num = (x) => { try { return evaluate(x).v; } catch (e) { return 0; } };
    const lenPt = (x) => { try { const r = evaluate(x); return r.unit ? r.v : r.v * CM_PER_PT; } catch (e) { return 0; } };
    switch (k) {
      case 'scale': { const s = num(v); st.tf = compose(st.tf, [s, 0, 0, s, 0, 0]); return true; }
      case 'xscale': st.tf = compose(st.tf, [num(v), 0, 0, 1, 0, 0]); return true;
      case 'yscale': st.tf = compose(st.tf, [1, 0, 0, num(v), 0, 0]); return true;
      case 'rotate': { const a = num(v) * DEG; st.tf = compose(st.tf, [Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), 0, 0]); return true; }
      case 'xshift': st.tf = compose(st.tf, [1, 0, 0, 1, lenPt(v), 0]); return true;
      case 'yshift': st.tf = compose(st.tf, [1, 0, 0, 1, 0, lenPt(v)]); return true;
      case 'shift': {
        const p = this.coordinate(unbrace(v || '').replace(/^\(|\)$/g, ''), st, true);
        if (Array.isArray(p)) st.tf = compose(st.tf, [1, 0, 0, 1, ...linearInverseFree(st, p)]);
        return true;
      }
      case 'x': st.ux = vecOpt(this, v, [1, 0], st); return true;
      case 'y': st.uy = vecOpt(this, v, [0, 1], st); return true;
      case 'z': st.uz = vecOpt(this, v, [-0.385, -0.385], st); return true;
      case 'transform shape': return true;
      default: return false;
    }
    function vecOpt(self, v, dflt, st) {
      v = unbrace(v || '');
      if (/^\(.*\)$/.test(v)) {
        const p = self.coordinate(v.slice(1, -1), Object.assign({}, st, { tf: ID, ux: [1, 0], uy: [0, 1] }), true);
        return Array.isArray(p) ? p : dflt;
      }
      let l = 1;
      try { l = evaluate(v).v; } catch (e) { /* keep 1 */ }
      return [dflt[0] * l, dflt[1] * l];
    }
    // shift={(1,2)} is given in the current coordinate system: undo the outer
    // transform's translation (the shift composes before it).
    function linearInverseFree(st, p) {
      const m = st.tf;
      const det = m[0] * m[3] - m[1] * m[2] || 1;
      const x = p[0] - m[4]; const y = p[1] - m[5];
      return [(m[3] * x - m[2] * y) / det, (-m[1] * x + m[0] * y) / det];
    }
  };

  /** Resolve the text of a coordinate "(…)" (without the parentheses). */
  TikzParser.prototype.coordinate = function (s, st, noRef) {
    s = s.trim();
    let shift = null;
    const pre = /^\[([^\]]*)\]\s*/.exec(s);
    if (pre) {
      s = s.slice(pre[0].length);
      const t = Object.assign({}, st, { tf: ID.slice() });
      for (const o of splitTop(pre[1], ',')) { const [k, v] = keyVal(o); this.transformOption(t, k, v); }
      shift = [t.tf[4], t.tf[5]];
    }
    const withShift = (p) => {
      if (!shift) return p;
      if (Array.isArray(p)) return [p[0] + shift[0], p[1] + shift[1]];
      return Object.assign({}, p, { dx: (p.dx || 0) + shift[0], dy: (p.dy || 0) + shift[1] });
    };
    if (s[0] === '$' && s[s.length - 1] === '$') return withShift(this.calc(s.slice(1, -1), st));
    // perpendicular coordinates: (a |- b) is a's x and b's y, (a -| b) b's x and a's y
    const perp = /^(.+?)\s*(\|-|-\|)\s*(.+)$/.exec(s);
    if (perp && !/^\(|\)$/.test(s)) {
      const side = (t) => this.toXY(this.coordinate(t.replace(/^\((.*)\)$/, '$1'), st));
      const a = side(perp[1]);
      const b = side(perp[3]);
      return withShift(perp[2] === '|-' ? [a[0], b[1]] : [b[0], a[1]]);
    }
    const parts = splitTop(s, ',');
    const val = (x) => evaluate(unbrace(x));
    if (parts.length === 2 || parts.length === 3) {
      const a = val(parts[0]);
      const b = val(parts[1]);
      const x = a.unit ? [a.v, 0] : [a.v * st.ux[0], a.v * st.ux[1]];
      const y = b.unit ? [0, b.v] : [b.v * st.uy[0], b.v * st.uy[1]];
      // (x,y,z): z along the z vector, by default (-3.85mm,-3.85mm) as in TikZ
      const c = parts.length === 3 ? val(parts[2]) : { v: 0 };
      const uz = st.uz || [-0.385, -0.385];
      const z = [c.v * uz[0], c.v * uz[1]];
      return withShift(apply(st.tf, [x[0] + y[0] + z[0], x[1] + y[1] + z[1]]));
    }
    const polar = splitTop(s, ':');
    if (polar.length === 2) {
      const ang = val(polar[0]).v * DEG;
      const rs = polar[1].split(/\s+and\s+/);
      const r1 = val(rs[0]);
      const r2 = rs[1] ? val(rs[1]) : r1;
      const ex = r1.unit ? [r1.v, 0] : [r1.v * st.ux[0], r1.v * st.ux[1]];
      const ey = r2.unit ? [0, r2.v] : [r2.v * st.uy[0], r2.v * st.uy[1]];
      const c = Math.cos(ang); const sn = Math.sin(ang);
      return withShift(apply(st.tf, [ex[0] * c + ey[0] * sn, ex[1] * c + ey[1] * sn]));
    }
    // a name, maybe with an anchor
    let name = s;
    let anchor = null;
    if (this.names[name] === undefined && this.coords[name] === undefined) {
      const dot = s.lastIndexOf('.');
      if (dot > 0) { name = s.slice(0, dot).trim(); anchor = s.slice(dot + 1).trim(); }
    }
    if (this.coords[name] !== undefined) return withShift(this.coords[name]);
    if (this.names[name] !== undefined) {
      if (noRef) return withShift(this.center(this.names[name]));
      const r = { n: this.names[name] };
      if (anchor && anchor !== 'center') r.a = anchor;
      return withShift(r);
    }
    throw new Error('unknown coordinate (' + s + ')');
  };

  /** ($(a)!0.5!(b)$), ($(a)+(1,0)$), ($2*(a)-(b)$) */
  TikzParser.prototype.calc = function (s, st) {
    const pt = (txt) => this.toXY(this.coordinate(txt, st, true));
    s = s.trim();
    let acc = [0, 0];
    let i = 0;
    let sign = 1;
    while (i < s.length) {
      i = skipWs(s, i);
      if (s[i] === '+') { sign = 1; i++; continue; }
      if (s[i] === '-') { sign = -1; i++; continue; }
      let factor = 1;
      const f = /^([\d.]+|\{[^}]*\})\s*\*\s*/.exec(s.slice(i));
      if (f) { factor = evaluate(unbrace(f[1])).v; i += f[0].length; }
      if (s[i] !== '(') break;
      const e = matchGroup(s, i);
      let p = pt(s.slice(i + 1, e - 1));
      i = skipWs(s, e);
      while (s[i] === '!') {
        const e2 = s.indexOf('!', i + 1);
        const t = s.slice(i + 1, e2).trim();
        const j = skipWs(s, e2 + 1);
        const e3 = matchGroup(s, j);
        const q = pt(s.slice(j + 1, e3 - 1));
        const m = /^([^:]*?)\s*(?::(.*))?$/.exec(t);
        if (m[2] !== undefined) {
          // (a)!len!angle:(b) is rare; take the plain partway form
          const tt = evaluate(m[1] || '0').v;
          p = [p[0] + (q[0] - p[0]) * tt, p[1] + (q[1] - p[1]) * tt];
        } else {
          const r = evaluate(m[1]);
          if (r.unit) {
            const d = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
            p = [p[0] + ((q[0] - p[0]) * r.v) / d, p[1] + ((q[1] - p[1]) * r.v) / d];
          } else p = [p[0] + (q[0] - p[0]) * r.v, p[1] + (q[1] - p[1]) * r.v];
        }
        i = skipWs(s, e3);
      }
      acc = [acc[0] + sign * factor * p[0], acc[1] + sign * factor * p[1]];
      sign = 1;
    }
    return acc;
  };

  /** Numeric position of a point or node reference (its centre or anchor, estimated). */
  TikzParser.prototype.toXY = function (p) {
    if (Array.isArray(p)) return p;
    const c = this.center(p.n);
    let x = c[0]; let y = c[1];
    if (p.a) {
      const ang = COMPASS[p.a] !== undefined ? COMPASS[p.a] : parseFloat(p.a);
      if (!isNaN(ang)) {
        const n = this.nodes[p.n];
        const est = n.est || [0.3, 0.2];
        x += Math.cos(ang * DEG) * est[0];
        y += Math.sin(ang * DEG) * est[1];
      }
    }
    return [x + (p.dx || 0), y + (p.dy || 0)];
  };

  TikzParser.prototype.center = function (k) {
    const n = this.nodes[k];
    return n && n.at ? n.at : n && n.pos ? n.pos : [0, 0];
  };

  // --- statements -------------------------------------------------------------

  TikzParser.prototype.run = function (body, st) {
    let i = 0;
    let s = body;
    while (i < s.length) {
      if (--this.budget < 0) { this.partial = true; return; }
      i = skipWs(s, i);
      if (i >= s.length) break;
      const c = s[i];
      if (c === ';') { i++; continue; }
      if (c === '{') {
        const e = matchGroup(s, i);
        this.run(s.slice(i + 1, e - 1), cloneState(st));
        i = e;
        continue;
      }
      if (c !== '\\') { i++; continue; }
      const m = /^\\([A-Za-z]+)\s*/.exec(s.slice(i));
      if (!m) { i += 2; continue; }
      const cmd = m[1];
      let j = i + m[0].length;
      if (cmd === 'begin') {
        const env = /^\{([^}]*)\}/.exec(s.slice(j));
        if (!env) { i = j; continue; }
        const name = env[1];
        const e = findEnd(s, j + env[0].length, name);
        let inner = s.slice(j + env[0].length, e.contentEnd);
        const t = cloneState(st);
        if (name === 'scope' || name === 'pgfonlayer' || /^(?:tiny|scriptsize|footnotesize|small|normalsize|large|Large|LARGE|huge|Huge|center)$/.test(name)) {
          let k2 = skipWs(inner, 0);
          if (inner[k2] === '[' && name === 'scope') {
            const oe = matchGroup(inner, k2);
            this.pathOptions(t, inner.slice(k2 + 1, oe - 1));
            // tree settings (grow=, level distance=, level N/.style) for trees in the scope
            t.treeOpts = [st.treeOpts, inner.slice(k2 + 1, oe - 1)].filter(Boolean).join(',');
            t.every.node = t.every.node.concat(t.nodeOpts);
            inner = inner.slice(oe);
          } else if (name === 'pgfonlayer') {
            inner = inner.replace(/^\s*\{[^}]*\}/, '');
          }
          this.run(inner, t);
        } else this.partial = true;
        i = e.end;
        continue;
      }
      // \ifnum a<b … \else … \fi, \ifdim, \ifx, \iftrue, \iffalse, \ifthenelse{…}{…}{…} (in a \foreach
      // body, with numbers from \pgfmathtruncatemacro): the branch the test picks
      if (CONDITIONALS.has(cmd)) {
        const branch = cmd === 'ifthenelse' ? this.ifthenelse(s, j) : this.conditional(cmd, s, j);
        if (!branch) { this.partial = true; i = j; continue; }
        if (--this.budget < 0) { this.partial = true; return; }
        this.run(branch.text, st);
        i = branch.end;
        continue;
      }
      // a macro the picture defined, used as a statement (\def\branches#1{\draw[#1] …;} … \branches{red})
      const mac = !STATEMENTS.has(cmd) && this.macro(cmd);
      if (mac) {
        const c = callMacro(mac, s, j);
        if (--this.budget < 0) { this.partial = true; return; }
        // the start of a statement that the text after it finishes (\def\dom{\node[big]} then
        // \dom (a) {A};): written out in place, as TeX would
        // (also through another such macro: \def\alias{\base}, written out until the statement shows)
        const head = /^\s*\\([A-Za-z]+)/.exec(c.text);
        const alias = head && !STATEMENTS.has(head[1]) && this.macro(head[1]) && !/;\s*$/.test(c.text);
        if (alias || (/^\s*\\(?:draw|fill|filldraw|path|node|coordinate|clip|shade|shadedraw)(?![A-Za-z])(?:[^;{}]|\{[^{}]*\})*$/.test(c.text) && !/;\s*$/.test(c.text))) {
          s = s.slice(0, i) + c.text + ' ' + s.slice(c.end);
          continue;
        }
        this.run(c.text, st);
        i = c.end;
        continue;
      }
      if (NO_SEMI.has(cmd)) {
        // not ended by ';'
        this.skipTo = j;
        try { this.statement(cmd, '', st, s, j); } catch (err) { this.partial = true; }
        i = Math.max(this.skipTo, j);
        continue;
      }
      // the rest of the statement, up to ';' at top level; a path's conditionals are decided first,
      // one after another, since a branch may hold the ';' (\draw (0,0) \ifnum\n=1 -- (1,0); \else -- (2,0); \fi)
      let end = statementEnd(s, j);
      if (/^(?:draw|fill|filldraw|path|shade|shadedraw|clip)$/.test(cmd)) {
        for (let guard = 0; guard < 50; guard++) {
          // (not past a \foreach with an unbraced body: its tests wait for the loop's values;
          // a braced body's tests are inside braces, which the scan skips)
          const c = topConditional(s, j, unbracedForeach(s, j, end));
          if (!c) break;
          const from = c.at + c.cmd.length + 1;
          const branch = c.cmd === 'ifthenelse' ? this.ifthenelse(s, from) : this.conditional(c.cmd, s, from);
          if (!branch) break;
          s = s.slice(0, c.at) + ' ' + branch.text + ' ' + s.slice(branch.end);
          end = statementEnd(s, j);
        }
      }
      const stmt = s.slice(j, end);
      i = end + 1;
      try {
        this.statement(cmd, stmt, st, s, j);
      } catch (err) {
        this.partial = true;
      }
    }
  };

  const NO_SEMI = new Set(['foreach', 'def', 'tikzstyle', 'pgfmathparse', 'pgfmathsetmacro', 'pgfmathtruncatemacro', 'tikzset', 'newcommand', 'renewcommand',
    'usetikzlibrary', 'pgfsetlinewidth', 'pgfdeclarelayer', 'pgfsetlayers', 'small', 'footnotesize', 'scriptsize', 'tiny', 'large',
    'normalsize', 'centering', 'noindent', 'definecolor', 'colorlet', 'put', 'setlength']);

  const CONDITIONALS = new Set(['ifnum', 'ifodd', 'ifdim', 'ifx', 'iftrue', 'iffalse', 'ifthenelse']);

  const STATEMENTS = new Set(['draw', 'fill', 'filldraw', 'shade', 'shadedraw', 'path', 'useasboundingbox', 'clip', 'node', 'coordinate', 'tikzstyle', 'begin', 'end']);

  function cloneState(st) {
    return Object.assign({}, st, { every: { node: st.every.node.slice(), label: st.every.label.slice() } });
  }

  function findEnd(s, from, name) {
    const re = /\\(begin|end)\s*\{([^}]*)\}/g;
    re.lastIndex = from;
    let depth = 1;
    let m;
    while ((m = re.exec(s))) {
      if (m[2] !== name) continue;
      if (m[1] === 'begin') depth++;
      else if (--depth === 0) return { contentEnd: m.index, end: m.index + m[0].length };
    }
    return { contentEnd: s.length, end: s.length };
  }

  function statementEnd(s, i) {
    let depth = 0;
    for (; i < s.length; i++) {
      const c = s[i];
      if (c === '\\') { i++; continue; }
      if (c === '{' || c === '[') depth++;
      else if (c === '}' || c === ']') depth--;
      else if (c === ';' && depth <= 0) return i;
    }
    return s.length;
  }

  /**
   * \shade without colours of its own: TikZ's default shading, gray to white
   * from top to bottom (its colour options, left color= and the rest, are read
   * with the path's options).
   */
  function shadeAsFill(stmt) {
    const k = skipWs(stmt, 0);
    const opts = stmt[k] === '[' ? stmt.slice(k + 1, matchGroup(stmt, k) - 1) : '';
    if (/(?:^|,)\s*(?:ball|inner|outer|left|right|top|bottom|middle)\s+color\s*=/.test(opts)) return stmt;
    return '[top color=gray,bottom color=white]' + stmt;
  }

  /**
   * \foreach inside a path (\draw (0,0) \foreach \x in {1,2,3} { -- (\x,\x) };): written out as
   * the path operations it stands for, one copy of its body per item, as TikZ does.
   * The body may be in braces or run to the end of the path; [count=\i] is kept.
   */
  TikzParser.prototype.pathForeach = function (stmt) {
    for (let guard = 0; guard < 20; guard++) {
      let at = -1;
      let depth = 0;
      for (let k = 0; k < stmt.length; k++) {
        const c = stmt[k];
        if (c === '\\') {
          if (depth === 0 && /^\\foreach(?![A-Za-z])/.test(stmt.slice(k, k + 9))) { at = k; break; }
          k++;
        } else if (c === '{') depth++;
        else if (c === '}') depth--;
      }
      if (at < 0) return stmt;
      let i = skipWs(stmt, at + 8);
      const vars = /^(\\[A-Za-z]+(?:\s*\/\s*\\[A-Za-z]+)*)\s*/.exec(stmt.slice(i));
      if (!vars) return null;
      const names = vars[1].split('/').map((v) => v.trim().slice(1));
      i += vars[0].length;
      let count = null;
      let from = 1;
      if (stmt[i] === '[') {
        const e = matchGroup(stmt, i);
        for (const o of splitTop(stmt.slice(i + 1, e - 1), ',')) {
          const [k, v] = keyVal(o);
          if (k === 'count') {
            // count=\i or count=\i from 5; a start not written as a number is left to TikZ
            const c = /^\s*\\([A-Za-z]+)\s*(?:from\s*(-?\d+)\s*)?$/.exec(v || '');
            if (!c) return null;
            count = c[1];
            if (c[2] !== undefined) from = +c[2];
          }
          else return null; // other options (evaluate=, remember=) are left to TikZ
        }
        i = skipWs(stmt, e);
      }
      const inKw = /^in\s*/.exec(stmt.slice(i));
      if (!inKw || stmt[i + inKw[0].length] !== '{') return null;
      i += inKw[0].length;
      const le = matchGroup(stmt, i);
      const items = expandList(this.subst(stmt.slice(i + 1, le - 1)));
      // (each pass of TikZ's loop is a group: a transformation in it, [xshift=1cm], ends with it,
      // which copies written one after another would not show)
      i = skipWs(stmt, le);
      let body;
      let end;
      if (stmt[i] === '{') { end = matchGroup(stmt, i); body = stmt.slice(i + 1, end - 1); } else { body = stmt.slice(i); end = stmt.length; }
      if (/\[[^\]]*\b(?:[xy]?shift|rotate|scale|[xy]scale|shift only|transform|cm|[xy]slant|turn)\b/.test(body.replace(/\bnode\s*\[[^\]]*\]|\bcoordinate\s*\[[^\]]*\]/g, ''))) return null;
      const copies = items.map((item, idx) => {
        const vals = splitTop(item, '/');
        const subs = names.map((n, k) => [n, (vals[k] !== undefined ? vals[k] : vals[vals.length - 1]).trim()]);
        if (count) subs.push([count, String(idx + from)]);
        subs.sort((a, c) => c[0].length - a[0].length);
        let b = body;
        for (const [n, v] of subs) b = b.replace(new RegExp('\\\\' + n + '(?![A-Za-z])', 'g'), () => v);
        return b;
      });
      stmt = stmt.slice(0, at) + ' ' + copies.join(' ') + ' ' + stmt.slice(end);
    }
    return null;
  };

  TikzParser.prototype.statement = function (cmd, stmt, st, whole, at) {
    if (/^(?:draw|fill|filldraw|path|shade|shadedraw|clip)$/.test(cmd) && /\\foreach(?![A-Za-z])/.test(stmt)) {
      const written = this.pathForeach(stmt);
      if (written === null) { this.partial = true; return undefined; }
      stmt = written;
    }
    // \ifnum … \fi between path operations (often from a \foreach in the path)
    if (/^(?:draw|fill|filldraw|path|shade|shadedraw|clip)$/.test(cmd) && /\\if(?:num|odd|dim|x|true|false|thenelse)(?![A-Za-z])/.test(stmt)) {
      const written = this.pathConditionals(stmt);
      if (written === null) { this.partial = true; return undefined; }
      stmt = written;
    }
    // a tree (\node {a} child {node {b}} …): drawn as the nodes and edges it places
    if (/^(?:node|path|draw)$/.test(cmd) && /\bchild\s*[[{]/.test(stmt)) {
      const t = this.tree(cmd === 'node' ? 'node ' + stmt : stmt, cmd === 'draw', st.treeOpts);
      if (t !== null) return this.run(t, st);
      // a tree not read here: the path up to its first child, as before
      this.partial = true;
    }
    switch (cmd) {
      case 'draw': return this.path(stmt, st, { draw: true });
      case 'fill': return this.path(stmt, st, { fill: true });
      case 'filldraw': return this.path(stmt, st, { draw: true, fill: true });
      // a shading (\shade[ball color=red] (0,0) circle (1);) is filled with a gradient
      case 'shade': return this.path(shadeAsFill(stmt), st, { fill: true });
      case 'shadedraw': return this.path(shadeAsFill(stmt), st, { draw: true, fill: true });
      case 'path': case 'useasboundingbox': return this.path(stmt, st, {});
      case 'clip': {
        // later paths in this scope are cut to this region (nested clips intersect)
        const before = this.paths.length;
        this.path(stmt, st, {});
        const added = this.paths.splice(before);
        if (added.length) {
          this.clips.push({ segs: added[0].segs, parent: st.clip });
          st.clip = this.clips.length - 1;
        }
        return undefined;
      }
      case 'node': return this.path('node ' + stmt, st, {});
      case 'matrix': return this.matrix(stmt, st);
      case 'coordinate': return this.path('coordinate ' + stmt, st, {});
      case 'foreach': return this.foreach(whole, at, st);
      case 'pgfmathparse': {
        // \pgfmathparse{…}: the value is \pgfmathresult
        const k = skipWs(whole, at);
        if (whole[k] !== '{') { this.skipTo = k; this.partial = true; return undefined; }
        const e = matchGroup(whole, k);
        let val;
        try { val = String(round(evaluate(this.subst(whole.slice(k + 1, e - 1))).v)); } catch (err) { this.partial = true; }
        if (val !== undefined) (this.macros = this.macros || []).push(['pgfmathresult', val, 0]);
        this.skipTo = e;
        return undefined;
      }
      case 'def': case 'pgfmathsetmacro': case 'pgfmathtruncatemacro': case 'newcommand': case 'renewcommand':
        return this.define(cmd, whole, at);
      case 'tikzset': {
        const e = matchGroup(whole, skipWs(whole, at));
        this.expand(whole.slice(skipWs(whole, at) + 1, e - 1));
        this.skipTo = e;
        return undefined;
      }
      case 'tikzstyle': {
        // \tikzstyle{name}=[opts], which needs no ';' after it (one may follow)
        let k = skipWs(whole, at);
        if (whole[k] !== '{') { this.skipTo = statementEnd(whole, at) + 1; return undefined; }
        const ne = matchGroup(whole, k);
        const name = whole.slice(k + 1, ne - 1).trim();
        const eq = /^\s*\+?=\s*/.exec(whole.slice(ne));
        k = ne + (eq ? eq[0].length : 0);
        if (whole[k] !== '[') { this.skipTo = statementEnd(whole, at) + 1; return undefined; }
        const oe = matchGroup(whole, k);
        this.styles[name] = whole.slice(k + 1, oe - 1);
        const semi = skipWs(whole, oe);
        this.skipTo = whole[semi] === ';' ? semi + 1 : oe;
        return undefined;
      }
      case 'usetikzlibrary': case 'pgfsetlinewidth': case 'pgfdeclarelayer': case 'pgfsetlayers': {
        const k = skipWs(whole, at);
        this.skipTo = whole[k] === '{' ? matchGroup(whole, k) : k;
        return undefined;
      }
      // LaTeX's picture commands inside a TikZ picture: \setlength{\unitlength}{…} and
      // \put(x,y){text}, the text's lower left corner at (x, y) units
      case 'setlength': {
        const m = /^\s*\{?\s*\\unitlength\s*\}?\s*\{\s*([+-]?(?:\d+\.?\d*|\.\d+))\s*(cm|mm|pt|in|bp|em|ex)\s*\}/.exec(whole.slice(at));
        if (!m) { this.partial = true; return undefined; }
        const CM = { cm: 1, mm: 0.1, pt: 1 / 28.45, in: 2.54, bp: 1 / 28.35, em: 0.35, ex: 0.15 };
        st.unitlength = parseFloat(m[1]) * CM[m[2]];
        this.skipTo = at + m[0].length;
        return undefined;
      }
      case 'put': {
        const m = /^\s*\(\s*([+-]?(?:\d+\.?\d*|\.\d+))\s*,\s*([+-]?(?:\d+\.?\d*|\.\d+))\s*\)\s*/.exec(whole.slice(at));
        const k = m ? at + m[0].length : -1;
        if (!m || whole[k] !== '{') { this.partial = true; return undefined; }
        const e = matchGroup(whole, k);
        // picture drawing commands in the \put aren't text: not drawn, and said so
        if (/\\(?:circle|line|vector|oval|qbezier|bezier|multiput|framebox|dashbox|makebox|thicklines|thinlines)(?![A-Za-z])/.test(whole.slice(k, e))) { this.partial = true; this.skipTo = e; return undefined; }
        const u = st.unitlength || 1 / 28.45;
        const flat = cloneState(st);
        flat.tf = [1, 0, 0, 1, 0, 0];
        this.run(`\\node[anchor=south west,inner sep=0pt] at (${(parseFloat(m[1]) * u).toFixed(4)}cm,${(parseFloat(m[2]) * u).toFixed(4)}cm) {${whole.slice(k + 1, e - 1)}};`, flat);
        this.skipTo = /^\s*;/.test(whole.slice(e)) ? whole.indexOf(';', e) + 1 : e;
        return undefined;
      }
      // colours defined inside the picture (as GeoGebra's export does)
      case 'definecolor': case 'colorlet': {
        let k = skipWs(whole, at);
        if (whole[k] === '[') k = skipWs(whole, matchGroup(whole, k));
        const args = [];
        while (args.length < (cmd === 'colorlet' ? 2 : 3) && whole[k] === '{') {
          const e = matchGroup(whole, k);
          args.push(whole.slice(k + 1, e - 1).trim());
          k = skipWs(whole, e);
        }
        if (cmd === 'colorlet' && args.length === 2) this.defineColor(args[0], 'alias', args[1]);
        else if (args.length === 3) this.defineColor(args[0], args[1], args[2]);
        this.skipTo = k;
        return undefined;
      }
      case 'small': case 'footnotesize': case 'scriptsize': case 'tiny':
      case 'large': case 'normalsize': case 'centering': case 'noindent':
        return undefined;
      default:
        this.partial = true;
        return undefined;
    }
  };

  /** \def\r{2}, \pgfmathsetmacro{\r}{2*3}, \newcommand{\r}{2}: substitute textually in what follows. */
  TikzParser.prototype.define = function (cmd, whole, at) {
    let i = skipWs(whole, at);
    let name;
    if (whole[i] === '{') {
      const e = matchGroup(whole, i);
      name = whole.slice(i + 1, e - 1).trim();
      i = skipWs(whole, e);
    } else {
      const m = /^\\[A-Za-z]+/.exec(whole.slice(i));
      if (!m) { this.skipTo = i + 1; return; }
      name = m[0];
      i = skipWs(whole, i + m[0].length);
    }
    // arguments: \newcommand{\f}[2]{…} or \def\f#1#2{…} (a [ after \def's name is a delimiter)
    let nargs = 0;
    if (whole[i] === '[' && !/^[gex]?def$/.test(cmd)) {
      const oe = matchGroup(whole, i);
      nargs = parseInt(whole.slice(i + 1, oe - 1), 10) || 0;
      i = skipWs(whole, oe);
      if (whole[i] === '[') i = skipWs(whole, matchGroup(whole, i)); // default for #1: ignored
    }
    const params = /^(?:#\d)+/.exec(whole.slice(i));
    let delims = null;
    if (params) { nargs = params[0].length / 2; i = skipWs(whole, i + params[0].length); }
    if (whole[i] !== '{' && (cmd === 'def' || cmd === 'gdef' || cmd === 'edef' || cmd === 'xdef')) {
      // parameter text with delimiters, as in \def\loc#1 (#2,#3){…} or \def\pic[#1,#2]{…}
      let k = params ? at + whole.slice(at).indexOf(params[0]) : i;
      const from = k;
      while (k < whole.length && whole[k] !== '{') k += whole[k] === '\\' ? 2 : 1;
      const parts = whole.slice(from, k).split(/#[1-9]/);
      // a space in a delimiter counts (\def\f[#1 #2]: #1 ends at the space), runs of them as one;
      // the spaces after the name do not, nor those trailing a written delimiter before the body
      const last = parts.length - 1;
      if (parts.length > 1) {
        nargs = last;
        delims = parts.map((x, n) => {
          const d = n === 0 ? x.trim() : x.replace(/\s+/g, ' ');
          return n === last && d.trim() ? d.replace(/ $/, '') : d;
        });
        i = k;
      }
    }
    if (whole[i] !== '{') { this.skipTo = i; return; }
    const e = matchGroup(whole, i);
    let val = whole.slice(i + 1, e - 1);
    if (cmd.startsWith('pgfmath')) {
      try { val = String(round(evaluate(this.subst(val)).v)); } catch (err) { /* keep text */ }
      if (cmd === 'pgfmathtruncatemacro') val = String(Math.trunc(parseFloat(val)));
    }
    this.macros = this.macros || [];
    this.macros.push(delims && delims.some(Boolean) ? [name.replace(/^\\/, ''), val, nargs, delims] : [name.replace(/^\\/, ''), val, nargs]);
    this.skipTo = e;
  };

  // --- conditionals: \ifnum, \ifdim, \ifx, \ifthenelse ------------------------

  /**
   * A TeX conditional starting after its \if… at i: \ifnum<a><rel><b>, \ifodd<a>, \ifdim<a><rel><b>
   * (lengths), \ifx<token><token>, \iftrue, \iffalse, each with an optional \else, up to its \fi.
   * Numbers may come from macros (\pgfmathtruncatemacro, \foreach variables) or \numexpr … \relax.
   * { text: the branch the test picks, end: after the \fi }, or null if the test can't be worked out.
   */
  TikzParser.prototype.conditional = function (cmd, s, i) {
    const value = (text, dim) => {
      let v;
      try { v = evaluate(this.subst(text)).v; } catch (err) { return null; }
      return typeof v === 'number' && isFinite(v) ? (dim ? v : Math.trunc(v)) : null;
    };
    const operand = (at, dim) => {
      at = skipWs(s, at);
      // \numexpr 2*\i+1\relax, worked out with TeX's integer arithmetic (\dimexpr is left to TeX)
      const ex = !dim && /^\\numexpr(?![A-Za-z])([\s\S]*?)(?:\\relax(?![A-Za-z])|(?=[<=>]|\\(?:else|fi)(?![A-Za-z])))/.exec(s.slice(at));
      const m = ex || (dim
        ? /^(?:\\[A-Za-z]+|[+-]?\s*(?:\d+(?:\.\d*)?|\.\d+))(?:\s*(?:pt|cm|mm|in|bp|em|ex|pc|sp|dd)(?![A-Za-z]))?/.exec(s.slice(at))
        : /^(?:\\[A-Za-z]+|[+-]?\s*\d+(?:\.\d+)?|#\d)/.exec(s.slice(at)));
      if (!m || /^\\dimexpr(?![A-Za-z])/.test(s.slice(at))) return null;
      const v = ex ? numexpr(this.subst(ex[1])) : value(m[0], dim);
      if (v === null) return null;
      let end = at + m[0].length;
      if (s[end] === ' ') end++;
      return { v, end };
    };
    let k = i;
    let truth;
    if (cmd === 'iftrue' || cmd === 'iffalse') truth = cmd === 'iftrue';
    else if (cmd === 'ifx') {
      // two tokens, equal when both are the same character or macros with the same meaning
      const token = (at) => {
        at = skipWs(s, at);
        const m = /^\\([A-Za-z]+|.)|^([^\\\s{}])/.exec(s.slice(at));
        if (!m) return null;
        const end = at + m[0].length;
        if (m[2] !== undefined) return { v: 'c' + m[2], end };
        if (m[1] === 'empty') return { v: JSON.stringify([0, null, '']), end };
        if (m[1] === 'relax') return { v: 'relax', end };
        const mac = this.macro(m[1]) || this.textMacro(m[1]);
        // (the parameter text counts too: \def\a#1x{#1} is not \def\b#1y{#1})
        return mac ? { v: JSON.stringify([mac[2] || 0, mac[3] || null, mac[1]]), end } : null;
      };
      const a = token(k);
      const b = a && token(a.end);
      if (!b) return null;
      truth = a.v === b.v;
      k = b.end;
    } else {
      const dim = cmd === 'ifdim';
      const a = operand(k, dim);
      if (!a) return null;
      k = a.end;
      if (cmd === 'ifodd') truth = a.v % 2 !== 0;
      else {
        k = skipWs(s, k);
        const rel = s[k];
        if (!/[<=>]/.test(rel || '')) return null;
        const b = operand(k + 1, dim);
        if (!b) return null;
        const eps = dim ? 1e-9 : 0;
        truth = rel === '<' ? a.v < b.v - eps : rel === '>' ? a.v > b.v + eps : Math.abs(a.v - b.v) <= eps;
        k = b.end;
      }
    }
    // the usual \relax that ends a number is a no-op, not a statement of the branch
    const relax = /^\s*\\relax(?![A-Za-z])/.exec(s.slice(k));
    if (relax) k += relax[0].length;
    // only TeX's own conditionals nest (\iff in a node label is an arrow, not an \if)
    const re = /\\(if(?:num|odd|dim|x|case|cat|true|false|defined|csname|vmode|hmode|mmode|inner|void|hbox|vbox|eof)?|else|fi)(?![A-Za-z])/g;
    re.lastIndex = k;
    let depth = 0;
    let elseAt = null;
    let m;
    while ((m = re.exec(s))) {
      if (m[1] === 'fi') {
        if (depth-- === 0) {
          const yes = s.slice(k, elseAt ? elseAt.start : m.index);
          const no = elseAt ? s.slice(elseAt.end, m.index) : '';
          return { text: truth ? yes : no, end: m.index + m[0].length };
        }
      } else if (m[1] === 'else') {
        if (depth === 0) elseAt = { start: m.index, end: m.index + m[0].length };
      } else depth++;
    }
    return null;
  };

  /**
   * \ifthenelse{test}{yes}{no} (ifthen package) starting after the \ifthenelse at i:
   * { text, end }, or null if the test can't be worked out. Tests: a<b, a=b, a>b (numbers),
   * \equal{x}{y}, \isodd{n}, joined by \AND, \OR, \NOT and \( … \).
   */
  TikzParser.prototype.ifthenelse = function (s, i) {
    const groups = [];
    let k = i;
    for (let n = 0; n < 3; n++) {
      k = skipWs(s, k);
      if (s[k] !== '{') return null;
      const e = matchGroup(s, k);
      groups.push(s.slice(k + 1, e - 1));
      k = e;
    }
    const truth = this.ifthenTest(groups[0]);
    if (truth === null) return null;
    return { text: truth ? groups[1] : groups[2], end: k };
  };

  /** A macro the document defined, whatever its body holds, as [name, body, nargs, delims?], or undefined. */
  TikzParser.prototype.textMacro = function (name) {
    const d = this.cb.macros && Object.prototype.hasOwnProperty.call(this.cb.macros, name) ? this.cb.macros[name] : null;
    if (!d || typeof d.body !== 'string') return undefined;
    return d.delims ? [name, d.body, d.nargs || 0, d.delims] : [name, d.body, d.nargs || 0];
  };

  /** A test's text with the picture's macros and the document's argument-free ones written out. */
  TikzParser.prototype.testText = function (text) {
    let t = this.subst(text);
    for (let guard = 0; guard < 50; guard++) {
      let changed = false;
      // (the picture's own macros first, also those a document macro wrote out)
      const u = this.subst(t);
      if (u !== t) { t = u; changed = true; }
      t = t.replace(/\\([A-Za-z]+) ?/g, (all, name) => {
        const mac = this.textMacro(name);
        if (!mac || mac[2] || mac[3]) return all;
        changed = true;
        return mac[1];
      });
      if (!changed) break;
      // (a macro that copies itself grows the text without end: the test is left undecided)
      if (t.length > 20000) return null;
    }
    return t;
  };

  /** The truth of an \ifthenelse test, or null. */
  TikzParser.prototype.ifthenTest = function (test) {
    const src = this.testText(test);
    if (src === null) return null;
    let i = 0;
    const ws = () => { while (i < src.length && /\s/.test(src[i])) i++; };
    const word = (w) => { ws(); const m = new RegExp('^\\\\' + w + '(?![A-Za-z])').exec(src.slice(i)); if (m) i += m[0].length; return !!m; };
    const group = () => { ws(); if (src[i] !== '{') throw new Error('group'); const e = matchGroup(src, i); const g = src.slice(i + 1, e - 1); i = e; return g; };
    const num = (t) => { const v = evaluate(t).v; if (typeof v !== 'number' || !isFinite(v)) throw new Error('number'); return v; };
    const atom = () => {
      if (word('NOT')) return !atom();
      if (word('\\(')) { const v = or(); if (!word('\\)')) throw new Error(')'); return v; }
      if (word('equal')) { const a = group(); const b = group(); return a === b; }
      if (word('isodd')) return Math.trunc(num(group())) % 2 !== 0;
      if (word('lengthtest')) { const g = group(); const m = /^([^<=>]+)([<=>])([^<=>]+)$/.exec(g); if (!m) throw new Error('test'); return rel(num(m[1]), m[2], num(m[3])); }
      ws();
      // a <rel> b, read one token at a time up to the relation, then up to \AND, \OR, \) or the end
      const stop = (k) => /^\\(?:AND|OR|\))(?![A-Za-z])/.test(src.slice(k));
      let k = i;
      while (k < src.length && !/[<=>]/.test(src[k])) {
        if (stop(k)) throw new Error('test');
        k += src[k] === '\\' ? 2 : 1;
      }
      if (k >= src.length) throw new Error('test');
      const left = src.slice(i, k);
      const r = src[k];
      let e = k + 1;
      while (e < src.length && !stop(e)) {
        if (/[<=>]/.test(src[e])) throw new Error('test');
        e += src[e] === '\\' ? 2 : 1;
      }
      const right = src.slice(k + 1, e);
      i = e;
      return rel(num(left), r, num(right));
    };
    const rel = (a, r, b) => (r === '<' ? a < b : r === '>' ? a > b : Math.abs(a - b) < 1e-9);
    // \AND and \OR have the same precedence and go left to right, as in ifthen
    const or = () => {
      let v = atom();
      for (;;) {
        if (word('AND')) { const w = atom(); v = v && w; } else if (word('OR')) { const w = atom(); v = v || w; } else return v;
      }
    };
    try {
      const v = or();
      ws();
      return i >= src.length ? v : null;
    } catch (err) { return null; }
  };

  /**
   * The conditionals at the top level of a path (\draw (0,0) \foreach \i in {1,2,3} {\ifnum\i=2 -- (\i,1) \else -- (\i,0) \fi};)
   * written as the branches they pick; null when one can't be worked out. Node texts keep theirs.
   */
  TikzParser.prototype.pathConditionals = function (stmt) {
    for (let guard = 0; guard < 200; guard++) {
      let at = -1;
      let cmd = null;
      let depth = 0;
      for (let k = 0; k < stmt.length; k++) {
        const c = stmt[k];
        if (c === '\\') {
          const m = depth === 0 && /^\\(if(?:num|odd|dim|x|true|false)|ifthenelse)(?![A-Za-z])/.exec(stmt.slice(k));
          if (m) { at = k; cmd = m[1]; break; }
          k++;
        } else if (c === '{') depth++;
        else if (c === '}') depth--;
      }
      if (at < 0) return stmt;
      const from = at + cmd.length + 1;
      const branch = cmd === 'ifthenelse' ? this.ifthenelse(stmt, from) : this.conditional(cmd, stmt, from);
      if (!branch) return null;
      stmt = stmt.slice(0, at) + ' ' + branch.text + ' ' + stmt.slice(branch.end);
    }
    return null;
  };

  /** The macro called name, as [name, body, nargs], or undefined. */
  TikzParser.prototype.macro = function (name) {
    if (this.macros) for (let k = this.macros.length - 1; k >= 0; k--) if (this.macros[k][0] === name) return this.macros[k];
    return this.docMacro(name);
  };

  /**
   * A macro the document defined before the picture (\def\edge{(0,0) -- (1,1)}
   * outside the tikzpicture), as [name, body, nargs], when its body is TikZ:
   * path coordinates or drawing commands, or a number. Other document macros stay for KaTeX.
   */
  TikzParser.prototype.docMacro = function (name, depth = 0) {
    const d = this.cb.macros && Object.prototype.hasOwnProperty.call(this.cb.macros, name) ? this.cb.macros[name] : null;
    if (!d || typeof d.body !== 'string') return undefined;
    const b = d.body.trim();
    // a body that starts with another such macro (\def\scene{\loc a (0,0) \loc b (1,0)}) draws too
    const first = /^\\([A-Za-z]+)/.exec(b);
    // (one that draws: a number macro first, \def\lbl{\one Hello}, leaves it text)
    const drawsFirst = first && depth < 4 && first[1] !== name && !!this.docMacro(first[1], depth + 1);
    if (depth > 0 && !drawsFirst && !/^(\(|\\(draw|fill|filldraw|path|node|coordinate|foreach|clip)\b|\\begin\s*\{(?:scope|pgfonlayer)\})/.test(b)) return undefined;
    // a delimited macro (\def\loc#1 (#2,#3){\node (#1) at (#2,#3) {};}) is TikZ only when its body draws
    if (d.delims) return drawsFirst || /^(\(|\\(draw|fill|filldraw|path|node|coordinate|foreach|clip)\b|\\begin\s*\{(?:scope|pgfonlayer)\})/.test(b) ? [name, d.body, d.nargs || 0, d.delims] : undefined;
    if (drawsFirst) return [name, d.body, d.nargs || 0];
    // a number, perhaps with a unit (\def\r{1.5}, or a \tgparam's value), also counts
    if (!/^(\(|\\(draw|fill|filldraw|path|node|coordinate|foreach|clip)\b)/.test(b) && !/^[-+]?(\d+\.?\d*|\.\d+)\s*(cm|mm|pt|in|em|ex|bp)?$/.test(b)
      && !this.numericMacro(b, 0)) return undefined;
    return [name, d.body, d.nargs || 0];
  };

  /**
   * Whether a document macro's body is arithmetic on numbers and other such
   * macros (\newcommand{\shift}{-2.5} \newcommand{\doubleshift}{2*\shift}),
   * which TikZ reads in a coordinate as the expression it is.
   */
  TikzParser.prototype.numericMacro = function (b, depth) {
    if (depth > 5 || !/^[-+*/^().\d\s\\A-Za-z]+$/.test(b) || !/[\d\\]/.test(b)) return false;
    let ok = true;
    const words = b.replace(/\\([A-Za-z]+)/g, (m, n) => {
      const d = this.cb.macros && Object.prototype.hasOwnProperty.call(this.cb.macros, n) ? this.cb.macros[n] : null;
      if (!d || d.delims || d.nargs || typeof d.body !== 'string') ok = false;
      else if (!/^[-+]?(\d+\.?\d*|\.\d+)$/.test(d.body.trim()) && !this.numericMacro(d.body.trim(), depth + 1)) ok = false;
      return ' ';
    });
    // what is left: numbers, operators and pgfmath functions
    return ok && words.replace(/[A-Za-z]+/g, (w) => (FUNCS[w] || w in CONSTS || RANDOM[w] ? ' ' : '#')).indexOf('#') < 0;
  };

  /** The body of macro mac called at text[i] (just after its name), with its arguments put in: { text, end }. */
  /**
   * Where delimiter d next stands in text from i, outside braces, as { at, len }, or null.
   * A space in it matches any run of spaces and line breaks, as one space token does in TeX.
   */
  function findDelim(text, d, i) {
    // (a delimiter ending in a command name matches that whole name: \foo, not \foobar)
    const re = new RegExp(d.split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+') + (/\\[A-Za-z]+$/.test(d) ? '(?![A-Za-z])' : ''), 'y');
    let depth = 0;
    for (let k = i; k < text.length; k++) {
      const c = text[k];
      if (depth === 0) {
        re.lastIndex = k;
        const m = re.exec(text);
        if (m) return { at: k, len: m[0].length };
      }
      // a command is one token: a delimiter does not start inside its name
      if (c === '\\') { k++; if (/[A-Za-z]/.test(text[k] || '')) while (/[A-Za-z]/.test(text[k + 1] || '')) k++; continue; }
      if (c === '{') depth++;
      else if (c === '}') { if (--depth < 0) return null; }
    }
    return null;
  }

  function callMacro(mac, text, i) {
    let body = mac[1];
    let j = i;
    const delims = mac[3];
    if (delims && delims[0]) {
      // the text before #1 (\def\pic[#1]{…}): there, or the macro takes nothing
      j = skipWs(text, j);
      const pre = findDelim(text, delims[0], j);
      if (pre && pre.at === j) j += pre.len;
    }
    for (let a = 1; a <= mac[2]; a++) {
      j = skipWs(text, j);
      let arg;
      const d = delims && delims[a];
      const found = d ? findDelim(text, d, j) : null;
      if (found) {
        // a delimited argument: up to its delimiter, one pair of braces around all of it taken off
        arg = text.slice(j, found.at).trim();
        if (arg[0] === '{' && matchGroup(arg, 0) === arg.length) arg = arg.slice(1, -1);
        j = found.at + found.len;
      } else if (text[j] === '{') { const e = matchGroup(text, j); arg = text.slice(j + 1, e - 1); j = e; }
      else if (text[j] === '\\') { const m = /^\\(?:[A-Za-z]+|.)/.exec(text.slice(j)); arg = m[0]; j += m[0].length; }
      else { arg = text[j] || ''; j++; }
      body = body.replace(new RegExp('#' + a, 'g'), () => arg);
    }
    return { text: body, end: j };
  }

  TikzParser.prototype.subst = function (text) {
    if (this.cb.macros) {
      // document macros holding coordinates or paths
      const re = /\\([A-Za-z]+)\s?/g;
      let m;
      let guard = 0;
      while ((m = re.exec(text)) && guard++ < 500) {
        if (this.macros && this.macros.some((x) => x[0] === m[1])) continue;
        const mac = this.docMacro(m[1]);
        if (!mac) continue;
        const c = callMacro(mac, text, m.index + m[0].length);
        text = text.slice(0, m.index) + c.text + text.slice(c.end);
        re.lastIndex = m.index;
      }
    }
    if (!this.macros) return text;
    for (let k = this.macros.length - 1; k >= 0; k--) {
      const mac = this.macros[k];
      const [n, v, nargs] = mac;
      const re = new RegExp('\\\\' + n + '(?![A-Za-z])\\s?', 'g');
      if (!nargs) { text = text.replace(re, () => v); continue; }
      let m;
      let guard = 0;
      while ((m = re.exec(text)) && guard++ < 200) {
        const c = callMacro(mac, text, m.index + m[0].length);
        text = text.slice(0, m.index) + c.text + text.slice(c.end);
        re.lastIndex = m.index + c.text.length;
      }
    }
    return text;
  };

  // --- matrices and \foreach -------------------------------------------------

  /**
   * \matrix (m) [matrix of math nodes, row sep=2em, column sep=3em] { A & B \\ C & D \\ };
   * the cells become nodes m-1-1, m-1-2, … on a grid (centred on the matrix's
   * position), which the paths that follow connect. A cell that is one
   * \node[opts] (name) {text}; is drawn there with its own name and options;
   * cells with other drawing commands are not drawn.
   */
  TikzParser.prototype.matrix = function (stmt, st) {
    let rest = stmt.trim();
    let name = null;
    let at = '(0,0)';
    const opts = [];
    for (let guard = 0; guard < 8; guard++) {
      let m;
      if ((m = /^\(([^()]*)\)\s*/.exec(rest))) { name = m[1].trim(); rest = rest.slice(m[0].length); continue; }
      if (rest[0] === '[') { const e = matchGroup(rest, 0); opts.push(...splitTop(rest.slice(1, e - 1), ',')); rest = rest.slice(e).trim(); continue; }
      if ((m = /^at\s*(\([^()]*\))\s*/.exec(rest))) { at = m[1]; rest = rest.slice(m[0].length); continue; }
      break;
    }
    if (rest[0] !== '{') { this.partial = true; return undefined; }
    const body = rest.slice(1, matchGroup(rest, 0) - 1);
    const CM = { cm: 1, mm: 0.1, pt: 1 / 28.45, em: 0.35, ex: 0.15, in: 2.54, bp: 1 / 28.35 };
    const len = (v, d) => {
      const m = /^\s*([+-]?(?:\d+\.?\d*|\.\d+))\s*(cm|mm|pt|em|ex|in|bp)?/.exec(v || '');
      return m ? parseFloat(m[1]) * (CM[m[2] || 'cm']) : d;
    };
    let math = false;
    let rowSep = 0;
    let colSep = 0;
    const nodeOpts = [];
    // draw= / fill= on the matrix: an outline (or background) around all its cells
    const frame = [];
    for (const o of opts) {
      const [k, v] = keyVal(o);
      if (k === 'matrix of math nodes') math = true;
      else if (k === 'matrix of nodes') math = false;
      else if (k === 'row sep') rowSep = len(v, 0);
      else if (k === 'column sep') colSep = len(v, 0);
      else if (k === 'nodes' || k === 'every node/.style') nodeOpts.push(unbrace(v || ''));
      else if (/^(?:anchor|ampersand replacement)$/.test(k)) continue;
      else if (k === 'draw' || k === 'fill') frame.push(o);
      else if (!/^(?:matrix|inner sep|outer sep)$/.test(k)) {
        nodeOpts.push(o);
        // line styles also apply to the matrix's own outline
        if (/^(?:thick|thin|very thick|ultra thick|semithick|dashed|dotted|densely dashed|densely dotted|loosely dashed|loosely dotted|rounded corners|line width)$/.test(k)) frame.push(o);
      }
    }
    const amp = opts.map((o) => keyVal(o)).find(([k]) => k === 'ampersand replacement');
    const cellSep = amp ? amp[1].trim() : '&';
    const rows = splitTop(body, '\\\\').map((r) => r.replace(/^\s*\[[^\]]*\]/, '')).filter((r, k, all) => r.trim() || k < all.length - 1);
    // a plain matrix's cells can each be one node, \node[opts] (name) {text}; drawn
    // at that cell with its own name and options
    const own = rows.map(() => []);
    const grid = rows.map((r, i) => (cellSep === '&' ? splitTop(r, '&') : r.split(cellSep)).map((c, j) => {
      c = c.trim();
      const m = /^\\node(?![A-Za-z])\s*/.exec(c);
      if (!m) return c;
      let k = m[0].length;
      const cell = { opts: [], name: null };
      for (let guard = 0; guard < 6; guard++) {
        if (c[k] === '[') { const e = matchGroup(c, k); cell.opts.push(c.slice(k + 1, e - 1)); k = skipWs(c, e); continue; }
        const n = /^\(([^()]*)\)\s*/.exec(c.slice(k));
        if (n) { cell.name = n[1].trim(); k += n[0].length; continue; }
        break;
      }
      if (c[k] !== '{') return c;
      const e = matchGroup(c, k);
      if (!/^\s*;?\s*$/.test(c.slice(e))) return c;
      own[i][j] = cell;
      return c.slice(k + 1, e - 1).trim();
    }));
    if (!grid.length || grid.some((r) => r.some((c) => /\\(?:node|draw|path|matrix)\b/.test(c)))) { this.partial = true; return undefined; }
    // column widths and row heights from the length of what is in them
    const cols = Math.max(...grid.map((r) => r.length));
    const width = (c) => Math.max(0.3, c.replace(/\\[A-Za-z]+|[{}^_$]/g, '').length * (math ? 0.2 : 0.18));
    const colW = Array.from({ length: cols }, (_, j) => Math.max(0.3, ...grid.map((r) => (r[j] ? width(r[j]) : 0))));
    const rowH = 0.5;
    const xs = [];
    let x = 0;
    for (let j = 0; j < cols; j++) { xs.push(x + colW[j] / 2); x += colW[j] + colSep + 0.25; }
    const total = x - colSep - 0.25;
    const height = grid.length * rowH + (grid.length - 1) * (rowSep + 0.2);
    // the cells keep their sizes and gaps whatever the picture's scale, as in TikZ:
    // laid out around the matrix's position without the picture's transformation
    const [cx, cy] = this.toXY(this.coordinate(at.slice(1, -1), st));
    const flat = cloneState(st);
    flat.tf = [1, 0, 0, 1, 0, 0];
    let text = '';
    if (frame.some((o) => /^\s*(?:draw|fill)\b/.test(o))) {
      const pad = 0.15;
      text += `\\path[${frame.join(',')}] (${(cx - total / 2 - pad).toFixed(3)}cm,${(cy - height / 2 - pad).toFixed(3)}cm) rectangle (${(cx + total / 2 + pad).toFixed(3)}cm,${(cy + height / 2 + pad).toFixed(3)}cm);\n`;
    }
    grid.forEach((row, i) => row.forEach((cell, j) => {
      const node = own[i][j];
      const id = node && node.name ? ` (${node.name})` : name ? ` (${name}-${i + 1}-${j + 1})` : '';
      const px = cx - total / 2 + xs[j];
      const py = cy + height / 2 - rowH / 2 - i * (rowH + rowSep + 0.2);
      // (matrix of math nodes puts every node in maths, a cell's own \node too)
      const label = cell ? (math && !(node && cell.includes('$')) ? `$${cell}$` : cell) : '';
      // the cell's own name and the matrix's (m-1-2) both name the node
      const alias = node && node.name && name ? [`alias=${name}-${i + 1}-${j + 1}`] : [];
      text += `\\node[${nodeOpts.concat(node ? node.opts : [], alias).join(',')}]${id} at (${px.toFixed(3)}cm,${py.toFixed(3)}cm) {${label}};\n`;
    }));
    this.run(text, flat);
    return undefined;
  };

  /** \foreach \x [count=\i] in {1,...,5} { body }  or  ... in {..} \draw ...; */
  TikzParser.prototype.foreach = function (whole, at, st) {
    let i = skipWs(whole, at);
    // the options may also come first: \foreach[count=\i] \x in …
    let lead = null;
    if (whole[i] === '[') {
      lead = [i, matchGroup(whole, i)];
      i = skipWs(whole, lead[1]);
    }
    const vars = /^(\\[A-Za-z]+(?:\s*\/\s*\\[A-Za-z]+)*)\s*/.exec(whole.slice(i));
    if (!vars) { this.skipTo = statementEnd(whole, i) + 1; this.partial = true; return; }
    const names = vars[1].split('/').map((v) => v.trim().slice(1));
    i += vars[0].length;
    let count = null;
    let evalVar = null;
    const assigns = []; // evaluate={\z=int(\a*\a);}: [name, expression]
    let remember = null; // remember=\x as \last (initially 5): [from, to, first value]
    for (const [from, e] of [lead, whole[i] === '[' ? [i, matchGroup(whole, i)] : null].filter(Boolean)) {
      for (const o of splitTop(whole.slice(from + 1, e - 1), ',')) {
        const [k, v] = keyVal(o);
        if (k === 'count') count = v.replace(/\s+from.*$/, '').trim().slice(1);
        if (k === 'evaluate') {
          const m = /^\\(\w+)\s+as\s+\\(\w+)\s+using\s+(.*)$/.exec(v || '');
          if (m) evalVar = m.slice(1);
          else for (const a of unbrace(v || '').split(';')) { const n = /^\s*\\(\w+)\s*=\s*([\s\S]+?)\s*$/.exec(a); if (n) assigns.push([n[1], n[2]]); }
        }
        if (k === 'remember') { const m = /^\\(\w+)\s+as\s+\\(\w+)\s*(?:\(\s*initially\s+([^()]*)\))?\s*$/.exec(v || ''); if (m) remember = [m[1], m[2], (m[3] || '').trim()]; }
      }
      if (from === i) i = skipWs(whole, e);
    }
    const inKw = /^in\s*/.exec(whole.slice(i));
    if (!inKw) { this.skipTo = statementEnd(whole, i) + 1; this.partial = true; return; }
    i += inKw[0].length;
    let listText;
    if (whole[i] === '{') {
      const e = matchGroup(whole, i);
      listText = whole.slice(i + 1, e - 1);
      i = skipWs(whole, e);
    } else {
      const m = /^\\[A-Za-z]+/.exec(whole.slice(i));
      listText = m ? this.subst(m[0]) : '';
      i = skipWs(whole, i + (m ? m[0].length : 0));
    }
    let body;
    let resume;
    if (whole[i] === '{') {
      const e = matchGroup(whole, i);
      body = whole.slice(i + 1, e - 1);
      resume = e;
    } else if (/^\\if(?:num|odd|dim|x|true|false)(?![A-Za-z])/.test(whole.slice(i)) && conditionalEnd(whole, i) > 0) {
      // \foreach \i in {1,2,3} \ifnum\i>1 \draw …; \fi: the conditional is the body
      resume = conditionalEnd(whole, i);
      body = whole.slice(i, resume);
    } else if (/^\\ifthenelse(?![A-Za-z])/.test(whole.slice(i)) && ifthenelseEnd(whole, i + 11) > 0) {
      // \foreach \i in {1,2} \ifthenelse{…}{…}{…}: the body ends with its third argument
      resume = ifthenelseEnd(whole, i + 11);
      body = whole.slice(i, resume);
    } else {
      const e = statementEnd(whole, i);
      body = whole.slice(i, e + 1);
      resume = e + 1;
    }
    const items = expandList(this.subst(listText));
    let previous = null;
    items.forEach((item, idx) => {
      const vals = splitTop(item, '/');
      let b = body;
      const subs = names.map((n, k) => [n, (vals[k] !== undefined ? vals[k] : vals[vals.length - 1]).trim()]);
      if (count) subs.push([count, String(idx + 1)]);
      if (evalVar) {
        try {
          const expr = evalVar[2].replace(new RegExp('\\\\' + evalVar[0] + '(?![A-Za-z])', 'g'), subs.find((x) => x[0] === evalVar[0])?.[1] || '0');
          subs.push([evalVar[1], String(round(evaluate(expr).v))]);
        } catch (e) { /* ignore */ }
      }
      const value = (n) => subs.find((x) => x[0] === n)?.[1];
      if (remember) subs.push([remember[1], idx ? previous : remember[2]]);
      for (const [n, expr] of assigns) {
        let e = expr;
        for (const [m, v] of subs.slice().sort((a, c) => c[0].length - a[0].length)) e = e.replace(new RegExp('\\\\' + m + '(?![A-Za-z])', 'g'), () => v);
        try {
          // evaluate={\x=2*\x} reassigns: the new value replaces the old binding
          const v = String(round(evaluate(e).v));
          const had = subs.find((x) => x[0] === n);
          if (had) had[1] = v; else subs.push([n, v]);
        } catch (err) { /* left as written */ }
      }
      if (remember) previous = value(remember[0]);
      subs.sort((a, c) => c[0].length - a[0].length);
      for (const [n, v] of subs) b = b.replace(new RegExp('\\\\' + n + '(?![A-Za-z])', 'g'), () => v);
      this.run(b, st);
    });
    // after the body, which may hold statements that set skipTo themselves (\pgfmathsetmacro)
    this.skipTo = resume;
  };

  /**
   * The value of a \numexpr body (integers, + - * / and parentheses) with e-TeX's rules:
   * division rounds to the nearest integer, halves away from zero. null for anything else.
   */
  function numexpr(text) {
    const src = String(text);
    let i = 0;
    const ws = () => { while (i < src.length && /\s/.test(src[i])) i++; };
    const fail = () => { throw new Error('numexpr'); };
    const factor = () => {
      ws();
      if (src[i] === '-') { i++; return -factor(); }
      if (src[i] === '+') { i++; return factor(); }
      if (src[i] === '(') { i++; const v = sum(); ws(); if (src[i] !== ')') fail(); i++; return v; }
      const m = /^\d+/.exec(src.slice(i));
      if (!m) fail();
      i += m[0].length;
      return parseInt(m[0], 10);
    };
    const product = () => {
      let v = factor();
      for (;;) {
        ws();
        const op = src[i];
        if (op !== '*' && op !== '/') return v;
        i++;
        const w = factor();
        if (op === '*') v *= w;
        else { if (!w) fail(); v = Math.sign(v) * Math.sign(w) * Math.floor(Math.abs(v) / Math.abs(w) + 0.5); }
      }
    };
    const sum = () => {
      let v = product();
      for (;;) {
        ws();
        const op = src[i];
        if (op !== '+' && op !== '-') return v;
        i++;
        const w = product();
        v = op === '+' ? v + w : v - w;
      }
    };
    try {
      const v = sum();
      ws();
      return i === src.length && Number.isSafeInteger(v) ? v : null;
    } catch (err) { return null; }
  }

  /** Where the first \foreach in s[from, to) whose body is not in braces starts, or to. */
  function unbracedForeach(s, from, to) {
    const re = /\\foreach(?![A-Za-z])\s*(?:\[[^\]]*\]\s*)?\\[A-Za-z]+(?:\s*\/\s*\\[A-Za-z]+)*\s*(?:\[[^\]]*\]\s*)?in\s*/g;
    re.lastIndex = from;
    let m;
    while ((m = re.exec(s)) && m.index < to) {
      let k = m.index + m[0].length;
      if (s[k] === '{') k = skipWs(s, matchGroup(s, k));
      else { const w = /^\\[A-Za-z]+\s*/.exec(s.slice(k)); if (w) k += w[0].length; }
      if (s[k] !== '{') return m.index;
      re.lastIndex = matchGroup(s, k);
    }
    return to;
  }

  /** The first conditional (\ifnum, …, \ifthenelse) outside braces in s[from, to): { at, cmd }, or null. */
  function topConditional(s, from, to) {
    let depth = 0;
    for (let k = from; k < to; k++) {
      const c = s[k];
      if (c === '\\') {
        const m = depth === 0 && /^\\(if(?:num|odd|dim|x|true|false)|ifthenelse)(?![A-Za-z])/.exec(s.slice(k));
        if (m) return { at: k, cmd: m[1] };
        k++;
      } else if (c === '{') depth++;
      else if (c === '}') depth--;
    }
    return null;
  }

  /** Just after the third argument of an \ifthenelse whose name ends at i, or -1. */
  function ifthenelseEnd(s, i) {
    let k = i;
    for (let n = 0; n < 3; n++) {
      k = skipWs(s, k);
      if (s[k] !== '{') return -1;
      k = matchGroup(s, k);
    }
    return k;
  }

  /** Just after the \fi that ends the conditional starting at i (an \if…), or -1. */
  function conditionalEnd(s, i) {
    const re = /\\(if(?:num|odd|dim|x|case|cat|true|false|defined|csname|vmode|hmode|mmode|inner|void|hbox|vbox|eof)?|fi)(?![A-Za-z])/g;
    re.lastIndex = i;
    let depth = 0;
    let m;
    while ((m = re.exec(s))) {
      if (m[1] !== 'fi') depth++;
      else if (--depth === 0) return m.index + m[0].length;
    }
    return -1;
  }

  /** "1,...,5", "0,0.5,...,2", "a,b,c" -> items. */
  function expandList(text) {
    const parts = splitTop(text, ',').map((p) => p.trim()).filter((p) => p !== '');
    const out = [];
    for (let k = 0; k < parts.length; k++) {
      if (parts[k] === '...' && k > 0 && k + 1 < parts.length) {
        const a = parseFloat(out[out.length - 1]);
        const prev = out.length > 1 ? parseFloat(out[out.length - 2]) : NaN;
        const b = parseFloat(parts[k + 1]);
        if (isNaN(a) || isNaN(b)) {
          // letters: a,...,e
          const ca = out[out.length - 1].charCodeAt(0);
          const cb2 = parts[k + 1].charCodeAt(0);
          for (let ch = ca + 1; ch < cb2; ch++) out.push(String.fromCharCode(ch));
          continue;
        }
        const step = !isNaN(prev) && out.length > 1 ? a - prev : (b >= a ? 1 : -1);
        if (!step) continue;
        for (let x = a + step, n = 0; (step > 0 ? x < b - 1e-9 : x > b + 1e-9) && n < 2000; x += step, n++) out.push(String(round(x)));
        continue;
      }
      out.push(parts[k]);
    }
    return out;
  }

  // --- paths --------------------------------------------------------------------

  /**
   * The axis vectors (cm, before tf) of a circle, ellipse or arc from its radii, each
   * evaluate()-style { v, unit }: a radius with a unit is absolute along x or y, a bare
   * number is in units of the picture's x= / y= vectors (whole vectors, as \pgfpointxy).
   */
  function radiusAxes(rx, ry, st) {
    return [rx.unit ? [rx.v, 0] : [rx.v * st.ux[0], rx.v * st.ux[1]], ry.unit ? [0, ry.v] : [ry.v * st.uy[0], ry.v * st.uy[1]]];
  }

  /** The point at angle a (degrees) on the ellipse with axis vectors ax, ay, relative to its centre. */
  function ellipseAt(ax, ay, a) {
    const cs = Math.cos(a * DEG); const sn = Math.sin(a * DEG);
    return [ax[0] * cs + ay[0] * sn, ax[1] * cs + ay[1] * sn];
  }

  /**
   * A cubic for an arc from angle a0 to a1 (degrees) on the ellipse with axis vectors
   * ax, ay (a number r stands for [r, 0] or [0, r]) around c, under the linear part of tf.
   */
  function arcSegs(tf, c, ax, ay, a0, a1) {
    if (typeof ax === 'number') ax = [ax, 0];
    if (typeof ay === 'number') ay = [0, ay];
    const out = [];
    const n = Math.max(1, Math.ceil(Math.abs(a1 - a0) / 90));
    const step = (a1 - a0) / n;
    const k = (4 / 3) * Math.tan((step * DEG) / 4);
    const P = (a) => { const v = linear(tf, ellipseAt(ax, ay, a)); return [c[0] + v[0], c[1] + v[1]]; };
    const D = (a) => linear(tf, ellipseAt(ax, ay, a + 90));
    for (let s = 0; s < n; s++) {
      const t0 = a0 + s * step;
      const t1 = t0 + step;
      const p0 = P(t0); const p1 = P(t1); const d0 = D(t0); const d1 = D(t1);
      // d0, d1 already have the radius as their length
      out.push(['C', [p0[0] + d0[0] * k, p0[1] + d0[1] * k], [p1[0] - d1[0] * k, p1[1] - d1[1] * k], p1]);
    }
    return out;
  }

  /**
   * A curly brace (decorations.pathreplacing) in place of a straight path from its
   * first to its last point. It bulges to the left of the path, or the right when mirrored.
   */
  function braceSegs(segs, d) {
    const pts = [];
    for (const g of segs) if (g.length > 1 && Array.isArray(g[g.length - 1])) pts.push(g[g.length - 1]);
    if (pts.length < 2) return segs;
    const a = pts[0];
    const b = pts[pts.length - 1];
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (!L) return segs;
    const u = [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
    const sgn = d.mirror ? -1 : 1;
    const nrm = [-u[1] * sgn, u[0] * sgn];
    const h = d.amplitude > 0 ? d.amplitude : 5 / 28.4528; // 5pt
    const r = d.raise || 0;
    const q = Math.min(h / 2, L / 4);
    const P = (s, t) => [round(a[0] + u[0] * s + nrm[0] * (t + r)), round(a[1] + u[1] * s + nrm[1] * (t + r))];
    const m = L / 2;
    return [
      ['M', P(0, 0)],
      ['C', P(0, h / 4), P(0, h / 2), P(q, h / 2)],
      ['L', P(m - q, h / 2)],
      ['C', P(m, h / 2), P(m, h / 2), P(m, h)],
      ['M', P(m, h)],
      ['C', P(m, h / 2), P(m, h / 2), P(m + q, h / 2)],
      ['L', P(L - q, h / 2)],
      ['C', P(L, h / 2), P(L, h / 4), P(L, 0)],
    ];
  }

  /**
   * A path's shading for the SVG: { k: 'linear', stops, angle } with the
   * stops running in the direction of angle (degrees, 0 left to right, 90
   * bottom to top, turned further by shading angle=), or { k: 'radial', stops }
   * from the centre out; undefined for none.
   */
  function shading(sh) {
    if (!sh) return undefined;
    const W = 'white';
    if (sh.ball || sh.name === 'ball') return { k: 'radial', ball: true, stops: [W, sh.ball || 'gray', 'black'] };
    if (sh.inner || sh.outer || sh.name === 'radial') return { k: 'radial', stops: [sh.inner || 'gray', sh.outer || W] };
    if (sh.left || sh.right) {
      const stops = [sh.left || W, sh.right || W];
      if (sh.middle) stops.splice(1, 0, sh.middle);
      return { k: 'linear', stops, angle: sh.angle || 0 };
    }
    if (sh.top || sh.bottom || sh.middle) {
      const stops = [sh.bottom || W, sh.top || W];
      if (sh.middle) stops.splice(1, 0, sh.middle);
      return { k: 'linear', stops, angle: 90 + (sh.angle || 0) };
    }
    return undefined;
  }

  const WAVES = new Set(['snake', 'zigzag', 'saw', 'coil', 'random steps', 'bumps']);

  /**
   * A path drawn as a wave (decorations.pathmorphing: snake, zigzag, saw, and
   * coil, bumps and random steps drawn as a snake or a zigzag) along the
   * path's points, amplitude 2.5pt and one wave every 10pt unless given.
   */
  function waveSegs(segs, d) {
    // the path as a list of points, curves sampled
    const pts = [];
    let at = null;
    for (const g of segs) {
      const p = g[g.length - 1];
      if (!Array.isArray(p)) continue;
      if (g[0] === 'C' && at && Array.isArray(g[1]) && Array.isArray(g[2])) {
        for (let k = 1; k <= 8; k++) {
          const t = k / 8; const u = 1 - t;
          pts.push([0, 1].map((c) => u * u * u * at[c] + 3 * u * u * t * g[1][c] + 3 * u * t * t * g[2][c] + t * t * t * p[c]));
        }
      } else pts.push(p);
      at = p;
    }
    if (pts.length < 2) return segs;
    const amp = d.amplitude > 0 ? d.amplitude : 2.5 / 28.4528;
    const len = d.segment > 0 ? d.segment : 10 / 28.4528;
    const zig = d.name === 'zigzag' || d.name === 'saw' || d.name === 'random steps';
    const out = [['M', pts[0].map(round)]];
    let run = 0; // distance along the path, for the phase of the wave
    for (let k = 1; k < pts.length; k++) {
      const a = pts[k - 1];
      const b = pts[k];
      const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (!L) continue;
      const u = [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
      const nrm = [-u[1], u[0]];
      const P = (s, h) => [round(a[0] + u[0] * s + nrm[0] * h), round(a[1] + u[1] * s + nrm[1] * h)];
      // a zigzag turns every half wave; a snake is drawn in short straight pieces
      const steps = Math.max(2, Math.round((L / len) * (zig ? 2 : 8)));
      for (let j = 1; j <= steps; j++) {
        const s = (L * j) / steps;
        // the wave fades to nothing at the path's ends, as TikZ ends it on the path
        const last = j === steps && k === pts.length - 1;
        const phase = ((run + s) / len) * 2 * Math.PI;
        const h = last ? 0 : zig ? (Math.sin(phase - Math.PI / 2) >= 0 ? amp : -amp) : amp * Math.sin(phase);
        out.push(['L', P(s, h)]);
      }
      run += L;
    }
    return out;
  }

  TikzParser.prototype.path = function (text, st0, kind) {
    text = this.subst(text);
    const st = cloneState(st0);
    const segs = [];
    const subpaths = []; // extra paths from `edge`
    let cur = null; // current point (number pair or ref)
    let ref = null; // reference for "+" coordinates
    let start = null; // start of the current subpath
    let pendingOp = null; // '--', 'to', '-|', '|-', 'edge', 'rectangle', 'controls', 'grid'
    let opOpts = null;
    let controls = [];
    let pendingNodes = []; // nodes waiting for the next segment
    let i = 0;
    const s = text;
    const xy = (p) => this.toXY(p);

    const readOpts = () => {
      i = skipWs(s, i);
      if (s[i] !== '[') return null;
      const e = matchGroup(s, i);
      const o = s.slice(i + 1, e - 1);
      i = e;
      return o;
    };

    const addSeg = (seg) => {
      segs.push(seg);
      for (const n of pendingNodes) this.nodes[n].on = { path: this.paths.length, seg: segs.length - 1, t: this.nodes[n].on.t };
      pendingNodes = [];
    };

    const lineTo = (p) => {
      if (pendingOp === '--' || pendingOp === null) addSeg(['L', p]);
      else if (pendingOp === '-|' || pendingOp === '|-') {
        const a = xy(cur); const b = xy(p);
        const corner = pendingOp === '-|' ? [b[0], a[1]] : [a[0], b[1]];
        const nodes = pendingNodes;
        pendingNodes = [];
        segs.push(['L', corner]);
        segs.push(['L', p]);
        for (const n of nodes) {
          const t = this.nodes[n].on.t;
          this.nodes[n].on = t <= 0.5 ? { path: this.paths.length, seg: segs.length - 2, t: t * 2 } : { path: this.paths.length, seg: segs.length - 1, t: t * 2 - 1 };
        }
      } else if (pendingOp === 'to') {
        const o = opOpts ? this.expand(opOpts) : [];
        let out = null; let inn = null; let bend = 0; let loose = 1;
        for (const oo of o) {
          const [k, v] = keyVal(oo);
          if (k === 'out') out = parseFloat(v);
          else if (k === 'in') inn = parseFloat(v);
          else if (k === 'bend left') bend = v ? parseFloat(v) : 30;
          else if (k === 'bend right') bend = -(v ? parseFloat(v) : 30);
          else if (k === 'looseness') loose = parseFloat(v) || 1;
        }
        const a = xy(cur); const b = xy(p);
        const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const k = 0.3915 * d * loose;
        if (out !== null && inn !== null) {
          addSeg(['C', [a[0] + k * Math.cos(out * DEG), a[1] + k * Math.sin(out * DEG)], [b[0] + k * Math.cos(inn * DEG), b[1] + k * Math.sin(inn * DEG)], p]);
        } else if (bend) {
          const ang = Math.atan2(b[1] - a[1], b[0] - a[0]) / DEG;
          addSeg(['C', [a[0] + k * Math.cos((ang + bend) * DEG), a[1] + k * Math.sin((ang + bend) * DEG)],
            [b[0] + k * Math.cos((ang + 180 - bend) * DEG), b[1] + k * Math.sin((ang + 180 - bend) * DEG)], p]);
        } else addSeg(['L', p]);
      } else if (pendingOp === 'controls') {
        const c1 = xy(controls[0]);
        const c2 = xy(controls[1] || controls[0]);
        addSeg(['C', c1, c2, p]);
      } else if (pendingOp === 'rectangle') {
        const a = xy(cur); const b = xy(p);
        pendingNodes = [];
        segs.push(['L', [b[0], a[1]]], ['L', b], ['L', [a[0], b[1]]], ['Z']);
      } else if (pendingOp === 'grid') {
        const a = xy(cur); const b = xy(p);
        let step = [1, 1];
        for (const oo of opOpts ? this.expand(opOpts) : []) {
          const [k, v] = keyVal(oo);
          try {
            if (k === 'step') { const r = /^\(.*\)$/.test(v) ? this.coordinate(v.slice(1, -1), Object.assign({}, st, { tf: ID }), true) : null; step = r ? [Math.abs(r[0]), Math.abs(r[1])] : [evaluate(v).v, evaluate(v).v]; }
            if (k === 'xstep') step[0] = evaluate(v).v;
            if (k === 'ystep') step[1] = evaluate(v).v;
          } catch (e) { /* default */ }
        }
        const sc = Math.hypot(st.tf[0], st.tf[1]) || 1;
        const [x0, x1] = [Math.min(a[0], b[0]), Math.max(a[0], b[0])];
        const [y0, y1] = [Math.min(a[1], b[1]), Math.max(a[1], b[1])];
        const sx = step[0] * sc; const sy = step[1] * sc;
        if (sx > 0 && (x1 - x0) / sx < 400) for (let x = Math.ceil(x0 / sx - 1e-9) * sx; x <= x1 + 1e-9; x += sx) segs.push(['M', [x, y0]], ['L', [x, y1]]);
        if (sy > 0 && (y1 - y0) / sy < 400) for (let y = Math.ceil(y0 / sy - 1e-9) * sy; y <= y1 + 1e-9; y += sy) segs.push(['M', [x0, y]], ['L', [x1, y]]);
        segs.push(['M', p]);
      }
      controls = [];
      pendingOp = null;
      opOpts = null;
    };

    const moveTo = (p) => {
      if (pendingOp === 'edge') {
        // a separate path from the current point
        const est = cloneState(st);
        if (opOpts) this.pathOptions(est, opOpts);
        if (!est.draw) est.draw = st.draw || est.col || 'currentColor';
        const e = { segs: [['M', cur], ['L', p]] };
        const nodes = pendingNodes;
        pendingNodes = [];
        subpaths.push({ e, st: est, nodes });
        pendingOp = null;
        opOpts = null;
        return;
      }
      if (pendingOp) { lineTo(p); } else { addSeg(['M', p]); start = p; }
      cur = p;
    };

    // path-level options may come first
    const first = readOpts();
    if (first) this.pathOptions(st, first);
    if (kind.draw && !st.draw) st.draw = st.col || 'currentColor';
    if (kind.fill && !st.fill) st.fill = st.col || 'currentColor';
    if (!kind.draw && !kind.fill && !first) { st.draw = null; st.fill = null; }

    while (i < s.length) {
      i = skipWs(s, i);
      if (i >= s.length) break;
      const rest = s.slice(i);
      let m;
      if (s[i] === '[') { const o = readOpts(); this.pathOptions(st, o); continue; }
      if (s[i] === '(' || rest.startsWith('+(') || rest.startsWith('++(')) {
        const rel = rest.startsWith('++(') ? 2 : rest.startsWith('+(') ? 1 : 0;
        i += rel;
        const e = matchGroup(s, i);
        const inner = s.slice(i + 1, e - 1);
        i = e;
        if (pendingOp === 'controls' && /^\s*(and|\.\.)/.test(s.slice(i)) && !rel) {
          controls.push(this.coordinate(inner, st));
          continue;
        }
        let p;
        if (rel) {
          const base = xy(ref || cur || [0, 0]);
          const d = this.coordinate(inner, Object.assign({}, st, { tf: [st.tf[0], st.tf[1], st.tf[2], st.tf[3], 0, 0] }), true);
          p = [base[0] + d[0], base[1] + d[1]];
          if (rel === 2) ref = p;
        } else {
          p = this.coordinate(inner, st);
          ref = p;
        }
        if (pendingOp === 'controls' && /^\s*(and|\.\.)/.test(s.slice(i))) { controls.push(p); continue; }
        moveTo(p);
        if (pendingOp === null && rel !== 1) ref = p;
        continue;
      }
      if ((m = /^(--|-\||\|-)/.exec(rest))) { pendingOp = m[1]; i += m[0].length; continue; }
      if ((m = /^\.\.\s*controls\s*/.exec(rest))) { pendingOp = 'controls'; controls = []; i += m[0].length; continue; }
      if ((m = /^(and|\.\.)\s*/.exec(rest))) { i += m[0].length; continue; }
      if ((m = /^(to|edge)\b\s*/.exec(rest))) {
        pendingOp = m[1];
        i += m[0].length;
        opOpts = readOpts();
        continue;
      }
      if ((m = /^rectangle\b\s*/.exec(rest))) { pendingOp = 'rectangle'; i += m[0].length; continue; }
      if ((m = /^grid\b\s*/.exec(rest))) { pendingOp = 'grid'; i += m[0].length; opOpts = readOpts(); continue; }
      if ((m = /^cycle\b/.exec(rest))) {
        i += m[0].length;
        if (pendingOp && pendingOp !== '--') { lineTo(start); } else addSeg(['Z']);
        pendingOp = null;
        cur = start;
        continue;
      }
      if ((m = /^(circle|ellipse)\b\s*/.exec(rest))) {
        i += m[0].length;
        const o = readOpts();
        const c = xy(cur || [0, 0]);
        // A radius with a unit (2pt) is absolute and ignores x= and y=; a bare
        // number is in coordinate units, so it is scaled by them. (TikZ refuses a
        // mix of the two in one ellipse; TeXglass draws each axis by its own rule.)
        const val = (v) => { const r = evaluate(v); return r.unit ? { v: r.v / (Math.hypot(st.tf[0], st.tf[1]) || 1), unit: true } : { v: r.v, unit: false }; };
        let rx = { v: 1, unit: false }; let ry = rx;
        i = skipWs(s, i);
        if (s[i] === '(') {
          const e = matchGroup(s, i);
          const rr = s.slice(i + 1, e - 1).split(/\s+and\s+/);
          rx = val(rr[0]); ry = rr[1] ? val(rr[1]) : rx;
          i = e;
        }
        for (const oo of o ? this.expand(o) : []) {
          const [k, v] = keyVal(oo);
          if (k === 'radius') rx = ry = val(v);
          else if (k === 'x radius') rx = val(v);
          else if (k === 'y radius') ry = val(v);
        }
        const [ax, ay] = radiusAxes(rx, ry, st);
        const seg = arcSegs(st.tf, c, ax, ay, 0, 360);
        segs.push(['M', [seg[seg.length - 1][3][0], seg[seg.length - 1][3][1]]], ...seg, ['Z'], ['M', c]);
        continue;
      }
      if ((m = /^arc\b\s*/.exec(rest))) {
        i += m[0].length;
        const o = readOpts();
        let a0 = 0; let a1 = 90; let delta = null;
        let rr0 = { v: 1, unit: false }; let rr1 = rr0;
        const val = (v) => evaluate(v);
        i = skipWs(s, i);
        if (s[i] === '(') {
          const e = matchGroup(s, i);
          const parts = splitTop(s.slice(i + 1, e - 1), ':');
          a0 = val(parts[0]).v; a1 = val(parts[1]).v;
          const rr = (parts[2] || '1').split(/\s+and\s+/);
          rr0 = val(rr[0]); rr1 = rr[1] ? val(rr[1]) : rr0;
          i = e;
        }
        for (const oo of o ? this.expand(o) : []) {
          const [k, v] = keyVal(oo);
          if (k === 'start angle') a0 = val(v).v;
          else if (k === 'end angle') a1 = val(v).v;
          else if (k === 'delta angle') delta = val(v).v;
          else if (k === 'radius') rr0 = rr1 = val(v);
          else if (k === 'x radius') rr0 = val(v);
          else if (k === 'y radius') rr1 = val(v);
        }
        if (delta !== null) a1 = a0 + delta;
        // As for circles: unitless radii follow x= and y=, radii with units do not.
        const [ax, ay] = radiusAxes(rr0, rr1, st);
        const p0 = xy(cur || [0, 0]);
        const off = linear(st.tf, ellipseAt(ax, ay, a0));
        const c = [p0[0] - off[0], p0[1] - off[1]];
        const segsA = arcSegs(st.tf, c, ax, ay, a0, a1);
        for (const sg of segsA) addSeg(sg);
        cur = segsA[segsA.length - 1][3];
        ref = cur;
        continue;
      }
      if ((m = /^plot\b\s*/.exec(rest))) {
        i += m[0].length;
        const o = readOpts();
        let domain = [-5, 5]; let samples = 25; let variable = 'x';
        const all = (st.plotOpts || []).concat(st.nodeOpts || [], o ? this.expand(o) : []);
        for (const oo of all) {
          const [k, v] = keyVal(oo);
          if (k === 'domain') { const d = v.split(':'); domain = [evaluate(d[0]).v, evaluate(d[1]).v]; }
          else if (k === 'samples') samples = Math.max(2, Math.min(1000, parseInt(v, 10) || 25));
          else if (k === 'variable') variable = v.trim().replace(/^\\/, '');
        }
        i = skipWs(s, i);
        const pts = [];
        if (rest.slice(m[0].length).trim().startsWith('coordinates') || s.slice(i).startsWith('coordinates')) {
          const k = s.indexOf('{', i);
          const e = matchGroup(s, k);
          const list = s.slice(k + 1, e - 1);
          const re = /\(([^()]*(?:\([^()]*\)[^()]*)*)\)/g;
          let mm;
          while ((mm = re.exec(list))) pts.push(this.coordinate(mm[1], st, true));
          i = e;
        } else if (s[i] === '(') {
          const e = matchGroup(s, i);
          const expr = s.slice(i + 1, e - 1);
          i = e;
          for (let k = 0; k < samples; k++) {
            const x = domain[0] + ((domain[1] - domain[0]) * k) / (samples - 1);
            const sub = expr.replace(new RegExp('\\\\' + variable + '(?![A-Za-z])', 'g'), `(${x})`);
            try { pts.push(this.coordinate(sub, st, true)); } catch (err) { /* skip a bad sample */ }
          }
        } else { this.partial = true; break; }
        pts.forEach((p, k) => {
          if (k === 0 && (pendingOp === null || !cur)) { addSeg(['M', p]); start = p; } else addSeg(['L', p]);
        });
        pendingOp = null;
        if (pts.length) { cur = pts[pts.length - 1]; ref = cur; }
        continue;
      }
      if ((m = /^(node|coordinate)\b\s*/.exec(rest))) {
        i += m[0].length;
        i = this.node(s, i, st, m[1] === 'coordinate', {
          cur: () => cur,
          pending: pendingOp !== null && pendingOp !== 'controls',
          attach: (k, t) => { this.nodes[k].on = { t }; pendingNodes.push(k); },
          prev: (k, t) => {
            if (!segs.length || segs[segs.length - 1][0] === 'M') return false;
            this.nodes[k].on = { path: this.paths.length, seg: segs.length - 1, t };
            return true;
          },
        });
        continue;
      }
      if ((m = /^(sin|cos|parabola|let|svg|child|pic|decorate)\b/.exec(rest))) { this.partial = true; break; }
      i++;
    }

    if (st.decorate) {
      const name = st.decoration && st.decoration.name;
      if (name === 'brace') segs.splice(0, segs.length, ...braceSegs(segs, st.decoration));
      else if (WAVES.has(name)) segs.splice(0, segs.length, ...waveSegs(segs, st.decoration));
      else this.partial = true;
    }
    if (segs.length) {
      this.paths.push({ segs, draw: st.draw, fill: st.fill, lw: st.lw, dash: st.dash, head: st.head, tail: st.tail, dop: st.dop !== 1 ? st.dop : undefined, fop: st.fop !== 1 ? st.fop : undefined, rc: st.round || undefined, clip: st.clip, pat: st.pattern || undefined, sh: shading(st.shade) });
    }
    for (const sp of subpaths) {
      const e = sp.st;
      this.paths.push({ segs: sp.e.segs, draw: e.draw, fill: null, lw: e.lw, dash: e.dash, head: e.head, tail: e.tail, dop: e.dop !== 1 ? e.dop : undefined, clip: st.clip });
      const at = this.paths.length - 1;
      for (const n of sp.nodes) this.nodes[n].on = { path: at, seg: 1, t: this.nodes[n].on.t };
    }
    // nodes left waiting (e.g. "-- node {x}" at the end) sit at the current point
    for (const n of pendingNodes) { delete this.nodes[n].on; this.nodes[n].at = xy(cur || [0, 0]); }
  };

  // --- nodes, labels and the bounding box ------------------------------------

  /** node[opts] (name) at (p) {text}; returns the index after it. */
  TikzParser.prototype.node = function (s, i, st, isCoord, ctx) {
    let opts = '';
    let name = null;
    const aliases = [];
    let at = null;
    for (;;) {
      i = skipWs(s, i);
      if (s[i] === '[') { const e = matchGroup(s, i); opts += ',' + s.slice(i + 1, e - 1); i = e; continue; }
      if (s[i] === '(') { const e = matchGroup(s, i); name = s.slice(i + 1, e - 1).trim(); i = e; continue; }
      const m = /^at\s*/.exec(s.slice(i));
      if (m) {
        i += m[0].length;
        const e = matchGroup(s, i);
        at = this.coordinate(s.slice(i + 1, e - 1), st, true);
        i = e;
        continue;
      }
      break;
    }
    let text = '';
    if (!isCoord && s[i] === '{') {
      const e = matchGroup(s, i);
      text = s.slice(i + 1, e - 1);
      i = e;
    }
    const allOpts = this.expand([this.styles['every node'] || ''].concat(st.every.node, st.nodeOpts || []).join(',') + ',' + opts);
    const n = {
      k: -1, shape: isCoord ? 'coord' : 'rect', anchor: 'center', dx: 0, dy: 0, is: 0.3333 * 10 * CM_PER_PT, mw: 0, mh: 0, lw: st.lw,
      draw: null, fill: null, col: st.text || st.col || null, scale: st.font, dash: null, os: 0, tw: 0, align: null,
    };
    const nop = { dop: st.dop, fop: st.fop, top: st.top };
    let pos = null;
    const labels = [];
    for (const o of allOpts) {
      const [k, v] = keyVal(o);
      const dist = (x) => { try { const r = evaluate(x); return r.unit ? r.v : r.v; } catch (e) { return 0; } };
      if (k === 'draw') n.draw = v ? this.color(v) : 'currentColor';
      else if (k === 'fill') n.fill = v ? this.color(v) : 'currentColor';
      else if (k === 'circle' || k === 'shape' && v === 'circle') n.shape = 'circle';
      else if (k === 'ellipse' || k === 'shape' && v === 'ellipse') n.shape = 'ellipse';
      else if (k === 'rectangle' || k === 'shape' && v === 'rectangle') n.shape = 'rect';
      else if (k === 'coordinate' || k === 'shape' && v === 'coordinate') n.shape = 'coord';
      else if (k === 'diamond' || k === 'shape' && v === 'diamond') n.shape = 'diamond';
      else if (k === 'regular polygon' || k === 'shape' && v === 'regular polygon') { n.shape = 'poly'; n.sides = n.sides || 5; }
      else if (k === 'regular polygon sides') n.sides = Math.max(3, Math.min(12, parseInt(v, 10) || 5));
      else if (k === 'inner sep') n.is = dist(v);
      else if (k === 'outer sep') n.os = dist(v);
      else if (k === 'minimum size') n.mw = n.mh = dist(v);
      else if (k === 'minimum width') n.mw = dist(v);
      else if (k === 'minimum height') n.mh = dist(v);
      else if (k === 'text width') n.tw = dist(v);
      else if (k === 'align') n.align = v;
      else if (k === 'anchor') n.anchor = anchorWord(v) || v;
      else if (k === 'text' || k === 'color' || k === 'text color') n.col = this.color(v);
      else if (k === 'font') n.scale = fontScale(v);
      else if (OPACITY_KEYS[k]) { const x = k in OPACITY_NAMED ? OPACITY_NAMED[k] : opacityValue(v); if (x !== null) for (const c of OPACITY_KEYS[k]) nop[c] = x; }
      else if (k === 'overlay') n.ov = 1;
      else if (k === 'scale') { /* node scale ignored */ }
      else if (k === 'rotate') { const a = parseFloat(v); if (isFinite(a) && a % 360) n.rot = a; }
      else if (k === 'rounded corners') n.rc = v ? toEm(v, 'pt') || 0.4 : 0.4;
      else if (k === 'line width') n.lw = (toEm(v, 'pt') || 0.04) * 10;
      else if (LINE_WIDTHS[k] !== undefined) n.lw = LINE_WIDTHS[k];
      else if (DASHES[k]) n.dash = DASHES[k];
      else if (POS[k] !== undefined) pos = POS[k];
      else if (k === 'pos') pos = parseFloat(v);
      else if (k === 'sloped' || k === 'auto' || k === 'swap') { /* not supported */ }
      else if (k === 'xshift') n.dx += dist(v.match(/[a-z]{2}\s*$/) ? v : v + 'pt');
      else if (k === 'yshift') n.dy += dist(v.match(/[a-z]{2}\s*$/) ? v : v + 'pt');
      else if (/^(above|below|left|right)( (left|right))?$/.test(k)) {
        n.anchor = OPPOSITE[k];
        if (v) {
          const of = /^(.*?)\s*of\s+(.+)$/.exec(v);
          if (of || /^of\s/.test(v)) {
            const target = (of ? of[2] : v.slice(3)).trim();
            const d = of && of[1] ? dist(of[1]) : 1;
            const base = this.names[target] !== undefined ? this.center(this.names[target]) : this.coords[target];
            if (base) {
              const ang = COMPASS[k] * DEG;
              const ref = this.names[target] !== undefined ? this.nodes[this.names[target]] : null;
              const est = ref && ref.est ? ref.est : [0, 0];
              // centre-to-centre: the target's half size, the gap, and our own half size (estimated)
              at = [base[0] + Math.cos(ang) * (est[0] + d + 0.25), base[1] + Math.sin(ang) * (est[1] + d + 0.2)];
              n.anchor = 'center';
            }
          } else {
            const d = dist(v);
            const ang = COMPASS[k] * DEG;
            n.dx += Math.cos(ang) * d;
            n.dy += Math.sin(ang) * d;
          }
        }
      } else if (/^(above|below|left|right) of$/.test(k)) {
        const target = (v || '').trim();
        const base = this.names[target] !== undefined ? this.center(this.names[target]) : this.coords[target];
        if (base) { const ang = COMPASS[k.slice(0, -3)] * DEG; at = [base[0] + Math.cos(ang) * 1, base[1] + Math.sin(ang) * 1]; }
      } else if (k === 'label' || k === 'pin') labels.push(v || '');
      else if (this.isColor(k)) n.col = this.color(k);
      else if (k === 'name') name = v;
      else if (k === 'alias' && v) aliases.push(v.trim());
    }
    if (nop.top === null) nop.top = nop.fop;
    for (const c in nop) if (nop[c] !== 1) n[c] = nop[c];
    // a size command around the whole text: {\tiny{$0$}} or {\small label}
    const sz = /^\s*\\(tiny|scriptsize|footnotesize|small|normalsize|large|Large|LARGE|huge|Huge)(?![A-Za-z])\s*/.exec(text);
    if (sz) {
      let rest = text.slice(sz[0].length);
      if (rest[0] === '{' && matchGroup(rest, 0) === rest.trimEnd().length) rest = rest.trimEnd().slice(1, -1);
      text = rest;
      n.scale = round((n.scale || 1) * FONT_SCALE[sz[1]]);
    }
    if (n.shape !== 'coord' && text.trim()) {
      n.k = this.labels.length;
      this.labels.push(this.cb.text(text));
      if (/\\\\/.test(text) || n.tw) n.multi = 1;
    } else if (n.shape !== 'coord') {
      n.empty = 1;
    }
    // a rough size estimate (cm), for layout decisions made before the page measures
    const plain = text.replace(/\\[A-Za-z]+|[{}$^_]/g, '');
    n.est = [Math.max(n.mw / 2, plain.length * 0.09 * (n.scale || 1) + n.is), Math.max(n.mh / 2, (text.trim() ? 0.2 * (n.scale || 1) : 0) + n.is)];
    if (n.rot && Math.abs(Math.round(n.rot / 90)) % 2 === 1) n.est = [n.est[1], n.est[0]];
    // \includegraphics[width=4.85cm]{…}: its width is known
    const gw = /\\includegraphics\s*\[[^\]]*\bwidth\s*=\s*([\d.]+\s*(?:cm|mm|in|pt|bp|em))/.exec(text);
    if (gw) { try { const r = evaluate(gw[1]); n.est = [r.v / 2 + n.is, r.v / 2 + n.is]; } catch (e) { /* keep the guess */ } }
    if (st.clip !== undefined) n.clip = st.clip;
    const k = this.nodes.length;
    this.nodes.push(n);
    if (at) n.at = at;
    else if (ctx.pending) ctx.attach(k, pos === null ? 0.5 : pos);
    else if (pos === null || !ctx.prev(k, pos)) {
      const c = ctx.cur();
      n.at = c ? this.toXY(c) : [0, 0];
    }
    // alias=other: a second name for the same node (as a matrix's (m-1-2) for a cell's own node)
    for (const a of aliases) this.names[a] = k;
    if (name) {
      this.names[name] = k;
      n.name = name;
      if (n.shape === 'coord' && n.at) this.coords[name] = n.at;
    }
    for (const l of labels) this.labelNode(l, k, st);
    return i;
  };

  /** label=[opts]angle:text */
  TikzParser.prototype.labelNode = function (spec, parent, st) {
    spec = unbrace(spec);
    let opts = '';
    if (spec[0] === '[') { const e = matchGroup(spec, 0); opts = spec.slice(1, e - 1); spec = spec.slice(e); }
    let dir = 90;
    const parts = splitTop(spec, ':');
    let text = spec;
    if (parts.length > 1) {
      const d = parts[0].trim();
      if (COMPASS[d] !== undefined) { dir = COMPASS[d]; text = parts.slice(1).join(':'); }
      else if (/^-?[\d.]+$/.test(d)) { dir = parseFloat(d); text = parts.slice(1).join(':'); }
    }
    const n = { k: this.labels.length, shape: 'rect', anchor: 'center', dx: 0, dy: 0, is: 0.3333 * 10 * CM_PER_PT, mw: 0, mh: 0, lw: st.lw, col: st.text || null, scale: st.font, of: parent, dir };
    const nop = { dop: st.dop, fop: st.fop, top: st.top };
    for (const o of this.expand([this.styles['every label'] || ''].concat(st.every.label, opts ? [opts] : []).join(','))) {
      const [k, v] = keyVal(o);
      if (OPACITY_KEYS[k]) { const x = k in OPACITY_NAMED ? OPACITY_NAMED[k] : opacityValue(v); if (x !== null) for (const c of OPACITY_KEYS[k]) nop[c] = x; }
      else if (this.isColor(k)) n.col = this.color(k);
      else if (k === 'text' || k === 'color') n.col = this.color(v);
      else if (k === 'font') n.scale = fontScale(v);
      else if (k === 'draw') n.draw = v ? this.color(v) : 'currentColor';
      else if (k === 'fill') n.fill = v ? this.color(v) : 'currentColor';
      else if (k === 'inner sep') { try { n.is = evaluate(v).v; } catch (e) { /* default */ } }
    }
    // (a label fades with its scope, as other nodes do)
    if (nop.top === null) nop.top = nop.fop;
    for (const c in nop) if (nop[c] !== 1) n[c] = nop[c];
    this.labels.push(this.cb.text(unbrace(text)));
    this.nodes.push(n);
  };

  /** The model's bounding box in cm (estimated: node sizes are guesses). */
  TikzParser.prototype.bbox = function () {
    let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
    const grow = (p, r) => {
      if (!p) return;
      x0 = Math.min(x0, p[0] - (r ? r[0] : 0)); x1 = Math.max(x1, p[0] + (r ? r[0] : 0));
      y0 = Math.min(y0, p[1] - (r ? r[1] : 0)); y1 = Math.max(y1, p[1] + (r ? r[1] : 0));
    };
    const clipBox = (k) => {
      if (k === undefined || k === null || !this.clips[k]) return null;
      const c = this.clips[k];
      if (!c.box) {
        const b = [Infinity, Infinity, -Infinity, -Infinity];
        for (const g of c.segs) for (const q of g.slice(1)) {
          const p = this.toXY(q);
          b[0] = Math.min(b[0], p[0]); b[1] = Math.min(b[1], p[1]); b[2] = Math.max(b[2], p[0]); b[3] = Math.max(b[3], p[1]);
        }
        const o = clipBox(c.parent);
        c.box = o ? [Math.max(b[0], o[0]), Math.max(b[1], o[1]), Math.min(b[2], o[2]), Math.min(b[3], o[3])] : b;
      }
      return c.box;
    };
    for (const p of this.paths) {
      const cb = clipBox(p.clip);
      for (const g of p.segs) for (const q of g.slice(1)) {
        const xy = this.toXY(q);
        if (cb) { if (cb[0] > cb[2] || cb[1] > cb[3]) continue; grow([Math.min(Math.max(xy[0], cb[0]), cb[2]), Math.min(Math.max(xy[1], cb[1]), cb[3])]); }
        else grow(xy);
      }
    }
    for (const n of this.nodes) if (n.at && !n.ov) grow(n.at, n.est);
    if (x0 === Infinity) return [0, 0, 0, 0];
    return [x0, y0, x1, y1].map(round);
  };

  function roundDeep(v) {
    if (typeof v === 'number') return round(v);
    if (Array.isArray(v)) return v.map(roundDeep);
    if (v && typeof v === 'object') {
      const o = {};
      for (const k in v) if (v[k] !== null && v[k] !== undefined && k !== 'est' && k !== 'on' || (k === 'on' && v[k])) o[k] = roundDeep(v[k]);
      return o;
    }
    return v;
  }

  // --- LaTeX's picture environment ------------------------------------------------

  // \textwidth and friends in a picture: an article's column, as the diagrams use
  const COLUMN_PT = 345;

  /**
   * A picture coordinate or length in points, or null when it cannot be read:
   * a plain number (that many `unit`s), a dimension (2cm, -.5mm, 3pt) or a
   * multiple of \unitlength, \textwidth, \linewidth, \columnwidth or \hsize.
   */
  function picLength(str, unit) {
    const t = String(str).trim();
    if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(t)) return parseFloat(t) * unit;
    const m = /^([+-]?(?:\d+\.?\d*|\.\d+)?)\s*(?:([a-z]{2})|\\(unitlength|textwidth|linewidth|columnwidth|hsize))$/.exec(t);
    if (!m || (m[2] && !PT[m[2]])) return null;
    const k = m[1] === '' || m[1] === '+' ? 1 : m[1] === '-' ? -1 : parseFloat(m[1]);
    return k * (m[2] ? PT[m[2]] : m[3] === 'unitlength' ? unit : COLUMN_PT);
  }

  /**
   * A LaTeX picture (\begin{picture}(w,h)(x0,y0) … \end{picture}) written as a
   * TikZ picture in points: \put and \multiput place their content with its
   * lower left corner (its baseline) at the point; \line, \vector, \circle,
   * \oval, \qbezier, \framebox, \makebox and \dashbox are drawn. `unit` is
   * \unitlength in points; \setlength{\unitlength}{…} inside changes it.
   * Coordinates and lengths may also be dimensions, as LaTeX allows since
   * 2020 (\put(2cm,-1mm){…}, \begin{picture}(0.8\linewidth,3cm)). Those it
   * cannot read are listed in `unread`, if given, and taken as plain numbers.
   */
  /**
   * The xy-pic kernel (\xy … \endxy, \begin{xy} … \end{xy}) as TikZ: positions
   * (x,y) in the base set by 0;<a,b>:<c,d>:: (1mm by default), "name" and
   * sums, objects *{…} and *+{…} saved with ="name", connections **\dir{…},
   * **@{…} and **\crv{…} from the previous position, ?(t) places on the last
   * connection, and \ar@{…} arrows. Returns TikZ source, or null for anything
   * else, so the formula falls back to its source rather than draw it wrong.
   */
  function xyToTikz(body) {
    const src = body.replace(/(^|[^\\])%.*$/gm, '$1');
    const PTS = { pt: 1, mm: 2.84528, cm: 28.4528, em: 10, ex: 4.3, bp: 1.00375, in: 72.27 };
    const dim = (t) => {
      const m = /^\s*([+-]?(?:\d+\.?\d*|\.\d+))\s*(pt|mm|cm|em|ex|bp|in)\s*$/.exec(t);
      return m ? parseFloat(m[1]) * PTS[m[2]] : null;
    };
    let X = [PTS.mm, 0];
    let Y = [0, PTS.mm];
    let k = 0;
    const setup = /^\s*(?:0|\(0,0\))\s*;\s*<([^,<>]+),([^<>]+)>\s*:\s*<([^,<>]+),([^<>]+)>\s*::?/.exec(src);
    if (setup) {
      const v = setup.slice(1).map(dim);
      if (v.some((x) => x === null)) return null;
      X = [v[0], v[1]];
      Y = [v[2], v[3]];
      k = setup[0].length;
    }
    const names = Object.create(null); // "name" -> { pt, node }
    const out = [];
    let nodes = 0;
    let c = { pt: [0, 0], node: null };
    let p = c;
    let last = null; // the last connection, for ?(t)
    const fail = () => { throw new Error('xy'); };
    const ws = () => { k = skipWs(src, k); };
    const num = (t) => { const v = Number(t.trim()); if (!isFinite(v) || t.trim() === '') fail(); return v; };
    const fmt = (pt) => `(${round(pt[0])}pt,${round(pt[1])}pt)`;
    const ref = (q) => (q.node ? `(${q.node})` : fmt(q.pt));
    const group = () => { if (src[k] !== '{') fail(); const e = matchGroup(src, k); const g = src.slice(k + 1, e - 1); k = e; return g; };
    // A position: (x,y), "name", or a sum of them: "A"+(0,-3)-(1,0)
    const position = () => {
      ws();
      let q = null;
      for (let first = true; ; first = false) {
        ws();
        let sign = 1;
        if (!first) {
          if (src[k] === '+') sign = 1; else if (src[k] === '-') sign = -1; else break;
          k++;
          ws();
        }
        let v;
        if (src[k] === '(') {
          const e = matchGroup(src, k);
          const parts = src.slice(k + 1, e - 1).split(',');
          if (parts.length !== 2) fail();
          const [x, y] = parts.map(num);
          v = { pt: [x * X[0] + y * Y[0], x * X[1] + y * Y[1]], node: null };
          k = e;
        } else if (src[k] === '"') {
          const e = src.indexOf('"', k + 1);
          if (e < 0) fail();
          v = names[src.slice(k + 1, e)];
          if (!v) fail();
          k = e + 1;
        } else if (first && /^0(?![\d.])/.test(src.slice(k))) {
          v = { pt: [0, 0], node: null };
          k++;
        } else if (first) return null;
        else fail();
        q = first ? v : { pt: [q.pt[0] + sign * v.pt[0], q.pt[1] + sign * v.pt[1]], node: null };
      }
      return q;
    };
    // @{->} or \dir{--}: TikZ options of a connection
    const style = (spec, arrows) => {
      const t = spec.replace(/\s+/g, '');
      if (!/^<?[-=.~]*>?$/.test(t) && t !== '') fail();
      const tail = t.startsWith('<');
      const head = t.endsWith('>');
      const line = t.replace(/^</, '').replace(/>$/, '');
      const o = [];
      if (arrows) o.push(tail && head ? '<->' : head ? '->' : tail ? '<-' : '-');
      if (line === '') { if (!head && !tail) o.push('draw=none'); }
      else if (/^--+$/.test(line)) o.push('dashed');
      else if (/^\.+$/.test(line)) o.push('dotted');
      else if (/^~+$/.test(line)) o.push('decorate', 'decoration={snake,amplitude=.3mm,segment length=2mm}');
      else if (/^=+$/.test(line)) o.push('double');
      else if (line !== '-') fail();
      return o;
    };
    // an object dropped at q: *{text}, *+{text}, *+<2pt>{text}, *!LD{text}, *[F-]{text},
    // *\txt{text}, *\dir{*}; a modifier this cannot draw fails, so the source is shown
    const FRAMES = { F: ['draw'], 'F-': ['draw'], 'F.': ['draw', 'dotted'], 'F--': ['draw', 'dashed'], Fo: ['draw', 'circle'], 'F-o': ['draw', 'circle'], o: ['circle'], '': [] };
    const SIDES = { L: 'west', R: 'east', U: 'north', D: 'south', C: 'center', LU: 'north west', UL: 'north west', LD: 'south west', DL: 'south west', RU: 'north east', UR: 'north east', RD: 'south east', DR: 'south east' };
    const object = (q) => {
      let margin = 1;
      const opts = [];
      let anchor = null;
      for (;;) {
        ws();
        if (src[k] === '+' || src[k] === '-') {
          const sign = src[k] === '+' ? 1 : -1;
          k++;
          if (src[k] === '<') {
            const e = src.indexOf('>', k);
            const d = e < 0 ? null : dim(src.slice(k + 1, e));
            if (d === null) fail();
            margin += sign * d / 2;
            k = e + 1;
          } else margin += sign * 3;
          margin = Math.max(0, margin);
        } else if (src[k] === '!') {
          k++;
          const m = /^[LRUDC]+/.exec(src.slice(k));
          if (!m || !SIDES[m[0]]) fail();
          anchor = SIDES[m[0]];
          k += m[0].length;
        } else if (src[k] === '[') {
          const e = matchGroup(src, k);
          const mod = src.slice(k + 1, e - 1).replace(/\s+/g, '');
          if (!Object.hasOwn(FRAMES, mod)) fail();
          opts.push(...FRAMES[mod]);
          k = e;
        } else break;
      }
      ws();
      let text;
      if (src.startsWith('\\txt', k)) { k += 4; ws(); text = `\\text{${group()}}`; }
      else if (src.startsWith('\\dir', k)) {
        k += 4;
        ws();
        const d = group().trim();
        if (d === '*' && !opts.length) out.push(`\\fill ${fmt(q.pt)} circle (1pt);`);
        else if (d === 'o' && !opts.length) out.push(`\\draw ${fmt(q.pt)} circle (2pt);`);
        else if (d !== '' || opts.length) fail();
        return { pt: q.pt, node: null };
      } else if (src[k] === '{') text = group();
      else fail();
      if (!text.trim() && !opts.includes('draw')) return { pt: q.pt, node: null };
      const name = `xy${nodes++}`;
      const all = [`inner sep=${round(margin)}pt`, ...opts, ...(anchor && anchor !== 'center' ? [`anchor=${anchor}`] : [])];
      out.push(`\\node[${all.join(',')}] (${name}) at ${fmt(q.pt)} {$${text}$};`);
      // a guess at the node's half size in pt, for wavy lines (which cannot end at a node's border)
      const chars = text.replace(/\\(?:frac|text|mathrm|mathbf|mathcal|scriptstyle)(?![A-Za-z])/g, '').replace(/\\[A-Za-z]+/g, 'x').replace(/[{}^_\s]/g, '').length;
      const half = [Math.min(60, chars * 2.6 + margin + 1), (/\\frac/.test(text) ? 9 : 5) + margin];
      // a node placed by a side (!L) has its centre half a size away
      const shift = anchor ? [/west/.test(anchor) ? half[0] : /east/.test(anchor) ? -half[0] : 0, /south/.test(anchor) ? half[1] : /north/.test(anchor) ? -half[1] : 0] : [0, 0];
      return { pt: [q.pt[0] + shift[0], q.pt[1] + shift[1]], node: name, half };
    };
    // the point where the line from a to b leaves a's box (a guess: see object)
    const border = (a, b) => {
      if (!a.half) return a.pt;
      const dx = b.pt[0] - a.pt[0];
      const dy = b.pt[1] - a.pt[1];
      const t = Math.min(dx ? a.half[0] / Math.abs(dx) : Infinity, dy ? a.half[1] / Math.abs(dy) : Infinity);
      return t >= 1 ? a.pt : [a.pt[0] + t * dx, a.pt[1] + t * dy];
    };
    const ends = (a, b, opts) => (opts.includes('decorate') ? [fmt(border(a, b)), fmt(border(b, a))] : [ref(a), ref(b)]);
    const connect = (from, to, opts, controls) => {
      const via = controls.length ? ` .. controls ${controls.map(fmt).join(' and ')} .. ` : ' -- ';
      const [a, b] = ends(from, to, opts);
      out.push(`\\draw[${opts.join(',')}] ${a}${via}${b};`);
      last = { from: from.pt, to: to.pt };
    };
    const stack = [];
    try {
      const first = position();
      if (first) c = first;
      for (let guard = 0; guard < 5000; guard++) {
        ws();
        if (k >= src.length) break;
        const ch = src[k];
        if (ch === '*' && src[k + 1] === '*') {
          k += 2;
          ws();
          let opts;
          let controls = [];
          if (src[k] === '@') { k++; ws(); opts = style(group(), false); }
          else if (src.startsWith('\\dir', k)) { k += 4; ws(); opts = style(group(), false); }
          else if (src.startsWith('\\crv', k)) {
            k += 4; ws();
            if (src[k] === '~') { k++; while (/[A-Za-z]/.test(src[k])) k++; ws(); }
            controls = group().split('&').map((part) => xyToTikzPos(part, X, Y, names) || fail());
            opts = [];
          } else fail();
          connect(p, c, opts, controls);
        } else if (ch === '*') { k++; c = object(c); }
        else if (ch === '=' && src[k + 1] === '"') {
          k++;
          const e = src.indexOf('"', k + 1);
          if (e < 0) fail();
          names[src.slice(k + 1, e)] = c;
          k = e + 1;
        } else if (ch === ';') { k++; p = c; const q = position(); if (q) c = q; }
        else if (ch === ',') { k++; const q = position(); if (q) c = q; }
        else if (ch === '{') { stack.push([c, p]); k++; const q = position(); if (q) { p = c; c = q; } }
        else if (ch === '}') { if (!stack.length) fail(); [c, p] = stack.pop(); k++; }
        else if (ch === '?') {
          k++;
          let t = 0.5;
          if (src[k] === '(') { const e = matchGroup(src, k); t = num(src.slice(k + 1, e - 1)); k = e; }
          else if (src[k] === '<') { t = 0; k++; } else if (src[k] === '>') { t = 1; k++; }
          if (!last) fail();
          c = { pt: [last.from[0] + t * (last.to[0] - last.from[0]), last.from[1] + t * (last.to[1] - last.from[1])], node: null };
        } else if (src.startsWith('\\ar', k) && !/[A-Za-z]/.test(src[k + 3] || '')) {
          k += 3;
          ws();
          let opts = ['->'];
          if (src[k] === '@') {
            k++; ws();
            if (src[k] === '{') opts = style(group(), true); else fail();
          }
          const labels = [];
          for (;;) {
            ws();
            if (src[k] === '^' || src[k] === '_') { const side = src[k] === '^' ? 'above' : 'below'; k++; ws(); labels.push([side, group()]); }
            else break;
          }
          ws();
          if (src[k] === ',') k++;
          const target = position();
          if (!target) fail();
          const labelled = labels.map(([side, t]) => `node[midway,${side},sloped=false] {$${t}$}`).join(' ');
          const [a, b] = ends(c, target, opts);
          out.push(`\\draw[${opts.join(',')}] ${a} -- ${labelled ? labelled + ' ' : ''}${b};`);
        } else if (src.startsWith('\\POS', k)) k += 4;
        else fail();
      }
    } catch (e) {
      return null;
    }
    if (!out.length) return null;
    return out.join('\n');
  }

  /** One xy-pic position (x,y) / "name" / sums, read alone (for \crv{…} control points). */
  function xyToTikzPos(text, X, Y, names) {
    let pt = null;
    const re = /\s*([+-]?)\s*(?:\(([^(),]+),([^(),]+)\)|"([^"]*)")/gy;
    let m;
    let at = 0;
    while ((m = re.exec(text))) {
      at = re.lastIndex;
      let v;
      if (m[4] !== undefined) { const n = names[m[4]]; if (!n) return null; v = n.pt; }
      else {
        const x = Number(m[2]); const y = Number(m[3]);
        if (!isFinite(x) || !isFinite(y)) return null;
        v = [x * X[0] + y * Y[0], x * X[1] + y * Y[1]];
      }
      const sign = m[1] === '-' ? -1 : 1;
      if (pt === null) { if (m[1] === '-') return null; pt = v.slice(); }
      else { if (!m[1]) return null; pt[0] += sign * v[0]; pt[1] += sign * v[1]; }
    }
    if (pt === null || text.slice(at).trim()) return null;
    return pt;
  }

  function pictureToTikz(body, unit, unread) {
    let u = unit > 0 ? unit : 1;
    const out = [];
    const figures = []; // \includegraphics nodes, cut to the picture's size apart from the rest
    const figureAt = []; // and where each is put (its lower left corner)
    // a coordinate or length in units of \unitlength
    const len = (t) => {
      const v = picLength(t, u);
      if (v !== null) return v / u;
      if (unread && String(t).trim()) unread.push(String(t).trim());
      return parseFloat(t);
    };
    let thick = false;
    const lw = () => (thick ? 'line width=0.8pt' : 'line width=0.4pt');
    const n = (x) => round(x);
    const pair = (s, i) => {
      // "(a,b)" at i: [a, b, end]
      i = skipWs(s, i);
      if (s[i] !== '(') return null;
      const e = s.indexOf(')', i);
      if (e < 0) return null;
      const [a, b] = s.slice(i + 1, e).split(',').map(len);
      if (!isFinite(a) || !isFinite(b)) return null;
      return [a, b, e + 1];
    };
    const group = (s, i) => {
      i = skipWs(s, i);
      if (s[i] !== '{') {
        // one token: a command or a character
        const m = /^\\(?:[A-Za-z@]+|.)|^./.exec(s.slice(i));
        return m ? [m[0], i + m[0].length] : ['', i];
      }
      const e = matchGroup(s, i);
      return [s.slice(i + 1, e - 1), e];
    };
    const opt = (s, i) => {
      i = skipWs(s, i);
      if (s[i] !== '[') return [null, i];
      const e = matchGroup(s, i);
      return [s.slice(i + 1, e - 1), e];
    };
    // the end of a line of slope (a,b) whose horizontal extent is l (vertical for a=0)
    const along = (a, b, l) => {
      if (!a) return [0, Math.sign(b) * l];
      return [Math.sign(a) * l, (Math.sign(a) * l * b) / a];
    };
    const box = (x, y, w, h, pos, text, frame) => {
      // \makebox(w,h)[pos]{text}: text centred unless pos says l, r, t or b
      const p = pos || '';
      const tx = /l/.test(p) ? x : /r/.test(p) ? x + w : x + w / 2;
      const ty = /b/.test(p) ? y : /t/.test(p) ? y + h : y + h / 2;
      const anchor = (/t/.test(p) ? 'north' : /b/.test(p) ? 'south' : '') + (/l/.test(p) ? ' west' : /r/.test(p) ? ' east' : '');
      if (frame) out.push(`\\draw[${lw()}${frame === 'dash' ? ',dashed' : ''}] (${n(x)},${n(y)}) rectangle (${n(x + w)},${n(y + h)});`);
      if (text.trim()) out.push(`\\node[inner sep=0pt${anchor.trim() ? ',anchor=' + anchor.trim() : ''}] at (${n(tx)},${n(ty)}) {${text}};`);
    };
    // one object, drawn with its reference point at (x, y) (in points)
    const object = (s, x, y) => {
      let i = skipWs(s, 0);
      let drew = false;
      while (i < s.length) {
        i = skipWs(s, i);
        const m = /^\\([A-Za-z]+)(\*?)/.exec(s.slice(i));
        if (!m) break;
        const name = m[1];
        let j = i + m[0].length;
        if (name === 'line' || name === 'vector') {
          const d = pair(s, j);
          if (!d) break;
          const [l, e] = group(s, d[2]);
          const [dx, dy] = along(d[0], d[1], len(l) * u);
          out.push(`\\draw[${lw()}${name === 'vector' ? ',->' : ''}] (${n(x)},${n(y)}) -- (${n(x + dx)},${n(y + dy)});`);
          i = e; drew = true; continue;
        }
        if (name === 'circle') {
          const [d, e] = group(s, j);
          const r = (len(d) * u) / 2;
          out.push(`\\${m[2] ? 'fill' : 'draw'}[${lw()}] (${n(x)},${n(y)}) circle (${n(r)});`);
          i = e; drew = true; continue;
        }
        if (name === 'oval') {
          const d = pair(s, j);
          if (!d) break;
          const [part, e] = opt(s, d[2]);
          const w = d[0] * u; const h = d[1] * u;
          const r = Math.min(w, h) / 2;
          // the whole oval, or the part [t], [b], [l], [r], [tl], …: clipped to that side
          if (part) {
            const cx = /l/.test(part) ? [x - w / 2, x] : /r/.test(part) ? [x, x + w / 2] : [x - w / 2, x + w / 2];
            const cy = /b/.test(part) ? [y - h / 2, y] : /t/.test(part) ? [y, y + h / 2] : [y - h / 2, y + h / 2];
            out.push(`\\begin{scope}\\clip (${n(cx[0] - 1)},${n(cy[0] - 1)}) rectangle (${n(cx[1] + 1)},${n(cy[1] + 1)});`);
          }
          // the rounded rectangle, with quarter circles (as cubic curves) at the corners
          const L = x - w / 2; const R = x + w / 2; const B = y - h / 2; const T = y + h / 2;
          const k = r * 0.5523;
          const P = (px, py) => `(${n(px)},${n(py)})`;
          out.push(`\\draw[${lw()}] ${P(L + r, B)} -- ${P(R - r, B)} .. controls ${P(R - r + k, B)} and ${P(R, B + r - k)} .. ${P(R, B + r)}` +
            ` -- ${P(R, T - r)} .. controls ${P(R, T - r + k)} and ${P(R - r + k, T)} .. ${P(R - r, T)}` +
            ` -- ${P(L + r, T)} .. controls ${P(L + r - k, T)} and ${P(L, T - r + k)} .. ${P(L, T - r)}` +
            ` -- ${P(L, B + r)} .. controls ${P(L, B + r - k)} and ${P(L + r - k, B)} .. ${P(L + r, B)};`);
          if (part) out.push('\\end{scope}');
          i = e; drew = true; continue;
        }
        if (name === 'makebox' || name === 'framebox' || name === 'dashbox') {
          let k = j;
          if (name === 'dashbox') k = group(s, k)[1];
          const d = pair(s, k);
          if (!d) break; // \makebox{…} without a size is text
          const [pos, e1] = opt(s, d[2]);
          const [text, e2] = group(s, e1);
          box(x, y, d[0] * u, d[1] * u, pos, text, name === 'framebox' ? 'frame' : name === 'dashbox' ? 'dash' : null);
          i = e2; drew = true; continue;
        }
        if (name === 'thicklines' || name === 'thinlines') { thick = name === 'thicklines'; i = j; continue; }
        break;
      }
      if (!drew || i < s.length) {
        // anything else is a box of text set with its left end on the baseline
        const text = s.slice(drew ? i : 0).trim();
        if (text) {
          if (/\\(?:put|multiput|qbezier|bezier)(?![A-Za-z])/.test(text)) run(text, x, y);
          // a figure takes no room of its own: the picture's size is what LaTeX lays out
          else if (/\\includegraphics/.test(text)) {
            figureAt.push([x, y]);
            figures.push(`\\node[inner sep=0pt,anchor=base west,overlay] at (${n(x)},${n(y)}) {${text}};`);
          }
          else out.push(`\\node[inner sep=0pt,anchor=base west] at (${n(x)},${n(y)}) {${text}};`);
        }
      }
    };
    // the commands of a picture (or of a \put's content), with the origin at (ox, oy)
    const run = (s, ox, oy) => {
      let i = 0;
      while (i < s.length) {
        const k = s.indexOf('\\', i);
        if (k < 0) break;
        const m = /^\\([A-Za-z]+)(?![A-Za-z])/.exec(s.slice(k));
        if (!m) { i = k + 2; continue; }
        let j = k + m[0].length;
        switch (m[1]) {
          case 'put': {
            const p = pair(s, j);
            if (!p) { i = j; break; }
            const [obj, e] = group(s, p[2]);
            object(obj, ox + p[0] * u, oy + p[1] * u);
            i = e;
            break;
          }
          case 'multiput': {
            const p = pair(s, j);
            const d = p && pair(s, p[2]);
            if (!d) { i = j; break; }
            const [count, e1] = group(s, d[2]);
            const [obj, e2] = group(s, e1);
            const times = Math.min(200, parseInt(count, 10) || 0);
            for (let t = 0; t < times; t++) object(obj, ox + (p[0] + t * d[0]) * u, oy + (p[1] + t * d[1]) * u);
            i = e2;
            break;
          }
          case 'qbezier': case 'bezier': {
            if (m[1] === 'bezier') j = group(s, j)[1]; // the number of points
            const a = pair(s, j);
            const b = a && pair(s, a[2]);
            const c = b && pair(s, b[2]);
            if (!c) { i = j; break; }
            const P = (q) => `(${n(ox + q[0] * u)},${n(oy + q[1] * u)})`;
            // a quadratic Bézier as TikZ's cubic: controls two thirds of the way to the middle point
            const c1 = [a[0] + (2 / 3) * (b[0] - a[0]), a[1] + (2 / 3) * (b[1] - a[1])];
            const c2 = [c[0] + (2 / 3) * (b[0] - c[0]), c[1] + (2 / 3) * (b[1] - c[1])];
            out.push(`\\draw[${lw()}] ${P(a)} .. controls ${P(c1)} and ${P(c2)} .. ${P(c)};`);
            i = c[2];
            break;
          }
          case 'thicklines': case 'thinlines':
            thick = m[1] === 'thicklines';
            i = j;
            break;
          case 'linethickness': i = group(s, j)[1]; break;
          case 'setlength': {
            const [what, e1] = group(s, j);
            const [size, e2] = group(s, e1);
            if (/^\s*\\unitlength\s*$/.test(what)) {
              const pt = picLength(size, u);
              if (pt) u = pt;
              else if (unread) unread.push(size.trim());
            }
            i = e2;
            break;
          }
          default: i = j;
        }
      }
    };
    let s = String(body);
    // the size and the lower left corner
    const size = pair(s, 0);
    let x0 = 0; let y0 = 0; let w = 0; let h = 0;
    if (size) {
      w = size[0]; h = size[1];
      s = s.slice(size[2]);
      const corner = pair(s, 0);
      if (corner) { x0 = corner[0]; y0 = corner[1]; s = s.slice(corner[2]); }
    }
    const unit0 = u;
    run(s.replace(/(^|[^\\])%.*$/gm, '$1'), 0, 0);
    // the picture's own box, so it takes the room LaTeX gives it
    const box0 = `\\path (${n(x0 * unit0)},${n(y0 * unit0)}) rectangle (${n((x0 + w) * unit0)},${n((y0 + h) * unit0)});`;
    // a figure placed in the picture may be a whole page with the drawing in its
    // corner (TeX lets the rest hang out unseen): figures are cut to the picture's
    // size, with a tenth of it to spare so one a little wider still shows whole.
    // They are drawn first, in a scope of their own, so labels and lines are not cut.
    const mf = Math.max(6, 0.1 * Math.max(w, h) * unit0);
    let figs = figures.join('\n');
    if (figs && size && w > 0 && h > 0) {
      figs = `\\begin{scope}\\clip (${n(x0 * unit0 - mf)},${n(y0 * unit0 - mf)}) rectangle (${n((x0 + w) * unit0 + mf)},${n((y0 + h) * unit0 + mf)});\n${figs}\n\\end{scope}`;
      // a figure put a little below or left of the picture (\put(0,-0.1cm){…}) hangs
      // out of it, as in TeX: the picture takes that room too, up to the cut
      const left = Math.max(x0 * unit0 - mf, Math.min(x0 * unit0, ...figureAt.map((p) => p[0])));
      const low = Math.max(y0 * unit0 - mf, Math.min(y0 * unit0, ...figureAt.map((p) => p[1])));
      if (left < x0 * unit0 || low < y0 * unit0) figs += `\n\\path (${n(left)},${n(low)}) rectangle (${n(x0 * unit0)},${n(y0 * unit0)});`;
    }
    return `[x=1pt,y=1pt]${size ? box0 : ''}${figs ? figs + '\n' : ''}${out.join('\n')}`;
  }

  // ---------------------------------------------------------------------------
  // pgfplots: an axis and its plots written out as TikZ (lines, marks, ticks,
  // labels, legend) in cm, for the parser above to draw. Covers the common
  // cases: coordinates, inline tables, expressions, \closedcycle, log axes,
  // bar plots, legends, groupplots. A plot it cannot read (a table from a
  // file, 3D) is left out and the picture marked as drawn in part.
  // ---------------------------------------------------------------------------

  const AXIS_ENV = /\\begin\s*\{(axis|semilogyaxis|semilogxaxis|loglogaxis|groupplot)\}/;
  // pgfplots' default cycle list and bar cycle list
  const CYCLE = [
    ['blue', '*'], ['red', 'square*'], ['brown!60!black', 'otimes*'], ['black', 'star'], ['blue', 'diamond*'],
    ['red', '*', 'densely dashed'], ['brown!60!black', 'square*', 'densely dashed'], ['black', 'otimes*', 'densely dashed'], ['blue', 'star', 'densely dashed'],
  ];
  const BAR_CYCLE = [['blue', 'blue!30!white'], ['red', 'red!30!white'], ['brown!60!black', 'brown!30!white'], ['black', 'gray']];
  const MARK_R = 0.07; // cm, pgfplots' mark size 2pt
  const TIKZ_DRAW_KEYS = /^(?:solid|dashed|dotted|densely dashed|densely dotted|loosely dashed|loosely dotted|dashdotted|densely dashdotted|loosely dashdotted|dash pattern|ultra thin|very thin|thin|semithick|thick|very thick|ultra thick|line width|opacity|draw opacity|fill opacity|pattern|pattern color|line cap|line join|smooth|tension|rounded corners|->|<-|<->|-stealth|-latex|-Latex|-Stealth)$/;

  function pgfNum(t) {
    const v = String(t).trim();
    if (!/^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?$/i.test(v)) {
      try { return evaluate(v).v; } catch (e) { return NaN; }
    }
    return parseFloat(v);
  }

  /** Rows of a table written in the picture (header line first, or numbers only). */
  function pgfTable(text, opts) {
    const comma = /col sep\s*=\s*comma/.test(opts || '') || (!/\t| {2}/.test(text) && /,/.test(text.split('\n').find((l) => l.trim()) || ''));
    const lines = text.replace(/\\\\/g, '\n').split('\n').map((l) => l.replace(/(^|[^\\])%.*$/, '$1').trim()).filter((l) => l && l[0] !== '#');
    if (!lines.length) return null;
    const split = (l) => (comma ? l.split(',') : l.split(/\s+/)).map((c) => c.trim());
    let head = split(lines[0]);
    let rows = lines;
    if (head.some((c) => isNaN(parseFloat(c)))) rows = lines.slice(1);
    else head = head.map((_, k) => String(k));
    return { head, rows: rows.map(split) };
  }

  function niceTicks(lo, hi, want) {
    const span = hi - lo;
    if (!(span > 0)) return [lo];
    const raw = span / want;
    const mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const step = [1, 2, 2.5, 5, 10].map((f) => f * mag).find((st) => span / st <= want + 0.5) || 10 * mag;
    const out = [];
    for (let v = Math.ceil(lo / step - 1e-9) * step; v <= hi + step * 1e-9 && out.length < 40; v += step) out.push(Math.abs(v) < step * 1e-9 ? 0 : v);
    return out;
  }

  function tickLabel(v, log) {
    if (log) {
      const e = Math.round(Math.log10(v));
      if (Math.abs(v / Math.pow(10, e) - 1) < 1e-6) return `$10^{${e}}$`;
      if (v >= 1e-3 && v < 1e5) return `$${Math.round(v * 1e4) / 1e4}$`;
      const f = Math.floor(Math.log10(v));
      return `$${Math.round((v / Math.pow(10, f)) * 100) / 100}\\cdot 10^{${f}}$`;
    }
    const a = Math.abs(v);
    if (a && (a >= 1e5 || a < 1e-3)) {
      const e = Math.floor(Math.log10(a));
      const m = Math.round((v / Math.pow(10, e)) * 100) / 100;
      return `$${m === 1 ? '' : m === -1 ? '-' : m + '\\cdot '}10^{${e}}$`;
    }
    return `$${String(Math.round(v * 1e6) / 1e6)}$`;
  }

  /** A plot mark at (x, y) in cm, as TikZ. */
  function markTikz(kind, x, y, col, size) {
    const r = size || MARK_R;
    const at = `(${round(x)},${round(y)})`;
    const P = (dx, dy) => `(${round(x + dx * r)},${round(y + dy * r)})`;
    switch (kind) {
      case '*': return `\\fill[${col}] ${at} circle (${round(r)});`;
      case 'o': return `\\draw[${col},solid] ${at} circle (${round(r)});`;
      case 'square*': return `\\fill[${col}] ${P(-1, -1)} rectangle ${P(1, 1)};`;
      case 'square': return `\\draw[${col},solid] ${P(-1, -1)} rectangle ${P(1, 1)};`;
      case 'triangle*': return `\\fill[${col}] ${P(0, 1.2)} -- ${P(-1.04, -0.6)} -- ${P(1.04, -0.6)} -- cycle;`;
      case 'triangle': return `\\draw[${col},solid] ${P(0, 1.2)} -- ${P(-1.04, -0.6)} -- ${P(1.04, -0.6)} -- cycle;`;
      case 'diamond*': return `\\fill[${col}] ${P(0, 1.3)} -- ${P(0.9, 0)} -- ${P(0, -1.3)} -- ${P(-0.9, 0)} -- cycle;`;
      case 'diamond': return `\\draw[${col},solid] ${P(0, 1.3)} -- ${P(0.9, 0)} -- ${P(0, -1.3)} -- ${P(-0.9, 0)} -- cycle;`;
      case 'x': return `\\draw[${col},solid] ${P(-1, -1)} -- ${P(1, 1)} ${P(-1, 1)} -- ${P(1, -1)};`;
      case '+': return `\\draw[${col},solid] ${P(-1, 0)} -- ${P(1, 0)} ${P(0, -1)} -- ${P(0, 1)};`;
      case '|': return `\\draw[${col},solid] ${P(0, -1)} -- ${P(0, 1)};`;
      case '-': return `\\draw[${col},solid] ${P(-1, 0)} -- ${P(1, 0)};`;
      case 'star': return `\\draw[${col},solid] ${P(0, 1)} -- ${P(0, -1)} ${P(-0.95, 0.31)} -- ${P(0.95, -0.31)} ${P(-0.59, -0.81)} -- ${P(0.59, 0.81)};`;
      case 'otimes*': case 'otimes':
        return `\\draw[${col},solid${kind === 'otimes*' ? `,fill=${col}!20!white` : ''}] ${at} circle (${round(r)}); \\draw[${col},solid] ${P(-0.7, -0.7)} -- ${P(0.7, 0.7)} ${P(-0.7, 0.7)} -- ${P(0.7, -0.7)};`;
      case 'oplus*': case 'oplus':
        return `\\draw[${col},solid] ${at} circle (${round(r)}); \\draw[${col},solid] ${P(-1, 0)} -- ${P(1, 0)} ${P(0, -1)} -- ${P(0, 1)};`;
      default: return `\\fill[${col}] ${at} circle (${round(r)});`;
    }
  }

  /** Options of an axis or a plot as [key, value] pairs, with style={…} lists opened. */
  function pgfOpts(text) {
    const out = [];
    for (const o of splitTop(text || '', ',')) {
      if (!o.trim()) continue;
      const [k, v] = keyVal(o);
      if (k === 'style' && v) out.push(...pgfOpts(v));
      // every axis plot/.append style={…}: options for each plot, kept as one entry
      else if (/^every axis plot( post)?\/\.(append )?style$/.test(k) && v) out.push(['every axis plot', unbrace(v)]);
      else out.push([k, v]);
    }
    return out;
  }

  // --- one axis environment as TikZ: plots, ticks, legends -------------------

  /**
   * One axis environment (its options and body) as TikZ, its lower left
   * corner at (ox, oy) cm. Returns { tikz, partial }.
   */
  function axisTikz(env, optText, body, ox, oy, tables, styles) {
    const o = Object.create(null);
    const axisOptions = pgfOpts([styles, optText].filter(Boolean).join(','));
    for (const [k, v] of axisOptions) {
      if (k === 'every axis plot') o[k] = o[k] ? `${o[k]},${v}` : v;
      else o[k] = v === null ? true : v;
    }
    let partial = false;
    const len = (v, dflt) => { if (v === undefined || v === true) return dflt; try { const r = evaluate(v); return r.unit ? r.v : r.v * 0.03515; } catch (e) { return dflt; } };
    const W = Math.max(2, len(o.width, 8.47) - (o['scale only axis'] ? 0 : 1.6));
    const H = Math.max(1.5, len(o.height, 7.3) - (o['scale only axis'] ? 0 : 1.3));
    const xlog = env === 'loglogaxis' || env === 'semilogxaxis' || o.xmode === 'log';
    const ylog = env === 'loglogaxis' || env === 'semilogyaxis' || o.ymode === 'log';
    // Dropping uncertainty or drawing stacked bars as ordinary lines changes
    // what the data say. Mark the axis unsupported rather than approximating it.
    const unqualified = (k) => k.replace(/^\/?pgfplots\//, '');
    // stack plots=false switches stacking off, so only a real direction counts.
    const stacked = (k, v) => /^[xy]bar stacked$/.test(unqualified(k))
      || (unqualified(k) === 'stack plots' && /^[xy]$/.test(String(v).trim()));
    const unsupportedPlotOptions = (pairs) => {
      let inErrorBars = false;
      const directions = Object.create(null);
      for (const [key, v] of pairs) {
        const k = unqualified(key);
        if (stacked(k, v)) return true;
        if (k.endsWith('/.cd')) inErrorBars = k === 'error bars/.cd';
        const dir = /^(error bars\/)?([xyz]) dir$/.exec(k);
        if (dir && (dir[1] || inErrorBars)) directions[dir[2]] = v;
      }
      // A style, error magnitude, or "none" direction doesn't enable error bars.
      return Object.values(directions).some((v) => /^(plus|minus|both)$/.test(String(v).trim()));
    };
    // omit: the whole picture falls back, so no half-drawn picture or empty groupplot cell is left
    const omitAxis = () => ({ tikz: '', partial: true, omit: true, size: [W, H] });
    if (unsupportedPlotOptions(axisOptions) || unsupportedPlotOptions(pgfOpts(o['every axis plot']))) return omitAxis();
    const bars = o.ybar !== undefined ? 'y' : o.xbar !== undefined ? 'x' : null;
    const symbolic = o['symbolic x coords'] ? splitTop(unbrace(String(o['symbolic x coords'])), ',').map((t) => t.trim()) : null;
    const xOf = (t) => (symbolic ? symbolic.indexOf(String(t).trim()) : pgfNum(t));
    const domainOf = (v) => { const m = /^\s*([^:]+):([^:]+)\s*$/.exec(v || ''); return m ? [pgfNum(m[1]), pgfNum(m[2])] : null; };

    // the plots: their points first, so the limits can follow the data
    const plots = [];
    const legend = [];
    if (o['legend entries'] !== undefined && o['legend entries'] !== true) legend.push(...splitTop(unbrace(String(o['legend entries'])), ',').map((t) => unbrace(t.trim())));
    let rest = '';
    let cycle = 0;
    const re = /\\(addplot(?![A-Za-z@\d])\+?|addplot3|legend|addlegendentry|closedcycle)(?![A-Za-z@])|\\pgfplotsextra\b/g;
    let last = 0;
    let m;
    while ((m = re.exec(body))) {
      rest += body.slice(last, m.index);
      let i = m.index + m[0].length;
      if (m[1] === 'legend') {
        i = skipWs(body, i);
        if (body[i] === '{') {
          const e = matchGroup(body, i);
          const items = splitTop(body.slice(i + 1, e - 1), /\\\\/.test(body.slice(i + 1, e - 1)) ? '\\\\' : ',').map((t) => t.trim());
          while (items.length && !items[items.length - 1]) items.pop();
          legend.length = 0;
          legend.push(...items);
          i = e;
        }
        re.lastIndex = last = i;
        continue;
      }
      if (m[1] === 'addlegendentry') {
        i = skipWs(body, i);
        if (body[i] === '[') i = matchGroup(body, i);
        i = skipWs(body, i);
        if (body[i] === '{') { const e = matchGroup(body, i); const p = plots.filter((q) => !q.forget); legend[p.length - 1] = body.slice(i + 1, e - 1).trim(); i = e; }
        re.lastIndex = last = i;
        continue;
      }
      if (m[1] === 'closedcycle') { if (plots.length) plots[plots.length - 1].closed = true; re.lastIndex = last = i; continue; }
      if (m[0] === '\\pgfplotsextra') {
        const j = skipWs(body, i);
        partial = true;
        re.lastIndex = last = body[j] === '{' ? matchGroup(body, j) : i;
        continue;
      }
      // \addplot[+][options] source ;
      const end = statementEnd(body, i);
      let s = body.slice(i, end).trim();
      re.lastIndex = last = end + 1;
      if (m[1] === 'addplot3') { partial = true; continue; }
      let opts = '';
      if (s[0] === '[') { const e = matchGroup(s, 0); opts = s.slice(1, e - 1); s = s.slice(e).trim(); }
      if (/\\closedcycle\s*$/.test(s)) s = s.replace(/\\closedcycle\s*$/, '').trim();
      const closed = /\\closedcycle/.test(body.slice(i, end));
      const po = Object.create(null);
      const plotOptions = pgfOpts(opts);
      if (unsupportedPlotOptions(plotOptions)) return omitAxis();
      for (const [k, v] of plotOptions) po[k] = v === null ? true : v;
      const plot = { plus: m[1] === 'addplot+', po, opts, pts: [], closed, forget: po['forget plot'] !== undefined, labels: [], breaks: new Set() };
      const jump = /^jump$/.test(String(po['unbounded coords'] || o['unbounded coords'] || ''));
      let pts = null;
      const coordsM = /^coordinates\s*\{/.exec(s);
      const tableM = /^table\s*(\[[^\]]*(?:\[[^\]]*\][^\]]*)*\])?\s*/.exec(s);
      if (coordsM) {
        const e = matchGroup(s, coordsM[0].length - 1);
        const inner = s.slice(coordsM[0].length, e - 1);
        if (/\)(?:\s*\[[^\]]*\])?\s*(?:\+-|\+=|-=)\s*\(/.test(inner)) return omitAxis();
        pts = [];
        for (const c of inner.matchAll(/\(([^()]*)\)(?:\s*\[([^\]]*)\])?/g)) {
          const [a, b] = splitTop(c[1], ',');
          if (b === undefined) continue;
          const x = xOf(a);
          const y = symbolic && o['symbolic y coords'] ? NaN : pgfNum(b);
          if (isFinite(x) && isFinite(y)) pts.push([x, y]);
          else if (jump && pts.length) plot.breaks.add(pts.length);
        }
      } else if (tableM) {
        const topts = tableM[1] ? tableM[1].slice(1, -1) : '';
        let src = s.slice(tableM[0].length).trim();
        let data = null;
        if (src[0] === '{') src = s.slice(tableM[0].length).trim().slice(1, matchGroup(src, 0) - 1);
        const name = src.trim();
        if (tables[name]) data = tables[name];
        else if ((/\n/.test(src) || /\\\\/.test(src)) && /\d/.test(src)) data = pgfTable(src, topts);
        if (!data) { partial = true; plots.push(plot); continue; }
        const to = Object.create(null);
        for (const [k, v] of pgfOpts(topts)) to[k] = v;
        const col = (key, index, dflt) => {
          if (to[key] !== undefined) { const c = data.head.indexOf(unbrace(to[key])); if (c >= 0) return c; }
          if (to[index] !== undefined) return parseInt(to[index], 10);
          return dflt;
        };
        if (Object.keys(to).some((k) => /^(?:table\/)?[xyz] error\b/.test(unqualified(k)))) return omitAxis();
        const cx = col('x', 'x index', 0);
        const cy = col('y', 'y index', 1);
        const expr = to['y expr'] || to['x expr'] ? to : null;
        pts = [];
        for (const r of data.rows) {
          let x = xOf(r[cx]);
          let y = pgfNum(r[cy]);
          if (expr) {
            const sub = (t) => t.replace(/\\thisrow\s*\{([^}]*)\}/g, (_, c) => `(${r[data.head.indexOf(c.trim())]})`).replace(/\\thisrowno\s*\{(\d+)\}/g, (_, c) => `(${r[+c]})`);
            try { if (to['x expr']) x = evaluate(sub(to['x expr'])).v; if (to['y expr']) y = evaluate(sub(to['y expr'])).v; } catch (e) { x = NaN; }
          }
          if (isFinite(x) && isFinite(y)) pts.push([x, y]);
          else if (jump && pts.length) plot.breaks.add(pts.length);
        }
      } else if (/^fill between\b/.test(s)) {
        // fillbetween: the region between two named plots
        const of = /of\s*=\s*([^\],]+?)\s+and\s+([^\],]+?)\s*(?:[\],]|$)/.exec(s);
        if (!of) { partial = true; plots.push(plot); continue; }
        plot.between = [of[1].trim(), of[2].trim()];
        plot.forget = true;
        plots.push(plot);
        continue;
      } else if (/^graphics\b/.test(s)) {
        // a picture placed in the axis (\addplot graphics[xmin=…,ymax=…]{heatmap.png})
        const gm = /^graphics\s*(?:\[([^\]]*)\])?\s*\{([^{}]*)\}/.exec(s);
        if (!gm) { partial = true; continue; }
        const go = Object.create(null);
        for (const [k, v] of pgfOpts(gm[1] || '')) go[k] = v;
        plot.graphics = { file: gm[2].trim(), at: ['xmin', 'xmax', 'ymin', 'ymax'].map((k) => pgfNum(go[k])), opts: go.includegraphics ? unbrace(String(go.includegraphics)).replace(/(^|,)\s*(?:scale|width|height)\s*=[^,]*/g, '') : '' };
        plot.forget = true;
        plots.push(plot);
        continue;
      } else {
        // an expression {f(x)}, expression {…}, or a parametric curve ({x(t)},{y(t)})
        let exprs = null;
        const ex = /^(?:expression\s*)?\{/.exec(s);
        if (ex) exprs = [null, s.slice(ex[0].length, matchGroup(s, ex[0].length - 1) - 1)];
        else if (s[0] === '(') { const parts = splitTop(s.slice(1, matchGroup(s, 0) - 1), ','); if (parts.length === 2) exprs = parts.map(unbrace); }
        if (!exprs) { partial = true; plots.push(plot); continue; }
        const dom = domainOf(po.domain) || domainOf(o.domain) || [-5, 5];
        const n = Math.min(400, Math.max(2, parseInt(po.samples || o.samples || 25, 10) || 25));
        const variable = (po.variable || o.variable || 'x').replace(/^\\/, '');
        const at = (t, v) => evaluate(t.replace(new RegExp(`\\\\?(?<![A-Za-z_])${variable}(?![A-Za-z0-9_])`, 'g'), `(${v})`)).v;
        pts = [];
        // an undefined sample (sqrt(x) for x < 0) leaves a gap in the curve, as in pgfplots
        let gap = false;
        let failed = 0;
        for (let k = 0; k < n; k++) {
          const v = dom[0] + ((dom[1] - dom[0]) * k) / (n - 1);
          let x = NaN;
          let y = NaN;
          try {
            x = exprs[0] === null ? v : at(exprs[0], v);
            y = at(exprs[1], v);
          } catch (e) { failed++; }
          if (isFinite(x) && isFinite(y)) {
            if (gap && pts.length) plot.breaks.add(pts.length);
            pts.push([x, y]);
            gap = false;
          } else gap = true;
        }
        if (failed === n) partial = true;
      }
      plot.pts = pts || [];
      plots.push(plot);
    }
    rest += body.slice(last);

    // bar direction per plot (\addplot[xbar] in a plain axis too), else the axis's
    const barDir = (p) => (p.po.xbar !== undefined ? 'x' : p.po.ybar !== undefined ? 'y' : bars);
    const dirs = new Set(plots.map(barDir).filter(Boolean));
    // limits
    const all = plots.flatMap((p) => (p.graphics ? [[p.graphics.at[0], p.graphics.at[2]], [p.graphics.at[1], p.graphics.at[3]]].filter((q) => q.every(isFinite)) : p.pts)).filter((p) => (!xlog || p[0] > 0) && (!ylog || p[1] > 0));
    const lim = (ax, k, log) => {
      if (o[ax + 'min'] !== undefined && o[ax + 'max'] !== undefined) return [pgfNum(o[ax + 'min']), pgfNum(o[ax + 'max'])];
      let lo = all.length ? Math.min(...all.map((p) => p[k])) : 0;
      let hi = all.length ? Math.max(...all.map((p) => p[k])) : 1;
      if (dirs.has(k ? 'y' : 'x') && !log) { lo = Math.min(lo, 0); hi = Math.max(hi, 0); }
      if (o[ax + 'min'] !== undefined) lo = pgfNum(o[ax + 'min']);
      if (o[ax + 'max'] !== undefined) hi = pgfNum(o[ax + 'max']);
      if (lo === hi) { if (log) { lo /= 10; hi *= 10; } else { lo -= 1; hi += 1; } }
      // enlarged a little where the data sets the limits (pgfplots' enlargelimits for bars and symbols)
      const enl = o[`enlarge ${ax} limits`] !== undefined ? o[`enlarge ${ax} limits`] : o.enlargelimits;
      const f = enl === undefined ? (symbolic || (dirs.has(ax === 'x' ? 'y' : 'x')) ? 0.1 : 0) : enl === 'false' ? 0 : enl === true || enl === 'true' ? 0.1 : parseFloat(enl) || 0;
      if (f) {
        if (log) { const a = Math.log10(lo); const b = Math.log10(hi); lo = Math.pow(10, a - (b - a) * f); hi = Math.pow(10, b + (b - a) * f); }
        else { const d = (hi - lo) * f; if (o[ax + 'min'] === undefined) lo -= d; if (o[ax + 'max'] === undefined) hi += d; }
      }
      return [lo, hi];
    };
    const [x0, x1] = lim('x', 0, xlog);
    const [y0, y1] = lim('y', 1, ylog);
    const tx = (v) => (xlog ? Math.log10(v) : v);
    const ty = (v) => (ylog ? Math.log10(v) : v);
    // x dir=reverse / y dir=reverse: the axis runs from right to left (top to bottom)
    const xrev = /^reverse$/.test(String(o['x dir'] || ''));
    const yrev = /^reverse$/.test(String(o['y dir'] || ''));
    const X = (v) => { const f = (tx(v) - tx(x0)) / (tx(x1) - tx(x0) || 1); return (xrev ? 1 - f : f) * W; };
    const Y = (v) => { const f = (ty(v) - ty(y0)) / (ty(y1) - ty(y0) || 1); return (yrev ? 1 - f : f) * H; };
    const r3 = (v) => round(v);
    const out = [];
    const lines = o['axis lines'] || o['axis lines*'] || 'box';
    const hidden = o['hide axis'] !== undefined;
    const fontScale = /\\tiny/.test(o.font || '') ? 0.5 : /\\scriptsize/.test(o.font || '') ? 0.7 : /\\footnotesize/.test(o.font || '') ? 0.8 : /\\small/.test(o.font || '') ? 0.9 : 1;
    const font = fontScale === 1 ? '' : `,font=${{ 0.5: '\\tiny', 0.7: '\\scriptsize', 0.8: '\\footnotesize', 0.9: '\\small' }[fontScale]}`;

    // ticks
    const ticksOf = (ax, lo, hi, log) => {
      const given = o[ax + 'tick'];
      if (o.ticks === 'none' || given === '\\empty' || given === '{}' || given === '' || o[ax + 'majorticks'] === 'false') return [];
      if (given === 'data') return [...new Set(plots.flatMap((p) => p.pts.map((q) => q[ax === 'x' ? 0 : 1])))].sort((a, b) => a - b);
      if (given !== undefined && given !== true) return expandList(unbrace(String(given))).map((t) => (ax === 'x' ? xOf(t) : pgfNum(t))).filter((v) => isFinite(v));
      if (symbolic && ax === 'x') return symbolic.map((_, k) => k).filter((k) => k >= lo && k <= hi);
      if (log) {
        const a = Math.ceil(Math.log10(lo) - 1e-9);
        const b = Math.floor(Math.log10(hi) + 1e-9);
        const step = Math.max(1, Math.ceil((b - a + 1) / 7));
        const t = [];
        for (let e = a; e <= b; e += step) t.push(Math.pow(10, e));
        return t;
      }
      return niceTicks(lo, hi, (ax === 'x' ? W : H) > 4 ? 5 : 4);
    };
    const xAll = ticksOf('x', x0, x1, xlog);
    const yAll = ticksOf('y', y0, y1, ylog);
    const xIn = (v) => X(v) > -1e-6 && X(v) < W + 1e-6;
    const yIn = (v) => Y(v) > -1e-6 && Y(v) < H + 1e-6;
    const xt = xAll.filter(xIn);
    const yt = yAll.filter(yIn);
    // labels go with the ticks as given, before ticks outside the axis are dropped
    const labelsOf = (ax, ticks, log) => {
      const given = o[ax + 'ticklabels'];
      if (given !== undefined && given !== true) { const l = splitTop(unbrace(String(given)), ',').map((t) => t.trim()); return ticks.map((_, k) => l[k] || ''); }
      if (o[ax + 'ticklabel'] !== undefined && /\\empty|^\{?\}?$/.test(String(o[ax + 'ticklabel']))) return ticks.map(() => '');
      if (symbolic && ax === 'x') return ticks.map((v) => symbolic[v] || '');
      return ticks.map((v) => tickLabel(v, log));
    };
    const xl = labelsOf('x', xAll, xlog).filter((_, k) => xIn(xAll[k]));
    const yl = labelsOf('y', yAll, ylog).filter((_, k) => yIn(yAll[k]));
    // where the axes cross for axis lines=middle/center
    const midX = lines === 'middle' || lines === 'center' ? Math.min(Math.max(X(xlog ? 1 : 0), 0), W) : 0;
    const midY = lines === 'middle' || lines === 'center' ? Math.min(Math.max(Y(ylog ? 1 : 0), 0), H) : 0;

    // grid
    const grid = o.grid || (o.xmajorgrids !== undefined || o.ymajorgrids !== undefined ? 'some' : null);
    if (grid && grid !== 'none' && !hidden) {
      const gs = o['grid style'] || o['major grid style'] || 'gray!30';
      for (const v of xt) if (grid !== 'some' || o.xmajorgrids !== undefined) out.push(`\\draw[${gs},line width=0.3pt] (${r3(X(v))},0) -- (${r3(X(v))},${r3(H)});`);
      for (const v of yt) if (grid !== 'some' || o.ymajorgrids !== undefined) out.push(`\\draw[${gs},line width=0.3pt] (0,${r3(Y(v))}) -- (${r3(W)},${r3(Y(v))});`);
    }

    // plots, cut to the axis box
    const clipAt = out.length;
    out.push(`\\begin{scope}\\clip (0,0) rectangle (${r3(W)},${r3(H)});`);
    const barPlots = plots.filter((p) => barDir(p));
    const barW = len(o['bar width'], 0.35);
    const styleOf = (p, k) => {
      let col = 'black';
      let mark = 'none';
      const extra = [];
      let fill = null;
      const isBar = barPlots.includes(p);
      if (!p.opts.trim() || p.plus) {
        const c = isBar ? BAR_CYCLE[k % BAR_CYCLE.length] : CYCLE[k % CYCLE.length];
        col = c[0];
        if (isBar) fill = c[1]; else { mark = c[1]; if (c[2]) extra.push(c[2]); }
      }
      let only = false;
      let noDraw = false;
      const plotOpts = [o['every axis plot'], p.opts].filter(Boolean).join(',');
      for (const [key, v] of pgfOpts(plotOpts)) {
        if (key === 'draw' && v === 'none') noDraw = true;
        else if (key === 'color' || key === 'draw') { if (v && v !== 'none') col = v; }
        else if (key === 'fill') fill = v || col;
        else if (key === 'mark') mark = v || 'none';
        else if (key === 'no marks' || key === 'no markers') mark = 'none';
        else if (key === 'only marks') only = true;
        else if (isColor(key)) col = key;
        else if (TIKZ_DRAW_KEYS.test(key)) extra.push(v === null ? key : `${key}=${v}`);
      }
      // only marks with no marker of its own: pgfplots draws its default dot
      if (only && mark === 'none' && !/(?:^|,)\s*mark\s*=/.test(plotOpts)) mark = '*';
      return { col, mark, extra, fill, only, isBar, noDraw };
    };
    let plotIndex = 0;
    const shown = [];
    const marks = [];
    const graphics = [];
    for (const p of plots) {
      const st = styleOf(p, plotIndex);
      plotIndex++;
      const kept = [];
      const jumps = /^jump$/.test(String(p.po['unbounded coords'] || o['unbounded coords'] || ''));
      p.pts.forEach((q, i) => {
        if ((!xlog || q[0] > 0) && (!ylog || q[1] > 0)) kept.push([[X(q[0]), Y(q[1])], i]);
        else if (jumps && p.breaks) p.breaks.add(i + 1);
      });
      const pts = kept.map((k) => k[0]);
      // the line's pieces between gaps (undefined samples, unbounded coords=jump)
      const pieces = [[]];
      for (const [q, i] of kept) {
        if (p.breaks && p.breaks.has(i) && pieces[pieces.length - 1].length) pieces.push([]);
        pieces[pieces.length - 1].push(q);
      }
      if (!p.forget) shown.push(st);
      if (p.graphics) {
        const [a, b, c, d] = p.graphics.at;
        if ([a, b, c, d].every(isFinite)) {
          // on a reversed axis the picture is not mirrored here: drawn in its box, marked as not exact
          if (xrev || yrev) partial = true;
          graphics.push(`\\node[anchor=south west,inner sep=0] at (${r3(Math.min(X(a), X(b)))},${r3(Math.min(Y(c), Y(d)))}) {\\includegraphics[${p.graphics.opts ? p.graphics.opts.replace(/^,/, '') + ',' : ''}width=${r3(Math.abs(X(b) - X(a)))}cm,height=${r3(Math.abs(Y(d) - Y(c)))}cm]{${p.graphics.file}}};`);
        }
        continue;
      }
      if (p.between) {
        const named = (n) => plots.find((q) => q.po['name path'] && unbrace(String(q.po['name path'])) === n);
        const A = named(p.between[0]);
        const B = named(p.between[1]);
        if (!A || !B || !A.pts.length || !B.pts.length) { partial = true; continue; }
        const side = (q) => q.pts.filter((t) => (!xlog || t[0] > 0) && (!ylog || t[1] > 0)).map((t) => `(${r3(X(t[0]))},${r3(Y(t[1]))})`);
        const opts = [st.fill ? `fill=${st.fill}` : `fill=${st.col === 'black' ? 'gray!30' : st.col}`].concat(st.extra).join(',');
        out.push(`\\fill[${opts}] ${side(A).join(' -- ')} -- ${side(B).reverse().join(' -- ')} -- cycle;`);
        continue;
      }
      if (!pts.length) continue;
      if (st.isBar) {
        const k = barPlots.indexOf(p);
        const off = (k - (barPlots.length - 1) / 2) * (barW + 0.07);
        const dir = barDir(p);
        const base = dir === 'x' ? X(xlog ? x0 : Math.max(x0, 0)) : Y(ylog ? y0 : Math.max(y0, 0));
        for (const q of pts) {
          const box = dir === 'x'
            ? `(${r3(base)},${r3(q[1] + off - barW / 2)}) rectangle (${r3(q[0])},${r3(q[1] + off + barW / 2)})`
            : `(${r3(q[0] + off - barW / 2)},${r3(base)}) rectangle (${r3(q[0] + off + barW / 2)},${r3(q[1])})`;
          out.push(`\\filldraw[draw=${st.noDraw ? 'none' : st.col},fill=${st.fill || st.col}${st.extra.length ? ',' + st.extra.join(',') : ''}] ${box};`);
        }
        continue;
      }
      const path = pts.map((q) => `(${r3(q[0])},${r3(q[1])})`);
      const smooth = st.extra.includes('smooth');
      const extra = st.extra.filter((e) => e !== 'smooth');
      if (p.closed) {
        // closed down to the x axis: filled (with a pattern, the hatching only)
        const base = Y(ylog ? y0 : Math.min(Math.max(0, y0), y1));
        const hatched = !st.fill && extra.some((e) => /^pattern/.test(e));
        const fillOpts = [`draw=${st.noDraw ? 'none' : st.col}`, hatched ? '' : `fill=${st.fill || st.col + '!20!white'}`].concat(extra).filter(Boolean).join(',');
        out.push(`\\${hatched ? 'draw' : 'filldraw'}[${fillOpts}] (${r3(pts[0][0])},${r3(base)}) -- ${path.join(' -- ')} -- (${r3(pts[pts.length - 1][0])},${r3(base)}) -- cycle;`);
      } else if (!st.only && !st.noDraw) {
        // draw=none: a helper path (for fill between), not drawn
        for (const piece of pieces) {
          if (piece.length < 2) continue;
          const pp = piece.map((q) => `(${r3(q[0])},${r3(q[1])})`);
          out.push(`\\draw[${[st.col].concat(extra).join(',')}] ${smooth ? `plot[smooth] coordinates {${pp.join(' ')}}` : pp.join(' -- ')};`);
        }
      }
      // marks are not cut at the box's edge (pgfplots draws them after the clip)
      if (st.mark !== 'none') for (const q of pts) if (q[0] > -0.01 && q[0] < W + 0.01 && q[1] > -0.01 && q[1] < H + 0.01) marks.push(markTikz(st.mark, q[0], q[1], st.col));
    }
    out.push('\\end{scope}', ...marks);
    // pictures go under the plots, cut to the box too
    if (graphics.length) out.splice(clipAt + 1, 0, ...graphics);

    // the axis lines and ticks
    if (!hidden) {
      const tick = 0.1;
      if (lines === 'box') out.push(`\\draw[line width=0.4pt] (0,0) rectangle (${r3(W)},${r3(H)});`);
      else if (lines === 'left') out.push(`\\draw[-stealth,line width=0.4pt] (0,0) -- (${r3(W + 0.2)},0);`, `\\draw[-stealth,line width=0.4pt] (0,0) -- (0,${r3(H + 0.2)});`);
      else if (lines === 'middle' || lines === 'center') out.push(`\\draw[-stealth,line width=0.4pt] (0,${r3(midY)}) -- (${r3(W + 0.2)},${r3(midY)});`, `\\draw[-stealth,line width=0.4pt] (${r3(midX)},0) -- (${r3(midX)},${r3(H + 0.2)});`);
      if (lines !== 'none') {
        xt.forEach((v, k) => {
          const x = r3(X(v));
          out.push(`\\draw[line width=0.4pt] (${x},${r3(midY)}) -- (${x},${r3(midY + tick)});`);
          if (lines === 'box') out.push(`\\draw[line width=0.4pt] (${x},${r3(H)}) -- (${x},${r3(H - tick)});`);
          if (xl[k]) out.push(`\\node[anchor=north,inner sep=2pt${font}] at (${x},${r3(midY)}) {${xl[k]}};`);
        });
        yt.forEach((v, k) => {
          const y = r3(Y(v));
          out.push(`\\draw[line width=0.4pt] (${r3(midX)},${y}) -- (${r3(midX + tick)},${y});`);
          if (lines === 'box') out.push(`\\draw[line width=0.4pt] (${r3(W)},${y}) -- (${r3(W - tick)},${y});`);
          if (yl[k]) out.push(`\\node[anchor=east,inner sep=2pt${font}] at (${r3(midX)},${y}) {${yl[k]}};`);
        });
      }
    }
    // a rough width in characters: a command (\lambda) is one, scripts are smaller
    const plain = (t) => {
      const u = String(t).replace(/\\(?:frac|tfrac|dfrac)\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, '$1').replace(/[_^]\s*(\{[^{}]*\}|\\?[A-Za-z0-9])/g, (_, g) => ' '.repeat(Math.ceil(g.replace(/[{}\\]/g, '').length * 0.6)));
      return u.replace(/\\(?:left|right|big|Big|bigg|Bigg|[,;:! ]|mathrm|mathbf|mathit|text|textbf|textit|operatorname|scriptsize|tiny|small|footnotesize|displaystyle)(?![A-Za-z])/g, '').replace(/\\[A-Za-z]+/g, 'x').replace(/[{}$]/g, '').length;
    };
    const yWidth = Math.max(0, ...yl.map((t) => plain(t))) * 0.17 * fontScale + 0.35;
    if (o.xlabel && o.xlabel !== true) out.push(`\\node[anchor=north${font}] at (${r3(W / 2)},${r3(-(xl.some(Boolean) ? 0.55 * fontScale + 0.15 : 0.15))}) {${unbrace(o.xlabel)}};`);
    if (o.ylabel && o.ylabel !== true) out.push(`\\node[rotate=90,anchor=south${font}] at (${r3(-yWidth)},${r3(H / 2)}) {${unbrace(o.ylabel)}};`);
    if (o.title && o.title !== true) out.push(`\\node[anchor=south${font}] at (${r3(W / 2)},${r3(H + 0.1)}) {${unbrace(o.title)}};`);

    // the legend: a box with a line (and mark) for each named plot
    const entries = shown.map((st, k) => ({ st, text: legend[k] })).filter((e) => e.text);
    if (entries.length) {
      const lineH = 0.45 * fontScale;
      const textW = Math.max(...entries.map((e) => plain(e.text))) * 0.17 * fontScale;
      const bw = 0.9 + textW + 0.2;
      const bh = entries.length * lineH + 0.15;
      const ls = String(o['legend style'] || '');
      const pos = o['legend pos'] || 'north east';
      const atM = /at\s*=\s*\{?\s*\(([^)]*)\)/.exec(ls);
      const anchorM = /anchor\s*=\s*([a-z ]+)/.exec(ls);
      let lx; let ly; let anchor = anchorM ? anchorM[1].trim() : pos;
      if (atM) { const [a, b] = splitTop(atM[1], ',').map(pgfNum); lx = a * W; ly = b * H; if (!anchorM) anchor = 'north east'; }
      else if (pos === 'outer north east') { lx = W + 0.2; ly = H; anchor = 'north west'; }
      else {
        lx = /west/.test(pos) ? 0.15 : /east/.test(pos) ? W - 0.15 : W / 2;
        ly = /north/.test(pos) ? H - 0.15 : /south/.test(pos) ? 0.15 : H / 2;
      }
      const left = /west/.test(anchor) ? lx : /east/.test(anchor) ? lx - bw : lx - bw / 2;
      const top = /north/.test(anchor) ? ly : /south/.test(anchor) ? ly + bh : ly + bh / 2;
      const frame = /draw\s*=\s*none/.test(ls) ? 'draw=none' : 'draw=black';
      out.push(`\\filldraw[${frame},fill=white,line width=0.4pt] (${r3(left)},${r3(top - bh)}) rectangle (${r3(left + bw)},${r3(top)});`);
      entries.forEach((e, k) => {
        const y = top - 0.1 - lineH * (k + 0.5);
        const st = e.st;
        if (st.isBar) out.push(`\\filldraw[draw=${st.col},fill=${st.fill || st.col}] (${r3(left + 0.25)},${r3(y - 0.1)}) rectangle (${r3(left + 0.55)},${r3(y + 0.1)});`);
        else {
          if (!st.only && !st.noDraw) out.push(`\\draw[${[st.col].concat(st.extra.filter((x) => x !== 'smooth')).join(',')}] (${r3(left + 0.15)},${r3(y)}) -- (${r3(left + 0.7)},${r3(y)});`);
          if (st.mark !== 'none') out.push(markTikz(st.mark, left + 0.425, y, st.col));
        }
        out.push(`\\node[anchor=west,inner sep=1pt${font}] at (${r3(left + 0.8)},${r3(y)}) {${e.text}};`);
      });
    }

    // what else the axis holds (\draw, \node, \fill …), its axis coordinates moved into place
    const mapCoord = (inner) => {
      const cs = /^\s*(axis cs|rel axis cs|axis description cs)\s*:\s*([^]*)$/.exec(inner);
      const xy = splitTop(cs ? cs[2] : inner, ',');
      if (xy.length !== 2) return null;
      if (cs && cs[1] !== 'axis cs') { const a = pgfNum(xy[0]); const b = pgfNum(xy[1]); return isFinite(a) && isFinite(b) ? [a * W, b * H] : null; }
      const x = xOf(unbrace(xy[0])); const y = pgfNum(unbrace(xy[1]));
      if (!cs && !(isFinite(x) && isFinite(y))) return null;
      return isFinite(x) && isFinite(y) ? [X(x), Y(y)] : null;
    };
    const other = rest.replace(/\\(?:nextgroupplot|pgfplotsset|pgfplotstableread)\b[^;]*?(?=\\|$)/g, '');
    const statements = [];
    for (const stmt of splitStatements(other)) {
      if (!/^\s*\\(?:draw|fill|filldraw|node|path|coordinate)\b/.test(stmt)) { if (stmt.replace(/;/g, '').trim() && !/^\s*\\(?:label|pgfmathsetmacro|def|let)\b/.test(stmt)) partial = true; continue; }
      let bad = false;
      // coordinates only, not node text in braces ({Point $(1,2)$})
      const moved = outsideBraces(stmt, (part) => part.replace(/\(\s*((?:axis cs|rel axis cs|axis description cs)\s*:[^()]*|[-+.\deE\s]+,[-+.\deE\s]+)\)/g, (all, inner) => {
        const p = mapCoord(inner);
        if (!p) { bad = true; return all; }
        return `(${r3(p[0])},${r3(p[1])})`;
      }));
      if (bad) { partial = true; continue; }
      statements.push(moved);
    }
    if (statements.length) out.push(font ? `\\begin{scope}[${font.slice(1)}]` : '', ...statements, font ? '\\end{scope}' : '');
    const body2 = out.join('\n');
    return { tikz: ox || oy ? `\\begin{scope}[shift={(${r3(ox)},${r3(oy)})}]\n${body2}\n\\end{scope}` : body2, partial, size: [W, H] };
  }

  /** The statements (ending in ;) of a TikZ body, at top level. */
  /** Apply f to the parts of s outside top-level {…} groups. */
function outsideBraces(s, f) {
  let out = '';
  let from = 0;
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\') { i++; continue; }
    if (c === '{') { if (!depth) { out += f(s.slice(from, i)); from = i; } depth++; }
    else if (c === '}' && depth && !--depth) { out += s.slice(from, i + 1); from = i + 1; }
  }
  return out + (depth ? s.slice(from) : f(s.slice(from)));
}

function splitStatements(s) {
    const out = [];
    let i = 0;
    while (i < s.length) {
      i = skipWs(s, i);
      if (i >= s.length) break;
      const e = statementEnd(s, i);
      out.push(s.slice(i, e + 1));
      i = e + 1;
    }
    return out;
  }

  // --- a whole pgfplots picture as TikZ --------------------------------------

  /**
   * Numbers kept in macros put in where plot data uses them: \def\a{2},
   * \newcommand{\a}{2} or \pgfmathsetmacro{\a}{1+1} in the picture, and the
   * document's macros whose body is a number.
   */
  function numericMacros(s, docMacros) {
    const vals = Object.create(null);
    if (docMacros) {
      for (const n of Object.keys(docMacros)) {
        const d = docMacros[n];
        if (d && !d.delims && !d.nargs && typeof d.body === 'string' && /^\s*[-+]?(\d+\.?\d*|\.\d+)\s*$/.test(d.body)) vals[n] = d.body.trim();
      }
    }
    // one pass in source order, so a later \def does not change plots before it
    const defs = /\\(?:def|gdef|edef)\s*\\([A-Za-z]+)\s*\{([^{}]*)\}|\\(?:re)?newcommand\*?\s*\{?\\([A-Za-z]+)\}?\s*\{([^{}]*)\}|\\pgfmathsetmacro\s*\{?\\([A-Za-z]+)\}?\s*\{([^{}]*)\}|\\([A-Za-z]+)(?![A-Za-z@])(\s?)/g;
    return s.replace(defs, (all, n1, b1, n2, b2, n3, b3, use, sp) => {
      if (use) return use in vals ? vals[use] + sp : all;
      const n = n1 || n2 || n3;
      const b = (b1 !== undefined ? b1 : b2 !== undefined ? b2 : b3).trim();
      let v = null;
      if (/^[-+]?(\d+\.?\d*|\.\d+)$/.test(b)) v = b;
      else if (n3) { try { const r = evaluate(b.replace(/\\([A-Za-z]+)/g, (m, k) => (k in vals ? `(${vals[k]})` : m))); if (r && isFinite(r.v)) v = String(r.v); } catch (e) { /* not a number */ } }
      if (v === null) { delete vals[n]; return all; }
      vals[n] = v;
      return '';
    });
  }

  /**
   * The picture's pgfplots axes written as TikZ: { src, partial }, or null when
   * the picture has none.
   */
  function pgfplotsToTikz(src, ctx) {
    if (!AXIS_ENV.test(src)) return null;
    ctx = ctx || {};
    // the document's own \pgfplotsset{…} from the preamble comes first
    let s = (ctx.styles ? `\\pgfplotsset{${ctx.styles}}` : '') + src.replace(/(^|[^\\])%.*$/gm, '$1');
    s = numericMacros(s, ctx.macros);
    let partial = false;
    // tables read in the picture: \pgfplotstableread[opts]{data}\name
    const tables = Object.create(null);
    s = s.replace(/\\pgfplotstableread\s*(\[[^\]]*\])?\s*\{/g, (all) => `\u0001${all}`);
    for (let k = s.indexOf('\u0001'); k >= 0; k = s.indexOf('\u0001')) {
      const head = /^\u0001\\pgfplotstableread\s*(\[[^\]]*\])?\s*\{/.exec(s.slice(k));
      const open = k + head[0].length - 1;
      const e = matchGroup(s, open);
      const name = /^\s*(\\[A-Za-z@]+)/.exec(s.slice(e));
      if (name) tables[name[1]] = pgfTable(s.slice(open + 1, e - 1), head[1] || '');
      s = s.slice(0, k) + s.slice(name ? e + name[0].length : e);
    }
    const sets = [];
    s = s.replace(/\\pgfplotsset\s*\{/g, (all) => `\u0002${all}`);
    for (let k = s.indexOf('\u0002'); k >= 0; k = s.indexOf('\u0002')) {
      const open = s.indexOf('{', k);
      const e = matchGroup(s, open);
      const inner = s.slice(open + 1, e - 1);
      // a mark where the settings were made: an axis gets only the ones before it
      const keep = !/\bcompat\b/.test(inner) || /,/.test(inner);
      if (keep) sets.push(inner.replace(/(^|,)\s*compat\s*=\s*[^,]*/g, ''));
      s = s.slice(0, k) + (keep ? `\u0003${sets.length - 1}\u0003` : '') + s.slice(e);
    }
    let styles = '';
    const settle = (chunk) => chunk.replace(/\u0003(\d+)\u0003/g, (all, n) => { styles = styles ? `${styles},${sets[+n]}` : sets[+n]; return ''; });
    const out = [];
    let omit = false; // an axis with error bars or stacked plots: the picture is not drawn
    const re = /\\begin\s*\{(axis|semilogyaxis|semilogxaxis|loglogaxis|groupplot)\}/g;
    let last = 0;
    let m;
    let dx = 0;
    while ((m = re.exec(s))) {
      out.push(settle(s.slice(last, m.index)));
      let i = m.index + m[0].length;
      let opts = '';
      const j = skipWs(s, i);
      if (s[j] === '[') { const e = matchGroup(s, j); opts = s.slice(j + 1, e - 1); i = e; }
      const end = findEnd(s, i, m[1]);
      const body = settle(s.slice(i, end.contentEnd));
      if (m[1] === 'groupplot') {
        const go = Object.create(null);
        for (const [k, v] of pgfOpts(opts)) go[k] = v;
        const gs = Object.create(null);
        for (const [k, v] of pgfOpts(go['group style'] || '')) gs[k] = v;
        const size = /(\d+)\s*by\s*(\d+)/.exec(gs['group size'] || '1 by 1');
        const cols = size ? +size[1] : 1;
        const hsep = (() => { try { return evaluate(gs['horizontal sep'] || '1.5cm').v; } catch (e) { return 1.5; } })();
        const vsep = (() => { try { return evaluate(gs['vertical sep'] || '1.5cm').v; } catch (e) { return 1.5; } })();
        const shared = opts.replace(/(^|,)\s*group style\s*=\s*\{(?:[^{}]|\{[^{}]*\})*\}/, '');
        const pieces = body.split(/\\nextgroupplot\b/).slice(1);
        pieces.forEach((piece, k) => {
          let po = '';
          let b = piece;
          const pj = skipWs(b, 0);
          if (b[pj] === '[') { const e = matchGroup(b, pj); po = b.slice(pj + 1, e - 1); b = b.slice(e); }
          const optsK = [shared, po].filter(Boolean).join(',');
          const r = axisTikz('axis', optsK, b, 0, 0, tables, styles);
          const col = k % cols;
          const row = Math.floor(k / cols);
          const W = r.size[0] + 1.6;
          const H = r.size[1] + 1.3;
          const ox = col * (W + hsep - 1.0);
          const oy = -row * (H + vsep - 0.8);
          const placed = axisTikz('axis', optsK, b, ox, oy, tables, styles);
          if (placed.partial) partial = true;
          if (placed.omit) omit = true;
          out.push(placed.tikz);
        });
      } else {
        const r = axisTikz(m[1], opts, body, dx, 0, tables, styles);
        if (r.partial) partial = true;
        if (r.omit) omit = true;
        out.push(r.tikz);
        // a second axis in the same picture (side by side with no \begin{scope}) is drawn over the first, as in pgfplots
      }
      last = end.end;
      re.lastIndex = end.end;
    }
    out.push(settle(s.slice(last)));
    return { src: out.join('\n'), partial, omit };
  }

  // --- drawing a tikzpicture: the entry point --------------------------------

  function tikzpicture(body, cb) {
    seed = 1;
    const src = String(body);
    const fallback = (why) =>
      `<div class="tg-diagram tikz-fallback"><div class="graphic-placeholder">TikZ picture: ${esc(why)}</div>` +
      `<details><summary>Source</summary><pre>${esc(src.trim())}</pre></details></div>`;
    let s = src;
    let plotsPartial = false;
    if (/\\begin\s*\{(axis|semilogyaxis|semilogxaxis|loglogaxis|groupplot)\}/.test(src)) {
      let r = null;
      try { r = pgfplotsToTikz(src, { styles: cb && cb.pgfplots, macros: cb && cb.macros }); } catch (e) { r = null; }
      if (!r) return fallback('pgfplots plots are not rendered here');
      if (r.omit) return fallback('pgfplots error bars and stacked plots are not rendered here');
      s = r.src;
      plotsPartial = r.partial;
    } else if (/\\begin\s*\{polaraxis\}|\\addplot\b/.test(src)) return fallback('pgfplots plots are not rendered here');
    const p = new TikzParser(cb);
    const st = baseState();
    let baseline = null;
    // \unitlength set in the document before the picture (in cm here)
    if (cb && cb.unitlength) { const pt = picLength(String(cb.unitlength), NaN); if (pt > 0) st.unitlength = pt / 28.45; }
    if (cb.styles) { try { p.expand(cb.styles); } catch (e) { /* ignore */ } }
    const i = skipWs(s, 0);
    if (s[i] === '[') {
      const e = matchGroup(s, i);
      const opts = s.slice(i + 1, e - 1);
      p.pathOptions(st, opts);
      p.pictureOpts = opts; // tree options (level distance, level 1/.style …)
      // baseline=<dimension>: the height (in picture coordinates) that sits on
      // the text baseline when the picture is set inline, as in \tikz[baseline=-3]{…}.
      const bl = /(?:^|,)\s*baseline\s*=\s*([^,]+)/.exec(opts);
      const blEm = bl && /^\s*[+-]?[\d.]+\s*([a-z]{2})?\s*$/.test(bl[1]) ? toEm(bl[1], 'pt') : null;
      if (blEm !== null) baseline = blEm / 2.8453;
      st.every.node = st.every.node.concat(st.nodeOpts);
      for (const o of st.nodeOpts) { const [k] = keyVal(o); if (k === 'domain' || k === 'samples' || k === 'smooth') (st.plotOpts || (st.plotOpts = [])).push(o); }
      s = s.slice(e);
    }
    if (UNSUPPORTED.test(s)) p.partial = true;
    if (plotsPartial) p.partial = true;
    try {
      p.run(s, st);
    } catch (e) {
      p.partial = true;
    }
    if (!p.paths.length && !p.nodes.length) {
      // an empty picture (one kept only for spacing) draws nothing, as in TeX
      if (!p.partial && !s.replace(/(^|[^\\])%.*$/gm, '$1').trim()) return '<span class="tg-diagram tg-tikz tikz-empty"></span>';
      return fallback('this picture uses TikZ features that are not supported yet');
    }
    const bb = p.bbox();
    const model = { paths: p.paths, nodes: p.nodes.map((n) => { const c = Object.assign({}, n); return c; }), bbox: bb };
    if (p.clips.length) model.clips = p.clips.map((c) => ({ segs: c.segs, parent: c.parent }));
    if (baseline !== null) model.baseline = baseline;
    const json = JSON.stringify(roundDeep(model));
    const S = 2.8453; // em per cm
    const w = round((bb[2] - bb[0]) * S + 1);
    const h = round((bb[3] - bb[1]) * S + 1);
    const labels = p.labels.map((html, k) => `<span class="tikz-node" data-k="${k}">${html}</span>`).join('');
    const note = p.partial ? '<span class="tikz-note">Some parts of this picture use TikZ features that are not drawn here.</span>' : '';
    return `<span class="tg-diagram tg-tikz"><span class="tikz-wrap" data-tikz="${esc(json)}" style="width:${w}em;height:${h}em">${labels}</span>${note}</span>`;
  }

  return {
    tikzcd: (body, math) => cdHtml(parseTikzcd(body, math)),
    taylorDiagram,
    taylorMathArrows,
    taylorBlockArrows,
    xymatrix(src, math) {
      const r = parseXymatrix(src, math);
      return r ? { html: cdHtml(r.model), end: r.end } : null;
    },
    tikzpicture,
    pictureToTikz,
    xyToTikz,
    picLength,
    _: { pgfplotsToTikz, evaluate, expandList, matchGroup, skipWs, splitTop, keyVal, unbrace, toEm, color, isColor, arrowSpec, applyArrowStyle, esc, round, POS },
  };
});
