'use strict';
// The slide builder (src/slidebuilder.js) in the web viewer: a panel beside the
// paper where pins, notes, paragraphs, theorems and formulas become boxes on
// 16:9 slides that can be moved, resized, split and presented.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

let chromium = null;
try { ({ chromium } = require('playwright')); } catch (e) { /* not installed */ }

const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json' };

const DOC = '\\documentclass{article}\n\\title{Sets}\n\\newtheorem{lemma}{Lemma}[section]\n\\newtheorem{theorem}[lemma]{Theorem}\n\\newcommand{\\R}{\\mathbb{R}}\n\\renewcommand{\\Re}{\\mathbb{R}}\n\\begin{document}\n\\maketitle\n\\section{Start}\n' +
  'Let $f\\colon \\R \\to \\R$ be smooth.\n\\begin{equation}\\label{eq:a} a = b \\end{equation}\n' +
  '\\begin{lemma}[Bound]\\label{first} First.\\end{lemma}\\begin{proof} Clear.\\end{proof}\n' +
  '\\begin{lemma}\\label{second} Second.\\end{lemma}\\begin{proof} Clear.\\end{proof}\n' +
  '\\begin{theorem}\\label{main} Every smooth $f$ satisfies\n\\[ \\|f\\|_\\infty \\le C. \\]\nMoreover the constant is sharp. Equality holds only for linear $f$.\\end{theorem}' +
  '\\begin{proof} By Lemmas~\\ref{first} and~\\ref{second}.\\end{proof}\n\\end{document}';

async function serve(page) {
  await page.route('http://texglass.test/**', (route) => {
    const p = new URL(route.request().url()).pathname.replace(/^\//, '') || 'index.html';
    const file = path.join(ROOT, p);
    if (p === 'sw.js' || !fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
    route.fulfill({ body: fs.readFileSync(file), contentType: TYPES[path.extname(p)] || 'application/octet-stream' });
  });
}
async function openDoc(page) {
  await page.goto('http://texglass.test/index.html');
  await page.waitForSelector('#preview h1, #preview h2, #preview .section');
  await page.setInputFiles('#file-input', { name: 'slides-paper.tex', mimeType: 'text/x-tex', buffer: Buffer.from(DOC) });
  await page.waitForFunction(() => document.querySelectorAll('#preview .theorem[data-label]').length === 3);
}
const stored = (page) => page.evaluate(() => Object.entries(localStorage).find(([k]) => k.startsWith('texglass:slide-outlines:'))?.[1]);
async function openPins(page) {
  if (!(await page.isVisible('.side-pins'))) await page.click('#pins');
  await page.waitForSelector('.side-pins', { state: 'visible' });
}

test('phone: a Pin set becomes slides with linked pins, own text and maths, private speaker notes, Markdown and a presentation', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, acceptDownloads: true });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await serve(page);
    await openDoc(page);
    await page.evaluate(() => {
      const g = window.TeXglassViewer.insight();
      g.addPins([['label:first', 'self']]);
      g.setPinNote('label:first', 'Explain the key bound');
      g.saveView('Exam revision');
      window.TeXglassViewer.margin().setAnnotations([{ id: 'own', note: 'Check the $x^2$ estimate.', anchor: { quote: 'First.', prefix: '', suffix: '' } }]);
    });
    await openPins(page);
    await page.locator('.side-pins [data-pins-page="sets"]').first().tap();
    await page.locator('.side-pins [data-pins-open="Exam revision"]').tap();
    const setLaunch = page.locator('.side-pins [data-pins-act="outline-set"]');
    assert.equal(await setLaunch.textContent(), 'Make slides from this set…');
    await setLaunch.tap();

    const panel = page.getByRole('region', { name: 'Slide builder' });
    await panel.waitFor();
    const stage = panel.locator('.tg-sb-edit');
    assert.equal(await panel.locator('.tg-sb-strip li[data-slide]').count(), 1);
    assert.match(await stage.locator('.tg-sb-k-ref').textContent(), /Lemma 1\.1.*First\./s);
    assert.match(await stage.locator('.tg-sb-k-title').textContent(), /Lemma 1\.1/);
    assert.doesNotMatch(await stage.textContent(), /Explain the key bound/, 'the pin note goes to the speaker notes');
    assert.match(await panel.locator('.tg-sb-speaker-refs').textContent(), /Pin note.*Explain the key bound/s);

    // an empty box to type text and maths in
    await panel.getByRole('button', { name: '+ Text box' }).tap();
    await panel.getByLabel('Box text').fill('First compare $x^2$ with $y$.\n\n- one\n- two');
    await panel.getByRole('button', { name: 'Done' }).tap();
    const own = stage.locator('.tg-sb-k-text');
    assert.equal(await own.locator('.katex').count(), 2);
    assert.equal(await own.locator('li').count(), 2);
    // The paper's redefinition must win even when KaTeX knows the command.
    await panel.getByRole('button', { name: '+ Text box' }).tap();
    await panel.getByLabel('Box text').fill(String.raw`$\Re$, $\verb|\ref{eq:a}|+\verb*;\label{demo};$, $\eqref{eq:a}$, and $\notACommand$.`);
    await panel.getByRole('button', { name: 'Done' }).tap();
    const paperMath = stage.locator('.tg-sb-k-text').last();
    const symbol = paperMath.locator('mi[mathvariant="double-struck"]');
    assert.equal(await symbol.count(), 1, 'use the paper’s redefinition of a built-in command');
    assert.equal(await symbol.textContent(), 'R');
    const literalTex = String.raw`\ref{eq:a}|\label{demo}`.split('|');
    assert.deepEqual(await paperMath.locator('mtext[mathvariant="monospace"]').allTextContents(), literalTex);
    assert.match(await paperMath.locator('.katex-html').last().textContent(), /\(1\)/);
    assert.match(await paperMath.textContent(), /\$\\notACommand\$/);
    assert.equal(await paperMath.locator('.math-error, .katex-error').count(), 0);
    await panel.getByLabel('Speaker notes', { exact: true }).fill('Private rehearsal cue.');
    await panel.getByRole('button', { name: '+ Slide' }).tap();
    await panel.getByLabel('Slide title').fill('My opening');
    await panel.getByRole('button', { name: 'Done' }).tap();
    assert.equal(await panel.locator('.tg-sb-strip li[data-slide]').count(), 2);
    // Alt+↑ in the strip moves the current slide up
    await panel.locator('.tg-sb-strip [aria-current="true"] button').focus();
    await page.keyboard.press('Alt+ArrowUp');
    assert.match(await panel.locator('.tg-sb-strip li[data-slide]').first().getAttribute('aria-current') || '', /true/);
    assert.match(await panel.locator('.tg-sb-strip li[data-slide] button').first().getAttribute('aria-label'), /My opening/);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);

    const download = async () => {
      if (!(await panel.locator('.tg-sb-more').evaluate((d) => d.open))) await panel.locator('.tg-sb-more summary').tap();
      const [file] = await Promise.all([page.waitForEvent('download'), panel.getByRole('button', { name: 'Download Markdown' }).tap()]);
      return fs.readFileSync(await file.path(), 'utf8');
    };
    const plain = await download();
    assert.match(plain, /## My opening[\s\S]+---[\s\S]+## Lemma 1\.1[\s\S]+First\.[\s\S]+Source: Sets · first[\s\S]+First compare \$x\^2\$ with \$y\$\./);
    assert.doesNotMatch(plain, /rehearsal|Explain the key bound|Check the/);
    await panel.locator('.tg-sb-more summary').tap();
    await panel.getByLabel('Speaker notes in Markdown').check();
    const full = await download();
    assert.match(full, /### Speaker notes[\s\S]+Private rehearsal cue[\s\S]+Explain the key bound/);
    const saved = await stored(page);
    assert.match(saved, /pin:label:first/);
    assert.doesNotMatch(saved, /Explain the key bound|Check the/, 'slides store links to pins and notes, not copies');
    assert.deepEqual(await page.evaluate(() => window.TeXglassViewer.insight().pinnedList().map((x) => x.key)), ['label:first']);

    // present from the second slide
    await panel.locator('.tg-sb-strip li[data-slide] button').nth(1).tap();
    await panel.getByRole('button', { name: '▶ Present' }).tap();
    const show = page.getByRole('dialog', { name: 'Presentation' });
    await show.waitFor();
    assert.equal(await show.getByRole('status').textContent(), '2 / 2');
    assert.equal(await show.locator('textarea, select, input').count(), 0);
    assert.match(await show.textContent(), /Lemma 1\.1.*First compare/s);
    assert.equal(await show.locator('.tg-sb-stage .katex').count(), 5);
    assert.equal(await show.locator('mi[mathvariant="double-struck"]').textContent(), 'R');
    assert.deepEqual(await show.locator('mtext[mathvariant="monospace"]').allTextContents(), literalTex);
    assert.doesNotMatch(await show.textContent(), /rehearsal|Explain the key bound/, 'speaker notes stay hidden');
    await page.keyboard.press('n');
    assert.match(await show.getByRole('complementary', { name: 'Speaker notes' }).textContent(), /Private rehearsal cue.*Explain the key bound/s);
    await page.keyboard.press('ArrowLeft');
    assert.equal(await show.getByRole('status').textContent(), '1 / 2');
    assert.match(await show.textContent(), /My opening/);
    await page.keyboard.press('ArrowLeft');
    assert.equal(await show.getByRole('status').textContent(), '1 / 2', 'no wrapping');
    await page.keyboard.press('Escape');
    assert.equal(await show.isVisible(), false);
    assert.equal(await stored(page), saved, 'presenting changes nothing');

    // closing gives focus back to the launcher; slides come back on reopening, with pins up to date
    await panel.getByRole('button', { name: 'Close the slide builder' }).tap();
    await page.waitForFunction(() => document.activeElement.matches('[data-pins-act="outline-set"]'));
    await page.evaluate(() => window.TeXglassViewer.insight().setPinNote('label:first', 'Updated after making the slides.'));
    await openDoc(page);
    await page.tap('#more');
    await page.tap('#outline-open');
    await panel.waitFor();
    assert.match(await panel.locator('.tg-sb-strip li[data-slide] button').first().getAttribute('aria-label'), /My opening/);
    await panel.locator('.tg-sb-strip li[data-slide] button').nth(1).tap();
    assert.match(await panel.locator('.tg-sb-speaker-refs').textContent(), /Updated after making the slides/);
    await stage.locator('.tg-sb-k-ref .tg-sb-head').tap();
    await panel.getByRole('button', { name: 'Go to source' }).tap();
    await page.waitForFunction(() => document.querySelector('#preview .theorem[data-label="first"]').classList.contains('flash'));
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('desktop: drag a formula in from the paper, add a theorem with its handle, split it, undo, nudge and carry a box to the next slide', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 1400, height: 860 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await serve(page);
    await openDoc(page);
    await page.click('#more');
    await page.click('#outline-open');
    const panel = page.getByRole('region', { name: 'Slide builder' });
    await panel.waitFor();
    const stage = panel.locator('.tg-sb-edit');
    const boxes = stage.locator('.tg-sb-box');
    assert.match(await stage.textContent(), /Drag a paragraph, theorem or formula here/);

    // the handle by the theorem, clicked: the whole theorem, with its heading, in a box
    await page.hover('#preview .theorem[data-label="main"] .thm-name');
    const grab = page.locator('.tg-sb-grab');
    await grab.waitFor();
    await grab.click();
    assert.equal(await boxes.count(), 1);
    const thm = boxes.first();
    assert.equal(await thm.locator('.tg-sb-head').textContent(), 'Theorem 1.3');
    assert.equal(await thm.locator('.katex-display').count(), 1);
    assert.ok(await thm.evaluate((el) => el.classList.contains('tg-sb-block')));
    // a displayed formula, dragged by its handle onto the slide
    await page.locator('#preview .math-display').first().hover();
    await page.waitForTimeout(150);
    await page.dragAndDrop('.tg-sb-grab', '.tg-sb-edit', { targetPosition: { x: 300, y: 250 } });
    await page.waitForFunction(() => document.querySelectorAll('.tg-sb-edit .tg-sb-box').length === 2);
    assert.equal(await boxes.nth(1).locator('.katex-display').count(), 1);

    // HTML typed into a box is shown as text
    await panel.getByRole('button', { name: '+ Text box' }).click();
    await panel.getByLabel('Box text').fill('<em>Literal</em> and $x < y$');
    await page.keyboard.press('Control+Enter');
    const typed = boxes.nth(2);
    assert.match(await typed.textContent(), /<em>Literal<\/em>/);
    assert.equal(await typed.locator('em').count(), 0);

    // split the theorem: the opening sentence with its formula, then the rest
    await thm.locator('.tg-sb-head').click();
    await panel.getByRole('button', { name: 'Split', exact: true }).click();
    assert.equal(await boxes.count(), 4);
    assert.match(await panel.getByRole('status').textContent(), /Split into 2 boxes/);
    const pieces = await page.evaluate(() => JSON.parse(Object.entries(localStorage).find(([k]) => k.startsWith('texglass:slide-outlines:'))[1])[0].slides[0].boxes
      .filter((b) => /smooth|sharp/.test(b.text)).map((b) => [b.head, b.text, b.y, b.h]));
    assert.equal(pieces.length, 2);
    assert.equal(pieces[0][0], 'Theorem 1.3');
    assert.match(pieces[0][1], /satisfies[\s\S]*\\\|f\\\|_\\infty/);
    assert.match(pieces[1][1], /^Moreover the constant is sharp/);
    assert.ok(pieces[1][2] >= pieces[0][2] + pieces[0][3], 'the second piece is under the first');
    await panel.getByRole('button', { name: 'Undo' }).click();
    assert.equal(await boxes.count(), 3);

    // keyboard: arrows move the box a step, Alt+arrows resize it
    const pos = (el) => el.evaluate((n) => [parseFloat(n.style.left), parseFloat(n.style.top), parseFloat(n.style.width)]);
    const before = await pos(boxes.nth(2));
    await boxes.nth(2).focus();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Shift+ArrowUp');
    const after = await pos(boxes.nth(2));
    assert.equal(Math.round((after[0] - before[0]) * 10) / 10, 1);
    assert.equal(Math.round((after[1] - before[1]) * 10) / 10, -Math.min(5, before[1]));
    await page.keyboard.press('Alt+ArrowLeft');
    assert.equal(Math.round(((await pos(boxes.nth(2)))[2] - after[2]) * 10) / 10, -1);

    // move the selected box to a new slide after this one
    await panel.getByRole('button', { name: 'To next slide' }).click();
    assert.equal(await panel.locator('.tg-sb-strip li[data-slide]').count(), 2);
    assert.equal(await panel.locator('.tg-sb-strip li[data-slide="1"]').getAttribute('aria-current'), 'true');
    assert.equal(await boxes.count(), 1);
    assert.match(await boxes.first().textContent(), /Literal/);
    // the box is moved by dragging; it snaps to the middle of the slide
    const sb = await stage.boundingBox();
    const bb = await boxes.first().boundingBox();
    await page.mouse.move(bb.x + 10, bb.y + 10);
    await page.mouse.down();
    const target = sb.x + sb.width / 2 - bb.width / 2 + 10 + 3;
    await page.mouse.move(target, bb.y + 40, { steps: 5 });
    await page.mouse.up();
    const [x, , w] = await pos(boxes.first());
    assert.equal(Math.round((x + w / 2) * 10) / 10, 50);

    // the presentation scales the slide to the window
    await panel.getByRole('button', { name: '▶ Present' }).click();
    const big = page.locator('.tg-sb-show .tg-sb-big');
    await big.waitFor();
    const size = await big.boundingBox();
    assert.ok(Math.abs(size.width / size.height - 16 / 9) < 0.02);
    await page.keyboard.press('Escape');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('phone: pinned display equations and maths inside a pinned passage keep their maths and the paper\'s font on slides', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await serve(page);
    await openDoc(page);
    await page.waitForFunction(() => document.querySelector('#preview .math-display[data-tex] .katex'));
    const pins = await page.evaluate(() => {
      const p = Array.from(document.querySelectorAll('#preview p')).find((el) => el.textContent.includes('be smooth.'));
      // the selection starts inside a formula and ends in the prose after it
      const q = p.querySelector('.katex-html').textContent.trim().slice(1) + ' be smooth.';
      const viewer = window.TeXglassViewer;
      const count = viewer.margin().pinTexts([{ q }]);
      const g = viewer.insight();
      g.pin(document.querySelector('#preview .math-display[data-tex]'));
      g.saveView('Equations and passages');
      return { count, kinds: g.pinnedList().map((x) => x.kind) };
    });
    assert.equal(pins.count, 1);
    assert.ok(pins.kinds.includes('equation'));
    await openPins(page);
    await page.locator('.side-pins [data-pins-page="sets"]').first().tap();
    await page.locator('.side-pins [data-pins-open="Equations and passages"]').tap();
    await page.locator('.side-pins [data-pins-act="outline-set"]').tap();
    const panel = page.getByRole('region', { name: 'Slide builder' });
    await panel.waitFor();
    const slides = panel.locator('.tg-sb-strip li[data-slide] button');
    assert.equal(await slides.count(), 2);
    const font = (el) => el.evaluate((node) => getComputedStyle(node).fontFamily);
    const paperFont = await font(page.locator('#preview'));
    for (let i = 0; i < 2; i++) {
      await slides.nth(i).tap();
      const ref = panel.locator('.tg-sb-edit .tg-sb-k-ref');
      assert.ok(await ref.locator('.katex').count() >= 1);
      assert.equal(await ref.locator('.math-error, .katex-error').count(), 0);
      assert.equal(await font(ref), paperFont);
    }
  } finally {
    await browser.close();
  }
});

test('desktop: a moved title leaves its slide, the Markdown notes opt-in stays with its deck, presentations start without notes and keep keyboard focus, and a failed save keeps the draft', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const page = await browser.newPage({ viewport: { width: 1400, height: 860 }, acceptDownloads: true });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await serve(page);
    await openDoc(page);
    await page.click('#more');
    await page.click('#outline-open');
    const panel = page.getByRole('region', { name: 'Slide builder' });
    await panel.waitFor();
    const stage = panel.locator('.tg-sb-edit');
    const thumbs = panel.locator('.tg-sb-strip li[data-slide] > button');
    const more = async () => { if (!(await panel.locator('.tg-sb-more').evaluate((d) => d.open))) await panel.locator('.tg-sb-more summary').click(); };
    const download = async () => {
      await more();
      const [file] = await Promise.all([page.waitForEvent('download'), panel.getByRole('button', { name: 'Download Markdown' }).click()]);
      return fs.readFileSync(await file.path(), 'utf8');
    };

    // a titled slide whose title box goes to the next slide: the title goes with it
    await panel.getByRole('button', { name: '+ Title' }).click();
    await panel.getByLabel('Slide title').fill('Opening words');
    await panel.getByRole('button', { name: 'Done' }).click();
    await panel.getByLabel('Speaker notes', { exact: true }).fill('Cue for deck A');
    if (!(await panel.getByRole('button', { name: 'To next slide' }).isVisible())) await stage.locator('.tg-sb-k-title').click();
    await panel.getByRole('button', { name: 'To next slide' }).click();
    assert.equal(await thumbs.nth(0).getAttribute('aria-label'), 'Slide 1: untitled');
    assert.equal(await thumbs.nth(1).getAttribute('aria-label'), 'Slide 2: Opening words');
    const md = await download();
    assert.equal((md.match(/Opening words/g) || []).length, 1, md);
    assert.match(md, /## Slide 1[\s\S]+## Opening words/);

    // speaker notes in Markdown, ticked for this deck only
    await more();
    await panel.getByLabel('Speaker notes in Markdown').check();
    assert.match(await download(), /Cue for deck A/);
    await panel.getByRole('button', { name: 'New deck' }).click();
    await panel.getByLabel('Speaker notes', { exact: true }).fill('Cue for deck B');
    await panel.getByLabel('Deck title').click();
    assert.doesNotMatch(await download(), /Cue for deck B/, 'a new deck starts without the opt-in');
    await more();
    assert.equal(await panel.getByLabel('Speaker notes in Markdown').isChecked(), false);
    await panel.getByLabel('Deck', { exact: true }).selectOption({ index: 0 });
    assert.doesNotMatch(await download(), /Cue for deck A/, 'changing deck drops the opt-in');
    // ... and so does coming back to a deck through deleting another
    const decks = () => panel.getByLabel('Deck', { exact: true }).locator('option').count();
    const removeDeck = async () => {
      page.once('dialog', (d) => d.accept());
      await more();
      await panel.getByRole('button', { name: 'Delete deck' }).click();
    };
    await panel.getByLabel('Deck', { exact: true }).selectOption({ index: 1 });
    await removeDeck();
    assert.equal(await decks(), 1);
    await more();
    await panel.getByLabel('Speaker notes in Markdown').check();
    await panel.getByRole('button', { name: 'New deck' }).click();
    await removeDeck();
    assert.equal(await decks(), 1);
    assert.equal(await panel.getByLabel('Deck title').inputValue(), 'Untitled deck');
    await more();
    assert.equal(await panel.getByLabel('Speaker notes in Markdown').isChecked(), false);
    assert.doesNotMatch(await download(), /Cue for deck A/, 'deleting a deck drops the opt-in');
    await page.keyboard.press('Escape');

    // presenting: notes shown in one presentation are hidden at the start of the next
    await panel.getByRole('button', { name: '▶ Present' }).click();
    const show = page.getByRole('dialog', { name: 'Presentation' });
    await show.waitFor();
    await page.keyboard.press('n');
    await show.getByRole('complementary', { name: 'Speaker notes' }).waitFor();
    await page.keyboard.press('Escape');
    await panel.getByRole('button', { name: '▶ Present' }).click();
    await show.waitFor();
    assert.equal(await show.locator('.tg-sb-show-notes-panel').count(), 0);
    assert.doesNotMatch(await show.textContent(), /Cue for deck A/);
    // clicking Next keeps the keyboard in the presentation
    await show.getByRole('button', { name: 'Next slide' }).click();
    assert.equal(await show.getByRole('status').textContent(), '2 / 2');
    assert.ok(await show.evaluate((el) => el.contains(document.activeElement)));
    await page.keyboard.press('ArrowLeft');
    assert.equal(await show.getByRole('status').textContent(), '1 / 2');
    // Enter and Space press the focused control instead of turning the slide
    await show.getByRole('button', { name: 'Notes' }).focus();
    await page.keyboard.press('Enter');
    assert.equal(await show.getByRole('button', { name: 'Notes' }).getAttribute('aria-pressed'), 'true');
    assert.equal(await show.getByRole('status').textContent(), '1 / 2');
    await page.keyboard.press(' ');
    assert.equal(await show.getByRole('button', { name: 'Notes' }).getAttribute('aria-pressed'), 'false');
    assert.equal(await show.getByRole('status').textContent(), '1 / 2');
    await show.getByRole('button', { name: 'Exit' }).focus();
    await page.keyboard.press('Enter');
    assert.equal(await show.isVisible(), false);

    // Split at cursor with nothing to cut keeps the box being typed in
    await panel.getByRole('button', { name: '+ Text box' }).click();
    const typing = panel.getByLabel('Box text');
    await typing.fill('Only one sentence here.');
    await typing.press('End');
    await panel.getByRole('button', { name: 'Split at cursor' }).click();
    assert.match(await panel.getByRole('status').textContent(), /Nothing to split here/);
    assert.ok(await typing.evaluate((el) => el === document.activeElement), 'focus stays in the box');
    await page.keyboard.type(' And more.');
    await panel.getByRole('button', { name: 'Done' }).click();
    assert.equal(await typing.count(), 0, 'Done finishes typing');
    assert.match(await stored(page), /Only one sentence here\. And more\./);

    // Split on a linked one-sentence pin changes nothing: the box stays linked
    await page.evaluate(() => window.TeXglassViewer.insight().addPins([['label:first', 'self']]));
    await page.waitForFunction(() => document.querySelector('.tg-sb [data-sb="add-source"]'));
    await panel.locator('[data-sb="add-source"]').first().evaluate((b) => b.click());
    const linked = stage.locator('.tg-sb-k-ref');
    await linked.waitFor();
    await page.waitForTimeout(400); // the new box is fitted to its content after drawing
    const before = await stored(page);
    await linked.click();
    await panel.getByRole('button', { name: 'Split', exact: true }).click();
    assert.match(await panel.getByRole('status').textContent(), /Nothing to split/);
    assert.equal(await stored(page), before, 'nothing saved');
    assert.equal(await stage.locator('.tg-sb-k-ref').count(), 1);
    assert.equal(await panel.getByRole('button', { name: 'Copy to edit' }).isVisible(), true, 'still linked');

    // the browser's storage is full: the change stays in this tab, and the builder says so at once
    await page.evaluate(() => {
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (k, v) {
        if (String(k).startsWith('texglass:slide-outlines:')) throw new DOMException('full', 'QuotaExceededError');
        return set.call(this, k, v);
      };
    });
    assert.equal(await panel.getByRole('alert').isVisible(), false);
    await panel.getByLabel('Deck title').fill('Renamed deck');
    await panel.getByRole('alert').waitFor();
    assert.match(await panel.getByRole('alert').textContent(), /could not save/);
    await panel.getByRole('button', { name: 'Close the slide builder' }).click();
    if (!(await page.isVisible('#outline-open'))) await page.click('#more');
    await page.click('#outline-open');
    await panel.waitFor();
    assert.equal(await panel.getByLabel('Deck title').inputValue(), 'Renamed deck');
    assert.equal(await panel.getByRole('alert').isVisible(), true);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

/** A browser signed in to a fake gist account (any token tok, tok2, …), with the paper open. */
async function gistDevice(browser, gists, decksOn) {
  const context = await browser.newContext({ viewport: { width: 1400, height: 860 } });
  await context.route('https://api.github.com/**', (route) => {
    const req = route.request();
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const json = (status, body) => route.fulfill({ status, headers: cors, contentType: 'application/json', body: JSON.stringify(body) });
    if (!/^Bearer tok\d*$/.test(req.headers().authorization || '')) return json(401, {});
    const u = new URL(req.url());
    const body = req.postData() ? JSON.parse(req.postData()) : null;
    if (u.pathname === '/gists' && req.method() === 'GET') return json(200, [...gists.values()]);
    if (u.pathname === '/gists' && req.method() === 'POST') {
      const g = { id: 'g' + (gists.size + 1), public: body.public, files: {} };
      for (const [f, v] of Object.entries(body.files)) g.files[f] = { content: v.content };
      gists.set(g.id, g);
      return json(201, g);
    }
    const g = gists.get(u.pathname.split('/')[2]);
    if (!g) return json(404, {});
    if (req.method() === 'PATCH') for (const [f, v] of Object.entries(body.files)) g.files[f] = { content: v.content };
    return json(200, g);
  });
  const page = await context.newPage();
  await page.addInitScript((on) => {
    if (!localStorage.getItem('texglass:gist-token')) localStorage.setItem('texglass:gist-token', 'tok');
    if (on.on && localStorage.getItem('texglass:sync-decks') === null) localStorage.setItem('texglass:sync-decks', on.tag);
  }, { on: decksOn, tag: 'on:' + require('../src/notes-sync.js').hash('tok') });
  await serve(page);
  await openDoc(page);
  return page;
}

test('slide decks sync through the notes gist: made on one device, shown and deleted on another', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const gists = new Map();
    const device = (decksOn = true) => gistDevice(browser, gists, decksOn);
    const inGist = () => { const g = [...gists.values()][0]; const f = g && g.files['texglass-slides.json']; return f ? JSON.parse(f.content).papers.slides : null; };
    const until = async (f, what) => { const t0 = Date.now(); while (!f() && Date.now() - t0 < 10000) await new Promise((r) => setTimeout(r, 200)); assert.ok(f(), what); };
    const openBuilder = async (page) => {
      await page.click('#more');
      await page.click('#outline-open');
      const panel = page.getByRole('region', { name: 'Slide builder' });
      await panel.waitFor();
      return panel;
    };

    // off until ticked: a deck made with only notes sync on stays on the device
    const quiet = await device(false);
    const panelQ = await openBuilder(quiet);
    await panelQ.getByLabel('Deck title').fill('Never uploaded');
    await quiet.waitForFunction(() => document.getElementById('notes-sync').textContent && localStorage.getItem('texglass:gist-synced'));
    await quiet.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await quiet.waitForTimeout(3500);
    assert.ok(gists.size >= 1, 'notes sync ran');
    assert.ok(!JSON.stringify([...gists.values()]).includes('Never uploaded'), 'no deck without the opt-in');
    // the opt-in is in the sync dialog, off, and says what goes up
    await quiet.click('#more');
    await quiet.click('#notes-sync');
    const box = quiet.getByLabel('Also sync my slide decks');
    assert.equal(await box.isChecked(), false);
    assert.match(await quiet.textContent('#notes-sync-dialog'), /speaker notes/);
    await quiet.close();

    const laptop = await device();
    const panelA = await openBuilder(laptop);
    await panelA.getByLabel('Deck title').fill('Seminar talk');
    await panelA.getByRole('button', { name: '+ Text box' }).click();
    await panelA.getByLabel('Box text').fill('Made on the laptop with $x^2$.');
    await laptop.keyboard.press('Control+Enter');
    await until(() => (inGist()?.notes || []).some((n) => n.anchor.deck.title === 'Seminar talk' && /laptop/.test(JSON.stringify(n.anchor.deck))), 'the deck reaches the gist');

    const tablet = await device();
    await tablet.waitForFunction(() => Object.entries(localStorage).some(([k, v]) => k.startsWith('texglass:slide-outlines:') && v.includes('Seminar talk')));
    const panelB = await openBuilder(tablet);
    assert.equal(await panelB.getByLabel('Deck title').inputValue(), 'Seminar talk');
    assert.match(await panelB.locator('.tg-sb-edit').textContent(), /Made on the laptop with/);
    assert.equal(await panelB.locator('.tg-sb-edit .katex').count(), 1);

    // deleted on the tablet: gone from the laptop's open builder after its next sync
    tablet.once('dialog', (d) => d.accept());
    await panelB.locator('.tg-sb-more summary').click();
    await panelB.getByRole('button', { name: 'Delete deck' }).click();
    await until(() => { const g = inGist(); return g && !g.notes.some((n) => n.anchor.deck.title === 'Seminar talk'); }, 'the deletion reaches the gist');
    await laptop.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await laptop.waitForFunction(() => document.querySelector('.tg-sb [data-sb-field="deck"]').value === 'Untitled deck');
    assert.doesNotMatch(await panelA.textContent(), /Made on the laptop/);
  } finally {
    await browser.close();
  }
});

test('slide decks are never sent to a public gist', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const gist = { id: 'pub', public: true, files: { 'texglass-notes.json': { content: JSON.stringify({ texglass: 1, papers: {} }) } } };
    const patches = [];
    const context = await browser.newContext({ viewport: { width: 1400, height: 860 } });
    await context.route('https://api.github.com/**', (route) => {
      const req = route.request();
      const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      const json = (status, body) => route.fulfill({ status, headers: cors, contentType: 'application/json', body: JSON.stringify(body) });
      const u = new URL(req.url());
      if (u.pathname === '/gists' && req.method() === 'GET') return json(200, [gist]);
      if (req.method() === 'PATCH') { const body = JSON.parse(req.postData()); for (const [f, v] of Object.entries(body.files)) { patches.push(v.content); gist.files[f] = { content: v.content }; } }
      return json(200, gist);
    });
    const page = await context.newPage();
    await page.addInitScript((tag) => { localStorage.setItem('texglass:gist-token', 'tok'); localStorage.setItem('texglass:sync-decks', tag); }, 'on:' + require('../src/notes-sync.js').hash('tok'));
    await serve(page);
    await openDoc(page);
    await page.click('#more');
    await page.click('#outline-open');
    const panel = page.getByRole('region', { name: 'Slide builder' });
    await panel.waitFor();
    await panel.getByLabel('Deck title').fill('Kept off a public gist');
    await page.waitForFunction(() => localStorage.getItem('texglass:decks-sync-error'), null, { timeout: 10000 });
    assert.match(await page.evaluate(() => localStorage.getItem('texglass:decks-sync-error')), /unlisted GitHub Gist/);
    assert.ok(!patches.some((c) => c.includes('Kept off a public gist')));
    assert.ok(!gist.files['texglass-slides.json'], 'no slides file in a public gist');
  } finally {
    await browser.close();
  }
});

test('the slide-deck tick is for one sign-in: signing out or using another token turns it off', { skip: !chromium && 'Playwright is not installed' }, async (t) => {
  let browser;
  try { browser = await chromium.launch(); } catch (e) { t.skip('no browser: ' + e.message.split('\n')[0]); return; }
  try {
    const gists = new Map();
    const page = await gistDevice(browser, gists, false);
    const openSync = async () => { await page.click('#more'); await page.click('#notes-sync'); await page.locator('#notes-sync-dialog').waitFor(); };
    const box = page.getByLabel('Also sync my slide decks');
    await openSync();
    assert.equal(await box.isChecked(), false);
    await box.check();
    await page.waitForFunction(() => !/Checking/.test(document.getElementById('notes-sync-message').textContent));
    assert.equal(await box.isChecked(), true, 'a private gist: the tick stays');
    // another token: off again
    await page.getByRole('button', { name: 'Use another token' }).click();
    await page.fill('#notes-sync-token', 'tok2');
    await page.getByRole('button', { name: 'Use this token' }).click();
    await page.waitForFunction(() => /Signed in/.test(document.getElementById('notes-sync-message').textContent));
    assert.equal(await box.isChecked(), false, 'a new token needs a new tick');
    await box.check();
    await page.waitForFunction(() => !/Checking/.test(document.getElementById('notes-sync-message').textContent));
    assert.equal(await box.isChecked(), true);
    // sign out, sign in again: off
    await page.getByRole('button', { name: 'Sign out' }).click();
    assert.equal(await page.evaluate(() => localStorage.getItem('texglass:sync-decks')), null);
    await openSync();
    assert.equal(await box.isVisible(), false, 'nothing to tick before signing in');
    await page.fill('#notes-sync-token', 'tok2');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.waitForFunction(() => /Signed in/.test(document.getElementById('notes-sync-message').textContent));
    assert.equal(await box.isChecked(), false);
  } finally {
    await browser.close();
  }
});
