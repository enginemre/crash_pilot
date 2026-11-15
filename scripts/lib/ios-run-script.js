import { posix } from 'node:path';
import { readCapped } from './read-capped.js';
import { unescapePbxString } from './pbxproj.js';

// `Crashlytics/run` covers CocoaPods (FirebaseCrashlytics/run) and SwiftPM (firebase-ios-sdk/Crashlytics/run).
const RUN_SCRIPT_MARKERS = ['Crashlytics/run', 'upload-symbols'];
const SHELL_SCRIPT_KEY = /\bshellScript\s*=\s*/g;
const QUOTED_VALUE = /"((?:[^"\\]|\\.)*)"/y;
const ARRAY_ITEM = /\s*"((?:[^"\\]|\\.)*)"\s*,?/y;
const ARRAY_END = /\s*\)/y;
const REF_PATH = String.raw`([^\s"'\`;|&<>()\\]+)`;
// `${SRCROOT}/x`, `"${SRCROOT}"/x` (quote before the slash), `$PROJECT_DIR/x`.
const SCRIPT_REF = new RegExp(String.raw`\$(?:\{(?:SRCROOT|PROJECT_DIR)\}|SRCROOT|PROJECT_DIR)["']?/` + REF_PATH, 'g');
// `./x` at the start of a word: run-script phases run with the working directory set to SRCROOT.
const RELATIVE_REF = new RegExp(String.raw`(?<![^\s"'\`;|&(])\./` + REF_PATH, 'g');
const UNSURE_PATH = /[$*?[\]{}]/;

export function hasRunScriptMarker(text) {
  return RUN_SCRIPT_MARKERS.some((marker) => text.includes(marker));
}

function readStickyMatch(pattern, content, index) {
  pattern.lastIndex = index;
  const match = pattern.exec(content);
  return match ? { match, end: pattern.lastIndex } : null;
}

function readArrayValue(content, index) {
  const lines = [];
  let cursor = index;
  while (!readStickyMatch(ARRAY_END, content, cursor)) {
    const item = readStickyMatch(ARRAY_ITEM, content, cursor);
    if (!item) return null;
    lines.push(unescapePbxString(item.match[1]));
    cursor = item.end;
  }
  return lines.join('\n');
}

/** Reads a `shellScript` value in the string or the array form; null when the syntax is not understood. */
function readShellScriptValue(content, index) {
  if (content[index] === '(') return readArrayValue(content, index + 1);
  const quoted = readStickyMatch(QUOTED_VALUE, content, index);
  return quoted ? unescapePbxString(quoted.match[1]) : null;
}

function extractShellScripts(pbxproj) {
  const keys = [...pbxproj.matchAll(SHELL_SCRIPT_KEY)];
  return keys.map((key) => readShellScriptValue(pbxproj, key.index + key[0].length)).filter((v) => v !== null);
}

function extractScriptRefs(script) {
  const matches = [...script.matchAll(SCRIPT_REF), ...script.matchAll(RELATIVE_REF)];
  return matches.map((match) => match[1]).filter((ref) => !UNSURE_PATH.test(ref));
}

function buildFileIndex(files) {
  const byLowerCase = new Map();
  for (const file of files) {
    const key = file.toLowerCase();
    byLowerCase.set(key, [...(byLowerCase.get(key) ?? []), file]);
  }
  return { exact: new Set(files), byLowerCase };
}

/** Resolves a SRCROOT-relative reference to a walked file; null when it leaves the root or is ambiguous. */
function resolveRef(srcRoot, ref, fileIndex) {
  const path = posix.normalize(posix.join(srcRoot, ref));
  if (path === '..' || path.startsWith('../') || posix.isAbsolute(path)) return null;
  if (fileIndex.exact.has(path)) return path;
  const matches = fileIndex.byLowerCase.get(path.toLowerCase()) ?? [];
  return matches.length === 1 ? matches[0] : null;
}

function referencedScripts(project, fileIndex) {
  const srcRoot = posix.dirname(posix.dirname(project.path));
  const refs = extractShellScripts(project.content).flatMap(extractScriptRefs);
  return [...new Set(refs.map((ref) => resolveRef(srcRoot, ref, fileIndex)).filter(Boolean))];
}

function withoutCommentLines(text) {
  return text.split('\n').filter((line) => !line.trimStart().startsWith('#')).join('\n');
}

function findMarkedScript(root, scripts) {
  return scripts.find((script) => hasRunScriptMarker(withoutCommentLines(readCapped(root, script) ?? ''))) ?? null;
}

/**
 * Returns a function that gives, for one `{ path, content }` project.pbxproj, the path of that project or of a script
 * it runs through ${SRCROOT}/${PROJECT_DIR} or ./ that contains a Crashlytics upload marker; null when none does.
 * Only walked files are read, one level deep; comment lines of a referenced script are ignored.
 */
export function createRunScriptFinder(root, files) {
  const fileIndex = buildFileIndex(files);
  return (project) => {
    if (hasRunScriptMarker(project.content)) return project.path;
    return findMarkedScript(root, referencedScripts(project, fileIndex));
  };
}
