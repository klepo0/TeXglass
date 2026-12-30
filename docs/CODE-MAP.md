# Code map

Where each part of TeXglass lives, so a function can be found and changed
without reading whole files. The user guide is [GUIDE.md](GUIDE.md); how to
build, test and release is in [CONTRIBUTING.md](../CONTRIBUTING.md).

`test/code-map.test.js` checks that every source file is listed here (every
`.js` file outside dependencies, vendored code, builds, tests and
`vscode/shared/`, among the files git tracks), and that long files stay
split into named sections (see [Finding your way inside a
file](#finding-your-way-inside-a-file)).

## Where to look for…

| To change… | Look in |
| --- | --- |
| How a LaTeX command, environment or package renders | `src/texglass.js` (the `Renderer`: `command`, `environment`, `displayMath`) |
| Section, theorem, equation, figure or footnote numbers (to match the PDF) | `src/texglass.js`: "counters" (`step`, `fmt`, `refNum`), class defaults in `documentclass`, `section`, `theorem`, `numberRow`; `test/numbering.test.js`; check against pdfLaTeX with `dashboard/numbering.js` |
| A maths macro KaTeX lacks (`\abs`, `\SI`, `\llbracket`…) | `src/texglass.js`, `MATH_MACROS` and the "KaTeX macros" sections |
| tikzcd, xymatrix, diagrams.sty, TikZ, pgfplots, `picture` | `src/tikz.js` (parsing), `src/diagrams.js` (layout and drawing in the page) |
| A toolbar button, dialog or menu of the web viewer | `index.html` (markup), `app.js` (behaviour), `styles.css` |
| Which toolbar buttons move into the … menu (phones; one row on laptops) | `app.js` ("phones and tablets", "laptop widths: keep the toolbar on one row") |
| The notation hover, notation index, dependency map | `src/insight.js` |
| Margin notes, highlights, the selection bar | `src/margin.js` |
| Pins, pin sets, Read pinned items | `src/pins.js`, `src/pick.js`, pin sets in `src/insight.js` |
| Notes sync, encryption, export/import | `src/notes-sync.js`; the dialog in `app.js` ("syncing notes") |
| Where a paper reopens (the place it was left, per screen) | `app.js` ("where the reader left off"); `texglass:places` in `src/screenprefs.js` `KEYS` |
| Settings switches (reading aids on or off) | `src/features.js`; the panel in `app.js` ("settings") |
| Opening papers: arXiv, GitHub, local files, archives | `src/arxiv.js`, `src/github.js`, `src/local.js`; the Open dialog in `app.js` |
| Find bar, Go to, search by use | `src/find.js`; search by use in `src/insight.js` |
| The VS Code preview | `vscode/extension.js` (extension host), `vscode/media/preview.js` (inside the webview) |
| The browser extension and Overleaf panel | `browser/src/`, built by `browser/build.js` |
| Offline caching of the web viewer | `sw.js` (`PRECACHE` lists every file the page loads) |
| An app hosting the viewer (FlexTeX): its API and source-pane sync | `app.js`, sections "a host's own source pane beside the preview" and "an API for apps that host the viewer" (`window.TeXglassViewer`) |
| The AI assistant's tools | `src/agent-tools.js` (one entry per tool), `src/assistant.js` (chat) |

## Finding your way inside a file

Long files are split into sections, each opened by a comment line:

```js
  // --- reading progress ---------------------------------------------------------
```

Very large files also have a few banner comments for their main parts:

```js
  // ---------------------------------------------------------------------------
  // The renderer (one instance per pass)
  // ---------------------------------------------------------------------------
```

To list a file's sections with their line numbers:

```sh
grep -n -- '// ---' app.js
```

Most editors show the same list in their outline or "Go to symbol" view
(<kbd>Ctrl+Shift+O</kbd> in VS Code). When you add code, put it in the section
it belongs to; when a new feature needs a section, open one with a
`// --- name ---` line. In files over 1000 lines, no stretch of more than 600
lines may go without a section line (the test checks this).

The browser pages load each file on its own, without a bundler, so files talk
through one global each (`window.TeXglassMargin`, `window.TeXglassInsight`…),
and tiny helpers such as `escapeHtml` are repeated in each file on purpose
rather than shared.

## The converter

Shared by the web viewer, the CLI, the VS Code extension and the browser
extension. It has no dependencies besides KaTeX.

- `src/texglass.js` — LaTeX to HTML. Main parts, in order: small helpers
  (reading arguments, maths fix-ups, `MATH_MACROS` for KaTeX), tables of known
  commands, the `Renderer` class (counters, references, maths through KaTeX,
  the main loop, `command`, sectioning, `environment`, `displayMath`,
  pictures in maths, equation numbers), more helpers, TeX conditionals and the
  public API (`TeXglass.render`).
- `src/tikz.js` — diagrams, part 1: tikzcd, xymatrix, diagrams.sty, a subset
  of TikZ, LaTeX's `picture` environment and pgfplots, parsed to HTML for
  `src/diagrams.js`.
- `src/diagrams.js` — diagrams, part 2: lays out and draws in the page what
  `src/tikz.js` emitted.
- `src/bib.js` — BibTeX and biber `.bbl` into a bibliography TeXglass renders.
- `src/eps.js` — EPS figures as SVG.
- `src/pdf.js` — PDF figures as images.
- `src/render-worker.js` — runs the converter off the main thread.
- `src/texfallback.js` — draws what TeXglass cannot with the reader's own LaTeX.
- `src/texfallback-node.js` — the Node half of that, for VS Code and FlexTeX.

## The web viewer

`index.html` is the page; `styles.css` its stylesheet; `sw.js` the offline
cache. There is no build step: GitHub Pages serves the repository root.

- `app.js` — the viewer itself: rendering, Contents, zoom, folding, in-place
  editing, opening and saving, export, the phone layout, the reader's notes,
  syncing notes, My library, share, print, reference and citation previews,
  settings, the tour, themes, the AI assistant, arXiv import and search,
  GitHub, AI preprints, comparing versions, and `window.TeXglassViewer` for
  apps that host the viewer (FlexTeX). Its sections are listed by
  `grep -n -- '// ---' app.js`.
- `sw.js` — offline cache; every file the page loads goes in `PRECACHE`.

Reading aids (also used by the VS Code preview and the browser extension
unless noted):

- `src/insight.js` — notation on hover, the notation index, the dependency
  map, pin sets, "What does this use?", search by use.
- `src/margin.js` — the margin column: `\marginpar`/`\todo` and the reader's
  highlights and notes, the selection bar.
- `src/pins.js` — the pin button and Pins tab.
- `src/pick.js` — Read pinned items (show only the pinned results).
- `src/collections.js` — pins gathered from several papers.
- `src/progress.js` — reading progress on results.
- `src/steps.js` — step through a proof.
- `src/hypotheses.js` — hypothesis checker in previews of cited results.
- `src/cite.js` — citation previews (DataCite, Crossref).
- `src/cited.js` — previews of results cited from other papers.
- `src/mentions.js` — where a reference is cited.
- `src/find.js` — find bar and Go to.
- `src/params.js` — live parameter sliders (texglass.sty `\tgparam`).
- `src/copytex.js` — click a formula to copy its LaTeX.
- `src/popover.js` — keeps hover popovers inside the window.
- `src/scroll.js` — scrolling to an element, Back/Forward history.
- `src/blockheights.js` — keeps the scrollbar steady on long papers.
- `src/widemath.js` — wide formulas reachable from the keyboard.
- `src/zoom.js` — zooming the document.
- `src/textwidth.js` — the reader's own text width.
- `src/contrast.js` — the contrast setting.
- `src/features.js` — Settings: reading aids on or off.
- `src/screenprefs.js` — settings remembered per kind of screen.
- `src/touch.js` — swipes for the phone layout's drawers.
- `src/coach.js` — the first-run tour.
- `src/diff.js` — comparing two versions of a paper.
- `src/editor.js` — syntax colouring and completion for the source editor.

Notes, library and sync:

- `src/notes-sync.js` — notes as a file, and sync through a private gist,
  with end-to-end encryption.
- `src/library.js` — bookmarks and papers saved for offline reading.

Opening papers:

- `src/arxiv.js` — import a paper's source from arXiv.
- `src/github.js` — open files from GitHub repositories.
- `src/local.js` — open a .tex file or folder from this computer.
- `src/openai-math.js` — OpenAI's math preprints.
- `src/ai-preprints.js` — the catalogue of AI companies' math preprints.

Export and sharing:

- `src/export.js` — a standalone HTML page.
- `src/reader.js` — reading tools inside an exported page.
- `src/epub.js` — EPUB e-books.
- `src/share.js` — share links.

Writing and drawing:

- `src/scratchpad.js` — the scratch pad beside the paper.
- `src/handfont.js` — make a handwriting font (… menu → Your handwriting), or load a font file, for the handwritten look.
- `src/slidebuilder.js` — the slide builder.
- `src/outline.js` — slide outlines.

The Claude plugin:

- `plugins/sync-version.js` — keeps the Claude plugin (plugins/texglass) on the npm package's version; the Release workflow runs it.

The TeXnotes plugin:

- `texnotes-plugin/plugin.js` — the plugin's own code: reads a paper from the notebook and draws it.
- `texnotes-plugin/build.js` — makes the one-file plugin (KaTeX, the converter, the stylesheet, plugin.js).

AI:

- `src/assistant.js` — the built-in AI assistant (chat, providers).
- `src/agent-tools.js` — what the assistant can do: one entry per tool.
- `src/askai.js` — askAI: a prompt about a passage for a chatbot.
- `src/mcp-link.js` — the viewer's end of `texglass mcp`.
- `src/mcp-cli.js` — `texglass mcp`, the MCP server for AI apps.
- `src/mcp-bridge.js` — the WebSocket link between the two.
- `src/mcp-server.js` — the MCP JSON-RPC messages.

Other:

- `src/stats.js` — the visitor counter (public viewer only).

## Command line

- `bin/texglass.js` — `texglass paper.tex`: HTML or EPUB from the command line.
- `bin/serve.js` — `npm start`: a static server for the viewer.

## VS Code extension

`npm run copy-shared` copies the converter and stylesheet into
`vscode/shared/`; don't edit the copies.

- `vscode/extension.js` — the extension: conversion, notes on every machine,
  clearing notes, the handwriting font, the preview panel (notes, the webview
  page, comparing versions, the project's files, messages, editing in the
  preview, keeping preview and editor in step), HTML export and activation.
- `vscode/media/preview.js` — the script inside the preview webview.
- `vscode/convert.js` — LaTeX to the preview's HTML blocks.
- `vscode/render-worker.js` — conversion in a worker thread.
- `vscode/project.js` — pulls a project's `\input` and `\include` files together.
- `vscode/images.js` — finds the image file for `\includegraphics`.
- `vscode/settings-menu.js` — the preview's … menu of settings.
- `vscode/ink.js` — SVG filters for the realistic ink look.
- `vscode/vfs.js` — synchronous file code over github.dev's file system.

Build scripts, run with `npm run …` inside `vscode/`:

- `vscode/scripts/copy-shared.js` — copies the converter, stylesheet and
  other shared files into `vscode/shared/`.
- `vscode/scripts/build-web.js` — bundles the github.dev/vscode.dev version
  into one file in `vscode/dist/`.
- `vscode/scripts/package-dev.js` — `npm run package:dev`, a dev build named
  `<version>-dev.<commit>`.
- `vscode/scripts/settings-menu.js` — writes the … menu's settings submenus
  from `vscode/settings-menu.js` into `package.json`.

## Browser extension

- `browser/build.js` — builds the extension zips, with its own copy of the viewer.
- `browser/src/background.js` — opens arXiv papers in TeXglass.
- `browser/src/content.js` — "View in TeXglass" links on arXiv.
- `browser/src/sites.js` — the same button on other sites (alphaXiv, HAL…).
- `browser/src/file-tex.js` — .tex files opened in the browser.
- `browser/src/options.js` — the options page.
- `browser/src/overleaf.js` — the preview panel on Overleaf project pages.
- `browser/src/overleaf-panel.js` — the preview page inside that panel.
- `browser/src/overleaf-page.js` — runs in Overleaf's own page, next to its editor.
- `browser/src/overleaf-project.js` — reading an Overleaf project's files.

## Render dashboard

Described in [dashboard/README.md](../dashboard/README.md).

- `dashboard/run.js` — the nightly run over the papers.
- `dashboard/pool.js` — the library (clean papers) and the issues set: tonight's draw, new arXiv papers, moves after the night.
- `dashboard/report.js` — turns what it saw into results.
- `dashboard/sources.js` — arXiv sources kept on disk.
- `dashboard/pick-corpus.js` — picked the fixed sets of papers once; its categories feed the issues set's new papers.
- `dashboard/numbering.js` — the weekly numbering check: builds each paper with pdfLaTeX and compares the numbers in its `.aux` file with TeXglass's (`.github/workflows/numbering.yml`, page `dashboard/numbering.html`).
