# Feedback

Arena Harness is a local, one-site fork of WebChat Harness 0.15.7. It has no public issue tracker of its own: the `/feedback` command opens this page rather than filing anything on someone else's repository.

If something broke, the useful report is:

- the page you were on (`/agent` or `/c/<id>`), the browser and its version;
- the status pill's text (top right);
- the last lines of the browser console and, if the host was involved, the service worker console;
- what the model wrote and what the card showed.

Nothing here is sent anywhere. The extension makes no request beyond Arena's own and, when enabled, a GitHub release check that this build leaves off by default.
