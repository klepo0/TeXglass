'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const G = require('../src/github.js');

/** A fetch that serves { url: text | object } and 404s everything else. */
function fakeFetch(files) {
  const seen = [];
  const f = async (url) => {
    seen.push(url);
    const body = files[url];
    if (body === undefined) return { ok: false, status: 404 };
    return {
      ok: true,
      status: 200,
      text: async () => body,
      json: async () => body,
      blob: async () => new Blob([body]),
    };
  };
  f.seen = seen;
  return f;
}

const RAW = 'https://raw.githubusercontent.com/o/r';

test('authenticated browsing paginates, filters folders and reads project assets from one commit', async () => {
  const api = 'https://api.github.com';
  const base = api + '/repos/o/r';
  const repo = { full_name: 'o/r', private: true };
  const branch = { name: 'draft/review', commit: { sha: 'pinned-commit' } };
  const fixture = fakeFetch({
    [api + '/user/repos?sort=full_name&per_page=100&page=1']: Array.from({ length: 100 }, (_, i) => ({ full_name: 'o/repo-' + i })),
    [api + '/user/repos?sort=full_name&per_page=100&page=2']: [repo],
    [base + '/branches?per_page=100&page=1']: [branch],
    [base + '/git/commits/pinned-commit']: { tree: { sha: 'root-tree' } },
    [base + '/git/trees/root-tree']: { tree: [{ type: 'tree', path: 'drafts', sha: 'draft-tree' }] },
    [base + '/git/trees/draft-tree']: { tree: [{ type: 'blob', path: 'paper.tex' }, { type: 'blob', path: 'README.md' }] },
    [base + '/contents/drafts/paper.tex?ref=pinned-commit']: '\\documentclass{article}\\begin{document}\\input{chapter 1}\\includegraphics{figure.png}\\bibliography{refs}\\end{document}',
    [base + '/contents/drafts/chapter%201.tex?ref=pinned-commit']: 'An included chapter.',
    [base + '/contents/drafts/paper.bbl?ref=pinned-commit']: '\\begin{thebibliography}{9}\\bibitem{c}A bibliography entry.\\end{thebibliography}',
    [base + '/contents/drafts/figure.png?ref=pinned-commit']: 'a figure',
  });
  const signal = new AbortController().signal;
  const session = G.connect('github_pat_mock', { fetch: (url, options) => {
    assert.equal(new URL(url).origin, api);
    assert.equal(options.headers.Authorization, 'Bearer github_pat_mock');
    assert.equal(options.headers.Accept, url.includes('/contents/') ? 'application/vnd.github.raw+json' : 'application/vnd.github+json');
    assert.equal(options.cache, 'no-store');
    assert.equal(options.redirect, 'error');
    assert.equal(options.signal, signal);
    return fixture(url);
  } });
  const repos = await session.repositories(signal);
  assert.equal(repos.length, 101);
  assert.deepEqual(repos.at(-1), repo);
  const branches = await session.branches(repo, signal);
  const snapshot = await session.snapshot(repo, branches[0], signal);
  const root = await session.folder(repo, snapshot.tree, signal);
  const folder = await session.folder(repo, root.entries[0].sha, signal);
  assert.deepEqual(folder.entries.map((entry) => entry.path), ['paper.tex']);
  const file = await session.open(repo, snapshot, 'drafts/paper.tex', signal);
  assert.match(file.source, /An included chapter\./);
  assert.match(file.source, /A bibliography entry\./);
  assert.equal(await file.images['figure.png'].text(), 'a figure');
  assert.equal(file.ref, 'draft/review');
});

test('a connected token opens owner/repo, folder and file links of a private repository', async () => {
  const api = 'https://api.github.com';
  const base = api + '/repos/o/r';
  const repo = { full_name: 'o/r', private: true, default_branch: 'main' };
  const main = '\\documentclass{article}\\begin{document}Main text.\\end{document}';
  const files = {
    [base]: repo,
    [base + '/commits/main']: { sha: 'main-sha', commit: { tree: { sha: 'main-tree' } } },
    [base + '/commits/draft%2Freview']: { sha: 'review-sha', commit: { tree: { sha: 'review-tree' } } },
    [base + '/git/trees/main-tree?recursive=1']: { tree: [{ type: 'blob', path: 'notes/chapter.tex' }, { type: 'blob', path: 'notes/main.tex' }, { type: 'blob', path: 'README.md' }] },
    [base + '/contents/notes?ref=main-sha']: { type: 'dir', entries: [{ type: 'file', path: 'notes/main.tex' }] },
    [base + '/contents/notes/main.tex?ref=main-sha']: main,
    [base + '/contents/notes/chapter.tex?ref=main-sha']: 'A chapter.',
    [base + '/contents/notes/main.tex?ref=review-sha']: main.replace('Main', 'Review'),
  };
  const session = G.connect('github_pat_mock', { fetch: async (url, options) => {
    if (url === base + '/commits/draft') return new Response(null, { status: 422 });
    const body = files[url];
    if (body === undefined) return new Response(null, { status: 404 });
    // a file's text when asked raw, else its metadata
    if (typeof body === 'string') {
      if (options.headers.Accept.includes('raw')) return new Response(body);
      assert.equal(options.headers.Accept, 'application/vnd.github.object+json');
      return Response.json({ type: 'file', size: body.length });
    }
    return Response.json(body);
  } });
  let hit = await session.openLink('o/r');
  assert.deepEqual(hit.repo, repo);
  assert.equal(hit.file.path, 'notes/main.tex');
  assert.match(hit.file.source, /Main text\./);
  hit = await session.openLink('https://github.com/o/r/tree/main/notes');
  assert.equal(hit.file.path, 'notes/main.tex');
  hit = await session.openLink('https://github.com/o/r/blob/draft/review/notes/main.tex');
  assert.equal(hit.file.ref, 'draft/review');
  assert.match(hit.file.source, /Review text\./);
  // a repository this token cannot see: null, so the public importer gets a go
  assert.equal(await session.openLink('other/repo'), null);
});

test('a connected token picks the branch that has the linked file when a shorter tag shares its start, even with a folder of that name', async () => {
  const base = 'https://api.github.com/repos/o/r';
  const files = {
    [base]: { full_name: 'o/r', private: true, default_branch: 'main' },
    [base + '/commits/draft']: { sha: 'tag-sha', commit: { tree: { sha: 'tag-tree' } } },
    [base + '/commits/draft%2Freview']: { sha: 'branch-sha', commit: { tree: { sha: 'branch-tree' } } },
    // the tag has a folder where the link's file would be: still not the one meant
    [base + '/contents/review/paper.tex?ref=tag-sha']: { type: 'dir', entries: [] },
    [base + '/contents/paper.tex?ref=branch-sha']: '\\documentclass{article}\\begin{document}On the branch.\\end{document}',
  };
  const session = G.connect('github_pat_mock', { fetch: async (url, options) => {
    const body = files[url];
    if (body === undefined) return new Response(null, { status: 404 });
    if (typeof body === 'string') {
      if (options.headers.Accept.includes('raw')) return new Response(body);
      assert.equal(options.headers.Accept, 'application/vnd.github.object+json');
      return Response.json({ type: 'file', size: body.length });
    }
    return Response.json(body);
  } });
  const hit = await session.openLink('https://github.com/o/r/blob/draft/review/paper.tex');
  assert.equal(hit.file.ref, 'draft/review');
  assert.match(hit.file.source, /On the branch\./);
});

test('a refused token is marked, so public links can still be tried without it', async () => {
  const session = G.connect('github_pat_expired', { fetch: async () => new Response(null, { status: 401 }) });
  await assert.rejects(session.openLink('o/r'), (e) => e.auth === true);
});

test('authenticated browsing explains rejected credentials', async () => {
  assert.throws(() => G.connect('ghp_classic'), /fine-grained/);
  const session = G.connect('github_pat_expired', { fetch: async () => new Response(null, { status: 401 }) });
  await assert.rejects(session.repositories(), /Reconnect with a valid token/);
});

test('parseUrl reads file, folder, repo and raw links', () => {
  assert.deepEqual(G.parseUrl('https://github.com/o/r/blob/main/paper/main.tex'), { owner: 'o', repo: 'r', kind: 'file', rest: ['main', 'paper', 'main.tex'] });
  assert.deepEqual(G.parseUrl('github.com/o/r'), { owner: 'o', repo: 'r', kind: 'repo', rest: [] });
  assert.deepEqual(G.parseUrl('https://github.com/o/r.git'), { owner: 'o', repo: 'r', kind: 'repo', rest: [] });
  assert.deepEqual(G.parseUrl('https://github.com/o/r/tree/dev/notes?x=1#L3'), { owner: 'o', repo: 'r', kind: 'tree', rest: ['dev', 'notes'] });
  assert.deepEqual(G.parseUrl('https://github.dev/o/r/blob/main/a.tex'), { owner: 'o', repo: 'r', kind: 'file', rest: ['main', 'a.tex'] });
  assert.deepEqual(G.parseUrl('https://raw.githubusercontent.com/o/r/refs/heads/main/a%20b.tex'), { owner: 'o', repo: 'r', kind: 'file', rest: ['main', 'a b.tex'] });
  assert.deepEqual(G.parseUrl('o/r/blob/main/a.tex'), { owner: 'o', repo: 'r', kind: 'file', rest: ['main', 'a.tex'] });
  assert.equal(G.parseUrl('https://example.com/o/r/blob/main/a.tex'), null);
  assert.equal(G.parseUrl('https://github.com/o/r/issues/3'), null);
  assert.equal(G.parseUrl(''), null);
});

test('importFile inlines inputs, the .bbl and figures relative to the main file', async () => {
  const fetch = fakeFetch({
    [`${RAW}/main/paper/main.tex`]: '\\documentclass{article}\n\\graphicspath{{fig/}}\n\\begin{document}\n\\input{sec/intro}\n% \\input{skipped}\n\\includegraphics[width=3cm]{plot.pdf}\n\\bibliography{refs}\n\\end{document}\n',
    [`${RAW}/main/paper/sec/intro.tex`]: '\\section{Intro}\\include{sec/more}',
    [`${RAW}/main/paper/sec/more.tex`]: 'More text.',
    [`${RAW}/main/paper/main.bbl`]: '\\begin{thebibliography}{1}\\bibitem{a} A.\\end{thebibliography}',
    [`${RAW}/main/paper/fig/plot.png`]: 'PNG',
  });
  const r = await G.importFile('https://github.com/o/r/blob/main/paper/main.tex', { fetch });
  assert.equal(r.name, 'main.tex');
  assert.equal(r.ref, 'main');
  assert.equal(r.path, 'paper/main.tex');
  assert.match(r.source, /\\section\{Intro\}\nMore text\.\n/);
  assert.match(r.source, /\\begin\{thebibliography\}/);
  assert.doesNotMatch(r.source, /\\bibliography\{refs\}/);
  assert.ok(!fetch.seen.some((u) => /skipped/.test(u)), 'commented-out inputs are not fetched');
  assert.deepEqual(Object.keys(r.images), ['fig/plot.png']);
  assert.equal(r.images['fig/plot.png'].type, 'image/png');
  assert.equal(r.links.edit, 'https://github.com/o/r/edit/main/paper/main.tex');
  assert.equal(r.links.dev, 'https://github.dev/o/r/blob/main/paper/main.tex');
});

test('importFile opens a file on a branch name with slashes', async () => {
  const fetch = fakeFetch({ [`${RAW}/feature/x/a.tex`]: 'Hello' });
  const r = await G.importFile('https://github.com/o/r/blob/feature/x/a.tex', { fetch });
  assert.equal(r.source, 'Hello');
  assert.equal(r.links.edit, 'https://github.com/o/r/edit/feature/x/a.tex');
});

test('importFile picks the main file of a repo', async () => {
  const API = 'https://api.github.com/repos/o/r';
  const fetch = fakeFetch({
    [API]: { default_branch: 'trunk' },
    [`${API}/git/trees/trunk?recursive=1`]: { tree: [
      { type: 'blob', path: 'README.md' },
      { type: 'blob', path: 'chapters/one.tex' },
      { type: 'blob', path: 'thesis.tex' },
    ] },
    [`${RAW}/trunk/chapters/one.tex`]: 'Chapter one.',
    [`${RAW}/trunk/thesis.tex`]: '\\documentclass{book}\\begin{document}\\include{chapters/one}\\end{document}',
  });
  const r = await G.importFile('https://github.com/o/r', { fetch });
  assert.equal(r.path, 'thesis.tex');
  assert.match(r.source, /Chapter one\./);
});

test('importFile finds the main file of a repo when GitHub will not list it', async () => {
  const H = 'https://raw.githubusercontent.com/o/r/HEAD';
  const files = {
    [`${H}/README.md`]: 'Read [the paper](paper/notes.pdf) or the [source](paper/).',
    [`${H}/paper/notes.tex`]: '\\documentclass{article}\\begin{document}\\input{sec1}\\end{document}',
    [`${H}/paper/sec1.tex`]: 'Section one.',
  };
  const base = fakeFetch(files);
  const fetch = async (url) => (/api\.github\.com/.test(url) ? { ok: false, status: 403 } : base(url));
  const r = await G.importFile('https://github.com/o/r', { fetch });
  assert.equal(r.path, 'paper/notes.tex');
  assert.match(r.source, /Section one\./);
  assert.equal(r.links.view, 'https://github.com/o/r/blob/HEAD/paper/notes.tex');
  // Nothing to guess from: the rate-limit message stays.
  const none = async (url) => (/api\.github\.com/.test(url) ? { ok: false, status: 403 } : { ok: false, status: 404 });
  await assert.rejects(G.importFile('https://github.com/o/r', { fetch: none }), /without signing in/);
});

test('importFile finds the main file of a folder left out of a truncated listing', async () => {
  // GitHub lists a very large repo only in part (truncated: true).
  const M = 'https://raw.githubusercontent.com/o/r/main';
  const fetch = fakeFetch({
    'https://api.github.com/repos/o/r/git/trees/main?recursive=1': { truncated: true, tree: [{ path: 'README.md', type: 'blob' }] },
    [`${M}/papers/p1/README.md`]: 'The [LaTeX source](build/main.tex) is in the build folder.',
    [`${M}/papers/p1/build/main.tex`]: '\\documentclass{article}\\begin{document}\\input{intro}\\end{document}',
    [`${M}/papers/p1/build/intro.tex`]: 'The introduction.',
  });
  const r = await G.importFile('https://github.com/o/r/tree/main/papers/p1', { fetch });
  assert.equal(r.path, 'papers/p1/build/main.tex');
  assert.match(r.source, /The introduction\./);
});

test('importFile explains a missing or private file', async () => {
  await assert.rejects(G.importFile('https://github.com/o/r/blob/main/a.tex', { fetch: fakeFetch({}) }), /private/);
  await assert.rejects(G.importFile('https://example.com/x', { fetch: fakeFetch({}) }), /GitHub/);
});

test('bookmarklet opens the viewer with the current page', () => {
  const b = G.bookmarklet('https://klepo0.github.io/TeXglass/?arxiv=1#x');
  assert.match(b, /^javascript:/);
  assert.ok(b.includes('"https://klepo0.github.io/TeXglass/?gh="'));
});

test('importFile opens a chapter as part of the document that includes it', async () => {
  const API = 'https://api.github.com/repos/o/r';
  const fetch = fakeFetch({
    [`${API}/git/trees/main?recursive=1`]: { tree: [
      { type: 'blob', path: 'thesis/thesis.tex' },
      { type: 'blob', path: 'thesis/other.tex' },
      { type: 'blob', path: 'thesis/parts/one.tex' },
      { type: 'blob', path: 'thesis/parts/ch/intro.tex' },
    ] },
    [`${RAW}/main/thesis/thesis.tex`]: '\\documentclass{book}\n\\begin{document}\nFront.\n\\include{parts/one}\n\\end{document}\n',
    [`${RAW}/main/thesis/other.tex`]: '\\documentclass{article}\\begin{document}Other.\\end{document}',
    [`${RAW}/main/thesis/parts/one.tex`]: 'Part one.\n\\input{parts/ch/intro}\n',
    [`${RAW}/main/thesis/parts/ch/intro.tex`]: '\\chapter{Intro}\nHello.',
  });
  const r = await G.importFile('https://github.com/o/r/blob/main/thesis/parts/ch/intro.tex', { fetch });
  assert.equal(r.path, 'thesis/thesis.tex');
  assert.equal(r.opened, 'thesis/parts/ch/intro.tex');
  assert.match(r.source, /Front\.\n\nPart one\.\n\\chapter\{Intro\}\nHello\./);
  assert.equal(r.source.slice(r.start, r.start + 15), '\\chapter{Intro}');
  assert.equal(r.links.edit, 'https://github.com/o/r/edit/main/thesis/parts/ch/intro.tex');
  assert.deepEqual(r.files.sort(), ['thesis/parts/ch/intro.tex', 'thesis/parts/one.tex', 'thesis/thesis.tex']);
});

test('importFile follows % !TEX root and subfiles, and guesses the main file when listing is refused', async () => {
  const fetch = fakeFetch({
    [`${RAW}/main/doc/main.tex`]: '\\documentclass{article}\n\\includeonly{a}\n\\begin{document}\n\\include{a}\n\\include{b}\n\\subfile{s/c}\n\\end{document}\n',
    [`${RAW}/main/doc/a.tex`]: '% !TEX root = main.tex\nAAA',
    [`${RAW}/main/doc/b.tex`]: 'BBB',
    [`${RAW}/main/doc/s/c.tex`]: '\\documentclass[../main]{subfiles}\n\\begin{document}\nCCC\n\\end{document}\n',
  });
  const viaMagic = await G.importFile('https://github.com/o/r/blob/main/doc/a.tex', { fetch });
  assert.equal(viaMagic.path, 'doc/main.tex');
  assert.match(viaMagic.source, /AAA/);
  assert.doesNotMatch(viaMagic.source, /BBB/, '\\includeonly leaves b out');
  assert.match(viaMagic.source, /\nCCC\n/);
  assert.doesNotMatch(viaMagic.source, /subfiles/);
  const viaSubfile = await G.importFile('https://github.com/o/r/blob/main/doc/s/c.tex', { fetch });
  assert.equal(viaSubfile.path, 'doc/main.tex');
  assert.equal(viaSubfile.source.slice(viaSubfile.start).trim().slice(0, 3), 'CCC');
  // b.tex has no root line; the tree API 404s here, so the usual names are tried.
  const viaGuess = await G.importFile('https://github.com/o/r/blob/main/doc/b.tex', { fetch });
  assert.equal(viaGuess.path, 'doc/main.tex');
  // A file that is a whole document stays on its own.
  const own = await G.importFile('https://github.com/o/r/blob/main/doc/main.tex', { fetch });
  assert.equal(own.path, 'doc/main.tex');
  assert.equal(own.start, null);
});

test('search asks GitHub for LaTeX repositories, then any repository if none match', async () => {
  const asked = [];
  const answer = (items, total) => ({ ok: true, status: 200, json: async () => ({ total_count: total, items }) });
  const repo = { name: 'notes', full_name: 'ada/notes', owner: { login: 'ada' }, description: 'Notes', stargazers_count: 3, pushed_at: '2026-01-02T00:00:00Z', html_url: 'https://github.com/ada/notes' };
  const fetch = async (url) => {
    const q = new URL(url).searchParams.get('q');
    asked.push(q);
    return /language:TeX/.test(q) ? answer([], 0) : answer([repo], 1);
  };
  const res = await G.search('rough paths', { fetch });
  assert.deepEqual(asked, ['rough paths language:TeX', 'rough paths']);
  assert.equal(res.anyLanguage, true);
  assert.equal(res.more, false);
  assert.deepEqual(res.results[0], { owner: 'ada', repo: 'notes', name: 'ada/notes', description: 'Notes', stars: 3, updated: '2026-01-02T00:00:00Z', url: 'https://github.com/ada/notes' });

  await assert.rejects(G.search('x', { fetch: async () => ({ ok: false, status: 403 }) }), /few searches a minute/);
  assert.deepEqual((await G.search('  ', { fetch })).results, []);
});

test('private GitHub imports and refreshes inputs and figures above the main folder from the same commit', async () => {
  const base = 'https://api.github.com/repos/o/r';
  const repo = { full_name: 'o/r', private: true, default_branch: 'main' };
  const files = {
    [base]: repo,
    [base + '/commits/main']: { sha: 'first', commit: { tree: { sha: 'tree-first' } } },
  };
  for (const sha of ['first', 'second']) {
    files[base + '/contents/paper/main.tex?ref=' + sha] = '\\documentclass{article}\\graphicspath{{../shared/}}\\begin{document}\\input{../shared/results}\\includegraphics{plot.png}\\end{document}';
    files[base + '/contents/shared/results.tex?ref=' + sha] = 'Shared results from ' + sha + '.';
    files[base + '/contents/paper/shared/results.tex?ref=' + sha] = 'Wrong results file.';
    files[base + '/contents/shared/plot.png?ref=' + sha] = 'Plot bytes from ' + sha;
    files[base + '/contents/paper/shared/plot.png?ref=' + sha] = 'Wrong plot file.';
  }
  const requested = [];
  const session = G.connect('github_pat_mock', { fetch: async (url, options) => {
    requested.push(url);
    const file = files[url];
    if (file === undefined) return new Response(null, { status: 404 });
    if (typeof file !== 'string') return Response.json(file);
    return options.headers.Accept.includes('raw') ? new Response(file) : Response.json({ type: 'file' });
  } });
  const link = 'https://github.com/o/r/blob/main/paper/main.tex';
  const before = (await session.openLink(link)).file;
  assert.match(before.source, /Shared results from first\./);
  assert.deepEqual(before.files, ['paper/main.tex', 'shared/results.tex']);
  assert.deepEqual(before.missing, []);
  assert.equal(await before.images['../shared/plot.png'].text(), 'Plot bytes from first');
  files[base + '/commits/main'] = { sha: 'second', commit: { tree: { sha: 'tree-second' } } };
  const after = (await session.openLink(before.links.view)).file;
  assert.match(after.source, /Shared results from second\./);
  assert.doesNotMatch(after.source, /first|Wrong results file/);
  assert.equal(after.links.view, link);
  assert.equal(await after.images['../shared/plot.png'].text(), 'Plot bytes from second');
  const resolve = require('../src/arxiv.js').imageResolver({ '../shared/plot.png': 'blob:correct', 'shared/plot.png': 'blob:wrong' }, after.source);
  assert.equal(resolve('plot.png'), 'blob:correct');
  assert.ok(!requested.some((url) => url.includes('/paper/shared/')));
});

test('an exact public bookmark uses one API request even with many inputs and figures', async () => {
  const branch = 'draft/review', sha = 'a'.repeat(40);
  const lookup = 'https://api.github.com/repos/o/r/commits/heads%2Fdraft%2Freview';
  const root = 'https://raw.githubusercontent.com/o/r/' + sha + '/';
  const calls = [];
  const fetch = async (url, opts) => {
    calls.push(url);
    assert.equal(opts?.headers?.Authorization, undefined);
    if (url === lookup) return Response.json({ sha, commit: { tree: { sha: 'tree' } } });
    assert.ok(url.startsWith(root), 'assets must stay pinned to the resolved commit');
    if (url === root + 'paper.tex') return new Response('\\documentclass{article}\\begin{document}\n' +
      Array.from({ length: 35 }, (_, n) => '\\input{chapter' + n + '}\\includegraphics{figure' + n + '.svg}').join('\n') + '\\end{document}');
    if (/\/chapter\d+\.tex$/.test(url)) return new Response('An included chapter.');
    if (/\/figure\d+\.svg$/.test(url)) return new Response('<svg xmlns="http://www.w3.org/2000/svg"/>');
    return new Response(null, { status: 404 });
  };
  const hit = await G.openExactPublic('https://github.com/o/r/blob/draft/review/paper.tex', { ref: branch, path: 'paper.tex', refKind: 'branch' }, { fetch });
  assert.equal(hit.file.ref, branch);
  assert.equal(hit.file.opened, 'paper.tex');
  assert.match(hit.file.source, /An included chapter/);
  assert.equal(Object.keys(hit.file.images).length, 35);
  assert.deepEqual(calls.filter((url) => url.includes('api.github.com')), [lookup]);
  assert.equal(calls.length, 72);
});

test('an exact public bookmark still opens from raw files when the API is rate-limited', async () => {
  const branch = 'draft/review';
  const lookup = 'https://api.github.com/repos/o/r/commits/heads%2Fdraft%2Freview';
  const root = 'https://raw.githubusercontent.com/o/r/refs/heads/draft/review/';
  const calls = [];
  const fetch = async (url) => {
    calls.push(url);
    // a secondary limit: 403 with no remaining count
    if (url === lookup) return new Response('{}', { status: 403, headers: { 'retry-after': '60' } });
    if (url === root + 'paper.tex') return new Response('\\documentclass{article}\\begin{document}\\input{intro}\\end{document}');
    if (url === root + 'intro.tex') return new Response('An introduction.');
    return new Response(null, { status: 404 });
  };
  const hit = await G.openExactPublic('https://github.com/o/r/blob/draft/review/paper.tex', { ref: branch, path: 'paper.tex', refKind: 'branch' }, { fetch });
  assert.equal(hit.file.ref, branch);
  assert.equal(hit.file.opened || hit.file.path, 'paper.tex');
  assert.match(hit.file.source, /An introduction/);
  assert.deepEqual(calls.filter((url) => url.includes('api.github.com')), [lookup]);
  assert.ok(calls.every((url) => url === lookup || url.startsWith(root)), 'never a plain branch/path URL a shorter branch could spell');
});

test('a rate-limited exact bookmark never substitutes a same-named tag for its branch', async () => {
  const calls = [];
  const fetch = async (url) => {
    calls.push(url);
    if (url.includes('api.github.com')) return new Response('{}', { status: 429 });
    // the branch no longer has the file, but a tag with the branch's name does
    if (url.includes('/refs/tags/')) return new Response('\\documentclass{article}\\begin{document}Tagged release.\\end{document}');
    return new Response(null, { status: 404 });
  };
  await assert.rejects(G.openExactPublic('https://github.com/o/r/blob/draft/review/paper.tex', { ref: 'draft/review', path: 'paper.tex', refKind: 'branch' }, { fetch }),
    /selected GitHub branch/);
  assert.ok(!calls.some((url) => url.includes('/refs/tags/')), 'the tag namespace is never read');
});

test('a rate-limited tag bookmark reads only refs/tags, and an unknown ref kind is not guessed', async () => {
  const calls = [];
  const fetch = async (url) => {
    calls.push(url);
    if (url.includes('api.github.com')) return new Response('{}', { status: 429 });
    // a branch has since been created with the tag's name
    if (url.includes('/refs/heads/')) return new Response('\\documentclass{article}\\begin{document}New branch text.\\end{document}');
    if (url.includes('/refs/tags/')) return new Response('\\documentclass{article}\\begin{document}Tagged release.\\end{document}');
    return new Response(null, { status: 404 });
  };
  const link = 'https://github.com/o/r/blob/release/v1/paper.tex';
  const tagged = await G.openExactPublic(link, { ref: 'release/v1', path: 'paper.tex', refKind: 'tag' }, { fetch });
  assert.match(tagged.file.source, /Tagged release/);
  assert.equal(tagged.file.refKind, 'tag');
  assert.ok(!calls.some((url) => url.includes('/refs/heads/')));
  calls.length = 0;
  await assert.rejects(G.openExactPublic(link, { ref: 'release/v1', path: 'paper.tex' }, { fetch }), /rate limit/);
  assert.ok(!calls.some((url) => url.includes('raw.githubusercontent.com')), 'no raw namespace is guessed');
});

test('opening an exact public file learns once whether its ref is a branch or a tag', async () => {
  const sha = 'b'.repeat(40);
  const make = (heads, tags) => async (url) => {
    if (url.endsWith('/commits/release%2Fv1')) return Response.json({ sha, commit: { tree: { sha: 'tree' } } });
    if (url.endsWith('/git/ref/heads/release/v1')) return heads ? Response.json({ object: { sha } }) : new Response('{}', { status: 404 });
    if (url.endsWith('/git/ref/tags/release/v1')) return tags ? Response.json({ object: { sha: 'c'.repeat(40), type: 'tag' } }) : new Response('{}', { status: 404 });
    if (url.endsWith('/paper.tex')) return new Response('\\documentclass{article}\\begin{document}Text.\\end{document}');
    return new Response(null, { status: 404 });
  };
  const link = 'https://github.com/o/r/blob/release/v1/paper.tex';
  const exact = { ref: 'release/v1', path: 'paper.tex' };
  assert.equal((await G.openExactPublic(link, exact, { fetch: make(true, false) })).file.refKind, 'branch');
  assert.equal((await G.openExactPublic(link, exact, { fetch: make(false, true) })).file.refKind, 'tag');
  assert.equal((await G.openExactPublic(link, exact, { fetch: make(true, true) })).file.refKind, undefined, 'both exist: unknown');
});

test('a known branch or tag is looked up qualified, so a same-named other ref cannot answer', async () => {
  const tagSha = 'd'.repeat(40), branchSha = 'e'.repeat(40);
  const asked = [];
  const fetch = async (url) => {
    if (url.includes('/commits/')) {
      const ref = decodeURIComponent(url.split('/commits/')[1]);
      asked.push(ref);
      // a bare name resolves to the branch; the qualified names to their own commit
      const sha = ref === 'tags/release/v1' ? tagSha : branchSha;
      return Response.json({ sha, commit: { tree: { sha: 'tree' } } });
    }
    if (url.startsWith('https://raw.githubusercontent.com/o/r/' + tagSha + '/')) return new Response('\\documentclass{article}\\begin{document}Tagged release.\\end{document}');
    if (url.startsWith('https://raw.githubusercontent.com/o/r/' + branchSha + '/')) return new Response('\\documentclass{article}\\begin{document}Branch text.\\end{document}');
    return new Response(null, { status: 404 });
  };
  const link = 'https://github.com/o/r/blob/release/v1/paper.tex';
  const tag = await G.openExactPublic(link, { ref: 'release/v1', path: 'paper.tex', refKind: 'tag' }, { fetch });
  assert.match(tag.file.source, /Tagged release/);
  const branch = await G.openExactPublic(link, { ref: 'release/v1', path: 'paper.tex', refKind: 'branch' }, { fetch });
  assert.match(branch.file.source, /Branch text/);
  assert.deepEqual(asked, ['tags/release/v1', 'heads/release/v1']);
});
