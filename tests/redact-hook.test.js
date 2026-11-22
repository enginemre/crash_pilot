import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, existsSync, symlinkSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  run, main, describeShape, withholdToolResponse, hookBudgetMs, redactInWorker, WITHHELD,
} from '../scripts/redact-hook.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const cliPath = join(root, 'scripts', 'redact-hook-cli.js');
const PII_YAML = 'user: |\n  id: u-1\n';
const REDACTED_YAML = 'user: |\n  id: [REDACTED]\n';
const failingRedact = () => { throw new Error('boom'); };
const busyWorker = new URL('./fixtures/hook/busy-worker.js', import.meta.url);

function runHook(stdin, env = {}, entry = cliPath) {
  return spawnSync(process.execPath, [entry], {
    input: stdin,
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
}

function hookInput(toolResponse) {
  return JSON.stringify({ tool_name: 'mcp__firebase__crashlytics_get_issue', tool_input: {}, tool_response: toolResponse });
}

function updatedOutput(result) {
  assert.equal(result.status, 0);
  return JSON.parse(result.stdout).hookSpecificOutput.updatedToolOutput;
}

async function captureMain(options) {
  const chunks = [];
  await main({ ...options, write: (chunk) => chunks.push(chunk) });
  return chunks;
}

async function captureStderr(fn) {
  const chunks = [];
  const original = process.stderr.write;
  process.stderr.write = (chunk) => { chunks.push(String(chunk)); return true; };
  try {
    const value = await fn();
    return { value, stderr: chunks.join('') };
  } finally {
    process.stderr.write = original;
  }
}

function assertUnknownShapeFailClosed(output) {
  assert.equal(output.hookSpecificOutput.hookEventName, 'PostToolUse');
  assert.equal(output.hookSpecificOutput.updatedToolOutput, WITHHELD);
  assert.equal(output.decision, 'block');
  assert.match(output.reason, /withheld/);
  assert.equal(output.continue, false);
  assert.match(output.stopReason, /withheld/);
}

test('redacts CallToolResult object', () => {
  const out = updatedOutput(runHook(hookInput({ content: [{ type: 'text', text: PII_YAML }] })));
  assert.equal(out.content[0].type, 'text');
  assert.equal(out.content[0].text, REDACTED_YAML);
});

test('redacts bare content array', () => {
  const out = updatedOutput(runHook(hookInput([{ type: 'text', text: PII_YAML }])));
  assert.ok(Array.isArray(out));
  assert.equal(out[0].type, 'text');
  assert.equal(out[0].text, REDACTED_YAML);
});

test('redacts plain string', () => {
  const out = updatedOutput(runHook(hookInput(PII_YAML)));
  assert.equal(out, REDACTED_YAML);
});

test('prints nothing when no PII', () => {
  const result = runHook(hookInput({ content: [{ type: 'text', text: 'NullPointerException at Foo.kt:12' }] }));
  assert.equal(result.status, 0);
  assert.equal(result.stdout, '');
});

test('fails closed for non-JSON stdin', () => {
  const result = runHook('not json at all');
  assert.equal(result.status, 0);
  assertUnknownShapeFailClosed(JSON.parse(result.stdout));
  assert.ok(result.stderr.includes('not JSON'));
});

test('fails closed when tool_response is missing', async () => {
  assertUnknownShapeFailClosed(await run({ tool_name: 'x' }));
});

test('withheld content-block array keeps every block as a bare text block', async () => {
  const input = [
    { type: 'text', text: PII_YAML, annotations: { audience: ['assistant'] } },
    { type: 'text', text: 'second jane.doe@example.com' },
  ];
  const output = await run({ tool_response: input }, { redact: failingRedact });
  const withheld = output.hookSpecificOutput.updatedToolOutput;
  assert.deepEqual(withheld, [{ type: 'text', text: WITHHELD }, { type: 'text', text: WITHHELD }]);
  assert.deepEqual(describeShape(withheld)['array(2)'].type, describeShape(input)['array(2)'].type);
  assert.equal(output.decision, undefined);
});

test('withheld blocks never carry original fields such as _meta', async () => {
  const input = [{ type: 'text', text: 'email: a@b.co', _meta: { email: 'leak@example.com' }, annotations: { note: 'leak-note' } }];
  const output = await run({ tool_response: input }, { redact: failingRedact });
  const serialised = JSON.stringify(output);
  for (const original of ['a@b.co', 'leak@example.com', 'leak-note', '_meta', 'annotations']) {
    assert.ok(!serialised.includes(original), original);
  }
});

test('withheld output turns a non-text block into a text block of the same position', () => {
  const input = [{ type: 'text', text: PII_YAML }, { type: 'image', data: 'dS0x', mimeType: 'image/png' }];
  const withheld = withholdToolResponse(input);
  assert.equal(withheld.length, 2);
  assert.deepEqual(withheld[1], { type: 'text', text: WITHHELD });
  assert.ok(!JSON.stringify(withheld).includes('dS0x'));
});

test('withheld CallToolResult keeps content and isError but drops data-bearing keys', async () => {
  const input = {
    content: [{ type: 'text', text: PII_YAML }],
    structuredContent: { email: 'jane.doe@example.com' },
    isError: false,
  };
  const output = await run({ tool_response: input }, { redact: failingRedact });
  const withheld = output.hookSpecificOutput.updatedToolOutput;
  assert.deepEqual(withheld, { content: [{ type: 'text', text: WITHHELD }], isError: false });
});

test('withheld plain string is the WITHHELD message', async () => {
  const output = await run({ tool_response: PII_YAML }, { redact: failingRedact });
  assert.equal(output.hookSpecificOutput.updatedToolOutput, WITHHELD);
  assert.equal(output.decision, undefined);
});

test('an unknown tool_response shape fails closed with block, stop and the WITHHELD string', async () => {
  for (const response of [null, 42, { foo: 'jane.doe@example.com' }, [{ text: 'no type' }], ['bare string item']]) {
    const output = await run({ tool_response: response }, { redact: failingRedact });
    assertUnknownShapeFailClosed(output);
    assert.ok(!JSON.stringify(output).includes('jane.doe'));
  }
});

test('run reports the error name on stderr, never its message', async () => {
  const { value, stderr } = await captureStderr(() => run(
    { tool_response: PII_YAML },
    { redact: () => { throw new TypeError('secret jane.doe@example.com'); } },
  ));
  assert.equal(value.hookSpecificOutput.updatedToolOutput, WITHHELD);
  assert.ok(stderr.includes('TypeError'));
  assert.ok(!stderr.includes('jane.doe'));
});

test('main fails closed when stdin cannot be read, with exactly one JSON write', async () => {
  const { value: chunks } = await captureStderr(() => captureMain({ readInput: () => { throw new Error('EAGAIN'); } }));
  assert.equal(chunks.length, 1);
  assertUnknownShapeFailClosed(JSON.parse(chunks[0]));
});

test('main keeps the input shape when redaction fails after stdin was parsed', async () => {
  const { value: chunks } = await captureStderr(() => captureMain({
    readInput: () => hookInput([{ type: 'text', text: PII_YAML }]),
    redact: failingRedact,
  }));
  assert.equal(chunks.length, 1);
  const withheld = JSON.parse(chunks[0]).hookSpecificOutput.updatedToolOutput;
  assert.deepEqual(withheld, [{ type: 'text', text: WITHHELD }]);
});

test('main writes the redacted output in one write', async () => {
  const chunks = await captureMain({ readInput: () => hookInput([{ type: 'text', text: PII_YAML }]) });
  assert.equal(chunks.length, 1);
  assert.ok(!chunks[0].includes('u-1'));
});

test('describeShape returns types only', () => {
  assert.deepEqual(
    describeShape({ a: 'abc', b: 1, c: true, d: null, e: [{ f: 'x' }, 2], g: [] }),
    { a: 'string(3)', b: 'number', c: 'boolean', d: 'null', e: { 'array(2)': { f: 'string(1)' } }, g: { 'array(0)': null } },
  );
});

test('describeShape caps depth at 6', () => {
  const deep = { a: { b: { c: { d: { e: { f: { g: 1 } } } } } } };
  assert.equal(describeShape(deep).a.b.c.d.e.f, '…');
});

test('writes types-only shape log', (t) => {
  const logDir = mkdtempSync(join(tmpdir(), 'crashpilot-hook-'));
  t.after(() => rmSync(logDir, { recursive: true, force: true }));
  const log = join(logDir, 'shape.log');
  const result = runHook(hookInput({ content: [{ type: 'text', text: PII_YAML }] }), { CRASHPILOT_HOOK_SHAPE_LOG: log });
  assert.equal(result.status, 0);
  const line = readFileSync(log, 'utf8');
  assert.ok(line.includes('"string('));
  assert.ok(!line.includes('u-1'));
  assert.equal(JSON.parse(line).tool_name, 'mcp__firebase__crashlytics_get_issue');
});

test('unwritable shape log does not affect redaction', () => {
  const log = join(tmpdir(), 'crashpilot-no-such-dir-xyz', 'shape.log');
  const result = runHook(hookInput(PII_YAML), { CRASHPILOT_HOOK_SHAPE_LOG: log });
  assert.equal(result.status, 0);
  assert.ok(!existsSync(log));
  assert.equal(updatedOutput(result), REDACTED_YAML);
  assert.ok(result.stderr.length > 0);
});

test('hook registration runs the guard-free CLI entry for every Crashlytics tool', () => {
  const hooks = JSON.parse(readFileSync(join(root, 'hooks', 'hooks.json'), 'utf8'));
  const registration = hooks.hooks.PostToolUse[0];
  assert.equal(registration.hooks[0].command, 'node "${CLAUDE_PLUGIN_ROOT}/scripts/redact-hook-cli.js"');
  const matcher = new RegExp(registration.matcher);
  assert.ok(matcher.test('mcp__plugin_crashpilot_firebase__crashlytics_get_issue'));
  assert.ok(matcher.test('mcp__firebase__crashlytics_list_events'));
  assert.ok(matcher.test('mcp__plugin_firebase_firebase__crashlytics_batch_get_events'));
  assert.ok(!matcher.test('mcp__firebase__firebase_get_environment'));
});

test('runs when invoked through a symlinked path', (t) => {
  const linkDir = mkdtempSync(join(tmpdir(), 'crashpilot-link-'));
  t.after(() => rmSync(linkDir, { recursive: true, force: true }));
  const link = join(linkDir, 'scripts');
  symlinkSync(join(root, 'scripts'), link);
  const result = runHook(hookInput(PII_YAML), {}, join(link, 'redact-hook-cli.js'));
  assert.equal(updatedOutput(result), REDACTED_YAML);
});

test('the CLI entry fails closed when the hook module cannot be loaded', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'crashpilot-cli-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const lonely = join(dir, 'redact-hook-cli.js');
  // Same module type as the plugin root; Node 20 without syntax detection would read it as CommonJS.
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
  copyFileSync(cliPath, lonely);
  const result = runHook(hookInput(PII_YAML), {}, lonely);
  assert.equal(result.status, 0);
  const output = JSON.parse(result.stdout);
  assert.equal(output.decision, 'block');
  assert.equal(output.continue, false);
  assert.equal(typeof output.hookSpecificOutput.updatedToolOutput, 'string');
  assert.ok(!result.stdout.includes('u-1'));
});

test('the time budget interrupts a synchronous redactor stuck in a worker', async () => {
  const input = [{ type: 'text', text: PII_YAML }];
  const started = performance.now();
  const { value: output, stderr } = await captureStderr(() => run({ tool_response: input }, {
    redact: (value, signal) => redactInWorker(value, signal, busyWorker),
    budgetMs: 200,
  }));
  assert.ok(performance.now() - started < 5000);
  assert.deepEqual(output.hookSpecificOutput.updatedToolOutput, [{ type: 'text', text: WITHHELD }]);
  assert.match(stderr, /time budget/);
});

test('the time budget withholds when an injected redactor never finishes', async () => {
  const { value: output } = await captureStderr(() => run(
    { tool_response: PII_YAML },
    { redact: () => new Promise(() => {}), budgetMs: 100 },
  ));
  assert.equal(output.hookSpecificOutput.updatedToolOutput, WITHHELD);
});

test('the default redactor runs in a worker and masks PII', async () => {
  const output = await run({ tool_response: [{ type: 'text', text: PII_YAML }] });
  assert.ok(!JSON.stringify(output).includes('u-1'));
});

test('the budget defaults to 20 s and the env var can only lower it', () => {
  assert.equal(hookBudgetMs({}), 20000);
  assert.equal(hookBudgetMs({ CRASHPILOT_HOOK_BUDGET_MS: '150' }), 150);
  for (const raw of ['60000', 'abc', '0', '-5']) {
    assert.equal(hookBudgetMs({ CRASHPILOT_HOOK_BUDGET_MS: raw }), 20000, raw);
  }
});

test('the CLI withholds in the input shape when the budget runs out', () => {
  const result = runHook(hookInput([{ type: 'text', text: PII_YAML }]), { CRASHPILOT_HOOK_BUDGET_MS: '1' });
  assert.deepEqual(updatedOutput(result), [{ type: 'text', text: WITHHELD }]);
});

test('the shape log replaces keys that are not plain identifiers or that hold PII', () => {
  const shape = describeShape({
    'a@b.co': 1, AKIAIOSFODNN7EXAMPLE: 'x', 4111111111111111: 2, [`k${'x'.repeat(64)}`]: 3, 'two words': 4,
    auth_token: 'y', screen_name: true, 'app.version-code': 5,
  });
  const serialised = JSON.stringify(shape);
  for (const leaked of ['a@b.co', 'AKIA', '4111', 'xxxx', 'two words']) assert.ok(!serialised.includes(leaked), leaked);
  assert.equal(shape['<key>'] !== undefined, true);
  assert.equal(shape.auth_token, 'string(1)');
  assert.equal(shape.screen_name, 'boolean');
  assert.equal(shape['app.version-code'], 'number');
});

test('a cyclic tool_response is withheld in its own shape', async () => {
  const blocks = [{ type: 'text', text: PII_YAML }];
  blocks[0].self = blocks;
  const { value: output } = await captureStderr(() => run({ tool_response: blocks }));
  assert.deepEqual(output.hookSpecificOutput.updatedToolOutput, [{ type: 'text', text: WITHHELD }]);
});

test('describeShape stays small and fast for a huge object', () => {
  const wide = Object.fromEntries(Array.from({ length: 300000 }, (_, i) => [`k${i}`, { a: [{ b: 1 }], c: 'x' }]));
  const start = performance.now();
  const serialised = JSON.stringify(describeShape({ tool: wide }));
  // A hang guard only: the size bound below is the real check, and a tight ceiling fails under a parallel run.
  assert.ok(performance.now() - start < 5000, `${Math.round(performance.now() - start)} ms`);
  assert.ok(serialised.length < 16384, `${serialised.length} bytes`);
  assert.match(serialised, /more keys/);
});
