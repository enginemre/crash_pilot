import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, copyFileSync, readFileSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const server = join(dirname(fileURLToPath(import.meta.url)), 'e2e', 'fake-crashlytics-mcp.js');

function exchange(requests, env = {}) {
  const input = requests.map((r) => (typeof r === 'string' ? r : JSON.stringify({ jsonrpc: '2.0', ...r }))).join('\n');
  const { stdout, status } = spawnSync(process.execPath, [server], {
    input, encoding: 'utf8', env: { ...process.env, CRASHPILOT_FAKE_FIXTURES: '', ...env },
  });
  assert.equal(status, 0);
  return stdout.split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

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
  const [reply] = exchange([{ id: 4, method: 'tools/call', params: { name: 'crashlytics_get_issue' } }]);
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
    const requests = Object.keys(FILE_OF).map((name, i) => ({ id: i + 1, method: 'tools/call', params: { name } }));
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
    { id: 2, method: 'tools/call', params: { name: 'crashlytics_batch_get_events' } },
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
