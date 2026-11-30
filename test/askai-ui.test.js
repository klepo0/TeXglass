'use strict';
// askAI on the selection bar (src/askai.js): a prompt about the selected passage
// with the statement, definitions, notation and results around it, copied and
// ready for Claude or ChatGPT. Browser part skipped where Playwright is missing.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { chatUrl, QUESTIONS } = require('../src/askai.js');

let chromium = null;
try { ({ chromium } = require('playwright')); } catch (e) { /* not installed */ }

const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json', '.md': 'text/markdown' };

test('a chat link carries the prompt when it is short, else opens the chat alone', () => {
  const short = chatUrl('claude', 'Explain $x^2$.');
  assert.equal(short.filled, true);
  assert.equal(short.url, 'https://claude.ai/new?q=' + encodeURIComponent('Explain $x^2$.'));
  assert.equal(chatUrl('chatgpt', 'Hi').url, 'https://chatgpt.com/?q=Hi');
  const long = chatUrl('chatgpt', 'x'.repeat(9000));
  assert.deepEqual(long, { url: 'https://chatgpt.com/', filled: false });
  assert.ok(QUESTIONS.explain && QUESTIONS.why && QUESTIONS.simpler);
});

const DOC = '\\documentclass{article}\n\\title{Smooth bumps}\n\\newtheorem{lemma}{Lemma}[section]\n\\newtheorem{definition}[lemma]{Definition}\n\\newcommand{\\R}{\\mathbb{R}}\n\\begin{document}\n\\maketitle\n\\section{Setting}\n' +
  'Throughout, let $\\Lambda$ denote the height of the bump.\n' +
  '\\begin{definition}\\label{def:nice} A function $g\\colon \\R \\to \\R$ is nice if $g > 0$ everywhere.\\end{definition}\n' +
  '\\begin{equation}\\label{eq:mass} M = \\int_\\R g \\end{equation}\n' +
  '\\section{Bounds}\n\\begin{lemma}[Positive mass]\\label{lem:mass} If $g$ is nice (Definition~\\ref{def:nice}), then $M > 0$.\\end{lemma}\n' +
  '\\begin{proof} The integrand is positive, so by \\eqref{eq:mass} the mass is a positive number bounded below by $\\Lambda$. Monotonicity of the integral closes the argument.\\end{proof}\n\\end{document}';

async function serve(page) {
  await page.route('http://texglass.test/**', (route) => {
    const p = new URL(route.request().url()).pathname.replace(/^\//, '') || 'index.html';
    const file = path.join(ROOT, p);
    if (p === 'sw.js' || !fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
    route.fulfill({ body: fs.readFileSync(file), contentType: TYPES[path.extname(p)] || 'application/octet-stream' });
  });
}

/** Select the text from `from` to `to` (both in the same paragraph, as typed) and let go, as a mouse would. */
async function select(page, from, to) {
  await page.evaluate(([from, to]) => {
    const walker = document.createTreeWalker(document.getElementById('preview'), NodeFilter.SHOW_TEXT);
    let s = null;
    let e = null;
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!s && n.nodeValue.includes(from)) s = [n, n.nodeValue.indexOf(from)];
      if (s && n.nodeValue.includes(to)) { e = [n, n.nodeValue.indexOf(to) + to.length]; break; }
    }
    const r = document.createRange();
    r.setStart(...s);
    r.setEnd(...e);
    s[0].parentElement.scrollIntoView({ block: 'center' });
    getSelection().removeAllRanges();
    getSelection().addRange(r);
    s[0].parentElement.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerType: 'mouse' }));
  }, [from, to]);
  await page.waitForSelector('.tg-hlbar:not([hidden])');
}

test('askAI in the viewer: the prompt holds the passage and what it needs, and opens a chat', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await serve(page);
    await page.addInitScript(() => {
      window.copied = [];
      window.opened = [];
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: (s) => { window.copied.push(s); return Promise.resolve(); } } });
      window.open = (url) => { window.opened.push(url); return null; };
    });
    await page.goto('http://texglass.test/index.html');
    await page.waitForSelector('#preview h1, #preview h2, #preview .section');
    await page.setInputFiles('#file-input', { name: 'bumps.tex', mimeType: 'text/x-tex', buffer: Buffer.from(DOC) });
    await page.waitForFunction(() => document.querySelectorAll('#preview .theorem').length >= 2);

    // a passage in the proof
    await select(page, 'The integrand is positive', 'bounded below by');
    assert.equal(await page.textContent('.tg-hlbar-ask'), 'askAI');
    await page.click('.tg-hlbar-ask');
    await page.waitForSelector('.tg-askai:not([hidden])');
    assert.equal(await page.isVisible('.tg-hlbar'), false, 'the bar gives way to the panel');
    await page.waitForFunction(() => window.copied.length === 1);
    const p = await page.evaluate(() => window.copied[0]);
    assert.match(p, /Paper: Smooth bumps/);
    assert.match(p, /Where: Section 2 Bounds, in the proof of Lemma 2\.1 \(Positive mass\)/);
    assert.match(p, /The passage:\n"""\n.*integrand/s);
    assert.match(p, /The statement being proved \(Lemma 2\.1 \(Positive mass\)\):\n"""\n.*\$g\$ is nice.*\$M > 0\$/s);
    assert.match(p, /Definitions it relies on:\n- Definition 1\.1: A function \$g\\colon \\R \\to \\R\$ is nice/);
    assert.match(p, /Notation it uses, as the paper introduces it:\n(- .*\n)*- \$\\Lambda\$.*height of the bump/);
    assert.match(p, /Equation \(1\): \\\[ M = \\int_\\R g \\\]/);
    assert.match(p, new RegExp('My question: ' + QUESTIONS.explain.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.equal(await page.getAttribute('.tg-askai [data-q="explain"]', 'aria-checked'), 'true');

    // another question copies again; your own question replaces it
    await page.click('.tg-askai [data-q="why"]');
    await page.waitForFunction(() => window.copied.length === 2);
    assert.match(await page.evaluate(() => window.copied[1]), /My question: Why is this true\?/);
    await page.fill('.tg-askai-own', 'Where is monotonicity used?');
    await page.click('.tg-askai [data-chat="claude"]');
    await page.waitForFunction(() => window.opened.length === 1);
    const url = await page.evaluate(() => window.opened[0]);
    assert.ok(url.startsWith('https://claude.ai/new?q='), url);
    assert.match(decodeURIComponent(url.slice(url.indexOf('q=') + 2)), /My question: Where is monotonicity used\?/);
    assert.match(await page.evaluate(() => window.copied[window.copied.length - 1]), /Where is monotonicity used\?/);
    await page.click('.tg-askai [data-chat="chatgpt"]');
    await page.waitForFunction(() => window.opened.length === 2);
    assert.ok((await page.evaluate(() => window.opened[1])).startsWith('https://chatgpt.com/?q='));
    await page.keyboard.press('Escape');
    await page.waitForSelector('.tg-askai', { state: 'hidden' });

    // a passage in a short statement: the whole statement is there, no paragraph twice
    await select(page, 'If ', 'then');
    await page.click('.tg-hlbar-ask');
    await page.waitForFunction(() => window.copied.length >= 5);
    const q = await page.evaluate(() => window.copied[window.copied.length - 1]);
    assert.match(q, /Where: Section 2 Bounds, in Lemma 2\.1/);
    assert.doesNotMatch(q, /The paragraph it is in/);
    assert.match(q, /Definition 1\.1/);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('askAI on a phone: the panel is a sheet along the bottom', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 760 } });
    await page.setContent(`<style>${fs.readFileSync(path.join(ROOT, 'styles.css'), 'utf8')}</style><article id="preview" class="document"><p id="p">Let <span class="math math-inline" data-tex="x^2">x²</span> be big.</p></article>`);
    await page.addScriptTag({ path: path.join(ROOT, 'src/askai.js') });
    const out = await page.evaluate(() => {
      const copied = [];
      const ask = TeXglassAskAI.attach({ doc: document.getElementById('preview'), write: (s) => { copied.push(s); return Promise.resolve(); } });
      const p = document.getElementById('p');
      const r = document.createRange();
      r.setStart(p.firstChild, 0);
      r.setEnd(p.querySelector('.math').firstChild, 1); // ends inside the formula: all of it is taken
      ask.open(r, p.getBoundingClientRect());
      const box = ask.panel.getBoundingClientRect();
      return { copied, sheet: ask.panel.classList.contains('tg-askai-sheet'), bottom: box.bottom, width: box.width };
    });
    assert.equal(out.sheet, true);
    assert.ok(Math.abs(out.bottom - 760) < 2 && Math.abs(out.width - 390) < 2, JSON.stringify(out));
    assert.match(out.copied[0], /The passage:\n"""\nLet \$x\^2\$\n"""/);
    // the clipboard refuses: the whole prompt shows, to copy by hand, and opening a long one says so
    const refused = await page.evaluate(() => {
      const opened = [];
      const ask = TeXglassAskAI.attach({ doc: document.getElementById('preview'), write: () => Promise.reject(new Error('no')), open: (u) => opened.push(u) });
      const p = document.getElementById('p');
      const r = document.createRange();
      r.selectNodeContents(p);
      ask.open(r, p.getBoundingClientRect());
      return new Promise((resolve) => setTimeout(() => {
        const full = ask.panel.querySelector('.tg-askai-full');
        const first = { shown: !full.hidden, value: full.value, status: ask.panel.querySelector('.tg-askai-status').textContent };
        ask.panel.querySelector('.tg-askai-own').value = 'Long question '.repeat(600);
        ask.panel.querySelector('[data-chat="claude"]').click();
        setTimeout(() => resolve({ first, opened, value: full.value, status: ask.panel.querySelector('.tg-askai-status').textContent }), 50);
      }, 50));
    });
    assert.equal(refused.first.shown, true);
    assert.match(refused.first.value, /The passage:/);
    assert.match(refused.first.status, /Could not copy/);
    assert.deepEqual(refused.opened, ['https://claude.ai/new']);
    assert.match(refused.value, /Long question/);
    assert.match(refused.status, /copy the prompt below/);

    // copies settle out of order (VS Code's host answers each on its own): the newest decides
    const late = await page.evaluate(() => {
      const pending = [];
      const ask = TeXglassAskAI.attach({ doc: document.getElementById('preview'), write: (t) => new Promise((ok, no) => pending.push({ t, ok, no })), open: () => {} });
      const p = document.getElementById('p');
      const r = document.createRange();
      r.selectNodeContents(p);
      ask.open(r, p.getBoundingClientRect()); // copy 1, still pending
      ask.panel.querySelector('.tg-askai-own').value = 'Newer question';
      ask.panel.querySelector('[data-chat="chatgpt"]').click(); // copy 2
      pending[1].no(new Error('refused'));
      return new Promise((resolve) => setTimeout(() => {
        pending[0].ok(); // the older one succeeds afterwards
        setTimeout(() => {
          const full = ask.panel.querySelector('.tg-askai-full');
          resolve({ shown: !full.hidden, value: full.value, status: ask.panel.querySelector('.tg-askai-status').textContent });
        }, 30);
      }, 30));
    });
    assert.equal(late.shown, true, 'the failed newer copy still shows its prompt');
    assert.match(late.value, /Newer question/);
    assert.doesNotMatch(late.status, /Prompt copied/);
  } finally {
    await browser.close();
  }
});
