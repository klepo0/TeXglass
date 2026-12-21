'use strict';
// VS Code snippets (as LaTeX Workshop and others send them) in the edit box,
// end to end: boxBody() in the extension turns the SnippetString into what the
// box reads, the shared editor (shared/editor.js) inserts it, and typing at
// each stop then Tab must give what VS Code's own editor gives. VS Code's
// result comes from a small model of its snippet rules below (tab stops,
// mirrors, placeholders, choices, variables, escapes, $0 last).
//
// SNIPPET_SHAPES=<file.json> (a JSON list of snippet strings) runs more.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

let chromium;
try { ({ chromium } = require('playwright')); } catch (e) { /* optional */ }

const load = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'vscode') return {};
  return load.call(this, request, ...rest);
};
const { boxBody } = require('../extension.js');
Module._load = load;

const EDITOR = fs.readFileSync(path.join(__dirname, '..', 'shared', 'editor.js'), 'utf8');

// Shapes seen in LaTeX Workshop's commands, environments and @-suggestions,
// and in VS Code's snippet syntax generally (made-up names).
const SHAPES = [
  'begin{$1}\n\t${0:${TM_SELECTED_TEXT}}\n\\end{$1}', // Insert begin/end
  'begin{${1:env}}\n\t$0\n\\end{$1}',
  'begin{${1}}\n\t$0\n\\end{${1}}',
  'begin{itemize}\n\t\\item ${0:${TM_SELECTED_TEXT}}\n\\end{itemize}',
  'begin{frame}\n\t\\frametitle{${1:<title>}}\n\n\t$0\n\n\\end{frame}',
  'begin{description}\n\t\\item[$1] $0\n\\end{description}',
  'begin{array}{${1}}\n\t${0:${TM_SELECTED_TEXT}}\n\\end{array}',
  'frac{${1:num}}{${2:den}}',
  'frac{$1}{$2}$0',
  'sqrt[${2:n}]{${1:x}}',
  'textbf{${1:${TM_SELECTED_TEXT}}}',
  'emph{${TM_SELECTED_TEXT}}$0',
  'section{${1:${TM_SELECTED_TEXT:title}}}',
  'label{${1|eq,fig,tab|}:$2}',
  'ref{${1|eq,fig|}:$2} and ${1}',
  '${1:a} + ${2:b} = ${1:a}',
  '$1 = $0$1',
  '${1:x}^{$2} - $1',
  'x^{${1}2}',
  'left( $1 \\right)$0',
  'cost \\$1 ${1:x}',
  '\\}${1:in}\\{',
  '${2:second} then ${1:first}',
  '$0 before ${1:one}',
  'just text',
  '${1:outer ${2:inner}}', // nested: the box takes it as plain text
];

// --- a model of VS Code's snippet rules -------------------------------------

function parse(src) {
  let i = 0;
  function seq(stop) {
    const out = [];
    let text = '';
    const flush = () => { if (text) out.push({ text }); text = ''; };
    while (i < src.length) {
      const ch = src[i];
      if (stop && stop.includes(ch)) break;
      if (ch === '\\' && i + 1 < src.length && '$}\\'.includes(src[i + 1])) { text += src[i + 1]; i += 2; continue; }
      if (ch === '$') {
        const rest = src.slice(i);
        let m;
        if ((m = /^\$(\d+)/.exec(rest)) || (m = /^\$\{(\d+)\}/.exec(rest))) {
          flush(); out.push({ stop: Number(m[1]), kids: null }); i += m[0].length; continue;
        }
        if ((m = /^\$\{(\d+)\|((?:[^|\\]|\\.)*)\|\}/.exec(rest))) {
          flush(); out.push({ stop: Number(m[1]), kids: [{ text: m[2].split(/(?<!\\),/)[0].replace(/\\(.)/g, '$1') }] }); i += m[0].length; continue;
        }
        if ((m = /^\$\{(\d+):/.exec(rest))) {
          flush(); i += m[0].length; const kids = seq('}'); i++; out.push({ stop: Number(m[1]), kids }); continue;
        }
        if ((m = /^\$\{([A-Za-z_]\w*)\}/.exec(rest)) || (m = /^\$([A-Za-z_]\w*)/.exec(rest))) {
          i += m[0].length; continue; // a variable that is empty here (no selection)
        }
        if ((m = /^\$\{([A-Za-z_]\w*):/.exec(rest))) {
          flush(); i += m[0].length; const kids = seq('}'); i++; out.push(...kids); continue; // empty: its default
        }
      }
      text += ch;
      i++;
    }
    flush();
    return out;
  }
  return seq(null);
}

/** The text VS Code ends with: `typed[n]` typed at stop n in Tab order, then `last` at $0. */
function vscodeResult(src, typed) {
  const tree = parse(src);
  const defaults = {};
  const nums = new Set();
  (function walk(list) {
    for (const node of list) {
      if (node.stop === undefined) continue;
      nums.add(node.stop);
      if (node.kids && defaults[node.stop] === undefined) defaults[node.stop] = node.kids;
      if (node.kids) walk(node.kids);
    }
  })(tree);
  const render = (list) => list.map((node) => {
    if (node.stop === undefined) return node.text;
    if (typed[node.stop] !== undefined) return typed[node.stop];
    return render(defaults[node.stop] || []);
  }).join('');
  let out = render(tree).replace(/\t/g, '  '); // (a tab indents as two spaces in the box, as with VS Code's insertSpaces)
  if (!nums.has(0) && typed[0] !== undefined) out += typed[0]; // the final stop is the end
  return out;
}

/** Tab order of the stops VS Code visits (nested ones inside a typed-over stop are skipped). */
function vscodeOrder(src) {
  const tree = parse(src);
  const order = [];
  const inside = {};
  (function walk(list, parents) {
    for (const node of list) {
      if (node.stop === undefined) continue;
      if (!order.includes(node.stop)) order.push(node.stop);
      (inside[node.stop] = inside[node.stop] || new Set());
      for (const p of parents) inside[node.stop].add(p);
      if (node.kids) walk(node.kids, parents.concat(node.stop));
    }
  })(tree, []);
  const pos = order.filter((n) => n > 0).sort((a, b) => a - b);
  return { stops: pos, nested: (n) => [...inside[n]].some((p) => p !== 0) };
}

// --- the box -------------------------------------------------------------------

async function editorPage(browser) {
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  await page.setContent('<!doctype html><textarea id="t" style="width:600px;height:200px"></textarea>');
  await page.addScriptTag({ content: EDITOR });
  await page.evaluate(() => {
    window.item = null;
    window.TeXglassEditor.attach(document.getElementById('t'), {
      extra: (value, pos) => (/\\zz$/.test(value.slice(0, pos)) ? { from: pos - 3, list: [window.item] } : null),
    });
  });
  return page;
}

async function runInBox(page, src) {
  const { body, plain } = boxBody(src);
  const ta = page.locator('#t');
  const closeList = async () => {
    if (await page.locator('.completion:not([hidden])').count()) await page.keyboard.press('Escape');
  };
  await page.evaluate((it) => { window.item = it; }, { name: 'zzsnip', label: 'zzsnip', body, plain });
  await ta.evaluate((t) => { t.value = ''; t.focus(); });
  await page.keyboard.type('\\zz');
  const item = page.locator('.completion:not([hidden]) li', { hasText: 'zzsnip' });
  await item.waitFor();
  await item.dispatchEvent('mousedown');
  return { plain, ta, closeList };
}

test('VS Code snippets in the edit box end as they do in VS Code', { skip: !chromium && 'Playwright is not installed' }, async () => {
  const shapes = SHAPES.concat(process.env.SNIPPET_SHAPES ? JSON.parse(fs.readFileSync(process.env.SNIPPET_SHAPES, 'utf8')) : []);
  const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
  const wrong = [];
  try {
    const page = await editorPage(browser);
    for (const src of shapes) {
      const { plain, ta, closeList } = await runInBox(page, src);
      if (plain) { // no stops in the box: the text VS Code shows before any typing
        const got = await ta.inputValue();
        const want = vscodeResult(src, {});
        if (got !== want) wrong.push({ src, plain, got, want });
        continue;
      }
      const { stops } = vscodeOrder(src);
      const typed = {};
      for (const [k, n] of stops.entries()) {
        typed[n] = 'q' + 'abcdefgh'[k];
        await page.keyboard.type(typed[n]);
        await closeList();
        await page.keyboard.press('Tab');
      }
      typed[0] = 'Z';
      await page.keyboard.type('Z');
      await closeList();
      const got = await ta.inputValue();
      const want = vscodeResult(src, typed);
      if (got !== want) wrong.push({ src, got, want });
    }
  } finally {
    await browser.close();
  }
  assert.deepEqual(wrong, []);
});
