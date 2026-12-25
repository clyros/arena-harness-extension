'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const os = require('node:os');
const path = require('node:path');
// The host this file starts keeps a copy of every file a write replaces, under DSX_USER_DIR. Pointed at the real
// ~/.dsx, a test run would leave its temp-workspace checkpoints in the user's home; the child inherits this.
process.env.DSX_USER_DIR = require('node:fs').mkdtempSync(path.join(os.tmpdir(), 'dsx-journal-home-'));

const HOST = path.join(__dirname, '..', '..', 'host', 'host.js');
const IS_WINDOWS = process.platform === 'win32';

// Every host this file starts is stopped at the end of the file, whatever happened in between. A test that fails an
// assertion never reaches its own `host.stop()`, and the child it left behind keeps the event loop alive — the whole
// suite then hangs until something kills it. Measured 2026-11-26: one failed assertion turned a 26-second run into a
// four-minute one that had to be killed.
const started = [];
test.after(() => {
  for (const host of started) {
    try { host.stop(); } catch {}
  }
});

function startHost(env = {}) {
  const child = spawn(process.execPath, [HOST], { stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, ...env } });
  const messages = [];
  const waiters = [];
  let buffer = Buffer.alloc(0);

  child.stdout.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 4) {
      const size = buffer.readUInt32LE(0);
      if (buffer.length < 4 + size) break;
      messages.push(JSON.parse(buffer.subarray(4, 4 + size).toString('utf8')));
      buffer = buffer.subarray(4 + size);
    }
    for (const waiter of [...waiters]) waiter();
  });

  const api = {
    send(message) {
      const payload = Buffer.from(JSON.stringify(message));
      const header = Buffer.alloc(4);
      header.writeUInt32LE(payload.length);
      child.stdin.write(Buffer.concat([header, payload]));
    },
    waitFor(predicate, timeoutMs = 30000) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Timed out: ${JSON.stringify(messages)}`)), timeoutMs);
        const check = () => {
          const match = messages.find(predicate);
          if (!match) return;
          clearTimeout(timer);
          waiters.splice(waiters.indexOf(check), 1);
          resolve(match);
        };
        waiters.push(check);
        check();
      });
    },
    messages,
    crash() { child.kill(); return new Promise(resolve => child.once("exit", resolve)); },
    stop() {
      child.stdin.end();
    },
  };
  started.push(api);
  return api;
}

function outputOf(host, id) {
  return host.messages.filter((m) => m.type === 'output' && m.id === id).map((m) => m.data).join('');
}

const exited = (id) => (message) => message.type === 'exit' && message.id === id;


const fs=require('node:fs');
function reliableFixture(){const root=fs.mkdtempSync(path.join(os.tmpdir(),'dsx-host-journal-'));return {root,scope:{provider:'arena',workspace:root,conversationId:'chat',runId:'run'}};}
test('reliable hello and cross-host execution deduplication',async()=>{
 const {root,scope}=reliableFixture();const env={DSX_RUN_JOURNAL_DIR:path.join(root,'journal')};const a=startHost(env);a.send({type:'hello'});const hello=await a.waitFor(m=>m.type==='hello');assert.ok(hello.features.includes('reliableRunsV1'));
 const request={type:'exec',id:'first',command:'echo once >> counter.txt',shell:IS_WINDOWS ? 'cmd' : 'sh',cwd:root,reliability:{version:1,scope,callId:'c1'}};a.send(request);const first=await a.waitFor(exited('first'));assert.equal(first.code,0);assert.ok(first.resultId);
 const b=startHost(env);b.send({...request,id:'second'});const second=await b.waitFor(exited('second'));assert.equal(second.replayed,true);assert.equal(second.resultId,first.resultId);assert.equal(fs.readFileSync(path.join(root,'counter.txt'),'utf8').trim(),'once');a.stop();b.stop();
});test('journal query returns scoped records',async()=>{const {root,scope}=reliableFixture();const h=startHost({DSX_RUN_JOURNAL_DIR:path.join(root,'journal')});h.send({type:'exec',id:'e',command:'echo hello',cwd:root,reliability:{version:1,scope,callId:'c1'}});await h.waitFor(exited('e'));h.send({type:'journal-query',id:'q',scope});const m=await h.waitFor(m=>m.id==='q',2000);assert.equal(m.type,'journal-snapshot');assert.equal(m.records.length,1);h.stop();});
test('background completion is journaled separately',async()=>{
  const {root,scope}=reliableFixture();
  const h=startHost({DSX_RUN_JOURNAL_DIR:path.join(root,'journal')});
  h.send({type:'exec',id:'bg',command:'echo hello',cwd:root,background:true,reliability:{version:1,scope,callId:'c1'}});
  const launch=await h.waitFor(exited('bg'));
  assert.equal(launch.started,true);
  // A fixed 1500 ms sleep was the race, not the product: the exit message and the journal write are two events, and
  // under a full suite the write can land after the sleep. Ask until the journal says completed, with a deadline that
  // still fails a genuinely stuck one. Measured 2026-12-03: this test failed about one full run in three.
  const deadline=Date.now()+10000;
  let snapshot=null;
  for(let attempt=0;;attempt+=1){
    const id=`query-bg-${attempt}`;
    h.send({type:'journal-query',id,scope});
    snapshot=await h.waitFor(m=>m.id===id,2000);
    if(snapshot.records[0]&&snapshot.records[0].state==='completed')break;
    if(Date.now()>deadline)break;
    await new Promise(r=>setTimeout(r,100));
  }
  assert.deepEqual(snapshot.records[0].results.map(r=>r.kind).sort(),['background-exit','background-launch']);
  assert.equal(snapshot.records[0].state,'completed');
  h.stop();
});
test('changed file target conflicts with the same execution identity',async()=>{const {root,scope}=reliableFixture(),h=startHost({DSX_RUN_JOURNAL_DIR:path.join(root,'journal')});const request={type:'exec',id:'file-first',tool:'write',path:'first.txt',body:'same bytes',cwd:root,reliability:{version:1,scope,callId:'file-call'}};h.send(request);assert.equal((await h.waitFor(exited('file-first'))).status,'ok',JSON.stringify(h.messages));h.send({...request,id:'file-second',path:'second.txt'});assert.equal((await h.waitFor(exited('file-second'))).status,'conflict');assert.equal(fs.existsSync(path.join(root,'second.txt')),false);h.stop();});// End.


test('host crash leaves the execution unresolved and blocks redispatch',async()=>{const {root,scope}=reliableFixture(),env={DSX_RUN_JOURNAL_DIR:path.join(root,'journal')},a=startHost(env);const request={type:'exec',id:'crash-first',command:IS_WINDOWS?'ping -n 4 127.0.0.1 > nul':'sleep 3',shell:IS_WINDOWS?'cmd':'sh',cwd:root,reliability:{version:1,scope,callId:'crash-call'}};a.send(request);await a.waitFor(m=>m.type==='started'&&m.id===request.id);await a.crash();const b=startHost(env);b.send({...request,id:'crash-retry'});const result=await b.waitFor(exited('crash-retry'));assert.equal(result.status,'interrupted');assert.match(result.error,/unresolved/);assert.equal(b.messages.some(m=>m.type==='started'),false);b.stop();});

test('saved identity survives native restart',async()=>{const {createExecutionIdentity}=require('../../extension/lib/execution-identity.js');const {root}=reliableFixture(),env={DSX_RUN_JOURNAL_DIR:path.join(root,'journal')};let db={};const storage={get:async()=>structuredClone(db),set:async v=>{db=structuredClone(v);}},sender={origin:'https://arena.ai'};
const prep={provider:'arena',runId:'original',batchId:'restart',scope:{origin:sender.origin,workspace:root,conversationId:'12345678-1234-4234-8234-123456789abc'}};const identity=await createExecutionIdentity(storage).prepare(sender,prep,process.platform),a=startHost(env);const request={type:'exec',id:'first',command:'echo once >> counter.txt',shell:IS_WINDOWS?'cmd':'sh',cwd:root,reliability:identity};a.send(request);const first=await a.waitFor(exited('first'));assert.equal(first.code,0);await a.crash();
const alias=IS_WINDOWS?root.toUpperCase().split(path.sep).join('/')+'/./':root+'/./';const restored=await createExecutionIdentity(storage).prepare(sender,{...prep,runId:'replacement',scope:{...prep.scope,workspace:alias}},process.platform);assert.equal(restored.scope.runId,'original');const b=startHost(env);b.send({...request,id:'second',cwd:alias,reliability:restored});const result=await b.waitFor(exited('second'));assert.equal(result.replayed,true);assert.equal(result.resultId,first.resultId);assert.equal(fs.readFileSync(path.join(root,'counter.txt'),'utf8').trim(),'once');b.stop();});
