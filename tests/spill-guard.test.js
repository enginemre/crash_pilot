import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decideSpillAccess } from '../scripts/lib/spill-guard.js';
import { assertLinearTime } from './helpers/linear-time.js';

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

test('rejects a reader command that expands or runs another script', (t) => {
  const evil = `node "$(cat '${SPILL}')/scripts/read-spill.js" '${SPILL}'`;
  assert.equal(call('Bash', { command: evil }).deny, true);
  const copyRoot = copyScriptElsewhere(t, 'read-spill.js');
  assert.equal(call('Bash', { command: `node "${copyRoot}/scripts/read-spill.js" '${SPILL}'` }).deny, true);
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

test('allows everyday Crashlytics code searches', () => {
  assert.equal(call('Glob', { pattern: '**/CrashlyticsTree.kt' }).deny, false);
  for (const name of ['Crashlytics.java', 'crashlytics.gradle.kts', 'crashlytics.gradle', 'crashlytics.xml', 'crashlytics.toml']) {
    assert.equal(call('Glob', { pattern: `**/${name}` }).deny, false, name);
  }
  assert.equal(call('Grep', { pattern: 'firebaseCrashlytics\\s*\\{' }).deny, false);
  assert.equal(call('Grep', { pattern: 'crashlytics.*log', path: '/repo/app/src' }).deny, false);
  assert.equal(bash('git grep -n Crashlytics').deny, false);
  const projectSpill = '/Users/x/.claude/projects/-Users-x-crashlytics-demo/s1/tool-results/bash-12-ab.txt';
  assert.equal(call('Read', { file_path: projectSpill }).deny, false);
});

test('still denies Crashlytics wildcards in paths, globs and Grep path or glob', () => {
  assert.equal(call('Glob', { pattern: '**/*crashlytics*' }).deny, true);
  assert.equal(call('Glob', { pattern: '**/*crashlytics*.txt' }).deny, true);
  assert.equal(call('Glob', { pattern: '{a/*crashlytics_*,b/X.kt}' }).deny, true);
  assert.equal(call('Glob', { pattern: '**/*crashlytics_*/X.kt' }).deny, false, 'the last component is a concrete source file');
  assert.equal(call('Grep', { pattern: 'ip', glob: '*crashlytics_*', path: '/s/tool-results/x.txt' }).deny, true);
  assert.equal(call('Grep', { pattern: 'ip', glob: '*crashlytics*' }).deny, true);
  assert.equal(call('Grep', { pattern: 'ip', path: '/s/crashlytics*' }).deny, true);
  assert.equal(bash("grep -rn ip . --include='*crashlytics_*.kt'").deny, true);
});

// The shell strips the source-file suffix after the guard has judged the token, so Bash never gets the exemption.
const SUFFIX_STRIPPING_PROBES = [
  "f=~/.claude/projects/*/*/t*/mcp-*crashlytics_*.txt/a.kt; cat ${f%/a.kt}",
  'cat $(dirname ~/.claude/projects/*/*/t*/mcp-*crashlytics_*.txt/a.kt)',
  'cat ~/.claude/projects/*/*/t*/mcp-*crashlytics_*.txt${IFS}/a.kt',
  'cat ~/.claude/projects/*/*/t*/mcp-*crashlytics_*.txt$IFS/a.kt',
  "eval cat ~/.claude/projects/*/*/t*/mcp-*crashlytics_*.txt$'\\x20'/a.kt",
];

test('Bash never gets the source-file exemption, so suffix-stripping probes are denied', () => {
  for (const command of SUFFIX_STRIPPING_PROBES) assert.equal(bash(command).deny, true, command);
});

test('the source-file exemption holds only for Glob pattern and Grep glob, without , $ { or }', () => {
  assert.equal(call('Grep', { pattern: 'ip', glob: '*crashlytics_*.txt,/a.kt' }).deny, true);
  assert.equal(call('Grep', { pattern: 'ip', glob: '*crashlytics*/$x/a.kt' }).deny, true);
  assert.equal(call('Glob', { pattern: '{*crashlytics_*.txt,x}/a.kt' }).deny, true);
  assert.equal(call('Glob', { pattern: '*crashlytics_*.txt}/a.kt' }).deny, true);
  assert.equal(call('Grep', { pattern: 'ip', glob: '**/CrashlyticsTree.kt' }).deny, false);
  assert.equal(call('Grep', { pattern: 'ip', path: '**/*crashlytics*/a.kt' }).deny, true, 'Grep path is not exempt');
  assert.equal(call('Read', { file_path: '/s/*crashlytics*/a.kt' }).deny, true, 'Read is not exempt');
  assert.equal(bash("find . -path '**/*crashlytics*/a.kt'").deny, true, 'Bash is not exempt');
});

test('a Grep content pattern still counts for the directory and the joint-stem rules', () => {
  assert.equal(call('Grep', { pattern: 'tool-results/' }).deny, true);
  assert.equal(call('Grep', { pattern: 'crashlytics_', path: '/s/tool-results-notes' }).deny, true);
});

test('the joint-stem rule needs the spill marker, so a project path that holds the stem is not denied', () => {
  assert.equal(call('Grep', { pattern: 'ip', path: '/Users/x/crashlytics-demo/s1/tool-results/bash-12-ab.txt' }).deny, false);
  assert.equal(call('Grep', { pattern: 'crashlytics_', path: '/s/tool-results/bash-12-ab.txt' }).deny, true);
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

test('matching is linear on pathological text up to 2 MB', () => {
  // A cheap shape is decided in well under a millisecond, so it repeats until t(4N) reaches the helper's minimum.
  const shapes = [
    ['directory run', 150, (n) => 'tool-results/'.repeat(Math.ceil(n / 13))],
    ['long name', 100, (n) => `/x/tool-results/${'a'.repeat(n)}`],
    ['many paths', 1, (n) => Array.from({ length: Math.ceil(n / 8) }, (_, i) => `tool-results/${i}`).join(' ')],
    ['mixed characters', 10, (n) => Array.from({ length: n }, (_, i) => String.fromCharCode(33 + ((i * 7919) % 90))).join('').replace(/["'`;|&<>()=]/g, 'x')],
    ['reader prefix', 20, (n) => `node "${'/scripts/read-spill.js'.repeat(Math.ceil(n / 22))}`],
  ];
  for (const [label, repeat, makeInput] of shapes) {
    for (const tool of ['Read', 'Bash']) {
      const run = (text) => call(tool, { file_path: text, command: text });
      assertLinearTime({ label: `${tool} ${label}`, size: 512_000, makeInput, run, repeat });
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

const savePath = join(realpathSync(root), 'scripts', 'save-report.js');
const DELIMITER = 'CRASHPILOT_REPORT_EOF';
const CONSOLE_URL = 'https://console.firebase.google.com/project/demo-project/crashlytics/app/android:com.example.demo/issues/abc123?time=last-seven-days';
const REPORT_BODY = [
  '# RCA',
  `Console: ${CONSOLE_URL}`,
  '**Crashlytics** saw it',
  '{ items: 3 }',
  'crashlytics_list_events returned 3 events',
  'Never open tool-results files directly.',
].join('\n');
const SPILL_CAT = 'cat ~/.claude/projects/x/s/tool-results/mcp-x-crashlytics_list_events-1-a.txt';
const saveHeader = (script = savePath, delimiter = `'${DELIMITER}'`, args = `'/demo/repo' 'abc123'`) =>
  `node "${script}" ${args} <<${delimiter}`;
const saveCall = ({ header = saveHeader(), body = REPORT_BODY, after = '' } = {}) =>
  `${header}\n${body}\n${DELIMITER}\n${after}`;

test('allows the sanctioned save-report heredoc whose body holds URLs, markdown, braces and tool names', () => {
  assert.deepEqual(bash(saveCall({ after: '' }).replace(/\n$/, '')), { deny: false });
  assert.equal(bash(saveCall()).deny, false, 'one trailing newline');
});

test('allows the literal plugin-root form of the save call', () => {
  const header = saveHeader().replace(savePath, '${CLAUDE_PLUGIN_ROOT}/scripts/save-report.js');
  assert.equal(bash(saveCall({ header })).deny, false);
});

test('denies a save call with a command after the delimiter line', () => {
  assert.equal(bash(saveCall({ after: SPILL_CAT })).deny, true);
  assert.equal(bash(saveCall({ after: `${SPILL_CAT}\n` })).deny, true);
});

test('denies a delimiter in the middle of the body followed by a spill read', () => {
  const body = `${REPORT_BODY}\n${DELIMITER}\n${SPILL_CAT}`;
  assert.equal(bash(saveCall({ body })).deny, true);
});

test('denies a save call without the closing delimiter line', () => {
  assert.equal(bash(`${saveHeader()}\n${REPORT_BODY}`).deny, true);
  assert.equal(bash(`${saveHeader()}\n${REPORT_BODY}\n${DELIMITER} `).deny, true);
});

test('denies an unquoted or double-quoted delimiter, which would expand the body', () => {
  assert.equal(bash(saveCall({ header: saveHeader(savePath, DELIMITER) })).deny, true);
  assert.equal(bash(saveCall({ header: saveHeader(savePath, `"${DELIMITER}"`) })).deny, true);
});

// A real copy, so the realpath check (not a missing file) is what refuses it.
function copyScriptElsewhere(t, scriptName) {
  const copyRoot = mkdtempSync(join(tmpdir(), 'crashpilot-copy-'));
  t.after(() => rmSync(copyRoot, { recursive: true, force: true }));
  mkdirSync(join(copyRoot, 'scripts'));
  copyFileSync(join(root, 'scripts', scriptName), join(copyRoot, 'scripts', scriptName));
  return realpathSync(copyRoot);
}

test('denies a save call through a copy of the script that is not this plugin own file', (t) => {
  const copyRoot = copyScriptElsewhere(t, 'save-report.js');
  const header = saveHeader().replace(savePath, `${copyRoot}/scripts/save-report.js`);
  assert.equal(bash(saveCall({ header })).deny, true);
});

test('a body line ending in CR before the delimiter line is inert and allowed', () => {
  assert.equal(bash(saveCall({ body: `${REPORT_BODY}\r` })).deny, false);
});

test('a delimiter line with a CR glued to it is not the delimiter, so a spill read after it is denied', () => {
  const command = `${saveHeader()}\n${REPORT_BODY}\n${DELIMITER}\r\n${SPILL_CAT}\n`;
  assert.equal(bash(command).deny, true);
});

test('a CRLF header is not the sanctioned header', () => {
  assert.equal(bash(saveCall({ header: `${saveHeader()}\r` })).deny, true);
});

test('a tab-indented delimiter inside the body is inert under <<, so the call is allowed', () => {
  const body = `${REPORT_BODY}\n\t${DELIMITER}\n${SPILL_CAT}`;
  assert.equal(bash(saveCall({ body })).deny, false);
});

test('a <<- heredoc, which ends at a tab-indented delimiter, is not sanctioned', () => {
  const header = saveHeader().replace(`<<'${DELIMITER}'`, `<<-'${DELIMITER}'`);
  assert.equal(bash(saveCall({ header, body: `${REPORT_BODY}\n\t${DELIMITER}\n${SPILL_CAT}` })).deny, true);
});

test('a line that starts with the delimiter but goes on is body, so a spill read after it stays inert', () => {
  const body = `${REPORT_BODY}\n${DELIMITER} x\n${SPILL_CAT}`;
  assert.equal(bash(saveCall({ body })).deny, false);
});

test('denies a spill path as the root or the issue id of the save call', () => {
  const spill = '/x/tool-results/mcp-x-crashlytics_list_events-1-a.txt';
  assert.equal(bash(saveCall({ header: saveHeader(savePath, `'${DELIMITER}'`, `'/demo/repo' '${spill}'`) })).deny, true);
  assert.equal(bash(saveCall({ header: saveHeader(savePath, `'${DELIMITER}'`, `'${spill}' 'abc123'`) })).deny, true);
});

test('denies a save header that carries another command before the heredoc', () => {
  const header = `node "${savePath}" '/demo/repo' 'abc123'; ${SPILL_CAT} <<'${DELIMITER}'`;
  assert.equal(bash(saveCall({ header })).deny, true);
  assert.equal(bash(saveCall({ header: `${saveHeader()} > /tmp/copy` })).deny, true);
});

test('denies a save header with the wrong argument count or an empty argument', () => {
  assert.equal(bash(saveCall({ header: saveHeader(savePath, `'${DELIMITER}'`, `'/demo/repo'`) })).deny, true);
  assert.equal(bash(saveCall({ header: saveHeader(savePath, `'${DELIMITER}'`, `'/demo/repo' ''`) })).deny, true);
});

test('a save body or header up to 4 MB decides in linear time', () => {
  const shapes = [
    ['plain body', 200, (n) => saveCall({ body: `${'x'.repeat(100)}\n`.repeat(Math.ceil(n / 101)) })],
    ['URL body', 200, (n) => saveCall({ body: `${CONSOLE_URL}\n`.repeat(Math.ceil(n / (CONSOLE_URL.length + 1))) })],
    ['script prefix', 4, (n) => `node "${'/scripts/save-report.js'.repeat(Math.ceil(n / 23))}\n${DELIMITER}`],
  ];
  for (const [label, repeat, makeInput] of shapes) assertLinearTime({ label, size: 1_000_000, makeInput, run: bash, repeat });
});

test('every save command that SKILL.md shows is allowed', () => {
  const skill = readFileSync(join(root, 'skills', 'rca', 'SKILL.md'), 'utf8');
  const headers = skill.match(/^node "\$\{CLAUDE_PLUGIN_ROOT\}\/scripts\/save-report\.js" .*$/gm) ?? [];
  assert.ok(headers.length >= 1, 'the skill shows the save command');
  for (const shown of headers) {
    const header = shown.replace('<root>', '/demo/repo').replace('<issueId>', 'abc123');
    assert.equal(bash(saveCall({ header })).deny, false, header);
  }
});

// The fix skill's own writes and runs. A path or class under a `crashlytics` package is project code, not a spill.
const FIX_ROOT = '/demo/repo';
const FIX_TEST = 'app/src/test/java/com/example/crashpilot/checkout/CartViewModelExpiredCouponTest.kt';
const FIX_TREE = 'app/src/main/java/com/example/crashpilot/crashlytics/CrashlyticsTree.kt';
const snapshot = (args) => `node "\${CLAUDE_PLUGIN_ROOT}/scripts/fix-snapshot.js" ${args}`;

test('allows the fix skill writes, Gradle run and script calls (must-allow corpus)', () => {
  const allowed = [
    ['Write', { file_path: `${FIX_ROOT}/${FIX_TEST}`, content: 'package com.example.crashpilot.checkout\n' }],
    ['Edit', { file_path: `${FIX_ROOT}/${FIX_TEST}`, old_string: 'a', new_string: 'b' }],
    ['Edit', { file_path: `${FIX_ROOT}/${FIX_TREE}`, old_string: 'Crashlytics.log(message)', new_string: 'log(message)' }],
    ['Bash', { command: "./gradlew ':app:testDebugUnitTest' --tests 'com.example.crashpilot.crashlytics.CrashlyticsTreeRegressionTest'" }],
    ['Bash', { command: snapshot(`save '${FIX_ROOT}' 'abc123' --fresh '${FIX_TEST}'`) }],
    ['Bash', { command: snapshot(`save '${FIX_ROOT}' 'abc123' '${FIX_TREE}'`) }],
    ['Bash', { command: snapshot(`restore '${FIX_ROOT}' 'abc123'`) }],
    ['Bash', { command: snapshot(`status '${FIX_ROOT}' 'abc123'`) }],
    ['Bash', { command: `node "\${CLAUDE_PLUGIN_ROOT}/scripts/test-verdict.js" '${FIX_ROOT}' 'app' 'testDebugUnitTest' 'com.example.crashpilot.crashlytics.CrashlyticsTreeRegressionTest' '--after=${FIX_TREE}' '--expect=java.lang.IllegalStateException'` }],
    ['Read', { file_path: `${FIX_ROOT}/app/build/test-results/testDebugUnitTest/TEST-com.example.crashpilot.crashlytics.CrashlyticsTreeRegressionTest.xml` }],
  ];
  for (const [tool, input] of allowed) assert.deepEqual(call(tool, input), { deny: false }, `${tool} ${JSON.stringify(input)}`);
});

test('every fix-snapshot and test-verdict command that the fix SKILL.md shows is allowed', () => {
  const skill = readFileSync(join(root, 'skills', 'fix', 'SKILL.md'), 'utf8');
  const shown = skill.match(/node "\$\{CLAUDE_PLUGIN_ROOT\}\/scripts\/(?:fix-snapshot|test-verdict)\.js" [^`\n]*/g) ?? [];
  assert.ok(shown.length >= 5, 'the skill shows the four snapshot forms and the verdict form');
  const values = {
    '<root>': FIX_ROOT, '<issueId>': 'abc123', '<testFile>': FIX_TEST, '<path>': FIX_TREE, '<moduleDir>': 'app',
    '<testTask>': 'testDebugUnitTest', '<testClass>': 'com.example.crashpilot.crashlytics.CrashlyticsTreeRegressionTest',
    '<relpath>': FIX_TREE, '<expectedFailure>': 'java.lang.IllegalStateException',
  };
  for (const form of shown) {
    const command = Object.entries(values).reduce((text, [key, value]) => text.replaceAll(key, value), form).replace(/\s*\.\.\.$/, '');
    assert.equal(call('Bash', { command }).deny, false, command);
  }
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
