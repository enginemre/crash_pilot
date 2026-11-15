import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { main, redactInWorker, WITHHELD } from '../scripts/redact-hook.js';
import * as budget from '../scripts/lib/redact-budget.js';
import * as stdin from '../scripts/lib/hook-stdin.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const cliPath = join(root, 'scripts', 'redact-hook-cli.js');
const PII_YAML = 'user: |\n  id: u-1\n';
const limitsWorker = new URL('./fixtures/hook/limits-worker.js', import.meta.url);
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

function hookInput(toolResponse) {
  return JSON.stringify({ tool_name: 'mcp__firebase__crashlytics_get_issue', tool_input: {}, tool_response: toolResponse });
}

async function quietly(fn) {
  const original = process.stderr.write;
  const chunks = [];
  process.stderr.write = (chunk) => { chunks.push(String(chunk)); return true; };
  try {
    return { value: await fn(), stderr: chunks.join('') };
  } finally {
    process.stderr.write = original;
  }
}

async function captureMain(options) {
  const chunks = [];
  const { stderr } = await quietly(() => main({ ...options, write: (chunk) => chunks.push(chunk) }));
  return { chunks, stderr };
}

function assertUnknownShape(output) {
  assert.equal(output.hookSpecificOutput.updatedToolOutput, WITHHELD);
  assert.equal(output.decision, 'block');
  assert.equal(output.continue, false);
}

test('the worker promise settles once, even when the worker exits after its result', async () => {
  const controller = new AbortController();
  const { signal } = controller;
  let removals = 0;
  const remove = signal.removeEventListener.bind(signal);
  signal.removeEventListener = (...args) => { removals++; return remove(...args); };
  const result = await redactInWorker([{ type: 'text', text: PII_YAML }], signal);
  assert.ok(!JSON.stringify(result.value).includes('u-1'));
  await sleep(300);
  assert.equal(removals, 1);
});

test('the redaction worker runs with a bounded heap', async () => {
  const { value } = await redactInWorker('x', undefined, limitsWorker);
  assert.equal(value.maxOldGenerationSizeMb, budget.WORKER_RESOURCE_LIMITS.maxOldGenerationSizeMb);
  assert.ok(budget.WORKER_RESOURCE_LIMITS.maxOldGenerationSizeMb > 0);
});

test('stdin above the size cap is rejected while it is read', async () => {
  let pulled = 0;
  const source = Readable.from((function* chunks() {
    for (let i = 0; i < 100; i++) { pulled++; yield Buffer.alloc(10, 'a'); }
  })());
  await assert.rejects(stdin.readStdin({ stream: source, maxBytes: 25 }), stdin.InputTooLargeError);
  assert.ok(pulled < 10, `read ${pulled} chunks`);
  assert.equal(await stdin.readStdin({ stream: Readable.from([Buffer.from('{"a":'), Buffer.from('1}')]), maxBytes: 25 }), '{"a":1}');
});

test('an input above the redaction cap is withheld in its own shape without redaction', async () => {
  let redacted = false;
  const { chunks, stderr } = await captureMain({
    readInput: () => hookInput([{ type: 'text', text: `${PII_YAML}${'a'.repeat(200)}` }]),
    redact: () => { redacted = true; return { value: null, count: 0 }; },
    maxRedactBytes: 100,
  });
  assert.equal(chunks.length, 1);
  const output = JSON.parse(chunks[0]);
  assert.deepEqual(output.hookSpecificOutput.updatedToolOutput, [{ type: 'text', text: WITHHELD }]);
  assert.equal(output.decision, undefined);
  assert.equal(redacted, false);
  assert.match(stderr, /exceeds/);
});

test('the redaction cap sits below the read cap', () => {
  assert.ok(budget.MAX_REDACT_BYTES >= 16 * 1024 * 1024);
  assert.ok(budget.MAX_REDACT_BYTES < stdin.MAX_INPUT_BYTES);
});

test('the CLI withholds an input above the redaction cap in its own shape', () => {
  const big = hookInput([{ type: 'text', text: `${PII_YAML}${'a'.repeat(budget.MAX_REDACT_BYTES)}` }]);
  const result = spawnSync(process.execPath, [cliPath], { input: big, encoding: 'utf8', maxBuffer: 1 << 20 });
  assert.equal(result.status, 0);
  assert.deepEqual(JSON.parse(result.stdout).hookSpecificOutput.updatedToolOutput, [{ type: 'text', text: WITHHELD }]);
  assert.match(result.stderr, /exceeds/);
});

test('the CLI withholds an input above the read cap as an unknown shape without parsing it', () => {
  const big = hookInput([{ type: 'text', text: `${PII_YAML}${'a'.repeat(stdin.MAX_INPUT_BYTES)}` }]);
  const result = spawnSync(process.execPath, [cliPath], { input: big, encoding: 'utf8', maxBuffer: 1 << 20 });
  assert.equal(result.status, 0);
  assertUnknownShape(JSON.parse(result.stdout));
  assert.match(result.stderr, /stdin exceeds/);
  assert.ok(!result.stdout.includes('u-1'));
});

test('a stalled stdin read is withheld at the hook deadline with one write', async () => {
  let readSignal;
  const started = performance.now();
  const { chunks, stderr } = await captureMain({
    readInput: ({ signal }) => { readSignal = signal; return new Promise(() => {}); },
    deadlineMs: 100,
  });
  assert.ok(performance.now() - started < 2000);
  assert.equal(chunks.length, 1);
  assertUnknownShape(JSON.parse(chunks[0]));
  assert.equal(readSignal.aborted, true);
  assert.match(stderr, /deadline/);
});

test('a parsed input whose redaction outlives the deadline is withheld in its shape, once', async () => {
  let redactSignal;
  const late = (value, signal) => {
    redactSignal = signal;
    return new Promise((resolve) => { setTimeout(() => resolve({ value, count: 1 }), 300); });
  };
  const { chunks } = await captureMain({
    readInput: () => hookInput([{ type: 'text', text: PII_YAML }]),
    redact: late,
    budgetMs: 10_000,
    deadlineMs: 100,
  });
  await sleep(400);
  assert.equal(chunks.length, 1);
  assert.deepEqual(JSON.parse(chunks[0]).hookSpecificOutput.updatedToolOutput, [{ type: 'text', text: WITHHELD }]);
  assert.equal(redactSignal.aborted, true);
});

test('the deadline sits between the redaction budget and the hook timeout and can only be lowered', () => {
  const hooks = JSON.parse(readFileSync(join(root, 'hooks', 'hooks.json'), 'utf8'));
  const timeoutMs = hooks.hooks.PostToolUse[0].hooks[0].timeout * 1000;
  assert.ok(budget.DEFAULT_BUDGET_MS < budget.DEFAULT_DEADLINE_MS);
  assert.ok(budget.DEFAULT_DEADLINE_MS < timeoutMs);
  assert.equal(budget.hookDeadlineMs({}), budget.DEFAULT_DEADLINE_MS);
  assert.equal(budget.hookDeadlineMs({ CRASHPILOT_HOOK_DEADLINE_MS: '300' }), 300);
  for (const raw of ['60000', 'abc', '0', '-5']) {
    assert.equal(budget.hookDeadlineMs({ CRASHPILOT_HOOK_DEADLINE_MS: raw }), budget.DEFAULT_DEADLINE_MS, raw);
  }
});

test('the CLI exits on its own with the withheld output when stdin never closes', async () => {
  const child = spawn(process.execPath, [cliPath], {
    env: { ...process.env, CRASHPILOT_HOOK_DEADLINE_MS: '300' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stdin.write('{"tool_response": "partial');
  const started = performance.now();
  const code = await Promise.race([
    new Promise((resolve) => { child.on('exit', resolve); }),
    sleep(8000).then(() => 'hung'),
  ]);
  if (code === 'hung') child.kill('SIGKILL');
  assert.equal(code, 0);
  assert.ok(performance.now() - started < 8000);
  assertUnknownShape(JSON.parse(stdout));
});
