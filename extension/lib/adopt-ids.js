(function (root) {
  'use strict';

  function newInstanceId() {
    if (root.crypto && typeof root.crypto.randomUUID === 'function') return root.crypto.randomUUID();
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  }

  function safeId(value) {
    return typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value) ? value : '';
  }

  const TOOL_TAG = /<dsx:([a-z][a-z0-9_-]*)\b[^>]*\/\s*>|<dsx:([a-z][a-z0-9_-]*)\b[^>]*>[\s\S]*?<\/dsx:\2\s*>/gi;

  // Arena can insert or remove prose rows when it redraws a stored message. Fingerprint only the tool markup, not
  // its row number or surrounding prose, so the same recovered call keeps one identity across those redraws.
  function toolFingerprint(value) {
    const text = String(value || '');
    const tags = [];
    TOOL_TAG.lastIndex = 0;
    let match;
    while ((match = TOOL_TAG.exec(text))) tags.push(match[0].replace(/\r\n?/g, '\n'));
    if (!tags.length) return '';
    const source = tags.join('\n');
    let hash = 14695981039346656037n;
    for (const character of source) {
      hash ^= BigInt(character.codePointAt(0));
      hash = BigInt.asUintN(64, hash * 1099511628211n);
    }
    return `${source.length.toString(36)}_${hash.toString(36)}`;
  }

function toolTags(value){TOOL_TAG.lastIndex=0;return Array.from(String(value||'').matchAll(TOOL_TAG),m=>m[0]);}
  function toolCallCount(value) {
    const text = String(value || '');
    let count = 0;
    TOOL_TAG.lastIndex = 0;
    while (TOOL_TAG.exec(text)) count += 1;
    return count;
  }

  // Assistant rows can be inserted or removed as the site finalizes its thought blocks. Use the position among
  // rows that actually contain a tool tag, so a prose-only row cannot mint a second id for the same recovered call.
  function toolRowIndex(rows, row, isToolRow) {
    if (!Array.isArray(rows) || typeof isToolRow !== 'function') return -1;
    let index = 0;
    for (const candidate of rows) {
      if (candidate === row) return isToolRow(candidate) ? index : -1;
      if (isToolRow(candidate)) index += 1;
    }
    return -1;
  }

  // A stored message id makes history adoption stable across reloads. Pages without one use a per-document nonce,
  // because the executed-call list survives navigation in sessionStorage and a bare counter can collide there.
  function createAdoptIdFactory(instanceId = newInstanceId()) {
    const fallback = safeId(instanceId) || newInstanceId();
    return function createAdoptId({ messageId, rowIndex, fingerprint, occurrence, sequence } = {}) {
      const message = safeId(messageId);
      const stableFingerprint = safeId(fingerprint);
      const duplicateIndex = Number.isSafeInteger(occurrence) && occurrence >= 0 ? occurrence + 1 : 1;
      if (message && stableFingerprint) return `${message}-${stableFingerprint}-${duplicateIndex}`;
      const index = Number.isSafeInteger(rowIndex) && rowIndex >= 0 ? rowIndex + 1 : 0;
      const fallbackIndex = Number.isSafeInteger(sequence) && sequence > 0 ? sequence : 1;
      if (message) return `${message}-${index || fallbackIndex}`;
      return `${fallback}-${fallbackIndex}`;
    };
  }

  // The id of a call that can be named by its message. It is the same string `createAdoptId` builds for a stable
  // identity, exposed on its own so a pass can ask "was this adopted?" without minting an id (and without touching
  // the sequence the unstable path counts on).
  function stableAdoptId({ messageId, fingerprint, occurrence } = {}) {
    const message = safeId(messageId);
    const stableFingerprint = safeId(fingerprint);
    if (!message || !stableFingerprint) return '';
    const duplicateIndex = Number.isSafeInteger(occurrence) && occurrence >= 0 ? occurrence + 1 : 1;
    return `${message}-${stableFingerprint}-${duplicateIndex}`;
  }

  const api = { toolTags, createAdoptIdFactory, stableAdoptId, toolRowIndex, toolFingerprint, toolCallCount };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.DsxAdoptIds = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
