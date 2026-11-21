const PATHSPECS = ['*.gradle', '*.gradle.kts', '*.properties', '*.toml', 'buildSrc/**', 'build-logic/**'];
const COMMIT_HASH = /^[0-9a-f]{40,64}$/;
// versionName / VERSION_NAME / const val versionName, then an optional type or operator, then the value.
// The gap excludes digits so the value cannot start mid-number (VERSION_NAME=4.11.3 must not read as 3).
const VERSION_KEY = '(?:versionName|VERSION_NAME)\\b[^"\'\\n0-9]{0,30}["\']?';

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function parseCommitLine(line) {
  const [commit, date] = line.split('\t');
  return COMMIT_HASH.test(commit) ? { commit, date: date ?? null } : null;
}

/** Commits that changed the count of the literal in version files, oldest first. */
function listCandidateCommits(git, repo, versionName) {
  const output = git(repo, ['log', '--reverse', '--format=%H%x09%cI', `-S${versionName}`, '--', ...PATHSPECS]);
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

function findRemovedVersion(removedLines, versionName) {
  const pattern = new RegExp(`${VERSION_KEY}(\\d[0-9A-Za-z._+-]*)`);
  for (const line of removedLines) {
    const version = pattern.exec(line)?.[1];
    if (version !== undefined && version !== versionName) return version;
  }
  return null;
}

/** Returns { file, previousVersion } when a hunk adds the literal next to a version key, else null. */
export function findIntroduction(hunks, versionName) {
  const added = buildAddedPattern(versionName);
  const hunk = hunks.find((candidate) => candidate.added.some((line) => added.test(line)));
  if (!hunk) return null;
  return { file: hunk.file, previousVersion: findRemovedVersion(hunk.removed, versionName) };
}

/** Oldest commit whose diff adds the literal as a version value: { commit, date, file, previousVersion } or null. */
export function findLiteralIntroduction(git, repo, versionName) {
  for (const { commit, date } of listCandidateCommits(git, repo, versionName)) {
    const introduction = findIntroduction(parseHunks(readVersionDiff(git, repo, commit)), versionName);
    if (introduction) return { commit, date, ...introduction };
  }
  return null;
}
