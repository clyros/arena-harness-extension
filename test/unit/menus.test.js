'use strict';

// The tool-call budget had no control of its own: `maxToolSteps` and `stopAfterTasks` were reachable only from
// the service worker console, though the README offers both under the permission menu. The menu now draws them,
// and the label has to read back a value that was written by hand as well as one of the presets.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const MENUS = fs.readFileSync(path.join(__dirname, '..', '..', 'extension', 'menus.js'), 'utf8');

// The file builds its menus on demand; the labels are pure, so nothing has to be drawn to test them.
function menus() {
  const context = {};
  vm.createContext(context);
  vm.runInContext(MENUS, context);
  return context.DsxMenus;
}

const { TOOL_STEPS, toolStepsLabel } = menus();

test('the tool-call presets are the four the menu draws', () => {
  // Spread first: a map over an array built inside the vm returns an array from that realm, which strict
  // deepEqual refuses to match against one of ours.
  assert.deepEqual([...TOOL_STEPS].map((entry) => entry.value), [20, 50, 100, 0]);
});

test('a preset reads back as its own label', () => {
  assert.equal(toolStepsLabel(20), '20 calls');
  assert.equal(toolStepsLabel(100), '100 calls');
  assert.equal(toolStepsLabel(0), 'No limit');
});

test('a value written by hand reads back as its number of calls', () => {
  assert.equal(toolStepsLabel(37), '37 calls');
  assert.equal(toolStepsLabel('37'), '37 calls');
});

test('anything that is not a count falls back to the first preset', () => {
  for (const value of ['', null, undefined, true, false, 'abc', -5, NaN]) {
    assert.equal(toolStepsLabel(value), '20 calls', `${String(value)} falls back`);
  }
});
