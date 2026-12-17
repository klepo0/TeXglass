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
 *   TeXglassScreenPrefs.claim(rawStore, allKeys)     // once, as the viewer opens
 *   const store = TeXglassScreenPrefs.wrap(rawStore);  // { get(k), set(k, v), remove(k) }
 *   TeXglassScreenPrefs.kind()                       // 'laptop'
 *   TeXglassScreenPrefs.eventKey(e.key, rawStore)    // the key a 'storage' event means here, or null
 */
(function (global) {
  'use strict';

  /** Settings that depend on the screen: layout, looks, reading aids, the last paper. */
  const KEYS = [
    // the last paper opened (reopened on the next visit)
    'texglass:last', 'texglass:last-name', 'texglass:last-arxiv', 'texglass:last-gh', 'texglass:last-saved',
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

  function perScreen(k) {
    return typeof k === 'string' && (KEYS.includes(k) || PREFIXES.some((p) => k.startsWith(p)));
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

  /** Whether this page keeps per-screen key `k` under another name (`k@kind`). */
  function aside(raw, k, win) {
    if (!perScreen(k)) return false;
    const owner = raw.get(OWNER);
    return !!owner && owner !== kind(win);
  }

  /**
   * As the viewer opens: make this kind of screen the owner of the usual names. `keys` is
   * every key in the store (to find the PREFIXES keys). Returns this screen's kind.
   */
  function claim(raw, keys, win) {
    const mine = kind(win);
    const owner = raw.get(OWNER);
    if (owner === mine) return mine;
    if (owner && KINDS.includes(owner)) {
      const names = new Set(KEYS);
      for (const k of keys || []) {
        if (typeof k !== 'string') continue;
        if (perScreen(k)) names.add(k);
        const at = k.lastIndexOf(SEP);
        if (at > 0 && perScreen(k.slice(0, at))) names.add(k.slice(0, at));
      }
      for (const k of names) {
        const out = raw.get(k);
        raw.set(k + SEP + owner, has(out) ? out : NONE);
        const back = raw.get(k + SEP + mine);
        if (has(back)) {
          if (back === NONE) removeFrom(raw, k); else raw.set(k, back);
          removeFrom(raw, k + SEP + mine);
        }
      }
    }
    raw.set(OWNER, mine);
    return mine;
  }

  /** A store over a raw { get, set, remove } store that keeps per-screen keys per screen. */
  function wrap(raw, win) {
    return {
      get(k) {
        if (!aside(raw, k, win)) return raw.get(k);
        const v = raw.get(k + SEP + kind(win));
        return v === NONE ? null : has(v) ? v : raw.get(k);
      },
      set(k, v) {
        raw.set(aside(raw, k, win) ? k + SEP + kind(win) : k, v);
      },
      remove(k) {
        removeFrom(raw, aside(raw, k, win) ? k + SEP + kind(win) : k);
      },
    };
  }

  /**
   * The key a 'storage' event (another tab of this browser) means for this page, or null
   * when it is another kind of screen's setting; keys that are not per screen come back
   * as they are.
   */
  function eventKey(k, raw, win) {
    if (typeof k !== 'string') return k;
    const at = k.lastIndexOf(SEP);
    if (at > 0 && KINDS.includes(k.slice(at + 1)) && perScreen(k.slice(0, at))) {
      return k.slice(at + 1) === kind(win) && aside(raw, k.slice(0, at), win) ? k.slice(0, at) : null;
    }
    return aside(raw, k, win) ? null : k;
  }

  const api = { KEYS, PREFIXES, KINDS, OWNER, perScreen, kindOf, kind, claim, wrap, eventKey };
  if (typeof module === 'object' && module.exports) module.exports = api;
  global.TeXglassScreenPrefs = api;
})(typeof window !== 'undefined' ? window : globalThis);
