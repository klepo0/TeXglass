/*
 * `texglass mcp`: TeXglass as an MCP server for AI apps on this computer
 * (Claude Desktop, Cursor, VS Code, Claude Code, …), so the reader can
 * use the AI subscription they already have, with no API key in TeXglass.
 *
 * The AI app starts this process and talks to it over stdio (src/mcp-server.js).
 * The tools are the AI assistant's (src/agent-tools.js): the same names, schemas
 * and behaviour. They run in the TeXglass viewer open in the browser, which
 * connects to this process over a WebSocket on 127.0.0.1 (src/mcp-bridge.js) while
 * the reader has switched on Settings → AI apps on this computer. The viewer asks
 * the reader before the AI app may read the paper, before it changes anything,
 * and before it reads their notes, pins or slide decks (src/mcp-link.js).
 *
 *   texglass mcp [--port 47391|47392|47393] [--origin <viewer address>]
 */
'use strict';
const path = require('path');
const TeXglassAgentTools = require('./agent-tools.js');
const TeXglassMcp = require('./mcp-server.js');
const TeXglassBridge = require('./mcp-bridge.js');

const VIEWER = 'https://klepo0.github.io/TeXglass/';
const NOT_CONNECTED = 'No TeXglass viewer is connected. Ask the reader to open TeXglass in Chrome, Edge or Firefox ' +
  `(${VIEWER}, or the TeXglass browser extension's viewer), open the paper, and switch on ` +
  '… → Settings → “AI apps on this computer”. Then try again.';
const INSTRUCTIONS = 'TeXglass is a reader for LaTeX papers with rendered maths, open in the reader’s browser. These tools read the paper open there ' +
  '(start with paper_overview; read_result, read_section, find_results, search_text; current_view is what is on the reader’s screen) and act in it ' +
  '(go_to, add_note, edit_note, pin, create_slide_deck, add_slides, change_setting, open_arxiv_paper; undo_last_change takes the last change back). ' +
  'Maths comes as TeX. The reader is asked in TeXglass before you may read the paper, change anything, or see their own notes, pins and decks; ' +
  'if they say no, carry on without and do not ask again unless they do. If a tool says no viewer is connected, call texglass_status and pass on what it says.';

/** The assistant's tools as MCP tools: name, schema, and whether they change or delete things. */
function toolList() {
  const sample = TeXglassAgentTools.make({ root: null });
  const tools = sample.map((t) => ({
    name: t.name,
    title: t.name.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()),
    description: t.name === 'open_arxiv_paper'
      ? 'Open an arXiv paper in the reader’s TeXglass tab, in place of the open one. Later calls read the new paper.'
      : t.description,
    inputSchema: t.input_schema,
    annotations: { readOnlyHint: !t.write, destructiveHint: !!t.confirm, openWorldHint: t.name === 'open_arxiv_paper' },
  }));
  tools.push({
    name: 'undo_last_change',
    title: 'Undo last change',
    description: 'Take back the last change made through these tools (a note, pin, slide deck or setting), as the reader’s Undo button would.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  });
  tools.push({
    name: 'texglass_status',
    title: 'TeXglass status',
    description: 'Whether a TeXglass viewer is connected and which paper it shows, or how the reader connects one.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
  });
  return tools;
}

function parse(args) {
  const o = { ports: null, origins: [] };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--port') o.ports = [Number(args[++i])];
    else if (args[i] === '--origin') o.origins.push(String(args[++i]).replace(/\/$/, ''));
    else if (args[i] === '-h' || args[i] === '--help') o.help = true;
    else throw new Error(`Unknown option for texglass mcp: ${args[i]}`);
  }
  if (o.ports && !TeXglassBridge.PORTS.includes(o.ports[0])) throw new Error(`--port: the viewer looks only on ${TeXglassBridge.PORTS.join(', ')}.`);
  return o;
}

const HELP = 'Usage: texglass mcp [--port N] [--origin URL]\n\n' +
  'Runs TeXglass as an MCP server for an AI app on this computer (Claude Desktop,\n' +
  'Cursor, VS Code…). Add it to the app as a local (stdio) server with the command\n' +
  '  npx -y texglass mcp\n' +
  'then switch on … → Settings → "AI apps on this computer" in the TeXglass viewer.\n\n' +
  '  --port N      listen for the viewer on port N: 47391, 47392 or 47393 (default: the first free)\n' +
  '  --origin URL  also let a viewer served from URL connect (default: the public viewer,\n' +
  '                localhost and the browser extension)';

function run(args, io = { stdin: process.stdin, stdout: process.stdout, stderr: process.stderr }) {
  let o;
  try { o = parse(args); } catch (e) {
    io.stderr.write(e.message + '\n');
    process.exitCode = 1;
    return null;
  }
  if (o.help || io.stdin.isTTY) {
    io.stdout.write(HELP + '\n');
    if (!o.help) io.stdout.write('\n(It is started by the AI app, which talks to it over stdin/stdout.)\n');
    return null;
  }
  const log = (s) => io.stderr.write('texglass mcp: ' + s + '\n');
  const pkg = require(path.join(__dirname, '..', 'package.json'));
  const bridge = TeXglassBridge.listen({ ports: o.ports || undefined, origins: o.origins, log });
  let listenError = null;
  bridge.ready.then((p) => log(`waiting for the TeXglass viewer on ws://127.0.0.1:${p}`), (e) => { listenError = e.message; log(e.message); });
  const tools = toolList();

  const server = TeXglassMcp.create({
    name: 'texglass',
    title: 'TeXglass',
    version: pkg.version,
    instructions: INSTRUCTIONS,
    tools: () => tools,
    onClient: (client) => bridge.setClient(client),
    async call(name, input) {
      if (name === 'texglass_status') {
        if (listenError) return { result: { connected: false, problem: listenError } };
        await bridge.ready.catch(() => {});
        const v = bridge.viewers();
        if (!v.length) return { result: { connected: false, port: bridge.port, howToConnect: NOT_CONNECTED } };
        const cur = v.find((x) => x.active);
        return { result: { connected: true, tabs: v.length, paper: cur && cur.paper ? cur.paper.title || '(untitled)' : null } };
      }
      if (listenError) return { error: listenError };
      const out = await bridge.call(name, input);
      if (out.error === 'NOT_CONNECTED') return { error: NOT_CONNECTED };
      return out;
    },
  });
  TeXglassMcp.serveStdio(server, io.stdin, io.stdout, log);
  io.stdin.on('end', () => { bridge.close(); });
  return { server, bridge };
}

module.exports = { run, toolList, INSTRUCTIONS };
