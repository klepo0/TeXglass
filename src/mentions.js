/*
 * Where a reference is cited: the lines of the paper that cite one entry of
 * the bibliography, each with where it is (section, theorem, proof) and the
 * words around the citation. Shown in the web viewer, the browser extension
 * (its viewer and the Overleaf panel), the VS Code preview and exported reader
 * pages:
 *
 *   - resting on an entry's number ("[12]") in the reference list opens a
 *     popover listing every place that cites it;
 *   - a citation's own preview lists the other places that cite the same entry.
 *
 * A click on a line jumps there.
 *
 *   TeXglassMentions.find(target, root);   // [{ link, mark, where, block }] in page order
 *   TeXglassMentions.note(target, root, {
 *     exclude: link,                      // optional: the citation hovered (left out)
 *     go: (el) => { ... },                // a line was clicked: el is the citation ([…]) to jump to
 *     max: 40,                            // optional: lines shown at most
 *   });                                   // an element for the popover, or null when there is nothing
 *   TeXglassMentions.ANCHOR                // the selector of the entries' numbers to rest on
 *   TeXglassMentions.entryOf(el)           // the bibliography entry (li) whose number el is, or null
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TeXglassMentions = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // copies of the page that are not the page (previews, maps, handouts)
  const ELSEWHERE = '.ref-popover, .insight-popover, .insight-dialog, .diff-old, .pick-context, .pick-handout, .tg-mentions';
  const ANCHOR = '.bibliography li > .bib-label';
  const HEADINGS = 'h2, h3, h4, h5';
  const BEFORE = 110; // characters of text kept before the citation
  const AFTER = 70; // and after it
  // a formula, picture or other thing kept whole in a line, counted as this many characters
  const ATOM = '.katex, .math, .cite, img, svg, .tg-diagram';
  const ATOM_CHARS = 8;
  // left out of a line: buttons, markers and things drawn beside the text
  const DROP = 'button, .uses-btn, .tg-stepmark, .fold-toggle, .bib-open, .margin-note, .tg-progress, .fn, .qed, script, style';

  const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const cut = (s, n) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);

  /** The bibliography entry whose number `el` is (or is in), or null. */
  function entryOf(el) {
    const label = el && el.closest && el.closest(ANCHOR);
    return label ? label.parentElement : null;
  }

  function cssId(id) {
    return typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(id) : String(id).replace(/["\\]/g, '\\$&');
  }

  /** A heading's text: its number and title ("2.1 Setting"). */
  function headingText(h) {
    const num = h.querySelector('.secnum');
    const rest = h.cloneNode(true);
    rest.querySelectorAll('.secnum, ' + DROP).forEach((e) => e.remove());
    const title = clean(rest.textContent);
    return cut(clean((num ? num.textContent + ' ' : '') + title), 60);
  }

  /** "Theorem 2.3", "Proof of Lemma 4", "Abstract", "Footnote 2" for the block a citation is in, or ''. */
  function blockName(link) {
    const fn = link.closest('.footnotes li');
    if (fn) {
      const k = /^fn-(\d+)$/.exec(fn.id || '');
      return k ? 'Footnote ' + k[1] : 'Footnote';
    }
    if (link.closest('.abstract')) return 'Abstract';
    const thm = link.closest('.theorem');
    if (thm) {
      const name = thm.querySelector('.thm-name');
      if (name) return cut(clean(name.textContent), 40);
    }
    const proof = link.closest('.proof');
    if (proof) {
      const head = proof.querySelector('.proof-head');
      return cut(clean(head ? head.textContent : 'Proof').replace(/[.:]\s*$/, ''), 40) || 'Proof';
    }
    if (link.closest('figure, .caption')) return 'Figure';
    if (link.closest('table')) return 'Table';
    if (link.closest('.bibliography')) return 'References';
    return '';
  }

  /** Every citation of `target` (an element with an id) in `root`, in page order. */
  function find(target, root) {
    if (!target || !target.id || !root) return [];
    const links = Array.from(root.querySelectorAll(`a[href="#${cssId(target.id)}"]`))
      .filter((a) => !a.closest(ELSEWHERE) && !target.contains(a));
    if (!links.length) return [];
    const heads = Array.from(root.querySelectorAll(HEADINGS)).filter((h) => !h.closest(ELSEWHERE) && !h.closest('.bibliography'));
    const FOLLOWS = 4; // Node.DOCUMENT_POSITION_FOLLOWING
    let hi = 0;
    return links.map((link) => {
      // the last heading before the link (links come in page order, so the scan only moves on)
      while (hi < heads.length && heads[hi].compareDocumentPosition(link) & FOLLOWS) hi++;
      const head = hi > 0 && !link.closest('.abstract, .title-block') ? heads[hi - 1] : null;
      const mark = link.closest('.cite') || link;
      const where = [head ? headingText(head) : '', blockName(link)].filter(Boolean);
      // §2.1 · Theorem 2.3 (a section's number is enough; its title only when it has no number)
      const label = where.map((w, i) => (i === 0 && head ? (head.querySelector('.secnum') ? '§' + w : w) : w)).join(' · ');
      const block = link.closest('p, li, td, th, figcaption, .caption, .abstract, .theorem, .proof, .src-block') || link.parentElement;
      return { link, mark, where: label, block };
    });
  }

  /** The pieces of a fragment in order: text nodes and whole things (formulas, pictures). */
  function pieces(node, out) {
    for (const c of Array.from(node.childNodes)) {
      if (c.nodeType === 3) out.push(c);
      else if (c.nodeType === 1) {
        if (c.matches(DROP)) c.remove();
        else if (c.matches(ATOM)) out.push(c);
        else pieces(c, out);
      }
    }
    return out;
  }
  const lengthOf = (p) => (p.nodeType === 3 ? p.data.length : Math.min(ATOM_CHARS, clean(p.textContent).length || ATOM_CHARS));

  /**
   * Keep about `n` characters of a fragment, those nearest the citation: the end
   * of what comes before it (fromEnd) or the start of what follows. Returns whether
   * something was cut. Text is cut between words, and before a citation at the
   * start of the sentence it is in, when that sentence fits.
   */
  function trim(frag, n, fromEnd) {
    const list = pieces(frag, []);
    if (fromEnd) list.reverse();
    let used = 0;
    let cutSome = false;
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      const len = lengthOf(p);
      if (used >= n) { p.remove(); cutSome = true; continue; }
      if (used + len <= n) { used += len; continue; }
      if (p.nodeType !== 3) { p.remove(); cutSome = true; used = n; continue; }
      const room = n - used;
      const s = p.data;
      if (fromEnd) {
        let from = s.length - room;
        const space = s.indexOf(' ', from);
        if (space >= 0 && space < s.length - 1) from = space + 1;
        p.data = s.slice(from);
      } else {
        let to = room;
        const space = s.lastIndexOf(' ', to);
        if (space > 0) to = space;
        p.data = s.slice(0, to);
      }
      cutSome = true;
      used = n;
    }
    return cutSome;
  }

  /** Before the citation, start at its sentence when the sentence starts within the text kept. */
  function startAtSentence(frag) {
    const list = pieces(frag, []);
    for (let i = list.length - 1; i >= 0; i--) {
      const p = list[i];
      if (p.nodeType !== 3) continue;
      const m = /[.!?]\s+(?=[A-Z(“"'‘\[])/g;
      let last = -1;
      let hit;
      while ((hit = m.exec(p.data))) last = hit.index + hit[0].length;
      if (last < 0) continue;
      p.data = p.data.slice(last);
      for (let j = 0; j < i; j++) list[j].remove();
      return true;
    }
    return false;
  }

  /** A formula drawn only near the screen (phones): the drawing it will have. */
  function fillLazy(el) {
    el.querySelectorAll('.tg-lazy').forEach((stub) => {
      const katex = stub.parentNode;
      if (katex && stub.dataset && stub.dataset.h != null) katex.innerHTML = stub.dataset.h;
    });
  }

  /** The words around one citation, as a line: …text <mark>[12]</mark> text… */
  function lineOf(m, doc) {
    const line = doc.createElement('span');
    line.className = 'tg-mention-text';
    const block = m.block;
    if (!block || !block.contains(m.mark)) {
      line.appendChild(m.mark.cloneNode(true));
      return line;
    }
    const range = doc.createRange();
    range.setStart(block, 0);
    range.setEndBefore(m.mark);
    const before = range.cloneContents();
    range.setStartAfter(m.mark);
    range.setEnd(block, block.childNodes.length);
    const after = range.cloneContents();
    // the head of a theorem or proof is already in the line's place
    before.querySelectorAll('.thm-head, .proof-head, .item-label, .bib-label').forEach((e) => e.remove());
    // a displayed formula is too tall for a line: it stands as …
    [before, after].forEach((f) => f.querySelectorAll('.math-display, .katex-display, .tg-diagram, figure, table').forEach((e) => e.replaceWith(doc.createTextNode(' … '))));
    const cutBefore = trim(before, BEFORE, true);
    const sentence = startAtSentence(before);
    const cutAfter = trim(after, AFTER, false);
    const mark = doc.createElement('mark');
    mark.appendChild(m.mark.cloneNode(true));
    if (cutBefore && !sentence) line.append('…');
    line.appendChild(before);
    line.appendChild(mark);
    line.appendChild(after);
    if (cutAfter) line.append('…');
    line.querySelectorAll('[id]').forEach((e) => e.removeAttribute('id'));
    // links inside a line would jump on their own: the line is one button
    line.querySelectorAll('a[href]').forEach((a) => a.removeAttribute('href'));
    fillLazy(line);
    // spaces at the edges
    const first = line.firstChild;
    if (first && first.nodeType === 3) first.data = first.data.replace(/^\s+/, '');
    const last = line.lastChild;
    if (last && last.nodeType === 3) last.data = last.data.replace(/\s+$/, '');
    return line;
  }

  /**
   * The list for a popover: "Cited 3 times" (or, with exclude, "Also cited in")
   * and a line for each citation; a click on a line calls go(citation).
   */
  function note(target, root, opts) {
    const o = opts || {};
    const all = find(target, root);
    const exclude = o.exclude && (o.exclude.closest('.cite') || o.exclude);
    const list = exclude ? all.filter((m) => m.mark !== exclude) : all;
    if (!list.length && exclude) return null;
    const doc = (root && root.ownerDocument) || document;
    const box = doc.createElement('div');
    box.className = 'tg-mentions';
    const head = doc.createElement('div');
    head.className = 'tg-mentions-head';
    if (!all.length) {
      head.textContent = 'Not cited in the text';
      box.appendChild(head);
      return box;
    }
    head.textContent = exclude
      ? `Also cited ${list.length === 1 ? 'once more' : list.length + ' more times'}`
      : `Cited ${all.length === 1 ? 'once' : all.length + ' times'}`;
    box.appendChild(head);
    const max = o.max || 40;
    const ol = doc.createElement('ol');
    ol.className = 'tg-mentions-list';
    list.slice(0, max).forEach((m) => {
      const li = doc.createElement('li');
      const b = doc.createElement('button');
      b.type = 'button';
      b.className = 'tg-mention';
      b.title = 'Go there';
      if (m.where) {
        const w = doc.createElement('span');
        w.className = 'tg-mention-where';
        w.textContent = m.where;
        b.appendChild(w);
      }
      b.appendChild(lineOf(m, doc));
      b.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        // the paper may have been drawn again since the list was made: find the same citation now
        const now = m.mark.isConnected ? m.mark : (find(target.isConnected ? target : doc.getElementById(target.id), root)[all.indexOf(m)] || {}).mark;
        if (now && o.go) o.go(now);
      });
      li.appendChild(b);
      ol.appendChild(li);
    });
    box.appendChild(ol);
    if (list.length > max) {
      const more = doc.createElement('div');
      more.className = 'tg-mentions-more';
      more.textContent = `and ${list.length - max} more`;
      box.appendChild(more);
    }
    return box;
  }

  return { find, note, entryOf, ANCHOR };
});
