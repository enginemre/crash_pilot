import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const server = join(dirname(fileURLToPath(import.meta.url)), 'e2e', 'fake-crashlytics-mcp.js');

function exchange(requests) {
  const input = requests.map((r) => (typeof r === 'string' ? r : JSON.stringify({ jsonrpc: '2.0', ...r }))).join('\n');
  const { stdout, status } = spawnSync(process.execPath, [server], { input, encoding: 'utf8' });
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
