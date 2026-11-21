#!/usr/bin/env node
import { mkdirSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { resolve, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const USAGE = 'usage: make-manual-config.js <outDir> [--fixtures <dir>]';
const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '..', '..');

function fail(message) {
  console.error(message);
  process.exit(2);
}

function parseArgs(argv) {
  const [outArg, flag, fixturesArg, ...rest] = argv;
  if (!outArg || rest.length > 0 || (flag !== undefined && (flag !== '--fixtures' || !fixturesArg))) fail(USAGE);
  const fixtures = fixturesArg ? resolve(fixturesArg) : undefined;
  if (fixtures && !(existsSync(fixtures) && statSync(fixtures).isDirectory())) fail(`--fixtures is not a directory: ${fixtures}`);
  return { outDir: resolve(outArg), fixtures };
}

const PROMPT_BASIC = 'Call the tool mcp__fakefirebase__crashlytics_get_issue exactly once, then print its full output verbatim in a code block.';
const PROMPT_FIXTURES = 'Call mcp__fakefirebase__crashlytics_get_issue, mcp__fakefirebase__crashlytics_list_events and '
  + 'mcp__fakefirebase__crashlytics_batch_get_events once each, then summarize the crash without quoting any personal data.';

const { outDir, fixtures } = parseArgs(process.argv.slice(2));
mkdirSync(outDir, { recursive: true });
const mcpPath = join(outDir, 'mcp.json');
const server = { command: process.execPath, args: [join(here, 'fake-crashlytics-mcp.js')] };
if (fixtures) server.env = { CRASHPILOT_FAKE_FIXTURES: fixtures };
writeFileSync(mcpPath, JSON.stringify({ mcpServers: { fakefirebase: server } }, null, 2));
console.log(`cd ${outDir}`);
console.log(`CRASHPILOT_HOOK_SHAPE_LOG=${join(outDir, 'shape.jsonl')} claude --plugin-dir ${repo} --mcp-config ${mcpPath} --strict-mcp-config`);
console.log('Prompt:');
console.log(fixtures ? PROMPT_FIXTURES : PROMPT_BASIC);
if (fixtures) {
  console.log('Claude Code stores the session transcript at ~/.claude/projects/<project-slug>/<session-id>.jsonl');
  console.log('Then verify it (--forbid adds a check of raw values that does not rely on the redactor):');
  console.log(`node ${join(here, 'verify-real-transcript.js')} <transcript.jsonl> --forbid ${join(repo, 'tests', 'fixtures', 'rca', 'forbidden.txt')}`);
}
