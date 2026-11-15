import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkRedaction, findCrashlyticsToolResults, localRecordLeaks, FORBIDDEN, REQUIRED } from './e2e/transcript-checks.js';

const GOOD = `frame CartViewModel.kt:142 user: [REDACTED] ${REQUIRED.slice(2).join(' ')}`;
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
  assert.equal(findCrashlyticsToolResults(events)[0].toolUseId, 'c1');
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

test('every Crashlytics tool_result is checked, not only the first', () => {
  const events = [...build(GOOD), use('c2', 'mcp__fakefirebase__crashlytics_get_issue'), result('c2', [{ type: 'text', text: `${GOOD} user-8812` }])];
  const { ok, problems } = checkRedaction(events);
  assert.equal(ok, false);
  assert.ok(problems.some((p) => p.startsWith('tool_result[1]') && p.includes('user-8812')));
});

test('leaked installationUuid fails', () => {
  assert.equal(checkRedaction(build(`${GOOD} 1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed`)).ok, false);
});

test('missing must-survive value fails', () => {
  assert.equal(checkRedaction(build('CartViewModel.kt:142 [REDACTED]')).ok, false);
});

test('leak in a non-text field or nested block fails', () => {
  const nested = [{ type: 'text', text: GOOD }, { type: 'other', data: { deep: ['a@b.co'] } }];
  assert.equal(checkRedaction(build(GOOD, []).map((e) => (e.type === 'user' && e.message.content[0].tool_use_id === 'c1'
    ? { ...e, message: { content: [{ ...e.message.content[0], content: nested }] } } : e))).ok, false);
  const str = build(GOOD).map((e) => (e.type === 'user' && e.message.content[0].tool_use_id === 'c1'
    ? { ...e, message: { content: [{ ...e.message.content[0], content: `${GOOD} 9f8e7d6c` }] } } : e));
  assert.equal(checkRedaction(str).ok, false);
});

test('local toolUseResult with raw PII does not fail but is reported', () => {
  const events = build(GOOD).map((e) => (e.type === 'user' && e.message.content[0].tool_use_id === 'c1'
    ? { ...e, toolUseResult: [{ type: 'text', text: 'user-8812' }] } : e));
  assert.equal(checkRedaction(events).ok, true);
  assert.equal(localRecordLeaks(events), true);
  assert.equal(localRecordLeaks(build(GOOD)), false);
});

test('forbidden values all come from the fixture', () => {
  const fixture = readFileSync(new URL('./fixtures/redaction/crashlytics-event.yaml.txt', import.meta.url), 'utf8');
  for (const value of [...FORBIDDEN, ...REQUIRED.filter((s) => s !== '[REDACTED]')]) assert.ok(fixture.includes(value), value);
});
