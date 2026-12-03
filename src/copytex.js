/* Click a formula to copy its LaTeX, in the web viewer and the VS Code preview.
 *
 * The converter puts each formula's source, as written, in a data-tex
 * attribute on its .math element. A plain click on one copies that source and
 * shows "Copied" beside the pointer. Clicks that mean something else are left
 * alone: on a link, with a modifier key held (Ctrl/Cmd+click jumps to the
 * source in VS Code), at the end of a drag that selects text, and the clicks of a double-click
 * (which jumps to the source in VS Code). With `delay` set, the copy waits
 * that long so a double-click can cancel it.
 *
 *   const copier = TeXglassCopyTex.attach({
 *     roots: [preview, popover],          // where formulas can be clicked
 *     write(text) { ... },                // optional; defaults to the clipboard
 *     delay: 0,                           // ms to wait for a second click
 *     labels: false,                      // also: a click on a theorem's name copies its \label key
 *   });
 *   copier.setEnabled(false);             // e.g. while clicks edit the page
 */
(function (root) {
  'use strict';

  /** The formula a click on `target` should copy, or null. */
  function formulaAt(target) {
    if (!target || !target.closest) return null;
    if (target.closest('a, button, input, textarea, .fold-toggle')) return null;
    const el = target.closest('.math[data-tex]');
    return el && el.dataset.tex ? el : null;
  }

  /**
   * The theorem name ("Theorem 2.1", or the head of a hypotheses preview) a
   * click on `target` should copy the \label of, as { el, text }, or null.
   * Results from a cited paper (inside .cite-note) have that paper's labels, so not those.
   */
  function labelAt(target) {
    if (!target || !target.closest) return null;
    if (target.closest('a, button, input, textarea, .fold-toggle, .cite-note')) return null;
    const name = target.closest('.thm-name, .hyp-title');
    if (!name) return null;
    const owner = name.closest(name.classList.contains('hyp-title') ? '.hyp-view' : '.theorem');
    const text = owner && owner.dataset.label;
    return text ? { el: name, text } : null;
  }

  /** Copy text with the async clipboard API, or with a hidden textarea where that is missing or refused. */
  function writeClipboard(text) {
    const legacy = () => {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;';
      document.body.appendChild(ta);
      const sel = document.getSelection();
      const saved = sel && sel.rangeCount ? sel.getRangeAt(0) : null;
      ta.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      ta.remove();
      if (saved && sel) { sel.removeAllRanges(); sel.addRange(saved); }
      return ok ? Promise.resolve() : Promise.reject(new Error('copy refused'));
    };
    if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).catch(legacy);
    }
    return legacy();
  }

  function attach(opts) {
    const roots = (opts.roots || [opts.root]).filter(Boolean);
    const write = opts.write || writeClipboard;
    const delay = opts.delay || 0;
    const labels = !!opts.labels;
    let enabled = opts.enabled !== false;
    let pending = null;
    let toast = null;
    let toastTimer = 0;

    const setClass = () => roots.forEach((r) => {
      r.classList.toggle('math-copyable', enabled);
      r.classList.toggle('label-copyable', enabled && labels);
    });
    setClass();

    function showToast(x, y, text, failed) {
      if (!toast) {
        toast = document.createElement('div');
        toast.className = 'copy-toast';
        toast.setAttribute('role', 'status');
        toast.setAttribute('aria-live', 'polite');
        document.body.appendChild(toast);
      }
      toast.textContent = text;
      toast.classList.toggle('failed', !!failed);
      toast.hidden = false;
      const w = toast.offsetWidth;
      const h = toast.offsetHeight;
      toast.style.left = Math.max(4, Math.min(x - w / 2, window.innerWidth - w - 4)) + 'px';
      toast.style.top = (y - h - 12 > 4 ? y - h - 12 : y + 16) + 'px';
      toast.classList.remove('show');
      void toast.offsetWidth;
      toast.classList.add('show');
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => { toast.classList.remove('show'); toast.hidden = true; }, 1200);
    }

    /** What a click on `target` copies: { el, text, done } or null. */
    function copyAt(target) {
      const el = formulaAt(target);
      if (el) return { el, text: el.dataset.tex, done: 'Copied LaTeX' };
      const l = labels ? labelAt(target) : null;
      return l ? { el: l.el, text: l.text, done: 'Copied label ' + l.text } : null;
    }

    function copy(what, x, y) {
      const el = what.el;
      el.classList.remove('copied');
      void el.offsetWidth;
      el.classList.add('copied');
      setTimeout(() => el.classList.remove('copied'), 700);
      Promise.resolve()
        .then(() => write(what.text))
        .then(
          () => showToast(x, y, what.done),
          () => showToast(x, y, 'Could not copy', true)
        );
    }

    function onClick(e) {
      if (!enabled || e.button !== 0 || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      if (e.detail > 1) { // part of a double-click
        clearTimeout(pending);
        pending = null;
        return;
      }
      const el = copyAt(e.target);
      if (!el) return;
      // A press here and a release elsewhere is the reader selecting text.
      if (!down || Math.abs(e.clientX - down.x) > 4 || Math.abs(e.clientY - down.y) > 4) return;
      const { clientX: x, clientY: y } = e;
      clearTimeout(pending);
      if (delay) pending = setTimeout(() => { pending = null; copy(el, x, y); }, delay);
      else copy(el, x, y);
    }
    let down = null;
    const onDown = (e) => { down = { x: e.clientX, y: e.clientY }; };
    roots.forEach((r) => {
      r.addEventListener('mousedown', onDown);
      r.addEventListener('click', onClick);
    });

    return {
      setEnabled(on) {
        enabled = !!on;
        if (!enabled) { clearTimeout(pending); pending = null; }
        setClass();
      },
      get enabled() { return enabled; },
      /** The theorem name under `target` whose label a click copies here, or null. */
      labelAt(target) { return enabled && labels ? labelAt(target) : null; },
      detach() {
        roots.forEach((r) => {
          r.removeEventListener('mousedown', onDown);
          r.removeEventListener('click', onClick);
          r.classList.remove('math-copyable');
          r.classList.remove('label-copyable');
        });
        clearTimeout(pending);
        if (toast) toast.remove();
      },
    };
  }

  const api = { attach, formulaAt, labelAt, writeClipboard };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.TeXglassCopyTex = api;
})(typeof window !== 'undefined' ? window : this);
