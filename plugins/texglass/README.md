![TeXglass](assets/icon.png)

# TeXglass for Claude

[TeXglass](https://klepo0.github.io/TeXglass/) is a free reader for LaTeX
papers: it draws the maths, numbered theorems, working references, TikZ
pictures and bibliography straight from the `.tex` source, in your browser.
This plugin lets Claude work with the paper you have open in TeXglass. Claude
can read sections, theorems and proofs (maths comes as TeX), find results and
passages, see what is on your screen, and, when you allow it, scroll you to a
result, write margin notes, pin results, make slides or open an arXiv paper.

You stay in charge: the TeXglass tab asks you before Claude may read the
paper, before it changes anything, before it reads your own notes, pins or
slide decks, and before it deletes anything. Every change has an **Undo**.

## Requirements

- [Node.js](https://nodejs.org) 18 or later. The plugin starts the TeXglass
  MCP server with `npx`, which downloads the `texglass` package from npm the
  first time.
- TeXglass open in Chrome, Edge or Firefox: the
  [web viewer](https://klepo0.github.io/TeXglass/) or the TeXglass browser
  extension. Safari does not let web pages reach apps on your computer.
- A Claude app that runs local MCP servers: Claude Code, or Cowork when the
  session runs on your computer. Chat in claude.ai and the mobile apps skip
  local servers; in Claude Desktop chat, add the server by hand as the
  [guide](https://github.com/klepo0/TeXglass/blob/main/docs/GUIDE.md#ai-apps-on-this-computer-mcp)
  shows.

## Set it up

1. Install the plugin from the Claude directory, or in Claude Code run
   `/plugin install texglass --marketplace klepo0/TeXglass`.
2. Open a paper in TeXglass, then switch on **… → Settings → AI apps on this
   computer (MCP)**. Your browser asks once whether TeXglass may reach apps on
   this device: allow it.
3. Ask Claude about the paper, for example "Summarise the main theorem and
   what its proof uses" or "Make five slides on Section 3".

The first time Claude uses the tab, TeXglass asks **Let it read**, **Read and
change** or **Not now**.

## Tools

Reading (no changes): `paper_overview`, `read_paper`, `read_section`,
`read_source`, `find_results`, `read_result`, `list_results`,
`list_references`, `list_notation`, `dependency_map`, `search_text`,
`current_view`, `list_notes`, `list_pins` (with the contents of pin sets),
`list_slide_decks`, `read_slide_deck`, `list_settings`, `texglass_status`.

Acting in the reader: `go_to`, `add_note`, `edit_note`, `pin`, `pin_text`,
`save_pin_set`, `remove_from_pin_set`, `order_pin_set`,
`create_slide_deck`, `add_slides`, `open_slide_deck`, `edit_slide`,
`reorder_slides`, `remove_slide_box`, `export_slide_deck`, `change_setting`,
`open_arxiv_paper`, `open_tex`, `undo_last_change`.

Deleting (TeXglass always asks first): `delete_note`, `remove_slides`,
`delete_slide_deck`, `delete_pin_set`.

## What it runs and where your data goes

- The plugin runs `npx -y texglass@<version> mcp`, the TeXglass command-line
  tool from npm ([source](https://github.com/klepo0/TeXglass/blob/main/src/mcp-cli.js)).
  Its only dependency is KaTeX.
- That process listens only on your own computer (127.0.0.1, ports
  47391–47393) and accepts only TeXglass pages: the public viewer, a viewer
  served from `localhost`, and the TeXglass browser extension.
- Requests go from Claude to that process and on to your TeXglass tab, and
  answers come back the same way. Nothing goes through a TeXglass server, and
  the plugin collects no analytics.
- What you let Claude read from the paper, and from your notes, pins or slides
  if you share them, goes to Claude under Anthropic's terms. Papers from
  private GitHub repositories are never sent.
- `open_arxiv_paper` makes your TeXglass tab download that paper from arXiv,
  as opening it yourself would.
- `open_tex` opens LaTeX that Claude gives it, or a `.tex` file on your
  computer that you name. For a file, the server reads only LaTeX,
  bibliography and figure files in that file's folder and the folders below
  it, and passes them to your TeXglass tab, never anywhere else.

Full details: the TeXglass
[guide](https://github.com/klepo0/TeXglass/blob/main/docs/GUIDE.md#ai-apps-on-this-computer-mcp).

## Support and license

Questions and bugs: [TeXglass issues](https://github.com/klepo0/TeXglass/issues).
TeXglass is free for noncommercial use under the
[PolyForm Noncommercial License 1.0.0](https://github.com/klepo0/TeXglass/blob/main/LICENSE).
