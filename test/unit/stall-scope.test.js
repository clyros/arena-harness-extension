'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const vm = require('node:vm'), fs = require('node:fs');
const source = fs.readFileSync(require.resolve('../../extension/content.js'),'utf8');
test('stall repair is registered once and never authorized across user turns', () => {
  const sent=[], ctx={settings:{cwd:'/a',autoRecover:true},hostInfo:{home:'/home'},
    chatSessionId:()=> 'chat',resultDocumentId:'document',resultGeneration:2,pageDeliveryEpoch:1,
    ui:{stopReply:()=>true},stepLimitHit:false,streamsOpen:1,lastPageEventAt:0,STALL_MS:1,STALL_RETRY_MS:1,
    store:{list:()=>[]},todoLists:{chat:{tasks:['open']}},DsxTodo:{openTasks:t=>t,describeNudge:()=> 'continue'},
    postToPage:m=>sent.push(m), crypto:require('node:crypto').webcrypto, transportInterrupted:false};
  vm.createContext(ctx);
  vm.runInContext(source.slice(source.indexOf('  let stallHandledAt'),source.indexOf('  setInterval(recoverStalledReply')),ctx);
  ctx.recoverStalledReply();ctx.recoverStalledReply();
  assert.equal(sent.length,1);
  const id=sent[0].results[0].id;
  assert.match(id,/^nudge-stall-/);
  assert.equal(ctx.ownsStallNudge(id),true);
  assert.equal(ctx.ownsStallNudge('nudge-stall-unknown'),false);
  ctx.resultGeneration++;
  assert.equal(ctx.ownsStallNudge(id),false);
});
