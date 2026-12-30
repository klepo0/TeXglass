#!/usr/bin/env node
'use strict';
/*
 * Picks a render dashboard corpus once. The result is then kept fixed so runs
 * compare like with like; run again only to rebuild a list:
 *
 *   node dashboard/pick-corpus.js > dashboard/papers.json          # set 1
 *   node dashboard/pick-corpus.js --set 2 > dashboard/papers-2.json # set 2
 *   node dashboard/pick-corpus.js --set 3 > dashboard/papers-3.json # set 3
 *   node dashboard/pick-corpus.js --set 4 > dashboard/papers-4.json # set 4
 *   node dashboard/pick-corpus.js --set 5 > dashboard/papers-5.json # set 5
 *
 * Set 1: for each arXiv category and year, the first paper submitted in March
 * that has a LaTeX source, plus papers that rendered badly when someone opened
 * them.
 * Set 2: other categories and years, papers submitted in October, and of the
 * first few with a LaTeX source the one with the most TikZ, diagrams and
 * macros of its own, so the set leans towards the papers that are hard to draw.
 * Set 3: more categories and years again, papers submitted in June, and of the
 * first few with a LaTeX source the one with the most tables, algorithms,
 * code listings and macros of its own (no beamer slides), so the set leans
 * towards tabular, algorithmic and macro-heavy writing in fields the first two
 * sets barely touch (astrophysics, materials, experiments, databases, …).
 * Set 4: recent mathematics (2025 and 2026), every maths category plus the
 * neighbours mathematicians read, and of the first few with a LaTeX source the
 * one that brings the most style files of its own (.sty, .cls) and defines the
 * most macros, so the set leans towards papers as authors write them today.
 * Set 5 goes back to arXiv's early years (1995 to 2003) and takes of the first
 * few with a TeX source the one written most the old way: plain TeX or LaTeX
 * 2.09, macro packages such as harvmac, phyzzx or amstex, EPS figures and many
 * macros of its own.
 * Papers already in an earlier set are skipped.
 *
 * Asks arXiv's API and source server politely: one request every 3 seconds.
 */
const fs = require('fs');
const path = require('path');
const { fetchSource } = require('./sources.js');
const Arxiv = require('../src/arxiv.js');

const SETS = {
  1: {
    month: '03',
    years: [2004, 2011, 2017, 2022, 2026],
    candidates: 4,
    take: 'first',
    categories: {
      maths: ['math.PR', 'math.AP', 'math.AG', 'math.CO', 'math.NT', 'math.DG', 'math.AT', 'math.FA', 'math.OA',
        'math.RT', 'math.LO', 'math.CA', 'math.DS', 'math.GT', 'math.ST', 'math.QA', 'math.CT', 'math.NA'],
      physics: ['hep-th', 'quant-ph', 'gr-qc', 'cond-mat.stat-mech', 'math-ph', 'astro-ph.CO', 'hep-ph', 'physics.flu-dyn',
        'cond-mat.str-el', 'nlin.SI'],
      cs: ['cs.LG', 'cs.CL', 'cs.DS', 'cs.IT', 'cs.LO', 'cs.CC', 'cs.CV', 'cs.CR', 'cs.PL', 'cs.GT'],
    },
    // Papers that rendered badly when someone opened them; always in the corpus.
    known: [
      ['2609.02755', 'maths', 'regularity structures trees, local .sty files'],
      ['2611.22175', 'maths', 'heavy TikZ'],
      ['1410.3394', 'maths', 'reported 2026-11-20'],
      ['1907.00578', 'maths', 'reported 2026-11-20'],
      ['2106.10340', 'maths', 'known hard'],
      ['2611.25547', 'maths', 'known hard'],
    ],
  },
  2: {
    month: '10',
    years: [2008, 2014, 2019, 2023, 2025],
    candidates: 6,
    tries: 3, // sources looked at per category and year
    take: 'hardest',
    categories: {
      maths: ['math.GR', 'math.AC', 'math.RA', 'math.KT', 'math.SG', 'math.MG', 'math.CV', 'math.OC', 'math.GN',
        'math.SP', 'math.HO', 'math.CO', 'math.CT', 'math.AT', 'math.GT', 'math.AG', 'math.QA'],
      physics: ['hep-lat', 'nucl-th', 'astro-ph.HE', 'cond-mat.mes-hall', 'cond-mat.soft', 'physics.optics',
        'physics.comp-ph', 'hep-th', 'quant-ph'],
      cs: ['cs.FL', 'cs.DM', 'cs.AI', 'cs.SE', 'cs.DC', 'cs.NE', 'cs.RO', 'cs.LO', 'cs.PL'],
      other: ['stat.ML', 'stat.ME', 'q-bio.PE', 'q-fin.MF', 'econ.TH'],
    },
    known: [],
  },
  3: {
    month: '06',
    years: [2009, 2013, 2016, 2021, 2024],
    candidates: 6,
    tries: 3,
    take: 'hardest',
    score: 'tables',
    categories: {
      maths: ['math.GM', 'math.NT', 'math.PR', 'math.AP', 'math.DG', 'math.FA', 'math.OA', 'math.RT', 'math.LO',
        'math.DS', 'math.ST', 'math.NA', 'math.CA'],
      physics: ['astro-ph.GA', 'astro-ph.SR', 'cond-mat.mtrl-sci', 'cond-mat.supr-con', 'cond-mat.quant-gas',
        'cond-mat.dis-nn', 'hep-ex', 'nucl-ex', 'nlin.CD', 'physics.atom-ph', 'physics.plasm-ph', 'physics.data-an', 'gr-qc'],
      cs: ['cs.CG', 'cs.DB', 'cs.NI', 'cs.IR', 'cs.SC', 'cs.MA', 'cs.CC', 'cs.DS', 'cs.CR'],
      other: ['stat.AP', 'stat.CO', 'q-fin.ST', 'q-bio.NC'],
    },
    known: [],
  },
  4: {
    // Year and month pairs instead of one month across years: recent papers only.
    periods: [[2025, '01'], [2025, '07'], [2026, '01'], [2026, '05'], [2026, '09']],
    candidates: 6,
    tries: 3,
    take: 'hardest',
    score: 'style',
    categories: {
      maths: ['math.AC', 'math.AG', 'math.AP', 'math.AT', 'math.CA', 'math.CO', 'math.CT', 'math.CV', 'math.DG',
        'math.DS', 'math.FA', 'math.GM', 'math.GN', 'math.GR', 'math.GT', 'math.HO', 'math.KT', 'math.LO', 'math.MG',
        'math.NA', 'math.NT', 'math.OA', 'math.OC', 'math.PR', 'math.QA', 'math.RA', 'math.RT', 'math.SG', 'math.SP',
        'math.ST', 'math-ph'],
      near: ['nlin.SI', 'hep-th', 'gr-qc', 'cs.IT', 'cs.CC', 'cs.DM', 'cs.LO', 'q-fin.MF'],
    },
    known: [],
  },
  5: {
    // arXiv's early years. Before 1998 maths had only a few archives (alg-geom,
    // dg-ga, funct-an, q-alg), so some maths slots stay empty in 1995 and 1997.
    month: '11',
    years: [1995, 1997, 1999, 2001, 2003],
    candidates: 6,
    tries: 3,
    take: 'hardest',
    score: 'old',
    categories: {
      maths: ['math.AG', 'math.DG', 'math.FA', 'math.QA', 'math.CO', 'math.NT', 'math.PR', 'math.AP', 'math.GT',
        'math.RT', 'math.OA', 'math.DS', 'math.LO', 'math-ph'],
      physics: ['hep-th', 'hep-ph', 'hep-lat', 'hep-ex', 'gr-qc', 'nucl-th', 'quant-ph', 'astro-ph',
        'cond-mat.stat-mech', 'cond-mat.str-el', 'cond-mat.mes-hall', 'cond-mat.soft', 'cond-mat.supr-con',
        'cond-mat.dis-nn', 'nlin.SI', 'nlin.CD', 'nlin.PS', 'nlin.AO', 'physics.flu-dyn', 'physics.optics'],
      cs: ['cs.CL', 'cs.LO', 'cs.AI', 'cs.CC', 'cs.DS'],
    },
    known: [],
  },
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const UA = 'TeXglass-render-dashboard/1 (+https://github.com/klepo0/TeXglass)';

/**
 * The first max papers of a category submitted in a month. When arXiv keeps
 * failing, returns [] (opts.strict: throws, so a caller can tell that from an
 * empty month).
 */
async function candidates(cat, year, month, max, opts) {
  const last = new Date(Date.UTC(year, Number(month), 0)).getUTCDate(); // 30 for June: arXiv's API fails on June 31
  const q = `cat:${cat} AND submittedDate:[${year}${month}010000 TO ${year}${month}${last}2359]`;
  const url = `https://export.arxiv.org/api/query?search_query=${encodeURIComponent(q)}&sortBy=submittedDate&sortOrder=ascending&max_results=${max}`;
  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await fetch(url, { headers: { 'user-agent': UA } });
    await sleep(3000 * (attempt + 1));
    if (!res.ok) continue;
    const xml = await res.text();
    // When busy, arXiv's API answers 200 with an error entry instead of papers: ask again.
    if (xml.includes('arxiv.org/api/errors')) continue;
    return [...xml.matchAll(/<entry>[\s\S]*?<id>https?:\/\/arxiv\.org\/abs\/([^<]+?)(v\d+)?<\/id>[\s\S]*?<title>([\s\S]*?)<\/title>/g)]
      .map((m) => ({ id: m[1], title: m[3].replace(/\s+/g, ' ').trim() }));
  }
  if (opts && opts.strict) throw new Error(`arXiv's API kept failing for ${cat} ${year}-${month}`);
  return [];
}

/**
 * How hard a paper looks to draw. The default score counts TikZ pictures, other
 * diagrams and the macros it defines; score 'tables' counts tables, algorithms,
 * code listings and macros instead, and gives beamer slides nothing; score
 * 'style' counts the paper's own .sty and .cls files and its macros (those
 * files' macros included, since the import inlines them), beamer gets nothing;
 * score 'old' favours papers written the old way: plain TeX or LaTeX 2.09
 * (\documentstyle), macro packages read with \input (harvmac, phyzzx, amstex,
 * epsf, …), EPS figures and macros of its own.
 */
async function difficulty(id, src, kind) {
  const none = { tikz: 0, diagrams: 0, macros: 0, tables: 0, algorithms: 0, styles: 0, format: '', inputs: 0, eps: 0, score: 0 };
  try {
    const bytes = fs.readFileSync(src.file);
    const paper = await Arxiv.importPaper(id, { fetch: async () => new Response(bytes, { headers: { 'content-type': src.type || 'application/gzip' } }) });
    const tex = paper.source.replace(/(^|[^\\])%.*$/gm, '$1');
    const count = (re) => (tex.match(re) || []).length;
    const tikz = count(/\\begin\s*\{tikzpicture\}|\\tikz\b/g);
    const diagrams = count(/\\begin\s*\{(?:tikzcd|xy|xymatrix|picture|pspicture|feynman|quantikz|circuitikz|forest|diagram)\}|\\xymatrix|\\begin\s*\{CD\}/g);
    const macros = count(/\\(?:newcommand|renewcommand|providecommand|DeclareMathOperator|def|let|newenvironment|DeclareRobustCommand|NewDocumentCommand)\b/g);
    const tables = count(/\\begin\s*\{(?:tabular[x*]?|tabulary|longtable|supertabular|tabu|NiceTabular|deluxetable\*?)\}/g);
    const algorithms = count(/\\begin\s*\{(?:algorithm\*?|algorithmic|algorithm2e|procedure|function|lstlisting|verbatim|minted|codebox|pseudocode)\}|\\lstinputlisting\b/g);
    const beamer = /\\documentclass\s*(\[[^\]]*\])?\s*\{beamer\}/.test(tex);
    if (kind === 'style') {
      if (beamer) return none;
      const styles = (paper.files || []).filter((f) => /\.(sty|cls)$/i.test(f)).length;
      return { tikz, diagrams, macros, styles, score: 25 * Math.min(styles, 4) + Math.min(macros, 300) / 2 };
    }
    if (kind === 'old') {
      const format = /\\documentclass\b/.test(tex) ? 'latex' : /\\documentstyle\b/.test(tex) ? 'latex209' : 'plain';
      const inputs = count(/\\input\s*\{?\s*(?:harvmac|phyzzx|amstex|amsppt|epsf|psfig|tables|lanlmac|mssymb|amssym\.def|amssym\.tex|macros?|jnl|reforder|eqnorder|revtex|aipproc|epsfig)\b/gi);
      const eps = count(/\\(?:epsfbox|epsffile|epsfig|psfig|psfigure|special\s*\{\s*psfile)\b|\.e?ps\s*\}/gi);
      const old = format === 'latex' ? 0 : 40;
      return { tikz, diagrams, macros, format, inputs, eps, score: old + 10 * Math.min(inputs, 4) + 2 * Math.min(eps, 20) + Math.min(macros, 300) / 3 };
    }
    if (kind === 'tables') {
      if (beamer) return none;
      return { tikz, diagrams, macros, tables, algorithms, score: 3 * Math.min(tables, 30) + 4 * Math.min(algorithms, 20) + Math.min(macros, 150) / 3 };
    }
    return { tikz, diagrams, macros, score: 3 * Math.min(tikz, 30) + 3 * Math.min(diagrams, 30) + Math.min(macros, 150) / 3 };
  } catch (e) {
    return none;
  }
}

/** Papers in the sets before this one, so a new set does not repeat them. */
function earlier(n) {
  const ids = new Set();
  for (let k = 1; k < n; k++) {
    const file = path.join(__dirname, k === 1 ? 'papers.json' : `papers-${k}.json`);
    if (fs.existsSync(file)) for (const p of JSON.parse(fs.readFileSync(file, 'utf8'))) ids.add(p.id);
  }
  return ids;
}

async function main() {
  const i = process.argv.indexOf('--set');
  const n = i > 0 ? Number(process.argv[i + 1]) : 1;
  const set = SETS[n];
  if (!set) throw new Error(`No set ${n}`);
  const log = (m) => process.stderr.write(m + '\n');
  const papers = set.known.map(([id, field, note]) => ({ id, field, note }));
  const have = earlier(n);
  for (const p of papers) have.add(p.id);
  for (const [field, cats] of Object.entries(set.categories)) {
    for (const cat of cats) {
      for (const [year, month] of set.periods || set.years.map((y) => [y, set.month])) {
        let best = null;
        let looked = 0;
        for (const c of await candidates(cat, year, month, set.candidates)) {
          if (have.has(c.id)) continue;
          const src = await fetchSource(c.id, { log });
          if (!src || src.kind !== 'tex') continue;
          const entry = { id: c.id, field, cat, year, title: c.title };
          if (set.take === 'first') { best = entry; break; }
          const d = await difficulty(c.id, src, set.score);
          if (set.score === 'tables') Object.assign(entry, { tables: d.tables, algorithms: d.algorithms, macros: d.macros });
          else if (set.score === 'style') Object.assign(entry, { month, styles: d.styles, macros: d.macros });
          else if (set.score === 'old') Object.assign(entry, { format: d.format, inputs: d.inputs, eps: d.eps, macros: d.macros });
          else Object.assign(entry, { tikz: d.tikz, diagrams: d.diagrams, macros: d.macros });
          if (!best || d.score > best.score) best = Object.assign(entry, { score: d.score });
          if (++looked >= set.tries) break;
        }
        if (!best) { log(`${cat} ${year}-${month}: nothing with a LaTeX source`); continue; }
        delete best.score;
        papers.push(best);
        have.add(best.id);
        const counts = Object.entries(best).filter(([k]) => ['format', 'tikz', 'diagrams', 'tables', 'algorithms', 'styles', 'inputs', 'eps', 'macros'].includes(k));
        log(`${cat} ${year}-${month}: ${best.id} ${best.title}${counts.length ? ` (${counts.map(([k, v]) => `${k} ${v}`).join(', ')})` : ''}`);
      }
    }
  }
  process.stdout.write(JSON.stringify(papers, null, 1) + '\n');
}

if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });

module.exports = { SETS, difficulty, candidates };
