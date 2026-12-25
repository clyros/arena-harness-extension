'use strict';

// A result can be recorded and still never arrive: the page takes it, the send goes nowhere, and the turn it belonged
// to is gone, so nothing retries. Seen live twice — a card with no result block, an idle host, and no marker anywhere.
// The page already answers `result-delivered`; this is what acts on its absence.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const read = (name) => fs.readFileSync(path.join(__dirname, '..', '..', 'extension', name), 'utf8');
const CONTENT = read('content.js');
const HOOK = read('page-hook.js');

test('an unacknowledged result is sent again, keeping its id', () => {
  assert.match(CONTENT, /const pendingAcks = new Map\(\);/);
  assert.match(CONTENT, /const ACK_TIMEOUT_MS = 15000;/);
  const start = CONTENT.indexOf('function watchDelivery(');
  assert.notEqual(start, -1);
  const body = CONTENT.slice(start, start + 900);
  assert.match(body, /results: \[\{ \.\.\.result, id: tool\.id, retry: true \}\]/, 'the same call, marked as a retry');
  assert.match(body, /attempt >= ACK_RETRIES/, 'and it stops trying');
  assert.match(CONTENT, /watchDelivery\(tool, result\);/, 'armed when the result goes out');
});

test('the hook takes a retry instead of calling it a duplicate', () => {
  const start = HOOK.indexOf('const fresh = (Array.isArray(results)');
  const body = HOOK.slice(start, start + 700);
  assert.match(body, /if \(result\.retry === true\) \{/, 'a retry is recognised');
  assert.match(body, /claimedResults\.delete\(result\.id\);/, 'its old claim is released');
  assert.match(body, /return !deliveredResults\.has\(result\.id\);/, 'but a result already delivered is never sent twice');
});

const vm=require('node:vm');function runDeliveryCase(type,id){const marker="case '"+type+"':",start=CONTENT.indexOf(marker);assert.notEqual(start,-1);const tail=CONTENT.slice(start),end=tail.search(/\n      (?:case |default:)/);assert.ok(end>0);const pendingAcks=new Map([[id,777],['other',888]]),cleared=[],acks=[],durable=[],updates=new Map();let reports=0,progress=0;const box={message:{type,id},pendingAcks,clearTimeout:t=>cleared.push(t),recoveryReplyDelivery:{acknowledge:(key,state)=>acks.push([key,state])},rememberDurableDelivery:key=>durable.push(key),store:{set:(key,value)=>updates.set(key,value)},pendingResultSessions:new Set([id]),reportToolWorkState:()=>reports++,resultsDelivered:0,recovery:{progress:()=>progress++}};vm.runInNewContext('switch(message.type){\n'+tail.slice(0,end)+'\n}',box);return {box,pendingAcks,cleared,acks,durable,updates,reports,progress};}for(const type of ['result-taken','result-failed'])test(type+' clears only its own acknowledgement timer',()=>{const r=runDeliveryCase(type,'tool-1');assert.deepEqual(r.cleared,[777]);assert.equal(r.pendingAcks.has('tool-1'),false);assert.equal(r.pendingAcks.get('other'),888);assert.deepEqual(r.acks,[['tool-1',type.slice(7)]]);if(type==='result-failed'){assert.equal(r.updates.get('tool-1').sendFailed,true);assert.equal(r.box.resultsDelivered,0);}if(type==='result-taken'){assert.equal(r.box.resultsDelivered,0);assert.equal(r.updates.size,0);}});test('a page notification without a persisted receipt cannot mark progress',()=>{const r=runDeliveryCase('result-delivered','tool-1');assert.deepEqual(r.cleared,[]);assert.equal(r.durable[0],r.box.message);assert.equal(r.box.resultsDelivered,0);assert.equal(r.progress,0);});