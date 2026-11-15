import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { redactInput } from '../scripts/redact.js';

const cliPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'redact.js');

function runCli(args, input) {
  return spawnSync(process.execPath, [cliPath, ...args], { input, encoding: 'utf8' });
}

test('redacts json from stdin', () => {
  const result = runCli([], JSON.stringify({ user: 'jane.doe@example.com', n: 1 }));
  assert.equal(result.status, 0);
  assert.deepEqual(JSON.parse(result.stdout), { user: '[REDACTED]', n: 1 });
  assert.ok(result.stdout.startsWith('{\n  "user"'));
  assert.ok(result.stdout.endsWith('\n'));
});

test('redacts plain text file', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'crashpilot-redact-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'report.txt');
  writeFileSync(file, 'contact: jane.doe@example.com\n');
  const result = runCli([file]);
  assert.equal(result.status, 0);
  assert.equal(result.stdout, 'contact: [REDACTED]\n');
});

test('reports count on stderr', () => {
  const result = runCli([], 'a@example.com and b@example.com');
  assert.equal(result.stderr, 'crashpilot-redact: 2 value(s) redacted\n');
});

test('exits 1 for missing file', () => {
  const result = runCli(['/nonexistent/path/file.txt']);
  assert.equal(result.status, 1);
  assert.equal(result.stderr, 'crashpilot-redact: cannot read /nonexistent/path/file.txt: ENOENT\n');
  assert.equal(result.stdout, '');
});

test('redactInput leaves plain text without adding a newline', () => {
  const { output, count } = redactInput('hello');
  assert.equal(output, 'hello');
  assert.equal(count, 0);
});

test('redactInput treats JSON-looking-but-invalid input as text', () => {
  const { output } = redactInput('{"a": jane.doe@example.com');
  assert.ok(!output.includes('jane.doe@example.com'));
});

test('runs when invoked through a symlinked path', (t) => {
  const linkDir = mkdtempSync(join(tmpdir(), 'crashpilot-link-'));
  t.after(() => rmSync(linkDir, { recursive: true, force: true }));
  const link = join(linkDir, 'scripts');
  symlinkSync(dirname(cliPath), link);
  const result = spawnSync(process.execPath, [join(link, 'redact.js')], {
    input: JSON.stringify({ user: 'jane.doe@example.com' }),
    encoding: 'utf8',
  });
  assert.equal(result.status, 0);
  assert.ok(!result.stdout.includes('jane.doe@example.com'));
});
