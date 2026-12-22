/*
 * Settings: switch TeXglass's reading aids on or off, in the web viewer, the
 * browser extension (its viewer and the Overleaf preview) and the VS Code
 * preview. One list of features, one panel, kept per browser (localStorage)
 * or, in VS Code, as texglass.* settings.
 *
 *   const prefs = TeXglassFeatures.read(store);         // { refPreviews: true, ... }
 *   TeXglassFeatures.write(store, 'citeLookup', false);
 *   TeXglassFeatures.on(prefs, 'citedResults');          // false when a feature it needs is off
 *   TeXglassFeatures.previewKind(a);                     // which setting a hovered link's preview falls under
 *   TeXglassFeatures.insightParts(prefs);                // { map, notation, uses, words } for insight.setFeatures
 *   const panel = TeXglassFeatures.panel({
 *     get: () => prefs,                                  // the current values
 *     set: (id, on) => { ... },                          // the reader changed one
 *     saved: () => prefs,                                // optional: the values as kept, when get() shows others for now
 *     notice: () => 'text',                              // optional: a line under the intro ('' for none)
 *     presets: true,                                     // optional: Reader / Student / Author / Everything on top
 *     ids: [...],                                        // optional: only these (default: all)
 *     web: false,                                        // optional: leave out the web-only ones (VS Code)
 *     footer: element,                                   // optional: added under the list
 *     contrast: {                                        // optional: the Contrast slider (src/contrast.js)
 *       levels: TeXglassContrast.LEVELS,                 //   [{ id, n, label }], softest first
 *       get: () => 'standard', set: (id) => { ... },
 *     },
 *     notes: {                                           // optional: the "Your notes" section, to clear them
 *       canClearPaper: () => true,                       //   a paper with notes is open
 *       summary: (scope) => '…',                         //   'paper' | 'all': what there is (or a promise of it)
 *       clear: (scope, parts) => promise of a message,   //   parts { notes, pins, progress }
 *     },
 *   });
 *   panel.open(); panel.refresh(); panel.close();
 *
 * Each feature keeps the key it had before Settings existed (notation on hover,
 * highlights and notes, reading progress, the handwritten look), so earlier
 * choices carry over; the rest are kept as texglass:feature-<id> = '1' or '0'.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TeXglassFeatures = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // section: where Settings lists it (SECTIONS); needs: the feature this one works through
  // (shown dimmed while that one is off); vscode: its texglass.* setting (handwriting is
  // texglass.previewStyle); web: only in the web viewer and the browser extension's viewer
  const LIST = [
    { id: 'refPreviews', section: 'reading', label: 'Previews of references',
      hint: 'Rest on a link to a theorem, equation, section or figure to see it without leaving your place.',
      vscode: 'previews.references' },
    { id: 'footnotePreviews', section: 'reading', label: 'Footnote previews',
      hint: 'Rest on a footnote mark to read the footnote.', vscode: 'previews.footnotes' },
    { id: 'citePreviews', section: 'reading', label: 'Citation previews',
      hint: 'Rest on a citation to see its bibliography entry and where else it is cited; rest on a number in the reference list to see every place that cites it.', vscode: 'previews.citations' },
    { id: 'notationHover', section: 'reading', label: 'Notation on hover',
      hint: 'Rest on a formula to see where its symbols are defined.',
      key: 'texglass:notationHover', yes: 'on', no: 'off', vscode: 'notationHover' },
    { id: 'notationIndex', section: 'reading', label: 'Notation index',
      hint: 'The Notation tab of the side panel.', vscode: 'notationIndex' },
    { id: 'dependencyMap', section: 'reading', label: 'Dependency map',
      hint: 'The Map tab, the larger map (M) and “Uses / Used in” under previews.', vscode: 'dependencyMap' },
    { id: 'usesButtons', section: 'reading', label: '“What does this use?” buttons',
      hint: 'A button by each result that lights up what it rests on.', vscode: 'whatDoesThisUse' },
    { id: 'proofSteps', section: 'reading', label: 'Step through proofs',
      hint: 'A “Step through” button by each proof shows it one sentence at a time.',
      vscode: 'stepThroughProofs' },
    { id: 'assistant', section: 'reading', label: 'AI assistant', web: true,
      hint: 'The droid button in the lower right corner: a chat with your own AI account (API key or Ollama) that reads the paper and can write notes and slides. Off hides the button.' },
    { id: 'handwriting', section: 'reading', label: 'Handwritten notes look', off: true,
      hint: 'Notes on squared paper, or chalk on a board in the dark theme. Also the pen button.',
      key: 'texglass:look', yes: 'notes', no: 'standard', vscode: 'previewStyle' },
    { id: 'handFont', section: 'reading', label: 'In my own handwriting', needs: 'handwriting', web: true, off: true,
      hint: 'Write the handwritten look in the handwriting font you made in the scratch pad (⋯ → Make my handwriting font…), or in a font file you loaded there (⋯ → Load a font file…). Characters you have not written, or all of them until you make one, stay in the usual hand.',
      key: 'texglass:hand-font', yes: '1', no: '0' },

    { id: 'notes', section: 'notes', label: 'Highlights and notes',
      hint: 'Select text to highlight it or write a note in the margin.',
      key: 'texglass:study', yes: '1', no: '0', vscode: 'studyTools' },
    { id: 'pins', section: 'notes', label: 'Pins', web: true,
      hint: 'The Pinned button in the toolbar and the Pins tab. While this is off they still appear once something in the paper is pinned.' },
    { id: 'progress', section: 'notes', label: 'Reading progress',
      hint: 'A marker by each result to note how far you have read it; progress shows in Contents and on the map.',
      key: 'texglass:progress', yes: '1', no: '0', vscode: 'readingProgress' },
    { id: 'authorTools', section: 'notes', label: 'Slides and tools for authors', web: true,
      hint: 'Slides… (make slides beside the paper) and Copy AI prompt for authors in the … menu.' },

    { id: 'citeLookup', section: 'advanced', label: 'Look up cited papers online', needs: 'citePreviews',
      hint: 'Add the cited paper’s title, authors and abstract, found on DataCite, Crossref and arXiv, and a button to open it in TeXglass. The citation is sent to those services.',
      vscode: 'citationLookup' },
    { id: 'citedResults', section: 'advanced', label: 'Cited theorems', needs: 'citeLookup',
      hint: '“[12, Theorem 4.1]” shows that theorem, from the cited paper’s source on arXiv.',
      vscode: 'citedTheoremPreviews' },
    { id: 'hypotheses', section: 'advanced', label: 'Hypothesis checker', needs: 'refPreviews',
      hint: 'A result cited in a proof previews as its hypotheses, each with a box to tick, and its conclusion.',
      vscode: 'hypothesisChecker' },
    { id: 'proseDefinitions', section: 'advanced', label: 'Symbols introduced in words',
      hint: 'Also find symbols the text defines in words (“let X be”, “denote by X”), for notation on hover and the notation index.',
      vscode: 'notationFromText' },
    { id: 'copyMath', section: 'advanced', label: 'Click a formula to copy its LaTeX',
      hint: 'A click on a formula copies its source.', vscode: 'clickToCopyMath' },
    { id: 'aiApps', section: 'advanced', label: 'AI apps on this computer (MCP)', web: true, off: true,
      hint: 'Let Claude Desktop, Cursor, VS Code and other AI apps use this tab through “npx texglass mcp”, with your own subscription. TeXglass asks before the app reads the paper, changes anything or sees your notes.' },
  ];
  const SECTIONS = [
    { id: 'reading', label: 'Reading' },
    { id: 'notes', label: 'Notes and sync' },
    { id: 'advanced', label: 'Advanced', folded: true },
  ];

  // Presets: a bundle of switches for a kind of reader. Picking one sets every switch
  // it names; the look (handwriting, handFont) and AI apps on this computer are left alone.
  // A new browser starts from Reader (see read's `base`): the paper, Contents and
  // Search, with previews on hover, and nothing else on screen.
  const READER = ['refPreviews', 'footnotePreviews', 'citePreviews', 'citeLookup', 'citedResults',
    'notationHover', 'proseDefinitions', 'copyMath', 'notes'];
  const STRUCTURE = ['notationIndex', 'dependencyMap', 'usesButtons', 'pins', 'assistant'];
  const PRESETS = [
    { id: 'reader', label: 'Reader', on: READER,
      hint: 'Just the paper, Contents, Search and the scratch pad, with previews and notation on hover.' },
    { id: 'student', label: 'Student', on: [...READER, ...STRUCTURE, 'hypotheses', 'progress', 'proofSteps'],
      hint: 'Also the map, the notation index, pins, “What does this use?”, reading progress, step-by-step proofs and the AI assistant.' },
    { id: 'author', label: 'Author', on: [...READER, ...STRUCTURE, 'authorTools'],
      hint: 'Also the map, the notation index, pins, “What does this use?”, the AI assistant, slides and the AI prompt for authors.' },
    { id: 'everything', label: 'Everything', on: null,
      hint: 'Every reading aid on.' },
  ];
  const PRESET_IDS = LIST.filter((f) => f.id !== 'handwriting' && f.id !== 'handFont' && f.id !== 'aiApps').map((f) => f.id);
  const PRESET_BY_ID = new Map(PRESETS.map((p) => [p.id, p]));

  /** A preset's switches: { refPreviews: true, pins: false, … } (null: no such preset). */
  function presetValues(id) {
    const p = PRESET_BY_ID.get(id);
    if (!p) return null;
    const out = {};
    for (const f of PRESET_IDS) out[f] = !p.on || p.on.includes(f);
    return out;
  }

  /** The preset the switches match, or null (the reader's own mix). */
  function presetOf(prefs) {
    for (const p of PRESETS) {
      const v = presetValues(p.id);
      if (PRESET_IDS.every((f) => !!(prefs && prefs[f]) === v[f])) return p.id;
    }
    return null;
  }

  const BY_ID = new Map(LIST.map((f) => [f.id, f]));

  const keyOf = (f) => f.key || 'texglass:feature-' + f.id;
  const defaultOf = (f) => !f.off;

  /**
   * Every feature's value from a { get(k) } store. `base`, a preset's id, gives the
   * value of a switch the reader never changed (without it: everything but the
   * handwritten look and AI apps on, as before presets).
   */
  function read(store, base) {
    const out = {};
    const preset = base ? presetValues(base) : null;
    for (const f of LIST) {
      let v = null;
      try { v = store && store.get(keyOf(f)); } catch (e) { v = null; }
      const yes = f.yes || '1';
      const no = f.no || '0';
      out[f.id] = v === yes ? true : v === no ? false : preset && f.id in preset ? preset[f.id] : defaultOf(f);
    }
    return out;
  }

  /** Keep one feature's value in a { set(k, v) } store. */
  function write(store, id, on) {
    const f = BY_ID.get(id);
    if (!f || !store) return;
    try { store.set(keyOf(f), on ? (f.yes || '1') : (f.no || '0')); } catch (e) { /* storage unavailable */ }
  }

  /** Whether a feature is on, counting the ones it needs. */
  function on(prefs, id) {
    const f = BY_ID.get(id);
    if (!f) return true;
    if (prefs && prefs[id] === false) return false;
    if (prefs && prefs[id] === undefined && !defaultOf(f)) return false;
    return f.needs ? on(prefs, f.needs) : true;
  }

  /** The setting a hovered link's preview falls under. */
  function previewKind(a) {
    if (a && a.closest) {
      if (a.closest('sup.fn')) return 'footnotePreviews';
      if (a.closest('.cite')) return 'citePreviews';
    }
    return 'refPreviews';
  }

  /** What insight.setFeatures takes. */
  function insightParts(prefs) {
    return {
      map: on(prefs, 'dependencyMap'),
      notation: on(prefs, 'notationIndex'),
      uses: on(prefs, 'usesButtons'),
      words: on(prefs, 'proseDefinitions'),
    };
  }

  /** What sidePanel's setTabs takes. */
  function sideTabs(prefs) {
    return { deps: on(prefs, 'dependencyMap'), notation: on(prefs, 'notationIndex') };
  }

  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  /** The Settings dialog. See the top of the file. */
  function panel(o) {
    const doc = o.document || document;
    const ids = o.ids ? LIST.filter((f) => o.ids.includes(f.id)) : LIST.filter((f) => !(f.web && o.web === false));
    const dialog = doc.createElement('dialog');
    dialog.className = 'features-dialog';
    dialog.setAttribute('aria-labelledby', 'features-title');
    const presets = !!o.presets;
    let html = '<div class="features-head"><h2 id="features-title">Settings</h2>' +
      '<button type="button" class="features-close" aria-label="Close">×</button></div>' +
      `<p class="features-intro">${presets ? 'Start from a preset, then switch' : 'Switch'} TeXglass’s reading aids on or off. Choices are kept for every paper.</p>` +
      '<p class="features-notice" role="note" hidden></p>' +
      '<div class="features-list">';
    if (presets) html += PRESETS_HTML;
    const row = (f) => `<label class="feature" data-feature="${f.id}"><input type="checkbox" data-id="${f.id}">` +
      `<span class="feature-text"><span class="feature-label">${esc(f.label)}</span>` +
      `<span class="feature-hint">${esc(f.hint)}</span></span></label>`;
    for (const sec of SECTIONS) {
      const mine = ids.filter((f) => f.section === sec.id);
      if (sec.folded) {
        if (mine.length) {
          html += `<details class="features-advanced" data-section="${sec.id}"><summary>${esc(sec.label)}</summary>` +
            '<p class="feature-hint features-advanced-intro">Rarely changed: what previews look up online, and smaller aids.</p>' +
            mine.map(row).join('') + '</details>';
        }
        continue;
      }
      if (mine.length) html += `<fieldset data-section="${sec.id}"><legend>${esc(sec.label)}</legend>${mine.map(row).join('')}</fieldset>`;
      if (sec.id === 'reading' && o.contrast) html += contrastHtml(o.contrast.levels);
      if (sec.id === 'notes' && o.notes) html += CLEAR_HTML;
    }
    html += '</div><div class="features-foot">' +
      (presets ? '' : '<button type="button" class="features-reset">Turn everything back on</button>') +
      '<button type="button" class="features-done primary">Done</button></div>';
    dialog.innerHTML = html;
    if (o.footer) dialog.querySelector('.features-foot').before(o.footer);
    (o.container || doc.body).appendChild(dialog);

    const contrast = o.contrast ? contrastSection(dialog, o.contrast) : null;
    function refresh() {
      if (clearing) clearing.refresh();
      if (contrast) contrast.refresh();
      // the switches as kept, not as shown for now (the tour paper shows everything)
      const prefs = (o.saved ? o.saved() : o.get()) || {};
      const note = dialog.querySelector('.features-notice');
      const notice = o.notice ? o.notice() : '';
      note.textContent = notice || '';
      note.hidden = !notice;
      if (presets) {
        const now = presetOf(prefs);
        dialog.querySelectorAll('input[name="tg-preset"]').forEach((r) => { r.checked = r.value === now; });
        dialog.querySelector('.presets-custom').hidden = !!now;
      }
      dialog.querySelectorAll('input[data-id]').forEach((box) => {
        const f = BY_ID.get(box.dataset.id);
        box.checked = prefs[f.id] === undefined ? defaultOf(f) : !!prefs[f.id];
        const blocked = f.needs && !on(prefs, f.needs);
        box.closest('.feature').classList.toggle('feature-blocked', !!blocked);
        box.closest('.feature').title = blocked ? `Works through “${BY_ID.get(f.needs).label}”, which is off` : '';
      });
    }
    dialog.addEventListener('change', (e) => {
      const pick = e.target.closest('input[name="tg-preset"]');
      if (pick) {
        // every switch the preset names is written, also those already showing its value
        // (they may only show it for now, as on the tour paper), so the choice is kept whole
        const want = presetValues(pick.value);
        for (const f of ids) if (f.id in want) o.set(f.id, want[f.id]);
        refresh();
        return;
      }
      const box = e.target.closest('input[data-id]');
      if (!box) return;
      o.set(box.dataset.id, box.checked);
      refresh();
    });
    const close = () => { if (dialog.open) dialog.close(); else dialog.removeAttribute('open'); };
    dialog.querySelector('.features-close').addEventListener('click', close);
    dialog.querySelector('.features-done').addEventListener('click', close);
    dialog.querySelector('.features-reset')?.addEventListener('click', () => {
      const prefs = o.get() || {};
      for (const f of ids) {
        if (f.off) continue; // a look, not a reading aid
        if (prefs[f.id] === false) o.set(f.id, true);
      }
      refresh();
    });
    dialog.addEventListener('click', (e) => { if (e.target === dialog) close(); }); // the backdrop
    const clearing = o.notes ? clearSection(dialog, o.notes) : null;

    return {
      element: dialog,
      open() {
        refresh();
        if (dialog.open) return;
        if (typeof dialog.showModal === 'function') dialog.showModal();
        else dialog.setAttribute('open', '');
        const first = dialog.querySelector('input[name="tg-preset"]:checked, input[name="tg-preset"], input[data-id]');
        if (first) first.focus();
      },
      close,
      refresh,
      isOpen: () => dialog.open || dialog.hasAttribute('open'),
    };
  }

  // --- presets ---------------------------------------------------------------------------
  // At the top of the web viewer's Settings: one radio button per preset; none is
  // ticked while the switches are the reader's own mix.
  const PRESETS_HTML = '<fieldset class="features-presets"><legend>Presets</legend><div class="presets">' +
    PRESETS.map((p) => `<label class="preset"><input type="radio" name="tg-preset" value="${p.id}">` +
      `<span class="feature-text"><span class="feature-label">${esc(p.label)}</span><span class="feature-hint">${esc(p.hint)}</span></span></label>`).join('') +
    '</div><p class="feature-hint presets-custom" hidden>Your own mix: a switch below differs from every preset.</p></fieldset>';

  // --- contrast ------------------------------------------------------------------------
  // A five-step slider, Softest … Highest, Standard in the middle (src/contrast.js does
  // the colours). It applies at once, to every theme and look.

  function contrastHtml(levels) {
    const mid = levels.findIndex((l) => l.n === 0);
    return '<fieldset class="features-contrast"><legend>Contrast</legend>' +
      '<div class="contrast-head"><label class="feature-label" for="tg-contrast-range">Text and page</label>' +
      '<output class="contrast-value" for="tg-contrast-range"></output></div>' +
      '<div class="contrast-control"><span aria-hidden="true">Softer</span>' +
      `<input type="range" id="tg-contrast-range" min="0" max="${levels.length - 1}" step="1" value="${mid}" list="tg-contrast-steps">` +
      '<span aria-hidden="true">Higher</span></div>' +
      `<datalist id="tg-contrast-steps">${levels.map((l, i) => `<option value="${i}" label="${esc(l.label)}"></option>`).join('')}</datalist>` +
      '<p class="feature-hint">Softer is easier on the eyes for long reading; higher helps in bright light or on a dim screen. ' +
      'It applies to the light and dark themes and the handwritten look. Printing is not changed.</p>' +
      '<button type="button" class="contrast-reset">Back to standard</button></fieldset>';
  }

  function contrastSection(dialog, c) {
    const levels = c.levels;
    const range = dialog.querySelector('#tg-contrast-range');
    const value = dialog.querySelector('.contrast-value');
    const reset = dialog.querySelector('.contrast-reset');
    const mid = levels.findIndex((l) => l.n === 0);
    function show(i) {
      const l = levels[i] || levels[mid];
      range.value = String(i);
      range.setAttribute('aria-valuetext', l.label);
      value.textContent = l.label;
      reset.hidden = i === mid;
    }
    function refresh() {
      const i = levels.findIndex((l) => l.id === c.get());
      show(i < 0 ? mid : i);
    }
    range.addEventListener('input', () => {
      const i = +range.value;
      show(i);
      c.set(levels[i].id);
    });
    reset.addEventListener('click', () => { show(mid); c.set(levels[mid].id); range.focus(); });
    return { refresh };
  }

  // --- clearing the reader's notes ---------------------------------------------------------
  // Two buttons under the switches. Each asks first, in place (no browser
  // confirm(), which VS Code's webview does not show), with a box for each kind
  // of thing to clear, all ticked. The host does the clearing (see
  // TeXglassNotesSync.clear, which makes it reach every synced device).

  const CLEAR_KINDS = [
    { part: 'notes', label: 'Highlights and notes', hint: 'Also handwritten notes and pinned passages.' },
    { part: 'pins', label: 'Pins and the map', hint: 'Pins, pin sets, the reading order and pin notes, and what you moved, hid or linked on the dependency map.' },
    { part: 'progress', label: 'Reading progress', hint: 'Also the boxes ticked in the hypothesis checker.' },
  ];
  const CLEAR_HTML = '<fieldset class="features-clear"><legend>Your notes</legend>' +
    '<p class="clear-intro">Clearing also takes them off the other devices you sync with, and cannot be undone. Export them first to keep a copy.</p>' +
    '<div class="clear-buttons"><button type="button" data-scope="paper">Clear notes in this paper…</button>' +
    '<button type="button" data-scope="all">Clear all TeXglass notes…</button></div>' +
    '<div class="clear-confirm" role="group" aria-labelledby="clear-title" hidden>' +
    '<p class="clear-title" id="clear-title"></p><p class="clear-summary"></p>' +
    CLEAR_KINDS.map((k) => `<label class="feature"><input type="checkbox" data-part="${k.part}" checked>` +
      `<span class="feature-text"><span class="feature-label">${esc(k.label)}</span><span class="feature-hint">${esc(k.hint)}</span></span></label>`).join('') +
    '<div class="clear-actions"><button type="button" class="clear-cancel">Cancel</button>' +
    '<button type="button" class="clear-go danger">Clear</button></div></div>' +
    '<p class="clear-done" role="status" aria-live="polite"></p></fieldset>';

  /** Wire the "Your notes" section of the Settings dialog. */
  function clearSection(dialog, notes) {
    const box = dialog.querySelector('.features-clear');
    const buttons = box.querySelector('.clear-buttons');
    const confirm = box.querySelector('.clear-confirm');
    const title = box.querySelector('.clear-title');
    const summary = box.querySelector('.clear-summary');
    const go = box.querySelector('.clear-go');
    const done = box.querySelector('.clear-done');
    const paperBtn = buttons.querySelector('[data-scope="paper"]');
    let scope = null;
    let asked = 0;

    function hide() {
      scope = null;
      confirm.hidden = true;
      buttons.hidden = false;
    }
    function refresh() {
      const can = !notes.canClearPaper || !!notes.canClearPaper();
      paperBtn.disabled = !can;
      paperBtn.title = can ? '' : 'Open a paper first';
      if (scope === 'paper' && !can) hide();
    }
    function parts() {
      const out = {};
      confirm.querySelectorAll('input[data-part]').forEach((b) => { out[b.dataset.part] = b.checked; });
      return out;
    }
    function updateGo() {
      const p = parts();
      go.disabled = !Object.values(p).some(Boolean);
    }
    buttons.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-scope]');
      if (!b || b.disabled) return;
      scope = b.dataset.scope;
      done.textContent = '';
      title.textContent = scope === 'paper'
        ? 'Clear what you made in this paper?'
        : 'Clear what you made in every paper?';
      go.textContent = scope === 'paper' ? 'Clear this paper' : 'Clear everything';
      summary.textContent = '';
      const n = ++asked;
      Promise.resolve(notes.summary ? notes.summary(scope) : '').then((text) => {
        if (n === asked) summary.textContent = text || '';
      }, () => {});
      confirm.querySelectorAll('input[data-part]').forEach((x) => { x.checked = true; }); // all ticked each time
      buttons.hidden = true;
      confirm.hidden = false;
      updateGo();
      go.focus();
    });
    confirm.addEventListener('change', updateGo);
    box.querySelector('.clear-cancel').addEventListener('click', () => { hide(); paperBtn.focus(); });
    go.addEventListener('click', async () => {
      if (!scope || go.disabled) return;
      const what = scope;
      go.disabled = true;
      done.textContent = 'Clearing…';
      let msg;
      try {
        msg = await notes.clear(what, parts());
      } catch (err) {
        msg = 'Nothing was cleared: ' + ((err && err.message) || err);
      }
      hide();
      done.textContent = msg || 'Cleared.';
      refresh();
    });
    return { refresh, hide };
  }

  /** "3 highlights and notes, 2 pins, …" from TeXglassNotesSync.counts (papers: how many). */
  function describeNotes(c, papers) {
    const n = (k, one, many) => (k ? `${k} ${k === 1 ? one : many}` : '');
    const bits = [
      n(c.notes, 'highlight or note', 'highlights and notes'),
      n(c.pins, 'pin', 'pins'),
      n(c.sets, 'pin set', 'pin sets'),
      n(c.progress, 'result with reading progress', 'results with reading progress'),
      n(c.checks, 'ticked hypothesis', 'ticked hypotheses'),
      n(c.map, 'change to the map', 'changes to the map'),
    ].filter(Boolean);
    if (!bits.length) return papers === undefined ? 'You have made nothing on this paper yet.' : 'Nothing on this device yet.';
    const list = bits.length > 1 ? bits.slice(0, -1).join(', ') + ' and ' + bits[bits.length - 1] : bits[0];
    return papers === undefined ? `This paper has ${list}.` : `${list} in ${papers} paper${papers === 1 ? '' : 's'}.`.replace(/^./, (ch) => ch.toUpperCase());
  }

  // The gear for a toolbar button.
  const ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15.2a3.2 3.2 0 1 0 0-6.4 3.2 3.2 0 0 0 0 6.4Z" fill="none" stroke="currentColor" stroke-width="1.8"/>' +
    '<path d="M19.4 13.5a7.6 7.6 0 0 0 0-3l2-1.6-2-3.4-2.4.9a7.6 7.6 0 0 0-2.6-1.5L14 2.5h-4l-.4 2.4A7.6 7.6 0 0 0 7 6.4l-2.4-.9-2 3.4 2 1.6a7.6 7.6 0 0 0 0 3l-2 1.6 2 3.4 2.4-.9a7.6 7.6 0 0 0 2.6 1.5l.4 2.4h4l.4-2.4a7.6 7.6 0 0 0 2.6-1.5l2.4.9 2-3.4Z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>';

  return { LIST, SECTIONS, PRESETS, presetValues, presetOf, read, write, on, previewKind, insightParts, sideTabs, panel, keyOf, describeNotes, ICON };
});
