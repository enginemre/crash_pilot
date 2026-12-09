// Rule data and key predicates only. The walkers live in redact-core.js.
// Value rules contain no capture groups: the core relies on replace() callback
// arguments being (match, offset, string).

const octet = '(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)';
const hextet = '[0-9a-f]{1,4}';
const countDigits = (s) => s.replace(/\D/g, '').length;
const inRange = (n, min, max) => n >= min && n <= max;

function passesLuhn(match) {
  const digits = match.replace(/\D/g, '');
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) d = d * 2 > 9 ? d * 2 - 9 : d * 2;
    sum += d;
  }
  return sum % 10 === 0;
}

// Keys whose version tokens keep version-shaped numbers (card, IPv4 and phone rules are skipped there).
export const VERSION_KEY = /version/i;
// A version token contains a dot (`4.12.0`, `v10.0.0.2`), then optional letters (`4.12.0b`) and pre-release or build
// parts (`-beta1`, `_debug`, `+build.7`). Each part starts with a separator its body cannot contain, so matching
// stays linear. A part never starts with a contiguous card prefix (13 digits from `3`-`6`, or 16 from `22`-`27`), so a
// card glued with `-` or `_` is not inside the token; a compact timestamp such as `-20251030065648` still is.
const DOTTED_VERSION = '[vV]?\\d+(?:\\.\\d+)+(?:[A-Za-z][A-Za-z0-9]*)?(?:[-_](?![3-6]\\d{12}|2[2-7]\\d{14})[A-Za-z0-9.]+|\\+[A-Za-z][A-Za-z0-9.]*)*';
const VERSION_NAME = '[A-Za-z][\\w-]*';
// A parenthesised build counts only as a short digit run (`4.12.0 (4120)`): a longer run can be a card or a phone,
// and a parenthesised IPv4 stays masked.
const VERSION_BUILD = '(?:\\s*\\(\\s*\\d{1,9}\\s*\\))?';
const IPV4_SHAPE = `(?:${octet}\\.){3}${octet}(?!\\w|\\.\\d)`;
// `Android 14` or `iOS 17.5.1`: the number is short, and an IPv4-shaped one is left to the IPv4 rule.
const SPACED_NAME_VERSION = `${VERSION_NAME} (?!${IPV4_SHAPE})(?:${DOTTED_VERSION}|\\d{1,9}(?!\\d))`;
const LIST_ITEM_SOURCE = `["']?(?:${VERSION_NAME}/)?${DOTTED_VERSION}${VERSION_BUILD}["']?`;
// The leading token of a version value: a version, `Name/x.y.z` (`Chrome/120.0.0.0`) or `Name N`, optionally quoted,
// with an optional build. Text after it gets every rule, except the items of a comma list of versions.
export const VERSION_TOKEN = new RegExp(
  `\\s*["']?(?:${VERSION_NAME}/${DOTTED_VERSION}|${SPACED_NAME_VERSION}|${DOTTED_VERSION})${VERSION_BUILD}["']?`, 'y',
);
// A comma-list item: a version or `Name/x.y.z`. An item shaped like an IPv4 address gets the IPv4 rule.
export const VERSION_LIST_ITEM = new RegExp(LIST_ITEM_SOURCE, 'y');
export const VERSION_LIST_SEPARATOR = /\s*,\s*/y;
export const VERSION_LIST_OPEN = /\s*\[\s*/y;
export const IPV4_SHAPED_ITEM = new RegExp(`^["']?${IPV4_SHAPE}`);
// A leading token that is a bare version (no name before it), optionally quoted.
export const BARE_VERSION_START = /^\s*["']?[vV]?\d/;
// YAML block header: `|` or `>`, then an optional indentation digit and chomping sign in either order.
const BLOCK_HEADER = '[|>](?:[1-9][+-]?|[+-][1-9]?)?';
export const BLOCK_INDICATOR = new RegExp(`^${BLOCK_HEADER}$`);
// A `user:` line, optionally a list item, optionally opening a block scalar; group 1 is its indent.
export const USER_HEADER = new RegExp(`^(\\s*(?:-\\s+)?)user\\s*:\\s*(?:${BLOCK_HEADER})?\\s*$`);

// Crashlytics event ids are 19-digit decimals and evidence (citations, sampled-event matching), but about 4% pass the
// Luhn check. The card rule skips the id after an `eventId` key, inline or as the body of a block scalar. The digits
// are the last 19 characters of an inline match.
export const EVENT_ID_INLINE = /(?<![\w.-])eventId["']?\s*[:=]\s*["']?\d{19}(?!\d)/g;
export const EVENT_ID_BLOCK_HEADER = new RegExp(`^\\s*(?:-\\s+)*eventId\\s*:\\s*${BLOCK_HEADER}\\s*$`);
// The id of an event resource name (`.../events/<hex>_<id>`): exactly 19 digits after a hex session part. The digits
// are the last 19 characters of a match; the hex part is bounded so matching stays linear.
export const EVENT_ID_RESOURCE = /\/events\/[0-9A-Fa-f]{1,64}_\d{19}(?!\d)/g;
export const EVENT_ID_BODY = /^\s*["']?(\d{19})["']?\s*$/;
export const EVENT_ID_DIGITS = 19;

// Contiguous 16-digit runs starting with `2` are cards only in the Mastercard 2221-2720 range.
function hasCardPrefix(match) {
  if (!/^2\d{15}$/.test(match)) return true;
  return inRange(Number(match.slice(0, 4)), 2221, 2720);
}

// Retina asset names such as `icon@2x.png` have the shape of an email address.
const SCALED_ASSET = /@[1-9]x\.(?:png|jpe?g|pdf)$/i;

// A camel-case class name after `Basic` (`AuthInterceptor`, `AuthInterceptor2`) is evidence. It is kept only
// when it also decodes without `:`; RFC 7617 credentials always contain one, so a credential never qualifies.
const CLASS_NAME = /^(?:[A-Z][a-z]+){2,}\d?$/;

function isCredentialShaped(match) {
  const token = match.replace(/^Basic\s+/, '');
  return !CLASS_NAME.test(token) || Buffer.from(token, 'base64').toString('latin1').includes(':');
}

export const VALUE_RULES = [
  { name: 'jwt', re: /\beyJ[\w-]+\.eyJ[\w-]+\.[\w-]*/g },
  { name: 'bearer', re: /\bBearer\s+(?=[A-Za-z0-9._~+/=-]*\d)[A-Za-z0-9._~+/-]{8,}=*/g },
  // A lowercase letter followed later by an uppercase letter, digit, `+` or `/`. The classes in the
  // lookahead are disjoint, so it cannot backtrack quadratically on a long single-class run.
  { name: 'basic', re: /\bBasic\s+(?=[A-Z0-9+/]*[a-z]+[A-Z0-9+/])[A-Za-z0-9+/]{8,}={0,2}/g, accept: isCredentialShaped },
  { name: 'google-api-key', re: /\bAIza[0-9A-Za-z_-]{35}(?![\w-])/g },
  { name: 'aws-access-key', re: /\bAKIA[0-9A-Z]{16}\b/g },
  {
    name: 'email',
    re: /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g,
    accept: (m) => !SCALED_ASSET.test(m),
  },
  {
    // Grouped 4-4-4-4 or 4-6-5, or contiguous: 13-19 digits starting 3-6, or 16 digits starting 2221-2720
    // (Mastercard 2-series; a wider `2` prefix would take compact `20…` timestamps). Luhn-checked. A contiguous card
    // may also follow `_`, or `-` after a letter or digit (`4.12.0_4111…`, `x-4111…`); a `-` after anything else is a
    // sign. Grouped forms keep the narrow boundary: started inside a longer digit sequence, a rejected match would
    // consume the start of the card after it.
    name: 'card-number',
    re: /(?:(?<![\w.:/+-])(?:\d{4} \d{4} \d{4} \d{4}|\d{4}-\d{4}-\d{4}-\d{4}|\d{4} \d{6} \d{5}|\d{4}-\d{6}-\d{5})|(?:(?<![A-Za-z0-9.:/+-])|(?<=[A-Za-z0-9]-))(?:[3-6]\d{12,18}|2\d{15}))(?![\w:/]|[.-]\d)/g,
    accept: (m) => passesLuhn(m) && hasCardPrefix(m),
    skipInVersionKeys: true,
    skipInEventIds: true,
  },
  {
    name: 'ipv6',
    re: new RegExp(
      `(?<![\\w:])(?:(?:${hextet}:){7}${hextet}|(?=[0-9a-f:]{0,38}\\d)(?:${hextet}(?::${hextet}){0,6})?::(?:${hextet}(?::${hextet}){0,6})?)(?![\\w:])`,
      'gi',
    ),
  },
  {
    name: 'ipv4',
    re: new RegExp(`(?<![\\w.-])(?:${octet}\\.){3}${octet}(?!\\w|\\.\\d)`, 'g'),
    skipInVersionKeys: true,
  },
  {
    name: 'phone-international',
    re: /(?:(?<![\w.:/])|(?<=\btel:))\+\d[\d\s().-]{5,22}\d(?![\w:/]|\.\d)/g,
    accept: (m) => inRange(countDigits(m), 7, 15),
    skipInVersionKeys: true,
  },
  {
    name: 'phone-grouped',
    re: /(?<![\w.:/+-])\(?\d{2,5}\)?(?:[ .-]\d{2,8}){1,4}(?![\w:/]|\.\d)/g,
    accept: (m) => inRange(countDigits(m), 10, 15) && !/^\d{4}-\d{2}-\d{2}/.test(m),
    skipInVersionKeys: true,
  },
];

// Token sequences; a key is sensitive when its tokens END with one of them.
const SENSITIVE_NAMES = [
  'email', 'e_mail', 'email_address',
  'phone', 'phone_number', 'msisdn',
  'client_secret',
  'auth_token', 'authorization', 'auth_header', 'access_token', 'refresh_token', 'id_token', 'api_key',
  'ssn', 'iban', 'card_number', 'cvv',
  'home_address', 'ip_address', 'street_address',
  'shipping_address', 'billing_address', 'delivery_address', 'postal_address', 'mailing_address',
  'first_name', 'last_name', 'full_name', 'user_name', 'username', 'surname',
  'user_id', 'cookie',
  'birth_date', 'dob',
].map((name) => name.split('_'));

// Sensitive wherever they appear in the key.
const ANYWHERE_NAMES = ['password', 'passwd', 'secret', 'private_key'].map((name) => name.split('_'));

// Sensitive only as the whole key, and only when the value is not a memory address.
const WHOLE_KEY_NAMES = ['address'];
const MEMORY_ADDRESS = /^['"]?(?:0x[0-9a-f]+|\d+)['"]?$/i;

export const IDENTIFIER_KEYS = ['installationUuid', 'sessionId', 'crashlyticsSessionId', 'firebaseInstallationId'];

export function tokenizeKey(key) {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .toLowerCase()
    .split(/[_.\-\s]+/)
    .filter(Boolean);
}

function containsRun(tokens, run) {
  for (let i = 0; i + run.length <= tokens.length; i++) {
    if (run.every((t, j) => tokens[i + j] === t)) return true;
  }
  return false;
}

function endsWithRun(tokens, run) {
  const offset = tokens.length - run.length;
  return offset >= 0 && run.every((t, j) => tokens[offset + j] === t);
}

export function isSensitiveKey(key) {
  if (typeof key !== 'string') return false;
  const tokens = tokenizeKey(key);
  if (tokens.at(-1) === 'token') return true;
  if (ANYWHERE_NAMES.some((run) => containsRun(tokens, run))) return true;
  return SENSITIVE_NAMES.some((run) => endsWithRun(tokens, run));
}

export const SENSITIVE_KEY = isSensitiveKey;

const IDENTIFIER_TOKENS = IDENTIFIER_KEYS.map((k) => tokenizeKey(k).join('_'));

export function isIdentifierKey(key) {
  if (typeof key !== 'string') return false;
  return IDENTIFIER_TOKENS.includes(tokenizeKey(key).join('_'));
}

function isWholeKeySensitive(key, value) {
  if (typeof key !== 'string' || !WHOLE_KEY_NAMES.includes(tokenizeKey(key).join('_'))) return false;
  return !MEMORY_ADDRESS.test(String(value).trim());
}

/** True when the value under this key must be masked: a sensitive or identifier key, or a whole-key match. */
export function isRedactablePair(key, value) {
  return isSensitiveKey(key) || isIdentifierKey(key) || isWholeKeySensitive(key, value);
}
