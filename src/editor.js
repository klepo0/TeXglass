/*
 * LaTeX editing aids for a plain <textarea>: syntax colouring and
 * autocompletion with snippets.
 *
 * Colouring works by drawing highlighted text in a layer exactly behind the
 * textarea, whose own text is made transparent (the caret and selection stay
 * visible). Completion pops up while typing a command after "\", an
 * environment name after "\begin{", or a label after "\ref{"/"\eqref{"/….
 *
 *   TeXglassEditor.attach(textarea, { labels: () => ({key: {num, kindName}}),
 *                                    source: () => fullDocumentText })
 *
 * Works in the browser only (window.TeXglassEditor).
 */
(function (root) {
  'use strict';

  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  // ---------------------------------------------------------------------------
  // Syntax colouring
  // ---------------------------------------------------------------------------

  const MATH_ENVS = /^(equation|align|gather|multline|flalign|alignat|eqnarray|displaymath|math)\*?$/;
  const LABEL_CMDS = /^(label|ref|eqref|cref|Cref|autoref|pageref|nameref|cite|citep|citet|bibitem)$/;

  function findClose(src, token, from) {
    for (let i = from; i < src.length; i++) {
      if (src.startsWith(token, i)) return i;
      if (src[i] === '\\') i++;
    }
    return -1;
  }

  /** Turn LaTeX source into HTML with <span class="tok-…"> around tokens. */
  function highlight(src, inMath) {
    let out = '';
    let i = 0;
    let plain = '';
    const flush = () => { if (plain) { out += esc(plain); plain = ''; } };
    const tok = (cls, text) => { flush(); out += `<span class="tok-${cls}">${esc(text)}</span>`; };
    const math = (open, inner, close) => {
      flush();
      out += `<span class="tok-math"><span class="tok-delim">${esc(open)}</span>${highlight(inner, true)}<span class="tok-delim">${esc(close)}</span></span>`;
    };
    while (i < src.length) {
      const c = src[i];
      if (c === '%') {
        let j = src.indexOf('\n', i);
        if (j < 0) j = src.length;
        tok('comment', src.slice(i, j));
        i = j;
      } else if (c === '$' && !inMath) {
        const dbl = src[i + 1] === '$';
        const open = dbl ? '$$' : '$';
        const j = findClose(src, open, i + open.length);
        if (j < 0) { tok('math', src.slice(i)); i = src.length; continue; }
        math(open, src.slice(i + open.length, j), open);
        i = j + open.length;
      } else if (c === '\\') {
        const d = src[i + 1];
        if (!inMath && (d === '(' || d === '[')) {
          const close = d === '(' ? '\\)' : '\\]';
          const j = findClose(src, close, i + 2);
          if (j < 0) { tok('math', src.slice(i)); i = src.length; continue; }
          math('\\' + d, src.slice(i + 2, j), close);
          i = j + 2;
          continue;
        }
        if (d && /[A-Za-z@]/.test(d)) {
          let j = i + 1;
          while (j < src.length && /[A-Za-z@]/.test(src[j])) j++;
          const name = src.slice(i + 1, j);
          const arg = /^(\*?)\{([^{}\n]*)\}/.exec(src.slice(j));
          if ((name === 'begin' || name === 'end') && arg) {
            tok('kw', '\\' + name + arg[1] + '{');
            tok('env', arg[2]);
            tok('kw', '}');
            i = j + arg[0].length;
            // Colour the body of a math environment as math.
            if (name === 'begin' && MATH_ENVS.test(arg[2]) && !inMath) {
              const endTok = `\\end{${arg[2]}}`;
              const k = src.indexOf(endTok, i);
              if (k >= 0) {
                flush();
                out += `<span class="tok-math">${highlight(src.slice(i, k), true)}</span>`;
                i = k;
              }
            }
            continue;
          }
          if (LABEL_CMDS.test(name) && arg) {
            tok('cmd', '\\' + name + arg[1]);
            tok('brace', '{');
            tok('label', arg[2]);
            tok('brace', '}');
            i = j + arg[0].length;
            continue;
          }
          tok(/^(section|subsection|subsubsection|chapter|part|paragraph)$/.test(name) ? 'section' : 'cmd', src.slice(i, j));
          i = j;
        } else {
          tok(d === '\\' ? 'align' : 'cmd', src.slice(i, i + 2));
          i += 2;
        }
      } else if (c === '{' || c === '}' || c === '[' || c === ']') {
        tok('brace', c);
        i++;
      } else if (c === '&') {
        tok('align', c);
        i++;
      } else {
        plain += c;
        i++;
      }
    }
    flush();
    return out;
  }

  // ---------------------------------------------------------------------------
  // Snippets
  // ---------------------------------------------------------------------------

  // ${n:default} and $n are tab stops (in order 1, 2, …, then 0); \t indents.
  const env = (name, extra) => ({
    name, label: `\\begin{${name}}`, detail: 'environment',
    body: `\\begin{${name}}${extra || ''}\n\t$0\n\\end{${name}}`,
  });
  const SNIPPETS = [
    { name: 'section', body: '\\section{${1:Title}}\\label{sec:${2:key}}$0', detail: 'section' },
    { name: 'subsection', body: '\\subsection{${1:Title}}$0', detail: 'subsection' },
    { name: 'subsubsection', body: '\\subsubsection{${1:Title}}$0', detail: 'subsubsection' },
    { name: 'begin', body: '\\begin{$1', detail: 'start an environment' },
    { name: 'frac', body: '\\frac{${1:a}}{${2:b}}$0', detail: 'fraction' },
    { name: 'dfrac', body: '\\dfrac{${1:a}}{${2:b}}$0' },
    { name: 'sqrt', body: '\\sqrt{${1:x}}$0' },
    { name: 'sum', body: '\\sum_{${1:i=1}}^{${2:n}} $0', detail: 'sum with limits' },
    { name: 'prod', body: '\\prod_{${1:i=1}}^{${2:n}} $0' },
    { name: 'int', body: '\\int_{${1:a}}^{${2:b}} ${3:f(x)}\\,d${4:x}$0', detail: 'integral' },
    { name: 'lim', body: '\\lim_{${1:n \\to \\infty}} $0' },
    { name: 'left(', label: '\\left( … \\right)', body: '\\left( $1 \\right)$0' },
    { name: 'left[', label: '\\left[ … \\right]', body: '\\left[ $1 \\right]$0' },
    { name: 'left\\{', label: '\\left\\{ … \\right\\}', body: '\\left\\{ $1 \\right\\}$0' },
    { name: 'norm', label: '\\lVert … \\rVert', body: '\\lVert $1 \\rVert$0', detail: 'norm' },
    { name: 'abs', label: '\\lvert … \\rvert', body: '\\lvert $1 \\rvert$0', detail: 'absolute value' },
    { name: 'mathbb', body: '\\mathbb{${1:R}}$0' },
    { name: 'mathcal', body: '\\mathcal{${1:A}}$0' },
    { name: 'mathfrak', body: '\\mathfrak{${1:g}}$0' },
    { name: 'mathrm', body: '\\mathrm{$1}$0' },
    { name: 'operatorname', body: '\\operatorname{$1}$0' },
    { name: 'text', body: '\\text{$1}$0' },
    { name: 'textbf', body: '\\textbf{$1}$0', detail: 'bold' },
    { name: 'textit', body: '\\textit{$1}$0', detail: 'italic' },
    { name: 'emph', body: '\\emph{$1}$0', detail: 'emphasis' },
    { name: 'texttt', body: '\\texttt{$1}$0' },
    { name: 'label', body: '\\label{${1:key}}$0' },
    { name: 'ref', body: '\\ref{$1}$0', detail: 'reference' },
    { name: 'eqref', body: '\\eqref{$1}$0', detail: 'equation reference' },
    { name: 'cref', body: '\\cref{$1}$0', detail: 'reference with name' },
    { name: 'Cref', body: '\\Cref{$1}$0' },
    { name: 'cite', body: '\\cite{$1}$0' },
    { name: 'footnote', body: '\\footnote{$1}$0' },
    { name: 'item', body: '\\item $0' },
    { name: 'url', body: '\\url{$1}$0' },
    { name: 'href', body: '\\href{${1:https://}}{${2:text}}$0' },
    { name: 'includegraphics', body: '\\includegraphics[width=${1:0.8\\linewidth}]{${2:file}}$0' },
    { name: 'newcommand', body: '\\newcommand{\\${1:name}}{${2:body}}$0' },
    { name: 'newtheorem', body: '\\newtheorem{${1:lemma}}[${2:theorem}]{${3:Lemma}}$0' },
    { name: 'DeclareMathOperator', body: '\\DeclareMathOperator{\\${1:name}}{${2:name}}$0' },
    { name: 'overline', body: '\\overline{$1}$0' },
    { name: 'widehat', body: '\\widehat{$1}$0' },
    { name: 'widetilde', body: '\\widetilde{$1}$0' },
    { name: 'underbrace', body: '\\underbrace{$1}_{$2}$0' },
    { name: 'binom', body: '\\binom{${1:n}}{${2:k}}$0' },
    { name: 'xrightarrow', body: '\\xrightarrow{$1}$0' },
    { name: 'eqn', label: 'equation with label', detail: 'snippet', body: '\\begin{equation}\\label{eq:${1:key}}\n\t$0\n\\end{equation}' },
    { name: 'thm', label: 'theorem with label', detail: 'snippet', body: '\\begin{theorem}\\label{thm:${1:key}}\n\t$2\n\\end{theorem}\n\\begin{proof}\n\t$0\n\\end{proof}' },
    { name: 'lem', label: 'lemma with proof', detail: 'snippet', body: '\\begin{lemma}\\label{lem:${1:key}}\n\t$2\n\\end{lemma}\n\\begin{proof}\n\t$0\n\\end{proof}' },
    { name: 'defn', label: 'definition with label', detail: 'snippet', body: '\\begin{definition}\\label{def:${1:key}}\n\t$0\n\\end{definition}' },
    { name: 'cases', label: '\\begin{cases}', detail: 'piecewise', body: '\\begin{cases}\n\t${1:a} & \\text{if } ${2:x > 0}, \\\\\n\t${3:b} & \\text{otherwise}.\n\\end{cases}$0' },
    { name: 'pmatrix', label: '\\begin{pmatrix}', detail: 'matrix', body: '\\begin{pmatrix}\n\t${1:a} & ${2:b} \\\\\n\t${3:c} & ${4:d}\n\\end{pmatrix}$0' },
    { name: 'bmatrix', label: '\\begin{bmatrix}', detail: 'matrix', body: '\\begin{bmatrix}\n\t${1:a} & ${2:b} \\\\\n\t${3:c} & ${4:d}\n\\end{bmatrix}$0' },
    { name: 'align', label: '\\begin{align}', detail: 'environment', body: '\\begin{align}\n\t${1:a} &= ${2:b} \\\\\n\t&= ${3:c}\n\\end{align}$0' },
    { name: 'itemize', label: '\\begin{itemize}', detail: 'environment', body: '\\begin{itemize}\n\t\\item $0\n\\end{itemize}' },
    { name: 'enumerate', label: '\\begin{enumerate}', detail: 'environment', body: '\\begin{enumerate}\n\t\\item $0\n\\end{enumerate}' },
    { name: 'figure', label: '\\begin{figure}', detail: 'environment', body: '\\begin{figure}[h]\n\t\\centering\n\t\\includegraphics[width=${1:0.8\\linewidth}]{${2:file}}\n\t\\caption{${3:Caption}}\\label{fig:${4:key}}\n\\end{figure}$0' },
    { name: 'table', label: '\\begin{table}', detail: 'environment', body: '\\begin{table}[h]\n\t\\centering\n\t\\begin{tabular}{${1:lc}}\n\t\t${2:a} & ${3:b} \\\\\n\t\\end{tabular}\n\t\\caption{${4:Caption}}\\label{tab:${5:key}}\n\\end{table}$0' },
    env('equation'), env('equation*'), env('align*'), env('gather'), env('proof'), env('theorem'), env('lemma'),
    env('proposition'), env('corollary'), env('definition'), env('remark'), env('example'), env('abstract'),
    env('center'), env('quote'), env('description'),
  ];

  const SYMBOLS = (
    'alpha beta gamma delta epsilon varepsilon zeta eta theta vartheta iota kappa lambda mu nu xi pi rho sigma tau ' +
    'upsilon phi varphi chi psi omega Gamma Delta Theta Lambda Xi Pi Sigma Phi Psi Omega infty partial nabla ' +
    'cdot cdots ldots dots vdots ddots times div pm mp circ bullet leq le geq ge neq ne approx equiv sim simeq cong ' +
    'propto subset subseteq supset supseteq in notin ni cup cap bigcup bigcap setminus emptyset varnothing ' +
    'to mapsto rightarrow leftarrow Rightarrow Leftarrow Leftrightarrow implies iff hookrightarrow ' +
    'forall exists nexists neg land lor wedge vee oplus otimes langle rangle lfloor rfloor lceil rceil ' +
    'quad qquad hat bar tilde vec dot ddot mid parallel perp prime ell hbar Re Im aleph ' +
    'sin cos tan log ln exp det dim ker max min sup inf deg gcd limsup liminf ' +
    'noindent medskip bigskip newline maketitle tableofcontents appendix qed today'
  ).split(' ').map((name) => ({ name, body: '\\' + name + '$0' }));

  // ---------------------------------------------------------------------------
  // Attaching to a textarea
  // ---------------------------------------------------------------------------

  let popup = null;

  // Sources longer than this are coloured in chunks (see paintChunked).
  const CHUNKED_FROM = 30000;
  const CHUNK = 3000;
  // Sources longer than this (roughly 100 pages) are not coloured at all.
  const PLAIN_FROM = 300000;

  /**
   * Cut text into pieces of at least CHUNK characters at blank lines, so each
   * piece can be coloured on its own. The newline at each cut is dropped: the
   * pieces are drawn as blocks, which break the line in its place. A trailing
   * newline is added to the last piece, as a textarea shows a final empty line.
   */
  function splitChunks(text) {
    const out = [];
    let from = 0;
    for (;;) {
      const cut = text.indexOf('\n\n', from + CHUNK);
      if (cut < 0) break;
      out.push(text.slice(from, cut));
      from = cut + 1;
    }
    out.push(text.slice(from) + '\n');
    return out;
  }

  function attach(textarea, opts) {
    opts = opts || {};
    // Wrap the textarea with the highlight layer behind it.
    const wrap = document.createElement('div');
    wrap.className = 'hl-wrap';
    textarea.parentNode.insertBefore(wrap, textarea);
    const layer = document.createElement('pre');
    layer.className = 'hl-layer';
    layer.setAttribute('aria-hidden', 'true');
    wrap.append(layer, textarea);
    textarea.classList.add('hl-input');

    let frame = 0;
    const copyStyles = () => {
      const cs = getComputedStyle(textarea);
      for (const p of ['font', 'lineHeight', 'letterSpacing', 'tabSize', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
        'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth', 'wordBreak', 'overflowWrap', 'textIndent']) {
        layer.style[p] = cs[p];
      }
      layer.style.width = textarea.offsetWidth + 'px';
      layer.style.height = textarea.offsetHeight + 'px';
      // Leave room for the textarea's scrollbar so lines wrap at the same place.
      const scrollbar = textarea.offsetWidth - textarea.clientWidth - parseFloat(cs.borderLeftWidth) - parseFloat(cs.borderRightWidth);
      layer.style.paddingRight = parseFloat(cs.paddingRight) + Math.max(0, scrollbar) + 'px';
    };
    // Long sources are drawn in chunks: each chunk starts as plain text and is
    // coloured when it scrolls near the view, and an edit redraws only the
    // chunks it touched. Colouring a whole book on every keystroke, and laying
    // out hundreds of thousands of spans, froze the page.
    let chunks = null; // [{ text, el, done }] while in chunked mode
    const observer = window.IntersectionObserver
      ? new IntersectionObserver((entries) => {
        for (const en of entries) {
          if (!en.isIntersecting) continue;
          const c = en.target._chunk;
          if (c && !c.done) {
            c.done = true;
            c.el.innerHTML = highlight(c.text);
          }
          observer.unobserve(en.target);
        }
      }, { root: layer, rootMargin: '1500px 0px' })
      : null;
    const makeChunk = (text) => {
      const el = document.createElement('div');
      const c = { text, el, done: !observer };
      el._chunk = c;
      if (observer) {
        el.textContent = text;
        observer.observe(el);
      } else el.innerHTML = highlight(text);
      return c;
    };
    const paintChunked = (value) => {
      const texts = splitChunks(value);
      if (!chunks) {
        layer.textContent = '';
        chunks = [];
      }
      // Keep the chunks that did not change at either end; replace the rest.
      let p = 0;
      while (p < chunks.length && p < texts.length && chunks[p].text === texts[p]) p++;
      let q = 0;
      while (q < chunks.length - p && q < texts.length - p && chunks[chunks.length - 1 - q].text === texts[texts.length - 1 - q]) q++;
      const fresh = texts.slice(p, texts.length - q).map(makeChunk);
      const stale = chunks.slice(p, chunks.length - q);
      const next = chunks[chunks.length - q];
      for (const c of stale) {
        if (observer) observer.unobserve(c.el);
        c.el.remove();
      }
      const frag = document.createDocumentFragment();
      fresh.forEach((c) => frag.appendChild(c.el));
      layer.insertBefore(frag, next ? next.el : null);
      chunks.splice(p, stale.length, ...fresh);
    };
    const paint = () => {
      frame = 0;
      copyStyles();
      const value = textarea.value;
      // Past a few hundred pages even plain text in the layer takes seconds to
      // lay out, so very long sources are shown uncoloured.
      const plain = value.length > PLAIN_FROM;
      textarea.classList.toggle('hl-input', !plain);
      layer.hidden = plain;
      if (plain) {
        if (chunks && observer) chunks.forEach((c) => observer.unobserve(c.el));
        chunks = null;
        layer.textContent = '';
      } else if (value.length > CHUNKED_FROM) paintChunked(value);
      else {
        if (chunks && observer) chunks.forEach((c) => observer.unobserve(c.el));
        chunks = null;
        layer.innerHTML = highlight(value) + '\n';
      }
      layer.scrollTop = textarea.scrollTop;
    };
    const refresh = () => { if (!frame) frame = requestAnimationFrame(paint); };
    textarea.addEventListener('input', () => mirror()); // first, so the others see the mirrored text
    textarea.addEventListener('input', refresh);
    textarea.addEventListener('scroll', () => { layer.scrollTop = textarea.scrollTop; layer.scrollLeft = textarea.scrollLeft; }, { passive: true });
    if (window.ResizeObserver) new ResizeObserver(refresh).observe(textarea);
    paint();

    // --- completion ---------------------------------------------------------

    let items = [];
    let active = 0;
    let replaceFrom = 0;
    // Tab stops of the last inserted snippet: groups[k] holds the places of
    // stop k in Tab order, its first place is where the caret goes and the
    // rest mirror it (\begin{$1} … \end{$1} keep the same name as it is typed).
    let stops = null;

    const close = () => {
      items = [];
      if (popup && popup.owner === textarea) popup.hidden = true;
    };

    function candidates() {
      const pos = textarea.selectionStart;
      if (pos !== textarea.selectionEnd) return null;
      const before = textarea.value.slice(Math.max(0, pos - 80), pos);
      let m = /\\(?:ref|eqref|cref|Cref|autoref|Autoref|pageref|nameref|vref)\*?\{([^{}\s]*,)?([^{},\s]*)$/.exec(before);
      if (m) {
        // Labels come from the text itself (so they are offered even while the
        // document is half-typed), with numbers from the last render.
        const labels = opts.labels ? opts.labels() : {};
        const prefix = m[2];
        const text = opts.source ? opts.source() : textarea.value;
        const close = textarea.value[pos] === '}' || textarea.value[pos] === ',' ? '' : '}';
        const keys = new Set(Object.keys(labels));
        for (const t of text.matchAll(/\\label(?:\[[^\]]*\])?\{([^{}]+)\}/g)) keys.add(t[1].trim());
        const list = Array.from(keys).map((key) => {
          const info = labels[key] || {};
          const kind = info.kindName || (info.kind && info.kind !== 'none' ? info.kind : '');
          return { name: key, label: key, detail: (kind ? kind + ' ' : '') + (info.num || ''), body: key + close + '$0', kind: 'label' };
        });
        return { from: pos - prefix.length, list: rank(list, prefix) };
      }
      m = /\\(begin|end)\{([A-Za-z*]*)$/.exec(before);
      if (m) {
        const prefix = m[2];
        const names = new Set(SNIPPETS.filter((s) => s.detail === 'environment').map((s) => s.name));
        ['align', 'itemize', 'enumerate', 'figure', 'table', 'tabular', 'cases', 'pmatrix', 'bmatrix', 'multline', 'array', 'verbatim', 'thebibliography'].forEach((n) => names.add(n));
        const text = opts.source ? opts.source() : textarea.value;
        for (const t of text.matchAll(/\\newtheorem\*?\{([^}]+)\}/g)) names.add(t[1].trim());
        const list = Array.from(names).map((name) => ({
          name, label: name, detail: m[1] === 'begin' ? 'environment' : '',
          body: m[1] === 'begin' ? `${name}}\n\t$0\n\\end{${name}}` : `${name}}$0`,
          kind: 'env',
        }));
        // Close the brace only if it is not already there.
        const after = textarea.value[pos];
        if (after === '}') list.forEach((it) => { it.body = it.name + '$0'; });
        return { from: pos - prefix.length, list: rank(list, prefix) };
      }
      m = /\\([A-Za-z]+)$/.exec(before);
      if (m) {
        const text = opts.source ? opts.source() : textarea.value;
        const own = [];
        for (const t of text.matchAll(/\\(?:newcommand|renewcommand|DeclareMathOperator)\*?\{?\\([A-Za-z]+)\}?/g)) {
          own.push({ name: t[1], body: '\\' + t[1] + '$0', detail: 'your macro' });
        }
        const list = rank(SNIPPETS.concat(own, SYMBOLS), m[1]);
        return { from: pos - m[1].length - 1, list };
      }
      return null;
    }

    function rank(list, prefix) {
      const p = prefix.toLowerCase();
      const seen = new Set();
      const starts = [];
      const contains = [];
      for (const it of list) {
        const key = it.name + '|' + it.body;
        if (seen.has(key)) continue;
        seen.add(key);
        const n = it.name.toLowerCase();
        if (n.startsWith(p)) starts.push(it);
        else if (p.length >= 2 && n.includes(p)) contains.push(it);
      }
      // Exact matches first, then case-matching prefixes, then shorter names.
      const score = (it) => (it.name === prefix ? 0 : it.name.startsWith(prefix) ? 1 : 2);
      starts.sort((a, b) => score(a) - score(b) || a.name.length - b.name.length);
      return starts.concat(contains).slice(0, 10);
    }

    // opts.extra(value, pos) → Promise<{ from, list } | null>: more suggestions
    // from elsewhere (the VS Code preview asks VS Code's completion providers),
    // added after TeXglass's own once they come.
    let extraSeq = 0;
    function show() {
      const c = candidates();
      present(c);
      if (!opts.extra) return;
      const seq = ++extraSeq;
      const value = textarea.value;
      const pos = textarea.selectionStart;
      Promise.resolve(opts.extra(value, pos)).then((more) => {
        if (seq !== extraSeq || textarea.value !== value || textarea.selectionStart !== pos || document.activeElement !== textarea) return;
        if (!more || !more.list || !more.list.length) return;
        const word = value.slice(more.from, pos).replace(/^\\/, '');
        const extra = rank(more.list.map((it) => Object.assign({}, it, { name: String(it.name).replace(/^\\/, '') })), word);
        if (!extra.length) return;
        // TeXglass's own list stays first when both replace the same text
        if (c && c.list.length && c.from === more.from) {
          const seen = new Set(c.list.map((it) => it.body));
          present({ from: c.from, list: c.list.concat(extra.filter((it) => !seen.has(it.body))).slice(0, 12) });
        } else if (!c || !c.list.length) present({ from: more.from, list: extra });
      }, () => {});
    }

    function present(c) {
      if (!c || !c.list.length) return close();
      items = c.list;
      active = 0;
      replaceFrom = c.from;
      if (!popup) {
        popup = document.createElement('ul');
        popup.className = 'completion';
        popup.setAttribute('role', 'listbox');
        document.body.appendChild(popup);
        popup.addEventListener('mousedown', (e) => {
          e.preventDefault(); // keep focus in the textarea
          const li = e.target.closest('li');
          if (li && popup.accept) popup.accept(Number(li.dataset.i));
        });
      }
      popup.owner = textarea;
      popup.accept = accept;
      drawPopup();
      const xy = caretXY(textarea, replaceFrom);
      popup.hidden = false;
      const w = popup.offsetWidth;
      const h = popup.offsetHeight;
      let left = Math.min(xy.x, window.innerWidth - w - 8);
      let top = xy.y + xy.h + 4;
      if (top + h > window.innerHeight - 8) top = xy.y - h - 4;
      popup.style.left = Math.max(8, left) + 'px';
      popup.style.top = Math.max(8, top) + 'px';
    }

    function drawPopup() {
      popup.innerHTML = items.map((it, k) =>
        `<li data-i="${k}" role="option" class="${k === active ? 'active' : ''}"${k === active ? ' aria-selected="true"' : ''}>` +
        `<span class="c-label">${esc(it.label || (it.kind ? it.name : '\\' + it.name))}</span>` +
        (it.detail ? `<span class="c-detail">${esc(it.detail)}</span>` : '') + '</li>'
      ).join('');
      const el = popup.children[active];
      if (el) el.scrollIntoView({ block: 'nearest' });
    }

    function accept(k) {
      const it = items[k];
      if (!it) return;
      close();
      // a suggestion from opts.extra may say exactly what it replaces (VS Code's
      // replace range, which can run past the caret: \cite{eu|r} → euler)
      const from = it.from != null ? it.from : replaceFrom;
      const to = it.to != null ? Math.max(it.to, textarea.selectionStart) : textarea.selectionStart;
      if (it.plain) { // plain text from opts.extra: no tab stops ($1$ stays $1$)
        textarea.focus();
        textarea.setRangeText(it.body, from, to, 'end');
        if (!inStop(from, to)) stops = null; // (inside the current stop, its other places follow)
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
        return;
      }
      insertSnippet(it.body, from, to);
    }

    function insertSnippet(body, from, to) {
      const value = textarea.value;
      const lineStart = value.lastIndexOf('\n', from - 1) + 1;
      const indent = /^[ \t]*/.exec(value.slice(lineStart))[0];
      body = body.replace(/\t/g, '  ').replace(/\n/g, '\n' + indent);
      // Pull out the tab stops. A stop used more than once takes the first
      // default given anywhere for it, in every place.
      const re = /\$\{(\d+):([^}]*)\}|\$(\d+)/g;
      const defaults = {};
      let m;
      while ((m = re.exec(body))) {
        const n = Number(m[1] || m[3]);
        if (!defaults[n] && m[2]) defaults[n] = m[2];
      }
      let text = '';
      const found = {};
      let last = 0;
      re.lastIndex = 0;
      while ((m = re.exec(body))) {
        text += body.slice(last, m.index);
        const n = Number(m[1] || m[3]);
        const def = defaults[n] || '';
        if (n === 0 && found[0]) { // one final stop: another $0 is just its text
          text += def;
          last = m.index + m[0].length;
          continue;
        }
        // ord: the place's order in the snippet, for places that meet ($0$1)
        (found[n] = found[n] || []).push({ s: from + text.length, e: from + text.length + def.length, ord: m.index });
        text += def;
        last = m.index + m[0].length;
      }
      text += body.slice(last);
      textarea.focus();
      if (inStop(from, to) && stops.groups[stops.idx].length > 1) {
        // A suggestion inside a stop with other places (an environment's name)
        // is typing in it: those places follow, and the caret goes to the
        // suggestion's first stop. (In a stop of its own, a suggestion opens
        // its own stops as usual: \frac{\sqrt{|}}{}.)
        const cur = stops.groups[stops.idx][0];
        const rel = from - cur.s;
        const first = Object.keys(found).map(Number).filter((n) => n > 0).sort((a, b) => a - b)[0];
        const at = first != null ? found[first][0] : found[0] && found[0][0];
        const caret = (at ? at.s : from + text.length) - from;
        textarea.setRangeText(text, from, to, 'end');
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
        if (stops) textarea.setSelectionRange(cur.s + rel + caret, cur.s + rel + caret);
        return;
      }
      textarea.setRangeText(text, from, to, 'end');
      const order = Object.keys(found).map(Number).filter((n) => n > 0).sort((a, b) => a - b);
      if (found[0]) order.push(0);
      const groups = order.map((n) => found[n]);
      if (groups.length) {
        textarea.setSelectionRange(groups[0][0].s, groups[0][0].e);
        stops = groups.length > 1 || groups[0].length > 1
          ? { groups, all: [].concat(...groups), idx: 0, len: textarea.value.length }
          : null;
      } else stops = null;
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    }

    /** Whether [from, to] lies in the current stop of a snippet. */
    function inStop(from, to) {
      if (!stops) return false;
      const cur = stops.groups[stops.idx][0];
      return from >= cur.s && to <= cur.e;
    }

    /**
     * Text changed by `d` at the end `at` of place `except`: move the places
     * after it. A place starting right there moves only if it comes later in
     * the snippet ($0 in "$1 = $0$1" stays before the second x).
     */
    function shiftStops(at, d, except) {
      for (const r of stops.all) {
        if (r !== except && (r.s > at || (r.s === at && r.ord > except.ord))) { r.s += d; r.e += d; }
      }
    }

    // What the reader's edit covered before it happened (typing just before
    // the stop leaves the caret inside it, but is not typing in it).
    let before = null;
    textarea.addEventListener('beforeinput', (e) => {
      let a = textarea.selectionStart;
      let b = textarea.selectionEnd;
      if (a === b && /^delete.*Backward$/.test(e.inputType)) a = Math.max(0, a - 1);
      else if (a === b && /^delete.*Forward$/.test(e.inputType)) b++;
      before = [a, b];
    });
    let held = false; // edit() mirrors once its own change is in

    /**
     * After an edit: the current stop grew or shrank by what was typed in it,
     * and its other places get the same text. Typing outside it ends the snippet.
     */
    function mirror() {
      const pre = before;
      before = null;
      if (!stops || held) return;
      if (pre && !inStop(pre[0], pre[1])) { stops = null; return; }
      const value = textarea.value;
      const delta = value.length - stops.len;
      const group = stops.groups[stops.idx];
      const cur = group[0];
      const pos = textarea.selectionStart;
      if (pos < cur.s || pos > cur.e + delta || textarea.selectionEnd > cur.e + delta) { stops = null; return; }
      const oldEnd = cur.e;
      cur.e += delta;
      shiftStops(oldEnd, delta, cur);
      const typed = value.slice(cur.s, cur.e);
      for (const r of group.slice(1)) {
        if (textarea.value.slice(r.s, r.e) === typed) continue;
        const d = typed.length - (r.e - r.s);
        const end = r.e;
        textarea.setRangeText(typed, r.s, r.e, 'preserve');
        r.e = r.s + typed.length;
        shiftStops(end, d, r);
      }
      stops.len = textarea.value.length;
    }

    function nextStop() {
      if (!stops) return false;
      mirror(); // (nothing to do when every edit came with an input event)
      if (!stops) return false;
      const cur = stops.groups[stops.idx][0];
      const pos = textarea.selectionStart;
      // Give up if the cursor has wandered away from the current stop.
      if (pos < cur.s || pos > cur.e) { stops = null; return false; }
      if (stops.idx >= stops.groups.length - 1) { stops = null; return false; }
      stops.idx++;
      const group = stops.groups[stops.idx];
      textarea.setSelectionRange(group[0].s, group[0].e);
      if (stops.idx >= stops.groups.length - 1 && group.length < 2) stops = null;
      return true;
    }

    // --- math delimiters: $ $, $$ $$, \( \), \[ \] ----------------------------

    /** Replace [from, to) with text, keeping the browser's undo history where possible. */
    function edit(from, to, text, caretStart, caretEnd) {
      const expected = textarea.value.slice(0, from) + text + textarea.value.slice(to);
      textarea.setSelectionRange(from, to);
      // A snippet's other places follow once the change is in (mirroring
      // during the command would look like the command had failed).
      if (stops && !inStop(from, to)) stops = null; // an edit outside the stop ends the snippet
      held = !!stops;
      try {
        if (from !== to || text) document.execCommand(text ? 'insertText' : 'delete', false, text);
      } catch (err) { /* fall back below */ }
      held = false;
      before = null;
      const done = textarea.value === expected;
      if (!done) {
        textarea.value = expected;
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
      }
      textarea.setSelectionRange(caretStart, caretEnd == null ? caretStart : caretEnd);
      if (done && stops) {
        const was = textarea.value;
        mirror();
        if (textarea.value !== was) textarea.dispatchEvent(new Event('input', { bubbles: true }));
      }
    }

    /** Is the character at `pos` preceded by an odd number of backslashes? */
    function escapedAt(v, pos) {
      let n = 0;
      while (pos - 1 - n >= 0 && v[pos - 1 - n] === '\\') n++;
      return n % 2 === 1;
    }

    function inComment(v, pos) {
      const line = v.slice(v.lastIndexOf('\n', pos - 1) + 1, pos);
      for (let i = 0; i < line.length; i++) {
        if (line[i] === '\\') { i++; continue; }
        if (line[i] === '%') return true;
      }
      return false;
    }

    /**
     * Tab right before a closing delimiter ($, $$, \\), \\], }, ), ]) jumps past
     * it. At the start of a line Tab still indents.
     */
    function tabOut() {
      const v = textarea.value;
      const s = textarea.selectionStart;
      if (s !== textarea.selectionEnd) return false;
      const lineStart = v.lastIndexOf('\n', s - 1) + 1;
      if (!v.slice(lineStart, s).trim()) return false;
      const m = /^(\$\$|\$|\\\)|\\\]|\\\}|\\rangle|\\rvert|\\rVert|[})\]])/.exec(v.slice(s, s + 8));
      if (!m) return false;
      textarea.setSelectionRange(s + m[0].length, s + m[0].length);
      lastPair = null;
      return true;
    }

    let lastPair = null; // where the last $|$ was auto-inserted

    /** Auto-close and step over math delimiters. Returns true if it handled the key. */
    function pairKey(e) {
      if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return false;
      const v = textarea.value;
      const s = textarea.selectionStart;
      const en = textarea.selectionEnd;
      if (inComment(v, s)) return false;
      const sel = v.slice(s, en);
      if (e.key === '$') {
        if (escapedAt(v, s)) return false; // typing \$
        if (s !== en) { edit(s, en, '$' + sel + '$', s + 1, en + 1); return true; }
        if (v[s] === '$') {
          // A second $ right after an auto-inserted $|$ makes it $$|$$;
          // otherwise step over the closing $.
          if (lastPair && lastPair.pos === s && lastPair.value === v) {
            lastPair = null;
            edit(s, s, '$$', s + 1);
          } else textarea.setSelectionRange(s + 1, s + 1);
          return true;
        }
        edit(s, s, '$$', s + 1);
        lastPair = { pos: s + 1, value: textarea.value };
        return true;
      }
      if (e.key === '(' || e.key === '[') {
        if (!escapedAt(v, s)) return false; // only right after an unescaped backslash
        const close = e.key === '(' ? '\\)' : '\\]';
        if (s !== en) { edit(s, en, e.key + sel + close, s + 1, en + 1); return true; }
        edit(s, s, e.key + close, s + 1);
        return true;
      }
      if ((e.key === ')' || e.key === ']') && s === en && escapedAt(v, s) && v.startsWith('\\' + e.key, s)) {
        // Typing \) right before the auto-inserted \) steps over it.
        edit(s - 1, s + 2, '\\' + e.key, s + 1);
        return true;
      }
      if (e.key === 'Backspace' && s === en && s > 0) {
        // Deleting the opening of an empty pair deletes the closing too.
        if (v.slice(s - 2, s + 2) === '$$$$' && !escapedAt(v, s - 2)) { edit(s - 2, s + 2, '', s - 2); return true; }
        if (v[s - 1] === '$' && v[s] === '$' && v[s - 2] !== '$' && v[s + 1] !== '$' && !escapedAt(v, s - 1)) { edit(s - 1, s + 1, '', s - 1); return true; }
        const two = v.slice(s - 2, s);
        if ((two === '\\(' && v.startsWith('\\)', s)) || (two === '\\[' && v.startsWith('\\]', s))) {
          if (!escapedAt(v, s - 2)) { edit(s - 2, s + 2, '', s - 2); return true; }
        }
      }
      return false;
    }

    textarea.addEventListener('input', () => {
      if (document.activeElement === textarea) show();
    });
    textarea.addEventListener('keydown', (e) => {
      const open = items.length && popup && !popup.hidden && popup.owner === textarea;
      if (open) {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          active = (active + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length;
          drawPopup();
        } else if (e.key === 'Enter' || e.key === 'Tab') {
          accept(active);
        } else if (e.key === 'Escape') {
          close();
        } else return;
        e.preventDefault();
        e.stopImmediatePropagation();
        return;
      }
      if (pairKey(e)) {
        e.preventDefault();
        e.stopImmediatePropagation();
        return;
      }
      if (e.key === 'Tab' && !e.shiftKey && (nextStop() || tabOut())) {
        e.preventDefault();
        e.stopImmediatePropagation();
      } else if (e.key === ' ' && e.ctrlKey) {
        e.preventDefault();
        show();
      }
    }, true);
    textarea.addEventListener('blur', close);
    // a click inside the current stop (to fix a letter of the name) keeps the snippet
    textarea.addEventListener('click', () => { close(); if (!inStop(textarea.selectionStart, textarea.selectionEnd)) stops = null; });

    return { refresh, close };
  }

  /** Viewport coordinates of character `pos` in a textarea. */
  function caretXY(textarea, pos) {
    const m = document.createElement('div');
    const cs = getComputedStyle(textarea);
    for (const p of ['font', 'lineHeight', 'letterSpacing', 'tabSize', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
      'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth', 'boxSizing', 'wordBreak', 'overflowWrap']) {
      m.style[p] = cs[p];
    }
    Object.assign(m.style, { position: 'fixed', visibility: 'hidden', whiteSpace: 'pre-wrap', top: '0', left: '-10000px', width: textarea.clientWidth + 'px', borderStyle: 'solid' });
    m.textContent = textarea.value.slice(0, pos);
    const mark = document.createElement('span');
    mark.textContent = '\u200b';
    m.appendChild(mark);
    document.body.appendChild(m);
    const r = textarea.getBoundingClientRect();
    const x = r.left + mark.offsetLeft - textarea.scrollLeft;
    const y = r.top + mark.offsetTop - textarea.scrollTop;
    const h = mark.offsetHeight;
    m.remove();
    return { x, y, h };
  }

  root.TeXglassEditor = { attach, highlight };
})(typeof self !== 'undefined' ? self : this);
