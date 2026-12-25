'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
// The file tools keep a copy of what they replace under DSX_USER_DIR, which defaults to the real ~/.dsx. A test
// run must not leave its temp-workspace checkpoints in the user's home.
process.env.DSX_USER_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dsx-tools-home-'));
const { runTool, globToRegExp } = require('../../host/tools.js');

function workspace() {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'dsx-tools-'));
  fs.mkdirSync(path.join(cwd, 'src', 'deep'), { recursive: true });
  fs.mkdirSync(path.join(cwd, 'node_modules', 'pkg'), { recursive: true });
  fs.writeFileSync(path.join(cwd, 'src', 'app.js'), 'function main() {\n  return 1;\n}\n');
  fs.writeFileSync(path.join(cwd, 'src', 'deep', 'util.ts'), 'export const value = 2;\n');
  fs.writeFileSync(path.join(cwd, 'node_modules', 'pkg', 'index.js'), 'function main() {}\n');
  fs.writeFileSync(path.join(cwd, '.env'), 'SECRET=function main\n');
  return cwd;
}

const run = (tool, fields) => runTool({ tool, ...fields });

test('read numbers lines and supports offset and limit', () => {
  const cwd = workspace();
  const all = run('read', { cwd, path: 'src/app.js' });
  assert.equal(all.status, 'ok');
  assert.equal(all.output, '1\tfunction main() {\n2\t  return 1;\n3\t}');
  const part = run('read', { cwd, path: 'src/app.js', offset: '2', limit: '1' });
  assert.match(part.output, /^2\t {2}return 1;\n\[Showing lines 2-2 of 3/);
});

test('read explains missing files, folders and binary files', () => {
  const cwd = workspace();
  assert.match(run('read', { cwd, path: 'nope.txt' }).output, /File not found/);
  assert.match(run('read', { cwd, path: 'src' }).output, /is a folder/);
  fs.writeFileSync(path.join(cwd, 'data.bin'), Buffer.from([1, 0, 2]));
  const binary = run('read', { cwd, path: 'data.bin' });
  assert.equal(binary.status, 'failed');
  assert.match(binary.output, /binary/);
});

test('long files stop within the output budget and say how to continue', () => {
  const cwd = workspace();
  fs.writeFileSync(path.join(cwd, 'long.txt'), Array.from({ length: 5000 }, (_, i) => `line number ${i}`).join('\n'));
  const result = run('read', { cwd, path: 'long.txt' });
  assert.ok(result.output.length < 20000);
  assert.match(result.output, /Use offset to read more/);
});

test('write creates folders and reports what it did', () => {
  const cwd = workspace();
  const created = run('write', { cwd, path: 'new/dir/file.txt', body: 'caffè €\n' });
  assert.match(created.output, /^Created/);
  assert.equal(fs.readFileSync(path.join(cwd, 'new', 'dir', 'file.txt'), 'utf8'), 'caffè €\n');
  assert.match(run('write', { cwd, path: 'new/dir/file.txt', body: 'x' }).output, /^Replaced/);
});

const editBody = (oldText, newText) => `<dsx:old>${oldText}</dsx:old><dsx:new>${newText}</dsx:new>`;

test('edit replaces unique text and refuses ambiguous text', () => {
  const cwd = workspace();
  const file = path.join(cwd, 'a.txt');
  fs.writeFileSync(file, 'one two two');
  assert.equal(run('edit', { cwd, path: 'a.txt', body: editBody('one', 'ONE') }).status, 'ok');
  assert.equal(fs.readFileSync(file, 'utf8'), 'ONE two two');

  const ambiguous = run('edit', { cwd, path: 'a.txt', body: editBody('two', '2') });
  assert.equal(ambiguous.status, 'failed');
  assert.match(ambiguous.output, /appears 2 times/);
  assert.equal(fs.readFileSync(file, 'utf8'), 'ONE two two');

  assert.match(run('edit', { cwd, path: 'a.txt', replace_all: 'true', body: editBody('two', '2') }).output, /2 replacements/);
  assert.equal(fs.readFileSync(file, 'utf8'), 'ONE 2 2');
  assert.match(run('edit', { cwd, path: 'a.txt', body: editBody('zzz', 'y') }).output, /not found/);
});

test('edit matches Windows line endings when the model writes plain newlines', () => {
  const cwd = workspace();
  const file = path.join(cwd, 'crlf.txt');
  fs.writeFileSync(file, 'a\r\nb\r\nc\r\n');
  assert.equal(run('edit', { cwd, path: 'crlf.txt', body: editBody('a\nb', 'x\ny') }).status, 'ok');
  assert.equal(fs.readFileSync(file, 'utf8'), 'x\r\ny\r\nc\r\n');
});

test('glob patterns match the expected paths', () => {
  assert.ok(globToRegExp('**/*.js').test('a/b/c.js'));
  assert.ok(globToRegExp('**/*.js').test('c.js'));
  assert.ok(!globToRegExp('*.js').test('a/c.js'));
  assert.ok(globToRegExp('src/*.{js,ts}').test('src/a.ts'));
  assert.ok(!globToRegExp('src/?.js').test('src/ab.js'));
});

test('glob finds files, skipping dependencies and secrets', () => {
  const cwd = workspace();
  const result = run('glob', { cwd, body: '**/*' });
  assert.match(result.output, /src\/app\.js/);
  assert.match(result.output, /src\/deep\/util\.ts/);
  assert.doesNotMatch(result.output, /node_modules/);
  assert.doesNotMatch(result.output, /\.env/);
  assert.match(run('glob', { cwd, body: '**/*.py' }).output, /No files match/);
});

test('grep searches contents, skipping dependencies and secrets', () => {
  const cwd = workspace();
  const result = run('grep', { cwd, body: 'function\\s+main' });
  assert.equal(result.output, 'src/app.js:1:function main() {');
  assert.equal(run('grep', { cwd, body: 'FUNCTION', ignore_case: 'true', glob: '*.js' }).output, 'src/app.js:1:function main() {');
  assert.match(run('grep', { cwd, body: 'FUNCTION' }).output, /No matches/);
  assert.match(run('grep', { cwd, body: 'return', context: '1' }).output, /app\.js:1:[\s\S]*app\.js:2:[\s\S]*app\.js:3:/);
  assert.match(run('grep', { cwd, body: '(' }).output, /Invalid regular expression/);
  // The expression belongs in the body; written as an attribute it is still the same request.
  assert.equal(run('grep', { cwd, pattern: 'function\\s+main' }).output, 'src/app.js:1:function main() {');
});

function startHost() {
  const child = spawn(process.execPath, [path.join(__dirname, '..', '..', 'host', 'host.js')], { stdio: ['pipe', 'pipe', 'ignore'] });
  const messages = [];
  let buffer = Buffer.alloc(0);
  child.stdout.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 4 && buffer.length >= 4 + buffer.readUInt32LE(0)) {
      const size = buffer.readUInt32LE(0);
      messages.push(JSON.parse(buffer.subarray(4, 4 + size).toString('utf8')));
      buffer = buffer.subarray(4 + size);
    }
  });
  const send = (message) => {
    const payload = Buffer.from(JSON.stringify(message));
    const header = Buffer.alloc(4);
    header.writeUInt32LE(payload.length);
    child.stdin.write(Buffer.concat([header, payload]));
  };
  const exitOf = async (id) => {
    for (let waited = 0; waited < 15000; waited += 25) {
      const exit = messages.find((message) => message.type === 'exit' && message.id === id);
      if (exit) return exit;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(`No exit for ${id}: ${JSON.stringify(messages)}`);
  };
  return { send, exitOf, messages, stop: () => child.stdin.end() };
}

test('the host runs file tools like commands', async () => {
  const cwd = workspace();
  const host = startHost();
  host.send({ type: 'exec', id: 'r1', tool: 'read', cwd, path: 'src/app.js' });
  const exit = await host.exitOf('r1');
  assert.equal(exit.status, 'ok');
  const output = host.messages.filter((m) => m.type === 'output' && m.id === 'r1').map((m) => m.data).join('');
  assert.match(output, /function main/);

  host.send({ type: 'exec', id: 'r2', tool: 'read', cwd, path: 'missing.txt' });
  const failed = await host.exitOf('r2');
  assert.equal(failed.status, 'failed');
  assert.equal(failed.code, 1);
  host.stop();
});

test('a regular expression that never finishes can be timed out', async () => {
  const cwd = workspace();
  fs.writeFileSync(path.join(cwd, 'input.txt'), `${'a'.repeat(40)}!`);
  const host = startHost();
  host.send({ type: 'exec', id: 'slow', tool: 'grep', cwd, body: '(a+)+$', path: 'input.txt', timeoutMs: 700 });
  assert.equal((await host.exitOf('slow')).status, 'timeout');
  host.stop();
});

test('a failed edit says what the file has there instead', () => {
  // Measured 2026-11-27: five failed edits of one file at 25 ms each, each answered "Read the file and copy it
  // exactly" — which the model had already done, and it retried the same guess. The lines that differ are the only
  // thing that lets it correct itself.
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { runTool } = require('../../host/tools.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsx-edit-'));
  const file = path.join(dir, 'page.css');
  fs.writeFileSync(file, 'a {\n  color: red;\n}\n\n.dsx-effort-display {\n  display: none;\n}\n', 'utf8');
  try {
    const result = runTool({ tool: 'edit', path: file, cwd: dir, body: '<dsx:old>.dsx-effort-display {\n  display: block;\n}</dsx:old><dsx:new>x</dsx:new>' });
    assert.equal(result.status, 'failed');
    assert.match(result.output, /its first line is at line 5/);
    assert.match(result.output, /display: none;/, 'the real text is handed over');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// A `<dsx:glob >` with nothing in it used to throw `patternAttribute is not defined` out of the worker: the
// attribute the message names was never destructured. The model got an internal name instead of an instruction,
// and the call failed for a reason that has nothing to do with its request.
test('glob with no pattern answers, and takes the pattern as an attribute', () => {
  const cwd = workspace();
  const empty = run('glob', { cwd, body: '' });
  assert.equal(empty.status, 'failed');
  assert.match(empty.output, /glob needs `pattern`/);
  assert.doesNotMatch(empty.output, /is not defined/);
  const attribute = run('glob', { cwd, pattern: '**/*.ts' });
  assert.equal(attribute.status, 'ok');
  assert.match(attribute.output, /src\/deep\/util\.ts/);
});

// Every tool answers a call that is missing something with the field and the tag to write, and never with an
// internal name. The `glob` crash below is the reason this table exists at all: one missing destructured field was
// enough to answer `patternAttribute is not defined` to a model that had simply left the pattern out.
test('a call that is missing a field is told which one, and what the tag looks like', () => {
  const cases = [
    ['read', { path: '' }, /read needs `path`/, /<dsx:read path=/],
    ['glob', { body: '' }, /glob needs `pattern`/, /<dsx:glob >/],
    ['grep', { body: '   ' }, /grep needs `pattern`/, /<dsx:grep >/],
    ['edit', { path: '' }, /edit needs `path`/, /<dsx:edit path=/],
    ['write', { path: '' }, /write needs `path`/, /<dsx:write path=/],
  ];
  for (const [tool, fields, says, shape] of cases) {
    const answer = run(tool, fields);
    assert.equal(answer.status, 'failed', `${tool} does not run`);
    assert.match(answer.output, says);
    assert.match(answer.output, shape, `${tool} shows the shape`);
    assert.doesNotMatch(answer.output, /is not defined|undefined/);
  }
});

test('a number that is not a number is refused instead of being read as the default', () => {
  const cwd = workspace();
  const answer = run('read', { cwd, path: 'src/app.js', offset: 'abc' });
  assert.equal(answer.status, 'failed');
  assert.match(answer.output, /offset="abc"/);
  const negative = run('grep', { cwd, body: 'main', context: '-2' });
  assert.equal(negative.status, 'failed');
  assert.match(negative.output, /context must be a whole number/);
});

test('a flag the client cannot read is refused instead of silently meaning false', () => {
  const cwd = workspace();
  const answer = run('edit', {
    cwd,
    path: 'src/app.js',
    body: '<dsx:old >return 1;</dsx:old><dsx:new >return 2;</dsx:new>',
    replace_all: 'all',
  });
  assert.equal(answer.status, 'failed');
  assert.match(answer.output, /replace_all="all"/);
  assert.match(fs.readFileSync(path.join(cwd, 'src', 'app.js'), 'utf8'), /return 1;/, 'the file is untouched');
});

test('read takes a target written in the body, since that is where the model put it', () => {
  const cwd = workspace();
  const answer = run('read', { cwd, body: 'src/app.js', limit: '1' });
  assert.equal(answer.status, 'ok');
  assert.match(answer.output, /^1\tfunction main\(\) \{/);
});
