'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require.resolve('../../extension/content.js'), 'utf8');

test('workspace selection persists by provider slug only after settings load', () => {
  const settings = { chatWorkspaces: { other: 'existing' } };
  const context = {
    settings, settingsReady: false, currentChatId: () => null, chatSessionId: () => 'slug',
    saveSettings: patch => Object.assign(settings, patch),
  };
  vm.runInNewContext(
    source.slice(source.indexOf('function isConcreteWorkspace('), source.indexOf('function hasExplicitWorkspaceBinding(')) +
    source.slice(source.indexOf('function selectWorkspace('), source.indexOf('function clearWorkspaceDiscovery(')),
    context,
  );
  context.selectWorkspace('early');
  assert.equal(settings.cwd, undefined);
  context.settingsReady = true;
  context.selectWorkspace('chosen');
  assert.equal(settings.chatWorkspaces.slug, 'chosen');
  assert.equal(settings.chatWorkspaces.other, 'existing');
  for (const invalid of [null, undefined, '   ']) context.selectWorkspace(invalid);
  assert.equal(settings.cwd, 'chosen');
  context.selectWorkspace('');
  assert.equal(settings.chatWorkspaces.slug, '');
  assert.equal(settings.cwd, '');
});
