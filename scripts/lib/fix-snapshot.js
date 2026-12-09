import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, lstatSync, readFileSync, readdirSync, realpathSync, rmSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { CrashpilotError, assertExistingRoot, sanitizeIssueId, writeReplacing } from './crashpilot-dir.js';
import { readCappedBuffer } from './read-capped.js';
import { createSnapshotDir, findSnapshotDir, loadSnapshot, readBlob, readManifest, writeManifest } from './snapshot-manifest.js';
import { MAX_SNAPSHOT_BYTES, normalizeRelPath, resolveTarget, statSnapshotTarget } from './snapshot-paths.js';

const MANIFEST_VERSION = 1;
const GIT_TIMEOUT_MS = 10_000;
const GIT_MAX_BUFFER = 1024 * 1024;
const MODE_MASK = 0o7777;
const CHANGED_OUTSIDE = 'changed outside CrashPilot';

function sha256Of(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

/**
 * Whether git reports the path as modified, staged or untracked; null when git cannot say (no repo, no git).
 * Read-only: GIT_OPTIONAL_LOCKS stops `status` from refreshing the index, and literal pathspecs keep a path
 * such as `:(top)x` from being read as git pathspec magic.
 */
function readDirtyState(rootReal, rel) {
  try {
    const output = execFileSync('git', ['-C', rootReal, 'status', '--porcelain=v1', '-z', '--', rel], {
      encoding: 'utf8',
      timeout: GIT_TIMEOUT_MS,
      maxBuffer: GIT_MAX_BUFFER,
      stdio: ['ignore', 'pipe', 'ignore'],
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_LITERAL_PATHSPECS: '1' },
    });
    return output.length > 0;
  } catch {
    return null;
  }
}

function describeError(error) {
  return error instanceof CrashpilotError ? error.message : error?.code ?? 'failed';
}

function planTargets(rootReal, paths) {
  if (!Array.isArray(paths) || paths.length === 0) throw new CrashpilotError('no paths given');
  const seen = new Set();
  const plan = [];
  for (const raw of paths) {
    const rel = normalizeRelPath(raw);
    if (seen.has(rel)) continue;
    seen.add(rel);
    const { abs, missingDir } = resolveTarget(rootReal, rel);
    plan.push({ rel, abs, missingDir, stat: statSnapshotTarget(abs) });
  }
  return plan;
}

function readTargetBytes({ abs, stat }) {
  const bytes = readCappedBuffer(dirname(abs), basename(abs), MAX_SNAPSHOT_BYTES);
  if (bytes === null || bytes.length !== stat.size) throw new CrashpilotError('file could not be read completely');
  return bytes;
}

function captureEntry(rootReal, filesDir, target, blobIndex) {
  const dirty = readDirtyState(rootReal, target.rel);
  if (target.stat === null) {
    return { path: target.rel, existed: false, dirty, mode: null, sha256: null, blob: null, missingDir: target.missingDir, marked: null };
  }
  const bytes = readTargetBytes(target);
  const blob = `files/${blobIndex}`;
  writeReplacing(join(filesDir, String(blobIndex)), bytes);
  return { path: target.rel, existed: true, dirty, mode: target.stat.mode & MODE_MASK, sha256: sha256Of(bytes), blob, missingDir: null, marked: null };
}

function describeSaved(entry, isNew) {
  return { path: entry.path, existed: entry.existed, dirty: entry.dirty, sha256: entry.sha256, new: isNew };
}

function newManifest() {
  return { version: MANIFEST_VERSION, session: randomUUID(), files: [] };
}

// A fresh save replaces whatever is there, so an unreadable old manifest is not an error for it.
function readPreviousManifest(root, issueId, fresh) {
  try {
    const dir = findSnapshotDir(root, issueId);
    return dir ? readManifest(dir) : null;
  } catch (error) {
    if (fresh && error instanceof CrashpilotError) return null;
    throw error;
  }
}

// New blobs never reuse a number, so a fresh save cannot overwrite a blob of the snapshot it replaces.
function nextBlobIndex(filesDir) {
  const used = readdirSync(filesDir).map(Number).filter(Number.isInteger);
  return used.length === 0 ? 0 : Math.max(...used) + 1;
}

// Runs after the swap, when the new snapshot is already complete: a leftover that cannot be removed is
// harmless and must never fail the save or touch a blob the new manifest references.
function removeStaleBlobs(filesDir, manifest) {
  const keep = new Set(manifest.files.map((entry) => entry.blob));
  try {
    for (const name of readdirSync(filesDir)) {
      if (!keep.has(`files/${name}`)) removeQuietly(join(filesDir, name));
    }
  } catch {
    // Listing failed: leave every blob in place.
  }
}

function removeQuietly(path) {
  try {
    rmSync(path, { force: true });
  } catch {
    // Not a plain file (an unexpected directory): not ours to delete.
  }
}

function removeBlobsOf(filesDir, entries) {
  for (const entry of entries) {
    if (entry.blob) rmSync(join(dirname(filesDir), entry.blob), { force: true });
  }
}

/** Captures every planned target that the manifest does not know yet; `captured` collects the new entries for rollback. */
function captureTargets(rootReal, filesDir, manifest, plan, captured) {
  const known = new Map(manifest.files.map((entry) => [entry.path, entry]));
  let blobIndex = nextBlobIndex(filesDir);
  return plan.map((target) => {
    if (known.has(target.rel)) return describeSaved(known.get(target.rel), false);
    const entry = captureEntry(rootReal, filesDir, target, blobIndex);
    if (entry.blob) blobIndex += 1;
    captured.push(entry);
    manifest.files.push(entry);
    return describeSaved(entry, true);
  });
}

// Everything up to and including the manifest swap; a failure here removes only the blobs this call wrote.
function captureAndSwap(rootReal, dir, manifest, plan) {
  const filesDir = join(dir, 'files');
  const captured = [];
  try {
    const files = captureTargets(rootReal, filesDir, manifest, plan, captured);
    writeManifest(dir, manifest);
    return files;
  } catch (error) {
    removeBlobsOf(filesDir, captured);
    throw error;
  }
}

/**
 * Saves the exact bytes, mode and existence of each path before the fix touches it.
 * The first snapshot of a path wins; `fresh` replaces the session. A replacement is captured first and the
 * manifest is swapped last, so a failure leaves the previous snapshot restorable.
 */
export function saveSnapshot(root, issueId, paths, { fresh = false } = {}) {
  assertExistingRoot(root);
  sanitizeIssueId(issueId);
  const rootReal = realpathSync(root);
  const plan = planTargets(rootReal, paths);
  // Read before anything is created, so a corrupt manifest refuses without writing.
  const previous = readPreviousManifest(root, issueId, fresh);

  const dir = createSnapshotDir(root, issueId);
  const manifest = fresh ? newManifest() : previous ?? newManifest();
  const files = captureAndSwap(rootReal, dir, manifest, plan);
  removeStaleBlobs(join(dir, 'files'), manifest);
  return { session: manifest.session, files };
}

function currentChecksum(abs) {
  const stat = lstatSync(abs);
  if (stat.size > MAX_SNAPSHOT_BYTES) return null;
  return sha256Of(readFileSync(abs));
}

function failRestore(path, reason) {
  return { path, reason };
}

function assertWritableTarget(stat) {
  if (stat === null) return;
  if (stat.isSymbolicLink()) throw new CrashpilotError('path is now a symlink');
  if (stat.isDirectory()) throw new CrashpilotError('path is now a directory');
  // A FIFO would block a write, and a socket or device is never something CrashPilot saved.
  if (!stat.isFile()) throw new CrashpilotError('path is not a regular file');
}

function writeVerified(abs, bytes, entry) {
  writeFileSync(abs, bytes);
  chmodSync(abs, entry.mode);
  if (sha256Of(readFileSync(abs)) !== entry.sha256) throw new CrashpilotError('written file does not match its checksum');
}

function restoreExisting(dir, abs, entry) {
  const bytes = readBlob(dir, entry.blob);
  if (bytes === null) throw new CrashpilotError('stored copy is missing');
  if (sha256Of(bytes) !== entry.sha256) throw new CrashpilotError('stored copy does not match its checksum');
  writeVerified(abs, bytes, entry);
}

// Only the bytes CrashPilot itself wrote (the marked checksum) may be replaced; anything else is the user's work.
function assertWrittenByCrashpilot(current, entry) {
  if (entry.marked === null || entry.marked === undefined || current !== entry.marked) {
    throw new CrashpilotError(CHANGED_OUTSIDE);
  }
}

/** Restores one entry and returns what happened to it: 'restored', 'removed' or 'unchanged'. */
function restoreEntry(rootReal, dir, entry) {
  const { abs, missingDir } = resolveTarget(rootReal, entry.path);
  const stat = lstatSync(abs, { throwIfNoEntry: false }) ?? null;
  assertWritableTarget(stat);
  const current = stat === null ? null : currentChecksum(abs);
  // An oversize file has no checksum here; it is never one CrashPilot wrote, and it must not pass for "absent".
  if (stat !== null && current === null) throw new CrashpilotError(CHANGED_OUTSIDE);
  if (current === entry.sha256) return 'unchanged';
  assertWrittenByCrashpilot(current, entry);
  if (!entry.existed) {
    unlinkSync(abs);
    return 'removed';
  }
  if (missingDir !== null) throw new CrashpilotError('parent directory is missing');
  restoreExisting(dir, abs, entry);
  return 'restored';
}

function tryRemoveDir(abs) {
  const stat = lstatSync(abs, { throwIfNoEntry: false });
  if (stat === undefined) return 'gone';
  if (!stat.isDirectory()) return 'stop';
  try {
    rmdirSync(abs);
    return 'removed';
  } catch {
    return 'stop';
  }
}

/** Removes, deepest first, the directories created after the snapshot, up to the first one missing at save; stops at a non-empty one. */
function removeCreatedDirs(rootReal, entry) {
  const removed = [];
  let current = dirname(entry.path);
  while (current !== '.') {
    const outcome = tryRemoveDir(join(rootReal, current));
    if (outcome === 'stop') break;
    if (outcome === 'removed') removed.push(current);
    if (current === entry.missingDir) break;
    current = dirname(current);
  }
  return removed;
}

function collectRemovedDirs(rootReal, entries) {
  const removedDirs = [];
  for (const entry of entries) {
    for (const dir of removeCreatedDirs(rootReal, entry)) {
      if (!removedDirs.includes(dir)) removedDirs.push(dir);
    }
  }
  return removedDirs;
}

/**
 * Puts back, byte for byte, every saved file that still holds the bytes CrashPilot marked; removes such files that
 * did not exist at save, and the directories created since, when empty. A file that equals its snapshot is left
 * alone. A file changed outside CrashPilot, or one that cannot be restored or verified, is listed in `failed`.
 */
export function restoreSnapshot(root, issueId) {
  const { rootReal, dir, manifest } = loadSnapshot(root, issueId);
  const result = { restored: [], removed: [], removedDirs: [], failed: [] };
  const removedEntries = [];
  for (const entry of manifest.files) {
    try {
      const outcome = restoreEntry(rootReal, dir, entry);
      if (outcome === 'restored') result.restored.push(entry.path);
      if (outcome === 'removed') result.removed.push(entry.path);
      if (!entry.existed && entry.missingDir !== null) removedEntries.push(entry);
    } catch (error) {
      result.failed.push(failRestore(entry.path, describeError(error)));
    }
  }
  result.removedDirs = collectRemovedDirs(rootReal, removedEntries);
  return result;
}

function hasChanged(rootReal, entry) {
  try {
    const { abs } = resolveTarget(rootReal, entry.path);
    const stat = lstatSync(abs, { throwIfNoEntry: false });
    if (!entry.existed) return stat !== undefined;
    if (stat === undefined || !stat.isFile() || stat.size > MAX_SNAPSHOT_BYTES) return true;
    return currentChecksum(abs) !== entry.sha256 || (stat.mode & MODE_MASK) !== entry.mode;
  } catch {
    return true;
  }
}

/** Reports, for each saved path, whether it differs from the snapshot. Read-only. */
export function snapshotStatus(root, issueId) {
  const { rootReal, manifest } = loadSnapshot(root, issueId);
  return { files: manifest.files.map((entry) => ({ path: entry.path, changed: hasChanged(rootReal, entry) })) };
}

function planMarks(rootReal, manifest, paths) {
  if (!Array.isArray(paths) || paths.length === 0) throw new CrashpilotError('no paths given');
  const byPath = new Map(manifest.files.map((entry) => [entry.path, entry]));
  const rels = [...new Set(paths.map(normalizeRelPath))];
  return rels.map((rel) => {
    const entry = byPath.get(rel);
    if (!entry) throw new CrashpilotError('path is not in the snapshot');
    const { abs } = resolveTarget(rootReal, rel);
    const stat = statSnapshotTarget(abs);
    if (stat === null) throw new CrashpilotError('path is missing');
    return { entry, sha256: sha256Of(readTargetBytes({ abs, stat })) };
  });
}

/**
 * Records, for each path already in the snapshot, the sha256 of the bytes CrashPilot just wrote, so `restore` can
 * tell its own writes from later edits. Every path is checked before the manifest is written, once.
 */
export function markSnapshot(root, issueId, paths) {
  const { rootReal, dir, manifest } = loadSnapshot(root, issueId);
  const marks = planMarks(rootReal, manifest, paths);
  for (const { entry, sha256 } of marks) entry.marked = sha256;
  writeManifest(dir, manifest);
  return { files: marks.map(({ entry }) => ({ path: entry.path, marked: entry.marked })) };
}
