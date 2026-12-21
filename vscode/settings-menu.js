/* The preview's … menu, grouped into submenus, holds every texglass.* setting
 * a reader changes while reading: a choice (theme, contrast, paper, …) as one
 * item per value, ticked when it is the current one, and a switch as one item,
 * ticked while on (see CURRENT below). Each item just updates its setting, so the menu, the
 * Settings panel (gear) and the Settings editor always agree.
 *
 * The same table makes the package.json entries (scripts/settings-menu.js
 * writes them; test/settings-menu.test.js checks they match) and registers the
 * commands (extension.js). */
'use strict';

const PREFIX = 'texglass.setting.';

// title: the submenu's name; items, in order, with separators between sections.
const MENUS = [
  {
    id: 'look', title: 'Look', sections: [
      [{ key: 'previewTheme', values: [['auto', 'Theme: Follow VS Code'], ['light', 'Theme: Light'], ['dark', 'Theme: Dark']] }],
      [{ key: 'contrast', values: [['softest', 'Contrast: Softest'], ['softer', 'Contrast: Softer'], ['standard', 'Contrast: Standard'], ['higher', 'Contrast: Higher'], ['highest', 'Contrast: Highest']] }],
      [{ key: 'contentsPosition', values: [['left', 'Contents on the Left'], ['right', 'Contents on the Right']] }],
    ],
  },
  {
    id: 'notes', title: 'Handwritten Notes Look', sections: [
      [{ key: 'previewStyle', values: [['standard', 'Typeset Look'], ['handwritten', 'Handwritten Notes Look']] }],
      [{ key: 'notes.paper', values: [['grid', 'Paper: Squared'], ['lined', 'Paper: Lined'], ['plain', 'Paper: Plain']] }],
      [{ key: 'notes.handwriting', values: [['kalam', 'Hand: Kalam'], ['caveat', 'Hand: Caveat'], ['patrick-hand', 'Hand: Patrick Hand'], ['architects-daughter', 'Hand: Architects Daughter'], ['mine', 'Hand: My Own']] }, { command: 'texglass.useHandwritingFont', title: 'Use My Handwriting Font…' }],
      [{ key: 'notes.ink', values: [['ballpoint', 'Pen: Blue Ballpoint'], ['fountain', 'Pen: Fountain Pen'], ['black', 'Pen: Black Ink']] }],
      [{ key: 'notes.handwrittenMath', title: 'Handwritten Formulas' }, { key: 'notes.realisticInk', title: 'Realistic Ink' }],
    ],
  },
  {
    id: 'previews', title: 'Previews on Hover', sections: [
      [{ key: 'previews.references', title: 'References' }, { key: 'previews.footnotes', title: 'Footnotes' }, { key: 'previews.citations', title: 'Citations' }],
      [{ key: 'citationLookup', title: 'Look Up Cited Papers Online' }, { key: 'citedTheoremPreviews', title: 'Cited Theorems' }, { key: 'hypothesisChecker', title: 'Hypothesis Checker' }],
    ],
  },
  {
    id: 'structure', title: 'Notation and Structure', sections: [
      [{ key: 'notationHover', title: 'Notation on Hover' }, { key: 'notationFromText', title: 'Symbols Introduced in Words' }, { key: 'notationIndex', title: 'Notation Index' }],
      [{ key: 'dependencyMap', title: 'Dependency Map' }, { key: 'whatDoesThisUse', title: '“What Does This Use?” Buttons' }],
    ],
  },
  {
    id: 'study', title: 'Study', sections: [
      [{ key: 'studyTools', title: 'Highlights and Notes' }, { key: 'readingProgress', title: 'Reading Progress' }, { key: 'stepThroughProofs', title: 'Step Through Proofs' }],
      [{ key: 'clickToCopyMath', title: 'Click a Formula to Copy Its LaTeX' }],
    ],
  },
  {
    id: 'editor', title: 'Editor and Export', sections: [
      [{ key: 'scrollSync', title: 'Scroll with the Editor' }],
      [{ key: 'localTex.enabled', title: 'Draw What TeXglass Cannot with Local LaTeX' },
        { key: 'localTex.engine', values: [['auto', 'LaTeX Engine: Automatic'], ['pdflatex', 'LaTeX Engine: pdfLaTeX'], ['xelatex', 'LaTeX Engine: XeLaTeX'], ['lualatex', 'LaTeX Engine: LuaLaTeX']] }],
      [{ key: 'exportEmbedFonts', title: 'Put Fonts Inside Exported HTML' }],
      [{ command: 'texglass.openAllSettings', title: 'All TeXglass Settings…' }],
    ],
  },
];

const slug = (s) => s.replace(/\./g, '-');

/** Every item: { command, title, key?, value? (a choice) or toggle: true (a switch), menu, group }. */
function items() {
  const out = [];
  for (const m of MENUS) {
    m.sections.forEach((sec, i) => {
      let n = 0;
      for (const it of sec) {
        const group = () => `${i + 1}_${m.id}@${++n}`;
        if (it.command) out.push({ command: it.command, title: it.title, menu: m.id, group: group(), extra: true });
        else if (it.values) for (const [value, title] of it.values) {
          out.push({ command: PREFIX + slug(it.key) + '.' + value, title, key: it.key, value, menu: m.id, group: group() });
        }
        else out.push({ command: PREFIX + slug(it.key), title: it.title, key: it.key, toggle: true, menu: m.id, group: group() });
      }
    });
  }
  return out;
}

const submenuId = (m) => 'texglass.menu.' + m.id;
const PREVIEW = "activeWebviewPanelId == 'texglass.preview'";

// Extensions cannot tick a menu item, so each item comes twice: as itself
// while not current, and as "✓ itself" (the command id + CURRENT) while it is
// the current value or the switch is on; a when clause shows the right one.
const CURRENT = '.current';
const TICK = '✓ ';
const isOn = (it) => (it.toggle ? `config.texglass.${it.key}` : `config.texglass.${it.key} == '${it.value}'`);
const isOff = (it) => (it.toggle ? `!config.texglass.${it.key}` : `config.texglass.${it.key} != '${it.value}'`);

/** The package.json entries: commands, submenus and menus. */
function contributions() {
  const all = items();
  const commands = [];
  for (const it of all) {
    if (it.extra) { commands.push({ command: it.command, title: it.title, category: 'TeXglass' }); continue; }
    commands.push({ command: it.command, title: it.title, category: 'TeXglass' });
    commands.push({ command: it.command + CURRENT, title: TICK + it.title, category: 'TeXglass' });
  }
  const submenus = MENUS.map((m) => ({ id: submenuId(m), label: m.title }));
  const editorTitle = MENUS.map((m, i) => ({ submenu: submenuId(m), when: PREVIEW, group: `0_settings@${i + 1}` }));
  const inSubmenus = {};
  for (const m of MENUS) {
    inSubmenus[submenuId(m)] = all.filter((it) => it.menu === m.id).flatMap((it) => (it.extra
      ? [{ command: it.command, group: it.group }]
      : [{ command: it.command, when: isOff(it), group: it.group }, { command: it.command + CURRENT, when: isOn(it), group: it.group }]));
  }
  // Out of the Command Palette: there are many, and the Settings panel and
  // the Settings editor already cover them.
  const palette = all.filter((it) => !it.extra).flatMap((it) => [it.command, it.command + CURRENT]).map((command) => ({ command, when: 'false' }));
  return { commands, submenus, editorTitle, inSubmenus, palette };
}

/** Register the commands. setConfig(key, value), getConfig(key). */
function register(vscode, setConfig, getConfig) {
  return items().filter((it) => !it.extra).flatMap((it) => {
    const run = () => setConfig(it.key, it.toggle ? !getConfig(it.key) : it.value);
    return [vscode.commands.registerCommand(it.command, run), vscode.commands.registerCommand(it.command + CURRENT, run)];
  });
}

module.exports = { MENUS, items, contributions, register, PREFIX, TICK };
