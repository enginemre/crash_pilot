import { realpathSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { findReleaseBoundary, parseDisplayVersion } from './lib/release-boundary.js';
import { describeGitError } from './lib/release-git-error.js';

const PREFIX = 'crashpilot-release-boundary:';
const USER_ERRORS = new Set(['INVALID_VERSION', 'NOT_A_REPOSITORY']);
// These errors are built by release-boundary.js with fixed text; anything else may carry paths and is described, not forwarded.
const SAFE_MESSAGE_ERRORS = new Set([...USER_ERRORS, 'GIT_FAILED']);

function isDirectory(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** Writes the one-line error and returns the exit code. */
function fail(stderr, message, exitCode) {
  stderr.write(`${PREFIX} ${message}\n`);
  return exitCode;
}

/** Prints the release boundary of a display version; `find` and the streams are injectable for tests. */
export function main(args, { find = findReleaseBoundary, stdout = process.stdout, stderr = process.stderr } = {}) {
  if (args.length !== 2) return fail(stderr, 'usage: release-boundary.js <repo> <displayVersion>', 1);
  const repo = resolve(args[0]);
  if (!isDirectory(repo)) return fail(stderr, `repo not found or not a directory: ${repo}`, 1);
  try {
    stdout.write(`${JSON.stringify(find(repo, parseDisplayVersion(args[1]).name), null, 2)}\n`);
  } catch (error) {
    const message = SAFE_MESSAGE_ERRORS.has(error?.code) ? error.message : describeGitError(error);
    return fail(stderr, message, USER_ERRORS.has(error?.code) ? 1 : 2);
  }
  return 0;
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
