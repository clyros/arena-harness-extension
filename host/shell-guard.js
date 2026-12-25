'use strict';

// A narrow seatbelt that refuses a short list of irreversible commands before the host spawns a shell. It runs in
// every permission mode, including Full access, and is not a sandbox: anything not on this list still runs with the
// user's rights. Set DSX_SHELL_GUARD=off in the host environment to disable it.

const FORK_BOMB = /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/;
const ENV_ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*=/;
const POSIX_ROOT = /^(?:\/\*?|~(?:\/\*?)?|\$(?:HOME|\{HOME\})(?:\/\*?)?)$/;
const DRIVE_ROOT = /^[a-zA-Z]:[\\/]\*?$/;
const RAW_BLOCK_DEVICE = /^of=\/dev\/(?:sd[a-z]\d*|nvme\d+n\d+(?:p\d+)?|hd[a-z]\d*|vd[a-z]\d*|disk\d+(?:s\d+)?|mmcblk\d+(?:p\d+)?)$/;
const SYSTEM_HIVE = /^(?:HKLM|HKEY_LOCAL_MACHINE|HKCR|HKEY_CLASSES_ROOT|HKU|HKEY_USERS)(?:\\|$)/i;

// Splits a command string into simple command segments on `;`, `&`, `|`, and newlines outside single/double quotes.
// Backslashes are kept literal inside double quotes so Windows paths like `"C:\"` close cleanly.
function splitSegments(command) {
  const segments = [];
  let current = '';
  let quote = null;
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i];
    if (quote) {
      current += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '\'' || ch === '"') {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === ';' || ch === '&' || ch === '|' || ch === '\n' || ch === '\r') {
      if (current.trim()) segments.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim()) segments.push(current);
  return segments;
}

// Splits one simple command segment into unquoted token texts so flags and targets can be matched in any order,
// whether quoted (`"$HOME"`, `"C:\"`, `"HKLM\Software\My App"`) or bare, while prose arguments to commands like
// `echo "rm -rf /"` stay arguments of `echo` rather than command heads.
function tokenize(segment) {
  const tokens = [];
  let current = '';
  let hasToken = false;
  let quote = null;
  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i];
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
      continue;
    }
    if (ch === '\'' || ch === '"') {
      quote = ch;
      hasToken = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (hasToken) {
        tokens.push(current);
        current = '';
        hasToken = false;
      }
      continue;
    }
    if (!hasToken && (ch === '(' || ch === '{')) continue;
    if ((ch === ')' || ch === '}') && (i + 1 === segment.length || /\s/.test(segment[i + 1]))) continue;
    current += ch;
    hasToken = true;
  }
  if (hasToken) tokens.push(current);
  return tokens;
}

function stripQuoted(text) {
  return text.replace(/'[^']*'|"[^"]*"/g, (match) => ' '.repeat(match.length));
}

const RULES = [
  {
    rule: 'rm-root',
    reason: 'Refusing recursive deletion of the filesystem root or home directory.',
    match(cmd, args) {
      if (cmd !== 'rm') return false;
      const recursive = args.some((a) => /^-[a-zA-Z]*[rR][a-zA-Z]*$/.test(a) || a === '--recursive');
      return recursive && args.some((a) => POSIX_ROOT.test(a));
    },
  },
  {
    rule: 'windows-drive-root',
    reason: 'Refusing recursive deletion of a Windows drive root.',
    match(cmd, args) {
      const isPsRemove = (cmd === 'remove-item' || cmd === 'ri' || cmd === 'rm')
        && args.some((a) => /^-r(?:ecurse)?$/i.test(a) || /^-[a-zA-Z]*r[a-zA-Z]*$/i.test(a));
      const isCmdRemove = (cmd === 'rd' || cmd === 'rmdir') && args.some((a) => /^\/s$/i.test(a));
      return (isPsRemove || isCmdRemove) && args.some((a) => DRIVE_ROOT.test(a));
    },
  },
  {
    rule: 'format-disk',
    reason: 'Refusing disk or volume formatting commands.',
    match(cmd, args) {
      if ((cmd === 'format' || cmd === 'format.com') && args.some((a) => /^[a-zA-Z]:$/.test(a))) return true;
      if (cmd === 'format-volume' || cmd === 'clear-disk') return true;
      return /^mkfs(?:\.[a-zA-Z0-9_-]+)?$/.test(cmd);
    },
  },
  {
    rule: 'raw-disk-write',
    reason: 'Refusing direct writes to a raw block device.',
    match(cmd, args) {
      return cmd === 'dd' && args.some((a) => RAW_BLOCK_DEVICE.test(a));
    },
  },
  {
    rule: 'registry-hive',
    reason: 'Refusing deletion inside a system Windows Registry hive.',
    match(cmd, args) {
      if (cmd !== 'reg' && cmd !== 'reg.exe') return false;
      if (!args[0] || args[0].toLowerCase() !== 'delete') return false;
      return args.slice(1).some((a) => SYSTEM_HIVE.test(a));
    },
  },
  {
    rule: 'recursive-root-perms',
    reason: 'Refusing recursive permission or ownership changes on /.',
    match(cmd, args) {
      if (cmd !== 'chmod' && cmd !== 'chown') return false;
      const recursive = args.some((a) => /^-[a-zA-Z]*R[a-zA-Z]*$/.test(a) || a === '--recursive');
      return recursive && args.some((a) => /^\/\*?$/.test(a));
    },
  },
];

function checkSegment(segment) {
  const tokens = tokenize(segment);
  let index = 0;
  while (index < tokens.length && (tokens[index].toLowerCase() === 'sudo' || ENV_ASSIGN.test(tokens[index]))) {
    index += 1;
  }
  if (index >= tokens.length) return null;
  const cmd = tokens[index].toLowerCase();
  const args = tokens.slice(index + 1);
  for (const entry of RULES) {
    if (entry.match(cmd, args)) return { rule: entry.rule, reason: entry.reason };
  }
  return null;
}

function checkCommand(command, { platform = process.platform } = {}) {
  void platform;
  if (typeof command !== 'string' || !command.trim()) return null;
  if (FORK_BOMB.test(stripQuoted(command))) {
    return { rule: 'fork-bomb', reason: 'Refusing shell fork-bomb pattern.' };
  }
  for (const segment of splitSegments(command)) {
    const hit = checkSegment(segment);
    if (hit) return hit;
  }
  return null;
}

module.exports = { checkCommand, RULES };
