// The slide-editing AI tools in the real viewer: the assistant (with a fake
// provider) makes a deck, rewrites and reorders it, reads it as Markdown, and
// exports it (print dialog and Markdown download) through the slide builder.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

let chromium = null;
try { ({ chromium } = require('playwright')); } catch (e) { /* not installed */ }

const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json', '.md': 'text/markdown' };
const DOC = '\\documentclass{article}\n\\title{Made-up bumps}\n\\newtheorem{lemma}{Lemma}[section]\n\\begin{document}\n\\maketitle\n\\section{Setting}\n' +
  'Let $g$ be positive.\n\\section{Bounds}\n\\begin{lemma}\\label{lem:mass} Then $M > 0$.\\end{lemma}\n\\end{document}';

async function serve(page) {
  await page.route('http://texglass.test/**', (route) => {
    const p = new URL(route.request().url()).pathname.replace(/^\//, '') || 'index.html';
    const file = path.join(ROOT, p);
    if (p === 'sw.js' || !fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
    route.fulfill({ body: fs.readFileSync(file), contentType: TYPES[path.extname(p)] || 'application/octet-stream' });
  });
}
async function fakeClaude(page, replies, calls) {
  await page.route('https://api.anthropic.com/**', async (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' } });
    const cors = { 'access-control-allow-origin': '*' };
    if (req.url().includes('/v1/models')) return route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify({ data: [{ id: 'claude-opus-5-5' }] }) });
    const body = JSON.parse(req.postData());
    calls.push(body);
    const next = replies.shift();
    const content = next ? next(body) : [{ type: 'text', text: 'Nothing more.' }];
    route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify({ id: 'm', type: 'message', role: 'assistant', content, stop_reason: content.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn' }) });
  });
}
const LONG = ['- $M > 0$', '- one', '- two', '- three', '- four', '- five', '- six', '- seven', '- eight'].join('\n');
const lastResults = (body) => body.messages[body.messages.length - 1].content;

test('AI tools edit, reorder, read and export a slide deck in the viewer', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, acceptDownloads: true });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await serve(page);
    const calls = [];
    const replies = [
      () => [{ type: 'tool_use', id: 't1', name: 'create_slide_deck', input: { title: 'Talk', slides: [{ title: 'One', text: 'first' }, { title: 'Two', text: 'second' }, { title: 'Three', text: 'third' }] } }],
      () => [{ type: 'tool_use', id: 't2', name: 'edit_slide', input: { deck: 'Talk', slide: 2, title: 'Second', text: LONG, notes: 'pause here' } },
        { type: 'tool_use', id: 't3', name: 'reorder_slides', input: { deck: 'Talk', order: [3, 1, 2] } }],
      () => [{ type: 'tool_use', id: 't4', name: 'read_slide_deck', input: { deck: 'Talk', markdown: true, speaker_notes: true } }],
      () => [{ type: 'tool_use', id: 't5', name: 'export_slide_deck', input: { deck: 'Talk', format: 'markdown' } },
        { type: 'tool_use', id: 't6', name: 'export_slide_deck', input: { deck: 'Talk', format: 'pdf' } }],
      () => [{ type: 'text', text: 'Done.' }],
    ];
    await fakeClaude(page, replies, calls);
    await page.addInitScript(() => { window.print = () => { window.__printed = (window.__printed || 0) + 1; }; });
    await page.goto('http://texglass.test/index.html');
    await page.waitForSelector('#preview h1, #preview h2, #preview .section');
    await page.setInputFiles('#file-input', { name: 'bumps.tex', mimeType: 'text/x-tex', buffer: Buffer.from(DOC) });
    await page.waitForFunction(() => document.querySelectorAll('#preview .theorem').length >= 1);

    await page.click('.tg-ai-fab');
    await page.waitForSelector('.tg-ai-setup:not([hidden])');
    await page.fill('.tg-ai-key', 'sk-ant-test');
    await page.click('.tg-ai-setup button[type="submit"]');
    await page.waitForSelector('.tg-ai-ask:not([hidden])');
    const download = page.waitForEvent('download');
    await page.fill('.tg-ai-input', 'Make me a talk and polish it.');
    await page.press('.tg-ai-input', 'Enter');
    // reading the deck back is personal: the reader shares it
    await page.waitForSelector('.tg-ai-confirm');
    await page.click('.tg-ai-confirm [data-yes]');
    await page.waitForFunction(() => /Done\./.test(document.querySelector('.tg-ai-log').textContent));

    for (const c of calls.slice(1)) assert.ok(lastResults(c).every((r) => !r.is_error), JSON.stringify(lastResults(c)));
    const read = JSON.parse(lastResults(calls[3])[0].content);
    assert.deepEqual(read.slides.map((s) => s.boxes.find((b) => b.kind === 'title').text), ['Three', 'One', 'Second']);
    assert.equal(read.slides[2].boxes.find((b) => b.kind === 'text').text, LONG);
    assert.equal(read.slides[2].notes, 'pause here');
    assert.match(read.markdown, /^# Talk/);
    assert.match(read.markdown, /## Second\n\n- \$M > 0\$\n- one/);
    // the rewritten box grew to hold the longer text (it was sized for one line)
    const grown = await page.evaluate(() => {
      const k = Object.keys(localStorage).find((x) => x.startsWith('texglass:slide-outlines:'));
      const d = JSON.parse(localStorage.getItem(k)).find((x) => x.title === 'Talk');
      return d.slides.map((s) => s.boxes.find((b) => b.kind === 'text').h);
    });
    assert.ok(grown[2] > grown[0] + 10, JSON.stringify(grown));
    assert.match(read.markdown, /### Speaker notes\n\npause here/);

    const file = await download;
    assert.equal(file.suggestedFilename(), 'Talk.md');
    assert.match(fs.readFileSync(await file.path(), 'utf8'), /## Three/);
    await page.waitForFunction(() => window.__printed === 1);
    assert.equal(await page.locator('.tg-sb:not([hidden])').count(), 1);

    // Undo the reorder: back to One, Second, Three
    await page.locator('.tg-ai-act', { hasText: 'Reordered' }).locator('.tg-ai-undo').click();
    const titles = await page.evaluate(() => {
      const k = Object.keys(localStorage).find((x) => x.startsWith('texglass:slide-outlines:'));
      return JSON.parse(localStorage.getItem(k)).find((d) => d.title === 'Talk').slides.map((s) => s.boxes.find((b) => b.kind === 'title').text);
    });
    assert.deepEqual(titles, ['One', 'Second', 'Three']);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
