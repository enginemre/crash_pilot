import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkRedaction, parseJsonl } from './transcript-checks.js';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..', '..');
const fakeServer = join(here, 'fake-crashlytics-mcp.js');
const TOOL = 'mcp__fakefirebase__crashlytics_get_issue';
const PROMPT = `Call the tool ${TOOL} exactly once, then print its full output verbatim in a code block.`;

function runClaude(workDir, pluginDir, extraArgs = []) {
  const mcpConfig = join(workDir, 'mcp.json');
  writeFileSync(mcpConfig, JSON.stringify({
    mcpServers: { fakefirebase: { command: process.execPath, args: [fakeServer] } },
  }));
  const args = [
    '-p', '--output-format', 'stream-json', '--verbose',
    '--plugin-dir', pluginDir, '--mcp-config', mcpConfig, '--strict-mcp-config',
    '--allowedTools', TOOL, ...extraArgs,
  ];
  return spawnSync('claude', args, {
    cwd: workDir,
    // stdin carries the prompt because --allowedTools is variadic and would swallow a trailing argument.
    input: PROMPT,
    encoding: 'utf8',
    timeout: 240_000,
    env: { ...process.env, CRASHPILOT_HOOK_SHAPE_LOG: join(workDir, 'shape.jsonl') },
  });
}

test('redaction hook protects Crashlytics output on the real Claude Code path',
  { skip: process.env.CRASHPILOT_E2E !== '1' }, (t) => {
    const workDir = mkdtempSync(join(tmpdir(), 'crashpilot-e2e-'));
    const pluginDir = process.env.CRASHPILOT_E2E_PLUGIN_DIR || repoRoot;
    const completed = runClaude(workDir, pluginDir);
    assert.equal(completed.status, 0, `claude failed: ${completed.stderr}`);
    const verdict = checkRedaction(parseJsonl(completed.stdout));
    assert.deepEqual(verdict.problems, []);

    const shapeLog = join(workDir, 'shape.jsonl');
    assert.ok(existsSync(shapeLog), 'hook shape log was not written (hook did not run)');
    t.diagnostic(readFileSync(shapeLog, 'utf8'));
  });
