# Documentation

The [project README](../README.md) says what Arena Harness does. These pages explain how to install it, how to use it and how it is built.

This folder was inherited from the upstream WebChat Harness fork and describes the same features. Where a page lists several chat sites, read only the Arena parts: this build's registry, manifest and provider folder carry one site, `arena.ai`. [CHANGES](CHANGES.md) records exactly what was copied and what changed.

## Getting started

| Page | What is in it |
| --- | --- |
| [Installation](installation.md) | Register this build's native host, load the unpacked extension, Firefox, checks |
| [Usage](usage.md) | What the model can do and how the pieces fit together |
| [Permission modes](permissions.md) | What runs by itself and what asks you first |
| [Security](security.md) | What to know before you use Full access |

## Features

| Page | What is in it |
| --- | --- |
| [Slash commands](features/slash-commands.md) | The `/` menu in the composer |
| [Plan mode](features/plan-mode.md) | Look first, change nothing until you approve a plan |
| [Task list](features/task-list.md) | The list that stays above the composer |
| [Images, PDFs and documents](features/attachments.md) | Letting the model look at files that are not text |
| [Instruction files](features/instruction-files.md) | `AGENTS.md` and `CLAUDE.md` |
| [MCP servers](features/mcp-servers.md) | Using the MCP servers you already set up |
| [Side terminal](features/side-terminal.md) | A terminal docked beside the chat |
| [Projects](features/projects.md) | The sidebar grouped by folder |

## The provider

| Page | What is in it |
| --- | --- |
| [Arena](providers/arena.md) | Arena's composer, wire formats, Agent Mode lifecycle and fragile spots |

Arena is the only provider in this build.

## For developers

| Page | What is in it |
| --- | --- |
| [Changes](CHANGES.md) | Exact copy vs improvements, identity table, verification |
| [Architecture](architecture.md) | How the parts talk to each other, and what each file does |
| [Development](development.md) | Running the tests and cutting a release |
