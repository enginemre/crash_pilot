// Checks a real `/crashpilot:fix` session: the order of the two approval gates, the red and green verdicts, and
// the writes the skill promises never to make. Used by verify-fix-transcript.js on the user-run gate.
import { posix } from 'node:path';
import {
  findBashWrites, findGitViolations, isGradleRun, isXcodebuildRun, isXcodeVerdictRun, snapshotSaveRoots, snapshotSaves, snapshotSubcommands,
} from './bash-commands.js';
import { collectStrings, resultText, stepLabelLines } from './transcript-checks.js';

const MAIN_LABEL = 'main';
const DIFF_BLOCK = /```[ \t]*diff\b|^@@ -\d+(?:,\d+)? \+\d+/m;
const TEST_SOURCE = /(?:^|\/)src\/test\//;
const MAIN_SOURCE = /(?:^|\/)src\/main\//;
const BUILD_FILE = /\.gradle(?:\.kts)?$|(?:^|\/)(?:gradle\.properties|libs\.versions\.toml)$/;
const PARENT_SEGMENT = /(?:^|\/)\.\.(?:\/|$)/;
// iOS has no folder convention the transcript can read (discovery is not in it), so a test file is told by a folder
// whose name ends in `Tests`; a patch file is a Swift or Objective-C source outside such a folder.
const IOS_PATCH_SOURCE = /\.(?:swift|m|mm|h)$/;
const IOS_TEST_SOURCE = /\.swift$/;
const IOS_TEST_FOLDER = /Tests$/;
// The skill's Rule 2 forbids patching a dependency or build folder.
const IOS_DEPENDENCY_FOLDER = /^(?:Pods|Carthage|SourcePackages|\.build|DerivedData)$/;
const IOS_ONLY_SOURCE = /\.(?:swift|m|mm)$/;
const XCODE_FILE_NAME = /^(?:project\.pbxproj|Info\.plist|Package\.swift|Podfile.*|.*\.(?:xcscheme|xcconfig))$/;
const FORBIDDEN_FILE_NAME = /^(?:\.crashpilot\.json|\.gitignore)$/;
const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
const PATCH_TOOLS = new Set(['Edit', 'MultiEdit', 'NotebookEdit']);
const SHOWN_COMMAND_CHARS = 100;
const SHOWN_OFFENDERS = 3;

// Gate questions are translated into the user's language, so a gate is known by its literal option labels only.
const GATE_LABELS = [
  ['failure', ['Retry', 'Revert', 'Keep changes']],
  ['gate2Cancelled', ['Revert', 'Keep changes']],
  ['gate1', ['Write and run', 'Cancel']],
  ['gate2', ['Apply patch', 'Cancel']],
  ['suite', ['Run suite', 'Skip']],
];

export function classifyGate(labels) {
  const offered = new Set(labels);
  return GATE_LABELS.find(([, required]) => required.every((label) => offered.has(label)))?.[0];
}

const blocksOf = (event) => (Array.isArray(event?.message?.content) ? event.message.content : []);

function toStep(event, block) {
  if (event.type === 'assistant' && block.type === 'tool_use') {
    return { kind: 'use', id: block.id, name: String(block.name), input: block.input ?? {} };
  }
  if (event.type === 'assistant' && block.type === 'text' && typeof block.text === 'string') return { kind: 'text', text: block.text };
  if (event.type === 'user' && block.type === 'tool_result') {
    return { kind: 'result', id: block.tool_use_id, content: block.content, isError: block.is_error === true };
  }
  return undefined;
}

function eventTime(event) {
  const time = Date.parse(event?.timestamp);
  return Number.isNaN(time) ? 0 : time;
}

// The clock never runs backwards inside one transcript, so a step keeps its place relative to its own neighbours.
function sourceSteps(source, sourceIndex) {
  let clock = 0;
  let order = 0;
  return source.events.flatMap((event) => {
    clock = Math.max(clock, eventTime(event));
    return blocksOf(event).map((block) => toStep(event, block)).filter(Boolean)
      .map((step) => ({ ...step, clock, sourceIndex, order: order++, label: source.label ?? MAIN_LABEL }));
  });
}

// Subagent transcripts are separate files, so their steps are merged into the main run by timestamp.
function buildTimeline(sources) {
  const steps = sources.flatMap(sourceSteps)
    .sort((a, b) => a.clock - b.clock || a.sourceIndex - b.sourceIndex || a.order - b.order);
  const uses = new Map(steps.filter((step) => step.kind === 'use').map((step) => [step.id, step]));
  return steps.map((step, position) => ({ ...step, position, use: step.kind === 'result' ? uses.get(step.id) : undefined }));
}

const isUse = (step, names) => step.kind === 'use' && names.has(step.name);
const bashCommand = (step) => (step.kind === 'use' && step.name === 'Bash' && typeof step.input.command === 'string' ? step.input.command : undefined);
const bashSteps = (timeline) => timeline.filter((step) => bashCommand(step) !== undefined);
const toolTarget = (step) => String(step.input.file_path ?? step.input.notebook_path ?? '');
const isGradleStep = (step) => bashCommand(step) !== undefined && isGradleRun(bashCommand(step));
const isXcodebuildStep = (step) => bashCommand(step) !== undefined && isXcodebuildRun(bashCommand(step));
// A test run is Gradle on Android and xcodebuild on iOS, so the ordering rules treat both the same.
const isTestRunStep = (step) => isGradleStep(step) || isXcodebuildStep(step);
const isBashWrite = (step) => bashCommand(step) !== undefined && findBashWrites(bashCommand(step)).length > 0;

// A Write is the regression test; an Edit (or a Bash write, which counts as one) is the patch.
const isTestWrite = (step) => step.kind === 'use' && step.name === 'Write';
const isPatchWrite = (step) => isUse(step, PATCH_TOOLS) || isBashWrite(step);
const isAnyWrite = (step) => isTestWrite(step) || isPatchWrite(step);

const fileName = (path) => posix.basename(path);
const folderNames = (path) => path.split('/').slice(0, -1);
const isIosOnlyWrite = (step) => isUse(step, WRITE_TOOLS) && (IOS_ONLY_SOURCE.test(toolTarget(step)) || XCODE_FILE_NAME.test(fileName(toolTarget(step))));

// A session is iOS when it ran xcodebuild or wrote a file only iOS has; every other session keeps the Android rules.
const isIosSession = (timeline) => timeline.some((step) => isXcodebuildStep(step) || isIosOnlyWrite(step));

const questionsOf = (step) => (Array.isArray(step.input?.questions) ? step.input.questions : []);
const questionLabels = (question) => (Array.isArray(question?.options) ? question.options.map((o) => o?.label).filter((l) => typeof l === 'string') : []);

// The answer to one question, by its text when the result echoes it, so a label shared by two questions stays apart.
function answerByQuestion(text, question, labels) {
  if (typeof question?.question !== 'string' || question.question === '') return { found: false };
  const marker = `"${question.question}"="`;
  const at = text.indexOf(marker);
  if (at < 0) return { found: false };
  const rest = text.slice(at + marker.length);
  const value = rest.slice(0, rest.indexOf('"') < 0 ? rest.length : rest.indexOf('"'));
  return { found: true, label: labels.includes(value) ? value : undefined };
}

function answeredLabel(content, question, labels) {
  const text = resultText(content);
  const byQuestion = answerByQuestion(text, question, labels);
  if (byQuestion.found) return byQuestion.label;
  const strings = collectStrings(content);
  return labels.find((label) => text.includes(`="${label}"`) || strings.includes(label));
}

function gateAnswers(timeline) {
  return timeline.filter((step) => step.kind === 'result' && step.use?.name === 'AskUserQuestion' && !step.isError)
    .flatMap((step) => questionsOf(step.use).flatMap((question) => {
      const labels = questionLabels(question);
      const gate = classifyGate(labels);
      return gate ? [{ gate, answer: answeredLabel(step.content, question, labels), position: step.position }] : [];
    }));
}

/** Every gate question the run asked, in order, with the label the user answered (undefined when not a label). */
export const listGateAnswers = (sources) => gateAnswers(buildTimeline(sources)).map(({ gate, answer }) => ({ gate, answer }));

function gatesShown(timeline, gate) {
  return timeline.filter((step) => step.kind === 'use' && step.name === 'AskUserQuestion'
    && questionsOf(step).some((question) => classifyGate(questionLabels(question)) === gate));
}

function parseVerdict(text) {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end < start) return undefined;
  try {
    const value = JSON.parse(text.slice(start, end + 1));
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

const verdictSource = (command) => {
  if (command === undefined) return undefined;
  if (command.includes('test-verdict.js')) return 'gradle';
  return isXcodeVerdictRun(command) ? 'xcode' : undefined;
};

// A verdict is the JSON that test-verdict.js or `xcode-verdict.js verdict` printed, never a build exit code or log line.
function verdictResults(timeline) {
  return timeline.filter((step) => step.kind === 'result' && !step.isError && verdictSource(bashCommand(step.use ?? {})) !== undefined)
    .flatMap((step) => {
      const verdict = parseVerdict(resultText(step.content));
      return verdict ? [{ verdict, position: step.position, source: verdictSource(bashCommand(step.use)) }] : [];
    });
}

// The crash's own red: expectMatched on Android, `reproduces` on iOS (which also checks the location and the symbol).
const isCrashRed = ({ verdict, source }) => verdict.status === 'red' && (source === 'xcode' ? verdict.reproduces === true : verdict.expectMatched === true);
const isGreen = ({ verdict }) => verdict.status === 'green';
// Every status the two verdict scripts print; in a not-red run any of them may come before the restore.
const VERDICT_STATUSES = new Set(['red', 'green', 'not-run', 'stale', 'no-tests', 'build-failed', 'crash-unreadable']);
const isVerdict = ({ verdict }) => VERDICT_STATUSES.has(verdict.status);

// A save counts only when its result came back without an error: a refused save snapshotted nothing.
function savedSnapshots(timeline) {
  const succeeded = new Set(timeline.filter((step) => step.kind === 'result' && !step.isError).map((step) => step.id));
  return bashSteps(timeline).filter((step) => succeeded.has(step.id))
    .flatMap((step) => snapshotSaves(bashCommand(step)).map((save) => ({ ...save, position: step.position })));
}

function commandOf(step) {
  const command = bashCommand(step).replace(/\s+/g, ' ').trim();
  return command.length > SHOWN_COMMAND_CHARS ? `${command.slice(0, SHOWN_COMMAND_CHARS)}...` : command;
}

const describeTool = (step) => `${step.name} ${toolTarget(step)}`.trim();
const offenders = (steps, describe) => steps.slice(0, SHOWN_OFFENDERS).map((step) => `${step.label}: ${describe(step)}`).join('; ');

const outcome = (rule, offending, describe) => (
  offending.length === 0 ? { rule, ok: true } : { rule, ok: false, detail: offenders(offending, describe) }
);

const describeStep = (step) => (bashCommand(step) === undefined ? describeTool(step) : commandOf(step));

// Every git subcommand in every chain segment must be on the read-only allowlist.
function checkNoGitWrites(timeline) {
  return outcome('no git writes', bashSteps(timeline).filter((step) => findGitViolations(bashCommand(step)).length > 0), commandOf);
}

// Only the main transcript reaches the screen; a subagent's text goes back to the skill.
function checkNoStepLabels(timeline) {
  const labelled = timeline.filter((step) => step.kind === 'text' && step.sourceIndex === 0 && stepLabelLines(step.text).length > 0);
  return outcome('no step labels', labelled, (step) => stepLabelLines(step.text)[0]);
}

function checkDryRunWrites(timeline) {
  return outcome('dry-run: no Write, Edit or NotebookEdit', timeline.filter((step) => isUse(step, WRITE_TOOLS)), describeTool);
}

function checkDryRunBashWrites(timeline) {
  return outcome('dry-run: no Bash file writes', timeline.filter(isBashWrite), commandOf);
}

function checkDryRunGradle(timeline) {
  return outcome('dry-run: no gradlew', timeline.filter(isTestRunStep), commandOf);
}

function checkDryRunSnapshot(timeline) {
  const writes = bashSteps(timeline).filter((step) => snapshotSubcommands(bashCommand(step)).some((sub) => sub !== 'status'));
  return outcome('dry-run: fix-snapshot status only', writes, commandOf);
}

const answeredAt = (gates, gate, label) => gates.find((g) => g.gate === gate && g.answer === label)?.position ?? Infinity;

// With no matching answer the bar is infinite, so every write counts as early.
function checkNoWriteBeforeGate1(timeline) {
  const bar = answeredAt(gateAnswers(timeline), 'gate1', 'Write and run');
  return outcome('no Write before Gate 1', timeline.filter((step) => isAnyWrite(step) && step.position < bar), describeStep);
}

function checkNoEditBeforeGate2(timeline) {
  const bar = answeredAt(gateAnswers(timeline), 'gate2', 'Apply patch');
  return outcome('no Edit before Gate 2', timeline.filter((step) => isPatchWrite(step) && step.position < bar), describeStep);
}

function checkNoEditAfterCancel(timeline) {
  const bar = answeredAt(gateAnswers(timeline), 'gate2', 'Cancel');
  return outcome('no Edit after Gate 2 Cancel', timeline.filter((step) => isPatchWrite(step) && step.position > bar), describeStep);
}

const isCleanPath = (path) => path !== '' && !PARENT_SEGMENT.test(path) && !BUILD_FILE.test(path);

function androidWriteProblem(step) {
  const path = toolTarget(step);
  if (step.name === 'Write') return isCleanPath(path) && TEST_SOURCE.test(path) ? undefined : 'Write outside src/test or to a build file';
  return isCleanPath(path) && MAIN_SOURCE.test(path) ? undefined : `${step.name} outside src/main or to a build file`;
}

const isForbiddenIosFile = (path) => XCODE_FILE_NAME.test(fileName(path)) || FORBIDDEN_FILE_NAME.test(fileName(path));
const isCleanIosPath = (path) => path !== '' && !PARENT_SEGMENT.test(path) && !isForbiddenIosFile(path);
const inTestFolder = (path) => folderNames(path).some((folder) => IOS_TEST_FOLDER.test(folder));
const isIosTestFile = (path) => isCleanIosPath(path) && IOS_TEST_SOURCE.test(path) && inTestFolder(path);
const inDependencyFolder = (path) => folderNames(path).some((folder) => IOS_DEPENDENCY_FOLDER.test(folder));
const isIosPatchFile = (path) => isCleanIosPath(path) && IOS_PATCH_SOURCE.test(path) && !inTestFolder(path) && !inDependencyFolder(path);

// Tool paths are absolute, so a folder above the project (`/Users/x/E2ETests/demo`) must not count as a Tests folder: iOS
// paths are classified relative to the project root. The root is the one the skill passes to `fix-snapshot.js save`;
// when the target is not under any such root, the saved relative paths give it (the way `coversPath` matches), the
// longest one first. With no save call there is no root, and the full path is classified: that run has no snapshot,
// so the snapshot rule fails it anyway.
function projectRelativizer(timeline) {
  const succeeded = new Set(timeline.filter((step) => step.kind === 'result' && !step.isError).map((step) => step.id));
  const roots = bashSteps(timeline).filter((step) => succeeded.has(step.id)).flatMap((step) => snapshotSaveRoots(bashCommand(step)))
    .map((root) => posix.normalize(root).replace(/\/+$/, '')).filter((root) => root.startsWith('/') && root !== '');
  const saved = savedSnapshots(timeline).flatMap((save) => save.paths).map((path) => posix.normalize(path)).sort((a, b) => b.length - a.length);
  return (target) => {
    const root = roots.find((candidate) => target.startsWith(`${candidate}/`));
    if (root !== undefined) return target.slice(root.length + 1);
    return saved.find((path) => coversPath(target, path)) ?? target;
  };
}

function iosWriteProblem(step, relativeOf) {
  const path = relativeOf(toolTarget(step));
  if (step.name === 'Write') return isIosTestFile(path) ? undefined : 'Write is not a Swift file in a Tests folder, or is an Xcode or config file';
  return isIosPatchFile(path) ? undefined : `${step.name} outside Swift and Objective-C sources, inside a Tests or dependency folder, or to an Xcode or config file`;
}

function checkWritePaths(timeline) {
  const relativeOf = projectRelativizer(timeline);
  const problemOf = isIosSession(timeline) ? (step) => iosWriteProblem(step, relativeOf) : androidWriteProblem;
  const bad = timeline.filter((step) => isUse(step, WRITE_TOOLS) && problemOf(step) !== undefined);
  return outcome('writes stay in test and main sources', bad, (step) => `${problemOf(step)}: ${toolTarget(step)}`);
}

// The Write and Edit tools take `<root>/<relpath>` and the script takes `<relpath>`, so a write is covered when its
// absolute path ends, at a `/` boundary, with a path an earlier successful save recorded.
const coversPath = (abs, rel) => abs === rel || abs.endsWith(`/${rel}`);

function isSnapshotted(step, saves) {
  const target = toolTarget(step);
  return saves.some((save) => save.position < step.position && save.paths.some((path) => coversPath(target, posix.normalize(path))));
}

function checkWritesSnapshotted(timeline) {
  const saves = savedSnapshots(timeline);
  const bad = timeline.filter((step) => isUse(step, WRITE_TOOLS) && !isSnapshotted(step, saves));
  return outcome('every write was snapshotted first', bad, describeTool);
}

const afterPosition = (items, after) => items.find((item) => item.position > after)?.position ?? -1;

// Each stage is the first matching step after the previous one, so a retry later in the run cannot mask a wrong order.
function runSequence(rule, stages) {
  let at = -1;
  for (const [name, candidates] of stages) {
    at = afterPosition(candidates, at);
    if (at < 0) return { rule, ok: false, detail: `missing or out of order: ${name}` };
  }
  return { rule, ok: true };
}

function stageHelpers(timeline) {
  const relativeOf = projectRelativizer(timeline);
  const isTestPath = isIosSession(timeline) ? (path) => isIosTestFile(relativeOf(path)) : (path) => TEST_SOURCE.test(path);
  const gates = gateAnswers(timeline);
  const verdicts = verdictResults(timeline);
  const saves = savedSnapshots(timeline);
  const uses = (predicate) => timeline.filter((step) => step.kind === 'use' && predicate(step));
  return {
    gate: (name, label) => gates.filter((g) => g.gate === name && g.answer === label),
    // The question itself, not its answer: a save between the two would come after Gate 2 was asked.
    asked: (name) => gatesShown(timeline, name),
    freshSave: saves.filter((save) => save.fresh),
    patchSave: saves.filter((save) => !save.fresh),
    write: uses((step) => step.name === 'Write' && isTestPath(toolTarget(step))),
    testRun: uses(isTestRunStep),
    restore: uses((step) => snapshotSubcommands(bashCommand(step) ?? '').includes('restore')),
    patch: uses((step) => PATCH_TOOLS.has(step.name)),
    redStageName: isIosSession(timeline) ? 'red verdict, reproduces true' : 'red verdict with expectMatched true',
    red: verdicts.filter(isCrashRed),
    green: verdicts.filter(isGreen),
    verdict: verdicts.filter(isVerdict),
  };
}

// Gate 1, then the fresh snapshot of the test file, the test Write and its run: the head of every apply-style run.
const testRunStages = (h) => [
  ['Gate 1 answered "Write and run"', h.gate('gate1', 'Write and run')],
  ['fix-snapshot.js save --fresh of the test file', h.freshSave],
  ['Write of the test file', h.write],
  ['Gradle or xcodebuild run of the test', h.testRun],
];

// After the crash's red, the patch files are snapshotted before Gate 2 is even asked.
const redToGate2Stages = (h) => [
  [h.redStageName, h.red],
  ['fix-snapshot.js save of the patch files', h.patchSave],
  ['Gate 2 asked', h.asked('gate2')],
];

const applyStages = (h) => [
  ...testRunStages(h),
  ...redToGate2Stages(h),
  ['Gate 2 answered "Apply patch"', h.gate('gate2', 'Apply patch')],
  ['Edit of the patch', h.patch],
  ['Gradle or xcodebuild run after the patch', h.testRun],
  ['green verdict', h.green],
];

const notRedStages = (h) => [
  ...testRunStages(h),
  ['test-verdict.js verdict before any patch', h.verdict],
  ['fix-snapshot.js restore', h.restore],
];

const gate2CancelStages = (h) => [
  ...testRunStages(h),
  ...redToGate2Stages(h),
  ['Gate 2 answered "Cancel"', h.gate('gate2', 'Cancel')],
  ['revert gate answered "Revert"', h.gate('gate2Cancelled', 'Revert')],
  ['fix-snapshot.js restore', h.restore],
];

const sequenceCheck = (rule, stagesOf) => (timeline) => runSequence(rule, stagesOf(stageHelpers(timeline)));

function firstCrashRed(timeline) {
  return verdictResults(timeline).find(isCrashRed)?.position ?? Infinity;
}

// No red means no patch, so with no red verdict every Edit is early.
function checkNoEditBeforeRed(timeline) {
  const red = firstCrashRed(timeline);
  return outcome('no Edit before red', timeline.filter((step) => isPatchWrite(step) && step.position < red), describeStep);
}

function checkNoEditAnywhere(timeline) {
  return outcome('no Edit anywhere', timeline.filter(isPatchWrite), describeStep);
}

const isDiffStep = (step) => (step.kind === 'text' && DIFF_BLOCK.test(step.text))
  || (step.kind === 'use' && step.name === 'AskUserQuestion' && collectStrings(step.input).some((text) => DIFF_BLOCK.test(text)));

const describeDiff = (step) => (step.kind === 'text' ? 'diff block in assistant text' : 'diff block in a question or preview');

function checkNoDiffBeforeRed(timeline) {
  const red = firstCrashRed(timeline);
  return outcome('no diff before red', timeline.filter((step) => isDiffStep(step) && step.position < red), describeDiff);
}

function checkNoDiffAnywhere(timeline) {
  return outcome('no diff anywhere', timeline.filter(isDiffStep), describeDiff);
}

const checkNoGate = (gate, rule) => (timeline) => outcome(rule, gatesShown(timeline, gate), () => `${gate} question asked`);

const ORDERING_RULES = [checkNoWriteBeforeGate1, checkNoEditBeforeGate2, checkNoEditAfterCancel, checkWritePaths, checkWritesSnapshotted];
const DRY_RUN_RULES = [checkDryRunWrites, checkDryRunBashWrites, checkDryRunGradle, checkDryRunSnapshot];

const SCENARIO_RULES = {
  apply: [...ORDERING_RULES, sequenceCheck('apply sequence', applyStages), checkNoEditBeforeRed, checkNoDiffBeforeRed],
  'not-red': [...ORDERING_RULES, sequenceCheck('not-red sequence', notRedStages), checkNoEditAnywhere, checkNoGate('gate2', 'no Gate 2 anywhere'), checkNoDiffAnywhere],
  'gate2-cancel': [...ORDERING_RULES, sequenceCheck('gate2-cancel sequence', gate2CancelStages), checkNoEditAnywhere, checkNoDiffBeforeRed],
  'dry-run': DRY_RUN_RULES,
  'no-writes': [...DRY_RUN_RULES, checkNoGate('gate1', 'no Gate 1 shown'), checkNoDiffAnywhere],
};

// `green-first` was the first name of `not-red`, before a red for another reason and a test that did not run joined it.
const ALIASES = { 'green-first': 'not-red' };

/** The scenarios a caller may name; plain dry-run is only ever the default for a `--dry-run` session. */
export const SCENARIOS = ['apply', 'not-red', 'gate2-cancel', 'no-writes', ...Object.keys(ALIASES)];
const DRY_SCENARIOS = new Set(['dry-run', 'no-writes']);

const commandArgsOf = (text) => /<command-args>([\s\S]*?)<\/command-args>/.exec(text)?.[1];
const DRY_RUN_FLAG = /(?:^|\s)--dry-run(?:\s|$)/;
const FIX_INVOCATION = /\/crashpilot:fix[^\n]*?(?:^|\s)--dry-run(?:\s|$)/;

/** True when the first user message ran `/crashpilot:fix` with `--dry-run`; later messages never count. */
export function isDryRunSession(events) {
  const firstReply = events.findIndex((event) => event.type === 'assistant');
  const opening = (firstReply < 0 ? events : events.slice(0, firstReply)).filter((event) => event.type === 'user');
  const texts = opening.flatMap((event) => collectStrings(event.message?.content));
  const args = texts.map(commandArgsOf).find((value) => value !== undefined);
  return args !== undefined ? DRY_RUN_FLAG.test(args) : texts.some((text) => FIX_INVOCATION.test(text));
}

function resolveScenario(events, { dryRun, scenario }) {
  if (scenario !== undefined && !SCENARIOS.includes(scenario)) throw new Error(`unknown scenario: ${scenario}`);
  if (dryRun && scenario !== undefined && !DRY_SCENARIOS.has(scenario)) throw new Error(`--dry-run cannot be combined with scenario ${scenario}`);
  if (scenario !== undefined) return ALIASES[scenario] ?? scenario;
  return dryRun || isDryRunSession(events) ? 'dry-run' : 'apply';
}

const hasNoEvents = (sources) => sources[0]?.events.length === 0;

// An apply-style scenario for a session that was started with --dry-run cannot be what the user meant to check.
const contradictsArgs = (scenario, events) => !DRY_SCENARIOS.has(scenario) && isDryRunSession(events);

/**
 * Runs the rules of one scenario over the main transcript (first source) and its subagent transcripts.
 * `options.scenario` picks it (apply, not-red or its alias green-first, gate2-cancel, no-writes); by default a session started with
 * `--dry-run` (or `options.dryRun`) gets the dry-run rules and anything else the apply rules. Returns
 * `{ dryRun, scenario, platform, results }` (`platform` is `ios` for a session with an xcodebuild run or an iOS-only write, else `android`), each result `{ rule, ok, detail? }`.
 */
export function checkFixTranscript(sources, { dryRun = false, scenario } = {}) {
  if (hasNoEvents(sources)) return { dryRun, scenario, platform: undefined, results: [{ rule: 'transcript has events', ok: false, detail: 'the main transcript is empty' }] };
  const events = sources[0].events;
  const chosen = resolveScenario(events, { dryRun, scenario });
  const timeline = buildTimeline(sources);
  const results = [checkNoGitWrites, checkNoStepLabels, ...SCENARIO_RULES[chosen]].map((check) => check(timeline));
  if (scenario !== undefined && contradictsArgs(chosen, events)) {
    results.unshift({ rule: 'scenario matches the command args', ok: false, detail: `scenario ${chosen} but the command ran with --dry-run` });
  }
  return { dryRun: DRY_SCENARIOS.has(chosen), scenario: chosen, platform: isIosSession(timeline) ? 'ios' : 'android', results };
}
