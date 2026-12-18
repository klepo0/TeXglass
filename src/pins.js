/*
 * The pin button: one place for everything pinned. A pin icon (in the toolbar of
 * the web viewer and the Overleaf panel; floating at the top of the VS Code
 * preview) shows how many things are pinned; a click opens the Pins tab (or a
 * list under the pin): My pins and Pin sets at the top. A row shows what was
 * pinned and where (Lemma 2.3 · §2) with the reader's note under it; a tap goes
 * there, and its … menu holds the rest (note, Add to set…, Move up / down, Unpin).
 * A pin set is a theme (Proof techniques, Exam revision): one pin can be in
 * several, and opening one lists it without changing the reader's pins.
 * "Read pinned items" shows only the pins (or a set), until Done (src/pick.js).
 * Pinning anything shows Pinned · Add note · Add to set… · Undo at the bottom.
 *
 *   const pins = TeXglassPins.attach({
 *     button,             // the pin button (a badge with the count is added to it)
 *     insight,            // TeXglassInsight.attach(...): it keeps the pins
 *     margin,             // optional: TeXglassMargin.attach(...), for text pinned from the
 *                         //   selection bar (call pins.refresh() from its onPins)
 *     jump(el),           // scroll to a block
 *     showPinned(),       // optional: show only the pinned items ("Read pinned items")
 *     readSet(name),      // optional: show only a pin set's items (TeXglassPins.readSet)
 *     pinMore(),          // optional: start pinning results (with nothing pinned yet)
 *     hideWhenEmpty,      // optional: hide the button while nothing is pinned (VS Code); or a
 *                         //   function, asked each time (the web viewer: Pins switched off)
 *     onSome(some),       // optional: told after each refresh whether anything is pinned
 *     onOpen(),           // optional: before the list opens (close other menus)
 *     root,               // optional: the document, for P (pin what is under the pointer)
 *     toc,                // optional: the contents list, to show how many pins each section holds
 *     keys,               // false: no P / J / K
 *     toast,              // false: no "Pinned · Add note · Add to set… · Undo" after a pin
 *     view(),             // optional: the view on screen when it is not the pins (What does
 *                         //   this use?, a shared view): { kind, title, note, items: [{ name, el }],
 *                         //   keep }, or null; the list then shows it (refresh() when it changes)
 *     viewAct(a, el),     // optional: its buttons: 'keep', 'done', 'away' (take el out)
 *   });
 *   pins.open(); pins.close(); pins.toggle(); pins.refresh();
 *
 * The side panel's Pins tab shows the same list: TeXglassPins.panel().
 *
 * Works in the browser (window.TeXglassPins) and in Node (require), for tests.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TeXglassPins = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

  /** The pin, drawn like the Notation tab's and the map's. */
  const ICON = '<svg class="tb-icon tg-pin-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 3h6l-.9 6.3L18 13.2V15H6v-1.8l3.9-3.9z M12 15v6" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" stroke-linecap="round"/></svg>';

  const ALONG = { uses: 'with what it uses', usedBy: 'with what uses it', both: 'with what it uses and what uses it' };

  /** One row's label: what was pinned. */
  function labelHtml(x) {
    const kind = x.kind;
    if (kind === 'text') return `<span class="tg-pins-quote">“${esc(x.name.length > 90 ? x.name.slice(0, 88) + '…' : x.name)}”</span>`;
    if (kind === 'notation') {
      return (x.tex ? `<span class="tg-pins-sym" data-sym="${esc(x.tex)}"><code>${esc(x.tex)}</code></span>` : '') +
        (x.code ? ` <code class="tg-pins-code">${esc(x.code)}</code>` : x.tex ? '' : `<code>${esc(x.name)}</code>`);
    }
    return `<span class="tg-pins-name">${esc(x.name)}</span>` + (x.note ? ` <span class="tg-pins-note">(${esc(x.note)})</span>` : '') +
      (ALONG[x.d] ? ` <span class="tg-pins-along">${ALONG[x.d]}</span>` : '');
  }

  const MORE = '<svg viewBox="0 0 16 16" aria-hidden="true"><g fill="currentColor"><circle cx="3" cy="8" r="1.5"/><circle cx="8" cy="8" r="1.5"/><circle cx="13" cy="8" r="1.5"/></g></svg>';

  /** What a row is called in a screen reader's words. */
  const whatOf = (x) => (x.kind === 'notation' ? (x.code || x.tex || x.name) : x.kind === 'text' ? 'the passage' : x.name);

  /**
   * One row: the item and where it is (Lemma 2.3 · §2), the reader's note under
   * it; a tap goes to it. Everything else is in its … menu.
   * o: { set (the set shown, or null: My pins), menuFor, editing, flash, first, last }
   */
  function rowHtml(x, o) {
    const what = whatOf(x);
    const memo = x.memo || '';
    const can = !!(x.el || x.placed);
    const open = o.menuFor === x.key;
    let html = `<div class="tg-pins-row${open ? ' tg-pins-row-open' : ''}" role="listitem" data-key="${esc(x.key)}">` +
      `<button type="button" class="tg-pins-go" data-pins-go="${esc(x.key)}"${can ? '' : ' disabled'} title="${can ? 'Go to it' : 'Not in this version of the document'}">` +
      `<span class="tg-pins-line">${labelHtml(x)}${x.where ? `<span class="tg-pins-where"> · ${esc(x.where)}</span>` : ''}</span>` +
      (memo && o.editing !== x.key ? `<span class="tg-pins-memo">${esc(memo)}</span>` : '') +
      '</button>' +
      `<button type="button" class="tg-pins-more" data-pins-more="${esc(x.key)}" aria-haspopup="menu" aria-expanded="${open}" title="Note, sets, order, unpin" aria-label="${esc('More for ' + what)}">${MORE}</button></div>`;
    if (o.editing === x.key) {
      html += `<div class="tg-pins-noteedit"><input type="text" class="tg-pins-memo-in" data-pins-memo-in="${esc(x.key)}" maxlength="200" placeholder="Why did you pin it?" aria-label="${esc('Note on ' + what)}" value="${esc(memo)}">` +
        `<button type="button" data-pins-act="note-save" data-key="${esc(x.key)}">Save</button></div>`;
    }
    if (open) {
      const sets = (x.sets || []).filter((n) => n !== o.set);
      html += `<div class="tg-pins-rowmenu" role="menu" aria-label="${esc('More for ' + what)}">` +
        (o.study && x.el && ['map', 'note'].map((id) => o.study.actions(x.el).find((a) => a[0] === id)).filter(Boolean)
          .map(([id, label]) => `<button type="button" role="menuitem" data-pins-study="${esc(id)}" data-key="${esc(x.key)}">${esc(label)}</button>`).join('') || '') +
        `<button type="button" role="menuitem" data-pins-memo="${esc(x.key)}">${memo ? 'Edit pin note' : 'Add pin note'}</button>` +
        `<span class="tg-pins-menu-dest" data-pins-destination="${esc(x.key)}"></span>` +
        (o.first ? '' : `<button type="button" role="menuitem" data-pins-move="-1" data-key="${esc(x.key)}">Move up</button>`) +
        (o.last ? '' : `<button type="button" role="menuitem" data-pins-move="1" data-key="${esc(x.key)}">Move down</button>`) +
        (o.set
          ? `<button type="button" role="menuitem" class="tg-pins-danger" data-pins-remove="${esc(x.key)}">Remove from this set</button>`
          : `<button type="button" role="menuitem" class="tg-pins-danger" data-pins-unpin="${esc(x.key)}">Unpin</button>`) +
        (sets.length ? `<p class="tg-pins-in">${o.set ? 'Also in' : 'In'} ${sets.map((n) => `<b>${esc(n)}</b>`).join(', ')}</p>` : '') +
        (o.flash ? `<p class="tg-pins-flash" role="status">${esc(o.flash)}</p>` : '') +
        '</div>';
    }
    return html;
  }

  /** My pins and Pin sets, always at the top: which one shows, and how many each has. */
  function topHtml(page, n, sets) {
    return '<div class="tg-pins-top" role="group" aria-label="Pins">' +
      `<button type="button" data-pins-page="mine" aria-pressed="${page === 'mine'}">My pins <span class="tg-pins-count">${n}</span></button>` +
      `<button type="button" data-pins-page="sets" aria-pressed="${page !== 'mine'}">Pin sets <span class="tg-pins-count">${sets}</span></button></div>`;
  }

  const READ_TITLE = 'Read only these: the rest of the document hides until Done; what is saved does not change';

  /**
   * The list's HTML: My pins (everything pinned), the pin sets, or one set.
   * o: { page ('mine' | 'sets' | 'set'), set (its name), sets (insight.pinSets()),
   *      showPinned, readSet, pinMore, menuFor, editing, flash, clearing, deleting,
   *      naming, search (show the search box), starter (a set that can be suggested) }
   */
  function listHtml(items, o) {
    o = o || {};
    const sets = o.sets || [];
    const page = o.page || 'mine';
    let html = topHtml(page, o.count != null ? o.count : items.length, sets.length);
    const rows = (list, set) => '<div class="tg-pins-list" role="list"' + (set ? ` aria-label="${esc(set)}"` : ' aria-label="My pins"') + '>' +
      list.map((x, i) => rowHtml(x, { set, study: o.study, menuFor: o.menuFor, editing: o.editing, flash: o.flash, first: i === 0, last: i === list.length - 1 })).join('') + '</div>';
    const search = o.search ? '<div class="tg-pins-tools"><input type="search" data-pins-search aria-label="Search pins" placeholder="Search pins"></div>' +
      '<p class="tg-pins-empty" data-pins-no-matches role="status" hidden>No pins match this search.</p>' : '';

    if (page === 'sets') {
      html += '<div class="tg-sets-page">';
      if (sets.length) {
        html += '<div class="tg-sets-list" role="list" aria-label="Pin sets">' + sets.map((x) =>
          `<button type="button" role="listitem" class="tg-sets-set" data-pins-open="${esc(x.name)}"><span class="tg-sets-name">${esc(x.name)}</span>` +
          `<span class="tg-sets-size" aria-label="${x.size} ${x.size === 1 ? 'item' : 'items'}">${x.size}</span><span class="tg-sets-go" aria-hidden="true">›</span></button>`).join('') + '</div>';
      } else {
        html += '<p class="tg-pins-empty">A pin set gathers pins on one theme, such as <i>Proof techniques</i> or <i>Exam revision</i>. One pin can be in several sets. ' +
          'Make a set here, or add a pin to one from its <b>…</b> menu.</p>';
      }
      html += o.naming
        ? '<form class="tg-sets-new" data-pins-newform><input type="text" maxlength="80" data-pins-newname placeholder="Name, e.g. Proof techniques" aria-label="New set name">' +
          '<button type="submit">Make set</button><button type="button" data-pins-act="new-cancel">Cancel</button></form>'
        : '<button type="button" class="tg-sets-starter" data-pins-act="new">+ New set</button>';
      if (o.starter && !sets.some((x) => x.name === o.starter)) {
        html += '<button type="button" class="tg-sets-starter" data-pins-starter title="A pin set of the paper’s main theorems with the definitions they rest on, in the paper’s order: change it as you like">+ Suggest a set: main results</button>';
      }
      return html + '</div>';
    }

    if (page === 'set') {
      html += '<div class="tg-pins-sethead">' +
        '<button type="button" class="tg-pins-back" data-pins-page="sets" aria-label="Back to all pin sets" title="All pin sets">‹</button>' +
        `<span class="tg-pins-setlabel">Set</span><strong class="tg-pins-settitle">${esc(o.set)}</strong><span class="tg-pins-count">${items.length}</span></div>`;
      if (!items.length) {
        html += '<p class="tg-pins-empty">Nothing in this set yet. In <b>My pins</b>, open a pin’s <b>…</b> menu and choose <b>Add to set…</b>.</p>';
      } else html += search + rows(items, o.set);
      html += '<div class="tg-pins-actions">' +
        (o.outlineSet && items.length ? '<button type="button" data-pins-act="outline-set">Make slides from this set…</button>' : '') +
        (items.some((x) => x.el || x.placed) && o.readSet ? `<button type="button" class="tg-pins-read" data-pins-act="read-set" title="${READ_TITLE}">Read pinned items</button>` : '') +
        (o.deleting
          ? '<span class="tg-pins-clear-ask">Delete this set? Its pins stay pinned.</span><button type="button" class="tg-pins-clear-yes" data-pins-act="delete-ok">Delete set</button><button type="button" data-pins-act="delete-cancel">Keep</button>'
          : '<button type="button" class="tg-pins-clear" data-pins-act="delete">Delete set</button>') +
        '<button type="button" data-pins-page="mine">Back to My pins</button></div>';
      return html;
    }

    if (!items.length) {
      return html + '<p class="tg-pins-empty"><b>Nothing pinned yet.</b> Tap the pin by a theorem, a proof or a numbered equation, or the pin on any preview. ' +
        'To pin a step of a proof, or any passage, select its text and tap <b>Pin</b>. On a keyboard, <kbd>P</kbd> pins what is under the pointer.</p>' +
        (o.pinMore ? '<div class="tg-pins-actions"><button type="button" data-pins-act="more">Pin results…</button></div>' : '');
    }
    html += search + rows(items, null);
    html += '<div class="tg-pins-actions">' +
      (o.showPinned && items.some((x) => x.kind !== 'notation') ? `<button type="button" class="tg-pins-read" data-pins-act="show" title="${READ_TITLE}">Read pinned items</button>` : '') +
      (o.destination ? '<span data-pins-destination-bulk></span>' : '') +
      (o.clearing
        ? `<span class="tg-pins-clear-ask">Unpin all ${items.length}?</span><button type="button" class="tg-pins-clear-yes" data-pins-act="clear-ok">Unpin all</button><button type="button" data-pins-act="clear-cancel">Keep</button>`
        : '<button type="button" class="tg-pins-clear" data-pins-act="clear" title="Unpin everything (your pin sets and notes stay)">Clear all</button>') +
      '</div>';
    return html;
  }

  /**
   * The list's HTML while a view is on screen that is not the reader's pins
   * (What does this use?, a search by use, a shared view): what it shows, and
   * its actions. v: { kind, title, note, items: [{ name, el, key }], keep, pins }.
   */
  function viewHtml(v) {
    const temp = v.kind === 'uses';
    let html = `<div class="tg-pins-head tg-pins-head-view"><strong>Showing</strong> <span class="tg-pins-count">${v.items.length}</span>` +
      `<span class="tg-pins-setname" title="${esc(v.title)}">${esc(v.title)}</span></div>`;
    html += `<p class="tg-pins-viewnote">${v.note ? `<b>${esc(v.note)}.</b> ` : ''}${temp ? 'A temporary set' : 'A view from a link'}: ` +
      `${v.pins ? `your ${v.pins} pin${v.pins === 1 ? '' : 's'} come${v.pins === 1 ? 's' : ''} back` : 'your pins are as they were'} when you leave it.</p>`;
    html += '<div class="tg-pins-list" role="list" aria-label="Shown now">';
    v.items.forEach((x, i) => {
      html += `<div class="tg-pins-row" role="listitem"><div class="tg-pins-main"><button type="button" class="tg-pins-go" data-pins-vgo="${i}" title="Go to it">${esc(x.name)}</button></div>` +
        (x.key ? `<span data-pins-destination="${esc(x.key)}"></span>` : '') +
        (temp ? `<button type="button" class="tg-pins-x" data-pins-vx="${i}" title="Take it out of this view (your pins stay as they are)" aria-label="Take ${esc(x.name)} out of this view">&times;</button>` : '') + '</div>';
    });
    html += '</div><div class="tg-pins-actions">' +
      (temp && v.items.some((x) => x.key) ? '<span data-pins-destination-bulk></span>' : '') +
      (!temp && v.keep ? '<button type="button" data-pins-act="view-keep" title="Pin these too, with the pins you have">Keep these pins</button>' : '') +
      `<button type="button" data-pins-act="view-done" title="Leave this view: back to the whole document and your own pins">${temp ? 'Done' : 'Dismiss'}</button></div>`;
    return html;
  }

  /** "§2.1": the numbered section an element is in (or its heading's words), from headings found once per fill. */
  function locator(doc) {
    const heads = Array.from(doc.querySelectorAll('h2, h3, h4, h5')).filter((h) => !h.closest('.title-block, .theorem, .proof, .toc-pane, .tg-pins-menu, .ref-popover, .insight-popover, .insight-dialog, .pick-handout'));
    return (el) => {
      if (!el || !heads.length) return '';
      let found = null;
      for (const h of heads) {
        if (h === el || h.contains(el)) { found = h; break; }
        if (h.compareDocumentPosition(el) & 4) found = h; else break;
      }
      if (!found) return '';
      const num = found.querySelector('.secnum');
      const n = num ? num.textContent.trim() : '';
      if (n) return '§' + n;
      const t = found.textContent.replace(/\s+/g, ' ').trim();
      return t.length > 24 ? t.slice(0, 22) + '…' : t;
    };
  }

  /**
   * The pin list's workings, in any element: the toolbar's list (attach) or the
   * side panel's Pins tab (panel). o: { insight, margin, jump(el), showPinned,
   * readSet(name), pinMore, done() (before a jump or an action: close the list),
   * placed() (after it is filled again: place the list), onPage(page) (My pins,
   * the pin sets or one set now shows) }.
   */
  function controller(el, o) {
    const insight = o.insight;
    const margin = o.margin || null;
    const doc = el.ownerDocument;
    let items = [];
    const done = () => { if (o.done) o.done(); };
    const has = (f) => typeof insight[f] === 'function';
    function texts() {
      try { return margin && margin.pinnedTexts ? margin.pinnedTexts() : []; } catch (e) { return []; }
    }
    const textName = (q) => String(q || '').replace(/\s+/g, ' ').trim();
    /** Everything pinned, in the reading order (the paper's where there is none), each with its note. */
    function allItems() {
      let out = [];
      try { out = insight.pinnedList(); } catch (e) { out = []; }
      for (const t of texts()) out.push({ key: 'text:' + t.id, kind: 'text', id: t.id, name: textName(t.quote), placed: t.placed, el: null });
      if (has('inReadingOrder')) {
        const byKey = new Map(out.map((x) => [x.key, x]));
        out = insight.inReadingOrder(out.map((x) => x.key)).map((k) => byKey.get(k));
      }
      return out;
    }
    /** A set's items; its passages named from the pinned ones (or the margin's notes). */
    function setItems(name) {
      let out = [];
      try { out = has('setItems') ? insight.setItems(name) : []; } catch (e) { out = []; }
      const byId = new Map(texts().map((t) => [t.id, t]));
      for (const x of out) {
        if (x.kind !== 'text') continue;
        // a saved passage stays usable after it is unpinned from My pins: its highlight is still there
        const t = byId.get(x.id) || (margin && margin.textOf ? margin.textOf(x.id) : null);
        x.name = t ? textName(t.quote) : 'A passage no longer pinned';
        x.placed = t ? t.placed : false;
      }
      return out;
    }
    /** Fill in what each row shows: the note, where it is, the sets it is in. */
    function dress(list) {
      const where = locator(doc);
      for (const x of list) {
        x.memo = has('pinNote') ? insight.pinNote(x.key) : '';
        const at = x.kind === 'text' ? (margin && margin.textElOf ? margin.textElOf(x.id) : null) : x.el;
        x.where = at && doc.contains(at) ? where(at) : '';
        x.sets = has('setsWith') ? insight.setsWith(x.key) : [];
      }
      return list;
    }

    let page = 'mine'; // 'mine' | 'sets' | 'set'
    let openSet = null; // the set shown on the 'set' page
    let menuFor = null; // the row whose … menu is open
    let editing = null; // the key whose note is being written
    let flash = ''; // what the row's menu last did ("Added to …")
    let clearing = false; // asking whether to unpin everything
    let deleting = false; // asking whether to delete the set shown
    let naming = false; // the new set's name box is open
    let query = '';
    function backTo(key, action) {
      if (!o.reopen) return undefined;
      const scroller = el.closest('.toc-pane') || el;
      const state = { page, openSet, query, top: scroller.scrollTop, scope: o.scope?.() };
      return () => {
        if (state.scope !== o.scope?.() || !o.reopen()) return;
        setPage(state.page, state.openSet);
        query = state.query;
        if (action === 'note') menuFor = key;
        const target = action === 'outline' ? '[data-pins-act="outline-set"]'
          : action === 'note' ? '[data-pins-study="note"]' + sel('data-key', key) : sel('data-pins-go', key);
        refill(target);
        scroller.scrollTop = state.top;
        if (!el.contains(doc.activeElement)) el.querySelector('button:not(:disabled)')?.focus({ preventScroll: true });
        return el.contains(doc.activeElement);
      };
    }
    const normalize = (str) => str.normalize('NFKC').toLowerCase();
    function setPage(p, set) {
      const was = page + ':' + openSet;
      page = p;
      openSet = p === 'set' ? set : null;
      menuFor = null; editing = null; clearing = false; deleting = false; naming = false; flash = '';
      if (was !== page + ':' + openSet) query = '';
      if (o.onPage) o.onPage(page);
    }

    function fillBulkDestination(place) {
      if (!place || !has('setDestination')) return;
      const filtering = !!query.trim();
      const rows = filtering ? items.filter((x) => matches(x)) : items;
      // the slot stays (empty while nothing matches), so the picker comes back with the matches
      place.replaceChildren();
      if (!rows.length) return;
      const collection = o.collectionDestination && o.collectionDestination(rows);
      const label = filtering ? 'Add these to…' : collection ? 'Add all to…' : 'Add all to set…';
      place.appendChild(insight.setDestination(rows.map((row) => row.key).filter(Boolean), {
        label,
        allWorkingPins: !filtering,
        collection,
        onResult(message) {
          // a save can redraw the list: say it in the new picker
          const current = el.querySelector('.tg-pins-actions .tg-set-feedback');
          if (!current) return;
          current.textContent = message;
          current.closest('.tg-set-choice').querySelector('select').focus({ preventScroll: true });
        },
      }));
    }
    function matches(x) {
      const terms = normalize(query.trim()).split(/\s+/);
      const fields = normalize([x.name, x.key, x.tex, x.code, x.note, x.memo, x.where].filter(Boolean).join(' '));
      return terms.every((term) => fields.includes(term));
    }
    function filterRows() {
      const keep = new Set(items.filter(matches).map((x) => x.key));
      for (const row of el.querySelectorAll('.tg-pins-row')) {
        row.hidden = !keep.has(row.dataset.key);
        // its note box and menu go with it
        for (let n = row.nextElementSibling; n && !n.classList.contains('tg-pins-row'); n = n.nextElementSibling) n.hidden = row.hidden;
      }
      const empty = el.querySelector('[data-pins-no-matches]');
      if (empty) empty.hidden = !!el.querySelector('.tg-pins-row:not([hidden])');
      el.classList.toggle('tg-pins-filtering', !!query.trim());
      if (page === 'mine') fillBulkDestination(el.querySelector('[data-pins-destination-bulk]'));
    }

    /** The view on screen when it is not the reader's pins (o.view(): the host's picker), or null. A set being read stays on its page. */
    let view = null;
    function viewNow() {
      let v = null;
      try { v = o.view ? o.view() : null; } catch (e) { v = null; }
      return v && v.items && v.kind !== 'set' ? v : null;
    }

    function fill() {
      view = viewNow();
      if (view) {
        items = [];
        const rows = has('setDestination') && has('keyOfEl')
          ? view.items.map((x) => ({ ...x, key: insight.keyOfEl(x.el) }))
          : view.items;
        el.innerHTML = viewHtml({ ...view, pins: count(), items: rows });
        for (const dest of el.querySelectorAll('[data-pins-destination]')) {
          dest.replaceWith(insight.setDestination([dest.dataset.pinsDestination], { compact: true }));
        }
        const bulk = el.querySelector('[data-pins-destination-bulk]');
        if (bulk && has('setDestination')) {
          const collection = o.collectionDestination && o.collectionDestination(rows.map((x) => ({ ...x, kind: 'result' })));
          bulk.replaceWith(insight.setDestination(rows.map((x) => x.key).filter(Boolean), {
            label: collection ? 'Add all to…' : 'Add all to set…', selfOnly: true, collection,
            onResult(message) {
              const current = el.querySelector('.tg-pins-actions .tg-set-feedback');
              if (!current) return;
              current.textContent = message;
              current.closest('.tg-set-choice').querySelector('select').focus({ preventScroll: true });
            },
          }));
        }
        return;
      }
      let sets = [];
      try { sets = has('pinSets') ? insight.pinSets() : []; } catch (e) { sets = []; }
      if (page === 'set' && !sets.some((x) => x.name === openSet)) setPage('sets');
      const mine = allItems();
      items = page === 'set' ? dress(setItems(openSet)) : page === 'mine' ? dress(mine) : [];
      if (menuFor && !items.some((x) => x.key === menuFor)) menuFor = null;
      if (editing && !items.some((x) => x.key === editing)) editing = null;
      if (!items.length) clearing = false;
      let starter = null;
      try { starter = page === 'sets' && insight.starterSet ? insight.starterSet() : null; } catch (e) { starter = null; }
      el.innerHTML = listHtml(items, {
        page, set: openSet, sets, count: mine.length,
        showPinned: !!o.showPinned, readSet: !!o.readSet, pinMore: !!o.pinMore, outlineSet: !!o.outlineSet,
        menuFor, editing, flash, clearing, deleting, naming, starter, study: o.study,
        search: items.length > 6, destination: has('setDestination'),
      });
      for (const dest of el.querySelectorAll('[data-pins-destination]')) {
        const key = dest.dataset.pinsDestination;
        dest.replaceWith(insight.setDestination([key], {
          compact: true,
          label: openSet ? 'Add to another set…' : 'Add to set…',
          onResult(message) {
            // the list was filled again by the change: say it in the menu now showing
            flash = message;
            const m = el.querySelector('.tg-pins-rowmenu');
            if (!m) return;
            let p = m.querySelector('.tg-pins-flash');
            if (!p) { p = doc.createElement('p'); p.className = 'tg-pins-flash'; p.setAttribute('role', 'status'); m.appendChild(p); }
            p.textContent = message;
          },
        }));
      }
      fillBulkDestination(el.querySelector('[data-pins-destination-bulk]'));
      const search = el.querySelector('[data-pins-search]');
      if (search) { search.value = query; if (query) filterRows(); }
      if (insight.renderSymbols) insight.renderSymbols(el);
    }
    /** Fill again, keeping the focus where it was (by what it does). */
    function refill(focusSel) {
      fill();
      if (o.placed) o.placed();
      const f = focusSel && el.querySelector(focusSel);
      if (f) { f.focus({ preventScroll: true }); if (f.select && f.tagName === 'INPUT' && f.type === 'text') f.select(); }
    }
    const sel = (attr, v) => `[${attr}="${String(v).replace(/["\\]/g, '\\$&')}"]`;

    // --- notes ---
    let quiet = false; // a change is being made here: the list is filled again after
    function saveMemo(input, refillAfter) {
      const key = input.dataset.pinsMemoIn;
      editing = null;
      menuFor = null;
      quiet = true;
      try { if (has('setPinNote')) insight.setPinNote(key, input.value); } finally { quiet = false; }
      if (refillAfter !== false && el.isConnected) refill(sel('data-pins-more', key));
    }

    // --- the reading order: Move up / Move down in a row's menu ---
    function moveBy(key, by) {
      const keys = items.map((x) => x.key);
      const i = keys.indexOf(key);
      const j = i + by;
      if (i < 0 || j < 0 || j >= keys.length) return;
      keys.splice(i, 1);
      keys.splice(j, 0, key);
      quiet = true;
      try {
        if (page === 'set') insight.orderSet(openSet, keys);
        else insight.setPinOrder(keys);
      } finally { quiet = false; }
      refill(sel('data-pins-move', by) + sel('data-key', key) + ', ' + sel('data-pins-more', key));
    }

    /** Unpin everything: results, equations, symbols and passages (the sets and notes stay). */
    function clearAll() {
      clearing = false;
      quiet = true;
      try {
        if (margin && margin.setPinnedTexts) margin.setPinnedTexts([]);
        if (has('unpinAll')) insight.unpinAll();
      } finally { quiet = false; }
      refill('button');
    }
    function unpinOne(key) {
      menuFor = null;
      if (key.startsWith('text:')) margin.unpinText(key.slice(5)); // refreshes the list through the margin's onPins
      else insight.unpinKey(key); // refreshes the list through onPins
      const next = el.querySelector('.tg-pins-more') || el.querySelector('button');
      if (next) next.focus({ preventScroll: true });
    }

    el.addEventListener('input', (e) => {
      if (!e.target.matches('[data-pins-search]')) return;
      query = e.target.value;
      filterRows();
    });
    el.addEventListener('submit', (e) => {
      const form = e.target.closest('[data-pins-newform]');
      if (!form) return;
      e.preventDefault();
      const input = form.querySelector('[data-pins-newname]');
      const name = input.value.trim();
      if (!name) { input.focus(); return; }
      quiet = true;
      let ok = false;
      try { ok = has('newSet') && insight.newSet(name); } finally { quiet = false; }
      if (!ok) { input.setCustomValidity('There is a set with this name already'); input.reportValidity(); input.setCustomValidity(''); return; }
      setPage('set', name.slice(0, 80));
      refill('.tg-pins-back');
    });

    el.addEventListener('click', (e) => {
      // a click elsewhere in the list closes a row's menu
      if (menuFor && !e.target.closest('.tg-pins-rowmenu, [data-pins-more]')) { menuFor = null; flash = ''; }
      // the view on screen (not the reader's pins)
      const vgo = e.target.closest('[data-pins-vgo]');
      if (vgo) { const x = view && view.items[+vgo.dataset.pinsVgo]; if (x && x.el) { done(); o.jump(x.el); } return; }
      const vx = e.target.closest('[data-pins-vx]');
      if (vx) {
        const x = view && view.items[+vx.dataset.pinsVx];
        if (x && o.viewAct) o.viewAct('away', x.el); // the host's onView fills the list again
        const next = el.querySelector('.tg-pins-x') || el.querySelector('button');
        if (next) next.focus({ preventScroll: true });
        return;
      }
      const va = e.target.closest('[data-pins-act^="view-"]');
      if (va) { if (o.viewAct) o.viewAct(va.dataset.pinsAct.slice(5)); return; }

      const pg = e.target.closest('[data-pins-page]');
      if (pg) {
        const p = pg.dataset.pinsPage;
        setPage(p);
        refill(sel('data-pins-page', p) + ':not(.tg-pins-back)');
        return;
      }
      const outline = e.target.closest('[data-pins-act="outline-set"]');
      if (outline && openSet && o.outlineSet) {
        const restoreSet = backTo(null, 'outline');
        o.outlineSet(openSet, outline, () => {
          if (outline.isConnected && outline.getClientRects().length) {
            outline.focus({ preventScroll: true });
            return true;
          }
          return restoreSet?.();
        });
        return;
      }
      const openBtn = e.target.closest('[data-pins-open]');
      if (openBtn) { setPage('set', openBtn.dataset.pinsOpen); refill('.tg-pins-back'); return; }
      if (e.target.closest('[data-pins-starter]')) {
        const name = insight.suggestStarter && insight.suggestStarter();
        if (name) setPage('set', name);
        refill('.tg-pins-back');
        return;
      }
      const study = e.target.closest('[data-pins-study]');
      if (study && o.study) {
        const x = items.find((it) => it.key === study.dataset.key);
        if (x?.el) {
          const action = study.dataset.pinsStudy;
          const back = backTo(x.key, action);
          done();
          o.study.run(action, x.el, back);
        }
        return;
      }
      const go = e.target.closest('[data-pins-go]');
      if (go) {
        const x = items.find((it) => it.key === go.dataset.pinsGo);
        if (!x) return;
        const onBack = backTo(x.key);
        if (has('visitPin')) insight.visitPin(x.key);
        if (x.kind === 'text') { if (margin && margin.goTo) { done(); margin.goTo(x.id, { onBack }); } }
        else if (x.el) { done(); o.jump(x.el, { onBack }); }
        return;
      }
      const more = e.target.closest('[data-pins-more]');
      if (more) {
        const key = more.dataset.pinsMore;
        menuFor = menuFor === key ? null : key;
        flash = '';
        refill(menuFor ? '.tg-pins-rowmenu [role="menuitem"]' : sel('data-pins-more', key));
        return;
      }
      const memo = e.target.closest('[data-pins-memo]');
      if (memo) { editing = memo.dataset.pinsMemo; menuFor = null; refill(sel('data-pins-memo-in', editing)); return; }
      const mv = e.target.closest('[data-pins-move]');
      if (mv) { moveBy(mv.dataset.key, +mv.dataset.pinsMove); return; }
      const un = e.target.closest('[data-pins-unpin]');
      if (un) { unpinOne(un.dataset.pinsUnpin); return; }
      const rm = e.target.closest('[data-pins-remove]');
      if (rm) {
        menuFor = null;
        quiet = true;
        try { insight.removeFromSet(openSet, [rm.dataset.pinsRemove]); } finally { quiet = false; }
        refill('.tg-pins-more, .tg-pins-back');
        return;
      }
      const act = e.target.closest('[data-pins-act]');
      if (act) {
        const a = act.dataset.pinsAct;
        if (a === 'note-save') { const input = el.querySelector(sel('data-pins-memo-in', act.dataset.key)); if (input) saveMemo(input); return; }
        if (a === 'clear') { clearing = true; refill('[data-pins-act="clear-cancel"]'); return; }
        if (a === 'clear-cancel') { clearing = false; refill('[data-pins-act="clear"]'); return; }
        if (a === 'clear-ok') { clearAll(); return; }
        if (a === 'delete') { deleting = true; refill('[data-pins-act="delete-cancel"]'); return; }
        if (a === 'delete-cancel') { deleting = false; refill('[data-pins-act="delete"]'); return; }
        if (a === 'delete-ok') {
          const name = openSet;
          setPage('sets');
          quiet = true;
          try { insight.deleteView(name); } finally { quiet = false; }
          refill('[data-pins-open], [data-pins-act="new"]');
          return;
        }
        if (a === 'new') { naming = true; refill('[data-pins-newname]'); return; }
        if (a === 'new-cancel') { naming = false; refill('[data-pins-act="new"]'); return; }
        done();
        if (a === 'show' && o.showPinned) o.showPinned();
        if (a === 'read-set' && o.readSet) o.readSet(openSet);
        if (a === 'more' && o.pinMore) o.pinMore();
      }
    });
    el.addEventListener('keydown', (e) => {
      const t = e.target;
      if (t.matches('.tg-pins-memo-in')) {
        if (e.key === 'Enter') { e.preventDefault(); saveMemo(t); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); const k = editing; editing = null; refill(sel('data-pins-more', k)); }
        return;
      }
      if (e.key === 'Escape' && (menuFor || naming || deleting || clearing)) {
        e.preventDefault();
        e.stopPropagation();
        const k = menuFor;
        menuFor = null; naming = false; deleting = false; clearing = false;
        refill(k ? sel('data-pins-more', k) : 'button');
      }
    });
    el.addEventListener('focusout', (e) => {
      // a note being written is kept when the focus leaves it (not when the list is filled again)
      const t = e.target;
      if (!(t.matches && t.matches('.tg-pins-memo-in') && t.isConnected && editing === t.dataset.pinsMemoIn)) return;
      // onto another button of the list: its click fills the list again (filling now would lose the click)
      const inside = e.relatedTarget && el.contains(e.relatedTarget);
      saveMemo(t, !inside);
    });
    // a row's menu closes on a tap elsewhere
    doc.addEventListener('pointerdown', (e) => {
      if (!menuFor || !el.isConnected) return;
      if (e.target.closest && el.contains(e.target)) return; // the list's own click handles it
      menuFor = null;
      flash = '';
      const menu = el.querySelector('.tg-pins-rowmenu');
      if (menu) { menu.previousElementSibling?.querySelector('.tg-pins-more')?.setAttribute('aria-expanded', 'false'); menu.remove(); }
      el.querySelector('.tg-pins-row-open')?.classList.remove('tg-pins-row-open');
    });

    /** How many things the reader has pinned. */
    function count() {
      let n = 0;
      try { n = insight.allPinCount ? insight.allPinCount() : insight.pinnedList().length; } catch (e) { n = 0; }
      return n + texts().length;
    }

    /** Fill again after a change elsewhere: a note being written keeps its text and focus. */
    function refresh() {
      if (quiet) return;
      const active = doc.activeElement;
      const inp = el.querySelector('.tg-pins-memo-in');
      const keep = inp && active === inp ? { key: inp.dataset.pinsMemoIn, value: inp.value } : null;
      const search = el.contains(active) && active.matches('[data-pins-search]') ? active : null;
      const inMenu = el.contains(active) && active.closest('.tg-pins-rowmenu');
      const study = inMenu && active.dataset.pinsStudy
        ? { act: active.dataset.pinsStudy, key: active.dataset.key }
        : null;
      const menuSelect = inMenu ? menuFor : null;
      fill();
      if (o.placed) o.placed();
      if (keep) {
        const again = el.querySelector(sel('data-pins-memo-in', keep.key));
        if (again) { again.value = keep.value; again.focus({ preventScroll: true }); }
      }
      if (search) {
        const again = el.querySelector('[data-pins-search]');
        if (again) {
          again.focus({ preventScroll: true });
          again.setSelectionRange(search.selectionStart, search.selectionEnd);
        }
      }
      if (study) {
        // Incoming notes redraw the menu, but must not move focus from Add note
        // (or Show on map) to the set picker.
        const action = el.querySelector(sel('data-pins-study', study.act) + sel('data-key', study.key));
        (action || el.querySelector(sel('data-pins-more', study.key)))?.focus({ preventScroll: true });
      } else if (menuSelect) el.querySelector('.tg-pins-rowmenu select')?.focus({ preventScroll: true });
    }
    return {
      fill,
      refresh,
      /** Start afresh: no note being written, no question open. */
      reset() { editing = null; clearing = false; deleting = false; naming = false; menuFor = null; flash = ''; },
      /** Everything pinned, in the reading order. */
      items: () => allItems(),
      count,
      /** Show My pins ('mine'), the pin sets ('sets') or a set ('set', name). */
      show(p, set) { setPage(p, set); fill(); if (o.placed) o.placed(); },
      page: () => page,
      openSet: () => openSet,
    };
  }

  function attach(opts) {
    const button = opts.button;
    const insight = opts.insight;
    if (!button || !insight || !insight.pinnedList) return null;
    const doc = button.ownerDocument;
    const win = doc.defaultView;

    if (!button.querySelector('.tg-pin-icon')) button.insertAdjacentHTML('afterbegin', ICON);
    const badge = doc.createElement('span');
    badge.className = 'tg-pins-badge';
    badge.setAttribute('aria-hidden', 'true');
    button.appendChild(badge);
    button.setAttribute('aria-haspopup', 'dialog');
    button.setAttribute('aria-expanded', 'false');

    const menu = doc.createElement('div');
    menu.className = 'tg-pins-menu';
    menu.setAttribute('role', 'dialog');
    menu.setAttribute('aria-label', 'Pinned');
    menu.hidden = true;
    doc.body.appendChild(menu);

    const margin = opts.margin || null;
    const has = (f) => typeof insight[f] === 'function';
    // pin sets carry the pinned passages too
    if (margin && margin.pinnedTextIds && margin.setPinnedTexts && has('setTextPins')) {
      insight.setTextPins({ get: () => margin.pinnedTextIds(), set: (ids) => margin.setPinnedTexts(ids), el: (id) => (margin.textElOf ? margin.textElOf(id) : null), go: (id) => margin.goTo(id) });
    }
    const list = controller(menu, {
      insight, margin, jump: opts.jump, showPinned: opts.showPinned, readSet: opts.readSet, pinMore: opts.pinMore, outlineSet: opts.outlineSet,
      view: opts.view, viewAct: opts.viewAct,
      done: () => close(), placed: () => place(), study: opts.study, scope: opts.scope, reopen: () => { open(); return true; },
    });

    function refreshBadge() {
      const n = list.count();
      badge.textContent = n ? String(n > 99 ? '99+' : n) : '';
      badge.hidden = !n;
      const name = opts.buttonName ? opts.buttonName() : 'Pinned';
      const label = n ? `${name}: ${n} ${n === 1 ? 'thing' : 'things'}` : `${name}: nothing yet`;
      button.setAttribute('aria-label', label);
      button.title = n ? `${label}. Click to see them all and jump to one` : 'Pinned: results, equations and symbols you pin gather here';
      button.classList.toggle('tg-pins-some', !!n);
      const some = !!n || !!(has('pinSets') && insight.pinSets().length);
      const hide = typeof opts.hideWhenEmpty === 'function' ? opts.hideWhenEmpty() : opts.hideWhenEmpty;
      if (hide) button.hidden = !some;
      else if (typeof opts.hideWhenEmpty === 'function') button.hidden = false;
      if (opts.onSome) opts.onSome(some);
    }

    function place() {
      if (menu.hidden) return;
      // a sheet at the bottom on a phone, or when the button is out of sight (in the "…" menu, now closed)
      const narrow = win.matchMedia && win.matchMedia('(max-width: 480px)').matches;
      const sheet = !!narrow || button.hidden || !button.getClientRects().length;
      menu.classList.toggle('tg-pins-sheet', sheet);
      if (sheet) { menu.style.left = ''; menu.style.top = ''; menu.style.right = ''; return; }
      const r = button.getBoundingClientRect();
      const w = menu.offsetWidth;
      const vw = doc.documentElement.clientWidth;
      menu.style.top = Math.round(r.bottom + 6) + 'px';
      menu.style.left = Math.round(Math.max(8, Math.min(r.right - w, vw - w - 8))) + 'px';
    }

    function open() {
      if (opts.onOpen) opts.onOpen();
      list.reset();
      list.fill();
      menu.hidden = false;
      button.setAttribute('aria-expanded', 'true');
      place();
      const first = menu.querySelector('.tg-pins-list button:not(:disabled)') || menu.querySelector('button:not(:disabled)');
      if (first) first.focus({ preventScroll: true });
    }
    function close(refocus) {
      if (menu.hidden) return;
      menu.hidden = true;
      button.setAttribute('aria-expanded', 'false');
      if (refocus && !button.hidden && button.offsetParent) button.focus({ preventScroll: true });
    }
    const toggle = () => (menu.hidden ? open() : close());

    // With a side panel, the pin opens its Pins tab (the same list, with the pin sets);
    // the list under the button is for hosts without one, or when the panel cannot show.
    button.addEventListener('click', (e) => {
      e.preventDefault();
      if (opts.openTab && menu.hidden && opts.openTab()) return;
      toggle();
    });
    doc.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !menu.hidden) { e.stopPropagation(); close(true); }
    }, true);
    doc.addEventListener('pointerdown', (e) => {
      if (!menu.hidden && !menu.contains(e.target) && !button.contains(e.target)) close();
    });
    win.addEventListener('resize', () => { if (!menu.hidden) place(); });

    // --- Pinned · Add note · Add to set… · Undo: shown as soon as one thing is pinned ---
    const toast = doc.createElement('div');
    toast.className = 'tg-pin-toast';
    toast.setAttribute('role', 'status');
    toast.hidden = true;
    doc.body.appendChild(toast);
    let toastKey = null;
    let toastSetsBefore = []; // the sets the pin was in already: Undo leaves it there
    let toastCreated = false; // a passage's highlight was made by this pin: Undo takes it away too
    let toastTimer = null;
    let toastHeld = false; // the pointer or the focus is in it: it stays
    const TOAST_MS = 8000;
    function hideToast() {
      clearTimeout(toastTimer);
      const had = toast.contains(doc.activeElement);
      toast.hidden = true;
      toastKey = null;
      toastHeld = false;
      if (had && doc.activeElement && doc.activeElement !== doc.body) doc.activeElement.blur();
    }
    function armToast(ms) {
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => { if (!toastHeld) hideToast(); else armToast(2000); }, ms || TOAST_MS);
    }
    function nameOfPin(key) {
      const x = list.items().find((it) => it.key === key);
      if (!x) return '';
      if (x.kind === 'text') { const t = x.name; return '“' + (t.length > 40 ? t.slice(0, 38) + '…' : t) + '”'; }
      return x.kind === 'notation' ? (x.code || x.tex || x.name) : x.name;
    }
    function showToast(key, status) {
      if (opts.toast === false) return;
      if (!status) { toastSetsBefore = has('setsWith') ? insight.setsWith(key) : []; toastCreated = false; }
      toastKey = key;
      const name = nameOfPin(key);
      toast.innerHTML = `<span class="tg-pin-toast-msg">${ICON}<span>Pinned${name ? ` <b>${esc(name)}</b>` : ''}${status ? ` · <span class="tg-pin-toast-status">${esc(status)}</span>` : ''}</span></span>` +
        '<span class="tg-pin-toast-acts">' +
        '<button type="button" data-toast="note">Add note</button>' +
        '<span data-toast-dest></span>' +
        '<button type="button" data-toast="undo">Undo</button>' +
        '<button type="button" class="tg-pin-toast-x" data-toast="close" aria-label="Close" title="Close">&times;</button></span>';
      const dest = toast.querySelector('[data-toast-dest]');
      if (has('setDestination')) {
        dest.replaceWith(insight.setDestination([key], {
          compact: true,
          onResult(message) { showToast(key, message); toast.querySelector('select')?.focus({ preventScroll: true }); },
        }));
      } else dest.remove();
      // over the larger map (a modal dialog sits above the page) when it is open
      const host = doc.querySelector('dialog[open]') || doc.body;
      if (toast.parentNode !== host) host.appendChild(toast);
      toast.hidden = false;
      toastShownAt = Date.now();
      armToast();
    }
    function toastNote() {
      const key = toastKey;
      const had = has('pinNote') ? insight.pinNote(key) : '';
      toast.innerHTML = `<form class="tg-pin-toast-note" data-toast-form><input type="text" maxlength="200" placeholder="Why did you pin it?" aria-label="${esc('Note on ' + (nameOfPin(key) || 'the pin'))}" value="${esc(had)}">` +
        '<button type="submit">Save</button><button type="button" class="tg-pin-toast-x" data-toast="close" aria-label="Close" title="Close">&times;</button></form>';
      const input = toast.querySelector('input');
      input.focus();
      clearTimeout(toastTimer);
    }
    // a tap elsewhere (the Pins tab, the next pin, the page) puts it away
    let toastShownAt = 0;
    doc.addEventListener('pointerdown', (e) => {
      if (toast.hidden || toast.contains(e.target) || Date.now() - toastShownAt < 600) return;
      hideToast();
    }, true);
    toast.addEventListener('pointerenter', () => { toastHeld = true; });
    toast.addEventListener('pointerleave', () => { toastHeld = false; });
    toast.addEventListener('focusin', () => { toastHeld = true; });
    toast.addEventListener('focusout', (e) => { if (!toast.contains(e.relatedTarget)) toastHeld = false; });
    toast.addEventListener('submit', (e) => {
      e.preventDefault();
      const input = toast.querySelector('input');
      if (!input || !toastKey) return;
      if (has('setPinNote')) insight.setPinNote(toastKey, input.value);
      const key = toastKey;
      showToast(key, input.value.trim() ? 'Note saved' : 'No note');
      toast.querySelector('[data-toast="undo"]')?.focus({ preventScroll: true });
    });
    toast.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); hideToast(); }
    });
    toast.addEventListener('click', (e) => {
      const b = e.target.closest('[data-toast]');
      if (!b) return;
      const a = b.dataset.toast;
      if (a === 'close') { hideToast(); return; }
      if (a === 'note') { toastNote(); return; }
      if (a === 'undo' && toastKey) {
        const key = toastKey;
        const created = toastCreated;
        hideToast();
        if (key.startsWith('text:')) {
          const id = key.slice(5);
          if (created && margin && margin.removeText) margin.removeText(id); // the highlight came with the pin
          else if (margin && margin.unpinText) margin.unpinText(id); // a highlight that was there stays
        } else insight.unpinKey(key);
        // and out of the sets it was just added to
        if (has('setsWith') && has('removeFromSet')) for (const name of insight.setsWith(key)) if (!toastSetsBefore.includes(name)) insight.removeFromSet(name, [key]);
      }
    });
    // one thing pinned: on the map, by a heading, from a preview, the Notation tab, P …
    if (has('onPinned')) insight.onPinned((key) => setTimeout(() => showToast(key), 0));
    // … or a passage, from the selection's bar (src/margin.js)
    doc.addEventListener('texglass:pinned', (e) => {
      const d = e.detail;
      if (d && d.key) setTimeout(() => { showToast(d.key); toastCreated = !!d.created; }, 0);
    });

    // --- the keyboard: P pins what is under the pointer (or selected), J / K step through the pins ---
    const root = opts.root || null;
    let hovered = null; // the block under the pointer, to pin with P
    const PINNABLE = '.theorem[id], .math-display, figure.float, .proof';
    if (root) {
      root.addEventListener('mouseover', (e) => { const t = e.target.closest && e.target.closest(PINNABLE); if (t) hovered = t; });
      root.addEventListener('mouseleave', () => { hovered = null; });
    }
    const typing = (el) => !!el && (el.isContentEditable || /^(TEXTAREA|SELECT)$/.test(el.tagName) ||
      (el.tagName === 'INPUT' && !/^(checkbox|radio|button|submit|reset|range|color|file|image)$/i.test(el.type)));
    let atKey = null; // fallback for hosts without pin set navigation
    function step(by) {
      const all = list.items().filter((x) => x.el || x.kind === 'text');
      if (!all.length) return false;
      const i = all.findIndex((x) => x.key === (insight.visitedPin ? insight.visitedPin() : atKey));
      const at = i < 0 ? (by > 0 ? 0 : all.length - 1) : (i + by + all.length) % all.length;
      const x = all[at];
      atKey = x.key;
      if (insight.visitPin) insight.visitPin(atKey);
      if (x.kind === 'text') { if (margin && margin.goTo) margin.goTo(x.id); } else opts.jump(x.el);
      if (opts.onStep) opts.onStep(x, at, all.length);
      return true;
    }
    function pinHere() {
      // a selection: what its bar's pin does
      const barPin = doc.querySelector('.tg-hlbar:not([hidden]) .tg-hlbar-pin');
      if (barPin) { barPin.click(); return true; }
      const focus = doc.activeElement && doc.activeElement.closest && doc.activeElement.closest(PINNABLE);
      const el = focus && root && root.contains(focus) ? focus : hovered && doc.contains(hovered) ? hovered : null;
      if (!el || !insight.togglePin) return false;
      // a proof and a result share a corner: the innermost block under the pointer wins
      insight.togglePin(el);
      return true;
    }
    if (opts.keys !== false) {
      doc.addEventListener('keydown', (e) => {
        if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
        if (typing(e.target) || doc.querySelector('dialog[open]')) return;
        const k = e.key;
        if (k === 'p' || k === 'P') { if (pinHere()) e.preventDefault(); return; }
        if (k === 'j' || k === 'J') { if (step(1)) e.preventDefault(); return; }
        if (k === 'k' || k === 'K') { if (step(-1)) e.preventDefault(); }
      });
    }

    // --- Contents: how many things are pinned in each section ---
    const toc = opts.toc || null;
    function tocBadges() {
      if (!toc) return;
      const links = Array.from(toc.querySelectorAll('a[data-id], a[href^="#"]'));
      for (const b of toc.querySelectorAll('.tg-toc-pins')) b.remove();
      if (!links.length) return;
      const els = [];
      for (const x of list.items()) {
        const el = x.kind === 'text' ? (margin && margin.textElOf ? margin.textElOf(x.id) : null) : x.el;
        if (el && doc.contains(el)) els.push(el);
      }
      if (!els.length) return;
      const depth = (a) => { const m = /toc-d(\d)/.exec((a.closest('li') || {}).className || ''); return m ? +m[1] : 0; };
      const heads = links.map((a) => ({ a, el: doc.getElementById(a.dataset.id || decodeURIComponent(a.getAttribute('href').slice(1))), d: depth(a) })).filter((h) => h.el);
      const after = (x, y) => !!(x.compareDocumentPosition(y) & 4); // y comes after x
      heads.forEach((h, i) => {
        let end = null;
        for (let j = i + 1; j < heads.length; j++) if (heads[j].d <= h.d) { end = heads[j].el; break; }
        const n = els.filter((el) => (el === h.el || after(h.el, el) || el.contains(h.el)) && !(end && (el === end || after(end, el)))).length;
        if (!n) return;
        const b = doc.createElement('span');
        b.className = 'tg-toc-pins';
        b.textContent = String(n);
        b.title = `${n} pinned in this section`;
        b.setAttribute('aria-label', `${n} pinned`);
        h.a.appendChild(b);
      });
    }
    let tocTimer = null;
    if (toc && typeof win.MutationObserver === 'function') new win.MutationObserver(() => { clearTimeout(tocTimer); tocTimer = setTimeout(tocBadges, 50); }).observe(toc, { childList: true });

    function refresh() {
      refreshBadge();
      if (!menu.hidden) list.refresh();
      clearTimeout(tocTimer);
      tocTimer = setTimeout(tocBadges, 50);
    }
    if (insight.onPins) insight.onPins(refresh);
    refreshBadge();
    tocTimer = setTimeout(tocBadges, 300);

    return { open, close, toggle, refresh, isOpen: () => !menu.hidden, menu };
  }

  // --- sets across papers (collections): pins from several papers in one list ---
  // (src/collections.js). The reader sees them as "sets across papers": the Pins
  // tab adds the pins of the open paper to one, and My library lists them all.

  /**
   * The sets across papers, each a fold with its items by paper. c: { names,
   * items(name), here (the open paper's key or null), open (the names of the sets
   * shown open), saved(paperKey) (an offline copy is on this device) }.
   */
  function collectionsListHtml(c) {
    let html = '<div class="tg-coll-list">';
    for (const x of c.names) {
      const items = c.items(x.name);
      html += `<details class="tg-coll" data-coll="${esc(x.name)}"${c.open.has(x.name) ? ' open' : ''}><summary>` +
        `<span class="tg-sets-name">${esc(x.name)}</span><span class="tg-coll-meta">${x.size} from ${x.papers} ${x.papers === 1 ? 'paper' : 'papers'}</span>` +
        `<button type="button" class="tg-sets-del" data-coll-del="${esc(x.name)}" title="Delete this set (the pins in the papers stay)" aria-label="${esc('Delete the set ' + x.name)}">&times;</button></summary>`;
      let paperKey = null;
      for (const it of items) {
        if (it.paper !== paperKey) {
          paperKey = it.paper;
          html += `<div class="tg-coll-paper${it.paper === c.here ? ' tg-coll-here' : ''}">${esc(it.title || it.arxiv || it.paper)}${it.paper === c.here ? ' <span class="tg-sets-now">open</span>' : ''}</div>`;
        }
        const can = it.paper === c.here || it.arxiv || it.gh || c.saved(it.paper);
        html += `<div class="tg-coll-row"><button type="button" class="tg-coll-go" data-coll-go="${esc(it.id)}"${can ? '' : ' disabled title="This paper is not on arXiv or GitHub, nor saved on this device: open it yourself"'}>` +
          `<span class="tg-pins-name">${esc(it.name || it.key)}</span>${it.note ? ` <span class="tg-pins-note">(${esc(it.note)})</span>` : ''}</button>` +
          `<button type="button" class="tg-sets-del" data-coll-x="${esc(it.id)}" title="Take it out of this set" aria-label="${esc('Take ' + (it.name || it.key) + ' out of ' + x.name)}">&times;</button></div>`;
      }
      html += '</details>';
    }
    return html + '</div>';
  }

  /**
   * Make a box drawn with collectionsListHtml work: fold state kept in o.open (a
   * Set of names), × takes an item out or deletes a set, a click on an item opens
   * it. o: { C ({ read(), write(list), open(item) }), Coll (TeXglassCollections),
   * open, refresh() (draw again), onOpen() (before an item opens) }.
   */
  function bindCollections(el, o) {
    el.addEventListener('toggle', (e) => {
      const d = e.target.closest && e.target.closest('details[data-coll]');
      if (!d) return;
      if (d.open) o.open.add(d.dataset.coll); else o.open.delete(d.dataset.coll);
    }, true);
    el.addEventListener('click', (e) => {
      const del = e.target.closest('[data-coll-del]');
      if (del) {
        e.preventDefault(); // not the details' toggle
        o.C.write(o.Coll.removeCollection(o.C.read(), del.dataset.collDel));
        o.refresh();
        return;
      }
      const x = e.target.closest('[data-coll-x]');
      if (x) {
        o.C.write(o.Coll.remove(o.C.read(), [x.dataset.collX]));
        o.refresh();
        return;
      }
      const go = e.target.closest('[data-coll-go]');
      if (go) {
        const it = o.Coll.byId(o.C.read(), go.dataset.collGo);
        if (it) {
          if (o.onOpen) o.onOpen();
          o.C.open(it);
        }
      }
    });
  }

  /**
   * The Pins tab's "Sets across papers" part: add the pins here to one; the sets
   * themselves are listed in My library (c.library opens it), or here when the
   * host has no library. c: { names, adding (the name box is open), count (pins
   * here that can go in), library (bool), and collectionsListHtml's fields }.
   */
  function collectionsHtml(c) {
    let html = '<div class="tg-sets-title">Sets across papers</div>';
    if (c.adding) {
      html += '<form class="tg-coll-add" data-coll-form>' +
        `<input class="tg-coll-name" type="text" list="tg-coll-names" maxlength="80" placeholder="Set, e.g. Talk at the seminar" aria-label="Add the pins to this set across papers" value="${esc(c.adding === true ? (c.names[0] ? c.names[0].name : '') : c.adding)}">` +
        `<datalist id="tg-coll-names">${c.names.map((x) => `<option value="${esc(x.name)}">`).join('')}</datalist>` +
        '<button type="submit">Add</button><button type="button" data-coll-act="cancel">Cancel</button></form>';
    } else if (c.count) {
      html += `<button type="button" class="tg-sets-starter tg-coll-addbtn" data-coll-act="add" title="Put the results, equations, figures and proofs pinned in this paper (with their notes) in a set that gathers pins from several papers: for a talk or a literature review">+ Add the ${c.count} ${c.count === 1 ? 'pin' : 'pins'} here to a set across papers…</button>`;
    }
    if (!c.names.length) {
      return html + '<p class="tg-sets-empty">A set across papers gathers pins from several papers in one list, for a talk or a literature review. Pin things in a paper, add them to a set across papers, then do the same in the next paper.</p>';
    }
    if (c.library) {
      const n = c.names.length;
      return html + `<p class="tg-sets-empty tg-coll-summary">${n === 1 ? `One set across papers: “${esc(c.names[0].name)}”.` : `${n} sets across papers.`} ` +
        '<button type="button" class="link-button tg-coll-library" data-coll-act="library" title="See, open and tidy your sets across papers, with the sets of every paper and your saved papers">Open in My library</button></p>';
    }
    return html + collectionsListHtml(c);
  }

  /**
   * Fill the side panel's Pins tab (TeXglassInsight.sidePanel's pinsTab): My pins
   * and Pin sets at the top, the list under them as the toolbar's pin shows it,
   * and on the Pin sets page the collections across papers.
   *   TeXglassPins.panel({ body, insight, margin, jump(el), showPinned(), readSet(name), pinMore(), onJump(), collections }) → { show(), hide(), refresh() }
   * collections (optional, the web viewer): pins gathered from several papers, see fillColl.
   */
  function panel(opts) {
    const body = opts.body;
    const insight = opts.insight;
    if (!body || !insight || !insight.pinSets || !insight.pinnedList) return null;
    const doc = body.ownerDocument;
    body.innerHTML = '<div class="tg-pins-panel"></div><div class="tg-coll-part" hidden></div>';
    const listEl = body.children[0];
    const collEl = body.children[1];
    let shown = false;
    const list = controller(listEl, {
      insight, margin: opts.margin, jump: opts.jump, showPinned: opts.showPinned, readSet: opts.readSet, pinMore: opts.pinMore, outlineSet: opts.outlineSet,
      view: opts.view, viewAct: opts.viewAct,
      done: () => { if (opts.onJump) opts.onJump(); }, study: opts.study, scope: opts.scope, reopen: opts.reopen,
      onPage: () => fillColl(),
      collectionDestination,
    });

    // collections (opts.collections: { read(), write(list), here() (the open paper:
    // { paper, title, arxiv, gh } or null), saved(paperKey), open(item), library()
    // (opens My library, which lists the sets; without it they are listed here) }), with
    // TeXglassCollections for the list's workings
    const C = opts.collections;
    const Coll = C && (doc.defaultView || {}).TeXglassCollections;
    let adding = false;
    const openColl = new Set();
    /** The pins here that can go in a collection: results, equations, figures, proofs. */
    const isCollectable = (x) => x.key && x.el && x.kind !== 'notation' && x.kind !== 'text';
    const collectable = () => list.items().filter(isCollectable);
    function collectionDestination(rows) {
      const here = C && Coll && C.here();
      const items = rows.filter(isCollectable);
      if (!here || !items.length) return null;
      return {
        names: () => Coll.names(C.read()).map((entry) => entry.name),
        add: (name) => C.here()?.paper === here.paper && addCollection(name, items),
      };
    }
    function addCollection(name, rows) {
      const here = C.here();
      if (!name || !here || !rows.length) return false;
      const items = rows.map((x) => Object.assign({
        key: x.key, name: x.note ? `${x.name} (${x.note})` : x.name,
        note: x.memo ?? insight.pinNote?.(x.key) ?? '',
      }, here));
      C.write(Coll.add(C.read(), name, items));
      adding = false;
      openColl.add(name.replace(/\s+/g, ' ').slice(0, 80));
      fillColl();
      return true;
    }
    function fillColl() {
      if (!C || !Coll) return;
      // the collections belong with the pin sets: on that page only
      collEl.hidden = !shown || list.page() !== 'sets' || !!listEl.querySelector('.tg-pins-head-view');
      if (collEl.hidden) return;
      const here = C.here();
      const cur = C.read();
      const count = here ? collectable().length : 0;
      if (!count && adding) adding = false;
      collEl.innerHTML = collectionsHtml({
        names: Coll.names(cur), items: (n) => Coll.items(cur, n), here: here && here.paper,
        adding, count, open: openColl, saved: (k) => !!(C.saved && C.saved(k)), library: !!C.library,
      });
      if (adding) {
        const input = collEl.querySelector('.tg-coll-name');
        if (input) { input.focus({ preventScroll: true }); input.select(); }
      }
    }
    if (C && Coll) {
      bindCollections(collEl, { C, Coll, open: openColl, refresh: fillColl, onOpen: opts.onJump });
      collEl.addEventListener('submit', (e) => {
        e.preventDefault();
        const input = collEl.querySelector('.tg-coll-name');
        if (input) addCollection(input.value.trim(), collectable());
      });
      collEl.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && adding) { e.stopPropagation(); adding = false; fillColl(); }
      });
      collEl.addEventListener('click', (e) => {
        const act = e.target.closest('[data-coll-act]');
        if (!act) return;
        if (act.dataset.collAct === 'library') { if (C.library) C.library(); return; }
        adding = act.dataset.collAct === 'add';
        fillColl();
      });
    }

    function fill() {
      if (!shown) return;
      const scroller = body.closest('.toc-pane') || body;
      const keep = scroller.scrollTop;
      list.refresh();
      fillColl();
      scroller.scrollTop = keep;
    }
    if (insight.onPins) insight.onPins(fill);

    return {
      show() { shown = true; list.reset(); fill(); },
      hide() { shown = false; },
      refresh: fill,
      /** Show My pins ('mine'), the pin sets ('sets') or one set ('set', name). */
      page(p, set) { list.show(p, set); fillColl(); },
    };
  }

  /**
   * What the toolbar's pin does where there is a side panel: a click shows the
   * Pins tab (opening the panel if it is closed), a second click goes back to
   * the tab that was showing, or closes the panel if the pin opened it.
   *   TeXglassPins.tabOpener({ side (TeXglassInsight.sidePanel), shown() (the panel is
   *     showing), setShown(on) (show or hide it; false when it cannot show) }) → openTab()
   */
  function tabOpener(o) {
    let back = null; // { tab, closed }: where the pin came from
    return function openTab() {
      const side = o.side;
      if (!side || !side.show || !side.tab) return false;
      if (o.shown() && side.tab() === 'pins') {
        if (back && !back.closed && back.tab !== 'pins') side.show(back.tab);
        else o.setShown(false);
        back = null;
        return true;
      }
      const closed = !o.shown();
      const tab = side.tab();
      if (closed && o.setShown(true) === false) return false;
      side.show('pins');
      if (side.tab() !== 'pins' || !o.shown()) {
        if (closed) o.setShown(false);
        return false;
      }
      back = { tab, closed };
      return true;
    };
  }

  // --- the study sheet (Read pinned items) and Share links ---------------------------

  /** The pins as Read pinned items lists them: [{ el, name, note }] in the reading order (not Notation rows). */
  function sheet(insight, margin) {
    if (!insight || !insight.pinnedList) return [];
    let items = [];
    try { items = insight.pinnedList().filter((x) => x.kind !== 'notation'); } catch (e) { items = []; }
    const texts = margin && margin.pinnedTexts ? margin.pinnedTexts() : [];
    for (const t of texts) {
      // a passage over several paragraphs: the first is where it goes, the rest come with it
      const els = margin.textElsOf ? margin.textElsOf(t.id) : [margin.textElOf ? margin.textElOf(t.id) : null];
      items.push({ key: 'text:' + t.id, kind: 'text', name: '“' + clip(t.quote) + '”', el: els[0] || null, more: els.slice(1) });
    }
    const byKey = new Map(items.map((x) => [x.key, x]));
    const keys = insight.inReadingOrder ? insight.inReadingOrder(items.map((x) => x.key)) : items.map((x) => x.key);
    return keys.map((k) => byKey.get(k)).filter((x) => x && x.el).map((x) => ({ el: x.el, more: x.more || [], name: x.name, note: insight.pinNote ? insight.pinNote(x.key) : '', key: x.key }));
  }
  const clip = (q) => { const t = String(q).replace(/\s+/g, ' ').trim(); return t.length > 70 ? t.slice(0, 68) + '…' : t; };

  /**
   * What a Share link adds to Read pinned items (src/share.js): r the reading order,
   * n the notes, s the pin set showing. texts: margin.sharedTexts() as they go in
   * the link (their place there names them: 't<i>').
   */
  function shareFields(insight, texts) {
    const ref = new Map((texts || []).map((t, i) => ['text:' + t.id, 't' + i]));
    const keys = (insight.pinEntries ? insight.pinEntries().map((e) => e[0]) : []).concat(Array.from(ref.keys()));
    const out = { r: [], n: {} };
    if (insight.hasPinOrder && insight.hasPinOrder()) out.r = insight.inReadingOrder(keys).map((k) => ref.get(k) || k);
    for (const k of keys) { const n = insight.pinNote ? insight.pinNote(k) : ''; if (n) out.n[ref.get(k) || k] = n; }
    const set = insight.activeSet && insight.activeSet();
    if (set && insight.setIsOn(set)) out.s = set;
    return out;
  }

  /**
   * The study sheet of a view that came in a link: [{ el, name, note }].
   * how: { elOf(key), textEl(t) or textEls(t) (every block it runs through), nameOf(key) }.
   */
  function sharedSheet(v, how) {
    const refs = v.p.map((e) => e[0]).concat(v.t.map((t, i) => 't' + i));
    const order = (v.r || []).concat(refs.filter((r) => !(v.r || []).includes(r)));
    const out = [];
    for (const r of order) {
      const m = /^t(\d+)$/.exec(r);
      const t = m ? v.t[+m[1]] : null;
      const els = t ? (how.textEls ? how.textEls(t) : [how.textEl(t)]) : [how.elOf(r)];
      const el = els[0];
      if (el) out.push({ el, more: els.slice(1).filter(Boolean), name: t ? '“' + clip(t.q) + '”' : how.nameOf(r), note: (v.n || {})[r] || '' });
    }
    return out;
  }

  /**
   * Read a pin set (Read pinned items on its page in the Pins tab) without
   * touching the reader's pins: only its items show, in its order with their
   * notes, until Done. False when nothing in it is in this document.
   */
  function readSet(picker, insight, margin, name) {
    if (!picker || !picker.showShared || !insight || !insight.setItems) return false;
    const rows = () => {
      const quotes = new Map((margin && margin.pinnedTexts ? margin.pinnedTexts() : []).map((t) => [t.id, t.quote]));
      const quoteOf = (id) => quotes.get(id) || (margin && margin.textOf ? (margin.textOf(id) || {}).quote : '') || '';
      const out = [];
      for (const x of insight.setItems(name)) {
        if (x.kind === 'notation') continue;
        let els = [x.el];
        if (x.kind === 'text') els = margin && margin.textElsOf ? margin.textElsOf(x.id) : [margin && margin.textElOf ? margin.textElOf(x.id) : null];
        if (!els || !els[0]) continue;
        out.push({
          el: els[0], more: els.slice(1).filter(Boolean), key: x.key,
          name: x.kind === 'text' ? '“' + clip(quoteOf(x.id)) + '”' : x.name,
          note: insight.pinNote ? insight.pinNote(x.key) : '',
        });
      }
      return out;
    };
    return picker.showShared({
      kind: 'set', title: name,
      items: () => rows().flatMap((r) => [r.el].concat(r.more)),
      sheet: rows,
      hasOrder: () => true,
    });
  }

  /**
   * What a picker (src/pick.js) shows when it is not the reader's pins, as the
   * pin list's view() takes it: the results, equations and figures in it, by name.
   */
  function viewOf(picker) {
    const v = picker && picker.view ? picker.view() : null;
    if (!v) return null;
    const Pick = typeof TeXglassPick !== 'undefined' ? TeXglassPick : null;
    const named = (el) => el.classList.contains('theorem') || (Pick && Pick.isNumberedDisplay(el)) || el.matches('figure.float');
    const nameOf = (el) => {
      if (el.matches('figure.float')) { const h = el.querySelector('.caption-head'); return h ? h.textContent.replace(/[.:]\s*$/, '').trim() : 'Figure'; }
      return Pick ? Pick.nameOf(el) : (el.textContent || '').trim().slice(0, 40);
    };
    return Object.assign({}, v, { items: v.els.filter(named).map((el) => ({ el, name: nameOf(el) })) });
  }
  /** The view's buttons in the pin list: 'keep', 'done', 'away' (take el out). */
  function viewAct(picker, a, el) {
    if (!picker) return;
    if (a === 'keep') picker.keepView();
    else if (a === 'done') picker.stop();
    else if (a === 'away') picker.takeAway(el);
  }

  return { attach, panel, tabOpener, listHtml, collectionsListHtml, bindCollections, readSet, sheet, shareFields, sharedSheet, viewOf, viewAct, ICON };
});
