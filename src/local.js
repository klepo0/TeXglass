/*
 * Opening documents from this computer: a .tex file together with the files it
 * pulls in (\input, \include, local packages, the bibliography, figures).
 *
 * The files come one of three ways:
 *   - a folder (or several files) chosen or dropped: everything is read, the
 *     main file found, and the rest put together by TeXglassArxiv.fromFiles;
 *   - a file:// address, in the browser extension with access to file URLs:
 *     only the main file is known, so gather() reads it and follows what it
 *     names, asking for each file next to it;
 *   - a single file: it is shown on its own, and missing() says what it names
 *     that is not there, so the viewer can offer to open its folder;
 *   - an archive of the folder (.zip, .tar, .tar.gz/.tgz, or one gzipped
 *     .tex file as arXiv serves it): readArchive() unpacks it into the same
 *     { path: bytes } a folder gives.
 *
 * Works in Node too (for tests); reading the browser's file objects needs a browser.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./arxiv.js'), require('./bib.js'));
  else root.TeXglassLocal = factory(root.TeXglassArxiv, root.TeXglassBib);
})(typeof self !== 'undefined' ? self : this, function (Arxiv, Bib) {
  'use strict';

  const TEXT = /\.(tex|ltx|latex|bbl|bib|sty|cls|def|tikz|pgf)$/i;
  const PICTURE = /\.(png|jpe?g|gif|svg|webp|eps|ps|epsi)$/i;
  const SKIP_DIRS = /^(\.git|\.svn|\.hg|node_modules|__pycache__|\.vscode|\.idea)$/;
  const LIMITS = { files: 3000, bytes: 200 * 1024 * 1024 };
  const FIGURE_EXTS = ['', '.png', '.jpg', '.jpeg', '.svg', '.gif', '.webp', '.eps', '.ps'];

  /** Whether a file in a folder is worth reading: LaTeX text or a figure. */
  const wanted = (path) => TEXT.test(path) || PICTURE.test(path);
  const isText = (path) => TEXT.test(path);

  /** Whether `path` (a/b/c) passes through a folder that is never read. */
  const skipped = (path) => path.split('/').slice(0, -1).some((d) => SKIP_DIRS.test(d));

  const stripComments = (t) => String(t || '').replace(/(^|[^\\])%.*$/gm, '$1');
  const dirOf = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
  const joiner = (keepParents) => (d, n) => Arxiv.normalize((d ? d + '/' : '') + String(n).trim().replace(/^"|"$/g, ''), keepParents);

  /**
   * What a LaTeX file names that lives in other files, as lists of paths to
   * try (relative to the main file's folder), each list in order of preference:
   * [{ kind: 'tex' | 'sty' | 'bib' | 'figure', name, tries: [paths] }].
   * keepParents: a name above that folder stays ../name (else it is read as name).
   * graphicsDirs: \graphicspath folders set in other files (the main file's
   * preamble), which figures here are looked for in too.
   */
  function references(text, mainName, keepParents = false, graphicsDirs = []) {
    const join = joiner(keepParents);
    const t = stripComments(text);
    const out = [];
    const add = (kind, name, tries) => out.push({ kind, name, tries: Array.from(new Set(tries)) });
    for (const m of t.matchAll(/\\(input|include|subfile)\s*\{([^}]*)\}|\\(?:sub)?import\s*\{([^}]*)\}\s*\{([^}]*)\}|\\input\s+([^\s{}\\]+)/g)) {
      const name = m[2] !== undefined ? m[2] : m[4] !== undefined ? m[3].replace(/\/?$/, '/') + m[4] : m[5];
      if (!name || /[#\\]/.test(name)) continue;
      add('tex', name, ['', '.tex', '.ltx'].map((e) => join('', name) + e));
    }
    for (const m of t.matchAll(/\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/g)) {
      for (const p of m[1].split(',').map((s) => s.trim()).filter(Boolean)) {
        if (!/[#\\]/.test(p)) add('sty', p, [join('', p) + '.sty']);
      }
    }
    const bibs = Bib && Bib.bibResources ? Bib.bibResources(t) : [];
    for (const b of bibs) add('bib', b, [join('', b), join('', b) + '.bib'].filter((p) => /\.bib$/i.test(p)));
    if (mainName && /\\(bibliography|printbibliography)\b/.test(t)) {
      const bbl = mainName.replace(/\.[^./]+$/, '') + '.bbl';
      add('bib', bbl, [bbl]);
    }
    const dirs = ['', ...graphicsDirs];
    const gp = /\\graphicspath\s*\{((?:\s*,?\s*\{[^}]*\})+)\s*\}/.exec(t);
    if (gp) for (const m of gp[1].matchAll(/\{([^}]*)\}/g)) dirs.push(m[1].replace(/\/?$/, '/'));
    for (const m of t.matchAll(/\\includegraphics\s*\*?\s*(?:\[[^\]]*\]\s*)*\{([^}]*)\}/g)) {
      const name = m[1].trim();
      if (!name || /[#\\]/.test(name)) continue;
      const tries = [];
      for (const d of dirs) {
        const p = join('', d + name);
        for (const e of FIGURE_EXTS) tries.push(p + e);
        // A .pdf figure (which browsers cannot draw inline) often has a .png beside it.
        const stem = p.replace(/\.(pdf|eps|ps)$/i, '');
        if (stem !== p) for (const e of FIGURE_EXTS.slice(1)) tries.push(stem + e);
      }
      add('figure', name, tries.filter((p) => wanted(p)));
    }
    return out;
  }

  /**
   * The files that the main file `mainName` needs, read on demand: read(path)
   * resolves to the file's bytes (Uint8Array) or null, for paths relative to
   * the main file's folder. Follows \input files, local packages, the
   * bibliography and figures, at most `limit` files. Returns { path: bytes }.
   * With opts.keepParents, files above the main file's folder are asked for
   * (and kept) as ../name, for TeXglassArxiv.fromFiles with the same option.
   */
  async function gather(mainName, read, mainBytes, limit = 400, opts = {}) {
    const raw = {};
    const tried = new Set();
    const graphicsDirs = new Set();
    /** The .tex and .sty files read so far. */
    const sources = [];
    raw[mainName] = mainBytes || (await read(mainName));
    if (!raw[mainName]) return null;
    tried.add(mainName);
    let queue = [mainName];
    const decode = (b) => new TextDecoder('utf-8').decode(b);
    while (queue.length && Object.keys(raw).length < limit) {
      // \graphicspath holds for the whole paper, wherever it is set (the main
      // file's preamble, or a preamble file it \input-s).
      const had = graphicsDirs.size;
      for (const p of queue) {
        const gp = /\\graphicspath\s*\{((?:\s*,?\s*\{[^}]*\})+)\s*\}/.exec(stripComments(decode(raw[p])));
        if (gp) for (const m of gp[1].matchAll(/\{([^}]*)\}/g)) graphicsDirs.add(m[1].replace(/\/?$/, '/'));
      }
      const dirs = [...graphicsDirs];
      const refs = queue.flatMap((p) => references(decode(raw[p]), mainName, !!opts.keepParents, dirs));
      // New folders: look again for the figures of the files read before.
      if (graphicsDirs.size > had) {
        for (const p of sources) refs.push(...references(decode(raw[p]), mainName, !!opts.keepParents, dirs).filter((r) => r.kind === 'figure'));
      }
      sources.push(...queue);
      queue = [];
      await Promise.all(refs.map(async (ref) => {
        for (const p of ref.tries) {
          if (raw[p]) return; // already have it
          if (tried.has(p)) continue;
          tried.add(p);
          let bytes = null;
          try { bytes = await read(p); } catch (e) { bytes = null; }
          if (bytes) {
            raw[p] = bytes;
            if (ref.kind === 'tex' || ref.kind === 'sty') queue.push(p);
            return;
          }
        }
      }));
    }
    return raw;
  }

  /**
   * What `text` (a file opened on its own) names that is not in it, for the
   * viewer to suggest opening its folder: { inputs, figures } (names).
   */
  function missing(text) {
    const refs = references(text);
    return {
      inputs: refs.filter((r) => r.kind === 'tex').map((r) => r.name),
      figures: refs.filter((r) => r.kind === 'figure').map((r) => r.name),
    };
  }

  /** Paths that all start with the same folder (a dropped or chosen folder's name) lose it. */
  function stripCommonFolder(raw) {
    const paths = Object.keys(raw);
    if (!paths.length || !paths.every((p) => p.includes('/'))) return raw;
    const first = paths[0].split('/')[0];
    if (!paths.every((p) => p.split('/')[0] === first)) return raw;
    const out = {};
    for (const [p, v] of Object.entries(raw)) out[p.slice(first.length + 1)] = v;
    return stripCommonFolder(out);
  }

  /**
   * A document from the files of a folder ({ path: bytes }): the main file
   * (opts.main, or the one with \documentclass) with what it pulls in. Paths
   * are taken relative to the main file's folder, as LaTeX does.
   * Returns TeXglassArxiv.fromFiles's { name, source, images, main, files }.
   */
  function fromFolder(raw, opts) {
    opts = opts || {};
    raw = stripCommonFolder(raw);
    let main = opts.main && raw[opts.main] ? opts.main : null;
    if (!main) {
      const texts = {};
      for (const [p, b] of Object.entries(raw)) if (/\.(tex|ltx|latex)$/i.test(p)) texts[p] = new TextDecoder('utf-8').decode(b);
      main = Arxiv.pickMain(texts);
    }
    if (!main) throw new Error('There is no .tex file among these files.');
    const base = dirOf(main);
    let files = raw;
    if (base) {
      files = {};
      for (const [p, b] of Object.entries(raw)) if (p.startsWith(base + '/')) files[p.slice(base.length + 1)] = b;
      main = main.slice(base.length + 1);
    }
    const doc = Arxiv.fromFiles(byName(files), { main });
    doc.files = Object.keys(files);
    return doc;
  }

  /**
   * Files chosen one by one come without their folders (intro.tex for
   * sections/intro.tex): where a file names a path that is not there, use the
   * file of the same name, if there is exactly one.
   */
  function byName(files) {
    const names = {};
    for (const p of Object.keys(files)) {
      const n = p.split('/').pop().toLowerCase();
      names[n] = names[n] === undefined ? p : null;
    }
    const out = Object.assign({}, files);
    const decode = (b) => new TextDecoder('utf-8').decode(b);
    for (const p of Object.keys(files)) {
      if (!/\.(tex|ltx|latex|sty)$/i.test(p)) continue;
      for (const ref of references(decode(files[p]))) {
        if (ref.tries.some((t) => out[t])) continue;
        for (const t of ref.tries) {
          const hit = names[t.split('/').pop().toLowerCase()];
          if (hit) { out[t] = files[hit]; break; }
        }
      }
    }
    return out;
  }

  // --- reading the browser's file objects --------------------------------------

  const bytesOf = async (file) => new Uint8Array(await file.arrayBuffer());

  function budget() {
    let files = 0;
    let bytes = 0;
    return (size) => {
      files += 1;
      bytes += size || 0;
      return files <= LIMITS.files && bytes <= LIMITS.bytes;
    };
  }

  /** Files from an <input type=file multiple> or webkitdirectory input: { path: bytes }. */
  async function readFileList(list) {
    const raw = {};
    const ok = budget();
    for (const f of Array.from(list)) {
      const path = (f.webkitRelativePath || f.name).replace(/\\/g, '/');
      if (!wanted(path) || skipped(path) || !ok(f.size)) continue;
      raw[path] = await bytesOf(f);
    }
    return raw;
  }

  /**
   * Files and folders dropped on the page, as the entries that DataTransfer
   * items give with webkitGetAsEntry (Chromium, Firefox and Safari all have it;
   * ask for them during the drop event): { path: bytes }.
   */
  async function readDropped(entries) {
    const raw = {};
    const ok = budget();
    const fileOf = (entry) => new Promise((resolve, reject) => entry.file(resolve, reject));
    const children = (dir) => new Promise((resolve, reject) => {
      const reader = dir.createReader();
      const all = [];
      const next = () => reader.readEntries((batch) => {
        if (!batch.length) return resolve(all);
        all.push(...batch);
        next();
      }, reject);
      next();
    });
    const walk = async (entry, prefix) => {
      const path = prefix + entry.name;
      if (entry.isDirectory) {
        if (SKIP_DIRS.test(entry.name)) return;
        for (const c of await children(entry)) await walk(c, path + '/');
      } else if (wanted(path)) {
        const f = await fileOf(entry);
        if (ok(f.size)) raw[path] = await bytesOf(f);
      }
    };
    for (const e of entries) await walk(e, '');
    return raw;
  }

  /**
   * The files of a folder chosen with showDirectoryPicker (Chromium):
   * { raw: { path: bytes }, handles: { path: FileSystemFileHandle } } for watching.
   */
  async function readDirectoryHandle(dir) {
    const raw = {};
    const handles = {};
    const ok = budget();
    const walk = async (d, prefix) => {
      for await (const [name, h] of d.entries()) {
        const path = prefix + name;
        if (h.kind === 'directory') {
          if (!SKIP_DIRS.test(name)) await walk(h, path + '/');
        } else if (wanted(path)) {
          const f = await h.getFile();
          if (!ok(f.size)) continue;
          raw[path] = await bytesOf(f);
          handles[path] = h;
        }
      }
    };
    await walk(dir, '');
    return { raw, handles };
  }


  // --- archives: .zip, .tar, .tar.gz / .tgz, .gz ----------------------------------

  const ARCHIVE = /\.(zip|tar|tgz|gz)$/i;
  /** Whether a file name is an archive TeXglass can unpack. */
  const isArchive = (name) => ARCHIVE.test(name || '');

  const TOO_LARGE = 'This archive unpacks to more than TeXglass reads from a folder. Unpack it and open the folder instead.';

  /**
   * Decompress `bytes`, stopping (and cancelling the stream) as soon as the
   * output passes `limit` bytes, so a small archive that expands to gigabytes
   * cannot fill the tab's memory.
   */
  async function inflate(bytes, format, limit, tooLarge) {
    if (typeof DecompressionStream === 'undefined') throw new Error('This browser cannot unpack archives. Unpack it and open the folder instead.');
    const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream(format)).getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > limit) {
        await reader.cancel().catch(() => {});
        throw new Error(tooLarge || TOO_LARGE);
      }
      chunks.push(value);
    }
    const out = new Uint8Array(total);
    let at = 0;
    for (const c of chunks) { out.set(c, at); at += c.length; }
    return out;
  }

  const isGzip = (b) => b.length > 2 && b[0] === 0x1f && b[1] === 0x8b;
  const isZip = (b) => b.length > 4 && b[0] === 0x50 && b[1] === 0x4b && (b[2] === 3 || b[2] === 5) && (b[3] === 4 || b[3] === 6);
  const isTar = (b) => b.length > 262 && String.fromCharCode(...b.subarray(257, 262)) === 'ustar';

  /** A zip archive's files: { path: bytes } (stored or deflated entries; zip64 and encrypted ones are not supported). */
  async function unzip(bytes, keep, room) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let end = -1;
    for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 65535); i--) {
      if (view.getUint32(i, true) === 0x06054b50) { end = i; break; }
    }
    if (end < 0) throw new Error('This .zip file looks damaged (no table of contents).');
    const count = view.getUint16(end + 10, true);
    let off = view.getUint32(end + 16, true);
    if (off === 0xffffffff) throw new Error('This .zip file is too large (zip64). Unpack it and open the folder instead.');
    const utf8 = new TextDecoder();
    const latin = new TextDecoder('latin1');
    const out = {};
    for (let n = 0; n < count && off + 46 <= bytes.length; n++) {
      if (view.getUint32(off, true) !== 0x02014b50) break;
      const flags = view.getUint16(off + 8, true);
      const method = view.getUint16(off + 10, true);
      const size = view.getUint32(off + 20, true);
      const full = view.getUint32(off + 24, true);
      const nameLen = view.getUint16(off + 28, true);
      const extraLen = view.getUint16(off + 30, true);
      const commentLen = view.getUint16(off + 32, true);
      const local = view.getUint32(off + 42, true);
      const nameBytes = bytes.subarray(off + 46, off + 46 + nameLen);
      const path = ((flags & 0x800) ? utf8 : latin).decode(nameBytes).replace(/\\/g, '/');
      off += 46 + nameLen + extraLen + commentLen;
      // The budget is charged with the unpacked size the header gives, and an entry
      // that unpacks to any other size is refused, so the budget stays true.
      if (path.endsWith('/') || (flags & 1) || !keep(path, full)) continue;
      if (view.getUint32(local, true) !== 0x04034b50) continue;
      const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      const data = bytes.subarray(start, start + size);
      const damaged = `This .zip file looks damaged (${path} is not the size its header says).`;
      let entry = null;
      if (method === 0) entry = data.slice();
      else if (method === 8) entry = await inflate(data, 'deflate-raw', full, damaged);
      else continue;
      if (entry.length !== full) throw new Error(damaged);
      out[path] = entry;
    }
    return out;
  }

  /**
   * Unpack an archive's bytes into { path: bytes }, keeping LaTeX files and
   * figures only (as for a folder). `name` is the file name; a gzipped file
   * that is not a tar archive is one file, named without the .gz.
   */
  async function unpack(bytes, name) {
    const ok = budget();
    let used = 0; // unpacked bytes kept so far
    const room = () => Math.max(0, LIMITS.bytes - used);
    const keep = (path, size) => {
      if (!wanted(path) || skipped(path) || /(^|\/)__MACOSX\//.test(path)) return false;
      if (size > room()) throw new Error(TOO_LARGE);
      if (!ok(size)) return false;
      used += size;
      return true;
    };
    const filter = (raw) => {
      const out = {};
      for (const [p, b] of Object.entries(raw)) if (keep(p.replace(/^\.\//, ''), b.length)) out[p.replace(/^\.\//, '')] = b;
      return out;
    };
    if (isZip(bytes)) return unzip(bytes, keep, room);
    if (isGzip(bytes)) {
      // A .tar.gz holds the whole folder, figures and all: it may unpack to at most the folder limit.
      const inner = await inflate(bytes, 'gzip', LIMITS.bytes);
      if (isTar(inner)) return filter(Arxiv.untar(inner));
      const base = String(name || 'main.tex').split(/[\\/]/).pop().replace(/\.t?gz$/i, '');
      return filter({ [/\.[a-z]+$/i.test(base) ? base : base + '.tex']: inner });
    }
    if (isTar(bytes)) return filter(Arxiv.untar(bytes));
    throw new Error(`${name || 'This file'} is not a .zip, .tar or .tar.gz archive.`);
  }

  /** An archive File (from a picker, input or drop): { path: bytes }. */
  async function readArchive(file) {
    if (file.size > LIMITS.bytes) throw new Error('This archive is too large to open here.');
    return unpack(await bytesOf(file), file.name);
  }

  return { wanted, isText, isArchive, unpack, readArchive, references, gather, missing, stripCommonFolder, fromFolder, readFileList, readDropped, readDirectoryHandle, LIMITS };
});
