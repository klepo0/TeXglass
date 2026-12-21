'use strict';
// The shared source editor (src/editor.js): snippet tab stops used in more
// than one place stay in step, and edits around them don't get mixed up.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

let chromium;
try { ({ chromium } = require('playwright')); } catch (e) { /* optional */ }
const EDITOR = fs.readFileSync(path.join(__dirname, '..', 'src', 'editor.js'), 'utf8');

/** A page with one textarea; typing \zz offers `body` as a snippet. */
async function editorPage(browser) {
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  await page.setContent('<!doctype html><textarea id="t" style="width:600px;height:200px"></textarea>');
  await page.addScriptTag({ content: EDITOR });
  await page.evaluate(() => {
    window.snippet = '';
    window.TeXglassEditor.attach(document.getElementById('t'), {
      extra: (value, pos) => (/\\zz$/.test(value.slice(0, pos)) ? { from: pos - 3, list: [{ name: 'zzsnip', label: 'zzsnip', body: window.snippet }] } : null),
    });
  });
  const ta = page.locator('#t');
  const insert = async (body) => {
    await page.evaluate((b) => { window.snippet = b; }, body);
    await ta.evaluate((t) => { t.value = ''; t.focus(); });
    await page.keyboard.type('\\zz');
    const item = page.locator('.completion:not([hidden]) li', { hasText: 'zzsnip' });
    await item.waitFor();
    await item.dispatchEvent('mousedown');
  };
  const closeList = async () => {
    await page.waitForTimeout(30);
    if (await page.locator('.completion:not([hidden])').count()) await page.keyboard.press('Escape');
  };
  return { page, ta, insert, closeList };
}

test('snippet stops used twice stay in step, and only for edits inside the stop', { skip: !chromium && 'Playwright is not installed' }, async () => {
  const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
  try {
    const { page, ta, insert, closeList } = await editorPage(browser);

    await insert('\\begin{$1}\n\t$0\n\\end{$1}');
    await page.keyboard.type('equation');
    await closeList();
    assert.equal(await ta.inputValue(), '\\begin{equation}\n  \n\\end{equation}');

    // typing just before the stop is not typing in it
    await insert('\\begin{$1}\n\t$0\n\\end{$1}');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.type('x');
    await closeList();
    assert.equal(await ta.inputValue(), '\\beginx{}\n  \n\\end{}');

    // $0 right before a place of $1 stays before it
    await insert('$1 = $0$1');
    await page.keyboard.type('x');
    await closeList();
    assert.equal(await ta.inputValue(), 'x = x');
    await page.keyboard.press('Tab');
    await page.keyboard.type('y');
    assert.equal(await ta.inputValue(), 'x = yx');

    // a math delimiter typed over the stop's text reaches its other place
    await insert('${1:x} = $1$0');
    assert.equal(await ta.inputValue(), 'x = x');
    await page.keyboard.type('$');
    await closeList();
    assert.equal(await ta.inputValue(), '$x$ = $x$');
    await page.keyboard.type('z');
    await closeList();
    assert.equal(await ta.inputValue(), '$z$ = $z$');

    // and one typed around text just outside the stop ends the snippet
    await insert('A${1:x} = $1$0');
    assert.equal(await ta.inputValue(), 'Ax = x');
    await ta.evaluate((t) => t.setSelectionRange(0, 1));
    await page.keyboard.type('$');
    await closeList();
    assert.equal(await ta.inputValue(), '$A$x = x');
  } finally {
    await browser.close();
  }
});
