import { checkFixTranscript } from '../e2e/fix-transcript-checks.js';

// Builders for synthetic Claude Code transcript events, shared by the fix transcript tests.
export const TEST_REL = 'app/src/test/java/com/example/crashpilot/checkout/CartViewModelExpiredCouponTest.kt';
export const MAIN_REL = 'app/src/main/java/com/example/crashpilot/checkout/CartViewModel.kt';
export const TEST_PATH = `/work/${TEST_REL}`;
export const MAIN_PATH = `/work/${MAIN_REL}`;
export const GRADLE = './gradlew :app:testDebugUnitTest --tests com.example.crashpilot.checkout.CartViewModelExpiredCouponTest';
export const VERDICT_CMD = 'node /plugin/scripts/test-verdict.js /work app :app:testDebugUnitTest com.example.crashpilot.checkout.X --after=.crashpilot/marker --expect=IllegalStateException';
export const RESTORE_CMD = 'node /plugin/scripts/fix-snapshot.js restore /work 5f2c9a7d';
const SNAPSHOT_CMD = 'node "/plugin/scripts/fix-snapshot.js"';

let clock = 0;
const stamp = () => new Date(Date.UTC(2026, 10, 22, 10, 0, clock++)).toISOString();

export const assistant = (block) => ({ type: 'assistant', timestamp: stamp(), message: { content: [block] } });
export const use = (id, name, input = {}) => assistant({ type: 'tool_use', id, name, input });
export const say = (text) => assistant({ type: 'text', text });
export const result = (id, content) => ({
  type: 'user', timestamp: stamp(), message: { content: [{ type: 'tool_result', tool_use_id: id, content }] },
});
export const prompt = (args) => ({
  type: 'user', timestamp: stamp(),
  message: { role: 'user', content: `<command-name>/crashpilot:fix</command-name>\n<command-args>${args}</command-args>` },
});

export const toQuestion = (labels, question = 'Translated question text?') => ({ question, options: labels.map((label) => ({ label })) });
export const ask = (id, labels) => use(id, 'AskUserQuestion', { questions: [toQuestion(labels)] });
export const answer = (id, label) => result(id, [{ type: 'text', text: `User has answered your questions: "Translated question text?"="${label}". You can now continue.` }]);
export const askMany = (id, questions) => use(id, 'AskUserQuestion', { questions });
export const answerMany = (id, pairs) => result(id, [{
  type: 'text', text: `User has answered your questions: ${pairs.map(([q, label]) => `"${q}"="${label}"`).join(', ')}. You can now continue.`,
}]);
export const verdict = (status, expectMatched = true) => [{
  type: 'text', text: JSON.stringify({ status, files: 1, tests: 1, failures: 1, errors: 0, skipped: 0, cases: [], expectMatched }, null, 2),
}];

export const gate1 = () => [ask('g1', ['Write and run', 'Cancel']), answer('g1', 'Write and run')];
export const gate2 = () => [ask('g2', ['Apply patch', 'Cancel']), answer('g2', 'Apply patch')];
export const writeTest = () => [use('w1', 'Write', { file_path: TEST_PATH, content: 'class T' })];
export const bash = (id, command, output = '') => [use(id, 'Bash', { command }), result(id, output)];
export const gradle = (id) => bash(id, GRADLE, 'BUILD FAILED');
export const verdictRun = (id, status, expectMatched) => [use(id, 'Bash', { command: VERDICT_CMD }), result(id, verdict(status, expectMatched))];
export const edit = () => [use('e1', 'Edit', { file_path: MAIN_PATH, old_string: 'a', new_string: 'b' })];
export const diffText = () => [say('Patch:\n```diff\n- check(!expired)\n+ if (expired) return false\n```')];
export const restore = (id = 'r1') => bash(id, RESTORE_CMD, '{"restored":[]}');
export const saveFresh = (id = 's0', rel = TEST_REL) => bash(id, `${SNAPSHOT_CMD} save '/work' '5f2c' --fresh '${rel}'`, '{"session":"s","files":[]}');
export const savePatch = (id = 's1', rel = MAIN_REL) => bash(id, `${SNAPSHOT_CMD} save '/work' '5f2c' '${rel}'`, '{"session":"s","files":[]}');
export const mark = (id, rel) => bash(id, `${SNAPSHOT_CMD} mark '/work' '5f2c' '${rel}'`, '{"files":[]}');

// Gate 1, the fresh snapshot, the test Write and its mark, and the red run: the head every apply-style run shares.
export const redHead = (status = 'red', expectMatched = true) => [
  ...gate1(), ...saveFresh(), ...writeTest(), ...mark('m1', TEST_REL), ...gradle('b1'), ...verdictRun('v1', status, expectMatched),
];

export const applyRun = () => [
  prompt('5f2c9a7d3e1b4c6a8f0e2d4b6a8c0e1f'), ...redHead(),
  ...savePatch(), ...diffText(), ...gate2(), ...edit(), ...mark('m2', MAIN_REL), ...gradle('b2'), ...verdictRun('v2', 'green', false),
];

export const notRedRun = (status = 'green', expectMatched = false) => [prompt('5f2c'), ...redHead(status, expectMatched), ...restore()];

export const gate2CancelRun = () => [
  prompt('5f2c'), ...redHead(), ...savePatch(),
  ask('g2', ['Apply patch', 'Cancel']), answer('g2', 'Cancel'),
  ask('g3', ['Revert', 'Keep changes']), answer('g3', 'Revert'), ...restore(),
];

export const noWritesRun = () => [
  prompt('5f2c --dry-run'), ...bash('f1', 'node /plugin/scripts/fix-snapshot.js status /work 5f2c', '{"exists":false}'),
  use('rd', 'Read', { file_path: '/work/.crashpilot/reports/x.md' }), say('Plan only.'),
];

// iOS: the test file is a new Swift file in a Tests folder; the patch is an existing Swift file outside it.
export const IOS_TEST_REL = 'DemoShopTests/CartViewModelExpiredCouponTests.swift';
export const IOS_MAIN_REL = 'DemoShop/CartViewModel.swift';
export const IOS_TEST_PATH = `/work/${IOS_TEST_REL}`;
export const IOS_MAIN_PATH = `/work/${IOS_MAIN_REL}`;
const XCODEBUILD = "xcodebuild -project 'DemoShop.xcodeproj' -scheme 'DemoShop' -destination 'id=00000000-0000-0000-0000-000000000000'";
const XCODE_VERDICT = 'node "/plugin/scripts/xcode-verdict.js"';
export const xcodebuild = (id, action = 'build-for-testing') => bash(id, `${XCODEBUILD} -resultBundlePath '.crashpilot/xcresult/5f2c/run-1.xcresult' ${action}`, '** BUILD SUCCEEDED **');
export const iosWrite = (path = IOS_TEST_PATH) => [use('w1', 'Write', { file_path: path, content: 'import XCTest' })];
export const iosEdit = (path = IOS_MAIN_PATH, id = 'e1') => [use(id, 'Edit', { file_path: path, old_string: 'a', new_string: 'b' })];
export const iosVerdict = (status, reproduces) => [{
  type: 'text', text: JSON.stringify({ status, testId: 'CartViewModelTests/testX', result: 'Failed', crashed: true, reproduces }, null, 2),
}];
export const xcodeVerdictRun = (id, status, reproduces) => [
  use(id, 'Bash', { command: `${XCODE_VERDICT} verdict '/work' '--bundle=.crashpilot/xcresult/5f2c/run-2.xcresult' '--test-id=CartViewModelTests/testX' '--expect=swift-trap'` }),
  result(id, iosVerdict(status, reproduces)),
];
// One iOS run: next-bundle, the build step, build-result, next-bundle, the test step, then the verdict.
export const iosRun = (id, status, reproduces) => [
  ...bash(`${id}n`, `${XCODE_VERDICT} next-bundle '/work' '--issue=5f2c'`, '.crashpilot/xcresult/5f2c/run-1.xcresult'),
  ...xcodebuild(`${id}b`, 'build-for-testing'),
  ...bash(`${id}r`, `${XCODE_VERDICT} build-result '/work' '--bundle=.crashpilot/xcresult/5f2c/run-1.xcresult'`, '{"status":"built"}'),
  ...bash(`${id}m`, `${XCODE_VERDICT} next-bundle '/work' '--issue=5f2c'`, '.crashpilot/xcresult/5f2c/run-2.xcresult'),
  ...xcodebuild(`${id}t`, 'test-without-building'),
  ...xcodeVerdictRun(`${id}v`, status, reproduces),
];
export const iosRedHead = (status = 'red', reproduces = true) => [
  ...gate1(), ...saveFresh('s0', IOS_TEST_REL), ...iosWrite(), ...mark('m1', IOS_TEST_REL), ...iosRun('i1', status, reproduces),
];
export const iosApplyRun = () => [
  prompt('9a8b7c6d5e4f30211203f4e5d6c7b8a9'), ...iosRedHead(),
  ...savePatch('s1', IOS_MAIN_REL), ...gate2(), ...iosEdit(), ...mark('m2', IOS_MAIN_REL), ...iosRun('i2', 'green', false),
];

export const run = (events, options = {}, subagents = []) => checkFixTranscript(
  [{ label: undefined, events }, ...subagents.map((sub, i) => ({ label: `agent-${i}.jsonl`, events: sub }))], options,
);
export const failed = (report) => report.results.filter((r) => !r.ok).map((r) => r.rule);
