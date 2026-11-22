import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Claude Code saves an oversize tool result raw under `<session>/tool-results/`; a hook cannot change that file.
// Case-sensitive on purpose: the saved names are `mcp-<server>-crashlytics_<tool>-<digits>-<rand>.txt`.
// No leading slash is required, so a relative path from inside the session directory matches too.
const SPILL_PATH = /tool-results\/[^\s"']*crashlytics_/;
const GUARDED_TOOLS = new Set(['Read', 'Grep', 'Glob', 'NotebookRead', 'Edit', 'Write', 'Bash']);
// The double-quoted part excludes `$`, a backtick and a backslash: they expand inside double quotes.
const READER_CALL = /^node "([^"\n$`\\]*\/scripts\/read-spill\.js)" '[^'\n]+'( --offset=\d+)?( --limit=\d+)?$/;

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

function realPathOrNull(path) {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

// A copy of the script elsewhere (written with Write) would not be bound by the reader's checks.
function isOwnReader(path) {
  const own = realPathOrNull(`${pluginRoot()}/scripts/read-spill.js`);
  return own !== null && realPathOrNull(path) === own;
}

function isSanctionedReaderCall(command) {
  const match = READER_CALL.exec(command);
  return match !== null && isOwnReader(match[1]);
}

const mentionsSpill = (text) => text.includes('tool-results') && text.includes('crashlytics_');

function opensSpill(toolName, toolInput) {
  const strings = collectStrings(toolInput);
  if (strings.some((text) => SPILL_PATH.test(text))) return true;
  // `cd tool-results && cat *crashlytics_*` names no full path.
  return toolName === 'Bash' && strings.some(mentionsSpill);
}

/**
 * Decides whether a tool call may touch a raw Crashlytics spill file.
 * Never throws for a parsed hook input; the CLI treats any other input by the raw-text rule.
 */
export function decideSpillAccess(hookInput) {
  const { tool_name: toolName, tool_input: toolInput } = hookInput;
  if (!GUARDED_TOOLS.has(toolName)) return { deny: false };
  if (toolName === 'Bash' && typeof toolInput?.command === 'string' && isSanctionedReaderCall(toolInput.command)) {
    return { deny: false };
  }
  return opensSpill(toolName, toolInput) ? { deny: true, reason: denyReason() } : { deny: false };
}
