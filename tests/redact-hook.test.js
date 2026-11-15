import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, existsSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { run, main, describeShape, withholdToolResponse, WITHHELD } from '../scripts/redact-hook.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const cliPath = join(root, 'scripts', 'redact-hook-cli.js');
const PII_YAML = 'user: |\n  id: u-1\n';
const failingRedact = () => { throw new Error('boom'); };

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

function captureMain(options) {
  const chunks = [];
  main({ ...options, write: (chunk) => chunks.push(chunk) });
  return chunks;
}

function captureStderr(fn) {
  const chunks = [];
  const original = process.stderr.write;
  process.stderr.write = (chunk) => { chunks.push(String(chunk)); return true; };
  try {
    return { value: fn(), stderr: chunks.join('') };
  } finally {
    process.stderr.write = original;
  }
}

// Shape without string lengths: the withheld text is shorter than the original.
function skeleton(value) {
  if (typeof value === 'string') return 'string';
  if (Array.isArray(value)) return value.map(skeleton);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, k === 'type' ? v : skeleton(v)]));
  }
  return value === null ? 'null' : typeof value;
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
  assert.ok(!JSON.stringify(out).includes('u-1'));
});

test('redacts bare content array', () => {
  const out = updatedOutput(runHook(hookInput([{ type: 'text', text: PII_YAML }])));
  assert.ok(Array.isArray(out));
  assert.equal(out[0].type, 'text');
  assert.ok(!JSON.stringify(out).includes('u-1'));
});

test('redacts plain string', () => {
  const out = updatedOutput(runHook(hookInput(PII_YAML)));
  assert.equal(typeof out, 'string');
  assert.ok(!out.includes('u-1'));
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

test('fails closed when tool_response is missing', () => {
  assertUnknownShapeFailClosed(run({ tool_name: 'x' }));
});

test('withheld content-block array keeps every block, its type and its other fields', () => {
  const input = [
    { type: 'text', text: PII_YAML, annotations: { audience: ['assistant'] } },
    { type: 'text', text: 'second jane.doe@example.com' },
  ];
  const output = run({ tool_response: input }, { redact: failingRedact });
  const withheld = output.hookSpecificOutput.updatedToolOutput;
  assert.deepEqual(skeleton(withheld), skeleton(input));
  assert.deepEqual(describeShape(withheld)['array(2)'].type, describeShape(input)['array(2)'].type);
  for (const block of withheld) {
    assert.equal(block.type, 'text');
    assert.equal(block.text, WITHHELD);
  }
  assert.deepEqual(withheld[0].annotations, { audience: ['assistant'] });
  assert.ok(!JSON.stringify(withheld).includes('u-1'));
  assert.ok(!JSON.stringify(withheld).includes('jane.doe'));
  assert.equal(output.decision, undefined);
});

test('withheld output turns a non-text block into a text block of the same position', () => {
  const input = [{ type: 'text', text: PII_YAML }, { type: 'image', data: 'dS0x', mimeType: 'image/png' }];
  const withheld = withholdToolResponse(input);
  assert.equal(withheld.length, 2);
  assert.deepEqual(withheld[1], { type: 'text', text: WITHHELD });
  assert.ok(!JSON.stringify(withheld).includes('dS0x'));
});

test('withheld CallToolResult keeps content and isError but drops data-bearing keys', () => {
  const input = {
    content: [{ type: 'text', text: PII_YAML }],
    structuredContent: { email: 'jane.doe@example.com' },
    isError: false,
  };
  const output = run({ tool_response: input }, { redact: failingRedact });
  const withheld = output.hookSpecificOutput.updatedToolOutput;
  assert.deepEqual(withheld, { content: [{ type: 'text', text: WITHHELD }], isError: false });
});

test('withheld plain string is the WITHHELD message', () => {
  const output = run({ tool_response: PII_YAML }, { redact: failingRedact });
  assert.equal(output.hookSpecificOutput.updatedToolOutput, WITHHELD);
  assert.equal(output.decision, undefined);
});

test('an unknown tool_response shape fails closed with block, stop and the WITHHELD string', () => {
  for (const response of [null, 42, { foo: 'jane.doe@example.com' }, [{ text: 'no type' }], ['bare string item']]) {
    const output = run({ tool_response: response }, { redact: failingRedact });
    assertUnknownShapeFailClosed(output);
    assert.ok(!JSON.stringify(output).includes('jane.doe'));
  }
});

test('run reports the error name on stderr, never its message', () => {
  const { value, stderr } = captureStderr(() => run(
    { tool_response: PII_YAML },
    { redact: () => { throw new TypeError('secret jane.doe@example.com'); } },
  ));
  assert.equal(value.hookSpecificOutput.updatedToolOutput, WITHHELD);
  assert.ok(stderr.includes('TypeError'));
  assert.ok(!stderr.includes('jane.doe'));
});

test('main fails closed when stdin cannot be read, with exactly one JSON write', () => {
  const { value: chunks } = captureStderr(() => captureMain({ readInput: () => { throw new Error('EAGAIN'); } }));
  assert.equal(chunks.length, 1);
  assertUnknownShapeFailClosed(JSON.parse(chunks[0]));
});

test('main keeps the input shape when redaction fails after stdin was parsed', () => {
  const { value: chunks } = captureStderr(() => captureMain({
    readInput: () => hookInput([{ type: 'text', text: PII_YAML }]),
    redact: failingRedact,
  }));
  assert.equal(chunks.length, 1);
  const withheld = JSON.parse(chunks[0]).hookSpecificOutput.updatedToolOutput;
  assert.deepEqual(withheld, [{ type: 'text', text: WITHHELD }]);
});

test('main writes the redacted output in one write', () => {
  const chunks = captureMain({ readInput: () => hookInput([{ type: 'text', text: PII_YAML }]) });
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

test('writes types-only shape log', () => {
  const log = join(mkdtempSync(join(tmpdir(), 'crashpilot-hook-')), 'shape.log');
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
  assert.ok(!updatedOutput(result).includes('u-1'));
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

test('runs when invoked through a symlinked path', () => {
  const link = join(mkdtempSync(join(tmpdir(), 'crashpilot-link-')), 'scripts');
  symlinkSync(join(root, 'scripts'), link);
  const result = runHook(hookInput(PII_YAML), {}, join(link, 'redact-hook-cli.js'));
  assert.ok(!updatedOutput(result).includes('u-1'));
});

test('the CLI entry fails closed when the hook module cannot be loaded', () => {
  const dir = mkdtempSync(join(tmpdir(), 'crashpilot-cli-'));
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
