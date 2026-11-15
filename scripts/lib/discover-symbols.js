import { posix } from 'node:path';
import { readCapped } from './read-capped.js';
import { removeDebugBlocks, stripGradleComments } from './gradle-text.js';
import { findRunScriptSource } from './ios-run-script.js';
import { compareConfigEntries, listDebugFormatsByConfig } from './ios-build-configs.js';

const GRADLE_FILES = ['build.gradle', 'build.gradle.kts'];
const PLUGIN_MARKERS = ['com.google.firebase.crashlytics', 'libs.plugins.firebase.crashlytics'];
const MINIFY_ENABLED = /\b(?:isMinifyEnabled|minifyEnabled)\s*(?:=\s*)?true\b/;
const MAPPING_TRUE = /\bmappingFileUploadEnabled\s*(?:=\s*)?true\b/;
const MAPPING_FALSE = /\bmappingFileUploadEnabled\s*(?:=\s*)?false\b/;
const DEBUG_FORMAT = /DEBUG_INFORMATION_FORMAT\s*=\s*"?([\w-]+)"?\s*;/g;

function readAll(root, files) {
  return files.map((file) => readCapped(root, file) ?? '');
}

function readGradle(root, files) {
  return readAll(root, files).map(stripGradleComments);
}

function appliesCrashlytics(content) {
  return content.split('\n').some((line) => (
    PLUGIN_MARKERS.some((marker) => line.includes(marker)) && !/\bapply\s+false\b/.test(line)
  ));
}

function resolveMappingUpload(contents) {
  if (contents.some((c) => MAPPING_TRUE.test(c))) return 'true';
  if (contents.some((c) => MAPPING_FALSE.test(c))) return 'false';
  return 'unset';
}

function detectAndroid(root, files) {
  const gradleFiles = files.filter((file) => GRADLE_FILES.includes(posix.basename(file)));
  if (gradleFiles.length === 0) return null;
  const contents = readGradle(root, gradleFiles);
  const releaseContents = contents.map(removeDebugBlocks);
  return {
    crashlyticsPlugin: contents.some(appliesCrashlytics),
    minifyEnabled: releaseContents.some((c) => MINIFY_ENABLED.test(c)),
    mappingFileUploadEnabled: resolveMappingUpload(releaseContents),
  };
}

function extractDebugFormats(content) {
  return [...content.matchAll(DEBUG_FORMAT)].map((match) => match[1]);
}

function detectIos(root, files) {
  const paths = files.filter((file) => posix.basename(file) === 'project.pbxproj');
  if (paths.length === 0) return null;
  const projects = readAll(root, paths).map((content, i) => ({ path: paths[i], content }));
  const formats = new Set(projects.flatMap((project) => extractDebugFormats(project.content)));
  const byConfig = projects.flatMap((project) => listDebugFormatsByConfig(project.path, project.content));
  const runScriptSource = findRunScriptSource(root, projects, files);
  return {
    debugInformationFormats: [...formats].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
    debugInformationFormatsByConfig: byConfig.sort(compareConfigEntries),
    crashlyticsRunScript: runScriptSource !== null,
    runScriptSource,
  };
}

/** Detects whether mapping/dSYM upload is configured; discovery only, never throws. */
export function detectSymbolUpload(root, files) {
  return { android: detectAndroid(root, files), ios: detectIos(root, files) };
}
