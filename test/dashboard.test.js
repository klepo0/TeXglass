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
  for (const n of Object.keys(SETS)) assert.ok(page.includes(`data-set="${n}"`), `the page has a button for set ${n}`);
  const flow = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'render-dashboard.yml'), 'utf8');
  for (const n of Object.keys(SETS).filter((k) => k !== '1')) assert.ok(flow.includes(`--set ${n}`), `the workflow renders set ${n}`);
  assert.match(flow, /- name: Render set 1\n\s+id: run\n\s+if: \$\{\{ steps\.weekly\.outputs\.due == 'true' \}\}/, 'set 1 runs only when it is due (weekly)');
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

test('set 1 is due weekly: on Sunday or the first night after a missed Sunday', () => {
  const { weeklyDue } = require('../dashboard/report.js');
  // 2026-12-20 is a Sunday.
  assert.equal(weeklyDue('2026-12-13T19:00:00Z', '2026-12-20T18:30:00Z'), true, 'Sunday after last Sunday\'s run');
  assert.equal(weeklyDue('2026-12-20T18:30:00Z', '2026-12-21T18:00:00Z'), false, 'Monday after Sunday\'s run');
  assert.equal(weeklyDue('2026-12-13T19:00:00Z', '2026-12-21T18:00:00Z'), true, 'Monday after a missed Sunday');
  assert.equal(weeklyDue('2026-12-18T10:00:00Z', '2026-12-21T18:00:00Z'), true, 'Friday manual run, missed Sunday: Monday catches up');
  assert.equal(weeklyDue('2026-12-20T02:00:00Z', '2026-12-20T18:00:00Z'), false, 'already ran by hand this Sunday');
  assert.equal(weeklyDue('2026-12-15T10:00:00Z', '2026-12-19T18:00:00Z'), false, 'Saturday, ran since last Sunday');
  assert.equal(weeklyDue(undefined, '2026-12-19T18:00:00Z'), true, 'no results yet');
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
