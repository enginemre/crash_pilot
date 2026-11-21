#!/usr/bin/env node
// Gate for a real session: nothing the redactor recognises survives in any model-visible Crashlytics tool_result.
// With --forbid, listed raw values must also be absent, which does not depend on the redactor's rules.
// Prints counts only, never the matched values, so the output is safe to paste.
import { readFileSync } from 'node:fs';
import {
  findCrashlyticsResults, findForbiddenValues, findUnredactedPii, parseForbidList, parseJsonlReport,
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

const { transcriptPath, forbidPath } = parseArgs(process.argv.slice(2));
const forbidden = loadForbiddenValues(forbidPath);
const { events, badLines } = parseJsonlReport(readFileOrExit(transcriptPath, 'transcript'));
const checked = findCrashlyticsResults(events).length;
const failures = [];
// An unparseable line may hold the very result that leaked, so it is a failure, not a skipped line.
if (badLines > 0) failures.push(`FAIL ${badLines} unparseable lines`);
if (checked === 0) failures.push('FAIL no crashlytics results found, so nothing was verified');
for (const { tool, toolUseId, count } of findUnredactedPii(events)) failures.push(`FAIL ${tool} ${toolUseId} ${count}`);
for (const { tool, toolUseId, count } of findForbiddenValues(events, forbidden)) {
  failures.push(`FAIL ${tool} ${toolUseId} forbidden ${count}`);
}
failures.forEach((line) => console.log(line));
if (failures.length === 0) console.log(`PASS (${checked} crashlytics results checked)`);
process.exit(failures.length === 0 ? 0 : 1);
