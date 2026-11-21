import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { redactText } from '../scripts/lib/redact-core.js';
import {
  checkRedaction, findCrashlyticsToolResults, findUnredactedPii, localRecordLeaks, FORBIDDEN, REQUIRED,
} from './e2e/transcript-checks.js';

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

const withResult = (events, id, patch) => events.map((e) => (e.type === 'user' && e.message.content[0].tool_use_id === id
  ? { ...e, message: { content: [{ ...e.message.content[0], ...patch }] } } : e));
const CALL = 'mcp__fakefirebase__crashlytics_get_issue';

test('an errored Crashlytics result from a retried call does not false-fail REQUIRED', () => {
  const retried = [use('c0', CALL), result('c0', 'Error: transient failure'), ...build(GOOD)];
  const events = withResult(retried, 'c0', { is_error: true });
  assert.deepEqual(checkRedaction(events), { ok: true, problems: [] });
});

test('an errored Crashlytics result is still scanned for FORBIDDEN values', () => {
  const events = withResult([use('c0', CALL), result('c0', 'x'), ...build(GOOD)], 'c0', { is_error: true, content: 'failed for user-8812' });
  const { ok, problems } = checkRedaction(events);
  assert.equal(ok, false);
  assert.ok(problems.some((p) => p.startsWith('tool_result[0]') && p.includes('user-8812')));
});

test('only errored Crashlytics results means no usable result and fails', () => {
  const events = withResult([use('c0', CALL), result('c0', 'x'), final(GOOD)], 'c0', { is_error: true });
  assert.ok(checkRedaction(events).problems.includes('no successful Crashlytics tool_result found'));
});

test('a FORBIDDEN value used as an object key fails', () => {
  const keyed = [{ type: 'text', text: GOOD }, { type: 'other', data: { 'user-8812': 1 } }];
  const events = withResult(build(GOOD), 'c1', { content: keyed });
  const { ok, problems } = checkRedaction(events);
  assert.equal(ok, false);
  assert.ok(problems.some((p) => p.includes('user-8812')));
});

test('leaked intermediate assistant text fails even when a result event carries a clean answer', () => {
  const events = [...build(GOOD).slice(0, -1), final('I saw user-8812 earlier'), { type: 'result', result: GOOD }];
  const { ok, problems } = checkRedaction(events);
  assert.equal(ok, false);
  assert.ok(problems.some((p) => p.startsWith('assistant text[') && p.includes('user-8812')));
});

test('leaked final text with a clean tool_result fails', () => {
  const events = [...build(GOOD).slice(0, -1), final(`${GOOD} user-8812`)];
  const { ok, problems } = checkRedaction(events);
  assert.equal(ok, false);
  assert.ok(problems.includes('final assistant text: leaked user-8812'));
});

test('missing final text fails', () => {
  const { ok, problems } = checkRedaction(build(GOOD).slice(0, -1));
  assert.equal(ok, false);
  assert.deepEqual(problems, ['final assistant text: not found']);
});

const fixture = (name) => readFileSync(new URL(`./fixtures/rca/${name}`, import.meta.url), 'utf8');
const EVENTS_CALL = 'mcp__fakefirebase__crashlytics_list_events';
const RAW_EMAIL = 'jane.example@example.com';
const eventsTranscript = (text, extra = {}) => [
  use('e1', EVENTS_CALL), { ...result('e1', [{ type: 'text', text }]), ...extra },
];

test('findUnredactedPii is empty for a redacted list_events result', () => {
  assert.deepEqual(findUnredactedPii(eventsTranscript(redactText(fixture('events.yaml.txt')).text)), []);
});

test('findUnredactedPii reports a raw email in a list_events result without returning the value', () => {
  const leaks = findUnredactedPii(eventsTranscript(`breadcrumb { email: ${RAW_EMAIL} }`));
  assert.equal(leaks.length, 1);
  assert.deepEqual(Object.keys(leaks[0]).sort(), ['count', 'tool', 'toolUseId']);
  assert.equal(leaks[0].toolUseId, 'e1');
  assert.equal(leaks[0].tool, 'crashlytics_list_events');
  assert.ok(leaks[0].count >= 1);
  assert.ok(!JSON.stringify(leaks).includes(RAW_EMAIL));
});

test('findUnredactedPii reports the raw fixtures, which carry synthetic PII on purpose', () => {
  for (const name of ['events.yaml.txt', 'events-obfuscated.yaml.txt']) {
    assert.ok(findUnredactedPii(eventsTranscript(fixture(name)))[0].count >= 1, name);
  }
});

test('findUnredactedPii ignores the top-level toolUseResult (Ruling 26)', () => {
  const clean = redactText(fixture('events.yaml.txt')).text;
  const events = eventsTranscript(clean, { toolUseResult: [{ type: 'text', text: `email: ${RAW_EMAIL}` }] });
  assert.deepEqual(findUnredactedPii(events), []);
});

test('findUnredactedPii checks every Crashlytics read tool and skips other tools', () => {
  const raw = `email: ${RAW_EMAIL}`;
  for (const tool of ['crashlytics_get_issue', 'crashlytics_batch_get_events', 'crashlytics_get_report']) {
    const events = [use('x', `mcp__firebase__${tool}`), result('x', [{ type: 'text', text: raw }])];
    assert.equal(findUnredactedPii(events)[0].tool, tool);
  }
  assert.deepEqual(findUnredactedPii([use('o', 'Bash'), result('o', [{ type: 'text', text: raw }])]), []);
});

test('findUnredactedPii scans errored results, nested blocks and object keys', () => {
  const nested = [{ type: 'other', data: { deep: [RAW_EMAIL] } }, { type: 'other', data: { [RAW_EMAIL]: 1 } }];
  const events = [use('n', EVENTS_CALL), result('n', nested)];
  assert.ok(findUnredactedPii(events)[0].count >= 1);
  const errored = [use('r', EVENTS_CALL), { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'r', is_error: true, content: RAW_EMAIL }] } }];
  assert.ok(findUnredactedPii(errored)[0].count >= 1);
});

test('findUnredactedPii does not count a [REDACTED] block-scalar body that a second pass re-masks to itself', () => {
  const masked = redactText(fixture('events.yaml.txt'));
  assert.equal(redactText(masked.text).text, masked.text);
  assert.deepEqual(findUnredactedPii(eventsTranscript(masked.text)), []);
});

test('redacted fixtures keep their evidence and stay stable under a second redaction pass', () => {
  for (const name of ['issue.yaml.txt', 'events.yaml.txt', 'events-obfuscated.yaml.txt']) {
    const once = redactText(fixture(name)).text;
    assert.deepEqual(findUnredactedPii(eventsTranscript(once)), [], name);
    for (const evidence of ['CartViewModel.kt', '4.12.0 (4120)', '2025-10-30T06:56:43.147Z', '5f2c9a7d3e1b4c6a8f0e2d4b6a8c0e1f']) {
      if (fixture(name).includes(evidence)) assert.ok(once.includes(evidence), `${name}: ${evidence}`);
    }
  }
});

test('the fixtures hold the evidence the RCA flow needs', () => {
  const events = fixture('events.yaml.txt');
  assert.equal(events.match(/^- name:/gm).length, 3);
  assert.equal(events.match(/^ {2}eventId: [0-9a-f]{32}$/gm).length, 3);
  assert.match(events, /com\.example\.crashpilot\.checkout\.CartViewModel\.applyCoupon \(CartViewModel\.kt:142\)/);
  assert.match(fixture('issue.yaml.txt'), /firstSeenVersion: 4\.11\.0 \(4110\)[\s\S]*lastSeenVersion: 4\.12\.0 \(4120\)[\s\S]*SIGNAL_REGRESSED/);
  const obfuscated = fixture('events-obfuscated.yaml.txt');
  assert.match(obfuscated, /a\.b\.c\.d\(SourceFile:12\)/);
  assert.match(obfuscated, /o\.x\.a\(Unknown Source\)/);
  assert.doesNotMatch(obfuscated, /CartViewModel\.kt:/);
});

const verifier = fileURLToPath(new URL('./e2e/verify-real-transcript.js', import.meta.url));
function runVerifier(events) {
  const dir = mkdtempSync(join(tmpdir(), 'crashpilot-verify-'));
  try {
    const path = join(dir, 't.jsonl');
    writeFileSync(path, events.map((e) => JSON.stringify(e)).join('\n'));
    return spawnSync(process.execPath, [verifier, path], { encoding: 'utf8' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('verify-real-transcript prints PASS with the checked count and exits 0', () => {
  const run = runVerifier(eventsTranscript(redactText(fixture('events.yaml.txt')).text));
  assert.equal(run.status, 0);
  assert.equal(run.stdout.trim(), 'PASS (1 crashlytics results checked)');
});

test('verify-real-transcript prints FAIL lines without the value and exits 1', () => {
  const run = runVerifier(eventsTranscript(`email: ${RAW_EMAIL}`));
  assert.equal(run.status, 1);
  assert.match(run.stdout, /^FAIL crashlytics_list_events e1 \d+$/m);
  assert.ok(!run.stdout.includes(RAW_EMAIL) && !run.stderr.includes(RAW_EMAIL));
});

test('verify-real-transcript fails when the transcript holds no Crashlytics result', () => {
  assert.equal(runVerifier([final('nothing here')]).status, 1);
});

test('verify-real-transcript without a path prints usage and exits 2', () => {
  assert.equal(spawnSync(process.execPath, [verifier], { encoding: 'utf8' }).status, 2);
});
