import { readdirSync, realpathSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { walkFiles } from './lib/walk.js';
import { discoverAndroidApps } from './lib/discover-android.js';
import { discoverDeclaredFlavors } from './lib/discover-flavors.js';
import { discoverIosApps } from './lib/discover-ios.js';
import { discoverXcode } from './lib/discover-xcode.js';
import { detectCrossPlatform } from './lib/discover-cross-platform.js';
import { detectTestStack } from './lib/discover-test-stack.js';
import { detectSymbolUpload, symbolUploadWarnings } from './lib/discover-symbols.js';
import { loadConfig } from './lib/load-config.js';
import { readGradleSources } from './lib/files.js';

const PREFIX = 'crashpilot-discovery:';
const ANDROID_PLUGIN = /com\.android\.(?:application|library)|libs\.plugins\.android\.(?:application|library)/;

export function hasAndroidGradle(gradleSources) {
  return [...gradleSources.values()].some((text) => ANDROID_PLUGIN.test(text));
}

function walkProject(root) {
  const warnings = [];
  const files = walkFiles(root, { onSkip: (path, reason) => warnings.push(`${path}: ${reason}`) });
  return { files, warnings };
}

function collectPlatforms(gradleSources, apps, xcodeProjects) {
  const platforms = new Set(apps.map((app) => app.platform));
  if (xcodeProjects.length > 0) platforms.add('ios');
  if (hasAndroidGradle(gradleSources)) platforms.add('android');
  return [...platforms].sort();
}

/** Runs one detector; a failure is tagged with the detector's name for the CLI message. */
export function step(name, run) {
  try {
    return run();
  } catch (error) {
    throw Object.assign(error instanceof Error ? error : new Error(String(error)), { detector: name });
  }
}

/** Composes the detectors into one result; contains no detection logic itself. */
export function discover(root, { readSources = readGradleSources } = {}) {
  const absoluteRoot = resolve(root);
  const { files, warnings: walkWarnings } = step('walk', () => walkProject(absoluteRoot));
  const gradleSources = step('gradle', () => readSources(absoluteRoot, files));
  const android = step('android', () => discoverAndroidApps(absoluteRoot, files));
  const flavors = step('flavors', () => discoverDeclaredFlavors(absoluteRoot, files, gradleSources));
  const ios = step('ios', () => discoverIosApps(absoluteRoot, files));
  const xcode = step('xcode', () => discoverXcode(absoluteRoot, files, ios.xcodeProjects));
  const symbolUpload = step('symbolUpload', () => detectSymbolUpload(absoluteRoot, files, gradleSources));
  const { config, warnings: configWarnings } = step('config', () => loadConfig(absoluteRoot));
  const apps = [...android.apps, ...ios.apps];
  return {
    root: absoluteRoot,
    platforms: collectPlatforms(gradleSources, apps, ios.xcodeProjects),
    apps,
    declaredFlavors: flavors.declaredFlavors,
    xcodeProjects: ios.xcodeProjects,
    xcode: xcode.containers,
    crossPlatform: step('crossPlatform', () => detectCrossPlatform(absoluteRoot, files)),
    testStack: step('testStack', () => detectTestStack(absoluteRoot, files)),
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

function isListable(path) {
  try {
    readdirSync(path);
    return true;
  } catch {
    return false;
  }
}

/** Writes the one-line error and returns the exit code. */
function fail(stderr, message, exitCode) {
  stderr.write(`${PREFIX} ${message}\n`);
  return exitCode;
}

/** Runs discovery for the CLI; `discover` and the streams are injectable so failures can be tested. */
export function main(args, { discover: run = discover, stdout = process.stdout, stderr = process.stderr } = {}) {
  const root = resolve(args[0] ?? process.cwd());
  if (!isDirectory(root)) return fail(stderr, `root not found or not a directory: ${root}`, 1);
  if (!isListable(root)) return fail(stderr, `root not readable: ${root}`, 1);
  try {
    stdout.write(`${JSON.stringify(run(root), null, 2)}\n`);
  } catch (error) {
    return fail(stderr, `${error?.detector ?? 'discovery'}: ${error?.message ?? error}`, 2);
  }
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
