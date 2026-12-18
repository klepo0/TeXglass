/*
 * Hand-drawn interface (opt-in): buttons, menus, panels, dialogs and previews
 * outlined with a pen, in the spirit of Looseleaf (github.com/kevintngo/looseleaf,
 * MIT). The paper itself stays as it is; only TeXglass's own controls change.
 *
 * Each outline is a seeded drawing: the same element gets the same line every
 * time it is drawn, so nothing shimmers when it is redrawn at a new size. A line
 * is a filled shape (a pen's stroke, thicker in the middle and lighter at its
 * ends), written as an SVG data URL into a CSS variable on the element:
 *   --tg-sk-frame  the outline, always shown (CSS background-image)
 *   --tg-sk-fill   a hatched fill, shown for pressed or chosen controls
 * Colours come from the theme (--ink, --accent) when the line is drawn, and
 * everything is redrawn when the theme changes. styles.css lays the variables
 * out under :root[data-ui="sketch"].
 */
(function (root) {
  'use strict';

  // What gets drawn, and how. kind: box | under (a line under it) | right (a line on its right)
  const PARTS = [
    { sel: '.toolbar button:not(.more-menu *), .toolbar .more-compact button, .toolbar .support-link', kind: 'box', pen: 1.35 },
    { sel: '.more-menu', kind: 'box', pen: 1.6, loose: 1.4, inset: 4 },
    { sel: '.toolbar', kind: 'under', pen: 1.5 },
    { sel: '.toc-pane', kind: 'right', pen: 1.4 },
    { sel: '.side-tabs button', kind: 'tab', pen: 1.3 },
    { sel: '.rp-summary', kind: 'box', pen: 1.2, inset: 1 },
    { sel: '.rp-summary button', kind: 'box', pen: 1.1 },
    { sel: 'dialog[open]', kind: 'box', pen: 1.8, loose: 1.5, inset: 5 },
    { sel: 'dialog button:not(.features-close):not(.toc-close):not(.link-button), .features-foot button, .ref-popover-body button, .side-panel button.tg-btn', kind: 'box', pen: 1.25 },
    { sel: 'dialog input[type="text"], dialog input[type="search"], dialog input:not([type]), dialog select, dialog textarea, .find-bar input', kind: 'box', pen: 1.2 },
    { sel: '.ref-popover-body', kind: 'box', pen: 1.6, loose: 1.4, inset: 4 },
    { sel: '.feature', kind: 'none' },
  ];

  // --- seeded randomness ---------------------------------------------------------
  function hash(s) {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
  }
  function rngOf(seed) {
    let a = seed >>> 0;
    const next = () => {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    next.range = (lo, hi) => lo + (hi - lo) * next();
    next.gauss = (m, s) => {
      const u = 1 - next(), v = next();
      return m + s * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
    };
    return next;
  }
  const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));

  // --- lines -------------------------------------------------------------------------
  // Points along a gently bowed segment from a to b.
  function seg(a, b, bow, step) {
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len, ny = dx / len;
    const n = Math.max(2, Math.ceil(len / step));
    const out = [];
    for (let i = 0; i <= n; i++) {
      const t = i / n, s = 4 * t * (1 - t) * bow;
      out.push([a[0] + dx * t + nx * s, a[1] + dy * t + ny * s]);
    }
    return out;
  }

  // A closed-ish outline: starts part way along the top, goes round, and runs a
  // little past where it began, as a pen does.
  function boxPoints(rng, x, y, w, h, o) {
    const k = o.loose || 1;
    const m = Math.min(w, h);
    const jc = clamp(0.02 * m, 0.25, 0.7) * k;
    const rad = clamp(o.radius != null ? o.radius : m * 0.22, 2, 9);
    const C = (px, py) => [px + rng.gauss(0, jc), py + rng.gauss(0, jc)];
    const TL = C(x, y), TR = C(x + w, y), BR = C(x + w, y + h), BL = C(x, y + h);
    const lift = (l) => rng.range(0.15, 0.6) * clamp(l / 90, 0.4, 2.2) * k;
    const t0 = rng.range(0.25, 0.7);
    const S = [TL[0] + (TR[0] - TL[0]) * t0, TL[1] + (TR[1] - TL[1]) * t0];
    const run = Math.min(0.12 * w, rng.range(4, 9));
    const E = [S[0] + run, S[1] + rng.range(-0.9, 0.9) * k];
    const vs = [S, TR, BR, BL, TL, E];
    const bows = [-lift(w * (1 - t0)), lift(h) * (rng() < 0.5 ? -1 : 1), lift(w), lift(h) * (rng() < 0.5 ? -1 : 1), -lift(w * t0)];
    // round the corners
    const out = [];
    for (let i = 0; i < vs.length - 1; i++) {
      const a = vs[i], b = vs[i + 1];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const ux = (b[0] - a[0]) / len, uy = (b[1] - a[1]) / len;
      const r0 = i === 0 ? 0 : Math.min(rad, len * 0.45);
      const r1 = i === vs.length - 2 ? 0 : Math.min(rad, len * 0.45);
      const s = [a[0] + ux * r0, a[1] + uy * r0];
      const e = [b[0] - ux * r1, b[1] - uy * r1];
      const pts = seg(s, e, bows[i] || 0, 5);
      if (out.length) pts.shift();
      out.push(...pts);
      if (r1 > 0) {
        const c = vs[i + 1], nx = vs[i + 2];
        const l2 = Math.hypot(nx[0] - c[0], nx[1] - c[1]) || 1;
        const q = [c[0] + (nx[0] - c[0]) / l2 * r1, c[1] + (nx[1] - c[1]) / l2 * r1];
        for (let j = 1; j <= 4; j++) {
          const t = j / 4, u = 1 - t;
          out.push([u * u * e[0] + 2 * u * t * c[0] + t * t * q[0], u * u * e[1] + 2 * u * t * c[1] + t * t * q[1]]);
        }
      }
    }
    return out;
  }

  // A pen stroke through the points, as a filled outline: lighter where the pen
  // lands and lifts, a slow wobble in pressure along the way.
  function stroke(rng, pts, width) {
    if (pts.length < 2) return '';
    let total = 0;
    const acc = [0];
    for (let i = 1; i < pts.length; i++) { total += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); acc.push(total); }
    const ph = rng.range(0, 6.28), ph2 = rng.range(0, 6.28);
    const left = [], right = [];
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i], a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
      const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1;
      const nx = -dy / l, ny = dx / l;
      const d = acc[i];
      const ends = Math.min(1, d / 10, (total - d) / 14);
      const press = 0.88 + 0.12 * Math.sin(d / 37 + ph) + 0.06 * Math.sin(d / 9 + ph2);
      const hw = (width / 2) * (0.35 + 0.65 * ends) * press;
      left.push([p[0] + nx * hw, p[1] + ny * hw]);
      right.push([p[0] - nx * hw, p[1] - ny * hw]);
    }
    const f = (q) => q[0].toFixed(2) + ' ' + q[1].toFixed(2);
    return 'M' + left.map(f).join('L') + 'L' + right.reverse().map(f).join('L') + 'Z';
  }

  // Diagonal hatching inside the box, each line slightly crooked, a few skipped.
  function hatch(rng, x, y, w, h, gap) {
    const out = [];
    const ang = rng.range(0.85, 1.05); // ~ 50–60°
    const dx = h / Math.tan(ang);
    for (let s = x - dx; s < x + w; s += gap * rng.range(0.85, 1.15)) {
      let a = [s, y + h], b = [s + dx, y];
      // clip to the box
      const clip = (p, q) => {
        const t0 = p[0] < x ? (x - p[0]) / (q[0] - p[0]) : 0;
        const t1 = q[0] > x + w ? (x + w - p[0]) / (q[0] - p[0]) : 1;
        return [[p[0] + (q[0] - p[0]) * t0, p[1] + (q[1] - p[1]) * t0], [p[0] + (q[0] - p[0]) * t1, p[1] + (q[1] - p[1]) * t1]];
      };
      [a, b] = clip(a, b);
      if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 4) continue;
      out.push(`<path d="${stroke(rng, seg(a, b, rng.gauss(0, 0.6), 6), 1.3)}"/>`);
    }
    return out.join('');
  }

  function svgUrl(w, h, body) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${body}</svg>`;
    return 'url("data:image/svg+xml,' + encodeURIComponent(svg) + '")';
  }

  // --- drawing elements ---------------------------------------------------------------
  let on = false;
  let colours = { ink: '#2a2420', accent: '#2c4f9e', hi: '#f8dc4c' };
  const sizes = new WeakMap();
  const kinds = new WeakMap();
  let resizeObs = null, mutObs = null, seq = 0;

  function readColours() {
    const cs = getComputedStyle(document.documentElement);
    const v = (n, d) => (cs.getPropertyValue(n) || '').trim() || d;
    colours = { ink: v('--tg-sk-ink', v('--ink', '#2a2420')), accent: v('--tg-sk-accent', v('--accent', '#2c4f9e')), hi: v('--tg-sk-hi', '#f8dc4c') };
  }

  function seedOf(el) {
    if (!el.dataset.tgSk) el.dataset.tgSk = String(el.id || (el.className && String(el.className)) || el.tagName) + ':' + (seq++);
    return hash(el.dataset.tgSk);
  }

  function draw(el) {
    const part = kinds.get(el);
    if (!part || part.kind === 'none') return;
    const w = Math.round(el.offsetWidth), h = Math.round(el.offsetHeight);
    if (!w || !h) return;
    const side = part.kind === 'right' && document.body.classList.contains('toc-right') ? 'left' : '';
    const last = sizes.get(el);
    if (last && last.w === w && last.h === h && last.c === colours && last.side === side) return;
    sizes.set(el, { w, h, c: colours, side });
    const rng = rngOf(seedOf(el));
    const pen = part.pen || 1.4;
    const pad = pen + 1 + (part.inset || 0);
    let frame = '', fill = '';
    if (part.kind === 'box') {
      const pts = boxPoints(rng, pad, pad, w - 2 * pad, h - 2 * pad, part);
      frame = `<path d="${stroke(rng, pts, pen)}" fill="${colours.ink}"/>`;
      fill = `<g fill="${colours.hi}" opacity="0.9">${hatch(rngOf(seedOf(el) ^ 77), pad + 2, pad + 2, w - 2 * pad - 4, h - 2 * pad - 4, 4.2)}</g>`;
    } else if (part.kind === 'under') {
      const y = h - pad - 0.5;
      frame = `<path d="${stroke(rng, seg([4, y + rng.gauss(0, 0.6)], [w - 4, y + rng.gauss(0, 0.6)], rng.gauss(0, 1.4), 8), pen)}" fill="${colours.ink}"/>`;
    } else if (part.kind === 'right') {
      const x = side ? pen + 1 : w - pen - 1;
      frame = `<path d="${stroke(rng, seg([x + rng.gauss(0, 0.5), 4], [x + rng.gauss(0, 0.5), h - 4], rng.gauss(0, 2), 8), pen)}" fill="${colours.ink}"/>`;
    } else if (part.kind === 'tab') {
      // a hand-drawn underline (shown for the chosen tab)
      const y = h - 3;
      fill = `<path d="${stroke(rng, seg([3, y + rng.gauss(0, 0.4)], [w - 3, y - 1 + rng.gauss(0, 0.4)], rng.gauss(0, 1.2), 5), 2.4)}" fill="${colours.accent}"/>`;
    }
    if (frame) el.style.setProperty('--tg-sk-frame', svgUrl(w, h, frame));
    if (fill) el.style.setProperty('--tg-sk-fill', svgUrl(w, h, fill));
  }

  function adopt(el, part) {
    if (kinds.has(el)) return;
    kinds.set(el, part);
    if (resizeObs) resizeObs.observe(el);
    draw(el);
  }

  function scan(scope) {
    for (const part of PARTS) {
      if (scope.matches && scope.matches(part.sel)) adopt(scope, part);
      if (scope.querySelectorAll) for (const el of scope.querySelectorAll(part.sel)) adopt(el, part);
    }
  }

  function redrawAll() {
    readColours();
    for (const part of PARTS) for (const el of document.querySelectorAll(part.sel)) { if (!kinds.has(el)) adopt(el, part); else draw(el); }
  }

  // An SVG filter that roughens icon lines a little, as if drawn by hand.
  function ensureFilter() {
    if (document.getElementById('tg-sk-defs')) return;
    const box = document.createElement('div');
    box.innerHTML = '<svg id="tg-sk-defs" width="0" height="0" style="position:absolute" aria-hidden="true" focusable="false"><defs>' +
      '<filter id="tg-sk-rough" x="-10%" y="-10%" width="120%" height="120%"><feTurbulence type="fractalNoise" baseFrequency="0.09" numOctaves="2" seed="7" result="n"/>' +
      '<feDisplacementMap in="SourceGraphic" in2="n" scale="1.6" xChannelSelector="R" yChannelSelector="G"/></filter></defs></svg>';
    document.body.appendChild(box.firstChild);
  }

  // Work waiting for the next frame: a full redraw, and new elements to look at.
  let pending = null, wantAll = false;
  const added = new Set();
  function later(all) {
    if (all) wantAll = true;
    if (pending) return;
    pending = requestAnimationFrame(() => {
      pending = null;
      if (!on) return;
      if (wantAll) { wantAll = false; redrawAll(); }
      for (const n of added) if (n.isConnected) scan(n);
      added.clear();
    });
  }

  function enable() {
    if (on) return;
    on = true;
    document.documentElement.dataset.ui = 'sketch';
    ensureFilter();
    readColours();
    resizeObs = new ResizeObserver((entries) => { for (const e of entries) draw(e.target); });
    mutObs = new MutationObserver((list) => {
      for (const m of list) {
        if (m.type === 'attributes') {
          if (m.target === document.documentElement) { later(true); continue; }
          if (m.attributeName === 'open') added.add(m.target);
          else if (m.target === document.body) later(true); // the side panel moved
          continue;
        }
        for (const n of m.addedNodes) if (n.nodeType === 1 && !(n.closest && n.closest('#preview'))) added.add(n);
      }
      later(false);
    });
    mutObs.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['open', 'class'] });
    mutObs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-contrast', 'data-look'] });
    const dark = matchMedia('(prefers-color-scheme: dark)');
    if (dark.addEventListener) dark.addEventListener('change', () => on && redrawAll());
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => on && redrawAll());
    redrawAll();
  }

  function disable() {
    if (!on) return;
    on = false;
    delete document.documentElement.dataset.ui;
    if (resizeObs) resizeObs.disconnect();
    if (mutObs) mutObs.disconnect();
    resizeObs = mutObs = null;
  }

  root.TeXglassSketch = { enable, disable, isOn: () => on, _boxPoints: boxPoints, _stroke: stroke, _rng: rngOf };
})(typeof window !== 'undefined' ? window : globalThis);
