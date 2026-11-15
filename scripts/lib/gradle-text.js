const DEBUG_BLOCK_START = /\b(?:debug|(?:getByName|named)\(\s*["']debug["']\s*\)(?:\s*\.apply)?)\s*\{/g;

function startsWith(text, index, token) {
  return text.startsWith(token, index);
}

/** Removes // and block comments while leaving string literals (e.g. URLs) intact. */
export function stripGradleComments(text) {
  let out = '';
  let quote = null;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (quote) {
      out += ch;
      if (ch === '\\' && i + 1 < text.length) out += text[++i];
      else if (ch === quote || ch === '\n') quote = null;
      i++;
    } else if (startsWith(text, i, '//')) {
      while (i < text.length && text[i] !== '\n') i++;
    } else if (startsWith(text, i, '/*')) {
      const end = text.indexOf('*/', i + 2);
      i = end === -1 ? text.length : end + 2;
    } else {
      if (ch === '"' || ch === "'") quote = ch;
      out += ch;
      i++;
    }
  }
  return out;
}

/** Index just past the string literal that starts at `start`; a plain string ends at its line's end at the latest. */
function skipString(text, start) {
  const quote = text[start];
  if (text.startsWith(quote.repeat(3), start)) {
    const end = text.indexOf(quote.repeat(3), start + 3);
    return end === -1 ? text.length : end + 3;
  }
  for (let i = start + 1; i < text.length; i++) {
    if (text[i] === '\\') i++;
    else if (text[i] === quote) return i + 1;
    else if (text[i] === '\n') return i;
  }
  return text.length;
}

/** Index of the `}` closing the `{` at openIndex, or -1 when the block is unbalanced. Braces in strings do not count. */
function findClosingBrace(text, openIndex) {
  let depth = 0;
  for (let i = openIndex; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"' || ch === "'") i = skipString(text, i) - 1;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) return i;
  }
  return -1;
}

/**
 * Best-effort removal of `debug { ... }` build-type blocks so release flags are not confused with them.
 * An unbalanced block is left in place with everything after it.
 */
export function removeDebugBlocks(text) {
  let kept = '';
  let cursor = 0;
  DEBUG_BLOCK_START.lastIndex = 0;
  for (let match = DEBUG_BLOCK_START.exec(text); match; match = DEBUG_BLOCK_START.exec(text)) {
    const close = findClosingBrace(text, match.index + match[0].length - 1);
    if (close === -1) break;
    kept += text.slice(cursor, match.index);
    cursor = close + 1;
    DEBUG_BLOCK_START.lastIndex = cursor;
  }
  return kept + text.slice(cursor);
}

/** Finds `{ group = "X", name = "Y" }` catalog entries and returns them as `X:Y` coordinates; the text is not changed. */
export function normalizeCatalogEntries(text) {
  const coordinates = [];
  for (const [table] of text.matchAll(/\{[^{}]*\}/g)) {
    const group = /\bgroup\s*=\s*"([^"]+)"/.exec(table);
    const name = /\bname\s*=\s*"([^"]+)"/.exec(table);
    if (group && name) coordinates.push(`${group[1]}:${name[1]}`);
  }
  return { text, coordinates };
}

const PRODUCT_FLAVORS_START = /\bproductFlavors\s*\{/g;
const DECLARING_CALL = /^(?:create|register|maybeCreate)\(\s*(["'])([\w.-]+)\1\s*\)(?:\.apply)?$/;
const CONFIGURING_CALL = /^(?:getByName|named)\(\s*(["'])[\w.-]+\1\s*\)(?:\.apply)?$/;
const BARE_NAME = /^[A-Za-z_]\w*$/;
const NON_FLAVOR_BLOCKS = new Set(['all', 'configureEach', 'each', 'forEach', 'whenObjectAdded', 'else', 'try', 'finally', 'do']);
const UNSURE = Symbol('unsure');

function stringAssignment(property) {
  return new RegExp(`(?:^|[\\s;{(])${property}(?:\\s*=\\s*|\\s*\\(\\s*|\\s+)(["'])([^"'\\n]*)\\1`);
}

const APPLICATION_ID = stringAssignment('applicationId');
const APPLICATION_ID_SUFFIX = stringAssignment('applicationIdSuffix');
const DIMENSION = stringAssignment('dimension');
const DIMENSION_ASSIGNED = /(?:^|[\s;{(])dimension(?:\s*=\s*|\s*\(\s*|\s+)\S/;
const FLAVOR_DIMENSIONS_NAME = /\bflavorDimensions?\b/g;
const STRING_LITERAL = /(["'])([^"'\n$]*)\1/g;
const BUILD_TYPES_START = /\bbuildTypes\s*\{/g;
const BUILD_TYPE_HEADER = /^(?:(?:create|register|maybeCreate|getByName|named)\(\s*(["'])([\w.-]+)\1\s*\)(?:\.apply)?|([A-Za-z_]\w*))$/;

/** Literal string assigned to a property; null when absent or interpolated. */
function readLiteral(body, pattern) {
  const value = pattern.exec(body)?.[2];
  return value === undefined || value.includes('$') ? null : value;
}

function lastLine(text) {
  return text.split(/[\n;]/).map((line) => line.trim()).filter(Boolean).pop() ?? '';
}

/** Flavor name declared by a block header, null for a non-declaring block, UNSURE for anything else. */
function classifyHeader(header) {
  const call = DECLARING_CALL.exec(header);
  if (call) return call[2];
  if (CONFIGURING_CALL.test(header) || NON_FLAVOR_BLOCKS.has(header)) return null;
  return BARE_NAME.test(header) ? header : UNSURE;
}

function toFlavor(name, block) {
  const dimension = readLiteral(block, DIMENSION);
  return {
    name,
    applicationId: readLiteral(block, APPLICATION_ID),
    applicationIdSuffix: readLiteral(block, APPLICATION_ID_SUFFIX),
    dimension,
    dimensionUnresolved: dimension === null && DIMENSION_ASSIGNED.test(block),
  };
}

function splitStatements(text) {
  return text.split(/[\n;]/).map((line) => line.trim()).filter(Boolean);
}

/** `create("a")` with no block still declares a flavor, with no ids. */
function declaredWithoutBlock(statements) {
  return statements.map((statement) => DECLARING_CALL.exec(statement)?.[2]).filter(Boolean).map((name) => toFlavor(name, ''));
}

function parseFlavorBlocks(body) {
  const flavors = [];
  let cursor = 0;
  for (let open = body.indexOf('{'); open !== -1; open = body.indexOf('{', cursor)) {
    const close = findClosingBrace(body, open);
    const statements = splitStatements(body.slice(cursor, open));
    const name = classifyHeader(statements.pop() ?? '');
    if (close === -1 || name === UNSURE) return null;
    flavors.push(...declaredWithoutBlock(statements));
    if (name) flavors.push(toFlavor(name, body.slice(open + 1, close)));
    cursor = close + 1;
  }
  flavors.push(...declaredWithoutBlock(splitStatements(body.slice(cursor))));
  return flavors;
}

/**
 * End of the statement starting at `start`: a newline or `;` at parenthesis depth 0, so `f(\n"a"\n)` is one statement.
 * It never runs past `limit` (the next statement of the same kind), which keeps unclosed parentheses linear overall.
 */
function statementEnd(text, start, limit) {
  let depth = 0;
  for (let i = start; i < limit; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')') depth--;
    else if ((text[i] === '\n' || text[i] === ';') && depth <= 0) return i;
  }
  return limit;
}

/** Dimension names written as string literals in `flavorDimensions` / `flavorDimension` statements. */
export function parseFlavorDimensions(text) {
  const matches = [...text.matchAll(FLAVOR_DIMENSIONS_NAME)];
  const names = new Set();
  matches.forEach((match, i) => {
    const start = match.index + match[0].length;
    const statement = text.slice(start, statementEnd(text, start, matches[i + 1]?.index ?? text.length));
    for (const literal of statement.matchAll(STRING_LITERAL)) names.add(literal[2]);
  });
  return [...names];
}

function headerBuildTypeName(header) {
  const match = BUILD_TYPE_HEADER.exec(header);
  return match ? (match[2] ?? match[3]) : null;
}

function buildTypeNamesIn(body) {
  const names = [];
  let cursor = 0;
  for (let open = body.indexOf('{'); open !== -1; open = body.indexOf('{', cursor)) {
    const close = findClosingBrace(body, open);
    const name = headerBuildTypeName(lastLine(body.slice(cursor, open)));
    if (name) names.push(name);
    if (close === -1) break;
    cursor = close + 1;
  }
  return names;
}

/** Names of the build types declared in `buildTypes { }` blocks (the implicit `debug` and `release` are not added). */
export function parseBuildTypeNames(text) {
  const names = new Set();
  for (const match of text.matchAll(BUILD_TYPES_START)) {
    const open = match.index + match[0].length - 1;
    const close = findClosingBrace(text, open);
    if (close === -1) continue;
    for (const name of buildTypeNamesIn(text.slice(open + 1, close))) names.add(name);
  }
  return [...names];
}

/**
 * Flavors declared in `productFlavors { }` blocks of comment-stripped Gradle text, in declaration order.
 * Returns null when a block cannot be parsed with confidence (unbalanced braces, control flow, unknown calls).
 */
export function parseProductFlavors(text) {
  const flavors = new Map();
  for (const match of text.matchAll(PRODUCT_FLAVORS_START)) {
    const open = match.index + match[0].length - 1;
    const close = findClosingBrace(text, open);
    const parsed = close === -1 ? null : parseFlavorBlocks(text.slice(open + 1, close));
    if (!parsed) return null;
    for (const flavor of parsed) if (!flavors.has(flavor.name)) flavors.set(flavor.name, flavor);
  }
  return [...flavors.values()];
}
