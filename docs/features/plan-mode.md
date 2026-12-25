# Plan mode

Plan mode makes the model look first and change nothing until you have approved a plan. Choose **Plan Mode** in the permission menu, or type `/plan`; type it again to go back to the preset you had.

While it is on:

- The model reads, lists and searches by itself, inside the workspace. A command asks you first, with a reminder that it must only look, and "Always allow in this chat" is not offered. `write`, `edit` and MCP calls are refused without asking, and the model is told so.
- The hidden prompt tells the model about plan mode with every message, so it works in a chat that was already running. It also tells the model to present its plan with a plan tag when it is ready: the goal, the files and what changes in each, the steps in order, the risks and how to check the result. A question, or a request that needs no change, is simply answered.
- The plan arrives as a card, **Approve this plan?**, with the plan written out. **Approve, ask for each change** ends plan mode in Read Only. **Approve, edit the workspace freely** ends it in Workspace Write. **Keep planning** tells the model the plan was not approved, so it asks what you want different or revises it. Either approval tells the model to carry the plan out, and the permission button shows the new preset.
- Full access and "Always allow in this chat" do not count in plan mode: nothing is skipped.

Plan mode steers the model, and the refusal of `write`, `edit` and MCP calls is enforced by the extension. A command is not: it can still change things once you approve it, so read it before you do.

See also [Permission modes](../permissions.md) and the [task list](task-list.md), which also works in plan mode.
