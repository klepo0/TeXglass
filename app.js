/* TeXglass viewer: opening files, live reload, in-place editing and reference previews. */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const preview = $('preview');
  const previewPane = $('preview-pane');
  // Each jump (a reference, Contents, the map, Go to, the next note…) remembers
  // where you were: the Back button over the preview, or Alt+Left, goes back there.
  const viewHistory = window.TeXglassScroll && TeXglassScroll.history ? TeXglassScroll.history(previewPane, { keys: window }) : null;
  // \marginpar and \todo notes go in a margin column beside the text (src/margin.js).
  const margin = window.TeXglassMargin
    ? window.TeXglassMargin.attach({
      pane: previewPane,
      doc: preview,
      study: false, // turned on once a paper is open (notes, below)
      // the reader's highlights and notes, kept per paper (see "the reader's notes" below)
      save: (list) => notesChanged(list),
      // text pinned from the selection bar shows in the toolbar's Pinned list
      // the pins changed: the pin list and the Pins tab follow (through insight), and Read pinned items
      onPins: () => { try { if (insight && insight.refreshPins) insight.refreshPins(); else if (pinsButton) pinsButton.refresh(); if (picker) picker.pinsChanged(); if (slides) slides.update(); } catch (e) { /* not set up yet */ } },
      renderNote: window.TeXglassOutline?.mathHtml
        ? (text) => TeXglassOutline.mathHtml(text, renderPaperMath, renderNoteProse)
        : undefined,
      noteRenderKey: () => paperMathScope,
      noteLinks: true,
      // the margin's width, once its divider was dragged (stored below)
      onWidth: (w) => store.set('texglass:margin-width', w == null ? '' : String(w)),
      // folded away with its button, or not (stored below)
      onCollapse: (on) => store.set('texglass:margin-collapsed', on ? '1' : ''),
      // askAI on the selection bar: a prompt about the passage for Claude or ChatGPT (src/askai.js)
      // (not on papers from private repositories: styles.css hides it, [data-private-paper])
      onAsk: window.TeXglassAskAI ? (range, rect) => { if (!opened.gh?.private) askAI.open(range, rect); } : null,
      canOutlineNote: () => !!(paper && outline && insight),
      onOutlineNote: (id, from, restore) => outline?.openNote('note:' + id, from, restore),
      // a jump to a note opens the folded proof or section around it
      reveal: (el) => reveal(el),
    })
    : null;
  const askAI = window.TeXglassAskAI
    ? window.TeXglassAskAI.attach({
      doc: preview,
      insight: () => insight,
      title: () => (paper ? paperTitle() : ''),
      link: () => {
        const id = opened.arxiv || (paper && paper.key.startsWith('arxiv:') ? paper.key.slice(6) : '');
        return id ? `https://arxiv.org/abs/${id}` : '';
      },
      // Ask assistant: the built-in AI assistant, when it is on and set up with a key (and the
      // paper is not from a private repository); it is attached further down
      assistant: () => (assistant && !opened.gh?.private && assistant.canAsk() ? assistant : null),
    })
    : null;
  const status = $('status');
  const renderActions = $('render-actions');
  const warningButton = $('render-warnings');
  const warningDialog = $('render-warnings-dialog');
  const warningList = $('render-warnings-list');
  const originalPdf = $('original-pdf');
  const fileName = $('file-name');
  const popover = $('ref-popover');
  const inFrame = window.self !== window.top;
  // Click a formula to copy its LaTeX; off in Edit mode, where a click opens the block.
  const copier = window.TeXglassCopyTex ? window.TeXglassCopyTex.attach({ roots: [preview, popover] }) : null;

  let doc = ''; // the LaTeX source being shown, with \n line endings
  let mode = 'preview'; // 'preview' or 'edit'
  let editing = null; // { s, len, el, textarea, previewEl } while a block is open
  let dirty = false; // edited here since the last open or save
  let fileHandle = null; // File System Access handle, for live reload and saving
  let lastModified = 0;
  let watcher = null; // { check: async () => new source or null }: live reload of a folder or a file:// document
  let renderTimer = null;
  // A host's own source pane (FlexTeX), see hostPlace below: its listeners and the source it knows.
  const hostListeners = { source: new Set(), render: new Set(), scroll: new Set(), pick: new Set() };
  const emit = (type, arg) => hostListeners[type].forEach((fn) => { try { fn(arg); } catch (e) { console.error(e); } });
  let hostDoc = null; // the source the host last gave or was told about
  let saveTimer = null;
  let statusTimer = null;
  let parserWarnings = [];
  let renderWarnings = [];
  let listedParserWarnings = null; // the parser warnings the list was last built from
  let patched = null; // what the last patch of the preview took out and put in: { removed, added }
  let lastLabels = {};
  let lastToc = [];
  let imageUrls = []; // object URLs for the figures of an imported arXiv paper
  let imageMap = null; // { path: object URL } for those figures
  let opened = { images: null, gh: null, arxiv: null }; // the open document's figures (Blobs) and where it came from, to save it for offline reading
  let insight = null; // notation on hover, notation index, dependency map (src/insight.js)
  let progress = null; // reading progress on the results (src/progress.js)
  let steps = null; // stepping through a proof (src/steps.js)
  let slides = null; // the slide builder beside the paper (src/slidebuilder.js)
  let scratch = null; // the scratch pad beside the paper (src/scratchpad.js)
  let assistant = null; // the AI assistant, the droid in the corner (src/assistant.js)
  let mcpLink = null; // AI apps on this computer through `texglass mcp` (src/mcp-link.js)
  let featuresApplied = false; // applyFeatures has run once (the page has loaded its settings)
  let docGen = 0; // counts documents opened, so an answer stays with the document it was asked about
  let params = null; // sliders for texglass.sty's \tgparam (src/params.js)
  let picker = null; // "Show pinned results" (src/pick.js)
  let pinsButton = null; // the toolbar's pin: everything pinned (src/pins.js)
  let somePinned = false; // something in this paper is pinned (the Pins show up even while switched off)
  let cites = null; // citation previews (src/cite.js)
  let hypotheses = null; // the hypothesis checker in previews of cited results (src/hypotheses.js)
  let sideView = null; // the side panel's tabs (TeXglassInsight.sidePanel)
  let comparing = null; // comparing with an older version: { source, blocks, urls, labels, view } (src/diff.js)

  // Syntax colouring and completion for the inline editor.
  const editorOptions = { labels: () => lastLabels, source: () => doc };

  const rawStore = {
    get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); return true; } catch (e) { return false; /* storage unavailable or full */ } },
    remove(k) { try { localStorage.removeItem(k); } catch (e) { /* storage unavailable */ } },
  };
  // Settings and the last paper are kept per kind of screen (phone, tablet, laptop,
  // desktop), so a big monitor and a laptop's own screen each keep their own layout
  // (src/screenprefs.js). Everything else is kept once for this browser.
  const ScreenPrefs = window.TeXglassScreenPrefs || null;
  const store = ScreenPrefs ? ScreenPrefs.wrap(rawStore) : rawStore;
  /** The key a 'storage' event from another tab means here (null: another screen's setting). */
  const storageKey = (k) => (ScreenPrefs ? ScreenPrefs.eventKey(k, rawStore, store.kind) : k);

  // A browser that has never opened TeXglass starts calm: the Reader preset of
  // Settings (src/features.js), so the first screen holds the paper, Contents,
  // Search and the scratch pad, and the rest waits until it is switched on.
  // Earlier readers keep every switch they never touched on, as before presets.
  // Automated browsers (the tests) start with everything on, unless they set the key.
  const FIRST_VIEW_KEY = 'texglass:first-view';
  try {
    let seen = navigator.webdriver;
    for (let i = 0; i < localStorage.length && !seen; i++) seen = /^(texglass|texdown):/.test(localStorage.key(i) || '');
    if (!seen) rawStore.set(FIRST_VIEW_KEY, 'reader');
  } catch (e) { /* storage unavailable: as before */ }
  // Until November 2026 the viewer was called TeXdown and kept its state under
  // texdown:* keys. Carry those over once, so the last document, folds, theme
  // and layout survive the rename.
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith('texdown:') && localStorage.getItem('texglass:' + k.slice(8)) === null) {
        localStorage.setItem('texglass:' + k.slice(8), localStorage.getItem(k));
      }
    }
  } catch (e) { /* storage unavailable */ }
  // This kind of screen takes over the settings' usual names (src/screenprefs.js).
  if (ScreenPrefs) {
    try {
      const keys = [];
      for (let i = 0; i < localStorage.length; i++) keys.push(localStorage.key(i));
      // every Settings switch, also those never changed (absent: their default)
      const switches = window.TeXglassFeatures ? window.TeXglassFeatures.LIST.map((f) => window.TeXglassFeatures.keyOf(f)) : [];
      ScreenPrefs.claim(rawStore, keys, store.kind, switches);
    } catch (e) { /* storage unavailable */ }
  }
  // Settings: which reading aids are on (src/features.js), kept in this browser.
  const Features = window.TeXglassFeatures || null;
  // the preset a switch the reader never changed follows (null: everything on);
  // the tour paper shows everything while it is open, since it walks through it all
  let touring = false;
  let openingTour = false; // loadTour is opening the bundled tour (load reads and clears it)
  /** The preset this browser started from (null: none, everything on as before presets). */
  const storedBase = () => {
    const b = rawStore.get(FIRST_VIEW_KEY);
    return Features && Features.presetValues(b) ? b : null;
  };
  const featureBase = () => (touring ? null : storedBase());
  const readFeatures = () => (Features ? Features.read(store, featureBase()) : {});
  /** The switches as kept, without the tour's temporary everything (what Settings shows). */
  const savedFeatures = () => (Features ? Features.read(store, storedBase()) : {});
  let features = readFeatures();
  const featureOn = (id) => !Features || Features.on(features, id);
  if (margin) {
    margin.setWidth(parseFloat(store.get('texglass:margin-width')));
    margin.setCollapsed(store.get('texglass:margin-collapsed') === '1');
  }
  // The text's width: grips on its edges (src/textwidth.js), remembered in this browser.
  const TEXT_KEY = 'texglass:text-width';
  const textWidth = window.TeXglassTextWidth
    ? window.TeXglassTextWidth.attach({
      doc: preview,
      pane: previewPane,
      store: { get: () => store.get(TEXT_KEY), set: (v) => store.set(TEXT_KEY, v) },
      avoid: [$('toc-pane')], // the side panel, a drawer over the text in a narrow window
    })
    : null;
  if (textWidth) {
    window.addEventListener('storage', (e) => {
      if (storageKey(e.key) === TEXT_KEY) textWidth.set(window.TeXglassTextWidth.parse(store.get(TEXT_KEY)), false);
    });
  }

  // --- rendering -------------------------------------------------------------

  // Long documents (hundreds of pages, tens of thousands of formulas) take
  // seconds to convert, so the conversion runs in a worker where it can, and
  // the preview then replaces only the blocks whose HTML changed. Without a
  // worker (file:// pages, strict sandboxes) the same code runs here instead.
  const convertLatex = (() => {
    const katexScript = document.querySelector('script[src*="katex"]');
    let worker = null;
    let ready = Promise.resolve(false);
    let nextId = 0;
    const waiting = new Map();
    const giveUp = () => {
      if (worker) worker.terminate();
      worker = null;
      waiting.forEach((done) => done(null));
      waiting.clear();
    };
    try {
      if (window.Worker && katexScript && katexScript.src) {
        worker = new Worker('src/render-worker.js');
        ready = new Promise((resolve) => {
          worker.onmessage = (e) => {
            const m = e.data;
            if ('ready' in m) {
              if (!m.ready) giveUp();
              resolve(m.ready);
              return;
            }
            const done = waiting.get(m.id);
            waiting.delete(m.id);
            if (done) done(m);
          };
          worker.onerror = (e) => {
            e.preventDefault();
            giveUp();
            resolve(false);
          };
        });
        worker.postMessage({ katex: katexScript.src });
      }
    } catch (e) {
      worker = null;
    }
    const here = (source, images) =>
      TeXglass.render(source, {
        sourceMap: true,
        resolveImage: images && window.TeXglassArxiv ? TeXglassArxiv.imageResolver(images, source) : undefined,
      });
    return async (source, images) => {
      if (worker && (await ready) && worker) {
        const m = await new Promise((resolve) => {
          const id = ++nextId;
          waiting.set(id, resolve);
          worker.postMessage({ id, source, images });
        });
        if (m && m.result) return m.result;
        if (m && m.error) throw new Error(m.error);
      }
      return here(source, images);
    };
  })();

  // TeXmark (.tmd files): Markdown that's secretly LaTeX (vendor/texmark, from
  // github.com/klepo0/texmark). The preview draws its LaTeX conversion, and each
  // block's source range is moved back to the whole .tmd lines it came from, so
  // clicking, editing in place and notes work on the .tmd text itself.
  const isTeXmark = () => !!window.TeXmark && TeXmark.isTeXmarkFile(fileName.textContent);
  let texmarkLast = null; // { source, result } of the last conversion
  function texmarkOf(source) {
    if (!texmarkLast || texmarkLast.source !== source) texmarkLast = { source, result: TeXmark.convert(source) };
    return texmarkLast.result;
  }
  /** The LaTeX that TeXglass draws for a source: the source, or a .tmd file's conversion. */
  function latexOf(source) {
    return isTeXmark() ? texmarkOf(source).latex : source;
  }
  const BLOCK_RANGE = /^<div class="src-block" data-s="(\d+)" data-e="(\d+)">/;
  function convert(source, images) {
    if (!isTeXmark()) return convertLatex(source, images);
    const t = texmarkOf(source);
    return convertLatex(t.latex, images).then((result) => {
      if (result && result.blocks) {
        result.blocks = result.blocks.map((html) => html.replace(BLOCK_RANGE, (m, a, b) => {
          const [s, e] = t.sourceRange(Number(a), Number(b));
          return `<div class="src-block" data-s="${s}" data-e="${e}">`;
        }));
      }
      return result;
    });
  }

  let paperMathScope = null;
  let paperMathScopeKey = '';
  function setPaperMathScope(defs, labels) {
    const scope = defs ? { defs, labels } : null;
    const key = JSON.stringify(scope);
    if (key !== paperMathScopeKey) {
      paperMathScopeKey = key;
      paperMathScope = scope;
    }
  }
  // Render-order IDs (thm-5, eq-6, …) can identify a different result after
  // an edit. Persist an actual LaTeX label, and resolve it in the current paper.
  const NOTE_SOURCE_PREFIX = 'tg-label:';
  function noteSourceLabel(el) {
    const labels = paperMathScope?.labels;
    if (!labels || !el?.id || !preview.contains(el)) return '';
    const own = el.dataset.label;
    if (own && Object.prototype.hasOwnProperty.call(labels, own) && labels[own]?.id === el.id) return own;
    return Object.keys(labels).find((key) => labels[key]?.id === el.id) || '';
  }
  function resolveNoteSource(fragment) {
    if (!fragment.startsWith(NOTE_SOURCE_PREFIX)) return null;
    let label;
    try { label = decodeURIComponent(fragment.slice(NOTE_SOURCE_PREFIX.length)); } catch (e) { return null; }
    const labels = paperMathScope?.labels;
    if (!labels || !Object.prototype.hasOwnProperty.call(labels, label)) return null;
    const el = document.getElementById(labels[label]?.id || '');
    return preview.contains(el) ? el : null;
  }
  function renderNoteProse(text) {
    const plain = (s) => TeXglass.escapeHtml(s).replace(/\n/g, '<br>');
    return String(text).split(/(\[[^\[\]\n]+\]\(#[A-Za-z0-9_.:%~-]+\))/g).map((s, i) => {
      if (!(i % 2)) return plain(s);
      const m = /^\[([^\]]+)\]\(#([A-Za-z0-9_.:%~-]+)\)$/.exec(s);
      if (!m) return plain(s);
      return resolveNoteSource(m[2])
        ? '<a data-tg-note-source href="#' + TeXglass.escapeHtml(m[2]) + '">' + plain(m[1]) + '</a>'
        : plain(m[1]);
    }).join('');
  }
  document.addEventListener('click', (e) => {
    const link = e.target.closest?.('a[data-tg-note-source]');
    if (!link) return;
    e.preventDefault();
    const el = resolveNoteSource(link.getAttribute('href').slice(1));
    if (el) jumpTo(el);
  });
  function renderPaperMath(tex, displayMode) {
    const [html] = TeXglass.renderSnippets(paperMathScope?.defs, [tex], {
      labels: paperMathScope?.labels,
      displayMode,
      renderMath: (src, display, macros) => katex.renderToString(src, { displayMode: display, macros, throwOnError: true, trust: false, strict: 'ignore' }),
    });
    // Let note and slide previews keep incomplete formulas as typed.
    if (!html.includes('class="katex"')) throw new Error('Could not render note math');
    return html;
  }

  let renderedDoc = null; // the source the preview shows now
  let texFallback = null; // the host's LaTeX for what TeXglass cannot draw (setTexFallback)
  let shown = []; // [{ html, nodes }] for each top-level block in the preview, except any in the inline editor
  let busy = false;
  let waiters = [];
  let idleWaiters = []; // renderIdle(): resolved once nothing is left to render

  /** Render the current source. Resolves once the preview shows it. */
  function render() {
    return new Promise((resolve) => {
      waiters.push(resolve);
      if (!busy) runRender();
    });
  }

  function runRender() {
    busy = true;
    hostSourceChanged();
    const source = doc;
    const opening = opened;
    const done = waiters;
    waiters = [];
    const slow = setTimeout(() => { if (!statusTimer) showStatus('Rendering…'); }, 300);
    convert(source, imageMap)
      .then(
        (result) => { if (opened === opening) showResult(result, source); },
        (e) => {
          if (opened !== opening) return;
          parserWarnings = [];
          status.removeAttribute('title');
          showStatus('Render failed', true);
          setPaperMathScope(null);
          showBlocks([`<pre class="render-error">${TeXglass.escapeHtml(e.stack || e.message || String(e))}</pre>`], source);
        }
      )
      .catch((e) => console.error(e))
      .then(() => {
        clearTimeout(slow);
        busy = false;
        done.forEach((f) => f());
        if (waiters.length) runRender();
        else { const idle = idleWaiters; idleWaiters = []; idle.forEach((f) => f()); }
      });
  }
  /** Resolves once the preview shows the current source (at once when no render is under way); starts none. */
  function renderIdle() {
    return busy ? new Promise((resolve) => idleWaiters.push(resolve)) : Promise.resolve();
  }

  function showResult(result, source) {
    if ($('convert-tex')) $('convert-tex').hidden = !isTeXmark();
    setPaperMathScope(result.defs, result.labels);
    if (insight) insight.setDefinitions(result.defs);
    lastLabels = result.labels;
    lastToc = result.toc;
    document.title = result.title ? `${result.title} — TeXglass` : fileName.textContent && fileName.textContent !== 'welcome.tex' ? `${fileName.textContent} — TeXglass` : 'TeXglass';
    parserWarnings = result.warnings;
    status.title = parserWarnings.join('\n');
    if (!statusTimer) showStatus('');
    const blocks = result.blocks.length ? result.blocks : ['<p class="empty-doc">This document is empty. Switch to Edit and click “Add text”.</p>'];
    showBlocks(blocks, source);
  }

  function showBlocks(blocks, source) {
    renderedDoc = source;
    if (comparing) comparing.view.clear(); // marks come off before the blocks change, and go back on below
    if (!lazy) lazy = lazyWanted(blocks);
    patchPreview(blocks);
    if (reflowNear) patched.removed.forEach((n) => { if (n.nodeType === 1) reflowNear.unobserve(n); });
    if (lazy || lazyNear) lazyPatched(patched);
    swapPdfFigures(); // a render that started before a PDF figure was drawn
    applyFolds();
    updateToc();
    if (margin) margin.refresh();
    reflowSoon(); // too-wide formulas on a phone break onto more lines
    if (insight) insight.invalidate(); // read the page again when next needed
    if (picker) picker.refresh(); // the same selection, on the new page
    if (progress) progress.refresh(); // status markers, once the browser is idle
    if (steps) steps.refresh(); // "Step through" buttons; a proof being stepped through carries on
    if (slides) slides.update(); // linked pins and notes on the slides follow the new render
    if (scratch) scratch.update(); // another paper: its own scratch pad board
    if (params) params.refresh(); // sliders by what uses a \tgparam; moved values stay
    if (cites) cites.decorate(preview); // "Open in TeXglass" on bibliography entries on arXiv
    if (comparing) markChanges(blocks, source); // comparing two versions: what changed since the older one
    if (texFallback) texFallback.refresh(); // the host's LaTeX, for what TeXglass could not draw
    updateRenderWarnings();
    if (hostListeners.render.size) emit('render'); // a host's source pane measures again
  }

  function warningFor(el) {
    if (el.matches('.math-error, .katex-error')) {
      return el.title ? `Math could not be rendered: ${el.title}` : 'Math could not be rendered';
    }
    if (el.matches('.katex-html .mord.text')) {
      const command = el.textContent.trim();
      if (/^\\[A-Za-z@]+\*?$/.test(command)) return `Undefined math command ${command}`;
      return null;
    }
    if (el.matches('.ref-missing')) return `Undefined reference "${el.title.slice('Undefined label: '.length)}".`;
    if (el.hasAttribute('data-math-ref-missing')) return `Undefined reference "${el.dataset.mathRefMissing}".`;
    if (el.matches('.cite-key')) {
      const text = `Undefined citation "${el.textContent}".`;
      return parserWarnings.includes(text) ? text : null;
    }
    if (el.matches('img.graphic')) {
      if (!document.documentElement.dataset.pdfFigures && el.complete && !el.naturalWidth) return `Figure could not load: ${el.alt}`;
      return null;
    }
    if (el.matches('.render-error')) return 'TeXglass could not render this document';
    const text = el.textContent.trim();
    return text.startsWith('[image: ') ? `Missing figure: ${text.slice(8, -1)}` : text;
  }

  const WARNING_SELECTOR = '.math-error, .katex-error, .katex-html .mord.text[style*="color:#cc0000"], .ref-missing, [data-math-ref-missing], .cite-key, .graphic-placeholder, .tikz-note, img.graphic, .render-error';

  /** Whether an edit's patch can change the list: it took out a block with a listed
   *  warning, or put in a block with a warning of its own. Kept blocks render the same,
   *  so their warnings stay as they were. */
  function patchTouchesWarnings({ removed, added }) {
    if (renderWarnings.some(({ target }) => target && removed.some((n) => n === target || n.contains(target)))) return true;
    for (const n of added) {
      if (n.nodeType !== 1) continue;
      if (n.matches(WARNING_SELECTOR) && warningFor(n)) return true;
      for (const el of n.querySelectorAll(WARNING_SELECTOR)) if (warningFor(el)) return true;
    }
    return false;
  }

  /** Build the warning list again, unless the last edit left every warning as it was. */
  function updateRenderWarnings() {
    const patch = patched;
    patched = null;
    const sameParser = listedParserWarnings && listedParserWarnings.length === parserWarnings.length &&
      listedParserWarnings.every((text, i) => text === parserWarnings[i]);
    if (patch && !comparing && sameParser && !patchTouchesWarnings(patch)) return;
    listedParserWarnings = parserWarnings;
    const elements = preview.querySelectorAll(WARNING_SELECTOR);
    const located = new Set();
    const warnings = [];
    for (const el of elements) {
      if (el.closest('.diff-old')) continue;
      const text = warningFor(el);
      if (!text) continue;
      const target = el.closest('.math, .tg-diagram') || (el.hidden ? el.parentElement : el);
      warnings.push({ text, target });
      located.add(text);
    }
    for (const text of parserWarnings) {
      if (!located.has(text)) warnings.push({ text, target: null });
    }
    const n = warnings.length;
    const changed = n !== renderWarnings.length || warnings.some(({ text, target }, i) => text !== renderWarnings[i].text || target !== renderWarnings[i].target);
    renderWarnings = warnings;
    warningButton.hidden = !n;
    warningButton.textContent = `${n} render warning${n === 1 ? '' : 's'}`;
    if (n) {
      moreBtn.dataset.renderWarnings = n > 99 ? '99+' : n;
      moreBtn.setAttribute('aria-describedby', warningButton.id);
    } else {
      delete moreBtn.dataset.renderWarnings;
      moreBtn.removeAttribute('aria-describedby');
    }
    renderActions.hidden = warningButton.hidden && originalPdf.hidden;
    if (changed && warningDialog.open) showWarningList();
  }

  function showWarningList() {
    const rows = renderWarnings.map(({ text, target }, i) => {
      const li = document.createElement('li');
      if (target) {
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.warning = i;
        button.textContent = text;
        li.append(button);
      } else li.textContent = text;
      return li;
    });
    if (!rows.length) {
      const li = document.createElement('li');
      li.textContent = 'No rendering warnings.';
      rows.push(li);
    }
    warningList.replaceChildren(...rows);
  }

  warningButton.addEventListener('click', () => {
    if (narrow.matches) {
      setMenu(false);
      moreBtn.focus();
    }
    showWarningList();
    warningDialog.showModal();
  });
  warningList.addEventListener('click', (e) => {
    const button = e.target.closest('button[data-warning]');
    if (!button) return;
    const { target } = renderWarnings[Number(button.dataset.warning)];
    if (!preview.contains(target)) return;
    warningDialog.close();
    if (picker && target.closest('.pick-hide, .pick-proof:not(.pick-open)')) picker.stop();
    if (steps && target.closest('.tg-step-hidden, .tg-step-folded')) steps.stop();
    jumpTo(target);
    if (!target.hasAttribute('tabindex')) target.tabIndex = -1;
    target.classList.add('render-warning-target');
    target.focus({ preventScroll: true });
  });
  // Broken figures are only known when the browser has tried loading them.
  let figureWarningFrame = 0;
  function figureSettled(e) {
    if (!e.target.matches('img.graphic') || figureWarningFrame) return;
    figureWarningFrame = requestAnimationFrame(() => {
      figureWarningFrame = 0;
      updateRenderWarnings();
    });
  }
  preview.addEventListener('load', figureSettled, true);
  preview.addEventListener('error', figureSettled, true);

  const BLOCK_HEAD = /^<div class="src-block" data-s="(\d+)" data-e="(\d+)">/;
  /** A block's HTML without its source range, which shifts with every edit above it. */
  const bodyOf = (html) => (html.startsWith('<div class="src-block"') ? html.slice(html.indexOf('>') + 1) : html);

  /** Parse blocks of HTML into [{ html, nodes }], in one go. */
  function toEntries(blocks) {
    if (!blocks.length) return [];
    const entries = blocks.map((html) => ({ html, nodes: [] }));
    // A long paper on a phone is parsed a few blocks at a time, its formulas
    // put away as they come (lazyMath), so it never holds them all at once.
    const step = lazy ? 40 : blocks.length;
    for (let i = 0; i < blocks.length; i += step) {
      const tpl = document.createElement('template');
      tpl.innerHTML = blocks.slice(i, i + step).join('<!--b-->');
      if (lazy) stripMath(tpl.content);
      let k = i;
      for (const node of Array.from(tpl.content.childNodes)) {
        if (node.nodeType === 8 && node.data === 'b') k++;
        else entries[k].nodes.push(node);
      }
    }
    return entries;
  }

  /** The block element of an entry that carries a source range, if any. */
  const blockOf = (entry) => entry.nodes.find((n) => n.nodeType === 1 && n.classList.contains('src-block')) || null;

  /**
   * Show `blocks` in the preview, keeping the DOM of blocks that did not
   * change. While the inline editor is open, the blocks inside its range go
   * to its own preview and the rest are laid out around it.
   */
  function patchPreview(blocks) {
    let outside = blocks;
    let groups = null; // with the editor open: 'b'efore or 'a'fter it, per outside block
    let inside = [];
    if (editing) {
      const { s, len } = editing;
      const end = s + len;
      outside = [];
      groups = [];
      let group = 'b';
      for (const html of blocks) {
        const m = BLOCK_HEAD.exec(html);
        if (m) {
          const bs = Number(m[1]);
          if (bs >= s && bs < end) { inside.push(html); group = 'a'; continue; }
          group = bs < s ? 'b' : 'a';
        }
        outside.push(html);
        groups.push(group);
      }
    }
    const old = shown;
    const same = (entry, html) => entry.html === html || bodyOf(entry.html) === bodyOf(html);
    let p = 0;
    while (p < old.length && p < outside.length && same(old[p], outside[p])) p++;
    let q = 0;
    while (q < old.length - p && q < outside.length - p && same(old[old.length - 1 - q], outside[outside.length - 1 - q])) q++;
    // Kept blocks may have moved in the source: update their ranges.
    const keep = (entry, html) => {
      if (entry.html === html) return entry;
      const m = BLOCK_HEAD.exec(html);
      const el = m && blockOf(entry);
      if (el) { el.dataset.s = m[1]; el.dataset.e = m[2]; }
      entry.html = html;
      return entry;
    };
    for (let k = 0; k < p; k++) keep(old[k], outside[k]);
    for (let k = 1; k <= q; k++) keep(old[old.length - k], outside[outside.length - k]);
    // Replace the rest.
    const removed = old.slice(p, old.length - q).flatMap((entry) => entry.nodes);
    removed.forEach((n) => n.remove());
    const fresh = toEntries(outside.slice(p, outside.length - q));
    const added = fresh.flatMap((entry) => entry.nodes);
    const tail = old.slice(old.length - q);
    const firstNode = (entries) => (entries.length ? entries[0].nodes[0] || null : null);
    if (!editing) {
      const ref = firstNode(tail.filter((e) => e.nodes.length));
      fresh.forEach((e) => e.nodes.forEach((n) => preview.insertBefore(n, ref)));
    } else {
      // New blocks go on their side of the editor.
      const tailGroups = groups.slice(groups.length - q);
      const beforeRef = firstNode(tail.filter((e, k) => tailGroups[k] === 'b' && e.nodes.length)) || editing.el;
      const afterRef = firstNode(tail.filter((e, k) => tailGroups[k] === 'a' && e.nodes.length));
      if (!editing.el.parentNode) preview.appendChild(editing.el);
      fresh.forEach((e, k) => {
        const ref = groups[p + k] === 'b' ? beforeRef : afterRef;
        e.nodes.forEach((n) => preview.insertBefore(n, ref));
      });
      const insideHtml = inside.join('\n');
      if (insideHtml !== editing.insideHtml) {
        editing.insideHtml = insideHtml;
        removed.push(...editing.previewEl.childNodes);
        editing.inside = toEntries(inside);
        added.push(...editing.inside.flatMap((e) => e.nodes));
        editing.previewEl.replaceChildren(...editing.inside.flatMap((e) => e.nodes));
      }
    }
    shown = old.slice(0, p).concat(fresh, tail);
    patched = { removed, added };
  }

  /** Forget the preview, e.g. before showing another document. */
  function clearPreview() {
    if (texFallback) texFallback.reset();
    if (lazyNear) { lazyNear.disconnect(); lazyFar.disconnect(); lazyNear = lazyFar = null; }
    if (reflowNear) { reflowNear.disconnect(); reflowNear = null; }
    lazy = false;
    preview.replaceChildren();
    shown = [];
    patched = null;
    renderedDoc = null;
  }

  // --- table of contents sidebar ------------------------------------------------

  const tocPane = $('toc-pane');
  const tocList = $('toc-list');
  const tocToggle = $('toc-toggle');
  const narrow = window.matchMedia('(max-width: 760px)');
  let tocWanted = store.get('texglass:toc') !== 'off';
  let tocKey = '';
  let tocLinks = [];

  function updateToc() {
    // The bibliography gets an entry too, where it is in the document (before any appendix).
    const items = lastToc.slice();
    const bib = preview.querySelector('.bibliography > h2');
    if (bib && items.length && !items.some((t) => t.id === (bib.id || 'references'))) {
      bib.id = bib.id || 'references';
      const entry = { level: Math.min(...items.map((t) => t.level)), num: '', title: TeXglass.escapeHtml(bib.textContent), id: bib.id };
      const after = items.findIndex((t) => { const h = document.getElementById(t.id); return h && bib.compareDocumentPosition(h) & Node.DOCUMENT_POSITION_FOLLOWING; });
      items.splice(after < 0 ? items.length : after, 0, entry);
    }
    lastToc = items;
    const key = JSON.stringify(items);
    if (key !== tocKey) {
      tocKey = key;
      const top = Math.min(...items.map((t) => t.level));
      tocList.innerHTML = items
        .map((t) => `<li class="toc-d${Math.min(3, t.level - top)}"><a href="#${t.id}" data-id="${t.id}">${t.num ? `<span class="toc-num">${TeXglass.escapeHtml(t.num)}</span>` : ''}<span class="toc-title">${t.title}</span></a></li>`)
        .join('');
      tocLinks = Array.from(tocList.querySelectorAll('a'));
    }
    showToc();
    spyToc();
  }

  /** The sidebar shows in Preview and Edit when the document has headings and it is switched on. */
  function showToc() {
    const has = lastToc.length > 0;
    const on = tocWanted && has;
    tocPane.hidden = !on;
    document.body.classList.toggle('toc-open', on);
    tocToggle.hidden = !has;
    tocToggle.setAttribute('aria-pressed', String(tocWanted));
  }

  /** Highlight the section at the top of the preview. */
  let tocJump = 0; // while a jump from the sidebar scrolls, keep its entry highlighted

  function markToc(current) {
    if (current === tocList.querySelector('a.active')) return;
    tocLinks.forEach((a) => a.classList.toggle('active', a === current));
    if (current) {
      const r = current.getBoundingClientRect();
      const pr = tocPane.getBoundingClientRect();
      if (r.top < pr.top + 40 || r.bottom > pr.bottom - 40) tocPane.scrollTop += r.top - pr.top - pr.height / 3;
    }
  }

  function spyToc() {
    if (tocPane.hidden || tocList.hidden || !tocLinks.length || Date.now() < tocJump) return;
    const limit = previewPane.getBoundingClientRect().top + 48;
    let current = null;
    for (const a of tocLinks) {
      const h = document.getElementById(a.dataset.id);
      if (!h || !h.offsetParent) continue;
      if (h.getBoundingClientRect().top <= limit) current = a;
      else break;
    }
    // At the very bottom, the last heading on screen is the current one.
    if (previewPane.scrollTop + previewPane.clientHeight >= previewPane.scrollHeight - 2) {
      for (const a of tocLinks) {
        const h = document.getElementById(a.dataset.id);
        if (h && h.offsetParent && h.getBoundingClientRect().top < previewPane.getBoundingClientRect().bottom) current = a;
      }
    }
    markToc(current);
  }

  let spyFrame = 0;
  previewPane.addEventListener('scroll', () => {
    if (!spyFrame) spyFrame = requestAnimationFrame(() => { spyFrame = 0; spyToc(); });
  }, { passive: true });
  previewPane.addEventListener('scrollend', () => { tocJump = 0; spyToc(); });

  tocList.addEventListener('click', (e) => {
    const a = e.target.closest('a');
    if (!a) return;
    e.preventDefault();
    const target = document.getElementById(a.dataset.id);
    if (!target) return;
    reveal(target);
    TeXglassScroll.to(previewPane, target);
    markToc(a);
    tocJump = Date.now() + 1000;
    if (narrow.matches) { tocWanted = false; showToc(); }
  });

  tocToggle.addEventListener('click', () => {
    if (narrow.matches && (!tocWanted || (sideView && sideView.tab() !== 'toc'))) {
      tocWanted = true;
      showToc();
      if (sideView) sideView.show('toc');
      spyToc();
      return;
    }
    tocWanted = !tocWanted;
    if (!narrow.matches) store.set('texglass:toc', tocWanted ? 'on' : 'off');
    showToc();
    spyToc();
  });
  // The X in the panel's head closes it, like the toolbar button; that button opens it again.
  $('toc-close').addEventListener('click', () => {
    tocWanted = false;
    if (!narrow.matches) store.set('texglass:toc', 'off');
    showToc();
    // focus goes back to Contents (or More if Contents is unavailable)
    (tocToggle.offsetParent ? tocToggle : $('more')).focus({ preventScroll: true });
  });
  // On a phone the contents open as a drawer over the page: start closed, and
  // close it again on a tap outside it or Escape.
  document.addEventListener('pointerdown', (e) => {
    if (narrow.matches && tocWanted && !tocPane.contains(e.target) && !tocToggle.contains(e.target) && !e.target.closest('#pins')) { tocWanted = false; showToc(); }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && narrow.matches && tocWanted) { tocWanted = false; showToc(); }
  });
  if (narrow.matches) tocWanted = false;

  // The contents go on the left of the document, or on the right.
  const tocSide = $('toc-side');
  function setTocSide(right) {
    document.body.classList.toggle('toc-right', right);
    const label = right ? 'Move the contents to the left' : 'Move the contents to the right';
    tocSide.setAttribute('aria-label', label);
    tocSide.title = label;
  }
  setTocSide(store.get('texglass:toc-side') === 'right');
  tocSide.addEventListener('click', () => {
    const right = !document.body.classList.contains('toc-right');
    store.set('texglass:toc-side', right ? 'right' : 'left');
    setTocSide(right);
  });

  // --- zoom ----------------------------------------------------------------------

  // Ctrl/Cmd +, − and 0, or the toolbar buttons, scale the document and leave
  // the toolbar as it is. The level is remembered; printing is always at 100%.
  const zoomLevel = $('zoom-level');
  const zoom = window.TeXglassZoom
    ? TeXglassZoom.create({
      pane: previewPane,
      document: preview,
      onChange(z) {
        store.set('texglass:zoom', String(z));
        showZoom();
      },
    })
    : null;
  function showZoom() {
    zoomLevel.textContent = zoom.label();
    $('zoom-out').disabled = zoom.level <= TeXglassZoom.MIN;
    $('zoom-in').disabled = zoom.level >= TeXglassZoom.MAX;
  }
  if (zoom) {
    zoom.set(TeXglassZoom.parse(store.get('texglass:zoom')), true);
    showZoom();
    $('zoom-in').addEventListener('click', () => zoom.step(1));
    $('zoom-out').addEventListener('click', () => zoom.step(-1));
    zoomLevel.addEventListener('click', () => zoom.reset());
    TeXglassZoom.pinch?.(previewPane, zoom, () => mode === 'preview' && !editing);
    window.TeXglassTouch?.tap?.($('zoom-out'), zoomLevel, $('zoom-in'));
    window.addEventListener('keydown', (e) => {
      const dir = TeXglassZoom.keyStep(e);
      if (dir === null) return;
      e.preventDefault();
      if (dir) zoom.step(dir);
      else zoom.reset();
    });
    // Ctrl + mouse wheel or a trackpad pinch over the document zooms it too.
    previewPane.addEventListener('wheel', (e) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      zoom.set(zoom.level * Math.exp(-e.deltaY / 300));
    }, { passive: false });
  } else {
    zoomLevel.parentNode.hidden = true;
  }

  function showStatus(text, warn) {
    status.textContent = text;
    status.classList.toggle('warn', !!warn);
  }

  function flashStatus(text) {
    clearTimeout(statusTimer);
    showStatus(text, false);
    statusTimer = setTimeout(() => {
      statusTimer = null;
      showStatus('');
    }, 2500);
  }

  function setDirty(d) {
    dirty = d;
    fileName.classList.toggle('dirty', d);
  }

  function rememberSoon() {
    clearTimeout(saveTimer);
    if (!opened.gh?.private) saveTimer = setTimeout(() => store.set('texglass:last', doc), 400);
  }

  /**
   * PDF figures cannot be shown as they are: draw each (one at a time, with
   * pdf.js) and swap the picture in, in the preview and for later renders.
   * <html data-pdf-figures="drawing"> while that goes on.
   */
  let pdfRun = 0;
  const pdfSwaps = new Map(); // object URL of a PDF -> of its picture
  function swapPdfFigures() {
    if (!pdfSwaps.size) return;
    for (const img of preview.querySelectorAll('img.graphic')) {
      const url = pdfSwaps.get(img.getAttribute('src'));
      if (url) img.src = url;
    }
  }
  async function drawPdfFigures(images, map) {
    const run = ++pdfRun;
    pdfSwaps.clear();
    if (!window.TeXglassPdf) return;
    const pdfs = Object.entries(images).filter(([, blob]) => TeXglassPdf.isPdf(blob));
    if (!pdfs.length) return;
    const root = document.documentElement;
    root.dataset.pdfFigures = 'drawing';
    try {
      for (const [path, blob] of pdfs) {
        let image = null;
        try { image = await TeXglassPdf.toImage(blob); } catch (e) { image = null; }
        if (run !== pdfRun) return; // another document was opened meanwhile
        if (!image) continue;
        const url = URL.createObjectURL(image);
        imageUrls.push(url);
        pdfSwaps.set(map[path], url);
        map[path] = url;
        swapPdfFigures();
      }
    } finally {
      if (run === pdfRun) {
        delete root.dataset.pdfFigures;
        updateRenderWarnings();
      }
    }
  }

  // Drafts are tab-local, never notes in the cloud. Use the source and GitHub
  // view as well as the logical notes key: branches can share that key.
  const noteDrafts = new Map();
  const noteDraftKey = () => paper && JSON.stringify([paper.key, opened.gh?.links?.view, opened.gh?.ref, NotesSync.hash(doc)]);

  function load(text, name, images, gh, arxiv) {
    // the bundled tour, as loadTour opened it (not any file that happens to be named tour.tex)
    const tour = openingTour;
    openingTour = false;
    savePlace(); // where the reader was in the paper being closed (before touring changes what counts)
    if (tour !== touring) setTouring(tour);
    // Save a note still waiting for the pen's pause against the old paper,
    // before changing its key, privacy state, or rendered passages.
    margin?.finishHandwriting?.();
    placeReady = false;
    const noteDraft = margin?.readNoteDraft?.();
    const leavingDraftKey = noteDraft ? noteDraftKey() : null;
    if (leavingDraftKey) noteDrafts.set(leavingDraftKey, { ...noteDraft, scrollTop: previewPane.scrollTop });
    clearTimeout(saveTimer);
    stopCompare();
    closeEditor(false);
    watcher = null;
    fileUrlOpen = null;
    showFolderHint(null);
    setGitHub(gh || null);
    imageUrls.forEach((u) => URL.revokeObjectURL(u));
    imageUrls = [];
    imageMap = null;
    pdfSwaps.clear();
    pdfRun++;
    delete document.documentElement.dataset.pdfFigures;
    opened = { images: images || null, gh: gh || null, arxiv: arxiv || null };
    folded = gh?.private ? new Set() : rememberedFolds;
    document.documentElement.toggleAttribute('data-private-paper', !!gh?.private);
    privateMap = {};
    privateNotationPins = [];
    setPdfLink(originalPdf, opened.arxiv);
    if (images && Object.keys(images).length && window.TeXglassArxiv) {
      imageMap = {};
      for (const [path, blob] of Object.entries(images)) imageUrls.push((imageMap[path] = URL.createObjectURL(blob)));
      drawPdfFigures(images, imageMap);
    }
    doc = text.replace(/\r\n?/g, '\n');
    fileName.textContent = name || 'untitled.tex';
    openNotes(gh && gh.path, name, doc);
    updateLibraryButton();
    setDirty(false);
    clearPreview();
    parserWarnings = [];
    status.removeAttribute('title');
    updateRenderWarnings();
    const shown = render();
    previewPane.scrollTop = 0;
    if (viewHistory) viewHistory.clear(); // a new document: nowhere to go back to
    reopenPlace(shown);
    if (!gh?.private) {
      // the stored copy again (a reload's stand-in while the paper is fetched): what is known of its figures stays
      // (null images: none to hand; an import that found none gives {} and settles it)
      const again = !images && doc === store.get('texglass:last');
      store.set('texglass:last', doc);
      store.set('texglass:last-name', name || '');
      store.set('texglass:last-arxiv', opened.arxiv || '');
      // figures live only in this tab (unless the paper is saved offline): a reload must fetch them again
      // '1' it has some, '0' none; missing (versions before) counts as not known
      if (!again) store.set('texglass:last-images', images && Object.keys(images).length ? '1' : '0');
    }
    sharedFocus = null;
    syncUrl();
    if (noteDrafts.size) {
      const view = opened;
      const key = noteDraftKey();
      shown.then(() => {
        if (opened !== view) return;
        const draft = noteDrafts.get(key);
        if (draft) {
          const top = previewPane.scrollTop;
          previewPane.scrollTop = draft.scrollTop;
          if (margin?.restoreNoteDraft?.(draft)) {
            noteDrafts.delete(key);
            return;
          }
          previewPane.scrollTop = top;
        }
        if (leavingDraftKey) flashStatus('Note draft kept in this tab. Reopen the original paper to finish it.');
      });
    }
    return shown;
  }

  /** Scroll the preview to the block that shows the source at offset `at`. */
  function scrollToSource(at) {
    // The first block that ends after it: the one holding it, or the next one if it falls between blocks.
    const target = Array.from(previewPane.querySelectorAll('.src-block')).find((b) => Number(b.dataset.e) > at);
    if (!target) return;
    // Blocks off screen are only estimated (content-visibility), so settle the position over a few frames.
    let n = 0;
    const step = () => {
      target.scrollIntoView({ block: 'start' });
      if (++n < 4) requestAnimationFrame(step);
    };
    step();
  }

  // --- where the reader left off -----------------------------------------------
  // Each paper reopens where the reader was when they left it: closed the tab,
  // opened another paper or reloaded. Places are kept per paper (its notes key)
  // and per kind of screen (texglass:places is in src/screenprefs.js KEYS), so a
  // phone and a laptop each come back to their own spot. A place is a top-level
  // block (where it starts in the source) and how far through it the top of the
  // pane is (hostPlace), so it holds at any zoom, text width or window size.
  const PLACES_KEY = 'texglass:places';
  const PLACES_MAX = 100; // papers remembered; the ones read longest ago go first
  let placeReady = false; // the open paper is shown and back at its place: scrolling now moves it
  let placeTimer = 0;
  let placeAim = 0;
  let placePending = false; // a second aim at the place is due, unless something else scrolls first
  let hostSetTop = -1; // the scrollTop hostShow set last
  let hostAim = 0; // hostShow's frames (declared here: load() runs before the host API section)
  let placeDirty = false; // the open paper moved since its place was last saved (not counting the restore)
  let placeOwnUntil = 0; // until then, scrolls to where the restore aimed are the restore's own
  let placeSkip = false; // the paper about to open goes where its link says (?arxiv=…&goto=…, &view=…)

  /**
   * The key the open paper's place is kept under (null: none, e.g. the welcome page):
   * its notes key, and for a file known only by its name and no title (two projects'
   * untitled main.tex, often from one template) also a hash of the whole source, so
   * unrelated files of the same name don't share a place. Edits made here carry the
   * place over to the new source (savePlace); a file changed elsewhere opens at the top.
   */
  function placeKey() {
    if (touring || !paper || fileName.textContent === 'welcome.tex') return null;
    if (/^tex:[^#]*$/.test(paper.key)) return paper.key + '~' + NotesSync.hash(doc);
    return paper.key;
  }
  let placeKeyNow = null; // the key the open paper's place was read or saved under
  let placeViewNow = 'null'; // the view (JSON) last read or saved with it

  // The address bar follows the paper on screen: ?arxiv=<id> for an arXiv paper,
  // ?gh=<link> for a public GitHub file, nothing for anything else. A link's other parts (&goto=, &view=, ?tour, ?gh=…)
  // are done with once the page has opened, so a reload, or a tab the phone
  // closed and opens again, comes back to the paper and place last read instead
  // of the paper and section the link first opened.
  const LINK_PARAMS = ['arxiv', 'gh', 'github', 'preprint', 'goto', 'view', 'compare', 'tour', 'open', 'file'];
  // Reopening the paper read last by itself (?arxiv=/?gh=, to get its figures back) keeps
  // the source as the reader left it, edits made here included, not the downloaded one.
  // keep = {arxiv} or {gh}, passed along with that one request: the paper it is about.
  const samePaper = (keep, arxiv, gh) => !!keep && (keep.arxiv
    ? !!(arxiv && window.TeXglassArxiv && TeXglassArxiv.parseId(arxiv) === TeXglassArxiv.parseId(keep.arxiv))
    : !!(keep.gh && gh && gh.links && gh.links.view === keep.gh));
  /** The source on screen, if it is still the paper keep is about (edits made while it downloaded included); else null. */
  const liveSource = (keep) => (doc != null && samePaper(keep, opened.arxiv, opened.gh) ? doc : null);
  /**
   * The reader opened something else while that reopen downloaded (or looked for its saved
   * copy): it is dropped, not shown over it. keep.inst: the document standing in (each load()
   * makes a new `opened`), so another document, even of the same paper, wins.
   */
  const movedOn = (keep) => !!keep && (keep.inst ? opened !== keep.inst : !samePaper(keep, opened.arxiv, opened.gh));
  /** After a startup lookup: still the document that was there when it began (opts.since)? */
  const stillAt = (since) => since == null || opened === since;
  let fileUrlOpen = null; // the ?file= address the open paper was read from (see openFileUrl)
  let urlHold = false; // a link's paper is on its way: its address stays until it opens (a failed open can be reloaded)
  function syncUrl() {
    if (urlHold) return;
    try {
      const u = new URL(location.href);
      for (const k of LINK_PARAMS) u.searchParams.delete(k);
      const id = opened.arxiv && !opened.gh && window.TeXglassArxiv ? TeXglassArxiv.parseId(opened.arxiv) : null;
      if (fileUrlOpen) u.searchParams.set('file', fileUrlOpen);
      else if (id) u.searchParams.set('arxiv', id);
      // a public GitHub file (a preprint too) keeps its link: a reload fetches it, and its figures, again
      else if (opened.gh && !opened.gh.private && opened.gh.links && opened.gh.links.view) u.searchParams.set('gh', opened.gh.links.view);
      const next = u.pathname + u.search + u.hash;
      if (next !== location.pathname + location.search + location.hash) history.replaceState(history.state, '', next);
    } catch (e) { /* a page that may not change its address (sandboxed) */ }
  }

  /**
   * The reader's own view on screen, kept with the place: Read pinned items, What does
   * this use?, a search by use. null for the whole paper, and for views that came in a
   * link or a pin set opened for a while (those end when the paper closes).
   */
  let sharedFocus = null; // the temporary set a link's What does this use? / search by use showed in (picker.temp())
  /** The view that came in a link is on screen (it is the sharer's, not kept as the reader's). */
  function sharedShowing() {
    if (sharedView && picker && picker.isShared()) return true;
    // that very set: once it is left, one the reader opens, even with the same results, is theirs
    return !!(sharedFocus && picker && picker.temp && picker.temp() === sharedFocus);
  }
  /** What does this use? or a search by use, as placeView gives them, or null. */
  function focusView() {
    const f = insight && insight.focused && insight.focused();
    const temp = picker && picker.temp && picker.temp();
    if (!f || !temp || temp.edited) return null;
    if (f.search) return temp.partial ? null : { m: 's', s: { inc: f.search.inc, exc: f.search.exc, any: f.search.any, direct: f.search.direct } };
    // (p: Direct rather than All levels)
    if (f.key) return temp.partial ? { m: 'u', f: f.key, d: f.dir, p: 1 } : { m: 'u', f: f.key, d: f.dir };
    return null;
  }

  function placeView() {
    if (!insight || !picker || sharedShowing()) return null;
    const fv = focusView();
    if (fv) return fv;
    const temp = picker.temp && picker.temp();
    if (picker.mode() === 'view' && !temp && !picker.isShared()) return { m: 'p' };
    return null;
  }

  /** Bring back a view placeView() gave; whether it showed. */
  function showPlaceView(v) {
    if (!v || !insight || !picker) return false;
    try {
      if (v.m === 'p') {
        // pinned results and equations, or pinned passages only: the picker's own items
        const any = insight.pinnedEls().length || (margin && margin.pinnedTextEls ? margin.pinnedTextEls().length : 0);
        if (!any) return false;
        picker.show();
        return picker.mode() === 'view';
      }
      if (v.m === 'u') { const el = insight.elOfKey(v.f); if (el) insight.focus(el, v.d, { depth: v.p ? 'direct' : 'all' }); return !!insight.focused(); }
      if (v.m === 's') return !!insight.showUses(v.s);
    } catch (e) { /* not in this version of the paper */ }
    return false;
  }

  function readPlaces() {
    try {
      const all = JSON.parse(store.get(PLACES_KEY) || '{}');
      return all && typeof all === 'object' && !Array.isArray(all) ? all : {};
    } catch (e) { return {}; }
  }

  /** Remember where the open paper is scrolled to. */
  function savePlace() {
    clearTimeout(placeTimer);
    const key = placeReady && placeKey();
    if (!key || renderedDoc !== doc) return;
    // a view from a link on screen: where it is scrolled says nothing about the reader's own place or view
    if (sharedShowing()) return;
    const all = readPlaces();
    const was = placeKeyNow;
    placeKeyNow = key;
    const view = placeView();
    if (JSON.stringify(view) !== placeViewNow) placeDirty = true; // a view opened or closed here
    // Only a move made in this tab is written: a tab left untouched must not put back
    // an older place over one another tab saved since. Edited here, an untitled file's
    // key changes with its source: its place moves to the new key.
    if (!placeDirty) {
      if (!was || was === key || !all[was]) return;
      all[key] = all[was];
      delete all[was];
      store.set(PLACES_KEY, JSON.stringify(all));
      return;
    }
    placeDirty = false;
    if (was && was !== key) delete all[was];
    const p = hostPlace();
    placeViewNow = JSON.stringify(view);
    if (p.top < 1 && !view) delete all[key]; // at the very top of the whole paper: as it would open anyway
    else all[key] = Object.assign({ at: p.at, f: Math.round(p.f * 1000) / 1000, t: Date.now() }, view ? { v: view } : {});
    const keys = Object.keys(all);
    if (keys.length > PLACES_MAX) {
      keys.sort((a, b) => (all[b].t || 0) - (all[a].t || 0));
      for (const k of keys.slice(PLACES_MAX)) delete all[k];
    }
    // an empty map, never a missing key: a missing copy for this screen would read another screen's places
    store.set(PLACES_KEY, JSON.stringify(all));
  }

  /** Once the paper just opened is shown, scroll it back to where it was left. */
  function reopenPlace(shown) {
    forgetPlaceAim(); // also the last paper's aim still running: its offset means nothing here
    placeDirty = false;
    const key = placeKey();
    placeKeyNow = key;
    // a note draft left in this tab brings the reader back to it instead (load)
    const place = key && !placeSkip && !noteDrafts.has(noteDraftKey()) && readPlaces()[key];
    placeSkip = false;
    placeViewNow = 'null';
    const view = opened;
    Promise.resolve(shown).then(() => {
      if (opened !== view) return;
      // the view that was on first: it hides the rest of the paper, which moves the place
      if (place && place.v && showPlaceView(place.v)) placeViewNow = JSON.stringify(placeView());
      if (place && Number.isFinite(place.at) && Number.isFinite(place.f) && (previewPane.scrollTop < 1 || place.v)) {
        const f = Math.max(0, Math.min(1, place.f));
        placeOwnUntil = Date.now() + 1200;
        hostShow(place.at, f);
        // Formulas and figures drawn late (phones, diagrams) change heights: aim once
        // more, unless the paper was scrolled meanwhile (the reader, a jump).
        placePending = true;
        placeAim = setTimeout(() => {
          if (placePending && opened === view && !readerActive()) { placeOwnUntil = Date.now() + 700; hostShow(place.at, f); }
          placePending = false;
        }, 500);
      }
      placeReady = true;
    }, () => { if (opened === view) placeReady = true; });
  }

  /** A jump elsewhere (a link's goto=, a shared view) wins over the place the paper was left at. */
  function forgetPlaceAim() {
    clearTimeout(placeAim);
    placePending = false;
    cancelAnimationFrame(hostAim);
  }

  previewPane.addEventListener('scroll', () => {
    // scrolled by something other than the aim at the place (the reader, a jump): leave it there
    const own = Date.now() < placeOwnUntil && Math.abs(previewPane.scrollTop - hostSetTop) <= 1;
    if (placePending && !own) forgetPlaceAim();
    if (!placeReady || own) return;
    placeDirty = true;
    clearTimeout(placeTimer);
    placeTimer = setTimeout(savePlace, 500);
  }, { passive: true });
  window.addEventListener('pagehide', savePlace);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') savePlace(); });

  function setPdfLink(link, id) {
    const paper = id && window.TeXglassArxiv && TeXglassArxiv.parseId(id);
    link.hidden = !paper;
    if (paper) link.href = `https://arxiv.org/pdf/${paper}`;
    else link.removeAttribute('href');
  }

  // Where the open document came from on GitHub: { links: { view, edit, dev }, path }.
  const ghLink = $('gh-link');
  const githubRefresh = $('github-refresh');
  function setGitHub(gh) {
    ghLink.hidden = !gh;
    // Commit permalinks deliberately stay pinned. Never guess a branch for one.
    const ref = (gh?.private && gh.ref) || window.TeXglassGitHub?.parseUrl(gh?.links?.view)?.rest[0];
    if (githubRefresh) githubRefresh.hidden = !ref || /^[a-f0-9]{40}$/i.test(ref);
    if (gh) {
      ghLink.href = gh.links.edit;
      ghLink.title = `Open ${gh.path} on GitHub to edit and commit it. Or press "." there to edit it in github.dev.`;
    } else {
      ghLink.removeAttribute('href');
      ghLink.removeAttribute('title');
    }
    if (!gh?.private) store.set('texglass:last-gh', gh ? JSON.stringify(gh) : '');
  }

  // --- folding sections and proofs -------------------------------------------

  // Folded items are remembered by their text, so they stay folded across
  // re-renders and edits elsewhere in the document.
  const rememberedFolds = new Set();
  let folded = rememberedFolds;
  let privateMap = {};
  let privateNotationPins = [];
  try { JSON.parse(store.get('texglass:folds') || '[]').forEach((k) => rememberedFolds.add(k)); } catch (e) { /* ignore */ }
  const saveFolds = () => {
    if (!opened.gh?.private) store.set('texglass:folds', JSON.stringify(Array.from(folded).slice(-500)));
  };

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
      if (block.classList.contains('diff-old')) continue; // an older version's block, shown while comparing
      const lvl = levelOf(block);
      if (hideAt && lvl && lvl <= hideAt) hideAt = 0;
      const isEditor = editing && block === editing.el;
      block.classList.toggle('fold-hidden', !!hideAt && !isEditor);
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
    for (const proof of preview.querySelectorAll('.proof')) {
      if (proof.closest('.diff-old')) continue;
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
    }
    const proofs = preview.querySelectorAll('.proof').length;
    const allFolded = proofs > 0 && preview.querySelectorAll('.proof.folded').length === proofs;
    const fp = $('fold-proofs');
    const fpLabel = allFolded ? 'Show proofs' : 'Hide proofs';
    const fpText = fp.querySelector('.tb-label');
    if (fpText) fpText.textContent = fpLabel;
    else fp.textContent = fpLabel;
    fp.setAttribute('aria-label', fpLabel);
    fp.title = proofs === 0 ? 'This document has no proofs' : allFolded ? 'Show proofs: unfold every proof' : 'Hide proofs: fold every proof to its first line';
    fp.setAttribute('aria-pressed', String(allFolded));
    fp.disabled = proofs === 0;
  }

  function setFold(key, on) {
    if (on) folded.add(key);
    else folded.delete(key);
    saveFolds();
  }

  /** Unfold whatever hides `el`, so a reference to it can be followed. */
  function reveal(el) {
    let changed = false;
    const proof = el.closest('.proof.folded');
    if (proof) {
      setFold(proof.querySelector('.fold-toggle').dataset.key, false);
      changed = true;
    }
    let block = el.closest('#preview > *');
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
    if (changed) applyFolds();
  }

  // Registered before the Edit-mode click handler, so toggles never open the editor.
  preview.addEventListener('click', (e) => {
    const btn = e.target.closest('.fold-toggle');
    const onFormula = !!e.target.closest('.math-copyable .math[data-tex]'); // that click copies it
    const foldedProof = !btn && !onFormula && mode !== 'edit' && e.target.closest('.proof.folded');
    const heading = !btn && !onFormula && mode !== 'edit' && !e.target.closest('a') && e.target.closest('#preview > .src-block > h1, #preview > .src-block > h2, #preview > .src-block > h3, #preview > .src-block > h4');
    const target = btn || (foldedProof && foldedProof.querySelector('.fold-toggle')) || (heading && heading.querySelector(':scope > .fold-toggle'));
    if (!target) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    setFold(target.dataset.key, !folded.has(target.dataset.key));
    applyFolds();
  });

  $('fold-proofs').addEventListener('click', () => {
    const toggles = Array.from(preview.querySelectorAll('.proof > p:first-child > .fold-toggle'));
    const fold = !toggles.every((t) => folded.has(t.dataset.key));
    toggles.forEach((t) => setFold(t.dataset.key, fold));
    applyFolds();
  });

  // --- in-place editing ------------------------------------------------------

  function setMode(requestedMode) {
    mode = requestedMode === 'edit' ? 'edit' : 'preview';
    const isEditing = mode === 'edit';
    document.body.classList.toggle('mode-edit', isEditing);
    if (copier) copier.setEnabled(!isEditing && featureOn('copyMath'));
    updateStudy();
    updateProgress();
    if (steps) steps.setEnabled(featureOn('proofSteps') && !isEditing);
    for (const k of ['preview', 'edit']) $('mode-' + k).setAttribute('aria-pressed', String(mode === k));
    store.set('texglass:mode', mode);
    if (!isEditing) closeEditor(true);
  }

  function makeEditor() {
    const el = document.createElement('div');
    el.className = 'inline-editor';
    const textarea = document.createElement('textarea');
    textarea.id = 'inline-source';
    textarea.spellcheck = false;
    textarea.setAttribute('aria-label', 'LaTeX source of this block');
    const hint = document.createElement('div');
    hint.className = 'inline-hint';
    hint.textContent = 'Type \\ for commands and snippets (Tab jumps between fields) · Esc or click outside to finish · ↑/↓ at the edges move between blocks';
    const previewEl = document.createElement('div');
    previewEl.className = 'inline-preview';
    el.append(textarea, hint, previewEl);
    const aids = window.TeXglassEditor ? TeXglassEditor.attach(textarea, editorOptions) : { refresh() {}, close() {} };
    textarea.addEventListener('input', onBlockInput);
    textarea.addEventListener('keydown', onBlockKey);
    return { el, textarea, previewEl, aids };
  }

  /** Open the source range [s, e) for editing, with the caret at `caret`. */
  function openEditor(s, e, caret) {
    if (editing) closeEditor(false);
    const ed = makeEditor();
    editing = Object.assign(ed, { s, len: e - s, inside: [], insideHtml: '' });
    ed.textarea.value = doc.slice(s, e);
    ed.aids.refresh();
    // Put the editor where the block was, so the page does not jump, and show
    // the block's rendering under it.
    const k = shown.findIndex((entry) => {
      const el = blockOf(entry);
      return el && Number(el.dataset.s) === s;
    });
    if (k >= 0) {
      const entry = shown[k];
      entry.nodes[0].before(ed.el);
      shown.splice(k, 1);
      ed.inside = [entry];
      ed.insideHtml = entry.html;
      ed.previewEl.replaceChildren(...entry.nodes);
    } else {
      const next = shown.find((entry) => {
        const el = blockOf(entry);
        return el && Number(el.dataset.s) >= s;
      });
      preview.insertBefore(ed.el, next ? next.nodes[0] : null);
    }
    applyFolds();
    autosize();
    ed.textarea.focus({ preventScroll: true });
    const pos = Math.max(0, Math.min(caret == null ? 0 : caret, ed.textarea.value.length));
    ed.textarea.setSelectionRange(pos, pos);
  }

  /** Close the inline editor, putting the block it shows back in its place. */
  // The paper takes the focus (the arrow keys then scroll it). Not every engine makes a
  // scroll container focusable on its own (Safari doesn't, nor does any when the paper
  // fits without scrolling), so it gets tabindex -1 for this focus and loses it on blur,
  // which leaves the page's Tab order as it was.
  function focusPaper() {
    if (!previewPane.hasAttribute('tabindex')) {
      previewPane.setAttribute('tabindex', '-1');
      previewPane.addEventListener('blur', () => previewPane.removeAttribute('tabindex'), { once: true });
    }
    previewPane.focus({ preventScroll: true });
  }

  function closeEditor(rerender) {
    if (!editing) return;
    const { el, inside } = editing;
    const top = el.getBoundingClientRect().top;
    editing = null;
    // The editor sits after every block that comes before it in the source.
    let at = 0;
    while (at < shown.length && shown[at].nodes.length && el.compareDocumentPosition(shown[at].nodes[0]) & Node.DOCUMENT_POSITION_PRECEDING) at++;
    const nodes = inside.flatMap((entry) => entry.nodes);
    // Esc or Ctrl+Enter: the keys go on to the paper (arrows scroll it), not to nowhere.
    const hadFocus = el.contains(document.activeElement);
    if (el.parentNode) el.replaceWith(...nodes);
    else nodes.forEach((n) => n.remove());
    shown.splice(at, 0, ...inside);
    if (hadFocus && rerender !== false) focusPaper();
    if (rerender === false) return;
    applyFolds();
    // Keep the block that was being edited where it was on screen.
    const block = nodes.find((n) => n.nodeType === 1);
    if (block) previewPane.scrollTop += block.getBoundingClientRect().top - top;
    if (doc !== renderedDoc) render();
  }

  function onBlockInput() {
    const value = editing.textarea.value;
    const delta = value.length - editing.len;
    doc = doc.slice(0, editing.s) + value + doc.slice(editing.s + editing.len);
    editing.len = value.length;
    // Blocks further down moved in the source; keep their ranges right until
    // the next render, so clicking one opens the right text.
    if (delta) {
      for (const entry of shown) {
        const b = blockOf(entry);
        if (b && Number(b.dataset.s) > editing.s) {
          b.dataset.s = Number(b.dataset.s) + delta;
          b.dataset.e = Number(b.dataset.e) + delta;
        }
      }
    }
    setDirty(true);
    autosize();
    rememberSoon();
    clearTimeout(renderTimer);
    renderTimer = setTimeout(render, 120);
  }

  function autosize() {
    const t = editing.textarea;
    t.style.height = 'auto';
    t.style.height = t.scrollHeight + 2 + 'px';
  }

  function siblingBlock(dir) {
    let node = dir < 0 ? editing.el.previousElementSibling : editing.el.nextElementSibling;
    while (node && !node.classList.contains('src-block')) {
      node = dir < 0 ? node.previousElementSibling : node.nextElementSibling;
    }
    return node;
  }

  function onBlockKey(e) {
    const t = e.target;
    if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) {
      e.preventDefault();
      closeEditor(true);
    } else if (e.key === 'Tab' && !e.shiftKey) {
      e.preventDefault();
      t.setRangeText('  ', t.selectionStart, t.selectionEnd, 'end');
      onBlockInput();
    } else if (e.key === 'ArrowUp' && t.selectionStart === 0 && t.selectionEnd === 0) {
      const prev = siblingBlock(-1);
      if (prev) {
        e.preventDefault();
        openEditor(Number(prev.dataset.s), Number(prev.dataset.e), Infinity);
      }
    } else if (e.key === 'ArrowDown' && t.selectionStart === t.value.length && t.selectionEnd === t.value.length) {
      const next = siblingBlock(1);
      if (next) {
        e.preventDefault();
        openEditor(Number(next.dataset.s), Number(next.dataset.e), 0);
      }
    }
  }

  /** Guess where in the block's source the reader clicked. */
  function caretFor(block, e) {
    const s = Number(block.dataset.s);
    const text = doc.slice(s, Number(block.dataset.e));
    const math = e.target.closest('.katex');
    if (math) {
      const ann = math.querySelector('annotation');
      const tex = ann ? ann.textContent.trim() : '';
      for (const n of [30, 15, 8, 4]) {
        const needle = tex.slice(0, n);
        if (needle.length < Math.min(n, tex.length)) continue;
        const k = needle ? text.indexOf(needle) : -1;
        if (k >= 0) return k;
      }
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
    if (!node || node.nodeType !== 3 || !block.contains(node)) return 0;
    // Position of the click within the block's rendered text, as a fraction.
    const range = document.createRange();
    range.selectNodeContents(block);
    range.setEnd(node, offset);
    const fraction = range.toString().length / Math.max(1, block.textContent.length);
    const head = (/[\p{L}\p{N}]{1,16}$/u.exec(node.data.slice(0, offset)) || [''])[0];
    const tail = (/^[\p{L}\p{N}]{0,16}/u.exec(node.data.slice(offset)) || [''])[0];
    const word = head + tail;
    if (word.length >= 2) {
      let best = -1;
      let bestDist = Infinity;
      for (let k = text.indexOf(word); k >= 0; k = text.indexOf(word, k + 1)) {
        const dist = Math.abs(k / text.length - fraction);
        if (dist < bestDist) { best = k; bestDist = dist; }
      }
      if (best >= 0) return best + head.length;
    }
    return Math.round(fraction * text.length);
  }

  function addBlockAtEnd() {
    if (mode !== 'edit') setMode('edit');
    let pos = doc.search(/\\end\s*\{document\}/);
    if (pos < 0) pos = doc.length;
    const before = doc.slice(0, pos).replace(/\s*$/, '');
    const sep = before ? '\n\n' : '';
    doc = before + sep + '\n\n' + doc.slice(pos);
    openEditor(before.length + sep.length, before.length + sep.length, 0);
    editing.el.scrollIntoView({ block: 'center' });
  }

  preview.addEventListener('click', (e) => {
    if (mode !== 'edit') return;
    if (editing && editing.el.contains(e.target)) return;
    if (String(window.getSelection())) return; // the reader is selecting text
    const block = e.target.closest('.src-block');
    e.preventDefault();
    e.stopPropagation(); // the clicked node may be gone after re-rendering
    if (!block) {
      closeEditor(true);
      return;
    }
    hidePopover();
    openEditor(Number(block.dataset.s), Number(block.dataset.e), caretFor(block, e));
  });
  previewPane.addEventListener('click', (e) => {
    if (mode === 'edit' && editing && !preview.contains(e.target) && !e.target.closest('#add-block')) closeEditor(true);
  });

  $('mode-preview').addEventListener('click', () => setMode('preview'));
  $('mode-edit').addEventListener('click', () => setMode('edit'));
  $('add-block').addEventListener('click', addBlockAtEnd);

  // --- opening and saving files -------------------------------------------------

  const Local = window.TeXglassLocal;
  const LATEX_TYPES = [{ description: 'LaTeX or TeXmark', accept: { 'text/x-tex': ['.tex', '.ltx', '.latex', '.tmd'] } }];
  const ARCHIVE_TYPES = [{ description: 'Zipped or tarred LaTeX sources', accept: { 'application/zip': ['.zip'], 'application/gzip': ['.gz', '.tgz'], 'application/x-tar': ['.tar'] } }];
  const isArchive = (name) => !!(Local && Local.isArchive && Local.isArchive(name));

  /** Pick a .tex file (or several, or an archive); `archives` picks only .zip / .tar.gz files. */
  async function openWithPicker(archives) {
    archives = archives === true;
    const input = (archives && $('archive-input')) || $('file-input');
    // The picker is not allowed inside an embedded frame; use the plain file input there.
    if (window.showOpenFilePicker && !inFrame) {
      try {
        const types = archives ? ARCHIVE_TYPES : Local && Local.isArchive ? LATEX_TYPES.concat(ARCHIVE_TYPES) : LATEX_TYPES;
        const handles = await window.showOpenFilePicker({ types, multiple: !archives && !!Local, id: 'texglass-open' });
        if (handles.length === 1 && !isArchive(handles[0].name)) await openHandle(handles[0]);
        else await openFiles(await Promise.all(handles.map((h) => h.getFile())));
      } catch (e) {
        if (e.name !== 'AbortError') input.click();
      }
    } else {
      input.click();
    }
  }
  const openArchivePicker = () => openWithPicker(true);

  /** Open a .zip, .tar or .tar.gz of a document's folder. */
  async function openArchive(file) {
    showStatus(`Unpacking ${file.name}…`);
    let raw;
    try {
      raw = await Local.readArchive(file);
    } catch (e) {
      flashStatus('Could not open the archive: ' + (e.message || e.name));
      return false;
    }
    if (!Object.keys(raw).some((p) => Local.isText(p))) {
      flashStatus(`${file.name} has no .tex file in it`);
      return false;
    }
    return openRaw(raw, file.name);
  }

  /**
   * Open a whole folder: its main .tex file with what it pulls in (\input
   * files, local packages, bibliography, figures). Chromium's folder picker
   * also lets TeXglass watch the files; elsewhere a folder <input> reads them once.
   */
  async function openFolder() {
    if (!Local) return openWithPicker();
    if (window.showDirectoryPicker && !inFrame) {
      let dir;
      try {
        dir = await window.showDirectoryPicker(fileHandle ? { startIn: fileHandle, id: 'texglass-folder' } : { id: 'texglass-folder' });
      } catch (e) {
        if (e.name === 'AbortError') return;
        $('folder-input').click();
        return;
      }
      showStatus(`Reading ${dir.name}…`);
      try {
        const { raw, handles } = await Local.readDirectoryHandle(dir);
        openRaw(raw, dir.name, handles);
      } catch (e) {
        flashStatus('Could not read the folder: ' + (e.message || e.name));
      }
    } else {
      $('folder-input').click();
    }
  }

  async function openHandle(handle) {
    fileHandle = handle;
    const file = await handle.getFile();
    lastModified = file.lastModified;
    const text = await file.text();
    load(text, file.name);
    flashStatus('Watching the file for changes');
    suggestFolder(text, file.name);
  }

  async function openFile(file) {
    fileHandle = null;
    const text = await file.text();
    load(text, file.name);
    suggestFolder(text, file.name);
  }

  /** Whether a file other than .tex could still be LaTeX: plain text, or a name with no known binary ending. */
  function textLike(file) {
    if (/^text\//.test(file.type || '') || /\.(txt|sty|cls|bbl|bib)$/i.test(file.name)) return true;
    return !/\.[a-z0-9]{2,5}$/i.test(file.name) && !/^(image|video|audio|application\/pdf)/.test(file.type || '');
  }

  /** Several files (from a picker or an input): one .tex file opens alone, more as a folder. */
  async function openFiles(files) {
    files = Array.from(files);
    const archive = files.find((f) => isArchive(f.name));
    if (archive) return openArchive(archive);
    const tex = files.filter((f) => /\.(tex|ltx|latex|tmd)$/i.test(f.name));
    // a picture, PDF or the like (an iPhone's picker lets any file through)
    if (files.length === 1 && !tex.length && !textLike(files[0])) {
      flashStatus(`${files[0].name} is not a .tex file`);
      return false;
    }
    if (files.length === 1 ||!Local || (tex.length === 1 && files.length === 1)) return openFile(files[0]);
    showStatus('Reading the files…');
    openRaw(await Local.readFileList(files), files.length + ' files');
  }

  /** The file that was open on its own, when its folder is opened next: it is the main file if it is a whole document. */
  let soloName = null;

  /** Open a folder's files ({ path: bytes }); `handles` ({ path: file handle }) watches them for changes. */
  function openRaw(raw, label, handles) {
    let opened;
    try {
      let main = null;
      if (soloName) {
        // The file that was open, if it is a whole document (has \documentclass) and sits in this folder.
        const paths = Object.keys(Local.stripCommonFolder(Object.assign({}, raw)));
        const hits = paths.filter((p) => p.split('/').pop() === soloName).sort((x, y) => x.length - y.length);
        const full = Object.keys(raw).find((p) => p.endsWith(hits[0] || '\u0000'));
        if (hits[0] && full && /\\documentclass/.test(new TextDecoder().decode(raw[full]))) main = hits[0];
      }
      opened = Local.fromFolder(raw, { main });
    } catch (e) {
      flashStatus(e.message);
      return false;
    }
    fileHandle = null; // the source shown is the files put together; Save downloads it rather than overwriting the main file
    load(opened.source, opened.name, opened.images);
    soloName = null;
    const others = opened.files.length - 1;
    flashStatus(`Opened ${opened.main}` + (others > 0 ? ` from ${label}, with ${others} other file${others === 1 ? '' : 's'}` : ''));
    if (handles) watcher = folderWatcher(raw, handles);
    return true;
  }

  /** Watches the LaTeX files of a folder chosen with the folder picker. */
  function folderWatcher(raw, handles) {
    const times = {};
    const texts = Object.keys(handles).filter((p) => Local.isText(p));
    const ready = Promise.all(texts.map(async (p) => { times[p] = (await handles[p].getFile()).lastModified; }));
    return {
      async check() {
        await ready;
        let changed = false;
        for (const p of texts) {
          const f = await handles[p].getFile();
          if (f.lastModified === times[p]) continue;
          times[p] = f.lastModified;
          raw[p] = new Uint8Array(await f.arrayBuffer());
          changed = true;
        }
        return changed ? Local.fromFolder(raw).source : null;
      },
    };
  }

  /**
   * Open a file:// address, which the browser extension can read once it is
   * allowed to "access file URLs": the file and the files it pulls in, read
   * from beside it, and read again when they change.
   */
  async function openFileUrl(url) {
    let u;
    try { u = new URL(url); } catch (e) { u = null; }
    if (!u || u.protocol !== 'file:' || !Local) {
      flashStatus('Not a file on this computer: ' + url);
      return false;
    }
    const folder = new URL('.', u);
    const name = decodeURIComponent(u.pathname.split('/').pop());
    const read = async (rel) => {
      try {
        const res = await fetch(new URL(rel.split('/').map(encodeURIComponent).join('/'), folder));
        return res.ok ? new Uint8Array(await res.arrayBuffer()) : null;
      } catch (e) {
        return null;
      }
    };
    showStatus(`Opening ${name}…`);
    const raw = await Local.gather(name, read);
    if (!raw) {
      showFileAccessHelp(name);
      return false;
    }
    let opened;
    try {
      opened = Local.fromFolder(raw, { main: name });
    } catch (e) {
      flashStatus(e.message);
      return false;
    }
    fileHandle = null;
    load(opened.source, name, opened.images);
    // the address keeps ?file=: a reload reads the file (and its figures) again
    fileUrlOpen = url;
    syncUrl();
    const others = opened.files.length - 1;
    flashStatus(others > 0 ? `Opened ${name} with ${others} other file${others === 1 ? '' : 's'} from its folder` : `Opened ${name}`);
    // Read the LaTeX files again every few seconds, and follow new \input files.
    let last = {};
    for (const p of Object.keys(raw)) if (Local.isText(p)) last[p] = new TextDecoder().decode(raw[p]);
    watcher = {
      async check() {
        let changed = false;
        for (const p of Object.keys(last)) {
          const b = await read(p);
          const t = b ? new TextDecoder().decode(b) : null;
          if (t != null && t !== last[p]) changed = true;
        }
        if (!changed) return null;
        const fresh = await Local.gather(name, read);
        if (!fresh) return null;
        last = {};
        for (const p of Object.keys(fresh)) if (Local.isText(p)) last[p] = new TextDecoder().decode(fresh[p]);
        return Local.fromFolder(fresh, { main: name }).source;
      },
    };
    return true;
  }

  // --- the bar that offers to open a lone file's folder, and other notes about opening files ---

  const folderHint = $('folder-hint');
  const folderHintText = $('folder-hint-text');
  const folderHintOpen = $('folder-hint-open');
  /** Show a note in the bar under the toolbar, with a button (null hides it). */
  function showFolderHint(text, button) {
    if (!folderHint) return;
    folderHint.hidden = !text;
    folderHintText.textContent = text || '';
    folderHintOpen.hidden = !button;
    if (button) folderHintOpen.textContent = button;
  }

  /** After a file opens on its own: if it \inputs files or shows figures, offer to open its folder. */
  function suggestFolder(text, name) {
    if (!Local) return;
    const m = Local.missing(text);
    const parts = [];
    if (m.inputs.length) parts.push(`${m.inputs.length} other file${m.inputs.length === 1 ? '' : 's'} (\\input)`);
    if (m.figures.length) parts.push(`${m.figures.length} figure${m.figures.length === 1 ? '' : 's'}`);
    if (!parts.length) return;
    soloName = name;
    showFolderHint(`${name} uses ${parts.join(' and ')} that TeXglass cannot see. Open its folder to include them.`, 'Open its folder');
  }

  /** When the extension may not read a file:// address: say how to allow it. */
  function showFileAccessHelp(name) {
    const chromium = location.protocol === 'chrome-extension:';
    showStatus('');
    showFolderHint(chromium
      ? `TeXglass could not read ${name}. To open .tex files from this computer directly, turn on "Allow access to file URLs" for TeXglass in your browser's extension settings (chrome://extensions or edge://extensions, then Details). Or choose the file here.`
      : `This browser does not let extensions read ${name} from its address. Choose the file (or its folder) here instead.`,
    'Choose the file');
    soloName = name;
    folderHintOpen.dataset.action = 'file';
  }

  if (folderHint) {
    folderHintOpen.addEventListener('click', () => {
      const action = folderHintOpen.dataset.action;
      delete folderHintOpen.dataset.action;
      showFolderHint(null);
      if (action === 'file') openWithPicker();
      else openFolder();
    });
    $('folder-hint-close').addEventListener('click', () => showFolderHint(null));
  }

  // --- opening from this computer: the dialog behind ?open (the extension's "Open a .tex file" menu item) ---

  const localDialog = $('local-dialog');
  function showLocalDialog() {
    if (!localDialog) return openWithPicker();
    $('local-file-access').hidden = location.protocol !== 'chrome-extension:';
    if (localDialog.showModal) localDialog.showModal();
    else localDialog.setAttribute('open', '');
    $('local-file').focus();
  }
  if (localDialog) {
    const closeLocal = () => (localDialog.open && localDialog.close ? localDialog.close() : localDialog.removeAttribute('open'));
    $('local-file').addEventListener('click', () => { closeLocal(); openWithPicker(); });
    $('local-folder').addEventListener('click', () => { closeLocal(); openFolder(); });
    const zip = $('local-archive');
    if (zip) zip.addEventListener('click', () => { closeLocal(); openArchivePicker(); });
    $('local-cancel').addEventListener('click', closeLocal);
    localDialog.addEventListener('click', (e) => { if (e.target === localDialog) closeLocal(); });
  }
  for (const [id, fn] of [['arxiv-local-file', openWithPicker], ['arxiv-local-folder', openFolder], ['arxiv-local-archive', openArchivePicker]]) {
    const el = $(id);
    if (el) el.addEventListener('click', () => {
      if (arxivDialog && arxivDialog.open) arxivDialog.close();
      fn();
    });
  }

  // Saves to a file handle go one at a time, each writing the source as it is
  // when its turn comes; the file counts as saved only if nothing changed meanwhile.
  let saveQueue = Promise.resolve();
  function save() {
    if (fileHandle && fileHandle.createWritable) {
      const handle = fileHandle;
      const view = opened; // which opening of the file (load() makes a new one, even for the same handle)
      const same = () => fileHandle === handle && opened === view;
      const write = async () => {
        if (!same()) return; // another file was opened meanwhile
        const text = doc;
        try {
          const w = await handle.createWritable();
          await w.write(text);
          await w.close();
          const modified = (await handle.getFile()).lastModified;
          if (!same()) return;
          lastModified = modified;
          if (doc === text) {
            setDirty(false);
            flashStatus('Saved');
          }
        } catch (e) {
          if (same()) flashStatus('Could not save: ' + (e.message || e.name));
        }
      };
      saveQueue = saveQueue.then(write, write);
      return saveQueue;
    }
    if (inFrame) {
      // Downloads are blocked in an embedded page; copy the source instead.
      navigator.clipboard.writeText(doc).then(
        () => flashStatus('Source copied to the clipboard'),
        () => flashStatus('Could not copy; use Source to select the text')
      );
      return;
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([doc], { type: 'text/x-tex' }));
    a.download = fileName.textContent || 'document.tex';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    setDirty(false);
    flashStatus('Downloaded');
  }

  // --- export to HTML --------------------------------------------------------

  const readAsDataUrl = (blob) =>
    new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result);
      r.onerror = () => reject(r.error);
      r.readAsDataURL(blob);
    });

  /** KaTeX's stylesheet with its fonts inside, fetched from where this page loads them; null if that fails. */
  async function katexCssWithFonts() {
    const link = document.querySelector('link[rel="stylesheet"][href*="katex"]');
    if (!link) return null;
    try {
      const res = await fetch(link.href);
      if (!res.ok) return null;
      return await TeXglassExport.embedKatexFonts(await res.text(), async (name) => {
        const r = await fetch(new URL('fonts/' + name, link.href));
        if (!r.ok) throw new Error(name);
        return (await readAsDataUrl(await r.blob())).replace(/^data:[^,]*,/, '');
      });
    } catch (e) {
      return null;
    }
  }

  /**
   * Download the document as one standalone .html page, with the math rendered
   * and the theorems numbered as in the preview, and imported figures inside it.
   * With `tools`, the page also carries the reading tools (src/reader.js):
   * reference previews, notation on hover, the side panel, Navigate and Back.
   */
  async function exportHtml(tools) {
    if (!window.TeXglassExport) return;
    showStatus('Exporting…');
    try {
      const result = await convert(doc, imageMap);
      const isBlob = (u) => u.startsWith('blob:');
      const body = await TeXglassExport.replaceImages(TeXglassExport.joinBlocks(result.blocks), isBlob, async (u) => readAsDataUrl(await (await fetch(u)).blob()));
      const cssLink = document.querySelector('link[rel="stylesheet"][href$="styles.css"]');
      const css = cssLink ? await (await fetch(cssLink.href)).text() : '';
      const diagramsJs = /class="tg-diagram/.test(body) ? await (await fetch('src/diagrams.js')).text().catch(() => '') : '';
      let reader = null;
      if (tools === true) {
        const scripts = await Promise.all(TeXglassExport.READER_SCRIPTS.map(async (f) => {
          const res = await fetch(f);
          if (!res.ok) throw new Error('missing ' + f);
          return res.text();
        }));
        reader = { scripts, data: { defs: result.defs, toc: result.toc } };
      }
      const html = TeXglassExport.page({ body, title: result.title || fileName.textContent || 'Document', css, katexCss: await katexCssWithFonts(), diagramsJs, reader });
      const name = TeXglassExport.fileName(fileName.textContent, result.title);
      if (inFrame) {
        // Downloads are blocked in an embedded page; copy the page instead.
        await navigator.clipboard.writeText(html);
        flashStatus('HTML copied to the clipboard');
        return;
      }
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      flashStatus('Exported ' + name);
    } catch (e) {
      flashStatus('Could not export: ' + (e.message || e));
    }
  }

  /**
   * Download the document as an EPUB e-book (src/epub.js): formulas as MathML,
   * a chapter per section, the e-reader's contents from the sections, figures
   * inside, and diagrams drawn here first, so they show in any e-reader.
   */
  async function exportEpub(handout) {
    if (!window.TeXglassEpub || !window.TeXglassExport) return;
    if (inFrame) {
      flashStatus('Open TeXglass in a tab of its own to export an e-book');
      return;
    }
    showStatus(handout ? 'Making the handout…' : 'Making the e-book…');
    try {
      let result;
      let body;
      if (handout === true) {
        // Read pinned items as a short e-book: the view in the reading order (src/pick.js)
        const h = await picker.handout({ ids: true });
        result = { title: (h.title || fileName.textContent || 'Document') + ' (handout)', toc: [] };
        body = h.html;
        if (/class="tg-diagram/.test(body)) body = await TeXglassEpub.drawDiagrams(body, document);
      } else {
        result = await convert(doc, imageMap);
        body = TeXglassExport.joinBlocks(result.blocks);
        if (/class="tg-diagram/.test(body)) body = await TeXglassEpub.drawDiagrams(body, document);
      }
      const link = document.querySelector('link[rel="stylesheet"][href*="katex"]');
      const katexCss = link ? await fetch(link.href).then((r) => (r.ok ? r.text() : null), () => null) : null;
      const title = result.title || fileName.textContent || 'Document';
      const { bytes, warnings } = await TeXglassEpub.build({
        body,
        title,
        toc: result.toc,
        katexCss,
        diagramsDrawn: true,
        readFont: async (name) => {
          const r = await fetch(new URL('fonts/' + name, link.href));
          return r.ok ? new Uint8Array(await r.arrayBuffer()) : null;
        },
        readImage: async (src) => {
          const blob = await (await fetch(src)).blob();
          return { data: new Uint8Array(await blob.arrayBuffer()), type: blob.type };
        },
      });
      let name = TeXglassEpub.fileName(fileName.textContent, result.title);
      if (handout === true) name = name.replace(/\.epub$/i, '-handout.epub');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([bytes], { type: 'application/epub+zip' }));
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      for (const w of warnings) console.warn('TeXglass EPUB: ' + w);
      const left = warnings.filter((w) => w.startsWith('Left out a figure')).length;
      flashStatus(`Exported ${name}${left ? ` (${left} figure${left === 1 ? '' : 's'} left out)` : ''}`);
    } catch (e) {
      flashStatus('Could not export: ' + (e.message || e));
    }
  }

  // Re-render when the file changes on disk (browsers with the File System Access API),
  // unless there are edits made here that would be lost.
  const reshow = (text) => {
    closeEditor(false);
    doc = text.replace(/\r\n?/g, '\n');
    render();
    store.set('texglass:last', doc);
  };
  setInterval(async () => {
    if (!fileHandle || document.hidden || dirty) return;
    try {
      const file = await fileHandle.getFile();
      if (file.lastModified !== lastModified) {
        lastModified = file.lastModified;
        reshow(await file.text());
      }
    } catch (e) {
      fileHandle = null;
    }
  }, 1000);

  // The same for a folder, or a file:// document and the files it pulls in.
  let checking = false;
  setInterval(async () => {
    if (!watcher || checking || document.hidden || dirty) return;
    checking = true;
    const w = watcher;
    try {
      const text = await w.check();
      if (text != null && w === watcher && text.replace(/\r\n?/g, '\n') !== doc) reshow(text);
    } catch (e) {
      if (w === watcher) watcher = null;
    } finally {
      checking = false;
    }
  }, 1500);

  // Open: the Open dialog (arXiv, GitHub, or this computer); Shift+click opens a folder.
  $('open').addEventListener('click', (e) => (e.shiftKey ? openFolder() : showArxivDialog()));
  $('save').addEventListener('click', save);
  if ($('convert-tex')) $('convert-tex').addEventListener('click', convertToTex);

  /** Convert to .tex: a TeXmark file as an ordinary LaTeX file, with the standard preamble. */
  function convertToTex() {
    if (!isTeXmark()) return;
    const tex = latexOf(doc);
    const name = (fileName.textContent || 'document.tmd').replace(/\.tmd$/i, '') + '.tex';
    if (inFrame) {
      // Downloads are blocked in an embedded page; copy the LaTeX instead.
      navigator.clipboard.writeText(tex).then(
        () => flashStatus('LaTeX copied to the clipboard'),
        () => flashStatus('Could not copy the LaTeX')
      );
      return;
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([tex], { type: 'text/x-tex' }));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    flashStatus('Downloaded ' + name);
  }
  $('export').addEventListener('click', () => exportHtml(false));
  if ($('export-reader')) $('export-reader').addEventListener('click', () => exportHtml(true));
  if ($('export-epub')) $('export-epub').addEventListener('click', () => exportEpub(false));
  if ($('ai-prompt')) $('ai-prompt').addEventListener('click', copyAiPrompt);

  /**
   * "Copy AI prompt for authors": the prompt in latex/AI-PROMPT.md, which asks
   * a chatbot for texglass.sty hints for the author's .tex file. If it can't
   * be read or copied, the page with the prompt opens instead.
   */
  async function copyAiPrompt() {
    try {
      const md = await (await fetch('latex/AI-PROMPT.md')).text();
      const m = /<!-- ai-prompt:start -->\s*````text\n([\s\S]*?)\n````/.exec(md);
      if (!m) throw new Error('no prompt in latex/AI-PROMPT.md');
      await navigator.clipboard.writeText(m[1] + '\n');
      flashStatus('AI prompt copied: paste it into a chatbot, with your .tex file');
    } catch (e) {
      window.open('https://github.com/klepo0/TeXglass/blob/main/latex/AI-PROMPT.md#the-prompt', '_blank', 'noopener');
    }
  }

  // --- the "…" menu: Save, Export, Print ---------------------------------------
  const moreBtn = $('more');
  const moreMenu = $('more-menu');
  const exportToggle = $('more-export-toggle');
  const exportOptions = $('more-export-options');
  // The compact toolbar keeps native buttons (including pressed states).
  // They still participate in the More menu's arrow-key navigation.
  const menuItems = (group = moreMenu) => [...group.querySelectorAll('[role^="menuitem"], #more-compact button, #more-compact a[href]')]
    .filter((b) => !b.hidden && !b.disabled && b.getClientRects().length);
  function sizeMoreMenu() {
    if (moreMenu.hidden) return;
    const viewport = window.visualViewport;
    const bottom = viewport ? viewport.height + viewport.offsetTop : window.innerHeight;
    const room = Math.floor(bottom - moreMenu.getBoundingClientRect().top - 8);
    moreMenu.style.setProperty('--more-menu-height', Math.max(0, room) + 'px');
  }
  function setExportOptions(open, focusFirst = false) {
    exportOptions.hidden = !open;
    exportToggle.setAttribute('aria-expanded', String(open));
    if (!open) return;
    if (focusFirst) {
      menuItems(exportOptions)[0]?.focus();
    } else {
      // Show the choices without moving the page or scrolling the trigger away.
      const panel = moreMenu.getBoundingClientRect();
      const overflow = exportOptions.getBoundingClientRect().bottom + 4 - panel.bottom;
      const beforeTrigger = exportToggle.getBoundingClientRect().top - panel.top - 4;
      if (overflow > 0 && beforeTrigger > 0) moreMenu.scrollTop += Math.min(overflow, beforeTrigger);
    }
  }
  function setMenu(open, focusFirst) {
    const wasOpen = !moreMenu.hidden;
    const returnFocus = !open && narrow.matches && moreMenu.contains(document.activeElement);
    moreMenu.hidden = !open;
    moreBtn.setAttribute('aria-expanded', String(open));
    if (open) {
      sizeMoreMenu();
      if (!wasOpen) moreMenu.scrollTop = 0;
      if (focusFirst) menuItems()[0]?.focus();
    } else {
      setExportOptions(false);
    }
    if (returnFocus) moreBtn.focus({ preventScroll: true });
  }
  window.addEventListener('resize', sizeMoreMenu);
  window.visualViewport?.addEventListener('resize', sizeMoreMenu);
  window.visualViewport?.addEventListener('scroll', sizeMoreMenu);
  // Native keyboard/AT activation enters the menu. The touch helper calls
  // .click() too, but that synthetic event should not move keyboard focus.
  moreBtn.addEventListener('click', (e) => setMenu(moreMenu.hidden, e.isTrusted && e.detail === 0));
  window.TeXglassTouch?.tap?.(moreBtn);
  moreBtn.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setMenu(true, true); }
    else if (e.key === 'Escape' && !moreMenu.hidden) { e.preventDefault(); setMenu(false); }
  });
  exportToggle.addEventListener('click', (e) => setExportOptions(exportOptions.hidden, e.detail === 0));
  // The disclosure keeps the menu open; choosing an actual action closes it.
  // Before the item acts, the focus moves to More: a dialog the item opens gives the
  // focus back to what had it, and the item itself is hidden by then.
  moreMenu.addEventListener('click', (e) => {
    const item = e.target.closest('[role^="menuitem"]');
    if (!item || item === exportToggle) return;
    const at = document.activeElement;
    if (moreMenu.contains(at) || !at || at === document.body) moreBtn.focus({ preventScroll: true });
  }, true);
  moreMenu.addEventListener('click', (e) => {
    const item = e.target.closest('[role^="menuitem"]');
    if (item && item !== exportToggle) setMenu(false);
  });
  moreMenu.addEventListener('keydown', (e) => {
    const active = document.activeElement;
    const inExport = exportOptions.contains(active);
    if (e.key === 'ArrowRight' && active === exportToggle) {
      e.preventDefault();
      setExportOptions(true, true);
    } else if (!exportOptions.hidden && (inExport || active === exportToggle) && (e.key === 'ArrowLeft' || e.key === 'Escape')) {
      e.preventDefault();
      setExportOptions(false);
      exportToggle.focus();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const items = menuItems();
      if (!items.length) return;
      e.preventDefault();
      const i = items.indexOf(active);
      if (i < 0) (e.key === 'ArrowDown' ? items[0] : items.at(-1)).focus();
      else items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setMenu(false);
      moreBtn.focus();
    } else if (e.key === 'Tab') {
      setMenu(false);
    }
  });
  document.addEventListener('pointerdown', (e) => {
    if (!moreMenu.hidden && !e.target.closest('.more-group')) setMenu(false);
  });

  // --- phones and tablets ---------------------------------------------------------
  // The reader's four frequent actions stay in reach on a phone.
  // Move the rest into More and restore their original desktop order.
  const compact = $('more-compact');
  // In pairs, as the menu shows them two to a row: Settings and theme, then the paper's actions.
  const COMPACT_MOVES = ['#settings', '#theme-toggle', '.mode-switch', '.zoom-group', '#share', '#bookmark',
    '#fold-proofs', '#scratch', '#hand-toggle', '#gh-link', '#render-actions', '#file-name']
    .map((sel) => document.querySelector('.toolbar ' + sel))
    .filter(Boolean)
    .map((el) => ({ el, parent: el.parentNode, next: el.nextSibling }));
  const moreGroup = moreBtn.closest('.more-group');
  const moreNext = moreGroup.nextSibling;
  const compactMenuItems = [$('settings'), $('theme-toggle'), $('share'), $('scratch'), warningButton, originalPdf].filter(Boolean);
  function setCompact(on) {
    if (fitted.length) unfitToolbar();
    if (on) {
      for (const m of COMPACT_MOVES) compact.appendChild(m.el);
      // Keep keyboard order and visual order the same.
      const pins = $('pins');
      pins.parentNode.insertBefore(moreGroup, pins.nextSibling);
    } else {
      for (const m of COMPACT_MOVES.slice().reverse()) m.parent.insertBefore(m.el, m.next && m.next.parentNode === m.parent ? m.next : null);
      moreGroup.parentNode.insertBefore(moreGroup, moreNext);
    }
    for (const item of compactMenuItems) {
      if (on) item.setAttribute('role', 'menuitem');
      else item.removeAttribute('role');
    }
    $('find').setAttribute('aria-label', on ? 'Find' : 'Navigate');
    compact.hidden = !on || !COMPACT_MOVES.some((m) => !m.el.hidden);
    document.body.classList.toggle('compact', on);
    if (pinsButton) pinsButton.refresh();
    if (!on) fitSoon();
  }
  // --- laptop widths: keep the toolbar on one row -------------------------------
  // Between the phone layout and a wide screen the toolbar used to wrap to a second
  // row, wherever the browser broke it. Instead, the least used controls move into
  // the top of the "…" menu, one by one, until the rest fits; they come back as the
  // window widens. The phone layout above does its own moves.
  const toolbarEl = moreBtn.closest('.toolbar');
  const FIT_MOVES = ['#hand-toggle', '.zoom-group', '#fold-proofs', '#share', '#save-offline', '#bookmark',
    '#scratch', '#theme-toggle', '.mode-switch']
    .map((sel) => toolbarEl.querySelector(':scope > ' + sel))
    .filter(Boolean)
    .map((el) => ({ el, parent: el.parentNode, next: el.nextSibling, order: [...toolbarEl.children].indexOf(el) }));
  const fitMenuItems = [$('theme-toggle'), $('share'), $('scratch'), $('fold-proofs'), $('bookmark'), $('save-offline'), $('hand-toggle')].filter(Boolean);
  let fitted = [];
  const toolbarWraps = () => {
    const kids = [...toolbarEl.children].filter((el) => el.getClientRects().length && !el.classList.contains('status'));
    if (!kids.length) return false;
    const top = Math.min(...kids.map((el) => el.offsetTop));
    return kids.some((el) => el.offsetTop > top + 8);
  };
  function unfitToolbar() {
    for (const m of fitted.slice().reverse()) m.parent.insertBefore(m.el, m.next && m.next.parentNode === m.parent ? m.next : null);
    fitted = [];
    for (const item of fitMenuItems) item.removeAttribute('role');
    toolbarEl.classList.remove('toolbar-fit-support');
  }
  function fitToolbar() {
    if (document.body.classList.contains('compact')) return;
    const focused = document.activeElement; // moving a focused button out and back loses focus
    unfitToolbar();
    if (toolbarWraps()) toolbarEl.classList.add('toolbar-fit-support'); // the Support pill gives way first (it is in the menu too)
    for (const m of FIT_MOVES) {
      if (!toolbarWraps()) break;
      if (m.el.hidden) continue;
      compact.appendChild(m.el);
      fitted.push(m);
    }
    fitted.sort((a, b) => a.order - b.order).forEach((m) => compact.appendChild(m.el)); // menu order = toolbar order
    for (const item of fitMenuItems) if (item.parentNode === compact) item.setAttribute('role', 'menuitem');
    const none = !fitted.some((m) => !m.el.hidden);
    if (compact.hidden !== none) compact.hidden = none;
    // the same button when it can still be seen (back in the toolbar, or in the open menu), else … (moved into the closed menu)
    if (focused && focused !== document.body && focused !== document.activeElement && toolbarEl.contains(focused)) {
      (focused.getClientRects().length ? focused : moreBtn).focus({ preventScroll: true });
    }
  }
  let fitFrame = 0;
  const fitSoon = () => { if (!fitFrame) fitFrame = requestAnimationFrame(() => { fitFrame = 0; fitToolbar(); }); };
  window.addEventListener('resize', fitSoon);
  // a button shown or hidden (Save offline, Edit on GitHub, render warnings) or a new file name
  // (not the menu opening or its Export as… list: only buttons that take room in the toolbar, or did)
  const takesRoom = (el) => el !== compact && el !== moreMenu && (!moreMenu.contains(el) || compact.contains(el));
  new MutationObserver((records) => { if (records.some((r) => takesRoom(r.target))) fitSoon(); }).observe(toolbarEl, { attributes: true, attributeFilter: ['hidden'], subtree: true });
  new MutationObserver(fitSoon).observe(fileName, { childList: true, characterData: true, subtree: true });
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(fitSoon);

  // in the menu, those buttons close it once used (zooming keeps it open, to zoom again)
  compact.addEventListener('click', (e) => {
    const b = e.target.closest('button, a');
    if (b && !b.closest('.zoom-group')) setMenu(false);
  });

  function setNarrow(on) {
    setCompact(on);
    if (margin && margin.setOverlay) margin.setOverlay(on);
    if (on && tocWanted) { tocWanted = false; showToc(); }
    if (!on) { tocWanted = store.get('texglass:toc') !== 'off'; showToc(); }
    reflowMath();
  }
  if (window.TeXglassTouch) {
    const tocEdge = () => (document.body.classList.contains('toc-right') ? 'right' : 'left');
    TeXglassTouch.edgeSwipe(window, {
      enabled: () => narrow.matches && !document.querySelector('dialog[open]'),
      onSwipe: (edge) => {
        if (edge === tocEdge()) {
          if (!tocToggle.hidden && !tocWanted) { tocWanted = true; showToc(); spyToc(); }
        } else if (edge === 'right' && margin && margin.shown()) {
          margin.open(true);
        }
      },
    });
    TeXglassTouch.swipeAway(tocPane, {
      edge: tocEdge,
      enabled: () => narrow.matches && tocWanted,
      onSwipe: () => { tocWanted = false; showToc(); },
    });
  }

  // A display formula too wide for a narrow or touch screen breaks after its relations and
  // operators, as inline maths does (the stylesheet, .tg-reflow), instead of
  // scrolling sideways. Ones that cannot break (a matrix, an alignment) still scroll.
  const coarse = window.matchMedia('(pointer: coarse)');
  // Only formulas that are laid out are measured: one in a block far off screen
  // (content-visibility: auto, styles.css) would lay out its whole block, and measuring
  // them all would lay out the whole paper on every render and scroll. A block far off
  // screen is checked as it comes near the screen instead, before it is drawn.
  let reflowNear = null;
  function reflowWatcher() {
    if (!('IntersectionObserver' in window)) return null;
    const style = getComputedStyle(previewPane).overflowY;
    const root = style === 'auto' || style === 'scroll' ? previewPane : null;
    if (!reflowNear || reflowNear.root !== root) {
      if (reflowNear) reflowNear.disconnect();
      const watcher = new IntersectionObserver((es) => es.forEach((e) => {
        if (!e.isIntersecting) return;
        watcher.unobserve(e.target);
        if (preview.contains(e.target)) reflowMath(e.target, true);
      }), { root, rootMargin: '100% 0px' });
      reflowNear = watcher;
    }
    return reflowNear;
  }
  /** The block of the preview that holds `el`. */
  const topBlock = (el) => { while (el && el.parentNode !== preview) el = el.parentNode; return el; };
  function reflowMath(root, measureAll) {
    const on = narrow.matches || coarse.matches; // a phone, or a tablet: scrolling a formula sideways is awkward there
    const check = [];
    const near = on && !measureAll ? reflowWatcher() : null;
    (root || preview).querySelectorAll('.math-display').forEach((el) => {
      const html = el.querySelector(':scope > .katex-display > .katex > .katex-html');
      if (!on || !html || html.querySelectorAll(':scope > .base').length < 2) { el.classList.remove('tg-reflow'); return; }
      if (el.classList.contains('tg-reflow')) return;
      if (near && el.checkVisibility && !el.checkVisibility({ contentVisibilityAuto: true })) {
        const block = topBlock(el);
        if (block) { near.observe(block); return; }
      }
      check.push(el);
    });
    // all the reads, then the writes: the page is laid out once
    const wide = check.map((el) => el.scrollWidth > el.clientWidth + 1);
    check.forEach((el, i) => { if (wide[i]) el.classList.add('tg-reflow'); });
  }
  // --- long papers on phones: formulas drawn only near the screen ---------------
  // A long paper can have tens of thousands of formulas, over a million elements
  // in all, more than a phone's browser keeps before it closes the page. On a
  // phone or tablet, a formula away from the screen keeps its MathML (with the
  // TeX the reading tools read), its equation number and its text; its drawing
  // waits as HTML in an attribute and goes back in as it nears the screen.
  const LAZY_KEEP = '.tag, .mord.text[style*="color:#cc0000"]'; // what find, the map and the warnings look for
  const LAZY_MIN = 3000; // formulas in a paper before it is drawn this way
  const lazyForced = /[?&]lazy=1(&|$)/.test(location.search);
  let lazy = false; // this paper's formulas are drawn only near the screen
  let lazyNear = null; // IntersectionObservers: blocks coming near the screen, and going far from it
  let lazyFar = null;

  function lazyWanted(blocks) {
    if (lazyForced) return true;
    if (!narrow.matches && !coarse.matches) return false;
    let n = 0;
    for (const html of blocks) {
      n += (html.match(/class="katex"/g) || []).length;
      if (n >= LAZY_MIN) return true;
    }
    return false;
  }

  /** The topmost elements under `el` that the reading tools look for, in order. */
  function lazyWalk(el) {
    const out = [];
    const walk = (e) => {
      for (const c of Array.from(e.children)) {
        if (c.matches(LAZY_KEEP)) out.push(c);
        else walk(c);
      }
    };
    walk(el);
    return out;
  }

  const MATHML = 'http://www.w3.org/1998/Math/MathML';
  /** Put away the drawing of each formula under `root`, keeping the same text in the same order. */
  function stripMath(root) {
    for (const html of Array.from(root.querySelectorAll('.katex > .katex-html:not(.tg-lazy)'))) {
      const katex = html.parentNode;
      const stub = document.createElement('span');
      stub.className = 'katex-html tg-lazy';
      stub.setAttribute('aria-hidden', 'true');
      stub.dataset.h = katex.innerHTML;
      let text = '';
      const walk = (e) => {
        for (const c of Array.from(e.childNodes)) {
          if (c.nodeType === 3) text += c.data;
          else if (c.nodeType === 1) {
            if (!c.matches(LAZY_KEEP)) { walk(c); continue; }
            if (text) { stub.append(text); text = ''; }
            stub.append(c); // the same node, so what holds on to it still finds it after fillMath
          }
        }
      };
      walk(html);
      if (text) stub.append(text);
      // Of the MathML, only the TeX, which the reading tools read.
      const mathml = katex.querySelector(':scope > .katex-mathml');
      const tex = mathml && mathml.querySelector('annotation');
      if (mathml && tex) {
        const math = document.createElementNS(MATHML, 'math');
        const sem = document.createElementNS(MATHML, 'semantics');
        sem.append(tex);
        math.append(sem);
        mathml.replaceChildren(math);
      }
      html.replaceWith(stub);
    }
  }

  /** Draw again each formula under `root` that stripMath put away. The kept elements stay the same nodes. */
  function fillMath(root) {
    const stubs = root.classList && root.classList.contains('tg-lazy') ? [root] : Array.from(root.querySelectorAll('.tg-lazy'));
    for (const stub of stubs) {
      const katex = stub.parentNode;
      const tpl = document.createElement('template');
      tpl.innerHTML = stub.dataset.h || '';
      const html = Array.from(tpl.content.children).find((c) => c.classList.contains('katex-html'));
      if (!html || !katex) continue;
      const kept = Array.from(stub.children);
      const fresh = lazyWalk(html);
      if (kept.length === fresh.length) fresh.forEach((f, i) => f.replaceWith(kept[i]));
      katex.replaceChildren(tpl.content);
    }
    return stubs.length;
  }

  let lazyChangedTimer = 0;
  function lazyFill(el) {
    if (!el.querySelector('.tg-lazy') || !fillMath(el)) return;
    reflowMath(el, true); // this block only: it is near the screen
    // highlights and notes are placed by the text's nodes, which the drawing replaced
    clearTimeout(lazyChangedTimer);
    lazyChangedTimer = setTimeout(() => { if (margin && margin.notes().length) margin.refresh(); }, 400);
  }
  function lazyStrip(el) {
    if (!lazy || !el.querySelector('.katex > .katex-html:not(.tg-lazy)')) return;
    const sel = window.getSelection();
    if (el.contains(document.activeElement) || (sel && sel.rangeCount && el.contains(sel.getRangeAt(0).commonAncestorContainer))) return;
    stripMath(el);
  }

  /** Watch the blocks a render added, draw the ones near the screen now (no blank formulas for a frame). */
  function lazyPatched({ added, removed }) {
    if (!('IntersectionObserver' in window)) { fillMath(preview); return; }
    const style = getComputedStyle(previewPane).overflowY;
    const root = style === 'auto' || style === 'scroll' ? previewPane : null;
    if (!lazyNear || lazyNear.root !== root) {
      if (lazyNear) { lazyNear.disconnect(); lazyFar.disconnect(); }
      lazyNear = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) lazyFill(e.target); }), { root, rootMargin: '200% 0px' });
      lazyFar = new IntersectionObserver((es) => es.forEach((e) => { if (!e.isIntersecting) lazyStrip(e.target); }), { root, rootMargin: '600% 0px' });
      added = Array.from(preview.children);
    }
    removed.forEach((n) => { if (n.nodeType === 1) { lazyNear.unobserve(n); lazyFar.unobserve(n); } });
    const box = root ? root.getBoundingClientRect() : { top: 0, bottom: window.innerHeight };
    const h = box.bottom - box.top;
    for (const n of added) {
      if (n.nodeType !== 1) continue;
      if (n.parentNode === preview) { lazyNear.observe(n); lazyFar.observe(n); }
      else { fillMath(n); continue; } // in the inline editor's preview
      const r = n.getBoundingClientRect();
      if (r.bottom > box.top - h && r.top < box.bottom + h) lazyFill(n);
    }
  }

  // Copies of the page (previews on hover, the Notation and Pins tabs, …) get the
  // drawings as they come into view: the Notation tab of a long paper copies
  // hundreds of sentences, and drawing all of them at once would stall the phone.
  const copyNear = 'IntersectionObserver' in window
    ? new IntersectionObserver((es) => es.forEach((e) => {
      if (!e.isIntersecting) return;
      copyNear.unobserve(e.target);
      if (e.target.isConnected) fillMath(e.target);
    }), { rootMargin: '100% 0px' })
    : null;
  new MutationObserver((records) => {
    for (const rec of records) {
      for (const n of rec.addedNodes) {
        if (n.nodeType !== 1 || preview.contains(n)) continue;
        const stubs = n.classList.contains('tg-lazy') ? [n] : n.querySelectorAll('.tg-lazy');
        for (const stub of stubs) {
          const katex = stub.parentNode;
          if (copyNear && katex) copyNear.observe(katex);
          else fillMath(stub);
        }
      }
    }
  }).observe(document.body, { childList: true, subtree: true });
  window.addEventListener('beforeprint', () => fillMath(preview));

  let reflowFrame = 0;
  const reflowSoon = () => { if (!reflowFrame) reflowFrame = requestAnimationFrame(() => { reflowFrame = 0; reflowMath(); }); };
  window.addEventListener('resize', () => {
    // wider again: let every formula try one line first
    preview.querySelectorAll('.math-display.tg-reflow').forEach((el) => el.classList.remove('tg-reflow'));
    reflowSoon();
  });

  // formulas measured before the maths fonts arrived were narrower than they are
  if (document.fonts) {
    document.fonts.addEventListener?.('loadingdone', reflowSoon);
    document.fonts.ready.then(reflowSoon);
  }

  setNarrow(narrow.matches);
  narrow.addEventListener('change', (e) => setNarrow(e.matches));

  // Install as an app (Chrome, Edge, Android): offered in the "…" menu when the
  // browser says it can be. Safari: Share, then Add to Home Screen.
  let installPrompt = null;
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    installPrompt = e;
    $('install').hidden = false;
    $('install-sep').hidden = false;
  });
  $('install').addEventListener('click', () => {
    if (!installPrompt) return;
    const p = installPrompt;
    installPrompt = null;
    p.prompt();
    Promise.resolve(p.userChoice).finally(() => { $('install').hidden = true; $('install-sep').hidden = true; });
  });
  window.addEventListener('appinstalled', () => { $('install').hidden = true; $('install-sep').hidden = true; });

  // --- the reader's highlights and notes ---------------------------------------
  // Highlights and notes made on the preview (src/margin.js) are kept per paper
  // in this browser (localStorage, texglass:notes:<paper key>); see
  // src/notes-sync.js for the key and the file. They can be exported to a file
  // and imported again, and synced between devices: through the browser's own
  // sync in the browser extension, and through a private GitHub gist with the
  // reader's own token wherever they sign in. Copies are merged by note id.
  const NotesSync = window.TeXglassNotesSync;
  // The service worker serves each file from the cache when the network fails, so an
  // older src/notes-sync.js can meet this app.js. It would not know encrypted gists,
  // so GitHub sync waits until both are current (a reload when online).
  const notesSyncCurrent = !!(NotesSync && typeof NotesSync.canEncrypt === 'function' && typeof NotesSync.withoutPrivate === 'function' && typeof NotesSync.privateList === 'function');
  const NOTES = 'texglass:notes:';
  const PRIVATE_NOTES = 'texglass:private-notes:';
  // Do not store a vault id in the key legacy pages read before every write.
  const GIST_ID = 'texglass:notes-gist-v2';
  const NOTE_OUTBOX = 'texglass:notes-outbox:';
  const notesStorageKey = (key) => (NotesSync.isPrivateKey?.(key) ? PRIVATE_NOTES : NOTES) + key;
  const useBrowserCloud = () => !store.get('texglass:gist-token') && !encryptedSync();
  const extApi = (() => {
    try {
      const api = (typeof browser !== 'undefined' && browser) || (typeof chrome !== 'undefined' && chrome) || null;
      return api && api.storage && api.storage.sync && api.runtime && api.runtime.id ? api : null;
    } catch (e) {
      return null;
    }
  })();
  const EXT_ITEM_MAX = 8000; // chrome.storage.sync keeps at most 8 KB per item
  let paper = null; // { key, record } for the open document's notes
  let notesSyncing = Promise.resolve();
  const pendingNotePushes = new Map(); // per paper, not per viewer

  function readNotes(key) {
    try {
      const r = JSON.parse(store.get(notesStorageKey(key)) || 'null');
      if (r && Array.isArray(r.notes)) return Object.assign(NotesSync.empty(key), r, { paper: key });
    } catch (e) { /* not a record */ }
    return null;
  }
  /** Keep a paper's notes in this browser; false when the browser refused (storage full). */
  function writeNotes(key, record) {
    if (NotesSync.isEmpty(record)) { store.remove(notesStorageKey(key)); return true; }
    try { localStorage.setItem(notesStorageKey(key), JSON.stringify(record)); return true; } catch (e) { return false; }
  }
  let notesStored = true; // whether the last change of the open paper's notes was kept
  /** Every paper with notes in this browser: { key: record }. */
  function allNotes() {
    const out = {};
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        const prefix = k?.startsWith(PRIVATE_NOTES) ? PRIVATE_NOTES : (k?.startsWith(NOTES) ? NOTES : null);
        if (prefix) {
          const key = k.slice(prefix.length);
          const r = readNotes(key);
          if (r) out[key] = r;
        }
      }
    } catch (e) { /* storage unavailable */ }
    return out;
  }

  const studyOn = () => featureOn('notes');
  function updateStudy() {
    const on = !!(margin && NotesSync && paper && studyOn() && mode !== 'edit');
    if (margin) margin.setStudy(on);
    if ($('all-notes')) {
      $('all-notes').hidden = !margin?.openNotes;
      $('all-notes').disabled = !on;
    }
    for (const id of ['notes-export', 'notes-import']) if ($(id)) $(id).disabled = !paper;
  }

  /** Show the notes of the document just opened (`ghPath`: where on GitHub it came from). */
  function openNotes(ghPath, name, source) {
    if (!margin || !NotesSync) return;
    if (paper) flushNotePush(paper.key);
    // a paper from a private repository has a key of its own ('private:github:…'):
    // its notes stay on this device and reach the gist only while it is encrypted
    // (with a stale cached notes-sync.js that knows no private keys: none, as before)
    const key = opened.gh?.private && !notesSyncCurrent ? null : NotesSync.paperKey({ github: ghPath, name, source, private: !!opened.gh?.private });
    margin.closeNoteEditor?.();
    if (key !== (paper?.key || null)) margin.resetNoteView?.();
    paper = key ? { key, record: readNotes(key) || NotesSync.empty(key, NotesSync.titleOf(source)) } : null;
    if (paper) showNotes();
    else margin.setAnnotations([]);
    updateStudy();
    updateProgress();
    if (insight) insight.refreshEdits();
    resumeNoteSync();
    if (paper && !gistToken()) syncNotes(true);
    // a new document, even one with the same notes key (same file name and title): an answer about the last one stops here
    docGen++;
    if (assistant) assistant.paperChanged();
    if (mcpLink) mcpLink.paperChanged();
  }

  /** Put the open paper's notes in the margin. */
  function showNotes() {
    paper.shown = new Set(paper.record.notes.map((a) => a.id));
    margin.setAnnotations(paper.record.notes);
  }

  /** The reader changed the notes (margin.js). */
  function notesChanged(list) {
    if (!paper) return;
    // Notes that came in while one was being written are not in the margin yet: keep them.
    const waiting = paper.record.notes.filter((a) => !paper.shown.has(a.id) && !list.some((b) => b.id === a.id));
    paper.record = Object.assign(NotesSync.track(paper.record, list.concat(waiting)), { paper: paper.key });
    paper.shown = new Set(list.map((a) => a.id));
    notesStored = writeNotes(paper.key, paper.record);
    if (!notesStored) flashStatus('This browser could not save the change locally. Export your notes before closing this paper.');
    queueNotePush(paper);
  }

  function cancelNotePush(key) {
    const entry = pendingNotePushes.get(key);
    if (!entry) return;
    clearTimeout(entry.timer);
    pendingNotePushes.delete(key);
  }

  function flushNotePush(key) {
    const entry = pendingNotePushes.get(key);
    if (!entry) return;
    clearTimeout(entry.timer);
    entry.timer = null;
    if (entry.running || navigator.onLine === false) return entry.running;
    const outboxKey = NOTE_OUTBOX + key;
    entry.running = syncNotes(true, false, entry.target, entry.token).then((ok) => {
      if (!ok) return false;
      // A later edit, including from another tab, must keep its own marker.
      if (entry.marker && store.get(outboxKey) === entry.marker) store.remove(outboxKey);
      if (pendingNotePushes.get(key) === entry) pendingNotePushes.delete(key);
      return true;
    }, () => false).finally(() => { entry.running = null; });
    return entry.running;
  }

  const outboxScope = (token) => NotesSync.hash(token) + ':';
  function queueNotePush(target) {
    cancelNotePush(target.key);
    const token = gistToken();
    const marker = token ? outboxScope(token) + Date.now() + ':' + Math.random() : null;
    let kept = true; // whether a reload still finds this push (its outbox marker)
    if (marker && readNotes(target.key)) {
      try { localStorage.setItem(NOTE_OUTBOX + target.key, marker); } catch (e) { kept = false; }
    }
    pendingNotePushes.set(target.key, {
      target, token, marker, timer: setTimeout(() => flushNotePush(target.key), 2500),
    });
    return kept;
  }

  /** Restore only queued papers for the current sync login, without rereading every paper. */
  function restoreNotePushes(token) {
    if (!token) return;
    const prefix = outboxScope(token);
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const item = localStorage.key(i);
        if (!item?.startsWith(NOTE_OUTBOX)) continue;
        const key = item.slice(NOTE_OUTBOX.length);
        const marker = store.get(item);
        if (!marker?.startsWith(prefix) || pendingNotePushes.has(key)) continue;
        const record = readNotes(key);
        if (record) pendingNotePushes.set(key, { target: { key, record }, token, marker });
      }
    } catch (e) { /* storage unavailable */ }
  }

  /** Keep a sync reply without replacing edits made since its request started. */
  function keepSyncedNotes(key, record) {
    if (!key || !record) return;
    const merged = NotesSync.merge(readNotes(key), Object.assign({}, record, { paper: key }));
    if (paper?.key === key) takeNotes(merged);
    else writeNotes(key, merged);
  }

  /** Bring in notes from elsewhere (another tab, device or file) for the open paper. */
  function takeNotes(record, fromStorage = false) {
    if (!paper || !record) return;
    const merged = NotesSync.merge(paper.record, record);
    if (NotesSync.equal(merged, paper.record)) return;
    paper.record = merged;
    // A storage event already has this record persisted. Echoing it can
    // overwrite a newer change made by the other tab in the meantime.
    if (!fromStorage || !NotesSync.equal(merged, record)) {
      writeNotes(paper.key, merged);
    }
    if (progress) progress.setMap(merged.progress);
    if (insight) insight.refreshEdits();
    // The margin queues incoming notes while its editor is open. Give it the
    // latest list now so Save or Cancel cannot apply to a stale snapshot.
    showNotes();
  }

  // The browser extension: the browser's own sync, one item per paper.
  async function extSync(key, record) {
    // not while the gist is encrypted (or waiting for the passphrase): the browser's
    // own sync would keep a second, readable copy
    if (!extApi || !useBrowserCloud() || NotesSync.isPrivateKey?.(key)) return record;
    const item = 'notes:' + key;
    try {
      const got = (await extApi.storage.sync.get(item))[item];
      const merged = NotesSync.merge(record, got ? Object.assign({}, got, { paper: key }) : null);
      // scratch pad boards kept as notes stay on this device (see NotesSync localOnly)
      const slim = { notes: merged.notes.filter((a) => !a.board), deleted: merged.deleted, progress: merged.progress, map: merged.map };
      if (!got || !NotesSync.equal(slim, Object.assign(NotesSync.empty(key), got))) {
        if (useBrowserCloud() && JSON.stringify(slim).length + item.length < EXT_ITEM_MAX) await extApi.storage.sync.set({ [item]: slim });
      }
      return merged;
    } catch (e) {
      return record; // over the quota, or sync off: the notes stay in this browser
    }
  }
  if (extApi && extApi.storage.onChanged) {
    extApi.storage.onChanged.addListener((changes, area) => {
      if (area !== 'sync' || !paper || !useBrowserCloud()) return;
      const c = changes['notes:' + paper.key];
      if (c && c.newValue) takeNotes(Object.assign(NotesSync.empty(paper.key), c.newValue));
    });
  }
  window.addEventListener('storage', (e) => {
    if (paper && e.key === notesStorageKey(paper.key)) takeNotes(readNotes(paper.key), true);
  });

  let staleSaid = false;
  const gistToken = () => {
    const t = store.get('texglass:gist-token') || '';
    if (t && !notesSyncCurrent) {
      if (!staleSaid) { staleSaid = true; setTimeout(() => flashStatus('TeXglass was only partly updated: reload while online to sync your notes'), 0); }
      return '';
    }
    return t;
  };
  /** Whether notes sync encrypted here, or wait for the passphrase: then nothing goes anywhere in plain text. */
  const encryptedSync = () => !!(notesLock || store.get('texglass:gist-encrypted') || store.get('texglass:gist-locked'));

  // End-to-end encryption of the gist (src/notes-sync.js, opt-in in the sync
  // dialog): the key derived from the reader's passphrase is kept in this
  // browser's IndexedDB as a key that pages can use but not read out, so the
  // passphrase is typed once per device and never stored. Same database and
  // store as the remembered GitHub token ('texglass-keys', 'keys').
  const NOTES_KEY_ID = 'notes-key';
  const canEncryptNotes = !!(notesSyncCurrent && NotesSync.canEncrypt() && window.indexedDB);
  function notesKeyStore(mode, fn) {
    return new Promise((resolve, reject) => {
      const open = indexedDB.open('texglass-keys', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('keys');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction('keys', mode);
        const req = fn(tx.objectStore('keys'));
        tx.oncomplete = () => { db.close(); resolve(req.result); };
        tx.onerror = tx.onabort = () => { db.close(); reject(tx.error || req.error); };
      };
    });
  }
  let notesLock = null; // { key, salt, iterations } once the reader gave the passphrase here
  const notesLockReady = canEncryptNotes
    ? notesKeyStore('readonly', (keys) => keys.get(NOTES_KEY_ID)).then((v) => {
      if (v && v.key && typeof v.salt === 'string') notesLock = { key: v.key, salt: v.salt, iterations: v.iterations };
    }).catch(() => {})
    : Promise.resolve();
  /** Keep the lock on this device (or forget it: null). */
  async function keepNotesLock(lock) {
    notesLock = lock;
    if (!canEncryptNotes) return;
    try {
      if (lock) await notesKeyStore('readwrite', (keys) => keys.put({ key: lock.key, salt: lock.salt, iterations: lock.iterations }, NOTES_KEY_ID));
      else await notesKeyStore('readwrite', (keys) => keys.delete(NOTES_KEY_ID));
    } catch (e) { /* storage off: kept for this visit only */ }
  }

  let swept = false; // plain gists with notes looked for (and taken in), once a visit (NotesSync sweep)
  let verified = false; // the remembered gist checked to be where notes go, once a visit
  async function gistClient(lock) {
    await notesLockReady;
    const l = lock === undefined ? notesLock : lock;
    const sweep = !!l && !swept;
    const g = NotesSync.gist(gistToken(), { gistId: store.get(GIST_ID) || null, lock: l, sweep, verify: !verified });
    g.sweeping = sweep;
    return g;
  }
  /** Old gists cleanup kept for the reader's own files: their GitHub history still shows notes. */
  function keepRetained(g) {
    if (typeof g.retained !== 'function') return;
    const ids = g.retained();
    if (ids.length) store.set('texglass:gist-retained', JSON.stringify(ids));
    else store.remove('texglass:gist-retained');
  }
  function retainedGists() {
    try { return (JSON.parse(store.get('texglass:gist-retained') || '[]') || []).filter((x) => /^[0-9a-zA-Z]+$/.test(x)); } catch (e) { return []; }
  }
  /** After talking to the gist: remember where it is and whether it is encrypted. */
  function gistDone(g) {
    if (g.id()) store.set(GIST_ID, g.id());
    if (g.turnedOff() && notesLock) keepNotesLock(null); // the reader turned encryption off elsewhere
    store.set('texglass:gist-encrypted', g.encrypted() ? '1' : '');
    store.set('texglass:gist-locked', '');
    verified = true;
    if (g.encrypted()) {
      if (g.sweeping) { swept = true; store.set('texglass:gist-strays', String(g.strays().length)); keepRetained(g); }
      dropExtCopies();
    } else { store.remove('texglass:gist-strays'); store.remove('texglass:gist-retained'); }
  }
  /**
   * Once notes sync encrypted, the copies in the browser's own sync (extension)
   * are taken into this browser and removed there.
   */
  let extDropped = false;
  async function dropExtCopies() {
    if (!extApi || extDropped) return;
    extDropped = true;
    try {
      const items = await extApi.storage.sync.get(null);
      const gone = [];
      for (const [item, r] of Object.entries(items || {})) {
        if (!item.startsWith('notes:') || !r) continue;
        const k = item.slice(6);
        const local = NotesSync.merge(readNotes(k), paper?.key === k ? paper.record : null);
        const merged = NotesSync.merge(local, Object.assign({}, r, { paper: k }));
        if (!writeNotes(k, merged)) { extDropped = false; continue; }
        if (paper?.key === k) takeNotes(merged, true);
        gone.push(item);
      }
      if (gone.length) await extApi.storage.sync.remove(gone);
    } catch (e) { extDropped = false; }
  }
  let lockedSaid = false;
  /** A sync failed: keep why (and whether it needs the passphrase). */
  function gistFailed(e) {
    store.set('texglass:gist-error', e.message);
    store.set('texglass:gist-locked', e.locked || '');
  }

  /**
   * Sync the open paper's notes (or, with all, every paper's) with the browser's
   * sync and the gist. Quiet: say nothing unless something went wrong.
   */
  function syncNotes(quiet, all, target = paper, queuedToken) {
    const run = async () => {
      if (!NotesSync) return;
      if (!all && !target) return;
      if (queuedToken !== undefined && queuedToken !== gistToken()) return false;
      const key = target?.key;
      let rec = key && NotesSync.merge(readNotes(key), paper?.key === key ? paper.record : target.record);
      let ok = !gistToken();
      // papers from private repositories stay out of the browser's own sync
      if (key && !(NotesSync.isPrivateKey && NotesSync.isPrivateKey(key))) rec = await extSync(key, rec);
      if (queuedToken !== undefined && queuedToken !== gistToken()) return false;
      if (gistToken() && navigator.onLine !== false) {
        try {
          const g = await gistClient();
          if (queuedToken !== undefined && queuedToken !== gistToken()) return false;
          if (all) {
            const local = allNotes();
            if (key) local[key] = rec;
            const merged = await g.sync(null, local);
            for (const [k, r] of Object.entries(merged)) if (k !== key) keepSyncedNotes(k, r);
            if (key) rec = merged[key];
            if (!quiet) flashStatus(`Notes synced with GitHub (${Object.keys(merged).length} paper${Object.keys(merged).length === 1 ? '' : 's'})`);
          } else {
            rec = await g.sync(key, rec);
            if (!quiet) flashStatus('Notes synced with GitHub');
          }
          if (queuedToken !== undefined && queuedToken !== gistToken()) return false;
          gistDone(g);
          store.set('texglass:gist-error', '');
          store.set('texglass:gist-synced', new Date().toISOString());
          ok = true;
        } catch (e) {
          if (queuedToken !== undefined && queuedToken !== gistToken()) return false;
          gistFailed(e);
          if (e.locked && !lockedSaid) {
            lockedSaid = true;
            flashStatus('Your synced notes are encrypted: enter your passphrase in Sync notes (… menu) once on this device');
          } else if (!quiet || e.auth) flashStatus('Notes not synced: ' + e.message);
        }
        updateSyncMenu();
      } else if (!quiet) {
        flashStatus(gistToken() ? 'Offline: notes will sync later' : 'Notes saved in this browser');
      }
      keepSyncedNotes(key, rec);
      return ok;
    };
    notesSyncing = notesSyncing.then(run, run);
    return notesSyncing;
  }
  function resumeNoteSync() {
    const token = gistToken();
    for (const [key, entry] of pendingNotePushes) if (entry.token !== token) cancelNotePush(key);
    restoreNotePushes(token);
    for (const key of pendingNotePushes.keys()) flushNotePush(key);
    if (paper && token && !pendingNotePushes.has(paper.key)) syncNotes(true);
  }
  window.addEventListener('online', resumeNoteSync);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') resumeNoteSync();
  });

  // --- clearing (Settings → Your notes) ---------------------------------------------
  // NotesSync.clear leaves tombstones (notes deleted, map and progress set back,
  // stamped now), so the clearing wins when copies are merged and reaches the
  // browser's sync and the gist like any other change.

  /** What the reader made: on the open paper ('paper') or in every paper here ('all'). */
  function notesSummary(scope) {
    if (scope === 'paper') return paper ? Features.describeNotes(NotesSync.counts(paper.record)) : '';
    const all = allNotes();
    if (paper) all[paper.key] = paper.record;
    const total = { notes: 0, pins: 0, sets: 0, progress: 0, checks: 0, map: 0 };
    let papers = 0;
    for (const [k, r] of Object.entries(all)) {
      if (!NotesSync.isPaperKey(k)) continue;
      const c = NotesSync.counts(r);
      if (!Object.values(c).some(Boolean)) continue;
      papers++;
      for (const f of Object.keys(total)) total[f] += c[f];
    }
    return Features.describeNotes(total, papers) + (gistToken() ? ' Papers kept only in your GitHub gist are cleared too.' : '');
  }

  /** Show the open paper's record after it changed underneath (cleared). */
  function showRecord() {
    if (!paper) return;
    writeNotes(paper.key, paper.record);
    if (progress) progress.setMap(paper.record.progress);
    if (insight) insight.refreshEdits();
    showNotes();
    if (picker && picker.pinsChanged) picker.pinsChanged();
  }

  /** Clear what the reader made on the open paper. */
  function clearPaperNotes(parts) {
    if (!paper) return Promise.reject(new Error('no paper is open'));
    const target = paper;
    cancelNotePush(target.key);
    let resumable = true; // whether the clear still reaches GitHub after a reload
    const run = async () => {
      const current = paper?.key === target.key ? paper : target;
      const cleared = NotesSync.clear(NotesSync.merge(readNotes(current.key), current.record), parts);
      // Nothing changes on screen unless the clear itself was saved here.
      if (!writeNotes(current.key, cleared)) throw new Error('this browser could not save the change (its storage may be full).');
      current.record = cleared;
      if (current === paper) showRecord();
      resumable = queueNotePush(current);
      return current;
    };
    const job = notesSyncing.then(run, run);
    notesSyncing = job.catch(() => {});
    return job.then((current) => flushNotePush(current.key)).then(() => {
      if (gistToken() && navigator.onLine === false) {
        return resumable ? 'Cleared here. GitHub will sync when you reconnect.'
          : 'Cleared here. Keep this page open until you reconnect, so GitHub clears it too.';
      }
      const err = gistToken() ? store.get('texglass:gist-error') : '';
      return err ? `Cleared here. GitHub sync failed (${err}); it clears there on the next sync.` : 'Cleared this paper.';
    });
  }

  /**
   * Clear what the reader made in every paper: in this browser, in the browser's
   * sync (extension) and in the gist, papers this browser has never opened too.
   * When signed in to GitHub and the gist cannot be reached, nothing is cleared:
   * papers kept only there would come back.
   */
  function clearAllNotes(parts) {
    for (const key of pendingNotePushes.keys()) cancelNotePush(key);
    const run = async () => {
      const now = new Date();
      const local = allNotes();
      if (paper) local[paper.key] = paper.record;
      let remote = {};
      let g = null;
      if (gistToken()) {
        if (navigator.onLine === false) throw new Error('you are offline, and your notes on GitHub would come back. Try again when online.');
        g = await gistClient();
        remote = await g.read();
      }
      let ext = {};
      if (extApi) {
        try {
          const items = await extApi.storage.sync.get(null);
          for (const [item, r] of Object.entries(items || {})) if (item.startsWith('notes:') && r) ext[item.slice(6)] = Object.assign(NotesSync.empty(item.slice(6)), r);
        } catch (e) { ext = {}; }
      }
      const keys = new Set([...Object.keys(local), ...Object.keys(remote), ...Object.keys(ext)].filter(NotesSync.isPaperKey));
      const cleared = {};
      let papers = 0;
      for (const k of keys) {
        const merged = NotesSync.merge(NotesSync.merge(local[k], remote[k] && Object.assign({}, remote[k], { paper: k })), ext[k] && Object.assign({}, ext[k], { paper: k }));
        if (Object.values(NotesSync.counts(merged)).some(Boolean)) papers++;
        cleared[k] = Object.assign(NotesSync.clear(merged, parts, now), { paper: k });
        if (local[k]) writeNotes(k, cleared[k]);
      }
      if (paper && cleared[paper.key]) paper.record = cleared[paper.key];
      if (parts.pins) {
        try {
          for (let i = localStorage.length - 1; i >= 0; i--) {
            const k = localStorage.key(i);
            if (k && k.startsWith('texglass:loose-map:')) store.remove(k);
          }
        } catch (e) { /* storage unavailable */ }
      }
      showRecord();
      if (!paper && insight) insight.refreshEdits();
      if (extApi) for (const k of Object.keys(ext)) if (cleared[k]) await extSync(k, cleared[k]);
      const done = `Cleared ${papers} paper${papers === 1 ? '' : 's'}`;
      if (!g) return done + '.';
      try {
        await g.sync(null, cleared);
        gistDone(g);
        store.set('texglass:gist-error', '');
        store.set('texglass:gist-synced', new Date().toISOString());
        return done + ', here and on GitHub.';
      } catch (e) {
        gistFailed(e);
        return `${done} here, but GitHub failed (${e.message}). Clear everything again when it works, or notes kept only there come back.`;
      } finally {
        updateSyncMenu();
      }
    };
    const job = notesSyncing.then(run, run);
    notesSyncing = job.catch(() => {});
    return job;
  }

  // --- exporting and importing notes as a file -------------------------------

  function exportNotes() {
    if (!paper) return;
    const base = (fileName.textContent || 'paper.tex').replace(/\.(tex|ltx|latex|tmd)$/i, '');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([NotesSync.toFile(paper.record)], { type: 'application/json' }));
    a.download = `${base}.texglass.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    flashStatus(`Exported ${paper.record.notes.length} note${paper.record.notes.length === 1 ? '' : 's'}`);
  }

  async function importNotes(file) {
    if (!file || !paper) return;
    const target = paper;
    let papers, backup;
    try {
      const text = await file.text();
      papers = NotesSync.parseFile(text, target.key);
      const envelope = JSON.parse(text)?.papers;
      backup = !!envelope && typeof envelope === 'object';
    } catch (e) {
      flashStatus('Could not import: ' + (e instanceof SyntaxError ? 'not a notes file' : e.message));
      return;
    }
    if (paper !== target) {
      flashStatus('The paper changed before import finished. Reopen the original paper and import again.');
      return;
    }
    if (window.TeXglassLibrary) delete papers[TeXglassLibrary.LIST_KEY]; // the saved-papers list in a gist's file
    if (window.TeXglassCollections) delete papers[TeXglassCollections.LIST_KEY]; // and the collections
    if (window.TeXglassOutline) delete papers[TeXglassOutline.store.SYNC_KEY]; // and the slide decks
    const keys = Object.keys(papers);
    if (!keys.length) { flashStatus('This file has no paper notes to import.'); return; }
    // An individual export can be applied to the open paper. A Gist backup
    // keeps its original keys, even if only one paper has notes.
    const mine = papers[backup ? paper.key : keys[0]];
    let addedPapers = 0;
    for (const k of backup ? keys : []) {
      if (k === paper.key) continue;
      const record = NotesSync.merge(readNotes(k) || NotesSync.empty(k), Object.assign({}, papers[k], { paper: k }));
      if (writeNotes(k, record)) {
        addedPapers++;
        queueNotePush({ key: k, record });
      }
    }
    const before = paper.record.notes.length;
    if (mine) {
      takeNotes(Object.assign({}, mine, { paper: paper.key }));
      // keep the paper's own key, and push the imported notes on
      notesChanged(paper.record.notes);
    }
    const added = paper.record.notes.length - before;
    if (mine && notesStored) addedPapers++;
    if (addedPapers < keys.length) {
      flashStatus(`Saved notes for ${addedPapers} of ${keys.length} papers. Keep the import file: this browser could not save everything locally.`);
    } else {
      flashStatus(backup
        ? `Imported notes for ${keys.length} paper${keys.length === 1 ? '' : 's'}${mine ? `, ${added} new here` : ''}`
        : `Imported ${added} new note${added === 1 ? '' : 's'}`);
    }
  }

  // --- syncing notes: the Sync notes dialog, the gist, encryption ------------

  // The "Sync notes" dialog: a GitHub token that may use gists, kept in this browser only.
  // Once it is given, syncing is automatic (on opening a paper, a moment after each
  // change, on coming back to the tab), and the dialog and menu say so: "Sync now"
  // is only a quiet extra.
  const syncDialog = $('notes-sync-dialog');
  /** "just now", "5 min ago", "3 h ago", or the date. */
  function syncedAgo(iso) {
    const t = Date.parse(iso || '');
    if (!t) return '';
    const s = Math.max(0, (Date.now() - t) / 1000);
    if (s < 45) return 'just now';
    if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min ago`;
    if (s < 86400) return `${Math.round(s / 3600)} h ago`;
    return 'on ' + new Date(t).toLocaleDateString();
  }
  /** One line on the state of GitHub sync, or '' when not signed in. */
  function syncStateLine() {
    if (!gistToken()) return '';
    if (store.get('texglass:gist-locked')) return 'Paused: your synced notes are encrypted, enter your passphrase below';
    const err = store.get('texglass:gist-error') || store.get('texglass:library-sync-error');
    if (err) return 'Syncing automatically · last try failed: ' + err;
    const ago = syncedAgo(store.get('texglass:gist-synced'));
    return (store.get('texglass:gist-encrypted') ? 'Syncing automatically, encrypted' : 'Syncing automatically') + (ago ? ' · last synced ' + ago : '');
  }
  /** The … menu item reads "Syncing with GitHub" once signed in, its tooltip the state line. */
  function updateSyncMenu() {
    const item = $('notes-sync');
    if (!item) return;
    const on = !!gistToken();
    item.textContent = on ? 'Syncing with GitHub…' : 'Sync notes with GitHub…';
    if (on) {
      const hint = document.createElement('span');
      hint.className = 'more-hint';
      hint.textContent = store.get('texglass:gist-locked') ? 'needs passphrase' : 'automatic';
      item.appendChild(hint);
    }
    item.title = on
      ? syncStateLine() + '. Notes and bookmarks sync on their own; click for details or to sign out'
      : 'Keep your highlights and notes in step on all your devices, through an unlisted GitHub Gist. Anyone with the link can read unencrypted data.';
  }
  /**
   * Whether slide decks sync too: off until the reader ticks it in the sync
   * dialog. The tick is for the token it was given under: signing out, or in
   * with another token (another GitHub account, perhaps), turns it off again.
   */
  const decksTag = () => (gistToken() && NotesSync ? 'on:' + NotesSync.hash(gistToken()) : '');
  function syncDecksOn() { const tag = decksTag(); return !!tag && store.get('texglass:sync-decks') === tag; }
  // the handwriting font (src/handfont.js) syncs the same way: opt-in, for this account's gist
  function syncHandFontOn() { const tag = decksTag(); return !!tag && !!window.TeXglassHandFont && store.get('texglass:sync-handfont') === tag; }
  function renderSyncDialog(note) {
    const on = !!gistToken();
    const err = store.get('texglass:gist-error') || store.get('texglass:library-sync-error');
    $('notes-sync-title').textContent = on ? 'Syncing with GitHub' : 'Sync notes with GitHub';
    const state = $('notes-sync-state');
    state.hidden = !on;
    state.textContent = syncStateLine();
    state.classList.toggle('failed', !!(on && err));
    $('notes-sync-about').innerHTML = on
      ? 'Your highlights, notes, reading progress and bookmarks sync <strong>on their own</strong> with your unlisted GitHub Gist when you open a paper, after each change, and when you return to this tab. Anyone with the link can read unencrypted data.'
      : 'Your highlights, notes, reading progress and bookmarks sync through an unlisted GitHub Gist. <strong>Anyone with the link can read unencrypted data.</strong> After signing in, you can protect future sync with a passphrase.';
    $('notes-sync-token-box').hidden = on;
    $('notes-sync-token').value = '';
    $('notes-sync-token').placeholder = 'ghp_… or github_pat_…';
    $('notes-sync-signout').hidden = !on;
    $('notes-sync-replace').hidden = !on;
    $('notes-sync-now').hidden = !on;
    $('notes-sync-cancel').hidden = on;
    $('notes-sync-go').textContent = on ? 'Done' : 'Sign in';
    $('notes-sync-message').textContent = note || '';
    const decksBox = $('notes-sync-decks');
    if (decksBox) {
      // only once signed in: the tick belongs to that account's gist
      for (const el of syncDialog.querySelectorAll('.notes-sync-decks, .notes-sync-decks-about')) el.hidden = !on;
      decksBox.checked = syncDecksOn();
      const derr = on && syncDecksOn() ? store.get('texglass:decks-sync-error') : '';
      $('notes-sync-decks-error').textContent = derr ? 'Slide decks did not sync: ' + derr : '';
    }
    const handBox = $('notes-sync-handfont');
    if (handBox) {
      for (const el of syncDialog.querySelectorAll('.notes-sync-handfont, .notes-sync-handfont-about')) el.hidden = !on || !window.TeXglassHandFont;
      handBox.checked = syncHandFontOn();
      const herr = on && syncHandFontOn() ? store.get('texglass:handfont-sync-error') : '';
      $('notes-sync-handfont-error').textContent = herr ? 'Your handwriting font did not sync: ' + herr : '';
    }
    renderLockSection(on);
  }

  // The encryption part of the dialog: plain (offer to encrypt), encrypted
  // (say so; turn off), or locked (encrypted elsewhere: ask for the passphrase once).
  let passAction = null; // what the passphrase field is for: 'encrypt', 'unlock' or 'restart'
  function renderLockSection(on, action) {
    const box = $('notes-sync-lock');
    if (!box) return;
    box.hidden = !on || !canEncryptNotes;
    if (box.hidden) return;
    const locked = store.get('texglass:gist-locked');
    const encrypted = !locked && !!notesLock && !!store.get('texglass:gist-encrypted');
    passAction = action || (locked ? 'unlock' : null);
    box.classList.toggle('on', encrypted);
    const about = $('notes-sync-lock-about');
    if (passAction === 'restart') {
      about.textContent = 'Choose a new passphrase. The encrypted copy on GitHub is thrown away; the notes on this device are kept and synced again. Your other devices then ask for the new passphrase.';
    } else if (passAction === 'unlock') {
      about.textContent = locked === 'changed'
        ? 'Your synced notes are now encrypted with another passphrase (it was changed on another device). Enter it once here.'
        : 'Your synced notes are end-to-end encrypted. Enter your passphrase once on this device: it keeps a key, never the passphrase, so you are not asked again here.';
    } else if (passAction === 'encrypt') {
      about.textContent = 'Choose a passphrase (at least 8 characters). You type it once on each device. If you lose it, the copy on GitHub cannot be recovered; the notes on each device stay. Your notes move to a new unlisted Gist. The old Gist still has plain-text history. You can delete it after updating TeXglass on every device.';
    } else if (encrypted) {
      about.textContent = 'End-to-end encrypted: GitHub, and anyone who gets your token, sees only scrambled data. This device keeps the key, so there is nothing to type here. Your library and the notes of papers from private repositories sync too.';
    } else {
      about.textContent = 'Optional: encrypt your synced notes with a passphrase, so that GitHub, or anyone who gets your token, sees only scrambled data. It also lets bookmarks and notes of papers from private GitHub repositories sync.';
    }
    $('notes-sync-pass-box').hidden = !passAction;
    $('notes-sync-pass').value = '';
    $('notes-sync-pass').autocomplete = passAction === 'unlock' ? 'current-password' : 'new-password';
    $('notes-sync-pass-label').textContent = passAction === 'unlock' ? 'Passphrase' : 'New passphrase';
    $('notes-sync-encrypt').hidden = !!passAction || encrypted || !!locked;
    $('notes-sync-lost').hidden = passAction !== 'unlock';
    $('notes-sync-decrypt').hidden = !encrypted || !!passAction;
    const strays = encrypted ? Number(store.get('texglass:gist-strays')) || 0 : 0;
    const strayBtn = $('notes-sync-strays');
    if (strayBtn) {
      strayBtn.hidden = !strays || !!passAction;
      strayBtn.textContent = `Delete the old plain copies (${strays})…`;
    }
    if (strays && !passAction) {
      about.textContent += ` ${strays === 1 ? 'An older gist still holds' : strays + ' older gists still hold'} your notes in plain text (with their history). They are kept, and taken in on each sync, while a device with an older TeXglass may write there. Once TeXglass is updated on every device, delete them.`;
    }
    const retained = encrypted && !passAction ? retainedGists() : [];
    const kept = $('notes-sync-retained');
    if (kept) {
      kept.hidden = !retained.length;
      kept.replaceChildren();
      if (retained.length) {
        about.textContent = about.textContent.replace('sees only scrambled data', 'sees only scrambled data, except below');
        kept.append(retained.length === 1
          ? 'This old gist also holds files of your own, so it was kept with TeXglass’s files taken out. Its history on GitHub still shows your old notes; delete it on GitHub to remove them: '
          : 'These old gists also hold files of your own, so they were kept with TeXglass’s files taken out. Their history on GitHub still shows your old notes; delete them on GitHub to remove them: ');
        retained.forEach((gid, i) => {
          const a = document.createElement('a');
          a.href = 'https://gist.github.com/' + gid;
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
          a.textContent = 'gist ' + gid.slice(0, 7);
          if (i) kept.append(', ');
          kept.append(a);
        });
        kept.append('.');
      }
    }
    if (passAction) $('notes-sync-go').textContent = passAction === 'unlock' ? 'Unlock' : passAction === 'restart' ? 'Start again' : 'Encrypt';
    $('notes-sync-cancel').hidden = !passAction;
  }

  /** Turn encryption on, unlock it here, or start again with a new passphrase; '' or what went wrong. */
  async function usePassphrase(action, pass) {
    if (!pass) return action === 'unlock' ? 'Enter your passphrase first.' : 'Choose a passphrase first.';
    if (action !== 'unlock' && pass.length < 8) return 'Use at least 8 characters.';
    if (navigator.onLine === false) return 'You are offline. Try again when you are back online.';
    let job;
    const run = async () => {
      if (action === 'unlock') {
        const g = await gistClient(null);
        const lock = await g.unlock(pass);
        if (g.id()) store.set(GIST_ID, g.id());
        await keepNotesLock(lock);
        return lock ? 'Unlocked. This device keeps the key, so you won’t be asked again here.' : 'Your synced notes are not encrypted any more: nothing to unlock.';
      }
      const lock = await NotesSync.deriveLock(pass);
      const g = await gistClient(null);
      const r = await g.encrypt(lock, { discard: action === 'restart', passphrase: pass });
      store.set(GIST_ID, g.id());
      await keepNotesLock(lock);
      store.set('texglass:gist-encrypted', '1');
      store.set('texglass:gist-strays', String(g.strays().length));
      keepRetained(g);
      swept = true;
      dropExtCopies();
      return (action === 'restart' ? 'Started again, encrypted with the new passphrase.' : 'Encrypted.') +
        ' Enter the same passphrase once on your other devices. The old gist is kept for now, so nothing an older TeXglass writes there is lost; once every device is updated, delete it here.';
    };
    job = notesSyncing.then(run, run);
    notesSyncing = job.catch(() => {});
    let said;
    try {
      said = await job;
    } catch (e) {
      return e.message;
    }
    store.set('texglass:gist-locked', '');
    store.set('texglass:gist-error', '');
    const err = await syncAll();
    return { said: err ? said + ' Sync then failed: ' + err : said };
  }
  function showSyncDialog() {
    if (!syncDialog) return;
    renderSyncDialog();
    syncDialog.showModal();
  }
  /** Sync everything now (notes of every paper, the saved list); '' or the error. */
  async function syncAll() {
    if (navigator.onLine === false) return 'you are offline; it will sync once you are back online';
    await syncNotes(true, true);
    await syncLibrary();
    updateSyncMenu();
    return store.get('texglass:gist-error') || store.get('texglass:library-sync-error') || '';
  }
  if (syncDialog) {
    $('notes-sync-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (passAction && gistToken() && $('notes-sync-token-box').hidden) {
        const action = passAction;
        $('notes-sync-message').textContent = action === 'unlock' ? 'Unlocking…' : 'Encrypting your notes…';
        $('notes-sync-go').disabled = true;
        const r = await usePassphrase(action, $('notes-sync-pass').value);
        $('notes-sync-go').disabled = false;
        if (typeof r === 'string') {
          $('notes-sync-message').textContent = r;
          $('notes-sync-pass').focus();
          return;
        }
        updateSyncMenu();
        renderSyncDialog(r.said);
        flashStatus(action === 'unlock' ? 'Unlocked: encrypted notes sync on this device' : 'Your synced notes are now encrypted');
        return;
      }
      const fresh = $('notes-sync-token').value.trim();
      if (!fresh) {
        if (gistToken()) syncDialog.close(); // Done
        else $('notes-sync-message').textContent = 'Paste a token first.';
        return;
      }
      const had = gistToken();
      // a new token may be another account: slide decks wait for a new tick
      if (fresh !== had) store.remove('texglass:sync-decks');
      store.set('texglass:gist-token', fresh);
      store.remove(GIST_ID);
      store.set('texglass:gist-error', '');
      $('notes-sync-message').textContent = 'Signing in and syncing…';
      $('notes-sync-go').disabled = true;
      const err = await syncAll();
      $('notes-sync-go').disabled = false;
      if (err && store.get('texglass:gist-locked')) {
        // signed in; the gist is encrypted: ask for the passphrase here and now
        updateSyncMenu();
        renderSyncDialog('Signed in. Your synced notes are encrypted: enter your passphrase to sync them here.');
        $('notes-sync-pass').focus();
        return;
      }
      if (err) {
        if (had) store.set('texglass:gist-token', had);
        else store.remove('texglass:gist-token');
        store.set('texglass:gist-error', '');
        updateSyncMenu();
        $('notes-sync-message').textContent = 'Could not sync: ' + err;
        return;
      }
      // Stay open a moment to say the one thing readers miss: it is automatic from now on.
      renderSyncDialog('Signed in. You won’t need to come back here: syncing just happens.');
      flashStatus('Signed in to GitHub: notes now sync automatically');
    });
    $('notes-sync-cancel').addEventListener('click', () => syncDialog.close());
    $('notes-sync-encrypt')?.addEventListener('click', () => {
      renderLockSection(true, 'encrypt');
      $('notes-sync-message').textContent = '';
      $('notes-sync-pass').focus();
    });
    $('notes-sync-lost')?.addEventListener('click', () => {
      renderLockSection(true, 'restart');
      $('notes-sync-message').textContent = '';
      $('notes-sync-pass').focus();
    });
    let strayConfirm = false;
    $('notes-sync-strays')?.addEventListener('click', async () => {
      if (!strayConfirm) {
        strayConfirm = true;
        $('notes-sync-strays').textContent = 'Yes, every device is updated: delete them';
        $('notes-sync-message').textContent = 'A device that still runs an older TeXglass would start a new plain copy.';
        return;
      }
      strayConfirm = false;
      $('notes-sync-strays').disabled = true;
      $('notes-sync-message').textContent = 'Taking in and deleting the old copies…';
      const run = async () => {
        const g = await gistClient();
        const r = await g.removeStrays();
        store.set('texglass:gist-strays', String(g.strays().length));
        keepRetained(g);
        return r;
      };
      const job = notesSyncing.then(run, run);
      notesSyncing = job.catch(() => {});
      let msg;
      try {
        msg = NotesSync.cleanupSummary(await job);
      } catch (e) { msg = 'Could not delete them: ' + e.message; }
      $('notes-sync-strays').disabled = false;
      renderSyncDialog(msg);
    });
    $('notes-sync-decrypt')?.addEventListener('click', async () => {
      $('notes-sync-decrypt').disabled = true;
      $('notes-sync-message').textContent = 'Turning encryption off…';
      const run = async () => {
        const g = await gistClient();
        const kept = await g.decrypt();
        // everything the gist held stays on this device, private papers too (it stays
        // in the gist only in its encrypted archive)
        for (const [k, r] of Object.entries(kept.papers || {})) {
          const rr = Object.assign({}, r, { paper: k });
          if (Library && k === Library.LIST_KEY) writeLibraryList(Object.assign(Library.emptyList(), NotesSync.merge(readLibraryList(), rr)));
          else if (Collections && k === Collections.LIST_KEY) writeCollections(Object.assign(Collections.emptyList(), NotesSync.merge(readCollections(), rr)), true);
          else if (NotesSync.isPaperKey(k)) {
            if (paper && paper.key === k) takeNotes(rr);
            else writeNotes(k, NotesSync.merge(readNotes(k) || NotesSync.empty(k), rr));
          }
        }
        await keepNotesLock(null);
        store.set('texglass:gist-encrypted', '');
      };
      const job = notesSyncing.then(run, run);
      notesSyncing = job.catch(() => {});
      let msg = 'Encryption is off: notes sync in plain text again. Papers from private repositories now stay on each device; the gist keeps them only in an encrypted archive, which comes back if you encrypt again with the same passphrase.';
      try { await job; } catch (e) { msg = 'Could not turn encryption off: ' + e.message; }
      $('notes-sync-decrypt').disabled = false;
      updateSyncMenu();
      renderSyncDialog(msg);
    });
    $('notes-sync-decks')?.addEventListener('change', (e) => {
      store.set('texglass:sync-decks', e.target.checked ? decksTag() : '');
      store.set('texglass:decks-sync-error', '');
      if (!e.target.checked || !gistToken()) return;
      // check the gist first: if decks cannot go there (it is public, say), the tick is taken back
      $('notes-sync-message').textContent = 'Checking your gist…';
      syncLibrary().then(() => {
        if (store.get('texglass:decks-sync-error')) store.set('texglass:sync-decks', '');
        renderSyncDialog();
      });
    });
    $('notes-sync-handfont')?.addEventListener('change', (e) => {
      store.set('texglass:sync-handfont', e.target.checked ? decksTag() : '');
      store.set('texglass:handfont-sync-error', '');
      if (!e.target.checked || !gistToken()) return;
      // as for decks: if the font cannot go to this gist, the tick is taken back
      $('notes-sync-message').textContent = 'Checking your gist…';
      syncLibrary().then(() => {
        if (store.get('texglass:handfont-sync-error')) store.set('texglass:sync-handfont', '');
        renderSyncDialog();
      });
    });
    $('notes-sync-replace').addEventListener('click', () => {
      $('notes-sync-token-box').hidden = false;
      $('notes-sync-replace').hidden = true;
      $('notes-sync-go').textContent = 'Use this token';
      $('notes-sync-token').focus();
    });
    $('notes-sync-now').addEventListener('click', async () => {
      $('notes-sync-now').disabled = true;
      $('notes-sync-message').textContent = 'Syncing…';
      const err = await syncAll();
      $('notes-sync-now').disabled = false;
      renderSyncDialog(err ? 'Could not sync: ' + err : 'Up to date.');
    });
    $('notes-sync-signout').addEventListener('click', () => signOutOfSync());
  }
  /** Stop syncing: forget the gist token, its state and the encryption key. Notes stay. */
  function signOutOfSync({ quiet = false } = {}) {
    store.remove('texglass:gist-token');
    store.remove('texglass:sync-decks');
    store.remove(GIST_ID);
    store.remove('texglass:gist-error');
    store.remove('texglass:library-sync-error');
    store.remove('texglass:gist-synced');
    store.remove('texglass:gist-encrypted');
    store.remove('texglass:gist-locked');
    store.remove('texglass:gist-strays');
    store.remove('texglass:gist-retained');
    keepNotesLock(null); // the key goes with the sign-in
    if (syncDialog?.open) syncDialog.close();
    updateSyncMenu();
    if (!quiet) flashStatus('Signed out. Notes stay in this browser.');
  }
  updateSyncMenu();
  if ($('more')) $('more').addEventListener('click', updateSyncMenu); // keep "last synced" fresh

  $('all-notes')?.addEventListener('click', () => {
    setMenu(false);
    finder?.close();
    hidePopover();
    if (narrow.matches && !tocPane.hidden) { tocWanted = false; showToc(); }
    margin?.openNotes($('more'));
  });
  if ($('notes-export')) {
    $('notes-export').addEventListener('click', exportNotes);
    $('notes-import').addEventListener('click', () => $('notes-file').click());
    $('notes-file').addEventListener('change', (e) => {
      importNotes(e.target.files[0]);
      e.target.value = '';
    });
    $('notes-sync').addEventListener('click', showSyncDialog);
  }
  if (!NotesSync || !margin) for (const id of ['notes-export', 'notes-import', 'notes-sync']) if ($(id)) $(id).hidden = true;

  // --- My library: the synced list and offline copies -------------------------------
  // Two kinds of keeping (src/library.js), one toolbar button ("Add to library",
  // #bookmark). The list ("bookmarks" in the code) holds the paper with tags of
  // the reader's own; it (titles, links and tags, not the papers) syncs through
  // the notes gist when the reader signed in there. The button's card can keep
  // the open paper whole on this device (IndexedDB, saveForOffline): source,
  // figures and where it came from; it opens with no connection, and an arXiv
  // paper asked for offline (or when arXiv can't be reached) opens from that copy.
  // "My library…" lists both, and the sets (renderLibrarySets).
  const Library = window.TeXglassLibrary;
  const LIBRARY_LIST = 'texglass:library';
  const BOOKMARKS_MIGRATED = 'texglass:bookmarks-migrated';
  // The stable viewer migrates offline papers into its syncable bookmark list.
  // Keep private source in a different database, not visible to an older tab.
  const libraryDb = Library ? Library.open().catch(() => null) : Promise.resolve(null);
  const privateLibraryDb = Library?.openPrivate ? Library.openPrivate().catch(() => null) : Promise.resolve(null);
  const dbForPaper = (key) => NotesSync.isPrivateKey?.(key) ? privateLibraryDb : libraryDb;
  async function offlinePapers() {
    const all = await Promise.all([libraryDb, privateLibraryDb].map(async (pending) => {
      const db = await pending;
      return db ? db.all().catch(() => []) : [];
    }));
    return all.flat();
  }
  // Older pages read the stable keys and upload the complete lists. Only put
  // public entries there; combine with private entries in the current viewer.
  function readStudyList(key, emptyList) {
    const read = (storageKey) => {
      try {
        const r = JSON.parse(store.get(storageKey) || 'null');
        if (r && Array.isArray(r.notes)) return Object.assign(emptyList(), r);
      } catch (e) { /* not a list */ }
      return emptyList();
    };
    const shared = read(key);
    if (!notesSyncCurrent) return shared;
    return Object.assign(emptyList(), NotesSync.merge(shared, read(key + ':private')));
  }
  function writeStudyList(key, list) {
    const put = (k, r) => {
      const was = store.get(k);
      if (was === null && NotesSync.isEmpty(r)) return;
      const json = JSON.stringify(r);
      if (was !== json) localStorage.setItem(k, json);
    };
    try {
      if (!notesSyncCurrent) put(key, list);
      else {
        put(key + ':private', NotesSync.privateList(list));
        put(key, NotesSync.withoutPrivate({ list }).list);
      }
      return true;
    } catch (e) { return false; }
  }
  const libraryHere = new Set(); // keys of the papers saved offline on this device
  let librarySyncing = false;
  let libraryAgain = false; // a sync was asked for while one was running

  function libraryKeyOf(arxivId) {
    return NotesSync ? NotesSync.paperKey({ arxiv: arxivId }) : null;
  }
  function readLibraryList() { return readStudyList(LIBRARY_LIST, Library.emptyList); }
  function writeLibraryList(list) { return writeStudyList(LIBRARY_LIST, list); }
  const isBookmarked = (key) => !!(Library && key && Library.has(readLibraryList(), key));
  // a bookmark changed here: show it, and send it to the gist a moment later
  let bookmarksTimer = 0;
  function bookmarksChanged() {
    updateLibraryButton();
    clearTimeout(bookmarksTimer);
    bookmarksTimer = setTimeout(syncLibrary, 1200);
  }

  function changeBookmark(list, what) {
    if (!writeLibraryList(list)) {
      const text = 'This browser could not ' + what + '.';
      if (libraryDialog.open) librarySay(text, true);
      else flashStatus(text);
      return false;
    }
    bookmarksChanged();
    return true;
  }

  let lastMarked = '';
  function updateLibraryButton() {
    updateShareButton();
    const tb = $('save-offline');
    if (!tb) return;
    const saved = !!(paper && libraryHere.has(paper.key));
    tb.setAttribute('aria-pressed', String(saved));
    tb.disabled = !paper;
    // Papers from a private repository are kept on this device; their bookmarks
    // and notes reach the gist only while it is encrypted (NotesSync.withoutPrivate).
    const isPrivate = !!opened.gh?.private;
    const privateNote = isPrivate
      ? (store.get('texglass:gist-encrypted') ? ' (private paper: synced encrypted)' : ' (private paper: kept on this device only, unless you encrypt your synced notes)')
      : '';
    tb.title = (saved
        ? 'This paper is kept on this device and opens with no connection. Click to remove the offline copy'
        : 'Keep this paper on this device, figures and all, to read it with no connection') + (isPrivate ? ' (private paper: this device only)' : '');
    tb.setAttribute('aria-label', saved ? 'Saved offline' : 'Save offline');
    tb.querySelector('.tb-label').textContent = saved ? 'Saved offline' : 'Save offline';
    const bm = $('bookmark');
    const marked = !!(paper && isBookmarked(paper.key));
    if (bm) {
      bm.setAttribute('aria-pressed', String(marked));
      bm.disabled = !paper;
      bm.title = (marked
        ? 'In My library: click to edit its tags, keep a copy for offline reading, or remove it'
        : 'Add this paper to My library: it is synced with your notes, with tags if you like, and you can keep a copy for offline reading') + privateNote;
      bm.setAttribute('aria-label', marked ? 'In library' : 'Add to library');
      bm.querySelector('.tb-label').textContent = marked ? 'In library' : 'Add to library';
    }
    if (paper && (saved || marked) && lastMarked !== paper.key) { lastMarked = paper.key; markOpened(paper.key); }
    store.set('texglass:last-saved', saved ? paper.key : '');
    if (bookmarkPop && !bookmarkPop.hidden && (!paper || paper.key !== bookmarkPopKey || !marked)) hideBookmarkPop();
  }

  /** The open paper's title, as a line of text. */
  function paperTitle() {
    return Library.plainTitle(NotesSync.titleOf(latexOf(doc))) || fileName.title || (fileName.textContent || '').replace(/\.(tex|ltx|latex|tmd)$/i, '');
  }
  /** A stored title for display: titles saved before plainTitle knew TeX accents (Poincar\'e) are cleaned up; plain ones stay as they are. */
  function shownTitle(t) {
    return t && Library && /\\/.test(String(t).split(Library.MATH_SPANS).filter((x, i) => i % 2 === 0).join('')) ? Library.plainTitle(t) : t;
  }
  /** The open paper as a record to keep. */
  function savedRecord() {
    const arxiv = opened.arxiv || (paper.key.startsWith('arxiv:') ? paper.key.slice(6) : null);
    return { key: paper.key, title: paperTitle(), name: fileName.textContent, nameTitle: fileName.title || '', source: doc, images: opened.images || {}, arxiv, gh: opened.gh, saved: new Date().toISOString() };
  }
  /** What the bookmark list keeps of a paper record. */
  const listInfo = (rec) => ({
    key: rec.key, title: rec.title, arxiv: rec.arxiv, gh: rec.gh?.links?.view,
    ghRef: rec.gh?.ref, ghPath: rec.gh?.filePath || (rec.gh?.ref ? rec.gh.path?.split('/').slice(2).join('/') : undefined),
    ghRefKind: rec.gh?.refKind,
  });

  const exactBookmark = (row) => row.ghRef && row.ghPath ? { ref: row.ghRef, path: row.ghPath, refKind: row.ghRefKind } : null;
  // A bookmark that knows its ref is a branch or a tag takes only a copy of that same kind.
  const sameCopy = (want, info) => want.ref === info.ghRef && want.path === info.ghPath && (!want.refKind || want.refKind === info.ghRefKind);
  const matchesBookmark = (exact, info) => !exact || sameCopy(exact, info);
  const otherOfflineCopy = (row) => row.here && !matchesBookmark(exactBookmark(row), row.offlineInfo);
  const offlineLabel = (info) => info.ghRef ? (info.ghRefKind === 'tag' ? 'tag ' : '') + info.ghRef : 'unknown branch';

  /** Save the open paper offline on this device, or remove its offline copy. The bookmark list is left alone. */
  /**
   * Delete a paper's offline copy on this device. true once it is gone; false
   * (and libraryHere left as it was) when the browser could not delete it.
   */
  async function deleteOffline(key) {
    try {
      const db = await dbForPaper(key);
      if (!db) return false;
      await db.remove(key);
    } catch (e) {
      return false;
    }
    libraryHere.delete(key);
    updateLibraryButton();
    return true;
  }
  const NOT_DELETED = 'The offline copy on this device could not be deleted. Try again, or remove it in My library.';

  async function saveForOffline() {
    const current = paper;
    const db = current && await dbForPaper(current.key);
    if (!db || !paper || paper !== current) {
      flashStatus('This browser cannot keep papers for offline reading here (a private window?)');
      return;
    }
    const key = paper.key;
    if (libraryHere.has(key)) {
      flashStatus(await deleteOffline(key) ? 'Removed the offline copy from this device' : NOT_DELETED);
      return;
    }
    const rec = savedRecord();
    try {
      await db.put(rec);
    } catch (e) {
      flashStatus('Could not save: ' + (e.message || 'the device may be out of space'));
      return;
    }
    libraryHere.add(key);
    updateLibraryButton();
    // ask the browser not to clear saved papers when it runs short of space
    try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) { /* not offered */ }
    flashStatus(`Saved for offline reading (${Library.formatSize(Library.sizeOf(rec))})`);
  }

  // --- tags on bookmarks
  function tagsOf(key) {
    const e = Library.entries(readLibraryList()).find((x) => x.key === key);
    return e ? e.tags : [];
  }
  function setTagsOf(key, tags) {
    return changeBookmark(Library.setTags(readLibraryList(), key, tags), 'save the bookmark tags');
  }
  /** The tags you used before, offered as you type a new one. */
  function fillTagSuggestions(except) {
    const dl = $('tag-suggestions');
    if (!dl) return;
    const skip = new Set((except || []).map((t) => t.toLowerCase()));
    dl.textContent = '';
    for (const { tag } of Library.allTags(readLibraryList())) {
      if (skip.has(tag.toLowerCase())) continue;
      const o = document.createElement('option');
      o.value = tag;
      dl.appendChild(o);
    }
  }
  /**
   * A bookmark's tags, each with ×, and a box to add one (Enter or comma adds,
   * Backspace in an empty box takes the last one off). `after` runs after a change.
   */
  function renderTagEditor(box, key, after, focus) {
    box.textContent = '';
    box.classList.add('tag-editor');
    const tags = tagsOf(key);
    const again = (refocus) => { renderTagEditor(box, key, after, refocus); if (after) after(); };
    for (const t of tags) {
      const chip = document.createElement('span');
      chip.className = 'tag-chip';
      chip.textContent = t;
      const x = document.createElement('button');
      x.type = 'button';
      x.className = 'tag-chip-remove';
      x.textContent = '×';
      x.setAttribute('aria-label', 'Remove the tag ' + t);
      x.title = 'Remove this tag';
      x.addEventListener('click', () => { if (setTagsOf(key, tagsOf(key).filter((y) => y !== t))) again(true); });
      chip.appendChild(x);
      box.appendChild(chip);
    }
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'tag-input';
    input.maxLength = 40;
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.placeholder = tags.length ? 'Add a tag' : 'Add tags, like “to read”';
    input.setAttribute('aria-label', 'Add a tag');
    input.setAttribute('list', 'tag-suggestions');
    const add = (refocus) => {
      const v = input.value.replace(/,/g, ' ').trim();
      // Use current tags: a sync or another tab may have added some.
      if (!v || !setTagsOf(key, tagsOf(key).concat(v))) return false;
      input.value = '';
      again(refocus);
      return true;
    };
    input.addEventListener('focus', () => fillTagSuggestions(tags));
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ',') {
        e.preventDefault();
        e.stopPropagation();
        add(true);
      } else if (e.key === 'Backspace' && !input.value && tags.length) {
        e.preventDefault();
        // the last tag shown here, by name: one that arrived meanwhile is not taken off unseen
        const last = tags[tags.length - 1];
        if (setTagsOf(key, tagsOf(key).filter((y) => y !== last))) again(true);
      }
    });
    // picking a suggestion from the list adds it at once
    input.addEventListener('input', (e) => {
      if (e.inputType === 'insertReplacementText' || (!e.inputType && Library.allTags(readLibraryList()).some((x) => x.tag === input.value))) add(true);
    });
    input.addEventListener('blur', () => { if (input.value.trim()) add(false); });
    box.appendChild(input);
    if (focus) input.focus();
    return input;
  }

  // --- the bookmark button and its little card (tags, remove)
  const bookmarkPop = $('bookmark-pop');
  let bookmarkPopKey = '';
  // in the … menu (phone layout, or moved there to keep the toolbar on one row), the card hangs from …
  const bookmarkOpener = () => $('bookmark').closest('#more-menu') ? moreBtn : $('bookmark');
  function hideBookmarkPop() {
    if (!bookmarkPop || bookmarkPop.hidden) return;
    bookmarkPop.hidden = true;
    bookmarkPopKey = '';
    document.removeEventListener('pointerdown', popOutside, true);
  }
  function popOutside(e) {
    if (!bookmarkPop.contains(e.target) && !(e.target.closest && e.target.closest('#bookmark'))) hideBookmarkPop();
  }
  function placeBookmarkPop() {
    // under the bookmark; on a phone, where it sits in the … menu, under the … button
    if (bookmarkPop.hidden) return;
    const r = bookmarkOpener().getBoundingClientRect();
    const viewport = window.visualViewport;
    const x = viewport?.offsetLeft || 0;
    const y = viewport?.offsetTop || 0;
    const width = viewport?.width ?? window.innerWidth;
    const height = viewport?.height ?? window.innerHeight;
    bookmarkPop.style.maxWidth = Math.max(0, width - 16) + 'px';
    bookmarkPop.style.maxHeight = Math.max(0, height - 16) + 'px';
    const w = bookmarkPop.offsetWidth, h = bookmarkPop.offsetHeight;
    const left = Math.max(x + 8, Math.min(x + width - w - 8, r.right - w));
    const top = Math.max(y + 8, Math.min(y + height - h - 8, r.bottom + 6));
    bookmarkPop.style.left = Math.round(left) + 'px';
    bookmarkPop.style.top = Math.round(top) + 'px';
  }
  function showBookmarkPop(focusTags) {
    if (!bookmarkPop || !paper) return;
    bookmarkPopKey = paper.key;
    bookmarkPop.hidden = false;
    $('bookmark-pop-title').innerHTML = mathText(paperTitle() || 'Bookmarked');
    const tags = renderTagEditor($('bookmark-tags'), paper.key, placeBookmarkPop, false);
    updatePopOffline();
    placeBookmarkPop();
    (focusTags ? tags : $('bookmark-done'))?.focus({ preventScroll: true });
    setTimeout(() => {
      if (bookmarkPop.hidden) return;
      placeBookmarkPop(); // the … menu has closed by now
      document.addEventListener('pointerdown', popOutside, true);
    }, 0);
  }
  function updatePopOffline() {
    const o = $('bookmark-offline');
    if (!o || !paper) return;
    o.checked = libraryHere.has(paper.key);
  }
  async function toggleBookmark() {
    if (!paper || !Library) return;
    if (bookmarkPop && !bookmarkPop.hidden) { hideBookmarkPop(); return; }
    if (!isBookmarked(paper.key)) {
      if (!addBookmark(listInfo(savedRecord()))) return;
      flashStatus('Added to My library');
      showBookmarkPop(true);
      return;
    }
    showBookmarkPop(false);
  }
  function addBookmark(info) {
    return changeBookmark(Library.addEntry(readLibraryList(), info), 'save the bookmark');
  }
  function removeBookmark(key) {
    return changeBookmark(Library.removeEntry(readLibraryList(), key), 'remove the bookmark');
  }

  /** Open a saved paper from this device. */
  function openSaved(rec, quiet) {
    fileHandle = null;
    markOpened(rec.key);
    const shown = load(rec.source, rec.name, rec.images, rec.gh, rec.arxiv);
    if (rec.nameTitle) fileName.title = rec.nameTitle;
    updateLibraryButton();
    if (!quiet) flashStatus(navigator.onLine === false ? 'Offline: opened your saved copy' : 'Opened your saved copy');
    return shown;
  }
  /** Open the saved paper with this key, if there is one. opts.quiet: no status; opts.source: only if its source is this. */
  async function openSavedKey(key, opts) {
    const o = opts || {};
    if (!key) return false;
    const db = await dbForPaper(key);
    let rec = db && await db.get(key).catch(() => null);
    // the reader opened another paper meanwhile: leave it, found or not, so no fallback runs
    // either (o.since: the document there when a startup lookup began, before any stand-in)
    if ((o.keep && movedOn(o.keep)) || !stillAt(o.since)) return true;
    if (!rec) return false;
    // (a saved copy of another arXiv version is not this paper's figures)
    const sameVersion = (k) => !k || !k.arxiv || !window.TeXglassArxiv || TeXglassArxiv.parseId(rec.arxiv || '') === TeXglassArxiv.parseId(k.arxiv);
    if (o.keep && !sameVersion(o.keep)) return false;
    if (o.edited && o.edited.keep && !sameVersion(o.edited.keep) && rec.source !== o.edited.source) return false;
    // o.keep: a copy of the paper being reopened opens with the source on screen;
    // o.edited {source, keep}: with that source, if the copy is that paper
    const live = o.keep ? liveSource(o.keep) : null;
    if (live != null) rec = { ...rec, source: live };
    else if (o.edited && rec.source !== o.edited.source && samePaper(o.edited.keep, rec.arxiv, rec.gh)) rec = { ...rec, source: o.edited.source };
    else if (o.source != null && rec.source !== o.source) return false;
    await openSaved(rec, o.quiet);
    return true;
  }

  // --- collections: pins gathered from several papers ------------------------

  // Collections: pins gathered from several papers (src/collections.js), kept
  // here and synced with the bookmark list. The Pins tab shows them.
  const Collections = window.TeXglassCollections;
  const COLLECTIONS = 'texglass:collections';
  let pinsPanel = null; // the side panel's Pins tab, filled again after a sync
  function readCollections() { return readStudyList(COLLECTIONS, Collections.emptyList); }
  let collectionsTimer = 0;
  function writeCollections(list, synced) {
    writeStudyList(COLLECTIONS, list);
    if (synced) return;
    clearTimeout(collectionsTimer);
    collectionsTimer = setTimeout(syncLibrary, 2500);
  }
  /** The open paper, as a collection names it. */
  function collectionHere() {
    if (!paper || !NotesSync) return null;
    const title = (Library && Library.plainTitle(NotesSync.titleOf(latexOf(doc)))) || fileName.title || fileName.textContent || '';
    const arxiv = opened.arxiv || (paper.key.startsWith('arxiv:') ? paper.key.slice(6) : null);
    const gh = opened.gh && opened.gh.links && opened.gh.links.view;
    return { paper: paper.key, title, arxiv: arxiv || undefined, gh: gh || undefined };
  }
  /** Go to a collected item: here, or in its paper (the saved copy, else arXiv or GitHub). */
  async function openCollected(it) {
    const go = () => {
      const el = insight && insight.elOfKey ? insight.elOfKey(it.key) : null;
      if (el) jumpTo(el.closest('.math-display') || el);
      else if (it.name) goToNamed(it.name);
    };
    if (paper && paper.key === it.paper) return go();
    let ok = libraryHere.has(it.paper) && await openSavedKey(it.paper);
    if (!ok && it.arxiv && window.TeXglassArxiv) ok = await importArxiv(it.arxiv);
    if (!ok && it.gh && window.TeXglassGitHub) ok = await importGitHub(it.gh);
    if (!ok) { flashStatus('Could not open ' + (it.title || 'that paper')); return; }
    await render();
    go();
  }

  // --- syncing the library and collections -----------------------------------

  /** Merge the bookmark list with the notes gist (if signed in there). Quiet. */
  function syncLibrary() {
    const token = gistToken();
    if (!Library || !NotesSync || !token || navigator.onLine === false) return notesSyncing;
    if (librarySyncing) { libraryAgain = true; return notesSyncing; }
    librarySyncing = true;
    libraryAgain = false;
    const run = async () => {
      try {
        if (token !== gistToken() || navigator.onLine === false) return;
        const g = await gistClient();
        if (token !== gistToken()) return;
        const sent = JSON.stringify(readLibraryList());
        const merged = await g.sync(Library.LIST_KEY, JSON.parse(sent));
        if (token !== gistToken()) return;
        gistDone(g);
        if (merged) {
          // bookmarks changed here while the request was out are merged in, not
          // overwritten, and sent on the next round
          const now = readLibraryList();
          const changed = JSON.stringify(now) !== sent;
          if (!writeLibraryList(Object.assign(Library.emptyList(), changed ? NotesSync.merge(now, merged) : merged))) {
            throw new Error('This browser could not save the synced bookmarks.');
          }
          if (changed) libraryAgain = true;
        }
        if (Collections) {
          const sentCollections = readCollections();
          const mc = await g.sync(Collections.LIST_KEY, sentCollections);
          if (token !== gistToken()) return;
          if (mc) {
            const now = readCollections();
            if (!NotesSync.equal(now, sentCollections)) libraryAgain = true;
            writeCollections(Object.assign(Collections.emptyList(), NotesSync.merge(now, mc)), true);
            if (pinsPanel) pinsPanel.refresh();
          }
        }
        // slide decks of every paper, one more record (src/outline.js store.list),
        // only when the reader turned that on, and only into an unlisted gist
        const decks = window.TeXglassOutline && TeXglassOutline.store;
        if (decks && syncDecksOn()) {
          const sentDecks = JSON.stringify(decks.list(window));
          try {
            const md = await g.sync(decks.SYNC_KEY, JSON.parse(sentDecks), { privateOnly: true, file: NotesSync.SLIDES_FILE });
            if (token !== gistToken()) return;
            if (md) {
              // decks saved or deleted here while the request was out win over its older answer
              const nowDecks = decks.list(window);
              const changed = decks.apply(window, NotesSync.merge(nowDecks, md));
              if (changed.length && slides) slides.reload(changed);
              if (JSON.stringify(nowDecks) !== sentDecks) libraryAgain = true;
            }
            store.set('texglass:decks-sync-error', '');
          } catch (e) {
            if (token !== gistToken()) return;
            store.set('texglass:decks-sync-error', e.message);
          }
        }
        // the handwriting font: one more record in a file of its own, when the reader turned that on
        if (syncHandFontOn()) {
          // still this account, still ticked: asked again before every write and before taking the answer in
          const handOn = () => token === gistToken() && syncHandFontOn();
          try {
            const hand = TeXglassHandFont;
            const rec = await hand.syncRecord(window);
            const mh = handOn() ? await g.sync(hand.SYNC_KEY, rec, { privateOnly: true, file: NotesSync.HANDFONT_FILE, what: 'Your handwriting font syncs', allowed: handOn }) : null;
            if (token !== gistToken()) return;
            // merged by character into what is kept now, so writing done meanwhile stays (and goes next time)
            if (mh && handOn()) await hand.applyRecord(window, mh, handOn);
            store.set('texglass:handfont-sync-error', '');
          } catch (e) {
            if (token !== gistToken()) return;
            store.set('texglass:handfont-sync-error', e.message);
          }
        }
        store.remove('texglass:library-sync-error');
        store.set('texglass:gist-synced', new Date().toISOString());
        updateLibraryButton();
        const typing = document.activeElement && document.activeElement.closest && document.activeElement.closest('.tag-editor');
        if (libraryDialog && libraryDialog.open && !typing) renderLibrary();
        if (arxivDialog.open) renderRecentSaved();
      } catch (e) {
        if (token === gistToken()) {
          store.set('texglass:library-sync-error', e.message);
          if (e.locked) store.set('texglass:gist-locked', e.locked);
        }
      } finally {
        updateSyncMenu();
        librarySyncing = false;
        if (libraryAgain) { libraryAgain = false; setTimeout(syncLibrary, 300); }
      }
    };
    notesSyncing = notesSyncing.then(run, run);
    return notesSyncing;
  }

  // --- the My library dialog: Papers and Sets --------------------------------

  // The "My library" dialog: Papers (the synced list, with tags, and the offline
  // copies on this device) and Sets (sets of pins across papers, and each paper's
  // pin sets). Storage is as before: the list under "library", the sets across
  // papers under "collections", a paper's sets in its notes (record.map.view).
  const libraryDialog = $('library-dialog');
  let libraryView = 'papers'; // papers | sets
  let libraryFilter = '';
  let libraryKind = 'all'; // all | bookmarks | offline
  let libraryTag = ''; // show only the bookmarks with this tag
  let libraryEditing = ''; // the row whose tags are open for editing
  /** A line in the tab on show (Papers or Sets). */
  function librarySay(text, warn) {
    const el = $(libraryView === 'sets' ? 'library-sets-message' : 'library-message');
    el.textContent = text;
    el.classList.toggle('warn', !!warn);
  }
  // When each listed paper was last opened here, so the Open dialog lists the recent ones first.
  const LIBRARY_OPENED = 'texglass:library-opened';
  function openedTimes() {
    try { return JSON.parse(store.get(LIBRARY_OPENED) || '{}') || {}; } catch (e) { return {}; }
  }
  function markOpened(key) {
    const t = openedTimes();
    t[key] = new Date().toISOString();
    // keep the 200 most recent
    const keep = Object.entries(t).sort((a, b) => (a[1] < b[1] ? 1 : -1)).slice(0, 200);
    store.set(LIBRARY_OPENED, JSON.stringify(Object.fromEntries(keep)));
  }

  /**
   * Every listed paper: the bookmarks and the offline copies on this device, one
   * row each, most recently added first. `here`: the offline records on this device.
   */
  async function libraryRows() {
    const here = await offlinePapers();
    libraryHere.clear();
    for (const r of here) libraryHere.add(r.key);
    const byKey = new Map();
    for (const e of Library.entries(readLibraryList())) byKey.set(e.key, Object.assign({}, e, { bookmarked: true, here: false, marked: e.saved }));
    for (const r of here) {
      const info = listInfo(r);
      const row = byKey.get(r.key) || { ...info, tags: [], bookmarked: false };
      Object.assign(row, { here: true, bytes: r.bytes, offline: r.saved, offlineInfo: info, title: row.title || r.title, arxiv: row.arxiv || r.arxiv, gh: row.gh || info.gh });
      byKey.set(r.key, row);
    }
    const rows = [...byKey.values()];
    for (const r of rows) r.saved = [r.marked, r.offline].filter(Boolean).sort().pop();
    rows.sort((a, b) => (Date.parse(b.saved) || 0) - (Date.parse(a.saved) || 0));
    return { rows, here };
  }
  const whereOf = (r) => (r.arxiv ? 'arXiv:' + r.arxiv : r.key.startsWith('github:') ? r.key.slice(7) : r.key.replace(/^tex:/, '').replace(/#.*/, ''));

  /** The Open dialog's short list: the 5 bookmarked or offline papers added or opened most recently. */
  async function renderRecentSaved() {
    const box = $('library-recent');
    if (!box || !Library) return;
    const { rows } = await libraryRows();
    const opened = openedTimes();
    const last = (r) => Math.max(Date.parse(r.saved) || 0, Date.parse(opened[r.key]) || 0);
    const recent = rows.slice().sort((a, b) => last(b) - last(a)).slice(0, 5);
    const ol = $('library-recent-list');
    ol.textContent = '';
    for (const r of recent) {
      const li = document.createElement('li');
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'library-recent-open' + (r.here ? '' : ' library-elsewhere');
      b.dataset.key = r.key;
      const meta = [whereOf(r), otherOfflineCopy(r) ? 'offline copy: ' + offlineLabel(r.offlineInfo) : r.here ? 'offline' : '', r.tags && r.tags.length ? r.tags.join(', ') : ''].filter(Boolean).join(' · ');
      b.innerHTML = `<span class="library-recent-title">${mathText(shownTitle(r.title) || whereOf(r))}</span><span class="arxiv-result-meta">${mathText(meta)}</span>`;
      b.title = r.here && !otherOfflineCopy(r) ? 'Open your offline copy (works with no connection)' : 'Open this bookmarked paper (needs a connection)';
      if (!r.here && !(r.arxiv || r.gh)) b.disabled = true;
      b.addEventListener('click', () => openFromLibrary(r));
      li.appendChild(b);
      ol.appendChild(li);
    }
    box.hidden = !rows.length;
  }

  const BOOKMARK_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path class="bookmark-mark" d="M7 3.5h10a1 1 0 0 1 1 1V20.5l-6-4.2-6 4.2V4.5a1 1 0 0 1 1-1Z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/></svg>';

  function renderLibraryFilters(rows) {
    $('library-filters').hidden = rows.length < 7 && !libraryFilter;
    const kinds = $('library-kinds');
    kinds.hidden = !rows.length;
    for (const b of kinds.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.kind === libraryKind));
    const bar = $('library-tagbar');
    const tags = Library.allTags(readLibraryList());
    if (libraryTag && !tags.some((t) => t.tag.toLowerCase() === libraryTag.toLowerCase())) libraryTag = '';
    bar.textContent = '';
    bar.hidden = !tags.length;
    if (!tags.length) return;
    const label = document.createElement('span');
    label.className = 'library-tagbar-label';
    label.textContent = 'Tags:';
    bar.appendChild(label);
    for (const { tag, count } of tags) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'tag-chip tag-filter';
      b.dataset.tag = tag;
      const on = tag.toLowerCase() === libraryTag.toLowerCase();
      b.setAttribute('aria-pressed', String(on));
      b.textContent = tag;
      const n = document.createElement('span');
      n.className = 'tag-count';
      n.textContent = count;
      b.appendChild(n);
      b.title = on ? 'Show every paper again' : `Show only the papers tagged “${tag}”`;
      b.addEventListener('click', () => { libraryTag = on ? '' : tag; renderLibrary(); });
      bar.appendChild(b);
    }
  }

  async function renderLibrary() {
    renderLibraryViews();
    if (libraryView === 'sets') { renderLibrarySets(); return; }
    const { rows, here } = await libraryRows();
    renderLibraryFilters(rows);
    const q = libraryFilter.trim().toLowerCase();
    let shown = rows;
    if (libraryKind === 'bookmarks') shown = shown.filter((r) => r.bookmarked);
    if (libraryKind === 'offline') shown = shown.filter((r) => r.here);
    if (libraryTag) shown = shown.filter((r) => Library.hasTag(r, libraryTag));
    if (q) shown = shown.filter((r) => `${r.title} ${shownTitle(r.title)} ${r.arxiv || ''} ${r.key} ${(r.tags || []).join(' ')}`.toLowerCase().includes(q));
    const ol = $('library-list');
    ol.textContent = '';
    const fmtDate = (t) => { try { return new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }); } catch (e) { return ''; } };
    for (const r of shown) {
      const li = document.createElement('li');
      li.className = 'preprint library-item' + (r.here ? '' : ' library-elsewhere') + (r.bookmarked ? ' library-bookmarked' : '');
      li.dataset.key = r.key;
      const canGet = !!(r.arxiv || r.gh);
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'preprint-open';
      const where = whereOf(r);
      const meta = [where,
        otherOfflineCopy(r) ? 'offline copy: ' + offlineLabel(r.offlineInfo) : r.here ? 'offline, ' + Library.formatSize(r.bytes || 0) : 'not saved offline here',
        r.saved && (r.bookmarked ? 'bookmarked ' + fmtDate(r.marked) : 'saved ' + fmtDate(r.offline))];
      open.innerHTML = `<span class="preprint-title">${mathText(shownTitle(r.title) || where)}</span><span class="arxiv-result-meta">${mathText(meta.filter(Boolean).join(' · '))}</span>`;
      if (!r.here && !canGet) open.disabled = true;
      open.title = r.here && !otherOfflineCopy(r) ? 'Open your offline copy (works with no connection)' : canGet ? 'Open this paper (needs a connection)' : 'Its offline copy is on another device';
      open.addEventListener('click', () => openFromLibrary(r));
      li.appendChild(open);

      const acts = document.createElement('span');
      acts.className = 'library-actions';
      const bm = document.createElement('button');
      bm.type = 'button';
      bm.className = 'library-action library-bookmark';
      bm.innerHTML = BOOKMARK_SVG;
      bm.setAttribute('aria-pressed', String(r.bookmarked));
      bm.setAttribute('aria-label', r.bookmarked ? 'Remove from library' : 'Add to library');
      bm.title = r.bookmarked ? 'In your library: click to take it out (an offline copy stays)' : 'Add it to your library, with tags (synced with your notes when you sign in to GitHub)';
      bm.addEventListener('click', () => {
        // A second tab may have changed the bookmark since this row was drawn.
        if (isBookmarked(r.key) !== r.bookmarked) { renderLibrary(); return; }
        if (r.bookmarked ? removeBookmark(r.key) : addBookmark(r)) renderLibrary();
      });
      acts.appendChild(bm);
      if (r.here) {
        if (otherOfflineCopy(r)) {
          const copy = document.createElement('button');
          copy.type = 'button';
          copy.className = 'library-action';
          copy.textContent = 'Open offline copy (' + offlineLabel(r.offlineInfo) + ')';
          copy.addEventListener('click', () => openFromLibrary(r, false, r.offlineInfo));
          acts.appendChild(copy);
        }
        const rm = document.createElement('button');
        rm.type = 'button';
        rm.className = 'library-action library-remove';
        rm.textContent = 'Remove copy';
        rm.title = 'Delete the offline copy on this device' + (r.bookmarked ? ' (the bookmark stays)' : '');
        rm.addEventListener('click', () => removeOffline(r.key));
        acts.appendChild(rm);
      } else if (canGet) {
        const get = document.createElement('button');
        get.type = 'button';
        get.className = 'library-action library-download';
        get.textContent = 'Save offline';
        get.title = 'Download this paper and keep it on this device';
        get.addEventListener('click', () => openFromLibrary(r, true));
        acts.appendChild(get);
      }
      li.appendChild(acts);

      if (r.bookmarked) {
        const line = document.createElement('div');
        line.className = 'library-tags';
        if (libraryEditing === r.key) {
          const ed = document.createElement('div');
          line.appendChild(ed);
          renderTagEditor(ed, r.key, () => renderLibraryFilters(rows), true);
          const done = document.createElement('button');
          done.type = 'button';
          done.className = 'link-button library-tags-done';
          done.textContent = 'Done';
          done.addEventListener('click', () => { libraryEditing = ''; renderLibrary(); });
          line.appendChild(done);
        } else {
          for (const t of r.tags || []) {
            const c = document.createElement('button');
            c.type = 'button';
            c.className = 'tag-chip tag-filter';
            c.textContent = t;
            c.title = `Show only the papers tagged “${t}”`;
            c.addEventListener('click', () => { libraryTag = t; renderLibrary(); });
            line.appendChild(c);
          }
          const edit = document.createElement('button');
          edit.type = 'button';
          edit.className = 'link-button library-tags-edit';
          edit.textContent = r.tags && r.tags.length ? 'Edit tags' : 'Add tags';
          edit.addEventListener('click', () => { libraryEditing = r.key; renderLibrary(); });
          line.appendChild(edit);
        }
        li.appendChild(line);
      }
      ol.appendChild(li);
    }
    if (!rows.length) librarySay('No papers yet. Open one and press Add to library in the toolbar.');
    else if (!shown.length) librarySay('No paper matches.');
    else librarySay('');
    const nb = rows.filter((r) => r.bookmarked).length;
    let foot = rows.length
      ? `${nb} in your library · ${here.length} kept offline on this device, ${Library.formatSize(here.reduce((n, r) => n + (r.bytes || 0), 0))}.`
      : '';
    if (rows.length && gistToken()) foot += ' Your library, its tags and your sets sync automatically with your notes on GitHub; offline copies stay on each device.';
    else if (rows.length && NotesSync) foot += ' Sign in under Sync notes with GitHub to see your library on your other devices.';
    $('library-foot').textContent = foot;
    updateLibraryButton();
  }

  /** Open a listed paper: its offline copy, else from arXiv or GitHub. keep: also save it offline. true once it is open. */
  async function openFromLibrary(r, keep, chosenCopy) {
    const say = (text, warn) => (libraryDialog.open ? librarySay(text, warn) : flashStatus(text));
    const exact = exactBookmark(r);
    const db = await dbForPaper(r.key);
    const rec = db && await db.get(r.key).catch(() => null);
    const info = rec && listInfo(rec);
    const canOpenCopy = rec && (chosenCopy
      ? sameCopy({ ref: chosenCopy.ghRef, path: chosenCopy.ghPath, refKind: chosenCopy.ghRefKind }, info) && chosenCopy.ghRefKind === info.ghRefKind
      : matchesBookmark(exact, info));
    if (canOpenCopy) {
      libraryDialog.close();
      if (arxivDialog.open) arxivDialog.close();
      await openSaved(rec);
      return true;
    }
    if (chosenCopy || (!r.arxiv && !r.gh)) {
      if (libraryDialog.open) await renderLibrary();
      say('That offline copy is no longer available on this device.', true);
      return false;
    }
    if (navigator.onLine === false) {
      say(info && exact ? 'The bookmark points to ' + offlineLabel({ ghRef: exact.ref, ghRefKind: exact.refKind }) + ', but the offline copy is from ' + offlineLabel(info) + '.'
        : 'Opening it needs a connection. It stays on your list.', true);
      return false;
    }
    say('Downloading…');
    const ok = r.arxiv ? await importArxiv(r.arxiv) : await importGitHub(r.gh, { exact, private: NotesSync.isPrivateKey?.(r.key) });
    if (!ok || !paper) {
      say('Could not download it. Try again when you are online.', true);
      return false;
    }
    // Opening learned whether its ref is a branch or a tag: keep that with the bookmark.
    // Re-read the bookmark: another tab may have pointed it elsewhere meanwhile,
    // and only the very file that was opened takes the learned kind.
    const learned = opened.gh?.refKind;
    const now = exact && learned && Library.entries(readLibraryList()).find((e) => e.key === r.key);
    const same = (e) => e.gh === r.gh && e.ghRef === r.ghRef && e.ghPath === r.ghPath;
    if (now && !now.ghRefKind && same(now) && opened.gh.links?.view === now.gh &&
        opened.gh.ref === now.ghRef && (opened.gh.filePath || '') === now.ghPath) {
      const { key, title, arxiv, gh, ghRef, ghPath } = now;
      addBookmark({ key, title, arxiv, gh, ghRef, ghPath, ghRefKind: learned });
    }
    libraryDialog.close();
    if (arxivDialog.open) arxivDialog.close();
    if (keep && !libraryHere.has(paper.key)) await saveForOffline();
    return true;
  }

  async function removeOffline(key) {
    const gone = await deleteOffline(key);
    await renderLibrary();
    if (!gone) librarySay(NOT_DELETED, true);
  }

  function renderLibraryViews() {
    for (const b of $('library-views').querySelectorAll('[data-view]')) {
      const on = b.dataset.view === libraryView;
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
    }
    $('library-papers').hidden = libraryView !== 'papers';
    $('library-sets').hidden = libraryView !== 'sets';
    $('library-sets-message').hidden = libraryView !== 'sets';
    $('library-foot').hidden = libraryView !== 'papers';
    const n = (Collections ? Collections.names(readCollections()).length : 0) + paperSets().reduce((k, p) => k + p.sets.length, 0);
    $('library-tab-sets').textContent = n ? `Sets (${n})` : 'Sets';
  }

  /** Each paper with pin sets in its notes on this device: [{ key, title, sets: [{ name, size }] }], latest first. */
  function paperSets() {
    if (!NotesSync) return [];
    const out = [];
    const seen = new Set();
    const add = (key, rec) => {
      if (!key || seen.has(key)) return;
      seen.add(key);
      const view = rec && rec.map && rec.map.view;
      if (!view || typeof view !== 'object') return;
      const sets = Object.entries(view).filter(([, e]) => e && e.p && typeof e.p === 'object')
        .map(([name, e]) => ({ name, size: Object.keys(e.p).length + (Array.isArray(e.x) ? e.x.length : 0), t: Date.parse(e.t) || 0 }))
        .sort((a, b) => a.name.localeCompare(b.name));
      if (sets.length) out.push({ key, title: rec.title || '', sets, t: Math.max(...sets.map((x) => x.t)) });
    };
    if (paper && paper.record) add(paper.key, paper.record);
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i) || '';
        for (const pre of [NOTES, PRIVATE_NOTES]) if (k.startsWith(pre)) add(k.slice(pre.length), readNotes(k.slice(pre.length)));
      }
    } catch (e) { /* storage unavailable */ }
    return out.sort((a, b) => b.t - a.t);
  }

  /**
   * A paper by its notes key, as My library's Papers list has it: the synced
   * entry (with the exact GitHub branch and file), else this device's offline
   * copy, else its arXiv id. null when there is no way to get it again.
   */
  async function libraryRowOf(key) {
    const e = Library ? Library.entries(readLibraryList()).find((x) => x.key === key) : null;
    if (e) return e;
    if (libraryHere.has(key)) {
      const db = await dbForPaper(key);
      const rec = db && await db.get(key).catch(() => null);
      if (rec) return listInfo(rec);
    }
    return key.startsWith('arxiv:') ? { key, arxiv: key.slice(6) } : null;
  }
  /** Whether the Sets tab can open this paper (the open one, or one My library can get). */
  function canOpenPaper(key) {
    if (paper && paper.key === key) return true;
    const e = Library ? Library.entries(readLibraryList()).find((x) => x.key === key) : null;
    return !!(libraryHere.has(key) || key.startsWith('arxiv:') || (e && (e.arxiv || e.gh)));
  }
  const libraryTitleOf = (key) => (Library ? Library.entries(readLibraryList()).find((x) => x.key === key)?.title : '') || '';

  /**
   * Open a paper's pin set: the paper first (if another is open), the way the
   * Papers list opens it (exact GitHub branch, matching offline copy), then its
   * set in the Pins tab.
   */
  async function openPaperSet(key, name) {
    if (!paper || paper.key !== key) {
      const row = await libraryRowOf(key);
      if (!row) { librarySay('Could not open that paper: it is not on arXiv or GitHub, nor kept on this device.', true); renderLibraryViews(); return; }
      librarySay('');
      if (!(await openFromLibrary(row)) || !paper || paper.key !== key) { renderLibraryViews(); return; }
      await render();
    }
    if (libraryDialog.open) libraryDialog.close();
    if (!sideView || !pinsPanel || tocToggle.hidden) { flashStatus(`Its set “${name}” is under Pin sets in the Pins list`); return; }
    tocWanted = true;
    showToc();
    sideView.show('pins');
    pinsPanel.page('set', name);
  }

  const libraryCollOpen = new Set(); // the sets across papers shown open
  const escapeHtml = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  function renderLibrarySets() {
    const box = $('library-sets');
    const cur = Collections ? readCollections() : null;
    const names = cur ? Collections.names(cur) : [];
    const per = paperSets();
    const here = paper ? paper.key : null;
    let html = '<p class="library-intro">A set gathers pins to read together. Make one in a paper’s <strong>Pins</strong> tab (<strong>Add to set…</strong>); a set across papers holds pins from several papers, for a talk or a literature review.</p>';
    html += '<h3 class="library-sets-head">Across papers</h3>';
    html += names.length && window.TeXglassPins?.collectionsListHtml
      ? TeXglassPins.collectionsListHtml({ names, items: (n) => Collections.items(cur, n), here, open: libraryCollOpen, saved: (k) => libraryHere.has(k) })
      : '<p class="tg-sets-empty">None yet. In a paper’s Pins tab, choose <strong>Add to set… → New set across papers…</strong>, then add pins from the next paper to the same set.</p>';
    html += '<h3 class="library-sets-head">In one paper</h3>';
    if (!per.length) html += '<p class="tg-sets-empty">None yet. Pin results in a paper, then <strong>Add to set…</strong> in its Pins tab.</p>';
    for (const p of per) {
      const can = canOpenPaper(p.key);
      html += `<div class="tg-coll-paper${p.key === here ? ' tg-coll-here' : ''}">${mathText(shownTitle(p.title || libraryTitleOf(p.key)) || whereOf({ key: p.key }))}${p.key === here ? ' <span class="tg-sets-now">open</span>' : ''}</div>`;
      for (const x of p.sets) {
        html += `<div class="tg-coll-row"><button type="button" class="tg-coll-go library-set-go" data-paper="${escapeHtml(p.key)}" data-set="${escapeHtml(x.name)}"${can ? '' : ' disabled title="This paper is not on arXiv or GitHub, nor saved on this device: open it yourself"'}>` +
          `<span class="tg-pins-name">${escapeHtml(x.name)}</span> <span class="tg-coll-meta">${x.size} ${x.size === 1 ? 'item' : 'items'}</span></button></div>`;
      }
    }
    box.innerHTML = html;
  }

  function showLibrary(view) {
    if (!libraryDialog) return;
    if (view) libraryView = view;
    if (arxivDialog.open) arxivDialog.close();
    libraryFilter = $('library-search').value = '';
    libraryEditing = '';
    renderLibrary();
    libraryDialog.showModal();
    syncLibrary();
  }

  if (Library && NotesSync && libraryDialog) {
    $('save-offline').addEventListener('click', () => saveForOffline());
    $('bookmark').addEventListener('click', () => toggleBookmark());
    // Remove from library: off the synced list, and its offline copy here goes too
    $('bookmark-remove').addEventListener('click', async () => {
      if (!paper) return;
      const key = paper.key;
      if (!removeBookmark(key)) return;
      hideBookmarkPop();
      bookmarkOpener().focus({ preventScroll: true });
      if (libraryHere.has(key) && !(await deleteOffline(key))) {
        // off the synced list, but the copy is still here: say so, so it can be tried again
        flashStatus('Removed from My library, but the offline copy on this device could not be deleted. Try again in My library.');
        return;
      }
      flashStatus('Removed from My library');
    });
    $('bookmark-offline').addEventListener('change', async (e) => {
      const want = e.target.checked;
      try {
        if (paper && want !== libraryHere.has(paper.key)) await saveForOffline();
      } finally {
        updatePopOffline(); // the box shows what is really on the device
      }
    });
    $('bookmark-library').addEventListener('click', () => { hideBookmarkPop(); showLibrary(); });
    $('bookmark-done').addEventListener('click', () => {
      const input = bookmarkPop.querySelector('.tag-input');
      if (input && input.value.trim()) input.blur();
      hideBookmarkPop();
      bookmarkOpener().focus({ preventScroll: true });
    });
    bookmarkPop.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      hideBookmarkPop();
      bookmarkOpener().focus({ preventScroll: true });
    });
    window.addEventListener('resize', placeBookmarkPop);
    window.visualViewport?.addEventListener('resize', placeBookmarkPop);
    window.visualViewport?.addEventListener('scroll', placeBookmarkPop);
    $('library-open').addEventListener('click', () => { setMenu(false); showLibrary(); });
    $('arxiv-library').hidden = false;
    $('arxiv-library').addEventListener('click', showLibrary);
    $('library-close').addEventListener('click', () => libraryDialog.close());
    libraryDialog.addEventListener('click', (e) => { if (e.target === libraryDialog) libraryDialog.close(); });
    $('library-search').addEventListener('input', (e) => { libraryFilter = e.target.value; renderLibrary(); });
    for (const b of $('library-kinds').querySelectorAll('button')) b.addEventListener('click', () => { libraryKind = b.dataset.kind; renderLibrary(); });
    const views = $('library-views');
    for (const b of views.querySelectorAll('[data-view]')) b.addEventListener('click', () => { libraryView = b.dataset.view; renderLibrary(); });
    views.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      libraryView = libraryView === 'papers' ? 'sets' : 'papers';
      renderLibrary();
      views.querySelector(`[data-view="${libraryView}"]`).focus();
    });
    const setsBox = $('library-sets');
    if (Collections && window.TeXglassPins?.bindCollections) {
      TeXglassPins.bindCollections(setsBox, {
        C: { read: readCollections, write: (l) => writeCollections(l), open: (it) => { libraryDialog.close(); openCollected(it); } },
        Coll: Collections, open: libraryCollOpen, refresh: () => renderLibrary(),
      });
    }
    setsBox.addEventListener('click', (e) => {
      const go = e.target.closest('.library-set-go');
      if (go) openPaperSet(go.dataset.paper, go.dataset.set);
    });
    offlinePapers().then(async (all) => {
      for (const r of all) libraryHere.add(r.key);
      // once: papers saved offline before bookmarks existed become bookmarks too
      if (!store.get(BOOKMARKS_MIGRATED)) {
        const before = readLibraryList();
        const after = Library.migrate(before, all.map((r) => Object.assign(listInfo(r), { saved: r.saved })));
        if (JSON.stringify(after) === JSON.stringify(before) || writeLibraryList(after)) store.set(BOOKMARKS_MIGRATED, '1');
      }
      updateLibraryButton();
    }).catch(() => {});
    window.addEventListener('storage', (e) => {
      if (e.storageArea !== localStorage ||
          (e.key !== null && e.key !== LIBRARY_LIST && e.key !== LIBRARY_LIST + ':private')) return;
      updateLibraryButton();
      // Never replace a tag input while the reader is typing in it.
      if (libraryDialog.open && !document.activeElement?.closest('.tag-editor')) renderLibrary();
      if (arxivDialog.open) renderRecentSaved();
    });
    window.addEventListener('online', () => syncLibrary());
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') syncLibrary(); });
    setTimeout(syncLibrary, 1500);
  } else {
    for (const id of ['library-open', 'save-offline', 'bookmark']) if ($(id)) $(id).hidden = true;
  }

  // --- share -----------------------------------------------------------------------
  // A link that opens this paper, at the section being read, in the public viewer
  // (src/share.js): the share sheet on a phone, the clipboard on a computer.
  // Papers with no public home (a file from this computer) have nothing to share.
  const Share = window.TeXglassShare || null;

  function shareWhere() {
    if (!paper || opened.gh?.private) return null; // private papers are never shared as a link
    const arxiv = opened.arxiv || (paper.key.startsWith('arxiv:') ? paper.key.slice(6) : null);
    const gh = !arxiv && opened.gh && opened.gh.links ? opened.gh.links.view : null;
    return arxiv || gh ? { arxiv, gh } : null;
  }

  /** The numbered section at the top of the preview, as Go to names it ("§2.3"), or ''. */
  function sectionHere() {
    const limit = previewPane.getBoundingClientRect().top + 48;
    let num = '';
    for (const t of lastToc) {
      const h = document.getElementById(t.id);
      if (!h || !h.offsetParent) continue;
      if (h.getBoundingClientRect().top > limit) break;
      num = t.num || '';
    }
    return Share.sectionName(String(num).replace(/<[^>]*>/g, ''));
  }

  function updateShareButton() {
    const btn = $('share');
    if (!btn) return;
    const can = !!(Share && shareWhere());
    btn.hidden = !Share;
    btn.disabled = !can;
    btn.title = can
      ? 'Share a link that opens this paper in TeXglass, at the section you are reading'
      : opened.gh?.private
        ? 'Papers from a private repository are not shared as a link'
        : 'Only papers from arXiv or GitHub can be shared as a link';
  }

  // The view on screen goes in the link too (src/share.js): Read pinned items with
  // the pins, What does this use?, a search by use (both shown in Read pinned items).
  let sharedView = null; // the view that came in a link, while it shows

  /** The view showing now, as Share.encodeView takes it, or null for the whole paper. */
  function viewHere() {
    // What does this use? or a search by use: a temporary set (changed: its pins)
    const f = insight && insight.focused();
    const temp = picker && picker.temp && picker.temp();
    if (f && temp && !temp.edited && !temp.partial) {
      if (f.search) return { m: 's', s: { inc: f.search.inc, exc: f.search.exc, any: f.search.any, direct: f.search.direct }, h: 1 };
      if (f.key) return { m: 'u', f: f.key, d: f.dir, h: 1 };
    }
    if (temp && insight) {
      const p = [];
      for (const el of picker.shown()) { const k = insight.keyOfEl(el); if (k && !p.some((e) => e[0] === k)) p.push([k, 'self']); }
      return p.length ? { m: 'p', p, t: [], o: [] } : null;
    }
    if (picker && picker.mode() === 'view' && insight) {
      if (picker.isShared() && sharedView) return sharedView;
      const owner = new Map();
      try { for (const n of insight.graph().byEl.values()) for (const p of n.proofs || []) owner.set(p, n.key); } catch (e) { /* no graph: no open proofs */ }
      const t = margin && margin.sharedTexts ? margin.sharedTexts() : [];
      // with the reading order, the notes and the pin set's name (src/pins.js)
      return Object.assign({
        m: 'p',
        p: insight.pinEntries(),
        t,
        o: picker.openProofs().map((p) => owner.get(p)).filter(Boolean),
      }, window.TeXglassPins ? TeXglassPins.shareFields(insight, t) : {});
    }
    return null;
  }

  /** What a key in a view is called here: "Lemma 2", "(3.4)". */
  function viewName(k) {
    const el = insight && insight.elOfKey(k);
    return el && window.TeXglassPick ? TeXglassPick.nameOf(el) : String(k).replace(/^(label|name|eq|fig|proof):/, '');
  }

  /** Show the view a link carried, over the paper just opened; the reader's own pins stay as they are. */
  async function showSharedView(code) {
    forgetPlaceAim();
    const v = Share && insight ? await Share.decodeView(code) : null;
    if (!v) { flashStatus('Could not read the view in this link; showing the whole paper'); return false; }
    let ok = false;
    if (v.m === 'p' && picker) {
      ok = picker.showShared({
        items: () => insight.pinnedEls(v.p).concat(margin && margin.textElsFor ? margin.textElsFor(v.t) : []),
        sheet: () => (window.TeXglassPins ? TeXglassPins.sharedSheet(v, {
          elOf: (k) => insight.elOfKey(k),
          textEls: (t) => (margin && margin.textElsFor ? margin.textElsFor([t]) : []),
          nameOf: viewName,
        }) : []),
        hasOrder: () => !!(v.r && v.r.length),
        keep: () => {
          const ids = [];
          const hadOrder = insight.hasPinOrder && insight.hasPinOrder();
          const n = insight.addPins(v.p) + (margin && margin.pinTexts ? margin.pinTexts(v.t, ids) : 0);
          // the sharer's notes and order come along, where the reader has none of their own
          const key = (r) => { const m = /^t(\d+)$/.exec(r); return m ? (ids[+m[1]] ? 'text:' + ids[+m[1]] : null) : r; };
          const notes = {};
          for (const [r, note] of Object.entries(v.n || {})) if (key(r)) notes[key(r)] = note;
          if (insight.addPinNotes) insight.addPinNotes(notes);
          if (!hadOrder && v.r && v.r.length && insight.setPinOrder) insight.setPinOrder(v.r.map(key).filter(Boolean));
          sharedView = null;
          flashStatus(n ? `Kept ${n} pin${n === 1 ? '' : 's'} with your own` : 'You had these pinned already');
        },
        onEnd: () => { sharedView = null; },
      });
      if (ok) {
        sharedView = v;
        const g = insight.graph();
        for (const k of v.o || []) {
          const n = g.byKey.get(k);
          for (const p of (n && n.proofs) || []) if (p.classList.contains('pick-proof')) p.classList.add('pick-open');
        }
      }
    } else if (v.m === 'u') {
      const el = insight.elOfKey(v.f);
      // What does this use? (links made before it moved into Read pinned items too: h is not needed)
      if (el) { insight.focus(el, v.d, { depth: 'all' }); ok = !!insight.focused(); }
    } else if (v.m === 's') {
      ok = insight.showUses(v.s);
    }
    // the sharer's, not the reader's: not kept as where this paper was left (placeView)
    if (ok && (v.m === 'u' || v.m === 's')) sharedFocus = (picker && picker.temp && picker.temp()) || null;
    flashStatus(ok ? `Showing the view that was shared: ${Share.describeView(v, viewName)}` : 'The shared view is not in this version of the paper; showing the whole paper');
    return ok;
  }

  async function sharePaper() {
    const where = Share && shareWhere();
    if (!where) return;
    let view = null;
    const v = viewHere();
    try { view = v ? await Share.encodeView(v) : null; } catch (e) { view = null; }
    // with a view, the link opens at the view; without, at the section being read
    const goto = view ? '' : sectionHere();
    const url = Share.link({ ...where, goto, view });
    const title = Library ? Library.plainTitle(NotesSync.titleOf(latexOf(doc))) : '';
    const how = await Share.share(url, title || (where.arxiv ? 'arXiv:' + where.arxiv : ''));
    if (how === 'copied') flashStatus(view ? `Link copied, opens with this view: ${Share.describeView(v, viewName)}` : goto ? `Link copied, opens at ${goto}` : 'Link copied');
    else if (how === 'failed') showStatus('Could not copy the link: ' + url, true);
  }

  if ($('share')) $('share').addEventListener('click', sharePaper);
  updateShareButton();

  // --- reading progress -------------------------------------------------------------
  // A status by each result (src/progress.js), kept with the paper's notes
  // (record.progress), so it is exported, imported and synced with them.
  function progressOn() { return featureOn('progress'); }
  function updateProgress() {
    if (!progress) return;
    progress.setMap(paper ? paper.record.progress : {});
    progress.setEnabled(!!(paper && progressOn() && mode !== 'edit'));
  }
  /** The reader changed a status. */
  function progressChanged(map) {
    if (!paper) return;
    paper.record = Object.assign({}, paper.record, { progress: map });
    writeNotes(paper.key, paper.record);
    queueNotePush(paper);
  }
  // --- the reader's changes to the dependency map --------------------------------------
  // Pins, hidden results, their own links, where they dragged things and saved
  // maps (src/insight.js), kept with the paper's notes (record.map), so they are
  // exported, imported and synced with them. Without a paper (a document typed
  // in): kept in this browser under the document's name.
  const looseKey = () => 'texglass:loose-map:' + fileName.textContent;
  function looseMap() {
    if (opened.gh?.private && !paper) return privateMap;
    try { const m = JSON.parse(store.get(looseKey()) || '{}'); return m && typeof m === 'object' ? m : {}; } catch (e) { return {}; }
  }
  function mapEditsChanged(m) {
    if (opened.gh?.private && !paper) { privateMap = m; return; }
    if (!paper || !NotesSync) { try { store.set(looseKey(), JSON.stringify(NotesSync ? NotesSync.cleanMap(m) : m)); } catch (e) { /* for this visit only */ } return; }
    paper.record = Object.assign({}, paper.record, { map: m });
    writeNotes(paper.key, paper.record);
    queueNotePush(paper);
  }

  // --- print / save as PDF -----------------------------------------------------
  // The print stylesheet (styles.css) lays the document out like a paper. Before
  // printing, finish any inline edit so that the printout is the document itself.
  window.addEventListener('beforeprint', () => {
    if (editing) closeEditor();
    hidePopover();
  });
  // The More action prints the whole paper; the pin-view action still uses
  // its handout builder. Don't exit or rearrange the reader's active view.
  window.addEventListener('afterprint', () => preview.classList.remove('tg-print-paper'));
  $('print').addEventListener('click', () => {
    setMenu(false);
    preview.classList.add('tg-print-paper');
    try { window.print(); }
    catch (err) { preview.classList.remove('tg-print-paper'); throw err; }
  });
  // iPhones and iPads match a file input's `accept` by file type, and they know no
  // type for .tex: every .tex file in Files shows greyed out and cannot be picked.
  // With no `accept` they offer Photo Library and Take Photo first, though. There
  // the inputs accept application/octet-stream (iOS: public.data, which every file
  // is, and which is no picture or video): Files opens straight away and any file
  // can be picked. A file that is not LaTeX text is turned away after (openFiles).
  const appleTouch = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (appleTouch) {
    for (const id of ['file-input', 'archive-input', 'compare-file-input']) {
      if ($(id)) $(id).setAttribute('accept', 'application/octet-stream');
    }
  }
  for (const id of ['file-input', 'archive-input']) {
    const el = $(id);
    if (el) el.addEventListener('change', (e) => {
      if (e.target.files.length) openFiles(e.target.files);
      e.target.value = '';
    });
  }
  const folderInput = $('folder-input');
  if (folderInput) folderInput.addEventListener('change', async (e) => {
    const files = Array.from(e.target.files);
    e.target.value = '';
    if (!files.length || !Local) return;
    showStatus('Reading the folder…');
    const top = (files[0].webkitRelativePath || '').split('/')[0];
    openRaw(await Local.readFileList(files), top || 'the folder');
  });

  // Drag and drop.
  const overlay = $('drop-overlay');
  let dragDepth = 0;
  const hasFiles = (e) => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');
  window.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth++;
    overlay.hidden = false;
  });
  window.addEventListener('dragleave', (e) => {
    if (!hasFiles(e)) return;
    if (--dragDepth <= 0) { dragDepth = 0; overlay.hidden = true; }
  });
  window.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
  window.addEventListener('drop', async (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth = 0;
    overlay.hidden = true;
    const items = Array.from(e.dataTransfer.items || []).filter((i) => i.kind === 'file');
    const entries = items.map((i) => (i.webkitGetAsEntry ? i.webkitGetAsEntry() : null));
    // A folder, or several files: put them together (main file, \input files, figures).
    if (Local && (items.length > 1 || entries.some((en) => en && en.isDirectory))) {
      // Chromium hands over a handle for one dropped folder, which lets TeXglass watch it.
      // (Both are asked for before any await: the dropped items empty once the event is over.)
      const asking = items.length === 1 && items[0].getAsFileSystemHandle && !inFrame ? items[0].getAsFileSystemHandle().catch(() => null) : null;
      const handle = asking ? await asking : null;
      showStatus('Reading the files…');
      try {
        if (handle && handle.kind === 'directory') {
          const { raw, handles } = await Local.readDirectoryHandle(handle);
          openRaw(raw, handle.name, handles);
        } else {
          const label = entries.length === 1 && entries[0] ? entries[0].name : `${items.length} files`;
          openRaw(await Local.readDropped(entries.filter(Boolean)), label);
        }
      } catch (err) {
        flashStatus('Could not read what was dropped: ' + (err.message || err.name));
      }
      return;
    }
    const item = items[0];
    const dropped = e.dataTransfer.files[0];
    if (dropped && isArchive(dropped.name)) return openArchive(dropped);
    if (item && item.getAsFileSystemHandle && !inFrame) {
      try {
        const handle = await item.getAsFileSystemHandle();
        if (handle && handle.kind === 'file') return openHandle(handle);
      } catch (err) { /* fall back to a plain file */ }
    }
    const file = e.dataTransfer.files[0];
    if (file) openFiles([file]);
  });

  window.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if (mod && key === 'o') { e.preventDefault(); if (e.shiftKey) openFolder(); else openWithPicker(); }
    if (mod && key === 's') { e.preventDefault(); save(); }
    if (mod && !e.shiftKey && key === 'e') { e.preventDefault(); setMode(mode === 'edit' ? 'preview' : 'edit'); }
  });

  // --- reference previews ----------------------------------------------------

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
      body.innerHTML = `<p><strong>${node.innerHTML}</strong></p>`;
    } else {
      const clone = node.cloneNode(true);
      clone.removeAttribute('id');
      clone.querySelectorAll('[id]').forEach((el) => el.removeAttribute('id'));
      // A result cited in a proof: its hypotheses and conclusion, with boxes to tick (src/hypotheses.js).
      const split = hypotheses && featureOn('hypotheses') && hypotheses.viewFor(target, a, clone);
      body.appendChild(split || clone);
    }
    // a result or numbered equation can be pinned from its preview (it joins the Pinned list)
    const refPin = insight && insight.pinButtonFor && insight.pinButtonFor(target);
    // and a displayed equation, a theorem (definition, lemma…) or a figure put on the scratch pad
    const toPad = scratchButtonFor(() => scratchPreviewCard(target));
    if (toPad) body.prepend(toPad);
    if (refPin) body.prepend(refPin);
    const destination = insight && insight.setDestinationFor && insight.setDestinationFor(target);
    if (destination) body.prepend(destination);
    const used = insight && insight.usedByNote(target);
    if (used) body.appendChild(used);
    // A citation: the cited paper's title and abstract, looked up now (never while rendering).
    const cited = cites && featureOn('citeLookup') && cites.noteFor(target, { link: a, results: featureOn('citedResults'), onChange: () => { if (popoverLink === a && !popover.hidden) { scratchCitedButtons(body); placePopover(a, body); } } });
    if (cited) { body.appendChild(cited); scratchCitedButtons(body); }
    // A citation: the other places that cite the same reference, a click goes there (src/mentions.js).
    const elsewhere = mentionsFor(target, a);
    if (elsewhere) body.appendChild(elsewhere);
    // On a touch screen the preview is a sheet at the bottom: a tap opened it, and
    // this button goes to the result itself (as a click on the link does elsewhere).
    if (asSheet()) {
      const go = document.createElement('button');
      go.type = 'button';
      go.className = 'tg-sheet-go';
      go.textContent = 'Go there';
      go.addEventListener('click', () => jumpTo(target));
      const head = document.createElement('div');
      head.className = 'tg-sheet-head';
      head.appendChild(go);
      body.prepend(head);
    }
    popover.replaceChildren(body);
    popover.hidden = false;
    placePopover(a, body);
  }
  // Where a reference is cited: on its number in the reference list (and in a
  // citation's preview, above), a line for each place, a click jumps there.
  const MENTION_ANCHOR = window.TeXglassMentions ? TeXglassMentions.ANCHOR : null;
  function mentionsFor(target, exclude) {
    if (!window.TeXglassMentions || !target || !target.closest('.bibliography') || !preview.contains(target)) return null;
    if (Features && !featureOn('citePreviews')) return null;
    return TeXglassMentions.note(target, preview, { exclude, go: (el) => jumpTo(el) });
  }
  function showMentions(label, entry) {
    clearTimeout(hideTimer);
    if (popoverLink === label && !popover.hidden) return;
    const list = mentionsFor(entry, null);
    if (!list) return;
    popoverLink = label;
    const body = document.createElement('div');
    body.className = 'ref-popover-body';
    body.appendChild(list);
    popover.replaceChildren(body);
    popover.hidden = false;
    placePopover(label, body);
  }
  // "To scratch pad" in a preview: the previewed equation, result or figure (or a
  // result of a cited paper) lands on the scratch pad as a card, on the page in
  // view; the pad opens if it was closed, and the preview closes so it shows.
  const SCRATCH_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="1.5" y="2.5" width="10" height="11" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M4 6h5M4 8.5h3" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/><path d="M14.3 5.2l-4.6 4.6-1.6.5.5-1.6 4.6-4.6z" fill="var(--paper)" stroke="currentColor" stroke-width="1.1" stroke-linejoin="round"/></svg>';
  /** The card a preview's target makes: a displayed equation, a theorem-like block or a figure; else null. */
  function scratchPreviewCard(target) {
    if (!target || !preview.contains(target)) return null;
    const el = target.closest('.math-display') || target.closest('.theorem') || target.closest('figure') ||
      (target.classList.contains('caption') && target.parentElement?.tagName === 'FIGURE' ? target.parentElement : null);
    return el ? scratchCardOf(el) : null;
  }
  /**
   * A button that puts card() on the scratch pad, or null when there is no pad or
   * nothing to put there. title: the card's name, when it is known before card()
   * can be made (a cited statement, whose preview is not on the page yet).
   */
  function scratchButtonFor(card, title) {
    if (!scratch) return null;
    const c = title ? { title } : card();
    if (!c) return null;
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'tg-ref-scratch';
    b.innerHTML = SCRATCH_ICON;
    b.title = 'To scratch pad: put ' + (c.title || 'this') + ' on the scratch pad';
    b.setAttribute('aria-label', 'Put ' + (c.title || 'this') + ' on the scratch pad');
    b.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const now = card(); // made again: the paper may have been re-rendered since the preview opened
      if (!now) return;
      hidePopover();
      scratch.add(now);
    });
    return b;
  }
  /** "To scratch pad" on each result of a cited paper shown in a citation's preview. */
  function scratchCitedButtons(body) {
    if (!scratch) return;
    for (const r of body.querySelectorAll('.cited-result')) {
      const head = r.querySelector('.cited-head'), statement = r.querySelector('.cited-body');
      if (!head || !statement || head.querySelector('.tg-ref-scratch')) continue;
      const name = (head.querySelector('.insight-usedby-k')?.textContent || 'Result').trim();
      const from = head.querySelector('.cited-open')?.textContent.trim();
      const title = (name + (from ? ' of ' + from : '')).slice(0, 120);
      // the preview may not be on the page yet (a statement kept from before shows at once): checked on click
      const b = scratchButtonFor(() => (statement.isConnected ? { title, node: statement } : null), title);
      if (b) head.prepend(b);
    }
  }
  const asSheet = () => !!(window.TeXglassPopover && TeXglassPopover.sheet && TeXglassPopover.sheet(window));
  popover.addEventListener('tg-sheet-close', hidePopover);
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
  preview.addEventListener('mouseover', (e) => {
    if (asSheet()) return; // a tap opens the preview there (below)
    const a = e.target.closest(PREVIEW_LINKS);
    if (!a && MENTION_ANCHOR) {
      // a reference's number in the reference list: where it is cited
      const label = e.target.closest(MENTION_ANCHOR);
      if (label && !(editing && editing.el.contains(label) && !editing.previewEl.contains(label))) showMentions(label, label.parentElement);
      return;
    }
    if (!a || (editing && editing.el.contains(a) && !editing.previewEl.contains(a))) return;
    if (Features && !featureOn(Features.previewKind(a))) return; // switched off in Settings
    const target = document.getElementById(a.getAttribute('href').slice(1));
    if (!target || target.contains(a)) return;
    showPopover(a, target);
  });
  preview.addEventListener('mouseout', (e) => {
    if (asSheet()) return;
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
    const a = e.target.closest('a[href^="#"]');
    if (!a) return;
    e.preventDefault();
    const target = document.getElementById(a.getAttribute('href').slice(1));
    if (target) jumpTo(target);
  });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !popover.hidden) hidePopover();
  });
  /** Go to a numbered thing by name ("Theorem 4.1", "Equation (3.2)"), as the Go to box would. */
  function goToNamed(name) {
    forgetPlaceAim();
    if (!window.TeXglassFind) return;
    const exact = /^\\label\{([^}]+)\}$/.exec(name || '');
    const el = exact
      ? Array.from(preview.querySelectorAll('[data-label]')).find((item) => item.dataset.label === exact[1])
      : TeXglassFind.rankTargets(TeXglassFind.collectTargets(preview), name, 1)[0]?.el;
    if (el) jumpTo(el.closest('.math-display') || el);
  }
  // o.onBack: Back reopens what the jump came from (the dependency map)
  function jumpTo(target, o) {
    hidePopover();
    reveal(target);
    TeXglassScroll.to(previewPane, target, { align: 'center', onBack: o?.onBack, smooth: o?.smooth !== false, history: o?.history !== false });
    target.classList.remove('flash');
    void target.offsetWidth;
    target.classList.add('flash');
  }
  preview.addEventListener('click', (e) => {
    if (mode === 'edit') return; // in Edit mode a click opens the block instead
    // On a touch screen a tap on a reference's number in the reference list shows where it is cited.
    const label = asSheet() && MENTION_ANCHOR && e.target.closest(MENTION_ANCHOR);
    if (label) {
      if (popoverLink !== label || popover.hidden) showMentions(label, label.parentElement);
      return;
    }
    const a = e.target.closest('a[href^="#"]');
    if (!a) return;
    const target = document.getElementById(a.getAttribute('href').slice(1));
    if (!target) return;
    e.preventDefault();
    // On a touch screen a tap on a reference shows it in a sheet first; "Go there" jumps.
    if (asSheet() && a.matches(PREVIEW_LINKS) && (!Features || featureOn(Features.previewKind(a))) && !target.contains(a) && !(editing && editing.el.contains(a) && !editing.previewEl.contains(a))) {
      if (popoverLink !== a || popover.hidden) showPopover(a, target);
      return;
    }
    jumpTo(target);
  });

  function addStudyNote(el, back, text) {
    if (!margin?.canAddAt() || !preview.contains(el)) return false;
    const place = previewPane.scrollTop;
    const restore = () => {
      if (!preview.contains(el)) return false;
      previewPane.scrollTop = place;
      return back?.() === true;
    };
    jumpTo(el, { history: false, smooth: false });
    if (margin.addAt(el, back && restore, text)) return true;
    restore();
    return false;
  }
  const studyActions = {
    actions(el) {
      const actions = [['read', 'Read result']];
      if (insight?.canShowResult(el)) actions.push(['map', 'Show on map']);
      if (margin?.canAddAt()) actions.push(['note', 'Add note']);
      if (insight?.keyOfEl(el)) actions.push(['pin', insight.isPinned(el) ? 'Unpin' : 'Pin']);
      return actions;
    },
    run(action, el, back) {
      if (!preview.contains(el)) return;
      if (action === 'read') jumpTo(el, { onBack: back });
      else if (action === 'map') insight?.showResult(el, back);
      else if (action === 'note') addStudyNote(el, back);
      else if (action === 'pin') insight?.togglePin(el);
    },
  };

  // --- find and go to ----------------------------------------------------------------

  // Ctrl+F searches the rendered text; Ctrl+G goes to "Lemma 4.1", "(3.2)", "§2".
  let finder = null;
  if (window.TeXglassFind) {
    finder = window.TeXglassFind.attach({
      root: preview,
      scroller: previewPane,
      reveal,
      onJump: hidePopover,
      study: studyActions,
      labels: () => lastLabels, // Go to by \label key
      // Uses tab: pick a result, see what it uses and what uses it, or show only one side
      onFocus: (el, o) => { if (insight) insight.focus(el, (o && o.dir) || 'both', { at: o && o.at }); },
      pinSet: (el) => (insight && insight.pinAsSet ? insight.pinAsSet(el, 'uses') : null),
      related: (el, o) => (insight ? insight.related(el, o) : null),
      // or search by use ("Lemma 2 but not Assumption A"), and show only what it finds
      uses: (q) => (insight ? insight.searchUses(q) : null),
      onUses: (q, el) => { if (insight) insight.showUses(q, { at: el }); },
    });
    window.TeXglassFind.bindKeys(window, finder);
    $('find').addEventListener('click', () => finder.open('find'));
  } else {
    $('find').hidden = true;
  }

  // --- citation previews -------------------------------------------------------------

  // Resting on a citation shows its bibliography entry, then the cited paper's
  // title and abstract once looked up; a paper on arXiv opens in TeXglass in a new tab,
  // as does the "Open in TeXglass" button on its entry in the bibliography.
  // A citation that names a result ("[12, Theorem 4.1]") shows that result
  // itself: the cited paper's source is fetched from arXiv and converted in a
  // worker of its own, so the document's own renders never wait for it.
  const loadCitedPaper = (() => {
    const katexScript = document.querySelector('script[src*="katex"]');
    let worker = null;
    let ready = null;
    let nextId = 0;
    const waiting = new Map();
    const start = () => {
      if (ready) return ready;
      ready = new Promise((resolve) => {
        try {
          if (!window.Worker || !katexScript || !katexScript.src) { resolve(false); return; }
          worker = new Worker('src/render-worker.js');
          worker.onmessage = (e) => {
            const m = e.data;
            if ('ready' in m) { resolve(m.ready); return; }
            const done = waiting.get(m.id);
            waiting.delete(m.id);
            if (done) done(m);
          };
          worker.onerror = (e) => {
            e.preventDefault();
            waiting.forEach((done) => done({ error: 'The converter stopped.' }));
            waiting.clear();
            worker = null;
            resolve(false);
          };
          worker.postMessage({ katex: katexScript.src });
        } catch (e) {
          worker = null;
          resolve(false);
        }
      });
      return ready;
    };
    return async (id) => {
      if ((await start()) && worker) {
        const m = await new Promise((resolve) => {
          const k = ++nextId;
          waiting.set(k, resolve);
          worker.postMessage({ id: k, arxiv: id });
        });
        if (m.error) throw new Error(m.error);
        return m.html;
      }
      const paper = await TeXglassArxiv.importPaper(id);
      return TeXglass.render(paper.source, {}).html;
    };
  })();

  cites = window.TeXglassCite
    ? window.TeXglassCite.create({
      // goto: a result to show once the paper is open ("Theorem 4.1")
      openArxiv: (id, goto) => {
        const url = new URL(location.href);
        url.search = '?arxiv=' + encodeURIComponent(id) + (goto ? '&goto=' + encodeURIComponent(goto) : '');
        url.hash = '';
        window.open(url.href, '_blank', 'noopener');
      },
      loadPaper: window.TeXglassArxiv ? loadCitedPaper : undefined,
    })
    : null;
  if (cites) cites.decorate(preview);

  // --- notation and dependencies -------------------------------------------------

  // Resting on a formula shows where its notation comes from; the Index button
  // opens the notation index and the map of which results use which. All of
  // it is read from the page when first needed, never while rendering.
  insight = window.TeXglassInsight
    ? window.TeXglassInsight.attach({
      root: preview,
      jump: (el, o) => jumpTo(el, o),
      canAddNote: () => !!margin?.canAddAt(),
      addNote: addStudyNote,
      renderTex: (texs, defs) => (window.TeXglass && TeXglass.renderSnippets ? TeXglass.renderSnippets(defs, texs) : null),
      hover: featureOn('notationHover'),
      onHoverChange: (on) => setFeature('notationHover', on),
      notationOrder: store.get('texglass:notation-order'),
      onNotationOrder: (order) => store.set('texglass:notation-order', order),
      // pinned notation rows, kept per paper (or per file name)
      pins: {
        get: () => {
          if (opened.gh?.private && !paper) return privateNotationPins;
          try { return JSON.parse(store.get('texglass:notation-pins:' + (paper ? paper.key : fileName.textContent)) || '[]'); } catch (e) { return []; }
        },
        set: (keys) => {
          if (opened.gh?.private && !paper) privateNotationPins = keys;
          else store.set('texglass:notation-pins:' + (paper ? paper.key : fileName.textContent), JSON.stringify(keys));
        },
      },
      usedPinned: store.get('texglass:notation-used-pinned') === '1',
      onUsedPinned: (on) => store.set('texglass:notation-used-pinned', on ? '1' : ''),
      statusOf: (el) => (progress ? progress.statusOf(el) : null),
      // "What does this use?" and a search by use show in Read pinned items, as a temporary pin set
      picker: () => picker,
      onEditSearch: () => { if (finder) finder.open('uses'); }, // "Change search" on a search by use
      // the reader's pins, hidden results, own links, layout and saved maps
      edits: {
        get: () => (paper && NotesSync ? paper.record.map : looseMap()),
        set: mapEditsChanged,
      },
      pinSetScope: () => paper ? paper.key : fileName.textContent,
      locked: store.get('texglass:map-locked') === '1',
      onLock: (on) => store.set('texglass:map-locked', on ? '1' : ''),
      showPinned: () => { if (picker) picker.show(); },
      onPinsChange: () => { if (picker) picker.pinsChanged(); if (slides) slides.update(); },
    })
    : null;
  // Show pinned results: pin results and numbered equations, see (and print) only
  // those. The pins are the map's (src/insight.js), kept with the paper's notes.
  picker = window.TeXglassPick
    ? TeXglassPick.attach({
      root: preview,
      jump: (el) => jumpTo(el),
      // pinned results and equations (with what their pins bring along), and the paragraphs holding pinned text
      items: insight ? () => insight.pinnedEls().concat(margin && margin.pinnedTextEls ? margin.pinnedTextEls() : []) : undefined,
      isOn: insight ? (el) => insight.isPinned(el) : undefined,
      toggle: insight ? (el) => insight.togglePin(el) : undefined,
      clear: insight ? () => insight.unpinAll() : undefined,
      // the study sheet: the pins in the reader's order, with their notes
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
      // Print and EPUB make a handout of the view: the pins in order, with notes and what they rest on
      print: () => picker.printHandout(() => window.print()),
      epub: window.TeXglassEpub ? () => exportEpub(true) : undefined,
      share: () => sharePaper(),
      canShare: () => !!(Share && shareWhere()),
      onStart: () => hidePopover(),
      // the Pins tab (and the pin's list) follow the view on screen
      onView: () => { if (pinsPanel) pinsPanel.refresh(); if (pinsButton) pinsButton.refresh(); },
    })
    : null;

  // Slide drafts belong to the open paper. Source records are resolved live from
  // the reader's pins/notes; the outline never writes changes back to them.
  function outlineExcerptText(root) {
    const exclude = 'button, .ref-preview, .proof-head, .thm-head, .eqnum, .katex-html[aria-hidden="true"]';
    const block = 'p, li, div, blockquote, h1, h2, h3, h4, h5, h6';
    function read(node) {
      if (node.nodeType === Node.TEXT_NODE) return node.data.replace(/\s+/g, ' ');
      if (node.matches?.(exclude)) return '';
      if (node.matches?.('.math[data-tex]')) {
        // This includes the root of a pinned equation. Use the TeX KaTeX
        // actually saw, so split align rows and resolved refs stay intact.
        const tex = node.querySelector('annotation[encoding="application/x-tex"]')?.textContent || node.dataset.tex;
        return node.matches('.math-display') ? '\n\n$$' + tex + '$$\n\n' : '$' + tex + '$';
      }
      const inner = Array.from(node.childNodes, read).join('');
      return node.matches?.(block) ? inner + ' ' : inner;
    }
    return read(root).trim();
  }

  function outlineExcerpt(el) {
    if (!el || !preview.contains(el)) return '';
    return outlineExcerptText(el.matches('.theorem') ? el.querySelector('.thm-body') || el : el);
  }

  function outlinePassage(id, quote) {
    const range = margin?.textRangeOf?.(id);
    if (!range) return quote;
    // A saved selection may start or end inside KaTeX's visual glyphs. Include
    // the complete formula at either boundary rather than flattening it.
    const mathAt = (node) => (node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement)?.closest('.math[data-tex]');
    const firstMath = mathAt(range.startContainer), lastMath = mathAt(range.endContainer);
    if (firstMath) range.setStartBefore(firstMath);
    if (lastMath) range.setEndAfter(lastMath);
    return outlineExcerptText(range.cloneContents()) || quote;
  }

  function outlineSource(id, title, text, el, jump, kind, memo, name) {
    const at = el && (el.closest('.theorem, .math-display, figure, h1, h2, h3, h4, h5, h6') || el);
    let label = at && at.dataset.label;
    const src = el && preview.contains(el);
    if (!label && src) label = el.dataset.label;
    const where = Share && !opened.gh?.private && shareWhere();
    // Use the public paper and a stable LaTeX label if there is one. A local or
    // private document gets a readable citation and a jump inside this viewer.
    const goto = label ? '\\label{' + label + '}' : (src && name && /^(Theorem|Lemma|Proposition|Corollary|Definition|Equation|Figure)\s/.test(name) ? name : '');
    return { id, title, text, kind, memo, citation: [paperTitle(), label || (src ? name : '')].filter(Boolean).join(' · '),
      url: where && Share.link({ ...where, goto }), open: jump };
  }

  function outlinePin(x) {
    const passage = x.kind === 'text' && margin && margin.textOf(x.id);
    const el = x.kind === 'text' ? margin?.textElOf(x.id) : x.el;
    const title = passage ? 'Passage: ' + passage.quote.replace(/\s+/g, ' ').trim().slice(0, 72) : x.name || x.key;
    const text = passage ? outlinePassage(x.id, passage.quote) : x.kind === 'notation' && x.tex ? '$' + x.tex + '$' : outlineExcerpt(el?.closest('.math-display') || el);
    const jump = passage && passage.placed ? () => { closeOutlineDrawer(); margin.goTo(x.id); } :
      el && preview.contains(el) ? () => { closeOutlineDrawer(); jumpTo(el.closest('.math-display') || el); } : null;
    return outlineSource('pin:' + x.key, title, text, el, jump, 'pin', insight.pinNote(x.key), passage ? '' : x.name);
  }

  function closeOutlineDrawer() {
    if (narrow.matches) { tocWanted = false; showToc(); }
  }

  function outlineSetItems(name) {
    return insight ? insight.setItems(name).map(outlinePin) : [];
  }

  function outlineSources() {
    if (!insight) return [];
    const pins = new Map(insight.pinnedList().map((x) => [x.key, outlinePin(x)]));
    for (const t of margin?.pinnedTexts() || []) pins.set('text:' + t.id, outlinePin({ key: 'text:' + t.id, kind: 'text', id: t.id }));
    for (const set of insight.pinSets()) for (const x of outlineSetItems(set.name)) if (!pins.has(x.id.slice(4))) pins.set(x.id.slice(4), x);
    const notes = (margin?.notes() || []).filter((n) => typeof n.note === 'string' && n.note.trim()).map((n) => {
      const el = margin.textElOf(n.id);
      const title = n.note.replace(/\s+/g, ' ').trim().slice(0, 90);
      return outlineSource('note:' + n.id, title, n.note, el, el ? () => { closeOutlineDrawer(); margin.goTo(n.id); } : null, 'note');
    });
    return [...pins.values(), ...notes];
  }

  const outline = window.TeXglassOutline && TeXglassOutline.attach({
    document,
    paper: () => paper && { key: paper.key, title: paperTitle(), localOnly: !!opened.gh?.private },
    setItems: outlineSetItems,
    sources: outlineSources,
    paperFont: () => getComputedStyle(preview).fontFamily,
    renderMath: renderPaperMath,
    download: (content, name) => outlineDownload(content, name),
    // a reading note added from All my notes: the slide builder shows it on its slide
    afterLink: (deck, index, back) => { if (slides) slides.open(null, deck, index, back); },
  });
  function outlineDownload(content, name) {
    const url = URL.createObjectURL(new Blob([content], { type: 'text/markdown;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url; a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
  // The slide builder (src/slidebuilder.js): a panel beside the paper where the
  // outline drafts are laid out as slides. Blocks of the paper drag onto a slide
  // as text with their maths in TeX; pins and notes stay linked.
  function slideBlock(el) {
    if (!el || !preview.contains(el)) return null;
    const thm = el.closest('.theorem');
    if (thm && !el.closest('.math-display')) {
      const head = thm.querySelector('.thm-head');
      return { head: head ? head.textContent.replace(/\s+/g, ' ').replace(/\.\s*$/, '').trim() : '', text: outlineExcerpt(thm), style: 'block', wide: true };
    }
    const proof = el.closest('.proof');
    if (proof && !el.closest('.math-display') && el === proof) return { head: 'Proof', text: outlineExcerptText(proof), style: 'block', wide: true };
    if (/^H[2-4]$/.test(el.tagName)) {
      const title = el.cloneNode(true);
      title.querySelector('.secnum')?.remove();
      return { head: '', text: outlineExcerptText(title), style: 'plain' };
    }
    const text = outlineExcerptText(el);
    return text ? { head: '', text, style: 'plain', wide: text.length > 160 } : null;
  }
  function slideExcerpt(range) {
    const mathAt = (node) => (node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement)?.closest('.math[data-tex]');
    const r = range.cloneRange();
    const first = mathAt(r.startContainer), last = mathAt(r.endContainer);
    if (first) r.setStartBefore(first);
    if (last) r.setEndAfter(last);
    return outlineExcerptText(r.cloneContents());
  }
  slides = outline && window.TeXglassSlideBuilder && TeXglassSlideBuilder.attach({
    document,
    container: $('panes'),
    root: preview,
    paper: () => paper && { key: paper.key, title: paperTitle(), localOnly: !!opened.gh?.private },
    setItems: outlineSetItems,
    sources: outlineSources,
    paperFont: () => getComputedStyle(preview).fontFamily,
    renderMath: renderPaperMath,
    download: (content, name) => outlineDownload(content, name),
    block: slideBlock,
    excerpt: slideExcerpt,
  });
  // a deck saved here goes to the notes gist a moment later, like collections (when deck sync is on)
  let decksTimer = 0;
  if (slides && TeXglassOutline.store.onChange) TeXglassOutline.store.onChange(() => {
    if (!syncDecksOn()) return;
    clearTimeout(decksTimer);
    decksTimer = setTimeout(syncLibrary, 2500);
  });
  function openOutline(set, from, restore) {
    if (!outline) return;
    if (scratch) scratch.close(); // one panel beside the paper at a time
    setMenu(false);
    hidePopover();
    if (slides) {
      closeOutlineDrawer(); // on a phone the side panel covers the builder's sheet
      if (!slides.open(set, null, 0, { el: from, restore })) flashStatus('Open a paper before making slides.');
      return;
    }
    if (!outline.open(set, from, restore)) flashStatus('Open a paper before starting a slide outline.');
  }
  if (outline && $('outline-open')) {
    $('outline-open').hidden = !featureOn('authorTools');
    const launch = $('outline-open');
    launch.addEventListener('click', () => openOutline(null, moreBtn, () => {
      if (launch.hidden || launch.disabled || !moreBtn.getClientRects().length) return false;
      setMenu(true);
      launch.focus({ preventScroll: true });
      launch.scrollIntoView({ block: 'nearest' });
      return true;
    }));
  }

  // The scratch pad (src/scratchpad.js): a blank board beside the paper to work
  // things out on with a pen, with pinned results and blocks of the paper as cards
  // (maths drawn) and pasted pictures. It stays on this device, never synced.
  function scratchCardOf(el) {
    if (!el || !preview.contains(el)) return null;
    const display = el.closest('.math-display');
    if (display) {
      const num = display.querySelector('.eqn-num, .tag, .eq-num');
      return { title: num ? 'Equation ' + num.textContent.trim() : 'Formula', node: display };
    }
    const thm = el.closest('.theorem');
    if (thm) {
      const head = thm.querySelector('.thm-head');
      return { title: head ? head.textContent.replace(/\s+/g, ' ').replace(/\.\s*$/, '').trim().slice(0, 80) : 'Result', node: thm };
    }
    const proof = el.closest('.proof');
    if (proof && el === proof) return { title: 'Proof', node: proof };
    const block = el.closest('p, li, blockquote, .abstract, figure, h2, h3, h4') || el;
    const words = block.textContent.replace(/\s+/g, ' ').trim();
    return words || block.querySelector('img, svg') ? { title: words.slice(0, 50) + (words.length > 50 ? '…' : '') || 'Figure', node: block } : null;
  }
  function scratchPins() {
    if (!insight) return [];
    const out = insight.pinnedList().map((x) => ({
      key: x.key, kind: x.kind, name: x.name || x.key,
      card: () => {
        if (x.kind === 'notation' && x.tex) {
          const span = document.createElement('p');
          try { span.innerHTML = renderPaperMath(x.tex, false); } catch (e) { span.textContent = x.tex; }
          return { title: 'Notation ' + (x.code || x.name), node: span };
        }
        const c = x.el && scratchCardOf(x.kind === 'equation' ? x.el.closest('.math-display') || x.el : x.el);
        return c && { title: x.name || c.title, node: c.node };
      },
    }));
    for (const t of margin?.pinnedTexts() || []) {
      const passage = margin.textOf && margin.textOf(t.id);
      const quote = (passage ? passage.quote : '').replace(/\s+/g, ' ').trim();
      out.push({
        key: 'text:' + t.id, kind: 'text', name: 'Passage: ' + quote.slice(0, 60) + (quote.length > 60 ? '…' : ''),
        card: () => {
          const range = margin.textRangeOf && margin.textRangeOf(t.id);
          if (!range) return null;
          const mathAt = (node) => (node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement)?.closest('.katex, .math[data-tex]');
          const first = mathAt(range.startContainer), last = mathAt(range.endContainer);
          if (first) range.setStartBefore(first);
          if (last) range.setEndAfter(last);
          const p = document.createElement('p');
          p.append(range.cloneContents());
          return { title: 'Passage', node: p };
        },
      });
    }
    return out;
  }
  scratch = window.TeXglassScratch && $('scratch') ? TeXglassScratch.attach({
    document,
    container: $('panes'),
    root: preview,
    paper: () => paper && { key: paper.key, title: paperTitle() },
    pins: scratchPins,
    block: scratchCardOf,
    prepare: (box) => { fillMath(box); },
    textHtml: window.TeXglassOutline?.mathHtml
      ? (text) => TeXglassOutline.mathHtml(text, renderPaperMath, (part) => TeXglass.escapeHtml(part).replace(/\n/g, '<br>'))
      : undefined,
    onToggle: (on) => {
      $('scratch').setAttribute('aria-pressed', String(on));
      if (on && slides && slides.isOpen()) slides.close(); // one panel beside the paper at a time
      if (on) { setMenu(false); closeOutlineDrawer(); }
    },
    // the paper moved over: the text-width grips follow it
    onLayout: () => { if (textWidth) requestAnimationFrame(() => textWidth.place()); },
    // "Save as a note": the board in the margin, beside where the reader is
    // (forKey: the paper the board belongs to; another paper on screen by now: nothing is written)
    saveNote: (board, id, forKey) => {
      if (!margin?.putBoard || !paper) return { error: 'This paper cannot keep notes, so the board was not saved as one.' };
      if (forKey !== paper.key) return { error: 'Another paper opened before the board was saved, so it was not saved as a note.' };
      if (!studyOn()) return { error: 'Highlights and notes are off. Turn them on in Settings to keep the board as a note.' };
      if (!margin.canAddAt()) return { error: 'Finish the note you are writing first, then save the board again.' };
      const had = id && margin.has(id) ? margin.notes().find((a) => a.id === id) : null;
      notesStored = true;
      const got = margin.putBoard(board, { id: had ? id : null, el: readingBlock() });
      if (!got) return { error: 'There is no text on screen to put the note beside. Scroll the paper and try again.' };
      if (!notesStored) {
        // the browser's storage is full: take the change back rather than show a note a reload would lose
        if (had) margin.putBoard(had.board, { id });
        else margin.removeText(got);
        return { error: 'The browser\'s storage is full, so the board could not be kept as a note. Use Save image instead, or delete notes or saved papers you no longer need.' };
      }
      return { id: got };
    },
  }) : null;
  /** The first block of the paper at the top of the view: where a note "beside where you are reading" goes. */
  function readingBlock() {
    const view = previewPane.getBoundingClientRect();
    const top = view.top + 24;
    let cut = null; // a block running over the top of the view, if none starts in it
    for (const el of preview.querySelectorAll('p, li, .theorem, .proof, .math-display, h1, h2, h3, h4, blockquote, .abstract, figure')) {
      const r = el.getBoundingClientRect();
      if (!r.height || r.bottom <= top || !el.textContent.trim()) continue;
      if (r.top >= top - 8) return r.top < view.bottom ? el : cut || el;
      if (!cut || cut.contains(el)) cut = el;
    }
    return cut;
  }
  if (scratch) $('scratch').addEventListener('click', () => scratch.toggle());
  else if ($('scratch')) $('scratch').hidden = true;

  // The pin in the toolbar: how many things are pinned, and a list of them all
  // (results and equations on the map, rows in the Notation tab) to jump to.
  pinsButton = window.TeXglassPins && insight && $('pins')
    ? TeXglassPins.attach({
      button: $('pins'),
      hideWhenEmpty: () => !featureOn('pins'),
      onSome: pinsCount,
      buttonName: () => narrow.matches ? 'Pins' : 'Pinned',
      insight,
      margin,
      outlineSet: outline ? openOutline : undefined,
      root: preview,
      toc: tocList,
      jump: jumpTo,
      study: studyActions, scope: () => paper?.key || opened,
      showPinned: picker ? () => picker.show() : undefined,
      readSet: picker ? (name) => TeXglassPins.readSet(picker, insight, margin, name) : undefined,
      pinMore: picker ? () => picker.start() : undefined,
      view: picker && window.TeXglassPins.viewOf ? () => TeXglassPins.viewOf(picker) : undefined,
      viewAct: picker && window.TeXglassPins.viewAct ? (a, el) => TeXglassPins.viewAct(picker, a, el) : undefined,
      onOpen: () => { setMenu(false); hidePopover(); },
      // the pin opens the side panel's Pins tab (the list under the pin only when the panel cannot show)
      openTab: TeXglassPins.tabOpener ? TeXglassPins.tabOpener({
        get side() { return sideView; },
        shown: () => !tocPane.hidden,
        setShown: (on) => {
          if (on && tocToggle.hidden) return false;
          setMenu(false);
          tocWanted = on;
          showToc();
          spyToc();
          return !tocPane.hidden === on;
        },
      }) : undefined,
    })
    : null;
  if (!pinsButton && $('pins')) $('pins').hidden = true;
  // A result cited in a proof previews as its hypotheses and conclusion; the
  // reader's ticks are kept with their notes (and sync with them).
  const hypTicks = new Map(); // ticks while no paper is open to keep them with
  hypotheses = window.TeXglassHypotheses
    ? window.TeXglassHypotheses.attach({
      root: preview,
      isChecked: (id) => (paper && NotesSync ? NotesSync.checks(paper.record).has(id) : !!hypTicks.get(id)),
      setChecked: (id, on, info) => {
        if (!paper || !NotesSync) { hypTicks.set(id, on); return; }
        paper.record = Object.assign(NotesSync.setCheck(paper.record, id, on, info), { paper: paper.key });
        writeNotes(paper.key, paper.record);
        queueNotePush(paper);
      },
      prefs: store,
      onChange: () => { if (popoverLink && !popover.hidden) placePopover(popoverLink, popover.firstElementChild); },
    })
    : null;

  // The side panel's tabs (Contents, Map, Notation) and its draggable divider.
  if (window.TeXglassInsight) {
    sideView = TeXglassInsight.sidePanel({
      pane: tocPane,
      head: tocPane.querySelector('.toc-pane-head'),
      list: tocList,
      insight,
      store,
      onJump: () => { if (narrow.matches) { tocWanted = false; showToc(); } },
      // Back after "Read result" on the Map tab: the panel opens again
      onReturn: () => { if (tocPane.hidden && !tocToggle.hidden) { tocWanted = true; showToc(); } },
      onTab: (tab) => { if (tab === 'toc') spyToc(); },
      // the Pins tab: the pin sets on top, the pin list under them (src/pins.js)
      pinsTab: window.TeXglassPins && insight ? (body) => (pinsPanel = TeXglassPins.panel({
        body, insight, margin, jump: jumpTo, study: studyActions, scope: () => paper?.key || opened,
        reopen: () => {
          if (tocToggle.hidden) return false;
          tocWanted = true;
          showToc();
          sideView.show('pins');
          return !tocPane.hidden;
        },
        outlineSet: outline ? openOutline : undefined,
        showPinned: picker ? () => picker.show() : undefined,
        readSet: picker ? (name) => TeXglassPins.readSet(picker, insight, margin, name) : undefined,
        // while What does this use? (or a shared view) is on, the tab shows what it shows
        view: picker && TeXglassPins.viewOf ? () => TeXglassPins.viewOf(picker) : undefined,
        viewAct: picker && TeXglassPins.viewAct ? (a, el) => TeXglassPins.viewAct(picker, a, el) : undefined,
        pinMore: picker ? () => picker.start() : undefined,
        onJump: () => { if (narrow.matches) { tocWanted = false; showToc(); } },
        // pins gathered from several papers
        collections: Collections ? {
          read: readCollections, write: (l) => writeCollections(l), here: collectionHere,
          saved: (k) => libraryHere.has(k), open: (it) => openCollected(it),
          library: Library && NotesSync && libraryDialog ? () => showLibrary('sets') : undefined,
        } : undefined,
      })) : undefined,
    });
  }
  // Reading progress: markers by the results, progress in Contents, colours on the map.
  progress = window.TeXglassProgress && NotesSync
    ? TeXglassProgress.attach({
      root: preview,
      pane: tocPane,
      list: tocList,
      insight,
      enabled: false, // until a paper is open (updateProgress)
      jump: (el) => { jumpTo(el); if (narrow.matches) { tocWanted = false; showToc(); } },
      onChange: progressChanged,
    })
    : null;
  updateProgress();
  if (progress) progress.refresh();

  // --- stepping through a proof -----------------------------------------------------
  // "Step through" by each proof (src/steps.js): one piece at a time, nested parts
  // folding once passed. Esc closes a preview before it stops the stepping.
  steps = window.TeXglassSteps
    ? TeXglassSteps.attach({
      root: preview,
      enabled: featureOn('proofSteps') && mode !== 'edit',
      reveal,
      previewOpen: () => !popover.hidden,
      dismissPreview: hidePopover,
    })
    : null;
  // --- live parameters ---------------------------------------------------------------
  // Sliders for the parameters a paper declares with \tgparam (src/params.js): each
  // formula or picture that uses one is drawn again, with the paper's own macros.
  params = window.TeXglassParams
    ? TeXglassParams.attach({
      root: preview,
      render: (piece, values) => Promise.resolve(TeXglass.renderLive(latexOf(renderedDoc || doc), piece, values)),
    })
    : null;

  // --- settings: switching reading aids on or off ---------------------------------

  /** Bring the page in line with the settings. */
  function applyFeatures() {
    if (copier) copier.setEnabled(mode !== 'edit' && featureOn('copyMath'));
    if (insight) {
      insight.setHover(featureOn('notationHover'));
      if (Features) insight.setFeatures(Features.insightParts(features));
    }
    if (sideView && sideView.setTabs && Features) sideView.setTabs({ ...Features.sideTabs(features), pins: pinsShown() });
    if (pinsButton) pinsButton.refresh();
    // Slides… and the AI prompt for authors, in the … menu
    const authoring = featureOn('authorTools');
    if ($('outline-open')) $('outline-open').hidden = !(outline && authoring);
    if ($('ai-prompt')) $('ai-prompt').hidden = !authoring;
    updateStudy();
    updateProgress();
    if (steps) steps.setEnabled(featureOn('proofSteps') && mode !== 'edit');
    if (assistant) assistant.setEnabled(featureOn('assistant'));
    // on at load: the link asks before it connects; switched on in Settings (a click): at once
    if (mcpLink) { mcpLink.setEnabled(featureOn('aiApps'), featuresApplied); featuresApplied = true; }
    if (typeof setHandwritten === 'function' && (rootEl.dataset.look === 'notes') !== featureOn('handwriting')) setHandwritten(featureOn('handwriting'), false);
    if (popoverLink && !popover.hidden && Features && !featureOn(Features.previewKind(popoverLink))) hidePopover();
    if (settingsPanel && settingsPanel.isOpen()) settingsPanel.refresh();
  }
  // Pins: switched on, or something in this paper is pinned (then they show up anyway)
  function pinsShown() { return featureOn('pins') || somePinned; }
  function pinsCount(some) {
    if (some === somePinned) return;
    somePinned = some;
    if (sideView && sideView.setTabs && Features && !featureOn('pins')) sideView.setTabs({ pins: pinsShown() });
  }
  function setFeature(id, on) {
    if (!Features) return;
    Features.write(store, id, on);
    features = readFeatures();
    applyFeatures();
    // In my own handwriting: the font maker's Use… box, same key (texglass:hand-font); other tabs follow
    if (id === 'handFont' && window.TeXglassHandFont) { TeXglassHandFont.useStored(document); TeXglassHandFont.announce(window); }
  }
  /**
   * "About TeXglass" at the foot of Settings: the version, and links to the
   * source code on GitHub, the guide, the license and the support page. On a
   * phone this is the way to reach the repository.
   */
  function aboutSection() {
    const REPO = 'https://github.com/klepo0/TeXglass';
    const f = document.createElement('fieldset');
    f.className = 'features-about';
    f.innerHTML = '<legend>About TeXglass</legend>' +
      '<p class="about-intro">TeXglass draws LaTeX papers as readable pages, with reading aids for mathematics. <span class="about-version"></span></p>' +
      '<ul class="about-links">' +
      `<li><a id="about-repo" href="${REPO}" target="_blank" rel="noopener">Source code on GitHub</a></li>` +
      `<li><a href="${REPO}/blob/main/docs/GUIDE.md" target="_blank" rel="noopener">User guide</a></li>` +
      `<li><a href="${REPO}/issues" target="_blank" rel="noopener">Report a problem or ask for a feature</a></li>` +
      `<li><a href="${REPO}/blob/main/LICENSE" target="_blank" rel="noopener">License</a> (PolyForm Noncommercial 1.0.0)</li>` +
      '<li><a href="https://buymeacoffee.com/texglass" target="_blank" rel="noopener">Support TeXglass ☕</a></li>' +
      '</ul>';
    const version = f.querySelector('.about-version');
    const show = (v) => { if (v) version.textContent = `Version ${v}.`; };
    try {
      // the browser extension knows its own version
      const rt = (typeof chrome !== 'undefined' && chrome.runtime) || (typeof browser !== 'undefined' && browser.runtime);
      if (rt && rt.getManifest) return show(rt.getManifest().version), f;
    } catch { /* not an extension page */ }
    // the web viewer: the last released version, from the site itself
    if (/^https?:$/.test(location.protocol)) {
      fetch('vscode/package.json').then((r) => (r.ok ? r.json() : null)).then((j) => show(j && j.version)).catch(() => {});
    }
    return f;
  }
  /**
   * "Sign-ins and keys" in Settings: every account TeXglass can reach from this
   * browser, in one place, each with its state and the buttons to sign in or out.
   *   - notes sync: the GitHub token that may use gists (the sync dialog);
   *   - private GitHub repositories: the fine-grained token of Open → Browse my
   *     GitHub repositories, for this tab or remembered on this device;
   *   - the AI assistant: an API key per provider, for this session or remembered.
   * Signing in still happens in each feature's own form (they explain what the
   * token may do); this section opens it. "Sign out of everything" forgets all
   * of them on this device; notes, bookmarks and papers stay.
   */
  function accountsSection() {
    const f = document.createElement('fieldset');
    f.className = 'features-accounts';
    f.id = 'settings-accounts';
    f.innerHTML = '<legend>Sign-ins and keys</legend>' +
      '<p class="accounts-intro">TeXglass has no account of its own. These are the tokens and keys you gave it, kept in this browser only.</p>' +
      '<ul class="accounts-list">' +
      '<li data-account="sync"><span class="account-text"><span class="account-name">Notes sync</span><span class="account-state"></span></span>' +
      '<span class="account-actions"><button type="button" data-act="open"></button><button type="button" data-act="out">Sign out</button></span></li>' +
      '<li data-account="github"><span class="account-text"><span class="account-name">Private GitHub repositories</span><span class="account-state"></span></span>' +
      '<span class="account-actions"><button type="button" data-act="open"></button><button type="button" data-act="out">Disconnect</button></span></li>' +
      '<li data-account="ai"><span class="account-text"><span class="account-name">AI assistant</span><span class="account-state"></span></span>' +
      '<span class="account-actions"><button type="button" data-act="open">Set up…</button><button type="button" data-act="out">Forget keys</button></span></li>' +
      '</ul>' +
      '<div class="accounts-foot"><button type="button" class="accounts-all">Sign out of everything…</button></div>' +
      '<div class="accounts-confirm" role="group" aria-labelledby="accounts-confirm-title" hidden>' +
      '<p class="accounts-confirm-title" id="accounts-confirm-title">Sign out of everything on this device?</p>' +
      '<p class="accounts-confirm-about">TeXglass forgets every token and key above. Your notes, bookmarks and saved papers stay in this browser, and nothing is deleted on GitHub or at your AI provider.</p>' +
      '<div class="accounts-confirm-actions"><button type="button" class="accounts-cancel">Cancel</button><button type="button" class="accounts-go danger">Sign out of everything</button></div></div>' +
      '<p class="accounts-done" role="status" aria-live="polite"></p>';
    const row = (id) => f.querySelector(`[data-account="${id}"]`);
    const say = (text) => { f.querySelector('.accounts-done').textContent = text; };
    const fullDate = (d) => d.toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
    const has = {
      sync: () => !!(NotesSync && margin && $('notes-sync')),
      github: () => !!window.TeXglassGitHub && !!$('arxiv-my-github'),
      ai: () => !!assistant,
    };
    const signedIn = {
      sync: () => has.sync() && !!store.get('texglass:gist-token'),
      github: () => has.github() && !!githubSession,
      ai: () => has.ai() && assistant.keys().length > 0,
    };
    function render() {
      for (const id of Object.keys(has)) {
        const li = row(id);
        li.hidden = !has[id]();
        if (li.hidden) continue;
        const on = signedIn[id]();
        li.classList.toggle('account-on', on);
        li.querySelector('[data-act="out"]').hidden = !on;
        let state = '', open = '';
        if (id === 'sync') {
          state = on ? 'GitHub Gist · ' + (syncStateLine() || 'signed in') : 'Not signed in. Keeps your highlights, notes and bookmarks in step on your devices.';
          open = on ? 'Manage…' : 'Sign in…';
        } else if (id === 'github') {
          state = !on ? 'Not connected. Opens papers from your private repositories.'
            : githubSavedAt ? 'Connected · remembered on this device until ' + fullDate(githubRememberUntil(githubSavedAt))
            : 'Connected for this tab';
          open = on ? 'Browse…' : 'Connect…';
        } else {
          const keys = assistant.keys();
          const st = assistant.status();
          state = keys.length
            ? keys.map((k) => k.label.replace(/ \(.*\)$/, '') + (k.remembered ? ' key, remembered on this device' : ' key, for this session')).join(' · ')
            : st.ready ? st.label + ', no key needed' : 'No key. Ask questions about the paper with your own AI account.';
          if (!st.enabled) state += ' · switched off above';
          li.querySelector('[data-act="open"]').hidden = !st.enabled;
          li.querySelector('[data-act="out"]').textContent = keys.length > 1 ? 'Forget keys' : 'Forget key';
          open = 'Set up…';
        }
        li.querySelector('.account-state').textContent = state;
        li.querySelector('[data-act="open"]').textContent = open;
      }
      const any = Object.keys(has).some((id) => signedIn[id]());
      f.querySelector('.accounts-all').disabled = !any;
      f.querySelector('.accounts-all').title = any ? '' : 'Nothing to sign out of';
    }
    // leave Settings for the feature's own form
    const leave = (then) => { settingsPanel.close(); setTimeout(then, 0); };
    const open = {
      sync: () => leave(showSyncDialog),
      github: () => leave(() => $('arxiv-my-github').click()),
      ai: () => leave(() => assistant.openSetup()),
    };
    const out = {
      sync: () => signOutOfSync({ quiet: true }),
      github: () => disconnectGitHub('Disconnected from GitHub.', false, { everything: true }),
      ai: () => assistant.forgetKeys(),
    };
    const done = { sync: 'Signed out of notes sync. Your notes stay in this browser.', github: 'Disconnected from GitHub; the remembered token is forgotten.', ai: 'AI keys forgotten on this device.' };
    f.addEventListener('click', (e) => {
      const btn = e.target.closest('button');
      if (!btn) return;
      const id = btn.closest('[data-account]')?.dataset.account;
      if (btn.dataset.act === 'open') return open[id]();
      if (btn.dataset.act === 'out') { out[id](); render(); say(done[id]); btn.closest('li').querySelector('[data-act="open"]').focus(); return; }
      const confirm = f.querySelector('.accounts-confirm');
      if (btn.classList.contains('accounts-all')) { confirm.hidden = false; say(''); f.querySelector('.accounts-cancel').focus(); return; }
      if (btn.classList.contains('accounts-cancel')) { confirm.hidden = true; f.querySelector('.accounts-all').focus(); return; }
      if (btn.classList.contains('accounts-go')) {
        for (const id of Object.keys(has)) if (signedIn[id]()) out[id]();
        confirm.hidden = true;
        render();
        say('Signed out of everything on this device. Your notes, bookmarks and saved papers stay.');
        f.querySelector('.accounts-all').focus();
      }
    });
    return {
      element: f,
      /** Redraw the rows (Settings opening, a sign-in changed in another tab). */
      refresh() { f.querySelector('.accounts-confirm').hidden = true; say(''); render(); },
      render,
      /** Bring the section into view and focus its first button. */
      show() {
        f.scrollIntoView({ block: 'start' });
        f.querySelector('.accounts-list > li:not([hidden]) button:not([hidden])')?.focus({ preventScroll: true });
      },
    };
  }
  // Contrast (src/contrast.js): one step for every theme and look, kept in this browser.
  const Contrast = window.TeXglassContrast || null;
  const contrast = Contrast ? Contrast.attach({ doc: document, level: Contrast.read(store) }) : null;
  const settingsPanel = Features ? Features.panel({
    get: () => features,
    saved: savedFeatures,
    notice: () => (touring && storedBase()
      ? 'The tour paper shows every reading aid you have not switched off, for now. Below are your own settings, used on every other paper.'
      : ''),
    presets: true,
    // a switch (the AI assistant), or Turn everything back on, changes what its accounts row offers
    set: (id, on) => { setFeature(id, on); accounts?.render(); },
    contrast: contrast ? {
      levels: Contrast.LEVELS,
      get: () => contrast.get(),
      set: (id) => { contrast.set(id); Contrast.write(store, id); },
    } : null,
    notes: NotesSync && margin ? {
      canClearPaper: () => !!paper,
      summary: notesSummary,
      clear: (scope, parts) => (scope === 'paper' ? clearPaperNotes(parts) : clearAllNotes(parts)),
    } : null,
    footer: window.TeXglassCoach ? (() => {
      const p = document.createElement('p');
      p.className = 'features-extra';
      p.innerHTML = 'New here, or lost a button? <button type="button" class="link-button">Show me around</button>';
      p.querySelector('button').addEventListener('click', () => { settingsPanel.close(); startCoach(); });
      return p;
    })() : null,
  }) : null;
  // Sign-ins and keys, then About TeXglass, last in the list so that they scroll with it on a phone
  const accounts = settingsPanel ? accountsSection() : null;
  if (settingsPanel) {
    // Sign-ins and keys go with Notes and sync, before Advanced
    const list = settingsPanel.element.querySelector('.features-list');
    const advanced = list.querySelector('.features-advanced');
    if (advanced) advanced.before(accounts.element);
    else list.append(accounts.element);
    list.append(aboutSection());
  }
  if ($('settings')) {
    if (settingsPanel) $('settings').addEventListener('click', () => openSettings());
    else $('settings').hidden = true;
  }
  // On a phone, Settings fills the screen, so the phone's Back (button or swipe)
  // closes it: opening it adds a history entry, and going back closes it.
  function openSettings({ section } = {}) {
    accounts?.refresh();
    // the font maker's Use… box writes the same key as In my own handwriting
    if (Features) features = readFeatures();
    settingsPanel.open();
    if (section === 'accounts') accounts?.show();
    if ((narrow.matches || coarse.matches) && !(history.state && history.state.tgSettings)) {
      try { history.pushState({ ...(history.state || {}), tgSettings: true }, ''); } catch { /* sandboxed */ }
    }
  }
  if (settingsPanel) {
    // a Back arrow before the title, as in a phone app (shown on narrow screens)
    const back = document.createElement('button');
    back.type = 'button';
    back.className = 'features-back';
    back.setAttribute('aria-label', 'Back');
    back.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    back.addEventListener('click', () => settingsPanel.close());
    settingsPanel.element.querySelector('.features-head').prepend(back);
    settingsPanel.element.addEventListener('close', () => {
      if (history.state && history.state.tgSettings) history.back(); // closed with its own buttons: drop the entry
      if (narrow.matches && !document.querySelector('.tg-coach-card')) moreBtn.focus({ preventScroll: true });
    });
    window.addEventListener('popstate', () => { if (settingsPanel.isOpen()) settingsPanel.close(); });
  }
  // Settings changed in another tab of this browser.
  window.addEventListener('storage', (e) => {
    const key = storageKey(e.key);
    if (contrast && key === Contrast.KEY) {
      contrast.set(Contrast.read(store));
      if (settingsPanel && settingsPanel.isOpen()) settingsPanel.refresh();
      return;
    }
    if (!Features || !key || !Features.LIST.some((f) => Features.keyOf(f) === key)) return;
    features = readFeatures();
    applyFeatures();
  });

  // --- the first-run tour (src/coach.js) ------------------------------------------
  // A few cards that point at the main controls, once, the first time the viewer
  // opens; again from Settings or "Show me around" in the … menu. On a phone the
  // controls that moved into the … menu are pointed at there.
  const Coach = window.TeXglassCoach || null;
  const shownEl = (el) => (el && !el.hidden && el.offsetParent !== null ? el : null);
  // a toolbar button, or "…" when a narrow window moved it into the menu
  const orMore = (id) => (narrow.matches && $(id) && $(id).closest('#more-menu') ? $('more') : shownEl($(id)));
  /** The side panel's tabs, as the tour names them: only those switched on. */
  function sidePanelWords() {
    const parts = ['<b>Contents</b>'];
    if (featureOn('dependencyMap')) parts.push('the <b>Map</b> of which result uses which');
    if (pinsShown()) parts.push('your <b>Pins</b>');
    if (featureOn('notationIndex')) parts.push('the <b>Notation</b> index: where each symbol is defined');
    if (parts.length === 1) return 'The <b>Contents</b> of the paper. Switch on the map, pins and the notation index in Settings, and they appear here as tabs.';
    return parts.slice(0, -1).join(', ') + ' and ' + parts[parts.length - 1] + '.';
  }
  /** The buttons by each result and proof, as the tour names them. */
  function byResult() {
    const bits = [];
    if (featureOn('usesButtons')) bits.push('By each result: a pin and <b>What does this use?</b>');
    if (featureOn('proofSteps')) bits.push((bits.length ? 'by' : 'By') + ' each proof, <b>Step through</b>');
    return bits.length ? bits.join('; ') + '.' : '';
  }
  function coachSteps() {
    const phone = narrow.matches;
    const touch = coarse.matches;
    const rest = touch ? 'Tap' : 'Rest on';
    const key = (k) => (touch ? '' : ` (<kbd>${k}</kbd>)`);
    let tocOpened = false;
    return [
      { target: () => orMore('open'), title: 'Open a paper',
        body: `<p>${phone ? 'Tap <b>Open</b> in the toolbar. ' : ''}Search arXiv by words or an id, paste a GitHub link, or open a <code>.tex</code> file from this computer${key('Ctrl+K')}.</p>` },
      { title: 'The side panel',
        target: () => (phone ? (tocWanted ? tocPane : null) : (shownEl(tocPane) || orMore('toc-toggle'))),
        before: () => { if (phone && !tocWanted && !tocToggle.hidden) { tocWanted = true; tocOpened = true; showToc(); } },
        after: () => { if (tocOpened) { tocOpened = false; tocWanted = false; showToc(); } },
        body: '<p>' + sidePanelWords() + (phone ? ' Tap <b>Contents</b> in the toolbar, or swipe in from the edge.' : '') + '</p>' },
      { target: () => shownEl($('find')), title: phone ? 'Find' : 'Navigate',
        body: `<p>Search the text${key('Ctrl+F')}, go to “Theorem 2.1”${key('Ctrl+G')}, or ask the <b>Uses</b> tab for “Lemma 2 but not Assumption A”.</p>` },
      { title: 'Reading the paper', hot: true,
        target: () => preview.querySelector('.theorem'),
        body: `<p>${rest} a reference to preview it, or a formula to see where its symbols are defined. ` +
          byResult() + '</p>' +
          `<p>Select text to highlight it or write a note in the margin${phone ? ' (swipe in from the right to see your notes)' : ''}.</p>` },
      { target: () => shownEl($('pins')), title: 'Pinned',
        body: `<p>Pin results, equations and symbols${key('P')} and they gather here. <b>Read pinned items</b> hides the rest of the paper; “What does this use?” opens there too.</p>` },
      { target: () => orMore('share') || orMore('bookmark'), title: 'Share, save, go back',
        body: '<p><b>Share</b> a link that opens this paper at the section you are reading. <b>Add to library</b> keeps it in My library, with tags and, if you like, a copy on this device for offline reading. ' +
          `After a jump, <b>Back</b>${key('Alt+←')} returns you to where you were.</p>` },
      { target: () => orMore('settings') || shownEl($('more')), title: 'Settings and “…”',
        body: '<p>Pick a preset in <b>Settings</b>: <b>Reader</b> keeps the screen calm; <b>Student</b> and <b>Author</b> bring out the map, notation, pins and more. Or switch reading aids on and off one by one. ' +
          'Export, print and your notes are in the <b>…</b> menu, and so is this tour: <b>Show me around</b>.</p>' },
    ];
  }
  function startCoach() {
    if (!Coach) return null;
    setMenu(false);
    store.set('texglass:coach', 'seen');
    const onTour = touring;
    return Coach.start({
      steps: coachSteps(),
      finish: onTour ? null : { label: 'Try it on a paper', action: () => { loadTour(); } },
    });
  }
  // … → Sign-ins and keys…: Settings, at the section that lists every sign-in
  if ($('accounts-open')) {
    if (settingsPanel) $('accounts-open').addEventListener('click', () => openSettings({ section: 'accounts' }));
    else $('accounts-open').hidden = true;
  }
  if ($('coach-open')) {
    if (Coach) $('coach-open').addEventListener('click', () => startCoach());
    else $('coach-open').hidden = true;
  }
  // once, after the first document is on screen; ?coach shows it again. Not in
  // automated browsers (the tests), nor over a dialog the address asked for.
  function maybeCoach() {
    const asked = new URLSearchParams(location.search).has('coach');
    if (!Coach || (!asked && (store.get('texglass:coach') || navigator.webdriver))) return;
    setTimeout(() => {
      if (document.querySelector('dialog[open]') || Coach.running()) return;
      startCoach();
    }, 700);
  }

  // --- light and dark theme ------------------------------------------------------

  const rootEl = document.documentElement;
  const darkQuery = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  const themeButton = $('theme-toggle');
  const isDark = () => (rootEl.dataset.theme ? rootEl.dataset.theme === 'dark' : !!(darkQuery && darkQuery.matches));

  function updateThemeButton() {
    const dark = isDark();
    document.body.classList.toggle('theme-dark', dark);
    themeButton.setAttribute('aria-label', dark ? 'Switch to light theme' : 'Switch to dark theme');
    themeButton.title = dark ? 'Switch to light theme' : 'Switch to dark theme';
    themeButton.querySelector('.tb-label').textContent = dark ? 'Light theme' : 'Dark theme';
  }

  themeButton.addEventListener('click', () => {
    const next = isDark() ? 'light' : 'dark';
    rootEl.dataset.theme = next;
    store.set('texglass:theme', next);
    updateThemeButton();
  });
  {
    const saved = store.get('texglass:theme');
    if (saved === 'light' || saved === 'dark') rootEl.dataset.theme = saved;
    if (darkQuery && darkQuery.addEventListener) darkQuery.addEventListener('change', updateThemeButton);
    // The page's host may also change the theme attribute.
    new MutationObserver(updateThemeButton).observe(rootEl, { attributes: true, attributeFilter: ['data-theme'] });
    updateThemeButton();
  }

  // --- handwritten notes look ---------------------------------------------------

  // Notes on squared paper, or chalk on a board in the dark theme (vscode/media/notes.css,
  // shared with the VS Code extension).
  const handButton = $('hand-toggle');
  function setHandwritten(on, save) {
    if (on) rootEl.dataset.look = 'notes';
    else delete rootEl.dataset.look;
    handButton.setAttribute('aria-pressed', String(on));
    const label = on ? 'Show as a typeset page' : 'Show as handwritten notes';
    handButton.setAttribute('aria-label', label);
    handButton.title = on ? label : 'Show as handwritten notes (chalk on a board in the dark theme)';
    if (save) {
      store.set('texglass:look', on ? 'notes' : 'standard');
      if (Features) features = readFeatures();
      if (settingsPanel && settingsPanel.isOpen()) settingsPanel.refresh();
    }
  }
  handButton.addEventListener('click', () => setHandwritten(rootEl.dataset.look !== 'notes', true));
  setHandwritten(store.get('texglass:look') === 'notes', false);
  // The reader's own handwriting font (src/handfont.js, made in the font maker, … → Your handwriting),
  // when chosen, writes the handwritten look in place of Kalam (data-hand="mine").
  if (window.TeXglassHandFont) {
    // … → Your handwriting: the font maker, or straight to its file picker (still inside the tap)
    if ($('more-handfont')) {
      $('more-handfont').hidden = false;
      const openMaker = (pickFile) => {
        setMenu(false);
        moreBtn.focus({ preventScroll: true }); // where the focus goes back when the maker closes
        TeXglassHandFont.open({ document, pickFile });
      };
      $('hand-font-open').addEventListener('click', () => openMaker(false));
      $('hand-font-file').addEventListener('click', () => openMaker(true));
    }
    TeXglassHandFont.useStored(document);
    TeXglassHandFont.listen(document);
    // writing from the font maker goes to the notes gist a moment after it closes (when font sync is on)
    let handTimer = 0;
    TeXglassHandFont.connectSync({
      on: syncHandFontOn,
      changed: () => { if (!syncHandFontOn()) return; clearTimeout(handTimer); handTimer = setTimeout(syncLibrary, 2500); },
    });
  }

  // --- the AI assistant ------------------------------------------------------------
  // A chat with the reader's own AI account (src/assistant.js) that reads the
  // paper and acts in TeXglass through src/agent-tools.js. Settings hides it.
  if (window.TeXglassAssistant && window.TeXglassAgentTools) {
    const outlinePaper = () => paper && { key: paper.key, title: paperTitle(), localOnly: !!opened.gh?.private };
    const Outline = window.TeXglassOutline;
    const session = {
      get(k) { try { return sessionStorage.getItem(k); } catch (e) { return null; } },
      set(k, v) { try { sessionStorage.setItem(k, v); } catch (e) { /* storage unavailable */ } },
      remove(k) { try { sessionStorage.removeItem(k); } catch (e) { /* storage unavailable */ } },
    };
    const writeDecks = (change, edit) => {
      const p = outlinePaper();
      if (!p || !Outline) throw new Error('Open a paper first.');
      const list = edit(Outline.store.read(window, p).slice());
      if (!Outline.store.write(window, p, list, null, change)) throw new Error('The browser’s storage is full; the deck could not be kept.');
      if (slides) slides.reload([p.key]);
    };
    const tools = TeXglassAgentTools.make({
      root: preview,
      find: window.TeXglassFind || null,
      paper: () => (paper ? { key: paper.key, title: paperTitle() } : null),
      toc: () => lastToc.map((t) => ({ id: t.id, num: String(t.num || '').replace(/<[^>]*>/g, ''), title: String(t.title || t.text || '').replace(/<[^>]*>/g, ''), level: t.level })),
      textOf: (el) => outlineExcerptText(el),
      // the LaTeX source shown, for read_source
      source: () => doc,
      jumpTo: (el) => jumpTo(el),
      view: () => {
        // the selection, only when it is in the paper (not in a note being written)
        const range = window.getSelection()?.rangeCount ? window.getSelection().getRangeAt(0) : null;
        const sel = range && preview.contains(range.commonAncestorContainer) ? String(range).trim() : '';
        return { el: readingBlock(), section: sectionHere(), selection: sel.length > 4000 ? sel.slice(0, 4000) + '…' : sel };
      },
      margin: () => (margin && featureOn('notes') ? margin : null),
      insight: () => insight,
      slides: slides && Outline ? {
        decks: () => { const p = outlinePaper(); return p ? Outline.store.read(window, p) : []; },
        save: (deck) => writeDecks({ save: [deck.id] }, (list) => {
          const i = list.findIndex((d) => d.id === deck.id);
          if (i >= 0) list[i] = deck; else list.push(deck);
          return list;
        }),
        remove: (id) => writeDecks({ remove: [id] }, (list) => list.filter((d) => d.id !== id)),
        // grow: boxes an AI tool rewrote; the promise is kept once they are refitted (or soon, in a hidden tab)
        open: (id, index, grow) => {
          if (scratch) scratch.close();
          slides.open(null, id, index || 0, null, grow);
          if (!grow || !grow.length) return undefined;
          return new Promise((done) => {
            setTimeout(done, 500);
            requestAnimationFrame(() => requestAnimationFrame(done));
          });
        },
        sources: () => outlineSources(),
        markdown: (id, speaker) => slides.markdown(id, speaker),
        download: (id, speaker) => slides.download(id, speaker),
        print: (id) => { if (scratch) scratch.close(); return slides.print(id); },
        freeSpot: (boxes, w, h) => TeXglassSlideBuilder.freeSpot(boxes, w, h),
        // a deck's boxes as the slide builder draws them (slides made elsewhere get theirs now)
        layout: (deck) => {
          const found = new Map(outlineSources().map((x) => [x.id, x]));
          for (const s of deck.slides) TeXglassSlideBuilder.layout(s, (id) => found.get(id));
          return deck;
        },
      } : null,
      settings: {
        list: () => (Features ? Features.LIST.filter((f) => f.id !== 'assistant' && f.id !== 'aiApps').map((f) => ({ id: f.id, label: f.label, on: featureOn(f.id), about: f.hint })) : []),
        set: (id, on) => setFeature(id, on),
      },
      theme: {
        get: () => (isDark() ? 'dark' : 'light'),
        set: (v) => { rootEl.dataset.theme = v; store.set('texglass:theme', v); updateThemeButton(); },
      },
      // done once the new paper is drawn, so the next tool reads it (not an empty preview)
      openArxiv: async (id) => { const ok = await importArxiv(id); if (ok) await renderIdle(); return ok; },
      // LaTeX an AI app sent (open_tex): its text, or a folder's files read by `texglass mcp`
      openTex: async (o) => {
        if (dirty) throw new Error('The open document has edits that are not saved; ask the reader to save them (or open the LaTeX themselves) first.');
        fileHandle = null;
        if (o.files) {
          const raw = {};
          for (const [p, b64] of Object.entries(o.files)) raw[p] = Uint8Array.from(atob(String(b64)), (c) => c.charCodeAt(0));
          const paths = Object.keys(raw);
          if (paths.length === 1 || !Local || /\.tmd$/i.test(o.main || '')) {
            const main = raw[o.main] ? o.main : paths[0];
            if (!main) throw new Error('No LaTeX came with the request.');
            // UTF-8, else Latin-1 (as for files from arXiv), so an older file's accents survive
            const utf8 = new TextDecoder().decode(raw[main]);
            load(utf8.includes('\uFFFD') ? new TextDecoder('latin1').decode(raw[main]) : utf8, o.name || main.split('/').pop());
          } else {
            const opened = Local.fromFolder(raw, { main: o.main });
            load(opened.source, opened.name, opened.images);
          }
        } else {
          load(String(o.text || ''), o.name || 'untitled.tex');
        }
        await renderIdle();
        return paperTitle();
      },
    });
    let revOf = null, rev = '';
    /** A short fingerprint of the source shown (FNV-1a and the length), worked out again only when it changed. */
    const sourceRev = () => {
      if (revOf !== doc) {
        let h = 0x811c9dc5;
        for (let i = 0; i < doc.length; i++) h = Math.imul(h ^ doc.charCodeAt(i), 0x01000193);
        revOf = doc;
        rev = (h >>> 0).toString(36) + ':' + doc.length;
      }
      return rev;
    };
    assistant = TeXglassAssistant.attach({
      document,
      // its side panel docks into the row beside the paper (and the Contents side panel)
      dock: $('panes'),
      reader: previewPane,
      sourceRoot: preview,
      currentBlock: readingBlock,
      noteAvailable: () => !!margin && featureOn('notes'),
      noteSource: (el) => {
        const label = noteSourceLabel(el);
        return label ? NOTE_SOURCE_PREFIX + encodeURIComponent(label).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16)) : '';
      },
      showSource: (el, back) => jumpTo(el, { onBack: back }),
      editAnswerNote: (el, text, back) => addStudyNote(el, back, text),
      tools,
      store,
      session,
      // key: this opened document (its notes key and its generation); rev: its source as it is
      // now (changed by the editor, a reload from disk or the host). An answer stops when either changes.
      paper: () => (paper ? { key: `${paper.key}#${docGen}`, rev: sourceRev(), title: paperTitle() } : null),
      // papers from private repositories are never sent (as askAI)
      allowed: () => !opened.gh?.private,
      renderMath: renderPaperMath,
      isExtension: /^(chrome|moz|safari-web)-extension:$/.test(location.protocol),
    });
    // the same tools for AI apps on this computer (Claude Desktop, ChatGPT, Cursor…) through
    // `texglass mcp`; they are bound to the opened document and its source, as the assistant's answers
    if (window.TeXglassMcpLink) {
      mcpLink = TeXglassMcpLink.attach({
        document,
        tools,
        session,
        paper: () => (paper ? { key: `${paper.key}#${docGen}#${sourceRev()}`, doc: `${paper.key}#${docGen}`, title: paperTitle() } : null),
        allowed: () => !opened.gh?.private,
        settled: renderIdle,
      });
    }
  }
  applyFeatures();

  // --- start -----------------------------------------------------------------

  // --- import from arXiv ------------------------------------------------------------

  const arxivDialog = $('arxiv-dialog');
  const arxivInput = $('arxiv-input');
  const arxivMessage = $('arxiv-message');
  const arxivOriginalPdf = $('arxiv-original-pdf');
  const arxivGo = $('arxiv-go');
  const arxivResults = $('arxiv-results');
  const arxivContent = $('arxiv-content');
  let arxivBusy = false;
  let ghBusy = false; // opening from GitHub, in the same dialog

  function arxivSay(text, warn, pdfId) {
    arxivMessage.textContent = text;
    arxivMessage.classList.toggle('warn', !!warn);
    setPdfLink(arxivOriginalPdf, pdfId);
  }

  /** opts.keep: the paper read last, reopened for its figures (see liveSource). */
  async function importArxiv(input, opts) {
    const keep = opts && opts.keep;
    if (arxivBusy) return false;
    const id = TeXglassArxiv.parseId(input);
    if (!id) {
      arxivSay('That does not look like an arXiv link or id, e.g. 2301.00001 or arxiv.org/abs/2301.00001.', true);
      return false;
    }
    // Saved for offline reading: with no connection, the saved copy opens straight away.
    const savedKey = libraryKeyOf(id);
    if (navigator.onLine === false && await openSavedKey(savedKey, { keep })) {
      if (arxivDialog.open) arxivDialog.close();
      return true;
    }
    arxivBusy = true;
    arxivGo.disabled = true;
    arxivSay(`Downloading ${id} from arXiv…`);
    showStatus(`Importing ${id}…`);
    try {
      const paper = await TeXglassArxiv.importPaper(id);
      if (movedOn(keep)) return true;
      fileHandle = null;
      const live = liveSource(keep);
      load(live != null ? live : paper.source, paper.name, paper.images, null, id);
      if (arxivDialog.open) arxivDialog.close();
      flashStatus(`Imported ${id} from arXiv`);
      return true;
    } catch (e) {
      if (movedOn(keep)) return true;
      // could not download it, but it is saved here: open that copy
      if (await openSavedKey(savedKey, { keep })) {
        if (arxivDialog.open) arxivDialog.close();
        return true;
      }
      // reopening the paper read last: it shows already, from this browser's copy, just without its figures
      if (keep) { showStatus(''); flashStatus(`Could not download the figures of ${id}: showing this browser's copy`); return false; }
      const blocked = e instanceof TypeError || /Failed to fetch|NetworkError|Load failed|Could not reach/.test(e.message);
      arxivSay(blocked
        ? `Could not download ${id}. This page may not be allowed to reach arxiv.org here. Download arxiv.org/src/${id}, unpack it and open the .tex file instead.`
        : e.message, true, id);
      showStatus('');
      if (!arxivDialog.open) openArxivDialog(input);
      return false;
    } finally {
      arxivBusy = false;
      arxivGo.disabled = false;
    }
  }

  // --- comparing versions (src/diff.js) ------------------------------------------

  // The open document is the newer version; the older one is rendered once,
  // and every render of the newer one is compared with it block by block:
  // changed blocks get a bar and their new words marked (the old version opens
  // under them), new blocks a green bar, removed ones a folded box where they
  // were. A bar at the bottom steps through the changes.

  const Diff = window.TeXglassDiff || null;
  const compareDialog = $('compare-dialog');
  const compareOld = $('compare-old');
  const compareNew = $('compare-new');
  const compareMessage = $('compare-message');
  let compareVersions = null; // [{ v, date }] for the open arXiv paper

  function compareSay(text, warn) {
    compareMessage.textContent = text || '';
    compareMessage.classList.toggle('warn', !!warn);
  }

  function stopCompare() {
    if (!comparing) return;
    const c = comparing;
    comparing = null;
    c.view.destroy();
    c.urls.forEach((u) => URL.revokeObjectURL(u));
    document.documentElement.classList.remove('comparing');
  }

  /** Mark what changed in the blocks just shown, against the older version. */
  function markChanges(blocks, source) {
    if (!comparing) return;
    const result = Diff.compareRenders(comparing.blocks, comparing.source, blocks, source);
    comparing.view.apply(result);
  }

  /**
   * Compare the open document with an older version: its source, figures
   * ({ path: Blob }) and labels ({ old: 'v1', new: 'v2' }).
   */
  async function startCompare(oldSource, oldImages, labels) {
    stopCompare();
    if (!Diff) return false;
    const source = String(oldSource).replace(/\r\n?/g, '\n');
    const urls = [];
    let map = null;
    if (oldImages && Object.keys(oldImages).length) {
      map = {};
      for (const [path, blob] of Object.entries(oldImages)) urls.push((map[path] = URL.createObjectURL(blob)));
    }
    showStatus(`Rendering ${labels.old}…`);
    let old;
    try {
      old = await convert(source, map);
    } catch (e) {
      urls.forEach((u) => URL.revokeObjectURL(u));
      flashStatus(`Could not render ${labels.old}: ${e.message}`);
      return false;
    }
    await render(); // the newer version on screen before marking it
    const view = Diff.view({
      root: preview,
      labels,
      onExit: stopCompare,
      jump: (el) => {
        reveal(el);
        TeXglassScroll.to(previewPane, el, { align: 'center' });
      },
    });
    comparing = { source, blocks: old.blocks, urls, labels, view };
    document.documentElement.classList.add('comparing');
    markChanges(shownBlocks(), renderedDoc);
    const c = view.counts;
    const n = c.changed + c.added + c.removed + c.moved;
    flashStatus(n ? `${labels.old} → ${labels.new}: ${n} change${n > 1 ? 's' : ''}` : `No changes between ${labels.old} and ${labels.new}`);
    return true;
  }

  /** The HTML of the blocks on screen, as the last render gave them. */
  function shownBlocks() {
    return shown.map((e) => e.html).concat(editing && editing.inside ? editing.inside.map((e) => e.html) : []);
  }

  /** The arXiv id (no version) and version (null: the latest) of the open paper, or null. */
  function openArxivPaper() {
    if (!opened.arxiv || !window.TeXglassArxiv) return null;
    return { base: TeXglassArxiv.baseId(opened.arxiv), v: TeXglassArxiv.versionOf(opened.arxiv) };
  }

  /**
   * Compare two arXiv versions of a paper: `id` (with its version, or the
   * latest) is opened, and `older` ('v1' or 1) is compared with it.
   */
  async function compareArxiv(id, older) {
    const base = TeXglassArxiv.baseId(TeXglassArxiv.parseId(id) || '');
    const oldV = Number(String(older).replace(/^v/i, ''));
    if (!base || !(oldV > 0)) return false;
    const newV = TeXglassArxiv.versionOf(id);
    const cur = openArxivPaper();
    if (!cur || cur.base !== base || cur.v !== newV) {
      if (!(await importArxiv(id))) return false;
    }
    showStatus(`Downloading ${base}v${oldV}…`);
    let paper;
    try {
      paper = await TeXglassArxiv.importPaper(`${base}v${oldV}`);
    } catch (e) {
      flashStatus(e.message);
      return false;
    }
    let newLabel = newV ? `v${newV}` : 'latest';
    if (!newV && compareVersions && compareVersions.length && compareVersions.base === base) newLabel = `v${compareVersions[compareVersions.length - 1].v}`;
    return startCompare(paper.source, paper.images, { old: `v${oldV}`, new: newLabel });
  }

  function fillVersions(list, cur) {
    const opt = (v, label) => `<option value="${v}">${label}</option>`;
    const latest = list.length ? list[list.length - 1].v : null;
    const name = (x) => `v${x.v}${x.date ? ` (${x.date})` : ''}`;
    compareOld.innerHTML = list.map((x) => opt(x.v, name(x))).join('');
    compareNew.innerHTML = list.map((x) => opt(x.v, name(x) + (x.v === latest ? ', latest' : ''))).join('');
    const shownV = cur.v || latest;
    compareNew.value = String(shownV);
    compareOld.value = String(Math.max(1, shownV - 1));
    $('compare-go').disabled = list.length < 2;
    if (list.length < 2) compareSay('arXiv has only one version of this paper. You can still compare it with a file.');
  }

  async function openCompareDialog() {
    if (!Diff) return;
    const cur = openArxivPaper();
    compareSay('');
    $('compare-arxiv').hidden = !cur;
    $('compare-go').hidden = !cur;
    $('compare-go').disabled = !cur;
    if (cur) {
      $('compare-paper').textContent = cur.base;
      compareOld.innerHTML = compareNew.innerHTML = '';
      if (compareVersions && compareVersions.base === cur.base) fillVersions(compareVersions, cur);
      else {
        compareSay('Looking up the versions…');
        TeXglassArxiv.versions(cur.base).then((list) => {
          list.base = cur.base;
          compareVersions = list;
          compareSay('');
          fillVersions(list, cur);
        }, () => {
          // No list (offline, or DataCite is down): offer v1 up to the version shown, or a few.
          const n = Math.max(cur.v || 0, 2);
          const list = Array.from({ length: n }, (_, k) => ({ v: k + 1, date: '' }));
          fillVersions(list, cur);
          compareSay('Could not look up the versions; pick them by number.', true);
        });
      }
    }
    if (!compareDialog.open) {
      if (compareDialog.showModal) compareDialog.showModal();
      else compareDialog.setAttribute('open', '');
    }
  }

  if (compareDialog && Diff) {
    $('compare-open').addEventListener('click', openCompareDialog);
    $('compare-cancel').addEventListener('click', () => compareDialog.close());
    $('compare-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const cur = openArxivPaper();
      if (!cur) return;
      const a = Number(compareOld.value);
      const b = Number(compareNew.value);
      if (!a || !b || a === b) {
        compareSay('Pick two different versions.', true);
        return;
      }
      compareDialog.close();
      const [older, newer] = a < b ? [a, b] : [b, a];
      const latest = compareVersions && compareVersions.length ? compareVersions[compareVersions.length - 1].v : null;
      await compareArxiv(newer === latest && !cur.v ? cur.base : `${cur.base}v${newer}`, older);
    });
    $('compare-file').addEventListener('click', () => $('compare-file-input').click());
    $('compare-file-input').addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!file) return;
      compareDialog.close();
      const text = await file.text();
      const here = fileName.textContent || 'this document';
      await startCompare(text, null, { old: file.name === here ? `${file.name} (other)` : file.name, new: here });
    });
  } else if ($('compare-open')) $('compare-open').hidden = true;

  const openViewport = window.visualViewport;
  function sizePickerDialog(dialog) {
    if (!openViewport) return;
    dialog.style.setProperty('--tg-open-height', openViewport.height + 'px');
    dialog.style.setProperty('--tg-open-top', Math.max(0, openViewport.offsetTop) + 'px');
  }
  const sizeOpenDialog = () => sizePickerDialog(arxivDialog);
  arxivDialog.addEventListener('close', () => {
    if (arxivDialog.open) return;
    openViewport?.removeEventListener('resize', sizeOpenDialog);
    openViewport?.removeEventListener('scroll', sizeOpenDialog);
  });

  function openArxivDialog(value) {
    if (value != null) arxivInput.value = value;
    if (Library && NotesSync) renderRecentSaved();
    if (!arxivDialog.open) {
      if (arxivDialog.showModal) arxivDialog.showModal();
      else arxivDialog.setAttribute('open', '');
      sizeOpenDialog();
      openViewport?.addEventListener('resize', sizeOpenDialog);
      openViewport?.addEventListener('scroll', sizeOpenDialog);
    }
    updateArxivButton();
    arxivInput.focus();
    arxivInput.select();
  }

  // --- searching arXiv (through DataCite and fallbacks; arXiv's own API blocks web pages) ---

  let searchRun = 0; // newer searches win over slower older ones
  let searchState = null; // { query, page, results, total, more, filters, provider }
  const arxivFilters = $('arxiv-filters');
  const arxivFilterSummary = $('arxiv-filter-summary');
  const arxivAuthor = $('arxiv-author');
  const arxivSort = $('arxiv-sort');
  const arxivFromYear = $('arxiv-year-from');
  const arxivToYear = $('arxiv-year-to');

  /** Text with $…$ / \(…\) maths through KaTeX, everything else escaped. */
  function mathText(text) {
    const esc = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return String(text || '').split(/(\$\$[^$]+\$\$|\$[^$]+\$|\\\([\s\S]+?\\\))/).map((part, i) => {
      if (i % 2 === 0) return esc(part);
      const tex = part.replace(/^\$\$?|\$\$?$/g, '').replace(/^\\\(|\\\)$/g, '');
      if (window.katex) {
        try { return katex.renderToString(tex, { throwOnError: true, output: 'html' }); } catch (e) { /* fall through */ }
      }
      return esc(part);
    }).join('');
  }

  /**
   * What the Open dialog's box asks for: 'github <words>' searches GitHub
   * ('github owner/repo', or a GitHub link, opens it), an arXiv id or link
   * imports that paper, and anything else searches arXiv.
   */
  function classifyQuery(v) {
    const gh = window.TeXglassGitHub;
    // "oai …", "anthropic …" or "ai: …": search AI companies' math preprints.
    const ai = window.TeXglassAIPreprints && TeXglassAIPreprints.parsePrefix(v);
    if (ai) return { kind: 'ai-search', source: ai.source, value: ai.query };
    // "github …" or its short form "gh …" / "gh:owner/repo": open owner/repo (or a link), else search GitHub.
    const m = /^(?:github|gh)(?:[:\s]+|$)([\s\S]*)$/i.exec(v);
    if (m) {
      const rest = m[1].trim();
      if (gh && rest.includes('/') && !/\s/.test(rest) && gh.parseUrl(rest)) return { kind: 'gh-open', value: rest };
      return { kind: 'gh-search', value: rest };
    }
    if (gh && /github\.(?:com|dev)|githubusercontent\.com/i.test(v) && gh.parseUrl(v)) return { kind: 'gh-open', value: v };
    if (TeXglassArxiv.parseId(v)) return { kind: 'arxiv-open', value: v };
    return { kind: 'arxiv-search', value: v };
  }

  function updateArxivButton() {
    const v = arxivInput.value.trim();
    const kind = v ? classifyQuery(v).kind : 'arxiv-search';
    arxivGo.textContent = kind === 'arxiv-open' ? 'Import' : kind === 'gh-open' ? 'Open' : 'Search';
    arxivFilters.hidden = kind !== 'arxiv-search';
  }

  function readArxivFilters() {
    return {
      author: arxivAuthor.value.trim(), sort: arxivSort.value,
      fromYear: arxivFromYear.value.trim(), toYear: arxivToYear.value.trim(),
    };
  }

  function summarizeArxivFilters(filters) {
    const { author, sort, fromYear, toYear } = filters;
    const parts = [
      author,
      fromYear && toYear ? (fromYear === toYear ? fromYear : `${fromYear}–${toYear}`)
        : fromYear ? `from ${fromYear}` : toYear ? `through ${toYear}` : '',
      sort === 'relevance' ? '' : arxivSort.selectedOptions[0]?.textContent,
    ].filter(Boolean);
    arxivFilterSummary.textContent = parts.length ? ' · ' + parts.join(' · ') : '';
  }

  function showResults(on) {
    arxivResults.hidden = !on;
    arxivDialog.classList.toggle('has-results', on);
  }

  /**
   * Search results keep their abstracts folded: an Abstract button beside the
   * result shows that one abstract (and folds any other open in the same
   * list); clicking the title still opens the paper.
   */
  function addAbstractToggle(li) {
    const abs = li.querySelector('.preprint-abstract');
    if (!abs) return;
    li.classList.add('abstract-folded');
    abs.id = abs.id || `abstract-${++abstractIds}`;
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'preprint-abstract-toggle';
    toggle.textContent = 'Abstract';
    toggle.setAttribute('aria-expanded', 'false');
    toggle.setAttribute('aria-controls', abs.id);
    toggle.title = 'Show or hide the abstract';
    toggle.addEventListener('click', () => {
      const open = !li.classList.contains('abstract-open');
      const list = li.closest('.preprints-list');
      if (open && list) {
        for (const other of list.querySelectorAll('.preprint.abstract-open')) {
          other.classList.remove('abstract-open');
          other.querySelector('.preprint-abstract-toggle')?.setAttribute('aria-expanded', 'false');
        }
      }
      li.classList.toggle('abstract-open', open);
      toggle.setAttribute('aria-expanded', String(open));
    });
    li.insertBefore(toggle, li.querySelector('.preprint-pdf'));
  }
  let abstractIds = 0;

  /** One GitHub repository in the results: click to open its main .tex file. */
  function githubResult(r) {
    const li = document.createElement('li');
    li.className = 'preprint';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'preprint-open';
    btn.title = `Open the LaTeX document in ${r.name}`;
    const year = r.updated ? r.updated.slice(0, 4) : '';
    const meta = [`★ ${r.stars.toLocaleString()}`, year && `updated ${year}`, 'GitHub'].filter(Boolean).join(' · ');
    const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    btn.innerHTML = `<span class="preprint-title">${esc(r.name)}</span>` +
      `<span class="arxiv-result-meta">${esc(meta)}</span>` +
      (r.description ? `<span class="preprint-abstract">${mathText(r.description)}</span>` : '');
    btn.addEventListener('click', () => importGitHub(r.url));
    const link = document.createElement('a');
    link.className = 'preprint-pdf';
    link.href = r.url;
    link.target = '_blank';
    link.rel = 'noopener';
    link.textContent = 'GitHub';
    link.title = 'The repository on github.com';
    li.append(btn, link);
    return li;
  }

  function renderSearch() {
    const st = searchState;
    const scroll = st.page > 1 ? arxivContent.scrollTop : 0;
    arxivResults.textContent = '';
    const frag = document.createDocumentFragment();
    const shown = st.source === 'ai' ? st.results.slice(0, st.page * 25) : st.results;
    for (const r of shown) {
      if (st.source === 'github') { frag.appendChild(githubResult(r)); continue; }
      if (st.source === 'ai') { frag.appendChild(aiResult(r, !st.aiSource)); continue; }
      const li = document.createElement('li');
      li.className = 'preprint';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'preprint-open';
      btn.title = `Open the LaTeX source of ${r.id}`;
      const authors = r.authors.length > 4 ? r.authors.slice(0, 3).join(', ') + ' et al.' : r.authors.join(', ');
      const meta = [authors, r.year, 'arXiv:' + r.id].filter(Boolean).join(' · ');
      btn.innerHTML = `<span class="preprint-title">${mathText(r.title)}</span>` +
        `<span class="arxiv-result-meta">${mathText(meta)}</span>` +
        (r.abstract ? `<span class="preprint-abstract">${mathText(r.abstract)}</span>` : '');
      btn.addEventListener('click', () => importArxiv(r.id));
      const abs = document.createElement('a');
      abs.className = 'preprint-pdf';
      abs.href = `https://arxiv.org/abs/${r.id}`;
      abs.target = '_blank';
      abs.rel = 'noopener';
      abs.textContent = 'arXiv';
      abs.title = 'The abstract page on arxiv.org';
      li.append(btn, abs);
      if (r.abstract) addAbstractToggle(li);
      frag.appendChild(li);
    }
    if (st.more) {
      const more = document.createElement('button');
      more.type = 'button';
      more.className = 'preprints-more';
      more.textContent = 'Show more';
      more.addEventListener('click', () => (st.source === 'github' ? searchGitHub(st.query, st.page + 1)
        : st.source === 'ai' ? searchAIPreprints(st.aiSource, st.query, st.page + 1)
          : searchArxiv(st.query, st.page + 1)));
      const li = document.createElement('li');
      li.appendChild(more);
      frag.appendChild(li);
    }
    arxivResults.appendChild(frag);
    showResults(st.source === 'arxiv' || st.results.length > 0);
    arxivContent.scrollTop = scroll;
  }

  async function searchArxiv(query, page = 1, filters = page > 1 ? searchState?.filters : readArxivFilters()) {
    const provider = page > 1 ? searchState?.provider : null;
    const run = ++searchRun;
    if (page === 1) {
      searchState = null;
      arxivContent.scrollTop = 0;
      arxivResults.replaceChildren();
      summarizeArxivFilters(filters);
      showResults(true);
    }
    arxivSay(page === 1 ? 'Searching arXiv…' : 'Loading more…');
    arxivGo.disabled = true;
    try {
      const res = await TeXglassArxiv.search(query, { ...filters, page, source: provider });
      if (run !== searchRun) return;
      if (page === 1 || !searchState || searchState.source !== 'arxiv' || searchState.query !== query) searchState = { source: 'arxiv', query, filters, provider: res.source, results: [] };
      const seen = new Set(searchState.results.map((r) => r.id));
      searchState.results.push(...res.results.filter((r) => !seen.has(r.id)));
      Object.assign(searchState, { page, total: res.total, more: res.more });
      renderSearch();
      const n = searchState.total;
      arxivSay(searchState.results.length
        ? `${n.toLocaleString()} paper${n === 1 ? '' : 's'} on arXiv.`
        : 'No arXiv papers match that search.', !searchState.results.length);
    } catch (e) {
      if (run !== searchRun) return;
      const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
      arxivSay(offline
        ? 'Searching needs an internet connection. You can still paste an arXiv id once you are back online.'
        : `Search failed: ${e.message || e}. Try again in a moment, or paste an arXiv link or id.`, true);
    } finally {
      if (run === searchRun) arxivGo.disabled = false;
    }
  }

  async function searchGitHub(query, page) {
    const run = ++searchRun;
    page = page || 1;
    if (!query) {
      arxivSay('Type what to look for after gh (or github), e.g. gh thesis template, or gh owner/repo to open one.', true);
      return;
    }
    if (page === 1) {
      searchState = null;
      arxivResults.replaceChildren();
      showResults(false);
      arxivContent.scrollTop = 0;
    }
    arxivSay(page === 1 ? 'Searching GitHub…' : 'Loading more…');
    arxivGo.disabled = true;
    try {
      const res = await TeXglassGitHub.search(query, { page, anyLanguage: page > 1 && searchState && searchState.anyLanguage });
      if (run !== searchRun) return;
      if (page === 1 || !searchState || searchState.source !== 'github' || searchState.query !== query) searchState = { source: 'github', query, results: [] };
      const seen = new Set(searchState.results.map((r) => r.name));
      searchState.results.push(...res.results.filter((r) => !seen.has(r.name)));
      Object.assign(searchState, { page, total: res.total, more: res.more, anyLanguage: res.anyLanguage });
      renderSearch();
      const n = searchState.total;
      arxivSay(searchState.results.length
        ? `${n.toLocaleString()} ${res.anyLanguage ? '' : 'LaTeX '}repositor${n === 1 ? 'y' : 'ies'} on GitHub. Click one to open its main .tex file.`
        : 'No GitHub repositories match that search.', !searchState.results.length);
    } catch (e) {
      if (run !== searchRun) return;
      const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
      arxivSay(offline ? 'Searching needs an internet connection.' : `Search failed: ${e.message || e}`, true);
    } finally {
      if (run === searchRun) arxivGo.disabled = false;
    }
  }

  function showArxivDialog() {
    if (!searchState && !arxivBusy && !ghBusy) arxivSay('Search arXiv by topic, or try a=Terence Tao y=2025-2026.');
    openArxivDialog();
    updateArxivButton();
  }
  // Ctrl+K (Cmd+K on a Mac), the usual search shortcut, opens the arXiv dialog
  // from anywhere in the page, the editor included. Browsers let pages take it
  // over; it is left alone while another dialog is open.
  window.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'k') return;
    const other = document.querySelector('dialog[open]');
    if (other && other !== arxivDialog) return;
    e.preventDefault();
    showArxivDialog();
  });
  $('arxiv-cancel').addEventListener('click', () => arxivDialog.close());
  arxivInput.addEventListener('input', () => {
    setPdfLink(arxivOriginalPdf, null);
    if (!arxivInput.value.trim()) {
      searchRun++; // a response for the cleared query must not cover the recents again
      searchState = null;
      arxivResults.replaceChildren();
      summarizeArxivFilters(readArxivFilters());
      showResults(false);
      arxivContent.scrollTop = 0;
      if (!arxivBusy && !ghBusy) {
        arxivSay('');
        arxivGo.disabled = false;
      }
    }
    updateArxivButton();
  });
  function submitArxivSearch(fromFilters) {
    const v = arxivInput.value.trim();
    if (v) {
      const q = classifyQuery(v);
      if (q.kind === 'arxiv-open') return importArxiv(v);
      if (q.kind === 'gh-open') return importGitHub(q.value);
      if (q.kind === 'gh-search') return searchGitHub(q.value, 1);
      if (q.kind === 'ai-search') return searchAIPreprints(q.source, q.value, 1);
    }
    const shortcut = TeXglassArxiv.parseSearchShortcuts?.(v) || { query: v, filters: {} };
    if (shortcut.error) {
      arxivSay(shortcut.error, true);
      arxivInput.focus();
      return;
    }
    const hasShortcuts = shortcut.query !== v;
    // A shortcut query specifies its own author and years; keep only the sort
    // preference from the previous search. Ordinary queries use the panel.
    const filters = hasShortcuts
      ? { sort: arxivSort.value, author: '', fromYear: '', toYear: '', ...shortcut.filters }
      : readArxivFilters();
    if (!shortcut.query && !filters.author && !filters.fromYear && !filters.toYear) {
      arxivSay('Enter a topic, title, author or year to search arXiv.');
      arxivInput.focus();
      return;
    }
    for (const [value, field] of [[filters.fromYear, arxivFromYear], [filters.toYear, arxivToYear]]) {
      if (value && !/^\d{4}$/.test(value)) {
        arxivSay('Enter a four-digit year, or leave it blank.', true);
        arxivFilters.open = true;
        field.focus();
        return;
      }
    }
    if (filters.fromYear && filters.toYear && filters.fromYear > filters.toYear) {
      arxivSay('The From year must not be after the To year.', true);
      arxivFilters.open = true;
      arxivFromYear.focus();
      return;
    }
    if (hasShortcuts) {
      // Put shortcuts in the same fields as manual filters, so the summary,
      // editing and Clear filters all use the same state.
      arxivInput.value = shortcut.query;
      arxivAuthor.value = filters.author;
      arxivFromYear.value = filters.fromYear;
      arxivToYear.value = filters.toYear;
    }
    arxivFilters.open = false;
    if (fromFilters) arxivFilters.querySelector('summary').focus({ preventScroll: true });
    return searchArxiv(shortcut.query, 1, filters);
  }

  $('arxiv-apply-filters').addEventListener('click', () => submitArxivSearch(true));
  $('arxiv-reset-filters').addEventListener('click', () => {
    arxivAuthor.value = arxivFromYear.value = arxivToYear.value = '';
    arxivSort.value = 'relevance';
    const shortcut = TeXglassArxiv.parseSearchShortcuts?.(arxivInput.value);
    if (shortcut && shortcut.query !== arxivInput.value.trim()) arxivInput.value = shortcut.query;
    if (arxivInput.value.trim()) submitArxivSearch(true);
    else arxivInput.dispatchEvent(new Event('input'));
  });
  $('arxiv-form').addEventListener('submit', (e) => {
    e.preventDefault();
    submitArxivSearch(arxivFilters.contains(document.activeElement));
  });

  // Pasting an arXiv or GitHub link anywhere outside a text field opens it.
  document.addEventListener('paste', (e) => {
    const t = e.target;
    if (t && (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT' || t.isContentEditable)) return;
    const text = (e.clipboardData && e.clipboardData.getData('text')) || '';
    if (/arxiv/i.test(text) && TeXglassArxiv.parseId(text)) {
      e.preventDefault();
      importArxiv(text);
    } else if (/github/i.test(text) && window.TeXglassGitHub && TeXglassGitHub.parseUrl(text)) {
      e.preventDefault();
      importGitHub(text);
    }
  });

  // --- opening files from GitHub (in the Open dialog) ----------------------------

  const ghSay = arxivSay;

  let githubSession = null; // a token's session, from Browse my GitHub repositories (below)
  let githubRestoring = null; // while a token remembered on this device is decrypted on load

  /** opts.keep: the paper read last, reopened for its figures (see liveSource). */
  async function importGitHub(input, bookmark, opts) {
    const keep = opts && opts.keep;
    if (ghBusy || !window.TeXglassGitHub) return false;
    const loc = TeXglassGitHub.parseUrl(input);
    if (!loc) {
      ghSay('That does not look like a GitHub link, e.g. https://github.com/owner/repo/blob/main/paper.tex.', true);
      if (!arxivDialog.open) openArxivDialog(input);
      return false;
    }
    ghBusy = true;
    arxivGo.disabled = true;
    ghSay('Downloading from GitHub…');
    showStatus('Opening from GitHub…');
    try {
      if (githubRestoring) await githubRestoring;
      githubPastDeadline(); // a remembered token's 6 months may run out in an open tab
      // Connected with a token (Browse my GitHub repositories): links and
      // owner/repo open through it, so private repositories open here too.
      // A repository the token cannot see is tried without it, as before.
      // A token GitHub refuses (expired, say) does not block public links: they
      // are tried without it, and the token's error is shown if that fails too.
      const exact = bookmark?.exact;
      if (exact && (loc.kind !== 'file' || [exact.ref, exact.path].join('/') !== loc.rest.join('/'))) {
        throw new Error('This bookmark has inconsistent GitHub information. Open the file from GitHub and bookmark it again.');
      }
      let viaToken = null;
      let tokenError = null;
      try {
        viaToken = githubSession ? await githubSession.openLink(input, undefined, exact) : null;
      } catch (e) {
        if (!e.auth) throw e;
        tokenError = e;
        if (e.status === 401) {
          // expired or revoked: drop it, so Browse my GitHub repositories asks again
          dropGitHubSession();
          githubForgotten = 'GitHub no longer accepts your token: it may have expired or been revoked. Create a new token and connect again.';
        }
      }
      if (viaToken) {
        if (exact && (viaToken.file.ref !== exact.ref || (viaToken.file.opened || viaToken.file.path) !== exact.path)) {
          throw new Error('GitHub did not return the bookmarked branch and file.');
        }
        if (arxivDialog.open) arxivDialog.close();
        showGitHubFile(viaToken.file, !!bookmark?.private || isPrivateRepo(viaToken.repo), true, keep);
        return true;
      }
      if (bookmark?.private) throw tokenError || new Error('Connect a token with read access to open this private GitHub bookmark.');
      if (exact) {
        if (!TeXglassGitHub.openExactPublic) throw new Error('Reload TeXglass while online to open this bookmark.');
        const result = await TeXglassGitHub.openExactPublic(input, exact);
        if (arxivDialog.open) arxivDialog.close();
        showGitHubFile(result.file, isPrivateRepo(result.repo), true, keep);
        return true;
      }
      let file;
      try {
        file = await TeXglassGitHub.importFile(input);
      } catch (e) {
        throw tokenError || e;
      }
      if (arxivDialog.open) arxivDialog.close();
      showGitHubFile(file, false, false, keep);
      return true;
    } catch (e) {
      if (movedOn(keep)) return true; // nothing to report over the document opened since
      let msg = e instanceof TypeError ? 'Could not reach GitHub from this page. Check your connection.' : e.message;
      if (!githubSession && /private/.test(msg)) msg += ' For a private repository, choose Browse my GitHub repositories, connect a token, then open it here again.';
      ghSay(msg, true);
      showStatus('');
      if (!arxivDialog.open) openArxivDialog(input);
      return false;
    } finally {
      ghBusy = false;
      arxivGo.disabled = false;
    }
  }

  githubRefresh?.addEventListener('click', refreshGitHubFile);

  async function refreshGitHubFile() {
    const current = opened;
    const gh = current.gh;
    if (!gh?.links?.view || githubRefresh.hidden || githubRefresh.disabled) return;
    // A changed paper would leave a half-written note without its passage:
    // the reader finishes or cancels it first.
    if (margin?.readNoteDraft?.()) {
      flashStatus('Save or cancel the note you are writing, then refresh.');
      return;
    }
    moreBtn.focus({ preventScroll: true });
    clearTimeout(statusTimer);
    statusTimer = null;
    if (dirty) {
      showStatus('Save your TeX edits before refreshing from GitHub.', true);
      // held for a while: the render of those edits would otherwise clear it at once
      statusTimer = setTimeout(() => { statusTimer = null; showStatus(''); }, 4000);
      return;
    }
    const before = doc;
    githubRefresh.disabled = true;
    showStatus('Refreshing from GitHub…');
    try {
      let file;
      const exact = gh.ref ? { ref: gh.ref, path: gh.filePath || gh.path.split('/').slice(2).join('/'), refKind: gh.refKind } : null;
      if (gh.private) {
        if (githubRestoring) await githubRestoring;
        githubPastDeadline();
        const session = githubSession;
        if (opened !== current) return;
        if (!session) throw new Error('Reconnect in Open → Browse my GitHub repositories, then retry.');
        let result;
        try {
          // When the picker knows the branch, don't re-interpret its URL. A
          // shorter branch with a matching folder can spell the same link.
          result = await session.openLink(gh.links.view, undefined, exact);
        } catch (e) {
          if (e.status === 401 && githubSession === session) dropGitHubSession();
          if (e.auth) throw new Error(e.message + ' Go to Open → Browse my GitHub repositories.');
          throw e;
        }
        if (!result || githubSession !== session) throw new Error('Connect a token with read access to this repository.');
        file = result.file;
      } else if (exact) {
        if (!TeXglassGitHub.openExactPublic) throw new Error('Reload TeXglass while online to refresh this paper.');
        const result = await TeXglassGitHub.openExactPublic(gh.links.view, exact);
        file = result.file;
        if (file.ref !== exact.ref) throw new Error('GitHub did not return the selected branch.');
      } else {
        // An older or URL-only open has no established branch/path split.
        file = await TeXglassGitHub.importFile(gh.links.view, { fresh: true });
      }
      if (opened !== current) return;
      if (dirty || before !== doc) {
        showStatus('Refresh canceled to keep your TeX edits.', true);
        return;
      }
      // A note started while the new revision was downloading keeps its passage too.
      if (margin?.readNoteDraft?.()) {
        showStatus('Refresh canceled to keep the note you are writing. Save or cancel it, then refresh.', true);
        return;
      }
      const path = `${file.owner}/${file.repo}/${file.opened || file.path}`;
      if (path !== gh.path || file.links.view !== gh.links.view) throw new Error('GitHub did not return the same file and branch.');
      if (file.refKind && !gh.refKind) gh.refKind = file.refKind;
      const top = previewPane.scrollTop;
      const title = fileName.title;
      // Keep the same paper key and privacy settings. Offline copies are not
      // overwritten; the reader can choose when to replace a saved snapshot.
      fileHandle = null;
      const shown = load(file.source, fileName.textContent, file.images, gh);
      const refreshed = opened;
      fileName.title = title;
      await shown;
      if (opened !== refreshed) return;
      previewPane.scrollTop = top;
      if (!preview.querySelector('.render-error')) flashStatus('Refreshed from GitHub');
    } catch (e) {
      if (opened === current) showStatus('Could not refresh from GitHub. ' + e.message, true);
    } finally {
      githubRefresh.disabled = false;
    }
  }

  function showGitHubFile(file, privateRepository = false, exactRef = false, keep = null) {
    if (movedOn(keep)) return;
    fileHandle = null;
    const filePath = file.opened || file.path;
    const path = `${file.owner}/${file.repo}/${filePath}`;
    const source = { links: file.links, path };
    if (privateRepository) source.private = true;
    if (exactRef) Object.assign(source, { ref: file.ref, filePath, refKind: file.refKind });
    const live = liveSource(keep);
    const shown = load(live != null ? live : file.source, file.name, file.images, source);
    const more = file.files.length > 1 ? ` with ${file.files.length - 1} included file${file.files.length > 2 ? 's' : ''}` : '';
    if (file.opened && file.opened !== file.path) {
      flashStatus(`Opened ${file.opened} as part of ${file.path}${more}`);
      if (file.start != null) shown.then(() => scrollToSource(file.start));
    } else {
      flashStatus(`Opened ${file.path} from ${file.owner}/${file.repo}${more}`);
    }
  }

  // --- browsing repositories with a GitHub token -------------------------------

  const githubBrowser = $('github-browser-dialog');
  const githubConnectForm = $('github-connect-form');
  const githubTokenInput = $('github-repo-token');
  const githubRepoBrowser = $('github-repo-browser');
  const githubRepoPicker = $('github-repo-picker');
  const githubRepoDetail = $('github-repo-detail');
  const githubRepoFilter = $('github-repo-filter');
  const githubRepoList = $('github-repo-list');
  const githubRepoChange = $('github-repo-change');
  const sizeGitHubDialog = () => sizePickerDialog(githubBrowser);
  const githubBranchSelect = $('github-branch-select');
  const githubFiles = $('github-folder-files');
  const githubRetry = $('github-browser-retry');
  const githubDisconnect = $('github-browser-disconnect');
  const githubFolderNav = $('github-folder-nav');
  const githubFolderUp = $('github-folder-up');
  const githubMessage = $('github-browser-message');
  const isPrivateRepo = (repo) => repo.private !== false || repo.visibility === 'internal';
  let githubRepos = [], githubRepo = null;
  let githubBranches = [];
  let githubSnapshot = null;
  let githubFolders = [];
  let githubRequest = null;
  let retryGitHub = null;

  // "Remember on this device": one IndexedDB record holds the token,
  // encrypted, with its key and the time it was saved. It is used until GitHub
  // refuses it (expired or revoked) or for at most GITHUB_REMEMBER_MONTHS, then
  // forgotten so the reader makes a new one. Disconnect forgets it too.
  // The key is a non-extractable AES-GCM CryptoKey: pages get no API to read
  // its bytes, but it lives in the same browser profile as the ciphertext, and
  // a script running in this page could still ask the browser to decrypt, so
  // this is not a defence against XSS or a copied profile (the CSP limits where
  // such a script could send it).
  // Key and ciphertext are written and removed in one transaction, and each
  // record has an id: a tab cleaning up its own token (refused, past its date)
  // removes only that record, never a newer one another tab has saved since.
  const GITHUB_KEY_DB = 'texglass-keys';
  const GITHUB_KEY_ID = 'github-token';
  const GITHUB_REMEMBER_MONTHS = 6;
  // These controls may be missing when a cached older index.html runs this
  // script: then the token is kept for the tab only.
  const githubRememberBox = $('github-remember');
  let githubSavedAt = 0; // when the token in use was remembered; 0: this tab only
  let githubSavedId = ''; // the id of that remembered record
  let githubForgotten = ''; // why a remembered token was dropped, said when the dialog opens
  store.remove('texglass:github-token'); // where dev builds kept it before

  /** savedAt plus GITHUB_REMEMBER_MONTHS, the day clamped to the target month (31 Aug → 28 Feb). */
  function githubRememberUntil(savedAt) {
    const until = new Date(savedAt);
    const day = until.getDate();
    until.setDate(1);
    until.setMonth(until.getMonth() + GITHUB_REMEMBER_MONTHS);
    const last = new Date(until.getFullYear(), until.getMonth() + 1, 0).getDate();
    until.setDate(Math.min(day, last));
    return until;
  }

  const canStoreGitHub = !!(window.crypto?.subtle && window.indexedDB);
  const canRememberGitHub = canStoreGitHub && !!githubRememberBox;
  if (!canRememberGitHub) {
    // not a secure context (plain http), storage turned off, or older HTML: session only
    const label = githubRememberBox?.closest('label');
    if (label) label.hidden = true;
    const about = $('github-remember-about');
    if (about) about.hidden = true;
  }

  /** Run fn(objectStore) in one transaction of the key database; resolves to fn's last request's result. */
  function githubKeyStore(mode, fn) {
    return new Promise((resolve, reject) => {
      const open = indexedDB.open(GITHUB_KEY_DB, 1);
      open.onupgradeneeded = () => open.result.createObjectStore('keys');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        let tx;
        try { tx = db.transaction('keys', mode); } catch (e) { db.close(); reject(e); return; }
        let result;
        try {
          fn(tx.objectStore('keys'), (value) => { result = value; });
        } catch (e) {
          try { tx.abort(); } catch (_) { /* already finished */ }
          db.close();
          reject(e);
          return;
        }
        tx.oncomplete = () => { db.close(); resolve(result); };
        tx.onerror = tx.onabort = () => { db.close(); reject(tx.error || new Error('IndexedDB transaction failed')); };
      };
    });
  }

  /** Encrypt token with a new key and save both in one record; resolves to { id, savedAt }. */
  async function rememberGitHubToken(token) {
    const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(token));
    const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
    const savedAt = Date.now();
    await githubKeyStore('readwrite', (keys) => keys.put({ id, savedAt, key, iv, data }, GITHUB_KEY_ID));
    return { id, savedAt };
  }

  /**
   * The remembered token: { token, id, savedAt }, or null. A record past its
   * date, or one that cannot be decrypted, is removed (if still that record).
   */
  async function rememberedGitHubToken(now = Date.now()) {
    const saved = await githubKeyStore('readonly', (keys, done) => { keys.get(GITHUB_KEY_ID).onsuccess = (e) => done(e.target.result); });
    if (!saved) return null;
    if (!Number.isFinite(saved.savedAt) || saved.savedAt > now || now >= githubRememberUntil(saved.savedAt).getTime()) {
      await removeGitHubRecord(saved.id);
      if (Number.isFinite(saved.savedAt)) githubForgotten = `TeXglass forgot the token you saved ${GITHUB_REMEMBER_MONTHS} months ago. Create a new token and connect again.`;
      return null;
    }
    try {
      const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: saved.iv }, saved.key, saved.data);
      return { token: new TextDecoder().decode(plain), id: saved.id, savedAt: saved.savedAt };
    } catch (e) {
      await removeGitHubRecord(saved.id);
      githubForgotten = 'TeXglass could not read the token saved on this device, so it forgot it. Connect again.';
      return null;
    }
  }

  /** Remove the remembered record: only if its id is id, or any with id null. */
  function removeGitHubRecord(id) {
    if (!canStoreGitHub) return Promise.resolve();
    return githubKeyStore('readwrite', (keys) => {
      keys.get(GITHUB_KEY_ID).onsuccess = (e) => {
        const saved = e.target.result;
        if (saved && (id == null || saved.id === id)) keys.delete(GITHUB_KEY_ID);
      };
    }).catch(() => {});
  }

  /**
   * Stop using a remembered token in this tab. Its own record is removed;
   * everything: true (Disconnect) removes whatever is remembered.
   */
  function forgetGitHubToken({ everything = false } = {}) {
    const id = githubSavedId;
    githubSavedAt = 0;
    githubSavedId = '';
    if (everything) return removeGitHubRecord(null);
    return id ? removeGitHubRecord(id) : Promise.resolve();
  }

  function showGitHubRemembered() {
    const line = $('github-remembered');
    if (!line) return;
    line.hidden = !githubSavedAt;
    line.textContent = githubSavedAt
      ? 'Token remembered on this device until ' + githubRememberUntil(githubSavedAt).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' }) + '. Disconnect forgets it.'
      : '';
  }

  function githubBrowserSay(message, warn = false) {
    githubMessage.textContent = message;
    githubMessage.classList.toggle('warn', warn);
  }

  async function browseGitHub(message, task, retry = null) {
    if (githubRequest) return;
    if (githubPastDeadline()) {
      githubBrowserSay(githubForgotten, true);
      githubForgotten = '';
      if (githubBrowser.open) githubTokenInput.focus();
      return;
    }
    const request = new AbortController();
    githubRequest = request;
    githubRepoBrowser.inert = true;
    $('github-connect').disabled = true;
    githubRetry.hidden = true;
    retryGitHub = retry;
    githubBrowserSay(message);
    try {
      await task(request.signal);
    } catch (e) {
      if (request.signal.aborted) return;
      if (e.status === 401 && githubSession) {
        // the token in use stopped working (expired, revoked): ask for a new one
        disconnectGitHub('GitHub no longer accepts this token: it may have expired or been revoked. Create a new token and connect again.');
        return;
      }
      githubBrowserSay(e instanceof TypeError ? 'Could not reach GitHub. Check your connection.' : e.message, true);
      githubRetry.hidden = !retry;
    } finally {
      if (githubRequest === request) {
        githubRequest = null;
        githubRepoBrowser.inert = false;
        $('github-connect').disabled = false;
      }
    }
  }

  function showGitHubBrowser(connected) {
    githubConnectForm.hidden = connected;
    githubRepoBrowser.hidden = !connected;
    githubDisconnect.hidden = !connected;
  }

  function resetGitHubFolder() {
    githubSnapshot = null;
    githubFolders = [];
    githubFolderNav.hidden = true;
    githubFiles.replaceChildren();
  }

  function renderGitHubFolder(folders, { entries, truncated }) {
    githubFolders = folders;
    githubFolderNav.hidden = false;
    githubFolderUp.hidden = folders.length <= 1;
    $('github-folder-path').textContent = '/' + folders.slice(1).map((entry) => entry.path).join('/');
    githubFiles.replaceChildren(...entries.map((entry) => {
      const item = document.createElement('li');
      item.className = 'preprint';
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'preprint-open';
      const directory = entry.type === 'tree';
      button.textContent = entry.path + (directory ? '/' : '');
      button.addEventListener('click', () => {
        if (directory) openGitHubFolder([...folders, entry]);
        else openGitHubBrowserFile(entry);
      });
      item.append(button);
      return item;
    }));
    githubFiles.scrollTop = 0;
    githubBrowserSay(truncated ? 'GitHub returned only part of this folder.'
      : entries.length ? '' : 'No TeX files or subfolders in this folder.');
  }

  function pickGitHubBranch(repo, branch) {
    resetGitHubFolder();
    const pick = () => browseGitHub('Loading branch…', async (signal) => {
      const snapshot = await githubSession.snapshot(repo, branch, signal);
      signal.throwIfAborted();
      const folders = [{ sha: snapshot.tree }];
      const data = await githubSession.folder(repo, snapshot.tree, signal);
      signal.throwIfAborted();
      githubSnapshot = snapshot;
      renderGitHubFolder(folders, data);
    }, pick);
    return pick();
  }

  function openGitHubFolder(folders) {
    const repo = githubRepo;
    const open = () => browseGitHub('Loading folder…', async (signal) => {
      const data = await githubSession.folder(repo, folders[folders.length - 1].sha, signal);
      signal.throwIfAborted();
      renderGitHubFolder(folders, data);
    }, open);
    return open();
  }

  function openGitHubBrowserFile(entry) {
    const repo = githubRepo;
    const path = [...githubFolders.slice(1).map((folder) => folder.path), entry.path].join('/');
    const open = () => browseGitHub('Opening TeX project…', async (signal) => {
      const file = await githubSession.open(repo, githubSnapshot, path, signal);
      signal.throwIfAborted();
      file.refKind = 'branch'; // the picker lists branches only
      showGitHubFile(file, isPrivateRepo(repo), true);
      githubBrowserSay('');
      githubBrowser.close();
    }, open);
    return open();
  }

  $('arxiv-my-github').addEventListener('click', () => {
    if (arxivBusy || ghBusy) return;
    arxivDialog.close();
    githubBrowser.showModal();
    sizeGitHubDialog();
    openViewport?.addEventListener('resize', sizeGitHubDialog);
    openViewport?.addEventListener('scroll', sizeGitHubDialog);
    Promise.resolve(githubRestoring).then(() => {
      if (!githubBrowser.open) return;
      githubPastDeadline();
      if (githubSession && !githubRepos.length) {
        loadGitHubRepos(githubSession);
      } else if (githubSession) {
        (githubRepo ? githubRepoChange : repoListFocus()).focus({ preventScroll: true });
      } else if (githubForgotten) {
        githubBrowserSay(githubForgotten, true);
        githubForgotten = '';
      }
    });
  });
  githubConnectForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const token = githubTokenInput.value;
    githubTokenInput.value = '';
    let session;
    try {
      session = TeXglassGitHub.connect(token);
    } catch (err) {
      githubBrowserSay(err.message, true);
      return;
    }
    loadGitHubRepos(session, { token, remember: !!githubRememberBox?.checked });
  });

  /**
   * List session's repositories and show them. With token (a newly typed one),
   * it replaces any remembered token: saved if remember, otherwise forgotten,
   * once GitHub has accepted it.
   */
  function loadGitHubRepos(session, { token = null, remember = false } = {}) {
    return browseGitHub('Loading repositories…', async (signal) => {
      const repos = await session.repositories(signal);
      signal.throwIfAborted();
      let notRemembered = false;
      if (token != null) {
        forgetGitHubToken(); // this tab's earlier remembered token, if any
        if (remember && canRememberGitHub) {
          // one record with the new key and ciphertext replaces any older one;
          // remembered only once that transaction has completed
          try {
            const saved = await rememberGitHubToken(token.trim());
            githubSavedAt = saved.savedAt;
            githubSavedId = saved.id;
          } catch (err) {
            notRemembered = true; // no IndexedDB (private window, full disk): this tab only
          }
        }
        if (githubRememberBox) githubRememberBox.checked = false;
      }
      githubSession = session;
      githubRepos = repos;
      githubRepo = null;
      githubRepoFilter.value = '';
      // GitHub's default token access, Public repositories, lists only public ones
      const publicOnly = !repos.some(isPrivateRepo);
      $('github-repo-public-only').hidden = !publicOnly;
      $('github-repo-hint').hidden = publicOnly;
      showGitHubBrowser(true);
      githubRepoPicker.hidden = false;
      githubRepoDetail.hidden = true;
      renderGitHubRepos();
      showGitHubRemembered();
      githubBrowserSay(notRemembered ? 'This browser could not store the token, so TeXglass keeps it in this tab only.' : '', notRemembered);
    }).then(() => {
      if (githubBrowser.open) (githubSession ? repoListFocus() : githubTokenInput).focus({ preventScroll: true });
    });
  }

  // With a mouse, start in the filter; on touch screens focus the heading so
  // the keyboard stays down until the reader taps the filter.
  const repoListFocus = () => matchMedia('(pointer: fine)').matches ? githubRepoFilter : $('github-browser-title');

  function renderGitHubRepos() {
    const terms = githubRepoFilter.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const rows = document.createDocumentFragment();
    let count = 0;
    githubRepos.forEach((repo, i) => {
      const name = repo.full_name.toLowerCase();
      if (!terms.every((term) => name.includes(term))) return;
      const li = document.createElement('li');
      li.className = 'preprint';
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'preprint-open';
      button.dataset.repoIndex = i;
      button.textContent = repo.full_name + (repo.visibility === 'internal' ? ' (internal)' : repo.private ? ' (private)' : '');
      li.append(button);
      rows.append(li);
      count++;
    });
    githubRepoList.replaceChildren(rows);
    githubRepoList.scrollTop = 0;
    $('github-repo-count').textContent = count
      ? (terms.length ? count + ' of ' + githubRepos.length : count) + (count === 1 && !terms.length ? ' repository' : ' repositories')
      : terms.length ? 'No repositories match. Try a different name.' : 'GitHub returned no repositories for this token.';
  }
  githubRepoFilter.addEventListener('input', renderGitHubRepos);
  githubRepoList.addEventListener('click', (e) => {
    const button = e.target.closest('[data-repo-index]');
    if (button && !githubRequest) chooseGitHubRepo(githubRepos[Number(button.dataset.repoIndex)]);
  });
  githubRepoChange.addEventListener('click', () => {
    const previous = githubRepos.indexOf(githubRepo);
    githubRepo = null;
    githubRepoDetail.hidden = true;
    githubRepoPicker.hidden = false;
    githubBrowserSay('');
    const row = githubRepoList.querySelector('[data-repo-index="' + previous + '"]');
    (row || $('github-browser-title')).focus();
  });
  async function chooseGitHubRepo(repo) {
    if (!repo) return;
    githubRepo = repo;
    githubRepoPicker.hidden = true;
    githubRepoDetail.hidden = false;
    $('github-repo-name').textContent = repo.full_name;
    // Blur the search field on phones; the keyboard should not cover the files.
    $('github-browser-title').focus({ preventScroll: true });
    resetGitHubFolder();
    githubBranches = [];
    githubBranchSelect.replaceChildren();
    githubBranchSelect.disabled = true;
    githubBrowserSay('');
    if (!repo) return;
    const list = async () => {
      await browseGitHub('Loading branches…', async (signal) => {
        githubBranches = await githubSession.branches(repo, signal);
        signal.throwIfAborted();
        githubBranchSelect.replaceChildren(...githubBranches.map((branch, i) => new Option(branch.name, i)));
        githubBranchSelect.disabled = !githubBranches.length;
        const pos = githubBranches.findIndex((branch) => branch.name === repo.default_branch);
        githubBranchSelect.value = String(Math.max(pos, 0));
        githubBrowserSay(githubBranches.length ? '' : 'This repository has no branches yet.');
      }, list);
      const branch = githubBranches[githubBranchSelect.value];
      if (githubBrowser.open && branch) await pickGitHubBranch(repo, branch);
    };
    await list();
    if (githubBrowser.open && githubRepo === repo && document.activeElement === $('github-browser-title')) {
      githubRepoChange.focus({ preventScroll: true });
    }
  }
  githubBranchSelect.addEventListener('change', () =>
    pickGitHubBranch(githubRepo, githubBranches[githubBranchSelect.value]));
  githubFolderUp.addEventListener('click', () => openGitHubFolder(githubFolders.slice(0, -1)));
  githubRetry.addEventListener('click', () => { if (retryGitHub) retryGitHub(); });
  githubDisconnect.addEventListener('click', () => disconnectGitHub('Disconnected from GitHub.', false, { everything: true }));

  /** Drop the token (the remembered one too) and go back to the connect form. */
  function disconnectGitHub(message, warn = true, forget = {}) {
    dropGitHubSession(forget);
    githubBrowserSay(message, warn);
    // back to what was open before the private paper (it is still in storage,
    // which private papers never write to), or the welcome page
    if (opened.gh?.private) reopenStored();
    if (githubBrowser.open) githubTokenInput.focus();
  }

  /**
   * True (and the session dropped) when the remembered token in use has
   * reached its GITHUB_REMEMBER_MONTHS: checked before each use, not only on
   * load, so a tab left open past the date stops sending it.
   */
  function githubPastDeadline(now = Date.now()) {
    if (!githubSession || !githubSavedAt || now < githubRememberUntil(githubSavedAt).getTime()) return false;
    dropGitHubSession();
    githubForgotten = `TeXglass forgot the token you saved ${GITHUB_REMEMBER_MONTHS} months ago. Create a new token and connect again.`;
    return true;
  }

  /** Forget the token (its remembered record too) and reset the picker to the connect form. */
  function dropGitHubSession(forget = {}) {
    githubRequest?.abort();
    forgetGitHubToken(forget);
    showGitHubRemembered();
    githubSession = null;
    githubRepos = [];
    githubBranches = [];
    githubRepo = null;
    githubRepoFilter.value = '';
    githubRepoList.replaceChildren();
    $('github-repo-count').textContent = '';
    githubRepoPicker.hidden = false;
    githubRepoDetail.hidden = true;
    githubBranchSelect.replaceChildren();
    githubBranchSelect.disabled = true;
    resetGitHubFolder();
    showGitHubBrowser(false);
    githubRetry.hidden = true;
    retryGitHub = null;
  }

  // A token remembered on this device connects again on load (no request yet:
  // the repository list loads when the dialog opens, links use it at once).
  // A key that is gone or does not fit (site data partly cleared) forgets it.
  if (canRememberGitHub && window.TeXglassGitHub) {
    githubRestoring = rememberedGitHubToken().then((saved) => {
      if (!saved || githubSession) return; // none, or connected with a new token meanwhile
      try {
        githubSession = TeXglassGitHub.connect(saved.token);
      } catch (e) {
        removeGitHubRecord(saved.id);
        return;
      }
      githubSavedAt = saved.savedAt;
      githubSavedId = saved.id;
      showGitHubBrowser(true);
    }).catch(() => { /* storage unavailable: session only */ }).finally(() => { githubRestoring = null; });
  }
  $('github-browser-close').addEventListener('click', () => githubBrowser.close());
  githubBrowser.addEventListener('close', () => {
    if (githubBrowser.open) return;
    openViewport?.removeEventListener('resize', sizeGitHubDialog);
    openViewport?.removeEventListener('scroll', sizeGitHubDialog);
    if (githubRequest) {
      githubRequest.abort();
      githubRetry.hidden = !retryGitHub;
      githubBrowserSay('');
    }
    githubTokenInput.value = '';
    $('open').focus();
  });

  const bookmarkletLink = $('bookmarklet');
  // Inside the browser extension the page is a chrome-extension:// or moz-extension://
  // URL that ordinary pages can't open, so the bookmarklet points at the website.
  const inExtension = /^(chrome|moz|ms-browser)-extension:$/.test(location.protocol);
  const bookmarkletTarget = inExtension ? 'https://klepo0.github.io/TeXglass/' : location.href;
  if (window.TeXglassGitHub) bookmarkletLink.href = TeXglassGitHub.bookmarklet(bookmarkletTarget);
  bookmarkletLink.addEventListener('click', (e) => {
    e.preventDefault();
    ghSay('Drag the button to your bookmarks bar instead of clicking it here.');
  });


  // --- browsing AI companies' math preprints (src/ai-preprints.js) ----------

  const ppDialog = $('preprints-dialog');
  const ppList = $('preprints-list');
  const ppSearch = $('preprints-search');
  const ppSource = $('preprints-source');
  const ppDiscipline = $('preprints-discipline');
  const ppMessage = $('preprints-message');
  const ppRepo = $('preprints-repo');
  const PP_PAGE = 40; // families shown before "Show more"
  const AIP = window.TeXglassAIPreprints;
  const ppCatalogues = {}; // source id → { families, disciplines } once loaded
  const ppLoadingBy = {};
  let ppCatalogue = null; // the catalogue of the source shown in the dialog
  let ppShown = PP_PAGE;
  let ppBusy = false;

  function ppSay(text, warn) {
    ppMessage.textContent = text;
    ppMessage.classList.toggle('warn', !!warn);
  }

  /** The catalogue's text as HTML: GitHub math ($`…`$) through KaTeX, and only <i>, <b>, <sub>, <sup> kept. */
  function richText(text) {
    const esc = (t) => t.replace(/&(?![a-z]+;|#\d+;)/gi, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/&lt;(\/?)(i|b|em|sub|sup)&gt;/g, '<$1$2>');
    return String(text || '').split(/\$`([\s\S]*?)`\$/).map((part, i) => {
      if (i % 2 === 0) return esc(part);
      if (window.katex) {
        try { return katex.renderToString(part, { throwOnError: false, output: 'html' }); } catch (e) { /* fall through */ }
      }
      return '<code>' + esc(part) + '</code>';
    }).join('');
  }

  const plain = (t) => String(t || '').replace(/<[^>]+>/g, '').replace(/\$`|`\$/g, '').toLowerCase();

  function ppMatches() {
    if (!ppCatalogue) return [];
    const words = ppSearch.value.toLowerCase().split(/\s+/).filter(Boolean);
    const disc = ppDiscipline.value;
    const out = [];
    for (const f of ppCatalogue.families) {
      if (disc && f.discipline !== disc) continue;
      if (!words.length) {
        out.push({ family: f, manuscripts: f.manuscripts });
        continue;
      }
      const head = f._head || (f._head = plain(`${f.number} ${f.title} ${f.description}`));
      const headHit = words.every((w) => head.includes(w));
      const ms = f.manuscripts.filter((m) => {
        const t = m._text || (m._text = plain(`${m.title} ${m.abstract} ${m.folder}`) + ' ' + head);
        return words.every((w) => t.includes(w));
      });
      if (headHit || ms.length) out.push({ family: f, manuscripts: headHit ? f.manuscripts : ms });
    }
    return out;
  }

  /** One manuscript as a list item: a button that opens its LaTeX, and a PDF link. */
  function preprintItem(m, meta, onError) {
    const item = document.createElement('li');
    item.className = 'preprint';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'preprint-open';
    const pdfOnly = m.source === 'anthropic' && m.tex === null; // null: GitHub confirmed there is no .tex
    btn.title = pdfOnly ? 'Only the PDF of this paper is on GitHub; TeXglass looks for its LaTeX once more' : 'Open the LaTeX source in TeXglass';
    btn.innerHTML = `<span class="preprint-title">${richText(m.title)}</span>` +
      (m.note ? ` <span class="preprint-note">${richText(m.note)}</span>` : '') +
      (meta || pdfOnly ? `<span class="arxiv-result-meta">${richText([meta, pdfOnly && 'PDF only'].filter(Boolean).join(' · '))}</span>` : '') +
      (m.abstract ? `<span class="preprint-abstract">${richText(m.abstract)}</span>` : '');
    btn.addEventListener('click', () => openPreprint(m, btn, onError));
    const pdf = document.createElement('a');
    pdf.className = 'preprint-pdf';
    pdf.href = AIP.links(m).pdf;
    pdf.target = '_blank';
    pdf.rel = 'noopener';
    pdf.textContent = 'PDF';
    pdf.title = 'The PDF on GitHub';
    item.append(btn, pdf);
    if (m.abstract) addAbstractToggle(item);
    return item;
  }

  function renderPreprints() {
    const matches = ppMatches();
    ppList.textContent = '';
    const frag = document.createDocumentFragment();
    for (const { family: f, manuscripts } of matches.slice(0, ppShown)) {
      const li = document.createElement('li');
      li.className = 'preprint-family';
      // A family of one paper by the same name needs no heading of its own.
      const bare = manuscripts.length === 1 && manuscripts[0].title === f.title && !f.description;
      if (!bare) {
        li.innerHTML = `<div class="preprint-family-head">${f.number ? `<span class="preprint-family-num">${f.number}</span>` : ''}` +
          `<span class="preprint-family-title">${richText(f.title)}</span>` +
          (f.discipline ? `<span class="preprint-discipline">${richText(f.discipline)}</span>` : '') + '</div>' +
          (f.description ? `<p class="preprint-family-desc">${richText(f.description)}</p>` : '');
      }
      const ul = document.createElement('ul');
      ul.className = 'preprint-manuscripts';
      for (const m of manuscripts) ul.appendChild(preprintItem(m));
      li.appendChild(ul);
      frag.appendChild(li);
    }
    ppList.appendChild(frag);
    if (matches.length > ppShown) {
      const more = document.createElement('button');
      more.type = 'button';
      more.className = 'preprints-more';
      more.textContent = `Show more (${matches.length - ppShown} more results)`;
      more.addEventListener('click', () => {
        ppShown += PP_PAGE * 2;
        const top = ppList.scrollTop;
        renderPreprints();
        ppList.scrollTop = top;
      });
      const li = document.createElement('li');
      li.appendChild(more);
      ppList.appendChild(li);
    }
    const papers = matches.reduce((n, x) => n + x.manuscripts.length, 0);
    if (!ppBusy) {
      const groups = ppSource.value === 'openai'
        ? ` in ${matches.length} result famil${matches.length === 1 ? 'y' : 'ies'}` : '';
      ppSay(matches.length
        ? `${papers} ${ppSource.value === 'openai' ? 'manuscript' : 'paper'}${papers === 1 ? '' : 's'}${groups}. Click one to open its LaTeX source.`
        : 'Nothing matches that search.');
    }
  }

  /** A source's catalogue, loaded once. */
  function loadPreprints(id = 'openai') {
    if (ppCatalogues[id]) return Promise.resolve(ppCatalogues[id]);
    if (!ppLoadingBy[id]) {
      ppLoadingBy[id] = AIP.loadCatalogue(id).then((cat) => (ppCatalogues[id] = cat))
        .finally(() => { delete ppLoadingBy[id]; });
    }
    return ppLoadingBy[id];
  }

  function showPpSource(id) {
    const src = AIP.source(id) || AIP.SOURCES[0];
    ppSource.value = src.id;
    ppRepo.href = src.url;
    ppRepo.textContent = `${src.full} on GitHub`;
    ppCatalogue = ppCatalogues[src.id] || null;
    ppDiscipline.replaceChildren(new Option('All disciplines', ''));
    for (const d of (ppCatalogue ? ppCatalogue.disciplines : []).slice().sort()) ppDiscipline.appendChild(new Option(d, d));
    ppDiscipline.hidden = !ppCatalogue || !ppCatalogue.disciplines.length;
    ppShown = PP_PAGE;
  }

  async function openPreprintsDialog(id) {
    if (!AIP) return;
    if (typeof id !== 'string') id = ppSource.value || 'openai';
    if (!ppDialog.open) {
      if (ppDialog.showModal) ppDialog.showModal();
      else ppDialog.setAttribute('open', '');
    }
    ppSearch.focus();
    showPpSource(id);
    if (!ppCatalogue) {
      ppList.replaceChildren();
      ppSay(`Loading the list from github.com/${AIP.source(id).full}…`);
    }
    try {
      await loadPreprints(id);
      if (ppSource.value !== id) return; // switched meanwhile
      showPpSource(id);
      renderPreprints();
    } catch (e) {
      if (ppSource.value === id) ppSay(e instanceof TypeError ? 'Could not reach GitHub from this page. Check your connection.' : e.message, true);
    }
  }

  /**
   * Open a manuscript. Errors go to onError(text) when given (the Open
   * dialog's results), otherwise to the preprints dialog.
   */
  async function openPreprint(m, btn, onError) {
    if (ppBusy) return false;
    ppBusy = true;
    if (btn) btn.disabled = true;
    const say = onError ? (t, w) => onError(t, w) : ppSay;
    const where = AIP.sourceName(m);
    const title = m.title.replace(/<[^>]+>/g, '');
    say(`Downloading “${title}” from GitHub…`);
    showStatus('Opening from GitHub…');
    let failed = null;
    try {
      const file = await AIP.openManuscript(m);
      fileHandle = null;
      load(file.source, `${m.folder}.tex`, file.images, { links: file.links, path: `${where}/${file.path}` });
      fileName.title = title;
      if (ppDialog.open) ppDialog.close();
      if (arxivDialog.open) arxivDialog.close();
      const more = file.files.length > 1 ? ` with ${file.files.length - 1} included file${file.files.length > 2 ? 's' : ''}` : '';
      flashStatus(`Opened ${file.path.split('/').pop()} from ${where}${more}`);
    } catch (e) {
      failed = e instanceof TypeError ? 'Could not reach GitHub from this page. Check your connection.' : e.message;
      showStatus('');
    } finally {
      ppBusy = false;
      if (btn) btn.disabled = false;
    }
    if (failed) {
      if (onError) onError(failed, true);
      else {
        // Show why in the list, opening it if the paper was asked for by link.
        if (!ppDialog.open) await openPreprintsDialog(m.source || 'openai');
        ppSay(failed, true);
      }
    }
    return !failed;
  }

  /** ?preprint=<folder> (openai/math) or ?preprint=anthropic:<folder>: open that manuscript straight away. */
  async function openPreprintByFolder(folder) {
    const pre = /^(openai|anthropic):(.+)$/.exec(folder);
    const id = pre ? pre[1] : 'openai';
    if (pre) folder = pre[2];
    try {
      const cat = await loadPreprints(id);
      for (const f of cat.families) for (const m of f.manuscripts) if (m.folder === folder) return openPreprint(m);
      showStatus(`There is no preprint ${folder} in ${AIP.source(id).full}.`, true);
    } catch (e) {
      showStatus(e.message, true);
    }
    return false;
  }

  /** "oai …", "anthropic …" or "ai: …" in the Open dialog: search the AI preprints. */
  async function searchAIPreprints(id, query, page = 1) {
    const run = ++searchRun;
    if (!AIP) return;
    const ids = id ? [id] : AIP.SOURCES.map((s) => s.id);
    const names = ids.map((x) => AIP.source(x).name).join(' and ');
    if (page === 1) {
      searchState = null;
      arxivResults.replaceChildren();
      showResults(false);
      arxivContent.scrollTop = 0;
    }
    arxivSay(page === 1 ? `Searching ${names}'s math preprints…` : 'Loading more…');
    arxivGo.disabled = true;
    try {
      const cats = {};
      const failed = [];
      const got = await Promise.allSettled(ids.map((x) => loadPreprints(x)));
      got.forEach((r, i) => {
        if (r.status === 'fulfilled') cats[ids[i]] = r.value;
        else failed.push({ id: ids[i], reason: r.reason });
      });
      if (run !== searchRun) return;
      if (!Object.keys(cats).length) throw got[0].reason;
      const hits = AIP.search(cats, query);
      searchState = { source: 'ai', aiSource: id, query, page, results: hits, more: hits.length > page * 25 };
      renderSearch();
      const n = hits.length;
      // Name only the collections that were searched, and the ones that could not be.
      const searched = ids.filter((x) => cats[x]).map((x) => AIP.source(x).name).join(' and ');
      const missed = failed.map((f) => {
        const why = f.reason instanceof TypeError ? 'GitHub could not be reached' : String(f.reason && f.reason.message || f.reason);
        return `${AIP.source(f.id).name}'s list could not be loaded (${why.replace(/\.$/, '')}), so it was not searched. Search again to retry.`;
      }).join(' ');
      arxivSay((n
        ? `${n.toLocaleString()} ${searched} preprint${n === 1 ? '' : 's'}${query ? ' match' + (n === 1 ? 'es' : '') : ''}. Click one to open its LaTeX source.`
        : `No ${searched} preprints match that search.`) + (missed ? ' ' + missed : ''), !n || !!missed);
    } catch (e) {
      if (run !== searchRun) return;
      const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
      arxivSay(offline ? 'Searching needs an internet connection.' : `Search failed: ${e.message || e}`, true);
    } finally {
      if (run === searchRun) arxivGo.disabled = false;
    }
  }

  /** One AI-preprint hit in the Open dialog's results. */
  function aiResult(hit, several) {
    const m = hit.manuscript;
    const f = hit.family;
    const src = AIP.source(m.source || 'openai');
    const famTitle = f.title !== m.title ? f.title : '';
    const meta = [several ? src.name : '', f.number ? `${f.number}. ${famTitle}` : famTitle, f.discipline].filter(Boolean).join(' · ');
    return preprintItem(m, meta, arxivSay);
  }

  let ppTimer = null;
  ppSearch.addEventListener('input', () => {
    clearTimeout(ppTimer);
    ppTimer = setTimeout(() => {
      ppShown = PP_PAGE;
      if (ppCatalogue) renderPreprints();
      ppList.scrollTop = 0;
    }, 120);
  });
  ppDiscipline.addEventListener('change', () => {
    ppShown = PP_PAGE;
    if (ppCatalogue) renderPreprints();
    ppList.scrollTop = 0;
  });
  ppSource.addEventListener('change', () => {
    ppDiscipline.value = '';
    ppList.scrollTop = 0;
    openPreprintsDialog(ppSource.value);
  });
  $('preprints').addEventListener('click', () => openPreprintsDialog());
  $('arxiv-ai-openai').addEventListener('click', () => openPreprintsDialog('openai'));
  $('arxiv-ai-anthropic').addEventListener('click', () => openPreprintsDialog('anthropic'));
  $('preprints-close').addEventListener('click', () => ppDialog.close());
  ppDialog.addEventListener('click', (e) => { if (e.target === ppDialog) ppDialog.close(); });
  if (!AIP) $('preprints').hidden = $('arxiv-ai-hint').hidden = true;

  function loadWelcome() {
    fileHandle = null;
    load(
      '\\section*{Welcome to TeXglass}\n' +
        'Press \\textbf{Open} above (Ctrl+K) to search arXiv, type \\texttt{github} and words to search GitHub, ' +
        'paste an arXiv id or a GitHub link, or open a \\texttt{.tex} file from this computer. You can also drop one on this page, ' +
        'or browse \\textbf{AI preprints}, the mathematical preprints of OpenAI and Anthropic, and read one here.\n\n' +
        'Math such as $\\int_0^1 x^2\\,dx = \\tfrac13$ is rendered with KaTeX.\n\n' +
        'New here? \\href{?tour}{\\textbf{Take the tour}}: a short paper with notes on what to try, from previews on hover ' +
        'to the dependency map and stepping through a proof.',
      'welcome.tex'
    );
  }

  // The tour (examples/tour.tex): a short paper that shows the features, with
  // notes on what to try. Opened by ?tour, the welcome page and the … menu.
  function loadTour() {
    fileHandle = null;
    return fetch('examples/tour.tex')
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(r.statusText))))
      .then((text) => { openingTour = true; return load(text, 'tour.tex'); })
      .catch(() => {
        showStatus('The tour could not be loaded.', true);
        return loadWelcome();
      });
  }

  /** The tour paper shows every reading aid the reader has not switched off (see featureBase). */
  function setTouring(on) {
    if (touring === on) return;
    touring = on;
    features = readFeatures();
    applyFeatures();
  }

  /** The document kept in storage (the last one opened that was not private), or the welcome page. */
  function reopenStored() {
    const last = store.get('texglass:last');
    if (!last) return loadWelcome();
    fileHandle = null;
    let lastGh = null;
    try { lastGh = JSON.parse(store.get('texglass:last-gh') || 'null'); } catch (e) { /* ignore */ }
    return load(last, store.get('texglass:last-name'), null, lastGh, store.get('texglass:last-arxiv') || null);
  }

  function start() {
    setMode(store.get('texglass:mode'));
    let lastGh = null;
    try { lastGh = JSON.parse(store.get('texglass:last-gh') || 'null'); } catch (e) { /* ignore */ }
    const last = store.get('texglass:last');
    const lastName = store.get('texglass:last-name');
    let lastArxiv = store.get('texglass:last-arxiv');
    // Older versions kept the imported filename but did not store the arXiv ID.
    if (lastArxiv === null && !lastGh && window.TeXglassArxiv) {
      const legacy = /^arXiv-(.+)\.tex$/i.exec(lastName || '');
      if (legacy) lastArxiv = TeXglassArxiv.parseId(legacy[1].replace(/-(?=\d{7}(?:v\d+)?$)/i, '/'));
    }
    const loadLast = () => load(last, lastName, null, lastGh, lastArxiv);
    // ?arxiv=2301.00001 opens that paper (a bare ?arxiv, the arXiv dialog); ?gh=<GitHub link> opens that file;
    // ?preprint=<folder> opens that manuscript from github.com/openai/math.
    const params = new URLSearchParams(location.search);
    // ?file=<file:// address>: a .tex file on this computer (the browser extension, allowed to read file URLs);
    // a bare ?open shows the dialog for choosing a file or folder from this computer.
    if (params.has('tour')) return loadTour();
    const fileUrl = params.get('file');
    if (fileUrl && Local) return openFileUrl(fileUrl);
    if (params.has('open')) {
      const done = last ? loadLast() : loadWelcome();
      showLocalDialog();
      return done;
    }
    let arxiv = params.get('arxiv');
    const gh = params.get('gh') || params.get('github');
    // ?arxiv=<the paper read last> on its own (the address bar after reading it, see
    // syncUrl): reopen it as it was left, from this browser's copy (offline too)
    // (a paper with figures only from its saved offline copy: this browser keeps no other copy of them)
    const lastSavedKey = store.get('texglass:last-saved');
    let sameArxiv = null; // ?arxiv=<the paper read last>, opened from this browser's copy
    if (arxiv && window.TeXglassArxiv && last && lastArxiv && !gh && !['goto', 'view', 'compare'].some((k) => params.has(k))
      && TeXglassArxiv.parseId(arxiv) && TeXglassArxiv.parseId(arxiv) === TeXglassArxiv.parseId(lastArxiv)
      && (store.get('texglass:last-images') === '0' || lastSavedKey)) { sameArxiv = arxiv; arxiv = null; }
    else if (arxiv && window.TeXglassArxiv) {
      urlHold = true; // the link stays in the address bar until its paper opens
      const linkOpened = (ok) => { urlHold = false; if (ok) syncUrl(); return ok; };
      if (last) loadLast();
      // &goto=Theorem 4.1 (from a cited result's preview): show that result once the paper is in
      const goto = params.get('goto');
      // &compare=v1: mark what changed since that version (src/diff.js)
      const older = params.get('compare');
      if (older && Diff) return compareArxiv(arxiv, older).then((ok) => linkOpened(ok !== false), (e) => { linkOpened(false); throw e; });
      // &view=…: the view the sharer had on screen (Read pinned items, What does this use?…)
      const view = params.get('view');
      placeSkip = !!(goto || view); // the link's place, not where this paper was left
      const keep = !goto && !view && last && lastArxiv && TeXglassArxiv.parseId(arxiv) && TeXglassArxiv.parseId(arxiv) === TeXglassArxiv.parseId(lastArxiv) ? { arxiv: lastArxiv, inst: opened } : null;
      return importArxiv(arxiv, { keep }).then((ok) => { placeSkip = false; linkOpened(ok); return ok && (goto || view) ? render().then(() => (view ? showSharedView(view) : goToNamed(goto))) : ok; }, (e) => { placeSkip = false; linkOpened(false); throw e; });
    }
    // A bare ?arxiv (the browser extension's toolbar button away from a paper)
    // opens the arXiv dialog over the last document.
    if (params.has('arxiv') && !params.get('arxiv') && window.TeXglassArxiv) {
      const done = last ? loadLast() : loadWelcome();
      showArxivDialog();
      return done;
    }
    if (gh && window.TeXglassGitHub) {
      const view = params.get('view');
      const same = !view && last && lastGh && lastGh.links && lastGh.links.view === gh;
      const keep = same ? { gh } : null;
      // a file opened at an exact branch and path (Browse my GitHub repositories): that one again
      const exact = same && lastGh.ref && lastGh.filePath ? { exact: { ref: lastGh.ref, path: lastGh.filePath, refKind: lastGh.refKind } } : undefined;
      const fetchIt = () => {
        urlHold = true;
        placeSkip = !!view;
        if (keep) keep.inst = opened; // the stand-in just loaded
        return importGitHub(gh, exact, { keep }).then((ok) => { placeSkip = false; urlHold = false; if (ok) syncUrl(); return ok && view ? render().then(() => showSharedView(view)) : ok; }, (e) => { placeSkip = false; urlHold = false; throw e; });
      };
      // the link stays in the address bar while the last paper stands in (a failed open can be reloaded)
      urlHold = true;
      // ?gh=<the file read last> (the address bar after reading it, see syncUrl), saved
      // offline: that copy, figures included (offline too); the link again if it is gone
      if (same && lastSavedKey) {
        const since = opened;
        const missed = () => {
          if (!stillAt(since)) { urlHold = false; syncUrl(); return true; } // the reader opened something else meanwhile
          loadLast();
          return fetchIt();
        };
        return openSavedKey(lastSavedKey, { quiet: true, source: last, edited: { source: last, keep }, since }).then((ok) => {
          if (ok) { urlHold = false; syncUrl(); return ok; }
          return missed();
        }, missed);
      }
      if (last) loadLast();
      // the file read last, known to have no figures: this browser's copy is all of it (offline too)
      if (same && store.get('texglass:last-images') === '0') { urlHold = false; syncUrl(); return true; }
      return fetchIt();
    }
    const preprint = params.get('preprint');
    if (preprint && window.TeXglassOpenAIMath) {
      urlHold = true;
      if (last) loadLast();
      else loadWelcome();
      return openPreprintByFolder(preprint).then((ok) => { urlHold = false; if (ok) syncUrl(); return ok; }, (e) => { urlHold = false; throw e; });
    }
    // The last paper was a saved one: open that copy, figures included (offline too).
    const lastSaved = store.get('texglass:last-saved');
    // (?arxiv=<that paper> with figures and the saved copy gone: download it again)
    const sameKeep = sameArxiv ? { arxiv: lastArxiv } : null;
    const since = opened; // what is open before the saved copy is looked up (nothing yet)
    const fallback = () => {
      if (!stillAt(since)) return true; // the reader opened something else meanwhile
      if (!(sameArxiv && store.get('texglass:last-images') !== '0')) return loadLast();
      loadLast();
      sameKeep.inst = opened;
      return importArxiv(sameArxiv, { keep: sameKeep });
    };
    if (lastSaved && last) return openSavedKey(lastSaved, { quiet: true, source: last, edited: sameKeep ? { source: last, keep: sameKeep } : null, since }).then((ok) => ok || fallback(), fallback);
    if (last) return loadLast();
    return loadWelcome();
  }

  const begin = () => Promise.resolve(start()).catch(() => {}).then(maybeCoach);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', begin);
  else begin();

  // --- an API for apps that host the viewer -----------------------------------
  // FlexTeX (a desktop editor built around this page) opens files from disk,
  // saves them and makes slides from the pins and notes through this. Each
  // handle is a File System Access file handle, or anything with getFile()
  // and createWritable(): it is watched for changes and saved in place.
  // A host with TeX on the reader's computer (FlexTeX) draws the pieces TeXglass cannot.
  function setTexFallback(fn) {
    if (texFallback) texFallback.reset();
    texFallback = null;
    if (typeof fn !== 'function' || !window.TeXglassTexFallback) {
      if (renderedDoc !== null && preview.querySelector('[data-tg-texfallback]')) {
        clearPreview(); // TeXglass's own rendering again
        render();
      }
      return;
    }
    texFallback = TeXglassTexFallback.create({
      root: preview,
      preamble: () => TeXglassTexFallback.preamble(latexOf(renderedDoc || '')) || '',
      request: (pieces) => {
        const preamble = TeXglassTexFallback.preamble(latexOf(renderedDoc || '')) || '';
        return fn(pieces.map((p) => Object.assign({ preamble }, p)));
      },
      onChange: () => {
        if (insight) insight.invalidate();
        updateRenderWarnings();
      },
    });
    texFallback.refresh();
  }

  // --- a host's own source pane beside the preview (FlexTeX) ---------------------
  // The host keeps the source in its own editor and scrolls it with the
  // preview. Places are given as a top-level block (by where it starts in the
  // source) and how far the top of the pane is through it, from its top to the
  // next block's top, so they never rest on blocks far off screen, whose
  // heights are only estimated (content-visibility).
  // (hostListeners, emit and hostDoc are near the top: rendering starts before this point)

  /** The top-level blocks the preview shows, in source order (folded ones left out). */
  function hostBlocks() {
    const list = [];
    let last = -1;
    for (const b of preview.querySelectorAll(':scope > .src-block')) {
      const s = Number(b.dataset.s);
      if (!(s > last) || !b.getClientRects().length) continue; // running backwards, or hidden
      list.push(b);
      last = s;
    }
    return list;
  }

  /** Where the top of the preview is: { at, f, top, rest, height } (see placeAt in the API). */
  function hostPlace() {
    const paneTop = previewPane.getBoundingClientRect().top;
    const rest = Math.max(0, previewPane.scrollHeight - previewPane.clientHeight - previewPane.scrollTop);
    const height = previewPane.clientHeight;
    const top = previewPane.scrollTop;
    const blocks = hostBlocks();
    if (!blocks.length) return { at: -1, f: 0, top, rest, height };
    const tops = (k) => (k < blocks.length ? blocks[k].getBoundingClientRect().top : paneTop + previewPane.scrollHeight - previewPane.scrollTop);
    const first = tops(0);
    // above the first block: the part of the source before it (the preamble, say)
    if (paneTop < first) return { at: -1, f: Math.max(0, top / Math.max(1, top + first - paneTop)), top, rest, height };
    let lo = 0;
    let hi = blocks.length - 1;
    while (lo < hi) { // the last block whose top is at or above the pane's top
      const mid = (lo + hi + 1) >> 1;
      if (tops(mid) <= paneTop + 0.5) lo = mid; // (scrollTop is whole pixels)
      else hi = mid - 1;
    }
    const y0 = tops(lo);
    const y1 = tops(lo + 1);
    return { at: Number(blocks[lo].dataset.s), f: y1 > y0 ? Math.max(0, Math.min(1, (paneTop - y0) / (y1 - y0))) : 0, top, rest, height };
  }

  /** Scroll the preview to a place given as hostPlace() gives it; toEnd (0…1) leans it towards the end. */
  function hostShow(at, f, toEnd) {
    cancelAnimationFrame(hostAim);
    readerQuiet();
    const max = () => Math.max(0, previewPane.scrollHeight - previewPane.clientHeight);
    const dest = () => {
      const blocks = hostBlocks();
      const paneTop = previewPane.getBoundingClientRect().top;
      let y;
      if (!blocks.length) y = 0;
      else if (at < 0) y = (blocks[0].getBoundingClientRect().top - paneTop + previewPane.scrollTop) * f;
      else {
        let k = blocks.findIndex((b) => Number(b.dataset.s) > at) - 1;
        if (k === -2) k = blocks.length - 1;
        if (k < 0) k = 0;
        const top = blocks[k].getBoundingClientRect().top - paneTop + previewPane.scrollTop;
        const next = k + 1 < blocks.length ? blocks[k + 1].getBoundingClientRect().top - paneTop + previewPane.scrollTop : previewPane.scrollHeight;
        y = top + (next - top) * f;
      }
      const t = Math.max(0, Math.min(1, toEnd || 0));
      return Math.max(0, Math.min(max(), y + (max() - y) * t));
    };
    previewPane.scrollTop = dest();
    hostSetTop = previewPane.scrollTop;
    // A block brought on screen gets its real height: aim again for a few frames.
    let n = 0;
    const again = () => {
      if (readerActive()) return;
      const y = dest();
      if (Math.abs(y - previewPane.scrollTop) >= 1) { readerQuiet(); previewPane.scrollTop = y; hostSetTop = previewPane.scrollTop; }
      if (++n < 4) hostAim = requestAnimationFrame(again);
    };
    hostAim = requestAnimationFrame(again);
  }

  // The reader scrolling the preview themselves (wheel, scroll keys, a swipe,
  // the scroll bar), as against the preview moving on its own (a host
  // following its editor, blocks getting their real height, a re-render).
  let readerUntil = 0;
  let readerHeld = false;
  const readerActive = () => readerHeld || Date.now() < readerUntil;
  const readerScrolls = (ms) => { readerUntil = Math.max(readerUntil, Date.now() + ms); cancelAnimationFrame(hostAim); };
  function readerQuiet() { readerUntil = 0; readerHeld = false; }
  {
    const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);
    previewPane.addEventListener('wheel', (e) => { if (e.deltaY && !e.ctrlKey && !e.metaKey) readerScrolls(400); }, { passive: true });
    previewPane.addEventListener('touchmove', () => readerScrolls(800), { passive: true });
    previewPane.addEventListener('keydown', (e) => {
      if (!SCROLL_KEYS.has(e.key) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.target.closest && e.target.closest('input, textarea, select, [contenteditable]')) return;
      readerScrolls(600);
    });
    previewPane.addEventListener('pointerdown', (e) => {
      // only the scroll bar: its gutter, or the right edge where an overlay scroll bar (no gutter) appears
      if (e.target !== previewPane) return;
      const gutter = previewPane.offsetWidth - previewPane.clientWidth - 2 * previewPane.clientLeft;
      const edge = previewPane.getBoundingClientRect().right - previewPane.clientLeft;
      if (e.clientX < edge - (gutter || 16) || e.clientX > edge) return;
      readerHeld = true;
      readerScrolls(400);
    }, { passive: true });
    // The press ends, however it ends: a lost pointerup must not leave every later scroll counted as the reader's.
    const release = () => {
      if (!readerHeld) return;
      readerHeld = false;
      readerUntil = Date.now() + 200;
    };
    window.addEventListener('pointerup', release, { passive: true });
    window.addEventListener('pointercancel', release, { passive: true });
    window.addEventListener('blur', release);
    window.addEventListener('mousemove', (e) => { if (readerHeld && !(e.buttons & 1)) release(); }, { passive: true });
    previewPane.addEventListener('scroll', () => {
      if (!hostListeners.scroll.size) return;
      const reader = readerActive();
      if (reader) readerUntil = Math.max(readerUntil, Date.now() + 150); // a glide after the input carries on
      emit('scroll', { reader });
    }, { passive: true });
    // A click in the paper (in Preview, not on a link or control): where it is in the source.
    preview.addEventListener('click', (e) => {
      if (!hostListeners.pick.size || mode === 'edit' || String(window.getSelection())) return;
      // The blocks' offsets belong to the rendered source: while a newer one waits to render they point elsewhere.
      if (renderedDoc !== doc) return;
      if (e.target.closest('a, button, input, textarea, select, summary, .fold-toggle, [role="button"]')) return;
      const block = e.target.closest('#preview > .src-block');
      if (block) emit('pick', { at: Number(block.dataset.s) + caretFor(block, e) });
    });
  }

  /** The host's editor changed the source: show it (dirty, rendered after a pause). */
  function hostSetSource(text) {
    text = String(text).replace(/\r\n?/g, '\n');
    if (text === doc) return;
    closeEditor(false);
    hostDoc = doc = text;
    setDirty(true);
    rememberSoon();
    clearTimeout(renderTimer);
    renderTimer = setTimeout(render, 120);
  }
  /** Tell the host about a source it did not give (opened, reloaded, edited in the page), before it renders. */
  function hostSourceChanged() {
    if (doc === hostDoc || !hostListeners.source.size) return;
    hostDoc = doc;
    emit('source', doc);
  }

  window.TeXglassViewer = Object.freeze({
    version: 2, // 2: a host's own source pane (setSource, on, placeAt, showPlace…)
    openHandle: (handle) => openHandle(handle),
    save: () => save(),
    dirty: () => dirty,
    source: () => doc,
    name: () => fileName.textContent,
    /** Show this source in place of the open one, keeping the scroll (as live reload does). */
    reshow: (text) => reshow(String(text)),
    setMode: (m) => setMode(m),
    insight: () => insight,
    margin: () => margin,
    /** The scratch pad beside the paper (src/scratchpad.js), or null. */
    scratch: () => scratch,
    /** The document's labels: { key: { num, kindName } }, as \ref shows them. */
    labels: () => lastLabels,
    /** The open paper's highlights and notes (src/margin.js records). */
    notes: () => (paper ? paper.record.notes.slice() : []),
    /**
     * Let the host draw what TeXglass cannot (src/texfallback.js): fn(pieces) is
     * called after each render with the formulas and pictures that failed,
     * [{ key, tex, display, kind, preamble }], and resolves to one result per
     * piece ({ pdf, page, depth, fontSize } or null), for example from
     * src/texfallback-node.js's draw() in a desktop app. null turns it off.
     */
    setTexFallback: (fn) => setTexFallback(fn),
    /**
     * For a host that keeps the source in its own editor beside the preview:
     * setSource(text) shows its edits (marked unsaved, rendered after a pause);
     * on('source', fn) hears of a source it did not give (a file opened or
     * reloaded, an edit in the page), on('render', fn) of each new rendering,
     * on('scroll', fn({ reader })) of the preview scrolling, reader true when
     * the reader scrolled it themselves, and on('pick', fn({ at })) of a click
     * in the paper, at its offset in the source. on() returns a function that
     * stops listening.
     */
    setSource: (text) => hostSetSource(text),
    on: (type, fn) => {
      const set = hostListeners[type];
      if (!set || typeof fn !== 'function') throw new Error(`TeXglassViewer.on: no event "${type}"`);
      if (type === 'source') hostDoc = doc;
      set.add(fn);
      return () => set.delete(fn);
    },
    /** Where each top-level block of the preview starts in the source, in order (folded ones left out). */
    blockStarts: () => hostBlocks().map((b) => Number(b.dataset.s)),
    /**
     * Where the top of the preview is: the block (by blockStarts' offset, -1
     * above the first block) and how far through it, f from its top (0) to the
     * next block's top (1); top is how far the preview is scrolled, rest how
     * far it can still scroll down, height the height of the pane.
     */
    placeAt: () => hostPlace(),
    /** Scroll the preview to a place as placeAt gives it; toEnd (0…1) leans it towards the end. Not the reader's scroll. */
    showPlace: (at, f, toEnd) => hostShow(Number(at), Math.max(0, Math.min(1, Number(f) || 0)), Number(toEnd) || 0),
    /** The viewer's syntax colouring and completion (src/editor.js) on a host's textarea: { refresh(), close() }. */
    editorAids: (textarea) => (window.TeXglassEditor ? TeXglassEditor.attach(textarea, editorOptions) : { refresh() {}, close() {} }),
    /** Render a piece of LaTeX with the document's preamble: a promise of HTML. */
    renderTex: (tex) => {
      const at = doc.indexOf('\\begin{document}');
      const preamble = at >= 0 ? doc.slice(0, at) : '';
      return Promise.resolve(TeXglass.render(`${preamble}\\begin{document}\n${String(tex)}\n\\end{document}`).html);
    },
  });

  // Keep the viewer's files and KaTeX in the browser's cache (sw.js), so the
  // site opens and renders offline after one visit. Only on a web page: the
  // arXiv extension bundles the viewer and is offline already.
  if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('sw.js').catch(() => {});
    });
  }
})();
