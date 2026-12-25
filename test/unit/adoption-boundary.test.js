'use strict';

// 1.1.8 re-lands the past-chat guards and the title cleaner on top of the boundary-aware adoption from the
// later builds. The pairing is the whole point: 1.1.5 shipped the guard without the boundary, and a reply Arena
// recovered without the stream filter seeing it was refused, so five raw <dsx:read> blocks stayed on screen
// instead of running. Lock the combination here so it cannot be halved again.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const CONTENT = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'content.js'), 'utf8');

function bodyOf(startMarker, endMarker) {
  const start = CONTENT.indexOf(startMarker);
  assert.ok(start >= 0, `${startMarker} remains in content.js`);
  const end = CONTENT.indexOf(endMarker, start);
  assert.ok(end > start, `${endMarker} remains after ${startMarker}`);
  return CONTENT.slice(start, end);
}

// The gates and the boundary now live in shared helpers above adoptRawTags(), so the display scrub can
// honour the same decision. The slice covers both helpers and the adoption loop that uses them.
const ADOPTION = bodyOf('  // Both passes must agree', '\n  function hideResultMessages');

test('the past-chat guard and the recovered-reply boundary ship together', () => {
  assert.match(ADOPTION, /if \(session && !liveSessions\.has\(String\(session\)\)\) return false;/, 'a history chat is refused before any row is read');
  assert.match(ADOPTION, /const liveRow = .*liveMessageIds\.has/, 'the last live answer is tracked');
  assert.match(ADOPTION, /if \(liveBoundary && liveBoundary !== row/, 'the job boundary is a DOM position, not a time');
  assert.match(ADOPTION, /compareDocumentPosition\(row\) & Node\.DOCUMENT_POSITION_FOLLOWING/, 'a recovered reply follows the boundary');
  assert.match(ADOPTION, /const eligible = adoptionEligibility\(selector\);/, 'both helpers are used by adoption');
  assert.match(ADOPTION, /if \(!rowEligible\) continue;/, 'a row from before the job is still history');
});

test('the boundary is drawn at the first live reply and dropped on a chat change', () => {
  const streamStart = bodyOf("      case 'stream-start':", "      case 'stream-end':");
  assert.match(streamStart, /liveSessions\.add\(String\(message\.sessionId\)\)/, 'the live chat is recorded');
  assert.match(streamStart, /liveBoundary = rows\[rows\.length - 1\] \|\| null;/, 'the boundary is the last answer on screen');
  const replyEnd = bodyOf("      case 'reply-end':", "      case 'result-taken':");
  assert.match(replyEnd, /liveMessageIds\.add\(String\(message\.messageId\)\)/, 'a seen end is recorded');
  const chatChange = bodyOf('    // A chat change in the same tab', '    decorateCodeBlocks();');
  assert.match(chatChange, /bumpRecoveryEpoch\(\)/, 'leaving the chat invalidates armed repairs');
  assert.match(chatChange, /liveBoundary = null;/, 'and drops the boundary');
  assert.match(chatChange, /turn = null;/, 'and drops the open turn');
});

test('every repair timer is scoped to the epoch and to the chat it was armed for', () => {
  assert.ok((CONTENT.match(/const epoch = recoveryEpoch;/g) || []).length >= 5, 'the timers all capture the epoch');
  assert.ok((CONTENT.match(/inSameSession\(message\.sessionId\)/g) || []).length >= 4, 'and refuse another chat');
  assert.match(CONTENT, /addEventListener\('visibilitychange'[\s\S]{0,200}bumpRecoveryEpoch\(\)/, 'hiding the tab bumps the epoch');
  assert.match(CONTENT, /function armTurnWatchdog\(\) \{[\s\S]{0,500}if \(epoch !== recoveryEpoch\) return;/, 'the watchdog does not flush a stale turn');
});

test('the title cleaner reaches tooltips and accessible names', () => {
  const trim = bodyOf('  function trimInjected(root) {', '\n  // A re-render puts the closing list');
  assert.match(trim, /cleanTitle\(text\)/, 'the link text is cleaned');
  assert.match(trim, /\['title', 'aria-label'\]/, 'the tooltip and the accessible name are cleaned too');
  assert.match(trim, /setAttribute\(attribute, cleanTitle\(value\)\)/, 'and written back');
});

test('a message that stops carrying a tag is shown again', () => {
  // Measured live on Linear 2026-11-26: the site updates its own agent message in place, so the row adoption read a
  // tag from held the finished answer a moment later. `dsx-hidden` stayed on it and the answer never appeared —
  // two replies in the DOM, both editors hidden, nothing on screen. The marker has to be re-checked every pass.
  assert.ok(CONTENT.includes('if (row.dataset.dsxAdopted) {'), 'the marker is looked at, not just tested');
  assert.ok(CONTENT.includes("delete row.dataset.dsxAdopted;"), 'a marker without its tag is dropped');
  assert.ok(CONTENT.includes("row.classList.remove('dsx-hidden');"), 'and the message is shown again');
});
