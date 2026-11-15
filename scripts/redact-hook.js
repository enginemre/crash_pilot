import { appendFileSync } from 'node:fs';
import {
  BudgetExceededError, hookBudgetMs, hookDeadlineMs, redactInWorker, redactWithinBudget,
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

// Real Crashlytics output is one block; withholding block by block would multiply a flood of tiny blocks.
const MAX_WITHHELD_BLOCKS = 1000;

function withholdBlocks(blocks) {
  if (!Array.isArray(blocks) || blocks.length > MAX_WITHHELD_BLOCKS || !blocks.every(isContentBlock)) return undefined;
  return blocks.map(() => withholdBlock());
}

function withholdCallToolResult(result) {
  const content = withholdBlocks(result.content);
  if (!content) return undefined;
  return typeof result.isError === 'boolean' ? { content, isError: result.isError } : { content };
}

/**
 * The WITHHELD replacement in the tool output's own shape: a string, an array of content blocks,
 * or `{ content: [...] }`. Returns undefined for any other shape and for more than 1000 blocks.
 * Never recurses, never throws on JSON input.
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

const defaultDeps = () => ({ redact: redactInWorker, budgetMs: hookBudgetMs() });

export async function buildHookOutput(hookInput, { redact, budgetMs, signal }) {
  const { value, count } = await redactWithinBudget(hookInput.tool_response, { redact, budgetMs, signal });
  return count > 0 ? toHookOutput(value) : null;
}

// Object keys can be data (an email used as a key), so only plain identifiers without PII are logged.
const PLAIN_KEY = /^[A-Za-z_][\w.-]{0,63}$/;
const HIDDEN_KEY = '<key>';

function shapeKey(key) {
  return PLAIN_KEY.test(key) && redactText(key).count === 0 ? key : HIDDEN_KEY;
}

// The shape log runs after the single write, outside the deadline, so its cost is bounded by size, not input.
const MAX_SHAPE_KEYS = 50;
const MAX_SHAPE_NODES = 500;

function describeObject(value, depth, budget) {
  const keys = Object.keys(value);
  const shown = keys.slice(0, MAX_SHAPE_KEYS).map((key) => [shapeKey(key), describeNode(value[key], depth + 1, budget)]);
  if (keys.length > MAX_SHAPE_KEYS) shown.push(['…', `${keys.length - MAX_SHAPE_KEYS} more keys`]);
  return Object.fromEntries(shown);
}

function describeNode(value, depth, budget) {
  if (value === null) return 'null';
  if (typeof value === 'string') return `string(${value.length})`;
  if (typeof value !== 'object') return typeof value;
  if (depth >= MAX_SHAPE_DEPTH || budget.nodes <= 0) return '…';
  budget.nodes--;
  if (Array.isArray(value)) {
    const first = value.length > 0 ? describeNode(value[0], depth + 1, budget) : null;
    return { [`array(${value.length})`]: first };
  }
  return describeObject(value, depth, budget);
}

/** Types and string lengths only: nesting is cut at depth 6, objects at 50 keys and the whole shape at 500 containers. */
export function describeShape(value) {
  return describeNode(value, 0, { nodes: MAX_SHAPE_NODES });
}

function errorName(error) {
  return error instanceof Error ? error.name : typeof error;
}

// Only our own budget message is logged in full; any other error message may quote the tool output.
function describeFailure(error) {
  return error instanceof BudgetExceededError ? error.message : `redaction failed (${errorName(error)})`;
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
    // The constant unknown-shape output: rebuilding a value from the input could fail the same way again.
    process.stderr.write(`${PREFIX} ${errorName(error)}; output withheld\n`);
    return serialise(unknownShapeOutput());
  }
}

function describeReadFailure(error) {
  return error instanceof InputTooLargeError ? error.message : `cannot read stdin (${errorName(error)})`;
}

// JSON.parse and the copy into the worker are synchronous and the deadline cannot interrupt them; at the
// 16 MiB cap they took up to 1.7 s (Node 26). A read that leaves less than this share of the deadline is not parsed.
const SYNC_RESERVE_SHARE = 0.12;

async function readAndRedact(readInput, deps, session) {
  let raw;
  try {
    raw = await readInput({ signal: deps.signal });
  } catch (error) {
    process.stderr.write(`${PREFIX} ${describeReadFailure(error)}; output withheld\n`);
    return serialise(unknownShapeOutput());
  }
  const reserveMs = deps.deadline.ms * (deps.syncReserveShare ?? SYNC_RESERVE_SHARE);
  if (reserveMs > 0 && deps.deadline.remainingMs() < reserveMs) {
    process.stderr.write(`${PREFIX} stdin ended too close to the deadline; output withheld\n`);
    return serialise(unknownShapeOutput());
  }
  const input = parseInput(raw);
  if (input === undefined) return serialise(unknownShapeOutput());
  session.input = input;
  return computeOutput(input, deps);
}

const DEADLINE_PASSED = Symbol('deadline passed');

function armDeadline(deadlineMs, controller) {
  const endsAt = performance.now() + deadlineMs;
  let timer;
  const passed = new Promise((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(DEADLINE_PASSED);
    }, deadlineMs);
  });
  return { ms: deadlineMs, passed, disarm: () => clearTimeout(timer), remainingMs: () => endsAt - performance.now() };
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
    const work = readAndRedact(readInput, { ...deps, signal: controller.signal, deadline }, session);
    text = await Promise.race([work, deadline.passed]);
  } finally {
    deadline.disarm();
  }
  if (text === DEADLINE_PASSED) text = withheldAtDeadline(session, deadlineMs);
  if (text) write(text);
  if (isObject(session.input) && process.env.CRASHPILOT_HOOK_SHAPE_LOG) {
    writeShapeLog(process.env.CRASHPILOT_HOOK_SHAPE_LOG, session.input);
  }
}
