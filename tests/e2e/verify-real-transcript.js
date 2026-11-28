#!/usr/bin/env node
// Gate for a real session: nothing the redactor recognises survives in any model-visible Crashlytics tool_result,
// nor in the result of any tool that read a spilled Crashlytics file (`<session>/tool-results/*crashlytics_*`).
// The subagent transcripts next to the session file are checked the same way.
// With --forbid, listed raw values must also be absent from every tool_result, every tool input (Agent prompts
// included) and every assistant text, which does not depend on the redactor's rules. Prints counts only, never the
// matched values, so the output is safe to paste.
// A fix session calls no Crashlytics tool, so it has no Crashlytics results: its crash data comes from its Reads of
// `.crashpilot/reports/*.md` and goes on in its Agent prompts. Such a session is verified only with --forbid, which
// scans both; without --forbid it FAILs, because nothing would be checked.
import { readFileSync } from 'node:fs';
import {
  countChecked, findForbiddenValues, findUnredactedPii, parseForbidList,
} from './transcript-checks.js';
import { loadTranscriptSources } from './transcript-files.js';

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

const LIST_FAILURE = 'FAIL cannot list subagent transcripts';

const loadSources = (transcriptPath) => loadTranscriptSources(transcriptPath, (path) => readFileOrExit(path, 'transcript'));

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

const ZERO = { crashlytics: 0, spillReads: 0, denied: 0, saved: 0, reportReads: 0, agentPrompts: 0 };
const addCounts = (total, one) => Object.fromEntries(Object.keys(ZERO).map((key) => [key, total[key] + one[key]]));
const sumCounts = (sources) => sources.map((source) => countChecked(source.events)).reduce(addCounts, ZERO);

const NOTE_UNREAD = 'NOTE: a Crashlytics result was saved to a file and never read';

function summaryLines(checked, agents, forbidden) {
  const lines = [`PASS (${checked.crashlytics} crashlytics results, ${checked.spillReads} spill reads (${checked.denied} denied), ${agents} subagent transcripts checked)`];
  if (forbidden.length > 0 && checked.reportReads + checked.agentPrompts > 0) {
    lines.push(`PASS --forbid: ${checked.reportReads} saved-report reads, ${checked.agentPrompts} Agent prompts checked`);
  }
  // A saved file nobody read is safe, but it means the oversize path was not exercised the way the gate expects.
  if (checked.saved > 0 && checked.spillReads === 0) lines.push(NOTE_UNREAD);
  return lines;
}

// An rca session is checked through its Crashlytics results; a fix session only through --forbid over its report Reads.
function nothingVerified(checked, forbidden) {
  if (checked.crashlytics > 0 || (forbidden.length > 0 && checked.reportReads > 0)) return [];
  const hint = checked.reportReads > 0 ? ' (a fix session needs --forbid)' : '';
  return [`FAIL no crashlytics results found, so nothing was verified${hint}`];
}

const { transcriptPath, forbidPath } = parseArgs(process.argv.slice(2));
const forbidden = loadForbiddenValues(forbidPath);
const { sources, listFailed } = loadSources(transcriptPath);
const checked = sumCounts(sources);
const failures = [];
if (listFailed) failures.push(LIST_FAILURE);
failures.push(...nothingVerified(checked, forbidden));
sources.forEach((source) => failures.push(...sourceFailures(source, forbidden)));
const output = failures.length === 0 ? summaryLines(checked, sources.length - 1, forbidden) : failures;
output.forEach((line) => console.log(line));
process.exit(failures.length === 0 ? 0 : 1);
