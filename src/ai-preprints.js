/*
 * Mathematical preprints that AI companies publish on GitHub, with their LaTeX
 * source where they publish it, in one searchable catalogue.
 *
 * Collections (checked by hand, 2026-12-13; only public repositories that hold
 * mathematical papers written by an AI company's model):
 *  - OpenAI, github.com/openai/math: over 700 manuscripts, each with its
 *    LaTeX under build/. Read by TeXglassOpenAIMath (src/openai-math.js).
 *  - Anthropic, github.com/anthropics/formal-math: Lean formalizations, some of
 *    them of papers by Claude. The papers are listed in the README table
 *    ("Claude, [paper](eth/paper.pdf)" or "[papers](lattices/papers/)"); a
 *    paper's .tex is used where the folder has one, otherwise only its PDF is
 *    linked.
 * Google DeepMind's repositories (formal-conjectures, alphaproof-nexus-results,
 * alphaevolve_results) hold Lean, notebooks and PDFs but no LaTeX source, so
 * they are not listed.
 *
 * Everything is read from raw.githubusercontent.com, which has no rate limit,
 * so no catalogue costs one of GitHub's 60 unsigned API requests an hour.
 *
 * Works in browsers and in Node 18+ (fetch).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./github.js'), require('./openai-math.js'));
  else root.TeXglassAIPreprints = factory(root.TeXglassGitHub, root.TeXglassOpenAIMath);
})(typeof self !== 'undefined' ? self : this, function (GitHub, OpenAIMath) {
  'use strict';

  const RAW = 'https://raw.githubusercontent.com';
  const encodePath = (p) => p.split('/').map(encodeURIComponent).join('/');

  const SOURCES = [
    { id: 'openai', name: 'OpenAI', owner: 'openai', repo: 'math', ref: 'main', title: 'OpenAI math preprints' },
    { id: 'anthropic', name: 'Anthropic', owner: 'anthropics', repo: 'formal-math', ref: 'main', title: 'Anthropic: papers by Claude' },
  ];
  for (const s of SOURCES) {
    s.full = `${s.owner}/${s.repo}`;
    s.url = `https://github.com/${s.full}`;
  }
  const source = (id) => SOURCES.find((s) => s.id === id) || null;

  /**
   * Which source a search in the Open dialog is for: "oai …" or "openai …"
   * for OpenAI, "anthropic: …" for Anthropic and "ai: …" for all of them.
   * The last two need the colon, since "anthropic principle" and "ai safety"
   * are ordinary arXiv searches. Returns { source: id or '', query } or null.
   */
  function parsePrefix(text) {
    const m = /^(?:(oai|openai)(?=[:\s]|$)|(anthropic)(?=:)|(ai)(?=:))[:\s]*([\s\S]*)$/i.exec(String(text || '').trim());
    if (!m) return null;
    return { source: m[1] ? 'openai' : m[2] ? 'anthropic' : '', query: m[4].trim() };
  }

  // --- Anthropic: anthropics/formal-math ---------------------------------

  /** A line of Markdown as the small HTML the catalogue keeps: *x* becomes <i>x</i>, links lose their target. */
  function mdInline(s) {
    return String(s || '')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/`([^`]*)`/g, '$1')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/(^|[^*\w])\*([^*\s][^*]*?)\*(?![*\w])/g, '$1<i>$2</i>')
      .trim();
  }

  /**
   * The root README's table: the projects that hold papers by Claude.
   * [{ folder, pdf }] where pdf is a .pdf path or a folder of papers ("papers/"), relative to the project.
   */
  function parseFormalMathIndex(md) {
    const out = [];
    for (const line of String(md || '').split(/\r?\n/)) {
      if (!/^\|/.test(line)) continue;
      const folder = /^\|\s*\[`?([^`\]/]+)\/?`?\]\(/.exec(line);
      if (!folder) continue;
      // "(Claude, [paper](eth/paper.pdf) in the folder)" or "[papers](lattices/papers/)".
      const paper = /\bClaude\b[^|]*?\[papers?\]\(([^)]+)\)/.exec(line);
      if (!paper) continue;
      const dir = folder[1];
      let rel = paper[1].replace(/^\.\//, '');
      if (rel.startsWith(dir + '/')) rel = rel.slice(dir.length + 1);
      out.push({ folder: dir, pdf: rel });
    }
    return out;
  }

  /** A project README: its title (the first # heading) and first paragraph. */
  function parseReadme(md) {
    const lines = String(md || '').split(/\r?\n/);
    let title = '';
    let i = 0;
    for (; i < lines.length; i++) {
      const h = /^#\s+(.+)$/.exec(lines[i]);
      if (h) { title = mdInline(h[1]); i++; break; }
    }
    const para = [];
    for (; i < lines.length; i++) {
      const l = lines[i].trim();
      if (!l) { if (para.length) break; continue; }
      if (/^(#|\||```|~~~|>)/.test(l)) { if (para.length) break; continue; }
      para.push(l);
    }
    return { title, abstract: mdInline(para.join(' ')) };
  }

  /** The papers listed in a project README's table: [{ title, pdf }] with pdf relative to the project. */
  function parsePaperTable(md) {
    const out = [];
    for (const line of String(md || '').split(/\r?\n/)) {
      const m = /^\|[^|]*\|\s*\[([^\]]+)\]\(([^)]+\.pdf)\)/.exec(line);
      if (m) out.push({ title: mdInline(m[1]), pdf: m[2].replace(/^\.\//, '') });
    }
    return out;
  }

  /** Where a paper's .tex might be, relative to the repository root, likeliest first. */
  function texCandidates(folder, pdf) {
    const dir = pdf.includes('/') ? pdf.replace(/\/[^/]*$/, '') : '';
    const stem = pdf.replace(/^.*\//, '').replace(/\.pdf$/i, '');
    const base = folder + (dir ? '/' + dir : '');
    const names = [stem, 'main', 'paper'].filter((n, i, a) => n && a.indexOf(n) === i);
    const out = [];
    for (const sub of ['', stem + '/', 'tex/', 'latex/', 'src/']) for (const n of names) out.push(`${base}/${sub}${n}.tex`);
    return [...new Set(out)];
  }

  const stripComments = (t) => t.replace(/(^|[^\\])%.*$/gm, '$1');
  const isMain = (t) => /\\documentclass/.test(stripComments(t)) && /\\begin\s*\{document\}/.test(t);

  async function readRaw(src, path, doFetch) {
    try {
      const res = await doFetch(`${RAW}/${src.full}/${src.ref}/${encodePath(path)}`);
      return res.ok ? await res.text() : null;
    } catch (e) {
      return null;
    }
  }

  /** The first candidate that is a whole LaTeX document, or null. */
  async function findTex(src, folder, pdf, doFetch, all) {
    const cands = texCandidates(folder, pdf);
    const first = all ? cands : cands.slice(0, 3);
    for (let i = 0; i < first.length; i += 3) {
      const batch = first.slice(i, i + 3);
      const texts = await Promise.all(batch.map((p) => readRaw(src, p, doFetch)));
      const hit = batch.findIndex((p, j) => texts[j] != null && isMain(texts[j]));
      if (hit >= 0) return batch[hit];
    }
    return null;
  }

  async function loadAnthropic(options) {
    const src = source('anthropic');
    const doFetch = (options && options.fetch) || fetch;
    let res;
    try {
      res = await doFetch(`${RAW}/${src.full}/${src.ref}/README.md`);
    } catch (e) {
      throw new Error(`Could not reach GitHub (${e.message}). Check your connection.`);
    }
    if (!res.ok) throw new Error(`Could not read the list of ${src.full} (GitHub answered ${res.status}).`);
    const projects = parseFormalMathIndex(await res.text());
    const families = await Promise.all(projects.map(async (p) => {
      const readmeText = await readRaw(src, `${p.folder}/README.md`, doFetch) || '';
      const readme = parseReadme(readmeText);
      const title = readme.title || p.folder;
      let papers;
      if (/\.pdf$/i.test(p.pdf)) {
        papers = [{ title, pdf: p.pdf, abstract: readme.abstract }];
      } else {
        papers = parsePaperTable(readmeText)
          .filter((x) => x.pdf.startsWith(p.pdf.replace(/\/?$/, '/')) || !p.pdf)
          .map((x) => ({ title: x.title, pdf: x.pdf, abstract: '' }));
      }
      const manuscripts = await Promise.all(papers.map(async (x) => ({
        source: 'anthropic',
        title: x.title,
        folder: p.folder,
        pdf: x.pdf,
        abstract: x.abstract,
        tex: await findTex(src, p.folder, x.pdf, doFetch, false),
      })));
      const single = manuscripts.length === 1;
      return {
        number: '',
        title,
        description: single ? '' : readme.abstract,
        discipline: '',
        folder: p.folder,
        manuscripts,
      };
    }));
    const kept = families.filter((f) => f.manuscripts.length);
    if (!kept.length) throw new Error(`The list of papers in ${src.full} has changed shape and could not be read.`);
    return { families: kept, disciplines: [] };
  }

  // --- all sources ---------------------------------------------------------

  /** A source's catalogue, { families, disciplines }; each manuscript carries .source. options: { fetch }. */
  async function loadCatalogue(id, options) {
    if (id === 'openai') {
      const cat = await OpenAIMath.loadCatalogue(options);
      for (const f of cat.families) for (const m of f.manuscripts) m.source = 'openai';
      return cat;
    }
    if (id === 'anthropic') return loadAnthropic(options);
    throw new Error(`Unknown collection ${id}.`);
  }

  /** Links for a manuscript: { pdf, folder } on github.com. */
  function links(m) {
    if (m.source !== 'anthropic') return OpenAIMath.links(m);
    const src = source('anthropic');
    return {
      folder: `${src.url}/tree/${src.ref}/${encodePath(m.folder)}`,
      pdf: `${src.url}/blob/${src.ref}/${encodePath(m.folder + '/' + m.pdf)}`,
    };
  }

  /** Where the manuscript lives, for the viewer's path: owner/repo/path. */
  function sourceName(m) {
    return (source(m.source || 'openai') || SOURCES[0]).full;
  }

  /**
   * Open a manuscript: TeXglassGitHub.importFile's result plus
   * { manuscript, paperLinks }. options: { fetch }.
   */
  async function openManuscript(m, options) {
    if (m.source !== 'anthropic') return OpenAIMath.openManuscript(m, options);
    const src = source('anthropic');
    const doFetch = (options && options.fetch) || fetch;
    const tex = m.tex || await findTex(src, m.folder, m.pdf, doFetch, true);
    if (!tex) {
      const e = new Error(`${src.full} publishes only the PDF of “${m.title.replace(/<[^>]+>/g, '')}”, not its LaTeX source, so TeXglass cannot show it. Use the PDF link instead.`);
      e.pdfOnly = true;
      throw e;
    }
    m.tex = tex;
    const file = await GitHub.importFile(`${src.url}/blob/${src.ref}/${encodePath(tex)}`, Object.assign({}, options, { findRoot: false }));
    return Object.assign(file, { manuscript: m, paperLinks: links(m) });
  }

  const plain = (t) => String(t || '').replace(/<[^>]+>/g, '').replace(/\$`|`\$/g, '').toLowerCase();

  /**
   * Search catalogues: { id: catalogue } → [{ family, manuscript, score }],
   * best first. Every word must appear in the manuscript's title, abstract or
   * folder, or its family's title and description; title hits rank higher.
   * An empty query lists everything in catalogue order.
   */
  function search(catalogues, query) {
    const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
    const out = [];
    let order = 0;
    for (const s of SOURCES) {
      const cat = catalogues[s.id];
      if (!cat) continue;
      for (const f of cat.families) {
        const head = plain(`${f.number} ${f.title} ${f.description} ${f.discipline || ''}`);
        for (const m of f.manuscripts) {
          order++;
          const title = plain(m.title);
          const text = `${title} ${plain(m.abstract)} ${String(m.folder).toLowerCase()} ${head}`;
          if (!words.every((w) => text.includes(w))) continue;
          const score = words.reduce((n, w) => n + (title.includes(w) ? 3 : 0) + (head.includes(w) ? 1 : 0), 0);
          out.push({ family: f, manuscript: m, score, order });
        }
      }
    }
    if (words.length) out.sort((a, b) => b.score - a.score || a.order - b.order);
    return out;
  }

  return { SOURCES, source, parsePrefix, parseFormalMathIndex, parseReadme, parsePaperTable, texCandidates, loadCatalogue, links, sourceName, openManuscript, search };
});
