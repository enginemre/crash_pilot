import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Claude Code saves an oversize tool result raw under `<session>/tool-results/`; a hook cannot change that file.
// The saved names are `mcp-<server>-crashlytics_<tool>-<digits>-<rand>.txt`. Matching is linear: every string gets one
// normalised copy (lower case, no quotes or backslashes, so `tool-"results"` and `crash''lytics` cannot hide a stem),
// is split once into tokens, and each token is checked with indexOf and one-pass regexes.
const GUARDED_TOOLS = new Set(['Read', 'Grep', 'Glob', 'NotebookRead', 'Edit', 'Write', 'Bash']);
// Write and Edit carry file content; only the path says what they touch.
const PATH_ONLY_TOOLS = new Set(['Edit', 'Write']);
const QUOTES_AND_BACKSLASHES = /["'\\]/g;
const TOKEN_SEPARATORS = /[\s;|&<>()=`]+/;
const DIR_STEM = 'tool-result';
const SPILL_DIR_SLASH = 'tool-results/';
const NAME_STEM = 'crashlytic';
const SPILL_MARKER = 'crashlytics_';
const GLOB_CHARS = /[*?[\]{}]/;
// A spill file is `.txt` or `.json`, so a file-search glob that ends in one concrete source or build file name cannot
// match one. Only Glob `pattern` and Grep `glob` get this: in Bash the shell can strip the suffix after the guard
// has judged the token (`${f%/a.kt}`, `$(dirname …)`, `${IFS}`), and `,` `$` `{` `}` can split or expand a glob.
const CONCRETE_SOURCE_NAME = /^[^*?[\]{}]+\.(?:kt|java|kts|gradle|xml|toml)$/;
const SPLITTING_CHARS = /[,${}]/;
const DOT_COMPONENT = /^\.{1,2}$/;
// The double-quoted root excludes `$`, a backtick and a backslash (they expand inside double quotes) unless it is the
// literal plugin-root variable that the shell expands. Options are checked separately: each at most once, any order.
const READER_CALL = /^node "(\$\{CLAUDE_PLUGIN_ROOT\}|[^"\n$`\\]*)\/scripts\/read-spill\.js" '[^'\n]+'((?: --(?:offset|limit)=\d+){0,2})$/;
const LITERAL_ROOT = '${CLAUDE_PLUGIN_ROOT}';
// The save call is a heredoc: only the header line is a command, the body is data. The single-quoted delimiter keeps the
// shell from expanding the body.
const SAVE_DELIMITER = 'CRASHPILOT_REPORT_EOF';
const SAVE_HEADER = /^node "(\$\{CLAUDE_PLUGIN_ROOT\}|[^"\n$`\\]*)\/scripts\/save-report\.js" '[^'\n]+' '[^'\n]+' <<'CRASHPILOT_REPORT_EOF'$/;

const pluginRoot = () => fileURLToPath(new URL('../..', import.meta.url)).replace(/\/$/, '');

export function denyReason() {
  return `CrashPilot: this file holds unredacted Crashlytics output. Do not open it. Read it only with: node "${pluginRoot()}/scripts/read-spill.js" '<spill-file>' [--offset=N] [--limit=N]`;
}

// Iterative, and pushes one value at a time: a spread of a huge array would overflow the call stack.
function collectStrings(root) {
  const strings = [];
  const pending = [root];
  while (pending.length > 0) {
    const value = pending.pop();
    if (typeof value === 'string') {
      strings.push(value);
    } else if (value !== null && typeof value === 'object') {
      for (const child of Object.values(value)) pending.push(child);
    }
  }
  return strings;
}

const normalise = (text) => text.toLowerCase().replace(QUOTES_AND_BACKSLASHES, '');

// Grep's `pattern` is a content regex, not a path: `crashlytics.*log` searches code and opens no file.
// Glob's `pattern` and Grep's `glob` are file-search globs, the only strings that may use the source-file exemption.
const SPECIAL_FIELDS = { Grep: { content: 'pattern', fileGlob: 'glob' }, Glob: { fileGlob: 'pattern' } };

const stringField = (toolInput, name) => (name !== undefined && typeof toolInput?.[name] === 'string' ? toolInput[name] : null);

// Returns { paths, contentPatterns, fileGlobs }: contentPatterns skip the Crashlytics-wildcard rule, fileGlobs may
// use its source-file exemption, and paths get every rule in full.
function inspectedStrings(toolName, toolInput) {
  if (PATH_ONLY_TOOLS.has(toolName)) {
    const paths = [toolInput?.file_path].filter((value) => typeof value === 'string').map(normalise);
    return { paths, contentPatterns: [], fileGlobs: [] };
  }
  const fields = SPECIAL_FIELDS[toolName] ?? {};
  const content = stringField(toolInput, fields.content);
  const fileGlob = stringField(toolInput, fields.fileGlob);
  const rest = { ...toolInput };
  if (content !== null) delete rest[fields.content];
  if (fileGlob !== null) delete rest[fields.fileGlob];
  const normalisedOrNone = (value) => (value === null ? [] : [normalise(value)]);
  return { paths: collectStrings(rest).map(normalise), contentPatterns: normalisedOrNone(content), fileGlobs: normalisedOrNone(fileGlob) };
}

function realPathOrNull(path) {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

// A copy of the script elsewhere (written with Write) would not be bound by the script's own checks.
function isOwnScript(root, scriptName) {
  if (root === LITERAL_ROOT) return true;
  const own = realPathOrNull(`${pluginRoot()}/scripts/${scriptName}`);
  return own !== null && realPathOrNull(`${root}/scripts/${scriptName}`) === own;
}

function hasUniqueOptions(optionText) {
  const names = optionText.trim().split(' ').filter(Boolean).map((option) => option.slice(0, option.indexOf('=')));
  return new Set(names).size === names.length;
}

function isSanctionedReaderCall(command) {
  const match = READER_CALL.exec(command);
  return match !== null && hasUniqueOptions(match[2]) && isOwnScript(match[1], 'read-spill.js');
}

// The first delimiter line must end the command (one trailing newline allowed): any later line would run as a command.
function endsAtFirstDelimiter(afterHeader) {
  const lines = afterHeader.split('\n');
  const delimiterAt = lines.indexOf(SAVE_DELIMITER);
  if (delimiterAt < 0) return false;
  const tail = lines.slice(delimiterAt + 1);
  return tail.length === 0 || (tail.length === 1 && tail[0] === '');
}

// Returns the header line of a sanctioned save call, or null when the command is anything else.
function sanctionedSaveHeader(command) {
  const headerEnd = command.indexOf('\n');
  if (headerEnd < 0) return null;
  const header = command.slice(0, headerEnd);
  const match = SAVE_HEADER.exec(header);
  if (match === null || !isOwnScript(match[1], 'save-report.js')) return null;
  return endsAtFirstDelimiter(command.slice(headerEnd + 1)) ? header : null;
}

// The body is data (save-report redacts it again), so only the header goes through the rules.
function isSanctionedSaveCall(command) {
  const header = sanctionedSaveHeader(command);
  return header !== null && !opensSpill({ paths: [normalise(header)], contentPatterns: [], fileGlobs: [] });
}

const isSanctionedCall = (command) => isSanctionedReaderCall(command) || isSanctionedSaveCall(command);

// Rule a: a spill path.
function isSpillPath(token) {
  const at = token.indexOf(SPILL_DIR_SLASH);
  return at >= 0 && token.indexOf(SPILL_MARKER, at + SPILL_DIR_SLASH.length) >= 0;
}

// The only token with the directory stem that is allowed: `<prefix>/tool-results/<one plain component>`.
function isConcreteSingleFile(token) {
  const at = token.indexOf(SPILL_DIR_SLASH);
  if (at < 0 || token.indexOf(SPILL_DIR_SLASH, at + 1) >= 0) return false;
  const before = token.slice(0, at);
  const name = token.slice(at + SPILL_DIR_SLASH.length);
  if (before.includes(DIR_STEM) || GLOB_CHARS.test(before)) return false;
  if (name === '' || name.includes('/') || DOT_COMPONENT.test(name)) return false;
  return !GLOB_CHARS.test(name) && !name.includes(NAME_STEM);
}

// Rule c: any other use of the directory stem.
const isDirectoryProbe = (token) => token.includes(DIR_STEM) && !isConcreteSingleFile(token);

const lastComponent = (token) => token.slice(token.lastIndexOf('/') + 1);

// Rule d: the Crashlytics stem next to a wildcard.
const isCrashlyticsWildcard = (token) => token.includes(NAME_STEM) && GLOB_CHARS.test(token);

// Rule d for a file-search glob: exempt when it ends in one concrete source file name and cannot split or expand.
function isRiskyFileGlobToken(token) {
  if (!isCrashlyticsWildcard(token)) return false;
  return SPLITTING_CHARS.test(token) || !CONCRETE_SOURCE_NAME.test(lastComponent(token));
}

// Rule b: `grep -r x ~/.claude/projects --include=*crashlytics_*` splits the names over several strings. It keys on
// the spill marker, not the stem, so a project or session path such as `-Users-x-crashlytics-demo` does not trip it.
function mentionsDirAndMarker(strings) {
  return strings.some((text) => text.includes(DIR_STEM)) && strings.some((text) => text.includes(SPILL_MARKER));
}

const anyToken = (strings, isRisky) => strings.some((text) => text.split(TOKEN_SEPARATORS).some(isRisky));

const opensByPath = (token) => isSpillPath(token) || isDirectoryProbe(token);

function opensSpill({ paths, contentPatterns, fileGlobs }) {
  if (mentionsDirAndMarker([...paths, ...contentPatterns, ...fileGlobs])) return true;
  if (anyToken(paths, (token) => opensByPath(token) || isCrashlyticsWildcard(token))) return true;
  if (anyToken(fileGlobs, (token) => opensByPath(token) || isRiskyFileGlobToken(token))) return true;
  return anyToken(contentPatterns, opensByPath);
}

/**
 * Decides whether a tool call may touch a raw Crashlytics spill file or the directory that holds it.
 * Never throws for a parsed hook input; the CLI treats any other input by the raw-text rule.
 */
export function decideSpillAccess(hookInput) {
  const { tool_name: toolName, tool_input: toolInput } = hookInput;
  if (!GUARDED_TOOLS.has(toolName)) return { deny: false };
  if (toolName === 'Bash' && typeof toolInput?.command === 'string' && isSanctionedCall(toolInput.command)) {
    return { deny: false };
  }
  return opensSpill(inspectedStrings(toolName, toolInput)) ? { deny: true, reason: denyReason() } : { deny: false };
}
