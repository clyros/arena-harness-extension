// Slash commands in the site's composer: a menu of commands in groups while you type "/", Tab to
// complete, and Enter to run. It draws the menu in a dropdown style like the page's own and handles the keys. What the
// commands do is decided by the caller, and what the text means by lib/slash-match.js.
//
// Tab never moves focus out of the composer, so it can only complete. The menu and the keys react
// only to real key presses: a page script cannot run a command by faking an Enter.
(function (root) {
  'use strict';

  const { plan } = root.DsxSlashMatch;

  // Smoked obsidian Liquid Glass command palette. Opens instantaneously for keyboard velocity (no .panel animation).
  const STYLES = `
    :host { position: fixed; left: 0; top: 0; width: 0; height: 0; z-index: 2147483000; }
    * { box-sizing: border-box; }
    .panel {
      position: fixed; min-width: 280px; max-width: calc(100vw - 24px); padding: 6px; border-radius: 18px; overflow: hidden;
      font: 400 13px/20px var(--ds-font-family-sans, "SF Pro Text", "Geist", "Inter", system-ui, -apple-system, "Segoe UI", sans-serif);
      color: var(--dsw-alias-label-primary, #f5f7ff);
      background: var(--dsx-glass-elevated, linear-gradient(168deg, rgba(255, 255, 255, 0.12) 0%, rgba(16, 20, 34, 0.62) 46%, rgba(8, 11, 20, 0.72) 100%));
      backdrop-filter: var(--dsx-glass-blur-heavy, blur(42px) saturate(215%));
      -webkit-backdrop-filter: var(--dsx-glass-blur-heavy, blur(42px) saturate(215%));
      border: 1px solid rgba(255, 255, 255, 0.20);
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.30), inset 0 -1px 0 rgba(255, 255, 255, 0.07), 0 22px 54px rgba(0, 0, 0, 0.62);
    }
    .panel[hidden] { display: none; }
    .options { max-height: 340px; overflow-y: auto; scrollbar-width: thin; }
    .group {
      padding: 10px 10px 4px; font-size: 11px; line-height: 14px; font-weight: 600;
      letter-spacing: 0.05em; text-transform: uppercase;
      color: var(--dsw-alias-label-tertiary, rgba(186, 198, 228, 0.68));
    }
    .group:first-child { padding-top: 4px; }
    .option {
      display: flex; align-items: center; gap: 8px; min-height: 34px; padding: 5px 10px; border-radius: 12px;
      cursor: pointer; user-select: none; overflow: hidden;
      transition: background-color 120ms var(--dsx-ease, cubic-bezier(0.23, 1, 0.32, 1));
    }
    .option[aria-selected="true"] {
      background-color: rgba(255, 255, 255, 0.13);
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.32);
    }
    .option[aria-selected="true"] svg { color: #ffffff; }
    @media (hover: hover) and (pointer: fine) {
      .option:hover { background-color: rgba(255, 255, 255, 0.10); }
    }
    .option svg { width: 15px; height: 15px; flex: none; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; color: var(--dsw-alias-label-tertiary, rgba(186, 198, 228, 0.72)); }
    .name { flex: none; font: 500 12px/16px "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; white-space: nowrap; }
    .desc { flex: 1; min-width: 0; padding-left: 16px; text-align: right; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; line-height: 16px; color: var(--dsw-alias-label-tertiary, rgba(186, 198, 228, 0.68)); }
    .hints {
      display: flex; align-items: center; gap: 12px; margin: 6px -6px -6px; padding: 7px 12px;
      border-top: 1px solid rgba(255, 255, 255, 0.12);
      border-radius: 0 0 19px 19px; background: rgba(5, 8, 18, 0.38);
      font-size: 11px; line-height: 14px; color: var(--dsw-alias-label-tertiary, rgba(186, 198, 228, 0.70));
    }
    .hints span { display: inline-flex; align-items: center; gap: 4px; }
    kbd {
      display: inline-flex; align-items: center; justify-content: center; min-width: 20px; height: 19px; padding: 0 5px;
      border-radius: 6px; background: rgba(255, 255, 255, 0.10);
      border: 1px solid rgba(255, 255, 255, 0.20);
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.28);
      font: 500 10px/14px "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      color: var(--dsw-alias-label-primary, #f4f7ff);
    }
    .empty { padding: 8px 10px; color: var(--dsw-alias-label-tertiary, rgba(186, 198, 228, 0.68)); }
    .message {
      padding: 10px 14px; cursor: pointer; max-height: 45vh; overflow-y: auto; scrollbar-width: thin;
      transform-origin: bottom center;
      animation: msg-in 160ms var(--dsx-ease, cubic-bezier(0.23, 1, 0.32, 1));
    }
    .message div { white-space: pre-wrap; overflow-wrap: anywhere; }
    .message.error { color: #fda4af; }
    .sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
    @keyframes msg-in { from { opacity: 0; transform: translateY(4px) scale(0.97); } to { opacity: 1; transform: none; } }
    @keyframes msg-fade { from { opacity: 0; } to { opacity: 1; } }
    @media (prefers-reduced-motion: reduce) { .message { animation: msg-fade 120ms ease; } .option { transition: none; } }
    @media (prefers-reduced-transparency: reduce) {
      .panel { background: #101522; backdrop-filter: none; -webkit-backdrop-filter: none; }
    }
  `;
  const GAP_PX = 8;
  const MESSAGE_MS = 6000;

  // `commands` is the list lib/slash-match.js understands. A command can have a `group` (the heading it
  // is listed under), an `icon` and a `label` (the name as shown, otherwise the name), and `keepText`
  // when it opens a menu of its own and the text stays in the composer until that menu closes.
  // `run(name, argument)` carries a command out and may return { lines, error }, which is shown above
  // the composer. `findBox(textarea)` returns the rounded box around the composer, which the menu sits
  // on top of. `icon(name)` returns svg markup.
  // `composer` is the site's own answer for its composer: { find, text, setText }. A page without one falls back to
  // the last visible <textarea>. Arena's composer is a ProseMirror editor, and scanning for a textarea found nothing
  // there, so the menu never opened on that site at all.
  function createSlashCommands({ commands, run, findBox, icon, composer: bridge }) {
    const host = document.createElement('dsx-commands');
    const shadow = host.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = STYLES;
    const menu = document.createElement('div');
    menu.className = 'panel';
    menu.setAttribute('role', 'listbox');
    menu.hidden = true;
    const options = document.createElement('div');
    options.className = 'options';
    const hints = document.createElement('div');
    hints.className = 'hints';
    hints.setAttribute('aria-hidden', 'true');
    hints.innerHTML = '<span><kbd>Tab</kbd> complete</span><span><kbd>Enter</kbd> run</span><span><kbd>Esc</kbd> close</span>';
    menu.append(options, hints);
    const message = document.createElement('div');
    message.className = 'panel message';
    message.setAttribute('role', 'status');
    message.hidden = true;
    const announcer = document.createElement('div');
    announcer.className = 'sr';
    announcer.setAttribute('aria-live', 'polite');
    shadow.append(style, menu, message, announcer);

    let index = 0;
    // The text the user closed the menu on with Escape. It stays closed until the text changes.
    let dismissedText = null;
    let current = null;
    let messageTimer = null;

    function composer() {
      if (bridge && typeof bridge.find === 'function') {
        const found = bridge.find();
        if (found) return found;
      }
      const areas = [...document.querySelectorAll('textarea')].filter((area) => area.getClientRects().length > 0);
      return areas[areas.length - 1] || null;
    }

    // What the composer holds. A <textarea> keeps it in `value`; a rich editor has to be read through its provider,
    // which is the only thing that knows where its text lives.
    function textOf(area) {
      if (area && typeof area.value === 'string') return area.value;
      if (bridge && typeof bridge.text === 'function') {
        const text = bridge.text();
        // A rich editor answers with the block it drew: a trailing newline for the paragraph, and a non-breaking
        // space for an empty one. Neither belongs in what is matched against a command name, and the end anchor of
        // that pattern does not match before a newline, so a trailing one would hide the menu.
        if (typeof text !== 'string' || !text.trim()) return '';
        return text.replace(/\u00a0/g, ' ').replace(/\r?\n$/, '');
      }
      return area ? String(area.value || '') : '';
    }

    // The page's own code sets the composer while it sends a result, and none of that is a command.
    function isBusySending(area) {
      return area.hasAttribute('data-dsx-sending');
    }

    function setText(area, value) {
      // The provider sets its own editor: ProseMirror keeps its state and reads it from the editing commands it
      // listens for, so assigning text changes the page and not the editor.
      if (bridge && typeof bridge.setText === 'function') {
        bridge.setText(value);
        return;
      }
      area.value = value;
      area.dispatchEvent(new Event('input', { bubbles: true }));
      area.setSelectionRange(value.length, value.length);
    }

    function place(panel, area) {
      const box = (findBox && findBox(area)) || area;
      const rect = box.getBoundingClientRect();
      panel.style.left = `${Math.max(rect.left, GAP_PX)}px`;
      panel.style.bottom = `${Math.max(window.innerHeight - rect.top + GAP_PX, GAP_PX)}px`;
      panel.style.width = `${rect.width}px`;
    }

    function mount() {
      if (document.body && !host.isConnected) document.body.append(host);
    }

    function menuIsOpen() {
      return !menu.hidden;
    }

    // A hidden menu holds no text, so nothing of it is left in the page.
    function hideMenu() {
      menu.hidden = true;
      current = null;
      options.replaceChildren();
      announcer.textContent = '';
    }

    function hideMessage() {
      clearTimeout(messageTimer);
      message.hidden = true;
      message.replaceChildren();
    }

    function select(newIndex) {
      if (!current || !current.items.length) return;
      index = (newIndex + current.items.length) % current.items.length;
      // What Tab and Enter do depends on the highlighted suggestion, so it is worked out again.
      const area = composer();
      if (area) current = plan(commands, textOf(area), index) || current;
      [...options.querySelectorAll('.option')].forEach((node, position) => {
        const selected = position === index;
        node.setAttribute('aria-selected', String(selected));
        if (selected) node.scrollIntoView({ block: 'nearest' });
      });
      const item = current.items[index];
      announcer.textContent = `${displayName(item)}, ${item.description || ''}`;
    }

    function displayName(item) {
      // An option of an argument has no name; a label is what it is shown as when its value is empty.
      if (!item.name) return item.label || item.value || '';
      return item.label || `${item.name.charAt(0).toUpperCase()}${item.name.slice(1)}`;
    }

    function optionNode(item, position) {
      const node = document.createElement('div');
      node.className = 'option';
      node.setAttribute('role', 'option');
      node.setAttribute('aria-selected', String(position === index));
      if (item.icon && icon) {
        const holder = document.createElement('template');
        holder.innerHTML = icon(item.icon);
        node.append(holder.content);
      }
      const name = document.createElement('span');
      name.className = 'name';
      name.textContent = displayName(item);
      const description = document.createElement('span');
      description.className = 'desc';
      description.textContent = item.description || '';
      node.append(name, description);
      // Keeps the focus in the composer, so a click does not close the menu by blurring it.
      node.addEventListener('mousedown', (event) => event.preventDefault());
      node.addEventListener('mousemove', () => {
        if (index !== position) select(position);
      });
      node.addEventListener('click', (event) => {
        if (!event.isTrusted) return;
        select(position);
        accept();
      });
      return node;
    }

    function render() {
      const area = composer();
      if (!area || isBusySending(area) || document.activeElement !== area || textOf(area) === dismissedText) {
        hideMenu();
        return;
      }
      current = plan(commands, textOf(area), index);
      if (!current) {
        hideMenu();
        return;
      }
      index = Math.min(index, Math.max(current.items.length - 1, 0));
      mount();
      hideMessage();
      options.replaceChildren();
      if (current.items.length) {
        let group;
        current.items.forEach((item, position) => {
          // A heading each time the group changes.
          if (item.group && item.group !== group) {
            const heading = document.createElement('div');
            heading.className = 'group';
            heading.textContent = item.group;
            options.append(heading);
          }
          group = item.group;
          options.append(optionNode(item, position));
        });
      } else {
        const none = document.createElement('div');
        none.className = 'empty';
        // A word that matches none of the listed options is still run, when the command takes free text: the
        // command itself says what is wrong with it. "No matching option" reads as a refusal for a command that is
        // about to run, which is what `/skills brainstorm` looked like.
        none.textContent = current.run && current.command
          ? `Press Enter to run /${current.command.name} ${current.run.arg}`
          : 'No matching option';
        options.append(none);
      }
      menu.hidden = false;
      place(menu, area);
      select(index);
    }

    function showMessage(lines, error) {
      const area = composer();
      if (!area) return;
      mount();
      hideMenu();
      message.replaceChildren(...lines.map((line) => {
        const row = document.createElement('div');
        row.textContent = line;
        return row;
      }));
      message.classList.toggle('error', Boolean(error));
      message.hidden = false;
      place(message, area);
      clearTimeout(messageTimer);
      // A line or two is a receipt and can go by itself. A list is something to read and scroll: it stays until it
      // is clicked, which is what the message already does on a click.
      messageTimer = lines.length > 8 ? null : setTimeout(hideMessage, MESSAGE_MS);
    }

    async function execute({ name, arg }) {
      const area = composer();
      const command = commands.find((entry) => entry.name === name);
      // A command that opens a menu of its own leaves the text until that menu closes.
      if (area && !(command && command.keepText)) setText(area, '');
      hideMenu();
      try {
        const result = await run(name, arg);
        if (result && result.lines && result.lines.length) showMessage(result.lines, result.error);
      } catch (error) {
        showMessage([error && error.message ? error.message : 'The command failed.'], true);
      }
    }

    // Tab: puts the highlighted suggestion in the composer. A command that opens a menu of its own
    // (Permission, Model) opens it instead, since that is all there is left to complete.
    function complete() {
      const area = composer();
      if (current && current.selected && current.selected.keepText && current.run) {
        execute(current.run);
        return;
      }
      if (area && current && current.completion) setText(area, current.completion);
    }

    // Empties the composer when all it holds is a command word, such as after the menu a command
    // opened closes, and puts the focus back there.
    function clearCommandText(focus = true) {
      const area = composer();
      if (!area) return;
      if (/^\/[a-z0-9-]*$/i.test(textOf(area))) setText(area, '');
      if (focus) area.focus();
    }

    // Enter, or a click: runs the highlighted command, or completes it when it needs an argument.
    function accept() {
      if (!current) return;
      if (current.run) execute(current.run);
      else complete();
    }

    function block(event) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }

    function onKeyDown(event) {
      if (!event.isTrusted || event.isComposing) return;
      const area = composer();
      if (!area || event.target !== area || isBusySending(area)) return;

      if (!menuIsOpen()) return;
      if (event.key === 'Tab' && !event.ctrlKey && !event.altKey && !event.metaKey) {
        // Only capture forward Tab when it actually has something to complete.
        // Reverse Tab and a second Tab on already-completed text keep normal focus navigation.
        const opensSubmenu = current?.selected?.keepText && current.run;
        if (event.shiftKey || (!opensSubmenu && (!current?.completion || current.completion === textOf(area)))) {
          dismissedText = textOf(area);
          hideMenu();
        } else {
          block(event);
          complete();
        }
        return;
      }

      if (event.key === 'ArrowDown') {
        block(event);
        select(index + 1);
      } else if (event.key === 'ArrowUp') {
        block(event);
        select(index - 1);
      } else if (event.key === 'Enter' && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey) {
        block(event);
        accept();
      } else if (event.key === 'Escape') {
        block(event);
        dismissedText = textOf(area);
        hideMenu();
      }
    }

    function onInput(event) {
      if (event.target !== composer()) return;
      dismissedText = null;
      index = 0;
      hideMessage();
      render();
    }

    function start() {
      window.addEventListener('keydown', onKeyDown, true);
      document.addEventListener('input', onInput, true);
      document.addEventListener('focusin', render, true);
      document.addEventListener('focusout', () => setTimeout(render, 0), true);
      window.addEventListener('resize', render);
      message.addEventListener('click', (event) => {
        if (event.isTrusted) hideMessage();
      });
    }

    return { start, showMessage, clearCommandText };
  }

  root.DsxSlashCommands = { createSlashCommands };
})(globalThis);
