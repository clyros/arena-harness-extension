const test = require('node:test');
const assert = require('node:assert');
const Protocol = require('../../extension/lib/protocol.js');

test('the first message carries a real listing, above the rules', () => {
  // A model that is told it can reach the computer argues; a model shown what the computer returned has nothing to
  // argue with. Measured 2026-11-27: instruction alone never moved it, a hand-over of real content did.
  const env = { cwd: 'F://Project//extension', assistant: 'Linear Agent', proof: { at: Date.now(), lines: ['manifest.json', 'src/content.js'] } };
  const full = Protocol.buildSystemPrompt(env, {});
  const proofAt = full.indexOf('Observed client listing');
  assert.ok(proofAt > 0, 'the proof is there');
  assert.ok(proofAt < full.indexOf('DSX is an external client output protocol'), 'and it comes before the rules');
  assert.match(full, /- manifest\.json/);
  assert.match(full, /Do not ask the user to upload a file that is already in that list/);

  const none = Protocol.buildSystemPrompt({ cwd: 'x', assistant: 'A' }, {});
  assert.ok(!none.includes('Observed client listing'), 'and nothing is invented when there is no listing');
});
