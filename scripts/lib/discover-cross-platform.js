import { closeSync, openSync, readSync } from 'node:fs';
import { join, posix } from 'node:path';

const MAX_READ_BYTES = 2 * 1024 * 1024;
const GRADLE_FILES = ['build.gradle.kts', 'build.gradle'];
const KMP_MARKERS = [
  'kotlin("multiplatform")',
  'org.jetbrains.kotlin.multiplatform',
  'libs.plugins.kotlinMultiplatform',
];
const FLUTTER_KEY = /^flutter:/m;
const FLUTTER_SDK_DEPENDENCY = /^\s+sdk:\s*flutter\s*$/m;

/** Reads at most MAX_READ_BYTES of a file; returns null when unreadable. */
function readCapped(root, relPath) {
  let fd;
  try {
    fd = openSync(join(root, relPath), 'r');
    const buffer = Buffer.alloc(MAX_READ_BYTES);
    const bytesRead = readSync(fd, buffer, 0, MAX_READ_BYTES, 0);
    return buffer.toString('utf8', 0, bytesRead);
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function filesNamed(files, names) {
  return files.filter((file) => names.includes(posix.basename(file)));
}

function anyFileMatches(root, candidates, predicate) {
  return candidates.some((file) => {
    const content = readCapped(root, file);
    return content !== null && predicate(content);
  });
}

function isFlutterPubspec(content) {
  return FLUTTER_KEY.test(content) || FLUTTER_SDK_DEPENDENCY.test(content);
}

function declaresReactNative(content) {
  try {
    const pkg = JSON.parse(content);
    return Boolean(pkg?.dependencies?.['react-native'] || pkg?.devDependencies?.['react-native']);
  } catch {
    return false;
  }
}

function declaresKmp(content) {
  return KMP_MARKERS.some((marker) => content.includes(marker));
}

/** Reports which cross-platform frameworks a project uses; discovery only, never throws. */
export function detectCrossPlatform(root, files) {
  return {
    flutter: anyFileMatches(root, filesNamed(files, ['pubspec.yaml']), isFlutterPubspec),
    reactNative: anyFileMatches(root, filesNamed(files, ['package.json']), declaresReactNative),
    kmp: anyFileMatches(root, filesNamed(files, GRADLE_FILES), declaresKmp),
  };
}
