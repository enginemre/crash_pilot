import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, copyFileSync, readFileSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WITHHELD } from '../scripts/redact-hook.js';
import { FORBIDDEN, parseForbidList } from './e2e/transcript-checks.js';

const server = join(dirname(fileURLToPath(import.meta.url)), 'e2e', 'fake-crashlytics-mcp.js');

function exchange(requests, env = {}) {
  const input = requests.map((r) => (typeof r === 'string' ? r : JSON.stringify({ jsonrpc: '2.0', ...r }))).join('\n');
  const { stdout, status } = spawnSync(process.execPath, [server], {
    input, encoding: 'utf8', env: { ...process.env, CRASHPILOT_FAKE_FIXTURES: '', ...env },
  });
  assert.equal(status, 0);
  return stdout.split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

const APP_ID = '1:123456789012:android:0a1b2c3d4e5f6a7b';
const ISSUE_ID = '5f2c9a7d3e1b4c6a8f0e2d4b6a8c0e1f';
const VALID_ARGS = {
  crashlytics_get_issue: { appId: APP_ID, issueId: ISSUE_ID },
  crashlytics_list_events: {
    appId: APP_ID,
    filter: {
      issueId: ISSUE_ID, issueVariantId: 'variant-1', intervalStartTime: '2025-10-01T00:00:00Z', intervalEndTime: '2025-11-01T00:00:00Z',
    },
    pageSize: 5,
    filterExpression: 'version = 4.12.0',
  },
  crashlytics_batch_get_events: { appId: APP_ID, names: [`projects/123456789012/apps/${APP_ID}/events/67a3b2c1000000011b2c3d4e5f607182`] },
};
const callTool = (id, name, args = VALID_ARGS[name]) => ({ id, method: 'tools/call', params: { name, arguments: args } });

test('ping is answered with an empty result', () => {
  assert.deepEqual(exchange([{ id: 1, method: 'ping' }]), [{ jsonrpc: '2.0', id: 1, result: {} }]);
});

test('an unknown method gets -32601 and a notification gets no reply', () => {
  const replies = exchange([{ method: 'notifications/initialized' }, { id: 2, method: 'nope' }]);
  assert.equal(replies.length, 1);
  assert.equal(replies[0].error.code, -32601);
});

test('malformed input is ignored and later requests are still served', () => {
  const [reply] = exchange(['{not json', { id: 3, method: 'tools/list' }]);
  assert.equal(reply.id, 3);
  assert.equal(reply.result.tools[0].name, 'crashlytics_get_issue');
});

test('a handler that throws is answered with -32603 and the server keeps serving', () => {
  const replies = exchange([
    { id: 5, method: 'tools/call', params: { name: 'no_such_tool' } },
    { id: 6, method: 'ping' },
  ]);
  assert.equal(replies[0].id, 5);
  assert.equal(replies[0].error.code, -32603);
  assert.match(replies[0].error.message, /no_such_tool/);
  assert.deepEqual(replies[1].result, {});
});

test('tools/call returns the synthetic fixture text', () => {
  const [reply] = exchange([callTool(4, 'crashlytics_get_issue')]);
  assert.match(reply.result.content[0].text, /CartViewModel\.kt:142/);
});

const fixturesRoot = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
const rcaFixtures = join(fixturesRoot, 'rca');
const obfuscatedFixtures = join(fixturesRoot, 'rca-obfuscated');
// The committed fixture dirs are served as they are, so these are the names the fake server reads.
const FILE_OF = {
  crashlytics_get_issue: 'get_issue.yaml.txt',
  crashlytics_list_events: 'list_events.yaml.txt',
  crashlytics_batch_get_events: 'batch_get_events.yaml.txt',
};

function makeFixturesDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'crashpilot-fakefix-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const file of Object.values(FILE_OF)) copyFileSync(join(rcaFixtures, file), join(dir, file));
  return dir;
}

test('without CRASHPILOT_FAKE_FIXTURES only the redaction fixture tool is listed', () => {
  const [reply] = exchange([{ id: 1, method: 'tools/list' }]);
  assert.deepEqual(reply.result.tools.map((x) => x.name), ['crashlytics_get_issue']);
});

test('a fixtures dir lists the three Crashlytics read tools', (t) => {
  const [reply] = exchange([{ id: 1, method: 'tools/list' }], { CRASHPILOT_FAKE_FIXTURES: makeFixturesDir(t) });
  assert.deepEqual(reply.result.tools.map((x) => x.name).sort(), Object.keys(FILE_OF).sort());
});

test('the committed normal and obfuscated fixture dirs are served as they are', () => {
  for (const dir of [rcaFixtures, obfuscatedFixtures]) {
    const requests = Object.keys(FILE_OF).map((name, i) => callTool(i + 1, name));
    const replies = exchange(requests, { CRASHPILOT_FAKE_FIXTURES: dir });
    Object.entries(FILE_OF).forEach(([tool, file], i) => {
      assert.equal(replies[i].result.content[0].type, 'text');
      assert.equal(replies[i].result.content[0].text, readFileSync(join(dir, file), 'utf8'), `${dir} ${tool}`);
    });
  }
});

test('a fixtures dir with none of the served files fails startup loudly', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'crashpilot-fakefix-empty-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  copyFileSync(join(rcaFixtures, 'forbidden.txt'), join(dir, 'forbidden.txt'));
  const { status, stderr } = spawnSync(process.execPath, [server], {
    input: '', encoding: 'utf8', env: { ...process.env, CRASHPILOT_FAKE_FIXTURES: dir },
  });
  assert.notEqual(status, 0);
  assert.match(stderr, /CRASHPILOT_FAKE_FIXTURES/);
});

test('with a fixtures dir an unknown tool is a JSON-RPC error and the redaction fixture is not served', (t) => {
  const env = { CRASHPILOT_FAKE_FIXTURES: makeFixturesDir(t) };
  const [reply] = exchange([{ id: 9, method: 'tools/call', params: { name: 'crashlytics_update_issue' } }], env);
  assert.equal(reply.error.code, -32603);
  assert.match(reply.error.message, /crashlytics_update_issue/);
});

test('a tool whose fixture file is missing is neither listed nor served', (t) => {
  const dir = makeFixturesDir(t);
  rmSync(join(dir, 'batch_get_events.yaml.txt'));
  const replies = exchange([
    { id: 1, method: 'tools/list' },
    callTool(2, 'crashlytics_batch_get_events'),
  ], { CRASHPILOT_FAKE_FIXTURES: dir });
  assert.ok(!replies[0].result.tools.some((x) => x.name === 'crashlytics_batch_get_events'));
  assert.equal(replies[1].error.code, -32603);
});

test('a fixtures env var that is not a directory fails startup loudly', () => {
  const { status, stderr } = spawnSync(process.execPath, [server], {
    input: '', encoding: 'utf8', env: { ...process.env, CRASHPILOT_FAKE_FIXTURES: join(tmpdir(), 'crashpilot-no-such-dir') },
  });
  assert.notEqual(status, 0);
  assert.match(stderr, /CRASHPILOT_FAKE_FIXTURES/);
});

const configMaker = join(dirname(fileURLToPath(import.meta.url)), 'e2e', 'make-manual-config.js');

test('make-manual-config --fixtures wires the fixtures dir into the fake server env', (t) => {
  const out = mkdtempSync(join(tmpdir(), 'crashpilot-cfg-'));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const fixtures = makeFixturesDir(t);
  const run = spawnSync(process.execPath, [configMaker, join(out, 'o'), '--fixtures', fixtures], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const mcp = JSON.parse(readFileSync(join(out, 'o', 'mcp.json'), 'utf8'));
  assert.equal(mcp.mcpServers.fakefirebase.env.CRASHPILOT_FAKE_FIXTURES, fixtures);
  assert.match(run.stdout, /crashlytics_list_events/);
  assert.match(run.stdout, /verify-real-transcript\.js/);
  assert.match(run.stdout, /~\/\.claude\/projects\/<project-slug>\/<session-id>\.jsonl/);
});

test('make-manual-config without --fixtures keeps the old config and prompt', (t) => {
  const out = mkdtempSync(join(tmpdir(), 'crashpilot-cfg-'));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  mkdirSync(join(out, 'o'), { recursive: true });
  const run = spawnSync(process.execPath, [configMaker, join(out, 'o')], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const mcp = JSON.parse(readFileSync(join(out, 'o', 'mcp.json'), 'utf8'));
  assert.equal(mcp.mcpServers.fakefirebase.env, undefined);
  assert.match(run.stdout, /crashlytics_get_issue exactly once/);
});

test('make-manual-config rejects a --fixtures dir that does not exist', () => {
  const run = spawnSync(
    process.execPath,
    [configMaker, join(tmpdir(), 'crashpilot-cfg-x'), '--fixtures', join(tmpdir(), 'crashpilot-no-such-dir')],
    { encoding: 'utf8' },
  );
  assert.equal(run.status, 2);
});

const hookCli = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'redact-hook-cli.js');
const MALFORMED = { CRASHPILOT_FAKE_MALFORMED: '1' };
const forbiddenRca = parseForbidList(readFileSync(join(rcaFixtures, 'forbidden.txt'), 'utf8'));

// The reply is kept as JSON text: re-serialising a reply nested thousands of levels deep is itself fragile.
function callToolRaw(tool, env) {
  const request = JSON.stringify({ jsonrpc: '2.0', ...callTool(1, tool) });
  const { stdout, status } = spawnSync(process.execPath, [server], {
    input: request, encoding: 'utf8', env: { ...process.env, CRASHPILOT_FAKE_FIXTURES: '', ...env },
  });
  assert.equal(status, 0);
  const line = stdout.trim();
  return line.slice(line.indexOf('"result":') + '"result":'.length, -1);
}

function runHookOn(tool, resultJson) {
  const input = `{"tool_name":"mcp__fakefirebase__${tool}","tool_input":{},"tool_response":${resultJson}}`;
  return spawnSync(process.execPath, [hookCli], { input, encoding: 'utf8' });
}

test('CRASHPILOT_FAKE_MALFORMED keeps the fixture text in the reply and adds a part the redactor cannot walk', () => {
  const raw = callToolRaw('crashlytics_get_issue', MALFORMED);
  assert.match(raw, /^\{"content":\[\{"type":"text","text":"[^"]*user-8812/);
  assert.ok(raw.includes('"structuredContent":{"nested":[[[[['), 'the unwalkable part must be in the reply');
  assert.ok(raw.length > 10_000);
});

test('without CRASHPILOT_FAKE_MALFORMED the reply is exactly one text block', () => {
  const [reply] = exchange([callTool(1, 'crashlytics_get_issue')]);
  assert.deepEqual(Object.keys(reply.result), ['content']);
  assert.equal(reply.result.content.length, 1);
});

const WITHHELD_RESULT = { content: [{ type: 'text', text: WITHHELD }] };

test('the real hook CLI withholds a malformed reply and no forbidden value reaches stdout', () => {
  const env = { ...MALFORMED, CRASHPILOT_FAKE_FIXTURES: rcaFixtures };
  const raw = callToolRaw('crashlytics_list_events', env);
  assert.ok(forbiddenRca.some((value) => raw.includes(value)), 'the malformed reply must carry the synthetic PII');
  const run = runHookOn('crashlytics_list_events', raw);
  assert.equal(run.status, 0);
  assert.deepEqual(JSON.parse(run.stdout).hookSpecificOutput.updatedToolOutput, WITHHELD_RESULT);
  assert.match(run.stderr, /redaction failed \(RangeError\)/);
  for (const value of forbiddenRca) assert.ok(!run.stdout.includes(value), `leaked ${value}`);
});

test('the real hook CLI withholds the default malformed reply', () => {
  const raw = callToolRaw('crashlytics_get_issue', MALFORMED);
  assert.ok(FORBIDDEN.every((value) => raw.includes(value)), 'the malformed reply must carry the synthetic PII');
  const run = runHookOn('crashlytics_get_issue', raw);
  assert.deepEqual(JSON.parse(run.stdout).hookSpecificOutput.updatedToolOutput, WITHHELD_RESULT);
  for (const value of FORBIDDEN) assert.ok(!run.stdout.includes(value), `leaked ${value}`);
});

test('the same hook redacts, and does not withhold, the well-formed reply', () => {
  const run = runHookOn('crashlytics_get_issue', callToolRaw('crashlytics_get_issue', {}));
  assert.ok(!run.stdout.includes('withheld'));
  assert.match(run.stdout, /\[REDACTED\]/);
});

const iosFixtures = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'ios-swift-trap');

// Each of the three events carries both identifiers; one masked hit would not prove the others are.
function assertAllIdentifiersMasked(source, text) {
  const valueLines = /^  (installationUuid|crashlyticsSessionId): \|\n {4}(\S+)$/gm;
  const raw = [...source.matchAll(valueLines)].map((m) => m[2]);
  assert.equal(raw.length, 6);
  // A session id legitimately stays inside the resource names, so only its own value line must be gone.
  for (const value of raw) assert.ok(!text.split('\n').includes(`    ${value}`), `${value} leaked as a value line`);
  assert.equal([...text.matchAll(/^  (installationUuid|crashlyticsSessionId): \|\n {4}\[REDACTED\]$/gm)].length, 6);
  for (const uuid of raw.filter((value) => value.includes('-'))) assert.ok(!text.includes(uuid), `${uuid} leaked`);
}

test('the iOS gate fixture is served through the real hook with identifiers masked and the iOS frame facts kept', () => {
  const raw = callToolRaw('crashlytics_list_events', { CRASHPILOT_FAKE_FIXTURES: iosFixtures });
  const run = runHookOn('crashlytics_list_events', raw);
  assert.equal(run.status, 0, run.stderr);
  const text = JSON.parse(run.stdout).hookSpecificOutput.updatedToolOutput.content[0].text;
  assert.ok(!text.includes('withheld'));
  assertAllIdentifiersMasked(readFileSync(join(iosFixtures, 'list_events.yaml.txt'), 'utf8'), text);
  for (const kept of ['CartViewModel.swift:11', '[DemoShop] CartViewModel.swift', 'SIGTRAP', '6931204857710293846']) {
    assert.ok(text.includes(kept), `${kept} was lost`);
  }
  assert.match(text, /\/events\/[0-9a-f]{32}_\d{19}$/m);
  const names = text.match(/^- name: .*$/gm);
  assert.equal(names.length, 3);
  for (const line of names) assert.match(line, /\/events\/[0-9a-f]{32}_\d{19}$/);
});

function makeConfig(t, args) {
  const out = mkdtempSync(join(tmpdir(), 'crashpilot-cfg-'));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const run = spawnSync(process.execPath, [configMaker, join(out, 'o'), ...args], { encoding: 'utf8' });
  const mcpPath = join(out, 'o', 'mcp.json');
  return { run, mcp: run.status === 0 ? JSON.parse(readFileSync(mcpPath, 'utf8')) : undefined };
}

test('make-manual-config --malformed sets the malformed env and prints the WITHHELD verify hint', (t) => {
  const { run, mcp } = makeConfig(t, ['--malformed']);
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(mcp.mcpServers.fakefirebase.env, { CRASHPILOT_FAKE_MALFORMED: '1' });
  assert.match(run.stdout, /withheld/i);
  assert.match(run.stdout, /verify-real-transcript\.js <transcript\.jsonl> --forbid .*forbidden\.txt/);
  assert.match(run.stdout, /--plugin-dir/);
});

test('make-manual-config --malformed combines with --fixtures in either order', (t) => {
  const fixtures = makeFixturesDir(t);
  for (const args of [['--malformed', '--fixtures', fixtures], ['--fixtures', fixtures, '--malformed']]) {
    const { run, mcp } = makeConfig(t, args);
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(mcp.mcpServers.fakefirebase.env, { CRASHPILOT_FAKE_FIXTURES: fixtures, CRASHPILOT_FAKE_MALFORMED: '1' });
    assert.match(run.stdout, /crashlytics_list_events/);
  }
});

test('make-manual-config rejects unknown flags and a repeated flag', (t) => {
  for (const args of [['--bogus'], ['--malformed', '--malformed'], ['--fixtures']]) {
    assert.equal(makeConfig(t, args).run.status, 2, args.join(' '));
  }
});

test('make-manual-config without --malformed never sets the malformed env', (t) => {
  const { mcp } = makeConfig(t, ['--fixtures', rcaFixtures]);
  assert.equal(mcp.mcpServers.fakefirebase.env.CRASHPILOT_FAKE_MALFORMED, undefined);
});

const STRING = { type: 'string' };
const EXPECTED_SCHEMAS = {
  crashlytics_get_issue: {
    type: 'object', properties: { appId: STRING, issueId: STRING }, required: ['appId', 'issueId'], additionalProperties: false,
  },
  crashlytics_list_events: {
    type: 'object',
    properties: {
      appId: STRING,
      filter: {
        type: 'object',
        properties: { issueId: STRING, issueVariantId: STRING, intervalStartTime: STRING, intervalEndTime: STRING },
        additionalProperties: false,
      },
      pageSize: { type: 'integer' },
      filterExpression: STRING,
    },
    required: ['appId', 'filter'],
    additionalProperties: false,
  },
  crashlytics_batch_get_events: {
    type: 'object',
    properties: { appId: STRING, names: { type: 'array', items: STRING } },
    required: ['appId', 'names'],
    additionalProperties: false,
  },
};

const listedSchemas = (env) => Object.fromEntries(
  exchange([{ id: 1, method: 'tools/list' }], env)[0].result.tools.map((x) => [x.name, x.inputSchema]),
);

test('a fixtures dir advertises the real input schema of each tool, not an empty object', () => {
  assert.deepEqual(listedSchemas({ CRASHPILOT_FAKE_FIXTURES: rcaFixtures }), EXPECTED_SCHEMAS);
});

test('the default single-tool mode advertises the get_issue schema', () => {
  assert.deepEqual(listedSchemas(), { crashlytics_get_issue: EXPECTED_SCHEMAS.crashlytics_get_issue });
});

const fixturesEnv = { CRASHPILOT_FAKE_FIXTURES: rcaFixtures };
const invalidText = (reply) => {
  assert.equal(reply.result.isError, true);
  assert.equal(reply.result.content.length, 1);
  return reply.result.content[0].text;
};

test('a call with no arguments is rejected with the first missing required field', () => {
  const [bare, empty] = exchange([{ id: 1, method: 'tools/call', params: { name: 'crashlytics_get_issue' } }, callTool(2, 'crashlytics_get_issue', {})]);
  assert.equal(invalidText(bare), 'Invalid arguments: appId is required');
  assert.equal(invalidText(empty), 'Invalid arguments: appId is required');
  const [events] = exchange([callTool(3, 'crashlytics_list_events', {})], fixturesEnv);
  assert.equal(invalidText(events), 'Invalid arguments: appId is required');
});

test('a missing second required field is named', () => {
  const [reply] = exchange([callTool(1, 'crashlytics_get_issue', { appId: APP_ID })]);
  assert.equal(invalidText(reply), 'Invalid arguments: issueId is required');
  const [events] = exchange([callTool(2, 'crashlytics_list_events', { appId: APP_ID })], fixturesEnv);
  assert.equal(invalidText(events), 'Invalid arguments: filter is required');
});

test('filter as a string is rejected as not an object, and the value is never echoed', () => {
  const args = { appId: APP_ID, filter: 'issueId = secret-value-123' };
  const [reply] = exchange([callTool(1, 'crashlytics_list_events', args)], fixturesEnv);
  const text = invalidText(reply);
  assert.equal(text, 'Invalid arguments: filter must be object');
  assert.ok(!text.includes('secret-value-123'));
});

test('pageSize as a string is rejected as not an integer', () => {
  const args = { ...VALID_ARGS.crashlytics_list_events, pageSize: '5' };
  const [reply] = exchange([callTool(1, 'crashlytics_list_events', args)], fixturesEnv);
  assert.equal(invalidText(reply), 'Invalid arguments: pageSize must be integer');
  const [fraction] = exchange([callTool(2, 'crashlytics_list_events', { ...args, pageSize: 5.5 })], fixturesEnv);
  assert.equal(invalidText(fraction), 'Invalid arguments: pageSize must be integer');
});

test('a nested filter field of the wrong type is named with its path', () => {
  const args = { appId: APP_ID, filter: { issueId: 42 } };
  const [reply] = exchange([callTool(1, 'crashlytics_list_events', args)], fixturesEnv);
  assert.equal(invalidText(reply), 'Invalid arguments: filter.issueId must be string');
});

test('names must be an array of strings', () => {
  const [notArray] = exchange([callTool(1, 'crashlytics_batch_get_events', { appId: APP_ID, names: 'x' })], fixturesEnv);
  assert.equal(invalidText(notArray), 'Invalid arguments: names must be array');
  const [badItem] = exchange([callTool(2, 'crashlytics_batch_get_events', { appId: APP_ID, names: ['ok', 7] })], fixturesEnv);
  assert.equal(invalidText(badItem), 'Invalid arguments: names[1] must be string');
});

test('a property the schema does not declare is rejected, and arguments must be an object', () => {
  const [extra] = exchange([callTool(1, 'crashlytics_get_issue', { ...VALID_ARGS.crashlytics_get_issue, pageSize: 1 })]);
  assert.equal(invalidText(extra), 'Invalid arguments: pageSize is not allowed');
  const [list] = exchange([callTool(2, 'crashlytics_get_issue', ['x'])]);
  assert.equal(invalidText(list), 'Invalid arguments: arguments must be object');
});

test('an argument named like an Object.prototype member is not allowed, not silently accepted', () => {
  const args = { ...VALID_ARGS.crashlytics_get_issue, constructor: 1 };
  assert.equal(invalidText(exchange([callTool(1, 'crashlytics_get_issue', args)])[0]), 'Invalid arguments: constructor is not allowed');
  const nested = { appId: APP_ID, filter: { toString: 'x' } };
  assert.equal(invalidText(exchange([callTool(2, 'crashlytics_list_events', nested)], fixturesEnv)[0]), 'Invalid arguments: filter.toString is not allowed');
});

test('make-manual-config rejects --malformed together with --oversize', (t) => {
  assert.equal(makeConfig(t, ['--fixtures', rcaFixtures, '--malformed', '--oversize']).run.status, 2);
});

test('make-manual-config --oversize expects a spill read or a guard denial and mentions the NOTE line', (t) => {
  const { run } = makeConfig(t, ['--fixtures', rcaFixtures, '--oversize']);
  assert.match(run.stdout, /at least 1 spill read or guard denial/);
  assert.match(run.stdout, /NOTE/);
});

test('the real-model prompts of make-manual-config and hook.e2e share the synthetic ids from one module', (t) => {
  const ids = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'e2e', 'synthetic-ids.js'), 'utf8');
  assert.ok(ids.includes(APP_ID) && ids.includes(ISSUE_ID));
  const { run } = makeConfig(t, []);
  assert.ok(run.stdout.includes(APP_ID) && run.stdout.includes(ISSUE_ID));
  for (const file of ['hook.e2e.js', 'make-manual-config.js']) {
    const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'e2e', file), 'utf8');
    assert.match(source, /from '\.\/synthetic-ids\.js'/, file);
    assert.ok(!source.includes(APP_ID), `${file} must not repeat the id`);
  }
});

test('a valid call of every tool returns its fixture text and no error flag', () => {
  const replies = exchange(Object.keys(FILE_OF).map((name, i) => callTool(i + 1, name)), fixturesEnv);
  Object.values(FILE_OF).forEach((file, i) => {
    assert.equal(replies[i].result.isError, undefined);
    assert.equal(replies[i].result.content[0].text, readFileSync(join(rcaFixtures, file), 'utf8'));
  });
});

const OVERSIZE = { CRASHPILOT_FAKE_FIXTURES: rcaFixtures, CRASHPILOT_FAKE_OVERSIZE: '1' };
const OVERSIZE_MIN = 150_000;

test('CRASHPILOT_FAKE_OVERSIZE makes list_events return its fixture repeated past 150000 characters', () => {
  const [reply] = exchange([callTool(1, 'crashlytics_list_events')], OVERSIZE);
  const text = reply.result.content[0].text;
  const fixtureText = readFileSync(join(rcaFixtures, 'list_events.yaml.txt'), 'utf8');
  assert.ok(text.length >= OVERSIZE_MIN, `length ${text.length}`);
  assert.ok(text.startsWith(fixtureText));
  assert.ok(text.includes('\n# copy 2\n'));
  assert.ok(text.length - fixtureText.length < OVERSIZE_MIN, 'stops at the first copy that crosses the limit');
});

test('oversize mode leaves the other tools at their normal size', () => {
  const [issue, batch] = exchange([callTool(1, 'crashlytics_get_issue'), callTool(2, 'crashlytics_batch_get_events')], OVERSIZE);
  assert.equal(issue.result.content[0].text, readFileSync(join(rcaFixtures, 'get_issue.yaml.txt'), 'utf8'));
  assert.equal(batch.result.content[0].text, readFileSync(join(rcaFixtures, 'batch_get_events.yaml.txt'), 'utf8'));
});

test('oversize mode keeps validating the arguments', () => {
  const [reply] = exchange([callTool(1, 'crashlytics_list_events', {})], OVERSIZE);
  assert.equal(invalidText(reply), 'Invalid arguments: appId is required');
});

test('CRASHPILOT_FAKE_OVERSIZE without a fixtures dir fails startup loudly', () => {
  const { status, stderr } = spawnSync(process.execPath, [server], {
    input: '', encoding: 'utf8', env: { ...process.env, CRASHPILOT_FAKE_FIXTURES: '', CRASHPILOT_FAKE_OVERSIZE: '1' },
  });
  assert.notEqual(status, 0);
  assert.match(stderr, /CRASHPILOT_FAKE_OVERSIZE/);
});

test('make-manual-config --oversize sets the env and prints the spill expectations', (t) => {
  const { run, mcp } = makeConfig(t, ['--fixtures', rcaFixtures, '--oversize']);
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(mcp.mcpServers.fakefirebase.env, { CRASHPILOT_FAKE_FIXTURES: rcaFixtures, CRASHPILOT_FAKE_OVERSIZE: '1' });
  assert.match(run.stdout, /spill/i);
  assert.match(run.stdout, /read-spill\.js/);
  assert.match(run.stdout, /verify-real-transcript\.js <transcript\.jsonl> --forbid .*forbidden\.txt/);
});

test('make-manual-config --oversize without --fixtures is rejected, and no oversize env is set otherwise', (t) => {
  assert.equal(makeConfig(t, ['--oversize']).run.status, 2);
  assert.equal(makeConfig(t, ['--fixtures', rcaFixtures]).mcp.mcpServers.fakefirebase.env.CRASHPILOT_FAKE_OVERSIZE, undefined);
});
