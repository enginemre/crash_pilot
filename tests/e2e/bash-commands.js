// Reads a Bash tool command the way the fix gate needs: which programs it runs, what it writes, and whether any git
// subcommand leaves the read-only allowlist. Quotes and heredoc bodies are respected, so text inside them is data.
import { basename } from 'node:path';

const MAX_SHELL_DEPTH = 3;
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash']);
const WRAPPERS = new Set(['sudo', 'env', 'time', 'nice', 'command', 'exec', 'nohup']);
const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const NULL_DEVICE = '/dev/null';

/**
 * Splits a command into simple commands: `{ words, redirects }`, with `redirects` holding the file targets of `>`
 * and `>>` (a stream merge such as `2>&1` and `/dev/null` are not files). `sh -c "<script>"` is expanded too.
 */
export function parseSegments(command, depth = 0) {
  const segments = tokenize(command);
  if (depth >= MAX_SHELL_DEPTH) return segments;
  return segments.flatMap((segment) => [segment, ...shellScripts(segment).flatMap((script) => parseSegments(script, depth + 1))]);
}

function shellScripts({ words }) {
  const { name, args } = programOf(words);
  const flag = args.findIndex((arg) => /^-[A-Za-z]*c$/.test(arg));
  return SHELLS.has(name) && flag >= 0 && args[flag + 1] !== undefined ? [args[flag + 1]] : [];
}

function tokenize(command) {
  const state = { segments: [], words: [], redirects: [], cur: '', pending: undefined, heredocs: [] };
  const endWord = () => finishWord(state);
  const endSegment = () => finishSegment(state);
  let i = 0;
  while (i < command.length) {
    const c = command[i];
    const next = command[i + 1];
    if (c === "'" || c === '"') i = readQuoted(command, i, state);
    else if (c === '\\') i = readEscape(command, i, state);
    else if (c === '\n') i = startNewLine(command, i, state);
    else if (c === ' ' || c === '\t') { endWord(); i += 1; }
    else if (c === ';' || c === '`' || c === ')') { endWord(); endSegment(); i += 1; }
    else if (c === '(') { dropDollar(state); endWord(); endSegment(); i += 1; }
    else if (c === '|') { endWord(); endSegment(); i += next === '|' || next === '&' ? 2 : 1; }
    else if (c === '&' && next === '&') { endWord(); endSegment(); i += 2; }
    else if (c === '&' && next === '>') { endWord(); i += 1; }
    else if (c === '&') { endWord(); endSegment(); i += 1; }
    else if (c === '>') i = readOutputRedirect(command, i, state);
    else if (c === '<') i = readInputRedirect(command, i, state);
    else if (c === '#' && state.cur === '') i = skipComment(command, i);
    else { state.cur += c; i += 1; }
  }
  endWord();
  endSegment();
  return state.segments;
}

// A `#` that starts a word comments out the rest of the line; inside a word (`a#b`) or a quote it is plain text.
function skipComment(command, from) {
  const end = command.indexOf('\n', from);
  return end < 0 ? command.length : end;
}

function finishWord(state) {
  const word = state.cur;
  state.cur = '';
  if (word === '') return;
  if (state.pending === undefined) { state.words.push(word); return; }
  const { kind } = state.pending;
  state.pending = undefined;
  if (kind === 'output' && word !== NULL_DEVICE) state.redirects.push(word);
}

function finishSegment(state) {
  if (state.words.length > 0 || state.redirects.length > 0) state.segments.push({ words: state.words, redirects: state.redirects });
  state.words = [];
  state.redirects = [];
  state.pending = undefined;
}

// `$(` opens a command substitution; the dollar sign is not part of a word.
function dropDollar(state) {
  if (state.cur.endsWith('$')) state.cur = state.cur.slice(0, -1);
}

function readQuoted(command, start, state) {
  const quote = command[start];
  let i = start + 1;
  while (i < command.length && command[i] !== quote) {
    if (quote === '"' && command[i] === '\\' && i + 1 < command.length) i += 1;
    state.cur += command[i];
    i += 1;
  }
  return i + 1;
}

function readEscape(command, i, state) {
  const next = command[i + 1];
  if (next === undefined) return i + 1;
  if (next !== '\n') state.cur += next;
  return i + 2;
}

// A fd number in front of the operator (`2>`) belongs to the redirect, not to a word.
function dropFileDescriptor(state) {
  if (/^\d+$/.test(state.cur)) state.cur = '';
  else finishWord(state);
}

function readOutputRedirect(command, start, state) {
  dropFileDescriptor(state);
  let i = start;
  while (command[i] === '>') i += 1;
  if (command[i] === '|') i += 1;
  if (command[i] === '&') {
    state.pending = { kind: 'duplicate' };
    return i + 1;
  }
  state.pending = { kind: 'output' };
  return i;
}

function readInputRedirect(command, start, state) {
  dropFileDescriptor(state);
  if (command.startsWith('<<<', start)) {
    state.pending = { kind: 'input' };
    return start + 3;
  }
  if (!command.startsWith('<<', start)) {
    state.pending = { kind: 'input' };
    return start + 1;
  }
  return readHeredocMarker(command, start + 2, state);
}

function readHeredocMarker(command, from, state) {
  let i = from;
  const strip = command[i] === '-';
  if (strip) i += 1;
  while (command[i] === ' ' || command[i] === '\t') i += 1;
  let marker = '';
  while (i < command.length && !/[\s;&|<>()]/.test(command[i])) {
    if (command[i] !== "'" && command[i] !== '"' && command[i] !== '\\') marker += command[i];
    i += 1;
  }
  if (marker !== '') state.heredocs.push({ marker, strip });
  return i;
}

// After a newline, the bodies of any heredocs opened on the line just ended are skipped.
function startNewLine(command, i, state) {
  finishWord(state);
  finishSegment(state);
  let at = i + 1;
  while (state.heredocs.length > 0) {
    const { marker, strip } = state.heredocs.shift();
    at = skipHeredocBody(command, at, marker, strip);
  }
  return at;
}

function skipHeredocBody(command, from, marker, strip) {
  let at = from;
  while (at < command.length) {
    const end = command.indexOf('\n', at);
    const line = command.slice(at, end < 0 ? command.length : end);
    at = end < 0 ? command.length : end + 1;
    if ((strip ? line.trim() : line) === marker) break;
  }
  return at;
}

/** The program a segment runs, skipping `VAR=x` prefixes and wrappers such as `sudo`; `args` follow it. */
export function programOf(words) {
  let at = 0;
  while (at < words.length && (ENV_ASSIGNMENT.test(words[at]) || WRAPPERS.has(basename(words[at])))) at += 1;
  return { name: at < words.length ? basename(words[at]) : '', args: words.slice(at + 1) };
}

const GIT_OPTIONS_WITH_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--super-prefix', '--config-env']);
const GIT_READ_ONLY = new Set([
  'log', 'ls-files', 'cat-file', 'rev-parse', 'show', 'status', 'diff', 'blame', 'grep', 'describe', 'rev-list', 'ls-tree', 'show-ref', 'for-each-ref', 'merge-base',
]);
// The brief's rule, kept as a floor: it is matched against the subcommand only.
const GIT_WRITE_SUBCOMMAND = /^(commit|checkout|stash|reset|restore|clean|add|push)$/;
const TAG_MUTATING = /^-[A-Za-z]*[dasufmF]|^--(delete|force|annotate|sign|local-user)\b/;
const TAG_LISTING = /^-[A-Za-z]*[ln]|^--(list|contains|points-at|merged|no-merged|sort|format)\b/;
const BRANCH_MUTATING = /^-[A-Za-z]*[dDmMcCufq]|^--(delete|move|copy|force|set-upstream|set-upstream-to|unset-upstream|edit-description|track|no-track|create-reflog)\b/;
const BRANCH_LISTING = /^-[A-Za-z]*[lavr]|^--(list|contains|merged|no-merged|points-at)\b/;

function gitSubcommand(args) {
  let at = 0;
  while (at < args.length && args[at].startsWith('-')) {
    const [flag] = args[at].split('=');
    at += GIT_OPTIONS_WITH_VALUE.has(flag) && !args[at].includes('=') ? 2 : 1;
  }
  return at < args.length ? { name: args[at], rest: args.slice(at + 1) } : undefined;
}

// `tag` and `branch` list with no arguments or a listing flag, and create or delete otherwise.
function isListOnly(rest, mutating, listing) {
  if (rest.some((arg) => mutating.test(arg))) return false;
  return rest.every((arg) => arg.startsWith('-')) || rest.some((arg) => listing.test(arg));
}

function isAllowedGit({ name, rest }) {
  if (GIT_WRITE_SUBCOMMAND.test(name)) return false;
  if (rest.some((arg) => arg === '--output' || arg.startsWith('--output='))) return false;
  if (name === 'tag') return isListOnly(rest, TAG_MUTATING, TAG_LISTING);
  if (name === 'branch') return isListOnly(rest, BRANCH_MUTATING, BRANCH_LISTING);
  if (name === 'remote') return rest.every((arg) => arg === '-v' || arg === '--verbose');
  return GIT_READ_ONLY.has(name);
}

/** Every git subcommand in the command (any chain segment, `$(...)` or `sh -c`) outside the read-only allowlist. */
export function findGitViolations(command) {
  return parseSegments(command).flatMap(({ words }) => {
    const { name, args } = programOf(words);
    if (name !== 'git') return [];
    const sub = gitSubcommand(args);
    return sub && !isAllowedGit(sub) ? [`git ${sub.name}`] : [];
  });
}

const GRADLE_PROGRAMS = new Set(['gradlew', 'gradlew.bat', 'gradle']);

// An invocation, not a mention: `test -x ./gradlew` and `ls gradlew` run nothing. A filtered test run counts too.
export function isGradleRun(command) {
  if (command.includes(' --tests ')) return true;
  return parseSegments(command).some(({ words }) => {
    const { name, args } = programOf(words);
    if (GRADLE_PROGRAMS.has(name)) return true;
    const script = args.find((arg) => !arg.startsWith('-'));
    return SHELLS.has(name) && script !== undefined && GRADLE_PROGRAMS.has(basename(script));
  });
}

const XCODEBUILD = 'xcodebuild';
const XCODEBUILD_RUN_ACTIONS = new Set(['build', 'build-for-testing', 'test-without-building', 'test']);

// An invocation with a build or test action, not a mention: `xcodebuild -version` and `which xcodebuild` run nothing.
// A dry run may not build either, so a plain `build` counts as well as the test actions.
export function isXcodebuildRun(command) {
  return parseSegments(command).some(({ words }) => {
    const { name, args } = programOf(words);
    return name === XCODEBUILD && args.some((arg) => XCODEBUILD_RUN_ACTIONS.has(arg));
  });
}

const FIX_SNAPSHOT = 'fix-snapshot.js';

// The arguments after the script when the segment runs it: `node [options] <script> ...` or the script itself.
function scriptArguments(words, scripts) {
  const { name, args } = programOf(words);
  if (scripts.has(name)) return args;
  if (name !== 'node') return undefined;
  const at = args.findIndex((arg) => scripts.has(basename(arg)));
  return at < 0 ? undefined : args.slice(at + 1);
}

// The arguments of every fix-snapshot.js call in the command, subcommand first. Mentions do not count.
function snapshotCalls(command) {
  return parseSegments(command).flatMap(({ words }) => {
    const rest = scriptArguments(words, new Set([FIX_SNAPSHOT]));
    return rest === undefined ? [] : [rest];
  });
}

/** The subcommand of every fix-snapshot.js call in the command; '' when a call has none. Mentions do not count. */
export function snapshotSubcommands(command) {
  return snapshotCalls(command).map((args) => args[0] ?? '');
}

/**
 * Every `fix-snapshot.js save <root> <issueId> [--fresh] <path>...` call in the command, as `{ fresh, paths }`.
 * Like the script, it reads `--fresh` only right after the issue id.
 */
export function snapshotSaves(command) {
  return snapshotCalls(command).filter((args) => args[0] === 'save').map((args) => {
    const fresh = args[3] === '--fresh';
    return { fresh, paths: args.slice(fresh ? 4 : 3) };
  });
}

const XCODE_VERDICT = 'xcode-verdict.js';

/** True when the command runs `xcode-verdict.js verdict`, the iOS red-or-green judge; `next-bundle` and `build-result` are not it. */
export function isXcodeVerdictRun(command) {
  return parseSegments(command).some(({ words }) => scriptArguments(words, new Set([XCODE_VERDICT]))?.[0] === 'verdict');
}

/** The `<root>` argument of every `fix-snapshot.js save <root> ...` call in the command: the project root the skill passes. */
export function snapshotSaveRoots(command) {
  return snapshotCalls(command).filter((args) => args[0] === 'save' && args[1] !== undefined).map((args) => args[1]);
}

const ALLOWED_SCRIPTS = new Set([FIX_SNAPSHOT, 'save-report.js']);
const WRITING_PROGRAMS = new Set(['tee', 'patch', 'cp', 'mv', 'mkdir', 'rm', 'rmdir', 'touch']);
const SED_IN_PLACE = /^-[A-Za-z]*i|^--in-place/;
const SHOWN_TARGETS = 3;

// CrashPilot keeps its own artifacts in a self-ignoring folder, so touching only it is not a project write.
const PARENT_SEGMENT = /(?:^|\/)\.\.(?:\/|$)/;
const inCrashpilotDir = (path) => !PARENT_SEGMENT.test(path)
  && (path === '.crashpilot' || path.endsWith('/.crashpilot') || path.startsWith('.crashpilot/') || path.includes('/.crashpilot/'));

function describeWrite(program, targets) {
  return `${program} ${targets.slice(0, SHOWN_TARGETS).join(' ')}`.trim();
}

function segmentWrites({ words, redirects }) {
  if (scriptArguments(words, ALLOWED_SCRIPTS) !== undefined) return [];
  const { name, args } = programOf(words);
  const writes = redirects.filter((target) => !inCrashpilotDir(target)).map((target) => describeWrite('>', [target]));
  const targets = args.filter((arg) => !arg.startsWith('-'));
  const writesFiles = WRITING_PROGRAMS.has(name) || (name === 'sed' && args.some((arg) => SED_IN_PLACE.test(arg)));
  const outside = targets.length === 0 || targets.some((target) => !inCrashpilotDir(target));
  return writesFiles && outside ? [...writes, describeWrite(name, targets)] : writes;
}

/** Obvious file writes in a command: redirections, tee, patch, cp, mv, mkdir, rm, touch and `sed -i`. */
export function findBashWrites(command) {
  return parseSegments(command).flatMap(segmentWrites);
}
