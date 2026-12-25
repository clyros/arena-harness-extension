// Renders tool calls as cards that follow the site's theme tokens.
// The shadow root is closed so page scripts cannot rewrite the command shown for approval, and
// actions only fire on real user clicks.
(function (root) {
  'use strict';

  const ICONS = {
    terminal: '<path d="M8 9l3 3l-3 3"/><path d="M13 15h3"/><path d="M3 6a2 2 0 0 1 2 -2h14a2 2 0 0 1 2 2v12a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2z"/>',
    alert: '<path d="M12 9v4"/><path d="M10.363 3.591l-8.106 13.534a1.914 1.914 0 0 0 1.636 2.871h16.214a1.914 1.914 0 0 0 1.636 -2.87l-8.106 -13.536a1.914 1.914 0 0 0 -3.274 0z"/><path d="M12 16h.01"/>',
    check: '<path d="M5 12l5 5l10 -10"/>',
    x: '<path d="M18 6l-12 12"/><path d="M6 6l12 12"/>',
    clock: '<path d="M20.926 13.15a9 9 0 1 0 -7.835 7.784"/><path d="M12 7v5l2 2"/><path d="M22 22l-5 -5"/><path d="M17 22l5 -5"/>',
    stop: '<path d="M5 7a2 2 0 0 1 2 -2h10a2 2 0 0 1 2 2v10a2 2 0 0 1 -2 2h-10a2 2 0 0 1 -2 -2z"/>',
    ban: '<path d="M3 12a9 9 0 1 0 18 0a9 9 0 1 0 -18 0"/><path d="M5.7 5.7l12.6 12.6"/>',
    plug: '<path d="M16.123 16.123l-.123 .123a6 6 0 0 1 -8.485 0a6 6 0 0 1 0 -8.485l.123 -.123"/><path d="M3 21l2.5 -2.5"/><path d="M18.5 5.5l2.5 -2.5"/><path d="M10 11l-2 2"/><path d="M13 14l-2 2"/><path d="M3 3l18 18"/>',
    chevronRight: '<path d="M9 6l6 6l-6 6"/>',
    chevronDown: '<path d="M6 9l6 6l6 -6"/>',
    copy: '<path d="M7 9.667a2.667 2.667 0 0 1 2.667 -2.667h8.666a2.667 2.667 0 0 1 2.667 2.667v8.666a2.667 2.667 0 0 1 -2.667 2.667h-8.666a2.667 2.667 0 0 1 -2.667 -2.667z"/><path d="M4.012 16.737a2 2 0 0 1 -1.012 -1.737v-10c0 -1.1 .9 -2 2 -2h10c.75 0 1.158 .385 1.5 1"/>',
    spinner: '<path d="M12 3a9 9 0 1 0 9 9"/>',
    file: '<path d="M14 3v4a1 1 0 0 0 1 1h4"/><path d="M17 21h-10a2 2 0 0 1 -2 -2v-14a2 2 0 0 1 2 -2h7l5 5v11a2 2 0 0 1 -2 2z"/>',
    pencil: '<path d="M4 20h4l10.5 -10.5a2.828 2.828 0 1 0 -4 -4l-10.5 10.5v4"/><path d="M13.5 6.5l4 4"/>',
    search: '<path d="M3 10a7 7 0 1 0 14 0a7 7 0 1 0 -14 0"/><path d="M21 21l-6 -6"/>',
    list: '<path d="M9 6h11"/><path d="M9 12h11"/><path d="M9 18h11"/><path d="M5 6h.01"/><path d="M5 12h.01"/><path d="M5 18h.01"/>',
  };

  const TOOL_INFO = {
    shell: { question: 'Run this command?', icon: 'terminal', action: 'Run', tag: 'Shell' },
    read: { question: 'Read this file?', icon: 'file', action: 'Allow', verb: 'Read', tag: 'Read' },
    write: { question: 'Write this file?', icon: 'pencil', action: 'Allow', verb: 'Write', tag: 'Write' },
    edit: { question: 'Edit this file?', icon: 'pencil', action: 'Allow', verb: 'Edit', tag: 'Edit' },
    glob: { question: 'Search these file names?', icon: 'search', action: 'Allow', verb: 'Find', tag: 'Glob' },
    grep: { question: 'Search inside these files?', icon: 'search', action: 'Allow', verb: 'Search', tag: 'Grep' },
    poll: { question: 'Read this background job?', icon: 'clock', action: 'Allow', verb: 'Poll', tag: 'Poll' },
    kill: { question: 'Stop this background job?', icon: 'stop', action: 'Stop', verb: 'Stop', tag: 'Kill' },
    mcp: { question: 'Call this MCP tool?', icon: 'plug', action: 'Allow', tag: 'MCP' },
    // The plan of plan mode. Its card has buttons of its own, see renderPlanApproval.
    plan: { question: 'Approve this plan?', icon: 'list', action: 'Approve', tag: 'Plan' },
    // The task list runs by itself and only ever shows as a finished card, since it changes nothing.
    todo: { question: 'Update the task list?', icon: 'list', action: 'Update', tag: 'Tasks' },
  };

  const STYLES = `
    :host {
      display: block; margin: 12px 0;
      color-scheme: dark;
      font: 400 13px/20px var(--ds-font-family-sans, "SF Pro Text", "Geist", "Inter", system-ui, -apple-system, "Segoe UI", sans-serif);
      color: #f8fafc;
      animation: card-in 210ms var(--dsx-ease, cubic-bezier(0.23, 1, 0.32, 1));
    }
    * { box-sizing: border-box; }
    .card {
      position: relative;
      border: 1px solid rgba(255, 255, 255, 0.16);
      border-radius: 20px;
      overflow: hidden;
      background: linear-gradient(162deg, rgba(255, 255, 255, 0.11) 0%, rgba(12, 13, 18, 0.44) 36%, rgba(4, 5, 8, 0.64) 100%);
      backdrop-filter: blur(34px) saturate(210%);
      -webkit-backdrop-filter: blur(34px) saturate(210%);
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.34), inset 0 -1px 0 rgba(255, 255, 255, 0.06), 0 16px 40px rgba(0, 0, 0, 0.44);
      transition: border-color 180ms var(--dsx-ease, cubic-bezier(0.23, 1, 0.32, 1)), box-shadow 200ms var(--dsx-ease, cubic-bezier(0.23, 1, 0.32, 1)), transform 180ms var(--dsx-ease, cubic-bezier(0.23, 1, 0.32, 1));
    }
    .card::before {
      content: ''; position: absolute; inset: 0; pointer-events: none; z-index: 0;
      background: linear-gradient(155deg, rgba(255, 255, 255, 0.14) 0%, rgba(255, 255, 255, 0.03) 32%, transparent 58%);
    }
    .card.awaiting {
      border-color: rgba(253, 224, 71, 0.44);
      background:
        radial-gradient(240px 150px at 28px 48%, rgba(253, 224, 71, 0.34) 0%, rgba(250, 204, 21, 0.14) 44%, rgba(245, 158, 11, 0.03) 70%, transparent 88%),
        linear-gradient(162deg, rgba(255, 255, 255, 0.12) 0%, rgba(12, 13, 18, 0.46) 38%, rgba(4, 5, 8, 0.66) 100%);
      box-shadow: inset 0 1px 0 rgba(254, 249, 195, 0.44), inset 0 -1px 0 rgba(253, 224, 71, 0.10), 0 18px 44px rgba(0, 0, 0, 0.46), 0 0 28px rgba(250, 204, 21, 0.14);
    }
    .card.running, .card.writing {
      border-color: rgba(253, 224, 71, 0.30);
      background:
        radial-gradient(200px 120px at 26px 50%, rgba(253, 224, 71, 0.24) 0%, rgba(245, 158, 11, 0.08) 48%, transparent 82%),
        linear-gradient(162deg, rgba(255, 255, 255, 0.11) 0%, rgba(12, 13, 18, 0.44) 38%, rgba(4, 5, 8, 0.64) 100%);
      box-shadow: inset 0 1px 0 rgba(254, 240, 138, 0.36), inset 0 -1px 0 rgba(255, 255, 255, 0.06), 0 16px 40px rgba(0, 0, 0, 0.46), 0 0 22px rgba(250, 204, 21, 0.10);
    }
    .card.danger {
      border-color: rgba(251, 113, 133, 0.48);
      background:
        radial-gradient(220px 140px at 28px 48%, rgba(244, 63, 94, 0.30) 0%, rgba(225, 29, 72, 0.12) 46%, transparent 84%),
        linear-gradient(162deg, rgba(255, 255, 255, 0.11) 0%, rgba(14, 10, 14, 0.48) 38%, rgba(6, 4, 7, 0.68) 100%);
      box-shadow: inset 0 1px 0 rgba(254, 205, 211, 0.36), inset 0 -1px 0 rgba(244, 63, 94, 0.10), 0 18px 44px rgba(0, 0, 0, 0.46), 0 0 26px rgba(244, 63, 94, 0.14);
    }
    .card.running::after, .card.writing::after {
      content: ''; position: absolute; left: 0; right: 0; top: 0; height: 2px; pointer-events: none; z-index: 2;
      background: linear-gradient(90deg, transparent 0%, rgba(250, 204, 21, 0.85) 32%, #fef9c3 50%, rgba(245, 158, 11, 0.85) 68%, transparent 100%);
      transform: translateX(-100%);
      animation: sweep 1.35s linear infinite;
    }
    .head {
      position: relative; z-index: 1;
      display: flex; align-items: center; gap: 10px; min-height: 44px; padding: 9px 16px;
      font-size: 13px; line-height: 20px; color: rgba(241, 245, 249, 0.88);
      background: transparent;
    }
    .finished-head { display: flex; align-items: center; }
    .finished-head > .toggle { flex: 1; min-width: 0; }
    .finished-head > .icon { flex: none; margin-right: 12px; }
    .head.toggle:focus-visible { outline: 2px solid #7dd3fc; outline-offset: -3px; }
    .head.toggle { cursor: pointer; transition: background-color 140ms var(--dsx-ease, cubic-bezier(0.23, 1, 0.32, 1)), color 140ms var(--dsx-ease, cubic-bezier(0.23, 1, 0.32, 1)); }
    .head svg.chev { width: 14px; height: 14px; opacity: 0.72; transition: transform 170ms var(--dsx-ease, cubic-bezier(0.23, 1, 0.32, 1)), opacity 140ms ease; }
    .head[aria-expanded="true"] svg.chev { transform: rotate(90deg); opacity: 1; }
    .card.awaiting .head svg:first-child,
    .card.running .head svg:first-child,
    .card.writing .head svg:first-child { color: #fde047; }
    .kind-pill {
      flex: none; min-width: 50px; padding: 2px 9px; border-radius: 999px; text-align: center;
      background: rgba(255, 255, 255, 0.09);
      border: 1px solid rgba(255, 255, 255, 0.16);
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.22);
      font: 500 11px/15px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      color: #f8fafc;
    }
    .kind-pill.kind-edit, .kind-pill.kind-write,
    .kind-pill.kind-plan, .kind-pill.kind-todo,
    .card.awaiting .kind-pill, .card.running .kind-pill {
      background: rgba(253, 224, 71, 0.15);
      border-color: rgba(253, 224, 71, 0.36);
      box-shadow: inset 0 1px 0 rgba(254, 249, 195, 0.32);
      color: #fef08a;
    }
    .kind-pill.kind-mcp {
      background: rgba(52, 211, 153, 0.14);
      border-color: rgba(52, 211, 153, 0.32);
      color: #6ee7b7;
    }
    .title { flex: 1; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; color: #f8fafc; font-weight: 500; }
    .title.mono { font-family: "JetBrains Mono", "Cascadia Code", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; line-height: 16px; font-weight: 400; }
    .title.struck { text-decoration: line-through; color: rgba(203, 213, 225, 0.56); }
    .meta { display: flex; flex: none; align-items: center; gap: 6px; font: 400 12px/16px "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-variant-numeric: tabular-nums; color: rgba(226, 232, 240, 0.72); }
    .stat-add, .stat-del { padding: 1px 8px; border-radius: 999px; font-size: 11px; line-height: 15px; font-weight: 500; }
    .stat-add { color: #fef08a; background: rgba(253, 224, 71, 0.15); border: 1px solid rgba(253, 224, 71, 0.30); }
    .stat-del { color: #fda4af; background: rgba(244, 63, 94, 0.16); border: 1px solid rgba(251, 113, 133, 0.28); }
    svg { width: 15px; height: 15px; flex: none; fill: none; stroke: currentColor; stroke-width: 1.65; stroke-linecap: round; stroke-linejoin: round; }
    pre {
      position: relative; z-index: 1;
      margin: 0; padding: 12px 16px; font: 400 12px/20px "JetBrains Mono", "Cascadia Code", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; white-space: pre-wrap; overflow-wrap: anywhere;
      color: #f8fafc;
      background: linear-gradient(180deg, rgba(4, 5, 8, 0.42) 0%, rgba(3, 4, 7, 0.62) 100%);
      border-top: 1px solid rgba(255, 255, 255, 0.08);
    }
    .card.expanded pre, .card.expanded .note, .card.expanded .actions { animation: body-in 160ms var(--dsx-ease, cubic-bezier(0.23, 1, 0.32, 1)); }
    pre.output { color: rgba(226, 232, 240, 0.88); max-height: 300px; overflow-y: auto; overscroll-behavior: contain; }
    pre.diff, pre.content { max-height: 300px; overflow-y: auto; overscroll-behavior: contain; }
    pre.diff { padding: 8px 0; }
    .del, .add { display: grid; grid-template-columns: 20px 1fr; padding: 1px 16px 1px 14px; margin: 0; border-radius: 0; }
    .diff-mark { user-select: none; opacity: 0.78; font-weight: 600; }
    .diff-code { min-width: 0; }
    .del { color: #fda4af; background: rgba(244, 63, 94, 0.12); border-left: 2px solid rgba(251, 113, 133, 0.62); }
    .add { color: #6ee7b7; background: rgba(52, 211, 153, 0.12); border-left: 2px solid rgba(52, 211, 153, 0.62); }
    .note {
      position: relative; z-index: 1;
      padding: 8px 16px; font-size: 12px; line-height: 16px; color: rgba(226, 232, 240, 0.74);
      border-top: 1px solid rgba(255, 255, 255, 0.07); background: rgba(4, 5, 8, 0.28);
    }
    .actions {
      position: relative; z-index: 1;
      display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 10px 16px 12px;
      border-top: 1px solid rgba(255, 255, 255, 0.07);
      background: linear-gradient(180deg, rgba(255, 255, 255, 0.02) 0%, rgba(4, 5, 8, 0.34) 100%);
    }
    button {
      position: relative; overflow: hidden;
      display: inline-flex; align-items: center; justify-content: center;
      height: 30px; padding: 0 14px; border-radius: 999px;
      border: 1px solid rgba(255, 255, 255, 0.18);
      background: rgba(255, 255, 255, 0.09);
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.26);
      color: #f8fafc;
      font: inherit; font-weight: 500; font-size: 12px; line-height: 16px; cursor: pointer;
      transition: background-color 150ms var(--dsx-ease, cubic-bezier(0.23, 1, 0.32, 1)), border-color 150ms var(--dsx-ease, cubic-bezier(0.23, 1, 0.32, 1)), box-shadow 160ms var(--dsx-ease, cubic-bezier(0.23, 1, 0.32, 1)), color 150ms var(--dsx-ease, cubic-bezier(0.23, 1, 0.32, 1)), transform 140ms var(--dsx-ease, cubic-bezier(0.23, 1, 0.32, 1));
    }
    button:active { transform: scale(0.96); }
    button:focus-visible { outline: 2px solid #fde047; outline-offset: 2px; }
    button.primary {
      background: linear-gradient(135deg, #fef08a 0%, #fde047 38%, #f59e0b 100%);
      border-color: rgba(254, 249, 195, 0.65);
      color: #050608; font-weight: 600;
      box-shadow: inset 0 1px 1px rgba(255, 255, 255, 0.85), inset 0 -1px 1px rgba(180, 83, 9, 0.30), 0 6px 22px rgba(250, 204, 21, 0.36);
    }
    button.primary::after {
      content: ''; position: absolute; inset: 0; pointer-events: none;
      background: linear-gradient(110deg, transparent 26%, rgba(255, 255, 255, 0.65) 50%, transparent 74%);
      transform: translateX(-120%);
      transition: transform 320ms var(--dsx-ease, cubic-bezier(0.23, 1, 0.32, 1));
    }
    button.destructive {
      background: linear-gradient(135deg, #fb7185 0%, #f43f5e 55%, #e11d48 100%);
      border-color: rgba(255, 255, 255, 0.28);
      color: #ffffff; font-weight: 600;
      box-shadow: inset 0 1px 1px rgba(255, 255, 255, 0.45), 0 6px 18px rgba(244, 63, 94, 0.32);
    }
    button.quiet { margin-left: auto; border-color: transparent; background: transparent; box-shadow: none; font-weight: 400; color: rgba(226, 232, 240, 0.72); padding: 0 10px; }
    button.small { height: 24px; padding: 0 10px; border-radius: 999px; font-size: 12px; }
    button.icon { width: 26px; height: 26px; padding: 0; border: 0; background: transparent; box-shadow: none; border-radius: 999px; color: rgba(226, 232, 240, 0.72); }
    button.icon.copied { color: #fde047; animation: pop 180ms var(--dsx-ease, cubic-bezier(0.23, 1, 0.32, 1)); }
    @media (hover: hover) and (pointer: fine) {
      .card:hover {
        border-color: rgba(253, 224, 71, 0.32);
        box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.42), inset 0 -1px 0 rgba(253, 224, 71, 0.08), 0 18px 46px rgba(0, 0, 0, 0.48), 0 0 22px rgba(250, 204, 21, 0.10);
      }
      .card.awaiting:hover {
        border-color: rgba(253, 224, 71, 0.60);
        box-shadow: inset 0 1px 0 rgba(254, 249, 195, 0.56), inset 0 -1px 0 rgba(253, 224, 71, 0.14), 0 20px 50px rgba(0, 0, 0, 0.50), 0 0 34px rgba(250, 204, 21, 0.20);
      }
      .head.toggle:hover { color: #ffffff; background: rgba(255, 255, 255, 0.06); }
      button:hover { background: rgba(255, 255, 255, 0.16); border-color: rgba(255, 255, 255, 0.30); }
      button.primary:hover { box-shadow: inset 0 1px 1px rgba(255, 255, 255, 0.92), 0 8px 28px rgba(250, 204, 21, 0.52); }
      button.primary:hover::after { transform: translateX(120%); }
      button.destructive:hover { box-shadow: inset 0 1px 1px rgba(255, 255, 255, 0.56), 0 8px 24px rgba(244, 63, 94, 0.44); }
      button.quiet:hover { color: #fef08a; background: rgba(253, 224, 71, 0.10); border-color: transparent; }
      button.icon:hover { color: #ffffff; background: rgba(255, 255, 255, 0.10); }
    }
    .ok { color: #34d399; }
    .err { color: #fda4af; }
    .warn { color: #fde047; }
    .brand { color: #fde047; }
    .muted { color: rgba(203, 213, 225, 0.64); }
    .spin { animation: spin 750ms linear infinite; }
    @keyframes spin { to { transform: rotate(360deg); } }
    @keyframes sweep { from { transform: translateX(-100%); } to { transform: translateX(100%); } }
    @keyframes card-in { from { opacity: 0; transform: translateY(6px) scale(0.985); } to { opacity: 1; transform: none; } }
    @keyframes card-fade { from { opacity: 0; } to { opacity: 1; } }
    @keyframes body-in { from { opacity: 0; transform: translateY(3px); } to { opacity: 1; transform: none; } }
    @keyframes pop { 0% { transform: scale(0.88); } 100% { transform: scale(1); } }
    @media (prefers-reduced-motion: reduce) {
      :host { animation: card-fade 140ms ease; }
      .spin, .card.running::after, .card.writing::after { animation: none; }
      .card.running::after, .card.writing::after { transform: none; opacity: 0.45; }
      .card.expanded pre, .card.expanded .note, .card.expanded .actions { animation: card-fade 120ms ease; }
      .card, .head.toggle, .head svg.chev, button, button.primary::after { transition: none; }
      button.icon.copied { animation: none; }
    }
    @media (prefers-reduced-transparency: reduce) {
      .card, .card.awaiting, .card.running, .card.writing, .card.danger { background: #0a0b10; backdrop-filter: none; -webkit-backdrop-filter: none; }
    }
  `;

  let sharedSheet = null;
  function applyCardStyles(shadow) {
    if (typeof CSSStyleSheet === 'function' && 'adoptedStyleSheets' in shadow) {
      try {
        if (!sharedSheet) {
          sharedSheet = new CSSStyleSheet();
          sharedSheet.replaceSync(STYLES);
        }
        shadow.adoptedStyleSheets = [sharedSheet];
        return;
      } catch {
        sharedSheet = null;
      }
    }
    const style = document.createElement('style');
    style.textContent = STYLES;
    shadow.append(style);
  }

  function diffStats(tool) {
    if (!tool || (tool.kind !== 'edit' && tool.kind !== 'write') || !tool.command) return null;
    const countLines = (s) => (s ? s.split('\n').length : 0);
    if (tool.kind === 'write') {
      const add = countLines(tool.command);
      return add > 0 ? { add, del: 0 } : null;
    }
    const match = /<dsx:old>([\s\S]*?)<\/dsx:old>\s*<dsx:new>([\s\S]*?)<\/dsx:new>/.exec(tool.command);
    if (!match) return null;
    return { add: countLines(match[2]), del: countLines(match[1]) };
  }

  function kindBadge(tool) {
    const info = toolInfo(tool);
    if (!info.tag) return null;
    return el('span', { className: `kind-pill kind-${tool.kind || 'shell'}`, text: info.tag });
  }

  function diffSummaryNodes(tool) {
    const stats = diffStats(tool);
    if (!stats) return [];
    const nodes = [];
    if (stats.add > 0) nodes.push(el('span', { className: 'stat-add', text: `+${stats.add}` }));
    if (stats.del > 0) nodes.push(el('span', { className: 'stat-del', text: `-${stats.del}` }));
    return nodes;
  }

  // Best-effort labels for the approval card. They never replace reading the command.
  const DANGER_RULES = [
    [/\b(rm\s+(-\w*[rf]\w*\s+)+|rmdir\s+\/s|del\s+\/[sfq]|rd\s+\/s|remove-item\b.*-(recurse|force))/i, 'Deletes files'],
    [/\b(format(\.com)?\s+[a-z]:|diskpart|mkfs|dd\s+if=)/i, 'Can erase a disk'],
    [/(curl|wget|invoke-webrequest|iwr|irm)\b.*\|\s*(sudo\s+)?(sh|bash|zsh|iex|invoke-expression|python)/i, 'Runs code downloaded from the internet'],
    [/\b(shutdown|restart-computer|stop-computer|reboot)\b/i, 'Shuts down or restarts the computer'],
    [/\b(reg\s+(add|delete)|set-itemproperty\s+.*hk(lm|cu)|set-executionpolicy|sudo\s)/i, 'Changes system settings'],
    [/\bgit\s+(push\s+.*--force|reset\s+--hard|clean\s+-\w*f)/i, 'Can discard git work'],
  ];

  function dangerLabel(command) {
    const rule = DANGER_RULES.find(([pattern]) => pattern.test(command));
    return rule ? rule[1] : null;
  }

  function icon(name, className) {
    const wrapper = document.createElement('span');
    wrapper.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"${className ? ` class="${className}"` : ''}>${ICONS[name]}</svg>`;
    return wrapper.firstChild;
  }

  function el(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (key === 'className') node.className = value;
      else if (key === 'text') node.textContent = value;
      else if (key === 'dataset') Object.assign(node.dataset, value);
      else node.setAttribute(key, value);
    }
    for (const child of children) if (child) node.append(child);
    return node;
  }

  function formatDuration(ms) {
    if (ms < 1000) return `${Math.round(ms)} ms`;
    if (ms < 60000) return `${(ms / 1000).toFixed(1)} s`;
    const minutes = Math.floor(ms / 60000);
    return `${minutes} min ${Math.round((ms % 60000) / 1000)} s`;
  }

  function firstLine(command) {
    return (command || '').split('\n')[0];
  }

  function toolInfo(tool) {
    return TOOL_INFO[tool.kind] || TOOL_INFO.shell;
  }

  // The one-line summary of a tool call (paired beside kindBadge, so the kind label is not repeated).
  function toolTitle(tool) {
    if (tool.kind === 'mcp') return `${tool.attributes?.server || '?'}: ${tool.attributes?.tool || '?'}`;
    if (tool.kind === 'plan') return 'Plan';
    if (tool.kind === 'todo') {
      const text = root.DsxTodo ? root.DsxTodo.titleOf(root.DsxTodo.parseTodos(tool.command)) : 'Tasks';
      return text.replace(/^Tasks\s+/i, '') || text;
    }
    const { verb } = toolInfo(tool);
    if (!verb) return firstLine(tool.command);
    const subject = tool.kind === 'glob' || tool.kind === 'grep' ? firstLine(tool.command) : tool.path;
    return subject || verb;
  }

  function diffLines(prefix, className, text) {
    return text.split('\n').map((line) => el(
      'span',
      { className },
      el('span', { className: 'diff-mark', text: `${prefix} ` }),
      el('span', { className: 'diff-code', text: line }),
    ));
  }

  // The full request, as shown for approval and in an expanded card.
  function toolDetail(tool) {
    const location = tool.path ? `in ${tool.path}` : '';
    if (tool.kind === 'poll' || tool.kind === 'kill') {
      const job = tool.attributes?.id || tool.job || '';
      const wait = tool.kind === 'poll' && tool.attributes?.wait ? `, waiting up to ${tool.attributes.wait}s for new output` : '';
      return el('pre', { text: `${tool.kind === 'poll' ? 'Read' : 'Stop'} background job ${job || '(unknown)'}${wait}` });
    }
    if (tool.kind === 'shell' && tool.attributes?.background === 'true') {
      return el('pre', { text: `${tool.command}\n\n[background]` });
    }
    switch (tool.kind) {
      case 'mcp': {
        // The arguments, laid out so they can be read before the call is approved.
        let shown = tool.command || '';
        try {
          if (shown.trim()) shown = JSON.stringify(JSON.parse(shown), null, 2);
        } catch {
          // Not valid JSON: the host will say so, and the text is shown as it is.
        }
        return el('pre', { text: `${tool.attributes?.server || '?'} › ${tool.attributes?.tool || '?'}\n${shown || '(no arguments)'}` });
      }
      case 'write':
        return el('pre', { className: 'content', text: tool.command });
      case 'edit': {
        const match = /<dsx:old>([\s\S]*?)<\/dsx:old>\s*<dsx:new>([\s\S]*?)<\/dsx:new>/.exec(tool.command);
        if (!match) return el('pre', { text: tool.command });
        return el('pre', { className: 'diff' }, ...diffLines('-', 'del', match[1]), ...diffLines('+', 'add', match[2]));
      }
      case 'read':
        return el('pre', { text: tool.path });
      case 'plan':
        return el('pre', { className: 'content', text: tool.command });
      case 'todo':
        return el('pre', { text: tool.command || '(empty list)' });
      case 'glob':
      case 'grep':
        return el('pre', { text: [tool.command, location].filter(Boolean).join('\n') });
      default:
        return el('pre', { text: tool.command });
    }
  }

  // Builds the parts of a finished card that depend on how the command ended.
  const OUTCOMES = {
    ok: (t) => ({
      iconName: 'check',
      iconClass: 'ok',
      meta: t.kind === 'shell' && t.attributes?.background === 'true'
        ? [el('span', { text: t.job ? `background ${t.job}` : 'running in background' })]
        : t.kind === 'poll'
          ? [el('span', { text: t.jobRunning ? 'job still running' : 'job finished' })]
          : t.kind === 'shell'
            ? [el('span', { text: 'exit 0' })]
            : [],
    }),
    running: () => ({ iconName: 'spinner', iconClass: 'spin brand', meta: [el('span', { text: 'still running' })] }),
    failed: (t) => ({ iconName: 'x', iconClass: 'err', meta: [el('span', { className: 'err', text: t.kind === 'shell' ? `exit ${t.code}` : 'failed' })] }),
    timeout: () => ({ iconName: 'clock', iconClass: 'warn', meta: [el('span', { className: 'warn', text: 'timed out' })] }),
    stopped: () => ({ iconName: 'stop', iconClass: 'muted', meta: [el('span', { text: 'stopped' })] }),
    spawn_error: () => ({ iconName: 'x', iconClass: 'err', meta: [el('span', { className: 'err', text: "couldn't start" })] }),
    rejected: () => ({ iconName: 'ban', iconClass: 'muted', struck: true, meta: [el('span', { text: 'rejected' })] }),
    interrupted: () => ({ iconName: 'x', iconClass: 'muted', meta: [el('span', { text: 'interrupted' })] }),
    // A call the tab already ran, read back out of the transcript. It is not a failure: before this it was labelled
    // "interrupted", which made every past call in a reloaded chat look like the model had stopped halfway.
    replayed: () => ({ iconName: 'clock', iconClass: 'muted', meta: [el('span', { text: 'from history' })] }),
    cancelled: () => ({ iconName: 'ban', iconClass: 'muted', meta: [el('span', { text: 'cancelled' })] }),
  };

  function createCardStore({ onAction, onUpdate, onRunningHost } = {}) {
    const tools = new Map();
    const successors = new Map();
    const hosts = new Map();
    let ticker = null;

    function act(action, id, event) {
      // Page scripts can only produce untrusted events.
      if (!event.isTrusted) return;
      onAction(action, id);
    }

    function button(label, action, id, className) {
      const node = el('button', { type: 'button', text: label, className: className || '', dataset: { action } });
      node.addEventListener('click', (event) => {
        event.stopPropagation();
        act(action, id, event);
      });
      return node;
    }

    function renderWriting(tool) {
      const isShell = tool.kind === 'shell';
      const label = isShell ? 'Writing command…' : tool.kind === 'mcp' ? 'Writing MCP call…' : tool.kind === 'plan' ? 'Writing the plan…' : tool.kind === 'todo' ? 'Updating the task list…' : `${toolInfo(tool).verb} ${tool.path}…`.replace(/ …$/, '…');
      return el(
        'div',
        { className: 'card writing' },
        el('div', { className: 'head' }, icon('spinner', 'spin brand'), el('span', { className: 'title', text: label })),
        (isShell || tool.kind === 'write' || tool.kind === 'plan') && tool.command ? el('pre', { className: 'content', text: tool.command, dataset: { follow: '1' } }) : null,
      );
    }

    // The plan asks for more than a yes: the user also says how the work that follows is to be approved.
    function renderPlanApproval(tool) {
      return el(
        'div',
        { className: 'card awaiting' },
        el('div', { className: 'head' }, icon('list', 'brand'), el('span', { className: 'title', text: 'Approve this plan?' }), el('span', { className: 'meta', text: 'plan mode' })),
        toolDetail(tool),
        el('div', { className: 'note', text: 'Nothing has been changed. Approving ends plan mode and the model starts the work.' }),
        el(
          'div',
          { className: 'actions' },
          button('Approve, ask for each change', 'plan-approve-ask', tool.id, 'primary'),
          button('Approve, edit the workspace freely', 'plan-approve-workspace', tool.id),
          button('Keep planning', 'reject', tool.id),
        ),
      );
    }

    function renderApproval(tool) {
      if (tool.kind === 'plan') return renderPlanApproval(tool);
      const info = toolInfo(tool);
      const danger = tool.kind === 'shell' ? dangerLabel(tool.command) : null;
      const location = tool.kind === 'shell' ? [tool.shell, tool.cwd].filter(Boolean).join(' · ') : tool.cwd;
      return el(
        'div',
        { className: danger ? 'card danger' : 'card awaiting' },
        el(
          'div',
          { className: 'head' },
          danger ? icon('alert', 'err') : icon(info.icon, 'brand'),
          kindBadge(tool),
          el('span', { className: 'title', text: danger || info.question }),
          ...diffSummaryNodes(tool),
          location ? el('span', { className: 'meta', text: location }) : null,
        ),
        toolDetail(tool),
        tool.pausedReason ? el('div', { className: 'note', text: tool.pausedReason }) : null,
        el(
          'div',
          { className: 'actions' },
          button(danger ? 'Run anyway' : info.action, 'run', tool.id, danger ? 'destructive' : 'primary'),
          button('Reject', 'reject', tool.id),
          danger || tool.noAlwaysAllow ? null : button('Always allow in this chat', 'allow-chat', tool.id, 'quiet'),
        ),
      );
    }

    // Waiting its turn behind an earlier call in the same reply. No buttons: nothing is being
    // asked of the user here, it just has not started yet.
    function renderQueued(tool) {
      return el(
        'div',
        { className: 'card' },
        el(
          'div',
          { className: 'head' },
          icon('spinner', 'spin muted'),
          kindBadge(tool),
          el('span', { className: 'title mono', text: toolTitle(tool) }),
          el('span', { className: 'meta', text: 'queued' }),
        ),
      );
    }

    function renderRunning(tool) {
      const elapsed = el('span', { text: formatDuration(Date.now() - tool.startedAt), dataset: { elapsed: '' } });
      const output = el('pre', { className: 'output', text: tool.output || '', dataset: { live: '' } });
      output.hidden = !tool.output;
      return el(
        'div',
        { className: 'card running' },
        el(
          'div',
          { className: 'head' },
          icon('spinner', 'spin brand'),
          kindBadge(tool),
          el('span', { className: 'title mono', text: toolTitle(tool) }),
          el('span', { className: 'meta' }, tool.autoRun ? el('span', { text: 'auto' }) : null, elapsed, button('Stop', 'stop', tool.id, 'small')),
        ),
        output,
      );
    }

    function renderNoHost(tool) {
      const needsReload = tool.hostProblem === 'reload';
      return el(
        'div',
        { className: 'card' },
        el(
          'div',
          { className: 'head' },
          needsReload ? icon('plug', 'warn') : icon('spinner', 'spin warn'),
          el('span', { className: 'title', text: needsReload ? 'Reload this page to run this command' : 'Connecting to the shell host…' }),
          el('span', { className: 'meta' }, needsReload ? null : button('Retry', 'retry', tool.id, 'small'), button('Reject', 'reject', tool.id, 'small')),
        ),
        toolDetail(tool),
        el('div', {
          className: 'note',
          text: needsReload
            ? 'The extension was updated, so this page lost its connection to it.'
            : 'It runs as soon as the host connects. If this stays here, run node host/install.js and restart your browser.',
        }),
      );
    }

    function renderFinished(tool) {
      const outcome = (OUTCOMES[tool.status] || OUTCOMES.interrupted)(tool);
      const copy = el('button', { type: 'button', className: 'icon', 'aria-label': 'Copy output', dataset: { action: 'copy' } }, icon('copy'));
      copy.addEventListener('click', (event) => {
        event.stopPropagation();
        if (!event.isTrusted) return;
        navigator.clipboard.writeText(tool.output || tool.command).then(() => {
          copy.classList?.add('copied');
          copy.replaceChildren?.(icon('check'));
          setTimeout(() => {
            if (!copy.isConnected) return;
            copy.classList?.remove('copied');
            copy.replaceChildren?.(icon('copy'));
          }, 1400);
        }).catch(() => {});
      });
      const head = el(
        'div',
        { className: 'head toggle', role: 'button', tabindex: '0', 'aria-expanded': String(Boolean(tool.expanded)), dataset: { action: 'toggle' } },
        icon(outcome.iconName, outcome.iconClass),
        kindBadge(tool),
        el('span', { className: `title mono${outcome.struck ? ' struck' : ''}`, text: toolTitle(tool) }),
        el(
          'span',
          { className: 'meta' },
          ...diffSummaryNodes(tool),
          ...outcome.meta,
          tool.autoRun ? el('span', { text: 'auto' }) : null,
          tool.attaching ? el('span', { text: 'attaching…' }) : tool.durationMs ? el('span', { text: formatDuration(tool.durationMs) }) : null,
          icon('chevronRight', 'chev'),
        ),
      );
      const toggle = () => {
        const tree = head.getRootNode();
        const restoreFocus = tree.activeElement === head;
        tool.expanded = !tool.expanded;
        refresh(tool.id);
        if (restoreFocus) tree.querySelector('[data-action="toggle"]')?.focus({ preventScroll: true });
      };
      head.addEventListener('click', toggle);
      head.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          toggle();
        }
      });
      // Copy must be a sibling: nested interactive controls confuse keyboards and screen readers.
      const header = el('div', { className: 'finished-head' }, head, tool.expanded ? copy : null);
      const card = el('div', { className: tool.expanded ? 'card expanded' : 'card' }, header);
      if (tool.expanded) {
        if (tool.kind === 'write' || tool.kind === 'edit' || tool.kind === 'mcp' || tool.kind === 'plan' || tool.kind === 'todo') {
          card.append(toolDetail(tool));
        } else if (tool.kind === 'shell' && (tool.command.includes('\n') || tool.cwd)) {
          card.append(el('pre', { text: tool.cwd ? `# ${tool.cwd}\n${tool.command}` : tool.command }));
        }
        // The answer to a plan is a sentence for the model, not output, so the plan alone is shown.
        const body = tool.kind === 'plan' || tool.kind === 'todo' ? '' : tool.error || tool.output;
        if (body) card.append(el('pre', { className: 'output', text: body }));
        else if (tool.kind === 'todo') { /* the list above is all there is to show */ }
        else if (tool.kind !== 'plan') card.append(el('div', { className: 'note', text: tool.status === 'rejected' ? 'This command did not run' : 'No output' }));
        else card.append(el('div', { className: 'note', text: tool.status === 'ok' ? 'Approved' : tool.status === 'rejected' ? 'Not approved: the model was told to revise the plan' : 'This plan was not acted on' }));
        if (tool.truncated) card.append(el('div', { className: 'note', text: 'Long output: the model received a shortened version' }));
      }
      // What a button on this card did, in the card, because a card action has no line to report into.
      if (tool.actionNote) card.append(el('div', { className: 'note', text: tool.actionNote }));
      if (tool.pausedReason) card.append(el('div', { className: 'note', text: tool.pausedReason }));
      const canPutBack = Boolean(tool.checkpoint) && (tool.kind === 'write' || tool.kind === 'edit') && !tool.undone;
      const canRetry = tool.status === 'interrupted';
      if (canPutBack || canRetry) {
        card.append(
          el(
            'div',
            { className: 'actions' },
            canPutBack ? button('Put back', 'put-back', tool.id, 'small') : null,
            canRetry ? button('Run again', 'retry-blocked', tool.id, 'small') : null,
          ),
        );
      }
      if (tool.sendFailed) {
        card.append(
          el(
            'div',
            { className: 'actions' },
            el('span', { className: 'muted', text: "Couldn't send this result to the model" }),
            button('Send again', 'resend', tool.id, 'small'),
          ),
        );
      }
      return card;
    }

    function render(tool) {
      if (!tool) return el('div', { className: 'card' }, el('div', { className: 'head' }, icon('terminal', 'muted'), el('span', { className: 'title', text: 'Shell command' })));
      switch (tool.status) {
        case 'writing':
          return renderWriting(tool);
        case 'awaiting':
          return renderApproval(tool);
        case 'queued':
          return renderQueued(tool);
        case 'running':
          return renderRunning(tool);
        case 'no-host':
          return renderNoHost(tool);
        default:
          return renderFinished(tool);
      }
    }

    // Every scrollable box in a card, in the order they are drawn.
    const SCROLLERS = 'pre.output, pre.content, pre.diff';

    // The card is rebuilt whenever it changes, and a rebuilt box starts at its top. While a file is
    // being written that happened on every token, so the box could never be scrolled. Each box keeps
    // the place it was left at, and one that was at the end keeps following the end.
    function paint(id, shadow) {
      const before = [...shadow.querySelectorAll(SCROLLERS)].map((box) => ({
        atBottom: box.scrollHeight - box.scrollTop - box.clientHeight < 24,
        top: box.scrollTop,
      }));
      shadow.querySelector('.card')?.remove();
      shadow.append(render(tools.get(id)));
      shadow.querySelectorAll(SCROLLERS).forEach((box, index) => {
        const was = before[index];
        // A box seen for the first time shows its end while it is still being filled.
        const follow = was ? was.atBottom : box.hasAttribute('data-live') || box.dataset.follow === '1';
        box.scrollTop = follow ? box.scrollHeight : (was ? was.top : 0);
      });
    }

    // What a card visibly depends on. Rebuilding only when this changes keeps buttons in place: a
    // button replaced between mouse down and mouse up would silently lose the click.
    function renderKey(tool) {
      if (!tool) return '';
      const running = tool.status === 'running';
      return JSON.stringify([
        tool.status,
        tool.kind,
        tool.path,
        // While a call is being written its text grows by the token. That is added in place (see
        // syncWriting), because rebuilding the card under the mouse breaks scrolling it.
        tool.status === 'writing' ? Boolean(tool.command) : tool.command,
        tool.code,
        tool.durationMs,
        tool.expanded,
        tool.pausedReason,
        tool.sendFailed,
        tool.checkpoint,
        tool.undone,
        tool.actionNote,
        tool.truncated,
        tool.autoRun,
        tool.error,
        tool.hostProblem,
        tool.job,
        tool.jobRunning,
        running ? null : [tool.output, tool.shell, tool.cwd],
      ]);
    }

    // Adds the newly written text to the box that is already on screen, leaving the scroll alone
    // unless the box was showing its end.
    function syncWriting(tool, shadow) {
      const box = shadow.querySelector('pre.content');
      const text = tool.command || '';
      if (!box || box.textContent === text) return;
      const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 24;
      const top = box.scrollTop;
      const shown = box.textContent;
      if (box.firstChild && text.startsWith(shown)) box.firstChild.appendData(text.slice(shown.length));
      else box.textContent = text;
      box.scrollTop = atBottom ? box.scrollHeight : top;
    }

    function refresh(id) {
      const tool = tools.get(id);
      const key = renderKey(tool);
      const current = hosts.get(id) || [];
      const alive = [];
      for (const entry of current) {
        if (!entry.host.isConnected) continue;
        alive.push(entry);
        if (entry.key !== key) {
          paint(id, entry.shadow);
          entry.key = key;
        } else if (tool && tool.status === 'writing') {
          syncWriting(tool, entry.shadow);
        }
      }
      if (alive.length !== current.length) {
        if (alive.length) hosts.set(id, alive);
        else hosts.delete(id);
      }
      updateTicker();
    }

    function updateTicker() {
      const anyRunning = [...tools.values()].some((tool) => tool.status === 'running');
      if (anyRunning && !ticker) {
        ticker = setInterval(() => {
          if (typeof document !== 'undefined' && document.hidden) return;
          for (const tool of tools.values()) {
            if (tool.status !== 'running') continue;
            for (const entry of hosts.get(tool.id) || []) {
              if (!entry.host.isConnected) continue;
              const label = entry.shadow.querySelector('[data-elapsed]');
              if (label) label.textContent = formatDuration(Date.now() - tool.startedAt);
            }
          }
        }, 250);
      } else if (!anyRunning && ticker) {
        clearInterval(ticker);
        ticker = null;
      }
    }

    // Virtual scrolling destroys message DOM, so a card can be mounted many times for one tool.
    function mount(block, id) {
      while (successors.has(id)) id = successors.get(id);
      const host = document.createElement('dsx-card');
      const shadow = host.attachShadow({ mode: 'closed' });
      applyCardStyles(shadow);
      paint(id, shadow);
      block.append(host);
      const entries = (hosts.get(id) || []).filter((entry) => entry.host.isConnected);
      entries.push({ host, shadow, key: renderKey(tools.get(id)) });
      hosts.set(id, entries);
      const tool = tools.get(id);
      if (tool?.status === 'running') {
        try { onRunningHost?.(host, tool); } catch {}
      }
    }

    return {
      linkRetry(previous, next) {
        successors.set(previous, next);
        const entries = hosts.get(previous) || [];
        hosts.delete(previous);
        hosts.set(next, [...(hosts.get(next) || []), ...entries]);
        refresh(next);
      },
      get: (id) => tools.get(id),
      list: () => [...tools.values()],
      set(id, fields) {
        const prev = tools.get(id);
        const tool = { id, ...(prev || {}), ...fields };
        tools.set(id, tool);
        refresh(id);
        try { if (onUpdate) onUpdate(tool, fields); } catch {}
        if (tool.status === 'running' && (fields.status === 'running' || prev?.status !== 'running')) {
          const connected = (hosts.get(id) || []).filter((entry) => entry.host.isConnected);
          const host = connected[connected.length - 1]?.host;
          if (host) {
            try { onRunningHost?.(host, tool); } catch {}
          }
        }
        return tool;
      },
      appendOutput(id, data) {
        const tool = tools.get(id);
        if (!tool) return;
        tool.output = (tool.output || '') + data;
        let runningHost = null;
        for (const entry of hosts.get(id) || []) {
          if (entry.host.isConnected) runningHost = entry.host;
          const live = entry.shadow.querySelector('[data-live]');
          if (!live) continue;
          const atBottom = live.scrollHeight - live.scrollTop - live.clientHeight < 24;
          live.hidden = false;
          live.append(data);
          if (atBottom) live.scrollTop = live.scrollHeight;
        }
        if (tool.status === 'running' && runningHost) {
          try { onRunningHost?.(runningHost, tool); } catch {}
        }
      },
      mount,
      refreshAll() {
        for (const id of tools.keys()) refresh(id);
      },
    };
  }

  root.DsxCards = { createCardStore, dangerLabel };
})(globalThis);
