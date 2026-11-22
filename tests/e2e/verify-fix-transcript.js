#!/usr/bin/env node
// Gate for a real `/crashpilot:fix` session: prints one PASS or FAIL line per rule. Main and subagent
// transcripts are checked together. `--dry-run` forces the dry-run rules; otherwise the mode is read from the
// command args of the first user message. Prints rule names and short command excerpts only.
import { readFileSync } from 'node:fs';
import { checkFixTranscript } from './fix-transcript-checks.js';
import { loadTranscriptSources } from './transcript-files.js';

const USAGE = 'usage: verify-fix-transcript.js <transcript.jsonl> [--dry-run]';

function fail(message) {
  console.error(message);
  process.exit(2);
}

function parseArgs(argv) {
  const [transcriptPath, flag, ...rest] = argv;
  if (!transcriptPath || rest.length > 0 || (flag !== undefined && flag !== '--dry-run')) fail(USAGE);
  return { transcriptPath, dryRun: flag === '--dry-run' };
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

const { transcriptPath, dryRun } = parseArgs(process.argv.slice(2));
const { sources, listFailed } = loadTranscriptSources(transcriptPath, readTranscript);
const report = checkFixTranscript(sources, { dryRun });
const lines = [
  ...(listFailed ? ['FAIL cannot list subagent transcripts'] : []),
  ...sources.flatMap(sourceProblems),
  ...report.results.map(formatResult),
];
lines.forEach((line) => console.log(line));
console.log(`info: ${report.dryRun ? 'dry-run' : 'apply'} rules, ${sources.length - 1} subagent transcripts checked`);
process.exit(lines.some((line) => line.startsWith('FAIL')) ? 1 : 0);
