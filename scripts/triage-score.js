import { readFileSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { scoreIssues } from './lib/triage-score.js';

const PREFIX = 'crashpilot-triage-score:';
const USAGE = 'usage: triage-score.js <input.json>   (or JSON on stdin with "-")';
const MAX_INPUT_BYTES = 8 * 1024 * 1024;

function fail(stderr, message, code) {
  stderr.write(`${PREFIX} ${message}\n`);
  return code;
}

/** Scores the issues in one JSON document; the streams and the reader are injectable for tests. */
export function main(args, { stdout = process.stdout, stderr = process.stderr, read = (path) => readFileSync(path === '-' ? 0 : path) } = {}) {
  if (args.length !== 1) return fail(stderr, USAGE, 2);
  let input;
  try {
    const buffer = read(args[0]);
    if (buffer.length > MAX_INPUT_BYTES) return fail(stderr, 'input too large', 1);
    input = JSON.parse(buffer.toString('utf8'));
  } catch {
    return fail(stderr, 'input is unreadable or not JSON', 1);
  }
  try {
    stdout.write(`${JSON.stringify(scoreIssues(input ?? {}), null, 2)}\n`);
    return 0;
  } catch (error) {
    return fail(stderr, error instanceof TypeError ? error.message : 'could not score the input', 2);
  }
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
}

if (isMainModule()) process.exitCode = main(process.argv.slice(2));
