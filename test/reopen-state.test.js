'use strict';
// Opening TeXglass again comes back as it was left (app.js "where the reader left off"):
// a page opened from a link (?arxiv=…&goto=…) reopens at the paper and place last read,
// not at the link's section, and the view on screen (What does this use?) comes back too.
// arXiv is played by a fake. Skipped where Playwright is not installed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

let chromium = null;
try { ({ chromium } = require('playwright')); } catch (e) { /* not installed */ }

const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };

function tar(files) {
  const blocks = [];
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content);
    const h = Buffer.alloc(512);
    h.write(name, 0);
    h.write('0000644\0', 100);
    h.write(data.length.toString(8).padStart(11, '0') + '\0', 124);
    h.write('0', 156);
    h.write('ustar\0' + '00', 257);
    blocks.push(h, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return Buffer.concat(blocks);
}

const filler = (s) => Array.from({ length: 30 }, (_, k) => `Filler ${s} paragraph ${k} with enough words to make the page scroll well past one screen.`).join('\n\n');
const TEX = `\\documentclass{article}\n\\title{Heat bounds again}\n\\begin{document}\n\\maketitle\n\\section{Introduction}\n${filler('a')}\n\\section{Estimates}\n${filler('b')}\n\\section{Main result}\n${filler('c')}\n\\section{Outlook}\n${filler('d')}\n\\end{document}\n`;
const TARBALL = zlib.gzipSync(tar({ 'main.tex': TEX }));

// made-up results: Theorem 2.1 uses Lemma 1.1; Lemma 1.2 stands alone
const OWN = String.raw`\documentclass{article}
\newtheorem{theorem}{Theorem}[section]
\newtheorem{lemma}[theorem]{Lemma}
\begin{document}
\section{Setting}
\begin{lemma}\label{l:one} A bound. \end{lemma}
\begin{lemma}\label{l:two} Unrelated. \end{lemma}
` + filler('e') + String.raw`
\section{Main}
\begin{theorem}\label{t:main} Solutions exist. \end{theorem}
\begin{proof} By Lemma~\ref{l:one}. \end{proof}
` + filler('f') + '\n\\end{document}\n';

async function setup(browser) {
  const ctx = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1200, height: 700 } });
  await ctx.addInitScript((own) => {
    if (!localStorage.getItem('test:seeded')) {
      localStorage.setItem('test:seeded', '1');
      localStorage.setItem('texglass:last', own);
      localStorage.setItem('texglass:last-name', 'mine.tex');
    }
  }, OWN);
  await ctx.route('http://texglass.test/**', (route) => {
    const p = new URL(route.request().url()).pathname.replace(/^\//, '') || 'index.html';
    const file = path.join(ROOT, p);
    if (p === 'sw.js' || !fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
    route.fulfill({ body: fs.readFileSync(file), contentType: TYPES[path.extname(p)] || 'application/octet-stream' });
  });
  const fetched = [];
  await ctx.route('https://arxiv.org/src/**', (route) => {
    fetched.push(route.request().url());
    route.fulfill({ headers: { 'access-control-allow-origin': '*' }, contentType: 'application/gzip', body: TARBALL });
  });
  await ctx.route(/^https?:\/\/(?!texglass\.test|arxiv\.org\/src)/, (route) => route.fulfill({ status: 503, body: '' }));
  return { ctx, fetched };
}

/** The section heading at (or just above) the top of the pane. */
const topSection = (page) => page.evaluate(() => {
  const pane = document.getElementById('preview-pane').getBoundingClientRect().top;
  let last = null;
  for (const h of document.querySelectorAll('#preview h2')) if (h.offsetParent && h.getBoundingClientRect().top <= pane + 30) last = h.textContent;
  return last;
});

async function launch(t) {
  try { return await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return null; }
}

test('a page opened from a link with &goto= reopens where it was last read, from this browser', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  const browser = await launch(t);
  if (!browser) return;
  try {
    const { ctx, fetched } = await setup(browser);
    const page = await ctx.newPage();
    await page.goto('http://texglass.test/index.html?arxiv=2301.00001&goto=§2');
    await page.waitForFunction(() => /Heat bounds again/.test(document.getElementById('preview').textContent));
    await page.waitForTimeout(800);
    const seen = await page.evaluate(() => {
      const h = [...document.querySelectorAll('#preview h2')].find((x) => /Estimates/.test(x.textContent));
      const r = h.getBoundingClientRect();
      return r.top > 0 && r.bottom < innerHeight;
    });
    assert.equal(seen, true, 'the link opens at its section');
    // the address bar now names the paper only
    assert.equal(new URL(page.url()).search, '?arxiv=2301.00001');
    // read on to section 3, then the phone closes the tab and it opens again
    await page.evaluate(() => {
      const pane = document.getElementById('preview-pane');
      pane.dispatchEvent(new WheelEvent('wheel', { deltaY: 100 })); // the reader takes over from the link's jump
      const h = [...document.querySelectorAll('#preview h2')].find((x) => /Main result/.test(x.textContent));
      for (let i = 0; i < 4; i++) pane.scrollTo({ top: pane.scrollTop + h.getBoundingClientRect().top - pane.getBoundingClientRect().top, behavior: 'instant' });
    });
    await page.waitForTimeout(900);
    const before = fetched.length;
    await page.reload();
    await page.waitForFunction(() => /Heat bounds again/.test(document.getElementById('preview').textContent));
    await page.waitForTimeout(900);
    assert.match(await topSection(page) || '', /Main result/, 'back where it was read, not at the link\'s section');
    assert.equal(fetched.length, before, 'from the copy in this browser, without downloading it again');
    assert.equal(new URL(page.url()).search, '?arxiv=2301.00001');

    // a link to another paper's section still opens there
    await page.goto('http://texglass.test/index.html?tour');
    await page.waitForFunction(() => document.getElementById('preview').textContent.length > 200);
    assert.equal(new URL(page.url()).search, '', '?tour is done with once the tour is open');
    await ctx.close();
  } finally {
    await browser.close();
  }
});

test('What does this use? is still on after the page opens again', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  const browser = await launch(t);
  if (!browser) return;
  try {
    const { ctx } = await setup(browser);
    const page = await ctx.newPage();
    await page.goto('http://texglass.test/index.html');
    const byName = (name) => `#preview .theorem:has(.thm-name:text-is("${name}"))`;
    await page.waitForSelector(byName('Theorem 2.1'));
    const shown = () => page.evaluate(() => (document.getElementById('preview').classList.contains('pick-view')
      ? Array.from(document.querySelectorAll('#preview .theorem')).filter((el) => el.offsetParent).map((el) => el.querySelector('.thm-name').textContent)
      : null));
    await page.hover(byName('Theorem 2.1'));
    await page.click(`${byName('Theorem 2.1')} .uses-btn`);
    assert.deepEqual(await shown(), ['Lemma 1.1', 'Theorem 2.1']);
    await page.waitForTimeout(300);
    await page.reload();
    await page.waitForSelector(byName('Theorem 2.1'), { state: 'attached' });
    await page.waitForFunction(() => document.getElementById('preview').classList.contains('pick-view'), null, { timeout: 5000 }).catch(() => {});
    assert.deepEqual(await shown(), ['Lemma 1.1', 'Theorem 2.1'], 'the view comes back');
    // closed, it stays closed
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.getElementById('preview').classList.contains('pick-view'), null, { timeout: 3000 }).catch(() => {});
    if (await shown()) await page.click('.pick-bar [data-act="done"]').catch(() => {});
    assert.equal(await shown(), null);
    await page.waitForTimeout(300);
    await page.reload();
    await page.waitForSelector(byName('Theorem 2.1'));
    await page.waitForTimeout(800);
    assert.equal(await shown(), null, 'the whole paper again');
    await ctx.close();
  } finally {
    await browser.close();
  }
});
