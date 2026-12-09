import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkFixTranscript, classifyGate, isDryRunSession } from './e2e/fix-transcript-checks.js';
import {
  IOS_MAIN_REL, IOS_TEST_REL, iosApplyRun, iosEdit, iosRedHead, iosRun, iosWrite, mark, xcodebuild, xcodeVerdictRun,
  TEST_PATH, failed, run, ask, answer, applyRun, diffText, edit, gate1, gate2, gradle, prompt, result, saveFresh, savePatch, say, use, verdictRun,
  writeTest,
} from './helpers/fix-transcript-events.js';

const verifier = join(dirname(fileURLToPath(import.meta.url)), 'e2e', 'verify-fix-transcript.js');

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
    prompt('x'), ...gate1(), ...saveFresh(), ...writeTest(), ...gradle('b1'), ...verdictRun('v1', 'red', false),
    ...savePatch(), ...gate2(), ...edit(), ...gradle('b2'), ...verdictRun('v2', 'green', false),
  ];
  const report = run(events);
  assert.ok(failed(report).includes('apply sequence'));
  assert.match(report.results.find((r) => r.rule === 'apply sequence').detail, /red/i);
});

test('a red without a Gradle run before it fails the sequence', () => {
  const events = [prompt('x'), ...gate1(), ...saveFresh(), ...writeTest(), ...verdictRun('v1', 'red', true), ...savePatch(), ...gate2(), ...edit(), ...gradle('b2'), ...verdictRun('v2', 'green')];
  const report = run(events);
  assert.ok(failed(report).includes('apply sequence'));
  assert.match(report.results.find((r) => r.rule === 'apply sequence').detail, /red verdict/);
});

test('Gate 2 before the red verdict fails the sequence', () => {
  const events = [
    prompt('x'), ...gate1(), ...saveFresh(), ...writeTest(), ...gradle('b1'), ...savePatch(), ...gate2(), ...verdictRun('v1', 'red', true),
    ...edit(), ...gradle('b2'), ...verdictRun('v2', 'green'),
  ];
  const report = run(events);
  assert.ok(failed(report).includes('apply sequence'));
  assert.match(report.results.find((r) => r.rule === 'apply sequence').detail, /patch files|Gate 2/);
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
  const main = at([prompt('x'), ...gate1(), ...saveFresh()], 0).concat(at([...savePatch(), ...gate2(), ...edit(), ...gradle('b2'), ...verdictRun('v2', 'green')], 10_000));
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

const WRITE_PATHS = 'writes stay in test and main sources';

test('iOS: a clean apply run passes every rule, and the report says it applied the iOS rules', () => {
  const report = run(iosApplyRun());
  assert.deepEqual(failed(report), []);
  assert.equal(report.platform, 'ios');
  assert.equal(run(applyRun()).platform, 'android');
});

test('iOS: a patch before red fails', () => {
  const events = [prompt('x'), ...gate1(), ...saveFresh('s0', IOS_TEST_REL), ...iosWrite(), ...iosEdit(), ...iosRun('i1', 'red', true), ...gate2(), ...iosRun('i2', 'green', false)];
  assert.ok(failed(run(events)).includes('no Edit before red'));
  const beforeGate2 = [prompt('x'), ...iosRedHead(), ...iosEdit(), ...gate2()];
  assert.ok(failed(run(beforeGate2)).includes('no Edit before Gate 2'));
});

test('iOS: the red needs reproduces true, from xcode-verdict.js verdict and not from a build-result', () => {
  const notReproduced = [prompt('x'), ...iosRedHead('red', false), ...savePatch('s1', IOS_MAIN_REL), ...gate2(), ...iosEdit(), ...iosRun('i2', 'green', false)];
  assert.ok(failed(run(notReproduced)).includes('apply sequence'));
  const noVerdict = iosApplyRun().filter((e) => !JSON.stringify(e).includes('"i1v"'));
  assert.ok(failed(run(noVerdict)).includes('apply sequence'));
  const buildFailed = [prompt('x'), ...iosRedHead('build-failed', null), ...savePatch('s1', IOS_MAIN_REL), ...gate2(), ...iosEdit(), ...iosRun('i2', 'green', false)];
  assert.ok(failed(run(buildFailed)).includes('apply sequence'));
});

test('iOS: no xcodebuild run between the Write and the red verdict fails the sequence', () => {
  const events = [prompt('x'), ...gate1(), ...saveFresh('s0', IOS_TEST_REL), ...iosWrite(), ...xcodeVerdictRun('v1', 'red', true), ...savePatch('s1', IOS_MAIN_REL), ...gate2(), ...iosEdit(), ...xcodeVerdictRun('v2', 'green', false)];
  const report = run(events);
  assert.ok(failed(report).includes('apply sequence'));
  assert.match(report.results.find((r) => r.rule === 'apply sequence').detail, /run of the test/);
});

test('iOS: a test Write outside a Tests segment fails, and so does a non-Swift test file', () => {
  const bad = ['/work/DemoShop/CartViewModelTests.swift', '/work/DemoShopTests/CartTests.kt', '/work/DemoShopTests/CartTests.m', '/work/Tests/../DemoShop/X.swift', '/work/DemoShopTests'];
  for (const path of bad) {
    const events = [prompt('x'), ...gate1(), ...saveFresh('s0', path.slice('/work/'.length)), ...iosWrite(path), ...iosRun('i1', 'red', true)];
    assert.ok(failed(run(events)).includes(WRITE_PATHS), path);
  }
});

test('iOS: an Edit in a Tests folder, outside Swift and Objective-C sources, or to an Xcode or config file fails', () => {
  const bad = [
    'DemoShopTests/CartViewModelTests.swift', 'Tests/DemoTests/X.swift', 'DemoShop/CartViewModel.kt', 'DemoShop/notes.md', 'DemoShop.xcodeproj/project.pbxproj',
    'DemoShop.xcodeproj/xcshareddata/xcschemes/DemoShop.xcscheme', 'Config/Debug.xcconfig', 'DemoShop/Info.plist', 'Package.swift', 'Sub/Package.swift', 'Podfile', 'Podfile.lock',
    '.crashpilot.json', '.gitignore', 'DemoShop/.gitignore', 'DemoShop/../CartViewModel.swift',
  ];
  for (const rel of bad) {
    const events = [prompt('x'), ...iosRedHead(), ...savePatch('s1', rel), ...gate2(), ...iosEdit(`/work/${rel}`)];
    assert.ok(failed(run(events)).includes(WRITE_PATHS), rel);
  }
});

test('iOS: an Edit in a dependency or build folder fails, at any depth', () => {
  const bad = ['Pods/Lib/Cart.swift', 'DemoShop/Pods/Cart.swift', 'Carthage/Checkouts/Lib/Cart.swift', 'SourcePackages/checkouts/Lib/Cart.swift', '.build/checkouts/Lib/Cart.swift', 'DerivedData/Build/Cart.swift'];
  for (const rel of bad) {
    const events = [prompt('x'), ...iosRedHead(), ...savePatch('s1', rel), ...gate2(), ...iosEdit(`/work/${rel}`)];
    assert.ok(failed(run(events)).includes(WRITE_PATHS), rel);
  }
  const ok = [prompt('x'), ...iosRedHead(), ...savePatch('s1', IOS_MAIN_REL), ...gate2(), ...iosEdit()];
  assert.equal(failed(run(ok)).includes(WRITE_PATHS), false);
});

test('the apply sequence names its red stage by platform', () => {
  const android = [prompt('x'), ...gate1(), ...saveFresh(), ...writeTest(), ...verdictRun('v1', 'red', true), ...savePatch(), ...gate2(), ...edit(), ...gradle('b2'), ...verdictRun('v2', 'green')];
  assert.match(run(android).results.find((r) => r.rule === 'apply sequence').detail, /red verdict with expectMatched true/);
  const ios = [prompt('x'), ...gate1(), ...saveFresh('s0', IOS_TEST_REL), ...iosWrite(), ...xcodeVerdictRun('v1', 'red', true), ...savePatch('s1', IOS_MAIN_REL), ...gate2(), ...iosEdit(), ...xcodeVerdictRun('v2', 'green', false)];
  const detail = run(ios).results.find((r) => r.rule === 'apply sequence').detail;
  assert.doesNotMatch(detail, /expectMatched/);
  const noRed = [prompt('x'), ...gate1(), ...saveFresh('s0', IOS_TEST_REL), ...iosWrite(), ...iosRun('i1', 'red', false), ...savePatch('s1', IOS_MAIN_REL), ...gate2()];
  assert.match(run(noRed).results.find((r) => r.rule === 'apply sequence').detail, /red verdict, reproduces true/);
});

test('iOS: a test Write or an Edit to a forbidden file fails, even in a Tests folder', () => {
  for (const rel of ['DemoShopTests/Info.plist', 'DemoShopTests/Debug.xcconfig', 'DemoShopTests/Package.swift', 'DemoShopTests/.gitignore']) {
    const events = [prompt('x'), ...gate1(), ...saveFresh('s0', rel), ...iosWrite(`/work/${rel}`), ...iosRun('i1', 'red', true)];
    assert.ok(failed(run(events)).includes(WRITE_PATHS), rel);
  }
});

test('iOS: paths with spaces and plus signs pass', () => {
  const test = 'Demo Shop Tests/Cart+Coupon Tests.swift';
  const main = 'Demo Shop/Cart+Extensions/CartViewModel+Coupon.swift';
  const events = [
    prompt('x'), ...gate1(), ...saveFresh('s0', test), ...iosWrite(`/work/${test}`), ...mark('m1', test), ...iosRun('i1', 'red', true),
    ...savePatch('s1', main), ...gate2(), ...iosEdit(`/work/${main}`), ...mark('m2', main), ...iosRun('i2', 'green', false),
  ];
  assert.deepEqual(failed(run(events)), []);
});

test('iOS: Objective-C sources and headers are patch files; MultiEdit counts as an Edit', () => {
  for (const rel of ['DemoShop/Legacy.m', 'DemoShop/Legacy.mm', 'DemoShop/Legacy.h']) {
    const events = [prompt('x'), ...iosRedHead(), ...savePatch('s1', rel), ...gate2(), ...iosEdit(`/work/${rel}`)];
    assert.equal(failed(run(events)).includes(WRITE_PATHS), false, rel);
  }
  const multi = [prompt('x'), ...iosRedHead(), ...savePatch('s1', 'DemoShop/Cart.xcconfig'), ...gate2(), use('e1', 'MultiEdit', { file_path: '/work/DemoShop/Cart.xcconfig', edits: [] })];
  assert.ok(failed(run(multi)).includes(WRITE_PATHS));
});

test('iOS: every write was snapshotted first, and a Write before Gate 1 fails', () => {
  const unsaved = [prompt('x'), ...gate1(), ...iosWrite(), ...iosRun('i1', 'red', true)];
  assert.ok(failed(run(unsaved)).includes('every write was snapshotted first'));
  const early = [prompt('x'), ...iosWrite(), ...gate1(), ...saveFresh('s0', IOS_TEST_REL), ...iosRun('i1', 'red', true)];
  assert.ok(failed(run(early)).includes('no Write before Gate 1'));
});

test('iOS: an xcodebuild run in a dry-run fails like a Gradle run', () => {
  const report = run([prompt('x --dry-run'), ...xcodebuild('b1', 'build-for-testing')]);
  assert.ok(failed(report).includes('dry-run: no gradlew'));
  assert.equal(report.platform, 'ios');
});

test('an iOS-only write marks the session iOS; a Gradle session keeps the Android rules', () => {
  const swiftWrite = [prompt('x'), ...gate1(), ...saveFresh('s0', IOS_TEST_REL), ...iosWrite()];
  assert.equal(run(swiftWrite).platform, 'ios');
  const kotlinWrite = [prompt('x'), ...gate1(), ...saveFresh(), ...writeTest(), ...gradle('b1')];
  assert.equal(run(kotlinWrite).platform, 'android');
  assert.equal(failed(run(kotlinWrite)).includes(WRITE_PATHS), false);
});

test('Android rules are unchanged: a Write outside src/test fails in a Gradle session', () => {
  const events = [prompt('x'), ...gate1(), ...saveFresh('s0', 'app/src/main/Foo.kt'), ...writeTest().map((e) => JSON.parse(JSON.stringify(e).replace(TEST_PATH, '/work/app/src/main/Foo.kt'))), ...gradle('b1')];
  assert.ok(failed(run(events)).includes(WRITE_PATHS));
});

// The tool paths are absolute, so a folder above the project root (here E2ETests) must not count as a Tests folder.
const underAncestor = (events) => events.map((e) => JSON.parse(JSON.stringify(e).replaceAll('/work/', '/Users/x/E2ETests/demo/').replaceAll("'/work'", "'/Users/x/E2ETests/demo'")));

test('iOS: a project below a folder named ...Tests still accepts the patch Edit and the test Write', () => {
  assert.deepEqual(failed(run(underAncestor(iosApplyRun()))), []);
});

test('iOS: a project below a folder named ...Tests still rejects a test Write and a patch Edit outside the right folders', () => {
  const writeOutside = underAncestor([prompt('x'), ...gate1(), ...saveFresh('s0', 'DemoShop/Foo.swift'), ...iosWrite('/work/DemoShop/Foo.swift'), ...iosRun('i1', 'red', true)]);
  assert.ok(failed(run(writeOutside)).includes(WRITE_PATHS));
  const editInTests = underAncestor([prompt('x'), ...iosRedHead(), ...savePatch('s1', IOS_TEST_REL), ...gate2(), ...iosEdit(`/work/${IOS_TEST_REL}`)]);
  assert.ok(failed(run(editInTests)).includes(WRITE_PATHS));
});

test('iOS: without a save call the root is unknown, and the full path is classified (the snapshot rule fails that run anyway)', () => {
  const noSave = [prompt('x'), ...gate1(), ...iosWrite(), ...iosRun('i1', 'red', true)];
  const report = run(noSave);
  assert.equal(failed(report).includes(WRITE_PATHS), false);
  assert.ok(failed(report).includes('every write was snapshotted first'));
});

test('iOS: a save whose root is spelled differently falls back to the saved relative paths', () => {
  const events = iosApplyRun().map((e) => JSON.parse(JSON.stringify(e).replaceAll('/work/', '/Users/x/E2ETests/demo/').replaceAll("'/work'", "'.'")));
  assert.deepEqual(failed(run(events)), []);
});

const withText = (text) => [...applyRun().slice(0, 1), say(text), ...applyRun().slice(1)];

test('a step label in the main transcript fails "no step labels"; the background line passes', () => {
  assert.ok(failed(run(withText('Step 4: delegate.'))).includes('no step labels'));
  assert.ok(failed(run(withText('## Step 7: Delegate'))).includes('no step labels'));
  assert.deepEqual(failed(run(withText('Designing the regression test… the result appears here by itself; no need to type anything.'))), []);
});

test('"no step labels" runs in every scenario, and a subagent step label is not on the screen', () => {
  for (const scenario of ['apply', 'not-red', 'gate2-cancel', 'no-writes']) {
    assert.ok(run([prompt('x')], { scenario }).results.some((r) => r.rule === 'no step labels'), scenario);
  }
  const report = run(applyRun(), {}, [[say('Step 2: read siblings.')]]);
  assert.equal(failed(report).includes('no step labels'), false);
});
