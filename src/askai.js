/*
 * askAI: ask a chatbot about a passage of the paper, with no API key and no
 * server. The highlight bar (src/margin.js) gets an askAI button; it builds a
 * prompt from the selected text and what the reader would need to make sense
 * of it, copies it, and offers to open Claude or ChatGPT with it.
 *
 * The prompt holds, in this order:
 *  - the paper's title (and its arXiv link, when there is one) and where the
 *    passage is (section, the result or proof it sits in);
 *  - the passage, with its formulas as LaTeX ($…$, \[…\]);
 *  - the paragraph around it, when the passage is only part of one;
 *  - the statement it belongs to (in a proof: the result being proved);
 *  - the definitions that statement rests on and the notation its formulas
 *    use, in the paper's own words (src/insight.js contextOf);
 *  - the results and equations it refers to;
 *  - the question: explain, why is it true, in simpler terms, or the reader's own.
 *
 * There is no TeXglass server: the prompt goes to the clipboard, and the
 * Claude / ChatGPT buttons open the chat in a new tab, filled in through ?q=
 * when the prompt is short enough for a link (so that site gets the prompt
 * with the request, as the panel says), otherwise left for the reader to
 * paste. If the clipboard refuses, the whole prompt shows in the panel.
 *
 * When the built-in AI assistant (src/assistant.js) is set up with the reader's
 * own key, the panel also offers Ask assistant, which sends the same prompt to
 * that chat instead (to the provider the reader chose there).
 *
 *   const ask = TeXglassAskAI.attach({
 *     doc,                              // the rendered document
 *     insight: () => insight,           // optional: src/insight.js, for definitions and notation
 *     title: () => 'Paper title',       // optional
 *     link: () => 'https://arxiv.org/abs/…', // optional
 *     write(text) -> Promise,           // optional; defaults to the clipboard
 *     open(url) {},                     // optional; defaults to window.open
 *     assistant: () => ai | null,       // optional: the AI assistant when it can take a question now
 *                                       // (on, set up, paper may be sent): { ask(prompt, shown) }
 *   });
 *   ask.open(range, rect);              // the reader pressed askAI on a selection
 *
 * prompt() and textOf() work without the panel, for tests.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.TeXglassAskAI = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const QUESTIONS = {
    explain: 'Explain this passage: what it says, why it holds, and how it fits into the argument. Go step by step and fill in any details the authors skip.',
    why: 'Why is this true? Justify each step carefully, filling in any details the authors leave out.',
    simpler: 'Explain this in simpler terms: the idea behind it, the intuition, and a small example if one helps.',
  };
  const CHATS = {
    claude: { name: 'Claude', url: 'https://claude.ai/new', q: 'https://claude.ai/new?q=' },
    chatgpt: { name: 'ChatGPT', url: 'https://chatgpt.com/', q: 'https://chatgpt.com/?q=' },
  };
  // a link longer than this is refused by some servers: the reader pastes instead
  const MAX_LINK = 7000;
  // Never in the prompt: buttons, the converter's helpers, popovers' copies.
  const SKIP = 'button, script, style, .fold-toggle, .uses-btn, .mnote, .qed, .tg-stepmark, .ref-popover, .insight-popover, .tg-hlbar, .tg-margin, .katex-mathml';
  const BLOCK = /^(P|DIV|LI|UL|OL|H1|H2|H3|H4|H5|H6|TABLE|TR|BLOCKQUOTE|PRE|FIGURE|FIGCAPTION|SECTION|HEADER|DL|DT|DD)$/;
  const HEADINGS = 'h1.chapter, h2.section, h3.subsection, h4.subsubsection';

  const clip = (s, n) => (s.length > n ? s.slice(0, n - 1).replace(/\s+\S*$/, '') + ' …' : s);
  const tidy = (s) => s.replace(/[ \t\u00a0]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();

  /** A node (element, fragment) as text, its formulas as LaTeX. */
  function textOf(node) {
    let out = '';
    const walk = (n) => {
      if (n.nodeType === 3) { out += n.nodeValue; return; }
      if (n.nodeType !== 1 && n.nodeType !== 11) return;
      if (n.nodeType === 1) {
        if (n.matches(SKIP)) return;
        if (n.matches('.math[data-tex]')) {
          const tex = n.dataset.tex.trim();
          out += n.classList.contains('math-display') ? `\n\\[ ${tex} \\]\n` : `$${tex}$`;
          return;
        }
        if (n.tagName === 'BR') { out += '\n'; return; }
        if (n.tagName === 'IMG') { out += n.alt ? `[figure: ${n.alt}]` : '[figure]'; return; }
        if (n.tagName === 'svg' || n.tagName === 'SVG') { out += '[diagram]'; return; }
      }
      const block = n.nodeType === 1 && BLOCK.test(n.tagName);
      if (block) out += '\n';
      if (n.nodeType === 1 && n.tagName === 'LI') out += '- ';
      for (const c of n.childNodes) walk(c);
      if (block) out += '\n';
    };
    walk(node);
    return tidy(out);
  }

  const mathOf = (n) => {
    const el = n && (n.nodeType === 1 ? n : n.parentElement);
    return el ? el.closest('.math[data-tex]') : null;
  };

  /** The selected text, whole formulas included when the selection starts or ends inside one. */
  function rangeText(range) {
    const r = range.cloneRange();
    const s = mathOf(r.startContainer);
    const e = mathOf(r.endContainer);
    if (s) r.setStartBefore(s);
    if (e) r.setEndAfter(e);
    return textOf(r.cloneContents());
  }

  const elOf = (n) => (n && n.nodeType === 1 ? n : n && n.parentElement);

  /** The name of a result ("Lemma 2.3 (Key)"). */
  function nameOf(el) {
    const n = el.querySelector('.thm-name');
    const note = el.querySelector('.thm-note');
    const name = n ? n.textContent.trim() : 'Result';
    return note && note.closest('.theorem') === el ? `${name} ${note.textContent.trim()}` : name;
  }

  /** A result's statement without its head ("Lemma 2.3 (Key)."). */
  function bodyOf(el) {
    const c = el.cloneNode(true);
    for (const h of c.querySelectorAll('.thm-head, .thm-head-only')) h.remove();
    return textOf(c);
  }

  /** The section heading before el ("3.2 Main estimates"), or ''. */
  function sectionOf(doc, el) {
    let best = null;
    for (const h of doc.querySelectorAll(HEADINGS)) {
      if (h === el || h.compareDocumentPosition(el) & 4) best = h;
      else break;
    }
    if (!best) return '';
    const num = best.querySelector('.secnum');
    const rest = Array.from(best.childNodes).filter((c) => c !== num).map((c) => c.textContent).join('');
    return tidy(`${num ? num.textContent + ' ' : ''}${rest}`).replace(/\s+/g, ' ');
  }

  /** The result a proof proves: by the dependency graph if there is one, else the result before it. */
  function ownerOf(doc, proof, insight) {
    try {
      const g = insight && insight.graph && insight.graph();
      if (g) {
        const n = g.nodes.find((m) => m.proofs && m.proofs.includes(proof));
        if (n) return n.el;
      }
    } catch (e) { /* no graph: guess */ }
    let last = null;
    for (const t of doc.querySelectorAll('.theorem[id]')) {
      if (t.compareDocumentPosition(proof) & 4) last = t;
      else break;
    }
    return last;
  }

  /** What a link in the passage points at: a result or a displayed equation, or null. */
  function refTarget(doc, a) {
    const id = (a.getAttribute('href') || '').replace(/^#/, '');
    if (!id) return null;
    const t = doc.querySelector(`[id="${id.replace(/["\\]/g, '\\$&')}"]`);
    if (!t) return null;
    return t.closest('.theorem[id]') || t.closest('.math-display') || null;
  }

  /**
   * The prompt for a passage: o = { range, doc, insight, title, link, question, custom }.
   * Returns { text, quote }.
   */
  function prompt(o) {
    const { range, doc } = o;
    const insight = o.insight || null;
    const start = elOf(range.startContainer);
    const quote = rangeText(range);
    const thm = start && start.closest('.theorem[id]');
    const proof = !thm && start && start.closest('.proof');
    const result = thm || (proof ? ownerOf(doc, proof, insight) : null);
    const para = start && start.closest('p, li, .math-display, td, figcaption');
    const parts = [];

    parts.push('I am reading a mathematics paper and would like help understanding a passage from it.');
    const head = [];
    const title = tidy(String(o.title || '')).replace(/\s+/g, ' ');
    if (title) head.push(`Paper: ${title}${o.link ? ` (${o.link})` : ''}`);
    else if (o.link) head.push(`Paper: ${o.link}`);
    const where = [];
    const sec = start ? sectionOf(doc, start) : '';
    if (sec) where.push(`Section ${sec}`);
    if (thm) where.push(`in ${nameOf(thm)}`);
    else if (proof) where.push(result ? `in the proof of ${nameOf(result)}` : 'in a proof');
    if (where.length) head.push(`Where: ${where.join(', ')}`);
    if (head.length) parts.push(head.join('\n'));

    parts.push(`The passage:\n"""\n${clip(quote, 4000)}\n"""`);

    // the paragraph around a short passage, when it says more than the passage
    const around = para && !(result && result === thm && thm.textContent.length < 2500) ? textOf(para) : '';
    if (around && around.length > quote.length + 20 && quote.length < 1500) parts.push(`The paragraph it is in:\n"""\n${clip(around, 2500)}\n"""`);

    if (result) {
      const stmt = textOf(result);
      if (stmt && (!thm || stmt.length > quote.length + 20)) {
        parts.push(`${proof ? 'The statement being proved' : 'The full statement'} (${nameOf(result)}):\n"""\n${clip(stmt, 3000)}\n"""`);
      }
    }

    // in a proof: the proof up to the passage (its end, when long)
    if (proof) {
      const upTo = proof.ownerDocument.createRange();
      upTo.setStart(proof, 0);
      upTo.setEnd(range.endContainer, range.endOffset);
      const e = mathOf(upTo.endContainer);
      if (e) upTo.setEndAfter(e);
      let sofar = textOf(upTo.cloneContents());
      if (sofar.length > Math.max(quote.length, around.length) + 40) {
        if (sofar.length > 3000) sofar = '… ' + sofar.slice(-3000).replace(/^\S*\s/, '');
        parts.push(`The proof up to the passage:\n"""\n${sofar}\n"""`);
      }
    }

    // definitions and notation, as the paper introduces them
    const seenEl = new Set(result ? [result] : []);
    const defs = [];
    const symbols = new Map();
    const take = (ctx) => {
      if (!ctx) return;
      for (const d of ctx.defs || []) if (!seenEl.has(d.el)) { seenEl.add(d.el); defs.push(d.el); }
      for (const s of ctx.symbols || []) if (!symbols.has(s.key)) symbols.set(s.key, s);
    };
    if (insight && insight.contextOf) {
      try {
        if (result) take(insight.contextOf(result));
        const block = proof || para;
        if (block && block !== result) take(insight.contextOf(block));
      } catch (e) { /* no context: the passage alone */ }
    }
    if (defs.length) {
      parts.push('Definitions it relies on:\n' + defs.slice(0, 6).map((el) => `- ${nameOf(el)}: ${clip(bodyOf(el), 1200)}`).join('\n'));
    }
    if (symbols.size) {
      const lines = [];
      for (const s of Array.from(symbols.values()).slice(0, 15)) {
        let said = '';
        try { said = textOf(s.shown()); } catch (e) { said = ''; }
        if (!said) continue;
        lines.push(`- $${s.tex}$${s.where ? ` (${s.where})` : ''}: ${clip(said.replace(/\s+/g, ' '), 400)}`);
      }
      if (lines.length) parts.push('Notation it uses, as the paper introduces it:\n' + lines.join('\n'));
    }

    // what the passage (or its result) refers to
    const refs = [];
    const eqName = new Map(); // a displayed equation -> "(2.1)", as the links name it
    const add = (el, a) => {
      if (el && a && el.classList.contains('math-display') && !eqName.has(el)) eqName.set(el, a.textContent.trim());
      if (!el || seenEl.has(el) || refs.length >= 6) return;
      seenEl.add(el);
      refs.push(el);
    };
    const frag = range.cloneContents();
    for (const a of frag.querySelectorAll ? frag.querySelectorAll('a.ref[href^="#"]') : []) add(refTarget(doc, a), a);
    if (proof) for (const a of proof.querySelectorAll('a.ref[href^="#"]')) add(refTarget(doc, a), a);
    if (result && insight && insight.related) {
      try {
        const r = insight.related(result, { direct: true });
        if (r) for (const el of r.usesEls) add(el);
      } catch (e) { /* no graph */ }
    }
    if (refs.length) {
      parts.push('Results and equations it refers to:\n' + refs.map((el) => {
        if (el.classList.contains('math-display')) {
          const num = eqName.get(el);
          return `- Equation${num ? ' ' + num : ''}: \\[ ${el.dataset.tex ? el.dataset.tex.trim() : textOf(el)} \\]`;
        }
        return `- ${nameOf(el)}: ${clip(bodyOf(el), 1000)}`;
      }).join('\n'));
    }

    const custom = tidy(String(o.custom || ''));
    parts.push(`My question: ${custom || QUESTIONS[o.question] || QUESTIONS.explain}`);
    parts.push('Please use the paper\'s notation, write formulas in LaTeX, and say so when you need to assume something the excerpts above do not give.');
    return { text: parts.join('\n\n'), quote };
  }

  /** The link that opens a chat with the prompt, or the chat alone when it is too long for a link. */
  function chatUrl(chat, text) {
    const c = CHATS[chat];
    const q = c.q + encodeURIComponent(text);
    return q.length <= MAX_LINK ? { url: q, filled: true } : { url: c.url, filled: false };
  }

  // --- the panel -----------------------------------------------------------------------

  function attach(opts) {
    const doc = opts.doc;
    const page = doc.ownerDocument;
    const win = page.defaultView;
    const write = opts.write || ((text) => (win.TeXglassCopyTex && win.TeXglassCopyTex.writeClipboard
      ? win.TeXglassCopyTex.writeClipboard(text)
      : win.navigator.clipboard.writeText(text)));
    const openUrl = opts.open || ((url) => win.open(url, '_blank', 'noopener'));
    const call = (f) => { try { return typeof f === 'function' ? f() : f; } catch (e) { return null; } };

    const panel = page.createElement('div');
    panel.className = 'tg-askai';
    panel.hidden = true;
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'askAI');
    panel.innerHTML =
      '<div class="tg-askai-head"><strong>askAI</strong><span class="tg-askai-status" role="status"></span>' +
      '<button type="button" class="tg-askai-close" aria-label="Close" title="Close (Esc)">×</button></div>' +
      '<div class="tg-askai-quote"></div>' +
      '<div class="tg-askai-qs" role="radiogroup" aria-label="Question">' +
      '<button type="button" role="radio" data-q="explain">Explain</button>' +
      '<button type="button" role="radio" data-q="why">Why is it true?</button>' +
      '<button type="button" role="radio" data-q="simpler">In simpler terms</button></div>' +
      '<textarea class="tg-askai-own" rows="2" placeholder="Or ask your own question…" aria-label="Your own question"></textarea>' +
      '<div class="tg-askai-go">' +
      '<button type="button" class="tg-askai-assistant" hidden>Ask assistant</button>' +
      '<button type="button" class="tg-askai-open" data-chat="claude">Open Claude</button>' +
      '<button type="button" class="tg-askai-open" data-chat="chatgpt">Open ChatGPT</button>' +
      '<button type="button" class="tg-askai-copy">Copy prompt</button></div>' +
      '<textarea class="tg-askai-full" rows="6" readonly hidden aria-label="The prompt: copy it by hand"></textarea>' +
      '<div class="tg-askai-hint">The prompt holds the passage with the statement, definitions and notation around it. ' +
      '<strong>Open Claude</strong> and <strong>Open ChatGPT</strong> send it to that site in the link they open (a long prompt is left for you to paste); ' +
      '<strong>Copy prompt</strong> only copies it, so you can read it before sharing.' +
      '<span class="tg-askai-hint-ai" hidden> <strong>Ask assistant</strong> sends it to the AI assistant\u2019s chat, so to the provider you set it up with.</span></div>';
    page.body.appendChild(panel);
    const $ = (s) => panel.querySelector(s);
    const status = $('.tg-askai-status');
    const own = $('.tg-askai-own');
    const full = $('.tg-askai-full');
    const toAssistant = $('.tg-askai-assistant');
    const assistant = () => { const a = call(opts.assistant); return a && typeof a.ask === 'function' ? a : null; };

    let range = null;
    let question = 'explain';
    let text = '';
    let statusTimer = 0;

    const say = (msg, keep) => {
      status.textContent = msg;
      clearTimeout(statusTimer);
      if (msg && !keep) statusTimer = setTimeout(() => { status.textContent = ''; }, 4000);
    };
    const build = () => {
      const p = prompt({ range, doc, insight: call(opts.insight), title: call(opts.title), link: call(opts.link), question, custom: own.value });
      text = p.text;
      return p;
    };
    /** Copy the prompt: true if it is on the clipboard. If not, the whole prompt shows, selected, to copy by hand. */
    // Each copy has a number: one that settles after a newer one started (VS Code's host
    // answers each on its own) is stale and changes nothing.
    let copies = 0;
    /** Copy the prompt: true if it is on the clipboard, false if not (the prompt then shows), null if a newer copy came since. */
    const copy = () => {
      const n = ++copies;
      const mine = text;
      // written at once, inside the click: a clipboard may want the reader's gesture
      let done;
      try { done = Promise.resolve(write(mine)); } catch (e) { done = Promise.reject(e); }
      return done.then(() => {
        if (n !== copies) return null;
        full.hidden = true;
        say('Prompt copied');
        return true;
      }, () => {
        if (n !== copies) return null;
        full.value = mine;
        full.hidden = false;
        full.focus({ preventScroll: true });
        full.select();
        say('Could not copy: copy the prompt below by hand', true);
        return false;
      });
    };
    const setQuestion = (q) => {
      question = q;
      for (const b of panel.querySelectorAll('[data-q]')) b.setAttribute('aria-checked', String(b.dataset.q === q && !own.value.trim()));
    };

    function place(rect) {
      panel.hidden = false;
      const vw = win.innerWidth;
      const vh = win.innerHeight;
      if (vw < 600) { // a phone: a sheet along the bottom (styles.css)
        panel.classList.add('tg-askai-sheet');
        panel.style.left = '';
        panel.style.top = '';
        return;
      }
      panel.classList.remove('tg-askai-sheet');
      const w = panel.offsetWidth;
      const h = panel.offsetHeight;
      const r = rect || { left: vw / 2, width: 0, top: vh / 3, bottom: vh / 3 };
      const left = Math.max(8, Math.min(r.left + r.width / 2 - w / 2, vw - w - 8));
      let top = r.bottom + 8;
      if (top + h > vh - 8) top = r.top - h - 8;
      if (top < 8) top = Math.max(8, vh - h - 8);
      panel.style.left = left + 'px';
      panel.style.top = top + 'px';
    }

    function open(r, rect) {
      if (!r) return;
      range = r.cloneRange();
      own.value = '';
      full.hidden = true;
      setQuestion('explain');
      const p = build();
      $('.tg-askai-quote').textContent = `“${clip(p.quote.replace(/\s+/g, ' '), 160)}”`;
      // Ask assistant only while the assistant can take it (on, a key set, a paper it may read)
      toAssistant.hidden = $('.tg-askai-hint-ai').hidden = !assistant();
      place(rect);
      copy();
      const first = panel.querySelector('.tg-askai-go button:not([hidden])');
      if (first && !(win.matchMedia && win.matchMedia('(pointer: coarse)').matches)) first.focus({ preventScroll: true });
    }
    function close() {
      panel.hidden = true;
      range = null;
    }

    panel.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.classList.contains('tg-askai-close')) return close();
      if (b.dataset.q) {
        own.value = '';
        setQuestion(b.dataset.q);
        build();
        copy();
      } else if (b.dataset.chat) {
        build();
        const { url, filled } = chatUrl(b.dataset.chat, text);
        // always on the clipboard too: a chat that ignores ?q=, or a prompt too long for a link
        const name = CHATS[b.dataset.chat].name;
        copy().then((ok) => {
          if (ok === null) return; // a newer copy decides what the panel says
          if (!ok) say(filled ? `Opening ${name}. The clipboard refused: the prompt is below` : `Opening ${name}: copy the prompt below and paste it there`, true);
          else say(filled ? `Opening ${name}…` : `Opening ${name}: paste the prompt there`);
        });
        openUrl(url);
      } else if (b.classList.contains('tg-askai-assistant')) {
        const a = assistant();
        if (!a) { b.hidden = $('.tg-askai-hint-ai').hidden = true; say('The assistant is not available now', false); return; }
        const p = build();
        const custom = own.value.trim();
        const label = custom || { explain: 'Explain', why: 'Why is it true?', simpler: 'In simpler terms' }[question] || 'Explain';
        const shown = `askAI · ${label}\n“${clip(p.quote.replace(/\s+/g, ' '), 200)}”`;
        const r = a.ask(text, shown, range?.startContainer);
        if (r) close();
        else say('The assistant is not available now');
      } else if (b.classList.contains('tg-askai-copy')) {
        build();
        copy();
      }
    });
    own.addEventListener('input', () => setQuestion(question));
    own.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        build();
        copy();
      }
    });
    page.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !panel.hidden) close();
    });
    page.addEventListener('pointerdown', (e) => {
      if (!panel.hidden && !panel.contains(e.target) && !(e.target.closest && e.target.closest('.tg-hlbar'))) close();
    });

    return { open, close, panel, prompt: () => text };
  }

  return { attach, prompt, textOf, chatUrl, QUESTIONS, CHATS };
});
