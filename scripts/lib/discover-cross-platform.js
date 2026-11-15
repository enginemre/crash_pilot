import { posix } from 'node:path';
import { readCapped } from './read-capped.js';

const GRADLE_FILES = ['build.gradle.kts', 'build.gradle'];
const KMP_MARKERS = [
  'kotlin("multiplatform")',
  'org.jetbrains.kotlin.multiplatform',
  'libs.plugins.kotlinMultiplatform',
];
const FLUTTER_KEY = /^flutter:/m;
const FLUTTER_SDK_DEPENDENCY = /^\s+sdk:\s*flutter\s*$/m;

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
