#!/usr/bin/env node
/* Convert a .tex file to a standalone HTML page or an EPUB e-book:
 * texglass paper.tex [-o paper.html] [--root folder] [--reader] [--link-katex] [--epub]
 * texglass --sty  (copies texglass.sty, the optional LaTeX package, here)
 * texglass --ai-prompt  (prints the prompt that asks an AI chatbot for texglass.sty hints)
 * texglass mcp  (an MCP server for AI apps on this computer, src/mcp-cli.js) */
'use strict';
// before the converter loads: the MCP server needs none of it and should start fast
if (process.argv[2] === 'mcp') {
  // started by an AI app; it stays running, talking over stdin/stdout
  require('../src/mcp-cli.js').run(process.argv.slice(3));
  return; // (CommonJS: ends this script; the server keeps the process alive)
}
const fs = require('fs');
const path = require('path');
const katex = require('katex');
const TeXglass = require('../src/texglass.js');
const TeXglassExport = require('../src/export.js');
const TeXglassEpub = require('../src/epub.js');
const TeXglassArxiv = require('../src/arxiv.js');

const args = process.argv.slice(2);
if (!args.length || args.includes('-h') || args.includes('--help')) {
  console.log('Usage: texglass <file.tex> [-o out.html] [--root folder] [--reader] [--link-katex] [--epub]\n' +
    '       texglass --sty\n' +
    '       texglass --ai-prompt\n' +
    '       texglass mcp\n\n' +
    '  --root        the project folder, if the paper reads files above its own folder (\\input{../common});\n' +
    '                by default only the paper\'s folder is read\n' +
    '  --reader      add the reading tools: reference previews, notation on hover, the side panel\n' +
    '                (contents, map, notation index), Navigate (Ctrl+F, Ctrl+G) and Back\n' +
    '  --link-katex  load KaTeX\'s stylesheet and fonts from a CDN instead of putting them in the page\n' +
    '  --epub        write an EPUB e-book (out.epub) instead, with the maths as MathML, for e-readers\n' +
    '  --sty         copy texglass.sty into this folder: optional hints for TeXglass that LaTeX ignores\n' +
    '  --ai-prompt   print a prompt to give an AI chatbot with your .tex file; it suggests texglass.sty hints\n' +
    '  mcp           run as an MCP server, so an AI app on this computer (Claude Desktop, Cursor, VS Code…)\n' +
    '                can read and annotate the paper open in TeXglass (texglass mcp --help)');
  process.exit(args.length ? 0 : 1);
}
if (args[0] === '--sty') {
  // texglass.sty (latex/texglass.sty), for authors; docs/GUIDE.md "Hints for TeXglass in your own papers"
  const to = path.resolve('texglass.sty');
  if (fs.existsSync(to)) {
    console.error('texglass.sty is already here; remove it first to replace it.');
    process.exit(1);
  }
  fs.copyFileSync(path.join(__dirname, '..', 'latex', 'texglass.sty'), to);
  console.log(`Wrote ${to}`);
  process.exit(0);
}
if (args[0] === '--ai-prompt') {
  // latex/AI-PROMPT.md, the part between its ai-prompt markers
  const md = fs.readFileSync(path.join(__dirname, '..', 'latex', 'AI-PROMPT.md'), 'utf8');
  process.stdout.write(/<!-- ai-prompt:start -->\s*````text\n([\s\S]*?)\n````/.exec(md)[1] + '\n');
  process.exit(0);
}
const o = args.indexOf('-o');
if (o >= 0 && (!args[o + 1] || args[o + 1].startsWith('-'))) {
  console.error('-o needs a file name: texglass paper.tex -o paper.html');
  process.exit(1);
}
const r = args.indexOf('--root');
if (r >= 0 && (!args[r + 1] || args[r + 1].startsWith('-'))) {
  console.error('--root needs a folder: texglass chapters/paper.tex --root .');
  process.exit(1);
}
// the .tex file: the first argument that is not an option or an option's value (flags may come first)
const input = args.find((a, i) => !a.startsWith('-') && !(o >= 0 && i === o + 1) && !(r >= 0 && i === r + 1));
if (!input) {
  console.error('Which .tex file? texglass paper.tex [-o paper.html]');
  process.exit(1);
}
const epub = args.includes('--epub');
const root = r >= 0 ? path.resolve(args[r + 1]) : null;
if (root && path.relative(root, path.resolve(input)).startsWith('..')) {
  console.error('--root must be a folder that holds the paper.');
  process.exit(1);
}
const output = o >= 0 ? args[o + 1] : input.replace(/\.[^.\/]+$/, '') + (epub ? '.epub' : '.html');

const IMAGE_EXT = /\.(png|jpe?g|svg|gif|webp)$/i; // what a browser or e-reader shows as it is
const TEXT_EXT = /\.(tex|ltx|latex|bbl|bib|sty|cls|def)$/i;

/**
 * The paper as one source, as the web viewer opens a folder: its \input,
 * \include, \subfile and \import files and local .sty packages put in place,
 * and the bibliography built from its .bbl or .bib files (src/arxiv.js flatten).
 * Also the figures beside it, as paths relative to its folder.
 */
/**
 * The paper and the files it may read: text files and figures in its folder,
 * or in `top` (--root) when the paper reads files above its folder. Nothing
 * outside that folder is read. Keys are relative to the paper's folder
 * (../common.tex for a file above it).
 */
function readProject(file, top) {
  const dir = path.dirname(path.resolve(file));
  const base = top || dir;
  const texFiles = {};
  const images = [];
  let count = 0;
  const mainBbl = path.basename(file).replace(/\.[^.]+$/, '') + '.bbl';
  const walk = (rel, depth) => {
    let entries = [];
    try { entries = fs.readdirSync(path.join(base, rel), { withFileTypes: true }); } catch (e) { return; }
    for (const e of entries) {
      if (count > 5000 || e.name.startsWith('.') || e.name === 'node_modules') continue;
      const abs = path.join(base, rel, e.name);
      const p = path.relative(dir, abs).split(path.sep).join('/');
      if (e.isDirectory()) { if (depth < 4) walk(rel ? rel + '/' + e.name : e.name, depth + 1); continue; }
      if (!e.isFile()) continue;
      count++;
      // a .bbl left by another paper in the same folder is not this paper's bibliography
      if (/\.bbl$/i.test(e.name) && p !== mainBbl) continue;
      if (TEXT_EXT.test(e.name)) {
        try { if (fs.statSync(abs).size < 8e6) texFiles[p] = fs.readFileSync(abs, 'utf8'); } catch (err) { /* unreadable */ }
      } else if (IMAGE_EXT.test(e.name)) images.push(p);
    }
  };
  walk('', 0);
  const main = path.basename(file);
  texFiles[main] = fs.readFileSync(file, 'utf8');
  return { dir, base, source: TeXglassArxiv.flatten(main, texFiles, { keepParents: true }), images };
}

/** resolveImage for the converter: \includegraphics{fig} finds fig.png beside the paper (also in \graphicspath); `to(rel)` turns its path into the link. */
function figures(project, to) {
  const urls = {};
  for (const p of project.images) urls[p] = to(p);
  const find = TeXglassArxiv.imageResolver(urls, project.source);
  // a path that names a file as it stands (../plot.svg, figs/a.png) is that file, as for TeX
  const isFile = (p) => {
    const abs = path.resolve(project.dir, p);
    if (path.relative(project.base, abs).startsWith('..')) return false; // outside the project: not read
    try { return fs.statSync(abs).isFile(); } catch (e) { return false; }
  };
  const exact = (name) => ['', '.png', '.jpg', '.jpeg', '.svg', '.gif', '.webp']
    .map((ext) => name + ext)
    .find((p) => IMAGE_EXT.test(p) && isFile(p));
  const outside = (p) => path.relative(project.base, path.resolve(project.dir, p)).startsWith('..');
  return (name) => {
    // above the project folder: linked as written, never matched to a file of the same name inside it
    if (typeof name === 'string' && name.trim() && outside(name.trim())) return to(name.trim());
    const here = typeof name === 'string' && name.trim() ? exact(name.trim()) : null;
    return (here && to(here)) || find(name) || to(name);
  };
}

(async () => {
  if (epub) return writeEpub();
  const project = readProject(input, root);
  const result = TeXglass.render(project.source, {
    renderMath: (tex, displayMode, macros) =>
      katex.renderToString(tex, { displayMode, macros, throwOnError: false, strict: 'ignore' }),
    // Figures relative to the page, wherever it is written.
    resolveImage: figures(project, (p) => path.relative(path.dirname(path.resolve(output)), path.resolve(project.dir, p)).split(path.sep).join('/')),
  });
  let katexCss = null;
  if (!args.includes('--link-katex')) {
    const dist = path.dirname(require.resolve('katex/dist/katex.min.css'));
    katexCss = await TeXglassExport.embedKatexFonts(
      fs.readFileSync(path.join(dist, 'katex.min.css'), 'utf8'),
      (name) => fs.readFileSync(path.join(dist, 'fonts', name)).toString('base64')
    );
  }
  const html = TeXglassExport.page({
    body: result.html,
    title: result.title || path.basename(input),
    css: fs.readFileSync(path.join(__dirname, '..', 'styles.css'), 'utf8'),
    katexCss,
    // draws tikzcd arrows, TikZ pictures and tree symbols once the page is open
    diagramsJs: fs.readFileSync(path.join(__dirname, '..', 'src', 'diagrams.js'), 'utf8'),
    reader: args.includes('--reader')
      ? {
        // KaTeX comes from its npm package; the rest from this one.
        scripts: TeXglassExport.READER_SCRIPTS.map((f) => fs.readFileSync(
          f.startsWith('vendor/katex/') ? require.resolve('katex/dist/' + path.basename(f)) : path.join(__dirname, '..', f), 'utf8')),
        data: { defs: result.defs, toc: result.toc },
      }
      : null,
  });
  fs.writeFileSync(output, html);
  for (const w of result.warnings) console.error('warning: ' + w);
  console.log(`Wrote ${output}`);
})().catch((e) => {
  console.error(e.message || e);
  process.exit(1);
});

/** --epub: the document as an EPUB 3 book (src/epub.js), figures and KaTeX's fonts inside it. */
async function writeEpub() {
  const project = readProject(input, root);
  const dir = project.dir;
  // A figure named without its extension, as LaTeX allows: the picture that is there.
  const find = figures(project, (p) => p);
  // Only files inside the project go in the book: the file's real path (links followed)
  // must lie in the project folder's real path. The ones that do are remembered for readImage.
  const realBase = fs.realpathSync(project.base);
  const approved = new Set();
  const inProject = (f) => {
    let real;
    try { real = fs.realpathSync(path.resolve(dir, f)); } catch (e) { return false; }
    const rel = path.relative(realBase, real);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return false;
    try { if (!fs.statSync(real).isFile()) return false; } catch (e) { return false; }
    approved.add(real);
    return true;
  };
  const result = TeXglass.render(project.source, {
    renderMath: (tex, displayMode, macros) =>
      katex.renderToString(tex, { displayMode, macros, throwOnError: false, strict: 'ignore' }),
    resolveImage: (p) => {
      const f = find(p);
      return inProject(f) ? f : null;
    },
  });
  const dist = path.dirname(require.resolve('katex/dist/katex.min.css'));
  const { bytes, warnings } = await TeXglassEpub.build({
    body: result.html,
    title: result.title || path.basename(input),
    toc: result.toc,
    katexCss: fs.readFileSync(path.join(dist, 'katex.min.css'), 'utf8'),
    readFont: (name) => new Uint8Array(fs.readFileSync(path.join(dist, 'fonts', name))),
    // only figures checked by inProject, by their real path
    readImage: (src) => {
      let real;
      try { real = fs.realpathSync(path.resolve(dir, decodeURIComponent(src))); } catch (e) { return null; }
      return approved.has(real) ? { data: new Uint8Array(fs.readFileSync(real)) } : null;
    },
    // The book draws its diagrams in e-readers that run scripts (Apple Books, Thorium, Calibre).
    diagramsJs: fs.readFileSync(path.join(__dirname, '..', 'src', 'diagrams.js'), 'utf8'),
  });
  fs.writeFileSync(output, bytes);
  for (const w of result.warnings.concat(warnings)) console.error('warning: ' + w);
  if (/class="tg-diagram/.test(result.html)) {
    console.error('note: diagrams are drawn by a script, which Apple Books, Thorium and Calibre run; for diagrams that show in every e-reader, export from the web viewer (… → Export as EPUB).');
  }
  console.log(`Wrote ${output}`);
}
