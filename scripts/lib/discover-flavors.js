import { posix } from 'node:path';
import { readGradleSources } from './files.js';
import { parseBuildTypeNames, parseFlavorDimensions, parseProductFlavors } from './gradle-text.js';

const CONFIG_NAME = 'google-services.json';
const PLUGIN_REFERENCE = /\bid\s*\(?\s*["']([\w.-]+)["']|\balias\s*\(\s*(libs\.plugins\.[\w.]+)\s*\)|\bapply\s+plugin\s*:\s*["']([\w.-]+)["']|\bapply\s*\(\s*plugin\s*=\s*["']([\w.-]+)["']/g;
const NON_APP_ANDROID_PLUGIN = /(?:^|\.)android\.(?:test|library|dynamic-feature|dynamicFeature)(?:\.|$)/;
// A single `src/<dir>/` serves every flavor only when it is the main source set or a build type.
const IMPLICIT_MODULE_WIDE_DIRS = ['main', 'debug', 'release'];

/** Test, library and dynamic-feature modules mirror app flavors but never own a google-services.json. */
function appliesNonAppAndroidPlugin(text) {
  return [...text.matchAll(PLUGIN_REFERENCE)]
    .map((match) => match[1] ?? match[2] ?? match[3] ?? match[4])
    .some((plugin) => NON_APP_ANDROID_PLUGIN.test(plugin));
}

function readFlavors(text) {
  return appliesNonAppAndroidPlugin(text) ? [] : parseProductFlavors(text) ?? [];
}

/** `src/<dir>` names that serve every flavor of the module: `main`, `debug`, `release` and declared build types. */
function moduleWideDirs(text) {
  return new Set([...IMPLICIT_MODULE_WIDE_DIRS, ...parseBuildTypeNames(text)]);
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

/** A single `src/<dir>/` that is `main` or a build type (and names no declared flavor) serves every flavor. */
function isModuleWideDir(segments, flavorNames, wideDirs) {
  return segments.length === 1 && wideDirs.has(segments[0])
    && !flavorNames.some((name) => segmentNamesFlavor(segments[0], name));
}

function directlyCovered(flavorName, configDirs, flavorNames, wideDirs) {
  return configDirs.some((segments) =>
    segments.some((segment) => segmentNamesFlavor(segment, flavorName)) || isModuleWideDir(segments, flavorNames, wideDirs));
}

/** Flavors without a dimension belong to the only named dimension; with several, they form their own group. */
function dimensionKeys(flavors, declaredDimensions) {
  const named = [...new Set([...declaredDimensions, ...flavors.map((f) => f.dimension).filter(Boolean)])];
  return flavors.map((f) => f.dimension ?? (named.length === 1 ? named[0] : null));
}

/**
 * A flavor has a config when one serves it directly, or when its dimension holds no configs
 * while another dimension does (those configs then serve every variant built with this flavor).
 */
function resolveCoverage(flavors, files, fileSet, module, text) {
  if (hasModuleRootConfig(fileSet, module)) return flavors.map(() => true);
  const configDirs = configDirSegments(files, module);
  const names = flavors.map((f) => f.name);
  const wideDirs = moduleWideDirs(text);
  const direct = names.map((name) => directlyCovered(name, configDirs, names, wideDirs));
  const keys = dimensionKeys(flavors, parseFlavorDimensions(text));
  const ownsConfigs = new Set(keys.filter((key, i) => direct[i]));
  return direct.map((covered, i) => covered || (!ownsConfigs.has(keys[i]) && ownsConfigs.size > 0));
}

function toEntries(module, buildFile, flavors, coverage) {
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

function unresolvedDimensionsWarning(module) {
  return `${module}: flavor dimensions not resolved (a flavor sets dimension from a non-literal value); config coverage not checked`;
}

/** Entries and warnings of one build file; coverage warnings are withheld when a dimension cannot be read. */
function describeModule(buildFile, text, files, fileSet) {
  const module = posix.dirname(buildFile);
  const flavors = readFlavors(text);
  const coverage = resolveCoverage(flavors, files, fileSet, module, text);
  const entries = toEntries(module, buildFile, flavors, coverage);
  if (flavors.some((flavor) => flavor.dimensionUnresolved)) return { entries, warnings: [unresolvedDimensionsWarning(module)] };
  return { entries, warnings: entries.filter((entry) => !entry.hasConfig).map(missingConfigWarning) };
}

/** Product flavors declared in app-module Gradle files, and whether a google-services.json in the repo serves each. */
export function discoverDeclaredFlavors(root, files, gradleSources = readGradleSources(root, files)) {
  const fileSet = new Set(files);
  const modules = [...gradleSources].map(([buildFile, text]) => describeModule(buildFile, text, files, fileSet));
  return {
    declaredFlavors: modules.flatMap((module) => module.entries),
    warnings: modules.flatMap((module) => module.warnings),
  };
}
