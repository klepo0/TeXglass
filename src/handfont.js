/*
 * My handwriting font: the reader writes each character once, in its own box,
 * with a pen (Apple Pencil, a Surface pen), a finger or the mouse, and
 * TeXglass turns the strokes into a font (TrueType, .ttf) to download and
 * install anywhere, and to use for the handwritten-notes look
 * (vscode/media/notes.css, <html data-hand="mine">).
 *
 * Opened from the … menu, under Your handwriting (index.html, app.js). The written
 * characters stay on this device (IndexedDB 'texglass-handfont', never
 * synced); the font is rebuilt from them whenever it is needed, so changing
 * the thickness redraws every letter. Characters left blank fall back to the
 * look's own hand (Kalam).
 *
 * Boxes are in font units: 1000 wide and 1000 tall, the top at the ascender
 * (800 above the baseline) and the bottom at the descender (200 below), with
 * guide lines at the cap height (700), x-height (480) and baseline. A stroke
 * is a flat list [x0, y0, x1, y1, …] in those units, y down; one written with a
 * pen ends with the pen's pressure at each point, [x0, y0, …, [p0, p1, …]] (0–100).
 *
 * Outlines: every stroke is first smoothed into the curve drawn in its box
 * (smooth), then cut into short straight pieces (simplify keeps them within
 * 1.5 units of that curve), and each piece becomes a capsule (a rectangle
 * with round ends) as wide as the pen. The capsules all wind the same way and
 * overlap, so a renderer fills their union: round ends and round joins, with
 * no self-intersecting offset curves to go wrong. A dot is a circle. Under
 * pressure each piece's two ends get their own width (taper): light thin, hard wide.
 *
 *   TeXglassHandFont.open({ document })   // the font maker, over the page
 *   TeXglassHandFont.useStored(document)  // at start: put the saved font into the handwritten look if chosen
 *
 * Pure parts for tests: CHARS, simplify(points, eps), smooth(points, err), outline(strokes, width),
 * buildFont({ name, glyphs: { char: strokes }, weight }) → Uint8Array (.ttf).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TeXglassHandFont = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const UPM = 1000, ASC = 800, DESC = 200, CAP = 700, XH = 480;
  const SIDE = 40; // space either side of a letter, in font units
  const SPACE = 300; // the space's width
  const WEIGHTS = [['light', 'Light', 44, 300], ['regular', 'Regular', 66, 400], ['bold', 'Bold', 96, 700]];
  const GROUPS = [
    ['Small letters', 'abcdefghijklmnopqrstuvwxyz'],
    ['Capitals', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'],
    ['Digits', '0123456789'],
    ['Punctuation and symbols', '.,;:!?\'"()[]{}-+=*/\\<>|_~^`@#$%&'],
    // optional, for formulas: the characters KaTeX writes for \alpha…, \phi/\varphi,
    // \epsilon/\varepsilon, the capitals unlike Latin ones, and common symbols
    ['Greek letters', 'αβγδεϵζηθϑικλμνξοπϖρϱσςτυφϕχψωΓΔΘΛΞΠΣΥΦΨΩ', true],
    // − is the minus KaTeX writes for '-' in formulas (U+2212), ⟹ ⟺ \implies and \iff
    ['Maths symbols', '−±×÷⋅≤≥≠≈≡∼∈∉⊂⊆∪∩∅∞∂∇∀∃¬→⇒⟹⇔⟺↦∘′⟨⟩∑∏∫', true],
  ];
  const CHARS = GROUPS.map((g) => g[1]).join('');
  /** The characters every font needs (the optional groups are extra). */
  const BASIC = GROUPS.filter((g) => !g[2]).map((g) => g[1]).join('');
  const MATHS = GROUPS[GROUPS.length - 1][1];
  const AXIS = 250; // the maths axis (where + − = and arrows sit), above the baseline
  const ON_AXIS = MATHS + '+=<>';
  const WHOLE = ['≠', '∉'];
  const DB = 'texglass-handfont', STORE = 'fonts', SLOT = 'mine';
  // a font file the reader loaded (Load a font file…): its own slot, kept on this device only, never synced
  const FILE_SLOT = 'file';
  const FILE_TYPES = ['.ttf', '.otf', '.woff', '.woff2'];
  const FILE_MAX = 10 * 1024 * 1024;
  const FAMILY = 'TeXglass My Hand'; // the name the viewer uses for it (the download carries the reader's own name)
  const PREVIEW_FAMILY = 'TeXglass My Hand Preview';
  const KEYS = { use: 'texglass:hand-font', pen: 'texglass:scratch-pen', finger: 'texglass:scratch-finger', box: 'texglass:hand-font-box' };
  // How big the writing boxes are on screen. The strokes are kept in font units
  // (0–1000 across a box), so the size changes nothing in the font.
  const BOX_SIZES = [['small', 'Small'], ['medium', 'Medium'], ['large', 'Large']];
  const BOX_DEFAULT = 'medium';
  const CHANNEL = 'texglass-handfont';

  // ---------------------------------------------------------------------------
  // Strokes to outlines
  // ---------------------------------------------------------------------------

  /**
   * Ramer–Douglas–Peucker on a flat [x, y, …] list: the corners that matter, the jitter gone.
   * With k = 3 the list is [x, y, w, …] (w the pen's width there, as a share of
   * the thickness): a point also stays where the width strays from the width the
   * piece between its neighbours has there (by distance along it) by more than
   * eps once scaled by wScale.
   */
  function simplify(p, eps, k = 2, wScale = 0) {
    const n = p.length / k;
    if (n <= 2) return p.slice();
    const keep = new Uint8Array(n);
    keep[0] = keep[n - 1] = 1;
    const stack = [[0, n - 1]];
    while (stack.length) {
      const [a, b] = stack.pop();
      const ax = p[k * a], ay = p[k * a + 1], bx = p[k * b], by = p[k * b + 1];
      const dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy);
      let far = -1, worst = eps;
      for (let i = a + 1; i < b; i++) {
        const x = p[k * i], y = p[k * i + 1];
        // distance to the segment, not the line through it: a stroke that doubles back keeps its far end
        const u = len ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (len * len))) : 0;
        let d = Math.hypot(x - ax - u * dx, y - ay - u * dy);
        // the width the piece from a to b would have here: it changes with the distance
        // along the piece (as taper draws it), not with the count of samples, which bunch
        // up where the pen slows down
        if (k === 3) d = Math.max(d, Math.abs(p[k * i + 2] - (p[k * a + 2] + (len ? u : (i - a) / (b - a)) * (p[k * b + 2] - p[k * a + 2]))) * wScale);
        if (d > worst) { worst = d; far = i; }
      }
      if (far >= 0) { keep[far] = 1; stack.push([a, far], [far, b]); }
    }
    const out = [];
    for (let i = 0; i < n; i++) if (keep[i]) for (let j = 0; j < k; j++) out.push(p[k * i + j]);
    return out;
  }

  /**
   * The pen's samples as the curve drawn through them (quadratics through the
   * midpoints, as on screen), cut into short straight bits that stray at most
   * err from it. The pen gives a point only every few milliseconds (60 a second
   * on an iPad's Safari), so joining the raw samples with straight lines turns a
   * quick curve into a polygon.
   */
  /**
   * The stroke cut at its sharp turns (more than about 100°: the point of a v, a
   * stem written down and back up again). Smoothing through the midpoints
   * rounds a turn off, and at a reversal it would lose the far end of the stem,
   * so each run between sharp turns is smoothed on its own and the turn kept.
   * Each run shares its end point with the next.
   */
  const KNOT = -0.17; // the cosine of the turn beyond which a point is kept sharp
  function runs(p, k = 2) {
    const out = [];
    let start = 0;
    for (let i = k; i + k < p.length; i += k) {
      const ax = p[i] - p[i - k], ay = p[i + 1] - p[i - k + 1], bx = p[i + k] - p[i], by = p[i + k + 1] - p[i + 1];
      const la = Math.hypot(ax, ay), lb = Math.hypot(bx, by);
      if (la && lb && (ax * bx + ay * by) / (la * lb) < KNOT) { out.push(p.slice(start, i + k)); start = i; }
    }
    out.push(p.slice(start));
    return out;
  }
  function smoothRun(p, err, k = 2, wScale = 0) {
    if (p.length < 3 * k) return p.slice();
    const out = p.slice(0, k);
    let q0 = p.slice(0, k);
    for (let i = k; i < p.length - k; i += k) {
      const c = p.slice(i, i + k), e = c.map((v, j) => (v + p[i + k + j]) / 2);
      // enough pieces for the bend, and for a width that swells and falls back on a straight run
      const bend = Math.hypot(q0[0] - 2 * c[0] + e[0], q0[1] - 2 * c[1] + e[1], k === 3 ? (q0[2] - 2 * c[2] + e[2]) * wScale : 0);
      const n = Math.max(1, Math.ceil(Math.sqrt(bend / (8 * err))));
      for (let m = 1; m <= n; m++) {
        const t = m / n, u = 1 - t;
        for (let j = 0; j < k; j++) out.push(u * u * q0[j] + 2 * u * t * c[j] + t * t * e[j]);
      }
      q0 = e;
    }
    out.push(...p.slice(p.length - k));
    return out;
  }
  /**
   * The pen's samples as the curve drawn through them (quadratics through the
   * midpoints, as on screen, sharp turns kept), cut into short straight bits
   * that stray at most err from it. The pen gives a point only every few
   * milliseconds (60 a second on an iPad's Safari), so joining the raw samples
   * with straight lines turns a quick curve into a polygon.
   */
  function smooth(p, err, k = 2, wScale = 0) {
    if (!p || p.length < 3 * k) return p ? p.slice() : [];
    const out = [];
    for (const r of runs(p, k)) {
      const q = smoothRun(r, err, k, wScale);
      out.push(...(out.length ? q.slice(k) : q)); // the knot once
    }
    return out;
  }

  // --- the pen's pressure ---
  // A stroke written with a pen that reports pressure ends with one more entry, the
  // pressure at each point (0–100): [x0, y0, x1, y1, …, [p0, p1, …]]. A viewer from
  // before reads two numbers at a time and stops at the list, so it still sees the
  // points (drawn at an even width).
  const pressOf = (s) => (Array.isArray(s) && s.length % 2 === 1 && Array.isArray(s[s.length - 1]) ? s[s.length - 1] : null);
  const pointsOf = (s) => (pressOf(s) ? s.slice(0, -1) : s);
  /** The pen's width at a pressure (0–100), as a share of the thickness: light 0.4, usual 1, hard 1.6. */
  const widthAt = (pr) => 0.4 + 1.2 * Math.max(0, Math.min(100, pr)) / 100;
  /**
   * A stroke as [x, y, w, …] (w from widthAt) for one written with pressure, smoothed
   * the same way as the points (r, the pen's radius, scales the width's share of the error); null for a stroke written at an even width.
   */
  // --- pens ---
  // How each pen shapes a stroke (outline and boxes alike): press turns the pen's
  // pressure (0–100) into a width (a share of the thickness), base is the width with
  // no pressure, ends tapers each end over that many box units, nib is a flat nib.
  const PENS = [['ballpoint', 'Ballpoint'], ['fountain', 'Fountain pen'], ['nib', 'Calligraphy nib'], ['brush', 'Brush'], ['marker', 'Marker']];
  const PEN_DEFAULT = 'fountain'; // the pen before there was a choice: pressure, no tapered ends
  const PEN_SPEC = {
    ballpoint: { press: (pr) => 0.85 + 0.3 * pr / 100 },
    fountain: { press: widthAt },
    nib: { nib: true },
    brush: { press: (pr) => 0.15 + 2.05 * pr / 100, ends: 140 },
    marker: { base: 1.6 },
  };
  const penOf = (id) => PEN_SPEC[id] || PEN_SPEC[PEN_DEFAULT];
  // the flat nib: held at 35° (lower left to upper right, box units y down), 3 radii across,
  // with a hairline of a fifth of a radius when it moves along its own edge
  const NIB = { dx: Math.cos(35 * Math.PI / 180), dy: -Math.sin(35 * Math.PI / 180), half: 1.5, hair: 0.2 };
  /**
   * A stroke as [x, y, w, …] (w a share of the thickness: from the pen's pressure, or
   * the pen's own width, and its tapered ends), smoothed the same way as the points
   * (r, the pen's radius, scales the width's share of the error); null when the pen
   * draws it at one even width.
   */
  function widthLine(s, err, r, pen = PEN_SPEC[PEN_DEFAULT]) {
    const pr = pen.press ? pressOf(s) : null;
    if (!pr && !pen.ends) return null;
    let pts = pointsOf(s), prs = pr;
    if (pen.ends) {
      // points close enough together for the taper to show along a long straight piece
      const q = [pts[0], pts[1]], qp = pr ? [pr[0]] : null, gap = pen.ends / 4;
      for (let i = 2; i + 1 < pts.length; i += 2) {
        const m = Math.ceil(Math.hypot(pts[i] - pts[i - 2], pts[i + 1] - pts[i - 1]) / gap);
        for (let j = 1; j <= m; j++) {
          const t = j / m;
          q.push(pts[i - 2] + t * (pts[i] - pts[i - 2]), pts[i - 1] + t * (pts[i + 1] - pts[i - 1]));
          if (qp) { const a = pr[Math.min(i / 2 - 1, pr.length - 1)], b = pr[Math.min(i / 2, pr.length - 1)]; qp.push(a + t * (b - a)); }
        }
      }
      pts = q; prs = qp;
    }
    const n = pts.length / 2, out = [];
    // how far along the stroke each point is, for the tapered ends
    const along = [0];
    for (let i = 1; i < n; i++) along.push(along[i - 1] + Math.hypot(pts[2 * i] - pts[2 * i - 2], pts[2 * i + 1] - pts[2 * i - 1]));
    const total = along[n - 1];
    for (let i = 0; i < n; i++) {
      let w = prs ? pen.press(prs[Math.min(i, prs.length - 1)]) : pen.base || 1;
      if (pen.ends) w *= 0.25 + 0.75 * Math.min(1, Math.min(along[i], total - along[i]) / pen.ends);
      out.push(pts[2 * i], pts[2 * i + 1], w);
    }
    return smooth(out, err, 3, r);
  }
  /** Convex hull of points [{x, y}], clockwise in y-up units (as capsule), rounded. */
  function hull(ps) {
    const q = ps.map((v) => ({ x: Math.round(v.x), y: Math.round(v.y) })).sort((a, b) => a.x - b.x || a.y - b.y);
    const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
    const lo = [], hi = [];
    for (const v of q) { while (lo.length > 1 && cross(lo[lo.length - 2], lo[lo.length - 1], v) <= 0) lo.pop(); lo.push(v); }
    for (const v of q.slice().reverse()) { while (hi.length > 1 && cross(hi[hi.length - 2], hi[hi.length - 1], v) <= 0) hi.pop(); hi.push(v); }
    const ccw = lo.slice(0, -1).concat(hi.slice(0, -1)); // anticlockwise in y-up
    return ccw.reverse().map((v) => ({ x: v.x, y: v.y, on: true }));
  }
  /**
   * A stroke ready to draw with a pen: its smoothed, thinned-out line and how far the
   * ink reaches either side of it (left, right, in box units). Null when there is no ink.
   */
  function penLine(s, r, pen) {
    if (!Array.isArray(s) || s.length < 2) return null;
    // smoothed, then thinned out only where that keeps within 1.5 units (0.15% of the em) of it
    if (pen.nib) {
      const p = simplify(smooth(pointsOf(s), 0.75), 1.5);
      if (p.length < 2) return null;
      const reach = (Math.abs(NIB.dx) * NIB.half + Math.abs(NIB.dy) * NIB.hair) * r;
      let left = Infinity, right = -Infinity;
      for (let i = 0; i < p.length; i += 2) { left = Math.min(left, p[i] - reach); right = Math.max(right, p[i] + reach); }
      return { k: 'nib', p, left, right };
    }
    const wl = widthLine(s, 0.75, r, pen);
    const k = wl ? 3 : 2, rr = r * (pen.base || 1);
    const p = wl ? simplify(wl, 1.5, 3, r) : simplify(smooth(pointsOf(s), 0.75), 1.5);
    if (p.length < k) return null;
    let left = Infinity, right = -Infinity;
    for (let i = 0; i < p.length; i += k) {
      const w = k === 3 ? p[i + 2] * r : rr;
      left = Math.min(left, p[i] - w); right = Math.max(right, p[i] + w);
    }
    return { k, p, rr, left, right };
  }
  /** The contours of a pen line, its points placed by X(x, y) and Y(x, y). */
  function penContours(L, r, X, Y) {
    const { k, p } = L, out = [];
    if (k === 'nib') {
      // each piece is the flat nib dragged straight from one point to the next
      const hx = NIB.dx * NIB.half * r, hy = NIB.dy * NIB.half * r, tx = -NIB.dy * NIB.hair * r, ty = NIB.dx * NIB.hair * r;
      const corners = (x, y) => [[1, 1], [1, -1], [-1, 1], [-1, -1]].map(([a, b]) => ({ x: X(x + a * hx + b * tx, y + a * hy + b * ty), y: Y(x + a * hx + b * tx, y + a * hy + b * ty) }));
      if (p.length === 2) { out.push(hull(corners(p[0], p[1]))); return out; }
      for (let i = 0; i + 3 < p.length; i += 2) out.push(hull(corners(p[i], p[i + 1]).concat(corners(p[i + 2], p[i + 3]))));
      return out;
    }
    const at = (i) => [X(p[i], p[i + 1]), Y(p[i], p[i + 1])];
    if (k === 3) {
      if (p.length === 3) { const [x, y] = at(0); out.push(taper(x, y, p[2] * r, x, y, p[2] * r)); return out; }
      for (let i = 0; i + 5 < p.length; i += 3) { const [ax, ay] = at(i), [bx, by] = at(i + 3); out.push(taper(ax, ay, p[i + 2] * r, bx, by, p[i + 5] * r)); }
      return out;
    }
    if (p.length === 2) { const [x, y] = at(0); out.push(capsule(x, y, x, y, L.rr)); return out; }
    for (let i = 0; i + 3 < p.length; i += 2) { const [ax, ay] = at(i), [bx, by] = at(i + 2); out.push(capsule(ax, ay, bx, by, L.rr)); }
    return out;
  }

  // a quarter turn of a circle as one quadratic: on-curve, off-curve (the corner), on-curve
  function arc(cx, cy, r, ux, uy, vx, vy, pts) {
    // from c + r·u, a quarter turn to c + r·v
    pts.push({ x: cx + r * (ux + vx), y: cy + r * (uy + vy), on: false }, { x: cx + r * vx, y: cy + r * vy, on: true });
  }
  /** A capsule from (ax, ay) to (bx, by) of radius r, clockwise in y-up font units (TrueType's outer direction). */
  function capsule(ax, ay, bx, by, r) {
    let dx = bx - ax, dy = by - ay;
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) { dx = 1; dy = 0; } else { dx /= len; dy /= len; }
    const nx = -dy, ny = dx; // left of the direction of travel
    const pts = [];
    // along the left side forwards, round the far end, back along the right side, round the near end
    pts.push({ x: ax + nx * r, y: ay + ny * r, on: true }, { x: bx + nx * r, y: by + ny * r, on: true });
    arc(bx, by, r, nx, ny, dx, dy, pts);
    arc(bx, by, r, dx, dy, -nx, -ny, pts);
    pts.push({ x: ax - nx * r, y: ay - ny * r, on: true });
    arc(ax, ay, r, -nx, -ny, -dx, -dy, pts);
    arc(ax, ay, r, -dx, -dy, nx, ny, pts);
    pts.pop(); // the last on-curve point is the first one again
    return pts.map((q) => ({ x: Math.round(q.x), y: Math.round(q.y), on: q.on }));
  }
  /**
   * A circle of radius ra at a joined by tangents to one of radius rb at b (a
   * capsule whose ends differ: a pen pressing harder or lighter along the piece),
   * clockwise in y-up font units like capsule. When one circle holds the other,
   * just the bigger circle. yUp false: the same shape in y-down box units (it then
   * winds the other way, the same way for every piece, which is all filling needs).
   */
  function taper(ax, ay, ra, bx, by, rb) {
    let dx = bx - ax, dy = by - ay;
    const d = Math.hypot(dx, dy);
    const pts = [];
    const turn = (cx, cy, r, from, span) => {
      // clockwise (angles falling) from angle `from`, as quadratics of at most 90°
      const n = Math.max(1, Math.ceil(span / (Math.PI / 2) - 1e-9)), step = span / n;
      for (let i = 1; i <= n; i++) {
        const mid = from - step * (i - 0.5), end = from - step * i, k = r / Math.cos(step / 2);
        pts.push({ x: cx + k * Math.cos(mid), y: cy + k * Math.sin(mid), on: false }, { x: cx + r * Math.cos(end), y: cy + r * Math.sin(end), on: true });
      }
    };
    if (d <= Math.abs(ra - rb) + 1e-6) {
      const [cx, cy, r] = ra >= rb ? [ax, ay, ra] : [bx, by, rb];
      pts.push({ x: cx, y: cy + r, on: true });
      turn(cx, cy, r, Math.PI / 2, 2 * Math.PI);
    } else {
      dx /= d; dy /= d;
      const sin = (ra - rb) / d, half = Math.acos(sin); // the tangent points sit ±half from the way ahead
      const dir = Math.atan2(dy, dx), left = dir + half, right = dir - half;
      pts.push({ x: ax + ra * Math.cos(left), y: ay + ra * Math.sin(left), on: true }, { x: bx + rb * Math.cos(left), y: by + rb * Math.sin(left), on: true });
      turn(bx, by, rb, left, 2 * half); // round the far end, through the way ahead
      pts.push({ x: ax + ra * Math.cos(right), y: ay + ra * Math.sin(right), on: true });
      turn(ax, ay, ra, right, 2 * Math.PI - 2 * half); // round the near end, back to the start
    }
    pts.pop(); // the last on-curve point is the first one again
    return pts.map((q) => ({ x: Math.round(q.x), y: Math.round(q.y), on: q.on }));
  }
  /**
   * A character's outline from its strokes (box units, y down): contours in
   * font units (y up), placed so the ink starts SIDE after the origin, and the
   * width to move on by. Null when there is no ink.
   */
  function outline(strokes, width, penId) {
    const r = width / 2, pen = penOf(penId);
    const lines = [];
    let left = Infinity, right = -Infinity; // the ink's own edges (a pressed stroke is wider than r there)
    for (const s of strokes || []) {
      const L = penLine(s, r, pen);
      if (!L) continue;
      lines.push(L);
      left = Math.min(left, L.left); right = Math.max(right, L.right);
    }
    if (!lines.length) return null;
    const shift = SIDE - left;
    const contours = [];
    for (const L of lines) contours.push(...penContours(L, r, (x) => x + shift, (x, y) => ASC - y));
    return { contours, advance: Math.round(right - left + 2 * SIDE) };
  }


  // ---------------------------------------------------------------------------
  // Evening out: each letter measured against the others of its kind
  // ---------------------------------------------------------------------------
  // Only Latin letters and digits are measured and moved; punctuation, Greek and
  // symbols stay as written. The kind says which lines a letter reaches: x (small
  // letters up to the x-height), asc (b d f h k l, up past it; an f written through the
  // baseline counts by its top only), desc (g p q y: top at the x-height, tail free),
  // cap, digit, base (i t: only moved onto the baseline, neither resized nor
  // straightened) and lean (j: its dot and its tail reach no line, so only its slant).
  const KIND = {};
  for (const c of 'acemnorsuvwxz') KIND[c] = 'x';
  for (const c of 'bdfhkl') KIND[c] = 'asc';
  KIND.j = 'lean';
  for (const c of 'gpqy') KIND[c] = 'desc';
  for (const c of 'it') KIND[c] = 'base';
  for (const c of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') KIND[c] = 'cap';
  for (const c of '0123456789') KIND[c] = 'digit';
  // the tops each kind falls back to (too few letters): x and desc share the x-height
  const GROUP = { x: 'x', desc: 'x', asc: 'asc', cap: 'cap', digit: 'digit' };
  const GUIDE_TOP = { x: ASC - XH, asc: ASC - CAP, cap: ASC - CAP, digit: ASC - CAP };
  const GROUP_NAME = { x: 'small letters', asc: 'tall small letters (b d f h k l)', cap: 'capitals', digit: 'digits' };
  const EVEN_MIN = 3; // letters of a kind needed before their usual height counts
  const median = (a) => {
    const b = a.slice().sort((x, y) => x - y), n = b.length;
    return n ? (n % 2 ? b[(n - 1) / 2] : (b[n / 2 - 1] + b[n / 2]) / 2) : null;
  };
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  /** A letter's ink: top and bottom (box units, y down), middle, and slant (sideways per unit up; null if it has no upright strokes). */
  function measure(strokes) {
    let top = Infinity, bottom = -Infinity, left = Infinity, right = -Infinity, up = 0, lean = 0;
    for (const s of strokes || []) {
      const p = pointsOf(s);
      for (let i = 0; i + 1 < p.length; i += 2) {
        top = Math.min(top, p[i + 1]); bottom = Math.max(bottom, p[i + 1]);
        left = Math.min(left, p[i]); right = Math.max(right, p[i]);
        if (i < 2) continue;
        const dx = p[i] - p[i - 2], dy = p[i + 1] - p[i - 1];
        // the upright parts of the strokes (within about 27° of vertical), by how far they go up or down
        if (Math.abs(dy) > 2 * Math.abs(dx)) { up += Math.abs(dy); lean -= dx * Math.sign(dy); }
      }
    }
    if (!(bottom > top)) return null;
    return { top, bottom, mid: (left + right) / 2, slant: up >= 150 ? lean / up : null };
  }
  /**
   * How to even out a font's letters at a strength from 0 (as written) to 100
   * (very even): for each letter a way to move its points, and what still
   * stands out once moved ({ what, more }: height taller/shorter, baseline
   * above/below, slant more/less). The letters' own usual height and slant are
   * the targets (the median of each kind), so the font stays in the writer's
   * hand; every letter sits on the baseline.
   */
  function evenPlan(glyphs, strength) {
    const k = clamp(+strength || 0, 0, 100) / 100;
    const info = {}, heights = { x: [], asc: [], cap: [], digit: [] }, slants = [];
    for (const c of Object.keys(glyphs || {})) {
      let kind = KIND[c];
      if (!kind) continue;
      const g = measure(glyphs[c]);
      if (!g) continue;
      // written through the baseline (a J, a Q's tail, a tailed 7): its top only, like g p q y
      // only forms that can have a tail: an f, a capital (J, Q) or a digit (a 7 or 9 written low)
      const through = g.bottom > ASC + 120 && (c === 'f' || kind === 'cap' || kind === 'digit');
      info[c] = { kind, g, through };
      // its height: from its own bottom, so a letter sitting off the baseline doesn't
      // change the usual height; a tailed one by its top over the baseline
      if (GROUP[kind]) heights[GROUP[kind]].push(through || kind === 'desc' ? ASC - g.top : g.bottom - g.top);
      if (g.slant != null) slants.push(g.slant);
    }
    const known = {}, T = {};
    for (const gr of Object.keys(heights)) {
      known[gr] = heights[gr].length >= EVEN_MIN;
      T[gr] = known[gr] ? ASC - median(heights[gr]) : GUIDE_TOP[gr];
    }
    if (!known.digit && known.cap) T.digit = T.cap;
    const lean = slants.length >= 5 ? median(slants) : null;
    const plan = {};
    for (const [c, { kind, g, through }] of Object.entries(info)) {
      const gr = GROUP[kind];
      const flags = [];
      let fy = (y) => y, fx = (x) => x;
      if (gr && !through && kind !== 'desc') {
        // on the baseline and to the usual height of its kind, its width scaled alike
        const h = g.bottom - g.top, hT = ASC - T[gr];
        const ratio = h > 20 && hT > 20 ? clamp(hT / h, 0.7, 1.4) : 1;
        const rs = 1 + k * (ratio - 1), bs = g.bottom + k * (ASC - g.bottom);
        fy = (y) => bs + (y - g.bottom) * rs;
        fx = (x) => g.mid + (x - g.mid) * rs;
        if (known[gr] && Math.abs((h * rs) / hT - 1) > 0.2) flags.push({ what: 'height', more: h * rs > hT, of: GROUP_NAME[gr] });
        if (Math.abs(bs - ASC) > 50) flags.push({ what: 'baseline', more: bs > ASC });
      } else if (gr) {
        // a tail below the line: only its top goes to the usual height
        const oy = k * (T[gr] - g.top);
        fy = (y) => y + oy;
        const span = ASC - T[gr];
        if (known[gr] && Math.abs(g.top + oy - T[gr]) > 0.2 * span) flags.push({ what: 'height', more: g.top + oy < T[gr], of: GROUP_NAME[gr] });
      } else if (kind === 'base') {
        // i, t: only onto the baseline, however far off they end
        const oy = k * (ASC - g.bottom);
        fy = (y) => y + oy;
        if (Math.abs(g.bottom + oy - ASC) > 50) flags.push({ what: 'baseline', more: g.bottom + oy > ASC });
      }
      // slant: leaned towards the usual slant, about the baseline (i and t only move)
      let d = 0;
      if (lean != null && g.slant != null && kind !== 'base') {
        d = k * clamp(lean - g.slant, -0.5, 0.5);
        if (Math.abs(g.slant + d - lean) > 0.2) flags.push({ what: 'slant', more: g.slant + d > lean });
      }
      const move = (x, y) => { const ny = fy(y); return [fx(x) + (ASC - ny) * d, ny]; };
      plan[c] = { move: k ? move : null, flags };
    }
    return plan;
  }
  /** The glyphs evened out (new strokes; the written ones are left as they are). */
  function evenGlyphs(glyphs, strength) {
    if (!(+strength > 0)) return glyphs || {};
    const plan = evenPlan(glyphs, strength);
    const out = {};
    for (const c of Object.keys(glyphs || {})) {
      const m = plan[c] && plan[c].move;
      out[c] = !m ? glyphs[c] : glyphs[c].map((s) => {
        const pr = pressOf(s), p = pointsOf(s), q = [];
        for (let i = 0; i + 1 < p.length; i += 2) { const [x, y] = m(p[i], p[i + 1]); q.push(Math.round(x), Math.round(y)); }
        if (pr) q.push(pr.slice());
        return q;
      });
    }
    return out;
  }
  /** What a flag says, for a box's mark. */
  function flagText(f) {
    if (f.what === 'height') return (f.more ? 'Taller' : 'Shorter') + ' than your other ' + f.of;
    if (f.what === 'baseline') return f.more ? 'Goes below the baseline' : 'Sits above the baseline';
    return f.more ? 'Leans further right than the rest' : 'Leans further left than the rest';
  }

  // ---------------------------------------------------------------------------
  // The font file (TrueType outlines in an OpenType wrapper)
  // ---------------------------------------------------------------------------

  function writer() {
    const bytes = [];
    const w = {
      bytes,
      u8(v) { bytes.push(v & 255); return w; },
      u16(v) { bytes.push((v >> 8) & 255, v & 255); return w; },
      i16(v) { return w.u16(v < 0 ? v + 65536 : v); },
      u32(v) { bytes.push((v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255); return w; },
      tag(s) { for (let i = 0; i < 4; i++) bytes.push(s.charCodeAt(i)); return w; },
      add(more) { for (let i = 0; i < more.length; i++) bytes.push(more[i]); return w; }, // no spread: tables outgrow the argument limit
      pad(n = 4) { while (bytes.length % n) bytes.push(0); return w; },
    };
    return w;
  }
  function checksum(bytes) {
    let sum = 0;
    for (let i = 0; i < bytes.length; i += 4) {
      sum = (sum + (((bytes[i] << 24) | ((bytes[i + 1] || 0) << 16) | ((bytes[i + 2] || 0) << 8) | (bytes[i + 3] || 0)) >>> 0)) >>> 0;
    }
    return sum;
  }
  const clampName = (s, fallback) => (String(s || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 60) || fallback);

  /**
   * The font as a .ttf file. glyphs maps a character to its strokes (box
   * units); characters with no strokes are left out, so text falls back to
   * the next font for them.
   */
  function buildFont(o) {
    const weight = WEIGHTS.find((x) => x[0] === o.weight) || WEIGHTS[1];
    const family = clampName(o.name, 'My handwriting');
    const style = weight[0] === 'bold' ? 'Bold' : 'Regular';
    const psName = (family.replace(/[^A-Za-z0-9]/g, '') || 'MyHandwriting').slice(0, 40) + '-' + style;

    // glyph 0 .notdef (empty box), 1 space, then the written characters in code order
    const glyphs = [{ code: -1, advance: 500, contours: [] }, { code: 32, advance: SPACE, contours: [] }];
    // evened out as asked (o.even, 0–100); the written strokes are not changed
    const src = evenGlyphs(o.glyphs, o.even);
    const chars = Object.keys(src).filter((c) => c.length === 1 && c !== ' ').sort((a, b) => a.charCodeAt(0) - b.charCodeAt(0));
    for (const c of chars) {
      const g = outline(src[c], weight[2], o.pen);
      if (g) glyphs.push({ code: c.charCodeAt(0), advance: g.advance, contours: g.contours });
    }

    // glyf + loca
    const glyf = writer();
    const loca = [];
    let maxPoints = 0, maxContours = 0;
    let fxMin = 0, fyMin = 0, fxMax = 0, fyMax = 0, any = false;
    for (const g of glyphs) {
      loca.push(glyf.bytes.length);
      g.lsb = 0;
      if (!g.contours.length) continue;
      let xMin = Infinity, yMin = Infinity, xMax = -Infinity, yMax = -Infinity, n = 0;
      for (const c of g.contours) for (const q of c) {
        xMin = Math.min(xMin, q.x); yMin = Math.min(yMin, q.y); xMax = Math.max(xMax, q.x); yMax = Math.max(yMax, q.y); n++;
      }
      g.lsb = xMin; g.xMax = xMax;
      if (!any) { fxMin = xMin; fyMin = yMin; fxMax = xMax; fyMax = yMax; any = true; }
      fxMin = Math.min(fxMin, xMin); fyMin = Math.min(fyMin, yMin); fxMax = Math.max(fxMax, xMax); fyMax = Math.max(fyMax, yMax);
      maxPoints = Math.max(maxPoints, n); maxContours = Math.max(maxContours, g.contours.length);
      glyf.i16(g.contours.length).i16(xMin).i16(yMin).i16(xMax).i16(yMax);
      let end = -1;
      for (const c of g.contours) { end += c.length; glyf.u16(end); }
      glyf.u16(0); // no instructions
      let first = true;
      // flags: on-curve bit; OVERLAP_SIMPLE (0x40) on the first point, as the capsules overlap
      for (const c of g.contours) for (const q of c) { glyf.u8((q.on ? 1 : 0) | (first ? 0x40 : 0)); first = false; }
      let px = 0;
      for (const c of g.contours) for (const q of c) { glyf.i16(q.x - px); px = q.x; }
      let py = 0;
      for (const c of g.contours) for (const q of c) { glyf.i16(q.y - py); py = q.y; }
      glyf.pad(4);
    }
    loca.push(glyf.bytes.length);
    const locaW = writer();
    for (const off of loca) locaW.u32(off);

    const numGlyphs = glyphs.length;
    const advMax = Math.max(...glyphs.map((g) => g.advance));
    const inked = glyphs.filter((g) => g.contours.length);
    const minRsb = inked.length ? Math.min(...inked.map((g) => g.advance - g.xMax)) : 0;
    const ascent = Math.max(ASC, fyMax), descent = Math.max(DESC, -fyMin);

    const head = writer().u32(0x00010000).u32(0x00010000).u32(0).u32(0x5F0F3CF5).u16(0x000B).u16(UPM);
    // created and modified: seconds since 1904 (64-bit)
    const secs = Math.floor((o.date || Date.now()) / 1000) + 2082844800;
    for (let i = 0; i < 2; i++) head.u32(Math.floor(secs / 4294967296)).u32(secs >>> 0);
    head.i16(fxMin).i16(fyMin).i16(fxMax).i16(fyMax).u16(weight[0] === 'bold' ? 1 : 0).u16(8).i16(2).i16(1).i16(0);

    const hhea = writer().u32(0x00010000).i16(ascent).i16(-descent).i16(0).u16(advMax)
      .i16(inked.length ? Math.min(...inked.map((g) => g.lsb)) : 0).i16(minRsb)
      .i16(inked.length ? Math.max(...inked.map((g) => g.xMax)) : 0).i16(1).i16(0).i16(0)
      .i16(0).i16(0).i16(0).i16(0).i16(0).u16(numGlyphs);

    const maxp = writer().u32(0x00010000).u16(numGlyphs).u16(maxPoints).u16(maxContours).u16(0).u16(0)
      .u16(2).u16(0).u16(0).u16(0).u16(0).u16(0).u16(0).u16(0).u16(0);

    const hmtx = writer();
    for (const g of glyphs) hmtx.u16(g.advance).i16(g.lsb);

    // cmap: format 4, one segment per character (and U+00A0 as a space), for Windows Unicode and Unicode
    const map = glyphs.map((g, i) => [g.code, i]).filter(([c]) => c >= 0);
    map.push([0xA0, 1]);
    map.sort((a, b) => a[0] - b[0]);
    const segs = map.map(([c, gid]) => [c, c, (gid - c + 65536) % 65536]).concat([[0xFFFF, 0xFFFF, 1]]);
    const segX2 = segs.length * 2;
    const sr = 2 * 2 ** Math.floor(Math.log2(segs.length));
    const sub = writer().u16(4).u16(16 + segs.length * 8).u16(0).u16(segX2).u16(sr).u16(Math.log2(sr / 2)).u16(segX2 - sr);
    for (const s of segs) sub.u16(s[1]);
    sub.u16(0);
    for (const s of segs) sub.u16(s[0]);
    for (const s of segs) sub.u16(s[2]);
    for (let i = 0; i < segs.length; i++) sub.u16(0);
    const cmap = writer().u16(0).u16(2).u16(0).u16(3).u32(20).u16(3).u16(1).u32(20);
    cmap.add(sub.bytes);

    const avg = Math.round(glyphs.slice(1).reduce((t, g) => t + g.advance, 0) / Math.max(1, numGlyphs - 1));
    const codes = map.map(([c]) => c);
    const os2 = writer().u16(4).i16(avg).u16(weight[3]).u16(5).u16(0) // version, xAvgCharWidth, weight, width, fsType: installable
      .i16(650).i16(600).i16(0).i16(75).i16(650).i16(600).i16(0).i16(350) // sub- and superscripts
      .i16(50).i16(260).i16(0); // strikeout, family class
    os2.u8(3); for (let i = 0; i < 9; i++) os2.u8(0); // PANOSE: script
    os2.u32(1).u32(0).u32(0).u32(0).tag('TGLS') // Unicode ranges: Basic Latin; vendor
      .u16(weight[0] === 'bold' ? 0x20 : 0x40).u16(Math.min(...codes)).u16(Math.max(...codes))
      .i16(ASC).i16(-DESC).i16(200).u16(ascent).u16(descent) // typo ascender, descender, line gap; win ascent, descent
      .u32(1).u32(0) // code pages: Latin 1
      .i16(XH).i16(CAP).u16(0).u16(32).u16(1);

    const names = [[1, family], [2, style], [3, family + ' ' + style + ' (TeXglass)'], [4, family + (style === 'Regular' ? '' : ' ' + style)], [5, 'Version 1.000'], [6, psName], [10, 'Made with TeXglass from handwriting']];
    const nameW = writer().u16(0).u16(names.length).u16(6 + names.length * 12);
    const strs = writer();
    for (const [id, text] of names) {
      const start = strs.bytes.length;
      for (const ch of text) { const c = ch.codePointAt(0); if (c > 0xFFFF) continue; strs.u16(c); }
      nameW.u16(3).u16(1).u16(0x409).u16(id).u16(strs.bytes.length - start).u16(start);
    }
    nameW.add(strs.bytes);

    const post = writer().u32(0x00030000).u32(0).i16(-100).i16(50).u32(0).u32(0).u32(0).u32(0).u32(0);

    const tables = { 'OS/2': os2, cmap, glyf, head, hhea, hmtx, loca: locaW, maxp, name: nameW, post };
    const tags = Object.keys(tables).sort();
    const n = tags.length;
    const es = Math.floor(Math.log2(n)), range = 16 * 2 ** es;
    const out = writer().u32(0x00010000).u16(n).u16(range).u16(es).u16(n * 16 - range);
    let offset = 12 + n * 16;
    const placed = [];
    for (const t of tags) {
      const b = tables[t].bytes;
      out.tag(t).u32(checksum(b)).u32(offset).u32(b.length);
      placed.push([t, offset]);
      offset += Math.ceil(b.length / 4) * 4;
    }
    for (const t of tags) { out.add(tables[t].bytes); out.pad(4); }
    const file = new Uint8Array(out.bytes);
    // head.checkSumAdjustment, once the whole file is known
    const headAt = placed.find(([t]) => t === 'head')[1];
    const adj = (0xB1B0AFBA - checksum(file)) >>> 0;
    file[headAt + 8] = adj >>> 24; file[headAt + 9] = (adj >>> 16) & 255; file[headAt + 10] = (adj >>> 8) & 255; file[headAt + 11] = adj & 255;
    return file;
  }

  // ---------------------------------------------------------------------------
  // Keeping it on this device
  // ---------------------------------------------------------------------------

  function storage(win) {
    let dbp = null;
    const db = () => dbp || (dbp = new Promise((res) => {
      try {
        const req = win.indexedDB.open(DB, 1);
        req.onupgradeneeded = () => req.result.createObjectStore(STORE);
        req.onsuccess = () => res(req.result);
        req.onerror = req.onblocked = () => res(null);
      } catch (e) { res(null); }
    }));
    const run = async (mode, fn) => {
      const d = await db();
      if (!d) return undefined;
      return new Promise((res) => {
        try {
          const t = d.transaction(STORE, mode);
          const req = fn(t.objectStore(STORE));
          t.oncomplete = () => res(mode === 'readonly' ? req.result : true);
          t.onerror = t.onabort = () => res(mode === 'readonly' ? undefined : false);
        } catch (e) { res(undefined); }
      });
    };
    return {
      get: () => run('readonly', (s) => s.get(SLOT)),
      getFile: () => run('readonly', (s) => s.get(FILE_SLOT)),
      /** Writes the file only if still(), checked inside the write's own transaction (see loadFile). */
      async putFile(v, still = () => true) {
        let wrote = false;
        const ok = await run('readwrite', (s) => { if (still()) { wrote = true; return s.put(v, FILE_SLOT); } return null; });
        return ok ? (wrote ? true : 'superseded') : false;
      },
      removeFile: () => run('readwrite', (s) => s.delete(FILE_SLOT)),
      put: (v) => run('readwrite', (s) => s.put(v, SLOT)),
      /** Reads, changes (apply(old) → new) and writes in one transaction: no other tab's write is lost in between. */
      async update(apply) {
        const d = await db();
        if (!d) return undefined;
        return new Promise((res) => {
          try {
            const t = d.transaction(STORE, 'readwrite');
            const st = t.objectStore(STORE);
            const read = st.get(SLOT);
            let value;
            read.onsuccess = () => { value = apply(read.result); st.put(value, SLOT); };
            t.oncomplete = () => res(value);
            t.onerror = t.onabort = () => res(undefined);
          } catch (e) { res(undefined); }
        });
      },
    };
  }
  // A font as kept: { v, name, weight, glyphs: { char: strokes }, t: { char: when written },
  // gone: { char: when cleared }, st: when the name or thickness changed }. The times
  // let two devices' fonts merge character by character (mergeFonts): the later change wins.
  // pt: when the pen was chosen, its own time (and its own note in the gist) so that a viewer
  // from before pens, changing the name or thickness, leaves the pen as it is.
  // even (0 as written … 100 very even, see evenPlan) and et, its time: the same, for evening out
  const empty = () => ({ v: 1, name: 'My handwriting', weight: 'regular', pen: PEN_DEFAULT, even: 0, glyphs: {}, t: {}, gone: {}, st: '', pt: '', et: '' });
  const LEGACY_TIME = '2000-01-01T00:00:00.000Z';
  const isTime = (x) => typeof x === 'string' && !Number.isNaN(Date.parse(x));
  const ms = (x) => (isTime(x) ? Date.parse(x) : 0);
  // strokes as they may be kept: whole-number points inside a generous box, so nothing
  // read from elsewhere (a synced gist) can make the font builder overflow
  function cleanStrokes(s) {
    if (!Array.isArray(s)) return [];
    const out = [];
    for (const p of s.slice(0, 200)) {
      if (!Array.isArray(p) || p.length < 2) continue;
      const pr = pressOf(p), pts = pointsOf(p);
      const q = [], qp = [];
      for (let i = 0; i + 1 < Math.min(pts.length, 8000); i += 2) {
        const x = +pts[i], y = +pts[i + 1];
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        q.push(Math.max(-500, Math.min(1500, Math.round(x))), Math.max(-500, Math.min(1500, Math.round(y))));
        // the pressure at the same point (one per point, whole numbers 0–100); kept only when every point has one
        if (pr) { const v = +pr[i / 2]; qp.push(Number.isFinite(v) ? Math.max(0, Math.min(100, Math.round(v))) : NaN); }
      }
      if (q.length < 2) continue;
      if (pr && qp.length === q.length / 2 && qp.every((v) => !Number.isNaN(v))) q.push(qp);
      out.push(q);
    }
    return out;
  }
  function normalize(f) {
    const out = empty();
    if (!f || typeof f !== 'object') return out;
    if (typeof f.name === 'string') out.name = clampName(f.name, out.name);
    if (WEIGHTS.some((x) => x[0] === f.weight)) out.weight = f.weight;
    if (PENS.some((x) => x[0] === f.pen)) out.pen = f.pen;
    if (Number.isFinite(+f.even) && f.even !== null && f.even !== '') out.even = Math.round(clamp(+f.even, 0, 100));
    if (f.glyphs && typeof f.glyphs === 'object') {
      for (const c of Object.keys(f.glyphs)) {
        const s = cleanStrokes(f.glyphs[c]);
        if (c.length === 1 && s.length) out.glyphs[c] = s;
      }
    }
    for (const [k, into] of [['t', out.t], ['gone', out.gone]]) {
      if (f[k] && typeof f[k] === 'object') for (const [c, when] of Object.entries(f[k])) if (c.length === 1 && isTime(when)) into[c] = when;
    }
    if (isTime(f.st)) out.st = f.st;
    // a font kept before syncing (no st) whose name or thickness was set: those count
    // from a fixed old time, so they reach other devices yet lose to any real change
    else if (out.name !== empty().name || out.weight !== empty().weight) out.st = LEGACY_TIME;
    if (isTime(f.pt)) out.pt = f.pt;
    else if (out.pen !== empty().pen) out.pt = LEGACY_TIME;
    if (isTime(f.et)) out.et = f.et;
    else if (out.even !== empty().even) out.et = LEGACY_TIME;
    return out;
  }
  /**
   * Two copies of a font as one: for each character, whichever copy changed it
   * last (written or cleared); the name and thickness from the later change.
   */
  function mergeFonts(a, b) {
    a = normalize(a); b = normalize(b);
    const out = empty();
    // on a tie, b: what came in (a sync) or what was just done (the maker saving), so
    // every device ends up with what the gist holds
    const ns = ms(b.st) >= ms(a.st) ? b : a;
    out.name = ns.name; out.weight = ns.weight; out.st = ns.st;
    const np = ms(b.pt) >= ms(a.pt) ? b : a;
    out.pen = np.pen; out.pt = np.pt;
    const ne = ms(b.et) >= ms(a.et) ? b : a;
    out.even = ne.even; out.et = ne.et;
    const chars = new Set([...Object.keys(a.glyphs), ...Object.keys(a.gone), ...Object.keys(b.glyphs), ...Object.keys(b.gone)]);
    for (const c of chars) {
      // a copy's say on c: when it last wrote or cleared it (a glyph without a time is the oldest)
      const say = (f) => (f.glyphs[c] ? { w: true, t: ms(f.t[c]) } : f.gone[c] ? { w: false, t: ms(f.gone[c]) } : null);
      const x = say(a), y = say(b);
      const win = !y || (x && x.t > y.t) ? [a, x] : [b, y];
      const [f, s] = win;
      if (!s) continue;
      if (s.w) { out.glyphs[c] = f.glyphs[c]; if (f.t[c]) out.t[c] = f.t[c]; }
      else out.gone[c] = f.gone[c];
    }
    return out;
  }
  function sameFont(a, b) { return JSON.stringify(normalize(a)) === JSON.stringify(normalize(b)); }

  // --- sync, through the notes gist (src/notes-sync.js, file texglass-handfont.json) ---
  // The font as one record, like a paper's notes: each written character a "note"
  // { id: 'g<code>', kind: 'glyph', anchor: { c, s: strokes } }, the name and
  // thickness one more, cleared characters in `deleted`. NotesSync.merge then
  // keeps the later change of each, as mergeFonts does here.
  const SYNC_KEY = 'handfont';
  const gid = (c) => 'g' + c.charCodeAt(0);
  function toRecord(f) {
    f = normalize(f);
    const notes = [];
    for (const c of Object.keys(f.glyphs).sort()) {
      const t = f.t[c] || new Date(0).toISOString();
      notes.push({ id: gid(c), kind: 'glyph', anchor: { c, s: f.glyphs[c] }, created: t, updated: t });
    }
    if (f.st) notes.push({ id: 'settings', kind: 'handfont', anchor: { name: f.name, weight: f.weight }, created: f.st, updated: f.st });
    if (f.pt) notes.push({ id: 'pen', kind: 'handfont-pen', anchor: { pen: f.pen }, created: f.pt, updated: f.pt });
    // a note of its own too, which viewers from before it read past and keep
    if (f.et) notes.push({ id: 'even', kind: 'handfont-even', anchor: { even: f.even }, created: f.et, updated: f.et });
    const deleted = {};
    for (const [c, t] of Object.entries(f.gone)) deleted[gid(c)] = t;
    return { paper: SYNC_KEY, title: 'My handwriting font', notes, deleted, progress: {} };
  }
  function fromRecord(r) {
    const f = { glyphs: {}, t: {}, gone: {} };
    for (const n of (r && Array.isArray(r.notes) ? r.notes : [])) {
      const a = n && n.anchor;
      if (!a || typeof n.id !== 'string') continue;
      if (n.kind === 'glyph' && typeof a.c === 'string' && a.c.length === 1 && n.id === gid(a.c)) {
        f.glyphs[a.c] = a.s; if (isTime(n.updated)) f.t[a.c] = n.updated;
      } else if (n.kind === 'handfont' && n.id === 'settings') {
        f.name = a.name; f.weight = a.weight; f.st = n.updated;
      } else if (n.kind === 'handfont-pen' && n.id === 'pen') {
        f.pen = a.pen; f.pt = n.updated;
      } else if (n.kind === 'handfont-even' && n.id === 'even') {
        f.even = a.even; f.et = n.updated;
      }
    }
    for (const [id, t] of Object.entries((r && r.deleted) || {})) {
      const m = /^g(\d+)$/.exec(id);
      if (m && isTime(t)) { const c = String.fromCharCode(+m[1]); if (!f.glyphs[c] || ms(t) >= ms(f.t[c])) { delete f.glyphs[c]; f.gone[c] = t; } }
    }
    return normalize(f);
  }
  // the app's notes sync, when there is one (connectSync)
  let syncHooks = null;
  /** The font kept on this device, as a record for the notes gist. */
  async function syncRecord(win) { return toRecord(await storage(win).get()); }
  /**
   * Takes in the font from the gist (a merged record): the later change of each
   * character wins. Returns whether anything here changed.
   */
  async function applyRecord(win, record, allowed) {
    let changed = false;
    const theirs = fromRecord(record);
    const value = await storage(win).update((cur) => {
      // allowed(): sync still on, checked again inside the transaction that writes
      if (allowed && !allowed()) return cur;
      const merged = mergeFonts(cur, theirs);
      changed = !sameFont(cur, merged);
      return merged;
    });
    if (value === undefined || !changed) return false;
    const doc = win.document;
    if (openOne && openOne.took) openOne.took(value);
    else await useStored(doc);
    announce(win);
    return true;
  }
  const written = (f) => Object.keys(f.glyphs).filter((c) => f.glyphs[c].length).length;

  /**
   * Loads bytes as `family` and, if still wanted (current() says so once the
   * load is done), swaps it in for the face of that name. The old face stays
   * until the new one is ready, so text never falls back in between.
   */
  async function addFace(doc, family, bytes, current = () => true) {
    const win = doc.defaultView;
    if (!win.FontFace || !doc.fonts) return false;
    let face;
    try {
      face = new win.FontFace(family, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
      await face.load();
    } catch (e) { return false; }
    if (!current()) return false; // a newer request (or switching it off) came while this loaded
    for (const f of [...doc.fonts]) if (f !== face && f.family.replace(/["']/g, '') === family) doc.fonts.delete(f);
    doc.fonts.add(face);
    return true;
  }
  const lsOf = (win) => ({
    get(k) { try { return win.localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { if (v == null) win.localStorage.removeItem(k); else win.localStorage.setItem(k, v); } catch (e) { /* not kept */ } },
  });

  /**
   * Puts the saved font into the handwritten look when the reader chose to use
   * it (and takes it out otherwise). Characters it lacks come from Kalam.
   */
  async function useStored(doc, given) {
    const win = doc.defaultView;
    const html = doc.documentElement;
    // each call supersedes the ones before it: a slower, older load never wins
    const gen = (doc.__tgHandFontGen = (doc.__tgHandFontGen || 0) + 1);
    const current = () => doc.__tgHandFontGen === gen && lsOf(win).get(KEYS.use) === '1';
    const off = () => { if (html.dataset.hand === 'mine') html.dataset.hand = 'kalam'; delete html.dataset.handHas; return false; };
    if (!current()) return off();
    // a loaded font file, while there is one, is used instead of the font made here
    const file = await storage(win).getFile();
    if (doc.__tgHandFontGen !== gen) return false;
    if (file && file.bytes) {
      if (!(await addFace(doc, FAMILY, new Uint8Array(file.bytes), current))) return false;
      html.dataset.hand = 'mine';
      delete html.dataset.handHas; // which whole ≠ ∉ it has is not known: KaTeX's own stay
      return true;
    }
    const f = given || normalize(await storage(win).get());
    if (doc.__tgHandFontGen !== gen) return false;
    if (!current() || !written(f)) return off();
    if (!(await addFace(doc, FAMILY, buildFont({ ...f, name: FAMILY }), current))) return false;
    html.dataset.hand = 'mine';
    // the characters KaTeX builds from pieces (≠, ∉: see markNegations in src/texglass.js) that
    // this font has whole, for notes.css to show instead
    html.dataset.handHas = WHOLE.filter((c) => (f.glyphs[c] || []).length).join(' ');
    return true;
  }
  /**
   * Load a font file (.ttf, .otf, .woff, .woff2) for the handwritten look. It is
   * checked by loading it, kept in this browser only (not synced: the gist has a
   * size limit, and fonts often may not be shared), and used instead of the font
   * made here until it is removed. Returns { ok, name } or { ok: false, error }.
   */
  async function loadFile(doc, file) {
    const win = doc.defaultView;
    // every load and remove takes a turn: a slow earlier load (a big file, a slow disk) that
    // finishes after a later load or a remove gives way instead of bringing its font back
    const op = fileTurn(win);
    const gone = { ok: false, superseded: true };
    const still = () => win.__tgHandFontFileOp === op;
    const name = String((file && file.name) || 'font');
    if (!FILE_TYPES.some((x) => name.toLowerCase().endsWith(x))) return { ok: false, error: 'That is not a font file. Pick a .ttf, .otf, .woff or .woff2 file.' };
    if (file.size > FILE_MAX) return { ok: false, error: 'That font file is too big (over 10 MB).' };
    let bytes;
    try { bytes = new Uint8Array(await file.arrayBuffer()); } catch (e) { return still() ? { ok: false, error: 'The file could not be read.' } : gone; }
    if (!still()) return gone;
    if (win.FontFace) {
      try { await new win.FontFace('TeXglass font check', bytes.slice().buffer).load(); } catch (e) { return still() ? { ok: false, error: 'This browser could not read “' + name + '” as a font.' } : gone; }
    }
    if (!still()) return gone;
    // checked again inside the write's transaction: IndexedDB runs writes to one store in turn
    const kept = await storage(win).putFile({ name, bytes: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), added: new Date().toISOString() }, still);
    if (kept === 'superseded') return gone;
    if (!kept) return { ok: false, error: 'The font could not be kept in this browser (storage full or private browsing).' };
    lsOf(win).set(KEYS.use, '1');
    await useStored(doc);
    // the font is put into the page last of all: a later load or remove may have come meanwhile
    if (!still()) return gone;
    announce(win);
    return { ok: true, name };
  }
  /** Back to the font made here (or the usual hand): forgets the loaded file. */
  async function removeFile(doc) {
    const win = doc.defaultView;
    const op = fileTurn(win); // a load still under way gives way (see loadFile)
    await storage(win).removeFile();
    await useStored(doc);
    announce(win);
    return win.__tgHandFontFileOp === op ? { ok: true } : { ok: false, superseded: true };
  }
  const fileTurn = (win) => (win.__tgHandFontFileOp = (win.__tgHandFontFileOp || 0) + 1);
  /** The loaded font file's name, or null. */
  async function fileName(win) {
    const f = await storage(win).getFile();
    return f && f.bytes ? f.name : null;
  }

  /** Other tabs pick up a changed font. */
  function listen(doc) {
    const win = doc.defaultView;
    if (!win.BroadcastChannel || doc.__tgHandFontListen) return;
    doc.__tgHandFontListen = true;
    // a channel also hears the other channels of its own page: skip what this page sent
    try { new win.BroadcastChannel(CHANNEL).onmessage = (e) => { if (!e.data || e.data.from !== tabId(win)) useStored(doc); }; } catch (e) { /* one tab only */ }
  }
  const tabId = (win) => win.__tgHandFontTab || (win.__tgHandFontTab = Math.random().toString(36).slice(2));
  function announce(win) {
    try { const ch = new win.BroadcastChannel(CHANNEL); ch.postMessage({ from: tabId(win) }); ch.close(); } catch (e) { /* one tab only */ }
  }

  // ---------------------------------------------------------------------------
  // The font maker
  // ---------------------------------------------------------------------------

  const NS = 'http://www.w3.org/2000/svg';
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const GREEK = 'alpha beta gamma delta epsilon lunate_epsilon zeta eta theta script_theta iota kappa lambda mu nu xi omicron pi variant_pi rho variant_rho sigma final_sigma tau upsilon phi straight_phi chi psi omega'.split(' ');
  const SYMBOL_NAMES = { '−': 'minus', '⟹': 'long implies', '⟺': 'long if and only if', '±': 'plus or minus', '×': 'times', '÷': 'divided by', '⋅': 'dot operator', '≤': 'less than or equal', '≥': 'greater than or equal', '≠': 'not equal', '≈': 'approximately equal', '≡': 'identical to', '∼': 'tilde operator', '∈': 'element of', '∉': 'not an element of', '⊂': 'subset of', '⊆': 'subset of or equal', '∪': 'union', '∩': 'intersection', '∅': 'empty set', '∞': 'infinity', '∂': 'partial', '∇': 'nabla', '∀': 'for all', '∃': 'there exists', '¬': 'not', '→': 'right arrow', '⇒': 'implies', '⇔': 'if and only if', '↦': 'maps to', '∘': 'composition', '′': 'prime', '⟨': 'left angle bracket', '⟩': 'right angle bracket', '∑': 'sum', '∏': 'product', '∫': 'integral' };
  const charName = (c) => {
    const named = { ' ': 'space', '"': 'double quote', '\'': 'apostrophe', '`': 'backtick', '\\': 'backslash', '|': 'vertical bar', '_': 'underscore', '~': 'tilde', '^': 'caret', '-': 'hyphen', '.': 'full stop', ',': 'comma' }[c] || SYMBOL_NAMES[c];
    if (named) return named;
    const g = GROUPS[GROUPS.length - 2][1].indexOf(c);
    if (g >= 0 && g < GREEK.length) return GREEK[g].replace('_', ' ');
    if (g >= GREEK.length) return 'capital ' + GREEK['αβγδεϵζηθϑικλμνξοπϖρϱσςτυφϕχψω'.indexOf(c.toLowerCase())];
    return c;
  };
  /** The stroke as drawn in its box: smoothed through the midpoints, the same curve the font takes (smooth). */
  /**
   * A stroke written with pressure as drawn in its box: the outline the font takes
   * (the same tapered pieces, in box units), filled. r is half the thickness.
   */
  const inkD = (s, r, pen) => {
    const L = penLine(s, r, pen);
    let d = '';
    for (const c of L ? penContours(L, r, (x) => x, (x, y) => y) : []) {
      d += 'M' + c[0].x + ' ' + c[0].y;
      for (let j = 1; j <= c.length; j++) {
        const q = c[j % c.length];
        if (q.on) d += 'L' + q.x + ' ' + q.y;
        else { const e = c[(j + 1) % c.length]; d += 'Q' + q.x + ' ' + q.y + ' ' + e.x + ' ' + e.y; j++; }
      }
      d += 'Z';
    }
    return d;
  };

  /** A stroke as a path element in its box: a pen line, or a filled shape when written with pressure. */
  const strokeEl = (doc, el, s, r, penId) => {
    // the usual pen without pressure is a plain pen line; anything else, the shape the font takes
    if (pressOf(s) || (penId && penId !== PEN_DEFAULT)) { el.setAttribute('d', inkD(s, r, penOf(penId))); el.setAttribute('class', 'tg-hf-pressed'); }
    else { el.setAttribute('d', pathD(pointsOf(s))); el.removeAttribute('class'); }
    return el;
  };
  const pathD = (p) => {
    if (p.length < 4) return 'M' + p[0] + ' ' + p[1] + 'h0.1';
    let d = 'M' + p[0] + ' ' + p[1];
    for (const r of runs(p)) {
      if (r.length < 6) { d += 'L' + r[2] + ' ' + r[3]; continue; }
      for (let i = 2; i < r.length - 2; i += 2) d += 'Q' + r[i] + ' ' + r[i + 1] + ' ' + (r[i] + r[i + 2]) / 2 + ' ' + (r[i + 1] + r[i + 3]) / 2;
      d += 'L' + r[r.length - 2] + ' ' + r[r.length - 1];
    }
    return d;
  };

  let openOne = null;
  function open(o) {
    const doc = o.document;
    if (openOne) { openOne.focus(); if (o.pickFile) openOne.pickFile(); return openOne; }
    const win = doc.defaultView;
    const store = storage(win);
    const ls = lsOf(win);
    let font = empty();
    let penSeen = ls.get(KEYS.pen) === '1';
    const fingerWrites = ls.get(KEYS.finger) === '1';
    const history = []; // [char, strokes before], or [ALL, the glyphs Clear all removed] for Clear all
    const ALL = {}; // no character can be this
    let saveTimer = 0, previewTimer = 0;
    const back = doc.activeElement;

    const wrap = doc.createElement('div');
    wrap.className = 'tg-hf';
    wrap.setAttribute('role', 'dialog');
    wrap.setAttribute('aria-modal', 'true');
    wrap.setAttribute('aria-label', 'My handwriting font');
    wrap.innerHTML =
      '<div class="tg-hf-top">' +
        '<h2>My handwriting font</h2>' +
        '<button type="button" class="tg-hf-icon" data-hf="undo" aria-label="Undo" title="Undo the last stroke (Ctrl+Z)" disabled>↶</button>' +
        '<label class="tg-hf-weight">Boxes <select data-hf="box" title="How big the writing boxes are on screen; it changes nothing in the font">' + BOX_SIZES.map(([id, name]) => '<option value="' + id + '">' + name + '</option>').join('') + '</select></label>' +
        '<label class="tg-hf-weight">Pen <select data-hf="pen">' + PENS.map(([id, name]) => '<option value="' + id + '">' + name + '</option>').join('') + '</select></label>' +
        '<label class="tg-hf-weight">Thickness <select data-hf="weight">' + WEIGHTS.map(([id, name]) => '<option value="' + id + '">' + name + '</option>').join('') + '</select></label>' +
        '<button type="button" class="tg-hf-close" data-hf="close" aria-label="Close the font maker" title="Close (Esc)">×</button>' +
      '</div>' +
      '<p class="tg-hf-help">Write each character once in its box, sitting on the baseline: small letters up to the dotted line, capitals and digits up to the top line, tails below. Characters you leave blank are taken from the usual handwriting. Greek letters and maths symbols are optional; formulas in the handwritten look use them. The dashed middle line (in the maths boxes and in + = < >) is where those sit.</p>' +
      '<nav class="tg-hf-jump" aria-label="Jump to">' + GROUPS.map(([name], i) => '<button type="button" data-hf-jump="' + i + '">' + esc(name) + '</button>').join('') + '</nav>' +
      '<div class="tg-hf-scroll">' +
        // the optional groups (Greek, maths) are folded until opened, or until they hold writing
        GROUPS.map(([name, chars, extra], i) => (extra
          ? '<details class="tg-hf-more" data-hf-group="' + i + '"><summary><h3>' + esc(name) + ' <span class="tg-hf-opt">(optional, for formulas)</span></h3></summary><div class="tg-hf-grid">'
          : '<section data-hf-group="' + i + '"><h3>' + esc(name) + '</h3><div class="tg-hf-grid">') +
          [...chars].map((c) => '<div class="tg-hf-cell" data-char="' + esc(c) + '">' +
            '<svg class="tg-hf-box" viewBox="0 0 1000 1000" role="img" aria-label="Box for ' + esc(charName(c)) + '">' +
              '<line class="tg-hf-guide" x1="0" x2="1000" y1="' + (ASC - CAP) + '" y2="' + (ASC - CAP) + '"/>' +
              (ON_AXIS.includes(c) ? '<line class="tg-hf-guide tg-hf-axis" x1="0" x2="1000" y1="' + (ASC - AXIS) + '" y2="' + (ASC - AXIS) + '"/>' : '') +
              '<line class="tg-hf-guide tg-hf-xh" x1="0" x2="1000" y1="' + (ASC - XH) + '" y2="' + (ASC - XH) + '"/>' +
              '<line class="tg-hf-guide tg-hf-base" x1="0" x2="1000" y1="' + ASC + '" y2="' + ASC + '"/>' +
              '<text class="tg-hf-ghost" x="500" y="' + ASC + '" text-anchor="middle">' + esc(c) + '</text>' +
              '<g class="tg-hf-ink"></g>' +
            '</svg>' +
            '<span class="tg-hf-label">' + esc(c) + '</span>' +
            (KIND[c] ? '<button type="button" class="tg-hf-odd" data-hf="why" hidden>!</button>' : '') +
            '<button type="button" class="tg-hf-x" data-hf="clear-one" aria-label="Clear ' + esc(charName(c)) + '" title="Write it again" hidden>×</button>' +
          '</div>').join('') +
        '</div>' + (extra ? '</details>' : '</section>')).join('') +
      '</div>' +
      '<div class="tg-hf-even"><label>Even out my letters <span class="tg-hf-even-end" aria-hidden="true">As written</span>' +
        '<input type="range" data-hf="even" min="0" max="100" step="10" value="0" title="Moves each letter towards the baseline, the usual height of its kind and the usual slant, in the font only: what you wrote stays as it is">' +
        '<span class="tg-hf-even-end" aria-hidden="true">Very even</span></label>' +
        '<p class="tg-hf-odd-sum" aria-live="polite"></p></div>' +
      '<div class="tg-hf-try"><label>Try it <input type="text" data-hf="sample" value="The quick brown fox jumps over the lazy dog. 0123456789" spellcheck="false"></label>' +
        '<p class="tg-hf-sample" aria-live="off"></p></div>' +
      '<div class="tg-hf-bottom">' +
        '<span class="tg-hf-count"></span>' +
        '<label class="tg-hf-name">Name <input type="text" data-hf="name" maxlength="60" spellcheck="false"></label>' +
        '<label class="tg-hf-use"><input type="checkbox" data-hf="use"> Use for the handwritten look</label>' +
        '<button type="button" data-hf="download">Download font (.ttf)</button>' +
        '<button type="button" data-hf="clear-all">Clear all</button>' +
        '<button type="button" data-hf="load-file" title="Use a font file you have (.ttf, .otf, .woff, .woff2) for the handwritten look instead; it stays in this browser and is not synced">Load a font file…</button>' +
      '</div>' +
      '<p class="tg-hf-file" hidden><span></span> <button type="button" data-hf="remove-file">Remove it</button></p>' +
      // outside the parts kept inert while the writing loads, so … → Load a font file… can open it at once
      '<input type="file" data-hf="file" accept="' + FILE_TYPES.join(',') + '" hidden>' +
      '<p class="tg-hf-status" role="status" aria-live="polite"></p>' +
      (syncHooks ? '<p class="tg-hf-sync">' + (syncHooks.on() ? 'Your font syncs to your other devices when you close this.'
        : 'To have this font on your other devices too, sync your notes with GitHub (⋯ menu) and tick “Also sync my handwriting font”.') + '</p>' : '');
    doc.body.append(wrap);
    const statusEl = wrap.querySelector('.tg-hf-status');
    const status = (m) => { statusEl.textContent = m || ''; };
    const scroller = wrap.querySelector('.tg-hf-scroll');
    const sample = wrap.querySelector('.tg-hf-sample');
    const sampleIn = wrap.querySelector('[data-hf="sample"]');
    const nameIn = wrap.querySelector('[data-hf="name"]');
    const weightIn = wrap.querySelector('[data-hf="weight"]');
    const penIn = wrap.querySelector('[data-hf="pen"]');
    const evenIn = wrap.querySelector('[data-hf="even"]');
    const evenWord = (v) => (v <= 0 ? 'as written' : v >= 100 ? 'very even' : v + ' percent even');
    // drawn as the shape the font takes (not a plain pen line), so the thickness is in its shape
    const drawnAsShape = (c) => (font.glyphs[c] || []).length > 0 && (font.pen !== PEN_DEFAULT || font.glyphs[c].some(pressOf));
    const boxIn = wrap.querySelector('[data-hf="box"]');
    const setBox = (v) => {
      const size = BOX_SIZES.some((x) => x[0] === v) ? v : BOX_DEFAULT;
      wrap.dataset.box = size;
      boxIn.value = size;
      return size;
    };
    setBox(ls.get(KEYS.box));
    boxIn.addEventListener('change', () => { const v = setBox(boxIn.value); ls.set(KEYS.box, v === BOX_DEFAULT ? null : v); });
    const useIn = wrap.querySelector('[data-hf="use"]');
    const undoBtn = wrap.querySelector('[data-hf="undo"]');
    const cellOf = (c) => wrap.querySelector('.tg-hf-cell[data-char="' + (win.CSS && win.CSS.escape ? win.CSS.escape(c) : c) + '"]');

    function drawCell(c) {
      const cell = cellOf(c);
      if (!cell) return;
      const g = cell.querySelector('.tg-hf-ink');
      g.textContent = '';
      const strokes = font.glyphs[c] || [];
      for (const s of strokes) g.append(strokeEl(doc, doc.createElementNS(NS, 'path'), s, radius(), font.pen));
      cell.classList.toggle('tg-hf-done', strokes.length > 0);
      if (strokes.length) { const more = cell.closest('details'); if (more) more.open = true; }
      cell.querySelector('.tg-hf-x').hidden = !strokes.length;
    }
    const radius = () => (WEIGHTS.find((x) => x[0] === font.weight) || WEIGHTS[1])[2] / 2;
    function setWidth() {
      const w = (WEIGHTS.find((x) => x[0] === font.weight) || WEIGHTS[1])[2];
      wrap.style.setProperty('--tg-hf-w', String(w));
    }
    function count() {
      const n = written(font);
      const basic = [...BASIC].filter((c) => (font.glyphs[c] || []).length).length;
      wrap.querySelector('.tg-hf-count').textContent = basic + ' of ' + BASIC.length + ' written' + (n > basic ? ', and ' + (n - basic) + ' Greek and maths' : '');
      wrap.querySelector('[data-hf="download"]').disabled = !n;
      marks();
    }
    // the letters that stand out from the rest of their kind, as they go into the font
    // (after evening out): a mark on the box, and a line naming them
    function marks() {
      const plan = evenPlan(font.glyphs, font.even);
      const odd = [];
      for (const c of [...CHARS].filter((x) => KIND[x])) { // in the order of the boxes
        const cell = cellOf(c);
        const m = cell && cell.querySelector('.tg-hf-odd');
        if (!m) continue;
        const flags = (plan[c] && plan[c].flags) || [];
        m.hidden = !flags.length;
        cell.classList.toggle('tg-hf-stands-out', flags.length > 0);
        if (!flags.length) { m.removeAttribute('title'); m.removeAttribute('aria-label'); m.dataset.why = ''; continue; }
        const text = flags.map(flagText).join('; ');
        m.title = text;
        m.dataset.why = charName(c) + ': ' + text + '.';
        m.setAttribute('aria-label', 'Why ' + charName(c) + ' stands out');
        odd.push(c);
      }
      const sum = wrap.querySelector('.tg-hf-odd-sum');
      sum.textContent = !odd.length ? ''
        : (odd.length === 1 ? '1 letter stands out' : odd.length + ' letters stand out') + ' (marked !): ' + odd.join(' ') +
          '. Tap or rest on a mark to see why. Write ' + (odd.length === 1 ? 'it' : 'them') + ' again' + (font.even < 100 ? ', or even out your letters more' : '') + '.';
    }
    function changed(kind) {
      count();
      undoBtn.disabled = !history.length;
      clearTimeout(saveTimer);
      saveTimer = setTimeout(save, kind === 'now' ? 0 : 400);
      clearTimeout(previewTimer);
      previewTimer = setTimeout(preview, PREVIEW_WAIT);
    }
    // Saving only stores the writing. The page itself (and other tabs) take the new font
    // when the maker closes: swapping the font of the whole paper behind the maker after
    // every stroke makes the browser lay the paper out again while the pen is writing.
    let pageStale = false;
    let unsynced = false;
    async function save() {
      saveTimer = 0;
      pageStale = true;
      unsynced = true;
      // merged into what is kept, so a change another tab (or a sync) made meanwhile stays
      const ok = await store.update((cur) => mergeFonts(cur, font));
      if (ok === false || ok === undefined) status('This browser could not keep your writing (storage is full or turned off). Download the font to keep it.');
      else if (!sameFont(ok, font)) took(ok);
    }
    // when a character was last written or cleared here, so syncing keeps the later change
    function stamp(c) {
      const now = new Date().toISOString();
      if ((font.glyphs[c] || []).length) { font.t[c] = now; delete font.gone[c]; }
      else { font.gone[c] = now; delete font.t[c]; }
    }
    // writing that came in from elsewhere (another tab, a sync): merged in by character;
    // a box being written in waits until the pen lifts
    let taken = null;
    function took(value) {
      if (act && !act.scroll) { taken = taken ? mergeFonts(taken, value) : value; return; }
      taken = null;
      const before = font;
      font = mergeFonts(font, value);
      if (sameFont(before, font)) return;
      nameIn.value = font.name;
      weightIn.value = font.weight;
      penIn.value = font.pen;
      evenIn.value = String(font.even);
      evenIn.setAttribute('aria-valuetext', evenWord(font.even));
      setWidth();
      // a pressed letter's shape (or any other pen's) has the thickness in it, so a new
      // thickness redraws those too; a new pen redraws every letter
      const thicker = before.weight !== font.weight, newPen = before.pen !== font.pen;
      for (const c of CHARS) {
        if (JSON.stringify(before.glyphs[c] || null) !== JSON.stringify(font.glyphs[c] || null) || newPen || (thicker && drawnAsShape(c))) drawCell(c);
      }
      count();
      pageStale = true;
      clearTimeout(previewTimer);
      previewTimer = setTimeout(preview, PREVIEW_WAIT);
    }
    let previewGen = 0;
    async function preview() {
      previewTimer = 0;
      // not while the pen is down: building and loading the font waits for a pause
      if (act && !act.scroll) { previewTimer = setTimeout(preview, PREVIEW_WAIT); return; }
      const gen = ++previewGen;
      sample.textContent = sampleIn.value;
      if (!written(font)) { sample.style.fontFamily = ''; return; }
      if (await addFace(doc, PREVIEW_FAMILY, buildFont({ ...font, name: PREVIEW_FAMILY }), () => gen === previewGen && openOne && openOne.el === wrap)) {
        sample.style.fontFamily = '"' + PREVIEW_FAMILY + '", "Notes Kalam", cursive';
      }
    }

    // --- writing in the boxes ---------------------------------------------
    let act = null;
    let frame = 0; // the drawing of a stroke waits for the next frame, once per frame
    const PREVIEW_WAIT = 700;
    let loaded = false; // nothing can be changed until the saved writing is in (it would overwrite the change)
    const fingersWrite = () => fingerWrites || !penSeen;
    // the box's place is measured once when the pen comes down (nothing moves while it writes)
    function at(r, e) {
      return [Math.round(((e.clientX - r.left) / r.width) * 1000), Math.round(((e.clientY - r.top) / r.height) * 1000)];
    }
    function paint() {
      frame = 0;
      if (!act || act.scroll) return;
      // only where the pen has been: a predicted point runs straight on along the tangent,
      // which on a curve draws a straight line out of it
      strokeEl(doc, act.path, act.pr ? act.p.concat([act.pr]) : act.p, radius(), font.pen);
    }
    // the pen's pressure (0–100), steadied a little: a pen reports it noisily, and as 0
    // at the first touch in some browsers (then the last one stands)
    function pressAt(e, last) {
      const v = e.pressure > 0 ? Math.round(e.pressure * 100) : last == null ? 50 : last;
      return last == null ? v : Math.round(last + 0.35 * (v - last));
    }
    scroller.addEventListener('pointerdown', (e) => {
      const svg = e.target.closest('.tg-hf-box');
      if (!loaded || act || (e.pointerType === 'mouse' && e.button !== 0)) return;
      if (e.pointerType === 'pen' && !penSeen) { penSeen = true; ls.set(KEYS.pen, '1'); }
      if (!svg || (e.pointerType === 'touch' && !fingersWrite())) {
        // a finger, once a pen has written: it scrolls the boxes (palm rejection)
        if (e.pointerType === 'touch') act = { id: e.pointerId, scroll: true, y: e.clientY, top: scroller.scrollTop };
        return;
      }
      e.preventDefault();
      const c = svg.closest('.tg-hf-cell').dataset.char;
      const rect = svg.getBoundingClientRect();
      const pt = at(rect, e);
      // a pen writes with its pressure; a finger or mouse at an even width
      const pr = e.pointerType === 'pen' ? [pressAt(e, null)] : null;
      const path = strokeEl(doc, doc.createElementNS(NS, 'path'), pr ? pt.concat([pr]) : pt, radius(), font.pen);
      svg.querySelector('.tg-hf-ink').append(path);
      act = { id: e.pointerId, c, svg, rect, path, p: pt, pr, t: e.timeStamp };
      try { svg.setPointerCapture(e.pointerId); } catch (err) { /* fine */ }
    });
    scroller.addEventListener('pointermove', (e) => {
      if (!act || e.pointerId !== act.id) return;
      if (act.scroll) { scroller.scrollTop = act.top - (e.clientY - act.y); return; }
      e.preventDefault();
      const events = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
      for (const ev of events.length ? events : [e]) {
        // a sample older than one already taken (a browser can hand back the pen-down
        // point among the coalesced ones) would draw a straight line back to it
        if (ev.timeStamp && act.t && ev.timeStamp < act.t) continue;
        if (ev.timeStamp) act.t = ev.timeStamp;
        const [x, y] = at(act.rect, ev);
        const n = act.p.length;
        const press = act.pr && pressAt(ev, act.pr[act.pr.length - 1]);
        if (Math.abs(x - act.p[n - 2]) + Math.abs(y - act.p[n - 1]) < 3) { if (act.pr) act.pr[act.pr.length - 1] = press; continue; }
        act.p.push(x, y);
        if (act.pr) act.pr.push(press);
      }
      if (!frame) frame = win.requestAnimationFrame(paint);
    });
    const end = (e) => {
      if (!act || e.pointerId !== act.id) return;
      const a = act;
      act = null;
      if (a.scroll) return;
      if (frame) { win.cancelAnimationFrame(frame); frame = 0; }
      if (e.type === 'pointercancel' && a.p.length < 6) { a.path.remove(); return; }
      history.push([a.c, (font.glyphs[a.c] || []).slice()]);
      if (history.length > 100) history.shift();
      font.glyphs[a.c] = (font.glyphs[a.c] || []).concat([a.pr ? a.p.concat([a.pr]) : a.p]);
      stamp(a.c);
      drawCell(a.c);
      changed();
      if (taken) took(taken);
    };
    scroller.addEventListener('pointerup', end);
    scroller.addEventListener('pointercancel', end);
    // Boxes scroll by hand (above). Without this a finger on a box can still zoom the page
    // in Safari, and Chrome drops the click of the next tap after such a touch.
    scroller.addEventListener('touchstart', (e) => { if (e.target.closest('.tg-hf-box')) e.preventDefault(); }, { passive: false });

    function undo() {
      const h = history.pop();
      if (!h) return;
      if (h[0] === ALL) {
        // only the letters Clear all took away, and only where nobody (another device,
        // another tab) has written that letter since: letters that came in stay
        for (const [c, strokes] of Object.entries(h[1])) {
          if ((font.glyphs[c] || []).length) continue;
          font.glyphs[c] = strokes;
          stamp(c);
        }
      } else {
        if (h[1].length) font.glyphs[h[0]] = h[1];
        else delete font.glyphs[h[0]];
        stamp(h[0]);
      }
      for (const c of h[0] === ALL ? CHARS : h[0]) drawCell(c);
      changed();
    }
    function download() {
      if (!written(font)) return;
      const bytes = buildFont(font);
      const blob = new win.Blob([bytes], { type: 'font/ttf' });
      const a = doc.createElement('a');
      a.href = win.URL.createObjectURL(blob);
      a.download = (font.name.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-') || 'my-handwriting') + '.ttf';
      doc.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => win.URL.revokeObjectURL(a.href), 4000);
      status('Saved ' + a.download + '. Open it to install the font on a computer; on an iPad, a font app installs it.');
    }

    wrap.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-hf], [data-hf-jump]');
      if (!b) return;
      if (b.dataset.hfJump && loaded) {
        const sec = wrap.querySelector('[data-hf-group="' + b.dataset.hfJump + '"]');
        if (sec.tagName === 'DETAILS') sec.open = true;
        sec.scrollIntoView({ block: 'start' });
        return;
      }
      const what = b.dataset.hf;
      if (what !== 'close' && !loaded) return;
      if (what === 'close') close();
      else if (what === 'undo') undo();
      else if (what === 'download') download();
      else if (what === 'why') status(b.dataset.why);
      else if (what === 'clear-one') {
        const c = b.closest('.tg-hf-cell').dataset.char;
        history.push([c, (font.glyphs[c] || []).slice()]);
        delete font.glyphs[c];
        stamp(c);
        drawCell(c);
        changed();
      } else if (what === 'clear-all') {
        if (!written(font)) return;
        if (b.dataset.confirm !== '1') {
          b.dataset.confirm = '1';
          b.textContent = 'Clear all ' + written(font) + '?';
          setTimeout(() => { b.dataset.confirm = ''; b.textContent = 'Clear all'; }, 4000);
          return;
        }
        b.dataset.confirm = ''; b.textContent = 'Clear all';
        const removed = {};
        for (const c of Object.keys(font.glyphs)) if (font.glyphs[c].length) removed[c] = font.glyphs[c];
        history.push([ALL, removed]);
        font.glyphs = {};
        for (const c of Object.keys(removed)) stamp(c);
        for (const c of CHARS) drawCell(c);
        changed();
        status('Cleared. Undo brings it back.');
      }
    });
    weightIn.addEventListener('change', () => { if (!loaded) return; font.weight = weightIn.value; font.st = new Date().toISOString(); setWidth(); for (const c of CHARS) if (drawnAsShape(c)) drawCell(c); changed(); });
    penIn.addEventListener('change', () => { if (!loaded) return; font.pen = penIn.value; font.pt = new Date().toISOString(); for (const c of CHARS) drawCell(c); changed(); });
    // evening out changes the font (and the Try it line), never the boxes: what was written stays
    evenIn.addEventListener('input', () => {
      if (!loaded) return;
      font.even = +evenIn.value; font.et = new Date().toISOString();
      evenIn.setAttribute('aria-valuetext', evenWord(font.even));
      changed();
    });
    nameIn.addEventListener('change', () => { if (!loaded) return; font.name = clampName(nameIn.value, 'My handwriting'); nameIn.value = font.name; font.st = new Date().toISOString(); changed(); });
    sampleIn.addEventListener('input', () => { sample.textContent = sampleIn.value; });
    useIn.addEventListener('change', async () => {
      if (!loaded) return;
      ls.set(KEYS.use, useIn.checked ? '1' : null);
      pageStale = false;
      await useStored(doc, font);
      announce(win);
      if (useIn.checked) {
        status(written(font) ? (doc.documentElement.dataset.look === 'notes' ? 'The handwritten look now uses your handwriting.'
          : 'Your handwriting is used when the handwritten look is on (the pen button in the toolbar).')
          : 'Write some characters first; the handwritten look uses them as soon as there are some.');
      } else status('The handwritten look is back to its usual hand.');
    });
    // a font file of the reader's own, used for the handwritten look instead of this writing
    const fileIn = wrap.querySelector('[data-hf="file"]');
    const fileLine = wrap.querySelector('.tg-hf-file');
    const showFile = (name) => {
      fileLine.hidden = !name;
      fileLine.firstChild.textContent = name ? 'The handwritten look uses your font file “' + name + '” instead of what you write here. It is kept in this browser only.' : '';
    };
    const fileShown = fileName(win).then((n) => { if (!closed) showFile(n); });
    wrap.querySelector('[data-hf="load-file"]').addEventListener('click', () => fileIn.click());
    fileIn.addEventListener('change', async () => {
      const file = fileIn.files && fileIn.files[0];
      fileIn.value = '';
      if (!file) return;
      status('Loading ' + file.name + '…');
      const r = await loadFile(doc, file);
      if (closed || r.superseded) return; // a later choice (or Remove it) took over
      if (!r.ok) { status(r.error); return; }
      pageStale = false;
      useIn.checked = true;
      showFile(r.name);
      status(doc.documentElement.dataset.look === 'notes' ? 'The handwritten look now uses ' + r.name + '.'
        : r.name + ' is used when the handwritten look is on (the pen button in the toolbar).');
    });
    wrap.querySelector('[data-hf="remove-file"]').addEventListener('click', async () => {
      const r = await removeFile(doc);
      if (closed || r.superseded) return; // a font file chosen meanwhile took over
      showFile(null);
      wrap.querySelector('[data-hf="load-file"]').focus();
      status(useIn.checked && written(font) ? 'The handwritten look uses the font you write here again.' : 'The font file is removed.');
    });
    function onKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); close(); }
      else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z' && !e.target.closest('input')) { e.preventDefault(); if (loaded) undo(); }
      else if (e.key === 'Tab') {
        // keep focus inside the dialog
        const f = [...wrap.querySelectorAll('button:not([disabled]):not([hidden]), input, select')].filter((x) => x.offsetParent);
        if (!f.length) return;
        if (e.shiftKey && doc.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
        else if (!e.shiftKey && doc.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
      }
    }
    wrap.addEventListener('keydown', onKey);
    function close() {
      closed = true;
      const pending = saveTimer ? (clearTimeout(saveTimer), save()) : null;
      wrap.remove();
      clearTimeout(previewTimer);
      if (frame) win.cancelAnimationFrame(frame);
      // the page and other tabs take the font as it is now (see save)
      if (pageStale) {
        pageStale = false;
        Promise.resolve(pending).then(() => { useStored(doc); announce(win); });
      }
      // and the other devices, when the font syncs (not while writing: a sync is a big request)
      if (unsynced && syncHooks) Promise.resolve(pending).then(() => syncHooks.changed());
      openOne = null;
      if (back && back.focus) back.focus();
      if (o.onClose) o.onClose();
    }

    useIn.checked = ls.get(KEYS.use) === '1';
    count();
    // until the saved writing has loaded, the boxes and controls are inert (only Close works)
    let closed = false;
    const locked = [...wrap.querySelectorAll('.tg-hf-top > :not(h2):not(.tg-hf-close), .tg-hf-jump, .tg-hf-scroll, .tg-hf-even, .tg-hf-try, .tg-hf-bottom')];
    for (const el of locked) el.inert = true;
    wrap.setAttribute('aria-busy', 'true');
    wrap.classList.add('tg-hf-loading');
    const ready = store.get().then((saved) => {
      if (closed) return;
      font = normalize(saved);
      nameIn.value = font.name;
      weightIn.value = font.weight;
      penIn.value = font.pen;
      evenIn.value = String(font.even);
      evenIn.setAttribute('aria-valuetext', evenWord(font.even));
      setWidth();
      for (const c of CHARS) drawCell(c);
      count();
      loaded = true;
      for (const el of locked) el.inert = false;
      wrap.removeAttribute('aria-busy');
      wrap.classList.remove('tg-hf-loading');
      preview();
    });
    wrap.querySelector('.tg-hf-close').focus();
    // opened from … → Load a font file…: straight to the file picker (still inside the tap)
    if (o.pickFile) fileIn.click();
    openOne = { focus: () => wrap.querySelector('.tg-hf-close').focus(), close, ready, el: wrap, fileShown, pickFile: () => fileIn.click(), took: (v) => { if (loaded) took(v); } };
    return openOne;
  }

  /**
   * Lets the app sync the font: hooks.on() says whether the reader turned that on,
   * hooks.changed() asks for a sync (the maker calls it when it closes with changes).
   */
  function connectSync(hooks) { syncHooks = hooks || null; }

  return { open, useStored, loadFile, removeFile, fileName, listen, announce, buildFont, outline, evenPlan, evenGlyphs, PENS, simplify, smooth, mergeFonts, toRecord, fromRecord, syncRecord, applyRecord, connectSync, SYNC_KEY, CHARS, BASIC, GROUPS, WEIGHTS, FAMILY, KEYS };
});
