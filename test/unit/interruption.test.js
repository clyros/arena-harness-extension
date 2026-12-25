const test=require('node:test'),assert=require('node:assert/strict');const fs=require('node:fs'),vm=require('node:vm');const hook=fs.readFileSync('extension/page-hook.js','utf8');const box={transportInterrupted:false,transportEpoch:0,activeStreams:1,resultQueue:[{}],post:()=>{},TIMED_EVENTS:new Set(),Date,performance};
load('  function emit(event)','  function base64ToBytes',box);box.emit({type:'reply-interrupted'});
test('interruption holds queued entries',()=>{assert.equal(box.transportInterrupted,true);assert.equal(box.transportEpoch,1);assert.equal(box.activeStreams,0);assert.equal(box.resultQueue[0].interrupted,true);});
function load(from,to,box){const a=hook.indexOf(from),b=hook.indexOf(to,a);assert.ok(a>=0 && b>a);vm.createContext(box);vm.runInContext(hook.slice(a,b),box);}
function sender(){const b={Date,SEND_TIMEOUT_MS:1000,Protocol:{RESULT_MARKER_PREFIX:'m:'},transportEpoch:0,transportInterrupted:false,activeStreams:0,streamEpoch:0,routeOf:()=>'/A',net:null,consumedKeys:new Set(),pendingResults:new Map([['k','body']])};return b;}
function prepare(b){b.area={value:'draft',setAttribute(){},removeAttribute(){}};b.findComposer=()=>b.area;b.composerText=a=>a.value;b.setComposerValue=(a,v)=>(a.value=v,a);b.waitForSendable=async()=>true;return b;}
function wire(b){b.submitComposer=()=>assert.fail('unexpected submit');b.restoreComposerDraft=(a,v)=>{a.value=v;};load('  async function sendThroughComposer','  // ---- One reply',b);return b;}
test('stale delivery epoch is refused',async()=>{const b=wire(sender());b.transportEpoch=1;assert.equal((await b.sendThroughComposer({key:'k',transportEpoch:0})).interrupted,true);});
test('hydration interruption restores draft without submit',async()=>{const b=wire(prepare(sender()));b.delay=async()=>{b.transportInterrupted=true;b.transportEpoch++;};const r=await b.sendThroughComposer({key:'k'});assert.equal(r.interrupted,true);assert.equal(b.area.value,'draft');assert.equal(b.pendingResults.get('k'),'body');});
test('foreign interruption leaves current session alone',()=>{const b={...box,currentSession:'B',transportInterrupted:false};load('  function emit(event)','  function base64ToBytes',b);b.emit({type:'reply-interrupted',sessionId:'A'});assert.equal(b.transportInterrupted,false);});
async function navCase(){const b=wire(prepare(sender()));b.route='/A';b.routeOf=()=>b.route;
b.delay=async()=>{b.route='/B';b.area={...b.area,value:'new draft'};};const r=await b.sendThroughComposer({key:'k'});
assert.equal(r.interrupted,true);assert.equal(b.area.value,'new draft');} test('navigation preserves new draft',navCase);
function submittedCase(){const b=wire(prepare(sender()));Object.assign(b,{ACCEPT_WAIT_MS:1,COMPOSER_POLL_MS:1,delay:async()=>{},rememberDeliveredResult:()=>{},post:()=>{}});b.submitComposer=()=>{b.transportInterrupted=true;b.transportEpoch++;b.streamEpoch++;};return b;}
test('post-submit interruption is uncertain',async()=>{const b=submittedCase();const r=await b.sendThroughComposer({key:'k'});assert.equal(r.uncertain,true);assert.equal(b.pendingResults.get('k'),'body');});
test('post-submit navigation is uncertain',async()=>{const b=submittedCase();b.routeOf=()=>b.route||'/A';b.submitComposer=()=>{b.route='/B';};const r=await b.sendThroughComposer({key:'k'});assert.equal(r.uncertain,true);assert.equal(b.pendingResults.get('k'),'body');});
test('unconfirmed press is uncertain without navigation',async()=>{const b=submittedCase();let presses=0;b.submitComposer=()=>{presses++;};const r=await b.sendThroughComposer({key:'k'});assert.equal(r.uncertain,true);assert.equal(presses,1);assert.equal(b.pendingResults.get('k'),'body');});

test('an unrelated stream start leaves delivery uncertain',async()=>{const b=submittedCase();let presses=0;b.submitComposer=()=>{presses++;b.streamEpoch++;};const r=await b.sendThroughComposer({key:'k'});assert.equal(r.uncertain,true);assert.equal(presses,1);assert.equal(b.pendingResults.get('k'),'body');});

test('denied durable permit cannot touch composer',async()=>{const b=wire(sender());b.config={durableDelivery:true};b.requestDeliveryPermit=async()=>false;b.findComposer=()=>assert.fail('composer accessed');assert.equal((await b.sendThroughComposer({key:'k'})).uncertain,true);});test('sender waits for durable permission',async()=>{const b=submittedCase();b.config={durableDelivery:true};let grant,presses=0;b.requestDeliveryPermit=()=>new Promise(resolve=>{grant=resolve;});b.submitComposer=()=>{presses++;b.consumedKeys.add('k');};const result=b.sendThroughComposer({key:'k'});await Promise.resolve();assert.equal(presses,0);assert.equal(b.area.value,'draft');grant(true);await result;assert.equal(presses,1);});// End.
test('disabled send releases the exact attempt before permitting automatic retry',async()=>{
 const b=submittedCase();b.config={durableDelivery:true};b.requestDeliveryPermit=async entry=>{entry.attempt=7;return true;};
 let released,grant;b.releaseDeliveryPermit=entry=>{released=entry.attempt;return new Promise(r=>grant=r);};
 b.waitForSendable=async()=>false;b.submitComposer=()=>assert.fail('disabled send');const pending=b.sendThroughComposer({key:'k'});
 await new Promise(resolve=>setImmediate(resolve));assert.equal(released,7);grant(true);assert.equal((await pending).uncertain,false);
});
test('a disabled button can recover automatically; losing the subsequent response cannot',async()=>{
 const {createOutbox}=require('../../extension/lib/delivery-outbox');let db={};
 const box=createOutbox({get:async()=>structuredClone(db),set:async v=>{db=structuredClone(v);}});
 const scope={origin:'https://arena.ai',workspace:'/work',conversationId:'chat'},entry={key:'k',ids:['r']};
 await box.prepare(scope,entry.key,{ids:entry.ids,body:'body'});
 const b=submittedCase();b.config={durableDelivery:true};let presses=0,enabled=false,releases=0;
 b.requestDeliveryPermit=async e=>{e.attempt=(await box.begin(scope,e.key)).attempt;return true;};
 b.releaseDeliveryPermit=async e=>{await box.release(scope,e.key,e.attempt);releases++;return true;};
 b.waitForSendable=async()=>enabled;b.submitComposer=()=>{presses++;};
 assert.equal((await b.sendThroughComposer(entry)).uncertain,false);enabled=true;
 assert.equal((await b.sendThroughComposer(entry)).uncertain,true);
 assert.equal(releases,1);assert.equal(presses,1);assert.equal(entry.attempt,2);
 await assert.rejects(box.begin(scope,'k'),/confirmation/);assert.equal((await box.recover(scope))[0].batch.body,'body');
});
test('waitForSendable waits for delayed send button when preferSendButton is true', async () => {
  let button = null;
  let ticks = 0;
  const b = {
    Date,
    COMPOSER_POLL_MS: 1,
    delay: async () => { ticks += 1; if (ticks >= 4) button = { disabled: false, getAttribute: () => null }; },
    net: { preferSendButton: () => true, findSendButton: () => button },
  };
  load('  async function waitForSendable', '  const deliveryPermits=', b);
  const ok = await b.waitForSendable({}, Date.now() + 2000);
  assert.equal(ok, true);
  assert.ok(button !== null, 'waited until the preferred send button mounted');
});
test('handoff grace extends dynamically once pageAttempts marks the submission used', async () => {
  const b = wire(prepare(sender()));
  const attempts = new Map([['k', { used: false }]]);
  let ticks = 0;
  Object.assign(b, {
    ACCEPT_WAIT_MS: 500,
    RESULT_HANDOFF_GRACE_MS: 30,
    COMPOSER_POLL_MS: 10,
    pageAttempts: attempts,
    delay: async (ms) => {
      ticks += 1;
      await new Promise((r) => setTimeout(r, ms));
      if (ticks === 2) attempts.get('k').used = true;
      if (ticks === 8) b.pendingResults.delete('k');
    },
    rememberDeliveredResult: () => {},
    post: () => {},
  });
  b.submitComposer = () => { b.area.value = ''; };
  const r = await b.sendThroughComposer({ key: 'k' });
  assert.equal(r.accepted, true);
  assert.ok(ticks >= 8, 'extended handoff window kept waiting until result settled');
});

test('result-retryable-refusal re-arms active permit once and keeps handoff waiting past refusal', async () => {
  const entry = { key: 'r', ids: ['r'], pressed: true, deliveryUncertain: false };
  const active = { entry, attempt: 2, conversationId: 'chat', epoch: 1, route: '/c/chat', used: false };
  const box = {
    RESULT_MARKER: /^dsx-result:(\S+)$/,
    Protocol: { RESULT_MARKER_PREFIX: 'dsx-result:' },
    config: { durableDelivery: true },
    pageAttempts: new Map([['r', active]]),
    pendingResults: new Map([['r', 'saved result']]),
    transportEpoch: 1,
    transportInterrupted: false,
    activeStreams: 0,
    resultQueue: [],
    routeOf: () => '/c/chat',
    TIMED_EVENTS: new Set(),
    post: () => {},
    Date,
    performance: { now: () => 0 },
  };
  load('  function rewritePrompt(', '  function adoptText(', box);
  load('  function emit(event)', '  function base64ToBytes', box);

  const req1 = { awaitReceipt: true, sessionId: 'chat' };
  assert.equal(box.rewritePrompt(req1, 'dsx-result:r', {}), 'saved result');
  assert.equal(active.used, true);

  box.emit({ type: 'result-retryable-refusal', batchKey: 'r', ids: ['r'], attempt: 2, waitMs: 12000 });
  assert.equal(active.used, false, 'refusal re-arms permit for retry');
  assert.ok(active.retryDeadline >= Date.now() + 10000);

  const req2 = { awaitReceipt: true, sessionId: 'chat' };
  assert.equal(box.rewritePrompt(req2, 'dsx-result:r', {}), 'saved result');
  assert.equal(req2.attempt, 2);
  assert.equal(active.retryDeadline, 0);
  assert.ok(active.handoffDeadline > Date.now());

  // Cannot re-arm a second time on the same permit attempt.
  box.emit({ type: 'result-retryable-refusal', batchKey: 'r', ids: ['r'], attempt: 2, waitMs: 12000 });
  assert.equal(active.used, true, 'retry re-arm is capped at once per attempt');
});

test('sendThroughComposer keeps waiting across retryDeadline while retry is pending', async () => {
  const b = wire(prepare(sender()));
  const attempts = new Map([['k', { used: true, retryDeadline: Date.now() + 180, handoffDeadline: 0 }]]);
  let ticks = 0;
  Object.assign(b, {
    ACCEPT_WAIT_MS: 500,
    RESULT_HANDOFF_GRACE_MS: 20,
    COMPOSER_POLL_MS: 10,
    pageAttempts: attempts,
    delay: async (ms) => {
      ticks += 1;
      await new Promise((r) => setTimeout(r, ms));
      if (ticks === 4) {
        const a = attempts.get('k');
        a.retryDeadline = 0;
        a.handoffDeadline = Date.now() + 150;
      }
      if (ticks === 10) b.pendingResults.delete('k');
    },
    rememberDeliveredResult: () => {},
    post: () => {},
  });
  b.submitComposer = () => { b.area.value = ''; };
  const r = await b.sendThroughComposer({ key: 'k' });
  assert.equal(r.accepted, true);
  assert.ok(ticks >= 10);
});

test('waitForSendable returns false instead of pressing Enter when preferSendButton is true and button never mounts', async () => {
  const b = {
    Date,
    COMPOSER_POLL_MS: 5,
    delay: (ms) => new Promise((r) => setTimeout(r, ms)),
    net: { preferSendButton: () => true, findSendButton: () => null },
  };
  load('  async function waitForSendable', '  const deliveryPermits=', b);
  const ok = await b.waitForSendable({}, Date.now() + 40);
  assert.equal(ok, false, 'missing preferred send button must release permit rather than trigger Enter');
});

test('waitForSendable dispatches a bubbling focusin flush when the send button stays disabled', async () => {
  let clock = 1000;
  const button = { disabled: true, getAttribute: () => null };
  const dispatched = [];
  const area = {
    isConnected: true,
    dispatchEvent(event) {
      dispatched.push({ type: event.type, bubbles: event.bubbles, at: clock });
      if (event.type === 'focusin' && event.bubbles === true) button.disabled = false;
      return true;
    },
  };
  class FakeFocusEvent {
    constructor(type, init) {
      this.type = type;
      this.bubbles = Boolean(init && init.bubbles);
    }
  }
  const b = {
    Date: { now: () => clock },
    FocusEvent: FakeFocusEvent,
    COMPOSER_POLL_MS: 50,
    delay: async (ms) => { clock += ms; },
    net: { preferSendButton: () => true, findSendButton: () => button },
  };
  load('  async function waitForSendable', '  const deliveryPermits=', b);
  const ok = await b.waitForSendable(area, clock + 5000);
  assert.equal(ok, true, 'button became enabled after the synthetic focusin flush');
  assert.equal(dispatched.length, 1, 'dispatched exactly once after the disabled threshold');
  assert.deepEqual(dispatched[0], { type: 'focusin', bubbles: true, at: 1150 });
});

test('waitForSendable does not dispatch focusin when the send button enables promptly on its own', async () => {
  let clock = 1000;
  const button = { disabled: true, getAttribute: () => null };
  const dispatched = [];
  const area = {
    isConnected: true,
    dispatchEvent(event) {
      dispatched.push(event);
      return true;
    },
  };
  class FakeFocusEvent {
    constructor(type, init) {
      this.type = type;
      this.bubbles = Boolean(init && init.bubbles);
    }
  }
  const b = {
    Date: { now: () => clock },
    FocusEvent: FakeFocusEvent,
    COMPOSER_POLL_MS: 30,
    delay: async (ms) => {
      clock += ms;
      if (clock >= 1060) button.disabled = false;
    },
    net: { preferSendButton: () => true, findSendButton: () => button },
  };
  load('  async function waitForSendable', '  const deliveryPermits=', b);
  const ok = await b.waitForSendable(area, clock + 5000);
  assert.equal(ok, true);
  assert.equal(dispatched.length, 0, 'healthy pages that enable under 150 ms receive zero synthetic events');
});

test('waitForSendable dispatches a bubbling focusin flush when a preferred send button stays unmounted', async () => {
  let clock = 2000;
  let button = null;
  const dispatched = [];
  const area = {
    isConnected: true,
    dispatchEvent(event) {
      dispatched.push({ type: event.type, bubbles: event.bubbles, at: clock });
      if (event.type === 'focusin' && event.bubbles === true) button = { disabled: false, getAttribute: () => null };
      return true;
    },
  };
  class FakeEvent {
    constructor(type, init) {
      this.type = type;
      this.bubbles = Boolean(init && init.bubbles);
    }
  }
  const b = {
    Date: { now: () => clock },
    Event: FakeEvent,
    COMPOSER_POLL_MS: 100,
    delay: async (ms) => { clock += ms; },
    net: { preferSendButton: () => true, findSendButton: () => button },
  };
  load('  async function waitForSendable', '  const deliveryPermits=', b);
  const ok = await b.waitForSendable(area, clock + 5000);
  assert.equal(ok, true, 'fallback to Event constructor still flushes an unmounted preferred button');
  assert.equal(dispatched.length, 1);
  assert.deepEqual(dispatched[0], { type: 'focusin', bubbles: true, at: 2500 });
});