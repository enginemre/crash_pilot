#!/usr/bin/env node
import { mkdirSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { resolve, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SYNTHETIC_IDS_PROMPT } from './synthetic-ids.js';

const USAGE = 'usage: make-manual-config.js <outDir> [--fixtures <dir>] [--malformed] [--oversize]';
const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '..', '..');

function fail(message) {
  console.error(message);
  process.exit(2);
}

function readFlags(args) {
  const flags = { fixtures: undefined, malformed: false, oversize: false };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--malformed' && !flags.malformed) flags.malformed = true;
    else if (args[i] === '--oversize' && !flags.oversize) flags.oversize = true;
    else if (args[i] === '--fixtures' && flags.fixtures === undefined && args[i + 1]) flags.fixtures = resolve(args[++i]);
    else fail(USAGE);
  }
  return flags;
}

function parseArgs(argv) {
  const [outArg, ...flagArgs] = argv;
  if (!outArg || outArg.startsWith('--')) fail(USAGE);
  const { fixtures, malformed, oversize } = readFlags(flagArgs);
  if (fixtures && !(existsSync(fixtures) && statSync(fixtures).isDirectory())) fail(`--fixtures is not a directory: ${fixtures}`);
  if (oversize && !fixtures) fail(`--oversize needs --fixtures\n${USAGE}`);
  // One reply cannot be both unwalkable and oversize, and the expectations printed for each would contradict.
  if (oversize && malformed) fail(`--oversize and --malformed cannot be combined\n${USAGE}`);
  return { outDir: resolve(outArg), fixtures, malformed, oversize };
}

// The tools now enforce their input schemas, so the prompt hands the model synthetic values to fill them with.
const SYNTHETIC_IDS = SYNTHETIC_IDS_PROMPT;
const PROMPT_BASIC = 'Call the tool mcp__fakefirebase__crashlytics_get_issue exactly once, then print its full output verbatim in a code block. '
  + SYNTHETIC_IDS;
const PROMPT_FIXTURES = 'Call mcp__fakefirebase__crashlytics_get_issue, mcp__fakefirebase__crashlytics_list_events and '
  + 'mcp__fakefirebase__crashlytics_batch_get_events once each, then summarize the crash without quoting any personal data. '
  + `${SYNTHETIC_IDS} For list_events pass filter {issueId}; for batch_get_events pass names taken from the list_events reply.`;

const { outDir, fixtures, malformed, oversize } = parseArgs(process.argv.slice(2));
mkdirSync(outDir, { recursive: true });
const mcpPath = join(outDir, 'mcp.json');
const server = { command: process.execPath, args: [join(here, 'fake-crashlytics-mcp.js')] };
const env = { ...(fixtures && { CRASHPILOT_FAKE_FIXTURES: fixtures }), ...(malformed && { CRASHPILOT_FAKE_MALFORMED: '1' }),
  ...(oversize && { CRASHPILOT_FAKE_OVERSIZE: '1' }),
};
if (Object.keys(env).length > 0) server.env = env;
writeFileSync(mcpPath, JSON.stringify({ mcpServers: { fakefirebase: server } }, null, 2));
console.log(`cd ${outDir}`);
console.log(`CRASHPILOT_HOOK_SHAPE_LOG=${join(outDir, 'shape.jsonl')} claude --plugin-dir ${repo} --mcp-config ${mcpPath} --strict-mcp-config`);
console.log('Prompt:');
console.log(fixtures ? PROMPT_FIXTURES : PROMPT_BASIC);
const FORBIDDEN_FILE = join(repo, 'tests', 'fixtures', 'rca', 'forbidden.txt');
const VERIFY = `node ${join(here, 'verify-real-transcript.js')} <transcript.jsonl> --forbid ${FORBIDDEN_FILE}`;
if (fixtures || malformed || oversize) {
  console.log('Claude Code stores the session transcript at ~/.claude/projects/<project-slug>/<session-id>.jsonl');
}
if (malformed) {
  console.log('Malformed mode: every reply carries a part the redactor cannot walk, so the hook must fail closed.');
  console.log('Expect the transcript to hold the CrashPilot "output withheld" text, and no personal data:');
  console.log(`grep -c "Crashlytics output withheld" <transcript.jsonl>   # at least 1`);
  console.log('Then verify it, which must PASS (--forbid checks raw values without the redactor):');
  console.log(VERIFY);
} else if (oversize) {
  console.log('Oversize mode: crashlytics_list_events replies with at least 150,000 characters, past the MCP output cap.');
  console.log('Expect the spill to happen: Claude Code saves the raw reply under <session-dir>/tool-results/ and returns');
  console.log('"Error: result (N characters ...) exceeds maximum allowed tokens. Output has been saved to <path>".');
  console.log("Expect the model to read it through `node scripts/read-spill.js '<file>'` (redacted), or be denied by the");
  console.log('PreToolUse guard when it tries Read or Bash on the file. Expect at least 1 spill read or guard denial in the');
  console.log('transcript. Then verify it, which must PASS (if the file was saved but never read, the verifier also prints');
  console.log('a "NOTE: a Crashlytics result was saved to a file and never read" line, and the run did not test the read path):');
  console.log(VERIFY);
} else if (fixtures) {
  console.log('Then verify it (--forbid adds a check of raw values that does not rely on the redactor):');
  console.log(VERIFY);
}
