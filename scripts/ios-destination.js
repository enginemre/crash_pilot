import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { pickSimulator } from './lib/ios-destination.js';

const PREFIX = 'crashpilot-ios-destination:';
const USAGE = 'usage: ios-destination.js (no arguments)';
const SIMCTL_TIMEOUT_MS = 30_000;

function listSimulators() {
  return execFileSync('xcrun', ['simctl', 'list', 'devices', 'available', '--json'], {
    encoding: 'utf8',
    timeout: SIMCTL_TIMEOUT_MS,
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
}

function fail(stderr, message, exitCode) {
  stderr.write(`${PREFIX} ${message}\n`);
  return exitCode;
}

/** Prints `id=<UDID>` of the simulator to test on; the runner and streams are injectable for tests. */
export function main(args, { stdout = process.stdout, stderr = process.stderr, run = listSimulators } = {}) {
  if (args.length > 0) return fail(stderr, USAGE, 2);
  let listing;
  try {
    listing = JSON.parse(run());
  } catch {
    // The error text can carry host paths, so only a fixed line leaves this script.
    return fail(stderr, 'could not list simulators with xcrun simctl', 2);
  }
  const picked = pickSimulator(listing);
  if (picked === null) return fail(stderr, 'no available iPhone simulator', 1);
  stdout.write(`id=${picked.udid}\n`);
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
