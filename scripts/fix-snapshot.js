#!/usr/bin/env node
// Saves and restores the exact bytes of every file the fix touches, so a revert never needs git. `mark` records what
// the fix wrote, so a revert never overwrites an edit made outside CrashPilot.
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { CrashpilotError } from './lib/crashpilot-dir.js';
import { markSnapshot, restoreSnapshot, saveSnapshot, snapshotStatus } from './lib/fix-snapshot.js';

const PREFIX = 'crashpilot-fix-snapshot:';
const USAGE = 'usage: fix-snapshot.js save <root> <issueId> [--fresh] <relpath>... | mark <root> <issueId> <relpath>... | restore <root> <issueId> | status <root> <issueId>';

function parseArgs(args) {
  const [command, root, issueId, ...rest] = args;
  if (!root || issueId === undefined) return null;
  if (command === 'restore' || command === 'status') return rest.length === 0 ? { command, root, issueId } : null;
  if (command === 'mark') return rest.length === 0 ? null : { command, root, issueId, paths: rest };
  if (command !== 'save') return null;
  const fresh = rest[0] === '--fresh';
  const paths = fresh ? rest.slice(1) : rest;
  return paths.length === 0 ? null : { command, root, issueId, fresh, paths };
}

const COMMANDS = {
  save: ({ root, issueId, paths, fresh }) => saveSnapshot(root, issueId, paths, { fresh }),
  mark: ({ root, issueId, paths }) => markSnapshot(root, issueId, paths),
  restore: ({ root, issueId }) => restoreSnapshot(root, issueId),
  status: ({ root, issueId }) => snapshotStatus(root, issueId),
};

function fail(stderr, message, exitCode) {
  stderr.write(`${PREFIX} ${message}\n`);
  return exitCode;
}

/** Runs one subcommand; the streams are injectable for tests. Exit codes: 0 ok, 1 refusal or failure, 2 usage. */
export function main(args, { stdout = process.stdout, stderr = process.stderr } = {}) {
  const parsed = parseArgs(args);
  if (parsed === null) return fail(stderr, USAGE, 2);
  try {
    const result = COMMANDS[parsed.command]({ ...parsed, root: resolve(parsed.root) });
    stdout.write(`${JSON.stringify(result)}\n`);
    // A partial restore still prints what was done, then fails so the caller does not report a clean revert.
    return result.failed?.length > 0 ? fail(stderr, `could not restore ${result.failed.length} file(s)`, 1) : 0;
  } catch (error) {
    return fail(stderr, error instanceof CrashpilotError ? error.message : error?.code ?? error?.name ?? 'failed', 1);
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
