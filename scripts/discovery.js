import { realpathSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { walkFiles } from './lib/walk.js';
import { readCapped } from './lib/read-capped.js';
import { stripGradleComments } from './lib/gradle-text.js';
import { discoverAndroidApps } from './lib/discover-android.js';
import { discoverDeclaredFlavors } from './lib/discover-flavors.js';
import { discoverIosApps } from './lib/discover-ios.js';
import { detectCrossPlatform } from './lib/discover-cross-platform.js';
import { detectTestStack } from './lib/discover-test-stack.js';
import { detectSymbolUpload, symbolUploadWarnings } from './lib/discover-symbols.js';
import { loadConfig } from './lib/load-config.js';

const PREFIX = 'crashpilot-discovery:';
const GRADLE_BUILD_FILE = /(?:^|\/)build\.gradle(?:\.kts)?$/;
const ANDROID_PLUGIN = /com\.android\.(?:application|library)|libs\.plugins\.android\.(?:application|library)/;

function hasAndroidGradle(root, files) {
  return files
    .filter((file) => GRADLE_BUILD_FILE.test(file))
    .some((file) => ANDROID_PLUGIN.test(stripGradleComments(readCapped(root, file) ?? '')));
}

function walkProject(root) {
  const warnings = [];
  const files = walkFiles(root, { onSkip: (path, reason) => warnings.push(`${path}: ${reason}`) });
  return { files, warnings };
}

function collectPlatforms(root, files, apps, xcodeProjects) {
  const platforms = new Set(apps.map((app) => app.platform));
  if (xcodeProjects.length > 0) platforms.add('ios');
  if (hasAndroidGradle(root, files)) platforms.add('android');
  return [...platforms].sort();
}

/** Composes the detectors into one result; contains no detection logic itself. */
export function discover(root) {
  const absoluteRoot = resolve(root);
  const { files, warnings: walkWarnings } = walkProject(absoluteRoot);
  const android = discoverAndroidApps(absoluteRoot, files);
  const flavors = discoverDeclaredFlavors(absoluteRoot, files);
  const ios = discoverIosApps(absoluteRoot, files);
  const symbolUpload = detectSymbolUpload(absoluteRoot, files);
  const { config, warnings: configWarnings } = loadConfig(absoluteRoot);
  const apps = [...android.apps, ...ios.apps];
  return {
    root: absoluteRoot,
    platforms: collectPlatforms(absoluteRoot, files, apps, ios.xcodeProjects),
    apps,
    declaredFlavors: flavors.declaredFlavors,
    xcodeProjects: ios.xcodeProjects,
    crossPlatform: detectCrossPlatform(absoluteRoot, files),
    testStack: detectTestStack(absoluteRoot, files),
    symbolUpload,
    config,
    warnings: [...walkWarnings, ...android.warnings, ...flavors.warnings, ...ios.warnings, ...symbolUploadWarnings(symbolUpload), ...configWarnings],
  };
}

function isDirectory(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function main(args) {
  const root = resolve(args[0] ?? process.cwd());
  if (!isDirectory(root)) {
    process.stderr.write(`${PREFIX} root not found or not a directory: ${root}\n`);
    return 1;
  }
  process.stdout.write(`${JSON.stringify(discover(root), null, 2)}\n`);
  return 0;
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
}

if (isMainModule()) {
  process.exitCode = main(process.argv.slice(2));
}
