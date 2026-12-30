'use strict';
// The render dashboard (dashboard/): what it makes of a paper, what changed
// since the last run, and, in a real browser, that it notices maths, figures
// and diagrams the viewer could not show. The browser part is skipped where
// Playwright and a browser are not installed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const report = require('../dashboard/report.js');

let chromium = null;
try { ({ chromium } = require('playwright')); } catch (e) { /* not installed */ }

test('KaTeX errors are grouped by the macro behind them', () => {
  assert.equal(report.mathErrorKey('KaTeX parse error: Undefined control sequence: \\foo at position 3: a+\\foo'), '\\foo');
  assert.equal(report.mathErrorKey("KaTeX parse error: No such environment: smallmatrix* at position 1"), '{smallmatrix*}');
  assert.equal(report.mathErrorKey("KaTeX parse error: Expected '}', got 'EOF' at end of input: x"), "Expected '}', got 'EOF'");
  assert.equal(report.mathErrorKey("ParseError: KaTeX parse error: Can't use function '$' in math mode at position 91: …"), "Can't use function '$' in math mode");
});

test('figures that did not show are counted by file type', () => {
  assert.equal(report.figureKind('figs/plot.PDF'), '.pdf figures');
  assert.equal(report.figureKind('fig1'), 'figures named without extension');
  assert.equal(report.figureKind('(image did not load)'), '(image did not load)');
});

test('undrawn TikZ and pgfplots do not count as extensionless figures', () => {
  const result = report.build([{
    id: 'example', kind: 'tex', blocks: 3, tikzPartial: 1,
    placeholders: [
      'TikZ picture: this picture uses TikZ features that are not supported yet',
      'TikZ picture: pgfplots plots are not rendered here',
      '[image: plot]', '[image: plot.EPS]', '[axis diagram]',
    ],
  }], []);
  assert.deepEqual(result.papers[0].problems.diagram, { tikzpicture: 1, pgfplots: 1, axis: 1 });
  assert.deepEqual(result.papers[0].counts, { math: 0, figure: 2, diagram: 3, tikz: 1, command: 0 });
  assert.deepEqual(result.top.figure.map(({ key, count }) => [key, count]), [
    ['figures named without extension', 1], ['.eps figures', 1],
  ]);
  assert.deepEqual(result.top.diagram.map(({ key }) => key), ['tikzpicture', 'pgfplots', 'axis']);
});

test('papers are grouped by year, read from the corpus or the arXiv id', () => {
  assert.equal(report.yearOf({ id: '2609.02755' }), 2026);
  assert.equal(report.yearOf({ id: 'math/0403047' }), 2004);
  assert.equal(report.yearOf({ id: 'hep-th/9711200' }), 1997);
  assert.equal(report.yearOf({ id: 'x', year: 2011 }), 2011);
  assert.equal(report.yearBucket(2004), 'before 2008');
  assert.equal(report.yearBucket(2026), '2024 on');
});

test('a paper is OK, has issues, is broken, or has no source', () => {
  assert.equal(report.classify({ id: 'a', kind: 'tex', blocks: 5, ms: 1000 }).status, 'ok');
  const p = report.classify({ id: 'b', kind: 'tex', blocks: 5, ms: 25000, mathErrors: ['Undefined control sequence: \\foo', 'Undefined control sequence: \\foo'], placeholders: ['[image: fig1]', '[axis diagram]'], warnings: ['Unknown command \\frob.', 'Undefined reference "x".'] });
  assert.equal(p.status, 'issues');
  assert.equal(p.slow, true);
  assert.deepEqual(p.problems, { math: { '\\foo': 2 }, figure: { fig1: 1 }, diagram: { axis: 1 }, command: { '\\frob': 1 } });
  assert.equal(report.classify({ id: 'c', kind: 'tex', timeout: true }).status, 'broken');
  assert.equal(report.classify({ id: 'd', kind: 'tex', error: 'No .tex file found' }).status, 'broken');
  assert.equal(report.classify({ id: 'e', kind: 'pdf' }).status, 'nosource');
  assert.deepEqual([report.classify({ id: 'g', kind: 'ps' }).status, report.classify({ id: 'g', kind: 'ps' }).why], ['nosource', 'PostScript only']);
  // unknown text commands alone do not make a paper fail
  assert.equal(report.classify({ id: 'f', kind: 'tex', blocks: 1, warnings: ['Unknown command \\frob.'] }).status, 'ok');
});

test('a source that is only the PostScript dvips made counts as having no LaTeX', () => {
  const { kindOf, cached } = require('../dashboard/sources.js');
  const ps = zlib.gzipSync('%!PS-Adobe-2.0\n%%Creator: dvips\n' + 'x'.repeat(20000));
  assert.equal(kindOf(ps, 'application/gzip'), 'ps');
  assert.equal(kindOf(zlib.gzipSync('%PDF-1.4\n'), 'application/gzip'), 'pdf');
  assert.equal(kindOf(zlib.gzipSync('\\documentclass{article}'), 'application/gzip'), 'tex');
  assert.equal(kindOf(Buffer.from('\\documentclass{article}'), 'application/x-tex'), 'tex');
  // a source cached as 'tex' before 'ps' existed is read as 'ps'
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-ps-'));
  const prev = process.env.DASHBOARD_CACHE;
  process.env.DASHBOARD_CACHE = dir;
  delete require.cache[require.resolve('../dashboard/sources.js')];
  try {
    fs.writeFileSync(path.join(dir, 'math_9501001.src'), ps);
    fs.writeFileSync(path.join(dir, 'math_9501001.json'), JSON.stringify({ kind: 'tex', type: 'application/gzip' }));
    const hit = require('../dashboard/sources.js').cached('math/9501001');
    assert.equal(hit.kind, 'ps');
    assert.equal(hit.file, null);
  } finally {
    if (prev === undefined) delete process.env.DASHBOARD_CACHE; else process.env.DASHBOARD_CACHE = prev;
    delete require.cache[require.resolve('../dashboard/sources.js')];
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a run lists what got worse, what got better, and the macros behind the most papers', () => {
  const corpus = [{ id: 'a', field: 'maths' }, { id: 'b', field: 'cs' }, { id: 'c', field: 'physics' }];
  const night1 = report.build([
    { id: 'a', kind: 'tex', blocks: 3, ms: 1000, packages: ['amsmath', 'tikz'] },
    { id: 'b', kind: 'tex', blocks: 3, ms: 1000, mathErrors: ['Undefined control sequence: \\foo'], packages: ['amsmath'] },
    { id: 'c', kind: 'tex', blocks: 3, ms: 1000, packages: ['amsmath'] },
  ], corpus, null, { date: '2026-11-20T02:00:00Z' });
  assert.equal(night1.summary.ok, 2);
  assert.equal(night1.summary.issues, 1);
  assert.equal(night1.summary.medianMs, 1000);
  assert.equal(night1.summary.clean, 2 / 3);
  assert.equal(night1.summary.byType.math, 1);
  assert.deepEqual(night1.changes, []);
  assert.equal(night1.history.length, 1);

  const night2 = report.build([
    { id: 'a', kind: 'tex', blocks: 3, ms: 1000, mathErrors: ['Undefined control sequence: \\foo', 'Undefined control sequence: \\bar'], packages: ['amsmath', 'tikz'] },
    { id: 'b', kind: 'tex', blocks: 3, ms: 1000, packages: ['amsmath'] },
    { id: 'c', kind: 'tex', timeout: true, ms: 120000, packages: ['amsmath'] },
  ], corpus, night1, { date: '2026-11-21T02:00:00Z' });
  const by = Object.fromEntries(night2.changes.map((c) => [c.id, c]));
  assert.equal(by.a.change, 'worse');
  assert.deepEqual(by.a.fresh.sort(), ['\\bar', '\\foo']);
  assert.equal(by.b.change, 'better');
  const slowerButFixed = report.changes([{ id: 'x', status: 'ok', ms: 9000, counts: {}, problems: {} }],
    { papers: [{ id: 'x', status: 'issues', ms: 1000, counts: { math: 3 }, problems: { math: { '\\foo': 3 } } }] });
  assert.equal(slowerButFixed[0].change, 'better');
  assert.equal(by.c.change, 'worse');
  assert.equal(by.c.to, 'broken');
  assert.equal(night2.changes[night2.changes.length - 1].id, 'b', 'worse news first');
  assert.equal(night2.papers.find((p) => p.id === 'a').since, '2026-11-21T02:00:00Z');
  assert.equal(night2.history.length, 2);
  assert.equal(night2.history[1].worse, 2);
  assert.equal(night2.history[1].better, 1);
  assert.equal(night2.summary.byType.timeout, 1);
  assert.equal(night2.slowest[0].id, 'c');
  assert.deepEqual(night2.groups.field.map((g) => [g.key, g.papers, g.broken]).sort(), [['cs', 1, 0], ['maths', 1, 0], ['physics', 1, 1]]);
  assert.deepEqual(night2.top.math.map((e) => [e.key, e.papers.length]).sort(), [['\\bar', 1], ['\\foo', 1]]);
  assert.equal(night2.top.packages[0].key, 'amsmath');
  assert.equal(night2.top.packages[0].used, 3);
  assert.equal(night2.papers.sort((x, y) => y.badness - x.badness)[0].id, 'c', 'broken papers come first');
});

test('each set of papers is its own file, and no paper is in two sets', () => {
  const { corpusFile } = require('../dashboard/run.js');
  const { SETS } = require('../dashboard/pick-corpus.js');
  assert.equal(path.basename(corpusFile(1)), 'papers.json');
  assert.equal(path.basename(corpusFile(2)), 'papers-2.json');
  assert.equal(path.basename(corpusFile(3)), 'papers-3.json');
  assert.equal(path.basename(corpusFile(4)), 'papers-4.json');
  assert.equal(path.basename(corpusFile(5)), 'papers-5.json');
  const seen = new Map();
  for (const n of Object.keys(SETS).map(Number)) {
    const papers = JSON.parse(fs.readFileSync(corpusFile(n), 'utf8'));
    assert.ok(papers.length > 100, `set ${n} has ${papers.length} papers`);
    for (const p of papers) {
      assert.ok(p.id && p.field, `set ${n}: every paper has an id and a field`);
      assert.ok(!seen.has(p.id), `${p.id} is in set ${seen.get(p.id)} and set ${n}`);
      seen.set(p.id, n);
    }
  }
  const page = fs.readFileSync(path.join(__dirname, '..', 'dashboard', 'index.html'), 'utf8');
  for (const n of ['issues', 'library']) assert.ok(page.includes(`data-set="${n}"`), `the page has a button for the ${n} results`);
  for (const n of Object.keys(SETS)) assert.ok(page.includes(`?set=${n}"`), `the page still links the old set ${n}'s last results`);
  const flow = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'render-dashboard.yml'), 'utf8');
  assert.match(flow, /pool\.js plan/, 'the workflow plans the night from the pool');
  assert.match(flow, /run\.js --set issues --list/, 'the workflow renders the issues set');
  assert.match(flow, /run\.js --set library --list/, 'the workflow renders the library draw');
  assert.match(flow, /pool\.js update/, 'the workflow moves papers between the library and the issues set');
  for (const f of ['pool.json', 'results-issues.json', 'results-library.json']) assert.ok(flow.includes(f), `the workflow publishes ${f}`);
});

// A paper's source as arXiv sends it: a gzipped tar of main.tex.
function tarGz(files) {
  const blocks = [];
  for (const [name, text] of Object.entries(files)) {
    const body = Buffer.from(text);
    const h = Buffer.alloc(512);
    h.write(name, 0);
    h.write('0000644\0', 100); h.write('0000000\0', 108); h.write('0000000\0', 116);
    h.write(body.length.toString(8).padStart(11, '0') + '\0', 124);
    h.write('00000000000\0', 136);
    h.write('        ', 148); h.write('0', 156); h.write('ustar\0', 257); h.write('00', 263);
    let sum = 0; for (const b of h) sum += b;
    h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
    blocks.push(h, body, Buffer.alloc((512 - (body.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return zlib.gzipSync(Buffer.concat(blocks));
}

test('set 3 picks papers by their tables, algorithms and macros, and skips slides', async () => {
  const { difficulty } = require('../dashboard/pick-corpus.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-pick-'));
  const write = (name, tex) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, tarGz({ 'main.tex': tex }));
    return { file, type: 'application/gzip' };
  };
  const body = '\\begin{document}\n\\begin{tabular}{cc}a&b\\end{tabular}\n\\begin{longtable}{c}x\\end{longtable}\n' +
    '\\begin{algorithm}\\begin{algorithmic}\\STATE x\\end{algorithmic}\\end{algorithm}\n% \\begin{tabular}{c}\\end{tabular}\n\\end{document}\n';
  const paper = await difficulty('9901.00001', write('a.tgz', '\\documentclass{article}\n\\newcommand{\\R}{\\mathbb R}\n' + body), 'tables');
  assert.equal(paper.tables, 2, 'tabular and longtable, not the commented one');
  assert.equal(paper.algorithms, 2);
  assert.equal(paper.macros, 1);
  assert.ok(paper.score > 0);
  const slides = await difficulty('9901.00002', write('b.tgz', '\\documentclass[t]{beamer}\n' + body), 'tables');
  assert.equal(slides.score, 0, 'beamer slides are not picked');
  const old = await difficulty('9901.00001', write('c.tgz', '\\documentclass{article}\n' + body));
  assert.equal(old.tables, undefined, 'set 2 keeps its TikZ/diagram score');
});

test('set 4 picks papers by their own .sty/.cls files and macros, and skips slides', async () => {
  const { difficulty, SETS } = require('../dashboard/pick-corpus.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-pick-'));
  const write = (name, files) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, tarGz(files));
    return { file, type: 'application/gzip' };
  };
  const body = '\\begin{document}\n$\\R$\n\\end{document}\n';
  const own = await difficulty('9901.00003', write('d.tgz', {
    'main.tex': '\\documentclass{article}\n\\usepackage{mymacros}\n' + body,
    'mymacros.sty': '\\newcommand{\\R}{\\mathbb R}\n\\def\\eps{\\varepsilon}\n',
  }), 'style');
  assert.equal(own.styles, 1);
  assert.ok(own.macros >= 2, 'macros in the inlined .sty count');
  const plain = await difficulty('9901.00004', write('e.tgz', { 'main.tex': '\\documentclass{article}\n\\newcommand{\\R}{\\mathbb R}\n' + body }), 'style');
  assert.equal(plain.styles, 0);
  assert.ok(own.score > plain.score, 'a paper with its own style file ranks higher');
  const slides = await difficulty('9901.00005', write('f.tgz', { 'main.tex': '\\documentclass{beamer}\n' + body }), 'style');
  assert.equal(slides.score, 0, 'beamer slides are not picked');
  for (const [year] of SETS[4].periods) assert.ok(year >= 2025, 'set 4 is recent papers only');
});

test('set 5 picks papers written the old way: plain TeX, LaTeX 2.09, macro packages, EPS', async () => {
  const { difficulty, SETS } = require('../dashboard/pick-corpus.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-pick-'));
  const write = (name, tex) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, tarGz({ 'main.tex': tex }));
    return { file, type: 'application/gzip' };
  };
  const plain = await difficulty('9901.00006', write('g.tgz', '\\input harvmac\n\\input epsf\n\\def\\R{{\\bf R}}\n$\\R$ \\epsfbox{fig1.eps}\n% \\input phyzzx\n\\bye\n'), 'old');
  assert.equal(plain.format, 'plain');
  assert.equal(plain.inputs, 2, 'harvmac and epsf, not the commented phyzzx');
  assert.equal(plain.eps, 2, '\\epsfbox and the .eps file name');
  const latex209 = await difficulty('9901.00007', write('h.tgz', '\\documentstyle[12pt]{article}\n\\begin{document}\n$x$\n\\end{document}\n'), 'old');
  assert.equal(latex209.format, 'latex209');
  const latex = await difficulty('9901.00008', write('i.tgz', '\\documentclass{article}\n\\begin{document}\n$x$\n\\end{document}\n'), 'old');
  assert.equal(latex.format, 'latex');
  assert.ok(plain.score > latex209.score && latex209.score > latex.score, 'older formats rank higher');
  for (const y of SETS[5].years) assert.ok(y >= 1995 && y <= 2005, 'set 5 is older papers only');
});

test('a run in the browser notices maths, figures and diagrams the viewer could not show', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dashboard-'));
  try {
    const file = path.join(dir, 'paper.src');
    fs.writeFileSync(file, tarGz({
      'main.tex': [
        '\\documentclass{article}\\usepackage{amsmath}\\usepackage{pgfplots}',
        '\\begin{document}\\section{One}',
        'Fine: $x^2$. Not fine: $\\nosuchmacro{x}$ and \\frobnicate.',
        '\\includegraphics{missing-figure}',
        '\\begin{axis}\\addplot{x};\\end{axis}',
        '\\begin{tikzpicture}\\begin{polaraxis}\\addplot{x};\\end{polaraxis}\\end{tikzpicture}',
        '\\end{document}',
      ].join('\n'),
    }));
    const { renderOne, packagesOf } = require('../dashboard/run.js');
    const src = { kind: 'tex', type: 'application/gzip', file };
    const raw = await renderOne(browser, { id: '2401.00001' }, src, 30000);
    assert.equal(raw.timeout, undefined, 'finished');
    raw.packages = await packagesOf('2401.00001', src);
    const p = report.classify(raw);
    assert.equal(p.status, 'issues', JSON.stringify(raw));
    assert.deepEqual(p.problems.math, { '\\nosuchmacro': 1 });
    assert.deepEqual(p.problems.figure, { 'missing-figure': 1 });
    assert.deepEqual(p.problems.diagram, { axis: 1, pgfplots: 1 });
    assert.deepEqual(p.problems.command, { '\\frobnicate': 1 });
    assert.deepEqual(p.packages, ['amsmath', 'pgfplots']);
    assert.ok(p.ms > 0 && p.ms < 30000);
  } finally {
    await browser.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the pool: clean papers in the library, the rest in the issues set', () => {
  const pool = require('../dashboard/pool.js');
  const { pool: p, last } = pool.seed([
    { papers: [{ id: 'a', field: 'maths' }, { id: 'b', field: 'cs' }, { id: 'c', field: 'physics' }],
      results: { papers: [{ id: 'a', status: 'ok', ms: 900 }, { id: 'b', status: 'issues' }, { id: 'c', status: 'nosource' }] } },
    { papers: [{ id: 'a', field: 'maths' }, { id: 'd', field: 'maths' }], results: null },
  ], '2026-12-30T00:00:00Z');
  assert.deepEqual(p.library.map((e) => e.id), ['a']);
  assert.deepEqual(p.issues.map((e) => e.id), ['b', 'd'], 'issues, and papers without results yet');
  assert.deepEqual(p.skip, ['c'], 'no LaTeX source: left out');
  assert.deepEqual(last.map((r) => r.id), ['b']);
  assert.deepEqual([...pool.known(p)].sort(), ['a', 'b', 'c', 'd']);
  assert.equal(pool.fieldOf('math.AG'), 'maths');
  assert.equal(pool.fieldOf('math-ph'), 'physics');
  assert.equal(pool.fieldOf('cs.LG'), 'cs');
  assert.equal(pool.fieldOf('q-fin.MF'), 'other');
});

test('the issues set is filled up to 195 only when it holds fewer than 100', () => {
  const { shortfall } = require('../dashboard/pool.js');
  const of = (n) => ({ library: [], issues: Array.from({ length: n }, (_, i) => ({ id: String(i) })) });
  assert.equal(shortfall(of(52)), 143);
  assert.equal(shortfall(of(99)), 96);
  assert.equal(shortfall(of(100)), 0);
  assert.equal(shortfall(of(150)), 0);
});

test('each night draws library papers not drawn for longest, at random among those', () => {
  const { draw } = require('../dashboard/pool.js');
  let seed = 7;
  const rng = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const library = Array.from({ length: 250 }, (_, i) => ({ id: `p${i}`, drawn: i < 50 ? '2026-12-29' : i < 150 ? '2026-12-28' : undefined }));
  const pool = { library, issues: [] };
  const night1 = draw(pool, 100, rng);
  assert.equal(night1.length, 100);
  assert.ok(night1.every((e) => !e.drawn), 'never-drawn papers first');
  for (const e of night1) e.drawn = '2026-12-30';
  const night2 = draw(pool, 100, rng);
  assert.ok(night2.every((e) => e.drawn === '2026-12-28'), 'then the longest undrawn');
  assert.notDeepEqual(night2.map((e) => e.id), library.slice(50, 150).map((e) => e.id), 'in random order');
  assert.equal(draw({ library: library.slice(0, 30), issues: [] }, 100).length, 30, 'a small library is drawn whole');
});

test('after the night, papers move between the library and the issues set', () => {
  const pool = require('../dashboard/pool.js');
  const before = {
    library: [{ id: 'L1', field: 'maths', since: 'x' }, { id: 'L2', field: 'cs', since: 'x' }, { id: 'L3', field: 'cs', drawn: 'C', ms: 700 }, { id: 'L4', field: 'cs' }],
    issues: [{ id: 'I1', field: 'maths' }, { id: 'I2', field: 'maths', added: 'd' }, { id: 'I3', field: 'cs' }, { id: 'I4', field: 'cs' }],
    skip: [],
  };
  const issues = { papers: [{ id: 'I1', status: 'ok', ms: 1000 }, { id: 'I2', status: 'issues' }, { id: 'I3', status: 'nosource' },
    { id: 'I4', status: 'nosource', unavailable: true }] };
  const drawn = { papers: [{ id: 'L1', status: 'ok', ms: 800 }, { id: 'L2', status: 'issues' }, { id: 'L3', status: 'nosource', unavailable: true }] };
  const { pool: after, moves } = pool.update(before, issues, drawn, 'D');
  assert.deepEqual(moves, { toLibrary: ['I1'], toIssues: ['L2'], dropped: ['I3'] });
  assert.deepEqual(after.library.map((e) => e.id).sort(), ['I1', 'L1', 'L3', 'L4'], 'a failed download stays where it was');
  assert.deepEqual(after.issues.map((e) => e.id).sort(), ['I2', 'I4', 'L2']);
  assert.deepEqual(after.skip, ['I3']);
  assert.equal(after.library.find((e) => e.id === 'L1').drawn, 'D');
  assert.equal(after.library.find((e) => e.id === 'I1').since, 'D');
  assert.equal(after.issues.find((e) => e.id === 'L2').from, 'library');
  const l3 = after.library.find((e) => e.id === 'L3');
  assert.deepEqual([l3.drawn, l3.ms, l3.tried, l3.failures], ['C', 700, 'D', 1], 'a failed download keeps its last render and records the attempt');
  assert.equal(after.issues.find((e) => e.id === 'I4').failures, 1);
  const { draw } = pool;
  assert.notEqual(draw(after, 1)[0].id, 'L3', 'and goes to the back of the draw');
  assert.equal(before.library.length, 4, 'the old pool is left as it was');
  const results = pool.stamp({ history: [{ summary: {} }] }, pool.poolInfo(after, moves, ['I2']));
  assert.deepEqual(results.history[0].pool, { library: 4, issues: 3, added: 1, toLibrary: 1, toIssues: 1 });
  // The draw is compared with what the library said: clean. A drawn paper with issues is "worse".
  const report = require('../dashboard/report.js');
  const prev = pool.drawPrev([{ id: 'L2', ms: 900 }], []);
  const r = report.build([{ id: 'L2', kind: 'tex', blocks: 3, ms: 900, mathErrors: ['KaTeX parse error: Undefined control sequence: \\foo'] }], [{ id: 'L2', field: 'cs' }], prev, { set: 'library' });
  assert.equal(r.changes[0].change, 'worse');
  assert.equal(r.set, 'library');
});

test('new arXiv papers: random category and month, not already known, LaTeX source only', async () => {
  const { pickNew } = require('../dashboard/pool.js');
  const asked = [];
  const deps = {
    sets: { 1: { categories: { maths: ['math.AG'], cs: ['cs.LG'] } } },
    rng: () => 0.5,
    now: '2026-12-30T00:00:00Z',
    candidates: async (cat, year, month) => { asked.push([cat, year, month]); return [{ id: 'known', title: 'K' }, { id: `n${asked.length}`, title: 'New' }, { id: `pdf${asked.length}`, title: 'P' }]; },
    fetchSource: async (id) => ({ kind: id.startsWith('pdf') ? 'pdf' : 'tex' }),
  };
  let flip = 0;
  deps.rng = () => (flip++ % 2 ? 0.1 : 0.6);
  const got = await pickNew(3, new Set(['known']), deps);
  assert.equal(got.length, 3);
  for (const p of got) {
    assert.ok(!p.id.startsWith('pdf') && p.id !== 'known');
    assert.ok(p.field && p.cat && p.year >= 1998 && p.year <= 2026);
  }
  assert.ok(asked.every(([, y, m]) => y < 2026 || Number(m) <= 11), 'only whole months');
});

test('the cache keeps every issues-set source and drops library sources farthest from their next draw', () => {
  const { pruneList } = require('../dashboard/pool.js');
  const pool = { issues: [{ id: 'i' }], library: [{ id: 'old', drawn: '2026-12-01' }, { id: 'new', drawn: '2026-12-29' }, { id: 'never' }] };
  const sizes = new Map([['i', 50], ['old', 40], ['new', 40], ['never', 40], ['gone', 10]]);
  assert.deepEqual(pruneList(pool, sizes, 500), []);
  assert.deepEqual(pruneList(pool, sizes, 130), ['gone', 'new'], 'papers no longer in the pool, then the most recently drawn');
  assert.deepEqual(pruneList(pool, sizes, 0), ['gone', 'new', 'old', 'never'], 'never-drawn papers (next in line) last');
});

test('a full rotation under a tight cache budget downloads only what does not fit', () => {
  const { draw, update, pruneList } = require('../dashboard/pool.js');
  let pool = { library: Array.from({ length: 6 }, (_, i) => ({ id: `p${i}` })), issues: [], skip: [] };
  const cache = new Map(pool.library.map((e) => [e.id, 1]));
  const budget = 4;
  let misses = 0;
  for (let night = 0; night < 12; night++) {
    const date = `2026-12-${String(10 + night).padStart(2, '0')}`;
    const list = draw(pool, 2, () => 0.3);
    for (const e of list) if (!cache.has(e.id)) { misses++; cache.set(e.id, 1); }
    pool = update(pool, null, { papers: list.map((e) => ({ id: e.id, status: 'ok', ms: 1 })) }, date).pool;
    for (const id of pruneList(pool, cache, budget)) cache.delete(id);
    assert.ok(cache.size <= budget);
  }
  // 6 papers, room for 4: each round of 3 nights needs the 2 that were pruned, nothing more.
  assert.ok(misses <= 8, `${misses} downloads in 12 nights`);
  const seen = new Set();
  let p2 = { library: Array.from({ length: 6 }, (_, i) => ({ id: `p${i}` })), issues: [], skip: [] };
  for (let night = 0; night < 3; night++) {
    const list = draw(p2, 2, () => 0.3);
    for (const e of list) seen.add(e.id);
    p2 = update(p2, null, { papers: list.map((e) => ({ id: e.id, status: 'ok' })) }, `2026-12-0${night + 1}`).pool;
  }
  assert.equal(seen.size, 6, 'three nights draw all six papers once');
});

test('a night builds a new pool only when the branch was read and has none', () => {
  const os = require('os');
  const { loadPool } = require('../dashboard/pool.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pool-'));
  const sets = () => [{ papers: [{ id: 'a', field: 'maths' }], results: { papers: [{ id: 'a', status: 'ok' }] } }];
  const existing = { library: [{ id: 'x' }, { id: 'y' }], issues: [{ id: 'z' }], skip: [] };
  fs.writeFileSync(path.join(dir, 'pool.json'), JSON.stringify(existing));
  // The fetch failed: no state written. The populated pool is not replaced.
  assert.throws(() => loadPool(dir, sets, 'D'), /not read/);
  fs.writeFileSync(path.join(dir, 'branch'), 'fetched\n');
  assert.deepEqual(loadPool(dir, sets, 'D').pool, existing, 'a read pool is used as it is');
  fs.writeFileSync(path.join(dir, 'pool.json'), '{"library": [');
  assert.throws(() => loadPool(dir, sets, 'D'), /not valid JSON/, 'a pool that does not parse stops the night');
  fs.writeFileSync(path.join(dir, 'pool.json'), '{}');
  assert.throws(() => loadPool(dir, sets, 'D'), /no library/);
  fs.rmSync(path.join(dir, 'pool.json'));
  const fresh = loadPool(dir, sets, 'D');
  assert.ok(fresh.seeded, 'the branch was read and has no pool.json: first night');
  assert.deepEqual(fresh.pool.library.map((e) => e.id), ['a']);
  fs.writeFileSync(path.join(dir, 'branch'), 'absent\n');
  assert.ok(loadPool(dir, sets, 'D').seeded, 'no branch yet: first night');
  fs.rmSync(dir, { recursive: true });
  const flow = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'render-dashboard.yml'), 'utf8');
  assert.ok(!flow.includes('if git fetch'), 'a failed fetch is not taken for a missing branch');
  assert.match(flow, /ls-remote --exit-code --heads origin render-dashboard/);
});

test('a source that could not be downloaded is not judged: no regression, no drop in the clean rate', () => {
  const report = require('../dashboard/report.js');
  const { drawPrev } = require('../dashboard/pool.js');
  const r = report.build([{ id: 'a', unavailable: true }, { id: 'b', kind: 'tex', blocks: 2, ms: 500 }], [{ id: 'a' }, { id: 'b' }], drawPrev([{ id: 'a' }, { id: 'b' }]), { set: 'library' });
  assert.equal(r.papers[0].status, 'nosource');
  assert.ok(r.papers[0].unavailable);
  assert.equal(r.summary.clean, 1);
  assert.equal(r.summary.unavailable, 1);
  assert.deepEqual(r.changes, []);
});

test('arXiv failing while new papers are looked for does not stop the night', async () => {
  const { pickNew } = require('../dashboard/pool.js');
  let calls = 0;
  const got = await pickNew(2, new Set(), {
    sets: { 1: { categories: { maths: ['math.AG'] } } }, rng: () => 0.4, now: '2026-12-30T00:00:00Z',
    candidates: async () => { calls++; if (calls % 2) throw new Error('fetch failed'); return [{ id: `n${calls}`, title: 'T' }]; },
    fetchSource: async () => ({ kind: 'tex' }),
  });
  assert.equal(got.length, 2, 'failed searches are skipped');
  const none = await pickNew(5, new Set(), {
    sets: { 1: { categories: { maths: ['math.AG'] } } }, now: '2026-12-30T00:00:00Z',
    candidates: async () => { throw new Error('offline'); }, fetchSource: async () => ({ kind: 'tex' }),
  });
  assert.deepEqual(none, [], 'arXiv down: no new papers, and the search gives up');
  let fetches = 0;
  const nulls = await pickNew(25, new Set(), {
    sets: { 1: { categories: { maths: ['math.AG'] } } }, now: '2026-12-30T00:00:00Z',
    candidates: async () => [{ id: `c${Math.random()}`, title: 'T' }], fetchSource: async () => { fetches++; return null; },
  });
  assert.deepEqual(nulls, []);
  assert.equal(fetches, 10, 'sources that never come count as failures: 10 in a row end the search');
  let pdfs = 0;
  const some = await pickNew(3, new Set(), {
    sets: { 1: { categories: { maths: ['math.AG'] } } }, now: '2026-12-30T00:00:00Z',
    candidates: async () => [{ id: `c${Math.random()}`, title: 'T' }], fetchSource: async () => (++pdfs <= 10 ? { kind: 'pdf' } : { kind: 'tex' }),
  });
  assert.equal(some.length, 2, 'ten PDF-only papers in a row are answers, not failures: the search goes on');
  let t = 0;
  const slow = await pickNew(50, new Set(), {
    sets: { 1: { categories: { maths: ['math.AG'] } } }, now: '2026-12-30T00:00:00Z', budgetMs: 1000, clock: () => (t += 100),
    candidates: async () => [], fetchSource: async () => ({ kind: 'tex' }),
  });
  assert.deepEqual(slow, []);
  assert.ok(t <= 1300, 'the search stops when its time is up');
});

test('arXiv\'s API failing for good throws in strict mode instead of looking like an empty month', async () => {
  const { candidates } = require('../dashboard/pick-corpus.js');
  const real = global.fetch;
  const realTimeout = global.setTimeout;
  global.fetch = async () => ({ ok: false, status: 503, text: async () => '' });
  global.setTimeout = (f) => realTimeout(f, 0);
  try {
    await assert.rejects(candidates('math.AG', 2020, '01', 10, { strict: true }), /kept failing/);
    assert.deepEqual(await candidates('math.AG', 2020, '01', 10), []);
  } finally {
    global.fetch = real;
    global.setTimeout = realTimeout;
  }
});

test('a library paper that moved to the issues set is compared with its library result', () => {
  const { withLibraryBaselines } = require('../dashboard/pool.js');
  const pool = { library: [], issues: [{ id: 'a' }, { id: 'm', from: 'library' }] };
  const issuesPrev = { papers: [{ id: 'a', status: 'issues' }], history: [{ date: 'h' }] };
  const libPrev = { papers: [{ id: 'm', status: 'issues' }, { id: 'ok', status: 'ok' }], history: [{ date: 'lib' }] };
  const out = withLibraryBaselines(issuesPrev, pool, libPrev);
  assert.deepEqual(out.papers.map((p) => p.id), ['a', 'm']);
  assert.deepEqual(out.history, [{ date: 'h' }], 'the issues set keeps its own history');
  const report = require('../dashboard/report.js');
  const r = report.build([{ id: 'm', kind: 'tex', blocks: 1, ms: 1 }], [{ id: 'm' }], out, { set: 'issues' });
  assert.equal(r.changes[0].change, 'better');
});

test('issues, then not downloaded, then OK still shows as better', () => {
  const report = require('../dashboard/report.js');
  const bad = { id: 'a', kind: 'tex', blocks: 1, ms: 1, mathErrors: ['KaTeX parse error: Undefined control sequence: \\foo'] };
  const n1 = report.build([bad], [{ id: 'a' }], null, {});
  const n2 = report.build([{ id: 'a', unavailable: true }], [{ id: 'a' }], n1, {});
  assert.deepEqual(n2.changes, [], 'not judged tonight');
  assert.equal(n2.papers[0].last.status, 'issues', 'the last judged result is kept');
  const n3 = report.build([{ id: 'a', unavailable: true }], [{ id: 'a' }], n2, {});
  assert.equal(n3.papers[0].last.status, 'issues', 'and kept over several missed nights');
  const n4 = report.build([{ id: 'a', kind: 'tex', blocks: 1, ms: 1 }], [{ id: 'a' }], n3, {});
  assert.equal(n4.changes[0].change, 'better');
  assert.equal(n4.changes[0].from, 'issues');
});
