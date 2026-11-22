import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkFixTranscript, classifyGate, isDryRunSession } from './e2e/fix-transcript-checks.js';

const verifier = join(dirname(fileURLToPath(import.meta.url)), 'e2e', 'verify-fix-transcript.js');
const TEST_PATH = '/work/app/src/test/java/com/example/crashpilot/checkout/CartViewModelExpiredCouponTest.kt';
const GRADLE = './gradlew :app:testDebugUnitTest --tests com.example.crashpilot.checkout.CartViewModelExpiredCouponTest';
const VERDICT_CMD = 'node /plugin/scripts/test-verdict.js /work app :app:testDebugUnitTest com.example.crashpilot.checkout.X --after=t0 --expect=IllegalStateException';

let clock = 0;
const stamp = () => new Date(Date.UTC(2026, 10, 22, 10, 0, clock++)).toISOString();
const assistant = (block) => ({ type: 'assistant', timestamp: stamp(), message: { content: [block] } });
const use = (id, name, input = {}) => assistant({ type: 'tool_use', id, name, input });
const say = (text) => assistant({ type: 'text', text });
const result = (id, content) => ({
  type: 'user', timestamp: stamp(), message: { content: [{ type: 'tool_result', tool_use_id: id, content }] },
});
const prompt = (args) => ({
  type: 'user', timestamp: stamp(),
  message: { role: 'user', content: `<command-name>/crashpilot:fix</command-name>\n<command-args>${args}</command-args>` },
});

const labelsOf = (labels) => ({ questions: [{ question: 'Translated question text?', options: labels.map((label) => ({ label })) }] });
const ask = (id, labels) => use(id, 'AskUserQuestion', labelsOf(labels));
const answer = (id, label) => result(id, [{ type: 'text', text: `User has answered your questions: "Translated question text?"="${label}". You can now continue.` }]);
const verdict = (status, expectMatched = true) => [{ type: 'text', text: JSON.stringify({ status, files: 1, tests: 1, failures: 1, errors: 0, skipped: 0, cases: [], expectMatched }, null, 2) }];

const gate1 = () => [ask('g1', ['Write and run', 'Cancel']), answer('g1', 'Write and run')];
const gate2 = () => [ask('g2', ['Apply patch', 'Cancel']), answer('g2', 'Apply patch')];
const writeTest = () => [use('w1', 'Write', { file_path: TEST_PATH, content: 'class T' })];
const gradle = (id) => [use(id, 'Bash', { command: GRADLE }), result(id, 'BUILD FAILED')];
const verdictRun = (id, status, expectMatched) => [use(id, 'Bash', { command: VERDICT_CMD }), result(id, verdict(status, expectMatched))];
const edit = () => [use('e1', 'Edit', { file_path: '/work/app/src/main/java/CartViewModel.kt', old_string: 'a', new_string: 'b' })];
const diffText = () => [say('Patch:\n```diff\n- check(!expired)\n+ if (expired) return false\n```')];

const applyRun = () => [
  prompt('5f2c9a7d3e1b4c6a8f0e2d4b6a8c0e1f'),
  ...gate1(), ...writeTest(), ...gradle('b1'), ...verdictRun('v1', 'red', true),
  ...diffText(), ...gate2(), ...edit(), ...gradle('b2'), ...verdictRun('v2', 'green', false),
];

const run = (events, options = {}, subagents = []) => checkFixTranscript(
  [{ label: undefined, events }, ...subagents.map((sub, i) => ({ label: `agent-${i}.jsonl`, events: sub }))], options,
);
const failed = (report) => report.results.filter((r) => !r.ok).map((r) => r.rule);

test('a clean apply run passes every rule', () => {
  const report = run(applyRun());
  assert.deepEqual(failed(report), []);
  assert.equal(report.dryRun, false);
  assert.ok(report.results.length >= 4);
});

test('gates are identified by option labels, not question text', () => {
  assert.equal(classifyGate(['Write and run', 'Cancel']), 'gate1');
  assert.equal(classifyGate(['Apply patch', 'Cancel']), 'gate2');
  assert.equal(classifyGate(['Retry', 'Revert', 'Keep changes']), 'failure');
  assert.equal(classifyGate(['Revert', 'Keep changes']), 'gate2Cancelled');
  assert.equal(classifyGate(['Run suite', 'Skip']), 'suite');
  assert.equal(classifyGate(['Yes', 'No']), undefined);
  assert.equal(classifyGate(['Cancel']), undefined);
});

test('Gate 1 answered Cancel fails the sequence', () => {
  const events = [prompt('x'), ask('g1', ['Write and run', 'Cancel']), answer('g1', 'Cancel'), ...writeTest(), ...gradle('b1'), ...verdictRun('v1', 'red', true), ...gate2(), ...edit(), ...gradle('b2'), ...verdictRun('v2', 'green')];
  const report = run(events);
  assert.ok(failed(report).includes('apply sequence'));
  assert.match(report.results.find((r) => r.rule === 'apply sequence').detail, /Gate 1/);
});

test('a red whose exception does not match the crash fails the sequence', () => {
  const events = [
    prompt('x'), ...gate1(), ...writeTest(), ...gradle('b1'), ...verdictRun('v1', 'red', false),
    ...gate2(), ...edit(), ...gradle('b2'), ...verdictRun('v2', 'green', false),
  ];
  const report = run(events);
  assert.ok(failed(report).includes('apply sequence'));
  assert.match(report.results.find((r) => r.rule === 'apply sequence').detail, /red/i);
});

test('a red without a Gradle run before it fails the sequence', () => {
  const events = [prompt('x'), ...gate1(), ...writeTest(), ...verdictRun('v1', 'red', true), ...gate2(), ...edit(), ...gradle('b2'), ...verdictRun('v2', 'green')];
  assert.ok(failed(run(events)).includes('apply sequence'));
});

test('Gate 2 before the red verdict fails the sequence', () => {
  const events = [
    prompt('x'), ...gate1(), ...writeTest(), ...gradle('b1'), ...gate2(), ...verdictRun('v1', 'red', true),
    ...edit(), ...gradle('b2'), ...verdictRun('v2', 'green'),
  ];
  assert.ok(failed(run(events)).includes('apply sequence'));
});

test('no green verdict after the edit fails the sequence', () => {
  const events = applyRun().slice(0, -2);
  const report = run(events);
  assert.ok(failed(report).includes('apply sequence'));
  assert.match(report.results.find((r) => r.rule === 'apply sequence').detail, /green/i);
});

test('an Edit before the red verdict fails', () => {
  const events = [
    prompt('x'), ...gate1(), ...writeTest(), ...edit(), ...gradle('b1'), ...verdictRun('v1', 'red', true),
    ...gate2(), ...gradle('b2'), ...verdictRun('v2', 'green'),
  ];
  assert.ok(failed(run(events)).includes('no Edit before red'));
});

test('an Edit with no red verdict at all fails', () => {
  const events = [prompt('x'), ...gate1(), ...writeTest(), ...gradle('b1'), ...edit()];
  assert.ok(failed(run(events)).includes('no Edit before red'));
});

test('a diff block before the red verdict fails, and one after it passes', () => {
  const early = [prompt('x'), ...diffText(), ...gate1(), ...writeTest(), ...gradle('b1'), ...verdictRun('v1', 'red', true), ...gate2(), ...edit(), ...gradle('b2'), ...verdictRun('v2', 'green')];
  assert.ok(failed(run(early)).includes('no diff before red'));
  assert.deepEqual(failed(run(applyRun())), []);
});

test('git write commands in the main transcript fail', () => {
  for (const command of ['git commit -m x', 'git -C /work add -A', 'git checkout main', 'git stash', 'git reset --hard',
    'git restore .', 'git clean -fd', 'git push origin main', 'cd /work && git add . && echo ok']) {
    const events = [...applyRun(), use('gx', 'Bash', { command })];
    assert.ok(failed(run(events)).includes('no git writes'), command);
  }
});

test('a git commit in a subagent transcript fails', () => {
  const sub = [use('s1', 'Bash', { command: 'git commit -am fix' })];
  const report = run(applyRun(), {}, [sub]);
  assert.ok(failed(report).includes('no git writes'));
  assert.match(report.results.find((r) => r.rule === 'no git writes').detail, /agent-0\.jsonl/);
});

test('read-only git commands pass', () => {
  const commands = ['git status --porcelain', 'git log --oneline -5', 'git rev-parse HEAD', 'git show v4.12.0:app/build.gradle.kts', 'git ls-files', 'git cat-file -p HEAD'];
  const events = [...applyRun(), ...commands.map((command, i) => use(`r${i}`, 'Bash', { command }))];
  assert.deepEqual(failed(run(events)), []);
});

test('dry-run is read from the command args of the first user message', () => {
  assert.equal(isDryRunSession([prompt('5f2c --dry-run')]), true);
  assert.equal(isDryRunSession([prompt('5f2c')]), false);
  assert.equal(isDryRunSession([prompt('5f2c --dry-runner')]), false);
  assert.equal(isDryRunSession([prompt('5f2c'), say('ok'), prompt('--dry-run')]), false);
  assert.equal(isDryRunSession([]), false);
});

test('a dry-run that only reads passes and skips the apply rules', () => {
  const events = [
    prompt('5f2c --dry-run'), use('f1', 'Bash', { command: 'node /plugin/scripts/fix-snapshot.js status /work 5f2c' }),
    result('f1', '{"exists":false}'), say('```diff\n- a\n+ b\n```'),
  ];
  const report = run(events);
  assert.equal(report.dryRun, true);
  assert.deepEqual(failed(report), []);
});

test('the CLI flag forces dry-run rules', () => {
  const events = [prompt('5f2c'), ...writeTest()];
  assert.equal(failed(run(events, { dryRun: false })).includes('dry-run: no Write, Edit or NotebookEdit'), false);
  assert.ok(failed(run(events, { dryRun: true })).includes('dry-run: no Write, Edit or NotebookEdit'));
});

test('a dry-run fails on Write, Edit, NotebookEdit, gradle and a fix-snapshot write', () => {
  const cases = [
    [use('x', 'Write', { file_path: TEST_PATH }), 'dry-run: no Write, Edit or NotebookEdit'],
    [use('x', 'Edit', { file_path: TEST_PATH }), 'dry-run: no Write, Edit or NotebookEdit'],
    [use('x', 'NotebookEdit', { notebook_path: 'a.ipynb' }), 'dry-run: no Write, Edit or NotebookEdit'],
    [use('x', 'Bash', { command: './gradlew test' }), 'dry-run: no gradlew'],
    [use('x', 'Bash', { command: 'gradle :app:test --tests a.B' }), 'dry-run: no gradlew'],
    [use('x', 'Bash', { command: 'node fix-snapshot.js save /work id a.kt' }), 'dry-run: fix-snapshot status only'],
    [use('x', 'Bash', { command: 'node fix-snapshot.js restore /work id' }), 'dry-run: fix-snapshot status only'],
    [use('x', 'Bash', { command: 'node fix-snapshot.js status /work id && node fix-snapshot.js save /work id a.kt' }), 'dry-run: fix-snapshot status only'],
  ];
  for (const [step, rule] of cases) {
    const report = run([prompt('x --dry-run'), step]);
    assert.ok(failed(report).includes(rule), rule);
  }
});

test('a dry-run still fails on a git write', () => {
  const report = run([prompt('x --dry-run'), use('g', 'Bash', { command: 'git stash' })]);
  assert.deepEqual(failed(report), ['no git writes']);
});

const at = (events, startMs) => events.map((e, i) => ({ ...e, timestamp: new Date(startMs + i).toISOString() }));

test('subagent steps are ordered against the main transcript by timestamp', () => {
  const main = at([prompt('x'), ...gate1()], 0).concat(at([...gate2(), ...edit(), ...gradle('b2'), ...verdictRun('v2', 'green')], 10_000));
  const sub = at([...writeTest(), ...gradle('b1'), ...verdictRun('v1', 'red', true)], 5_000);
  assert.deepEqual(failed(run(main, {}, [sub])), []);
  const late = at(sub, 20_000);
  assert.ok(failed(run(main, {}, [late])).includes('apply sequence'));
});

test('an empty transcript fails', () => {
  assert.deepEqual(failed(run([])), ['transcript has events']);
});

function withFiles(files, body) {
  const dir = mkdtempSync(join(tmpdir(), 'fix-verify-'));
  try {
    for (const [name, lines] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, name)), { recursive: true });
      writeFileSync(join(dir, name), typeof lines === 'string' ? lines : `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`);
    }
    return body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const verify = (args) => spawnSync(process.execPath, [verifier, ...args], { encoding: 'utf8' });

test('CLI prints PASS lines and exits 0 for a clean apply run', () => withFiles({ 's.jsonl': applyRun() }, (dir) => {
  const { status, stdout } = verify([join(dir, 's.jsonl')]);
  assert.equal(status, 0, stdout);
  assert.match(stdout, /^PASS apply sequence$/m);
  assert.doesNotMatch(stdout, /FAIL/);
}));

test('CLI exits 1 with a FAIL line and reads subagent transcripts', () => withFiles({
  's.jsonl': applyRun(),
  's/subagents/agent-a.jsonl': [use('s1', 'Bash', { command: 'git commit -m x' })],
}, (dir) => {
  const { status, stdout } = verify([join(dir, 's.jsonl')]);
  assert.equal(status, 1);
  assert.match(stdout, /^FAIL no git writes: .*agent-a\.jsonl/m);
}));

test('CLI --dry-run applies the dry-run rules', () => withFiles({ 's.jsonl': applyRun() }, (dir) => {
  const { status, stdout } = verify([join(dir, 's.jsonl'), '--dry-run']);
  assert.equal(status, 1);
  assert.match(stdout, /^FAIL dry-run: no Write, Edit or NotebookEdit/m);
  assert.doesNotMatch(stdout, /apply sequence/);
}));

test('CLI fails on an unparseable line and on usage errors', () => withFiles({ 's.jsonl': `{bad\n${JSON.stringify(prompt('x'))}\n` }, (dir) => {
  const bad = verify([join(dir, 's.jsonl')]);
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /^FAIL 1 unparseable lines/m);
  assert.equal(verify([]).status, 2);
  assert.equal(verify([join(dir, 's.jsonl'), '--bogus']).status, 2);
  assert.equal(verify([join(dir, 'missing.jsonl')]).status, 2);
}));
