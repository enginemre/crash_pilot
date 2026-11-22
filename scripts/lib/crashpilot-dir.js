import { lstatSync, mkdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const MAX_ID_LENGTH = 100;
const GITIGNORE_CONTENT = '*\n';
const CRASHPILOT_DIR = '.crashpilot';

/** An error whose message is fixed text and safe to print: it never carries the root, an id or a path. */
export class CrashpilotError extends Error {
  constructor(message) {
    super(message);
    this.name = 'CrashpilotError';
  }
}

/** Throws unless `root` is an existing directory. */
export function assertExistingRoot(root) {
  let isDirectory = false;
  try {
    isDirectory = typeof root === 'string' && root !== '' && statSync(root).isDirectory();
  } catch {
    isDirectory = false;
  }
  if (!isDirectory) throw new CrashpilotError('root is not an existing directory');
}

/** Reduces an untrusted issue id to a safe file basename; leading dots go so it is never hidden or `..`. */
export function sanitizeIssueId(issueId) {
  const safe = String(issueId ?? '')
    .replace(/[^A-Za-z0-9._-]/g, '_')
    .replace(/^\.+/, '')
    .slice(0, MAX_ID_LENGTH);
  if (safe === '') throw new CrashpilotError('issue id is empty after sanitizing');
  return safe;
}

function realDirectoryOrNull(dir) {
  try {
    return realpathSync(dir);
  } catch {
    return null;
  }
}

function assertPlainDirectory(dir, name) {
  if (realDirectoryOrNull(dir) !== dir) throw new CrashpilotError(`${name} is not a plain directory inside the root`);
}

/**
 * Creates `name` under a verified parent, or verifies an existing one, and returns its real path.
 * It must be a real directory directly below the parent: a symlink to the root itself or outside it would
 * redirect every later write.
 */
export function ensureChildDir(parentReal, name) {
  const dir = join(parentReal, name);
  if (lstatSync(dir, { throwIfNoEntry: false }) === undefined) mkdirSync(dir);
  assertPlainDirectory(dir, name);
  return dir;
}

/** Verifies an existing child directory like ensureChildDir, but returns null instead of creating a missing one. */
export function findChildDir(parentReal, name) {
  const dir = join(parentReal, name);
  if (lstatSync(dir, { throwIfNoEntry: false }) === undefined) return null;
  assertPlainDirectory(dir, name);
  return dir;
}

function writeGitignoreIfMissing(crashpilotDir) {
  const path = join(crashpilotDir, '.gitignore');
  try {
    // 'wx' fails on any existing entry, so a present file is never rewritten.
    writeFileSync(path, GITIGNORE_CONTENT, { flag: 'wx' });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
}

/** Creates or verifies <root>/.crashpilot with its self-ignoring .gitignore and returns its real path. */
export function ensureCrashpilotDir(root) {
  assertExistingRoot(root);
  const crashpilotDir = ensureChildDir(realpathSync(root), CRASHPILOT_DIR);
  writeGitignoreIfMissing(crashpilotDir);
  return crashpilotDir;
}

/** Verifies an existing <root>/.crashpilot and returns its real path, or null when there is none. Creates nothing. */
export function findCrashpilotDir(root) {
  assertExistingRoot(root);
  return findChildDir(realpathSync(root), CRASHPILOT_DIR);
}

/** Write-then-rename replaces a symlinked target instead of writing through it. */
export function writeReplacing(path, content) {
  const temp = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(temp, content, { flag: 'wx' });
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}
