/*
 * The TeXglass plugin for TeXnotes: draws the notebook's .tex files with the
 * TeXglass converter (theorems, TikZ, bibliography, the paper's own macros).
 *
 * texnotes-plugin/build.js puts KaTeX, the converter and this file into one
 * plugin file, dist/texglass-texnotes-plugin.js. TeXnotes runs it in a Web Worker and talks
 * to it only through `cairn` (see TeXnotes' docs/manual/plugins.md):
 *
 *   cairn.latex.setRenderer(render, { css, script })
 *
 * TeXnotes calls render(doc) for each .tex file it shows, with
 *   doc.path          the file's path in the notebook (a/b/paper.tex)
 *   doc.read(p)       a notebook file's text, or null (Promise)
 *   doc.imageUrl(p)   an address the page can show a picture at, or null (Promise)
 * and shows the { html, title, warnings } it gets back, sanitized, with `css`
 * and `script` (here src/diagrams.js), in a sandboxed frame.
 *
 * The build puts the stylesheet and package.json's version in place of the
 * two placeholders on the last line.
 */
/* global cairn, TeXglass, TeXglassLocal, TeXglassArxiv */
'use strict';

// --- reading the paper's files ---

const dirOf = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
/** dir/rel with . and .. worked out, or null for a path above the notebook. */
function inDir(dir, rel) {
  const out = [];
  for (const part of `${dir}/${rel}`.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (!out.length) return null;
      out.pop();
    } else out.push(part);
  }
  return out.join('/');
}
const PICTURE = /\.(png|jpe?g|gif|svg|webp)$/i;
/** LaTeX text: .tex, .sty, .bib… and files with no extension (\input{section} of a file named section). */
const isSource = (p) => TeXglassLocal.isText(p) || !p.split('/').pop().includes('.');

/**
 * The paper at `doc.path` with what it pulls in (\input files, local
 * packages, the .bib or .bbl) read from the notebook, and addresses of its
 * figures: { source, urls, files } (files: every notebook path it used).
 */
async function collect(doc) {
  const dir = dirOf(doc.path);
  const main = doc.path.slice(dir ? dir.length + 1 : 0);
  const enc = new TextEncoder();
  const urls = {};
  const files = [];
  const read = async (rel) => {
    const p = rel.startsWith('/') ? null : inDir(dir, rel);
    if (!p) return null;
    if (isSource(rel)) {
      const text = await doc.read(p);
      if (text == null) return null;
      files.push(p);
      return enc.encode(text);
    }
    if (PICTURE.test(rel)) {
      const url = await doc.imageUrl(p);
      if (!url) return null;
      urls[rel] = url;
      files.push(p);
      return new Uint8Array(0);
    }
    return null; // .pdf and .eps figures: not drawn here
  };
  // keepParents: \input{../shared} names the notebook's shared.tex, asked for as ../shared.tex
  // (inDir refuses only paths above the notebook itself).
  const raw = await TeXglassLocal.gather(main, read, undefined, 400, { keepParents: true });
  if (!raw) throw new Error(`${doc.path} could not be read.`);
  const texts = {};
  for (const [p, bytes] of Object.entries(raw)) if (isSource(p)) texts[p] = bytes;
  const paper = TeXglassArxiv.fromFiles(texts, { main, keepParents: true });
  return { source: paper.source, urls, files };
}

// --- drawing ---

async function render(doc) {
  const { source, urls, files } = await collect(doc);
  const result = TeXglass.render(source, { resolveImage: TeXglassArxiv.imageResolver(urls, source, { keepParents: true }) });
  return {
    html: `<article id="preview" class="document">\n${result.html}\n</article>`,
    title: result.title || '',
    warnings: (result.warnings || []).slice(0, 200),
    files,
  };
}

// The stylesheet and diagrams.js go with every page: TeXnotes draws the page in
// a sandboxed frame of its own, where diagrams.js lays out the pictures.
cairn.latex.setRenderer(render, { css: __TEXGLASS_CSS__, script: __TEXGLASS_PAGE_SCRIPT__, version: __TEXGLASS_VERSION__ });
