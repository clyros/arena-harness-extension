(function(root){
  'use strict';
  function createService(outbox) {
    return async function handle(sender, message) {
      const {scope, batchId, attempt} = message;
      if (scope?.origin !== sender.origin) throw Error('Delivery origin mismatch');
      switch (message.action) {
        case 'prepare': return outbox.prepare(scope, batchId, message.batch);
        case 'begin': return outbox.begin(scope, batchId, message.confirmed === true);
        case 'bind': return outbox.bind(scope, batchId, attempt, message.submission);
        case 'accept': return outbox.accept(scope, batchId, attempt, message.evidence);
        case 'release': return outbox.release(scope, batchId, attempt);
        case 'recover': return outbox.recover(scope);
        case 'known-outcomes': return outbox.knownOutcomes(scope);
        case 'import-outcome': return outbox.importOutcome(scope,batchId,message.batch);
        default: throw Error('Unknown delivery action');
      }
    };
  }
  const api = {createService};
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.DSXOutboxService = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);