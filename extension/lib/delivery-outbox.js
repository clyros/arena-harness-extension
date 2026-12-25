(function (root) {
  'use strict';
  const KEY = 'dsx-delivery-outbox-v1';
  // How many settled deliveries are worth remembering. The record stays as proof that a batch was taken — a retry of
  // it must not send the result a second time — but nothing reads its body once the page has accepted it.
  const MAX_ACCEPTED = 100;
  const copy = (value) => JSON.parse(JSON.stringify(value));

  function scopeKey(scope) {
    return JSON.stringify(['origin', 'workspace', 'conversationId'].map((key) => {
      if (typeof scope?.[key] !== 'string' || !scope[key].trim()) throw Error('Invalid delivery scope');
      return scope[key];
    }));
  }

  // chrome.storage.local is capped, and the error Chrome raises when it is full does not say which store filled it.
  const isQuota = (error) => /quota/i.test(String((error && error.message) || error));

  // Two batches are the same delivery when they carry the same ids for the same document. The body is compared only
  // when the stored record still has one: a settled record has dropped its body on purpose.
  function sameBatch(old, next) {
    if (JSON.stringify(old.ids) !== JSON.stringify(next.ids)) return false;
    if ((old.documentId ?? null) !== (next.documentId ?? null)) return false;
    if (old.body === undefined) return true;
    return old.body === next.body;
  }

  function forgetSettled(db, keep, preserve) {
    const settled = Object.entries(db.records)
      .filter(([, record]) => record.phase === 'accepted' && record !== preserve)
      .sort((a, b) => (a[1].at || 0) - (b[1].at || 0));
    let left = settled.length;
    for (const [key] of settled) {
      if (left <= keep) break;
      delete db.records[key];
      left -= 1;
    }
    return left;
  }

  // Forgets every delivery the page has already taken. Returns how many records went.
  const owners = new WeakMap();
  function clearSettled(storage) { return createOutbox(storage).clearSettled(); }

  function createOutbox(storage) {
    if (owners.has(storage)) return owners.get(storage);
    let tail = Promise.resolve();

    async function read() {
      const db = (await storage.get(KEY))[KEY];
      if (db === undefined) return { version: 1, records: {} };
      if (db.version !== 1 || !db.records || typeof db.records !== 'object' || Array.isArray(db.records)) throw Error('Corrupt delivery outbox');
      return copy(db);
    }

    async function write(db, result) {
      try {
        await storage.set({ [KEY]: db });
      } catch (error) {
        if (!isQuota(error)) throw error;
        // The store is full of deliveries the page already took. Forgetting them is what makes this write fit; left
        // alone the quota error is permanent and every later command answers "Execution blocked".
        forgetSettled(db, 0, result);
        await storage.set({ [KEY]: db });
      }
    }

    function serialize(work) {
      const task = tail.then(work);
      tail = task.catch(() => {});
      return task;
    }

    function transaction(fn) {
      return serialize(async () => {
        const db = await read();
        const result = fn(db);
        await write(db, result);
        return copy(result);
      });
    }

    function identity(scope, id) {
      if (typeof id !== 'string' || !id) throw Error('Invalid batch ID');
      return JSON.stringify([scopeKey(scope), id]);
    }

    const owner = {
      // `retry` writes only the execution-identity store. Never enqueue an outbox operation
      // inside this callback: cleanup and the quota retry already own the outbox queue.
      retryAfterQuota(retry) {
        return serialize(async () => {
          const db = await read();
          forgetSettled(db, 0);
          await storage.set({[KEY]: db});
          return retry();
        });
      },
      clearSettled() {
        return transaction(db => {
          const before = Object.keys(db.records).length;
          forgetSettled(db, 0);
          return before - Object.keys(db.records).length;
        });
      },
      prepare(scope, id, batch) {
        return transaction((db) => {
          const key = identity(scope, id);
          if (!Array.isArray(batch.ids) || !batch.ids.length || batch.ids.some((x) => typeof x !== 'string' || !x) || typeof batch.body !== 'string' || !batch.body) throw Error('Invalid result batch');
          const old = db.records[key];
          if (old) {
            if (!sameBatch(old.batch, batch)) throw Error('Delivery identity conflict');
            return old;
          }
          const record = { scope: copy(scope), id, batch: copy(batch), phase: 'prepared', attempt: 0, at: Date.now() };
          db.records[key] = record;
          return record;
        });
      },
      begin(scope, id, confirmed = false) {
        return transaction((db) => {
          const record = db.records[identity(scope, id)];
          if (!record) throw Error('Unknown delivery');
          if (record.phase === 'accepted') throw Error('Already accepted');
          if (record.phase !== 'prepared' && confirmed !== true) throw Error('Explicit retry confirmation required');
          record.phase = 'uncertain';
          record.attempt += 1;
          delete record.submission;
          return record;
        });
      },
      bind(scope, id, attempt, submission) {
        return transaction(db => {
          const record = db.records[identity(scope, id)];
          if (!record || record.phase !== 'uncertain' || record.attempt !== attempt || record.submission) throw Error('Stale or bound delivery attempt');
          if (scope.origin !== 'https://arena.ai' || submission?.conversationId !== scope.conversationId) throw Error('Invalid submission identity');
          record.submission = {conversationId:scope.conversationId};
          return record;
        });
      },
      // A send that provably never left the page is not a doubt, and `begin` cannot tell the two apart:
      // it marks the record uncertain because that is what an in-flight mutation is. Only the page knows
      // which happened, so it says so — and the next attempt then needs no confirmation. Anything that
      // reached the mutation leaves the record uncertain, which is the fail-closed half of this pair.
      release(scope, id, attempt) {
        return transaction((db) => {
          const record = db.records[identity(scope, id)];
          if (!record) throw Error('Unknown delivery');
          if (record.phase === 'accepted') throw Error('Already accepted');
          if (record.attempt !== attempt || record.phase !== 'uncertain') throw Error('Stale delivery attempt');
          record.phase = 'prepared';
          return record;
        });
      },
      accept(scope, id, attempt, evidence) {
        return transaction((db) => {
          const record = db.records[identity(scope, id)];
          if (!record) throw Error('Unknown delivery');
          if (record.attempt !== attempt) throw Error('Stale delivery attempt');
          const arenaAccepted = scope.origin === 'https://arena.ai' && record.phase === 'uncertain'
            && evidence?.kind === 'arena-http' && evidence.receipt?.conversationId === scope.conversationId
            && Number.isInteger(evidence.receipt.status) && evidence.receipt.status >= 200 && evidence.receipt.status < 300
            && typeof evidence.receipt.submissionId === 'string' && evidence.receipt.submissionId.trim();
          if (!(evidence?.kind === 'manual' || arenaAccepted)) throw Error('Delivery evidence required');
          if (record.phase === 'accepted') throw Error('Already accepted');
          record.evidence = copy(evidence);
          record.phase = 'accepted';
          record.at = Date.now();
          // The body is the message that was typed into the composer, and it is the only large thing this store keeps.
          // The page has taken it, so holding on to it only fills the quota: measured 2026-12-03, the store grew past
          // chrome.storage.local's cap and every command after that was blocked with "Resource:kQuotaBytes quota
          // exceeded". The record stays, without its body, as the proof that this batch must not be sent again.
          if (record.batch) delete record.batch.body;
          forgetSettled(db, MAX_ACCEPTED - 1, record);
          return record;
        });
      },
      async knownOutcomes(scope) {
        await tail;
        const db=await read(), key=scopeKey(scope);
        return [...new Set(Object.values(db.records).filter(r=>scopeKey(r.scope)===key)
          .flatMap(r=>(r.batch?.journalResults || []).map(x=>x.resultId)))];
      },
      importOutcome(scope, id, batch) {
        return transaction(db=>{
          const ref=batch?.journalResults?.[0];
          if (!ref || ref.resultId!==id || ref.scope?.workspace!==scope.workspace || ref.scope.conversationId!==scope.conversationId
            || batch.ids?.length!==1 || batch.ids[0]!==id || typeof batch.body!=='string' || !batch.body) throw Error('Invalid recovery outcome');
          const key=identity(scope,id);
          const exists=Object.values(db.records).some(r=>scopeKey(r.scope)===scopeKey(scope) && r.batch?.journalResults?.some(x=>x.resultId===id));
          if(exists || db.records[key]) return false;
          db.records[key]={scope:copy(scope),id,batch:copy(batch),phase:'prepared',attempt:0,at:Date.now()};
          return true;
        });
      },
      async recover(scope) {
        await tail;
        const db = await read();
        const key = scopeKey(scope);
        return Object.values(db.records).filter((record) => scopeKey(record.scope) === key && record.phase !== 'accepted');
      },
    };
    owners.set(storage, owner);
    return owner;
  }

  const api = { createOutbox, scopeKey, clearSettled, KEY };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.DSXDeliveryOutbox = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
// End.
