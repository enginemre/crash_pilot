import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decideSpillAccess } from '../scripts/lib/spill-guard.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const guardCli = join(root, 'scripts', 'spill-guard.js');
const readerPath = join(realpathSync(root), 'scripts', 'read-spill.js');
const SPILL = '/x/tool-results/mcp-plugin_crashpilot_firebase-crashlytics_list_events-1-a.txt';
const OTHER_SPILL = 'mcp-firebase-crashlytics_get_issue-1-b.txt';

const call = (tool_name, tool_input) => decideSpillAccess({ tool_name, tool_input });
const reader = (args = '') => `node "${readerPath}" '${SPILL}'${args}`;

test('denies Read of a Crashlytics spill file', () => {
  assert.equal(call('Read', { file_path: SPILL }).deny, true);
});

test('denies Grep, Glob, Edit, Write and NotebookRead that name a spill file', () => {
  assert.equal(call('Grep', { pattern: 'ip', path: SPILL }).deny, true);
  assert.equal(call('Glob', { pattern: '**/tool-results/*crashlytics_*' }).deny, true);
  assert.equal(call('Read', { file_path: `tool-results/${OTHER_SPILL}` }).deny, true, 'relative path');
  assert.equal(call('Glob', { pattern: '/x/tool-results/mcp-firebase-crashlytics_*' }).deny, true);
  assert.equal(call('Edit', { file_path: SPILL, old_string: 'a', new_string: 'b' }).deny, true);
  assert.equal(call('Write', { file_path: SPILL, content: 'x' }).deny, true);
  assert.equal(call('NotebookRead', { notebook_path: SPILL }).deny, true);
});

test('walks nested tool_input values', () => {
  assert.equal(call('Read', { options: { deep: [{ file: SPILL }] } }).deny, true);
});

test('denies Bash that opens a spill file in any form', () => {
  assert.equal(call('Bash', { command: `cat '${SPILL}'` }).deny, true);
  assert.equal(call('Bash', { command: `sed -n 1,9p ${SPILL}` }).deny, true);
  assert.equal(call('Bash', { command: `cd /x/tool-results && cat ${OTHER_SPILL}` }).deny, true);
  assert.equal(call('Bash', { command: 'cd /x/tool-results && cat *' }).deny, false, 'no crashlytics_ marker at all');
  assert.equal(call('Bash', { command: 'cd /x/tool-results && cat *crashlytics_*' }).deny, true);
  assert.equal(call('Bash', { command: `${reader()}; cat '${SPILL}'` }).deny, true);
  assert.equal(call('Bash', { command: `${reader()} && echo` }).deny, true);
  assert.equal(call('Bash', { command: `${reader()} | head` }).deny, true);
  assert.equal(call('Bash', { command: `${reader()} > /tmp/copy` }).deny, true);
});

test('allows exactly one sanctioned reader call, with or without a window', () => {
  assert.deepEqual(call('Bash', { command: reader() }), { deny: false });
  assert.equal(call('Bash', { command: reader(' --offset=250 --limit=260') }).deny, false);
  assert.equal(call('Bash', { command: reader(' --limit=300') }).deny, false);
  assert.equal(call('Bash', { command: reader(' --offset=abc') }).deny, true);
});

test('rejects a reader command that expands or runs another script', () => {
  const evil = `node "$(cat '${SPILL}')/scripts/read-spill.js" '${SPILL}'`;
  assert.equal(call('Bash', { command: evil }).deny, true);
  assert.equal(call('Bash', { command: `node "/tmp/evil/scripts/read-spill.js" '${SPILL}'` }).deny, true);
});

test('allows everything else', () => {
  assert.equal(call('Read', { file_path: '/x/src/Main.kt' }).deny, false);
  assert.equal(call('Read', { file_path: '/x/tool-results/other-tool.txt' }).deny, false);
  assert.equal(call('Bash', { command: 'git log --oneline' }).deny, false);
  assert.equal(call('mcp__firebase__crashlytics_get_issue', { name: SPILL }).deny, false, 'unguarded tool');
});

test('the deny reason names the reader and the plugin root', () => {
  const { reason } = call('Read', { file_path: SPILL });
  assert.ok(reason.startsWith('CrashPilot: this file holds unredacted Crashlytics output. Do not open it. Read it only with: node "'));
  assert.ok(reason.endsWith(`/scripts/read-spill.js" '<file>' [--offset=N] [--limit=N]`));
  assert.ok(reason.includes(`"${realpathSync(root)}/scripts/read-spill.js"`));
});

function runGuard(stdin) {
  return spawnSync(process.execPath, [guardCli], { input: stdin, encoding: 'utf8' });
}

test('CLI prints the exact PreToolUse deny shape and exits 0', () => {
  const input = { tool_name: 'Read', tool_input: { file_path: SPILL } };
  const result = runGuard(JSON.stringify(input));
  assert.equal(result.status, 0);
  const output = JSON.parse(result.stdout);
  assert.deepEqual(Object.keys(output), ['hookSpecificOutput']);
  assert.deepEqual(Object.keys(output.hookSpecificOutput), ['hookEventName', 'permissionDecision', 'permissionDecisionReason']);
  assert.equal(output.hookSpecificOutput.hookEventName, 'PreToolUse');
  assert.equal(output.hookSpecificOutput.permissionDecision, 'deny');
  assert.equal(output.hookSpecificOutput.permissionDecisionReason, decideSpillAccess(input).reason);
});

test('CLI prints nothing for an allowed call', () => {
  const result = runGuard(JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'git log' } }));
  assert.equal(result.status, 0);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, '');
});

test('CLI allows the sanctioned reader call', () => {
  const result = runGuard(JSON.stringify({ tool_name: 'Bash', tool_input: { command: reader(' --limit=300') } }));
  assert.equal(result.status, 0);
  assert.equal(result.stdout, '');
});

test('CLI fails closed on non-JSON stdin that holds both markers', () => {
  const result = runGuard(`not json tool-results/${OTHER_SPILL}`);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /unredacted Crashlytics output/);
  assert.equal(result.stdout, '');
});

test('CLI allows non-JSON stdin without both markers, silently', () => {
  for (const stdin of ['', 'not json', 'tool-results only', 'crashlytics_ only']) {
    const result = runGuard(stdin);
    assert.equal(result.status, 0, stdin);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, '');
  }
});

test('CLI fails closed on JSON with missing fields that holds both markers', () => {
  const result = runGuard(JSON.stringify({ tool_name: 'Read', file: SPILL }));
  assert.equal(result.status, 2);
  const harmless = runGuard(JSON.stringify({ tool_name: 'Read', file: '/x/a.txt' }));
  assert.equal(harmless.status, 0);
  assert.equal(harmless.stdout, '');
});
