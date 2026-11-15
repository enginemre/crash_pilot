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

function findBlockEnd(text, openIndex) {
  let depth = 0;
  for (let i = openIndex; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}' && --depth === 0) return i + 1;
  }
  return text.length;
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
