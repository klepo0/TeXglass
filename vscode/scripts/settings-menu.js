#!/usr/bin/env node
/* Write the … menu's settings submenus (settings-menu.js) into package.json:
 * node scripts/settings-menu.js. test/settings-menu.test.js checks they match. */
'use strict';
const fs = require('fs');
const path = require('path');
const { contributions, PREFIX } = require('../settings-menu.js');

const file = path.join(__dirname, '..', 'package.json');
const pkg = JSON.parse(fs.readFileSync(file, 'utf8'));
const c = pkg.contributes;
const ours = (id) => id && (id.startsWith(PREFIX) || id === 'texglass.openAllSettings');
const subs = (id) => id && id.startsWith('texglass.menu.');
const k = contributions();

c.commands = c.commands.filter((x) => !ours(x.command)).concat(k.commands);
c.submenus = (c.submenus || []).filter((x) => !subs(x.id)).concat(k.submenus);
const menus = c.menus;
for (const id of Object.keys(menus)) if (subs(id)) delete menus[id];
menus['editor/title'] = menus['editor/title'].filter((x) => !subs(x.submenu)).concat(k.editorTitle);
menus.commandPalette = menus.commandPalette.filter((x) => !ours(x.command)).concat(k.palette);
Object.assign(menus, k.inSubmenus);
fs.writeFileSync(file, JSON.stringify(pkg, null, 2) + '\n');
console.log(`${k.commands.length} commands in ${k.submenus.length} submenus`);
