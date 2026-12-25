'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createRunJournal}=require('../../host/run-journal');
test('reconnect lists only scoped metadata and retrieves one bounded outcome without executing',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'arena-journal-review-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const j=createRunJournal({root}), scope={provider:'arena',workspace:root,conversationId:'chat',runId:'run'};
  const call={scope,callId:'task',payload:{tool:'read'}};
  const owner=j.claim(call).ownerToken;
  j.finish(call,owner,{status:'ok',output:'x'.repeat(200000)},'foreground-result');
  const page=j.recoveryPage(scope);
  assert.equal(page.items.length,1); assert.ok(JSON.stringify(page).length<3000);
  assert.equal(j.recoveryPage({...scope,conversationId:'other'}).items.length,0);
  const row=page.items[0], result=j.recoveryOutcome(row.scope,row.callId,row.resultId);
  assert.equal(result.output.length,20000); assert.equal(result.truncated,true);
  assert.equal(j.claim(call).kind,'existing');
  const browserPath=root.replaceAll('\\','/');
  assert.equal(j.recoveryPage({...scope,workspace:browserPath}).items[0].scope.workspace,browserPath);
});

test('recovery pages skip unrelated bodies after restart and reflect receipts', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'arena-history-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const scope = { provider: 'arena', workspace: root, conversationId: 'chat', runId: 'run' };
  const j = createRunJournal({ root });
  for (const conversationId of ['chat', 'other']) {
    const call = { scope: { ...scope, conversationId }, callId: 'item', payload: {} };
    j.finish(call, j.claim(call).ownerToken, { output: 'a'.repeat(200000), status: 'ok' }, 'foreground-result');
  }
  let bytes = 0;
  const restarted = createRunJournal({ root, fsImpl: { ...fs, readFileSync(...args) {
    const data = fs.readFileSync(...args); bytes += data.length; return data;
  } } });
  const page = restarted.recoveryPage(scope);
  assert.equal(page.items.length, 1);
  assert.ok(bytes < 10000, `read ${bytes} bytes while listing`);
  j.receivedManually(scope, 'item', page.items[0].resultId);
  assert.deepEqual(restarted.recoveryPage(scope).items, []);
});

test('restart discovery and simultaneous review import exactly one retained result',async()=>{
  const {createOutbox}=require('../../extension/lib/delivery-outbox');
  const review=require('../../extension/lib/journal-review');
  const scope={origin:'https://arena.ai',workspace:'/work',conversationId:'chat'},hostScope={provider:'arena',workspace:'/work',conversationId:'chat',runId:'r'};
  const row={scope:hostScope,callId:'c',resultId:'one',kind:'foreground-result'};
  let storage={};const box=createOutbox({get:async()=>structuredClone(storage),set:async x=>{storage=structuredClone(x);}});
  const options={scope,provider:'arena',current:()=>true,request:(action,s,id,extra)=>action==='known-outcomes'?box.knownOutcomes(s):box.importOutcome(s,id,extra.batch),ask:async(_,args)=>{
    if(args.review==='list')return {type:'journal-page',items:[row],partial:false,next:null};
    assert.equal(args.review,'outcome');return {type:'journal-outcome',status:'ok',output:'recovered',hasFiles:false};
  }};
  assert.equal((await review.discover(options)).rows.length,1);
  const saved=await Promise.all([1,2].map(()=>review.importOutcome({...options,item:row})));
  assert.deepEqual(saved.sort(),[false,true]);
  assert.equal((await box.recover(scope))[0].phase,'prepared');
  assert.deepEqual((await review.discover(options)).rows,[]);
  assert.deepEqual(await box.recover({...scope,workspace:'/other'}),[]);
});

// (Arena-only: the Linear route-identity test was removed with the provider.
// Arena chat ids are already canonical UUIDs in the address.)
