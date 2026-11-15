import { posix } from 'node:path';
import { readCapped } from './read-capped.js';
import { sortedUnique } from './files.js';
import { normalizeCatalogEntries, stripGradleComments } from './gradle-text.js';

const ANDROID_BUILD_FILES = ['build.gradle', 'build.gradle.kts', 'libs.versions.toml'];
const TEST_SOURCE_SET = /^(?:(.+)\/)?src\/((?:test|androidTest)(?!Fixtures)(?:[A-Z][^/]*)?)\//;
const XCTEST_SWIFT = /^\s*(?:@testable\s+)?import\s+XCTest\b/m;
const SWIFT_TESTING = /^\s*(?:@testable\s+)?import\s+Testing\b/m;

const FRAMEWORK_MARKERS = { junit4: /(^|[^.\w])junit:junit(?![\w-])/, junit5: ['org.junit.jupiter', 'junit-bom'], kotest: 'io.kotest' };
const MOCKING_MARKERS = { mockk: 'io.mockk', mockito: 'org.mockito' };
const LIBRARY_MARKERS = {
  turbine: 'app.cash.turbine',
  'coroutines-test': 'kotlinx-coroutines-test',
  robolectric: 'org.robolectric',
  truth: 'com.google.truth',
};

function matchesMarker(marker, text) {
  return marker instanceof RegExp ? marker.test(text) : text.includes(marker);
}

function matchingKeys(markers, text) {
  return Object.keys(markers).filter((key) => [markers[key]].flat().some((marker) => matchesMarker(marker, text)));
}

function readBuildFile(root, file) {
  const content = readCapped(root, file) ?? '';
  if (!file.endsWith('.toml')) return stripGradleComments(content);
  const { text, coordinates } = normalizeCatalogEntries(content);
  return [text, ...coordinates].join('\n');
}

function readAll(root, files) {
  return files.map((file) => readBuildFile(root, file)).join('\n');
}

function findTestSourceSets(files) {
  const dirs = files.map((file) => TEST_SOURCE_SET.exec(file)).filter(Boolean)
    .map(([, module, set]) => (module ? `${module}/src/${set}` : `src/${set}`));
  return sortedUnique(dirs);
}

function detectAndroid(root, files) {
  const buildFiles = files.filter((file) => ANDROID_BUILD_FILES.includes(posix.basename(file)));
  if (buildFiles.length === 0) return null;
  const text = readAll(root, buildFiles);
  return {
    frameworks: sortedUnique(matchingKeys(FRAMEWORK_MARKERS, text)),
    mocking: sortedUnique(matchingKeys(MOCKING_MARKERS, text)),
    libraries: sortedUnique(matchingKeys(LIBRARY_MARKERS, text)),
    testSourceSets: findTestSourceSets(files),
  };
}

function frameworksInSource(file, content) {
  if (file.endsWith('.swift')) {
    return [XCTEST_SWIFT.test(content) && 'xctest', SWIFT_TESTING.test(content) && 'swift-testing'];
  }
  return [content.includes('XCTest') && 'xctest'];
}

/** `AppTests/X.swift` names target AppTests; a SwiftPM `Tests/CoreTests/X.swift` names CoreTests. */
function testTargetName(file) {
  const [top, second] = file.split('/');
  if (top === 'Tests' && file.split('/').length > 2) return second;
  return file.includes('/') && top.endsWith('Tests') ? top : null;
}

function detectIos(root, files) {
  const frameworks = [];
  const targets = [];
  for (const file of files.filter((f) => f.endsWith('.swift') || f.endsWith('.m'))) {
    const found = frameworksInSource(file, readCapped(root, file) ?? '').filter(Boolean);
    frameworks.push(...found);
    const target = testTargetName(file);
    if (found.length > 0 && target) targets.push(target);
  }
  const hasProject = files.some((file) => posix.basename(file) === 'project.pbxproj');
  if (frameworks.length === 0 && !hasProject) return null;
  return { frameworks: sortedUnique(frameworks), testTargets: sortedUnique(targets) };
}

/** Detects the Android and iOS test stacks a project already uses; discovery only, never throws. */
export function detectTestStack(root, files) {
  return { android: detectAndroid(root, files), ios: detectIos(root, files) };
}
