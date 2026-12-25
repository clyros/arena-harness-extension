# Permission modes

The permission button in the composer opens a menu of presets.

| Preset | What happens |
| --- | --- |
| Plan Mode | `read`, `glob` and `grep` run by themselves inside the workspace. `write`, `edit` and MCP calls are refused, and `shell` asks. The model presents a plan, and you approve it to leave this mode. See [Plan mode](features/plan-mode.md). |
| Read Only (default) | `shell`, `write` and `edit` wait for your approval, with a diff for edits. `read`, `glob` and `grep` run by themselves inside the workspace you picked, and ask first anywhere else and for sensitive files such as `.env` and SSH keys. "Always allow in this chat" skips the question until the page is reloaded. |
| Workspace Write | Like Read Only, and `write` and `edit` also run by themselves inside the workspace, except for sensitive files. `shell` still asks, because a command can reach anywhere. |
| Full access | Commands run at once, without asking. Cards are marked `auto`. |

Every preset stops and asks after 25 automatic changes in a row, so a run that keeps changing things without you gets one question rather than a night of them. That number is yours: the same menu has **Pause after**, offering 25, 50, 100 changes or no limit at all. Only changes count towards it; `read`, `glob` and `grep` never use it up. The count starts again when you send a message, when you approve a card, and when you change the limit.

Commands replayed from a resumed stream always ask, and commands found in the chat history never run again.

MCP calls ask for approval in Read Only and in Workspace Write, and run at once in Full access. See [MCP servers](features/mcp-servers.md).

Read [Security](security.md) before you use Full access.
