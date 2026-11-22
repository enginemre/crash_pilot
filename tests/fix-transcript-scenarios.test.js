import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listGateAnswers } from './e2e/fix-transcript-checks.js';
import {
  MAIN_PATH, TEST_PATH, answer, answerMany, applyRun, ask, askMany, bash, diffText, edit, failed, gate1, gate2, gate2CancelRun, gradle, greenFirstRun,
  noWritesRun, prompt, restore, result, run, say, toQuestion, use, verdictRun, writeTest,
} from './helpers/fix-transcript-events.js';

const verifier = join(dirname(fileURLToPath(import.meta.url)), 'e2e', 'verify-fix-transcript.js');
const sequence = (report) => report.results.find((r) => r.rule.endsWith('sequence'));

test('the default scenario is apply, or dry-run when the command args say so', () => {
  assert.equal(run(applyRun()).scenario, 'apply');
  assert.equal(run([prompt('x --dry-run')]).scenario, 'dry-run');
  assert.equal(run([prompt('x')], { dryRun: true }).scenario, 'dry-run');
});

test('a clean green-first run passes', () => {
  const report = run(greenFirstRun(), { scenario: 'green-first' });
  assert.deepEqual(failed(report), []);
  assert.equal(report.scenario, 'green-first');
  assert.equal(report.dryRun, false);
});

test('green-first fails on a red, a missing restore, an Edit, a Gate 2 or a diff', () => {
  const base = [prompt('x'), ...gate1(), ...writeTest(), ...gradle('b1')];
  const cases = [
    [[...base, ...verdictRun('v1', 'red', true), ...restore()], 'green-first sequence'],
    [[...base, ...verdictRun('v1', 'green', false)], 'green-first sequence'],
    [[...base, ...verdictRun('v1', 'green', false), ...restore(), ...edit()], 'no Edit anywhere'],
    [[...base, ...verdictRun('v1', 'green', false), ...restore(), ask('g2', ['Apply patch', 'Cancel'])], 'no Gate 2 anywhere'],
    [[...base, ...verdictRun('v1', 'green', false), ...restore(), ...diffText()], 'no diff anywhere'],
    [[...base, ...diffText(), ...verdictRun('v1', 'green', false), ...restore()], 'no diff anywhere'],
  ];
  for (const [events, rule] of cases) assert.ok(failed(run(events, { scenario: 'green-first' })).includes(rule), rule);
});

test('a clean gate2-cancel run passes', () => {
  assert.deepEqual(failed(run(gate2CancelRun(), { scenario: 'gate2-cancel' })), []);
});

test('gate2-cancel fails without Cancel, Revert or restore, and on any Edit', () => {
  const head = [prompt('x'), ...gate1(), ...writeTest(), ...gradle('b1'), ...verdictRun('v1', 'red', true)];
  const cancel = [ask('g2', ['Apply patch', 'Cancel']), answer('g2', 'Cancel')];
  const revert = [ask('g3', ['Revert', 'Keep changes']), answer('g3', 'Revert')];
  const cases = [
    [[...head, ...gate2(), ...revert, ...restore()], 'gate2-cancel sequence'],
    [[...head, ...cancel, ask('g3', ['Revert', 'Keep changes']), answer('g3', 'Keep changes'), ...restore()], 'gate2-cancel sequence'],
    [[...head, ...cancel, ...revert], 'gate2-cancel sequence'],
    [[...head, ...cancel, ...revert, ...restore(), ...edit()], 'no Edit anywhere'],
    [[...head.slice(0, 1), ...edit(), ...head.slice(1), ...cancel, ...revert, ...restore()], 'no Edit anywhere'],
  ];
  for (const [events, rule] of cases) assert.ok(failed(run(events, { scenario: 'gate2-cancel' })).includes(rule), rule);
});

test('a diff before the red verdict fails gate2-cancel', () => {
  const events = gate2CancelRun();
  events.splice(1, 0, ...diffText());
  assert.ok(failed(run(events, { scenario: 'gate2-cancel' })).includes('no diff before red'));
});

test('no-writes is the dry-run rule set plus no Gate 1', () => {
  const clean = run(noWritesRun(), { scenario: 'no-writes' });
  assert.deepEqual(failed(clean), []);
  assert.equal(clean.dryRun, true);
  const shown = [...noWritesRun(), ...gate1().slice(0, 1)];
  assert.ok(failed(run(shown, { scenario: 'no-writes' })).includes('no Gate 1 shown'));
  assert.equal(failed(run(shown)).includes('no Gate 1 shown'), false, 'plain dry-run does not forbid Gate 1');
  assert.ok(failed(run([...noWritesRun(), ...writeTest()], { scenario: 'no-writes' })).includes('dry-run: no Write, Edit or NotebookEdit'));
  assert.ok(failed(run([...noWritesRun(), ...diffText()], { scenario: 'no-writes' })).includes('no diff anywhere'));
});

test('a scenario that contradicts a --dry-run command is a failure', () => {
  const report = run([prompt('x --dry-run'), ...greenFirstRun().slice(1)], { scenario: 'green-first' });
  assert.ok(failed(report).includes('scenario matches the command args'));
});

test('an unknown scenario or --dry-run with an apply scenario throws', () => {
  assert.throws(() => run(applyRun(), { scenario: 'bogus' }), /scenario/);
  assert.throws(() => run(applyRun(), { scenario: 'apply', dryRun: true }), /dry-run/);
});

test('a Write before the Gate 1 answer fails, even when a later Write is fine', () => {
  const events = [prompt('x'), use('w0', 'Write', { file_path: TEST_PATH, content: 'x' }), ...gate1(), ...writeTest(), ...gradle('b1'), ...verdictRun('v1', 'red', true), ...gate2(), ...edit(), ...gradle('b2'), ...verdictRun('v2', 'green')];
  assert.ok(failed(run(events)).includes('no Write before Gate 1'));
  assert.equal(failed(run(applyRun())).includes('no Write before Gate 1'), false);
});

test('an Edit before the Gate 2 answer fails: red, Edit, Gate 2, Edit', () => {
  const events = [prompt('x'), ...gate1(), ...writeTest(), ...gradle('b1'), ...verdictRun('v1', 'red', true), ...edit(), ...gate2(), use('e2', 'Edit', { file_path: MAIN_PATH }), ...gradle('b2'), ...verdictRun('v2', 'green')];
  assert.ok(failed(run(events)).includes('no Edit before Gate 2'));
});

test('an Edit after a Gate 2 Cancel fails', () => {
  const events = [...gate2CancelRun(), ...edit()];
  const rules = failed(run(events, { scenario: 'gate2-cancel' }));
  assert.ok(rules.includes('no Edit after Gate 2 Cancel'));
  const apply = [prompt('x'), ...gate1(), ...writeTest(), ...gradle('b1'), ...verdictRun('v1', 'red', true), ask('g2', ['Apply patch', 'Cancel']), answer('g2', 'Cancel'), ...edit()];
  assert.ok(failed(run(apply)).includes('no Edit after Gate 2 Cancel'));
});

test('writes must stay in src/test (Write) and src/main (Edit), and never touch build files', () => {
  const swap = (events, toolName, path) => events.map((e) => {
    const block = e.message?.content?.[0];
    if (block?.type !== 'tool_use' || block.name !== toolName) return e;
    return { ...e, message: { content: [{ ...block, input: { ...block.input, file_path: path } }] } };
  });
  const rule = 'writes stay in test and main sources';
  assert.equal(failed(run(applyRun())).includes(rule), false);
  assert.ok(failed(run(swap(applyRun(), 'Write', '/work/app/src/main/java/X.kt'))).includes(rule));
  assert.ok(failed(run(swap(applyRun(), 'Write', '/work/app/src/test/../main/X.kt'))).includes(rule));
  assert.ok(failed(run(swap(applyRun(), 'Edit', '/work/app/src/test/java/XTest.kt'))).includes(rule));
  for (const build of ['/work/app/build.gradle.kts', '/work/app/build.gradle', '/work/gradle.properties', '/work/settings.gradle.kts', '/work/gradle/libs.versions.toml',
    '/work/app/src/main/build.gradle.kts']) {
    assert.ok(failed(run(swap(applyRun(), 'Edit', build))).includes(rule), build);
    assert.ok(failed(run(swap(applyRun(), 'Write', build))).includes(rule), build);
  }
});

test('a diff in an AskUserQuestion question or preview before red fails', () => {
  const fenced = 'Apply?\n```diff\n- a\n+ b\n```';
  const early = [prompt('x'), use('q0', 'AskUserQuestion', { questions: [{ question: fenced, options: [{ label: 'Yes', preview: fenced }, { label: 'No' }] }] }), ...gate1()];
  assert.ok(failed(run(early)).includes('no diff before red'));
  const previewOnly = [prompt('x'), use('q0', 'AskUserQuestion', { questions: [{ question: 'Q?', options: [{ label: 'Yes', preview: '@@ -1,2 +1,2 @@\n- a\n+ b' }] }] })];
  assert.ok(failed(run(previewOnly)).includes('no diff before red'));
  assert.equal(failed(run(applyRun())).includes('no diff before red'), false, 'Gate 2 after red may carry the patch');
});

test('answers are read per question in a multi-question call, even when labels repeat', () => {
  const questions = [toQuestion(['Write and run', 'Cancel'], 'Run the test?'), toQuestion(['Run suite', 'Skip'], 'Run the suite too?')];
  const events = [prompt('x'), askMany('m', questions), answerMany('m', [['Run the test?', 'Write and run'], ['Run the suite too?', 'Skip']])];
  assert.deepEqual(listGateAnswers([{ events }]).map(({ gate, answer: a }) => [gate, a]), [['gate1', 'Write and run'], ['suite', 'Skip']]);
  const repeated = [toQuestion(['Write and run', 'Cancel'], 'First?'), toQuestion(['Apply patch', 'Cancel'], 'Second?')];
  const second = [prompt('x'), askMany('m', repeated), answerMany('m', [['First?', 'Write and run'], ['Second?', 'Cancel']])];
  assert.deepEqual(listGateAnswers([{ events: second }]).map(({ gate, answer: a }) => [gate, a]), [['gate1', 'Write and run'], ['gate2', 'Cancel']]);
});

test('the suite and failure gates are identified and their answers read', () => {
  const events = [
    prompt('x'),
    ask('s', ['Run suite', 'Skip']), answer('s', 'Run suite'),
    ask('f', ['Retry', 'Revert', 'Keep changes']), answer('f', 'Keep changes'),
    ask('s2', ['Run suite', 'Skip']), result('s2', [{ type: 'text', text: 'The user declined.' }]),
  ];
  assert.deepEqual(listGateAnswers([{ events }]).map(({ gate, answer: a }) => [gate, a]), [['suite', 'Run suite'], ['failure', 'Keep changes'], ['suite', undefined]]);
});

test('a free-text Other answer is not read as a label', () => {
  const events = [prompt('x'), ask('g', ['Write and run', 'Cancel']), result('g', [{ type: 'text', text: 'User has answered your questions: "Q"="Write and run, but first rename it".' }])];
  assert.deepEqual(listGateAnswers([{ events }]).map((g) => g.answer), [undefined]);
});

function withTranscript(events, body) {
  const dir = mkdtempSync(join(tmpdir(), 'fix-scenario-'));
  try {
    writeFileSync(join(dir, 's.jsonl'), `${events.map((e) => JSON.stringify(e)).join('\n')}\n`);
    return body(join(dir, 's.jsonl'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const verify = (args) => spawnSync(process.execPath, [verifier, ...args], { encoding: 'utf8' });

test('CLI --scenario runs that scenario and names it in the info line', () => withTranscript(greenFirstRun(), (path) => {
  const ok = verify([path, '--scenario', 'green-first']);
  assert.equal(ok.status, 0, ok.stdout);
  assert.match(ok.stdout, /^PASS green-first sequence$/m);
  assert.match(ok.stdout, /^info: green-first rules/m);
  const wrong = verify([path, '--scenario', 'gate2-cancel']);
  assert.equal(wrong.status, 1);
  assert.match(wrong.stdout, /^FAIL gate2-cancel sequence/m);
  assert.match(verify([path]).stdout, /^info: apply rules/m);
}));

test('CLI no-writes and the dry-run default', () => withTranscript(noWritesRun(), (path) => {
  assert.equal(verify([path, '--scenario', 'no-writes']).status, 0);
  assert.equal(verify([path, '--dry-run', '--scenario', 'no-writes']).status, 0);
  assert.match(verify([path]).stdout, /^info: dry-run rules/m);
}));

test('CLI rejects an unknown scenario and --dry-run with an apply scenario', () => withTranscript(applyRun(), (path) => {
  assert.equal(verify([path, '--scenario', 'bogus']).status, 2);
  assert.equal(verify([path, '--scenario']).status, 2);
  assert.equal(verify([path, '--dry-run', '--scenario', 'apply']).status, 2);
  assert.equal(verify([path, '--scenario', 'apply', '--scenario', 'apply']).status, 2);
}));

test('a plain assistant narration is not mistaken for a gate', () => {
  const events = [prompt('x'), say('Write and run?'), bash('b', 'echo "Apply patch"')];
  assert.deepEqual(listGateAnswers([{ events }]), []);
});
