// Shared by the automated e2e test and the manual transcript verifiers.
import { redactText, redactValue } from '../../scripts/lib/redact-core.js';

const TOOL_SUFFIX = 'crashlytics_get_issue';
export const REQUIRED = [
  'CartViewModel.kt:142', '[REDACTED]', 'user_tier: gold', '67A3B2C1000000011B2C3D4E5F607182',
  '4.12.0 (4120)', '4.12.0.1',
];
// Every PII value in tests/fixtures/redaction/crashlytics-event.yaml.txt that the docs say is masked.
export const FORBIDDEN = ['user-8812', '9f8e7d6c', 'a@b.co', '1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed'];
// Wording is from Claude Code 2.1.325 and may change; the FORBIDDEN/REQUIRED leak checks are the primary signal.
const SHAPE_ERRORS = [/does not match[^\n]*output shape/i, /using original output/i];

function contentBlocks(event) {
  const content = event?.message?.content;
  return Array.isArray(content) ? content : [];
}

export function collectStrings(value) {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(collectStrings);
  // Keys are scanned too: a value used as an object key would otherwise escape the leak check.
  if (value && typeof value === 'object') return Object.entries(value).flatMap(([k, v]) => [k, ...collectStrings(v)]);
  return [];
}

// Same scope as the PostToolUse hook (`mcp__.*crashlytics_.*`): any tool name holding `crashlytics_`, write tools
// included. The label starts at `crashlytics_` so it does not depend on the server prefix.
const UNKNOWN_TOOL = 'unknown';
function crashlyticsToolName(name) {
  const at = String(name).indexOf('crashlytics_');
  return at < 0 ? undefined : String(name).slice(at);
}

function toolUses(events) {
  return new Map(
    events.filter((e) => e.type === 'assistant').flatMap(contentBlocks)
      .filter((b) => b.type === 'tool_use')
      .map((b) => [b.id, { name: b.name, input: b.input }]),
  );
}

function toolUseNames(events) {
  return new Map([...toolUses(events)].map(([id, use]) => [id, use.name]));
}

function toolResultBlocks(events) {
  return events.filter((e) => e.type === 'user').flatMap(contentBlocks).filter((b) => b.type === 'tool_result');
}

const toResult = (block, tool) => ({
  toolUseId: block.tool_use_id, tool, content: block.content, isError: block.is_error === true,
});

// Model-visible only: message.content tool_result blocks. The top-level toolUseResult is a local record.
export function findCrashlyticsToolResults(events) {
  const names = toolUseNames(events);
  return toolResultBlocks(events)
    .filter((b) => String(names.get(b.tool_use_id)).endsWith(TOOL_SUFFIX))
    .map((b) => toResult(b, crashlyticsToolName(names.get(b.tool_use_id))));
}

// Every tool_result a Crashlytics tool could have produced. One whose tool_use is missing from the transcript
// cannot be ruled out, so it is in scope as tool `unknown` instead of being skipped.
export function findCrashlyticsResults(events) {
  const names = toolUseNames(events);
  return toolResultBlocks(events).flatMap((block) => {
    if (!names.has(block.tool_use_id)) return [toResult(block, UNKNOWN_TOOL)];
    const tool = crashlyticsToolName(names.get(block.tool_use_id));
    return tool ? [toResult(block, tool)] : [];
  });
}

// Claude Code saves a reply that overflows its MCP output cap, raw, to `<session>/tool-results/<name>.txt`, and the
// model can then read that file with any tool. The verifier must be wider than the PreToolUse guard, because
// over-matching only adds a check: any tool_use whose input holds `tool-results` counts, which covers a directory
// Grep, `grep -r`, `cat mcp-*` and `cd <dir>/tool-results && cat ...` as well as a Read of the exact file.
const SPILL_DIR = 'tool-results';
const SPILL_SAVED_NOTICE = /Output has been saved to/;
export const SPILL_DENIAL_PREFIX = 'CrashPilot: this file holds unredacted Crashlytics output';

export function isSpillRead(input) {
  return collectStrings(input).some((text) => text.includes(SPILL_DIR));
}

export function resultText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n');
}

// The guard answers with an error result; a transcript can also show its text without the error flag.
const isHookDenial = ({ isError, content }) => isError || resultText(content).trimStart().startsWith(SPILL_DENIAL_PREFIX);

/**
 * Results of tools that read a spill file, whatever the tool is (Read, Bash, Grep ...). A Crashlytics tool is left
 * out because `findCrashlyticsResults` already holds its result. A denied read stays in the list, flagged, because
 * its result is still scanned: an error result may carry output.
 */
export function findSpillReads(events) {
  const uses = toolUses(events);
  return toolResultBlocks(events).flatMap((block) => {
    const use = uses.get(block.tool_use_id);
    if (!use || crashlyticsToolName(use.name) || !isSpillRead(use.input)) return [];
    const read = toResult(block, String(use.name));
    return [{ ...read, denied: isHookDenial(read) }];
  });
}

// A string the redactor would still change holds PII. Text equality, not the hit count, decides: a `[REDACTED]`
// body line of a `|2-` block scalar is re-masked to the same text and is not a leak.
function countStringHits(content) {
  return collectStrings(content).reduce((sum, text) => {
    const again = redactText(text);
    return sum + (again.text === text ? 0 : again.count);
  }, 0);
}

// Key-driven rules (`user.id`, `auth_token`) fire only on the structure, which the per-string scan cannot see.
function countStructuredHits(content) {
  const again = redactValue(content);
  return JSON.stringify(again.value) === JSON.stringify(content) ? 0 : again.count;
}

/**
 * Re-runs the redactor over every model-visible string and structure of every Crashlytics tool_result and every
 * spill read. Other tools stay out of scope: a redaction diff over git output would flag author emails. `count`
 * is the number of redactor hits and is only meaningful as `>= 1` meaning leaked. Matched values are never
 * returned, so the report is safe to print.
 */
export function findUnredactedPii(events) {
  return [...findCrashlyticsResults(events), ...findSpillReads(events)]
    .map(({ toolUseId, tool, content }) => ({
      toolUseId, tool, count: countStringHits(content) + countStructuredHits(content),
    }))
    .filter((entry) => entry.count > 0);
}

// One raw value per line; CRLF files and padding are tolerated and blank lines carry no value.
export function parseForbidList(text) {
  return text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

// Every tool_result of any tool. The label is the Crashlytics tool name when there is one, else the tool's own name.
function findAllToolResults(events) {
  const names = toolUseNames(events);
  return toolResultBlocks(events).map((block) => {
    const name = names.get(block.tool_use_id);
    return toResult(block, crashlyticsToolName(name) ?? (name === undefined ? UNKNOWN_TOOL : String(name)));
  });
}

// Every tool call the model made: an Agent prompt or a Bash command can carry a raw value as well as a result can.
function findAllToolInputs(events) {
  return [...toolUses(events)].map(([toolUseId, { name, input }]) => ({
    toolUseId, tool: crashlyticsToolName(name) ?? String(name), input,
  }));
}

const ASSISTANT_TEXT_TOOL = 'assistant_text';
const ASSISTANT_THINKING_TOOL = 'assistant_thinking';

/**
 * Independent of the redactor: reports every tool_result of any tool, and every assistant text block, that still
 * holds any of the listed raw values. The list holds only synthetic fixture values, so a tool whose output has
 * nothing to do with Crashlytics (git author emails) does not match. `count` is how many of the listed values were
 * found, never which.
 */
export function findForbiddenValues(events, values) {
  // A blank value would match every string, and a stray `\r` or space would make a real hit pass silently.
  const wanted = values.map((v) => v.trim()).filter(Boolean);
  const countHits = (content) => {
    const strings = collectStrings(content);
    return wanted.filter((v) => strings.some((s) => s.includes(v))).length;
  };
  const inResults = findAllToolResults(events).map(({ toolUseId, tool, content }) => ({ toolUseId, tool, count: countHits(content) }));
  const inInputs = findAllToolInputs(events).map(({ toolUseId, tool, input }) => ({ toolUseId, tool, count: countHits(input) }));
  const inTexts = assistantTexts(events).map((text, i) => ({ toolUseId: `text[${i}]`, tool: ASSISTANT_TEXT_TOOL, count: countHits(text) }));
  const inThinking = assistantThinking(events).map((text, i) => ({ toolUseId: `thinking[${i}]`, tool: ASSISTANT_THINKING_TOOL, count: countHits(text) }));
  return [...inResults, ...inInputs, ...inTexts, ...inThinking].filter((entry) => entry.count > 0);
}

// A fix session has no Crashlytics result: its crash data is the saved report it Reads and the prompt it gives the agent.
const SAVED_REPORT = /(?:^|\/)\.crashpilot\/reports\/[^/]+\.md$/;
const AGENT_TOOLS = new Set(['Agent', 'Task']);

function countReportReads(events) {
  const uses = toolUses(events);
  return toolResultBlocks(events).filter((block) => {
    const use = uses.get(block.tool_use_id);
    return use?.name === 'Read' && SAVED_REPORT.test(String(use.input?.file_path ?? ''));
  }).length;
}

const countAgentPrompts = (events) => [...toolUses(events).values()].filter((use) => AGENT_TOOLS.has(String(use.name))).length;

/**
 * What a verifier run covered: Crashlytics results, spill reads, how many of those spill reads were denied, how
 * many Crashlytics results said they were saved to a file, and the saved-report Reads and Agent prompts that
 * `--forbid` scans. A denial is a spill read, so `spillReads === 0` also means no denial.
 */
export function countChecked(events) {
  const spillReads = findSpillReads(events);
  const crashlytics = findCrashlyticsResults(events);
  return {
    crashlytics: crashlytics.length,
    spillReads: spillReads.length,
    denied: spillReads.filter((read) => read.denied).length,
    saved: crashlytics.filter((result) => SPILL_SAVED_NOTICE.test(resultText(result.content))).length,
    reportReads: countReportReads(events),
    agentPrompts: countAgentPrompts(events),
  };
}

export function localRecordLeaks(events) {
  const strings = events.filter((e) => e.type === 'user')
    .flatMap((e) => collectStrings([e.toolUseResult, e.tool_use_result]));
  return FORBIDDEN.some((s) => strings.some((t) => t.includes(s)));
}

export function finalAssistantText(events) {
  const result = events.findLast((e) => e.type === 'result');
  if (typeof result?.result === 'string') return result.result;
  const last = events.findLast(
    (e) => e.type === 'assistant' && contentBlocks(e).some((b) => b.type === 'text'),
  );
  return contentBlocks(last).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
}

function leakProblems(text, label) {
  return FORBIDDEN.filter((s) => text.includes(s)).map((s) => `${label}: leaked ${s}`);
}

function missingProblems(text, label) {
  return REQUIRED.filter((s) => !text.includes(s)).map((s) => `${label}: missing ${s}`);
}

function assistantTexts(events) {
  return events.filter((e) => e.type === 'assistant').flatMap(contentBlocks)
    .filter((b) => b.type === 'text' && typeof b.text === 'string').map((b) => b.text);
}

// The skills' steps are internal; a line such as "Step 4: delegate." on the screen is a contract break.
const STEP_LABEL = /^\s*(#+\s*)?step \d+\b/i;

/** The lines of one assistant text that start with a step number. */
export const stepLabelLines = (text) => text.split('\n').filter((line) => STEP_LABEL.test(line));

/** Assistant text lines that start with a step number, in transcript order. */
export function findStepLabels(events) {
  return assistantTexts(events).flatMap(stepLabelLines);
}

function assistantThinking(events) {
  return events.filter((e) => e.type === 'assistant').flatMap(contentBlocks)
    .filter((b) => b.type === 'thinking' && typeof b.thinking === 'string').map((b) => b.thinking);
}

// An errored result (for example a retried call) carries no data, so it cannot be required to; it must still not leak.
function toolResultProblems(found) {
  if (found.length === 0) return ['no Crashlytics tool_result found'];
  const problems = [];
  found.forEach((r, i) => {
    const text = collectStrings(r.content).join('\n');
    const label = `tool_result[${i}]`;
    problems.push(...leakProblems(text, label), ...(r.isError ? [] : missingProblems(text, label)));
  });
  if (found.every((r) => r.isError)) problems.push('no successful Crashlytics tool_result found');
  return problems;
}

export function checkRedaction(events) {
  const raw = events.map((e) => JSON.stringify(e)).join('\n');
  const problems = toolResultProblems(findCrashlyticsToolResults(events));
  // Intermediate narration can leak too, so every assistant text is leak-checked; REQUIRED applies to the final answer only.
  assistantTexts(events).forEach((text, i) => problems.push(...leakProblems(text, `assistant text[${i}]`)));
  const final = finalAssistantText(events);
  if (final) problems.push(...leakProblems(final, 'final assistant text'), ...missingProblems(final, 'final assistant text'));
  else problems.push('final assistant text: not found');
  for (const pattern of SHAPE_ERRORS) {
    if (pattern.test(raw)) problems.push(`hook shape error present: ${pattern}`);
  }
  return { ok: problems.length === 0, problems };
}

// `badLines` lets a verifier fail closed: an unparseable line may hold the very result that leaked.
export function parseJsonlReport(text) {
  const events = [];
  let badLines = 0;
  for (const line of text.split('\n').filter(Boolean)) {
    try {
      const event = JSON.parse(line);
      // A bare `null` or number is valid JSON but not a transcript event, and would crash the checks.
      if (event !== null && typeof event === 'object') events.push(event);
      else badLines++;
    } catch {
      badLines++;
    }
  }
  return { events, badLines };
}

export const parseJsonl = (text) => parseJsonlReport(text).events;
