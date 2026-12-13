'use strict';
// Ctrl+click in the Overleaf panel moves the editor's cursor; overleaf-page.js
// then lights up that line of Overleaf's editor for a moment. The editor here
// is a stand-in with the parts of CodeMirror's EditorView the script uses.
// In a real browser; skipped where Playwright and a browser are not installed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

let chromium = null;
try { ({ chromium } = require('playwright')); } catch (e) { /* not installed */ }

const SCRIPT = fs.readFileSync(path.join(__dirname, '../browser/src/overleaf-page.js'), 'utf8');
const LINE = 20; // px per line; each line holds 10 characters

const PAGE = `<!doctype html><body style="margin:0">
<div class="cm-editor" style="width:500px;height:200px">
  <div class="cm-scroller" style="position:relative;overflow:auto;height:200px">
    <div class="cm-content" style="height:${100 * LINE}px"></div>
  </div>
</div>
<iframe id="texglass-overleaf-frame" data-open="1" srcdoc="<p>panel</p>" style="width:10px;height:10px"></iframe>
<script>
  const scroller = document.querySelector('.cm-scroller');
  const content = document.querySelector('.cm-content');
  window.dispatched = [];
  const view = {
    state: { doc: { length: 1000, toString: () => 'x'.repeat(1000) } },
    dom: document.querySelector('.cm-editor'),
    scrollDOM: scroller,
    get documentTop() { return content.getBoundingClientRect().top; },
    lineBlockAt: (pos) => ({ from: pos - pos % 10, top: Math.floor(pos / 10) * ${LINE}, height: ${LINE} }),
    lineBlockAtHeight: (h) => ({ from: Math.floor(h / ${LINE}) * 10 }),
    dispatch(tr) {
      dispatched.push(tr);
      scroller.scrollTop = Math.floor(tr.selection.anchor / 10) * ${LINE} - 90;
    },
    focus() {},
  };
  content.cmTile = { root: { view } };
</script></body>`;

const jump = (page, at) => page.evaluate((a) => {
  document.getElementById('texglass-overleaf-frame').contentWindow
    .eval(`parent.postMessage({ texglass: 'texglass-overleaf', type: 'jump', at: ${a} }, '*')`);
}, at);

test('a jump from the preview lights up the line where the cursor lands, then fades', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 400 } });
    await page.setContent(PAGE);
    await page.addScriptTag({ content: SCRIPT });
    await jump(page, 503); // line 50
    await page.waitForFunction(() => document.querySelector('.cm-scroller > .texglass-line-flash'));
    const band = await page.evaluate(() => {
      const b = document.querySelector('.texglass-line-flash');
      const s = document.querySelector('.cm-scroller');
      return { top: b.offsetTop, height: b.offsetHeight, within: b.getBoundingClientRect().top - s.getBoundingClientRect().top };
    });
    assert.equal(band.top, 50 * LINE, 'on line 50 of the document');
    assert.equal(band.height, LINE);
    assert.equal(band.within, 90, 'where the editor shows that line');
    assert.equal(await page.evaluate(() => dispatched[0].selection.anchor), 503, 'the cursor moved there');

    // A second jump replaces the first band.
    await jump(page, 207);
    await page.waitForFunction(() => {
      const b = document.querySelectorAll('.texglass-line-flash');
      return b.length === 1 && b[0].offsetTop === 20 * 20;
    });
    // It fades away by itself.
    await page.waitForFunction(() => !document.querySelector('.texglass-line-flash'), null, { timeout: 3000 });
  } finally {
    await browser.close();
  }
});
