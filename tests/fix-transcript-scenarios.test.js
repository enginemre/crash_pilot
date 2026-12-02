import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listGateAnswers } from './e2e/fix-transcript-checks.js';
import {
  IOS_MAIN_REL, IOS_TEST_REL, iosApplyRun, iosRedHead, xcodebuild,
  MAIN_PATH, MAIN_REL, TEST_PATH, TEST_REL, answer, answerMany, applyRun, ask, askMany, bash, diffText, edit, failed, gate1, gate2, gate2CancelRun,
  gradle, mark, noWritesRun, notRedRun, prompt, redHead, restore, result, run, saveFresh, savePatch, say, toQuestion, use, verdictRun, writeTest,
} from './helpers/fix-transcript-events.js';

const verifier = join(dirname(fileURLToPath(import.meta.url)), 'e2e', 'verify-fix-transcript.js');
const sequence = (report) => report.results.find((r) => r.rule.endsWith('sequence'));

test('the default scenario is apply, or dry-run when the command args say so', () => {
  assert.equal(run(applyRun()).scenario, 'apply');
  assert.equal(run([prompt('x --dry-run')]).scenario, 'dry-run');
  assert.equal(run([prompt('x')], { dryRun: true }).scenario, 'dry-run');
});

test('a clean not-red run passes: green, red for another reason, or a red that fails a later check', () => {
  for (const [status, expectMatched] of [['green', false], ['red', false], ['red', true]]) {
    const report = run(notRedRun(status, expectMatched), { scenario: 'not-red' });
    assert.deepEqual(failed(report), [], `${status} ${expectMatched}`);
    assert.equal(report.scenario, 'not-red');
    assert.equal(report.dryRun, false);
  }
});

test('a not-red run may end in the failure path: a test that did not run, then Revert', () => {
  for (const status of ['not-run', 'stale', 'no-tests']) {
    const events = [prompt('x'), ...redHead(status, false), ask('f', ['Retry', 'Revert', 'Keep changes']), answer('f', 'Revert'), ...restore()];
    assert.deepEqual(failed(run(events, { scenario: 'not-red' })), [], status);
  }
});

test('green-first is an alias of not-red', () => {
  const report = run(notRedRun(), { scenario: 'green-first' });
  assert.deepEqual(failed(report), []);
  assert.equal(report.scenario, 'not-red');
});

test('not-red fails without the fresh snapshot, a verdict or a restore, and on an Edit, a Gate 2 or a diff', () => {
  const head = redHead('green', false);
  const cases = [
    [[prompt('x'), ...gate1(), ...writeTest(), ...gradle('b1'), ...verdictRun('v1', 'green', false), ...restore()], 'not-red sequence'],
    [[prompt('x'), ...head], 'not-red sequence'],
    [[prompt('x'), ...gate1(), ...saveFresh(), ...writeTest(), ...gradle('b1'), ...restore()], 'not-red sequence'],
    [[prompt('x'), ...head, ...restore(), ...edit()], 'no Edit anywhere'],
    [[prompt('x'), ...head, ...restore(), ask('g2', ['Apply patch', 'Cancel'])], 'no Gate 2 anywhere'],
    [[prompt('x'), ...head, ...savePatch(), ...gate2(), ...restore()], 'no Gate 2 anywhere'],
    [[prompt('x'), ...head, ...restore(), ...diffText()], 'no diff anywhere'],
    [[prompt('x'), ...diffText(), ...head, ...restore()], 'no diff anywhere'],
  ];
  for (const [events, rule] of cases) assert.ok(failed(run(events, { scenario: 'not-red' })).includes(rule), rule);
});

test('apply fails without the fresh snapshot before the test Write', () => {
  const late = [prompt('x'), ...gate1(), ...writeTest(), ...saveFresh(), ...applyRun().slice(8)];
  const report = run(late);
  assert.ok(failed(report).includes('apply sequence'));
  assert.match(report.results.find((r) => r.rule === 'apply sequence').detail, /Write of the test file/);
  const plain = applyRun().map((e) => JSON.parse(JSON.stringify(e).replace(" --fresh '", " '")));
  assert.ok(failed(run(plain)).includes('apply sequence'), 'a save without --fresh before the Write is not the fresh snapshot');
});

test('a zero-save apply run fails', () => {
  const isSave = (e) => String(e.message?.content?.[0]?.input?.command ?? '').includes('fix-snapshot.js" save ');
  const ids = new Set(applyRun().filter(isSave).map((e) => e.message.content[0].id));
  const events = applyRun().filter((e) => !ids.has(e.message?.content?.[0]?.id ?? e.message?.content?.[0]?.tool_use_id));
  assert.equal(events.length, applyRun().length - 4);
  const rules = failed(run(events));
  assert.ok(rules.includes('apply sequence'));
  assert.ok(rules.includes('every write was snapshotted first'));
});

test('apply and gate2-cancel fail without a patch-file save between the red verdict and the Gate 2 question', () => {
  const noPatchSave = [prompt('x'), ...redHead(), ...gate2(), ...edit(), ...mark('m2', MAIN_REL), ...gradle('b2'), ...verdictRun('v2', 'green', false)];
  assert.ok(failed(run(noPatchSave)).includes('apply sequence'));
  const betweenAskAndAnswer = [prompt('x'), ...redHead(), ask('g2', ['Apply patch', 'Cancel']), ...savePatch(), answer('g2', 'Apply patch'), ...edit(), ...mark('m2', MAIN_REL), ...gradle('b2'), ...verdictRun('v2', 'green', false)];
  assert.ok(failed(run(betweenAskAndAnswer)).includes('apply sequence'));
  const cancel = [prompt('x'), ...redHead(), ask('g2', ['Apply patch', 'Cancel']), answer('g2', 'Cancel'), ask('g3', ['Revert', 'Keep changes']), answer('g3', 'Revert'), ...restore()];
  assert.ok(failed(run(cancel, { scenario: 'gate2-cancel' })).includes('gate2-cancel sequence'));
  const beforeRed = [prompt('x'), ...gate1(), ...saveFresh(), ...writeTest(), ...savePatch(), ...gradle('b1'), ...verdictRun('v1', 'red', true), ...gate2(), ...edit(), ...gradle('b2'), ...verdictRun('v2', 'green', false)];
  assert.ok(failed(run(beforeRed)).includes('apply sequence'));
});

test('every Write and Edit must target a path given to an earlier successful save', () => {
  const rule = 'every write was snapshotted first';
  const other = '/work/app/src/main/java/com/example/crashpilot/checkout/Other.kt';
  const otherEdit = applyRun().map((e) => JSON.parse(JSON.stringify(e).replaceAll(MAIN_PATH, other)));
  assert.ok(failed(run(otherEdit)).includes(rule));
  const sibling = applyRun().map((e) => JSON.parse(JSON.stringify(e).replaceAll(MAIN_PATH, `/work/my${MAIN_REL}`)));
  assert.ok(failed(run(sibling)).includes(rule), 'a path that only ends with the saved text, not at a / boundary, is not saved');
  const errored = applyRun().map((e) => (e.message?.content?.[0]?.tool_use_id === 's1'
    ? { ...e, message: { content: [{ ...e.message.content[0], is_error: true }] } } : e));
  assert.ok(failed(run(errored)).includes(rule), 'a save that failed snapshots nothing');
  const editBeforeSave = [prompt('x'), ...redHead(), ...gate2(), ...edit(), ...savePatch(), ...gradle('b2'), ...verdictRun('v2', 'green', false)];
  assert.ok(failed(run(editBeforeSave)).includes(rule));
  assert.equal(failed(run(applyRun())).includes(rule), false);
  assert.equal(failed(run(gate2CancelRun(), { scenario: 'gate2-cancel' })).includes(rule), false);
  const unsavedTest = [prompt('x'), ...gate1(), ...saveFresh('s0', 'app/src/test/java/Other.kt'), ...writeTest(), ...gradle('b1'), ...verdictRun('v1', 'green', false), ...restore()];
  assert.ok(failed(run(unsavedTest, { scenario: 'not-red' })).includes(rule));
});

test('mark is accepted in apply runs and refused in a dry-run', () => {
  assert.deepEqual(failed(run(applyRun())), []);
  const dry = failed(run([prompt('x --dry-run'), ...mark('m', TEST_REL)]));
  assert.ok(dry.includes('dry-run: fix-snapshot status only'));
  assert.ok(failed(run([...noWritesRun(), ...mark('m', TEST_REL)], { scenario: 'no-writes' })).includes('dry-run: fix-snapshot status only'));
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
  const report = run([prompt('x --dry-run'), ...notRedRun().slice(1)], { scenario: 'not-red' });
  assert.ok(failed(report).includes('scenario matches the command args'));
});

test('an unknown scenario or --dry-run with an apply scenario throws', () => {
  assert.throws(() => run(applyRun(), { scenario: 'bogus' }), /scenario/);
  assert.throws(() => run(applyRun(), { scenario: 'apply', dryRun: true }), /dry-run/);
});

test('a Write before the Gate 1 answer fails, even when a later Write is fine', () => {
  const events = [prompt('x'), use('w0', 'Write', { file_path: TEST_PATH, content: 'x' }), ...applyRun().slice(1)];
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

test('CLI --scenario runs that scenario and names it in the info line', () => withTranscript(notRedRun(), (path) => {
  const ok = verify([path, '--scenario', 'not-red']);
  assert.equal(ok.status, 0, ok.stdout);
  assert.match(ok.stdout, /^PASS not-red sequence$/m);
  assert.match(ok.stdout, /^info: not-red rules/m);
  const alias = verify([path, '--scenario', 'green-first']);
  assert.equal(alias.status, 0, alias.stdout);
  assert.match(alias.stdout, /^info: not-red rules/m);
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

test('iOS: a clean not-red run, a clean gate2-cancel run and a no-writes run pass', () => {
  for (const [status, reproduces] of [['green', false], ['red', false], ['build-failed', null], ['crash-unreadable', null]]) {
    const events = [prompt('9a8b'), ...iosRedHead(status, reproduces), ...restore()];
    const report = run(events, { scenario: 'not-red' });
    assert.deepEqual(failed(report), [], status);
    assert.equal(report.platform, 'ios');
  }
  const cancel = [
    prompt('9a8b'), ...iosRedHead(), ...savePatch('s1', IOS_MAIN_REL),
    ask('g2', ['Apply patch', 'Cancel']), answer('g2', 'Cancel'), ask('g3', ['Revert', 'Keep changes']), answer('g3', 'Revert'), ...restore(),
  ];
  assert.deepEqual(failed(run(cancel, { scenario: 'gate2-cancel' })), []);
  assert.deepEqual(failed(run(noWritesRun(), { scenario: 'no-writes' })), []);
});

test('iOS: not-red and gate2-cancel fail on a patch, and a not-red run needs its verdict', () => {
  const edit = [prompt('9a8b'), ...iosRedHead('green', false), ...restore(), use('e1', 'Edit', { file_path: `/work/${IOS_MAIN_REL}`, old_string: 'a', new_string: 'b' })];
  assert.ok(failed(run(edit, { scenario: 'not-red' })).includes('no Edit anywhere'));
  const noVerdict = [prompt('9a8b'), ...gate1(), ...saveFresh('s0', IOS_TEST_REL), use('w1', 'Write', { file_path: `/work/${IOS_TEST_REL}`, content: 'x' }), ...xcodebuild('b1'), ...restore()];
  assert.ok(failed(run(noVerdict, { scenario: 'not-red' })).includes('not-red sequence'));
});

test('iOS: the dry-run rules refuse an xcodebuild run and every Write', () => {
  const events = [prompt('9a8b --dry-run'), ...xcodebuild('b1', 'test-without-building'), use('w1', 'Write', { file_path: `/work/${IOS_TEST_REL}`, content: 'x' })];
  const rules = failed(run(events));
  assert.ok(rules.includes('dry-run: no gradlew'));
  assert.ok(rules.includes('dry-run: no Write, Edit or NotebookEdit'));
});

test('CLI passes a clean iOS apply run and says it read it with the iOS rules', () => withTranscript(iosApplyRun(), (path) => {
  const ok = verify([path]);
  assert.equal(ok.status, 0, ok.stdout);
  assert.match(ok.stdout, /^info: apply rules \(iOS\)/m);
}));
