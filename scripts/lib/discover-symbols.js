import { posix } from 'node:path';
import { MAX_PBXPROJ_BYTES } from './read-capped.js';
import { compareText, readAll, readGradleSources } from './files.js';
import { removeDebugBlocks } from './gradle-text.js';
import { findRunScriptSource } from './ios-run-script.js';
import { compareConfigEntries, listDebugFormatsByConfig } from './ios-build-configs.js';

const PLUGIN_MARKERS = ['com.google.firebase.crashlytics', 'libs.plugins.firebase.crashlytics'];
const PLUGIN_STATEMENT_END = /\b(?:id|alias)\s*\(|\bid\s+["']|\}/g;
const APPLY_FALSE = /\bapply\s+false\b/;
const MINIFY_ENABLED = /\b(?:isMinifyEnabled|minifyEnabled)\s*(?:=\s*)?true\b/;
const MAPPING_TRUE = /\bmappingFileUploadEnabled\s*(?:=\s*)?true\b/;
const MAPPING_FALSE = /\bmappingFileUploadEnabled\s*(?:=\s*)?false\b/;
const DEBUG_FORMAT = /DEBUG_INFORMATION_FORMAT\s*=\s*"?([\w-]+)"?\s*;/g;

/** A plugin statement runs from its marker to the next `id(`/`alias(` or closing brace, so continuation lines count. */
function pluginStatementAfter(content, markerEnd) {
  PLUGIN_STATEMENT_END.lastIndex = markerEnd;
  const next = PLUGIN_STATEMENT_END.exec(content);
  return content.slice(markerEnd, next ? next.index : content.length);
}

function isMarkerApplied(content, marker) {
  for (let at = content.indexOf(marker); at !== -1; at = content.indexOf(marker, at + marker.length)) {
    if (!APPLY_FALSE.test(pluginStatementAfter(content, at + marker.length))) return true;
  }
  return false;
}

function appliesCrashlytics(content) {
  return PLUGIN_MARKERS.some((marker) => isMarkerApplied(content, marker));
}

function resolveMappingUpload(contents) {
  if (contents.some((c) => MAPPING_TRUE.test(c))) return 'true';
  if (contents.some((c) => MAPPING_FALSE.test(c))) return 'false';
  return 'unset';
}

function detectAndroid(gradleSources) {
  if (gradleSources.size === 0) return null;
  const contents = [...gradleSources.values()];
  const releaseContents = contents.map(removeDebugBlocks);
  return {
    crashlyticsPlugin: contents.some(appliesCrashlytics),
    minifyEnabled: releaseContents.some((c) => MINIFY_ENABLED.test(c)),
    mappingFileUploadEnabled: resolveMappingUpload(releaseContents),
  };
}

function sortStrings(values) {
  return values.sort(compareText);
}

function extractDebugFormats(content) {
  return [...content.matchAll(DEBUG_FORMAT)].map((match) => match[1]);
}

function collectBuildConfigs(projects) {
  const entries = [];
  const unparsed = [];
  for (const project of projects) {
    const listed = listDebugFormatsByConfig(project.path, project.content);
    if (listed === null) unparsed.push(project.path);
    else entries.push(...listed);
  }
  return { entries: entries.sort(compareConfigEntries), unparsed: sortStrings(unparsed) };
}

function detectIos(root, files) {
  const paths = files.filter((file) => posix.basename(file) === 'project.pbxproj');
  if (paths.length === 0) return null;
  const projects = readAll(root, paths, MAX_PBXPROJ_BYTES).map((content, i) => ({ path: paths[i], content }));
  const formats = new Set(projects.flatMap((project) => extractDebugFormats(project.content)));
  const configs = collectBuildConfigs(projects);
  const runScriptSource = findRunScriptSource(root, projects, files);
  return {
    debugInformationFormats: sortStrings([...formats]),
    debugInformationFormatsByConfig: configs.entries,
    unparsedPbxproj: configs.unparsed,
    crashlyticsRunScript: runScriptSource !== null,
    runScriptSource,
  };
}

/** Detects whether mapping/dSYM upload is configured; discovery only, never throws. */
export function detectSymbolUpload(root, files, gradleSources = readGradleSources(root, files)) {
  return { android: detectAndroid(gradleSources), ios: detectIos(root, files) };
}

/** One warning per pbxproj whose build configurations could not be parsed. */
export function symbolUploadWarnings(symbolUpload) {
  const unparsed = symbolUpload.ios?.unparsedPbxproj ?? [];
  return unparsed.map((path) => `${path}: build configurations not parsed (larger than 32 MiB or unsupported syntax)`);
}
