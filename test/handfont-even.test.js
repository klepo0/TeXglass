'use strict';
// Evening out a handwriting font (src/handfont.js evenPlan/evenGlyphs): letters
// measured against the others of their kind, moved towards the baseline, the
// usual height and the usual slant in the font only, and the ones that still
// stand out marked in the font maker. All writing here is made up.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const H = require('../src/handfont.js');
const S = require('../src/notes-sync.js');

let chromium = null;
try { ({ chromium } = require('playwright')); } catch (e) { /* not installed */ }
const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };

// a made-up letter: an upright stroke from top to bottom (leaning by `lean` sideways per unit up), and a foot
const L = (top, bottom, lean = 0) => [[500 + lean * (bottom - top), top, 500, bottom], [440, bottom, 560, bottom]];
const font = () => ({
  a: L(330, 800), c: L(320, 795), e: L(310, 805), o: L(320, 800), s: L(325, 800),
  m: L(150, 800), // much taller than the other small letters
  n: L(240, 720), // written above the baseline
  u: L(320, 800, 0.35), // leaning far more than the rest
  b: L(100, 800), d: L(110, 800), h: L(90, 800), f: L(100, 800),
  A: L(100, 800), B: L(105, 800), C: L(95, 800),
  p: L(330, 950),
  i: L(330, 790, 0.35), // tilted, a little above the baseline: only moved down
  j: L(330, 960, 0.4), // leaning far more than the rest, tail below the line: only straightened
  '.': [[500, 790, 505, 795]], α: L(300, 820),
});
const ink = (strokes) => {
  let top = Infinity, bottom = -Infinity;
  for (const s of strokes) for (let i = 0; i + 1 < s.length; i += 2) if (typeof s[i] === 'number') { top = Math.min(top, s[i + 1]); bottom = Math.max(bottom, s[i + 1]); }
  return { top, bottom, h: bottom - top };
};
const flagsOf = (plan) => Object.fromEntries(Object.entries(plan).filter(([, v]) => v.flags.length).map(([c, v]) => [c, v.flags.map((f) => f.what + (f.more ? '+' : '-')).sort().join(',')]));

test('even out: the odd letters are marked as written; very even puts them on the baseline at the usual height and slant', () => {
  const g = font();
  const before = JSON.stringify(g);
  assert.deepEqual(flagsOf(H.evenPlan(g, 0)), { j: 'slant+', m: 'height+', n: 'baseline-', u: 'slant+' });
  const flags = H.evenPlan(g, 0);
  assert.match(JSON.stringify(flags.m.flags), /small letters/);

  const even = H.evenGlyphs(g, 100);
  assert.equal(JSON.stringify(g), before, 'what was written is left as it is');
  assert.deepEqual(flagsOf(H.evenPlan(g, 100)), {}, 'nothing stands out once very even');
  for (const c of 'acemnosubdfhABC') assert.ok(Math.abs(ink(even[c]).bottom - 800) <= 1, c + ' sits on the baseline');
  // the small letters all reach about the same height (their median, 320), the tall ones theirs
  for (const c of 'acemnosu') assert.ok(Math.abs(ink(even[c]).top - 320) <= 2, c + ' is as tall as the other small letters: ' + ink(even[c]).top);
  for (const c of 'bdfh') assert.ok(Math.abs(ink(even[c]).top - 100) <= 2);
  // the leaning u stands up like the rest
  const u = even.u[0];
  assert.ok(Math.abs(u[0] - u[2]) <= 2, 'u upright: ' + u);
  // a tail below the line keeps its tail, top at the x-height; i only onto the baseline
  assert.ok(Math.abs(ink(even.p).top - 320) <= 2);
  assert.ok(ink(even.p).bottom > 900);
  assert.ok(Math.abs(ink(even.i).bottom - 800) <= 1);
  assert.equal(ink(even.i).h, ink(g.i).h, 'i is moved, not resized');
  assert.equal(even.i[0][0] - even.i[0][2], g.i[0][0] - g.i[0][2], 'i keeps its tilt: moved, not straightened');
  assert.equal(even.i[0][0] - even.i[0][2], 161);
  // j: straightened like the rest, but its dot and tail stay where they are
  assert.ok(Math.abs(even.j[0][0] - even.j[0][2]) <= 2, 'j upright: ' + even.j[0]);
  assert.deepEqual([ink(even.j).top, ink(even.j).bottom], [ink(g.j).top, ink(g.j).bottom]);
  // punctuation and Greek stay as written
  assert.equal(even['.'], g['.']);
  assert.equal(even.α, g.α);

  // halfway: halfway there
  const half = H.evenGlyphs(g, 50);
  assert.ok(Math.abs(ink(half.n).bottom - 760) <= 1, 'n halfway down to the baseline: ' + ink(half.n).bottom);
  assert.ok(ink(half.m).h < ink(g.m).h && ink(half.m).h > ink(even.m).h);
});

test('even out: limits, pressure, too few letters, and the font file', () => {
  // a letter far too small is grown at most 1.4 times, so it still stands out
  const tiny = { a: L(320, 800), c: L(320, 800), e: L(320, 800), o: L(650, 800) };
  assert.equal(ink(H.evenGlyphs(tiny, 100).o).h, Math.round(150 * 1.4));
  assert.deepEqual(flagsOf(H.evenPlan(tiny, 100)), { o: 'height-' });
  // pressure goes with the points
  const pressed = { a: [[500, 330, 500, 560, 500, 790, [20, 60, 90]]], c: L(320, 800), e: L(320, 800) };
  const s = H.evenGlyphs(pressed, 100).a[0];
  assert.equal(s.length, 7);
  assert.deepEqual(s[6], [20, 60, 90]);
  assert.equal(s[5], 800);
  // an ordinary small letter reaching far below the baseline is no tail: marked and brought back
  const lowA = { c: L(320, 800), e: L(320, 800), o: L(320, 800), a: L(320, 950) };
  assert.equal(flagsOf(H.evenPlan(lowA, 0)).a, 'baseline+,height+');
  assert.deepEqual([ink(H.evenGlyphs(lowA, 100).a).top, ink(H.evenGlyphs(lowA, 100).a).bottom], [320, 800]);
  assert.deepEqual(flagsOf(H.evenPlan(lowA, 100)), {});
  // letters sitting off the baseline keep the usual height: only moved down, not grown
  const high = { a: L(100, 580), c: L(100, 580), e: L(320, 800) };
  assert.deepEqual(flagsOf(H.evenPlan(high, 0)), { a: 'baseline-', c: 'baseline-' });
  for (const c of 'ace') assert.deepEqual([ink(H.evenGlyphs(high, 100)[c]).top, ink(H.evenGlyphs(high, 100)[c]).bottom], [320, 800]);
  // an i or t ending far from the baseline is still marked and moved onto it
  const lowT = { a: L(320, 800), c: L(320, 800), e: L(320, 800), t: L(200, 600) };
  assert.deepEqual(flagsOf(H.evenPlan(lowT, 0)), { t: 'baseline-' });
  assert.equal(ink(H.evenGlyphs(lowT, 100).t).bottom, 800);
  assert.equal(ink(H.evenGlyphs(lowT, 100).t).h, ink(lowT.t).h, 'moved, not resized');
  // an f written through the baseline lines up by its top, like g p q y, and keeps its tail
  const tailF = { b: L(100, 800), d: L(100, 800), h: L(100, 800), f: L(160, 950) };
  assert.deepEqual([ink(H.evenGlyphs(tailF, 100).f).top, ink(H.evenGlyphs(tailF, 100).f).bottom], [100, 890]);
  assert.deepEqual(flagsOf(H.evenPlan(tailF, 0)), {}, 'within a fifth of the tall letters’ height: not marked');
  // fewer than three of a kind: no usual height to measure against, so no height marks, still the baseline
  const few = { a: L(200, 800), c: L(320, 740) };
  assert.deepEqual(flagsOf(H.evenPlan(few, 0)), { c: 'baseline-' });
  // the font file: evened out only when asked
  const base = { name: 'Mine', weight: 'regular', glyphs: font(), date: 0 };
  const plain = Buffer.from(H.buildFont(base));
  assert.ok(plain.equals(Buffer.from(H.buildFont({ ...base, even: 0 }))), 'even 0 is the font as before');
  assert.ok(!plain.equals(Buffer.from(H.buildFont({ ...base, even: 100 }))));
});

test('even out syncs as a note of its own: a viewer from before it keeps it; going back to as written goes everywhere', () => {
  const oldWrite = (f) => H.toRecord(Object.assign({}, f, { even: undefined, et: '' }));
  const oldRead = (r) => { const f = H.fromRecord(Object.assign({}, r, { notes: r.notes.filter((n) => n.kind !== 'handfont-even') })); delete f.even; delete f.et; return f; };
  const mine = { name: 'Mine', weight: 'regular', even: 70, et: '2026-12-22T01:00:00.000Z', st: '2026-12-22T00:00:00.000Z', glyphs: { a: L(320, 800) }, t: { a: '2026-12-22T00:00:00.000Z' } };
  assert.equal(H.fromRecord(H.toRecord(mine)).even, 70);
  let gist = S.merge(null, H.toRecord(mine));
  const old = oldRead(gist); old.weight = 'bold'; old.st = '2026-12-22T02:00:00.000Z';
  gist = S.merge(gist, oldWrite(old));
  let back = H.mergeFonts(mine, H.fromRecord(gist));
  assert.equal(back.weight, 'bold');
  assert.equal(back.even, 70, 'the older viewer left evening out alone');
  back = Object.assign({}, back, { even: 0, et: '2026-12-22T03:00:00.000Z' });
  gist = S.merge(gist, H.toRecord(back));
  assert.ok(gist.notes.some((n) => n.id === 'even' && n.anchor.even === 0), 'as written again is a note too');
  assert.equal(H.mergeFonts({ even: 70, et: '2026-12-22T01:00:00.000Z' }, H.fromRecord(gist)).even, 0);
  // what can come in from elsewhere is kept within 0–100
  assert.equal(H.fromRecord({ notes: [{ id: 'even', kind: 'handfont-even', anchor: { even: 400 }, updated: '2026-12-22T04:00:00.000Z' }] }).even, 100);
  assert.equal(H.fromRecord({ notes: [{ id: 'even', kind: 'handfont-even', anchor: { even: 'lots' }, updated: '2026-12-22T04:00:00.000Z' }] }).even, 0);
});

async function serve(page) {
  await page.route('http://texglass.test/**', (route) => {
    const p = new URL(route.request().url()).pathname.replace(/^\//, '') || 'index.html';
    const file = path.join(ROOT, p);
    if (p === 'sw.js' || !fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
    route.fulfill({ body: fs.readFileSync(file), contentType: TYPES[path.extname(p)] || 'application/octet-stream' });
  });
}

test('font maker: marks the letters that stand out; Even out my letters clears them, keeps the boxes as written, and stays', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 1300, height: 860 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await serve(page);
    await page.goto('http://texglass.test/index.html');
    await page.waitForSelector('#preview h1, #preview h2, #preview .section');
    await page.evaluate((v) => new Promise((res) => {
      const open = indexedDB.open('texglass-handfont');
      open.onupgradeneeded = () => open.result.createObjectStore('fonts');
      open.onsuccess = () => { const tx = open.result.transaction('fonts', 'readwrite'); tx.objectStore('fonts').put(v, 'mine'); tx.oncomplete = () => { open.result.close(); res(); }; };
    }), { v: 1, name: 'Mine', weight: 'regular', glyphs: font() });
    const openMaker = async () => {
      await page.click('#more');
      await page.getByRole('menuitem', { name: 'Make my handwriting font…' }).click();
      await page.waitForFunction(() => document.querySelector('.tg-hf') && !document.querySelector('.tg-hf').hasAttribute('aria-busy'));
      return page.getByRole('dialog', { name: 'My handwriting font' });
    };
    let maker = await openMaker();
    const marked = () => page.$$eval('.tg-hf-cell', (cells) => cells.filter((c) => !c.querySelector('.tg-hf-odd')?.hidden && c.querySelector('.tg-hf-odd')).map((c) => c.dataset.char).sort().join(''));
    assert.equal(await marked(), 'jmnu');
    assert.match(await maker.locator('.tg-hf-odd-sum').textContent(), /^4 letters stand out \(marked !\): j m n u\./);
    // a mark says why, by tap or by pointer
    const why = maker.locator('.tg-hf-cell[data-char="m"] .tg-hf-odd');
    assert.equal(await why.getAttribute('title'), 'Taller than your other small letters');
    await why.click();
    assert.equal(await maker.locator('.tg-hf-status').textContent(), 'm: Taller than your other small letters.');
    assert.equal(await maker.getByRole('button', { name: 'Why n stands out' }).getAttribute('title'), 'Sits above the baseline');

    const boxes = () => page.$$eval('.tg-hf-ink', (gs) => gs.map((g) => g.innerHTML).join('|'));
    const drawn = await boxes();
    const slider = maker.getByLabel('Even out my letters');
    assert.equal(await slider.inputValue(), '0');
    await slider.fill('100');
    await page.waitForFunction(() => !document.querySelector('.tg-hf-odd-sum').textContent);
    assert.equal(await marked(), '');
    assert.equal(await slider.getAttribute('aria-valuetext'), 'very even');
    assert.equal(await boxes(), drawn, 'the boxes still show what was written');
    // kept, with its own time
    await page.waitForFunction(() => new Promise((res) => {
      const rq = indexedDB.open('texglass-handfont');
      rq.onsuccess = () => { const g = rq.result.transaction('fonts').objectStore('fonts').get('mine'); g.onsuccess = () => { rq.result.close(); res(g.result && g.result.even === 100 && !!g.result.et); }; };
    }));
    await maker.getByRole('button', { name: 'Close the font maker' }).click();
    maker = await openMaker();
    assert.equal(await maker.getByLabel('Even out my letters').inputValue(), '100');
    await maker.getByLabel('Even out my letters').fill('50');
    assert.equal(await maker.getByLabel('Even out my letters').getAttribute('aria-valuetext'), '50 percent even');
    // a newer setting from another device, while the maker is open: the value read out follows it
    await page.evaluate(() => TeXglassHandFont.applyRecord(window, { paper: 'handfont', notes: [
      { id: 'even', kind: 'handfont-even', anchor: { even: 100 }, created: '2099-01-01T00:00:00.000Z', updated: '2099-01-01T00:00:00.000Z' }] }));
    await page.waitForFunction(() => document.querySelector('[data-hf="even"]').value === '100');
    assert.equal(await maker.getByLabel('Even out my letters').getAttribute('aria-valuetext'), 'very even');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
