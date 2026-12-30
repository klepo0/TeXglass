/* TeXglass: settings and the last paper remembered per screen size.
 *
 * The web viewer keeps its settings in localStorage, one browser for every window. A
 * laptop with a big monitor, a tablet in a keyboard case or a phone browser that shares
 * an account then fought over one zoom, one text width, one side panel and one "last
 * paper". Here those settings are kept per kind of screen:
 *
 *   phone    a touch screen whose short side is under 600 px
 *   tablet   a larger touch screen (touch is the main pointer)
 *   laptop   a screen with a mouse or trackpad, long side under 1600 px
 *   desktop  a larger screen with a mouse or trackpad
 *
 * The kind comes from the screen (screen.width × screen.height, CSS px, either way up),
 * not the window, so resizing or rotating keeps the same settings.
 *
 * The keys in KEYS (and those starting with a PREFIXES entry) keep their usual names for
 * the kind of screen that opened the viewer last (`texglass:screen` names it); the other
 * kinds keep theirs as `key@kind`. When the viewer opens on another kind of screen,
 * claim() puts the outgoing kind's values aside under `key@kind` and brings back the
 * incoming kind's, so only one copy of the last paper's text sits under its usual name. A
 * kind of screen seen for the first time keeps the values last used, so it starts from
 * the settings last used. A tab left open on another kind of screen reads
 * and writes its own `key@kind` copies until it is reloaded there.
 *
 *   TeXglassScreenPrefs.claim(rawStore, allKeys, kind, knownKeys)  // once, as the viewer opens
 *   const store = TeXglassScreenPrefs.wrap(rawStore);  // { get(k), set(k, v), remove(k) }
 *   TeXglassScreenPrefs.kind()                       // 'laptop'
 *   TeXglassScreenPrefs.eventKey(e.key, rawStore, store.kind)  // the key a 'storage' event means here, or null
 */
(function (global) {
  'use strict';

  /** Settings that depend on the screen: layout, looks, reading aids, the last paper. */
  const KEYS = [
    // the last paper opened (reopened on the next visit)
    'texglass:last', 'texglass:last-name', 'texglass:last-arxiv', 'texglass:last-gh', 'texglass:last-saved', 'texglass:last-images',
    // where each paper was left (app.js "where the reader left off")
    'texglass:places',
    // layout
    'texglass:mode', 'texglass:zoom', 'texglass:text-width',
    'texglass:toc', 'texglass:toc-side', 'texglass:side-width', 'texglass:side-tab',
    'texglass:margin-width', 'texglass:margin-collapsed',
    'texglass:scratch-side', 'texglass:scratch-width', 'texglass:slide-builder-width',
    // looks
    'texglass:theme', 'texglass:look', 'texglass:contrast',
    // reading aids in Settings (src/features.js keeps a few under older names)
    'texglass:notationHover', 'texglass:study', 'texglass:progress',
  ];
  const PREFIXES = ['texglass:feature-'];
  const KINDS = ['phone', 'tablet', 'laptop', 'desktop'];
  const SEP = '@';

  /** A kind's copy `key@kind` as [key, kind], or null. */
  function split(k) {
    if (typeof k !== 'string') return null;
    const at = k.lastIndexOf(SEP);
    if (at <= 0 || !KINDS.includes(k.slice(at + 1))) return null;
    const base = k.slice(0, at);
    return KEYS.includes(base) || PREFIXES.some((p) => base.startsWith(p)) ? [base, k.slice(at + 1)] : null;
  }

  /** Whether `k` (a usual name, never a kind's copy) is kept per kind of screen. */
  function perScreen(k) {
    return typeof k === 'string' && !split(k) && (KEYS.includes(k) || PREFIXES.some((p) => k.startsWith(p)));
  }

  /** The kind of screen for a size in CSS px and whether touch is the main pointer. */
  function kindOf(width, height, touch) {
    const w = +width || 0;
    const h = +height || 0;
    if (!w || !h) return 'desktop';
    const long = Math.max(w, h);
    const short = Math.min(w, h);
    if (touch) return short < 600 ? 'phone' : 'tablet';
    if (short < 500) return 'phone'; // a phone with a mouse, or a tiny window that claims to be a screen
    return long < 1600 ? 'laptop' : 'desktop';
  }

  /** This screen's kind. */
  function kind(win) {
    const w = win || global;
    try {
      const s = w.screen || {};
      const touch = !!(w.matchMedia && w.matchMedia('(pointer: coarse)').matches);
      return kindOf(s.width, s.height, touch);
    } catch (e) {
      return 'desktop';
    }
  }

  const OWNER = 'texglass:screen'; // the kind of screen whose values sit under the usual names
  const NONE = '\u0000'; // put aside for a kind of screen that had no value: back to the default there

  const removeFrom = (raw, k) => (raw.remove ? raw.remove(k) : raw.set(k, null));
  const has = (v) => v !== null && v !== undefined;

  /** A kind given as itself, or the kind of a window's screen. */
  const kindFor = (x) => (typeof x === 'string' && KINDS.includes(x) ? x : kind(x));

  /** Whether a page on screen kind `mine` keeps per-screen key `k` under another name (`k@mine`). */
  function aside(raw, k, mine) {
    if (!perScreen(k)) return false;
    const owner = raw.get(OWNER);
    return !!owner && owner !== mine;
  }

  /**
   * As the viewer opens: make this kind of screen the owner of the usual names. `keys` is
   * every key in the store (to find the PREFIXES keys); `known` lists PREFIXES keys that
   * may not be stored yet (every Settings switch), so a switch left at its default is put
   * aside as "no value" too. raw.set returns false when the
   * store is full: then nothing changes, and this page keeps to its own `key@kind`
   * copies as a tab on a second screen would. Returns whether the claim went through.
   */
  function claim(raw, keys, win, known) {
    const mine = kindFor(win);
    const owner = raw.get(OWNER);
    if (owner === mine) return true;
    const ok = (r) => r !== false;
    if (owner && KINDS.includes(owner)) {
      const names = new Set(KEYS);
      for (const k of known || []) if (perScreen(k)) names.add(k);
      for (const k of keys || []) {
        const parts = split(k);
        if (parts) names.add(parts[0]);
        else if (perScreen(k)) names.add(k);
      }
      const list = [...names];
      const before = new Map(list.map((k) => [k, raw.get(k)]));
      const undo = (stashed, restored) => {
        for (const k of stashed) removeFrom(raw, k + SEP + owner);
        for (const k of restored) {
          removeFrom(raw, k);
          if (has(before.get(k))) raw.set(k, before.get(k));
        }
        return false;
      };
      // 1. put the outgoing kind's values aside
      const stashed = [];
      for (const k of list) {
        const out = before.get(k);
        if (!ok(raw.set(k + SEP + owner, has(out) ? out : NONE))) return undo(stashed, []);
        stashed.push(k);
      }
      // 2. bring back the incoming kind's (its copies stay until everything is in place)
      const restored = [];
      for (const k of list) {
        const back = raw.get(k + SEP + mine);
        if (!has(back)) continue;
        restored.push(k);
        removeFrom(raw, k);
        if (back !== NONE && !ok(raw.set(k, back))) return undo(stashed, restored);
      }
      if (!ok(raw.set(OWNER, mine))) return undo(stashed, restored);
      for (const k of restored) removeFrom(raw, k + SEP + mine);
      return true;
    }
    return ok(raw.set(OWNER, mine));
  }

  /**
   * A store over a raw { get, set, remove } store that keeps per-screen keys per screen.
   * The kind of screen is taken once, here: a window moved to another screen keeps the
   * settings it opened with until it is reloaded. store.kind names it.
   */
  function wrap(raw, win) {
    const mine = kindFor(win);
    const name = (k) => (aside(raw, k, mine) ? k + SEP + mine : k);
    return {
      kind: mine,
      get(k) {
        if (!aside(raw, k, mine)) return raw.get(k);
        const v = raw.get(k + SEP + mine);
        return v === NONE ? null : has(v) ? v : raw.get(k);
      },
      set(k, v) { return raw.set(name(k), v); },
      remove(k) { return removeFrom(raw, name(k)); },
    };
  }

  /**
   * The key a 'storage' event (another tab of this browser) means for a page on screen
   * kind `win` (a kind, or a window), or null when it is another kind of screen's
   * setting; keys that are not per screen come back as they are.
   */
  function eventKey(k, raw, win) {
    if (typeof k !== 'string') return k;
    const mine = kindFor(win);
    const parts = split(k);
    if (parts) return parts[1] === mine && aside(raw, parts[0], mine) ? parts[0] : null;
    return aside(raw, k, mine) ? null : k;
  }

  const api = { KEYS, PREFIXES, KINDS, OWNER, perScreen, kindOf, kind, claim, wrap, eventKey };
  if (typeof module === 'object' && module.exports) module.exports = api;
  global.TeXglassScreenPrefs = api;
})(typeof window !== 'undefined' ? window : globalThis);
