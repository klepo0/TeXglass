/*
 * The viewer's end of `texglass mcp` (src/mcp-cli.js, src/mcp-bridge.js): while
 * the Settings switch "AI apps on this computer" is on, the viewer connects to
 * ws://127.0.0.1:47391 (or the next two ports) and runs the tools an AI app on
 * this computer calls: Claude Desktop, Cursor, VS Code and the like, with the
 * reader's own subscription. The tools are the AI assistant's (src/agent-tools.js).
 *
 *   const link = TeXglassMcpLink.attach({
 *     document, tools,                      // tools from TeXglassAgentTools.make(host)
 *     session,                              // { get, set }: sessionStorage (what the reader allowed, this tab only)
 *     paper: () => ({ key, title } | null), // key changes when another document is opened or its source changes
 *     allowed: () => true,                  // false: this paper is never sent (from a private repository)
 *     WebSocket,                            // optional, for tests
 *   });
 *   link.setEnabled(true | false); link.status(); // 'off' | 'waiting' | 'connected'
 *
 * The reader stays in charge, on cards at the foot of the page:
 * - before the first call of an AI app in this tab: "Claude Desktop wants to use
 *   this TeXglass tab": Let it read · Read and change · Not now;
 * - before it reads their own notes, pins or decks (personal tools), once per kind;
 * - before anything is deleted (tools with confirm()).
 * Each change shows a line with Undo; the AI app can also undo_last_change.
 * Calls run one at a time; a call whose paper changed while it waited is refused.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TeXglassMcpLink = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const PORTS = [47391, 47392, 47393];
  const K = 'texglass:mcp-allow:'; // + the AI app's name → 'read' | 'write'
  const DONE_MS = 9000;

  function attach(o) {
    const doc = o.document;
    const WS = o.WebSocket || (typeof WebSocket !== 'undefined' ? WebSocket : null);
    const byName = new Map(o.tools.map((t) => [t.name, t]));
    let enabled = false, ws = null, open = false, client = null, retry = null, portAt = 0, delay = 1500;
    let shared = new Set(); // personal kinds the reader agreed to share on this connection
    let queue = Promise.resolve();
    const undos = []; // [{ label, undo }] newest last

    // --- the cards at the foot of the page ---------------------------------------------
    let box = null;
    function stack() {
      if (box && box.isConnected) return box;
      box = doc.createElement('div');
      box.className = 'tg-mcp';
      box.setAttribute('role', 'status');
      box.setAttribute('aria-live', 'polite');
      doc.body.appendChild(box);
      return box;
    }
    function card(cls, text) {
      const el = doc.createElement('div');
      el.className = 'tg-mcp-card ' + cls;
      const p = doc.createElement('p');
      p.textContent = text;
      el.appendChild(p);
      stack().appendChild(el);
      return el;
    }
    const appName = () => (client && client.name) || 'An AI app';
    /** A question with buttons [{ label, value, primary }]: a promise of the value picked (null if dropped). */
    function ask(text, buttons, isStart) {
      return new Promise((resolve) => {
        const el = card('tg-mcp-ask', text);
        el.__start = !!isStart;
        const row = doc.createElement('div');
        let done = false;
        const finish = (v) => {
          if (done) return;
          done = true;
          el.remove();
          resolve(v);
        };
        for (const b of buttons) {
          const btn = doc.createElement('button');
          btn.type = 'button';
          btn.textContent = b.label;
          if (b.primary) btn.className = 'primary';
          btn.addEventListener('click', () => finish(b.value));
          row.appendChild(btn);
        }
        el.appendChild(row);
        el.__drop = () => finish(null);
        const first = row.querySelector('.primary') || row.firstChild;
        if (first && doc.hasFocus && doc.hasFocus()) first.focus({ preventScroll: true });
      });
    }
    /** Drop the questions of calls under way (all, with the Connect card too). */
    function dropQuestions(all) {
      if (box) box.querySelectorAll('.tg-mcp-ask').forEach((el) => (all || !el.__start) && el.__drop && el.__drop());
    }
    /** "Claude Desktop: Added a note at Theorem 2" with Undo, for a while. */
    function done(text, undo) {
      const el = card('tg-mcp-done', `${appName()}: ${text}`);
      const entry = undo ? { label: text, undo, el } : null;
      if (entry) {
        undos.push(entry);
        if (undos.length > 30) undos.shift();
        const b = doc.createElement('button');
        b.type = 'button';
        b.textContent = 'Undo';
        b.addEventListener('click', () => {
          const i = undos.indexOf(entry);
          if (i >= 0) undos.splice(i, 1);
          runUndo(entry, el);
        });
        el.appendChild(b);
      }
      setTimeout(() => el.remove(), DONE_MS);
    }
    function runUndo(entry, el) {
      try {
        entry.undo();
        if (el) el.remove();
        const note = card('tg-mcp-done', `Undone: ${entry.label}`);
        setTimeout(() => note.remove(), 4000);
        return { ok: true, undone: entry.label };
      } catch (e) {
        const msg = String(e.message || e);
        if (el) { const p = el.querySelector('p'); if (p) p.textContent = msg; }
        throw new Error(msg);
      }
    }

    // --- calls ---------------------------------------------------------------------------
    const allowKey = () => K + appName();
    async function permit(write) {
      let level = o.session.get(allowKey());
      if (!level) {
        const p = o.paper();
        level = await ask(`${appName()} on this computer wants to use this TeXglass tab${p && p.title ? ` (“${p.title.slice(0, 80)}”)` : ''}. It is sent what it asks to read.`, [
          { label: 'Let it read', value: 'read', primary: true },
          { label: 'Read and change', value: 'write' },
          { label: 'Not now', value: 'no' },
        ]);
        if (!level) return 'The reader did not answer in TeXglass.';
        if (level === 'no') return 'The reader said no in TeXglass. Do not try again unless they ask.';
        o.session.set(allowKey(), level);
      }
      if (write && level !== 'write') {
        const up = await ask(`${appName()} wants to make changes in TeXglass (notes, pins, slides, settings). Allow for this tab?`, [
          { label: 'Allow changes', value: true, primary: true },
          { label: 'Don’t', value: false },
        ]);
        if (!up) return 'The reader lets this app read only. Do not try to change things again unless they ask.';
        o.session.set(allowKey(), 'write');
      }
      return null;
    }

    async function call(name, input) {
      if (name === 'undo_last_change') {
        const refused = await permit(true);
        if (refused) throw new Error(refused);
        const entry = undos.pop();
        if (!entry) throw new Error('There is nothing to undo.');
        return runUndo(entry, entry.el && entry.el.isConnected ? entry.el : null);
      }
      const t = byName.get(name);
      if (!t) throw new Error(`No tool called ${name}.`);
      if (!o.allowed()) throw new Error('This paper is from a private repository: TeXglass does not send it to AI apps.');
      const paper = o.paper();
      const key = paper && paper.key;
      const refused = await permit(!!t.write);
      if (refused) throw new Error(refused);
      if (t.personal && !shared.has(t.personal.kind)) {
        const yes = await ask(`${appName()} asks to read ${t.personal.what}.`, [
          { label: 'Share', value: true, primary: true }, { label: 'Don’t share', value: false },
        ]);
        if (!yes) throw new Error(`The reader chose not to share ${t.personal.what.replace(/^your /, 'their ')}. Carry on without them and do not ask again unless they do.`);
        shared.add(t.personal.kind);
      }
      if (t.confirm) {
        const yes = await ask(`${appName()}: ${t.confirm(input)}`, [{ label: 'Delete', value: true, primary: true }, { label: 'Keep', value: false }]);
        if (!yes) throw new Error('The reader said no. Do not try again unless they ask.');
      }
      const now = o.paper();
      if ((now && now.key) !== key || !o.allowed()) throw new Error('The reader opened another paper or changed it while TeXglass asked them; call the tool again.');
      const r = await t.run(input || {});
      if (r.done) done(r.done, r.undo);
      return r.result === undefined ? { ok: true } : r.result;
    }

    function onCall(msg) {
      queue = queue.then(async () => {
        const reply = { type: 'result', id: msg.id };
        try {
          reply.result = await call(String(msg.name), msg.input && typeof msg.input === 'object' ? msg.input : {});
        } catch (e) {
          reply.error = String((e && e.message) || e);
        }
        send(reply);
        sendState();
      });
    }

    // --- the connection --------------------------------------------------------------------
    function send(m) {
      if (ws && open) {
        try { ws.send(JSON.stringify(m)); } catch (e) { /* closing */ }
      }
    }
    const visible = () => doc.visibilityState !== 'hidden';
    function sendState() {
      const p = o.allowed() ? o.paper() : null;
      send({ type: 'state', paper: p ? { title: p.title || '' } : null, visible: visible() });
    }
    function connect() {
      retry = null;
      if (!enabled || ws || !WS) return;
      const port = PORTS[portAt % PORTS.length];
      let s;
      try { s = new WS('ws://127.0.0.1:' + port); } catch (e) { return later(); }
      ws = s;
      s.onopen = () => {
        if (ws !== s) return;
        open = true;
        delay = 1500;
        sendState();
      };
      s.onmessage = (ev) => {
        if (ws !== s) return;
        let m;
        try { m = JSON.parse(ev.data); } catch (e) { return; }
        if (!m || typeof m !== 'object') return;
        if (m.type === 'hello') {
          const was = appName();
          client = m.client && typeof m.client === 'object' ? { name: String(m.client.name || '').slice(0, 60) || 'An AI app' } : null;
          if (appName() !== was) shared = new Set();
        } else if (m.type === 'call') onCall(m);
      };
      s.onclose = () => {
        if (ws !== s) return; // an older socket, switched off since
        const was = open;
        ws = null;
        open = false;
        shared = new Set();
        dropQuestions();
        if (!was) portAt++; // nobody there: try the next port
        later(was ? 1000 : undefined);
      };
      s.onerror = () => { /* onclose follows */ };
    }
    function later(ms) {
      if (!enabled || retry) return;
      // a round over every port, then wait longer each time (at most 20 s)
      const wait = ms || (portAt % PORTS.length === 0 ? (delay = Math.min(delay * 1.6, 20000)) : 200);
      retry = setTimeout(connect, wait);
    }
    /**
     * Chrome asks the reader before a web page may reach apps on this computer ("Local
     * network access", the loopback-network permission). The page should not set that
     * question off by itself as it loads: when it is still to be asked, a card asks first,
     * and its Connect button (a click) starts the connection. Switching the setting on is
     * such a click too. Browsers without the permission just connect.
     */
    async function permissionState() {
      const perms = doc.defaultView && doc.defaultView.navigator && doc.defaultView.navigator.permissions;
      if (!perms || !perms.query) return null;
      for (const name of ['loopback-network', 'local-network', 'local-network-access']) {
        try { return (await perms.query({ name })).state; } catch (e) { /* not this name */ }
      }
      return null;
    }
    let startCard = null;
    async function start(byClick) {
      if (byClick) { connect(); return; }
      const state = await permissionState();
      if (!enabled || ws) return;
      if (state === 'prompt' || state === 'denied') {
        if (startCard) return;
        const denied = state === 'denied';
        startCard = ask(denied
          ? 'AI apps on this computer: your browser blocks this page from reaching them. Allow “Apps on this device” (Local network access) in the site settings, by the address bar, then reload.'
          : 'AI apps on this computer (MCP) is on. Connect this tab? Your browser asks once whether TeXglass may reach apps on this device.',
        denied ? [{ label: 'OK', value: false, primary: true }] : [{ label: 'Connect', value: true, primary: true }, { label: 'Not now', value: false }], true);
        const go = await startCard;
        startCard = null;
        if (go && enabled) connect();
        return;
      }
      connect();
    }
    function onVisible() {
      if (!open) return;
      sendState();
      if (visible()) send({ type: 'active' });
    }
    doc.addEventListener('visibilitychange', onVisible);
    if (doc.defaultView) doc.defaultView.addEventListener('focus', onVisible);

    return {
      /** byClick: the reader switched it on just now (Settings), so the browser may ask at once. */
      setEnabled(on, byClick) {
        on = !!on;
        if (on === enabled) return;
        enabled = on;
        if (on) { delay = 1500; start(!!byClick); return; }
        clearTimeout(retry);
        retry = null;
        dropQuestions(true);
        if (ws) { try { ws.close(); } catch (e) { /* gone */ } }
        ws = null;
        open = false;
      },
      paperChanged() { dropQuestions(); sendState(); },
      status: () => (!enabled ? 'off' : open ? 'connected' : 'waiting'),
      client: () => (open && client ? client.name : null),
    };
  }

  return { attach, PORTS };
});
