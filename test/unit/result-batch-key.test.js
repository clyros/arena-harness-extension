'use strict';

// A batched marker is `dsx-result:<id>+<id>`, and the entry behind it is looked up under that joined key. The key
// changes whenever another result joins the same turn — the entry is re-keyed and its body moved with it — so the
// joined lookup can miss even though both bodies are still held. Measured 2026-11-23 on Gemini: two calls in one turn
// (a glob and a read) were batched, the marker went to the model verbatim, and it answered that it could only see a
// reference id.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const HOOK = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'page-hook.js'), 'utf8');

function rewritePromptBody() {
  const start = HOOK.indexOf('function rewritePrompt(');
  assert.notEqual(start, -1, 'the marker is read in one place');
  return HOOK.slice(start, start + 6000);
}

test('a batched marker whose entry was re-keyed still finds its bodies', () => {
  const body = rewritePromptBody();
  assert.match(body, /if \(!request\.awaitReceipt && ids\.length > 1\)/, 'legacy providers can assemble parts; receipt-based delivery requires the exact batch');
  assert.match(body, /pendingResults\.get\(id\)/, 'from what is still queued');
  assert.match(body, /staleResults\.get\(id\)/, 'and from what was kept after the wait');
  assert.match(body, /return parts\.join\('\\n\\n'\)/, 'the bodies are answered together');
});

test('the parts are tried before the model is told the result is gone', () => {
  const body = rewritePromptBody();
  const fallback = body.indexOf('ids.length > 1');
  const giveUp = body.indexOf('no longer available');
  assert.notEqual(giveUp, -1, 'the give-up wording is still there for a marker with nothing behind it');
  assert.ok(fallback < giveUp, 'a marker with a body is answered with the body, not with an apology');
});

test('every id in the batch is marked delivered, not just the first', () => {
  const body = rewritePromptBody();
  const start = body.indexOf('ids.length > 1');
  const end = body.indexOf('no longer available');
  const section = body.slice(start, end);
  assert.match(section, /for \(const id of ids\)/, 'the loop is over the whole batch');
  assert.match(section, /post\(\{ type: 'result-delivered', id \}\)/, 'so each card stops offering "Send again"');
});
