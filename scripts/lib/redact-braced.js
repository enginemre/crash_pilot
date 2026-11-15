// Where a `key: value` value ends on one line. Only inside `{ … }` breadcrumb params does anything but
// the line end close a value. Everything is precomputed in one pass, so a long line stays linear.

// The start of a `key:` / `key=` segment; the key may be quoted, as in inline JSON. It cannot cross `,`
// or a bracket, so checking every comma costs one pass in total.
const PAIR_START = /\s*["']?[A-Za-z_][\w.-]*["']?\s*[:=]/y;
const TOP_LEVEL = -1;

function openScope(state, kind) {
  state.scopes.push({ kind, commas: [], close: -1, untrusted: false, firstTrusted: undefined });
  state.stack.push(state.scopes.length - 1);
  if (kind === '{') state.openBraces++;
}

function closeScope(state, at) {
  const id = state.stack.pop();
  state.scopes[id].close = at;
  if (state.scopes[id].kind === '{') state.openBraces--;
}

// Closes the `[` levels above the nearest `{`. They and that `{` are marked untrusted: the stray `[`
// may hide commas that belong to a value on either level.
function forceCloseBrackets(state, at) {
  const brace = state.stack.findLast((id) => state.scopes[id].kind === '{');
  if (state.scopes[state.stack.at(-1)].kind !== '{') state.scopes[brace].untrusted = true;
  while (state.scopes[state.stack.at(-1)].kind !== '{') {
    state.scopes[state.stack.at(-1)].untrusted = true;
    closeScope(state, at);
  }
}

// `}` closes up to the nearest open `{`, force-closing any `[` above it; `]` closes only a `[` on top.
// Any other closer is text.
function closeBrackets(state, ch, at) {
  if (ch === '}' && state.openBraces > 0) {
    forceCloseBrackets(state, at);
    closeScope(state, at);
  } else if (ch === ']' && state.stack.length > 0 && state.scopes[state.stack.at(-1)].kind === '[') {
    closeScope(state, at);
  }
}

function step(state, line, i) {
  const ch = line[i];
  if (ch === '{' || ch === '[') openScope(state, ch);
  else if (ch === '}' || ch === ']') closeBrackets(state, ch, i);
  else if (ch === ',' && state.stack.length > 0) state.scopes[state.stack.at(-1)].commas.push(i);
}

// Position just after the last non-blank character before each index (the trimmed end).
function trimmedEnds(line) {
  const ends = new Int32Array(line.length + 1);
  for (let i = 1; i <= line.length; i++) ends[i] = /\s/.test(line[i - 1]) ? ends[i - 1] : i;
  return ends;
}

/** One pass over the line: the innermost bracket scope at each position and each scope's commas. */
export function bracedLayout(line) {
  const state = { scopes: [], stack: [], openBraces: 0 };
  const scopeAt = new Int32Array(line.length + 1);
  const braced = new Uint8Array(line.length + 1);
  for (let i = 0; i <= line.length; i++) {
    scopeAt[i] = state.stack.length > 0 ? state.stack.at(-1) : TOP_LEVEL;
    braced[i] = state.openBraces > 0 ? 1 : 0;
    if (i < line.length) step(state, line, i);
  }
  return { line, scopes: state.scopes, scopeAt, braced, trimmedEnd: trimmedEnds(line) };
}

const isPairAfter = (line, comma) => {
  PAIR_START.lastIndex = comma + 1;
  return PAIR_START.test(line);
};

// A level that never closes, or that a `}` closed together with a stray `[`, may hide its value's commas
// in a bracket that is part of the value (`Floor: 3 [x, 12 Baker St }`), so none of its commas is trusted.
const isWellFormed = (scope) => scope.close !== -1 && !scope.untrusted;

// Index of the first comma from which every later segment of the scope is a `key: value` pair.
// A comma before it cannot end a value: the text after it may still belong to that value (`Floor: 3, 12 Baker St`).
function firstTrustedComma(line, scope) {
  if (scope.firstTrusted !== undefined) return scope.firstTrusted;
  let first = scope.commas.length;
  while (isWellFormed(scope) && first > 0 && isPairAfter(line, scope.commas[first - 1])) first--;
  scope.firstTrusted = first;
  return first;
}

function firstCommaFrom(commas, start) {
  let low = 0;
  let high = commas.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (commas[mid] < start) low = mid + 1;
    else high = mid;
  }
  return low;
}

function scopeStop(layout, start) {
  const scope = layout.scopes[layout.scopeAt[start]];
  const index = Math.max(firstCommaFrom(scope.commas, start), firstTrustedComma(layout.line, scope));
  if (index < scope.commas.length) return scope.commas[index];
  return scope.close === -1 ? layout.line.length : scope.close;
}

/**
 * End of the value that starts at `start`. On a plain line it is the line end. Inside `{ … }` it is the first
 * comma of the value's own bracket scope after which every segment up to the scope's close is `key: value`,
 * otherwise the scope's close (or the line end when it never closes). Trailing blanks are excluded.
 */
export function findValueEnd(layout, start) {
  const stop = layout.braced[start] && layout.scopeAt[start] !== TOP_LEVEL ? scopeStop(layout, start) : layout.line.length;
  return Math.max(start, layout.trimmedEnd[stop]);
}
