// A purpose-built reader for Gradle's JUnit XML. It tokenizes with indexOf and sticky regexes only, so cost stays
// linear in the input; CDATA sections (system-out, system-err, failure bodies) are text, never elements.
const BODY_CAP_CHARS = 64 * 1024;
const OUTCOME_BY_ELEMENT = new Map([['failure', 'failed'], ['error', 'error'], ['skipped', 'skipped']]);
const NAMED_ENTITIES = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
// Digit runs are bounded so a hostile reference like &#99999999999; stays literal instead of becoming a huge number.
const ENTITY = /&(#x[0-9a-fA-F]{1,8}|#[0-9]{1,8}|lt|gt|amp|quot|apos);/g;
const SPACE_CODES = new Set([9, 10, 13, 32]);
const EQUALS = 61;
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

function skipSpaces(text, from) {
  let index = from;
  while (index < text.length && SPACE_CODES.has(text.charCodeAt(index))) index += 1;
  return index;
}

/** Reads the end of one name token: the first space or `=` at or after `from`. */
function findNameEnd(text, from) {
  let index = from;
  while (index < text.length && !SPACE_CODES.has(text.charCodeAt(index)) && text.charCodeAt(index) !== EQUALS) index += 1;
  return index;
}

/**
 * Reads name="value" and name='value' pairs, first occurrence wins. A scan that finds no valid pair skips the whole
 * bad token in one step, so garbage between attributes cannot cost more than its own length. The result has no
 * prototype, so an attribute called `__proto__` or `constructor` is an ordinary key.
 */
function readAttributes(raw) {
  const attributes = Object.create(null);
  let index = skipSpaces(raw, 0);
  while (index < raw.length) {
    const nameEnd = findNameEnd(raw, index);
    const key = raw.slice(index, nameEnd);
    const equalsAt = skipSpaces(raw, nameEnd);
    const quoteAt = skipSpaces(raw, equalsAt + 1);
    const quote = raw[quoteAt];
    const isPair = key !== '' && raw.charCodeAt(equalsAt) === EQUALS && (quote === '"' || quote === "'");
    const valueEnd = isPair ? raw.indexOf(quote, quoteAt + 1) : -1;
    if (isPair && valueEnd === -1) break;
    if (isPair) attributes[key] ??= decodeEntities(raw.slice(quoteAt + 1, valueEnd));
    // After a non-pair, resume at the next token; the `=` of a stray `=` token is consumed by nameEnd + 1.
    index = skipSpaces(raw, isPair ? valueEnd + 1 : Math.max(nameEnd, index + 1));
  }
  return attributes;
}

function startCase(rawAttributes) {
  const { name } = readAttributes(rawAttributes);
  return { name: name ?? '', outcome: 'passed', type: null, message: null, body: '' };
}

function markOutcome(current, element, rawAttributes) {
  const { type, message } = readAttributes(rawAttributes);
  Object.assign(current, { outcome: OUTCOME_BY_ELEMENT.get(element), type: type ?? null, message: message ?? null });
}

// The first failure or error wins, so a case with a failure and a later error stays one failed case. A skip never hides
// one: reading a failing case as skipped would turn a red into no-tests.
function canRecordOutcome(current, element) {
  if (!current) return false;
  return current.outcome === 'passed' || (current.outcome === 'skipped' && element !== 'skipped');
}

function finishCase(state) {
  state.cases.push(state.current);
  state.current = null;
}

function handleOutcomeStart(state, token) {
  if (!canRecordOutcome(state.current, token.name)) return;
  markOutcome(state.current, token.name, token.attributes);
  if (!token.selfClosing) state.capture = { pieces: [], size: 0 };
}

function handleStart(state, token) {
  if (!token.selfClosing) state.stack.push(token.name);
  if (token.name === 'testsuite') state.suites += 1;
  if (OUTCOME_BY_ELEMENT.has(token.name)) handleOutcomeStart(state, token);
  if (token.name !== 'testcase') return;
  state.current = startCase(token.attributes);
  if (token.selfClosing) finishCase(state);
}

function handleEnd(state, token) {
  if (state.stack.pop() !== token.name) fail('mismatched end tag');
  if (OUTCOME_BY_ELEMENT.has(token.name) && state.capture) {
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
