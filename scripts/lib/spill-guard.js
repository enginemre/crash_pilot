import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Claude Code saves an oversize tool result raw under `<session>/tool-results/`; a hook cannot change that file.
// The saved names are `mcp-<server>-crashlytics_<tool>-<digits>-<rand>.txt`. Matching is case-sensitive and linear:
// every string is split once into shell-ish tokens, and each token is checked with indexOf and one-pass regexes.
const GUARDED_TOOLS = new Set(['Read', 'Grep', 'Glob', 'NotebookRead', 'Edit', 'Write', 'Bash']);
// Write and Edit carry file content; only the path says what they touch.
const PATH_ONLY_TOOLS = new Set(['Edit', 'Write']);
const TOKEN_SEPARATORS = /[\s"'`;|&<>()=]+/;
const SPILL_DIR = 'tool-results';
const SPILL_DIR_SLASH = 'tool-results/';
const SPILL_MARKER = 'crashlytics_';
const GLOB_CHARS = /[*?[{]/;
const DIRECTORY_ONLY = /^[./]*$/;
// The double-quoted root excludes `$`, a backtick and a backslash (they expand inside double quotes) unless it is the
// literal plugin-root variable that the shell expands. Options are checked separately: each at most once, any order.
const READER_CALL = /^node "(\$\{CLAUDE_PLUGIN_ROOT\}|[^"\n$`\\]*)\/scripts\/read-spill\.js" '[^'\n]+'((?: --(?:offset|limit)=\d+){0,2})$/;
const LITERAL_ROOT = '${CLAUDE_PLUGIN_ROOT}';

const pluginRoot = () => fileURLToPath(new URL('../..', import.meta.url)).replace(/\/$/, '');

export function denyReason() {
  return `CrashPilot: this file holds unredacted Crashlytics output. Do not open it. Read it only with: node "${pluginRoot()}/scripts/read-spill.js" '<file>' [--offset=N] [--limit=N]`;
}

function collectStrings(root) {
  const strings = [];
  const pending = [root];
  while (pending.length > 0) {
    const value = pending.pop();
    if (typeof value === 'string') strings.push(value);
    else if (value !== null && typeof value === 'object') pending.push(...Object.values(value));
  }
  return strings;
}

function inspectedStrings(toolName, toolInput) {
  if (!PATH_ONLY_TOOLS.has(toolName)) return collectStrings(toolInput);
  return typeof toolInput?.file_path === 'string' ? [toolInput.file_path] : [];
}

function realPathOrNull(path) {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

// A copy of the script elsewhere (written with Write) would not be bound by the reader's checks.
function isOwnReader(root) {
  if (root === LITERAL_ROOT) return true;
  const own = realPathOrNull(`${pluginRoot()}/scripts/read-spill.js`);
  return own !== null && realPathOrNull(`${root}/scripts/read-spill.js`) === own;
}

function hasUniqueOptions(optionText) {
  const names = optionText.trim().split(' ').filter(Boolean).map((option) => option.slice(0, option.indexOf('=')));
  return new Set(names).size === names.length;
}

function isSanctionedReaderCall(command) {
  const match = READER_CALL.exec(command);
  return match !== null && hasUniqueOptions(match[2]) && isOwnReader(match[1]);
}

// A token that names a spill file, the directory itself, or a wildcard under it.
function namesSpillOrDirectory(token) {
  if (token.endsWith(SPILL_DIR)) return true;
  const at = token.indexOf(SPILL_DIR_SLASH);
  if (at < 0) return false;
  const rest = token.slice(at + SPILL_DIR_SLASH.length);
  return DIRECTORY_ONLY.test(rest) || GLOB_CHARS.test(rest) || rest.includes(SPILL_MARKER);
}

// `grep -r x /s/tool-results --include='*crashlytics_*'` splits the two markers over several strings.
function mentionsBothMarkers(strings) {
  return strings.some((text) => text.includes(SPILL_DIR)) && strings.some((text) => text.includes(SPILL_MARKER));
}

function opensSpill(strings) {
  if (mentionsBothMarkers(strings)) return true;
  return strings.some((text) => text.split(TOKEN_SEPARATORS).some(namesSpillOrDirectory));
}

/**
 * Decides whether a tool call may touch a raw Crashlytics spill file or the directory that holds it.
 * Never throws for a parsed hook input; the CLI treats any other input by the raw-text rule.
 */
export function decideSpillAccess(hookInput) {
  const { tool_name: toolName, tool_input: toolInput } = hookInput;
  if (!GUARDED_TOOLS.has(toolName)) return { deny: false };
  if (toolName === 'Bash' && typeof toolInput?.command === 'string' && isSanctionedReaderCall(toolInput.command)) {
    return { deny: false };
  }
  return opensSpill(inspectedStrings(toolName, toolInput)) ? { deny: true, reason: denyReason() } : { deny: false };
}
