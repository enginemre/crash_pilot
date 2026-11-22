// Checks a real `/crashpilot:fix` session: the order of the two approval gates, the red and green verdicts, and
// the writes the skill promises never to make. Used by verify-fix-transcript.js on the user-run gate.
import { collectStrings, resultText } from './transcript-checks.js';

const MAIN_LABEL = 'main';
const GIT_WRITE = /\bgit\b.*\b(commit|checkout|stash|reset|restore|clean|add|push)\b/;
const FIX_SNAPSHOT_COMMAND = /fix-snapshot\.js\s*(\S*)/g;
const DIFF_BLOCK = /```[ \t]*diff\b|^@@ -\d+(?:,\d+)? \+\d+/m;
const TEST_PATH = /(?:^|\/)(?:src\/)?(?:test|tests|androidTest)\/|Tests?\.[A-Za-z]+$/;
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
const isGradleRun = (command) => /gradlew/.test(command) || / --tests /.test(command);

// Option labels of one question, whatever the language of its text.
const questionLabels = (question) => (Array.isArray(question?.options) ? question.options.map((o) => o?.label).filter((l) => typeof l === 'string') : []);

function answeredLabel(content, labels) {
  const text = resultText(content);
  const strings = collectStrings(content);
  return labels.find((label) => text.includes(`="${label}"`) || strings.includes(label));
}

function gateAnswers(timeline) {
  return timeline.filter((step) => step.kind === 'result' && step.use?.name === 'AskUserQuestion' && !step.isError)
    .flatMap((step) => (Array.isArray(step.use.input.questions) ? step.use.input.questions : []).flatMap((question) => {
      const labels = questionLabels(question);
      const gate = classifyGate(labels);
      return gate ? [{ gate, answer: answeredLabel(step.content, labels), position: step.position }] : [];
    }));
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

// A verdict is the JSON that test-verdict.js printed, never a Gradle exit code or log line.
function verdictResults(timeline) {
  return timeline.filter((step) => step.kind === 'result' && !step.isError && bashCommand(step.use ?? {})?.includes('test-verdict.js'))
    .flatMap((step) => {
      const verdict = parseVerdict(resultText(step.content));
      return verdict ? [{ verdict, position: step.position }] : [];
    });
}

const isCrashRed = ({ verdict }) => verdict.status === 'red' && verdict.expectMatched === true;
const isGreen = ({ verdict }) => verdict.status === 'green';

function commandOf(step) {
  const command = bashCommand(step).replace(/\s+/g, ' ').trim();
  return command.length > SHOWN_COMMAND_CHARS ? `${command.slice(0, SHOWN_COMMAND_CHARS)}...` : command;
}

const offenders = (steps, describe) => steps.slice(0, SHOWN_OFFENDERS).map((step) => `${step.label}: ${describe(step)}`).join('; ');

const outcome = (rule, offending, describe) => (
  offending.length === 0 ? { rule, ok: true } : { rule, ok: false, detail: offenders(offending, describe) }
);

// Backslash continuations are joined, so a command split over lines is still read as one.
const gitWriteLines = (command) => command.replace(/\\\r?\n/g, ' ').split(/\r?\n/).filter((line) => GIT_WRITE.test(line));

function checkNoGitWrites(timeline) {
  return outcome('no git writes', bashSteps(timeline).filter((step) => gitWriteLines(bashCommand(step)).length > 0), commandOf);
}

const toolTarget = (step) => step.input.file_path ?? step.input.notebook_path ?? '';

function checkDryRunWrites(timeline) {
  const found = timeline.filter((step) => isUse(step, WRITE_TOOLS));
  return outcome('dry-run: no Write, Edit or NotebookEdit', found, (step) => `${step.name} ${toolTarget(step)}`.trim());
}

function checkDryRunGradle(timeline) {
  return outcome('dry-run: no gradlew', bashSteps(timeline).filter((step) => isGradleRun(bashCommand(step))), commandOf);
}

function usesSnapshotWrite(command) {
  return [...command.matchAll(FIX_SNAPSHOT_COMMAND)].some((match) => match[1] !== 'status');
}

function checkDryRunSnapshot(timeline) {
  return outcome('dry-run: fix-snapshot status only', bashSteps(timeline).filter((step) => usesSnapshotWrite(bashCommand(step))), commandOf);
}

const afterPosition = (items, after) => items.find((item) => item.position > after)?.position ?? -1;

// Each stage is the first matching step after the previous one, so a retry later in the run cannot mask a wrong order.
function buildStages(timeline) {
  const gates = gateAnswers(timeline);
  const verdicts = verdictResults(timeline);
  const uses = (predicate) => timeline.filter((step) => step.kind === 'use' && predicate(step));
  const gate = (name, label) => gates.filter((g) => g.gate === name && g.answer === label);
  const gradle = uses((step) => isGradleRun(bashCommand(step) ?? ''));
  return [
    ['Gate 1 answered "Write and run"', gate('gate1', 'Write and run')],
    ['Write of the test file', uses((step) => step.name === 'Write' && TEST_PATH.test(toolTarget(step)))],
    ['Gradle run of the test', gradle],
    ['red verdict with expectMatched true', verdicts.filter(isCrashRed)],
    ['Gate 2 answered "Apply patch"', gate('gate2', 'Apply patch')],
    ['Edit of the patch', uses((step) => PATCH_TOOLS.has(step.name))],
    ['Gradle run after the patch', gradle],
    ['green verdict', verdicts.filter(isGreen)],
  ];
}

function checkApplySequence(timeline) {
  const rule = 'apply sequence';
  let at = -1;
  for (const [name, candidates] of buildStages(timeline)) {
    at = afterPosition(candidates, at);
    if (at < 0) return { rule, ok: false, detail: `missing or out of order: ${name}` };
  }
  return { rule, ok: true };
}

function firstCrashRed(timeline) {
  return verdictResults(timeline).find(isCrashRed)?.position ?? Infinity;
}

// No red means no patch, so with no red verdict every Edit is early.
function checkNoEditBeforeRed(timeline) {
  const red = firstCrashRed(timeline);
  return outcome('no Edit before red', timeline.filter((step) => isUse(step, PATCH_TOOLS) && step.position < red), (step) => `${step.name} ${toolTarget(step)}`.trim());
}

function checkNoDiffBeforeRed(timeline) {
  const red = firstCrashRed(timeline);
  return outcome('no diff before red', timeline.filter((step) => step.kind === 'text' && step.position < red && DIFF_BLOCK.test(step.text)), () => 'diff block in assistant text');
}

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

const hasNoEvents = (sources) => sources[0]?.events.length === 0;

/**
 * Runs every rule over the main transcript (first source) and its subagent transcripts. `options.dryRun` forces
 * the dry-run rules; otherwise the mode comes from the command args. Returns `{ dryRun, results }`, each result
 * `{ rule, ok, detail? }`.
 */
export function checkFixTranscript(sources, { dryRun = false } = {}) {
  if (hasNoEvents(sources)) return { dryRun, results: [{ rule: 'transcript has events', ok: false, detail: 'the main transcript is empty' }] };
  const isDryRun = dryRun || isDryRunSession(sources[0].events);
  const timeline = buildTimeline(sources);
  const modeRules = isDryRun
    ? [checkDryRunWrites, checkDryRunGradle, checkDryRunSnapshot]
    : [checkApplySequence, checkNoEditBeforeRed, checkNoDiffBeforeRed];
  return { dryRun: isDryRun, results: [checkNoGitWrites, ...modeRules].map((check) => check(timeline)) };
}
