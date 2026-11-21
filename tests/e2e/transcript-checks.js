// Shared by the automated e2e test and the manual transcript verifiers.
import { redactText } from '../../scripts/lib/redact-core.js';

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

// Every read tool whose output carries event-level data; the MCP prefix before the short name varies by server.
const READ_TOOL = /(?:^|__)(crashlytics_(?:get_issue|list_events|batch_get_events|get_report|list_notes))$/;
const shortToolName = (name) => READ_TOOL.exec(String(name))?.[1];

function matchingToolUses(events, isWanted) {
  return new Map(
    events.filter((e) => e.type === 'assistant').flatMap(contentBlocks)
      .filter((b) => b.type === 'tool_use' && isWanted(b.name))
      .map((b) => [b.id, shortToolName(b.name) ?? String(b.name)]),
  );
}

function toolResultsFor(events, tools) {
  return events.filter((e) => e.type === 'user').flatMap(contentBlocks)
    .filter((b) => b.type === 'tool_result' && tools.has(b.tool_use_id))
    .map((b) => ({ toolUseId: b.tool_use_id, tool: tools.get(b.tool_use_id), content: b.content, isError: b.is_error === true }));
}

// Model-visible only: message.content tool_result blocks. The top-level toolUseResult is a local record.
export function findCrashlyticsToolResults(events) {
  return toolResultsFor(events, matchingToolUses(events, (name) => String(name).endsWith(TOOL_SUFFIX)));
}

// Results of every Crashlytics read tool, for checks that need no must-survive values.
export function findCrashlyticsReadResults(events) {
  return toolResultsFor(events, matchingToolUses(events, (name) => shortToolName(name) !== undefined));
}

// A string the redactor would still change holds PII. Text equality, not the hit count, decides: a `[REDACTED]`
// body line of a `|2-` block scalar is re-masked to the same text and is not a leak.
function countRemainingHits(text) {
  const again = redactText(text);
  return again.text === text ? 0 : again.count;
}

/**
 * Re-runs the redactor over every model-visible string of every Crashlytics read tool_result. A result with a
 * non-zero count leaked. Matched values are never returned, so the report is safe to print.
 */
export function findUnredactedPii(events) {
  return findCrashlyticsReadResults(events)
    .map(({ toolUseId, tool, content }) => ({
      toolUseId, tool, count: collectStrings(content).reduce((sum, text) => sum + countRemainingHits(text), 0),
    }))
    .filter((entry) => entry.count > 0);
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

export function parseJsonl(text) {
  return text.split('\n').filter(Boolean).flatMap((line) => {
    try { return [JSON.parse(line)]; } catch { return []; }
  });
}
