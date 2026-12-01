import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { CrashpilotError } from './lib/crashpilot-dir.js';
import { UsageError, nextBundlePath, readVerdict } from './lib/xcode-verdict.js';

const PREFIX = 'crashpilot-xcode-verdict:';
const USAGE = [
  'usage: xcode-verdict.js next-bundle <root> --issue=<id>',
  '       xcode-verdict.js verdict <root> --bundle=<relpath> --test-id=<Type/name()> [--expect=swift-trap|objc-exception:<Name>] [--crash-file=<basename> --crash-line=<n>] [--allow-test-stack-exception]',
].join('\n');
const OPTIONS = {
  issue: { type: 'string' },
  bundle: { type: 'string' },
  'test-id': { type: 'string' },
  expect: { type: 'string' },
  'crash-file': { type: 'string' },
  'crash-line': { type: 'string' },
  'allow-test-stack-exception': { type: 'boolean' },
};

function parse(args) {
  try {
    return parseArgs({ args, options: OPTIONS, allowPositionals: true });
  } catch (error) {
    throw new UsageError(`${error.message}; ${USAGE}`);
  }
}

function crashLineOf(text) {
  if (text === undefined) return undefined;
  if (!/^[1-9]\d{0,8}$/.test(text)) throw new UsageError('--crash-line must be a positive integer');
  return Number(text);
}

function run(args, stdout) {
  const { values, positionals } = parse(args);
  const [command, rootArg, ...extra] = positionals;
  if (rootArg === undefined || extra.length > 0) throw new UsageError(`expected a command and a root; ${USAGE}`);
  const root = resolve(rootArg);
  if (command === 'next-bundle') {
    if (values.issue === undefined) throw new UsageError(`--issue is required; ${USAGE}`);
    stdout.write(`${nextBundlePath(root, values.issue)}\n`);
    return;
  }
  if (command !== 'verdict') throw new UsageError(USAGE);
  if (values.bundle === undefined || values['test-id'] === undefined) throw new UsageError(`--bundle and --test-id are required; ${USAGE}`);
  const verdict = readVerdict({
    root,
    bundle: values.bundle,
    testId: values['test-id'],
    expect: values.expect,
    crashFile: values['crash-file'],
    crashLine: crashLineOf(values['crash-line']),
    allowTestStackException: values['allow-test-stack-exception'] === true,
  });
  stdout.write(`${JSON.stringify(verdict, null, 2)}\n`);
}

/** CLI entry; the streams are injectable for tests. Messages are fixed phrases: they never carry paths or tool output. */
export function main(args, { stdout = process.stdout, stderr = process.stderr } = {}) {
  try {
    run(args, stdout);
    return 0;
  } catch (error) {
    if (error instanceof UsageError || error instanceof CrashpilotError) {
      stderr.write(`${PREFIX} ${error.message}\n`);
      return 2;
    }
    stderr.write(`${PREFIX} unexpected error\n`);
    return 1;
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
  process.exitCode = main(process.argv.slice(2));
}
