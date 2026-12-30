<p align="center">
  <img src="docs/images/logo.svg" width="96" height="96" alt="TeXglass logo">
</p>

<h1 align="center">TeXglass</h1>

<p align="center">
  <b>Read LaTeX like a paper, not like code.</b><br>
  Read arXiv papers and LaTeX drafts with rendered math, clickable references,
  and a map of how theorems fit together. Follow a proof, then save the results
  and notes you want to revisit. No TeX install or compile step.
</p>

<p align="center">
  <a href="https://klepo0.github.io/TeXglass/?tour"><b>▶ Take the short tour</b></a>
  &nbsp;·&nbsp;
  <a href="https://klepo0.github.io/TeXglass/">Open the web viewer</a><br>
  Tap or hover over a theorem reference to preview it. Use <b>What does this use?</b>
  on a result to see which lemmas it depends on.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/texglass"><img src="https://img.shields.io/npm/v/texglass?logo=npm" alt="TeXglass version on npm"></a>
  <a href="https://marketplace.visualstudio.com/items?itemName=klepo1.texglass"><img src="https://vsmarketplacebadges.dev/version-short/klepo1.texglass.svg" alt="VS Code Marketplace version"></a>
  <a href="https://marketplace.visualstudio.com/items?itemName=klepo1.texglass"><img src="https://vsmarketplacebadges.dev/installs-short/klepo1.texglass.svg" alt="VS Code Marketplace installs"></a>
  <a href="https://open-vsx.org/extension/klepo1/texglass"><img src="https://img.shields.io/open-vsx/dt/klepo1/texglass?label=Open%20VSX" alt="Open VSX downloads"></a>
  <a href="https://klepo0.github.io/TeXglass/dashboard/"><img src="https://img.shields.io/badge/render%20dashboard-nightly-2f6fb2" alt="Render dashboard"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-PolyForm%20Noncommercial-555" alt="License: PolyForm Noncommercial 1.0.0"></a>
  <a href="https://buymeacoffee.com/texglass"><img src="https://img.shields.io/badge/Buy%20Me%20a%20Coffee-support-ffdd00?logo=buymeacoffee&amp;logoColor=black" alt="Support TeXglass on Buy Me a Coffee"></a>
</p>

<p align="center">
  <img src="docs/images/tour.gif" width="820" alt="Scrolling a paper in the TeXglass web viewer: hovering a reference previews Lemma 1.3, Go to jumps to the Snake lemma, and the page switches to dark. Then VS Code: the preview switches to the handwritten notes look, ink on squared paper, and to chalk on a board in dark mode">
</p>

## Why TeXglass

- **Math that reflows.** Papers read like the published version, in light or
  dark, at any width, with every `\ref` a link you can hover.
- **See how a paper fits together.** A map of which lemma each theorem uses,
  "What does this use?" on any result, and a checklist of the hypotheses of
  each cited lemma.
- **Read anywhere, phones and tablets included.** Swipe-in panels, previews
  that open on a tap, notes written with Apple Pencil or a stylus, and a
  home-screen app that works offline.
- **Ask about a proof, then check the paper.** The [AI assistant](#try-the-ai-assistant)
  can link an explanation back to the exact result, equation or proof it read.
- **Your notes go with you.** Highlights, margin notes, reading progress and
  your tagged library and sets can sync through your own GitHub Gist, with no
  TeXglass server. Slide sync is a separate opt-in. Enable a passphrase
  to encrypt the new synced copy before it reaches GitHub.
- **Works offline and stays private.** Save papers for a train or a plane and
  read them with no connection. Rendering a local file does not upload it.

## Get started

| | How | Best for |
| --- | --- | --- |
| **[Web viewer](https://klepo0.github.io/TeXglass/)** | Open the link. Search arXiv, paste an arXiv or GitHub link (or type `gh owner/repo`), or open a `.tex` file, folder, `.zip` or `.tar.gz`. | Reading papers in any browser |
| **[VS Code extension](https://marketplace.visualstudio.com/items?itemName=klepo1.texglass)** | `ext install klepo1.texglass`, open a `.tex` file, press **Ctrl+K V**. Also on [Open VSX](https://open-vsx.org/extension/klepo1/texglass). | Writing LaTeX with a live preview |
| **[Home Screen app](docs/GUIDE.md#on-phones-and-tablets)** | On a phone or tablet, open the [web viewer](https://klepo0.github.io/TeXglass/), then Share → **Add to Home Screen** (iPhone, iPad) or **Install TeXglass as an app** in the **…** menu (Android). | Reading on the go, offline too |
| **[arXiv browser extension](browser/README.md)** | **Firefox (desktop and Android):** [Install from Mozilla Add-ons](https://addons.mozilla.org/en-US/firefox/addon/texglass/). **Chrome/ Edge:** [Install from the Chrome Web Store](https://chromewebstore.google.com/detail/texglass-for-arxiv/hhejlimpandflkjkikjjpcaedamilnph). | One click from arXiv, alphaXiv, HAL, ResearchGate and Overleaf |
| **[TeXnotes plugin](docs/GUIDE.md#texnotes-plugin)** | Needs the [TeXnotes](https://github.com/klepo0/TeXnotes) desktop app with renderer plugins (not its browser version). Build `texglass-texnotes-plugin.js` with `node texnotes-plugin/build.js` (releases after 1.5.1 carry it too), then choose Settings → Plugins → **Install from file…** and turn it on. | `.tex` files beside your notes, with TikZ and the paper's own macros |
| **[npm package](https://www.npmjs.com/package/texglass)** | Run `npx texglass paper.tex -o paper.html` to create a standalone HTML page, or `npm install texglass` to use the library. | Command-line conversion and JavaScript projects |

## Try the AI assistant

1. Open OpenAI’s [*Euclidean geometry in the asymptotic spectrum of tensors*](https://klepo0.github.io/TeXglass/?gh=https://github.com/openai/math/blob/main/preprints/Euclidean-geometry-in-the-asymptotic-spectrum-of-tensors-November-24-2026/build/main.tex).
2. Open the **droid** at the lower right, choose a provider and model using
   the **key** button, then paste this prompt:

   > Use the dependency map to find which lemmas the proof of Theorem 1.1
   > rests on. Pin Theorem 1.1 and those lemmas into a pin set called
   > "Main proof", in the order I should read them. Add a one-line margin
   > note beside each lemma saying what it contributes to the theorem.
   > Then make a five-slide talk from the set, with speaker notes that
   > explain where mean width comes in.

3. Watch it work: each change it makes (pins, notes, slides) appears in the
   chat with **Undo**. Find the set under **Pins** in the side panel and use
   **Read pinned items** to read it as a study sheet, see the notes in the
   margin, and present the deck full screen or print it to PDF. Click a
   source in the answer to see the passage, even inside a folded proof.
   **Enlarge** docks chat beside the paper when there is room, or fills the
   screen on a phone.

The droid uses your provider’s API key or a local Ollama model that supports
tools. To use your existing Claude or ChatGPT account instead, select a
passage and choose **askAI** to take the prompt to that app. A compatible
**desktop** AI app can also read the open paper directly through the optional
[local MCP connection](https://github.com/klepo0/TeXglass/blob/main/docs/GUIDE.md#ai-apps-on-this-computer-mcp).
You type in that app and approve its access in TeXglass. See the
[setup and privacy guide](https://github.com/klepo0/TeXglass/blob/main/docs/GUIDE.md#ai-assistant-chat-with-your-own-ai-account).

## Notes in your own handwriting

Write each letter once and TeXglass turns your writing into a font. In the
**…** menu, choose **Make my handwriting font…**, write in the boxes
with a pen (a pressure-sensitive stylus makes thin and wide strokes, like a
fountain pen), a finger or the mouse, then tick **Use for the handwritten look**. The
handwritten notes look then writes the whole paper in your hand, maths
included if you also fill in the optional Greek letters and maths symbols. Already have a handwriting font? **… → Load a font file…** uses it
instead, in that browser only.

- **Start small**: letters you have not written yet come from the usual
  handwriting, and **Try it** shows a line in your font as you go.
- **Keep it even**: letters that are too tall, too low or too slanted next to
  the rest get a mark, and **Even out my letters** lines them up in the font
  while the boxes keep what you wrote.
- **Download font (.ttf)** to install it on your computer or iPad and use it
  in any program.
- **Take it with you**: tick **Also sync my handwriting font** when you sync
  notes through your GitHub Gist, and VS Code can use it too with
  **TeXglass: Use My Handwriting Font…**.
  Pen pressure is new in the web viewer: the browser extension and VS Code
  releases out now predate it. Until they catch up, change letters you wrote
  with pressure only in the web viewer's font maker. Editing one in an older
  font maker, even just adding the dot to an *i*, flattens that letter on
  every synced device.

<table>
  <tr>
    <td width="50%"><img src="docs/images/handfont-maker.png" alt="The handwriting font maker: a box for each small letter and capital, each written once with a pen, a Try it line showing The quick brown fox jumps over the lazy dog in the new font, and Use for the handwritten look ticked"><br><sub>The <b>font maker</b>: one box per character.</sub></td>
    <td width="50%"><img src="docs/images/handfont-paper.png" alt="A paper in the handwritten notes look on squared paper, its text, theorem heads and formulas written in the font made from those letters"><br><sub>A paper <b>in your handwriting</b>, maths included.</sub></td>
  </tr>
</table>

See [Make a font of your handwriting](https://github.com/klepo0/TeXglass/blob/main/docs/GUIDE.md#make-a-font-of-your-handwriting)
in the guide for every option.

## Finding and studying papers

### Find a paper

- **Have an arXiv ID or link?** In the web viewer, choose **Open**, paste it,
  and select **Import**.
- **Looking for a topic or title?** Type it in **Open** and select **Search**.
  Put quotes around an exact phrase, such as `"Riemann hypothesis"`.
- **Looking for an author or year?** Type `a=Terence Tao y=2025-2026` in
  **Open**, optionally after a topic. Edit or clear these filters in
  **Sort & filter**, where you can also sort the full result list. A query with
  either shortcut replaces the previous author and year filters, but keeps the sort order.
- **Following a GitHub draft?** Use **… → Refresh from GitHub** to reload a
  file opened from a branch, along with its included files and figures.

### Pick up where you left off

- **Find a note:** **… → Study → All my notes** in the web reader. Search the
  note or the passage it belongs to, then jump back to that passage. Notes
  and their quoted passages can show rendered math.
- **Work something out:** choose **Scratch pad** (in **…** on a phone). Add a
  pinned result, write around it over as many pages as you need, and save a PNG
  or keep a page as a note in the paper's margin. Scratch pads stay on that device.
- **Present your reading:** choose **… → Present & export → Slides…** or
  **Make slides from this set…** on a pin set. Add your own text and math,
  and keep speaker notes separate from the audience view.

### Use the npm package

With Node.js 18 or later, convert a local LaTeX file without installing TeX:

```sh
npx texglass paper.tex -o paper.html
npx texglass paper.tex --reader -o paper-reader.html
npx texglass paper.tex --epub -o paper.epub
```

Open the HTML in your browser. The default HTML includes the math fonts;
keep referenced figure files at their relative paths when sharing it.
`--reader` adds reference previews, Contents, Map and Notation.
Run `npx texglass --help` for all options. For [AI apps on your computer](https://github.com/klepo0/TeXglass/blob/main/docs/GUIDE.md#ai-apps-on-this-computer-mcp),
use `npx -y texglass mcp` with a release that includes the command. To try it
before that release, run `node bin/texglass.js mcp` from a current checkout.

For JavaScript projects, install with `npm install texglass katex` and render an
HTML fragment:

```js
const { readFileSync } = require('node:fs');
const { render } = require('texglass');
const katex = require('katex');

const { html, title, labels, toc } = render(readFileSync('paper.tex', 'utf8'), {
  renderMath: (tex, displayMode, macros) =>
    katex.renderToString(tex, { displayMode, macros, throwOnError: false }),
});
```

Include KaTeX's CSS and fonts in the page that displays the fragment. For
complete HTML pages or EPUB files, see the [command-line guide](https://github.com/klepo0/TeXglass/blob/main/docs/GUIDE.md#command-line)
for export details.

## Try it on real papers

- [*The Alpöge Proof of the Riemann Hypothesis*](https://klepo0.github.io/TeXglass/?gh=https://github.com/jimjamzola/RH-Alpoge-Reconstruction/blob/main/manuscript/main.tex)
  by Jimmie Adriazola (287 pages), a reconstruction of an argument by Levent
  Alpöge and Claude. Try the [short slice](https://klepo0.github.io/TeXglass/?gh=https://github.com/jimjamzola/RH-Alpoge-Reconstruction/blob/main/manuscript/main.tex&view=1eyJtIjoicCIsInAiOltbImxhYmVsOnJlbTpzdGVwYW5vdiIsInVzZXMiXV19) to see how a shared reading view works.
- [*Notes on Perelman’s Papers*](https://klepo0.github.io/TeXglass/?arxiv=math%2F0605667)
  by Bruce Kleiner and John Lott (216 pages).
- [*Ricci Flow and the Poincaré Conjecture*](https://klepo0.github.io/TeXglass/?arxiv=math%2F0607607)
  by John W. Morgan and Gang Tian (493 pages).

## Features

Everything below is described in full, with every shortcut, command and
setting, in the **[TeXglass guide](docs/GUIDE.md)**.

### Read

- **Rendered like the paper**: KaTeX math, numbered theorems, equations and sections, BibTeX, biblatex and amsrefs bibliographies.
- **Diagrams drawn**: `tikz-cd`, `xymatrix`, xy-pic, `diagrams.sty`, `pb-diagram` and `diagxy` diagrams, and TikZ pictures.
- **More LaTeX rendered directly**: many `\halign` macros, acronym commands,
  named complexity classes and `mhchem` formulas. See [supported LaTeX](docs/GUIDE.md#what-latex-it-understands) for details.
- **Hover previews** of references, footnotes, citations (with the cited paper's abstract) and cited theorems; rest on a number in the reference list to see every place that cites it, and click one to go there.
- **Go to** any theorem, equation or section by number or `\label` key, and **Back** to where you were after any jump.
- **Contents** that follows you, folding sections and proofs, search, zoom, a text width you drag, light and dark, and a contrast setting from softer to higher; the web viewer remembers these and your last paper per screen size (phone, tablet, laptop, big monitor).
- **Open anything**: arXiv search, GitHub repositories, math preprints from OpenAI and Anthropic (try `oai knots` or `anthropic: knots` in **Open**), or local files, folders and `.zip` / `.tar.gz` archives.

### Understand

- **Dependency map** of which results each theorem uses, read from the paper's own references; tap a result to see what it uses and where it is used, then **Read result** (Back returns to the map).
- **What does this use?** shows direct links or all levels, and lets you expand individual branches.
- **Search by structure**: every result that uses a lemma, an assumption or an equation, and not another ("Theorem 1 but not Assumption A").
- **Hypothesis checker**: a cited lemma's hypotheses split out, each with a box to tick.
- **Step through a proof** one sentence, equation or list item at a time, like a slide reveal.
- **Scratch pad** beside the paper, left or right, with as many pages as you need: write with a stylus (with palm rejection after the first pen stroke), a finger or the mouse in four colours and four thicknesses with an eraser (tap it again for your pen, hold it with a finger while the pen rubs out, or use a pen's eraser end) and scribble to erase (scribble over a mistake to rub it out; can be turned off), bring in pinned theorems and equations with their maths drawn (or straight from a hover preview), paste pictures, lasso and move ink and cards together, and save a page as a PNG or as a note in the paper's margin. It stays on your device.
- **Make slides** beside the paper: drag paragraphs, theorems, formulas, pins and notes onto 16:9 slides, type your own text and maths, move, resize and split boxes, then present full screen with speaker notes or print to PDF.
- **Notation on hover** and a **notation index** of the paper's macros and defined symbols; pin the ones you need, archive the ones you know.
- **Reading progress** per result and section, with **What should I read next?**
- **Compare versions**: arXiv v1 against v2 (or any two drafts), with changed, new and removed theorems, proofs, equations and text marked, matched by label rather than by line.

### Study

- **Highlights and margin notes** of your own, anchored to the text so they survive a revised version.
- **askAI** on a selection: copies a prompt with the passage, its statement, definitions and notation, and opens Claude or ChatGPT with it (no API key), or sends it to the built-in AI assistant when it has your key.
- **[AI assistant](#try-the-ai-assistant)**: ask about the current paper (it reads the whole text, the LaTeX source and, if you agree, your pin sets), watch the answer appear as it is written, follow links back to the sources it read, and save useful answers as editable notes. It can also jump to results, write margin notes, pin results, and make and edit slide decks (rewrite, reorder or remove slides, print to PDF), with Undo for changes.
- **AI apps on this computer (MCP)**: connect a compatible desktop AI app to the web viewer or browser extension through the [local MCP server](https://github.com/klepo0/TeXglass/blob/main/docs/GUIDE.md#ai-apps-on-this-computer-mcp). Off by default. It can read the whole paper, pin results, equations, figures, proofs and passages into pin sets, then make a talk from it and refine the deck slide by slide. TeXglass asks what access to grant, and asks separately before sharing your notes, pins or slides.
- **Handwritten notes look**: ink on squared paper, or chalk on a board in dark mode, in Kalam or in [your own handwriting](https://github.com/klepo0/TeXglass/blob/main/docs/GUIDE.md#make-a-font-of-your-handwriting): write each letter once with a pen in the font maker (… menu), download it as a font file, and sync it to your other devices and VS Code if you like.
- **Write with a pen** in the margin on a tablet.
- **Pins and pin sets**: save a result, proof step, equation, symbol or passage,
  and add a note about why it matters. Group pins by theme in a **Pin set**,
  find them on the editable dependency map, or use **Read pinned items** to
  read and print a study sheet in your reading order.
- **My library**: **Add to library** keeps a paper with your tags (synced), with a copy on your device for offline reading if you like; its **Sets** tab gathers your pin sets from every paper and your sets across papers.
- **Share** a link that opens the paper in TeXglass at the section you are reading, or with the view you have on (your pins under **Read pinned items**, **What does this use?**).
- **Show me around**: a short first-run tour of the controls, on phones too, replayable from Settings or the **…** menu.
- **Sync** notes through a secret (unlisted) GitHub Gist, your browser's sync or VS Code Settings Sync. If you switch to encrypted Gist sync, [update all devices and review old plaintext copies](https://github.com/klepo0/TeXglass/blob/main/docs/GUIDE.md#your-own-highlights-and-notes).

### Write

- **Live preview in VS Code** as you type, without saving, across multi-file documents; what TeXglass can't draw is drawn by your own LaTeX, if installed.
- **Scroll sync** both ways, **jump to source** from the preview, and text selected in the editor boxed in the preview.
- **Live preview beside Overleaf's editor** from the browser extension.
- **Edit in the web viewer** with in-place editing and LaTeX autocomplete.
- **Export** a standalone offline HTML page, with or without the reading tools, an **EPUB** e-book, or **print** to PDF laid out like a paper.
- **Live parameters**: declare `\tgparam{p}{1}{4}` with the optional [`texglass.sty`](latex/README.md) and readers get a slider that redraws the formulas and TikZ pictures using `p`; the PDF shows the start value.
- **[texglass.sty](latex/README.md)**: optional hints for TeXglass (notation, dependency links, proof steps, live parameters) that LaTeX ignores.

## A closer look

<table>
  <tr>
    <td width="50%"><img src="docs/images/map.png" alt="The larger dependency map of an arXiv paper: results grouped by section, with arrows from each result to the ones that use it and cited works as leaves"><br><sub>The <b>dependency map</b>: which result rests on which.</sub></td>
    <td width="50%"><img src="docs/images/hypotheses.png" alt="A preview of Lemma 1.1 cited in a proof, split into hypotheses with tick boxes and a conclusion; one hypothesis is flagged as not mentioned near the citation"><br><sub>The <b>hypothesis checker</b> in a reference preview.</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/images/phone.png" alt="TeXglass on a phone: a compact toolbar, and a tap on a reference opens Theorem 5.1 in a sheet at the bottom with a Go there button"><br><sub>On a <b>phone</b>: a tap opens the preview as a sheet.</sub></td>
    <td width="50%"><img src="docs/images/vscode-dark.png" alt="The TeXglass preview beside a .tex file in VS Code"><br><sub>The <b>VS Code</b> preview beside the source.</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/images/diagrams.png" alt="tikz-cd and xymatrix diagrams drawn in the preview"><br><sub><code>tikz-cd</code>, <code>xymatrix</code> and TikZ, drawn.</sub></td>
    <td width="50%"><img src="docs/images/goto.png" alt="The Go to bar listing lemmas by number"><br><sub><b>Go to</b> any theorem, equation or section by number.</sub></td>
  </tr>
</table>

## Reliability, privacy and offline use

- **Nightly render checks**: the [render dashboard](https://klepo0.github.io/TeXglass/dashboard/)
  opens every arXiv paper that had issues and 100 drawn from the 900 or so that
  render cleanly, adds new arXiv papers when few have issues, and reports what
  rendered, what broke, and how long the papers took to load.
- **Private**: local rendering does not upload source files. Optional sync
  and sharing can send annotations or copied excerpts. If you use a cloud AI
  provider, the prompts and paper excerpts it reads go to that provider. Citation
  previews ask DataCite and Crossref only when you hover, and can be switched
  off. The extensions and the command line count nothing; the public website
  counts visits with a cookieless counter. Details in the
  [guide](docs/GUIDE.md#offline-and-privacy).
- **Offline**: the VS Code extension and the command line work fully offline,
  and the web viewer does too after your first visit. Papers you **Save for
  offline** open without a connection.
- **What LaTeX it understands** is listed in the
  [guide](docs/GUIDE.md#what-latex-it-understands). Anything unknown is skipped
  gracefully.

## Contribute

Found a paper that renders badly? [Open an issue](https://github.com/klepo0/TeXglass/issues)
with its arXiv id. Pull requests are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md)
for how to contribute and the [Contributor License Agreement](CLA.md) you sign
on your first pull request. `npm start` serves the web viewer at
http://localhost:8000 and `npm test` runs the tests.

## License

[PolyForm Noncommercial 1.0.0](LICENSE): free for any noncommercial use,
including personal use, research, teaching, and universities, charities and
other noncommercial organisations. Commercial use needs a separate license;
ask [@klepo0](https://github.com/klepo0) on GitHub or through an
[issue](https://github.com/klepo0/TeXglass/issues). Versions up to and
including 0.8.8 stay under the MIT license for anyone who got a copy of them.
Bundled third-party code, such as KaTeX and pdf.js, keeps its own license.
