'use strict';
// The preview's own shortcuts (Ctrl+F, Ctrl+G, F3, Alt+Left, Ctrl+-, Ctrl+0, …)
// work only while the keyboard is in the editor area. activeWebviewPanelId
// alone stays true while the preview is merely the last active editor, so they
// took the keys from the terminal, the chat or the sidebar's boxes (Ctrl+F there
// opened the preview's find bar and moved the keyboard into it).
const test = require('node:test');
const assert = require('node:assert/strict');
const pkg = require('../package.json');

test('preview shortcuts need the keyboard in the editor area', () => {
  const preview = pkg.contributes.keybindings.filter((k) => /activeWebviewPanelId == 'texglass\.preview'/.test(k.when || ''));
  assert.ok(preview.length >= 10);
  for (const k of preview) assert.match(k.when, /&& editorAreaFocus\b/, `${k.key} (${k.command})`);
});
