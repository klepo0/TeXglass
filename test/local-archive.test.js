'use strict';
// Opening a .zip, .tar or .tar.gz of a document's folder (src/local.js unpack),
// and in the viewer through the Open dialog. Archives are made with the zip and
// tar commands; the browser part is skipped without Playwright.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { execFileSync } = require('child_process');
const Local = require('../src/local.js');

let chromium = null;
try { ({ chromium } = require('playwright')); } catch (e) { /* not installed */ }

const has = (cmd) => { try { execFileSync(cmd, ['--version'], { stdio: 'ignore' }); return true; } catch (e) { return false; } };

const MAIN = String.raw`\documentclass{article}
\begin{document}
\section{Packed up}
\input{sections/body}
\end{document}
`;

/** A folder with a main file, an \input file and junk, and archives of it: { dir, zip, tgz, tar }. */
function makeArchives() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-archive-'));
  const src = path.join(tmp, 'paper');
  fs.mkdirSync(path.join(src, 'sections'), { recursive: true });
  fs.mkdirSync(path.join(src, 'node_modules'), { recursive: true });
  fs.writeFileSync(path.join(src, 'main.tex'), MAIN);
  fs.writeFileSync(path.join(src, 'sections', 'body.tex'), 'Body text from an included file, $x^2$.\n');
  fs.writeFileSync(path.join(src, 'notes.txt'), 'not LaTeX');
  fs.writeFileSync(path.join(src, 'node_modules', 'x.tex'), 'skipped');
  const out = { dir: tmp };
  if (has('zip')) {
    out.zip = path.join(tmp, 'paper.zip');
    execFileSync('zip', ['-qr', out.zip, 'paper'], { cwd: tmp });
  }
  if (has('tar')) {
    out.tar = path.join(tmp, 'paper.tar');
    execFileSync('tar', ['--format=ustar', '-cf', out.tar, 'paper'], { cwd: tmp });
    out.tgz = path.join(tmp, 'paper.tar.gz');
    fs.writeFileSync(out.tgz, zlib.gzipSync(fs.readFileSync(out.tar)));
  }
  return out;
}

const made = makeArchives();
test.after(() => fs.rmSync(made.dir, { recursive: true, force: true }));

test('isArchive knows the archive names', () => {
  for (const n of ['a.zip', 'a.tar', 'a.tar.gz', 'a.tgz', 'main.tex.gz', 'A.ZIP']) assert.equal(Local.isArchive(n), true, n);
  for (const n of ['a.tex', 'a.pdf', 'zip', 'a.gzip']) assert.equal(Local.isArchive(n), false, n);
});

for (const kind of ['zip', 'tar', 'tgz']) {
  test(`unpack a .${kind} into the LaTeX files of the folder`, { skip: !made[kind] && `no ${kind} command` }, async () => {
    const raw = await Local.unpack(new Uint8Array(fs.readFileSync(made[kind])), path.basename(made[kind]));
    assert.deepEqual(Object.keys(raw).sort(), ['paper/main.tex', 'paper/sections/body.tex']);
    const doc = Local.fromFolder(raw);
    assert.equal(doc.main, 'main.tex');
    assert.match(doc.source, /Body text from an included file/);
  });
}

test('a single gzipped .tex file (as arXiv serves some papers) unpacks to that file', async () => {
  const raw = await Local.unpack(new Uint8Array(zlib.gzipSync(MAIN)), '2401.00001.gz');
  assert.deepEqual(Object.keys(raw), ['2401.00001.tex']);
  const raw2 = await Local.unpack(new Uint8Array(zlib.gzipSync(MAIN)), 'paper.tex.gz');
  assert.deepEqual(Object.keys(raw2), ['paper.tex']);
});

test('a stored (uncompressed) zip entry and a deflated one both read', { skip: !has('zip') && 'no zip command' }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-zip0-'));
  try {
    fs.writeFileSync(path.join(tmp, 'main.tex'), MAIN);
    execFileSync('zip', ['-q0', 'stored.zip', 'main.tex'], { cwd: tmp });
    const raw = await Local.unpack(new Uint8Array(fs.readFileSync(path.join(tmp, 'stored.zip'))), 'stored.zip');
    assert.equal(new TextDecoder().decode(raw['main.tex']), MAIN);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('unpacking stops at the folder size limit, counting the unpacked bytes', async (t) => {
  const saved = Local.LIMITS.bytes;
  Local.LIMITS.bytes = 1024 * 1024;
  t.after(() => { Local.LIMITS.bytes = saved; });
  // 8 MB of one letter gzips to a few kB, far under the limit before unpacking.
  const big = Buffer.alloc(8 * 1024 * 1024, 'a');
  const gz = zlib.gzipSync(big);
  assert.ok(gz.length < Local.LIMITS.bytes);
  await assert.rejects(Local.unpack(new Uint8Array(gz), 'big.tex.gz'), /unpacks to more than/);
  if (has('zip')) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-bomb-'));
    try {
      fs.writeFileSync(path.join(tmp, 'main.tex'), big);
      execFileSync('zip', ['-q', 'big.zip', 'main.tex'], { cwd: tmp });
      const bytes = new Uint8Array(fs.readFileSync(path.join(tmp, 'big.zip')));
      await assert.rejects(Local.unpack(bytes, 'big.zip'), /unpacks to more than/);
      // A header that understates the unpacked size is caught while inflating, stored or deflated.
      const lie = (b) => {
        const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
        for (let i = 0; i + 46 < b.length; i++) if (view.getUint32(i, true) === 0x02014b50) view.setUint32(i + 24, 10, true);
        return b;
      };
      await assert.rejects(Local.unpack(lie(bytes), 'big.zip'), /not the size its header says/);
      fs.writeFileSync(path.join(tmp, 'small.tex'), MAIN);
      execFileSync('zip', ['-q0', 'stored.zip', 'small.tex'], { cwd: tmp });
      await assert.rejects(Local.unpack(lie(new Uint8Array(fs.readFileSync(path.join(tmp, 'stored.zip')))), 'stored.zip'), /not the size its header says/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
});

test('something that is not an archive says so', async () => {
  await assert.rejects(Local.unpack(new TextEncoder().encode('hello'), 'x.zip'), /not a \.zip, \.tar or \.tar\.gz/);
});

const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json' };

test('the Open dialog opens a .zip and a .tar.gz of a folder', { skip: (!chromium && 'Playwright is not installed') || (!made.zip && 'no zip command') }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
    await page.route('http://texglass.test/**', (route) => {
      const p = new URL(route.request().url()).pathname.replace(/^\//, '') || 'index.html';
      const file = path.join(ROOT, p);
      if (p === 'sw.js' || !fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
      route.fulfill({ body: fs.readFileSync(file), contentType: TYPES[path.extname(p)] || 'application/octet-stream' });
    });
    await page.goto('http://texglass.test/index.html');
    await page.waitForSelector('#preview .section');
    await page.evaluate(() => { delete window.showOpenFilePicker; }); // use the plain file input, as Firefox and Safari do

    await page.click('#open');
    assert.equal(await page.isVisible('#arxiv-local-archive'), true);
    const chooser = page.waitForEvent('filechooser');
    await page.click('#arxiv-local-archive');
    await (await chooser).setFiles(made.zip);
    await page.waitForFunction(() => /Body text from an included file/.test(document.getElementById('preview').textContent));
    assert.match(await page.textContent('#preview'), /Packed up/);
    assert.equal(await page.evaluate(() => document.getElementById('arxiv-dialog').open), false);

    if (made.tgz) {
      await page.evaluate(() => { document.getElementById('preview').textContent = ''; });
      await page.setInputFiles('#file-input', made.tgz); // Ctrl+O takes archives too
      await page.waitForFunction(() => /Body text from an included file/.test(document.getElementById('preview').textContent));
    }
  } finally {
    await browser.close();
  }
});
