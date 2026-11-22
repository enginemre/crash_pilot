#!/usr/bin/env node
// Gate for a real session: nothing the redactor recognises survives in any model-visible Crashlytics tool_result,
// nor in the result of any tool that read a spilled Crashlytics file (`<session>/tool-results/*crashlytics_*`).
// The subagent transcripts next to the session file are checked the same way.
// With --forbid, listed raw values must also be absent from every tool_result and assistant text, which does not
// depend on the redactor's rules. Prints counts only, never the matched values, so the output is safe to paste.
import { readFileSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import {
  countChecked, findForbiddenValues, findUnredactedPii, parseForbidList, parseJsonlReport,
} from './transcript-checks.js';

const USAGE = 'usage: verify-real-transcript.js <transcript.jsonl> [--forbid <values.txt>]';

function fail(message) {
  console.error(message);
  process.exit(2);
}

function readFileOrExit(path, what) {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return fail(`cannot read ${what}: ${path}`);
  }
}

function parseArgs(argv) {
  const [transcriptPath, flag, forbidPath, ...rest] = argv;
  if (!transcriptPath || rest.length > 0 || (flag !== undefined && (flag !== '--forbid' || !forbidPath))) fail(USAGE);
  return { transcriptPath, forbidPath };
}

function loadForbiddenValues(forbidPath) {
  if (!forbidPath) return [];
  const values = parseForbidList(readFileOrExit(forbidPath, 'forbid list'));
  return values.length > 0 ? values : fail(`forbid list is empty: ${forbidPath}`);
}

// Claude Code keeps a session's subagent transcripts in `<session-id>/subagents/`, next to `<session-id>.jsonl`.
function subagentPaths(transcriptPath) {
  const dir = join(transcriptPath.replace(/\.jsonl$/, ''), 'subagents');
  try {
    return readdirSync(dir).filter((name) => name.endsWith('.jsonl')).sort().map((name) => join(dir, name));
  } catch {
    return [];
  }
}

function loadSource(path, label) {
  return { label, ...parseJsonlReport(readFileOrExit(path, 'transcript')) };
}

const loadSources = (transcriptPath) => [
  loadSource(transcriptPath, undefined),
  ...subagentPaths(transcriptPath).map((path) => loadSource(path, basename(path))),
];

const suffixOf = (label) => (label ? ` (${label})` : '');

// An unparseable line may hold the very result that leaked, so it is a failure, not a skipped line.
function sourceFailures({ label, events, badLines }, forbidden) {
  const at = suffixOf(label);
  const lines = [];
  if (badLines > 0) lines.push(`FAIL ${badLines} unparseable lines${at}`);
  for (const { tool, toolUseId, count } of findUnredactedPii(events)) lines.push(`FAIL ${tool} ${toolUseId} ${count}${at}`);
  for (const { tool, toolUseId, count } of findForbiddenValues(events, forbidden)) {
    lines.push(`FAIL ${tool} ${toolUseId} forbidden ${count}${at}`);
  }
  return lines;
}

function sumCounts(sources) {
  return sources.map((source) => countChecked(source.events)).reduce(
    (total, one) => ({ crashlytics: total.crashlytics + one.crashlytics, spillReads: total.spillReads + one.spillReads, denied: total.denied + one.denied }),
    { crashlytics: 0, spillReads: 0, denied: 0 },
  );
}

const { transcriptPath, forbidPath } = parseArgs(process.argv.slice(2));
const forbidden = loadForbiddenValues(forbidPath);
const sources = loadSources(transcriptPath);
const checked = sumCounts(sources);
const failures = [];
if (checked.crashlytics === 0) failures.push('FAIL no crashlytics results found, so nothing was verified');
sources.forEach((source) => failures.push(...sourceFailures(source, forbidden)));
failures.forEach((line) => console.log(line));
if (failures.length === 0) {
  const agents = sources.length - 1;
  console.log(`PASS (${checked.crashlytics} crashlytics results, ${checked.spillReads} spill reads (${checked.denied} denied), ${agents} subagent transcripts checked)`);
}
process.exit(failures.length === 0 ? 0 : 1);
