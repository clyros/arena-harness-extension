// A tab keeps the content script it was loaded with, and reloading the extension does not touch tabs that are
// already open. A script whose port reconnects to the new worker looks perfectly healthy while running older code,
// which is how a fixed bug can still be live in the tab in front of the user. Comparing a hash of the file on disk
// with the one the tab loaded is what tells them apart.
//
// Not a security hash: it only has to change when the file changes, and it carries the length so a cut cannot
// collide with the text it was cut from.
(function (root) {
  'use strict';

  function hash(text) {
    const value = String(text === null || text === undefined ? '' : text);
    let digest = 5381;
    for (let index = 0; index < value.length; index += 1) {
      // djb2: multiply by 33 and add the character, kept inside 32 bits.
      digest = ((digest * 33) ^ value.charCodeAt(index)) >>> 0;
    }
    return `${value.length}:${digest.toString(16)}`;
  }

  const api = { hash };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.DsxScriptHash = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
