// A purpose-built reader for Gradle's JUnit XML. It tokenizes with indexOf and sticky regexes only, so cost stays
// linear in the input; CDATA sections (system-out, system-err, failure bodies) are text, never elements.
const BODY_CAP_CHARS = 64 * 1024;
const OUTCOME_BY_ELEMENT = { failure: 'failed', error: 'error', skipped: 'skipped' };
const NAMED_ENTITIES = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
// Digit runs are bounded so a hostile reference like &#99999999999; stays literal instead of becoming a huge number.
const ENTITY = /&(#x[0-9a-fA-F]{1,8}|#[0-9]{1,8}|lt|gt|amp|quot|apos);/g;
const ATTRIBUTE = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const TAG_NAME = /[^\s/>]+/y;
const QUOTES = new Set([34, 39]);
const GREATER_THAN = 62;
const SLASH = 47;

export class MalformedXmlError extends Error {
  constructor(reason) {
    super(reason);
    this.name = 'MalformedXmlError';
  }
}

function fail(reason) {
  throw new MalformedXmlError(reason);
}

function decodeReference(match, body) {
  if (body[0] !== '#') return NAMED_ENTITIES[body];
  const codePoint = body[1] === 'x' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
  const isScalar = codePoint > 0 && codePoint <= 0x10ffff && !(codePoint >= 0xd800 && codePoint <= 0xdfff);
  return isScalar ? String.fromCodePoint(codePoint) : match;
}

/** Decodes the five named entities and numeric references in one pass, so `&amp;lt;` becomes `&lt;`. */
export function decodeEntities(text) {
  return text.includes('&') ? text.replace(ENTITY, decodeReference) : text;
}

function skipPast(xml, terminator, from) {
  const index = xml.indexOf(terminator, from);
  if (index === -1) fail('unterminated markup');
  return index + terminator.length;
}

/** Finds the `>` that closes a tag, ignoring any `>` inside a quoted attribute value. */
function findTagEnd(xml, from) {
  let quote = 0;
  for (let index = from; index < xml.length; index += 1) {
    const code = xml.charCodeAt(index);
    if (quote) {
      if (code === quote) quote = 0;
    } else if (QUOTES.has(code)) {
      quote = code;
    } else if (code === GREATER_THAN) {
      return index;
    }
  }
  return fail('unterminated tag');
}

function readTagName(xml, from) {
  TAG_NAME.lastIndex = from;
  const match = TAG_NAME.exec(xml);
  if (!match) fail('tag without a name');
  return match[0];
}

function scanCdata(xml, at, emit) {
  const start = at + '<![CDATA['.length;
  const end = skipPast(xml, ']]>', start);
  emit({ kind: 'text', text: xml.slice(start, end - 3), decode: false });
  return end;
}

function scanEndTag(xml, at, emit) {
  const end = findTagEnd(xml, at);
  emit({ kind: 'end', name: readTagName(xml, at + 2) });
  return end + 1;
}

function scanStartTag(xml, at, emit) {
  const end = findTagEnd(xml, at);
  const name = readTagName(xml, at + 1);
  const attributes = xml.slice(at + 1 + name.length, end);
  emit({ kind: 'start', name, attributes, selfClosing: xml.charCodeAt(end - 1) === SLASH });
  return end + 1;
}

function scanMarkup(xml, at, emit) {
  if (xml.startsWith('<![CDATA[', at)) return scanCdata(xml, at, emit);
  if (xml.startsWith('<!--', at)) return skipPast(xml, '-->', at + 4);
  if (xml.startsWith('<?', at)) return skipPast(xml, '?>', at + 2);
  if (xml.startsWith('<!', at)) return skipPast(xml, '>', at + 2);
  if (xml.startsWith('</', at)) return scanEndTag(xml, at, emit);
  return scanStartTag(xml, at, emit);
}

function scanTokens(xml, emit) {
  let position = 0;
  while (position < xml.length) {
    const tagStart = xml.indexOf('<', position);
    if (tagStart === -1) return;
    if (tagStart > position) emit({ kind: 'text', text: xml.slice(position, tagStart), decode: true });
    position = scanMarkup(xml, tagStart, emit);
  }
}

function readAttributes(raw) {
  const attributes = {};
  for (const [, key, double, single] of raw.matchAll(ATTRIBUTE)) {
    attributes[key] ??= decodeEntities(double ?? single);
  }
  return attributes;
}

function startCase(rawAttributes) {
  const { name } = readAttributes(rawAttributes);
  return { name: name ?? '', outcome: 'passed', type: null, message: null, body: '' };
}

// Only the first non-passing child counts: a case with a failure and a later error stays one failed case.
function markOutcome(current, element, rawAttributes) {
  const { type, message } = readAttributes(rawAttributes);
  Object.assign(current, { outcome: OUTCOME_BY_ELEMENT[element], type: type ?? null, message: message ?? null });
}

function finishCase(state) {
  state.cases.push(state.current);
  state.current = null;
}

function handleOutcomeStart(state, token) {
  if (state.current?.outcome !== 'passed') return;
  markOutcome(state.current, token.name, token.attributes);
  if (!token.selfClosing) state.capture = { pieces: [], size: 0 };
}

function handleStart(state, token) {
  if (!token.selfClosing) state.stack.push(token.name);
  if (token.name === 'testsuite') state.suites += 1;
  if (token.name in OUTCOME_BY_ELEMENT) handleOutcomeStart(state, token);
  if (token.name !== 'testcase') return;
  state.current = startCase(token.attributes);
  if (token.selfClosing) finishCase(state);
}

function handleEnd(state, token) {
  if (state.stack.pop() !== token.name) fail('mismatched end tag');
  if (token.name in OUTCOME_BY_ELEMENT && state.capture) {
    state.current.body = state.capture.pieces.join('');
    state.capture = null;
  }
  if (token.name === 'testcase') finishCase(state);
}

function handleText(state, token) {
  const { capture } = state;
  if (!capture || capture.size >= BODY_CAP_CHARS) return;
  const text = token.decode ? decodeEntities(token.text) : token.text;
  capture.pieces.push(text);
  capture.size += text.length;
}

const HANDLERS = { start: handleStart, end: handleEnd, text: handleText };

/**
 * Returns one record per `<testcase>`: `{ name, outcome, type, message, body }`, where outcome is
 * `passed|failed|error|skipped` and message is the decoded attribute, uncapped. Throws MalformedXmlError.
 */
export function parseJunit(xml) {
  const state = { stack: [], cases: [], current: null, capture: null, suites: 0 };
  scanTokens(xml, (token) => HANDLERS[token.kind](state, token));
  if (state.stack.length > 0) fail('unclosed element');
  if (state.suites === 0) fail('no testsuite element');
  return state.cases;
}
