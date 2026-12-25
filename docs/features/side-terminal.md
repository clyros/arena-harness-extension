# Side terminal

A button with a terminal icon in the top right, next to the connection pill, or `/terminal`, opens a terminal docked on the right of the page. The page makes room for it. The edge on its left can be dragged to set the width, the arrows button expands and shrinks it, and the cross, `exit` or the same button closes it. It comes back as you left it.

You type at the prompt at the end of the output, as in any terminal. Up and Down walk through what you typed, Ctrl+C stops a running command, and Ctrl+L clears. A lone `cd` is followed, so the prompt shows the folder and the next command runs there. Changing the workspace above the composer moves the terminal to it.

It runs commands through the same native host as the model, each in a process of its own. So the folder carries over, but variables do not, and a program that waits for you to type, such as `vim` or a REPL, does not work. What it runs is never sent to the model, and nothing the model writes can reach it.

The terminal runs what you type with your own rights, without asking. See [Security](../security.md).
