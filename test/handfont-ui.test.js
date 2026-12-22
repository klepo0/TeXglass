'use strict';
// My handwriting font (src/handfont.js): each character written once in its
// own box turns into a .ttf font, to download or to use for the handwritten look.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const H = require('../src/handfont.js');

let chromium = null, devices = {};
try { ({ chromium, devices } = require('playwright')); } catch (e) { /* not installed */ }

const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };

// a tiny reader for the parts of an sfnt the tests look at
function tables(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const n = dv.getUint16(4);
  const out = {};
  for (let i = 0; i < n; i++) {
    const at = 12 + i * 16;
    const tag = String.fromCharCode(...bytes.slice(at, at + 4));
    out[tag] = { offset: dv.getUint32(at + 8), length: dv.getUint32(at + 12), sum: dv.getUint32(at + 4) };
  }
  return { dv, n, out };
}
function sum(bytes, from = 0, len = bytes.length - from) {
  let s = 0;
  for (let i = 0; i < len; i += 4) {
    const b = (k) => (i + k < len ? bytes[from + i + k] : 0);
    s = (s + (((b(0) << 24) | (b(1) << 16) | (b(2) << 8) | b(3)) >>> 0)) >>> 0;
  }
  return s;
}
function cmap4(bytes, t) {
  const { dv } = tables(bytes);
  const base = t.cmap.offset;
  const sub = base + dv.getUint32(base + 8);
  const segX2 = dv.getUint16(sub + 6);
  const ends = sub + 14, starts = ends + segX2 + 2, deltas = starts + segX2;
  const map = {};
  for (let i = 0; i < segX2 / 2; i++) {
    const s = dv.getUint16(starts + 2 * i), e = dv.getUint16(ends + 2 * i), d = dv.getUint16(deltas + 2 * i);
    if (s === 0xFFFF) continue;
    for (let c = s; c <= e; c++) map[c] = (c + d) % 65536;
  }
  return map;
}

test('simplify keeps corners and drops jitter', () => {
  const line = [];
  for (let x = 0; x <= 100; x += 5) line.push(x, x % 10 ? 1 : 0);
  assert.deepEqual(H.simplify(line, 3), [0, 0, 100, 0]);
  assert.deepEqual(H.simplify([0, 0, 50, 50, 100, 0], 3), [0, 0, 50, 50, 100, 0]);
});

test('outline: capsules wind clockwise and the ink starts after the side bearing', () => {
  const g = H.outline([[400, 100, 400, 800], [600, 300]], 60);
  assert.equal(g.contours.length, 2, 'a stroke and a dot');
  for (const c of g.contours) {
    let area = 0;
    for (let i = 0; i < c.length; i++) { const a = c[i], b = c[(i + 1) % c.length]; area += a.x * b.y - b.x * a.y; }
    assert.ok(area < 0, 'clockwise in y-up units');
  }
  const xs = g.contours.flat().filter((q) => q.on).map((q) => q.x);
  assert.equal(Math.min(...xs), 40);
  assert.equal(g.advance, 200 + 60 + 80);
  const ys = g.contours[0].filter((q) => q.on).map((q) => q.y);
  assert.equal(Math.max(...ys), 700 + 30, 'box y 100 is 700 above the baseline, plus the pen radius');
  assert.equal(H.outline([], 60), null);
});

test('buildFont: a well-formed TrueType file with the written characters mapped', () => {
  const bytes = H.buildFont({ name: 'Test Hand', weight: 'bold', glyphs: { a: [[300, 400, 300, 800], [300, 600, 600, 600]], l: [[500, 100, 500, 800]], '': [], b: [] }, date: 0 });
  assert.equal(new DataView(bytes.buffer).getUint32(0), 0x00010000);
  const { n, out, dv } = tables(bytes);
  assert.equal(n, 10);
  for (const t of ['OS/2', 'cmap', 'glyf', 'head', 'hhea', 'hmtx', 'loca', 'maxp', 'name', 'post']) assert.ok(out[t], t);
  for (const [tag, t] of Object.entries(out)) {
    assert.equal(t.offset % 4, 0, tag + ' aligned');
    if (tag !== 'head') assert.equal(sum(bytes, t.offset, t.length), t.sum, tag + ' checksum');
  }
  assert.equal(sum(bytes), 0xB1B0AFBA, 'whole-file checksum');
  assert.equal(dv.getUint16(out.maxp.offset + 4), 4, '.notdef, space, a, l');
  assert.equal(dv.getUint16(out['OS/2'].offset + 4), 700, 'bold weight class');
  assert.equal(out['OS/2'].length, 96);
  const map = cmap4(bytes, out);
  assert.deepEqual(Object.keys(map).map(Number), [32, 97, 108, 160]);
  assert.equal(map[32], 1);
  assert.equal(map[160], 1, 'no-break space is a space');
  assert.equal(map[97], 2);
  // the name table carries the reader's name
  const name = bytes.slice(out.name.offset, out.name.offset + out.name.length);
  const text = String.fromCharCode(...[...name].filter((x, i) => i % 2 === 1 && x));
  assert.match(text, /Test Hand/);
  assert.match(text, /TestHand-Bold/);
});

test('every character has a box', () => {
  assert.equal(new Set(H.CHARS).size, H.CHARS.length);
  assert.equal(H.BASIC.length, 94);
  for (const c of 'azAZ09.,?()') assert.ok(H.BASIC.includes(c), c);
  // Greek and maths symbols, as KaTeX writes them (\phi is ϕ, \varphi φ, \cdot ⋅, \langle ⟨)
  for (const c of 'αβπωϕφϵεϑΓΔΣΩ≤≥≠∈∑∫⋅⟨⟩→∞∂') assert.ok(H.CHARS.includes(c) && !H.BASIC.includes(c), c);
});

test('every maths box is a character formulas really use (bundled KaTeX, through the renderer)', () => {
  global.katex = require('../vendor/katex/katex.min.js');
  const T = require('../src/texglass.js');
  const how = {
    '−': 'a-b', '±': '\\pm', '×': '\\times', '÷': '\\div', '⋅': '\\cdot', '≤': '\\le', '≥': '\\ge', '≠': '\\ne', '≈': '\\approx',
    '≡': '\\equiv', '∼': '\\sim', '∈': '\\in', '∉': '\\notin', '⊂': '\\subset', '⊆': '\\subseteq', '∪': '\\cup', '∩': '\\cap',
    '∅': '\\emptyset', '∞': '\\infty', '∂': '\\partial', '∇': '\\nabla', '∀': '\\forall', '∃': '\\exists', '¬': '\\neg',
    '→': '\\to', '⇒': '\\Rightarrow', '⟹': '\\implies', '⇔': '\\Leftrightarrow', '⟺': '\\iff', '↦': '\\mapsto', '∘': '\\circ',
    '′': "f'", '⟨': '\\langle', '⟩': '\\rangle', '∑': '\\sum', '∏': '\\prod', '∫': '\\int',
  };
  const maths = H.GROUPS.find((g) => g[0] === 'Maths symbols')[1];
  assert.deepEqual([...maths].filter((c) => !how[c]), [], 'every box has a command');
  for (const c of maths) {
    const out = T.render('\\documentclass{article}\\begin{document}$' + how[c] + '$\\end{document}');
    const html = (typeof out === 'string' ? out : out.html).replace(/<math[\s\S]*?<\/math>/g, '');
    const whole = html.includes('>' + c + '<');
    const marked = html.includes('data-tg-char="' + c + '"');
    assert.ok(whole || marked, c + ' from ' + how[c]);
  }
  // also when styled: \color and \boldsymbol add style attributes and classes to the pieces
  for (const [tex, c, extra] of [['\\color{red}{\\ne}', '≠', 'style="color:red;"'], ['\\color{red}{\\notin}', '∉', 'style="color:red;"'], ['\\boldsymbol{\\ne}', '≠', ''], ['\\boldsymbol{\\notin}', '∉', '']]) {
    const out = T.render('\\documentclass{article}\\begin{document}$' + tex + '$\\end{document}');
    const html = typeof out === 'string' ? out : out.html;
    assert.match(html, new RegExp('<span class="mrel tg-neg"' + (extra ? ' ' + extra : '') + ' data-tg-char="' + c + '">'), tex);
  }
  // a mark holds only the ≠ or ∉, never more of the formula (the mark hides what it holds)
  const marked = (html) => {
    const out = [];
    for (let at = html.indexOf('tg-neg'); at >= 0; at = html.indexOf('tg-neg', at + 1)) {
      let i = html.indexOf('>', at) + 1, depth = 1;
      const from = i;
      while (depth) {
        const open = html.indexOf('<span', i), close = html.indexOf('</span>', i);
        if (open >= 0 && open < close) { depth++; i = open + 5; } else { depth--; i = close + 7; }
      }
      out.push(html.slice(from, i).replace(/<[^>]+>/g, ''));
    }
    return out;
  };
  for (const [tex, want] of [['a\\mathrel{\\not= x}b', []], ['a\\mathrel{\\notin x}b', ['∈/']], ['a\\mathrel{x \\ne}b', ['\ue020=']], ['a\\ne b', ['\ue020=']]]) {
    const out = T.render('\\documentclass{article}\\begin{document}$' + tex + '$\\end{document}');
    assert.deepEqual(marked((typeof out === 'string' ? out : out.html).replace(/<math[\s\S]*?<\/math>/g, '')), want, tex);
  }
  // the mark wraps the whole relation (the slash and the = or ∈), nothing else
  const one = T.render('\\documentclass{article}\\begin{document}$a \\ne b$\\end{document}');
  const neg = (typeof one === 'string' ? one : one.html).split('data-tg-char="≠">')[1];
  assert.ok(neg.indexOf('=</span>') < neg.indexOf('mathnormal'), 'the = is inside the mark, b is not');
  // Greek too
  const greek = { 'α': '\\alpha', 'ϵ': '\\epsilon', 'ε': '\\varepsilon', 'ϕ': '\\phi', 'φ': '\\varphi', 'ϑ': '\\vartheta', 'ϖ': '\\varpi', 'ϱ': '\\varrho', 'ς': '\\varsigma', 'Σ': '\\Sigma', 'Υ': '\\Upsilon' };
  for (const [c, cmd] of Object.entries(greek)) {
    const out = T.render('\\documentclass{article}\\begin{document}$' + cmd + '$\\end{document}');
    assert.ok((typeof out === 'string' ? out : out.html).replace(/<math[\s\S]*?<\/math>/g, '').includes('>' + c + '<'), c);
  }
});

test('Greek letters and maths symbols go into the font', () => {
  const bytes = H.buildFont({ name: 'Greek', glyphs: { 'α': [[300, 400, 600, 800]], '≤': [[300, 500, 700, 600]], '∫': [[600, 50, 400, 990]] } });
  const { out } = tables(bytes);
  const map = cmap4(bytes, out);
  for (const c of 'α≤∫') assert.ok(map[c.charCodeAt(0)] > 1, c);
});

async function serve(page) {
  await page.route('http://texglass.test/**', (route) => {
    const p = new URL(route.request().url()).pathname.replace(/^\//, '') || 'index.html';
    const file = path.join(ROOT, p);
    if (p === 'sw.js' || !fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
    route.fulfill({ body: fs.readFileSync(file), contentType: TYPES[path.extname(p)] || 'application/octet-stream' });
  });
}

test('iPad: write letters with the pen, palm scrolls, use it for the handwritten look, download, kept after reload', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const ipad = devices['iPad Pro 11 landscape'] || { viewport: { width: 1194, height: 834 }, hasTouch: true, isMobile: true };
    const context = await browser.newContext({ ...ipad, acceptDownloads: true });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await serve(page);
    await page.goto('http://texglass.test/index.html');
    await page.waitForSelector('#preview h1, #preview h2, #preview .section');

    await page.tap('#scratch');
    const panel = page.getByRole('region', { name: 'Scratch pad' });
    await panel.waitFor();
    await panel.locator('.tg-sp-more summary').tap();
    await panel.getByRole('menuitem', { name: 'Make my handwriting font…' }).tap();
    const maker = page.getByRole('dialog', { name: 'My handwriting font' });
    await maker.waitFor();
    await maker.getByText('0 of ' + H.BASIC.length + ' written').waitFor();
    assert.ok(await maker.getByRole('button', { name: 'Download font (.ttf)' }).isDisabled());

    const cdp = await context.newCDPSession(page);
    const pen = (type, x, y) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, pointerType: 'pen' });
    async function write(c, pts) {
      const box = await maker.locator('.tg-hf-cell[data-char="' + c + '"] .tg-hf-box').boundingBox();
      const at = ([x, y]) => [box.x + (x / 1000) * box.width, box.y + (y / 1000) * box.height];
      await pen('mousePressed', ...at(pts[0]));
      for (const p of pts.slice(1)) await pen('mouseMoved', ...at(p));
      await pen('mouseReleased', ...at(pts[pts.length - 1]));
    }
    await write('l', [[500, 120], [500, 300], [500, 500], [500, 790]]);
    await write('o', [[500, 330], [380, 420], [360, 600], [440, 780], [560, 780], [640, 600], [600, 400], [500, 330]]);
    await maker.getByText('2 of ' + H.BASIC.length + ' written').waitFor();
    assert.equal(await maker.locator('.tg-hf-cell[data-char="l"] .tg-hf-ink path').count(), 1);
    assert.equal(await maker.locator('.tg-hf-cell.tg-hf-done').count(), 2);

    // once a pen has written, a finger scrolls the boxes and writes nothing
    const scroller = maker.locator('.tg-hf-scroll');
    const sb = await maker.locator('.tg-hf-cell[data-char="m"] .tg-hf-box').boundingBox();
    const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id: id + 3 })) });
    await touch('touchStart', [[sb.x + 40, sb.y + 60]]);
    for (let k = 1; k <= 5; k++) await touch('touchMove', [[sb.x + 40, sb.y + 60 - k * 20]]);
    await touch('touchEnd', []);
    assert.equal(await maker.locator('.tg-hf-cell[data-char="m"] .tg-hf-ink path').count(), 0, 'the palm wrote nothing');
    assert.ok(await scroller.evaluate((e) => e.scrollTop) > 0, 'the finger scrolled');
    await scroller.evaluate((e) => { e.scrollTop = 0; });

    // clear one character, and Undo brings it back
    await maker.getByRole('button', { name: 'Clear o' }).tap();
    await maker.getByText('1 of ' + H.BASIC.length + ' written').waitFor();
    await maker.getByRole('button', { name: 'Undo' }).tap();
    await maker.getByText('2 of ' + H.BASIC.length + ' written').waitFor();

    // the try-it line is written in the new font
    await page.waitForFunction(() => /TeXglass My Hand Preview/.test(document.querySelector('.tg-hf-sample').style.fontFamily));
    assert.ok(await page.evaluate(() => document.fonts.check('20px "TeXglass My Hand Preview"', 'lo')));

    // name it and download it: a TrueType file
    await maker.getByLabel('Name').fill('Pen Test');
    await maker.getByLabel('Name').press('Enter');
    await maker.getByLabel('Name').evaluate((e) => e.dispatchEvent(new Event('change')));
    const [dl] = await Promise.all([page.waitForEvent('download'), maker.getByRole('button', { name: 'Download font (.ttf)' }).tap()]);
    assert.equal(dl.suggestedFilename(), 'Pen-Test.ttf');
    const file = fs.readFileSync(await dl.path());
    assert.equal(file.readUInt32BE(0), 0x00010000);
    assert.match(file.toString('latin1').replace(/\0/g, ''), /PenTest-Regular/);

    // use it for the handwritten look
    await maker.getByLabel('Use for the handwritten look').check();
    await page.waitForFunction(() => document.documentElement.dataset.hand === 'mine');
    assert.ok(await page.evaluate(() => document.fonts.check('20px "TeXglass My Hand"', 'l')));
    // while the maker is open, writing does not swap the font of the paper behind it
    // (that lays the whole paper out again and made the Pencil lag); closing does
    const gen = await page.evaluate(() => document.__tgHandFontGen);
    await write('m', [[350, 790], [350, 400], [450, 340], [500, 420], [500, 790]]);
    await maker.getByText('3 of ' + H.BASIC.length + ' written').waitFor();
    await page.waitForTimeout(1200);
    assert.equal(await page.evaluate(() => document.__tgHandFontGen), gen, 'the page font is left alone while writing');
    await maker.getByRole('button', { name: 'Close the font maker' }).tap();
    await page.waitForFunction((g) => document.__tgHandFontGen > g && document.documentElement.dataset.hand === 'mine', gen);
    assert.equal(await maker.count(), 0);
    await page.tap('#hand-toggle');
    assert.equal(await page.evaluate(() => document.documentElement.dataset.look), 'notes');
    assert.match(await page.locator('#preview').evaluate((e) => getComputedStyle(e).fontFamily), /^"TeXglass My Hand", "Notes Kalam"/);

    // kept on this device: after a reload the look still writes in it, and the boxes are still filled
    await page.reload();
    await page.waitForFunction(() => document.documentElement.dataset.hand === 'mine' && document.fonts.check('20px "TeXglass My Hand"', 'l'));
    // as on first load: the paper is drawn (and the toolbar settled) before the tap
    await page.waitForSelector('#preview h1, #preview h2, #preview .section');
    await page.tap('#scratch');
    await panel.waitFor();
    await panel.locator('.tg-sp-more summary').tap();
    await panel.getByRole('menuitem', { name: 'Make my handwriting font…' }).tap();
    await maker.getByText('3 of ' + H.BASIC.length + ' written').waitFor();
    assert.equal(await maker.getByLabel('Name').inputValue(), 'Pen Test');
    await maker.getByLabel('Use for the handwritten look').uncheck();
    await page.waitForFunction(() => document.documentElement.dataset.hand === 'kalam');
    await page.keyboard.press('Escape');
    assert.equal(await maker.count(), 0);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('races: nothing is written before the saved writing loads; a slow font load does not bring the hand back once switched off', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await serve(page);
    // FontFace.load can be held back by the test
    await page.addInitScript(() => {
      const load = FontFace.prototype.load;
      FontFace.prototype.load = function () {
        if (!window.__holdFonts) return load.call(this);
        return new Promise((res, rej) => window.__heldFonts.push(() => load.call(this).then(res, rej)));
      };
      window.__heldFonts = [];
    });
    await page.goto('http://texglass.test/index.html');
    await page.waitForSelector('#preview h1, #preview h2, #preview .section');
    // a saved font, and an IndexedDB transaction that keeps the maker's first read waiting
    await page.evaluate(async () => {
      const req = indexedDB.open('texglass-handfont', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('fonts');
      const db = await new Promise((r) => { req.onsuccess = () => r(req.result); });
      const tx = db.transaction('fonts', 'readwrite');
      tx.objectStore('fonts').put({ v: 1, name: 'Saved hand', weight: 'regular', glyphs: { l: [[500, 100, 500, 800]] } }, 'mine');
      await new Promise((r) => { tx.oncomplete = r; });
      window.__release = false;
      const hold = db.transaction('fonts', 'readwrite');
      const spin = () => { if (!window.__release) hold.objectStore('fonts').get('mine').onsuccess = spin; };
      spin();
    });
    await page.evaluate(() => window.TeXglassHandFont.open({ document }));
    const maker = page.getByRole('dialog', { name: 'My handwriting font' });
    await maker.waitFor();
    assert.equal(await maker.getAttribute('aria-busy'), 'true');
    const box = await maker.locator('.tg-hf-cell[data-char="x"] .tg-hf-box').boundingBox();
    await page.mouse.move(box.x + 30, box.y + 30);
    await page.mouse.down();
    await page.mouse.move(box.x + 90, box.y + 90, { steps: 5 });
    await page.mouse.up();
    assert.equal(await maker.locator('.tg-hf-ink path').count(), 0, 'nothing written while loading');
    assert.equal(await maker.getByLabel('Use for the handwritten look').evaluate((e) => e.closest('[inert]') !== null), true);

    await page.evaluate(() => { window.__release = true; });
    await maker.getByText('1 of ' + H.BASIC.length + ' written').waitFor();
    assert.equal(await maker.getAttribute('aria-busy'), null);
    assert.equal(await maker.getByLabel('Name').inputValue(), 'Saved hand');
    await page.mouse.move(box.x + 30, box.y + 30);
    await page.mouse.down();
    await page.mouse.move(box.x + 90, box.y + 90, { steps: 5 });
    await page.mouse.up();
    await maker.getByText('2 of ' + H.BASIC.length + ' written').waitFor();
    // undoing the * character's stroke takes back only that stroke (not a Clear all)
    await maker.locator('.tg-hf-cell[data-char="*"]').scrollIntoViewIfNeeded();
    const sb = await maker.locator('.tg-hf-cell[data-char="*"] .tg-hf-box').boundingBox();
    await page.mouse.move(sb.x + 30, sb.y + 30);
    await page.mouse.down();
    await page.mouse.move(sb.x + 80, sb.y + 80, { steps: 4 });
    await page.mouse.up();
    await maker.getByText('3 of ' + H.BASIC.length + ' written').waitFor();
    await maker.getByRole('button', { name: 'Undo' }).click();
    await maker.getByText('2 of ' + H.BASIC.length + ' written').waitFor();
    assert.equal(await maker.locator('.tg-hf-cell[data-char="l"] .tg-hf-ink path').count(), 1, 'the other characters stay');

    // switch it on with the font load held back, then off before it finishes
    await page.evaluate(() => { window.__holdFonts = true; });
    await maker.getByLabel('Use for the handwritten look').check();
    await page.waitForFunction(() => window.__heldFonts.length > 0);
    await maker.getByLabel('Use for the handwritten look').uncheck();
    await page.evaluate(() => { window.__holdFonts = false; for (const go of window.__heldFonts.splice(0)) go(); });
    await page.waitForTimeout(300);
    assert.equal(await page.evaluate(() => document.documentElement.dataset.hand), 'kalam', 'the late load did not switch the hand back on');
    assert.equal(await page.evaluate(() => [...document.fonts].some((f) => f.family.replace(/"/g, '') === 'TeXglass My Hand')), false);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('review fixes: doubled-back strokes keep their far end; a detailed full font builds', () => {
  assert.deepEqual(H.simplify([500, 800, 500, 100, 500, 400], 5), [500, 800, 500, 100, 500, 400]);
  const oval = (cx) => { const p = []; for (let i = 0; i < 80; i++) { const a = (i / 80) * 2 * Math.PI; p.push(Math.round(cx + 150 * Math.cos(a)), Math.round(550 + 250 * Math.sin(a))); } return p; };
  const glyphs = {};
  for (const c of H.CHARS) glyphs[c] = [oval(350), oval(650)];
  const bytes = H.buildFont({ name: 'Big', glyphs });
  assert.ok(bytes.length > 200000);
  assert.equal(sum(bytes), 0xB1B0AFBA);
});

test('a curve written with few samples stays a curve: smoothed in the box and in the font', () => {
  // a c from eight samples, as a quick stroke on an iPad gives
  const c = [];
  for (let k = 0; k <= 7; k++) { const a = -0.8 - (2 * Math.PI - 1.6) * k / 7; c.push(Math.round(500 + 150 * Math.cos(a)), Math.round(580 + 200 * Math.sin(a))); }
  const sm = H.smooth(c, 0.75);
  assert.ok(sm.length / 2 > 16, 'cut into short bits (8 samples in)');
  assert.deepEqual(sm.slice(0, 2), c.slice(0, 2));
  assert.deepEqual(sm.slice(-2), c.slice(-2), 'ends where the pen lifted, not back at the start');
  const g = H.outline([c], 66);
  assert.ok(g.contours.length > 14, 'short capsules along the curve, not 7 straight sides');
  // the outline stays within the pen width of the drawn curve: nothing joins the two ends
  const shift = 40 + 33 - Math.min(...c.filter((v, i) => i % 2 === 0));
  const near = (x, y) => { for (let i = 0; i < sm.length; i += 2) if (Math.hypot(sm[i] + shift - x, 800 - sm[i + 1] - y) <= 33 * 1.42 + 2) return true; return false; };
  for (const q of g.contours.flat()) assert.ok(near(q.x, q.y), 'point ' + q.x + ',' + q.y + ' strays from the stroke');
});

test('sharp turns stay sharp: a retraced stem keeps its far end, a v keeps its point', () => {
  const stem = [500, 800, 500, 100, 500, 400];
  const g = H.outline([stem], 66);
  assert.equal(Math.max(...g.contours.flat().map((q) => q.y)), 700 + 33, 'the stem reaches y=100 in the box (700 up), plus the pen radius');
  assert.deepEqual(H.smooth(stem, 0.75), stem);
  const v = [300, 300, 400, 550, 500, 800, 600, 550, 700, 300];
  const sv = H.smooth(v, 0.75);
  assert.ok(sv.some((x, i) => i % 2 === 0 && x === 500 && sv[i + 1] === 800), 'the bottom of the v is kept');
});

test('Settings: In my own handwriting uses the font, the same choice as the font maker’s box', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 1300, height: 860 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await serve(page);
    await page.goto('http://texglass.test/index.html');
    await page.waitForSelector('#preview h1, #preview h2, #preview .section');
    // a font made earlier, kept in this browser
    await page.evaluate((v) => new Promise((res) => {
      const open = indexedDB.open('texglass-handfont');
      open.onupgradeneeded = () => open.result.createObjectStore('fonts');
      open.onsuccess = () => { const tx = open.result.transaction('fonts', 'readwrite'); tx.objectStore('fonts').put(v, 'mine'); tx.oncomplete = () => { open.result.close(); res(); }; };
    }), { v: 1, name: 'Mine', weight: 'regular', glyphs: { l: [[500, 120, 500, 790]] } });
    const box = (id) => page.locator('.features-dialog input[data-id="' + id + '"]');

    await page.click('#settings');
    const row = page.locator('.feature[data-feature="handFont"]');
    assert.match(await row.textContent(), /In my own handwriting/);
    assert.equal(await box('handFont').isChecked(), false);
    assert.equal(await row.evaluate((e) => e.classList.contains('feature-blocked')), true, 'dimmed while the handwritten look is off');
    await box('handwriting').click();
    assert.equal(await row.evaluate((e) => e.classList.contains('feature-blocked')), false);
    await box('handFont').click();
    await page.click('.features-done');
    await page.waitForFunction(() => document.documentElement.dataset.hand === 'mine' && document.documentElement.dataset.look === 'notes');
    assert.match(await page.locator('#preview').evaluate((e) => getComputedStyle(e).fontFamily), /^"TeXglass My Hand"/);
    assert.equal(await page.evaluate(() => localStorage.getItem('texglass:hand-font')), '1');

    // the font maker's box shows the same choice, and turning it off there shows in Settings
    await page.click('#scratch');
    const panel = page.getByRole('region', { name: 'Scratch pad' });
    await panel.locator('.tg-sp-more summary').click();
    await panel.getByRole('menuitem', { name: 'Make my handwriting font…' }).click();
    const maker = page.getByRole('dialog', { name: 'My handwriting font' });
    await page.waitForFunction(() => document.querySelector('.tg-hf') && !document.querySelector('.tg-hf').hasAttribute('aria-busy'));
    const use = maker.getByLabel('Use for the handwritten look');
    assert.equal(await use.isChecked(), true);
    await use.uncheck();
    await page.waitForFunction(() => document.documentElement.dataset.hand === 'kalam');
    await maker.getByRole('button', { name: 'Close the font maker' }).click();
    await page.click('#settings');
    assert.equal(await box('handFont').isChecked(), false);
    await box('handFont').click();
    await page.click('.features-done');
    await page.waitForFunction(() => document.documentElement.dataset.hand === 'mine');
    // kept after a reload
    await page.reload();
    await page.waitForSelector('#preview h1, #preview h2, #preview .section');
    await page.waitForFunction(() => document.documentElement.dataset.hand === 'mine');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('Greek and maths boxes: folded until opened, named, and used by formulas in the handwritten look', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 1300, height: 860 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await serve(page);
    await page.goto('http://texglass.test/index.html');
    await page.waitForSelector('#preview h1, #preview h2, #preview .section');
    await page.setInputFiles('#file-input', { name: 'greek.tex', mimeType: 'text/x-tex', buffer: Buffer.from(
      '\\documentclass{article}\\usepackage{xcolor}\\begin{document}\\section{One}Let $\\alpha \\le \\sum_i x_i$ and $b$, $p \\ne q - r$, $x \\notin A$, $s \\color{red}{\\ne} t$.\\end{document}') });
    await page.waitForFunction(() => document.querySelector('#preview .katex'));

    await page.click('#scratch');
    const panel = page.getByRole('region', { name: 'Scratch pad' });
    await panel.locator('.tg-sp-more summary').click();
    await panel.getByRole('menuitem', { name: 'Make my handwriting font…' }).click();
    const maker = page.getByRole('dialog', { name: 'My handwriting font' });
    await page.waitForFunction(() => document.querySelector('.tg-hf') && !document.querySelector('.tg-hf').hasAttribute('aria-busy'));
    const greek = maker.locator('details[data-hf-group]').first();
    assert.equal(await greek.evaluate((d) => d.open), false, 'folded at first');
    assert.equal(await maker.locator('.tg-hf-cell[data-char="α"] .tg-hf-box').isVisible(), false);
    await maker.getByRole('button', { name: 'Greek letters' }).click();
    assert.equal(await greek.evaluate((d) => d.open), true, 'the jump opens it');
    assert.equal(await maker.getByRole('img', { name: 'Box for alpha' }).count(), 1);
    assert.equal(await maker.getByRole('img', { name: 'Box for capital sigma' }).count(), 1);
    assert.equal(await maker.locator('.tg-hf-cell[data-char="≤"] .tg-hf-box').getAttribute('aria-label'), 'Box for less than or equal');
    assert.equal(await maker.locator('.tg-hf-cell[data-char="≤"] .tg-hf-axis').count(), 1, 'maths boxes show the axis');
    assert.equal(await maker.locator('.tg-hf-cell[data-char="α"] .tg-hf-axis').count(), 0);

    const write = async (c, pts) => {
      const cell = maker.locator('.tg-hf-cell[data-char="' + c + '"] .tg-hf-box');
      await cell.scrollIntoViewIfNeeded();
      const box = await cell.boundingBox();
      const at = ([x, y]) => [box.x + (x / 1000) * box.width, box.y + (y / 1000) * box.height];
      await page.mouse.move(...at(pts[0]));
      await page.mouse.down();
      for (const p of pts.slice(1)) await page.mouse.move(...at(p), { steps: 3 });
      await page.mouse.up();
    };
    await write('b', [[350, 120], [350, 790], [600, 700], [350, 560]]);
    await write('α', [[650, 450], [450, 380], [350, 600], [500, 790], [700, 450], [750, 790]]);
    await maker.getByRole('button', { name: 'Maths symbols' }).click();
    await write('≤', [[700, 380], [300, 500], [700, 620]]);
    await write('∑', [[700, 150], [300, 150], [550, 500], [300, 850], [700, 850]]);
    await write('≠', [[250, 470], [750, 470]]);
    await write('−', [[250, 550], [750, 550]]);
    await maker.getByText('1 of 94 written, and 5 Greek and maths').waitFor();
    for (const c of '+=−') assert.equal(await maker.locator('.tg-hf-cell[data-char="' + c + '"] .tg-hf-axis').count(), 1, c + ' has the axis');
    await maker.getByLabel('Use for the handwritten look').check();
    await maker.getByRole('button', { name: 'Close the font maker' }).click();
    await page.click('#hand-toggle');
    await page.waitForFunction(() => document.documentElement.dataset.hand === 'mine' && document.documentElement.dataset.look === 'notes');

    // the fonts Chrome really drew each character with
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('DOM.enable');
    await cdp.send('CSS.enable');
    const { root } = await cdp.send('DOM.getDocument', { depth: -1 });
    const drawnWith = async (sel) => {
      const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: sel });
      const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId });
      return fonts.map((f) => f.familyName);
    };
    await page.evaluate(() => {
      const mark = (pred, id) => { const el = [...document.querySelectorAll('#preview .katex span')].find((s) => s.children.length === 0 && pred(s.textContent)); if (el) el.id = id; };
      mark((x) => x === 'α', 'tg-t-alpha');
      mark((x) => x === '≤', 'tg-t-le');
      mark((x) => x === '∑', 'tg-t-sum');
      mark((x) => x === 'x', 'tg-t-x');
      mark((x) => x === '−', 'tg-t-minus');
    });
    for (const id of ['alpha', 'le', 'sum', 'minus']) assert.deepEqual(await drawnWith('#tg-t-' + id), ['TeXglass My Hand'], id);
    // ≠ is shown whole from the hand (KaTeX's slash over = hidden); ∉ was not written, so KaTeX's stays
    assert.equal(await page.evaluate(() => document.documentElement.dataset.handHas), '≠');
    // every ≠, the red one too: the hand's whole character, none of KaTeX's pieces (slash or =) drawn
    const ne = await page.evaluate(() => [...document.querySelectorAll('#preview .tg-neg[data-tg-char="≠"]')].map((el) => ({
      after: getComputedStyle(el, '::after').content,
      font: getComputedStyle(el, '::after').fontFamily,
      color: getComputedStyle(el, '::after').color,
      drawn: [...el.querySelectorAll('*')].filter((c) => c.getClientRects().length).length,
    })));
    assert.equal(ne.length, 2);
    for (const n of ne) assert.deepEqual({ ...n, color: undefined }, { after: '"≠"', font: '"TeXglass My Hand", KaTeX_Main', drawn: 0, color: undefined });
    assert.equal(ne[1].color, 'rgb(255, 0, 0)', 'the styled one keeps its colour');
    const notin = await page.evaluate(() => {
      const el = document.querySelector('#preview .tg-neg[data-tg-char="∉"]');
      return { after: getComputedStyle(el, '::after').content, drawn: [...el.querySelectorAll('*')].some((c) => c.getClientRects().length) };
    });
    assert.deepEqual(notin, { after: 'none', drawn: true });
    // a letter not written comes from the usual hand
    assert.ok(!(await drawnWith('#tg-t-x')).includes('TeXglass My Hand'));
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('pressure: the outline is thin where the pen presses lightly and wide where it presses hard', () => {
  // a straight down stroke pressed harder and harder: its outline widens along the way
  const pts = [], pr = [];
  for (let i = 0; i <= 10; i++) { pts.push(500, 100 + 60 * i); pr.push(i * 10); }
  const even = H.outline([pts], 60), pressed = H.outline([pts.concat([pr])], 60);
  const widthAt = (g, y) => {
    // the ink's width across font height y: where the contours' edges (points joined) cross it
    const xs = [];
    for (const c of g.contours) {
      for (let i = 0; i < c.length; i++) {
        const a = c[i], b = c[(i + 1) % c.length];
        if ((a.y - y) * (b.y - y) <= 0 && a.y !== b.y) xs.push(a.x + ((y - a.y) / (b.y - a.y)) * (b.x - a.x));
      }
    }
    return Math.max(...xs) - Math.min(...xs);
  };
  const top = 800 - 160, bottom = 800 - 640; // font y of box y 160 (light) and 640 (hard)
  assert.equal(even.contours.length, 1, 'an even straight stroke: one capsule');
  assert.ok(widthAt(pressed, top) < 0.75 * 60, 'light: thinner than the pen (' + widthAt(pressed, top) + ')');
  assert.ok(widthAt(pressed, bottom) > 1.2 * 60, 'hard: wider than the pen (' + widthAt(pressed, bottom) + ')');
  for (const c of pressed.contours) {
    let area = 0;
    for (let i = 0; i < c.length; i++) { const a = c[i], b = c[(i + 1) % c.length]; area += a.x * b.y - b.x * a.y; }
    assert.ok(area < 0, 'clockwise in y-up units, like the even capsules');
  }
  // the ink starts after the side bearing whatever the width at its left edge
  const xs = pressed.contours.flat().filter((q) => q.on).map((q) => q.x);
  assert.ok(Math.abs(Math.min(...xs) - 40) <= 2, 'side bearing ' + Math.min(...xs));
  assert.ok(H.buildFont({ name: 'P', glyphs: { l: [pts.concat([pr])] }, weight: 'regular' }).length > 500);
  // a font kept with pressure loses none of it through the store and the gist; an old reader sees the points
  const f = H.fromRecord(H.toRecord({ glyphs: { l: [pts.concat([pr]), [10, 20, 30, 40, ['x', 3]]] }, t: { l: '2026-12-21T10:00:00.000Z' } }));
  assert.deepEqual(f.glyphs.l, [pts.concat([pr]), [10, 20, 30, 40]], 'pressure kept; a broken pressure list dropped, its points kept');
  const old = [];
  const s = f.glyphs.l[0];
  for (let i = 0; i + 1 < s.length; i += 2) if (Number.isFinite(+s[i]) && Number.isFinite(+s[i + 1])) old.push(+s[i], +s[i + 1]);
  assert.deepEqual(old, pts, 'read two numbers at a time (as before pressure), the points are all there');
});

test('pressure: a pen writes with its pressure in the box; a finger at an even width', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 860 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await serve(page);
    await page.goto('http://texglass.test/index.html');
    await page.waitForSelector('#preview h1, #preview h2, #preview .section');
    await page.evaluate(() => TeXglassHandFont.open({ document }));
    await page.waitForFunction(() => document.querySelector('.tg-hf') && !document.querySelector('.tg-hf').hasAttribute('aria-busy'));
    // pen events as an iPad's Pencil sends them, pressing harder down the stroke
    const write = (c, type) => page.evaluate(([c, type]) => {
      const box = document.querySelector('.tg-hf-cell[data-char="' + c + '"] .tg-hf-box');
      const r = box.getBoundingClientRect();
      const ev = (name, i) => box.dispatchEvent(new PointerEvent(name, {
        bubbles: true, cancelable: true, pointerId: 7, pointerType: type, isPrimary: true, buttons: name === 'pointerup' ? 0 : 1,
        pressure: name === 'pointerup' ? 0 : 0.05 + 0.09 * i, clientX: r.left + r.width / 2, clientY: r.top + r.height * (0.15 + 0.06 * i),
      }));
      ev('pointerdown', 0);
      for (let i = 1; i <= 10; i++) ev('pointermove', i);
      ev('pointerup', 10);
    }, [c, type]);
    await write('l', 'pen');
    const ink = page.locator('.tg-hf-cell[data-char="l"] .tg-hf-ink path');
    assert.equal(await ink.count(), 1);
    assert.equal(await ink.getAttribute('class'), 'tg-hf-pressed', 'drawn as the filled shape the font takes');
    // its width grows down the stroke
    const widths = await ink.evaluate((p) => {
      const len = p.getTotalLength(), xs = [[], []];
      for (let i = 0; i <= 400; i++) { const q = p.getPointAtLength((len * i) / 400); if (q.y > 200 && q.y < 330) xs[0].push(q.x); if (q.y > 620 && q.y < 750) xs[1].push(q.x); }
      return xs.map((a) => Math.max(...a) - Math.min(...a));
    });
    assert.ok(widths[1] > widths[0] * 1.6, 'wider where pressed harder: ' + widths);
    // a finger (no pen seen yet in this test's device, so fingers write) gives an even pen line
    await page.evaluate(() => localStorage.removeItem('texglass:scratch-pen'));
    await write('i', 'mouse');
    assert.equal(await page.locator('.tg-hf-cell[data-char="i"] .tg-hf-ink path').getAttribute('class'), null);
    // thickness redraws the pressed letter at the new size
    const before = await ink.getAttribute('d');
    await page.locator('[data-hf="weight"]').selectOption('bold');
    assert.notEqual(await ink.getAttribute('d'), before);
    // a thickness that comes in from another device redraws it too
    const bold = await ink.getAttribute('d');
    await page.evaluate(() => TeXglassHandFont.applyRecord(window, { paper: 'handfont', notes: [
      { id: 'settings', kind: 'handfont', anchor: { name: 'My handwriting', weight: 'light' }, created: '2099-01-01T00:00:00.000Z', updated: '2099-01-01T00:00:00.000Z' }] }));
    await page.waitForFunction(() => document.querySelector('[data-hf="weight"]').value === 'light');
    assert.notEqual(await ink.getAttribute('d'), bold, 'redrawn at the synced thickness');
    // kept with its pressure, one per point
    await page.getByRole('button', { name: 'Close the font maker' }).click();
    const kept = await page.evaluate(() => new Promise((res) => {
      const rq = indexedDB.open('texglass-handfont');
      rq.onsuccess = () => { const g = rq.result.transaction('fonts').objectStore('fonts').get('mine'); g.onsuccess = () => res(g.result); };
    }));
    const [l] = kept.glyphs.l, pr = l[l.length - 1];
    assert.ok(Array.isArray(pr) && pr.length === (l.length - 1) / 2, 'one pressure per point');
    assert.ok(pr[pr.length - 1] > pr[0] + 30, 'pressure rises: ' + pr);
    assert.ok(!Array.isArray(kept.glyphs.i[0].at(-1)), 'the mouse stroke has no pressure');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('pressure: unevenly spaced pen samples keep their width (a pen slowing down)', () => {
  // the width a piece has at a point goes by the distance along it, as the outline draws it
  assert.deepEqual(H.simplify([500, 0, 0.4, 500, 10, 1, 500, 100, 1.6], 1.5, 3, 33), [500, 0, 0.4, 500, 10, 1, 500, 100, 1.6]);
  // samples bunched at the start (the pen slow), then spread out, with pressure rising evenly per sample
  const ys = [100, 102, 104, 106, 108, 110, 115, 120, 130, 140, 150, 900];
  const pts = [], pr = [];
  ys.forEach((y, i) => { pts.push(500, y); pr.push(Math.round((i / (ys.length - 1)) * 100)); });
  const r = 33;
  const kept = H.simplify(H.smooth(ys.flatMap((y, i) => [500, y, 0.4 + 1.2 * pr[i] / 100]), 0.75, 3), 1.5, 3, r);
  const full = H.smooth(ys.flatMap((y, i) => [500, y, 0.4 + 1.2 * pr[i] / 100]), 0.75, 3);
  // everywhere along the stroke, the kept pieces give within 1.5 units of the full width
  const at = (p, y) => {
    for (let i = 0; i + 5 < p.length; i += 3) {
      if (y >= p[i + 1] && y <= p[i + 4]) return p[i + 1] === p[i + 4] ? p[i + 2] : p[i + 2] + ((y - p[i + 1]) / (p[i + 4] - p[i + 1])) * (p[i + 5] - p[i + 2]);
    }
    return NaN;
  };
  for (let y = 100; y <= 900; y += 2.5) assert.ok(Math.abs(at(kept, y) - at(full, y)) * r <= 1.6, 'width at y=' + y + ': ' + at(kept, y) + ' vs ' + at(full, y));
  assert.ok(H.outline([pts.concat([pr])], 66));
});

test('box size: Small, Medium or Large boxes on screen, kept on this device; the same writing gives the same letter', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const ipad = devices['iPad Pro 11 landscape'] || { viewport: { width: 1194, height: 834 }, hasTouch: true, isMobile: true };
    const page = await (await browser.newContext(ipad)).newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await serve(page);
    await page.goto('http://texglass.test/index.html');
    await page.waitForSelector('#preview h1, #preview h2, #preview .section');
    const openMaker = async () => {
      if (await page.locator('#scratch').getAttribute('aria-pressed') !== 'true') await page.tap('#scratch');
      const panel = page.getByRole('region', { name: 'Scratch pad' });
      await panel.waitFor();
      await panel.locator('.tg-sp-more summary').tap();
      await panel.getByRole('menuitem', { name: 'Make my handwriting font…' }).tap();
      await page.waitForFunction(() => document.querySelector('.tg-hf') && !document.querySelector('.tg-hf').hasAttribute('aria-busy'));
      return page.getByRole('dialog', { name: 'My handwriting font' });
    };
    let maker = await openMaker();
    const boxes = maker.getByLabel('Boxes');
    const side = async () => (await maker.locator('.tg-hf-cell[data-char="a"] .tg-hf-box').boundingBox()).width;
    const columns = () => maker.locator('section[data-hf-group] .tg-hf-grid').first().evaluate((g) => getComputedStyle(g).gridTemplateColumns.split(' ').length);
    assert.equal(await boxes.inputValue(), 'medium', 'medium by default');
    const medium = await side();
    assert.ok(medium >= 84 && medium <= 93, 'medium box ' + medium);
    const mediumCols = await columns();

    // the same pen stroke, at the same place in a small and a large box
    const stroke = [[300, 300], [320, 500], [500, 700], [700, 790]];
    const write = async (c) => {
      const cell = maker.locator('.tg-hf-cell[data-char="' + c + '"] .tg-hf-box');
      await cell.scrollIntoViewIfNeeded();
      const box = await cell.boundingBox();
      const at = ([x, y]) => [box.x + (x / 1000) * box.width, box.y + (y / 1000) * box.height];
      await page.mouse.move(...at(stroke[0]));
      await page.mouse.down();
      for (const p of stroke.slice(1)) await page.mouse.move(...at(p), { steps: 4 });
      await page.mouse.up();
    };
    await boxes.selectOption('small');
    const small = await side();
    assert.ok(small >= 64 && small <= 71, 'small box ' + small);
    assert.ok(await columns() > mediumCols, 'smaller boxes: more of them in a row');
    await write('b');
    await boxes.selectOption('large');
    const large = await side();
    assert.ok(large >= 118 && large <= 130, 'large box ' + large);
    await write('c');
    const inkOf = (c) => maker.locator('.tg-hf-cell[data-char="' + c + '"] .tg-hf-ink path').getAttribute('d');
    const nums = (d) => (d.match(/-?\d+(\.\d+)?/g) || []).map(Number);
    const [b, cc] = [nums(await inkOf('b')), nums(await inkOf('c'))];
    assert.ok(b.length > 3, 'b written');
    // the first and last points land on the same font units (a pixel in a 64 px box is ~16 units)
    for (const i of [0, 1, b.length - 2, b.length - 1]) assert.ok(Math.abs(b[i] - cc[i === b.length - 2 ? cc.length - 2 : i === b.length - 1 ? cc.length - 1 : i]) <= 20, 'same letter: ' + b + ' vs ' + cc);

    // kept on this device
    await maker.getByRole('button', { name: 'Close the font maker' }).tap();
    assert.equal(await page.evaluate(() => localStorage.getItem('texglass:hand-font-box')), 'large');
    maker = await openMaker();
    assert.equal(await maker.getByLabel('Boxes').inputValue(), 'large');
    await maker.getByLabel('Boxes').selectOption('medium');
    assert.equal(await page.evaluate(() => localStorage.getItem('texglass:hand-font-box')), null, 'the default is not stored');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('phone: the font maker header wraps, so × stays on screen', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 375, height: 760 }, hasTouch: true, isMobile: true });
    await serve(page);
    await page.goto('http://texglass.test/index.html');
    await page.waitForSelector('#preview h1, #preview h2, #preview .section');
    await page.evaluate(() => TeXglassHandFont.open({ document }));
    const maker = page.getByRole('dialog', { name: 'My handwriting font' });
    for (const name of ['Close the font maker', 'Undo']) {
      const r = await maker.getByRole('button', { name }).boundingBox();
      assert.ok(r.x >= 0 && r.x + r.width <= 375, name + ' on screen: ' + JSON.stringify(r));
    }
    for (const sel of ['[data-hf="box"]', '[data-hf="pen"]', '[data-hf="weight"]']) {
      const r = await maker.locator(sel).boundingBox();
      assert.ok(r.x + r.width <= 375, sel + ' on screen');
    }
    await maker.getByRole('button', { name: 'Close the font maker' }).tap();
    assert.equal(await maker.count(), 0);
  } finally {
    await browser.close();
  }
});

test('pressure: smoothing keeps a swell in width on a straight run', () => {
  // even spacing on a straight line, the pressure rising and falling: the quadratic's width peaks at x=200
  const sm = H.smooth([0, 0, 1, 100, 0, 0.4, 200, 0, 1.6, 300, 0, 0.4, 400, 0, 1], 0.75, 3, 33);
  let best = 0;
  for (let i = 0; i < sm.length; i += 3) if (sm[i] > 150 && sm[i] < 250) best = Math.max(best, sm[i + 2]);
  assert.ok(best > 1.25, 'widest between x=150 and 250: ' + best + ' (the curve peaks at 1.3)');
  // and nowhere between samples does the kept line stray more than the tolerance from that curve
  const kept = H.simplify(sm, 1.5, 3, 33);
  assert.ok(kept.length > 6, 'the swell is kept: ' + kept);
});

test('a box’s × sits under it, out of the writing area, and takes its space even before anything is written', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 1194, height: 834 } });
    await serve(page);
    await page.goto('http://texglass.test/index.html');
    await page.waitForSelector('#preview h1, #preview h2, #preview .section');
    await page.evaluate(() => TeXglassHandFont.open({ document }));
    await page.waitForFunction(() => document.querySelector('.tg-hf') && !document.querySelector('.tg-hf').hasAttribute('aria-busy'));
    const maker = page.getByRole('dialog', { name: 'My handwriting font' });
    for (const size of ['small', 'medium', 'large']) {
      await maker.locator('[data-hf="box"]').selectOption(size);
      const cell = maker.locator('.tg-hf-cell[data-char="a"]');
      const box = await cell.locator('.tg-hf-box').boundingBox();
      const before = await cell.boundingBox();
      // write a stroke right into the top-right corner, where the × used to be
      await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width * 0.97, box.y + box.height * 0.04, { steps: 6 });
      await page.mouse.up();
      const x = cell.getByRole('button', { name: 'Clear a' });
      assert.ok(await x.isVisible(), size + ': × shown once written');
      const xb = await x.boundingBox();
      assert.ok(xb.y >= box.y + box.height, size + ': × below the box');
      assert.deepEqual(await cell.boundingBox(), before, size + ': writing moved nothing');
      assert.equal(await cell.locator('.tg-hf-ink path').count(), 1, size + ': the corner stroke is ink');
      await x.click();
      assert.equal(await cell.locator('.tg-hf-ink path').count(), 0, size + ': × clears it');
    }
  } finally {
    await browser.close();
  }
});

test('font file: Load a font file… uses it for the handwritten look, in this browser only, until Remove it', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 1300, height: 860 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await serve(page);
    await page.addInitScript(() => { if (!sessionStorage.getItem('set')) { sessionStorage.setItem('set', '1'); localStorage.setItem('texglass:look', 'notes'); localStorage.setItem('texglass:hand-font', '1'); } });
    await page.goto('http://texglass.test/index.html');
    await page.waitForSelector('#preview h1, #preview h2, #preview .section');
    // a font made here has only an l; the font file (made-up, built the same way) has only an x
    await page.evaluate((v) => new Promise((res) => {
      const open = indexedDB.open('texglass-handfont');
      open.onupgradeneeded = () => open.result.createObjectStore('fonts');
      open.onsuccess = () => { const tx = open.result.transaction('fonts', 'readwrite'); tx.objectStore('fonts').put(v, 'mine'); tx.oncomplete = () => { open.result.close(); res(); }; };
    }), { v: 1, name: 'Mine', weight: 'regular', glyphs: { l: [[500, 120, 500, 790]] } });
    await page.evaluate(() => TeXglassHandFont.useStored(document));
    const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'tg-font-'));
    const good = path.join(dir, 'Cross Hand.ttf');
    fs.writeFileSync(good, H.buildFont({ name: 'Cross Hand', weight: 'bold', glyphs: { x: [[200, 400, 800, 800], [800, 400, 200, 800]] } }));
    const bad = path.join(dir, 'broken.ttf');
    fs.writeFileSync(bad, Buffer.from('not a font at all, just some words'));
    // whether the handwriting face has its own x (else the fallback draws it, as wide as in the fallback alone)
    const hasX = () => page.evaluate(async () => {
      await document.fonts.ready;
      const c = document.createElement('canvas').getContext('2d');
      c.font = '60px "TeXglass My Hand", monospace'; const a = c.measureText('xxxx').width;
      c.font = '60px monospace'; const b = c.measureText('xxxx').width;
      return Math.abs(a - b) > 1;
    });
    await page.waitForFunction(() => document.documentElement.dataset.hand === 'mine');
    assert.equal(await hasX(), false, 'the font made here has no x');

    // ⋯ → Load a font file… opens the font maker and its file picker at once
    await page.click('#scratch');
    const panel = page.getByRole('region', { name: 'Scratch pad' });
    await panel.locator('.tg-sp-more summary').click();
    let chooser = page.waitForEvent('filechooser');
    await panel.getByRole('menuitem', { name: 'Load a font file…' }).click();
    const maker = page.getByRole('dialog', { name: 'My handwriting font' });
    // not a font: said so, nothing kept
    await (await chooser).setFiles(bad);
    await page.waitForFunction(() => /could not read “broken.ttf” as a font/.test(document.querySelector('.tg-hf-status').textContent));
    assert.equal(await maker.locator('.tg-hf-file').isHidden(), true);
    assert.equal(await hasX(), false);
    // a font: used for the handwritten look, and the maker says so
    chooser = page.waitForEvent('filechooser');
    await maker.getByRole('button', { name: 'Load a font file…' }).click();
    await (await chooser).setFiles(good);
    await page.waitForFunction(() => /now uses Cross Hand\.ttf/.test(document.querySelector('.tg-hf-status').textContent));
    assert.match(await maker.locator('.tg-hf-file').textContent(), /your font file “Cross Hand\.ttf”.*this browser only/);
    assert.equal(await hasX(), true, 'the file is the handwriting now');
    assert.equal(await maker.getByLabel('Use for the handwritten look').isChecked(), true);
    await maker.getByRole('button', { name: 'Close the font maker' }).click();

    // not part of what syncs: the gist record is the font made here
    const record = await page.evaluate(async () => {
      const db = await new Promise((res) => { const r = indexedDB.open('texglass-handfont'); r.onsuccess = () => res(r.result); });
      const mine = await new Promise((res) => { const r = db.transaction('fonts').objectStore('fonts').get('mine'); r.onsuccess = () => res(r.result); });
      db.close();
      return TeXglassHandFont.toRecord(mine);
    });
    assert.ok(record.notes.some((n) => n.id === 'g' + 'l'.charCodeAt(0)));
    assert.ok(!JSON.stringify(record).includes('Cross Hand'));

    // kept after a reload; clearing the tick stops using it, ticking again brings it back
    await page.reload();
    await page.waitForSelector('#preview h1, #preview h2, #preview .section');
    await page.waitForFunction(() => document.documentElement.dataset.hand === 'mine');
    assert.equal(await hasX(), true);
    await page.click('#scratch');
    await panel.locator('.tg-sp-more summary').click();
    await panel.getByRole('menuitem', { name: 'Make my handwriting font…' }).click();
    await page.waitForFunction(() => !document.querySelector('.tg-hf').hasAttribute('aria-busy'));
    await maker.getByLabel('Use for the handwritten look').uncheck();
    await page.waitForFunction(() => document.documentElement.dataset.hand === 'kalam');
    await maker.getByLabel('Use for the handwritten look').check();
    await page.waitForFunction(() => document.documentElement.dataset.hand === 'mine');
    assert.equal(await hasX(), true);
    // Remove it: back to the font made here
    await maker.getByRole('button', { name: 'Remove it' }).click();
    await page.waitForFunction(() => document.querySelector('.tg-hf-file').hidden);
    assert.equal(await hasX(), false, 'back to the font made here');
    assert.equal(await page.evaluate(() => document.documentElement.dataset.hand), 'mine');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('font file: a slow earlier load (reading the file or putting it into the page) gives way to a later load or to Remove it', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 1300, height: 860 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await serve(page);
    await page.goto('http://texglass.test/index.html');
    await page.waitForSelector('#preview h1, #preview h2, #preview .section');
    const fonts = {
      a: [...H.buildFont({ name: 'A', weight: 'regular', glyphs: { x: [[200, 400, 800, 800]] } })],
      b: [...H.buildFont({ name: 'B', weight: 'regular', glyphs: { o: [[300, 500, 700, 500]] } })],
    };
    const result = await page.evaluate(async (fonts) => {
      // a file whose read waits until released, as a big file or a slow disk would
      const slow = (name, bytes) => {
        let release;
        const held = new Promise((res) => { release = res; });
        return { file: { name, size: bytes.length, arrayBuffer: () => held.then(() => new Uint8Array(bytes).buffer) }, release };
      };
      const fast = (name, bytes) => ({ name, size: bytes.length, arrayBuffer: async () => new Uint8Array(bytes).buffer });
      const H = TeXglassHandFont;
      // start A, choose B, B finishes, then A's read comes in
      const a = slow('A.ttf', fonts.a);
      const pa = H.loadFile(document, a.file);
      const rb = await H.loadFile(document, fast('B.ttf', fonts.b));
      a.release();
      const ra = await pa;
      const afterLoad = await H.fileName(window);
      // start A again, Remove it, then A's read comes in
      const a2 = slow('A.ttf', fonts.a);
      const pa2 = H.loadFile(document, a2.file);
      await H.removeFile(document);
      a2.release();
      const ra2 = await pa2;
      const afterRemove = await H.fileName(window);
      // A is stored, but putting it into the page is slow; B comes and finishes meanwhile
      const load = FontFace.prototype.load;
      let held = null;
      FontFace.prototype.load = function () {
        if (held || this.family.replace(/["']/g, '') !== 'TeXglass My Hand') return load.call(this);
        return new Promise((res, rej) => { held = () => load.call(this).then(res, rej); });
      };
      const pa3 = H.loadFile(document, fast('A.ttf', fonts.a));
      while (!held) await new Promise((r) => setTimeout(r, 10));
      const rb3 = await H.loadFile(document, fast('B.ttf', fonts.b));
      held();
      const ra3 = await pa3;
      const afterSlowFace = await H.fileName(window);
      FontFace.prototype.load = load;
      return { rb, ra, afterLoad, ra2, afterRemove, ra3, rb3, afterSlowFace, hand: document.documentElement.dataset.hand || '' };
    }, fonts);
    assert.deepEqual(result.rb, { ok: true, name: 'B.ttf' });
    assert.equal(result.ra.superseded, true, 'the earlier load gives way');
    assert.equal(result.afterLoad, 'B.ttf', 'the later choice stays');
    assert.equal(result.ra2.superseded, true);
    assert.equal(result.afterRemove, null, 'Remove it stays removed');
    assert.equal(result.rb3.ok, true);
    assert.equal(result.ra3.superseded, true, 'A, slow to reach the page, does not report success over B');
    assert.equal(result.afterSlowFace, 'B.ttf');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('pens: each pen gives its own shape, wound like the rest; the fountain pen is the font as before', () => {
  const area = (c) => { let a = 0; for (let i = 0; i < c.length; i++) { const p = c[i], q = c[(i + 1) % c.length]; a += p.x * q.y - q.x * p.y; } return a / 2; };
  const crossing = (g, y) => {
    const xs = [];
    for (const c of g.contours) for (let i = 0; i < c.length; i++) {
      const a = c[i], b = c[(i + 1) % c.length];
      if ((a.y - y) * (b.y - y) <= 0 && a.y !== b.y) xs.push(a.x + ((y - a.y) / (b.y - a.y)) * (b.x - a.x));
    }
    return Math.max(...xs) - Math.min(...xs);
  };
  const down = [500, 100, 500, 800], across = [100, 450, 900, 450];
  const ink = (pen, s) => H.outline([s], 66, pen);
  assert.deepEqual(H.PENS.map((p) => p[0]), ['ballpoint', 'fountain', 'nib', 'brush', 'marker']);
  for (const [pen] of H.PENS) {
    for (const s of [down, across, [400, 400], down.concat([[10, 90]])]) {
      const g = ink(pen, s);
      for (const c of g.contours) assert.ok(area(c) < 0, pen + ': clockwise in y-up units');
      const xs = g.contours.flat().filter((q) => q.on).map((q) => q.x);
      assert.ok(Math.min(...xs) >= 38, pen + ': the ink starts after the side bearing');
    }
  }
  // the fountain pen (the pen before there was a choice) and no pen at all: the same font
  for (const s of [down, down.concat([[10, 90]])]) assert.deepEqual(ink('fountain', s), H.outline([s], 66));
  // marker: thicker than the pen; ballpoint: even under pressure, nearly
  assert.ok(crossing(ink('marker', down), 350) > 1.5 * 66, 'marker is thick');
  const bp = ink('ballpoint', down.concat([[10, 90]]));
  assert.ok(crossing(bp, 650) / crossing(bp, 50) < 1.4, 'ballpoint stays nearly even');
  // calligraphy nib: a down stroke and an across stroke differ in width, with no pressure at all
  // (as much ink as the nib sweeps: a stroke along its edge, lower left to upper right, is a
  // hairline; one across it is the nib's full width)
  const swept = (st) => Math.abs(ink('nib', st).contours.reduce((t, c) => t + area(c), 0));
  const along = swept([300, 700, 300 + 400 * Math.cos(35 * Math.PI / 180), 700 - 400 * Math.sin(35 * Math.PI / 180)]);
  const athwart = swept([300, 300, 300 + 400 * Math.sin(35 * Math.PI / 180), 300 + 400 * Math.cos(35 * Math.PI / 180)]);
  assert.ok(athwart > 5 * along, 'the nib is thick one way and thin the other: ' + athwart + ' vs ' + along);
  // brush: tapered ends without pressure, and a wider range with it
  const br = ink('brush', down);
  assert.ok(crossing(br, 780 - 100) < 0.6 * crossing(br, 350), 'brush tapers at its ends');
  const brp = ink('brush', down.concat([[100, 100]])), fp = ink('fountain', down.concat([[100, 100]]));
  assert.ok(crossing(brp, 350) > crossing(fp, 350), 'brush pressed hard is wider than a fountain pen');
  // the pen goes with the font: kept, merged and synced
  const f = H.fromRecord(H.toRecord({ pen: 'nib', pt: '2026-12-22T01:00:00.000Z', glyphs: { l: [down] } }));
  assert.equal(f.pen, 'nib');
  assert.equal(H.mergeFonts({ pen: 'brush', pt: '2026-12-22T02:00:00.000Z' }, f).pen, 'brush', 'the later choice wins');
  assert.equal(H.fromRecord(H.toRecord({ pen: 'quill' })).pen, 'fountain', 'an unknown pen falls back to the fountain pen');
  const a = H.buildFont({ name: 'P', glyphs: { l: [down] }, weight: 'regular', pen: 'marker' });
  const b = H.buildFont({ name: 'P', glyphs: { l: [down] }, weight: 'regular' });
  assert.notDeepEqual(Buffer.from(a), Buffer.from(b), 'the font file is drawn with the pen');
});

test('pens: Pen menu redraws the boxes in the chosen pen and keeps it with the font', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 860 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await serve(page);
    await page.goto('http://texglass.test/index.html');
    await page.waitForSelector('#preview h1, #preview h2, #preview .section');
    await page.evaluate(() => TeXglassHandFont.open({ document }));
    await page.waitForFunction(() => document.querySelector('.tg-hf') && !document.querySelector('.tg-hf').hasAttribute('aria-busy'));
    const maker = page.getByRole('dialog', { name: 'My handwriting font' });
    const pen = maker.getByLabel('Pen');
    assert.equal(await pen.inputValue(), 'fountain');
    const box = await maker.locator('.tg-hf-cell[data-char="l"] .tg-hf-box').boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.15);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.78, { steps: 6 });
    await page.mouse.up();
    const ink = maker.locator('.tg-hf-cell[data-char="l"] .tg-hf-ink path');
    assert.equal(await ink.getAttribute('class'), null, 'the fountain pen with a mouse: a plain pen line');
    const shapes = {};
    for (const p of ['nib', 'marker', 'brush', 'ballpoint']) {
      await pen.selectOption(p);
      assert.equal(await ink.getAttribute('class'), 'tg-hf-pressed', p + ': drawn as the shape the font takes');
      shapes[p] = await ink.getAttribute('d');
    }
    assert.equal(new Set(Object.values(shapes)).size, 4, 'each pen draws its own shape');
    // the next stroke is drawn with the pen as it is written
    const ob = await maker.locator('.tg-hf-cell[data-char="o"] .tg-hf-box').boundingBox();
    await page.mouse.move(ob.x + ob.width * 0.4, ob.y + ob.height * 0.6);
    await page.mouse.down();
    await page.mouse.move(ob.x + ob.width * 0.6, ob.y + ob.height * 0.7, { steps: 4 });
    assert.equal(await maker.locator('.tg-hf-cell[data-char="o"] .tg-hf-ink path').getAttribute('class'), 'tg-hf-pressed');
    await page.mouse.up();
    // a thickness change redraws the shapes
    const before = await ink.getAttribute('d');
    await maker.getByLabel('Thickness').selectOption('bold');
    assert.notEqual(await ink.getAttribute('d'), before);
    // a pen chosen on another device comes in and redraws
    await page.evaluate(() => TeXglassHandFont.applyRecord(window, { paper: 'handfont', notes: [
      { id: 'pen', kind: 'handfont-pen', anchor: { pen: 'marker' }, created: '2099-01-01T00:00:00.000Z', updated: '2099-01-01T00:00:00.000Z' }] }));
    await page.waitForFunction(() => document.querySelector('[data-hf="pen"]').value === 'marker');
    assert.notEqual(await ink.getAttribute('d'), before);
    await maker.getByRole('button', { name: 'Close the font maker' }).click();
    const kept = await page.evaluate(() => new Promise((res) => {
      const rq = indexedDB.open('texglass-handfont');
      rq.onsuccess = () => { const g = rq.result.transaction('fonts').objectStore('fonts').get('mine'); g.onsuccess = () => res(g.result); };
    }));
    assert.equal(kept.pen, 'marker');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
