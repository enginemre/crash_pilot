import { describeGitError } from './release-git-error.js';

const MAX_SAME_BASE_DEPTH = 3;
const PATHSPECS = [
  '*.gradle', '*.gradle.kts', '*.properties', '*.toml', 'buildSrc/**', 'build-logic/**',
  '*.pbxproj', '*.xcconfig', '*.plist', '*project.yml', '*Project.swift', 'Tuist/**',
];
const COMMIT_HASH = /^[0-9a-f]{40,64}$/;
// versionName / VERSION_NAME / const val versionName, then an optional type or operator, then the value.
// The gap excludes digits so the value cannot start mid-number (VERSION_NAME=4.11.3 must not read as 3).
// iOS: MARKETING_VERSION in pbxproj / xcconfig / XcodeGen / Tuist; its gap may hold quotes (`"KEY": "4.12.0"`).
const VERSION_KEY = '(?:(?:versionName|VERSION_NAME)\\b[^"\'\\n0-9]{0,30}["\']?|MARKETING_VERSION\\b[^\\n0-9]{0,30})';
// Info.plist keeps the value on the line after its key.
const PLIST_KEY = 'CFBundleShortVersionString';
const PLIST_STRING = /^\s*<string>([^<]*)<\/string>\s*$/;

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
  return git(repo, ['show', '--format=', '-U1', '--no-color', '--no-ext-diff', '--no-textconv', commit, '--', ...PATHSPECS]);
}

/** Splits a one-line-context diff into hunks with their added and removed lines. */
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
      hunk = { file, added: [], removed: [], newLines: [] };
      hunks.push(hunk);
    } else if (hunk !== null && line.startsWith('+')) {
      hunk.added.push(line.slice(1));
      hunk.newLines.push({ added: true, text: line.slice(1) });
    } else if (hunk !== null && line.startsWith('-')) {
      hunk.removed.push(line.slice(1));
    } else if (hunk !== null && line.startsWith(' ')) {
      hunk.newLines.push({ added: false, text: line.slice(1) });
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
const isPlistFile = (file) => typeof file === 'string' && file.endsWith('.plist');

/** An added `<string>version</string>` whose preceding line in the new file is the CFBundleShortVersionString key. */
function addsPlistVersion(hunk, versionName) {
  return hunk.newLines.some(
    (line, index) => line.added && index > 0 && hunk.newLines[index - 1].text.includes(`<key>${PLIST_KEY}</key>`) && PLIST_STRING.exec(line.text)?.[1] === versionName,
  );
}

function findRemovedVersion(hunk, versionName) {
  const pattern = new RegExp(`${VERSION_KEY}(\\d[0-9A-Za-z._+-]*)`);
  const isPlist = isPlistFile(hunk.file);
  let sameBase = null;
  for (const line of hunk.removed) {
    const version = (isPlist ? PLIST_STRING.exec(line)?.[1] : pattern.exec(line)?.[1]) ?? undefined;
    if (version === undefined || version === versionName) continue;
    if (numericBase(version) !== numericBase(versionName)) return { previous: version, sameBase };
    sameBase ??= version;
  }
  return { previous: null, sameBase };
}

/** Returns { file, previousVersion, sameBaseVersion } when a hunk adds the literal next to a version key, else null. */
export function findIntroduction(hunks, versionName) {
  const added = buildAddedPattern(versionName);
  const hunk = hunks.find((candidate) =>
    isPlistFile(candidate.file) ? addsPlistVersion(candidate, versionName) : candidate.added.some((line) => added.test(line)),
  );
  if (!hunk) return null;
  const { previous, sameBase } = findRemovedVersion(hunk, versionName);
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

/**
 * The earlier release is found through the same-base literal's own introduction (SNAPSHOT or rc before the release).
 * Its history search is a full `git log -G`, so a failure there is a note, not the loss of the boundary.
 */
function followSameBase(git, repo, introduction, notes, depth) {
  const { previousVersion, sameBaseVersion } = introduction;
  if (previousVersion !== null) return { previousVersion, chainEnded: false };
  if (sameBaseVersion === null) return { previousVersion: null, chainEnded: false };
  if (depth < MAX_SAME_BASE_DEPTH) {
    try {
      const earlier = findLiteralIntroduction(git, repo, sameBaseVersion, notes, depth + 1)?.previousVersion ?? null;
      if (earlier !== null) return { previousVersion: earlier, chainEnded: false };
    } catch (error) {
      notes.push(`same-base lookup failed: ${describeGitError(error)}`);
    }
  }
  return { previousVersion: null, chainEnded: true };
}

/** Oldest commit whose diff adds the literal as a version value: { commit, date, file, previousVersion, chainEnded } or null. */
export function findLiteralIntroduction(git, repo, versionName, notes = [], depth = 0) {
  for (const { commit, date } of listCandidateCommits(git, repo, versionName)) {
    const introduction = readIntroduction(git, repo, commit, versionName, notes);
    if (!introduction) continue;
    const { previousVersion, chainEnded } = followSameBase(git, repo, introduction, notes, depth);
    return { commit, date, file: introduction.file, previousVersion, chainEnded };
  }
  return null;
}
