# MCP servers

The model can call the tools of the MCP servers you already set up for Claude Code and Codex. There is nothing to configure here: the native host reads their config files, starts the servers, lists their tools to the model in the hidden prompt, and runs the calls the model writes. A server behaves as it does in those two tools, because it is the same program speaking the same protocol, started with the same command, arguments and environment.

The host reads these places and nothing else:

| File | What is read |
| --- | --- |
| `~/.dsx/mcp.json` | `{ "mcpServers": { ... } }`, the same format as Claude Code's `.mcp.json`. Use it for a server only this tool should have. The host creates it, empty, the first time it lists the servers, and never changes it after that. A server that needs more than the 30 seconds allowed for coming up — a first `npx` run of one downloads it — can say so here with `startup_timeout_sec` or `startup_timeout_ms`, and cap one call with `tool_timeout_sec`. |
| `~/.claude.json` | The user servers (`mcpServers`) and the servers of the workspace you picked (`projects`), minus the ones turned off for it. `CLAUDE_CONFIG_DIR` moves it. |
| `~/.codex/config.toml` | The `[mcp_servers.*]` tables, with `startup_timeout_sec`, `tool_timeout_sec`, `enabled`, `enabled_tools`, `disabled_tools`, `cwd`, `bearer_token_env_var`, `http_headers` and `env_http_headers`. `CODEX_HOME` moves it. |

When the same name is in more than one place, `~/.dsx/mcp.json` wins, then Claude Code, then Codex. Both stdio servers (a command) and streamable HTTP servers (a url) work. `${NAME}` and `${NAME:-default}` are expanded in Claude Code entries, as Claude Code does. On Windows a command such as `npx` is found the way the shell finds it.

A project's own `.mcp.json` and `.codex/config.toml` are **not** read. They would make the host start a program named by a folder you may have just downloaded, which is the same risk as a hostile `AGENTS.md`, only worse. Put the server in one of the files above if you want it here.

The servers start when the page connects to the host and when you change workspace, and stay up until the browser closes the connection. A server that takes long to start does not hold back the others: its tools reach the model with your next message once it is ready. `/status` lists each server, where it came from and how many tools it gave, or why it failed. The list in the prompt is capped at about 14,000 characters: past that, descriptions are cut first, then argument names, and only then tools.

The model writes `<dsx:mcp server="github" tool="create_issue">{"title": "x"}</dsx:mcp>`, with the arguments as one JSON object. The card is titled `MCP github: create_issue` and shows the arguments. Every call asks for approval in Read Only and in Workspace Write, because a tool of someone else's server can do anything and its effect cannot be told from its name. Full access runs them at once, and "Always allow in this chat" works as it does for commands. The timeout is the one in the server's config (`tool_timeout_sec` in either file), 120 seconds without one, or the `timeout` attribute of the tag, up to 600 seconds.

The hidden prompt also tells the model where its own config lives on your machine: the user folder, its `AGENTS.md`, `mcp.json`, and the Claude Code and Codex files, with the format of an entry. So you can ask the chat to add an MCP server or change an instruction, and it edits the right file with its normal tools (which ask for approval like any write). The change is picked up when you reload the page or change workspace.

What is not supported: signing in to a server through a browser (OAuth), the old SSE transport, and anything a server asks of the client, such as sampling or roots. For an HTTP server that needs a token, put it in the headers, as `bearer_token_env_var` or `http_headers` in Codex or `headers` in Claude Code.

See also [Permission modes](../permissions.md) and [Security](../security.md).
