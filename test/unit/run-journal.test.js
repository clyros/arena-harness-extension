const test=require('node:test'), assert=require('node:assert/strict'), fs=require('node:fs'), os=require('node:os'), path=require('node:path');
const {createRunJournal}=require('../../host/run-journal.js');
const scope={provider:'arena',workspace:process.cwd(),conversationId:'chat',runId:'run'};
const call={scope,callId:'call',payload:{tool:'shell',command:'echo once'}};
const outcome={status:'ok',code:0,output:'once',truncated:false,attachment:null,jobId:null};
function setup(t){const root=fs.mkdtempSync(path.join(os.tmpdir(),'dsx-journal-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));return {root,j:createRunJournal({root})};}
test('claims deduplicate and conflict across instances',t=>{const {root,j}=setup(t);const a=j.claim(call);assert.equal(a.kind,'new');assert.ok(a.ownerToken);assert.equal(createRunJournal({root}).claim(call).kind,'existing');assert.equal(j.claim({...call,payload:{command:'different'}}).kind,'conflict');});
test('outcomes survive reopen and ownership is enforced',t=>{const {root,j}=setup(t);const a=j.claim(call);assert.throws(()=>j.finish(call,'wrong',outcome,'foreground-result'));j.finish(call,a.ownerToken,outcome,'foreground-result');const r=createRunJournal({root}).list(scope)[0];assert.equal(r.state,'completed');assert.deepEqual(r.results[0].outcome,outcome);assert.equal(r.ownerToken,undefined);assert.equal(j.claim(call).ownerToken,undefined);});
test('submission and acknowledgement correlate and persist',t=>{const {root,j}=setup(t);const a=j.claim(call);const r=j.finish(call,a.ownerToken,outcome,'foreground-result');const id=r.results[0].resultId;j.submit(scope,[id],{conversationId:'chat',userMessageId:'u1'});assert.throws(()=>j.acknowledge(scope,id,{conversationId:'chat',userMessageId:'wrong',assistantMessageId:'a1'}));j.acknowledge(scope,id,{conversationId:'chat',userMessageId:'u1',assistantMessageId:'a1'});assert.equal(createRunJournal({root}).list(scope)[0].results[0].receipt.userMessageId,'u1');});
test('background launch remains claimed until exit',t=>{const {j}=setup(t);const a=j.claim(call);const r=j.finish(call,a.ownerToken,{...outcome,jobId:'j1'},'background-launch');assert.equal(r.state,'claimed');const done=j.finish(call,a.ownerToken,outcome,'background-exit');assert.equal(done.state,'completed');assert.notEqual(done.results[0].resultId,done.results[1].resultId);});
test('corrupt claim fails closed',t=>{const {root,j}=setup(t);j.claim(call);const file=fs.readdirSync(root).find(n=>n.endsWith('.json'));fs.writeFileSync(path.join(root,file),'broken');assert.throws(()=>j.claim(call));});
test('hostile identifiers stay hashed under root',t=>{
  const {root,j}=setup(t);
  j.claim({...call,callId:'../../outside'});
  const names=fs.readdirSync(root,{recursive:true});
  assert.ok(names.every(name=>name.split(path.sep).every(part=>/^(review-v1|ready|[a-f0-9]{64}(\.json)?)$/.test(part))));
  assert.equal(j.recoveryPage(scope).items[0].callId,'../../outside');
});

test('a flat journal is indexed on first review and keeps its original deduplication key', t => {
  const { root, j } = setup(t);
  const claimed = j.claim(call);
  const result = j.finish(call, claimed.ownerToken, outcome, 'foreground-result').results[0];
  fs.rmSync(path.join(root, 'review-v1'), { recursive: true, force: true });
  const reopened = createRunJournal({ root });
  assert.equal(reopened.recoveryPage(scope).items[0].resultId, result.resultId);
  assert.equal(reopened.claim(call).kind, 'existing');
  assert.ok(fs.existsSync(path.join(root, 'review-v1', 'ready')));
});

test('recovery after a lost index update does not offer an acknowledged result', t => {
  const {root, j} = setup(t);
  const claimed = j.claim(call);
  const result = j.finish(call, claimed.ownerToken, outcome, 'foreground-result').results[0];
  const io = { ...fs, renameSync(from, to) {
    if (to.includes('review-v1')) throw Error('interrupted index update');
    fs.renameSync(from, to);
  } };
  createRunJournal({ root, fsImpl: io }).receivedManually(scope, call.callId, result.resultId);
  const page = createRunJournal({ root }).recoveryPage(scope);
  assert.deepEqual(page.items, []);
  assert.equal(page.partial, false);
});
test('two processes cannot both acquire one claim',async t=>{
  const {root}=setup(t);const {spawn}=require('node:child_process');
  const modulePath=require.resolve('../../host/run-journal.js');
  const source='const {createRunJournal}=require(process.argv[1]);const j=createRunJournal({root:process.argv[2]});try{console.log(j.claim(JSON.parse(process.argv[3])).kind);}catch(e){console.log('+JSON.stringify('blocked')+');}';
  const run=()=>new Promise((resolve,reject)=>{const p=spawn(process.execPath,['-e',source,modulePath,root,JSON.stringify(call)]);let out='';p.stdout.on('data',c=>out+=c);p.on('error',reject);p.on('close',()=>resolve(out.trim()));});
  const results=await Promise.all([run(),run()]);assert.equal(results.filter(v=>v==='new').length,1);
});
test('failed claim flush leaves no new execution permission',t=>{
  const {root}=setup(t);const io={...fs,fsyncSync(){throw Error('disk full');}};
  assert.throws(()=>createRunJournal({root,fsImpl:io}).claim(call));
  assert.equal(createRunJournal({root}).claim(call).kind,'existing');
});
test('failed completion rename preserves unresolved claim',t=>{
  const {root,j}=setup(t);const a=j.claim(call);const io={...fs,renameSync(){throw Error('rename failed');}};
  assert.throws(()=>createRunJournal({root,fsImpl:io}).finish(call,a.ownerToken,outcome,'foreground-result'));
  const r=createRunJournal({root}).list(scope)[0];assert.equal(r.state,'claimed');assert.equal(r.results.length,0);
});
test('unwritable claim fails closed',t=>{
  const {root}=setup(t);const io={...fs,openSync(){const e=Error('denied');e.code='EACCES';throw e;}};
  assert.throws(()=>createRunJournal({root,fsImpl:io}).claim(call));assert.equal(fs.readdirSync(root).length,0);
});
