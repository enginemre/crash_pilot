import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { ReadError, UsageError, readVerdict } from './lib/test-verdict.js';

const PREFIX = 'crashpilot-test-verdict:';
const USAGE = 'usage: test-verdict.js <root> <moduleDir> <testTask> <testClass> --after=<relpath> [--expect=<exception>]';
const OPTIONS = {
  after: { type: 'string' },
  expect: { type: 'string' },
};

/** Returns the request for readVerdict; throws UsageError for a wrong argument shape. */
function parseRequest(args) {
  let parsed;
  try {
    parsed = parseArgs({ args, options: OPTIONS, allowPositionals: true });
  } catch (error) {
    throw new UsageError(`${error.message}; ${USAGE}`);
  }
  const [root, moduleDir, testTask, testClass, ...extra] = parsed.positionals;
  if (testClass === undefined || extra.length > 0) throw new UsageError(`expected 4 arguments; ${USAGE}`);
  if (parsed.values.after === undefined) throw new UsageError(`--after is required; ${USAGE}`);
  return { root: resolve(root), moduleDir, testTask, testClass, after: parsed.values.after, expect: parsed.values.expect };
}

function fail(stderr, message, exitCode) {
  stderr.write(`${PREFIX} ${message}\n`);
  return exitCode;
}

/** Prints the verdict for the CLI; the streams are injectable for tests. */
export function main(args, { stdout = process.stdout, stderr = process.stderr } = {}) {
  try {
    const verdict = readVerdict(parseRequest(args));
    stdout.write(`${JSON.stringify(verdict, null, 2)}\n`);
    return 0;
  } catch (error) {
    if (error instanceof UsageError) return fail(stderr, error.message, 2);
    if (error instanceof ReadError) return fail(stderr, error.message, 1);
    throw error;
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

if (isMainModule()) {
  process.exitCode = main(process.argv.slice(2));
}
