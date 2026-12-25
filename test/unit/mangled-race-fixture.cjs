'use strict';

const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const source = fs.readFileSync(require.resolve('../../extension/content.js'), 'utf8');
const start = source.indexOf('const MANGLED_OUTPUT = {');
const end = source.indexOf('function createPayloadTracker(', start);
assert.ok(start >= 0 && end > start, 'the recovery handler is present');
const handler = new vm.Script(source.slice(start, end));

module.exports = () => {
  const sent = [], timers = [];
  const box = {
    settings: { autoRecover: true }, messageIdOf: () => 'r',
    recoveryReplyDelivery: { has: () => false, send: message => sent.push(message) },
    mangledNudged: new Set(), continuedReplies: new Set(), unrunTagNudged: new Set(),
    recoveryEpoch: 1, streamStarts: 1, streamsOpen: 0,
    chatSessionId: () => 's', recoveryReplyContext: () => 'c', inSameSession: () => true,
    replyAlreadyRan: () => false, hasPendingToolWork: () => false,
    abortedSessions: new Set(), interactedDuringStream: false,
    recovery: { allowIncomplete: () => true },
    setTimeout: fn => timers.push(fn), INCOMPLETE_SETTLE_MS: 800,
  };
  handler.runInNewContext(box);
  return { box, sent, tick: () => timers.splice(0).forEach(fn => fn()) };
};
