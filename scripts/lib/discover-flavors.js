import { posix } from 'node:path';
import { readCapped } from './read-capped.js';
import { parseProductFlavors, stripGradleComments } from './gradle-text.js';

const GRADLE_BUILD_FILE = /(?:^|\/)build\.gradle(?:\.kts)?$/;
const CONFIG_NAME = 'google-services.json';
const PLUGIN_REFERENCE = /\bid\s*\(?\s*["']([\w.-]+)["']|\balias\s*\(\s*(libs\.plugins\.[\w.]+)\s*\)|\bapply\s+plugin\s*:\s*["']([\w.-]+)["']/g;
const NON_APP_ANDROID_PLUGIN = /(?:^|\.)android\.(?:test|library)(?:\.|$)/;

/** Test and library modules mirror app flavors but never own a google-services.json. */
function appliesNonAppAndroidPlugin(text) {
  return [...text.matchAll(PLUGIN_REFERENCE)]
    .map((match) => match[1] ?? match[2] ?? match[3])
    .some((plugin) => NON_APP_ANDROID_PLUGIN.test(plugin));
}

function readFlavors(root, buildFile) {
  const raw = readCapped(root, buildFile);
  if (raw === null) return [];
  const text = stripGradleComments(raw);
  return appliesNonAppAndroidPlugin(text) ? [] : parseProductFlavors(text) ?? [];
}

/** Directory segments between `<module>/src/` and each google-services.json of that module. */
function configDirSegments(files, module) {
  const srcPrefix = `${module === '.' ? '' : `${module}/`}src/`;
  const suffix = `/${CONFIG_NAME}`;
  return files
    .filter((file) => file.startsWith(srcPrefix) && file.endsWith(suffix))
    .map((file) => file.slice(srcPrefix.length, -suffix.length).split('/'));
}

function hasModuleRootConfig(fileSet, module) {
  return fileSet.has(module === '.' ? CONFIG_NAME : `${module}/${CONFIG_NAME}`);
}

/** True for `prod`, a combined variant that starts with it (`prodRelease`) or contains it (`freeProdDebug`). */
function segmentNamesFlavor(segment, flavor) {
  if (segment === flavor) return true;
  const capitalized = flavor[0].toUpperCase() + flavor.slice(1);
  const startsCombined = segment.startsWith(flavor) && /^[A-Z]/.test(segment.slice(flavor.length));
  return startsCombined || containsCamelWord(segment, capitalized);
}

function containsCamelWord(segment, word) {
  for (let at = segment.indexOf(word, 1); at !== -1; at = segment.indexOf(word, at + 1)) {
    const next = segment[at + word.length];
    if (next === undefined || /[A-Z]/.test(next)) return true;
  }
  return false;
}

/** A single `src/<dir>/` naming no declared flavor is a build-type dir, which serves every flavor. */
function isModuleWideDir(segments, flavorNames) {
  return segments.length === 1 && !flavorNames.some((name) => segmentNamesFlavor(segments[0], name));
}

function directlyCovered(flavorName, configDirs, flavorNames) {
  return configDirs.some((segments) =>
    segments.some((segment) => segmentNamesFlavor(segment, flavorName)) || isModuleWideDir(segments, flavorNames));
}

/** Flavors without a dimension belong to the only named dimension; with several, they form their own group. */
function dimensionKeys(flavors) {
  const named = [...new Set(flavors.map((f) => f.dimension).filter(Boolean))];
  return flavors.map((f) => f.dimension ?? (named.length === 1 ? named[0] : null));
}

/**
 * A flavor has a config when one serves it directly, or when its dimension holds no configs
 * while another dimension does (those configs then serve every variant built with this flavor).
 */
function resolveCoverage(flavors, files, fileSet, module) {
  if (hasModuleRootConfig(fileSet, module)) return flavors.map(() => true);
  const configDirs = configDirSegments(files, module);
  const names = flavors.map((f) => f.name);
  const direct = names.map((name) => directlyCovered(name, configDirs, names));
  const keys = dimensionKeys(flavors);
  const ownsConfigs = new Set(keys.filter((key, i) => direct[i]));
  return direct.map((covered, i) => covered || (!ownsConfigs.has(keys[i]) && ownsConfigs.size > 0));
}

function toDeclaredFlavors(root, buildFile, files, fileSet) {
  const module = posix.dirname(buildFile);
  const flavors = readFlavors(root, buildFile);
  const coverage = resolveCoverage(flavors, files, fileSet, module);
  return flavors.map((flavor, i) => ({
    platform: 'android',
    module,
    flavor: flavor.name,
    applicationId: flavor.applicationId,
    applicationIdSuffix: flavor.applicationIdSuffix,
    dimension: flavor.dimension,
    buildFile,
    hasConfig: coverage[i],
  }));
}

function missingConfigWarning({ module, flavor }) {
  return `${module}: flavor '${flavor}' has no google-services.json in the repo (likely injected by CI)`;
}

/** Product flavors declared in app-module Gradle files, and whether a google-services.json in the repo serves each. */
export function discoverDeclaredFlavors(root, files) {
  const fileSet = new Set(files);
  const declaredFlavors = files
    .filter((file) => GRADLE_BUILD_FILE.test(file))
    .flatMap((buildFile) => toDeclaredFlavors(root, buildFile, files, fileSet));
  const warnings = declaredFlavors.filter((f) => !f.hasConfig).map(missingConfigWarning);
  return { declaredFlavors, warnings };
}
