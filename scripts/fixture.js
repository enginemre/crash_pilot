#!/usr/bin/env node
// Serves the bundled, synthetic Crashlytics payloads for `/crashpilot:rca --fixture <name>`: no Firebase account needed.
// Output goes through the same redaction the hook applies to real Crashlytics results.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { redactText } from './lib/redact-core.js';

const PREFIX = 'crashpilot-fixture:';
const USAGE = `${PREFIX} usage: fixture.js list | fixture.js show <name> <get_issue|list_events>`;
const FIXTURES_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures');
const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const TOOLS = ['get_issue', 'list_events'];

class UsageError extends Error {}
class FixtureError extends Error {}

/** Names of the bundled fixtures, sorted. A fixture is a directory holding every file of TOOLS. */
export function listFixtures(dir = FIXTURES_DIR) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => NAME.test(name) && statSync(join(dir, name)).isDirectory())
    .filter((name) => TOOLS.every((tool) => existsSync(join(dir, name, `${tool}.yaml.txt`))))
    .sort();
}

/** Returns the redacted payload of one tool of one fixture. */
export function showFixture(name, tool, dir = FIXTURES_DIR) {
  if (!NAME.test(name) || !TOOLS.includes(tool)) throw new UsageError();
  if (!listFixtures(dir).includes(name)) throw new FixtureError(`unknown fixture; available: ${listFixtures(dir).join(', ') || 'none'}`);
  return redactText(readFileSync(join(dir, name, `${tool}.yaml.txt`), 'utf8')).text;
}

function main(args) {
  try {
    if (args.length === 1 && args[0] === 'list') {
      process.stdout.write(`${listFixtures().join('\n')}\n`);
      return 0;
    }
    if (args.length === 3 && args[0] === 'show') {
      process.stdout.write(showFixture(args[1], args[2]));
      return 0;
    }
    throw new UsageError();
  } catch (error) {
    if (error instanceof UsageError) {
      process.stderr.write(`${USAGE}\n`);
      return 2;
    }
    if (error instanceof FixtureError) {
      process.stderr.write(`${PREFIX} ${error.message}\n`);
      return 1;
    }
    process.stderr.write(`${PREFIX} cannot read the fixture\n`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main(process.argv.slice(2));
