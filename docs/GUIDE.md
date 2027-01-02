# TeXglass guide

Find a paper, follow a proof, save your reading, or turn a set of pins into
slides. This guide tracks the current project; store releases can lag behind
the web viewer.

TeXglass runs in four places that share one reader:

| Where | What it is |
| --- | --- |
| [Web viewer](#web-viewer) | [klepo0.github.io/TeXglass](https://klepo0.github.io/TeXglass/): open a `.tex` file, an arXiv paper or a GitHub repository in the browser. |
| [Browser extension](#browser-extension) | Chrome, Edge and Firefox: open arXiv, alphaXiv, HAL and ResearchGate papers in TeXglass, and a live preview beside Overleaf's editor. |
| [VS Code extension](#vs-code-extension) | A live preview beside your `.tex` file, with jump to source and notes saved beside the file. |
| [Command line](#command-line) | `npx texglass paper.tex -o paper.html` makes a standalone page; `--reader` adds the reading tools; `--epub` makes an e-book. |
| [TeXnotes plugin](#texnotes-plugin) | Draws `.tex` files with TeXglass inside the TeXnotes notes app. |

The web viewer and the bundled browser-extension reader share the full
reader. VS Code focuses on previewing and studying the file you are editing;
the Overleaf panel and exported HTML have a smaller set of tools. On a Mac,
read <kbd>Cmd</kbd> for <kbd>Ctrl</kbd> throughout.

**Contents**

- [First-run tour: Show me around](#first-run-tour-show-me-around)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [Reading a paper](#reading-a-paper)
- [Previews on hover](#previews-on-hover)
- [Finding your way: Navigate, Go to, Uses](#finding-your-way-navigate-go-to-uses)
- [The side panel: Contents, Map, Pins, Notation](#the-side-panel-contents-map-pins-notation)
  - [Pins and your own map](#pins-and-your-own-map)
  - [Everything pinned in one place](#everything-pinned-in-one-place)
- [Understanding the logic](#understanding-the-logic)
- [Comparing versions](#comparing-versions)
- [Your own highlights and notes](#your-own-highlights-and-notes)
- [Scratch pad: work it out beside the paper](#scratch-pad-work-it-out-beside-the-paper)
- [AI assistant: chat with your own AI account](#ai-assistant-chat-with-your-own-ai-account)
- [AI apps on this computer (MCP)](#ai-apps-on-this-computer-mcp)
- [Looks: themes, handwritten notes, zoom](#looks-themes-handwritten-notes-zoom)
- [Settings: switching features on or off](#settings-switching-features-on-or-off)
- [Web viewer](#web-viewer)
- [Browser extension](#browser-extension)
- [VS Code extension](#vs-code-extension)
- [Command line](#command-line)
- [TeXnotes plugin](#texnotes-plugin)
- [E-books (EPUB)](#e-books-epub)
- [On phones and tablets](#on-phones-and-tablets)
- [Offline and privacy](#offline-and-privacy)
- [TeXmark: LaTeX without the preamble](#texmark-latex-without-the-preamble)
- [What LaTeX it understands](#what-latex-it-understands)
- [Hints for TeXglass in your own papers](#hints-for-texglass-in-your-own-papers)
- [Render dashboard](#render-dashboard)

## First-run tour: Show me around

The first time you open TeXglass (the web viewer, the browser extension's
viewer, or a VS Code preview), a few cards point out where things are: **Open**,
the side panel (Contents, Map, Pins, Notation), **Navigate**, what you can do in
the text (previews, pins, What does this use?, Step through, notes), the **pin**
with Read pinned items, **Share**, **Add to library** and **Back**, and **Settings**
and the **…** menu. Cards only name what is switched on: on a
[calm first screen](#settings-switching-features-on-or-off) the side panel card
names Contents and points to Settings for the rest. On a phone the cards sit at the bottom of the screen (or the
top) and point at the compact toolbar; the side panel opens as its drawer while
its card shows.

**Next**, **Back** and **Skip the tour** are on each card; <kbd>→</kbd> or
<kbd>Enter</kbd> goes on, <kbd>←</kbd> back, <kbd>Esc</kbd> ends it. It shows
only once. To see it again: **Show me around** in the **…** menu, or at the foot
of **Settings**; in VS Code the **TeXglass: Show Me Around** command (also in
the preview's `…` menu). Adding `?coach` to the web viewer's address shows it
too. Away from the tour paper, its last card offers **Try it on a paper**, which
opens the tour paper (**Take the tour**, see [Web viewer](#web-viewer)).

## Keyboard shortcuts

### Everywhere the document is shown

These work in the web viewer, the browser extension's viewer and the VS Code
preview (and the Overleaf panel, where the feature exists there). Single
letters are ignored while you type in a text field.

| Keys | What they do |
| --- | --- |
| <kbd>Ctrl+F</kbd> | Find in the document (opens the **Navigate** bar on **Find**). |
| <kbd>Ctrl+G</kbd> | Go to a theorem, equation, section, figure or table by number, name or `\label` key (**Navigate** on **Go to**). |
| <kbd>F3</kbd> / <kbd>Shift+F3</kbd> | Next / previous match while the bar is open. In the Find box, <kbd>Enter</kbd> and <kbd>Shift+Enter</kbd> do the same. |
| <kbd>Alt+Left</kbd> / <kbd>Alt+Right</kbd> | [Back](#back-to-where-you-were) to where you were before a jump, and forward again (<kbd>Option</kbd> on a Mac). Not while you type in a text field. |
| <kbd>↑</kbd> <kbd>↓</kbd> <kbd>Enter</kbd> | In **Go to** and **Uses**: move through the list and pick. |
| <kbd>Esc</kbd> | Close the Navigate bar, a hover preview, "What does this use?", stepping through a proof, or the contents drawer on a narrow window. |
| <kbd>M</kbd> | Open or close the larger dependency map. |
| <kbd>Alt</kbd> + arrow keys | On the map: move the focused result (unless the map is locked). |
| <kbd>Ctrl+Z</kbd> / <kbd>Ctrl+Shift+Z</kbd> | On the map: undo / redo the last change to it (also <kbd>Ctrl+Y</kbd>). |
| <kbd>+</kbd> <kbd>−</kbd> <kbd>0</kbd> <kbd>F</kbd> | In the larger map: zoom in, zoom out, 100%, fit the whole map. Ctrl + scroll or a pinch zooms at the pointer; drag the background to move. |
| <kbd>→</kbd> / <kbd>←</kbd> | While [stepping through a proof](#understanding-the-logic): the next / previous piece. <kbd>Space</kbd> and <kbd>Shift+Space</kbd>, <kbd>PageDown</kbd> and <kbd>PageUp</kbd> do the same; <kbd>Home</kbd> / <kbd>End</kbd> go to the first / last piece; <kbd>Esc</kbd> stops. |
| <kbd>N</kbd> / <kbd>Shift+N</kbd> | Jump to the next / previous margin note (the author's and your own). |
| <kbd>P</kbd> | [Pin](#everything-pinned-in-one-place) or unpin what is under the pointer (a result, proof, equation or figure), or the selected text. |
| <kbd>J</kbd> / <kbd>K</kbd> | Go to the next / previous pin, in your reading order (the paper's order until you reorder). In **Read pinned items**, the next / previous item it shows (like **‹** **›** on its bar). |
| <kbd>Ctrl+=</kbd> / <kbd>Ctrl+-</kbd> / <kbd>Ctrl+0</kbd> | Zoom the document in / out / back to 100%. Ctrl + mouse wheel or a pinch zooms too. |
| Click a formula | Copy its LaTeX. |
| <kbd>←</kbd> <kbd>→</kbd> on a side panel tab | Go to the next / previous tab (Contents, Map, Pins, Notation); <kbd>Home</kbd> / <kbd>End</kbd> go to the first / last. |
| <kbd>←</kbd> <kbd>→</kbd> on a divider | Resize the side panel, the margin column or the [text width](#looks-themes-handwritten-notes-zoom) from the keyboard. |

### Web viewer

| Keys | What they do |
| --- | --- |
| <kbd>Ctrl+K</kbd> | **Open** dialog: search arXiv or GitHub, paste a link or id, or pick a local file. |
| <kbd>Ctrl+O</kbd> | Open a `.tex` file from this computer. |
| <kbd>Ctrl+Shift+O</kbd> | Open a folder (or Shift+click **Open**). |
| <kbd>Ctrl+S</kbd> | Save back to the file. |
| <kbd>Ctrl+P</kbd> | Print, or save as PDF. |
| <kbd>Ctrl+E</kbd> | Switch between **Preview** and **Edit**. |
| <kbd>Ctrl+Space</kbd> | In the editor: show autocomplete. |
| <kbd>Tab</kbd> | In the editor: next snippet field, or step out of brackets. |
| <kbd>Esc</kbd> or <kbd>Ctrl+Enter</kbd> | In Edit mode: finish editing a paragraph. <kbd>↑</kbd> at its start or <kbd>↓</kbd> at its end moves to the neighbouring one. |

### Browser extension

| Keys | What they do |
| --- | --- |
| <kbd>Alt+Shift+K</kbd> | Same as the toolbar button: open this paper in TeXglass, the live panel on Overleaf, or the arXiv search anywhere else. Change it at `chrome://extensions/shortcuts` (Edge: `edge://extensions/shortcuts`; Firefox: *Manage Extension Shortcuts* in `about:addons`). |
| <kbd>Ctrl+K</kbd> | Inside the bundled viewer: the Open dialog, as on the website. |

### VS Code

| Keys | Command |
| --- | --- |
| <kbd>Ctrl+K V</kbd> | **TeXglass: Open Preview to the Side** (in a `.tex` file), scrolled to the cursor; press it again to bring the preview back to where you are typing. |
| <kbd>Ctrl+K J</kbd> | **TeXglass: Jump Preview to Cursor**. |
| <kbd>Ctrl+F</kbd> | **TeXglass: Find in Preview** (preview focused). |
| <kbd>Ctrl+G</kbd> | **TeXglass: Go to Theorem, Equation or Section…** |
| <kbd>F3</kbd> / <kbd>Shift+F3</kbd> | **Find Next / Find Previous in Preview**. |
| <kbd>Alt+Left</kbd> / <kbd>Alt+Right</kbd> | **TeXglass: Go Back in Preview** / **Go Forward in Preview** (preview focused; VS Code's own Go Back elsewhere). |
| <kbd>Ctrl+=</kbd> (also <kbd>Ctrl+Shift+=</kbd>, <kbd>Ctrl+Numpad +</kbd>) | **TeXglass: Zoom In**. |
| <kbd>Ctrl+-</kbd> (also <kbd>Ctrl+Shift+-</kbd>, <kbd>Ctrl+Numpad -</kbd>) | **TeXglass: Zoom Out**. |
| <kbd>Ctrl+0</kbd> (also <kbd>Ctrl+Numpad 0</kbd>) | **TeXglass: Reset Zoom**. |
| <kbd>Ctrl+click</kbd> or double-click | In the preview: put the editor's cursor on that spot of the source, its line lit up for a moment. |
| <kbd>Alt+click</kbd> (<kbd>Option+click</kbd> on a Mac) | In the preview: edit that paragraph, equation or theorem's LaTeX right there. <kbd>Esc</kbd> or <kbd>Ctrl+Enter</kbd> finishes, <kbd>Ctrl+S</kbd> saves, <kbd>↑</kbd> at its start or <kbd>↓</kbd> at its end moves to the neighbouring block. |

The preview's keys (<kbd>Ctrl+F</kbd> to <kbd>Ctrl+0</kbd> above) work while
the keyboard is in the preview. In the terminal, the chat or a sidebar box they
keep their usual VS Code meaning, even with the preview open beside them.

Rebind any of them in **Keyboard Shortcuts** (Ctrl+K Ctrl+S) by searching for
`texglass.`.

## Reading a paper

- **Rendered like the paper**: KaTeX math; theorems, equations, sections,
  figures and tables numbered the way LaTeX numbers them; `\ref`, `\eqref`,
  `\cref`, `\autoref`, `\nameref` resolve and are links; bibliographies from
  `.bbl`, `.bib` (BibTeX and biblatex) or amsrefs.
- **Same numbers as the PDF**: numbers follow the document class (article,
  amsart, book and report with `\frontmatter`/`\backmatter`, amsbook, memoir,
  KOMA-Script, REVTeX's I, A, 1 and (A1), LNCS, elsarticle) and the paper's own
  settings: `secnumdepth`, `\numberwithin`, `\counterwithin`, `\@addtoreset`,
  `\newcounter[…]`, theorems sharing a counter, thmtools `\declaretheorem` and
  `restatable`, `subequations` (2a, 2b), `\tag`, subfigure panels (1a) and
  caption's `figurewithin`, aliascnt, `\begin{appendix}`, theorems opened from
  inside another environment (LyX's `\examplex` … `\endexamplex`) and
  `\setcounter{enumi}` before a list's first item. titlesec's `\titleformat`
  and `\titlespacing` change only how headings look. A `\label` after an
  unnumbered heading, in an unnumbered display or on a `\nonumber` row gives the
  number LaTeX gives it. A weekly check builds about 950 arXiv papers with
  pdfLaTeX and compares their numbers ([numbering
  check](https://klepo0.github.io/TeXglass/dashboard/numbering.html)).
- **Render warnings** open a list of issues. Select one to jump to its equation,
  figure or reference. For arXiv papers, **Open original PDF** appears beside the
  warnings and in the Open dialog if an import fails. On a phone, use the **…**
  menu for both controls.
- **Long papers**: the desktop scrollbar keeps its range while you drag it.
  Release the thumb at the bottom to reach the end, even if newly drawn
  content changes the paper's height.
- **Wide formulas** scroll sideways inside their own line. The scrollbar stays
  hidden until you point at the formula; on a touch screen there is none, and
  a swipe scrolls it. From the keyboard, <kbd>Tab</kbd> reaches a wide formula
  and the arrow keys scroll it.
- **Click a formula** to copy its LaTeX, as written (labels left out).
  "Copied LaTeX" shows by the pointer. VS Code: `texglass.clickToCopyMath`.
- **Click a theorem's name** ("Theorem 2.1", "Lemma 3", any theorem-like
  environment with a `\label`) to copy its label key, ready for `\ref` or
  `\cref`; "Copied label thm:main" shows by the pointer. It works in hover
  previews too (also the hypotheses view), but not for results from a cited
  paper. Only in the VS Code preview and the Overleaf view; it follows the
  click-to-copy setting.
- **Fold** a section or a proof with the arrow beside it, or by clicking a
  section heading or a folded proof. **Hide proofs** (the toolbar button with
  two arrows meeting at a line) folds or unfolds every proof at once; its
  tooltip says which it will do. Folds are remembered.
- **Diagrams** are drawn, including `tikz-cd`, `xymatrix`, xy-pic pictures
  (`\xy … \endxy`), grids with labelled arrows from `diagrams.sty`,
  `pb-diagram` and `diagxy` squares and triangles, tables whose cells hold
  diagrams, TikZ pictures (with shadings and snake, zigzag or
  coil decorations) and LaTeX's own `picture` environment, also with
  coordinates in `cm`, `mm` or `\linewidth` (`\put(2cm,1cm){…}`). A picture
  whose sizes TeXglass can't read says so under it and in the render
  warnings, instead of being drawn squashed. Pictures wider than
  the column shrink to fit. Tables span `\multirow` cells down their rows. `.eps` figures are drawn too, also ones with
  compressed (including LZW, and XV's run-length coding), masked or
  indexed-colour images; when an `.eps`
  can't be drawn, the author's `-eps-converted-to.pdf` copy is shown instead.
  Older papers' figures made with `epsf` (`\epsfxsize=8cm \epsfbox{fig.eps}`),
  `psfig` or `epsfig` (`\psfig{figure=fig.ps,width=8cm}`) are drawn the same
  way, at the size the paper asks for, also inside formulas.
  Young diagrams from `youngtab` (`\yng(3,2,1)`) and `ytableau`
  (`\ydiagram`, `\ytableaushort` and the `ytableau` environment, with their
  entries), Young tableaux from `tabmac` (`\tableau{~,1,2|3,4}`) and small inline `\tikz` drawings inside formulas (also with
  nodes, such as a circled number) are drawn too. **pgfplots** charts are
  drawn: line and scatter plots from coordinates, tables (written in the
  paper or in its data files) and formulas, log axes, bar charts, filled
  areas (`\closedcycle`, `fill between`), legends and `groupplot` grids.
  Charts with error bars or stacked plots show their source instead.
- **Margin notes**: `\marginpar`, `\marginnote` and `\todo` sit in a margin
  column level with their line (`\todo[inline]` stays in the line).
  - Drag the line between the text and the margin to resize it, or use
    <kbd>←</kbd> <kbd>→</kbd> on it; double-click for the automatic width.
    The width is remembered.
  - Fold the margin away with the small arrow on that line, or by dragging it
    all the way right. Each line with a note then gets a small dot at the right
    edge of the text (orange for a todo, the highlight colour for your own
    notes; a ringed dot means several notes on that line). Rest the pointer on
    a dot to read its notes in a popup without opening the margin, and click
    it to open the margin with that note lit up. On a phone or tablet a tap
    on a dot shows its notes in a sheet at the bottom; **Show in margin** there
    opens the margin on them. This works the same in the web viewer, the
    browser extension and the VS Code preview.
  - The arrows under the margin, or <kbd>N</kbd> and <kbd>Shift+N</kbd>, jump
    from note to note. The button below them narrows the jumps to margin
    notes, todo notes or your own notes. The fold arrow and these buttons stay
    put near the top of the window while you scroll.
- **Footnotes**: hover the mark to read the footnote in place.
- **Reading progress**: a small marker by each theorem, lemma, definition and
  proof.
  - Click it to step through **unread → skimmed → read → understood**.
  - The **?** beside it flags a result to ask about later.
  - The **Contents** tab shows an overall bar ("4 of 7 understood"), a bar per
    section, **What should I read next?** (the unread result that the most
    others rest on; **Another** suggests the next one), and **? n**, the list
    of flagged results with **Copy list** to send to a supervisor or a
    coauthor.
  - The **Map** colours results by status.
  - Statuses are kept by `\label` with your notes, so they sync with them and
    survive a revised version of the paper.
  - Turn it on or off in [Settings](#settings-switching-features-on-or-off)
    (**Reading progress**), or with `texglass.readingProgress` in VS Code. Not in the Overleaf panel.

## Previews on hover

Rest the pointer on a link and a preview pops up; move onto the preview to
scroll it. It stays inside the window and closes with <kbd>Esc</kbd>.

- **References** (`\ref`, `\eqref`, …): the theorem, equation, figure or
  section they point to, and for a result also what it **uses** and where it
  is **used in**. Click to jump there. For a result, a numbered equation or a
  figure, the **pin** at the preview's top right pins it (see
  [Everything pinned in one place](#everything-pinned-in-one-place)), and
  **To scratch pad** (the board-and-pencil button beside the pin) copies it
  onto the [scratch pad](#scratch-pad-work-it-out-beside-the-paper) as a card,
  on the page you are looking at; the pad opens if it was closed.
- **Footnotes**: the footnote text.
- **Citations**: the bibliography entry, then the cited paper's title and
  abstract, looked up on DataCite and Crossref only when you hover, and kept
  for the visit. The abstract starts folded: click **Abstract** to open it. **Open in TeXglass** opens the paper when it is on arXiv.
  Offline, the bibliography entry shows on its own. Below, **Also cited**
  lists the other places in the paper that cite the same reference.
- **Where a reference is cited**: rest on a reference's number ("[12]") in
  the reference list to see every place in the paper that cites it, one line
  each: where it is (section, theorem, proof, footnote) and the words around
  the citation, with the citation highlighted. Click a line to jump there;
  **Back** returns to the reference list. On a touch screen, tap the number.
  Switched with **Citations** in Settings.
- **Cited theorems**: on a citation such as "[12, Theorem 4.1]" or "Theorem
  4.1 of [12]", when reference 12 is on arXiv, the preview shows Theorem 4.1
  itself, rendered from that paper's source. A result numbered as another kind
  (a shared counter) is shown and says so. Statements are kept, so they come
  back at once and offline. Opening the paper from there goes straight to that
  result. **To scratch pad** beside the result's name copies the statement onto
  the scratch pad.
- **Hypothesis checker**: when a proof cites a result ("by Lemma 3.2"), its
  preview splits the statement into its **hypotheses**, each with a box to
  tick once you have checked it holds here, and its **conclusion**. Standing
  assumptions of that section ("Throughout this section…", an Assumption
  environment) are listed too, and a hypothesis that nothing near the citation
  mentions gets a quiet hint. **As written** switches back to the statement as
  the paper writes it (remembered). Ticks are kept with your notes. Web viewer
  and VS Code.
- **Notation on hover**: rest on a formula to see where its notation comes
  from: the paper's own macros (`\newcommand`, with their definition and
  first use), symbols defined with `:=`, and symbols the text introduces in
  words ("let X be", "denote by X", "where X is"), with a link to the
  definition. The **pin** beside each symbol or macro pins it to the top of the
  **Notation** tab and to the **Pinned** list. The **box** beside it archives
  a symbol you already know: it stops showing on hover and in the **Notation**
  list (**Undo** in the preview, or **Archived** at the end of the list, brings
  it back). Symbols archived in the **Notation** tab are left out too. Turn it
  off with the checkbox in
  the **Notation** tab, or `texglass.notationHover` in VS Code.
- **Map nodes**: resting on a result in the map (small or large) previews its
  statement.

## Finding your way: Navigate, Go to, Uses

The **Navigate** button (<kbd>Ctrl+F</kbd> / <kbd>Ctrl+G</kbd>) opens a bar
with three tabs:

- **Find**: search the text. Matches are highlighted; <kbd>Enter</kbd>,
  <kbd>F3</kbd> next, <kbd>Shift+Enter</kbd>, <kbd>Shift+F3</kbd> previous. A
  short selection is used as the search when you open it.
- **Go to**: type `Lemma 4.1`, `(3.2)`, `§2`, `Fig. 3` or part of a name and
  pick from the list. You can also type a `\label` key, whole or in part:
  `thm:main`, `main` or `eq:heat` finds the theorem, equation, section or
  figure with that label, and the list shows the key beside it. A key typed
  whole, or with a `:` in it, comes first. In the web viewer, the selected
  result offers **Read result**, **Show on map**, **Add note**, and **Pin**
  where available. **Back** after reading restores your query and selected
  result. Closing a map opened from search returns to that search.
- **Uses**: what a result uses and what uses it, or a search by structure.
  - With nothing typed it lists every theorem, lemma and definition ("uses 3 ·
    used in 5"). Pick one, or type its number or part of its name (`Lemma 2`,
    `(3.1)` for an equation), and you get two lists: **Uses** (what it rests
    on, directly or through other results) and **Used by** (everything that
    rests on it). Other results that match what you typed are listed below;
    pick one to see its lists instead.
  - Picking the result itself starts
    [What does this use?](#understanding-the-logic) on it, both ways. Picking
    one from **Uses** shows only what the result uses, starting at the one you
    picked; picking one from **Used by** shows only everything that uses it,
    starting there.
  - Combine names to search by structure, for every result that uses them:
    several, separated by commas or `and`, for results that use all of them;
    `Lemma 2 or Lemma 3` for either; `but not`, `not`, `without` or `except`
    leaves out every result that uses what follows:
    `Theorem 1 but not Assumption A`. A single term can be left out as
    `-Lemma 3`, and `not Assumption A` alone lists every result that doesn't
    need the assumption.
  - **Directly** (or typing `directly`) counts only the links written in a
    result itself, not what it uses through other results.
  - **Pin as a set** (by a result that uses something) pins it with
    everything it uses, kept as a pin set of its own, as **+ uses, as a set**
    on the map does.

  A search counts what it found ("3 results use Lemma 2 but not Assumption
  A"). Picking one shows only them (and what you searched for) in
  [Read pinned items](#everything-pinned-in-one-place), as a temporary set like
  [What does this use?](#understanding-the-logic), starting at the one you
  picked; the bar steps through them, **Change search** reopens the search,
  **Keep** saves them as a pin set or adds them to your pins, **Done** or
  <kbd>Esc</kbd> ends it. A map on show lights up the same results. The search follows the same links as the
  [Map](#the-side-panel-contents-map-pins-notation): your own links and
  `\tguses` hints count, links you took away don't.

Web viewer links can go straight to a result: `?arxiv=<id>&goto=Theorem 4.1`.

### Back to where you were

Every jump remembers where you were reading: clicking a reference or a
citation, an entry in **Contents**, a result on the **Map** (**Read result**
or a double-click; **Back** then opens the map again as you left it) or in the notation
index, **Go to**, **Uses**, the first match of **Find**, **Go there** in a
preview, and the next or previous margin note. A jump to something already on
screen doesn't count.

- After a jump, a **Back** button appears over the top left corner of the
  document. Click it, or press <kbd>Alt+Left</kbd>, to go back to the very
  spot you left. Press it again to go back further, as in a browser.
- Once you have gone back, a **→** button beside it (or <kbd>Alt+Right</kbd>)
  goes forward again. A new jump clears the way forward.
- The button fades while you read and brightens when you point at it.
- Opening another document starts afresh. In the web viewer and the Overleaf
  panel, <kbd>Alt+Left</kbd> goes back in the document, not to the previous
  web page. In VS Code it goes back in the preview while the preview has
  focus, and is VS Code's own **Go Back** everywhere else.

## The side panel: Contents, Map, Pins, Notation

**Contents** (the toolbar button with three lines; VS Code: **TeXglass: Show or Hide Contents**)
opens the side panel. Drag its edge, or use <kbd>←</kbd> <kbd>→</kbd> on it, to
resize; the width and tab are remembered, and on a narrow panel the tabs stack.
The button at its top moves it to the other side (VS Code: **TeXglass: Move
Contents to the Other Side**, `texglass.contentsPosition`). The **×** at its top right
closes it (on a phone too); **Contents** opens it again (on a phone, **Contents** in the
toolbar or a swipe in from the edge).

- **Contents**: the sections, highlighting the one you are reading, plus the
  reading progress summary. A small count by a section says how many things
  you pinned in it.
- **Map**: which results each theorem uses, read from the `\ref`s in its
  statement and proof.
  - Solid lines: used in a proof. Dotted: only named in a statement. Dashed:
    suggested by the wording, where a result is named without a link ("Lemma
    2.3" typed by hand, "Lemmas 2.1–2.4", which names each lemma in between,
    "the previous lemma"). A link says a result is referred to there, not that
    the proof needs it.
  - A proof belongs to the result its heading names ("Proof of Theorem 2",
    even in an appendix), else to the result just before it. A proof of a cited
    result ("Proof of [5, Theorem 2.1]") belongs to no result of the paper.
  - A cited equation links to the result it sits in, or whose proof holds it;
    cited works (`\cite`) are leaves.
  - Results are grouped by section; on big maps chains of lemmas that serve one
    result fold into it (**+3** on the result shows them).
  - **Click or tap a result once** to pick it: it gets a ring, its own links
    light up and the results it uses (solid outline) and that use it (dashed
    outline) stay bright; the rest fades but stays where it was. With the
    keyboard, <kbd>Tab</kbd> to a result and press <kbd>Enter</kbd>.
  - Under the map in the side panel (beside it in the larger map, and as a
    small sheet at the bottom on a phone) you see its number, title and
    section, then **Uses (n)** and **Used in (n)**: only its direct links,
    each marked **in proof**, **in statement**, **Suggested** (no link in the
    text) or **Your link**. Pick one there to move to it on the map. On a
    phone the lists start folded; tap **Uses (n)** to open it.
  - **Read result** opens it in the paper (closing the larger map, or the
    side panel on a phone). **Back** (or <kbd>Alt+Left</kbd>) returns to the
    text where you were *and* to the map as you left it: the same result
    picked, the same zoom and place. A double-click (double-tap) on a result
    does the same as **Read result**.
  - **Add note** in the web viewer opens a reading note on the result. It's
    separate from the note explaining why you pinned it. Save or Cancel
    returns focus to the action that opened the note.
  - **Pin** pins just that result (nothing it rests on comes along), and the
    usual **Pinned · Add note · Add to set… · Undo** bar appears. **Pinned**
    unpins it again.
  - **What does this use?** under the lists shows the whole chain it rests on,
    directly or not, in the text.
  - Drag the background to pan.
  - <kbd>M</kbd> (or **Larger map**; VS Code: **TeXglass: Show Larger
    Dependency Map**) opens the map filling the window: drag to move, Ctrl +
    scroll or pinch to zoom, or **−**, **100%**, **+**, **Fit** (keys
    <kbd>−</kbd> <kbd>+</kbd> <kbd>0</kbd> <kbd>F</kbd>).
  - **Editing the map** (see [Pins and your own map](#pins-and-your-own-map)):
    drag a result to move it, pin results and equations, hide results, and
    draw your own links or take wrong ones away. **Lock** stops all of that
    (pins still work).
- **Pins**: what you pinned, why, and your themed pin sets. **My pins** and
  **Pin sets** sit at the top of the tab, each with its count. **My pins**
  lists everything pinned in your reading order (the paper's until you move
  something): each row shows the item and where it is (*Lemma 2.3 · §2*), with
  your note under it. Tap a row to go there; its **…** menu holds the rest:
  **Add note** (or **Edit note**), **Add to set…**, **Move up** / **Move down**,
  **Unpin**, and which sets it is in. Under the list: **Read pinned items**,
  **Add all to…** (to a pin set or a set across papers) and **Clear all** (with
  nothing pinned, the tab says how to pin and **Pin results…** lets you tick
  results and equations in the text). With more than six pins, **Search pins**
  finds them by number, words or note; **Add these to…** then sends only the
  matches.
  **Pin sets** lists your themes, such as *Proof techniques* or *Exam
  revision*. One pin can be in several sets: it is the same pin, with one note.
  **+ New set** makes an empty one; **+ Suggest a set: main results** (offered
  until you have it) makes a set of the paper's theorems (or, without any, its
  propositions) with the definitions they rest on, in the paper's order.
  Tap a set to open it: its name shows at the top, with **‹** back to the sets
  and **Back to My pins** at the bottom. Opening a set does not change your
  pins. In a set, the **…** menu offers **Remove from this set** (the pin stays
  pinned), **Add to another set…** and **Move up** / **Move down** (the set's
  own order); **Read pinned items** shows only that set's items, and
  **Delete set** deletes it after asking (its pins stay pinned).
  While [What does this use?](#understanding-the-logic), a search by use or a
  shared view is on, the tab follows it: **Showing** lists what is on screen,
  with its name ("Theorem 2.1 with what it uses"); **×** takes one out of the
  view. **Add all to…** sends the listed pins to a pin set or a set across
  papers. Choose an existing destination or create one under **Sets in this
  paper** or **Sets across papers**. **Done** shows your own pins again.
  The **pin** in the toolbar opens this tab. On the **Pin sets** page,
  **Sets across papers** adds the pins here to a
  [set across papers](#sets-across-papers-pins-from-several-papers). Not in the
  exported reader page.
- **Notation**: an index of the paper's macros and defined symbols, with
  their meaning in words where the text gives one and a link to the first use.
  The checkbox turns notation on hover off and on.
  - **Search** by symbol or by meaning: a command name (`norm`), a letter
    (`alpha` or `α`) or a word from the sentence that introduces the symbol
    (`measure`).
  - **Section**, **Kind** and **A–Z** arrange the list: under the section
    where each symbol is first defined; as spaces and sets, maps and
    operators, named functions, constants and parameters (guessed from the
    wording and the symbol's shape); or alphabetically, with Greek letters
    together. Each group folds with a click on its heading. Your choice is
    remembered.
  - **Used in …** at the top shows the symbols of the section you are reading
    and follows you as you scroll. Click (or tap) one to find its entry in the
    list.
  - **Pin** a symbol with the pin by its entry: pinned symbols gather at the
    top of the tab and stay in view while you scroll the list (and while you
    search). Pins are kept per paper; click the pin again to unpin. Drag a
    pinned symbol by its handle (⋮⋮) to reorder them, with the mouse or a
    finger, or focus the handle and press <kbd>↑</kbd> <kbd>↓</kbd>; the order
    is kept with the pins. The pin by
    **Used in …** keeps that strip in view too.
  - **Archive** a symbol or macro you already know with the box button by its
    entry, which shows when you rest on the row (always on phones and
    tablets), or with the same button in its hover preview:
    it leaves the list, the **Used in …** strip and notation on hover, and
    waits folded under **Archived** at the end of the list. Open **Archived**
    and click the button again to bring it back. Archiving a pinned symbol
    unpins it. The archive is kept per paper with your notes (so it syncs and
    exports with them). **Undo** above the map takes it back too, and
    **Reset** on the map leaves it alone. Web viewer, browser extension (arXiv and Overleaf) and
    VS Code.

### Pins and your own map

The map is drawn from the paper, but you can make it yours. Everything below is
kept per paper with your notes, so it is exported, imported and synced with them
(gist, browser sync, VS Code's `paper.texglass.json` and Settings Sync).

- **Undo** and **Redo** (the ↶ ↷ buttons above the map, or <kbd>Ctrl+Z</kbd>
  and <kbd>Ctrl+Shift+Z</kbd>) take back or redo each change: a drag, a pin,
  a hidden result, a link, a pin set. After each change a short note says
  what happened ("Hid Lemma 2") with an **Undo** button.
- **Reset map…** puts the map back as the paper has it: TeXglass's layout,
  nothing hidden or pinned, only the paper's links. It asks first, **saved
  maps stay** as they are, and Undo brings everything back.
- **Move**: drag a result (or a cited work) to where you want it; on a touch
  screen hold your finger or pen still for a moment first, so a swipe still
  scrolls.
  <kbd>Alt</kbd> + arrow keys move the focused result. **Reset layout** puts
  everything back.
- **Pin**: pick a result on the map and press **Pin** (just the result), or
  under **Pin with** choose **+ uses** (with everything it uses, directly or
  not), **+ used in** (with everything that uses it) or **+ both**. Pinned results get a pin on
  the map; what a pin brings along gets a dashed outline. You can also pin from
  the text: a pin appears by a result's heading when you rest on it, and
  **Keep** → **Add to my pins** on the "What does this use?" bar pins the
  result with what it shows.
  **+ uses, as a set** pins the result with everything it uses and keeps that
  as a [pin set](#everything-pinned-in-one-place) of its own ("Lemma 2 with
  what it uses"); your other pins stay pinned.
- **Pin an equation**: rest on a numbered equation and click the pin that
  appears at its left (or tick it after **Pin results…** or **Change**). A pinned equation
  shows on the map as a small round node, linked to the results that refer to
  it. Equations a result's statement or proof refers to come along with a
  **+ uses** pin anyway.
- **Read pinned items**: on the map, or in the [Pins tab](#the-side-panel-contents-map-pins-notation)
  (VS Code also: **TeXglass: Show Pinned Results…**), shows only what is pinned,
  with the headings of their sections and the title; the rest is hidden. Proofs
  come along folded to their first line; click one to open it. Under each
  pinned result, **Rests on** lists what it rests on, folded (see
  [Handouts](#handouts-print-or-epub)). **‹** and **›** on its bar (or
  <kbd>J</kbd> and <kbd>K</kbd>) go to the next and previous pinned item, in
  your reading order, with a count such as 2/5. **Handout & share** opens a small
  menu: **Print handout / PDF** and **Handout as EPUB** make a handout of the view,
  **Share a link** shares it. **Change** lets you pin or unpin by ticking results and
  equations in the text; **Done** or <kbd>Esc</kbd> shows the whole paper.
- **Pin sets**: put pins in a [pin set](#everything-pinned-in-one-place) with
  **Add to set…** (after pinning, in a pin's **…** menu in the Pins tab, or on a
  preview). Above the larger map, **Save as set…** keeps the pins now as a set
  (a name is suggested, such as "Theorem 2 with what it uses", which you can
  type over) and the sets are listed beside **Sets**: click one there to pin
  exactly those again (**Update “name”** keeps changes under the same name),
  **×** deletes it. **Clear all** clears every pin (symbols too), not the sets.
  In the side panel the Map tab keeps only the count, **Read pinned items** and
  **Pins tab**; the larger map has them all, since the side panel is out of
  reach there. **Reset map…** leaves the symbols you pinned and the sets alone.
- **Hide**: **Hide from map** leaves a result off the map. **Hidden (n)**
  above the map draws the hidden ones faded, so you can pick one and **Show on
  map** again.
- **Your own links**: pick a result, then **+ It uses…** or **+ Used in…** and
  pick the other result on the map (every result shows while you do, linked or
  not). Your links are drawn in a dashed accent line and count everywhere a
  link counts: "What does this use?", **Uses**, previews and pins. **Remove…**
  puts a **×** by each link to take it away (the paper's links come back with
  **Restore**).
- **Lock** (checkbox above the map) stops dragging, hiding and link changes
  until you untick it; it is remembered for every paper.

### Everything pinned in one place

The **pin** in the toolbar (web viewer, browser extension and the Overleaf
panel; in VS Code it floats at the top right of the preview once something is
pinned) shows how many things are pinned, and a click opens the side panel's
**Pins** tab (**My pins** and **Pin sets**). A second click goes back to the
tab you were on, or closes the panel if the pin opened it. A document with no
sections has no side panel: there the list opens under the pin instead.

**Pinning is one tap.** The moment something is pinned, a bar at the bottom
says **Pinned** *Lemma 2.3* with **Add note** (why you pinned it), **Add to
set…** (a theme such as *Proof techniques*; **New set…** starts one), **Undo**
and **×**. None of it is required: the bar goes away on its own, or when you
tap elsewhere. What you can pin:

- **Results** and **Equations** pinned on the map, from the text, or with the
  pin on a reference's preview (a result pinned with what it uses says so).
  Unnumbered displayed equations have a pin at their left too (listed as
  "Unnumbered equation" with the start of the formula; they are not drawn on
  the map);
- **Proofs**: rest on a proof and click the pin just after its title
  (**Proof.**), on the left like a result's pin by its heading (on a phone or
  tablet these pins always show, by every result and proof); under
  **Read pinned items** a pinned proof shows in full, not folded;
- **Figures** (and tables with a caption): rest on one and click the pin at its
  top right, or the pin on its reference's preview;
- **Notation**: symbols and macros pinned in the **Notation** tab or with the
  pin on a notation preview;
- **Text**: passages pinned with **Pin** on the bar that appears when you
  select text (see [Your own highlights and notes](#your-own-highlights-and-notes)).
  To pin one step of a proof, select its sentence and tap **Pin**.

Last in Settings, **About TeXglass** shows the version and links to the source
code on GitHub, this guide, the issue tracker (to report a problem or ask for a
feature), the license and the support page. On a phone, this is where to find
the GitHub repository.

On a phone Settings fills the screen. The **‹** arrow before its title stays at
the top while the list scrolls, and it, **Done**, or the phone's own Back
(button or swipe) close it and return you to the paper.

Tap a row to jump to it; its **…** menu has **Add note**, **Add to set…**,
**Move up** / **Move down** and **Unpin**. **Clear all** unpins everything,
after asking (your pin sets and notes stay; the reading order goes, so new pins
start in the paper's order). <kbd>P</kbd> pins (or unpins) what is under the
pointer, or the selected text; <kbd>J</kbd> and <kbd>K</kbd> go to the next and
previous pin. **Read pinned items** changes the view, not what is saved: it
shows only the pinned results, proofs, equations and figures and the
paragraphs holding pinned text, with what each pinned result rests on folded
under it, until **Done**; **‹** **›** on its bar step from one pinned item to
the next, and **Handout & share** makes a handout of it or shares it. Opened
from a set, it shows that set's items. On a phone the pin sits in the toolbar
and opens the side panel as a drawer on the Pins tab.

**Add to set…** on a preview, after pinning or in a pin's **…** menu sends the
item to a named set without copying it: a pin in two sets is one pin, with one
note. Recent sets appear first, and **New set…** starts a set from that item.

### Sets across papers: pins from several papers

A set across papers gathers results from several papers in one list, for a talk
or a literature review ("Mixing times": Theorem 2 of one paper, Lemma 4.1 of
another). You add to one from a paper's **Pins** tab, and find them all in
[My library](#my-library-papers-and-sets) under **Sets** (web viewer and browser
extension):

- Pin things in a paper, then, on the **Pin sets** page of the **Pins** tab,
  **+ Add the N pins here to a set across papers…**, type a name (or pick one
  you have) and **Add**. Results, equations, figures and proofs go in, with
  their pin notes; symbols and text passages stay out. Open the next paper and
  do the same with the same name.
- To add a subset, type in **Search pins** in **My pins**, open **Add these
  to…**, and pick a destination under **Sets across papers**. **New set across
  papers…** starts one from them.
- Under **Sets across papers** the Pins tab names your sets and has **Open in
  My library**. There, click a set to open it: its items are grouped by paper,
  the open paper marked "open". Click an item to go to it, in this paper or in
  its own (from your offline copy if you have one, else from arXiv or GitHub;
  a paper from your computer that is not kept offline can't be opened from
  here). **×** by an item takes it out; **×** by a set deletes it. The pins in
  the papers stay either way.
- Sets across papers follow you to your other devices with
  [notes sync](#your-own-highlights-and-notes), like the papers in your library.

All pins are one kind of thing: a symbol pinned in the **Notation** tab is in the
same list, the same sets and the same order as a pinned lemma, and unpinning it
anywhere unpins it everywhere. Symbols pinned before this were moved over
the first time the paper is opened.

**A study sheet: order and notes.**

- Until you reorder them, pins come in the order they appear in the paper, not
  the order you pinned them in.
- **Move up** and **Move down** in a pin's **…** menu put the pins in the
  order you want to read them (the menu stays open, so you can move a pin
  several places). Dragging pinned rows in the **Notation** tab changes the
  same order.
- **Add note** in the **…** menu (or on the bar that appears after pinning)
  adds a one-line note on why you pinned it, such as "use this bound in my
  proof". <kbd>Enter</kbd> or **Save** keeps it, <kbd>Esc</kbd> leaves it as it
  was; clear the text to take it off. The note shows under the item, in every
  set the pin is in.
- **Read pinned items** then opens with a **Reading order** box at the top,
  listing the pins in your order with their notes (click one to go to it), and
  each pin's number and note just above it in the text. Use **Read in this
  order** to arrange the blocks on screen in the same sequence as the
  [handout](#handouts-print-or-epub). Click it again for the paper's order.
  With notes and no custom order, the box lists the notes.

**Make slides (web viewer and browser extension).** Open **More → Present &
export → Slides…**, or in a **Pin set** choose **Make slides from this set…**
to start with one slide per pin, in the set's reading order. The slide builder
opens beside the paper (on a phone, as a sheet over its lower half), with the
slides in a strip on the left and the current slide as a 16:9 canvas.

A slide is made of boxes:

- **From the paper**: while the builder is open, hover over a paragraph,
  theorem, proof, heading or displayed formula and a **⠿ To slide** handle
  appears beside it. Drag the handle onto the slide to drop the block where
  you let go, or click it to add the block to the current slide (on a touch
  screen, tap the block with a finger or a pen first, then the handle). You can also select any part
  of the text and drag the selection onto the slide. The maths comes along as
  TeX and is drawn again on the slide; a theorem keeps its heading
  (*Theorem 2.3*) and is shown in a box with a coloured bar.
- **Pins and notes**: **+ Pin or note** lists your pins and typed reading
  notes. Drag one onto the slide, or click it. These boxes stay linked: if you
  edit the note or the pin's note later, the slide shows the new text.
  **Copy to edit** turns a linked box into your own editable copy.
- **Your own text**: **+ Text box** adds an empty box. Type text and maths in
  it: `$x^2$` inline, `$$…$$` or `\[…\]` displayed, a blank line for a new
  paragraph, and lines starting with `- ` for bullets. The maths uses the
  paper's own macros, and `$\eqref{…}$` or `$\ref{…}$` gives the paper's
  equation and result numbers. **+ Title** adds a
  title box when the slide has none. Double-click a box (or press
  <kbd>Enter</kbd> on it) to type in it again; **Done**, <kbd>Ctrl+Enter</kbd>
  or Escape ends typing.

Click a box to select it. Drag it to move it, and drag its handles (right
edge, bottom edge, corner) to resize it. While you drag, the box snaps to the
middle and edges of the slide and to the other boxes (hold <kbd>Alt</kbd> to
place it freely). With a box selected, the arrow keys move it one step
(<kbd>Shift</kbd> for five steps) and <kbd>Alt</kbd>+arrows resize it;
<kbd>Delete</kbd> removes it. The box tools above the slide make its text
smaller or larger (**A−**, **A+**), show it **Boxed** with its heading or
**Plain**, bring it **To front** or send it **To back**, **Go to source** in the
paper, or **Delete box**. A box whose content does not fit gets a red shadow
along its bottom: make it bigger, make the text smaller, or split it.

**Split a long box.** **Split** cuts a long paragraph or theorem into smaller
boxes, stacked where it was: at blank lines, or, for a single paragraph, at
the ends of sentences. A displayed formula is never cut and stays with the
words that lead into it (*… satisfies*) and those that follow it (*where …*).
While typing in a box, **Split at cursor** cuts it in two exactly where the
cursor is. Then move a piece to another slide with **To next slide** (a new
slide is added after the last one), or drag the box onto a slide in the strip.

**Slides and decks.** **+ Slide** adds a slide after the current one,
**Duplicate slide** copies it, and **Delete slide** removes it. Drag slides in
the strip to reorder them, or press <kbd>Alt+↑</kbd> / <kbd>Alt+↓</kbd> there.
**Tidy layout** arranges a slide's boxes under its title. **Undo**
(<kbd>Ctrl+Z</kbd>) takes back the last change. A deck has a title, and
**New deck** starts another one for the same paper; pick between them with
the menu at the top. Drag the builder's left edge to give it more or less room.

**Speaker notes.** Under the slide, write what you will say. From **All my
notes**, use **Add to slide…** on a typed note, pick a deck and slide, then
**Show on slide** or **Keep in speaker notes**: the builder opens on that
slide. Notes kept in the speaker notes are listed under them, with **Show on
slide** to put one on the slide instead. Ink-only notes can't be linked yet,
but a typed note can be linked even if its original passage is missing.

**Present.** **▶ Present** shows the current slide full screen, scaled to fit.
Use the arrow keys, Space, Page Up / Page Down, or click the right or left
part of the slide to go forward or back; **Home** and **End** go to the first
and last slide. <kbd>N</kbd> (or **Notes**) shows your speaker notes under the
slide; they are not on screen otherwise, and every presentation starts with
them hidden. Escape (or **Exit**) returns to the
builder, on the slide you ended on.

**Export.** Under **Export**, **Download Markdown** makes a copy of the deck,
box by box from top to bottom, with source citations and links where
available (tick **Speaker notes in Markdown** to include them; the tick applies to
the current deck only and clears when you switch deck or paper).
**Print / save as PDF** prints one slide to a landscape page, so your
browser's *Save as PDF* gives a PDF of the deck. **Delete deck** deletes it
(your pins and notes stay).

The slides link to the original notes and pins; editing or reordering slides
never changes them. Decks are per paper and kept in this browser. To have
them on your other devices too, tick **Also sync my slide decks** in **Sync
notes with GitHub…** (it is off until you do): each deck then goes whole to
the same secret (unlisted) Gist that holds your notes. That copy includes
slide text, passages copied from the paper and speaker notes. With encryption
on, it is encrypted before upload; without encryption, someone with the Gist
link can read it. Decks are never sent to a public Gist. The tick is for the sign-in it was
given under: signing out, or using another token, turns it off again.
When the same deck is changed on two devices, the later change wins; a deck
deleted on one device is deleted on the others. If the browser cannot save
them (for example because its storage is full), the builder says so and keeps
your changes while the tab is open, so download or print the deck. For a
private GitHub paper decks last only for the session and are never synced.

**Pin sets.** A set is a theme you file pins under, such as *Proof techniques*
or *Exam revision*.

- Add a pin to a set with **Add to set…** (after pinning, in its **…** menu or
  on a preview); **New set…** there starts a set with it. One pin can be in
  several sets without being copied: it keeps one note, and unpinning it does
  not take it out of its sets.
- **Pin sets** at the top of the Pins tab lists the sets with their sizes; tap
  one to open it. The set's name shows at the top of the list, **‹** goes back
  to the sets and **Back to My pins** (or **My pins** at the top) to all your
  pins. Opening a set lists its items; it does not change what is pinned.
- In an open set, **Read pinned items** shows only its items, in the set's
  order with their notes; **Remove from this set** in a row's **…** menu takes
  one out (it stays pinned); **Delete set** deletes the set after asking.
- **Add all to…** → **New set…** under My pins saves everything pinned now,
  with its order, as a set.
- Sets are the same thing as the map's saved maps: they are listed above the
  larger map too (**Sets**, **Save as set…**), where clicking one pins exactly
  its items. Maps saved before sets held only the map's pins.

Pins, their order and notes and the sets are kept with your notes, so they
sync with them and go into exported notes files. A document typed into the web
viewer keeps them in this browser, under its name. In the Overleaf panel they
stay in this browser.

**Share** in **Read pinned items** carries the order, the notes and the set's
name in the link: the person who opens it sees the same reading order box.
**Keep these pins** adds the notes too (where they have none of their own) and
the order (when they have no order yet).

#### What a pin rests on

Under each pinned result (and numbered equation) in **Read pinned items**, a
folded line **Rests on** names the definitions it refers to and the notation its
formulas use, such as "Definition 2.1, Definition 2.3 · notation 𝓕, μ". Click it
to open: each definition is shown in full (or marked "shown in this view" when
it is pinned too), and each symbol with the sentence (or the author's
`\tgdefine` words) that introduces it. The names link to where they are. The
definitions come from the map's links (a definition a pinned result refers to,
and the definitions that one refers to); the notation from the
**Notation** tab, as on hover.

#### Handouts (print or EPUB)

**Export handout** (or **Handout & share**, when sharing is available) on the bar
of **Read pinned items** offers **Print handout / PDF** and **Handout as EPUB**.
Both use the current view, not the whole paper:

- the title, then your **Reading order** with the notes (when you made an order
  or wrote notes);
- each pin in your order (else the paper's), with its number and note, the
  section it comes from, and its proofs that you opened;
- what the pins brought along (a pin **+ uses**) under **Also in this view**;
- at the end, **Definitions and notation used**: every definition and symbol
  the pins rest on, once.

**Print** prints it, or saves it as a PDF from the print dialog (in VS Code it
opens in the browser, ready to print); **EPUB** downloads it as a short e-book
named after the paper, `…-handout.epub` (in VS Code, a save dialog). A
shared view makes the same handout.

## Understanding the logic

- **What does this use?** The small button by a theorem's heading shows only
  that result, the results it rests on (directly or not), the equations they
  refer to and the works they cite, with the rest of the paper hidden
  (section headings stay). It opens in
  [Read pinned items](#everything-pinned-in-one-place) as a **temporary pin
  set**: your own pins stay as they are, and nothing is kept unless you say so.
  - The result's own proof is open; the proofs of the others stay folded to
    their first line until you click them.
  - Switch to **Used in** (or **Both**) for the other direction, and step
    through the results with **‹** **›** in the bar (or <kbd>J</kbd> /
    <kbd>K</kbd>).
  - Choose **Direct** to start with one level of links. **Expand branch**
    beside a result shows the next level for that result, and **Collapse
    branch** folds it back. **All levels** shows the full dependency chain.
    TeXglass uses your last choice when you open another dependency view.
  - Results reached only through a guessed link get a dashed outline.
  - **Change** lets you take results away from the view or add others
    (click them), without touching your own pins.
  - **Keep** → **Save as pin set** keeps what is shown as a
    [pin set](#everything-pinned-in-one-place) of its own ("Lemma 2 with what
    it uses"), to open later; **Keep** → **Add to my pins** pins it along with
    your other pins.
  - **Handout & share** makes a handout of what is shown, as an EPUB too, or
    copies a link to this view; the **Rests on** line under each result
    folds out the definitions and notation it uses.
  - A map on show lights up the same results, and picking a result on the map
    moves the view to it.
  - **Done** or <kbd>Esc</kbd> ends it and throws the temporary set away;
    your own pins are back as they were.
- **Uses** in the Navigate bar: the same, chosen by name, with what a result
  uses and what uses it as two lists; or every result that uses a given
  lemma, assumption or equation, and not another; see
  [Uses](#finding-your-way-navigate-go-to-uses).
- **Step through a proof.** The **Step through** button by a proof's heading
  shows the proof one sentence at a time, like a slide reveal (a list item
  is a piece of its own too). Works on any paper; the author changes
  nothing.
  - <kbd>→</kbd>, <kbd>Space</kbd>, **Next** or a click (a tap) on the proof's
    text shows the next piece; <kbd>←</kbd> or **Back** goes back. The bar
    under the proof stays in view and counts the pieces ("5 / 20").
  - The piece just shown is highlighted; the rest of the proof is hidden until
    you get there.
  - **Nested parts** open while you step through them and fold to their first
    line once you are past them: a claim with its own proof, a proof inside
    the proof, a paragraph starting "Case 1.", "Step 2:", "Part (ii)." and
    what follows it, a long list item. **▸ 3 more** opens a folded part
    again; **▾ fold** folds it.
  - References and citations show their usual previews while you step
    (on hover, or a bottom sheet when you tap one on a phone), so you can
    look up a lemma without leaving your place. <kbd>Esc</kbd> closes an open
    preview first.
  - **Show all**, <kbd>Esc</kbd>, **Stop** on the heading, or **Done** after
    the last piece ends it and shows the whole proof again. Folding the proof
    ends it too. Proofs with fewer than three pieces have no button.
  - A piece ends only at a full stop (or ! or ?), never at a comma or a
    formula: a displayed equation stays with the sentence it belongs to, and
    so does the text after it ("…, where …") until the full stop, which may
    be the one ending the equation. Full stops after "e.g.", "Lemma 2.",
    initials and the like don't count. An author using `texglass.sty` can
    mark the pieces with `\tgstep`; a proof with such marks is cut only
    there.
  - Settings: **Step through proofs**. VS Code: `texglass.stepThroughProofs`.
- **Read pinned items**: see only the results and numbered equations you
  pinned (see [Pins and your own map](#pins-and-your-own-map)). Start it from
  the Pins tab or the map's **Read pinned items**, or **TeXglass: Show
  Pinned Results…** (VS Code, also in the preview's `…` menu).
  - With nothing pinned yet, **Pin results…** in the Pins tab gives every
    result and numbered equation a tick box; click one to pin it, again to
    unpin it. **Read pinned items** shows only
    those, with the headings of their sections and the paper's title.
  - The proof of a shown result comes along folded to its first line. Click
    it to open it; its fold arrow folds it again.
  - **‹** **›** (or <kbd>J</kbd> / <kbd>K</kbd>) go from one pinned item to the next.
  - **Handout & share** → **Print handout / PDF** on the bar prints exactly that view, to a printer or as a PDF:
    the pinned results and equations, and only the proofs you opened. For
    example, pin Theorem 1 with what it uses and (3.4), open the proof of
    Theorem 1, and print. <kbd>Ctrl+P</kbd> (web viewer) and **TeXglass:
    Print / Save as PDF** print the view too.
  - **Change** goes back to ticking; **Done** or <kbd>Esc</kbd> shows the
    whole document again.
- **Hypothesis checker** and **cited theorems**: see
  [Previews on hover](#previews-on-hover).
- **Reading progress**: see [Reading a paper](#reading-a-paper).

## Comparing versions

See what changed between two versions of a paper, block by block: theorems,
proofs, equations, headings and paragraphs are matched by their `\label`, their
heading or their place in the text, not line by line, so a result that moved
or was renumbered is still the same result.

- **Web viewer**: **… → Compare versions…**. For an arXiv paper, pick two
  versions (v1, v2, … with their dates); the newer one opens and what changed
  since the older one is marked. For any document, **choose the earlier
  file** to compare with a `.tex` file from your computer, such as an earlier
  draft. A link like `?arxiv=2106.10340v2&compare=v1` opens a comparison
  straight away.
- **Browser extension**: *Compare v1 → v2* on arXiv abstract pages of papers
  with more than one version (the version shown against the one before it).
- **VS Code**: **TeXglass: Compare with Last Commit** compares the preview
  with the document (and its `\input` files) as it was in git `HEAD`, and
  **TeXglass: Compare with Another Version…** with any `.tex` file. The marks
  follow your edits as you type; **TeXglass: Stop Comparing** ends it.

What you see:

- **Changed** blocks get an amber bar, with the new words and formulas marked
  in green. The tag on them (*Changed · show v1*) opens the old version
  underneath, its removed words struck through in red.
- **New** blocks get a green bar; **removed** ones stay where they were, as a
  folded red box: click its tag to read it. **Moved** blocks (the same label
  somewhere else) get a purple bar.
- The **bar at the bottom** counts the changes; **‹ ›** step through them,
  the list jumps to one by name (*Theorem 2.3 (changed)*, *Proof of Lemma 4.1
  (changed)*, *Equation (3.2) (new)*, *Text in §2 (removed)*), **Only
  changes** hides everything that did not change (headings stay), and **×**
  stops comparing.

## Your own highlights and notes

In the web viewer, the browser extension's viewer and VS Code (not the
Overleaf panel).

- **Highlight**: select text and pick a colour (yellow, green, pink, blue)
  from the bar that appears below the selection; click a highlight to recolour
  or remove it. The bar stays clear of the system's own menu (copy, look up,
  share), which opens above the selection; on a phone or tablet it also sits
  below the selection handles, and appears once a long press has selected.
- **Pin**: the pin on that bar pins the selected text (it is highlighted
  yellow unless it already has a colour), so it shows under **Text** in the
  toolbar's **Pinned** list; click there to come back to it. A selection over
  several paragraphs is one pin, and **Read pinned items** and its handout keep
  every paragraph it runs through. Click a pinned
  highlight and the pin again to unpin it (the highlight stays). Pinned text
  syncs with your notes.
- **Add note**: select a passage and choose **Add note** on that bar; or
  drag the **note pad** (bottom right) onto any line. Drag the pad's dotted
  handle to move the pad itself (arrow keys on the handle work too). Drag a
  note in the margin to move it to another line. A formula too wide for its
  note scrolls sideways instead, so drag such a note by its text.
- **askAI**: the **askAI** button at the end of that bar (also on a
  highlight you click) asks a chatbot about the passage, with no API key and
  no TeXglass server. It copies a prompt holding the selected text (its
  formulas as LaTeX), where it is (section, result or proof), the paragraph
  around it, the statement it belongs to (in a proof: the result being proved,
  and the proof up to the passage), the definitions and notation it uses in the
  paper's own words, and the results and equations it refers to. A small panel
  lets you pick the question (**Explain**, **Why is it true?**, **In simpler
  terms**) or type your own, then **Open Claude** or **Open ChatGPT** opens the
  chat in a new tab with the prompt filled in (a long prompt is left on the
  clipboard to paste), or **Copy prompt** copies it again. Opening a chat
  sends the prompt, so the passage and its context, to that site in the link,
  also for a local, unpublished file; use **Copy prompt** to read it first and
  paste it yourself. If the clipboard refuses, the whole prompt shows in the
  panel to copy by hand. <kbd>Esc</kbd> closes the panel; on a phone it is a
  sheet along the bottom. When the
  [AI assistant](#ai-assistant-chat-with-your-own-ai-account) is on and set up
  with your key (web viewer and browser extension), the panel also has **Ask
  assistant**: it opens the assistant's chat and sends the same prompt there,
  with the question you picked, so the answer comes from the provider you set
  the assistant up with, and you can ask follow-ups or have it write notes. The
  chat shows the question and the start of the passage; the whole prompt goes
  to the model. If the assistant is still answering, the prompt waits in its
  box until you press **Send**. Without a key, in VS Code, for papers from
  private repositories or with the assistant switched off, the button is not
  there.
- In a note, use `$…$` for inline maths and `$$…$$` for a display equation.
  `\(…\)` and `\[…\]` also work. The editor previews maths as you type, and
  saved maths renders in the margin and **All my notes**, using the paper's
  own macros; `$\eqref{…}$` or `$\ref{…}$` gives the paper's equation and
  result numbers. <kbd>Ctrl+Enter</kbd>
  saves, <kbd>Esc</kbd> cancels. The editor shows the nearby result or section
  and a short excerpt with its equations. On desktop it opens in the margin; on
  phones it opens as a bottom sheet above the keyboard. **Save** returns you to the passage.
  **Cancel** leaves existing notes and highlights alone. Open a note's margin
  marker and choose **Edit** to make changes, by touch or keyboard.
- Choose **More → Study → All my notes** in the web viewer (or choose **All my notes** in the margin) to see your typed and handwritten
  reading notes in paper order, with equations in the quoted passages. Your own
  note stands out in a card tinted with its highlight colour; the words quoted
  from the paper sit under it as a smaller, muted quote marked **From the
  paper**, and the result or section it belongs to is a small heading. Search by
  note text, result, section, or the whole quoted passage (not just the excerpt). Tap a note
  to return to its passage, opening a folded proof or section around it if
  needed. On a wide screen the list stays open beside the text with your search,
  so you can go from note to note; on a phone the drawer gets out of the way.
  Notes with a missing anchor stay readable under **Passage not found** and
  don't jump to an approximate line. Boards saved from the [scratch
  pad](#scratch-pad-work-it-out-beside-the-paper) show here and in the margin
  too (tap one, or its **Open board** button, to see it large). Choose
  **Edit** on a typed note to change it without leaving the list: on a wide
  screen the editor opens in the row, on a phone as a sheet, and **Save** (or
  Ctrl+Enter) brings you back to the list; Esc or **Cancel** leaves the note
  as it was. Choose
  **Delete** on a row, then **Delete note?** within a few seconds, to remove
  that reading note without leaving the list. An attached highlight or pin stays, and deleting a board note
  doesn't clear the original scratch pad. **This passage** returns to the regular
  margin, with the author's notes and todos. Plain highlights and notes on Pins
  aren't included in this list.
- Each paper's notes are one small file, `paper.texglass.json`, keyed by the
  paper: its arXiv id, its GitHub path, or for a `.tex` file its name and title.
- Notes are anchored to the text they mark (a quote plus its surroundings),
  not line numbers, so they find their place in a revised paper; a note whose
  text has gone shows "Text not found".
- **Where they are kept**:
  - VS Code: `name.texglass.json` beside the `.tex` (the `.tex` is never
    changed). Hide them with **TeXglass: Show or Hide Highlights and Notes** or
    `texglass.studyTools`.
  - Web viewer and browser extension: in the browser, per paper (an arXiv
    paper keeps its notes across versions). The **…** menu has **Highlights
    and notes** to turn them off and on.
- **Export / Import**: **Export notes** and **Import notes…** in the **…**
  menu; VS Code: **TeXglass: Export Highlights and Notes…** and **Import
  Highlights and Notes…**. All of them read the same `paper.texglass.json`.
- **Sync through GitHub**: notes go to a secret (unlisted) Gist in your own
  GitHub account (there is no TeXglass server), and come back
  wherever you sign in. **You sign in once, and from then on it is
  automatic**: it syncs on opening a paper, a few seconds after an edit, and
  when you come back to the tab. There is no button you need to press. In the
  web viewer and the browser extension, your library and sets across papers go
  there too, your slide decks if you tick **Also sync my slide decks**, and
  your [handwriting font](#make-a-font-of-your-handwriting) if you tick **Also
  sync my handwriting font**.
  - VS Code: run **TeXglass: Sync Highlights and Notes with GitHub** once; it
    uses VS Code's GitHub sign-in. While a preview is open, the status bar
    shows **Notes sync on** (its tooltip says when it last synced); click it
    to sync right away or stop. **Stop Syncing Highlights and Notes with
    GitHub** ends it.
  - Web viewer and browser extension: **Sync notes with GitHub…** in the
    **…** menu, then paste a token with only the `gist` scope (the dialog links
    to the page that makes one). Give the token an expiry date, such as 90
    days, rather than *No expiration*: when it runs out, the dialog asks you
    to sign in again. The token is kept only in that browser's storage and
    can read and change all your gists, so sign out on a shared computer. Once signed in, the menu item reads
    **Syncing with GitHub… automatic**, and the dialog shows *Syncing automatically ·
    last synced …*, a **Sync now** link (only to pull in another device's
    change at once) and **Sign out**.
- **End-to-end encryption** (optional): TeXglass encrypts the new synced
  copy of your notes, library, opted-in slide decks and handwriting font
  before upload.
  A Gist token alone does not decrypt it, but someone with write access can
  still change or delete the Gist. Encryption does not protect an unlocked
  device or earlier plaintext copies. Choose a long, unique passphrase (at least 8
  characters) and type it **once on each device**; each device then keeps a
  key made from it (the browser's key store, or VS Code's secret storage),
  never the passphrase itself.
  - Turn it on: web viewer and browser extension, **Sync notes with GitHub…**
    → **Encrypt with a passphrase…**; VS Code, **TeXglass: Encrypt Synced
    Highlights and Notes…** (also in the status bar item's menu). GitHub keeps
    earlier versions of a Gist, so your notes move to a new secret Gist.
    The old one stays for now, marked as moved, so that nothing a device with
    an older TeXglass still writes there is lost.
  - Your other devices say *your synced notes are encrypted* and ask for the
    passphrase in the same dialog (VS Code: a notice with **Enter
    Passphrase…**). Until then they keep their notes and send nothing.
  - **If you lose the passphrase, the copy on GitHub cannot be recovered.**
    The notes on each device stay; **Lost the passphrase? Start again**
    encrypts them under a new passphrase and throws the old copy away.
  - **Turn encryption off** puts the notes back in plain text, and your other
    devices follow. Papers from private repositories stay on the device that
    turned it off, and in the gist only in encrypted archives. An archive comes back when
    you encrypt again with its original passphrase. Changing passphrases
    does not overwrite older archives.
  - **Old plain copies**: an older TeXglass does not see the encrypted gist,
    so it goes on writing to the old gist, or makes a plain one of its own.
    Up-to-date devices take those notes in on each sync, and the dialog (VS
    Code: the same command) says how many plain copies there are, with
    **Delete the old plain copies…**. Use it once TeXglass is updated on
    every device: until then GitHub keeps your notes readable in those gists
    and their history. Notes written to them during cleanup are taken in
    first; a copy that keeps changing is kept, and TeXglass says so. A gist
    that also holds files of your own is kept with only TeXglass's files
    taken out: its history on GitHub still shows your old notes. The sync
    dialog (VS Code: the same command) keeps listing it, with a link, on
    every device until you delete that gist on GitHub.
  - Once you connect GitHub notes sync on a device, updated versions stop
    writing notes to browser sync or VS Code Settings Sync on that device,
    even before the device knows whether the gist is encrypted. Existing
    browser sync notes are taken in and removed after encrypted sync
    connects. A copy VS Code Settings Sync made before stays in your Settings
    Sync data until you reset it there. Update all devices before relying
    on encryption.
  - Papers from [private GitHub repositories](#web-viewer) sync only
    while encryption is on.
- **Without GitHub**: the browser extension also syncs with your browser's own
  sync, and VS Code with Settings Sync.
- Changes on two devices are merged note by note: the later edit wins, and a
  deleted note stays deleted. Reading progress and hypothesis ticks travel
  with the notes.
- **Clearing**: Settings (gear) has **Clear notes in this paper…** and **Clear
  all TeXglass notes…** under *Your notes*. Each asks first, says what there is,
  and has a box for each kind of thing to clear, all ticked: **Highlights and
  notes** (with handwritten notes and pinned passages), **Pins and the map**
  (pins, pin sets, the reading order and pin notes, and what you moved, hid or
  linked on the dependency map) and **Reading progress** (with hypothesis
  ticks). Clearing reaches your other devices through every kind of sync, the
  same way a deleted note does, and cannot be undone, so export first to keep a
  copy. **Clear all** also clears papers kept only in your GitHub gist; when you
  are signed in to GitHub and it cannot be reached, it clears nothing. Your
  library, offline papers and your settings stay. VS Code: the same in the preview's
  Settings panel, or **TeXglass: Clear Notes in This Paper…** and **Clear All
  TeXglass Notes…** (which clear everything); a `paper.texglass.json` next to a
  .tex file that is not open is emptied when you next open it.

## Scratch pad: work it out beside the paper

*Web viewer and browser extension.* The **Scratch pad** button in the toolbar
(on a phone, in the **…** menu) opens a blank board beside the paper, for working
out the details of a theorem by hand. It is made for an iPad with an Apple
Pencil and works with any pen, a finger or a mouse.

- **Write** with the pen in black, blue, red or green; the **eraser** rubs out
  a stroke when you go over it. **Undo** (or <kbd>Ctrl+Z</kbd> on the board)
  takes back the last stroke, move, removal, or added or deleted page.
- **Pen thickness.** The button after the eraser (a squiggle drawn in your
  pen's colour and thickness) opens **Fine**, **Medium**, **Thick** and **Very
  thick**. New strokes take the thickness you pick and what you already wrote
  keeps its own; picking one while on the eraser goes back to the pen. The
  choice is kept on this device, like the colour. On a keyboard, the arrow
  keys move through the thicknesses and <kbd>Enter</kbd> or <kbd>Esc</kbd> closes the list.
- **Switching to the eraser quickly.** Tap the eraser again to go back to the
  pen you had, so one tap switches each way. Hold the eraser button down with
  a finger of your other hand and the pen rubs out until you let go. On a
  keyboard, <kbd>E</kbd> switches between the eraser and the pen. A pen with an
  eraser end or an eraser button (Surface Pen, Wacom and similar) rubs out with
  it by itself. Safari does not pass the Apple Pencil's double-tap or squeeze
  on to web pages, so those still do what iPadOS does with them elsewhere and
  do not switch the scratch pad's eraser.
- **Scribble to erase.** Scribble quickly back and forth over something you
  wrote, as when crossing it out, and it is rubbed out with no eraser needed:
  every stroke the scribble goes over (and that lies mostly under it) goes, and
  so does the scribble. One **Undo** brings it all back. A scribble over a blank
  spot stays as you drew it, and handwriting that only zigzags as it moves on
  (like *mmm* or *www*) is not taken for one. It is on to start with; **⋯ →
  Scribble to erase** turns it off and on, and the choice is kept on this device.
- **Move a group with Lasso select.** Tap the loop icon, then draw around
  handwriting or the centers of cards, including text notes, pictures and
  pinned results. Drag inside the dashed outline to move the group. **Undo**
  moves it back in one step. Tap the loop again or press <kbd>Esc</kbd> to
  return to writing. When the loop button has keyboard focus, the arrow keys
  nudge the selected group. On a touch screen, two fingers still scroll.
- **Pages.** **+ Page** at the bottom of the scratch pad adds a blank page after
  the one you are on, and **‹** and **›** go between pages. **Delete page**
  removes the page on screen; if something is written on it, the button asks
  **Delete page 2?** first, and **Undo** brings the page back.
- **Palm rejection.** Once a pen has written on the board, fingers only scroll
  it and move cards, so a resting hand leaves no marks. **⋯ → Fingers write
  too** lets a finger write again. Without a pen, one finger writes and two
  fingers scroll.
- **Bring in the paper.** **+ Add** lists what you have pinned (results,
  equations, proofs, figures, symbols, passages); tap one and it lands on the
  board as a card with its maths drawn. Or tap (or point at) a theorem,
  formula or paragraph of the paper and choose **To scratch pad** beside it,
  or drag that button onto the board. A reference's or a cited theorem's
  [preview](#previews-on-hover) has a **To scratch pad** button too (on a
  tablet, in the sheet a tap opens), for a displayed equation, theorem or
  figure you meet while reading. Cards land on the page in view. Write over and around the cards; drag a
  card by its top bar to move it, by its corner to make it wider or narrower,
  and **×** takes it off the board.
- **Pictures.** **+ Add → Paste** puts the picture (or text, with `$…$` maths)
  from the clipboard on the board; <kbd>Ctrl+V</kbd> works too, and so does
  dropping an image file on it. **+ Add → Picture from this device…** picks a
  photo or a file.
- **Left or right.** **⋯ → Move to the left** (or right) docks it on the other
  side; drag its edge to make it wider. The board grows downwards as you fill it.
- **Save image** draws the page on screen as a PNG picture, cards and maths
  included: on an iPad or phone it opens the share sheet (Save Image, Files,
  AirDrop, Notes…), on a computer it downloads `scratch-<paper>.png`
  (`scratch-<paper>-p2.png` for page 2 when there are several). **⋯ → Save all
  pages as images** saves every page, one picture each.
- **Save as a note** (the note button beside **Save image**) keeps a copy of
  the page on screen as one of your notes on the paper, in the margin beside where you
  are reading. It shows small in the margin and in **All my notes**; tap it
  (or its ⤢ button, or **Open board** in **All my notes**) to see it large,
  and **Edit** adds words to it. Saving
  that page again updates its note (while it is still there), and **⋯ → Save as a new
  note** makes another one. Pen strokes are kept as lines, so they take
  little room; pasted pictures are made smaller for the note (and smaller
  again if the board would not fit in about 200 KB). Saving needs
  **Highlights and notes** turned on. For now a board note stays in this
  browser: it is left out of [GitHub sync](#your-own-highlights-and-notes)
  and the browser's own sync, because an older TeXglass on another device
  would show it as an empty note, and saving or clearing that would delete it.
  **Export notes** includes it.
- **Stays on this device.** Each paper has its own board, kept in this
  browser and never synced; save it as an image to keep or share it. **⋯ → Clear this page** empties the page on screen
  (Undo brings it back). The scratch pad and the slide builder take turns beside the paper.

### Make a font of your handwriting

**… → Make my handwriting font…** (in the toolbar's **…** menu, under **Your
handwriting**) opens a sheet of boxes,
one for each small letter, capital, digit and punctuation mark (94 in all), and optional boxes for Greek letters and maths symbols.
Write each character once in its box with the pen (or a finger or the mouse),
standing on the baseline: small letters up to the dotted line, capitals and
digits up to the top line, tails such as those of *g* and *y* below the
baseline. A faint letter in each empty box shows what goes there, and the
chips at the top jump to **Small letters**, **Capitals**, **Digits**,
**Punctuation and symbols**, **Greek letters** and **Maths symbols**.

The last two are optional and folded until you open them: Greek letters
(α to ω with the variants ϵ ϑ ϖ ϱ ς ϕ, and the capitals that differ from
Latin ones, Γ Δ Θ Λ Ξ Π Σ Υ Φ Ψ Ω) and common maths symbols (the minus sign
− that formulas use for `-`, ± × ÷ ⋅ ≤ ≥ ≠ ≈ ≡ ∼ ∈ ∉ ⊂ ⊆ ∪ ∩ ∅ ∞ ∂ ∇ ∀ ∃ ¬
→ ⇒ ⟹ ⇔ ⟺ ↦ ∘ ′ ⟨ ⟩ ∑ ∏ ∫). In the handwritten look, formulas then write
those characters in your hand too, for example `\alpha`, `a-b`, `\le`,
`\ne`, `\notin`, `\implies` and an inline `\sum`. A dashed middle line in
the maths boxes, and in + = < >, shows where they sit. Large display sums and integrals,
square roots and brackets that stretch stay as KaTeX draws them. The count
at the bottom shows the 94 basic characters and, separately, how many Greek
and maths ones you wrote.

- **Fix a character**: **×** under its box clears it to write again; **Undo**
  (or <kbd>Ctrl+Z</kbd>) takes back the last stroke, clear or **Clear all**.
  Once a pen has written, fingers only scroll the boxes, as on the board.
- **Boxes** (**Small**, **Medium**, **Large**) sets how big the writing boxes
  are on screen; this device remembers it. It changes nothing in the font,
  since each box's writing is scaled to the same size, so pick what is
  comfortable for your pen: smaller boxes fit more on screen at once.
- **Thickness** (**Light**, **Regular**, **Bold**) sets how thick the pen
  lines of every letter are; you can change it at any time without writing
  again.
- **Pen** sets what your writing is drawn with, in the boxes and in the font;
  you can change it at any time without writing again:
  - **Ballpoint**: a nearly even line.
  - **Fountain pen** (the usual one): follows how hard you press.
  - **Calligraphy nib**: a flat nib held at an angle, thick or thin by the
    direction of the stroke, so it works with a finger or mouse too.
  - **Brush**: a much wider thin-to-thick range, with tapered ends.
  - **Marker**: thick and even, with round ends.
- **Pen pressure**: with a pen that senses pressure (most Apple Pencil
  models, but not Apple Pencil (USB-C); most drawing tablets) the fountain
  pen and brush follow how hard you press, thin where you press lightly and
  wide where you press hard, in the box and in the font (the ballpoint only
  a little). Thickness still sets the overall size. With a finger or mouse
  they write at an even width, the brush with tapered ends.
- **Letters that stand out** get a small **!** under their box: a small
  letter much taller or shorter than your other small letters (or a capital
  than your other capitals, a digit than your other digits, b d f h k l than
  each other), one that sits above or goes below the baseline, or one that
  leans more or less than the rest. Tap the **!** (or rest the pointer on it)
  to see why; a line above **Try it** names them all. Write them again, or:
- **Even out my letters**, a slider from **As written** to **Very even**,
  moves each small letter, capital and digit towards the baseline, the usual
  height of its kind and the usual slant of your writing, in the font only:
  the boxes keep what you wrote, and moving the slider back gives your
  letters exactly as written. The usual height and slant are those of your
  own letters (the middle value of each kind), so the font stays in your hand;
  each kind needs three letters written before its height counts. f counts
  with b d h k l. g p q y (and an f, capital or digit you write through the
  baseline, such as a J) keep their tails and line up by their tops. i and t
  only move onto the baseline, without being resized or straightened; j, whose
  dot and tail reach no line, only leans with the rest. Punctuation, Greek
  letters and symbols stay as written. A letter far off is moved only part of
  the way, so it stays marked. The setting syncs with your font, and an
  older TeXglass that changes the name or thickness leaves it as it is.
- **Try it** shows a line of text in your font as you go. Characters you have
  not written yet come from the usual handwriting (Kalam), so you can start
  with a few letters and add the rest later.
- **Use for the handwritten look** writes the [handwritten notes
  look](#looks-themes-handwritten-notes-zoom) in your own handwriting, in this
  browser, whenever that look is on. Clear the tick to go back to Kalam.
  The same choice is **In my own handwriting** in **Settings**, under
  **Reading**, so you can switch it without opening the font maker.
  Letters you add or change while the font maker is open reach the paper
  (and other TeXglass tabs) when you close it, so writing stays quick.
- **Download font (.ttf)** saves a TrueType font file under the **Name** you
  give it, to install on a computer (open the file) or on an iPad with a font
  app, and use in any program.
- **Sync it to your other devices** (optional): once you [sync your notes
  with GitHub](#your-own-highlights-and-notes), tick **Also sync my handwriting
  font** in that dialog (it is off until you do). The characters you wrote,
  the name and the thickness then go to the same secret (unlisted) Gist, in a
  file of their own, and come back in every browser where you sign in and tick
  it. Each character keeps its latest change, so writing *a* on the iPad and
  *b* on the laptop gives both; a character cleared on one device is cleared
  on the others. Your font goes up a few seconds after you close the font
  maker. With encryption on, it is encrypted too; it is never sent to a public
  Gist. Without the tick, your writing stays in this browser: download the
  font to keep it.
  Pen pressure is newer than the current browser extension and VS Code
  releases. Until those catch up, change letters written with pressure only in
  a font maker that has **Pen pressure** (the web viewer): an older one keeps
  only the line, so editing a letter there, even adding the dot to an *i*,
  flattens it on every synced device.

#### Use a font file you already have

**… → Load a font file…** (under **Your handwriting**, also **Load a font
file…** at the bottom of the font maker) lets you pick a `.ttf`, `.otf`, `.woff` or
`.woff2` font, such as the one **Download font (.ttf)** saved or any
handwriting font you have, and writes the handwritten look in it, in place
of the font you write in the boxes. It also ticks **Use for the handwritten
look**. Characters the font lacks come from Kalam.

The file is kept in this browser only. It is not synced, even with **Also
sync my handwriting font** ticked: many fonts may not be shared, and the Gist
has a size limit. Load it again on each device where you want it. The font
maker says which file is in use; **Remove it** goes back to the font you
write there (or to Kalam). Clearing the tick, or turning off **In my own
handwriting** in **Settings**, stops using it without forgetting it.

#### Your handwriting in VS Code

VS Code has no font maker of its own; it uses the font you made in the web
viewer. Run **TeXglass: Use My Handwriting Font…** (also in the preview's
**…** menu under **Handwritten Notes Look**) and pick where it comes from:

- **From my GitHub notes gist**: the font you synced above (tick **Also sync
  my handwriting font** in the web viewer first). This signs VS Code in to the
  same GitHub account and turns on [notes sync](#your-own-highlights-and-notes)
  if it is not on yet. VS Code only reads the font: characters you add or
  change in the web viewer reach VS Code the next time the preview opens or
  your notes sync, at most once a minute.
- **From a font file…**: the `.ttf` that **Download font (.ttf)** saves, or
  any `.ttf`, `.otf`, `.woff` or `.woff2` font. It is kept on this computer
  only, and used instead of the synced font until you choose **Stop using** it
  in the same command.

Either way, the command switches the preview to the handwritten notes look
with the hand **My own** (setting `texglass.notes.handwriting` = `mine`,
**Hand: My Own** in the menu). Characters your font lacks come from Kalam.
Exported and printed pages carry your font inside them.

## AI assistant: chat with your own AI account

*Web viewer and browser extension.* The **droid** button in the lower right
corner opens a chat about the open paper. The assistant reads the paper itself
(sections, results with their proofs, what each result uses, the passage on
your screen and any text you selected; for questions about the whole paper,
the whole text page by page, every result, the notation, the references, the
dependency map and the LaTeX source with its macros) and can act in TeXglass
for you:

- **go to** a result, equation or section;
- **write, change or delete margin notes** (deleting asks you first);
- **pin or unpin** results, equations (numbered or not), figures, tables and
  proofs, and pin words, a whole paragraph or the text you have selected, each
  with a note if you ask for one;
- **save pin sets**: everything pinned now, or the items it names in a reading
  order; reorder a set, take items out, or delete it (after you agree);
- **make a slide deck** or add slides to one, which opens in the slide builder;
- **edit a deck**: read its slides, rewrite a slide's title, text or speaker
  notes, reorder slides, take a box off a slide, or remove slides (removing
  slides asks you first);
- **export a deck**: open the print dialog (save as PDF) or download it as
  Markdown;
- **switch settings** and the light or dark theme;
- **open another arXiv paper**, or open LaTeX it wrote (a worked example, a
  cleaned-up proof) in place of the paper.

Answers appear as they are written, word by word, so you can start reading
(or press **Stop**) before a long answer is finished. When it needs to read
more of the paper first, the dots show until it starts writing again.

Each change shows a line in the chat with an **Undo** button. Undo puts back
only what that change did, and refuses (saying why) if you or something else
changed the same note, deck or setting since. A chat belongs to one paper: if
you open another paper while the assistant is answering, it stops before doing
anything more, and the next question starts a new chat about the new paper. If
the paper’s text changes, because you edit it in the reader or the file is
reloaded from disk with changes, the answer stops the same way and
the chat goes on about the new version. The chips under an
empty chat start common requests: summarise the section on screen, explain
what is on screen, notes on the main results, slides from your pins. To ask
about a passage, select it and choose **askAI** → **Ask assistant**: the
assistant gets the passage with its statement, definitions and notation (see
[askAI](#your-own-highlights-and-notes)). **New
chat** starts over; **Stop** ends an answer in progress; <kbd>Enter</kbd> sends
and <kbd>Shift+Enter</kbd> starts a new line.

For a first question, try the [worked prompt on the stochastic sewing lemma](../README.md#try-the-ai-assistant).

**Check the paper, then keep what helps.** An answer can point to a result,
equation, section, or proof it read. Tap a source to reveal it in the paper,
including inside a folded proof. On a phone, the chat steps aside; the reader's
**Back** button takes you back to the answer. A source link takes you to the
reported passage; it does not verify the assistant's reasoning. **Save as
note** opens an editable draft on the selected or current passage (or the first
cited source if there is no passage). The note is not saved until you press
**Save**. Sources with a LaTeX \label stay clickable in the note, even if the
result is renumbered. Other sources, and labels removed from a later revision,
show as plain text rather than pointing to the wrong result.

**A bigger chat.** The **enlarge** button (two arrows) in the assistant's
header turns the small window into a side panel the full height of the
window, at the right of the paper, which makes room for it (to the right of
the Contents panel and the scratch pad, if they sit there too). Drag its
left edge to make it wider or narrower (<kbd>←</kbd>/<kbd>→</kbd> on the
focused edge; double-click puts back the default width). The chat keeps at least 300 pixels for the paper when docked. If the side
panels leave too little room, chat floats above the paper and docks again when
there is room; it does not change your saved width. The note pad stays out of
the docked chat's way. The same button brings back the small
window; TeXglass remembers your choice and the width. On a phone the enlarge
button makes the chat fill the screen instead.

**Your own account.** The first time, the key button in the assistant's header
asks for a provider, an API key and a model:

| Provider | What you need |
| --- | --- |
| Anthropic (Claude) | An API key from the Claude Console. |
| OpenAI | An API key from the OpenAI platform. |
| Google Gemini | An API key from Google AI Studio. |
| OpenRouter | One key for many providers' models. |
| Ollama | Ollama running on your computer with a model that can use tools, started with `OLLAMA_ORIGINS` set to the viewer's address (for example `OLLAMA_ORIGINS=https://klepo0.github.io`). No key, and nothing leaves your computer. |

An API key is billed by the provider for what you use. It is not the same as a
ChatGPT Plus or Claude Pro subscription: those can't be used inside other apps
(to use them, copy a prompt with [askAI](#your-own-highlights-and-notes)
instead). TeXglass runs no server: the page sends your messages, and the
parts of the paper the assistant reads, straight to the provider you chose.
Your own **notes, pins and slide decks** are not sent unless you agree: the
first time in a chat that the assistant asks to read one of them, the chat
asks you to **Share** or **Don't share**.

**Where the key is kept.** Only for this tab's session, unless you tick
**Remember the key on this device**. On the web viewer, a remembered key sits
in the browser's storage for klepo0.github.io, where the site's other pages
could read it, so give the key a spending limit. In the browser extension it
stays inside the extension. **Forget key** removes it. Keys are never part of
synced notes.

The assistant is not offered for papers opened from private GitHub
repositories. To hide the droid, switch **AI assistant** off in
[Settings](#settings-switching-features-on-or-off). With the assistant on, the
[note pad](#your-own-highlights-and-notes) sits just above the droid.

## AI apps on this computer (MCP)

*Web viewer and browser extension, in Chrome, Edge or Firefox.* If you use an
AI app on your computer that takes MCP servers, such as **Claude Desktop**,
**Cursor**, **VS Code** or **Claude Code**, it can read and annotate the
paper open in TeXglass, with the subscription you already pay for: no API key
in TeXglass. It gets the same abilities as the
[AI assistant](#ai-assistant-chat-with-your-own-ai-account) (read sections,
results and proofs, search, see what is on your screen; go to results, write
notes, pin, make slides, switch settings, open an arXiv paper), plus
**undo_last_change**.

It can reach the whole paper: **read_paper** gives all of it in reading order
(title, authors, abstract, sections, proofs, captions, footnotes, references),
page by page for long papers, and **read_source** its LaTeX. **list_results**
lists every result, equation or figure with its section and `\label`;
**list_references**, **list_notation** and **dependency_map** give the
bibliography, the Notation tab and the Map. With your OK, **list_pins** shows
your pins and every pin set with what is in it (names, text, passages and your
pin notes, in the set's reading order).

It can collect for you too. **pin** pins a result, a numbered equation, an
unnumbered display (found by a piece of its formula), a figure or table, or
the proof of a result; **pin_text** pins exact words from the paper, the whole
paragraph they sit in, or the text you have selected in TeXglass. Either can
add a note to the pin and put it in a pin set. **save_pin_set** saves a pin
set: what is pinned now under a name (replacing a set of that name asks you
first), or the items the app names, in that reading order, pinned or not.
**order_pin_set** puts a set in a new reading order, **remove_from_pin_set**
takes items out (the pins stay) and **delete_pin_set** deletes a set after
you agree. Each has **Undo**.

It can make a talk and then refine it. **create_slide_deck** and
**add_slides** make slides; **read_slide_deck** shows a deck's slides with
each box numbered (title, your text, linked pins and notes) and the speaker
notes, or the whole deck as Markdown. **edit_slide** rewrites a slide's
title, a text box or its speaker notes; **reorder_slides** puts the slides in
a new order or moves one; **remove_slide_box** takes a box off a slide (a
linked pin or note stays in your pins and notes); **remove_slides** removes
slides after you agree. **export_slide_deck** opens the print dialog in
TeXglass, one slide to a landscape page, so you can save it as a PDF, or
downloads the deck as Markdown. Each edit opens the deck in the slide builder
at that slide and has **Undo**. Linked pins and notes follow the paper, so the
app cannot rewrite them; it can remove the box and write its own text instead.

The app can also open LaTeX it has in TeXglass with **open_tex**: text you
pasted or attached in its chat, or a `.tex` file on your computer (ask it, for
example, to "open ~/papers/draft/main.tex in TeXglass"). For a file, `texglass
mcp` reads only LaTeX files: the one you name and, when it pulls others in, the
LaTeX, bibliography and figure files in its folder. It opens in place of the
paper on screen, after you allow changes, and not while that paper has edits
you have not saved.

**Set it up once.**

1. Install [Node.js](https://nodejs.org) 18 or later.
2. Add TeXglass to the AI app as a local (stdio) MCP server with the command
   `npx -y texglass mcp` (TeXglass 1.4.0 and later).
   - **Claude Code** (and Cowork on your computer): install the **TeXglass
     plugin**, which adds the server for you. In Claude Code, run
     `/plugin install texglass --marketplace klepo0/TeXglass`. The plugin
     runs the TeXglass version it names, and it updates with each release.
   - **Claude Desktop** chat: **Settings → Developer → Edit Config**, then add to
     `claude_desktop_config.json`:

     ```json
     { "mcpServers": { "texglass": { "command": "npx", "args": ["-y", "texglass", "mcp"] } } }
     ```

     and restart Claude Desktop. Chat does not start servers from plugins,
     so add it here even if you installed the plugin.
   - Other apps have a similar list of MCP servers. To run the newest code
     from a checkout instead, set `command` to `node` and pass
     `/absolute/path/to/TeXglass/bin/texglass.js` and `mcp` as separate
     arguments.
3. In TeXglass, switch on **AI apps on this computer (MCP)** in
   [Settings](#settings-switching-features-on-or-off). Your browser asks once
   whether TeXglass may reach apps on this device: allow it. (When the switch
   is already on as the page opens, a card asks **Connect this tab?** first.)
   This works in the browser inside the Claude desktop app too: it asks
   whether the site may reach your local network the first time, and keeps
   your answer under **Local network access** in its menu. If no app answers
   a few seconds after you connect, a card says so: check that the app runs
   `texglass mcp`, then allow local network access for the site and reload.

Type your prompts and read the answers in the AI app, not in TeXglass’s
built-in droid. Keep the paper open in TeXglass so you can approve access and
see the app’s actions in the reader.

**You stay in charge.** The AI app talks to `texglass mcp`, which runs on your
computer and passes each request to the TeXglass tab you used last; nothing
goes through a TeXglass server. The tab asks you, on a card at the foot of the
page:

- the first time an app wants to use the tab: **Let it read**, **Read and
  change**, or **Not now** (kept until you close the tab);
- before it makes a change, if you let it read only: **Allow changes** or
  **Don't**;
- before it reads your own **notes, pins or slide decks**: **Share** or
  **Don't share**, once each while it stays connected;
- before it deletes anything.

Each change shows a line, such as "Claude Desktop: Added a note at Lemma 2.1",
with **Undo**. Undo works only while the paper it changed is still the open
one. A request that waits on a card while you open another paper or
edit the source is refused, so nothing lands on the wrong paper. Papers from
private GitHub repositories are never sent. What you allow the app to read
goes to that app's AI provider, under its terms.

`texglass mcp` listens only on 127.0.0.1 (ports 47391–47393, the first free
one, so up to three AI apps can run it at once; the tab connects to each, and
asks about each separately) and lets only TeXglass pages connect: the public viewer, a viewer served
from `localhost`, and the browser extension. `--origin URL` adds another
address you serve the viewer from. Safari does not let a web page reach apps
on the computer, so use another browser. Switching **AI apps on this
computer** off disconnects the tab, and requests still waiting are refused.
With several TeXglass tabs open, requests go to the one you used last (the
one you last switched to, clicked or typed in).

## Looks: themes, handwritten notes, zoom

- **Light and dark**: the moon button. It follows your system until you choose.
  VS Code: **TeXglass: Toggle Light/Dark Preview**, `texglass.previewTheme`
  (`auto` follows VS Code). The dark theme is made for long reading: warm
  off-white text on an off-black page, a little below full contrast, with
  muted links and highlights. Colours the paper sets (`\color{red}` in a
  formula, a red or blue TikZ line) turn into softer tints that stay readable
  on the dark page, and figures are dimmed slightly so a white background does
  not glare (hover one to see it at full brightness). Printing and exports
  keep the paper's own colours.
- **Handwritten notes look**: the pen button beside it shows the paper as notes
  in clean, flat ink on squared paper, or chalk on a board in the dark theme. Worked out
  only when you ask for it, so rendering is not slowed down. VS Code: **TeXglass:
  Toggle Handwritten Notes Look**, plus settings for the paper, hand, pen and
  realistic ink, which only VS Code has (see [VS Code settings](#settings)). Print and HTML export keep the look.
  The look can be written in your own handwriting: [make a font of
  it](#make-a-font-of-your-handwriting) (**…** menu → **Make my handwriting
  font…**), then tick **In my
  own handwriting** in [Settings](#settings-switching-features-on-or-off) (web
  viewer and browser extension), or run **TeXglass: Use My Handwriting Font…**
  in VS Code ([how](#your-handwriting-in-vs-code)).
- **Contrast**: the *Contrast* slider in [Settings](#settings-switching-features-on-or-off)
  has five steps, **Softest**, **Softer**, **Standard**, **Higher** and **Highest**,
  and works in every look: light, dark and the handwritten notes (paper or board).
  Softer moves the text and colours towards the page and the page slightly
  towards the text, for long reading; it never takes text below 4.5:1. Higher
  darkens the text and whitens the page (in the dark theme: lighter text on a
  blacker page), makes rules clearer and stops dimming figures. Links and
  colours keep their hue, and theorem boxes keep their tint. Printing and
  exports are not changed. Kept per browser (the extension's viewer and its
  Overleaf view share it); in VS Code it is the `texglass.contrast` setting,
  also under **Look** in the preview's `…` menu.
- **Zoom**: the **− 100% +** buttons, <kbd>Ctrl+=</kbd> <kbd>Ctrl+-</kbd>
  <kbd>Ctrl+0</kbd>, or Ctrl + scroll / trackpad pinch. On a phone or tablet,
  pinch with two fingers on the paper to change its zoom without enlarging the
  toolbar. The zoom level is remembered.
- **Text width**: hover either edge of the text until the pointer becomes
  ↔, then drag it to make the column wider or narrower (it stays centred).
  Drag it to the edge of the window to let the text fill it; double-click an
  edge for the usual width; <kbd>←</kbd> <kbd>→</kbd> move a focused edge. The
  margin notes keep their column beside the text, and the width scales with
  zoom. Remembered: in the web viewer and browser extension per browser and
  kind of screen, in
  VS Code for every preview, and in the Overleaf view on its own (that panel is
  usually narrower). Not on phones, where the text always takes the screen.

## Settings: switching features on or off

The **gear** button (on a phone, **… → Settings**) opens Settings. Choices apply
to every paper at once. **Show me around** at the foot replays the
[first-run tour](#first-run-tour-show-me-around).

**A calm first screen.** A browser that has never opened TeXglass starts from
the **Reader** preset: the paper, **Contents**, **Navigate** (search) and the
**Scratch pad**, with previews and notation on hover. The map, the notation
index, pins, "What does this use?", reading progress, Step through, the AI
assistant and slides stay out of sight until you switch them on. Pins show up
anyway once something in the paper is pinned (from a preview, for example).
Browsers that used TeXglass before keep every switch they never changed on,
as before. The tour paper (**Take the tour**) shows everything you have not
switched off while it is open, since it walks through it all. Settings still shows
your own choices there, with a note, and a preset picked on the tour is kept
for every other paper.

**Presets** at the top of Settings set many switches at once:

| Preset | Turns on |
| --- | --- |
| Reader | Previews of references, footnotes and citations (with the online lookup and cited theorems), notation on hover (also symbols introduced in words), click a formula to copy its LaTeX, highlights and notes. Everything else is off. |
| Student | Reader, plus the notation index, the dependency map, "What does this use?", pins, the AI assistant, reading progress, Step through proofs and the hypothesis checker. |
| Author | Reader, plus the notation index, the dependency map, "What does this use?", pins, the AI assistant, and slides and tools for authors. |
| Everything | Every switch below. |

A preset leaves the handwritten look and AI apps on this computer alone. Change
any switch afterwards and no preset is ticked: Settings says it is your own
mix. Presets are in the web viewer and the browser extension's viewer.

The switches come in three groups. **Advanced** is folded; open it to see the
rarely changed ones.

| Group | Switch | What it covers |
| --- | --- | --- |
| Reading | Previews of references | Previews of theorems, equations, sections and figures. |
| | Footnote previews | Footnote previews. |
| | Citation previews | The bibliography entry when you rest on a citation, and where a reference is cited (on its number in the reference list). |
| | Notation on hover | Where a formula's symbols are defined. |
| | Notation index | The Notation tab. |
| | Dependency map | The Map tab, the larger map (<kbd>M</kbd>), and "Uses / Used in" under previews. |
| | "What does this use?" buttons | The button by each result. |
| | Step through proofs | The **Step through** button by each proof. |
| | AI assistant | The droid button and its chat (web viewer and browser extension only). Off hides the button. |
| | Handwritten notes look | Same as the pen button. |
| | In my own handwriting | Writes the handwritten look in the [font you made of your handwriting](#make-a-font-of-your-handwriting), the same choice as **Use for the handwritten look** in the font maker (web viewer and browser extension; in VS Code, [**Use My Handwriting Font…**](#your-handwriting-in-vs-code)). Dimmed while the handwritten look is off. Until you make a font, or for characters you have not written, the usual hand stays. A [font file you loaded](#use-a-font-file-you-already-have) is used instead while there is one. |
| Notes and sync | Highlights and notes | Select text to highlight it or write a note. |
| | Pins | The **Pinned** button and the Pins tab (web viewer and browser extension only). While off, they still appear once something in the paper is pinned. |
| | Reading progress | The marker by each result. |
| | Slides and tools for authors | **Slides…** and **Copy AI prompt for authors** in the **…** menu (web viewer and browser extension only). |
| Advanced | Look up cited papers online | Title, authors and abstract from DataCite, Crossref and arXiv (needs Citation previews). Off means no citation is sent anywhere. |
| | Cited theorems | "[12, Theorem 4.1]" previews (needs the lookup). |
| | Hypothesis checker | Results cited in proofs split into hypotheses to tick (needs Previews of references). |
| | Symbols introduced in words | Also read "let X be", "denote by X". |
| | Click a formula to copy its LaTeX | |
| | AI apps on this computer (MCP) | Off by default. Lets Claude Desktop, Cursor and other AI apps use the open tab through `npx texglass mcp` (see [AI apps on this computer](#ai-apps-on-this-computer-mcp)). |

**Contrast** follows the Reading group. Under Notes and sync, *Your notes* has
**Clear notes in this paper…** and **Clear all TeXglass notes…** (see
[Your own highlights and notes](#your-own-highlights-and-notes)), then
**Sign-ins and keys**. Where there are no presets (VS Code, the Overleaf view),
**Turn everything back on** at the foot restores every switch.

### Sign-ins and keys

Web viewer and browser extension: **Sign-ins and keys** in Settings (or
**… → Sign-ins and keys…**, which opens Settings there) lists every account
TeXglass can reach from this browser, in one place. TeXglass has no account of
its own; each row is a token or key you gave it, with its state and buttons:

| Row | Shows | Buttons |
| --- | --- | --- |
| Notes sync | Signed in or not, and the sync state (as in the sync dialog) | **Sign in…** / **Manage…** opens [Sync notes with GitHub](#your-own-highlights-and-notes); **Sign out** |
| Private GitHub repositories | Connected for this tab, or remembered on this device until a date | **Connect…** / **Browse…** opens [My GitHub repositories](#web-viewer); **Disconnect** (also forgets a remembered token) |
| AI assistant | Each provider with a key, and whether it is remembered or for this session only | **Set up…** opens the assistant's provider and key form (while the assistant is on); **Forget key** forgets them all |

**Sign out of everything…** asks once, then forgets every token and key in
this browser. Your notes, your library (papers and offline copies) and settings stay, and
nothing is deleted on GitHub or at your AI provider. Signing in still happens
in each feature's own form, which says what the token may do. VS Code uses its
own accounts (**Accounts** in the Activity Bar) and SecretStorage instead.

After the Reading switches, **Contrast** is a slider from **Softer** to **Higher** (five
steps, **Standard** in the middle) for the text against the page, in every theme
and look; it applies at once, and **Back to standard** resets it (see
[Looks](#looks-themes-handwritten-notes-zoom)). It is also in the Overleaf view.

A switch that needs another one is dimmed while that one is off. Where each
one is kept:

- **Web viewer and browser extension**: in that browser, for each kind of
  screen (see [Remembered per screen size](#web-viewer)); the extension's
  viewer and its Overleaf view share them. Not synced with your notes.
- **Overleaf view**: the gear in its toolbar shows the switches that apply
  there (no footnotes, cited theorems, hypothesis checker, notes or progress).
- **VS Code**: the gear in the preview's title bar (**TeXglass: Settings:
  Switch Reading Aids On or Off**) opens the same panel. Each switch is a
  `texglass.*` setting (see [Settings](#settings)), so Settings Sync carries
  them and a workspace can set its own.

## Web viewer

[klepo0.github.io/TeXglass](https://klepo0.github.io/TeXglass/). Nothing to
install; after the first visit it opens and renders offline.

**Remembered per screen size.** The web viewer and the browser extension's
viewer reopen the last paper you read and keep your settings (theme, look,
contrast, zoom, text width, side panel and margin, Preview or Edit, the
reading aids in Settings) separately for each kind of screen: phone, tablet,
laptop-sized screen (mouse or trackpad, under 1600 px wide) and larger
monitor. A laptop plugged into a big monitor, or a tablet and a phone that
share a browser, each come back the way you left them there. The screen
counts, not the window, so resizing or rotating changes nothing. The first
time you open the viewer on a new kind of screen it starts from the settings
you used last. Notes, your library and sign-ins are shared by every
screen.

**Back where you left off.** Every paper opens again where you stopped
reading it, whether you closed the tab, opened another paper or reloaded the
page. Each kind of screen keeps its own place, so the phone comes back to the
page you read on the train and the laptop to the one you read at your desk.
The place follows the text, not a pixel count, so a new zoom or text width
still lands on the same paragraph. A link that names a result
(`&goto=Theorem 4.1`) or a shared view opens there when you follow it; after
that the address bar shows just the paper (`?arxiv=<id>` for an arXiv paper,
`?gh=<link>` for a public GitHub file, `?file=` for a file the browser
extension opened from your computer, nothing for other papers), so a reload,
or a tab the phone closed and opens again, comes back to where you were rather
than to the link's section. A paper without figures, or saved offline, opens
from the copy in this browser (offline too); otherwise it is downloaded again
so its figures come back, keeping any edits you made to its source here. A link that could not be opened stays in the
address bar, so reloading tries it again. **What does this use?**, a search by
use and **Read pinned items** come back on as well, if they were on when you
left. The side panel, its tab and the proofs and sections you folded were
already remembered. The last 100 papers are remembered.

**Opening a document**

- **Open** (the folder button, <kbd>Ctrl+K</kbd>) is one dialog for everything:
  - type a topic or title to **search arXiv** (put quotes around an exact
    phrase, such as `"Riemann hypothesis"`). Open **Sort & filter** to sort the
    full result list by relevance, title or when it was indexed, limit it by year, or
    enter an **Author name** such as `Terence Tao`. You can also type
    `Riemann hypothesis a=Terence Tao y=2025-2026` directly in **Open**.
    Put the topic first and add either or both shortcuts. With no topic,
    `a=Terence Tao`, `y=2025` or `y=2025-2026` work on their own.
    A shortcut search replaces any previous author and year filters, but keeps
    the sort order. **Clear filters** restores the default search. Refined searches use [DataCite](https://datacite.org); ordinary
    searches can also fall back to OpenAlex and Semantic Scholar. Abstracts
    stay folded so the list is quick to scan: **Abstract ▸** beside a result
    shows that one (and folds any other you opened); click the title to open
    the paper. The same goes for the AI preprint lists below;
  - paste an arXiv id or link to open the source, including the authors' own
    `.sty` files, bibliography and figures (including `.eps` and `.pdf`). The
    main file is the one the authors named for arXiv (`00README.json`), if any;
  - type `gh` (or `github`) and words to **search GitHub** for repositories
    with LaTeX, or paste a link to a public file, folder or repository;
    `gh owner/repo` or `gh:owner/repo` opens that repository directly. For a folder or repository TeXglass finds the
    main file; when GitHub's hourly limit for listing repositories without
    signing in has run out, or a very large repository (such as openai/math)
    is listed only in part, it looks at the files the README links to and the
    usual names (`main.tex`, `paper/main.tex`, …) instead;
  - type `oai` (or `openai`) and words to **search OpenAI's math preprints**
    ([openai/math](https://github.com/openai/math)) by title, abstract or
    result family, `anthropic:` and words for the papers by Claude in
    [anthropics/formal-math](https://github.com/anthropics/formal-math), or
    `ai:` and words for both. A bare `oai` lists every manuscript. Click a
    result to open its LaTeX source; **PDF** opens the PDF on GitHub. Papers
    marked *PDF only* have no LaTeX on GitHub yet (most of Anthropic's), so
    only their PDF can be read. **OpenAI's** and **Anthropic's** below the
    search box open the full lists. These lists are read from
    raw.githubusercontent.com and use none of GitHub's hourly allowance;
  - choose **Browse my GitHub repositories** to open a TeX file from a private
    repository. Create a [fine-grained GitHub token](https://github.com/settings/personal-access-tokens/new)
    with **Contents: read** (the dialog's **Create a token** link fills in
    read-only Contents and Metadata and a 180-day expiry; GitHub still lets
    you change them, so leave every other permission on *No access*), and
    under **Repository access** choose **All
    repositories** or **Only select repositories** (GitHub's default,
    *Public repositories*, cannot see private ones; TeXglass says so when a
    token lists only public repositories, and you can edit the token on
    GitHub and connect again). Connect with the token, then scroll the repository list or filter it by owner or
    name. Pick a repository, branch, folder and TeX file. Use **Change
    repository** to return to the list.
    While you are connected, `gh owner/repo` and GitHub links typed or pasted
    in **Open** go through the token too, so private repositories open there
    the same way as public ones (one the token cannot see is opened without
    it). GitHub
    scopes each token to one account or organization. To switch owners,
    disconnect and connect with a token for the other owner. Disconnecting
    closes a private paper and goes back to the document you had open
    before it. If GitHub stops accepting the token (it expired, say), public
    links still open without it. TeXglass fetches
    the project directly from GitHub and keeps the token and private source
    in the current tab. Tick **Remember on this device** before connecting to
    keep the token in this browser's storage instead, so it reconnects after
    a reload. It stays until GitHub stops accepting it, you disconnect, or
    six months pass, even in an open tab. The token is encrypted in the
    browser's storage, but someone with access to that profile or a malicious
    script on the site could still get it. Use this only on your own device
    with a read-only token. Clearing the site's data forgets it.
    Private papers keep the reading tools: highlight, take notes, pin,
    and **Add to library** (with an offline copy). Notes and library entries stay on the device
    unless your GitHub sync is [encrypted](#your-own-highlights-and-notes).
    Other devices still need their own repository access. The source and figures never sync. There's no automatic restore, Share
    link, or askAI for private papers;
  - or pick from this computer: **a .tex file**, **its folder**, or **a .zip
    or .tar.gz** of it (also `.tar`, `.tgz`, or a single gzipped `.tex`, such
    as arXiv's source download or Overleaf's *Download as source*). An archive
    is unpacked in the page, nothing is uploaded.
- <kbd>Ctrl+O</kbd> opens a `.tex` file (or a [TeXmark](#texmark-latex-without-the-preamble)
  `.tmd` file); <kbd>Ctrl+Shift+O</kbd> (or Shift+click
  **Open**) a folder, so its `\input` files, local packages, bibliography and
  figures come too. Several files at once work as well, and so does dropping
  a file, folder or `.zip` / `.tar.gz` on the page; <kbd>Ctrl+O</kbd> can pick an
  archive too. TeXglass finds the main file. In Chrome and
  Edge a folder chosen this way re-renders when you save any of its files.
- **AI preprints…** (at the top of the **…** menu) lists the mathematical
  preprints that AI companies publish on GitHub with their LaTeX source:
  the manuscripts in [openai/math](https://github.com/openai/math), filtered
  by discipline, and the papers by Claude in
  [anthropics/formal-math](https://github.com/anthropics/formal-math). Pick
  the collection in the list at the top, and search titles and abstracts.
  (Google DeepMind's repositories hold Lean proofs and PDFs but no LaTeX, so
  they are not listed.)
- **Take the tour**: on the welcome page, at the end of the **…** menu, or
  `?tour`. It opens [`examples/tour.tex`](../examples/tour.tex), a short paper
  on Grönwall's inequality whose **Try it** notes say what to try at each step:
  previews, the hypothesis checker, stepping through proofs, What does this
  use?, the map, notation, cited theorems, margin notes and the
  `texglass.sty` hints. It also compiles with pdfLaTeX, without the notes.
- **Links**: `?arxiv=2301.00001` (add `&goto=Theorem 4.1` to land on a
  result), a bare `?arxiv` for the search dialog, `?gh=<GitHub link>`,
  `?preprint=<folder>` (openai/math; `?preprint=anthropic:<folder>` for
  anthropics/formal-math), `?tour`. A **bookmarklet** in the Open dialog opens the GitHub
  page you are on.

**Sharing a paper**

- **Share** (in the toolbar) gives a link that opens the paper in the
  [web viewer](https://klepo0.github.io/TeXglass/), at the section you are
  reading: `?arxiv=2301.00001&goto=§2.3`. On a computer it is copied to the
  clipboard; on a phone or tablet the system share sheet opens, to send it by
  message, mail or any app.
- It works for papers from arXiv and GitHub, also when opened from a saved copy
  or in the browser extension's own viewer (the link always points at the
  website). A file from this computer has no public link, so the button is
  greyed out.
- **Share what you see.** When a view is on, the link opens the paper with the
  same view instead of at a section: **Read pinned items** with your pinned
  results, equations, figures and text passages (and the proofs you opened in
  it), **What does this use?** (or what uses it), or a search by use. Links
  made before these opened in Read pinned items (with **Hide the rest** or
  without) still work. The bar of **Read pinned items** has
  **Share a link** under its **Handout & share** button too. The view rides along in the link as `&view=…`.
- Whoever opens such a link sees a **Shared view** bar. Their own pins stay as
  they are: **Keep these pins** adds the shared ones to theirs, **Dismiss** (or
  <kbd>Esc</kbd>) goes back to the whole paper. Sharing again from a shared view
  passes it on unchanged. If the paper has changed so much that nothing in the
  view is found, the whole paper opens.

#### My library: papers and sets

**My library…** (in the **…** menu, and in the **Open** dialog) is the one
place for the papers you keep and the sets you make. It has two tabs, **Papers**
and **Sets**.

- **Add to library** (the ribbon in the toolbar; on a phone, at the top of the
  **…** menu) puts the open paper in your library, which syncs with your notes.
  A small card opens under it where you can **add tags** (type one and press
  <kbd>Enter</kbd> or a comma; tags you used before are suggested; × or
  <kbd>Backspace</kbd> in an empty box takes one off), and tick **Keep a copy on
  this device for offline reading** to keep its source, figures and where it
  came from here. The button then reads **In library**; press it again to edit
  the tags, keep or drop the offline copy, **Open My library**, or **Remove
  from library** (which also deletes the offline copy on this device; if the
  browser cannot delete it, TeXglass says so and the copy stays listed, so you
  can try again).
- **Papers** lists your library and the papers kept offline on this device.
  **All**, **In library** and **Offline here** switch between them, and the **Tags**
  row shows only the papers with the tag you press (press it again for all).
  Each paper shows its tags; **Add tags** or **Edit tags** changes them right
  there, and pressing a tag filters by it. The ribbon on each row adds the
  paper to your library or takes it out (an offline copy stays); **Remove
  copy** deletes an offline copy; **Save offline** downloads a paper from arXiv
  or GitHub and keeps it here. Tap a paper to open it: from its offline copy
  (with or without a connection), else from arXiv or GitHub. A GitHub paper
  remembers the branch and file you opened, and reopens those. If the offline
  copy here came from another branch, the row reads *offline copy: branch*,
  tapping it downloads the synced branch, and **Open offline copy (branch)**
  opens the copy instead. A search box (titles and tags) appears once there are
  several, and stays while you are searching.
- **Sets** lists your [sets across
  papers](#sets-across-papers-pins-from-several-papers) and, under **In one
  paper**, the [pin sets](#everything-pinned-in-one-place) of every paper you
  made sets in on this device. Click a paper's set to open that paper the way
  **Papers** opens it (a GitHub paper on the branch and file in your library,
  its offline copy only if it is from the same one) with the set showing in its
  **Pins** tab.
- Papers and tags you change in one tab show up in your other tabs at once,
  even without GitHub sync. If the browser cannot save a change (its storage
  is full, say), TeXglass says so instead of showing it as done.
- The **Open** dialog lists your five most recently added or opened papers, with
  **My library** for the full list. On phones, recent papers make way for
  search results; clear the search to bring them back.
- An arXiv paper you saved offline opens from its saved copy when you are
  offline or arXiv can't be reached, from Open, a `?arxiv=` link or a reload.
- Signed in under **Sync notes with GitHub…**, your library and its tags
  (titles and links, not the papers) and your sets travel with your notes,
  automatically. Removing a paper removes it everywhere, including when an older device
  next syncs. To pull changes immediately or retry a failed sync, open
  **Syncing with GitHub…** and choose **Sync now**. Offline copies stay on
  the device where you saved them.
- Papers you had saved offline before the library list existed were put on it
  for you, and keep their offline copies. Bookmarks, saved papers and
  collections from earlier versions are all still here: bookmarks are the
  papers in your library and collections are your sets across papers.
- Works for any open document (arXiv, GitHub, AI preprints, your own files).
  The browser is asked to keep offline copies even when space runs low.

**Editing**

- <kbd>Ctrl+E</kbd> switches between **Preview** and **Edit**. In Edit, click
  any paragraph, theorem or equation to edit its LaTeX in place. Use
  **+ Add text at the end** to add a new block.
- The editor colours LaTeX, autocompletes commands, snippets, environments
  (your `\newtheorem`s too) and labels with their numbers
  (<kbd>Ctrl+Space</kbd>), closes `$`, `\(` and `\[` for you, and
  <kbd>Tab</kbd> steps out of brackets.
- **Edit on GitHub** appears for a document opened from GitHub.
- After committing changes, choose **… → Papers → Refresh from GitHub** to
  reload the same file from the same branch, including its inputs, bibliography
  and figures. TeXglass keeps your notes and pins and does not replace unsaved
  TeX edits or your saved offline copy. For a private repository, use the same
  GitHub connection as when opening the paper. A link to a specific commit stays
  pinned to that commit.

**The … menu**, in groups:

- **Papers**: **AI preprints…**, **My library…** (your papers and sets, see above) and **Compare versions…** (see [Comparing versions](#comparing-versions)).
- **Save**: save changes to the source (<kbd>Ctrl+S</kbd>).
- **Present & export**: open **Slides…** (the slide builder) or **Copy AI
  prompt for authors** (see [Let an AI chatbot suggest the
  hints](#let-an-ai-chatbot-suggest-the-hints)), both with **Slides and tools
  for authors** on in Settings; print the full paper or save
  it as a PDF, or open **Export as…** for HTML, HTML with reading tools, EPUB,
  or **Convert to .tex** (TeXmark only). These options use the full paper,
  even while reading a pin set. Use the reading view's **Export handout**
  or **Handout & share** menu for a scoped handout.
- **Your notes**: **All my notes**, **Sync notes with GitHub…** (**Syncing with GitHub…** once
  signed in), **Export notes** and **Import notes…**.
- **Your handwriting**: **Make my handwriting font…** (see [Make a font of
  your handwriting](#make-a-font-of-your-handwriting)) and **Load a font
  file…** (see [Use a font file you already have](#use-a-font-file-you-already-have)).
- **Sign-ins and keys…**: Settings, at [the list of every sign-in](#sign-ins-and-keys).
- At the very end, **Show me around** (the [first-run tour](#first-run-tour-show-me-around)
  of the controls) and **Take the tour** (see above).

**The toolbar, left to right**: Preview/Edit and **Open**; then finding your
way (**Contents**, **Navigate**, **Pinned**); how the paper looks (zoom,
**Hide proofs**); what you do with it (**Scratch pad**, **Add to library**,
**Share**); and **…**. The file name follows, and **Settings**, **Handwritten
notes** and the theme sit at the right end.

**One row on any width.** When the window is too narrow for every button (a
laptop, a tablet, or a long file name), the least used ones move to the top of
the **…** menu instead of wrapping onto a second row: first **☕ Support** (it
is at the end of **…** anyway), then **Handwritten notes**, zoom, **Hide
proofs**, **Share**, **Add to library**, **Scratch pad**, the theme and
Preview/Edit. They come back as the window widens. Windows up to 760px wide get
the [compact toolbar](#on-phones-and-tablets).

**☕ Support** beside the TeXglass name in the toolbar opens its
[Buy Me a Coffee](https://buymeacoffee.com/texglass) page (on a phone, where the
name is hidden, it is **Support TeXglass ☕** at the end of the **…** menu).

**Status** at the top counts undefined references and duplicate labels.

Run it yourself with `npm start` (http://localhost:8000); it is a static page
with no build step.

## Browser extension

For Chrome and Edge (111 or later) and Firefox (140 or later). Install from
the [Chrome Web Store](https://chromewebstore.google.com/detail/texglass-for-arxiv/hhejlimpandflkjkikjjpcaedamilnph)
or [Mozilla Add-ons](https://addons.mozilla.org/en-US/firefox/addon/texglass/).
See the [browser README](../browser/README.md#install) for Edge and manual installs.

- **Toolbar button** or <kbd>Alt+Shift+K</kbd>: on an arXiv abstract, PDF or
  HTML page, open that paper in TeXglass; on Overleaf, the live panel;
  anywhere else, TeXglass with its arXiv search.
- **Right-click menu**: *Open arXiv paper in TeXglass* on any link to an arXiv
  paper, *View this paper in TeXglass* on arXiv pages, and on the toolbar
  button *Open a .tex file from this computer…*.
- **On arxiv.org**: *View in TeXglass* on abstract pages (and *Compare v1 →
  v2* when the paper has more than one version, see
  [Comparing versions](#comparing-versions)), a *texglass* link in listings,
  and a floating button on HTML papers.
- **alphaXiv, HAL and ResearchGate**: a *View in TeXglass* button on paper
  pages whose paper is also on arXiv (the id in the address or metadata, HAL's
  own record, or an exact title match on arXiv).
- **Self-contained**: papers open in a viewer bundled with the extension, with
  everything the web viewer has, so only arxiv.org must be reachable.
- **Options**: open papers in the bundled viewer or the TeXglass website, and
  (Chrome and Edge, with *Allow access to file URLs*) show `.tex` files you
  open in the browser in TeXglass, live as you save them.
- **Support TeXglass ☕** on the toolbar button's right-click menu (and a
  link in Options) opens its [Buy Me a Coffee](https://buymeacoffee.com/texglass)
  page.

### Overleaf view

On an Overleaf project, the *TeXglass* tab on the right edge (or the toolbar
button, or <kbd>Alt+Shift+K</kbd>) opens a live preview panel beside the
editor.

- Re-renders the open file as you and your collaborators type, and when you
  switch files.
- **Follow**: scrolls along with the editor (turn it off to read on your own)
  and marks the paragraph holding the cursor.
- Click in the preview to move the editor's cursor there (a formula: Ctrl+click
  or double-click); the preview stays put while the editor scrolls to it, and
  that line of the editor lights up for a moment. Text from an `\input` file
  opens that file first.
- Click a formula to copy it, or a theorem's name to copy its `\label` (in the
  preview and in hover previews), hover previews, folding and **Hide proofs**,
  **Contents** (left or right), the **pin** with everything pinned (see
  [Everything pinned in one place](#everything-pinned-in-one-place)), **Navigate** (<kbd>Ctrl+F</kbd>,
  <kbd>Ctrl+G</kbd>), [Back](#back-to-where-you-were) after a jump
  (<kbd>Alt+Left</kbd>), the map and notation, light and dark.
- **Text width**: drag either edge of the text (double-click for the usual
  width; see [Looks](#looks-themes-handwritten-notes-zoom)); remembered apart
  from the viewer's. Drag the panel's left edge to resize the panel.
- **Full page** (the four-corners button beside ×): hides Overleaf's editor
  and PDF so the preview fills the page. Overleaf's toolbar and left sidebar
  stay, so its file icon still opens or closes the file tree (the preview
  widens or narrows to match), and picking a file there shows it. Click the
  button again to put the editor back. Remembered for the next project you
  open.
- **Files** downloads the project's zip with your login and pulls in
  `\input` files, the main preamble, `.bib` references and figures (a
  snapshot; **Reload** refreshes it).
- It only reads the project; Overleaf's PDF stays the final version.

## VS Code extension

Install **TeXglass** from the
[Marketplace](https://marketplace.visualstudio.com/items?itemName=klepo1.texglass)
or Open VSX (`ext install klepo1.texglass`), open a `.tex` file and press
<kbd>Ctrl+K V</kbd>; the preview opens at the cursor's spot. It also works in github.dev and vscode.dev: press `.` on
any GitHub repository, preview, edit, commit. Prefer a file? Every
[release](https://github.com/klepo0/TeXglass/releases) has a `.vsix`
(**Extensions: Install from VSIX…**).

- **Live preview** beside the editor or in place, updated as you type without
  saving; also in the Explorer's right-click menu.
- **Scroll sync** both ways (title-bar link button, `texglass.scrollSync`).
  While you type, the editor leads: the preview keeps showing the lines you
  are editing as it redraws, and its redrawing never moves the editor.
- **Selection in the preview**: select text in the editor and the
  paragraphs, equations or theorems it comes from get a tinted box in the
  preview; the box goes when the selection does.
- **Copy a label**: click a theorem's name, in the preview or in a hover
  preview, to copy its `\label` key (`texglass.clickToCopyMath` switches this
  off with formula copying).
- **Jump to source**: Ctrl+click or double-click in the preview; the editor's
  cursor goes there and its line lights up for a moment.
- **Edit in the preview**: Alt+click (Option+click on a Mac) a paragraph,
  equation or theorem and its LaTeX opens in a box in its place, with syntax
  colours, completion after `\` (TeXglass's own, plus the suggestions of
  VS Code's LaTeX extensions such as LaTeX Workshop, `\cite` keys included,
  as in the editor), and the block drawn live under it, so a quick
  fix needs no editor beside the preview. What you type goes straight into the
  `.tex` (also an `\input` file), so VS Code's undo, save and the unsaved-file
  dot work as usual; <kbd>Ctrl+S</kbd> in the box saves. <kbd>Esc</kbd>,
  <kbd>Ctrl+Enter</kbd> or a click outside finishes; <kbd>↑</kbd> at the
  box's start or <kbd>↓</kbd> at its end moves to the neighbouring block. Not
  for TeXmark (`.tmd`) files or text TeXglass makes itself (the bibliography).
  <kbd>Ctrl+K V</kbd> or <kbd>Ctrl+K J</kbd> brings the cursor's spot to the preview,
  highlighted (<kbd>Ctrl+K V</kbd> opens the preview first if it is closed).
- **Multi-file documents**: `\input`, `\include`, `\subfile`, `\import`,
  `\includeonly`, live across files; previewing a chapter shows the whole
  document (`% !TEX root`, subfiles, or the file that includes it).
- **Bibliographies** from `.bib`, `.bbl` or amsrefs; **figures** in PNG, JPEG,
  SVG, GIF, WebP, PDF and EPS, with `\graphicspath`.
- **Your own LaTeX for what TeXglass can't draw**: if TeX is installed
  (TeX Live, MiKTeX, MacTeX), formulas KaTeX can't render (an error, or a
  command it doesn't know) and pictures drawn only in part (TikZ features or
  pgfplots it doesn't draw) are compiled in the background with your
  `pdflatex` (or `xelatex`/`lualatex` when the preamble needs them) and the
  document's preamble, and shown in their place. Only those pieces are
  compiled, all at once, and kept, so a piece compiles again only when it or
  the preamble changes. Your own `.sty` files and figures in the document's
  folder are found. Hover one to see "Drawn by the LaTeX on this computer". Without
  TeX nothing changes. It needs the `preview` package (in MiKTeX and full TeX
  Live; on Debian/Ubuntu `texlive-latex-extra`); VS Code tells you if it's missing. TeX runs without shell escape, only in trusted
  workspaces, and not in VS Code for the Web. Settings
  `texglass.localTex.enabled`, `texglass.localTex.engine` and
  `texglass.localTex.path` (the TeX folder, if it isn't on your PATH).
- **TeXmark files**: `.tmd` files ([TeXmark](#texmark-latex-without-the-preamble))
  preview like `.tex` files, with scroll sync and jump to source on the
  `.tmd` lines, and their `.bib` file. **Convert TeXmark to .tex** (title-bar
  `…` menu or the Command Palette) saves an ordinary LaTeX file beside it.
- **Export to HTML**: one standalone page that works offline
  (`texglass.exportEmbedFonts`). **Export to EPUB**: an e-book (see
  [E-books (EPUB)](#e-books-epub)). **Print / Save as PDF**, laid out like a paper.
- Title-bar buttons: Navigate, Contents, Hide/Show proofs, handwriting,
  Settings (gear), light/dark, scroll sync; the `…` menu has the rest. Once
  something is pinned, a **pin** at the top right of the preview lists it all
  (see [Everything pinned in one place](#everything-pinned-in-one-place)).

### Settings in the … menu

The preview's title-bar `…` menu opens with the settings, grouped in submenus.
A choice shows a tick by the current value, a switch a tick while it is on.
Each item changes the `texglass.*` setting itself, so the menu, the Settings
panel (gear) and VS Code's Settings editor always agree.

| Submenu | What is in it | Settings |
| --- | --- | --- |
| **Look** | Theme: Follow VS Code, Theme: Light, Theme: Dark; Contrast: Softest, Contrast: Softer, Contrast: Standard, Contrast: Higher, Contrast: Highest; Contents on the Left, Contents on the Right | `previewTheme`, `contrast`, `contentsPosition` |
| **Handwritten Notes Look** | Typeset Look, Handwritten Notes Look; Paper: Squared, Paper: Lined, Paper: Plain; Hand: Kalam, Hand: Caveat, Hand: Patrick Hand, Hand: Architects Daughter, Hand: My Own, Use My Handwriting Font…; Pen: Blue Ballpoint, Pen: Fountain Pen, Pen: Black Ink; Handwritten Formulas, Realistic Ink | `previewStyle`, `notes.*` |
| **Previews on Hover** | References, Footnotes, Citations; Look Up Cited Papers Online, Cited Theorems, Hypothesis Checker | `previews.*`, `citationLookup`, `citedTheoremPreviews`, `hypothesisChecker` |
| **Notation and Structure** | Notation on Hover, Symbols Introduced in Words, Notation Index; Dependency Map, “What Does This Use?” Buttons | `notationHover`, `notationFromText`, `notationIndex`, `dependencyMap`, `whatDoesThisUse` |
| **Study** | Highlights and Notes, Reading Progress, Step Through Proofs; Click a Formula to Copy Its LaTeX | `studyTools`, `readingProgress`, `stepThroughProofs`, `clickToCopyMath` |
| **Editor and Export** | Scroll with the Editor; Draw What TeXglass Cannot with Local LaTeX, LaTeX Engine: Automatic, LaTeX Engine: pdfLaTeX, LaTeX Engine: XeLaTeX, LaTeX Engine: LuaLaTeX; Put Fonts Inside Exported HTML; **All TeXglass Settings…** (VS Code's Settings editor, for the rest, such as the TeX folder) | `scrollSync`, `localTex.*`, `exportEmbedFonts` |

These items are not in the Command Palette, which keeps the toggle commands
below.

### Commands

All in the Command Palette under **TeXglass:**.

| Command | What it does |
| --- | --- |
| Open Preview to the Side | Preview beside the editor, at the cursor's spot (<kbd>Ctrl+K V</kbd>). |
| Open Preview | Preview in the current editor group. |
| Jump Preview to Cursor | Show the cursor's spot in the preview (<kbd>Ctrl+K J</kbd>). |
| Stop Scrolling with the Editor | Turn scroll sync off. |
| Scroll with the Editor | Turn scroll sync on. |
| Toggle Scrolling with the Editor | Switch scroll sync. |
| Show or Hide Contents | The side panel. |
| Move Contents to the Other Side | Left or right. |
| Hide Proofs | Fold every proof. |
| Show Proofs | Unfold every proof. |
| Toggle Light/Dark Preview | Switch the theme. |
| Toggle Handwritten Notes Look | Switch the look. |
| Settings: Switch Reading Aids On or Off | The [Settings panel](#settings-switching-features-on-or-off) (gear). |
| Show or Hide Highlights and Notes | Your own notes and highlights. |
| Next Margin Note | <kbd>N</kbd> in the preview. |
| Previous Margin Note | <kbd>Shift+N</kbd> in the preview. |
| Export Highlights and Notes… | Save them as a file. |
| Import Highlights and Notes… | Add them from a file. |
| Sync Highlights and Notes with GitHub | Sync with an unlisted GitHub Gist. Anyone with the link can read unencrypted data. |
| Use My Handwriting Font… | Write the handwritten notes look in [your own handwriting](#your-handwriting-in-vs-code), from the notes gist or a font file. |
| Stop Syncing Highlights and Notes with GitHub | End it. |
| Encrypt Synced Highlights and Notes… | Turn [end-to-end encryption](#your-own-highlights-and-notes) on or off, or enter the passphrase on this machine. |
| Clear Notes in This Paper… | Clear your highlights, notes, pins and progress in this paper, everywhere it syncs (asks first). |
| Clear All TeXglass Notes… | The same for every paper. |
| Find in Preview | <kbd>Ctrl+F</kbd>. |
| Find Next in Preview | <kbd>F3</kbd>. |
| Find Previous in Preview | <kbd>Shift+F3</kbd>. |
| Go to Theorem, Equation or Section… | <kbd>Ctrl+G</kbd>. |
| Compare with Last Commit | Mark what changed since git `HEAD` (see [Comparing versions](#comparing-versions)). |
| Compare with Another Version… | Mark what changed since another `.tex` file. |
| Stop Comparing | Remove the marks. |
| Go Back in Preview | Back to where the preview was before a jump (<kbd>Alt+Left</kbd>). |
| Go Forward in Preview | Forward again (<kbd>Alt+Right</kbd>). |
| Show Notation Index | The Notation tab. |
| Show Dependency Map of the Results | The Map tab. |
| Show Larger Dependency Map | <kbd>M</kbd> in the preview. |
| Show Pinned Results… | Show only the pinned results and equations, with what each rests on; **Print** and **EPUB** on its bar make a handout. With none pinned, tick some first. |
| Export to HTML | A standalone page. |
| Export to EPUB | An e-book for e-readers; with the preview open, its diagrams and PDF and EPS figures come along everywhere. |
| Convert TeXmark to .tex | Save a `.tmd` file as an ordinary `.tex` file with a standard preamble. |
| Print / Save as PDF | Laid out like a paper, in the browser; prints the preview, or under **Read pinned items** (and **What does this use?**) its handout. |
| Zoom In | <kbd>Ctrl+=</kbd>. |
| Zoom Out | <kbd>Ctrl+-</kbd>. |
| Reset Zoom | <kbd>Ctrl+0</kbd>. |
| Support TeXglass ☕ | Opens its [Buy Me a Coffee](https://buymeacoffee.com/texglass) page (also at the end of the preview's `…` menu). |
| All TeXglass Settings… | VS Code's Settings editor, showing only TeXglass (also at the end of **Editor and Export** in the `…` menu). |
| Show Me Around | The [first-run tour](#first-run-tour-show-me-around) again (also in the preview's `…` menu). |

### Settings

| Setting | Default | What it does |
| --- | --- | --- |
| `texglass.scrollSync` | `true` | Scroll the preview with the editor and back. |
| `texglass.studyTools` | `true` | Your highlights and notes in the preview. |
| `texglass.readingProgress` | `true` | Reading progress markers and summaries. |
| `texglass.notationHover` | `true` | Notation on hover. |
| `texglass.notationFromText` | `true` | Notation also finds symbols introduced in words. |
| `texglass.notationIndex` | `true` | The Notation tab. |
| `texglass.dependencyMap` | `true` | The Map tab, larger map and "Uses / Used in" under previews. |
| `texglass.whatDoesThisUse` | `true` | "What does this use?" buttons. |
| `texglass.stepThroughProofs` | `true` | The "Step through" button by each proof. |
| `texglass.previews.references` | `true` | Previews of references. |
| `texglass.previews.footnotes` | `true` | Previews of footnotes. |
| `texglass.previews.citations` | `true` | Previews of citations (the bibliography entry) and where each reference is cited. |
| `texglass.citationLookup` | `true` | Look up cited papers on DataCite, Crossref and arXiv. |
| `texglass.citedTheoremPreviews` | `true` | "[12, Theorem 4.1]" previews from arXiv. |
| `texglass.hypothesisChecker` | `true` | Hypotheses to tick in previews of cited results. |
| `texglass.clickToCopyMath` | `true` | Click a formula to copy its LaTeX, or a theorem's name to copy its `\label`. |
| `texglass.previewTheme` | `auto` | `auto`, `light` or `dark`. |
| `texglass.previewStyle` | `standard` | `standard` or `handwritten`. |
| `texglass.contrast` | `standard` | Contrast of text and page in every theme and look: `softest`, `softer`, `standard`, `higher` or `highest` (also the slider in the preview's Settings, and **Look** in the `…` menu). |
| `texglass.notes.paper` | `grid` | Handwritten look: `grid`, `lined` or `plain` paper. |
| `texglass.notes.handwriting` | `kalam` | The hand: `kalam`, `caveat`, `patrick-hand`, `architects-daughter`, or `mine` for [your own handwriting](#your-handwriting-in-vs-code). |
| `texglass.notes.handwrittenMath` | `true` | Handwrite letters and digits in formulas too. |
| `texglass.notes.ink` | `ballpoint` | `ballpoint`, `fountain` or `black` (chalk in dark mode). |
| `texglass.notes.realisticInk` | `true` | Ragged, pooling ink (VS Code only); off for flat strokes. |
| `texglass.contentsPosition` | `left` | Side of the contents: `left` or `right`. |
| `texglass.exportEmbedFonts` | `true` | Put KaTeX fonts inside exported HTML (off: load from a CDN). |
| `texglass.localTex.enabled` | `true` | Draw formulas and pictures TeXglass can't with your installed LaTeX. |
| `texglass.localTex.engine` | `auto` | `auto`, `pdflatex`, `xelatex` or `lualatex`. |
| `texglass.localTex.path` | (empty) | The folder with `pdflatex` and the others, if not on your PATH. |

## Command line

```sh
npx texglass paper.tex -o paper.html
```

Requires Node.js 18 or later, not a TeX installation. This writes a
standalone HTML page, like the reader's HTML export. A paper in several files
works as in the web viewer: its `\input`, `\include`, `\subfile` and `\import`
files and its own `.sty` packages are read from its folder, the bibliography
comes from its `.bbl` or `.bib` files, and figures are found without their
extension and through `\graphicspath`. Only the paper's own folder is
read; if the paper reads files above it (`\input{../common}`), name the
project folder with `--root`, as in `npx texglass chapters/paper.tex --root .`.
Keep linked figure
files beside the exported page at the same relative paths when sharing it. `--link-katex` loads KaTeX's
stylesheet and fonts from a CDN instead of embedding them (about 350 KB).
`-h` or `--help` prints the usage. `npx texglass --sty` copies
[`texglass.sty`](#hints-for-texglass-in-your-own-papers) into the current
folder, and `npx texglass --ai-prompt` prints the
[prompt for an AI chatbot](#let-an-ai-chatbot-suggest-the-hints) that suggests
its hints. `npx texglass mcp` runs TeXglass as an MCP server for an AI app on
your computer (see [AI apps on this computer](#ai-apps-on-this-computer-mcp));
the app starts it, not you.

`--reader` (or **Full paper as HTML with reading tools** under **More → Present & export → Export as…** in the web viewer)
adds the reading tools to the page, about 650 KB more, still one file that
works offline:

- previews of references, citations and footnotes on hover (a sheet on touch
  screens), with what each result uses and where it is used, and where each
  reference is cited;
- notation on hover and **What does this use?** by each result;
- the side panel with **Contents**, **Map** and **Notation** (not **Pins**);
- **Navigate**: <kbd>Ctrl+F</kbd> to find, <kbd>Ctrl+G</kbd> to go to a
  number, **Uses** (what a result uses and what uses it, or search by what results use); **Back** and **Forward** after a jump;
- click a formula to copy its LaTeX; light and dark.

Cited papers' titles and abstracts show when the page is online. Your own
highlights and notes, My library, cited-theorem previews and the hypothesis
checker stay in the viewer. The page remembers only the side panel's choices,
in the browser that opens it.

## TeXnotes plugin

[TeXnotes](https://github.com/klepo0/TeXnotes), a notes app for maths, shows
the `.tex` files of a notebook as drawn pages. Its own converter is an old
version of TeXglass's; the TeXglass plugin draws them with the current one,
with TikZ pictures and commutative diagrams, many more packages, and the
paper's own macros.

It needs the TeXnotes desktop app, in a version with renderer plugins
(Settings → Plugins has an **Install from file…** button). The browser and
Home Screen version of TeXnotes cannot run it.

1. Build the plugin: in a clone of this repository, run
   `node texnotes-plugin/build.js`, which writes
   `texnotes-plugin/dist/texglass-texnotes-plugin.js`. TeXglass releases made
   after this plugin was added also carry the file as
   `texglass-texnotes-plugin.js`; older releases, such as 1.5.1, do not.
2. In TeXnotes open Settings → Plugins, press **Install from file…** and pick it.
3. Turn **TeXglass** on. It asks only to draw `.tex` files and read the files
   each page uses (the `render` permission).

Open a `.tex` file: the bar above the page says it was drawn by TeXglass. The
plugin reads the paper's `\input`, `\include` and `\subfile` files (also
`.tikz` and `.pgf` pictures, and files in folders above the paper's, such as
`\input{../shared}`), its own
`.sty` packages, its `.bib` or `.bbl` bibliography and its PNG, JPEG, SVG, GIF
and WebP figures from the notebook, and the page is drawn again when any of
them changes. It runs in TeXnotes' plugin sandbox with no network access, and
the page uses the viewer's paper style, light or dark with TeXnotes' theme.
Turn the plugin off to go back to TeXnotes' own converter. The reading tools
of the web viewer (previews on hover, the map, notes) are not in the plugin.

To update it, install the newer file the same way: it replaces the old one,
and you turn it on again. The plugin keeps TeXglass's licence (PolyForm
Noncommercial 1.0.0), separate from TeXnotes' MIT licence.

## E-books (EPUB)

**Full paper as EPUB** (web viewer, **More → Present & export → Export as…**), **TeXglass: Export to EPUB** (VS
Code) and `npx texglass paper.tex --epub` (command line, writes `paper.epub`)
make an EPUB 3 e-book for Apple Books, Kobo, Thorium, Calibre, Google Play
Books or a Kindle (send it with Send to Kindle). **Handout as EPUB** on the bar of **Show
only these** makes a short one of the pinned view (see
[Handouts](#handouts-print-or-epub)).

- Formulas are MathML, which is text: they grow with the e-reader's font size
  and stay sharp. Letters in `\mathbb`, `\mathcal`, `\mathbf` and the like
  become Unicode's maths letters, which every reader has.
- Each top-level section is a chapter, and the e-reader's contents list the
  sections. References, citations and footnotes stay links; footnotes open as
  pop-ups in readers that do that.
- Figures go inside the book (PNG, JPEG, GIF, SVG and WebP; PDF and EPS ones
  are drawn as images first, in the web viewer and in VS Code with the preview
  open).
- Diagrams (`tikzcd`, `xymatrix`, TikZ) are drawn as in the viewer and scale
  with the text. The web viewer, and VS Code with the preview open, draw them
  before they go in, so they show in any reader; the command line and VS Code
  without the preview leave the drawing to a script, which Apple Books,
  Thorium and Calibre run.
- Colours are left to the e-reader, so its day, sepia and night modes work.

MathML shows best in Apple Books, Thorium, Calibre and most EPUB 3 apps.
E-ink readers (Kobo, Kindle) have weaker MathML support, so formulas may look
plainer there; try a short paper first.

## On phones and tablets

The web viewer adapts to a phone or a tablet. Nothing needs switching on.

**Install it like an app.** On an iPhone or iPad, open the site in Safari, tap
Share, then **Add to Home Screen**. On Android, or in Chrome or Edge, choose
**Install TeXglass as an app** in the **…** menu when it appears there. Opened
from the home screen it has no browser bars and works offline after the first
visit, like the web viewer anywhere.

**Zoom and wide material.** Pinch the paper to change its text size without
zooming the toolbar. If a displayed formula or table is wider than the
reading column, scroll that content sideways instead of moving the whole
page.

**Sharing.** **… → Share** opens the phone's share sheet with a link
that opens the paper in TeXglass, at the section you are reading, or with the
view you have on (**Read pinned items**, **What does this use?**).

**Scratch pad with a pen.** On an iPad, **Scratch pad** in the toolbar opens a
board beside the paper to write on with an Apple Pencil, over as many pages as
you need, with pinned results and pictures on it, while your palm rests on the
screen. Scribble back and forth over a mistake to rub it out, tap the eraser
again to get your pen back, or hold it with a finger while the Pencil rubs out
(see [Scratch
pad](#scratch-pad-work-it-out-beside-the-paper)). On a phone it opens from the
**…** menu as a sheet over the lower part of the screen.

**Papers to read offline.** Before a trip, open each paper, tap **Add to
library** at the top of the **…** menu and tick **Keep a copy on this device
for offline reading** in its card. The **Open** dialog (**Open** in the
toolbar) lists the recent ones and **My library…** in the **…** menu lists
them all; **Offline here** shows only the ones that open with no connection,
figures included (see [My library](#my-library-papers-and-sets)).

**Your own .tex files.** **Open** in the toolbar, then **a .tex file**,
opens the Files app straight away (no Photo Library or camera first). On an iPhone or iPad every file there can be picked, since
iOS has no file type for `.tex` and would otherwise grey them out; a picture or
PDF picked by mistake is turned away with a short message. A `.zip` or
`.tar.gz` of the paper's folder opens the same way, with its `\input` files and
figures.

**Long papers.** A paper with thousands of formulas (a few hundred pages)
draws its formulas only near the part on screen, so the phone's browser does
not run out of memory and close the page. Search, **Navigate**, the notation
index, the map and your notes still see the whole paper. Scrolling fast, a
formula can appear a moment after the text around it.

**The first-run tour** works here too: its cards sit at the bottom of the
screen and point at the compact toolbar (see
[First-run tour](#first-run-tour-show-me-around)).

**A compact toolbar (windows up to 760px wide).** The toolbar keeps **Open**,
**Contents**, **Find**, **Pins**, and **…** in one row. **Open** opens arXiv,
GitHub or Files. **Contents** opens this paper's outline when it has
sections. **Find** opens Navigate (Find, Go to, and Uses), and **Pins**
opens your pins and Pin sets.

**Settings** and the theme are at the top of **…**, two buttons to a row,
then Preview/Edit, zoom, **Share**, **Add to library**, **Hide proofs**,
**Scratch pad**, **Handwritten notes** and **Edit on GitHub**. The controls move back on a wider
screen. Keyboard shortcuts still work.

**Drawers you swipe in.** On a narrow screen the side panel and the margin notes
are drawers over the text, so the text keeps the whole width (a text width set
on a computer does not apply on a phone):

- Swipe in from the left edge to open the side panel (from the right edge if you
  moved it to the right). **Contents** in the toolbar opens it too, and the **×** at its top, a tap outside it, or a swipe back closes it.
- Swipe in from the right edge to open the margin. Its small arrow button opens
  it too. A tap on a note's dot at the right edge of the text shows that note in
  a sheet at the bottom, with **Show in margin** to open the margin on it.
- Swipe a drawer back toward its edge, tap outside it, or press <kbd>Esc</kbd>
  to close it. Choosing a section in Contents closes the side panel.

Whether the margin is open on a phone isn't saved, so it stays the way you set
it on a computer.

**Previews open on a tap.** On a touch screen, the previews that a mouse shows
on hover open as a sheet at the bottom of the screen. That covers references,
citations, footnotes, notation and the map's results. When you step through a
proof, tap its text to show the next piece; a tap on a reference opens its
preview instead.

- A tap on a reference or citation shows it, without leaving your place. A
  tap on a number in the reference list shows where that reference is cited.
  **Go there** in the sheet jumps to it, and the **Back** button at the top
  left brings you back.
- A tap on a formula shows where its notation comes from.
- Tap outside the sheet, swipe its handle down, or tap the handle to close it.
  A long preview scrolls inside the sheet.

**Sideways swipes.** The paper and toolbar stay in place horizontally.
Swipe inside an oversized equation, table, diagram, or code block to scroll
it without moving the rest of the paper. Pinching the paper still changes text size.

**Formulas fit the screen.** On a phone or tablet, a display formula too wide
for the screen breaks after its relations and operators (`=`, `≤`, `+`) and
continues on the next line, instead of scrolling sideways. Formulas that can't
break, such as matrices and aligned equations, still scroll sideways.

**Write notes with Apple Pencil or a stylus.** With **Highlights and notes** on,
a pen writes in the margin column. Your finger still scrolls, and selecting
text still works as usual.

- The first touch of the pen opens the margin column, even when there are no
  notes yet. It opens as the pen lifts, so a first tap on a reference or a
  link still does what it says.
- Strokes you write one soon after another make one note, placed beside the
  line where you started, even if you scroll on straight away. Pause for a
  moment, or start writing well above or below, to begin a new note.
- A handwritten note is kept with your other notes, so it exports, imports and
  syncs through your gist like them. Its pencil button adds typed words under
  the handwriting, and its bin button deletes it. You can drag it to another
  line like any note.
- The browser extension's own sync holds at most 8 KB of notes per paper.
  Many handwritten notes on one paper can go over that, and then they stay in
  that browser. Gist sync has no such limit.

## Offline and privacy

- The VS Code extension and the command line work fully offline. The web
  viewer works offline after the first visit. New arXiv and GitHub imports,
  online citation lookups and AI preprints need a connection. Before you
  travel, keep an offline copy of each paper (**Add to library**, then **Keep a
  copy on this device**) and open it from **My library**
  on the same device. If an arXiv import fails or the connection stalls,
  TeXglass can fall back to that paper's saved copy. Earlier citation lookups
  and cited theorems may also be available from cache.
- The scratch pad's boards stay in the browser's storage on this device; they
  are never synced or uploaded by TeXglass, and neither are boards saved as
  notes. Use **Save image** if you want to keep a copy outside the browser or
  share it.
- Rendering local source does not upload it. Optional sharing and sync can
  send annotations or copied excerpts, and askAI can send selected text
  with context to the service you choose. The
  [AI assistant](#ai-assistant-chat-with-your-own-ai-account) sends your
  messages and the parts of the paper it reads to the AI provider you set up,
  with your key (or to Ollama on your own computer), and your own notes, pins
  or slide decks only after you agree in the chat; switch it off in Settings
  to hide it. [AI apps on this computer](#ai-apps-on-this-computer-mcp) is
  off unless you switch it on; then an app such as Claude Desktop reads only
  what you let it, and sends that to its own AI provider.
  Citation previews ask DataCite and Crossref about a citation only when you
  hover it; switch **Look up cited papers online** off in
  [Settings](#settings-switching-features-on-or-off) to stop that. Optional
  GitHub Gist sync can be [end-to-end encrypted](#your-own-highlights-and-notes);
  review old plaintext copies separately. **Compare
  versions** asks DataCite for the list of a paper's arXiv versions when you
  open its dialog.
- The public website counts visits with [GoatCounter](https://www.goatcounter.com),
  a cookieless counter: one request per visit with the site's path, the
  referring site and the screen width, never a paper, file name or arXiv id.
  It stores nothing on your device and is skipped when your browser sends Do
  Not Track or Global Privacy Control. Local copies, the browser extension, the
  VS Code extension and the command line count nothing.
- The public website runs only its own scripts, and its Content-Security-Policy
  lets it fetch data only from the services listed above (arXiv, GitHub,
  DataCite, Crossref, OpenAlex, Semantic Scholar and GoatCounter) and the AI
  assistant's providers (Anthropic, OpenAI, Google Gemini, OpenRouter, and
  Ollama on your own computer). Images are
  the exception: a paper's figures and previews may load from any `https`
  address. In VS Code, notes sync uses VS Code's own GitHub sign-in, so
  TeXglass keeps no token there.

## TeXmark: LaTeX without the preamble

[TeXmark](https://github.com/klepo0/texmark) is Markdown that's secretly
LaTeX. A `.tmd` file has no preamble and no `\begin{document}`: Markdown
shortcuts cover the boilerplate, and every LaTeX command, macro, package and
environment still works anywhere.

```markdown
---
title: Heat flow on a toy surface
author: A. N. Author
---

\newcommand{\R}{\mathbb{R}}

# Introduction {#sec:intro}

Let $u : [0,T] \times M \to \R$ solve the *heat equation*
$$ \partial_t u = \Delta u . $$ {#eq:heat}

::: theorem [Convergence] {#thm:main}
If $M$ is compact, then $u(t) \to \bar u$.
:::

::: proof
Multiply @eq:heat by $u$ and integrate, as in [@evans2010, Ch. 7].
:::
```

- `#` headings (`{#label}` names them, `{-}` leaves them unnumbered),
  `*emphasis*`, `**bold**`, `` `code` ``, `-` and `1.` lists, `>` quotes,
  `^[footnotes]`, `[links](https://…)` and `![figures](file.pdf){#fig:x}`.
- `$…$` and `$$…$$` maths, untouched; `$$…$$ {#eq:x}` is a numbered equation.
- `::: theorem [Title] {#thm:x}` … `:::` for theorems, lemmas, definitions,
  remarks, proofs and the rest. They are declared for you.
- `@thm:x` gives "Theorem 1.1" (`\cref`); `[@key, p. 3]` cites.
- An optional header at the top sets the title, authors, abstract, extra
  packages and the `.bib` file. Each author can have one or more institutes,
  an email, an ORCID iD and a `thanks` footnote; institutes shared by several
  authors are listed once.

```yaml
author:
  - name: Ann Smith
    affiliation: [University of Leeds, University of Oxford]
    email: ann@example.org
  - name: Bob Jones
    affiliation: University of Leeds
```

The web viewer opens `.tmd` files like `.tex` files: with **Open**,
<kbd>Ctrl+O</kbd> or by dropping one on the page. Everything works on them:
previews, the map, pins, notes and editing in place (which edits the `.tmd`
text). **Convert to .tex** under **More → Present & export → Export as…** (shown for `.tmd` files)
downloads an ordinary LaTeX file with a standard preamble, ready for arXiv
or a journal. In VS Code, `.tmd` files get the live preview too, and
**TeXglass: Convert TeXmark to .tex** saves the `.tex` file beside them. The full syntax is in the
[TeXmark spec](https://github.com/klepo0/texmark/blob/main/SPEC.md).

## What LaTeX it understands

- **Math**: `$…$`, `\(…\)`, `\[…\]`, `equation`, `align`, `gather`,
  `multline`, `alignat`, `eqnarray`, mhequ's `equ` and `equs`, with `\tag`,
  `\nonumber`, `\notag`. The physics package's macros (`\abs`, `\norm`,
  `\qty`, `\dv`, `\ketbra`, `\qand`, `\qfor`, …) work out of the box, and so does amsmath's `\sideset`
  (`\sideset{}{'}\sum`). Common symbols from other packages that KaTeX lacks
  (`\centernot`, `\bigtimes`, `\longhookrightarrow`, `\lightning`, `\agt`,
  `\mapsfrom`, `\iddots`, astronomy's `\fdg` and `\Sun`, `\dddot`, `\Sha`,
  `\sslash`, `\faktor`, `\tensor`, mathtools' `\leftindex` and
  `\underbracket`, stmaryrd's `\bigboxplus`, svjour's `\bbbr`, …) are drawn too, and
  so are text symbols (`\textmu`, `\textonehalf`, textgreek's `\textgamma`),
  in running text and in formulas, and TIPA's phonetic symbols (`\textesh`,
  `\textschwa`, `\textprimstress`) in papers that load `tipa`. Upright Greek
  (upgreek's `\upalpha`, txfonts' `\chiup`), `\shortstack`, `\vline` as an
  evaluation bar in a formula, marvosym's `\EUR`, mn2e's `\bmath`, REVTeX's
  `\openone` and amscd diagrams written as `\CD … \endCD` work too. Quantities from `siunitx` and `units` (`\SI{5}{\tesla}`,
  `\si`, `\num`, `\ang`, `\unit[10]{Oe}`, `\SI{2}{\giga\byte}`) work in formulas and in running
  text, colour mixes such as `\color{black!30}` and TikZ's
  `rgb,255:red,0;green,14;blue,204` (as quiver writes them) work in formulas,
  booktabs rules (`\toprule`, `\midrule`) and column specs such as
  `*{20}{c}` work in arrays, nicematrix's `pNiceMatrix` and `pNiceArray` are
  drawn as ordinary matrices, mathtools' `multlined` as lines one under
  another, and plain
  TeX's `\cases{…}`, `\matrix{…}` and `\pmatrix{…}` are drawn as their
  environments. The TeX FAQ's average integral (`\Xint-` built from
  `\setbox0`) is drawn as an integral with a bar, and other symbols that
  macros build from box sizes (`\kern0.22\wd0`, `\lower.9\ht0`,
  `\hbox to0pt{\hss…\hss}`) are drawn with a letter's size for the box.
  Macros that loop with `\@for` or `\@tfor`, test with etoolbox's
  `\ifblank` or compare with `\pdfstrcmp` work in formulas, and so does an
  array written straight inside `\text{…}`. Chemical formulas with
  mhchem's `\ce{H2O}` (subscripts, charges, reaction arrows) work in formulas
  and in running text.
- **Macros**: `\newcommand`, `\renewcommand`, `\def` (delimited parameters
  too), `\let`, `\DeclareMathOperator`, xparse's `\NewDocumentCommand` and
  its siblings (stars and optional arguments, with `\IfBooleanTF` and
  `\IfNoValueTF`), `newcommandx`'s optional arguments, in math and text, and those in a
  paper's own `.sty` files when imported from arXiv. Shortcuts for half an
  environment (`\def\be{\begin{equation}}` … `\ee`) work, also through a
  paper's own name for `\begin` (`\def\bg{\begin}`), and TeX
  conditionals in macros (`\ifx`, `\ifmmode`, `\ifnum`, flags made with
  `\newif`, `\iffalse … \fi` around text, ifthen's
  `\ifthenelse{\equal{…}{…}}`) show only the branch TeX would
  take. A paper's own environments (`\newenvironment`) work inside formulas
  too. A paper that redefines a standard symbol with low-level TeX keeps the
  usual symbol, and one that makes a maths command text (`\def\ni{\noindent}`)
  keeps its other macros that use it in the text. A macro that opens or ends a
  display (`\def\qed{\eqno\square $$}`) ends it where it is used, as in TeX.
  Plain TeX fonts made with `\font` (or LaTeX 2.09's `\newfont`) work: Computer Modern
  roman, bold, italic, sans serif and typewriter (`\font\bigbf=cmbx10 at 12pt`),
  the AMS blackboard, Fraktur and Euler script fonts (`\font\germ=eufm10`
  then `\germ g`), and the Washington Cyrillic fonts (`wncyr`, as in
  `\font\cyr=wncyr10` and `\text{\cyr SH}` for Ш). The `acronym`
  package's `\ac`, `\acl`, `\acf` and plurals, `complexity`'s classes
  (`\NP`, `\PSPACE`, `\newclass`, `\newfunc`) and `etoolbox` toggles
  (`\iftoggle`) work in text and formulas. A paper's own package is found
  even when `\usepackage` spells its file name in a different case.
  Commands made in a loop (`\forcsvlist{\Alphabets}{A,…,Z}` with
  `\expandafter\newcommand\csname c#1\endcsname{…}`) and maths alphabets
  declared from fonts (`\DeclareMathAlphabet{\mathpzc}{OT1}{pzc}{m}{it}`,
  `\DeclareSymbolFontAlphabet`) work, drawn with the nearest alphabet KaTeX
  has.
- **Text in formulas**: `\mbox`, `\text`, `\parbox` and minibox's `\minibox`
  (lines broken with `\\` stay lines), xy-pic's `\txt`, `\textsc`,
  `\textsuperscript`, `\href` (its text) and `\footnote` inside maths, with
  `$…$` of their own, and the font switches `\itshape`, `\bfseries` and
  `\ttfamily`. A `minipage` in a formula (as a sentence in an `align` row) is set as
  lines of text. A `tabular` written
  inside a formula becomes a table of text with maths in its cells, and
  `\includegraphics` inside a formula (such as
  `\vcenter{\hbox{\includegraphics[height=2cm]{fig}}}` or
  `\raisebox{-0.5\height}{…}`, also from a macro) shows the figure in place.
  `\ref` and `\eqref` give their numbers even when a macro brings them into
  a formula.
  In running text, `\raisebox{2pt}{…}` moves its box up or down, and
  `\raisebox{-.5\height}{…}` centres it on the line.
- **Plain TeX**: `\eqno` and `\leqno`, `\buildrel … \over`, `\eqalign`,
  `\displaylines`, `\centerline`, `\romannumeral`, alignments made
  with `\halign` or `\ialign` (symbols stacked by a macro), names made with
  `\csname … \endcsname`, rules drawn with `\vrule height … depth … width …`
  (as in hand-made restriction signs), boxes kept with `\setbox` and
  stacked with `\vtop`, and blackboard letters drawn by hand from a letter
  and a rule (shown as `\mathbb`); page sizes and spacing (`\textwidth 16cm`,
  `\vskip 2pt plus 1pt`) are skipped without leaving their sizes in the text.
  Plain TeX's `\cases{…}` keeps its second column as text when it holds
  `$…$` (`0 & if $x<0$\cr`), and `\mathaccent"705E` gives its accent
  Displays written with `$$\eqalignno{a &= b & (1)\cr …}$$` (and
  `\leqalignno`, numbers on the left, as with a single `\leqno`) line up
  at `&` with the third column as the equation's number, and so do a paper's
  own copies of `\eqalignno` and `\displaylines` with numbers (macros built
  from `\displ@y` and `\halign`); ruled `\halign` tables in a display keep
  their `\omit` cells, `\mathchar"13C`-style symbols and plain TeX's fonts by
  size (`\sevenrm`, `\eightpoint`) work in formulas; count registers (`\newcount\EqNo`, `\global\advance\EqNo by 1`,
  `\the\EqNo`, also inside formulas) number results and equations as
  TeX does (a change lasts to the end of its group unless `\global`), boxes
  saved with `\setbox0=\hbox{…}` show where `\box0`, `\copy0` or `\usebox`
  reads them, Scientific Word pictures (tcilatex `\FRAME{…}`) show as figures, and maths families set up with `\newfam\msbfam
  \textfont\msbfam=\tenmsb` make `{\fam\msbfam R}` that font's letters.
- **AMS-TeX**: papers written with `\input amstex` and
  `\documentstyle{amsppt}` read as LaTeX: `\define` and `\redefine`, the
  top matter (`\title … \endtitle`, `\author`, `\abstract`, `\thanks`),
  `\head … \endhead` sections, `\proclaim{Theorem 2.1} … \endproclaim`
  statements (and `\definition`, `\remark`, `\example`), `\demo{Proof} …
  \enddemo`, `\roster` lists, the `\Refs … \endRefs` list of references,
  and unbraced `\tag 2.1`. Its displays work in any paper: `\align …
  \endalign`, `\gather`, `\multline`, `\alignat`, `\split`, `\cases …
  \endcases`, `\matrix` and `\pmatrix … \endpmatrix`, `\Sb … \endSb`
  (stacked limits, also old LaTeX's `\begin{Sb}`), `\dsize`, `\roman`,
  `\boldkey` and `\fracwithdelims`.
- **Theorems**: `\newtheorem` in all its forms, `\theoremstyle`, `proof` ∎.
- **Numbering and references**: sections, `\appendix`, `\numberwithin`,
  enumerate and enumitem labels, figures, tables; `\ref`, `\eqref`, `\cref`
  (capitalised with cleveref's `capitalise` option), `\Cref`, `\autoref`,
  `\nameref`.
- **Structure**: `\maketitle`, abstract (placed under the title in `amsart`, as LaTeX does), lists, footnotes, `tabular`,
  `tabbing` (tab stops as columns), `verbatim`, links, ulem underlines.
- **Bibliographies**: `thebibliography`, `.bbl` (BibTeX or biber), `.bib`
  files (BibTeX and biblatex) and amsrefs records
  (`\begin{bibdiv}…\bib{key}{article}{…}`). With natbib's author-year styles (or
  biblatex `authoryear`), `\citet` reads "Jones et al. (2019)", `\citep`
  "(Jones et al., 2019)", with `\citealt`, `\citealp`, `\citeauthor`,
  `\citeyear`, `\citeyearpar` and starred forms; with natbib's `numbers`
  option the list is numbered, as in LaTeX. A `.bib` with an author-year style
  but without natbib (`apalike`, say) cites as "[Jones et al., 2019]".
- **Figures**: PNG, JPEG, SVG, GIF and WebP, with `\graphicspath`. `.eps`
  figures (common in older papers) are drawn as SVG by a small PostScript
  interpreter. PDF figures and single-raster EPS from Ghostscript or Cairo
  are drawn with pdf.js, which loads only when needed.
- **Diagrams**: `tikzcd` and `\xymatrix` (bends, shifts, 2-cells, arrow
  styles, spacing such as `@R+=15pt` or `\xymatrixrowsep`), labelled-arrow grids from Paul Taylor's `diagrams.sty` and
  `tikzpicture`s. xy-pic's own pictures (`\xy … \endxy` or `\begin{xy}`)
  are drawn from their positions `(x,y)` and `"name"`, objects `*{…}` (with
  frames `*[F-]{…}`, `[F.]`, `[F--]`, circles `[o]`, margins `*+{…}`, sides
  `*!L{…}` and dots `*\dir{*}`), lines `**\dir{-}`, `**\dir{--}`,
  `**\dir{.}`, curves `**\crv{…}` and arrows `\ar@{->}` / `\ar@{~>}`; other
  xy-pic commands and modifiers show the picture's source.
  `pb-diagram` grids (`\node[2]{A} \arrow{se,t}{f}`, with dotted `..`,
  double `=`, invisible `!`, headless `-`, two-way `<>`, `A`, hook `J`/`L`,
  tail `V`, maps-to `T` and half-head arrows) and `diagxy`'s
  `\square`, `\ptriangle`, `\qtriangle`, `\btriangle`, `\dtriangle`,
  `\Atriangle`, `\Vtriangle` and their `pair` forms become commutative
  diagrams; arrows they can't draw (such as pb-diagram's squiggly tail `S`)
  show the diagram's source instead. expl3 look-ahead tests at the end of a
  macro (`\peek_meaning:NTF . {…}{…}`) are decided by the character that
  follows the macro; ones that can't be decided are shown as written. An `array` whose cells hold diagrams is drawn as a grid, with its
  `|` column rules and `\hline`s; so are `cases` with a picture in a case
  (with the brace), and pictures under `\underset` or `\overset` or in a
  `minipage` in a display. In a TikZ `\matrix`, cells that are each one
  `\node (name) {…};` are drawn with their names, and `\put(x,y){…}` inside
  a TikZ picture places its text in `\unitlength`s. TikZ pictures are drawn with `\clip`, hatching patterns, braces,
  pictures inside nodes, macros that hold paths, and `\resizebox` to the
  column width (pictures wider than the column shrink to fit). Tree symbols
  declared with `\DeclareSymbol` (as in regularity structures papers) are
  drawn inside formulas. Common horizontal arrow styles declared with
  `\newarrow` (heads such as `>`, `{->}` or `>>`) also work in formulas, and a
  grid cell that holds an object next to an arrow (`A \rTo^f`) is drawn as a
  formula. Old-style `\tikzstyle{name}=[…]` and `\foreach` loops that set
  values with `\pgfmathsetmacro` work; a `\shade` is filled with its colour.
  A TikZ `\matrix of math nodes` (commutative diagrams drawn before
  `tikz-cd`) places its cells as nodes `(m-1-2)` that the arrows connect, and
  perpendicular coordinates such as `(a |- b)` work (a cell's own `\node` is
  in maths there too). Trees built with
  `child { node … }` (with `level distance`, `sibling distance`, `grow` and
  `edge from parent` labels), 3D coordinates `(x,y,z)`, colours defined
  inside a picture, `rand`, and macros that hold arithmetic
  (`\newcommand{\shift}{2*\gap}`) in coordinates are drawn too.
  A `\foreach` inside a path (`\draw (0,0) \foreach \x in {1,2,3} { -- (\x,1) };`)
  draws the path it stands for, and a paper's own macros used in a picture
  draw too: with delimited arguments (`\def\spot#1 (#2,#3){\node (#1) at (#2,#3) {#1};}`,
  `\def\scene[#1]{…}`), or holding the start of a statement that the text
  after them finishes (`\def\big{\node[circle]}` then `\big (a) {A};`).
  `\ifnum … \else … \fi` tests inside a picture (in a `\foreach` body, say,
  with numbers from `\pgfmathtruncatemacro`, `\pgfmathparse` or `\numexpr`),
  as well as `\ifdim`, `\ifx`, `\iftrue`/`\iffalse` and
  `\ifthenelse{…}{…}{…}`, draw the branch TeX would, also between the
  operations of one path. `opacity`, `draw opacity`, `fill opacity`,
  `text opacity` and the named ones (`semitransparent`, `nearly opaque`, …)
  fade paths, arrow tips and nodes as in TikZ, and a one-statement picture in a formula
  without braces (`\tikz\draw (0,0) circle (1pt);`, also from a macro) is
  drawn in place. pgfplots axes (`axis`, `loglogaxis`, `semilogyaxis`,
  `groupplot`) are drawn with their ticks, labels, legend and grid:
  `\addplot` from `coordinates`, from a `table` (inline, read with
  `\pgfplotstableread`, or from a data file shipped with the paper, with
  `x=`/`y=` columns or `y expr`), from an expression with `domain` and
  `samples`, `ybar`/`xbar` bars with `symbolic x coords`, `\closedcycle`
  fills with patterns, `fill between`, `\addplot graphics`, and `\draw` or
  `\node` at `axis cs:` points. 3D plots and other heavier options are left
  out, and the picture says it is drawn only in part. A picture with error
  bars or stacked plots (`ybar stacked`, `stack plots`) is not drawn at all
  and shows its source instead, since dropping the error bars or the
  stacking would show different data. A `\diagbox` table
  corner is drawn with its diagonal line. An Inkscape PDF+LaTeX figure (`\input{drawing.pdf_tex}`)
  shows its picture, without the labels TeX would set on it.
  Heavier TikZ shows its source.

Anything unknown is skipped gracefully. There is no TeX install and no compile
step, and long papers stay fast. In VS Code (and FlexTeX), if you do have TeX
installed, what TeXglass can't draw is drawn by your own LaTeX instead (see
[VS Code extension](#vs-code-extension)).

## Hints for TeXglass in your own papers

TeXglass reads any paper as it is. If you write papers, lecture notes or
notes for a reading group, the optional package `texglass.sty` lets you tell
it a little more. Ordinary LaTeX (pdfLaTeX, LuaLaTeX, XeLaTeX) ignores every
command in it, so your PDF comes out exactly as without the package.

To use it, put [`texglass.sty`](../latex/texglass.sty) next to your `.tex` file
(`npx texglass --sty` copies it into the current folder) and add
`\usepackage{texglass}`. When you post to arXiv, upload it with the paper;
TeXglass reads the commands itself either way.

| Command | In TeXglass | In LaTeX |
| --- | --- | --- |
| `\tgdefine{L^p}{the space of $p$-integrable functions}` | What a symbol means: notation on hover shows it (as **The author's description**) and the **Notation** tab lists it, searchable by its words. It comes before what TeXglass reads from the text. In the preamble it holds for the whole paper; in the text, from that point on (inside a proof, for that proof). The symbol is TeX, with or without `$…$`. | Nothing |
| `\tguses{lem:key}` or `\tguses{lem:a,thm:b}` | Links on the **Map** that the text doesn't state: put it in a result's statement or proof, and that result uses the labelled ones (also in **Uses** searches). | Nothing |
| `\tgstep` or `\tgstep[title]` | Marks where a new step of a proof starts, with an optional title, for stepping through the proof: a proof with these marks is split at them (and at displayed equations, list items and claims) rather than at sentences. | Nothing |
| `\tghide{…}`, `\begin{tghide}…\end{tghide}` | Left out. | Shown |
| `\tgonly{…}`, `\begin{tgonly}…\end{tgonly}` | Shown. | Left out, unread (so it may hold commands LaTeX doesn't know; a `tgonly` can't hold another) |
| `\iftexglass … \else … \fi` | The first branch. | The `\else` branch |
| `\tgparam[start]{p}{1}{4}`, `\tgvalue{p}` | A parameter readers may vary between 1 and 4 with a slider: see [Live parameters](#live-parameters). | `\p` and `\tgvalue{p}` print the start value |

The package is free to share under the LaTeX Project Public License, so it can
go into your paper's sources and onto arXiv with them.

[`examples/tour.tex`](../examples/tour.tex), the paper behind **Take the
tour**, uses every command above: its **Try it** notes are `tgonly`, its
pointer to the viewer is `tghide`, and it has `\tgdefine`, `\tguses`,
`\tgstep` and `\tgparam` in place.

### Live parameters

Declare a parameter with `\tgparam[start]{name}{min}{max}`, for example
`\tgparam[2]{p}{1}{4}`, and TeXglass shows a slider for it by every
paragraph, formula and TikZ picture that uses it. Dragging it changes the
value everywhere at once and redraws those formulas and pictures; works in
the web viewer, the VS Code preview and the Overleaf panel.

- **Using the value**: write `\p` (`\tgparam` defines it as the start value
  at `\begin{document}` unless you define `\p` yourself), or `\tgvalue{p}`,
  which always works, also in `\pgfmathsetmacro` and TikZ coordinates.
  Macros of yours built on them count too: with
  `\newcommand\norm[1]{\|#1\|_{L^{\p}}}`, every `\norm{f}` follows the slider.
- **TikZ pictures** that use `\p` are drawn again as you drag, including
  `\pgfmathsetmacro{\b}{2*\p}`, `plot` functions and node labels. A
  picture's own `\def\p{1.5}` sets where the slider starts; the slider then
  overrides it.
- **Options**: `\tgparam[start=2, step=0.5, label={$p$}]{p}{1}{4}` sets the
  slider's step (by default about a hundredth of the range) and its label
  (by default the name, in maths).
- **Reset** on a row of sliders puts the paper's values back. Moved values
  stay while you edit the document.
- **In the PDF** every use shows the start value (the minimum if there is
  none), the same as TeXglass before you touch a slider. Pick a name LaTeX
  doesn't already use (not `\a`, `\r`, `\alpha` …), or use `\tgvalue`.
- Exported HTML pages, EPUB and print show the start values, without sliders.

### Let an AI chatbot suggest the hints

[`latex/AI-PROMPT.md`](../latex/AI-PROMPT.md) holds a ready-made prompt: paste
it into an AI chatbot (Claude, ChatGPT, Gemini, …) with your `.tex` file, and
it answers with a block of `\tgdefine` lines for your preamble and a numbered
list of `\tguses` and `\tgstep` commands, each with the exact place it goes
("right after `\label{lem:young}`"). It is told not to touch your maths or
wording and to leave out anything it would have to guess, so your PDF stays
the same; read its suggestions before you paste them. Get the prompt from
**Copy AI prompt for authors** in the web viewer's **…** menu, from that page,
or with `npx texglass --ai-prompt`.

## Render dashboard

The [render dashboard](https://klepo0.github.io/TeXglass/dashboard/)
checks about 950 arXiv papers across five sets, from arXiv's early years
(set 5, 1995–2003) to this year. Sets 2 to 5 run every night and set 1 every
Sunday. It flags math errors, missing
figures, undrawn diagrams and render failures, and compares each set with its
previous run. Load time measures when the preview settles, not when the text
first becomes readable. See the [dashboard README](../dashboard/README.md).
