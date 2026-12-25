// Compares what the native host reports in `hello` against the features this extension expects, so the status pill
// can flag an outdated host up front instead of letting undo or journal review fail silently later.
(function (root) {
  'use strict';

  const REQUIRED_HOST_FEATURES = ['reliableRunsV1', 'checkpoints', 'retryAttemptsV1', 'journalReviewV1'];

  function assess(hostInfo, extensionVersion) {
    if (!hostInfo || typeof hostInfo !== 'object') {
      return { level: 'none', missing: [], message: '' };
    }
    const advertised = Array.isArray(hostInfo.features) ? hostInfo.features : [];
    const missing = REQUIRED_HOST_FEATURES.filter((feature) => !advertised.includes(feature));
    const version = typeof hostInfo.version === 'string' && hostInfo.version ? hostInfo.version : '';
    const ext = typeof extensionVersion === 'string' && extensionVersion ? extensionVersion : '';
    if (missing.length) {
      return {
        level: 'outdated',
        missing,
        message: `The native host (${version || 'unknown'}) is older than this extension (${ext || 'unknown'}): missing ${missing.join(', ')}. Run node host/install.js or the setup again, then restart the browser.`,
      };
    }
    if (version && ext && version !== ext) {
      return {
        level: 'mismatch',
        missing: [],
        message: `Host ${version}, extension ${ext}.`,
      };
    }
    return { level: 'ok', missing: [], message: '' };
  }

  const api = { REQUIRED_HOST_FEATURES, assess };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.DsxHostCompat = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
