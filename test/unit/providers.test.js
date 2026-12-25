'use strict';

// What the one site in this build needs from the manifest and the registry, so the provider
// cannot be half wired. The original fork checked seven sites; here Arena is the whole registry.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Providers = require('../../extension/providers/registry.js');

const EXTENSION = path.join(__dirname, '..', '..', 'extension');
const manifest = JSON.parse(fs.readFileSync(path.join(EXTENSION, 'manifest.json'), 'utf8'));

test('every site in the registry has its own entries in the manifest, and a folder of providers', () => {
  for (const site of Object.values(Providers.SITES)) {
    const match = Providers.contentMatchOf(site);
    // The optional Obsidian appearance layer is its own arena-only document_idle block, not a provider world.
    const entries = manifest.content_scripts.filter((entry) => entry.matches.includes(match) && !(entry.js || []).includes('appearance/runtime.js'));
    assert.equal(entries.length, 2, `${site.id} has one entry for the page world and one for the extension's`);
    assert.ok(manifest.host_permissions.includes(`${site.origin}/*`), `${site.id} is allowed as a host`);
    assert.equal(entries.filter((entry) => entry.world === 'MAIN').length, 1);
    for (const file of ['net.js', 'ui.js', 'page.css']) assert.ok(fs.existsSync(path.join(EXTENSION, 'providers', site.id, file)), `providers/${site.id}/${file}`);
  }
  assert.equal(manifest.host_permissions.length, Object.keys(Providers.SITES).length, 'each site is allowed as a host, and nothing else is');
});

test('a site gets its own files only, and no file is loaded into both worlds', () => {
  for (const site of Object.values(Providers.SITES)) {
    const entries = manifest.content_scripts.filter((entry) => entry.matches.includes(Providers.contentMatchOf(site)));
    const page = entries.find((entry) => entry.world === 'MAIN').js;
    const extension = entries.find((entry) => entry.world !== 'MAIN').js;
    // Chrome injects a file once per extension, so a file named in both lists would only reach one world.
    assert.deepEqual(page.filter((file) => extension.includes(file)), [], `${site.id}: a file is in both worlds`);
    for (const other of Object.values(Providers.SITES)) {
      if (other.id === site.id) continue;
      assert.deepEqual([...page, ...extension].filter((file) => file.startsWith(`providers/${other.id}/`)), [], `${site.id} loads files of ${other.id}`);
    }
    assert.ok(page.includes(`providers/${site.id}/net.js`));
    assert.ok(extension.includes(`providers/${site.id}/ui.js`));
    assert.ok(page.indexOf('lib/protocol.js') < page.indexOf('lib/tool-scanner.js'), 'the scanner needs the protocol first');
    assert.ok(page.indexOf(`providers/${site.id}/net.js`) < page.indexOf('page-hook.js'), 'the network half is loaded before the hook that uses it');
    assert.ok(extension.indexOf('providers/registry.js') < extension.indexOf(`providers/${site.id}/ui.js`), 'the registry comes before the ui half');
    assert.ok(extension.indexOf('lib/adopt-ids.js') >= 0, 're-render recovery ids are available to the content script');
    assert.ok(extension.indexOf('lib/adopt-ids.js') < extension.indexOf('content.js'), 'the id helper loads before the content script');
    assert.equal(extension.at(-1), 'content.js', 'the content script starts last');
  }
});

test('the registry finds Arena by host and origin, and names the Agent Mode paths', () => {
  assert.equal(Providers.siteForHost('arena.ai').id, 'arena');
  assert.equal(Providers.siteForOrigin('https://arena.ai').id, 'arena');
  assert.equal(Providers.siteForHost('chat.deepseek.com'), null, 'the other sites are gone');
  assert.equal(Providers.siteForOrigin('https://claude.ai'), null);
  assert.equal(Providers.siteForHost('example.com'), null);
  assert.equal(Providers.chatPath(Providers.SITES.arena, 'abc'), '/agent/abc');
  assert.equal(Providers.SITES.arena.directChatPath, '/c/{id}', 'Direct chats still have their own address');
  assert.equal(Providers.SITES.arena.newChatPath, '/agent');
  assert.equal(Providers.contentMatchOf(Providers.SITES.arena), 'https://arena.ai/*');
  assert.deepEqual(Providers.origins().sort(), ['https://arena.ai']);
});

test('the shared code asks the site instead of naming one', () => {
  const content = fs.readFileSync(path.join(EXTENSION, 'content.js'), 'utf8');
  assert.doesNotMatch(content, /provider\.id === 'arena'/, 'a shared file branches on a site id');
  assert.match(content, /const STALE_CHECK_FILES = provider\.files/, 'the stale-script list comes from the registry');
  assert.match(content, /provider\.adoptIdentity === 'message-offset'/, 'adopt identity is a capability, not a site');
  assert.equal(Providers.SITES.arena.adoptIdentity, 'message-offset');
});

test('the registry gives the page of a known site its provider, and nothing elsewhere', () => {
  const sandbox = { location: { hostname: 'arena.ai' } };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(EXTENSION, 'providers', 'registry.js'), 'utf8'), sandbox);
  sandbox.DsxProviders.define('arena', { ui: { marker: true } });
  assert.equal(sandbox.DsxProviders.current().ui.marker, true);
  assert.equal(sandbox.DsxProviders.current().assistant, 'Arena');
  sandbox.location.hostname = 'example.com';
  assert.equal(sandbox.DsxProviders.current(), null);
  assert.throws(() => sandbox.DsxProviders.define('nope', {}), /Unknown provider/);
});

test('the Arena ui half gives the shared code everything it asks for', () => {
  for (const site of Object.values(Providers.SITES)) {
    const sandbox = { location: { hostname: site.host }, document: {}, Node: {} };
    vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(path.join(EXTENSION, 'providers', 'registry.js'), 'utf8'), sandbox);
    vm.runInContext(fs.readFileSync(path.join(EXTENSION, 'providers', site.id, 'ui.js'), 'utf8'), sandbox);
    const { ui } = sandbox.DsxProviders.current();
    for (const name of ['mount', 'sync', 'openFileDialog']) assert.equal(typeof ui.composer[name], 'function', `${site.id}: composer.${name}`);
    for (const name of ['idOf', 'rowOf', 'findList', 'setListChromeHidden', 'findNewChatButton']) assert.equal(typeof ui.sidebar[name], 'function', `${site.id}: sidebar.${name}`);
    assert.equal(typeof ui.sidebar.linkSelector, 'string');
    for (const name of ['rowOf', 'sentinelOf', 'codeBlockOf']) assert.equal(typeof ui.messages[name], 'function', `${site.id}: messages.${name}`);
    assert.equal(typeof ui.messages.selector, 'string');
    assert.equal(typeof ui.modelName, 'function');
    assert.equal(typeof ui.retry.defaultMs, 'number');
    assert.equal(typeof ui.retry.byReason, 'object');
    assert.ok(ui.thinking === null || (typeof ui.thinking.container === 'string' && typeof ui.thinking.content === 'string'), `${site.id}: thinking`);
    // Arena draws its banners as plain text with no stable selector. Leaving alerts null is
    // deliberate: guessing one would hide an ordinary warning as an account suspension.
    assert.equal(ui.alerts, null, 'Arena has no account-banner reader');
  }
});
