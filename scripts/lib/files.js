import { posix } from 'node:path';
import { readCapped } from './read-capped.js';
import { stripGradleComments } from './gradle-text.js';

export const GRADLE_BUILD_NAMES = ['build.gradle', 'build.gradle.kts'];

export function isGradleBuildFile(file) {
  return GRADLE_BUILD_NAMES.includes(posix.basename(file));
}

/** Code-unit order, so the result does not depend on the machine's locale. */
export function compareText(a, b) {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

export function sortedUnique(values) {
  return [...new Set(values)].sort(compareText);
}

/** Capped read of every file; unreadable files yield an empty string. */
export function readAll(root, files, maxBytes) {
  return files.map((file) => readCapped(root, file, maxBytes) ?? '');
}

/** Comment-stripped text of every Gradle build file, keyed by path, so detectors share one read. */
export function readGradleSources(root, files) {
  const paths = files.filter(isGradleBuildFile);
  return new Map(readAll(root, paths).map((text, i) => [paths[i], stripGradleComments(text)]));
}
