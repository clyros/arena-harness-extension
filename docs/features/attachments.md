# Images, PDFs and documents

The model can look at files that are not text, on your computer: images (`png`, `jpg`, `gif`, `webp`, `bmp`, `tiff`, `avif`), PDFs, Word, Excel and PowerPoint files (`docx`, `xlsx`, `pptx` and the old `doc`, `xls`, `ppt`) and `epub` books. It uses the same `read` tool as for any file, and you ask for it in plain words: "look at `C:\scans\invoice.pdf`" or "what is on this screenshot, `shots/error.png`?".

`read` cannot print such a file, so the host sends its bytes to the page, and the page takes them as if you had picked the file with the paperclip. The chat site uploads and parses it, and the message that carries the result of the call goes out with the file attached. What the model gets is what the site makes of the file: the text of a PDF or an Office document, and the text it recognises in an image. This extension does not read the files itself, and a picture's contents that the site does not describe do not reach the model.

- The page draws the file in the composer as if you had attached it, and the extension keeps that out of sight: you see only the tool card, which says `attaching…` until the site has the file, and the message goes out by itself after that. If the page ever lays the composer out in a way the extension does not recognise, the file just shows there as a normal attachment. Do not type in the composer while it is attaching.
- The call is approved like any other `read`: it runs by itself inside the workspace and asks first anywhere else. The card says which file it is. See [Permission modes](../permissions.md).
- A file can be at most 20 MB, and one message carries at most 10 files. The site has limits of its own too, and when it refuses a file (too long, empty, unreadable) the model is told why and carries on without it.
- A message that carries a file keeps the page's own search setting instead of forcing search on, because the site does not allow both together for some models.
- The file is sent to the provider's servers, like everything a tool reads. Do not ask for one you would not paste into the chat.
