import { VALUE_RULES, isRedactablePair } from './redact-rules.js';

export const REDACTED = '[REDACTED]';

const KEY_PAIR = /(?<![\w.-])([A-Za-z_][\w.-]*)(["']?\s*[:=]\s*)/g;
const VERSION_KEY = /version/i;
// YAML block header: `|` or `>`, then an optional indentation digit and chomping sign in either order.
const BLOCK_HEADER = '[|>](?:[1-9][+-]?|[+-][1-9]?)?';
const USER_HEADER = new RegExp(`^(\\s*(?:-\\s+)?)user\\s*:\\s*(?:${BLOCK_HEADER})?\\s*$`);
const BLOCK_INDICATOR = new RegExp(`^${BLOCK_HEADER}$`);
// Inside `{ … }` a value ends at `, <key>:` (the key may be quoted, as in inline JSON) or at `}`.
// No `\s*` before `}`: the caller trims, and a leading `\s*` backtracks over every whitespace run.
const BRACED_VALUE_END = /,\s*["']?[A-Za-z_][\w.-]*["']?\s*[:=]|\}/;
const BRACED_SEARCH_WINDOW = 4096;
const ID_LINE = /^(\s*id\s*:\s*)(\S.*?)(\s*)$/;

const unchanged = (text) => ({ text, count: 0 });

function parseJsonContainer(text) {
  const trimmed = text.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return undefined;
  try {
    const parsed = JSON.parse(trimmed);
    return parsed !== null && typeof parsed === 'object' ? parsed : undefined;
  } catch {
    return undefined;
  }
}

// Brace depth before each position, so a long line costs one pass instead of one pass per pair.
function braceDepths(line) {
  const depths = new Int32Array(line.length + 1);
  let depth = 0;
  for (let i = 0; i < line.length; i++) {
    depths[i] = depth;
    if (line[i] === '{') depth++;
    else if (line[i] === '}') depth--;
  }
  depths[line.length] = depth;
  return depths;
}

// Only inside `{ … }` breadcrumb params does anything but the line end close a value.
// The search window bounds the cost; without a terminator in it the value runs to the line end.
function findValueEnd(line, start, layout) {
  const lineEnd = Math.max(start, layout.trimmedLength);
  if (layout.depths[start] <= 0) return lineEnd;
  const window = line.slice(start, start + BRACED_SEARCH_WINDOW);
  const stop = window.search(BRACED_VALUE_END);
  return stop === -1 ? lineEnd : start + window.slice(0, stop).trimEnd().length;
}

function scanPairs(line) {
  const layout = { depths: braceDepths(line), trimmedLength: line.trimEnd().length };
  return [...line.matchAll(KEY_PAIR)].map((m) => {
    const start = m.index + m[0].length;
    return { key: m[1], start, end: findValueEnd(line, start, layout) };
  });
}

function redactSensitivePairs(line) {
  let out = '';
  let cursor = 0;
  let count = 0;
  let blockOpen = false;
  for (const { key, start, end } of scanPairs(line)) {
    if (start < cursor || start === end) continue;
    const value = line.slice(start, end);
    if (!isRedactablePair(key, value)) continue;
    if (BLOCK_INDICATOR.test(value)) {
      blockOpen = true;
      continue;
    }
    if (value === REDACTED) continue;
    out += line.slice(cursor, start) + REDACTED;
    cursor = end;
    count++;
  }
  return { text: out + line.slice(cursor), count, blockOpen };
}

function redactUserBlockId(line, state) {
  const header = USER_HEADER.exec(line);
  if (header) {
    state.user = { indent: header[1].length, child: null };
    return unchanged(line);
  }
  if (!state.user || line.trim() === '') return unchanged(line);
  const indent = indentOf(line);
  if (indent <= state.user.indent) {
    state.user = null;
    return unchanged(line);
  }
  state.user.child ??= indent;
  const id = indent === state.user.child ? ID_LINE.exec(line) : null;
  if (!id || id[2] === REDACTED) return unchanged(line);
  if (BLOCK_INDICATOR.test(id[2])) {
    state.block = { indent };
    return unchanged(line);
  }
  return { text: id[1] + REDACTED + id[3], count: 1 };
}

function versionSpans(line) {
  return scanPairs(line)
    .filter(({ key }) => VERSION_KEY.test(key))
    .map(({ start, end }) => [start, end]);
}

function redactValuePatterns(line, { versionKey }) {
  let text = line;
  let count = 0;
  for (const rule of VALUE_RULES) {
    if (rule.skipInVersionKeys && versionKey) continue;
    const spans = rule.skipInVersionKeys ? versionSpans(text) : [];
    text = text.replace(rule.re, (match, offset) => {
      if (rule.accept && !rule.accept(match)) return match;
      if (spans.some(([s, e]) => offset >= s && offset < e)) return match;
      count++;
      return REDACTED;
    });
  }
  return { text, count };
}

const indentOf = (line) => line.length - line.trimStart().length;

// Redacts a body line of a sensitive block scalar; returns null once the block ended.
function redactBlockBody(line, state) {
  if (line.trim() === '') return unchanged(line);
  if (indentOf(line) <= state.block.indent) {
    state.block = null;
    return null;
  }
  const [, lead, , trail] = /^(\s*)(.*?)(\s*)$/.exec(line);
  return { text: lead + REDACTED + trail, count: 1 };
}

function redactLine(line, state, options) {
  if (state.block) {
    const body = redactBlockBody(line, state);
    if (body) return body;
  }
  const user = redactUserBlockId(line, state);
  const keys = redactSensitivePairs(user.text);
  if (keys.blockOpen) state.block = { indent: indentOf(line) };
  const values = redactValuePatterns(keys.text, options);
  return { text: values.text, count: user.count + keys.count + values.count };
}

function redactLines(text, options) {
  const state = { user: null, block: null };
  let count = 0;
  const lines = text.split('\n').map((line) => {
    const result = redactLine(line, state, options);
    count += result.count;
    return result.text;
  });
  return { text: lines.join('\n'), count };
}

function redactString(str, ctx) {
  const json = parseJsonContainer(str);
  if (json === undefined) return redactLines(str, { versionKey: VERSION_KEY.test(ctx.key ?? '') });
  const result = walk(json, ctx);
  return result.count === 0 ? unchanged(str) : { text: JSON.stringify(result.value), count: result.count };
}

function shouldMaskByKey(value, { key, parentKey }) {
  if (key === null || value === null || value === undefined || value === '' || value === REDACTED) return false;
  return isRedactablePair(key, value) || (key === 'id' && parentKey === 'user');
}

function walkArray(items, ctx) {
  let count = 0;
  const value = items.map((item) => {
    const result = walk(item, ctx);
    count += result.count;
    return result.value;
  });
  return { value, count };
}

function walkObject(obj, key) {
  let count = 0;
  const entries = Object.entries(obj).map(([k, v]) => {
    const result = walk(v, { key: k, parentKey: key });
    count += result.count;
    return [k, result.value];
  });
  return { value: Object.fromEntries(entries), count };
}

function walk(value, ctx) {
  if (shouldMaskByKey(value, ctx)) return { value: REDACTED, count: 1 };
  if (typeof value === 'string') {
    const { text, count } = redactString(value, ctx);
    return { value: text, count };
  }
  if (Array.isArray(value)) return walkArray(value, ctx);
  if (value !== null && typeof value === 'object') return walkObject(value, ctx.key);
  return { value, count: 0 };
}

export function redactText(text) {
  if (typeof text !== 'string') throw new TypeError('redactText expects a string');
  return redactString(text, { key: null, parentKey: null });
}

export function redactValue(value) {
  return walk(value, { key: null, parentKey: null });
}
