import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const readerCli = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'read-spill.js');
const SPILL_NAME = 'mcp-plugin_crashpilot_firebase-crashlytics_list_events-1-a.txt';
const EMAIL = 'jane.doe@example.com';
const IP = '203.0.113.7';
const USER_ID = 'synthetic-user-4711';

const FIXTURE = [
  'events:',
  '  - eventId: evt-1',
  '    device: Pixel',
  `    note: contact ${EMAIL} from ${IP}`,
  '    user:',
  `      id: ${USER_ID}`,
  '      tier: gold',
  '    breadcrumbs: tap',
  '',
].join('\n');

function makeDir(t) {
  const base = mkdtempSync(join(tmpdir(), 'crashpilot-spill-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const dir = join(base, 'tool-results');
  mkdirSync(dir);
  return dir;
}

function spillFile(t, content = FIXTURE, name = SPILL_NAME) {
  const file = join(makeDir(t), name);
  writeFileSync(file, content);
  return file;
}

const run = (...args) => spawnSync(process.execPath, [readerCli, ...args], { encoding: 'utf8' });

test('redacts the whole file, numbers the lines and prints the footer', (t) => {
  const result = run(spillFile(t));
  assert.equal(result.status, 0);
  for (const raw of [EMAIL, IP, USER_ID]) assert.ok(!result.stdout.includes(raw), `${raw} must not be printed`);
  assert.ok(result.stdout.includes('[REDACTED]'));
  assert.ok(result.stdout.startsWith('1\tevents:\n2\t  - eventId: evt-1\n'));
  assert.ok(result.stdout.includes('    tier: gold'));
  assert.ok(result.stdout.endsWith('-- lines 1-8 of 8 --\n'));
});

test('prints the requested window', (t) => {
  const result = run(spillFile(t), '--offset=3', '--limit=2');
  assert.equal(result.status, 0);
  assert.equal(result.stdout, '3\t    device: Pixel\n4\t    note: contact [REDACTED] from [REDACTED]\n-- lines 3-4 of 8 --\n');
});

test('masks a value whose context is outside the window', (t) => {
  const result = run(spillFile(t), '--offset=6', '--limit=1');
  assert.equal(result.status, 0);
  assert.equal(result.stdout, '6\t      id: [REDACTED]\n-- lines 6-6 of 8 --\n');
});

test('an offset past the end prints no lines and says so', (t) => {
  const result = run(spillFile(t), '--offset=99');
  assert.equal(result.status, 0);
  assert.equal(result.stdout, '-- no lines at offset 99 of 8 --\n');
});

test('the default window is 300 lines and a limit above 1000 is clamped to 1000', (t) => {
  const lines = Array.from({ length: 1500 }, (_, index) => `line ${index + 1}`).join('\n');
  const file = spillFile(t, `${lines}\n`);
  assert.ok(run(file).stdout.endsWith('-- lines 1-300 of 1500 --\n'));
  assert.ok(run(file, '--limit=5000').stdout.endsWith('-- lines 1-1000 of 1500 --\n'));
});

test('redacts a JSON-wrapped result and prints its text blocks as lines', (t) => {
  const text = `device: Pixel\nuser:\n  id: ${USER_ID}\nnote: ${EMAIL}\n`;
  const result = run(spillFile(t, JSON.stringify([{ type: 'text', text }])));
  assert.equal(result.status, 0);
  assert.equal(result.stdout, '1\tdevice: Pixel\n2\tuser:\n3\t  id: [REDACTED]\n4\tnote: [REDACTED]\n-- lines 1-4 of 4 --\n');
});

test('redacts other JSON as pretty JSON', (t) => {
  const result = run(spillFile(t, JSON.stringify({ owner: EMAIL })));
  assert.equal(result.status, 0);
  assert.ok(!result.stdout.includes(EMAIL));
  assert.ok(result.stdout.includes('"owner": "[REDACTED]"'));
});

test('rejects a symlink', (t) => {
  const real = spillFile(t);
  const link = join(dirname(real), 'mcp-firebase-crashlytics_get_issue-1-b.txt');
  symlinkSync(real, link);
  const result = run(link);
  assert.equal(result.status, 2);
  assert.equal(result.stdout, '');
});

test('rejects a file outside a tool-results directory', (t) => {
  const base = mkdtempSync(join(tmpdir(), 'crashpilot-spill-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const file = join(base, SPILL_NAME);
  writeFileSync(file, FIXTURE);
  const result = run(file);
  assert.equal(result.status, 2);
  assert.equal(result.stdout, '');
});

test('rejects a basename that is not a Crashlytics spill name', (t) => {
  for (const name of ['other-tool.txt', 'mcp-firebase-list_events-1-a.txt', `${SPILL_NAME}.bak`, 'notes-crashlytics_x.txt']) {
    const result = run(spillFile(t, FIXTURE, name));
    assert.equal(result.status, 2, name);
    assert.equal(result.stdout, '', name);
  }
});

test('rejects a missing file, a directory, a bad option and no argument', (t) => {
  const dir = makeDir(t);
  assert.equal(run(join(dir, SPILL_NAME)).status, 2);
  assert.equal(run(dir).status, 2);
  assert.equal(run(spillFile(t), '--offset=0').status, 2);
  assert.equal(run(spillFile(t), '--limit=0').status, 2);
  assert.equal(run(spillFile(t), '--offset=x').status, 2);
  assert.equal(run(spillFile(t), '--bogus').status, 2);
  assert.equal(run().status, 2);
});

test('a rejection names no path', (t) => {
  const result = run(join(makeDir(t), 'secret-name.txt'));
  assert.equal(result.status, 2);
  assert.ok(!result.stderr.includes('secret-name'));
  assert.ok(!result.stderr.includes('crashpilot-spill-'), 'the temp directory name stays out too');
});

test('prints a JSON content-array spill as joined text even when nothing is masked', (t) => {
  const result = run(spillFile(t, JSON.stringify([{ type: 'text', text: 'device: Pixel\ntier: gold' }])));
  assert.equal(result.status, 0);
  assert.equal(result.stdout, '1\tdevice: Pixel\n2\ttier: gold\n-- lines 1-2 of 2 --\n');
});

test('cuts a window at 60000 characters and says so in the footer', (t) => {
  const lines = Array.from({ length: 200 }, (_, index) => `${String(index + 1).padStart(3, '0')} ${'x'.repeat(996)}`);
  const result = run(spillFile(t, `${lines.join('\n')}\n`), '--limit=300');
  assert.equal(result.status, 0);
  const footer = /-- lines 1-(\d+) of 200 \(window truncated at 60000 chars\) --\n$/.exec(result.stdout);
  assert.ok(footer, result.stdout.slice(-120));
  const last = Number(footer[1]);
  assert.ok(last > 1 && last < 200);
  assert.ok(result.stdout.length <= 60_000 + footer[0].length);
  assert.ok(result.stdout.includes(`${last}\t${String(last).padStart(3, '0')} `));
  assert.ok(!result.stdout.includes(`\n${last + 1}\t`));
});

test('a window under the cap has the plain footer', (t) => {
  assert.ok(run(spillFile(t), '--limit=300').stdout.endsWith('-- lines 1-8 of 8 --\n'));
});

test('a single line above the cap is cut to the cap instead of looping forever', (t) => {
  const result = run(spillFile(t, `${'y'.repeat(70_000)}\nnext\n`));
  assert.equal(result.status, 0);
  assert.ok(result.stdout.endsWith('-- lines 1-1 of 2 (window truncated at 60000 chars) --\n'));
  assert.ok(result.stdout.length < 60_200);
});

test('withholds everything when redaction fails', (t) => {
  const nested = `${'['.repeat(100_000)}${']'.repeat(100_000)}`;
  const result = run(spillFile(t, nested));
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '[CrashPilot: Crashlytics output withheld — redaction failed. Re-run; if it persists, report a bug.]\n');
});
