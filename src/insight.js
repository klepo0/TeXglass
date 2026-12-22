/*
 * Reading aids built from the rendered page, in the web viewer and the VS Code
 * preview:
 *
 *   - notation on hover: resting the pointer on a formula shows where its
 *     notation comes from (the paper's own macros, symbols defined with :=, and
 *     symbols the text introduces in words: "let X be", "denote by X", "where X is");
 *   - a dependency map: which results each theorem's statement and proof refer to;
 *   - a notation index: the paper's macros and defined symbols, with first uses,
 *     arranged by section, by kind or A–Z, searchable by symbol or meaning, with
 *     the symbols of the section being read at the top (side panel);
 *   - "What does this use?": a button by each result's heading shows only the
 *     results it rests on (or that rest on it), as a temporary pin set in Show
 *     only these (the host's picker, src/pick.js); the reader's own pins stay.
 *     While it is on, a map on show (side panel or larger map) lights up the
 *     same results, and picking a result on the map moves the view to it.
 *
 * None of this runs while a document renders. Everything is read from the
 * page the first time it is needed, kept until the page changes
 * (invalidate()), and read again on the next use.
 *
 *   const insight = TeXglassInsight.attach({
 *     root: preview,                       // the rendered document
 *     jump(el) { ... },                    // show an element of the page
 *     renderTex(texs) { ... },             // optional: Promise of HTML for small formulas
 *     hover: true,                         // notation on hover
 *     onHoverChange(on) { ... },           // the panel's checkbox changed it
 *     notationOrder: 'section',            // how the index is arranged: 'section' | 'kind' | 'az'
 *     onNotationOrder(order) { ... },      // the reader picked another arrangement (to keep it)
 *     statusOf(el) { ... },                // optional: reading progress { s, q } (src/progress.js)
 *     picker,                              // the host's TeXglassPick (or a function returning it):
 *                                          //   "What does this use?" shows in it (no picker: no button)
 *     onEditSearch(q) { ... },             // optional: "Change search" on a search by use
 *   });
 *   insight.setDefinitions(result.defs);   // after each render: the paper's macros
 *   insight.invalidate();                  // after the page changed
 *   insight.open('notation' | 'deps');     // the panel
 *   insight.setNotationOrder('kind');      // arrange the notation index
 *   insight.toggleMap();                   // open or close the larger map (also the M key)
 *   insight.usedByNote(target);            // "Used in …" for the reference popover, or null
 *   insight.focus(theoremEl, 'uses' | 'usedBy' | 'both', { at }); insight.unfocus();
 *   insight.repaint();                     // reading statuses changed: recolour the maps
 */
(function (root) {
  'use strict';

  const esc = (s) =>
    String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  // ---------------------------------------------------------------------------
  // Reading the page
  // ---------------------------------------------------------------------------

  const INSIDE_POPOVER = '.ref-popover, .insight-popover, .insight-dialog, .diff-old, .pick-context, .pick-handout';

  /** The formulas of the page, in document order (not the copies inside popovers). */
  function formulas(doc) {
    return Array.from(doc.querySelectorAll('.math[data-tex]')).filter((el) => !el.closest(INSIDE_POPOVER));
  }

  /** Command names (without the backslash) a formula's source uses. */
  function commandsIn(tex) {
    const out = new Set();
    const re = /\\([A-Za-z@]+)/g;
    let m;
    while ((m = re.exec(tex))) out.add(m[1]);
    return out;
  }

  const DEF_OPS = /:=|\\coloneqq|\\coloneq|\\eqqcolon|=:|\\triangleq|\\stackrel\s*\{\s*(?:\\text\s*\{\s*def\s*\}|\\mathrm\s*\{\s*def\s*\}|def)\s*\}\s*\{?=\}?|\\overset\s*\{\s*(?:\\text\s*\{\s*def\s*\}|\\mathrm\s*\{\s*def\s*\}|def)\s*\}\s*\{?=\}?/;

  /** Where a top-level piece of a formula ends before i (separators: , ; & \\ \quad and the like). */
  function pieceStart(tex, i) {
    let depth = 0;
    for (let k = i - 1; k >= 0; k--) {
      const c = tex[k];
      if (c === '}' || c === ')' || c === ']') depth++;
      else if (c === '{' || c === '(' || c === '[') {
        if (depth === 0) return k + 1;
        depth--;
      } else if (depth === 0) {
        if (c === ',' || c === ';' || c === '&') return k + 1;
        if (c === '\\' && tex[k + 1] === '\\') return k + 2;
        const w = /^\\(quad|qquad|text|mbox|forall|for|where|and)\b/.exec(tex.slice(k));
        if (w && c === '\\') return k + w[0].length;
      }
    }
    return 0;
  }

  function pieceEnd(tex, i) {
    let depth = 0;
    for (let k = i; k < tex.length; k++) {
      const c = tex[k];
      if (c === '{' || c === '(' || c === '[') depth++;
      else if (c === '}' || c === ')' || c === ']') {
        if (depth === 0) return k;
        depth--;
      } else if (depth === 0) {
        if (c === ',' || c === ';' || c === '&' || c === '=') return k;
        if (c === '\\' && /^\\(\\|quad|qquad|text|mbox)/.test(tex.slice(k))) return k;
      }
    }
    return tex.length;
  }

  /** Strip a formula piece to the notation it names: no spacing or \left/\right, braces balanced. */
  function cleanSymbol(s) {
    s = s.replace(/\\(left|right|big|Big|bigg|Bigg)\b/g, '').replace(/\\[,;:! ]/g, '').replace(/~/g, ' ').trim();
    let depth = 0;
    for (const c of s) {
      if (c === '{') depth++;
      else if (c === '}' && --depth < 0) return '';
    }
    return depth === 0 ? s : '';
  }



  /**
   * The symbol a formula defines, as in "A := B", "B =: A" or "A \coloneqq B",
   * or null.
   */
  function definedSymbol(tex) {
    const m = DEF_OPS.exec(tex);
    if (!m) return null;
    const reversed = m[0] === '=:' || /eqqcolon/.test(m[0]);
    const s = reversed ? cleanSymbol(tex.slice(m.index + m[0].length, pieceEnd(tex, m.index + m[0].length))) : cleanSymbol(tex.slice(pieceStart(tex, m.index), m.index));
    if (!s || s.length > 60 || /[=<>]|\\(le|ge|leq|geq|in|subset|to)\b/.test(s)) return null;
    return s;
  }

  // ---------------------------------------------------------------------------
  // Symbols the text introduces: "let X be", "denote by X", "where X is"
  // ---------------------------------------------------------------------------

  const SKIP_TOKENS = /^\\(left|right|[bB]ig+[lr]?|middle|displaystyle|textstyle|scriptstyle|limits|nolimits|[,;:! ]|quad|qquad|thinspace|medspace|thickspace|enspace|nonumber|notag)$/;
  // commands whose braced argument is words, not symbols: kept whole as one token
  const WORD_ARGS = /^\\(text[a-z]*|mbox|hbox|operatorname\*?|mathrm|label|tag|begin|end|eqref|ref)$/;
  // commands that make a different symbol out of the one they decorate
  const DECOR = /^\\(math[a-z]+|bm|boldsymbol|pmb|hat|widehat|tilde|widetilde|bar|overline|underline|vec|overrightarrow|dot|ddot|check|breve|acute|grave|mathring|Bbb|frak|cal|scr|bf|it|sf|rm)$/;

  /** A formula's TeX as tokens: spacing dropped, braces around a single token removed. */
  function texTokens(tex) {
    const raw = String(tex).match(/\\[A-Za-z@]+\*?|\\.|\S/g) || [];
    const out = [];
    for (let i = 0; i < raw.length; i++) {
      const t = raw[i];
      if (SKIP_TOKENS.test(t)) continue;
      if (WORD_ARGS.test(t) && raw[i + 1] === '{') {
        let depth = 0;
        let j = i + 1;
        for (; j < raw.length; j++) {
          if (raw[j] === '{') depth++;
          else if (raw[j] === '}' && --depth === 0) break;
        }
        out.push(raw.slice(i, j + 1).join(''));
        i = j;
        continue;
      }
      out.push(t);
    }
    // {x} -> x, repeatedly ({{x}} too)
    for (let changed = true; changed;) {
      changed = false;
      for (let i = 0; i + 2 < out.length; i++) {
        if (out[i] === '{' && out[i + 2] === '}' && out[i + 1] !== '{' && out[i + 1] !== '}') {
          out.splice(i, 3, out[i + 1]);
          changed = true;
        }
      }
    }
    return out;
  }

  const SLOT = { slot: true }; // stands for any argument
  const ANY = { any: true }; // stands for any index

  /**
   * What to look for when a symbol is used later, as tokens: "\Phi(x)" is looked
   * for as \Phi; "X_t" as X_ with any index, since X_s is the same process; and a
   * small letter inside delimiters is an argument, so \|u\|_{H^1} also matches
   * \|f + g\|_{H^1}.
   */
  function patternOf(sym) {
    let t = texTokens(sym);
    // drop an argument list of letters: f(x), \Phi(x, y)
    const open = t.indexOf('(');
    if (open > 0 && t[t.length - 1] === ')' && t.slice(open + 1, -1).every((x) => /^[a-z,]$|^\\[a-z]+$/.test(x))) t = t.slice(0, open);
    t = t.slice();
    // a single-letter index is a variable: X_t also matches X_s and X_{t+1}
    if (t.length >= 3 && t[t.length - 2] === '_' && /^[a-z]$/.test(t[t.length - 1])) t[t.length - 1] = ANY;
    // one small letter between other tokens, not an index or a power: an argument
    const small = t.map((x, k) => (typeof x === 'string' && /^[a-z]$/.test(x) && k > 0 && k < t.length - 1 && t[k - 1] !== '_' && t[k - 1] !== '^' ? k : -1)).filter((k) => k >= 0);
    if (small.length === 1 && t.filter((x) => typeof x === 'string').length >= 3) t[small[0]] = SLOT;
    return { toks: t };
  }

  /** The end of one argument starting at f[i]: a token, or a braced group. */
  function argEnd(f, i) {
    if (f[i] !== '{') return i + 1;
    let depth = 0;
    for (let k = i; k < f.length; k++) {
      if (f[k] === '{') depth++;
      else if (f[k] === '}' && --depth === 0) return k + 1;
    }
    return -1;
  }

  /** Where pattern toks (from k on) matches f from i: the end, or -1. */
  function matchFrom(f, i, toks, k) {
    for (; k < toks.length; k++) {
      const p = toks[k];
      if (p === ANY) {
        if (i >= f.length || /^[)\]},;=]$/.test(f[i])) return -1;
        i = argEnd(f, i);
        if (i < 0) return -1;
      } else if (p === SLOT) {
        // one argument or more, up to the rest of the pattern, braces balanced
        let j = i;
        for (let n = 0; n < 24 && j >= 0 && j < f.length; n++) {
          j = argEnd(f, j);
          if (j < 0) return -1;
          const e = matchFrom(f, j, toks, k + 1);
          if (e >= 0) return e;
        }
        return -1;
      } else {
        if (f[i] !== p) return -1;
        i++;
      }
    }
    return i;
  }

  /** Where symbol pattern p occurs in token list f: [start, end) pairs. */
  function occurrences(f, p) {
    const out = [];
    if (!p.toks.length || typeof p.toks[0] !== 'string') return out;
    for (let i = 0; i < f.length; i++) {
      if (f[i] !== p.toks[0]) continue;
      const end = matchFrom(f, i, p.toks, 0);
      if (end < 0) continue;
      // not when it is the argument of \mathcal, \hat and the like: \mathcal X is another symbol
      let j = i - 1;
      while (j >= 0 && f[j] === '{') j--;
      if (j >= 0 && DECOR.test(f[j])) continue;
      out.push([i, end]);
      i = end - 1;
    }
    return out;
  }

  const RELATIONS = /^(=|<|>|:|\\in|\\subset|\\subseteq|\\subsetneq|\\colon|\\le|\\leq|\\ge|\\geq|\\leqslant|\\geqslant|\\sim|\\equiv|\\coloneqq|\\coloneq|\\eqqcolon|\\to|\\mapsto|\\ni|\\notin|\\neq|\\ne|\\approx|\\simeq|\\cong|\\supset|\\supseteq|\\triangleq|\\defeq|\\stackrel|\\overset|\\sqsubset|\\prec|\\succ)$/;

  /**
   * The symbols on the left of a formula that a sentence introduces:
   * "X" from "X = …", "x, y" from "x, y \in X", "X_t" from "(X_t)_{t \ge 0}".
   * Returns { syms, rel } where rel is the first relation ('' if none).
   */
  function leftSymbols(tex) {
    // a displayed environment: its first row
    const s = String(tex).trim().replace(/^\\begin\s*\{[A-Za-z*]+\}(\s*\{[^{}]*\})*/, '').replace(/[.,;]\s*$/, '');
    let depth = 0;
    let cut = s.length;
    let rel = '';
    const re = /\\[A-Za-z@]+\*?|\\.|:=|[^\s]/g;
    let m;
    while ((m = re.exec(s))) {
      const t = m[0];
      if (t === '{' || t === '(' || t === '[' || t === '\\{' || t === '\\langle') depth++;
      else if (t === '}' || t === ')' || t === ']' || t === '\\}' || t === '\\rangle') depth--;
      else if (depth === 0 && (t === ':=' || t === '&' || t === '\\\\' || RELATIONS.test(t))) {
        cut = m.index;
        rel = t;
        break;
      }
    }
    const lhs = s.slice(0, cut);
    const pieces = [];
    depth = 0;
    let from = 0;
    for (let i = 0; i < lhs.length; i++) {
      const c = lhs[i];
      if (c === '{' || c === '(' || c === '[') depth++;
      else if (c === '}' || c === ')' || c === ']') depth--;
      else if (c === ',' && depth === 0) { pieces.push(lhs.slice(from, i)); from = i + 1; }
    }
    pieces.push(lhs.slice(from));
    const syms = [];
    for (let p of pieces) {
      p = cleanSymbol(p);
      // a family (X_t)_{t \ge 0} names X_t
      const fam = /^\((.+)\)\s*_\s*(\{.*\}|\\?[A-Za-z0-9])$/.exec(p);
      if (fam) p = cleanSymbol(fam[1]);
      // a pair (\gamma, \eta) names both
      const pair = /^\((.+)\)$/.exec(p);
      if (pair && pair[1].includes(',')) {
        const inner = leftSymbols(pair[1]).syms;
        syms.push(...inner);
        continue;
      }
      if (!p || p.length > 40) continue;
      const toks = texTokens(p);
      // an expression, not a name: X + Y, 2, \sum ..., a sentence in \text
      if (!toks.length || toks.length > 10) continue;
      if (toks.some((t) => /^[+\-*/=|]$|^\\(cdot|times|sum|int|prod|frac|sqrt|lim|sup|inf|max|min|circ|otimes|oplus|cup|cap|setminus|wedge|vee|ldots|dots|cdots|infty)$/.test(t) || /^\\(text|mbox|operatorname)/.test(t))) continue;
      if (/^[0-9.]+$/.test(toks.join(''))) continue;
      if (!toks.some((t) => /[A-Za-z]/.test(t))) continue;
      if (STANDARD.test(toks.join(''))) continue;
      syms.push(p);
    }
    return { syms, rel };
  }

  // symbols every paper uses the same way: "we write \partial for …" must not tag every derivative
  const STANDARD = /^(\\(partial|nabla|infty|emptyset|varnothing|ell|hbar|imath|jmath|Re|Im|forall|exists|cdot|dots|ldots)|\\mathbb[A-Z]|\\mathbb\{[A-Z]\}|[deio])$/;

  /** One plain letter (x, A, \mu): the kind of symbol papers reuse for anything. */
  const isLetter = (sym) => {
    const t = texTokens(sym);
    return t.length === 1 && /^[A-Za-z]$|^\\(alpha|beta|gamma|delta|epsilon|varepsilon|zeta|eta|theta|vartheta|iota|kappa|lambda|mu|nu|xi|pi|varpi|rho|varrho|sigma|varsigma|tau|upsilon|phi|varphi|chi|psi|omega|Gamma|Delta|Theta|Lambda|Xi|Pi|Sigma|Upsilon|Phi|Psi|Omega|ell)$/.test(t[0]);
  };
  const isLatinLetter = (sym) => /^[A-Za-z]$/.test(texTokens(sym).join(''));
  const isSmallLatin = (sym) => /^[a-z]$/.test(texTokens(sym).join(''));

  /*
   * How strongly a phrase introduces the symbol next to it:
   *   'strong'  "denote by X", "X denotes", "we write X for", "set X = …", "define X …"
   *   'let'     "let X be …", "let X = …"
   *   'weak'    "where X is …", "called X"
   * A plain small letter (x, n, t) counts only when the phrase is strong, and a
   * single Latin letter (x, C) not when it is weak: papers reuse those for anything.
   */
  const ABBREV = /(?:\b(?:e\.g|i\.e|cf|resp|etc|vs|viz|fig|figs|eq|eqs|thm|lem|prop|cor|def|sec|ch|no|ref|refs|al|approx|esp|resp)|\b[A-Z])\.$/i;

  function cueOf(before, after, tex) {
    const b = before.replace(/\s+/g, ' ').toLowerCase().replace(/[\s(]+$/, '');
    const a = after.replace(/\s+/g, ' ').toLowerCase().replace(/^[\s)]+/, '');
    const { syms, rel } = leftSymbols(tex);
    if (!syms.length) return null;
    const hasEq = rel === '=' || rel === ':=' || /^\\(coloneqq|coloneq|triangleq|defeq|stackrel|overset)$/.test(rel);
    const ifNext = /^(if|iff|when|whenever|provided|in case)\b/.test(a);
    let tier = null;
    if (/\b(denote|denoted|denotes|denoting)\s+by$|\b(is|are|be|will be|shall be)\s+(denoted|written|abbreviated)(\s+by)?$|\bdenote it by$|\bnotation$/.test(b)) tier = 'strong';
    else if (/\b(we|i|let us|one can|and|then|to|now|also|shall|will|first|here|finally|simply)\s+(write|use|define|introduce)$|^(write|define|introduce)$|[.,;:]\s*(write|define)$/.test(b) && !ifNext) tier = 'strong';
    else if (/(^|\b(we|and|now|then|also|first|here|finally|let us|us|to)\s+|[.,;:]\s*)(set|put)$/.test(b) && hasEq) tier = 'strong';
    else if (/^(denotes|denote|will denote|shall denote|stands for|stand for|will stand for|is defined|are defined|is given by|is shorthand|is short for|is an abbreviation)\b/.test(a) && !/\b(if|whether|that|since|because)$/.test(b)) tier = 'strong';
    else if (/(^|[^a-z])let$/.test(b)) tier = hasEq ? 'strong' : 'let';
    else if (/(^|[^a-z])(where|here|with)$/.test(b) && (/^(denotes|denote|stands for|stand for)\b/.test(a))) tier = 'strong';
    else if (/(^|[^a-z])(where|here)$/.test(b) && !/\b(case|cases|situation|setting|regime|one|those|ones|points?|times?)\s+where$/.test(b) && (/^(is|are)\s+(the|a|an|some|our|given|defined|fixed)\b/.test(a) || hasEq)) tier = 'weak';
    else if (/\b(which|that) we (call|denote)$|\b(we|and) call$|\b(called|named|denoted)$/.test(b) && !/^-/.test(a)) tier = 'weak';
    if (!tier) return null;
    const keep = syms.filter((s) => (tier === 'strong' ? true : tier === 'let' ? !isSmallLatin(s) : !isLatinLetter(s)));
    return keep.length ? { tier, syms: keep } : null;
  }

  /**
   * The symbols a run of text introduces. parts: text strings and { tex } for
   * the formulas in it, in reading order. Returns [{ at, tier, syms }] with at
   * the index of the formula in parts.
   */
  function proseDefinitions(parts) {
    const out = [];
    let lastTier = null; // "let X, Y and Z be": the cue carries over a list
    const fits = (tier, s) => (tier === 'strong' ? true : tier === 'let' ? !isSmallLatin(s) : !isLatinLetter(s));
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      if (!p || typeof p !== 'object' || p.tex == null) continue;
      const before = typeof parts[i - 1] === 'string' ? parts[i - 1] : '';
      const after = typeof parts[i + 1] === 'string' ? parts[i + 1] : '';
      const tier0 = lastTier;
      lastTier = null;
      if (definedSymbol(p.tex)) continue; // := says it already
      let cue = cueOf(before.slice(-80), after.slice(0, 80), p.tex);
      if (!cue && tier0 && /^\s*(,|,?\s*and|,?\s*or)?\s*$/i.test(before)) {
        const keep = leftSymbols(p.tex).syms.filter((s) => fits(tier0, s));
        if (keep.length) cue = { tier: tier0, syms: keep };
      }
      if (cue) out.push({ at: i, tier: cue.tier, syms: cue.syms });
      lastTier = cue ? cue.tier : /(^|[^a-z])let\s*$/i.test(before) ? 'let' : (tier0 && /^\s*(,|,?\s*and|,?\s*or)?\s*$/i.test(before) ? tier0 : null);
    }
    return out;
  }

  // Parts of a paragraph that are not its running text.
  const NOT_TEXT = '.thm-head, .proof-head, .item-label, sup.fn, .footnote, .footnotes, .tg-margin, .marginnote, .uses-btn, script, style, .katex-mathml';
  const HARD = '\u0001'; // a paragraph break: no sentence runs across it
  const MATH = ''; // a formula, in the flat text of a run

  /**
   * The runs of running text on the page: paragraphs and the displayed formulas
   * between them, in order, each as { items, text } where items are
   * { node, at } (text nodes), { math, at } (formulas) or { gap, at }, and text is
   * the run flattened (a formula as one character).
   */
  function textRuns(doc) {
    const containers = new Set();
    doc.querySelectorAll('p, .math-display[data-tex]').forEach((el) => {
      if (el.parentElement && !el.closest(INSIDE_POPOVER) && !el.parentElement.closest('.math, .katex')) containers.add(el.parentElement);
    });
    const runs = [];
    for (const box of containers) {
      let run = null;
      const flush = () => { if (run && run.items.some((x) => x.math)) runs.push(run); run = null; };
      for (const child of box.children) {
        const isP = child.tagName === 'P';
        const isMath = child.matches('.math-display[data-tex]');
        if (!isP && !isMath) { flush(); continue; }
        if (!run) run = { items: [], text: '' };
        const add = (item, s) => { item.at = run.text.length; run.items.push(item); run.text += s; };
        if (isMath) { add({ math: child }, MATH); continue; }
        if (run.text) add({ gap: true }, run.items.length && run.items[run.items.length - 1].math ? ' ' : HARD);
        const walk = (n) => {
          for (const c of n.childNodes) {
            if (c.nodeType === 3) add({ node: c }, c.nodeValue);
            else if (c.nodeType === 1) {
              if (c.matches('.math[data-tex]')) add({ math: c }, MATH);
              else if (!c.matches(NOT_TEXT)) walk(c);
            }
          }
        };
        walk(child);
      }
      flush();
    }
    return runs;
  }

  /** [start, end) of the sentence around position i of a run's flat text. */
  function sentenceAround(text, i) {
    const ends = (k) => {
      const c = text[k];
      if (c === HARD) return true;
      if (c !== '.' && c !== '?' && c !== '!') return false;
      if (k + 1 < text.length && !/\s/.test(text[k + 1])) return false;
      return !ABBREV.test(text.slice(Math.max(0, k - 6), k + 1));
    };
    let s = i;
    while (s > 0 && !ends(s - 1)) s--;
    while (s < i && /\s/.test(text[s])) s++;
    let e = i + 1;
    while (e < text.length && !ends(e)) e++;
    if (e < text.length && text[e] !== HARD) e++;
    return [s, e];
  }

  /** A copy of part of a run, [s, e) of its flat text, with the formula `mark` marked. */
  function copyRange(run, s, e, marks) {
    const owner = marks[0].ownerDocument;
    const boundary = (pos) => {
      for (const it of run.items) {
        if (it.node && it.at <= pos && pos <= it.at + it.node.nodeValue.length) return [it.node, pos - it.at];
        if (it.math && it.at === pos) return ['before', it.math];
        if (it.math && it.at + 1 === pos) return ['after', it.math];
      }
      return null;
    };
    const a = boundary(s);
    const b = boundary(e);
    if (!a || !b) return null;
    const range = owner.createRange();
    try {
      if (a[0] === 'before') range.setStartBefore(a[1]); else if (a[0] === 'after') range.setStartAfter(a[1]); else range.setStart(a[0], a[1]);
      if (b[0] === 'before') range.setEndBefore(b[1]); else if (b[0] === 'after') range.setEndAfter(b[1]); else range.setEnd(b[0], b[1]);
    } catch (err) { return null; }
    marks.forEach((m) => m.setAttribute('data-insight-def', ''));
    const frag = range.cloneContents();
    marks.forEach((m) => m.removeAttribute('data-insight-def'));
    const box = owner.createElement('div');
    box.className = 'insight-sentence';
    box.appendChild(frag);
    box.querySelectorAll('[id]').forEach((x) => x.removeAttribute('id'));
    box.querySelectorAll(NOT_TEXT.replace(', .katex-mathml', '')).forEach((x) => x.remove());
    box.querySelectorAll('[data-insight-def]').forEach((x) => { x.removeAttribute('data-insight-def'); x.classList.add('insight-defined'); });
    return box;
  }

  /** The words of the sentence that introduces a symbol, for filtering. */
  function sentenceText(d) {
    const [a, b] = sentenceAround(d.run.text, d.at);
    return d.run.text.slice(a, b).replace(/[\uE000\u0001]/g, ' ');
  }

  /** The sentence that introduces a symbol, as a copy to show (clipped when long), marking `marks` (default: its formula). */
  function sentenceOf(d, marks) {
    const text = d.run.text;
    let [s, e] = sentenceAround(text, d.at);
    let pre = false;
    let post = false;
    if (e - s > 360) {
      if (d.at - s > 160) { s = text.indexOf(' ', d.at - 160) + 1 || s; pre = true; }
      if (e - d.at > 200) { const k = text.lastIndexOf(' ', d.at + 200); if (k > d.at) { e = k; post = true; } }
    }
    const box = copyRange(d.run, s, e, marks || [d.el]);
    if (!box) return null;
    if (pre) box.insertBefore(box.ownerDocument.createTextNode('… '), box.firstChild);
    if (post) box.appendChild(box.ownerDocument.createTextNode(' …'));
    return box;
  }

  /** Where a definition holds: { within, until } (an element it stays inside, the heading it stops at). */
  function scopeOf(el, sym, heads) {
    const single = isLetter(sym);
    const proof = el.closest('.proof');
    if (proof) return { within: proof, until: null };
    const thm = el.closest('.theorem');
    // inside a theorem's statement a plain letter is the theorem's own; a definition's is the paper's
    if (thm && single && !/^(definition|notation|convention|assumption|assumptions|setting|setup|hypothesis|standing)/i.test(thmName(thm))) return { within: thm, until: null };
    if (!isSmallLatin(sym)) return { within: null, until: null }; // until the paper says otherwise
    // a small letter (x, n, t) holds until the next heading of its section's level or above
    let level = 9;
    let until = null;
    for (const h of heads) {
      const before = !!(h.compareDocumentPosition(el) & 4);
      if (before) level = Number(h.tagName[1]) || level;
      else if ((Number(h.tagName[1]) || 9) <= level) { until = h; break; }
    }
    return { within: null, until };
  }

  /** The symbols the text introduces, as index entries, in document order. */
  function textDefinitions(doc) {
    const heads = Array.from(doc.querySelectorAll('h1, h2, h3, h4')).filter((h) => !h.closest(INSIDE_POPOVER));
    const out = [];
    for (const run of textRuns(doc)) {
      // the parts proseDefinitions reads: text between formulas, and the formulas
      const parts = [];
      const maths = [];
      let text = '';
      for (const it of run.items) {
        if (it.math) {
          parts.push(text, { tex: it.math.dataset.tex || '', display: it.math.classList.contains('math-display') });
          maths.push(it);
          text = '';
        } else text += it.node ? it.node.nodeValue : ' ';
      }
      parts.push(text);
      for (const d of proseDefinitions(parts)) {
        const it = maths[(d.at - 1) / 2];
        for (const tex of d.syms) {
          out.push({ tex, key: texTokens(tex).join(' '), el: it.math, run, at: it.at, tier: d.tier, text: true, scope: scopeOf(it.math, tex, heads), pat: patternOf(tex) });
        }
      }
    }
    return out;
  }

  /** The name a theorem-like block goes by on the page: "Lemma 2.3". */
  function thmName(el) {
    const n = el.querySelector(':scope > .thm-head .thm-name, :scope > p > .thm-head .thm-name, :scope > .thm-head-only .thm-name, .thm-name');
    return n ? plainText(n) : 'Result';
  }

  /** A result's note as read on the page: "L2 bound" for [$L^2$ bound]. */
  function thmNote(el) {
    const n = el.querySelector('.thm-note');
    return n && n.closest('.theorem') === el ? plainText(n).replace(/^\(|\)$/g, '') : '';
  }

  const kindOf = (el) => {
    const m = /\bthm-env-([\w-]+)/.exec(el.className);
    return m ? m[1] : 'theorem';
  };

  /** A result that defines things: a definition, notation, convention or setting (not an example). */
  function isDefinitionNode(n) {
    return /^(def|dfn|notation|nota$|conv|setting|termin)/i.test(n.kind) || /^(Definitions?|Notations?|Conventions?|Settings?|Terminology)\b/i.test(n.name || '');
  }

  function styleOf(el) {
    if (el.classList.contains('thm-definition')) return 'definition';
    if (el.classList.contains('thm-remark')) return 'remark';
    return 'plain';
  }

  /** The page element a reference link points to. */
  function targetOf(a, doc) {
    const href = a.getAttribute('href') || '';
    if (!href.startsWith('#')) return null;
    let id = href.slice(1);
    try { id = decodeURIComponent(id); } catch (e) { /* keep it */ }
    return (doc.ownerDocument || doc).getElementById(id);
  }

  // --- mentions without a link: "Lemma 2.3" typed by hand, "the previous lemma" ---

  // Short forms of the words that name results.
  const ABBR = {
    thm: 'theorem', thms: 'theorem', th: 'theorem', lem: 'lemma', lemm: 'lemma', lemmata: 'lemma', prop: 'proposition', props: 'proposition',
    cor: 'corollary', coro: 'corollary', cors: 'corollary', def: 'definition', defn: 'definition', defs: 'definition', rem: 'remark', rmk: 'remark',
    conj: 'conjecture', ass: 'assumption', assump: 'assumption', hyp: 'hypothesis', hypotheses: 'hypothesis', ex: 'example', exa: 'example',
    obs: 'observation', cl: 'claim', eq: null, eqn: null, eqs: null, sec: null, fig: null, ch: null, chap: null, app: null,
  };

  /** The word a result's name starts with, in lower case: "lemma" for "Lemma 2.3". */
  const wordOf = (name) => (/^[A-Za-zÀ-ÿ]+/.exec(name) || [''])[0].toLowerCase();

  /** Does a word typed in the text ("Lemmas", "Prop.", "thm") name results called word ("proposition")? */
  function kindMatches(typed, word) {
    if (!word) return false;
    const t = typed.toLowerCase().replace(/\.$/, '');
    if (Object.prototype.hasOwnProperty.call(ABBR, t)) return ABBR[t] === word;
    if (t === word || t === word + 's' || t === word + 'es') return true;
    if (word.endsWith('y') && t === word.slice(0, -1) + 'ies') return true; // corollaries
    // a shortened word with its dot: "Coroll.", "Propos."
    return typed.endsWith('.') && t.length >= 3 && word.startsWith(t);
  }

  const NUM = '[A-Z]?\\d+(?:\\.\\d+)*[a-z]?';
  // "Theorem 2.3", "Lemmas 4.1, 4.2 and 4.5", "Prop. 3.1"
  const NUMBERED = new RegExp(`\\b([A-Za-z]{2,}\\.?)[\\s\\u00a0~]*(${NUM}(?:\\s*(?:,|and|&|or|–|-)\\s*${NUM})*)(?![\\w.]*\\d)`, 'g');
  // "the previous lemma", "the lemma above", "the next proposition"
  const RELATIVE = /\b(?:the|this|that)?\s*(previous|preceding|above|last|foregoing|aforementioned|following|next|below)\s+([A-Za-z]{2,}\.?)|\bthe\s+([A-Za-z]{2,}\.?)\s+(above|below)\b/gi;
  const BACK = /^(previous|preceding|above|last|foregoing|aforementioned)$/i;
  // what makes "Theorem 2.1" someone else's: "of [5]", "in Smith's paper", "from the book"
  const ELSEWHERE = /^\s*(?:\([^)]{0,30}\)\s*)?(?:of|in|from)\s+(?:†|\[|ref\b|reference|the\s+(?:paper|work|article|book|monograph|survey|preprint|notes|thesis)|[A-Z][a-z]+(?:'s|\s+et\s+al|\s+and\s+[A-Z]))/;
  const CITE_MARK = '†'; // a citation, in the text read below
  const LINK_MARK = '‡'; // a link already followed

  /**
   * The words of a block, as one string: formulas, links and citations stand
   * as placeholders, so that nothing inside them reads as a mention.
   */
  function wordsOf(scope, skip) {
    let s = '';
    const walk = (node) => {
      for (let c = node.firstChild; c; c = c.nextSibling) {
        if (c.nodeType === 3) { s += c.data; continue; }
        if (c.nodeType !== 1) continue;
        if (skip && skip(c)) { s += ' '; continue; }
        const cl = c.classList;
        if (cl.contains('cite')) s += ` ${CITE_MARK} `;
        else if (c.tagName === 'A') s += ` ${LINK_MARK} `;
        else if (cl.contains('math') || cl.contains('katex') || cl.contains('thm-name') || cl.contains('proof-head') || c.tagName === 'SUP') s += ' • ';
        else {
          walk(c);
          if (/^(P|DIV|LI|TD|TR|BR|TABLE|UL|OL|DT|DD)$/.test(c.tagName)) s += ' • ';
        }
      }
    };
    walk(scope);
    return s.replace(/\s+/g, ' ');
  }

  /**
   * The results a block mentions without a link: [{ node, why }].
   * at(rel, word) finds the result before ('back') or after ('on') the block
   * that a relative mention means.
   */
  function mentionsIn(text, byNumber, at) {
    const out = [];
    let m;
    NUMBERED.lastIndex = 0;
    while ((m = NUMBERED.exec(text))) {
      const word = m[1];
      if (/^(and|or|of|in|see|by|to|the|from|with|on|at|for|as|are|is|be|we|it)$/i.test(word.replace(/\.$/, ''))) continue;
      const before = text.slice(Math.max(0, m.index - 4), m.index);
      if (new RegExp(`${CITE_MARK}\\s*,?\\s*$`).test(before)) continue; // "[5], Theorem 2" is the cited paper's
      if (ELSEWHERE.test(text.slice(m.index + m[0].length, m.index + m[0].length + 60))) continue;
      for (const num of m[2].split(/\s*(?:,|and|&|or)\s*/)) {
        const range = /^(.+?)\s*[–-]\s*(.+)$/.exec(num);
        for (const n of range ? numbersBetween(range[1].trim(), range[2].trim()) : [num]) {
          const node = byNumber.get(n.trim());
          if (node && kindMatches(word, wordOf(node.name))) out.push({ node, why: `${word} ${(range ? num : n).trim()}` });
        }
      }
    }
    RELATIVE.lastIndex = 0;
    while ((m = RELATIVE.exec(text))) {
      const where = m[1] || m[4];
      const word = m[2] || m[3];
      const node = at(BACK.test(where) ? 'back' : 'on', word);
      if (node) out.push({ node, why: m[0].trim() });
    }
    return out;
  }

  const RESULT_WORDS = ['theorem', 'lemma', 'proposition', 'corollary', 'definition', 'remark', 'conjecture', 'assumption', 'hypothesis', 'example', 'observation', 'claim'];
  /** Does this text name a result by word and number ("Theorem 2.1", "Prop. 3")? */
  function namesResult(text) {
    const re = new RegExp(NUMBERED.source, 'g');
    let m;
    while ((m = re.exec(text))) if (RESULT_WORDS.some((w) => kindMatches(m[1], w))) return true;
    return false;
  }
  /**
   * Is a proof's heading about someone else's result: "Proof of [5, Theorem 2.1]",
   * "Proof of Theorem 2 in [5]"? Not one that only credits a source: "Proof (following [5])",
   * "Proof (following [5, Theorem 2.1])".
   */
  function provesCited(head) {
    const cites = head.querySelectorAll('.cite');
    if (!cites.length) return false;
    // "Proof of [5, Theorem 2.1]": a citation naming a result, as what the proof is of
    // (not "Proof (following [5, Theorem 2.1])", which credits the method)
    const words = wordsOf(head);
    const before = words.split(CITE_MARK);
    if (Array.from(cites).some((c, k) => /\b(?:of|for)\s*$/i.test(before[k] || '') && namesResult(plainText(c)))) return true;
    return new RegExp(`(?:${NUMBERED.source})\\s*(?:of|in|from)\\s+${CITE_MARK}`).test(words);
  }

  /**
   * The numbers a range names: "2.1"–"2.4" → 2.1, 2.2, 2.3, 2.4 (when only the last
   * part counts up, by at most 20), else its two ends.
   */
  function numbersBetween(a, b) {
    const x = /^(.*?)(\d+)$/.exec(a);
    const y = /^(.*?)(\d+)$/.exec(b);
    if (!x || !y || x[1] !== y[1]) return [a, b];
    const from = +x[2];
    const to = +y[2];
    if (!(to > from) || to - from > 20) return [a, b];
    // "2.01–2.03": the ends as written, the numbers between padded the same way
    const pad = x[2].length > 1 && x[2][0] === '0' ? x[2].length : 0;
    if (pad && y[2].length !== pad) return [a, b];
    const mid = Array.from({ length: to - from - 1 }, (_, k) => x[1] + String(from + k + 1).padStart(pad, '0'));
    return [a, ...mid, b];
  }

  /** The text of an element as read on the page (KaTeX's hidden MathML left out). */
  function plainText(el) {
    let s = '';
    const walk = (node) => {
      for (let c = node.firstChild; c; c = c.nextSibling) {
        if (c.nodeType === 3) s += c.data;
        else if (c.nodeType === 1 && !c.classList.contains('katex-mathml') && !c.classList.contains('uses-btn')) walk(c);
      }
    };
    walk(el);
    return s.trim().replace(/\s+/g, ' ');
  }

  /** A result's section: the chapter (or section) heading it sits under. */
  function sectionsOf(doc, nodes) {
    const top = doc.querySelector('h1.chapter, h2.chapter') ? 'chapter' : 'section';
    const heads = Array.from(doc.querySelectorAll(`.${top}[id], h1.appendix[id], h2.appendix[id]`))
      .filter((h) => /^H[1-6]$/.test(h.tagName) && !h.closest(INSIDE_POPOVER));
    const sections = [];
    let k = 0;
    let cur = null;
    for (const n of nodes) {
      while (k < heads.length && heads[k].compareDocumentPosition(n.el) & 4) {
        const h = heads[k++];
        const num = h.querySelector('.secnum');
        const title = plainText(h);
        const numText = num ? num.textContent.trim() : '';
        cur = { id: h.id, num: numText, title: numText ? title.slice(numText.length).trim() : title, order: sections.length };
        sections.push(cur);
      }
      n.section = cur;
    }
    return sections;
  }

  /** "[3] Hairer": a short name for an entry of the bibliography. */
  function citeName(li) {
    const lab = li.querySelector('.bib-label');
    const label = lab ? lab.textContent.trim() : '[?]';
    const body = li.querySelector('.bib-body') || li;
    const text = body.textContent.trim().replace(/\s+/g, ' ');
    const first = text.split(/,|\band\b|:/)[0].trim();
    // "M. Hairer" → "Hairer"; "Hairer" → "Hairer"
    const words = first.split(' ').filter((w) => !/\.$/.test(w) || w.length > 3);
    let who = words.length ? words[words.length - 1] : '';
    if (who.length > 16) who = who.slice(0, 15) + '…';
    return { label, who: who.replace(/[.;]$/, '') };
  }

  /**
   * Which results refer to which: { nodes, byEl, cites, sections }, each node being
   * { el, id, name, note, kind, style, uses: Set(node), usedBy: Set(node), order,
   *   edges: Map(node → { statement, proof, guessed, why }), cites: Map(cite → { statement, proof }),
   *   section, proofs, refs }.
   * A result uses whatever its statement and its proof refer to: links to other
   * results, links to equations inside them or inside their proofs, and, as
   * guessed links, results named by hand ("Lemma 2.3", "the previous lemma").
   * A proof belongs to the result its heading names ("Proof of Theorem 2"), else
   * to the result just before it. Cited works are { el, id, label, who, usedBy, order }.
   */
  function dependencyGraph(doc) {
    const byEl = new Map();
    const nodes = [];
    const nodeOf = (el) => {
      let n = byEl.get(el);
      if (!n) {
        n = {
          el, id: el.id, name: thmName(el), note: thmNote(el), kind: kindOf(el), style: styleOf(el), uses: new Set(), usedBy: new Set(), order: nodes.length,
          proofs: [], refs: { statement: new Set(), proof: new Set() }, // its proofs, and the equations, figures… it refers to
          eqs: new Set(), // every displayed equation it refers to, wherever it sits (search by use)
          edges: new Map(), cites: new Map(), section: null,
        };
        byEl.set(el, n);
        nodes.push(n);
      }
      return n;
    };
    const blocks = Array.from(doc.querySelectorAll('.theorem[id], .proof')).filter((el) => !el.closest(INSIDE_POPOVER));
    for (const el of blocks) if (el.classList.contains('theorem')) nodeOf(el);
    nodes.sort((a, b) => (a.el.compareDocumentPosition(b.el) & 4 ? -1 : 1));
    nodes.forEach((n, k) => { n.order = k; });
    const byNumber = new Map(); // "2.3" → the result numbered so, when only one is
    for (const n of nodes) {
      const num = n.el.dataset.number || (/\s([A-Z]?\d[\w.]*)$/.exec(n.name) || [])[1];
      if (!num) continue;
      byNumber.set(num, byNumber.has(num) ? null : n);
    }

    // Whose is each proof
    const ownerOf = new Map(); // proof → node
    let last = null;
    for (const el of blocks) {
      if (el.classList.contains('theorem')) { last = byEl.get(el); continue; }
      const head = el.querySelector('.proof-head');
      let owner = null;
      if (head && head.closest('.proof') === el) {
        for (const a of head.querySelectorAll('a.ref[href^="#"]')) {
          const t = targetOf(a, doc);
          const r = t && t.closest('.theorem[id]');
          if (r && byEl.has(r)) { owner = byEl.get(r); break; }
        }
        if (!owner && !head.querySelector('a.ref')) {
          // "Proof of Theorem 1.3", typed by hand; "Proof of [5, Theorem 1.3]" is the cited paper's
          const found = mentionsIn(wordsOf(head), byNumber, () => null);
          if (found.length) owner = found[0].node;
          else if (provesCited(head)) continue; // a proof of a cited result: no result of this paper's
        }
      }
      if (!owner) owner = last;
      if (!owner) continue;
      ownerOf.set(el, owner);
      owner.proofs.push(el);
    }

    /** The result a link's target belongs to: the result itself, or the one whose proof holds it. */
    const resultOf = (target) => {
      if (!target || target.closest(INSIDE_POPOVER)) return null;
      const t = target.closest('.theorem[id], .proof');
      if (!t) return null;
      return t.classList.contains('theorem') ? byEl.get(t) || null : ownerOf.get(t) || null;
    };
    const link = (owner, dep, part, guessed, why) => {
      if (!dep || dep === owner) return;
      let e = owner.edges.get(dep);
      if (!e) {
        e = { statement: false, proof: false, guessed: true, why: '' };
        owner.edges.set(dep, e);
        owner.uses.add(dep);
        dep.usedBy.add(owner);
      }
      e[part] = true;
      if (!guessed) e.guessed = false;
      else if (!e.why) e.why = why;
    };
    const citeByEl = new Map(); // bibliography entry, or "key:Smith14" for a key with no entry on the page
    const cites = [];
    const citeOf = (li, key) => {
      let c = citeByEl.get(li || 'key:' + key);
      if (!c) {
        c = li
          ? Object.assign({ el: li, id: li.id, usedBy: new Set(), order: cites.length, cite: true }, citeName(li))
          : { el: null, id: null, usedBy: new Set(), order: cites.length, cite: true, label: key.length > 18 ? key.slice(0, 17) + '…' : key, who: '' };
        citeByEl.set(li || 'key:' + key, c);
        cites.push(c);
      }
      return c;
    };
    const cite = (owner, c, part) => {
      const e = owner.cites.get(c) || { statement: false, proof: false };
      e[part] = true;
      owner.cites.set(c, e);
      c.usedBy.add(owner);
    };
    const read = (owner, scope, skip, part) => {
      for (const a of scope.querySelectorAll('a[href^="#"]')) {
        if (skip(a)) continue;
        const target = targetOf(a, doc);
        if (!target || target.closest(INSIDE_POPOVER)) continue;
        if (a.closest('.cite')) {
          const li = target.closest('li');
          if (li && li.id) cite(owner, citeOf(li), part);
          continue;
        }
        if (!a.classList.contains('ref')) continue;
        const dep = resultOf(target);
        const md = target.closest('.math-display');
        if (md) owner.eqs.add(md);
        if (!target.closest('.theorem[id]') && !/^H[1-6]$/.test(target.tagName) && !target.closest('section > h1, section > h2')) {
          owner.refs[part].add(target); // an equation, a figure, a numbered item
        }
        link(owner, dep, part, false);
      }
      // citations of works the page has no entry for (no .bib or .bbl): by their keys
      for (const k of scope.querySelectorAll('.cite .cite-key')) {
        if (skip(k)) continue;
        const key = k.textContent.trim();
        if (key) cite(owner, citeOf(null, key), part);
      }
      // results named without a link
      const text = wordsOf(scope, skip);
      if (!/[A-Za-z]{2,}\.?[\s\u00a0~]*[A-Z]?\d|previous|preceding|above|last|foregoing|aforementioned|following|next|below/i.test(text)) return;
      // the result a relative mention means, before or after this block
      let here = null; // where the block sits among the results
      const at = (dir, word) => {
        if (here == null) {
          here = 0;
          while (here < nodes.length && (nodes[here].el.compareDocumentPosition(scope) & 4 || nodes[here].el === scope)) here++;
        }
        const fits = (n) => n !== owner && !n.el.contains(scope) && (/^results?$/i.test(word) ? n.style === 'plain' : kindMatches(word, wordOf(n.name)));
        if (dir === 'back') {
          for (let k = here - 1; k >= 0; k--) if (fits(nodes[k])) return nodes[k];
        } else {
          for (let k = here; k < nodes.length; k++) if (fits(nodes[k])) return nodes[k];
        }
        return null;
      };
      for (const { node, why } of mentionsIn(text, byNumber, at)) link(owner, node, part, true, why);
    };
    for (const el of blocks) {
      if (el.classList.contains('theorem')) {
        const owner = byEl.get(el);
        read(owner, el, (x) => {
          const p = x.closest('.proof, .theorem');
          return p !== el && el.contains(p); // a nested proof or result counts for itself
        }, 'statement');
        continue;
      }
      const owner = ownerOf.get(el);
      if (!owner) continue;
      const head = el.querySelector('.proof-head');
      read(owner, el, (x) => !!head && head.contains(x), 'proof');
    }
    // in the bibliography's order, keys without an entry after them
    cites.sort((a, b) => (a.el && b.el ? (a.el.compareDocumentPosition(b.el) & 4 ? -1 : 1) : a.el ? -1 : b.el ? 1 : a.order - b.order));
    cites.forEach((c, k) => { c.order = k; });
    const sections = sectionsOf(doc, nodes);
    // Keys that name each result (and cited work) on every device, as reading
    // progress does (src/progress.js): its \label, else its name.
    const seen = new Map();
    const unique = (k) => {
      const c = (seen.get(k) || 0) + 1;
      seen.set(k, c);
      return c > 1 ? k + '#' + c : k;
    };
    // (the name and note as progress.js reads them, formulas' hidden TeX and all, so that keys stay as stored)
    const raw = (x) => (x ? x.textContent.trim().replace(/\s+/g, ' ') : '');
    for (const n of nodes) {
      const label = n.el.dataset.label;
      if (label) { n.key = unique('label:' + label); continue; }
      const nameEl = n.el.querySelector(':scope > .thm-head .thm-name, :scope > p > .thm-head .thm-name, :scope > .thm-head-only .thm-name, .thm-name');
      const noteEl = n.el.querySelector('.thm-note');
      const name = nameEl ? raw(nameEl) : 'Result';
      const note = noteEl && noteEl.closest('.theorem') === n.el ? raw(noteEl).replace(/^\(|\)$/g, '') : '';
      n.key = unique('name:' + name + (!/\d/.test(name) && note ? ' (' + note + ')' : ''));
    }
    for (const c of cites) c.key = unique('cite:' + (c.id || c.label));
    return { nodes, byEl, cites, sections, byKey: new Map([...nodes, ...cites].map((x) => [x.key, x])) };
  }

  /**
   * The reader's own links over the paper's: rebuild each result's edges, uses
   * and usedBy from what the paper says (kept in paperEdges) and `link`, the
   * reader's changes ({ "a > b": { s } }: 'add' an arrow from a to b, that is b
   * uses a; 'del' take the paper's away). n.removed lists the links taken away.
   */
  function applyLinks(g, link) {
    link = link || {};
    for (const n of g.nodes) {
      if (!n.paperEdges) n.paperEdges = new Map(n.edges);
      n.edges = new Map();
      n.uses.clear();
      n.usedBy.clear();
      n.removed = [];
    }
    const add = (n, dep, e) => {
      n.edges.set(dep, e);
      n.uses.add(dep);
      dep.usedBy.add(n);
    };
    for (const n of g.nodes) {
      for (const [dep, e] of n.paperEdges) {
        const l = link[dep.key + ' > ' + n.key];
        if (l && l.s === 'del') n.removed.push(dep);
        else add(n, dep, e);
      }
    }
    for (const [k, l] of Object.entries(link)) {
      if (!l || l.s !== 'add') continue;
      const [a, b] = k.split(' > ');
      const dep = g.byKey.get(a);
      const n = g.byKey.get(b);
      if (!dep || !n || dep === n || dep.cite || n.cite || n.edges.has(dep)) continue;
      add(n, dep, { statement: false, proof: false, guessed: false, mine: true, why: '' });
    }
    return g;
  }

  /** "eq:(3.4)": the key of a numbered equation, by its first number (or tag), or null. */
  function eqKeyOf(el) {
    if (!el || !el.classList || !el.classList.contains('math-display')) return null;
    for (const t of el.querySelectorAll('.katex .tag, .diagram-tag')) {
      const s = t.textContent.replace(/\s+/g, ' ').trim();
      if (s) return 'eq:' + s;
    }
    return null;
  }

  /** An unnumbered display's TeX (from KaTeX's annotations), '' when there is none. */
  function displayTex(el) {
    return Array.from(el.querySelectorAll('annotation[encoding="application/x-tex"]')).map((a) => a.textContent).join(' ').replace(/\s+/g, ' ').trim();
  }
  /** An unnumbered display's key, by its formula: "eq:~" and a short hash (null: no formula). */
  function displayKeyOf(el) {
    if (!el || !el.classList || !el.classList.contains('math-display') || eqKeyOf(el)) return null;
    const tex = displayTex(el);
    if (!tex) return null;
    let h = 5381;
    for (let i = 0; i < tex.length; i++) h = ((h * 33) ^ tex.charCodeAt(i)) >>> 0;
    return 'eq:~' + h.toString(36);
  }
  const isUnnumberedKey = (k) => k.startsWith('eq:~');

  /** What a numbered equation is called: "(3.4)", or "(3.4), (3.5)" for several rows. */
  function eqNameOf(el) {
    const tags = Array.from(el.querySelectorAll('.katex .tag, .diagram-tag')).map((t) => t.textContent.replace(/\s+/g, ' ').trim()).filter(Boolean);
    return tags.length ? (tags.length > 2 ? `${tags[0]}–${tags[tags.length - 1]}` : tags.join(', ')) : 'Unnumbered equation';
  }

  /**
   * The paper's notation: { macros, symbols, defs, byName }.
   * macros: [{ name, mac, first, count }] for the macros its formulas use;
   * defs: every symbol the paper defines, in document order, with :=  and the
   * like or in words ("let X be", "denote by X"): [{ tex, key, el, pat, scope, text }];
   * symbols: the ones the index lists (each once, leaving out those a proof or a
   * statement keeps to itself).
   */
  function notationIndex(doc, definitions, o) {
    const macros = (definitions && definitions.macros) || {};
    const byName = new Map();
    const heads = Array.from(doc.querySelectorAll('h1, h2, h3, h4')).filter((h) => !h.closest(INSIDE_POPOVER));
    const defs = [];
    for (const el of formulas(doc)) {
      const tex = el.dataset.tex;
      for (const name of commandsIn(tex)) {
        if (!Object.prototype.hasOwnProperty.call(macros, name) || /@|^the/.test(name)) continue;
        let e = byName.get(name);
        if (!e) {
          e = { name, mac: macros[name], first: el, count: 0 };
          byName.set(name, e);
        }
        e.count++;
      }
      if (tex.length < 400) {
        const s = definedSymbol(tex);
        if (s) defs.push({ tex: s, key: texTokens(s).join(' '), el, pat: patternOf(s), scope: scopeOf(el, s, heads), text: false });
      }
    }
    // what the author says a symbol means, with texglass.sty's \tgdefine
    for (const el of doc.querySelectorAll('.tg-define[data-tg-sym]')) {
      if (el.closest(INSIDE_POPOVER)) continue;
      const d = authorDefinition(el);
      if (d) defs.push(d);
    }
    let inText = [];
    if (!(o && o.words === false)) {
      try { inText = textDefinitions(doc); } catch (e) { /* never let a reading aid break the page */ }
    }
    if (inText.length || defs.some((d) => d.author)) {
      defs.push(...inText);
      defs.sort((a, b) => (a.el === b.el ? 0 : a.el.compareDocumentPosition(b.el) & 4 ? -1 : 1));
    }
    const symbols = [];
    const seen = new Set();
    // the author's word on a symbol comes before what the text seems to say
    const said = new Map();
    for (const d of defs) if (d.author && !d.scope.within && !said.has(d.key)) said.set(d.key, d);
    for (const d of defs) {
      if (d.scope.within || seen.has(d.key)) continue;
      seen.add(d.key);
      symbols.push(said.get(d.key) || d);
    }
    // in the order a reader meets them
    return { macros: Array.from(byName.values()), symbols, defs, byName };
  }

  /** Whether definition d holds at formula el (which comes after it). */
  function holdsAt(d, el) {
    if (d.everywhere) return true; // \tgdefine in the preamble
    if (d.el === el || !(d.el.compareDocumentPosition(el) & 4)) return false;
    if (d.scope.within && !d.scope.within.contains(el)) return false;
    if (d.scope.until && !(el.compareDocumentPosition(d.scope.until) & 4)) return false;
    return true;
  }

  /**
   * The definitions a formula uses: for each symbol, the latest definition that
   * holds there; a symbol inside a longer one found too (X in X_t) is left out, unless it
   * sits in the longer one's argument.
   */
  function definitionsUsed(defs, el) {
    const f = texTokens(el.dataset.tex || '');
    const own = definedSymbol(el.dataset.tex || '');
    const ownKey = own ? texTokens(own).join(' ') : null;
    const best = new Map(); // key -> { d, spans }
    const has = new Set(f);
    for (const d of defs) {
      // first the tokens the symbol needs (cheap), then where the formula sits (a DOM
      // comparison, which a long paper would otherwise make millions of times)
      const need = d.pat.need || (d.pat.need = d.pat.toks.filter((t) => typeof t === 'string'));
      if (d.key === ownKey || !need.every((t) => has.has(t)) || !holdsAt(d, el)) continue;
      const spans = occurrences(f, d.pat);
      const had = best.get(d.key);
      if (spans.length && !(had && had.d.author && !d.author)) best.set(d.key, { d, spans });
    }
    const found = Array.from(best.values());
    return found
      .filter((x) => !found.some((y) => y !== x && !y.d.pat.toks.includes(SLOT) && x.spans.every(([a, b]) => y.spans.some(([c, e]) => c <= a && b <= e && e - c > b - a))))
      .map((x) => x.d);
  }

  /** "\name{·}{·}": a macro the way the index shows it, arguments as dots. */
  function sampleOf(e) {
    const n = e.mac.delims ? 0 : Math.max(0, (e.mac.nargs || 0) - (e.mac.def != null ? 1 : 0));
    if (e.mac.delims) return null; // \def\pair(#1,#2): no sample worth guessing
    return '\\' + e.name + '{\\cdot}'.repeat(n);
  }

  /** "\newcommand{\R}{\mathbb{R}}", shortened. */
  function definitionOf(e) {
    const n = e.mac.nargs ? `[${e.mac.nargs}]` : '';
    const d = e.mac.def != null ? `[${e.mac.def}]` : '';
    let body = String(e.mac.body || '');
    if (body.length > 120) body = body.slice(0, 117) + '…';
    return `\\${e.name}${n}${d} → ${body}`;
  }

  // ---------------------------------------------------------------------------
  // Arranging the notation index: by section, by kind, A–Z, and search
  // ---------------------------------------------------------------------------

  const GREEK = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta', 'theta', 'iota', 'kappa', 'lambda', 'mu', 'nu', 'xi', 'omicron', 'pi', 'rho', 'sigma', 'tau', 'upsilon', 'phi', 'chi', 'psi', 'omega'];
  const GREEK_UNI = 'αβγδεζηθικλμνξοπρστυφχψω';
  const GREEK_CAP = 'ΑΒΓΔΕΖΗΘΙΚΛΜΝΞΟΠΡΣΤΥΦΧΨΩ';
  /** The place of a Greek letter's name (\alpha, \Gamma, \varphi) in the alphabet, or -1. */
  function greekIndex(name) {
    const n = String(name).toLowerCase().replace(/^var/, '');
    return GREEK.indexOf(n === 'digamma' ? 'gamma' : n);
  }
  /** A search typed with Greek letters (α, Γ) looks for their names. */
  function greekQuery(q) {
    return String(q).replace(/[α-ωΑ-Ως]/g, (c) => {
      const k = GREEK_UNI.indexOf(c === 'ς' ? 'σ' : c);
      if (k >= 0) return GREEK[k];
      const K = GREEK_CAP.indexOf(c);
      return K >= 0 ? GREEK[K] : c;
    });
  }

  /**
   * Where a symbol goes in A–Z order: { group, key }, group being a capital
   * letter, "Greek" or "Other". tex is the symbol (or "\name" for a macro);
   * decorations such as \mathbb, \hat or \mathcal are looked through.
   */
  function alphaOf(tex) {
    const toks = String(tex).match(/\\[A-Za-z]+|[A-Za-z]|\S/g) || [];
    for (const t of toks) {
      if (/^[A-Za-z]$/.test(t)) return { group: t.toUpperCase(), key: t.toLowerCase() + (t === t.toLowerCase() ? '0' : '1') + tex };
      if (t[0] !== '\\' || t.length < 2) continue; // a lone backslash (from \, or \;) names nothing
      const name = t.slice(1);
      const g = greekIndex(name);
      if (g >= 0) return { group: 'Greek', key: String(g).padStart(2, '0') + (name[0] === name[0].toLowerCase() ? '0' : '1') + tex };
      if (DECOR.test(t) || /^(operatorname|mathrm|text[a-z]*|left|right|[bB]ig+[lr]?|[lr]Vert|[lr]vert|lVert|rVert)$/.test(name)) continue;
      // another command: by its name (\norm under N, \cH under C)
      return { group: name[0].toUpperCase(), key: name.toLowerCase() + '0' + tex };
    }
    return { group: 'Other', key: tex };
  }

  // The kinds the index can group symbols into, in the order shown.
  const KINDS = [
    ['spaces', 'Spaces and sets'],
    ['maps', 'Maps and operators'],
    ['names', 'Named functions'],
    ['constants', 'Constants and parameters'],
    ['other', 'Other symbols'],
  ];
  const KIND_WORDS = [
    ['spaces', /\b(spaces?|sets?|subsets?|algebras?|sigma-algebra|σ-algebra|groups?|subgroups?|rings?|fields?|modules?|manifolds?|tor[iu]s?|lattices?|domains?|categor(y|ies)|class(es)?|collections?|famil(y|ies)|filtrations?|ideals?|intervals?|balls?|spheres?|cones?|graphs?|alphabets?|vector bundles?|bundles?|varieties|variety|cubes?|boxes|simplex|polytopes?|regions?)\b/],
    ['maps', /\b(maps?|mappings?|operators?|semigroups?|norms?|seminorms?|inner products?|measures?|transforms?|derivatives?|projections?|kernels?|functionals?|expectations?|variances?|laws?|distributions?|processes|process|flows?|actions?|morphisms?|isomorphisms?|homomorphisms?|embeddings?|generators?|differentials?|gradients?|laplacians?|convolutions?|products?)\b/],
    ['constants', /\b(constants?|parameters?|numbers?|exponents?|dimensions?|thresholds?|integers?|ranks?|degrees?|rates?|fixed|positive real|real numbers?|radius|radii)\b/],
    ['names', /\bfunctions?\b/],
  ];

  /**
   * The kind of a symbol, guessed from what the paper says about it (words: the
   * text right after the symbol first, then before) and its shape (tex, the
   * macro's body, how many arguments it takes, the formula that defines it).
   * One of the KINDS ids.
   */
  function kindOfSymbol(tex, words, body, nargs, formula) {
    const shape = String(tex) + ' ' + String(body || '');
    if (/\\operatorname|\\DeclareMathOperator|\\mathrm\s*\{\s*[A-Za-z]{2,}\s*\}|\\text(rm|up)?\s*\{\s*[A-Za-z]{2,}\s*\}|\\(log|exp|sin|cos|tan|sinh|cosh|tanh|det|tr|dim|ker|deg|arg|sup|inf|lim|max|min|Pr|gcd)\b/.test(shape) && !/\\mathbb\s*\{?\s*[EP]\b/.test(shape)) return 'names';
    for (const w of words || []) {
      if (!w) continue;
      let best = null;
      for (const [k, re] of KIND_WORDS) {
        const m = re.exec(w.toLowerCase());
        if (m && (!best || m.index < best.at)) best = { k, at: m.index };
      }
      if (best) return best.k;
    }
    if (/\\mathbb\s*\{?\s*[EP]\b|\\(nabla|partial|Delta|mathcal\s*\{?\s*[LF]\})/.test(shape) && (nargs || /\\mathbb\s*\{?\s*[EP]\b/.test(shape))) return 'maps';
    if (/\\(mathbb|mathcal|mathscr|mathfrak|mathsf|cal|scr|frak|Bbb)\s*\{?\s*[A-Z]/.test(shape)) return 'spaces';
    if (nargs || /\\(lVert|lvert|langle|\|)|#1/.test(shape)) return 'maps';
    if (/(:=|\\coloneqq)\s*-?\s*(\d|\\(pi|frac\s*\{?\s*\d|sqrt\s*\{?\s*\d|log\s*\d)\b)/.test(String(formula || ''))) return 'constants';
    return 'other';
  }

  // ---------------------------------------------------------------------------
  // Where things are
  // ---------------------------------------------------------------------------

  function makeLocator(doc) {
    const heads = Array.from(doc.querySelectorAll('h1[id], h2[id], h3[id], h4[id], h5[id], h6[id], strong.run-in[id]')).filter((h) => !h.closest(INSIDE_POPOVER));
    const before = (a, b) => !!(a.compareDocumentPosition(b) & 4);
    return function where(el, graph) {
      const thm = el.closest('.theorem[id]');
      if (thm) return thmName(thm);
      const proof = el.closest('.proof');
      if (proof && graph) {
        // the result this proof belongs to ("Proof of Theorem 2" far from it, too); a proof of a
        // cited result belongs to none, and is named by its section
        const owner = graph.nodes.find((n) => n.proofs.includes(proof));
        if (owner) return `Proof of ${owner.name}`;
      }
      let lo = 0;
      let hi = heads.length - 1;
      let found = null;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (before(heads[mid], el)) { found = heads[mid]; lo = mid + 1; } else hi = mid - 1;
      }
      if (!found) return el.closest('.abstract') ? 'the abstract' : 'the opening pages';
      const t = plainText(found);
      const num = found.querySelector('.secnum');
      const label = num ? `§${num.textContent.trim()} ${t.slice(num.textContent.trim().length).trim()}` : t;
      return label.length > 48 ? label.slice(0, 46) + '…' : label;
    };
  }

  /** A copy of a rendered formula without ids, to show elsewhere. */
  function copyOf(el) {
    const c = el.cloneNode(true);
    c.removeAttribute('id');
    c.querySelectorAll('[id]').forEach((x) => x.removeAttribute('id'));
    return c;
  }

  /**
   * A definition the author gave with texglass.sty's \tgdefine{symbol}{meaning}:
   * the converter leaves <span class="tg-define" data-tg-sym data-tg-meaning>
   * (meaning as HTML), with data-tg-scope="document" when it came from the preamble.
   */
  function authorDefinition(el) {
    const tex = cleanSymbol(el.dataset.tgSym || '') || String(el.dataset.tgSym || '').trim();
    if (!tex) return null;
    const meaning = el.dataset.tgMeaning || '';
    const everywhere = el.dataset.tgScope === 'document';
    const proof = el.closest('.proof');
    return {
      tex, key: texTokens(tex).join(' '), el, pat: patternOf(tex), text: false, author: true, everywhere, meaning,
      words: meaningText(el.ownerDocument, meaning),
      scope: { within: !everywhere && proof ? proof : null, until: null },
    };
  }

  /** The plain words of a meaning given as HTML. */
  function meaningText(doc, html) {
    const box = doc.createElement('div');
    box.innerHTML = html;
    box.querySelectorAll('.katex-mathml').forEach((x) => x.remove());
    box.querySelectorAll('.math[data-tex]').forEach((x) => { x.textContent = x.dataset.tex; });
    return box.textContent.replace(/\s+/g, ' ').trim();
  }

  /** What shows a definition: the sentence that introduces the symbol, or the formula with :=. */
  function shownOf(d, marks) {
    if (d.author) {
      const box = d.el.ownerDocument.createElement('span');
      box.className = 'insight-author-def';
      box.innerHTML = d.meaning;
      return box;
    }
    if (d.text) {
      const box = sentenceOf(d, marks);
      if (box) return box;
    }
    return copyOf(d.el);
  }

  // ---------------------------------------------------------------------------
  // The dependency map, as an SVG
  // ---------------------------------------------------------------------------

  /** Small results that serve a bigger one: lemmas, claims, steps. */
  const SMALL = /^(lemma|lem|lemm|claim|sublemma|step|fact|observation|obs|technical)$/i;
  const isSmall = (n) => SMALL.test(n.kind) || SMALL.test(wordOf(n.name));

  /**
   * Chains of small lemmas that only serve one result: Map(root → [lemmas]),
   * the lemmas in document order. A lemma folds into a result when everything
   * that uses it folds into that result too; a group needs two lemmas or more.
   */
  function foldGroups(graph) {
    const memo = new Map();
    const into = (n) => {
      if (memo.has(n)) return memo.get(n);
      memo.set(n, n); // a cycle stops here
      let r = n;
      if (isSmall(n) && n.usedBy.size) {
        let t;
        for (const u of n.usedBy) {
          const x = into(u);
          if (t === undefined) t = x;
          else if (t !== x) { t = null; break; }
        }
        if (t && t !== n) r = t;
      }
      memo.set(n, r);
      return r;
    };
    const groups = new Map();
    for (const n of graph.nodes) {
      const r = into(n);
      if (r === n) continue;
      if (!groups.has(r)) groups.set(r, []);
      groups.get(r).push(n);
    }
    for (const [r, list] of groups) if (list.length < 2) groups.delete(r);
    return groups;
  }

  /**
   * Lay the map out: results in columns, left to right, a result one column right
   * of everything it uses; cited works in the first column. With sections on,
   * each section of the paper is a band across the map. Folded lemmas are drawn
   * as their result.
   *
   *   o.cites      draw cited works as leaves
   *   o.sections   group by section
   *   o.fold       fold chains of small lemmas into the result they serve
   *   o.expanded   Set of ids of results whose folded lemmas are shown anyway
   *   o.eqs        numbered equations to draw (pinned ones), as leaves:
   *                [{ eq: true, key, el, name, order, usedBy: Set(node) }]
   *   o.hidden     Set of keys the reader hid; o.showHidden draws them anyway, faded
   *   o.pos        { key: { x, y } } where the reader dragged things
   *   o.all        draw every result, linked or not (while the reader draws a link)
   *   o.pinned     Map(key → 'self' | 'uses' | 'usedBy' | 'both'), o.pinSub Set of keys a pin brings along
   */
  function layout(graph, o) {
    o = o || {};
    const groups = o.fold ? foldGroups(graph) : new Map();
    const foldedInto = new Map(); // lemma → the result drawn for it
    for (const [r, list] of groups) {
      if (o.expanded && o.expanded.has(r.id)) continue;
      for (const m of list) foldedInto.set(m, r);
    }
    const drawnOf = (n) => foldedInto.get(n) || n;
    const showCites = !!o.cites && graph.cites && graph.cites.length > 0;
    const hidden = o.hidden || new Set();
    const gone = (x) => !o.showHidden && hidden.has(x.key);
    const eqList = (o.eqs || []).filter((e) => !gone(e));

    // the edges between what is drawn, merged: [{ a, b, statement, proof, guessed, cite }]
    const edgeMap = new Map();
    const key = (x) => (x.cite ? 'c' + x.order : x.eq ? 'e' + x.order : String(x.order));
    const addEdge = (a, b, e, cite) => {
      if (a === b || gone(a) || gone(b)) return;
      const k = key(a) + '>' + key(b);
      let d = edgeMap.get(k);
      if (!d) {
        d = { a, b, statement: false, proof: false, guessed: true, cite: cite === true, eq: cite === 'eq', mine: !!e.mine };
        edgeMap.set(k, d);
      }
      d.statement = d.statement || !!e.statement;
      d.proof = d.proof || !!e.proof;
      if (!e.guessed) d.guessed = false;
      if (!e.mine) d.mine = false;
    };
    for (const n of graph.nodes) {
      const b = drawnOf(n);
      for (const [dep, e] of n.edges) addEdge(drawnOf(dep), b, e);
      if (showCites) for (const [c, e] of n.cites) addEdge(c, b, { statement: e.statement, proof: e.proof, guessed: false }, true);
    }
    for (const q of eqList) for (const n of q.usedBy) addEdge(q, drawnOf(n), { proof: true, guessed: false }, 'eq');
    const edges = Array.from(edgeMap.values());
    const into = new Map(); // drawn thing → [edges into it]
    const has = new Set();
    for (const e of edges) {
      has.add(e.a);
      has.add(e.b);
      if (!into.has(e.b)) into.set(e.b, []);
      into.get(e.b).push(e);
    }
    // drawing an arrow of the reader's own: every result can be its other end
    const nodes = graph.nodes.filter((n) => has.has(n) || (o.all && drawnOf(n) === n && !gone(n)));
    const cites = showCites ? graph.cites.filter((c) => has.has(c)) : [];
    const eqs = eqList; // drawn even when no result refers to them

    // columns
    const col = new Map();
    const visiting = new Set();
    const colOf = (n) => {
      if (col.has(n)) return col.get(n);
      if (n.cite || n.eq) { col.set(n, 0); return 0; }
      if (visiting.has(n)) return 0; // a cycle: break it here
      visiting.add(n);
      let c = 0;
      for (const e of into.get(n) || []) c = Math.max(c, colOf(e.a) + 1);
      visiting.delete(n);
      col.set(n, c);
      return c;
    };
    nodes.forEach(colOf);
    cites.forEach(colOf);
    eqs.forEach(colOf);

    // bands: one per section, in the paper's order, or one for everything
    const sectionOf = new Map();
    for (const n of nodes) sectionOf.set(n, n.section || null);
    for (const c of [...cites, ...eqs]) {
      // a cited work (or an equation) sits with the first result that cites it
      let first = null;
      for (const e of edges) if (e.a === c && (!first || e.b.order < first.order)) first = e.b;
      sectionOf.set(c, first ? first.section || null : c.section || null);
    }
    const used = new Set(sectionOf.values());
    const grouped = !!o.sections && used.size > 1;
    const bands = [];
    if (grouped) {
      if (used.has(null)) bands.push({ section: null, items: [] });
      for (const s of graph.sections || []) if (used.has(s)) bands.push({ section: s, items: [] });
    } else bands.push({ section: null, items: [] });
    const bandOf = new Map(bands.map((b) => [b.section, b]));
    for (const x of [...cites, ...eqs, ...nodes]) (grouped ? bandOf.get(sectionOf.get(x)) : bands[0]).items.push(x);

    const ROW = 34;
    const H = 24;
    const LABEL = grouped ? 20 : 0;
    const shownFold = new Map(); // result → the lemmas folded into it, on this map
    for (const [r, list] of groups) if (has.has(r) && !(o.expanded && o.expanded.has(r.id))) shownFold.set(r, list);
    const width = (n) => (n.eq ? Math.min(130, 18 + n.name.length * 6.6) : n.cite ? Math.min(150, 16 + (n.label.length + n.who.length + 1) * 6.6) : Math.min(190, 18 + n.name.length * 7.2) + (shownFold.has(n) ? 26 : 0));
    const ncols = Math.max(0, ...Array.from(col.values())) + 1;
    const colW = new Array(ncols).fill(0);
    for (const [n, c] of col) colW[c] = Math.max(colW[c], width(n));
    const xs = new Map();
    const colX = [];
    let x = 12;
    for (let c = 0; c < ncols; c++) {
      colX[c] = x;
      if (colW[c]) x += colW[c] + 70;
    }
    const y = new Map();
    let top = 8;
    for (const band of bands) {
      band.y0 = top;
      const start = top + LABEL + 4;
      let bottom = start;
      const cols = [];
      for (const n of band.items) (cols[col.get(n)] || (cols[col.get(n)] = [])).push(n);
      cols.forEach((list) => {
        if (!list) return;
        // order by where the things they use sit (in this band), then by document order
        const bary = (n) => {
          let s = 0;
          let k = 0;
          for (const e of into.get(n) || []) if (y.has(e.a) && y.get(e.a) >= start) { s += y.get(e.a); k++; }
          return k ? s / k : null;
        };
        const keyed = list.map((n) => ({ n, b: bary(n) }));
        keyed.sort((a, b) => (a.b == null || b.b == null ? a.n.order - b.n.order : a.b - b.b || a.n.order - b.n.order));
        let next = start;
        for (const { n, b } of keyed) {
          const t = Math.max(next, b == null ? next : Math.round(b));
          y.set(n, t);
          xs.set(n, colX[col.get(n)]);
          next = t + ROW;
        }
        bottom = Math.max(bottom, next);
      });
      band.y1 = bottom;
      top = bottom + (grouped ? 6 : 0);
      band.label = band.section
        ? (band.section.num ? `§${band.section.num} ` : '') + band.section.title
        : grouped ? 'Before the first section' : '';
      if (band.label.length > 60) band.label = band.label.slice(0, 58) + '…';
    }
    // where the reader dragged things: there instead, and the bands and the
    // map grow to hold them
    let w = Math.max(x - 58, 200);
    let h = Math.max(top + 4, 40);
    const pos = o.pos || {};
    let moved = false;
    for (const it of xs.keys()) {
      const p = it.key && pos[it.key];
      if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
      xs.set(it, Math.max(2, p.x));
      y.set(it, Math.max(2, p.y));
      moved = true;
    }
    if (moved) {
      for (const band of bands) {
        if (!band.items.length) continue;
        const ys = band.items.map((it) => y.get(it));
        band.y0 = Math.min(band.y0, Math.min(...ys) - LABEL - 4);
        band.y1 = Math.max(band.y1, Math.max(...ys) + ROW);
      }
      for (const [it, px] of xs) {
        w = Math.max(w, px + width(it) + 30);
        h = Math.max(h, y.get(it) + H + 10);
      }
      for (const band of bands) h = Math.max(h, band.y1 + 4);
    }
    for (const band of bands) delete band.items;
    return {
      nodes, cites, eqs, edges, x: xs, y, width, H, bands: grouped ? bands : [], grouped,
      drawnOf, foldedInto, groups, shownFold, hidden, moved,
      pinned: o.pinned || new Map(), pinSub: o.pinSub || new Set(),
      size: { w, h },
    };
  }

  /** The path of an arrow from a to b on a laid-out map. */
  function edgePath(lay, a, b) {
    const H = lay.H;
    const x1 = lay.x.get(a) + lay.width(a);
    const y1 = lay.y.get(a) + H / 2;
    const x2 = lay.x.get(b);
    const y2 = lay.y.get(b) + H / 2;
    const back = x2 <= x1;
    const dx = back ? 40 : Math.max(24, (x2 - x1) / 2);
    return `M${x1},${y1} C${x1 + dx},${y1} ${x2 - dx},${y2} ${x2 - 4},${y2}`;
  }

  const PIN_PATH = 'M-2.6,-5.5 h5.2 l-0.9,3.6 l2.6,2.4 h-3.1 l-0.8,4.6 l-0.8,-4.6 h-3.1 l2.6,-2.4 z';

  function mapSvg(lay) {
    const parts = [];
    const { H } = lay;
    const k = (x) => (x.cite ? 'c' + x.order : x.eq ? 'e' + x.order : String(x.order));
    // what the reader did to a node: pinned (a pin by its corner), brought along by a pin, hidden
    const marks = (x) => {
      const d = lay.pinned.get(x.key);
      return (d ? ' dep-pinned' + (d !== 'self' ? ' dep-pinned-' + d : '') : lay.pinSub.has(x.key) ? ' dep-pinned-sub' : '') +
        (lay.hidden.has(x.key) ? ' dep-hidden' : '');
    };
    const pinMark = (x, px, py) => (lay.pinned.get(x.key) ? `<g class="dep-pin-mark" transform="translate(${px + 3},${py + 2})" aria-hidden="true"><circle r="6.5"/><path d="${PIN_PATH}" transform="scale(0.8)"/></g>` : '');
    const said = (x) => (lay.pinned.get(x.key) ? ', pinned' : '') + (lay.hidden.has(x.key) ? ', hidden' : '');
    const w = lay.size.w + 12;
    lay.bands.forEach((b, i) => {
      parts.push(
        `<g class="dep-band${i % 2 ? ' dep-band-odd' : ''}"${b.section ? ` data-sec="${esc(b.section.id)}"` : ''}><rect x="2" y="${b.y0}" width="${w - 4}" height="${b.y1 - b.y0}" rx="6"/>` +
          `<text x="10" y="${b.y0 + 14}">${esc(b.label)}</text></g>`
      );
    });
    for (const e of lay.edges) {
      const d = e.a;
      const n = e.b;
      if (!lay.x.has(d) || !lay.x.has(n)) continue;
      const cls = 'dep-edge' + (e.cite ? ' dep-cite-edge' : e.eq ? ' dep-eq-edge' : e.mine ? ' dep-mine' : e.proof ? ' dep-proof' : ' dep-stmt') +
        (e.guessed && !e.cite && !e.eq ? ' dep-guess' : '') + (lay.hidden.has(d.key) || lay.hidden.has(n.key) ? ' dep-hidden' : '');
      parts.push(`<path class="${cls}" data-from="${k(d)}" data-to="${k(n)}" d="${edgePath(lay, d, n)}" marker-end="url(#dep-arrow)"/>`);
    }
    for (const q of lay.eqs) {
      const qw = lay.width(q);
      const qx = lay.x.get(q);
      const qy = lay.y.get(q);
      parts.push(
        `<g class="dep-node dep-eqnode${marks(q)}" data-e="${q.order}" tabindex="0" role="button" aria-label="${esc('Equation ' + q.name + said(q))}">` +
          `<rect x="${qx}" y="${qy}" width="${qw}" height="${H}" rx="${H / 2}"/>` +
          `<text x="${qx + qw / 2}" y="${qy + H / 2 + 4.5}" text-anchor="middle">${esc(q.name)}</text>${pinMark(q, qx, qy)}</g>`
      );
    }
    for (const c of lay.cites) {
      const cw = lay.width(c);
      const label = `${c.label} ${c.who}`.trim();
      parts.push(
        `<g class="dep-node dep-citenode${marks(c)}" data-c="${c.order}" tabindex="0" role="button" aria-label="${esc('Cited work ' + label + said(c))}">` +
          `<rect x="${lay.x.get(c)}" y="${lay.y.get(c)}" width="${cw}" height="${H}" rx="${H / 2}"/>` +
          `<text x="${lay.x.get(c) + cw / 2}" y="${lay.y.get(c) + H / 2 + 4.5}" text-anchor="middle">${esc(label.length > 22 ? label.slice(0, 21) + '…' : label)}</text>${pinMark(c, lay.x.get(c), lay.y.get(c))}</g>`
      );
    }
    for (const n of lay.nodes) {
      const nw = lay.width(n);
      const label = n.name.length > 24 ? n.name.slice(0, 23) + '…' : n.name;
      const main = /^(theorem|thm|maintheorem|mainthm|corollary|cor)$/i.test(n.kind) ? ' dep-main' : '';
      const x = lay.x.get(n);
      const y = lay.y.get(n);
      const folded = lay.shownFold.get(n);
      const tw = folded ? nw - 26 : nw;
      parts.push(
        `<g class="dep-node dep-${n.style}${main}${folded ? ' dep-has-fold' : ''}${marks(n)}" data-n="${n.order}" tabindex="0" role="button" aria-label="${esc(n.name + (n.note ? ' (' + n.note + ')' : '') + (folded ? `, with ${folded.length} lemmas folded in` : '') + said(n))}">` +
          `<rect x="${x}" y="${y}" width="${nw}" height="${H}" rx="5"/>` +
          `<text x="${x + tw / 2}" y="${y + H / 2 + 4.5}" text-anchor="middle">${esc(label)}</text>${pinMark(n, x, y)}</g>`
      );
      if (folded) {
        parts.push(
          `<g class="dep-fold" data-fold="${esc(n.id)}" tabindex="0" role="button" aria-label="${esc(`Show the ${folded.length} lemmas folded into ${n.name}`)}">` +
            `<rect x="${x + nw - 25}" y="${y + 4}" width="21" height="${H - 8}" rx="${(H - 8) / 2}"/>` +
            `<text x="${x + nw - 14.5}" y="${y + H / 2 + 4}" text-anchor="middle">+${folded.length}</text></g>`
        );
      } else if (lay.groups.has(n) && lay.x.has(n)) {
        // folding is on and this result's lemmas are out: a small button folds them back
        parts.push(
          `<g class="dep-fold dep-unfold" data-fold="${esc(n.id)}" tabindex="0" role="button" aria-label="${esc(`Fold the lemmas that only serve ${n.name} back into it`)}">` +
            `<rect x="${x + nw + 3}" y="${y + 5}" width="15" height="${H - 10}" rx="${(H - 10) / 2}"/>` +
            `<text x="${x + nw + 10.5}" y="${y + H / 2 + 4}" text-anchor="middle">−</text></g>`
        );
      }
    }
    return (
      `<svg class="dep-map" width="${w}" height="${lay.size.h}" viewBox="0 0 ${w} ${lay.size.h}" xmlns="http://www.w3.org/2000/svg">` +
      '<defs><marker id="dep-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L8,4 L0,8 z" class="dep-arrowhead"/></marker></defs>' +
      parts.join('') +
      '</svg>'
    );
  }

  /** The key for the legend under a map: how each kind of line looks. */
  function legendHtml(lay) {
    const line = (cls) => `<svg width="34" height="10" aria-hidden="true"><path class="dep-edge ${cls}" d="M2,5 L32,5"/></svg>`;
    const items = [];
    const any = (f) => lay.edges.some(f);
    if (any((e) => !e.cite && !e.eq && !e.mine && e.proof && !e.guessed)) items.push(`${line('dep-proof')} used in a proof`);
    if (any((e) => !e.cite && !e.eq && !e.mine && !e.proof && !e.guessed)) items.push(`${line('dep-stmt')} named in a statement`);
    if (any((e) => !e.cite && !e.eq && e.guessed)) items.push(`${line('dep-proof dep-guess')} suggested by the wording (no link in the text)`);
    if (any((e) => e.mine)) items.push(`${line('dep-mine')} your own link`);
    if (lay.pinned.size) items.push(`<svg width="14" height="14" aria-hidden="true"><g class="dep-pin-mark" transform="translate(7,7)"><circle r="6.5"/><path d="${PIN_PATH}" transform="scale(0.8)"/></g></svg> pinned`);
    if (lay.cites.length) items.push('<span class="dep-key-cite" aria-hidden="true"></span> cited work');
    if (lay.shownFold.size) items.push('<span class="dep-key-fold" aria-hidden="true">+2</span> lemmas folded in (pick to show)');
    return items.length ? `<div class="dep-legend">${items.map((i) => `<span>${i}</span>`).join('')}</div>` : '';
  }

  /**
   * Everything n uses, directly or not (dir 'uses'), everything that uses it
   * ('usedBy'), or both ('both').
   */
  function closure(n, dir, expand) {
    if (dir === 'both') return new Set([...closure(n, 'uses', expand), ...closure(n, 'usedBy', expand)]);
    const out = new Set();
    const stack = [n];
    while (stack.length) {
      for (const m of stack.pop()[dir]) if (!out.has(m) && m !== n) {
        out.add(m);
        if (!expand || expand(m)) stack.push(m);
      }
    }
    return out;
  }

  /** As closure(), but only along links written in the text, not guessed ones. */
  function explicitClosure(n, dir, expand) {
    if (dir === 'both') return new Set([...explicitClosure(n, 'uses', expand), ...explicitClosure(n, 'usedBy', expand)]);
    const out = new Set();
    const stack = [n];
    const sure = (a, b) => { const e = a.edges && a.edges.get(b); return e && !e.guessed; }; // a uses b
    while (stack.length) {
      const x = stack.pop();
      for (const m of x[dir]) {
        if (out.has(m) || m === n) continue;
        if (!(dir === 'uses' ? sure(x, m) : sure(m, x))) continue;
        out.add(m);
        if (!expand || expand(m)) stack.push(m);
      }
    }
    return out;
  }

  /**
   * The results that use `t`, directly (direct) or not: t is a result of the
   * graph, or { eq: true, el } for a displayed equation, used by the results
   * that refer to it and, unless direct, by whatever rests on those.
   */
  function usersOf(g, t, direct) {
    const first = t.eq
      ? g.nodes.filter((n) => n.eqs && Array.from(n.eqs).some((m) => m === t.el || t.el.contains(m) || m.contains(t.el)))
      : Array.from(t.usedBy || []);
    const out = new Set(first);
    if (!direct) for (const n of first) for (const m of closure(n, 'usedBy')) out.add(m);
    if (!t.eq) out.delete(t);
    return out;
  }

  /**
   * Search by structure: the results that use every one of q.inc (any one, with
   * q.any) and none of q.exc, in document order. With no q.inc, every result
   * that uses none of q.exc. q.direct counts only links written in the result
   * itself, not what it uses through other results. Terms as for usersOf().
   */
  function searchByUse(g, q) {
    const inc = (q && q.inc) || [];
    const exc = (q && q.exc) || [];
    const direct = !!(q && q.direct);
    let pool;
    if (!inc.length) pool = new Set(g.nodes);
    else {
      const sets = inc.map((t) => usersOf(g, t, direct));
      pool = q.any
        ? new Set(sets.flatMap((s) => Array.from(s)))
        : new Set(Array.from(sets[0]).filter((n) => sets.every((s) => s.has(n))));
    }
    for (const t of exc) {
      for (const m of usersOf(g, t, direct)) pool.delete(m);
      if (!t.eq) pool.delete(t);
    }
    return Array.from(pool).sort((a, b) => a.order - b.order);
  }

  // ---------------------------------------------------------------------------
  // The UI
  // ---------------------------------------------------------------------------

  function attach(opts) {
    const doc = opts.root;
    const document_ = doc.ownerDocument || document;
    let defs = null;
    let graph = null;
    let index = null;
    let locate = null;
    let hoverOn = opts.hover !== false;
    // Parts the reader can switch off in Settings (src/features.js): the map
    // (Map tab, larger map, "Uses / Used in" under previews), the notation
    // index, the "What does this use?" buttons and symbols introduced in words.
    const feats = { map: true, notation: true, uses: true, words: true };
    const symbolCache = new Map(); // tex -> html
    let directDependencies = false;

    const getGraph = () => graph || (graph = applyLinks(dependencyGraph(doc), edits.link));
    const getIndex = () => index || (index = notationIndex(doc, defs, { words: feats.words }));
    const getLocate = () => locate || (locate = makeLocator(doc));
    const where = (el) => getLocate()(el, getGraph());

    let refreshViews = () => {};
    // counts changes to the page (and to the features); a view drawn since the last one needs no redraw
    let pageGen = 0;
    function invalidate() {
      pageGen++;
      graph = null;
      index = null;
      locate = null;
      eqCache = null;
      clearTimeout(marking);
      if (Object.keys(edits.pin).length || touchOnly()) marking = setTimeout(markPins, 400); // once the page has settled
      hidePop();
      refreshViews();
      refocus();
    }

    function setDefinitions(d) {
      if (d !== defs) symbolCache.clear();
      defs = d || null;
      index = null;
    }

    /** Fill elements carrying data-sym with the rendered symbol, once rendered. */
    function renderSymbols(container) {
      const els = Array.from(container.querySelectorAll('[data-sym]'));
      const missing = Array.from(new Set(els.map((e) => e.dataset.sym).filter((t) => !symbolCache.has(t))));
      const put = () => {
        for (const e of els) {
          const h = symbolCache.get(e.dataset.sym);
          if (h) { e.innerHTML = h; e.removeAttribute('data-sym'); }
        }
      };
      if (!missing.length || !opts.renderTex) { put(); return Promise.resolve(); }
      return Promise.resolve(opts.renderTex(missing, defs))
        .then((htmls) => {
          if (!htmls) return;
          missing.forEach((t, k) => { if (htmls[k] && !/math-error|katex-error/.test(htmls[k])) symbolCache.set(t, htmls[k]); });
          put();
        })
        .catch(() => {});
    }

    // --- notation on hover ------------------------------------------------------

    const pop = document_.createElement('div');
    pop.className = 'insight-popover ref-popover';
    pop.setAttribute('role', 'tooltip');
    pop.hidden = true;
    document_.body.appendChild(pop);
    let showTimer = null;
    let hideTimer = null;
    let popFor = null;
    let popView = null; // the map view whose node the popover previews
    let under = null; // the formula the pointer is on

    /** Put the popover by `el`, all of it inside the window (src/popover.js when loaded). */
    function placePop(el) {
      const P = (document_.defaultView || {}).TeXglassPopover;
      if (P) return P.place(pop, el);
      const r = el.getBoundingClientRect();
      const width = pop.offsetWidth;
      pop.style.left = Math.max(16, Math.min(r.left, window.innerWidth - width - 16)) + 'px';
      const h = pop.offsetHeight;
      pop.style.top = (r.bottom + h > window.innerHeight && r.top - h > 0 ? r.top - h : r.bottom) + 'px';
    }

    /** Hide the popover. A timer that hides it late leaves a pending show alone. */
    function hidePop(late) {
      if (late !== true) clearTimeout(showTimer);
      clearTimeout(hideTimer);
      pop.hidden = true;
      popFor = null;
      popView = null;
    }

    /** What to say about the notation in a formula: [{ kind, … }], rarest first. */
    function notesFor(el) {
      const tex = el.dataset.tex || '';
      const idx = getIndex();
      const out = [];
      const archived = archivedSet(); // the reader archived these: no note for them
      // symbols one sentence introduces together share one note
      const bySentence = new Map();
      for (const d of definitionsUsed(idx.defs, el)) {
        if (archived.has('s:' + d.key)) continue;
        const at = d.text ? sentenceAround(d.run.text, d.at)[0] : -1;
        const same = d.text && out.find((n) => n.s.run === d.run && bySentence.get(n) === at);
        if (same) { same.group.push(d); continue; }
        const n = { kind: 'symbol', s: d, group: [d] };
        bySentence.set(n, at);
        out.push(n);
      }
      const macros = [];
      for (const name of commandsIn(tex)) {
        const e = idx.byName.get(name);
        if (e && !archived.has('m:' + e.name)) macros.push(e);
      }
      macros.sort((a, b) => a.count - b.count);
      for (const e of macros) out.push({ kind: 'macro', e });
      return out.slice(0, 5);
    }

    function noteHtml(n, el) {
      if (n.kind === 'symbol' && n.s.author) {
        const sym = `<span class="insight-sym" data-sym="${esc(n.s.tex)}"><code>${esc(n.s.tex)}</code></span>`;
        return `<div class="insight-note"><div class="insight-note-what">${sym}: </div>` +
          `<div class="insight-note-where">The author's description${n.s.everywhere ? '' : `, in <a href="#" data-go="s">${esc(where(n.s.el))}</a>`}</div>${popPinBtn('s:' + n.s.key, n.s.tex)}${popArchiveBtn('s:' + n.s.key, n.s.tex)}</div>`;
      }
      if (n.kind === 'symbol') {
        return `<div class="insight-note"><div class="insight-note-what"></div>` +
          `<div class="insight-note-where">${n.s.text ? `${n.group.map((d) => `<span class="insight-sym" data-sym="${esc(d.tex)}"><code>${esc(d.tex)}</code></span>`).join(', ')} introduced in` : 'Defined in'} <a href="#" data-go="s">${esc(where(n.s.el))}</a></div>${popPinBtn('s:' + n.s.key, n.s.tex)}${popArchiveBtn('s:' + n.s.key, n.s.tex)}</div>`;
      }
      const e = n.e;
      const sample = sampleOf(e);
      const first = e.first === el ? 'first used here' : `first used in <a href="#" data-go="m">${esc(where(e.first))}</a>`;
      return `<div class="insight-note"><div class="insight-note-what">${sample ? `<span class="insight-sym" data-sym="${esc(sample)}"></span> ` : ''}<code>${esc(definitionOf(e))}</code></div>` +
        `<div class="insight-note-where">Macro, ${first}${e.count > 1 ? ` · ${e.count} formulas` : ''}</div>${popPinBtn('m:' + e.name, '\\' + e.name)}${popArchiveBtn('m:' + e.name, '\\' + e.name)}</div>`;
    }

    // Symbols archived from the preview on screen: key → { what, pins: [[key, d]] } (the pins
    // the archive took away, for Undo). Each keeps its Undo line until the preview closes.
    let popArchived = new Map();
    function showNotes(el, keep) {
      if (!keep) popArchived = new Map();
      const notes = notesFor(el);
      if (!notes.length && !popArchived.size) return;
      const body = document_.createElement('div');
      body.className = 'ref-popover-body insight-pop-body';
      const undoLines = Array.from(popArchived, ([key, a]) => `<div class="insight-note insight-note-archived"><span><code>${esc(a.what)}</code> archived: it no longer shows on hover or in the Notation list.</span> <button type="button" class="insight-pop-unarchive" data-pop-unarchive="${esc(key)}" aria-label="Undo: bring back ${esc(a.what)}">Undo</button></div>`);
      body.innerHTML = '<div class="insight-pop-title">Notation</div>' + notes.map((n) => noteHtml(n, el)).join('') + undoLines.join('');
      const boxes = body.querySelectorAll('.insight-note');
      notes.forEach((n, k) => {
        const box = boxes[k];
        if (n.kind === 'symbol') box.querySelector('.insight-note-what').appendChild(shownOf(n.s, n.group.map((d) => d.el)));
        const go = box.querySelector('a[data-go]');
        if (go) go._target = n.kind === 'symbol' ? n.s.el : n.e.first;
        box._keys = n.kind === 'symbol' ? n.group.map((d) => 's:' + d.key) : ['m:' + n.e.name]; // what the note is about
        const pin = box.querySelector('[data-pop-pin]');
        if (pin && opts.edits) box.appendChild(setDestination([pin.dataset.popPin]));
      });
      renderSymbols(body);
      if (pop.parentNode !== document_.body) document_.body.appendChild(pop);
      pop.replaceChildren(body);
      pop.hidden = false;
      popFor = el;
      const width = Math.min(520, window.innerWidth - 32);
      pop.style.width = width + 'px';
      // below or above, whichever fits; capped to the window and scrolled when it fits on neither side
      placePop(el);
    }

    doc.addEventListener('mouseover', (e) => {
      if (!hoverOn) return;
      const el = e.target.closest && e.target.closest('.math[data-tex]');
      if (!el || el.closest(INSIDE_POPOVER)) return;
      if (el === popFor) { clearTimeout(hideTimer); return; }
      clearTimeout(showTimer);
      under = el;
      showTimer = setTimeout(() => {
        if (under === el) {
          hidePop();
          showNotes(el);
        }
      }, opts.delay != null ? opts.delay : 500);
    });
    doc.addEventListener('mouseout', (e) => {
      const el = e.target.closest && e.target.closest('.math[data-tex]');
      if (!el || el.contains(e.relatedTarget)) return;
      if (under === el) under = null;
      clearTimeout(showTimer);
      if (el === popFor && !pop.contains(e.relatedTarget)) {
        clearTimeout(hideTimer);
        hideTimer = setTimeout(() => hidePop(true), 250);
      }
    });
    // a bottom sheet on a touch screen (src/popover.js) was closed by a tap outside or a swipe
    pop.addEventListener('tg-sheet-close', () => hidePop());
    pop.addEventListener('mouseenter', () => clearTimeout(hideTimer));
    pop.addEventListener('mouseleave', (e) => {
      if (popFor && popFor.contains(e.relatedTarget)) return;
      hideTimer = setTimeout(() => hidePop(true), 250);
    });
    pop.addEventListener('click', (e) => {
      const arch = e.target.closest('[data-pop-archive]');
      if (arch) {
        // archive it from its preview: the note gives way to a line that can take it back
        e.preventDefault();
        const key = arch.dataset.popArchive;
        const el = popFor;
        // the pins archiving takes away (the row's and its macro/symbol twin's), for Undo
        const pins = [key, archiveTwin(key)].filter((k) => k && allPins().has(k)).map((k) => [k, allPins().get(k)]);
        setArchived(key, true);
        popArchived.set(key, { what: arch.dataset.what, pins });
        // the other symbols of the formula (also ones the same sentence introduced) stay
        if (el) showNotes(el, true);
        const undo = pop.querySelector(`[data-pop-unarchive="${CSS.escape(key)}"]`);
        if (undo) undo.focus();
        return;
      }
      const back = e.target.closest('[data-pop-unarchive]');
      if (back) {
        e.preventDefault();
        const key = back.dataset.popUnarchive;
        const a = popArchived.get(key);
        popArchived.delete(key);
        setArchived(key, false);
        for (const [k, d] of (a && a.pins) || []) setPin(k, d); // pinned as before
        const el = popFor;
        if (el) showNotes(el, true); // its note is back; the other Undo lines stay
        // its note's Archive button (a row it shares with symbols from the same sentence too),
        // else another control in the preview, so the keyboard stays in it
        const twin = archiveTwin(key);
        const box = Array.from(pop.querySelectorAll('.insight-note')).find((b) => (b._keys || []).some((k) => k === key || k === twin));
        const again = (box && box.querySelector('[data-pop-archive]')) || pop.querySelector('[data-pop-unarchive], [data-pop-archive], button, a[href]');
        if (again) again.focus();
        return;
      }
      const pin = e.target.closest('[data-pop-pin]');
      if (pin) {
        // pin a symbol or macro from its preview: it joins the Notation tab's pinned rows
        e.preventDefault();
        togglePin(pin.dataset.popPin);
        setPinPressed(pin, allPins().has(pin.dataset.popPin), pin.dataset.what);
        return;
      }
      const a = e.target.closest('a[data-go]');
      if (!a || !a._target) return;
      e.preventDefault();
      const t = a._target;
      hidePop();
      opts.jump(t);
    });
    document_.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !pop.hidden) hidePop();
    });
    doc.addEventListener('mousedown', () => { clearTimeout(showTimer); });
    (doc.closest('.pane') || window).addEventListener('scroll', () => { if (!pop.hidden) hidePop(); }, { passive: true });

    // --- previews of the results in the map ------------------------------------------
    //
    // Resting on a node of the map, in the side panel or in the larger map, shows the
    // result itself, as a reference link in the text does. The preview is a copy of
    // the rendered statement, made only when the pointer rests on a node.

    function showResult(g, view) {
      const n = g.dataset.c != null ? view.body._cites && view.body._cites[Number(g.dataset.c)]
        : g.dataset.e != null ? view.body._eqs && view.body._eqs[Number(g.dataset.e)]
          : view.body._nodes && view.body._nodes[Number(g.dataset.n)];
      if (!n || !n.el || !n.el.isConnected) return;
      const body = document_.createElement('div');
      body.className = 'ref-popover-body dep-preview';
      const text = document_.createElement('div');
      text.className = 'document dep-preview-text';
      if (n.cite) {
        // an entry of the bibliography, kept in a list of its own
        const list = document_.createElement('ol');
        list.className = 'dep-preview-bib';
        list.appendChild(copyOf(n.el));
        const sec = document_.createElement('section');
        sec.className = 'bibliography';
        sec.appendChild(list);
        text.appendChild(sec);
      } else text.appendChild(copyOf(n.el));
      body.appendChild(text);
      if (n.key && opts.edits) body.prepend(setDestination([n.key]));
      // a modal dialog sits above the page, so the preview goes inside it there
      const host = g.closest('dialog') || document_.body;
      if (pop.parentNode !== host) host.appendChild(pop);
      pop.replaceChildren(body);
      pop.hidden = false;
      popFor = g;
      popView = view;
      let width = Math.min(560, window.innerWidth - 32);
      pop.style.width = width + 'px';
      let extra = 0;
      body.querySelectorAll('.math-display, .tg-diagram').forEach((el) => {
        extra = Math.max(extra, el.scrollWidth - el.clientWidth);
      });
      if (extra > 0) {
        width = Math.min(width + extra + 2, window.innerWidth - 32);
        pop.style.width = width + 'px';
      }
      // below or above, whichever fits; capped to the window and scrolled when it fits on neither side
      placePop(g);
    }

    function wirePreviews(view) {
      let over = null;
      view.body.addEventListener('mouseover', (e) => {
        const g = e.target.closest && e.target.closest('.dep-node');
        if (!g) return;
        if (g === popFor) { clearTimeout(hideTimer); return; }
        clearTimeout(showTimer);
        over = g;
        showTimer = setTimeout(() => {
          if (over === g && g.isConnected) {
            hidePop();
            showResult(g, view);
          }
        }, opts.nodeDelay != null ? opts.nodeDelay : 300);
      });
      view.body.addEventListener('mouseout', (e) => {
        const g = e.target.closest && e.target.closest('.dep-node');
        if (!g || g.contains(e.relatedTarget)) return;
        if (over === g) over = null;
        clearTimeout(showTimer);
        if (g === popFor && !pop.contains(e.relatedTarget)) {
          clearTimeout(hideTimer);
          hideTimer = setTimeout(() => hidePop(true), 250);
        }
      });
      view.body.addEventListener('mousedown', () => clearTimeout(showTimer));
      view.body.addEventListener('scroll', () => { if (popView === view) hidePop(); }, { passive: true, capture: true });
    }

    // a link inside a previewed result goes where it points, as in the text
    pop.addEventListener('click', (e) => {
      const a = e.target.closest('a[href^="#"]');
      if (!a || a.matches('[data-go]')) return;
      const t = document_.getElementById(decodeURIComponent(a.getAttribute('href').slice(1)));
      if (!t) return;
      e.preventDefault();
      const v = popView;
      hidePop();
      if (v) v.leave();
      opts.jump(t);
    });

    // --- "Used in" under a reference preview ---------------------------------------

    function usedByNote(target) {
      if (!feats.map) return null;
      if (!target || !target.classList || !target.classList.contains('theorem')) return null;
      const n = getGraph().byEl.get(target);
      if (!n || (!n.usedBy.size && !n.uses.size)) return null;
      const div = document_.createElement('div');
      div.className = 'insight-usedby';
      const list = (set) => Array.from(set).sort((a, b) => a.order - b.order).slice(0, 8).map((m) => `<a href="#${esc(m.id)}">${esc(m.name)}</a>`).join(', ') + (set.size > 8 ? `, and ${set.size - 8} more` : '');
      const rows = [];
      if (n.uses.size) rows.push(`<span class="insight-usedby-k">Uses</span> ${list(n.uses)}`);
      if (n.usedBy.size) rows.push(`<span class="insight-usedby-k">Used in</span> ${list(n.usedBy)}`);
      div.innerHTML = rows.join('<br>');
      return div;
    }

    // --- views: the side panel's Map and Notation tabs, and the large dialog --------

    /**
     * After a map control redrew the map (Hide from map, × on a link, Restore…), keep
     * the keyboard in the view: on the same control drawn anew (same attribute and
     * value), else on Undo. Left on
     * the page's body, Ctrl+Z and Tab would no longer reach the map.
     */
    function keepFocus(view, was) {
      if (!was) return;
      const d = view.body.ownerDocument;
      const lost = () => !was.isConnected && (!d.activeElement || d.activeElement === d.body);
      const put = () => {
        if (!lost() || !view.body.isConnected) return;
        const attr = Array.from(was.attributes).map((a) => a.name).find((n) => n.startsWith('data-'));
        let to = null;
        if (attr) {
          const v = was.getAttribute(attr);
          // only the very same control: another one of its kind (the × of the next link) would act on something else
          to = Array.from(view.body.querySelectorAll(`[${attr}]`)).find((x) => x.getAttribute(attr) === v && !x.disabled && x.getClientRects().length) || null;
        }
        if (!to) to = Array.from(view.body.querySelectorAll('[data-undo]')).find((x) => !x.disabled) || null;
        if (to) to.focus({ preventScroll: true });
      };
      put();
      setTimeout(put, 0);
    }

    // A view is a place the notation index or the map is drawn in:
    // { body, tab, selected, side, leave() } where leave() runs before a jump.
    const views = new Set();

    function wire(view) {
      const body = view.body;
      body.addEventListener('click', (e) => {
        const go = e.target.closest('[data-go]');
        if (go && go._target) {
          e.preventDefault();
          if (go.closest('.dep-detail')) { readResult(view, go._target); return; } // Back returns to the map
          view.leave();
          opts.jump(go._target);
          return;
        }
        const pinB = e.target.closest('[data-pin]');
        if (pinB) {
          e.preventDefault();
          togglePin(pinB.dataset.pin);
          return;
        }
        const arch = e.target.closest('[data-archive]');
        if (arch) {
          e.preventDefault();
          const key = arch.dataset.archive;
          const on = !archivedSet().has(key);
          const hadFocus = body.contains(document_.activeElement);
          // the row after it in the same list, to carry on from once it has gone
          const all = Array.from(body.querySelectorAll(on ? '.insight-group:not(.insight-group-archived):not(.insight-group-pinned) [data-archive]' : '.insight-group-archived [data-archive]'));
          const at = all.indexOf(arch);
          const near = (all.slice(at + 1).concat(all.slice(0, at).reverse())).map((b) => b.dataset.archive).filter((k) => k !== key && k !== archiveTwin(key));
          setArchived(key, on);
          if (hadFocus) focusAfterArchive(view, on ? [] : [key, archiveTwin(key)].filter(Boolean), near, !on);
          return;
        }
        if (e.target.closest('[data-pin-used]')) {
          e.preventDefault();
          setUsedPinned(!usedPinned, true);
          return;
        }
        const chip = e.target.closest('[data-chip]');
        if (chip) {
          e.preventDefault();
          showRow(view, chip.dataset.chip);
          return;
        }
        const ord = e.target.closest('[data-order]');
        if (ord) {
          e.preventDefault();
          setNotationOrder(ord.dataset.order, true);
          return;
        }
        if (e.target.closest('.dep-larger')) {
          e.preventDefault();
          open('deps', view.selected);
          return;
        }
        if (e.target.closest('.dep-unfocus')) {
          e.preventDefault();
          unfocus();
          return;
        }
        if (!e.target.closest('.dep-node')) view.lastNodeClick = null; // a double click is two on the node, nothing between
        const addNote = e.target.closest('[data-map-note]');
        if (addNote && addNote._target && opts.canAddNote?.()) {
          e.preventDefault();
          const st = mapPlace(view);
          view.leave();
          opts.addNote(addNote._target, () => returnTo(view, st, '[data-map-note]'));
          return;
        }
        const read = e.target.closest('[data-read]');
        if (read) {
          e.preventDefault();
          readResult(view, read._target);
          return;
        }
        const ctl = e.target.closest('button, a');
        if (mapClick(view, e)) { keepFocus(view, ctl); return; }
        const fold = e.target.closest('[data-fold]');
        if (fold) {
          e.preventDefault();
          hidePop();
          toggleFold(view, fold.dataset.fold);
          return;
        }
        const node = e.target.closest('.dep-node, [data-pick]');
        if (node) {
          e.preventDefault();
          if (view.dragged) return; // the end of a drag
          if (view.linking && node.dataset.c == null && node.dataset.e == null) {
            view.lastNodeClick = null;
            // drawing the reader's own arrow: this is the other end
            const other = view.body._nodes[Number(node.dataset.n != null ? node.dataset.n : node.dataset.pick)];
            const from = getGraph().byKey.get(view.linking.key);
            const dir = view.linking.dir;
            view.linking = null;
            if (other && from && other !== from) {
              if (dir === 'uses') addLink(other.key, from.key);
              else addLink(from.key, other.key);
            } else fillDeps(view);
            return;
          }
          if (node.matches('.dep-node') && twice(view, node, e)) return;
          const fromDetail = !!node.closest('.dep-detail');
          if (node.dataset.c != null) selectCite(view, Number(node.dataset.c));
          else if (node.dataset.e != null) selectEq(view, Number(node.dataset.e));
          else pick(view, Number(node.dataset.n != null ? node.dataset.n : node.dataset.pick));
          // picked from the lists: the detail now shows it, and the keyboard carries on from there
          const title = fromDetail && body.querySelector('.dep-detail-title');
          if (title) title.focus({ preventScroll: true });
        }
      });
      body.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        const fold = e.target.closest && e.target.closest('.dep-fold');
        if (fold) { e.preventDefault(); toggleFold(view, fold.dataset.fold); return; }
        const node = e.target.closest && e.target.closest('.dep-node');
        if (!node) return;
        e.preventDefault();
        if (node.dataset.c != null) selectCite(view, Number(node.dataset.c));
        else if (node.dataset.e != null) selectEq(view, Number(node.dataset.e));
        else pick(view, Number(node.dataset.n));
      });
      body.addEventListener('input', (e) => {
        if (e.target.matches('.insight-filter')) filterNotation(view, e.target.value);
      });
      body.addEventListener('change', (e) => {
        if (e.target.matches('.insight-hover input')) setHover(e.target.checked, true);
        if (e.target.matches('.dep-opts input[data-lock]')) { setLocked(e.target.checked, true); return; }
        if (e.target.matches('.dep-opts input[data-opt]')) {
          mapOpts[e.target.dataset.opt] = e.target.checked;
          if (e.target.dataset.opt === 'fold') for (const v of views) v.expanded = new Set();
          for (const v of views) if (v.tab === 'deps' && v.isShown()) fillDeps(v);
        }
      });
      // pinned rows: drag a handle (mouse, pen or finger) or press ↑ ↓ on it to reorder
      body.addEventListener('pointerdown', (e) => {
        const h = e.target.closest && e.target.closest('.insight-drag');
        if (!h || e.button > 0) return;
        const item = h.closest('.insight-pin-item');
        const list = item.parentElement;
        const box = list.closest('.insight-stuck');
        e.preventDefault();
        item.classList.add('insight-dragging');
        const before = Array.from(list.children).map((x) => x.dataset.pinItem).join('\n');
        let lastY = e.clientY;
        let scroller = null;
        const place = () => {
          for (const other of list.children) {
            if (other === item) continue;
            const r = other.getBoundingClientRect();
            if (lastY < r.top + r.height / 2) {
              if (item.nextElementSibling !== other) list.insertBefore(item, other);
              return;
            }
          }
          if (list.lastElementChild !== item) list.appendChild(item);
        };
        // near the edge of the pinned block (when it scrolls), scroll it
        const edge = () => {
          if (!box || box.scrollHeight <= box.clientHeight) return;
          const r = box.getBoundingClientRect();
          const d = lastY < r.top + 24 ? -8 : lastY > r.bottom - 24 ? 8 : 0;
          if (d) { box.scrollTop += d; place(); }
        };
        const move = (ev) => {
          if (ev.pointerId !== e.pointerId) return;
          ev.preventDefault();
          lastY = ev.clientY;
          place();
          if (!scroller) scroller = setInterval(edge, 30);
        };
        const up = (ev) => {
          if (ev.pointerId !== e.pointerId) return;
          win.removeEventListener('pointermove', move);
          win.removeEventListener('pointerup', up);
          win.removeEventListener('pointercancel', up);
          clearInterval(scroller);
          item.classList.remove('insight-dragging');
          const order = Array.from(list.children).map((x) => x.dataset.pinItem);
          if (order.join('\n') !== before) orderPins(order);
        };
        // on the window: moving the row in the list can drop the pointer capture
        const win = document_.defaultView || window;
        win.addEventListener('pointermove', move, { passive: false });
        win.addEventListener('pointerup', up);
        win.addEventListener('pointercancel', up);
      });
      body.addEventListener('keydown', (e) => {
        const h = e.target.closest && e.target.closest('.insight-drag');
        if (!h || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
        e.preventDefault();
        const item = h.closest('.insight-pin-item');
        const keys = Array.from(item.parentElement.children).map((x) => x.dataset.pinItem);
        const k = keys.indexOf(item.dataset.pinItem);
        const j = e.key === 'ArrowUp' ? k - 1 : k + 1;
        if (j < 0 || j >= keys.length) return;
        [keys[k], keys[j]] = [keys[j], keys[k]];
        orderPins(keys, item.dataset.pinItem);
      });
      // Uses / Used in, unfolded or folded by hand, stay so for the next result picked
      body.addEventListener('toggle', (e) => {
        const g = e.target;
        if (!g.matches || !g.matches('.dep-list[data-list]')) return;
        if (!view.listOpen) view.listOpen = {};
        view.listOpen[g.dataset.list] = g.open;
      }, true);
      // a group folded by hand stays folded when the list is drawn again
      body.addEventListener('toggle', (e) => {
        const g = e.target;
        if (!g.matches || !g.matches('.insight-group') || g.dataset.searchOpened) return;
        if (g.dataset.group === 'archived') { // folded unless opened by hand
          if (!view.openGroups) view.openGroups = new Set();
          if (g.open) view.openGroups.add('archived'); else view.openGroups.delete('archived');
          return;
        }
        if (!view.closedGroups) view.closedGroups = new Set();
        if (g.open) view.closedGroups.delete(g.dataset.group);
        else view.closedGroups.add(g.dataset.group);
      }, true);
      // "Used in …" follows the reader from section to section
      if (view.side) {
        let queued = false;
        (doc.closest('.pane') || window).addEventListener('scroll', () => {
          if (queued || !view.isShown() || view.tab !== 'notation') return;
          queued = true;
          setTimeout(() => { queued = false; if (view.isShown() && view.tab === 'notation') fillUsed(view); }, 150);
        }, { passive: true });
      }
      body.addEventListener('keydown', (e) => {
        if (e.target.matches && e.target.matches('.dep-view-name')) {
          if (e.key === 'Enter') { e.preventDefault(); if (saveView(e.target.value)) view.naming = false; else e.target.focus(); }
          else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); view.naming = false; fillDeps(view); }
          return;
        }
        if (e.key === 'Escape' && view.linking) { e.preventDefault(); e.stopPropagation(); view.linking = null; fillDeps(view); }
        if (e.key === 'Escape' && view.confirmReset) { e.preventDefault(); e.stopPropagation(); view.confirmReset = false; fillDeps(view); }
        if (mapUndoKey(e)) e.stopPropagation();
      });
      wirePreviews(view);
      wireMapMoves(view);
      wireNodeDrag(view);
      views.add(view);
    }

    function fill(view) {
      view.gen = pageGen;
      const t0 = Date.now();
      try {
        if (view.tab === 'deps') fillDeps(view);
        else fillNotation(view);
      } catch (e) {
        // One odd symbol or result must never leave the side panel stuck: say
        // so in the tab and keep the rest of the page (and the other tabs) working.
        if (typeof console !== 'undefined') console.error('TeXglass: could not draw the ' + (view.tab === 'deps' ? 'map' : 'notation list'), e);
        view.body.innerHTML = '<p class="insight-empty insight-failed">Could not draw this tab for this paper.</p>';
      }
      view.body.dataset.ms = String(Date.now() - t0);
    }

    const hoverBox = () =>
      `<label class="insight-hover"><input type="checkbox"${hoverOn ? ' checked' : ''}> Show notation when resting on a formula</label>`;

    // How the notation index is arranged: by the section where each symbol is
    // first defined, by kind, or A–Z (the reader's choice is kept by the host).
    const ORDERS = [['section', 'Section', 'Under the section where each symbol is first defined or used'], ['kind', 'Kind', 'Spaces and sets, maps and operators, named functions, constants'], ['az', 'A–Z', 'Alphabetically, Greek letters together']];
    let notationOrder = ORDERS.some(([k]) => k === opts.notationOrder) ? opts.notationOrder : 'section';

    /** The top-level sections, to group by: [{ el, label }], and where an element sits. */
    function topSections() {
      const top = doc.querySelector('h1.chapter, h2.chapter') ? 'chapter' : 'section';
      return Array.from(doc.querySelectorAll(`.${top}[id], h1.appendix[id], h2.appendix[id]`))
        .filter((h) => /^H[1-6]$/.test(h.tagName) && !h.closest(INSIDE_POPOVER))
        .map((h, k) => {
          const t = plainText(h);
          const num = h.querySelector('.secnum');
          const n = num ? num.textContent.trim() : '';
          const label = n ? `§${n} ${t.slice(n.length).trim()}` : t;
          return { el: h, label: label.length > 60 ? label.slice(0, 58) + '…' : label, order: k + 1 };
        });
    }
    const OPENING = { el: null, label: 'Opening pages', order: 0 };
    function sectionOf(secs, el) {
      let lo = 0;
      let hi = secs.length - 1;
      let found = OPENING;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (secs[mid].el.compareDocumentPosition(el) & 4) { found = secs[mid]; lo = mid + 1; } else hi = mid - 1;
      }
      return found;
    }

    /** The words just after a symbol introduced in the text (then just before), within its sentence. */
    function wordsNear(s) {
      if (!s || !s.text || !s.run) return [];
      const t = s.run.text;
      const [a, b] = sentenceAround(t, s.at);
      const clean = (x) => x.replace(/[\u0001]/g, ' ');
      return [clean(t.slice(s.at + 1, Math.min(b, s.at + 90))), clean(t.slice(Math.max(a, s.at - 60), s.at))];
    }

    /** The index's rows, each { id, type, it, first, text, section, kind, alpha }, kept with the index. */
    function entriesOf(idx) {
      if (idx.entries) return idx.entries;
      const secs = topSections();
      const byKey = new Map();
      for (const s of idx.symbols) if ((s.text || s.author) && !byKey.has(s.key)) byKey.set(s.key, s);
      const out = [];
      idx.macros.forEach((e, k) => {
        const said = byKey.get(texTokens('\\' + e.name).join(' '));
        const body = String(e.mac.body);
        out.push({
          id: 'm' + k, type: 'm', it: e, first: e.first, pin: 'm:' + e.name,
          text: (e.name + ' ' + body + (said ? ' ' + (said.author ? said.words : sentenceText(said)) : '')).toLowerCase(),
          section: sectionOf(secs, e.first),
          kind: kindOfSymbol('\\' + e.name, said && said.author ? [said.words, ''] : wordsNear(said), body, e.mac.nargs || 0, ''),
          alpha: ((a) => (a.group === 'Other' ? alphaOf('\\' + e.name) : a))(alphaOf(body)),
        });
      });
      idx.symbols.forEach((s, k) => {
        out.push({
          id: 's' + k, type: 's', it: s, first: s.el, pin: 's:' + s.key,
          text: (s.author ? s.tex + ' ' + s.words : s.text ? s.tex + ' ' + sentenceText(s) : s.el.dataset.tex).toLowerCase(),
          section: sectionOf(secs, s.el),
          kind: kindOfSymbol(s.tex, s.author ? [s.words, ''] : wordsNear(s), '', 0, s.text || s.author ? '' : s.el.dataset.tex),
          alpha: alphaOf(s.tex.replace(/^\\([A-Za-z]+)(?![A-Za-z])/, (m, n) => (idx.byName.has(n) && !idx.byName.get(n).mac.nargs ? String(idx.byName.get(n).mac.body) : m))),
        });
      });
      idx.entries = out;
      idx.secs = secs;
      return out;
    }

    /** The rows sorted into groups for an order: [{ id, title, rows }]. */
    function groupsOf(entries, order) {
      const groups = new Map();
      const add = (id, title, sort, e) => {
        if (!groups.has(id)) groups.set(id, { id, title, sort, rows: [] });
        groups.get(id).rows.push(e);
      };
      const docOrder = (a, b) => (a.first === b.first ? 0 : a.first.compareDocumentPosition(b.first) & 4 ? -1 : 1);
      const sorted = entries.slice().sort(docOrder);
      for (const e of sorted) {
        if (order === 'kind') {
          const k = KINDS.findIndex(([id]) => id === e.kind);
          add('kind-' + e.kind, KINDS[k][1], k, e);
        } else if (order === 'az') {
          const g = e.alpha.group;
          add('az-' + g, g, g === 'Greek' ? 1000 : g === 'Other' ? 1001 : g.charCodeAt(0), e);
        } else add('sec-' + e.section.order, e.section.label, e.section.order, e);
      }
      const out = Array.from(groups.values()).sort((a, b) => a.sort - b.sort);
      if (order === 'az') for (const g of out) g.rows.sort((a, b) => (a.alpha.key < b.alpha.key ? -1 : a.alpha.key > b.alpha.key ? 1 : 0));
      return out;
    }

    /** The pin on a notation preview: pins the symbol (or macro) to the Notation tab. */
    /** The archive button on a notation preview: hides the symbol (or macro) from hover and the Notation list. */
    function popArchiveBtn(key, what) {
      return `<button type="button" class="insight-archive insight-pop-archive" data-pop-archive="${esc(key)}" data-what="${esc(what)}" title="Archive: stop showing it on hover and in the Notation list (bring it back from Archived at the end of the list)" aria-label="Archive ${esc(what)}">${ARCHIVE_ICON}</button>`;
    }
    function popPinBtn(key, what) {
      const on = allPins().has(key);
      return `<button type="button" class="insight-pin insight-pop-pin" data-pop-pin="${esc(key)}" data-what="${esc(what)}" aria-pressed="${on}" title="${on ? 'Pinned: click to unpin' : 'Pin it: it stays at the top of the Notation tab and joins the Pinned list'}" aria-label="${on ? 'Unpin' : 'Pin'} ${esc(what)}">${PIN_ICON}</button>`;
    }
    function previewPinTarget(target) {
      return target && target.closest && target.closest('.theorem, .math-display, figure.float, .proof, .bibliography li[id]');
    }
    function setPinPressed(b, on, what) {
      b.setAttribute('aria-pressed', String(on));
      b.title = on ? 'Pinned: click to unpin' : 'Pin it';
      b.setAttribute('aria-label', (on ? 'Unpin ' : 'Pin ') + (what || ''));
    }
    /**
     * A pin for a reference's preview: pins the result or numbered equation
     * `target` (as the map's pin does), or null if it is neither.
     */
    function pinButtonFor(target) {
      const el = previewPinTarget(target);
      const key = el && keyOfEl(el);
      if (!key) return null;
      const what = nameOfKey(key);
      const b = document_.createElement('button');
      b.type = 'button';
      b.className = 'insight-pin insight-pop-pin tg-ref-pin';
      b.innerHTML = PIN_ICON;
      const sync = () => {
        const on = pinMap().has(key);
        setPinPressed(b, on, what);
        b.title = on ? `${what} is pinned: click to unpin` : `Pin ${what}: it joins the Pinned list and the map`;
      };
      sync();
      b.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        setPin(key, pinMap().has(key) ? '' : 'self');
        sync();
      });
      return b;
    }

    // Rows the reader pinned stay at the top of the tab (pins like any other, see allPins).
    const PIN_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6 1.5h4l-.6 4.2 2.6 2.6v1.2H4V8.3l2.6-2.6z M8 9.5V14.5" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" stroke-linecap="round"/></svg>';
    const pinBtn = (key, what) => {
      const on = allPins().has(key);
      return `<button type="button" class="insight-pin" data-pin="${esc(key)}" aria-pressed="${on}" title="${on ? 'Unpin' : 'Pin to the top of the list'}" aria-label="${on ? 'Unpin' : 'Pin'} ${esc(what)}">${PIN_ICON}</button>`;
    };
    /** Pin or unpin a Notation row (its key). */
    function togglePin(key) {
      const on = !allPins().has(key);
      if (on && archivedSet().has(key)) setArchived(key, false); // no pin on a row out of sight
      setPin(key, on ? 'self' : ''); // the Notation tab fills again through editsChanged
    }
    /**
     * Archive a Notation row (its key) or bring it back: an archived row leaves the
     * list (for the Archived group at its end) and hover previews. Archiving unpins it.
     */
    function setArchived(key, on) {
      if (!isNotationKey(key) || archivedSet().has(key) === !!on) return;
      const both = [key, archiveTwin(key)].filter(Boolean);
      const pinned = on ? both.filter((k) => allPins().has(k)) : [];
      for (const k of pinned) setEdit('pin', k, { d: '' }, true);
      // one entry for the pair (its canonical key), so the newest decision wins on every device
      setEdit('hide', archiveKeyOf(key), { h: !!on }, true);
      const unpin = pinned.length > 0;
      editsChanged('hide', { label: `${on ? 'Archived' : 'Unarchived'} ${nameOfKey(key)}` });
      if (unpin) {
        // it left the pins too: whoever shows them hears of it
        if (opts.onPinsChange) opts.onPinsChange();
        pinsChanged();
      }
    }
    /**
     * Keep the keyboard in the list after an archive or an unarchive: on the row
     * brought back (restored keys, in its place in the list), else on the nearest row
     * left where the button was (near keys), else on the Archived heading.
     */
    function focusAfterArchive(view, restored, near, fromArchived) {
      const b = view.body;
      const MAIN = '.insight-group:not(.insight-group-archived):not(.insight-group-pinned):not(.insight-group-used) [data-archive]';
      // a row the search filters out cannot take the keyboard
      const shown = (x) => !x.closest('[hidden]') && !!x.getClientRects().length;
      const find = (sel, k) => Array.from(b.querySelectorAll(sel)).find((x) => x.dataset.archive === k && shown(x));
      let btn = null;
      for (const k of restored) if (!btn) btn = find(MAIN, k);
      for (const k of near) if (!btn) btn = find(fromArchived ? '.insight-group-archived [data-archive]' : MAIN, k);
      if (btn) {
        const g = btn.closest('details');
        if (g && !g.open) g.open = true;
        btn.focus();
        return;
      }
      const head = [b.querySelector('.insight-group-archived > summary'), b.querySelector('.insight-filter')].find((x) => x && shown(x));
      if (head) head.focus();
    }
    const ARCHIVE_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 3h12v3H2z M3 6v7h10V6 M6.5 8.5h3" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" stroke-linecap="round"/></svg>';
    const UNARCHIVE_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 3h12v3H2z M3 6v7h10V6 M8 12V8 M6.3 9.7 8 8l1.7 1.7" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" stroke-linecap="round"/></svg>';
    /** A row's Archive button (Unarchive in the Archived group). */
    const archiveBtn = (key, what) => {
      const on = archivedSet().has(key);
      return `<button type="button" class="insight-archive" data-archive="${esc(key)}" aria-pressed="${on}" title="${on ? 'Unarchive: back in the list and on hover' : 'Archive: hide it from this list and from hover (find it under Archived at the end)'}" aria-label="${on ? 'Unarchive' : 'Archive'} ${esc(what)}">${on ? UNARCHIVE_ICON : ARCHIVE_ICON}</button>`;
    };

    /** Keep the pinned rows in this order (keys): they take the places in the reading order the rows had. */
    function orderPins(keys, focusKey) {
      const was = Array.from(notationPins());
      const next = keys.filter((k) => was.includes(k));
      for (const k of was) if (!next.includes(k)) next.push(k);
      if (next.join('\n') === was.join('\n')) return;
      const all = inReadingOrder(allPinKeys());
      let i = 0;
      setPinOrder(all.map((k) => (isNotationKey(k) && was.includes(k) ? next[i++] : k)));
      for (const v of views) {
        if (v.tab !== 'notation' || !v.isShown()) continue;
        fillNotation(v);
        if (focusKey) {
          for (const h of v.body.querySelectorAll('.insight-pin-item .insight-drag')) if (h.closest('.insight-pin-item').dataset.pinItem === focusKey) h.focus();
        }
      }
    }
    const GRIP_ICON = '<svg viewBox="0 0 10 16" aria-hidden="true"><g fill="currentColor"><circle cx="3" cy="3" r="1.3"/><circle cx="7" cy="3" r="1.3"/><circle cx="3" cy="8" r="1.3"/><circle cx="7" cy="8" r="1.3"/><circle cx="3" cy="13" r="1.3"/><circle cx="7" cy="13" r="1.3"/></g></svg>';
    /** The Pinned group: each row with a handle to drag it up or down. */
    function pinnedHtmlOf(view, pins) {
      const open = !(view.closedGroups && view.closedGroups.has('pinned'));
      const item = (e) => {
        const what = e.type === 'm' ? '\\' + e.it.name : e.it.tex;
        const row = e.type === 'm' ? `<table class="insight-table"><tbody>${macroRow(e.it, e.id)}</tbody></table>` : `<ol class="insight-symbols">${symbolRow(e.it, e.id)}</ol>`;
        return `<div class="insight-pin-item" data-pin-item="${esc(e.pin)}">` +
          (pins.length > 1 ? `<button type="button" class="insight-drag" title="Drag to reorder (or press ↑ ↓)" aria-label="Move ${esc(what)} up or down">${GRIP_ICON}</button>` : '') +
          `<div class="insight-pin-body">${row}</div></div>`;
      };
      return `<details class="insight-group insight-group-pinned" data-group="pinned"${open ? ' open' : ''}><summary>Pinned <span class="insight-count">${pins.length}</span></summary>` +
        `<div class="insight-pin-list">${pins.map(item).join('')}</div></details>`;
    }

    // "Used in …" can be pinned too (kept for every paper)
    let usedPinned = !!opts.usedPinned;
    function setUsedPinned(on, fromUi) {
      on = !!on;
      if (on === usedPinned) return;
      usedPinned = on;
      for (const v of views) if (v.tab === 'notation' && v.isShown()) fillNotation(v);
      if (fromUi && opts.onUsedPinned) opts.onUsedPinned(on);
    }

    function macroRow(e, id) {
      const sample = sampleOf(e);
      const body = String(e.mac.body);
      return `<tr data-k="${id}"><td class="insight-sym-cell">${sample ? `<span class="insight-sym" data-sym="${esc(sample)}"></span>` : ''}</td>` +
        `<td class="insight-cmd"><code>\\${esc(e.name)}</code></td><td class="insight-def"><code>${esc(body.length > 90 ? body.slice(0, 87) + '…' : body)}</code></td>` +
        `<td class="insight-first"><a href="#" data-go="" data-e="${id}">${esc(where(e.first))}</a><span class="insight-uses">${e.count} formula${e.count > 1 ? 's' : ''}</span>${archivedSet().has('m:' + e.name) ? '' : pinBtn('m:' + e.name, '\\' + e.name)}${archiveBtn('m:' + e.name, '\\' + e.name)}</td></tr>`;
    }
    function symbolRow(s, id) {
      return `<li data-k="${id}"><span class="insight-sym" data-sym="${esc(s.tex)}"><code>${esc(s.tex)}</code></span><span class="insight-sym-src"></span><span class="insight-row-end"><a href="#" data-go="" data-e="${id}">${esc(where(s.el))}</a>${archivedSet().has('s:' + s.key) ? '' : pinBtn('s:' + s.key, s.tex)}${archiveBtn('s:' + s.key, s.tex)}</span></li>`;
    }
    function groupHtml(view, g, extra, isOpen) {
      const ms = g.rows.filter((e) => e.type === 'm');
      const ss = g.rows.filter((e) => e.type === 's');
      const open = isOpen != null ? isOpen : !(view.closedGroups && view.closedGroups.has(g.id));
      return `<details class="insight-group${extra || ''}" data-group="${esc(g.id)}"${open ? ' open' : ''}><summary>${esc(g.title)} <span class="insight-count">${g.rows.length}</span></summary>` +
        (ms.length ? `<table class="insight-table"><tbody>${ms.map((e) => macroRow(e.it, e.id)).join('')}</tbody></table>` : '') +
        (ss.length ? `<ol class="insight-symbols">${ss.map((e) => symbolRow(e.it, e.id)).join('')}</ol>` : '') +
        '</details>';
    }

    // --- "Used here": the notation of the section being read --------------------------

    /** The section the reader is in: the last top-level heading above the upper third of the window. */
    function readingSection(idx) {
      const secs = idx.secs || [];
      if (!secs.length) return null;
      const pane = doc.closest('.pane');
      const win = document_.defaultView || window;
      const top = pane ? pane.getBoundingClientRect().top : 0;
      const h = pane ? pane.clientHeight : win.innerHeight;
      const line = top + Math.min(160, h * 0.3);
      let cur = OPENING;
      for (const s of secs) {
        if (s.el.getBoundingClientRect().top <= line) cur = s;
        else break;
      }
      return cur;
    }

    /** The rows whose symbols appear in a section's formulas (or are defined there), in index order. */
    function usedIn(idx, sec) {
      if (!idx.usedCache) idx.usedCache = new Map();
      if (idx.usedCache.has(sec.order)) return idx.usedCache.get(sec.order);
      const entries = entriesOf(idx);
      const secs = idx.secs;
      const k = secs.indexOf(sec);
      const start = sec.el;
      // (the opening pages, before the first section, are not in secs: they end where it starts)
      const next = sec === OPENING ? secs[0] : k >= 0 ? secs[k + 1] : null;
      const end = next ? next.el : null;
      const inside = (el) => (!start || start.compareDocumentPosition(el) & 4) && (!end || el.compareDocumentPosition(end) & 4);
      const names = new Set();
      const keys = new Set();
      for (const el of formulas(doc)) {
        if (!inside(el)) continue;
        for (const n of commandsIn(el.dataset.tex)) names.add(n);
        if (el.dataset.tex.length < 2000) for (const d of definitionsUsed(idx.defs, el)) keys.add(d.key);
      }
      let used = entries.filter((e) => (e.type === 'm' ? names.has(e.it.name) : keys.has(e.it.key) || inside(e.it.el)));
      // a symbol that is only one of the macros with its argument (\norm{x} beside \norm) once
      const macs = new Set(used.filter((e) => e.type === 'm').map((e) => '\\' + e.it.name));
      used = used.filter((e) => {
        if (e.type === 'm') return true;
        const t = texTokens(e.it.tex);
        return !(macs.has(t[0]) && (t.length <= 2 || (t[1] === '{' && t[t.length - 1] === '}' && t.slice(2, -1).every((x) => x !== '{' && x !== '}'))));
      });
      idx.usedCache.set(sec.order, used);
      return used;
    }

    /** Redraw the "Used here" group when the reader moves to another section. */
    function fillUsed(view) {
      const box = view.body.querySelector('.insight-used');
      if (!box) return;
      const idx = getIndex();
      const sec = readingSection(idx);
      const key = sec ? String(sec.order) : '';
      if (box.dataset.sec === key && box.childNodes.length) return;
      box.dataset.sec = key;
      const archived = archivedSet(); // the reader archived these
      const rows = sec ? usedIn(idx, sec).filter((e) => !archived.has(e.pin)) : [];
      if (!rows.length) { box.innerHTML = ''; return; }
      const open = !(view.closedGroups && view.closedGroups.has('used'));
      const chip = (e) => {
        const tex = e.type === 'm' ? sampleOf(e.it) : e.it.tex;
        const hint = e.type === 'm' ? `\\${e.it.name} → ${e.it.mac.body}` : e.it.author ? e.it.words : e.it.text ? sentenceText(e.it) : e.it.el.dataset.tex;
        const label = e.type === 'm' ? '\\' + e.it.name : e.it.tex;
        return `<button type="button" class="insight-chip" data-chip="${e.id}" title="${esc(hint.length > 160 ? hint.slice(0, 158) + '…' : hint)}" aria-label="${esc(label)}">` +
          (tex ? `<span class="insight-sym" data-sym="${esc(tex)}"><code>${esc(label)}</code></span>` : `<code>${esc(label)}</code>`) + '</button>';
      };
      box.innerHTML = `<details class="insight-group insight-group-used" data-group="used"${open ? ' open' : ''}>` +
        `<summary>Used in ${esc(sec.label)} <span class="insight-count">${rows.length}</span>` +
        `<button type="button" class="insight-pin" data-pin-used="" aria-pressed="${usedPinned}" title="${usedPinned ? 'Unpin: let it scroll with the list' : 'Pin: keep it in view while the list scrolls'}" aria-label="${usedPinned ? 'Unpin' : 'Pin'} Used in">${PIN_ICON}</button></summary>` +
        `<div class="insight-chips">${rows.map(chip).join('')}</div></details>`;
      renderSymbols(box);
      if (view.query) filterNotation(view, view.query);
    }

    /** Show a symbol's row in the list: open its group, scroll to it and flash it. */
    function showRow(view, id) {
      let row = null;
      view.body.querySelectorAll(`[data-k="${id}"]`).forEach((r) => { if (!r.closest('.insight-used, .insight-pinned')) row = r; });
      if (!row) return;
      if (row.hidden || row.closest('.insight-group[hidden]')) {
        const f = view.body.querySelector('.insight-filter');
        if (f) f.value = '';
        filterNotation(view, '');
      }
      const g = row.closest('.insight-group');
      if (g && !g.open) g.open = true;
      row.scrollIntoView({ block: 'center', behavior: 'smooth' });
      row.classList.remove('insight-flash');
      void row.offsetWidth;
      row.classList.add('insight-flash');
      setTimeout(() => row.classList.remove('insight-flash'), 1600);
    }

    /** Make the rows' links jump, draw their symbols and sentences. */
    function finishRows(view, root) {
      const idx = getIndex();
      const byId = new Map(entriesOf(idx).map((e) => [e.id, e]));
      root.querySelectorAll('a[data-e]').forEach((a) => {
        const e = byId.get(a.dataset.e);
        if (!e) return;
        a._target = e.first;
        if (e.type === 's') a.closest('li').querySelector('.insight-sym-src').appendChild(shownOf(e.it));
        const row = a.closest('[data-k]');
        row.dataset.text = e.text;
      });
      renderSymbols(root);
    }

    function fillNotation(view) {
      const body = view.body;
      const idx = getIndex();
      if (!idx.macros.length && !idx.symbols.length) {
        body.innerHTML = '<p class="insight-empty">This document defines no notation of its own: no macros used in its formulas, and no symbols defined with := or in words such as "let X denote".</p>' + (view.side ? hoverBox() : '');
        return;
      }
      const archived = archivedSet();
      const all = entriesOf(idx);
      const entries = all.filter((e) => !archived.has(e.pin));
      const gone = all.filter((e) => archived.has(e.pin));
      const q = view.query || '';
      let html = '<div class="insight-tools">' +
        `<input class="insight-filter" type="search" placeholder="Search by symbol or meaning" aria-label="Search the notation by symbol or meaning" value="${esc(q)}">` +
        '<div class="insight-order" role="radiogroup" aria-label="Arrange the notation">' +
        ORDERS.map(([k, label, title]) => `<button type="button" role="radio" data-order="${k}" aria-checked="${k === notationOrder}" title="${esc(title)}">${label}</button>`).join('') +
        '</div></div>';
      // in the reader's order (they drag the rows to change it)
      const byPin = new Map(entries.map((e) => [e.pin, e]));
      const pins = Array.from(notationPins()).map((k) => byPin.get(k)).filter(Boolean);
      const pinnedHtml = pins.length ? `<div class="insight-pinned">${pinnedHtmlOf(view, pins)}</div>` : '';
      const usedHtml = view.side ? '<div class="insight-used"></div>' : '';
      // pinned rows (and "Used in …" when pinned) stay in view while the list scrolls
      if (view.side) html += `<div class="insight-stuck">${pinnedHtml}${usedPinned ? usedHtml : ''}</div>${usedPinned ? '' : usedHtml}`;
      else html += pinnedHtml;
      html += groupsOf(entries, notationOrder).map((g) => groupHtml(view, g)).join('');
      // archived rows at the end, folded until the reader opens them
      if (gone.length) html += groupHtml(view, { id: 'archived', title: 'Archived', rows: gone }, ' insight-group-archived', !!(view.openGroups && view.openGroups.has('archived')));
      html += '<p class="insight-nomatch" hidden>Nothing matches. Try a command name (norm), a letter (alpha or α) or a word from the sentence that introduces the symbol.</p>';
      if (view.side) html += hoverBox();
      const keep = body.scrollTop;
      body.innerHTML = html;
      finishRows(view, body);
      if (view.side) fillUsed(view);
      if (q) filterNotation(view, q);
      body.scrollTop = keep;
    }

    function setNotationOrder(order, fromUi) {
      if (!ORDERS.some(([k]) => k === order) || order === notationOrder) return;
      notationOrder = order;
      for (const v of views) if (v.tab === 'notation' && v.isShown()) fillNotation(v);
      if (fromUi && opts.onNotationOrder) opts.onNotationOrder(order);
    }

    function filterNotation(view, raw) {
      view.query = raw;
      const q = greekQuery(raw.trim().toLowerCase()).replace(/^\\/, '');
      const body = view.body;
      body.classList.toggle('insight-searching', !!q);
      let any = false;
      body.querySelectorAll('.insight-group:not(.insight-group-pinned)').forEach((g) => {
        let n = 0;
        g.querySelectorAll('[data-text]').forEach((row) => {
          row.hidden = !!q && !row.dataset.text.includes(q);
          if (!row.hidden) n++;
        });
        const used = g.classList.contains('insight-group-used');
        const count = g.querySelector(':scope > summary .insight-count');
        if (count && !used) {
          if (!count.dataset.all) count.dataset.all = count.textContent;
          count.textContent = q ? String(n) : count.dataset.all;
        }
        g.hidden = !!q && (!n || used);
        if (q && n && !used) {
          // open groups with matches while searching, and close them again after
          if (!g.open) { g.open = true; g.dataset.searchOpened = '1'; }
          any = true;
        } else if (!q && g.dataset.searchOpened) {
          delete g.dataset.searchOpened;
          g.open = false;
        }
      });
      const none = body.querySelector('.insight-nomatch');
      if (none) none.hidden = !q || any;
    }

    // --- the reader's changes to the map ---------------------------------------------
    // Kept per paper by the host with the paper's notes (record.map, see
    // src/notes-sync.js), so they are exported and synced with them:
    // { pos, pin, hide, link, view, note }, each entry stamped with when it was set.
    // view holds the pin sets (named groups of pins, "saved maps" once); note each
    // pin's one-line note and place in the reading order.

    const EDIT_PARTS = ['pos', 'pin', 'hide', 'link', 'view', 'note'];
    function readEdits() {
      let m = null;
      try { m = opts.edits ? opts.edits.get() : null; } catch (e) { m = null; }
      const out = {};
      for (const p of EDIT_PARTS) out[p] = m && m[p] && typeof m[p] === 'object' ? Object.assign({}, m[p]) : {};
      return out;
    }
    let edits = readEdits();
    // Notation rows pinned before the one pin model were kept by the host (opts.pins):
    // they become pins like the others (synced with the notes), once.
    function migrateNotationPins() {
      let old = null;
      try { old = opts.pins && opts.pins.get(); } catch (e) { old = null; }
      if (!Array.isArray(old) || !old.length) return;
      let n = 0;
      for (const k of old) {
        if (typeof k !== 'string' || !isNotationKey(k) || edits.pin[k]) continue; // an entry wins: it is newer
        edits.pin = Object.assign({}, edits.pin, { [k]: { d: 'self', t: new Date().toISOString() } });
        n++;
      }
      try { if (n && opts.edits) opts.edits.set(edits); } catch (e) { /* kept for this visit */ }
      try { opts.pins.set([]); } catch (e) { /* the host keeps its copy; entries win next time */ }
    }
    migrateNotationPins();
    let locked = !!opts.locked; // the reader locked the map: no dragging, hiding or link changes
    let eqCache = null;

    /** The numbered equations of the page: Map(key → element). */
    function eqEls() {
      if (eqCache) return eqCache;
      eqCache = new Map();
      const seen = new Map(); // the same unnumbered formula twice: "#2" on the second
      for (const el of doc.querySelectorAll('.math-display')) {
        if (el.closest(INSIDE_POPOVER)) continue;
        let k = eqKeyOf(el);
        if (!k) {
          k = displayKeyOf(el);
          if (k) { const n = (seen.get(k) || 0) + 1; seen.set(k, n); if (n > 1) k += '#' + n; }
        }
        if (k && !eqCache.has(k)) eqCache.set(k, el);
      }
      return eqCache;
    }
    // One pin model: everything pinned is an entry of edits.pin, results, equations,
    // figures and proofs (the map's) and Notation rows ("m:<macro>", "s:<symbol>") alike.
    const isNotationKey = (k) => /^[ms]:/.test(k);
    // A Notation row both pinned and archived (a pin set opened again, a merge from another
    // device, an import) is whichever the reader did last: read from the stamps, never written.
    /** When the row (or its macro/symbol twin) was pinned last: its newest pin's stamp, or null. */
    const pinnedAt = (k, E = edits) => {
      let t = null;
      for (const x of [k, archiveTwin(k)]) {
        const e = x && (E.pin || {})[x];
        if (e && e.d && (t === null || String(e.t || '') > t)) t = String(e.t || '');
      }
      return t;
    };
    /** Whether a Notation row's archive stands: set, and newer than any pin of it. */
    const archiveStands = (k, E = edits) => {
      const h = (E.hide || {})[archiveKeyOf(k)];
      if (!h || !h.h) return false;
      const p = pinnedAt(k, E);
      return p === null || String(h.t || '') > p;
    };
    const allPins = () => new Map(Object.entries(edits.pin).filter(([k, e]) => e && e.d && !(isNotationKey(k) && archiveStands(k))).map(([k, e]) => [k, e.d]));
    /** The map's pins: results, cited works, equations, figures, proofs. */
    const pinMap = () => new Map(Array.from(allPins()).filter(([k]) => !isNotationKey(k)));
    /** The Notation tab's pinned rows, in the reading order. */
    const notationPins = () => new Set(inReadingOrder(Array.from(allPins().keys()).filter(isNotationKey)));
    /** The results hidden from the map (a Notation row's key there means it is archived, see archivedSet). */
    const hiddenSet = () => new Set(Object.entries(edits.hide).filter(([k, e]) => e && e.h && !isNotationKey(k)).map(([k]) => k));
    /** The Notation rows the reader archived ("m:<macro>", "s:<symbol>"): left out of the list and of hover. */
    const archivedSet = () => {
      const out = new Set();
      for (const [k, e] of Object.entries(edits.hide)) {
        if (!e || !e.h || !isNotationKey(k) || !archiveStands(k)) continue;
        out.add(k);
        const twin = archiveTwin(k);
        if (twin) out.add(twin);
      }
      return out;
    };
    const posOf = () => {
      const out = {};
      for (const [k, e] of Object.entries(edits.pos)) if (e && Number.isFinite(e.x) && Number.isFinite(e.y)) out[k] = e;
      return out;
    };
    /** How many things a pin set holds: map pins, Notation rows, passages. */
    const setSize = (e) => (e && e.p ? Object.keys(e.p).length + (Array.isArray(e.x) ? e.x.length : 0) : 0);
    const savedViews = () => Object.entries(edits.view).filter(([, e]) => e && e.p).sort((a, b) => a[0].localeCompare(b[0]));

    /** The pinned equations, to draw on the map: [{ eq, key, el, name, order, usedBy }]. */
    function pinnedEqs(g) {
      const out = [];
      for (const k of pinMap().keys()) {
        if (!k.startsWith('eq:') || isUnnumberedKey(k)) continue; // an unnumbered one is not on the map
        const el = eqEls().get(k);
        if (!el) continue;
        const usedBy = new Set();
        for (const n of g.nodes) for (const r of [...n.refs.statement, ...n.refs.proof]) if (el === r || el.contains(r)) usedBy.add(n);
        // the section it sits in: that of the result before it (or else after it)
        let near = null;
        for (const n of g.nodes) { if (n.el.compareDocumentPosition(el) & 4) near = n; else { if (!near) near = n; break; } }
        out.push({ eq: true, key: k, el, name: eqNameOf(el), order: out.length, usedBy, section: near ? near.section : null });
      }
      return out;
    }

    /** The element a key names: a result, a cited work's entry, an equation. */
    /** A figure (or table) float by its caption's name: key "fig:Figure 2". */
    function figKeyOf(el) {
      if (!el || !el.matches || !el.matches('figure.float')) return null;
      const h = el.querySelector(':scope > .caption .caption-head, :scope .caption-head');
      const t = h && h.textContent.replace(/\s+/g, ' ').replace(/[.:]\s*$/, '').trim();
      return t ? 'fig:' + t : null;
    }
    function figEls() {
      const out = new Map();
      for (const f of doc.querySelectorAll('figure.float')) {
        if (f.closest(INSIDE_POPOVER)) continue;
        const k = figKeyOf(f);
        if (k && !out.has(k)) out.set(k, f);
      }
      return out;
    }
    /** A proof by the result it proves: key "proof:" + that result's key (its first proof). */
    function proofOwner(el) {
      for (const n of getGraph().nodes) if (n.proofs && n.proofs.includes(el)) return n;
      return null;
    }
    function proofKeyOf(el) {
      if (!el || !el.classList || !el.classList.contains('proof') || (el.parentElement && el.parentElement.closest('.proof'))) return null;
      const n = proofOwner(el);
      return n && n.key && n.proofs[0] === el ? 'proof:' + n.key : null;
    }
    function proofOfKey(k) {
      const n = getGraph().byKey.get(k.slice(6));
      return n && n.proofs && n.proofs[0] ? n.proofs[0] : null;
    }
    function elOfKey(k) {
      if (k.startsWith('eq:')) return eqEls().get(k) || null;
      if (k.startsWith('proof:')) return proofOfKey(k);
      if (k.startsWith('fig:')) return figEls().get(k) || null;
      const x = getGraph().byKey.get(k);
      return x ? x.el : null;
    }
    /** The key of a result or a numbered equation element, or null. */
    function keyOfEl(el) {
      if (!el) return null;
      const n = getGraph().byEl.get(el);
      if (n) return n.key;
      const k = eqKeyOf(el);
      if (k) return eqEls().get(k) === el ? k : null;
      if (displayKeyOf(el)) { for (const [dk, e] of eqEls()) if (e === el) return dk; return null; }
      const f = figKeyOf(el);
      if (f) return figEls().get(f) === el ? f : null;
      return proofKeyOf(el);
    }

    /** The keys a pin brings along: what a result pinned with its uses (or used in) rests on. */
    function pinSubSet() {
      const out = new Set();
      const g = getGraph();
      for (const [k, d] of pinMap()) {
        if (d === 'self') continue;
        const n = g.byKey.get(k);
        if (!n || n.cite) continue;
        for (const m of closure(n, d)) out.add(m.key);
      }
      return out;
    }

    /**
     * What "Show pinned" shows: the pinned results and equations, and for a result
     * pinned with what it uses (or is used in), those results too, with the
     * equations, figures… it and their statements refer to, as "What does this use?" does.
     */
    function pinnedEls(entries) {
      const g = getGraph();
      const out = new Set();
      for (const [k, d] of entries ? new Map(entries.filter((e) => e && e[0] && e[1])) : pinMap()) {
        const x = k.startsWith('eq:') ? { el: eqEls().get(k) } : k.startsWith('fig:') ? { el: figEls().get(k) } : k.startsWith('proof:') ? { el: proofOfKey(k) } : g.byKey.get(k);
        if (!x || !x.el || !doc.contains(x.el) || x.cite) continue;
        out.add(x.el);
        if (d === 'self' || !x.refs) continue;
        const others = closure(x, d);
        for (const m of others) out.add(m.el);
        if (d !== 'usedBy') {
          const refs = new Set([...x.refs.statement, ...x.refs.proof]);
          for (const m of others) for (const r of m.refs.statement) refs.add(r);
          for (const r of refs) {
            const b = blockOf(r);
            if (doc.contains(b) && !b.closest('.proof')) out.add(b);
          }
        }
      }
      return Array.from(out);
    }

    /** Keep a change: part 'pos' | 'pin' | 'hide' | 'link' | 'view', key, its new value. */
    function setEdit(part, key, value, quiet) {
      if (!replaying && isNotationKey(key)) settleNotation(part, key, value);
      writeEdit(part, key, value);
      if (!quiet) editsChanged(part);
    }
    function writeEdit(part, key, value) {
      edits = Object.assign({}, edits, { [part]: Object.assign({}, edits[part], { [key]: Object.assign({}, value, { t: new Date().toISOString() }) }) });
    }
    let replaying = false; // undo and redo write the old entries back as they were
    /**
     * Every change the reader makes to a Notation row's pin or archive settles the
     * other one, so that a state a merge left overridden (an older archive under a
     * newer pin, or an older pin under a newer archive) cannot come back later:
     * pinning ends any archive and unpinning ends an overridden one (also for
     * Clear all and pin sets); unarchiving ends a pin the archive overrode.
     * Reading synced or imported copies writes nothing (see archiveStands).
     */
    function settleNotation(part, key, value) {
      if (part === 'pin') {
        const ak = archiveKeyOf(key);
        const h = edits.hide[ak];
        if (h && h.h && (value.d || !archiveStands(key))) writeEdit('hide', ak, { h: false });
      } else if (part === 'hide' && !value.h) {
        for (const k of [key, archiveTwin(key)]) {
          const e = k && edits.pin[k];
          if (e && e.d && archiveStands(k)) writeEdit('pin', k, { d: '' });
        }
      }
    }
    function saveEdits() {
      try { if (opts.edits) opts.edits.set(edits); } catch (e) { /* keep them for this visit */ }
    }
    // Undo and redo: each change the reader makes is one step (a drag, a pin, a
    // reset…), kept for this visit. Undoing writes the old values again, with new
    // stamps, so that the undo wins when copies merge on another device.
    let committed = edits; // the changes as of the last step
    const undoStack = []; // [{ edits, label }]
    const redoStack = [];
    let note = null; // { text, kind: 'undo' | 'redo' }: what just happened, shown for a moment
    let noteTimer = null;
    /** One entry's meaning, without its stamp: null when it changes nothing. */
    const meaning = (part, e) => {
      if (!e) return null;
      if (part === 'pos') return Number.isFinite(e.x) && Number.isFinite(e.y) ? e.x + ',' + e.y : null;
      if (part === 'pin') return e.d || null;
      if (part === 'hide') return e.h ? '1' : null;
      if (part === 'link') return e.s || null;
      if (part === 'note') return e.n || Number.isFinite(e.o) ? (e.n || '') + '|' + (Number.isFinite(e.o) ? e.o : '') : null;
      return e.p ? JSON.stringify([Object.entries(e.p).sort(), e.x || null, e.o || null]) : null;
    };
    /** The entries two copies of the changes differ in: [[part, key]]. */
    function diff(a, b) {
      const out = [];
      for (const p of EDIT_PARTS) {
        for (const k of new Set([...Object.keys(a[p] || {}), ...Object.keys(b[p] || {})])) {
          if (meaning(p, (a[p] || {})[k]) !== meaning(p, (b[p] || {})[k])) out.push([p, k]);
        }
      }
      return out;
    }
    /** What a key is called: "Lemma 2", "equation (3.1)". */
    function nameOfKey(k) {
      if (k.startsWith('text:')) return 'a pinned passage';
      if (k.startsWith('m:')) return '\\' + k.slice(2);
      if (k.startsWith('s:')) return k.slice(2);
      if (isUnnumberedKey(k)) return 'an unnumbered equation';
      if (k.startsWith('eq:')) return 'equation ' + k.slice(3);
      if (k.startsWith('fig:')) return k.slice(4);
      if (k.startsWith('proof:')) return 'the proof of ' + nameOfKey(k.slice(6));
      const x = getGraph().byKey.get(k);
      if (x) return x.cite ? `${x.label} ${x.who}`.trim() : x.name;
      return k.replace(/^(label|name|cite):/, '');
    }
    const WITH = { uses: ' with what it uses', usedBy: ' with what uses it', both: ' with what it uses and what uses it' };
    /** "Hid Lemma 2": a step in words, from the copies before and after it. */
    function describe(a, b) {
      const ch = diff(a, b);
      if (!ch.length) return '';
      const parts = new Set(ch.map(([p]) => p));
      if (parts.size > 1) return 'Changed the map';
      const [p, k] = ch[0];
      const n = ch.length;
      const v = (b[p] || {})[k] || {};
      if (p === 'pos') return n > 1 ? (Number.isFinite(v.x) ? `Moved ${n} results` : 'Put the results back') : (Number.isFinite(v.x) ? `Moved ${nameOfKey(k)}` : `Put ${nameOfKey(k)} back`);
      if (p === 'pin') {
        if (n > 1) return ch.every(([, kk]) => !meaning('pin', b.pin[kk])) ? `Unpinned ${n}` : `Changed ${n} pins`;
        return v.d ? `Pinned ${nameOfKey(k)}${WITH[v.d] || ''}` : `Unpinned ${nameOfKey(k)}`;
      }
      if (p === 'hide' && isNotationKey(k)) return n > 1 ? `Changed ${n} archived notations` : v.h ? `Archived ${nameOfKey(k)}` : `Unarchived ${nameOfKey(k)}`;
      if (p === 'hide') return n > 1 ? `Changed ${n} hidden results` : v.h ? `Hid ${nameOfKey(k)}` : `Showed ${nameOfKey(k)} again`;
      if (p === 'link') {
        if (n > 1) return `Changed ${n} links`;
        const [x, y] = k.split(' > ');
        const what = `${nameOfKey(y)} uses ${nameOfKey(x)}`;
        return v.s === 'add' ? `Linked: ${what}` : v.s === 'del' ? `Took away: ${what}` : `Back as the paper has it: ${what}`;
      }
      if (p === 'note') {
        const was = (a.note || {})[k] || {};
        if (n > 1 || (was.n || '') === (v.n || '')) return 'Reordered the pins';
        return v.n ? `Noted ${nameOfKey(k)}` : `Took the note off ${nameOfKey(k)}`;
      }
      return v.p ? `Saved the pin set “${k}”` : `Deleted the pin set “${k}”`;
    }
    function showNote(text, kind) {
      note = text ? { text, kind } : null;
      clearTimeout(noteTimer);
      if (note) noteTimer = setTimeout(() => { note = null; document_.querySelectorAll('.dep-note').forEach((x) => x.remove()); }, 8000);
    }

    function editsChanged(part, o) {
      o = o || {};
      const before = committed;
      if (!o.history) {
        const label = o.label || describe(committed, edits);
        if (label) {
          undoStack.push({ edits: committed, label });
          if (undoStack.length > 50) undoStack.shift();
          redoStack.length = 0;
          showNote(label, 'undo');
        }
      }
      committed = edits;
      saveEdits();
      const all = part === 'all';
      if ((all || part === 'link') && graph) applyLinks(graph, edits.link);
      for (const v of views) if (v.tab === 'deps' && v.isShown()) fillDeps(v);
      if (all || part === 'pin' || part === 'note' || part === 'hide') for (const v of views) if (v.tab === 'notation' && v.isShown()) fillNotation(v);
      markPins();
      if ((all || part === 'link') && focusState) refocus();
      if ((all || part === 'pin' || part === 'link' || part === 'view' || part === 'note') && opts.onPinsChange) opts.onPinsChange();
      if (all || part === 'pin' || part === 'view' || part === 'note') pinsChanged();
      // one thing pinned by the reader (not a set opened, an undo or a sync): src/pins.js offers a note and a set
      if (part === 'pin' && !o.history && pinnedListeners.size) {
        const ch = diff(before, edits).filter(([p]) => p === 'pin');
        const k = ch.length === 1 ? ch[0][1] : null;
        if (k && meaning('pin', edits.pin[k]) && !meaning('pin', (before.pin || {})[k])) {
          for (const fn of pinnedListeners) { try { fn(k); } catch (e) { /* the pin stays */ } }
        }
      }
    }
    const pinnedListeners = new Set();

    // Whoever shows the pins (src/pins.js: the toolbar's pin and its list) hears of every change.
    const pinListeners = new Set();
    function pinsChanged() {
      for (const fn of pinListeners) { try { fn(); } catch (e) { /* one listener does not stop the others */ } }
    }

    /**
     * Everything pinned, in one list: the map's results and equations, then the
     * Notation tab's rows, each { key, kind: 'result' | 'equation' | 'notation',
     * name, note, el (where to jump), d (for a result: 'self', 'uses', 'usedBy', 'both'),
     * tex (notation: what to draw), code (notation: a macro's name) }.
     */
    function pinnedList() {
      return itemsOf(Array.from(pinMap()), notationPins());
    }
    /** pinnedList's items for these map pins ([[key, d]]) and Notation keys (m:… / s:…). */
    function itemsOf(mapPins, sym) {
      const out = [];
      const g = getGraph();
      for (const [k, d] of mapPins) {
        if (k.startsWith('eq:')) {
          const el = eqEls().get(k);
          const tex = el && isUnnumberedKey(k) ? displayTex(el) : '';
          out.push({ key: k, kind: 'equation', name: el ? eqNameOf(el) : isUnnumberedKey(k) ? 'Unnumbered equation' : k.slice(3), note: tex.length > 40 ? tex.slice(0, 38) + '…' : tex, el: el && doc.contains(el) ? el : null, d });
        } else if (k.startsWith('proof:')) {
          const n = g.byKey.get(k.slice(6));
          const el = proofOfKey(k);
          out.push({ key: k, kind: 'proof', name: 'Proof of ' + (n ? n.name : k.slice(6).replace(/^(label|name):/, '')), el: el && doc.contains(el) ? el : null, d });
        } else if (k.startsWith('fig:')) {
          const el = figEls().get(k);
          const cap = el && el.querySelector('.caption');
          const head = cap && cap.querySelector('.caption-head');
          const note = cap ? plainText(cap).slice(head ? plainText(head).length : 0).trim() : '';
          out.push({ key: k, kind: 'figure', name: k.slice(4), note: note.length > 50 ? note.slice(0, 48) + '…' : note, el: el || null, d });
        } else {
          const n = g.byKey.get(k);
          if (n && n.cite) continue;
          const name = n ? n.name : k.replace(/^(label|name):/, '');
          out.push({ key: k, kind: 'result', name, note: n && n.note && !String(name).includes(n.note) ? n.note : '', el: n && n.el && doc.contains(n.el) ? n.el : null, d });
        }
      }
      if (sym.size) {
        const entries = new Map();
        try { for (const e of entriesOf(getIndex())) entries.set(e.pin, e); } catch (err) { /* no index: names only */ }
        for (const k of sym) {
          const e = entries.get(k);
          const isMacro = k.startsWith('m:');
          const tex = e ? (isMacro ? sampleOf(e.it) || '' : e.it.tex) : (isMacro ? '' : k.slice(2));
          out.push({ key: k, kind: 'notation', name: isMacro ? '\\' + k.slice(2) : tex, tex, code: isMacro ? '\\' + k.slice(2) : '', el: e && e.first && doc.contains(e.first) ? e.first : null });
        }
      }
      return out;
    }

    /** Unpin one thing by its key (from pinnedList). */
    function unpinKey(key) {
      setPin(key, '');
    }

    /** Write the values of `target` wherever the changes differ from it. */
    /**
     * A copy of the changes with each Notation row's overridden pin or archive written
     * as none, so that replaying it (with new stamps, all alike) shows what it showed.
     */
    function settledCopy(E) {
      const out = Object.assign({}, E, { pin: Object.assign({}, E.pin), hide: Object.assign({}, E.hide) });
      for (const [k, e] of Object.entries(E.pin || {})) {
        if (!e || !e.d || !isNotationKey(k)) continue;
        const ak = archiveKeyOf(k);
        const h = (E.hide || {})[ak];
        if (!h || !h.h) continue;
        if (archiveStands(k, E)) out.pin[k] = Object.assign({}, e, { d: '' });
        else out.hide[ak] = Object.assign({}, h, { h: false });
      }
      return out;
    }
    function moveTo(target) {
      target = settledCopy(target);
      const EMPTY = { pos: {}, pin: { d: '' }, hide: { h: false }, link: { s: '' }, view: { p: null }, note: { n: '', o: null } };
      for (const [p, k] of diff(edits, target)) {
        const v = (target[p] || {})[k];
        const clean = v && meaning(p, v) != null ? Object.assign({}, v) : Object.assign({}, EMPTY[p]);
        delete clean.t;
        replaying = true;
        try { setEdit(p, k, clean, true); } finally { replaying = false; }
      }
    }
    function undo() {
      const step = undoStack.pop();
      if (!step) return false;
      redoStack.push({ edits: committed, label: step.label });
      moveTo(step.edits);
      showNote('Undone: ' + step.label, 'redo');
      editsChanged('all', { history: true });
      return true;
    }
    function redo() {
      const step = redoStack.pop();
      if (!step) return false;
      undoStack.push({ edits: committed, label: step.label });
      moveTo(step.edits);
      showNote(step.label, 'undo');
      editsChanged('all', { history: true });
      return true;
    }

    /** Whether the map differs from the paper's: moved, pinned, hidden or relinked anything. */
    const changedFromPaper = () => ['pos', 'pin', 'hide', 'link'].some((p) => Object.entries(edits[p]).some(([k, e]) => meaning(p, e) != null && !((p === 'pin' || p === 'hide') && isNotationKey(k))));
    /**
     * The map as the paper has it: TeXglass's layout, nothing hidden, no links of
     * the reader's own or taken away, no pins. Pin sets stay as they are.
     */
    function resetMap() {
      if (locked) return;
      for (const p of ['pos', 'pin', 'hide', 'link']) {
        for (const [k, e] of Object.entries(edits[p])) {
          if (meaning(p, e) == null || ((p === 'pin' || p === 'hide') && isNotationKey(k))) continue; // the Notation tab's pins and archive stay
          setEdit(p, k, p === 'pos' ? {} : p === 'pin' ? { d: '' } : p === 'hide' ? { h: false } : { s: '' }, true);
        }
      }
      editsChanged('all', { label: 'Reset the map to the paper’s' });
    }

    /** Pin a result, cited work or equation (by key): d 'self' | 'uses' | 'usedBy' | 'both', or '' to unpin. */
    function setPin(key, d) {
      if (!key) return;
      const had = allPins().get(key) || ''; // a pin an archive overrides counts as none
      if (had === (d || '')) return;
      setEdit('pin', key, { d: d || '' });
    }
    /** Add pins (from a shared view): [[key, d]], leaving the ones already pinned as they are. The number added. */
    function addPins(entries) {
      const have = pinMap();
      let n = 0;
      for (const [k, d] of entries || []) {
        if (!k || !d || have.has(k) || !elOfKey(k)) continue;
        setEdit('pin', k, { d }, true);
        n++;
      }
      if (n) editsChanged('pin');
      return n;
    }
    function unpinAll() {
      for (const k of allPins().keys()) setEdit('pin', k, { d: '' }, true);
      // the reading order goes with the pins (the notes stay): pins made after start in the paper's order
      for (const [k, e] of Object.entries(edits.note)) if (e && Number.isFinite(e.o)) setEdit('note', k, { n: e.n || '', o: null }, true);
      editsChanged('all', { label: 'Unpinned everything' });
    }

    // --- pin sets: named groups of pins to switch between (once "saved maps") ---
    // A set holds every pin (p: { key: d }, Notation rows among them), the pinned
    // passages (x: ids, through the host's textPins: { get() → ids, set(ids) }) and
    // the reading order (o). Maps saved before (no x) held only the map's pins.
    let textPins = opts.textPins || null;
    let activeView = null;
    let viewSwitches = 0; // each time the reader opens a set or My pins (restoreSet must not undo a switch)
    let setScope = opts.pinSetScope && opts.pinSetScope();
    const drafts = new Map();
    const visits = new Map();
    let recentSets = [];
    const savedSet = (name) => Object.hasOwn(edits.view, name) ? edits.view[name] : null;
    function useSet(name) {
      recentSets = [name, ...recentSets.filter((n) => n !== name)];
    }
    const textPinIds = () => { try { return textPins ? (textPins.get() || []).slice() : []; } catch (e) { return []; } };
    const isWholeSet = (e) => Array.isArray(e.x);
    /** Every pinned thing's key: pins, Notation rows among them, and passages ("text:<id>"). */
    const allPinKeys = () => Array.from(allPins().keys()).concat(textPinIds().map((id) => 'text:' + id));
    const orderOf = (k) => { const e = edits.note[k]; return e && Number.isFinite(e.o) ? e.o : null; };
    /** Keys in the reading order: ordered ones first, the rest after them as they come. */
    function inReadingOrder(keys, paperOnly = false) {
      // the reader's order first; the rest as they come in the paper (not as they were pinned)
      const rank = (k) => paperOnly ? null : orderOf(k);
      const els = new Map();
      for (const k of keys) if (rank(k) == null) els.set(k, paperElOf(k));
      const byPaper = (a, b) => {
        const ea = els.get(a);
        const eb = els.get(b);
        if (!ea || !eb || ea === eb) return (ea ? -1 : 0) + (eb ? 1 : 0);
        return ea.compareDocumentPosition(eb) & 4 ? -1 : 1;
      };
      return keys.map((k, i) => [k, rank(k), i])
        .sort((a, b) => (a[1] == null ? Infinity : a[1]) - (b[1] == null ? Infinity : b[1]) || (a[1] == null && b[1] == null ? byPaper(a[0], b[0]) : 0) || a[2] - b[2])
        .map((x) => x[0]);
    }
    /** Where a pinned thing is in the paper: its block, a symbol's first use, a passage's paragraph. */
    function paperElOf(k) {
      try {
        if (k.startsWith('text:')) return textPins && textPins.el ? textPins.el(k.slice(5)) || null : null;
        if (isNotationKey(k)) {
          const idx = getIndex();
          if (!symbolFirst || symbolFirstOf !== idx) {
            symbolFirst = new Map();
            symbolFirstOf = idx;
            for (const e of entriesOf(idx)) if (e.first && doc.contains(e.first)) symbolFirst.set(e.pin, e.first);
          }
          return symbolFirst.get(k) || null;
        }
        const el = elOfKey(k);
        return el && doc.contains(el) ? el : null;
      } catch (e) { return null; }
    }
    let symbolFirst = null; // a symbol's first use, by its pin key (made again with the index)
    let symbolFirstOf = null;
    /** Put the pins in this reading order (keys); pins left out follow them. */
    function setPinOrder(keys, quiet) {
      const all = allPinKeys();
      const order = keys.filter((k) => all.includes(k));
      for (const k of inReadingOrder(all)) if (!order.includes(k)) order.push(k);
      let n = 0;
      order.forEach((k, i) => {
        if (orderOf(k) === i) return;
        setEdit('note', k, { n: (edits.note[k] && edits.note[k].n) || '', o: i }, true);
        n++;
      });
      if (n && !quiet) editsChanged('note', { label: 'Reordered the pins' });
      return n;
    }
    /** A pin's one-line note ('' takes it off). */
    function setPinNote(key, text) {
      if (!key) return;
      const n = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 200);
      const had = edits.note[key] || {};
      if ((had.n || '') === n) return;
      setEdit('note', key, { n, o: Number.isFinite(had.o) ? had.o : null });
    }
    const pinNote = (key) => (edits.note[key] && edits.note[key].n) || '';

    const hasPinOrder = () => allPinKeys().some((k) => orderOf(k) != null);
    const workingSet = () => ({
      p: Object.fromEntries(allPins()), x: textPinIds(),
      o: hasPinOrder() ? inReadingOrder(allPinKeys()) : null,
    });
    const setKeys = (v) => Object.keys(v.p).concat((v.x || []).map((id) => 'text:' + id));
    function orderedKeys(v) {
      const keys = setKeys(v);
      const order = (v.o || []).filter((k) => keys.includes(k));
      return order.concat(inReadingOrder(keys.filter((k) => !order.includes(k)), true));
    }
    /** Save everything pinned now under a name, to bring back later (synced with the notes). */
    function saveView(name) {
      name = String(name || '').trim().slice(0, 80);
      const v = workingSet();
      if (!name || (!setSize(v) && activeSet() !== name)) return false;
      if (activeView !== name && visits.has(activeView)) visits.set(name, visits.get(activeView));
      drafts.delete(activeView);
      drafts.delete(name);
      activeView = name;
      useSet(name);
      setEdit('view', name, v);
      return true;
    }
    function visitPin(key) {
      if (key && (allPins().has(key) || (key.startsWith('text:') && textPinIds().includes(key.slice(5))))) visits.set(activeView, key);
    }
    function restoreVisit() {
      const key = visits.get(activeView);
      if (!key || !allPinKeys().includes(key)) return;
      const el = paperElOf(key);
      const p = picker();
      if (el && p && p.goTo && p.goTo(el, key)) return;
      if (key.startsWith('text:') && textPins && textPins.go) textPins.go(key.slice(5));
      else if (el && opts.jump) opts.jump(el);
    }
    /** Switch the working pins, saving unsaved changes for the next visit to that set. */
    function loadView(name, revert = false) {
      const saved = name === null ? drafts.get(null) : savedSet(name);
      if (!saved || !saved.p) return false;
      viewSwitches++;
      const p = picker();
      if (p && p.view && p.view()) p.stop();
      if (activeView === name && !revert) { restoreVisit(); return true; }
      const v = !revert && drafts.get(name) || saved;
      if (revert) drafts.delete(name);
      else if (activeView === null || (activeSet() && !setIsOn(savedSet(activeView)))) drafts.set(activeView, workingSet());
      else drafts.delete(activeView);
      const want = new Map(Object.entries(v.p));
      // a map saved before sets held everything leaves the Notation rows and passages as they are
      const now = isWholeSet(v) ? allPins() : pinMap();
      for (const k of now.keys()) if (!want.has(k)) setEdit('pin', k, { d: '' }, true);
      for (const [k, d] of want) {
        if ((allPins().get(k) || '') === d) continue;
        setEdit('pin', k, { d }, true); // a row the set pins comes back from Archived (settleNotation)
      }
      activeView = name;
      if (name !== null) useSet(name);
      if (isWholeSet(v) && textPins) { try { textPins.set(v.x); } catch (e) { /* the passages stay as they are */ } }
      for (const k of isWholeSet(v) ? allPinKeys() : want.keys()) {
        if (orderOf(k) != null) setEdit('note', k, { n: pinNote(k), o: null }, true);
      }
      if (Array.isArray(v.o)) setPinOrder(v.o, true);
      editsChanged('all', { label: revert ? `Reverted the draft of “${name}”` : name === null ? 'Opened My pins' : `Opened the pin set “${name}”` });
      restoreVisit();
      return true;
    }

    const hasSetPin = (v, key) => key.startsWith('text:') ? (v.x || []).includes(key.slice(5)) : Object.hasOwn(v.p, key);
    function appendSetPins(v, entries) {
      const add = entries.filter(([k]) => !hasSetPin(v, k));
      if (!add.length) return v;
      const next = { p: { ...v.p }, o: orderedKeys(v).concat(add.map(([k]) => k)) };
      if (isWholeSet(v)) next.x = v.x.slice();
      for (const [k, d] of add) {
        if (k.startsWith('text:')) {
          next.x = next.x || textPinIds();
          if (!next.x.includes(k.slice(5))) next.x.push(k.slice(5));
        } else {
          next.p[k] = d;
          if (isNotationKey(k) && !next.x) next.x = textPinIds();
        }
      }
      if (isWholeSet(next) && !isWholeSet(v)) {
        for (const [k, d] of notationPins()) if (!Object.hasOwn(next.p, k)) next.p[k] = d;
      }
      return next;
    }
    /** Add destinations directly to a saved set, retaining the destination's draft if it has one. */
    function addToSet(name, entries) {
      const v = savedSet(name);
      if (!v || !v.p) return null;
      const pins = allPins();
      const live = name === activeView ? workingSet() : drafts.get(name);
      const saved = appendSetPins(v, entries);
      const draft = live && appendSetPins(live, entries);
      useSet(name);
      if (saved !== v) setEdit('view', name, saved, true);
      if (draft && draft !== live) {
        if (name === activeView) {
          for (const [k, d] of entries) if (!k.startsWith('text:') && !pins.has(k)) setEdit('pin', k, { d }, true);
          if (textPins && draft.x.length !== live.x.length) textPins.set(draft.x);
          setPinOrder(draft.o, true);
        } else drafts.set(name, draft);
      }
      if (saved !== v || draft !== live) editsChanged(name === activeView ? 'all' : 'view');
      return Math.max(setSize(saved) - setSize(v), live ? setSize(draft) - setSize(live) : 0);
    }
    function recentPinSets() {
      const sets = savedViews().sort((a, b) => (Date.parse(b[1].t) || 0) - (Date.parse(a[1].t) || 0));
      const names = new Set(sets.map(([name]) => name));
      return Array.from(new Set(recentSets.filter((name) => names.has(name)).concat(Array.from(names))));
    }
    function createSetWithPins(name, entries, allWorkingPins) {
      name = String(name || '').trim().slice(0, 80);
      if (!name || !entries.length) return false;
      if (savedSet(name)?.p) addToSet(name, entries);
      else if (allWorkingPins) return saveView(name);
      else {
        const v = appendSetPins({ p: {}, x: [], o: [] }, entries);
        useSet(name);
        setEdit('view', name, v);
      }
      return true;
    }
    /** Choose a pin set, with collections offered by hosts that support them. */
    function setDestination(keys, { compact = false, label = 'Add to set…', selfOnly = false, allWorkingPins = false, onResult, collection } = {}) {
      const wrap = document_.createElement('span');
      wrap.className = 'tg-set-choice' + (compact ? ' tg-set-choice-compact' : '');
      wrap.innerHTML = `<span class="tg-set-select"><span aria-hidden="true">+</span><select aria-label="${esc(label)}" title="${esc(label)}"><option value="">${esc(label)}</option></select></span>` +
        '<span class="tg-set-create" hidden><input type="text" maxlength="80" aria-label="Set name" placeholder="Set name"><button type="button">Add</button><button type="button" aria-label="Cancel new set">×</button></span>' +
        (compact ? '' : '<span class="tg-set-feedback" role="status"></span>');
      const select = wrap.querySelector('select');
      const create = wrap.querySelector('.tg-set-create');
      const input = create.querySelector('input');
      const feedback = wrap.querySelector('.tg-set-feedback');
      const entries = () => {
        const pins = selfOnly ? null : allPins();
        const selected = allWorkingPins ? inReadingOrder(allPinKeys()) : keys;
        return Array.from(new Set(selected), (k) => [k, pins?.get(k) || 'self']);
      };
      const announce = (message) => {
        if (wrap.isConnected && feedback) feedback.textContent = message;
        else if (onResult) onResult(message);
      };
      const destinations = [{
        kind: 'set', title: 'Sets in this paper', newLabel: 'New set…', nameLabel: 'Set name',
        names: recentPinSets,
        save(name, create) {
          if (create) return createSetWithPins(name, entries(), allWorkingPins) ? `Added to “${name}”` : '';
          const added = addToSet(name, entries());
          if (added === null) return 'This set is no longer available';
          return added ? `Added to “${name}”` : `Already in “${name}”`;
        },
      }];
      if (collection) destinations.push({
        kind: 'collection', title: 'Sets across papers', newLabel: 'New set across papers…', nameLabel: 'Name of the set across papers',
        names: collection.names,
        save: (name) => collection.add(name) ? `Added to “${name}” (across papers)` : 'These pins are no longer available',
      });
      const choices = new Map();
      let creating = null;
      function fill() {
        choices.clear();
        select.replaceChildren(new Option(label, ''));
        for (const dest of destinations) {
          const group = collection ? document_.createElement('optgroup') : select;
          if (collection) group.label = dest.title;
          dest.names().forEach((name, i) => {
            const value = `${dest.kind}:${i}`;
            choices.set(value, { dest, name });
            group.appendChild(new Option(name, value));
          });
          const value = `${dest.kind}:new`;
          choices.set(value, { dest });
          group.appendChild(new Option(dest.newLabel, value));
          if (collection) select.appendChild(group);
        }
      }
      select.addEventListener('focus', fill);
      select.addEventListener('pointerdown', fill);
      select.addEventListener('change', () => {
        const choice = choices.get(select.value);
        select.value = '';
        if (!choice) return;
        if (choice.name !== undefined) {
          if (creating) close();
          announce(choice.dest.save(choice.name));
          return;
        }
        if (creating !== choice.dest) input.value = '';
        creating = choice.dest;
        input.setAttribute('aria-label', creating.nameLabel);
        input.placeholder = creating.nameLabel;
        create.children[2].setAttribute('aria-label', `Cancel new ${creating.kind}`);
        create.hidden = false;
        input.focus();
      });
      const close = () => {
        creating = null;
        input.value = '';
        create.hidden = true;
        select.focus();
      };
      const commit = () => {
        const name = input.value.trim();
        if (!name || !creating) { input.focus(); return; }
        const message = creating.save(name, true);
        if (!message) { input.focus(); return; }
        announce(message);
        close();
      };
      create.children[1].addEventListener('click', commit);
      create.children[2].addEventListener('click', close);
      create.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); commit(); }
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
      });
      return wrap;
    }
    /**
     * One click: pin a result with what it uses (d), and keep that as a pin set of
     * its own, "Theorem 2 with what it uses". The other pins stay. The set's name.
     */
    function pinAsSet(key, d) {
      if (!key) return null;
      d = d || 'uses';
      const base = (nameOfKey(key) + (WITH[d] || '')).replace(/^equation /, 'Equation ');
      let name = base;
      for (let i = 2; savedSet(name)?.p && !(Object.keys(edits.view[name].p).length === 1 && edits.view[name].p[key] === d); i++) name = `${base} (${i})`;
      if (activeView !== name && (activeView === null || (activeSet() && !setIsOn(savedSet(activeView))))) drafts.set(activeView, workingSet());
      setEdit('pin', key, { d }, true);
      setEdit('view', name, { p: { [key]: d }, x: [], o: [key] }, true);
      activeView = name;
      useSet(name);
      editsChanged('all', { label: `Pinned ${base}, kept as the set “${name}”` });
      return name;
    }
    /**
     * A starter set to suggest: the paper's theorems (its main results; failing
     * those, its propositions), with the definitions they rest on, in the paper's
     * order. { name, keys } or null when the paper has none.
     */
    const STARTER = 'Main results (suggested)';
    function starterKeys() {
      const g = getGraph();
      const real = g.nodes.filter((n) => !n.cite && n.key && n.el && doc.contains(n.el));
      const isThm = (n) => /^(thm|theorem|main|mthm|mainthm|maintheorem|introthm|thm[a-z]?|bigthm)$/i.test(n.kind) || /^(Main )?Theorem\b/.test(n.name || '');
      let top = real.filter(isThm);
      if (!top.length) top = real.filter((n) => /^(prop|proposition)$/i.test(n.kind) || /^Proposition\b/.test(n.name || ''));
      if (!top.length) return [];
      const pick = new Set(top);
      for (const n of top) {
        const todo = Array.from(n.uses);
        const seen = new Set([n]);
        while (todo.length) {
          const m = todo.shift();
          if (!m || seen.has(m)) continue;
          seen.add(m);
          if (m.cite || !m.el || !isDefinitionNode(m)) continue;
          pick.add(m);
          for (const u of m.uses) if (!seen.has(u)) todo.push(u);
        }
      }
      return Array.from(pick).sort((a, b) => a.order - b.order).map((n) => n.key);
    }
    /** Keep the suggested starter set (and pin it when nothing is pinned): its name, or null. */
    function suggestStarter() {
      const keys = starterKeys();
      if (!keys.length) return null;
      setEdit('view', STARTER, { p: Object.fromEntries(keys.map((k) => [k, 'self'])), x: [], o: keys }, true);
      useSet(STARTER);
      editsChanged('view', { label: `Suggested the pin set “${STARTER}”` });
      if (!allPins().size && !textPinIds().length) loadView(STARTER);
      return STARTER;
    }
    /** The items of a saved set, as pinnedList gives them (passages as { key, kind: 'text', id }), in its reading order. */
    function setItems(name) {
      const v = savedSet(name);
      if (!v || !v.p) return [];
      const entries = Object.entries(v.p);
      const items = itemsOf(entries.filter(([k]) => !isNotationKey(k)), new Set(entries.map(([k]) => k).filter(isNotationKey)));
      for (const id of v.x || []) items.push({ key: 'text:' + id, kind: 'text', id, name: '', el: null });
      const byKey = new Map(items.map((x) => [x.key, x]));
      return orderedKeys(v).map((k) => byKey.get(k)).filter(Boolean);
    }
    /** Write a saved set again (its own pins are not touched): a draft of it is dropped. */
    function writeSet(name, next, label) {
      drafts.delete(name);
      setEdit('view', name, next, true);
      editsChanged('view', { label });
    }
    /** Take keys out of a saved set; the pins themselves stay as they are. */
    function removeFromSet(name, keys) {
      const v = savedSet(name);
      if (!v || !v.p) return 0;
      const out = new Set(keys || []);
      const next = { p: {}, o: orderedKeys(v).filter((k) => !out.has(k)) };
      for (const [k, d] of Object.entries(v.p)) if (!out.has(k)) next.p[k] = d;
      if (Array.isArray(v.x)) next.x = v.x.filter((id) => !out.has('text:' + id));
      const n = setSize(v) - setSize(next);
      if (n) writeSet(name, next, n === 1 ? `Took ${nameOfKey(Array.from(out)[0])} out of “${name}”` : `Took ${n} out of “${name}”`);
      return n;
    }
    /** Put a saved set's items in this reading order (keys). */
    function orderSet(name, keys) {
      const v = savedSet(name);
      if (!v || !v.p) return;
      const have = setKeys(v);
      const o = (keys || []).filter((k) => have.includes(k));
      for (const k of orderedKeys(v)) if (!o.includes(k)) o.push(k);
      writeSet(name, Object.assign({}, v, { o }), `Reordered “${name}”`);
    }
    /** A new, empty pin set (pins are added to it from their … menu): false if the name is taken or empty. */
    function newSet(name) {
      name = String(name || '').trim().slice(0, 80);
      if (!name || savedSet(name)?.p) return false;
      useSet(name);
      setEdit('view', name, { p: {}, x: [], o: [] }, true);
      editsChanged('view', { label: `Made the pin set “${name}”` });
      return true;
    }
    /** The saved sets holding a key. */
    const setsWith = (key) => savedViews().filter(([, v]) => hasSetPin(v, key)).map(([name]) => name);
    function deleteView(name) {
      if (activeView === name) activeView = null;
      drafts.delete(name);
      visits.delete(name);
      recentSets = recentSets.filter((n) => n !== name);
      if (savedSet(name)) setEdit('view', name, { p: null });
    }
    // the set last opened or saved, to offer "Update" once its pins change
    /** Whether the pins now are exactly a set's (its Notation rows and passages too, where it has them). */
    const setIsOn = (e) => {
      if (!e || !e.p) return false;
      const pins = isWholeSet(e) ? allPins() : pinMap();
      const want = Object.entries(e.p);
      if (want.length !== pins.size || !want.every(([k, d]) => pins.get(k) === d)) return false;
      const ids = new Set(textPinIds());
      if (isWholeSet(e) && (e.x.length !== ids.size || !e.x.every((k) => ids.has(k)))) return false;
      const keys = setKeys(e);
      const order = inReadingOrder(keys);
      return orderedKeys(e).every((k, i) => k === order[i]);
    };
    const activeSet = () => (activeView && savedSet(activeView) && savedSet(activeView).p ? activeView : null);
    /** A name to suggest for the pins now: "Theorem 2 with what it uses", or "Set 3". */
    function suggestName() {
      const pins = Array.from(pinMap());
      if (activeSet()) return activeView;
      if (pins.length === 1 && !notationPins().size && !textPinIds().length) return (nameOfKey(pins[0][0]) + (WITH[pins[0][1]] || '')).replace(/^equation /, 'Equation ');
      const used = new Set(Object.keys(edits.view));
      let i = savedViews().length + 1;
      while (used.has('Set ' + i)) i++;
      return 'Set ' + i;
    }

    function setHidden(key, on) {
      if (locked || !key) return;
      setEdit('hide', key, { h: !!on });
    }

    /** The reader's own arrow: `user` uses `dep` (keys of results). */
    function addLink(depKey, userKey) {
      if (locked || !depKey || !userKey || depKey === userKey) return;
      setEdit('link', depKey + ' > ' + userKey, { s: 'add' });
    }
    /** Take away the link "user uses dep": the reader's own goes, the paper's is set aside. */
    function removeLink(depKey, userKey) {
      if (locked) return;
      const g = getGraph();
      const n = g.byKey.get(userKey);
      const dep = g.byKey.get(depKey);
      const e = n && dep && n.edges.get(dep);
      if (!e) return;
      setEdit('link', depKey + ' > ' + userKey, { s: e.mine ? '' : 'del' });
    }
    function restoreLink(depKey, userKey) {
      if (locked) return;
      setEdit('link', depKey + ' > ' + userKey, { s: '' });
    }

    function resetLayout() {
      if (locked) return;
      for (const k of Object.keys(posOf())) setEdit('pos', k, {}, true);
      editsChanged('pos');
    }

    function setLocked(on, fromUi) {
      locked = !!on;
      for (const v of views) { v.linking = null; v.linkEdit = false; if (v.tab === 'deps' && v.isShown()) fillDeps(v); }
      if (fromUi && opts.onLock) opts.onLock(locked);
    }

    // --- pins in the text: a pin by each result's heading and each equation's number ---

    function addPinButton(el) {
      const isFig = el.matches('figure.float');
      const isProof = el.classList.contains('proof');
      const isEq = el.classList.contains('math-display');
      if (el._pinBtn || (!el.id && !isFig && !isProof && !isEq) || el.closest(INSIDE_POPOVER)) return;
      let at = null;
      if (isProof) {
        if (!proofKeyOf(el)) return;
        // by the proof's title ("Proof."), on the left like every other pin
        for (const h of el.querySelectorAll('.proof-head')) if (h.closest('.proof') === el) { at = h; break; }
      } else if (isFig) {
        if (!figKeyOf(el)) return;
      } else if (isEq) {
        if (!keyOfEl(el)) return; // numbered, or unnumbered with a formula
      } else {
        at = headOf(el);
        if (!at) return;
      }
      const b = document_.createElement('button');
      b.type = 'button';
      b.className = 'tg-pin-btn' + (isEq ? ' tg-pin-eq' : isFig ? ' tg-pin-fig' : isProof ? ' tg-pin-proof' : '');
      b.innerHTML = PIN_ICON;
      b.addEventListener('mousedown', (e) => e.stopPropagation());
      b.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const k = keyOfEl(el);
        if (!k) return;
        setPin(k, pinMap().has(k) ? '' : 'self');
      });
      if (isEq || isFig || (isProof && !at)) el.appendChild(b);
      else (el._usesBtn || at).after(b);
      el._pinBtn = b;
      paintPinButton(el);
    }
    function paintPinButton(el) {
      const b = el._pinBtn;
      if (!b) return;
      const on = el.classList.contains('tg-pinned');
      const what = el.classList.contains('math-display') ? 'equation' : el.classList.contains('proof') ? 'proof' : el.matches('figure.float') ? (figKeyOf(el) || 'fig:figure').slice(4).replace(/\s.*$/, '').toLowerCase() : 'result';
      b.setAttribute('aria-pressed', String(on));
      b.setAttribute('aria-label', on ? `Unpin this ${what}` : `Pin this ${what}`);
      b.title = on ? `Pinned: click to unpin (Read pinned items shows only what is pinned)` : `Pin this ${what}: Read pinned items then shows only what you pinned, and it is marked on the map`;
    }
    doc.addEventListener('mouseover', (e) => {
      if (!e.target.closest) return;
      const t = e.target.closest('.theorem[id], .math-display, figure.float, .proof');
      if (t && doc.contains(t)) addPinButton(t);
    });
    doc.addEventListener('focusin', (e) => {
      const t = e.target.closest && e.target.closest('.theorem[id]');
      if (t) addPinButton(t);
    });

    /** Mark the pinned results and equations in the text (tg-pinned), each with its pin showing. */
    let marking = null;
    /** A touch screen without a pointer to hover with: pins can't wait for a hover there. */
    function touchOnly() { const w = document_.defaultView; return !!(w && w.matchMedia && w.matchMedia('(hover: none)').matches); }
    /** On a touch screen every result and proof shows its pin, so a tap finds it. */
    function addTouchPins() {
      if (!touchOnly()) return;
      for (const el of doc.querySelectorAll('.theorem[id], .proof')) {
        // its "What does this use?" first: added by the tap's hover, it would push the pin away under the finger
        if (el.classList.contains('theorem')) addUsesButton(el);
        addPinButton(el);
      }
    }
    function markPins() {
      clearTimeout(marking);
      addTouchPins();
      const was = Array.from(doc.querySelectorAll('.tg-pinned'));
      const pins = pinMap();
      if (!pins.size && !was.length) return;
      const now = new Set();
      for (const k of pins.keys()) {
        const el = elOfKey(k);
        if (el && doc.contains(el) && !el.matches('li')) now.add(el);
      }
      for (const el of was) if (!now.has(el)) { el.classList.remove('tg-pinned'); paintPinButton(el); }
      for (const el of now) {
        el.classList.add('tg-pinned');
        addPinButton(el);
        paintPinButton(el);
      }
    }

    // --- dragging a node of a map to where the reader wants it ---------------------

    function wireNodeDrag(view) {
      const body = view.body;
      let drag = null;
      const thingAt = (g) => thingOf(body, g.dataset.c != null ? 'c' + g.dataset.c : g.dataset.e != null ? 'e' + g.dataset.e : g.dataset.n);
      const moveTo = (d, px, py) => {
        const lay = view.lay;
        lay.x.set(d.thing, Math.max(2, px));
        lay.y.set(d.thing, Math.max(2, py));
        const tx = lay.x.get(d.thing) - d.x0;
        const ty = lay.y.get(d.thing) - d.y0;
        for (const g of d.parts) g.setAttribute('transform', `translate(${tx},${ty})`);
        for (const p of d.edges) {
          const a = thingOf(body, p.dataset.from);
          const b = thingOf(body, p.dataset.to);
          if (a && b && lay.x.has(a) && lay.x.has(b)) p.setAttribute('d', edgePath(lay, a, b));
        }
      };
      const begin = (d) => {
        d.on = true;
        hidePop();
        clearTimeout(showTimer);
        d.g.classList.add('dep-moving');
        body.querySelector('.dep-wrap').classList.add('dep-node-dragging');
      };
      body.addEventListener('pointerdown', (e) => {
        if (locked || e.button > 0 || !e.target.closest) return;
        const g = e.target.closest('.dep-node');
        const svg = g && g.closest('.dep-map');
        if (!g || !svg || !view.lay) return;
        const thing = thingAt(g);
        if (!thing || !thing.key || !view.lay.x.has(thing)) return;
        const k = g.dataset.c != null ? 'c' + g.dataset.c : g.dataset.e != null ? 'e' + g.dataset.e : g.dataset.n;
        const parts = [g];
        if (!thing.cite && !thing.eq) svg.querySelectorAll('.dep-fold').forEach((f) => { if (f.dataset.fold === thing.id) parts.push(f); });
        const edges = Array.from(svg.querySelectorAll('.dep-edge')).filter((p) => p.dataset.from === k || p.dataset.to === k);
        const scale = svg.getBoundingClientRect().width / Number(svg.getAttribute('width')) || 1;
        drag = {
          g, thing, parts, edges, scale, id: e.pointerId, sx: e.clientX, sy: e.clientY,
          x0: view.lay.x.get(thing), y0: view.lay.y.get(thing), on: false, touch: e.pointerType === 'touch' || e.pointerType === 'pen', timer: null,
        };
        // a finger or a pen holds still for a moment first, so that a swipe still
        // scrolls the map (on an iPad the Pencil scrolls the page as a finger does)
        if (drag.touch) {
          const d = drag;
          d.timer = setTimeout(() => { if (drag === d) begin(d); }, 350);
        }
      });
      const win = document_.defaultView || window;
      win.addEventListener('pointermove', (e) => {
        if (!drag || e.pointerId !== drag.id) return;
        const dx = e.clientX - drag.sx;
        const dy = e.clientY - drag.sy;
        if (!drag.on) {
          if (Math.abs(dx) + Math.abs(dy) < 5) return;
          if (drag.touch) { clearTimeout(drag.timer); drag = null; return; } // a swipe: let it scroll
          begin(drag);
        }
        e.preventDefault();
        moveTo(drag, drag.x0 + dx / drag.scale, drag.y0 + dy / drag.scale);
      }, { passive: false });
      // while a finger drags a node, the page must not scroll
      body.addEventListener('touchmove', (e) => { if (drag && drag.on) e.preventDefault(); }, { passive: false });
      const end = (e) => {
        if (!drag || e.pointerId !== drag.id) return;
        const d = drag;
        drag = null;
        clearTimeout(d.timer);
        if (!d.on) return;
        d.g.classList.remove('dep-moving');
        const wrap = body.querySelector('.dep-wrap');
        if (wrap) wrap.classList.remove('dep-node-dragging');
        view.dragged = true; // the click that ends a drag picks nothing
        setTimeout(() => { view.dragged = false; }, 0);
        if (e.type === 'pointercancel') { fillDeps(view); return; }
        const x = view.lay.x.get(d.thing);
        const y = view.lay.y.get(d.thing);
        if (Math.abs(x - d.x0) + Math.abs(y - d.y0) < 1) return;
        setEdit('pos', d.thing.key, { x, y });
      };
      win.addEventListener('pointerup', end);
      win.addEventListener('pointercancel', end);
      // keyboard: Alt + arrows move the focused node
      body.addEventListener('keydown', (e) => {
        if (locked || !e.altKey || !/^Arrow/.test(e.key)) return;
        const g = e.target.closest && e.target.closest('.dep-node');
        if (!g || !view.lay) return;
        const thing = thingAt(g);
        if (!thing || !thing.key || !view.lay.x.has(thing)) return;
        e.preventDefault();
        const step = e.shiftKey ? 2 : 12;
        const x = view.lay.x.get(thing) + (e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0);
        const y = view.lay.y.get(thing) + (e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0);
        const sel = g.getAttribute('data-n') != null ? `[data-n="${g.dataset.n}"]` : g.dataset.c != null ? `[data-c="${g.dataset.c}"]` : `[data-e="${g.dataset.e}"]`;
        setEdit('pos', thing.key, { x: Math.max(2, x), y: Math.max(2, y) });
        const again = body.querySelector('.dep-node' + sel);
        if (again) again.focus();
      });
    }

    /** The row of pins, saved maps and editing under a map's options. */
    function pinsRowHtml(view) {
      const pins = pinMap();
      const saved = savedViews();
      const parts = [];
      const showOnly = '<button type="button" data-show-pinned title="Hide the rest of the document: only the pinned results and equations (their proofs folded) and the paragraphs holding pinned text">Read pinned items</button>';
      // In the side panel the pin sets and their controls are in the Pins tab.
      if (view.onPins) {
        if (pins.size) {
          parts.push(`<span class="dep-pins-count"><svg width="14" height="14" aria-hidden="true"><g class="dep-pin-mark" transform="translate(7,7)"><circle r="6.5"/><path d="${PIN_PATH}" transform="scale(0.8)"/></g></svg> ${pins.size} pinned</span>`);
          if (opts.showPinned) parts.push(showOnly);
        } else {
          parts.push('<span class="insight-muted">Pick a result and pin it (below the map), or click the pin by a result’s heading or beside an equation in the text.</span>');
        }
        if (pins.size || saved.length) parts.push(`<button type="button" data-open-pins title="Open the pin list and saved sets">Pins tab${saved.length ? ` · ${saved.length} ${saved.length === 1 ? 'set' : 'sets'}` : ''}</button>`);
        return `<div class="dep-pins">${parts.join('')}</div>`;
      }
      if (pins.size) {
        parts.push(`<span class="dep-pins-count"><svg width="14" height="14" aria-hidden="true"><g class="dep-pin-mark" transform="translate(7,7)"><circle r="6.5"/><path d="${PIN_PATH}" transform="scale(0.8)"/></g></svg> ${pins.size} pinned</span>`);
        if (opts.showPinned) parts.push(showOnly);
        parts.push(view.naming
          ? `<span class="dep-view-new"><input type="text" class="dep-view-name" placeholder="Name this pin set" aria-label="Name for the pin set" maxlength="80" value="${esc(suggestName())}"><button type="button" data-save-ok>Save</button><button type="button" data-save-cancel>Cancel</button></span>`
          : '<button type="button" data-save-view title="Keep everything pinned under a name, as a pin set to switch back to later (saved with your notes)">Save as set…</button>');
        parts.push('<button type="button" data-unpin-all title="Unpin everything (your pin sets and notes stay)">Clear all</button>');
      } else {
        parts.push('<span class="insight-muted">Pick a result and pin it (below the map), or click the pin by a result’s heading or beside an equation in the text, to show only those later.</span>');
      }
      const act = activeSet();
      if (act && !view.naming && !setIsOn(savedSet(act))) {
        parts.push(`<button type="button" class="dep-view-update" data-view-update="${esc(act)}">Update “${esc(act)}”</button>`);
        parts.push('<button type="button" data-view-revert>Revert draft</button>');
      }
      if (saved.length) {
        const myPins = drafts.has(null) ? `<button type="button" data-view-working aria-pressed="${activeView === null}">My pins</button> ` : '';
        parts.push('<span class="dep-views"><span class="insight-usedby-k">Sets</span> ' + myPins + saved.map(([name, e]) =>
          `<span class="dep-view${name === activeView || setIsOn(e) ? ' dep-view-on' : ''}"><button type="button" data-view="${esc(name)}" aria-pressed="${setIsOn(e)}"${name === activeView ? ' aria-current="true"' : ''}>${esc(name)}${(name === activeView ? !setIsOn(e) : drafts.has(name)) ? ' · Draft' : ''}</button>` +
          `<button type="button" class="dep-view-del" data-view-del="${esc(name)}" aria-label="${esc('Delete the pin set ' + name)}" title="Delete">×</button></span>`).join('') + '</span>');
      }
      return `<div class="dep-pins">${parts.join('')}</div>`;
    }

    /** The detail's row for pinning, hiding and links of a result (or cited work, or equation). */
    function editRowHtml(view, x) {
      const d = pinMap().get(x.key) || '';
      const pinB = (dir, label, title) => `<button type="button" data-mpin="${dir}" aria-pressed="${d === dir}" title="${esc(title)}">${label}</button>`;
      if ((x.eq || x.cite) && locked) return ''; // Pin (above) is all there is
      let html = '<div class="dep-edit">' + (x.eq || x.cite ? '' : '<span class="insight-usedby-k">Pin with</span> <span class="dep-pin-btns" role="group" aria-label="Pin it with">' +
        pinB('uses', '+ uses', 'Pin it with everything it uses, directly or not') +
          pinB('usedBy', '+ used in', 'Pin it with everything that uses it, directly or not') +
          pinB('both', '+ both', 'Pin it with what it uses and what uses it') + '</span>' +
          ' <button type="button" class="dep-pin-set" data-mset="uses" title="Pin it with everything it uses and keep that as a pin set of its own (your other pins stay)">+ uses, as a set</button>');
      if (!locked) {
        const hid = hiddenSet().has(x.key);
        html += ` <button type="button" data-mhide="${hid ? '0' : '1'}" title="${hid ? 'Draw it on the map again' : 'Leave it off the map (Hidden brings it back)'}">${hid ? 'Show on map' : 'Hide from map'}</button>`;
        if (!x.eq && !x.cite) {
          html += view.linking && view.linking.key === x.key
            ? `<br><span class="dep-linking-hint">${view.linking.dir === 'uses' ? `Pick the result ${esc(x.name)} uses` : `Pick the result that uses ${esc(x.name)}`} on the map.</span> <button type="button" data-link-cancel>Cancel</button>`
            : '<br><span class="insight-usedby-k">Links</span> <button type="button" data-link="uses" title="Draw your own arrow: pick a result on the map that this one uses">+ It uses…</button>' +
              '<button type="button" data-link="usedBy" title="Draw your own arrow: pick a result on the map that uses this one">+ Used in…</button>' +
              ((x.uses.size || x.usedBy.size || (x.removed && x.removed.length))
                ? `<button type="button" data-link-edit aria-pressed="${!!view.linkEdit}" title="Take away links that are wrong (× by each), or bring back ones taken away">Remove…</button>` : '');
        }
      }
      return html + '</div>';
    }

    // How maps are drawn, shared by every map on show: cited works as leaves,
    // bands for sections, and small lemmas folded into the result they serve
    // (null: when the map is big).
    const mapOpts = { cites: true, sections: true, fold: null };
    const FOLD_FROM = 14; // results on a map before lemmas fold by themselves

    function fillDeps(view) {
      const body = view.body;
      const active = document_.activeElement;
      // a redraw (a pin, or a note saved from the map) keeps the keyboard on the same control
      const refocus = body.contains(active) && ['.dep-pin-one', '[data-map-note]'].find((q) => active.matches(q));
      const back = keepDetailFocus(body); // any other control in the detail: the same one again
      const g = getGraph();
      if (!view.expanded) view.expanded = new Set();
      const linked = g.nodes.filter((n) => n.uses.size || n.usedBy.size || n.cites.size);
      const fold = mapOpts.fold != null ? mapOpts.fold : linked.filter((n) => n.uses.size || n.usedBy.size).length > FOLD_FROM;
      const eqs = pinnedEqs(g);
      const hidden = hiddenSet();
      const lay = layout(g, {
        cites: mapOpts.cites, sections: mapOpts.sections, fold, expanded: view.expanded,
        eqs, hidden, showHidden: mapOpts.showHidden, pos: posOf(), pinned: pinMap(), pinSub: pinSubSet(), all: !!view.linking,
      });
      view.lay = lay;
      body._nodes = g.nodes;
      body._cites = g.cites;
      body._eqs = eqs;
      if (!lay.nodes.length && !lay.cites.length && !lay.eqs.length && !hidden.size) {
        body.innerHTML = '<p class="insight-empty">No result in this document refers to another one, so there is nothing to map. (The map is drawn from the \\ref and \\cref links in statements and proofs, from results named by hand such as “Lemma 2.3” or “the previous lemma”, and from citations.)</p>';
        return;
      }
      let links = 0;
      let guessed = 0;
      let mine = 0;
      for (const n of g.nodes) for (const e of n.edges.values()) { links++; if (e.guessed) guessed++; if (e.mine) mine++; }
      const counts = `${linked.length} result${linked.length === 1 ? '' : 's'}, ${links} link${links === 1 ? '' : 's'} between them` +
        (guessed || mine ? ` (${[guessed ? `${guessed} suggested by the wording` : '', mine ? `${mine} of your own` : ''].filter(Boolean).join(', ')})` : '') +
        (g.cites.length ? `, ${g.cites.length} cited work${g.cites.length === 1 ? '' : 's'}` : '');
      const box = (k, label, on, title) => `<label title="${esc(title)}"><input type="checkbox" data-opt="${k}"${on ? ' checked' : ''}> ${label}</label>`;
      const opts_ = [];
      if (g.sections.length > 1) opts_.push(box('sections', 'Sections', mapOpts.sections, 'Group the results by the section they sit in'));
      if (g.cites.length) opts_.push(box('cites', 'Citations', mapOpts.cites, 'Show the works cited in statements and proofs'));
      if (foldGroups(g).size) opts_.push(box('fold', 'Fold lemmas', fold, 'Fold chains of lemmas that serve only one result into that result'));
      if (hidden.size) opts_.push(box('showHidden', `Hidden (${hidden.size})`, !!mapOpts.showHidden, 'Draw the results you hid, faded, so you can bring them back'));
      opts_.push(`<label title="Lock the map: no dragging, hiding or changing links (pins still work)"><input type="checkbox" data-lock${locked ? ' checked' : ''}> Lock</label>`);
      const lastU = undoStack[undoStack.length - 1];
      const lastR = redoStack[redoStack.length - 1];
      opts_.push('<span class="dep-history" role="group" aria-label="Undo and redo">' +
        `<button type="button" data-undo${lastU ? '' : ' disabled'} title="${esc(lastU ? `Undo: ${lastU.label} (Ctrl+Z)` : 'Nothing to undo')}" aria-label="Undo">↶</button>` +
        `<button type="button" data-redo${lastR ? '' : ' disabled'} title="${esc(lastR ? `Redo: ${lastR.label} (Ctrl+Shift+Z)` : 'Nothing to redo')}" aria-label="Redo">↷</button></span>`);
      if (lay.moved && !locked) opts_.push('<button type="button" class="dep-reset" data-reset-layout title="Put every result back where TeXglass placed it (pins, hidden results and links stay)">Reset layout</button>');
      if (changedFromPaper() && !locked) opts_.push('<button type="button" class="dep-reset" data-reset-map title="Back to the map as the paper has it: TeXglass’s layout, nothing hidden or pinned, only the paper’s links. Pin sets stay.">Reset map…</button>');
      // the larger map zooms: buttons, Ctrl + wheel or a pinch, and + − 0 F keys
      const zoomBar = view.zoomable
        ? '<span class="dep-zoom" role="group" aria-label="Zoom the map">' +
          '<button type="button" data-zoom="-1" title="Zoom out (−)" aria-label="Zoom out">−</button>' +
          '<button type="button" data-zoom="0" class="dep-zoom-level" title="Actual size (0)" aria-label="Actual size">100%</button>' +
          '<button type="button" data-zoom="1" title="Zoom in (+)" aria-label="Zoom in">+</button>' +
          '<button type="button" data-zoom="fit" title="Fit the whole map in view (F)">Fit</button></span>'
        : '';
      const noteHtml = note ? `<span class="dep-note" role="status">${esc(note.text)} <button type="button" data-${note.kind}>${note.kind === 'undo' ? 'Undo' : 'Redo'}</button></span>` : '';
      const confirmHtml = view.confirmReset && !locked
        ? '<div class="dep-confirm" role="alertdialog" aria-label="Reset the map"><span>Put the map back as the paper has it? Your layout, hidden results, own links and pins go; <strong>pin sets stay</strong>, and Undo brings it all back.</span>' +
          '<button type="button" class="dep-confirm-yes" data-reset-yes>Reset map</button><button type="button" data-reset-no>Cancel</button></div>'
        : '';
      const controls = `<div class="dep-opts">${opts_.join('')}${zoomBar}</div>` + confirmHtml + pinsRowHtml(view) + noteHtml;
      const oldWrap = body.querySelector('.dep-wrap');
      const kept = oldWrap ? { l: oldWrap.scrollLeft, t: oldWrap.scrollTop } : null;
      // the map, and the picked result's detail: under it in the side panel, beside it in the larger map
      const detailBox = '<div class="dep-detail" role="region" aria-label="Picked result" aria-live="polite"></div>';
      body.innerHTML = view.side
        ? `<p class="insight-lead">${counts}. Each arrow goes to a result that uses the one it starts from; pick one to see what it uses and where it is used${locked ? '' : ', drag one to move it'}. <a href="#" class="dep-larger" title="Open the larger map (M)">Larger map</a></p>` +
          controls + `<div class="dep-wrap">${mapSvg(lay)}</div>${legendHtml(lay)}${detailBox}`
        : `<p class="insight-lead">${counts}, read from the links in statements and proofs, from results named by hand, and from citations. ` +
          'Each arrow goes from a result to one that uses it. Pick a result to see what it uses and where it is used. ' +
          (locked ? 'Drag the background to move around' : 'Drag a result to move it (a finger holds still first), the background to move around') + '; Ctrl + scroll or pinch to zoom.</p>' +
          controls + `<div class="dep-stage"><div class="dep-map-col"><div class="dep-wrap">${mapSvg(lay)}</div>${legendHtml(lay)}</div>${detailBox}</div>`;
      view.synced = false;
      paintStatus(view);
      if (view.zoomable) zoomTo(view, view.scale || 1);
      const wrap = body.querySelector('.dep-wrap');
      if (kept && wrap) { wrap.scrollLeft = kept.l; wrap.scrollTop = kept.t; } // redrawn: stay where it was
      body.querySelector('.dep-map').classList.toggle('dep-linking', !!view.linking);
      body.querySelector('.dep-map').classList.toggle('dep-locked', locked);
      if (view.naming) { const inp = body.querySelector('.dep-view-name'); if (inp) { inp.focus(); inp.select(); } }
      if (!(focusState && !view.linking && syncMap(view))) {
        if (view.selected != null && g.nodes[view.selected]) select(view, view.selected);
        else if (view.selectedCite != null && g.cites[view.selectedCite]) selectCite(view, view.selectedCite);
        else if (view.selectedEq != null && eqs.some((q) => q.key === view.selectedEq)) selectEq(view, eqs.find((q) => q.key === view.selectedEq).order);
        else body.querySelector('.dep-detail').innerHTML = `<p class="insight-muted">${NOTHING_PICKED}</p>`;
      }
      if (refocus) body.querySelector('.dep-detail ' + refocus)?.focus({ preventScroll: true });
      else back();
    }

    // --- reading progress on the map (src/progress.js) ---------------------------

    const STATUS_NAMES = { unread: 'unread', skimmed: 'skimmed', read: 'read', understood: 'understood' };
    const statusOf = (n) => (opts.statusOf && n && n.el ? opts.statusOf(n.el) : null);

    /** Colour a map's results by the reader's status, and flag the "?" ones. */
    function paintStatus(view) {
      const body = view.body;
      const svg = body.querySelector('.dep-map');
      if (!svg) return;
      let any = false;
      svg.querySelectorAll('.dep-node[data-n]').forEach((g) => {
        const n = body._nodes && body._nodes[Number(g.dataset.n)];
        const st = statusOf(n);
        if (st) any = true;
        for (const k of Object.keys(STATUS_NAMES)) g.classList.toggle('rp-st-' + k, !!st && st.s === k);
        g.classList.toggle('rp-st-q', !!(st && st.q));
        const old = g.querySelector('.rp-qmark');
        if (old) old.remove();
        if (st && st.q) {
          const r = g.querySelector('rect');
          const NS = 'http://www.w3.org/2000/svg';
          const cx = Number(r.getAttribute('x')) + Number(r.getAttribute('width')) - 2;
          const cy = Number(r.getAttribute('y')) + 1;
          const mark = document_.createElementNS(NS, 'g');
          mark.setAttribute('class', 'rp-qmark');
          mark.setAttribute('aria-hidden', 'true');
          const c = document_.createElementNS(NS, 'circle');
          c.setAttribute('cx', String(cx));
          c.setAttribute('cy', String(cy));
          c.setAttribute('r', '6.5');
          const t = document_.createElementNS(NS, 'text');
          t.setAttribute('x', String(cx));
          t.setAttribute('y', String(cy + 3.5));
          t.setAttribute('text-anchor', 'middle');
          t.textContent = '?';
          mark.append(c, t);
          g.appendChild(mark);
        }
        const label = g.getAttribute('aria-label') || '';
        const base = label.replace(/\. Reading: .*$/, '');
        g.setAttribute('aria-label', st ? `${base}. Reading: ${st.s}${st.q ? ', flagged with a question' : ''}` : base);
      });
      let legend = body.querySelector('.rp-legend');
      if (!any) { if (legend) legend.remove(); return; }
      if (!legend) {
        legend = document_.createElement('div');
        legend.className = 'dep-legend rp-legend';
        legend.innerHTML = ['unread', 'skimmed', 'read', 'understood']
          .map((k) => `<span><span class="rp-key rp-key-${k}" aria-hidden="true"></span> ${k}</span>`).join('') +
          '<span><span class="rp-key rp-key-q" aria-hidden="true">?</span> question</span>';
        const wrap = body.querySelector('.dep-wrap');
        const after = wrap && wrap.nextElementSibling && wrap.nextElementSibling.classList.contains('dep-legend') ? wrap.nextElementSibling : wrap;
        if (after) after.after(legend);
      }
    }

    /**
     * What a control in a map's detail is, to find it again once the detail is
     * drawn anew: its kind, attributes and words, and the rows and lists it sits in
     * (a result linked under Uses and under Not yet understood are two controls).
     */
    function controlId(detail, el) {
      const own = (x) => x.tagName + Array.from(x.attributes)
        .filter((a) => a.name === 'class' || a.name === 'href' || a.name === 'aria-label' || a.name.startsWith('data-'))
        .map((a) => `[${a.name}=${a.value}]`).sort().join('');
      const path = [];
      for (let x = el.parentElement; x && x !== detail; x = x.parentElement) path.push(own(x));
      return own(el) + '|' + el.textContent.trim() + '|' + path.join('<');
    }
    /**
     * Before a map's detail is drawn again: a function that puts the keyboard back
     * on the same control afterwards, when the redraw took it away and the control
     * is still there (once: two alike, such as the same result in two lists, stay put).
     */
    function keepDetailFocus(body) {
      const detail = body.querySelector('.dep-detail');
      const active = document_.activeElement;
      if (!detail || !active || active === detail || !detail.contains(active)) return () => {};
      const id = controlId(detail, active);
      return () => {
        if (body.contains(document_.activeElement)) return; // still there, or put somewhere on purpose
        const d = body.querySelector('.dep-detail');
        const same = d ? Array.from(d.querySelectorAll(active.tagName)).filter((x) => controlId(d, x) === id) : [];
        if (same.length === 1) same[0].focus({ preventScroll: true });
      };
    }

    /** The reader changed a status: recolour the maps on show, and the picked result's detail. */
    function repaint() {
      for (const v of views) {
        if (v.tab !== 'deps' || !v.isShown()) continue;
        paintStatus(v);
        if (v.selected != null && !v.synced && v.lay) {
          const detail = v.body.querySelector('.dep-detail');
          const keep = detail ? detail.scrollTop : 0;
          const back = keepDetailFocus(v.body); // new colours, maybe other "Not yet understood" links
          select(v, v.selected);
          if (detail) detail.scrollTop = keep;
          back();
        }
      }
    }

    // --- zooming and moving around a map -----------------------------------------

    const ZOOM_MIN = 0.2;
    const ZOOM_MAX = 3;

    /** The scale at which the whole map fits in its frame (at most 1). */
    function fitScale(view) {
      const svg = view.body.querySelector('.dep-map');
      const wrap = view.body.querySelector('.dep-wrap');
      if (!svg || !wrap || !wrap.clientWidth) return 1;
      const w = Number(svg.getAttribute('width'));
      const h = Number(svg.getAttribute('height'));
      return Math.min(1, (wrap.clientWidth - 2) / w, (wrap.clientHeight - 2) / h);
    }

    /**
     * Draw the map at scale s, keeping the point at (x, y) of the frame (its
     * middle by default) where it is. The SVG is scaled, so it stays sharp.
     */
    function zoomTo(view, s, at) {
      const svg = view.body.querySelector('.dep-map');
      const wrap = view.body.querySelector('.dep-wrap');
      if (!svg || !wrap) return;
      s = Math.min(ZOOM_MAX, Math.max(Math.min(ZOOM_MIN, fitScale(view)), s));
      const old = svg.style.width ? view.scale || 1 : 1;
      const cx = at ? at.x : wrap.clientWidth / 2;
      const cy = at ? at.y : wrap.clientHeight / 2;
      const px = (wrap.scrollLeft + cx) / old;
      const py = (wrap.scrollTop + cy) / old;
      svg.style.width = `${Number(svg.getAttribute('width')) * s}px`;
      svg.style.height = `${Number(svg.getAttribute('height')) * s}px`;
      view.scale = s;
      wrap.scrollLeft = px * s - cx;
      wrap.scrollTop = py * s - cy;
      const label = view.body.querySelector('.dep-zoom-level');
      if (label) label.textContent = `${Math.round(s * 100)}%`;
      view.body.querySelectorAll('.dep-zoom [data-zoom="-1"]').forEach((b) => { b.disabled = s <= Math.min(ZOOM_MIN, fitScale(view)) + 1e-3; });
      view.body.querySelectorAll('.dep-zoom [data-zoom="1"]').forEach((b) => { b.disabled = s >= ZOOM_MAX - 1e-3; });
    }

    /** One step: 1 in, -1 out, 0 actual size, 'fit' the whole map. False if no map is on show. */
    function zoomStep(view, dir) {
      if (!view.zoomable || view.tab !== 'deps' || !view.body.querySelector('.dep-map')) return false;
      if (dir === 'fit') zoomTo(view, fitScale(view));
      else if (!dir) zoomTo(view, 1);
      else zoomTo(view, (view.scale || 1) * (dir > 0 ? 1.25 : 0.8));
      return true;
    }

    /** Drag the map's background to move around it; Ctrl + wheel or a pinch zooms (larger map). */
    function wireMapMoves(view) {
      const body = view.body;
      let drag = null;
      body.addEventListener('pointerdown', (e) => {
        const wrap = e.target.closest && e.target.closest('.dep-wrap');
        if (!wrap || e.button !== 0 || e.target.closest('.dep-node, .dep-fold')) return;
        const r = wrap.getBoundingClientRect();
        if (e.clientX - r.left > wrap.clientWidth || e.clientY - r.top > wrap.clientHeight) return; // a scroll bar
        if (wrap.scrollWidth <= wrap.clientWidth && wrap.scrollHeight <= wrap.clientHeight) return;
        drag = { wrap, x: e.clientX, y: e.clientY, l: wrap.scrollLeft, t: wrap.scrollTop, id: e.pointerId, moved: false };
      });
      body.addEventListener('pointermove', (e) => {
        if (!drag || e.pointerId !== drag.id) return;
        const dx = e.clientX - drag.x;
        const dy = e.clientY - drag.y;
        if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 4) return;
        if (!drag.moved) {
          drag.moved = true;
          drag.wrap.classList.add('dep-dragging');
          try { drag.wrap.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
          hidePop();
        }
        e.preventDefault();
        drag.wrap.scrollLeft = drag.l - dx;
        drag.wrap.scrollTop = drag.t - dy;
      });
      const end = (e) => {
        if (!drag || (e && e.pointerId !== drag.id)) return;
        drag.wrap.classList.remove('dep-dragging');
        drag = null;
      };
      body.addEventListener('pointerup', end);
      body.addEventListener('pointercancel', end);
      if (!view.zoomable) return;
      body.addEventListener('wheel', (e) => {
        if (!(e.ctrlKey || e.metaKey) || view.tab !== 'deps') return;
        const wrap = e.target.closest && e.target.closest('.dep-wrap');
        if (!wrap) return;
        e.preventDefault();
        const r = wrap.getBoundingClientRect();
        zoomTo(view, (view.scale || 1) * Math.exp(-e.deltaY / 300), { x: e.clientX - r.left, y: e.clientY - r.top });
      }, { passive: false });
      body.addEventListener('click', (e) => {
        const b = e.target.closest('[data-zoom]');
        if (!b) return;
        e.preventDefault();
        zoomStep(view, b.dataset.zoom === 'fit' ? 'fit' : Number(b.dataset.zoom));
      });
    }

    /** Fold or unfold the lemmas folded into the result with this id, on one map. */
    function toggleFold(view, id) {
      if (!view.expanded) view.expanded = new Set();
      if (view.expanded.has(id)) {
        view.expanded.delete(id);
        // a lemma picked inside the group gives way to the result it folds into
        const nodes = view.body._nodes || [];
        const root = nodes.find((n) => n.id === id);
        const list = root && view.lay && view.lay.groups.get(root);
        if (list && view.selected != null && list.includes(nodes[view.selected])) view.selected = root.order;
      } else view.expanded.add(id);
      fillDeps(view);
    }

    /**
     * A result picked on a map: while "What does this use?" is on, the light in the
     * text moves to it (and the maps follow); otherwise only this map lights it up.
     */
    function pick(view, k) {
      const n = view.body._nodes && view.body._nodes[k];
      if (!n) return;
      if (focusState && !focusState.set && n.el && doc.contains(n.el)) focus(n.el, focusState.dir, true);
      else select(view, k);
    }

    /**
     * A second click (or tap) on the same map node within a moment jumps to that
     * result in the text, closing the larger map. Counted by hand rather than with
     * dblclick, which phones do not all send, and the first click may redraw the node.
     */
    function twice(view, node, e) {
      const key = node.dataset.c != null ? 'c' + node.dataset.c : node.dataset.e != null ? 'e' + node.dataset.e : node.dataset.n;
      const last = view.lastNodeClick;
      const near = last && last.key === key && e.timeStamp - last.t < 450 &&
        Math.abs(e.clientX - last.x) + Math.abs(e.clientY - last.y) < 24;
      view.lastNodeClick = near ? null : { key, t: e.timeStamp, x: e.clientX, y: e.clientY };
      if (!near) return false;
      const m = thingOf(view.body, key);
      const el = m && m.el;
      if (!el || !doc.contains(el)) return false;
      readResult(view, el);
      return true;
    }

    // --- Read result, and Back to the map --------------------------------------------

    /** Where a map is: what is picked, folded open, zoom, and how far it (and its panel) is scrolled. */
    function mapPlace(view) {
      const wrap = view.body.querySelector('.dep-wrap');
      const detail = view.body.querySelector('.dep-detail');
      return {
        selected: view.selected, selectedCite: view.selectedCite, selectedEq: view.selectedEq, sourceBack: view.sourceBack,
        expanded: new Set(view.expanded || []), scale: view.scale || 1,
        l: wrap ? wrap.scrollLeft : 0, t: wrap ? wrap.scrollTop : 0,
        top: view.scroller ? view.scroller.scrollTop : null, d: detail ? detail.scrollTop : 0,
      };
    }

    /** Show a map again as it was at mapPlace(): Back after Read result. */
    function returnTo(view, st, action = '[data-read]') {
      if (!feats.map) return;
      Object.assign(view, { selected: st.selected, selectedCite: st.selectedCite, selectedEq: st.selectedEq, expanded: new Set(st.expanded), sourceBack: st.sourceBack });
      view.scale = st.scale;
      if (view === dialogView) {
        dialogView.tab = 'deps';
        fillDialog();
        if (!dialog.open) dialog.showModal();
      } else if (view.reopen) {
        view.tab = 'deps';
        view.reopen(); // opens the panel on its Map tab, which draws the map
        if (!view.isShown()) return;
        if (!view.body.querySelector('.dep-map')) fillDeps(view);
      } else return;
      const wrap = view.body.querySelector('.dep-wrap');
      if (wrap) { wrap.scrollLeft = st.l; wrap.scrollTop = st.t; }
      if (view.scroller && st.top != null) view.scroller.scrollTop = st.top;
      const detail = view.body.querySelector('.dep-detail');
      if (detail) detail.scrollTop = st.d;
      // the keyboard carries on from the result it read
      const control = view.body.querySelector('.dep-detail ' + action) || view.body.querySelector('.dep-detail-title');
      control?.focus({ preventScroll: true });
      return !!control;
    }

    /**
     * Read a result (or a cited work, an equation) picked on a map: go there in
     * the text, closing the larger map (or, on a phone, the side panel). Back
     * returns to the map as it was: the same result picked, zoom and place.
     */
    function readResult(view, el) {
      if (!el || !doc.contains(el)) return;
      const st = mapPlace(view);
      hidePop();
      view.leave();
      opts.jump(el, { onBack: () => returnTo(view, st) });
    }

    /** What a key on the map (data-n, data-from…) stands for: a result, or "c3", a cited work. */
    const thingOf = (body, key) => {
      const s = String(key);
      if (s[0] === 'c') return body._cites[Number(s.slice(1))];
      if (s[0] === 'e') return (body._eqs || [])[Number(s.slice(1))];
      return body._nodes[Number(s)];
    };

    // --- picking in the map: highlighting, the detail, its lists -------------

    /**
     * Light up these on a map: { sel, up: Set, down: Set }, results or cited works,
     * as drawn. With `direct`, only the links that touch sel light up (its own
     * neighbours), not the links among the others.
     */
    function lightMap(view, sel, up, down, direct) {
      const body = view.body;
      const svg = body.querySelector('.dep-map');
      const lay = view.lay;
      const drawn = (set) => new Set(Array.from(set, (m) => (m.cite || m.eq ? m : lay.drawnOf(m))));
      const U = drawn(up);
      const D = drawn(down);
      U.delete(sel);
      D.delete(sel);
      svg.classList.add('dep-picked');
      svg.querySelectorAll('.dep-node').forEach((g) => {
        const m = thingOf(body, g.dataset.c != null ? 'c' + g.dataset.c : g.dataset.e != null ? 'e' + g.dataset.e : g.dataset.n);
        g.classList.toggle('dep-sel', m === sel);
        g.classList.toggle('dep-up', U.has(m));
        g.classList.toggle('dep-down', D.has(m));
      });
      svg.querySelectorAll('.dep-edge').forEach((p) => {
        const a = thingOf(body, p.dataset.from);
        const b = thingOf(body, p.dataset.to);
        const on = direct
          ? (a === sel && D.has(b)) || (b === sel && U.has(a))
          : ((U.has(a) || a === sel) && (U.has(b) || b === sel)) || ((D.has(a) || a === sel) && (D.has(b) || b === sel));
        p.classList.toggle('dep-lit', on);
      });
      // a ring around the picked one, so it stands out without its colour
      const old = svg.querySelector('.dep-sel-ring');
      if (old) old.remove();
      const box = svg.querySelector(sel.cite ? `.dep-node[data-c="${sel.order}"] rect` : sel.eq ? `.dep-node[data-e="${sel.order}"] rect` : `.dep-node[data-n="${sel.order}"] rect`);
      if (box) {
        const ring = document_.createElementNS('http://www.w3.org/2000/svg', 'rect');
        ring.setAttribute('class', 'dep-sel-ring');
        ring.setAttribute('aria-hidden', 'true');
        const num = (k) => Number(box.getAttribute(k));
        ring.setAttribute('x', String(num('x') - 3.5));
        ring.setAttribute('y', String(num('y') - 3.5));
        ring.setAttribute('width', String(num('width') + 7));
        ring.setAttribute('height', String(num('height') + 7));
        ring.setAttribute('rx', String(num('rx') + 3));
        const g = box.parentNode; // beside the node, not in it: a node's first rect is its box
        g.parentNode.insertBefore(ring, g);
      }
      const node = svg.querySelector(sel.cite ? `.dep-node[data-c="${sel.order}"] rect` : sel.eq ? `.dep-node[data-e="${sel.order}"] rect` : `.dep-node[data-n="${sel.order}"] rect`);
      const wrap = body.querySelector('.dep-wrap');
      if (node && wrap) {
        // bring the node into the map's own scroll box, without scrolling anything else
        const r = node.getBoundingClientRect();
        const w = wrap.getBoundingClientRect();
        if (r.left < w.left || r.right > w.right) wrap.scrollLeft += r.left - w.left - (w.width - r.width) / 2;
        if (r.top < w.top || r.bottom > w.bottom) wrap.scrollTop += r.top - w.top - (w.height - r.height) / 2;
      }
    }

    /** What kind of link: in a proof, in a statement, suggested by the wording, or the reader's own. */
    function linkTag(e) {
      if (!e) return '';
      if (e.mine) return ' <span class="dep-tag dep-tag-mine" title="A link you drew">Your link</span>';
      if (e.guessed) return ` <span class="dep-tag dep-tag-guess" title="${esc(`Suggested: there is no link in the text, only the words “${e.why}”`)}">Suggested</span>`;
      if (e.proof) return ' <span class="dep-tag dep-tag-proof" title="Referred to in a proof">in proof</span>';
      return ' <span class="dep-tag dep-tag-stmt" title="Named in the statement, not in a proof">in statement</span>';
    }

    /**
     * "Uses (3)": a result's direct links of one side, as a list to pick from (each
     * with what kind of link it is), folded on phones. key: 'uses' | 'usedBy'.
     */
    function linkListHtml(view, key, label, set, edgeOf, unlinkKey) {
      const items = Array.from(set).sort((a, b) => a.order - b.order);
      if (!items.length) return `<p class="dep-list dep-list-empty"><span class="insight-usedby-k">${label} (0)</span> <span class="insight-muted">${key === 'uses' ? 'refers to no other result' : 'no result refers to it'}</span></p>`;
      const open = view.listOpen && Object.hasOwn(view.listOpen, key) ? view.listOpen[key] : !compactDetail();
      const rows = items.map((m) => {
        const e = edgeOf(m);
        const un = unlinkKey ? ` <button type="button" class="dep-unlink" data-unlink="${esc(unlinkKey(m))}" aria-label="${esc('Take away the link with ' + m.name)}" title="Take this link away">×</button>` : '';
        return `<li><button type="button" class="dep-li${e && e.guessed ? ' dep-l-guess' : ''}" data-pick="${m.order}">${esc(m.name)}${m.note ? ` <span class="insight-muted">${esc(m.note)}</span>` : ''}</button>${linkTag(e)}${un}</li>`;
      }).join('');
      return `<details class="dep-list" data-list="${key}"${open ? ' open' : ''}><summary><span class="insight-usedby-k">${label}</span> <span class="dep-count">(${items.length})</span></summary><ul>${rows}</ul></details>`;
    }
    // On a phone the detail is a small sheet: its lists start folded
    const compactDetail = () => {
      const w = doc.defaultView || window;
      return !!(w.matchMedia && w.matchMedia('(max-width: 760px)').matches);
    };

    /** "Lemma 2.1 (guessed)": a list of results to pick, each with how it is linked. */
    function pickList(set, edgeOf, unlinkKey) {
      if (!set.size) return '<span class="insight-muted">nothing</span>';
      return Array.from(set).sort((a, b) => a.order - b.order).map((m) => {
        const e = edgeOf && edgeOf(m);
        let tag = '';
        if (unlinkKey) tag += ` <button type="button" class="dep-unlink" data-unlink="${esc(unlinkKey(m))}" aria-label="${esc('Take away the link with ' + m.name)}" title="Take this link away">×</button>`;
        if (e && e.mine) tag = ' <span class="dep-tag dep-tag-mine" title="A link you drew">yours</span>' + tag;
        else if (e && e.guessed) tag = ` <span class="dep-tag dep-tag-guess" title="${esc(`No link in the text: guessed from “${e.why}”`)}">guessed</span>` + tag;
        else if (e && !e.proof) tag = ' <span class="dep-tag" title="Named in the statement, not in a proof">statement</span>' + tag;
        return `<a href="#" data-pick="${m.order}"${e && e.guessed ? ' class="dep-l-guess"' : ''}>${esc(m.name)}</a>${tag}`;
      }).join(', ');
    }

    /**
     * Light up result k on a map and what it rests on and what rests on it, or,
     * with dir ('uses' | 'usedBy', from "What does this use?"), only that side.
     */
    function select(view, k, dir, scope) {
      const body = view.body;
      const nodes = body._nodes;
      const n = nodes && nodes[k];
      if (!n || !view.lay) return;
      if (view.lay.foldedInto.has(n)) {
        // folded into a bigger result: unfold it there first
        view.expanded.add(view.lay.foldedInto.get(n).id);
        view.selected = k;
        view.selectedCite = null;
        fillDeps(view);
        return;
      }
      view.selected = k;
      view.selectedCite = null;
      view.selectedEq = null;
      view.synced = !!dir;
      // picked on the map: its own links only; with "What does this use?" on, the whole chain on that side
      const up = dir === 'usedBy' ? new Set() : dir ? closure(n, 'uses', scope && scope.expand) : new Set(n.uses);
      const down = dir === 'uses' ? new Set() : dir ? closure(n, 'usedBy', scope && scope.expand) : new Set(n.usedBy);
      // the works cited by what it rests on (by it alone, when picked)
      const cited = new Set();
      if (dir !== 'usedBy') for (const m of dir ? [n, ...up] : [n]) for (const c of m.cites.keys()) cited.add(c);
      if (scope) for (const c of cited) if (!scope.keep.has(c.el)) cited.delete(c);
      const svg = body.querySelector('.dep-map');
      if (!svg) return;
      svg.classList.toggle('dep-synced', !!dir);
      lightMap(view, n, new Set([...up, ...cited]), down, !dir);
      const detail = body.querySelector('.dep-detail');
      const lit = focusState && focusState.id === n.id;
      const folded = view.lay.shownFold.get(n);
      const cites = Array.from(n.cites.keys()).sort((a, b) => a.order - b.order);
      const editing = view.linkEdit && !locked;
      const unlink = (keyOf) => (editing ? keyOf : null);
      // links taken away: where they went, and what uses n that lost its link to it
      const lost = [];
      if (editing) {
        for (const dep of n.removed || []) lost.push([dep, dep.key + ' > ' + n.key]);
        for (const m of getGraph().nodes) if ((m.removed || []).includes(n)) lost.push([m, n.key + ' > ' + m.key]);
      }
      const removedHtml = lost.length
        ? `<p><span class="insight-usedby-k">Taken away</span> ${lost.map(([m, k]) => `${esc(m.name)} <button type="button" class="dep-relink" data-relink="${esc(k)}" title="Bring this link of the paper back">Restore</button>`).join(', ')}</p>`
        : '';
      const sec = n.section ? (n.section.num ? `§${n.section.num} ` : '') + n.section.title : '';
      detail.innerHTML =
        detailHead(n.name, n.note, sec, n) +
        linkListHtml(view, 'uses', 'Uses', n.uses, (m) => n.edges.get(m), unlink((m) => m.key + ' > ' + n.key)) +
        linkListHtml(view, 'usedBy', 'Used in', n.usedBy, (m) => m.edges.get(n), unlink((m) => n.key + ' > ' + m.key)) +
        (lit
          ? '<p class="dep-chain"><span class="insight-muted">Its whole chain is shown in the text.</span> <a href="#" class="dep-unfocus" title="Show the whole page again">Done</a></p>'
          : (feats.uses && picker() ? '<p class="dep-chain"><a href="#" class="dep-focus" title="Show only it and everything it rests on, directly or not, in the text (your own pins stay as they are)">What does this use?</a> <span class="insight-muted">the whole chain, in the text</span></p>' : '')) +
        removedHtml +
        notUnderstood(n, closure(n, 'uses')) +
        (cites.length ? `<p><span class="insight-usedby-k">Cites</span> ${cites.map((c) => (c.el ? `<a href="#" data-cite="${c.order}">${esc(`${c.label} ${c.who}`.trim())}</a>` : `<span>${esc(c.label)}</span>`)).join(', ')}</p>` : '') +
        (folded ? `<p><span class="insight-usedby-k">Folded in</span> ${pickList(new Set(folded))} <a href="#" data-fold="${esc(n.id)}">Show them</a></p>` : '') +
        editRowHtml(view, n);
      finishDetail(view, detail, n.el);
      detail.querySelectorAll('a[data-cite]').forEach((a) => {
        a.dataset.go = '';
        a._target = body._cites[Number(a.dataset.cite)].el;
      });
      const fb = detail.querySelector('.dep-focus');
      if (fb) fb.addEventListener('click', (e) => {
        e.preventDefault();
        view.leave();
        focus(n.el, 'uses', true);
      });
    }

    /**
     * The top of a picked thing's detail, kept in view while its lists scroll:
     * its name and title, its section, and Read result and Pin.
     */
    function detailHead(name, note, sec, x) {
      const d = pinMap().get(x.key) || '';
      const pin = d
        ? `<button type="button" class="dep-pin-one" data-mpin="" aria-pressed="true" title="${esc(d === 'self' ? 'Pinned. Press to unpin it' : 'Pinned with ' + ({ uses: 'what it uses', usedBy: 'what uses it', both: 'what it uses and what uses it' })[d] + '. Press to unpin it')}">${PIN_ICON}Pinned</button>`
        : `<button type="button" class="dep-pin-one" data-mpin="self" aria-pressed="false" title="Pin just this (to your pins, with a note and a set if you like)">${PIN_ICON}Pin</button>`;
      return '<div class="dep-detail-head">' +
        `<div class="dep-detail-title" tabindex="-1"><strong>${esc(name)}</strong>${note ? ` <span class="dep-detail-note">${esc(note)}</span>` : ''}</div>` +
        (sec ? `<div class="dep-detail-sec">${esc(sec)}</div>` : '') +
        `<div class="dep-actions"><button type="button" class="dep-read" data-read title="Open it in the paper; Back returns to this map">Read result</button>${pin}</div></div>`;
    }

    /** Wire Read result in a detail just drawn (or hide it when there is nothing to go to). */
    function finishDetail(view, detail, el) {
      if (el && getGraph().byEl.has(el) && opts.canAddNote?.()) {
        const button = document_.createElement('button');
        button.type = 'button';
        button.dataset.mapNote = '';
        button.textContent = 'Add note';
        button._target = el;
        detail.querySelector('.dep-actions')?.insertBefore(button, detail.querySelector('[data-mpin]'));
      }
      detail.classList.add('dep-detail-on');
      const read = detail.querySelector('[data-read]');
      if (!read) return;
      if (el && doc.contains(el)) read._target = el;
      else read.remove();
    }

    /** "Not yet understood": what a result rests on that the reader has not marked understood. */
    function notUnderstood(n, up) {
      if (!statusOf(n) || !up.size) return '';
      const rest = new Set(Array.from(up).filter((m) => !m.cite && (statusOf(m) || {}).s !== 'understood'));
      if (!rest.size) return '<p class="rp-detail"><span class="insight-usedby-k">Reading</span> everything it rests on is marked understood</p>';
      return `<p class="rp-detail"><span class="insight-usedby-k">Not yet understood</span> ${rest.size} of the ${up.size} result${up.size === 1 ? '' : 's'} it rests on: ${pickList(rest)}</p>`;
    }

    /** Light up a cited work on a map, and the results that rest on it. */
    function selectCite(view, k) {
      const body = view.body;
      const c = body._cites && body._cites[k];
      if (!c || !view.lay || !body.querySelector(`.dep-node[data-c="${k}"]`)) return;
      view.selected = null;
      view.selectedCite = k;
      view.selectedEq = null;
      view.synced = false;
      const down = new Set();
      for (const u of c.usedBy) {
        down.add(u);
        for (const m of closure(u, 'usedBy')) down.add(m);
      }
      body.querySelector('.dep-map').classList.remove('dep-synced');
      lightMap(view, c, new Set(), down);
      const direct = new Set(c.usedBy);
      const rest = new Set(Array.from(down).filter((m) => !direct.has(m)));
      const detail = body.querySelector('.dep-detail');
      detail.innerHTML =
        detailHead(`${c.label} ${c.who}`.trim(), '', c.el ? 'Cited work' : 'Cited work, not in the bibliography on this page', c) +
        linkListHtml(view, 'usedBy', 'Cited in', direct, (m) => ({ proof: !!(m.cites.get(c) || {}).proof })) +
        (rest.size ? `<p><span class="insight-usedby-k">Indirectly</span> ${pickList(rest)}</p>` : '') + editRowHtml(view, c);
      finishDetail(view, detail, c.el);
    }

    /** Ctrl+Z (undo), Ctrl+Shift+Z or Ctrl+Y (redo) on a map. True if it did something. */
    function mapUndoKey(e) {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || typing(e.target)) return false;
      const k = e.key.toLowerCase();
      let done = false;
      if (k === 'z' && !e.shiftKey) done = undo();
      else if ((k === 'z' && e.shiftKey) || k === 'y') done = redo();
      if (done) e.preventDefault();
      return done;
    }

    /** Clicks on the map's editing controls (pins, hiding, links, saved maps). True if handled. */
    function mapClick(view, e) {
      const t = e.target.closest('[data-mpin], [data-mhide], [data-link], [data-link-cancel], [data-link-edit], [data-unlink], [data-relink], ' +
        '[data-show-pinned], [data-save-view], [data-save-ok], [data-save-cancel], [data-unpin-all], [data-view], [data-view-working], [data-view-del], [data-reset-layout], ' +
        '[data-undo], [data-redo], [data-reset-map], [data-reset-yes], [data-reset-no], [data-view-update], [data-view-revert], [data-mset], [data-open-pins]');
      if (!t) return false;
      e.preventDefault();
      const cur = () => {
        if (view.selected != null) return view.body._nodes[view.selected];
        if (view.selectedCite != null) return view.body._cites[view.selectedCite];
        if (view.selectedEq != null) return (view.body._eqs || []).find((q) => q.key === view.selectedEq) || { key: view.selectedEq, eq: true };
        return null;
      };
      const x = cur();
      const d = t.dataset;
      if (d.mpin != null) { if (x) setPin(x.key, d.mpin); }
      else if (d.mset != null) { if (x) pinAsSet(x.key, d.mset); }
      else if (d.mhide != null) { if (x) setHidden(x.key, d.mhide === '1'); }
      else if (d.link != null) {
        if (x && !locked) { view.linking = { key: x.key, dir: d.link }; view.linkEdit = false; fillDeps(view); }
      } else if (d.linkCancel != null) { view.linking = null; fillDeps(view); }
      else if (d.linkEdit != null) { view.linkEdit = !view.linkEdit; fillDeps(view); }
      else if (d.unlink != null) { const [a, b] = d.unlink.split(' > '); removeLink(a, b); }
      else if (d.relink != null) { const [a, b] = d.relink.split(' > '); restoreLink(a, b); }
      else if (d.showPinned != null) { if (opts.showPinned) { view.leave(); opts.showPinned(); } }
      else if (d.saveView != null) { view.naming = true; fillDeps(view); }
      else if (d.saveCancel != null) { view.naming = false; fillDeps(view); }
      else if (d.saveOk != null) {
        const inp = view.body.querySelector('.dep-view-name');
        if (inp && saveView(inp.value)) view.naming = false;
        else if (inp) inp.focus();
      } else if (d.unpinAll != null) unpinAll();
      else if (d.view != null) loadView(d.view);
      else if (d.viewWorking != null) loadView(null);
      else if (d.viewDel != null) deleteView(d.viewDel);
      else if (d.resetLayout != null) resetLayout();
      else if (d.undo != null) undo();
      else if (d.redo != null) redo();
      else if (d.resetMap != null) { view.confirmReset = true; fillDeps(view); const y = view.body.querySelector('[data-reset-yes]'); if (y) y.focus(); }
      else if (d.resetNo != null) { view.confirmReset = false; fillDeps(view); }
      else if (d.resetYes != null) { view.confirmReset = false; resetMap(); }
      else if (d.viewUpdate != null) saveView(d.viewUpdate);
      else if (d.viewRevert != null && activeSet()) loadView(activeView, true);
      else if (d.openPins != null) { if (view.onPins) view.onPins(); }
      return true;
    }

    /** Light up a pinned equation on a map, and the results that refer to it. */
    function selectEq(view, k) {
      const body = view.body;
      const q = body._eqs && body._eqs[k];
      if (!q || !view.lay || !body.querySelector(`.dep-node[data-e="${k}"]`)) return;
      view.selected = null;
      view.selectedCite = null;
      view.selectedEq = q.key;
      view.synced = false;
      body.querySelector('.dep-map').classList.remove('dep-synced');
      const down = new Set();
      for (const u of q.usedBy) { down.add(u); for (const m of closure(u, 'usedBy')) down.add(m); }
      lightMap(view, q, new Set(), down);
      const detail = body.querySelector('.dep-detail');
      detail.innerHTML =
        detailHead('Equation ' + q.name, '', 'Pinned equation', q) +
        linkListHtml(view, 'usedBy', 'Referred to in', q.usedBy, () => ({ proof: true })) +
        editRowHtml(view, q);
      finishDetail(view, detail, q.el);
    }

    const NOTHING_PICKED = 'Pick a result to see what it uses and where it is used.';
    /** A map with nothing picked. */
    function clearPick(view, note) {
      const body = view.body;
      view.selected = null;
      view.selectedCite = null;
      view.selectedEq = null;
      view.synced = false;
      const svg = body.querySelector('.dep-map');
      if (svg) {
        svg.classList.remove('dep-picked', 'dep-synced');
        svg.querySelectorAll('.dep-sel, .dep-up, .dep-down, .dep-lit').forEach((x) => x.classList.remove('dep-sel', 'dep-up', 'dep-down', 'dep-lit'));
        svg.querySelectorAll('.dep-sel-ring').forEach((x) => x.remove());
      }
      const detail = body.querySelector('.dep-detail');
      if (detail) { detail.classList.remove('dep-detail-on'); detail.innerHTML = `<p class="insight-muted">${note || NOTHING_PICKED}</p>`; }
    }

    /**
     * Keep a map in step with "What does this use?": light up the focused result
     * and the same side of it as the text. True when the map now shows the focus.
     */
    function syncMap(view) {
      const nodes = view.body._nodes;
      if (!nodes || !view.body.querySelector('.dep-map')) return false;
      if (!focusState) {
        if (view.synced) clearPick(view);
        return false;
      }
      if (focusState.set) return lightSet(view);
      const n = nodes.find((m) => m.id === focusState.id);
      const drawn = n && view.lay && view.lay.drawnOf(n);
      if (n && drawn !== n) {
        // folded into a bigger result: unfold it, then light it up
        view.expanded.add(drawn.id);
        fillDeps(view);
        return true;
      }
      if (n && view.body.querySelector(`.dep-node[data-n="${n.order}"]`)) {
        const scope = focusState.view.partial ? focusState.view.dependencies() : null;
        select(view, n.order, focusState.dir, scope);
      }
      else clearPick(view, `${esc(focusState.name)} is shown in the text, but it is not on the map: it refers to no other result, and none refers to it.`);
      view.synced = true;
      return true;
    }

    /** A search by use on a map: its results lit, what was searched for picked. */
    function lightSet(view) {
      const body = view.body;
      const svg = body.querySelector('.dep-map');
      if (!svg || !view.lay) return false;
      const g = getGraph();
      const on = new Set(focusState.stops.map((el) => g.byEl.get(el)).filter(Boolean).map((m) => view.lay.drawnOf(m)));
      const sel = new Set(focusState.set.inc.map((k) => g.byKey.get(k)).filter(Boolean).map((m) => view.lay.drawnOf(m)));
      svg.classList.add('dep-picked', 'dep-synced');
      svg.querySelectorAll('.dep-node').forEach((node) => {
        const m = node.dataset.n != null ? body._nodes[Number(node.dataset.n)] : null;
        node.classList.toggle('dep-sel', !!m && sel.has(m));
        node.classList.toggle('dep-down', !!m && on.has(m));
        node.classList.remove('dep-up');
      });
      svg.querySelectorAll('.dep-edge').forEach((p) => p.classList.remove('dep-lit'));
      const detail = body.querySelector('.dep-detail');
      if (detail) {
        detail.innerHTML = `<p><strong>${focusState.stops.length || 'No'} result${focusState.stops.length === 1 ? '' : 's'}</strong> ${esc(focusState.text)} ` +
          '<span class="insight-muted">shown in the text</span> <a href="#" class="dep-unfocus" title="Show the whole page again">Done</a></p>';
      }
      view.synced = true;
      return true;
    }

    function syncMaps() {
      for (const v of views) if (v.tab === 'deps' && v.isShown()) syncMap(v);
    }

    function setHover(on, fromUi) {
      hoverOn = !!on;
      if (!hoverOn) hidePop();
      document_.querySelectorAll('.insight-hover input').forEach((b) => { b.checked = hoverOn; });
      if (fromUi && opts.onHoverChange) opts.onHoverChange(hoverOn);
    }

    // --- the large map dialog (M opens and closes it) ------------------------

    // The large dialog, for a map too big for the side panel.
    let dialog = null;
    let dialogView = null;

    function build() {
      dialog = document_.createElement('dialog');
      dialog.className = 'insight-dialog';
      dialog.setAttribute('aria-label', 'Notation and dependencies');
      dialog.innerHTML =
        '<div class="insight-head">' +
        '<div class="insight-tabs" role="tablist">' +
        '<button type="button" role="tab" data-tab="deps">Map</button>' +
        '<button type="button" role="tab" data-tab="notation">Notation</button>' +
        '</div>' +
        hoverBox() +
        '<button type="button" class="insight-close" aria-label="Close">×</button>' +
        '</div><div class="insight-body"></div>';
      document_.body.appendChild(dialog);
      const dismiss = () => {
        const back = dialogView.sourceBack;
        dialogView.sourceBack = null;
        dialog.close();
        back?.();
      };
      dialog.querySelector('.insight-close').addEventListener('click', dismiss);
      dialog.addEventListener('cancel', (e) => { e.preventDefault(); dismiss(); });
      dialog.addEventListener('close', () => { if (popView === dialogView) hidePop(); });
      dialog.addEventListener('click', (e) => {
        if (e.target === dialog) dismiss(); // a click on the backdrop
      });
      dialog.querySelector('.insight-tabs').addEventListener('click', (e) => {
        const b = e.target.closest('button[data-tab]');
        if (b) { dialogView.tab = b.dataset.tab; fillDialog(); }
      });
      dialog.querySelector('.insight-head').addEventListener('change', (e) => {
        if (e.target.matches('.insight-hover input')) setHover(e.target.checked, true);
      });
      dialogView = { body: dialog.querySelector('.insight-body'), tab: 'notation', selected: null, side: false, zoomable: true, leave: () => { dialogView.sourceBack = null; dialog.close(); }, isShown: () => dialog.open };
      wire(dialogView);
      // In the larger map, + − 0 (with Ctrl/Cmd or without) and F zoom the map, not
      // the page. Listened for on the document: focus falls back to the body when
      // an option redraws the map.
      document_.addEventListener('keydown', (e) => {
        if (!dialog.open || e.altKey || typing(e.target)) return;
        if (dialogView.tab === 'deps' && !dialogView.body.contains(e.target) && mapUndoKey(e)) return;
        const key = e.key;
        let dir = null;
        if (key === '+' || key === '=') dir = 1;
        else if (key === '-' || key === '_') dir = -1;
        else if (key === '0') dir = 0;
        else if ((key === 'f' || key === 'F') && !e.ctrlKey && !e.metaKey) dir = 'fit';
        if (dir === null || !zoomStep(dialogView, dir)) return;
        e.preventDefault();
        e.stopPropagation();
      });
    }

    function fillDialog() {
      dialog.querySelectorAll('.insight-tabs button').forEach((b) => { b.hidden = !tabOn(b.dataset.tab); });
      dialog.classList.toggle('insight-dialog-map', dialogView.tab === 'deps');
      dialog.querySelectorAll('.insight-tabs button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === dialogView.tab)));
      fill(dialogView);
      dialog.dataset.ms = dialogView.body.dataset.ms;
    }

    const tabOn = (t) => (t === 'deps' ? feats.map : feats.notation);
    function open(which, selected) {
      const tab = which || (dialogView && dialogView.tab) || 'notation';
      if (!tabOn(tab)) {
        const other = tab === 'deps' ? 'notation' : 'deps';
        if (!tabOn(other)) return;
        which = other;
      }
      if (!dialog) build();
      if (which) dialogView.tab = which;
      dialogView.sourceBack = null;
      if (selected != null) dialogView.selected = selected;
      fillDialog();
      if (!dialog.open) dialog.showModal();
    }

    // M (outside text fields) opens the larger map, and closes it again.
    const typing = (t) => !!t && (t.isContentEditable || /^(TEXTAREA|SELECT)$/.test(t.tagName) ||
      (t.tagName === 'INPUT' && !/^(checkbox|radio|button|submit|reset|range|color|file|image)$/i.test(t.type)));
    function toggleMap() {
      if (!feats.map) return;
      if (dialog && dialog.open && dialogView.tab === 'deps') { dialog.querySelector('.insight-close').click(); return; }
      let selected = null;
      for (const v of views) if (v !== dialogView && v.tab === 'deps' && v.isShown() && v.selected != null) selected = v.selected;
      open('deps', selected);
    }
    if (opts.mapKey !== false) {
      document_.addEventListener('keydown', (e) => {
        if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.repeat || (e.key !== 'm' && e.key !== 'M')) return;
        if (typing(e.target)) return;
        const other = document_.querySelector('dialog[open]');
        if (other && other !== dialog) return;
        e.preventDefault();
        toggleMap();
      });
    }

    /**
     * Draw the notation index or the map into an element of the page, such as a
     * tab of the side panel. Returns { show(tab), refresh(), hide() }.
     */
    function mount(body, mopts) {
      mopts = mopts || {};
      body.classList.add('insight-view', 'insight-side');
      const view = {
        body, tab: 'notation', selected: null, side: true, shown: false,
        leave: mopts.onJump || (() => {}),
        onPins: mopts.onPins || null, // the side panel's Pins tab, which holds the pin sets
        isShown: () => view.shown,
        // Back after "Read result": show this map again (the host opens the panel)
        reopen: mopts.onReturn || null,
        scroller: mopts.scroller || null, // what scrolls the map and its detail, to put it back
      };
      wire(view);
      return {
        show(tab) {
          view.tab = tab === 'deps' ? 'deps' : 'notation';
          view.shown = true;
          fill(view);
        },
        hide() { view.shown = false; },
        refresh() { if (view.shown) fill(view); },
      };
    }


    // --- "What does this use?": a temporary pin set in Read pinned items ----------------

    // Each result gets a small button by its heading (added when the pointer
    // first comes near it, never while rendering). Pressing it shows only the
    // result, its proof, the results it rests on (directly or not) and the
    // equations it refers to, in Read pinned items (src/pick.js, the host's
    // picker), as a temporary pin set: the reader's own pins stay as they are,
    // and Done throws the set away unless they keep it (Keep: save it as a pin
    // set, or add it to their pins). The bar steps through the results and
    // switches to "what uses it". A search by use shows what it finds the same way.
    let focusState = null; // { id, key, dir, name, stops: [el], set, text, btn, view }
    let opening = false; // a view is being put up: the picker's onStart must not take it down

    /** The host's picker (src/pick.js), or null. */
    const picker = () => {
      const p = typeof opts.picker === 'function' ? opts.picker() : opts.picker;
      return p && p.showTemp ? p : null;
    };

    const USES_ICON =
      '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="4" cy="4" r="2" fill="none" stroke="currentColor" stroke-width="1.4"/>' +
      '<circle cx="12" cy="4" r="2" fill="none" stroke="currentColor" stroke-width="1.4"/><circle cx="8" cy="12.5" r="2.2" fill="currentColor"/>' +
      '<path d="M5.1 5.6 7 10.4M10.9 5.6 9 10.4" stroke="currentColor" stroke-width="1.4" fill="none"/></svg>';

    function headOf(el) {
      for (const h of el.querySelectorAll('.thm-head')) if (h.closest('.theorem') === el) return h;
      return null;
    }

    function addUsesButton(el) {
      if (!feats.uses || el._usesBtn || !el.id || el.closest(INSIDE_POPOVER) || !picker()) return;
      const head = headOf(el);
      if (!head) return;
      const b = document_.createElement('button');
      b.type = 'button';
      b.className = 'uses-btn';
      b.title = 'What does this use? Show only it and what it rests on (your own pins stay as they are)';
      b.setAttribute('aria-label', 'What does this use?');
      b.setAttribute('aria-pressed', String(!!(focusState && focusState.id === el.id)));
      b.innerHTML = USES_ICON;
      b.addEventListener('mousedown', (e) => e.stopPropagation());
      b.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (focusState && focusState.id === el.id) unfocus();
        else focus(el, 'uses');
      });
      head.after(b);
      el._usesBtn = b;
    }
    doc.addEventListener('mouseover', (e) => {
      const t = e.target.closest && e.target.closest('.theorem[id]');
      if (t && doc.contains(t)) addUsesButton(t);
    });
    doc.addEventListener('focusin', (e) => {
      const t = e.target.closest && e.target.closest('.theorem[id]');
      if (t) addUsesButton(t);
    });

    /** The block an equation, figure or item reference lights up. */
    const blockOf = (t) => t.closest('.math-display, figure, table, .theorem, .proof, li, p') || t;

    /**
     * Add to keep (element → class) the blocks refs point to (equations, figures,
     * cited works), as 'pick-ref': not those inside a proof (the proof shows them,
     * folded or open) or inside something kept already.
     */
    function addRefBlocks(keep, refs) {
      for (const r of refs) {
        const b = blockOf(r);
        if (!doc.contains(b) || keep.has(b) || b.closest('.proof')) continue;
        if (Array.from(keep.keys()).some((k) => k.contains(b) || b.contains(k))) continue;
        keep.set(b, 'pick-ref');
      }
    }

    /**
     * What "What does this use?" shows for a result (by key, or its element):
     * { el, n, keep: Map(element → class), stops: [el], count, counts, guessed },
     * or null when it is not here. dir: 'uses', 'usedBy' or 'both'.
     */
    function usesView(key, dir, elHint, expanded) {
      const el = (key && elOfKey(key)) || elHint;
      if (!el || !doc.contains(el)) return null;
      const g = getGraph();
      const n = g.byEl.get(el) || { el, name: thmName(el), proofs: [], refs: { statement: new Set(), proof: new Set() }, uses: new Set(), usedBy: new Set(), edges: new Map(), cites: new Map() };
      const expand = expanded ? (m) => expanded.has(m.key) : null;
      const up = dir === 'usedBy' ? new Set() : closure(n, 'uses', expand);
      const down = dir === 'uses' ? new Set() : closure(n, 'usedBy', expand);
      const others = Array.from(new Set([...up, ...down])).sort((a, b) => a.order - b.order);
      // reached only through a link guessed from the wording ("the previous lemma")
      const sure = explicitClosure(n, dir, expand);
      const guessed = others.filter((m) => !sure.has(m));
      const keep = new Map();
      keep.set(el, 'pick-sel');
      for (const m of others) if (m.el && doc.contains(m.el) && !keep.has(m.el)) keep.set(m.el, sure.has(m) ? '' : 'pick-guess');
      if (dir !== 'usedBy') {
        const refs = new Set();
        const addRefs = (m, proof) => {
          for (const r of m.refs.statement) refs.add(r);
          if (proof) for (const r of m.refs.proof) refs.add(r);
          for (const [c, e] of m.cites) if ((proof || e.statement) && c.el) refs.add(c.el);
        };
        addRefs(n, true);
        for (const m of others) if (!expand || expand(m)) addRefs(m, !!expand);
        if (expand) {
          for (const r of refs) {
            const target = g.byEl.get(blockOf(r));
            if (target && !target.cite) refs.delete(r);
          }
        }
        addRefBlocks(keep, refs);
      }
      const counts = dir === 'both' ? { up: up.size, down: down.size } : null;
      const branches = !expand ? [] : others.filter((m) => keep.has(m.el) && (
        expand(m) ||
        (up.has(m) && Array.from(m.uses).some((x) => x !== n)) ||
        (down.has(m) && Array.from(m.usedBy).some((x) => x !== n)) ||
        (dir !== 'usedBy' && [...m.refs.statement, ...m.refs.proof, ...Array.from(m.cites.keys(), (c) => c.el)].some((r) => r && !g.byEl.get(blockOf(r)) && !keep.has(blockOf(r))))
      )).map((m) => ({ el: m.el, key: m.key, name: m.name, expanded: expand(m) }));
      return { el, n, keep, expand, branches, stops: [el].concat(others.filter((m) => keep.has(m.el)).map((m) => m.el)), count: others.length, counts, guessed: guessed.length };
    }

    const results = (k) => `${k} result${k > 1 ? 's' : ''}`;

    /** Leave the view: forget it (the picker has taken it down, or is about to). */
    function clearFocus() {
      if (!focusState) return;
      if (focusState.btn) focusState.btn.setAttribute('aria-pressed', 'false');
      focusState = null;
      syncMaps();
    }

    /** Put a temporary set up in the picker; then it is what focusState describes. */
    function putUp(view, state) {
      const p = picker();
      if (!p) return false;
      hidePop();
      view.onEnd = () => { if (focusState && focusState.view === view) clearFocus(); };
      opening = true;
      let ok = false;
      try { ok = p.showTemp(view); } finally { opening = false; }
      if (!ok) return false;
      if (focusState && focusState.view !== view) clearFocus();
      focusState = Object.assign(state, { view });
      if (focusState.btn) focusState.btn.setAttribute('aria-pressed', 'true');
      syncMaps();
      return true;
    }

    /**
     * Show only what el uses (dir 'uses'), what uses it ('usedBy'), or both
     * ('both'), as a temporary pin set in Read pinned items. at: one of those
     * results to start at instead of el. (scroll and collapse are kept for the
     * callers of the old mode: the view always goes to it, and hides the rest.)
     */
    function focus(el, dir, scroll, collapse, at, depth) {
      if (!el || !doc.contains(el) || !picker()) return false;
      const key = keyOfEl(el);
      const expanded = new Set();
      const partial = depth ? depth === 'direct' : directDependencies;
      const first = usesView(key, dir, el, partial ? expanded : null);
      if (!first) return false;
      const name = first.n.name || thmName(el);
      const sel = first.n;
      // what the view shows is worked out again from the paper each time it is drawn
      // (after an edit in VS Code the page is new), from the key
      const current = () => usesView(key, dir, el, view.partial ? expanded : null) || { keep: new Map(), branches: [], stops: [], count: 0, guessed: 0, counts: null };
      let last = first;
      const redraw = () => {
        focusState.dir = dir;
        focusState.stops = current().stops;
        view.title = `${name}${WITH[dir] || ''}`;
        view.note = '';
        picker().refresh(true);
        syncMaps();
      };
      const view = {
        title: `${name}${WITH[dir] || ''}`,
        at: at && first.stops.includes(at) ? at : first.el,
        items: () => { last = current(); return Array.from(last.keep.keys()); },
        stops: () => last.stops,
        marks: () => Array.from(last.keep).filter(([, c]) => c),
        dependencies: current,
        branches: () => last.branches,
        partial,
        open: () => (sel.proofs || []).filter((p) => doc.contains(p)),
        label: (shown) => {
          const f = last;
          if (view.edited) return `<strong>${esc(name)}</strong>${WITH[dir] || ''}, changed: ${shown} shown`;
          const what = dir === 'uses'
            ? (f.count ? `uses ${results(f.count)}` : 'uses no other numbered result')
            : dir === 'usedBy'
              ? (f.count ? `is used in ${results(f.count)}` : 'is not used in any numbered result')
              : (f.count
                ? `uses ${f.counts.up ? results(f.counts.up) : 'none'}, is used in ${f.counts.down ? results(f.counts.down) : 'none'}`
                : 'neither uses nor is used in any numbered result');
          const guess = f.guessed ? ` <span class="uses-guessed" title="Named in the text without a link (“the previous lemma”, “Lemma 2.3”), so TeXglass guessed which result is meant. These have a dashed outline.">(${f.guessed} guessed)</span>` : '';
          return `<strong>${esc(name)}</strong> ${what}${guess}`;
        },
        controls: () =>
          `<span class="uses-dir" role="group" aria-label="Direction"><button type="button" data-act="dir" data-dir="uses" aria-pressed="${dir === 'uses'}" title="What it uses">Uses</button>` +
          `<button type="button" data-act="dir" data-dir="usedBy" aria-pressed="${dir === 'usedBy'}" title="What uses it">Used in</button>` +
          `<button type="button" data-act="dir" data-dir="both" aria-pressed="${dir === 'both'}" title="What it uses and what uses it">Both</button></span>` +
          `<span class="uses-dir" role="group" aria-label="Dependency depth"><button type="button" data-act="depth" data-depth="direct" aria-pressed="${view.partial}">Direct</button>` +
          `<button type="button" data-act="depth" data-depth="all" aria-pressed="${!view.partial}">All levels</button></span>`,
        act: (name_, b) => {
          if (name_ === 'dir' && b.dataset.dir !== dir) {
            dir = b.dataset.dir;
            expanded.clear();
          } else if (name_ === 'depth' && (b.dataset.depth === 'direct') !== view.partial) {
            view.partial = b.dataset.depth === 'direct';
            directDependencies = view.partial;
          } else return;
          redraw();
          document_.querySelector(`.pick-bar [data-${name_}="${b.dataset[name_]}"]`)?.focus({ preventScroll: true });
        },
        expand(branch) {
          if (expanded.has(branch)) expanded.delete(branch);
          else expanded.add(branch);
          redraw();
        },
        editable: true,
        save: (info) => {
          if (!info.edited && !view.partial && key) return saveSet([[key, dir]], view.title);
          return saveSet(pinsOfEls(info.els), `${view.title} (${info.edited ? 'changed' : 'selected branches'})`);
        },
        keep: (info) => {
          if (!info.edited && !view.partial && key) {
            if (pinMap().get(key) === dir) return 'Already in your pins';
            setPin(key, dir);
            return 'Added to your pins';
          }
          const k = addPins(pinsOfEls(info.els));
          return k ? `Added ${k} to your pins` : 'Already in your pins';
        },
      };
      return putUp(view, { id: el.id, key, dir, name, stops: first.stops, btn: el._usesBtn || null });
    }

    /** Pins for what a view shows: [[key, 'self']] for its results, equations, figures and proofs. */
    function pinsOfEls(els) {
      const out = [];
      for (const x of els || []) {
        const k = keyOfEl(x);
        if (k && !out.some((e) => e[0] === k)) out.push([k, 'self']);
      }
      return out;
    }

    /** Keep pins ([[key, d]]) as a pin set named after base (a number added if taken): its name. The pins now stay. */
    function saveSet(entries, base) {
      if (!entries.length) return null;
      base = String(base || 'Set').replace(/^equation /, 'Equation ').slice(0, 80);
      const same = (e) => e && e.p && Object.keys(e.p).length === entries.length && entries.every(([k, d]) => e.p[k] === d);
      let name = base;
      for (let i = 2; savedSet(name)?.p && !same(edits.view[name]); i++) name = `${base} (${i})`;
      setEdit('view', name, { p: Object.fromEntries(entries), x: [], o: entries.map((e) => e[0]) }, true);
      useSet(name);
      editsChanged('view', { label: `Saved the pin set “${name}”` });
      return name;
    }

    // --- Search by use: show every result that uses these, and none of those ---

    /** A search term from a result or displayed-equation element (or a key): a graph node, or { eq, el, key }. */
    function termOf(x) {
      const g = getGraph();
      if (typeof x === 'string') {
        if (x.startsWith('eq:')) { const el = eqEls().get(x); return el ? { eq: true, el, key: x, name: eqNameOf(el) } : null; }
        const n = g.byKey.get(x);
        return n && !n.cite ? n : null;
      }
      if (!x) return null;
      const n = g.byEl.get(x);
      if (n) return n;
      const el = x.closest && x.closest('.math-display');
      return el ? { eq: true, el, key: eqKeyOf(el), name: eqNameOf(el) } : null;
    }

    /** "Lemma 2 and (3.1)", "Lemma 2 or Lemma 3". */
    const joinNames = (terms, word) => {
      const names = terms.map((t) => t.name);
      return names.length < 3 ? names.join(` ${word} `) : names.slice(0, -1).join(', ') + ` ${word} ` + names[names.length - 1];
    };

    /**
     * Search by use. q: { inc: [element or key], exc: [...], any, direct }.
     * Returns { results: [result elements], inc: [names], exc: [names], text } or
     * null when a term is neither a result nor a displayed equation.
     */
    function searchUses(q) {
      const g = getGraph();
      const inc = (q.inc || []).map(termOf);
      const exc = (q.exc || []).map(termOf);
      if (inc.some((t) => !t) || exc.some((t) => !t)) return null;
      const found = searchByUse(g, { inc, exc, any: !!q.any, direct: !!q.direct });
      let text = inc.length ? `use${q.direct ? ' directly' : ''} ${joinNames(inc, q.any ? 'or' : 'and')}` : '';
      if (exc.length) text += (inc.length ? ' but not ' : `do not use${q.direct ? ' directly' : ''} `) + joinNames(exc, 'or');
      return { results: found.map((n) => n.el), nodes: found, inc, exc, text };
    }

    /** What a search by use shows: { keep: Map(element → class), stops: [el], res }, or null. */
    function searchView(q) {
      const res = searchUses(q);
      if (!res) return null;
      const keep = new Map();
      // what was searched for is marked; what was searched against shows, not marked
      for (const t of res.inc) if (doc.contains(t.el)) keep.set(t.el, 'pick-sel');
      for (const t of res.exc) if (doc.contains(t.el) && !keep.has(t.el)) keep.set(t.el, '');
      for (const n of res.nodes) if (!keep.has(n.el)) keep.set(n.el, '');
      const refs = new Set();
      for (const m of res.nodes) {
        for (const r of m.refs.statement) refs.add(r);
        for (const [c, e] of m.cites) if (e.statement && c.el) refs.add(c.el);
      }
      addRefBlocks(keep, refs);
      return { keep, stops: res.nodes.map((n) => n.el), res };
    }

    /** Show what a search by use finds, as a temporary pin set in Read pinned items. at: the result to go to. */
    function showUses(q, at) {
      const first = searchView(q);
      if (!first || !picker()) return null;
      const set = { inc: first.res.inc.map((t) => t.key), exc: first.res.exc.map((t) => t.key), any: !!q.any, direct: !!q.direct };
      const text = first.res.text;
      let last = first;
      const view = {
        title: `Results that ${text}`,
        at: at && first.stops.includes(at) ? at : first.stops[0] || null,
        items: () => { last = searchView(set) || { keep: new Map(), stops: [] }; return Array.from(last.keep.keys()); },
        stops: () => last.stops,
        marks: () => Array.from(last.keep).filter(([, c]) => c),
        label: (shown) => {
          if (view.edited) return `<strong>Results that ${esc(text)}</strong>, changed: ${shown} shown`;
          const k = last.stops.length;
          return `<strong>${k ? results(k) : 'No result'}</strong> ${esc(text)}`;
        },
        controls: () => (opts.onEditSearch ? '<button type="button" data-act="search" title="Change the search">Change search</button>' : ''),
        act: (name) => { if (name === 'search' && opts.onEditSearch) opts.onEditSearch(set); },
        editable: true,
        save: (info) => saveSet(pinsOfEls(info.edited ? info.els : last.stops), view.title + (info.edited ? ' (changed)' : '')),
        keep: (info) => {
          const k = addPins(pinsOfEls(info.edited ? info.els : last.stops));
          return k ? `Added ${k} to your pins` : 'Already in your pins';
        },
      };
      if (!putUp(view, { id: null, key: null, dir: 'set', name: '', stops: first.stops, set, text, btn: null })) {
        // nothing found: say so on the map, with nothing hidden
        return Object.assign(first.res, { shown: false });
      }
      return first.res;
    }

    /** Back to the whole document: the temporary set is thrown away, the reader's pins are as they were. */
    function unfocus() {
      if (!focusState) return;
      const v = focusState.view;
      clearFocus();
      const p = picker();
      if (!opening && p && p.temp && p.temp() === v) p.stop();
    }

    /** After a new render: keep the view if what it is about is still there (the picker draws it again). */
    function refocus() {
      if (!focusState) return;
      if (focusState.set) {
        const s = searchView(focusState.set);
        if (!s) return unfocus();
        focusState.stops = s.stops;
      } else {
        const el = (focusState.key && elOfKey(focusState.key)) || document_.getElementById(focusState.id);
        if (!el || !doc.contains(el) || !el.classList.contains('theorem')) return unfocus();
        const u = focusState.view.dependencies();
        focusState.id = el.id;
        focusState.stops = u ? u.stops : [el];
        focusState.btn = el._usesBtn || null;
        if (focusState.btn) focusState.btn.setAttribute('aria-pressed', 'true');
      }
      syncMaps();
    }

    // after the page changed: redraw what is showing
    let refreshTimer = null;
    refreshViews = () => {
      clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => {
        // not in the middle of a drag on a map (it would drop the drag): a moment later
        if (Array.from(views).some((v) => v.isShown() && v.body.querySelector('.dep-dragging, .dep-node-dragging'))) { refreshViews(); return; }
        // not a tab opened after the change: redrawing it would take away the
        // reader's focus or what they are typing in its search
        for (const v of views) if (v.isShown() && v.gen !== pageGen) fill(v);
      }, 300);
    };

    return {
      open,
      canShowResult(el) {
        const n = feats.map && getGraph().byEl.get(el);
        return !!n && !hiddenSet().has(n.key);
      },
      showResult(el, back) {
        const n = feats.map && getGraph().byEl.get(el);
        if (!n || hiddenSet().has(n.key)) return false;
        if (!dialog) build();
        Object.assign(dialogView, { tab: 'deps', selected: n.order, selectedCite: null, selectedEq: null, sourceBack: back });
        fillDialog();
        if (!dialog.open) dialog.showModal();
        const title = dialogView.body.querySelector('.dep-detail-title');
        title?.focus({ preventScroll: true });
        return true;
      },
      toggleMap,
      mount,
      invalidate,
      setDefinitions,
      usedByNote,
      setHover: (on) => setHover(on, false),
      /** Arrange the notation index: 'section', 'kind' or 'az'. */
      setNotationOrder: (order) => setNotationOrder(order, false),
      notationOrder: () => notationOrder,
      /** Keep "Used in …" in view at the top of the side panel's Notation tab. */
      setUsedPinned: (on) => setUsedPinned(on, false),
      /** The host's pins changed (another paper opened): draw them. */
      refreshPins: () => { migrateNotationPins(); for (const v of views) if (v.tab === 'notation' && v.isShown()) fillNotation(v); pinsChanged(); },
      /** Switch parts on or off: { map, notation, uses, words } (missing keys stay as they are). */
      setFeatures(f) {
        const before = Object.assign({}, feats);
        for (const k of Object.keys(feats)) if (f && typeof f[k] === 'boolean') feats[k] = f[k];
        doc.classList.toggle('tg-no-uses', !feats.uses);
        if (!feats.uses && focusState) unfocus();
        if (before.words !== feats.words) { index = null; hidePop(); }
        if (dialog && dialog.open && !tabOn(dialogView.tab)) dialog.close();
        if (Object.keys(feats).some((k) => before[k] !== feats[k])) { pageGen++; refreshViews(); }
      },
      features: () => Object.assign({}, feats),
      // o: { at } (the result to start at; scroll and collapse are no longer needed:
      // the view always goes to it and shows only what it uses)
      focus: (el, dir, o) => focus(el, dir || 'uses', true, true, o && o.at, o && o.depth),
      /**
       * What el uses and what uses it, directly or not (o.direct: only links
       * written in the result itself), or null if it is not a result:
       * { uses, usedBy } counts and { usesEls, usedByEls } in document order.
       */
      related: (el, o) => {
        const n = getGraph().byEl.get(el);
        if (!n) return null;
        const direct = !!(o && o.direct);
        const up = direct ? new Set(n.uses) : closure(n, 'uses');
        const down = direct ? new Set(n.usedBy) : closure(n, 'usedBy');
        up.delete(n);
        down.delete(n);
        const els = (set) => Array.from(set).filter((m) => m.el && !m.cite).sort((a, b) => a.order - b.order).map((m) => m.el);
        return { uses: up.size, usedBy: down.size, usesEls: els(up), usedByEls: els(down) };
      },
      /**
       * What a result (or a numbered equation) rests on, for Read pinned items and
       * its handout (src/pick.js): { defs: [{ el, name }], symbols: [{ tex, key,
       * el, where, shown() }] }, or null if there is nothing.
       * defs: the definitions it refers to (in its statement or its proof), and
       * the definitions those refer to, in document order; symbols: the
       * notation its own formulas use that is introduced elsewhere (the
       * notation index's symbols, not the macros), with shown() the sentence
       * (or the author's words) that introduces each.
       */
      contextOf(el) {
        if (!el || !doc.contains(el)) return null;
        const g = getGraph();
        const n = g.byEl.get(el);
        const defs = [];
        if (n) {
          const seen = new Set([n]);
          const todo = Array.from(n.uses);
          while (todo.length) {
            const m = todo.shift();
            if (!m || seen.has(m)) continue;
            seen.add(m);
            if (m.cite || !m.el || !isDefinitionNode(m)) continue;
            defs.push(m);
            for (const u of m.uses) if (!seen.has(u)) todo.push(u);
          }
          defs.sort((a, b) => a.order - b.order);
        }
        const idx = getIndex();
        const syms = new Map();
        const inside = (x) => el.contains(x) || defs.some((m) => m.el.contains(x));
        for (const f of el.querySelectorAll('.math[data-tex]')) {
          if (f.closest(INSIDE_POPOVER) || f.parentElement.closest('.math')) continue;
          for (const d of definitionsUsed(idx.defs, f)) {
            if (syms.has(d.key) || (!d.everywhere && inside(d.el))) continue;
            syms.set(d.key, d);
          }
        }
        const symbols = Array.from(syms.values())
          .sort((a, b) => (a.el === b.el ? 0 : a.el.compareDocumentPosition(b.el) & 4 ? -1 : 1))
          .map((d) => ({ tex: d.tex, key: d.key, el: d.el, where: d.everywhere ? '' : where(d.el), shown: () => shownOf(d) }));
        if (!defs.length && !symbols.length) return null;
        return { defs: defs.map((m) => ({ el: m.el, name: m.name })), symbols };
      },
      /**
       * Search by use: { inc: [result or equation elements], exc: [...], any, direct }
       * → { results: [elements], text } (null if a term is not a result or equation).
       */
      searchUses: (q) => { const r = searchUses(q); return r && { results: r.results, text: r.text }; },
      /** Show only what searchUses(q) finds, as a temporary pin set; o: { at: element }. */
      showUses: (q, o) => { const r = showUses(q, o && o.at); return !!(r && r.shown !== false); },
      unfocus,
      repaint,
      /** What "What does this use?" (or a search by use) shows now, or null. */
      focused: () => (focusState ? { id: focusState.id, key: focusState.key || null, dir: focusState.dir, search: focusState.set ? Object.assign({ text: focusState.text }, focusState.set) : null } : null),
      /** The picker (src/pick.js) that shows "What does this use?", if not given as opts.picker. */
      setPicker: (p) => { opts.picker = p; },
      /** Keep pins ([[key, d]]) as a pin set named after base, the pins now staying: its name. */
      saveSet,
      graph: getGraph,
      index: getIndex,
      /**
       * The Notation index as plain rows, in the paper's order: [{ tex, macro (\\name, for a
       * macro), body (what the macro stands for), kind, section, meaning (the sentence that
       * introduces it, or the author's own words), el }].
       */
      notationList() {
        const idx = getIndex();
        const said = new Map();
        for (const s of idx.symbols) if ((s.text || s.author) && !said.has(s.key)) said.set(s.key, s);
        const one = (x) => String(x || '').replace(/\s+/g, ' ').trim();
        const words = (s) => (s ? one(s.author ? s.words : s.text ? sentenceText(s) : '') : '');
        const rows = entriesOf(idx).map((e) => {
          const section = e.section && e.section.el ? e.section.label : '';
          if (e.type === 'm') {
            return { tex: sampleOf(e.it) || '\\' + e.it.name, macro: '\\' + e.it.name, body: String(e.it.mac.body), kind: e.kind, section, meaning: words(said.get(texTokens('\\' + e.it.name).join(' '))), el: e.first };
          }
          return { tex: e.it.tex, kind: e.kind, section, meaning: words(e.it), el: e.first };
        });
        const before = (a, b) => (a.el === b.el || !a.el || !b.el ? 0 : a.el.compareDocumentPosition(b.el) & 4 ? -1 : 1);
        return rows.sort(before);
      },
      notesFor,
      // --- the reader's changes to the map (pins, hidden results, own links, layout, saved maps)
      /** The host's copy changed (another device, an import): read it again and redraw. */
      refreshEdits() {
        const scope = opts.pinSetScope && opts.pinSetScope();
        if (scope !== setScope) {
          setScope = scope;
          activeView = null;
          drafts.clear();
          visits.clear();
          recentSets = [];
        }
        edits = readEdits();
        if (activeView !== null && !activeSet()) activeView = null;
        migrateNotationPins();
        committed = edits;
        undoStack.length = 0;
        redoStack.length = 0;
        if (graph) applyLinks(graph, edits.link);
        for (const v of views) if ((v.tab === 'deps' || v.tab === 'notation') && v.isShown()) (v.tab === 'deps' ? fillDeps : fillNotation)(v);
        markPins();
        if (focusState) refocus();
        pinsChanged();
      },
      /** The elements "Show pinned" shows, pins with their submaps brought along. */
      pinnedEls,
      /** How many results and equations are pinned (on the map). */
      pinCount: () => pinMap().size,
      /** The map's pins as [[key, d]] (d: 'self', 'uses', 'usedBy' or 'both'), to share. */
      pinEntries: () => Array.from(pinMap()),
      /** Add pins from a shared view, keeping the reader's own: the number added. */
      addPins,
      /** The element a key (from pinEntries or focused) names, or null. */
      elOfKey: (k) => { const el = k ? elOfKey(k) : null; return el && doc.contains(el) ? el : null; },
      keyOfEl: (el) => keyOfEl(el),
      /** Everything pinned: map pins and Notation rows (see pinnedList above). */
      pinnedList,
      /** How many things are pinned anywhere: map pins and Notation rows. */
      allPinCount: () => allPins().size,
      /** A pin button for the preview of a result or numbered equation (null for anything else). */
      pinButtonFor,
      setDestination,
      visitPin,
      visitedPin: () => visits.get(activeView),
      hasWorkingPins: () => drafts.has(null),
      setDestinationFor(target) {
        const key = keyOfEl(previewPinTarget(target));
        return key ? setDestination([key]) : null;
      },
      /** Unpin one item of pinnedList by its key. */
      unpinKey,
      unpinKeys(keys) {
        const pinned = allPins();
        const remove = keys.filter((k) => pinned.has(k));
        for (const key of remove) setEdit('pin', key, { d: '' }, true);
        if (remove.length) editsChanged('pin');
      },
      /** Hear of every change to the pins; returns a function that stops it. */
      onPins: (fn) => { pinListeners.add(fn); return () => pinListeners.delete(fn); },
      /** Fill elements carrying data-sym (TeX) with the rendered symbol, the document's macros known. */
      renderSymbols,
      /** Whether a result or numbered equation element is pinned (any way). */
      isPinned: (el) => { const k = keyOfEl(el); return !!(k && pinMap().has(k)); },
      /** Pin (d 'self' | 'uses' | 'usedBy' | 'both') or unpin ('') a result or numbered equation element. */
      pin: (el, d) => setPin(keyOfEl(el), d == null ? 'self' : d),
      /** Pin or unpin it (just it). */
      togglePin: (el) => { const k = keyOfEl(el); if (k) setPin(k, pinMap().has(k) ? '' : 'self'); },
      unpinAll,
      undo,
      redo,
      resetMap,
      saveView,
      loadView,
      revertView: () => { if (activeSet()) loadView(activeView, true); },
      /** Whether a starter set can be suggested (the paper has theorems or propositions), and its name. */
      starterSet: () => (starterKeys().length ? STARTER : null),
      /** Keep the suggested starter set, main results and the definitions they rest on: its name. */
      suggestStarter,
      /** Pin a result (element or key) with what it uses, as a pin set of its own: the set's name. */
      pinAsSet: (x, d) => pinAsSet(typeof x === 'string' ? x : keyOfEl(x), d),
      deleteView,
      /** A saved set's items, in its reading order (pinnedList's shape; passages { key, kind: 'text', id }). */
      setItems,
      /** Take keys out of a saved set (the pins stay): how many came out. */
      removeFromSet,
      /** Put a saved set's items in this order (keys). */
      orderSet,
      /** Make a new, empty pin set: false if the name is empty or taken. */
      newSet,
      /** The names of the saved sets holding a key. */
      setsWith,
      /** Add keys (of pinnedList, a result/equation/figure/proof key, or "text:<id>") to a saved set, pinned or not: how many came in, or null (no such set). */
      addToSet: (name, keys) => {
        const pins = allPins();
        return addToSet(name, Array.from(new Set(keys || []), (k) => [k, pins.get(k) || 'self']));
      },
      /** Drop the reading order the pins were put in, so they follow the paper again. */
      clearPinOrder() {
        let n = 0;
        for (const k of Object.keys(edits.note)) {
          if (orderOf(k) == null) continue;
          setEdit('note', k, { n: pinNote(k), o: null }, true);
          n++;
        }
        if (n) editsChanged('note', { label: 'Reordered the pins' });
        return n;
      },
      /** Save everything pinned now as this set, without opening it (the set open stays open): false if nothing is pinned. */
      replaceSet(name) {
        name = String(name || '').trim().slice(0, 80);
        const v = workingSet();
        if (!name || !setSize(v)) return false;
        if (activeView !== name) drafts.delete(name);
        useSet(name);
        setEdit('view', name, v);
        return true;
      },
      /** A saved set as stored and its unsaved draft (copies), or null: to put them back later with restoreSet. */
      setData: (name) => {
        const v = savedSet(name);
        if (!v || !v.p) return null;
        const d = drafts.get(name);
        return JSON.parse(JSON.stringify({ saved: v, draft: d || null, open: activeView === name, switches: viewSwitches }));
      },
      /** Put a saved set and its draft back as setData gave them, or take the set away (data null). */
      restoreSet(name, data) {
        if (data && data.saved && data.saved.p) {
          if (data.draft) drafts.set(name, JSON.parse(JSON.stringify(data.draft)));
          else drafts.delete(name);
          useSet(name);
          setEdit('view', name, JSON.parse(JSON.stringify(data.saved)), true);
          // the set was the open one (deleted, then put back): it is again, unless the reader opened another since
          if (data.open && activeView === null && viewSwitches === data.switches) activeView = name;
          editsChanged('view', { label: `Put back the pin set “${name}”` });
        } else if (savedSet(name)) deleteView(name);
      },
      /** Hear of one thing pinned by the reader (its key): to offer a note and a set at once. */
      onPinned: (fn) => { pinnedListeners.add(fn); return () => pinnedListeners.delete(fn); },
      savedViews: () => savedViews().map(([name]) => name),
      // --- pin sets, reading order and notes (src/pins.js shows them)
      /** The pin sets: [{ name, size, on (pinned now exactly), active (opened or saved last) }]. */
      pinSets: () => savedViews().map(([name, e]) => {
        const on = setIsOn(e);
        const active = name === activeView;
        return { name, size: setSize(e), on, active, draft: active ? !on : drafts.has(name) };
      }),
      /** The set opened or saved last, if it still exists (to offer "Update"), else null. */
      activeSet,
      /** Whether the pins now are exactly the set's. */
      setIsOn: (name) => setIsOn(savedSet(name)),
      suggestSetName: suggestName,
      /** The host's pinned passages, for sets: { get() → ids, set(ids) }. */
      setTextPins: (o) => { textPins = o || null; },
      /** Keys (of pinnedList, or "text:<id>") in the reading order. */
      inReadingOrder,
      /** Put the pins in this reading order (keys). */
      setPinOrder: (keys) => setPinOrder(keys || []),
      /** Whether the reader put any pin in order. */
      hasPinOrder,
      pinNote,
      setPinNote,
      /** Notes on pins: { key: note } for those that have one. */
      pinNotes: () => Object.fromEntries(Object.entries(edits.note).filter(([, e]) => e && e.n).map(([k, e]) => [k, e.n])),
      /** Add notes (from a shared view) where the reader has none: the number added. */
      addPinNotes(notes) {
        let n = 0;
        for (const [k, t] of Object.entries(notes || {})) {
          if (!k || typeof t !== 'string' || !t.trim() || pinNote(k)) continue;
          setEdit('note', k, { n: t.replace(/\s+/g, ' ').trim().slice(0, 200), o: orderOf(k) }, true);
          n++;
        }
        if (n) editsChanged('note', { label: n === 1 ? 'Kept a note' : `Kept ${n} notes` });
        return n;
      },
      setLocked: (on) => setLocked(on, false),
      locked: () => locked,
    };
  }

  /**
   * The side panel: tabs Contents, Map, Pins and Notation over the table of
   * contents, and a divider that drags to resize it (the width is remembered).
   *
   *   TeXglassInsight.sidePanel({
   *     pane, head, list,                 // the panel, its head row, the contents list
   *     insight,                          // from attach()
   *     store: { get(k), set(k, v) },     // where the tab and width are kept
   *     pinsTab(body),                    // optional: fills the Pins tab (TeXglassPins.panel),
   *                                       //   returns { show(), hide() }
   *     onTab(tab) { ... },               // optional
   *   });
   */
  function sidePanel(o) {
    const doc = o.pane.ownerDocument || document;
    const tabs = doc.createElement('div');
    tabs.className = 'side-tabs';
    tabs.setAttribute('role', 'tablist');
    tabs.innerHTML = [['toc', 'Contents'], ['deps', 'Map'], ['pins', 'Pins'], ['notation', 'Notation']]
      .map(([k, label]) => `<button type="button" role="tab" data-side-tab="${k}">${label}</button>`).join('');
    const title = o.head.querySelector('.toc-pane-title');
    if (title) title.replaceWith(tabs);
    else o.head.prepend(tabs);
    const body = doc.createElement('div');
    body.className = 'side-insight';
    body.hidden = true;
    o.list.after(body);
    // the map's pin sets live in the Pins tab, when there is one (pinsTab below)
    const view = o.insight ? o.insight.mount(body, {
      onJump: o.onJump,
      onPins: o.pinsTab ? () => show('pins', true) : null,
      // Back after "Read result": the panel (o.onReturn opens it) on its Map tab again
      onReturn: () => { if (o.onReturn) o.onReturn(); show('deps', true); },
      scroller: o.pane,
    }) : null;
    if (!view) tabs.querySelectorAll('[data-side-tab="notation"], [data-side-tab="deps"]').forEach((b) => b.remove());
    // the Pins tab: the pin sets on top, the pin list under them
    const pinsBody = doc.createElement('div');
    pinsBody.className = 'side-pins';
    pinsBody.hidden = true;
    body.after(pinsBody);
    const pinsView = o.pinsTab ? o.pinsTab(pinsBody) : null;
    if (!pinsView) { tabs.querySelector('[data-side-tab="pins"]').remove(); pinsBody.remove(); }

    // Stack the tabs when one row does not fit the panel.
    // While the divider is dragged this runs every frame, so it only lays the
    // row out again on its own when the panel grows past the width that last
    // needed stacking (each check forces a layout of the whole page).
    let stackedAt = 0; // the row's width when it last had to stack
    // `force`: the tabs themselves changed (setTabs), so the old width says nothing.
    function fitTabs(force) {
      const w = tabs.clientWidth;
      if (tabs.classList.contains('side-tabs-stacked')) {
        if (w <= stackedAt && force !== true) return;
        tabs.classList.remove('side-tabs-stacked');
      }
      if (tabs.scrollWidth > w + 1) { tabs.classList.add('side-tabs-stacked'); stackedAt = w; }
      // the head's height, for what sticks under it (the Notation tab's "Used in …")
      o.pane.style.setProperty('--side-head-h', o.head.offsetHeight + 'px');
    }
    const win = doc.defaultView || window;
    if (typeof win.ResizeObserver === 'function') new win.ResizeObserver(fitTabs).observe(o.head);
    else win.addEventListener('resize', fitTabs);

    let tab = 'toc';
    const off = new Set(); // tabs switched off in Settings
    function show(t, quiet) {
      tab = (view && (t === 'notation' || t === 'deps')) || (pinsView && t === 'pins') ? t : 'toc';
      if (off.has(tab)) tab = 'toc';
      tabs.querySelectorAll('button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.sideTab === tab)));
      o.list.hidden = tab !== 'toc';
      body.hidden = tab === 'toc' || tab === 'pins';
      if (pinsView) pinsBody.hidden = tab !== 'pins';
      o.pane.dataset.tab = tab;
      if (view) {
        if (tab === 'toc' || tab === 'pins') view.hide();
        else view.show(tab);
      }
      if (pinsView) {
        if (tab === 'pins') pinsView.show();
        else pinsView.hide();
      }
      if (o.store && !quiet) o.store.set('texglass:side-tab', tab);
      if (o.onTab) o.onTab(tab);
    }
    tabs.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-side-tab]');
      if (b) show(b.dataset.sideTab);
    });
    // A tab list: ← → (and Home, End) move to the neighbouring tab and show it.
    tabs.addEventListener('keydown', (e) => {
      const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
      if (!step && e.key !== 'Home' && e.key !== 'End') return;
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const list = Array.from(tabs.querySelectorAll('button[data-side-tab]')).filter((b) => !b.hidden && b.getClientRects().length);
      const at = list.indexOf(e.target);
      if (at < 0 || !list.length) return;
      e.preventDefault();
      const next = e.key === 'Home' ? list[0] : e.key === 'End' ? list[list.length - 1] : list[(at + step + list.length) % list.length];
      next.focus();
      show(next.dataset.sideTab);
    });

    // The divider: drag the panel's inner edge.
    const grip = doc.createElement('div');
    grip.className = 'side-resizer';
    grip.setAttribute('role', 'separator');
    grip.setAttribute('aria-orientation', 'vertical');
    grip.setAttribute('aria-label', 'Resize the side panel');
    grip.tabIndex = 0;
    grip.title = 'Drag to resize · double-click to reset';
    o.pane.after(grip);
    const MIN = 180;
    const maxWidth = () => Math.max(MIN, Math.round((doc.defaultView || window).innerWidth * 0.7));
    let shown = null; // the width last set
    const setWidth = (w, save) => {
      // on the panel itself, not on <body>: a custom property set on <body> makes
      // the browser restyle the whole paper on every step of a drag
      if (w == null) {
        shown = null;
        o.pane.style.removeProperty('--side-width');
        if (save && o.store) o.store.set('texglass:side-width', '');
        return;
      }
      w = Math.round(Math.min(maxWidth(), Math.max(MIN, w)));
      if (w === shown) { if (save && o.store) o.store.set('texglass:side-width', String(w)); return; }
      shown = w;
      o.pane.style.setProperty('--side-width', w + 'px');
      grip.setAttribute('aria-valuenow', String(w));
      // mid-drag, the observer on the head (above) fits the tabs once the frame is laid out
      if (!doc.body.classList.contains('side-resizing') || typeof win.ResizeObserver !== 'function') fitTabs();
      if (save && o.store) o.store.set('texglass:side-width', String(w));
    };
    const right = () => doc.body.classList.contains('toc-right');
    grip.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      grip.setPointerCapture(e.pointerId);
      const start = e.clientX;
      const width = o.pane.getBoundingClientRect().width;
      doc.body.classList.add('side-resizing');
      // Pointer moves come faster than frames; set the width at most once a
      // frame, so the paper beside the panel is laid out once per frame.
      let x = start;
      let frame = 0;
      const apply = () => { frame = 0; setWidth(width + (right() ? start - x : x - start), false); };
      const move = (ev) => {
        x = ev.clientX;
        if (!frame) frame = win.requestAnimationFrame(apply);
      };
      const up = () => {
        if (frame) { win.cancelAnimationFrame(frame); apply(); }
        grip.removeEventListener('pointermove', move);
        grip.removeEventListener('pointerup', up);
        grip.removeEventListener('pointercancel', up);
        doc.body.classList.remove('side-resizing');
        setWidth(o.pane.getBoundingClientRect().width, true);
      };
      grip.addEventListener('pointermove', move);
      grip.addEventListener('pointerup', up);
      grip.addEventListener('pointercancel', up);
    });
    grip.addEventListener('dblclick', () => setWidth(null, true));
    grip.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      const grow = (e.key === 'ArrowRight') !== right();
      setWidth(o.pane.getBoundingClientRect().width + (grow ? 20 : -20), true);
    });
    const saved = o.store ? parseFloat(o.store.get('texglass:side-width')) : NaN;
    if (!isNaN(saved)) setWidth(saved, false);
    show((o.store && o.store.get('texglass:side-tab')) || 'toc', true);

    return {
      show: (t) => show(t, true),
      tab: () => tab,
      /** Show or hide the Map, Notation and Pins tabs: { deps, notation, pins }. */
      setTabs(f) {
        for (const k of ['deps', 'notation', 'pins']) {
          if (f && f[k] === false) off.add(k);
          else if (f && f[k] === true) off.delete(k);
          const b = tabs.querySelector(`[data-side-tab="${k}"]`);
          if (b) b.hidden = off.has(k);
        }
        if (off.has(tab)) show('toc', true);
        fitTabs(true);
      },
      setWidth: (w) => setWidth(w, false),
    };
  }

  // A macro and the symbol the text introduces with it (\\cH, "let \\cH be…") are one
  // thing to archive, kept under one key ("m:cH") so that copies merge to one decision.
  /** The key an archive of this Notation row is kept under. */
  const archiveKeyOf = (k) => (/^s:\\[A-Za-z@]+$/.test(k) ? 'm:' + k.slice(3) : k);
  /** The other row the same archive covers ("m:cH" ↔ "s:\\cH"), or null. */
  const archiveTwin = (k) => (k.startsWith('m:') ? 's:\\' + k.slice(2) : /^s:\\[A-Za-z@]+$/.test(k) ? 'm:' + k.slice(3) : null);

  const api = { archiveKeyOf, archiveTwin, attach, sidePanel, dependencyGraph, usersOf, searchByUse, notationIndex, kindOfSymbol, alphaOf, greekQuery, definedSymbol, proseDefinitions, texTokens, patternOf, occurrences, layout, foldGroups, mentionsIn };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.TeXglassInsight = api;
})(typeof self !== 'undefined' ? self : this);
