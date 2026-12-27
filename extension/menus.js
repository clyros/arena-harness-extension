// The pop-up menus of the composer: the workspace list, the permission presets and the model panel.
// They are drawn in a dropdown style like the page's own (the same tokens as slash-commands.js), inside a
// closed shadow root, and only react to real clicks and key presses, so a page script cannot change
// the permission mode by faking one.
(function (root) {
  'use strict';

  // The name of the model the chat is using, as the provider says it.
  const modelName = () => root.DsxProviders.current().ui.modelName();
  // The presets, from the safest to the most open. The ids are what is stored in settings.mode:
  // 'ask' is the original manual mode, and 'bypass' the original bypass mode. 'plan' looks and plans only.
  const MODES = [
    { id: 'plan', label: 'Plan Mode' },
    { id: 'ask', label: 'Read Only' },
    { id: 'workspace', label: 'Workspace Write' },
    { id: 'bypass', label: 'Full access' },
  ];
  // The control state carries a reason from the content script, which is still the authority.
  // An omitted or invalid value must not present a more powerful mode as available.
  function permissionReason(state) {
    const reason = state && state.permissionBlockReason;
    return typeof reason === 'string' && (reason === '' || reason.trim()) ? reason : 'Permission availability has not been confirmed yet.';
  }
  const isElevatedMode = (id) => id === 'workspace' || id === 'bypass';
  const DEFAULT_WORKSPACE = 'Default workspace';
  // How many changes run in a row before one asks, whatever the preset. 0 is no limit at all, and is stored
  // as 0 rather than as a word, because that is what the extension compares against.
  const AUTO_TURNS = [
    { value: 25, label: '25 changes' },
    { value: 50, label: '50 changes' },
    { value: 100, label: '100 changes' },
    { value: 0, label: 'No limit' },
  ];
  const autoTurnsLabel = (value) => (AUTO_TURNS.find((entry) => entry.value === Number(value)) || AUTO_TURNS[0]).label;
  // A separate budget: how many tool calls one user message may start. Unlike AUTO_TURNS, reads count
  // too, because a reply that keeps re-reading the same files is the loop this gate exists to stop.
  // 0 is stored as 0, not as a word, because that is what content.js compares against.
  const TOOL_STEPS = [
    { value: 20, label: '20 calls' },
    { value: 50, label: '50 calls' },
    { value: 100, label: '100 calls' },
    { value: 0, label: 'No limit' },
  ];
  // How many automatic "keep working" messages one user message may trigger. The harness sends these when
  // the agent stops mid-job, so the person does not have to type "continue". Bounded on purpose: each one is
  // a real message to the chat site.
  const AUTO_REPLIES = [
    { value: 10, label: '10 replies' },
    { value: 20, label: '20 replies' },
    { value: 40, label: '40 replies' },
    { value: 80, label: '80 replies' },
  ];
  const autoRepliesLabel = (value) => (AUTO_REPLIES.find((entry) => entry.value === Number(value)) || AUTO_REPLIES[2]).label;
  // A value written by hand in the service worker console need not be one of the presets.
  const toolStepsLabel = (value) => {
    if (value === '' || value === null || value === undefined || typeof value === 'boolean') return TOOL_STEPS[0].label;
    const number = Number(value);
    const preset = TOOL_STEPS.find((entry) => entry.value === number);
    if (preset) return preset.label;
    return Number.isFinite(number) && number >= 0 ? `${number} calls` : TOOL_STEPS[0].label;
  };
  const GAP_PX = 8;
  const MARGIN_PX = 8;

  const STYLES = `
    :host { position: fixed; left: 0; top: 0; width: 0; height: 0; z-index: 2147483000; color-scheme: dark; }
    * { box-sizing: border-box; }
    .panel {
      position: fixed; min-width: 220px; max-width: calc(100vw - 24px); padding: 6px; border-radius: 18px; outline: none; overflow: hidden;
      font: 400 13px/20px var(--ds-font-family-sans, "SF Pro Text", "Geist", "Inter", system-ui, -apple-system, "Segoe UI", sans-serif);
      color: var(--os-ivory, var(--dsw-alias-label-primary, #f5f7ff));
      background: var(--dsx-glass-elevated, linear-gradient(168deg, rgba(255, 255, 255, 0.12) 0%, rgba(16, 20, 34, 0.62) 46%, rgba(8, 11, 20, 0.72) 100%));
      backdrop-filter: var(--dsx-glass-blur-heavy, blur(42px) saturate(215%));
      -webkit-backdrop-filter: var(--dsx-glass-blur-heavy, blur(42px) saturate(215%));
      border: 1px solid var(--os-line, rgba(255, 255, 255, 0.20));
      box-shadow: var(--dsx-menu-shadow, inset 0 1px 0 rgba(255, 255, 255, 0.30), inset 0 -1px 0 rgba(255, 255, 255, 0.07), 0 22px 54px rgba(0, 0, 0, 0.62));
      transform-origin: bottom left;
      animation: in-up 180ms var(--dsx-ease, cubic-bezier(0.23, 1, 0.32, 1));
    }
    .panel[data-side="bottom"] { transform-origin: top left; animation-name: in-down; }
    .panel[data-align="right"] { transform-origin: bottom right; }
    .panel[data-side="bottom"][data-align="right"] { transform-origin: top right; }
    .panel[hidden] { display: none; }
    .panel.model { width: 344px; }
    .list { max-height: 304px; overflow-y: auto; scrollbar-width: thin; }
    .item {
      display: flex; align-items: center; gap: 10px; min-height: 34px; padding: 5px 10px; border-radius: 11px;
      cursor: pointer; user-select: none; overflow: hidden; white-space: nowrap;
      transition: background-color 140ms var(--dsx-ease, cubic-bezier(0.23, 1, 0.32, 1)), transform 120ms var(--dsx-ease, cubic-bezier(0.23, 1, 0.32, 1));
    }
    .item[aria-selected="true"] {
      background-color: var(--dsx-menu-selected, rgba(255, 255, 255, 0.12));
    }
    .item[aria-selected="true"] svg { color: var(--os-ivory, #ffffff); }
    .item:not(.static):active { transform: scale(0.985); }
    @media (hover: hover) and (pointer: fine) {
      .item:not(.static):hover { background-color: var(--dsx-menu-hover, rgba(255, 255, 255, 0.09)); }
    }
    .item[aria-disabled="true"] { cursor: not-allowed; color: var(--os-muted, var(--dsw-alias-label-secondary, rgba(226, 234, 252, 0.80))); }
    .item[aria-disabled="true"]:active { transform: none; }
    .permission-note { padding: 8px 10px; white-space: normal; overflow-wrap: anywhere; color: var(--os-muted, var(--dsw-alias-label-secondary, rgba(226, 234, 252, 0.80))); }
    .item .label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
    .item .value {
      display: inline-flex; flex: none; align-items: center; gap: 4px;
      font: 400 12px/16px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-variant-numeric: tabular-nums;
      color: var(--os-secondary, var(--dsw-alias-label-secondary, rgba(226, 234, 252, 0.80)));
    }
    .context-row .label, .context-row .value { font-weight: 500; }
    .context-row .value { color: var(--os-ivory, var(--dsw-alias-label-primary, #f5f7ff)); }
    .bar {
      height: 7px; margin: 4px 10px 8px; padding: 0; border-radius: 999px;
      background: var(--os-control, var(--dsw-alias-bg-layer-1, rgba(255, 255, 255, 0.08)));
      border: 1px solid var(--os-line, rgba(255, 255, 255, 0.12));
      overflow: hidden;
    }
    .bar i { display: block; height: 100%; border-radius: 999px; background: var(--dsx-menu-bar, linear-gradient(90deg, #38bdf8 0%, #6366f1 62%, #a855f7 100%)); transform-origin: left center; animation: bar-in 240ms var(--dsx-ease, cubic-bezier(0.23, 1, 0.32, 1)); }
    .bar.warn i { background: linear-gradient(90deg, #fde047, #fbbf24); }
    .bar.full i { background: linear-gradient(90deg, #fb7185, #f43f5e); }
    .bar.unknown i { background: var(--os-muted, var(--dsw-alias-label-tertiary, rgba(186, 198, 228, 0.64))); opacity: 0.6; }
    .item.static { cursor: default; }
    .item.static:hover { background: none; }
    .sep { height: 1px; margin: 5px 10px; background: var(--os-line, rgba(255, 255, 255, 0.10)); }
    .search {
      display: block; width: 100%; height: 34px; padding: 4px 10px 6px; margin-bottom: 4px; border: 0;
      border-bottom: 1px solid var(--os-line, rgba(255, 255, 255, 0.10));
      outline: 0; background: none; color: inherit; font: inherit;
    }
    .search::placeholder { color: var(--os-muted, var(--dsw-alias-label-tertiary, rgba(186, 198, 228, 0.64))); }
    .empty { padding: 8px 10px; color: var(--os-muted, var(--dsw-alias-label-tertiary, rgba(186, 198, 228, 0.64))); }
    svg { width: 15px; height: 15px; flex: none; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; color: var(--os-secondary, var(--dsw-alias-label-tertiary, rgba(186, 198, 228, 0.72))); }
    .caption { padding: 4px 10px; font-size: 12px; line-height: 16px; color: var(--os-muted, var(--dsw-alias-label-tertiary, rgba(186, 198, 228, 0.68))); }
    .tick, .chev { margin-left: auto; }
    .tick { color: var(--os-focus, var(--dsw-alias-brand-text, #7dd3fc)); }
    .value .chev { margin-left: 0; width: 12px; height: 12px; }
    @keyframes in-up { from { opacity: 0; transform: translateY(4px) scale(0.96); } to { opacity: 1; transform: none; } }
    @keyframes in-down { from { opacity: 0; transform: translateY(-4px) scale(0.96); } to { opacity: 1; transform: none; } }
    @keyframes bar-in { from { transform: scaleX(0.9); } to { transform: scaleX(1); } }
    @keyframes menu-fade { from { opacity: 0; } to { opacity: 1; } }
    @media (prefers-reduced-motion: reduce) {
      .panel, .panel[data-side="bottom"] { animation: menu-fade 120ms ease; }
      .bar i { animation: none; }
      .item { transition: none; }
    }
    @media (prefers-reduced-transparency: reduce) {
      .panel { background: var(--os-surface, #0c0e14); backdrop-filter: none; -webkit-backdrop-filter: none; }
    }
  `;

  function basename(path) {
    const parts = String(path).split(/[\\/]+/).filter(Boolean);
    return parts.length ? parts[parts.length - 1] : String(path);
  }

  function samePath(a, b) {
    return String(a).replace(/[\\/]+$/, '').toLowerCase() === String(b).replace(/[\\/]+$/, '').toLowerCase();
  }

  function modeLabel(id) {
    const mode = MODES.find((entry) => entry.id === id);
    return mode ? mode.label : MODES[0].label;
  }

  // `icon(name)` returns svg markup, `tooltip` is the shared one of page-controls.js, `getState()`
  // returns { mode, permissionBlockReason, cwd, workspaces, thinking, maxAutoTurns, maxToolSteps, stopAfterTasks, context },
  // and `actions` carries out what the user picks.
  function createMenus({ icon, tooltip, getState, actions }) {
    const host = document.createElement('dsx-menus');
    const shadow = host.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = STYLES;
    const panel = document.createElement('div');
    panel.className = 'panel';
    panel.tabIndex = -1;
    panel.hidden = true;
    shadow.append(style, panel);

    // { kind, anchor, box, onClose, selected, query, view }
    let active = null;

    function el(tag, className, text) {
      const node = document.createElement(tag);
      if (className) node.className = className;
      if (text !== undefined) node.textContent = text;
      return node;
    }

    function svgNode(name, className) {
      const holder = document.createElement('template');
      holder.innerHTML = icon(name);
      const svg = holder.content.firstElementChild;
      if (className) svg.setAttribute('class', className);
      return svg;
    }

    // A row. `pick` runs on a real click or Enter and is what the row does.
    function item(label, { iconName, tick, title, pick, valueText, chevron, action, nav = true, disabled = false }) {
      const node = el('div', 'item');
      if (action) node.dataset.action = action;
      node.setAttribute('role', 'menuitem');
      if (disabled) node.setAttribute('aria-disabled', 'true');
      if (title) node.title = title;
      if (iconName) node.append(svgNode(iconName));
      node.append(el('span', 'label', label));
      if (valueText !== undefined) {
        const value = el('span', 'value', valueText);
        if (chevron) value.append(svgNode('chevronRight', 'chev'));
        node.append(value);
      }
      if (tick) node.append(svgNode('check', 'tick'));
      if (nav) wireNav(node, disabled ? null : pick);
      return node;
    }

    // Makes a row something the arrow keys and the mouse can pick.
    function wireNav(node, pick) {
      node.dataset.nav = '';
      node.pick = pick;
      node.addEventListener('mousedown', (event) => event.preventDefault());
      node.addEventListener('mousemove', () => select(node));
      node.addEventListener('click', (event) => {
        if (event.isTrusted && node.getAttribute('aria-disabled') !== 'true' && typeof node.pick === 'function') node.pick();
      });
    }

    function navigable() {
      return [...panel.querySelectorAll('[data-nav]')];
    }

    function select(target) {
      const nodes = navigable();
      active.selected = Math.max(nodes.indexOf(target), 0);
      nodes.forEach((node, index) => node.setAttribute('aria-selected', String(index === active.selected)));
    }

    function highlight() {
      const nodes = navigable();
      if (!nodes.length) return;
      active.selected = Math.min(Math.max(active.selected, 0), nodes.length - 1);
      nodes.forEach((node, index) => {
        const selected = index === active.selected;
        node.setAttribute('aria-selected', String(selected));
        if (selected) node.scrollIntoView({ block: 'nearest' });
      });
    }

    // Closes the menu first and then does what was picked, so the focus is already back by then.
    function pickThen(action) {
      return () => {
        close('pick');
        action();
      };
    }

    function renderWorkspace() {
      const state = getState();
      const known = state.cwd && !state.workspaces.some((path) => samePath(path, state.cwd)) ? [state.cwd, ...state.workspaces] : state.workspaces;
      panel.replaceChildren(
        item(DEFAULT_WORKSPACE, { action: 'workspace-default', iconName: 'folder', tick: !state.cwd, pick: pickThen(() => actions.selectWorkspace('')) }),
        ...known.map((path) => item(basename(path), {
          action: 'workspace-saved', iconName: 'folder', tick: samePath(path, state.cwd), title: path, pick: pickThen(() => actions.selectWorkspace(path)),
        })),
        el('div', 'sep'),
        item('Add workspace...', { action: 'add-workspace', iconName: 'plus', pick: pickThen(() => actions.addWorkspace()) }),
      );
    }

    function permissionRows(list) {
      const state = getState();
      const query = active.query.trim().toLowerCase();
      const shown = MODES.filter((mode) => mode.label.toLowerCase().includes(query));
      const reason = permissionReason(state);
      const rows = shown.map((mode) => {
        const disabled = Boolean(reason && isElevatedMode(mode.id));
        const row = item(mode.label, {
          action: `mode-${mode.id}`,
          tick: mode.id === state.mode,
          disabled,
          title: disabled ? reason : undefined,
          valueText: disabled ? 'Unavailable' : undefined,
          pick: () => {
            const opened = active;
            const effective = actions.selectMode(mode.id);
            if (!active || active !== opened) return;
            if (effective === mode.id) close('pick');
            else {
              active.modeFeedback = 'The requested mode was not applied. Check the current workspace, chat and connection, then try again.';
              render();
            }
          },
        });
        row.setAttribute('role', 'menuitemradio');
        row.setAttribute('aria-checked', String(mode.id === state.mode));
        if (disabled) row.setAttribute('aria-label', `${mode.label}: unavailable. ${reason}`);
        return row;
      });
      if (!rows.length) rows.push(el('div', 'empty', 'No matching option'));
      const message = reason ? `Workspace Write and Full access are unavailable. ${reason}` : active.modeFeedback;
      if (message) {
        const note = el('div', 'permission-note', message);
        note.setAttribute('role', 'status');
        rows.push(note);
      }
      list.replaceChildren(...rows);
    }

    function renderPermission() {
      // Both budgets apply to every preset, so they sit below them rather than inside one. Neither submenu
      // has a search box: a short list of presets, one of them ticked, and a toggle for the task gate.
      if (active.view === 'tool-steps') {
        const state = getState();
        panel.replaceChildren(
          item('Tool-call limit', { action: 'tool-steps-back', iconName: 'chevronLeft', pick: () => { active.view = 'main'; active.selected = 0; render(); } }),
          el('div', 'sep'),
          el('div', 'caption', 'Tool calls from one message, reads included'),
          ...TOOL_STEPS.map((entry) => item(entry.label, {
            action: `tool-steps-${entry.value}`,
            tick: entry.value === state.maxToolSteps,
            pick: pickThen(() => actions.setMaxToolSteps(entry.value)),
          })),
          el('div', 'sep'),
          item('Stop when tasks complete', {
            action: 'tool-steps-tasks',
            valueText: state.stopAfterTasks ? 'On' : 'Off',
            tick: state.stopAfterTasks,
            title: 'Stop tool calls once the model marks every task done',
            pick: () => { actions.setStopAfterTasks(!getState().stopAfterTasks); render(); },
          }),
          el('div', 'sep'),
          el('div', 'caption', 'Keep an agentic job moving without typing "continue"'),
          item('Keep working automatically', {
            action: 'tool-steps-continue',
            valueText: state.autoContinue ? 'On' : 'Off',
            tick: state.autoContinue,
            title: 'Send one bounded "keep working" message when the agent stops mid-job',
            pick: () => { actions.setAutoContinue(!getState().autoContinue); render(); },
          }),
          ...AUTO_REPLIES.map((entry) => item(entry.label, {
            action: `auto-replies-${entry.value}`,
            tick: entry.value === state.maxAutoReplies,
            title: 'How many automatic messages one of your messages may trigger',
            pick: pickThen(() => actions.setMaxAutoReplies(entry.value)),
          })),
        );
        return;
      }
      if (active.view === 'auto-turns') {
        panel.replaceChildren(
          item('Pause after', { action: 'auto-turns-back', iconName: 'chevronLeft', pick: () => { active.view = 'main'; active.selected = 0; render(); } }),
          el('div', 'sep'),
          ...AUTO_TURNS.map((entry) => item(entry.label, {
            action: `auto-turns-${entry.value}`,
            tick: entry.value === getState().maxAutoTurns,
            pick: pickThen(() => actions.setMaxAutoTurns(entry.value)),
          })),
        );
        return;
      }
      const search = el('input', 'search');
      search.type = 'text';
      search.placeholder = 'Search';
      search.setAttribute('aria-label', 'Search');
      search.autocomplete = 'off';
      search.spellcheck = false;
      search.value = active.query;
      const list = el('div', 'list');
      list.setAttribute('role', 'menu');
      search.addEventListener('input', () => {
        active.query = search.value;
        active.selected = 0;
        permissionRows(list);
        highlight();
      });
      panel.replaceChildren(
        search,
        list,
        el('div', 'sep'),
        item('Pause after', {
          action: 'auto-turns-row',
          valueText: autoTurnsLabel(getState().maxAutoTurns),
          chevron: true,
          title: 'How many changes run in a row before the next one asks',
          pick: () => { active.view = 'auto-turns'; active.selected = 0; render(); },
        }),
        item('Tool-call limit', {
          action: 'tool-steps-row',
          valueText: toolStepsLabel(getState().maxToolSteps),
          chevron: true,
          title: 'How many tool calls one user message may start, reads included',
          pick: () => { active.view = 'tool-steps'; active.selected = 0; render(); },
        }),
        item('Keep working automatically', {
          action: 'auto-replies-row',
          valueText: getState().autoContinue ? autoRepliesLabel(getState().maxAutoReplies) : 'Off',
          chevron: true,
          title: 'Whether the harness keeps an agentic job moving by itself, and how many automatic replies that may take',
          pick: () => { active.view = 'tool-steps'; active.selected = 0; render(); },
        }),
      );
      permissionRows(list);
    }

    function renderModel() {
      const state = getState();
      const provider = root.DsxProviders.current();
      const models = provider && provider.ui && provider.ui.models;
      if (active.view === 'models' && models) {
        const back = item('Model', { action: 'model-back', iconName: 'chevronLeft', pick: () => { active.view = 'main'; active.selected = 0; render(); } });
        const entries = models.list();
        panel.replaceChildren(
          back,
          el('div', 'sep'),
          ...entries.map((entry) => item(entry.label, {
            action: `model-${entry.id}`, tick: entry.current, title: entry.desc || '',
            pick: () => { models.select(entry.id); active.view = 'main'; active.selected = 0; render(); },
          })),
        );
        return;
      }
      if (active.view === 'effort') {
        const back = item('Effort', { action: 'effort-back', iconName: 'chevronLeft', pick: () => { active.view = 'main'; active.selected = 0; render(); } });
        panel.replaceChildren(
          back,
          el('div', 'sep'),
          item('On', { action: 'effort-on', tick: state.thinking, pick: () => { actions.setThinking(true); active.view = 'main'; active.selected = 0; render(); } }),
          item('Off', { action: 'effort-off', tick: !state.thinking, pick: () => { actions.setThinking(false); active.view = 'main'; active.selected = 0; render(); } }),
        );
        return;
      }

      // A provider that exposes a model catalog gets a live picker; the rest keep the fixed label.
      const modelRow = models
        ? item('Model', { action: 'model-row', valueText: modelName(), chevron: true, pick: () => { active.view = 'models'; active.selected = 0; render(); } })
        : item('Model', { valueText: modelName(), nav: false });
      if (!models) modelRow.classList.add('static');

      // How much of the model's context window the open chat has used, as the site counts it. A site that reports
      // no usage (Arena reports none at all) leaves `used` null, and then only the window is worth saying: a "0"
      // there would be a figure the site never gave. A site that reports nothing at all but whose text the extension
      // can measure gets `estimated: true`, and the figure carries a tilde so it cannot be read as the site's count.
      const context = state.context || { used: null, limit: null };
      const format = root.DsxFormatTokens ? root.DsxFormatTokens.formatTokens : (value) => String(Math.round(value));
      const known = context.limit > 0;
      const counted = typeof context.used === 'number';
      const meterLimit = known ? context.limit : 1000000;
      const ratio = counted ? Math.min(Math.max(context.used / meterLimit, 0), 1) : 0;
      const mark = context.estimated === true ? '~' : '';
      const pct = known && counted ? ` (${Math.min(999, Math.round(ratio * 100))}%)` : '';
      const value = known
        ? (counted ? `${mark}${format(context.used)} / ${format(context.limit)}${pct}` : format(context.limit))
        : (counted ? `${mark}${format(context.used)}` : '');
      const contextRow = item('Context', {
        valueText: value,
        title: known
          ? (counted
            ? `${context.estimated === true ? 'Counted from live conversation & wire payloads — ' : ''}${Math.round(context.used).toLocaleString('en-US')} of ${Math.round(context.limit).toLocaleString('en-US')} tokens`
            : `This model's window: ${Math.round(context.limit).toLocaleString('en-US')} tokens.`)
          : (counted ? (context.estimated ? 'Live counted tokens in this chat and wire payloads (about 4 ASCII chars/token).' : 'Site-reported token count; model limit is unknown.') : 'Token usage and model limit are unavailable.'),
        nav: false,
      });
      contextRow.classList.add('static');
      if (!value) contextRow.hidden = true;
      const bar = el('div', 'bar' + (ratio >= .95 ? ' full' : ratio >= .8 ? ' warn' : ''));
      bar.setAttribute('role', 'meter');bar.setAttribute('aria-label', known ? 'Context tokens used' : 'Context tokens on a 1M display scale');bar.setAttribute('aria-valuemin','0');bar.setAttribute('aria-valuemax',String(meterLimit));bar.setAttribute('aria-valuenow',String(Math.min(Math.max(0,context.used || 0),meterLimit)));bar.title=known ? contextRow.title : '1,000,000-token display scale, not a reported model limit';
      const fill=document.createElement('i');fill.style.width=(ratio*100).toFixed(3)+'%';bar.append(fill);contextRow.classList.add('context-row');
      const effortRow = item('Effort', {
        action: 'effort-row', valueText: state.thinking ? 'On' : 'Off', chevron: true,
        pick: () => { active.view = 'effort'; active.selected = getState().thinking ? 1 : 2; render(); },
      });

      const formatDur = root.DsxChatStats && root.DsxChatStats.formatDuration ? root.DsxChatStats.formatDuration : (ms) => `${(Math.max(0, ms) / 1000).toFixed(1)}s`;
      const detailRows = [];
      const ioPrefix = context.exact ? '' : '~';
      const hasInput = typeof context.input === 'number' && context.input > 0;
      const hasOutput = typeof context.output === 'number' && context.output > 0;
      if (hasInput || hasOutput) {
        const ioParts = [];
        if (hasInput) ioParts.push(`In ${ioPrefix}${format(context.input)}`);
        if (hasOutput) ioParts.push(`Out ${ioPrefix}${format(context.output)}`);
        const ioRow = item('Tokens', {
          valueText: ioParts.join(' · '),
          title: `Input: ${hasInput ? `${ioPrefix}${Math.round(context.input).toLocaleString('en-US')}` : 'unavailable'} tok · Output: ${hasOutput ? `${ioPrefix}${Math.round(context.output).toLocaleString('en-US')}` : '0'} tok`,
          nav: false,
        });
        ioRow.classList.add('static');
        detailRows.push(ioRow);
      }
      if (typeof context.reasoning === 'number' && context.reasoning > 0) {
        const reasonRow = item('Thinking', { valueText: `${ioPrefix}${format(context.reasoning)} tok`, nav: false });
        reasonRow.classList.add('static');
        detailRows.push(reasonRow);
      }
      if (context.steps > 0 || context.generating) {
        const runLeft = `${context.turns || 0}t · ${context.steps || 0}s${context.toolCalls > 0 ? ` · ${context.toolCalls} tool${context.toolCalls === 1 ? '' : 's'}` : ''}`;
        const runRight = `${formatDur(context.llmMs || 0)}${context.tokensPerSecond ? ` · ${Math.round(context.tokensPerSecond)} tok/s` : ''}`;
        const runRow = item(`Run (${runLeft})`, {
          valueText: runRight,
          title: context.ttftMs ? `Average TTFT: ${formatDur(context.ttftMs)}` : '',
          nav: false,
        });
        runRow.classList.add('static');
        detailRows.push(runRow);
      }

      const hasThinking = Boolean(provider && provider.ui && provider.ui.thinking);
      panel.replaceChildren(modelRow, contextRow, ...(counted ? [bar] : []), ...detailRows, ...(hasThinking ? [effortRow] : []));
    }

    function render() {
      if (!active) return;
      tooltip.hide();
      // A list that is drawn again keeps the place it was scrolled to.
      const scrolled = panel.querySelector('.list');
      const scrollTop = scrolled ? scrolled.scrollTop : 0;
      panel.className = `panel ${active.kind}`;
      if (active.kind === 'workspace') renderWorkspace();
      else if (active.kind === 'permission') renderPermission();
      else renderModel();
      position();
      const list = panel.querySelector('.list');
      if (list) list.scrollTop = scrollTop;
      highlight();
      const search = panel.querySelector('.search');
      if (search) search.focus({ preventScroll: true });
      else panel.focus({ preventScroll: true });
    }

    function position() {
      const anchorRect = active.anchor.getBoundingClientRect();
      const boxRect = active.box ? active.box.getBoundingClientRect() : anchorRect;
      panel.style.left = '0px';
      panel.style.top = '0px';
      panel.style.width = active.kind === 'permission' ? `${Math.round(boxRect.width)}px` : '';
      panel.hidden = false;
      const size = panel.getBoundingClientRect();
      let left;
      let top;
      if (active.kind === 'workspace') {
        // Under the button, or above it when the page ends before the list does.
        left = anchorRect.left;
        top = anchorRect.bottom + GAP_PX / 2;
        if (top + size.height > window.innerHeight - MARGIN_PX) top = anchorRect.top - GAP_PX / 2 - size.height;
      } else if (active.kind === 'model') {
        left = anchorRect.right - size.width;
        top = anchorRect.top - GAP_PX - size.height;
        if (top < MARGIN_PX) top = anchorRect.bottom + GAP_PX;
      } else {
        // Across the composer, sitting on its top edge.
        left = boxRect.left;
        top = boxRect.top - GAP_PX - size.height;
        if (top < MARGIN_PX) top = boxRect.bottom + GAP_PX;
      }
      left = Math.min(Math.max(left, MARGIN_PX), Math.max(window.innerWidth - size.width - MARGIN_PX, MARGIN_PX));
      panel.dataset.side = top >= anchorRect.bottom ? 'bottom' : 'top';
      panel.dataset.align = active.kind === 'model' ? 'right' : 'left';
      panel.style.left = `${Math.round(left)}px`;
      panel.style.top = `${Math.round(top)}px`;
    }

    // `reason` is 'pick', 'escape', 'outside' or 'toggle', so the caller knows whether to take the focus back.
    function close(reason) {
      if (!active) return;
      const { onClose } = active;
      active = null;
      tooltip.hide();
      panel.hidden = true;
      panel.replaceChildren();
      if (onClose) onClose(reason);
    }

    function open(kind, { anchor, box, onClose }) {
      if (active) close('toggle');
      if (!document.body) return;
      if (!host.isConnected) document.body.append(host);
      const mode = getState().mode;
      active = { kind, anchor, box, onClose, query: '', view: 'main', selected: kind === 'permission' ? Math.max(MODES.findIndex((entry) => entry.id === mode), 0) : 0 };
      render();
    }

    panel.addEventListener('keydown', (event) => {
      if (!active || !event.isTrusted || event.isComposing) return;
      const nodes = navigable();
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        close('escape');
      } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        if (!nodes.length) return;
        active.selected = (active.selected + (event.key === 'ArrowDown' ? 1 : -1) + nodes.length) % nodes.length;
        highlight();
      } else if (event.key === 'Enter') {
        event.preventDefault();
        const node = nodes[active.selected];
        if (node && node.getAttribute('aria-disabled') !== 'true' && typeof node.pick === 'function') node.pick();
      } else if (event.key === 'Tab') {
        // The panel is a small world of its own: Tab does not wander off into the page behind it.
        event.preventDefault();
      }
    });

    document.addEventListener('mousedown', (event) => {
      if (!active || !event.isTrusted) return;
      const path = event.composedPath();
      if (path.includes(host) || path.includes(active.anchor)) return;
      close('outside');
    }, true);
    window.addEventListener('resize', () => close('outside'));

    return {
      host,
      open,
      close,
      isOpen: (kind) => Boolean(active) && (!kind || active.kind === kind),
      refresh: () => { if (active) render(); },
    };
  }

  root.DsxMenus = { createMenus, MODES, DEFAULT_WORKSPACE, AUTO_TURNS, TOOL_STEPS, AUTO_REPLIES, basename, samePath, modeLabel, autoTurnsLabel, toolStepsLabel, autoRepliesLabel, permissionReason, isElevatedMode };
})(globalThis);
