// The side terminal: a panel docked on the right of the chat page, where the user types commands and
// reads what they print. It runs them through the same native host as the model's commands, one process
// for each, so variables do not carry over; the working folder does, because a lone `cd` is followed
// here (see lib/terminal-core.js).
//
// Only the user's own keys and clicks do anything: the panel sits in a closed shadow root and every
// handler ignores untrusted events, so a script on the page cannot type into it. What it runs is never
// shown to the model, and nothing the model writes can reach it.
(function (root) {
  'use strict';

  const { parseCd, expandTarget, cdCommand, folderFrom, formatPrompt, pushHistory, stepHistory } = root.DsxTerminalCore;

  const DEFAULT_WIDTH = 440;
  const MIN_WIDTH = 320;
  const MAX_WIDTH_RATIO = 0.8;
  const EXPANDED_RATIO = 0.65;
  const EXPANDED_MAX = 1100;
  const MAX_OUTPUT_CHARS = 400000;
  const COMMAND_TIMEOUT_MS = 600000;
  const CD_TIMEOUT_MS = 15000;
  const INPUT_MAX_HEIGHT = 140;
  const LEGACY_HISTORY_KEY = 'dsx-terminal-history';

  const ICONS = {
    terminal: '<path d="M5 7l5 5l-5 5"/><path d="M12 17h7"/>',
    expand: '<path d="M4 9V4h5"/><path d="M20 9V4h-5"/><path d="M4 15v5h5"/><path d="M20 15v5h-5"/>',
    collapse: '<path d="M9 4v5H4"/><path d="M15 4v5h5"/><path d="M9 20v-5H4"/><path d="M15 20v-5h5"/>',
    close: '<path d="M6 6l12 12"/><path d="M18 6L6 18"/>',
    stop: '<rect x="7" y="7" width="10" height="10" rx="1.5"/>',
    clear: '<path d="M4 7h16"/><path d="M9 7V4h6v3"/><path d="M6 7l1 13h10l1-13"/>',
  };

  const STYLES = `
    :host {
      position: fixed; top: 0; right: 0; bottom: 0; z-index: 2147482000; display: block;
      color-scheme: dark;
      --mono: var(--ds-font-family-code, "JetBrains Mono", "Cascadia Code", ui-monospace, Consolas, Menlo, monospace);
    }
    * { box-sizing: border-box; }
    .panel {
      position: relative; display: flex; flex-direction: column; height: 100%; width: 100%;
      color: var(--dsw-alias-label-primary, #f4f7ff);
      background: linear-gradient(175deg, rgba(16, 20, 34, 0.56) 0%, rgba(6, 8, 16, 0.68) 100%);
      backdrop-filter: var(--dsx-glass-blur-heavy, blur(38px) saturate(210%));
      -webkit-backdrop-filter: var(--dsx-glass-blur-heavy, blur(38px) saturate(210%));
      border-left: 1px solid rgba(255, 255, 255, 0.18);
      box-shadow: inset 1px 0 0 rgba(120, 190, 255, 0.22), -16px 0 48px rgba(0, 0, 0, 0.56);
      font: 400 13px/20px var(--ds-font-family-sans, "SF Pro Text", "Geist", "Inter", system-ui, -apple-system, "Segoe UI", sans-serif);
      animation: drawer-in 240ms var(--dsx-ease-drawer, cubic-bezier(0.32, 0.72, 0, 1));
    }
    .grip { position: absolute; left: -4px; top: 0; bottom: 0; width: 8px; cursor: col-resize; z-index: 2; }
    .grip::after {
      content: ''; position: absolute; left: 2px; top: 50%; width: 3px; height: 36px; border-radius: 999px;
      background: linear-gradient(180deg, #38bdf8, #6366f1); opacity: 0;
      transform: translateY(-50%) scaleY(0.7);
      transition: opacity 140ms var(--dsx-ease, cubic-bezier(0.23, 1, 0.32, 1)), transform 140ms var(--dsx-ease, cubic-bezier(0.23, 1, 0.32, 1));
    }
    .grip.dragging { background: rgba(56, 189, 248, 0.22); }
    .grip.dragging::after { opacity: 1; transform: translateY(-50%) scaleY(1); }
    @media (hover: hover) and (pointer: fine) {
      .grip:hover { background: rgba(56, 189, 248, 0.14); }
      .grip:hover::after { opacity: 0.95; transform: translateY(-50%) scaleY(1); }
    }
    header {
      flex: none; display: flex; align-items: center; gap: 6px; height: 46px; padding: 0 10px 0 16px;
      background: rgba(255, 255, 255, 0.04); border-bottom: 1px solid rgba(255, 255, 255, 0.12);
    }
    .title { font-weight: 500; }
    .shell {
      margin-left: 6px; padding: 2px 9px; border-radius: 999px;
      background: rgba(255, 255, 255, 0.08); border: 1px solid rgba(255, 255, 255, 0.15);
      color: var(--dsw-alias-label-secondary, rgba(226, 234, 252, 0.84)); font: 500 11px/15px var(--mono);
    }
    .spacer { flex: 1; }
    .running {
      display: none; align-items: center; gap: 6px; margin-right: 6px; padding: 2px 10px; border-radius: 999px;
      background: linear-gradient(135deg, rgba(56, 189, 248, 0.22), rgba(99, 102, 241, 0.18));
      border: 1px solid rgba(125, 211, 252, 0.38);
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.30);
      color: #7dd3fc; font-size: 11px; font-weight: 500; line-height: 16px;
    }
    .running i { position: relative; width: 6px; height: 6px; border-radius: 50%; background: #38bdf8; color: #38bdf8; box-shadow: 0 0 8px #38bdf8; }
    .running i::after {
      content: ''; position: absolute; inset: 0; border-radius: 50%; background: currentColor; opacity: 0;
      animation: dot-pulse 1.6s var(--dsx-ease, cubic-bezier(0.23, 1, 0.32, 1)) infinite;
    }
    .panel.busy .running { display: inline-flex; }
    button {
      display: inline-flex; align-items: center; justify-content: center; width: 32px; height: 32px; padding: 0; border: 1px solid transparent; border-radius: 999px;
      background: none; color: var(--dsw-alias-label-secondary, rgba(226, 234, 252, 0.80)); cursor: pointer; outline: none;
      transition: background-color 140ms var(--dsx-ease, cubic-bezier(0.23, 1, 0.32, 1)), border-color 140ms var(--dsx-ease, cubic-bezier(0.23, 1, 0.32, 1)), color 140ms var(--dsx-ease, cubic-bezier(0.23, 1, 0.32, 1)), transform 140ms var(--dsx-ease, cubic-bezier(0.23, 1, 0.32, 1));
    }
    @media (hover: hover) and (pointer: fine) {
      button:hover { background-color: rgba(255, 255, 255, 0.11); border-color: rgba(255, 255, 255, 0.18); color: #ffffff; }
    }
    button:active { transform: scale(0.95); }
    button:focus-visible { box-shadow: 0 0 0 2px var(--dsw-alias-brand-primary, #38bdf8); }
    button[hidden] { display: none; }
    button.stop { color: #fda4af; }
    svg { width: 15px; height: 15px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; }
    .out { flex: 1; min-height: 0; overflow-y: auto; padding: 10px 16px 16px; overscroll-behavior: contain; scrollbar-width: thin; cursor: text; }
    pre { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; font: 400 13px/20px var(--mono); user-select: text; }
    .echo { color: var(--dsw-alias-label-primary, #f4f7ff); padding-left: 10px; margin: 6px 0 2px; border-left: 2px solid rgba(56, 189, 248, 0.62); }
    .echo .prompt { color: var(--dsw-alias-brand-text, #7dd3fc); }
    .text { color: var(--dsw-alias-label-secondary, rgba(226, 234, 252, 0.84)); }
    .note { color: var(--dsw-alias-label-tertiary, rgba(186, 198, 228, 0.68)); }
    .error { color: #fda4af; }
    .live { display: flex; flex-wrap: wrap; align-items: flex-start; }
    .panel.busy .prompt-label { display: none; }
    .prompt-label { flex: 0 1 auto; max-width: 100%; white-space: pre-wrap; overflow-wrap: anywhere; color: var(--dsw-alias-brand-text, #7dd3fc); font: 400 13px/20px var(--mono); }
    textarea {
      flex: 1 1 14ch; min-width: 14ch; resize: none; border: 0; outline: 0; padding: 0; margin: 0; background: none; overflow: hidden;
      color: var(--dsw-alias-label-primary, #f4f7ff); font: 400 13px/20px var(--mono); caret-color: #38bdf8;
    }
    @keyframes drawer-in { from { transform: translateX(100%); opacity: 0.7; } to { transform: none; opacity: 1; } }
    @keyframes drawer-fade { from { opacity: 0; } to { opacity: 1; } }
    @keyframes dot-pulse { 0% { transform: scale(1); opacity: 0.6; } 100% { transform: scale(2.4); opacity: 0; } }
    @media (max-width: 640px) {
      :host { max-width: 100vw; z-index: 2147483647; }
      header { gap: 2px; padding: 0 4px; }
      .shell { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    }
    @media (prefers-reduced-motion: reduce) {
      .panel { animation: drawer-fade 140ms ease; }
      .running i::after { animation: none; }
      button, .grip::after { transition: none; }
    }
    @media (prefers-reduced-transparency: reduce) {
      .panel { background: #0c101b; backdrop-filter: none; -webkit-backdrop-filter: none; }
    }
  `;

  function svg(name) {
    const holder = document.createElement('template');
    holder.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;
    return holder.content.firstElementChild;
  }

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  // `host()` gives what the shell host reported ({ platform, defaultShell, home }) or null; `workspace()`
  // the folder the user picked; `send(message)` posts to the native host and says whether it could.
  // `onState({ open, width })` is told when the panel opens, closes or is resized, to be remembered.
  function createTerminal({ host, workspace, send, onState }) {
    const container = document.createElement('dsx-terminal');
    const shadow = container.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = STYLES;

    const panel = element('div', 'panel');
    const grip = element('div', 'grip');
    const header = element('header');
    const shellLabel = element('span', 'shell');
    const running = element('span', 'running');
    running.append(element('i'), element('span', '', 'Running'));
    const stopButton = element('button', 'stop');
    const clearButton = element('button');
    const expandButton = element('button');
    const closeButton = element('button');
    const output = element('div', 'out');
    const live = element('div', 'live');
    const promptLabel = element('span', 'prompt-label');
    const input = element('textarea');
    for (const [node, action, label, icon] of [
      [stopButton, 'terminal-stop', 'Stop the command (Ctrl+C)', 'stop'],
      [clearButton, 'terminal-clear', 'Clear (Ctrl+L)', 'clear'],
      [expandButton, 'terminal-expand', 'Expand', 'expand'],
      [closeButton, 'terminal-close', 'Close the terminal', 'close'],
    ]) {
      node.type = 'button';
      node.dataset.action = action;
      node.setAttribute('aria-label', label);
      node.title = label;
      node.append(svg(icon));
    }
    stopButton.hidden = true;
    input.dataset.action = 'terminal-input';
    input.rows = 1;
    input.spellcheck = false;
    input.autocomplete = 'off';
    input.setAttribute('autocapitalize', 'off');
    input.setAttribute('aria-label', 'Terminal command');
    header.append(element('span', 'title', 'Terminal'), shellLabel, element('span', 'spacer'), running, stopButton, clearButton, expandButton, closeButton);
    live.append(promptLabel, input);
    output.append(live);
    panel.append(grip, header, output);
    shadow.append(style, panel);

    let isOpen = false;
    let expanded = false;
    let width = DEFAULT_WIDTH;
    let cwd = '';
    let previousCwd = '';
    let current = null;
    let counter = 0;
    let history = [];
    let historyIndex = 0;
    let draft = '';
    let outputChars = 0;
    let greeted = false;

    // Never read or write commands in the site's storage. Drop only this extension's old key.
    try { sessionStorage.removeItem(LEGACY_HISTORY_KEY); } catch { /* Storage may be disabled. */ }

    const info = () => host() || null;
    const isWindows = () => Boolean(info() && info().platform === 'win32');
    const shellName = () => (info() && info().defaultShell) || 'shell';

    function promptText() {
      return formatPrompt(cwd || '…', shellName(), info() && info().home, isWindows());
    }

    function refreshPrompt() {
      promptLabel.textContent = promptText();
      promptLabel.title = cwd;
      shellLabel.textContent = info() ? shellName() : 'not connected';
    }

    // ---- Layout -------------------------------------------------------------------------------

    function pixelWidth() {
      if (window.innerWidth <= 640) return Math.min(window.innerWidth, Math.max(MIN_WIDTH, expanded ? window.innerWidth : width));
      const limit = Math.max(MIN_WIDTH, Math.floor(window.innerWidth * MAX_WIDTH_RATIO));
      if (expanded) return Math.min(Math.round(window.innerWidth * EXPANDED_RATIO), EXPANDED_MAX, limit);
      return Math.min(Math.max(width, MIN_WIDTH), limit);
    }

    // The page makes room by itself: page.css gives <body> a right margin of this width.
    function applyLayout() {
      if (!isOpen) return;
      const px = `${pixelWidth()}px`;
      container.style.width = px;
      // Small windows use an overlay; don't collapse the underlying chat to zero width.
      document.documentElement.style.setProperty('--dsx-terminal-width', window.innerWidth <= 640 ? '0px' : px);
    }

    function setExpanded(next) {
      expanded = next;
      expandButton.replaceChildren(svg(next ? 'collapse' : 'expand'));
      const label = next ? 'Shrink' : 'Expand';
      expandButton.setAttribute('aria-label', label);
      expandButton.title = label;
      expandButton.setAttribute('aria-pressed', String(next));
      applyLayout();
    }

    window.addEventListener('resize', applyLayout);

    // ---- Output -------------------------------------------------------------------------------

    function nearBottom() {
      return output.scrollHeight - output.scrollTop - output.clientHeight < 40;
    }

    function trimOutput() {
      while (outputChars > MAX_OUTPUT_CHARS && output.childElementCount > 1) {
        outputChars -= output.firstElementChild.textContent.length;
        output.firstElementChild.remove();
      }
    }

    // Adds a line of the given kind and returns its text node, which streamed output keeps growing.
    function addLine(kind, text) {
      const stick = nearBottom();
      const pre = element('pre', kind);
      const node = document.createTextNode(text);
      pre.append(node);
      output.insertBefore(pre, live);
      outputChars += text.length;
      trimOutput();
      if (stick) output.scrollTop = output.scrollHeight;
      return node;
    }

    function addEcho(command) {
      const stick = nearBottom();
      const pre = element('pre', 'echo');
      pre.append(element('span', 'prompt', `${promptText()} `), document.createTextNode(command));
      output.insertBefore(pre, live);
      outputChars += command.length + 8;
      if (stick) output.scrollTop = output.scrollHeight;
    }

    function appendTo(node, text) {
      const stick = nearBottom();
      node.appendData(text);
      outputChars += text.length;
      if (stick) output.scrollTop = output.scrollHeight;
    }

    function clearScreen() {
      output.replaceChildren(live);
      outputChars = 0;
    }

    function greet() {
      if (greeted) return;
      greeted = true;
      addLine('note', `${shellName()} · each command runs on its own, so only cd carries over to the next one.`);
    }

    // ---- Running commands ---------------------------------------------------------------------

    function setBusy(busy) {
      panel.classList.toggle('busy', busy);
      stopButton.hidden = !busy;
    }

    function ensureFolder() {
      if (cwd) return true;
      cwd = workspace() || (info() && info().home) || '';
      refreshPrompt();
      return Boolean(cwd);
    }

    function start(kind, command, timeoutMs) {
      counter += 1;
      const id = `term-${counter}-${Date.now()}`;
      current = { id, kind, node: null, text: '', started: false, stopRequested: false };
      setBusy(kind === 'command');
      if (kind === 'command') input.focus();
      const sent = send({ type: 'exec', id, tool: 'shell', command, body: command, cwd, timeoutMs });
      if (!sent) {
        current = null;
        setBusy(false);
        addLine('error', 'The shell host is not connected.');
      }
      return sent;
    }

    function changeDirectory(target) {
      const where = target === '-' ? previousCwd : expandTarget(target, info().home);
      if (!where) {
        addLine('error', 'There is no previous folder.');
        return;
      }
      start('cd', cdCommand(shellName(), where), CD_TIMEOUT_MS);
    }

    function submit(raw) {
      const command = raw.replace(/\s+$/, '');
      if (current) return;
      if (!command.trim()) {
        addEcho('');
        return;
      }
      history = pushHistory(history, command);
      historyIndex = history.length;
      greet();
      if (!info()) {
        addEcho(command);
        addLine('error', 'The shell host is not connected. Run node host/install.js (or the setup), then restart the browser.');
        return;
      }
      ensureFolder();
      addEcho(command);

      const word = command.trim().toLowerCase();
      if (word === 'clear' || word === 'cls' || word === 'clear-host') {
        clearScreen();
        return;
      }
      if (word === 'exit') {
        api.close();
        return;
      }
      const cd = parseCd(command);
      if (cd) {
        changeDirectory(cd.target);
        return;
      }
      start('command', command, COMMAND_TIMEOUT_MS);
    }

    function finish(message) {
      const done = current;
      current = null;
      setBusy(false);
      if (done.kind === 'cd') {
        const folder = message.status === 'ok' ? folderFrom(done.text) : '';
        if (folder) {
          previousCwd = cwd;
          cwd = folder;
          refreshPrompt();
        } else {
          addLine('error', (done.text.trim() || message.error || 'The folder could not be reached.').trim());
        }
      } else {
        if (done.node && !/\n$/.test(done.text)) appendTo(done.node, '\n');
        if (message.status === 'stopped') addLine('note', '[stopped]');
        else if (message.status === 'timeout') addLine('error', '[timed out after 10 minutes]');
        else if (message.status === 'spawn_error') addLine('error', message.error || 'The command could not start.');
        else if (message.status === 'failed' && message.code !== null && message.code !== undefined) addLine('note', `[exit ${message.code}]`);
        if (message.truncated) addLine('note', '[the output was cut]');
      }
      if (isOpen) input.focus();
    }

    // The host's answers to a command started here. Returns true when the message was ours.
    function handleMessage(message) {
      if (!current || message.id !== current.id) return false;
      if (message.type === 'started') {
        current.started = true;
        if (current.stopRequested) send({ type: 'kill', id: current.id });
      } else if (message.type === 'output') {
        const text = String(message.data || '');
        current.text += text;
        if (current.kind === 'command') {
          if (!current.node) current.node = addLine('text', text);
          else appendTo(current.node, text);
        }
      } else if (message.type === 'exit') {
        finish(message);
      }
      return true;
    }

    // The host only knows a command once it has started it, so a stop asked for before that waits for it.
    function stop() {
      if (!current || current.kind !== 'command') return;
      if (current.started) send({ type: 'kill', id: current.id });
      else current.stopRequested = true;
    }

    // The host went away: a command that was running will not report back.
    function connectionLost() {
      if (!current) return;
      finish({ status: 'spawn_error', error: 'The connection to the shell host was lost.' });
    }

    // ---- The input line -----------------------------------------------------------------------

    function resizeInput() {
      input.style.height = 'auto';
      input.style.height = `${Math.min(input.scrollHeight, INPUT_MAX_HEIGHT)}px`;
    }

    function recall(direction) {
      if (historyIndex === history.length) draft = input.value;
      const step = stepHistory(history, historyIndex, direction);
      historyIndex = step.index;
      input.value = step.text === null ? draft : step.text;
      resizeInput();
      input.setSelectionRange(input.value.length, input.value.length);
    }

    input.addEventListener('input', resizeInput);
    input.addEventListener('keydown', (event) => {
      if (!event.isTrusted) return;
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        const text = input.value;
        if (current) return;
        input.value = '';
        draft = '';
        resizeInput();
        submit(text);
      } else if (event.ctrlKey && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'c' && input.selectionStart === input.selectionEnd) {
        // With no text selected, Ctrl+C stops the command, like in any terminal.
        event.preventDefault();
        if (current) stop();
        else if (input.value) {
          addEcho(`${input.value}^C`);
          input.value = '';
          resizeInput();
        }
      } else if (event.ctrlKey && event.key.toLowerCase() === 'l') {
        event.preventDefault();
        clearScreen();
      } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        // In a line of one row the arrows walk the history. In a longer text they move inside it, and
        // only walk the history from its very first or last position.
        if (!history.length) return;
        const multiline = input.value.includes('\n');
        const atStart = input.selectionStart === 0 && input.selectionEnd === 0;
        const atEnd = input.selectionStart === input.value.length && input.selectionEnd === input.value.length;
        const up = event.key === 'ArrowUp';
        if (!multiline || (up && atStart) || (!up && atEnd && historyIndex < history.length)) {
          event.preventDefault();
          recall(up ? -1 : 1);
        }
      }
    });

    // Ctrl+C stops a running command wherever the focus is inside the panel, as in a terminal.
    panel.addEventListener('keydown', (event) => {
      if (!event.isTrusted || event.defaultPrevented || !current) return;
      if (event.ctrlKey && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'c') {
        event.preventDefault();
        stop();
      }
    });

    // The page has its own shortcuts, so keys typed here stay here.
    for (const type of ['keydown', 'keyup', 'keypress']) container.addEventListener(type, (event) => event.stopPropagation());

    const trusted = (handler) => (event) => {
      if (event.isTrusted) handler(event);
    };
    stopButton.addEventListener('click', trusted(stop));
    clearButton.addEventListener('click', trusted(() => {
      clearScreen();
      input.focus();
    }));
    expandButton.addEventListener('click', trusted(() => {
      setExpanded(!expanded);
      input.focus();
    }));
    closeButton.addEventListener('click', trusted(() => api.close()));
    // A click on the output focuses the input, unless the user is selecting text to copy.
    output.addEventListener('mouseup', trusted(() => {
      const selection = shadow.getSelection ? shadow.getSelection() : window.getSelection();
      if (!String(selection || '')) input.focus();
    }));

    // Dragging the left edge sets the width.
    grip.addEventListener('mousedown', trusted((event) => {
      event.preventDefault();
      grip.classList.add('dragging');
      const move = (moveEvent) => {
        expanded = false;
        expandButton.replaceChildren(svg('expand'));
        width = Math.round(window.innerWidth - moveEvent.clientX);
        applyLayout();
      };
      const up = () => {
        grip.classList.remove('dragging');
        window.removeEventListener('mousemove', move, true);
        window.removeEventListener('mouseup', up, true);
        width = pixelWidth();
        onState({ open: true, width });
      };
      window.addEventListener('mousemove', move, true);
      window.addEventListener('mouseup', up, true);
    }));

    // ---- Opening and closing ------------------------------------------------------------------

    const api = {
      isOpen: () => isOpen,
      open(savedWidth) {
        if (savedWidth) width = savedWidth;
        if (!isOpen) {
          isOpen = true;
          (document.body || document.documentElement).append(container);
          document.documentElement.setAttribute('data-dsx-terminal', '');
          ensureFolder();
          greet();
        }
        refreshPrompt();
        applyLayout();
        onState({ open: true, width });
        input.focus();
      },
      close() {
        if (!isOpen) return;
        isOpen = false;
        container.remove();
        document.documentElement.removeAttribute('data-dsx-terminal');
        document.documentElement.style.removeProperty('--dsx-terminal-width');
        onState({ open: false, width });
      },
      toggle() {
        if (isOpen) api.close();
        else api.open();
      },
      // The folder the user picked changed: the terminal follows it, unless a command is running.
      setWorkspace(folder) {
        if (current) return;
        const next = folder || (info() && info().home) || '';
        if (!next || next === cwd) return;
        previousCwd = cwd;
        cwd = next;
        refreshPrompt();
        if (isOpen) addLine('note', `Workspace: ${next}`);
      },
      // The host connected or went away: the label and the prompt follow.
      hostChanged() {
        if (!info()) connectionLost();
        if (!cwd && info()) ensureFolder();
        refreshPrompt();
      },
      handleMessage,
      connectionLost,
    };

    refreshPrompt();
    return api;
  }

  root.DsxTerminal = { createTerminal, DEFAULT_WIDTH, ICONS };
})(globalThis);
