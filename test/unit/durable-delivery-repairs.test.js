'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), vm = require('node:vm');
const {createRunJournal} = require('../../host/run-journal');
const {createOutbox,clearSettled} = require('../../extension/lib/delivery-outbox');
const {createService} = require('../../extension/lib/outbox-service');
const scope = {origin:'https://arena.ai',workspace:'/work',conversationId:'chat'};
const batch = {ids:['c'],body:'exact body'};
function storage(){let db={};return {get:async()=>structuredClone(db),set:async value=>Object.assign(db,structuredClone(value))};}
test('stale release and provider callback cannot change a newer attempt', async()=>{
  const box=createOutbox(storage()), handle=createService(box);
  const action=(action,extra)=>handle({origin:scope.origin},{scope,batchId:'b',action,...extra});
  await action('prepare',{batch});await action('begin');await action('begin',{confirmed:true});
  for(const op of ['accept','release'])await assert.rejects(action(op,{attempt:1,evidence:{kind:'manual'}}));
  const [r]=await box.recover(scope);assert.equal(r.attempt,2);assert.equal(r.phase,'uncertain');assert.equal(r.batch.body,batch.body);
});
test('cleanup cannot overwrite another tab preparing a result',async()=>{
  const s=storage(),box=createOutbox(s);await box.prepare(scope,'old',batch);await box.accept(scope,'old',0,{kind:'manual'});
  await Promise.all([box.prepare(scope,'owed',batch),clearSettled(s)]);
  assert.deepEqual((await box.recover(scope)).map(r=>r.id),['owed']);
  assert.equal(Object.values((await s.get())['dsx-delivery-outbox-v1'].records).length,1);
});
test('damaged neighbor does not block scoped submit, ack or partial query; damaged target remains blocked',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'dsx-isolate-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const j=createRunJournal({root}),scope={provider:'arena',workspace:root,conversationId:'chat',runId:'r'};
  const bad={scope:{...scope,workspace:path.join(root,'other')},callId:'bad',payload:{}};j.claim(bad);
  fs.writeFileSync(path.join(root,fs.readdirSync(root)[0]),'{');
  const good={scope,callId:'good',payload:{}},claim=j.claim(good);
  const id=j.finish(good,claim.ownerToken,{output:'ok'},'foreground-result').results[0].resultId;
  const submission={conversationId:'chat',userMessageId:'u'};
  j.submit(scope,[id],submission,'good');j.acknowledge(scope,id,{...submission,assistantMessageId:'a'},'good');
  assert.throws(()=>j.submit(scope,[id],submission,'other'));assert.throws(()=>j.claim(bad));
  const snapshot=j.snapshot(scope);assert.equal(snapshot.partial,true);assert.deepEqual(snapshot.records.map(r=>r.callId),['good']);
});
const event=()=>({listeners:[],addListener(fn){this.listeners.push(fn);},fire(m){this.listeners.forEach(fn=>fn(m));}});
const port=()=>({onMessage:event(),onDisconnect:event(),messages:[],postMessage(m){this.messages.push(m);}});
test('two ports dispatching the same logical call never share a transport or receive orphan exits',()=>{
  const native=port(),runtime={id:'ext',onInstalled:event(),onStartup:event(),onConnect:event(),connectNative:()=>native};
  const s=storage();const box={chrome:{runtime,storage:{session:s,local:s}},crypto:require('node:crypto').webcrypto,DsxProviders:require('../../extension/providers/registry')};
  vm.runInNewContext(fs.readFileSync('extension/background.js','utf8'),box);
  const tab=n=>{const p=Object.assign(port(),{name:'dsx-tab',sender:{id:'ext',tab:{id:n},origin:scope.origin}});runtime.onConnect.fire(p);return p;};
  const a=tab(1),b=tab(2),exec={type:'exec',id:'same',reliability:{version:1,callId:'same'}};a.onMessage.fire(exec);b.onMessage.fire(exec);
  const [x,y]=native.messages.filter(m=>m.type==='exec');assert.notEqual(x.id,y.id);assert.equal(x.reliability.callId,'same');
  native.onMessage.fire({type:'exit',id:y.id,status:'interrupted'});b.onDisconnect.fire();
  native.onMessage.fire({type:'output',id:x.id,data:'real'});native.onMessage.fire({type:'exit',id:x.id,status:'ok'});
  native.onMessage.fire({type:'exit',id:'unknown',output:'private'});
  assert.deepEqual(a.messages.map(m=>[m.type,m.id]),[['output','same'],['exit','same']]);assert.equal(b.messages.length,1);
  assert.ok(!native.messages.some(m=>m.type==='kill'&&m.id===x.id));
});
