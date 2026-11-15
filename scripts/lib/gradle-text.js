const DEBUG_BLOCK_START = /\b(?:debug|getByName\(\s*["']debug["']\s*\))\s*\{/;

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

/** Index of the `}` closing the `{` at openIndex, or -1 when the block is unbalanced. */
function findClosingBrace(text, openIndex) {
  let depth = 0;
  for (let i = openIndex; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}' && --depth === 0) return i;
  }
  return -1;
}

function findBlockEnd(text, openIndex) {
  const close = findClosingBrace(text, openIndex);
  return close === -1 ? text.length : close + 1;
}

/** Best-effort removal of `debug { ... }` build-type blocks so release flags are not confused with them. */
export function removeDebugBlocks(text) {
  let result = text;
  for (let match = DEBUG_BLOCK_START.exec(result); match; match = DEBUG_BLOCK_START.exec(result)) {
    const openIndex = match.index + match[0].length - 1;
    result = result.slice(0, match.index) + result.slice(findBlockEnd(result, openIndex));
  }
  return result;
}

/** Rewrites `{ group = "X", name = "Y" }` catalog entries to `{ module = "X:Y" }`. */
export function normalizeCatalogEntries(text) {
  return text.replace(/\{[^{}]*\}/g, (table) => {
    const group = /\bgroup\s*=\s*"([^"]+)"/.exec(table);
    const name = /\bname\s*=\s*"([^"]+)"/.exec(table);
    return group && name ? `${table} module = "${group[1]}:${name[1]}"` : table;
  });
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
  return {
    name,
    applicationId: readLiteral(block, APPLICATION_ID),
    applicationIdSuffix: readLiteral(block, APPLICATION_ID_SUFFIX),
    dimension: readLiteral(block, DIMENSION),
  };
}

function parseFlavorBlocks(body) {
  const flavors = [];
  let cursor = 0;
  for (let open = body.indexOf('{'); open !== -1; open = body.indexOf('{', cursor)) {
    const close = findClosingBrace(body, open);
    const name = classifyHeader(lastLine(body.slice(cursor, open)));
    if (close === -1 || name === UNSURE) return null;
    if (name) flavors.push(toFlavor(name, body.slice(open + 1, close)));
    cursor = close + 1;
  }
  return flavors;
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
