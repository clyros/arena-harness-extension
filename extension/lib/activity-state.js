(function (root) {
  'use strict';
  function createActivityState({ now = () => Date.now(), limit = 30 } = {}) {
    let scope = '',
      tools = new Map(),
      history = [],
      stream = false,
      notice = '',
      wait = '',
      last = 'Idle',
      since = now(),
      signature = '',
      revision = 0;
    const labels = {
      writing: 'Reading tool request',
      queued: 'Tool queued',
      awaiting: 'Approval needed',
      running: 'Tool running',
      'no-host': 'Host unavailable',
      result: 'Result queued',
      sending: 'Sending result',
      delivered: 'Result delivered',
      failed: 'Delivery unconfirmed',
      cancelled: 'Tool cancelled',
    };
    function record(label) {
      if (history[0]?.label === label) return;
      history.unshift({ at: now(), label });
      history = history.slice(0, limit);
      revision++;
    }
    function reset(key) {
      scope = key;
      tools.clear();
      history = [];
      stream = false;
      notice = '';
      wait = '';
      last = 'Idle';
      signature = '';
      since = now();
      revision++;
    }
    function trim() {
      while (tools.size > 256) {
        const key = [...tools].find(([, v]) => ['delivered', 'cancelled'].includes(v));
        if (!key) break;
        tools.delete(key[0]);
      }
    }
    function snapshot() {
      const counts = { running: 0, approval: 0, queued: 0, sending: 0, delivered: 0, failed: 0 };
      for (const state of tools.values()) {
        if (state === 'running') counts.running++;
        if (state === 'awaiting') counts.approval++;
        if (['result', 'queued', 'writing'].includes(state)) counts.queued++;
        if (state === 'sending') counts.sending++;
        if (state === 'delivered') counts.delivered++;
        if (state === 'failed') counts.failed++;
      }
      let title =
        notice ||
        (counts.failed
          ? 'Delivery needs attention'
          : counts.approval
            ? 'Waiting for approval'
            : counts.running
              ? 'Tool running'
              : wait ||
                (counts.sending ? 'Sending result' : null) ||
                (stream
                  ? counts.queued
                    ? 'Waiting for agent stream to settle'
                    : 'Agent responding'
                  : counts.queued
                    ? 'Result / tool queued'
                    : last));
      const key = title;
      if (signature !== key) {
        signature = key;
        since = now();
      }
      return {
        title,
        counts,
        history: history.map((x) => ({ ...x })),
        elapsedMs: Math.max(0, now() - since),
        since,
        revision,
        scope,
        attention: !!notice || counts.failed > 0 || counts.approval > 0,
      };
    }
    function changed(label) {
      last = label;
      record(label);
      return snapshot();
    }
    function tool(id, status) {
      if (!id || !status) return snapshot();
      if (!tools.has(id) && !['writing', 'queued', 'awaiting', 'running', 'no-host'].includes(status))
        return snapshot();
      const state = ['ok', 'error', 'timeout', 'spawn_error', 'rejected'].includes(status) ? 'result' : status;
      if (!labels[state] || tools.get(id) === state) return snapshot();
      tools.set(id, state);
      trim();
      if (state === 'no-host') notice = 'Host unavailable';
      if (['writing', 'queued', 'awaiting', 'running'].includes(state)) {
        notice = '';
        wait = '';
      }
      return changed(labels[state]);
    }
    function event(e) {
      if (!e) return snapshot();
      const type = e.type;
      if (type === 'user-turn') {
        tools.clear();
        notice = '';
        wait = '';
        stream = true;
        return changed('Request sent');
      }
      if (type === 'stream-start') {
        stream = true;
        wait = '';
        return changed('Agent responding');
      }
      if (type === 'stream-end') {
        stream = false;
        return changed('Agent stream ended');
      }
      if (type === 'hook-error') {
        notice = 'Page hook unavailable';
        return changed(notice);
      }
      if (type === 'host-status') {
        if (e.connected) {
          if (notice === 'Host unavailable') notice = '';
          return changed('Host connected');
        }
        notice = 'Host unavailable';
        return changed(notice);
      }
      if (['reply-cut-off', 'tool-incomplete'].includes(type)) {
        notice = 'Incomplete tool request — recovery pending';
        return changed(notice);
      }
      if (type === 'recovery-stopped') {
        notice = 'Automatic recovery stopped';
        return changed(notice);
      }
      if (type === 'transport-interrupted') {
        notice = 'Transport interrupted';
        stream = false;
        return changed(notice);
      }
      if (['send-result', 'send-results'].includes(type)) {
        const ids = type === 'send-result' ? [e.id] : (e.results || []).map((r) => r.id);
        for (const id of ids) if (id && !['sending', 'delivered'].includes(tools.get(id))) tools.set(id, 'result');
        notice = '';
        return changed('Result queued for delivery');
      }
      if (type === 'delivery-status') {
        const names = {
          'waiting-stream': 'Waiting for agent stream to settle',
          'waiting-gap': 'Waiting for send spacing',
          preparing: 'Preparing result delivery',
          composer: 'Inserting result into composer',
          submitted: 'Waiting for result consumption',
        };
        if (!names[e.stage]) return snapshot();
        wait = names[e.stage];
        return changed(wait);
      }
      if (['result-taken', 'result-delivered', 'result-failed', 'result-uncertain', 'result-blocked'].includes(type)) {
        const ids = e.ids || [e.id];
        let hit = false;
        for (const id of ids) {
          if (!tools.has(id)) continue;
          hit = true;
          if (type !== 'result-blocked')
            tools.set(id, type === 'result-taken' ? 'sending' : type === 'result-delivered' ? 'delivered' : 'failed');
        }
        if (!hit) return snapshot();
        wait = '';
        if (type === 'result-delivered' || type === 'result-taken') {
          if (notice === 'Page blocked result delivery') notice = '';
        }
        if (type === 'result-blocked') notice = 'Page blocked result delivery';
        return changed(
          type === 'result-delivered'
            ? 'Result delivered'
            : type === 'result-taken'
              ? 'Result handed to page'
              : type === 'result-blocked'
                ? 'Page blocked result delivery'
                : 'Delivery unconfirmed',
        );
      }
      return snapshot();
    }
    return {
      setScope(key) {
        if (key !== scope) reset(key);
        return snapshot();
      },
      tool,
      event,
      snapshot,
    };
  }
  const api = { createActivityState };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.DsxActivityState = api;
})(globalThis);
