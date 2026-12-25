'use strict';

// "Delivered" used to mean "the hook read the marker out of the outgoing request". On Arena's agent surface that never
// happens, so every send was reported as failed while the model was plainly receiving it — and the result was queued
// and sent again. Measured with a probe in a live chat: picked → failed after 9.2 s, picked → failed after 40 s, again
// and again, on results the model had already answered.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const HOOK = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'page-hook.js'), 'utf8');

const vm = require('node:vm');
test('substitution leaves the batch intact and cannot publish a delivery', () => {
  const active = {entry:{pressed:true}, attempt:2, conversationId:'chat', epoch:1, route:'/c/chat'};
  const box = {RESULT_MARKER:/^dsx-result:(\S+)$/, config:{durableDelivery:true}, pageAttempts:new Map([['r',active]]),
    transportEpoch:1,routeOf:()=>'/c/chat',pendingResults:new Map([['r','saved result']]),Protocol:{},post:()=>assert.fail('unexpected notification')};
  vm.runInNewContext(HOOK.slice(HOOK.indexOf('  function rewritePrompt('),HOOK.indexOf('\n  }',HOOK.indexOf('  function rewritePrompt('))+4),box);
  const request = {awaitReceipt:true,sessionId:'chat'};
  assert.equal(box.rewritePrompt(request,'dsx-result:r',{}),'saved result');
  assert.equal(request.attempt,2);
  assert.equal(box.pendingResults.get('r'),'saved result');
  assert.notEqual(box.rewritePrompt(request,'dsx-result:r',{}),'saved result','duplicate request cannot reuse a permit');
});
