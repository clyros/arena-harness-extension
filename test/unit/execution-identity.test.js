const test=require('node:test'),assert=require('node:assert/strict');const {createExecutionIdentity}=require('../../extension/lib/execution-identity.js');const conversationId='12345678-1234-4234-8234-123456789abc';function fixture(){let db={};return {get:async()=>structuredClone(db),set:async value=>{db=structuredClone(value);}};};const request={scope:{origin:'https://arena.ai',workspace:'F:/work',conversationId},provider:'arena',runId:'run-A',batchId:'call-A'};test('call identity survives worker restart and changed proposed run',async()=>{const storage=fixture();const first=await createExecutionIdentity(storage).prepare({origin:'https://arena.ai'},request);const next=await createExecutionIdentity(storage).prepare({origin:'https://arena.ai'},{...request,runId:'run-B'});assert.deepEqual(next,first);assert.equal(next.scope.runId,'run-A');assert.equal(next.callId,'call-A');});test('concurrent preparation preserves first identity',async()=>{const service=createExecutionIdentity(fixture());const result=await Promise.all([service.prepare({origin:'https://arena.ai'},request),service.prepare({origin:'https://arena.ai'},{...request,runId:'run-B'})]);assert.deepEqual(result.at(0),result.at(1));});test('wrong origin and title slugs are refused',async()=>{const service=createExecutionIdentity(fixture());await assert.rejects(service.prepare({origin:'https://linear.app'},request));await assert.rejects(service.prepare({origin:'https://arena.ai'},{...request,scope:{...request.scope,conversationId:'a-title-slug'}}));});test('storage failure cannot authorize dispatch',async()=>{const service=createExecutionIdentity({get:async()=>({}),set:async()=>{throw Error('quota');}});await assert.rejects(service.prepare({origin:'https://arena.ai'},request),/quota/);});// End.

// A record for a chat nobody will reopen used to sit in the store until the count cap pushed it out, and the cap
// only ever freed *other* conversations' records. Age gives the space back on its own, which is what keeps a 2,000
// record store from being 2,000 records for ever.
test('an identity older than a month gives its space back', async () => {
  const storage = fixture();
  const now = Date.now();
  const calls = {};
  for (let index = 0; index < 2001; index += 1) {
    const id = `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
    calls[JSON.stringify(['arena', 'f:/work', id, `call-${index}`])] = {
      version: 1,
      at: now - 31 * 24 * 60 * 60 * 1000,
      scope: { provider: 'arena', workspace: 'f:/work', conversationId: id, runId: 'run' },
      callId: `call-${index}`,
    };
  }
  await storage.set({ 'dsx-execution-identities-v1': { version: 1, calls } });
  await createExecutionIdentity(storage).prepare({ origin: 'https://arena.ai' }, request);
  const db = (await storage.get('dsx-execution-identities-v1'))['dsx-execution-identities-v1'];
  assert.ok(Object.keys(db.calls).length <= 2000, 'the store is back under its cap');
  assert.equal(Object.values(db.calls).filter((value) => value.at && now - value.at > 30 * 24 * 60 * 60 * 1000).length, 0, 'the aged records are gone');
  assert.ok(Object.values(db.calls).some((value) => value.callId === 'call-A'), 'and the new identity is in');
});

test('a fresh identity carries the time it was made', async () => {
  const storage = fixture();
  const before = Date.now();
  const record = await createExecutionIdentity(storage).prepare({ origin: 'https://arena.ai' }, request);
  assert.ok(Number.isFinite(record.at) && record.at >= before, 'the record can be aged later');
});
