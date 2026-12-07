'use strict';
// "Full page" in the Overleaf panel (browser/src/overleaf.js + overleaf-panel.js), on a
// mock Overleaf page laid out like Overleaf's editor: a toolbar, the rail with its file
// tree, and #ide-redesign-editor-and-pdf-panel. Skipped where Playwright is not installed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

let chromium = null;
try { ({ chromium } = require('playwright')); } catch (e) { /* not installed */ }

const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

const MOCK = `<!doctype html><html><head>
<link rel="stylesheet" href="/ext/overleaf.css">
<style>
  html, body { margin: 0; height: 100%; }
  .ide-redesign-main { position: fixed; inset: 0; display: flex; flex-direction: column; }
  .toolbar { height: 40px; flex: none; background: #ddd; }
  .ide-redesign-body { flex: 1; display: flex; min-height: 0; }
  .ide-rail { width: 48px; flex: none; }
  .file-tree { width: 200px; flex: none; }
  .file-tree[hidden] { display: none; }
  #ide-redesign-editor-and-pdf-panel { flex: 1; min-width: 0; }
</style></head><body>
<div class="ide-redesign-main">
  <div class="toolbar"></div>
  <div class="ide-redesign-body">
    <div class="ide-rail"><button id="tree-tab" onclick="document.querySelector('.file-tree').hidden = !document.querySelector('.file-tree').hidden">Files</button></div>
    <div class="file-tree"><ul role="tree"><li role="treeitem">main.tex</li></ul></div>
    <section id="ide-redesign-editor-and-pdf-panel">editor and PDF</section>
  </div>
</div>
<script src="/ext/overleaf.js"></script>
</body></html>`;

/** A stand-in for the extension API: storage in memory, files from browser/src then the root. */
function fakeApi() {
  const saved = {};
  globalThis.__saved = saved;
  globalThis.chrome = {
    runtime: { getURL: (p) => 'https://panel.test/' + p, onMessage: { addListener() {} } },
    storage: {
      local: {
        get: (defaults) => Promise.resolve(Object.assign({}, defaults, saved)),
        set: (o) => { Object.assign(saved, o); return Promise.resolve(); },
      },
    },
  };
}

async function serve(page) {
  const file = (rel) => [path.join(ROOT, 'browser/src', rel), path.join(ROOT, rel)].find((f) => fs.existsSync(f) && fs.statSync(f).isFile());
  await page.route('https://panel.test/**', (route) => {
    const f = file(decodeURIComponent(new URL(route.request().url()).pathname.slice(1)));
    if (!f) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ body: fs.readFileSync(f), contentType: TYPES[path.extname(f)] || 'application/octet-stream' });
  });
  await page.route('https://www.overleaf.com/**', (route) => {
    const p = new URL(route.request().url()).pathname;
    if (p.startsWith('/ext/')) {
      const f = file(p.slice(5));
      return route.fulfill({ body: fs.readFileSync(f), contentType: TYPES[path.extname(f)] });
    }
    return route.fulfill({ body: MOCK, contentType: 'text/html' });
  });
}

test('Full page covers the editor and PDF but not the toolbar or file tree, and goes back', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 1400, height: 700 } });
    await page.addInitScript(fakeApi);
    await serve(page);
    await page.goto('https://www.overleaf.com/project/0123456789abcdef');
    const box = () => page.evaluate(() => {
      const r = document.getElementById('texglass-overleaf-panel').getBoundingClientRect();
      return { left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom) };
    });

    await page.click('#texglass-overleaf-tab');
    const panel = page.frameLocator('#texglass-overleaf-frame');
    const button = panel.locator('#full-page');
    await assert.doesNotReject(button.waitFor());
    const beside = await box();
    assert.equal(beside.top, 0);
    assert.equal(beside.right, 1400);
    assert.ok(beside.left > 700, 'beside the editor, the panel is on the right');
    assert.equal(await button.getAttribute('aria-pressed'), 'false');

    await button.click();
    await page.waitForFunction(() => document.documentElement.classList.contains('texglass-ol-full'));
    await page.waitForTimeout(450);
    assert.deepEqual(await box(), { left: 248, top: 40, right: 1400, bottom: 700 }, 'over the editor and PDF only');
    assert.equal(await button.getAttribute('aria-pressed'), 'true');
    assert.equal(await page.evaluate(() => window.__saved.overleafFull), true, 'remembered');

    // Overleaf's own file tree button still works and the panel follows it.
    await page.click('#tree-tab');
    await page.waitForTimeout(150);
    assert.equal((await box()).left, 48, 'file tree closed: the panel starts right of the rail');
    await page.click('#tree-tab');
    await page.waitForTimeout(150);
    assert.equal((await box()).left, 248, 'file tree open again');

    await button.click();
    await page.waitForFunction(() => !document.documentElement.classList.contains('texglass-ol-full'));
    assert.deepEqual(await box(), beside, 'back beside the editor');
    assert.equal(await button.getAttribute('aria-pressed'), 'false');
    assert.equal(await page.evaluate(() => window.__saved.overleafFull), false);
  } finally {
    await browser.close();
  }
});
