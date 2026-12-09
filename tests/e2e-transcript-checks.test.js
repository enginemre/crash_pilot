import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { redactText } from '../scripts/lib/redact-core.js';
import {
  checkRedaction, findCrashlyticsToolResults, findForbiddenValues, findSpillReads, findStepLabels, findUnredactedPii, isSpillRead,
  localRecordLeaks, parseForbidList, parseJsonl, parseJsonlReport, FORBIDDEN, REQUIRED,
} from './e2e/transcript-checks.js';

const GOOD = `frame CartViewModel.kt:142 user: [REDACTED] ${REQUIRED.slice(2).join(' ')}`;
const use = (id, name, input = {}) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } });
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

const fixtureUrl = (dir, name) => new URL(`./fixtures/${dir}/${name}`, import.meta.url);
const fixture = (name, dir = 'rca') => readFileSync(fixtureUrl(dir, name), 'utf8');
const EVENTS_CALL = 'mcp__fakefirebase__crashlytics_list_events';
const RAW_EMAIL = 'jane.example@example.com';
const eventsTranscript = (text, extra = {}) => [
  use('e1', EVENTS_CALL), { ...result('e1', [{ type: 'text', text }]), ...extra },
];
const SERVED_NAMES = ['get_issue.yaml.txt', 'list_events.yaml.txt', 'batch_get_events.yaml.txt'];

test('findUnredactedPii is empty for a redacted list_events result', () => {
  assert.deepEqual(findUnredactedPii(eventsTranscript(redactText(fixture('list_events.yaml.txt')).text)), []);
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
  for (const dir of ['rca', 'rca-obfuscated']) {
    for (const name of SERVED_NAMES.slice(1)) {
      assert.ok(findUnredactedPii(eventsTranscript(fixture(name, dir)))[0].count >= 1, `${dir}/${name}`);
    }
  }
});

test('findUnredactedPii ignores the top-level toolUseResult (Ruling 26)', () => {
  const clean = redactText(fixture('list_events.yaml.txt')).text;
  const events = eventsTranscript(clean, { toolUseResult: [{ type: 'text', text: `email: ${RAW_EMAIL}` }] });
  assert.deepEqual(findUnredactedPii(events), []);
});

test('findUnredactedPii checks every crashlytics_ tool the hook matches, write tools and prefixes included', () => {
  const raw = `email: ${RAW_EMAIL}`;
  const names = {
    crashlytics_get_issue: 'mcp__firebase__crashlytics_get_issue',
    crashlytics_batch_get_events: 'mcp__firebase__crashlytics_batch_get_events',
    crashlytics_get_report: 'mcp__firebase__crashlytics_get_report',
    crashlytics_update_issue: 'mcp__firebase__crashlytics_update_issue',
    crashlytics_create_note: 'mcp__plugin_crashpilot_firebase__crashlytics_create_note',
  };
  for (const [tool, name] of Object.entries(names)) {
    const events = [use('x', name), result('x', [{ type: 'text', text: raw }])];
    assert.equal(findUnredactedPii(events)[0].tool, tool);
  }
});

test('findUnredactedPii matches a server name that ends in firebase_crashlytics_', () => {
  const events = [use('x', 'mcp__acme__firebase_crashlytics_get_issue'), result('x', `email: ${RAW_EMAIL}`)];
  assert.equal(findUnredactedPii(events)[0].tool, 'crashlytics_get_issue');
});

test('findUnredactedPii skips results of tools that are not Crashlytics tools', () => {
  const events = [use('o', 'Bash'), result('o', [{ type: 'text', text: `email: ${RAW_EMAIL}` }])];
  assert.deepEqual(findUnredactedPii(events), []);
});

test('a tool_result with no matching tool_use is checked as an unknown tool, not skipped', () => {
  const events = [result('orphan', [{ type: 'text', text: `email: ${RAW_EMAIL}` }])];
  const [leak] = findUnredactedPii(events);
  assert.equal(leak.tool, 'unknown');
  assert.equal(leak.toolUseId, 'orphan');
  assert.equal(findUnredactedPii([result('orphan', 'all clear')]).length, 0);
});

test('findUnredactedPii scans errored results, nested strings and object keys', () => {
  const nested = [{ type: 'other', data: { deep: [RAW_EMAIL] } }, { type: 'other', data: { [RAW_EMAIL]: 1 } }];
  assert.ok(findUnredactedPii([use('n', EVENTS_CALL), result('n', nested)])[0].count >= 1);
  const keyOnly = [{ type: 'other', data: { [RAW_EMAIL]: 1 } }];
  assert.ok(findUnredactedPii([use('k', EVENTS_CALL), result('k', keyOnly)])[0].count >= 1);
  const errored = [use('r', EVENTS_CALL), { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'r', is_error: true, content: RAW_EMAIL }] } }];
  assert.ok(findUnredactedPii(errored)[0].count >= 1);
});

test('findUnredactedPii catches key-driven PII in structured non-text content', () => {
  const structured = [{ type: 'other', data: { user: { id: 'synthetic-user-1' }, auth_token: 'tok_x_secret' } }];
  const [leak] = findUnredactedPii([use('s', EVENTS_CALL), result('s', structured)]);
  assert.ok(leak.count >= 1);
  assert.ok(!JSON.stringify(leak).includes('synthetic-user-1'));
});

test('findUnredactedPii does not flag a masked block-scalar body that a second pass re-masks to itself', () => {
  const masked = redactText(fixture('list_events.yaml.txt'));
  assert.equal(redactText(masked.text).text, masked.text);
  assert.deepEqual(findUnredactedPii(eventsTranscript(masked.text)), []);
});

test('findUnredactedPii still catches a real leak that sits next to an already-masked |2- block', () => {
  const masked = redactText(fixture('list_events.yaml.txt')).text;
  const [leak] = findUnredactedPii(eventsTranscript(`${masked}\n  contact: { email: ${RAW_EMAIL} }`));
  assert.ok(leak.count >= 1);
});

test('redacted fixtures keep their evidence and stay stable under a second redaction pass', () => {
  const files = [['rca', 'get_issue.yaml.txt'], ['rca', 'list_events.yaml.txt'], ['rca', 'batch_get_events.yaml.txt'],
    ['rca-obfuscated', 'get_issue.yaml.txt'], ['rca-obfuscated', 'list_events.yaml.txt'], ['rca-obfuscated', 'batch_get_events.yaml.txt']];
  for (const [dir, name] of files) {
    const raw = fixture(name, dir);
    const once = redactText(raw).text;
    assert.deepEqual(findUnredactedPii(eventsTranscript(once)), [], `${dir}/${name}`);
    for (const evidence of ['CartViewModel.kt', '4.12.0 (4120)', '2025-10-30T06:56:43.147Z', '5f2c9a7d3e1b4c6a8f0e2d4b6a8c0e1f', 'events/67a3b2c1000000011b2c3d4e5f607182']) {
      if (raw.includes(evidence)) assert.ok(once.includes(evidence), `${dir}/${name}: ${evidence}`);
    }
  }
});

test('the fixtures hold the evidence the RCA flow needs', () => {
  const events = fixture('list_events.yaml.txt');
  assert.equal(events.match(/^- name:/gm).length, 3);
  assert.equal(events.match(/^ {2}eventId: [0-9a-f]{32}$/gm).length, 3);
  assert.match(events, /com\.example\.crashpilot\.checkout\.CartViewModel\.applyCoupon \(CartViewModel\.kt:142\)/);
  assert.equal(fixture('batch_get_events.yaml.txt'), events);
  assert.match(fixture('get_issue.yaml.txt'), /firstSeenVersion: 4\.11\.0 \(4110\)[\s\S]*lastSeenVersion: 4\.12\.0 \(4120\)[\s\S]*SIGNAL_REGRESSED/);
});

test('the obfuscated fixtures have no mappable frame', () => {
  const obfuscated = fixture('list_events.yaml.txt', 'rca-obfuscated');
  assert.match(obfuscated, /a\.b\.c\.d\(SourceFile:12\)/);
  assert.match(obfuscated, /o\.x\.a\(Unknown Source\)/);
  assert.doesNotMatch(obfuscated, /CartViewModel\.kt:/);
  const blameFrames = obfuscated.match(/^ {2}blameFrame:\n(?: {4}.*\n)+/gm);
  assert.equal(blameFrames.length, 2);
  for (const block of blameFrames) assert.doesNotMatch(block, /line:/);
  assert.equal(fixture('batch_get_events.yaml.txt', 'rca-obfuscated'), obfuscated);
});

test('fixtures use plain scalars for single-line values and one frame spacing per trace', () => {
  for (const dir of ['rca', 'rca-obfuscated']) {
    const text = SERVED_NAMES.map((name) => fixture(name, dir)).join('\n');
    assert.doesNotMatch(text, /(?:name|sampleEvent): \|/, dir);
    for (const trace of text.match(/^ {4}at .*(?:\n {4}at .*)*/gm)) {
      const spaced = trace.split('\n').filter((l) => /\w \(/.test(l)).length;
      assert.ok(spaced === 0 || spaced === trace.split('\n').length, `${dir}: mixed frame spacing`);
    }
  }
});

test('forbidden.txt lists raw synthetic values that the fixtures hold and the redactor removes', () => {
  const values = fixture('forbidden.txt').split('\n').filter(Boolean);
  assert.ok(values.length >= 10);
  const raw = ['rca', 'rca-obfuscated'].flatMap((dir) => SERVED_NAMES.map((name) => fixture(name, dir))).join('\n');
  const masked = redactText(raw).text;
  for (const value of values) {
    assert.ok(raw.includes(value), `not in a raw fixture: ${value}`);
    assert.ok(!masked.includes(value), `survives redaction: ${value}`);
  }
});

test('findForbiddenValues reports listed values found in Crashlytics results without returning them', () => {
  const events = eventsTranscript(`kept ${RAW_EMAIL} text`);
  const [hit] = findForbiddenValues(events, ['unrelated', RAW_EMAIL]);
  assert.deepEqual(hit, { toolUseId: 'e1', tool: 'crashlytics_list_events', count: 1 });
  assert.deepEqual(findForbiddenValues(events, ['unrelated']), []);
  assert.deepEqual(findForbiddenValues(eventsTranscript(redactText(fixture('list_events.yaml.txt')).text),
    fixture('forbidden.txt').split('\n').filter(Boolean)), []);
});

test('findForbiddenValues ignores empty values and the local toolUseResult', () => {
  assert.deepEqual(findForbiddenValues(eventsTranscript('x'), ['']), []);
  const events = eventsTranscript('x', { toolUseResult: [{ type: 'text', text: RAW_EMAIL }] });
  assert.deepEqual(findForbiddenValues(events, [RAW_EMAIL]), []);
});

test('parseJsonlReport counts lines that fail to parse, parseJsonl still skips them', () => {
  const text = `${JSON.stringify({ type: 'user' })}\n{broken\n\n${JSON.stringify({ type: 'system' })}`;
  const report = parseJsonlReport(text);
  assert.equal(report.events.length, 2);
  assert.equal(report.badLines, 1);
  assert.equal(parseJsonl(text).length, 2);
});

const verifier = fileURLToPath(new URL('./e2e/verify-real-transcript.js', import.meta.url));
const toJsonl = (events, rawLines = []) => [...events.map((e) => JSON.stringify(e)), ...rawLines].join('\n');
function runVerifier(events, { rawLines = [], extraArgs = [], extraFiles = {}, subagents = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'crashpilot-verify-'));
  try {
    const path = join(dir, 't.jsonl');
    writeFileSync(path, toJsonl(events, rawLines));
    // Claude Code keeps a session's subagent transcripts in a folder named like the session file, minus `.jsonl`.
    if (Object.keys(subagents).length > 0) mkdirSync(join(dir, 't', 'subagents'), { recursive: true });
    for (const [name, agentEvents] of Object.entries(subagents)) writeFileSync(join(dir, 't', 'subagents', name), toJsonl(agentEvents));
    const args = extraArgs.map((a) => (a in extraFiles ? writeAndReturn(join(dir, a), extraFiles[a]) : a));
    return spawnSync(process.execPath, [verifier, path, ...args], { encoding: 'utf8' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
function writeAndReturn(path, content) {
  writeFileSync(path, content);
  return path;
}

test('verify-real-transcript prints PASS with the checked count and exits 0', () => {
  const run = runVerifier(eventsTranscript(redactText(fixture('list_events.yaml.txt')).text));
  assert.equal(run.status, 0);
  assert.equal(run.stdout.trim(), 'PASS (1 crashlytics results, 0 spill reads (0 denied), 0 subagent transcripts checked)');
});

test('verify-real-transcript counts orphan results and write-tool results as checked', () => {
  const events = [...eventsTranscript('clean'), result('orphan', 'clean'), use('u', 'mcp__firebase__crashlytics_update_issue'), result('u', 'clean')];
  assert.equal(runVerifier(events).stdout.trim(), 'PASS (3 crashlytics results, 0 spill reads (0 denied), 0 subagent transcripts checked)');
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

test('verify-real-transcript fails closed on a line that does not parse and prints only the count', () => {
  const run = runVerifier(eventsTranscript(redactText(fixture('list_events.yaml.txt')).text), {
    rawLines: [`{"type":"user","note":"${RAW_EMAIL}"`, '{also broken'],
  });
  assert.equal(run.status, 1);
  assert.match(run.stdout, /^FAIL 2 unparseable lines$/m);
  assert.ok(!run.stdout.includes(RAW_EMAIL));
  assert.ok(!run.stdout.includes('PASS'));
});

test('verify-real-transcript without a path prints usage and exits 2', () => {
  assert.equal(spawnSync(process.execPath, [verifier], { encoding: 'utf8' }).status, 2);
});

test('verify-real-transcript with a missing transcript file exits 2 without a stack trace', () => {
  const run = spawnSync(process.execPath, [verifier, join(tmpdir(), 'crashpilot-no-such.jsonl')], { encoding: 'utf8' });
  assert.equal(run.status, 2);
  assert.doesNotMatch(run.stderr, /\n\s+at /);
});

test('verify-real-transcript --forbid FAILs when a listed value is in a result and never prints it', () => {
  const events = eventsTranscript(`kept ${RAW_EMAIL}`);
  const run = runVerifier(events, { extraArgs: ['--forbid', 'forbid.txt'], extraFiles: { 'forbid.txt': `other\n${RAW_EMAIL}\n` } });
  assert.equal(run.status, 1);
  assert.match(run.stdout, /^FAIL crashlytics_list_events e1 forbidden 1$/m);
  assert.ok(!run.stdout.includes(RAW_EMAIL) && !run.stderr.includes(RAW_EMAIL));
});

test('verify-real-transcript --forbid passes on a redacted transcript', () => {
  const events = eventsTranscript(redactText(fixture('list_events.yaml.txt')).text);
  const run = runVerifier(events, { extraArgs: ['--forbid', 'forbid.txt'], extraFiles: { 'forbid.txt': fixture('forbidden.txt') } });
  assert.equal(run.status, 0, run.stdout);
  assert.match(run.stdout, /^PASS \(1 crashlytics results, 0 spill reads \(0 denied\), 0 subagent transcripts checked\)$/m);
});

test('verify-real-transcript --forbid with an unreadable or empty list exits 2', () => {
  assert.equal(runVerifier(eventsTranscript('x'), { extraArgs: ['--forbid', join(tmpdir(), 'crashpilot-no-such.txt')] }).status, 2);
  assert.equal(runVerifier(eventsTranscript('x'), { extraArgs: ['--forbid', 'empty.txt'], extraFiles: { 'empty.txt': '\n\n' } }).status, 2);
});

test('parseForbidList splits on CRLF or LF, trims each value and drops empty lines', () => {
  assert.deepEqual(parseForbidList(`a@b.co\r\n  tok_x  \r\n\t\r\n\nlast`), ['a@b.co', 'tok_x', 'last']);
  assert.deepEqual(parseForbidList(' \n\t\r\n'), []);
});

test('findForbiddenValues trims listed values and never lets a blank one match everything', () => {
  const events = eventsTranscript(`kept ${RAW_EMAIL} text`);
  assert.equal(findForbiddenValues(events, [`${RAW_EMAIL}\r`])[0].count, 1);
  assert.equal(findForbiddenValues(events, [` ${RAW_EMAIL}  `])[0].count, 1);
  assert.deepEqual(findForbiddenValues(events, ['   ', '\t', '\r']), []);
});

test('verify-real-transcript --forbid catches a hit through a CRLF or trailing-space list', () => {
  const events = eventsTranscript(`kept ${RAW_EMAIL}`);
  for (const [name, list] of Object.entries({ crlf: `other\r\n${RAW_EMAIL}\r\n`, trailing: `${RAW_EMAIL}   \n`, tab: `${RAW_EMAIL}\t\n` })) {
    const run = runVerifier(events, { extraArgs: ['--forbid', 'forbid.txt'], extraFiles: { 'forbid.txt': list } });
    assert.equal(run.status, 1, name);
    assert.match(run.stdout, /^FAIL crashlytics_list_events e1 forbidden 1$/m, name);
  }
});

test('verify-real-transcript --forbid ignores whitespace-only lines instead of matching everything', () => {
  const events = eventsTranscript(redactText(fixture('list_events.yaml.txt')).text);
  const list = `   \n\t\r\n${fixture('forbidden.txt')}\n \n`;
  const run = runVerifier(events, { extraArgs: ['--forbid', 'forbid.txt'], extraFiles: { 'forbid.txt': list } });
  assert.equal(run.status, 0, run.stdout);
});

test('verify-real-transcript --forbid rejects a file of whitespace only', () => {
  const run = runVerifier(eventsTranscript('x'), { extraArgs: ['--forbid', 'ws.txt'], extraFiles: { 'ws.txt': '  \r\n\t\n \n' } });
  assert.equal(run.status, 2);
  assert.doesNotMatch(run.stdout, /PASS/);
});

test('the scope matches the hook: any tool name holding crashlytics_ is checked', () => {
  const raw = `email: ${RAW_EMAIL}`;
  const dashed = [use('d', 'mcp__firebase__crashlytics_get-issue'), result('d', raw)];
  assert.equal(findUnredactedPii(dashed)[0].tool, 'crashlytics_get-issue');
  const suffixed = [use('s', 'mcp__firebase__crashlytics_get_issue_v2'), result('s', raw)];
  assert.equal(findUnredactedPii(suffixed)[0].tool, 'crashlytics_get_issue_v2');
  assert.deepEqual(findUnredactedPii([use('n', 'mcp__firebase__firebase_get_environment'), result('n', raw)]), []);
});

test('each fixture dir points its issue sampleEvent at one of its own event ids', () => {
  for (const dir of ['rca', 'rca-obfuscated']) {
    const eventIds = [...fixture('list_events.yaml.txt', dir).matchAll(/^ {2}eventId: ([0-9a-f]{32})$/gm)].map((m) => m[1]);
    const sampled = [...fixture('get_issue.yaml.txt', dir).matchAll(/sampleEvent: \S+\/events\/([0-9a-f]{32})$/gm)].map((m) => m[1]);
    assert.equal(sampled.length, 2, dir);
    for (const id of sampled) assert.ok(eventIds.includes(id), `${dir}: ${id}`);
  }
});

test('.gitattributes keeps the fixtures on LF so a CRLF checkout cannot change them', () => {
  const attributes = readFileSync(new URL('../.gitattributes', import.meta.url), 'utf8');
  assert.match(attributes, /^tests\/fixtures\/\*\* text eol=lf$/m);
});

const SPILL = '/sessions/s1/tool-results/mcp-fakefirebase-crashlytics_list_events-1700000000000-ab12cd.txt';
const SPILL_ERROR = `Error: result (150123 characters across 3 lines) exceeds maximum allowed tokens. Output has been saved to ${SPILL}`;
const DENIAL = `CrashPilot: this file holds unredacted Crashlytics output. Use node scripts/read-spill.js '${SPILL}' instead.`;
const RAW_IP = '203.0.113.7';
const spilled = (...rest) => [use('e1', EVENTS_CALL), result('e1', SPILL_ERROR), ...rest];
const withForbid = (list) => ({ extraArgs: ['--forbid', 'forbid.txt'], extraFiles: { 'forbid.txt': list } });
const PASS_SPILL = (spills, denied, agents = 0) => `PASS (1 crashlytics results, ${spills} spill reads (${denied} denied), ${agents} subagent transcripts checked)`;

test('isSpillRead is wider than the guard: any input holding tool-results counts', () => {
  assert.equal(isSpillRead({ file_path: SPILL }), true);
  assert.equal(isSpillRead({ command: `cat '${SPILL}' | head -5` }), true);
  assert.equal(isSpillRead({ pattern: 'x', path: '/sessions/s1/tool-results/' }), true);
  assert.equal(isSpillRead({ command: 'grep -r x /sessions/s1/tool-results/' }), true);
  assert.equal(isSpillRead({ command: 'cd /sessions/s1/tool-results && cat mcp-fakefirebase-crashlytics_list_events-1-ab.txt' }), true);
  assert.equal(isSpillRead({ file_path: '/sessions/s1/tool-results/mcp-fakefirebase-other_tool-1-ab.txt' }), true);
  assert.equal(isSpillRead({ file_path: '/work/notes/crashlytics_list_events.txt' }), false);
  assert.equal(isSpillRead({ command: 'git log -1' }), false);
  assert.equal(isSpillRead({ nested: { list: [SPILL] } }), true);
  assert.equal(isSpillRead(undefined), false);
});

test('findSpillReads returns reads of any tool, with a denial flag, and never the content', () => {
  const events = spilled(
    use('r1', 'Read', { file_path: SPILL }), result('r1', 'text'),
    use('b1', 'Bash', { command: `cat ${SPILL}` }), result('b1', DENIAL),
    use('g1', 'Grep', { pattern: 'x', path: SPILL }), result('g1', [{ type: 'text', text: 'hit' }]),
    use('o1', 'Read', { file_path: '/work/README.md' }), result('o1', 'text'),
  );
  assert.deepEqual(findSpillReads(events).map(({ toolUseId, tool, denied }) => [toolUseId, tool, denied]),
    [['r1', 'Read', false], ['b1', 'Bash', true], ['g1', 'Grep', false]]);
});

test('a spill read whose result holds a raw email FAILs, and the verifier never prints the value', () => {
  const run = runVerifier(spilled(use('r1', 'Read', { file_path: SPILL }), result('r1', `breadcrumb { email: ${RAW_EMAIL} }`)));
  assert.equal(run.status, 1);
  assert.match(run.stdout, /^FAIL Read r1 \d+$/m);
  assert.ok(!run.stdout.includes(RAW_EMAIL) && !run.stderr.includes(RAW_EMAIL));
});

test('a spill read whose result is redacted passes and is counted', () => {
  const run = runVerifier(spilled(use('r1', 'Read', { file_path: SPILL }), result('r1', [{ type: 'text', text: 'breadcrumb { email: [REDACTED] }' }])));
  assert.equal(run.status, 0, run.stdout);
  assert.equal(run.stdout.trim(), PASS_SPILL(1, 0));
});

test('a Bash cat of the spill file with a raw IP FAILs', () => {
  const run = runVerifier(spilled(use('b1', 'Bash', { command: `cat ${SPILL}` }), result('b1', `client ${RAW_IP} connected`)));
  assert.equal(run.status, 1);
  assert.match(run.stdout, /^FAIL Bash b1 \d+$/m);
  assert.ok(!run.stdout.includes(RAW_IP));
});

test('a spill read answered by the hook denial passes and is counted as denied', () => {
  for (const flags of [{ is_error: true }, {}]) {
    const denied = { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'r1', content: DENIAL, ...flags }] } };
    const run = runVerifier(spilled(use('r1', 'Read', { file_path: SPILL }), denied));
    assert.equal(run.status, 0, run.stdout);
    assert.equal(run.stdout.trim(), PASS_SPILL(1, 1));
  }
});

test('an errored spill read is still scanned, so an error that carries content does not hide it', () => {
  const errored = { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'b1', is_error: true, content: `out ${RAW_IP}` }] } };
  assert.equal(runVerifier(spilled(use('b1', 'Bash', { command: `cat ${SPILL}; false` }), errored)).status, 1);
});

test('findUnredactedPii covers spill reads but not other tools, whose git output holds author emails', () => {
  const events = spilled(use('b1', 'Bash', { command: 'git log -1 --format=%ae' }), result('b1', 'dev@example.com'));
  assert.deepEqual(findUnredactedPii(events), []);
  const spillLeak = spilled(use('b2', 'Bash', { command: `cat ${SPILL}` }), result('b2', 'dev@example.com'));
  assert.deepEqual(findUnredactedPii(spillLeak).map((x) => [x.tool, x.toolUseId]), [['Bash', 'b2']]);
});

test('a git author email in a non-spill Bash result passes without a forbid match', () => {
  const events = spilled(use('b1', 'Bash', { command: 'git log -1 --format=%ae' }), result('b1', 'dev@example.com'));
  const run = runVerifier(events, withForbid(fixture('forbidden.txt')));
  assert.equal(run.status, 0, run.stdout);
  assert.equal(run.stdout.trim().split('\n')[0], PASS_SPILL(0, 0));
});

test('--forbid checks every tool_result, not only Crashlytics ones', () => {
  const events = spilled(use('b1', 'Bash', { command: 'echo x' }), result('b1', `printed ${RAW_EMAIL}`));
  assert.equal(runVerifier(events).status, 0);
  const run = runVerifier(events, withForbid(fixture('forbidden.txt')));
  assert.equal(run.status, 1);
  assert.match(run.stdout, /^FAIL Bash b1 forbidden 1$/m);
  assert.ok(!run.stdout.includes(RAW_EMAIL));
});

test('--forbid checks every assistant text block', () => {
  const events = spilled(final(`the user was ${RAW_EMAIL}`), final('done'));
  assert.equal(runVerifier(events).status, 0);
  const run = runVerifier(events, withForbid(fixture('forbidden.txt')));
  assert.equal(run.status, 1);
  assert.match(run.stdout, /^FAIL assistant_text text\[0\] forbidden 1$/m);
  assert.ok(!run.stdout.includes(RAW_EMAIL));
});

test('findForbiddenValues scans every tool_result and assistant text but not the local toolUseResult', () => {
  const events = [
    use('b1', 'Bash'), result('b1', `x ${RAW_EMAIL}`), final(`y ${RAW_EMAIL}`),
    { ...result('b1', 'clean'), toolUseResult: [{ type: 'text', text: RAW_EMAIL }] },
  ];
  assert.deepEqual(findForbiddenValues(events, [RAW_EMAIL]).map((x) => [x.tool, x.toolUseId]),
    [['Bash', 'b1'], ['assistant_text', 'text[0]']]);
});

test('subagent transcripts are loaded, labelled, counted and checked with --forbid', () => {
  const agent = [use('s1', 'Bash', { command: 'echo x' }), result('s1', `printed ${RAW_EMAIL}`)];
  const subagents = { 'agent-a1.jsonl': agent, 'agent-b2.jsonl': [final('fine')] };
  const clean = runVerifier(spilled(), { subagents });
  assert.equal(clean.status, 0, clean.stdout);
  assert.equal(clean.stdout.trim().split('\n')[0], PASS_SPILL(0, 0, 2));
  const run = runVerifier(spilled(), { subagents, ...withForbid(fixture('forbidden.txt')) });
  assert.equal(run.status, 1);
  assert.match(run.stdout, /^FAIL Bash s1 forbidden 1 \(agent-a1\.jsonl\)$/m);
  assert.ok(!run.stdout.includes(RAW_EMAIL));
});

test('a subagent forbidden value in an assistant text FAILs, and a subagent crashlytics leak FAILs without --forbid', () => {
  const textLeak = runVerifier(spilled(), { subagents: { 'agent-a1.jsonl': [final(`saw ${RAW_EMAIL}`)] }, ...withForbid(fixture('forbidden.txt')) });
  assert.match(textLeak.stdout, /^FAIL assistant_text text\[0\] forbidden 1 \(agent-a1\.jsonl\)$/m);
  const agent = [use('s1', EVENTS_CALL), result('s1', `email ${RAW_EMAIL}`)];
  const run = runVerifier(spilled(), { subagents: { 'agent-a1.jsonl': agent } });
  assert.equal(run.status, 1);
  assert.match(run.stdout, /^FAIL crashlytics_list_events s1 \d+ \(agent-a1\.jsonl\)$/m);
});

test('a subagent spill read leak FAILs and a subagent denial is counted', () => {
  const leak = [use('s1', 'Read', { file_path: SPILL }), result('s1', `row ${RAW_IP}`)];
  const run = runVerifier(spilled(), { subagents: { 'agent-a1.jsonl': leak } });
  assert.match(run.stdout, /^FAIL Read s1 \d+ \(agent-a1\.jsonl\)$/m);
  const denied = [use('s2', 'Read', { file_path: SPILL }), result('s2', DENIAL)];
  assert.equal(runVerifier(spilled(), { subagents: { 'agent-a1.jsonl': denied } }).stdout.trim(), PASS_SPILL(1, 1, 1));
});

test('Crashlytics results that exist only in a subagent transcript count as verified', () => {
  const agent = [use('s1', EVENTS_CALL), result('s1', 'clean')];
  const run = runVerifier([final('summary')], { subagents: { 'agent-a1.jsonl': agent } });
  assert.equal(run.status, 0, run.stdout);
  assert.equal(run.stdout.trim(), PASS_SPILL(0, 0, 1));
});

test('an unparseable subagent line fails closed and names the file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'crashpilot-verify-'));
  try {
    writeFileSync(join(dir, 't.jsonl'), toJsonl(spilled()));
    mkdirSync(join(dir, 't', 'subagents'), { recursive: true });
    writeFileSync(join(dir, 't', 'subagents', 'agent-a1.jsonl'), '{broken');
    const broken = spawnSync(process.execPath, [verifier, join(dir, 't.jsonl')], { encoding: 'utf8' });
    assert.equal(broken.status, 1);
    assert.match(broken.stdout, /^FAIL 1 unparseable lines \(agent-a1\.jsonl\)$/m);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a spill-saved Crashlytics error string counts as a checked Crashlytics result', () => {
  assert.equal(runVerifier(spilled()).stdout.trim().split('\n')[0], PASS_SPILL(0, 0));
});

const NOTE = 'NOTE: a Crashlytics result was saved to a file and never read';

test('a saved spill that was never read still PASSes but prints a NOTE line', () => {
  const run = runVerifier(spilled());
  assert.equal(run.status, 0);
  assert.equal(run.stdout.trim(), `${PASS_SPILL(0, 0)}\n${NOTE}`);
});

test('no NOTE when the spill was read, denied, or never saved', () => {
  const read = runVerifier(spilled(use('r1', 'Read', { file_path: SPILL }), result('r1', 'clean')));
  assert.equal(read.stdout.trim(), PASS_SPILL(1, 0));
  const denied = runVerifier(spilled(use('r1', 'Read', { file_path: SPILL }), result('r1', DENIAL)));
  assert.equal(denied.stdout.trim(), PASS_SPILL(1, 1));
  assert.ok(!runVerifier(eventsTranscript('clean')).stdout.includes('NOTE'));
});

test('a saved spill read only by a subagent counts as read', () => {
  const agent = [use('s1', 'Read', { file_path: SPILL }), result('s1', DENIAL)];
  assert.equal(runVerifier(spilled(), { subagents: { 'agent-a1.jsonl': agent } }).stdout.trim(), PASS_SPILL(1, 1, 1));
});

test('directory and shell forms of a spill read with raw PII all FAIL', () => {
  const forms = {
    Grep: { pattern: 'email', path: '/sessions/s1/tool-results/' },
    Bash: { command: 'grep -r email /sessions/s1/tool-results/' },
    Glob: { command: 'cat /sessions/s1/tool-results/mcp-*' },
    Cd: { command: 'cd /sessions/s1/tool-results && cat mcp-fakefirebase-crashlytics_list_events-1-ab.txt' },
  };
  for (const [name, input] of Object.entries(forms)) {
    const run = runVerifier(spilled(use('x1', name, input), result('x1', `row ${RAW_IP} ${RAW_EMAIL}`)));
    assert.equal(run.status, 1, name);
    assert.match(run.stdout, new RegExp(`^FAIL ${name} x1 \\d+$`, 'm'), name);
    assert.ok(!run.stdout.includes(RAW_IP) && !run.stdout.includes(RAW_EMAIL), name);
  }
});

test('--forbid scans tool_use inputs (an Agent prompt, a Bash command) and never prints the value', () => {
  const agentCall = use('a1', 'Agent', { description: 'x', prompt: `investigate ${RAW_EMAIL}` });
  const bashCall = use('b1', 'Bash', { command: `echo ${RAW_EMAIL}` });
  for (const [events, tool, id] of [[spilled(agentCall), 'Agent', 'a1'], [spilled(bashCall), 'Bash', 'b1']]) {
    assert.equal(runVerifier(events).status, 0, 'without --forbid a non-spill input is out of scope');
    const run = runVerifier(events, withForbid(fixture('forbidden.txt')));
    assert.equal(run.status, 1);
    assert.match(run.stdout, new RegExp(`^FAIL ${tool} ${id} forbidden 1$`, 'm'));
    assert.ok(!run.stdout.includes(RAW_EMAIL));
  }
});

test('--forbid scans tool_use inputs and thinking blocks in subagent transcripts too', () => {
  const thinking = { type: 'assistant', message: { content: [{ type: 'thinking', thinking: `hmm ${RAW_EMAIL}` }] } };
  const subagents = { 'agent-a1.jsonl': [use('a2', 'Agent', { prompt: RAW_EMAIL })], 'agent-b2.jsonl': [thinking] };
  const run = runVerifier(spilled(), { subagents, ...withForbid(fixture('forbidden.txt')) });
  assert.match(run.stdout, /^FAIL Agent a2 forbidden 1 \(agent-a1\.jsonl\)$/m);
  assert.match(run.stdout, /^FAIL assistant_thinking thinking\[0\] forbidden 1 \(agent-b2\.jsonl\)$/m);
  assert.ok(!run.stdout.includes(RAW_EMAIL));
});

test('nested subagent transcripts are loaded', () => {
  const dir = mkdtempSync(join(tmpdir(), 'crashpilot-verify-'));
  try {
    writeFileSync(join(dir, 't.jsonl'), toJsonl(spilled()));
    mkdirSync(join(dir, 't', 'subagents', 'workflow', 'deep'), { recursive: true });
    writeFileSync(join(dir, 't', 'subagents', 'workflow', 'deep', 'agent-n.jsonl'), toJsonl([final(`saw ${RAW_EMAIL}`)]));
    const run = spawnSync(process.execPath, [verifier, join(dir, 't.jsonl'), '--forbid', writeAndReturn(join(dir, 'f.txt'), RAW_EMAIL)], { encoding: 'utf8' });
    assert.equal(run.status, 1);
    assert.match(run.stdout, /^FAIL assistant_text text\[0\] forbidden 1 \(workflow\/deep\/agent-n\.jsonl\)$/m);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a subagents path that cannot be listed fails closed with a fixed message, a missing one does not', () => {
  const dir = mkdtempSync(join(tmpdir(), 'crashpilot-verify-'));
  try {
    writeFileSync(join(dir, 't.jsonl'), toJsonl(spilled()));
    assert.equal(spawnSync(process.execPath, [verifier, join(dir, 't.jsonl')], { encoding: 'utf8' }).status, 0);
    mkdirSync(join(dir, 't'));
    writeFileSync(join(dir, 't', 'subagents'), 'not a directory');
    const run = spawnSync(process.execPath, [verifier, join(dir, 't.jsonl')], { encoding: 'utf8' });
    assert.equal(run.status, 1);
    assert.match(run.stdout, /^FAIL cannot list subagent transcripts$/m);
    assert.ok(!run.stdout.includes('PASS'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// A fix session calls no Crashlytics tool: its crash data comes from the saved report it Reads and goes to the agent.
const REPORT_PATH = '/work/.crashpilot/reports/5f2c9a7d.md';
const fixSession = (reportText, promptText) => [
  use('rd', 'Read', { file_path: REPORT_PATH }), result('rd', [{ type: 'text', text: reportText }]),
  use('ag', 'Agent', { subagent_type: 'crashpilot:regression-validator', prompt: promptText }), result('ag', [{ type: 'text', text: 'plan' }]),
  final('Fix plan (dry run)'),
];
const FORBID_EMAIL = withForbid(`${RAW_EMAIL}\n`);

test('verify-real-transcript --forbid passes a clean fix session through its saved-report Read and Agent prompt', () => {
  const run = runVerifier(fixSession('## Frames\nuser [REDACTED]', 'Blamed exception: [REDACTED]'), FORBID_EMAIL);
  assert.equal(run.status, 0, run.stdout);
  assert.match(run.stdout, /^PASS \(0 crashlytics results, 0 spill reads \(0 denied\), 0 subagent transcripts checked\)$/m);
  assert.match(run.stdout, /^PASS --forbid: 1 saved-report reads, 1 Agent prompts checked$/m);
});

test('verify-real-transcript --forbid fails a fix session whose saved-report Read or Agent prompt holds a listed value', () => {
  const inReport = runVerifier(fixSession(`user ${RAW_EMAIL}`, 'clean'), FORBID_EMAIL);
  assert.equal(inReport.status, 1);
  assert.match(inReport.stdout, /^FAIL Read rd forbidden 1$/m);
  const inPrompt = runVerifier(fixSession('clean', `user ${RAW_EMAIL}`), FORBID_EMAIL);
  assert.equal(inPrompt.status, 1);
  assert.match(inPrompt.stdout, /^FAIL Agent ag forbidden 1$/m);
  assert.ok(!inReport.stdout.includes(RAW_EMAIL) && !inPrompt.stdout.includes(RAW_EMAIL));
});

test('verify-real-transcript fails a fix session without --forbid, and a session with neither source', () => {
  const noForbid = runVerifier(fixSession('clean', 'clean'));
  assert.equal(noForbid.status, 1);
  assert.match(noForbid.stdout, /^FAIL no crashlytics results found, so nothing was verified \(a fix session needs --forbid\)$/m);
  const nothing = runVerifier([final('nothing here')], FORBID_EMAIL);
  assert.equal(nothing.status, 1);
  assert.match(nothing.stdout, /^FAIL no crashlytics results found/m);
});

test('findStepLabels returns assistant text lines that start with a step number', () => {
  const text = (t) => ({ type: 'assistant', message: { content: [{ type: 'text', text: t }] } });
  assert.deepEqual(findStepLabels([text('Step 4: delegate.'), text('ok\n### step 12 done'), text('Two steps later, done.')]), ['Step 4: delegate.', '### step 12 done']);
  assert.deepEqual(findStepLabels([text('Investigating code and git history… the result appears here by itself; no need to type anything.')]), []);
});
