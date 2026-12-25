'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { resetsChatBudget, minifiedSource } = require('../../tools/source-checks.js');

test('budget resets must be in the chat-change branch regardless of its length', () => {
  const resets = ['toolSteps = 0;', 'tasksComplete = false;', 'stepLimitHit = false;', 'readResults.clear();'];
  function branch(lines) {
    return [
      'if (lastChatSession === null) lastChatSession = session;',
      'else if (session !== lastChatSession) {',
      '  // ' + 'x'.repeat(1000),
      ...lines.map(line => '  ' + line),
      '}',
    ].join('\n');
  }
  assert.ok(resetsChatBudget(branch(resets)));
  for (const missing of resets) {
    const incomplete = branch(resets.filter(line => line !== missing));
    assert.equal(resetsChatBudget(incomplete + '\n' + missing), false, missing);
  }
});

test('inline artwork does not hide minified JavaScript in the same file', () => {
  const payload = 'AAAA'.repeat(1000);
  const images = ['jpeg', 'webp', 'avif'].map(type => '"data:image/' + type + ';base64,' + payload + '"');
  const art = 'const images = [' + images.join(',') + '];\n';
  const packed = 'work();'.repeat(300);
  assert.equal(minifiedSource(art), null);
  assert.ok(minifiedSource(packed));
  assert.ok(minifiedSource(art + packed));
  assert.ok(minifiedSource('const text = "' + payload + '";'));
  assert.ok(minifiedSource('const data = "data:application/javascript;base64,' + payload + '";'));
});
