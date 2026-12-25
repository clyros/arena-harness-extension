# Providers

This build ships one provider: [Arena](arena.md), covering both `arena.ai/agent` and `arena.ai/c/<id>`. The tools, approval cards, native host and permission modes are described there together with how the extension talks to the page: see [Architecture](../architecture.md#providers).

| Provider | Site | Status | Page |
| --- | --- | --- | --- |
| Arena | arena.ai | Supported, Agent Mode and Direct | [arena.md](arena.md) |

The other pages in this folder came from the upstream WebChat Harness fork and describe sites this build no longer ships. They are kept as reference only; the registry and manifest here name Arena alone.

## What the Arena page describes

- **Where it runs:** the site, the browsers it was tried in, and the account it needs.
- **Controls in the page:** what the extension draws in Arena's composer and how Arena's own buttons are used.
- **Limits:** how fast messages may come, file sizes, and how long a result marker may wait for its submit.
- **Features that depend on the site:** thinking blocks, token counts, the sidebar [projects](../features/projects.md), file upload.
- **Known fragile spots:** the private API and page structure the extension relies on, including the Agent Mode lifecycle.
