'use strict';
// docs/CODE-MAP.md says where each part of TeXglass lives. This test keeps it
// and the files it describes easy to find your way in: every source file is
// listed there, and long files stay split into named sections.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.join(__dirname, '..');
const map = fs.readFileSync(path.join(root, 'docs/CODE-MAP.md'), 'utf8');

// Folders that hold no source of ours: dependencies, copies, builds, tests.
const SKIP_DIRS = new Set(['node_modules', 'vendor', 'dist', 'test']);
const SKIP_PATHS = new Set(['vscode/shared']); // copied from src/ by copy-shared
const skipped = (rel) => {
  const parts = rel.split('/');
  return parts.slice(0, -1).some((d, i) => SKIP_DIRS.has(d) || d.startsWith('.') || SKIP_PATHS.has(parts.slice(0, i + 1).join('/')));
};

/**
 * Every .js file of ours (relative paths): the ones git tracks, so caches and
 * builds left in the working tree (vscode/.vscode-test-web, …) never count.
 * Without git, the folders are walked, skipping hidden ones.
 */
function sources() {
  try {
    const out = execFileSync('git', ['ls-files', '-z', '--', '*.js'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return out.split('\0').filter((f) => f && !skipped(f) && fs.existsSync(path.join(root, f)));
  } catch (e) {
    const walk = (dir) => fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((e) => {
      const rel = dir ? `${dir}/${e.name}` : e.name;
      if (e.isDirectory()) return skipped(rel + '/x') ? [] : walk(rel);
      return e.name.endsWith('.js') ? [rel] : [];
    });
    return walk('');
  }
}

const SOURCES = sources();

test('every source file is in docs/CODE-MAP.md', () => {
  const missing = SOURCES.filter((f) => !map.includes('`' + f + '`'));
  assert.deepStrictEqual(missing, [], 'add a line for each of these to docs/CODE-MAP.md');
});

test('every file docs/CODE-MAP.md names exists', () => {
  const named = [...map.matchAll(/`((?:[\w-]+\/)*[\w.-]+\.js)`/g)].map((m) => m[1]);
  const gone = named.filter((f) => !fs.existsSync(path.join(root, f)));
  assert.deepStrictEqual(gone, [], 'docs/CODE-MAP.md names files that are not there');
});

// A section starts at a comment line "// --- name ---" or a banner of dashes.
const SECTION = /^\s*\/\/ -{3}/;
const LONG_FILE = 1000;
const MAX_STRETCH = 600;

test(`files over ${LONG_FILE} lines have a section line at least every ${MAX_STRETCH} lines`, () => {
  const problems = [];
  for (const f of SOURCES) {
    const lines = fs.readFileSync(path.join(root, f), 'utf8').split('\n');
    if (lines.length <= LONG_FILE) continue;
    let last = 0;
    const check = (i) => {
      if (i - last > MAX_STRETCH) problems.push(`${f}: lines ${last + 1}–${i} (${i - last} lines) have no "// --- name ---" line`);
      last = i;
    };
    lines.forEach((l, i) => { if (SECTION.test(l)) check(i); });
    check(lines.length);
  }
  assert.deepStrictEqual(problems, [], 'open a section with a "// --- name ---" comment (see docs/CODE-MAP.md)');
});
