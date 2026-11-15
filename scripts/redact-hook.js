import { appendFileSync } from 'node:fs';
import {
  BudgetExceededError, InputTooLargeToRedactError, MAX_REDACT_BYTES, hookBudgetMs, hookDeadlineMs, redactInWorker,
  redactWithinBudget,
} from './lib/redact-budget.js';
import { InputTooLargeError, readStdin } from './lib/hook-stdin.js';
import { redactText } from './lib/redact-core.js';

export { hookBudgetMs, redactInWorker };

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

const defaultDeps = () => ({ redact: redactInWorker, budgetMs: hookBudgetMs(), maxRedactBytes: MAX_REDACT_BYTES });

export async function buildHookOutput(hookInput, { redact, budgetMs, signal, inputBytes = 0, maxRedactBytes }) {
  if (inputBytes > maxRedactBytes) throw new InputTooLargeToRedactError(maxRedactBytes);
  const { value, count } = await redactWithinBudget(hookInput.tool_response, { redact, budgetMs, signal });
  return count > 0 ? toHookOutput(value) : null;
}

// Object keys can be data (an email used as a key), so only plain identifiers without PII are logged.
const PLAIN_KEY = /^[A-Za-z_][\w.-]{0,63}$/;
const HIDDEN_KEY = '<key>';

function shapeKey(key) {
  return PLAIN_KEY.test(key) && redactText(key).count === 0 ? key : HIDDEN_KEY;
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
    Object.entries(value).map(([key, item]) => [shapeKey(key), describeShape(item, depth + 1)]),
  );
}

function errorName(error) {
  return error instanceof Error ? error.name : typeof error;
}

// Only our own messages are logged in full; any other error message may quote the tool output.
function describeFailure(error) {
  const ownMessage = error instanceof BudgetExceededError || error instanceof InputTooLargeToRedactError;
  return ownMessage ? error.message : `redaction failed (${errorName(error)})`;
}

export async function run(input, deps = {}) {
  if (!isObject(input) || input.tool_response === undefined) return unknownShapeOutput();
  try {
    return await buildHookOutput(input, { ...defaultDeps(), ...deps });
  } catch (error) {
    process.stderr.write(`${PREFIX} ${describeFailure(error)}; output withheld\n`);
    return withheldOutput(input.tool_response);
  }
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

async function computeOutput(input, deps) {
  try {
    return serialise(await run(input, deps));
  } catch (error) {
    process.stderr.write(`${PREFIX} ${errorName(error)}; output withheld\n`);
    return serialise(isObject(input) ? withheldOutput(input.tool_response) : unknownShapeOutput());
  }
}

function describeReadFailure(error) {
  return error instanceof InputTooLargeError ? error.message : `cannot read stdin (${errorName(error)})`;
}

async function readAndRedact(readInput, deps, session) {
  let raw;
  try {
    raw = await readInput({ signal: deps.signal });
  } catch (error) {
    process.stderr.write(`${PREFIX} ${describeReadFailure(error)}; output withheld\n`);
    return serialise(unknownShapeOutput());
  }
  const input = parseInput(raw);
  if (input === undefined) return serialise(unknownShapeOutput());
  session.input = input;
  return computeOutput(input, { ...deps, inputBytes: Buffer.byteLength(raw) });
}

const DEADLINE_PASSED = Symbol('deadline passed');

function armDeadline(deadlineMs, controller) {
  let timer;
  const passed = new Promise((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(DEADLINE_PASSED);
    }, deadlineMs);
  });
  return { passed, disarm: () => clearTimeout(timer) };
}

// What the deadline leaves behind: the input's own shape when it was parsed, otherwise the unknown shape.
function withheldAtDeadline(session, deadlineMs) {
  process.stderr.write(`${PREFIX} hook exceeded its ${deadlineMs} ms deadline; output withheld\n`);
  return serialise(isObject(session.input) ? withheldOutput(session.input.tool_response) : unknownShapeOutput());
}

/**
 * Fail closed: the matcher limits this hook to Crashlytics calls, so withholding is always safe.
 * One deadline covers the whole hook, stdin read included; when it passes, stdin and the worker are stopped and
 * the output is withheld. The output is built in full before a single write, so a failure can never emit two
 * JSON documents, and a result that arrives after the deadline is dropped.
 */
export async function main({
  readInput = readStdin, write = (text) => process.stdout.write(text), deadlineMs = hookDeadlineMs(), ...deps
} = {}) {
  const controller = new AbortController();
  const deadline = armDeadline(deadlineMs, controller);
  const session = { input: undefined };
  let text;
  try {
    text = await Promise.race([readAndRedact(readInput, { ...deps, signal: controller.signal }, session), deadline.passed]);
  } finally {
    deadline.disarm();
  }
  if (text === DEADLINE_PASSED) text = withheldAtDeadline(session, deadlineMs);
  if (text) write(text);
  if (isObject(session.input) && process.env.CRASHPILOT_HOOK_SHAPE_LOG) {
    writeShapeLog(process.env.CRASHPILOT_HOOK_SHAPE_LOG, session.input);
  }
}
