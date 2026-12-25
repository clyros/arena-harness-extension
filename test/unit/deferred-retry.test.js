'use strict';

// Arena can take a result marker into its composer and never submit it — a run stopped mid-flight leaves the composer
// inert. The sender defers, reports the wait on the card, and only then reports a failure: the work was already done,
// and a premature "Send again" is what makes a person press it while the first submit is still on its way.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const HOOK = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'page-hook.js'), 'utf8');
const ARENA = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'providers', 'arena', 'ui.js'), 'utf8');
const CONTENT = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'content.js'), 'utf8');

test('a marker left in the composer is taken back before the result is reported failed', () => {
  const start = HOOK.indexOf('function failDeferredResults()');
  assert.notEqual(start, -1);
  const body = HOOK.slice(start, start + 2600);
  assert.match(body, /if \(area && composerText\(area\) === marker && \(deferred\.retries \|\| 0\) < 2\)/, 'only its own marker, and only twice');
  assert.match(body, /setComposerValue\(area, ''\);/, 'the stale marker is cleared');
  assert.match(body, /resultQueue\.unshift\(deferred\.entry\);/, 'and the entry goes back to the front of the queue');
  assert.ok(
    body.indexOf('resultQueue.unshift') < body.indexOf('retainStaleResult'),
    'the retry comes before the failure is recorded',
  );
});

test('a missed submit costs seconds, not a minute', () => {
  // A site whose submit lands in under a second should report a real failure quickly. The default stays short;
  // a provider that needs longer says so (Arena does, below).
  assert.match(HOOK, /const RESULT_DEFERRED_MAX_MS = 8000;/);
  assert.match(HOOK, /function deferredWindowMs\(\)[\s\S]{0,220}config\.deferredMaxMs/);
});

test('the card is told the page is holding the result before it is failed', () => {
  assert.match(HOOK, /const RESULT_DEFERRED_WARN_MS = 6000;/);
  assert.match(HOOK, /deferredResults\.set\(entry\.key, \{ entry, until: now \+ deferredWindowMs\(\), warnAt: now \+ RESULT_DEFERRED_WARN_MS, warned: false \}\)/);
  assert.match(HOOK, /if \(!deferred\.warned && deferred\.warnAt && now >= deferred\.warnAt\)[\s\S]{0,160}result-blocked/);
});

test('a page that is still writing extends the wait instead of failing', () => {
  // The stream counter says "writing"; the Stop control is up for the whole live turn, tool wait included, and
  // extending on it held every result until the run ended.
  assert.match(HOOK, /if \(activeStreams > 0\) deferred\.until = now \+ deferredWindowMs\(\);/);
  assert.doesNotMatch(HOOK, /if \(pageGenerating\(\) === true\) deferred\.until/);
});

test('Arena gives the Agent Mode submit path two minutes', () => {
  assert.match(ARENA, /deferredMaxMs: 120000,/);
  assert.match(CONTENT, /deferredMaxMs: Number\(ui\.deferredMaxMs\) \|\| 0/);
});

test('a stranded batch marker is recognised, and a live one is left alone', () => {
  const start = HOOK.indexOf('function clearStrandedMarker()');
  const body = HOOK.slice(start, start + 900);
  assert.match(body, /\/\^dsx-result:\(\[\\w\+\-\]\+\)\$\//, 'the pattern accepts the + of a batch');
  assert.match(body, /if \(pendingResults\.has\(key\) \|\| deferredResults\.has\(key\) \|\| staleResults\.has\(key\)\) return;/, 'a marker the hook is waiting on is not cleared');
  assert.match(HOOK, /clearStrandedMarker\(\);\n    \}/, 'and the sweep runs on the watcher, not only at load');
});
