'use strict';
const fs = require('node:fs');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const source = fs.readFileSync(require.resolve('../../extension/background.js'), 'utf8');

function event() {
  const emitter = new EventEmitter();
  return { addListener: fn => emitter.on('message', fn), fire: value => emitter.emit('message', value) };
}
function storage() {
  const db = {};
  return {
    async get(key) { return structuredClone(typeof key === 'string' ? { [key]: db[key] } : { ...key, ...db }); },
    async set(patch) { Object.assign(db, structuredClone(patch)); },
  };
}
function port() {
  const messages = [], delivered = new EventEmitter();
  return {
    messages, onMessage: event(), onDisconnect: event(),
    postMessage(m) { messages.push(structuredClone(m)); delivered.emit('message', m); },
    waitFor(matches) {
      const found = messages.find(matches);
      if (found) return Promise.resolve(found);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { delivered.off('message', receive); reject(Error('Timed out waiting for routed message')); }, 10000);
        function receive(m) {
          if (!matches(m)) return;
          clearTimeout(timer); delivered.off('message', receive); resolve(m);
        }
        delivered.on('message', receive);
      });
    },
  };
}
function worker(session = storage()) {
  const native = port();
  const local = storage();
  const runtime = { id: 'ext', onInstalled: event(), onStartup: event(), onConnect: event(), connectNative: () => native,
    getManifest: () => ({ version: '1.0.0' }) };
  vm.runInNewContext(source, { chrome: { runtime, storage: { local, session } }, crypto: require('node:crypto').webcrypto,
    DsxUpdateCheck: require('../../extension/lib/update-check.js'), DsxProviders: require('../../extension/providers/registry.js') });
  function tab(tabId, documentId = `doc-${tabId}`) {
    const p = Object.assign(port(), { name: 'dsx-tab', sender: { id: runtime.id, origin: 'https://arena.ai', tab: { id: tabId }, documentId } });
    runtime.onConnect.fire(p);
    return p;
  }
  return { session, native, tab, runtime, local };
}
module.exports = { worker };
