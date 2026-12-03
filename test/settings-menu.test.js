'use strict';
// The VS Code preview's … menu holds the settings in submenus by category
// (vscode/settings-menu.js). package.json must match the table, and every
// texglass.* setting a reader changes must be in it, with every value.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const SM = require('../vscode/settings-menu.js');

const pkg = require('../vscode/package.json').contributes;
const props = Object.assign({}, ...[].concat(pkg.configuration).map((c) => c.properties));
// Typed paths are not menu items; "All TeXglass Settings…" reaches them.
const NOT_IN_MENU = ['texglass.localTex.path'];

test('package.json has the menu that settings-menu.js describes (node vscode/scripts/settings-menu.js)', () => {
  const k = SM.contributions();
  for (const c of k.commands) assert.deepEqual(pkg.commands.find((x) => x.command === c.command), c, c.command);
  for (const s of k.submenus) assert.deepEqual(pkg.submenus.find((x) => x.id === s.id), s, s.id);
  for (const e of k.editorTitle) assert.ok(pkg.menus['editor/title'].some((x) => x.submenu === e.submenu && x.when === e.when), e.submenu);
  for (const [id, list] of Object.entries(k.inSubmenus)) assert.deepEqual(pkg.menus[id], list, id);
  for (const p of k.palette) assert.ok(pkg.menus.commandPalette.some((x) => x.command === p.command && x.when === 'false'), p.command);
});

test('every texglass setting is in the … menu, a choice with all its values', () => {
  const items = SM.items().filter((it) => it.key);
  for (const [name, p] of Object.entries(props)) {
    if (NOT_IN_MENU.includes(name)) continue;
    const key = name.slice('texglass.'.length);
    const mine = items.filter((it) => it.key === key);
    assert.ok(mine.length, `${name} is missing from vscode/settings-menu.js`);
    if (p.type === 'boolean') assert.ok(mine.length === 1 && mine[0].toggle, `${name} is a switch`);
    else assert.deepEqual(mine.map((it) => it.value), p.enum, `${name}: every value, in order`);
  }
  for (const it of items) assert.ok(props['texglass.' + it.key], `texglass.${it.key} is not a setting`);
});

test('the extension registers the menu commands and the submenus are in the guide', () => {
  const src = fs.readFileSync(path.join(__dirname, '../vscode/extension.js'), 'utf8');
  assert.match(src, /SettingsMenu\.register\(/);
  assert.match(src, /registerCommand\('texglass\.openAllSettings'/);
  const guide = fs.readFileSync(path.join(__dirname, '../docs/GUIDE.md'), 'utf8');
  for (const m of SM.MENUS) assert.ok(guide.includes(`**${m.title}**`), `submenu ${m.title} is missing from docs/GUIDE.md`);
});

test('a menu item sets its setting: a choice to its value, a switch to the opposite', () => {
  const calls = [];
  const fake = { commands: { registerCommand: (id, fn) => ({ id, fn }) } };
  const conf = { scrollSync: true };
  const regs = SM.register(fake, (k, v) => calls.push([k, v]), (k) => conf[k]);
  regs.find((r) => r.id === 'texglass.setting.contrast.higher').fn();
  regs.find((r) => r.id === 'texglass.setting.scrollSync').fn();
  assert.deepEqual(calls, [['contrast', 'higher'], ['scrollSync', false]]);
});
