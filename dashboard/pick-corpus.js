#!/usr/bin/env node
'use strict';
/*
 * Picks a render dashboard corpus once. The result is then kept fixed so runs
 * compare like with like; run again only to rebuild a list:
 *
 *   node dashboard/pick-corpus.js > dashboard/papers.json          # set 1
 *   node dashboard/pick-corpus.js --set 2 > dashboard/papers-2.json # set 2
 *
 * Set 1: for each arXiv category and year, the first paper submitted in March
 * that has a LaTeX source, plus papers that rendered badly when someone opened
 * them.
 * Set 2: other categories and years, papers submitted in October, and of the
 * first few with a LaTeX source the one with the most TikZ, diagrams and
 * macros of its own, so the set leans towards the papers that are hard to draw.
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
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const UA = 'TeXglass-render-dashboard/1 (+https://github.com/klepo0/TeXglass)';

async function candidates(cat, year, month, max) {
  const q = `cat:${cat} AND submittedDate:[${year}${month}010000 TO ${year}${month}312359]`;
  const url = `https://export.arxiv.org/api/query?search_query=${encodeURIComponent(q)}&sortBy=submittedDate&sortOrder=ascending&max_results=${max}`;
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(url, { headers: { 'user-agent': UA } });
    await sleep(3000);
    if (!res.ok) continue;
    const xml = await res.text();
    return [...xml.matchAll(/<entry>[\s\S]*?<id>https?:\/\/arxiv\.org\/abs\/([^<]+?)(v\d+)?<\/id>[\s\S]*?<title>([\s\S]*?)<\/title>/g)]
      .map((m) => ({ id: m[1], title: m[3].replace(/\s+/g, ' ').trim() }));
  }
  return [];
}

/** How hard a paper looks to draw: TikZ pictures, other diagrams and the macros it defines. */
async function difficulty(id, src) {
  try {
    const bytes = fs.readFileSync(src.file);
    const paper = await Arxiv.importPaper(id, { fetch: async () => new Response(bytes, { headers: { 'content-type': src.type || 'application/gzip' } }) });
    const tex = paper.source.replace(/(^|[^\\])%.*$/gm, '$1');
    const count = (re) => (tex.match(re) || []).length;
    const tikz = count(/\\begin\s*\{tikzpicture\}|\\tikz\b/g);
    const diagrams = count(/\\begin\s*\{(?:tikzcd|xy|xymatrix|picture|pspicture|feynman|quantikz|circuitikz|forest|diagram)\}|\\xymatrix|\\begin\s*\{CD\}/g);
    const macros = count(/\\(?:newcommand|renewcommand|providecommand|DeclareMathOperator|def|let|newenvironment|DeclareRobustCommand|NewDocumentCommand)\b/g);
    return { tikz, diagrams, macros, score: 3 * Math.min(tikz, 30) + 3 * Math.min(diagrams, 30) + Math.min(macros, 150) / 3 };
  } catch (e) {
    return { tikz: 0, diagrams: 0, macros: 0, score: 0 };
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
      for (const year of set.years) {
        let best = null;
        let looked = 0;
        for (const c of await candidates(cat, year, set.month, set.candidates)) {
          if (have.has(c.id)) continue;
          const src = await fetchSource(c.id, { log });
          if (!src || src.kind !== 'tex') continue;
          const entry = { id: c.id, field, cat, year, title: c.title };
          if (set.take === 'first') { best = entry; break; }
          const d = await difficulty(c.id, src);
          Object.assign(entry, { tikz: d.tikz, diagrams: d.diagrams, macros: d.macros });
          if (!best || d.score > best.score) best = Object.assign(entry, { score: d.score });
          if (++looked >= set.tries) break;
        }
        if (!best) { log(`${cat} ${year}: nothing with a LaTeX source`); continue; }
        delete best.score;
        papers.push(best);
        have.add(best.id);
        log(`${cat} ${year}: ${best.id} ${best.title}${best.tikz != null ? ` (tikz ${best.tikz}, diagrams ${best.diagrams}, macros ${best.macros})` : ''}`);
      }
    }
  }
  process.stdout.write(JSON.stringify(papers, null, 1) + '\n');
}

if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });

module.exports = { SETS, difficulty };
