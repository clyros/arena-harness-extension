'use strict';

function resetsChatBudget(source) {
  // Bound the check to the session-change branch by its closing indentation.
  // A reset in another handler (e.g. user-turn) must not satisfy this check.
  const branch = /^([ \t]*)else if \(session !== lastChatSession\) \{([\s\S]*?)^\1\}/m.exec(source);
  if (!branch) return false;
  const statements = new Set(branch[2].split('\n').map(line => line.trim()));
  return ['toolSteps = 0;', 'tasksComplete = false;', 'stepLimitHit = false;', 'readResults.clear();']
    .every(statement => statements.has(statement));
}

function minifiedSource(source) {
  // Measure the JS around embedded artwork. Only discount the payload of a
  // complete, quoted raster image URL, keeping the declaration and all other code.
  const code = source.replace(/(["'])(data:image\/(?:jpeg|webp|avif|png);base64,)[A-Za-z0-9+/]+={0,2}\1/g, '$1$2$1');
  const bytes = Buffer.byteLength(code, 'utf8');
  if (bytes <= 1024) return null;
  const newlines = (code.match(/\n/g) || []).length;
  return newlines < Math.ceil(bytes / 400) ? { lines: newlines + 1, bytes } : null;
}

module.exports = { resetsChatBudget, minifiedSource };
