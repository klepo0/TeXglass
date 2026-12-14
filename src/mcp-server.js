/*
 * A small Model Context Protocol (MCP) server: the JSON-RPC messages an AI app
 * (Claude Desktop, Cursor, VS Code, Claude Code, …) sends to the tools it was given,
 * and the stdio transport it starts them with. No dependencies, so the npm CLI
 * (`texglass mcp`, bin/texglass.js) and FlexTeX's Electron main process can both
 * use it: each brings its own tools and its own call().
 *
 *   const server = TeXglassMcp.create({
 *     name: 'texglass', version: '1.3.0', instructions: '…',
 *     tools: () => [{ name, description, inputSchema, annotations }],
 *     call: async (name, args, client) => ({ result } | { error }),  // client: { name, version } of the AI app
 *     onClient: (client) => {},                                       // optional: the AI app said who it is
 *   });
 *   const reply = await server.handle(message);   // one JSON-RPC message in, its reply (or null) out
 *   TeXglassMcp.serveStdio(server, process.stdin, process.stdout);
 *
 * result is sent back as JSON text; error as a tool error the model reads (isError).
 * Logs go to stderr only: stdout carries the protocol.
 */
'use strict';

const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

function create(o) {
  let client = { name: 'An AI app', version: '' };
  const ok = (id, result) => ({ jsonrpc: '2.0', id, result });
  const fail = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });

  async function handle(msg) {
    if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0') return fail(null, -32600, 'Invalid request');
    const { id, method, params } = msg;
    const note = id === undefined || id === null; // notifications get no reply
    if (typeof method !== 'string') return note ? null : fail(id, -32600, 'Invalid request'); // (a reply to us: none expected)
    switch (method) {
      case 'initialize': {
        const asked = params && params.protocolVersion;
        const info = params && params.clientInfo;
        if (info && info.name) client = { name: String(info.title || info.name).slice(0, 60), version: String(info.version || '') };
        if (o.onClient) o.onClient(client);
        return ok(id, {
          protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: o.name, title: o.title || o.name, version: o.version },
          instructions: o.instructions || undefined,
        });
      }
      case 'ping':
        return note ? null : ok(id, {});
      case 'tools/list':
        return ok(id, { tools: o.tools() });
      case 'tools/call': {
        const name = params && params.name;
        if (!o.tools().some((t) => t.name === name)) return fail(id, -32602, `Unknown tool: ${name}`);
        let out;
        try {
          out = await o.call(name, (params && params.arguments) || {}, client);
        } catch (e) {
          out = { error: String((e && e.message) || e) };
        }
        if (out && out.error !== undefined) return ok(id, { content: [{ type: 'text', text: String(out.error) }], isError: true });
        const r = out ? out.result : undefined;
        return ok(id, { content: [{ type: 'text', text: typeof r === 'string' ? r : JSON.stringify(r === undefined ? { ok: true } : r, null, 1) }] });
      }
      case 'resources/list':
        return ok(id, { resources: [] });
      case 'prompts/list':
        return ok(id, { prompts: [] });
      default:
        if (note || method.startsWith('notifications/')) return null;
        return fail(id, -32601, `Method not found: ${method}`);
    }
  }
  return { handle, client: () => client };
}

/** Newline-delimited JSON-RPC over a pair of streams (MCP's stdio transport). */
function serveStdio(server, input, output, log = (s) => process.stderr.write(s + '\n')) {
  let buf = '';
  const send = (m) => { if (m) output.write(JSON.stringify(m) + '\n'); };
  input.setEncoding('utf8');
  input.on('data', (chunk) => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch (e) {
        send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
        continue;
      }
      const list = Array.isArray(msg) ? msg : [msg];
      for (const m of list) {
        server.handle(m).then(send, (e) => log('texglass mcp: ' + (e && e.stack || e)));
      }
    }
  });
  return { send };
}

module.exports = { create, serveStdio, VERSIONS };
