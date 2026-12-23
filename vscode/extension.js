/*
 * TeXglass for VS Code: a live preview of LaTeX files beside the editor.
 *
 * The preview follows the active LaTeX editor, like VS Code's Markdown
 * preview. Conversion runs in a worker thread (render-worker.js); the webview
 * (media/preview.js) updates only the blocks that changed, and the two sides
 * keep their scroll positions in step through the source lines of each block.
 *
 * The same code runs in the browser (github.dev, vscode.dev), bundled into
 * dist/web.js with TEXGLASS_WEB set. There files are read through
 * vscode.workspace.fs, and conversion runs in the extension host itself,
 * which is a web worker there.
 */
'use strict';
/* global TEXGLASS_WEB */
const vscode = require('vscode');
const WEB = typeof TEXGLASS_WEB !== 'undefined' && TEXGLASS_WEB;
const path = require('path'); // path-browserify in the web build
const fs = WEB ? null : require('fs');
const { Worker } = WEB ? {} : require('worker_threads');
const os = WEB ? null : require('os');
const { convert } = WEB ? require('./convert.js') : {};
const { assemble, locate, sourceSpan, assembledOffset, findRoot } = require('./project.js');
const { withFiles } = require('./vfs.js');
const { imageResolver, figureNames } = require('./images.js');
const TeXglassExport = require('./shared/export.js');
const TeXglassEpub = require('./shared/epub.js');
const TeXglassFeatures = require('./shared/features.js');
const TeXglassDiff = require('./shared/diff.js');
const TeXglassTexFallback = require('./shared/texfallback.js');
const NotesSync = require('./shared/notes-sync.js');
const HandFont = require('./shared/handfont.js');
const SettingsMenu = require('./settings-menu.js');
const Features = require('./shared/features.js');
const TeXmark = require('./shared/texmark.js');

/**
 * TeXmark (.tmd), Markdown that's secretly LaTeX (github.com/klepo0/texmark):
 * the preview shows its LaTeX conversion. The compact form puts the whole
 * preamble on line 1, so every line keeps its number and jumping between the
 * preview and the .tmd file lands on the right line.
 */
const isTeXmarkPath = (p) => /\.tmd$/i.test(p || '');
function asLatex(p, text) {
  return text != null && isTeXmarkPath(p) ? TeXmark.convert(String(text), { compact: true }).latex : text;
}

/**
 * The reader's own LaTeX, for formulas and pictures TeXglass cannot draw
 * (shared/texfallback-node.js; the webview swaps them in with shared/texfallback.js).
 * Desktop only, in a trusted workspace, with texglass.localTex.enabled on.
 */
let localTex = null;
let localTexKey = '';
let localTexWarned = false; // told the reader once that their TeX lacks a package
function localTexSettings() {
  const config = vscode.workspace.getConfiguration('texglass.localTex');
  return {
    enabled: config.get('enabled', true) !== false,
    engine: config.get('engine', 'auto'),
    texPath: String(config.get('path', '') || '').trim(),
  };
}
function localTexCompiler(context) {
  if (WEB || !vscode.workspace.isTrusted) return null;
  const s = localTexSettings();
  if (!s.enabled) return null;
  const key = `${s.engine}|${s.texPath}`;
  if (!localTex || key !== localTexKey) {
    const { createCompiler } = require('./shared/texfallback-node.js');
    localTex = createCompiler({ cacheDir: path.join(context.globalStorageUri.fsPath, 'local-tex'), engine: s.engine, texPath: s.texPath });
    localTexKey = key;
  }
  return localTex;
}

/** Hosts the citation previews may ask (see shared/cite.js). */
const LOOKUP_HOSTS = new Set(['api.datacite.org', 'api.crossref.org']);

/** GET a JSON document from a lookup host, with a timeout; rejects with { status } on an HTTP error. */
function fetchJson(url) {
  let u;
  try { u = new URL(url); } catch (e) { return Promise.reject(new Error('Bad URL')); }
  if (u.protocol !== 'https:' || !LOOKUP_HOSTS.has(u.hostname)) return Promise.reject(new Error('Not allowed'));
  const httpError = (status) => Object.assign(new Error(`HTTP ${status}`), { status });
  if (typeof fetch === 'function') {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 10000);
    return fetch(u.href, { signal: ctrl.signal, headers: { Accept: 'application/json' } })
      .then((res) => {
        if (!res.ok) throw httpError(res.status);
        return res.json();
      })
      .finally(() => clearTimeout(timer));
  }
  // VS Code before 1.82 runs Node 16, which has no fetch.
  return new Promise((resolve, reject) => {
    const req = require('https').get(u.href, { headers: { Accept: 'application/json', 'User-Agent': 'TeXglass' }, timeout: 10000 }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        if (res.statusCode < 200 || res.statusCode >= 300) return reject(httpError(res.statusCode));
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (e) { reject(e); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('Timed out')));
    req.on('error', reject);
  });
}
const INK_FILTERS = require('./ink.js');

/**
 * An arXiv paper's source, fetched from arxiv.org/src (shared/arxiv.js) and
 * converted to HTML, for previews of the results a document cites. Kept for a
 * while, so hovering more citations of the paper costs nothing.
 */
const citedPapers = new Map(); // arXiv id -> Promise of HTML
function citedPaper(converter, input) {
  const Arxiv = require('./shared/arxiv.js');
  const id = Arxiv.parseId(String(input || ''));
  if (!id) return Promise.reject(new Error('Not an arXiv id'));
  let p = citedPapers.get(id);
  if (!p) {
    if (typeof fetch !== 'function' || typeof DecompressionStream !== 'function') {
      return Promise.reject(new Error('this version of VS Code cannot fetch from arXiv'));
    }
    p = Arxiv.importPaper(id)
      .then((paper) => converter.render({ text: paper.source, plain: true }))
      .then((r) => {
        if (!r.result) throw new Error(r.error ? String(r.error).split('\n')[0] : 'conversion failed');
        return r.result.html;
      });
    citedPapers.set(id, p);
    p.catch(() => { if (citedPapers.get(id) === p) citedPapers.delete(id); });
    while (citedPapers.size > 6) citedPapers.delete(citedPapers.keys().next().value);
  }
  return p;
}

const VIEW_TYPE = 'texglass.preview';

function isTex(doc) {
  return !!doc && (doc.languageId === 'latex' || doc.languageId === 'tex' || doc.languageId === 'texmark' || /\.(tex|ltx|latex|tmd)$/i.test(doc.fileName));
}

// --- conversion -----------------------------------------------------------------

/** One worker thread, shared by all previews. Restarted if it dies. */
class Converter {
  constructor(extensionPath) {
    this.script = path.join(extensionPath, 'render-worker.js');
    this.worker = null;
    this.nextId = 0;
    this.waiting = new Map();
  }

  start() {
    this.worker = new Worker(this.script);
    this.worker.on('message', (m) => {
      const done = this.waiting.get(m.id);
      this.waiting.delete(m.id);
      if (done) done(m);
    });
    const fail = (err) => {
      for (const done of this.waiting.values()) done({ error: String((err && err.stack) || err) });
      this.waiting.clear();
      this.worker = null;
    };
    this.worker.on('error', fail);
    this.worker.on('exit', (code) => code && fail(new Error(`The converter stopped (exit code ${code}).`)));
  }

  render(job) {
    if (WEB) {
      // Let the editor's own work go first, then convert here.
      return new Promise((resolve) => setTimeout(() => {
        try {
          resolve({ result: convert(job) });
        } catch (e) {
          resolve({ error: String((e && e.stack) || e) });
        }
      }, 0));
    }
    if (!this.worker) this.start();
    return new Promise((resolve) => {
      const id = ++this.nextId;
      this.waiting.set(id, resolve);
      this.worker.postMessage(Object.assign({ id }, job));
    });
  }

  dispose() {
    if (this.worker) this.worker.terminate();
    this.worker = null;
  }
}

/** Line numbers (0-based) of offsets in text with \n line endings. */
function lineIndex(text) {
  const starts = [0];
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
  return (offset) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
}

/**
 * Where in a block's source a click in its rendering falls: the formula that
 * was clicked, else the clicked word nearest the same fraction of the way
 * through, else just that fraction.
 */
/**
 * A VS Code snippet (SnippetString value) in the form the box's editor reads
 * (src/editor.js: $n and ${n:default} only): $n and ${n} → ${n:}, ${n|a,b|} → ${n:a},
 * variables → their default or nothing, \$ \} \\ unescaped. When the result
 * can't be said that way (a placeholder inside a default, a literal "$1" or
 * "}" in one), { plain } is the text with each placeholder's default instead.
 */
function boxSnippet(value) {
  let i = 0;
  let safe = true;
  let plainText = '';
  // read up to `stop` ('}' or end); returns [snippet, plain]
  function read(stop) {
    let snip = '';
    let plain = '';
    while (i < value.length) {
      const ch = value[i];
      if (stop && ch === stop) return [snip, plain];
      if (ch === '\\' && i + 1 < value.length && '$}\\,|'.includes(value[i + 1])) {
        const lit = value[i + 1];
        i += 2;
        if (lit === '$' && /[\d{]/.test(value[i] || '')) safe = false;
        if (lit === '}' && stop) safe = false;
        snip += lit;
        plain += lit;
        continue;
      }
      if (ch === '$') {
        // ${n} keeps its braces as ${n:}: "${1}2" is stop 1 and a 2, not stop 12
        let m = /^\$(\d+)/.exec(value.slice(i)) || /^\$\{(\d+)\}/.exec(value.slice(i));
        if (m) { i += m[0].length; snip += '${' + m[1] + ':}'; continue; }
        m = /^\$\{(\d+)\|([^|]*)\|\}/.exec(value.slice(i));
        if (m) {
          i += m[0].length;
          const first = m[2].split(/(?<!\\),/)[0].replace(/\\(.)/g, '$1');
          if (/[}$]/.test(first)) safe = false;
          snip += '${' + m[1] + ':' + first + '}';
          plain += first;
          continue;
        }
        m = /^\$\{(\d+):/.exec(value.slice(i));
        if (m) {
          i += m[0].length;
          if (stop) safe = false; // a placeholder inside a default
          const [inner, innerPlain] = read('}');
          i++; // the closing }
          if (/[$}]/.test(inner)) safe = false;
          snip += '${' + m[1] + ':' + inner + '}';
          plain += innerPlain;
          continue;
        }
        m = /^\$\{([A-Za-z_]\w*)(?::)?/.exec(value.slice(i));
        if (m) { // ${VAR} or ${VAR:default}: the default
          i += m[0].length;
          const [, innerPlain] = m[0].endsWith(':') ? read('}') : ['', ''];
          while (i < value.length && value[i] !== '}') i++;
          i++;
          snip += innerPlain.replace(/\$/g, () => { safe = false; return '$'; });
          plain += innerPlain;
          continue;
        }
        m = /^\$[A-Za-z_]\w*/.exec(value.slice(i));
        if (m) { i += m[0].length; continue; } // $VAR: nothing here
      }
      snip += ch;
      plain += ch;
      i++;
    }
    return [snip, plain];
  }
  const [snip, plain] = read(null);
  plainText = plain;
  return safe ? { body: snip } : { plain: plainText };
}

/**
 * A VS Code completion's insert text as the box takes it: a snippet that
 * ends with a final stop ($0, at the end unless the snippet places it), or
 * plain text when the box can't follow the snippet.
 */
function boxBody(value) {
  const snippet = boxSnippet(value);
  if (snippet.body === undefined) return { body: snippet.plain, plain: true };
  // (boxSnippet writes every stop as ${n:…}: one $0 only, VS Code's own or this)
  return { body: /\$\{0:/.test(snippet.body) ? snippet.body : snippet.body + '$0', plain: false };
}

function findInBlock(text, m) {
  if (m.tex !== undefined) {
    for (const n of [30, 15, 8, 4]) {
      const needle = m.tex.slice(0, n);
      if (needle.length < Math.min(n, m.tex.length)) continue;
      const k = needle ? text.indexOf(needle) : -1;
      if (k >= 0) return k;
    }
    return 0;
  }
  const fraction = typeof m.fraction === 'number' ? m.fraction : 0;
  const word = (m.head || '') + (m.tail || '');
  if (word.length >= 2) {
    let best = -1;
    let bestDist = Infinity;
    for (let k = text.indexOf(word); k >= 0; k = text.indexOf(word, k + 1)) {
      const dist = Math.abs(k / text.length - fraction);
      if (dist < bestDist) {
        best = k;
        bestDist = dist;
      }
    }
    if (best >= 0) return best + m.head.length;
  }
  return Math.round(fraction * text.length);
}

/** Set a context key that decides which buttons the preview's title bar shows. */
/** Whether a click on a formula in the preview copies its LaTeX. */
function readingProgress() {
  return vscode.workspace.getConfiguration('texglass').get('readingProgress', true) !== false;
}

function studyTools() {
  return vscode.workspace.getConfiguration('texglass').get('studyTools', true) !== false;
}

/** The file next to a .tex that keeps the reader's highlights and notes: paper.tex -> paper.texglass.json. */
function notesUri(uri) {
  const p = uri.path;
  const base = /\.(tex|ltx|latex)$/i.test(p) ? p.replace(/\.(tex|ltx|latex)$/i, '') : p;
  return uri.with({ path: base + '.texglass.json' });
}

// --- the reader's notes on every machine -------------------------------------------------
// Besides paper.texglass.json, each paper's notes are kept in the extension's
// global state under its paper key (see shared/notes-sync.js), which VS Code's
// Settings Sync carries to the reader's other machines; and, once they turn it
// on, in an unlisted gist on their GitHub account (signed in through VS Code's own
// GitHub sign-in). Copies are merged by note id.
const NOTES_STATE = 'texglass.notes';

/** Every paper's notes kept in global state: { key: record }. */
function notesStore(context) {
  return Object.assign({}, context.globalState.get(NOTES_STATE, {}));
}

/** Read-modify-write global notes one at a time, even across different papers. */
const notesStoreWrites = new WeakMap();
function updateNotesStore(context, change) {
  const write = () => {
    const all = notesStore(context);
    change(all);
    return context.globalState.update(NOTES_STATE, all);
  };
  const next = (notesStoreWrites.get(context) || Promise.resolve()).then(write, write);
  notesStoreWrites.set(context, next);
  return next;
}

function keepNotes(context, key, record) {
  if (!key) return Promise.resolve();
  return updateNotesStore(context, (all) => {
    if (NotesSync.isEmpty(record)) delete all[key];
    else all[key] = { title: record.title || undefined, notes: record.notes, deleted: record.deleted || {}, progress: record.progress || {}, map: record.map || {} };
  });
}

/** A GitHub session that may use gists: asked for (ask) or only if there already is one. */
async function gistSession(ask) {
  try {
    return await vscode.authentication.getSession('github', ['gist'], ask ? { createIfNone: true } : { silent: true });
  } catch (e) {
    if (ask) vscode.window.showWarningMessage(`TeXglass could not sign in to GitHub: ${e.message || e}`);
    return null;
  }
}

// End-to-end encryption of the gist (shared/notes-sync.js): the key derived from
// the reader's passphrase is kept in VS Code's SecretStorage (the system
// keychain), never the passphrase. Turned on here or in the web viewer; the
// passphrase is asked once per machine.
const NOTES_KEY_SECRET = 'texglass.notesKey';

/** The key to the encrypted notes kept on this machine, or null. */
async function notesLock(context) {
  try {
    const saved = await context.secrets.get(NOTES_KEY_SECRET);
    return saved ? await NotesSync.importLock(JSON.parse(saved)) : null;
  } catch (e) {
    return null;
  }
}
async function keepNotesLock(context, lock) {
  if (lock) await context.secrets.store(NOTES_KEY_SECRET, JSON.stringify(await NotesSync.exportLock(lock)));
  else await context.secrets.delete(NOTES_KEY_SECRET);
}

/** The notes gist, if syncing is on and there is a session (ask: sign in now). lock: undefined for the kept key. */
async function notesGist(context, ask, lock) {
  if (!ask && !context.globalState.get('texglass.gistSync', false)) return null;
  const session = await gistSession(ask);
  if (!session) return null;
  const l = lock === undefined ? await notesLock(context) : lock;
  const sweep = !!l && !gistSwept; // plain gists with notes (old ones), taken in once a session
  const g = NotesSync.gist(session.accessToken, {
    gistId: context.globalState.get('texglass.gistId', null),
    lock: l,
    sweep,
    verify: !gistVerified, // the remembered gist is still where notes go, checked once a session
  });
  g.sweeping = sweep;
  return g;
}
let gistSwept = false;
let gistVerified = false;

/**
 * VS Code's Settings Sync carries the notes (global state) to the reader's other
 * machines; not while the gist is encrypted, where that would be a second,
 * readable copy in the cloud.
 */
function settingsSyncNotes(context) {
  if (!context.globalState.setKeysForSync) return;
  context.globalState.setKeysForSync((context.globalState.get('texglass.gistSync', false) || context.globalState.get('texglass.gistEncrypted', false)) ? [] : [NOTES_STATE]);
}

/** Old gists cleanup kept for the reader's own files: their history on GitHub still shows notes. */
function retainedItems(context) {
  const ids = (context.globalState.get('texglass.gistRetained', []) || []).filter((x) => typeof x === 'string' && /^[0-9a-zA-Z]+$/.test(x));
  return ids.map((gid) => ({
    label: `$(warning) Old gist ${gid.slice(0, 7)} still shows old notes in its history`,
    detail: 'It also holds files of your own, so it was kept with TeXglass’s files taken out. Open it on GitHub and delete it to remove the notes.',
    id: 'gist:' + gid,
  }));
}

/** After talking to the gist: where it is, whether it is encrypted, and the key if encryption was turned off. */
async function gistDone(context, g) {
  if (g.id()) await context.globalState.update('texglass.gistId', g.id());
  if (g.turnedOff()) await keepNotesLock(context, null);
  await context.globalState.update('texglass.gistEncrypted', g.encrypted());
  gistVerified = true;
  if (g.encrypted() && g.sweeping) {
    gistSwept = true;
    await context.globalState.update('texglass.gistStrays', g.strays().length);
    await context.globalState.update('texglass.gistRetained', g.retained());
  }
  if (!g.encrypted()) {
    await context.globalState.update('texglass.gistStrays', 0);
    await context.globalState.update('texglass.gistRetained', []);
  }
  settingsSyncNotes(context);
}

/** The gist is encrypted and this machine has no key yet: Settings Sync stops carrying the notes too. */
async function lockedState(context, e) {
  if (!e || !e.locked) return;
  await context.globalState.update('texglass.gistEncrypted', true);
  settingsSyncNotes(context);
}

let lockedAsked = false;
/** A sync failed because the gist is encrypted and this machine has no key for it: offer to enter it (once a session). */
function offerUnlock(e) {
  if (!e || !e.locked || lockedAsked) return false;
  lockedAsked = true;
  vscode.window.showWarningMessage(`TeXglass: ${e.message}`, 'Enter Passphrase…').then((pick) => {
    if (pick) vscode.commands.executeCommand('texglass.notesEncryption', 'unlock');
  });
  return true;
}

// Once GitHub sync is on it runs by itself (on opening a paper, a moment after
// each change), so a status bar item says so while a preview is open, with when
// it last synced; clicking it offers Sync now (rarely needed) or Stop.
let syncItem = null;
let syncHasPreview = () => false;

/** "just now", "5 min ago", "3 h ago", or the date. */
function syncedAgo(iso) {
  const t = Date.parse(iso || '');
  if (!t) return '';
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return 'on ' + new Date(t).toLocaleDateString();
}

/** One line on the state of GitHub sync. */
function syncStateLine(context) {
  const err = context.globalState.get('texglass.gistError', '');
  if (err) return `Syncing automatically · last try failed: ${err}`;
  const ago = syncedAgo(context.globalState.get('texglass.gistSynced', ''));
  return (context.globalState.get('texglass.gistEncrypted', false) ? 'Syncing automatically, encrypted' : 'Syncing automatically') + (ago ? ` · last synced ${ago}` : '');
}

function updateSyncItem(context) {
  if (!syncItem) return;
  if (!context.globalState.get('texglass.gistSync', false) || !syncHasPreview()) {
    syncItem.hide();
    return;
  }
  const err = context.globalState.get('texglass.gistError', '');
  syncItem.text = err ? '$(warning) Notes not synced' : '$(sync) Notes sync on';
  syncItem.tooltip = `TeXglass highlights and notes: ${syncStateLine(context)} with an unlisted GitHub Gist. Anyone with the link can read unencrypted data. ` +
    'They sync on their own when you open a paper and a few seconds after each change, so there is nothing to do. Click to sync now or stop.';
  syncItem.show();
}

/** Remember how the last gist sync went (err: its message, or '' when it worked). */
async function recordSync(context, err) {
  await context.globalState.update('texglass.gistError', err || '');
  if (!err) await context.globalState.update('texglass.gistSynced', new Date().toISOString());
  updateSyncItem(context);
}

/**
 * TeXglass: Encrypt Synced Notes…: turn encryption on (one passphrase), enter
 * the passphrase on this machine (encrypted elsewhere), start again with a new
 * one (the old one is lost), or turn it off. want: 'unlock' to go straight there.
 */
async function notesEncryption(context, want) {
  if (!context.globalState.get('texglass.gistSync', false)) {
    const go = await vscode.window.showInformationMessage('Encryption is for notes synced with GitHub. Turn on sync first.', 'Sync with GitHub');
    if (go) vscode.commands.executeCommand('texglass.syncNotes');
    return;
  }
  const g0 = await notesGist(context, false);
  if (!g0) return;
  let state = 'plain';
  try {
    await g0.read();
    await gistDone(context, g0);
    if (g0.encrypted()) {
      state = 'on';
      try { await context.globalState.update('texglass.gistRetained', await g0.checkRetained()); } catch (e) { /* keep the last known list */ }
    }
  } catch (e) {
    if (!e.locked) {
      vscode.window.showWarningMessage(`TeXglass could not reach your notes gist: ${e.message || e}`);
      return;
    }
    state = 'locked';
  }
  let action = want === 'unlock' && state === 'locked' ? 'unlock' : null;
  if (!action) {
    const items = state === 'plain'
      ? [{ label: '$(lock) Encrypt with a passphrase…', detail: 'Anyone with the Gist link can read unencrypted data. Use a passphrase to encrypt future sync.', id: 'encrypt' }]
      : state === 'on'
        ? [
          ...(context.globalState.get('texglass.gistStrays', 0) ? [{ label: `$(trash) Delete the old plain copies (${context.globalState.get('texglass.gistStrays', 0)})…`, detail: 'Older gists still hold your notes in plain text. Do this once TeXglass is updated on every device.', id: 'strays' }] : []),
          ...retainedItems(context),
          { label: '$(unlock) Turn encryption off', detail: 'Your notes go back to the gist in plain text.', id: 'off' },
          { label: '$(trash) Forget the key on this machine', detail: 'Syncing pauses here until you enter the passphrase again.', id: 'forget' }]
        : [{ label: '$(key) Enter the passphrase…', detail: 'Your synced notes are encrypted. This machine keeps a key, so you are asked once.', id: 'unlock' },
          { label: '$(warning) Lost it? Start again with a new passphrase…', detail: 'The encrypted copy on GitHub is thrown away; notes on this machine are kept and synced again.', id: 'restart' }];
    const pick = await vscode.window.showQuickPick(items, { placeHolder: state === 'on' ? 'TeXglass synced notes: end-to-end encrypted' : state === 'locked' ? 'TeXglass synced notes are encrypted' : 'TeXglass synced notes are not encrypted' });
    if (!pick) return;
    action = pick.id;
  }
  if (typeof action === 'string' && action.startsWith('gist:')) {
    vscode.env.openExternal(vscode.Uri.parse('https://gist.github.com/' + action.slice(5)));
    return;
  }
  if (action === 'forget') {
    await keepNotesLock(context, null);
    vscode.window.showInformationMessage('TeXglass forgot the key on this machine. Enter the passphrase again to go on syncing here.');
    return;
  }
  if (action === 'strays') {
    const yes = await vscode.window.showWarningMessage('Delete the old plain copies of your notes on GitHub?', {
      modal: true,
      detail: 'Their notes are taken into the encrypted gist first. A device that still runs an older TeXglass would start a new plain copy, so update TeXglass everywhere first.',
    }, 'Delete');
    if (yes !== 'Delete') return;
    try {
      const g = await notesGist(context, false);
      const r = await g.removeStrays();
      await context.globalState.update('texglass.gistStrays', g.strays().length);
      await context.globalState.update('texglass.gistRetained', g.retained());
      const say = 'TeXglass: ' + NotesSync.cleanupSummary(r);
      if (r.retained || r.kept) vscode.window.showWarningMessage(say);
      else vscode.window.showInformationMessage(say);
    } catch (e) {
      vscode.window.showWarningMessage(`TeXglass could not delete them: ${e.message || e}`);
    }
    return;
  }
  if (action === 'off') {
    try {
      const g = await notesGist(context, false);
      const kept = await g.decrypt();
      // everything the gist held stays on this machine, private papers too
      for (const [k, r] of Object.entries(kept.papers || {})) {
        if (!NotesSync.isPaperKey(k)) continue;
        const had = notesStore(context)[k];
        await keepNotes(context, k, NotesSync.merge(had && Object.assign({}, had, { paper: k }), Object.assign({}, r, { paper: k })));
      }
      await keepNotesLock(context, null);
      await gistDone(context, g);
      vscode.window.showInformationMessage('TeXglass: encryption is off; your notes sync in plain text again. Papers from private repositories stay on this machine and, in the gist, only in an encrypted archive.');
    } catch (e) {
      vscode.window.showWarningMessage(`TeXglass could not turn encryption off: ${e.message || e}`);
    }
    return;
  }
  const fresh = action !== 'unlock';
  const pass = await vscode.window.showInputBox({
    password: true,
    ignoreFocusOut: true,
    title: fresh ? 'TeXglass: a passphrase for your synced notes' : 'TeXglass: the passphrase of your synced notes',
    prompt: fresh
      ? 'At least 8 characters. If you lose it, the copy on GitHub cannot be recovered (the notes on each device stay). Your notes move to a new unlisted Gist. The old Gist still has plain-text history. You can delete it after updating TeXglass on every device.'
      : 'Entered once: this machine keeps a key in VS Code\'s secret storage, never the passphrase.',
    validateInput: (v) => (fresh && v.length < 8 ? 'Use at least 8 characters.' : null),
  });
  if (!pass) return;
  try {
    const said = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: fresh ? 'TeXglass: encrypting your notes…' : 'TeXglass: unlocking…' }, async () => {
      const g = await notesGist(context, false, null);
      if (!fresh) {
        const lock = await g.unlock(pass, true);
        await keepNotesLock(context, lock);
        return lock ? 'Unlocked: your encrypted notes sync on this machine.' : 'Your synced notes are not encrypted any more.';
      }
      const lock = await NotesSync.deriveLock(pass, null, true);
      await g.encrypt(lock, { discard: action === 'restart', passphrase: pass });
      await keepNotesLock(context, lock);
      await gistDone(context, g);
      await context.globalState.update('texglass.gistStrays', g.strays().length);
      await context.globalState.update('texglass.gistRetained', g.retained());
      gistSwept = true;
      return 'Encrypted. Enter the same passphrase once on your other devices. The old plain gist is kept until every device runs this version; then delete it with this command.';
    });
    lockedAsked = false;
    vscode.window.showInformationMessage('TeXglass: ' + said);
    vscode.commands.executeCommand('texglass.syncNotes', true); // quietly: every paper, then the preview's
  } catch (e) {
    vscode.window.showWarningMessage(`TeXglass: ${e.message || e}`);
  }
}

// --- clearing the reader's notes (Settings in the preview, or the commands) ----------------
// NotesSync.clear leaves tombstones stamped now, so clearing wins when copies are
// merged and reaches Settings Sync and the gist like any other change.

/** What the reader made, in words: on one preview's paper, or (open null) in every paper. */
async function notesSummary(context, open) {
  if (open) return Features.describeNotes(NotesSync.counts(open.notesRecord || NotesSync.empty(await open.paperKey())));
  const total = { notes: 0, pins: 0, sets: 0, progress: 0, checks: 0, map: 0 };
  let papers = 0;
  for (const [k, r] of Object.entries(notesStore(context))) {
    if (!NotesSync.isPaperKey(k)) continue;
    const c = NotesSync.counts(r);
    if (!Object.values(c).some(Boolean)) continue;
    papers++;
    for (const f of Object.keys(total)) total[f] += c[f];
  }
  return Features.describeNotes(total, papers) +
    (context.globalState.get('texglass.gistSync', false) ? ' Papers kept only in your GitHub gist are cleared too.' : '') +
    ' Files of notes next to .tex files you do not have open are emptied when you next open them.';
}

/**
 * Clear what the reader made in every paper: in global state (so Settings Sync
 * carries it) and in the gist, papers this machine has never opened too. The
 * open preview's paper is cleared in place. When GitHub sync is on and the gist
 * cannot be read, nothing is cleared: papers kept only there would come back.
 */
function clearAllNotes(context, parts, open) {
  const state = open?.noteSession();
  // Don't race a background Gist push from the previous paper.
  const run = () => clearAllNotesNow(context, parts, open, state);
  return open ? open.queueGist(run) : run();
}

async function clearAllNotesNow(context, parts, open, state) {
  const now = new Date();
  if (open) await Promise.allSettled(Array.from(open.noteSessions.values(), (s) => s.work));
  const local = notesStore(context);
  const g = await notesGist(context, false);
  const remote = g ? await g.read() : {};
  const openKey = open ? await open.paperKey(state) : null;
  if (state?.record) local[openKey] = state.record;
  const cleared = {};
  let papers = 0;
  for (const k of new Set([...Object.keys(local), ...Object.keys(remote)])) {
    if (!NotesSync.isPaperKey(k)) continue;
    const merged = NotesSync.merge(local[k] && Object.assign({}, local[k], { paper: k }), remote[k] && Object.assign({}, remote[k], { paper: k }));
    if (Object.values(NotesSync.counts(merged)).some(Boolean)) papers++;
    cleared[k] = Object.assign(NotesSync.clear(merged, parts, now), { paper: k });
  }
  await updateNotesStore(context, (all) => {
    for (const [k, r] of Object.entries(cleared)) {
      const next = NotesSync.merge(r, all[k]);
      all[k] = { title: next.title || undefined, notes: next.notes, deleted: next.deleted || {}, progress: next.progress || {}, map: next.map || {} };
    }
  });
  if (open) {
    for (const cached of open.noteSessions.values()) {
      if (cached === state || !cleared[cached.key]) continue;
      await open.queueNotes(cached, () => {
        // Offscreen sidecars are reconciled on reopen, as before. Don't let
        // the retained in-memory record upload pre-clear data in the meantime.
        cached.record = NotesSync.merge(cleared[cached.key], cached.record);
        cached.needsWrite = true;
      });
    }
    await open.takeNotes(cleared[openKey] || NotesSync.clear(state.record || NotesSync.empty(openKey), parts, now), state);
  }
  const done = `Cleared ${papers} paper${papers === 1 ? '' : 's'}`;
  if (!g) return done + '.';
  try {
    await g.sync(null, cleared);
    await gistDone(context, g);
    await recordSync(context, '');
    return done + ', here and on GitHub.';
  } catch (e) {
    await recordSync(context, String(e.message || e));
    return `${done} here, but GitHub failed (${e.message || e}). Clear everything again when it works, or notes kept only there come back.`;
  }
}

// --- the reader's own handwriting, for the handwritten notes look -------------------------
// texglass.notes.handwriting "mine". The font comes from a font file the reader
// picked (the .ttf the web viewer's font maker downloads, or any font), kept in
// the extension's global storage, or else from the notes gist: the web viewer
// syncs the written characters there (file texglass-handfont.json, src/handfont.js),
// and VS Code only reads them and builds the same font. It never writes that file.
const HANDFONT_STATE = 'texglass.handFont'; // the synced font: { name, weight, glyphs, t, gone, st }
const HANDFONT_FILE_STATE = 'texglass.handFontFile'; // { ext, name, stamp } of the picked font file
const FONT_TYPES = { ttf: 'font/ttf', otf: 'font/otf', woff: 'font/woff', woff2: 'font/woff2' };
let myHandCache = null; // { id, css, has }
let myHandFetched = 0;
let myHandAsked = false;
let myHandPreview = () => null; // the open preview (set in activate)

function myHandWanted() {
  const look = previewLook();
  return look.look === 'notes' && look.hand === 'mine';
}
function handFontFileUri(context, ext) {
  return vscode.Uri.joinPath(context.globalStorageUri, 'my-handwriting.' + ext);
}

/** The font for the look, as CSS with the font inside it: { id, css, has } or null when there is none yet. */
async function myHandFont(context) {
  const file = context.globalState.get(HANDFONT_FILE_STATE, null);
  const font = context.globalState.get(HANDFONT_STATE, null);
  const id = file && FONT_TYPES[file.ext] ? 'file:' + file.stamp : font ? 'gist:' + NotesSync.hash(JSON.stringify(font)) : '';
  if (!id) return null;
  if (myHandCache && myHandCache.id === id) return myHandCache;
  let bytes = null, type = 'font/ttf', has = '';
  try {
    if (id.startsWith('file:')) {
      bytes = await vscode.workspace.fs.readFile(handFontFileUri(context, file.ext));
      type = FONT_TYPES[file.ext];
    } else {
      if (!Object.values(font.glyphs || {}).some((s) => s && s.length)) return null;
      bytes = HandFont.buildFont(Object.assign({}, font, { name: HandFont.FAMILY }));
      // the characters KaTeX builds from pieces that this font has whole (see notes.css)
      has = ['≠', '∉'].filter((c) => (font.glyphs[c] || []).length).join(' ');
    }
  } catch (e) {
    return null;
  }
  const css = `@font-face { font-family: "${HandFont.FAMILY}"; font-display: block; src: url(data:${type};base64,${base64(bytes)}); }`;
  return (myHandCache = { id, css, has });
}

/**
 * Read the handwriting font the web viewer synced to the notes gist (only
 * when notes sync with GitHub is on). Resolves to 'changed', 'same', 'none'
 * (the gist has no font) or 'off' (no sync); throws when GitHub fails.
 */
async function fetchMyHand(context) {
  const g = await notesGist(context, false);
  if (!g) return 'off';
  myHandFetched = Date.now();
  const all = await g.read(NotesSync.HANDFONT_FILE);
  const rec = all && all[HandFont.SYNC_KEY];
  const kept = context.globalState.get(HANDFONT_STATE, null);
  // no record at all (the web viewer never synced a font): keep what came before. A record
  // with no characters left (cleared on the web, its deletions kept) is applied like any other.
  if (!rec) return kept ? 'same' : 'none';
  const font = HandFont.fromRecord(rec);
  if (JSON.stringify(font) === JSON.stringify(kept)) return 'same';
  await context.globalState.update(HANDFONT_STATE, font);
  return 'changed';
}

/** Give the open preview the font (or take it away). */
async function postMyHand(context) {
  const preview = myHandPreview();
  if (!preview) return;
  const f = myHandWanted() ? await myHandFont(context) : null;
  preview.post({ type: 'my-hand', css: f ? f.css : '', has: f ? f.has : '' });
  // only when there never was a font here (not when every character was cleared on the web)
  if (myHandWanted() && !f && !myHandAsked && !context.globalState.get(HANDFONT_STATE, null) && !context.globalState.get(HANDFONT_FILE_STATE, null)) {
    myHandAsked = true;
    const pick = await vscode.window.showInformationMessage(
      'TeXglass: your handwriting font is not on this computer yet, so the notes use Kalam. Make it in the TeXglass web viewer (… menu → Make my handwriting font…), then sync it through your notes gist or pick its .ttf file.',
      'Get My Handwriting Font…');
    if (pick) vscode.commands.executeCommand('texglass.useHandwritingFont');
  }
}

/** With "mine" chosen: fetch the synced font now and then (at most once a minute, or now with force), then show it. */
async function refreshMyHand(context, force) {
  if (!myHandWanted()) return postMyHand(context);
  if (!context.globalState.get(HANDFONT_FILE_STATE, null) && context.globalState.get('texglass.gistSync', false) && (force || Date.now() - myHandFetched > 60000)) {
    try { await fetchMyHand(context); } catch (e) { /* keep the font from before; notes sync reports GitHub trouble */ }
  }
  return postMyHand(context);
}

/** TeXglass: Use My Handwriting Font…: where it comes from, then switch the look to it. */
async function chooseMyHand(context) {
  const file = context.globalState.get(HANDFONT_FILE_STATE, null);
  const syncing = context.globalState.get('texglass.gistSync', false);
  const pick = await vscode.window.showQuickPick([
    { label: '$(sync) From my GitHub notes gist', id: 'gist',
      detail: 'The font you made in the TeXglass web viewer, with "Also sync my handwriting font" ticked in its notes sync.' + (syncing ? '' : ' Signs in to GitHub and syncs your notes too.') },
    { label: '$(file) From a font file…', id: 'file', detail: 'The .ttf the font maker downloads, or any .ttf, .otf, .woff or .woff2 font. Kept on this computer only.' },
    ...(file ? [{ label: '$(close) Stop using ' + (file.name || 'the font file'), id: 'unfile', detail: 'Use the font from the notes gist instead, if there is one.' }] : []),
  ], { placeHolder: 'TeXglass: write the handwritten notes look in your own handwriting' });
  if (!pick) return;
  if (pick.id === 'file') {
    const got = await vscode.window.showOpenDialog({ canSelectMany: false, openLabel: 'Use this font', filters: { Fonts: Object.keys(FONT_TYPES) } });
    if (!got || !got[0]) return;
    const ext = (got[0].path.match(/\.(\w+)$/) || [])[1]?.toLowerCase();
    if (!FONT_TYPES[ext]) { vscode.window.showWarningMessage('TeXglass: pick a .ttf, .otf, .woff or .woff2 font file.'); return; }
    const bytes = await vscode.workspace.fs.readFile(got[0]);
    if (bytes.length > 8 * 1024 * 1024) { vscode.window.showWarningMessage('TeXglass: that font file is over 8 MB, too big for the preview.'); return; }
    await vscode.workspace.fs.createDirectory(context.globalStorageUri);
    if (file && file.ext !== ext) { try { await vscode.workspace.fs.delete(handFontFileUri(context, file.ext)); } catch (e) { /* gone already */ } }
    await vscode.workspace.fs.writeFile(handFontFileUri(context, ext), bytes);
    await context.globalState.update(HANDFONT_FILE_STATE, { ext, name: path.posix.basename(got[0].path), stamp: Date.now() });
  } else if (pick.id === 'unfile') {
    if (file) { try { await vscode.workspace.fs.delete(handFontFileUri(context, file.ext)); } catch (e) { /* gone already */ } }
    await context.globalState.update(HANDFONT_FILE_STATE, undefined);
  } else {
    if (!syncing) await vscode.commands.executeCommand('texglass.syncNotes', true);
    let got;
    try {
      got = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'TeXglass: fetching your handwriting font…' }, () => fetchMyHand(context));
    } catch (e) {
      vscode.window.showWarningMessage(`TeXglass could not read your handwriting font from GitHub: ${e.message || e}`);
      return;
    }
    if (got === 'off') return; // not signed in
    if (got === 'none') {
      vscode.window.showWarningMessage('TeXglass: your notes gist has no handwriting font yet. In the TeXglass web viewer, sign in to the same GitHub account under notes sync and tick "Also sync my handwriting font", then run this again.');
      return;
    }
    if (file) {
      try { await vscode.workspace.fs.delete(handFontFileUri(context, file.ext)); } catch (e) { /* gone already */ }
      await context.globalState.update(HANDFONT_FILE_STATE, undefined);
    }
  }
  myHandAsked = true;
  const config = vscode.workspace.getConfiguration('texglass');
  const was = config.get('notes.handwriting', 'kalam') === 'mine' && config.get('previewStyle', 'standard') === 'handwritten';
  await setConfig('notes.handwriting', 'mine');
  await setConfig('previewStyle', 'handwritten');
  if (was) await postMyHand(context); // no setting changed, so show the new font here
  vscode.window.setStatusBarMessage('TeXglass: the handwritten notes look now uses your handwriting', 4000);
}

function notationHover() {
  return vscode.workspace.getConfiguration('texglass').get('notationHover', true) !== false;
}

/** Every reading aid's setting, by its id in shared/features.js: { refPreviews: true, ... }. */
function featureSettings() {
  const config = vscode.workspace.getConfiguration('texglass');
  const out = {};
  for (const f of TeXglassFeatures.LIST) {
    if (!f.vscode && f.id !== 'handwriting') continue; // web-only (the AI assistant)
    if (f.id === 'handwriting') out[f.id] = config.get('previewStyle', 'standard') === 'handwritten';
    else out[f.id] = config.get(f.vscode, true) !== false;
  }
  return out;
}

/** Change one reading aid's setting (from the preview's Settings panel). */
function setFeatureSetting(id, on) {
  const f = TeXglassFeatures.LIST.find((x) => x.id === id);
  if (!f || (!f.vscode && id !== 'handwriting')) return undefined;
  if (id === 'handwriting') return setConfig('previewStyle', on ? 'handwritten' : 'standard');
  return setConfig(f.vscode, !!on);
}

/** True where letting go of Alt on its own sends the keyboard to VS Code's menu
 *  bar: desktop VS Code with window.customMenuBarAltFocus (Windows and Linux; the
 *  webview leaves out macOS itself). The preview then keeps the Alt of an
 *  Alt+click that opened the edit box from VS Code. */
function altMenuFocus() {
  if (!vscode.env || !vscode.UIKind || vscode.env.uiKind !== vscode.UIKind.Desktop) return false;
  return vscode.workspace.getConfiguration('window').get('customMenuBarAltFocus', true) !== false;
}

function clickToCopy() {
  return vscode.workspace.getConfiguration('texglass').get('clickToCopyMath', true) !== false;
}

/** Where the contents go: 'left' or 'right' of the document. */
/** The preview's look (standard or handwritten notes) and the notes' paper,
 *  handwriting and handwritten-math settings, as <html> data attributes. */
function previewLook() {
  const config = vscode.workspace.getConfiguration('texglass');
  const pick = (value, allowed, fallback) => (allowed.includes(value) ? value : fallback);
  return {
    look: config.get('previewStyle', 'standard') === 'handwritten' ? 'notes' : 'standard',
    paper: pick(config.get('notes.paper', 'grid'), ['grid', 'lined', 'plain'], 'grid'),
    hand: pick(config.get('notes.handwriting', 'kalam'), ['kalam', 'caveat', 'patrick-hand', 'architects-daughter', 'mine'], 'kalam'),
    handMath: config.get('notes.handwrittenMath', true) === false ? 'off' : 'on',
    ink: pick(config.get('notes.ink', 'ballpoint'), ['ballpoint', 'fountain', 'black'], 'ballpoint'),
    inkTexture: config.get('notes.realisticInk', true) === false ? 'off' : 'on',
    contrast: pick(config.get('contrast', 'standard'), ['softest', 'softer', 'standard', 'higher', 'highest'], 'standard'),
  };
}

function contentsPosition() {
  return vscode.workspace.getConfiguration('texglass').get('contentsPosition', 'left') === 'right' ? 'right' : 'left';
}

/** Change a setting where it is set now: the workspace if it overrides it there, else for the user. */
function setConfig(key, value) {
  const config = vscode.workspace.getConfiguration('texglass');
  const info = config.inspect(key);
  const target = info && info.workspaceValue !== undefined ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
  return config.update(key, value, target);
}

function setContext(key, value) {
  vscode.commands.executeCommand('setContext', key, value);
}

const caseless = typeof process !== 'undefined' && (process.platform === 'win32' || process.platform === 'darwin');
const normPath = (p) => (caseless ? path.resolve(p).toLowerCase() : path.resolve(p));

/**
 * Whether a document lives on a file system that can only be read through
 * vscode.workspace.fs: a GitHub repo in github.dev (vscode-vfs:), any folder
 * in the browser, a remote repository on the desktop. Untitled documents are
 * previewed on their own.
 */
const isVirtual = (uri) => uri.scheme !== 'untitled' && (WEB || uri.scheme !== 'file');

async function readText(uri) {
  try {
    return new TextDecoder().decode(await vscode.workspace.fs.readFile(uri)).replace(/\r\n?/g, '\n');
  } catch (e) {
    return null;
  }
}

/** The .tex files in a folder of a virtual file system, as paths. */
async function listTexVirtual(dirUri) {
  try {
    const entries = await vscode.workspace.fs.readDirectory(dirUri);
    return entries
      .filter(([n, type]) => type & vscode.FileType.File && /\.tex$/i.test(n))
      .slice(0, 200)
      .map(([n]) => path.posix.join(dirUri.path, n));
  } catch (e) {
    return [];
  }
}

/** The open document for a path on the same virtual file system as `uri`, if any. */
function openDocsLike(uri) {
  const docs = new Map();
  for (const d of vscode.workspace.textDocuments) {
    if (d.uri.scheme === uri.scheme && d.uri.authority === uri.authority) docs.set(d.uri.path, d);
  }
  return docs;
}

/** The text of a file: from its editor if it is open (unsaved changes included), else from disk. */
function readSource(p) {
  const want = normPath(p);
  const doc = vscode.workspace.textDocuments.find((d) => d.uri.scheme === 'file' && normPath(d.uri.fsPath) === want);
  if (doc) return asLatex(p, doc.getText());
  try {
    return asLatex(p, fs.readFileSync(p, 'utf8'));
  } catch (e) {
    return null;
  }
}

/** The main file of the project `uri` belongs to (see findRoot in project.js). */
async function rootOf(uri, text) {
  // Look for the main file no higher than the workspace folder.
  const top = vscode.workspace.getWorkspaceFolder(uri);
  if (isVirtual(uri)) {
    const docs = openDocsLike(uri);
    const root = await withFiles(
      (get) => findRoot(uri.path, text, (d) => get('#' + d) || [], (p) => (docs.has(p) ? docs.get(p).getText() : get(p)), path.posix, top && top.uri.path),
      (key) => (key[0] === '#' ? listTexVirtual(uri.with({ path: key.slice(1) })) : readText(uri.with({ path: key }))),
      new Map()
    );
    return root === uri.path ? uri : uri.with({ path: root });
  }
  if (uri.scheme !== 'file') return uri;
  const listTex = (dir) => {
    try {
      return fs.readdirSync(dir).filter((n) => /\.tex$/i.test(n)).slice(0, 200).map((n) => path.join(dir, n));
    } catch (e) {
      return [];
    }
  };
  const root = findRoot(uri.fsPath, text, listTex, readSource, path, top && top.uri.fsPath);
  return root === uri.fsPath || !fs.existsSync(root) ? uri : vscode.Uri.file(root);
}

/**
 * The document as TeXglass sees it: the file with its \\input files and
 * bibliography pulled in. Open editors win over the files on disk, so the
 * preview shows unsaved changes in any of them. `deps` are the files it read,
 * as the preview's keys for them (see Preview.keyOf). `cache` remembers what
 * was read from a virtual file system.
 */
async function assembleDocument(uri, cache) {
  if (isVirtual(uri)) {
    const docs = openDocsLike(uri);
    const project = await withFiles(
      (get) => assemble(uri.path, (p) => asLatex(p, docs.has(p) ? docs.get(p).getText() : get(p)), path.posix),
      (p) => readText(uri.with({ path: p })),
      cache
    );
    if (!project) return { error: `Could not read ${uri.path}.` };
    return project;
  }
  if (uri.scheme !== 'file') {
    let doc = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString());
    try {
      if (!doc) doc = await vscode.workspace.openTextDocument(uri);
    } catch (e) {
      return { error: `Could not open ${uri}: ${e.message || e}` };
    }
    const text = asLatex(uri.path, doc.getText().replace(/\r\n?/g, '\n'));
    const key = uri.toString();
    return { text, files: [key], texts: { [key]: text }, segments: [{ start: 0, end: text.length, file: 0, at: 0 }], deps: [], warnings: [] };
  }
  const project = assemble(uri.fsPath, readSource);
  if (!project) return { error: `Could not read ${uri.fsPath}.` };
  project.deps = project.deps.map(normPath);
  return project;
}

/**
 * A file as it was in the last commit (git HEAD), or null: read with git in the
 * file's folder, so it works for any repository on this computer.
 */
function readAtHead(file) {
  if (WEB) return null;
  try {
    const cp = require('child_process');
    const dir = path.dirname(file);
    const top = cp.execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const rel = path.relative(top, file).split(path.sep).join('/');
    return cp.execFileSync('git', ['show', `HEAD:${rel}`], { cwd: top, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch (e) {
    return null;
  }
}

/**
 * Figures of a document on a virtual file system: { \\includegraphics name:
 * the file's Uri, or null }. Files are looked up with stat, in parallel, and
 * remembered in `cache`.
 */
async function findFigureFiles(uri, text, cache) {
  const names = figureNames(text);
  const figures = {};
  if (!names.length) return figures;
  const dir = path.posix.dirname(uri.path);
  const at = (rel) => uri.with({ path: path.posix.join(dir, rel) });
  await withFiles(
    (get) => {
      const find = imageResolver(text, (rel) => get('?' + rel) === true, (rel) => rel);
      for (const n of names) figures[n] = find(n);
    },
    (key) => vscode.workspace.fs.stat(at(key.slice(1))).then((st) => (st.type & vscode.FileType.File) !== 0, () => false),
    cache
  );
  for (const n of names) figures[n] = figures[n] ? at(figures[n]) : null;
  return figures;
}

const BLOCK_HEAD = /^<div class="src-block" data-s="(\d+)" data-e="(\d+)">/;

// --- the preview panel --------------------------------------------------------------

/**
 * Light up line `line` of editor `ed` for a moment, so the eye finds where a
 * jump from the preview landed. The colours are the theme's own range highlight
 * (what Go to Line shows): a background, and in high-contrast themes a border,
 * so it suits every theme. One flash at a time.
 */
const FLASH_MS = 1200;
let lineFlash = null;
function flashLine(ed, line) {
  if (lineFlash) lineFlash.clear();
  const type = vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    backgroundColor: new vscode.ThemeColor('editor.rangeHighlightBackground'),
    // The high-contrast themes have no range background, only a border (as
    // VS Code's own range highlight does there); other themes leave it empty.
    outlineColor: new vscode.ThemeColor('editor.rangeHighlightBorder'),
    outlineStyle: 'solid',
    outlineWidth: '1px',
  });
  const range = new vscode.Range(line, 0, line, 0);
  ed.setDecorations(type, [range]);
  const flash = {
    clear() {
      clearTimeout(flash.timer);
      type.dispose();
      if (lineFlash === flash) lineFlash = null;
    },
  };
  flash.timer = setTimeout(() => flash.clear(), FLASH_MS);
  lineFlash = flash;
  return flash;
}

/**
 * For each block's HTML, the source lines it comes from as [from, to, file]
 * (null for a block without a source range): where the editor and the
 * preview scroll to each other. A block made from more than one file (an
 * \input inside a paragraph) also gets, as a fourth item, its lines in each
 * file, for lighting up the editor's selection.
 */
function blockRanges(project, blocks) {
  const lineOf = project.files.map((f) => lineIndex(project.texts[f] || ''));
  return blocks.map((html) => {
    const h = BLOCK_HEAD.exec(html);
    if (!h) return null;
    const s = Number(h[1]);
    const e = Number(h[2]);
    const a = locate(project, s);
    const b = locate(project, Math.max(s, e - 1));
    const line = lineOf[a.file](a.offset);
    const range = [line, b.file === a.file ? Math.max(line, lineOf[a.file](b.offset)) : line, a.file];
    const spans = fileSpans(project, s, e, lineOf);
    if (spans) range.push(spans);
    return range;
  });
}

/**
 * The source lines that the assembled text [s, e) comes from, one
 * [from, to, file] per piece of a source file, or null when it is all one
 * piece (the block's own range says it then).
 */
function fileSpans(project, s, e, lineOf) {
  const spans = [];
  for (const seg of project.segments || []) {
    if (seg.generated || seg.end <= s || seg.start >= e || seg.end <= seg.start) continue;
    const a = seg.at + (Math.max(s, seg.start) - seg.start);
    const b = seg.at + (Math.min(e, seg.end) - 1 - seg.start);
    const from = lineOf[seg.file](a);
    spans.push([from, Math.max(from, lineOf[seg.file](b)), seg.file]);
  }
  return spans.length > 1 ? spans : null;
}

class Preview {
  constructor(context, converter, panel, uri) {
    this.context = context;
    this.converter = converter;
    this.panel = panel;
    this.uri = uri;
    this.renderedText = null;
    this.busy = false;
    this.again = false;
    this.timer = null;
    this.ready = false;
    this.lastEditorScroll = 0;
    this.lastPreviewScroll = 0;
    this.disposables = [];
    this.cache = new Map(); // files read from a virtual file system

    panel.onDidDispose(() => this.dispose(), null, this.disposables);
    panel.webview.onDidReceiveMessage((m) => this.onMessage(m), null, this.disposables);
    this.setup();
  }

  get document() {
    return vscode.workspace.textDocuments.find((d) => d.uri.toString() === this.uri.toString());
  }

  setup() {
    const { panel } = this;
    const folder = vscode.Uri.joinPath(this.uri, '..');
    const roots = [this.context.extensionUri, folder];
    for (const f of vscode.workspace.workspaceFolders || []) roots.push(f.uri);
    panel.webview.options = { enableScripts: true, localResourceRoots: roots };
    panel.title = `Preview ${path.basename(this.uri.fsPath || this.uri.path)}`;
    panel.iconPath = vscode.Uri.joinPath(this.context.extensionUri, 'media', 'icon.svg');
    // Each replacement webview owns its own render, source map, and notes.
    this.documentVersion = (this.documentVersion || 0) + 1;
    clearTimeout(this.timer);
    this.ready = false;
    this.busy = false;
    this.again = false;
    this.renderedText = null;
    this.project = null;
    this.deps = null;
    this.compareBase = null;
    this.pendingLine = null;
    this.editedUri = null;
    this.inPlace = null; // (the box was in the old webview)
    this.changeLog = [];
    this.defs = null;
    this.defsJson = null;
    this.cache = new Map();
    this.watchNotes();
    panel.webview.html = this.html();
  }

  isCurrentDocument(version) {
    return !this.disposed && this.documentVersion === version;
  }

  // --- the reader's highlights and notes, in paper.texglass.json next to the .tex ---

  /**
   * A preview can switch URI while a note is being read, saved, or synced.
   * Each paper retains its own record, write queue and Gist debounce even
   * when offscreen. Async operations capture this object before their first await.
   */
  noteSession() {
    if (!this.noteSessions) this.noteSessions = new Map();
    const uri = this.uri;
    const id = uri.toString();
    if (!this.noteSessions.has(id)) this.noteSessions.set(id, { uri, key: null, record: null });
    return this.noteSessions.get(id);
  }

  get notesRecord() { return this.noteSession().record; }

  watchNotes() {
    if (this.notesWatcher) this.notesWatcher.dispose();
    this.notesWatcher = null;
    const state = this.noteSession();
    try {
      const file = notesUri(state.uri);
      const w = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.joinPath(file, '..'), path.posix.basename(file.path)));
      const reload = () => this.loadNotes(state);
      w.onDidChange(reload);
      w.onDidCreate(reload);
      w.onDidDelete(reload);
      this.notesWatcher = w;
    } catch (e) {
      // No watching here (some virtual file systems): read it when the preview opens.
    }
  }

  /** The key that names this paper on every machine (shared/notes-sync.js). */
  async paperKey(state = this.noteSession()) {
    if (state.key) return state.key;
    if (!state.keyPending) {
      const uri = state.uri;
      state.keyPending = (async () => {
        let text = '';
        const d = vscode.workspace.textDocuments.find((doc) => doc.uri.toString() === uri.toString());
        if (d) text = d.getText();
        else {
          try {
            text = new TextDecoder().decode(await vscode.workspace.fs.readFile(uri));
          } catch (e) { /* use the filename if the source is unavailable */ }
        }
        const name = path.posix.basename(uri.path);
        return state.key = NotesSync.paperKey({ name, source: text }) || 'tex:' + name;
      })();
    }
    return state.keyPending;
  }

  /** Serialize local operations for one paper, without blocking a different paper. */
  queueNotes(state, work) {
    const next = (state.work || Promise.resolve()).then(work, work);
    state.work = next;
    return next;
  }

  postNotes(state) {
    if (this.disposed || state !== this.noteSession() || !state.record || !this.ready) return;
    this.post({ type: 'annotations', list: state.record.notes });
    this.post({ type: 'progress', map: state.record.progress || {} });
    this.post({ type: 'map-edits', map: state.record.map || {} });
  }

  async readSidecar(state) {
    try {
      const text = new TextDecoder().decode(await vscode.workspace.fs.readFile(notesUri(state.uri)));
      return { text, missing: false, unavailable: false };
    } catch (e) {
      const missing = e?.code === 'FileNotFound';
      return { text: '', missing, unavailable: !missing };
    }
  }

  recordFromSidecar(text, key) {
    try {
      return Object.assign(Object.values(NotesSync.parseFile(text, key))[0] || NotesSync.empty(key), { paper: key });
    } catch (e) {
      return null; // an existing but malformed file must never count as empty
    }
  }

  loadNotes(state = this.noteSession(), notify = false) {
    const version = this.documentVersion;
    return this.queueNotes(state, async () => {
      const active = () => this.isCurrentDocument(version) && state === this.noteSession();
      if (!active()) return;
      const file = notesUri(state.uri);
      const { text, missing, unavailable } = await this.readSidecar(state);
      if (!active()) return;
      const key = await this.paperKey(state);
      if (!active()) return;
      const kept = notesStore(this.context)[key];
      const rec = missing ? NotesSync.empty(key) : this.recordFromSidecar(text, key);
      if (unavailable || !rec) {
        const wasUnavailable = state.unavailable;
        state.unavailable = true;
        if (!state.record) {
          state.record = NotesSync.merge(NotesSync.empty(key), kept);
          this.postNotes(state);
        }
        if ((!wasUnavailable || notify) && !state.warning) {
          state.warning = Promise.resolve(vscode.window.showWarningMessage(
            `TeXglass could not read ${path.posix.basename(file.path)}. Showing any cached notes; the file was not changed.`,
            'Retry'
          )).then((choice) => {
            state.warning = null;
            if (choice === 'Retry' && active()) {
              return this.loadNotes(state, true);
            }
          });
        }
        return;
      }
      state.unavailable = false;
      if (text === state.text && state.record && !state.needsWrite) return; // our own write coming back
      const removed = missing && !!state.text;
      state.text = text;
      if (removed && state.record) {
        state.record = NotesSync.track(Object.assign({}, state.record, { progress: {}, map: {} }), []);
        this.postNotes(state);
        await this.persistNotes(state, key);
        this.scheduleGist(state);
        return;
      }
      // Merge Settings Sync and edits kept in the cache while the file was unreadable.
      const merged = NotesSync.merge(rec, kept ? Object.assign({}, kept, { paper: key }) : null);
      state.record = merged;
      this.postNotes(state);
      if (!NotesSync.equal(merged, rec) && !NotesSync.isEmpty(merged)) await this.writeNotes(merged, state);
      else state.needsWrite = false;
      await keepNotes(this.context, key, merged);
      this.syncGist(false, state);
    });
  }

  async persistNotes(state, key) {
    await this.writeNotes(state.record, state);
    await keepNotes(this.context, key, state.record);
  }

  scheduleGist(state) {
    clearTimeout(state.gistTimer);
    state.gistTimer = setTimeout(() => {
      state.gistTimer = null;
      this.syncGist(false, state);
    }, 2500);
  }

  changeNotes(edit, state = this.noteSession()) {
    return this.queueNotes(state, async () => {
      const key = await this.paperKey(state);
      const cold = !state.record;
      if (cold) {
        // A save can outlive the initial read when the reader switches papers.
        // Start with the original paper's sidecar/cache, never an empty guess.
        const { text, missing, unavailable } = await this.readSidecar(state);
        const rec = missing ? NotesSync.empty(key) : this.recordFromSidecar(text, key);
        state.text = text;
        state.unavailable = unavailable || !rec;
        state.record = NotesSync.merge(rec || NotesSync.empty(key), notesStore(this.context)[key]);
      }
      state.record = Object.assign(edit(state.record, cold), { paper: key });
      await this.persistNotes(state, key);
      this.scheduleGist(state);
    });
  }

  saveNotes(list) {
    const next = Array.isArray(list) ? list : [];
    return this.changeNotes((record, cold) => {
      // The old webview cannot have deleted entries it never saw.
      const unseen = cold ? record.notes.filter((a) => !next.some((b) => a.id === b.id)) : [];
      return NotesSync.track(record, next.concat(unseen));
    });
  }

  saveProgress(map) {
    return this.changeNotes((record) => Object.assign({}, record, { progress: NotesSync.mergeProgress(record.progress, map) }));
  }

  saveMapEdits(map) {
    return this.changeNotes((record) => Object.assign({}, record, { map: NotesSync.mergeMap(record.map, map) }));
  }

  saveCheck(id, on, info) {
    return this.changeNotes((record) => NotesSync.setCheck(record, id, on, info));
  }

  /** Bring in notes from elsewhere (a file, the gist) for the captured paper. */
  takeNotes(record, state = this.noteSession()) {
    return this.queueNotes(state, async () => {
      const key = await this.paperKey(state);
      const before = state.record || NotesSync.empty(key);
      const merged = NotesSync.merge(before, Object.assign({}, record, { paper: key }));
      if (NotesSync.equal(merged, before)) return 0;
      state.record = merged;
      this.postNotes(state);
      await this.persistNotes(state, key);
      return merged.notes.length - before.notes.length;
    });
  }

  async clearNotes(parts, state = this.noteSession()) {
    await this.queueNotes(state, async () => {
      const key = await this.paperKey(state);
      clearTimeout(state.gistTimer);
      state.record = NotesSync.clear(state.record || NotesSync.empty(key), parts);
      this.postNotes(state);
      await this.persistNotes(state, key);
    });
    await this.syncGist(false, state);
    const err = this.context.globalState.get('texglass.gistSync', false) ? this.context.globalState.get('texglass.gistError', '') : '';
    return err ? `Cleared here. GitHub sync failed (${err}); it clears there on the next sync.` : 'Cleared this paper.';
  }

  queueGist(run) {
    this.gistSyncing = (this.gistSyncing || Promise.resolve()).then(run, run);
    return this.gistSyncing;
  }

  /** Sync the captured paper even if the reader has moved on to another. */
  syncGist(loud, state = this.noteSession()) {
    return this.queueGist(async () => {
      const g = await notesGist(this.context, false);
      if (!g) return;
      const key = await this.paperKey(state);
      try {
        await state.work;
        const rec = await g.sync(key, state.record || NotesSync.empty(key));
        await gistDone(this.context, g);
        await this.takeNotes(rec, state);
        await recordSync(this.context, '');
        // the handwriting font may have changed on the web too (throttled to once a minute)
        if (myHandWanted()) refreshMyHand(this.context);
        if (loud) vscode.window.setStatusBarMessage('TeXglass: notes synced with GitHub', 3000);
      } catch (e) {
        await recordSync(this.context, String(e.message || e));
        await lockedState(this.context, e);
        if (!offerUnlock(e) && (loud || e.auth)) vscode.window.showWarningMessage(`TeXglass could not sync the notes: ${e.message || e}`);
      }
    });
  }

  /** Write that paper’s sidecar, never the currently visible paper’s by accident. */
  async writeNotes(record, state) {
    if (state.unavailable) { state.needsWrite = true; return; }
    const file = notesUri(state.uri);
    try {
      if (NotesSync.isEmpty(Object.assign({}, record, { deleted: {} })) || NotesSync.isBlank(record)) {
        // The cache keeps tombstones for sync when there is no longer a sidecar.
        if (state.text) await vscode.workspace.fs.delete(file);
        state.text = '';
        state.needsWrite = false;
        return;
      }
      const text = NotesSync.toFile(record,
        'Highlights and notes made in the TeXglass preview, anchored to the text of ' + path.posix.basename(state.uri.path) + '.');
      if (text !== state.text) await vscode.workspace.fs.writeFile(file, new TextEncoder().encode(text));
      state.text = text;
      state.needsWrite = false;
    } catch (e) {
      state.needsWrite = true;
      vscode.window.showWarningMessage(`TeXglass could not save the notes to ${path.posix.basename(file.path)}: ${e.message || e}`);
    }
  }

  /** A note's text as HTML, with its maths, using the document's own macros. */
  async renderNote(id, text) {
    const version = this.documentVersion;
    let html = null;
    try {
      const doc = this.project ? this.project.text : '';
      const at = doc.indexOf('\\begin{document}');
      const preamble = at >= 0 ? doc.slice(0, at) : '';
      const m = await this.converter.render({ text: `${preamble}\\begin{document}\n${String(text)}\n\\end{document}`, plain: true });
      if (m.result) html = m.result.html;
    } catch (e) {
      html = null;
    }
    if (this.isCurrentDocument(version)) this.post({ type: 'note-html', id, html });
  }

  // --- the webview page and rendering ----------------------------------------

  /** Show another document in this panel. */
  setDocument(uri) {
    if (uri.toString() === this.uri.toString()) return;
    this.uri = uri;
    this.setup();
  }

  html() {
    const webview = this.panel.webview;
    const res = (...p) => webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, ...p));
    const nonce = Array.from({ length: 24 }, () => Math.floor(Math.random() * 36).toString(36)).join('');
    const csp = [
      "default-src 'none'",
      `img-src ${webview.cspSource} https: data: blob:`,
      // KaTeX positions glyphs with inline style attributes.
      `style-src ${webview.cspSource} 'unsafe-inline'`,
      `font-src ${webview.cspSource} data:`,
      // pdf.js (for PDF figures) is a module loaded when needed, and its worker starts from a blob
      `script-src 'nonce-${nonce}' ${webview.cspSource}`,
      `connect-src ${webview.cspSource}`,
      `worker-src blob:`,
    ].join('; ');
    const look = previewLook();
    return `<!doctype html>
<html lang="en" data-look="${look.look}" data-paper="${look.paper}" data-hand="${look.hand}" data-hand-math="${look.handMath}" data-ink="${look.ink}" data-ink-texture="${look.inkTexture}" data-contrast="${look.contrast}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="${res('node_modules', 'katex', 'dist', 'katex.min.css')}">
<link rel="stylesheet" href="${res('shared', 'styles.css')}">
<link rel="stylesheet" href="${res('media', 'preview.css')}">
<link rel="stylesheet" href="${res('media', 'notes.css')}">
</head>
<body data-preview-version="${this.documentVersion}" data-alt-menu="${altMenuFocus()}">
${INK_FILTERS}
<main class="panes"><nav class="toc-pane" id="toc-pane" aria-label="Table of contents" hidden><div class="toc-pane-head"><div class="toc-pane-title">Contents</div><button id="toc-side" class="toc-side" type="button" aria-label="Move the contents to the right" title="Move the contents to the right"><svg viewBox="0 0 16 16" aria-hidden="true"><rect x="1.5" y="2.5" width="13" height="11" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M10.5 2.5v11" stroke="currentColor" stroke-width="1.3"/></svg></button><button id="toc-close" class="toc-close" type="button" aria-label="Close the side panel" title="Close the side panel"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg></button></div><ol id="toc-list" class="toc-list"></ol></nav><section class="pane" id="preview-pane"><article id="preview" class="document"></article></section></main>
<div id="ref-popover" class="ref-popover" hidden></div>
<div id="status" class="texglass-status" hidden></div>
<button id="pins-float" class="pins-float" type="button" hidden aria-label="Pinned"></button>
<div id="zoom-float" class="zoom-float" role="group" aria-label="Zoom" hidden><button id="zoom-out" type="button" aria-label="Zoom out" title="Zoom out (Ctrl+−)">−</button><button id="zoom-level" class="zoom-level" type="button" title="Reset the zoom to 100% (Ctrl+0)">100%</button><button id="zoom-in" type="button" aria-label="Zoom in" title="Zoom in (Ctrl++)">+</button></div>
<script nonce="${nonce}" src="${res('shared', 'find.js')}"></script>
<script nonce="${nonce}" src="${res('shared', 'diagrams.js')}"></script>
<script nonce="${nonce}" src="${res('shared', 'epub.js')}"></script>
<script nonce="${nonce}" src="${res('shared', 'zoom.js')}"></script>
<script nonce="${nonce}" src="${res('shared', 'scroll.js')}"></script>
<script nonce="${nonce}" src="${res('shared', 'popover.js')}"></script>
<script nonce="${nonce}" src="${res('shared', 'mentions.js')}"></script>
<script nonce="${nonce}" src="${res('shared', 'copytex.js')}"></script>
<script nonce="${nonce}" src="${res('shared', 'editor.js')}"></script>
<script nonce="${nonce}" src="${res('shared', 'margin.js')}"></script>
<script nonce="${nonce}" src="${res('shared', 'askai.js')}"></script>
<script nonce="${nonce}" src="${res('shared', 'insight.js')}"></script>
<script nonce="${nonce}" src="${res('shared', 'pick.js')}"></script>
<script nonce="${nonce}" src="${res('shared', 'pins.js')}"></script>
<script nonce="${nonce}" src="${res('shared', 'progress.js')}"></script>
<script nonce="${nonce}" src="${res('shared', 'steps.js')}"></script>
<script nonce="${nonce}" src="${res('shared', 'params.js')}"></script>
<script nonce="${nonce}" src="${res('shared', 'hypotheses.js')}"></script>
<script nonce="${nonce}" src="${res('shared', 'cited.js')}"></script>
<script nonce="${nonce}" src="${res('shared', 'cite.js')}"></script>
<script nonce="${nonce}" src="${res('shared', 'features.js')}"></script>
<script nonce="${nonce}" src="${res('shared', 'contrast.js')}"></script>
<script nonce="${nonce}" src="${res('shared', 'coach.js')}"></script>
<script nonce="${nonce}" src="${res('shared', 'textwidth.js')}"></script>
<script nonce="${nonce}" src="${res('shared', 'widemath.js')}"></script>
<script nonce="${nonce}" src="${res('shared', 'blockheights.js')}"></script>
<script nonce="${nonce}" src="${res('shared', 'diff.js')}"></script>
<script nonce="${nonce}" src="${res('shared', 'eps.js')}"></script>
<script nonce="${nonce}" src="${res('shared', 'pdf.js')}"></script>
<script nonce="${nonce}" src="${res('shared', 'texfallback.js')}"></script>
<script nonce="${nonce}" src="${res('media', 'preview.js')}"></script>
</body>
</html>`;
  }

  /** Re-render soon (as you type) or now. */
  update(soon) {
    clearTimeout(this.timer);
    if (soon) this.timer = setTimeout(() => this.render(), 150);
    else this.render();
  }

  async render() {
    if (!this.ready) return;
    if (this.busy) {
      this.again = true;
      return;
    }
    this.busy = true;
    const version = this.documentVersion;
    const seq = this.editSeq || 0; // the edits this render includes (see followEditor)
    let slow;
    try {
      const changesRead = this.changeSeq || 0; // document changes up to here are in this text (see mapSpan)
      const project = await this.assembleProject();
      if (!this.isCurrentDocument(version) || !this.ready || !project) return;
      if (project.deps) this.deps = new Set(project.deps);
      if (project.error) {
        this.post({ type: 'error', text: project.error });
        return;
      }
      if (project.text === this.renderedText) {
        this.renderedChanges(changesRead);
        this.followEditor(seq);
        return;
      }
      const text = project.text;
      const virtual = isVirtual(this.uri);
      const isFile = !virtual && this.uri.scheme === 'file';
      const dir = isFile ? path.dirname(this.uri.fsPath) : null;
      const base = isFile ? this.panel.webview.asWebviewUri(vscode.Uri.file(dir)).toString() : null;
      slow = setTimeout(() => {
        if (this.isCurrentDocument(version)) this.post({ type: 'status', text: 'Rendering…' });
      }, 400);
      const figures = virtual ? await this.findFigures(text) : undefined;
      if (!this.isCurrentDocument(version) || !this.ready) return;
      const m = await this.converter.render(virtual ? { text, figures } : { text, dir, base });
      if (!this.isCurrentDocument(version) || !this.ready) return;
      if (m.error) {
        this.post({ type: 'error', text: m.error });
      } else {
        const r = m.result;
        const lines = blockRanges(project, r.blocks);
        this.project = project;
        this.renderedChanges(changesRead);
        this.renderedText = text;
        // The source files by number, as the notes name them: relative to the main file's folder.
        const slash = (f) => String(f || '').replace(/\\/g, '/');
        const mainDir = path.posix.dirname(slash(project.files[0]));
        const files = project.files.map((f) => {
          const p = slash(f);
          return mainDir && p.startsWith(mainDir + '/') ? p.slice(mainDir.length + 1) : path.posix.basename(p);
        });
        // The paper's macros, for notation on hover and the notation index; sent again only when they change.
        const defsJson = JSON.stringify(r.defs || null);
        const defs = defsJson !== this.defsJson ? r.defs || null : undefined;
        this.defsJson = defsJson;
        this.defs = r.defs || null;
        const compare = this.compareWith(r.blocks, text);
        // with the reader's LaTeX on, the webview finds what failed and asks for it ('tex-fallback')
        const texPreamble = isFile && localTexCompiler(this.context) ? TeXglassTexFallback.preamble(text) : null;
        const texFallback = !!texPreamble;
        const editing = this.inPlaceRange(project);
        if (this.inPlace && !editing) {
          this.post({ type: 'edit-end', id: this.inPlace.id });
          this.inPlace = null;
        }
        this.post({ type: 'render', editing, blocks: r.blocks, lines, toc: r.toc, labels: r.labels, warnings: project.warnings.concat(r.warnings), defs, files, compare, texFallback, texPreamble });
        this.flushLine();
        this.followEditor(seq);
        // (the files may have changed; with the preview focused there is no editor to ask)
        if (vscode.window.activeTextEditor) this.showSelection(vscode.window.activeTextEditor);
        if (r.title) this.panel.title = `Preview ${r.title.length > 40 ? r.title.slice(0, 39) + '…' : r.title}`;
      }
    } finally {
      clearTimeout(slow);
      if (this.isCurrentDocument(version)) {
        this.busy = false;
        if (this.again) {
          this.again = false;
          this.render();
        }
      }
    }
  }

  // --- comparing with an older version (src/diff.js) -------------------------

  /**
   * Compare the document, as you edit it, with an older version: `older` is an
   * assembled project (see assembleDocument), labels { old, new } name both.
   */
  async startCompare(older, labels) {
    const version = this.documentVersion;
    const comparison = this.comparison = (this.comparison || 0) + 1;
    const isFile = !isVirtual(this.uri) && this.uri.scheme === 'file';
    const dir = isFile ? path.dirname(this.uri.fsPath) : null;
    const base = isFile ? this.panel.webview.asWebviewUri(vscode.Uri.file(dir)).toString() : null;
    const m = await this.converter.render(isFile ? { text: older.text, dir, base } : { text: older.text });
    if (!this.isCurrentDocument(version) || comparison !== this.comparison) return;
    if (m.error) {
      vscode.window.showWarningMessage(`TeXglass could not render ${labels.old}: ${m.error}`);
      return;
    }
    this.compareBase = { text: older.text, blocks: m.result.blocks, labels };
    this.renderedText = null; // render again, with the changes marked
    this.render();
  }

  stopCompare() {
    this.comparison = (this.comparison || 0) + 1;
    if (!this.compareBase) return;
    this.compareBase = null;
    this.renderedText = null;
    this.render();
  }

  /** What changed since the older version (src/diff.js), as the preview needs it, or null when not comparing. */
  compareWith(blocks, text) {
    const c = this.compareBase;
    if (!c) return null;
    const r = TeXglassDiff.compareRenders(c.blocks, c.text, blocks, text);
    const olds = {};
    for (const it of r.items) if (it.a != null && it.status !== 'same') olds[it.a] = { html: r.olds[it.a].html };
    return { labels: c.labels, items: r.items, olds, news: r.news.map((u) => ({ s: u.s })) };
  }

  // --- the project's files: \input, \include, which file is which ------------

  /** The document with its \\input files and bibliography (see assembleDocument). */
  assembleProject() {
    return assembleDocument(this.uri, this.cache);
  }

  /** Figures on a virtual file system: { \\includegraphics name: webview URL }. */
  async findFigures(text) {
    const figures = await findFigureFiles(this.uri, text, this.cache);
    for (const n of Object.keys(figures)) figures[n] = figures[n] ? this.panel.webview.asWebviewUri(figures[n]).toString() : null;
    return figures;
  }

  /** How this preview's project names a file: its path (normalized on disk), or null if it cannot be part of it. */
  keyOf(uri) {
    if (isVirtual(this.uri)) return uri.scheme === this.uri.scheme && uri.authority === this.uri.authority ? uri.path : null;
    if (uri.scheme === 'file') return normPath(uri.fsPath);
    return uri.toString();
  }

  /** The file a project path names. */
  uriOf(name) {
    if (isVirtual(this.uri)) return this.uri.with({ path: name });
    return this.uri.scheme === 'file' ? vscode.Uri.file(name) : vscode.Uri.parse(name);
  }

  /** Whether the preview shows (part of) this file, or would change with it. */
  depends(uri) {
    const key = this.keyOf(uri);
    return !!this.deps && key != null && this.deps.has(key);
  }

  /** Forget what was read of a file on a virtual file system, after it changed. */
  forget(uri) {
    const key = this.keyOf(uri);
    if (key != null) this.cache.delete(key);
  }

  hasFile(uri) {
    return this.fileIndex(uri) >= 0;
  }

  fileIndex(uri) {
    if (!this.project) return -1;
    const key = this.keyOf(uri);
    if (key == null) return -1;
    const norm = isVirtual(this.uri) || this.uri.scheme !== 'file' ? (f) => f : normPath;
    return this.project.files.findIndex((f) => norm(f) === key);
  }

  // --- messages to and from the preview --------------------------------------

  post(message) {
    if (!this.disposed) this.panel.webview.postMessage(message);
  }

  /**
   * HTML made ready for an e-book in the preview, which is a browser page:
   * figures as data: URLs (PDF and EPS ones drawn first) and diagrams drawn
   * (src/epub.js drawDiagrams). Null if the preview does not answer.
   */
  prepareEpub(html) {
    return new Promise((resolve) => {
      if (!this.epubWaiting) this.epubWaiting = new Map();
      const id = (this.epubId = (this.epubId || 0) + 1);
      const timer = setTimeout(() => { this.epubWaiting.delete(id); resolve(null); }, 120000);
      this.epubWaiting.set(id, (h) => { clearTimeout(timer); resolve(h); });
      this.post({ type: 'epub-prepare', id, html });
    });
  }

  onMessage(m) {
    if (this.disposed || (m.documentVersion != null && !this.isCurrentDocument(m.documentVersion))) return;
    switch (m.type) {
      case 'compare-stop': // the × on the bar of changes
        this.stopCompare();
        break;
      case 'epub-prepared': {
        const done = this.epubWaiting && this.epubWaiting.get(m.id);
        if (done) { this.epubWaiting.delete(m.id); done(typeof m.html === 'string' ? m.html : null); }
        break;
      }
      case 'print-request': // Print on the bar of a selection or of "What does this use?"
        vscode.commands.executeCommand('texglass.print');
        break;
      case 'handout': // Print or EPUB on the bar of Read pinned items: the view as a handout
        if (typeof m.html !== 'string') break;
        if (m.as === 'epub') exportHandoutEpub(this.context, this.uri, m.html, m.title);
        else if (WEB) this.post({ type: 'print-handout' });
        else printHandout(this.context, this.uri, m.html, m.title);
        break;
      case 'print': // what shows in the preview, after 'print-view'
        if (WEB) break;
        vscode.commands.executeCommand('texglass.exportHtml', this.uri, undefined, true,
          m.view && Array.isArray(m.view.keep) ? { n: m.view.n, keep: m.view.keep } : undefined);
        break;
      case 'coach-seen':
        this.context.globalState.update('texglass.coachSeen', true);
        break;
      case 'ready': {
        const version = this.documentVersion;
        this.ready = true;
        this.post({ type: 'doc', uri: this.uri.toString() });
        this.post({
          type: 'prefs',
          folds: this.context.globalState.get('texglass.folds', []),
          toc: this.context.globalState.get('texglass.toc', true),
          sideTab: this.context.globalState.get('texglass.sideTab', 'toc'),
          sideWidth: this.context.globalState.get('texglass.sideWidth', null),
          notationOrder: this.context.globalState.get('texglass.notationOrder', null),
          notationUsedPinned: this.context.globalState.get('texglass.notationUsedPinned', false),
          mapLocked: this.context.globalState.get('texglass.mapLocked', false),
          marginWidth: this.context.globalState.get('texglass.marginWidth', null),
          marginCollapsed: this.context.globalState.get('texglass.marginCollapsed', false),
          textWidth: this.context.globalState.get('texglass.textWidth', ''),
          notePad: this.context.globalState.get('texglass.notePad', null),
          // the first-run tour, shown once (texglass.coachSeen)
          coach: !this.context.globalState.get('texglass.coachSeen', false),
        });
        setContext('texglass.tocOpen', this.context.globalState.get('texglass.toc', true));
        setContext('texglass.hasProofs', false);
        this.post({ type: 'zoom', level: this.context.workspaceState.get('texglass.zoom', 1) });
        this.post({ type: 'toc-side', value: contentsPosition() });
        this.post({ type: 'theme', value: vscode.workspace.getConfiguration('texglass').get('previewTheme', 'auto') });
        this.post({ type: 'click-to-copy', on: clickToCopy() });
        this.post({ type: 'study', on: studyTools() });
        this.post({ type: 'reading-progress', on: readingProgress() });
        this.postNotes(this.noteSession());
        this.loadNotes(this.noteSession(), true);
        this.post({ type: 'notation-hover', on: notationHover() });
        this.post({ type: 'features', prefs: featureSettings() });
        refreshMyHand(this.context);
        this.renderedText = null;
        this.defsJson = null;
        this.selectionKey = null; // a new webview: tell it the editor's selection again
        this.render().then(() => {
          if (!this.isCurrentDocument(version)) return;
          if (this.pendingLine) return this.flushLine();
          const ed = this.editor();
          if (ed && ed.visibleRanges.length) this.syncFromEditor(ed);
        });
        break;
      }
      case 'reveal':
        this.reveal(m.file || 0, m.line);
        break;
      case 'reveal-at':
        this.revealAt(m);
        break;
      case 'edit-open': // Alt+click: edit this block's LaTeX in the preview
        this.openInPlace(m);
        break;
      case 'edit-change':
        this.changeInPlace(m);
        break;
      case 'edit-close':
        if (this.inPlace && this.inPlace.id === m.id) this.inPlace = null; // (a write under way still finishes)
        break;
      case 'edit-complete':
        this.completeInPlace(m);
        break;
      case 'edit-save':
        if (this.inPlace && this.inPlace.id === m.id) this.saveInPlace(this.inPlace);
        break;
      case 'scroll':
        this.syncFromPreview(m.line, m.file || 0, !!m.user);
        break;
      case 'folds':
        // Keep the most recent ones, like the web viewer.
        this.context.globalState.update('texglass.folds', m.keys.slice(-500));
        break;
      case 'toc':
        this.context.globalState.update('texglass.toc', m.on);
        setContext('texglass.tocOpen', m.on);
        break;
      case 'zoomed':
        this.context.workspaceState.update('texglass.zoom', m.level);
        break;
      case 'set-toc-side':
        setConfig('contentsPosition', m.value === 'right' ? 'right' : 'left');
        break;
      case 'set-theme':
        vscode.workspace.getConfiguration('texglass').update('previewTheme', m.value, vscode.ConfigurationTarget.Global);
        break;
      case 'proofs':
        setContext('texglass.hasProofs', m.has);
        setContext('texglass.proofsFolded', m.folded);
        break;
      case 'shown':
        this.shown = m; // what the webview shows, for the tests
        break;
      case 'copy-tex':
        // The extension host's clipboard works wherever the webview's may not.
        // With an id (askAI), the webview waits for the result.
        if (typeof m.text === 'string') {
          Promise.resolve(vscode.env.clipboard.writeText(m.text)).then(
            () => { if (m.id != null) this.post({ type: 'copied', id: m.id, ok: true }); },
            () => { if (m.id != null) this.post({ type: 'copied', id: m.id, ok: false }); }
          );
        }
        break;
      case 'annotations':
        this.saveNotes(m.list);
        break;
      case 'progress':
        if (m.map && typeof m.map === 'object') this.saveProgress(m.map);
        break;
      case 'map-edits':
        // pins, hidden results, own links, layout and saved maps (shared/insight.js)
        if (m.map && typeof m.map === 'object') this.saveMapEdits(m.map);
        break;
      case 'check':
        // a hypothesis ticked in a preview of a cited result (shared/hypotheses.js)
        if (typeof m.id === 'string') this.saveCheck(m.id, !!m.on, m.info);
        break;
      case 'render-note':
        this.renderNote(m.id, m.text);
        break;
      case 'render-live':
        // a formula or picture that uses a \tgparam, with the sliders' values (shared/params.js)
        if (m.piece && typeof m.piece === 'object' && m.values && typeof m.values === 'object') {
          const piece = { tex: String(m.piece.tex || ''), defs: String(m.piece.defs || ''), display: !!m.piece.display, picture: !!m.piece.picture };
          this.converter.render({ text: this.project ? this.project.text : '', live: { piece, values: m.values } }).then((r) => {
            this.post({ type: 'live-html', id: m.id, html: r.result ? r.result.html : null });
          });
        }
        break;
      case 'render-tex':
        // Symbols for the notation index, drawn with the document's macros.
        if (Array.isArray(m.texs)) {
          this.converter.render({ snippets: m.texs.slice(0, 500).map(String), defs: this.defs }).then((r) => {
            this.post({ type: 'tex-rendered', id: m.id, html: r.result ? r.result.html : null });
          });
        }
        break;
      case 'side-pref':
        // the side panel's tab and width, kept for every preview
        if (m.key === 'texglass:side-tab') this.context.globalState.update('texglass.sideTab', String(m.value));
        if (m.key === 'texglass:side-width') this.context.globalState.update('texglass.sideWidth', Number(m.value) || null);
        if (m.key === 'texglass:notation-used-pinned') this.context.globalState.update('texglass.notationUsedPinned', !!m.value);
        if (m.key === 'texglass:map-locked') this.context.globalState.update('texglass.mapLocked', !!m.value);
        if (m.key === 'texglass:notation-order' && /^(section|kind|az)$/.test(String(m.value))) this.context.globalState.update('texglass.notationOrder', String(m.value));
        if (m.key === 'texglass:margin-width') this.context.globalState.update('texglass.marginWidth', Number(m.value) || null);
        if (m.key === 'texglass:margin-collapsed') this.context.globalState.update('texglass.marginCollapsed', !!m.value);
        if (m.key === 'texglass:text-width' && /^(|full|\d{2,5})$/.test(String(m.value))) this.context.globalState.update('texglass.textWidth', String(m.value));
        if (m.key === 'texglass:note-pad') {
          const at = m.value && Number.isFinite(m.value.right) && Number.isFinite(m.value.bottom)
            ? { right: m.value.right, bottom: m.value.bottom } : null;
          this.context.globalState.update('texglass.notePad', at);
        }
        break;
      case 'set-notation-hover':
        setConfig('notationHover', !!m.on);
        break;
      case 'notes-summary':
        // the preview's Settings panel, before clearing: what there is
        notesSummary(this.context, m.scope === 'paper' ? this : null)
          .then((text) => this.post({ type: 'notes-summary', id: m.id, text }), () => this.post({ type: 'notes-summary', id: m.id, text: '' }));
        break;
      case 'clear-notes': {
        // the preview's Settings panel asked and the reader said yes
        const parts = {};
        for (const p of NotesSync.CLEAR_PARTS) parts[p] = !!(m.parts && m.parts[p]);
        (m.scope === 'paper' ? this.clearNotes(parts) : clearAllNotes(this.context, parts, this))
          .then((text) => this.post({ type: 'notes-cleared', id: m.id, text }),
            (e) => this.post({ type: 'notes-cleared', id: m.id, error: String((e && e.message) || e) }));
        break;
      }
      case 'set-feature':
        // a switch in the preview's Settings panel
        if (typeof m.id === 'string') setFeatureSetting(m.id, !!m.on);
        break;
      case 'set-contrast':
        // the Contrast slider in the preview's Settings panel
        if (['softest', 'softer', 'standard', 'higher', 'highest'].includes(m.value)) setConfig('contrast', m.value);
        break;
      case 'open-settings':
        vscode.commands.executeCommand('workbench.action.openSettings', '@ext:klepo1.texglass');
        break;
      case 'open-link':
        if (/^https?:|^mailto:/.test(m.href)) vscode.env.openExternal(vscode.Uri.parse(m.href));
        break;
      case 'tex-fallback':
        // Pieces TeXglass could not draw: compiled with the reader's LaTeX and the document's preamble.
        this.drawWithTex(m.pieces || []).then(
          (results) => this.post(Object.assign({ type: 'tex-fallback', id: m.id }, results)),
          () => this.post({ type: 'tex-fallback', id: m.id, results: [], pdfs: [] })
        );
        break;
      case 'fetch-json':
        // Citation previews: the webview asks, the extension fetches (only from the paper databases).
        fetchJson(m.url).then(
          (json) => this.post({ type: 'json', id: m.id, ok: true, json }),
          (e) => this.post({ type: 'json', id: m.id, ok: false, error: String((e && e.message) || e), status: (e && e.status) || 0 })
        );
        break;
      case 'cited-paper':
        // "[12, Theorem 4.1]": the cited paper's source, from arXiv, converted for the webview to find the theorem in.
        citedPaper(this.converter, m.arxiv).then(
          (html) => this.post({ type: 'cited-paper', id: m.id, ok: true, html }),
          (e) => this.post({ type: 'cited-paper', id: m.id, ok: false, error: String((e && e.message) || e) })
        );
        break;
      case 'open-arxiv':
        // A cited paper on arXiv: open it in the TeXglass web viewer (at a cited result, given goto).
        if (/^[\w.\/-]+$/.test(String(m.id || ''))) {
          const goto = typeof m.goto === 'string' && m.goto.length < 80 ? `&goto=${encodeURIComponent(m.goto)}` : '';
          vscode.env.openExternal(vscode.Uri.parse(`https://klepo0.github.io/TeXglass/?arxiv=${encodeURIComponent(m.id)}${goto}`));
        }
        break;
      default:
    }
  }

  // --- editing LaTeX inside the preview (Alt+click box) ----------------------

  /** A visible editor showing the main file or one it pulls in (the active one first), or one for file number `file`. */
  editor(file) {
    const eds = [vscode.window.activeTextEditor].concat(vscode.window.visibleTextEditors).filter(Boolean);
    if (file !== undefined) return eds.find((e) => this.fileIndex(e.document.uri) === file);
    return eds.find((e) => this.fileIndex(e.document.uri) >= 0) || eds.find((e) => e.document.uri.toString() === this.uri.toString());
  }

  /** Go to the spot in the source that was clicked in the preview (see whereClicked in preview.js). */
  async revealAt(m) {
    const project = this.project;
    if (!project) return;
    const text = project.text;
    const s = Math.min(m.s, text.length);
    const at = locate(project, s + findInBlock(text.slice(s, Math.min(m.e, text.length)), m));
    const file = project.files[at.file];
    const source = project.texts[file] || '';
    // Offsets are in the text with \n line endings, so count lines there.
    const line = lineIndex(source)(at.offset);
    const col = at.offset - (source.lastIndexOf('\n', at.offset - 1) + 1);
    return this.reveal(at.file, line, col);
  }

  /**
   * Edit a block's LaTeX in place, in the preview (Alt+click). The block's
   * stretch of its source file opens in a box in the webview; every change
   * there is written into the file's document with a WorkspaceEdit, so the
   * .tex stays the one copy: VS Code's undo, save and dirty marker all work,
   * and the preview re-renders as for any edit.
   */
  async openInPlace(m) {
    // The box that was open (↑/↓ at its edges open the next block) writes its
    // last text first. It stays the open one unless the new block can be edited:
    // a refused Alt+click leaves the reader typing in it.
    const version = this.documentVersion;
    // the render the webview's offsets come from (a newer one may land while we wait)
    const project = this.project;
    const since = project ? project.changesSeq || 0 : 0;
    const before = this.inPlace;
    if (before) {
      while (before.busy) await new Promise((r) => setTimeout(r, 20));
      if (before.want !== undefined) await this.flushInPlace(before);
    }
    if (!project || !this.isCurrentDocument(version)) return;
    const refuse = (text) => vscode.window.showInformationMessage(text);
    const span = sourceSpan(project, Number(m.s), Number(m.e));
    if (!span) return refuse('This block is not one stretch of one file (it pulls in another file, or TeXglass made it): edit it in the .tex editor.');
    const name = project.files[span.file];
    if (isTeXmarkPath(name)) return refuse('Editing in the preview works on .tex files; this block comes from a TeXmark file.');
    const source = project.texts[name] || '';
    let doc;
    try {
      doc = await vscode.workspace.openTextDocument(name ? this.uriOf(name) : this.uri);
    } catch (e) {
      return refuse(`Could not open ${path.basename(name || '')}.`);
    }
    // another paper may have taken the preview meanwhile: this box is not for it
    if (!this.isCurrentDocument(version)) return;
    // The webview's offsets are from the last render; the file may have
    // changed since (in the editor, or by the box before this one). Carry the
    // block's range across those changes; a change inside it means the
    // preview shows something the file no longer has.
    const text = source.slice(span.from, span.to);
    const current = doc.getText().replace(/\r\n?/g, '\n');
    const at = this.mapSpan(doc, source, span.from, span.to, since);
    if (at < 0 || !text || current.slice(at, at + text.length) !== text) {
      return refuse('This block changed since the preview drew it. Alt+click it again once the preview has caught up.');
    }
    const line = lineIndex(current);
    const position = (offset) => {
      const l = line(offset);
      return new vscode.Position(l, offset - (l ? current.lastIndexOf('\n', offset - 1) + 1 : 0));
    };
    const range = new vscode.Range(position(at), position(at + text.length));
    this.inPlaceSeq = (this.inPlaceSeq || 0) + 1;
    // at: where the box's text starts in the document (raw offset), kept up to date through edits made elsewhere (edited)
    this.inPlace = { id: this.inPlaceSeq, uri: doc.uri, name, start: range.start, at: doc.offsetAt(range.start), text, crlf: doc.eol === vscode.EndOfLine.CRLF };
    // What completion offers besides the block itself: the paper's labels, macros and theorem names.
    const context = (project.text.match(/\\(?:label(?:\[[^\]]*\])?\{[^{}]+\}|(?:newcommand|renewcommand|DeclareMathOperator)\*?\{?\\[A-Za-z]+\}?|newtheorem\*?\{[^}]+\})/g) || []).join('\n');
    this.post({
      type: 'edit-source',
      id: this.inPlace.id,
      s: Number(m.s),
      e: Number(m.e),
      text,
      caret: findInBlock(text, m),
      where: `${path.basename(name || doc.uri.path)}, line ${range.start.line + 1}`,
      context,
    });
  }

  /** The render on screen shows the document as it was after change number `seq`. */
  renderedChanges(seq) {
    if (this.project) this.project.changesSeq = seq;
  }

  /**
   * Where [from, to) of `source` (the file's text in a render, \n line
   * endings) is in `doc` now, as an offset in its \n text; -1 if a change
   * after that render (number > `since`) touched the range.
   */
  mapSpan(doc, source, from, to, since) {
    const crlf = doc.eol === vscode.EndOfLine.CRLF;
    const line = lineIndex(source);
    // the changes count offsets in the document's own text (\r\n is two)
    let a = crlf ? from + line(from) : from;
    let b = crlf ? to + line(to) : to;
    const key = doc.uri.toString();
    for (const entry of this.changeLog || []) {
      if (entry.uri !== key || entry.seq <= since) continue;
      for (const c of entry.changes) {
        const end = c.at + c.len;
        if (end < a || (end === a && c.len > 0)) { // before the block: it moves
          a += c.text - c.len;
          b += c.text - c.len;
        } else if (c.at > b || (c.at === b && c.len > 0)) continue; // after it
        else return -1; // in it, or typed right at its edge
      }
    }
    const raw = doc.getText();
    return raw.slice(0, a).replace(/\r\n?/g, '\n').length;
  }

  /**
   * The document changed outside the box (typed in the editor, a format on
   * save, …): the box's text moves with what came before it, and a change
   * inside it closes the box, which no longer shows the file.
   */
  moveInPlace(session, changes) {
    const len = (session.crlf ? session.text.replace(/\n/g, '\r\n') : session.text).length;
    let a = session.at;
    for (const c of changes) {
      const end = c.rangeOffset + c.rangeLength;
      // (text put right before or right after the box's text leaves it whole)
      if (end <= a) a += c.text.length - c.rangeLength;
      else if (c.rangeOffset >= a + len) continue;
      else {
        this.inPlace = null;
        this.post({ type: 'edit-end', id: session.id });
        vscode.window.showInformationMessage('The block changed in the editor, so the box closed. Alt+click it again to go on.');
        return;
      }
    }
    session.at = a;
    const doc = vscode.workspace.textDocuments.find((d) => d.uri.toString() === session.uri.toString());
    if (doc) session.start = doc.positionAt(a);
  }

  /** The box's text changed: write it into the document (the latest text only, one edit at a time). */
  changeInPlace(m) {
    const session = this.inPlace;
    if (!session || session.id !== m.id || typeof m.text !== 'string') return;
    session.want = m.text;
    if (!session.busy) this.flushInPlace(session);
  }

  async flushInPlace(session) {
    session.busy = true;
    try {
      while (session.want !== undefined) {
        const want = session.want;
        session.want = undefined;
        if (want === session.text) continue;
        const doc = await vscode.workspace.openTextDocument(session.uri);
        const eol = (t) => (session.crlf ? t.replace(/\n/g, '\r\n') : t);
        const start = doc.offsetAt(session.start);
        const range = new vscode.Range(session.start, doc.positionAt(start + eol(session.text).length));
        // Typed over in the editor meanwhile: the box no longer shows what the file has.
        if (doc.getText(range).replace(/\r\n?/g, '\n') !== session.text) {
          if (this.inPlace === session) this.inPlace = null;
          this.post({ type: 'edit-end', id: session.id });
          vscode.window.showInformationMessage('The block changed in the editor, so the box closed. Alt+click it again to go on.');
          return;
        }
        const edit = new vscode.WorkspaceEdit();
        edit.replace(session.uri, range, eol(want));
        session.text = want;
        session.writing = true; // (this change is the box's own: edited() leaves the box where it is)
        const ok = await vscode.workspace.applyEdit(edit);
        if (!ok) session.writing = false;
        if (!ok) {
          if (this.inPlace === session) this.inPlace = null;
          this.post({ type: 'edit-end', id: session.id });
          vscode.window.showInformationMessage('VS Code did not take the edit (is the file read-only?).');
          return;
        }
        // the change event (logged for mapSpan) may come a moment after applyEdit settles
        const key = doc.uri.toString();
        for (let k = 0; k < 50 && ((this.loggedVersion && this.loggedVersion.get(key)) || 0) < doc.version; k++) {
          await new Promise((r) => setTimeout(r, 10));
        }
        session.writing = false;
      }
    } finally {
      session.busy = false;
    }
  }

  /**
   * VS Code's suggestions (every completion provider: LaTeX Workshop, …) at
   * position `m.pos` of the box's text, which is in the document already.
   */
  async completeInPlace(m) {
    const version = this.documentVersion;
    // (a new webview counts its requests from 1 again: nothing goes to it from the old paper)
    const answer = (from, list) => {
      if (this.isCurrentDocument(version) && this.inPlace === session) this.post({ type: 'edit-completions', req: m.req, from, list });
    };
    const session = this.inPlace;
    if (!session || session.id !== m.id) return answer(0, []);
    while (session.busy || session.want !== undefined) {
      if (!session.busy) this.flushInPlace(session);
      await new Promise((r) => setTimeout(r, 20));
    }
    if (this.inPlace !== session || session.text !== m.text) return answer(0, []);
    let list;
    try {
      const doc = await vscode.workspace.openTextDocument(session.uri);
      const eol = (t) => (session.crlf ? t.replace(/\n/g, '\r\n') : t);
      const start = doc.offsetAt(session.start);
      const position = doc.positionAt(start + eol(m.text.slice(0, m.pos)).length);
      list = await vscode.commands.executeCommand('vscode.executeCompletionItemProvider', doc.uri, position);
      // What each suggestion replaces, as offsets in the box's text: the
      // provider's replace range, or the word around the caret. One that
      // reaches outside the box or across lines is left out.
      const boxOffset = (pos) => doc.getText(new vscode.Range(session.start, pos)).replace(/\r\n?/g, '\n').length;
      const items = (list && list.items) || [];
      // (a command name stops at a digit, as TeX reads it: \frac12, but keeps
      // expl3's _ and : (\cs_set:Npn); a key or label also has digits: \cite{euler17|48})
      const command = /\\[A-Za-z@:_-]*$/.exec(m.text.slice(0, m.pos));
      const before = command ? command[0] : (/[A-Za-z0-9@:_.-]*$/.exec(m.text.slice(0, m.pos)) || [''])[0];
      const after = (command ? /^[A-Za-z@:_-]*/ : /^[A-Za-z0-9@:_.-]*/).exec(m.text.slice(m.pos))[0];
      const word = { from: m.pos - before.length, to: m.pos + after.length };
      let from = -1;
      const out = [];
      for (const it of items.slice(0, 500)) {
        const label = typeof it.label === 'string' ? it.label : it.label && it.label.label;
        if (!label) continue;
        const range = it.range ? it.range.replacing || (it.range.start ? it.range : null) : null;
        let span = word;
        if (range) {
          if (range.start.line !== position.line || range.end.line !== position.line) continue;
          // inside the box, measured in the document itself (a Range sorts its ends, so a
          // start before the box would otherwise read as a distance into it)
          if (doc.offsetAt(range.start) < start || doc.offsetAt(range.end) > start + eol(m.text).length) continue;
          span = { from: boxOffset(range.start), to: boxOffset(range.end) };
          if (span.from > m.pos || span.to < m.pos || span.from < 0 || span.to > m.text.length) continue;
        }
        if (from < 0) from = span.from;
        // plain text goes in as it is; only a SnippetString has tab stops
        let plain = it.insertText == null || typeof it.insertText === 'string';
        let insert = it.insertText == null ? label : plain ? it.insertText : it.insertText.value;
        if (!plain) ({ body: insert, plain } = boxBody(insert));
        const detail = typeof it.label === 'object' && it.label.description ? it.label.description : it.detail || '';
        out.push({ name: it.filterText || label, label, detail: String(detail).split('\n')[0].slice(0, 60), body: insert, plain, kind: 'vscode', from: span.from, to: span.to });
      }
      if (from < 0) from = word.from;
      answer(from, out);
    } catch (e) {
      answer(0, []);
    }
  }

  async saveInPlace(session) {
    while (session.busy) await new Promise((r) => setTimeout(r, 30));
    const doc = vscode.workspace.textDocuments.find((d) => d.uri.toString() === session.uri.toString());
    if (doc && doc.isDirty) await doc.save();
  }

  /**
   * The block being edited in place, as a range of `project`'s assembled text,
   * for the webview's layout; or null. The render may be older than the box's
   * last writes, so the box's place now is carried back across the changes
   * made since that render was read.
   */
  inPlaceRange(project) {
    const session = this.inPlace;
    if (!session) return null;
    const file = project.files.indexOf(session.name);
    const source = file >= 0 ? project.texts[session.name] : null;
    if (source == null) return null;
    // Both ends of the box are carried back: its text then was what the
    // render shows, which may be shorter or longer than what it holds now
    // (a long paste while the render ran must not pull the next blocks in).
    const key = session.uri.toString();
    const log = (this.changeLog || []).filter((entry) => entry.uri === key && entry.seq > (project.changesSeq || 0));
    // The end keeps to the left of text deleted right after the box from
    // elsewhere (that text was the next block, not the box's); the box's own
    // deletions at its end were its text, so the end moves past them.
    const back = (raw, end) => {
      for (let k = log.length - 1; k >= 0; k--) {
        const changes = log[k].changes;
        for (let j = changes.length - 1; j >= 0; j--) {
          const c = changes[j];
          if (end && !log[k].own && c.text === 0 && raw === c.at) continue;
          if (raw >= c.at + c.text) raw += c.len - c.text;
          else if (raw > c.at) raw = c.at;
        }
      }
      return raw;
    };
    // a raw offset (\r\n is two) to one in the render's \n text
    const line = session.crlf ? lineIndex(source) : null;
    const plain = (raw) => {
      let n = raw;
      if (line) while (n > 0 && n + line(n) > raw) n--;
      return Math.min(n, source.length);
    };
    const len = (session.crlf ? session.text.replace(/\n/g, '\r\n') : session.text).length;
    const from = plain(back(session.at));
    const to = Math.max(from, plain(back(session.at + len, true)));
    const s = assembledOffset(project, file, from);
    const e = assembledOffset(project, file, to);
    return s >= 0 && e >= s ? { id: session.id, s, e } : null;
  }

  /** Put the cursor at `line` of source file number `file`, opening it if needed. */
  async reveal(file, line, col) {
    // The preview stays where it was clicked: moving the editor here must not
    // scroll it (back to the top, for a file that was just opened).
    this.holdPreview();
    let ed = this.editor(file);
    if (!ed) ed = await this.openFile(file, false);
    else ed = await vscode.window.showTextDocument(ed.document, ed.viewColumn);
    if (!ed) return;
    const pos = ed.document.validatePosition(new vscode.Position(Math.max(0, line), col || 0));
    ed.selection = new vscode.Selection(pos, pos);
    ed.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
    flashLine(ed, pos.line);
    this.holdPreview();
  }

  /** Show source file number `file` where the document's editor is (or beside the preview). */
  async openFile(file, preserveFocus) {
    const name = this.project ? this.project.files[file] : null;
    const uri = !name ? this.uri : this.uriOf(name);
    const doc = await vscode.workspace.openTextDocument(uri);
    const other = this.editor();
    const viewColumn = other ? other.viewColumn : this.panel.viewColumn === vscode.ViewColumn.One ? vscode.ViewColumn.Two : vscode.ViewColumn.One;
    const options = { viewColumn, preserveFocus };
    // Opened by scrolling: a preview tab, so a long document does not leave a tab per file.
    if (preserveFocus) options.preview = true;
    return vscode.window.showTextDocument(doc, options);
  }

  // --- keeping the preview and the editor in step ----------------------------

  /**
   * Forward sync: show line `line` of the file at `uri` in the middle of the
   * preview, marked. Waits for the preview to be ready if it has just opened.
   */
  showLine(uri, line) {
    this.pendingLine = { uri: uri.toString(), line };
    this.flushLine();
  }

  flushLine() {
    const p = this.pendingLine;
    if (!p || !this.ready || !this.project || this.renderedText == null) return;
    this.pendingLine = null;
    const file = this.fileIndex(vscode.Uri.parse(p.uri));
    if (file < 0) return;
    this.holdPreview(1000); // the editor's own scroll sync must not undo it
    this.post({ type: 'show-line', line: p.line, file });
  }

  /**
   * The source at `uri` was edited: the preview follows the editor again once
   * the new version is drawn (see followEditor), and does not scroll the editor
   * meanwhile, as the preview's text moving under it while it redraws is not
   * the reader scrolling it.
   */
  edited(uri, changes, version) {
    const session = this.inPlace;
    if (session && !session.writing && changes && changes.length && session.uri.toString() === uri.toString()) this.moveInPlace(session, changes);
    if (version !== undefined) (this.loggedVersion || (this.loggedVersion = new Map())).set(uri.toString(), version);
    // Each change, kept until a render includes it: the webview's block
    // offsets are from that render (see mapSpan).
    this.changeSeq = (this.changeSeq || 0) + 1;
    const own = !!(session && session.writing && session.uri.toString() === uri.toString());
    this.changeLog = (this.changeLog || []).concat([{ seq: this.changeSeq, uri: uri.toString(), own, changes: (changes || []).map((c) => ({ at: c.rangeOffset, len: c.rangeLength, text: c.text.length })) }]).slice(-5000);
    this.lastEdit = Date.now();
    this.editSeq = (this.editSeq || 0) + 1;
    this.editedUri = uri.toString();
    this.update(true);
  }

  /**
   * After a render that follows an edit, scroll the preview back to where the
   * edited editor is: the blocks above may have grown or shrunk, so the
   * preview's own position no longer shows the same source lines. `seq` is
   * the last edit the render includes: a render that started before a newer
   * edit leaves the follow to that edit's own render.
   */
  followEditor(seq) {
    const uri = this.editedUri;
    if (!uri || seq !== this.editSeq) return;
    this.editedUri = null;
    // typing in the preview's own edit box: the preview stays where it is
    if (this.inPlace) return;
    if (!this.syncEnabled() || Date.now() < (this.holdUntil || 0)) return;
    // the reader is scrolling the preview: that leads, not the editor
    if (Date.now() - (this.lastUserScroll || 0) < 1000) return;
    const ed = [vscode.window.activeTextEditor].concat(vscode.window.visibleTextEditors)
      .find((e) => e && e.document.uri.toString() === uri);
    const file = ed ? this.fileIndex(ed.document.uri) : -1;
    if (file < 0 || !ed.visibleRanges.length) return;
    this.lastEditorScroll = Date.now();
    this.post({ type: 'scroll-to', line: ed.visibleRanges[0].start.line, file });
  }

  /**
   * Light up, in the preview, the blocks that the text selected in `ed` comes
   * from; nothing when no text is selected or `ed` is not one of the
   * document's files. Sent only when that changes.
   */
  showSelection(ed) {
    const file = ed ? this.fileIndex(ed.document.uri) : -1;
    const ranges = file < 0 || !ed.selections ? [] : ed.selections.filter((sel) => !sel.isEmpty).map((sel) => ({
      file,
      from: sel.start.line,
      // a selection of whole lines ends at the start of the next one
      to: sel.end.character === 0 && sel.end.line > sel.start.line ? sel.end.line - 1 : sel.end.line,
    }));
    const key = JSON.stringify(ranges);
    if (key === this.selectionKey) return;
    this.selectionKey = key;
    this.post({ type: 'selection', ranges });
  }

  /** Keep the editor from scrolling the preview for a moment. */
  holdPreview(ms = 400) {
    this.holdUntil = Math.max(this.holdUntil || 0, Date.now() + ms);
  }

  syncEnabled() {
    return vscode.workspace.getConfiguration('texglass').get('scrollSync', true);
  }

  syncFromEditor(ed) {
    if (!this.syncEnabled() || Date.now() - this.lastPreviewScroll < 300 || Date.now() < (this.holdUntil || 0)) return;
    const file = this.fileIndex(ed.document.uri);
    if (file < 0 || !ed.visibleRanges.length) return;
    this.lastEditorScroll = Date.now();
    this.post({ type: 'scroll-to', line: ed.visibleRanges[0].start.line, file });
  }

  /**
   * The preview was scrolled to line `line` of file number `file`; `user` when
   * the reader did it (wheel, keys, touch, scroll bar) rather than a redraw.
   */
  async syncFromPreview(line, file, user) {
    if (!this.syncEnabled()) return;
    if (user) this.lastUserScroll = Date.now();
    // Not scrolled by the reader: a scroll that follows the editor's own, or
    // the preview's text moving as it redraws while you type (the editor leads then).
    else if (Date.now() - this.lastEditorScroll < 300 || Date.now() - (this.lastEdit || 0) < 1000) return;
    this.lastPreviewScroll = Date.now();
    this.pendingScroll = { line, file };
    if (this.opening) return; // the file being opened takes the latest line once it shows
    let ed = this.editor(file);
    if (!ed && this.editor()) {
      // The preview has scrolled into a file pulled in with \input: show it in
      // place of the one the editor had, keeping the focus on the preview.
      this.opening = true;
      this.holdPreview(800);
      try {
        ed = await this.openFile(file, true);
      } catch (err) {
        ed = null;
      } finally {
        this.opening = false;
      }
      this.holdPreview();
      if (!ed || this.disposed) return;
      ({ line, file } = this.pendingScroll);
      if (this.fileIndex(ed.document.uri) !== file) return this.syncFromPreview(line, file);
    }
    if (!ed) return;
    this.lastPreviewScroll = Date.now();
    const l = Math.max(0, Math.min(Math.floor(line), ed.document.lineCount - 1));
    ed.revealRange(new vscode.Range(l, 0, l, 0), vscode.TextEditorRevealType.AtTop);
  }

  /**
   * Draw pieces with the reader's LaTeX (shared/texfallback-node.js). The PDFs
   * go once each, as base64; each result names its PDF by number.
   */
  async drawWithTex(pieces) {
    const tex = localTexCompiler(this.context);
    if (!tex || !this.project || this.uri.scheme !== 'file' || !Array.isArray(pieces)) return { results: pieces.map(() => null), pdfs: [] };
    const clean = pieces.slice(0, 200).map((p) => ({ tex: String((p && p.tex) || ''), display: !!(p && p.display), kind: p && p.kind === 'picture' ? 'picture' : 'math' }));
    const info = await tex.available(TeXglassTexFallback.preamble(this.project.text) || '');
    if (info && info.missing && !localTexWarned) {
      localTexWarned = true;
      vscode.window.showInformationMessage(
        `TeXglass can draw what it can't render with your ${info.engine}, but your TeX has no ${info.missing}. Install the "preview" package (in TeX Live: tlmgr install preview; on Debian/Ubuntu: texlive-latex-extra).`
      );
    }
    const results = await tex.draw({ source: this.project.text, dir: path.dirname(this.uri.fsPath), pieces: clean });
    const pdfs = [];
    const index = new Map();
    const out = results.map((r) => {
      if (!r) return null;
      if (!index.has(r.pdf)) {
        index.set(r.pdf, pdfs.length);
        pdfs.push(r.pdf.toString('base64'));
      }
      return { pdf: index.get(r.pdf), page: r.page, depth: r.depth, fontSize: r.fontSize };
    });
    return { results: out, pdfs };
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    clearTimeout(this.timer);
    this.disposables.forEach((d) => d.dispose());
    if (this.notesWatcher) this.notesWatcher.dispose();
    if (this.onDispose) this.onDispose();
  }
}

// --- export to HTML ----------------------------------------------------------------

/** A file inside the extension, as bytes: through the file system, or fetched in the browser. */
async function readExtensionFile(context, ...parts) {
  const uri = vscode.Uri.joinPath(context.extensionUri, ...parts);
  try {
    return await vscode.workspace.fs.readFile(uri);
  } catch (e) {
    if (typeof fetch !== 'function') throw e;
    const res = await fetch(uri.toString(true));
    if (!res.ok) throw new Error(`${res.status} ${uri}`);
    return new Uint8Array(await res.arrayBuffer());
  }
}

function base64(bytes) {
  if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64');
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Where a figure is, seen from the folder the page is written to: a relative path when it can be. */
function figureUrlFrom(outDir, file) {
  if (file.scheme === outDir.scheme && file.authority === outDir.authority) {
    const rel = path.posix.relative(outDir.path, file.path);
    if (!/^[a-z]:/i.test(rel)) return rel.split('/').map(encodeURIComponent).join('/');
  }
  return file.scheme === 'file' ? file.toString() : null;
}

/**
 * Write the document `uri` belongs to as one standalone HTML page, with the
 * math rendered and the theorems numbered as in the preview. Asks where to
 * save it, next to the .tex file by default, unless `out` says.
 *
 * With `print`, the page goes to a temporary folder instead and opens in the
 * browser, which shows its print dialog at once: the stylesheet's print rules
 * lay it out like a paper, and "Save as PDF" there makes the PDF. (VS Code's
 * own webviews cannot print.)
 */
/**
 * With the handwritten notes look on, what an exported or printed page needs
 * to keep it: the <html> attributes, notes.css with its fonts inside it, and
 * the ink filters (not for printing). Null with the standard look, or if the fonts cannot be read.
 */
async function notesForExport(context, print) {
  const look = previewLook();
  if (look.look !== 'notes') return null;
  try {
    const decode = (b) => new TextDecoder().decode(b);
    let css = decode(await readExtensionFile(context, 'media', 'notes.css'));
    const fonts = new Map();
    for (const [, name] of css.matchAll(/url\(fonts\/([\w-]+\.woff2)\)/g)) fonts.set(name, null);
    await Promise.all(Array.from(fonts.keys(), async (n) => fonts.set(n, base64(await readExtensionFile(context, 'media', 'fonts', n)))));
    css = css.replace(/url\(fonts\/([\w-]+\.woff2)\)/g, (_, n) => `url(data:font/woff2;base64,${fonts.get(n)})`);
    // the reader's own handwriting goes along inside the page too
    const mine = look.hand === 'mine' ? await myHandFont(context) : null;
    if (mine) css += '\n' + mine.css;
    return {
      rootAttrs: { 'data-look': 'notes', 'data-paper': look.paper, 'data-hand': look.hand, 'data-hand-math': look.handMath, 'data-ink': look.ink, 'data-ink-texture': look.inkTexture, ...(mine && mine.has ? { 'data-hand-has': mine.has } : {}) },
      extraCss: css,
      // Printed ink is always flat (see notes.css), so a page made to print needs no filters.
      bodyStart: look.inkTexture === 'on' && !print ? INK_FILTERS : '',
    };
  } catch (e) {
    return null;
  }
}

async function exportHtml(context, converter, uri, out, print, view) {
  const project = await assembleDocument(uri, new Map());
  if (!project || project.error) {
    vscode.window.showErrorMessage(project ? project.error : `Could not read ${uri}.`);
    return null;
  }
  const name = path.posix.basename(uri.path);
  const suggested = uri.scheme === 'untitled' ? undefined : vscode.Uri.joinPath(uri, '..', TeXglassExport.fileName(name));
  if (print && !out) {
    const dir = path.join(os.tmpdir(), 'texglass-print');
    fs.mkdirSync(dir, { recursive: true });
    out = vscode.Uri.file(path.join(dir, TeXglassExport.fileName(name)));
  }
  if (!out) out = await vscode.window.showSaveDialog({
    defaultUri: suggested,
    filters: { HTML: ['html', 'htm'] },
    saveLabel: 'Export',
    title: 'Export to HTML',
  });
  if (!out) return null;
  return vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: print ? 'TeXglass: preparing to print…' : 'TeXglass: exporting to HTML…' }, async () => {
    const text = project.text;
    const outDir = vscode.Uri.joinPath(out, '..');
    let job;
    if (isVirtual(uri)) {
      const figures = await findFigureFiles(uri, text, new Map());
      for (const n of Object.keys(figures)) figures[n] = figures[n] ? figureUrlFrom(outDir, figures[n]) : null;
      job = { text, figures, plain: true };
    } else if (uri.scheme === 'file') {
      const dir = path.dirname(uri.fsPath);
      const base = figureUrlFrom(outDir, vscode.Uri.file(dir)) || vscode.Uri.file(dir).toString();
      job = { text, dir, base: base === '' ? '.' : base, plain: true };
    } else {
      job = { text, figures: {}, plain: true };
    }
    const m = await converter.render(job);
    if (m.error) {
      vscode.window.showErrorMessage('TeXglass could not convert the document: ' + m.error.split('\n')[0]);
      return null;
    }
    const decode = (b) => new TextDecoder().decode(b);
    const css = decode(await readExtensionFile(context, 'shared', 'styles.css'));
    let katexCss = null;
    if (vscode.workspace.getConfiguration('texglass').get('exportEmbedFonts', true)) {
      try {
        katexCss = await TeXglassExport.embedKatexFonts(
          decode(await readExtensionFile(context, 'node_modules', 'katex', 'dist', 'katex.min.css')),
          async (font) => base64(await readExtensionFile(context, 'node_modules', 'katex', 'dist', 'fonts', font))
        );
      } catch (e) {
        katexCss = null; // link KaTeX's stylesheet instead
      }
    }
    let diagramsJs = '';
    if (/class="tg-diagram/.test(m.result.html)) {
      try { diagramsJs = decode(await readExtensionFile(context, 'shared', 'diagrams.js')); } catch (e) { /* arrows are then missing */ }
    }
    const notes = await notesForExport(context, !!print);
    const html = TeXglassExport.page({
      body: m.result.html, title: m.result.title || name, css, katexCss, diagramsJs, print: !!print,
      view: print && view ? view : undefined,
      ...(notes || {}),
      // Paper prints light; on screen an exported page follows the reader's system.
      theme: notes && print ? 'light' : undefined,
    });
    await vscode.workspace.fs.writeFile(out, new TextEncoder().encode(html));
    if (print) {
      if (!(await vscode.env.openExternal(out))) vscode.window.showErrorMessage(`TeXglass could not open ${out.fsPath} in a browser.`);
      return out;
    }
    const actions = out.scheme === 'file' && !WEB ? ['Open in Browser'] : [];
    vscode.window.showInformationMessage(`Exported ${path.posix.basename(out.path)}`, ...actions).then((pick) => {
      if (pick === 'Open in Browser') vscode.env.openExternal(out);
    });
    return out;
  });
}

/**
 * Print the handout of Read pinned items (src/pick.js handout, made in the
 * preview with its figures inside and its diagrams drawn): a page in the
 * browser that prints itself, as Print does for the whole document.
 */
async function printHandout(context, uri, body, title) {
  try {
    const name = path.posix.basename(uri.path).replace(/\.[^.]+$/, '') || 'document';
    const dir = path.join(os.tmpdir(), 'texglass-print');
    fs.mkdirSync(dir, { recursive: true });
    const out = vscode.Uri.file(path.join(dir, name + '-handout.html'));
    const decode = (b) => new TextDecoder().decode(b);
    const css = decode(await readExtensionFile(context, 'shared', 'styles.css'));
    let katexCss = null;
    try {
      katexCss = await TeXglassExport.embedKatexFonts(
        decode(await readExtensionFile(context, 'node_modules', 'katex', 'dist', 'katex.min.css')),
        async (font) => base64(await readExtensionFile(context, 'node_modules', 'katex', 'dist', 'fonts', font))
      );
    } catch (e) {
      katexCss = null;
    }
    const notes = await notesForExport(context, true);
    const html = TeXglassExport.page({
      body, title: (title || name) + ' (handout)', css, katexCss, print: true,
      ...(notes || {}),
      theme: notes ? 'light' : undefined,
    });
    await vscode.workspace.fs.writeFile(out, new TextEncoder().encode(html));
    if (!(await vscode.env.openExternal(out))) vscode.window.showErrorMessage(`TeXglass could not open ${out.fsPath} in a browser.`);
  } catch (e) {
    vscode.window.showErrorMessage('TeXglass could not print the handout: ' + (e.message || e));
  }
}

/**
 * Save the handout of Read pinned items as an EPUB e-book: what the view shows,
 * in the reading order with the notes, and the definitions and notation used.
 */
async function exportHandoutEpub(context, uri, body, title) {
  const name = path.posix.basename(uri.path).replace(/\.[^.]+$/, '') || 'document';
  const out = await vscode.window.showSaveDialog({
    defaultUri: uri.scheme === 'untitled' ? undefined : vscode.Uri.joinPath(uri, '..', name + '-handout.epub'),
    filters: { EPUB: ['epub'] },
    saveLabel: 'Export',
    title: 'Export the handout to EPUB',
  });
  if (!out) return null;
  try {
    const decode = (b) => new TextDecoder().decode(b);
    const katexDir = ['node_modules', 'katex', 'dist'];
    const { bytes, warnings } = await TeXglassEpub.build({
      body,
      title: (title || name) + ' (handout)',
      toc: [],
      katexCss: decode(await readExtensionFile(context, ...katexDir, 'katex.min.css')),
      readFont: (font) => readExtensionFile(context, ...katexDir, 'fonts', font),
      readImage: async () => null, // figures come inside, as data: URLs
      diagramsDrawn: true,
    });
    await vscode.workspace.fs.writeFile(out, bytes);
    const left = warnings.filter((w) => w.startsWith('Left out a figure')).length;
    vscode.window.showInformationMessage(`Exported ${path.posix.basename(out.path)}.${left ? ` ${left} figure${left === 1 ? ' was' : 's were'} left out.` : ''}`);
    return out;
  } catch (e) {
    vscode.window.showErrorMessage('TeXglass could not export the handout: ' + (e.message || e));
    return null;
  }
}

/**
 * Export the document as an EPUB e-book (src/epub.js). With the document open
 * in the preview, the preview draws its diagrams and its PDF and EPS figures
 * first, so the book shows them in any e-reader; otherwise the book draws
 * the diagrams with a script (Apple Books, Thorium, Calibre run it) and
 * leaves PDF and EPS figures out. preview is the open preview, if any.
 */
async function exportEpub(context, converter, uri, out, preview) {
  const project = await assembleDocument(uri, new Map());
  if (!project || project.error) {
    vscode.window.showErrorMessage(project ? project.error : `Could not read ${uri}.`);
    return null;
  }
  const name = path.posix.basename(uri.path);
  if (!out) out = await vscode.window.showSaveDialog({
    defaultUri: uri.scheme === 'untitled' ? undefined : vscode.Uri.joinPath(uri, '..', TeXglassEpub.fileName(name)),
    filters: { EPUB: ['epub'] },
    saveLabel: 'Export',
    title: 'Export to EPUB',
  });
  if (!out) return null;
  return vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'TeXglass: exporting to EPUB…' }, async () => {
    const text = project.text;
    const pv = preview && preview.ready && !preview.disposed && preview.uri.toString() === uri.toString() ? preview : null;
    let figures = {};
    try { figures = uri.scheme === 'untitled' ? {} : await findFigureFiles(uri, text, new Map()); } catch (e) { figures = {}; }
    // Figures by a name the book's builder asks for again: a webview URL for
    // the preview to fetch, or the file's own URI to read here.
    const byUrl = new Map();
    const names = {};
    for (const [n, f] of Object.entries(figures)) {
      if (!f) { names[n] = null; continue; }
      const url = pv ? pv.panel.webview.asWebviewUri(f).toString() : f.toString();
      byUrl.set(url, f);
      names[n] = url;
    }
    const m = await converter.render({ text, figures: names, plain: true });
    if (m.error) {
      vscode.window.showErrorMessage('TeXglass could not convert the document: ' + m.error.split('\n')[0]);
      return null;
    }
    let body = m.result.html;
    let drawn = false;
    if (pv) {
      const ready = await pv.prepareEpub(body);
      if (ready != null) { body = ready; drawn = true; }
    }
    const decode = (b) => new TextDecoder().decode(b);
    const katexDir = ['node_modules', 'katex', 'dist'];
    let diagramsJs = '';
    if (!drawn && /class="tg-diagram/.test(body)) {
      try { diagramsJs = decode(await readExtensionFile(context, 'shared', 'diagrams.js')); } catch (e) { /* arrows are then missing */ }
    }
    const { bytes, warnings } = await TeXglassEpub.build({
      body,
      title: m.result.title || name,
      toc: m.result.toc,
      katexCss: decode(await readExtensionFile(context, ...katexDir, 'katex.min.css')),
      readFont: (font) => readExtensionFile(context, ...katexDir, 'fonts', font),
      readImage: async (src) => {
        const f = byUrl.get(src);
        return f ? { data: await vscode.workspace.fs.readFile(f) } : null;
      },
      diagramsDrawn: drawn,
      diagramsJs,
    });
    await vscode.workspace.fs.writeFile(out, bytes);
    const left = warnings.filter((w) => w.startsWith('Left out a figure')).length;
    const note = left ? ` ${left} figure${left === 1 ? ' was' : 's were'} left out${pv ? '' : ' (open the preview first to include PDF and EPS figures)'}.` : '';
    vscode.window.showInformationMessage(`Exported ${path.posix.basename(out.path)}.${note}`);
    return out;
  });
}

// --- activation -------------------------------------------------------------------

/**
 * Until version 0.3.0 the extension was called TeXdown and its settings were
 * texdown.scrollSync and texdown.previewTheme. Copy any the user had set to
 * the texglass.* names, once for the user settings and once per workspace, so
 * that clearing a new setting later does not bring the old value back. The old
 * entries stay in settings.json: VS Code refuses to write keys that no
 * installed extension declares.
 */
const OLD_SETTINGS = ['scrollSync', 'previewTheme'];

async function migrateOldSettings(context) {
  const oldConfig = vscode.workspace.getConfiguration('texdown');
  const config = vscode.workspace.getConfiguration('texglass');
  const levels = [
    { memento: context.globalState, target: vscode.ConfigurationTarget.Global, value: 'globalValue' },
  ];
  if (vscode.workspace.workspaceFolders) {
    levels.push({ memento: context.workspaceState, target: vscode.ConfigurationTarget.Workspace, value: 'workspaceValue' });
  }
  for (const level of levels) {
    if (level.memento.get('texglass.settingsMigrated')) continue;
    for (const key of OLD_SETTINGS) {
      const was = oldConfig.inspect(key);
      const now = config.inspect(key);
      if (was && was[level.value] !== undefined && (!now || now[level.value] === undefined)) {
        try {
          await config.update(key, was[level.value], level.target);
        } catch (e) { /* settings not writable here: keep the default */ }
      }
    }
    await level.memento.update('texglass.settingsMigrated', true);
  }
}

function activate(context) {
  migrateOldSettings(context).catch(() => {});
  // Each paper's notes travel with VS Code's Settings Sync, when the reader has it on.
  settingsSyncNotes(context);
  const converter = new Converter(context.extensionPath);
  context.subscriptions.push(converter);
  let preview = null;
  myHandPreview = () => preview;

  const attach = (p) => {
    preview = p;
    updateSyncItem(context);
    p.onDispose = () => {
      if (preview === p) preview = null;
      updateSyncItem(context);
    };
  };
  syncItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 90);
  syncItem.name = 'TeXglass notes sync';
  syncItem.command = 'texglass.notesSyncStatus';
  syncHasPreview = () => !!preview;
  const syncTick = setInterval(() => updateSyncItem(context), 60000); // keep "last synced" fresh
  context.subscriptions.push(syncItem, { dispose: () => clearInterval(syncTick) });

  async function open(uri, column) {
    if (!uri) {
      const ed = vscode.window.activeTextEditor;
      if (!ed || !isTex(ed.document)) {
        vscode.window.showInformationMessage('Open a .tex file to preview it with TeXglass.');
        return;
      }
      uri = ed.document.uri;
    }
    // Previewing a chapter shows the whole document it belongs to.
    try {
      const doc = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString());
      const text = doc ? doc.getText() : isVirtual(uri) ? await readText(uri) : uri.scheme === 'file' ? readSource(uri.fsPath) : null;
      uri = await rootOf(uri, text || '');
    } catch (e) {
      /* keep the file itself */
    }
    if (preview) {
      preview.setDocument(uri);
      preview.panel.reveal(column, true);
      return;
    }
    const panel = vscode.window.createWebviewPanel(VIEW_TYPE, 'Preview', { viewColumn: column, preserveFocus: true }, {
      enableScripts: true,
      retainContextWhenHidden: true,
    });
    attach(new Preview(context, converter, panel, uri));
  }

  // Forward sync: the preview jumps to where the cursor is. It opens the
  // preview first if needed; in a file pulled in with \input it shows the
  // whole document, at that file's line.
  async function showCursor() {
    const ed = vscode.window.activeTextEditor;
    if (!ed || !isTex(ed.document)) {
      vscode.window.showInformationMessage('Put the cursor in a .tex file to show that spot in the TeXglass preview.');
      return;
    }
    const { uri } = ed.document;
    const line = ed.selection.active.line;
    if (preview && preview.hasFile(uri)) preview.panel.reveal(preview.panel.viewColumn, true);
    else await open(uri, preview ? preview.panel.viewColumn || vscode.ViewColumn.Beside : vscode.ViewColumn.Beside);
    if (preview) preview.showLine(uri, line);
  }

  function setScrollSync(on) {
    const config = vscode.workspace.getConfiguration('texglass');
    // Change it where it is set now: the workspace if it overrides it there, else for the user.
    const info = config.inspect('scrollSync');
    const target = info && info.workspaceValue !== undefined ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
    return config.update('scrollSync', on, target).then(() => {
      vscode.window.setStatusBarMessage(on ? 'TeXglass: the preview scrolls with the editor' : 'TeXglass: the preview scrolls on its own', 2500);
      // Line the preview up again straight away.
      const ed = preview && preview.editor();
      if (on && ed) preview.syncFromEditor(ed);
    });
  }

  context.subscriptions.push(
    // From the keyboard (Ctrl+K V) or the Command Palette there is no file
    // argument: open the preview beside a .tex editor and bring the cursor's
    // spot into view, as Jump Preview to Cursor does. The title-bar button
    // and the Explorer menu pass the file and just open it.
    vscode.commands.registerCommand('texglass.openPreviewToSide', (uri) => {
      if (uri instanceof vscode.Uri) return open(uri, vscode.ViewColumn.Beside);
      const ed = vscode.window.activeTextEditor;
      if (ed && isTex(ed.document)) return showCursor();
      return open(null, vscode.ViewColumn.Beside);
    }),
    vscode.commands.registerCommand('texglass.openPreview', (uri) => open(uri instanceof vscode.Uri ? uri : null, vscode.ViewColumn.Active)),
    vscode.commands.registerCommand('texglass.showCursor', showCursor),
    // The button in the preview's title bar turns scrolling in step on or off.
    vscode.commands.registerCommand('texglass.enableScrollSync', () => setScrollSync(true)),
    vscode.commands.registerCommand('texglass.disableScrollSync', () => setScrollSync(false)),
    // The Contents and Hide/Show proofs buttons in the preview's title bar.
    vscode.commands.registerCommand('texglass.find', () => preview && preview.post({ type: 'find', mode: 'find' })),
    vscode.commands.registerCommand('texglass.selectResults', () => {
      if (preview) preview.post({ type: 'pick' });
      else vscode.window.showInformationMessage('Open a TeXglass preview first (Ctrl+K V in a .tex file).');
    }),
    vscode.commands.registerCommand('texglass.compareWithHead', async () => {
      if (!preview) return vscode.window.showInformationMessage('Open the TeXglass preview first.');
      const uri = preview.uri;
      if (WEB || uri.scheme !== 'file') return vscode.window.showInformationMessage('Comparing with the last commit needs a file on this computer in a git repository.');
      const read = (p) => {
        const t = readAtHead(p);
        return t == null ? null : t.replace(/\r\n?/g, '\n');
      };
      const older = assemble(uri.fsPath, read);
      if (!older) return vscode.window.showWarningMessage(`${path.basename(uri.fsPath)} is not in the last commit (git HEAD) of a repository.`);
      await preview.startCompare(older, { old: 'last commit', new: 'now' });
    }),
    vscode.commands.registerCommand('texglass.compareWithFile', async () => {
      if (!preview) return vscode.window.showInformationMessage('Open the TeXglass preview first.');
      const target = preview;
      const version = target.documentVersion;
      const picked = await vscode.window.showOpenDialog({
        canSelectMany: false,
        openLabel: 'Compare',
        title: 'Compare the preview with an earlier version of the document',
        filters: { LaTeX: ['tex', 'ltx', 'latex'] },
        defaultUri: preview.uri.scheme === 'file' ? vscode.Uri.file(path.dirname(preview.uri.fsPath)) : undefined,
      });
      if (!picked?.length || !target.isCurrentDocument(version)) return;
      const other = picked[0];
      let older;
      if (other.scheme === 'file' && !WEB) older = assemble(other.fsPath, readSource);
      else {
        const text = await readText(other);
        older = text == null ? null : { text: text.replace(/\r\n?/g, '\n') };
      }
      if (!target.isCurrentDocument(version)) return;
      if (!older) return vscode.window.showWarningMessage(`TeXglass could not read ${other.path}.`);
      await target.startCompare(older, { old: path.posix.basename(other.path), new: path.posix.basename(target.uri.path) });
    }),
    vscode.commands.registerCommand('texglass.stopCompare', () => preview && preview.stopCompare()),
    vscode.commands.registerCommand('texglass.goTo', () => preview && preview.post({ type: 'find', mode: 'goto' })),
    // Back to where the preview was before a jump, and forward again (Alt+Left / Alt+Right).
    vscode.commands.registerCommand('texglass.back', () => preview && preview.post({ type: 'history', dir: -1 })),
    vscode.commands.registerCommand('texglass.forward', () => preview && preview.post({ type: 'history', dir: 1 })),
    vscode.commands.registerCommand('texglass.findNext', () => preview && preview.post({ type: 'find-step', dir: 1 })),
    vscode.commands.registerCommand('texglass.findPrevious', () => preview && preview.post({ type: 'find-step', dir: -1 })),
    vscode.commands.registerCommand('texglass.showNotation', () => preview && preview.post({ type: 'insight', tab: 'notation' })),
    vscode.commands.registerCommand('texglass.showDependencies', () => preview && preview.post({ type: 'insight', tab: 'deps' })),
    vscode.commands.registerCommand('texglass.showLargerMap', () => preview && preview.post({ type: 'larger-map' })),
    // The preview's Settings panel: switch reading aids on or off (texglass.* settings).
    // The first-run tour in the preview (shared/coach.js), again.
    vscode.commands.registerCommand('texglass.showTour', () => {
      if (preview) preview.post({ type: 'coach' });
      else vscode.window.showInformationMessage('Open a TeXglass preview first (TeXglass: Open Preview to the Side), then run Show Me Around.');
    }),
    vscode.commands.registerCommand('texglass.showSettings', () => {
      if (preview) preview.post({ type: 'show-settings' });
      else vscode.commands.executeCommand('workbench.action.openSettings', '@ext:klepo1.texglass');
    }),
    // A quiet link at the end of the preview's … menu: TeXglass's Buy Me a Coffee page.
    vscode.commands.registerCommand('texglass.support', () =>
      vscode.env.openExternal(vscode.Uri.parse('https://buymeacoffee.com/texglass'))),
    vscode.commands.registerCommand('texglass.toggleContents', () => preview && preview.post({ type: 'toggle-toc' })),
    // Zoom the document in the preview (Ctrl/Cmd +, - and 0 while it has focus).
    vscode.commands.registerCommand('texglass.zoomIn', () => preview && preview.post({ type: 'zoom-step', dir: 1 })),
    vscode.commands.registerCommand('texglass.zoomOut', () => preview && preview.post({ type: 'zoom-step', dir: -1 })),
    vscode.commands.registerCommand('texglass.resetZoom', () => preview && preview.post({ type: 'zoom-step', dir: 0 })),
    vscode.commands.registerCommand('texglass.toggleContentsPosition', () =>
      setConfig('contentsPosition', contentsPosition() === 'right' ? 'left' : 'right')),
    vscode.commands.registerCommand('texglass.hideProofs', () => preview && preview.post({ type: 'fold-proofs', fold: true })),
    vscode.commands.registerCommand('texglass.showProofs', () => preview && preview.post({ type: 'fold-proofs', fold: false })),
    vscode.commands.registerCommand('texglass.toggleHandwriting', () =>
      setConfig('previewStyle', previewLook().look === 'notes' ? 'standard' : 'handwritten')),
    vscode.commands.registerCommand('texglass.toggleStudyTools', () => setConfig('studyTools', !studyTools())),
    // The … menu's settings submenus (settings-menu.js): one command per choice or switch.
    ...SettingsMenu.register(vscode, setConfig, (key) => vscode.workspace.getConfiguration('texglass').get(key)),
    vscode.commands.registerCommand('texglass.openAllSettings', () =>
      vscode.commands.executeCommand('workbench.action.openSettings', '@ext:' + context.extension.id)),
    // Jump between the notes in the margin (N and Shift+N while the preview has focus).
    vscode.commands.registerCommand('texglass.nextMarginNote', () => preview && preview.post({ type: 'margin-jump', dir: 1 })),
    vscode.commands.registerCommand('texglass.previousMarginNote', () => preview && preview.post({ type: 'margin-jump', dir: -1 })),
    // The reader's notes: to a file and back, and synced through an unlisted gist.
    vscode.commands.registerCommand('texglass.exportNotes', async () => {
      if (!preview) return vscode.window.showInformationMessage('Open a TeXglass preview first (Ctrl+K V in a .tex file).');
      const target = preview;
      const state = target.noteSession();
      const key = await target.paperKey(state);
      const rec = state.record || NotesSync.empty(key);
      if (NotesSync.isEmpty(rec)) return vscode.window.showInformationMessage('This paper has no highlights, notes or reading progress yet.');
      const base = path.posix.basename(state.uri.path).replace(/\.(tex|ltx|latex)$/i, '');
      const home = os && os.homedir ? os.homedir() : null;
      const dir = home && fs && fs.existsSync(path.join(home, 'Downloads')) ? vscode.Uri.file(path.join(home, 'Downloads')) : vscode.Uri.joinPath(state.uri, '..');
      const to = await vscode.window.showSaveDialog({
        defaultUri: vscode.Uri.joinPath(dir, `${base}-notes.texglass.json`),
        filters: { 'TeXglass notes': ['json'] },
        saveLabel: 'Export notes',
      });
      if (!to) return;
      await vscode.workspace.fs.writeFile(to, new TextEncoder().encode(NotesSync.toFile(Object.assign({}, rec, { paper: key }))));
      vscode.window.showInformationMessage(`Exported ${rec.notes.length} note${rec.notes.length === 1 ? '' : 's'} to ${path.posix.basename(to.path)}.`);
    }),
    vscode.commands.registerCommand('texglass.importNotes', async () => {
      if (!preview) return vscode.window.showInformationMessage('Open a TeXglass preview first (Ctrl+K V in a .tex file).');
      const target = preview;
      const state = target.noteSession();
      const picked = await vscode.window.showOpenDialog({ canSelectMany: false, filters: { 'TeXglass notes': ['json'] }, openLabel: 'Import notes' });
      if (!picked || !picked[0]) return;
      const key = await target.paperKey(state);
      let papers;
      try {
        papers = NotesSync.parseFile(new TextDecoder().decode(await vscode.workspace.fs.readFile(picked[0])), key);
      } catch (e) {
        return vscode.window.showWarningMessage('That file is not a TeXglass notes file.');
      }
      const keys = Object.keys(papers);
      // One paper's file goes on this paper; a file of many papers (the gist's) fills in each.
      if (keys.length > 1) {
        for (const k of keys) {
          if (k === key) continue;
          const had = notesStore(context)[k];
          await keepNotes(context, k, NotesSync.merge(had ? Object.assign({ paper: k }, had) : NotesSync.empty(k), Object.assign({}, papers[k], { paper: k })));
        }
      }
      const mine = keys.length === 1 ? papers[keys[0]] : papers[key];
      const added = mine ? await target.takeNotes(mine, state) : 0;
      target.syncGist(false, state);
      vscode.window.showInformationMessage(keys.length > 1
        ? `Imported notes for ${keys.length} papers, ${added} new in this one.`
        : `Imported ${added} new note${added === 1 ? '' : 's'}.`);
    }),
    // Clear the reader's notes (also from the preview's Settings panel).
    vscode.commands.registerCommand('texglass.clearPaperNotes', async () => {
      if (!preview) return vscode.window.showInformationMessage('Open a TeXglass preview first (Ctrl+K V in a .tex file).');
      const target = preview;
      const state = target.noteSession();
      const summary = await notesSummary(context, target);
      const yes = await vscode.window.showWarningMessage('Clear your highlights, notes, pins and reading progress in this paper?', {
        modal: true,
        detail: summary + ' This also clears them on your other devices that sync, and cannot be undone. Export them first to keep a copy. (The Settings panel in the preview lets you clear only some of them.)',
      }, 'Clear This Paper');
      if (yes !== 'Clear This Paper') return;
      try {
        vscode.window.showInformationMessage('TeXglass: ' + await target.clearNotes(null, state));
      } catch (e) {
        vscode.window.showWarningMessage(`TeXglass could not clear the notes: ${e.message || e}`);
      }
    }),
    vscode.commands.registerCommand('texglass.clearAllNotes', async () => {
      const summary = await notesSummary(context, null);
      const yes = await vscode.window.showWarningMessage('Clear all your TeXglass highlights, notes, pins and reading progress, in every paper?', {
        modal: true,
        detail: summary + ' This also clears them on your other devices that sync, and cannot be undone.',
      }, 'Clear Everything');
      if (yes !== 'Clear Everything') return;
      try {
        vscode.window.showInformationMessage('TeXglass: ' + await clearAllNotes(context, null, preview));
      } catch (e) {
        vscode.window.showWarningMessage(`TeXglass cleared nothing: ${e.message || e}`);
      }
    }),
    // The handwritten look in the reader's own handwriting: from the notes gist or a font file.
    vscode.commands.registerCommand('texglass.useHandwritingFont', () => chooseMyHand(context)),
    vscode.commands.registerCommand('texglass.syncNotes', async (quiet) => {
      const g = await notesGist(context, true);
      if (!g) return;
      const was = context.globalState.get('texglass.gistSync', false);
      await context.globalState.update('texglass.gistSync', true);
      settingsSyncNotes(context);
      try {
        const local = {};
        for (const [k, r] of Object.entries(notesStore(context))) local[k] = Object.assign({ paper: k }, r);
        const merged = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'TeXglass: syncing notes with GitHub…' }, () => g.sync(null, local));
        await gistDone(context, g);
        for (const [k, r] of Object.entries(merged)) await keepNotes(context, k, r);
        if (preview) await preview.syncGist(true);
        await recordSync(context, '');
        if (myHandWanted()) refreshMyHand(context, true);
        const n = Object.keys(merged).length;
        if (quiet !== true) vscode.window.showInformationMessage(was
          ? `TeXglass notes synced (${n} paper${n === 1 ? '' : 's'}). They already sync automatically, so you don't need this command.`
          : `TeXglass notes now sync automatically with an unlisted GitHub Gist (${n} paper${n === 1 ? '' : 's'}). Anyone with the link can read unencrypted data. Use TeXglass: Encrypt Synced Notes to protect future sync.`);
      } catch (e) {
        await recordSync(context, String(e.message || e));
        await lockedState(context, e);
        if (e.locked) {
          lockedAsked = false;
          offerUnlock(e);
        } else vscode.window.showWarningMessage(`TeXglass could not sync the notes: ${e.message || e}`);
      }
    }),
    // Encrypt the synced notes, enter the passphrase on this machine, start again, or turn it off.
    vscode.commands.registerCommand('texglass.notesEncryption', async (want) => {
      await notesEncryption(context, typeof want === 'string' ? want : null);
    }),
    // The status bar item: sync now (rarely needed) or stop.
    vscode.commands.registerCommand('texglass.notesSyncStatus', async () => {
      const pick = await vscode.window.showQuickPick([
        { label: '$(check) Keep syncing automatically', description: 'nothing to do', id: 'ok' },
        { label: '$(sync) Sync now', description: 'not needed, it happens on its own', id: 'now' },
        { label: '$(lock) Encryption…', description: context.globalState.get('texglass.gistEncrypted', false) ? 'on' : 'off', id: 'lock' },
        { label: '$(circle-slash) Stop syncing with GitHub', id: 'stop' },
      ], { placeHolder: `TeXglass notes: ${syncStateLine(context)}` });
      if (pick && pick.id === 'now') vscode.commands.executeCommand('texglass.syncNotes');
      if (pick && pick.id === 'lock') vscode.commands.executeCommand('texglass.notesEncryption');
      if (pick && pick.id === 'stop') vscode.commands.executeCommand('texglass.stopSyncingNotes');
    }),
    vscode.commands.registerCommand('texglass.stopSyncingNotes', async () => {
      await context.globalState.update('texglass.gistSync', false);
      await keepNotesLock(context, null); // the key goes with the sync
      await context.globalState.update('texglass.gistEncrypted', false);
      settingsSyncNotes(context);
      updateSyncItem(context);
      vscode.window.showInformationMessage('TeXglass no longer syncs notes with GitHub. They stay next to each .tex file, and in the gist as they were.');
    }),
    vscode.commands.registerCommand('texglass.toggleTheme', () => {
      if (preview) preview.post({ type: 'toggle-theme' });
      else vscode.window.showInformationMessage('Open a TeXglass preview first (Ctrl+K V in a .tex file).');
    }),
    // Export the document as a standalone .html file: the one given (Explorer),
    // else the LaTeX file being edited, else the one the preview shows.
    // Other extensions and tasks may pass where to write it as a second argument.
    vscode.commands.registerCommand('texglass.exportHtml', async (uri, out, print, view) => {
      if (!(uri instanceof vscode.Uri)) {
        const ed = vscode.window.activeTextEditor;
        if (ed && isTex(ed.document)) uri = ed.document.uri;
        else if (preview) uri = preview.uri;
        else {
          vscode.window.showInformationMessage(print ? 'Open a .tex file to print it.' : 'Open a .tex file to export it to HTML.');
          return null;
        }
      }
      if (!(preview && uri.toString() === preview.uri.toString())) {
        // A chapter exports the whole document it belongs to, as the preview shows it.
        try {
          const doc = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString());
          const text = doc ? doc.getText() : isVirtual(uri) ? await readText(uri) : uri.scheme === 'file' ? readSource(uri.fsPath) : null;
          uri = await rootOf(uri, text || '');
        } catch (e) { /* keep the file itself */ }
      }
      return exportHtml(context, converter, uri, out instanceof vscode.Uri ? out : undefined, print === true, view && typeof view === 'object' ? view : undefined);
    }),
    // Export the document as an EPUB e-book, chosen as for Export to HTML.
    vscode.commands.registerCommand('texglass.exportEpub', async (uri, out) => {
      if (!(uri instanceof vscode.Uri)) {
        const ed = vscode.window.activeTextEditor;
        if (ed && isTex(ed.document)) uri = ed.document.uri;
        else if (preview) uri = preview.uri;
        else {
          vscode.window.showInformationMessage('Open a .tex file to export it to EPUB.');
          return null;
        }
      }
      if (!(preview && uri.toString() === preview.uri.toString())) {
        try {
          const doc = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString());
          const text = doc ? doc.getText() : isVirtual(uri) ? await readText(uri) : uri.scheme === 'file' ? readSource(uri.fsPath) : null;
          uri = await rootOf(uri, text || '');
        } catch (e) { /* keep the file itself */ }
      }
      return exportEpub(context, converter, uri, out instanceof vscode.Uri ? out : undefined, preview);
    }),
    // Print the document, or save it as a PDF, laid out like a paper. On the
    // desktop it opens in the browser (webviews cannot print); in vscode.dev and
    // github.dev, where the preview is a page of the browser, it prints the preview.
    vscode.commands.registerCommand('texglass.convertToTex', async (uri) => {
      // A TeXmark file as an ordinary LaTeX file, with the standard preamble, next to it.
      if (!(uri instanceof vscode.Uri)) {
        const ed = vscode.window.activeTextEditor;
        if (ed && isTeXmarkPath(ed.document.uri.path)) uri = ed.document.uri;
        else if (preview && isTeXmarkPath(preview.uri.path)) uri = preview.uri;
      }
      if (!(uri instanceof vscode.Uri) || !isTeXmarkPath(uri.path)) {
        vscode.window.showInformationMessage('Open a TeXmark (.tmd) file to convert it to .tex.');
        return null;
      }
      const open = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString());
      const text = open ? open.getText() : new TextDecoder().decode(await vscode.workspace.fs.readFile(uri));
      const target = await vscode.window.showSaveDialog({
        defaultUri: uri.with({ path: uri.path.replace(/\.tmd$/i, '.tex') }),
        filters: { LaTeX: ['tex'] },
        saveLabel: 'Convert',
      });
      if (!target) return null;
      await vscode.workspace.fs.writeFile(target, new TextEncoder().encode(TeXmark.convert(text).latex));
      await vscode.window.showTextDocument(target, { preview: false });
      return target;
    }),
    vscode.commands.registerCommand('texglass.print', async (uri, out) => {
      if (WEB) {
        if (preview) preview.post({ type: 'print' });
        else vscode.window.showInformationMessage('Open a TeXglass preview first (Ctrl+K V in a .tex file), then print it.');
        return null;
      }
      // The document the preview shows: print what the preview shows (only
      // the selected results, or what "Hide the rest" leaves). The preview
      // answers with a 'print' message.
      if (preview && preview.ready && !(uri instanceof vscode.Uri) && !(out instanceof vscode.Uri)) {
        const ed = vscode.window.activeTextEditor;
        let target = preview.uri;
        if (ed && isTex(ed.document) && ed.document.uri.toString() !== preview.uri.toString()) {
          try { target = await rootOf(ed.document.uri, ed.document.getText()); } catch (e) { target = ed.document.uri; }
        }
        if (target.toString() === preview.uri.toString()) {
          preview.post({ type: 'print-view' });
          return null;
        }
      }
      return vscode.commands.executeCommand('texglass.exportHtml', uri, out, true);
    }),
    vscode.workspace.onDidGrantWorkspaceTrust(() => {
      // a trusted folder may use the reader's LaTeX (texglass.localTex)
      if (preview) {
        preview.renderedText = null;
        preview.update();
      }
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (preview && e.affectsConfiguration('texglass.contentsPosition')) {
        preview.post({ type: 'toc-side', value: contentsPosition() });
      }
      if (preview && e.affectsConfiguration('texglass.readingProgress')) {
        preview.post({ type: 'reading-progress', on: readingProgress() });
      }
      if (preview && e.affectsConfiguration('texglass.studyTools')) {
        preview.post({ type: 'study', on: studyTools() });
      }
      if (preview && e.affectsConfiguration('texglass')) {
        preview.post({ type: 'features', prefs: featureSettings() });
      }
      if (preview && e.affectsConfiguration('texglass.notationHover')) {
        preview.post({ type: 'notation-hover', on: notationHover() });
      }
      if (preview && e.affectsConfiguration('texglass.clickToCopyMath')) {
        preview.post({ type: 'click-to-copy', on: clickToCopy() });
      }
      if (preview && (e.affectsConfiguration('texglass.previewStyle') || e.affectsConfiguration('texglass.notes') || e.affectsConfiguration('texglass.contrast'))) {
        preview.post({ type: 'look', ...previewLook() });
        if (e.affectsConfiguration('texglass.previewStyle') || e.affectsConfiguration('texglass.notes.handwriting')) refreshMyHand(context);
      }
      if (preview && e.affectsConfiguration('texglass.localTex')) {
        preview.renderedText = null; // render again, with or without the reader's LaTeX
        preview.update();
      }
      if (preview && e.affectsConfiguration('texglass.previewTheme')) {
        preview.post({ type: 'theme', value: vscode.workspace.getConfiguration('texglass').get('previewTheme', 'auto') });
      }
    }),
    vscode.commands.registerCommand('texglass.toggleScrollSync', () =>
      setScrollSync(!vscode.workspace.getConfiguration('texglass').get('scrollSync', true))),

    vscode.workspace.onDidChangeTextDocument((e) => {
      if (!preview || !e.contentChanges.length) return;
      const d = e.document;
      if (d.uri.toString() === preview.uri.toString() || preview.depends(d.uri)) preview.edited(d.uri, e.contentChanges, d.version);
    }),
    // Files on disk that the preview pulls in: \input files, .bib and .bbl.
    (() => {
      const watcher = vscode.workspace.createFileSystemWatcher('**/*.{tex,bib,bbl,ltx}');
      const changed = (uri) => {
        if (!preview) return;
        preview.forget(uri);
        if (preview.depends(uri)) preview.update(true);
      };
      watcher.onDidChange(changed);
      watcher.onDidCreate(changed);
      watcher.onDidDelete(changed);
      return watcher;
    })(),
    // The preview follows the LaTeX file you are editing, unless that file is
    // part of the document it shows already.
    vscode.window.onDidChangeActiveTextEditor(async (ed) => {
      // (the focus going to the preview itself leaves no active editor: keep the box then)
      if (preview && ed) preview.showSelection(ed);
      if (!preview || !ed || !isTex(ed.document)) return;
      if (preview.hasFile(ed.document.uri)) {
        preview.syncFromEditor(ed);
        return;
      }
      const target = preview;
      const root = await rootOf(ed.document.uri, ed.document.getText());
      if (preview === target && vscode.window.activeTextEditor === ed) target.setDocument(root);
    }),
    // Text selected in the editor: its blocks light up in the preview.
    vscode.window.onDidChangeTextEditorSelection((e) => {
      if (preview && e.textEditor === vscode.window.activeTextEditor) preview.showSelection(e.textEditor);
    }),
    vscode.window.onDidChangeTextEditorVisibleRanges((e) => {
      if (preview && preview.fileIndex(e.textEditor.document.uri) >= 0) preview.syncFromEditor(e.textEditor);
    }),
    // Bring back a preview that was open when VS Code was closed.
    vscode.window.registerWebviewPanelSerializer(VIEW_TYPE, {
      async deserializeWebviewPanel(panel, state) {
        if (!state || !state.uri) {
          panel.dispose();
          return;
        }
        if (preview) preview.panel.dispose();
        attach(new Preview(context, converter, panel, vscode.Uri.parse(state.uri)));
      },
    })
  );

  return { _preview: () => preview }; // for the tests
}

function deactivate() {}

module.exports = { activate, deactivate, lineIndex, findInBlock, Preview, myHandFont, fetchMyHand, boxBody, blockRanges }; // Preview, myHandFont, fetchMyHand, boxBody and blockRanges for the tests
