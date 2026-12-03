'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { markdown, mathHtml } = require('../src/outline');

test('outline export includes the live source and citation but omits all speaker material by default', () => {
  const deck = { title: 'Bounds', slides: [{ title: 'Estimate', text: 'My $x^2$ estimate.', speaker: 'Private cue', refs: [
    { id: 'pin:result', place: 'slide' }, { id: 'pin:result', place: 'speaker', memo: true }, { id: 'note:own', place: 'speaker' },
  ] }] };
  let source = 'Original result';
  const locate = (id) => id === 'pin:result' ? {
    title: 'Lemma 1', text: source, memo: 'Private pin memo', citation: 'A paper · lemma',
    url: 'https://example.test/?goto=lemma',
  } : { title: 'My note', text: 'Private reading note', citation: 'A paper' };
  const first = markdown(deck, locate, false, 'A paper');
  source = 'Updated result';
  assert.match(first, /Original result\n\nSource: \[A paper · lemma\]\(<https:\/\/example\.test\/\?goto=lemma>\)/);
  assert.match(first, /My \$x\^2\$ estimate/);
  assert.doesNotMatch(first, /Private/);
  assert.match(markdown(deck, locate, true, 'A paper'), /Updated result[\s\S]+Private cue[\s\S]+Private pin memo[\s\S]+Private reading note/);
  assert.match(markdown(deck, () => null, false, 'A paper'), /Source no longer available/);
});

test('outline text escapes HTML and still renders inline and display math', () => {
  const render = (tex, display) => '[' + (display ? 'display ' : 'inline ') + tex + ']';
  const html = mathHtml('A <note>, $x^2$, and $$y=1$$', render);
  assert.equal(html, 'A &lt;note&gt;, [inline x^2], and [display y=1]');
  assert.equal(mathHtml('Inline \\(x\\) and \\[y=1\\]', render), 'Inline [inline x] and [display y=1]');
  assert.equal(mathHtml('Unsafe <script> and $broken$', () => { throw Error('invalid'); }), 'Unsafe &lt;script&gt; and $broken$');
});

test('slide formulas include adjacent inline math and bare equation environments', () => {
  const render = (tex, display) => '[' + (display ? 'display ' : 'inline ') + tex + ']';
  assert.equal(mathHtml('$x$$y$ and \\(z\\)\\(w\\)', render), '[inline x][inline y] and [inline z][inline w]');
  assert.equal(mathHtml('Use \\$5 and $\\$x$.', render), 'Use \\$5 and [inline \\$x].');
  const align = '\\begin{align*}\na&=b\\\\\nc&<d\n\\end{align*}';
  assert.equal(mathHtml('Steps:\n' + align, render), 'Steps:\n[display ' + align + ']');
  assert.match(markdown({ title: '', slides: [{ title: '', text: align, speaker: '', refs: [] }] }, () => null, false), /c&\\lt\{\}d/);
});
