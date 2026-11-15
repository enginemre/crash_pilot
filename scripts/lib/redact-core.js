import {
  VALUE_RULES, VERSION_KEY, VERSION_TOKEN, WHOLE_VERSION_TOKEN, USER_HEADER, BLOCK_INDICATOR, isRedactablePair,
} from './redact-rules.js';
import { bracedLayout, findValueEnd } from './redact-braced.js';

export const REDACTED = '[REDACTED]';

const KEY_PAIR = /(?<![\w.-])([A-Za-z_][\w.-]*)(["']?\s*[:=]\s*)/g;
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

// The bracket layout is built only for a line that has a key pair; most lines have none.
function scanPairs(line) {
  const matches = [...line.matchAll(KEY_PAIR)];
  if (matches.length === 0) return [];
  const layout = bracedLayout(line);
  return matches.map((m) => {
    const start = m.index + m[0].length;
    return { key: m[1], start, end: findValueEnd(layout, start) };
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

// Only the version token right after a version key is exempt, never the rest of a value that runs on.
function versionTokenEnd(line, start) {
  VERSION_TOKEN.lastIndex = start;
  return VERSION_TOKEN.test(line) ? VERSION_TOKEN.lastIndex : start;
}

function versionSpans(line) {
  if (!VERSION_KEY.test(line)) return [];
  return [...line.matchAll(KEY_PAIR)]
    .filter((m) => VERSION_KEY.test(m[1]))
    .map((m) => {
      const start = m.index + m[0].length;
      return [start, versionTokenEnd(line, start)];
    });
}

function redactValuePatterns(line, { versionKey }) {
  let text = line;
  let count = 0;
  // Spans are recomputed only after a rule changed the text, so an unchanged line is scanned once.
  let spans = null;
  let spansText = null;
  for (const rule of VALUE_RULES) {
    if (rule.skipInVersionKeys && versionKey) continue;
    if (rule.skipInVersionKeys && spansText !== text) {
      spans = versionSpans(text);
      spansText = text;
    }
    const ruleSpans = rule.skipInVersionKeys ? spans : [];
    text = text.replace(rule.re, (match, offset) => {
      if (rule.accept && !rule.accept(match)) return match;
      if (ruleSpans.some(([s, e]) => offset >= s && offset < e)) return match;
      count++;
      return REDACTED;
    });
  }
  return { text, count };
}

const indentOf = (line) => line.length - line.trimStart().length;
// A block scalar opened on a list item (`- token: |`) belongs to the key, which sits after the `- ` markers.
const LIST_ITEM_INDENT = /^\s*(?:-\s+)*/;
const blockIndentOf = (line) => LIST_ITEM_INDENT.exec(line)[0].length;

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
  // A blank line changes no state and matches no rule.
  if (line.trim() === '') return unchanged(line);
  if (state.block) {
    const body = redactBlockBody(line, state);
    if (body) return body;
  }
  const user = redactUserBlockId(line, state);
  const keys = redactSensitivePairs(user.text);
  if (keys.blockOpen) state.block = { indent: blockIndentOf(line) };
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
  if (json === undefined) {
    // A string under a version key is exempt only when it is a version token as a whole.
    return redactLines(str, { versionKey: VERSION_KEY.test(ctx.key ?? '') && WHOLE_VERSION_TOKEN.test(str) });
  }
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

/**
 * Redacts a JSON value (what JSON.parse returns): objects, arrays, strings, numbers, booleans and null.
 * Other values are not supported: a Date or Map comes back as `{}`, and a cyclic object throws RangeError,
 * which the hook withholds.
 */
export function redactValue(value) {
  return walk(value, { key: null, parentKey: null });
}
