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
// a paper with a figure and results that use each other (made up)
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');
const FIG_TEX = `\\documentclass{article}\n\\usepackage{graphicx}\n\\newtheorem{theorem}{Theorem}\n\\newtheorem{lemma}[theorem]{Lemma}\n\\title{Figures and results}\n\\begin{document}\n\\maketitle\n\\section{One}\n\\begin{lemma}\\label{l:a} A bound. \\end{lemma}\n\\begin{lemma}\\label{l:b} Another bound. \\end{lemma}\n\\begin{figure}\\includegraphics{fig}\\caption{A picture.}\\end{figure}\n${filler('g')}\n\\section{Two}\n\\begin{theorem}\\label{t:one} First. \\end{theorem}\n\\begin{proof} By Lemma~\\ref{l:a}. \\end{proof}\n\\begin{theorem}\\label{t:two} Second. \\end{theorem}\n\\begin{proof} By Lemma~\\ref{l:b}. \\end{proof}\n${filler('h')}\n\\end{document}\n`;
const FIG_TARBALL = zlib.gzipSync(tar({ 'main.tex': FIG_TEX, 'fig.png': PNG }));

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
  const net = { down: false, delay: 0, gate: null, ghGate: null };
  await ctx.route('https://arxiv.org/src/**', async (route) => {
    const url = route.request().url();
    fetched.push(url);
    if (net.delay) await new Promise((r) => setTimeout(r, net.delay));
    if (net.gate) await net.gate;
    if (net.down) return route.abort('internetdisconnected');
    if (/2302\.99999/.test(url)) return route.fulfill({ status: 404, headers: { 'access-control-allow-origin': '*' }, body: '' });
    route.fulfill({ headers: { 'access-control-allow-origin': '*' }, contentType: 'application/gzip', body: /2303\.00002/.test(url) ? FIG_TARBALL : TARBALL });
  });
  // a public GitHub repository o/r holding the figure paper
  await ctx.route('https://raw.githubusercontent.com/o/r/**', async (route) => {
    const url = route.request().url();
    fetched.push(url);
    if (net.delay) await new Promise((r) => setTimeout(r, net.delay));
    if (net.ghGate) await net.ghGate;
    if (net.down) return route.abort('internetdisconnected');
    if (/\/plain\.tex(\?|$)/.test(url)) return route.fulfill({ headers: { 'access-control-allow-origin': '*' }, contentType: 'text/plain', body: TEX.replace('Heat bounds again', 'Plain on GitHub') });
    if (/\/main\.tex(\?|$)/.test(url)) return route.fulfill({ headers: { 'access-control-allow-origin': '*' }, contentType: 'text/plain', body: FIG_TEX.replace('Figures and results', 'Figures on GitHub') });
    if (/\/fig\.png(\?|$)/.test(url)) return route.fulfill({ headers: { 'access-control-allow-origin': '*' }, contentType: 'image/png', body: PNG });
    return route.fulfill({ status: 404, headers: { 'access-control-allow-origin': '*' }, body: '' });
  });
  await ctx.route(/^https?:\/\/(?!texglass\.test|arxiv\.org\/src|raw\.githubusercontent\.com\/o\/r\/)/, (route) => route.fulfill({ status: 503, body: '' }));
  return { ctx, fetched, net };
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
    // read on to section 3 (the link's jump may still be settling: scroll until it holds)
    for (let i = 0; i < 6 && !/Main result/.test(await topSection(page) || ''); i++) {
      await page.evaluate(() => {
        const pane = document.getElementById('preview-pane');
        pane.dispatchEvent(new WheelEvent('wheel', { deltaY: 100 })); // the reader takes over from the link's jump
        const h = [...document.querySelectorAll('#preview h2')].find((x) => /Main result/.test(x.textContent));
        for (let k = 0; k < 4; k++) pane.scrollTo({ top: pane.scrollTop + h.getBoundingClientRect().top - pane.getBoundingClientRect().top, behavior: 'instant' });
      });
      await page.waitForTimeout(400);
    }
    assert.match(await topSection(page) || '', /Main result/);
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

test('a failed open keeps its link in the address bar, so a reload tries it again', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  const browser = await launch(t);
  if (!browser) return;
  try {
    const { ctx, fetched } = await setup(browser);
    const page = await ctx.newPage();
    await page.goto('http://texglass.test/index.html?arxiv=2302.99999&goto=§2');
    await page.waitForFunction(() => /Theorem/.test(document.getElementById('preview').textContent)); // the stored paper shows meanwhile
    await page.waitForFunction(() => document.getElementById('status').textContent.length > 0, null, { timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(800);
    assert.ok(fetched.some((u) => /2302\.99999/.test(u)));
    assert.equal(new URL(page.url()).searchParams.get('arxiv'), '2302.99999', 'the link stays');
    assert.equal(new URL(page.url()).searchParams.get('goto'), '§2');
    const before = fetched.length;
    await page.reload();
    await page.waitForTimeout(1200);
    assert.ok(fetched.length > before, 'a reload asks for the linked paper again');
    await ctx.close();
  } finally {
    await browser.close();
  }
});

test('an arXiv paper with figures gets them again after a reload', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  const browser = await launch(t);
  if (!browser) return;
  try {
    const { ctx } = await setup(browser);
    const page = await ctx.newPage();
    const figure = () => page.evaluate(() => { const img = document.querySelector('#preview figure img'); return img ? img.getAttribute('src') : null; });
    await page.goto('http://texglass.test/index.html?arxiv=2303.00002');
    await page.waitForFunction(() => /Figures and results/.test(document.getElementById('preview').textContent));
    await page.waitForFunction(() => /^blob:/.test(document.querySelector('#preview figure img')?.getAttribute('src') || ''), null, { timeout: 5000 });
    await page.reload();
    await page.waitForFunction(() => /Figures and results/.test(document.getElementById('preview').textContent));
    await page.waitForFunction(() => /^blob:/.test(document.querySelector('#preview figure img')?.getAttribute('src') || ''), null, { timeout: 5000 }).catch(() => {});
    assert.match(await figure() || '', /^blob:/, 'the figure is drawn after the reload');
    await ctx.close();
  } finally {
    await browser.close();
  }
});

test('a view that came in a link is not kept as the reader\'s own', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  const browser = await launch(t);
  if (!browser) return;
  try {
    const Share = require('../src/share.js');
    const { ctx } = await setup(browser);
    const page = await ctx.newPage();
    const byName = (name) => `#preview .theorem:has(.thm-name:text-is("${name}"))`;
    const shown = () => page.evaluate(() => (document.getElementById('preview').classList.contains('pick-view')
      ? Array.from(document.querySelectorAll('#preview .theorem')).filter((el) => el.offsetParent).map((el) => el.querySelector('.thm-name').textContent)
      : null));
    const ready = async () => {
      await page.waitForSelector(byName('Theorem 4'), { state: 'attached' });
      await page.waitForTimeout(900);
    };
    // the reader's own: what Theorem 3 uses
    await page.goto('http://texglass.test/index.html?arxiv=2303.00002');
    await ready();
    await page.hover(byName('Theorem 3'));
    await page.click(`${byName('Theorem 3')} .uses-btn`);
    assert.deepEqual(await shown(), ['Lemma 1', 'Theorem 3']);
    await page.waitForTimeout(300);
    // a link shows what Theorem 4 uses
    const code = await Share.encodeView({ m: 'u', f: 'label:t:two', d: 'uses', h: 1 });
    await page.goto('http://texglass.test/index.html?arxiv=2303.00002&view=' + encodeURIComponent(code));
    await ready();
    assert.deepEqual(await shown(), ['Lemma 2', 'Theorem 4'], 'the shared view shows');
    await page.evaluate(() => { const p = document.getElementById('preview-pane'); p.dispatchEvent(new WheelEvent('wheel', { deltaY: 50 })); p.scrollTop += 50; });
    await page.waitForTimeout(800);
    // reopened: the reader's own view, not the one from the link
    await page.reload();
    await ready();
    assert.deepEqual(await shown(), ['Lemma 1', 'Theorem 3']);
    // once the linked view has ended, the same view opened by the reader is theirs
    await page.goto('http://texglass.test/index.html?arxiv=2303.00002&view=' + encodeURIComponent(code));
    await ready();
    assert.deepEqual(await shown(), ['Lemma 2', 'Theorem 4']);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.getElementById('preview').classList.contains('pick-view'), null, { timeout: 3000 }).catch(() => {});
    if (await shown()) await page.click('.pick-bar [data-act="done"]').catch(() => {});
    assert.equal(await shown(), null);
    await page.hover(byName('Theorem 4'));
    await page.click(`${byName('Theorem 4')} .uses-btn`);
    assert.deepEqual(await shown(), ['Lemma 2', 'Theorem 4']);
    await page.waitForTimeout(300);
    await page.reload();
    await ready();
    assert.deepEqual(await shown(), ['Lemma 2', 'Theorem 4'], 'kept as the reader\'s own');
    await ctx.close();
  } finally {
    await browser.close();
  }
});

test('opening the same paper again from a link settles that it has no figures', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  const browser = await launch(t);
  if (!browser) return;
  try {
    const { ctx, fetched } = await setup(browser);
    const page = await ctx.newPage();
    await page.goto('http://texglass.test/index.html?arxiv=2301.00001');
    await page.waitForFunction(() => /Heat bounds again/.test(document.getElementById('preview').textContent));
    await page.evaluate(() => localStorage.removeItem('texglass:last-images')); // as left by an older version
    await page.goto('http://texglass.test/index.html?arxiv=2301.00001&goto=' + encodeURIComponent('§2'));
    await page.waitForFunction(() => !/goto/.test(location.search), null, { timeout: 5000 });
    assert.equal(await page.evaluate(() => localStorage.getItem('texglass:last-images')), '0');
    await ctx.close();
  } finally {
    await browser.close();
  }
});

const drawn = (page) => page.waitForFunction(() => /^blob:/.test(document.querySelector('#preview figure img')?.getAttribute('src') || ''), null, { timeout: 6000 }).then(() => true, () => false);

test('a failed reload of a paper with figures does not forget them: the next reload fetches them again', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  const browser = await launch(t);
  if (!browser) return;
  try {
    const { ctx, net } = await setup(browser);
    const page = await ctx.newPage();
    await page.goto('http://texglass.test/index.html?arxiv=2303.00002');
    assert.ok(await drawn(page));
    net.down = true;
    await page.reload();
    await page.waitForFunction(() => /Figures and results/.test(document.getElementById('preview').textContent)); // this browser's copy meanwhile
    await page.waitForTimeout(1000);
    assert.equal(new URL(page.url()).searchParams.get('arxiv'), '2303.00002');
    net.down = false;
    await page.reload();
    assert.ok(await drawn(page), 'the figure is back once the network is');
    await ctx.close();
  } finally {
    await browser.close();
  }
});

test('a public GitHub paper keeps its link, and its figures come back after a reload', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  const browser = await launch(t);
  if (!browser) return;
  try {
    const { ctx } = await setup(browser);
    const page = await ctx.newPage();
    const link = 'https://github.com/o/r/blob/main/main.tex';
    await page.goto('http://texglass.test/index.html?gh=' + encodeURIComponent(link) + '&view=nothing');
    await page.waitForFunction(() => /Figures on GitHub/.test(document.getElementById('preview').textContent));
    assert.ok(await drawn(page));
    await page.waitForTimeout(500);
    const u = new URL(page.url());
    assert.equal(u.searchParams.get('gh'), link, 'the link to the file stays');
    assert.equal(u.searchParams.get('view'), null, 'the rest of the link is done with');
    await page.reload();
    await page.waitForFunction(() => /Figures on GitHub/.test(document.getElementById('preview').textContent));
    assert.ok(await drawn(page), 'the figure is drawn after the reload');
    await ctx.close();
  } finally {
    await browser.close();
  }
});

test('a GitHub paper saved offline reopens from that copy, figures included, with the network down', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  const browser = await launch(t);
  if (!browser) return;
  try {
    const { ctx, net, fetched } = await setup(browser);
    const page = await ctx.newPage();
    const link = 'https://github.com/o/r/blob/main/main.tex';
    await page.goto('http://texglass.test/index.html?gh=' + encodeURIComponent(link));
    await page.waitForFunction(() => /Figures on GitHub/.test(document.getElementById('preview').textContent));
    assert.ok(await drawn(page));
    await page.evaluate(() => document.getElementById('save-offline').click());
    await page.waitForFunction(() => !!localStorage.getItem('texglass:last-saved'), null, { timeout: 5000 });
    await page.waitForTimeout(500);
    net.down = true;
    const before = fetched.length;
    await page.reload();
    await page.waitForFunction(() => /Figures on GitHub/.test(document.getElementById('preview').textContent));
    assert.ok(await drawn(page), 'the saved figure is drawn');
    assert.equal(fetched.length, before, 'nothing downloaded: the saved copy is used');
    assert.equal(new URL(page.url()).searchParams.get('gh'), link);
    await ctx.close();
  } finally {
    await browser.close();
  }
});

test('a failed GitHub link keeps its address while the last paper stands in, so a reload tries it again', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  const browser = await launch(t);
  if (!browser) return;
  try {
    const { ctx, fetched } = await setup(browser);
    const page = await ctx.newPage();
    const link = 'https://github.com/o/r/blob/main/missing.tex';
    await page.goto('http://texglass.test/index.html?gh=' + encodeURIComponent(link));
    await page.waitForFunction(() => /Theorem/.test(document.getElementById('preview').textContent)); // the stored paper stands in
    await page.waitForFunction((n) => performance.now() > n, 1500);
    assert.ok(fetched.some((u) => /missing\.tex/.test(u)));
    assert.equal(new URL(page.url()).searchParams.get('gh'), link, 'the link stays');
    const before = fetched.length;
    await page.reload();
    await page.waitForTimeout(1500);
    assert.ok(fetched.slice(before).some((u) => /missing\.tex/.test(u)), 'a reload asks for the linked file again');
    await ctx.close();
  } finally {
    await browser.close();
  }
});

test('edits made here survive a reload that fetches the figures again (arXiv and GitHub)', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  const browser = await launch(t);
  if (!browser) return;
  try {
    const { ctx } = await setup(browser);
    const page = await ctx.newPage();
    const edit = (from, to) => page.evaluate(([a, b]) => localStorage.setItem('texglass:last', localStorage.getItem('texglass:last').replace(a, b)), [from, to]);
    for (const [url, title] of [
      ['http://texglass.test/index.html?arxiv=2303.00002', 'Figures and results'],
      ['http://texglass.test/index.html?gh=' + encodeURIComponent('https://github.com/o/r/blob/main/main.tex'), 'Figures on GitHub'],
    ]) {
      await page.goto(url);
      await page.waitForFunction((s) => document.getElementById('preview').textContent.includes(s), title);
      assert.ok(await drawn(page));
      await page.waitForTimeout(600);
      await edit(title, title + ', edited here'); // as the source editor keeps it
      await page.reload();
      await page.waitForFunction((s) => document.getElementById('preview').textContent.includes(s), title);
      assert.ok(await drawn(page), 'the figure is drawn again');
      await page.waitForTimeout(400);
      assert.ok(await page.evaluate((s) => document.getElementById('preview').textContent.includes(s), title + ', edited here'), 'the edit is still there: ' + title);
    }
    await ctx.close();
  } finally {
    await browser.close();
  }
});

test('reopening keeps edits typed in the editor while the figures download', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  const browser = await launch(t);
  if (!browser) return;
  try {
    const { ctx, net } = await setup(browser);
    const page = await ctx.newPage();
    const has = (s) => page.evaluate((x) => document.getElementById('preview').textContent.includes(x), s);
    for (const [url, title, word] of [
      ['http://texglass.test/index.html?arxiv=2303.00002', 'Figures and results', 'Typedwhilearxiv'],
      ['http://texglass.test/index.html?gh=' + encodeURIComponent('https://github.com/o/r/blob/main/main.tex'), 'Figures on GitHub', 'Typedwhilegithub'],
    ]) {
      await page.goto(url);
      await page.waitForFunction((s) => document.getElementById('preview').textContent.includes(s), title);
      assert.ok(await drawn(page));
      await page.waitForTimeout(600);
      // the download waits until the reader has typed
      let release;
      net.gate = new Promise((r) => { release = r; });
      await page.reload();
      await page.waitForFunction((s) => document.getElementById('preview').textContent.includes(s), title);
      await page.click('#mode-edit');
      await page.click('#preview .src-block:has-text("Filler g paragraph 0 ")');
      await page.waitForSelector('#preview textarea');
      await page.focus('#preview textarea');
      await page.keyboard.press('End');
      await page.keyboard.type(' ' + word);
      await page.waitForTimeout(200);
      release();
      net.gate = null;
      assert.ok(await drawn(page), 'the figure is drawn');
      await page.waitForTimeout(500);
      assert.ok(await page.evaluate((w) => document.getElementById('preview').textContent.includes(w) || [...document.querySelectorAll('#preview textarea')].some((x) => x.value.includes(w)), word), 'the typed word is kept: ' + title);
      await page.click('#mode-preview');
      await page.waitForTimeout(300);
      assert.ok(await has(word), 'and shows in the paper: ' + title);
    }
    await ctx.close();
  } finally {
    await browser.close();
  }
});

test('reopening keeps edits when the saved copy is older, or gone', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  const browser = await launch(t);
  if (!browser) return;
  try {
    const { ctx, net, fetched } = await setup(browser);
    const page = await ctx.newPage();
    const has = (s) => page.evaluate((x) => document.getElementById('preview').textContent.includes(x), s);
    const editStored = (to) => page.evaluate((b) => localStorage.setItem('texglass:last', localStorage.getItem('texglass:last').replace(/Figures and results[^}]*/, b)), to);
    await page.goto('http://texglass.test/index.html?arxiv=2303.00002');
    await page.waitForFunction(() => /Figures and results/.test(document.getElementById('preview').textContent));
    assert.ok(await drawn(page));
    await page.evaluate(() => document.getElementById('save-offline').click());
    await page.waitForFunction(() => !!localStorage.getItem('texglass:last-saved'), null, { timeout: 5000 });
    await page.waitForTimeout(600);
    // the saved copy is older than the source edited since: offline, the copy's figure with the edit
    await editStored('Figures and results, edited after saving');
    net.down = true;
    const before = fetched.length;
    await page.reload();
    await page.waitForFunction(() => /Figures and results/.test(document.getElementById('preview').textContent));
    assert.ok(await drawn(page), 'the saved figure is drawn');
    await page.waitForTimeout(400);
    assert.ok(await has('Figures and results, edited after saving'), 'the edit is kept');
    assert.equal(fetched.length, before, 'nothing downloaded');
    // the saved copy gone: downloaded again for the figure, edit kept
    net.down = false;
    await page.waitForTimeout(600);
    await page.evaluate(() => localStorage.setItem('texglass:last-saved', 'arxiv:2399.99999'));
    await editStored('Figures and results, edited before');
    await page.reload();
    await page.waitForFunction(() => /Figures and results/.test(document.getElementById('preview').textContent));
    assert.ok(await drawn(page), 'the figure comes back');
    await page.waitForTimeout(400);
    assert.ok(await has('Figures and results, edited before'), 'the edit is kept');
    await ctx.close();
  } finally {
    await browser.close();
  }
});

test('a paper the reader opens while a reopen downloads is not replaced by it (arXiv and GitHub)', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  const browser = await launch(t);
  if (!browser) return;
  try {
    const { ctx, net } = await setup(browser);
    const page = await ctx.newPage();
    const text = () => page.evaluate(() => document.getElementById('preview').textContent);
    const other = '\\documentclass{article}\n\\title{Another paper entirely}\n\\begin{document}\n\\maketitle\nSomething else to read.\n\\end{document}\n';
    for (const [url, title] of [
      ['http://texglass.test/index.html?arxiv=2303.00002', 'Figures and results'],
      ['http://texglass.test/index.html?gh=' + encodeURIComponent('https://github.com/o/r/blob/main/main.tex'), 'Figures on GitHub'],
    ]) {
      net.gate = net.ghGate = null;
      await page.goto(url);
      await page.waitForFunction((s) => document.getElementById('preview').textContent.includes(s), title);
      assert.ok(await drawn(page));
      await page.waitForTimeout(600);
      let free;
      net.gate = net.ghGate = new Promise((r) => { free = r; });
      await page.reload(); // reopens the paper, its download held
      await page.waitForFunction((s) => document.getElementById('preview').textContent.includes(s), title);
      // the reader opens a file from the computer meanwhile
      await page.setInputFiles('#file-input', { name: 'other.tex', mimeType: 'text/x-tex', buffer: Buffer.from(other) });
      await page.waitForFunction(() => /Another paper entirely/.test(document.getElementById('preview').textContent), null, { timeout: 5000 });
      free();
      net.gate = net.ghGate = null;
      await page.waitForTimeout(1500);
      const now = await text();
      assert.match(now, /Another paper entirely/, 'the paper the reader opened stays: ' + title);
      assert.ok(!now.includes(title), 'the reopen does not land over it: ' + title);
      const u = new URL(page.url());
      assert.equal(u.searchParams.get('gh'), null);
      assert.equal(u.searchParams.get('arxiv'), null);
    }
    await ctx.close();
  } finally {
    await browser.close();
  }
});

test('What does this use? at Direct depth comes back at Direct depth', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  const browser = await launch(t);
  if (!browser) return;
  try {
    const { ctx } = await setup(browser);
    const page = await ctx.newPage();
    await page.goto('http://texglass.test/index.html');
    const byName = (name) => `#preview .theorem:has(.thm-name:text-is("${name}"))`;
    await page.waitForSelector(byName('Theorem 2.1'));
    await page.hover(byName('Theorem 2.1'));
    await page.click(`${byName('Theorem 2.1')} .uses-btn`);
    await page.click('[data-act="depth"][data-depth="direct"]');
    assert.equal(await page.getAttribute('[data-act="depth"][data-depth="direct"]', 'aria-pressed'), 'true');
    await page.waitForTimeout(400);
    await page.reload();
    await page.waitForSelector('[data-act="depth"][data-depth="direct"]', { timeout: 5000 });
    assert.equal(await page.getAttribute('[data-act="depth"][data-depth="direct"]', 'aria-pressed'), 'true', 'still Direct');
    await ctx.close();
  } finally {
    await browser.close();
  }
});

test('a saved copy of another arXiv version does not lend its figures or address to this one', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  const browser = await launch(t);
  if (!browser) return;
  try {
    const { ctx, net } = await setup(browser);
    const page = await ctx.newPage();
    const has = (s) => page.evaluate((x) => document.getElementById('preview').textContent.includes(x), s);
    await page.goto('http://texglass.test/index.html?arxiv=2303.00002v1');
    await page.waitForFunction(() => /Figures and results/.test(document.getElementById('preview').textContent));
    assert.ok(await drawn(page));
    await page.evaluate(() => document.getElementById('save-offline').click());
    await page.waitForFunction(() => !!localStorage.getItem('texglass:last-saved'), null, { timeout: 5000 });
    await page.waitForTimeout(500);
    await page.goto('http://texglass.test/index.html?arxiv=2303.00002v2');
    await page.waitForFunction(() => new URLSearchParams(location.search).get('arxiv') === '2303.00002v2' && !!document.querySelector('#preview figure img'));
    await page.waitForTimeout(600);
    await page.evaluate(() => localStorage.setItem('texglass:last', localStorage.getItem('texglass:last').replace('Figures and results', 'Figures and results, version two')));
    net.down = true;
    await page.reload();
    await page.waitForFunction(() => /Figures and results/.test(document.getElementById('preview').textContent));
    await page.waitForTimeout(1500);
    assert.ok(await has('Figures and results, version two'), 'version 2 as kept here');
    assert.equal(new URL(page.url()).searchParams.get('arxiv'), '2303.00002v2', 'the address stays on version 2');
    assert.equal(await page.evaluate(() => document.getElementById('arxiv-dialog')?.open || false), false, 'no error dialog over it');
    await ctx.close();
  } finally {
    await browser.close();
  }
});

test('a paper the reader opens while the saved copy is looked up at startup stays', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  const browser = await launch(t);
  if (!browser) return;
  try {
    const { ctx } = await setup(browser);
    // the saved-copy lookup takes a while when sessionStorage asks for it
    await ctx.addInitScript(() => {
      let lib;
      Object.defineProperty(window, 'TeXglassLibrary', {
        configurable: true,
        get: () => lib,
        set: (v) => {
          const open = v.open;
          lib = { ...v, open: (...a) => open(...a).then((db) => db && { ...db, get: (k) => {
            const p = db.get(k);
            return sessionStorage.getItem('test:slow-db') ? new Promise((r) => setTimeout(r, 1500)).then(() => p) : p;
          } }) };
        },
      });
    });
    const page = await ctx.newPage();
    const other = '\\documentclass{article}\n\\title{Another paper entirely}\n\\begin{document}\n\\maketitle\nSomething else to read.\n\\end{document}\n';
    const check = async (what) => {
      await page.setInputFiles('#file-input', { name: 'other.tex', mimeType: 'text/x-tex', buffer: Buffer.from(other) });
      await page.waitForFunction(() => /Another paper entirely/.test(document.getElementById('preview').textContent), null, { timeout: 5000 });
      await page.waitForTimeout(2500);
      const now = await page.evaluate(() => document.getElementById('preview').textContent);
      assert.match(now, /Another paper entirely/, 'the reader\'s paper stays: ' + what);
      assert.doesNotMatch(now, /Figures (and results|on GitHub)/);
    };
    for (const url of ['http://texglass.test/index.html?arxiv=2303.00002', 'http://texglass.test/index.html?gh=' + encodeURIComponent('https://github.com/o/r/blob/main/main.tex')]) {
      await page.evaluate(() => sessionStorage.removeItem('test:slow-db')).catch(() => {});
      await page.goto(url);
      await page.waitForFunction(() => /Figures (and results|on GitHub)/.test(document.getElementById('preview').textContent));
      assert.ok(await drawn(page));
      await page.evaluate(() => document.getElementById('save-offline').click());
      await page.waitForFunction(() => !!localStorage.getItem('texglass:last-saved'), null, { timeout: 5000 });
      await page.waitForTimeout(500);
      const snap = await page.evaluate(() => JSON.stringify({ ...localStorage }));
      // found, and (the saved copy gone) not found: no fallback runs over the reader's paper either
      for (const gone of [false, true]) {
        await page.evaluate(([j, g]) => {
          const o = JSON.parse(j);
          localStorage.clear();
          for (const [k, v] of Object.entries(o)) localStorage.setItem(k, v);
          if (g) localStorage.setItem('texglass:last-saved', o['texglass:last-saved'] + '-gone');
          sessionStorage.setItem('test:slow-db', '1');
        }, [snap, gone]);
        await page.goto(url);
        await check(url + (gone ? ' (saved copy gone)' : ''));
        await page.evaluate(() => sessionStorage.removeItem('test:slow-db'));
      }
    }
    await ctx.close();
  } finally {
    await browser.close();
  }
});

test('a GitHub paper without figures reopens from this browser, offline too, with no download', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  const browser = await launch(t);
  if (!browser) return;
  try {
    const { ctx, net, fetched } = await setup(browser);
    const page = await ctx.newPage();
    const link = 'https://github.com/o/r/blob/main/plain.tex';
    await page.goto('http://texglass.test/index.html?gh=' + encodeURIComponent(link));
    await page.waitForFunction(() => /Plain on GitHub/.test(document.getElementById('preview').textContent));
    await page.waitForTimeout(600);
    assert.equal(await page.evaluate(() => localStorage.getItem('texglass:last-images')), '0');
    net.down = true;
    const before = fetched.length;
    await page.reload();
    await page.waitForFunction(() => /Plain on GitHub/.test(document.getElementById('preview').textContent));
    await page.waitForTimeout(1200);
    assert.equal(fetched.length, before, 'nothing downloaded');
    assert.equal(await page.evaluate(() => document.getElementById('arxiv-dialog')?.open || false), false, 'no error dialog');
    assert.equal(new URL(page.url()).searchParams.get('gh'), link);
    await ctx.close();
  } finally {
    await browser.close();
  }
});
