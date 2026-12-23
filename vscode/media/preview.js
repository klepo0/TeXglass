/*
 * The TeXglass preview inside VS Code. It receives the rendered blocks from the
 * extension, keeps the DOM of blocks that did not change, and reports where
 * it is scrolled to (as a source line) so the editor can follow, and back.
 */
/* global acquireVsCodeApi */
(function () {
  'use strict';

  const api = acquireVsCodeApi();
  // A message from a replaced webview must not act on the next paper.
  const documentVersion = Number(document.body.dataset.previewVersion);
  const vscode = {
    postMessage: (m) => api.postMessage(Number.isFinite(documentVersion) ? { ...m, documentVersion } : m),
    getState: () => api.getState(),
    setState: (state) => api.setState(state),
  };
  // Settings (shared/features.js): which reading aids are on, from the texglass.* settings.
  const Features = window.TeXglassFeatures || null;
  let features = {};
  const featureOn = (id) => !Features || Features.on(features, id);
  const preview = document.getElementById('preview');
  const pane = document.getElementById('preview-pane');
  const popover = document.getElementById('ref-popover');
  const status = document.getElementById('status');

  // --- theme ---------------------------------------------------------------------

  // Follow VS Code's colour theme rather than the system one.
  // Unless the texglass.previewTheme setting picks light or dark.
  let forcedTheme = 'auto';
  const applyTheme = () => {
    const dark = document.body.classList.contains('vscode-dark') || document.body.classList.contains('vscode-high-contrast');
    const vsTheme = dark && !document.body.classList.contains('vscode-high-contrast-light') ? 'dark' : 'light';
    document.documentElement.dataset.theme = forcedTheme === 'light' || forcedTheme === 'dark' ? forcedTheme : vsTheme;
  };
  applyTheme();
  new MutationObserver(applyTheme).observe(document.body, { attributes: true, attributeFilter: ['class'] });

  // --- showing blocks ----------------------------------------------------------------

  let shown = []; // [{ html, nodes, line, end }] in document order

  const BLOCK_HEAD = /^<div class="src-block" data-s="\d+" data-e="\d+">/;
  const bodyOf = (html) => html.replace(BLOCK_HEAD, '');

  function toEntries(blocks, lines) {
    if (!blocks.length) return [];
    const tpl = document.createElement('template');
    tpl.innerHTML = blocks.join('<!--b-->');
    const entries = blocks.map((html, k) => ({ html, nodes: [], range: lines[k] }));
    let k = 0;
    for (const node of Array.from(tpl.content.childNodes)) {
      if (node.nodeType === 8 && node.data === 'b') k++;
      else entries[k].nodes.push(node);
    }
    return entries;
  }

  /** The block element of an entry that carries a source range, if any. */
  const blockOf = (entry) => entry.nodes.find((n) => n.nodeType === 1 && n.classList.contains('src-block')) || null;

  /**
   * Show `blocks` in the preview, keeping the DOM of blocks that did not
   * change. While a block is open for editing in place, the blocks inside its
   * source range go to the edit box's own preview and the rest are laid out
   * around it (as in the web viewer's Edit mode).
   */
  function show(blocks, lines) {
    if (!blocks.length) {
      blocks = ['<p class="empty-doc">This document is empty.</p>'];
      lines = [null];
    }
    let outside = blocks;
    let outLines = lines;
    let groups = null; // with the box open: 'b'efore or 'a'fter it, per outside block
    const inside = [];
    if (editing) {
      outside = [];
      outLines = [];
      groups = [];
      let group = 'b';
      blocks.forEach((html, k) => {
        const m = BLOCK_HEAD_NUM.exec(html);
        if (m) {
          const bs = Number(m[1]);
          if (bs >= editing.s && bs < Math.max(editing.e, editing.s + 1)) { inside.push(html); group = 'a'; return; }
          group = bs < editing.s ? 'b' : 'a';
        }
        outside.push(html);
        outLines.push(lines[k]);
        groups.push(group);
      });
    }
    const old = shown;
    // With the box open, a block is kept only on its own side of the box (a
    // kept node does not move across it: a copy of the next paragraph pasted
    // above the box is a new block there).
    const boxed = editing && editing.el.parentNode === preview;
    const sideOf = (entry) => {
      const node = entry.nodes[0];
      if (!boxed || !node || node.parentNode !== preview) return null;
      return editing.el.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_PRECEDING ? 'b' : 'a';
    };
    const same = (entry, k) => {
      if (entry.html !== outside[k] && bodyOf(entry.html) !== bodyOf(outside[k])) return false;
      const side = groups ? sideOf(entry) : null;
      return !side || side === groups[k];
    };
    let p = 0;
    while (p < old.length && p < outside.length && same(old[p], p)) p++;
    let q = 0;
    while (q < old.length - p && q < outside.length - p && same(old[old.length - 1 - q], outside.length - 1 - q)) q++;
    // Kept blocks may have moved in the source: their offsets follow.
    const keep = (entry, k) => {
      if (entry.html !== outside[k]) {
        const m = BLOCK_HEAD_NUM.exec(outside[k]);
        const el = m && blockOf(entry);
        if (el) { el.dataset.s = m[1]; el.dataset.e = m[2]; }
      }
      entry.html = outside[k];
      entry.range = outLines[k];
      return entry;
    };
    for (let k = 0; k < p; k++) keep(old[k], k);
    for (let k = 1; k <= q; k++) keep(old[old.length - k], outside.length - k);
    for (const entry of old.slice(p, old.length - q)) entry.nodes.forEach((n) => n.remove());
    const fresh = toEntries(outside.slice(p, outside.length - q), outLines.slice(p, outside.length - q));
    const tail = old.slice(old.length - q);
    const firstNode = (entries) => (entries.length && entries[0].nodes.length ? entries[0].nodes[0] : null);
    if (!editing) {
      const ref = firstNode(tail.filter((e) => e.nodes.length));
      for (const entry of fresh) entry.nodes.forEach((n) => preview.insertBefore(n, ref));
    } else {
      // New blocks go on their side of the box.
      const tailGroups = groups.slice(groups.length - q);
      if (!editing.el.parentNode) preview.appendChild(editing.el);
      const beforeRef = firstNode(tail.filter((e, k) => tailGroups[k] === 'b' && e.nodes.length)) || editing.el;
      const afterRef = firstNode(tail.filter((e, k) => tailGroups[k] === 'a' && e.nodes.length));
      fresh.forEach((entry, k) => {
        const ref = groups[p + k] === 'b' ? beforeRef : afterRef;
        entry.nodes.forEach((n) => preview.insertBefore(n, ref));
      });
      const insideHtml = inside.join('\n');
      if (insideHtml !== editing.insideHtml) {
        editing.insideHtml = insideHtml;
        editing.inside = toEntries(inside, inside.map(() => null));
        editing.previewEl.replaceChildren(...editing.inside.flatMap((e) => e.nodes));
      }
    }
    shown = old.slice(0, p).concat(fresh, tail);
    findAnchors();
  }

  function findAnchors() {
    // Blocks with a source range, for scrolling in step with the editor.
    allAnchors = shown.filter((e) => e.range && e.nodes[0] && e.nodes[0].nodeType === 1).map((e) => ({ el: e.nodes[0], line: e.range[0], end: e.range[1], file: e.range[2] || 0, spans: e.range[3] || null }));
    applyFolds();
    markSelection();
    if (margin) margin.refresh();
  }

  // --- editing a block in place (Alt+click) ----------------------------------------

  // The block's LaTeX opens in a box where the block was, with its rendering
  // under it. What is typed goes to the extension, which writes it into the
  // .tex document (so VS Code's undo, save and dirty marker work) and renders
  // again as for any edit.
  const BLOCK_HEAD_NUM = /^<div class="src-block" data-s="(\d+)" data-e="(\d+)">/;
  let editing = null; // { id, s, e, el, textarea, previewEl, inside, insideHtml, aids, context }
  let editTimer = 0;

  function makeBox(m) {
    const el = document.createElement('div');
    el.className = 'inline-editor';
    const head = document.createElement('div');
    head.className = 'inline-where';
    head.textContent = m.where || '';
    const textarea = document.createElement('textarea');
    textarea.spellcheck = false;
    textarea.setAttribute('aria-label', 'LaTeX source of this block');
    const hint = document.createElement('div');
    hint.className = 'inline-hint';
    hint.textContent = 'Edits go straight into the .tex · Type \\ for commands and snippets · Ctrl+S saves · Esc or click outside to finish · ↑/↓ at the edges move between blocks';
    const previewEl = document.createElement('div');
    previewEl.className = 'inline-preview';
    el.append(head, textarea, hint, previewEl);
    const box = { el, textarea, previewEl, context: m.context || '' };
    box.aids = window.TeXglassEditor
      ? window.TeXglassEditor.attach(textarea, { labels: () => lastLabels || {}, source: () => box.context + '\n' + textarea.value, extra: askVsCode })
      : { refresh() {}, close() {} };
    textarea.addEventListener('input', onBoxInput);
    textarea.addEventListener('keydown', onBoxKey);
    return box;
  }

  // VS Code's own suggestions at the box's caret (LaTeX Workshop, .bib keys, …):
  // the text is in the .tex already, so the extension asks the completion
  // providers at that spot of the file. Only while a command or a braced
  // argument is being typed, as the box's own completion.
  const completionWaiting = new Map();
  let completionSeq = 0;
  function askVsCode(value, pos) {
    if (!editing || !/(\\[A-Za-z@]*|\{[^{}\s]*)$/.test(value.slice(Math.max(0, pos - 80), pos))) return null;
    sendBox();
    const req = ++completionSeq;
    vscode.postMessage({ type: 'edit-complete', id: editing.id, req, text: value, pos });
    return new Promise((resolve) => {
      completionWaiting.set(req, resolve);
      setTimeout(() => { if (completionWaiting.delete(req)) resolve(null); }, 2000);
    });
  }

  function openBox(m) {
    if (editing) closeBox(false);
    const box = makeBox(m);
    editing = Object.assign(box, { id: m.id, s: m.s, e: m.e, inside: [], insideHtml: '' });
    box.textarea.value = m.text;
    box.aids.refresh();
    const k = shown.findIndex((entry) => {
      const el = blockOf(entry);
      return el && Number(el.dataset.s) === m.s;
    });
    const top = k >= 0 ? shown[k].nodes[0].getBoundingClientRect().top : null;
    if (k >= 0) {
      const entry = shown[k];
      entry.nodes[0].before(box.el);
      shown.splice(k, 1);
      editing.inside = [entry];
      editing.insideHtml = entry.html;
      box.previewEl.replaceChildren(...entry.nodes);
    } else {
      const next = shown.find((entry) => {
        const el = blockOf(entry);
        return el && Number(el.dataset.s) >= m.s;
      });
      preview.insertBefore(box.el, next ? next.nodes[0] : null);
    }
    findAnchors();
    autosize();
    // the text the reader clicked stays where it was on screen
    if (top != null) {
      ignoreScrollUntil = Math.max(ignoreScrollUntil, Date.now() + 400);
      pane.scrollTop += box.el.getBoundingClientRect().top - top;
    }
    box.textarea.focus({ preventScroll: true });
    const pos = Math.max(0, Math.min(m.caret == null ? 0 : m.caret, box.textarea.value.length));
    box.textarea.setSelectionRange(pos, pos);
  }

  /** Close the box, putting the blocks it shows back in their place. `tell`: let the extension know. */
  function closeBox(tell) {
    if (!editing) return;
    const { el, inside, id, aids } = editing;
    if (tell !== false) sendBox();
    const top = el.getBoundingClientRect().top;
    editing = null;
    if (aids && aids.close) aids.close();
    let at = 0;
    while (at < shown.length && shown[at].nodes.length && el.compareDocumentPosition(shown[at].nodes[0]) & Node.DOCUMENT_POSITION_PRECEDING) at++;
    const nodes = inside.flatMap((entry) => entry.nodes);
    if (el.parentNode) el.replaceWith(...nodes);
    else nodes.forEach((n) => n.remove());
    shown.splice(at, 0, ...inside);
    findAnchors();
    const block = nodes.find((n) => n.nodeType === 1);
    if (block && block.isConnected) {
      ignoreScrollUntil = Math.max(ignoreScrollUntil, Date.now() + 400);
      pane.scrollTop += block.getBoundingClientRect().top - top;
    }
    if (tell !== false) vscode.postMessage({ type: 'edit-close', id });
  }

  /** Send the box's text now (typing sends it a moment after the last key). */
  function sendBox() {
    clearTimeout(editTimer);
    editTimer = 0;
    if (editing) vscode.postMessage({ type: 'edit-change', id: editing.id, text: editing.textarea.value });
  }

  function onBoxInput() {
    autosize();
    clearTimeout(editTimer);
    editTimer = setTimeout(sendBox, 120);
  }

  function autosize() {
    const t = editing.textarea;
    t.style.height = 'auto';
    t.style.height = t.scrollHeight + 2 + 'px';
  }

  function siblingBlock(dir) {
    let node = dir < 0 ? editing.el.previousElementSibling : editing.el.nextElementSibling;
    while (node && !node.classList.contains('src-block')) node = dir < 0 ? node.previousElementSibling : node.nextElementSibling;
    return node;
  }

  function onBoxKey(e) {
    const t = e.target;
    if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) {
      e.preventDefault();
      closeBox();
    } else if ((e.key === 's' || e.key === 'S') && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey) {
      e.preventDefault();
      sendBox();
      vscode.postMessage({ type: 'edit-save', id: editing.id });
    } else if (e.key === 'Tab' && !e.shiftKey && !e.defaultPrevented) {
      e.preventDefault();
      t.setRangeText('  ', t.selectionStart, t.selectionEnd, 'end');
      onBoxInput();
    } else if (e.key === 'ArrowUp' && t.selectionStart === 0 && t.selectionEnd === 0) {
      const prev = siblingBlock(-1);
      if (prev) {
        e.preventDefault();
        sendBox();
        vscode.postMessage({ type: 'edit-open', s: Number(prev.dataset.s), e: Number(prev.dataset.e), fraction: 1 });
      }
    } else if (e.key === 'ArrowDown' && t.selectionStart === t.value.length && t.selectionEnd === t.value.length) {
      const next = siblingBlock(1);
      if (next) {
        e.preventDefault();
        sendBox();
        vscode.postMessage({ type: 'edit-open', s: Number(next.dataset.s), e: Number(next.dataset.e), fraction: 0 });
      }
    }
  }

  // A click outside the box finishes the edit.
  pane.addEventListener('mousedown', (e) => {
    if (editing && e.target !== pane && !editing.el.contains(e.target) && !e.altKey) closeBox();
  });

  // Alt let go after an Alt+click that opened the box must not reach VS Code:
  // in desktop VS Code on Windows and Linux (window.customMenuBarAltFocus) it
  // would take the keyboard to the menu bar, away from the box that just opened,
  // so Esc and typing went nowhere. VS Code hears the webview's keys from a
  // listener on its window; a capture listener there runs first. The extension
  // sets data-alt-menu only where that menu-bar focus exists, so VS Code for the
  // Web, which also clears its "modifier held" state on this keyup, still gets
  // it. Any other Alt release (a bare Alt, an Alt+click that opened nothing)
  // still reaches VS Code.
  const altMenu = document.body.dataset.altMenu === 'true' && !/^Mac|^iP/.test(navigator.platform);
  let altOpened = false;
  window.addEventListener('keydown', (e) => { if (e.key === 'Alt') altOpened = false; }, true);
  window.addEventListener('keyup', (e) => {
    if (e.key === 'Alt' && altOpened) {
      altOpened = false;
      e.stopPropagation();
    }
  }, true);

  // --- the margin: \marginpar and \todo, and the reader's highlights and notes ---------

  // The reader's notes live in a file next to the .tex (paper.texglass.json),
  // which the extension reads and writes; they are anchored by their text.
  let sourceFiles = [];
  let noteSeq = 0;
  const noteWaiting = new Map();
  const margin = window.TeXglassMargin
    ? window.TeXglassMargin.attach({
      pane,
      doc: preview,
      blocks: () => allAnchors,
      files: () => sourceFiles,
      save: (list) => vscode.postMessage({ type: 'annotations', list }),
      // text pinned from the selection bar shows in the Pinned list (the pin at the top right)
      // the pins changed: the pin list and the Pins tab follow (through insight), and Read pinned items
      onPins: () => { try { if (insight && insight.refreshPins) insight.refreshPins(); else if (pinsButton) pinsButton.refresh(); if (picker) picker.pinsChanged(); } catch (e) { /* not set up yet */ } },
      renderNote: (text) => new Promise((resolve) => {
        const id = ++noteSeq;
        noteWaiting.set(id, resolve);
        vscode.postMessage({ type: 'render-note', id, text });
      }),
      study: false,
      onWidth: (w) => vscode.postMessage({ type: 'side-pref', key: 'texglass:margin-width', value: w }),
      onCollapse: (on) => vscode.postMessage({ type: 'side-pref', key: 'texglass:margin-collapsed', value: on }),
      onPadMove: (at) => vscode.postMessage({ type: 'side-pref', key: 'texglass:note-pad', value: at }),
      // askAI on the selection bar: a prompt about the passage for Claude or ChatGPT (src/askai.js)
      onAsk: window.TeXglassAskAI ? (range, rect) => askAI.open(range, rect) : null,
      // a jump to a note opens the folded proof or section around it
      reveal: (el) => reveal(el),
    })
    : null;
  const askAI = window.TeXglassAskAI
    ? window.TeXglassAskAI.attach({
      doc: preview,
      insight: () => insight,
      title: () => { const t = preview.querySelector('.doc-title'); return t ? t.textContent : ''; },
      // the extension host's clipboard and browser: the webview's may not reach them
      // resolves once the host's clipboard took it, rejects if it refused (askAI then shows the prompt)
      write: (text) => new Promise((resolve, reject) => {
        const id = ++noteSeq;
        noteWaiting.set(id, (ok) => (ok ? resolve() : reject(new Error('clipboard refused'))));
        vscode.postMessage({ type: 'copy-tex', text, id });
      }),
      open: (href) => vscode.postMessage({ type: 'open-link', href }),
    })
    : null;

  // --- folding sections and proofs (as in the web viewer) ---------------------------

  // Folds are remembered by the text of the heading or the start of the proof,
  // so they survive edits elsewhere; the extension keeps them between sessions.
  const folded = new Set();
  let hasProofs = false;
  let proofsFolded = false;
  const HEADING = ':scope > h1.part, :scope > h1.chapter, :scope > h2.section, :scope > h3.subsection, :scope > h4.subsubsection';

  /** The heading level of a top-level block, or 0 if it is not a heading. */
  function levelOf(block) {
    if (block.classList.contains('footnotes')) return 1;
    if (!block.classList.contains('src-block')) return 0;
    const h = block.querySelector(HEADING);
    if (h) return Number(h.tagName[1]) + (h.classList.contains('chapter') ? 0.5 : 0);
    return block.querySelector(':scope > .bibliography') ? 2 : 0;
  }

  function toggleButton(key, label) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'fold-toggle';
    b.dataset.key = key;
    b.setAttribute('aria-label', label);
    b.innerHTML = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    return b;
  }

  function applyFolds() {
    // Section headings: a toggle on each, and hide what follows a folded one.
    let hideAt = 0;
    for (const block of Array.from(preview.children)) {
      const lvl = levelOf(block);
      if (hideAt && lvl && lvl <= hideAt) hideAt = 0;
      block.classList.toggle('fold-hidden', !!hideAt);
      const h = lvl && block.querySelector(HEADING);
      if (!h) continue;
      let btn = h.querySelector(':scope > .fold-toggle');
      if (!btn) {
        btn = toggleButton('h:' + h.textContent.trim(), 'Fold or unfold this section');
        h.prepend(btn);
      }
      const isFolded = folded.has(btn.dataset.key);
      h.classList.toggle('folded', isFolded);
      btn.setAttribute('aria-expanded', String(!isFolded));
      if (isFolded && !hideAt) hideAt = lvl;
    }
    // Proofs: fold down to their first line.
    const proofs = Array.from(preview.querySelectorAll('.proof')).filter((p) => !p.closest('.diff-old')); // not an older version's, while comparing
    let n = 0;
    for (const proof of proofs) {
      let btn = proof.querySelector(':scope > p:first-child > .fold-toggle');
      if (!btn) {
        const first = proof.firstElementChild;
        if (!first) continue;
        btn = toggleButton('p:' + proof.textContent.trim().slice(0, 80), 'Fold or unfold this proof');
        first.prepend(btn);
      }
      const isFolded = folded.has(btn.dataset.key);
      proof.classList.toggle('folded', isFolded);
      btn.setAttribute('aria-expanded', String(!isFolded));
      if (isFolded) n++;
    }
    anchors = allAnchors.filter((a) => !a.el.classList.contains('fold-hidden'));
    const has = proofs.length > 0;
    const all = has && n === proofs.length;
    if (has !== hasProofs || all !== proofsFolded) {
      hasProofs = has;
      proofsFolded = all;
      vscode.postMessage({ type: 'proofs', has, folded: all });
    }
  }

  function setFold(key, on) {
    if (on) folded.add(key);
    else folded.delete(key);
  }
  const saveFolds = () => vscode.postMessage({ type: 'folds', keys: Array.from(folded) });

  function foldAllProofs(fold) {
    preview.querySelectorAll('.proof > p:first-child > .fold-toggle').forEach((t) => setFold(t.dataset.key, fold));
    saveFolds();
    applyFolds();
    spyToc();
  }

  /** Unfold whatever hides `el`, so a reference to it can be followed. */
  function reveal(el) {
    let changed = false;
    const proof = el.closest('.proof.folded');
    if (proof) {
      setFold(proof.querySelector('.fold-toggle').dataset.key, false);
      changed = true;
    }
    const block = el.closest('#preview > *');
    if (block && block.classList.contains('fold-hidden')) {
      // Unfold every folded heading above it that still covers it.
      let need = Infinity;
      for (let b = block.previousElementSibling; b; b = b.previousElementSibling) {
        const lvl = levelOf(b);
        if (lvl && lvl < need) {
          const btn = b.querySelector('.fold-toggle');
          if (btn) setFold(btn.dataset.key, false);
          need = lvl;
        }
      }
      changed = true;
    }
    if (changed) {
      saveFolds();
      applyFolds();
    }
  }

  // A click on a toggle, a section heading or a folded proof folds or unfolds it.
  preview.addEventListener('click', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return; // a jump to the source, or editing in place
    const btn = e.target.closest('.fold-toggle');
    const onFormula = !!e.target.closest('.math-copyable .math[data-tex]'); // that click copies it
    const foldedProof = !btn && !onFormula && e.target.closest('.proof.folded');
    const heading = !btn && !onFormula && !e.target.closest('a') && e.target.closest('#preview > .src-block > h1, #preview > .src-block > h2, #preview > .src-block > h3, #preview > .src-block > h4');
    const target = btn || (foldedProof && foldedProof.querySelector('.fold-toggle')) || (heading && heading.querySelector(':scope > .fold-toggle'));
    if (!target) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    setFold(target.dataset.key, !folded.has(target.dataset.key));
    saveFolds();
    applyFolds();
    spyToc();
  });

  // --- contents sidebar ------------------------------------------------------------------

  const tocPane = document.getElementById('toc-pane');
  const tocList = document.getElementById('toc-list');
  const narrow = window.matchMedia('(max-width: 760px)');

  // The text's width: grips on its edges (src/textwidth.js); the extension keeps it
  // for every preview (prefs: textWidth).
  const textWidth = window.TeXglassTextWidth
    ? window.TeXglassTextWidth.attach({
      doc: preview,
      pane,
      store: { get: () => null, set: (value) => vscode.postMessage({ type: 'side-pref', key: 'texglass:text-width', value }) },
      avoid: [tocPane], // the side panel, a drawer over the text in a narrow preview
    })
    : null;
  let tocWanted = !narrow.matches;
  let toc = [];
  let tocKey = '';
  let tocLinks = [];
  let tocJump = 0; // while a jump from the sidebar scrolls, keep its entry highlighted
  let lastLabels = null; // the \label keys of the last render, for Go to
  const escapeHtml = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  function updateToc(items) {
    items = items.slice();
    // The bibliography gets an entry too, where it is in the document (before any appendix).
    const bib = preview.querySelector('.bibliography > h2');
    if (bib && items.length) {
      bib.id = bib.id || 'references';
      const entry = { level: Math.min(...items.map((t) => t.level)), num: '', title: escapeHtml(bib.textContent), id: bib.id };
      const after = items.findIndex((t) => { const h = document.getElementById(t.id); return h && bib.compareDocumentPosition(h) & Node.DOCUMENT_POSITION_FOLLOWING; });
      items.splice(after < 0 ? items.length : after, 0, entry);
    }
    toc = items;
    const key = JSON.stringify(items);
    if (key !== tocKey) {
      tocKey = key;
      const top = Math.min(...items.map((t) => t.level));
      tocList.innerHTML = items
        .map((t) => `<li class="toc-d${Math.min(3, t.level - top)}"><a href="#${escapeHtml(t.id)}" data-id="${escapeHtml(t.id)}">${t.num ? `<span class="toc-num">${escapeHtml(t.num)}</span>` : ''}<span class="toc-title">${t.title}</span></a></li>`)
        .join('');
      tocLinks = Array.from(tocList.querySelectorAll('a'));
    }
    showToc();
  }

  function showToc() {
    tocPane.hidden = !(tocWanted && toc.length);
    spyToc();
  }

  function markToc(current) {
    if (current === tocList.querySelector('a.active')) return;
    tocLinks.forEach((a) => a.classList.toggle('active', a === current));
    if (current) {
      const r = current.getBoundingClientRect();
      const pr = tocPane.getBoundingClientRect();
      if (r.top < pr.top + 40 || r.bottom > pr.bottom - 40) tocPane.scrollTop += r.top - pr.top - pr.height / 3;
    }
  }

  /** Highlight the section at the top of the preview. */
  function spyToc() {
    if (tocPane.hidden || tocList.hidden || !tocLinks.length || Date.now() < tocJump) return;
    const limit = pane.getBoundingClientRect().top + 48;
    let current = null;
    for (const a of tocLinks) {
      const h = document.getElementById(a.dataset.id);
      if (!h || !h.offsetParent) continue;
      if (h.getBoundingClientRect().top <= limit) current = a;
      else break;
    }
    // At the very bottom, the last heading on screen is the current one.
    if (pane.scrollTop + pane.clientHeight >= pane.scrollHeight - 2) {
      for (const a of tocLinks) {
        const h = document.getElementById(a.dataset.id);
        if (h && h.offsetParent && h.getBoundingClientRect().top < pane.getBoundingClientRect().bottom) current = a;
      }
    }
    markToc(current);
  }

  tocList.addEventListener('click', (e) => {
    const a = e.target.closest('a');
    if (!a) return;
    e.preventDefault();
    const target = document.getElementById(a.dataset.id);
    if (!target) return;
    reveal(target);
    TeXglassScroll.to(pane, target);
    markToc(a);
    tocJump = Date.now() + 1000;
    if (narrow.matches) {
      tocWanted = false;
      showToc();
      vscode.postMessage({ type: 'toc', on: false });
    }
  });
  let spyFrame = 0;
  pane.addEventListener('scroll', () => {
    if (!spyFrame) spyFrame = requestAnimationFrame(() => { spyFrame = 0; spyToc(); });
  }, { passive: true });
  pane.addEventListener('scrollend', () => { tocJump = 0; spyToc(); });
  // The X in the panel's head closes it; the Contents button in the editor title bar
  // (TeXglass: Toggle Contents) opens it again.
  document.getElementById('toc-close').addEventListener('click', () => {
    tocWanted = false;
    showToc();
    vscode.postMessage({ type: 'toc', on: false });
  });
  // On a narrow preview the contents open as a drawer; a click elsewhere closes it.
  document.addEventListener('pointerdown', (e) => {
    if (narrow.matches && tocWanted && !tocPane.contains(e.target) && !e.target.closest('#pins-float')) {
      tocWanted = false;
      showToc();
      vscode.postMessage({ type: 'toc', on: false });
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && narrow.matches && tocWanted) {
      tocWanted = false;
      showToc();
      vscode.postMessage({ type: 'toc', on: false });
    }
  });

  // The contents go on the left or the right (the texglass.contentsPosition setting).
  const tocSide = document.getElementById('toc-side');
  function setTocSide(right) {
    document.body.classList.toggle('toc-right', right);
    const label = right ? 'Move the contents to the left' : 'Move the contents to the right';
    tocSide.setAttribute('aria-label', label);
    tocSide.title = label;
  }
  tocSide.addEventListener('click', () => {
    const right = !document.body.classList.contains('toc-right');
    setTocSide(right); // straight away; the setting follows
    vscode.postMessage({ type: 'set-toc-side', value: right ? 'right' : 'left' });
  });

  // --- zoom -----------------------------------------------------------------------------

  // The texglass.zoomIn / zoomOut / resetZoom commands (Ctrl/Cmd +, - and 0,
  // which VS Code runs for keys pressed in here too) scale the document. The
  // level shows in a small box at the bottom left while it is not 100%.
  const zoomFloat = document.getElementById('zoom-float');
  const zoomLevel = document.getElementById('zoom-level');
  let zoomHide = 0;
  const zoom = window.TeXglassZoom
    ? window.TeXglassZoom.create({
      pane,
      document: preview,
      onChange(z) {
        vscode.postMessage({ type: 'zoomed', level: z });
        showZoom(true);
      },
    })
    : null;
  function showZoom(changed) {
    zoomLevel.textContent = zoom.label();
    clearTimeout(zoomHide);
    zoomFloat.hidden = zoom.level === 1 && !changed;
    if (zoom.level === 1 && changed) zoomHide = setTimeout(() => { if (zoom.level === 1) zoomFloat.hidden = true; }, 1500);
  }
  if (zoom) {
    document.getElementById('zoom-in').addEventListener('click', () => zoom.step(1));
    document.getElementById('zoom-out').addEventListener('click', () => zoom.step(-1));
    zoomLevel.addEventListener('click', () => zoom.reset());
    // Ctrl + mouse wheel or a trackpad pinch zooms too.
    pane.addEventListener('wheel', (e) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      zoom.set(zoom.level * Math.exp(-e.deltaY / 300));
    }, { passive: false });
  }

  // --- scrolling in step with the editor -------------------------------------------

  let allAnchors = []; // every block with a source range
  let anchors = []; // those not hidden in a folded section
  let ignoreScrollUntil = 0;
  let readerDone = () => {}; // (set below)

  const topOf = (el) => el.getBoundingClientRect().top - pane.getBoundingClientRect().top + pane.scrollTop;

  /** Where line `line` of source file number `file` is in the preview (a scrollTop), or null. */
  function lineY(line, file) {
    // Blocks from that file (a document can pull in several with \input).
    const anchors = allVisible().filter((a) => a.file === (file || 0));
    if (!anchors.length) return null;
    // Above the first block: the top of the document for the main file, but
    // the start of its part for a file pulled in with \input (an editor that
    // has just opened one is at its first line).
    if (line < anchors[0].line) return file ? Math.max(0, topOf(anchors[0].el) - 8) : 0;
    let lo = 0;
    let hi = anchors.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (anchors[mid].line <= line) lo = mid;
      else hi = mid - 1;
    }
    const a = anchors[lo];
    const next = anchors[lo + 1];
    const top = topOf(a.el);
    let y = top;
    if (line > a.end && next) {
      // Between two blocks: interpolate across the gap.
      const t = (line - a.end) / Math.max(1, next.line - a.end);
      y = top + a.el.offsetHeight + t * (topOf(next.el) - top - a.el.offsetHeight);
    } else {
      y = top + ((line - a.line) / Math.max(1, a.end - a.line + 1)) * a.el.offsetHeight;
    }
    return Math.max(0, y - 8);
  }

  let aimFrame = 0;

  /**
   * Scroll so that line `line` of source file number `file` is at the top.
   * Blocks off screen are drawn at an estimated height (content-visibility in
   * styles.css) and take their real one once scrolled to, which moves the
   * line: aim again for a few frames, until it holds still.
   */
  function scrollToLine(line, file) {
    cancelAnimationFrame(aimFrame);
    let frames = 0;
    let still = 0;
    const aim = () => {
      aimFrame = 0;
      const y = lineY(line, file);
      if (y == null) return;
      const moved = Math.abs(pane.scrollTop - y) > 1;
      if (moved) {
        readerDone();
        pane.scrollTop = y;
      }
      // (a jump to the cursor that was under way ends here: ignoring stops then too)
      ignoreScrollUntil = Math.max(ignoreScrollUntil === Infinity ? 0 : ignoreScrollUntil, Date.now() + 200);
      // the new heights show a frame or two later; stop once it has held for three
      still = moved ? 0 : still + 1;
      if (still < 3 && ++frames < 20) aimFrame = requestAnimationFrame(aim);
    };
    aim();
  }
  // The reader scrolling the preview themselves (wheel, scroll keys, a touch
  // swipe, dragging the scroll bar): that takes over from aiming, and their
  // scrolls go to the editor even while the preview redraws (see the scroll
  // listener below). A click or a key that does not scroll counts for nothing,
  // and the preview moving itself (scrollToLine, showLine) clears it (readerDone).
  let userUntil = 0;
  let userHeld = false;
  const byReader = () => userHeld || Date.now() < userUntil;
  const readerScrolls = (ms) => {
    userUntil = Date.now() + ms;
    cancelAnimationFrame(aimFrame);
    aimFrame = 0;
  };
  readerDone = () => { userUntil = 0; userHeld = false; scrollByReader = false; };
  const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);
  // (Ctrl/Cmd + wheel, and a pinch, zoom instead: see zoom.js)
  pane.addEventListener('wheel', (e) => { if (e.deltaY && !e.ctrlKey && !e.metaKey) readerScrolls(400); }, { passive: true });
  pane.addEventListener('touchmove', () => readerScrolls(800), { passive: true }); // a swipe glides on after the finger lifts
  pane.addEventListener('keydown', (e) => {
    if (!SCROLL_KEYS.has(e.key) || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.target.closest && e.target.closest('input, textarea, select, [contenteditable]')) return;
    readerScrolls(600);
  });
  // only a press on the scroll bar itself (to the right of the content) drags the pane
  pane.addEventListener('mousedown', (e) => {
    if (e.target !== pane || e.offsetX < pane.clientWidth) return;
    userHeld = true;
    readerScrolls(400);
  }, { passive: true });
  window.addEventListener('mouseup', () => {
    if (!userHeld) return;
    userHeld = false;
    userUntil = Date.now() + 200;
  }, { passive: true });

  const allVisible = () => anchors;

  // --- jumping to the cursor (forward sync) -----------------------------------------

  let syncMark = null;

  /** Bring line `line` of source file number `file` to the middle of the preview and light it up. */
  function showLine(line, file) {
    const own = allAnchors.filter((a) => a.file === (file || 0));
    if (!own.length) return;
    let lo = 0;
    let hi = own.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (own[mid].line <= line) lo = mid;
      else hi = mid - 1;
    }
    let a = own[lo];
    // On a blank line or a comment between two blocks: whichever is nearer.
    const next = own[lo + 1];
    if (line > a.end && next && next.line - line < line - a.end) a = next;
    // Unfold a section or proof that hides it.
    reveal(a.el);
    const proof = a.el.querySelector('.proof.folded');
    if (proof) reveal(proof);
    if (syncMark) syncMark.remove();
    // A band at that line's share of the block (the whole block when it is
    // short). Sizes are in % so they hold while the block gets its real height.
    const mark = document.createElement('div');
    mark.className = 'sync-mark';
    const n = a.end - a.line + 1;
    if (n > 3) {
      const t = Math.max(0, Math.min(1, (line - a.line + 0.5) / n));
      mark.style.top = `calc(${(t * 100).toFixed(2)}% - 0.8em)`;
      mark.style.height = '1.6em';
    }
    a.el.appendChild(mark);
    syncMark = mark;
    setTimeout(() => {
      if (syncMark === mark) syncMark = null;
      mark.remove();
    }, 5000);
    // (A far target is jumped to, with only a short glide at the end.)
    TeXglassScroll.to(pane, mark, {
      align: 'center',
      history: false, // following the editor is not a jump to come back from
      done() {
        if (syncMark === mark) ignoreScrollUntil = Date.now() + 150;
      },
    });
    readerDone();
    // The editor stays where it is: this scroll is not one to follow. (Set
    // after starting it, as starting it ends a jump that was under way.)
    ignoreScrollUntil = Infinity;
  }

  // --- the editor's selection ------------------------------------------------------

  // Text selected in the editor lights up the blocks it covers (a box around
  // each), and the box goes away when the selection does. Kept across
  // re-renders: findAnchors puts it back on the new blocks.
  let selection = null; // [{ file, from, to }] lines, from the extension

  function markSelection() {
    const want = new Set();
    if (selection) {
      for (const r of selection) {
        for (const a of allAnchors) {
          // (a block made from more than one file has its lines in each: see fileSpans in extension.js)
          const spans = a.spans || [[a.line, a.end, a.file]];
          if (spans.some(([from, to, file]) => file === r.file && from <= r.to && to >= r.from)) want.add(a.el);
        }
      }
    }
    for (const el of preview.querySelectorAll(':scope > .editor-sel')) if (!want.has(el)) el.classList.remove('editor-sel');
    for (const el of want) el.classList.add('editor-sel');
  }

  /** The source file and line at the top of the preview. */
  function lineAtTop() {
    if (!anchors.length) return { line: 0, file: 0 };
    const y = pane.scrollTop + 8;
    let lo = 0;
    let hi = anchors.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (topOf(anchors[mid].el) <= y) lo = mid;
      else hi = mid - 1;
    }
    const a = anchors[lo];
    const h = a.el.offsetHeight || 1;
    const t = Math.max(0, Math.min(1, (y - topOf(a.el)) / h));
    return { line: a.line + t * (a.end - a.line + 1), file: a.file };
  }

  let scrollFrame = 0;
  let scrollByReader = false;
  pane.addEventListener('scroll', () => {
    const reader = byReader();
    if (!reader && Date.now() < ignoreScrollUntil) return;
    scrollByReader = scrollByReader || reader;
    if (scrollFrame) return;
    scrollFrame = requestAnimationFrame(() => {
      scrollFrame = 0;
      const at = lineAtTop();
      vscode.postMessage({ type: 'scroll', line: at.line, file: at.file, user: scrollByReader });
      scrollByReader = false;
    });
  }, { passive: true });

  // Ctrl+click (Cmd+click on a Mac) or double-click goes to that spot in the
  // source. The extension finds it from the block's source range, the word
  // that was clicked and how far into the block it is.
  function whereClicked(e) {
    const anchor = anchors.find((a) => a.el.contains(e.target));
    if (!anchor) return null;
    const block = anchor.el;
    const msg = { type: 'reveal-at', s: Number(block.dataset.s), e: Number(block.dataset.e), line: anchor.line };
    const math = e.target.closest('.katex');
    if (math) {
      const ann = math.querySelector('annotation');
      msg.tex = ann ? ann.textContent.trim() : '';
      return msg;
    }
    let node = null;
    let offset = 0;
    if (document.caretPositionFromPoint) {
      const p = document.caretPositionFromPoint(e.clientX, e.clientY);
      if (p) { node = p.offsetNode; offset = p.offset; }
    } else if (document.caretRangeFromPoint) {
      const r = document.caretRangeFromPoint(e.clientX, e.clientY);
      if (r) { node = r.startContainer; offset = r.startOffset; }
    }
    if (!node || node.nodeType !== 3 || !block.contains(node)) {
      const r = block.getBoundingClientRect();
      msg.fraction = Math.max(0, Math.min(1, (e.clientY - r.top) / (r.height || 1)));
      return msg;
    }
    const range = document.createRange();
    range.selectNodeContents(block);
    range.setEnd(node, offset);
    msg.fraction = range.toString().length / Math.max(1, block.textContent.length);
    msg.head = (/[\p{L}\p{N}]{1,16}$/u.exec(node.data.slice(0, offset)) || [''])[0];
    msg.tail = (/^[\p{L}\p{N}]{0,16}/u.exec(node.data.slice(offset)) || [''])[0];
    return msg;
  }

  function goToSource(e) {
    const msg = whereClicked(e);
    if (!msg) return false;
    vscode.postMessage(msg);
    return true;
  }

  // A single click on a formula copies its LaTeX. It waits out the double-click
  // time, so a double-click (jump to the source) does not copy.
  const copier = window.TeXglassCopyTex
    ? window.TeXglassCopyTex.attach({
      roots: [preview, popover],
      delay: 300,
      labels: true, // and a click on a theorem's name copies its \label key
      write: (text) => vscode.postMessage({ type: 'copy-tex', text }),
    })
    : null;

  preview.addEventListener('dblclick', (e) => {
    if (e.target.closest('a')) return;
    goToSource(e);
  });

  // --- links and reference previews -----------------------------------------------------

  preview.addEventListener('click', (e) => {
    if (editing && editing.el.contains(e.target) && !editing.previewEl.contains(e.target)) return; // typing in the box
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
      // Alt+click: edit this block's LaTeX right here
      const msg = whereClicked(e);
      if (!msg) return;
      e.preventDefault();
      hidePopover();
      sendBox();
      msg.type = 'edit-open';
      vscode.postMessage(msg);
      if (altMenu) altOpened = true;
      return;
    }
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey) {
      e.preventDefault();
      hidePopover();
      goToSource(e);
      return;
    }
    const a = e.target.closest('a[href]');
    if (!a) return;
    const href = a.getAttribute('href');
    e.preventDefault();
    if (!href.startsWith('#')) {
      vscode.postMessage({ type: 'open-link', href });
      return;
    }
    const target = document.getElementById(decodeURIComponent(href.slice(1)));
    if (!target) return;
    jumpTo(target);
  });

  // o.onBack: Back reopens what the jump came from (the dependency map)
  function jumpTo(target, o) {
    hidePopover();
    reveal(target);
    TeXglassScroll.to(pane, target, { align: 'center', onBack: o && o.onBack });
    target.classList.remove('flash');
    void target.offsetWidth;
    target.classList.add('flash');
  }

  // Citation previews (shared/cite.js). The webview may not reach the network,
  // so the extension does the lookups and sends the answers back.
  const pendingJson = new Map();
  let jsonId = 0;
  const cites = window.TeXglassCite
    ? window.TeXglassCite.create({
      getJson: (url) => new Promise((resolve, reject) => {
        const id = ++jsonId;
        pendingJson.set(id, { resolve, reject });
        vscode.postMessage({ type: 'fetch-json', id, url });
      }),
      openArxiv: (id, goto) => vscode.postMessage({ type: 'open-arxiv', id, goto }),
      openLink: (href) => vscode.postMessage({ type: 'open-link', href }),
      // "[12, Theorem 4.1]": the extension fetches the cited paper from arXiv and converts it
      loadPaper: (arxiv) => new Promise((resolve, reject) => {
        const id = ++jsonId;
        pendingJson.set(id, { resolve, reject });
        vscode.postMessage({ type: 'cited-paper', id, arxiv });
      }),
    })
    : null;
  // Formulas and pictures TeXglass could not draw, drawn by the reader's own LaTeX:
  // the extension compiles them (texglass.localTex) and sends PDFs, shown as images.
  const pendingTex = new Map();
  let fallbackId = 0;
  let texPreamble = ''; // the document's preamble, from the extension with each render
  const texFallback = window.TeXglassTexFallback
    ? window.TeXglassTexFallback.create({
      root: preview,
      preamble: () => texPreamble,
      request: (pieces) => new Promise((resolve) => {
        const id = ++fallbackId;
        pendingTex.set(id, resolve);
        vscode.postMessage({ type: 'tex-fallback', id, pieces });
      }),
      onChange: () => { if (insight) insight.invalidate(); },
    })
    : null;
  window.addEventListener('message', (e) => {
    const m = e.data;
    if (!m || m.type !== 'tex-fallback' || !pendingTex.has(m.id)) return;
    const resolve = pendingTex.get(m.id);
    pendingTex.delete(m.id);
    const pdfs = m.pdfs || [];
    resolve((m.results || []).map((r) => (r && pdfs[r.pdf] ? Object.assign({}, r, { pdf: pdfs[r.pdf] }) : null)));
  });
  // .pdf and .eps figures, which the webview cannot show as they are: drawn (PDF
  // with pdf.js, EPS with the PostScript interpreter) and kept per file version.
  const drawnFigures = new Map(); // figure URL -> Promise of an object URL, or null
  const latin1 = (bytes) => {
    let out = '';
    for (let i = 0; i < bytes.length; i += 8192) out += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
    return out;
  };
  /** A .pdf or .eps figure drawn as an image Blob, or null. */
  async function figureImage(src, kind) {
    try {
      const blob = await (await fetch(src)).blob();
      if (kind === 'pdf') return window.TeXglassPdf ? await window.TeXglassPdf.toImage(blob) : null;
      const r = window.TeXglassEps ? window.TeXglassEps.toSvg(latin1(new Uint8Array(await blob.arrayBuffer()))) : null;
      return r ? new Blob([r.svg], { type: 'image/svg+xml' }) : null;
    } catch (e) {
      return null;
    }
  }
  async function drawFigure(src, kind) {
    const image = await figureImage(src, kind);
    return image ? URL.createObjectURL(image) : null;
  }
  /**
   * A document's HTML ready for an e-book (src/epub.js): every figure as a
   * data: URL, PDF and EPS figures drawn as images first, and the diagrams
   * drawn, since e-readers do not run this page's scripts.
   */
  async function prepareEpub(html) {
    const box = document.createElement('template');
    box.innerHTML = html;
    const toDataUrl = (blob) => new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result);
      r.onerror = () => reject(r.error);
      r.readAsDataURL(blob);
    });
    const done = new Map();
    for (const img of box.content.querySelectorAll('img')) {
      const src = img.getAttribute('src') || '';
      if (!src || src.startsWith('data:')) continue;
      if (!done.has(src)) {
        done.set(src, (async () => {
          const kind = /\.pdf(\?|$)/i.test(src) ? 'pdf' : /\.e?ps(\?|$)/i.test(src) ? 'eps' : null;
          const blob = kind ? await figureImage(src, kind) : await (await fetch(src)).blob();
          return blob ? toDataUrl(blob) : null;
        })().catch(() => null));
      }
      const data = await done.get(src);
      if (data) img.setAttribute('src', data);
    }
    let out = box.innerHTML;
    if (window.TeXglassEpub && /class="tg-diagram/.test(out)) out = await window.TeXglassEpub.drawDiagrams(out, document);
    return out;
  }
  function drawFigures() {
    for (const img of preview.querySelectorAll('img.graphic')) {
      const src = img.getAttribute('src') || '';
      const kind = /\.pdf(\?|$)/i.test(src) ? 'pdf' : /\.e?ps(\?|$)/i.test(src) ? 'eps' : null;
      if (!kind) continue;
      if (!drawnFigures.has(src)) drawnFigures.set(src, drawFigure(src, kind));
      drawnFigures.get(src).then((url) => {
        if (url && img.getAttribute('src') === src) img.src = url;
      });
    }
  }

  // Comparing with an older version (TeXglass: Compare with Last Commit / Another
  // Version…): the extension sends what changed with each render (src/diff.js).
  let diffView = null;
  let diffLabels = '';
  function showChanges(c) {
    const labels = c ? JSON.stringify(c.labels) : '';
    if (diffView && (!c || labels !== diffLabels)) {
      diffView.destroy();
      diffView = null;
    }
    if (!c || !window.TeXglassDiff) return;
    if (!diffView) {
      diffLabels = labels;
      diffView = TeXglassDiff.view({
        root: preview,
        labels: c.labels,
        onExit: () => vscode.postMessage({ type: 'compare-stop' }),
        jump: (el) => TeXglassScroll.to(pane, el, { align: 'center' }),
      });
    }
    diffView.apply(c);
  }

  window.addEventListener('message', (e) => {
    const m = e.data;
    if (!m || (m.type !== 'json' && m.type !== 'cited-paper') || !pendingJson.has(m.id)) return;
    const p = pendingJson.get(m.id);
    pendingJson.delete(m.id);
    if (m.ok) p.resolve(m.type === 'json' ? m.json : m.html);
    else p.reject(Object.assign(new Error(m.error || 'Request failed'), m.status ? { status: m.status } : {}));
  });

  // The popover stays open while the pointer is on the link or on the popover
  // itself, so a long preview can be scrolled. It closes a moment after the
  // pointer has left both.
  const HIDE_DELAY = 250;
  // References, citations and footnote marks.
  const PREVIEW_LINKS = 'a.ref, .cite a, sup.fn a';
  let hideTimer = null;
  let popoverLink = null;
  function hidePopover() {
    clearTimeout(hideTimer);
    popover.hidden = true;
    popoverLink = null;
  }
  function hidePopoverSoon() {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(hidePopover, HIDE_DELAY);
  }
  // Where a reference is cited (shared/mentions.js): on its number in the
  // reference list, and in a citation's preview; a click on a line jumps there.
  const MENTION_ANCHOR = window.TeXglassMentions ? TeXglassMentions.ANCHOR : null;
  function mentionsFor(target, exclude) {
    if (!window.TeXglassMentions || !target || !target.closest('.bibliography') || !preview.contains(target)) return null;
    if (Features && !featureOn('citePreviews')) return null;
    return TeXglassMentions.note(target, preview, { exclude, go: (el) => jumpTo(el) });
  }
  function showMentions(label) {
    clearTimeout(hideTimer);
    if (popoverLink === label && !popover.hidden) return;
    const list = mentionsFor(label.parentElement, null);
    if (!list) return;
    popoverLink = label;
    const body = document.createElement('div');
    body.className = 'ref-popover-body';
    body.appendChild(list);
    popover.replaceChildren(body);
    popover.hidden = false;
    placePopover(label, body);
  }
  preview.addEventListener('mouseover', (e) => {
    const a = e.target.closest(PREVIEW_LINKS);
    if (!a) {
      const label = MENTION_ANCHOR && e.target.closest(MENTION_ANCHOR);
      if (label) showMentions(label);
      return;
    }
    if (Features && !featureOn(Features.previewKind(a))) return; // switched off in Settings
    const target = document.getElementById(a.getAttribute('href').slice(1));
    if (!target || target.contains(a)) return;
    showPopover(a, target);
  });
  function showPopover(a, target) {
    clearTimeout(hideTimer);
    if (popoverLink === a && !popover.hidden) return;
    popoverLink = a;
    const body = document.createElement('div');
    body.className = 'ref-popover-body';
    let node = target;
    if (node.classList.contains('caption') && node.parentElement.tagName === 'FIGURE') node = node.parentElement;
    if (node.tagName === 'LI' && node.parentElement && node.parentElement.closest('.footnotes')) {
      // A footnote: its text, without the list number or the back link.
      const note = document.createElement('div');
      note.className = 'fn-preview';
      node.childNodes.forEach((c) => note.appendChild(c.cloneNode(true)));
      note.querySelectorAll('.fn-back').forEach((el) => el.remove());
      note.querySelectorAll('[id]').forEach((el) => el.removeAttribute('id'));
      body.appendChild(note);
    } else if (/^H[1-6]$/.test(node.tagName)) {
      const p = document.createElement('p');
      const b = document.createElement('strong');
      b.innerHTML = node.innerHTML;
      p.appendChild(b);
      body.appendChild(p);
    } else {
      const clone = node.cloneNode(true);
      clone.removeAttribute('id');
      clone.querySelectorAll('[id]').forEach((el) => el.removeAttribute('id'));
      // A result cited in a proof: its hypotheses and conclusion, with boxes to tick (shared/hypotheses.js).
      const split = hypotheses && featureOn('hypotheses') && hypotheses.viewFor(target, a, clone);
      body.appendChild(split || clone);
    }
    // a result or numbered equation can be pinned from its preview (it joins the Pinned list)
    const refPin = insight && insight.pinButtonFor && insight.pinButtonFor(target);
    if (refPin) body.prepend(refPin);
    const destination = insight && insight.setDestinationFor && insight.setDestinationFor(target);
    if (destination) body.prepend(destination);
    const used = insight && insight.usedByNote(target);
    if (used) body.appendChild(used);
    // A citation: the cited paper's title and abstract, looked up by the extension now.
    const cited = cites && featureOn('citeLookup') && cites.noteFor(target, { link: a, results: featureOn('citedResults'), onChange: () => { if (popoverLink === a && !popover.hidden) placePopover(a, body); } });
    if (cited) body.appendChild(cited);
    // the other places that cite the same reference
    const elsewhere = mentionsFor(target, a);
    if (elsewhere) body.appendChild(elsewhere);
    popover.replaceChildren(body);
    popover.hidden = false;
    placePopover(a, body);
  }
  function placePopover(a, body) {
    let width = Math.min(560, window.innerWidth - 32);
    popover.style.width = width + 'px';
    // Widen it, up to the window, for a display that is wider than that, so the
    // formula and its equation number fit without scrolling.
    let extra = 0;
    body.querySelectorAll('.math-display, .tg-diagram').forEach((el) => {
      extra = Math.max(extra, el.scrollWidth - el.clientWidth);
    });
    if (extra > 0) {
      width = Math.min(width + extra + 2, window.innerWidth - 32);
      popover.style.width = width + 'px';
    }
    // below or above, whichever fits; capped to the window and scrolled when it fits on neither side
    TeXglassPopover.place(popover, a);
  }
  preview.addEventListener('mouseout', (e) => {
    const a = e.target.closest(PREVIEW_LINKS) || (MENTION_ANCHOR && e.target.closest(MENTION_ANCHOR));
    if (!a || popover.hidden || a.contains(e.relatedTarget)) return;
    if (popover.contains(e.relatedTarget)) return; // moving into the popover
    hidePopoverSoon();
  });
  popover.addEventListener('mouseenter', () => clearTimeout(hideTimer));
  popover.addEventListener('mouseleave', (e) => {
    if (popoverLink && popoverLink.contains(e.relatedTarget)) return;
    hidePopoverSoon();
  });
  popover.addEventListener('click', (e) => {
    const a = e.target.closest('a[href]');
    if (!a) return;
    e.preventDefault();
    const href = a.getAttribute('href');
    if (!href.startsWith('#')) {
      vscode.postMessage({ type: 'open-link', href });
      return;
    }
    const target = document.getElementById(decodeURIComponent(href.slice(1)));
    if (target) jumpTo(target);
  });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !popover.hidden) hidePopover();
  });

  // --- back and forward -------------------------------------------------------------

  // Each jump (a reference, Contents, the map, Go to, the next note…) remembers
  // where you were: the Back button over the preview goes back there. Alt+Left
  // and Alt+Right are the texglass.back / texglass.forward commands, which VS
  // Code runs for keys pressed in here too (so they are not VS Code's own Go Back).
  const viewHistory = window.TeXglassScroll && TeXglassScroll.history ? TeXglassScroll.history(pane) : null;

  // --- find and go to ----------------------------------------------------------------

  // Opened by the texglass.find / texglass.goTo commands (Ctrl+F, Ctrl+G), which
  // VS Code runs for keys pressed in here too, so no key handling of our own.
  const finder = window.TeXglassFind
    ? window.TeXglassFind.attach({
      root: preview,
      scroller: pane,
      reveal,
      onJump: hidePopover,
      labels: () => lastLabels, // Go to by \label key
      // Uses tab: pick a result, see what it uses and what uses it, or show only one side
      onFocus: (el, o) => { if (insight) insight.focus(el, (o && o.dir) || 'both', { at: o && o.at }); },
      pinSet: (el) => (insight && insight.pinAsSet ? insight.pinAsSet(el, 'uses') : null),
      related: (el, o) => (insight ? insight.related(el, o) : null),
      // or search by use ("Lemma 2 but not Assumption A"), and show only what it finds
      uses: (q) => (insight ? insight.searchUses(q) : null),
      onUses: (q, el) => { if (insight) insight.showUses(q, { at: el }); },
    })
    : null;

  function selectedText() {
    const s = String(window.getSelection()).trim();
    return s && s.length <= 100 && !/\n/.test(s) ? s : null;
  }

  // --- messages from the extension ----------------------------------------------------

  function setStatus(text) {
    status.textContent = text || '';
    status.hidden = !text;
  }

  window.addEventListener('message', (e) => {
    const m = e.data;
    switch (m.type) {
      case 'doc':
        const sameDoc = (vscode.getState() || {}).uri === m.uri;
        if (!sameDoc) {
          if (viewHistory) viewHistory.clear();
          if (texFallback) texFallback.reset();
          editing = null;
          shown = [];
          allAnchors = [];
          anchors = [];
          preview.replaceChildren();
        }
        // the same document keeps what the preview remembers about it (pinned notation, …)
        vscode.setState(sameDoc ? Object.assign({}, vscode.getState(), { uri: m.uri }) : { uri: m.uri });
        if (insight && insight.refreshPins && !sameDoc) insight.refreshPins();
        break;
      case 'render': {
        sourceFiles = m.files || [];
        // the edit box closed in the extension (another document, the block went away)
        if (editing && (!m.editing || m.editing.id !== editing.id)) closeBox(false);
        if (editing) { editing.s = m.editing.s; editing.e = m.editing.e; }
        if (insight && m.defs !== undefined) insight.setDefinitions(m.defs);
        if (diffView) diffView.clear(); // marks come off before the blocks change
        if (texFallback && !m.texFallback && preview.querySelector('[data-tg-texfallback]')) {
          // the reader's LaTeX was turned off: TeXglass's own rendering again, everywhere
          texFallback.reset();
          shown = [];
          preview.replaceChildren();
        }
        // The blocks change under the reader: the scrolling that causes (the
        // browser keeping the text on screen in place, blocks taking their
        // real height) is not the reader's, so the editor does not follow it.
        ignoreScrollUntil = Math.max(ignoreScrollUntil, Date.now() + 400);
        show(m.blocks, m.lines);
        drawFigures();
        texPreamble = m.texPreamble || '';
        if (texFallback && m.texFallback) texFallback.refresh();
        if (insight) insight.invalidate();
        if (picker) picker.refresh();
        if (cites) cites.decorate(preview); // "Open in TeXglass" on bibliography entries on arXiv
        updateToc(m.toc || []);
        lastLabels = m.labels || null;
        if (progress) progress.refresh();
        if (steps) steps.refresh();
        if (params) params.refresh();
        showChanges(m.compare || null);
        const n = m.warnings.length;
        setStatus(n ? `${n} warning${n > 1 ? 's' : ''}` : '');
        status.title = m.warnings.join('\n');
        vscode.postMessage({ type: 'shown', blocks: shown.length, math: preview.querySelectorAll('.katex').length });
        if (coachWanted && shown.length) { coachWanted = false; setTimeout(startCoach, 700); }
        break;
      }
      case 'error':
        if (editing) closeBox(false);
        shown = [];
        allAnchors = [];
        anchors = [];
        preview.replaceChildren();
        preview.insertAdjacentHTML('beforeend', '<pre class="render-error"></pre>');
        preview.firstChild.textContent = m.text;
        if (margin) margin.refresh();
        setStatus('Render failed');
        break;
      case 'prefs':
        folded.clear();
        (m.folds || []).forEach((k) => folded.add(k));
        if (typeof m.toc === 'boolean') tocWanted = m.toc && !narrow.matches;
        if (margin && m.marginWidth) margin.setWidth(m.marginWidth);
        if (margin) margin.setCollapsed(!!m.marginCollapsed);
        if (textWidth) textWidth.set(window.TeXglassTextWidth.parse(m.textWidth), false);
        if (margin && m.notePad) margin.setPadAt(m.notePad);
        if (insight && m.notationOrder) insight.setNotationOrder(m.notationOrder);
        if (insight && typeof m.notationUsedPinned === 'boolean') insight.setUsedPinned(m.notationUsedPinned);
        if (insight && typeof m.mapLocked === 'boolean') insight.setLocked(m.mapLocked);
        if (side) {
          if (m.sideWidth) side.setWidth(m.sideWidth);
          if (m.sideTab) side.show(m.sideTab);
        }
        applyFolds();
        showToc();
        if (m.coach) coachWanted = true;
        break;
      case 'coach':
        startCoach();
        break;
      case 'toggle-toc':
        tocWanted = !tocWanted;
        showToc();
        vscode.postMessage({ type: 'toc', on: tocWanted });
        break;
      case 'zoom':
        if (zoom) {
          zoom.set(window.TeXglassZoom.parse(m.level), true);
          showZoom(false);
        }
        break;
      case 'zoom-step':
        if (zoom) {
          if (m.dir) zoom.step(m.dir);
          else zoom.reset();
          showZoom(true);
        }
        break;
      case 'toc-side':
        setTocSide(m.value === 'right');
        break;
      case 'fold-proofs':
        foldAllProofs(m.fold);
        break;
      case 'margin-jump':
        if (margin) { if (m.dir < 0) margin.previous(); else margin.next(); }
        break;
      case 'click-to-copy':
        if (copier) copier.setEnabled(m.on);
        break;
      case 'theme':
        forcedTheme = m.value;
        applyTheme();
        break;
      case 'look': {
        const root = document.documentElement.dataset;
        root.look = m.look;
        root.paper = m.paper;
        root.hand = m.hand;
        root.handMath = m.handMath;
        root.ink = m.ink;
        root.inkTexture = m.inkTexture;
        if (contrast && m.contrast) contrast.set(m.contrast);
        if (settingsPanel && settingsPanel.isOpen()) settingsPanel.refresh();
        break;
      }
      case 'my-hand': {
        // the reader's own handwriting font (texglass.notes.handwriting "mine"), sent as CSS with the font inside
        let style = document.getElementById('tg-my-hand');
        if (!m.css) { if (style) style.remove(); delete document.documentElement.dataset.handHas; break; }
        if (!style) {
          style = document.createElement('style');
          style.id = 'tg-my-hand';
          document.head.appendChild(style);
        }
        if (style.textContent !== m.css) style.textContent = m.css;
        if (m.has) document.documentElement.dataset.handHas = m.has;
        else delete document.documentElement.dataset.handHas;
        break;
      }
      case 'print':
        window.print();
        break;
      case 'print-handout': // VS Code for the Web: print the handout here
        if (picker) picker.printHandout(() => window.print());
        break;
      case 'print-view': {
        // Read pinned items prints its handout (the pins in order, with notes and what they rest on)
        if (picker && picker.mode() === 'view') { handout('print'); break; }
        // Printing in the browser: which blocks show now (a selection, or Hide the rest)
        let view = null;
        try { view = window.TeXglassPick ? window.TeXglassPick.snapshot(preview) : null; } catch (e) { view = null; }
        vscode.postMessage({ type: 'print', view });
        break;
      }
      case 'pick':
        // with pins: show them; without: pin some first
        if (picker) { if (insight && insight.pinCount()) picker.show(); else picker.start(); }
        break;
      case 'toggle-theme':
        // Switch away from what is showing now, whatever chose it.
        vscode.postMessage({ type: 'set-theme', value: document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark' });
        break;
      case 'status':
        setStatus(m.text);
        break;
      case 'insight':
        // Show Notation Index / Show Dependency Map: that tab of the side panel
        if (side) {
          tocWanted = true;
          showToc();
          side.show(m.tab);
          vscode.postMessage({ type: 'toc', on: true });
        } else if (insight) insight.open(m.tab);
        break;
      case 'larger-map':
        // Show Larger Dependency Map (also the M key in the preview)
        if (insight) insight.open('deps');
        break;
      case 'notation-hover':
        if (insight) insight.setHover(m.on);
        break;
      case 'features':
        features = m.prefs || {};
        applyFeatures();
        break;
      case 'show-settings':
        if (settingsPanel) settingsPanel.open();
        break;
      case 'tex-rendered': {
        const done = texWaiting.get(m.id);
        texWaiting.delete(m.id);
        if (done) done(m.html);
        break;
      }
      case 'history':
        if (viewHistory) viewHistory[m.dir < 0 ? 'back' : 'forward']();
        break;
      case 'find':
        if (finder) finder.open(m.mode, m.mode === 'find' ? selectedText() : null);
        break;
      case 'find-step':
        if (finder && finder.isOpen()) finder[m.dir < 0 ? 'prev' : 'next']();
        else if (finder) finder.open('find');
        break;
      case 'annotations':
        if (margin) margin.setAnnotations(m.list);
        // the hypothesis checker's ticks come with the notes
        hypTicks = new Set((Array.isArray(m.list) ? m.list : []).filter((a) => a && a.kind === 'check').map((a) => a.id));
        break;
      case 'study':
        if (margin) margin.setStudy(m.on);
        break;
      case 'notes-summary':
      case 'notes-cleared': {
        // answers to the Settings panel's "Your notes" section (askHost)
        const done = hostAnswers.get(m.id);
        hostAnswers.delete(m.id);
        if (done) done(m);
        break;
      }
      case 'progress':
        if (progress) progress.setMap(m.map);
        break;
      case 'map-edits':
        // the reader's changes to the map, from paper.texglass.json or another machine
        mapEdits = m.map && typeof m.map === 'object' ? m.map : {};
        if (insight) insight.refreshEdits();
        break;
      case 'reading-progress':
        if (progress) progress.setEnabled(m.on);
        break;
      case 'epub-prepare': // Export to EPUB: figures inside, diagrams drawn
        prepareEpub(m.html).then(
          (html) => vscode.postMessage({ type: 'epub-prepared', id: m.id, html }),
          () => vscode.postMessage({ type: 'epub-prepared', id: m.id, html: null })
        );
        break;
      case 'note-html': {
        const done = noteWaiting.get(m.id);
        noteWaiting.delete(m.id);
        if (done) done(m.html);
        break;
      }
      case 'copied': {
        const done = noteWaiting.get(m.id);
        noteWaiting.delete(m.id);
        if (done) done(!!m.ok);
        break;
      }
      case 'live-html': {
        const done = noteWaiting.get(m.id);
        noteWaiting.delete(m.id);
        if (done) done(m.html);
        break;
      }
      case 'edit-source':
        openBox(m);
        break;
      case 'edit-completions': {
        const done = completionWaiting.get(m.req);
        completionWaiting.delete(m.req);
        if (done) done(m.list && m.list.length ? { from: m.from, list: m.list } : null);
        break;
      }
      case 'edit-end':
        if (editing && editing.id === m.id) closeBox(false);
        break;
      case 'scroll-to':
        scrollToLine(m.line, m.file);
        break;
      case 'show-line':
        showLine(m.line, m.file);
        break;
      case 'selection':
        selection = m.ranges && m.ranges.length ? m.ranges : null;
        markSelection();
        break;
      default:
    }
  });

  // --- notation and dependencies -------------------------------------------------------

  // Resting on a formula shows where its notation comes from; the commands
  // TeXglass: Show Notation Index and Show Dependency Map open the panel. All of
  // it is read from the page when first needed, never while rendering. The
  // extension draws the index's symbols with the document's macros.
  const texWaiting = new Map();
  let texId = 0;
  let mapEdits = {}; // the reader's changes to the map (pins, own links…), from the extension

  const insight = window.TeXglassInsight
    ? window.TeXglassInsight.attach({
      root: preview,
      jump: (el, o) => jumpTo(el, o),
      renderTex: (texs) => new Promise((resolve) => {
        const id = ++texId;
        texWaiting.set(id, resolve);
        vscode.postMessage({ type: 'render-tex', id, texs });
      }),
      onHoverChange: (on) => vscode.postMessage({ type: 'set-notation-hover', on }),
      onNotationOrder: (order) => vscode.postMessage({ type: 'side-pref', key: 'texglass:notation-order', value: order }),
      // pinned notation rows, kept with this preview's document
      pins: {
        get: () => ((vscode.getState && vscode.getState()) || {}).notationPins || [],
        set: (keys) => { if (vscode.setState) vscode.setState(Object.assign({}, vscode.getState() || {}, { notationPins: keys })); },
      },
      onUsedPinned: (on) => vscode.postMessage({ type: 'side-pref', key: 'texglass:notation-used-pinned', value: on }),
      statusOf: (el) => (progress ? progress.statusOf(el) : null),
      // "What does this use?" and a search by use show in Read pinned items, as a temporary pin set
      picker: () => { try { return picker; } catch (e) { return null; } },
      onEditSearch: () => { if (finder) finder.open('uses'); }, // "Change search" on a search by use
      // pins, hidden results, own links, layout and saved maps: kept by the
      // extension with the reader's notes (paper.texglass.json), synced with them
      edits: {
        get: () => mapEdits,
        set: (map) => { mapEdits = map; vscode.postMessage({ type: 'map-edits', map }); },
      },
      onLock: (on) => vscode.postMessage({ type: 'side-pref', key: 'texglass:map-locked', value: on }),
      showPinned: () => { if (picker) picker.show(); },
      onPinsChange: () => { if (picker) picker.pinsChanged(); },
    })
    : null;

  // Show pinned results (TeXglass: Show Pinned Results…): pin results and
  // numbered equations, see only those. Print asks the extension, which prints
  // in the browser what is shown here (see 'print-view').
  const picker = window.TeXglassPick
    ? window.TeXglassPick.attach({
      root: preview,
      jump: (el) => jumpTo(el),
      // pinned results and equations (with what their pins bring along), and the paragraphs holding pinned text
      items: insight ? () => insight.pinnedEls().concat(margin && margin.pinnedTextEls ? margin.pinnedTextEls() : []) : undefined,
      isOn: insight ? (el) => insight.isPinned(el) : undefined,
      toggle: insight ? (el) => insight.togglePin(el) : undefined,
      clear: insight ? () => insight.unpinAll() : undefined,
      sheet: insight && window.TeXglassPins ? () => TeXglassPins.sheet(insight, margin) : undefined,
      hasOrder: insight ? () => insight.hasPinOrder() : undefined,
      onVisit: insight ? (el, key) => insight.visitPin(key || insight.keyOfEl(el)) : undefined,
      proofsOf: (el) => {
        const n = insight && insight.graph().byEl.get(el);
        return n ? n.proofs : null;
      },
      // what a pinned result rests on: definitions and notation, folded under it
      context: insight && insight.contextOf ? (el) => insight.contextOf(el) : undefined,
      renderSymbols: insight ? (box) => insight.renderSymbols(box) : undefined,
      // Print and EPUB make a handout of the view (the pins in order, with notes and what
      // they rest on); the extension prints it in the browser, or saves the e-book
      print: () => handout('print'),
      epub: window.TeXglassEpub ? () => handout('epub') : undefined,
      onStart: () => hidePopover(),
      // the Pins tab (and the pin's list) follow the view on screen
      onView: () => { try { if (pinsTabPanel) pinsTabPanel.refresh(); if (pinsButton) pinsButton.refresh(); } catch (e) { /* not set up yet */ } },
    })
    : null;
  let pinsTabPanel = null; // the side panel's Pins tab
  /** Send the handout of Read pinned items to the extension: figures inside, diagrams drawn. */
  async function handout(as) {
    if (!picker) return;
    try {
      const h = await picker.handout({ ids: as === 'epub' });
      const html = await prepareEpub(h.html);
      vscode.postMessage({ type: 'handout', as, html, title: h.title });
    } catch (e) {
      vscode.postMessage({ type: 'print-request' }); // print the view as it shows instead
    }
  }

  // Once something is pinned, a pin at the top right shows how many, and lists them
  // all (results and equations on the map, rows in the Notation tab) to jump to.
  const pinsButton = window.TeXglassPins && insight
    ? window.TeXglassPins.attach({
      button: document.getElementById('pins-float'),
      insight,
      margin,
      root: preview,
      toc: tocList,
      jump: (el) => jumpTo(el),
      showPinned: picker ? () => picker.show() : undefined,
      readSet: picker ? (name) => TeXglassPins.readSet(picker, insight, margin, name) : undefined,
      view: () => TeXglassPins.viewOf(picker),
      viewAct: (a, el) => TeXglassPins.viewAct(picker, a, el),
      hideWhenEmpty: true,
      onOpen: () => hidePopover(),
      // the pin opens the side panel's Pins tab (the list under the pin only when the panel cannot show)
      openTab: window.TeXglassPins.tabOpener ? window.TeXglassPins.tabOpener({
        get side() { return side; },
        shown: () => !tocPane.hidden,
        setShown: (on) => { tocWanted = on; showToc(); return !tocPane.hidden === on; },
      }) : undefined,
    })
    : null;

  // A result cited in a proof previews as its hypotheses and conclusion; the
  // ticks are kept by the extension with the reader's notes (paper.texglass.json)
  // and sync with them.
  let hypTicks = new Set();
  const hypotheses = window.TeXglassHypotheses
    ? window.TeXglassHypotheses.attach({
      root: preview,
      isChecked: (id) => hypTicks.has(id),
      setChecked: (id, on, info) => {
        if (on) hypTicks.add(id); else hypTicks.delete(id);
        vscode.postMessage({ type: 'check', id, on, info });
      },
      prefs: {
        get: (k) => ((vscode.getState && vscode.getState()) || {})[k] || null,
        set: (k, v) => { if (vscode.setState) vscode.setState(Object.assign({}, vscode.getState() || {}, { [k]: v })); },
      },
      onChange: () => { if (popoverLink && !popover.hidden) placePopover(popoverLink, popover.firstElementChild); },
    })
    : null;

  // The side panel's tabs (Contents, Map, Notation) and its draggable divider;
  // the extension keeps the tab and the width (prefs: sideTab, sideWidth).
  const side = window.TeXglassInsight
    ? window.TeXglassInsight.sidePanel({
      pane: tocPane,
      head: tocPane.querySelector('.toc-pane-head'),
      list: tocList,
      insight,
      store: {
        get: () => null,
        set: (key, value) => vscode.postMessage({ type: 'side-pref', key, value }),
      },
      onJump: () => { if (narrow.matches) { tocWanted = false; showToc(); } },
      // Back after "Read result" on the Map tab: the panel opens again
      onReturn: () => { if (tocPane.hidden) { tocWanted = true; showToc(); } },
      onTab: (tab) => { if (tab === 'toc') spyToc(); },
      // the Pins tab: the pin sets on top, the pin list under them (shared/pins.js)
      pinsTab: window.TeXglassPins && insight ? (body) => (pinsTabPanel = window.TeXglassPins.panel({
        body, insight, margin, jump: (el) => jumpTo(el),
        // while What does this use? is on, the tab shows what it shows
        view: () => TeXglassPins.viewOf(picker),
        viewAct: (a, el) => TeXglassPins.viewAct(picker, a, el),
        showPinned: picker ? () => picker.show() : undefined,
        readSet: picker ? (name) => TeXglassPins.readSet(picker, insight, margin, name) : undefined,
      readSet: picker ? (name) => TeXglassPins.readSet(picker, insight, margin, name) : undefined,
        pinMore: picker ? () => picker.start() : undefined,
        onJump: () => { if (narrow.matches) { tocWanted = false; showToc(); } },
      })) : undefined,
    })
    : null;

  // Reading progress (src/progress.js): the extension keeps the statuses with the
  // paper's notes (name.texglass.json, Settings Sync, the gist).
  var progress = window.TeXglassProgress
    ? window.TeXglassProgress.attach({
      root: preview,
      pane: tocPane,
      list: tocList,
      insight,
      jump: (el) => { jumpTo(el); if (narrow.matches) { tocWanted = false; showToc(); } },
      onChange: (map) => vscode.postMessage({ type: 'progress', map }),
    })
    : null;

  // Stepping through a proof (shared/steps.js): "Step through" by each proof, one
  // piece at a time. Esc closes a preview before it stops the stepping.
  var steps = window.TeXglassSteps
    ? window.TeXglassSteps.attach({
      root: preview,
      enabled: featureOn('proofSteps'),
      reveal,
      previewOpen: () => !popover.hidden,
      dismissPreview: hidePopover,
    })
    : null;
  // Live parameters (shared/params.js): sliders for a paper's \tgparam. The
  // extension draws each formula or picture again with the new values.
  var params = window.TeXglassParams
    ? window.TeXglassParams.attach({
      root: preview,
      render: (piece, values) => new Promise((resolve) => {
        const id = ++noteSeq;
        noteWaiting.set(id, resolve);
        vscode.postMessage({ type: 'render-live', id, piece, values });
      }),
    })
    : null;

  // --- settings: switching reading aids on or off ------------------------------------
  // The panel changes the texglass.* settings; the extension sends them back ('features').

  function applyFeatures() {
    if (Features && insight) insight.setFeatures(Features.insightParts(features));
    if (Features && side && side.setTabs) side.setTabs(Features.sideTabs(features));
    if (steps) steps.setEnabled(featureOn('proofSteps'));
    if (popoverLink && !popover.hidden && Features && !featureOn(Features.previewKind(popoverLink))) hidePopover();
    if (settingsPanel && settingsPanel.isOpen()) settingsPanel.refresh();
  }
  // Asking the extension and waiting for its answer (it posts back the same id).
  const hostAnswers = new Map();
  let hostAsked = 0;
  function askHost(msg) {
    const id = ++hostAsked;
    return new Promise((resolve) => {
      hostAnswers.set(id, resolve);
      vscode.postMessage(Object.assign({}, msg, { id }));
    });
  }
  // Contrast (shared/contrast.js): the texglass.contrast setting, on <html> at first, then in 'look'.
  const Contrast = window.TeXglassContrast || null;
  const contrast = Contrast ? Contrast.attach({ doc: document, level: document.documentElement.dataset.contrast }) : null;
  const settingsPanel = Features
    ? Features.panel({
      web: false, // the AI assistant is not in VS Code
      contrast: contrast ? {
        levels: Contrast.LEVELS,
        get: () => contrast.get(),
        set: (id) => { contrast.set(id); vscode.postMessage({ type: 'set-contrast', value: id }); },
      } : null,
      // clearing the reader's notes: the extension keeps them, so it does the work
      notes: {
        summary: (scope) => askHost({ type: 'notes-summary', scope }).then((a) => a.text || ''),
        clear: (scope, parts) => askHost({ type: 'clear-notes', scope, parts }).then((a) => {
          if (a.error) throw new Error(a.error);
          return a.text;
        }),
      },
      get: () => features,
      set: (id, on) => {
        features = Object.assign({}, features, { [id]: on });
        applyFeatures();
        vscode.postMessage({ type: 'set-feature', id, on });
      },
      footer: (() => {
        const p = document.createElement('p');
        p.className = 'features-extra';
        p.innerHTML = 'These are VS Code settings (texglass.*), kept with your other settings. <button type="button" class="link-button">Open in Settings</button>' +
          (window.TeXglassCoach ? ' · <button type="button" class="link-button" data-coach-open>Show me around</button>' : '');
        p.querySelector('button').addEventListener('click', () => vscode.postMessage({ type: 'open-settings' }));
        const tour = p.querySelector('[data-coach-open]');
        if (tour) tour.addEventListener('click', () => startCoach());
        return p;
      })(),
    })
    : null;

  // --- the first-run tour (shared/coach.js) ------------------------------------------
  // Once, the first time a preview opens (the extension remembers it), and again
  // from "TeXglass: Show Me Around" or Settings. The preview has no toolbar, so
  // the cards point at the side panel, a result and the pin, then name the commands.
  let coachWanted = false;
  function startCoach() {
    if (!window.TeXglassCoach) return;
    vscode.postMessage({ type: 'coach-seen' });
    if (settingsPanel && settingsPanel.isOpen()) settingsPanel.close();
    TeXglassCoach.start({
      steps: [
        { title: 'Welcome to TeXglass', target: () => null,
          body: '<p>A quick look at the reading tools in this preview. It updates as you type; Ctrl+click or double-click in it jumps to that line of the source.</p>' },
        { title: 'The side panel', optional: true, target: () => (tocPane.hidden ? null : tocPane),
          body: '<p><b>Contents</b>, the <b>Map</b> of which result uses which, your <b>Pins</b>, and the <b>Notation</b> index: where each symbol is defined. The Contents button above the preview shows or hides it.</p>' },
        { title: 'Reading the paper', optional: true, hot: true, target: () => preview.querySelector('.theorem'),
          body: '<p>Rest on a reference to preview it, or on a formula to see where its symbols are defined. By each result: a pin and <b>What does this use?</b>; by each proof, <b>Step through</b>.</p>' +
            '<p>Select text to highlight it or write a note in the margin.</p>' },
        { title: 'Pinned', optional: true, target: () => document.getElementById('pins-float'),
          body: '<p>What you pin gathers here. <b>Read pinned items</b> hides the rest of the paper.</p>' },
        { title: 'Keys and commands', target: () => null,
          body: '<p><kbd>Ctrl+F</kbd> finds, <kbd>Ctrl+G</kbd> goes to a theorem, equation or section, <kbd>Alt+←</kbd> goes back after a jump.</p>' +
            '<p>Everything else is in the Command Palette under <b>TeXglass</b>, and in the preview’s … menu: export, print, notes, Settings, and this tour (<b>Show Me Around</b>).</p>' },
      ],
    });
  }

  vscode.postMessage({ type: 'ready' });
})();
