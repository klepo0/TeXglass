'use strict';
// The AI assistant (src/assistant.js + src/agent-tools.js): the droid in the
// corner, the reader's own key, and a model that reads the paper and acts in
// TeXglass (notes, slides, settings) with Undo. The provider is faked here.
// Browser part skipped where Playwright is missing.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { answerHtml, API, PROVIDERS } = require('../src/assistant.js');

let chromium = null;
try { ({ chromium } = require('playwright')); } catch (e) { /* not installed */ }

const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json', '.md': 'text/markdown' };

test('answers: paragraphs, lists, bold, code and maths', () => {
  const html = answerHtml('First **bold** and `x` with $a<b$.\n\n- one\n- two $$M>0$$', (tex, d) => `[${d ? 'D' : 'I'}:${tex}]`);
  assert.match(html, /<p>First <strong>bold<\/strong> and <code>x<\/code> with \[I:a<b\]\.<\/p>/);
  assert.match(html, /<ul><li>one<\/li><li>two \[D:M>0\]<\/li><\/ul>/);
  assert.doesNotMatch(answerHtml('<img src=x onerror=alert(1)>'), /<img/);
});

test('OpenAI-style providers: tool calls and results in their format', async () => {
  const history = [{ role: 'user', content: 'hi' }];
  const seen = [];
  const f = async (url, init) => {
    seen.push({ url, body: JSON.parse(init.body), headers: init.headers });
    return { ok: true, json: async () => ({ choices: [{ finish_reason: 'tool_calls', message: { role: 'assistant', content: null,
      tool_calls: [{ id: 'c1', type: 'function', function: { name: 'go_to', arguments: '{"target":"Lemma 1"}' } }] } }] }) };
  };
  const tools = [{ name: 'go_to', description: 'Go', input_schema: { type: 'object', properties: {} } }];
  const r = await API.openai.call(f, PROVIDERS.openrouter, 'k', 'm', 'sys', tools, history);
  assert.equal(seen[0].url, 'https://openrouter.ai/api/v1/chat/completions');
  assert.equal(seen[0].headers.authorization, 'Bearer k');
  assert.deepEqual(seen[0].body.messages[0], { role: 'system', content: 'sys' });
  assert.equal(seen[0].body.tools[0].function.name, 'go_to');
  assert.deepEqual(r.calls, [{ id: 'c1', name: 'go_to', input: { target: 'Lemma 1' } }]);
  r.push([{ id: 'c1', content: '{"ok":true}' }]);
  assert.deepEqual(history.slice(1), [
    { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'go_to', arguments: '{"target":"Lemma 1"}' } }] },
    { role: 'tool', tool_call_id: 'c1', content: '{"ok":true}' },
  ]);
  // Ollama needs no key
  assert.equal(API.openai.headers('').authorization, undefined);
});

/** A fetch answer that streams `events` (objects, or raw strings) as server-sent events, in small pieces. */
function sse(events, cut = 7) {
  const text = events.map((e) => (typeof e === 'string' ? e : 'event: x\ndata: ' + JSON.stringify(e) + '\n\n')).join('');
  const bytes = new TextEncoder().encode(text);
  let i = 0;
  const body = new ReadableStream({ pull(c) { if (i >= bytes.length) return c.close(); c.enqueue(bytes.slice(i, i + cut)); i += cut; } });
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream; charset=utf-8' } });
}

test('Anthropic streaming: text as it comes, tool input pieced together, blocks kept for the history', async () => {
  const history = [{ role: 'user', content: 'hi' }];
  let sent;
  const f = async (url, init) => {
    sent = JSON.parse(init.body);
    return sse([
      { type: 'message_start', message: { id: 'm1', content: [] } },
      ': keep-alive\n\n',
      { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'sig' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Let me ' } },
      { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'look — $x^2$.' } },
      { type: 'content_block_stop', index: 1 },
      { type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 't1', name: 'go_to', input: {} } },
      { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"target":' } },
      { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '"Lemma 2.1"}' } },
      { type: 'content_block_stop', index: 2 },
      { type: 'message_delta', delta: { stop_reason: 'tool_use' } },
      { type: 'message_stop' },
    ]);
  };
  const seen = [];
  const r = await API.anthropic.call(f, PROVIDERS.anthropic, 'k', 'claude-haiku-5-5', 'sys', [], history, undefined, (t) => seen.push(t));
  assert.equal(sent.stream, true);
  assert.deepEqual(sent.cache_control, { type: 'ephemeral' });
  assert.deepEqual(seen, ['Let me ', 'Let me look — $x^2$.']);
  assert.equal(r.text, 'Let me look — $x^2$.');
  assert.deepEqual(r.calls, [{ id: 't1', name: 'go_to', input: { target: 'Lemma 2.1' } }]);
  assert.deepEqual(history[1], { role: 'assistant', content: [
    { type: 'thinking', thinking: '', signature: 'sig' },
    { type: 'text', text: 'Let me look — $x^2$.' },
    { type: 'tool_use', id: 't1', name: 'go_to', input: { target: 'Lemma 2.1' } },
  ] });
});

test('Anthropic streaming: a fallback part-way keeps only the text before it; a stream error is reported', async () => {
  const history = [];
  const f = async () => sse([
    { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'content_block_start', index: 1, content_block: { type: 'text', text: 'Part' } },
    { type: 'content_block_stop', index: 1 },
    { type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 'x', name: 'go_to', input: {} } },
    { type: 'content_block_stop', index: 2 },
    { type: 'content_block_start', index: 3, content_block: { type: 'fallback', from: { model: 'a' }, to: { model: 'b' } } },
    { type: 'content_block_stop', index: 3 },
    { type: 'content_block_start', index: 4, content_block: { type: 'text', text: 'ly done.' } },
    { type: 'content_block_stop', index: 4 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' } },
    { type: 'message_stop' },
  ]);
  const r = await API.anthropic.call(f, PROVIDERS.anthropic, 'k', 'claude-opus-5-5', 'sys', [], history, undefined, () => {});
  assert.deepEqual(history[0].content.map((b) => b.type), ['text', 'fallback', 'text']);
  assert.deepEqual(r.calls, [], 'a declined model’s tool call does not run');
  // closed before message_stop: a half-sent tool call never runs and nothing goes in the history
  const cutHistory = [];
  const cutOff = async () => sse([
    { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'y', name: 'delete_note', input: {} } },
    { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"id":' } },
  ]);
  await assert.rejects(API.anthropic.call(cutOff, PROVIDERS.anthropic, 'k', 'claude-haiku-5-5', 'sys', [], cutHistory, undefined, () => {}), /closed before the answer was finished/);
  assert.deepEqual(cutHistory, []);
  const cutText = async () => sse([{ choices: [{ index: 0, delta: { content: 'Half' }, finish_reason: null }] }]);
  await assert.rejects(API.openai.call(cutText, PROVIDERS.openai, 'k', 'm', 'sys', [], [], undefined, () => {}), /closed before the answer was finished/);
  const bad = async () => sse([{ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }]);
  await assert.rejects(API.anthropic.call(bad, PROVIDERS.anthropic, 'k', 'claude-haiku-5-5', 'sys', [], [], undefined, () => {}), /Overloaded/);
});

test('OpenAI-style streaming: text and tool calls in pieces, with or without an index', async () => {
  const history = [{ role: 'user', content: 'hi' }];
  let sent;
  const chunk = (delta, finish) => ({ choices: [{ index: 0, delta, finish_reason: finish || null }] });
  const f = async (url, init) => {
    sent = JSON.parse(init.body);
    return sse([
      chunk({ role: 'assistant', content: 'On ' }),
      ': OPENROUTER PROCESSING\n\n',
      chunk({ content: 'it.' }),
      chunk({ tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'go_to', arguments: '' } }] }),
      chunk({ tool_calls: [{ index: 0, function: { arguments: '{"target":' } }] }),
      chunk({ tool_calls: [{ index: 0, function: { arguments: '"§2"}' } }] }),
      // Gemini: a whole call without index, with its thought signature
      chunk({ tool_calls: [{ id: 'c2', type: 'function', function: { name: 'pin', arguments: '{"target":"(1.1)"}' }, extra_content: { google: { thought_signature: 'ts' } } }] }),
      chunk({}, 'tool_calls'),
      'data: [DONE]\n\n',
    ]);
  };
  const seen = [];
  const r = await API.openai.call(f, PROVIDERS.gemini, 'k', 'm', 'sys', [], history, undefined, (t) => seen.push(t));
  assert.equal(sent.stream, true);
  assert.deepEqual(seen, ['On ', 'On it.']);
  assert.equal(r.text, 'On it.');
  assert.deepEqual(r.calls, [{ id: 'c1', name: 'go_to', input: { target: '§2' } }, { id: 'c2', name: 'pin', input: { target: '(1.1)' } }]);
  assert.deepEqual(history[1].tool_calls[1].extra_content, { google: { thought_signature: 'ts' } });
  assert.equal(history[1].content, 'On it.');
});

const DOC = '\\documentclass{article}\n\\title{Smooth bumps}\n\\newtheorem{lemma}{Lemma}[section]\n\\newtheorem{definition}[lemma]{Definition}\n\\newcommand{\\R}{\\mathbb{R}}\n\\begin{document}\n\\maketitle\n\\section{Setting}\n' +
  'Throughout, let $\\Lambda$ denote the height of the bump.\n' +
  '\\begin{definition}\\label{def:nice} A function $g\\colon \\R \\to \\R$ is nice if $g > 0$ everywhere.\\end{definition}\n' +
  '\\begin{equation}\\label{eq:mass} M = \\int_\\R g \\end{equation}\n' +
  '\\section{Bounds}\n\\begin{lemma}[Positive mass]\\label{lem:mass} If $g$ is nice (Definition~\\ref{def:nice}), then $M > 0$.\\end{lemma}\n' +
  '\\begin{proof} The integrand is positive, so by \\eqref{eq:mass} the mass is a positive number bounded below by $\\Lambda$.\\end{proof}\n\\end{document}';

async function serve(page) {
  await page.route('http://texglass.test/**', (route) => {
    const p = new URL(route.request().url()).pathname.replace(/^\//, '') || 'index.html';
    const file = path.join(ROOT, p);
    if (p === 'sw.js' || !fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
    route.fulfill({ body: fs.readFileSync(file), contentType: TYPES[path.extname(p)] || 'application/octet-stream' });
  });
}

/** A fake Anthropic API: each call to /v1/messages gets the next of `replies` (a function of the request body). */
async function fakeClaude(page, replies, calls) {
  await page.route('https://api.anthropic.com/**', async (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' } });
    const cors = { 'access-control-allow-origin': '*' };
    if (req.url().includes('/v1/models')) {
      return route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify({ data: [{ id: 'claude-opus-5-5' }, { id: 'claude-haiku-5-5' }] }) });
    }
    const body = JSON.parse(req.postData());
    calls.push({ body, headers: req.headers() });
    const next = replies.shift();
    const content = next ? next(body) : [{ type: 'text', text: 'Nothing more.' }];
    const stop = content.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn';
    route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify({ id: 'm', type: 'message', role: 'assistant', content, stop_reason: stop }) });
  });
}

test('the assistant: droid in the corner, own key, notes and slides with Undo, Settings hides it', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await serve(page);
    const calls = [];
    const replies = [
      // 1: read the paper, then 2: write a note and 3: make a deck, then 4: answer
      () => [{ type: 'text', text: 'Let me look.' }, { type: 'tool_use', id: 't1', name: 'read_result', input: { result: 'Lemma 2.1' } }],
      () => [{ type: 'tool_use', id: 't2', name: 'add_note', input: { target: 'Lemma 2.1', text: 'Mass is positive: $M>0$.' } },
        { type: 'tool_use', id: 't3', name: 'create_slide_deck', input: { title: 'Bumps talk', slides: [{ title: 'Setting', text: '- $g>0$\n- $M = \\int g$' }, { title: 'Lemma 2.1', text: '$M > 0$' }] } }],
      () => [{ type: 'text', text: 'Done: a note on **Lemma 2.1** and a deck. $M>0$.' }],
      // second question: delete the note, which the reader refuses
      () => [{ type: 'tool_use', id: 't5', name: 'list_notes', input: {} }],
      (body) => {
        const last = body.messages[body.messages.length - 1].content[0];
        const id = JSON.parse(last.content)[0].id;
        return [{ type: 'tool_use', id: 't6', name: 'delete_note', input: { id } }];
      },
      () => [{ type: 'text', text: 'Kept it.' }],
    ];
    await fakeClaude(page, replies, calls);
    await page.goto('http://texglass.test/index.html');
    await page.waitForSelector('#preview h1, #preview h2, #preview .section');
    await page.setInputFiles('#file-input', { name: 'bumps.tex', mimeType: 'text/x-tex', buffer: Buffer.from(DOC) });
    await page.waitForFunction(() => document.querySelectorAll('#preview .theorem').length >= 2);

    // the droid sits in the lower right corner, the note pad above it
    const fab = await page.locator('.tg-ai-fab').boundingBox();
    assert.ok(fab && fab.x + fab.width > 1280 - 70 && fab.y + fab.height > 800 - 90, JSON.stringify(fab));
    const pad = await page.locator('.tg-note-dock').boundingBox();
    if (pad) assert.ok(pad.y + pad.height <= fab.y, 'the note pad is above the droid');

    // first time: the provider form
    await page.click('.tg-ai-fab');
    await page.waitForSelector('.tg-ai-setup:not([hidden])');
    assert.equal(await page.inputValue('.tg-ai-provider'), 'anthropic');
    assert.equal(await page.inputValue('.tg-ai-modelname'), 'claude-opus-5-5');
    await page.fill('.tg-ai-key', 'sk-ant-test');
    await page.dispatchEvent('.tg-ai-key', 'change');
    await page.waitForFunction(() => /2 models/.test(document.querySelector('.tg-ai-models-say').textContent));
    await page.click('.tg-ai-setup button[type="submit"]');
    await page.waitForSelector('.tg-ai-ask:not([hidden])');
    // not remembered: only for this session
    assert.equal(await page.evaluate(() => localStorage.getItem('texglass:ai-key:anthropic')), null);
    assert.equal(await page.evaluate(() => sessionStorage.getItem('texglass:ai-key:anthropic')), 'sk-ant-test');
    assert.equal(await page.textContent('.tg-ai-model'), 'claude-opus-5-5');

    await page.fill('.tg-ai-input', 'Write a note on the lemma and make me slides.');
    await page.press('.tg-ai-input', 'Enter');
    await page.waitForSelector('.tg-ai-bot strong');
    const req = calls[0];
    assert.equal(req.headers['x-api-key'], 'sk-ant-test');
    assert.equal(req.headers['anthropic-dangerous-direct-browser-access'], 'true');
    assert.equal(req.body.model, 'claude-opus-5-5');
    assert.match(req.body.system, /Smooth bumps/);
    assert.ok(req.body.tools.some((x) => x.name === 'add_note') && req.body.tools.some((x) => x.name === 'create_slide_deck'));
    // the tool read the lemma and its proof
    const read = JSON.parse(calls[1].body.messages[2].content[0].content);
    assert.match(read.name, /Lemma 2\.1/);
    assert.match(read.statement, /\$M > 0\$/);
    assert.match(read.proof, /integrand is positive/);
    assert.ok(read.uses.some((u) => /Definition 1\.1/.test(u)), JSON.stringify(read.uses));
    // both results went back in one message
    const results = calls[2].body.messages[4].content;
    assert.deepEqual(results.map((r) => r.tool_use_id), ['t2', 't3']);
    assert.ok(results.every((r) => !r.is_error), JSON.stringify(results));

    // the note is in the margin, the deck in the slide builder
    assert.equal(await page.locator('.tg-ai-act').count(), 2);
    const notes = await page.evaluate(() => window.TeXglassViewer.notes().map((n) => n.note));
    assert.deepEqual(notes, ['Mass is positive: $M>0$.']);
    await page.waitForSelector('.tg-sb:not([hidden])');
    const decks = await page.evaluate(() => {
      const k = Object.keys(localStorage).find((x) => x.startsWith('texglass:slide-outlines:'));
      return JSON.parse(localStorage.getItem(k));
    });
    assert.equal(decks.find((d) => d.title === 'Bumps talk').slides.length, 2);
    assert.ok(await page.locator('.tg-ai-bot .katex').count() >= 1, 'maths in the answer');

    // Undo the deck
    await page.locator('.tg-ai-act', { hasText: 'Bumps talk' }).locator('.tg-ai-undo').click();
    const left = await page.evaluate(() => {
      const k = Object.keys(localStorage).find((x) => x.startsWith('texglass:slide-outlines:'));
      return JSON.parse(localStorage.getItem(k) || '[]').filter((d) => d.title === 'Bumps talk').length;
    });
    assert.equal(left, 0);

    // Undo never overwrites a newer edit: the reader rewrote the note since
    await page.evaluate(() => {
      const m = window.TeXglassViewer.margin();
      m.setNoteText(m.notes()[0].id, 'My own words.');
    });
    await page.locator('.tg-ai-act', { hasText: 'Added a note' }).locator('.tg-ai-undo').click();
    assert.equal(await page.textContent('.tg-ai-act .tg-ai-undo >> nth=0'), 'Can’t undo');
    assert.match(await page.textContent('.tg-ai-why'), /changed since/);
    assert.deepEqual(await page.evaluate(() => window.TeXglassViewer.notes().map((n) => n.note)), ['My own words.']);

    // the reader's notes go to the provider only once they agree; deleting asks too
    await page.fill('.tg-ai-input', 'Delete that note.');
    await page.click('.tg-ai-send');
    await page.waitForSelector('.tg-ai-confirm');
    assert.match(await page.textContent('.tg-ai-confirm p'), /asks to read your highlights and margin notes in this paper\. Send them to Anthropic for this chat\?/);
    assert.equal(await page.textContent('.tg-ai-confirm [data-yes]'), 'Share');
    await page.click('.tg-ai-confirm [data-yes]');
    await page.waitForSelector('.tg-ai-confirm >> nth=1');
    assert.match(await page.textContent('.tg-ai-confirm >> nth=1 >> p'), /Delete the note “My own words/);
    await page.click('.tg-ai-confirm >> nth=1 >> [data-no]');
    await page.waitForFunction(() => /Kept it/.test(document.querySelector('.tg-ai-log').textContent));
    const refused = calls[calls.length - 1].body.messages.at(-1).content[0];
    assert.equal(refused.is_error, true);
    assert.equal(await page.evaluate(() => window.TeXglassViewer.notes().length), 1);
    // and the history kept the right shape: user, assistant, user(tool results)…
    const roles = calls[calls.length - 1].body.messages.map((m) => m.role).join(',');
    assert.equal(roles, 'user,assistant,user,assistant,user,assistant,user,assistant,user,assistant,user');

    // Escape closes; Settings hides the droid, and it stays hidden
    await page.keyboard.press('Escape');
    await page.waitForSelector('.tg-ai', { state: 'hidden' });
    await page.click('#settings');
    await page.locator('.features-dialog [data-id="assistant"]').uncheck();
    await page.click('.features-done');
    assert.equal(await page.isVisible('.tg-ai-fab'), false);
    assert.equal(await page.evaluate(() => document.body.classList.contains('tg-ai-on')), false);
    await page.reload();
    await page.waitForSelector('#preview h1, #preview h2, #preview .section');
    assert.equal(await page.isVisible('.tg-ai-fab'), false);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('the assistant: an answer stops when another paper opens; notes are not shared without a yes', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await serve(page);
    let release;
    const held = new Promise((r) => { release = r; });
    const calls = [];
    const replies = [
      // held while the reader opens another paper
      async () => { await held; return [{ type: 'tool_use', id: 'h1', name: 'add_note', input: { target: 'Lemma 2.1', text: 'Written into the wrong paper?' } }]; },
      () => [{ type: 'tool_use', id: 'n1', name: 'list_notes', input: {} }],
      () => [{ type: 'text', text: 'All right, without your notes.' }],
    ];
    await page.route('https://api.anthropic.com/**', async (route) => {
      const body = JSON.parse(route.request().postData());
      calls.push(body);
      const content = await replies.shift()(body);
      route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, contentType: 'application/json',
        body: JSON.stringify({ content, stop_reason: content.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn' }) });
    });
    await page.addInitScript(() => {
      sessionStorage.setItem('texglass:ai-key:anthropic', 'sk-ant-test');
      localStorage.setItem('texglass:coach', '1');
    });
    await page.goto('http://texglass.test/index.html');
    await page.waitForSelector('#preview h1, #preview h2, #preview .section');
    await page.setInputFiles('#file-input', { name: 'bumps.tex', mimeType: 'text/x-tex', buffer: Buffer.from(DOC) });
    await page.waitForFunction(() => document.querySelectorAll('#preview .theorem').length >= 2);
    // a note of the reader's own in paper A
    await page.evaluate(() => window.TeXglassViewer.margin().writeNote({ el: document.querySelector('#preview .theorem'), text: 'Secret study note.' }));

    await page.click('.tg-ai-fab');
    await page.fill('.tg-ai-input', 'Note the lemma.');
    await page.press('.tg-ai-input', 'Enter');
    await page.waitForFunction(() => document.querySelector('.tg-ai-wait'));
    // paper B opens while the answer is on its way
    const OTHER = DOC.replace('Smooth bumps', 'Other paper').replace('Positive mass', 'Other lemma');
    await page.setInputFiles('#file-input', { name: 'other.tex', mimeType: 'text/x-tex', buffer: Buffer.from(OTHER) });
    await page.waitForFunction(() => document.title.startsWith('Other paper'));
    release();
    await page.waitForFunction(() => !document.querySelector('.tg-ai-wait'));
    await page.waitForTimeout(200);
    assert.deepEqual(await page.evaluate(() => window.TeXglassViewer.notes()), [], 'nothing written into paper B');
    assert.equal(calls.length, 1, 'no second request with the old history');
    assert.match(await page.textContent('.tg-ai-log'), /Another paper is open/);

    // a new chat about B: notes asked for, the reader says no, nothing of them leaves
    await page.fill('.tg-ai-input', 'Explain this lemma.');
    await page.press('.tg-ai-input', 'Enter');
    await page.waitForSelector('.tg-ai-confirm');
    await page.click('.tg-ai-confirm [data-no]');
    await page.waitForFunction(() => /without your notes/.test(document.querySelector('.tg-ai-log').textContent));
    assert.equal(calls[1].messages.length, 1, 'the new chat has only its own question');
    assert.match(calls[1].system, /Other paper/);
    const refused = calls[2].messages.at(-1).content[0];
    assert.equal(refused.is_error, true);
    assert.match(refused.content, /chose not to share/);
    assert.doesNotMatch(JSON.stringify(calls), /Secret study note/);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('the assistant: an answer stops when a new document opens under the same notes key', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await serve(page);
    let release;
    const held = new Promise((r) => { release = r; });
    const calls = [];
    await page.route('https://api.anthropic.com/**', async (route) => {
      calls.push(JSON.parse(route.request().postData()));
      await held;
      const content = [{ type: 'tool_use', id: 'h1', name: 'add_note', input: { target: 'Lemma 2.1', text: 'Written into the replacement?' } }];
      route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, contentType: 'application/json', body: JSON.stringify({ content, stop_reason: 'tool_use' }) });
    });
    await page.addInitScript(() => {
      sessionStorage.setItem('texglass:ai-key:anthropic', 'sk-ant-test');
      localStorage.setItem('texglass:coach', '1');
    });
    await page.goto('http://texglass.test/index.html');
    await page.waitForSelector('#preview h1, #preview h2, #preview .section');
    await page.setInputFiles('#file-input', { name: 'bumps.tex', mimeType: 'text/x-tex', buffer: Buffer.from(DOC) });
    await page.waitForFunction(() => document.querySelectorAll('#preview .theorem').length >= 2);
    await page.click('.tg-ai-fab');
    await page.fill('.tg-ai-input', 'Note the lemma.');
    await page.press('.tg-ai-input', 'Enter');
    await page.waitForFunction(() => document.querySelector('.tg-ai-wait'));
    // same file name and \title, so the same notes key, but different content
    const SAME = DOC.replace('Positive mass', 'Changed lemma').replace('the height of the bump', 'something else');
    await page.setInputFiles('#file-input', { name: 'bumps.tex', mimeType: 'text/x-tex', buffer: Buffer.from(SAME) });
    await page.waitForFunction(() => /Changed lemma/.test(document.getElementById('preview').textContent));
    release();
    await page.waitForFunction(() => !document.querySelector('.tg-ai-wait'));
    await page.waitForTimeout(200);
    assert.deepEqual(await page.evaluate(() => window.TeXglassViewer.notes()), [], 'nothing written into the new document');
    assert.equal(calls.length, 1, 'no follow-up request');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('the assistant: an answer stops when the file is reloaded from disk; the chat goes on', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await serve(page);
    let release;
    const held = new Promise((r) => { release = r; });
    const calls = [];
    const replies = [
      async () => { await held; return [{ type: 'tool_use', id: 'h1', name: 'add_note', input: { target: 'Lemma 2.1', text: 'Written into the reloaded text?' } }]; },
      () => [{ type: 'text', text: 'Read the new version.' }],
    ];
    await page.route('https://api.anthropic.com/**', async (route) => {
      calls.push(JSON.parse(route.request().postData()));
      const content = await replies.shift()();
      route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, contentType: 'application/json',
        body: JSON.stringify({ content, stop_reason: content.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn' }) });
    });
    await page.addInitScript(() => {
      sessionStorage.setItem('texglass:ai-key:anthropic', 'sk-ant-test');
      localStorage.setItem('texglass:coach', '1');
    });
    await page.goto('http://texglass.test/index.html');
    await page.waitForSelector('#preview h1, #preview h2, #preview .section');
    // a watched file (File System Access handle), as Open gives in Chrome
    await page.evaluate((text) => {
      window.disk = { text, mod: 1 };
      return window.TeXglassViewer.openHandle({ name: 'bumps.tex', getFile: async () => new File([window.disk.text], 'bumps.tex', { lastModified: window.disk.mod }) });
    }, DOC);
    await page.waitForFunction(() => document.querySelectorAll('#preview .theorem').length >= 2);
    await page.click('.tg-ai-fab');
    await page.fill('.tg-ai-input', 'Note the lemma.');
    await page.press('.tg-ai-input', 'Enter');
    await page.waitForFunction(() => document.querySelector('.tg-ai-wait'));
    // the file changes on disk; the viewer reloads it
    await page.evaluate((text) => { window.disk = { text, mod: 2 }; }, DOC.replace('Positive mass', 'Revised lemma'));
    await page.waitForFunction(() => /Revised lemma/.test(document.getElementById('preview').textContent), null, { timeout: 5000 });
    release();
    await page.waitForFunction(() => !document.querySelector('.tg-ai-wait'));
    await page.waitForTimeout(200);
    assert.deepEqual(await page.evaluate(() => window.TeXglassViewer.notes()), [], 'nothing written into the reloaded text');
    assert.equal(calls.length, 1, 'no follow-up request');
    assert.match(await page.textContent('.tg-ai-log'), /text changed/);
    // the same chat goes on, about the new text
    await page.fill('.tg-ai-input', 'Try again.');
    await page.press('.tg-ai-input', 'Enter');
    await page.waitForFunction(() => /Read the new version/.test(document.querySelector('.tg-ai-log').textContent));
    assert.match(await page.textContent('.tg-ai-log'), /Note the lemma\./, 'the chat was not cleared');
    assert.deepEqual(calls[1].messages.map((m) => m.content), ['Try again.'], 'the stopped question was dropped, the new one sent');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('the assistant: an answer stops when the source is edited in the reader', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await serve(page);
    let release;
    const held = new Promise((r) => { release = r; });
    const calls = [];
    await page.route('https://api.anthropic.com/**', async (route) => {
      calls.push(JSON.parse(route.request().postData()));
      await held;
      const content = [{ type: 'tool_use', id: 'h1', name: 'add_note', input: { target: 'Lemma 2.1', text: 'About the old conclusion.' } }];
      route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, contentType: 'application/json', body: JSON.stringify({ content, stop_reason: 'tool_use' }) });
    });
    await page.addInitScript(() => {
      sessionStorage.setItem('texglass:ai-key:anthropic', 'sk-ant-test');
      localStorage.setItem('texglass:coach', '1');
    });
    await page.goto('http://texglass.test/index.html');
    await page.waitForSelector('#preview h1, #preview h2, #preview .section');
    await page.setInputFiles('#file-input', { name: 'bumps.tex', mimeType: 'text/x-tex', buffer: Buffer.from(DOC) });
    await page.waitForFunction(() => document.querySelectorAll('#preview .theorem').length >= 2);
    await page.click('.tg-ai-fab');
    await page.fill('.tg-ai-input', 'Note the lemma.');
    await page.press('.tg-ai-input', 'Enter');
    await page.waitForFunction(() => document.querySelector('.tg-ai-wait'));
    // the reader edits the lemma in Edit mode, then goes back to Preview
    await page.evaluate(() => window.TeXglassViewer.setMode('edit'));
    await page.locator('#preview .theorem', { hasText: 'Positive mass' }).click();
    const edit = page.locator('#preview textarea');
    await edit.fill((await edit.inputValue()).replace('then $M > 0$', 'then $M \\geq 0$'));
    await page.waitForFunction(() => /M \\geq 0/.test(window.TeXglassViewer.source()));
    await page.evaluate(() => window.TeXglassViewer.setMode('preview'));
    release();
    await page.waitForFunction(() => !document.querySelector('.tg-ai-wait'));
    await page.waitForTimeout(200);
    assert.deepEqual(await page.evaluate(() => window.TeXglassViewer.notes()), [], 'no note on the revised lemma');
    assert.equal(calls.length, 1, 'no follow-up request');
    assert.match(await page.textContent('.tg-ai-log'), /text changed/);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('the assistant: enlarged to a side panel beside the paper, resizable, remembered; full screen on a phone', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await serve(page);
    await page.addInitScript(() => {
      sessionStorage.setItem('texglass:ai-key:anthropic', 'sk-ant-test');
      localStorage.setItem('texglass:coach', '1');
    });
    await page.goto('http://texglass.test/index.html');
    await page.waitForSelector('#preview h1, #preview h2, #preview .section');
    await page.setInputFiles('#file-input', { name: 'bumps.tex', mimeType: 'text/x-tex', buffer: Buffer.from(DOC) });
    await page.waitForFunction(() => document.querySelectorAll('#preview .theorem').length >= 2);
    const paneWidth = () => page.evaluate(() => document.getElementById('preview').closest('.pane').getBoundingClientRect().width);
    if (await page.isVisible('#toc-pane')) await page.click('#toc-close');
    const before = await paneWidth();
    await page.locator('.tg-note-dock-grip').focus();
    await page.keyboard.press('ArrowLeft');

    await page.click('.tg-ai-fab');
    await page.waitForSelector('.tg-ai-ask:not([hidden])');
    assert.equal(await page.getAttribute('.tg-ai-wide', 'aria-label'), 'Open as a side panel');
    await page.fill('.tg-ai-input', 'half-typed');
    await page.click('.tg-ai-wide');
    // a column at the right of the paper, full height; the paper made room for it
    assert.equal(await page.evaluate(() => document.querySelector('.tg-ai').parentElement.id), 'panes');
    const box = await page.locator('.tg-ai').boundingBox();
    assert.ok(Math.abs(box.x + box.width - 1280) <= 1, JSON.stringify(box));
    assert.ok(Math.abs(box.width - 400) <= 1, 'default width 400px: ' + box.width);
    const panes = await page.locator('#panes').boundingBox();
    assert.ok(Math.abs(box.y - panes.y) <= 1 && Math.abs(box.height - panes.height) <= 1, 'as tall as the side panel row');
    assert.ok(await paneWidth() < before - 350, 'the paper is narrower, not covered');
    assert.equal(await page.getAttribute('.tg-ai-wide', 'aria-pressed'), 'true');
    assert.equal(await page.getAttribute('.tg-ai', 'role'), 'complementary');
    assert.equal(await page.inputValue('.tg-ai-input'), 'half-typed', 'the chat moved with its draft');
    assert.equal(await page.isVisible('.tg-ai-fab'), false, 'the droid steps aside');
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.tg-note-dock')).visibility), 'visible');

    // drag the divider wider; arrow keys; remembered
    const grip = await page.locator('.tg-ai-resizer').boundingBox();
    await page.mouse.move(grip.x + grip.width / 2, grip.y + 200);
    await page.mouse.down();
    await page.mouse.move(grip.x + grip.width / 2 - 100, grip.y + 200, { steps: 5 });
    await page.mouse.up();
    const wider = (await page.locator('.tg-ai').boundingBox()).width;
    assert.ok(Math.abs(wider - 500) <= 3, 'dragged to ~500px: ' + wider);
    await page.focus('.tg-ai-resizer');
    await page.keyboard.press('ArrowRight');
    const w = Number(await page.evaluate(() => localStorage.getItem('texglass:ai-width')));
    assert.ok(Math.abs(w - (wider - 20)) <= 3, 'arrow key narrows and saves: ' + w);

    // a narrower window: the panel shrinks to fit (60%), the saved width stays for a wider one
    await page.setViewportSize({ width: 800, height: 800 });
    await page.waitForFunction(() => Math.abs(document.querySelector('.tg-ai').getBoundingClientRect().width - 480) <= 1);
    assert.ok(Math.abs(Number(await page.evaluate(() => localStorage.getItem('texglass:ai-width'))) - w) <= 1);
    const shift = await page.evaluate(() => parseFloat(document.body.style.getPropertyValue('--tg-ai-dock')));
    assert.ok(shift >= 480 && shift <= 490, 'the floating buttons follow: ' + shift);
    // the note pad moves by its corner (no transform), so its handle keeps working
    const dock = await page.evaluate(() => { const d = document.querySelector('.tg-note-dock'); return { t: getComputedStyle(d).translate, right: innerWidth - d.getBoundingClientRect().right }; });
    assert.equal(dock.t, 'none');
    assert.ok(Math.abs(dock.right - shift - 14) <= 1, JSON.stringify(dock));
    // A moved note pad still stays left of the chat. At 1024px the Contents
    // and scratch pad can leave too little room, without changing the preference.
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.waitForFunction(() => {
      const $ = (s) => document.querySelector(s);
      return $('.tg-note-dock').getBoundingClientRect().right <= $('.tg-ai').getBoundingClientRect().left;
    });
    if (!(await page.isVisible('#toc-pane'))) await page.click('#toc-toggle');
    await page.click('#scratch');
    await page.waitForFunction(() => document.querySelector('.tg-ai').classList.contains('tg-ai-overlay'));
    const send = await page.locator('.tg-ai-send').boundingBox();
    assert.ok(send.x + send.width <= 1024);
    assert.ok(await paneWidth() > 0);
    assert.equal(await page.inputValue('.tg-ai-input'), 'half-typed');
    assert.equal(Number(await page.evaluate(() => localStorage.getItem('texglass:ai-width'))), w);
    await page.click('#scratch');
    await page.click('#toc-close');
    await page.setViewportSize({ width: 800, height: 800 });
    await page.waitForFunction(() => document.querySelector('.tg-ai').classList.contains('tg-ai-docked'));
    // a reload in the small window keeps the saved width for later too
    await page.reload();
    await page.waitForSelector('#preview h1, #preview h2, #preview .section');
    await page.click('.tg-ai-fab');
    await page.waitForFunction(() => Math.abs(document.querySelector('.tg-ai').getBoundingClientRect().width - 480) <= 1);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.waitForFunction((w) => Math.abs(document.querySelector('.tg-ai').getBoundingClientRect().width - w) <= 2, w);
    await page.click('.tg-ai-close');

    // closing hid the column and the divider; reopening comes back docked, same width
    assert.equal(await page.isVisible('.tg-ai-resizer'), false);
    assert.ok(Math.abs(await paneWidth() - before) <= 2, 'the paper gets its width back');
    await page.reload();
    await page.waitForSelector('#preview h1, #preview h2, #preview .section');
    await page.click('.tg-ai-fab');
    assert.equal(await page.evaluate(() => document.querySelector('.tg-ai').parentElement.id), 'panes');
    assert.ok(Math.abs((await page.locator('.tg-ai').boundingBox()).width - w) <= 2);

    // on a phone: the whole screen
    await page.setViewportSize({ width: 390, height: 760 });
    await page.waitForFunction(() => document.querySelector('.tg-ai').classList.contains('tg-ai-full'));
    const full = await page.locator('.tg-ai').boundingBox();
    assert.ok(full.x <= 1 && full.y <= 1 && full.width >= 389 && full.height >= 759, JSON.stringify(full));
    assert.equal(await page.getAttribute('.tg-ai-wide', 'aria-label'), 'Back to a small window');
    // and back to the small window (the bottom sheet there)
    await page.click('.tg-ai-wide');
    const sheet = await page.locator('.tg-ai').boundingBox();
    assert.ok(sheet.y > 100 && sheet.height < 760 * 0.8, JSON.stringify(sheet));
    assert.equal(await page.getAttribute('.tg-ai-wide', 'aria-label'), 'Full screen');
    assert.equal(await page.evaluate(() => localStorage.getItem('texglass:ai-docked')), '');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('askAI → Ask assistant: the passage prompt goes to the assistant chat, only once it is set up', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await serve(page);
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => Promise.resolve() } });
      window.opened = [];
      window.open = (url) => { window.opened.push(url); return null; };
    });
    const calls = [];
    await fakeClaude(page, [
      () => [
        { type: 'tool_use', id: 'proof', name: 'read_result', input: { result: 'Lemma 2.1' } },
        { type: 'tool_use', id: 'section', name: 'read_section', input: { section: 'Bounds' } },
      ],
      (body) => {
        const [data, section] = body.messages.at(-1).content.map((block) => JSON.parse(block.content));
        return [{ type: 'text', text: 'It is positive because $g>0$. [[source:' + data.proofSource + ']] See [[source:' + section.source + ']]. [[source:S999]]' }];
      },
    ], calls);
    await page.goto('http://texglass.test/index.html');
    await page.waitForSelector('#preview h1, #preview h2, #preview .section');
    await page.setInputFiles('#file-input', { name: 'bumps.tex', mimeType: 'text/x-tex', buffer: Buffer.from(DOC) });
    await page.waitForFunction(() => document.querySelectorAll('#preview .theorem').length >= 2);

    const select = () => page.evaluate(() => {
      const walker = document.createTreeWalker(document.getElementById('preview'), NodeFilter.SHOW_TEXT);
      let n = walker.nextNode();
      while (n && !n.nodeValue.includes('If ')) n = walker.nextNode();
      let e = n;
      while (e && !e.nodeValue.includes('then')) e = walker.nextNode();
      const r = document.createRange();
      r.setStart(n, n.nodeValue.indexOf('If '));
      r.setEnd(e, e.nodeValue.indexOf('then') + 4);
      n.parentElement.scrollIntoView({ block: 'center' });
      getSelection().removeAllRanges();
      getSelection().addRange(r);
      n.parentElement.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerType: 'mouse' }));
    });

    // no key yet: askAI has only Claude, ChatGPT and Copy
    await select();
    await page.waitForSelector('.tg-hlbar:not([hidden])');
    await page.click('.tg-hlbar-ask');
    await page.waitForSelector('.tg-askai:not([hidden])');
    assert.equal(await page.isVisible('.tg-askai-assistant'), false);
    await page.keyboard.press('Escape');

    // set up the assistant with a key
    await page.click('.tg-ai-fab');
    await page.waitForSelector('.tg-ai-setup:not([hidden])');
    await page.fill('.tg-ai-key', 'sk-ant-test');
    await page.click('.tg-ai-setup button[type="submit"]');
    await page.waitForSelector('.tg-ai-ask:not([hidden])');
    await page.click('.tg-ai-close');

    // now askAI offers it, and it sends the whole prompt with the chosen question
    await select();
    await page.waitForSelector('.tg-hlbar:not([hidden])');
    await page.click('.tg-hlbar-ask');
    await page.waitForSelector('.tg-askai-assistant:not([hidden])');
    await page.click('.tg-askai [data-q="why"]');
    await page.click('.tg-askai-assistant');
    await page.waitForSelector('.tg-askai', { state: 'hidden' });
    await page.waitForSelector('.tg-ai:not([hidden])');
    await page.waitForFunction(() => /positive because/.test(document.querySelector('.tg-ai-log').textContent));
    assert.equal(calls.length, 2);
    const sent = calls[0].body.messages[0].content;
    const text = typeof sent === 'string' ? sent : sent.map((b) => b.text || '').join('');
    assert.match(text, /The passage:\n"""\n.*If .*nice/s);
    assert.match(text, /Definitions it relies on:\n- Definition 1\.1/);
    assert.match(text, /My question: Why is this true\?/);
    assert.match(text, /selected passage above has source ID S1/);
    // the chat shows a short line, not the whole prompt
    const shown = await page.textContent('.tg-ai-user');
    assert.match(shown, /^askAI · Why is it true\?\n“If /);
    assert.doesNotMatch(shown, /Definitions it relies on/);
    assert.deepEqual(await page.evaluate(() => window.opened), []);

    // An invented ID is not a link. A genuine link opens a folded proof and
    // the paper's Back control returns to the same answer at a phone viewport.
    assert.equal(await page.locator('.tg-ai-source').count(), 2);
    const proofSource = page.getByRole('button', { name: /Proof of Lemma 2\.1/ });
    await page.click('.tg-ai-close');
    const proof = page.locator('#preview .proof');
    await proof.locator('.fold-toggle').click();
    assert.match(await proof.getAttribute('class'), /\bfolded\b/);
    await page.setViewportSize({ width: 390, height: 760 });
    await page.click('.tg-ai-fab');
    await proofSource.click();
    await page.waitForSelector('.tg-ai', { state: 'hidden' });
    assert.doesNotMatch(await proof.getAttribute('class'), /\bfolded\b/);
    await page.click('.tg-history-back');
    await page.waitForSelector('.tg-ai:not([hidden])');
    assert.equal(await proofSource.evaluate((el) => el === document.activeElement), true);

    await page.click('.tg-ai-save-answer');
    const editor = page.locator('.tg-mnote-editor textarea');
    await editor.waitFor();
    const draft = await editor.inputValue();
    assert.match(draft, /positive because \$g>0\$/);
    assert.match(draft, /\[Lemma 2\.1.*\]\(#tg-label:lem%3Amass\)/);
    assert.match(draft, /Bounds/);
    assert.equal((draft.match(/\]\(#/g) || []).length, 1, 'the unlabelled section remains plain text');
    assert.doesNotMatch(draft, /S999/);
    assert.equal(await page.evaluate(() => window.TeXglassViewer.notes().length), 0);
    await page.click('.tg-mnote-cancel');
    await page.waitForSelector('.tg-ai:not([hidden])');
    assert.equal(await page.evaluate(() => window.TeXglassViewer.notes().length), 0);
    await page.click('.tg-ai-save-answer');
    await editor.fill(draft.replace('$g>0$', 'the integrand is positive') + '\nMy own wording.');
    await page.click('.tg-mnote-save');
    await page.waitForFunction(() => window.TeXglassViewer.notes()[0]?.note.includes('My own wording.'));
    assert.match(await page.evaluate(() => window.TeXglassViewer.notes()[0].anchor.quote), /If .*nice/);
    await page.click('.tg-ai-close');
    assert.equal(await page.evaluate(() => window.TeXglassViewer.margin().openNotes()), true);
    const noteSource = page.locator('.tg-note-list [data-tg-note-source]');
    await noteSource.first().waitFor();
    assert.match(await noteSource.first().textContent(), /Lemma 2\.1/);
    // The link sits above the row's Go to passage area and opens the cited result.
    const currentId = () => page.evaluate(() => window.TeXglassViewer.labels()['lem:mass']?.id);
    const targetId = await currentId();
    await noteSource.first().click();
    await page.waitForFunction((id) => document.getElementById(id)?.classList.contains('flash'), targetId, { timeout: 3000 });

    // After a same-paper revision, the original ID now belongs to a different
    // result. The saved link must follow the original LaTeX label instead.
    const revised = DOC.replace('\\begin{lemma}[Positive mass]',
      '\\begin{lemma}[Different result] A new statement.\\end{lemma}\n\\begin{lemma}[Positive mass]');
    await page.evaluate((text) => window.TeXglassViewer.reshow(text), revised);
    await page.waitForFunction(() => /Different result/.test(document.getElementById('preview').textContent));
    const movedId = await currentId();
    assert.notEqual(movedId, targetId);
    assert.match(await page.locator('#' + targetId).textContent(), /Different result/);
    await noteSource.first().click();
    await page.waitForFunction((id) => document.getElementById(id)?.classList.contains('flash'), movedId, { timeout: 3000 });
    assert.match(await page.locator('#' + movedId).textContent(), /Positive mass/);

    // Removing that label must not retarget the note, even though the theorem
    // still renders with the same temporary ID.
    await page.evaluate((text) => window.TeXglassViewer.reshow(text), revised.replace('\\label{lem:mass}', ''));
    await page.waitForFunction(() => !window.TeXglassViewer.labels()['lem:mass'] &&
      !document.querySelector('.tg-note-list [data-tg-note-source]'));
    assert.match(await page.locator('.tg-note-list-content').textContent(), /Positive mass/);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('the assistant: answers appear as they are written, and Stop keeps what came', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await serve(page);
    // the provider, faked in the page: each answer is a stream the test writes to piece by piece
    await page.addInitScript(() => {
      sessionStorage.setItem('texglass:ai-key:anthropic', 'sk-ant-test');
      const real = window.fetch;
      window.__calls = 0;
      window.fetch = (url, init) => {
        if (!String(url).startsWith('https://api.anthropic.com/')) return real(url, init);
        window.__calls++;
        const enc = new TextEncoder();
        let ctl;
        const body = new ReadableStream({ start(c) { ctl = c; } });
        window.__push = (ev) => ctl.enqueue(enc.encode('event: x\ndata: ' + JSON.stringify(ev) + '\n\n'));
        window.__end = () => ctl.close();
        init.signal?.addEventListener('abort', () => { try { ctl.error(new DOMException('The user aborted a request.', 'AbortError')); } catch (e) { /* closed */ } });
        return Promise.resolve(new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }));
      };
    });
    await page.goto('http://texglass.test/index.html');
    await page.waitForSelector('#preview h1, #preview h2, #preview .section');
    await page.setInputFiles('#file-input', { name: 'bumps.tex', mimeType: 'text/x-tex', buffer: Buffer.from(DOC) });
    await page.waitForFunction(() => document.querySelectorAll('#preview .theorem').length >= 2);
    await page.click('.tg-ai-fab');
    await page.waitForSelector('.tg-ai-ask:not([hidden])');

    await page.fill('.tg-ai-input', 'Why is the mass positive?');
    await page.press('.tg-ai-input', 'Enter');
    await page.waitForFunction(() => window.__calls === 1);
    await page.waitForSelector('.tg-ai-wait');
    const text = (s) => ({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: s } });
    await page.evaluate(() => window.__push({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }));
    await page.evaluate((ev) => window.__push(ev), text('Because the integrand is positive, so $M'));
    await page.waitForSelector('.tg-ai-live');
    // a formula still being written is held back, not shown as raw TeX
    assert.equal((await page.textContent('.tg-ai-live')).trim(), 'Because the integrand is positive, so');
    assert.equal(await page.getAttribute('.tg-ai-log', 'aria-busy'), 'true');
    assert.equal(await page.locator('.tg-ai-wait').count(), 0, 'the dots give way to the answer');
    await page.evaluate((ev) => window.__push(ev), text(' > 0$ by **Lemma 2.1**.'));
    await page.waitForFunction(() => document.querySelector('.tg-ai-live .katex'));
    await page.evaluate(() => {
      window.__push({ type: 'content_block_stop', index: 0 });
      window.__push({ type: 'message_delta', delta: { stop_reason: 'end_turn' } });
      window.__push({ type: 'message_stop' });
      window.__end();
    });
    await page.waitForSelector('.tg-ai-bot strong');
    assert.equal(await page.locator('.tg-ai-live').count(), 0);
    assert.equal(await page.locator('.tg-ai-bot').count(), 1, 'the finished answer replaces the one being written');
    assert.equal(await page.getAttribute('.tg-ai-log', 'aria-busy'), null);
    assert.match(await page.textContent('.tg-ai-bot'), /by Lemma 2\.1\./);

    // Stop part-way: what came stays, the chat says Stopped, and the next question goes out without it
    await page.fill('.tg-ai-input', 'And the bound?');
    await page.press('.tg-ai-input', 'Enter');
    await page.waitForFunction(() => window.__calls === 2);
    await page.evaluate((ev) => {
      window.__push({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
      window.__push(ev);
    }, text('It is bounded below by'));
    await page.waitForSelector('.tg-ai-live');
    await page.click('.tg-ai-stop');
    await page.waitForSelector('.tg-ai-partial');
    assert.match(await page.textContent('.tg-ai-partial'), /bounded below by/);
    assert.equal(await page.locator('.tg-ai-live').count(), 0);
    assert.match(await page.locator('.tg-ai-error').last().textContent(), /^Stopped\.$/);
    assert.ok(await page.isVisible('.tg-ai-send'));
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('on a phone: the key, provider, model and message fields are 16px, so iOS does not zoom in on them', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const { devices } = require('playwright');
    const ctx = await browser.newContext(devices['iPhone 13']);
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await serve(page);
    await fakeClaude(page, [], []);
    await page.goto('http://texglass.test/index.html');
    await page.waitForSelector('#preview h1, #preview h2, #preview .section');
    await page.setInputFiles('#file-input', { name: 'bumps.tex', mimeType: 'text/x-tex', buffer: Buffer.from(DOC) });
    await page.waitForFunction(() => document.querySelectorAll('#preview .theorem').length >= 2);
    await page.tap('.tg-ai-fab');
    await page.waitForSelector('.tg-ai-setup:not([hidden])');
    const size = (sel) => page.$eval(sel, (el) => parseFloat(getComputedStyle(el).fontSize));
    for (const sel of ['.tg-ai-key', '.tg-ai-provider', '.tg-ai-modelname']) {
      assert.ok(await size(sel) >= 16, sel + ' is ' + await size(sel) + 'px');
    }
    await page.tap('.tg-ai-key');
    assert.equal(await page.evaluate(() => document.activeElement.className), 'tg-ai-key');
    // save the (fake) key so the message box shows, then check that box as the reader sees it
    await page.fill('.tg-ai-key', 'sk-ant-test');
    await page.dispatchEvent('.tg-ai-key', 'change');
    await page.waitForFunction(() => /2 models/.test(document.querySelector('.tg-ai-models-say').textContent));
    await page.tap('.tg-ai-setup button[type="submit"]');
    await page.waitForSelector('.tg-ai-ask:not([hidden])');
    assert.ok(await page.isVisible('.tg-ai-input'));
    assert.ok(await size('.tg-ai-input') >= 16, '.tg-ai-input is ' + await size('.tg-ai-input') + 'px');
    await page.tap('.tg-ai-input');
    assert.equal(await page.evaluate(() => document.activeElement.className), 'tg-ai-input');
    // Send stays on screen beside the larger box
    const send = await page.locator('.tg-ai-ask button[type="submit"]').boundingBox();
    const vw = page.viewportSize().width;
    assert.ok(send && send.x >= 0 && send.x + send.width <= vw, JSON.stringify(send));
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('on a laptop the assistant keeps its smaller field text', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await serve(page);
    await page.goto('http://texglass.test/index.html');
    await page.waitForSelector('#preview h1, #preview h2, #preview .section');
    await page.click('.tg-ai-fab');
    await page.waitForSelector('.tg-ai-setup:not([hidden])');
    assert.equal(await page.$eval('.tg-ai-key', (el) => getComputedStyle(el).fontSize), '13.5px');
  } finally {
    await browser.close();
  }
});
