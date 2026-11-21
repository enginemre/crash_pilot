import { readdirSync, realpathSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { walkFiles } from './lib/walk.js';
import { locateFrame } from './lib/locate-frame.js';

const PREFIX = 'crashpilot-locate-frame:';
// Source files in real multi-module repos sit well below walkFiles' default depth of 10.
const MAX_WALK_DEPTH = 32;
const USAGE = "usage: locate-frame.js <root> --symbol <symbol> [--file <file>] [--line <n>]; write --symbol=<symbol> when the symbol starts with '-' (R8 lambdas such as -$$Lambda$Foo$bar$0)";
const OPTIONS = {
  symbol: { type: 'string' },
  file: { type: 'string' },
  line: { type: 'string' },
};

function isDirectory(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function isListable(path) {
  try {
    readdirSync(path);
    return true;
  } catch {
    return false;
  }
}

/** Returns the parsed request, or `{ error }` describing why the arguments are invalid. */
function parseRequest(args) {
  let parsed;
  try {
    parsed = parseArgs({ args, options: OPTIONS, allowPositionals: true });
  } catch (error) {
    return { error: `${error.message}; ${USAGE}` };
  }
  const { symbol, file, line } = parsed.values;
  if (!symbol) return { error: `--symbol is required; ${USAGE}` };
  if (line !== undefined && !/^[1-9]\d*$/.test(line)) return { error: `--line must be a positive integer: ${line}` };
  const root = resolve(parsed.positionals[0] ?? process.cwd());
  return { root, frame: { symbol, file: file ?? null, line: line === undefined ? null : Number(line) } };
}

function fail(stderr, message, exitCode) {
  stderr.write(`${PREFIX} ${message}\n`);
  return exitCode;
}

/** Locates one frame for the CLI; the streams are injectable for tests. */
export function main(args, { stdout = process.stdout, stderr = process.stderr } = {}) {
  const request = parseRequest(args);
  if (request.error) return fail(stderr, request.error, 2);
  const { root, frame } = request;
  if (!isDirectory(root)) return fail(stderr, `root not found or not a directory: ${root}`, 1);
  if (!isListable(root)) return fail(stderr, `root not readable: ${root}`, 1);
  stdout.write(`${JSON.stringify(locateFrame(root, walkFiles(root, { maxDepth: MAX_WALK_DEPTH }), frame), null, 2)}\n`);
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
  process.exitCode = main(process.argv.slice(2));
}
