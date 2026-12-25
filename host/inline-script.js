'use strict';

// Windows PowerShell 5.1 cannot hand a double quote to a native program. It re-quotes each argument without
// escaping the quotes already inside it, and the C runtime that parses the command line then eats them.
//
// Measured 2026-12-02 on 5.1.26100.9818, with a probe that prints its own argv:
//   python -B -c 'print("hi")'            ->  print(hi)          (quotes gone)
//   python -B -c "print("hi")"            ->  print(  +  hi)     (split in two)
//   python --% -B -c 'print("hi")'        ->  'print(hi)'        (stop-parsing does not help)
//   cmd /c python -B -c 'print("hi")'     ->  'print(hi)'        (cmd does not help either)
//   powershell -File script.ps1           ->  print(hi)          (the file does not help: the re-quote still happens)
//   python -B -c 'print(\"hi\")'          ->  print("hi")        (works, but only by rewriting the payload)
// Only bash passes the bytes untouched. None of this can be fixed from outside the interpreter, so the code is
// taken out of the argument entirely: it is written to a file and the file is run. The payload is byte-identical;
// only how it reaches the interpreter changes.
//
// Only the exact inline-script shape is rewritten. A command with anything around it is left alone, because a
// guess about which part of a longer line is the payload could run something the model did not write.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// `python -B -c '<code>'`, `py -c '<code>'`, `node --eval '<code>'` — the whole command, nothing before or after.
const INLINE = /^\s*(python[0-9.]*|py|node)((?:\s+-[A-Za-z]+)*)\s+(-c|-e|--eval)\s+'([^']*)'\s*$/;

function extensionFor(interpreter) {
  return interpreter === 'node' ? '.js' : '.py';
}

// Returns { command, file, cleanup } when the code has to move out of the argument, or null to run it as written.
function rewriteInlineScript(shell, command) {
  // pwsh 7.3+ passes native arguments correctly, and a shell that is not PowerShell never had the problem.
  if (shell !== 'powershell') return null;
  const match = INLINE.exec(String(command || ''));
  if (!match) return null;
  const interpreter = match[1];
  const flags = match[2];
  const payload = match[4];
  // With no double quote there is nothing to lose, so the command runs exactly as the model wrote it.
  if (!payload.includes('"')) return null;

  let dir;
  try {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsx-inline-'));
    const file = path.join(dir, `script${extensionFor(interpreter)}`);
    fs.writeFileSync(file, payload, 'utf8');
    let cleaned = false;
    return {
      command: `${interpreter}${flags} "${file}"`,
      file,
      cleanup() {
        if (cleaned) return;
        cleaned = true;
        // Best effort: the folder is this process's own mkdtemp, never a folder the person named.
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* a leftover temp folder is harmless */ }
      },
    };
  } catch (error) {
    if (dir) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } }
    // A temp folder that cannot be written is not a reason to refuse the command: it runs as written, and the
    // failure the person sees is the interpreter's own.
    return null;
  }
}

module.exports = { rewriteInlineScript, INLINE };
