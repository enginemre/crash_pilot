import { MAX_READ_BYTES, readCappedBuffer } from './read-capped.js';

export const NOT_IN_APP_PREFIXES = [
  'android.', 'androidx.', 'java.', 'javax.', 'kotlin.', 'kotlinx.', 'dalvik.', 'com.android.',
  'com.google.android.', 'sun.', 'libcore.', 'okhttp3.', 'retrofit2.', 'io.reactivex.',
];

const SOURCE_EXTENSIONS = ['kt', 'java'];
const REASONS = { packagePath: 'package-path', fileName: 'file-name', lineInRange: 'line-in-range' };
const SCORE_BY_REASON = { [REASONS.packagePath]: 2, [REASONS.fileName]: 1, [REASONS.lineInRange]: 1 };
const UNKNOWN_SYMBOL = Object.freeze({ pkg: null, className: null, outerClass: null, method: null, kind: 'unknown' });
// `-` covers synthetic accessors such as `-$$Nest$mfoo`; `<>` covers `<init>`. Delimiters are disjoint, so matching is linear.
const SYMBOL_SHAPE = /^[\p{L}\p{N}_$<>-]+(?:\.[\p{L}\p{N}_$<>-]+)+$/u;
const NEWLINE = 0x0a;

function stripSourceSuffix(symbol) {
  const paren = symbol.indexOf('(');
  return (paren < 0 ? symbol : symbol.slice(0, paren)).trim();
}

function isLambdaLike(className, method) {
  const nestedParts = className.split('$').slice(1);
  return nestedParts.some((part) => part === 'inlined' || /^\d+$/.test(part)) || method.includes('$lambda');
}

function isFileFacade(outerClass) {
  return outerClass.length > 2 && outerClass.endsWith('Kt');
}

function classifyKind(outerClass, className, method) {
  if (isLambdaLike(className, method)) return 'lambda';
  return isFileFacade(outerClass) ? 'fileFacade' : 'class';
}

/** Splits a Crashlytics frame symbol (`pkg.Outer$Inner.method`) into its parts; never throws. */
export function parseFrameSymbol(symbol) {
  const text = typeof symbol === 'string' ? stripSourceSuffix(symbol) : '';
  if (!SYMBOL_SHAPE.test(text)) return UNKNOWN_SYMBOL;
  const methodDot = text.lastIndexOf('.');
  const qualifiedClass = text.slice(0, methodDot);
  const method = text.slice(methodDot + 1);
  const classDot = qualifiedClass.lastIndexOf('.');
  const className = qualifiedClass.slice(classDot + 1);
  const outerClass = className.split('$')[0];
  if (!outerClass) return UNKNOWN_SYMBOL;
  const pkg = classDot < 0 ? null : qualifiedClass.slice(0, classDot);
  return { pkg, className, outerClass, method, kind: classifyKind(outerClass, className, method) };
}

function isNotInApp(symbol) {
  return typeof symbol === 'string' && NOT_IN_APP_PREFIXES.some((prefix) => symbol.startsWith(prefix));
}

function isSafeRelativePath(path) {
  return !path.startsWith('/') && !path.split('/').includes('..');
}

function baseName(path) {
  return path.slice(path.lastIndexOf('/') + 1);
}

function directoryOf(path) {
  const slash = path.lastIndexOf('/');
  return slash < 0 ? '' : path.slice(0, slash);
}

/** Indexes source files by basename in one pass over the walked file list. */
function indexSourceFiles(files) {
  const index = new Map();
  for (const path of files) {
    if (!SOURCE_EXTENSIONS.some((extension) => path.endsWith(`.${extension}`)) || !isSafeRelativePath(path)) continue;
    const name = baseName(path);
    const bucket = index.get(name);
    if (bucket) bucket.push(path);
    else index.set(name, [path]);
  }
  return index;
}

/** `StringsKt` is the compiler's facade for `Strings.kt`; the facade name itself stays a candidate for `@file:JvmName`. */
function classFileNames(outerClass) {
  const names = isFileFacade(outerClass) ? [outerClass.slice(0, -2), outerClass] : [outerClass];
  return names.flatMap((name) => SOURCE_EXTENSIONS.map((extension) => `${name}.${extension}`));
}

function filesNamed(index, names) {
  return [...new Set(names.flatMap((name) => index.get(name) ?? []))];
}

function findPackagePathMatches(index, { pkg, outerClass }) {
  if (!pkg || !outerClass) return [];
  const packageDir = pkg.replaceAll('.', '/');
  return filesNamed(index, classFileNames(outerClass)).filter((path) => {
    const dir = directoryOf(path);
    return dir === packageDir || dir.endsWith(`/${packageDir}`);
  });
}

function findFileNameMatches(index, fileName) {
  return typeof fileName === 'string' && fileName ? filesNamed(index, [baseName(fileName)]) : [];
}

function normalizeLine(line) {
  return Number.isInteger(line) && line >= 1 ? line : null;
}

function countLines(buffer) {
  if (buffer.length === 0) return 0;
  let count = 0;
  for (let at = buffer.indexOf(NEWLINE); at !== -1; at = buffer.indexOf(NEWLINE, at + 1)) count++;
  return buffer[buffer.length - 1] === NEWLINE ? count : count + 1;
}

/** Counts lines of a capped read; a truncated or unreadable file cannot prove a line is out of range. */
function measureFile(root, path) {
  const buffer = readCappedBuffer(root, path);
  if (!buffer) return { lineCount: 0, complete: false };
  return { lineCount: countLines(buffer), complete: buffer.length < MAX_READ_BYTES };
}

function judgeLine(line, { lineCount, complete }) {
  if (line === null) return null;
  if (line <= lineCount) return true;
  return complete ? false : null;
}

function describeCandidate(root, path, { line, reasons }) {
  const measured = measureFile(root, path);
  const lineInRange = judgeLine(line, measured);
  const allReasons = lineInRange ? [...reasons, REASONS.lineInRange] : reasons;
  const score = allReasons.reduce((sum, reason) => sum + SCORE_BY_REASON[reason], 0);
  return { path, score, reasons: allReasons, lineCount: measured.lineCount, lineInRange };
}

function reasonsFor(path, { isPackageMatch, fileName }) {
  const reasons = isPackageMatch ? [REASONS.packagePath] : [];
  if (typeof fileName === 'string' && fileName && baseName(fileName) === baseName(path)) reasons.push(REASONS.fileName);
  return reasons;
}

function compareCandidates(a, b) {
  return b.score - a.score || (a.path < b.path ? -1 : 1);
}

function statusOf(candidates) {
  if (candidates.length === 0) return 'not-found';
  return candidates.length === 1 ? 'found' : 'ambiguous';
}

/**
 * Maps one Crashlytics frame to local source files among the walked `files` (POSIX paths relative to `root`).
 * A package-path match wins; the frame's file basename is only a fallback. A line beyond EOF is flagged, never clamped.
 */
export function locateFrame(root, files, frame) {
  if (isNotInApp(frame?.symbol)) return { candidates: [], status: 'not-in-app' };
  const index = indexSourceFiles(files);
  const packageMatches = findPackagePathMatches(index, parseFrameSymbol(frame?.symbol));
  const isPackageMatch = packageMatches.length > 0;
  const paths = isPackageMatch ? packageMatches : findFileNameMatches(index, frame?.file);
  const line = normalizeLine(frame?.line);
  const candidates = paths
    .map((path) => describeCandidate(root, path, { line, reasons: reasonsFor(path, { isPackageMatch, fileName: frame?.file }) }))
    .sort(compareCandidates);
  return { candidates, status: statusOf(candidates) };
}
