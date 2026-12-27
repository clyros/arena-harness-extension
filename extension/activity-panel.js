(function (root) {
  'use strict';

  const instances = new WeakMap();

  const STYLES = [
    ':host{position:fixed;right:calc(16px + var(--dsx-terminal-width, 0px));bottom:16px;z-index:2147483600;width:auto;max-width:min(336px,calc(100vw - var(--dsx-terminal-width, 0px) - 32px));font:400 12px/16px var(--ds-font-family-sans,"SF Pro Text","Geist","Inter",system-ui,-apple-system,"Segoe UI",sans-serif);color:var(--os-ivory,var(--dsw-alias-label-primary,#f5f7ff));color-scheme:dark}',
    '*{box-sizing:border-box}',
    'details{position:relative;overflow:hidden;background:var(--dsx-glass-surface,linear-gradient(168deg,rgba(255,255,255,0.11) 0%,rgba(16,20,34,0.42) 48%,rgba(8,10,18,0.56) 100%));backdrop-filter:var(--dsx-glass-blur,blur(30px) saturate(200%));-webkit-backdrop-filter:var(--dsx-glass-blur,blur(30px) saturate(200%));border:1px solid var(--os-line,rgba(255,255,255,0.18));border-radius:999px;padding:0;box-shadow:var(--dsx-glass-rim,inset 0 1px 0 rgba(255,255,255,0.28),inset 0 -1px 0 rgba(255,255,255,0.06)),0 12px 32px rgba(0,0,0,0.52);transition:border-color 160ms var(--dsx-ease,cubic-bezier(0.23,1,0.32,1)),box-shadow 180ms var(--dsx-ease,cubic-bezier(0.23,1,0.32,1))}',
    'details[open],details.has-attention{border-color:var(--os-line,rgba(255,255,255,0.22))}',
    '@media(hover:hover) and (pointer:fine){details:hover{border-color:var(--os-focus,rgba(255,255,255,0.30));box-shadow:var(--dsx-stats-hover-shadow,inset 0 1px 0 rgba(255,255,255,0.36),0 14px 36px rgba(0,0,0,0.58))}}',
    'details.has-attention{background:radial-gradient(150px 60px at 0% 50%,rgba(229,183,109,0.22),transparent 72%),var(--os-surface,linear-gradient(168deg,rgba(255,255,255,0.10) 0%,rgba(16,20,34,0.46) 48%,rgba(8,10,18,0.60) 100%));border-color:var(--os-focus,rgba(253,224,71,0.40));box-shadow:inset 0 1px 0 rgba(255,255,255,0.30),0 12px 32px rgba(0,0,0,0.56)}',
    'details[open]{width:min(332px,calc(100vw - var(--dsx-terminal-width, 0px) - 32px));border-radius:20px;padding:14px;background:var(--dsx-glass-elevated,linear-gradient(168deg,rgba(255,255,255,0.12) 0%,rgba(16,20,34,0.60) 48%,rgba(8,11,20,0.70) 100%))}',
    'summary{list-style:none;cursor:pointer;display:flex;align-items:center;gap:8px;min-height:34px;padding:8px 14px;font-weight:500;font-size:12px;line-height:16px;font-variant-numeric:tabular-nums;white-space:nowrap;user-select:none;color:var(--os-ivory,var(--dsw-alias-label-primary,#f5f7ff));transition:color 140ms ease}',
    '@media(hover:hover) and (pointer:fine){summary:hover{color:var(--os-ivory,#ffffff)}}',
    'summary::-webkit-details-marker{display:none}',
    'summary::before{content:"";width:7px;height:7px;flex:none;border-radius:50%;background:var(--dsw-alias-state-success-primary,#34d399);box-shadow:0 0 10px currentColor;color:var(--dsw-alias-state-success-primary,#34d399);transition:background-color 180ms ease}',
    'details.active summary::before{background:var(--dsw-alias-brand-primary,#38bdf8);color:var(--dsw-alias-brand-primary,#38bdf8);animation:dot-breathe 1.6s var(--dsx-ease-in-out,cubic-bezier(0.77,0,0.175,1)) infinite}',
    'details.has-attention summary::before{background:var(--dsx-warn-primary,#fde047);color:var(--dsx-warn-primary,#fde047);animation:dot-breathe 1.8s var(--dsx-ease-in-out,cubic-bezier(0.77,0,0.175,1)) infinite}',
    'details[open] summary{min-height:0;padding:0 0 10px;border-bottom:1px solid var(--os-line,rgba(255,255,255,0.12));font-weight:500;color:var(--os-ivory,var(--dsw-alias-label-primary,#f5f7ff))}',
    'summary.attention{color:#fef08a}',
    'details[open] .stage,details[open] .elapsed,details[open] .counts,details[open] ol,details[open] .footnote{animation:panel-body-in 160ms var(--dsx-ease,cubic-bezier(0.23,1,0.32,1))}',
    '.stage{margin:10px 0 4px;font-size:13px;line-height:20px;font-weight:500;color:var(--os-ivory,var(--dsw-alias-label-primary,#f5f7ff))}',
    '.elapsed{display:block;color:var(--os-muted,var(--dsw-alias-label-tertiary,rgba(186,198,228,0.68)));font:400 12px/16px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-variant-numeric:tabular-nums}',
    '.counts{display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin:10px 0}',
    '.metric{display:flex;flex-direction:column;align-items:center;padding:8px 4px;border-radius:12px;background:var(--os-chip,rgba(255,255,255,0.05));border:1px solid var(--os-line,rgba(255,255,255,0.10));box-shadow:inset 0 1px 0 rgba(255,255,255,0.16)}',
    '.metric.has-val{border-color:var(--os-focus,rgba(125,211,252,0.38));background:var(--dsx-activity-has-val,radial-gradient(60px 40px at 50% 0%,rgba(56,189,248,0.28),transparent 75%),rgba(14,20,34,0.85))}',
    '.metric.has-warn{border-color:rgba(229,183,109,0.44);background:var(--dsx-activity-has-warn,radial-gradient(60px 40px at 50% 0%,rgba(253,224,71,0.26),transparent 75%),rgba(22,18,10,0.85))}',
    '.metric-val{font:600 14px/18px "JetBrains Mono",ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-variant-numeric:tabular-nums;color:var(--os-ivory,var(--dsw-alias-label-primary,#f5f7ff))}',
    '.metric-key{margin-top:2px;font-size:10px;line-height:12px;font-weight:500;letter-spacing:0.04em;text-transform:uppercase;color:var(--os-muted,var(--dsw-alias-label-tertiary,rgba(186,198,228,0.72)))}',
    'ol{margin:8px 0;padding-left:16px;max-height:110px;overflow:auto;font:400 12px/16px "JetBrains Mono",ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-variant-numeric:tabular-nums;color:var(--os-muted,var(--dsw-alias-label-tertiary,rgba(186,198,228,0.72)));scrollbar-width:thin}',
    'li{padding:2px 0}',
    '.footnote{display:block;color:var(--os-muted,var(--dsw-alias-label-tertiary,rgba(186,198,228,0.64)));font-size:11px;line-height:15px}',
    '@keyframes dot-breathe{0%,100%{transform:scale(1);opacity:1}50%{transform:scale(1.35);opacity:0.55}}',
    '@keyframes panel-body-in{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:none}}',
    '@keyframes panel-fade{from{opacity:0}to{opacity:1}}',
    '@media(prefers-reduced-motion:reduce){details,summary,summary::before{transition:none}details.active summary::before,details.has-attention summary::before{animation:none}details[open] .stage,details[open] .elapsed,details[open] .counts,details[open] ol,details[open] .footnote{animation:panel-fade 120ms ease}}',
    '@media(prefers-reduced-transparency:reduce){details,details[open]{background:var(--os-surface,#0c0e14);backdrop-filter:none;-webkit-backdrop-filter:none}}',
  ].join('');

  function cornerDock(doc) {
    if (typeof doc.getElementById !== 'function' || !doc.body) return doc.body;
    let dock = doc.getElementById('dsx-corner-dock');
    if (!dock) {
      dock = doc.createElement('dsx-corner-dock');
      dock.id = 'dsx-corner-dock';
      if (dock.style) {
        dock.style.cssText = 'position:fixed;right:calc(16px + var(--dsx-terminal-width, 0px));bottom:16px;z-index:2147483645;display:flex;flex-direction:column-reverse;align-items:flex-end;gap:10px;pointer-events:none;max-width:calc(100vw - var(--dsx-terminal-width, 0px) - 32px);max-height:calc(100vh - 32px);';
      }
      doc.body.appendChild(dock);
    }
    return dock;
  }

  function createActivityPanel({ document: doc = root.document, getScope = () => root.location.pathname + root.location.hash } = {}) {
    if (instances.has(doc)) return instances.get(doc);
    const model = root.DsxActivityState.createActivityState();
    const host = doc.createElement('dsx-activity');
    host.id = 'dsx-activity';
    const shadow = host.attachShadow({ mode: 'closed' });

    function node(tag, parent, text, className) {
      const el = doc.createElement(tag);
      if (className) el.className = className;
      if (text) el.textContent = text;
      if (parent) parent.appendChild(el);
      return el;
    }

    const style = node('style', shadow);
    style.textContent = STYLES;
    const details = node('details', shadow);
    const summary = node('summary', details, 'Harness activity');
    const stage = node('p', details, '', 'stage');
    stage.setAttribute('role', 'status');
    stage.setAttribute('aria-live', 'polite');
    const elapsed = node('small', details, '', 'elapsed');
    elapsed.setAttribute('aria-hidden', 'true');
    const counts = node('div', details, '', 'counts');
    const metrics = [
      ['running', 'Run'],
      ['approval', 'Ask'],
      ['queued', 'Queue'],
      ['sending', 'Send'],
    ].map(([key, label]) => {
      const box = node('div', counts, '', 'metric');
      const val = node('span', box, '0', 'metric-val');
      node('span', box, label, 'metric-key');
      return { key, box, val };
    });
    const list = node('ol', details);
    node('small', details, 'Observed client events, not a progress estimate', 'footnote');

    let revision = -1;
    let lastUiKey = '';
    let dead = false;
    let suspended = false;
    let timer = null;

    function render(force = false) {
      if (dead || suspended) return;
      model.setScope(getScope());
      const s = model.snapshot();
      const dockParent = cornerDock(doc);
      if (dockParent && !host.isConnected) {
        if (dockParent !== doc.body && host.style) {
          host.style.cssText = 'position:static;pointer-events:auto;order:1;width:auto;max-width:100%;';
        }
        dockParent.appendChild(host);
      }
      const isOpen = details.open === true;
      const elapsedSec = isOpen ? Math.floor(s.elapsedMs / 1000) : -1;
      const c = s.counts;
      const activeCount = c.running + c.approval + c.queued + c.sending;
      const uiKey = `${s.revision}|${s.title}|${s.attention}|${isOpen}|${elapsedSec}|${activeCount}`;
      if (!force && uiKey === lastUiKey) return;
      lastUiKey = uiKey;

      const summarySuffix = !isOpen && activeCount > 0 ? ` (${activeCount})` : '';
      const summaryText = `Harness · ${s.title}${summarySuffix}`;
      if (summary.textContent !== summaryText) summary.textContent = summaryText;
      summary.className = s.attention ? 'attention' : '';
      details.className = [s.attention ? 'has-attention' : '', activeCount > 0 ? 'active' : ''].filter(Boolean).join(' ');

      // Skip updating inner drawer nodes while collapsed so background turns cost near-zero DOM churn.
      if (!isOpen && revision === s.revision) return;
      if (stage.textContent !== s.title) stage.textContent = s.title;
      const elapsedText = `${Math.floor(s.elapsedMs / 1000)}s in this stage`;
      if (elapsed.textContent !== elapsedText) elapsed.textContent = elapsedText;
      const countsText = `${c.running} running · ${c.approval} approval · ${c.queued} queued · ${c.sending} sending`;
      counts.setAttribute('aria-label', countsText);
      for (const metric of metrics) {
        const n = c[metric.key] || 0;
        const text = String(n);
        if (metric.val.textContent !== text) metric.val.textContent = text;
        const cls = n > 0 ? (metric.key === 'approval' ? 'metric has-warn' : 'metric has-val') : 'metric';
        if (metric.box.className !== cls) metric.box.className = cls;
      }
      if (revision !== s.revision) {
        revision = s.revision;
        list.textContent = '';
        for (const entry of s.history) node('li', list, `${new Date(entry.at).toLocaleTimeString()} · ${entry.label}`);
      }
    }

    if (typeof details.addEventListener === 'function') {
      details.addEventListener('toggle', () => render(true));
    }
    function stopTimer() {
      if (timer !== null) root.clearInterval(timer);
      timer = null;
    }
    function startTimer() {
      if (!dead && !suspended && timer === null) timer = root.setInterval(render, 1000);
    }
    function onPageHide(event) {
      if (event.persisted) {
        // A cached document keeps the existing content-script reference and drawer.
        suspended = true;
        stopTimer();
      } else {
        api.destroy();
      }
    }
    function onPageShow(event) {
      if (!event.persisted || dead || !suspended) return;
      suspended = false;
      render(true);
      startTimer();
    }
    const api = {
      event(e) { if (dead) return; model.setScope(getScope()); model.event(e); render(true); },
      tool(id, status) { if (dead) return; model.setScope(getScope()); model.tool(id, status); render(true); },
      destroy() {
        if (dead) return;
        dead = true;
        stopTimer();
        root.removeEventListener?.('pagehide', onPageHide);
        root.removeEventListener?.('pageshow', onPageShow);
        host.remove();
        instances.delete(doc);
      },
      snapshot: () => model.snapshot(),
    };
    instances.set(doc, api);
    root.addEventListener?.('pagehide', onPageHide);
    root.addEventListener?.('pageshow', onPageShow);
    startTimer();
    render(true);
    return api;
  }

  root.DsxActivityPanel = { createActivityPanel };
})(globalThis);
