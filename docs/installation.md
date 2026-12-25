# Installation

Arena Harness is installed from this folder, not from an upstream release. It needs Node.js 18 or newer for the native host; the browser side has no build step and no dependencies.

Developed and tested on Windows with Chrome. The host also supports macOS and Linux, and Firefox 140 or newer, but those have had less use.

## 1. Register the native host

From the project root (the folder that holds both `extension/` and `host/`):

```bash
node host/install.js
```

The script computes this build's Chromium id from `extension/manifest.json`, writes a launcher pointing at this tree's `host/host.js`, registers `com.arena.harness.host` for Chromium browsers and Firefox, and prints the id. Pass `--browsers brave,chrome` to narrow the list. `node host/install.js --uninstall` removes it.

Run it again if you move the folder or change your Node installation: the absolute path of the launcher is written into the registration.

On Windows, run it from a normal terminal. A packaged desktop app can get a private copy of the registry, so a registration made inside one is invisible to a browser you start yourself.

The host name and extension id are deliberately different from WebChat Harness's, so both extensions can be installed at once. Registering this one does **not** remove or overwrite the upstream host.

## 2. Load the extension

Open `chrome://extensions` (or `brave://extensions`, `edge://extensions`), turn on **Developer mode**, click **Load unpacked** and select this project's `extension` folder. Restart the browser.

Open `https://arena.ai/agent`. The pill at the top right should read `Shell · Connected`. If it says `Not connected`, check the registration from step 1; if it says `Reload page`, the page hook did not install, so reload the tab.

For Firefox: open `about:debugging#/runtime/this-firefox`, **Load Temporary Add-on**, and pick `extension/manifest.json`. `node installer/build-firefox.js` packs an unsigned zip for signing.

## 3. Check it

```bash
npm run verify     # manifest, registry, host identity, bridge guards, script parsing
npm run smoke-host # one real native-messaging frame to the host
npm test           # Arena-focused unit suite
```

## Updates

There is no release channel for this build, and the upstream GitHub release poll is off by default. To pick up changes, replace the files, run `node host/install.js` again if the folder moved, and reload the unpacked extension from `chrome://extensions`.

`chrome.storage.local.set({ checkForUpdates: false })` in the service worker console keeps it off; setting it to `true` would compare against the upstream project's releases and is not recommended here.
