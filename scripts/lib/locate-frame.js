import { MAX_READ_BYTES, readCappedBuffer } from './read-capped.js';
import { findIosMatches, isIosFile, parseIosSymbol } from './locate-frame-ios.js';

export const NOT_IN_APP_PREFIXES = [
  'android.', 'androidx.', 'java.', 'javax.', 'kotlin.', 'kotlinx.', 'dalvik.', 'com.android.',
  'com.google.android.', 'sun.', 'libcore.', 'okhttp3.', 'retrofit2.', 'io.reactivex.',
];

const SOURCE_EXTENSIONS = ['kt', 'java'];
const REASONS = { packagePath: 'package-path', typeDeclaration: 'type-declaration', fileName: 'file-name', lineInRange: 'line-in-range' };
const SCORE_BY_REASON = { [REASONS.packagePath]: 2, [REASONS.typeDeclaration]: 2, [REASONS.fileName]: 1, [REASONS.lineInRange]: 1 };
const UNKNOWN_SYMBOL = Object.freeze({ pkg: null, className: null, outerClass: null, method: null, kind: 'unknown' });
// `-` covers synthetic accessors such as `-$$Nest$mfoo`; `<>` covers `<init>`. Delimiters are disjoint, so matching is linear.
const SYMBOL_SHAPE = /^[\p{L}\p{N}_$<>-]+(?:\.[\p{L}\p{N}_$<>-]+)+$/u;
const NEWLINE = 0x0a;
const MAX_CANDIDATES = 20;

function stripSourceSuffix(symbol) {
  const paren = symbol.indexOf('(');
  return (paren < 0 ? symbol : symbol.slice(0, paren)).trim();
}

// R8/D8 desugared lambdas: `-$$Lambda$Outer$method$0` (R8) and `Outer$$ExternalSyntheticLambda0` (D8).
const R8_LAMBDA_PREFIX = '-$$Lambda$';

function isLambdaLike(className, method) {
  if (className.startsWith(R8_LAMBDA_PREFIX) || className.includes('$$ExternalSyntheticLambda')) return true;
  const nestedParts = className.split('$').slice(1);
  return nestedParts.some((part) => part === 'inlined' || /^\d+$/.test(part)) || method.includes('$lambda');
}

function outerClassOf(className) {
  const named = className.startsWith(R8_LAMBDA_PREFIX) ? className.slice(R8_LAMBDA_PREFIX.length) : className;
  return named.split('$')[0];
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
  const outerClass = outerClassOf(className);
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

function isInPackageDir(path, packageDir) {
  const dir = directoryOf(path);
  return dir === packageDir || dir.endsWith(`/${packageDir}`);
}

function frameFileNames(fileName) {
  return typeof fileName === 'string' && fileName ? [baseName(fileName)] : [];
}

/**
 * Splits the files that could hold the frame into confirmed mappings and weak matches.
 * A mapping lies in the package's directory and is named after the class, or else after the frame's file (a class
 * declared in another file, `@file:JvmName`). A file matched by name alone, outside that directory, is only weak.
 * Without a parsed package there is nothing to confirm, so nothing matches.
 */
function findMatches(index, parsed, fileName) {
  if (!parsed.pkg) return { mapped: [], weak: [] };
  const packageDir = parsed.pkg.replaceAll('.', '/');
  const byClass = filesNamed(index, classFileNames(parsed.outerClass)).filter((path) => isInPackageDir(path, packageDir));
  const byFile = filesNamed(index, frameFileNames(fileName));
  const mapped = byClass.length > 0 ? byClass : byFile.filter((path) => isInPackageDir(path, packageDir));
  return { mapped, weak: mapped.length > 0 ? [] : byFile };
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

function reasonsFor(path, { isMapping, fileName }) {
  const reasons = isMapping ? [REASONS.packagePath] : [];
  if (frameFileNames(fileName).includes(baseName(path))) reasons.push(REASONS.fileName);
  return reasons;
}

function compareCandidates(a, b) {
  return b.score - a.score || (a.path < b.path ? -1 : 1);
}

function statusOf({ mapped, weak }) {
  if (mapped.length > 0) return mapped.length === 1 ? 'found' : 'ambiguous';
  return weak.length > 0 ? 'weak-match' : 'not-found';
}

/**
 * Maps one Crashlytics frame to local source files among the walked `files` (POSIX paths relative to `root`).
 * Only `found` and `ambiguous` are mappings; `weak-match` lists same-named files in other packages. At most
 * MAX_CANDIDATES files are read and returned (`truncated: true` when more matched). A line beyond EOF is flagged, never clamped.
 */
export function locateFrame(root, files, frame) {
  const ios = parseIosSymbol(frame?.symbol);
  if (ios !== null || isIosFile(frame?.file)) return locateIosFrame(root, files, frame, ios);
  if (isNotInApp(frame?.symbol)) return { candidates: [], status: 'not-in-app' };
  const matches = findMatches(indexSourceFiles(files), parseFrameSymbol(frame?.symbol), frame?.file);
  const isMapping = matches.mapped.length > 0;
  const allPaths = (isMapping ? matches.mapped : matches.weak).sort();
  const line = normalizeLine(frame?.line);
  const candidates = allPaths
    .slice(0, MAX_CANDIDATES)
    .map((path) => describeCandidate(root, path, { line, reasons: reasonsFor(path, { isMapping, fileName: frame?.file }) }))
    .sort(compareCandidates);
  const result = { candidates, status: statusOf(matches) };
  return allPaths.length > MAX_CANDIDATES ? { ...result, truncated: true } : result;
}

/** Swift and Objective-C frames: a file maps when it declares the frame's type (see locate-frame-ios.js). */
function locateIosFrame(root, files, frame, parsed) {
  const matches = findIosMatches(root, files, parsed, frame?.file);
  const isMapping = matches.mapped.length > 0;
  const allPaths = (isMapping ? matches.mapped : matches.weak).sort();
  const line = normalizeLine(frame?.line);
  const candidates = allPaths
    .slice(0, MAX_CANDIDATES)
    .map((path) => describeCandidate(root, path, { line, reasons: matches.reasons.get(path) }))
    .sort(compareCandidates);
  const result = { candidates, status: statusOf(matches) };
  return allPaths.length > MAX_CANDIDATES ? { ...result, truncated: true } : result;
}
