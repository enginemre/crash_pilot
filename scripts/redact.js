#!/usr/bin/env node
import { readFileSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { redactText, redactValue } from './lib/redact-core.js';

const PREFIX = 'crashpilot-redact:';

function tryParseJson(raw) {
  try {
    return { ok: true, value: JSON.parse(raw) };
  } catch {
    return { ok: false };
  }
}

export function redactInput(raw) {
  const parsed = tryParseJson(raw);
  if (!parsed.ok) {
    const { text, count } = redactText(raw);
    return { output: text, count };
  }
  const { value, count } = redactValue(parsed.value);
  return { output: `${JSON.stringify(value, null, 2)}\n`, count };
}

function readSource(path) {
  return readFileSync(path ?? 0, 'utf8');
}

function main(args) {
  const path = args[0];
  let raw;
  try {
    raw = readSource(path);
  } catch (error) {
    // The code alone: the message repeats the path.
    process.stderr.write(`${PREFIX} cannot read ${path ?? 'stdin'}: ${error.code ?? error.name}\n`);
    return 1;
  }
  const { output, count } = redactInput(raw);
  process.stdout.write(output);
  process.stderr.write(`${PREFIX} ${count} value(s) redacted\n`);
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
