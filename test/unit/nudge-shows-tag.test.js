'use strict';

// The reminder told the model to carry on "using a tag" and the model answered with prose: "Let me batch: read
// lib/script-hash.js + grep … Keep short." Nothing ran. The nudge now shows the tag itself and says plainly that
// describing the call does nothing.

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const Todo = require(path.join(__dirname, '..', '..', 'extension', 'lib', 'todo.js'));

test('the nudge shows a tag and says describing it does nothing', () => {
  const text = Todo.describeNudge([{ text: 'check the tree', status: 'pending' }]);
  assert.match(text, /writing the tag itself in your reply/, 'the tag is asked for');
  assert.match(text, /<dsx:read path="file"><\/dsx:read>/, 'with an example of one');
  assert.match(text, /Describing the call in prose does nothing: it does not run\./, 'and why prose is not enough');
  assert.match(text, /\[ \] check the tree/, 'the open task is still listed');
});
