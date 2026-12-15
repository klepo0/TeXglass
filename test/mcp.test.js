'use strict';
// `texglass mcp`: an MCP server for AI apps on this computer (src/mcp-server.js,
// src/mcp-cli.js), which runs the AI assistant's tools in the viewer open in the
// browser over a WebSocket on 127.0.0.1 (src/mcp-bridge.js ↔ src/mcp-link.js).
// The browser part is skipped where Playwright is missing.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const TeXglassMcp = require('../src/mcp-server.js');
const { toolList } = require('../src/mcp-cli.js');
const TeXglassBridge = require('../src/mcp-bridge.js');
const TeXglassMcpLink = require('../src/mcp-link.js');
const TeXglassAgentTools = require('../src/agent-tools.js');

let chromium = null;
try { ({ chromium } = require('playwright')); } catch (e) { /* not installed */ }

const ROOT = path.join(__dirname, '..');

test('the MCP protocol: initialize, tools/list, tools/call, errors', async () => {
  let seen = null;
  const server = TeXglassMcp.create({
    name: 'texglass', version: '9.9.9',
    tools: () => [{ name: 'echo', description: 'Echo', inputSchema: { type: 'object' } }],
    onClient: (c) => { seen = c; },
    call: async (name, args) => (args.fail ? { error: 'no' } : { result: { got: args } }),
  });
  const init = await server.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-ai', title: 'Claude Desktop', version: '1' } } });
  assert.equal(init.result.protocolVersion, '2025-06-18');
  assert.equal(init.result.serverInfo.name, 'texglass');
  assert.ok(init.result.capabilities.tools);
  assert.equal(seen.name, 'Claude Desktop');
  // an unknown version gets the newest we speak
  const other = await server.handle({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '1999-01-01' } });
  assert.equal(other.result.protocolVersion, TeXglassMcp.VERSIONS[0]);
  assert.equal(await server.handle({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
  assert.deepEqual((await server.handle({ jsonrpc: '2.0', id: 3, method: 'tools/list' })).result.tools.map((t) => t.name), ['echo']);
  const ok = await server.handle({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'echo', arguments: { a: 1 } } });
  assert.deepEqual(JSON.parse(ok.result.content[0].text), { got: { a: 1 } });
  assert.equal(ok.result.isError, undefined);
  const bad = await server.handle({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'echo', arguments: { fail: true } } });
  assert.equal(bad.result.isError, true);
  assert.equal(bad.result.content[0].text, 'no');
  assert.equal((await server.handle({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'nope' } })).error.code, -32602);
  assert.equal((await server.handle({ jsonrpc: '2.0', id: 7, method: 'what' })).error.code, -32601);
  assert.deepEqual((await server.handle({ jsonrpc: '2.0', id: 8, method: 'ping' })).result, {});
});

test('the tools are the assistant’s, marked read-only or destructive', () => {
  const tools = toolList();
  const names = tools.map((t) => t.name);
  for (const t of TeXglassAgentTools.make({ root: null })) assert.ok(names.includes(t.name), t.name);
  assert.ok(names.includes('undo_last_change') && names.includes('texglass_status'));
  const by = Object.fromEntries(tools.map((t) => [t.name, t]));
  assert.equal(by.paper_overview.annotations.readOnlyHint, true);
  assert.equal(by.add_note.annotations.readOnlyHint, false);
  assert.equal(by.delete_note.annotations.destructiveHint, true);
  assert.equal(by.read_result.inputSchema.type, 'object');
  for (const t of tools) assert.ok(t.description && t.inputSchema, t.name);
});

test('open_tex reads only LaTeX files, with their folder when they pull files in', () => {
  const { readTexPath } = require('../src/mcp-cli.js');
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'tg-read-'));
  fs.writeFileSync(path.join(dir, 'alone.tex'), 'Just $x$.');
  fs.writeFileSync(path.join(dir, 'main.tex'), '\\documentclass{article}\\begin{document}\\input{part}\\end{document}');
  fs.writeFileSync(path.join(dir, 'part.tex'), 'Part.');
  fs.writeFileSync(path.join(dir, 'private.key'), 'not LaTeX');
  const alone = readTexPath(path.join(dir, 'alone.tex'));
  assert.deepEqual(Object.keys(alone.files), ['alone.tex']);
  const main = readTexPath(path.join(dir, 'main.tex'));
  assert.equal(main.main, 'main.tex');
  assert.deepEqual(Object.keys(main.files).sort(), ['alone.tex', 'main.tex', 'part.tex']);
  assert.equal(Buffer.from(main.files['part.tex'], 'base64').toString(), 'Part.');
  // a Latin-1 main file goes as its own bytes
  fs.writeFileSync(path.join(dir, 'latin.tex'), Buffer.from('\\input{part} Caf\xe9', 'latin1'));
  assert.deepEqual(Buffer.from(readTexPath(path.join(dir, 'latin.tex')).files['latin.tex'], 'base64'), Buffer.from('\\input{part} Caf\xe9', 'latin1'));
  assert.throws(() => readTexPath(path.join(dir, 'private.key')), /LaTeX file/);
  // a TeXmark file comes alone, even when it pulls files in
  fs.writeFileSync(path.join(dir, 'notes.tmd'), '# Notes\n\\input{part}');
  assert.deepEqual(Object.keys(readTexPath(path.join(dir, 'notes.tmd')).files), ['notes.tmd']);
  // an \\input file with no extension comes when it is named; other such files do not
  fs.writeFileSync(path.join(dir, 'body'), 'Body text.');
  fs.writeFileSync(path.join(dir, 'notes'), 'not named');
  fs.writeFileSync(path.join(dir, 'bare.tex'), '\\documentclass{article}\\begin{document}\\input{body}\\end{document}');
  const bare = readTexPath(path.join(dir, 'bare.tex'));
  assert.equal(Buffer.from(bare.files.body, 'base64').toString(), 'Body text.');
  assert.ok(!('notes' in bare.files));
  // links out of the folder are refused, for \\input files and for the file named
  const outside = fs.mkdtempSync(path.join(require('os').tmpdir(), 'tg-out-'));
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'SECRET');
  fs.writeFileSync(path.join(dir, 'linked.tex'), '\\documentclass{article}\\begin{document}\\input{leak}\\end{document}');
  fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(dir, 'leak'));
  assert.ok(!('leak' in readTexPath(path.join(dir, 'linked.tex')).files));
  fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(dir, 'fake.tex'));
  assert.throws(() => readTexPath(path.join(dir, 'fake.tex')), /LaTeX file/);
  fs.writeFileSync(path.join(dir, 'plot.webp'), 'x');
  assert.ok('plot.webp' in readTexPath(path.join(dir, 'main.tex')).files);
  assert.throws(() => readTexPath(path.join(dir, 'missing.tex')), /no file/);
  const tools = Object.fromEntries(toolList().map((t) => [t.name, t]));
  assert.ok(tools.open_tex.inputSchema.properties.path && tools.open_tex.inputSchema.properties.tex);
  assert.deepEqual(tools.open_tex.inputSchema.required, []);
});

test('only TeXglass pages may connect to the bridge', () => {
  const ok = (o, extra) => TeXglassBridge.originAllowed(o, extra);
  assert.ok(ok('https://klepo0.github.io'));
  assert.ok(ok('http://localhost:8000'));
  assert.ok(ok('http://127.0.0.1:8000'));
  assert.ok(ok('chrome-extension://abcdefghijklmnop'));
  assert.ok(ok('moz-extension://1234-abcd'));
  assert.ok(!ok('https://evil.example'));
  assert.ok(!ok('https://klepo0.github.io.evil.example'));
  assert.ok(!ok('http://localhost.evil.example'));
  assert.ok(!ok(undefined));
  assert.ok(ok('https://reader.example', ['https://reader.example']));
});

/** A bare WebSocket client (Node's own cannot set Origin): resolves with { status, send, next() }. */
function rawClient(port, origin, host = '127.0.0.1:' + port) {
  return new Promise((resolve, reject) => {
    const s = net.connect(port, '127.0.0.1');
    const key = crypto.randomBytes(16).toString('base64');
    let buf = Buffer.alloc(0), head = null;
    const msgs = [], waiters = [];
    s.on('error', reject);
    s.on('connect', () => s.write(`GET / HTTP/1.1\r\nHost: ${host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n` + (origin ? `Origin: ${origin}\r\n` : '') + '\r\n'));
    s.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      if (!head) {
        const i = buf.indexOf('\r\n\r\n');
        if (i < 0) return;
        head = buf.subarray(0, i).toString();
        buf = buf.subarray(i + 4);
        const status = Number(/^HTTP\/1\.1 (\d+)/.exec(head)[1]);
        resolve({
          status,
          send(obj) {
            const p = Buffer.from(JSON.stringify(obj));
            const mask = crypto.randomBytes(4);
            let h;
            if (p.length < 126) h = Buffer.from([0x81, 0x80 | p.length]);
            else if (p.length < 65536) h = Buffer.from([0x81, 0x80 | 126, p.length >> 8, p.length & 255]);
            else { h = Buffer.alloc(10); h[0] = 0x81; h[1] = 0x80 | 127; h.writeBigUInt64BE(BigInt(p.length), 2); }
            const m = Buffer.from(p.map((b, j) => b ^ mask[j & 3]));
            s.write(Buffer.concat([h, mask, m]));
          },
          next: () => new Promise((r) => (msgs.length ? r(msgs.shift()) : waiters.push(r))),
          close: () => s.destroy(),
        });
      }
      while (buf.length >= 2) {
        const opcode = buf[0] & 0x0f;
        let len = buf[1] & 0x7f, at = 2;
        if (len === 126) { len = buf.readUInt16BE(2); at = 4; }
        if (buf.length < at + len) return;
        const data = buf.subarray(at, at + len).toString();
        buf = buf.subarray(at + len);
        if (opcode !== 1) continue; // close, ping
        const m = JSON.parse(data);
        if (waiters.length) waiters.shift()(m); else msgs.push(m);
      }
    });
  });
}

test('the bridge: refuses other origins and hosts, passes calls to the viewer used last', async () => {
  const bridge = TeXglassBridge.listen({ ports: [47399] });
  const port = await bridge.ready;
  try {
    assert.equal((await rawClient(port, 'https://evil.example')).status, 403);
    assert.equal((await rawClient(port, null)).status, 403);
    assert.equal((await rawClient(port, 'https://klepo0.github.io', 'attacker.example:' + port)).status, 403, 'DNS rebinding');
    assert.deepEqual(await bridge.call('paper_overview', {}), { error: 'NOT_CONNECTED' });

    bridge.setClient({ name: 'Cursor' });
    const a = await rawClient(port, 'https://klepo0.github.io');
    assert.equal(a.status, 101);
    assert.deepEqual((await a.next()).client, { name: 'Cursor', version: '' });
    a.send({ type: 'state', paper: { title: 'Paper A' }, visible: true });
    const b = await rawClient(port, 'http://localhost:8000');
    await b.next();
    b.send({ type: 'state', paper: { title: 'Paper B' }, visible: false });
    await new Promise((r) => setTimeout(r, 50));
    // the visible tab answers
    const pending = bridge.call('read_section', { section: '2' });
    const call = await a.next();
    assert.equal(call.type, 'call');
    assert.equal(call.name, 'read_section');
    assert.deepEqual(call.input, { section: '2' });
    a.send({ type: 'result', id: call.id, result: { text: 'x'.repeat(70000) } }); // a long answer (64-bit length)
    assert.equal((await pending).result.text.length, 70000);
    // a background tab's state report does not take over; the reader coming to it does
    a.send({ type: 'active' });
    b.send({ type: 'state', paper: { title: 'Paper B' }, visible: true });
    await new Promise((r) => setTimeout(r, 50));
    let p2 = bridge.call('current_view', {});
    let c2 = await a.next();
    a.send({ type: 'result', id: c2.id, result: 'A' });
    assert.equal((await p2).result, 'A');
    await new Promise((r) => setTimeout(r, 5));
    b.send({ type: 'active' });
    await new Promise((r) => setTimeout(r, 50));
    p2 = bridge.call('current_view', {});
    c2 = await b.next();
    b.send({ type: 'result', id: c2.id, result: 'B' });
    assert.equal((await p2).result, 'B');
    a.send({ type: 'active' });
    await new Promise((r) => setTimeout(r, 50));
    // a tab that closes mid-call gives an error, not a hang
    const lost = bridge.call('paper_overview', {});
    await a.next();
    a.close();
    assert.match((await lost).error, /closed or disconnected/);
    assert.equal(bridge.viewers().length, 1);
    b.close();
  } finally {
    bridge.close();
  }
});

test('the viewer link: asks first, refuses private papers, keeps the reader’s answers per tab', async () => {
  // a tiny DOM: what mcp-link.js touches
  const listeners = {};
  const make = (tag) => {
    const el = {
      tagName: tag, children: [], className: '', textContent: '', attrs: {}, isConnected: true, listeners: {},
      setAttribute(k, v) { this.attrs[k] = v; },
      appendChild(c) { this.children.push(c); c.parent = this; c.isConnected = true; return c; },
      remove() { if (this.parent) this.parent.children = this.parent.children.filter((x) => x !== this); this.isConnected = false; },
      addEventListener(t, f) { this.listeners[t] = f; },
      querySelector(sel) { return all(this).find((x) => match(x, sel)) || null; },
      querySelectorAll(sel) { return all(this).filter((x) => match(x, sel)); },
      focus() {},
      get firstChild() { return this.children[0]; },
    };
    return el;
  };
  const all = (el) => el.children.flatMap((c) => [c, ...all(c)]);
  const match = (x, sel) => sel.split(',').some((s) => {
    s = s.trim();
    if (s === '.primary') return x.className === 'primary';
    if (s.startsWith('.')) return (' ' + x.className + ' ').includes(' ' + s.slice(1) + ' ');
    return x.tagName === s;
  });
  const body = make('body');
  const document = { body, visibilityState: 'visible', createElement: make, addEventListener: (t, f) => { listeners[t] = f; }, defaultView: null, hasFocus: () => false };

  const sockets = [];
  class FakeWS {
    constructor(url) { this.url = url; this.sent = []; sockets.push(this); }
    send(s) { this.sent.push(JSON.parse(s)); }
    close() {}
  }
  const store = new Map();
  const session = { get: (k) => store.get(k) || null, set: (k, v) => store.set(k, v) };
  let priv = false;
  let docKey = 'k';
  const log = [];
  let release = null;
  const tools = [
    { name: 'paper_overview', input_schema: {}, run: () => ({ result: { title: 'Bumps' } }) },
    { name: 'add_note', write: true, input_schema: {}, run: (i) => { log.push('add ' + i.text); return { result: { ok: true }, done: 'Added a note', undo: () => log.push('undo') }; } },
    { name: 'slow_read', input_schema: {}, run: () => new Promise((r) => { release = () => r({ result: { slow: true } }); }) },
    { name: 'list_notes', personal: { kind: 'notes', what: 'your highlights and margin notes in this paper' }, input_schema: {}, run: () => ({ result: [] }) },
  ];
  const link = TeXglassMcpLink.attach({ document, tools, session, paper: () => ({ key: docKey, doc: docKey, title: 'Bumps' }), allowed: () => !priv, WebSocket: FakeWS });
  assert.equal(link.status(), 'off');
  link.setEnabled(true);
  await new Promise((r) => setTimeout(r, 0)); // (it checks the browser's permission first)
  // one socket per port: every `texglass mcp` running (one per AI app) gets the tab
  assert.deepEqual(sockets.map((x) => x.url), TeXglassMcpLink.PORTS.map((p) => 'ws://127.0.0.1:' + p));
  const ws = sockets[0];
  ws.onopen();
  assert.equal(link.status(), 'connected');
  assert.deepEqual(ws.sent[0], { type: 'state', paper: { title: 'Bumps' }, visible: true });
  ws.onmessage({ data: JSON.stringify({ type: 'hello', client: { name: 'Claude Desktop' } }) });

  const tick = () => new Promise((r) => setTimeout(r, 0));
  const cards = () => all(body).filter((x) => /tg-mcp-ask/.test(x.className));
  const click = async (label) => {
    const b = all(body).find((x) => x.tagName === 'button' && x.textContent === label);
    assert.ok(b, 'button ' + label);
    b.listeners.click();
    await tick();
  };
  const result = async (id) => {
    for (let i = 0; i < 20; i++) {
      const r = ws.sent.find((m) => m.type === 'result' && m.id === id);
      if (r) return r;
      await tick();
    }
    return null;
  };

  // 1. the first call asks; "Let it read" answers it
  ws.onmessage({ data: JSON.stringify({ type: 'call', id: 1, name: 'paper_overview', input: {} }) });
  await tick();
  assert.equal(cards().length, 1);
  assert.match(cards()[0].children[0].textContent, /Claude Desktop on this computer wants to use this TeXglass tab \(“Bumps”\)/);
  await click('Let it read');
  assert.deepEqual((await result(1)).result, { title: 'Bumps' });
  assert.equal(store.get('texglass:mcp-allow:Claude Desktop'), 'read');

  // 2. a change asks again (read only so far); "Don't" refuses it
  ws.onmessage({ data: JSON.stringify({ type: 'call', id: 2, name: 'add_note', input: { text: 'hi' } }) });
  await tick();
  await click('Don’t');
  assert.match((await result(2)).error, /read only/);
  assert.deepEqual(log, []);
  // 3. …and "Allow changes" lets it through, with Undo
  ws.onmessage({ data: JSON.stringify({ type: 'call', id: 3, name: 'add_note', input: { text: 'hi' } }) });
  await tick();
  await click('Allow changes');
  assert.deepEqual((await result(3)).result, { ok: true });
  assert.deepEqual(log, ['add hi']);
  assert.ok(all(body).some((x) => x.textContent === 'Claude Desktop: Added a note'));
  // 4. undo_last_change
  ws.onmessage({ data: JSON.stringify({ type: 'call', id: 4, name: 'undo_last_change', input: {} }) });
  assert.equal((await result(4)).result.undone, 'Added a note');
  assert.deepEqual(log, ['add hi', 'undo']);
  // 5. personal data: asked once per connection
  ws.onmessage({ data: JSON.stringify({ type: 'call', id: 5, name: 'list_notes', input: {} }) });
  await tick();
  assert.match(cards()[0].children[0].textContent, /asks to read your highlights/);
  await click('Share');
  assert.deepEqual((await result(5)).result, []);
  ws.onmessage({ data: JSON.stringify({ type: 'call', id: 6, name: 'list_notes', input: {} }) });
  assert.deepEqual((await result(6)).result, []);
  assert.equal(cards().length, 0);
  // 6. Undo belongs to the document the change was made in
  ws.onmessage({ data: JSON.stringify({ type: 'call', id: 20, name: 'add_note', input: { text: 'again' } }) });
  await result(20);
  link.paperChanged();
  docKey = 'other';
  ws.onmessage({ data: JSON.stringify({ type: 'call', id: 21, name: 'undo_last_change', input: {} }) });
  assert.match((await result(21)).error, /nothing to undo/);
  assert.deepEqual(log, ['add hi', 'undo', 'add again']);
  // …even without paperChanged (the line's own Undo button too)
  ws.onmessage({ data: JSON.stringify({ type: 'call', id: 22, name: 'add_note', input: { text: 'three' } }) });
  await result(22);
  docKey = 'third';
  ws.onmessage({ data: JSON.stringify({ type: 'call', id: 23, name: 'undo_last_change', input: {} }) });
  assert.match((await result(23)).error, /another paper/);
  assert.deepEqual(log, ['add hi', 'undo', 'add again', 'add three']);

  // 7. a second app on the next port: its own permission, its own answers
  const ws2 = sockets[1];
  ws2.onopen();
  ws2.onmessage({ data: JSON.stringify({ type: 'hello', client: { name: 'Cursor' } }) });
  ws2.onmessage({ data: JSON.stringify({ type: 'call', id: 30, name: 'paper_overview', input: {} }) });
  await tick();
  assert.match(cards()[0].children[0].textContent, /^Cursor on this computer wants/);
  await click('Let it read');
  for (let i = 0; i < 20 && !ws2.sent.some((m) => m.id === 30); i++) await tick();
  assert.deepEqual(ws2.sent.find((m) => m.id === 30).result, { title: 'Bumps' });
  assert.ok(!ws.sent.some((m) => m.id === 30));

  // 8. calls queued behind a slow one are refused once access is switched off
  ws.onmessage({ data: JSON.stringify({ type: 'call', id: 40, name: 'slow_read', input: {} }) });
  ws.onmessage({ data: JSON.stringify({ type: 'call', id: 41, name: 'add_note', input: { text: 'late' } }) });
  await tick();
  link.setEnabled(false);
  release();
  for (let i = 0; i < 10; i++) await tick();
  assert.ok(!log.includes('add late'), 'the queued change did not run');
  link.setEnabled(true);
  await tick();

  // 9. private papers are never sent
  const ws3 = sockets[sockets.length - 3];
  ws3.onopen();
  ws3.onmessage({ data: JSON.stringify({ type: 'hello', client: { name: 'Claude Desktop' } }) });
  priv = true;
  ws3.onmessage({ data: JSON.stringify({ type: 'call', id: 7, name: 'paper_overview', input: {} }) });
  for (let k = 0; k < 20 && !ws3.sent.some((m) => m.id === 7); k++) await tick();
  assert.match(ws3.sent.find((m) => m.id === 7).error, /private repository/);
  // switching off closes it
  link.setEnabled(false);
  assert.equal(link.status(), 'off');
});

test('the viewer link waits for a paper being drawn before a tool reads it', async () => {
  const body = { children: [], appendChild(c) { this.children.push(c); return c; } };
  const el = () => ({ children: [], setAttribute() {}, appendChild(c) { this.children.push(c); return c; }, addEventListener() {}, querySelectorAll: () => [], querySelector: () => null, remove() {}, isConnected: true, focus() {} });
  const document = { body, visibilityState: 'visible', createElement: el, addEventListener() {}, defaultView: null };
  const sockets = [];
  class FakeWS { constructor() { this.sent = []; sockets.push(this); } send(x) { this.sent.push(JSON.parse(x)); } close() {} }
  let drawn = false, finish;
  const settled = () => (drawn ? Promise.resolve() : new Promise((r) => { finish = () => { drawn = true; r(); }; }));
  const seen = [];
  const tools = [{ name: 'paper_overview', input_schema: {}, run: () => { seen.push(drawn); return { result: { drawn } }; } }];
  const store = new Map([['texglass:mcp-allow:An AI app', 'read']]);
  const link = TeXglassMcpLink.attach({ document, tools, session: { get: (k) => store.get(k) || null, set() {} }, paper: () => ({ key: 'k', title: 'T' }), allowed: () => true, settled, WebSocket: FakeWS });
  link.setEnabled(true);
  await new Promise((r) => setTimeout(r, 0));
  sockets[0].onopen();
  sockets[0].onmessage({ data: JSON.stringify({ type: 'call', id: 1, name: 'paper_overview', input: {} }) });
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(seen, [], 'not run while the paper is being drawn');
  finish();
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(seen, [true]);
  assert.deepEqual(sockets[0].sent.find((m) => m.id === 1).result, { drawn: true });
  link.setEnabled(false);
});

test('the viewer page loads the link and lets it reach 127.0.0.1 only on its ports', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.match(html, /<script defer src="src\/mcp-link\.js"><\/script>/);
  for (const p of TeXglassMcpLink.PORTS) assert.match(html, new RegExp(`ws://127\\.0\\.0\\.1:${p}[ ;]`));
  assert.deepEqual(TeXglassMcpLink.PORTS, TeXglassBridge.PORTS);
});

// --- end to end: the CLI as an AI app starts it, and the real viewer in a browser ---------

const DOC = '\\documentclass{article}\n\\title{Smooth bumps}\n\\newtheorem{lemma}{Lemma}[section]\n\\newcommand{\\Bump}{\\mathcal{B}}\n\\begin{document}\n\\maketitle\n\\section{Setting}\n' +
  'Let $g$ be a positive bump in the class $\\Bump$, as in \\cite{hat}.\n\\begin{equation}\\label{eq:mass} M = \\int g \\end{equation}\n' +
  '\\section{Bounds}\n\\subsection{Bounds in $L^p$}\n\\begin{lemma}[Positive mass]\\label{lem:mass} Then $M > 0$.\\end{lemma}\n' +
  '\\begin{proof} The integrand is positive, so by \\eqref{eq:mass} the mass is positive.\\end{proof}\n' +
  '\\begin{lemma} By Lemma~\\ref{lem:mass}, $2M > 0$.\\end{lemma}\n' +
  '\\begin{align} a &= 1 \\label{eq:a} \\\\ b &= 2 \\label{eq:b} \\end{align} See \\eqref{eq:b} and \\eqref{eq:a}.\n' +
  '\\begin{lemma} Also $b = 2$, as in \\eqref{eq:b}.\\end{lemma}\n' +
  '\\begin{quote} Before the table. \\begin{tabular}{cc} Treatment & Control \\\\ 12 & 34 \\end{tabular} After the table. \\end{quote}\n' +
  '\\begin{verbatim}\nfor x in bumps:\n    print(x)\n\\end{verbatim}\n' +
  '\\begin{thebibliography}{9}\\bibitem{hat} A. Hat, Bumps and hats, 2001.\\end{thebibliography}\n\\end{document}';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json' };

/** `texglass mcp` as an AI app runs it: a JSON-RPC client over its stdin/stdout. */
function startCli(args) {
  const child = spawn(process.execPath, [path.join(ROOT, 'bin/texglass.js'), 'mcp', ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
  let buf = '', id = 0, stderr = '';
  const waiting = new Map();
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (d) => {
    buf += d;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const m = JSON.parse(buf.slice(0, nl));
      buf = buf.slice(nl + 1);
      const w = waiting.get(m.id);
      if (w) { waiting.delete(m.id); w(m); }
    }
  });
  child.stderr.on('data', (d) => { stderr += d; });
  return {
    child,
    stderr: () => stderr,
    request(method, params) {
      const n = ++id;
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n');
      return new Promise((r) => waiting.set(n, r));
    },
    async tool(name, args) {
      const r = await this.request('tools/call', { name, arguments: args || {} });
      const text = r.result.content[0].text;
      let value = text;
      try { value = JSON.parse(text); } catch (e) { /* plain text */ }
      return { error: !!r.result.isError, value };
    },
  };
}

test('end to end: an AI app reads and annotates the paper open in the viewer', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  // Chrome's "apps on this device" permission prompt cannot be answered here (nor granted to an
  // http:// test page); the card TeXglass shows before it is the part checked below
  try { browser = await chromium.launch({ args: ['--disable-features=LocalNetworkAccessChecks'] }); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  const cli = startCli(['--origin', 'http://texglass.test']);
  try {
    const init = await cli.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-ai', title: 'Claude Desktop', version: '1.0' } });
    assert.equal(init.result.serverInfo.name, 'texglass');
    assert.match(init.result.instructions, /paper_overview/);
    const list = await cli.request('tools/list', {});
    assert.ok(list.result.tools.some((x) => x.name === 'read_result'));
    // nobody connected yet: the AI app is told how to connect
    const none = await cli.tool('paper_overview');
    assert.equal(none.error, true);
    assert.match(none.value, /Settings → “AI apps on this computer”/);
    assert.equal((await cli.tool('texglass_status')).value.connected, false);

    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [];
    const cons = []; page.on('console', (m) => cons.push(m.text()));
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('http://texglass.test/**', (route) => {
      const p = new URL(route.request().url()).pathname.replace(/^\//, '') || 'index.html';
      const file = path.join(ROOT, p);
      if (p === 'sw.js' || !fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
      route.fulfill({ body: fs.readFileSync(file), contentType: TYPES[path.extname(p)] || 'application/octet-stream' });
    });
    // the switch is off by default: switch it on in Settings
    await page.goto('http://texglass.test/index.html');
    await page.waitForSelector('#preview h1, #preview h2, #preview .section');
    assert.equal(await page.evaluate(() => localStorage.getItem('texglass:feature-aiApps')), null);
    await page.setInputFiles('#file-input', { name: 'bumps.tex', mimeType: 'text/x-tex', buffer: Buffer.from(DOC) });
    await page.waitForFunction(() => document.querySelectorAll('#preview .theorem').length >= 1);
    await page.evaluate(() => { localStorage.setItem('texglass:feature-aiApps', '1'); });
    await page.reload();
    await page.waitForSelector('#preview h1, #preview h2, #preview .section');
    await page.setInputFiles('#file-input', { name: 'bumps.tex', mimeType: 'text/x-tex', buffer: Buffer.from(DOC) });
    await page.waitForFunction(() => document.querySelectorAll('#preview .theorem').length >= 1);
    // on at load: where the browser would still ask about apps on this device, TeXglass asks
    // first (a card with Connect); with that check off, it connects at once
    const lna = await page.evaluate(async () => { try { return (await navigator.permissions.query({ name: 'loopback-network' })).state; } catch (e) { return null; } });

    // wait for the viewer to connect
    let status;
    for (let i = 0; i < 60; i++) {
      if (lna === 'prompt' && await page.locator('.tg-mcp-ask:has-text("Connect this tab?")').count()) await page.click('.tg-mcp-ask button:has-text("Connect")');
      status = (await cli.tool('texglass_status')).value;
      if (status.connected && status.paper) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    assert.equal(status.connected, true, cli.stderr() + lna + cons.join('\n') + JSON.stringify(await page.locator('.tg-mcp-card').allTextContents()));
    assert.equal(status.paper, 'Smooth bumps');

    // the first call waits for the reader
    const overview = cli.tool('paper_overview');
    await page.waitForSelector('.tg-mcp-ask');
    assert.match(await page.textContent('.tg-mcp-ask p'), /Claude Desktop on this computer wants to use this TeXglass tab/);
    await page.click('.tg-mcp-ask button:has-text("Let it read")');
    const o = await overview;
    assert.equal(o.error, false, JSON.stringify(o.value));
    assert.equal(o.value.title, 'Smooth bumps');
    assert.ok(o.value.sections.some((s) => s.title === 'Bounds'));

    const lemma = await cli.tool('read_result', { result: 'Lemma 2.1' });
    assert.match(lemma.value.statement, /\$M > 0\$/);
    assert.match(lemma.value.proof, /integrand is positive/);

    // a change asks once more, then shows the reader a line with Undo
    const note = cli.tool('add_note', { target: 'Lemma 2.1', text: 'Mass is positive.' });
    await page.waitForSelector('.tg-mcp-ask');
    await page.click('.tg-mcp-ask button:has-text("Allow changes")');
    assert.equal((await note).error, false);
    assert.deepEqual(await page.evaluate(() => window.TeXglassViewer.notes().map((n) => n.note)), ['Mass is positive.']);
    await page.waitForSelector('.tg-mcp-done:has-text("Claude Desktop: Added a note")');
    // its own notes: asked, then shared
    const notes = cli.tool('list_notes');
    await page.waitForSelector('.tg-mcp-ask:has-text("asks to read your highlights")');
    await page.click('.tg-mcp-ask button:has-text("Share")');
    assert.equal((await notes).value[0].note, 'Mass is positive.');
    // the whole paper, its source and its parts
    const whole = await cli.tool('read_paper');
    assert.equal(whole.error, false, JSON.stringify(whole.value));
    assert.match(whole.value.text, /\*\*Lemma 2\.1 \(Positive mass\)\.\*\* Then \$M > 0\$/);
    assert.match(whole.value.text, /\*Proof\.\* The integrand is positive/);
    assert.match(whole.value.text, /Bumps and hats/);
    assert.match(whole.value.text, /\n### 2\.1 Bounds in \$L\^p\$\n/);
    assert.match(whole.value.text, /Before the table\.\s*\n\n\| Treatment \| Control \|\n\| 12 \| 34 \|\n\nAfter the table\./, whole.value.text);
    assert.match(whole.value.text, /```\nfor x in bumps:\n    print\(x\)\n```/);
    assert.equal(whole.value.next, undefined);
    const src = await cli.tool('read_source', { from: 0 });
    assert.match(src.value.text, /\\newcommand\{\\Bump\}/);
    const results = await cli.tool('list_results');
    // an unlabelled lemma that refers to Lemma 2.1 has no label of its own
    assert.deepEqual(results.value.items.map((x) => [x.name, x.label, x.section]), [['Lemma 2.1', 'lem:mass', '2.1 Bounds in $L^p$'], ['Lemma 2.2', undefined, '2.1 Bounds in $L^p$'], ['Lemma 2.3', undefined, '2.1 Bounds in $L^p$']]);
    const eqs = await cli.tool('list_results', { kind: 'equations' });
    assert.match(eqs.value.items[0].text, /M = \\int g/);
    assert.equal(eqs.value.items[0].label, 'eq:mass');
    assert.deepEqual(eqs.value.items.slice(1).map((x) => x.label), ['eq:a', 'eq:b']);
    const refs = await cli.tool('list_references');
    assert.match(refs.value.items[0].text, /Bumps and hats/);
    const notation = await cli.tool('list_notation');
    assert.equal(notation.error, false, JSON.stringify(notation.value));
    assert.ok(notation.value.items.some((r) => r.macro === '\\Bump' && /mathcal/.test(r.means)), JSON.stringify(notation.value));
    const map = await cli.tool('dependency_map');
    const mass = map.value.items.find((n) => /Lemma 2\.1/.test(n.name));
    assert.ok(mass && mass.uses.includes('Equation (1)'), JSON.stringify(map.value));
    // a row of an align is named by its own number
    const row = map.value.items.find((n) => /Lemma 2\.3/.test(n.name));
    assert.deepEqual(row && row.uses, ['Equation (3)'], JSON.stringify(map.value));
    // pin sets come with what is in them
    await page.evaluate(() => {
      const ins = window.TeXglassViewer.insight();
      const lemma = document.querySelector('#preview .theorem');
      ins.pin(lemma);
      ins.setPinNote(ins.keyOfEl(lemma), 'The key step.');
      ins.saveView('Core');
    });
    const pins = cli.tool('list_pins');
    await page.waitForSelector('.tg-mcp-ask:has-text("asks to read your pins")');
    await page.click('.tg-mcp-ask button:has-text("Share")');
    const p = (await pins).value;
    assert.equal(p.sets[0].name, 'Core');
    assert.equal(p.sets[0].items[0].kind, 'result');
    assert.match(p.sets[0].items[0].name, /Lemma 2\.1/);
    assert.match(p.sets[0].items[0].text, /\$M > 0\$/);
    assert.equal(p.sets[0].items[0].note, 'The key step.');
    assert.equal(p.pins[0].note, 'The key step.');
    const one = await cli.tool('list_pins', { set: 'core' });
    assert.equal(one.value.sets.length, 1);
    // the AI app takes it back
    const undo = await cli.tool('undo_last_change');
    assert.equal(undo.error, false, JSON.stringify(undo.value));
    assert.deepEqual(await page.evaluate(() => window.TeXglassViewer.notes().map((n) => n.note)), []);
    // LaTeX from the AI app: as text, then as a .tex file on this computer with an \\input file
    const sent = await cli.tool('open_tex', { tex: '\\documentclass{article}\\title{Sent hats}\\begin{document}\\maketitle\\section{Hats} A hat $h$.\\end{document}', name: 'hats' });
    assert.equal(sent.error, false, JSON.stringify(sent.value));
    assert.equal(sent.value.title, 'Sent hats');
    assert.match((await cli.tool('read_paper')).value.text, /A hat \$h\$/);
    const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'tg-open-'));
    fs.mkdirSync(path.join(dir, 'parts'));
    fs.writeFileSync(path.join(dir, 'main.tex'), '\\documentclass{article}\\title{Folder hats}\\begin{document}\\maketitle\n\\input{parts/one}\n\\end{document}');
    fs.writeFileSync(path.join(dir, 'parts', 'one.tex'), '\\section{From a part} Brims are round.');
    const fromDisk = await cli.tool('open_tex', { path: path.join(dir, 'main.tex') });
    assert.equal(fromDisk.error, false, JSON.stringify(fromDisk.value));
    assert.equal(fromDisk.value.title, 'Folder hats');
    assert.match((await cli.tool('read_paper')).value.text, /Brims are round/);
    assert.equal((await cli.tool('open_tex', { path: path.join(dir, 'secret.txt') })).error, true);
    // a Latin-1 file on its own keeps its accents
    fs.writeFileSync(path.join(dir, 'latin.tex'), Buffer.from('\\documentclass{article}\\begin{document}Caf\xe9 au lait.\\end{document}', 'latin1'));
    assert.equal((await cli.tool('open_tex', { path: path.join(dir, 'latin.tex') })).error, false);
    assert.match((await cli.tool('read_paper')).value.text, /Café au lait/);
    // it cannot switch off its own access
    const off = await cli.tool('change_setting', { setting: 'aiApps', on: false });
    assert.equal(off.error, true);
    assert.deepEqual(errors, []);
  } finally {
    cli.child.stdin.end();
    cli.child.kill();
    await browser.close();
  }
});

test('a browser that answers “denied” to the permission check still gets a Connect card (Claude’s and Cursor’s built-in browsers)', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch({ args: ['--disable-features=LocalNetworkAccessChecks'] }); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  const cli = startCli(['--origin', 'http://texglass.test']);
  try {
    await cli.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-ai', title: 'Claude Desktop', version: '1.0' } });
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    // an Electron browser pane: its permission check handler answers "denied" for every name
    await page.addInitScript(() => {
      const q = navigator.permissions.query.bind(navigator.permissions);
      navigator.permissions.query = (d) => (/network/.test(d && d.name) ? Promise.resolve({ state: 'denied' }) : q(d));
      localStorage.setItem('texglass:feature-aiApps', '1');
    });
    await page.route('http://texglass.test/**', (route) => {
      const p = new URL(route.request().url()).pathname.replace(/^\//, '') || 'index.html';
      const file = path.join(ROOT, p);
      if (p === 'sw.js' || !fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
      route.fulfill({ body: fs.readFileSync(file), contentType: TYPES[path.extname(p)] || 'application/octet-stream' });
    });
    await page.goto('http://texglass.test/index.html');
    await page.waitForSelector('#preview h1, #preview h2, #preview .section');
    await page.setInputFiles('#file-input', { name: 'bumps.tex', mimeType: 'text/x-tex', buffer: Buffer.from(DOC) });
    await page.waitForFunction(() => document.querySelectorAll('#preview .theorem').length >= 1);
    // not a dead end: the card offers to connect anyway
    await page.waitForSelector('.tg-mcp-ask:has-text("Connect this tab?")');
    await page.click('.tg-mcp-ask button:has-text("Connect")');
    let status;
    for (let i = 0; i < 40; i++) {
      status = (await cli.tool('texglass_status')).value;
      if (status.connected && status.paper) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    assert.equal(status.connected, true, cli.stderr());
    assert.equal(status.paper, 'Smooth bumps');
    // it reached the app, so no "allow it in site settings" hint follows
    await new Promise((r) => setTimeout(r, 4500));
    assert.equal(await page.locator('.tg-mcp-ask:has-text("no AI app answered")').count(), 0);
    assert.deepEqual(errors, []);
  } finally {
    cli.child.stdin.end();
    cli.child.kill();
    await browser.close();
  }
});
