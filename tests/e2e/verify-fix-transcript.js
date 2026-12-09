#!/usr/bin/env node
// Gate for a real `/crashpilot:fix` session: prints one PASS or FAIL line per rule. Main and subagent
// transcripts are checked together. `--scenario` picks the rules (apply, not-red, gate2-cancel, no-writes; green-first
// is an alias of not-red);
// without it, `--dry-run` or a dry-run command in the first user message gives the dry-run rules and anything
// else the apply rules. Prints rule names and short command excerpts only.
// A session with an xcodebuild run or a Swift write is read with the iOS rules; the info line says so.
// Known residual: a git write built at run time is not seen (`"$(git ...)"` inside double quotes, `xargs git`,
// `find -exec git`, `eval`).
import { readFileSync } from 'node:fs';
import { SCENARIOS, checkFixTranscript } from './fix-transcript-checks.js';
import { loadTranscriptSources } from './transcript-files.js';

const USAGE = 'usage: verify-fix-transcript.js <transcript.jsonl> [--dry-run] [--scenario <apply|not-red|gate2-cancel|no-writes>]';

function fail(message) {
  console.error(message);
  process.exit(2);
}

function readFlags(flags) {
  const options = { dryRun: false, scenario: undefined };
  for (let i = 0; i < flags.length; i += 1) {
    if (flags[i] === '--dry-run' && !options.dryRun) options.dryRun = true;
    else if (flags[i] === '--scenario' && options.scenario === undefined && flags[i + 1] !== undefined) options.scenario = flags[++i];
    else fail(USAGE);
  }
  return options;
}

function parseArgs(argv) {
  const [transcriptPath, ...flags] = argv;
  if (!transcriptPath || transcriptPath.startsWith('--')) fail(USAGE);
  const options = readFlags(flags);
  if (options.scenario !== undefined && !SCENARIOS.includes(options.scenario)) fail(USAGE);
  // A dry-run session can only be checked with the dry-run rules, which is what no-writes extends.
  if (options.dryRun && options.scenario !== undefined && options.scenario !== 'no-writes') fail(USAGE);
  return { transcriptPath, ...options };
}

function readTranscript(path) {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return fail(`cannot read transcript: ${path}`);
  }
}

// An unparseable line may hold the very step a rule looks for, so it is a failure, not a skipped line.
function sourceProblems({ label, badLines }) {
  return badLines > 0 ? [`FAIL ${badLines} unparseable lines${label ? ` (${label})` : ''}`] : [];
}

const formatResult = ({ rule, ok, detail }) => (ok ? `PASS ${rule}` : `FAIL ${rule}: ${detail}`);

const { transcriptPath, dryRun, scenario } = parseArgs(process.argv.slice(2));
const { sources, listFailed } = loadTranscriptSources(transcriptPath, readTranscript);
const report = checkFixTranscript(sources, { dryRun, scenario });
const lines = [
  ...(listFailed ? ['FAIL cannot list subagent transcripts'] : []),
  ...sources.flatMap(sourceProblems),
  ...report.results.map(formatResult),
];
lines.forEach((line) => console.log(line));
console.log(`info: ${report.scenario} rules${report.platform === 'ios' ? ' (iOS)' : ''}, ${sources.length - 1} subagent transcripts checked`);
process.exit(lines.some((line) => line.startsWith('FAIL')) ? 1 : 0);
