/*
 * The link between `texglass mcp` (a process an AI app starts on this computer)
 * and the TeXglass viewer open in the reader's browser: a WebSocket server on
 * 127.0.0.1 that the viewer connects to while its Settings switch "AI apps on
 * this computer" is on (src/mcp-link.js is the viewer's end). The viewer holds
 * the paper, the notes and the pins, so every tool runs there; this side only
 * passes calls along and waits for the answer.
 *
 *   const bridge = TeXglassBridge.listen({ ports: [47391, 47392, 47393], origins, log });
 *   bridge.port                                 // the port it got (a promise: bridge.ready)
 *   bridge.setClient({ name, version })        // the AI app, shown to the reader when it asks
 *   bridge.viewers()                           // [{ paper: { title } | null, active }]
 *   await bridge.call(name, input)             // → { result } | { error }
 *   bridge.close();
 *
 * Who may connect: only pages from the allowed origins (the public viewer, a
 * viewer served from localhost, the browser extension), checked on the
 * WebSocket handshake together with the Host header (against DNS rebinding).
 * Nothing listens beyond this computer.
 *
 * Messages (JSON text frames):
 *   server → viewer  { type: 'hello', client: { name, version }, server: 'texglass-mcp', protocol: 1 }
 *   viewer → server  { type: 'state', paper: { title } | null, visible: bool }   (on connect and on change)
 *   viewer → server  { type: 'active' }                                         (the reader came to this tab)
 *   server → viewer  { type: 'call', id, name, input }
 *   viewer → server  { type: 'result', id, result } | { type: 'result', id, error }
 */
'use strict';
const http = require('http');
const crypto = require('crypto');

const PORTS = [47391, 47392, 47393];
const ORIGINS = ['https://klepo0.github.io'];
const LOCAL_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;
const EXTENSION_ORIGIN = /^(chrome|moz|safari-web)-extension:\/\/[a-z0-9-]+$/i;
const MAX_FRAME = 8 << 20; // a long paper's section text is far below this
const CALL_TIMEOUT = 5 * 60 * 1000; // the reader may take a while to answer a prompt

function originAllowed(origin, extra = []) {
  if (!origin) return false;
  const o = String(origin).replace(/\/$/, '');
  return ORIGINS.includes(o) || extra.includes(o) || LOCAL_ORIGIN.test(o) || EXTENSION_ORIGIN.test(o);
}

/** A WebSocket frame (server frames are never masked). */
function frame(opcode, payload) {
  const n = payload.length;
  const head = n < 126 ? Buffer.from([0x80 | opcode, n])
    : n < 65536 ? Buffer.from([0x80 | opcode, 126, n >> 8, n & 255])
      : (() => { const b = Buffer.alloc(10); b[0] = 0x80 | opcode; b[1] = 127; b.writeBigUInt64BE(BigInt(n), 2); return b; })();
  return Buffer.concat([head, payload]);
}

/** One viewer's connection: reads its frames, sends ours. */
function connection(socket, onMessage, onClose) {
  let buf = Buffer.alloc(0);
  let parts = [];
  let closed = false;
  const c = {
    paper: null, visible: false, active: 0,
    send(obj) { if (!closed) socket.write(frame(1, Buffer.from(JSON.stringify(obj)))); },
    close(code = 1000) {
      if (closed) return;
      const b = Buffer.alloc(2); b.writeUInt16BE(code);
      try { socket.write(frame(8, b)); } catch (e) { /* gone */ }
      socket.end();
      finish();
    },
  };
  function finish() {
    if (closed) return;
    closed = true;
    onClose(c);
  }
  socket.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      if (buf.length < 2) return;
      const fin = buf[0] & 0x80, opcode = buf[0] & 0x0f, masked = buf[1] & 0x80;
      let len = buf[1] & 0x7f, at = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); at = 4; }
      else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); at = 10; }
      if (!masked || len > MAX_FRAME) return c.close(1002); // browsers always mask
      if (buf.length < at + 4 + len) return;
      const mask = buf.subarray(at, at + 4);
      const data = Buffer.from(buf.subarray(at + 4, at + 4 + len));
      for (let i = 0; i < data.length; i++) data[i] ^= mask[i & 3];
      buf = buf.subarray(at + 4 + len);
      if (opcode === 8) return c.close();
      if (opcode === 9) { socket.write(frame(10, data)); continue; }
      if (opcode === 10) continue;
      if (opcode === 1 || opcode === 0) {
        parts.push(data);
        if (parts.reduce((n, p) => n + p.length, 0) > MAX_FRAME) return c.close(1009);
        if (!fin) continue;
        const text = Buffer.concat(parts).toString('utf8');
        parts = [];
        let msg;
        try { msg = JSON.parse(text); } catch (e) { continue; }
        onMessage(c, msg);
      }
    }
  });
  socket.on('end', () => { socket.end(); finish(); }); // (upgraded sockets are half-open: end ours too)
  socket.on('close', finish);
  socket.on('error', finish);
  return c;
}

function listen(o = {}) {
  const ports = o.ports || PORTS;
  const extra = o.origins || [];
  const log = o.log || (() => {});
  let client = { name: 'An AI app', version: '' };
  const conns = new Set();
  const waiting = new Map(); // call id → { resolve, conn, timer }
  let serial = 0;

  const server = http.createServer((req, res) => {
    res.writeHead(426, { 'Content-Type': 'text/plain' });
    res.end('TeXglass: this port is for the TeXglass viewer (Settings → AI apps on this computer).\n');
  });
  server.on('upgrade', (req, socket) => {
    const host = String(req.headers.host || '').toLowerCase();
    const key = req.headers['sec-websocket-key'];
    const okHost = /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host);
    if (!okHost || !originAllowed(req.headers.origin, extra) || !key || String(req.headers.upgrade).toLowerCase() !== 'websocket') {
      log(`refused a connection from ${req.headers.origin || 'no origin'}`);
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
    socket.setNoDelay(true);
    const c = connection(socket, onMessage, onClose);
    conns.add(c); // the reader's own visits to the tab ('active') decide which tab is used

    c.send({ type: 'hello', server: 'texglass-mcp', protocol: 1, client });
    log(`a TeXglass viewer connected (${req.headers.origin})`);
  });

  function onMessage(c, msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'state') {
      c.paper = msg.paper && typeof msg.paper === 'object' ? { title: String(msg.paper.title || '').slice(0, 300) } : null;
      c.visible = !!msg.visible; // (only 'active', when the reader comes to the tab, makes it the one used last)
    } else if (msg.type === 'active') {
      c.active = Date.now();
    } else if (msg.type === 'result') {
      const w = waiting.get(msg.id);
      if (!w || w.conn !== c) return;
      waiting.delete(msg.id);
      clearTimeout(w.timer);
      w.resolve(msg.error !== undefined ? { error: String(msg.error) } : { result: msg.result });
    }
  }
  function onClose(c) {
    conns.delete(c);
    for (const [id, w] of waiting) {
      if (w.conn !== c) continue;
      waiting.delete(id);
      clearTimeout(w.timer);
      w.resolve({ error: 'The TeXglass tab closed or disconnected before it answered.' });
    }
    log('a TeXglass viewer disconnected');
  }

  /** The viewer the reader used last: a visible one first. */
  function current() {
    let best = null;
    for (const c of conns) {
      if (!best || (c.visible && !best.visible) || (c.visible === best.visible && c.active > best.active)) best = c;
    }
    return best;
  }

  let port = null;
  const ready = new Promise((resolve, reject) => {
    let i = 0;
    const next = () => {
      if (i >= ports.length) return reject(new Error(`Ports ${ports.join(', ')} are all in use: close another texglass mcp first.`));
      const p = ports[i++];
      server.once('error', (e) => (e.code === 'EADDRINUSE' ? next() : reject(e)));
      server.listen(p, '127.0.0.1', () => { server.removeAllListeners('error'); server.on('error', (e) => log(String(e))); port = p; resolve(p); });
    };
    next();
  });

  return {
    ready,
    get port() { return port; },
    setClient(cl) {
      client = { name: String(cl.name || 'An AI app'), version: String(cl.version || '') };
      for (const c of conns) c.send({ type: 'hello', server: 'texglass-mcp', protocol: 1, client });
    },
    viewers: () => [...conns].map((c) => ({ paper: c.paper, visible: c.visible, active: c === current() })),
    call(name, input) {
      const c = current();
      if (!c) return Promise.resolve({ error: 'NOT_CONNECTED' });
      const id = ++serial;
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          waiting.delete(id);
          resolve({ error: 'TeXglass did not answer in time (the reader may not have seen its question).' });
        }, o.timeout || CALL_TIMEOUT);
        waiting.set(id, { resolve, conn: c, timer });
        c.send({ type: 'call', id, name, input: input || {} });
      });
    },
    close() {
      for (const c of conns) c.close(1001);
      server.close();
    },
  };
}

module.exports = { listen, originAllowed, PORTS };
