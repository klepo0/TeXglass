/*
 * The viewer's end of `texglass mcp` (src/mcp-cli.js, src/mcp-bridge.js): while
 * the Settings switch "AI apps on this computer" is on, the viewer connects to
 * every `texglass mcp` on ws://127.0.0.1:47391–47393 (one per AI app) and runs the tools an AI app on
 * this computer calls: Claude Desktop, Cursor, VS Code and the like, with the
 * reader's own subscription. The tools are the AI assistant's (src/agent-tools.js).
 *
 *   const link = TeXglassMcpLink.attach({
 *     document, tools,                      // tools from TeXglassAgentTools.make(host)
 *     session,                              // { get, set }: sessionStorage (what the reader allowed, this tab only)
 *     paper: () => ({ key, doc, title } | null), // key changes when another document is opened or its source
 *                                           // changes; doc only when another document is opened
 *     allowed: () => true,                  // false: this paper is never sent (from a private repository)
 *     settled: () => promise,               // optional: resolves once the preview shows the current source
 *     WebSocket,                            // optional, for tests
 *   });
 *   link.setEnabled(true | false); link.status(); // 'off' | 'waiting' | 'connected'
 *
 * The reader stays in charge, on cards at the foot of the page:
 * - before the first call of an AI app in this tab: "Claude Desktop wants to use
 *   this TeXglass tab": Let it read · Read and change · Not now;
 * - before it reads their own notes, pins or decks (personal tools), once per kind;
 * - before anything is deleted (tools with confirm()).
 * Each change shows a line with Undo; the AI app can also undo_last_change. Undo
 * works only in the document the change was made in. Calls run one at a time per
 * app; a call whose paper changed while it waited, or that is still queued when the
 * reader switches access off, is refused.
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
    let enabled = false, retry = null, delay = 1500;
    // one connection per `texglass mcp` that answers (two AI apps run one each, on the next port)
    const conns = new Map(); // port → { ws, open, client, shared, undos, queue, live }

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
    const nameOf = (c) => (c && c.client && c.client.name) || 'An AI app';
    /** A question with buttons [{ label, value, primary }]: a promise of the value picked (null if dropped). */
    function ask(text, buttons, isStart, conn) {
      return new Promise((resolve) => {
        const el = card('tg-mcp-ask', text);
        el.__start = !!isStart;
        el.__conn = conn || null;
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
    /** Drop the questions of calls under way (all, with the Connect card too); of one connection only when given. */
    function dropQuestions(all, c) {
      if (box) box.querySelectorAll('.tg-mcp-ask').forEach((el) => (all || !el.__start) && (!c || el.__conn === c) && el.__drop && el.__drop());
    }
    const docOf = () => { const p = o.paper(); return p ? p.doc || p.key : null; };
    /** "Claude Desktop: Added a note at Theorem 2" with Undo, for a while. Undo is bound to this document. */
    function done(c, text, undo) {
      const el = card('tg-mcp-done', `${nameOf(c)}: ${text}`);
      const entry = undo ? { label: text, undo, el, doc: docOf() } : null;
      if (entry) {
        c.undos.push(entry);
        if (c.undos.length > 30) c.undos.shift();
        const b = doc.createElement('button');
        b.type = 'button';
        b.textContent = 'Undo';
        b.addEventListener('click', () => {
          const i = c.undos.indexOf(entry);
          if (i >= 0) c.undos.splice(i, 1);
          try { runUndo(entry, el); } catch (e) { /* shown on the line */ }
        });
        el.appendChild(b);
      }
      setTimeout(() => el.remove(), DONE_MS);
    }
    function runUndo(entry, el) {
      try {
        if (entry.doc !== docOf()) throw new Error('That change was made in another paper (or before it was reloaded), so Undo left it as it is.');
        entry.undo();
        if (el) el.remove();
        const note = card('tg-mcp-done', `Undone: ${entry.label}`);
        setTimeout(() => note.remove(), 4000);
        return { ok: true, undone: entry.label };
      } catch (e) {
        const msg = String(e.message || e);
        if (el && el.isConnected) {
          const p = el.querySelector('p');
          if (p) p.textContent = msg;
          const b = el.querySelector('button');
          if (b) b.remove();
        }
        throw new Error(msg);
      }
    }

    // --- calls ---------------------------------------------------------------------------
    const Gone = 'TeXglass is no longer connected to this app (the reader switched it off or the tab disconnected).';
    async function permit(c, write) {
      const key = K + nameOf(c);
      let level = o.session.get(key);
      if (!level) {
        const p = o.paper();
        level = await ask(`${nameOf(c)} on this computer wants to use this TeXglass tab${p && p.title ? ` (“${p.title.slice(0, 80)}”)` : ''}. It is sent what it asks to read.`, [
          { label: 'Let it read', value: 'read', primary: true },
          { label: 'Read and change', value: 'write' },
          { label: 'Not now', value: 'no' },
        ], false, c);
        if (!c.live()) throw new Error(Gone);
        if (!level) return 'The reader did not answer in TeXglass.';
        if (level === 'no') return 'The reader said no in TeXglass. Do not try again unless they ask.';
        o.session.set(key, level);
      }
      if (write && level !== 'write') {
        const up = await ask(`${nameOf(c)} wants to make changes in TeXglass (notes, pins, slides, settings). Allow for this tab?`, [
          { label: 'Allow changes', value: true, primary: true },
          { label: 'Don’t', value: false },
        ], false, c);
        if (!c.live()) throw new Error(Gone);
        if (!up) return 'The reader lets this app read only. Do not try to change things again unless they ask.';
        o.session.set(key, 'write');
      }
      return null;
    }

    async function call(c, name, input) {
      if (!c.live()) throw new Error(Gone);
      if (name === 'undo_last_change') {
        const refused = await permit(c, true);
        if (refused) throw new Error(refused);
        const entry = c.undos.pop();
        if (!entry) throw new Error('There is nothing to undo.');
        return runUndo(entry, entry.el && entry.el.isConnected ? entry.el : null);
      }
      const t = byName.get(name);
      if (!t) throw new Error(`No tool called ${name}.`);
      if (o.settled) await o.settled(); // a paper just opened (by the app or the reader) is drawn first
      if (!c.live()) throw new Error(Gone);
      if (!o.allowed()) throw new Error('This paper is from a private repository: TeXglass does not send it to AI apps.');
      const paper = o.paper();
      const key = paper && paper.key;
      const refused = await permit(c, !!t.write);
      if (refused) throw new Error(refused);
      if (t.personal && !c.shared.has(t.personal.kind)) {
        const yes = await ask(`${nameOf(c)} asks to read ${t.personal.what}.`, [
          { label: 'Share', value: true, primary: true }, { label: 'Don’t share', value: false },
        ], false, c);
        if (!c.live()) throw new Error(Gone);
        if (!yes) throw new Error(`The reader chose not to share ${t.personal.what.replace(/^your /, 'their ')}. Carry on without them and do not ask again unless they do.`);
        c.shared.add(t.personal.kind);
      }
      // confirm() gives the question, or nothing when this call deletes or replaces nothing
      const question = t.confirm && t.confirm(input || {});
      if (question) {
        const yes = await ask(`${nameOf(c)}: ${question}`, [{ label: /^Replace/.test(question) ? 'Replace' : 'Delete', value: true, primary: true }, { label: 'Keep', value: false }], false, c);
        if (!c.live()) throw new Error(Gone);
        if (!yes) throw new Error('The reader said no. Do not try again unless they ask.');
      }
      if (o.settled) await o.settled();
      const now = o.paper();
      if ((now && now.key) !== key || !o.allowed()) throw new Error('The reader opened another paper or changed it while TeXglass asked them; call the tool again.');
      const r = await t.run(input || {});
      if (r.done) done(c, r.done, r.undo);
      return r.result === undefined ? { ok: true } : r.result;
    }

    function onCall(c, msg) {
      // one at a time per app; a call still queued when the app is cut off is refused, not run
      c.queue = c.queue.then(async () => {
        const reply = { type: 'result', id: msg.id };
        try {
          reply.result = await call(c, String(msg.name), msg.input && typeof msg.input === 'object' ? msg.input : {});
        } catch (e) {
          reply.error = String((e && e.message) || e);
        }
        send(c, reply);
        sendState(c);
      });
    }

    // --- the connections -------------------------------------------------------------------
    function send(c, m) {
      if (c.open && c.live()) {
        try { c.ws.send(JSON.stringify(m)); } catch (e) { /* closing */ }
      }
    }
    const visible = () => doc.visibilityState !== 'hidden';
    function sendState(c) {
      const p = o.allowed() ? o.paper() : null;
      send(c, { type: 'state', paper: p ? { title: p.title || '' } : null, visible: visible() });
    }
    const each = (f) => { for (const c of conns.values()) if (c.open) f(c); };
    /** Try every port that has no connection yet; again later, waiting longer each round. */
    function connect() {
      retry = null;
      if (!enabled || !WS) return;
      for (const port of PORTS) {
        if (conns.has(port)) continue;
        let s;
        try { s = new WS('ws://127.0.0.1:' + port); } catch (e) { continue; }
        const c = { ws: s, open: false, client: null, shared: new Set(), undos: [], queue: Promise.resolve() };
        c.live = () => enabled && conns.get(port) === c;
        conns.set(port, c);
        s.onopen = () => {
          if (!c.live()) return;
          c.open = true;
          delay = 1500;
          sendState(c);
          if (visible() && doc.hasFocus && doc.hasFocus()) send(c, { type: 'active' });
        };
        s.onmessage = (ev) => {
          if (!c.live()) return;
          let m;
          try { m = JSON.parse(ev.data); } catch (e) { return; }
          if (!m || typeof m !== 'object') return;
          if (m.type === 'hello') {
            const was = nameOf(c);
            c.client = m.client && typeof m.client === 'object' ? { name: String(m.client.name || '').slice(0, 60) || 'An AI app' } : null;
            if (nameOf(c) !== was) c.shared = new Set();
          } else if (m.type === 'call') onCall(c, m);
        };
        s.onclose = () => {
          if (conns.get(port) !== c) return; // switched off since
          const was = c.open;
          conns.delete(port);
          dropQuestions(false, c);
          later(was ? 1000 : undefined);
        };
        s.onerror = () => { /* onclose follows */ };
      }
    }
    function later(ms) {
      if (!enabled || retry || conns.size >= PORTS.length) return;
      retry = setTimeout(connect, ms || (delay = Math.min(delay * 1.6, 20000)));
    }
    /**
     * Chrome asks the reader before a web page may reach apps on this computer ("Local
     * network access", the loopback-network permission). The page should not set that
     * question off by itself as it loads: when it is still to be asked, a card asks first,
     * and its Connect button (a click) starts the connection. Switching the setting on is
     * such a click too. Browsers without the permission just connect.
     *
     * Browsers built on Electron, such as the browser inside the Claude desktop app or
     * Cursor's, can answer "denied" to the question while a real connection would still
     * be let through or asked about (the answer comes from a different handler, which may
     * not know the newer permission names). So "denied" is not taken at its word: the card
     * offers to try anyway, and says where to allow it only if that try reaches nothing.
     */
    async function permissionState() {
      const perms = doc.defaultView && doc.defaultView.navigator && doc.defaultView.navigator.permissions;
      if (!perms || !perms.query) return null;
      const seen = [];
      for (const name of ['loopback-network', 'local-network-access', 'local-network']) {
        try { seen.push((await perms.query({ name })).state); } catch (e) { /* not this name */ }
      }
      if (seen.includes('granted')) return 'granted';
      if (seen.includes('prompt')) return 'prompt';
      return seen.length ? 'denied' : null;
    }
    let startCard = null;
    let hinted = false;
    /** After a try the browser said it would refuse: if nothing answered, say where to allow it. */
    function hintIfBlocked() {
      setTimeout(() => {
        if (!enabled || hinted || startCard || [...conns.values()].some((c) => c.open)) return;
        hinted = true;
        ask('AI apps on this computer: no AI app answered. Check that the app runs texglass mcp. If it does, your browser may be blocking this page from reaching apps on this device: allow “Local network access” (“Apps on this device”) for this site in the browser’s site settings or menu, then reload.',
          [{ label: 'OK', value: false, primary: true }], true);
      }, 4000);
    }
    async function start(byClick) {
      if (byClick) {
        connect();
        if (await permissionState() === 'denied') hintIfBlocked();
        return;
      }
      const state = await permissionState();
      if (!enabled || conns.size) return;
      if (state === 'prompt' || state === 'denied') {
        if (startCard) return;
        const denied = state === 'denied';
        startCard = ask(denied
          ? 'AI apps on this computer (MCP) is on. Connect this tab? Your browser may block TeXglass from reaching apps on this device; if it asks, allow it.'
          : 'AI apps on this computer (MCP) is on. Connect this tab? Your browser asks once whether TeXglass may reach apps on this device.',
        [{ label: 'Connect', value: true, primary: true }, { label: 'Not now', value: false }], true);
        const go = await startCard;
        startCard = null;
        if (go && enabled) { connect(); if (denied) hintIfBlocked(); }
        return;
      }
      connect();
    }
    function onVisible() {
      each((c) => {
        sendState(c);
        if (visible()) send(c, { type: 'active' });
      });
    }
    doc.addEventListener('visibilitychange', onVisible);
    // a click or key in the page marks this tab as the one used last too: an embedded browser
    // pane (Claude's, Cursor's) may never get window focus events while the reader works in it
    let lastPoke = 0;
    const poke = () => {
      const now = Date.now();
      if (now - lastPoke < 2000) return;
      lastPoke = now;
      each((c) => send(c, { type: 'active' }));
    };
    doc.addEventListener('pointerdown', poke, true);
    doc.addEventListener('keydown', poke, true);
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
        const all = [...conns.values()];
        conns.clear(); // live() is false from here on: queued calls are refused
        for (const c of all) { try { c.ws.close(); } catch (e) { /* gone */ } }
      },
      /** Another document: questions about the last one go, and so does Undo of changes made there. */
      paperChanged() {
        dropQuestions();
        for (const c of conns.values()) {
          for (const u of c.undos) if (u.el && u.el.isConnected) { const b = u.el.querySelector('button'); if (b) b.remove(); }
          c.undos.length = 0;
        }
        each(sendState);
      },
      status: () => (!enabled ? 'off' : [...conns.values()].some((c) => c.open) ? 'connected' : 'waiting'),
      clients: () => [...conns.values()].filter((c) => c.open).map(nameOf),
    };
  }

  return { attach, PORTS };
});
