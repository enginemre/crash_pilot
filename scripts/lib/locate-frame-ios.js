import { readCappedBuffer } from './read-capped.js';

export const IOS_SOURCE_EXTENSIONS = ['swift', 'm', 'mm'];
const SKIPPED_DIRS = new Set(['Pods', 'Carthage', '.build', 'SourcePackages', 'DerivedData', 'build']);
const IDENTIFIER = '[A-Za-z_][A-Za-z0-9_]*';
const OBJC_SYMBOL = new RegExp(`^[-+]\\[(${IDENTIFIER})(?:\\((${IDENTIFIER})\\))? [^\\]]+\\]$`);
const SWIFT_NAME = new RegExp(`^${IDENTIFIER}(?:\\.${IDENTIFIER})+$`);
// Leading decorations Crashlytics keeps on demangled Swift symbols.
const SWIFT_DECORATION = /^(?:(?:implicit )?closure #\d+ (?:\([^)]*\) )?in |specialized |merged )/;
const MAX_SYMBOL_LENGTH = 512;
const MAX_DECORATIONS = 8;
const MAX_CANDIDATES = 20;

function stripGenerics(text) {
  let current = text;
  for (let pass = 0; pass < 8; pass++) {
    const next = current.replace(/<[^<>]*>/g, '');
    if (next === current) break;
    current = next;
  }
  return current;
}

function parseSwift(symbol) {
  let text = symbol;
  for (let count = 0; count < MAX_DECORATIONS && SWIFT_DECORATION.test(text); count++) text = text.replace(SWIFT_DECORATION, '');
  const paren = text.indexOf('(');
  if (paren < 0) return null;
  const name = stripGenerics(text.slice(0, paren)).trim();
  if (!SWIFT_NAME.test(name)) return null;
  const parts = name.split('.');
  const method = parts.pop();
  // Types and the module start uppercase; a lowercase component is a package path (Kotlin), not Swift.
  if (!parts.every((part) => /^[A-Z_]/.test(part))) return null;
  return { types: parts.reverse(), method };
}

/** Parses a Crashlytics iOS frame symbol into candidate type names (innermost first), or null when it is not a Swift/ObjC method. */
export function parseIosSymbol(symbol) {
  if (typeof symbol !== 'string' || symbol.length === 0 || symbol.length > MAX_SYMBOL_LENGTH) return null;
  const objc = OBJC_SYMBOL.exec(symbol);
  if (objc) return { types: [objc[1]], method: null };
  return parseSwift(symbol);
}

export function isIosFile(fileName) {
  return typeof fileName === 'string' && IOS_SOURCE_EXTENSIONS.some((extension) => fileName.endsWith(`.${extension}`));
}

const baseName = (path) => path.slice(path.lastIndexOf('/') + 1);
const isSafeRelativePath = (path) => !path.startsWith('/') && !path.split('/').includes('..');
const isSkipped = (path) => path.split('/').some((segment) => SKIPPED_DIRS.has(segment));

function declarationPattern(types) {
  const names = types.join('|');
  return new RegExp(`(?:\\b(?:class|struct|enum|actor|extension|protocol)\\s+|@implementation\\s+)(?:${names})\\b`);
}

function declaresType(root, path, pattern) {
  const buffer = readCappedBuffer(root, path);
  return buffer !== null && pattern.test(buffer.toString('utf8'));
}

function sourceFiles(files) {
  return files.filter((path) => isIosFile(path) && isSafeRelativePath(path) && !isSkipped(path)).sort();
}

/**
 * Splits iOS source files into confirmed mappings (the file declares one of the frame's types) and weak matches
 * (same basename, no such declaration). The frame's file name leads; without it (or with `<compiler-generated>`)
 * files named after the type are the candidates.
 */
export function findIosMatches(root, files, parsed, frameFile) {
  const sources = sourceFiles(files);
  const wanted = isIosFile(frameFile) ? baseName(frameFile) : null;
  let candidates = wanted === null ? [] : sources.filter((path) => baseName(path) === wanted);
  if (candidates.length === 0) {
    const names = new Set(parsed?.types.flatMap((type) => IOS_SOURCE_EXTENSIONS.map((extension) => `${type}.${extension}`)) ?? []);
    candidates = sources.filter((path) => names.has(baseName(path)));
  }
  candidates = candidates.slice(0, MAX_CANDIDATES * 5);
  const pattern = parsed ? declarationPattern(parsed.types) : null;
  const reasons = new Map();
  const mapped = [];
  const weak = [];
  for (const path of candidates) {
    const declares = pattern !== null && declaresType(root, path, pattern);
    const list = [];
    if (declares) list.push('type-declaration');
    if (wanted !== null && baseName(path) === wanted) list.push('file-name');
    reasons.set(path, list);
    (declares ? mapped : weak).push(path);
  }
  return { mapped, weak, reasons };
}
