'use strict';
// The Claude plugin (plugins/texglass) that runs `texglass mcp` for Claude Code
// and Cowork, and the marketplace file that lists it. These checks follow the
// Claude directory's plugin rules that can be checked offline: the npx package
// pinned to an exact version (this package's own, kept in step by
// plugins/sync-version.js in the Release workflow), a README of 40+ words that
// names every tool, a license, and only text files and complete images.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { toolList } = require('../src/mcp-cli.js');

const root = path.join(__dirname, '..');
const dir = path.join(root, 'plugins', 'texglass');
const json = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const pkg = json(path.join(root, 'package.json'));
const manifest = json(path.join(dir, '.claude-plugin', 'plugin.json'));
const mcp = json(path.join(dir, '.mcp.json'));
const readme = fs.readFileSync(path.join(dir, 'README.md'), 'utf8');

test('plugin.json names the plugin and its listing details', () => {
  assert.match(manifest.name, /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/);
  assert.strictEqual(manifest.name, 'texglass');
  for (const k of ['displayName', 'description', 'version', 'license', 'homepage', 'repository']) assert.ok(manifest[k], `plugin.json: ${k}`);
  assert.ok(manifest.author && manifest.author.name, 'plugin.json: author.name');
  assert.strictEqual(manifest.license, pkg.license);
  for (const k of ['homepage', 'documentationUrl', 'supportUrl', 'privacyPolicyUrl']) assert.match(manifest[k], /^https:\/\//, k);
  assert.ok(fs.existsSync(path.join(dir, manifest.icon)), `icon ${manifest.icon} is in the plugin`);
});

test('the MCP server runs this release of texglass, pinned exactly', () => {
  const s = mcp.mcpServers.texglass;
  assert.strictEqual(s.command, 'npx');
  assert.deepStrictEqual(s.args, ['-y', `texglass@${pkg.version}`, 'mcp'],
    'run `node plugins/sync-version.js` (the Release workflow does it)');
  assert.strictEqual(manifest.version, pkg.version);
});

test('the plugin README is long enough and names every MCP tool', () => {
  const words = readme.replace(/```[\s\S]*?```/g, '').split(/\s+/).filter((w) => /\w/.test(w));
  assert.ok(words.length >= 40, 'the directory needs a README of at least 40 words');
  for (const t of toolList()) {
    assert.ok(readme.includes('`' + t.name + '`'), `plugins/texglass/README.md: add \`${t.name}\` to the Tools list`);
  }
  assert.match(readme, /127\.0\.0\.1/, 'the README says where data goes');
});

test('the plugin folder holds only text files and images, no system files', () => {
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(d, e.name);
    assert.ok(!e.isSymbolicLink(), `${p} is a symbolic link`);
    return e.isDirectory() ? walk(p) : [p];
  });
  for (const f of walk(dir)) {
    const name = path.basename(f);
    assert.ok(!['.DS_Store', 'Thumbs.db', 'desktop.ini', '.npmrc'].includes(name), `${f} must not be in the plugin`);
    assert.match(name, /\.(json|md|png)$/, `${f}: the directory holds other files for review`);
    assert.ok(fs.statSync(f).size < 256 * 1024, `${f} is over 256 KiB`);
  }
});

test('the marketplace lists the plugin from its folder', () => {
  const m = json(path.join(root, '.claude-plugin', 'marketplace.json'));
  const entry = m.plugins.find((p) => p.name === manifest.name);
  assert.ok(entry, 'marketplace.json lists texglass');
  assert.strictEqual(path.resolve(root, entry.source), dir);
});
