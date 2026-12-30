#!/usr/bin/env node
/*
 * Keeps the Claude plugin (plugins/texglass) on the npm package's version:
 * plugin.json's "version" and the exact texglass@<version> that .mcp.json runs
 * with npx (the Claude directory refuses unpinned npx packages). The Release
 * workflow runs this right after it raises package.json's version; feature PRs
 * never do (see CONTRIBUTING.md). test/claude-plugin.test.js checks they match.
 *
 *   node plugins/sync-version.js
 */
'use strict';
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const plugin = path.join(__dirname, 'texglass');
const version = require(path.join(root, 'package.json')).version;

function edit(file, change) {
  const json = JSON.parse(fs.readFileSync(file, 'utf8'));
  change(json);
  fs.writeFileSync(file, JSON.stringify(json, null, 2) + '\n');
}

edit(path.join(plugin, '.claude-plugin', 'plugin.json'), (j) => { j.version = version; });
edit(path.join(plugin, '.mcp.json'), (j) => {
  const args = j.mcpServers.texglass.args;
  const i = args.findIndex((a) => /^texglass(@|$)/.test(a));
  if (i < 0) throw new Error('.mcp.json: no texglass package in the texglass server args');
  args[i] = `texglass@${version}`;
});
console.log(`Claude plugin set to texglass@${version}`);
