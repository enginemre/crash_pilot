import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkRedaction, findCrashlyticsToolResult } from './e2e/transcript-checks.js';

const GOOD = 'frame CartViewModel.kt:142 user: [REDACTED]';
const use = (id, name) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input: {} }] } });
const result = (id, content) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content }] } });
const final = (text) => ({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
const build = (text, extra = []) => [
  use('t1', 'ToolSearch'), result('t1', [{ type: 'tool_reference', tool_name: 'x' }]),
  use('c1', 'mcp__fakefirebase__crashlytics_get_issue'), result('c1', [{ type: 'text', text }]),
  ...extra, final(GOOD),
];

test('redacted transcript passes and skips ToolSearch results', () => {
  const events = build(GOOD);
  assert.equal(findCrashlyticsToolResult(events).toolUseId, 'c1');
  assert.deepEqual(checkRedaction(events), { ok: true, problems: [] });
});

test('leaked identifier fails', () => {
  const { ok, problems } = checkRedaction(build(`${GOOD} user-8812`));
  assert.equal(ok, false);
  assert.ok(problems.some((p) => p.includes('user-8812')));
});

test('hook shape error fails', () => {
  const err = { type: 'system', message: 'updatedToolOutput does not match tool X output shape; using original output' };
  assert.equal(checkRedaction(build(GOOD, [err])).ok, false);
});

test('missing Crashlytics result fails', () => {
  assert.equal(checkRedaction([final(GOOD)]).ok, false);
});
