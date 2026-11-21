const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Optional word segments joined by / _ - (release/, android-), then an optional v. A segment cannot start
// with a digit, so "foo-4-12.0" is not read as version 12.0.
const TAG_PREFIX = '(?:[A-Za-z][A-Za-z0-9]*[/_-])*v?';
const DOTTED_TAG = new RegExp(`^${TAG_PREFIX}(\\d+(?:\\.\\d+)+)$`);
const NUMERIC_VERSION = /^\d+(?:\.\d+)*$/;

function compareVersions(left, right) {
  const a = left.split('.').map(Number);
  const b = right.split('.').map(Number);
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

/** Returns the first tag (sorted) that names exactly this version, or null. */
export function findTagForVersion(tags, versionName) {
  const exact = new RegExp(`^${TAG_PREFIX}${escapeRegExp(versionName)}$`);
  return [...tags].sort().find((tag) => exact.test(tag)) ?? null;
}

/** Returns { tag, version } for the highest dotted-numeric tag version below versionName, or null. */
export function findPreviousTag(tags, versionName) {
  if (!NUMERIC_VERSION.test(versionName)) return null;
  let best = null;
  for (const tag of [...tags].sort()) {
    const version = DOTTED_TAG.exec(tag)?.[1];
    if (version === undefined || compareVersions(version, versionName) >= 0) continue;
    if (best === null || compareVersions(version, best.version) > 0) best = { tag, version };
  }
  return best;
}
