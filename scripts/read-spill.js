#!/usr/bin/env node
// The one sanctioned way to read a raw Crashlytics spill file (see spill-guard.js): redacted, windowed by line.
import { lstatSync, realpathSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readCapped } from './lib/read-capped.js';
import { hookBudgetMs, redactInWorker, redactWithinBudget } from './lib/redact-budget.js';

const PREFIX = 'crashpilot-read-spill:';
const USAGE = `${PREFIX} usage: read-spill.js '<spill-file>' [--offset=N] [--limit=N]`;
const REFUSED = `${PREFIX} not a Crashlytics spill file: expected a regular file named mcp-*crashlytics_*.txt or .json inside a tool-results directory`;
const UNREADABLE = `${PREFIX} cannot read the file`;
export const WITHHELD =
  '[CrashPilot: Crashlytics output withheld — redaction failed. Re-run; if it persists, report a bug.]';

export const MAX_READ_BYTES = 16 * 1024 * 1024;
export const DEFAULT_LIMIT = 300;
export const MAX_LIMIT = 1000;
const SPILL_NAME = /^mcp-[^/]*crashlytics_[^/]*\.(txt|json)$/;
const OPTION = /^--(offset|limit)=(\d+)$/;

class UsageError extends Error {}

/** Parses `<spill-file> [--offset=N] [--limit=N]`; a limit above the maximum is clamped. */
export function parseArgs(args) {
  const [file, ...options] = args;
  if (!file || file.startsWith('--')) throw new UsageError();
  const window = { offset: 1, limit: DEFAULT_LIMIT };
  for (const option of options) {
    const match = OPTION.exec(option);
    if (!match) throw new UsageError();
    window[match[1]] = Number(match[2]);
  }
  if (window.offset < 1 || window.limit < 1) throw new UsageError();
  return { file, offset: window.offset, limit: Math.min(window.limit, MAX_LIMIT) };
}

function lstatOrNull(path) {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
}

/** The file's stats when it is a real (not symlinked) Crashlytics spill file under `tool-results/`, else null. */
export function statSpillFile(file) {
  const path = resolve(file);
  const stats = lstatOrNull(path);
  if (!stats?.isFile()) return null;
  if (basename(dirname(path)) !== 'tool-results' || !SPILL_NAME.test(basename(path))) return null;
  return stats;
}

function parseJsonContainer(text) {
  const trimmed = text.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return undefined;
  try {
    return JSON.parse(trimmed);
  } catch {
    return undefined;
  }
}

const isTextBlock = (block) => block !== null && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string';

// A spill of an MCP result is a content array; its text is YAML, so line paging works on the text, not on one JSON line.
function joinTextBlocks(value) {
  const blocks = Array.isArray(value) ? value : value?.content;
  if (!Array.isArray(blocks) || blocks.length === 0 || !blocks.every(isTextBlock)) return null;
  return blocks.map((block) => block.text).join('\n');
}

const renderJson = (value) => joinTextBlocks(value) ?? JSON.stringify(value, null, 2);

/** Redacts the whole text, JSON-aware like the hook and under its time budget. Rejects on any failure. */
export async function redactSpillText(text, { redact = redactInWorker, budgetMs = hookBudgetMs() } = {}) {
  const parsed = parseJsonContainer(text);
  const input = parsed ?? text;
  const { value, count } = await redactWithinBudget(input, { redact, budgetMs });
  if (parsed === undefined) return count === 0 ? text : value;
  // The same view whether or not anything was masked, so a window does not change shape with the data.
  if (count === 0) return joinTextBlocks(parsed) ?? text;
  return renderJson(value);
}

function splitLines(text) {
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

export const MAX_WINDOW_CHARS = 60_000;

// Stops before the row that would pass the cap; the first row is always shown, cut to the cap, so paging advances.
function takeRows(lines, offset, last) {
  const rows = [];
  let size = 0;
  for (let number = offset; number <= last; number++) {
    const row = `${number}\t${lines[number - 1]}\n`;
    if (rows.length === 0 && row.length > MAX_WINDOW_CHARS) {
      return { rows: [`${row.slice(0, MAX_WINDOW_CHARS - 1)}\n`], last: number, truncated: true };
    }
    if (size + row.length > MAX_WINDOW_CHARS) return { rows, last: number - 1, truncated: true };
    rows.push(row);
    size += row.length;
  }
  return { rows, last, truncated: false };
}

/** `<lineNo>\t<line>` for the window, then the footer. */
export function formatWindow(text, { offset, limit }) {
  const lines = splitLines(text);
  if (offset > lines.length) return `-- no lines at offset ${offset} of ${lines.length} --\n`;
  const { rows, last, truncated } = takeRows(lines, offset, Math.min(lines.length, offset + limit - 1));
  const note = truncated ? ` (window truncated at ${MAX_WINDOW_CHARS} chars)` : '';
  return `${rows.join('')}-- lines ${offset}-${last} of ${lines.length}${note} --\n`;
}

function fail(message, code) {
  process.stderr.write(`${message}\n`);
  return code;
}

async function main(args) {
  let request;
  try {
    request = parseArgs(args);
  } catch {
    return fail(USAGE, 2);
  }
  const stats = statSpillFile(request.file);
  if (!stats) return fail(REFUSED, 2);
  const path = resolve(request.file);
  const text = readCapped(dirname(path), basename(path), MAX_READ_BYTES);
  if (text === null) return fail(UNREADABLE, 2);
  let redacted;
  try {
    redacted = await redactSpillText(text);
  } catch {
    process.stdout.write(`${WITHHELD}\n`);
    return 1;
  }
  const truncated = stats.size > MAX_READ_BYTES ? '-- input truncated at 16 MiB --\n' : '';
  process.stdout.write(formatWindow(redacted, request) + truncated);
  return 0;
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
  process.exitCode = await main(process.argv.slice(2));
}
