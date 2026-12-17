'use strict';
// Settings and the last paper kept per kind of screen (src/screenprefs.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const SP = require('../src/screenprefs.js');

function memory(init, quota) {
  const m = new Map(Object.entries(init || {}));
  const size = () => [...m].reduce((n, [k, v]) => n + k.length + v.length, 0);
  return {
    m,
    get: (k) => (m.has(k) ? m.get(k) : null),
    set: (k, v) => {
      if (v === null || v === undefined) { m.delete(k); return true; }
      const was = m.get(k);
      m.set(k, String(v));
      if (quota && size() > quota) { if (was === undefined) m.delete(k); else m.set(k, was); return false; }
      return true;
    },
    remove: (k) => m.delete(k),
    keys: () => [...m.keys()],
  };
}
function screen(width, height, touch) {
  return { screen: { width, height }, matchMedia: () => ({ matches: !!touch }) };
}
const LAPTOP = screen(1440, 900);
const MONITOR = screen(2560, 1440);
const PHONE = screen(390, 844, true);
const TABLET = screen(1180, 820, true);

test('kinds of screen', () => {
  assert.equal(SP.kind(LAPTOP), 'laptop');
  assert.equal(SP.kind(MONITOR), 'desktop');
  assert.equal(SP.kind(PHONE), 'phone');
  assert.equal(SP.kind(screen(844, 390, true)), 'phone', 'either way up');
  assert.equal(SP.kind(TABLET), 'tablet');
  assert.equal(SP.kind(screen(1920, 1080)), 'desktop');
  assert.equal(SP.kind(screen(1366, 768)), 'laptop');
  assert.equal(SP.kind({}), 'desktop');
});

test('which keys are per screen', () => {
  for (const k of ['texglass:last', 'texglass:zoom', 'texglass:theme', 'texglass:feature-citeLookup', 'texglass:notationHover']) {
    assert.ok(SP.perScreen(k), k);
  }
  for (const k of ['texglass:notes:arxiv:1', 'texglass:gist-token', 'texglass:library', 'texglass:folds']) {
    assert.ok(!SP.perScreen(k), k);
  }
});

test('first visit keeps settings kept before, and owns them', () => {
  const raw = memory({ 'texglass:zoom': '1.2', 'texglass:last': 'old paper' });
  assert.equal(SP.claim(raw, raw.keys(), LAPTOP), true);
  const store = SP.wrap(raw, LAPTOP);
  assert.equal(store.get('texglass:zoom'), '1.2');
  assert.equal(store.get('texglass:last'), 'old paper');
  assert.equal(raw.get(SP.OWNER), 'laptop');
});

test('each kind of screen keeps its own settings and last paper', () => {
  const raw = memory();
  SP.claim(raw, raw.keys(), LAPTOP);
  let store = SP.wrap(raw, LAPTOP);
  store.set('texglass:zoom', '1');
  store.set('texglass:last', 'laptop paper');
  store.set('texglass:feature-citeLookup', '0');
  store.set('texglass:gist-token', 'shared');

  // opened on the big monitor: starts from what the laptop used
  SP.claim(raw, raw.keys(), MONITOR);
  store = SP.wrap(raw, MONITOR);
  assert.equal(store.get('texglass:zoom'), '1');
  assert.equal(store.get('texglass:last'), 'laptop paper');
  store.set('texglass:zoom', '1.5');
  store.set('texglass:last', 'monitor paper');
  store.set('texglass:feature-citeLookup', '1');

  // back on the laptop
  SP.claim(raw, raw.keys(), LAPTOP);
  store = SP.wrap(raw, LAPTOP);
  assert.equal(store.get('texglass:zoom'), '1');
  assert.equal(store.get('texglass:last'), 'laptop paper');
  assert.equal(store.get('texglass:feature-citeLookup'), '0');
  assert.equal(store.get('texglass:gist-token'), 'shared', 'other keys are kept once');
  // one copy of each paper's text: the laptop's under the usual name, the monitor's aside
  assert.equal(raw.get('texglass:last'), 'laptop paper');
  assert.equal(raw.get('texglass:last@desktop'), 'monitor paper');
  assert.equal(raw.get('texglass:last@laptop'), null);

  // and the monitor again
  SP.claim(raw, raw.keys(), MONITOR);
  store = SP.wrap(raw, MONITOR);
  assert.equal(store.get('texglass:zoom'), '1.5');
  assert.equal(store.get('texglass:last'), 'monitor paper');
  assert.equal(store.get('texglass:feature-citeLookup'), '1');
});

test('a setting removed on one screen is not brought back from another', () => {
  const raw = memory();
  SP.claim(raw, [], PHONE);
  SP.wrap(raw, PHONE).set('texglass:text-width', 'full');
  SP.claim(raw, raw.keys(), TABLET);
  const tablet = SP.wrap(raw, TABLET);
  tablet.remove('texglass:text-width');
  SP.claim(raw, raw.keys(), PHONE);
  assert.equal(SP.wrap(raw, PHONE).get('texglass:text-width'), 'full');
  SP.claim(raw, raw.keys(), TABLET);
  assert.equal(SP.wrap(raw, TABLET).get('texglass:text-width'), null);
});

test('a tab left open on another kind of screen keeps to its own copies', () => {
  const raw = memory();
  SP.claim(raw, [], LAPTOP);
  const laptop = SP.wrap(raw, LAPTOP);
  laptop.set('texglass:zoom', '1');
  SP.claim(raw, raw.keys(), MONITOR); // a window opened on the monitor
  const monitor = SP.wrap(raw, MONITOR);
  monitor.set('texglass:zoom', '2');
  laptop.set('texglass:zoom', '0.9'); // the laptop's tab, still open
  assert.equal(laptop.get('texglass:zoom'), '0.9');
  assert.equal(monitor.get('texglass:zoom'), '2');
  // storage events: each tab hears only its own screen's settings
  assert.equal(SP.eventKey('texglass:zoom@laptop', raw, LAPTOP), 'texglass:zoom');
  assert.equal(SP.eventKey('texglass:zoom', raw, LAPTOP), null);
  assert.equal(SP.eventKey('texglass:zoom', raw, MONITOR), 'texglass:zoom');
  assert.equal(SP.eventKey('texglass:zoom@laptop', raw, MONITOR), null);
  assert.equal(SP.eventKey('texglass:library', raw, LAPTOP), 'texglass:library');
  assert.equal(SP.eventKey(null, raw, LAPTOP), null);
});

test('switching back and forth keeps every screen\'s values and adds no keys', () => {
  const raw = memory();
  SP.claim(raw, [], LAPTOP);
  SP.wrap(raw, LAPTOP).set('texglass:feature-citeLookup', '0');
  SP.claim(raw, raw.keys(), MONITOR);
  SP.wrap(raw, MONITOR).set('texglass:feature-citeLookup', '1');
  let count = 0;
  for (let i = 0; i < 4; i++) {
    for (const [win, want] of [[LAPTOP, '0'], [MONITOR, '1']]) {
      SP.claim(raw, raw.keys(), win);
      assert.equal(SP.wrap(raw, win).get('texglass:feature-citeLookup'), want);
    }
    if (i === 0) count = raw.keys().length;
    else assert.equal(raw.keys().length, count);
  }
  assert.ok(!raw.keys().some((k) => /@\w+@/.test(k)), raw.keys().join(' '));
});

test('a full store leaves both papers as they were', () => {
  const big = 'x'.repeat(4000);
  const raw = memory({}, 7000);
  SP.claim(raw, [], LAPTOP);
  SP.wrap(raw, LAPTOP).set('texglass:last', 'small paper');
  SP.claim(raw, raw.keys(), MONITOR);
  SP.wrap(raw, MONITOR).set('texglass:last', big); // now the monitor owns the usual name
  // back on the laptop: putting the big paper aside needs room for a second copy, which is not there
  assert.equal(SP.claim(raw, raw.keys(), LAPTOP), false);
  const laptop = SP.wrap(raw, LAPTOP);
  assert.equal(laptop.get('texglass:last'), 'small paper');
  assert.equal(SP.wrap(raw, MONITOR).get('texglass:last'), big);
  laptop.set('texglass:last', 'small paper, edited');
  assert.equal(SP.wrap(raw, MONITOR).get('texglass:last'), big);
  assert.equal(laptop.get('texglass:last'), 'small paper, edited');
});

test('a window keeps the kind of screen it opened on', () => {
  const raw = memory();
  const win = { screen: { width: 1440, height: 900 }, matchMedia: () => ({ matches: false }) };
  SP.claim(raw, [], LAPTOP);
  SP.wrap(raw, LAPTOP).set('texglass:last', 'laptop paper');
  SP.claim(raw, raw.keys(), MONITOR);
  SP.wrap(raw, MONITOR).set('texglass:last', 'monitor paper');
  const store = SP.wrap(raw, win); // opened on the laptop screen (a tab left there)
  assert.equal(store.kind, 'laptop');
  win.screen = { width: 2560, height: 1440 }; // then dragged to the monitor
  store.set('texglass:last', 'laptop paper, edited');
  assert.equal(SP.wrap(raw, MONITOR).get('texglass:last'), 'monitor paper');
  assert.equal(store.get('texglass:last'), 'laptop paper, edited');
  assert.equal(SP.eventKey('texglass:last@laptop', raw, store.kind), 'texglass:last');
});

test('a switch left at its default stays at its default on that screen', () => {
  const known = ['texglass:feature-citeLookup'];
  const raw = memory();
  SP.claim(raw, [], LAPTOP, known); // never touched the switch: default
  SP.claim(raw, raw.keys(), MONITOR, known);
  SP.wrap(raw, MONITOR).set('texglass:feature-citeLookup', '0');
  // a laptop tab still open reads its default
  assert.equal(SP.wrap(raw, LAPTOP).get('texglass:feature-citeLookup'), null);
  SP.claim(raw, raw.keys(), LAPTOP, known);
  assert.equal(SP.wrap(raw, LAPTOP).get('texglass:feature-citeLookup'), null);
  SP.claim(raw, raw.keys(), MONITOR, known);
  assert.equal(SP.wrap(raw, MONITOR).get('texglass:feature-citeLookup'), '0');
});
