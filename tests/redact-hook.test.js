import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, existsSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { run, main, describeShape, WITHHELD } from '../scripts/redact-hook.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const hookPath = join(root, 'scripts', 'redact-hook.js');
const PII_YAML = 'user: |\n  id: u-1\n';

function runHook(stdin, env = {}) {
  return spawnSync(process.execPath, [hookPath], {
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

test('prints nothing for non-JSON stdin', () => {
  const result = runHook('not json at all');
  assert.equal(result.status, 0);
  assert.equal(result.stdout, '');
});

test('returns null when tool_response is missing', () => {
  assert.equal(run({ tool_name: 'x' }), null);
});

test('fails closed when redaction throws', () => {
  const result = run({ tool_response: 'x' }, { redact: () => { throw new Error('x'); } });
  assert.equal(result.hookSpecificOutput.hookEventName, 'PostToolUse');
  assert.equal(result.hookSpecificOutput.updatedToolOutput, WITHHELD);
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

test('hook matcher covers every registration', () => {
  const hooks = JSON.parse(readFileSync(join(root, 'hooks', 'hooks.json'), 'utf8'));
  const matcher = new RegExp(hooks.hooks.PostToolUse[0].matcher);
  assert.ok(matcher.test('mcp__plugin_crashpilot_firebase__crashlytics_get_issue'));
  assert.ok(matcher.test('mcp__firebase__crashlytics_list_events'));
  assert.ok(matcher.test('mcp__plugin_firebase_firebase__crashlytics_batch_get_events'));
  assert.ok(!matcher.test('mcp__firebase__firebase_get_environment'));
});

test('fails closed when stdin cannot be read', () => {
  const chunks = [];
  const originalWrite = process.stdout.write;
  process.stdout.write = (chunk) => { chunks.push(chunk); return true; };
  try {
    main(() => { throw new Error('EAGAIN'); });
  } finally {
    process.stdout.write = originalWrite;
  }
  const out = JSON.parse(chunks.join(''));
  assert.equal(out.hookSpecificOutput.updatedToolOutput, WITHHELD);
});

test('runs when invoked through a symlinked path', () => {
  const link = join(mkdtempSync(join(tmpdir(), 'crashpilot-link-')), 'scripts');
  symlinkSync(join(root, 'scripts'), link);
  const result = spawnSync(process.execPath, [join(link, 'redact-hook.js')], {
    input: hookInput(PII_YAML),
    encoding: 'utf8',
  });
  assert.ok(!updatedOutput(result).includes('u-1'));
});
