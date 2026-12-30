# Render dashboard

`.github/workflows/render-dashboard.yml` opens arXiv papers every night in the
web viewer (`index.html?arxiv=<id>`, the same import path people use) in
headless Chromium and records:

- maths KaTeX could not render (undefined macros, parse errors),
- figures that are missing or did not load,
- diagrams shown as a placeholder and TikZ pictures only partly drawn,
- text commands the converter does not know (listed, but they do not make a paper fail),
- papers that never finished rendering (2 minutes) or took longer than 20 seconds.

## The library and the issues set

The papers live in two lists that change every night ([pool.js](pool.js)):

- **the library**: every paper that rendered cleanly;
- **the issues set**: every paper with issues or broken.

Each night the run opens the whole issues set and 100 papers drawn at random
from the library. Library papers not drawn for longest come first, so the
nights go round the whole library before any paper comes back. Before that,
when the issues set holds fewer than 100 papers, it is filled up to 195 with
new arXiv papers that have a LaTeX source: each from a random category of the
fixed sets below and a random month since 1998, one of the first ten papers
submitted then. After the night, papers of the issues set that render cleanly
move to the library, and drawn library papers that no longer do move to the
issues set (marked `from: "library"`). Papers without a LaTeX source leave for
good (`skip`). A paper whose source could not be downloaded that night is not
judged: it shows as not downloaded (not broken, not counted in the clean-render
rate, never a regression) and stays where it was with its last render kept;
the attempt is recorded (`tried`, `failures` in a row), so a library paper goes
to the back of the draw instead of taking the same slot every night.

The night builds a new pool from the fixed sets only when GitHub confirms the
`render-dashboard` branch is absent, or the branch was read and holds no
`pool.json`. If the branch cannot be read, or `pool.json` does not parse, the
run stops and publishes nothing.

The first night built both lists from the five fixed sets below and their last
results (900 clean papers, 52 with issues, 4 without a source).

The lists are in `pool.json` and the night's results in `results-issues.json`
and `results-library.json` on the `render-dashboard` branch;
[the dashboard page](https://klepo0.github.io/TeXglass/dashboard/) reads them
(the issues set by default, `?set=library` for the draw). Each results file
also says how big both lists are and which papers moved (`pool`). The draw is
compared with what the library said, so any drawn paper with problems shows as
worse: a regression. The old fixed sets' last results stay on the branch
(`results.json`, `results-2.json` … `results-5.json`, `?set=1` … `?set=5`).
Use the tested commit in each results file to match a report to the code it ran.
Each keeps its own history: the clean-render rate and median load time over time, newly broken
and newly fixed papers since the last run, how many papers have each kind of
failure, the macros, commands, figure types and packages affecting the most
papers, the slowest papers, and the clean-render rate by field and by year. The page can read another
results file with `?data=<url>`.

**Reading the timings.** Load time measures from viewer navigation until
the preview settles and PDF figures finish drawing, less the 1.5-second
quiet window. It is not time to first readable text or a live arXiv
download speed: the runner serves cached source archives to the browser.
Background preview changes can delay the settling point. Compare the same
set across runs; a slow load and a broken render are reported separately.

Paper sources are reused from the Actions cache when available. Uncached
papers are downloaded one at a time, three seconds apart. The cache is kept
under 3 GB: issues-set sources always stay; sources of papers no longer in the
pool go first, then library papers farthest from their next draw (the most
recently drawn first, never-drawn ones last). A pruned source is downloaded
again when its paper is next drawn.

## Running it yourself

```sh
npm install --no-save playwright && npx playwright install chromium
node dashboard/run.js --only 1907.00578,2609.02755 --shots /tmp/shots
```

To render tonight's issues set as the nightly run does:

```sh
git fetch origin render-dashboard && git show FETCH_HEAD:pool.json > /tmp/pool.json
node dashboard/pool.js list issues --pool /tmp/pool.json > /tmp/issues.json
node dashboard/run.js --set issues --list /tmp/issues.json --out /tmp/issues
```

Options: `--list <papers.json>` for any list of papers (`--set` then only names
the results), `--set <n>` for one of the fixed sets (`--set 2` reads `papers-2.json`), `--out <dir>` (default `dashboard/out`), `--prev <results.json>` to
compare with an earlier run, `--only <id,id>`, `--limit <n>`, `--timeout <seconds>`,
and `--shots <dir>` for a screenshot of each paper. Sources are cached in
`.dashboard-cache/` (or `$DASHBOARD_CACHE`). To view local results, serve the repository
(`npm start`) and open `/dashboard/index.html?data=out/results.json`.

## Numbering check

`.github/workflows/numbering.yml` runs [numbering.js](numbering.js) every
Saturday (and by hand: Actions → Numbering check → Run workflow, with the sets
to check). It builds each paper of the same five sets with pdfLaTeX (Ubuntu's
TeX Live, two passes, no PDF written, no shell escape), reads the number every
`\label` got and the numbers of the headings from the `.aux` file, and compares
them with `TeXglass.render()` of the same source. Results go to the
`render-dashboard` branch as `numbering.json` and `numbering-<n>.json`;
[the numbering page](https://klepo0.github.io/TeXglass/dashboard/numbering.html)
reads them (`?set=2` to `?set=5`, `?data=<url>` for another file).

Each paper gets one status: **same** (every number pdfLaTeX gave was compared
and agrees), **partial** (every number compared agrees, but some labels TeXglass
did not find, some numbers could not be compared, or TeXglass numbered
headings where pdfLaTeX's contents list none), **differs** (the numbers that
differ are listed, label by label, and headings in order; a heading counts as
the same only at the same level, so a subsection 1 is not the section 1),
**nolabels**, **nobuild** (pdfLaTeX could not build it here: a package not in
TeX Live, a file the authors left out, a TeX error or 2 minutes per pass; the
missing files are listed and counted, and these papers say nothing about
TeXglass), **nosource** and **error** (TeXglass failed). A paper pdfLaTeX built
with non-fatal errors is still compared and marked, since its PDF numbers may
be off too. Numbers are compared after dropping font commands, braces and
spacing (`\,`, `~`, thin spaces); a `\ref` inside a number is replaced by that
label's number; a number that is still TeX after that (a `\tag` written with
maths) is listed as not comparable, not as a difference. Labels pdfLaTeX's
packages make for themselves (`sub@…`, `…@cref`, `thmt@…`, `LastPage`) are
left out.

```sh
sudo apt-get install texlive-latex-extra texlive-science texlive-publishers texlive-fonts-extra texlive-plain-generic lmodern
node dashboard/numbering.js --set 4 --only 2501.00716 --out /tmp/num
```

Options as for `run.js` (`--set`, `--out`, `--prev`, `--only`, `--limit`,
`--timeout` per pdflatex pass), and `--jobs <n>` papers at once (default: up
to 4). Each paper runs in its own process, so one that hangs costs only itself.

## The fixed sets

Until 29 December 2026 the dashboard rendered five fixed sets of papers. They
seeded the library and the issues set, and the weekly numbering check still uses
them.

Set 1, `papers.json`, holds the papers that rendered badly when someone opened them,
plus, for each of 38 arXiv categories in maths, physics and computer science and
each of the years 2004, 2011, 2017, 2022 and 2026, the first paper submitted in
March that has a LaTeX source. `node dashboard/pick-corpus.js > dashboard/papers.json`
rebuilds the list, but keep it fixed so nights compare like with like; add a paper
that renders badly by hand, with a `note`.

Set 2, `papers-2.json` (195 papers, picked 2026-11-29), leans towards papers that
are hard to draw and repeats none of set 1. It covers 40 arXiv categories: 30 that
set 1 does not have (more maths, nuclear and lattice physics, optics, more computer
science, statistics, quantitative biology and finance, economics) and 10 where
diagrams are common (algebraic topology, category theory, logic in computer
science, …), each in 2008, 2014, 2019, 2023 and 2025. For each it looks at the
first three papers submitted in October that have a LaTeX source and takes the
one with the most TikZ pictures, other diagrams (tikz-cd, xy, picture, …) and
macros of its own; five slots had no paper with a LaTeX source. Each entry
records those counts (`tikz`, `diagrams`, `macros`).
`node dashboard/pick-corpus.js --set 2 > dashboard/papers-2.json` rebuilds it.

Set 3, `papers-3.json` (195 papers, picked 2026-12-12), leans towards tables,
algorithms and macro-heavy writing and repeats none of sets 1 and 2. It covers 39
arXiv categories, each in 2009, 2013, 2016, 2021 and 2024: maths again (number
theory, analysis, operator algebras, numerical analysis, …), physics the other
sets barely touch (astrophysics of galaxies and stars, materials, superconductors,
quantum gases, particle and nuclear experiments, chaos, atomic and plasma
physics, data analysis, gravity), computer science full of tables and pseudocode
(computational geometry, databases, networking, information retrieval, symbolic
computation, multi-agent systems, complexity, algorithms, cryptography) and applied
statistics, computational statistics, statistical finance and neuroscience. For
each it looks at the first three papers submitted in June that have a LaTeX
source and takes the one with the most tables, algorithms and code listings and
macros of its own; beamer slides are never taken. Each entry records those counts
(`tables`, `algorithms`, `macros`).
`node dashboard/pick-corpus.js --set 3 > dashboard/papers-3.json` rebuilds it.

Set 4, `papers-4.json` (195 papers, picked 2026-12-15), is recent mathematics as
authors write it today and repeats none of sets 1 to 3. It covers every maths
category (31 with mathematical physics) and 8 neighbours mathematicians read
(exactly solvable systems, high-energy theory, gravity, information theory,
complexity, discrete maths, logic in computer science, mathematical finance),
each in January and July 2025 and January, May and September 2026. For each it
looks at the first three papers that have a LaTeX source and takes the one that
brings the most .sty and .cls files of its own and defines the most macros
(those files' macros included); beamer slides are never taken. Each entry
records its month and those counts (`styles`, `macros`).
`node dashboard/pick-corpus.js --set 4 > dashboard/papers-4.json` rebuilds it.

Set 5, `papers-5.json` (176 papers, picked 2026-12-19), goes back to arXiv's early years and
repeats none of sets 1 to 4: November 1995, 1997, 1999, 2001 and 2003, in 14
maths categories (with the old archives such as alg-geom, dg-ga and funct-an
that now map to them), 20 in physics and 5 in computer science. For each it
looks at the first three papers with a TeX source and takes the one written
most the old way: plain TeX or LaTeX 2.09 (`\documentstyle`) over LaTeX 2e,
macro packages read with `\input` (harvmac, phyzzx, amstex, epsf, …), EPS
figures and macros of its own. Early years have fewer papers, so some maths
slots stay empty. Each entry records those counts (`format`, `inputs`, `eps`,
`macros`). `node dashboard/pick-corpus.js --set 5 > dashboard/papers-5.json`
rebuilds it.

A new fixed set goes in `papers-<n>.json`, with its own entry in `pick-corpus.js`
(its categories then also feed the new papers of the issues set).
