// Parser for the OpenStep property-list format of `project.pbxproj`.
// Strings and comments are tokenized as whole units, so braces inside them never affect nesting.

/** Per-dictionary metadata: the 1-based line of each key and the comment written right after it. */
export const PBX_META = Symbol('pbxMeta');

const TOKEN = /(\s+)|\/\*([\s\S]*?)\*\/|\/\/[^\n]*|"((?:[^"\\]|\\[\s\S])*)"|([{}()=;,])|([^\s{}()=;,"]+)/y;
const ESCAPES = { n: '\n', t: '\t' };

export function unescapePbxString(text) {
  return text.replace(/\\([\s\S])/g, (_, char) => ESCAPES[char] ?? char);
}

function countNewlines(text) {
  let count = 0;
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) count += 1;
  return count;
}

function toToken(match, line) {
  if (match[2] !== undefined) return { type: 'comment', text: match[2].trim(), line };
  if (match[3] !== undefined) return { type: 'string', value: unescapePbxString(match[3]), line };
  if (match[4] !== undefined) return { type: match[4], line };
  if (match[5] !== undefined) return { type: 'string', value: match[5], line };
  return null;
}

function tokenize(text) {
  const tokens = [];
  let line = 1;
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < text.length) {
    const match = TOKEN.exec(text);
    if (!match) throw new SyntaxError(`unexpected character on line ${line}`);
    const token = toToken(match, line);
    if (token) tokens.push(token);
    line += countNewlines(match[0]);
  }
  return tokens;
}

class Parser {
  constructor(tokens) {
    this.tokens = tokens;
    this.pos = 0;
  }

  peek() {
    while (this.tokens[this.pos]?.type === 'comment') this.pos += 1;
    return this.tokens[this.pos];
  }

  next() {
    const token = this.peek();
    if (!token) throw new SyntaxError('unexpected end of file');
    this.pos += 1;
    return token;
  }

  expect(type) {
    const token = this.next();
    if (token.type !== type) throw new SyntaxError(`expected '${type}' on line ${token.line}`);
    return token;
  }

  value() {
    const token = this.next();
    if (token.type === 'string') return token.value;
    if (token.type === '{') return this.dict();
    if (token.type === '(') return this.array();
    throw new SyntaxError(`unexpected '${token.type}' on line ${token.line}`);
  }

  keyComment() {
    const token = this.tokens[this.pos];
    return token?.type === 'comment' ? token.text : null;
  }

  dict() {
    const dict = Object.create(null);
    const meta = { lines: Object.create(null), comments: Object.create(null) };
    dict[PBX_META] = meta;
    while (this.peek()?.type !== '}') {
      const key = this.expect('string');
      meta.comments[key.value] = this.keyComment();
      this.expect('=');
      dict[key.value] = this.value();
      meta.lines[key.value] = key.line;
      this.expect(';');
    }
    this.next();
    return dict;
  }

  array() {
    const items = [];
    while (this.peek()?.type !== ')') {
      items.push(this.value());
      if (this.peek()?.type !== ')') this.expect(',');
    }
    this.next();
    return items;
  }
}

/** Parses a whole `project.pbxproj` into plain objects, arrays and strings; null when the syntax is not understood. */
export function parsePbxproj(text) {
  try {
    const parser = new Parser(tokenize(text));
    const root = parser.value();
    return parser.peek() === undefined ? root : null;
  } catch {
    return null;
  }
}
