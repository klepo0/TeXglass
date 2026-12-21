'use strict';
// Settings (src/features.js): the list of reading aids, how they are kept, and
// which ones work through another.
const test = require('node:test');
const assert = require('node:assert/strict');
const Features = require('../src/features.js');

function memory(init) {
  const m = new Map(Object.entries(init || {}));
  return { get: (k) => (m.has(k) ? m.get(k) : null), set: (k, v) => m.set(k, v), map: m };
}

test('everything but the handwritten look (and own handwriting) and AI apps on this computer is on by default', () => {
  const prefs = Features.read(memory());
  for (const f of Features.LIST) assert.equal(prefs[f.id], !['handwriting', 'handFont', 'aiApps'].includes(f.id), f.id);
});

test('earlier choices under the old keys carry over', () => {
  const prefs = Features.read(memory({
    'texglass:notationHover': 'off',
    'texglass:study': '0',
    'texglass:progress': '0',
    'texglass:look': 'notes',
  }));
  assert.equal(prefs.notationHover, false);
  assert.equal(prefs.notes, false);
  assert.equal(prefs.progress, false);
  assert.equal(prefs.handwriting, true);
});

test('write keeps the old keys and texglass:feature-<id> for the new ones', () => {
  const store = memory();
  Features.write(store, 'notationHover', false);
  Features.write(store, 'citeLookup', false);
  Features.write(store, 'handwriting', true);
  assert.equal(store.get('texglass:notationHover'), 'off');
  assert.equal(store.get('texglass:feature-citeLookup'), '0');
  assert.equal(store.get('texglass:look'), 'notes');
  const prefs = Features.read(store);
  assert.equal(prefs.citeLookup, false);
  assert.equal(prefs.handwriting, true);
});

test('a feature is off while one it works through is off', () => {
  const prefs = Features.read(memory({ 'texglass:feature-citePreviews': '0' }));
  assert.equal(prefs.citedResults, true);
  assert.equal(Features.on(prefs, 'citeLookup'), false);
  assert.equal(Features.on(prefs, 'citedResults'), false);
  assert.equal(Features.on(Object.assign({}, prefs, { citePreviews: true }), 'citedResults'), true);
  assert.equal(Features.on({}, 'hypotheses'), true);
  assert.equal(Features.on({}, 'handwriting'), false);
});

test('every feature but the web-only ones has a VS Code setting', () => {
  const pkg = require('../vscode/package.json');
  const props = pkg.contributes.configuration.properties || Object.assign({}, ...[].concat(pkg.contributes.configuration).map((c) => c.properties));
  assert.deepEqual(Features.LIST.filter((f) => f.web).map((f) => f.id), ['assistant', 'handFont', 'pins', 'authorTools', 'aiApps']);
  for (const f of Features.LIST) {
    if (f.web) {
      assert.equal(f.vscode, undefined, f.id);
      continue;
    }
    assert.ok(f.vscode, f.id);
    assert.ok(props['texglass.' + f.vscode], 'texglass.' + f.vscode);
  }
});

test('the parts handed to insight and the side panel', () => {
  const prefs = { dependencyMap: false, notationIndex: true, usesButtons: false, proseDefinitions: true };
  assert.deepEqual(Features.insightParts(prefs), { map: false, notation: true, uses: false, words: true });
  assert.deepEqual(Features.sideTabs(prefs), { deps: false, notation: true });
});

test('every feature sits in one of the three sections, Advanced last and folded', () => {
  assert.deepEqual(Features.SECTIONS.map((x) => x.id), ['reading', 'notes', 'advanced']);
  const ids = new Set(Features.SECTIONS.map((x) => x.id));
  for (const f of Features.LIST) assert.ok(ids.has(f.section), f.id);
  assert.equal(Features.SECTIONS[2].folded, true);
});

test('presets: Reader keeps the screen calm, Student and Author add their tools', () => {
  const reader = Features.presetValues('reader');
  for (const id of ['notationIndex', 'dependencyMap', 'usesButtons', 'pins', 'assistant', 'authorTools', 'progress', 'proofSteps']) assert.equal(reader[id], false, id);
  for (const id of ['refPreviews', 'footnotePreviews', 'citePreviews', 'notationHover', 'notes']) assert.equal(reader[id], true, id);
  const student = Features.presetValues('student');
  assert.equal(student.dependencyMap, true);
  assert.equal(student.progress, true);
  assert.equal(student.proofSteps, true);
  assert.equal(student.authorTools, false);
  const author = Features.presetValues('author');
  assert.equal(author.authorTools, true);
  assert.equal(author.progress, false);
  assert.ok(Object.values(Features.presetValues('everything')).every(Boolean));
  // the look and AI apps on this computer are never part of a preset
  for (const p of Features.PRESETS) {
    assert.equal('handwriting' in Features.presetValues(p.id), false);
    assert.equal('aiApps' in Features.presetValues(p.id), false);
    assert.equal('handFont' in Features.presetValues(p.id), false);
  }
  assert.equal(Features.presetValues('nope'), null);
});

test('read with a base preset: unchanged switches follow it, changed ones stay', () => {
  const prefs = Features.read(memory({ 'texglass:feature-dependencyMap': '1' }), 'reader');
  assert.equal(prefs.dependencyMap, true);
  assert.equal(prefs.notationIndex, false);
  assert.equal(prefs.pins, false);
  assert.equal(prefs.refPreviews, true);
  assert.equal(prefs.handwriting, false);
  assert.equal(Features.presetOf(Features.read(memory(), 'reader')), 'reader');
  assert.equal(Features.presetOf(Features.read(memory())), 'everything');
  assert.equal(Features.presetOf(prefs), null);
  assert.equal(Features.presetOf(Object.assign({}, Features.read(memory(), 'reader'), Features.presetValues('author'))), 'author');
});
