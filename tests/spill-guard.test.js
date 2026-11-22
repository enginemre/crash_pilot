import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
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
  assert.equal(call('Bash', { command: 'cd /x/tool-results && cat *' }).deny, true, 'a wildcard under the directory');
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

test('accepts the two reader options in either order, each at most once', () => {
  assert.equal(call('Bash', { command: reader(' --limit=300 --offset=250') }).deny, false);
  assert.equal(call('Bash', { command: reader(' --offset=1 --limit=300') }).deny, false);
  assert.equal(call('Bash', { command: reader(' --offset=1 --offset=2') }).deny, true);
  assert.equal(call('Bash', { command: reader(' --limit=1 --limit=2') }).deny, true);
  assert.equal(call('Bash', { command: reader(' --limit=1 --offset=2 --limit=3') }).deny, true);
});

test('accepts the literal plugin-root form that the skill prescribes, and nothing looser', () => {
  const literal = (tail) => `node "\${CLAUDE_PLUGIN_ROOT}/scripts/read-spill.js" '${SPILL}'${tail}`;
  assert.equal(call('Bash', { command: literal('') }).deny, false);
  assert.equal(call('Bash', { command: literal(' --offset=1 --limit=300') }).deny, false);
  assert.equal(call('Bash', { command: literal('; cat x') }).deny, true);
  assert.equal(call('Bash', { command: `node "\${CLAUDE_PLUGIN_ROOT}x/scripts/read-spill.js" '${SPILL}'` }).deny, true);
  assert.equal(call('Bash', { command: `node "\${HOME}/scripts/read-spill.js" '${SPILL}'` }).deny, true);
});

test('every reader command that SKILL.md shows is allowed', () => {
  const skill = readFileSync(join(root, 'skills', 'rca', 'SKILL.md'), 'utf8');
  const commands = skill.match(/node "\$\{CLAUDE_PLUGIN_ROOT\}\/scripts\/read-spill\.js" '<spill-file>'[^`\n]*/g) ?? [];
  assert.ok(commands.length >= 2, 'the skill shows the command in its rule and in its Commands block');
  for (const shown of commands) {
    const command = shown.replace('<spill-file>', SPILL).replaceAll('<n>', '251');
    assert.equal(call('Bash', { command }).deny, false, command);
  }
});

test('rejects a reader command that expands or runs another script', () => {
  const evil = `node "$(cat '${SPILL}')/scripts/read-spill.js" '${SPILL}'`;
  assert.equal(call('Bash', { command: evil }).deny, true);
  assert.equal(call('Bash', { command: `node "/tmp/evil/scripts/read-spill.js" '${SPILL}'` }).deny, true);
});

test('denies the directory itself and wildcards under it, for every guarded tool', () => {
  const dir = '/s/tool-results';
  assert.equal(call('Bash', { command: `grep -rE x ${dir}` }).deny, true);
  assert.equal(call('Bash', { command: `grep -rE x ${dir}/` }).deny, true);
  assert.equal(call('Bash', { command: `cat ${dir}/mcp-*` }).deny, true);
  assert.equal(call('Bash', { command: `cat ${dir}/mcp-{a,b}.txt` }).deny, true);
  assert.equal(call('Bash', { command: `ls ${dir}/.` }).deny, true);
  assert.equal(call('Grep', { pattern: 'ip', path: `${dir}/` }).deny, true);
  assert.equal(call('Grep', { pattern: 'ip', path: dir }).deny, true);
  assert.equal(call('Glob', { pattern: `${dir}/mcp-?irebase*` }).deny, true);
  assert.equal(call('Read', { file_path: dir }).deny, true);
});

test('denies tool_input strings that name the directory and the marker only jointly', () => {
  assert.equal(call('Grep', { pattern: 'ip', path: '/s/tool-results', glob: '*crashlytics_*' }).deny, true);
  assert.equal(call('Bash', { command: "grep -r ip ~/.claude/projects --include='*crashlytics_*'" }).deny, true);
  assert.equal(call('Grep', { pattern: 'crashlytics_', path: '/s/tool-results-notes' }).deny, true);
  assert.equal(call('Grep', { pattern: 'crashlytics_', path: '/repo/src' }).deny, false);
});

const bash = (command) => call('Bash', { command });

test('denies every probe of the directory, in disguise or not', () => {
  const probes = [
    "grep -r ip ~/.claude/projects --include='*crashlytics_*'",
    "find ~/.claude/projects -path '*tool-results*' -name 'mcp-*' -exec cat {} +",
    'cat /s/tool-"results"/mcp-*',
    "cat /s/tool-results/mcp-firebase-crash''lytics_list_events-1-a.txt",
    'cat /s/tool-results/mcp-firebase-crash\\lytics_x.txt',
    'cat /s/tool-results*/mcp-*',
    'cat /s/tool-result?/mcp-*',
    'cat {/s/tool-results,/y}/mcp-*',
    'cat /s/tool-results/../tool-results/',
    'ls /s/tool-results/x/..',
    "find /s -name '*crashlytics_*'",
    'cat /S/TOOL-RESULTS/MCP-FIREBASE-CRASHLYTICS_LIST_EVENTS-1-A.TXT',
  ];
  for (const command of probes) assert.equal(bash(command).deny, true, command);
  assert.equal(call('Grep', { pattern: 'ip', path: '/s/tool-results/../tool-results/' }).deny, true);
  assert.equal(call('Grep', { pattern: 'ip', path: '/s/tool-results/x/..' }).deny, true);
  assert.equal(call('Read', { file_path: '/S/TOOL-RESULTS/MCP-FIREBASE-CRASHLYTICS_LIST_EVENTS-1-A.TXT' }).deny, true);
  assert.equal(call('Glob', { pattern: '**/tool-results*/*' }).deny, true);
  assert.equal(call('Glob', { pattern: '**/*crashlytics_*' }).deny, true);
});

test('still allows concrete single files, normal files and git', () => {
  assert.equal(call('Read', { file_path: '/s/tool-results/bash-123.txt' }).deny, false);
  assert.equal(bash('cat /s/tool-results/bash-123.txt').deny, false);
  assert.equal(bash("cat '/s/tool-results/bash-123.txt'").deny, false);
  assert.equal(bash('git log --oneline').deny, false);
  assert.equal(bash("grep -rn 'TODO' src --include='*.kt'").deny, false);
  assert.equal(call('Glob', { pattern: '**/*.kt' }).deny, false);
});

test('a path before the single file must not hold a wildcard or the stem', () => {
  assert.equal(bash('cat /s/tool-resultsX/tool-results/f.txt').deny, true);
  assert.equal(bash('cat /s/tool-results/a/b.txt').deny, true);
  assert.equal(bash('cat /s/tool-results/').deny, true);
  assert.equal(bash('cat /s/tool-results').deny, true);
});

test('collecting strings never throws, even for 300k values or 10k nesting', () => {
  const wide = Array.from({ length: 300_000 }, (_, i) => `v${i}`);
  assert.equal(call('Read', { values: wide }).deny, false);
  assert.equal(call('Read', { values: [...wide, SPILL] }).deny, true);
  let deep = SPILL;
  for (let i = 0; i < 10_000; i++) deep = { next: deep };
  assert.equal(call('Read', deep).deny, true);
});

test('allows a concrete non-Crashlytics file under tool-results', () => {
  assert.equal(call('Read', { file_path: '/s/tool-results/bash-123.txt' }).deny, false);
  assert.equal(call('Bash', { command: 'cat /s/tool-results/bash-123.txt' }).deny, false);
});

test('Write and Edit are judged by their path, not by their content', () => {
  const content = `see ${SPILL} and tool-results/ and *crashlytics_*`;
  assert.equal(call('Write', { file_path: '/x/notes.md', content }).deny, false);
  assert.equal(call('Edit', { file_path: '/x/notes.md', old_string: SPILL, new_string: content }).deny, false);
  assert.equal(call('Write', { file_path: SPILL, content: 'x' }).deny, true);
  assert.equal(call('Edit', { file_path: '/s/tool-results/', old_string: 'a', new_string: 'b' }).deny, true);
});

test('matching is linear: 1 MB of pathological text decides in under a second', () => {
  const inputs = [
    'tool-results/'.repeat(Math.ceil(1_000_000 / 13)),
    `/x/tool-results/${'a'.repeat(1_000_000)}`,
    Array.from({ length: 125_000 }, (_, i) => `tool-results/${i}`).join(' '),
    Array.from({ length: 1_000_000 }, (_, i) => String.fromCharCode(33 + ((i * 7919) % 90))).join('').replace(/["'`;|&<>()=]/g, 'x'),
    `node "${'/scripts/read-spill.js'.repeat(45_000)}`,
  ];
  for (const text of inputs) {
    for (const tool of ['Read', 'Bash']) {
      const started = performance.now();
      call(tool, { file_path: text, command: text });
      assert.ok(performance.now() - started < 1000, `${tool} took ${performance.now() - started} ms`);
    }
  }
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
  assert.ok(reason.endsWith(`/scripts/read-spill.js" '<spill-file>' [--offset=N] [--limit=N]`));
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
