/*
 * The AI assistant: a droid button in the lower right corner of the viewer
 * that opens a chat about the open paper. The reader brings their own AI
 * account: an API key for Anthropic, OpenAI, Google Gemini or OpenRouter, or a
 * model running on their own computer with Ollama. TeXglass runs no server:
 * the page talks to the provider directly, with the reader's key.
 *
 * The model can read the paper and act in TeXglass through the tools of
 * src/agent-tools.js (go to a result, write margin notes, pin, make slides,
 * change settings). Each change shows a line with Undo; deleting asks first.
 *
 *   const ai = TeXglassAssistant.attach({
 *     document, tools,                    // tools from TeXglassAgentTools.make(host)
 *     store, session,                     // { get, set, remove }: localStorage and sessionStorage
 *     paper: () => ({ key, rev, title } | null), // key: changes when another document is opened;
 *                                         // rev: when its source changes (editor, reload from disk)
 *     allowed: () => true,                // false: no assistant for this paper (from a private repository)
 *     renderMath: (tex, display) => html, // maths in the answers (KaTeX)
 *     isExtension: false,                 // where the key is kept (says so in the setup)
 *     fetch,                              // optional, for tests
 *   });
 *   ai.setEnabled(true | false); ai.open(); ai.close(); ai.isOpen();
 *   ai.canAsk(); ai.ask(prompt, shown);  // askAI: send a prompt to the chat (shown: its short form)
 *   ai.paperChanged();                  // another paper opened: stops the answer, starts a new chat
 *   ai.keys(); ai.forgetKeys(id?); ai.openSetup(); ai.status(); // Settings → Sign-ins and keys
 *
 * A question is bound to the paper open when it was sent, and to its source
 * text: if another paper is opened, the source is edited or reloaded (the
 * chat then goes on), or the paper may not be sent, the answer stops before the next
 * tool runs or the next request leaves. Tools that read the reader's own notes,
 * pins or decks (personal in src/agent-tools.js) ask the reader first, once per
 * chat and kind.
 *
 * Keys: kept for this browser session (sessionStorage) unless the reader ticks
 * "Remember on this device" (localStorage). Never put in the notes gist.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TeXglassAssistant = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const PROVIDERS = {
    anthropic: { label: 'Anthropic (Claude)', kind: 'anthropic', base: 'https://api.anthropic.com/v1', model: 'claude-opus-5-5',
      keyUrl: 'https://console.anthropic.com/settings/keys', keyHint: 'sk-ant-…' },
    openai: { label: 'OpenAI (ChatGPT models)', kind: 'openai', base: 'https://api.openai.com/v1', model: '',
      keyUrl: 'https://platform.openai.com/api-keys', keyHint: 'sk-…' },
    gemini: { label: 'Google Gemini', kind: 'openai', base: 'https://generativelanguage.googleapis.com/v1beta/openai', model: '',
      keyUrl: 'https://aistudio.google.com/apikey', keyHint: 'AIza…' },
    openrouter: { label: 'OpenRouter (many models)', kind: 'openai', base: 'https://openrouter.ai/api/v1', model: '',
      keyUrl: 'https://openrouter.ai/keys', keyHint: 'sk-or-…' },
    ollama: { label: 'Ollama (on this computer)', kind: 'openai', base: 'http://localhost:11434/v1', model: '', noKey: true,
      keyUrl: 'https://ollama.com/download' },
  };
  // Anthropic models that take the server-side fallback on a refusal
  const FALLBACKS = /^claude-(fable-5-[12]|opus-5(-5)?|sonnet-5-5)$/;
  const MAX_ROUNDS = 30; // model calls for one question (read_paper pages a long paper)
  const K = 'texglass:ai-';

  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  // the head's enlarge button: out to a side panel, back to the small window
  const WIDE = '<svg class="tg-ai-wide-on" viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7"/></svg>';
  const NARROW = '<svg class="tg-ai-wide-off" viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 10h-6V4M14 10l7-7M4 14h6v6M10 14l-7 7"/></svg>';
  const DROID = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M12 3v2.2"/><circle cx="12" cy="2.6" r="0.9" fill="currentColor" stroke="none"/>' +
    '<rect x="4.5" y="5.5" width="15" height="11" rx="4.5"/><circle cx="9.3" cy="11" r="1.4" fill="currentColor" stroke="none"/><circle cx="14.7" cy="11" r="1.4" fill="currentColor" stroke="none"/>' +
    '<path d="M2.6 10v3M21.4 10v3M8.5 19.5h7M10 16.5v3M14 16.5v3"/></svg>';

  function systemPrompt(paper) {
    return [
      'You are the assistant built into TeXglass, a reader for LaTeX mathematics papers. You help the reader understand the paper and work with it.',
      paper ? `The open paper is “${paper.title || 'untitled'}”.` : 'No paper is open yet.',
      'Read the paper with the tools (paper_overview first, then read_section, read_result, search_text, current_view; read_paper, list_results, list_notation, list_references and dependency_map for the whole paper; read_source for the LaTeX itself: macros, labels, how something is typeset) instead of guessing what it says. read_paper and read_source come in pages: go on with from = next only while you still need more. Quote the paper’s numbering (Theorem 2.1, (3.4), §2).',
      'The reader’s own notes, pins and slide decks are private: list_notes, list_pins (their pins and each pin set with its items and notes) and list_slide_decks ask the reader before anything is shared with you, so call them only when the task needs them. If the reader says no, carry on without them.',
      'You can act in TeXglass: go_to, add_note and edit_note (margin notes), pin (results, equations, figures, tables, proofs) and pin_text (words, a paragraph or the reader’s selection), save_pin_set, remove_from_pin_set, order_pin_set and delete_pin_set (pin sets), create_slide_deck and add_slides (read_slide_deck, edit_slide, reorder_slides, remove_slide_box and remove_slides edit a deck; export_slide_deck prints it or downloads Markdown), change_setting, open_arxiv_paper, open_tex (opens LaTeX you wrote in place of the paper). Do what the reader asks; each change you make shows the reader an Undo button. Only delete things when asked; the reader is asked to confirm.',
      'Margin notes and slides: short, plain sentences; maths in $…$ (inline) or $$…$$ (display), in the paper’s notation and macros.',
      'Answers: short and plain, maths in $…$. Cite IDs supplied by a tool or selection inline as [[source:S3]] next to the claim the passage supports. Never invent IDs. Label a step you supplied, rather than one in the paper, Inferred step. Say when the paper does not settle something.',
    ].join('\n');
  }

  // --- the two kinds of API -------------------------------------------------------

  async function errorOf(res) {
    let msg = '';
    try { const j = await res.json(); msg = (j.error && (j.error.message || j.error)) || j.message || ''; } catch (e) { /* not JSON */ }
    if (res.status === 401 || res.status === 403) return new Error('The provider refused the key' + (msg ? ': ' + msg : '.'));
    if (res.status === 429) return new Error('The provider says too many requests or no credit left' + (msg ? ': ' + msg : '.'));
    return new Error(`The provider answered ${res.status}` + (msg ? ': ' + msg : '.'));
  }

  const CUT_OFF = 'The connection closed before the answer was finished. Ask again to get the rest.';

  /** Is this answer a stream of server-sent events (else one JSON body)? */
  const isStream = (res) => /text\/event-stream/i.test((res.headers && res.headers.get && res.headers.get('content-type')) || '');

  /**
   * Read server-sent events from a fetch response, calling on(data) with each event's
   * data (a string). Comments (": keep-alive") and other fields are skipped.
   */
  async function readEvents(res, on) {
    let buf = '', data = [];
    const line = (l) => {
      if (l.endsWith('\r')) l = l.slice(0, -1);
      if (l === '') {
        if (data.length) { const d = data.join('\n'); data = []; on(d); }
        return;
      }
      if (l[0] === ':') return;
      const i = l.indexOf(':');
      if ((i < 0 ? l : l.slice(0, i)) !== 'data') return;
      data.push(l.slice(i + 1).replace(/^ /, ''));
    };
    const feed = (chunk) => {
      buf += chunk;
      let n;
      while ((n = buf.indexOf('\n')) >= 0) { line(buf.slice(0, n)); buf = buf.slice(n + 1); }
    };
    if (res.body && res.body.getReader) {
      const reader = res.body.getReader(), dec = new TextDecoder();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        feed(dec.decode(value, { stream: true }));
      }
      feed(dec.decode());
    } else {
      feed(await res.text());
    }
    feed('\n\n');
  }

  /** The text of an answer still being written, without a formula or source mark cut in half. */
  function settled(text) {
    let t = String(text || '').replace(/\[\[source:S\d+\]\]/g, '').replace(/\[(\[[^\]\n]*)?$/, '');
    if (t.split('$$').length % 2 === 0) t = t.slice(0, t.lastIndexOf('$$'));
    if (t.lastIndexOf('\\[') > t.lastIndexOf('\\]')) t = t.slice(0, t.lastIndexOf('\\['));
    if (t.lastIndexOf('\\(') > t.lastIndexOf('\\)')) t = t.slice(0, t.lastIndexOf('\\('));
    // inline $…$ stays on one line: an odd number of single $ on the last line opens one
    const nl = t.lastIndexOf('\n') + 1;
    const last = t.slice(nl).replace(/\$\$[\s\S]*?\$\$/g, (m) => ' '.repeat(m.length));
    const singles = (last.match(/\$/g) || []).length;
    if (singles % 2) t = t.slice(0, nl + last.lastIndexOf('$'));
    return t;
  }

  /**
   * An Anthropic answer as a list of content blocks, from its stream. Text, tool input and
   * thinking arrive in pieces (deltas); every block is kept whole, as the API sent it, to go
   * back in the history. onText(text) is called with the answer's text so far.
   */
  async function anthropicStream(res, onText) {
    const blocks = [];
    let stop = null, ended = false;
    const textNow = () => blocks.filter((b) => b && b.type === 'text').map((b) => b.text).join('\n\n');
    await readEvents(res, (d) => {
      let ev;
      try { ev = JSON.parse(d); } catch (e) { return; }
      if (ev.type === 'error') throw new Error((ev.error && ev.error.message) || 'The provider stopped the answer.');
      if (ev.type === 'content_block_start') {
        const b = Object.assign({}, ev.content_block);
        if (b.type === 'tool_use') { b.input = {}; b.json = ''; }
        blocks[ev.index] = b;
      } else if (ev.type === 'content_block_delta') {
        const b = blocks[ev.index], x = ev.delta || {};
        if (!b) return;
        if (x.type === 'text_delta') { b.text = (b.text || '') + x.text; if (onText) onText(textNow()); }
        else if (x.type === 'input_json_delta') b.json += x.partial_json || '';
        else if (x.type === 'thinking_delta') b.thinking = (b.thinking || '') + x.thinking;
        else if (x.type === 'signature_delta') b.signature = x.signature;
        else if (x.type === 'citations_delta') (b.citations = b.citations || []).push(x.citation);
      } else if (ev.type === 'content_block_stop') {
        const b = blocks[ev.index];
        if (b && b.type === 'tool_use') {
          try { b.input = b.json ? JSON.parse(b.json) : {}; } catch (e) { b.input = {}; b.bad = true; }
          delete b.json;
        }
      } else if (ev.type === 'message_delta') {
        if (ev.delta && ev.delta.stop_reason) stop = ev.delta.stop_reason;
      } else if (ev.type === 'message_stop') ended = true;
    });
    // a stream that closes before message_stop is cut off: nothing of it runs or goes in the history
    if (!ended) throw new Error(CUT_OFF);
    let content = blocks.filter(Boolean);
    // a model that declined part-way hands over to a fallback model at a 'fallback' block: of
    // what came before it only the text goes back (the API's rule), and its tool calls never run
    let cut = -1;
    content.forEach((b, i) => { if (b.type === 'fallback') cut = i; });
    if (cut >= 0) content = content.filter((b, i) => i >= cut || b.type === 'text');
    const bad = new Set();
    content = content.map((b) => {
      if (b.type !== 'tool_use' || !b.bad) return b;
      const c = Object.assign({}, b);
      delete c.bad;
      bad.add(c.id);
      return c;
    });
    return { content, stop_reason: stop, bad };
  }

  /** An OpenAI-style answer (chat/completions) from its stream, as the one message it adds up to. */
  async function openaiStream(res, onText) {
    let text = '', finish = null, done = false;
    const calls = [];
    await readEvents(res, (d) => {
      if (d.trim() === '[DONE]') { done = true; return; }
      let j;
      try { j = JSON.parse(d); } catch (e) { return; }
      if (j.error) throw new Error(j.error.message || String(j.error));
      const choice = (j.choices || [])[0];
      if (!choice) return;
      const x = choice.delta || choice.message || {};
      if (typeof x.content === 'string' && x.content) { text += x.content; if (onText) onText(text); }
      for (const tc of x.tool_calls || []) {
        // index says which call a piece belongs to; some providers send each call whole without it
        let i = typeof tc.index === 'number' ? tc.index : -1;
        if (i < 0 && tc.id) i = calls.findIndex((c) => c && c.id === tc.id);
        if (i < 0) i = calls.length;
        const c = calls[i] || (calls[i] = { id: '', type: 'function', function: { name: '', arguments: '' } });
        if (tc.id) c.id = tc.id;
        // anything else on the call (Gemini's thought signature in extra_content) goes back as sent
        for (const k of Object.keys(tc)) if (!/^(index|id|type|function)$/.test(k)) c[k] = tc[k];
        const fn = tc.function || {};
        if (fn.name) c.function.name = fn.name;
        if (fn.arguments != null) c.function.arguments += typeof fn.arguments === 'string' ? fn.arguments : JSON.stringify(fn.arguments);
      }
      if (choice.finish_reason) finish = choice.finish_reason;
    });
    if (!finish && !done) throw new Error(CUT_OFF);
    const tool_calls = calls.filter(Boolean).map((c, i) => Object.assign(c, { id: c.id || 'call_' + i }));
    return { choices: [{ finish_reason: finish, message: Object.assign({ role: 'assistant', content: text }, tool_calls.length ? { tool_calls } : {}) }] };
  }

  /**
   * One model call. history is in the provider's own format; returns
   * { text, calls: [{ id, name, input }], cut, push(results) }. The answer is streamed:
   * onText(text so far) is called as it is written (a provider that answers in one piece
   * is read as before).
   */
  const API = {
    anthropic: {
      headers: (key) => ({ 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' }),
      async call(f, p, key, model, system, tools, history, signal, onText) {
        // cache_control: the conversation so far (the paper read by tools) is cached, so each
        // step of an answer costs the new part only
        const body = { model, max_tokens: 64000, stream: true, cache_control: { type: 'ephemeral' }, system, messages: history,
          tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.input_schema })) };
        const headers = API.anthropic.headers(key);
        let res;
        if (FALLBACKS.test(model)) {
          // a refusal is answered by another model in the same call
          res = await f(p.base + '/messages', { method: 'POST', signal, headers: Object.assign({ 'anthropic-beta': 'server-side-fallback-2026-07-01' }, headers),
            body: JSON.stringify(Object.assign({ fallbacks: 'default' }, body)) });
          if (res.status === 400) res = null; // not on this account: ask again without it
        }
        if (!res) res = await f(p.base + '/messages', { method: 'POST', signal, headers, body: JSON.stringify(body) });
        if (!res.ok) throw await errorOf(res);
        const data = isStream(res) ? await anthropicStream(res, onText) : await res.json();
        const bad = data.bad || new Set();
        history.push({ role: 'assistant', content: data.content });
        const text = data.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n\n');
        const calls = data.content.filter((b) => b.type === 'tool_use').map((b) => ({ id: b.id, name: b.name, input: bad.has(b.id) ? { __bad: true } : b.input || {} }));
        return {
          text: data.stop_reason === 'refusal' && !text ? 'The model declined to answer this.' : text,
          calls,
          cut: data.stop_reason === 'max_tokens',
          push(results) {
            history.push({ role: 'user', content: results.map((r) => ({ type: 'tool_result', tool_use_id: r.id, content: r.content, is_error: !!r.error })) });
          },
        };
      },
      user: (text) => ({ role: 'user', content: text }),
      async models(f, p, key) {
        const res = await f(p.base + '/models?limit=100', { headers: API.anthropic.headers(key) });
        if (!res.ok) throw await errorOf(res);
        return ((await res.json()).data || []).map((m) => m.id);
      },
    },
    openai: {
      headers: (key) => Object.assign({ 'content-type': 'application/json' }, key ? { authorization: 'Bearer ' + key } : {}),
      async call(f, p, key, model, system, tools, history, signal, onText) {
        const body = { model, stream: true, messages: [{ role: 'system', content: system }].concat(history),
          tools: tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input_schema } })) };
        const res = await f(p.base + '/chat/completions', { method: 'POST', signal, headers: API.openai.headers(key), body: JSON.stringify(body) });
        if (!res.ok) throw await errorOf(res);
        const data = isStream(res) ? await openaiStream(res, onText) : await res.json();
        const choice = (data.choices || [])[0] || {};
        const m = choice.message || { role: 'assistant', content: '' };
        const keep = { role: 'assistant', content: m.content || '' };
        if (m.tool_calls && m.tool_calls.length) keep.tool_calls = m.tool_calls;
        history.push(keep);
        const calls = (m.tool_calls || []).map((c) => {
          let input = {};
          try { input = JSON.parse((c.function && c.function.arguments) || '{}') || {}; } catch (e) { input = { __bad: true }; }
          return { id: c.id, name: c.function && c.function.name, input };
        });
        return {
          text: typeof m.content === 'string' ? m.content : '',
          calls,
          cut: choice.finish_reason === 'length',
          push(results) {
            for (const r of results) history.push({ role: 'tool', tool_call_id: r.id, content: r.content });
          },
        };
      },
      user: (text) => ({ role: 'user', content: text }),
      async models(f, p, key) {
        const res = await f(p.base + '/models', { headers: API.openai.headers(key) });
        if (!res.ok) throw await errorOf(res);
        return ((await res.json()).data || []).map((m) => String(m.id).replace(/^models\//, ''));
      },
    },
  };

  /** Answers as HTML: paragraphs, "- " lists, **bold**, `code`, and maths. */
  function answerHtml(text, renderMath, sourceHtml = () => '') {
    const maths = [];
    let s = String(text || '').replace(/\u0000/g, '').replace(/\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\$([^$\n]+?)\$|\\\(([\s\S]+?)\\\)/g, (all, d1, d2, i1, i2) => {
      const display = d1 != null || d2 != null;
      const tex = d1 ?? d2 ?? i1 ?? i2;
      let html;
      try { html = renderMath ? renderMath(tex, display) : esc(all); } catch (e) { html = '<code>' + esc(all) + '</code>'; }
      maths.push(html);
      return `\u0000${maths.length - 1}\u0000`;
    });
    s = esc(s).replace(/\[\[source:(S[1-9]\d{0,5})\]\]/g, (_, id) => {
      maths.push(sourceHtml(id));
      return `\u0000${maths.length - 1}\u0000`;
    })
      .replace(/`([^`\n]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    const out = [];
    for (const para of s.split(/\n{2,}/)) {
      const lines = para.split('\n');
      if (lines.every((l) => /^\s*([-*•]|\d+\.)\s/.test(l))) {
        const ordered = /^\s*\d+\./.test(lines[0]);
        out.push(`<${ordered ? 'ol' : 'ul'}>` + lines.map((l) => '<li>' + l.replace(/^\s*([-*•]|\d+\.)\s+/, '') + '</li>').join('') + `</${ordered ? 'ol' : 'ul'}>`);
      } else if (/^#{1,4}\s/.test(para)) {
        out.push('<p><strong>' + para.replace(/^#{1,4}\s+/, '') + '</strong></p>');
      } else if (para.trim()) {
        out.push('<p>' + lines.join('<br>') + '</p>');
      }
    }
    return out.join('').replace(/\u0000(\d+)\u0000/g, (_, i) => maths[+i]);
  }

  function attach(o) {
    const doc = o.document || document;
    const win = doc.defaultView || window;
    const f = o.fetch || ((...a) => win.fetch(...a));
    const tools = o.tools || [];
    const byName = new Map(tools.map((t) => [t.name, t]));
    const store = o.store, session = o.session || o.store;

    // --- the button and the panel ----------------------------------------------------

    const fab = doc.createElement('button');
    fab.type = 'button';
    fab.className = 'tg-ai-fab';
    fab.title = 'AI assistant';
    fab.setAttribute('aria-label', 'AI assistant');
    fab.setAttribute('aria-expanded', 'false');
    fab.innerHTML = DROID;
    fab.hidden = true;

    const panel = doc.createElement('section');
    panel.className = 'tg-ai';
    panel.hidden = true;
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'AI assistant');
    panel.innerHTML =
      '<div class="tg-ai-head"><span class="tg-ai-title">' + DROID + '<span>Assistant</span></span>' +
      '<span class="tg-ai-model"></span>' +
      '<button type="button" class="tg-ai-new" title="New chat" aria-label="New chat">New chat</button>' +
      '<button type="button" class="tg-ai-gear" title="Provider and key" aria-label="Provider and key" aria-pressed="false">' +
      '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="8" cy="14" r="4"/><path d="M11 11l8.5-8.5M16 6l2.5 2.5M14 8l2 2"/></svg></button>' +
      '<button type="button" class="tg-ai-wide" aria-pressed="false">' + WIDE + NARROW + '</button>' +
      '<button type="button" class="tg-ai-close" aria-label="Close">×</button></div>' +
      '<form class="tg-ai-setup" hidden>' +
      '<p class="tg-ai-intro">Use your own AI account. TeXglass sends your questions and the parts of the paper the assistant reads straight to the provider you choose, with your key; nothing goes through TeXglass. Your own notes, pins and slide decks are sent only if you say yes when the assistant asks for them.</p>' +
      '<label>Provider<select class="tg-ai-provider">' + Object.entries(PROVIDERS).map(([id, p]) => `<option value="${id}">${esc(p.label)}</option>`).join('') + '</select></label>' +
      '<label class="tg-ai-keyrow">API key<input class="tg-ai-key" type="password" autocomplete="off" spellcheck="false"></label>' +
      '<p class="tg-ai-keylink"></p>' +
      '<label>Model<input class="tg-ai-modelname" list="tg-ai-models" autocomplete="off" spellcheck="false" placeholder="Pick or type a model"></label>' +
      '<datalist id="tg-ai-models"></datalist>' +
      '<p class="tg-ai-models-say" aria-live="polite"></p>' +
      '<label class="tg-ai-check"><input type="checkbox" class="tg-ai-remember"> Remember the key on this device</label>' +
      '<p class="tg-ai-where"></p>' +
      '<div class="tg-ai-setup-foot"><button type="button" class="tg-ai-forget">Forget key</button><button type="submit" class="primary">Save</button></div>' +
      '</form>' +
      '<div class="tg-ai-log" aria-live="polite"></div>' +
      '<div class="tg-ai-chips"></div>' +
      '<form class="tg-ai-ask"><textarea class="tg-ai-input" rows="2" placeholder="Ask about the paper, or ask for notes or slides…" aria-label="Message"></textarea>' +
      '<button type="submit" class="tg-ai-send primary">Send</button><button type="button" class="tg-ai-stop" hidden>Stop</button></form>';
    (o.container || doc.body).append(fab, panel);

    const $ = (s) => panel.querySelector(s);
    const log = $('.tg-ai-log'), setup = $('.tg-ai-setup'), ask = $('.tg-ai-ask'), input = $('.tg-ai-input');
    const providerSel = $('.tg-ai-provider'), keyIn = $('.tg-ai-key'), modelIn = $('.tg-ai-modelname'), remember = $('.tg-ai-remember');
    const chips = $('.tg-ai-chips');
    const CHIPS = [
      ['Summarise the section on screen', 'Summarise the section I am reading, in a few sentences.'],
      ['Explain what is on screen', 'Explain the result or passage on my screen: what it says, why it matters, and the idea of the proof.'],
      ['Notes on the main results', 'Find the main results of the paper and write a short margin note on each saying what it says in plain words.'],
      ['Slides from my pins', 'Make a short slide deck from what I have pinned (or, if nothing is pinned, from the main results), one result per slide.'],
    ];
    chips.innerHTML = CHIPS.map(([label], i) => `<button type="button" data-chip="${i}">${esc(label)}</button>`).join('');

    // --- settings: provider, key, model ------------------------------------------------

    const provider = () => (PROVIDERS[store.get(K + 'provider')] ? store.get(K + 'provider') : 'anthropic');
    const keyOf = (id) => session.get(K + 'key:' + id) || store.get(K + 'key:' + id) || '';
    const modelOf = (id) => store.get(K + 'model:' + id) || PROVIDERS[id].model;
    const ready = () => { const id = provider(); return !!modelOf(id) && (PROVIDERS[id].noKey || !!keyOf(id)); };

    function fillSetup(id) {
      const p = PROVIDERS[id];
      providerSel.value = id;
      keyIn.value = keyOf(id);
      keyIn.placeholder = p.keyHint || '';
      $('.tg-ai-keyrow').hidden = !!p.noKey;
      remember.closest('label').hidden = !!p.noKey;
      $('.tg-ai-forget').hidden = !!p.noKey;
      remember.checked = !!store.get(K + 'key:' + id);
      modelIn.value = modelOf(id);
      $('.tg-ai-keylink').innerHTML = p.noKey
        ? `Install <a href="${p.keyUrl}" target="_blank" rel="noopener">Ollama</a>, pull a model that can use tools, and start it with <code>OLLAMA_ORIGINS=${esc(win.location.origin)}</code> so this page may reach it. Nothing leaves your computer.`
        : `<a href="${p.keyUrl}" target="_blank" rel="noopener">Get a key</a>. You pay the provider for what you use.`;
      $('.tg-ai-where').textContent = p.noKey ? '' : o.isExtension
        ? 'Without “Remember”, the key is forgotten when you close the browser. Remembered keys stay in this extension only.'
        : 'Without “Remember”, the key is forgotten when you close this tab. A remembered key is kept in this browser, where other pages of this site could read it; give it a spending limit.';
      $('.tg-ai-models-say').textContent = '';
      $('#tg-ai-models').innerHTML = '';
      loadModels(id);
    }
    let modelsAsk = 0;
    async function loadModels(id) {
      const p = PROVIDERS[id];
      const key = keyIn.value.trim();
      if (!p.noKey && !key) return;
      const n = ++modelsAsk;
      const say = $('.tg-ai-models-say');
      say.textContent = 'Looking up models…';
      try {
        const list = await API[p.kind].models(f, p, key);
        if (n !== modelsAsk) return;
        $('#tg-ai-models').innerHTML = list.map((m) => `<option value="${esc(m)}">`).join('');
        say.textContent = list.length ? `${list.length} models available.` : '';
        if (!modelIn.value && list.length) modelIn.value = list[0];
      } catch (e) {
        if (n !== modelsAsk) return;
        say.textContent = p.noKey ? 'Ollama did not answer. Is it running, with OLLAMA_ORIGINS set?' : e.message;
      }
    }
    providerSel.addEventListener('change', () => fillSetup(providerSel.value));
    keyIn.addEventListener('change', () => loadModels(providerSel.value));
    setup.addEventListener('submit', (e) => {
      e.preventDefault();
      const id = providerSel.value;
      store.set(K + 'provider', id);
      const key = keyIn.value.trim();
      session.remove(K + 'key:' + id);
      store.remove(K + 'key:' + id);
      if (key && !PROVIDERS[id].noKey) (remember.checked ? store : session).set(K + 'key:' + id, key);
      if (modelIn.value.trim()) store.set(K + 'model:' + id, modelIn.value.trim());
      if (!ready()) { $('.tg-ai-models-say').textContent = PROVIDERS[id].noKey ? 'Choose a model.' : 'Add a key and choose a model.'; return; }
      if (provider() !== chatProvider) newChat();
      showSetup(false);
      input.focus();
    });
    $('.tg-ai-forget').addEventListener('click', () => {
      const id = providerSel.value;
      session.remove(K + 'key:' + id);
      store.remove(K + 'key:' + id);
      keyIn.value = '';
      remember.checked = false;
      $('.tg-ai-models-say').textContent = 'The key is forgotten on this device.';
    });
    function showSetup(on) {
      setup.hidden = !on;
      log.hidden = chips.hidden = ask.hidden = on;
      $('.tg-ai-gear').setAttribute('aria-pressed', on ? 'true' : 'false');
      if (on) { fillSetup(provider()); (PROVIDERS[provider()].noKey ? modelIn : keyIn).focus(); }
      else { showModel(); chips.hidden = history.length > 0; }
    }
    function showModel() {
      $('.tg-ai-model').textContent = ready() ? modelOf(provider()) : '';
    }
    $('.tg-ai-gear').addEventListener('click', () => showSetup(setup.hidden));

    // --- the conversation --------------------------------------------------------------

    let history = [];
    let chatProvider = provider();
    let running = null; // AbortController of the question being answered
    let shared = new Set(); // kinds of the reader's own data they agreed to send in this chat
    // The paper a chat (and the question being answered) belongs to: its key when sent.
    const paperKey = () => { const p = o.paper(); return p ? p.key || p.title || '' : null; };
    const paperRev = () => { const p = o.paper(); return p ? p.rev || '' : null; };
    const allowed = () => !o.allowed || o.allowed() !== false;
    let chatKey;
    let turnKey, turnRev;
    class Stale extends Error {}
    /** Whether the answer may go on: same paper as when it was asked, and one that may be sent. */
    const still = () => paperKey() === turnKey && paperRev() === turnRev && allowed();

    let chatSerial = 0;
    let sources = new Map(), ids = new WeakMap(), pending = null;
    const inPaper = (el) => !!el?.isConnected && !!o.sourceRoot?.contains(el);
    function source(el, title, linkEl = el) {
      if (!inPaper(el) || sources.size >= 1000) return undefined;
      const previous = ids.get(el);
      if (previous && sources.get(previous)?.rev === turnRev) return previous;
      const id = 'S' + (sources.size + 1);
      ids.set(el, id);
      sources.set(id, { el, linkEl, title: String(title || 'Passage').trim().slice(0, 150), rev: turnRev });
      return id;
    }
    function clearPending() {
      if (pending && input.value === pending.text) input.value = '';
      pending = null;
    }
    /** An answer with its source buttons; withSave adds Save as note (the final reply of a turn). */
    function answer(text, anchor, withSave = true) {
      const key = turnKey, rev = turnRev;
      const current = () => paperKey() === key && paperRev() === rev && allowed();
      const cited = new Map();
      const el = line('tg-ai-bot', answerHtml(text, o.renderMath, (id) => {
        const ref = sources.get(id);
        if (!ref || ref.rev !== rev || !inPaper(ref.el)) return '';
        cited.set(id, ref);
        return `<button class="tg-ai-source" type="button" data-ai-source="${id}" title="Go to source">${esc(ref.title)}</button>`;
      }));
      const isOverlay = () => panel.parentNode !== o.dock;
      const restore = (button) => {
        if (!current() || !button.isConnected) return false;
        if (panel.hidden) open();
        button.focus({ preventScroll: true });
        return true;
      };
      const say = (message) => {
        let status = el.querySelector('.tg-ai-answer-status');
        if (!status) {
          status = doc.createElement('div');
          status.className = 'tg-ai-answer-status tg-ai-error';
          status.setAttribute('role', 'status');
          el.append(status);
        }
        status.textContent = message;
      };
      el.querySelectorAll('[data-ai-source]').forEach((button) => button.addEventListener('click', () => {
        const ref = cited.get(button.dataset.aiSource);
        if (!current() || !inPaper(ref?.el)) return say('This source is no longer available. Ask again about this version.');
        if (isOverlay()) close();
        o.showSource?.(ref.el, () => restore(button));
      }));
      if (!withSave || !o.editAnswerNote || !o.noteAvailable?.() || !inPaper(anchor) && !cited.size) return;
      const actions = doc.createElement('div'), save = doc.createElement('button');
      actions.className = 'tg-ai-answer-actions';
      save.type = 'button';
      save.className = 'tg-ai-save-answer';
      save.textContent = 'Save as note';
      actions.append(save);
      el.append(actions);
      save.addEventListener('click', () => {
        const first = cited.values().next().value;
        const at = inPaper(anchor) ? anchor : first?.el;
        if (!current() || !inPaper(at)) return say('This passage changed. Ask again before saving a note.');
        if (!o.noteAvailable?.()) return say('Turn on Notes in Settings to save this explanation.');
        const draft = text.replace(/\[\[source:(S[1-9]\d{0,5})\]\]/g, (_, id) => {
          const ref = cited.get(id);
          if (!ref) return '';
          const title = ref.title.replace(/[\[\]]/g, '');
          const target = inPaper(ref.linkEl) && o.noteSource?.(ref.linkEl);
          if (!target) return title;
          const label = ref.linkEl === ref.el ? title : title.replace(/^Proof of /, '');
          return `[${label}](#${target})`;
        }).trim();
        if (!draft) return say('There is no explanation to save.');
        if (isOverlay()) close();
        if (!o.editAnswerNote(at, draft, () => restore(save))) {
          restore(save);
          say('Could not open a note here. Finish any other note you are editing first.');
        }
      });
    }
    function newChat() {
      chatSerial++;
      if (running) running.abort();
      history = [];
      shared = new Set();
      chatProvider = provider();
      chatKey = undefined;
      sources = new Map();
      ids = new WeakMap();
      clearPending();
      log.innerHTML = '';
      chips.hidden = false;
    }
    /** Another paper was opened: stop, and start a new chat about it. */
    function paperChanged() {
      if (pending && (pending.key !== paperKey() || pending.rev !== paperRev() || !allowed())) clearPending();
      if (!allowed()) { if (running) running.abort(); close(); }
      if (chatKey === undefined || chatKey === paperKey()) return;
      const had = history.length > 0;
      newChat();
      if (had) line('tg-ai-error', 'Another paper is open, so this is a new chat about it.');
    }
    $('.tg-ai-new').addEventListener('click', () => { newChat(); if (setup.hidden) input.focus(); });

    function line(cls, html) {
      const el = doc.createElement('div');
      el.className = 'tg-ai-msg ' + cls;
      el.innerHTML = html;
      log.appendChild(el);
      log.scrollTop = log.scrollHeight;
      return el;
    }
    function done(text, undo) {
      const el = line('tg-ai-act', '<span class="tg-ai-tick" aria-hidden="true">✓</span> <span></span>');
      el.querySelector('span:last-child').textContent = text;
      if (undo) {
        const b = doc.createElement('button');
        b.type = 'button';
        b.className = 'tg-ai-undo';
        b.textContent = 'Undo';
        const key = turnKey;
        b.addEventListener('click', () => {
          try {
            if (paperKey() !== key) throw new Error('That change was made in another paper or an earlier version of this one; undo it by hand.');
            undo();
            b.textContent = 'Undone';
            b.disabled = true;
          } catch (e) {
            b.textContent = 'Can’t undo';
            b.disabled = true;
            const why = doc.createElement('div');
            why.className = 'tg-ai-why';
            why.textContent = String(e.message || e);
            el.after(why);
          }
        });
        el.appendChild(b);
      }
    }
    function confirmCard(question, yes, no) {
      return new Promise((resolve) => {
        const el = line('tg-ai-confirm', '<p></p><div><button type="button" class="primary" data-yes></button> <button type="button" data-no></button></div>');
        el.querySelector('p').textContent = question;
        el.querySelector('[data-yes]').textContent = yes || 'Allow';
        el.querySelector('[data-no]').textContent = no || 'Don’t';
        const finish = (yes) => {
          el.querySelectorAll('button').forEach((b) => { b.disabled = true; });
          el.classList.add(yes ? 'tg-ai-allowed' : 'tg-ai-refused');
          resolve(yes);
        };
        el.querySelector('[data-yes]').addEventListener('click', () => finish(true));
        el.querySelector('[data-no]').addEventListener('click', () => finish(false));
        el.querySelector('[data-yes]').focus();
        if (running) running.signal.addEventListener('abort', () => finish(false));
      });
    }

    async function runTool(c) {
      const t = byName.get(c.name);
      if (!t) return { id: c.id, content: JSON.stringify({ error: `No tool called ${c.name}.` }), error: true };
      if (c.input && c.input.__bad) return { id: c.id, content: JSON.stringify({ error: 'The arguments were not valid JSON.' }), error: true };
      try {
        if (t.personal && !shared.has(t.personal.kind)) {
          const p = PROVIDERS[provider()];
          if (!(await confirmCard(`The assistant asks to read ${t.personal.what}. Send them to ${p.noKey ? 'the model on this computer' : p.label.replace(/ \(.*\)$/, '')} for this chat?`, 'Share', 'Don’t share'))) {
            return { id: c.id, content: JSON.stringify({ error: `The reader chose not to share ${t.personal.what.replace(/^your /, 'their ')}. Carry on without them and do not ask again unless they do.` }), error: true };
          }
          shared.add(t.personal.kind);
        }
        const question = t.confirm && t.confirm(c.input || {}); // nothing when the call deletes or replaces nothing
        if (question && !(await confirmCard(question))) {
          return { id: c.id, content: JSON.stringify({ error: 'The reader said no. Do not try again unless they ask.' }), error: true };
        }
        if (!still()) throw new Stale();
        const r = await t.run(c.input || {}, { source });
        if (r.done) done(r.done, r.undo);
        return { id: c.id, content: JSON.stringify(r.result === undefined ? { ok: true } : r.result) };
      } catch (e) {
        if (e instanceof Stale) throw e;
        return { id: c.id, content: JSON.stringify({ error: String(e.message || e) }), error: true };
      }
    }

    /** Ask `text`; the chat shows `shown` in its place when given (askAI's long prompt as one short line). */
    async function send(text, shown, selection) {
      text = String(text || '').trim();
      if (!text || running) return;
      if (!ready()) { showSetup(true); return; }
      if (!allowed()) { line('tg-ai-error', 'The assistant is not available for papers from private repositories.'); return; }
      if (pending && text === pending.text) {
        const q = pending;
        clearPending();
        if (q.key !== paperKey() || q.rev !== paperRev()) return;
        shown = q.shown;
        selection = q.selection;
      } else pending = null;
      const id = provider();
      if (id !== chatProvider) newChat(); // the formats differ between providers
      if (chatKey !== undefined && chatKey !== paperKey()) newChat(); // a chat is about one paper
      chatKey = turnKey = paperKey();
      turnRev = paperRev();
      const node = selection?.nodeType === 1 ? selection : selection?.parentElement;
      const selected = node?.closest('p, li, .math-display, h1, h2, h3, h4, h5, h6, .theorem, .proof');
      const anchor = inPaper(selected) ? selected : o.currentBlock?.();
      const selectedId = inPaper(selected) ? source(selected, 'Selected passage') : undefined;
      const outbound = selectedId ? text + '\n\nThe selected passage above has source ID ' + selectedId + '.' : text;
      const p = PROVIDERS[id], api = API[p.kind];
      chips.hidden = true;
      const q = line('tg-ai-user', '');
      q.textContent = String(shown || '').trim() || text;
      if (shown) q.title = 'The whole prompt was sent: the passage and its context';
      history.push(api.user(outbound));
      input.value = '';
      running = new AbortController();
      const signal = running.signal;
      $('.tg-ai-send').hidden = true;
      $('.tg-ai-stop').hidden = false;
      let stale = false;
      const serial = chatSerial;
      const wait = line('tg-ai-wait', '<span class="tg-ai-dots" aria-label="Thinking"><i></i><i></i><i></i></span>');
      // the answer as it is written: shown in place of the dots, and swapped for the finished
      // answer (with its source buttons) when it is complete
      let live = null, liveText = '', timer = 0;
      const drawLive = () => {
        timer = 0;
        if (!live || serial !== chatSerial) return;
        const near = log.scrollHeight - log.scrollTop - log.clientHeight < 60;
        live.innerHTML = answerHtml(settled(liveText), o.renderMath);
        if (near) log.scrollTop = log.scrollHeight;
      };
      const onText = (t) => {
        if (signal.aborted || serial !== chatSerial) return;
        liveText = t;
        if (!live) {
          live = doc.createElement('div');
          live.className = 'tg-ai-msg tg-ai-bot tg-ai-live';
          wait.before(live);
          wait.remove();
          // screen readers hear the answer once, when it is complete
          log.setAttribute('aria-busy', 'true');
        }
        if (!timer) timer = win.setTimeout(drawLive, 60);
      };
      const endLive = () => {
        if (timer) { win.clearTimeout(timer); timer = 0; }
        if (live && live.isConnected) {
          if (liveText.trim()) { drawLive(); live.classList.remove('tg-ai-live'); live.classList.add('tg-ai-partial'); }
          else live.remove();
        }
        live = null;
        liveText = '';
        log.removeAttribute('aria-busy');
      };
      try {
        for (let round = 0; round < MAX_ROUNDS; round++) {
          if (!still()) throw new Stale();
          const r = await api.call(f, p, keyOf(id), modelOf(id), systemPrompt(o.paper()), tools, history, signal, onText);
          if (timer) { win.clearTimeout(timer); timer = 0; }
          if (live) live.remove();
          live = null;
          liveText = '';
          log.removeAttribute('aria-busy');
          if (!still()) throw new Stale();
          wait.remove();
          // text written beside tool calls keeps its source buttons too; only the last reply can be saved
          if (r.text && r.text.trim()) answer(r.text, anchor, !r.calls.length);
          if (!r.calls.length) {
            if (r.cut) line('tg-ai-error', 'The answer was cut short (too long for one reply).');
            break;
          }
          const results = [];
          for (const c of r.calls) {
            if (signal.aborted) break;
            results.push(await runTool(c));
          }
          if (signal.aborted) break;
          r.push(results);
          log.appendChild(wait);
          log.scrollTop = log.scrollHeight;
          if (round === MAX_ROUNDS - 1) line('tg-ai-error', 'Stopped after many steps. Ask again to go on.');
        }
      } catch (e) {
        if (serial !== chatSerial) {
          // the chat started over (another paper opened): the old answer just ends
        } else if (e instanceof Stale) {
          stale = true;
          running.abort();
          line('tg-ai-error', paperKey() !== turnKey ? 'Stopped: another paper was opened, so nothing more was done in this one.'
            : paperRev() !== turnRev ? 'Stopped: the paper’s text changed (edited or reloaded), so nothing more was done. Ask again about the new version.'
              : 'Stopped: this paper may not be sent to an AI provider.');
          history = trimTo(history, outbound, api);
        } else if (!signal.aborted) {
          let msg = String(e.message || e);
          if (/Failed to fetch|NetworkError|Load failed/i.test(msg)) {
            msg = p.noKey ? 'Could not reach Ollama on this computer. Is it running, with OLLAMA_ORIGINS set to this page?' : 'Could not reach the provider. Are you online?';
          }
          line('tg-ai-error', '').textContent = msg;
          // drop the question that failed, so the conversation stays well formed
          history = trimTo(history, outbound, api);
        }
      } finally {
        // an answer stopped part-way stays as far as it got
        endLive();
        wait.remove();
        if (serial !== chatSerial) { /* the chat started over (another paper): nothing of the old one to show */ }
        else if (signal.aborted && !stale) {
          line('tg-ai-error', 'Stopped.');
          history = trimTo(history, outbound, api);
        }
        running = null;
        $('.tg-ai-send').hidden = false;
        $('.tg-ai-stop').hidden = true;
        const at = doc.activeElement;
        if (!panel.hidden && (!at || at === doc.body || panel.contains(at))) input.focus({ preventScroll: true });
      }
    }
    /** History up to (not with) the last question `text`, or up to a complete answer after it. */
    function trimTo(h, text, api) {
      const q = JSON.stringify(api.user(text));
      for (let i = h.length - 1; i >= 0; i--) {
        if (JSON.stringify(h[i]) === q) return h.slice(0, i);
      }
      return h;
    }

    ask.addEventListener('submit', (e) => { e.preventDefault(); send(input.value); });
    input.addEventListener('input', () => { pending = null; });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(input.value); }
    });
    $('.tg-ai-stop').addEventListener('click', () => { if (running) running.abort(); });
    chips.addEventListener('click', (e) => {
      const b = e.target.closest('[data-chip]');
      if (b) send(CHIPS[+b.dataset.chip][1]);
    });

    // --- the side panel: the chat docked beside the paper, full height ------------------
    // On a wide window the panel moves into o.dock (the row that holds the side panel
    // and the paper) as its last column, so the paper makes room for it; a divider
    // resizes it as the side panel's does. On a phone (or with no dock) it fills the screen.

    const wideBtn = $('.tg-ai-wide');
    const grip = doc.createElement('div');
    grip.className = 'tg-ai-resizer';
    grip.setAttribute('role', 'separator');
    grip.setAttribute('aria-orientation', 'vertical');
    grip.setAttribute('aria-label', 'Resize the assistant panel');
    grip.tabIndex = 0;
    grip.title = 'Drag to resize · double-click to reset';
    grip.hidden = true;
    const home = o.container || doc.body;
    const narrow = () => !o.dock || (win.matchMedia ? win.matchMedia('(max-width: 760px)').matches : false);
    let wide = store.get(K + 'docked') === '1';
    const MIN = 280;
    const READER_MIN = 300;
    const room = () => {
      if (!o.dock) return 0;
      const occupied = Array.from(o.dock.children).reduce((sum, el) => {
        if (el === o.reader || el === grip || el === panel || el.hidden) return sum;
        const style = win.getComputedStyle(el);
        if (style.display === 'none' || style.position === 'fixed' || style.position === 'absolute') return sum;
        return sum + el.getBoundingClientRect().width + (parseFloat(style.marginLeft) || 0) + (parseFloat(style.marginRight) || 0);
      }, 0);
      return Math.floor(Math.min(win.innerWidth * 0.6, o.dock.clientWidth - READER_MIN - occupied));
    };
    let width = parseFloat(store.get(K + 'width')) || null;
    // the floating buttons at the right edge move over by this much (styles.css --tg-ai-dock)
    const dockShift = () => {
      const on = wide && !panel.hidden && !narrow() && panel.parentNode === o.dock;
      doc.body.classList.toggle('tg-ai-docked', on);
      if (on) doc.body.style.setProperty('--tg-ai-dock', Math.round(panel.getBoundingClientRect().width + grip.getBoundingClientRect().width) + 'px');
      else doc.body.style.removeProperty('--tg-ai-dock');
      if (on) {
        grip.setAttribute('aria-valuemin', String(MIN));
        grip.setAttribute('aria-valuemax', String(room()));
        grip.setAttribute('aria-valuenow', String(Math.round(panel.getBoundingClientRect().width)));
      }
    };
    const setWidth = (w, save) => {
      if (w == null) { width = null; panel.style.removeProperty('--tg-ai-width'); grip.removeAttribute('aria-valuenow'); }
      else {
        width = Math.round(Math.min(Math.max(MIN, room()), Math.max(MIN, w)));
        // on the panel itself, not on <body>, so a drag does not restyle the whole paper
        panel.style.setProperty('--tg-ai-width', width + 'px');
        grip.setAttribute('aria-valuenow', String(width));
      }
      if (save) { store.set(K + 'width', width == null ? '' : String(width)); dockShift(); }
    };
    // the saved width as it was: a small window now only narrows it in CSS (60vw),
    // so it comes back when the window grows; the divider clamps what it sets
    if (width) {
      width = Math.max(MIN, Math.round(width));
      panel.style.setProperty('--tg-ai-width', width + 'px');
      grip.setAttribute('aria-valuenow', String(width));
    }
    // put the panel where it belongs now: docked, full screen or the small window
    function place() {
      const available = narrow() ? 0 : room();
      const docked = wide && available >= MIN;
      panel.style.setProperty('--tg-ai-room', available + 'px');
      if (wide && !docked && !narrow()) panel.style.setProperty('--tg-ai-top', Math.max(8, o.dock.getBoundingClientRect().top) + 'px');
      const at = doc.activeElement;
      const hadFocus = panel.contains(at);
      if (docked && panel.parentNode !== o.dock) o.dock.append(grip, panel);
      else if (!docked && panel.parentNode !== home) home.append(panel);
      if (!docked && grip.parentNode) grip.remove();
      if (hadFocus && at && at.isConnected && doc.activeElement !== at) at.focus({ preventScroll: true });
      panel.classList.toggle('tg-ai-docked', docked);
      panel.classList.toggle('tg-ai-full', wide && narrow());
      panel.classList.toggle('tg-ai-overlay', wide && !docked && !narrow());
      panel.setAttribute('role', docked ? 'complementary' : 'dialog');
      grip.hidden = !docked || panel.hidden;
      wideBtn.setAttribute('aria-pressed', wide ? 'true' : 'false');
      const say = wide ? 'Back to a small window' : narrow() ? 'Full screen' : 'Open as a side panel';
      wideBtn.title = say;
      wideBtn.setAttribute('aria-label', say);
      dockShift();
    }
    function setWide(on) {
      wide = !!on;
      store.set(K + 'docked', wide ? '1' : '');
      place();
    }
    wideBtn.addEventListener('click', () => { setWide(!wide); wideBtn.focus({ preventScroll: true }); });
    if (win.matchMedia) {
      const mq = win.matchMedia('(max-width: 760px)');
      const re = () => place();
      if (mq.addEventListener) mq.addEventListener('change', re);
      else if (mq.addListener) mq.addListener(re);
    }
    // Side panes can open or resize independently of the window. Do not observe
    // the reader or AI pane itself: placing chat changes both of those widths.
    let fitting = 0;
    const refit = () => {
      if (fitting) return;
      fitting = win.requestAnimationFrame(() => { fitting = 0; place(); });
    };
    win.addEventListener('resize', refit);
    if (o.dock && win.ResizeObserver) {
      const ro = new win.ResizeObserver(refit);
      const observe = () => {
        ro.disconnect();
        ro.observe(o.dock);
        for (const el of o.dock.children) {
          if (el !== o.reader && el !== grip && el !== panel) ro.observe(el);
        }
        refit();
      };
      new win.MutationObserver(observe).observe(o.dock, { childList: true });
      observe();
    }
    grip.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      grip.setPointerCapture(e.pointerId);
      const start = e.clientX;
      const from = panel.getBoundingClientRect().width;
      doc.body.classList.add('side-resizing');
      // at most one width a frame, so the paper is laid out once a frame
      let x = start, frame = 0, dragged = false;
      const apply = () => { frame = 0; setWidth(from + start - x, false); };
      const move = (ev) => { x = ev.clientX; dragged ||= x !== start; if (!frame) frame = win.requestAnimationFrame(apply); };
      const up = () => {
        if (frame) { win.cancelAnimationFrame(frame); apply(); }
        grip.removeEventListener('pointermove', move);
        grip.removeEventListener('pointerup', up);
        grip.removeEventListener('pointercancel', up);
        doc.body.classList.remove('side-resizing');
        if (dragged) setWidth(panel.getBoundingClientRect().width, true);
      };
      grip.addEventListener('pointermove', move);
      grip.addEventListener('pointerup', up);
      grip.addEventListener('pointercancel', up);
    });
    grip.addEventListener('dblclick', () => setWidth(null, true));
    grip.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      setWidth(panel.getBoundingClientRect().width + (e.key === 'ArrowLeft' ? 20 : -20), true);
    });

    // --- open, close, on, off ----------------------------------------------------------

    let enabled = false;
    function open() {
      if (!enabled) return;
      panel.hidden = false;
      fab.setAttribute('aria-expanded', 'true');
      doc.body.classList.add('tg-ai-open');
      place();
      if (!ready()) showSetup(true);
      else { showSetup(false); input.focus(); }
    }
    function close() {
      if (panel.hidden) return;
      panel.hidden = true;
      fab.setAttribute('aria-expanded', 'false');
      doc.body.classList.remove('tg-ai-open');
      place();
      fab.focus({ preventScroll: true });
    }
    fab.addEventListener('click', () => (panel.hidden ? open() : close()));
    $('.tg-ai-close').addEventListener('click', close);
    // Escape closes it while the focus is in the panel (or nowhere, after a button there went away)
    doc.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented || panel.hidden) return;
      const at = doc.activeElement;
      if (at && at !== doc.body && !panel.contains(at)) return;
      e.preventDefault();
      close();
    });
    function setEnabled(on) {
      enabled = !!on;
      fab.hidden = !enabled;
      doc.body.classList.toggle('tg-ai-on', enabled);
      if (!enabled) { if (running) running.abort(); panel.hidden = true; doc.body.classList.remove('tg-ai-open'); fab.setAttribute('aria-expanded', 'false'); place(); }
    }

    /** Whether a question could be sent now: switched on, set up, and this paper may be sent (askAI checks). */
    const canAsk = () => enabled && ready() && allowed();
    /**
     * A question from elsewhere (askAI): open the chat and send it. While an answer is
     * still coming, the question waits in the box for the reader to send. Returns
     * 'sent', 'waiting' or '' (not possible).
     */
    function askFrom(text, shown, selection) {
      if (!canAsk()) return '';
      open();
      if (running) {
        input.value = String(text || '').trim();
        pending = { text: input.value, shown, selection, key: paperKey(), rev: paperRev() };
        input.focus({ preventScroll: true });
        return 'waiting';
      }
      send(text, shown, selection);
      return 'sent';
    }

    place();
    /**
     * The keys saved for each provider, for Settings → Sign-ins and keys:
     * [{ id, label, remembered }] (remembered: kept on this device, else for this
     * tab or browser session only).
     */
    function keys() {
      return Object.entries(PROVIDERS).filter(([id, p]) => !p.noKey && keyOf(id))
        .map(([id, p]) => ({ id, label: p.label, remembered: !!store.get(K + 'key:' + id) }));
    }
    /** Forget the key of one provider, or every key when id is omitted. */
    function forgetKeys(id) {
      for (const k of id ? [id] : Object.keys(PROVIDERS)) { session.remove(K + 'key:' + k); store.remove(K + 'key:' + k); }
      if (!setup.hidden) fillSetup(providerSel.value);
      showModel();
    }
    /** Open the chat on its provider-and-key form ('' when the assistant is switched off). */
    function openSetup() {
      if (!enabled) return false;
      open();
      showSetup(true);
      return true;
    }
    /** The provider in use and whether it is ready to answer. */
    const status = () => ({ provider: provider(), label: PROVIDERS[provider()].label, ready: ready(), enabled });

    return { open, close, isOpen: () => !panel.hidden, setEnabled, paperChanged, send, ask: askFrom, canAsk, panel, button: fab, setWide, isWide: () => wide, keys, forgetKeys, openSetup, status };
  }

  return { attach, answerHtml, systemPrompt, PROVIDERS, API };
});
