// The AI tools that edit slide decks (src/agent-tools.js): read a deck with its
// numbered boxes, rewrite a slide, reorder, remove slides or boxes, export,
// each change with an Undo that refuses once the deck changed again.
const test = require('node:test');
const assert = require('node:assert');
const TeXglassAgentTools = require('../src/agent-tools.js');

function fakeHost() {
  let decks = [{
    id: 'd1', set: '', title: 'Bumps talk', slides: [
      { title: 'Setting', text: '', speaker: '', refs: [{ id: 'pin:lem', place: 'slide' }], boxes: [
        { id: 'b1', kind: 'title', text: 'Setting', x: 5, y: 4, w: 90, h: 12 },
        { id: 'b2', kind: 'text', text: '- $g>0$', x: 5, y: 20, w: 90, h: 20 },
        { id: 'b3', kind: 'ref', ref: 'pin:lem', x: 5, y: 45, w: 90, h: 20 },
      ] },
      { title: 'Lemma', text: '$M > 0$', speaker: 'say why', refs: [] },
      { title: 'End', text: 'Thanks', speaker: '', refs: [] },
    ],
  }];
  const log = [];
  const host = {
    root: null,
    paper: () => ({ key: 'p', title: 'A paper' }),
    slides: {
      decks: () => JSON.parse(JSON.stringify(decks)),
      save: (d) => { decks = decks.filter((x) => x.id !== d.id).concat([JSON.parse(JSON.stringify(d))]); },
      remove: (id) => { decks = decks.filter((x) => x.id !== id); },
      open: (id, i) => log.push(['open', id, i]),
      sources: () => [{ id: 'pin:lem', kind: 'pin', title: 'Lemma 2.1', text: '$M>0$.' }],
      markdown: (id, sp) => `# Bumps talk${sp ? ' (notes)' : ''}`,
      print: (id) => { log.push(['print', id]); return true; },
      download: (id, sp) => { log.push(['download', id, sp]); return true; },
    },
  };
  const tools = Object.fromEntries(TeXglassAgentTools.make(host).map((t) => [t.name, t]));
  return { tools, log, deck: () => decks.find((d) => d.id === 'd1') };
}

test('read_slide_deck numbers every box, linked pins with their source', () => {
  const { tools } = fakeHost();
  assert.ok(tools.read_slide_deck.personal);
  const r = tools.read_slide_deck.run({ deck: 'bumps talk', markdown: true, speaker_notes: true }).result;
  assert.equal(r.slides.length, 3);
  assert.deepEqual(r.slides[0].boxes.map((b) => b.kind), ['title', 'text', 'pin']);
  assert.equal(r.slides[0].boxes[2].source, 'Lemma 2.1');
  assert.equal(r.slides[0].boxes[2].linked, true);
  // a slide not laid out yet: its title and text count as boxes 1 and 2
  assert.deepEqual(r.slides[1].boxes.map((b) => [b.box, b.kind, b.text]), [[1, 'title', 'Lemma'], [2, 'text', '$M > 0$']]);
  assert.equal(r.slides[1].notes, 'say why');
  assert.equal(r.markdown, '# Bumps talk (notes)');
  assert.throws(() => tools.read_slide_deck.run({ deck: 'nope' }), /no deck/);
});

test('edit_slide rewrites the title, the only text box or a given box, and Undo puts it back', () => {
  const { tools, deck } = fakeHost();
  const out = tools.edit_slide.run({ deck: 'd1', slide: 1, title: 'The setting', text: '- $g \\ge 0$', notes: 'slowly' });
  let s = deck().slides[0];
  assert.equal(s.title, 'The setting');
  assert.equal(s.boxes[0].text, 'The setting');
  assert.equal(s.boxes[1].text, '- $g \\ge 0$');
  assert.equal(s.speaker, 'slowly');
  assert.match(out.done, /slide 1/);
  out.undo();
  s = deck().slides[0];
  assert.equal(s.title, 'Setting');
  assert.equal(s.boxes[1].text, '- $g>0$');
  // a linked pin is not rewritten
  assert.throws(() => tools.edit_slide.run({ deck: 'd1', slide: 1, box: 3, text: 'x' }), /linked/);
  // a slide not laid out: title and text fields
  tools.edit_slide.run({ deck: 'd1', slide: 2, box: 2, text: '$M \\ge 1$' });
  assert.equal(deck().slides[1].text, '$M \\ge 1$');
  assert.throws(() => tools.edit_slide.run({ deck: 'd1', slide: 9, title: 'x' }), /slides 1–3/);
  assert.throws(() => tools.edit_slide.run({ deck: 'd1', slide: 1 }), /Say what/);
});

test('Undo of edit_slide refuses once the deck changed again', () => {
  const host = fakeHost();
  host.tools.edit_slide.run({ deck: 'd1', slide: 1, box: 2, text: 'a' }); // fine with a box number
  const first = host.tools.edit_slide.run({ deck: 'd1', slide: 3, text: 'Bye' });
  host.tools.edit_slide.run({ deck: 'd1', slide: 3, title: 'Fin' });
  assert.throws(() => first.undo(), /changed since/);
});

test('edit_slide without box refuses a slide with two text boxes', () => {
  const { tools, deck } = fakeHost();
  // give slide 1 a second text box through the tool's own save path
  tools.edit_slide.run({ deck: 'd1', slide: 1, box: 2, text: 'one' });
  const d = deck();
  d.slides[0].boxes.push({ id: 'b4', kind: 'text', text: 'two', x: 5, y: 70, w: 90, h: 10 });
  const t2 = TeXglassAgentTools.make({ root: null, paper: () => ({ key: 'p' }), slides: { decks: () => [JSON.parse(JSON.stringify(d))], save() {}, open() {} } });
  const edit = t2.find((t) => t.name === 'edit_slide');
  assert.throws(() => edit.run({ deck: 'd1', slide: 1, text: 'z' }), /2 text boxes/);
});

test('edit_slide adds a text box to a laid-out slide that has none', () => {
  const { tools, deck } = fakeHost();
  tools.remove_slide_box.run({ deck: 'd1', slide: 1, box: 2 });
  tools.edit_slide.run({ deck: 'd1', slide: 1, text: '- new' });
  const b = deck().slides[0].boxes.find((x) => x.kind === 'text');
  assert.equal(b.text, '- new');
  assert.ok(b.id && b.w > 0 && b.h > 0 && b.y >= 0);
});

test('reorder_slides takes a full order or one move, and checks the order', () => {
  const { tools, deck } = fakeHost();
  const titles = () => deck().slides.map((s) => s.title);
  const out = tools.reorder_slides.run({ deck: 'd1', order: [3, 1, 2] });
  assert.deepEqual(titles(), ['End', 'Setting', 'Lemma']);
  out.undo();
  assert.deepEqual(titles(), ['Setting', 'Lemma', 'End']);
  tools.reorder_slides.run({ deck: 'd1', slide: 1, to: 3 });
  assert.deepEqual(titles(), ['Lemma', 'End', 'Setting']);
  assert.throws(() => tools.reorder_slides.run({ deck: 'd1', order: [1, 1, 2] }), /exactly once/);
  assert.throws(() => tools.reorder_slides.run({ deck: 'd1', order: [1, 2] }), /exactly once/);
});

test('remove_slide_box drops a box (and its link); remove_slides asks first and keeps at least one slide', () => {
  const { tools, deck } = fakeHost();
  const out = tools.remove_slide_box.run({ deck: 'd1', slide: 1, box: 3 });
  assert.equal(deck().slides[0].boxes.length, 2);
  assert.equal(deck().slides[0].refs.length, 0);
  out.undo();
  assert.equal(deck().slides[0].boxes.length, 3);
  tools.remove_slide_box.run({ deck: 'd1', slide: 1, box: 1 });
  assert.equal(deck().slides[0].title, '');

  assert.match(tools.remove_slides.confirm({ deck: 'd1', slides: [2, 3] }), /Remove slides 2, 3 from “Bumps talk”/);
  assert.throws(() => tools.remove_slides.run({ deck: 'd1', slides: [1, 2, 3] }), /delete the deck/);
  const gone = tools.remove_slides.run({ deck: 'd1', slides: [2] });
  assert.deepEqual(deck().slides.map((s) => s.title), ['', 'End']);
  gone.undo();
  assert.equal(deck().slides.length, 3);
});

test('export_slide_deck prints or downloads in the viewer', () => {
  const { tools, log } = fakeHost();
  assert.ok(tools.export_slide_deck.write);
  assert.match(tools.export_slide_deck.run({ deck: 'd1', format: 'pdf' }).done, /printing/);
  tools.export_slide_deck.run({ deck: 'Bumps talk', format: 'markdown', speaker_notes: true });
  assert.deepEqual(log.filter((x) => x[0] !== 'open'), [['print', 'd1'], ['download', 'd1', true]]);
  assert.throws(() => tools.export_slide_deck.run({ deck: 'd1', format: 'pptx' }), /pdf/);
});

test('review fixes: builder layout numbering, linked speaker notes, title with box, no change on refusal', () => {
  const Builder = require('../src/slidebuilder.js');
  const sources = [{ id: 'pin:lem', kind: 'pin', title: 'Lemma 2.1', text: '$M>0$.', memo: 'key step' }];
  const find = (id) => sources.find((x) => x.id === id);
  // live objects, as for private papers: a refused edit must leave them alone
  const live = [{ id: 'd', set: 'S', title: 'Pins', slides: [
    { title: '', text: '', speaker: '', refs: [{ id: 'pin:lem', place: 'slide' }, { id: 'pin:lem', place: 'speaker', memo: true }] },
    { title: '', text: '', speaker: '', refs: [], boxes: [{ id: 'x', kind: 'text', text: 'body', x: 5, y: 20, w: 90, h: 20 }, { id: 'y', kind: 'ref', ref: 'pin:lem', x: 5, y: 50, w: 90, h: 20 }] },
  ] }];
  let saved = null;
  const tools = Object.fromEntries(TeXglassAgentTools.make({
    root: null, paper: () => ({ key: 'p' }),
    slides: {
      decks: () => live, save: (d) => { saved = d; }, open() {}, sources: () => sources,
      layout: (deck) => { deck.slides.forEach((s) => Builder.layout(s, find)); return deck; },
    },
  }).map((t) => [t.name, t]));

  const r = tools.read_slide_deck.run({ deck: 'Pins' }).result;
  // a slide made from a pin set: the pin's title and the pin, as the builder draws it
  assert.deepEqual(r.slides[0].boxes.map((b) => [b.box, b.kind, b.text]), [[1, 'title', 'Lemma 2.1'], [2, 'pin', '$M>0$.']]);
  assert.deepEqual(r.slides[0].linked_notes, [{ kind: 'pin note', source: 'Lemma 2.1', text: 'key step' }]);
  assert.equal(live[0].slides[0].boxes, undefined, 'reading lays out a copy only');

  // refused: box 2 is linked, so the title must not change either
  assert.throws(() => tools.edit_slide.run({ deck: 'Pins', slide: 2, title: 'New', box: 2, text: 'x' }), /linked/);
  assert.equal(live[0].slides[1].title, '');
  assert.equal(live[0].slides[1].boxes.length, 2);
  assert.equal(saved, null);

  // a title added to a slide without one does not shift the box being edited
  tools.edit_slide.run({ deck: 'Pins', slide: 2, title: 'Heading', box: 1, text: 'Revised body' });
  const s = saved.slides[1];
  assert.equal(s.boxes.find((b) => b.kind === 'title').text, 'Heading');
  assert.equal(s.boxes.find((b) => b.id === 'x').text, 'Revised body');
});
