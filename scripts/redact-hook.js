import { readFileSync, appendFileSync } from 'node:fs';
import { redactValue } from './lib/redact-core.js';

const PREFIX = 'crashpilot-redact-hook:';
const MAX_SHAPE_DEPTH = 6;
const HOOK_EVENT = 'PostToolUse';

export const WITHHELD =
  '[CrashPilot: Crashlytics output withheld — redaction failed. Re-run; if it persists, report a bug.]';

const STOP_REASON =
  'CrashPilot withheld a Crashlytics tool result it could not redact. Do not use or repeat that result; re-run the request.';

function toHookOutput(updatedToolOutput) {
  return { hookSpecificOutput: { hookEventName: HOOK_EVENT, updatedToolOutput } };
}

/**
 * Last resort when the tool output's shape is unknown, so no same-shape replacement can be built.
 * It combines every PostToolUse control that can keep the original away from the model.
 */
export function unknownShapeOutput() {
  return {
    ...toHookOutput(WITHHELD),
    decision: 'block',
    reason: WITHHELD,
    continue: false,
    stopReason: STOP_REASON,
  };
}

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isContentBlock = (value) => isObject(value) && typeof value.type === 'string';

// No original field survives: `_meta`, `annotations` and the like can carry the same data.
function withholdBlock() {
  return { type: 'text', text: WITHHELD };
}

function withholdBlocks(blocks) {
  return Array.isArray(blocks) && blocks.every(isContentBlock) ? blocks.map(() => withholdBlock()) : undefined;
}

function withholdCallToolResult(result) {
  const content = withholdBlocks(result.content);
  if (!content) return undefined;
  return typeof result.isError === 'boolean' ? { content, isError: result.isError } : { content };
}

/**
 * The WITHHELD replacement in the tool output's own shape: a string, an array of content blocks,
 * or `{ content: [...] }`. Returns undefined for any other shape. Never recurses, never throws on JSON input.
 */
export function withholdToolResponse(toolResponse) {
  if (typeof toolResponse === 'string') return WITHHELD;
  if (Array.isArray(toolResponse)) return withholdBlocks(toolResponse);
  if (isObject(toolResponse)) return withholdCallToolResult(toolResponse);
  return undefined;
}

function withheldOutput(toolResponse) {
  const value = withholdToolResponse(toolResponse);
  return value === undefined ? unknownShapeOutput() : toHookOutput(value);
}

export function buildHookOutput(hookInput, redact = redactValue) {
  const { value, count } = redact(hookInput.tool_response);
  return count > 0 ? toHookOutput(value) : null;
}

export function describeShape(value, depth = 0) {
  if (value === null) return 'null';
  if (typeof value === 'string') return `string(${value.length})`;
  if (typeof value !== 'object') return typeof value;
  if (depth >= MAX_SHAPE_DEPTH) return '…';
  if (Array.isArray(value)) {
    const first = value.length > 0 ? describeShape(value[0], depth + 1) : null;
    return { [`array(${value.length})`]: first };
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, describeShape(item, depth + 1)]),
  );
}

function errorName(error) {
  return error instanceof Error ? error.name : typeof error;
}

// The error message is never logged: it may quote the tool output.
export function run(input, deps = { redact: redactValue }) {
  if (!isObject(input) || input.tool_response === undefined) return unknownShapeOutput();
  try {
    return buildHookOutput(input, deps.redact);
  } catch (error) {
    process.stderr.write(`${PREFIX} redaction failed (${errorName(error)}); output withheld\n`);
    return withheldOutput(input.tool_response);
  }
}

function readStdin() {
  return readFileSync(0, 'utf8');
}

function parseInput(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    process.stderr.write(`${PREFIX} stdin is not JSON; output withheld\n`);
    return undefined;
  }
}

function writeShapeLog(path, input) {
  try {
    const entry = { tool_name: input.tool_name, shape: describeShape(input.tool_response) };
    appendFileSync(path, `${JSON.stringify(entry)}\n`);
  } catch (error) {
    process.stderr.write(`${PREFIX} cannot write shape log: ${error.message}\n`);
  }
}

function serialise(output) {
  return output ? JSON.stringify(output) : '';
}

function computeOutput(input, redact) {
  try {
    return serialise(run(input, { redact }));
  } catch (error) {
    process.stderr.write(`${PREFIX} ${errorName(error)}; output withheld\n`);
    return serialise(isObject(input) ? withheldOutput(input.tool_response) : unknownShapeOutput());
  }
}

/**
 * Fail closed: the matcher limits this hook to Crashlytics calls, so withholding is always safe.
 * The output is built in full before a single write, so a failure can never emit two JSON documents.
 */
export function main({ readInput = readStdin, write = (text) => process.stdout.write(text), redact = redactValue } = {}) {
  let raw;
  try {
    raw = readInput();
  } catch (error) {
    process.stderr.write(`${PREFIX} cannot read stdin (${errorName(error)}); output withheld\n`);
    write(serialise(unknownShapeOutput()));
    return;
  }
  const input = parseInput(raw);
  const text = input === undefined ? serialise(unknownShapeOutput()) : computeOutput(input, redact);
  if (text) write(text);
  if (isObject(input) && process.env.CRASHPILOT_HOOK_SHAPE_LOG) {
    writeShapeLog(process.env.CRASHPILOT_HOOK_SHAPE_LOG, input);
  }
}
