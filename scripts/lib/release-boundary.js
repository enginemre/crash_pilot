import { execFileSync } from 'node:child_process';
import { describeGitError } from './release-git-error.js';
import { findLiteralIntroduction } from './release-literal.js';
import { findPreviousTag, findTagsForVersion } from './release-tags.js';

const VERSION_NAME = /^[0-9A-Za-z._+-]{1,64}$/;
const GIT_TIMEOUT_MS = 10_000;
const GIT_MAX_BUFFER = 64 * 1024 * 1024;

/** Runs one read-only git command in the repo; callers pass only log, show, tag, rev-parse and rev-list. */
export function runGit(repo, args) {
  return execFileSync('git', ['-C', repo, ...args], {
    encoding: 'utf8',
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: GIT_MAX_BUFFER,
    // C locale keeps git's messages untranslated; the not-a-repository check reads stderr.
    env: { ...process.env, LC_ALL: 'C', LANG: 'C' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function fail(code, message) {
  return Object.assign(new Error(message), { code });
}

/** Splits a Crashlytics display version such as "4.12.0 (4120)" into name and code. */
export function parseDisplayVersion(display) {
  const text = String(display).trim();
  const open = text.lastIndexOf('(');
  if (open === -1 || !text.endsWith(')')) return { name: text, code: null };
  const code = text.slice(open + 1, -1).trim();
  return { name: text.slice(0, open).trim(), code: code === '' ? null : code };
}

function assertVersionName(versionName) {
  if (typeof versionName !== 'string' || !VERSION_NAME.test(versionName)) {
    throw fail('INVALID_VERSION', 'invalid version: expected 1-64 characters of [0-9A-Za-z._+-]');
  }
}

function assertRepository(git, repo) {
  try {
    git(repo, ['rev-parse', '--git-dir']);
  } catch (error) {
    if (String(error?.stderr ?? '').includes('not a git repository')) throw fail('NOT_A_REPOSITORY', 'not a git repository');
    throw fail('GIT_FAILED', `git rev-parse failed: ${describeGitError(error)}`);
  }
}

function commitDate(git, repo, commit) {
  return git(repo, ['log', '-1', '--format=%cI', commit]).trim();
}

function listTags(git, repo) {
  return git(repo, ['tag', '--list']).split('\n').map((tag) => tag.trim()).filter(Boolean);
}

function resolveTag(git, repo, tag) {
  return git(repo, ['rev-list', '-n', '1', `refs/tags/${tag}`]).trim();
}

/** The preferred tag for a version; when several match, a fixed-phrase note names the one used. */
function tagForVersion({ tags, notes }, versionName) {
  const [tag = null, ...others] = findTagsForVersion(tags, versionName);
  if (others.length > 0) notes.push(`several tags match ${versionName}; using ${tag}`);
  return tag;
}

function locatePreviousTag(context, versionName) {
  const { git, repo, tags, notes } = context;
  const earlier = findPreviousTag(tags, versionName);
  if (earlier === null) {
    notes.push(`no earlier version tag before ${versionName}`);
    return null;
  }
  return { version: earlier.version, commit: resolveTag(git, repo, tagForVersion(context, earlier.version)), source: 'tag' };
}

function locateByTag(context, versionName) {
  const { git, repo, notes } = context;
  const tag = tagForVersion(context, versionName);
  if (tag === null) return null;
  const commit = resolveTag(git, repo, tag);
  const boundary = { commit, date: commitDate(git, repo, commit), source: 'tag', ref: tag };
  // The boundary is already known; a failure while resolving the previous tag must not discard it.
  return { boundary, previous: attempt(notes, 'previous tag lookup', () => locatePreviousTag(context, versionName)) };
}

function locatePreviousCommit(context, previousVersion, boundaryCommit) {
  const { git, repo, notes } = context;
  const tag = tagForVersion(context, previousVersion);
  if (tag !== null) return { commit: resolveTag(git, repo, tag), source: 'tag' };
  const introduction = findLiteralIntroduction(git, repo, previousVersion, notes);
  const commit = introduction && introduction.commit !== boundaryCommit ? introduction.commit : null;
  return { commit, source: 'version-literal' };
}

function previousNotFoundNote({ chainEnded }, versionName) {
  if (chainEnded) return `${versionName} replaced a same-base pre-release literal; the chain ended without an earlier version`;
  return `previous version not found in the commit that introduced ${versionName}`;
}

function locateByLiteral(context, versionName) {
  const { git, repo, notes } = context;
  const introduction = findLiteralIntroduction(git, repo, versionName, notes);
  if (introduction === null) return null;
  const boundary = { commit: introduction.commit, date: introduction.date, source: 'version-literal', ref: null };
  if (introduction.previousVersion === null) {
    notes.push(previousNotFoundNote(introduction, versionName));
    return { boundary, previous: null };
  }
  const located =
    attempt(notes, 'previous commit lookup', () => locatePreviousCommit(context, introduction.previousVersion, boundary.commit)) ??
    { commit: null, source: 'version-literal' };
  return { boundary, previous: { version: introduction.previousVersion, ...located } };
}

/** Runs one lookup; a git failure becomes a note (fixed vocabulary only) so the rest of the answer survives. */
function attempt(notes, label, lookup) {
  try {
    return lookup();
  } catch (error) {
    notes.push(`${label} failed: ${describeGitError(error)}`);
    return null;
  }
}

/** Finds the commit where versionName was introduced, by release tag first, then by the version literal. */
export function findReleaseBoundary(repo, versionName, { git = runGit } = {}) {
  assertVersionName(versionName);
  assertRepository(git, repo);
  const notes = [];
  const context = { git, repo, notes, tags: [] };
  attempt(notes, 'tag listing', () => {
    context.tags = listTags(git, repo);
  });
  const found =
    attempt(notes, 'tag lookup', () => locateByTag(context, versionName)) ??
    attempt(notes, 'version literal search', () => locateByLiteral(context, versionName));
  if (found === null) {
    notes.push(`no tag or version literal for ${versionName}`);
    return { version: versionName, boundary: null, previous: null, notes };
  }
  return { version: versionName, ...found, notes };
}
