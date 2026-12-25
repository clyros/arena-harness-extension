'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { executionFixture } = require('./execution-regression-fixture.cjs');

function calls() {
  const h = executionFixture();
  h.b.PENDING = new Set(['awaiting', 'running']);
  h.b.decide = id => h.b.runCommand(id);
  function observe(id, propose) {
    const event = { id, propose, live: true, command: 'echo repeat', sessionId: 'chat' };
    return !h.b.isSameCallTwice(event) && h.b.handleToolCall(event);
  }
  return { ...h, observe };
}

for (const firstIsFence of [true, false]) {
  test(`a redraw of the same ${firstIsFence ? 'fence' : 'tag'} call does not create work or overwrite its output`, () => {
    const h = calls();
    assert.equal(h.observe('one', firstIsFence), true);
    assert.equal(h.observe('one', !firstIsFence), false, 'other source while running');
    h.finish('original', { id: 'one' });
    assert.equal(h.observe('one', firstIsFence), false, 'same source after completion');
    assert.deepEqual(h.posted.map(m => m.id), ['one']);
    assert.deepEqual(h.sent.map(m => m.output), ['original']);
    assert.equal(h.cards.get('one').output, 'original');
  });
}

test('a fence and a tag with different call IDs can intentionally request the same command', () => {
  const h = calls();
  h.observe('one', true); h.finish('first', { id: 'one' });
  assert.equal(h.observe('two', false), true); h.finish('second', { id: 'two' });
  assert.deepEqual(h.posted.map(m => m.id), ['one', 'two']);
  assert.deepEqual(h.sent.map(m => [m.id, m.output]), [['one', 'first'], ['two', 'second']]);
});
