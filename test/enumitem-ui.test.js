'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

let chromium, webkit;
try { ({ chromium, webkit } = require('playwright')); } catch (e) { /* optional */ }

const doc = String.raw`\documentclass{article}
\usepackage{enumitem}
\setlist[enumerate,1]{label=(H\arabic*),ref=H\arabic*}
\begin{document}
See \ref{hyp:outer} and \ref{hyp:nested}.
\begin{enumerate}[start=3]
\item\label{hyp:outer} Outer hypothesis.
\begin{enumerate}[label*=(\alph*)]
\item\label{hyp:nested} Nested hypothesis.
\end{enumerate}
\end{enumerate}
\end{document}`;

for (const [name, browserType] of [['Chromium', chromium], ['WebKit', webkit]]) {
  test(name + ' phone: custom item markers display and a reference jumps to its item', { skip: !browserType }, async (t) => {
    let browser;
    try { browser = await browserType.launch(); }
    catch (e) { t.skip(e.message.split('\n')[0]); return; }
    try {
      const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
      const root = path.resolve(__dirname, '..');
      const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2' };
      await page.route('http://texglass.test/**', (route) => {
        const file = path.join(root, new URL(route.request().url()).pathname);
        if (!fs.existsSync(file) || !fs.statSync(file).isFile() || file.endsWith('/sw.js')) return route.fulfill({ status: 404 });
        return route.fulfill({ body: fs.readFileSync(file), contentType: types[path.extname(file)] || 'application/octet-stream' });
      });
      await page.goto('http://texglass.test/index.html');
      await page.setInputFiles('#file-input', { name: 'list.tex', mimeType: 'text/x-tex', buffer: Buffer.from(doc) });
      const outer = page.locator('#preview a.ref[data-label="hyp:outer"]');
      const nested = page.locator('#preview a.ref[data-label="hyp:nested"]');
      assert.equal(await outer.textContent(), 'H3');
      assert.equal(await nested.textContent(), '(H3)(a)');
      const item = page.locator('#preview').locator(await nested.getAttribute('href'));
      assert.equal(await item.locator(':scope > .item-label').textContent(), '(H3)(a)');
      assert.match(await item.locator(':scope > .item-body').textContent(), /Nested hypothesis/);
      await nested.tap();
      await page.getByRole('button', { name: 'Go there', exact: true }).tap();
      await item.evaluate((el) => {
        if (!el.classList.contains('flash')) throw new Error('Reference did not jump to the nested item');
      });
    } finally {
      await browser.close();
    }
  });
}
