import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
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

test('the read cap follows the old-generation limit and never exceeds 16 MiB', () => {
  const MiB = 1024 * 1024;
  assert.equal(stdin.readCapBytes(4192 * MiB, 32), 16 * MiB);
  assert.equal(stdin.readCapBytes(1120 * MiB, 32), Math.floor(1000 * MiB / 64));
  assert.equal(stdin.readCapBytes(1144 * MiB, 32), 16 * MiB);
  assert.equal(stdin.readCapBytes(352 * MiB, 32), Math.floor(232 * MiB / 64));
  assert.equal(stdin.readCapBytes(128 * MiB, 32), MiB / 8);
  assert.equal(stdin.readCapBytes(112 * MiB, 32), 0);
  // `--max-semi-space-size=64` grows the young generation, not the room for the parsed input.
  assert.equal(stdin.readCapBytes(224 * MiB, 64), MiB / 8);
});

test('the semi-space size is read from the node flags', () => {
  assert.equal(stdin.semiSpaceMiB(''), 64);
  assert.equal(stdin.semiSpaceMiB('--max-old-space-size=32 --max-semi-space-size=64'), 64);
  assert.equal(stdin.semiSpaceMiB('--max_semi_space_size=16 --max-semi-space-size 8'), 8);
});

test('the semi-space size mirrors V8: rounded up to a power of two, 0 means the default, a negative value is ignored', () => {
  const cases = [
    ['--max-semi-space-size=1', 1], ['--max-semi-space-size=3', 4], ['--max-semi-space-size=33', 64],
    ['--max-semi-space-size=100', 128], ['--max-semi-space-size=129', 256], ['--max-semi-space-size=513', 1024],
    ['--max-semi-space-size=1000', 1024], ['--max-semi-space-size 100', 128], ['--max-semi-space-size=0', 64],
    ['--max-semi-space-size=64 --max-semi-space-size=0', 64], ['--max-semi-space-size=64 --max-semi-space-size=-5', 64],
    ['--max-semi-space-size=abc', 64], ['--max-semi-space-size=64 --max-semi-space-size=1.5', 64],
  ];
  for (const [flags, expected] of cases) assert.equal(stdin.semiSpaceMiB(flags), expected, flags);
});

function childHeap(execArgv, nodeOptions) {
  const probe = `import('${pathToFileURL(join(root, 'scripts', 'lib', 'hook-stdin.js')).href}').then((m) => console.log(JSON.stringify({ limit: require('node:v8').getHeapStatistics().heap_size_limit, semi: m.semiSpaceMiB() })))`;
  const out = spawnSync(process.execPath, [...execArgv, '-e', probe], { encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: nodeOptions } });
  return JSON.parse(out.stdout);
}

// The default differs by Node version (16 MiB on Node 20 and 22, 64 on 24, 32 on 26), so a default is never smaller
// than what V8 reserves, and a flag value matches it exactly.
test('the parsed semi-space size is never smaller than the young generation V8 actually reserves', () => {
  const MiB = 1024 * 1024;
  const old32 = ['--max-old-space-size=32'];
  const cases = [
    [old32, '--max-semi-space-size=0'], [old32, '--max-semi-space-size=33'], [old32, '--max-semi-space-size=100'],
    [old32, '--max-semi-space-size=129'], [old32, '--max-semi-space-size=513'], [old32, '--max-semi-space-size=1000'],
    [old32, '--max-semi-space-size=64 --max-semi-space-size=0'], [old32, '--max-semi-space-size=64 --max-semi-space-size=-5'],
    // A command-line flag wins over NODE_OPTIONS.
    [[...old32, '--max-semi-space-size=1'], '--max-semi-space-size=64'],
    [[...old32, '--max-semi-space-size=64'], '--max-semi-space-size=1'],
    // Node strips double quotes anywhere in NODE_OPTIONS.
    [old32, '"--max-semi-space-size=100"'], [old32, '--max-semi-space-size="100"'], [old32, '--max-semi-space-size=1""00'],
  ];
  for (const [execArgv, nodeOptions] of cases) {
    const { limit, semi } = childHeap(execArgv, nodeOptions);
    const label = `${execArgv.join(' ')} NODE_OPTIONS=${nodeOptions}: semi ${semi}`;
    assert.ok(limit <= (32 + 3 * semi) * MiB, `${label} is smaller than V8's ${(limit / MiB - 32) / 3}`);
    if (semi !== 64) assert.equal(limit, (32 + 3 * semi) * MiB, label);
  }
});

function childReadCap(nodeOptions) {
  const probe = `import('${pathToFileURL(join(root, 'scripts', 'lib', 'hook-stdin.js')).href}').then((m) => console.log(m.readCapBytes()))`;
  const out = spawnSync(process.execPath, ['-e', probe], { encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: nodeOptions } });
  return Number(out.stdout);
}

// An array of `unit` values with one email at the end, about `bytes` long: the shapes that ran the hook out of memory.
function filledWithEmail(bytes, unit = '{}', email = '"a@b.co"') {
  const head = '{"tool_name":"mcp__x__crashlytics_get_issue","tool_response":[';
  const tail = `${email}]}`;
  const count = Math.max(0, Math.floor((bytes - head.length - tail.length - 16) / (unit.length + 1)));
  return `${head}${`${unit},`.repeat(count)}${tail}`;
}

const ADVERSARIAL_SHAPES = { emptyObjects: ['{}'], twoByte: ['{}', '"a@b.co €"'], nestedObjects: ['[{}]'] };

function assertWithheldOrRedacted(nodeOptions) {
  const cap = childReadCap(nodeOptions);
  for (const [name, [unit, email]] of Object.entries(ADVERSARIAL_SHAPES)) {
    const input = filledWithEmail(Math.max(cap, 64), unit, email);
    const result = spawnSync(process.execPath, [cliPath], { input, encoding: 'utf8', maxBuffer: 64 << 20, env: { ...process.env, NODE_OPTIONS: nodeOptions } });
    const label = `${nodeOptions} cap ${cap} ${name}`;
    assert.equal(result.status, 0, `${label}: ${result.stderr.slice(-200)}`);
    assert.ok(result.stdout.length > 0, `${label}: empty stdout`);
    assert.ok(result.stdout.length <= 2 * input.length + 1024, `${label}: ${result.stdout.length} bytes for ${input.length}`);
    assert.ok(!result.stdout.includes('a@b.co'), label);
  }
}

test('tiny or inflated heaps withhold adversarial input just below the cap instead of crashing', () => {
  for (const nodeOptions of ['--max-old-space-size=16', '--max-old-space-size=32', '--max-old-space-size=32 --max-semi-space-size=64']) {
    assertWithheldOrRedacted(nodeOptions);
  }
});

test('a semi-space flag that is not a power of two, or is 0, still withholds adversarial input just below the cap', () => {
  for (const semi of [0, 33, 100, 513, 1000]) assertWithheldOrRedacted(`--max-old-space-size=32 --max-semi-space-size=${semi}`);
  assertWithheldOrRedacted('--max-old-space-size=64 --max-semi-space-size=129');
});

test('a double-quoted semi-space flag in NODE_OPTIONS still withholds adversarial input just below the cap', () => {
  for (const nodeOptions of ['--max-old-space-size=32 "--max-semi-space-size=100"',
    '--max-old-space-size=32 "--max-semi-space-size=64"', '--max-old-space-size=32 --max-semi-space-size="64"',
    '"--max-semi-space-size=64" --max-old-space-size=64']) {
    assertWithheldOrRedacted(nodeOptions);
  }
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
    // No reserve, so the late read is parsed and only the aborted-signal guard can stop the redaction.
    syncReserveShare: 0,
  });
  await sleep(400);
  assert.equal(chunks.length, 1);
  assert.equal(redactCalls, 0);
});

test('redactInWorker rejects an already aborted signal without starting a worker', async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(redactInWorker('x', controller.signal, limitsWorker), { name: 'AbortedBeforeStartError' });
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
