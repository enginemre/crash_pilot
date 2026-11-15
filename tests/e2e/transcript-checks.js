// Shared by the automated e2e test and the manual transcript verifier.
const TOOL_SUFFIX = 'crashlytics_get_issue';
const REQUIRED = ['CartViewModel.kt:142', '[REDACTED]'];
const FORBIDDEN = ['user-8812', '9f8e7d6c', 'a@b.co'];
const SHAPE_ERRORS = [/does not match[^\n]*output shape/i, /using original output/i];

function contentBlocks(event) {
  const content = event?.message?.content;
  return Array.isArray(content) ? content : [];
}

export function blockText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return JSON.stringify(content ?? '');
  return content.map((block) => block?.text ?? '').join('\n');
}

export function findCrashlyticsToolResult(events) {
  const ids = new Set(
    events.filter((e) => e.type === 'assistant').flatMap(contentBlocks)
      .filter((b) => b.type === 'tool_use' && String(b.name).endsWith(TOOL_SUFFIX))
      .map((b) => b.id),
  );
  const match = events.filter((e) => e.type === 'user').flatMap(contentBlocks)
    .find((b) => b.type === 'tool_result' && ids.has(b.tool_use_id));
  return match ? { toolUseId: match.tool_use_id, content: match.content } : null;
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
  const found = findCrashlyticsToolResult(events);
  const raw = events.map((e) => JSON.stringify(e)).join('\n');
  const problems = [];
  if (!found) problems.push('no Crashlytics tool_result found');
  else problems.push(...textProblems(blockText(found.content), 'tool_result'));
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
