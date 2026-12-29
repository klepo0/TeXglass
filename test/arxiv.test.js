'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('zlib');
const A = require('../src/arxiv.js');

/** A minimal ustar archive from { path: string }. */
function tar(files) {
  const blocks = [];
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text);
    const h = Buffer.alloc(512);
    h.write(name, 0);
    h.write('0000644\0', 100);
    h.write(data.length.toString(8).padStart(11, '0') + '\0', 124);
    h.write('0', 156);
    h.write('ustar\0' + '00', 257);
    blocks.push(h, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return Buffer.concat(blocks);
}

test('parseId accepts links, prefixes and old-style ids', () => {
  assert.equal(A.parseId('https://arxiv.org/abs/2301.00001'), '2301.00001');
  assert.equal(A.parseId('https://arxiv.org/pdf/2106.09685v2'), '2106.09685v2');
  assert.equal(A.parseId('https://arxiv.org/pdf/2106.09685v2.pdf'), '2106.09685v2');
  assert.equal(A.parseId('arXiv:1706.03762'), '1706.03762');
  assert.equal(A.parseId('2401.12345'), '2401.12345');
  assert.equal(A.parseId('https://arxiv.org/abs/math/0211159v1'), 'math/0211159v1');
  assert.equal(A.parseId('hep-th/9711200'), 'hep-th/9711200');
  assert.equal(A.parseId('https://arxiv.org/abs/math.AG/0601001'), 'math.AG/0601001');
  assert.equal(A.parseId('https://example.com/hello'), null);
  assert.equal(A.parseId(''), null);
});

test('a LaTeX 2.09 paper (\\documentstyle) is the main file over a standalone figure, and its class commands render', () => {
  const katex = require('katex');
  const TeXglass = require('../src/texglass.js');
  const enc = (t) => new TextEncoder().encode(t);
  const raw = {
    'paper.tex': enc('\\documentstyle[prl,aps]{revtex}\n\\begin{document}\nA field $\\bbox{v}$ with $\\case{1}{2}$ and $x\\alt 3$.\n\\end{document}\n'),
    'figures/labels.tex': enc('\\documentclass{article}\n\\begin{document}\n$a$\n\\end{document}\n'),
  };
  const texFiles = { 'paper.tex': new TextDecoder().decode(raw['paper.tex']), 'figures/labels.tex': new TextDecoder().decode(raw['figures/labels.tex']) };
  assert.equal(A.pickMain(texFiles), 'paper.tex');
  const paper = A.fromFiles(raw);
  assert.equal(paper.main, 'paper.tex');
  const html = TeXglass.render(paper.source, {
    renderMath: (tex, displayMode, macros) => katex.renderToString(tex, { displayMode, macros, throwOnError: true, strict: 'ignore' }),
  }).html;
  assert.doesNotMatch(html, /math-error|katex-error|color:#cc0000/);
  assert.match(html, /≲/);
});

test('the main file named in arXiv\'s 00README.json wins over a class\'s sample file', () => {
  const enc = (t) => new TextEncoder().encode(t);
  const raw = {
    'sample.tex': enc('\\documentclass{book}\\begin{document}' + 'A long sample of the class. '.repeat(200) + '\\end{document}'),
    'mine.tex': enc('\\documentclass{article}\\begin{document}Short\\end{document}'),
    '00README.json': enc(JSON.stringify({ sources: [{ usage: 'toplevel', filename: 'mine.tex' }, { usage: 'ignore', filename: 'sample.tex' }] })),
  };
  assert.equal(A.fromFiles(raw).main, 'mine.tex');
  // without it, or when it names no .tex in the archive, pickMain chooses
  delete raw['00README.json'];
  assert.equal(A.fromFiles(raw).main, 'sample.tex');
  raw['00README.json'] = enc('{"sources":[{"usage":"toplevel","filename":"gone.tex"}]}');
  assert.equal(A.fromFiles(raw).main, 'sample.tex');
});

test('untar reads UTF-8 file names, so \\include{résultats} finds its file', () => {
  const files = A.untar(new Uint8Array(tar({ 'main.tex': '\\include{résultats}', 'résultats.tex': 'R' })));
  assert.deepEqual(Object.keys(files).sort(), ['main.tex', 'résultats.tex']);
});

test('untar stops at the end of the bytes when a long-name record claims more than is there', () => {
  const b = new Uint8Array(1024);
  b.set(new TextEncoder().encode('././@LongLink'));
  b.set(new TextEncoder().encode('77777777777'), 124); // ~8 GB declared
  b[156] = 'L'.charCodeAt(0);
  b.fill(65, 512); // no NUL in what is there
  const t = Date.now();
  assert.deepStrictEqual(Object.keys(A.untar(b)), []);
  assert.ok(Date.now() - t < 1000);
});

test('untar, pickMain and flatten build one document', () => {
  const files = A.untar(new Uint8Array(tar({
    'macros.tex': '\\newcommand{\\R}{\\mathbb{R}}',
    'paper.tex': '\\documentclass{article}\n\\input{macros}\n\\begin{document}\n\\include{sections/intro}\n% \\input{missing}\n\\bibliography{refs}\n\\end{document}',
    'sections/intro.tex': '\\section{Intro}\nSee \\input sections/detail.tex',
    'sections/detail.tex': 'DETAIL',
    'paper.bbl': '\\begin{thebibliography}{1}\\bibitem{a} A.\\end{thebibliography}',
  })));
  assert.deepEqual(Object.keys(files).sort(), ['macros.tex', 'paper.bbl', 'paper.tex', 'sections/detail.tex', 'sections/intro.tex']);
  const text = {};
  for (const [k, v] of Object.entries(files)) text[k] = new TextDecoder().decode(v);
  const tex = Object.fromEntries(Object.entries(text).filter(([k]) => k.endsWith('.tex')));
  assert.equal(A.pickMain(tex), 'paper.tex');
  const out = A.flatten('paper.tex', text);
  assert.match(out, /\\newcommand\{\\R\}/);
  assert.match(out, /\\section\{Intro\}\nSee DETAIL/);
  assert.match(out, /% \\input\{missing\}/);
  assert.match(out, /\\begin\{thebibliography\}/);
  assert.doesNotMatch(out, /\\bibliography\{refs\}/);
});

test('importPaper handles a tarball, a single gzipped file and PDF-only papers', async () => {
  const respond = (body, type) => async () => new Response(body, { status: 200, headers: { 'content-type': type || 'application/gzip' } });
  const tarball = zlib.gzipSync(tar({ 'a.tex': '\\documentclass{article}\\begin{document}\\includegraphics{fig}\\end{document}', 'fig.png': 'PNG' }));
  const p = await A.importPaper('arXiv:2301.00001', { fetch: respond(tarball) });
  assert.equal(p.id, '2301.00001');
  assert.equal(p.main, 'a.tex');
  assert.deepEqual(Object.keys(p.images), ['fig.png']);
  const resolve = A.imageResolver({ 'fig.png': 'blob:fig' }, p.source);
  assert.equal(resolve('fig'), 'blob:fig');
  assert.equal(resolve('./fig.pdf'), 'blob:fig');

  const single = await A.importPaper('math/0211159', { fetch: respond(zlib.gzipSync('\\documentclass{amsart}\\begin{document}Hi\\end{document}')) });
  assert.match(single.source, /Hi/);
  assert.equal(single.name, 'arXiv-math-0211159.tex');

  await assert.rejects(A.importPaper('2301.00002', { fetch: respond('%PDF-1.4', 'application/pdf') }), /only a PDF/);
  // a 1990s submission that holds only the PostScript dvips made: no TeX to show
  await assert.rejects(A.importPaper('math/9501001', { fetch: respond(zlib.gzipSync('%!PS-Adobe-2.0\n%%Creator: dvips\n/TeXDict 250 dict def\n')) }), /only a PostScript file/);
  await assert.rejects(A.importPaper('nonsense'), /does not look like/);
});

test('imageResolver follows \\graphicspath', () => {
  const r = A.imageResolver({ 'figs/plot.jpg': 'blob:p' }, '\\graphicspath{{figs/}{other/}}');
  assert.equal(r('plot'), 'blob:p');
  assert.equal(r('nothing'), null);
  // folders parted by commas, written with ./
  const c = A.imageResolver({ 'pics/a.pdf': 'blob:a', 'more/b.pdf': 'blob:b' }, '\\graphicspath{{./pics/},{./more/}}');
  assert.equal(c('a.pdf'), 'blob:a');
  assert.equal(c('b.pdf'), 'blob:b');
});

test('flatten honours \\includeonly, keeps only a subfile\'s body and reports where files start', () => {
  const files = {
    'm.tex': '\\documentclass{book}\n\\includeonly{b}\n\\begin{document}\n\\include{a}\n\\include{b}\n\\subfile{s}\n\\end{document}',
    'a.tex': 'AAA',
    'b.tex': 'BBB',
    's.tex': '\\documentclass[m]{subfiles}\n\\begin{document}\nSSS\n\\end{document}',
  };
  const starts = {};
  const out = A.flatten('m.tex', files, { starts });
  assert.doesNotMatch(out, /AAA/);
  assert.match(out, /BBB/);
  assert.match(out, /\nSSS\n/);
  assert.doesNotMatch(out, /subfiles|\u0000/);
  assert.equal(out.slice(starts['b.tex'], starts['b.tex'] + 3), 'BBB');
  assert.ok(!('a.tex' in starts));
});

// --- search -------------------------------------------------------------------

const openAlexPage = {
  meta: { count: 2 },
  results: [
    {
      id: 'https://openalex.org/W1',
      display_name: 'Rough paths and $\\alpha$-signatures',
      publication_year: 2023,
      authorships: [{ author: { display_name: 'Ada Lovelace' } }, { author: { display_name: 'Alan Turing' } }],
      abstract_inverted_index: { We: [0], study: [1], paths: [3], rough: [2] },
      locations: [{ landing_page_url: 'https://doi.org/10.1/x' }, { landing_page_url: 'https://arxiv.org/abs/2301.00001v2', pdf_url: 'https://arxiv.org/pdf/2301.00001v2' }],
      ids: { doi: 'https://doi.org/10.1/x' },
    },
    {
      id: 'https://openalex.org/W2',
      display_name: 'An old one',
      publication_year: 2002,
      authorships: [],
      locations: [],
      ids: { doi: 'https://doi.org/10.48550/arXiv.math/0211159' },
    },
    { id: 'https://openalex.org/W3', display_name: 'No arXiv link', locations: [{ landing_page_url: 'https://example.com' }] },
  ],
};

function fakeFetch(routes) {
  const calls = [];
  const f = async (url) => {
    calls.push(url);
    for (const [prefix, answer] of routes) {
      if (url.startsWith(prefix)) {
        if (answer instanceof Error) throw answer;
        return { ok: answer.status ? answer.status < 400 : true, status: answer.status || 200, json: async () => answer.body };
      }
    }
    throw new TypeError('Failed to fetch');
  };
  f.calls = calls;
  return f;
}

test('abstractFromIndex rebuilds the text in order', () => {
  assert.equal(A.abstractFromIndex({ b: [1], a: [0, 2] }), 'a b a');
  assert.equal(A.abstractFromIndex(null), '');
});

test('search asks DataCite first for arXiv DOIs', async () => {
  const f = fakeFetch([['https://api.datacite.org/', { body: { meta: { total: 30 }, data: [
    { id: '10.48550/arxiv.2301.00001', attributes: {
      doi: '10.48550/arxiv.2301.00001',
      identifiers: [{ identifier: '2301.00001', identifierType: 'arXiv' }],
      titles: [{ title: 'Rough paths' }],
      creators: [{ name: 'Lyons, Terry', givenName: 'Terry', familyName: 'Lyons' }, { name: 'Gubinelli, Massimiliano' }, { name: ':' }, { name: 'NVIDIA' }, { name: '山田太郎' }],
      publicationYear: 2023,
      descriptions: [{ description: 'Other', descriptionType: 'Other' }, { description: 'We  study\n paths.', descriptionType: 'Abstract' }],
    } },
    { id: '10.48550/arxiv.math/0211159', attributes: { doi: '10.48550/arxiv.math/0211159', titles: [{ title: 'Old' }] } },
    { id: '10.1/other', attributes: { doi: '10.1/other', titles: [{ title: 'Not arXiv' }] } },
  ] } }]]);
  const res = await A.search('rough paths', { fetch: f });
  assert.equal(res.source, 'datacite');
  assert.equal(f.calls.length, 1);
  assert.match(f.calls[0], /client-id=arxiv\.content/);
  assert.match(f.calls[0], /sort=relevance/);
  assert.deepEqual(res.results.map((r) => r.id), ['2301.00001', 'math/0211159']);
  assert.deepEqual(res.results[0].authors, ['Terry Lyons', 'Massimiliano Gubinelli', 'NVIDIA', '山田太郎']);
  assert.equal(res.results[0].abstract, 'We study paths.');
  assert.equal(res.results[0].year, 2023);
  assert.equal(res.more, false);
});

test('search falls back to OpenAlex when DataCite fails, and keeps papers with an arXiv id', async () => {
  const f = fakeFetch([['https://api.datacite.org/', { status: 503, body: {} }], ['https://api.openalex.org/', { body: openAlexPage }]]);
  const res = await A.search('rough paths', { fetch: f });
  assert.equal(res.source, 'openalex');
  assert.equal(res.total, 2);
  assert.equal(res.more, false);
  assert.deepEqual(res.results.map((r) => r.id), ['2301.00001', 'math/0211159']);
  assert.equal(res.results[0].abstract, 'We study rough paths');
  assert.deepEqual(res.results[0].authors, ['Ada Lovelace', 'Alan Turing']);
  assert.equal(res.results[0].year, 2023);
  assert.match(f.calls[1], /search=rough%20paths/);
  assert.match(f.calls[1], /filter=locations\.source\.id:S4306400194/);
  assert.match(f.calls[1], /page=1/);
});

test('search falls back to Semantic Scholar when OpenAlex refuses', async () => {
  const f = fakeFetch([
    ['https://api.openalex.org/', { status: 429, body: {} }],
    ['https://api.semanticscholar.org/', { body: { total: 60, data: [
      { title: 'With arXiv', year: 2020, authors: [{ name: 'E. Noether' }], abstract: 'Hi', externalIds: { ArXiv: '2001.01234' } },
      { title: 'Without', externalIds: { DOI: '10.1/y' } },
    ] } }],
  ]);
  const res = await A.search('noether', { fetch: f, page: 2 });
  assert.equal(res.source, 'semanticscholar');
  assert.deepEqual(res.results.map((r) => r.id), ['2001.01234']);
  assert.match(f.calls[2], /offset=25/);
});

test('a source that finds nothing passes to the next, and an empty answer is kept if all are empty', async () => {
  const empty = fakeFetch([['https://api.datacite.org/', { body: { meta: { total: 0 }, data: [] } }], ['https://api.openalex.org/', { body: openAlexPage }]]);
  assert.equal((await A.search('x', { fetch: empty })).source, 'openalex');
  const none = fakeFetch([['https://api.datacite.org/', { body: { meta: { total: 0 }, data: [] } }]]);
  const res = await A.search('x', { fetch: none });
  assert.equal(res.source, 'datacite');
  assert.deepEqual(res.results, []);
});

test('search reports the last error when every source fails, and skips empty queries', async () => {
  await assert.rejects(A.search('x', { fetch: fakeFetch([]) }), /Failed to fetch/);
  const f = fakeFetch([]);
  assert.deepEqual((await A.search('   ', { fetch: f })).results, []);
  assert.equal(f.calls.length, 0);
});

test('search says there is more when a full page came back', async () => {
  const results = Array.from({ length: 25 }, (_, i) => ({
    display_name: 'P' + i, locations: [{ landing_page_url: `https://arxiv.org/abs/2301.${String(10000 + i)}` }],
  }));
  const res = await A.search('p', { source: 'openalex', fetch: fakeFetch([['https://api.openalex.org/', { body: { meta: { count: 80 }, results } }]]) });
  assert.equal(res.results.length, 25);
  assert.equal(res.more, true);
});

test('flatten puts the authors\' own .sty files where they are loaded, but not packages TeXglass knows', () => {
  const files = {
    'p.tex': '\\documentclass{article}\n\\usepackage{amsmath,mymacros}\n\\usepackage{mhequ}\n\\begin{document}x\\end{document}',
    'mymacros.sty': '\\ProvidesPackage{mymacros}\n\\newcommand{\\R}{\\mathbb{R}} % reals',
    'mhequ.sty': '\\def\\tag{oops}',
  };
  const out = A.flatten('p.tex', files);
  assert.match(out, /\\usepackage\{amsmath\}\n\\makeatletter\n\\ProvidesPackage\{mymacros\}\n\\newcommand\{\\R\}\{\\mathbb\{R\}\}/);
  assert.match(out, /\\usepackage\{mhequ\}/);
  assert.doesNotMatch(out, /oops/);
});

test('flatten leaves out an author\'s own copy of a standard package', () => {
  const files = {
    'p.tex': '\\documentclass{article}\n\\usepackage{footmisc,enumitem,diagrams}\n\\begin{document}x\\end{document}',
    'footmisc.sty': '\\def\\footnoterule{low-level}',
    'enumitem.sty': '\\def\\enit@x{low-level}',
    'diagrams.sty': '\\def\\rTo{low-level}',
  };
  const out = A.flatten('p.tex', files);
  assert.doesNotMatch(out, /low-level/);
  assert.match(out, /\\usepackage\{footmisc,enumitem,diagrams\}/);
});

test('flatten leaves out a copy of the epsf, psfig and epsfig packages, not a file of the paper\'s own of that name', () => {
  const packages = {
    'epsf.tex': '% epsf.tex\n\\newdimen\\epsfxsize\n\\def\\epsfbox#1{low-level}\n\\let\\epsffile=\\epsfbox',
    'psfig.sty': '\\def\\psfigurepath#1{\\edef\\figurepath{#1}}\n\\def\\psfig#1{low-level}',
    'epsfig.sty': '\\input psfig.sty\n\\def\\epsfig#1{\\psfig{#1}low-level}',
  };
  for (const loader of [String.raw`\input epsf`, String.raw`\input{epsf.tex}`, String.raw`\input psfig.sty`, String.raw`\usepackage{epsfig}`]) {
    const out = A.flatten('p.tex', Object.assign({
      'p.tex': `\\documentclass{article}\n${loader}\n\\begin{document}\\epsfbox{f.eps}\\end{document}`,
    }, packages));
    assert.doesNotMatch(out, /low-level/, loader);
    assert.ok(out.includes(loader), loader);
  }
  // the paper's own epsf.tex (a chapter, or its macros) is put in as any other file
  const own = A.flatten('p.tex', {
    'p.tex': '\\documentclass{article}\n\\begin{document}\n\\input{epsf}\n\\end{document}',
    'epsf.tex': '\\textbf{Chapter EPSF: independent text}',
  });
  assert.match(own, /Chapter EPSF: independent text/);
  const mine = A.flatten('p.tex', {
    'p.tex': '\\documentclass{article}\n\\usepackage{epsfig}\n\\begin{document}x\\end{document}',
    'epsfig.sty': '\\newcommand{\\R}{\\mathbb{R}}',
  });
  assert.match(mine, /\\newcommand\{\\R\}/);
});

test('flatten preserves diagrams.tex package loaders in the preamble', () => {
  const TeXglass = require('../src/texglass.js');
  const katex = require('katex');
  for (const loader of [String.raw`\input diagrams`, String.raw`\input{diagrams.tex}`, String.raw`\input ./diagrams.tex`]) {
    const out = A.flatten('paper.tex', {
      'paper.tex': '\\documentclass{article}\n\\input{preamble}\n\\begin{document}$A\\rTo^f B$\\end{document}',
      'preamble.tex': loader,
      'diagrams.tex': '\\def\\newarrow#1{}\\def\\diagramstyle[#1]{}\\def\\rTo{low-level}',
    });
    assert.ok(out.includes(loader));
    assert.doesNotMatch(out, /low-level/);
    const { html } = TeXglass.render(out, {
      renderMath: (tex, displayMode, macros) => katex.renderToString(tex, { displayMode, macros, throwOnError: true }),
    });
    assert.match(html, /<mo[^>]*>→<\/mo>/);
  }
});

test('flatten inlines an author\'s own diagrams.tex in the preamble', () => {
  const out = A.flatten('paper.tex', {
    'paper.tex': '\\documentclass{article}\n\\input{diagrams}\n\\begin{document}$\\cat$\\end{document}',
    'diagrams.tex': '\\newcommand{\\cat}{\\mathcal{C}}',
  });
  assert.match(out, /\\newcommand\{\\cat\}\{\\mathcal\{C\}\}/);
  // Defining one arrow of its own, or naming the package's author, does not make it the package.
  const own = A.flatten('paper.tex', {
    'paper.tex': '\\documentclass{article}\n\\input{diagrams}\n\\begin{document}$\\Cat$\\end{document}',
    'diagrams.tex': '% arrows in the style of Paul Taylor\n\\def\\rTo{\\longrightarrow}\n\\newcommand{\\Cat}{\\mathcal{C}}',
  });
  assert.match(own, /\\newcommand\{\\Cat\}/);
  // Nor does a commented-out package definition, or wrapping tikzcd as \diagram … \enddiagram.
  for (const body of [
    '% \\def\\newarrow and \\def\\diagramstyle come from the package\n\\newcommand{\\Cat}{\\mathcal{C}}',
    '\\def\\diagram{\\begin{tikzcd}}\\def\\enddiagram{\\end{tikzcd}}\n\\newcommand{\\Cat}{\\mathcal{C}}',
  ]) {
    const kept = A.flatten('paper.tex', {
      'paper.tex': '\\documentclass{article}\n\\input{diagrams}\n\\begin{document}$\\Cat$\\end{document}',
      'diagrams.tex': body,
    });
    assert.match(kept, /\\newcommand\{\\Cat\}/);
  }
});

test('flatten still inserts a paper section named diagrams.tex', () => {
  const out = A.flatten('paper.tex', {
    'paper.tex': '\\documentclass{article}\n\\begin{document}\\input{section}\\end{document}',
    'section.tex': '\\input{diagrams}',
    'diagrams.tex': '\\section{Our diagrams} A diagram goes here.',
  });
  assert.match(out, /\\section\{Our diagrams\} A diagram goes here\./);
});

test('an amsrefs .bbl (no .bib in the source) takes the place of \\bibliography', () => {
  const files = {
    'p.tex': '\\documentclass{amsart}\n\\usepackage[alphabetic]{amsrefs}\n\\begin{document}\nSee \\cite{w}.\n\\bibliography{refs}\n\\end{document}',
    'p.bbl': '% \\bib, bibdiv, biblist are defined by the amsrefs package.\n\\begin{bibdiv}\n\\begin{biblist}\n\\bib{w}{article}{\n  author={Writer, Ada},\n  title={{On imaginary paths}},\n  date={2020},\n}\n\\end{biblist}\n\\end{bibdiv}\n',
  };
  const out = A.flatten('p.tex', files);
  assert.match(out, /\\begin\{bibdiv\}[\s\S]*On imaginary paths[\s\S]*\\end\{bibdiv\}\s*\\end\{document\}/);
  assert.doesNotMatch(out, /\\bibliography\{refs\}/);
  const html = require('../src/texglass.js').render(out, { renderMath: (t) => t }).html;
  assert.match(html, /class="bibliography"/);
  assert.match(html, /<a href="#bib-[^"]+">Wri20<\/a>/);
});

test('imageResolver uses a unique case-insensitive match only after exact matches', () => {
  const resolve = A.imageResolver({
    'Upjk.png': 'blob:figure', 'a/FIG.PNG': 'blob:case', 'b/fig.png': 'blob:exact',
    'c/Plot.png': 'blob:first', 'c/plot.PNG': 'blob:second', 'legacy.epsf': 'blob:eps',
  }, String.raw`\graphicspath{{a/}{b/}{c/}}`);
  assert.equal(resolve('UPjk.png'), 'blob:figure');
  assert.equal(resolve('fig.png'), 'blob:exact');
  assert.equal(resolve('PLOT.PNG'), null);
  assert.equal(resolve('legacy'), 'blob:eps');
  assert.equal(resolve('"legacy.epsf"'), 'blob:eps');
  assert.equal(resolve("legacy'.epsf"), 'blob:eps');
});

test('author and year filters are sent before pagination, with the requested sort', async () => {
  const f = fakeFetch([['https://api.datacite.org/', { body: { meta: { total: 0 }, data: [] } }]]);
  await A.search('Riemann hypothesis', { author: 'Terence Tao', fromYear: '2015', toYear: '2025', sort: 'title', page: 2, fetch: f });
  const url = new URL(f.calls[0]);
  assert.equal(f.calls.length, 1);
  assert.equal(url.searchParams.get('query'),
    '(Riemann hypothesis) AND creators.name:("Terence Tao" OR "Tao, Terence") AND publicationYear:[2015 TO 2025]');
  assert.equal(url.searchParams.get('sort'), 'title');
  assert.equal(url.searchParams.get('page[number]'), '2');
});

test('author-only search works in surname-first order; filtered requests do not silently broaden', async () => {
  const f = fakeFetch([['https://api.datacite.org/', { status: 503, body: {} }], ['https://api.openalex.org/', { body: openAlexPage }]]);
  await assert.rejects(A.search('', { author: 'Noether, Emmy', toYear: 2020, sort: 'indexed', fetch: f }), /DataCite/);
  assert.equal(f.calls.length, 1);
  const url = new URL(f.calls[0]);
  assert.equal(url.searchParams.get('query'), 'creators.name:("Noether, Emmy" OR "Emmy Noether") AND publicationYear:[* TO 2020]');
  assert.equal(url.searchParams.get('sort'), '-created');
});

test('Open shortcuts accept multiword authors, single years and ranges after the topic', () => {
  assert.deepEqual(A.parseSearchShortcuts('Riemann hypothesis a= Terence Tao y=2025-2026'),
    { query: 'Riemann hypothesis', filters: { author: 'Terence Tao', fromYear: '2025', toYear: '2026' } });
  assert.deepEqual(A.parseSearchShortcuts('y=2025 a=“Noether, Emmy”'),
    { query: '', filters: { fromYear: '2025', toYear: '2025', author: 'Noether, Emmy' } });
  assert.deepEqual(A.parseSearchShortcuts('a=Terence Tao'), { query: '', filters: { author: 'Terence Tao' } });
  assert.deepEqual(A.parseSearchShortcuts('y=2025 – 2026'), { query: '', filters: { fromYear: '2025', toYear: '2026' } });
  assert.deepEqual(A.parseSearchShortcuts('"solutions with y=2025" a="A. Example"'),
    { query: '"solutions with y=2025"', filters: { author: 'A. Example' } });
  assert.deepEqual(A.parseSearchShortcuts('a = b'), { query: 'a = b', filters: {} });
  for (const value of ['a=', 'a=""', 'a="unclosed', 'a=Author a=Another', 'y=25', 'y=2025-', 'y=2026-2025', 'y=2025 y=2026']) {
    assert.ok(A.parseSearchShortcuts(value).error, value);
  }
});

test('year-only search queries DataCite with no synthetic topic', async () => {
  const f = fakeFetch([['https://api.datacite.org/', { body: { data: [], meta: { total: 0 } } }]]);
  await A.search('', { fromYear: 2025, toYear: 2026, fetch: f });
  assert.equal(f.calls.length, 1);
  assert.equal(new URL(f.calls[0]).searchParams.get('query'), 'publicationYear:[2025 TO 2026]');
});

test('arXiv resolves author-supplied epstopdf fallbacks after ordinary figure matches', () => {
  const r = A.imageResolver({
    'graphics/Fig4-eps-converted-to.pdf': 'blob:pdf',
    'graphics/Fig5-eps-converted-to.pdf': 'blob:converted',
    'graphics/Fig5.PNG': 'blob:png',
    'other/Fig6-eps-converted-to.pdf': 'blob:other',
  }, String.raw`\graphicspath{{graphics/}}`);
  assert.equal(r('graphics/Fig4.eps'), 'blob:pdf');
  assert.equal(r('fig4'), 'blob:pdf');
  assert.equal(r('Fig5.eps'), 'blob:png');
  assert.equal(r('Fig4.jpg'), null);
  assert.equal(r('Fig6.eps'), null);
});

test('flatten finds an author\'s package whose file name differs only in case', () => {
  const files = {
    'p.tex': '\\documentclass{article}\n\\usepackage{MyStyle}\n\\begin{document}$\\C$\\end{document}',
    'mystyle.sty': '\\newcommand{\\C}{\\mathbb{C}}',
  };
  assert.match(A.flatten('p.tex', files), /\\newcommand\{\\C\}\{\\mathbb\{C\}\}/);
});

test('imageResolver ignores a \\graphicspath in a comment', () => {
  const r = A.imageResolver({ 'fig/plot.png': 'blob:p' }, '%\\graphicspath{{./Code/}}\n\\graphicspath{{./fig/}}');
  assert.equal(r('plot.png'), 'blob:p');
});

test('flatten shows an Inkscape PDF+LaTeX figure as its picture', () => {
  const files = {
    'p.tex': '\\documentclass{article}\n\\begin{document}\n\\def\\svgwidth{4in}\\input{drawing.pdf_tex}\n\\input figs/other.pdf_tex\n\\end{document}',
    'drawing.pdf_tex': '\\begingroup\\makeatletter\\begin{picture}(1,1)\\put(0,0){\\includegraphics[width=\\unitlength]{drawing.pdf}}\\end{picture}\\endgroup',
  };
  const out = A.flatten('p.tex', files);
  assert.match(out, /\\includegraphics\{drawing\.pdf\}/);
  assert.match(out, /\\includegraphics\{figs\/other\.pdf\}/);
  assert.doesNotMatch(out, /begingroup/);
});

test('pgfplots tables read from the paper\'s data files are written into the source', () => {
  const { fromFiles } = require('../src/arxiv.js');
  const enc = (s) => new TextEncoder().encode(s);
  const paper = fromFiles({
    'paper/main.tex': enc(String.raw`\documentclass{article}\begin{document}
\begin{tikzpicture}\begin{axis}
\addplot table[x=k, y=err] {data/run.dat};
\addplot table {missing.dat};
% \addplot table {data/run.dat};
\end{axis}\end{tikzpicture}
\end{document}`),
    'paper/data/run.dat': enc('k err\n1 0.5\n\n2 0.25\n'),
  });
  assert.match(paper.source, /table\[x=k, y=err\] \{\nk err\n1 0\.5\n2 0\.25\n\}/);
  assert.match(paper.source, /table \{missing\.dat\}/);
  assert.match(paper.source, /% \\addplot table \{data\/run\.dat\};/);
});

test('data files written into the source keep each file\'s start right', () => {
  const { fromFiles } = require('../src/arxiv.js');
  const enc = (s) => new TextEncoder().encode(s);
  const paper = fromFiles({
    'main.tex': enc(String.raw`\documentclass{article}\begin{document}
\begin{tikzpicture}\begin{axis}\addplot table {run.dat};\end{axis}\end{tikzpicture}
\input{part}
\end{document}`),
    'part.tex': enc('PART TEXT here'),
    'run.dat': enc('x y\n1 2\n3 4\n'),
  });
  assert.match(paper.source, /\{\nx y\n1 2\n3 4\n\}/);
  assert.equal(paper.source.slice(paper.starts['part.tex'], paper.starts['part.tex'] + 9), 'PART TEXT');
});

test('flatten: a % in a \\url or \\href address starts no comment, so an \\input after it on the line is read', () => {
  const out = A.flatten('m.tex', { 'm.tex': 'See \\url{https://e.org/a%20b} \\input{ch}. % real \\input{ch}\nend', 'ch.tex': 'THE CHAPTER' });
  assert.equal(out, 'See \\url{https://e.org/a%20b} THE CHAPTER. % real \\input{ch}\nend');
});

test('flatten keeps a copy of tipa out and loads it by name, so its symbols are read natively', () => {
  const out = A.flatten('p.tex', {
    'p.tex': '\\documentclass{article}\n\\usepackage{amsmath,tipa}\n\\begin{document}\\textesh\\end{document}',
    'tipa.sty': '% tipa.sty\n\\ProvidesPackage{tipa}[1996/06/10]\n\\DeclareTextSymbolDefault\\textesh{T3}% low-level',
  });
  assert.doesNotMatch(out, /low-level|DeclareTextSymbolDefault/);
  assert.match(out, /\\usepackage\{amsmath,tipa\}/);
  // a tipa.sty that is the paper's own macros is put in
  const own = A.flatten('p.tex', {
    'p.tex': '\\documentclass{article}\n\\usepackage{tipa}\n\\begin{document}x\\end{document}',
    'tipa.sty': '% \\ProvidesPackage{tipa}\n\\newcommand{\\R}{\\mathbb{R}}',
  });
  assert.match(own, /\\newcommand\{\\R\}/);
  // so is one that calls itself tipa but is the paper's shortcuts, not the T3 symbols
  const local = A.flatten('p.tex', {
    'p.tex': '\\documentclass{article}\n\\usepackage{tipa}\n\\begin{document}The \\labphoneme{}.\\end{document}',
    'tipa.sty': '\\ProvidesPackage{tipa}[2026/01/01 Local phonetic shortcuts]\n\\newcommand{\\labphoneme}{LOCAL}',
  });
  assert.match(local, /\\newcommand\{\\labphoneme\}\{LOCAL\}/);
});
