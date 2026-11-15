#!/usr/bin/env node
import { readFileSync, appendFileSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { redactValue } from './lib/redact-core.js';

const PREFIX = 'crashpilot-redact-hook:';
const MAX_SHAPE_DEPTH = 6;
const HOOK_EVENT = 'PostToolUse';

export const WITHHELD =
  '[CrashPilot: Crashlytics output withheld — redaction failed. Re-run; if it persists, report a bug.]';

function toHookOutput(updatedToolOutput) {
  return { hookSpecificOutput: { hookEventName: HOOK_EVENT, updatedToolOutput } };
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

export function run(input, deps = { redact: redactValue }) {
  if (input?.tool_response === undefined) return null;
  try {
    return buildHookOutput(input, deps.redact);
  } catch {
    return toHookOutput(WITHHELD);
  }
}

function readStdin() {
  return readFileSync(0, 'utf8');
}

function parseInput(raw) {
  try {
    return JSON.parse(raw);
  } catch {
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

function processInput(raw) {
  const input = parseInput(raw);
  if (input === undefined || input === null) {
    process.stderr.write(`${PREFIX} stdin is not JSON; no change\n`);
    return;
  }
  const result = run(input);
  if (result) process.stdout.write(JSON.stringify(result));
  if (process.env.CRASHPILOT_HOOK_SHAPE_LOG) {
    writeShapeLog(process.env.CRASHPILOT_HOOK_SHAPE_LOG, input);
  }
}

// Fail closed: the matcher limits this hook to Crashlytics calls, so withholding is always safe.
export function main(readInput = readStdin) {
  try {
    processInput(readInput());
  } catch (error) {
    process.stderr.write(`${PREFIX} ${error.message}; output withheld\n`);
    process.stdout.write(JSON.stringify(toHookOutput(WITHHELD)));
  }
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
}

if (isMainModule()) {
  main();
  process.exitCode = 0;
}
