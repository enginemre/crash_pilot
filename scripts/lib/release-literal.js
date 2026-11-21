import { describeGitError } from './release-git-error.js';

const MAX_SAME_BASE_DEPTH = 3;
const PATHSPECS =['*.gradle', '*.gradle.kts', '*.properties', '*.toml', 'buildSrc/**', 'build-logic/**'];
const COMMIT_HASH = /^[0-9a-f]{40,64}$/;
// versionName / VERSION_NAME / const val versionName, then an optional type or operator, then the value.
// The gap excludes digits so the value cannot start mid-number (VERSION_NAME=4.11.3 must not read as 3).
const VERSION_KEY = '(?:versionName|VERSION_NAME)\\b[^"\'\\n0-9]{0,30}["\']?';

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function parseCommitLine(line) {
  const [commit, date] = line.split('\t');
  return COMMIT_HASH.test(commit) ? { commit, date: date ?? null } : null;
}

/**
 * Commits with a changed line mentioning the literal in version files, oldest first. -G rather than -S:
 * -S only lists commits that change the literal's occurrence count, and 9.8.13-SNAPSHOT -> 9.8.13 does not.
 */
function listCandidateCommits(git, repo, versionName) {
  const pattern = versionName.replace(/[.+]/g, '\\$&');
  const output = git(repo, ['log', '--reverse', '--format=%H%x09%cI', `-G${pattern}`, '--', ...PATHSPECS]);
  return output.split('\n').map(parseCommitLine).filter(Boolean);
}

function readVersionDiff(git, repo, commit) {
  return git(repo, ['show', '--format=', '-U0', '--no-color', '--no-ext-diff', '--no-textconv', commit, '--', ...PATHSPECS]);
}

/** Splits a zero-context diff into hunks with their added and removed lines. */
export function parseHunks(diffText) {
  const hunks = [];
  let file = null;
  let hunk = null;
  for (const line of diffText.split('\n')) {
    if (line.startsWith('diff --git ')) {
      hunk = null;
    } else if (hunk === null && line.startsWith('+++ ')) {
      file = line.slice(4).replace(/^b\//, '');
    } else if (line.startsWith('@@')) {
      hunk = { file, added: [], removed: [] };
      hunks.push(hunk);
    } else if (hunk !== null && line.startsWith('+')) {
      hunk.added.push(line.slice(1));
    } else if (hunk !== null && line.startsWith('-')) {
      hunk.removed.push(line.slice(1));
    }
  }
  return hunks;
}

function buildAddedPattern(versionName) {
  // Boundaries stop 4.12.0 from matching inside 14.12.0, 4.12.01, 4.12.0.1 or 4.12.0-rc1.
  return new RegExp(`${VERSION_KEY}(?<![0-9A-Za-z.])${escapeRegExp(versionName)}(?![0-9A-Za-z_+-]|\\.[0-9A-Za-z])`);
}

const numericBase = (version) => /^\d+(?:\.\d+)*/.exec(version)?.[0] ?? version;

/**
 * Picks the removed version literal. A removed literal that shares the numeric base (9.8.13-SNAPSHOT
 * replaced by 9.8.13) is the same release, so it is returned as `sameBase` instead of `previous`.
 */
function findRemovedVersion(removedLines, versionName) {
  const pattern = new RegExp(`${VERSION_KEY}(\\d[0-9A-Za-z._+-]*)`);
  let sameBase = null;
  for (const line of removedLines) {
    const version = pattern.exec(line)?.[1];
    if (version === undefined || version === versionName) continue;
    if (numericBase(version) !== numericBase(versionName)) return { previous: version, sameBase };
    sameBase ??= version;
  }
  return { previous: null, sameBase };
}

/** Returns { file, previousVersion, sameBaseVersion } when a hunk adds the literal next to a version key, else null. */
export function findIntroduction(hunks, versionName) {
  const added = buildAddedPattern(versionName);
  const hunk = hunks.find((candidate) => candidate.added.some((line) => added.test(line)));
  if (!hunk) return null;
  const { previous, sameBase } = findRemovedVersion(hunk.removed, versionName);
  return { file: hunk.file, previousVersion: previous, sameBaseVersion: sameBase };
}

/** A failing `git show` skips that candidate (noted) instead of aborting the search. */
function readIntroduction(git, repo, commit, versionName, notes) {
  try {
    return findIntroduction(parseHunks(readVersionDiff(git, repo, commit)), versionName);
  } catch (error) {
    notes.push(`skipped commit ${commit.slice(0, 12)}: ${describeGitError(error)}`);
    return null;
  }
}

/** The earlier release is found through the same-base literal's own introduction (SNAPSHOT or rc before the release). */
function followSameBase(git, repo, introduction, notes, depth) {
  if (introduction.previousVersion !== null || introduction.sameBaseVersion === null || depth >= MAX_SAME_BASE_DEPTH) {
    return introduction.previousVersion;
  }
  return findLiteralIntroduction(git, repo, introduction.sameBaseVersion, notes, depth + 1)?.previousVersion ?? null;
}

/** Oldest commit whose diff adds the literal as a version value: { commit, date, file, previousVersion } or null. */
export function findLiteralIntroduction(git, repo, versionName, notes = [], depth = 0) {
  for (const { commit, date } of listCandidateCommits(git, repo, versionName)) {
    const introduction = readIntroduction(git, repo, commit, versionName, notes);
    if (!introduction) continue;
    const previousVersion = followSameBase(git, repo, introduction, notes, depth);
    return { commit, date, file: introduction.file, previousVersion };
  }
  return null;
}
