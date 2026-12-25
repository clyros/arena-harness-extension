const executionIdentityModule = (function () {
  const KEY = 'dsx-execution-identities-v1',
    copy = (v) => JSON.parse(JSON.stringify(v));
  function canonicalWorkspace(value, platform) {
    if (typeof value !== 'string' || value.includes(String.fromCharCode(0))) throw Error('Invalid workspace');
    let text = value,
      root = '/',
      items;
    if (platform === 'win32') {
      text = text.split(String.fromCharCode(92)).join('/').toLowerCase();
      if (text.charAt(1) === ':' && text.charAt(2) === '/' && 'abcdefghijklmnopqrstuvwxyz'.includes(text.charAt(0))) {
        root = text.slice(0, 2) + '/';
        text = text.slice(3);
      } else if (text.startsWith('//')) {
        items = text.slice(2).split('/').filter(Boolean);
        if (
          items.length < 2 ||
          items
            .slice(0, 2)
            .some(
              (p) =>
                p.endsWith('.') ||
                p.endsWith(' ') ||
                [58, 63, 34, 60, 62, 124, 42].some((c) => p.includes(String.fromCharCode(c))),
            )
        )
          throw Error('Invalid UNC workspace');
        root = '//' + items.shift() + '/' + items.shift() + '/';
        text = items.join('/');
      } else throw Error('Absolute workspace required');
    } else if (!['linux', 'darwin'].includes(platform) || !text.startsWith('/'))
      throw Error('Absolute workspace required');
    const parts = [];
    for (const part of text.split('/')) {
      if (!part || part === '.') continue;
      if (part === '..') {
        parts.pop();
        continue;
      }
      if (
        platform === 'win32' &&
        (part.endsWith('.') ||
          part.endsWith(' ') ||
          Array.from(':?"<>|' + String.fromCharCode(42)).some((c) => part.includes(c)))
      )
        throw Error('Ambiguous workspace');
      parts.push(part);
    }
    return root + parts.join('/');
  }
  function createExecutionIdentity(storage) {
    let tail = Promise.resolve();
    return {
      prepare(sender, m, platform) {
        const task = tail.then(async () => {
          const s = { ...m.scope },
            origins = { arena: 'https://arena.ai' };
          if (!s || s.origin !== sender.origin || origins[m.provider] !== sender.origin)
            throw Error('Execution origin mismatch');
          if (typeof s.workspace !== 'string' || !s.workspace.trim()) throw Error('Choose a workspace');
          if (
            typeof s.conversationId !== 'string' ||
            !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s.conversationId)
          )
            throw Error('Canonical conversation UUID unavailable');
          if (typeof m.batchId !== 'string' || !m.batchId || typeof m.runId !== 'string' || !m.runId)
            throw Error('Missing execution identity');
          const normalize = platform ? (v) => canonicalWorkspace(v, platform) : (v) => v;
          s.workspace = normalize(s.workspace);
          const value = (await storage.get(KEY))[KEY],
            db = value === undefined ? { version: 1, calls: {} } : copy(value);
          if (db.version !== 1 || !db.calls || typeof db.calls !== 'object' || Array.isArray(db.calls))
            throw Error('Corrupt execution identity store');
          const key = JSON.stringify([m.provider, s.workspace, s.conversationId, m.batchId]);
          if (
            Object.entries(db.calls).some(
              ([k, v]) =>
                !v ||
                v.version !== 1 ||
                !v.scope ||
                typeof v.scope.runId !== 'string' ||
                !v.scope.runId ||
                typeof v.scope.workspace !== 'string' ||
                !v.scope.workspace ||
                JSON.stringify([v.scope.provider, v.scope.workspace, v.scope.conversationId, v.callId]) !== k,
            )
          )
            throw Error('Corrupt saved execution identity');
          const matches = Object.values(db.calls).filter(
            (v) =>
              v &&
              v.scope &&
              v.callId === m.batchId &&
              v.scope.provider === m.provider &&
              v.scope.conversationId === s.conversationId &&
              normalize(v.scope.workspace) === s.workspace,
          );
          if (
            matches.some(
              (v) =>
                v.version !== 1 ||
                typeof v.scope.runId !== 'string' ||
                !v.scope.runId ||
                v.scope.runId !== matches[0].scope.runId,
            )
          )
            throw Error('Conflicting saved execution identities');
          let r = matches.length ? copy(matches[0]) : undefined;
          if (r) {
            r.scope.workspace = s.workspace;
            db.calls[key] = r;
          }
          if (!r) {
            r = {
              version: 1,
              at: Date.now(),
              scope: { provider: m.provider, workspace: s.workspace, conversationId: s.conversationId, runId: m.runId },
              callId: m.batchId,
            };
            db.calls[key] = r;
          }
          if (
            r.version !== 1 ||
            r.callId !== m.batchId ||
            r.scope.provider !== m.provider ||
            r.scope.workspace !== s.workspace ||
            r.scope.conversationId !== s.conversationId ||
            typeof r.scope.runId !== 'string' ||
            !r.scope.runId
          )
            throw Error('Corrupt execution identity');
          const MAX_CALLS = 2000,
            MAX_IDENTITY_AGE_MS = 30 * 24 * 60 * 60 * 1000;
          if (Object.keys(db.calls).length > MAX_CALLS) {
            const now = Date.now();
            for (const k of Object.keys(db.calls)) {
              const old = db.calls[k];
              if (old && Number.isFinite(old.at) && now - old.at > MAX_IDENTITY_AGE_MS) delete db.calls[k];
            }
            for (const k of Object.keys(db.calls)) {
              if (Object.keys(db.calls).length <= MAX_CALLS) break;
              if (db.calls[k] && db.calls[k].scope.conversationId !== s.conversationId) delete db.calls[k];
            }
          }
          await storage.set({ [KEY]: db });
          return copy(r);
        });
        tail = task.catch(() => {});
        return task;
      },
    };
  }
  return { createExecutionIdentity, canonicalWorkspace };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = executionIdentityModule;
else globalThis.DSXExecutionIdentity = executionIdentityModule; // End.
