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

test('the read cap is 16 MiB', () => {
  assert.equal(stdin.MAX_INPUT_BYTES, 16 * 1024 * 1024);
});

test('the CLI answers stdin above the read cap with the constant-size unknown-shape output', () => {
  const big = hookInput([{ type: 'text', text: `${PII_YAML}${'a'.repeat(16 * 1024 * 1024)}` }]);
  const result = spawnSync(process.execPath, [cliPath], { input: big, encoding: 'utf8', maxBuffer: 64 << 20 });
  assert.equal(result.status, 0);
  assert.ok(result.stdout.length < 1024, `${result.stdout.length} bytes of output`);
  assertUnknownShape(JSON.parse(result.stdout));
  assert.match(result.stderr, /stdin exceeds/);
});

test('the read cap shrinks with the V8 heap limit and never exceeds 16 MiB', () => {
  const MiB = 1024 * 1024;
  assert.equal(stdin.readCapBytes(4192 * MiB), 16 * MiB);
  assert.equal(stdin.readCapBytes(1600 * MiB), 16 * MiB);
  assert.equal(stdin.readCapBytes(608 * MiB), Math.floor(544 * MiB / 96));
  assert.equal(stdin.readCapBytes(352 * MiB), 3 * MiB);
  assert.equal(stdin.readCapBytes(160 * MiB), 1 * MiB);
  assert.equal(stdin.readCapBytes(32 * MiB), 0);
});

test('a small heap limit lowers the cap so an adversarial input is withheld instead of crashing the hook', () => {
  // About 15 MiB of empty objects: at a 256 MB heap the main thread ran out of memory parsing it.
  const input = `{"tool_name":"mcp__x__crashlytics_get_issue","tool_response":[${Array(5_000_000).fill('{}').join(',')}]}`;
  const result = spawnSync(process.execPath, [cliPath], {
    input, encoding: 'utf8', maxBuffer: 1 << 20, env: { ...process.env, NODE_OPTIONS: '--max-old-space-size=256' },
  });
  assert.equal(result.status, 0, result.stderr.slice(-300));
  assert.ok(result.stdout.length > 0 && result.stdout.length < 1024, `${result.stdout.length} bytes of output`);
  assertUnknownShape(JSON.parse(result.stdout));
});

test('withholding a flood of blocks falls back to the unknown shape instead of one block per block', async () => {
  const flood = Array.from({ length: 5000 }, () => ({ type: 't' }));
  const { chunks } = await captureMain({ readInput: () => hookInput(flood), redact: () => { throw new Error('boom'); } });
  assert.equal(chunks.length, 1);
  assert.ok(chunks[0].length < 1024, `${chunks[0].length} bytes of output`);
  assertUnknownShape(JSON.parse(chunks[0]));
});

test('an output that cannot be serialised falls back to the unknown shape', async () => {
  const unserialisable = { toJSON() { throw new RangeError('Invalid string length'); } };
  const { chunks } = await captureMain({
    readInput: () => hookInput([{ type: 'text', text: PII_YAML }]),
    redact: () => ({ value: unserialisable, count: 1 }),
  });
  assert.equal(chunks.length, 1);
  assertUnknownShape(JSON.parse(chunks[0]));
});

function blockFlood(text) {
  const block = JSON.stringify({ type: 'text', text });
  const count = Math.floor((stdin.MAX_INPUT_BYTES - 4096) / (block.length + 1));
  return hookInput(Array.from({ length: count }, () => ({ type: 'text', text })));
}

test('the CLI keeps the output bounded for a PII block flood just under the read cap', () => {
  const input = blockFlood('a@b.co');
  const result = spawnSync(process.execPath, [cliPath], { input, encoding: 'utf8', maxBuffer: 256 << 20 });
  assert.equal(result.status, 0);
  assert.ok(result.stdout.length > 0, 'empty stdout');
  assert.ok(result.stdout.length < 2 * input.length, `${result.stdout.length} bytes for ${input.length}`);
  assert.ok(!result.stdout.includes('a@b.co'));
});

test('the CLI withholds a block flood whose redaction fails with a bounded output', () => {
  const input = blockFlood('a@b.co');
  const result = spawnSync(process.execPath, [cliPath], {
    input, encoding: 'utf8', maxBuffer: 256 << 20, env: { ...process.env, CRASHPILOT_HOOK_BUDGET_MS: '1' },
  });
  assert.equal(result.status, 0);
  assert.ok(result.stdout.length > 0 && result.stdout.length < 1024, `${result.stdout.length} bytes of output`);
  assertUnknownShape(JSON.parse(result.stdout));
});

test('a redaction never starts once the deadline has passed', async () => {
  let redactCalls = 0;
  const { chunks } = await captureMain({
    readInput: () => new Promise((resolve) => { setTimeout(() => resolve(hookInput([{ type: 'text', text: PII_YAML }])), 200); }),
    redact: () => { redactCalls++; return new Promise(() => {}); },
    deadlineMs: 50,
  });
  await sleep(400);
  assert.equal(chunks.length, 1);
  assert.equal(redactCalls, 0);
});

test('a read that ends too close to the deadline is withheld without parsing or redaction', async () => {
  let redactCalls = 0;
  const { chunks, stderr } = await captureMain({
    readInput: () => new Promise((resolve) => { setTimeout(() => resolve(hookInput([{ type: 'text', text: PII_YAML }])), 185); }),
    redact: () => { redactCalls++; return { value: null, count: 0 }; },
    deadlineMs: 200,
  });
  assert.equal(chunks.length, 1);
  assertUnknownShape(JSON.parse(chunks[0]));
  assert.equal(redactCalls, 0);
  assert.match(stderr, /too close to the deadline/);
});

test('redactWithinBudget rejects an already aborted signal without redacting', async () => {
  const controller = new AbortController();
  controller.abort();
  let called = false;
  await assert.rejects(budget.redactWithinBudget('x', {
    redact: () => { called = true; return { value: 'x', count: 0 }; }, budgetMs: 1000, signal: controller.signal,
  }));
  assert.equal(called, false);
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

test('the worker sends no value back when nothing was masked', async () => {
  const result = await redactInWorker([{ type: 'text', text: 'NullPointerException at Foo.kt:12' }]);
  assert.equal(result.count, 0);
  assert.equal(result.value, undefined);
});
