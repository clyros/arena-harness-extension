'use strict';

// The reminder to carry on hung off the page's own "reply-end" event. Arena often never sends one, so on those replies
// the repairs never ran at all: seen live in a fresh chat — two calls, a list at 0 of 4, the chat idle, and no reminder
// sent. The turn watchdog already concludes the reply is over; it now says so to the repairs as well.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const CONTENT = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'content.js'), 'utf8');

test('the watchdog runs the end-of-reply repairs', () => {
  const start = CONTENT.indexOf('function armTurnWatchdog()');
  const end = CONTENT.indexOf('function watchDelivery(', start);
  const body = CONTENT.slice(start, end);
  assert.match(body, /turn\.closed = true;/, 'it closes the turn');
  assert.match(body, /mainReplyEnd\(\{ sessionId: chatSessionId\(\), live: true, messageId: turn\.id, answer: '', toolCalled: false \}\)/,
    'and tells the repairs the reply is over');
});

test('the page\'s own word still runs them, and only once per reply', () => {
  assert.match(CONTENT, /case 'reply-end':[\s\S]{0,800}mainReplyEnd\(message\);/, 'the event path is untouched');
  assert.match(CONTENT, /if \(replyKey && nudgedReplies\.has\(replyKey\)\) return;/, 'a second reminder is refused');
});
