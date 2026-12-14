'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
let chromium, webkit;
try { ({ chromium, webkit } = require('playwright')); } catch (e) { /* optional */ }

const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json' };
const lines = Array.from({ length: 38 }, (_, i) => 'Intervening paragraph ' + i + ' to push the result down.\n\n').join('');
const TEX = '\\documentclass{article}\n\\newtheorem{theorem}{Theorem}\n\\newcommand{\\Bound}{x^2}\n\\begin{document}\n' +
  '\\section{Warmup}\nFirst recorded line.\\marginpar{Author reminder.}\\todo{Author todo.}\n\n' +
  'Colored passage only.\n\nInk anchor.\n\nThe old prefix kept its ending.\n\n' + lines +
  '\\section{Reliability}\n\\begin{theorem}[Stable bound] Second recorded line.\\end{theorem}\n\n' + lines + '\\end{document}';
const RECORDS = [
  { id: 'two', note: 'Check the error in the final estimate.', anchor: { quote: 'Second recorded line.' } },
  { id: 'one', note: 'Context for the opening argument.', anchor: { quote: 'First recorded line.' } },
  { id: 'lost', note: 'This question outlived the old draft.', anchor: { quote: 'Deleted proposition.', prefix: 'The old prefix', suffix: ' kept its ending.' } },
  { id: 'ink', ink: { w: 30, h: 20, d: 'M0 0l20 12' }, anchor: { quote: 'Ink anchor.' } },
  { id: 'highlight', color: 'green', pin: true, anchor: { quote: 'Colored passage only.' } },
];

async function withReader(t, opts, fn, { tex = TEX, records = RECORDS, engine = chromium, query = '' } = {}) {
  let browser;
  try { browser = await engine.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ serviceWorkers: 'block', ...opts });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('http://texglass.test/**', (route) => {
      const name = new URL(route.request().url()).pathname.slice(1) || 'index.html';
      const file = path.join(ROOT, name);
      if (!fs.existsSync(file) || name === 'sw.js') return route.fulfill({ status: 404, body: '' });
      return route.fulfill({ body: fs.readFileSync(file), contentType: TYPES[path.extname(file)] || 'application/octet-stream' });
    });
    await page.route(/^https?:\/\/(?!texglass\.test)/, (route) => route.fulfill({ status: 503, body: '' }));
    await page.goto('http://texglass.test/index.html' + query);
    await page.waitForSelector('#preview h1, #preview h2');
    await page.setInputFiles('#file-input', { name: 'reading-notes.tex', mimeType: 'text/x-tex', buffer: Buffer.from(tex) });
    await page.locator('#preview .theorem').first().waitFor({ state: 'attached' });
    await page.evaluate((notes) => window.TeXglassViewer.margin().setAnnotations(notes), records);
    if (!(await page.getByRole('button', { name: 'All my notes', exact: true }).isVisible())) {
      await page.getByRole('button', { name: /^Show the margin \(/ }).click();
    }
    await page.getByRole('button', { name: 'All my notes', exact: true }).click();
    const notebook = page.getByRole('region', { name: 'All my notes' });
    await notebook.waitFor();
    await fn(page, notebook);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
}

test('phone: browse reading notes in paper order, search, and go back to the passage', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  await withReader(t, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }, async (page, notebook) => {
    const rows = notebook.getByRole('listitem');
    assert.equal(await rows.count(), 4);
    assert.match(await rows.nth(0).textContent(), /Warmup.*opening argument/s);
    assert.equal(await rows.nth(1).getByRole('img', { name: 'Handwritten note' }).count(), 1);
    assert.match(await rows.nth(2).textContent(), /Theorem 1.*Reliability.*final estimate/s);
    assert.match(await rows.nth(3).textContent(), /Passage not found.*outlived the old draft/s);
    assert.equal(await rows.nth(3).getByRole('button', { name: /Go to passage/ }).count(), 0, 'fallback to surrounding words does not enable a jump');
    assert.doesNotMatch(await notebook.textContent(), /Author reminder|Author todo|Colored passage only/);
    const search = notebook.getByRole('searchbox', { name: 'Search my notes' });
    for (const q of ['estimate', 'THEOREM 1', 'reliability', 'Second recorded']) {
      await search.fill(q);
      assert.equal(await rows.count(), 1, q);
      assert.match(await rows.first().textContent(), /final estimate/, q);
    }
    await search.fill('no such note');
    assert.match(await notebook.getByRole('status').textContent(), /No notes match/);
    await search.fill('reliability');
    await rows.first().getByRole('button', { name: /Go to passage/ }).tap();
    await notebook.waitFor({ state: 'hidden' });
    await page.waitForFunction(() => {
      const pane = document.getElementById('preview-pane').getBoundingClientRect();
      const result = document.querySelector('#preview .theorem').getBoundingClientRect();
      return result.bottom > pane.top && result.top < pane.bottom;
    });
    assert.equal(await page.evaluate(() => document.querySelector('.tg-margin').classList.contains('tg-margin-folded')), true);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
    assert.deepEqual(await page.evaluate(() => window.TeXglassViewer.margin().notes().map((a) => [a.id, !!a.pin])), RECORDS.map((a) => [a.id, !!a.pin]));
  });
});

test('desktop: the list stays open beside the passage it jumps to, and keyboard can return to This passage', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  await withReader(t, { viewport: { width: 1280, height: 800 } }, async (page, notebook) => {
    const search = notebook.getByRole('searchbox', { name: 'Search my notes' });
    await search.fill('estimate');
    assert.equal(await notebook.getByRole('listitem').count(), 1);
    await search.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.noteJump), 'two');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => {
      const pane = document.getElementById('preview-pane').getBoundingClientRect();
      const result = document.querySelector('#preview .theorem').getBoundingClientRect();
      return result.bottom > pane.top && result.top < pane.bottom;
    });
    assert.equal(await notebook.isVisible(), true, 'the list stays open on a wide screen');
    assert.equal(await search.inputValue(), 'estimate', 'and keeps the search');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.noteJump), 'two', 'focus stays on the row');
    // Searching shows and hides the rows drawn once, and a redraw of the margin keeps them.
    const before = await page.evaluate(() => { window.__row = document.querySelector('[data-note-jump="one"]').closest('li'); return window.__row.hidden; });
    assert.equal(before, true);
    await search.fill('');
    await page.evaluate(() => window.TeXglassViewer.margin().refresh());
    assert.equal(await page.evaluate(() => document.querySelector('[data-note-jump="one"]').closest('li') === window.__row && !window.__row.hidden), true);
    assert.equal(await notebook.getByRole('listitem').count(), 4);
    await search.fill('opening');
    await page.getByRole('button', { name: 'This passage', exact: true }).focus();
    await page.keyboard.press('Enter');
    await notebook.waitFor({ state: 'hidden' });
    assert.equal(await page.getByRole('button', { name: 'This passage', exact: true }).getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('.tg-mcard-par').filter({ hasText: 'Author reminder' }).isVisible(), true);
    assert.equal(await page.locator('.tg-mcard-todo').filter({ hasText: 'Author todo' }).isVisible(), true);
    await page.getByRole('button', { name: 'All my notes', exact: true }).click();
    await search.fill('opening');
    const other = '\\documentclass{article}\\begin{document}\\section{Other paper} An author note.\\marginpar{Other reminder.}\\end{document}';
    await page.setInputFiles('#file-input', { name: 'different-paper.tex', mimeType: 'text/x-tex', buffer: Buffer.from(other) });
    await page.locator('#preview h2', { hasText: 'Other paper' }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'This passage', exact: true }).getAttribute('aria-pressed'), 'true');
    await page.getByRole('button', { name: 'All my notes', exact: true }).click();
    assert.equal(await search.inputValue(), '');
    assert.match(await notebook.getByRole('status').textContent(), /No reading notes yet/);
  });
});

for (const [name, engine] of [['Chromium phone', chromium], ['WebKit phone', webkit]]) {
  test(name + ': All my notes: Delete asks on the button, keeps reading position and search, preserve attached pin and highlight', { skip: !engine && 'Playwright is not installed' }, async (t) => {
    const records = RECORDS.map((a) => a.id === 'one' ? { ...a, color: 'yellow', pin: true } : a);
    await withReader(t, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }, async (page, notebook) => {
      const search = notebook.getByRole('searchbox', { name: 'Search my notes' });
      const active = () => page.evaluate(() => document.activeElement.dataset.noteDelete);
      const stored = () => page.evaluate(() => JSON.parse(Object.entries(localStorage).find(([k]) => k.startsWith('texglass:notes:'))[1]));
      const pos = () => page.locator('#preview-pane').evaluate((el) => el.scrollTop);
      const initialPos = await pos();
      let dialogs = 0;
      page.on('dialog', (dialog) => { dialogs++; dialog.dismiss().catch(() => {}); });
      const status = () => notebook.getByRole('status').textContent();
      const lost = notebook.locator('[data-note-delete="lost"]');
      const attached = notebook.locator('[data-note-delete="one"]');
      const ink = notebook.locator('[data-note-delete="ink"]');
      assert.match(await lost.getAttribute('aria-label'), /^Delete note: This question outlived/);
      assert.equal(await ink.getAttribute('aria-label'), 'Delete note: Handwritten note');
      // first tap asks on the button itself (VS Code's webview shows no confirm())
      await lost.tap();
      assert.equal(await lost.textContent(), 'Delete note?');
      assert.match(await status(), /^Choose Delete note\? again to delete this reading note\.$/);
      assert.equal(await lost.count(), 1);
      // asking about another note takes the first question back
      await ink.tap();
      assert.equal(await lost.textContent(), 'Delete');
      assert.match(await lost.getAttribute('aria-label'), /^Delete note: This question outlived/);
      await lost.tap();
      assert.equal(await ink.textContent(), 'Delete');
      await lost.tap();
      assert.equal(await lost.count(), 0, 'missing-passage note can be removed');
      assert.equal(await active(), 'two', 'focus moves to the previous visible note');

      await search.fill('opening argument');
      assert.equal(await notebook.getByRole('listitem').count(), 1);
      await attached.press('Enter');
      assert.match(await attached.getAttribute('aria-label'), /Its highlight or pin will stay\.$/);
      await attached.press('Enter');
      assert.equal(await search.inputValue(), 'opening argument');
      assert.equal(await search.evaluate((el) => el === document.activeElement), true);
      assert.match(await status(), /No notes match/);
      const retained = (await stored()).notes.find((a) => a.id === 'one');
      assert.equal(retained.color, 'yellow');
      assert.equal(retained.pin, true);
      assert.equal(retained.note, undefined);
      assert.equal((await stored()).deleted.one, undefined, 'the annotation survives; only the note is removed');

      await search.fill('');
      const shownStatus = await status();
      // the question goes away by itself, and the status shows the count again
      await ink.tap();
      assert.match(await status(), /^Choose Delete note/);
      await page.waitForFunction(() => document.querySelector('[data-note-delete="ink"]').textContent === 'Delete', null, { timeout: 6000 });
      assert.equal(await status(), shownStatus);
      assert.equal(await ink.getAttribute('aria-label'), 'Delete note: Handwritten note');
      // a held Enter (repeated keydowns) asks but does not delete
      await ink.focus();
      await page.keyboard.down('Enter');
      await page.keyboard.down('Enter');
      await page.keyboard.down('Enter');
      await page.keyboard.up('Enter');
      assert.equal(await ink.count(), 1, 'holding Enter does not answer the question');
      assert.equal(await ink.textContent(), 'Delete note?');
      // blur takes the question back too
      await search.focus();
      assert.equal(await ink.textContent(), 'Delete');
      assert.equal(await status(), shownStatus);
      await ink.focus();
      await page.keyboard.press('Enter');
      await page.keyboard.press('Enter');
      assert.equal(await ink.count(), 0);
      assert.equal(await active(), 'two', 'focus moves to the next visible note');
      const result = await stored();
      assert.equal(result.notes.some((a) => a.id === 'ink'), false);
      assert.ok(result.deleted.ink, 'the normal delete is tracked for sync');
      assert.equal(result.notes.some((a) => a.id === 'highlight' && a.pin && a.color === 'green'), true);
      assert.equal(await notebook.isVisible(), true);
      assert.equal(await pos(), initialPos, 'deleting never jumps to the note passage');
      assert.equal(dialogs, 0, 'no browser dialog');
    }, { records, engine });
  });
}

const LONG = 'A deliberately long selection that runs on past the shortened excerpt shown in the list, ' +
  'so the last words only live in the saved quote: zygomorphic conclusion.';
const PROOF_TEX = '\\documentclass{article}\n\\newtheorem{theorem}{Theorem}\n\\begin{document}\n\\section{Folding}\n' +
  '\\begin{theorem}[Folded bound] A statement.\\end{theorem}\n\\begin{proof}\nThe opening step of the proof.\n\n' +
  'The hidden second step.\n\\end{proof}\n\n' + LONG + '\n\n' + lines + '\\end{document}';
const PROOF_NOTES = [
  { id: 'step', note: 'Why does the second step hold?', anchor: { quote: 'The hidden second step.' } },
  { id: 'long', note: 'Long selection.', anchor: { quote: LONG } },
];

for (const [name, opts] of [['desktop', { viewport: { width: 1280, height: 800 } }], ['phone', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }]]) {
  test(name + ': Go to passage opens a folded proof, and search reads the whole saved passage', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
    await withReader(t, opts, async (page, notebook) => {
      const search = notebook.getByRole('searchbox', { name: 'Search my notes' });
      await search.fill('zygomorphic');
      assert.equal(await notebook.getByRole('listitem').count(), 1);
      assert.match(await notebook.getByRole('listitem').first().textContent(), /Long selection/);
      assert.doesNotMatch(await notebook.getByRole('listitem').first().textContent(), /zygomorphic/, 'the row shows the shortened excerpt');
      await search.fill('second step');
      // fold the proof under the list
      await page.evaluate(() => document.querySelector('#preview .proof .fold-toggle').click());
      await page.waitForFunction(() => document.querySelector('#preview .proof.folded'));
      assert.equal(await page.locator('#preview').getByText('The hidden second step.').isVisible(), false);
      await notebook.getByRole('button', { name: /Go to passage/ }).click();
      await page.waitForFunction(() => !document.querySelector('#preview .proof.folded'));
      await page.locator('#preview').getByText('The hidden second step.').waitFor({ state: 'visible' });
      await page.waitForFunction(() => {
        const pane = document.getElementById('preview-pane').getBoundingClientRect();
        const step = Array.from(document.querySelectorAll('#preview .proof p')).find((p) => p.textContent.includes('hidden second step')).getBoundingClientRect();
        return step.height > 0 && step.bottom > pane.top && step.top < pane.bottom;
      });
    }, { tex: PROOF_TEX, records: PROOF_NOTES });
  });
}

const SLIDE_RECORDS = RECORDS.map((a) => a.id === 'two'
  ? { ...a, note: 'Check the final estimate: \\(\\Bound \\le y\\) follows by monotonicity.' } : a);
const deckStorage = (page) => page.evaluate(() => Object.entries(localStorage).find(([k]) => k.startsWith('texglass:slide-outlines:'))?.[1]);
const capture = (page, name) => process.env.TEXGLASS_NOTE_SLIDE_PREVIEWS
  ? page.screenshot({ path: path.join(process.env.TEXGLASS_NOTE_SLIDE_PREVIEWS, name + '.png') }) : undefined;

test('phone: link a filtered reading note to slide two, keep other notes private, and return focus after redraw', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  const opts = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, acceptDownloads: true };
  await withReader(t, opts, async (page, notebook) => {
    const search = notebook.getByRole('searchbox');
    const row = (id) => notebook.locator('[data-note-outline="' + id + '"]');
    const builder = page.getByRole('region', { name: 'Slide builder' });
    const stage = builder.locator('.tg-sb-edit');
    // On a phone, working in the builder's sheet closes the margin; closing the
    // builder gives focus back to the note's row when the list is still open.
    const closeBuilder = async (id) => {
      await builder.getByRole('button', { name: 'Close the slide builder' }).tap();
      if (await notebook.isVisible()) {
        await page.waitForFunction((x) => document.activeElement.dataset.noteOutline === x, id);
        return;
      }
      if (!(await page.getByRole('button', { name: 'All my notes', exact: true }).isVisible())) {
        await page.getByRole('button', { name: /^Show the margin \(/ }).click();
      }
      await page.getByRole('button', { name: 'All my notes', exact: true }).click();
      await notebook.waitFor();
    };
    const chooser = page.getByRole('dialog', { name: 'Add reading note' });
    const showOnSlide = chooser.getByRole('button', { name: 'Show on slide' });
    assert.equal(await notebook.getByRole('listitem').filter({ has: page.getByRole('img', { name: 'Handwritten note' }) })
      .getByRole('button', { name: /Add to slide/ }).count(), 0);
    assert.ok(await row('lost').isVisible(), 'typed notes with missing passages are eligible');
    assert.equal(await row('lost').locator('..').getByRole('button', { name: /Go to passage/ }).count(), 0);
    await row('two').locator('..').locator('.katex').waitFor();
    await capture(page, '01-notebook');

    await search.fill('final estimate');
    await row('two').tap();
    assert.ok(await chooser.isVisible());
    await chooser.getByRole('button', { name: 'Cancel' }).tap();
    await page.waitForFunction(() => document.activeElement.dataset.noteOutline === 'two');
    assert.equal(await deckStorage(page), undefined, 'cancel does not leave a new empty draft');
    assert.equal(await search.inputValue(), 'final estimate');

    await page.keyboard.press('Enter');
    await chooser.getByRole('button', { name: 'New deck' }).tap();
    await showOnSlide.tap();
    // the slide builder takes over, with the note on the slide
    await builder.waitFor();
    assert.match(await stage.locator('.tg-sb-k-ref').textContent(), /final estimate/);
    await stage.locator('.tg-sb-k-ref').tap();
    await builder.getByRole('button', { name: 'Delete box' }).tap();
    await builder.getByLabel('Deck title').fill('Proof walkthrough');
    await builder.getByRole('button', { name: '+ Title' }).tap();
    await builder.getByLabel('Slide title').fill('Setup');
    await builder.getByRole('button', { name: 'Done' }).tap();
    await builder.getByRole('button', { name: '+ Slide' }).tap();
    await builder.getByLabel('Slide title').fill('The key estimate');
    await builder.getByRole('button', { name: 'Done' }).tap();
    await builder.getByRole('button', { name: '+ Text box' }).tap();
    await builder.getByLabel('Box text').fill('Apply the bound to the increasing case.');
    await builder.getByRole('button', { name: 'Done' }).tap();
    await closeBuilder('two');
    await search.fill('final estimate');

    const before = await deckStorage(page);
    await row('two').tap();
    await chooser.getByLabel('Slide', { exact: true }).selectOption('1');
    assert.equal(await chooser.locator('.katex').count(), 1);
    assert.equal(await deckStorage(page), before, 'opening and choosing a slide do not link anything');
    assert.ok(await showOnSlide.isVisible());
    const font = (el) => el.evaluate((node) => getComputedStyle(node).fontFamily);
    assert.equal(await font(chooser.locator('.tg-outline-linked-note')), await font(page.locator('#preview')));
    await capture(page, '02-slide-picker');
    await showOnSlide.tap();
    await builder.waitFor();
    assert.equal(await builder.locator('.tg-sb-strip li[data-slide="1"]').getAttribute('aria-current'), 'true');
    assert.match(await stage.locator('.tg-sb-k-ref').textContent(), /final estimate/);
    assert.equal(await stage.locator('.tg-sb-k-ref .katex').count(), 1);

    // Replace the source row while the builder is open, as a notes update would: the slide follows.
    const original = await row('two').elementHandle();
    await page.evaluate((notes) => window.TeXglassViewer.margin().setAnnotations(notes), SLIDE_RECORDS.map((a) =>
      a.id === 'two' ? { ...a, note: a.note + ' Use the sharp form.' } : a));
    assert.equal(await original.evaluate((el) => el.isConnected), false);
    assert.match(await stage.locator('.tg-sb-k-ref').textContent(), /Use the sharp form/);
    await closeBuilder('two');

    await search.fill('outlived');
    await row('lost').tap();
    await chooser.getByLabel('Slide', { exact: true }).selectOption('1');
    await chooser.getByRole('button', { name: 'Keep in speaker notes' }).tap();
    await builder.waitFor();
    assert.match(await builder.locator('.tg-sb-speaker-refs').textContent(), /Reading note.*outlived/s);
    assert.doesNotMatch(await stage.textContent(), /outlived/);
    await builder.getByLabel('Speaker notes', { exact: true }).fill('Private cue: $y^2$.');
    await builder.getByRole('button', { name: '▶ Present' }).tap();
    const show = page.getByRole('dialog', { name: 'Presentation' });
    await show.waitFor();
    assert.match(await show.textContent(), /The key estimate.*Use the sharp form/s);
    assert.equal(await show.locator('.katex').count(), 1);
    assert.doesNotMatch(await show.textContent(), /outlived|Private cue/);
    await capture(page, '03-audience-view');
    await page.keyboard.press('Escape');
    await builder.locator('.tg-sb-more summary').tap();
    const [download] = await Promise.all([page.waitForEvent('download'), builder.getByRole('button', { name: 'Download Markdown' }).tap()]);
    const markdown = fs.readFileSync(await download.path(), 'utf8');
    assert.match(markdown, /## Setup\n+---\n+## The key estimate[\s\S]+Use the sharp form/);
    assert.doesNotMatch(markdown, /outlived|Private cue/);
    const stored = JSON.parse(await deckStorage(page));
    assert.deepEqual(stored[0].slides.map((s) => s.refs), [[], [{ id: 'note:two', place: 'slide' }, { id: 'note:lost', place: 'speaker' }]]);
    assert.doesNotMatch(JSON.stringify(stored), /monotonicity|outlived/, 'the slides store references, not note copies');

    await closeBuilder('lost');
    await search.fill('outlived');
    await row('lost').tap();
    await chooser.getByLabel('Slide', { exact: true }).selectOption('1');
    await chooser.getByRole('button', { name: 'Keep in speaker notes' }).tap();
    assert.match(await chooser.getByRole('status').textContent(), /already in/);
    assert.deepEqual(JSON.parse(await deckStorage(page)), stored);
  }, { records: SLIDE_RECORDS });
});

test('desktop: deleting a note while its picker is open prevents linking and returns focus to search', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  await withReader(t, { viewport: { width: 1280, height: 800 } }, async (page, notebook) => {
    const search = notebook.getByRole('searchbox');
    await search.fill('opening argument');
    await notebook.getByRole('button', { name: /Add to slide/ }).press('Enter');
    const chooser = page.getByRole('dialog', { name: 'Add reading note' });
    await chooser.getByRole('button', { name: 'New deck' }).press('Enter');
    const before = await deckStorage(page);
    await page.evaluate((notes) => window.TeXglassViewer.margin().setAnnotations(notes), RECORDS.filter((a) => a.id !== 'one'));
    await chooser.getByRole('button', { name: 'Show on slide' }).press('Enter');
    assert.match(await chooser.textContent(), /no longer available/);
    assert.equal(await deckStorage(page), before);
    await chooser.getByRole('button', { name: 'Cancel' }).press('Enter');
    await page.waitForFunction(() => document.activeElement.matches('.tg-notebook input'));
    assert.equal(await search.inputValue(), 'opening argument');
  });
});

const REFERENCE_TEX = TEX.replace('First recorded line.', String.raw`First recorded line.
\begin{equation}\label{note:eq}x=y\end{equation}`);

test('saved reading notes use references from the open paper', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  const record = { ...RECORDS[0], note: String.raw`Use $\eqref{note:eq}$.` };
  await withReader(t, { viewport: { width: 1280, height: 800 } }, async (page, notebook) => {
    const math = notebook.locator('.tg-note-list-content .katex-html');
    assert.equal(await math.textContent(), '(1)');
  }, { tex: REFERENCE_TEX, records: [record] });
});

const NOTE_MATH = String.raw`The 95% bound < 1 uses \(\Bound \le y\).
Compare $x$$y$ and keep \$5 in the prose.
\begin{align*}
a &= b+c \\
d &= e+f
\end{align*}
\[\frac{1}{2}\]
$$z^2$$
Leave $\notACommand$ and an unfinished $x+`;
const checkNoteMath = async (body) => {
  await body.locator('.katex').first().waitFor();
  assert.equal(await body.locator('.katex').count(), 6);
  assert.equal(await body.locator('.katex-display').count(), 3);
  assert.equal(await body.locator('.katex-error, .math-error').count(), 0);
  assert.match(await body.textContent(), /9[59]% bound < 1/);
  assert.match(await body.textContent(), /\\\$5 in the prose/);
  assert.match(await body.textContent(), /\$\\notACommand\$ and an unfinished \$x\+$/);
  assert.match(await body.locator('.katex-html').first().textContent(), /x2/);
};

for (const [name, opts, engine] of [
  ['desktop Chromium', { viewport: { width: 1280, height: 800 } }, chromium],
  ['phone Chromium', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }, chromium],
  ['phone WebKit', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }, webkit],
]) {
  test(name + ': existing reading notes and the Add note editor render the same math', { skip: !engine && 'Playwright is not installed' }, async (t) => {
    const saved = { ...RECORDS[0], note: NOTE_MATH };
    await withReader(t, opts, async (page, notebook) => {
      await checkNoteMath(notebook.locator('.tg-note-list-content'));
      await notebook.getByRole('searchbox').fill('notACommand');
      assert.equal(await notebook.getByRole('listitem').count(), 1, 'search still uses literal saved text');
      await page.getByRole('button', { name: 'This passage', exact: true }).click();
      const p = page.locator('#preview p', { hasText: 'First recorded line.' });
      await p.scrollIntoViewIfNeeded();
      await p.evaluate((el) => {
        const range = document.createRange();
        range.selectNodeContents(el.firstChild);
        getSelection().removeAllRanges();
        getSelection().addRange(range);
        document.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowRight', shiftKey: true }));
      });
      await page.getByRole('button', { name: 'Add note', exact: true }).click();
      const editor = page.locator('.tg-mnote-editor');
      const input = editor.getByRole('textbox', { name: 'Note text' });
      const math = editor.getByRole('region', { name: 'Note math preview' });
      await input.fill('Not yet: $x+');
      assert.equal(await math.isVisible(), false);
      await input.fill(NOTE_MATH);
      await checkNoteMath(math);
      assert.equal(await input.inputValue(), NOTE_MATH);
      await input.fill('Still typing $x+');
      assert.equal(await math.isVisible(), false, 'a previous preview does not linger');
      const next = NOTE_MATH.replace('95%', '99%');
      await input.fill(next);
      await checkNoteMath(math);
      const save = editor.getByRole('button', { name: 'Save', exact: true });
      assert.equal(await save.isVisible(), true);
      await save.click();
      assert.ok(await page.evaluate((value) =>
        window.TeXglassViewer.notes().some((a) => a.note === value), next), 'only the raw note is saved');
      await page.locator('#more').click();
      // Study is a submenu on desktop and a group on narrow screens.
      const all = page.getByRole('menuitem', { name: 'All my notes' });
      if (!(await all.isVisible())) await page.getByRole('menuitem', { name: 'Study', exact: true }).click();
      await all.click();
      const added = notebook.locator('.tg-note-list-content').filter({ hasText: '99% bound' });
      assert.equal(await added.locator('.katex').count(), 6);
      if (opts.isMobile) assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
    }, { engine, records: [saved] });
  });
}

test('the same saved note uses the macros of the current paper, not the previous paper', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  const records = [{ ...RECORDS[0], note: String.raw`Compare $\Bound$.` }];
  await withReader(t, { viewport: { width: 1280, height: 800 } }, async (page, notebook) => {
    const math = notebook.locator('.tg-note-list-content .katex-html');
    assert.equal(await math.textContent(), 'x2');
    await page.setInputFiles('#file-input', {
      name: 'changed-macro.tex',
      mimeType: 'text/x-tex',
      buffer: Buffer.from(TEX.replace('x^2', 'y^3').replace('Warmup', 'Different warmup')),
    });
    await page.locator('#preview h2', { hasText: 'Different warmup' }).waitFor();
    await page.evaluate((notes) => window.TeXglassViewer.margin().setAnnotations(notes), records);
    await page.getByRole('button', { name: 'All my notes', exact: true }).click();
    assert.equal(await math.textContent(), 'y3');
  }, { records });
});

const PASSAGE_TEX = TEX.replace('First recorded line.', String.raw`First recorded line: $\Bound \le y$ in prose.
\[\frac{u}{v}\]
This ends the chosen passage.

The next passage has $w^3$.`);
for (const [name, opts, engine] of [
  ['desktop Chromium', { viewport: { width: 1280, height: 800 } }, chromium],
  ['phone WebKit', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }, webkit],
]) {
  test(name + ': context equations render when creating and reopening a note', { skip: !engine && 'Playwright is not installed' }, async (t) => {
    const lost = { id: 'missing', note: 'Old note', anchor: { quote: 'Deleted <b>passage</b> with $x$.' } };
    await withReader(t, opts, async (page, notebook) => {
      const missing = notebook.locator('.tg-note-list-quote');
      assert.equal(await missing.textContent(), lost.anchor.quote, 'do not attach math from nearby text to a missing passage');
      assert.equal(await missing.locator('b, .katex').count(), 0);
      await page.getByRole('button', { name: 'This passage', exact: true }).click();
      const p = page.locator('#preview p', { hasText: 'First recorded line:' }).first();
      await p.scrollIntoViewIfNeeded();
      await p.evaluate((el) => {
        const math = el.querySelector('.math .katex-html');
        const walker = document.createTreeWalker(math, NodeFilter.SHOW_TEXT);
        const firstGlyph = walker.nextNode();
        const documentEnd = [...document.querySelectorAll('#preview p')].find((p) => p.textContent.includes('This ends the chosen passage.'));
        const range = document.createRange();
        range.setStart(firstGlyph, 1);
        range.setEnd(documentEnd.lastChild, documentEnd.lastChild.length);
        getSelection().removeAllRanges();
        getSelection().addRange(range);
        document.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowRight', shiftKey: true }));
      });
      await page.getByRole('button', { name: 'Add note', exact: true }).click();
      const editor = page.locator('.tg-mnote-editor');
      async function checkQuote(quote) {
        await quote.locator('.katex').first().waitFor();
        assert.equal(await quote.locator('.katex').count(), 2);
        assert.equal(await quote.locator('.katex-display').count(), 1);
        assert.match(await quote.locator('.katex-html').first().textContent(), /x2.*y/);
        assert.doesNotMatch(await quote.textContent(), /First recorded line:|The next passage/);
      }
      await checkQuote(editor.locator('.tg-mnote-quote'));
      await editor.getByRole('textbox', { name: 'Note text' }).fill('Is this bound sharp?');
      await editor.getByRole('button', { name: 'Save', exact: true }).click();
      const anchor = await page.evaluate(() => window.TeXglassViewer.notes().find((a) => a.note === 'Is this bound sharp?').anchor);
      assert.doesNotMatch(anchor.quote, /<\w+|\\frac/, 'the anchor stays plain text for sync');
      await page.locator('#more').click();
      const all = page.getByRole('menuitem', { name: 'All my notes' });
      if (!(await all.isVisible())) await page.getByRole('menuitem', { name: 'Study', exact: true }).click();
      await all.click();
      const row = notebook.getByRole('listitem').filter({ hasText: 'Is this bound sharp?' });
      await checkQuote(row.locator('.tg-note-list-quote'));
      await row.getByRole('button', { name: /Go to passage/ }).click();
      assert.ok(anchor.quote.includes('in prose.'), 'the saved note still points to the selected passage');
    }, { tex: PASSAGE_TEX, records: [lost], engine });
  });
}

test('All my notes shows equations even when the phone has not drawn them in the paper yet', { skip: !webkit && 'Playwright is not installed' }, async (t) => {
  const opts = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
  // The result is many paragraphs away, beyond the lazy drawing viewport.
  const tex = TEX.replace('Second recorded line.', String.raw`Offscreen: $\Bound$ is positive.`);
  const records = [{ id: 'offscreen', note: 'A saved question.', anchor: { quote: 'Offscreen: x2 is positive.' } }];
  await withReader(t, opts, async (page, notebook) => {
    const drawing = notebook.locator('.tg-note-list-quote .katex-html');
    assert.equal(await page.locator('#preview .theorem .tg-lazy').count(), 1, 'the paper is still using its offscreen placeholder');
    assert.equal(await drawing.textContent(), 'x2');
    assert.equal(await drawing.locator('.base').count(), 1, 'the quote has a real visual drawing');
    assert.ok(await notebook.locator('.tg-note-list-quote math msup').count(), 'the quote has full accessible MathML');
  }, { tex, records, engine: webkit, query: '?lazy=1' });
});

test('desktop: your note stands out from the words quoted from the paper', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  await withReader(t, { viewport: { width: 1300, height: 800 } }, async (page, notebook) => {
    const row = notebook.getByRole('listitem').filter({ hasText: 'final estimate' });
    const look = await row.evaluate((li) => {
      const css = (sel) => getComputedStyle(li.querySelector(sel));
      const note = css('.tg-note-list-content'), quote = css('.tg-note-list-quote'), paper = getComputedStyle(document.body);
      return {
        noteBg: note.backgroundColor, paperBg: paper.backgroundColor, noteColor: note.color, quoteColor: quote.color,
        noteSize: parseFloat(note.fontSize), quoteSize: parseFloat(quote.fontSize), quoteStyle: quote.fontStyle,
        tag: li.querySelector('.tg-note-list-quote').tagName,
        label: getComputedStyle(li.querySelector('.tg-note-list-quote'), '::before').content,
      };
    });
    assert.notEqual(look.noteBg, 'rgba(0, 0, 0, 0)', 'the note sits on a tinted card');
    assert.notEqual(look.noteColor, look.quoteColor, 'the quote is muted next to the note');
    assert.ok(look.noteSize > look.quoteSize, 'the note is larger than the quote');
    assert.equal(look.quoteStyle, 'italic');
    assert.equal(look.tag, 'BLOCKQUOTE');
    assert.equal(look.label, '"From the paper"');
  });
});

test('desktop: edit a note from All my notes, in its row, and keep the list open', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  await withReader(t, { viewport: { width: 1300, height: 800 } }, async (page, notebook) => {
    const rows = notebook.getByRole('listitem');
    assert.equal(await notebook.getByRole('button', { name: /^Edit note:/ }).count(), 3, 'typed notes get Edit; a handwritten-only note does not');
    await rows.filter({ hasText: 'final estimate' }).getByRole('button', { name: /^Edit note:/ }).click();
    const box = notebook.getByRole('textbox', { name: 'Note text' });
    assert.equal(await box.inputValue(), 'Check the error in the final estimate.');
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), 'Note text');
    await box.fill('The constant does not depend on $t$.');
    await notebook.getByRole('button', { name: 'Save' }).click();
    await notebook.waitFor();
    const row = rows.filter({ hasText: 'does not depend on' });
    assert.equal(await row.count(), 1);
    assert.equal(await row.locator('.tg-note-list-content .katex').count(), 1, 'maths in the edited note is drawn');
    assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Edit', 'focus goes back to the Edit button');
    const saved = await page.evaluate(() => window.TeXglassViewer.margin().notes().find((a) => a.id === 'two').note);
    assert.equal(saved, 'The constant does not depend on $t$.');
    // searching while editing keeps the editor's row
    await row.getByRole('button', { name: /^Edit note:/ }).click();
    await notebook.getByRole('searchbox', { name: 'Search my notes' }).fill('opening argument');
    assert.ok(await box.isVisible(), 'the editor stays in view while searching');
    await box.press('Escape');
    await notebook.getByRole('searchbox', { name: 'Search my notes' }).fill('');
    // Escape leaves the note as it was
    await row.getByRole('button', { name: /^Edit note:/ }).click();
    await box.fill('Thrown away');
    await page.keyboard.press('Escape');
    assert.equal(await rows.filter({ hasText: 'Thrown away' }).count(), 0);
    assert.equal(await rows.filter({ hasText: 'does not depend on' }).count(), 1);
  });
});

test('phone: edit a note from All my notes in the sheet and come back to the list', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  await withReader(t, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }, async (page, notebook) => {
    await notebook.getByRole('listitem').filter({ hasText: 'opening argument' }).getByRole('button', { name: /^Edit note:/ }).tap();
    const sheet = page.getByRole('dialog', { name: 'Edit note' });
    await sheet.getByRole('textbox', { name: 'Note text' }).fill('Opening argument, revised.');
    await sheet.getByRole('button', { name: 'Save' }).tap();
    await sheet.waitFor({ state: 'detached' });
    await notebook.waitFor();
    assert.equal(await notebook.getByRole('listitem').filter({ hasText: 'Opening argument, revised.' }).count(), 1);
  });
});
