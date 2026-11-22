#!/usr/bin/env node
// Gate for a real session: nothing the redactor recognises survives in any model-visible Crashlytics tool_result,
// nor in the result of any tool that read a spilled Crashlytics file (`<session>/tool-results/*crashlytics_*`).
// The subagent transcripts next to the session file are checked the same way.
// With --forbid, listed raw values must also be absent from every tool_result and assistant text, which does not
// depend on the redactor's rules. Prints counts only, never the matched values, so the output is safe to paste.
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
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

const SUBAGENT_MAX_DEPTH = 4;
const LIST_FAILURE = 'FAIL cannot list subagent transcripts';

// A missing folder means the session had no subagents. Any other failure could hide a transcript, so it is a failure.
function listDir(dir) {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    if (error?.code === 'ENOENT') return [];
    throw error;
  }
}

function collectJsonl(dir, depth) {
  return listDir(dir).sort((a, b) => a.name.localeCompare(b.name)).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return depth < SUBAGENT_MAX_DEPTH ? collectJsonl(path, depth + 1) : [];
    return entry.name.endsWith('.jsonl') ? [path] : [];
  });
}

// Claude Code keeps a session's subagent transcripts in `<session-id>/subagents/`, next to `<session-id>.jsonl`.
// Returns the paths, or undefined when the folder could not be listed.
function subagentPaths(transcriptPath) {
  const dir = join(transcriptPath.replace(/\.jsonl$/, ''), 'subagents');
  try {
    return collectJsonl(dir, 1);
  } catch {
    return undefined;
  }
}

function loadSource(path, label) {
  return { label, ...parseJsonlReport(readFileOrExit(path, 'transcript')) };
}

function loadSources(transcriptPath) {
  const main = loadSource(transcriptPath, undefined);
  const paths = subagentPaths(transcriptPath);
  if (!paths) return { sources: [main], listFailed: true };
  const dir = join(transcriptPath.replace(/\.jsonl$/, ''), 'subagents');
  return { sources: [main, ...paths.map((path) => loadSource(path, relative(dir, path)))], listFailed: false };
}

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

const ZERO = { crashlytics: 0, spillReads: 0, denied: 0, saved: 0 };
const addCounts = (total, one) => Object.fromEntries(Object.keys(ZERO).map((key) => [key, total[key] + one[key]]));
const sumCounts = (sources) => sources.map((source) => countChecked(source.events)).reduce(addCounts, ZERO);

const NOTE_UNREAD = 'NOTE: a Crashlytics result was saved to a file and never read';

function summaryLines(checked, agents) {
  const lines = [`PASS (${checked.crashlytics} crashlytics results, ${checked.spillReads} spill reads (${checked.denied} denied), ${agents} subagent transcripts checked)`];
  // A saved file nobody read is safe, but it means the oversize path was not exercised the way the gate expects.
  if (checked.saved > 0 && checked.spillReads === 0) lines.push(NOTE_UNREAD);
  return lines;
}

const { transcriptPath, forbidPath } = parseArgs(process.argv.slice(2));
const forbidden = loadForbiddenValues(forbidPath);
const { sources, listFailed } = loadSources(transcriptPath);
const checked = sumCounts(sources);
const failures = [];
if (listFailed) failures.push(LIST_FAILURE);
if (checked.crashlytics === 0) failures.push('FAIL no crashlytics results found, so nothing was verified');
sources.forEach((source) => failures.push(...sourceFailures(source, forbidden)));
const output = failures.length === 0 ? summaryLines(checked, sources.length - 1) : failures;
output.forEach((line) => console.log(line));
process.exit(failures.length === 0 ? 0 : 1);
