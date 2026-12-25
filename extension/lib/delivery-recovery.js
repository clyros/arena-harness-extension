(function (root) {
  'use strict';
  const copy = (value) => JSON.parse(JSON.stringify(value));
  function createRecovery({
    request,
    getScope,
    getContext,
    confirm,
    restore,
    documentId,
    generation,
    includeCurrent = () => false,
  }) {
    let records = new Map(),
      context = null;
    function current(token) {
      return token === getContext();
    }
    return {
      async load() {
        const token = getContext(),
          scope = getScope();
        records = new Map();
        context = null;
        const loaded = await request('recover', scope, null);
        if (!current(token)) return [];
        const safe = loaded.filter(
          (record) =>
            JSON.stringify(record.scope) === JSON.stringify(scope) &&
            record.batch &&
            typeof record.batch.body === 'string' &&
            Array.isArray(record.batch.ids) &&
            record.batch.ids.length &&
            (record.batch.documentId !== documentId ||
              record.batch.generation !== generation ||
              includeCurrent(record)),
        );
        records = new Map(safe.map((record) => [record.id, copy(record)]));
        context = token;
        return copy(safe);
      },
      async retry(id) {
        const record = records.get(id),
          token = context;
        if (!record || !current(token)) return false;
        if (!(await confirm('retry', copy(record))) || !current(token)) return false;
        await restore(copy(record), token);
        return true;
      },
      async received(id) {
        const record = records.get(id),
          token = context;
        if (!record || !current(token)) return false;
        if (!(await confirm('received', copy(record))) || !current(token)) return false;
        await request('accept', record.scope, id, { attempt: record.attempt, evidence: { kind: 'manual' } });
        records.delete(id);
        return current(token);
      },
    };
  }
  const api = { createRecovery };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.DSXDeliveryRecovery = api;
})(typeof globalThis !== 'undefined' ? globalThis : this); // End.
