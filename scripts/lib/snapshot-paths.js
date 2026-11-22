import { lstatSync, realpathSync } from 'node:fs';
import { isAbsolute, join, posix, relative, sep } from 'node:path';
import { CrashpilotError } from './crashpilot-dir.js';

export const MAX_SNAPSHOT_BYTES = 8 * 1024 * 1024;

const WINDOWS_DRIVE = /^[A-Za-z]:/;

function refuse(message) {
  throw new CrashpilotError(message);
}

/**
 * Normalizes an untrusted project-relative path to a forward-slash form, or throws a fixed-text refusal.
 * Messages never carry the path: it is attacker-controlled and the CLI prints the message on one line.
 */
export function normalizeRelPath(rel) {
  if (typeof rel !== 'string' || rel === '') refuse('path is empty');
  if (rel.includes('\0') || rel.includes('\\')) refuse('path is invalid');
  if (isAbsolute(rel) || WINDOWS_DRIVE.test(rel)) refuse('path is absolute');
  if (rel.split('/').includes('..')) refuse('path has a parent segment');
  if (rel.endsWith('/')) refuse('path is a directory');
  const normalized = posix.normalize(rel);
  if (normalized === '.') refuse('path is a directory');
  return normalized;
}

/** `.git` at any depth (nested repos, submodules) and the top-level `.crashpilot` hold state CrashPilot must never rewrite. */
export function assertNotProtected(segments) {
  const lowered = segments.map((segment) => segment.toLowerCase());
  if (lowered.includes('.git') || lowered[0] === '.crashpilot') refuse('path is under .git or .crashpilot');
}

function isInside(rootReal, real) {
  return real === rootReal || real.startsWith(`${rootReal}${sep}`);
}

function realDirectoryInside(rootReal, dir) {
  const real = realpathSync(dir);
  if (!isInside(rootReal, real)) refuse('path resolves outside the root');
  if (!lstatSync(real).isDirectory()) refuse('a parent of the path is not a directory');
  return real;
}

function lstatOrNull(path) {
  return lstatSync(path, { throwIfNoEntry: false }) ?? null;
}

/**
 * Walks the parent directories of `rel` below the real root.
 * Returns the real path of the deepest existing parent and the first missing directory (relative), if any.
 * A parent that is a symlink is followed only when it stays inside the root.
 */
function walkParents(rootReal, parentSegments) {
  let current = rootReal;
  for (const [index, segment] of parentSegments.entries()) {
    const next = join(current, segment);
    const stat = lstatOrNull(next);
    if (stat === null) return { existingReal: current, missingIndex: index };
    current = stat.isSymbolicLink() || stat.isDirectory() ? realDirectoryInside(rootReal, next) : refuse('a parent of the path is not a directory');
  }
  return { existingReal: current, missingIndex: -1 };
}

/**
 * Resolves a normalized relative path below the real root without touching the filesystem.
 * Returns the absolute target and `missingDir`, the topmost directory of the path that does not exist yet.
 */
export function resolveTarget(rootReal, rel) {
  const segments = rel.split('/');
  assertNotProtected(segments);
  const parents = segments.slice(0, -1);
  const { existingReal, missingIndex } = walkParents(rootReal, parents);
  const canonical = relative(rootReal, existingReal).split(sep).filter(Boolean);
  const rest = missingIndex === -1 ? [] : parents.slice(missingIndex);
  assertNotProtected([...canonical, ...rest, segments.at(-1)]);
  return {
    abs: join(existingReal, ...rest, segments.at(-1)),
    missingDir: missingIndex === -1 ? null : parents.slice(0, missingIndex + 1).join('/'),
  };
}

/** Throws a refusal unless the target is absent or a regular, non-symlink file within the size cap. Returns its stat or null. */
export function statSnapshotTarget(abs) {
  const stat = lstatOrNull(abs);
  if (stat === null) return null;
  if (stat.isSymbolicLink()) refuse('path is a symlink');
  if (stat.isDirectory()) refuse('path is a directory');
  if (!stat.isFile()) refuse('path is not a regular file');
  if (stat.size > MAX_SNAPSHOT_BYTES) refuse('file is larger than 8 MiB');
  return stat;
}
