import {
  VALUE_RULES, VERSION_KEY, VERSION_TOKEN, VERSION_LIST_ITEM, VERSION_LIST_SEPARATOR, VERSION_LIST_OPEN, IPV4_SHAPED_ITEM,
  BARE_VERSION_START,
  USER_HEADER, BLOCK_INDICATOR, isRedactablePair,
  EVENT_ID_INLINE, EVENT_ID_RESOURCE, EVENT_ID_BLOCK_HEADER, EVENT_ID_BODY, EVENT_ID_DIGITS,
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

// The end of a sticky match of `re` at `at`, or -1.
function stickyEnd(re, text, at) {
  re.lastIndex = at;
  return re.test(text) ? re.lastIndex : -1;
}

const GROUPED_PHONE = VALUE_RULES.find((rule) => rule.name === 'phone-grouped');

// A dotted number such as `06.12.34.56.78` is also a grouped phone number.
function holdsGroupedPhone(token) {
  for (const m of token.matchAll(GROUPED_PHONE.re)) {
    if (GROUPED_PHONE.accept(m[0])) return true;
  }
  return false;
}

// A token glued to `+digit` gets no span, so a phone after it is not hidden behind a kept version: the IPv4 rule
// then masks an IPv4-shaped token, and the `]` it leaves lets the international phone rule start at the `+`.
const PLUS_DIGIT = /\+\d/y;
const gluedPlusDigit = (text, end) => stickyEnd(PLUS_DIGIT, text, end) >= 0;

// Comma-list items from `from` on. An item shaped like an IPv4 address or a grouped phone number gets no span, so
// its rule still applies.
function addListItemSpans(text, from, spans) {
  let cursor = from;
  while (cursor >= 0) {
    const end = stickyEnd(VERSION_LIST_ITEM, text, cursor);
    if (end < 0) return;
    const item = text.slice(cursor, end);
    if (!IPV4_SHAPED_ITEM.test(item) && !holdsGroupedPhone(item) && !gluedPlusDigit(text, end)) spans.push([cursor, end]);
    cursor = stickyEnd(VERSION_LIST_SEPARATOR, text, end);
  }
}

// A phone-shaped leading token stays exempt only where it was before Ruling 46: a bare version after a key in text,
// or an object string that is that token alone. A named token or one followed by more text gets the phone rule.
function keepsPhoneShaped(text, [start, end], origin) {
  if (!BARE_VERSION_START.test(text.slice(start, end))) return false;
  return origin === 'key' || (origin === 'wholeString' && text.slice(end).trim() === '');
}

// Only the version tokens of a version value are exempt: its leading token and the items of a comma list of
// versions, never the rest of a value that runs on. Every item of a `[…]` list is treated as a list item.
// `origin` is 'key' (after a version key in text), 'wholeString' or 'string' (the start of an object string).
function addVersionValueSpans(text, start, spans, origin) {
  const listStart = stickyEnd(VERSION_LIST_OPEN, text, start);
  if (listStart >= 0) {
    addListItemSpans(text, listStart, spans);
    return;
  }
  const end = stickyEnd(VERSION_TOKEN, text, start);
  if (end < 0) return;
  const phoneOk = keepsPhoneShaped(text, [start, end], origin) || !holdsGroupedPhone(text.slice(start, end));
  if (phoneOk && !gluedPlusDigit(text, end)) spans.push([start, end]);
  addListItemSpans(text, stickyEnd(VERSION_LIST_SEPARATOR, text, end), spans);
}

// Sorted spans that never overlap; a span that overlaps an earlier one is dropped, which only masks more.
function disjointSpans(spans) {
  spans.sort((a, b) => a[0] - b[0]);
  let end = -1;
  return spans.filter(([s, e]) => {
    if (s < end) return false;
    end = e;
    return true;
  });
}

// `leadingVersion` is false, or the origin of a version value at the start of the line ('wholeString' or 'string').
function versionSpans(line, leadingVersion) {
  const spans = [];
  if (leadingVersion) addVersionValueSpans(line, 0, spans, leadingVersion);
  if (VERSION_KEY.test(line)) {
    for (const m of line.matchAll(KEY_PAIR)) {
      if (VERSION_KEY.test(m[1])) addVersionValueSpans(line, m.index + m[0].length, spans, 'key');
    }
  }
  return disjointSpans(spans);
}

// A rule's matches arrive in offset order, so one forward pass over the spans decides them all.
function wholeSpanCheck(spans) {
  let i = 0;
  return (offset, length) => {
    while (i < spans.length && spans[i][1] <= offset) i++;
    return i < spans.length && spans[i][0] <= offset && offset + length <= spans[i][1];
  };
}

const lastDigitsSpan = (m) => [m.index + m[0].length - EVENT_ID_DIGITS, m.index + m[0].length];

// The digits of an event id: after an `eventId` key in the text, in an event resource name, or the whole line when it
// is a block scalar body or the value under an `eventId` key in an object (`wholeLine`). Sorted and disjoint.
function eventIdSpans(text, wholeLine) {
  const spans = [];
  if (wholeLine) {
    const body = EVENT_ID_BODY.exec(text);
    const start = body ? text.indexOf(body[1]) : -1;
    if (start >= 0) spans.push([start, start + EVENT_ID_DIGITS]);
  }
  if (text.includes('eventId')) spans.push(...[...text.matchAll(EVENT_ID_INLINE)].map(lastDigitsSpan));
  if (text.includes('/events/')) spans.push(...[...text.matchAll(EVENT_ID_RESOURCE)].map(lastDigitsSpan));
  return disjointSpans(spans);
}

// A match is skipped only when it lies wholly inside a version token; one that starts inside and runs past is masked.
function redactValuePatterns(line, { leadingVersion, eventIdLine }) {
  let text = line;
  let count = 0;
  // Spans are recomputed only after a rule changed the text, so an unchanged line is scanned once.
  let spans = null;
  let spansText = null;
  for (const rule of VALUE_RULES) {
    if (rule.skipInVersionKeys && spansText !== text) {
      spans = versionSpans(text, leadingVersion);
      spansText = text;
    }
    const insideVersion = rule.skipInVersionKeys ? wholeSpanCheck(spans) : () => false;
    const insideEventId = rule.skipInEventIds ? wholeSpanCheck(eventIdSpans(text, eventIdLine)) : () => false;
    text = text.replace(rule.re, (match, offset) => {
      if (rule.accept && !rule.accept(match)) return match;
      if (insideVersion(offset, match.length) || insideEventId(offset, match.length)) return match;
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

// True for the body line of an `eventId: |` block scalar; an `eventId: |` header opens one.
function isEventIdBlockBody(line, state) {
  if (state.eventIdBlock && indentOf(line) > state.eventIdBlock.indent) return true;
  state.eventIdBlock = EVENT_ID_BLOCK_HEADER.test(line) ? { indent: blockIndentOf(line) } : null;
  return false;
}

function redactLine(line, state, options) {
  // A blank line changes no state and matches no rule.
  if (line.trim() === '') return unchanged(line);
  const eventIdLine = options.eventIdLine || isEventIdBlockBody(line, state);
  if (state.block) {
    const body = redactBlockBody(line, state);
    if (body) return body;
  }
  const user = redactUserBlockId(line, state);
  const keys = redactSensitivePairs(user.text);
  if (keys.blockOpen) state.block = { indent: blockIndentOf(line) };
  const values = redactValuePatterns(keys.text, { ...options, eventIdLine });
  return { text: values.text, count: user.count + keys.count + values.count };
}

function redactLines(text, options) {
  const state = { user: null, block: null, eventIdBlock: null };
  let count = 0;
  const split = text.split('\n');
  // Only the first line of a string under a version key starts with the version value.
  const leadingOrigin = split.length === 1 ? 'wholeString' : 'string';
  const lines = split.map((line, index) => {
    const result = redactLine(line, state, {
      leadingVersion: options.leadingVersion && index === 0 && leadingOrigin,
      eventIdLine: options.eventIdLine,
    });
    count += result.count;
    return result.text;
  });
  return { text: lines.join('\n'), count };
}

function redactString(str, ctx) {
  const json = parseJsonContainer(str);
  if (json === undefined) {
    // A string under a version key gets the same leading-token exemption as a version value in text.
    return redactLines(str, { leadingVersion: VERSION_KEY.test(ctx.key ?? ''), eventIdLine: ctx.key === 'eventId' });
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
