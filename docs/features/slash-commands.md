# Slash commands

Type `/` at the start of the composer to open a menu of commands in three groups (Add, Commands, Skills), listing only what works, in the chat site's own dropdown style. Keep typing to filter it. Arrow keys move, **Tab** completes the highlighted command, **Enter** or a click runs it, and **Esc** closes the menu. A command that takes an argument, such as `/thinking`, completes to `/thinking ` and then suggests its arguments. **Tab** on Permission or Model opens their menu. A command is never sent to the chat provider.

Tab does not move the focus out of the composer, so it can be used for completion. Everywhere else on the page it works as usual.

A message that only starts with a slash, such as `/etc/hosts what is this file`, is sent as usual. The menu and the keys react only to real key presses, so a script on the page cannot run a command by faking an Enter.

| Command | What it does |
| --- | --- |
| `/file` | Opens the site's file dialog, like the paperclip. |
| `/export` or `/export json` | Saves the conversation as a Markdown file, or as JSON. See [Exporting a chat](#exporting-a-chat). |
| `/feedback` | Opens the project's issue page in a new tab. |
| `/permission` | Opens the permission presets, like the permission button. See [Permission modes](../permissions.md). |
| `/plan` | Turns plan mode on, or off again, going back to the preset you had before. See [Plan mode](plan-mode.md). |
| `/model` | Opens the model panel, like the model button. |
| `/status` | Shows the extension version, the shell host, the permissions, the workspace, the instruction files found, the MCP servers and their tools, the effort and the thinking setting. |
| `/thinking collapse` or `/thinking default` | Keeps the thinking blocks collapsed, or leaves them as the site shows them. |
| `/terminal` | Opens or closes the side terminal. See [Side terminal](side-terminal.md). |
| `/update` | Asks GitHub for the latest release now, and shows the update pill again if it was closed. It works even when the automatic check is off, because you are asking for it. See [Updates](../installation.md#updates). |
| `/help` | Lists the commands. |

A command answers in a small panel above the composer, which closes by itself or when you click it.

Which commands exist can depend on the provider: `/thinking` only exists where the site shows thinking blocks that can be folded, which is DeepSeek and not Qwen or Claude. See the [provider's page](../providers/README.md).

## Exporting a chat

`/export` writes what the chat is showing to a file. Enter on `/export` completes it to `/export ` and offers `md` and `json`; Enter again saves Markdown. `/export json` saves the same turns as one object, for anything that wants them separately.

The file goes into `exports/` inside the workspace, written by the shell host, and the panel above the composer names the path it landed on. With no shell host connected, or one that does not answer within fifteen seconds, the same file is handed to the browser instead and lands in the downloads folder; the panel says which happened.

What is in the file:

- Every turn the page is showing, in order, as **You** or **Assistant**, with the tool calls the extension drew in that turn listed by id.
- The site, the chat's address, the time of the export and the number of turns in the header.
- The hidden rows the extension keeps in a chat (result markers, nudges, the injected prompt) are left out, and the header says how many were skipped. They are plumbing, not conversation.
- An empty turn is written as `_(no text)_` rather than dropped, so the transcript keeps its place.

Two limits are worth knowing. The page only renders the turns near where you are, so a very long chat exports what the site has loaded; scroll through the chat first if you want all of it. And the command only exists on a site whose turns can be told apart, which today is DeepSeek and Claude: Qwen exposes only its user bubbles, and MiMo is still an experiment. On Claude the two selectors are the ones the provider already uses to find a turn, and the export has not had a live pass there yet.
