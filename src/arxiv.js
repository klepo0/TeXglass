/*
 * Import a paper's LaTeX source from arXiv.
 *
 * arxiv.org/src/<id> serves the source the authors uploaded, gzipped: usually a
 * tar archive, sometimes a single .tex file. It allows cross-origin requests,
 * so a browser page can fetch it directly. This module unpacks it, finds the
 * main file, and inlines \input/\include and the bibliography (from the .bbl,
 * or built from the .bib files when there is no usable .bbl) so the
 * viewer gets one self-contained document. Images come back as raw files that
 * the caller can turn into object URLs.
 *
 * Works in browsers and in Node 18+ (fetch and DecompressionStream).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./bib.js'), require('./eps.js'));
  else root.TeXglassArxiv = factory(root.TeXglassBib, root.TeXglassEps);
})(typeof self !== 'undefined' ? self : this, function (Bib, Eps) {
  'use strict';

  /**
   * The arXiv identifier in a link or a bare id, with its version if given, or null.
   * Accepts new-style ids (2301.00001, 2301.00001v2) and old-style ones
   * (math/0601001, hep-th/9901001v3), as abs/pdf/src/e-print/html links or with
   * an "arXiv:" prefix.
   */
  function parseId(input) {
    const s = String(input || '').trim().replace(/^arxiv:\s*/i, '');
    const re = /(?:^|\/)((?:\d{4}\.\d{4,5}|[a-z-]+(?:\.[A-Z]{2})?\/\d{7})(?:v\d+)?)(?:\.pdf)?\/?(?:[?#].*)?$/i;
    const m = s.match(re);
    return m ? m[1] : null;
  }

  /** Parse a tar archive into { path: Uint8Array }. */
  function untar(bytes) {
    const files = {};
    const dec = new TextDecoder('latin1');
    const str = (off, len) => {
      const raw = dec.decode(bytes.subarray(off, off + len));
      const nul = raw.indexOf('\0');
      return nul >= 0 ? raw.slice(0, nul) : raw;
    };
    // file names: UTF-8 (what tar writes today, \include{résultats}), else Latin-1
    let utf8 = null;
    try { utf8 = new TextDecoder('utf-8', { fatal: true }); } catch (e) { utf8 = null; }
    const nameStr = (off, len) => {
      let end = off;
      const stop = Math.min(off + len, bytes.length); // a truncated record's size can be anything
      while (end < stop && bytes[end] !== 0) end++;
      const raw = bytes.subarray(off, end);
      if (utf8) { try { return utf8.decode(raw); } catch (e) { /* not UTF-8 */ } }
      return dec.decode(raw);
    };
    let off = 0;
    let longName = null;
    while (off + 512 <= bytes.length) {
      const name = nameStr(off, 100);
      if (!name && bytes[off] === 0) break; // end-of-archive block
      const size = parseInt(str(off + 124, 12).trim() || '0', 8) || 0;
      const type = str(off + 156, 1);
      const prefix = str(off + 257, 6).startsWith('ustar') ? nameStr(off + 345, 155) : '';
      const body = off + 512;
      const data = bytes.subarray(body, body + size);
      if (type === 'L') {
        longName = nameStr(body, size); // GNU long file name for the next entry
      } else if (type === 'x' || type === 'g') {
        const m = /\d+ path=([^\n]*)\n/.exec(new TextDecoder().decode(data));
        if (m && type === 'x') longName = m[1];
      } else {
        let path = longName || (prefix ? prefix + '/' + name : name);
        longName = null;
        path = path.replace(/^\.\//, '');
        if ((type === '0' || type === '' || type === '\0') && path && !path.endsWith('/')) files[path] = data;
      }
      off = body + Math.ceil(size / 512) * 512;
    }
    return files;
  }

  /** Whether a single-file source is PostScript (%!PS…), as dvips writes it, rather than TeX. */
  const isPostScript = (bytes) => bytes.length > 4 && new TextDecoder('latin1').decode(bytes.subarray(0, 4)) === '%!PS';

  const isTar = (bytes) => bytes.length > 262 && new TextDecoder('latin1').decode(bytes.subarray(257, 262)) === 'ustar';

  async function gunzip(bytes) {
    if (!(bytes[0] === 0x1f && bytes[1] === 0x8b)) return bytes;
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  const decodeText = (bytes) => {
    const utf8 = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    // Old submissions are often Latin-1; fall back when UTF-8 decoding hit invalid bytes.
    return utf8.includes('\uFFFD') ? new TextDecoder('latin1').decode(bytes) : utf8;
  };

  /** The main .tex file: the one with \documentclass or LaTeX 2.09's \documentstyle (and \begin{document}), preferring common names. */
  function pickMain(texFiles) {
    const names = Object.keys(texFiles);
    const strip = (t) => t.replace(/(^|[^\\])%.*$/gm, '$1');
    const scored = names.map((n) => {
      const t = strip(texFiles[n]);
      let score = 0;
      if (/\\document(?:class|style)(?![A-Za-z@])/.test(t)) score += 10;
      if (/\\begin\{document\}/.test(t)) score += 5;
      if (/^(main|ms|paper|article|arxiv)\.tex$/i.test(n.split('/').pop())) score += 2;
      if (!n.includes('/')) score += 1;
      return { n, score, len: t.length };
    });
    scored.sort((a, b) => b.score - a.score || b.len - a.len);
    return scored.length ? scored[0].n : null;
  }

  /**
   * The main file the authors named in arXiv's 00README.json ("usage": "toplevel"),
   * if it is one of the candidates: the archive may also hold a class's sample
   * files, which pickMain could prefer.
   */
  function readmeMain(raw, candidates) {
    const key = Object.keys(raw).find((n) => /^00README\.json$/i.test(n));
    if (!key) return null;
    try {
      const spec = JSON.parse(decodeText(raw[key]));
      const tops = (spec.sources || []).filter((s) => s && s.usage === 'toplevel' && typeof s.filename === 'string');
      const hit = tops.map((s) => s.filename.replace(/^\.\//, '')).find((f) => candidates[f] != null);
      return hit || null;
    } catch (e) {
      return null;
    }
  }

  function resolvePath(files, base, name, exts, keepParents) {
    const clean = name.trim().replace(/^\.\//, '');
    const dirs = [base, ''];
    for (const d of dirs) {
      const p = normalize((d ? d + '/' : '') + clean, keepParents);
      for (const ext of exts) if (files[p + ext] != null) return p + ext;
    }
    // \usepackage{AKstyle} for AKStyle.sty: a case-insensitive file system finds it
    const names = Object.keys(files);
    for (const d of dirs) {
      const p = normalize((d ? d + '/' : '') + clean, keepParents).toLowerCase();
      for (const ext of exts) {
        const found = names.filter((n) => n.toLowerCase() === p + ext.toLowerCase());
        if (found.length === 1 && files[found[0]] != null) return found[0];
      }
    }
    return null;
  }

  function normalize(p, keepParents = false) {
    const out = [];
    for (const part of p.split('/')) {
      if (part === '..') {
        if (out.length && out[out.length - 1] !== '..') out.pop();
        else if (keepParents) out.push(part);
      }
      else if (part && part !== '.') out.push(part);
    }
    return out.join('/');
  }

  const stripComments = (t) => t.replace(/(^|[^\\])%.*$/gm, '$1');

  /** How \include and \includeonly name a file: trimmed, without "./" or ".tex". */
  const includeName = (name) => String(name || '').trim().replace(/^"|"$/g, '').replace(/^(\.\/)+/, '').replace(/\.tex$/i, '');

  /** The names in \includeonly{…} (see includeName), or null if there is none. */
  function includeOnly(text) {
    const m = /\\includeonly\s*\{([^}]*)\}/.exec(stripComments(text || ''));
    return m ? new Set(m[1].split(',').map(includeName).filter(Boolean)) : null;
  }

  /** The body of a whole document pulled in with \subfile: what is inside \begin{document}. */
  function subfileBody(text) {
    const b = /\\begin\s*\{document\}/.exec(text);
    if (!b) return text;
    const rest = text.slice(b.index + b[0].length);
    const e = /\\end\s*\{document\}/.exec(rest);
    return e ? rest.slice(0, e.index) : rest;
  }

  /**
   * The thebibliography to put in place of \bibliography / \printbibliography,
   * or '' if the document has one already or there is nothing to build it from.
   * A BibTeX .bbl is a thebibliography and goes in as it is, and so does an
   * amsrefs .bbl (a bibdiv of \bib records). biblatex's .bbl
   * (written by biber) is not, so it is read and turned into one. Without a .bbl,
   * the .bib files the document names (or, failing that, any in the source) are
   * read and the cited entries listed.
   */
  function bibliographyFor(mainPath, texFiles, text, keepParents) {
    if (/\\begin\s*\{(thebibliography|bibdiv|biblist)\}/.test(text)) return '';
    const asks = /\\(bibliography|printbibliography|addbibresource)\b/.test(text.replace(/(^|[^\\])%.*$/gm, '$1'));
    const base = mainPath.replace(/\.[^./]+$/, '');
    const bbls = Object.keys(texFiles).filter((n) => /\.bbl$/i.test(n));
    const bbl = bbls.find((n) => n === base + '.bbl') || bbls[0];
    // a BibTeX .bbl, or amsrefs' (\bib records in a bibdiv, drawn by texglass.js)
    if (bbl && /\\begin\s*\{(thebibliography|bibdiv|biblist)\}/.test(texFiles[bbl])) return texFiles[bbl];
    if (!asks || !Bib) return '';
    const cited = Bib.citedKeys(text);
    const style = Bib.styleOf(text);
    if (bbl && Bib.isBiblatexBbl(texFiles[bbl])) {
      const entries = Bib.parseBbl(texFiles[bbl]);
      if (Object.keys(entries).length) return Bib.makeBibliography(entries, cited, style, { keepOrder: true }).text;
    }
    const dirOf = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
    const bibs = [];
    for (const name of Bib.bibResources(text)) {
      const found = resolvePath(texFiles, dirOf(mainPath), name, ['.bib', ''], keepParents);
      if (found && !bibs.includes(found)) bibs.push(found);
    }
    // an archive often renames its .bib: any .bib will do, unless (keepParents, a local project)
    // the paper named its files and none is there, when another .bib would be the wrong one
    const named = Bib.bibResources(text).length > 0;
    if (!bibs.length && !(keepParents && named)) bibs.push(...Object.keys(texFiles).filter((n) => /\.bib$/i.test(n)));
    if (!bibs.length) return '';
    const entries = {};
    for (const b of bibs) Object.assign(entries, Bib.parseBib(texFiles[b]));
    return Bib.makeBibliography(entries, cited, style).text;
  }

  /**
   * Inline \input, \include, \subfile and \import into the main file, and
   * replace \bibliography{…} / \printbibliography with a thebibliography
   * (see bibliographyFor).
   * \include files left out by \includeonly are dropped, and a \subfile
   * brings in only its document body.
   * If opts.starts is an object, it is filled with { path: offset } of where
   * each pulled-in file's text begins in the result.
   */
  /**
   * Packages whose .sty TeXglass does not read when a paper ships its own copy:
   * ones whose environments it understands itself (mhequ), and standard
   * packages that authors sometimes upload alongside their paper. Their code
   * is low-level TeX meant for typesetting pages (footnote placement, list
   * spacing, caption boxes), which only adds stray text or takes long to read.
   */
  const NATIVE_PACKAGES = new Set([
    'mhequ', 'diagrams',
    // TeXglass's own package (latex/texglass.sty): its commands are read natively
    'texglass',
    'amsmath', 'amssymb', 'amsthm', 'amsfonts', 'mathtools', 'graphicx', 'graphics', 'color', 'xcolor',
    'hyperref', 'url', 'geometry', 'fullpage', 'natbib', 'cite', 'enumitem', 'enumerate', 'footmisc',
    'caption', 'caption3', 'subcaption', 'subfig', 'subfigure', 'float', 'booktabs', 'multirow',
    'setspace', 'fancyhdr', 'titlesec', 'cleveref', 'xspace', 'bm', 'mathrsfs', 'dsfont', 'bbm',
  ]);

  /**
   * Whether a file is the epsf, psfig or epsfig package itself, whose figures
   * TeXglass reads as \includegraphics: outside comments, epsf defines \epsfbox
   * and \epsffile, psfig \psfig and \psfigurepath, epsfig \epsfig on top of psfig
   * or graphicx. An author's file that happens to have one of those names is not.
   */
  const isEpsfPackage = (text) => {
    const code = String(text || '').replace(/(^|[^\\])%.*$/gm, '$1');
    const defines = (name) => new RegExp(String.raw`\\(?:(?:long|outer|global|protected)\s*\\)*(?:[egx]?def|let)\s*\\${name}(?![A-Za-z@])`).test(code);
    return (defines('epsfbox') && defines('epsffile')) || (defines('psfig') && defines('psfigurepath'))
      || (defines('epsfig') && /\\psfig(?![A-Za-z@])|\{graphicx\}/.test(code));
  };

  /**
   * Whether a .sty file is a copy of tipa, whose symbols TeXglass draws itself:
   * outside comments, it says \ProvidesPackage{tipa} and declares its T3
   * phonetic font encoding or symbols (\DeclareFontEncoding{T3},
   * \DeclareTextSymbolDefault\textschwa{T3}). A paper's own tipa.sty of
   * shortcuts is not, even with that \ProvidesPackage.
   */
  const isTipaPackage = (text) => {
    const code = String(text || '').replace(/(^|[^\\])%.*$/gm, '$1');
    return /\\ProvidesPackage\s*\{\s*tipa\s*\}/.test(code)
      && /\\Declare(?:FontEncoding|FontSubstitution|TextSymbol(?:Default)?\s*\{?\s*\\text[A-Za-z]+\s*\}?)\s*\{\s*T3\s*\}/.test(code);
  };

  /**
   * Whether a diagrams.tex is Paul Taylor's package itself: outside comments,
   * it defines both of its commands \newarrow and \diagramstyle. An author's
   * file that defines one arrow, or wraps tikzcd as \diagram … \enddiagram,
   * is not.
   */
  const isTaylorDiagrams = (text) => {
    const code = String(text || '').replace(/(^|[^\\])%.*$/gm, '$1');
    const defines = (name) => new RegExp(String.raw`\\(?:(?:long|outer|global|protected)\s*\\)*(?:g?def|let)\s*\\${name}(?![A-Za-z@])`).test(code);
    return defines('newarrow') && defines('diagramstyle');
  };

  function flatten(mainPath, texFiles, opts) {
    const starts = opts && opts.starts;
    const mark = (p) => (starts ? `\u0000${p}\u0000` : '');
    const dirOf = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
    const mainDir = dirOf(mainPath);
    const only = includeOnly(texFiles[mainPath]);
    const seen = new Set();
    const expand = (path, depth, inPreamble) => {
      if (depth > 20 || seen.has(path)) return '';
      seen.add(path);
      const text = texFiles[path];
      // verbatim blocks and \verb|…| are copied as they are: an \input shown there is an example;
      // so are \url{…} addresses, whose % is not a comment (…/a%20b)
      const out = text.replace(/\\begin\s*\{((?:verbatim|Verbatim|BVerbatim|lstlisting|minted|alltt)\*?)\}[\s\S]*?\\end\s*\{\1\}|\\(?:verb|lstinline)\*?([^\sA-Za-z*{[])[^\n]*?\2|(\\(?:url|nolinkurl|href)\s*\{[^{}\n]*\})|(^|[^\\])(%.*$)|\\(input|include|subfile)\s*\{([^}]*)\}|\\(?:sub)?import\s*\{([^}]*)\}\s*\{([^}]*)\}|\\input\s+([^\s{}\\]+)|\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}|\\begin\s*\{(document)\}/gm,
        (m, verbatimEnv, verbDelim, address, pre, comment, cmd, arg, impDir, impFile, bare, pkgs, beginDocument) => {
          if (verbatimEnv !== undefined || verbDelim !== undefined || address !== undefined || comment !== undefined) return m;
          if (beginDocument) { inPreamble = false; return m; }
          if (pkgs !== undefined) return localPackages(m, pkgs, (found) => expand(found, depth + 1, inPreamble));
          const name = arg !== undefined ? arg : impFile !== undefined ? impDir.replace(/\/?$/, '/') + impFile : bare;
          // Inkscape's PDF+LaTeX export (\input{drawing.pdf_tex}) is the picture with its labels set
          // by TeX on top: the picture itself is shown
          if ((cmd === 'input' || bare !== undefined) && /\.(?:pdf|eps|ps)_tex$/i.test(name.trim())) return `\\includegraphics{${name.trim().replace(/_tex$/i, '')}}`;
          if (cmd === 'include' && only && !only.has(includeName(name))) return '\n';
          // keepParents: files outside the folder (\input{../common}) are given as ../common.tex, not matched to common.tex
          const found = resolvePath(texFiles, mainDir, name, ['', '.tex', '.ltx'], !!(opts && opts.keepParents));
          if (!found || found === path) return m;
          // epsf.tex, psfig.tex: their figures are read as \includegraphics, and their
          // plain TeX internals would only get in the way (a file of the paper's own of that
          // name is still put in)
          if ((cmd === 'input' || bare !== undefined) && isEpsfPackage(texFiles[found])) return m;
          // The plain-TeX form of the diagrams package also has a native renderer.
          // An author's own diagrams.tex (macros, say) is still inlined.
          if (inPreamble && (cmd === 'input' || bare !== undefined) && /^(?:\.\/)*diagrams(?:\.tex)?$/.test(name.trim())
            && isTaylorDiagrams(texFiles[found])) return m;
          let body = expand(found, depth + 1, inPreamble);
          if (cmd === 'subfile') body = '\n' + subfileBody(body) + '\n';
          body = mark(found) + body;
          seen.delete(found);
          return (cmd === 'include' ? '\n' : '') + body + (cmd === 'include' ? '\n' : '');
        });
      return out;
    };
    // The authors' own packages (macros.sty next to the paper) hold macro
    // definitions the paper needs: put them where they are loaded. Packages
    // TeXglass implements itself stay out, since their internals would
    // redefine \tag, \label and the like.
    const localPackages = (m, pkgs, load) => {
      const kept = [];
      let inlined = '';
      for (const name of pkgs.split(',').map((n) => n.trim()).filter(Boolean)) {
        const found = !NATIVE_PACKAGES.has(name) && resolvePath(texFiles, mainDir, name, ['.sty'], !!(opts && opts.keepParents));
        // (a copy of epsf, psfig or epsfig: TeXglass reads their figures itself; of tipa: its symbols)
        if (found && (isEpsfPackage(texFiles[found]) || isTipaPackage(texFiles[found]))) { kept.push(name); continue; }
        if (found && !seen.has(found)) inlined += `\n\\makeatletter\n${load(found)}\n\\makeatother\n`;
        else if (!found) kept.push(name);
      }
      if (!inlined) return m;
      return (kept.length ? m.replace(/\{[^}]*\}$/, `{${kept.join(',')}}`) : '') + inlined;
    };
    let text = expand(mainPath, 0, true);
    const bib = bibliographyFor(mainPath, texFiles, text, !!(opts && opts.keepParents));
    if (bib) {
      let used = false;
      text = text.replace(/\\bibliography\s*\{[^}]*\}|\\printbibliography(\[[^\]]*\])?/, () => {
        used = true;
        return bib;
      });
      if (!used) text = text.replace(/\\end\{document\}/, () => bib + '\n\\end{document}');
    }
    if (starts) {
      // Take out the marks, remembering where they were.
      let out = '';
      let last = 0;
      for (const m of text.matchAll(/\u0000([^\u0000]*)\u0000/g)) {
        out += text.slice(last, m.index);
        if (!(m[1] in starts)) starts[m[1]] = out.length;
        last = m.index + m[0].length;
      }
      text = out + text.slice(last);
    }
    return text;
  }

  /** Bytes as a string of the same character codes (PostScript is 8-bit text). */
  function latin1(bytes) {
    let s = '';
    for (let k = 0; k < bytes.length; k += 8192) s += String.fromCharCode.apply(null, bytes.subarray(k, k + 8192));
    return s;
  }

  const IMAGE_TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', svg: 'image/svg+xml', webp: 'image/webp' };

  /**
   * Fetch and unpack a paper.
   * Returns { id, name, source, images: { path: Blob }, files: [paths] }.
   */
  async function importPaper(input, options) {
    const id = parseId(input);
    if (!id) throw new Error('That does not look like an arXiv link or id.');
    const doFetch = (options && options.fetch) || fetch;
    let res;
    try {
      res = await doFetch(`https://arxiv.org/src/${id}`);
    } catch (e) {
      throw new Error(`Could not reach arXiv (${e.message}). Check your connection, or download the source from arxiv.org/src/${id} and open it here.`);
    }
    if (res.status === 404) throw new Error(`arXiv has no paper ${id}.`);
    if (!res.ok) throw new Error(`arXiv answered ${res.status} for ${id}.`);
    const type = res.headers.get('content-type') || '';
    if (/pdf/.test(type)) throw new Error(`${id} has no LaTeX source on arXiv: the authors uploaded only a PDF.`);
    const bytes = await gunzip(new Uint8Array(await res.arrayBuffer()));

    let raw;
    if (isTar(bytes)) raw = untar(bytes);
    else if (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) {
      throw new Error(`${id} has no LaTeX source on arXiv: the authors uploaded only a PDF.`);
    } else if (isPostScript(bytes)) {
      // very old submissions sometimes hold only the dvips output, no TeX
      throw new Error(`${id} has no LaTeX source on arXiv: the authors uploaded only a PostScript file.`);
    } else raw = { 'main.tex': bytes };

    let paper;
    try {
      paper = fromFiles(raw);
    } catch (e) {
      throw new Error(`No .tex file found in the source of ${id}.`);
    }
    return Object.assign(paper, { id, name: `arXiv-${id.replace('/', '-')}.tex` });
  }

  /**
   * A document from a set of files (a paper's source, a folder on this computer):
   * raw is { path: Uint8Array }. The main file is opts.main, or else the one
   * pickMain chooses; its \input files, local packages and bibliography are
   * inlined (flatten) and its figures returned as Blobs.
   * Returns { name, source, images: { path: Blob }, main, files: [paths], starts }.
   */
  /**
   * pgfplots tables read from data files of the paper (\addplot table {data/run.dat},
   * \pgfplotstableread{file}\name): the file's numbers written in place, so the
   * viewer can draw the plot. Large files and ones that are not text stay as they are.
   */
  function plotTables(source, raw, base) {
    if (!/\\addplot|\\pgfplotstableread/.test(source)) return source;
    const re = /(\\addplot\+?\s*(?:\[(?:[^\[\]]|\[[^\]]*\])*\])?\s*table\s*(?:\[(?:[^\[\]]|\[[^\]]*\])*\])?\s*|\\pgfplotstableread\s*(?:\[[^\]]*\])?\s*)\{([^{}\n\\]+)\}/g;
    return source.replace(re, (all, head, name, at) => {
      // not in a comment (% \addplot table {data.dat};)
      if (/(^|[^\\])(\\\\)*%/.test(source.slice(source.lastIndexOf('\n', at - 1) + 1, at))) return all;
      const path = resolvePath(raw, base, name, ['', '.dat', '.csv', '.txt', '.tsv']);
      if (!path || /\.(tex|sty|cls|bib|bbl|pdf|png|jpe?g|eps)$/i.test(path)) return all;
      const data = raw[path];
      if (!data || data.length > 400000) return all;
      const text = decodeText(data);
      if (/[\u0000-\u0008]/.test(text) || !/\d/.test(text)) return all;
      return `${head}{\n${text.replace(/[{}]/g, '').replace(/\n\s*\n/g, '\n').trim()}\n}`;
    });
  }

  function fromFiles(raw, opts) {
    opts = opts || {};
    const texFiles = {};
    const images = {};
    for (const [path, data] of Object.entries(raw)) {
      const ext = (path.split('.').pop() || '').toLowerCase();
      if (/^(tex|ltx|latex|bbl|bib|sty|cls|def|tikz|pgf)$/.test(ext) || !path.includes('.')) texFiles[path] = decodeText(data);
      else if (IMAGE_TYPES[ext]) images[path] = new Blob([data], { type: IMAGE_TYPES[ext] });
    }
    // Use a browser-ready image if available. Otherwise draw EPS as SVG or
    // pass supported embedded rasters to the viewer's PDF renderer. MetaPost
    // .mps files are PostScript too, often named without an extension in TeX.
    if (Eps) {
      for (const [path, data] of Object.entries(raw)) {
        if (!/\.(eps|ps|epsi|epsf|mps)$/i.test(path)) continue;
        const stem = path.replace(/\.[^.]+$/, '');
        if (['.png', '.jpg', '.jpeg', '.svg', '.gif', '.webp'].some((e) => images[stem + e])) continue;
        const source = latin1(data);
        const pdf = Eps.rasterPdf(source);
        if (pdf) {
          images[path] = new Blob([pdf], { type: 'application/pdf' });
          continue;
        }
        let r = null;
        try { r = Eps.toSvg(source); } catch (e) { r = null; }
        if (r) images[path] = new Blob([r.svg], { type: 'image/svg+xml' });
      }
    }
    // .pdf figures (pdflatex papers), drawn in the viewer by src/pdf.js (unless
    // the authors also uploaded the figure as a picture browsers can show)
    for (const [path, data] of Object.entries(raw)) {
      if (!/\.pdf$/i.test(path)) continue;
      const stem = path.replace(/\.[^.]+$/, '');
      if (['.png', '.jpg', '.jpeg', '.svg', '.gif', '.webp'].some((e) => images[stem + e])) continue;
      images[path] = new Blob([data], { type: 'application/pdf' });
    }
    const candidates = {};
    for (const n of Object.keys(texFiles)) if (/\.(tex|ltx|latex)$/i.test(n) || !n.includes('.')) candidates[n] = texFiles[n];
    const main = opts.main && texFiles[opts.main] != null ? opts.main : readmeMain(raw, candidates) || pickMain(candidates);
    if (!main) throw new Error('No .tex file found.');
    const starts = {};
    // data files written into each file first, so starts[] describes the final source
    const dir = main.includes('/') ? main.slice(0, main.lastIndexOf('/')) : '';
    const withTables = {};
    for (const n of Object.keys(texFiles)) withTables[n] = typeof texFiles[n] === 'string' ? plotTables(texFiles[n], raw, dir) : texFiles[n];
    const source = flatten(main, withTables, { starts, keepParents: !!opts.keepParents });
    return { name: main.split('/').pop(), source, images, main, files: Object.keys(raw), starts };
  }

  /**
   * A resolveImage function for TeXglass.render from { path: url }:
   * matches \includegraphics paths with or without extension, relative to \graphicspath.
   * opts.keepParents: a ../ figure is only ever the one above the folder
   * (by default, when no figure above was given, ../fig is looked for as fig:
   * archives drop the folders above the paper).
   */
  function imageResolver(urls, source, opts) {
    const keepParents = !!(opts && opts.keepParents);
    const dirs = [''];
    // (not one in a comment: %\graphicspath{{old/}} before the real one)
    const gp = /\\graphicspath\s*\{((?:\s*,?\s*\{[^}]*\})+)\s*\}/.exec(stripComments(source || ''));
    if (gp) for (const m of gp[1].matchAll(/\{([^}]*)\}/g)) dirs.push(m[1].replace(/\/?$/, '/'));
    const exts = ['', '.png', '.jpg', '.jpeg', '.svg', '.gif', '.webp', '.eps', '.ps', '.pdf', '.epsi', '.epsf', '.mps'];
    const folded = new Map();
    let hasParent = false;
    for (const path of Object.keys(urls)) {
      if (path.startsWith('../')) hasParent = true;
      const key = path.toLowerCase();
      folded.set(key, folded.has(key) ? null : path);
    }
    const find = (candidates) => {
      for (const path of candidates) if (Object.hasOwn(urls, path) && urls[path]) return urls[path];
      // Archives sometimes use different case in the source and the filename.
      for (const path of candidates) {
        const match = folded.get(path.toLowerCase());
        if (match && urls[match]) return urls[match];
      }
      // Older arXiv archives can omit apostrophes from the uploaded filenames.
      for (const path of candidates) {
        if (!path.includes("'")) continue;
        const match = folded.get(path.replace(/'/g, '').toLowerCase());
        if (match && urls[match]) return urls[match];
      }
      return null;
    };
    return (name) => {
      const clean = name.trim().replace(/^"([^"]+)"$/, '$1').replace(/^\.\//, '');
      const candidates = [];
      const converted = [];
      for (const d of dirs) {
        // GitHub projects may have figures above the main file's folder.
        // Their image-map keys keep that prefix to distinguish shadow files.
        const rel = normalize(d + clean, true);
        const path = rel.startsWith('../') && !hasParent && !keepParents
          ? normalize(rel) : rel;
        for (const e of exts) candidates.push(path + e);
        // .pdf/.eps figures are often uploaded as .png too; try swapping the extension.
        const stem = path.replace(/\.(pdf|eps|ps|epsi|epsf|mps)$/i, '');
        if (stem !== path) for (const e of exts.slice(1)) candidates.push(stem + e);
        // Authors sometimes supply the PDF made by epstopdf, but the original
        // EPS is missing or uses PostScript we cannot draw.
        if (/\.eps$/i.test(path) || !/\.[^/]+$/.test(path)) {
          converted.push(path.replace(/\.eps$/i, '') + '-eps-converted-to.pdf');
        }
      }
      return find(candidates) || find(converted);
    };
  }


  // --- versions ----------------------------------------------------------------

  /** An id without its version: 2301.00001v2 -> 2301.00001. */
  const baseId = (id) => String(id || '').replace(/v\d+$/i, '');

  /** The version an id names (2 for 2301.00001v2), or null for the latest. */
  function versionOf(id) {
    const m = /v(\d+)$/i.exec(String(id || ''));
    return m ? Number(m[1]) : null;
  }

  /**
   * The versions of a paper on arXiv: [{ v: 1, date: '2021-06-18' }, …], oldest
   * first. arXiv's own API blocks web pages, so they come from the paper's
   * DataCite record (10.48550/arXiv.<id>), which dates each version.
   */
  async function versions(input, options) {
    const id = baseId(parseId(input));
    if (!id) throw new Error('That does not look like an arXiv link or id.');
    const doFetch = (options && options.fetch) || fetch;
    const res = await doFetch(`https://api.datacite.org/dois/10.48550/arXiv.${id}`);
    if (!res.ok) throw new Error(`DataCite answered ${res.status} for ${id}.`);
    const json = await res.json();
    return versionsFromDataCite(json);
  }

  /** The versions in a DataCite record (see versions). */
  function versionsFromDataCite(json) {
    const a = (json && json.data && json.data.attributes) || {};
    const found = new Map();
    for (const d of a.dates || []) {
      const m = /^v(\d+)$/i.exec(String(d.dateInformation || '').trim());
      if (!m) continue;
      const v = Number(m[1]);
      const date = String(d.date || '').slice(0, 10);
      // the submission date, or any date given for that version
      if (!found.has(v) || /submitted/i.test(d.dateType || '')) found.set(v, date);
    }
    const n = Number(a.version);
    if (n > 0) for (let v = 1; v <= n; v++) if (!found.has(v)) found.set(v, '');
    return Array.from(found.entries()).sort((x, y) => x[0] - y[0]).map(([v, date]) => ({ v, date }));
  }

  // --- searching arXiv ---------------------------------------------------------
  //
  // arXiv's own search API (export.arxiv.org/api) sends no CORS header, so a web
  // page cannot call it. Every arXiv paper has a DataCite DOI (10.48550/arXiv.*),
  // and DataCite's API allows browser requests with no key or daily budget, so
  // it is asked first. OpenAlex (which pauses keyless search under load and has
  // a per-IP daily budget) and Semantic Scholar (often 429, with no CORS header
  // on the error) are fallbacks.

  const OPENALEX_ARXIV = 'S4306400194'; // OpenAlex's id for the arXiv repository
  const SEARCH_PAGE = 25;

  /** An abstract from OpenAlex's inverted index { word: [positions] }. */
  function abstractFromIndex(index) {
    if (!index || typeof index !== 'object') return '';
    const words = [];
    for (const [w, positions] of Object.entries(index)) for (const p of positions) words[p] = w;
    return words.filter((w) => w != null).join(' ');
  }

  /** The arXiv id of an OpenAlex work, from its arXiv landing page, PDF link or arXiv DOI. */
  function openAlexArxivId(work) {
    const urls = [];
    for (const l of work.locations || []) urls.push(l.landing_page_url, l.pdf_url);
    if (work.primary_location) urls.push(work.primary_location.landing_page_url, work.primary_location.pdf_url);
    for (const u of urls) {
      if (u && /arxiv\.org\/(abs|pdf)\//i.test(u)) {
        const id = parseId(u.replace(/v\d+(\.pdf)?$/i, ''));
        if (id) return id;
      }
    }
    const doi = String((work.ids && work.ids.doi) || work.doi || '');
    const m = /10\.48550\/arxiv\.(.+)$/i.exec(doi);
    return m ? parseId(m[1]) : null;
  }

  function fromOpenAlex(json) {
    const results = [];
    for (const w of json.results || []) {
      const id = openAlexArxivId(w);
      if (!id) continue;
      results.push({
        id,
        title: w.display_name || w.title || id,
        authors: (w.authorships || []).map((a) => a.author && a.author.display_name).filter(Boolean),
        year: w.publication_year || null,
        abstract: abstractFromIndex(w.abstract_inverted_index),
      });
    }
    return { total: (json.meta && json.meta.count) || results.length, results };
  }

  function fromSemanticScholar(json) {
    const results = [];
    for (const p of json.data || []) {
      const id = p.externalIds && p.externalIds.ArXiv ? parseId(p.externalIds.ArXiv) : null;
      if (!id) continue;
      results.push({
        id,
        title: p.title || id,
        authors: (p.authors || []).map((a) => a.name).filter(Boolean),
        year: p.year || null,
        abstract: p.abstract || '',
      });
    }
    return { total: json.total || results.length, results };
  }

  /** "Lyons, Terry" -> "Terry Lyons"; organisations stay as they are. */
  function dataCiteName(c) {
    if (!c) return '';
    if (c.givenName && c.familyName) return `${c.givenName} ${c.familyName}`;
    return String(c.name || '').replace(/^([^,]+),\s*(.+)$/, '$2 $1').trim();
  }

  function fromDataCite(json) {
    const results = [];
    for (const item of json.data || []) {
      const a = item.attributes || {};
      let id = null;
      for (const i of a.identifiers || []) if (/^arxiv$/i.test(i.identifierType || '')) id = parseId(i.identifier);
      if (!id) {
        const m = /10\.48550\/arxiv\.(.+)$/i.exec(a.doi || item.id || '');
        if (m) id = parseId(m[1]);
      }
      if (!id) continue;
      const abs = (a.descriptions || []).find((d) => d.descriptionType === 'Abstract') || (a.descriptions || [])[0];
      results.push({
        id,
        title: ((a.titles || [])[0] || {}).title || id,
        authors: (a.creators || []).map(dataCiteName).filter((n) => /\p{L}/u.test(n)),
        year: a.publicationYear || null,
        abstract: abs ? String(abs.description || '').replace(/\s+/g, ' ').trim() : '',
      });
    }
    return { total: (json.meta && json.meta.total) || results.length, results };
  }

  /**
   * In Open, an optional topic comes first, then a=Name and/or y=YYYY-YYYY.
   * Shortcut markers inside a quoted topic or author's name are literal.
   * Return filters separately so the viewer can keep its regular controls in sync.
   */
  function parseSearchShortcuts(input) {
    const value = String(input || '').trim();
    const tokens = Array.from(value.matchAll(/"[^"]*"|“[^”]*”|(?:^|\s)([ay])=/gi)).filter((m) => m[1]);
    const query = tokens.length ? value.slice(0, tokens[0].index).trim() : value;
    const filters = {};
    for (const [i, token] of tokens.entries()) {
      const text = value.slice(token.index + token[0].length, tokens[i + 1]?.index).trim();
      if (token[1].toLowerCase() === 'a') {
        if (filters.author) return { query, error: 'Use a= once per search.' };
        const quoted = /^(?:"([^"]*)"|“([^”]*)”)$/.exec(text);
        const author = (quoted ? quoted[1] ?? quoted[2] : text).trim();
        if (!author || author.length > 150 || (!quoted && /^["“]/.test(text))) {
          return { query, error: 'Enter a name after a=, for example a=Terence Tao.' };
        }
        filters.author = author;
      } else {
        if (filters.fromYear) return { query, error: 'Use y= once per search.' };
        const years = /^(\d{4})(?:\s*[-–—]\s*(\d{4}))?$/.exec(text);
        if (!years) return { query, error: 'Use y=2025 for one year or y=2025-2026 for a range.' };
        filters.fromYear = years[1];
        filters.toYear = years[2] || years[1];
        if (filters.fromYear > filters.toYear) return { query, error: 'Put the earlier year first, for example y=2025-2026.' };
      }
    }
    return { query, filters };
  }

  // arXiv's DOI records often lack a Published date. Use DataCite's
  // actual indexing date only with the explicit "Recently indexed" label.
  const SEARCH_SORTS = { relevance: 'relevance', title: 'title', reverseTitle: '-title', indexed: '-created' };

  // DataCite supports fielded search before pagination. Keep author input
  // literal and allow both "Given Family" and DataCite's "Family, Given".
  function searchCriteria(query, options) {
    const opts = options || {};
    const topic = String(query || '').trim();
    const author = String(opts.author || '').trim();
    const sort = Object.hasOwn(SEARCH_SORTS, opts.sort) ? opts.sort : 'relevance';
    const year = (value) => /^\d{4}$/.test(String(value)) ? String(value) : '';
    const from = year(opts.fromYear);
    const to = year(opts.toYear);
    const terms = topic ? [topic] : [];
    if (author) {
      const comma = author.indexOf(',');
      const parts = author.split(/\s+/);
      const alternate = comma >= 0
        ? [author.slice(comma + 1).trim(), author.slice(0, comma).trim()].join(' ')
        : parts.length > 1 ? parts.at(-1) + ', ' + parts.slice(0, -1).join(' ') : author;
      const variants = [...new Set([author, alternate])].map((name) => '"' + name.replace(/[\\"]/g, '\\$&') + '"');
      terms.push('creators.name:(' + variants.join(' OR ') + ')');
    }
    if (from || to) terms.push('publicationYear:[' + (from || '*') + ' TO ' + (to || '*') + ']');
    if (topic && terms.length > 1) terms[0] = '(' + topic + ')';
    return { topic, author, query: terms.join(' AND '), sort, refined: !!(author || from || to || sort !== 'relevance') };
  }

  /** The request URLs for one page of a search, in the order they are tried. */
  function searchUrls(query, page, options) {
    const c = searchCriteria(query, options);
    const q = encodeURIComponent(c.topic);
    const dataCiteQuery = encodeURIComponent(c.query);
    const p = Math.max(1, page | 0);
    return {
      datacite: `https://api.datacite.org/dois?query=${dataCiteQuery}&client-id=arxiv.content&disable-facets=true&sort=${SEARCH_SORTS[c.sort]}` +
        `&page%5Bsize%5D=${SEARCH_PAGE}&page%5Bnumber%5D=${p}` +
        '&fields%5Bdois%5D=doi,titles,creators,publicationYear,descriptions,identifiers',
      openalex: `https://api.openalex.org/works?search=${q}&filter=locations.source.id:${OPENALEX_ARXIV}` +
        `&per_page=${SEARCH_PAGE}&page=${p}` +
        '&select=id,display_name,publication_year,authorships,abstract_inverted_index,locations,primary_location,ids',
      semanticscholar: `https://api.semanticscholar.org/graph/v1/paper/search?query=${q}` +
        `&offset=${(p - 1) * SEARCH_PAGE}&limit=${SEARCH_PAGE}&fields=title,authors,year,abstract,externalIds`,
    };
  }

  /**
   * Search arXiv papers by keywords, title, author or year.
   * Resolves to { total, results: [{ id, title, authors, year, abstract }], source, page, more }.
   * DataCite and OpenAlex are asked for arXiv records only; Semantic Scholar results are
   * kept when they have an arXiv id. A source that fails, or finds nothing, passes to the next.
   */
  async function search(query, options) {
    const opts = options || {};
    const doFetch = opts.fetch || fetch;
    const page = Math.max(1, opts.page | 0);
    const criteria = searchCriteria(query, opts);
    if (!criteria.query) return { total: 0, results: [], source: null, page, more: false };
    const urls = searchUrls(query, page, opts);
    // Don't silently drop a user's author/year filter or change the ordering
    // when moving to another index. Default searches still have fallbacks.
    const sources = criteria.refined ? ['datacite'] : opts.source ? [opts.source] : ['datacite', 'openalex', 'semanticscholar'];
    const names = { datacite: 'DataCite', openalex: 'OpenAlex', semanticscholar: 'Semantic Scholar' };
    const parse = { datacite: fromDataCite, openalex: fromOpenAlex, semanticscholar: fromSemanticScholar };
    let lastError = null;
    let empty = null;
    for (const source of sources) {
      try {
        const res = await doFetch(urls[source]);
        if (!res.ok) throw new Error(`${names[source]} answered ${res.status}`);
        const json = await res.json();
        const out = parse[source](json);
        const fetched = (json.data || json.results || []).length;
        Object.assign(out, { source, page, more: fetched === SEARCH_PAGE && page * SEARCH_PAGE < out.total });
        if (out.results.length || page > 1) return out;
        empty = empty || out;
      } catch (e) {
        lastError = new Error(`${names[source]}: ${e && e.message ? e.message : e}`);
      }
    }
    if (empty) return empty;
    throw lastError || new Error('Search failed.');
  }

  return { parseId, baseId, isPostScript, versionOf, versions, versionsFromDataCite, untar, pickMain, readmeMain, flatten, fromFiles, normalize, bibliographyFor, includeOnly, includeName, importPaper, imageResolver, search, searchUrls, parseSearchShortcuts, abstractFromIndex, latin1 };
});
