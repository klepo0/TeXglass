#!/usr/bin/env node
'use strict';
/*
 * The render dashboard's papers, kept in two parts that change every night:
 *
 * - the library: every paper that rendered cleanly. Each night 100 of them are
 *   drawn at random (papers not drawn for the longest come first, so the nights
 *   go round the whole library before any paper comes back) to catch
 *   regressions;
 * - the issues set: every paper with issues or broken. It is rendered every
 *   night. When it holds fewer than 100 papers, new arXiv papers fill it up to
 *   195 first.
 *
 * After the night, papers of the issues set that now render cleanly move to the
 * library, and drawn library papers that no longer do move to the issues set.
 * Papers without a LaTeX source leave the pool for good.
 *
 * The pool lives in pool.json on the render-dashboard branch. The first night
 * builds it from the five fixed sets (papers.json, papers-2.json … papers-5.json)
 * and their last results.
 *
 *   node dashboard/pool.js plan   --prev <dir> --out <dir> [--max-new n]   # before rendering
 *   node dashboard/pool.js update --pool <dir>/pool.json --issues <results.json> --draw <results.json> --out <dir>
 *   node dashboard/pool.js prune  --pool <pool.json> [--max-gb 3]
 *   node dashboard/pool.js list   issues|library --pool <pool.json>  # a paper list for run.js --list
 */
const fs = require('fs');
const path = require('path');

const ISSUES_MIN = 100; // fill the issues set up when it holds fewer than this
const ISSUES_TARGET = 195; // … up to this many papers
const DRAW = 100; // library papers rendered each night

// --- parts of the pool ---

/** The field a category belongs to, as the fixed sets name them. */
function fieldOf(cat) {
  const c = String(cat || '');
  if (/^math(\.|$)/.test(c) && c !== 'math-ph') return 'maths';
  if (/^cs\./.test(c)) return 'cs';
  if (/^(stat|q-bio|q-fin|econ|eess)\b/.test(c)) return 'other';
  return 'physics';
}

/** The fields a pool entry keeps of a corpus entry. */
function entryOf(p, extra) {
  const e = { id: p.id, field: p.field || fieldOf(p.cat) };
  for (const k of ['cat', 'year', 'title', 'note']) if (p[k] != null && p[k] !== '') e[k] = p[k];
  return Object.assign(e, extra || {});
}

/**
 * The first pool, from the fixed sets and their last results.
 * sets: [{ papers: [corpus entry], results: results.json or null }].
 * Clean papers go to the library, papers with issues, broken ones and papers
 * that have no results yet to the issues set; papers without a LaTeX source are
 * skipped. Also returns the last results of the issues-set papers, so the first
 * night can show what changed.
 */
function seed(sets, date) {
  const pool = { updated: date, library: [], issues: [], skip: [] };
  const last = [];
  const seen = new Set();
  for (const { papers, results } of sets) {
    const got = new Map(((results && results.papers) || []).map((p) => [p.id, p]));
    for (const p of papers) {
      if (seen.has(p.id)) continue;
      seen.add(p.id);
      const r = got.get(p.id);
      if (r && r.status === 'nosource') { pool.skip.push(p.id); continue; }
      if (r && r.status === 'ok') pool.library.push(entryOf(p, { since: r.since || date, ms: r.ms }));
      else {
        pool.issues.push(entryOf(p, { since: (r && r.since) || date }));
        if (r) last.push(r);
      }
    }
  }
  return { pool, last };
}

/** Every id the pool knows, so new papers are new. */
function known(pool) {
  return new Set([].concat(pool.library, pool.issues).map((e) => e.id).concat(pool.skip || []));
}

/** How many new papers the issues set needs tonight: none, or enough to reach 195. */
function shortfall(pool) {
  return pool.issues.length < ISSUES_MIN ? ISSUES_TARGET - pool.issues.length : 0;
}

/** When a library paper was last drawn, rendered or not ('' for never). */
const lastTry = (e) => e.tried || e.drawn || '';

/**
 * Tonight's library papers: n at random, never-drawn and longest-undrawn first.
 * rng: () => [0, 1).
 */
function draw(pool, n, rng) {
  rng = rng || Math.random;
  const lib = pool.library.slice();
  for (let i = lib.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [lib[i], lib[j]] = [lib[j], lib[i]];
  }
  // Array sort is stable, so papers last drawn the same night stay shuffled.
  lib.sort((a, b) => lastTry(a).localeCompare(lastTry(b)));
  return lib.slice(0, Math.min(n, lib.length));
}

/** Results to compare tonight's draw with: every drawn paper was clean (a paper not downloaded is not judged). */
function drawPrev(list, history) {
  return {
    papers: list.map((e) => ({ id: e.id, status: 'ok', problems: {}, counts: {}, ms: e.ms == null ? null : e.ms, since: e.since })),
    history: history || [],
  };
}

/**
 * The issues set's last results, plus the last library-draw result of each paper
 * that moved from the library to the issues set, so fixing it shows as better,
 * not new. The issues set's own history is kept.
 */
function withLibraryBaselines(issuesPrev, pool, libPrev) {
  const moved = new Set(pool.issues.filter((e) => e.from === 'library').map((e) => e.id));
  const extra = ((libPrev && libPrev.papers) || []).filter((p) => moved.has(p.id));
  if (!extra.length) return issuesPrev;
  const base = issuesPrev || { papers: [], history: [] };
  const have = new Set((base.papers || []).map((p) => p.id));
  return Object.assign({}, base, { papers: (base.papers || []).concat(extra.filter((p) => !have.has(p.id))) });
}

// --- after the night ---

/**
 * Moves papers by tonight's results: clean issues-set papers to the library,
 * drawn library papers with problems to the issues set, papers without a source
 * out of the pool. A paper whose source could not be downloaded tonight
 * (unavailable) stays where it was with its last render (drawn, ms) kept; its
 * attempt is recorded (tried, and failures in a row), so a library paper goes to
 * the back of the draw and does not take the same slot every night. Returns { pool, moves: { toLibrary, toIssues, dropped } } (ids).
 */
function update(pool, issuesResults, drawResults, date) {
  const next = { updated: date, library: pool.library.slice(), issues: pool.issues.slice(), skip: (pool.skip || []).slice() };
  const moves = { toLibrary: [], toIssues: [], dropped: [] };
  const take = (list, id) => {
    const i = list.findIndex((e) => e.id === id);
    return i < 0 ? null : list.splice(i, 1)[0];
  };
  const drop = (list, p) => {
    if (!take(list, p.id)) return;
    next.skip.push(p.id);
    moves.dropped.push(p.id);
  };
  const missed = (list, p) => {
    const e = list.find((x) => x.id === p.id);
    if (e) Object.assign(e, { tried: date, failures: (e.failures || 0) + 1 });
  };
  for (const p of (issuesResults && issuesResults.papers) || []) {
    if (p.unavailable) { missed(next.issues, p); continue; }
    if (p.status === 'nosource') { drop(next.issues, p); continue; }
    if (p.status !== 'ok') continue;
    const e = take(next.issues, p.id);
    if (!e) continue;
    for (const k of ['added', 'tried', 'failures']) delete e[k];
    delete e.from;
    next.library.push(Object.assign(e, { since: date, drawn: date, ms: p.ms }));
    moves.toLibrary.push(p.id);
  }
  for (const p of (drawResults && drawResults.papers) || []) {
    if (p.unavailable) { missed(next.library, p); continue; }
    if (p.status === 'nosource') { drop(next.library, p); continue; }
    const e = next.library.find((x) => x.id === p.id);
    if (!e) continue;
    for (const k of ['tried', 'failures']) delete e[k];
    if (p.status === 'ok') { Object.assign(e, { drawn: date, ms: p.ms }); continue; }
    take(next.library, p.id);
    delete e.drawn;
    delete e.ms;
    next.issues.push(Object.assign(e, { since: date, from: 'library' }));
    moves.toIssues.push(p.id);
  }
  return { pool: next, moves };
}

/** The pool's numbers for a results file: sizes and tonight's moves. */
function poolInfo(pool, moves, added) {
  return {
    library: pool.library.length,
    issues: pool.issues.length,
    added: added || [],
    toLibrary: moves.toLibrary,
    toIssues: moves.toIssues,
    dropped: moves.dropped,
  };
}

/** Adds the pool's numbers to a night's results and to its newest history entry. */
function stamp(results, info) {
  results.pool = info;
  const h = results.history || [];
  if (h.length) h[h.length - 1].pool = { library: info.library, issues: info.issues, added: info.added.length, toLibrary: info.toLibrary.length, toIssues: info.toIssues.length };
  return results;
}

/**
 * Which cached sources to delete to keep the cache under maxBytes: issues-set
 * papers always stay. Sources of papers no longer in the pool go first, then
 * library papers farthest from their next draw: the most recently drawn first,
 * never-drawn ones last (they come next). A deleted source is downloaded again,
 * politely, when its paper is next drawn.
 * sizes: Map id -> bytes on disk.
 */
function pruneList(pool, sizes, maxBytes) {
  let total = [...sizes.values()].reduce((a, b) => a + b, 0);
  const keep = new Set(pool.issues.map((e) => e.id));
  const order = new Map(pool.library.map((e) => [e.id, lastTry(e)]));
  const victims = [...sizes.keys()].filter((id) => !keep.has(id))
    .sort((a, b) => (order.has(a) ? 1 : 0) - (order.has(b) ? 1 : 0) || (order.get(b) || '').localeCompare(order.get(a) || ''));
  const out = [];
  for (const id of victims) {
    if (total <= maxBytes) break;
    total -= sizes.get(id);
    out.push(id);
  }
  return out;
}

// --- new papers from arXiv ---

/**
 * n new papers with a LaTeX source, none already in `have`: a random category
 * of the fixed sets, a random month since 1998, and a random one of the first
 * ten papers submitted then. Asks arXiv politely (3 s between requests).
 * Failed searches and sources that never come count as failures: 10 in a row,
 * or an hour in all (deps.budgetMs), end the search with what was found.
 * deps: { candidates(cat, year, month, max), fetchSource(id), rng, now, log, clock, budgetMs }.
 */
async function pickNew(n, have, deps) {
  const rng = deps.rng || Math.random;
  const now = new Date(deps.now || Date.now());
  const log = deps.log || (() => {});
  const cats = [];
  for (const set of Object.values(deps.sets)) for (const list of Object.values(set.categories)) for (const c of list) if (!cats.includes(c)) cats.push(c);
  const out = [];
  const seen = new Set(have);
  const lastYear = now.getUTCFullYear();
  let errors = 0;
  const clock = deps.clock || Date.now;
  const until = clock() + (deps.budgetMs || 60 * 60 * 1000); // at most an hour, so the night still renders
  for (let tries = 0; out.length < n && tries < n * 4 && errors < 10; tries++) {
    if (clock() > until) { log(`Stopped looking for new papers after ${Math.round((deps.budgetMs || 3600000) / 60000)} minutes`); break; }
    const cat = cats[Math.floor(rng() * cats.length)];
    const year = 1998 + Math.floor(rng() * (lastYear - 1998 + 1));
    const months = year === lastYear ? Math.max(1, now.getUTCMonth()) : 12; // whole months only
    const month = String(1 + Math.floor(rng() * months)).padStart(2, '0');
    // arXiv being unreachable must not stop the night: keep what was found and
    // render the rest of the pool (10 failures in a row end the search).
    let list, src;
    try { list = (await deps.candidates(cat, year, month, 10)).filter((c) => !seen.has(c.id)); } catch (e) { errors++; log(`arXiv search failed: ${e.message}`); continue; }
    if (!list.length) continue;
    const c = list[Math.floor(rng() * list.length)];
    seen.add(c.id);
    try { src = await deps.fetchSource(c.id); } catch (e) { errors++; log(`${c.id}: ${e.message}`); continue; }
    // null: arXiv did not send it (retries used up, or an HTTP error), a failure;
    // a PDF- or PostScript-only paper is an answer, just not one we can use.
    if (!src) { errors++; log(`${c.id}: no source from arXiv`); continue; }
    errors = 0;
    if (src.kind !== 'tex') continue;
    out.push({ id: c.id, field: fieldOf(cat), cat, year, title: c.title });
    log(`new ${out.length}/${n}: ${c.id} ${cat} ${year}-${month} ${c.title}`);
  }
  return out;
}

// --- command line ---

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return null; } };
/** A JSON file, or null only when it is not there: a file that does not parse is an error. */
function readIfThere(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  try { return JSON.parse(text); } catch (e) { throw new Error(`${file} is not valid JSON (${e.message}); not starting a new pool over it`); }
}

/**
 * The pool to start the night from. prev/branch says what the workflow found:
 * 'fetched' (the render-dashboard branch was read; its files are in prev) or
 * 'absent' (the branch is not there). Only when the branch is confirmed absent,
 * or was read and holds no pool.json, is a new pool built from the fixed sets;
 * anything else (no prev/branch, so the fetch failed, or a pool.json that does
 * not parse) throws, so a night never replaces the pool it could not read.
 * sets: () => [{ papers, results }] for seed().
 */
function loadPool(prev, sets, date) {
  let state = null;
  try { state = fs.readFileSync(path.join(prev, 'branch'), 'utf8').trim(); } catch (e) { /* no state written: the fetch did not finish */ }
  if (state !== 'fetched' && state !== 'absent') throw new Error(`The render-dashboard branch was not read (${path.join(prev, 'branch')}: ${state || 'missing'}); not starting a new pool`);
  const pool = state === 'fetched' ? readIfThere(path.join(prev, 'pool.json')) : null;
  if (pool) {
    if (!Array.isArray(pool.library) || !Array.isArray(pool.issues)) throw new Error('pool.json has no library or issues list; not starting a new pool over it');
    return { pool, seeded: false, last: null };
  }
  const s = seed(sets(), date);
  return { pool: s.pool, seeded: true, last: s.last };
}
const writeJson = (file, v) => fs.writeFileSync(file, JSON.stringify(v));

function args(v) {
  const a = { _: [] };
  for (let i = 0; i < v.length; i++) {
    if (v[i].startsWith('--')) a[v[i].slice(2)] = v[++i];
    else a._.push(v[i]);
  }
  return a;
}

/** Tonight's lists: the issues set (topped up from arXiv when short) and the library draw. */
async function plan(a) {
  const date = new Date().toISOString();
  const prev = a.prev;
  fs.mkdirSync(a.out, { recursive: true });
  const { corpusFile } = require('./run.js');
  const sets = () => [1, 2, 3, 4, 5].map((n) => ({
    papers: readJson(corpusFile(n)) || [],
    results: readIfThere(path.join(prev, n === 1 ? 'results.json' : `results-${n}.json`)),
  }));
  const loaded = loadPool(prev, sets, date);
  const pool = loaded.pool;
  let issuesPrev = readIfThere(path.join(prev, 'results-issues.json'));
  if (loaded.seeded) {
    if (!issuesPrev) issuesPrev = { papers: loaded.last, history: [] };
    console.log(`New pool from the fixed sets: ${pool.library.length} in the library, ${pool.issues.length} in the issues set.`);
  }
  let downloaded = 0;
  const need = Math.min(shortfall(pool), a['max-new'] == null ? Infinity : Number(a['max-new'])); // --max-new: for trying it out
  let added = [];
  if (need) {
    const { candidates, SETS } = require('./pick-corpus.js');
    const { fetchSource } = require('./sources.js');
    const log = (m) => console.log(m);
    added = await pickNew(need, known(pool), {
      sets: SETS, log,
      candidates: (cat, year, month, max) => candidates(cat, year, month, max, { strict: true }),
      fetchSource: (id) => fetchSource(id, { log, onDownload: () => downloaded++ }),
    });
    for (const p of added) pool.issues.push(entryOf(p, { since: date, added: date }));
    console.log(`Issues set had ${pool.issues.length - added.length}; added ${added.length} new arXiv papers.`);
  }
  const list = draw(pool, DRAW);
  writeJson(path.join(a.out, 'pool.json'), pool);
  writeJson(path.join(a.out, 'added.json'), added.map((p) => p.id));
  writeJson(path.join(a.out, 'issues.json'), pool.issues);
  writeJson(path.join(a.out, 'draw.json'), list);
  const libPrev = readIfThere(path.join(prev, 'results-library.json'));
  issuesPrev = withLibraryBaselines(issuesPrev, pool, libPrev);
  if (issuesPrev) writeJson(path.join(a.out, 'issues-prev.json'), issuesPrev);
  writeJson(path.join(a.out, 'draw-prev.json'), drawPrev(list, libPrev && libPrev.history));
  console.log(`Tonight: ${pool.issues.length} papers in the issues set, ${list.length} of ${pool.library.length} library papers.`);
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `downloaded=${downloaded}\n`);
}

/** Moves papers by tonight's results and writes pool.json and the two results files. */
function finish(a) {
  const date = new Date().toISOString();
  const pool = readIfThere(a.pool);
  if (!pool) throw new Error(`No planned pool at ${a.pool}`);
  const issues = readJson(a.issues);
  const drawn = readJson(a.draw);
  const added = readJson(path.join(path.dirname(a.pool), 'added.json')) || [];
  const { pool: next, moves } = update(pool, issues, drawn, date);
  const info = poolInfo(next, moves, added);
  fs.mkdirSync(a.out, { recursive: true });
  writeJson(path.join(a.out, 'pool.json'), next);
  if (issues) writeJson(path.join(a.out, 'results-issues.json'), stamp(issues, info));
  if (drawn) writeJson(path.join(a.out, 'results-library.json'), stamp(drawn, info));
  console.log(`Library ${info.library}, issues set ${info.issues}: ${info.added.length} new from arXiv, ${info.toLibrary.length} to the library, ${info.toIssues.length} from the library to the issues set, ${info.dropped.length} without a source dropped.`);
}

/** Deletes cached sources of library papers until the cache is under --max-gb. */
function prune(a) {
  const { CACHE } = require('./sources.js');
  const pool = readJson(a.pool);
  if (!pool || !fs.existsSync(CACHE)) return;
  const sizes = new Map();
  for (const f of fs.readdirSync(CACHE)) {
    if (!f.endsWith('.src')) continue;
    sizes.set(f.slice(0, -4).replace(/_/g, '/'), fs.statSync(path.join(CACHE, f)).size);
  }
  const gone = pruneList(pool, sizes, Number(a['max-gb'] || 3) * 1e9);
  for (const id of gone) {
    const stem = path.join(CACHE, id.replace(/\//g, '_'));
    for (const ext of ['.src', '.json']) fs.rmSync(stem + ext, { force: true });
  }
  console.log(`Cache: ${sizes.size} sources, ${gone.length} library sources removed.`);
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `pruned=${gone.length}\n`);
}

async function main() {
  const a = args(process.argv.slice(2));
  const cmd = a._[0];
  if (cmd === 'plan') return plan(a);
  if (cmd === 'update') return finish(a);
  if (cmd === 'prune') return prune(a);
  if (cmd === 'list') {
    const pool = readJson(a.pool);
    if (!pool || !['issues', 'library'].includes(a._[1])) throw new Error('Usage: pool.js list issues|library --pool pool.json');
    process.stdout.write(JSON.stringify(pool[a._[1]], null, 1) + '\n');
    return;
  }
  throw new Error('Usage: pool.js plan|update|prune|list (see the top of dashboard/pool.js)');
}

if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });

module.exports = { ISSUES_MIN, ISSUES_TARGET, DRAW, fieldOf, entryOf, seed, loadPool, readIfThere, known, shortfall, draw, drawPrev, withLibraryBaselines, update, poolInfo, stamp, pruneList, pickNew };
