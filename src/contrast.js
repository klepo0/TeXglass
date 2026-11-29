/*
 * TeXglass: the reader's contrast, one setting for every theme and look.
 *
 * Five steps, from Softest to Highest, with Standard (the theme as designed) in the
 * middle. A step takes the colours the page has now (light or dark, standard or the
 * handwritten notes look, whatever set them) and moves them:
 *   higher: text and accents towards black (on a light page) or white (on a dark one),
 *           the page towards white or black, rules a little towards the text, and
 *           figures are no longer dimmed in the dark theme;
 *   softer: text and accents towards the page, the page a little towards the text,
 *           rules towards the page. Text never drops below 4.5:1 against any surface it
 *           sits on (the page, the side panel, a selected tab, a theorem box, a filled
 *           button), or below what it had there, if that was less.
 * Tinted boxes (theorems, code, buttons) move with the page, so they stay told apart.
 * Only the screen changes: printing keeps its own black on white.
 *
 *   TeXglassContrast.LEVELS                       // [{ id: 'softest', n: -2, label }, ...]
 *   TeXglassContrast.read(store)                  // 'standard' when nothing is kept
 *   TeXglassContrast.write(store, 'higher')
 *   const c = TeXglassContrast.attach({ doc: document });   // web viewer, extension, Overleaf, VS Code
 *   c.set('higher'); c.get(); c.refresh();
 *   TeXglassContrast.adjust({ ink: '#1d1d1f', paper: '#fff', ... }, 1)  // pure: { ink: '#…', … }
 *
 * Kept as texglass:contrast in the browser; in VS Code as the texglass.contrast setting.
 * Shared by app.js, browser/src/overleaf-panel.js and vscode/media/preview.js.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TeXglassContrast = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const KEY = 'texglass:contrast';
  const LEVELS = [
    { id: 'softest', n: -2, label: 'Softest' },
    { id: 'softer', n: -1, label: 'Softer' },
    { id: 'standard', n: 0, label: 'Standard' },
    { id: 'higher', n: 1, label: 'Higher' },
    { id: 'highest', n: 2, label: 'Highest' },
  ];
  const BY_ID = new Map(LEVELS.map((l) => [l.id, l]));
  const levelOf = (id) => BY_ID.get(id) || BY_ID.get('standard');

  // How far each step moves: text (fg), the page (page), rules (line).
  const STEPS = {
    '-2': { fg: 0.22, page: 0.06, line: 0.4 },
    '-1': { fg: 0.11, page: 0.03, line: 0.2 },
    1: { fg: 0.35, page: 0.25, line: 0.25 },
    2: { fg: 0.65, page: 0.45, line: 0.5 },
  };

  const NAMED = ['red', 'green', 'blue', 'cyan', 'magenta', 'yellow', 'orange', 'violet', 'purple',
    'brown', 'pink', 'teal', 'olive', 'lime'];
  // Text and anything drawn like text (styles.css, vscode/media/notes.css).
  const FG = ['ink', 'muted', 'accent', 'warn', 'missing', 'hl-cmd', 'hl-env', 'hl-math', 'hl-label',
    'hl-comment', 'hl-punct', 'hl-align', 'rp-skimmed', 'rp-read', 'rp-understood', 'rp-q',
    'thm-border', 'def-border', 'pen-red', 'pencil', ...NAMED.map((n) => 'tg-' + n)];
  // Only the text itself goes all the way; quieter text (captions, pencil) and colours
  // (links, the red pen, \color) move less, so they stay quieter or keep their hue.
  const FULL = new Set(['ink']);
  // Squared paper and the notes' margin line stay in the background.
  const FAINT = new Set(['grid', 'margin-line']);
  // The page itself; the boxes and tints laid on it move by as much as the page.
  const PAGE = ['paper', 'sheet'];
  const SURFACE = ['bg', 'desk', 'toolbar', 'thm-bg', 'def-bg', 'code-bg', 'accent-soft', 'flash',
    'rp-skimmed-bg', 'rp-read-bg', 'rp-understood-bg'];
  const LINE = ['rule', 'grid', 'margin-line'];
  // Surfaces that text is drawn on, for the contrast floor.
  const TEXT_ON = ['paper', 'sheet', 'bg', 'desk', 'thm-bg', 'def-bg', 'code-bg', 'accent-soft', 'on-accent'];
  const TOKENS = [...FG, ...PAGE, ...SURFACE, ...LINE, 'on-accent'];

  // --- colours -------------------------------------------------------------------------

  /** '#abc', '#aabbcc', '#aabbccdd', 'rgb(…)', 'rgba(…)', 'color(srgb …)' as { r, g, b, a } (0–255, a 0–1), or null. */
  function parse(s) {
    s = String(s || '').trim().toLowerCase();
    let m = s.match(/^#([0-9a-f]{3,8})$/);
    if (m) {
      let h = m[1];
      if (h.length === 3 || h.length === 4) h = h.split('').map((c) => c + c).join('');
      if (h.length !== 6 && h.length !== 8) return null;
      const n = (i) => parseInt(h.slice(i, i + 2), 16);
      return { r: n(0), g: n(2), b: n(4), a: h.length === 8 ? n(6) / 255 : 1 };
    }
    m = s.match(/^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/);
    if (m) return { r: +m[1], g: +m[2], b: +m[3], a: alpha(m[4]) };
    m = s.match(/^color\(srgb\s+([\d.e-]+)\s+([\d.e-]+)\s+([\d.e-]+)(?:\s*\/\s*([\d.]+%?))?\s*\)$/);
    if (m) return { r: m[1] * 255, g: m[2] * 255, b: m[3] * 255, a: alpha(m[4]) };
    if (s === 'white') return { r: 255, g: 255, b: 255, a: 1 };
    if (s === 'black') return { r: 0, g: 0, b: 0, a: 1 };
    return null;
  }
  function alpha(v) {
    if (v === undefined) return 1;
    return /%$/.test(v) ? parseFloat(v) / 100 : +v;
  }
  const clamp = (v) => Math.max(0, Math.min(255, v));
  function css(c) {
    const h = (v) => Math.round(clamp(v)).toString(16).padStart(2, '0');
    const base = '#' + h(c.r) + h(c.g) + h(c.b);
    return c.a >= 1 ? base : base + h(c.a * 255);
  }
  const mix = (a, b, t) => ({ r: a.r + (b.r - a.r) * t, g: a.g + (b.g - a.g) * t, b: a.b + (b.b - a.b) * t, a: a.a });
  function luminance(c) {
    const ch = (v) => { v = clamp(v) / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * ch(c.r) + 0.7152 * ch(c.g) + 0.0722 * ch(c.b);
  }
  /** The WCAG contrast ratio of two colours (alpha ignored). */
  function ratio(x, y) {
    const [a, b] = [luminance(x), luminance(y)];
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  }

  /**
   * The page's colours at a contrast step. colors: { ink, paper, … } as CSS colour
   * strings (any token missing or transparent is left alone); n: -2 … 2 (or a level id).
   * Returns { token: '#rrggbb[aa]' } for the tokens it changes, plus 'img-filter' when
   * figures should no longer be dimmed.
   */
  function adjust(colors, n) {
    if (typeof n === 'string') n = levelOf(n).n;
    const step = STEPS[n];
    const out = {};
    if (!step) return out;
    const c = {};
    for (const k of TOKENS) {
      const v = parse(colors[k]);
      if (v && v.a > 0) c[k] = v;
    }
    const paper = c.paper || c.sheet;
    const ink = c.ink;
    if (!paper || !ink) return out;
    const dark = luminance(paper) < luminance(ink);
    const white = { r: 255, g: 255, b: 255, a: 1 };
    const black = { r: 0, g: 0, b: 0, a: 1 };
    const up = n > 0;
    // the page
    const pageTo = up ? (dark ? black : white) : ink;
    const newPaper = mix(paper, pageTo, step.page);
    const shift = { r: newPaper.r - paper.r, g: newPaper.g - paper.g, b: newPaper.b - paper.b };
    const moved = (v) => ({ r: clamp(v.r + shift.r), g: clamp(v.g + shift.g), b: clamp(v.b + shift.b), a: v.a });
    const after = {}; // each surface, as it will be
    for (const k of PAGE) if (c[k]) after[k] = mix(c[k], pageTo, step.page);
    for (const k of SURFACE) if (c[k]) after[k] = moved(c[k]);
    if (c['on-accent']) after['on-accent'] = up ? mix(c['on-accent'], dark ? black : white, step.page) : c['on-accent'];
    for (const k of Object.keys(after)) out[k] = css(after[k]);
    // text: checked against every surface text sits on (the page, the side panel's
    // background, a selected tab's tint, theorem and code boxes, filled buttons)
    const under = TEXT_ON.filter((k) => after[k] && c[k].a >= 1);
    for (const k of FG) {
      const v = c[k];
      if (!v) continue;
      const want = under.map((s) => [after[s], Math.min(4.55, ratio(v, c[s]))]); // never below 4.5:1, or what it had
      const ok = (w) => want.every(([bg, floor]) => ratio(w, bg) >= floor);
      const to = up ? (dark ? white : black) : newPaper;
      const t = up ? (FULL.has(k) ? step.fg : step.fg * 0.6) : step.fg;
      let w = mix(v, to, t);
      if (!ok(w)) {
        // as far as the floors allow; if the moved surfaces alone take it under, a touch
        // away from the page instead
        const towards = ok(v);
        const dest = towards ? to : (dark ? white : black);
        let lo = towards ? 0 : 1; // lo passes (or is the most there is)
        let hi = towards ? t : 0;
        for (let i = 0; i < 20; i++) {
          const mid = (lo + hi) / 2;
          if (ok(mix(v, dest, mid))) lo = mid; else hi = mid;
        }
        w = mix(v, dest, lo);
      }
      out[k] = css(w);
    }
    for (const k of LINE) if (c[k]) out[k] = css(mix(c[k], up ? ink : paper, FAINT.has(k) && up ? step.line * 0.3 : step.line));
    if (up) out['img-filter'] = 'none';
    return out;
  }

  /** The stylesheet for a step: screen only, so printing is untouched. */
  function stylesheet(colors, n) {
    const out = adjust(colors, n);
    const decls = Object.keys(out).map((k) => `--${k === 'img-filter' ? 'tg-img-filter' : k}: ${out[k]} !important;`);
    return decls.length ? `@media screen { :root { ${decls.join(' ')} } }` : '';
  }

  // --- storage -------------------------------------------------------------------------

  function read(store) {
    let v = null;
    try { v = store && store.get(KEY); } catch (e) { v = null; }
    return BY_ID.has(v) ? v : 'standard';
  }
  function write(store, id) {
    if (!store) return;
    try { store.set(KEY, levelOf(id).id); } catch (e) { /* storage unavailable */ }
  }

  // --- on the page ---------------------------------------------------------------------

  /**
   * Keep the page at a contrast step as its theme or look changes.
   * opts: { doc: document, level: 'standard' }
   */
  function attach(opts) {
    opts = opts || {};
    const doc = opts.doc || document;
    const html = doc.documentElement;
    const win = doc.defaultView || window;
    let level = levelOf(opts.level).id;
    let style = null;
    let probe = null;

    function current() {
      // the theme's own colours: with our sheet emptied, read each token through a probe
      if (!probe) {
        probe = doc.createElement('span');
        probe.setAttribute('aria-hidden', 'true');
        probe.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden;visibility:hidden;pointer-events:none';
      }
      html.appendChild(probe);
      const rootStyle = win.getComputedStyle(html);
      const colors = {};
      for (const k of TOKENS) {
        if (!rootStyle.getPropertyValue('--' + k).trim()) continue;
        probe.style.color = `var(--${k})`;
        colors[k] = win.getComputedStyle(probe).color;
      }
      probe.remove();
      return colors;
    }
    function refresh() {
      const n = levelOf(level).n;
      if (!n) {
        if (style) { style.remove(); style = null; }
        html.removeAttribute('data-contrast');
        return;
      }
      if (!style) {
        style = doc.createElement('style');
        style.id = 'tg-contrast';
      }
      style.textContent = '';
      const colors = current();
      style.textContent = stylesheet(colors, n);
      (doc.head || html).appendChild(style);
      html.setAttribute('data-contrast', level);
    }
    // A theme or look switched: work it out again before the next paint.
    const watched = ['data-theme', 'data-look', 'data-ink', 'data-paper', 'class'];
    let busy = false;
    const again = () => { if (busy || !levelOf(level).n) return; busy = true; try { refresh(); } finally { busy = false; } };
    const mo = new win.MutationObserver(again);
    mo.observe(html, { attributes: true, attributeFilter: watched });
    if (doc.body) mo.observe(doc.body, { attributes: true, attributeFilter: ['class'] }); // VS Code's theme
    const mq = win.matchMedia ? win.matchMedia('(prefers-color-scheme: dark)') : null;
    if (mq) {
      if (mq.addEventListener) mq.addEventListener('change', again);
      else if (mq.addListener) mq.addListener(again);
    }
    refresh();
    return {
      get: () => level,
      set(id) { level = levelOf(id).id; refresh(); },
      refresh,
    };
  }

  return { KEY, LEVELS, TOKENS, levelOf, parse, ratio, adjust, stylesheet, read, write, attach };
});
