// Arena's page, as the extension's own world sees it: where its composer, send button, message rows and model
// picker are, and how the extension's toolbar is mounted above the form. The shared code (content.js,
// page-controls.js, sidebar-projects.js) asks this object instead of naming arena's classes. See
// providers/registry.js for the shape of a provider.
//
// Selectors were read from the live page on 2026-11-17. Prefer aria-label and name attributes over the Tailwind
// class strings, which change per build. If the page drifts, this file is the only one to touch.
(function (root) {
  'use strict';

  // ---- Composer ---------------------------------------------------------------------------------

  const COMPOSER = 'textarea[name="message"]';
  // Agent Mode (/agent) draws its composer as a ProseMirror editor inside no form at all: there is no textarea and
  // no <form> to hang the toolbar on. Both surfaces are found here, so the shared code never has to know which one
  // it is looking at.
  const EDITOR = 'div.tiptap[contenteditable="true"]';
  const SEND = 'button[aria-label="Send message"]';
  // The live page labels its stop control "Stop generating"; older builds used "Stop generation". The label is the
  // only stable handle, and a mismatch here is not cosmetic: `isGenerating()` then says "idle" while a run is live,
  // so results are typed into it, Arena interrupts the run, and the marker sits in the composer until a later press
  // submits it — the late result.
  const STOP_CONTROL = 'button[aria-label="Stop generating"], button[aria-label="Stop generation"]';
  const FORM = 'form';
  const FILE_INPUT = 'input[type="file"]';
  const TOOLBAR_ID = 'dsx-arena-toolbar';
  const TOOLBAR_DATA = 'data-dsx-arena-toolbar';
  const HIDDEN = 'data-dsx-hidden';
  // The two-model comparison ends every reply with a card asking which answer was better. While it is up the chat
  // is waiting for a person: no stream end, no next request. The extension is the one that has to keep talking, so
  // the first answer is chosen, which is what Qwen's two-draft card gets too.
  // The card has two shapes: a two-panel comparison with "Continue with A", and a single-response one with "Skip".
  // Skip is preferred where it exists: it carries on without voting for either answer.
  const SKIP_CARD = /^skip$/i;
  // The third shape: four votes, no continue button. "Both are good" is the one that picks neither answer.
  const NEUTRAL_CARD = /^both are good$/i;
  const PREFER_FIRST = /^continue with a$/i;
  const A_BETTER = /^a is better$/i;
  const PREFER_QUIET_MS = 2000;
  const closedTaskReviews = new WeakSet();
  let preferredAt = 0;

  // The composer is the textarea named "message" on a comparison, and the ProseMirror editor on Agent Mode. Arena
  // keeps other textareas (the recaptcha response and a one-character trap) that must never be treated as the
  // composer.
  function findComposer() {
    return document.querySelector(COMPOSER) || document.querySelector(EDITOR);
  }

  const isTextarea = (box) => Boolean(box && box.tagName === 'TEXTAREA');

  function findForm() {
    const box = findComposer();
    return box ? box.closest(FORM) : null;
  }

  function findSendButton() {
    return document.querySelector(SEND);
  }

  // Mounts the extension's controls above Arena's form, the way every provider's composer.mount does: the parts
  // the shared code built (the workspace row, the permission and model buttons, the task list and the stats line)
  // are placed here, and the composer's box comes back so the shared code can mark a chat with no id.
  // Re-entrant: called on every mutation, it does nothing if everything is already where it belongs.
  function mount(parts, { findComposerBox } = {}) {
    const area = findComposer();
    const form = findForm();
    // The composer is not in the page yet on the first passes, and findComposerBox reads its parent: it is only
    // asked once there is something to ask about.
    const box = (area ? findComposerBox(area) : null) || form || (area && area.parentElement);
    // A comparison keeps its composer in a <form> and the toolbar goes above it. Agent Mode has no form at all, so
    // the toolbar is placed against the composer's own box instead, the way Claude's does.
    const anchor = form && form.parentElement ? form : box;
    if (!anchor || !anchor.parentElement) return null;
    let bar = document.getElementById(TOOLBAR_ID);
    if (!bar) {
      bar = document.createElement('div');
      bar.id = TOOLBAR_ID;
      bar.setAttribute(TOOLBAR_DATA, '');
      bar.className = 'dsx-arena-toolbar';
    }
    // Re-entrant: called on every mutation, it moves nothing once everything is where it belongs.
    if (bar.parentElement !== anchor.parentElement || bar.nextElementSibling !== anchor) {
      anchor.parentElement.insertBefore(bar, anchor);
    }
    // Arena has its own paperclip (ownAttachButton), so the shared attach button is left out.
    if (parts.workspaceRow.parentElement !== bar) bar.append(parts.workspaceRow);
    if (parts.permission.parentElement !== bar) bar.append(parts.permission);
    if (parts.model.parentElement !== bar) bar.append(parts.model);
    // The task list sits above the toolbar, and the stats dock sits strictly underneath the entire composer
    // container (`anchor`), never wedged inside between the textarea wrapper and Arena's own control strip.
    if (bar.parentElement && parts.todo.nextElementSibling !== bar) bar.parentElement.insertBefore(parts.todo, bar);
    const statsAnchor = anchor || box;
    if (statsAnchor && statsAnchor.nextElementSibling !== parts.stats) statsAnchor.after(parts.stats);
    return box;
  }

  // Nothing to redraw when a setting changes: the buttons are drawn by the shared code, and the toolbar is
  // re-placed on every mutation pass anyway.
  function sync() {}

  function composerText() {
    const box = findComposer();
    if (!box) return '';
    return isTextarea(box) ? box.value : (box.innerText || box.textContent || '');
  }

  // Sets the composer's value the way React reads it: the native setter plus an input event. Every provider faces
  // the same controlled-component problem. Agent Mode's editor is a ProseMirror instance, which React reads from
  // the editor's own state, so its text goes in through the editing command that fires the beforeinput it listens
  // for; assigning textContent would change the page and not the state behind it.
  function setComposerText(text) {
    const box = findComposer();
    if (!box) return false;
    if (isTextarea(box)) {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      setter.call(box, text);
      box.dispatchEvent(new Event('input', { bubbles: true }));
      box.focus();
      return true;
    }
    box.focus();
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(box);
    if (selection) {
      selection.removeAllRanges();
      selection.addRange(range);
    }
    let changed = false;
    try {
      changed = text ? document.execCommand('insertText', false, text) : document.execCommand('delete', false);
    } catch {
      changed = false;
    }
    if (!changed) {
      box.textContent = text;
      box.dispatchEvent(new Event('input', { bubbles: true }));
    }
    return true;
  }

  function pressEnter() {
    const box = findComposer();
    if (!box) return false;
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
    box.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
    return true;
  }

  function clickSend() {
    const button = findSendButton();
    if (!button) return false;
    button.click();
    return true;
  }

  // The page's own file input: clicking it opens arena's file picker. The hook drives it for `read` on binary
  // files.
  function openFileDialog() {
    const input = document.querySelector(FILE_INPUT);
    if (!input) return false;
    input.click();
    return true;
  }

  // Settles the "which response do you prefer?" card of a two-model comparison. One click per card: the buttons
  // are matched by their label, because Arena gives them no stable attribute, and the card is gone once answered.
  // A short quiet period keeps a card that is drawn twice from being answered twice.
  function dismissTaskReview(scope) {
    const headings = [...scope.querySelectorAll('span')];
    if (scope.matches && scope.matches('span')) headings.unshift(scope);
    const heading = headings.find((node) => (node.textContent || '').trim() === 'Was this task successful?');
    if (!heading || typeof heading.closest !== 'function') return false;
    const panel = heading.closest('div[tabindex="-1"]');
    if (!panel || closedTaskReviews.has(panel)) return false;
    const close = [...panel.querySelectorAll('button[aria-label]')]
      .find((button) => button.getAttribute('aria-label') === 'Close review panel');
    if (!close) return false;
    closedTaskReviews.add(panel);
    close.click();
    return true;
  }

  function dismissPrompt(root, { localToolWorkPending = false } = {}) {
    const scope = root && root.querySelectorAll ? root : document;
    // Arena draws the task-review card after reply-end fires, so it is settled here even while local tool work is
    // pending: the card is what blocks the next turn, and the suppression that protects a person's own comparison
    // would only make the chat stall.
    if (!localToolWorkPending) dismissTaskReview(scope);
    if (Date.now() - preferredAt < PREFER_QUIET_MS) return;
    const isUsablePromptButton = (button) => {
      if (button.hasAttribute(HIDDEN)) return false;
      if (button.disabled) return false;
      if (typeof button.getAttribute === 'function' && button.getAttribute('aria-disabled') === 'true') return false;
      if (typeof button.getClientRects === 'function' && button.getClientRects().length === 0) return false;
      if (typeof button.closest === 'function' && button.closest('[data-chat-message-id]') && !button.closest('[data-testid="battle-card"]')) {
        return false;
      }
      return true;
    };
    const buttons = [...scope.querySelectorAll('button')].filter(isUsablePromptButton);
    const labelCandidates = (button) => [
      button.textContent,
      typeof button.getAttribute === 'function' ? button.getAttribute('aria-label') : null,
    ].filter(Boolean).map((s) => String(s).replace(/\s+/g, ' ').trim());
    const matchesLabel = (pattern) => (button) => labelCandidates(button).some((text) => pattern.test(text));
    const pick = buttons.find(matchesLabel(SKIP_CARD))
      || buttons.find(matchesLabel(NEUTRAL_CARD))
      || buttons.find(matchesLabel(PREFER_FIRST))
      || buttons.find(matchesLabel(A_BETTER));
    if (!pick) return;
    pick.setAttribute(HIDDEN, '');
    preferredAt = Date.now();
    pick.click();
  }

  // ---- Sidebar and chat identity ----------------------------------------------------------------

  // A chat lives at /c/<evaluation-id>. The direct-comparison landing page (/text/direct) has no id yet, so
  // content.js treats it as "no chat attached" until a reply lands and the URL changes.
  // Agent Mode keeps its chats one level up from the direct ones: /agent/<id> instead of /c/<id>.
  const CHAT_PATH_RE = /\/(?:c|agent)\/([0-9a-f-]{36})/i;

  function chatIdOf() {
    const match = CHAT_PATH_RE.exec(root.location.pathname);
    return match ? match[1] : null;
  }

  const CHAT_LINK = 'a[href*="/c/"], a[href*="/agent/"]';

  function findChatList() {
    return document.querySelector('nav[aria-label*="history" i], aside nav')
        || document.querySelector('[data-sidebar="content"], aside')
        || null;
  }

  function findNewChatButton() {
    // Agent Mode draws "New Chat" as a[href="/agent"] (measured live 2026-11-24); a Direct chat
    // uses a[href="/text/direct"], and the landing page uses a[href="/chat"]. All three have to
    // be found, or the new-chat glow and the projects' "back to a new chat" path are missing.
    return document.querySelector('button[aria-label*="new chat" i]')
        || document.querySelector('a[href="/agent"]')
        || document.querySelector('a[href="/text/direct"]')
        || document.querySelector('a[href="/chat"]')
        || null;
  }

  function rowOfLink(link) {
    return link.closest('li, [role="listitem"]') || link;
  }

  // The element hidden when a chat joins a project: arena draws a chat as its link.
  function setListChromeHidden(list, hidden) {
    if (!list) return;
    list.classList.toggle('dsx-sidebar-hidden', hidden);
  }

  // ---- Model name -------------------------------------------------------------------------------

  // "Direct" for a plain single-model comparison, or the model slug when the URL names one. In battle mode both
  // model_a and model_b are present.
  // The models the composer will send with: the buttons that open a model dialog, next to the mode picker. Reading
  // the picker itself reported the mode — "Direct", "Battle" — as if it were the model, which is what the model row
  // showed. A comparison has two of them and reads "a vs b".
  function isVisible(node) {
    try {
      return typeof node.getClientRects !== 'function' || node.getClientRects().length > 0;
    } catch {
      return true;
    }
  }

  function isRealModelControl(node) {
    if (!node || !isVisible(node)) return false;
    if (node.disabled === true || node.getAttribute?.('aria-disabled') === 'true') return false;
    const text = (node.innerText || node.textContent || '').trim();
    return Boolean(text && !/^(?:model|add files)$/i.test(text) && !/^modality\b/i.test(text));
  }

  function modelButtons() {
    // Inside the active visible composer, a button that opens a dialog and carries a real model name.
    // Agent Mode's inactive/hidden route forms stay in the DOM with 0 client rects, and its disabled
    // placeholder reads only "Model" ("Coming soon"), so both are filtered out.
    return [...document.querySelectorAll('button[aria-haspopup="dialog"]')]
      .filter((node) => {
        if (!isRealModelControl(node)) return false;
        const form = typeof node.closest === 'function' ? node.closest(FORM) : null;
        if (!form || !isVisible(form)) return false;
        return !(typeof node.closest === 'function' && node.closest('[role="dialog"]'));
      });
  }

  function modelName() {
    // A Direct chat names the model on its own button: aria-label="Model" with the model as its
    // text ("gemini-4-argon-high", measured live 2026-11-24). Agent Mode's control has no
    // aria-label and reads only "Model", with a "Coming soon" tooltip, so it is not a model name.
    const named = [...new Set([...document.querySelectorAll('button[aria-label="Model"]')]
      .filter(isRealModelControl)
      .map((node) => (node.innerText || node.textContent || '').trim()))];
    if (named.length) return named.join(' vs ');
    const labels = [...new Set(modelButtons().map((node) => (node.innerText || node.textContent || '').trim()).filter(Boolean))];
    if (labels.length > 1) return labels.join(' vs ');
    if (labels.length === 1) return labels[0];
    // Agent Mode publishes no model at all. Its mode control says "Agent" ("Chat" on a Direct
    // chat), which is the only truthful name the row can show instead of claiming "Arena Direct".
    const modeNodes = typeof document.querySelectorAll === 'function'
      ? [...document.querySelectorAll('button[role="combobox"][aria-label="Mode"]')]
      : [];
    const mode = modeNodes.find(isVisible) || document.querySelector('button[role="combobox"][aria-label="Mode"]');
    const modeText = mode ? (mode.innerText || mode.textContent || '').trim() : '';
    if (modeText) return `Arena ${modeText}`;
    // Nothing drawn yet: the address still says which models the page was opened with.
    const url = new URL(root.location.href);
    const a = url.searchParams.get('model_a');
    const b = url.searchParams.get('model_b');
    if (a && b) return `${a} vs ${b}`;
    if (a) return a;
    return 'Arena Agent';
  }

  // Arena publishes no context window per model — not in the picker, not in the page it renders, not in any request
  // it makes. What each family is documented to hold is used, and a model whose family is not known answers 0, so
  // the meter shows what the chat has used and no ceiling instead of a made-up one.
  const WINDOWS = [
    [/^gemini/i, 1_000_000],
    [/^claude/i, 200_000],
    [/^gpt/i, 400_000],
    [/^deepseek/i, 128_000],
    [/^qwen/i, 131_072],
    [/^kimi/i, 262_144],
    [/^grok/i, 262_144],
    [/^glm/i, 131_072],
    [/^mimo/i, 131_072],
  ];

  function contextWindowFor(name) {
    const first = String(name || '').split(/\s+vs\s+/i)[0].trim().toLowerCase();
    for (const [pattern, tokens] of WINDOWS) if (pattern.test(first)) return tokens;
    return 0;
  }

  // Throttled live DOM transcript token estimator (~4 ASCII chars/token) so loaded
  // Arena conversations also populate Context even before wire usage arrives.
  const CONTEXT_MSG_SELECTOR = '[data-chat-message-id], [class*="self-end"], [class*="items-end"][class*="flex-col"], [class*="bg-surface-raised"] > .prose:not([contenteditable="true"])';
  let arenaContextSample = { route: null, at: -Infinity, used: null };
  function estimateContext() {
    const route = root.location.pathname + (root.location.hash || '');
    const now = Date.now();
    if (arenaContextSample.route === route && now - arenaContextSample.at < 1000) return arenaContextSample.used;
    const rows = document.querySelectorAll(CONTEXT_MSG_SELECTOR);
    if (!rows.length) {
      arenaContextSample = { route, at: now, used: null };
      return null;
    }
    const seen = new Set();
    let used = 0;
    let countedRows = 0;
    for (const row of rows) {
      if (row.closest && row.closest('[contenteditable="true"], form, [data-dsx-arena-toolbar]')) continue;
      let duplicate = false;
      for (let p = row.parentElement; p; p = p.parentElement) {
        if (seen.has(p)) { duplicate = true; break; }
      }
      if (duplicate) continue;
      seen.add(row);
      const text = row.textContent || '';
      if (!text.trim()) continue;
      let ascii = 0;
      for (let i = 0; i < text.length; i += 1) {
        if (text.charCodeAt(i) <= 0x7f) ascii += 1;
      }
      used += Math.ceil(ascii / 4 + (text.length - ascii)) + 4;
      countedRows += 1;
    }
    const result = countedRows > 0 ? used : null;
    arenaContextSample = { route, at: now, used: result };
    return result;
  }

  root.DsxProviders.define('arena', {
    ui: {
      // How long to wait before sending a refused result again. Arena publishes no per-conversation rate
      // limit, so the default is the same as every other surface and `byReason` stays empty.
      retry: { byReason: {}, defaultMs: 15000 },
      composer: {
        find: findComposer,
        mount,
        sync,
        openFileDialog,
        ownAttachButton: true,
        text: composerText,
        setText: setComposerText,
        pressEnter,
        clickSend,
      },
      modelName,
      contextWindowFor,
      estimateContext,
      // How long the site keeps a reply open. Its own events request asks the server for `timeout-seconds: 120`, and
      // past that the run ends whether or not a command is still going: the result then lands in a turn that has moved
      // on, and the model runs the command again. A call that cannot finish inside this is answered with a job id.
      replyWindowMs: 120000,
      // How long a result marker the page has taken out of the composer is given to become its /input request.
      // Agent Mode has been measured leaving that gap open for minutes (the marker sits in the editor, the request
      // arrives later, and a shorter window reported it failed first). The body is kept after this too, so a submit
      // that is even later still delivers instead of answering "expired".
      deferredMaxMs: 120000,
      // The reply a site never closes keeps its own Stop button on screen. Pressing it is what a person does when a
      // reply goes quiet, and it is the only thing that lets the chat move on.
      stopReply() {
        const button = document.querySelector(STOP_CONTROL);
        if (!button) return false;
        button.click();
        return true;
      },
      // Whether the page is still writing. The Stop control is drawn for exactly as long as a run is live, so its
      // absence is the page's own word that the reply is over — which the stream counter cannot be trusted for here:
      // Arena ends a run at its review card and never closes the stream behind it.
      isGenerating() {
        return Boolean(document.querySelector(STOP_CONTROL));
      },
      // Arena draws its alerts as plain text with no stable selector; leaving it out rather than guessing.
      alerts: null,
      sidebar: {
        linkSelector: CHAT_LINK,
        titleSelector: 'header button[aria-haspopup="menu"], main button[aria-haspopup="menu"]',
        idOf: chatIdOf,
        rowOf: rowOfLink,
        findList: findChatList,
        setListChromeHidden,
        findNewChatButton,
      },
      messages: {
        // A chat message has a stable data-chat-message-id wrapper. Scope prose to it: the composer is also a
        // ProseMirror `.prose` element, and must never be treated as a stored answer or hidden while sending a result.
        //
        // A Direct chat (`/c/`) has no such wrapper: measured live on 2026-11-24, 0 `[data-chat-message-id]` and
        // 0 `[id^="chat-message-"]` in the whole document, so the first selector found nothing there and adoption,
        // result collection and the prose passes were blind. Its messages are prose that is a direct child of the
        // raised bubble (50 of 50, no nesting, no `not-prose` false positives), which is the fallback below. The
        // composer stays out by the same `contenteditable` test, and `isComposerNode` is the second guard.
        selector: '[data-chat-message-id] [class*="prose"]:not([contenteditable="true"]), [class*="bg-surface-raised"] > .prose:not([contenteditable="true"]), div[class*="flex-col"][class*="gap-3"]:not([class*="ps-6"]) > .prose:not([contenteditable="true"])',
        // Every rendered prose block, including the model's reasoning, which is drawn outside the message bubble.
        // Only the display scrub uses this: a tag written in reasoning is a plan, never a call to adopt.
        proseSelector: '.prose:not([contenteditable="true"])',
        rowOf: (el) => (el && typeof el.closest === 'function'
          ? el.closest('[class*="self-end"], [class*="items-end"][class*="flex-col"]') || el
          : el),
        // The stream rewrite leaves a code block holding the call's sentinel where the tag was, so the block is
        // what the card replaces. A block that is not a call answers with an empty string, never with null: the
        // shared code reads this on every code block of the page and a null stops the pass that mounts the
        // toolbar.
        sentinelOf: (pre) => {
          const match = /dsx-tool:\S+/.exec((pre.textContent || '').trim());
          return match ? match[0] : '';
        },
        codeBlockOf: (el) => el,
        // Arena renders its own stored copy of a chat, so the hidden prompt comes back inside the user's message
        // after a reload. The user message is the right-aligned bubble: `self-end` on a comparison, and
        // `items-end` on a column row in Agent Mode. `flex-col` is part of the agent match because the composer's
        // own button row is also `items-end` and must not be mistaken for a message.
        userSelector: '[class*="self-end"], [class*="items-end"][class*="flex-col"]',
      },
      // Arena did not surface a thinking block in the captured session.
      thinking: null,
      // The two-model card that ends a battle reply, settled so the chat carries on.
      dismissPrompt,
      transcript: null,
    },
  });
})(typeof globalThis !== 'undefined' ? globalThis : this);
