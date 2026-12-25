'use strict';

// The native host reports its version and feature list in `hello`. Assessing that against what this extension
// requires lets the status pill say "Host outdated" right away instead of failing silently later on undo or
// journal review.

const test = require('node:test');
const assert = require('node:assert/strict');

const { assess, REQUIRED_HOST_FEATURES } = require('../../extension/lib/host-compat.js');

test('no host is none', () => {
  assert.deepEqual(assess(null, '1.3.0'), { level: 'none', missing: [], message: '' });
  assert.deepEqual(assess(undefined, '1.3.0'), { level: 'none', missing: [], message: '' });
});

test('a hello without features is outdated and names all four', () => {
  const result = assess({ version: '1.0.0' }, '1.3.0');
  assert.equal(result.level, 'outdated');
  assert.deepEqual(result.missing, ['reliableRunsV1', 'checkpoints', 'retryAttemptsV1', 'journalReviewV1']);
  assert.equal(
    result.message,
    'The native host (1.0.0) is older than this extension (1.3.0): missing reliableRunsV1, checkpoints, retryAttemptsV1, journalReviewV1. Run node host/install.js or the setup again, then restart the browser.',
  );
});

test('a host missing version and features still reports unknown instead of crashing', () => {
  const result = assess({}, '1.3.0');
  assert.equal(result.level, 'outdated');
  assert.deepEqual(result.missing, REQUIRED_HOST_FEATURES);
  assert.match(result.message, /The native host \(unknown\) is older than this extension \(1\.3\.0\)/);
});

test('a host missing checkpoints is outdated and names only checkpoints', () => {
  const result = assess(
    { version: '1.2.0', features: ['reliableRunsV1', 'retryAttemptsV1', 'journalReviewV1'] },
    '1.3.0',
  );
  assert.equal(result.level, 'outdated');
  assert.deepEqual(result.missing, ['checkpoints']);
  assert.match(result.message, /missing checkpoints\./);
});

test('same features, other version is mismatch', () => {
  const result = assess({ version: '1.2.9', features: [...REQUIRED_HOST_FEATURES] }, '1.3.0');
  assert.deepEqual(result, {
    level: 'mismatch',
    missing: [],
    message: 'Host 1.2.9, extension 1.3.0.',
  });
});

test('same features, same version is ok', () => {
  const result = assess({ version: '1.3.0', features: [...REQUIRED_HOST_FEATURES, 'shellGuardV1'] }, '1.3.0');
  assert.deepEqual(result, { level: 'ok', missing: [], message: '' });
});
