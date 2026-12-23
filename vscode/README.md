# TeXglass Preview for VS Code

**Preview LaTeX as you type.** TeXglass shows rendered math, numbered
theorems and equations, and clickable references beside your editor. The
built-in preview doesn't need a TeX installation.

## Get started

1. Install **TeXglass Preview** from the Extensions view, or run
   `ext install klepo1.texglass` in Quick Open. The extension is on the
   [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=klepo1.texglass)
   and [Open VSX](https://open-vsx.org/extension/klepo1/texglass).
2. Open a `.tex` file and press **Ctrl+K V** (**Cmd+K V** on a Mac), or click
   the preview icon in the editor title bar.
3. Hover a reference to peek at its theorem. Select **What does this use?**
   beside a theorem heading to see the results it depends on, or open
   **Map** to see how the paper fits together.

![The live TeXglass preview beside a .tex file, scrolled to the same place as the editor](https://raw.githubusercontent.com/klepo0/TeXglass/main/docs/images/vscode-dark.png)

No `.tex` file handy? [Take the short tour in your browser](https://klepo0.github.io/TeXglass/?tour).
The [VS Code guide](https://github.com/klepo0/TeXglass/blob/main/docs/GUIDE.md#vs-code-extension)
lists all commands, settings and shortcuts.

## Writing with the preview

- **Live, as you type**, beside the editor or in place, and scrolled along
  with the editor both ways.
- **Jump between source and preview**: Ctrl+click or double-click in the
  preview to put the cursor on that spot of the source (its line lights up for
  a moment); **Ctrl+K V** (or
  **Ctrl+K J**) brings the spot you are editing to the preview, highlighted,
  opening the preview first if it is closed. Text selected in the editor gets
  a tinted box around its paragraphs or equations in the preview.
- **Edit in the preview**: Alt+click (Option+click on a Mac) a paragraph or
  equation to edit its LaTeX in a box right there, drawn live under it. Edits
  go straight into the `.tex`, so undo and save work as usual; Esc finishes.
- **Documents in several files**: `\input`, `\include`, `\subfile`, `\import`
  and `\includeonly`, live across files. Previewing a chapter shows the whole
  document (from `% !TEX root`, subfiles, or the file that includes it).
- **Bibliographies** from `.bib` (BibTeX and biblatex), `.bbl` or amsrefs.
- **Diagrams and figures**: `tikz-cd`, `xymatrix` and TikZ pictures are drawn;
  figures in PNG, JPEG, SVG, GIF, WebP, PDF and EPS are shown, with
  `\graphicspath`.
- **Your own LaTeX as a backup**: with TeX installed, formulas and pictures
  TeXglass can't draw are compiled in the background with your `pdflatex`
  and the document's preamble, and shown in their place (only those pieces,
  kept between sessions). `texglass.localTex.*` settings.
- **Margin notes**: `\marginpar`, `\marginnote` and `\todo` sit in a margin
  column level with their line, as on paper. **N** / **Shift+N** jump from
  note to note.
- **Live parameters**: with the optional `texglass.sty` (`npx texglass --sty`),
  `\tgparam[2]{p}{1}{4}` gives the preview a slider for `p`; formulas and TikZ
  pictures that use `\p` or `\tgvalue{p}` are redrawn as you drag. The PDF
  shows the start value.
- **Click a formula** to copy its LaTeX, or a **theorem's name** (also in a
  hover preview) to copy its `\label`.
- **Export to HTML** (one standalone page that works offline), **Export to
  EPUB** (an e-book) and **Print / Save as PDF**, laid out like a paper.
- **texglass.sty** (optional): `\tgdefine`, `\tguses`, `\tgstep` and friends
  tell the preview more about your paper, and LaTeX ignores them. See
  [latex/README.md](https://github.com/klepo0/TeXglass/blob/main/latex/README.md).
- **Background conversion**: in desktop VS Code the preview renders longer
  documents in a background worker; timing depends on the document and machine.

![tikz-cd and xymatrix diagrams in the preview](https://raw.githubusercontent.com/klepo0/TeXglass/main/docs/images/diagrams.png)

## Understanding a paper

- **Previews on hover**: rest the pointer on a reference to see the theorem,
  equation or section, and what it uses and where it is used. Citations show
  the bibliography entry, then the cited paper's title and abstract; a
  citation like "[12, Theorem 4.1]" to a paper on arXiv shows Theorem 4.1
  itself.
- **Hypothesis checker**: when a proof says "by Lemma 3.2", the preview lists
  the lemma's hypotheses with boxes to tick as you check each one holds.
- **Notation on hover** and a **notation index**: where each macro and symbol
  was defined, including symbols introduced in words ("let X be"). Search the
  index by meaning, and pin the symbols you keep looking up.
- **Dependency map**: which lemma each theorem uses, grouped by section; pick a result to see its direct links, then **Read result** (Back returns to the map).
  Press **M** for a larger map you can zoom and drag.
- **What does this use?**: the button by a theorem's heading shows only the
  results it rests on (or, with **Used in**, the ones that rest on it), as a
  temporary pin set in **Read pinned items**: save it as a pin set, or let it go.
- **Navigate**: find in the text (**Ctrl+F**), go to `Lemma 4.1` or `(3.2)`
  (**Ctrl+G**), or open **Uses**: pick a result to see what it uses and what
  uses it, or search by structure for every result that uses `Lemma 2` but not
  `Assumption A`. **Alt+Left** goes back to where you were
  before a jump.
- **Pin** theorems and equations (or a result with everything it uses) and
  show and print only those; drag, hide and add your own links on the
  dependency map.
- **Step through a proof** one piece at a time, like a slide reveal.
- **Fold** sections and proofs, or hide every proof at once.
- **Compare versions**: **TeXglass: Compare with Last Commit** marks what
  changed since git `HEAD` as you edit (theorems, proofs, equations and text,
  matched by label), and **Compare with Another Version…** against any `.tex`
  file; step through the changes from the bar at the bottom.

![Hovering a reference previews the lemma it points to](https://raw.githubusercontent.com/klepo0/TeXglass/main/docs/images/hover.png)

![The dependency map of a paper's results](https://raw.githubusercontent.com/klepo0/TeXglass/main/docs/images/map.png)

## Your own highlights and notes

- **Highlight** text in several colours and **write notes** in the margin,
  with LaTeX math and the document's own macros. These are reader annotations,
  separate from the author's `\marginpar` and `\todo` commands.
- **Reading progress**: mark each result unread, skimmed, read or understood,
  flag the ones to ask about, and let the Contents tab suggest what to read
  next.
- Everything is kept next to the `.tex` file in `name.texglass.json`; your
  `.tex` is never changed. Notes are anchored to the text, so they stay put
  while you edit.
- **On every machine**: sync them through a secret Gist on your own GitHub
  account (a secret Gist is unlisted, not private), or with VS Code's
  Settings Sync if GitHub notes sync is not connected. The web reader and
  browser extension can read the same synced notes when they identify the
  same paper. **TeXglass: Encrypt Synced Highlights and Notes…** encrypts
  Gist data before upload. Keep the passphrase, update every device, and
  [review old plaintext copies](https://github.com/klepo0/TeXglass/blob/main/docs/GUIDE.md#your-own-highlights-and-notes)
  before relying on encryption.

## Looks

- **Light and dark**, following VS Code's theme or chosen by hand.
- **Contrast** from softer to higher (`texglass.contrast`, or the slider in the
  preview's Settings), in light, dark and the handwritten look.
- **Handwritten notes look**: the document as notes in ink on squared paper,
  or chalk on a board in dark mode, with a choice of paper, hand and pen. The
  hand can be your own: **TeXglass: Use My Handwriting Font…** takes the font
  you made in the web viewer from your notes gist, or a font file
  ([guide](https://github.com/klepo0/TeXglass/blob/main/docs/GUIDE.md#your-handwriting-in-vs-code)).
- **Zoom**, and drag the edge of the text to make the column **wider or
  narrower**. A tabbed side panel (Contents, Map, Notation) on either side.

## In the browser: github.dev and vscode.dev

The extension runs in VS Code for the Web too. On any GitHub repository press
`.` to open it in github.dev, install TeXglass from the Extensions view, open
a `.tex` file and preview it. `\input` files, `.bib` bibliographies and
figures are read straight from the repository. Edit and commit: nothing to
install on your computer.

## Offline and private

The built-in renderer works offline with local files: KaTeX, its fonts and
the handwriting fonts are bundled. Rendering does not upload the source.
Online features such as citation previews, fetching cited theorems and
optional GitHub Gist sync need a connection. Turn off **Look up cited papers
online** to stop those citation lookups. The extension has no analytics.

## Also from TeXglass

The same reader runs as a [web viewer](https://klepo0.github.io/TeXglass/)
for arXiv papers and as a [browser extension](https://github.com/klepo0/TeXglass/blob/main/browser/README.md)
for Chrome, Edge and Firefox. Open the web reader for
[slides](https://github.com/klepo0/TeXglass/blob/main/docs/GUIDE.md#collections-pins-from-several-papers)
or the [scratch pad](https://github.com/klepo0/TeXglass/blob/main/docs/GUIDE.md#scratch-pad-work-it-out-beside-the-paper).
The [AI assistant and sample paper prompt](https://github.com/klepo0/TeXglass#try-the-ai-assistant)
are for the web viewer and browser extension, not the VS Code preview.
A compatible AI client in VS Code can connect to a paper in a separate
browser tab via [local MCP](https://github.com/klepo0/TeXglass/blob/main/docs/GUIDE.md#ai-apps-on-this-computer-mcp).
TeXglass is also a command-line tool (`npx texglass paper.tex -o paper.html`). See the
[project page](https://github.com/klepo0/TeXglass).

If TeXglass saves you time, you can
[buy it a coffee](https://buymeacoffee.com/texglass).

## Upgrading from an older version

- **From TeXdown Preview** (0.2.0 and earlier): the extension was renamed, so
  uninstall TeXdown Preview after installing TeXglass, or both previews open
  on Ctrl+K V. Your `texdown.scrollSync` and `texdown.previewTheme` settings
  are copied over the first time it runs; keybindings that name `texdown.*`
  commands need the new `texglass.*` names.
- **From 0.7.0 and earlier**: the extension ID changed from `klepo0.texglass`
  to `klepo1.texglass`, so VS Code sees it as a new extension. Uninstall the
  old one (same name, TeXglass Preview; check the ID on its details page).
  Settings, commands and keybindings are unchanged.

Free for noncommercial use under the
[PolyForm Noncommercial License 1.0.0](https://github.com/klepo0/TeXglass/blob/main/LICENSE).
