# Development

## Checks

```bash
npm run verify     # manifest, registry, host identity, bridge guards, script parsing
npm run smoke-host # one real native-messaging frame to host/host.js
npm test           # the Arena-focused unit suite
```

`npm run check` runs the parse check and the unit suite together. The suite is Arena-only: `arena-*.test.js` covers the provider's stream, history and selectors; `content-*.test.js` and `result-*.test.js` cover the shared page hook and the result queue; `protocol-*.test.js` covers the prompt and result format. `test/unit/bridge-harness.js` performs the document_start handshake that the real content script does, for the harnesses that run `page-hook.js` in a VM.

`test/manual/context-probe.js` is not a test but a measurement. It sends one message of about 1,000,000 tokens from your own page, with five codes hidden in it, and reports what the site counted, whether it refused the message, and which codes the model could read back. The steps are at the top of the file. It uses your account: only run it when you want that.

## Releasing

This build has no release channel and the upstream update check is off by default. One command runs every gate (`check-extension`, `verify`, `npm test`, `smoke-host`), builds the Chromium and Firefox packages, and writes `dist/<version>/SHA256SUMS`:

```bash
npm run release                           # clean working tree required
npm run release -- --version 1.4.0        # bump manifest, package.json and package-lock.json first
npm run release -- --setup                # also build the Windows setup exe (Windows only)
npm run release -- --allow-dirty          # local test build on uncommitted edits
```

For an unpacked source install, reload the extension in `chrome://extensions` and reload the chat tab. Individual builders remain callable (`node installer/build-chromium.js`, `node installer/build-firefox.js`, `installer/build.ps1`).

See also [Architecture](architecture.md) and [Installation](installation.md).
