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
const fs = require('fs');
const os = require('os');
const path = require('path');
const TeXglassAgentTools = require('./agent-tools.js');
const TeXglassMcp = require('./mcp-server.js');
const TeXglassBridge = require('./mcp-bridge.js');

const VIEWER = 'https://klepo0.github.io/TeXglass/';
const NOT_CONNECTED = 'No TeXglass viewer is connected. Ask the reader to open TeXglass in Chrome, Edge or Firefox ' +
  `(${VIEWER}, or the TeXglass browser extension's viewer), open the paper, and switch on ` +
  '… → Settings → “AI apps on this computer”. Then try again.';
const INSTRUCTIONS = 'TeXglass is a reader for LaTeX papers with rendered maths, open in the reader’s browser. These tools read the paper open there ' +
  '(start with paper_overview; read_paper gives the whole paper page by page and read_source its LaTeX; read_result, read_section, find_results, search_text; ' +
  'list_results, list_references, list_notation and dependency_map list its parts; current_view is what is on the reader’s screen) and act in it ' +
  '(go_to, add_note, edit_note, pin (results, equations, figures, tables, proofs), pin_text (words, a paragraph or the reader’s selection), save_pin_set, remove_from_pin_set, order_pin_set, delete_pin_set, create_slide_deck, add_slides, edit_slide, reorder_slides, remove_slide_box, remove_slides, export_slide_deck (read_slide_deck shows a deck’s slides and boxes), change_setting, open_arxiv_paper; open_tex opens LaTeX you have, as text or a .tex file on this computer; ' +
  'undo_last_change takes the last change back). ' +
  'Maths comes as TeX. The reader is asked in TeXglass before you may read the paper, change anything, or see their own notes, pins and decks; ' +
  'if they say no, carry on without and do not ask again unless they do. If a tool says no viewer is connected, call texglass_status and pass on what it says.';

const TEX_MAIN = /\.(tex|ltx|latex|tmd)$/i;
// what a paper's folder may hold that the viewer uses: LaTeX, styles, bibliographies, figures
const TEX_PART = /\.(tex|ltx|latex|sty|cls|bib|bbl|bst|def|cfg|clo|png|jpe?g|gif|svg|webp|pdf|eps|epsi|ps)$/i;
const MAX_FILES = 400;
const MAX_BYTES = 30 << 20;

/**
 * A .tex file on this computer, for open_tex's path: { files: { path: base64 }, main, name }.
 * Only LaTeX files are read (not any file the path names). When the file pulls in others
 * (\input, \include, a local package, a bibliography, figures), the LaTeX, bibliography and
 * figure files in its folder and the folders below it come too, so the viewer can put them together.
 */
function readTexPath(p) {
  let file = String(p || '').trim();
  if (file.startsWith('file://')) file = decodeURIComponent(new URL(file).pathname).replace(/^\/([A-Za-z]:)/, '$1');
  if (file === '~' || file.startsWith('~/') || file.startsWith('~\\')) file = path.join(os.homedir(), file.slice(1));
  file = path.resolve(file);
  if (!TEX_MAIN.test(file)) throw new Error('path must be a LaTeX file (.tex, .ltx, .latex or .tmd).');
  let st;
  try { st = fs.statSync(file); } catch (e) { throw new Error(`There is no file at ${file}.`); }
  // a link named .tex must lead to a LaTeX file too
  if (!TEX_MAIN.test(fs.realpathSync(file))) throw new Error('path must be a LaTeX file (.tex, .ltx, .latex or .tmd).');
  if (!st.isFile()) throw new Error(`${file} is not a file.`);
  if (st.size > MAX_BYTES) throw new Error(`${file} is too large to open.`);
  // the bytes go as they are (the viewer reads Latin-1 files too); the text only to see what it pulls in
  const bytes0 = fs.readFileSync(file);
  const text = bytes0.toString('utf8');
  const name = path.basename(file);
  const pulls = /\\(input|include|subfile|import|subimport|includegraphics|bibliography|addbibresource|usepackage|RequirePackage)\b/.test(text.replace(/(^|[^\\])%.*$/gm, '$1'));
  const files = {};
  // a TeXmark file opens on its own (the folder loader reads LaTeX mains only)
  if (!pulls || /\.tmd$/i.test(file)) {
    files[name] = bytes0.toString('base64');
    return { files, main: name, name };
  }
  const dir = path.dirname(file);
  let bytes = 0, count = 0;
  const walk = (d, rel, depth) => {
    let list;
    try { list = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return; }
    for (const e of list) {
      if (count >= MAX_FILES || bytes > MAX_BYTES) return;
      if (e.name.startsWith('.') || e.name === 'node_modules') continue;
      const full = path.join(d, e.name);
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) { if (depth < 4) walk(full, r, depth + 1); continue; }
      if (!e.isFile() || !TEX_PART.test(e.name)) continue;
      let size;
      try { size = fs.statSync(full).size; } catch (err) { continue; }
      if (bytes + size > MAX_BYTES) continue;
      try { files[r] = fs.readFileSync(full).toString('base64'); } catch (err) { continue; }
      bytes += size;
      count++;
    }
  };
  walk(dir, '', 0);
  files[name] = bytes0.toString('base64');
  // files with no extension come only when an \\input or \\include names them exactly (as TeX allows)
  const named = (src) => Array.from(src.replace(/(^|[^\\])%.*$/gm, '$1').matchAll(/\\(?:input|include|subfile)\s*\{([^}]+)\}|\\input\s+([^\s{}\\]+)/g), (m) => (m[1] || m[2]).trim());
  const realDir = fs.realpathSync(dir);
  const queue = [text].concat(Object.keys(files).filter((k) => /\.(tex|ltx|latex)$/i.test(k) && k !== name).map((k) => Buffer.from(files[k], 'base64').toString('utf8')));
  while (queue.length && count < MAX_FILES) {
    for (const ref of named(queue.shift())) {
      if (path.extname(ref) || files[ref]) continue;
      // inside the paper's folder only, after links are followed (a link out of it is refused)
      let full, st2;
      try { full = fs.realpathSync(path.resolve(dir, ref)); st2 = fs.statSync(full); } catch (e) { continue; }
      if (!full.startsWith(realDir + path.sep)) continue;
      if (!st2.isFile() || bytes + st2.size > MAX_BYTES) continue;
      const buf = fs.readFileSync(full);
      files[ref.split(path.sep).join('/')] = buf.toString('base64');
      bytes += st2.size;
      count++;
      queue.push(buf.toString('utf8'));
    }
  }
  return { files, main: name, name };
}

/** The assistant's tools as MCP tools: name, schema, and whether they change or delete things. */
function toolList() {
  const sample = TeXglassAgentTools.make({ root: null });
  const tools = sample.map((t) => ({
    name: t.name,
    title: t.name.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()),
    description: t.name === 'open_arxiv_paper'
      ? 'Open an arXiv paper in the reader’s TeXglass tab, in place of the open one. Later calls read the new paper.'
      : t.name === 'open_tex'
        ? 'Open LaTeX in the reader’s TeXglass tab, in place of the open paper, and render it. Give the LaTeX itself as tex ' +
          '(pasted or attached in this chat), or path: a .tex file on this computer (its \\input files, packages, ' +
          'bibliography and figures in the same folder come too). Later calls read it, e.g. read_paper or list_results.'
        : t.description,
    inputSchema: t.name === 'open_tex'
      ? Object.assign({}, t.input_schema, {
        properties: Object.assign({}, t.input_schema.properties, { path: { type: 'string', description: 'A .tex file on this computer (absolute path, or ~/…), instead of tex.' } }),
        required: [],
      })
      : t.input_schema,
    annotations: { readOnlyHint: !t.write, destructiveHint: !!t.confirm, openWorldHint: t.name === 'open_arxiv_paper' },
  }));
  tools.push({
    name: 'undo_last_change',
    title: 'Undo last change',
    description: 'Take back the last change made through these tools (a note, pin, pin set, slide deck or setting), as the reader’s Undo button would.',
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
      if (name === 'open_tex' && input && input.path) {
        try {
          const read = readTexPath(input.path);
          input = { files: read.files, main: read.main, name: input.name || read.name };
        } catch (e) { return { error: e.message }; }
      }
      const out = await bridge.call(name, input);
      if (out.error === 'NOT_CONNECTED') return { error: NOT_CONNECTED };
      return out;
    },
  });
  TeXglassMcp.serveStdio(server, io.stdin, io.stdout, log);
  io.stdin.on('end', () => { bridge.close(); });
  return { server, bridge };
}

module.exports = { run, toolList, readTexPath, INSTRUCTIONS };
