import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { saveReport } from '../scripts/save-report.js';

const cliPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'save-report.js');
const SAFE_NAME = /^[A-Za-z0-9._-]{1,100}\.md$/;

function makeRoot(t) {
  const root = mkdtempSync(join(tmpdir(), 'crashpilot-save-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function runCli(args, input) {
  return spawnSync(process.execPath, [cliPath, ...args], { input, encoding: 'utf8' });
}

test('writes the report to .crashpilot/reports/<id>.md', (t) => {
  const root = makeRoot(t);
  const { path, redactions } = saveReport(root, 'abc123', '# RCA\n\nbody\n');
  assert.equal(path, join(root, '.crashpilot', 'reports', 'abc123.md'));
  assert.equal(readFileSync(path, 'utf8'), '# RCA\n\nbody\n');
  assert.equal(redactions, 0);
});

test('creates a self-ignoring .crashpilot/.gitignore and leaves the project .gitignore alone', (t) => {
  const root = makeRoot(t);
  writeFileSync(join(root, '.gitignore'), 'build/\n');
  saveReport(root, 'abc123', 'x');
  assert.equal(readFileSync(join(root, '.crashpilot', '.gitignore'), 'utf8'), '*\n');
  assert.equal(readFileSync(join(root, '.gitignore'), 'utf8'), 'build/\n');
});

test('does not create a project .gitignore', (t) => {
  const root = makeRoot(t);
  saveReport(root, 'abc123', 'x');
  assert.equal(existsSync(join(root, '.gitignore')), false);
});

test('keeps an existing .crashpilot/.gitignore', (t) => {
  const root = makeRoot(t);
  mkdirSync(join(root, '.crashpilot'));
  writeFileSync(join(root, '.crashpilot', '.gitignore'), '*\n!reports/\n');
  saveReport(root, 'abc123', 'x');
  assert.equal(readFileSync(join(root, '.crashpilot', '.gitignore'), 'utf8'), '*\n!reports/\n');
});

test('masks an email and a phone number and counts them', (t) => {
  const root = makeRoot(t);
  const { path, redactions } = saveReport(root, 'abc123', 'user jane.doe@example.com called +44 20 7946 0958\n');
  const saved = readFileSync(path, 'utf8');
  assert.ok(redactions > 0);
  assert.ok(!saved.includes('jane.doe@example.com'));
  assert.ok(!saved.includes('7946'));
  assert.ok(saved.includes('[REDACTED]'));
});

test('keeps RCA citations, event ids and versions unchanged', (t) => {
  const root = makeRoot(t);
  const report = [
    '[commit:abc1234]',
    '[file:app/src/main/java/com/example/crashpilot/checkout/CartViewModel.kt:142]',
    `[event:${'0123456789abcdef'.repeat(2)}]`,
    '[crumb:2026-11-20T10:15:30Z]',
    'Version 4.12.0 (4120)',
    '',
  ].join('\n');
  const { path, redactions } = saveReport(root, 'abc123', report);
  assert.equal(readFileSync(path, 'utf8'), report);
  assert.equal(redactions, 0);
});

for (const id of ['../x', 'a/b', '..', '../../etc/passwd', 'a\\b', 'x'.repeat(300), '.hidden', 'a b\n']) {
  test(`sanitizes issue id ${JSON.stringify(id.slice(0, 20))}`, (t) => {
    const root = makeRoot(t);
    let result;
    try {
      result = saveReport(root, id, 'x');
    } catch (error) {
      assert.match(error.message, /issue id/);
      assert.deepEqual(readdirSync(root), []);
      return;
    }
    const reportsDir = join(root, '.crashpilot', 'reports');
    const rel = relative(reportsDir, resolve(result.path));
    assert.match(rel, SAFE_NAME);
    assert.deepEqual(readdirSync(reportsDir), [rel]);
    assert.equal(rel.startsWith('.'), false);
  });
}

test('rejects an empty issue id and creates nothing', (t) => {
  const root = makeRoot(t);
  assert.throws(() => saveReport(root, '', 'x'), /issue id/);
  assert.deepEqual(readdirSync(root), []);
});

test('truncates a long issue id to 100 characters', (t) => {
  const root = makeRoot(t);
  saveReport(root, 'x'.repeat(300), 'x');
  assert.deepEqual(readdirSync(join(root, '.crashpilot', 'reports')), [`${'x'.repeat(100)}.md`]);
});

test('overwrites an existing report', (t) => {
  const root = makeRoot(t);
  saveReport(root, 'abc123', 'first');
  const { path } = saveReport(root, 'abc123', 'second');
  assert.equal(readFileSync(path, 'utf8'), 'second');
  assert.deepEqual(readdirSync(join(root, '.crashpilot', 'reports')), ['abc123.md']);
});

test('rejects empty markdown and creates nothing', (t) => {
  const root = makeRoot(t);
  assert.throws(() => saveReport(root, 'abc123', ''), /empty/);
  assert.deepEqual(readdirSync(root), []);
});

test('rejects a nonexistent root and creates nothing', (t) => {
  const root = makeRoot(t);
  assert.throws(() => saveReport(join(root, 'missing', 'deeper'), 'abc123', 'x'), /root/);
  assert.deepEqual(readdirSync(root), []);
});

test('rejects a root that is a file', (t) => {
  const root = makeRoot(t);
  const file = join(root, 'file.txt');
  writeFileSync(file, '');
  assert.throws(() => saveReport(file, 'abc123', 'x'), /root/);
});

test('does not write through a symlinked .crashpilot that leaves the root', (t) => {
  const root = makeRoot(t);
  const outside = makeRoot(t);
  symlinkSync(outside, join(root, '.crashpilot'));
  assert.throws(() => saveReport(root, 'abc123', 'x'), /plain directory/);
  assert.deepEqual(readdirSync(outside), []);
});

test('rejects .crashpilot as a symlink to the root and writes no project .gitignore', (t) => {
  const root = makeRoot(t);
  symlinkSync(root, join(root, '.crashpilot'));
  assert.throws(() => saveReport(root, 'abc123', 'x'), /plain directory/);
  assert.equal(existsSync(join(root, '.gitignore')), false);
  assert.equal(existsSync(join(root, 'reports')), false);
});

test('rejects reports as a symlink outside the root', (t) => {
  const root = makeRoot(t);
  const outside = makeRoot(t);
  mkdirSync(join(root, '.crashpilot'));
  symlinkSync(outside, join(root, '.crashpilot', 'reports'));
  assert.throws(() => saveReport(root, 'abc123', 'x'), /plain directory/);
  assert.deepEqual(readdirSync(outside), []);
});

test('rejects a dangling .crashpilot symlink', (t) => {
  const root = makeRoot(t);
  symlinkSync(join(root, 'nowhere'), join(root, '.crashpilot'));
  assert.throws(() => saveReport(root, 'abc123', 'x'), /plain directory/);
});

test('replaces a symlinked report file instead of writing through it', (t) => {
  const root = makeRoot(t);
  const outside = makeRoot(t);
  const victim = join(outside, 'victim.txt');
  writeFileSync(victim, 'keep');
  mkdirSync(join(root, '.crashpilot', 'reports'), { recursive: true });
  symlinkSync(victim, join(root, '.crashpilot', 'reports', 'abc123.md'));
  saveReport(root, 'abc123', 'new');
  assert.equal(readFileSync(victim, 'utf8'), 'keep');
  assert.equal(readFileSync(join(root, '.crashpilot', 'reports', 'abc123.md'), 'utf8'), 'new');
});

test('CLI saves stdin and prints path and redactions as JSON', (t) => {
  const root = makeRoot(t);
  const result = runCli([root, 'abc123'], 'mail jane.doe@example.com\n');
  assert.equal(result.status, 0);
  const out = JSON.parse(result.stdout);
  assert.equal(out.path, join(root, '.crashpilot', 'reports', 'abc123.md'));
  assert.ok(out.redactions > 0);
  assert.ok(!readFileSync(out.path, 'utf8').includes('jane.doe@example.com'));
});

test('CLI exits 1 on a nonexistent root and creates nothing', (t) => {
  const parent = makeRoot(t);
  const result = runCli([join(parent, 'nope'), 'abc123'], 'body');
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.deepEqual(readdirSync(parent), []);
});

test('CLI exits 1 on empty stdin and creates nothing', (t) => {
  const root = makeRoot(t);
  assert.equal(runCli([root, 'abc123'], '').status, 1);
  assert.deepEqual(readdirSync(root), []);
});

test('CLI exits 1 on whitespace-only stdin', (t) => {
  const root = makeRoot(t);
  assert.equal(runCli([root, 'abc123'], ' \n\n').status, 1);
  assert.deepEqual(readdirSync(root), []);
});

test('CLI exits 1 on stdin over the read cap and creates nothing', (t) => {
  const root = makeRoot(t);
  const result = runCli([root, 'abc123'], 'a'.repeat(17 * 1024 * 1024));
  assert.equal(result.status, 1);
  assert.deepEqual(readdirSync(root), []);
});

test('a symlinked reports directory is refused and leaves no .gitignore behind', (t) => {
  const root = makeRoot(t);
  const outside = makeRoot(t);
  mkdirSync(join(root, '.crashpilot'));
  symlinkSync(outside, join(root, '.crashpilot', 'reports'));
  assert.throws(() => saveReport(root, 'abc123', 'x'), /reports is not a plain directory/);
  assert.equal(existsSync(join(root, '.crashpilot', '.gitignore')), false);
  assert.deepEqual(readdirSync(outside), []);
});

test('CLI exits 1 on missing arguments', () => {
  assert.equal(runCli([], 'body').status, 1);
});
