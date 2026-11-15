// Rule data and key predicates only. The walkers live in redact-core.js.
// Value rules contain no capture groups: the core relies on replace() callback
// arguments being (match, offset, string).

const octet = '(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)';
const hextet = '[0-9a-f]{1,4}';
const countDigits = (s) => s.replace(/\D/g, '').length;
const inRange = (n, min, max) => n >= min && n <= max;

export const VALUE_RULES = [
  { name: 'jwt', re: /\beyJ[\w-]+\.eyJ[\w-]+\.[\w-]*/g },
  { name: 'bearer', re: /\bBearer\s+(?=[A-Za-z0-9._~+/=-]*\d)[A-Za-z0-9._~+/-]{8,}=*/g },
  { name: 'basic', re: /\bBasic\s+(?=[A-Za-z0-9+/]*[a-z][A-Za-z0-9+/]*[A-Z0-9+/])[A-Za-z0-9+/]{8,}={0,2}/g },
  { name: 'google-api-key', re: /\bAIza[0-9A-Za-z_-]{35}(?![\w-])/g },
  { name: 'aws-access-key', re: /\bAKIA[0-9A-Z]{16}\b/g },
  { name: 'email', re: /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g },
  {
    name: 'ipv6',
    re: new RegExp(
      `(?<![\\w:])(?:(?:${hextet}:){7}${hextet}|(?=[0-9a-f:]*\\d)(?:${hextet}(?::${hextet}){0,6})?::(?:${hextet}(?::${hextet}){0,6})?)(?![\\w:])`,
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
  'first_name', 'last_name', 'full_name', 'user_name', 'username',
  'birth_date', 'dob',
].map((name) => name.split('_'));

// Sensitive wherever they appear in the key.
const ANYWHERE_NAMES = ['password', 'passwd', 'secret', 'private_key'].map((name) => name.split('_'));

export const IDENTIFIER_KEYS = ['installationUuid', 'sessionId', 'firebaseInstallationId'];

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
