#!/usr/bin/env node
'use strict';
/*
 * Numbering check: are TeXglass's section, theorem, equation, figure and item
 * numbers the ones pdfLaTeX prints? For each paper of a dashboard set, builds the
 * source with pdflatex (twice, no PDF written), reads the numbers every \label
 * got from the .aux file, plus the numbers of the headings from the table of
 * contents lines there, and compares them with TeXglass.render() of the same
 * source.
 *
 *   node dashboard/numbering.js [--set n] [--out dir] [--prev numbering.json] [--only id,id] [--limit n] [--timeout s] [--jobs n]
 *
 * Writes <out>/numbering.json. Each paper gets one status:
 *   same        every label and heading number pdfLaTeX gave was compared and agrees
 *   partial     every number compared agrees, but some labels TeXglass did not
 *               find, or numbers still TeX after cleaning, could not be compared
 *   differs     at least one number differs (listed)
 *   nolabels    pdfLaTeX built it, but it has no labels or numbered headings
 *   nobuild     pdfLaTeX could not build it here: files it needs are missing
 *               (packages not in TeX Live, figures the authors left out), a
 *               TeX error stopped it, or it ran out of time. Not a TeXglass
 *               result either way.
 *   nosource    arXiv has no LaTeX source for it
 *   error       TeXglass itself failed on it
 * A paper pdfLaTeX built with (non-fatal) errors is still compared, with
 * `texErrors` set, since its numbers may be off on the PDF side too.
 *
 * Needs pdflatex on PATH (TeX Live). Sources come from the dashboard cache
 * (sources.js), so a paper already fetched for the render dashboard is not
 * downloaded again.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { spawn, spawnSync } = require('child_process');

// --- reading the .aux file ---

/** The text of the balanced {…} group starting at s[i] === '{', and the index after it. */
function group(s, i) {
  let depth = 0;
  for (let j = i; j < s.length; j++) {
    const c = s[j];
    if (c === '\\') { j++; continue; }
    if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return { text: s.slice(i + 1, j), end: j + 1 };
  }
  return null;
}

/** Labels pdfLaTeX made for its own bookkeeping, not by the author. */
const INTERNAL = /^(sub@|thmt@|r@|@)|@cref$|^(FirstPage|LastPage|tocindent-?\d*|LastBibItem|lastpage|TotPages|VeryLastPage)$/;

/**
 * The labels of an .aux file: { key: number as \ref prints it (TeX source) }.
 * \newlabel{key}{{number}{page}…}; hyperref and cleveref add more groups and keys.
 */
function auxLabels(aux) {
  const out = {};
  const re = /\\newlabel\s*\{/g;
  let m;
  while ((m = re.exec(aux))) {
    const key = group(aux, m.index + m[0].length - 1);
    if (!key) break;
    let i = key.end;
    while (/\s/.test(aux[i] || '')) i++;
    if (aux[i] !== '{') continue;
    const body = group(aux, i);
    if (!body) break;
    re.lastIndex = body.end;
    if (INTERNAL.test(key.text)) continue;
    const t = body.text.trimStart();
    const num = t[0] === '{' ? group(t, 0) : null;
    if (num) out[key.text] = num.text;
  }
  return out;
}

const LEVELS = ['part', 'chapter', 'section', 'subsection', 'subsubsection', 'paragraph', 'subparagraph'];

/**
 * The numbered headings of an .aux file, in order, from its table-of-contents lines:
 * [{ level: 'section', num: '2.1' }]. \contentsline{section}{\numberline{2.1}Title}{page}…
 */
function auxHeadings(aux) {
  const out = [];
  const re = /\\@writefile\s*\{toc\}\s*\{\s*\\contentsline\s*\{(\w+)\}\s*\{/g;
  let m;
  while ((m = re.exec(aux))) {
    if (!LEVELS.includes(m[1]) || m[1] === 'part') continue;
    const body = group(aux, m.index + m[0].length - 1);
    if (!body) break;
    // \numberline{2.1}, or for parts and some classes \numberline{I}; \tocsection{}{2}{Title} (amsart)
    const nl = body.text.match(/\\numberline\s*\{/);
    let num = null;
    if (nl) num = group(body.text, nl.index + nl[0].length - 1);
    else {
      const ams = body.text.match(/^\s*\\toc\w+\s*\{[^{}]*\}\s*\{/);
      if (ams) num = group(body.text, ams[0].length - 1);
    }
    if (num && clean(num.text)) out.push({ level: m[1], num: num.text });
  }
  return out;
}

/** Commands that only change how a number looks; their argument is kept. */
const LOOKS = /\\(?:text(?:up|normal|rm|bf|it|sl|sc|sf|tt|md)|math(?:rm|bf|it|sf|tt|normal)|emph|upshape|itshape|bfseries|rmfamily|normalfont|scshape|mbox|hbox|ensuremath|relax|protect|ignorespaces|nobreakspace|@|unskip|leavevmode|kern\s*-?[\d.]+\w\w|hskip\s*-?[\d.]+\w\w)(?![A-Za-z])\s*/g;

/**
 * A number in a form both sides can be compared in: TeX spacing and font
 * commands, braces, maths dollars and HTML dropped; any run of spaces (thin
 * space, no-break space, ~, \,) one space.
 */
function clean(num) {
  return String(num ?? '')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;|&#160;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\\[,;:! ]|~|\\space(?![A-Za-z])|\\quad(?![A-Za-z])|\\enspace(?![A-Za-z])/g, ' ')
    .replace(LOOKS, '')
    .replace(/[{}$]/g, '')
    .replace(/\u2032/g, "'")
    .replace(/\^\s*\\prime|\\prime/g, "'")
    .replace(/[\s\u00a0\u2009\u202f\u2002\u2003]+/g, ' ')
    .trim();
}

/** \ref{key} written into a number (enumitem ref=\ref{x}(i)): the number that label has. */
function resolveRefs(num, labels, depth = 0) {
  if (depth > 3) return num;
  return String(num).replace(/\\(?:protect\s*)?\\?ref\s*(?:\{([^{}]*)\}|([^\s\\{}()]+))/g, (all, a, b) => {
    const key = (a ?? b).trim();
    return Object.prototype.hasOwnProperty.call(labels, key) ? resolveRefs(labels[key], labels, depth + 1) : all;
  });
}

/**
 * Compare TeXglass's labels and headings with pdfLaTeX's.
 * tg: { labels: { key: { num } }, toc: [{ level, num }] } from TeXglass.render();
 * pdf: { labels: { key: num }, headings: [{ level, num }] } from the .aux file.
 * Returns { labels, same, differ: [{ key, pdf, texglass }], unsure: [numbers still TeX], missing: [keys TeXglass lacks],
 *           headings, headingsSame, headingDiffer: [{ index, level, pdfLevel, texglassLevel, pdf, texglass }],
 *           headingsUnchecked: TeXglass's numbered headings when pdfLaTeX listed none }.
 */
function compare(tg, pdf) {
  const differ = [];
  const unsure = [];
  const missing = [];
  let same = 0;
  const keys = Object.keys(pdf.labels);
  const tgNums = Object.create(null);
  for (const [k, v] of Object.entries(tg.labels || {})) tgNums[k] = v && v.num != null ? String(v.num) : '';
  for (const key of keys) {
    const info = tg.labels && Object.prototype.hasOwnProperty.call(tg.labels, key) ? tg.labels[key] : null;
    if (!info) { missing.push(key); continue; }
    const a = clean(resolveRefs(pdf.labels[key], pdf.labels));
    // a \tag{\ref{e1}'} keeps its TeX in TeXglass's number too: resolved against TeXglass's own labels
    const b = clean(resolveRefs(info.num, tgNums));
    if (a === b) same++;
    // a number that is still TeX (a \tag with maths, \setbox from an accent) cannot be
    // compared as text: listed apart, not counted as a difference
    else if (/\\/.test(a)) unsure.push({ key, pdf: a, texglass: b, kind: info.kind || '' });
    else differ.push({ key, pdf: a, texglass: b, kind: info.kind || '' });
  }
  // Headings: TeXglass's toc levels are 0 part, 1 chapter, 2 section, …; compare in order.
  // Parts are left out: most classes write their contents line without \numberline.
  // TeXglass lists headings down to subsubsection; some classes put the \ref form in the
  // contents line (IEEEtran "II-A"), which TeXglass gives as ref.
  const tgHeads = (tg.toc || []).filter((h) => h.level !== 0 && h.level <= 4 && clean(h.num))
    .map((h) => ({ level: LEVELS[h.level] || String(h.level), num: clean(h.num), ref: h.ref ? clean(h.ref) : null }));
  const pdfHeads = pdf.headings.filter((h) => LEVELS.indexOf(h.level) <= 4).map((h) => ({ level: h.level, num: clean(h.num) }));
  const headingDiffer = [];
  let headingsSame = 0;
  // pdfLaTeX listed no headings at all (a class that writes no \numberline): nothing to
  // compare TeXglass's with, so they are counted as unchecked, not as differences
  const headingsUnchecked = pdfHeads.length ? 0 : tgHeads.length;
  const n = pdfHeads.length ? Math.max(tgHeads.length, pdfHeads.length) : 0;
  for (let i = 0; i < n; i++) {
    const a = pdfHeads[i];
    const b = tgHeads[i];
    // same level and number: a subsection "1" is not the section "1"
    if (a && b && a.level === b.level && (a.num === b.num || a.num === b.ref)) { headingsSame++; continue; }
    headingDiffer.push({ index: i, level: (a || b).level, pdfLevel: a ? a.level : null, texglassLevel: b ? b.level : null,
      pdf: a ? a.num : null, texglass: b ? b.num : null });
    // after the first difference in order, the rest says little more
    if (headingDiffer.length >= 5) break;
  }
  return { labels: keys.length, same, differ, unsure, missing, headings: pdfHeads.length, headingsSame, headingDiffer, headingsUnchecked };
}

/**
 * A paper's status from compare(): same only when every number pdfLaTeX gave was compared
 * and agreed; labels TeXglass lacks, numbers still TeX or TeXglass headings pdfLaTeX did
 * not list make it partial (unverified, not wrong).
 */
function statusOf(c) {
  if (!c.labels && !c.headings && !c.headingsUnchecked) return 'nolabels';
  if (c.differ.length || c.headingDiffer.length) return 'differs';
  return c.missing.length || c.unsure.length || c.headingsUnchecked ? 'partial' : 'same';
}

// --- building with pdflatex ---

/** What stopped pdflatex, read from its log: { missing: [files], errors: [first lines of ! errors], fatal }. */
function readLog(log) {
  const missing = new Set();
  for (const m of log.matchAll(/LaTeX Error: File `([^']+)' not found|I can't find file `([^']+)'|Package \w+ Error: File [`']([^']+)' not found|LaTeX Warning: File `([^']+)' not found/g)) {
    const f = m[1] || m[2] || m[3] || m[4];
    if (f) missing.add(f.replace(/^\.\//, ''));
  }
  const errors = [];
  // "! Undefined control sequence." or, with -file-line-error, "./main.tex:2: Undefined control sequence."
  for (const m of log.matchAll(/^(?:! |[^\s:][^:\n]*:\d+: )(.+)$/gm)) if (errors.length < 5 && !errors.includes(m[1])) errors.push(m[1].slice(0, 200));
  const fatal = /Emergency stop|Fatal error occurred|job aborted|==> Fatal error/.test(log);
  return { missing: [...missing], errors, fatal };
}

function hasPdflatex() {
  try { return spawnSync('pdflatex', ['--version'], { encoding: 'utf8' }).status === 0; } catch (e) { return false; }
}

/** Run pdflatex once in dir on file; resolves { code, timedOut }. */
function pdflatex(dir, file, ms) {
  return new Promise((resolve) => {
    const child = spawn('pdflatex', ['-interaction=nonstopmode', '-draftmode', '-no-shell-escape', '-file-line-error-style', file], {
      cwd: dir, stdio: 'ignore', env: Object.assign({}, process.env, { openout_any: 'p', openin_any: 'p' }),
    });
    const timer = setTimeout(() => { child.kill('SIGKILL'); resolve({ code: null, timedOut: true }); }, ms);
    child.on('error', () => { clearTimeout(timer); resolve({ code: null, timedOut: false }); });
    child.on('exit', (code) => { clearTimeout(timer); resolve({ code, timedOut: false }); });
  });
}

/** Files of a source archive: { path: Buffer }; paths that would leave the folder are dropped. */
function unpack(bytes, Arxiv) {
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = zlib.gunzipSync(bytes);
  const isTar = bytes.length > 262 && bytes.subarray(257, 262).toString('latin1') === 'ustar';
  const raw = isTar ? Arxiv.untar(new Uint8Array(bytes)) : { 'main.tex': bytes };
  const out = {};
  for (const [p, data] of Object.entries(raw)) {
    const norm = path.posix.normalize(p.replace(/\\/g, '/')).replace(/^\.\//, '');
    if (!norm || norm.startsWith('../') || norm === '..' || path.posix.isAbsolute(norm) || norm.endsWith('/')) continue;
    out[norm] = Buffer.from(data);
  }
  return out;
}

/**
 * Build the paper at dir (main is its main .tex, relative to dir) twice with pdflatex.
 * Returns { built, aux (text of every .aux, \include'd ones too), missing, errors, timedOut }.
 */
async function build(dir, main, ms) {
  const first = await buildIn(dir, path.join(dir, path.dirname(main)), path.basename(main), ms);
  // A main file in a folder (src/main.tex) whose \input paths are written from the archive's
  // root (sections/intro), as TeXglass reads them: build again from the root.
  if (!first.built && path.dirname(main) !== '.' && first.missing.some((f) => [f, f + '.tex'].some((g) => fs.existsSync(path.join(dir, g))))) {
    const again = await buildIn(dir, dir, main, ms);
    if (again.built) return again;
  }
  return first;
}

/** Build file (relative to where) twice with pdflatex in the folder where; dir is the paper's root. */
async function buildIn(dir, where, file, ms) {
  const stem = path.basename(file).replace(/\.[^.]+$/, '');
  let log = { missing: [], errors: [], fatal: false };
  let lastCode = 0;
  for (let pass = 0; pass < 2; pass++) {
    const r = await pdflatex(where, file, ms);
    if (r.timedOut) return { built: false, timedOut: true, missing: [], errors: [] };
    const logFile = path.join(where, stem + '.log');
    log = readLog(fs.existsSync(logFile) ? fs.readFileSync(logFile, 'latin1') : '');
    lastCode = r.code;
    // pdflatex exits non-zero after any error; keep that even when the log says nothing we read
    if (r.code !== 0 && !log.errors.length) log.errors.push(`pdflatex exited with ${r.code === null ? 'no status' : 'code ' + r.code}`);
    if (log.fatal || !fs.existsSync(path.join(where, stem + '.aux'))) return { built: false, missing: log.missing, errors: log.errors };
  }
  return { built: true, aux: readAux(where, path.basename(stem) + '.aux', dir), missing: log.missing, errors: log.errors, code: lastCode };
}

/** An .aux file's text: UTF-8 if it is valid UTF-8, else Latin-1. */
function decodeAux(buf) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch (e) { return buf.toString('latin1'); }
}

/**
 * The text of an .aux file with the .aux files \include wrote put in where its
 * \@input{chapter.aux} lines stand, so headings and labels keep the document's order.
 */
function readAux(dir, name, root = dir, seen = new Set(), depth = 0) {
  // The names come from the paper's .aux: read only regular .aux files inside the
  // paper's own folder (no links, no ../), at most 200 files and 8 levels deep.
  if (depth > 8 || seen.size >= 200 || !/\.aux$/i.test(name)) return '';
  const base = path.resolve(root);
  const p = path.resolve(dir, name);
  if (p !== base && !p.startsWith(base + path.sep)) return '';
  if (seen.has(p)) return '';
  let st;
  try { st = fs.lstatSync(p); } catch (e) { return ''; }
  if (!st.isFile()) return '';
  seen.add(p);
  // UTF-8 when the bytes are (labels like sec:résultats), else Latin-1 (any bytes survive);
  // an \include'd name is also tried as UTF-8 bytes read as Latin-1
  return decodeAux(fs.readFileSync(p)).replace(/\\@input\{([^}]+)\}/g, (all, f) => {
    const utf8 = Buffer.from(f, 'latin1').toString('utf8');
    return (readAux(dir, f, root, seen, depth + 1) || (utf8 !== f && !utf8.includes('\ufffd') ? readAux(dir, utf8, root, seen, depth + 1) : '')) + '\n';
  });
}

// --- one paper ---

/**
 * Check one paper whose source archive is the file at srcFile (as cached by sources.js).
 * Returns the paper's result (see the top of this file).
 */
async function checkPaper(id, srcFile, opts) {
  opts = opts || {};
  const Arxiv = require('../src/arxiv.js');
  const TeXglass = require('../src/texglass.js');
  if (!global.katex) {
    try { global.katex = require('../vendor/katex/katex.min.js'); } catch (e) { /* plain TeX numbers then */ }
  }
  const bytes = fs.readFileSync(srcFile);
  let paper;
  try {
    paper = await Arxiv.importPaper(id, { fetch: async () => new Response(bytes, { headers: { 'content-type': 'application/gzip' } }) });
  } catch (e) {
    return { id, status: 'nosource', why: e.message };
  }
  let tg;
  try {
    tg = TeXglass.render(paper.source, {});
  } catch (e) {
    return { id, status: 'error', why: `TeXglass: ${e.message}` };
  }
  const dir = fs.mkdtempSync(path.join(opts.tmp || os.tmpdir(), 'tg-num-'));
  try {
    const files = unpack(bytes, Arxiv);
    for (const [p, data] of Object.entries(files)) {
      const f = path.join(dir, p);
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, data);
    }
    const main = paper.main && files[paper.main] ? paper.main : Object.keys(files).find((p) => /\.tex$/i.test(p));
    if (!main) return { id, status: 'nosource', why: 'No .tex file' };
    const b = await build(dir, main, (opts.timeout || 120) * 1000);
    if (!b.built) {
      const why = b.timedOut ? 'pdflatex ran out of time'
        : b.missing.length ? `missing ${b.missing.slice(0, 5).join(', ')}`
          : b.errors[0] || 'pdflatex stopped';
      return { id, status: 'nobuild', why, missing: b.missing, errors: b.errors, timedOut: !!b.timedOut };
    }
    const pdf = { labels: auxLabels(b.aux), headings: auxHeadings(b.aux) };
    const c = compare(tg, pdf);
    const status = statusOf(c);
    const out = Object.assign({ id, status }, c);
    if (b.errors.length || b.missing.length) out.texErrors = b.errors.length ? b.errors : [`missing ${b.missing.slice(0, 5).join(', ')}`];
    return out;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// --- a whole set ---

/** Run one paper in a child process, so a hang or crash costs only that paper. */
function checkInChild(id, srcFile, opts) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [__filename, '--one', id, srcFile, '--timeout', String(opts.timeout)], { stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    // two pdflatex passes plus TeXglass, with room to spare
    const timer = setTimeout(() => child.kill('SIGKILL'), (opts.timeout * 2 + 120) * 1000);
    child.on('exit', () => {
      clearTimeout(timer);
      try { resolve(JSON.parse(out)); } catch (e) { resolve({ id, status: 'error', why: 'The check did not finish' }); }
    });
  });
}

const STATUSES = ['same', 'partial', 'differs', 'nolabels', 'nobuild', 'nosource', 'error'];

/** Totals and changes since the previous results. */
function summarise(papers, prev) {
  const summary = { papers: papers.length };
  for (const s of STATUSES) summary[s] = papers.filter((p) => p.status === s).length;
  const cmp = papers.filter((p) => p.status === 'same' || p.status === 'partial' || p.status === 'differs');
  summary.labels = cmp.reduce((n, p) => n + p.labels, 0);
  summary.labelsSame = cmp.reduce((n, p) => n + p.same, 0);
  summary.labelsDiffer = cmp.reduce((n, p) => n + p.differ.length, 0);
  summary.labelsMissing = cmp.reduce((n, p) => n + p.missing.length, 0);
  summary.labelsUnsure = cmp.reduce((n, p) => n + (p.unsure || []).length, 0);
  summary.withTexErrors = cmp.filter((p) => p.texErrors).length;
  // which files stop pdfLaTeX most often (packages to add to the TeX install, or left out by authors)
  const missing = {};
  for (const p of papers) for (const f of p.missing || []) if (p.status === 'nobuild') missing[f] = (missing[f] || 0) + 1;
  summary.missingFiles = Object.entries(missing).sort((a, b) => b[1] - a[1]).slice(0, 20).map(([file, n]) => ({ file, papers: n }));
  const changes = [];
  if (prev && prev.papers) {
    const before = new Map(prev.papers.map((p) => [p.id, p]));
    for (const p of papers) {
      const q = before.get(p.id);
      if (!q) continue;
      if (q.status !== 'differs' && q.status !== 'nobuild' && p.status === 'differs') changes.push({ id: p.id, change: 'worse', from: q.status, to: p.status });
      else if (q.status === 'differs' && (p.status === 'same' || p.status === 'partial')) changes.push({ id: p.id, change: 'better', from: q.status, to: p.status });
      else if (q.status === 'differs' && p.status === 'differs' && p.differ.length !== q.differ.length) {
        changes.push({ id: p.id, change: p.differ.length > q.differ.length ? 'worse' : 'better', from: `${q.differ.length} differ`, to: `${p.differ.length} differ` });
      }
    }
  }
  return { summary, changes };
}

/** "subsection 1" for a heading diagnostic, "–" when that side has none. */
function headingText(level, num) {
  return num == null ? '–' : `${level || ''} ${num}`.trim();
}

/** Markdown for the workflow run's page. */
function stepSummary(r) {
  const s = r.summary;
  const lines = [`## Numbering vs pdfLaTeX, set ${r.set}`, '',
    `${s.papers} papers: **${s.same} same**, ${s.partial} same where compared (some labels not found or not comparable, or headings pdfLaTeX did not list), **${s.differs} differ**, ${s.nolabels} without labels, ${s.nobuild} pdfLaTeX could not build, ${s.nosource} without source, ${s.error} TeXglass errors.`,
    '', `Labels compared: ${s.labels}; same ${s.labelsSame}, differ ${s.labelsDiffer}, not found by TeXglass ${s.labelsMissing}.`, ''];
  const bad = r.papers.filter((p) => p.status === 'differs');
  if (bad.length) {
    lines.push('| Paper | Differences (pdfLaTeX → TeXglass) |', '|---|---|');
    for (const p of bad) {
      const items = p.differ.slice(0, 4).map((d) => `\`${d.key}\` ${d.pdf} → ${d.texglass}`)
        .concat((p.headingDiffer || []).slice(0, 2).map((d) => `heading #${d.index + 1} ${headingText(d.pdfLevel, d.pdf)} → ${headingText(d.texglassLevel, d.texglass)}`));
      lines.push(`| [${p.id}](https://arxiv.org/abs/${p.id}) | ${items.join('; ').replace(/\|/g, '\\|')}${p.texErrors ? ' (TeX errors)' : ''} |`);
    }
    lines.push('');
  }
  if (s.missingFiles.length) lines.push(`Files missing most often: ${s.missingFiles.slice(0, 10).map((m) => `${m.file} (${m.papers})`).join(', ')}`, '');
  return lines.join('\n') + '\n';
}

function args() {
  const a = { set: 1, out: path.join(__dirname, 'out'), prev: null, only: null, limit: 0, timeout: 120, jobs: Math.max(1, Math.min(4, os.cpus().length)) };
  const v = process.argv.slice(2);
  for (let i = 0; i < v.length; i++) {
    const k = v[i].replace(/^--/, '');
    if (k === 'only') a.only = v[++i].split(',');
    else if (k === 'one') { a.one = v[++i]; a.file = v[++i]; }
    else if (['limit', 'timeout', 'set', 'jobs'].includes(k)) a[k] = Number(v[++i]);
    else a[k] = v[++i];
  }
  return a;
}

async function main() {
  const a = args();
  if (a.one) {
    process.stdout.write(JSON.stringify(await checkPaper(a.one, a.file, a)));
    return;
  }
  if (!hasPdflatex()) { console.error('pdflatex is not installed (TeX Live).'); process.exit(1); }
  const { fetchSource } = require('./sources.js');
  const { corpusFile } = require('./run.js');
  let corpus = JSON.parse(fs.readFileSync(corpusFile(a.set), 'utf8'));
  if (a.only) corpus = corpus.filter((p) => a.only.includes(p.id)).concat(a.only.filter((id) => !corpus.some((p) => p.id === id)).map((id) => ({ id })));
  if (a.limit) corpus = corpus.slice(0, a.limit);
  let prev = null;
  try { prev = a.prev ? JSON.parse(fs.readFileSync(a.prev, 'utf8')) : null; } catch (e) { prev = null; }
  const log = (m) => process.stdout.write(m + '\n');

  // Downloads one at a time (sources.js keeps them polite); checks run a few at once.
  const papers = new Array(corpus.length);
  let downloaded = 0;
  let done = 0;
  const running = new Set();
  for (const [i, entry] of corpus.entries()) {
    const src = await fetchSource(entry.id, { log, onDownload: () => downloaded++ });
    if (!src || src.kind !== 'tex') {
      papers[i] = { id: entry.id, status: 'nosource', why: src ? `arXiv has only ${src.kind === 'missing' ? 'no paper' : src.kind.toUpperCase()}` : 'Could not download the source' };
      continue;
    }
    while (running.size >= a.jobs) await Promise.race(running);
    const job = checkInChild(entry.id, src.file, a).then((r) => {
      papers[i] = r;
      running.delete(job);
      done++;
      const extra = r.status === 'partial' ? `${r.same} labels same, ${r.missing.length} not found, ${r.unsure.length} not comparable, ${r.headingsUnchecked || 0} headings unchecked` : r.status === 'differs' ? `${r.differ.length} labels, ${r.headingDiffer.length} headings differ`
        : r.status === 'same' ? `${r.same} labels, ${r.headingsSame} headings` : r.why || '';
      log(`${String(done).padStart(3)}/${corpus.length} ${entry.id.padEnd(18)} ${r.status.padEnd(8)} ${extra}`);
    });
    running.add(job);
  }
  await Promise.all(running);

  const tex = spawnSync('pdflatex', ['--version'], { encoding: 'utf8' }).stdout.split('\n')[0];
  const results = Object.assign({ date: new Date().toISOString(), commit: process.env.GITHUB_SHA || '', set: a.set, pdflatex: tex }, summarise(papers, prev), { papers });
  fs.mkdirSync(a.out, { recursive: true });
  fs.writeFileSync(path.join(a.out, 'numbering.json'), JSON.stringify(results));
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `downloaded=${downloaded}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, stepSummary(results));
  const s = results.summary;
  log(`\n${s.papers} papers: ${s.same} same, ${s.partial} partial, ${s.differs} differ, ${s.nolabels} without labels, ${s.nobuild} pdfLaTeX could not build, ${s.nosource} without source, ${s.error} errors.`);
}

if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });

module.exports = { auxLabels, auxHeadings, clean, resolveRefs, compare, statusOf, readLog, readAux, unpack, build, checkPaper, summarise, stepSummary, hasPdflatex };
