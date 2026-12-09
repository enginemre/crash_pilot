import { lstatSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  CrashpilotError, assertExistingRoot, ensureCrashpilotDir, findChildDir, findCrashpilotDir, sanitizeIssueId, writeReplacing,
} from './crashpilot-dir.js';
import { readCapped, readCappedBuffer } from './read-capped.js';
import { MAX_SNAPSHOT_BYTES, assertNotProtected, normalizeRelPath } from './snapshot-paths.js';

const MANIFEST_NAME = 'manifest.json';
const MANIFEST_VERSION = 1;
const SHA256 = /^[0-9a-f]{64}$/;
const BLOB_NAME = /^files\/\d{1,6}$/;
const MAX_MODE = 0o7777;

function corrupt() {
  return new CrashpilotError('snapshot manifest is corrupt');
}

function isValidMode(value) {
  return Number.isInteger(value) && value >= 0 && value <= MAX_MODE;
}

function assertPathIsClean(path) {
  if (typeof path !== 'string' || normalizeRelPath(path) !== path) throw corrupt();
  assertNotProtected(path.split('/'));
}

function assertContentFields(entry) {
  const hasBlob = typeof entry.blob === 'string' && BLOB_NAME.test(entry.blob)
    && typeof entry.sha256 === 'string' && SHA256.test(entry.sha256) && isValidMode(entry.mode);
  const hasNone = entry.blob === null && entry.sha256 === null && entry.mode === null;
  if (entry.existed ? !hasBlob : !hasNone) throw corrupt();
}

function assertEntryShape(entry) {
  if (entry === null || typeof entry !== 'object' || typeof entry.existed !== 'boolean') throw corrupt();
  if (entry.dirty !== null && typeof entry.dirty !== 'boolean') throw corrupt();
  // `marked` is absent in a manifest saved before `mark` existed; that reads as not marked.
  if (entry.marked !== undefined && entry.marked !== null && !(typeof entry.marked === 'string' && SHA256.test(entry.marked))) throw corrupt();
  assertContentFields(entry);
}

// A missing directory must be an ancestor of the file: restore removes it, so it may never point elsewhere.
function assertMissingDir(entry) {
  if (entry.missingDir === null) return;
  if (entry.existed || typeof entry.missingDir !== 'string') throw corrupt();
  if (!entry.path.startsWith(`${entry.missingDir}/`)) throw corrupt();
}

function assertEntry(entry) {
  try {
    assertEntryShape(entry);
    assertPathIsClean(entry.path);
    assertMissingDir(entry);
  } catch {
    throw corrupt();
  }
}

/** Throws a corrupt-manifest refusal unless `manifest` is exactly what saveSnapshot writes. */
export function assertManifest(manifest) {
  const valid = manifest !== null && typeof manifest === 'object' && manifest.version === MANIFEST_VERSION
    && typeof manifest.session === 'string' && manifest.session !== '' && Array.isArray(manifest.files);
  if (!valid) throw corrupt();
  manifest.files.forEach(assertEntry);
  if (new Set(manifest.files.map((entry) => entry.path)).size !== manifest.files.length) throw corrupt();
  return manifest;
}

/** Locates an existing snapshot directory without creating anything; returns null when there is none. */
export function findSnapshotDir(root, issueId) {
  assertExistingRoot(root);
  const name = sanitizeIssueId(issueId);
  const crashpilotDir = findCrashpilotDir(root);
  const snapshotsDir = crashpilotDir && findChildDir(crashpilotDir, 'snapshots');
  return snapshotsDir && findChildDir(snapshotsDir, name);
}

/** Creates or verifies <root>/.crashpilot/snapshots/<safe id>/files and returns the snapshot directory. */
export function createSnapshotDir(root, issueId) {
  return dirname(ensureCrashpilotDir(root, 'snapshots', sanitizeIssueId(issueId), 'files'));
}

/** Reads and validates the manifest of a snapshot directory; null when it has none. */
export function readManifest(dir) {
  const stat = lstatSync(join(dir, MANIFEST_NAME), { throwIfNoEntry: false });
  if (stat === undefined) return null;
  if (!stat.isFile()) throw corrupt();
  try {
    return assertManifest(JSON.parse(readCapped(dir, MANIFEST_NAME)));
  } catch (error) {
    throw error instanceof CrashpilotError ? error : corrupt();
  }
}

export function writeManifest(dir, manifest) {
  writeReplacing(join(dir, MANIFEST_NAME), `${JSON.stringify(manifest, null, 2)}\n`);
}

/** Reads the manifest of the snapshot for `issueId`, refusing when there is none. Returns the real root too. */
export function loadSnapshot(root, issueId) {
  const dir = findSnapshotDir(root, issueId);
  const manifest = dir && readManifest(dir);
  if (!manifest) throw new CrashpilotError('no snapshot for this issue');
  return { rootReal: realpathSync(root), dir, manifest };
}

/** Reads a stored blob; null when it is missing, not a plain file or over the size cap. */
export function readBlob(dir, blob) {
  const stat = lstatSync(join(dir, blob), { throwIfNoEntry: false });
  if (stat === undefined || !stat.isFile() || stat.size > MAX_SNAPSHOT_BYTES) return null;
  return readCappedBuffer(dir, blob, MAX_SNAPSHOT_BYTES);
}
