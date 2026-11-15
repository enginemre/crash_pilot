// Shared by the automated e2e test and the manual transcript verifier.
const TOOL_SUFFIX = 'crashlytics_get_issue';
export const REQUIRED = [
  'CartViewModel.kt:142', '[REDACTED]', 'user_tier: gold', '67A3B2C1000000011B2C3D4E5F607182',
  '4.12.0 (4120)', '4.12.0.1',
];
// Every PII value in tests/fixtures/redaction/crashlytics-event.yaml.txt that the docs say is masked.
export const FORBIDDEN = ['user-8812', '9f8e7d6c', 'a@b.co', '1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed'];
const SHAPE_ERRORS = [/does not match[^\n]*output shape/i, /using original output/i];

function contentBlocks(event) {
  const content = event?.message?.content;
  return Array.isArray(content) ? content : [];
}

export function collectStrings(value) {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(collectStrings);
  if (value && typeof value === 'object') return Object.values(value).flatMap(collectStrings);
  return [];
}

// Model-visible only: message.content tool_result blocks. The top-level toolUseResult is a local record.
export function findCrashlyticsToolResults(events) {
  const ids = new Set(
    events.filter((e) => e.type === 'assistant').flatMap(contentBlocks)
      .filter((b) => b.type === 'tool_use' && String(b.name).endsWith(TOOL_SUFFIX))
      .map((b) => b.id),
  );
  return events.filter((e) => e.type === 'user').flatMap(contentBlocks)
    .filter((b) => b.type === 'tool_result' && ids.has(b.tool_use_id))
    .map((b) => ({ toolUseId: b.tool_use_id, content: b.content }));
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

function textProblems(text, label) {
  const missing = REQUIRED.filter((s) => !text.includes(s)).map((s) => `${label}: missing ${s}`);
  const leaked = FORBIDDEN.filter((s) => text.includes(s)).map((s) => `${label}: leaked ${s}`);
  return [...missing, ...leaked];
}

export function checkRedaction(events) {
  const found = findCrashlyticsToolResults(events);
  const raw = events.map((e) => JSON.stringify(e)).join('\n');
  const problems = [];
  if (found.length === 0) problems.push('no Crashlytics tool_result found');
  found.forEach((r, i) => {
    problems.push(...textProblems(collectStrings(r.content).join('\n'), `tool_result[${i}]`));
  });
  const final = finalAssistantText(events);
  if (final) problems.push(...textProblems(final, 'final assistant text'));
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
