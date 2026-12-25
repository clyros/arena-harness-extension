'use strict';

// Selectors measured live on arena.ai/agent and arena.ai/c/<id> on 2026-11-24. The upstream
// provider missed both the Agent Mode "New Chat" link and the model row's real source.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const EXTENSION = path.join(__dirname, '..', '..', 'extension');
const REGISTRY = fs.readFileSync(path.join(EXTENSION, 'providers', 'registry.js'), 'utf8');
const UI = fs.readFileSync(path.join(EXTENSION, 'providers', 'arena', 'ui.js'), 'utf8');

function uiOn(nodes) {
  const element = (text, extra = {}) => ({ innerText: text, textContent: text, ...extra });
  const document = {
    querySelector: (selector) => nodes[selector] || null,
    querySelectorAll: (selector) => (nodes[`all:${selector}`] || []).map((text) => element(text)),
    createElement: () => element(''),
  };
  const sandbox = {
    location: { hostname: 'arena.ai', href: 'https://arena.ai/agent', pathname: '/agent' },
    document,
    Node: {},
    URL,
    WeakSet,
    Date,
  };
  vm.createContext(sandbox);
  vm.runInContext(REGISTRY, sandbox);
  vm.runInContext(UI, sandbox);
  return sandbox.DsxProviders.current().ui;
}

test('Agent Mode is named from the page mode control, not an invented model', () => {
  const ui = uiOn({ 'button[role="combobox"][aria-label="Mode"]': { innerText: 'Agent' } });
  assert.equal(ui.modelName(), 'Arena Agent');
});

test('a Direct chat names the model the page itself shows', () => {
  const ui = uiOn({ 'all:button[aria-label="Model"]': ['gemini-4-argon-high'] });
  assert.equal(ui.modelName(), 'gemini-4-argon-high');
});

test('the "Model" placeholder on Agent Mode is not read as a model name', () => {
  const ui = uiOn({
    'all:button[aria-label="Model"]': ['Model'],
    'button[role="combobox"][aria-label="Mode"]': { innerText: 'Agent' },
  });
  assert.equal(ui.modelName(), 'Arena Agent');
});

test('the Agent Mode New Chat link is found', () => {
  const link = { href: '/agent', textContent: 'New Chat' };
  const ui = uiOn({ 'a[href="/agent"]': link });
  assert.equal(ui.sidebar.findNewChatButton(), link);
});

test('the registry points helpers and chat viewers at Agent Mode', () => {
  const sandbox = { location: { hostname: 'arena.ai' } };
  vm.createContext(sandbox);
  vm.runInContext(REGISTRY, sandbox);
  const Providers = sandbox.DsxProviders;
  assert.equal(Providers.chatPath(Providers.SITES.arena, 'abc'), '/agent/abc');
  assert.equal(Providers.SITES.arena.directChatPath, '/c/{id}');
});
