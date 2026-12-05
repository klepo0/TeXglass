'use strict';
// The slide builder's pure parts (src/slidebuilder.js): cutting a long box into
// smaller ones without breaking a formula, snapping, first layout, Markdown.
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../src/slidebuilder.js');

test('a long box splits at paragraphs, and a formula stays with the words around it', () => {
  const thm = 'Every smooth $f$ satisfies\n\n$$\\|f\\|_\\infty \\le C. $$\n\nMoreover the constant is sharp. Equality holds only for linear $f$.';
  assert.deepEqual(S.splitText(thm), [
    'Every smooth $f$ satisfies\n$$\\|f\\|_\\infty \\le C. $$',
    'Moreover the constant is sharp. Equality holds only for linear $f$.',
  ]);
  assert.deepEqual(S.splitText('First part.\n\nSecond part. Two sentences.'), ['First part.', 'Second part. Two sentences.']);
});

test('one paragraph splits at sentence ends, never inside a formula or after an abbreviation-like lower-case word', () => {
  assert.deepEqual(S.splitText('Let $x = 1. Y$ be given. Then we are done. Since $$a=b$$ where $b$ is big. Next we go.'), [
    'Let $x = 1. Y$ be given.', 'Then we are done.', 'Since\n$$a=b$$\nwhere $b$ is big.', 'Next we go.',
  ]);
  assert.deepEqual(S.splitText('A single sentence, e.g. this one, stays whole.'), ['A single sentence, e.g. this one, stays whole.']);
  assert.deepEqual(S.splitText('  '), []);
  // display environments count as formulas too
  assert.deepEqual(S.splitText('We get.\n\\begin{align*}a&=b. C\\\\c&=d\\end{align*}\nDone.').length, 3);
});

test('splitting at the cursor moves past a formula it falls inside', () => {
  assert.deepEqual(S.splitAt('abc $x+y$ def', 6), ['abc $x+y$', 'def']);
  assert.deepEqual(S.splitAt('abc def', 3), ['abc', 'def']);
  assert.deepEqual(S.splitAt('abc', 0), ['abc']);
});

test('a moving box snaps its edges or middle to the slide and to other boxes, within the threshold only', () => {
  const r = S.snap({ x: 44.6, y: 10, w: 10, h: 10 }, []);
  assert.equal(r.x, 45); // middle 49.6 → 50
  assert.equal(r.guides.x, 50);
  const other = [{ x: 5, y: 30, w: 30, h: 10 }];
  const left = S.snap({ x: 5.8, y: 41, w: 20, h: 10 }, other);
  assert.equal(left.x, 5);
  assert.equal(left.y, 40);
  assert.deepEqual(S.snap({ x: 60, y: 60, w: 10, h: 10 }, other).guides, { x: null, y: null });
});

test('an outline slide gets boxes once: title, own text, linked pins; later links go under them', () => {
  const sources = { 'pin:a': { kind: 'pin', title: 'Lemma 1', text: 'Short.' }, 'note:b': { kind: 'note', title: 'n', text: 'A note.' } };
  const resolve = (id) => sources[id];
  const slide = { title: '', text: 'My words', speaker: '', refs: [{ id: 'pin:a', place: 'slide' }, { id: 'pin:a', place: 'speaker', memo: true }] };
  const boxes = S.layout(slide, resolve);
  assert.deepEqual(boxes.map((b) => b.kind), ['title', 'text', 'ref']);
  assert.equal(boxes[0].text, 'Lemma 1');
  for (const b of boxes) assert.ok(b.x >= 0 && b.y >= 0 && b.x + b.w <= 100 && b.y + b.h <= 100.01, JSON.stringify(b));
  const ids = boxes.map((b) => b.id);
  slide.refs.push({ id: 'note:b', place: 'slide' });
  const again = S.layout(slide, resolve);
  assert.deepEqual(again.slice(0, 3).map((b) => b.id), ids, 'the boxes already there stay');
  assert.equal(again[3].ref, 'note:b');
  for (const b of again.slice(0, 3)) assert.ok(again[3].y >= b.y + b.h || again[3].x >= b.x + b.w || again[3].x + again[3].w <= b.x, 'no overlap');
  assert.equal(S.layout(slide, resolve).length, 4, 'no second box for the same link');
});

test('a new box goes to the highest free place, in a half column when the full width is taken', () => {
  const boxes = [{ kind: 'title', x: 5, y: 4, w: 90, h: 13 }, { x: 5, y: 19, w: 44, h: 75 }];
  assert.deepEqual(S.freeSpot(boxes, 60, 20), { x: 51, y: 19, w: 44, h: 20 });
  assert.deepEqual(S.freeSpot([], 60, 20), { x: 5, y: 5, w: 60, h: 20 });
});

test('Markdown follows the boxes top to bottom and keeps speaker material out unless asked', () => {
  const sources = { 'pin:a': { kind: 'pin', title: 'Lemma 1', text: 'Pinned $x$.', memo: 'Memo', citation: 'Paper · a', url: 'https://example.test/?goto=a' } };
  const resolve = (id) => sources[id];
  const deck = { title: 'Talk', slides: [{ title: 'Old', text: '', speaker: 'Cue', refs: [{ id: 'pin:a', place: 'slide' }, { id: 'pin:a', place: 'speaker', memo: true }], boxes: [
    { kind: 'ref', ref: 'pin:a', x: 5, y: 60, w: 90, h: 20 },
    { kind: 'title', text: 'Bounds', x: 5, y: 4, w: 90, h: 13 },
    { kind: 'text', head: 'Theorem 2', text: 'Mine.', x: 5, y: 20, w: 90, h: 20 },
  ] }] };
  const md = S.markdown(deck, resolve, false, 'Paper');
  assert.match(md, /^# Talk\n\nPaper: Paper\n\n## Bounds\n\n\*\*Theorem 2\.\*\* Mine\.\n\n\*\*Lemma 1\.\*\* Pinned \$x\$\.\n\nSource: \[Paper · a\]\(<https:\/\/example\.test\/\?goto=a>\)/);
  assert.doesNotMatch(md, /Cue|Memo/);
  assert.match(S.markdown(deck, resolve, true, 'Paper'), /### Speaker notes\n\nCue\n\nMemo/);
  assert.equal(S.slideTitle(deck.slides[0], resolve), 'Bounds');
});
