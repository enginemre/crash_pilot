import { posix } from 'node:path';
import { MAX_PBXPROJ_BYTES, readCapped, readCappedBuffer } from './read-capped.js';
import { compareText, readGradleSources } from './files.js';
import { removeDebugBlocks } from './gradle-text.js';
import { createRunScriptFinder } from './ios-run-script.js';
import { compareConfigEntries, listDebugFormatsByConfig } from './ios-build-configs.js';

const PLUGIN_MARKERS = ['com.google.firebase.crashlytics', 'libs.plugins.firebase.crashlytics'];
const PLUGIN_STATEMENT_END = /\b(?:id|alias)\s*\(|\bid\s+["']|\}/g;
const APPLY_FALSE = /\bapply\s+false\b/g;
const MINIFY_ENABLED = /\b(?:isMinifyEnabled|minifyEnabled)\s*(?:=\s*)?true\b/;
const MAPPING_TRUE = /\bmappingFileUploadEnabled\s*(?:=\s*)?true\b/;
const MAPPING_FALSE = /\bmappingFileUploadEnabled\s*(?:=\s*)?false\b/;
const UNPARSED_REASONS = { cut: 'cut-at-read-cap', syntax: 'unsupported-syntax' };
const ARCHIVE_ACTION = /<ArchiveAction\b[^>]*?\bbuildConfiguration\s*=\s*"([^"]*)"/;
const XML_ATTRIBUTE_ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'" };
const DEBUG_FORMAT = /DEBUG_INFORMATION_FORMAT\s*=\s*"?([\w-]+)"?\s*;/g;

function matchIndexes(pattern, content) {
  return [...content.matchAll(pattern)].map((match) => match.index);
}

/** Index of the first entry of the ascending list at or after `from`, advancing `cursor` (monotonic callers only). */
function firstAtOrAfter(indexes, cursor, from) {
  while (cursor.at < indexes.length && indexes[cursor.at] < from) cursor.at++;
  return indexes[cursor.at] ?? Infinity;
}

/**
 * A plugin statement runs from its marker to the next `id(`/`alias(` or closing brace, so continuation lines count.
 * Terminators and `apply false` positions are indexed once, so the check is linear in the file size.
 */
function isMarkerApplied(content, marker) {
  const ends = matchIndexes(PLUGIN_STATEMENT_END, content);
  const unapplied = matchIndexes(APPLY_FALSE, content);
  const endCursor = { at: 0 };
  const falseCursor = { at: 0 };
  for (let at = content.indexOf(marker); at !== -1; at = content.indexOf(marker, at + marker.length)) {
    const markerEnd = at + marker.length;
    const statementEnd = firstAtOrAfter(ends, endCursor, markerEnd);
    if (firstAtOrAfter(unapplied, falseCursor, markerEnd) >= statementEnd) return true;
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

/** Reads one project.pbxproj; `truncated` is true when the file reached the read cap. */
function readPbxproj(root, path) {
  const buffer = readCappedBuffer(root, path, MAX_PBXPROJ_BYTES);
  return { content: buffer?.toString('utf8') ?? '', truncated: buffer !== null && buffer.length >= MAX_PBXPROJ_BYTES };
}

/** Scans one project.pbxproj; its text is dropped by the caller before the next one is read. */
function scanPbxproj(root, path, findRunScript, read) {
  const { content, truncated } = read(root, path);
  const entries = listDebugFormatsByConfig(path, content);
  return {
    formats: extractDebugFormats(content),
    entries: entries ?? [],
    unparsed: entries === null ? { path, reason: truncated ? UNPARSED_REASONS.cut : UNPARSED_REASONS.syntax } : null,
    runScriptSource: findRunScript({ path, content }),
  };
}

/** `read` and `onScanned` are hooks so tests can observe that files are handled strictly one after another. */
export function scanPbxprojs(root, paths, files, { read = readPbxproj, onScanned = () => {} } = {}) {
  const findRunScript = createRunScriptFinder(root, files);
  const scan = { formats: new Set(), entries: [], unparsed: [], runScriptSource: null };
  for (const path of paths) {
    const found = scanPbxproj(root, path, scan.runScriptSource === null ? findRunScript : () => null, read);
    onScanned(path);
    found.formats.forEach((format) => scan.formats.add(format));
    scan.entries.push(...found.entries);
    if (found.unparsed) scan.unparsed.push(found.unparsed);
    scan.runScriptSource ??= found.runScriptSource;
  }
  return scan;
}

function decodeXmlAttribute(value) {
  return value.replace(/&(?:amp|lt|gt|quot|apos);/g, (entity) => XML_ATTRIBUTE_ENTITIES[entity]);
}

function toArchiveConfiguration(root, path) {
  const match = ARCHIVE_ACTION.exec(readCapped(root, path) ?? '');
  if (!match) return null;
  return { scheme: posix.basename(path, '.xcscheme'), path, configuration: decodeXmlAttribute(match[1]) };
}

/** The build configuration each scheme archives with, which is the one that ships. */
function findArchiveConfigurations(root, files) {
  return files.filter((file) => file.endsWith('.xcscheme')).map((file) => toArchiveConfiguration(root, file)).filter(Boolean);
}

function detectIos(root, files) {
  const paths = files.filter((file) => posix.basename(file) === 'project.pbxproj');
  if (paths.length === 0) return null;
  const scan = scanPbxprojs(root, paths, files);
  return {
    debugInformationFormats: sortStrings([...scan.formats]),
    debugInformationFormatsByConfig: scan.entries.sort(compareConfigEntries),
    unparsedPbxproj: sortStrings(scan.unparsed.map((entry) => entry.path)),
    unparsedPbxprojDetails: scan.unparsed.sort((a, b) => compareText(a.path, b.path)),
    archiveConfigurations: findArchiveConfigurations(root, files),
    crashlyticsRunScript: scan.runScriptSource !== null,
    runScriptSource: scan.runScriptSource,
  };
}

/** Detects whether mapping/dSYM upload is configured; discovery only, never throws. */
export function detectSymbolUpload(root, files, gradleSources = readGradleSources(root, files)) {
  return { android: detectAndroid(gradleSources), ios: detectIos(root, files) };
}

/** One warning per pbxproj whose build configurations could not be parsed, naming the reason. */
export function symbolUploadWarnings(symbolUpload) {
  const unparsed = symbolUpload.ios?.unparsedPbxprojDetails ?? [];
  return unparsed.map(({ path, reason }) => `${path}: build configurations not parsed (${reason === UNPARSED_REASONS.cut ? 'file cut at 32 MiB' : 'unsupported syntax'})`);
}
