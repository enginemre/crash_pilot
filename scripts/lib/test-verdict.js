import { readdirSync, realpathSync, statSync } from 'node:fs';
import { join, posix, sep } from 'node:path';
import { readCapped } from './read-capped.js';
import { MalformedXmlError, parseJunit } from './junit-xml.js';

export const MAX_XML_BYTES = 16 * 1024 * 1024;
const MESSAGE_CAP = 300;
const EXPECT_CAP = 200;
const MODULE_DIR = /^[A-Za-z0-9_.-]+(\/[A-Za-z0-9_.-]+)*$/;
const TEST_TASK = /^test[A-Za-z0-9]*$/;
const JAVA_IDENTIFIER = '[A-Za-z_$][A-Za-z0-9_$]*';
const TEST_CLASS = new RegExp(`^${JAVA_IDENTIFIER}(\\.${JAVA_IDENTIFIER})*$`);
const MAX_ARG_CHARS = 300;
const FAILING = new Set(['failed', 'error']);

/** The request is invalid; nothing was read. */
export class UsageError extends Error {
  constructor(message) {
    super(message);
    this.name = 'UsageError';
  }
}

/** The request is valid, but the marker or a result file cannot be used. */
export class ReadError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ReadError';
  }
}

// `..` leaves the root, and `.` names no module: fix only passes a module directory that holds `src/main/`.
const isDotSegment = (segment) => segment === '.' || segment === '..';

function refuse(condition, message) {
  if (condition) throw new UsageError(message);
}

function isRelativeInside(path) {
  const unsafe = path === '' || path.length > MAX_ARG_CHARS || /[\0\\]/.test(path) || path.startsWith('/') || /^[A-Za-z]:/.test(path);
  return !unsafe && !path.split('/').includes('..');
}

/** Throws UsageError unless every field is safe to put in a path or a regular expression. */
export function validateRequest({ moduleDir, testTask, testClass, after, expect }) {
  refuse(typeof moduleDir !== 'string' || moduleDir.length > MAX_ARG_CHARS || !MODULE_DIR.test(moduleDir) || moduleDir.split('/').some(isDotSegment), 'moduleDir must be a relative module path such as app or feature/cart');
  refuse(typeof testTask !== 'string' || !TEST_TASK.test(testTask), 'testTask must look like testDebugUnitTest');
  refuse(typeof testClass !== 'string' || testClass.length > MAX_ARG_CHARS || !TEST_CLASS.test(testClass), 'testClass must be a dotted Java class name');
  refuse(typeof after !== 'string' || !isRelativeInside(after), '--after must be a relative path inside the root');
  refuse(expect != null && (typeof expect !== 'string' || expect === '' || expect.length > EXPECT_CAP), `--expect must be 1 to ${EXPECT_CAP} characters`);
}

function readMarkerMtime({ root, after }) {
  try {
    const marker = realpathSync(join(root, after));
    const rootReal = realpathSync(root);
    if (!marker.startsWith(rootReal + sep)) throw new ReadError('--after file is outside the root');
    return statSync(marker).mtimeMs;
  } catch (error) {
    if (error instanceof ReadError) throw error;
    throw new ReadError('--after file not found or unreadable');
  }
}

function isRegularFile(root, relPath) {
  try {
    return statSync(join(root, relPath)).isFile();
  } catch {
    return false;
  }
}

/** Result files of the class and its nested classes, in report order: the class first, then `$` classes by name. */
function findResultFiles({ root, moduleDir, testTask, testClass }) {
  const directory = posix.join(moduleDir, 'build', 'test-results', testTask);
  let names;
  try {
    names = readdirSync(join(root, directory));
  } catch {
    return [];
  }
  const own = `TEST-${testClass}.xml`;
  const nestedPrefix = `TEST-${testClass}$`;
  const nested = names.filter((name) => name.startsWith(nestedPrefix) && name.endsWith('.xml')).sort();
  return [own, ...nested].filter((name) => names.includes(name)).map((name) => posix.join(directory, name)).filter((path) => isRegularFile(root, path));
}

function statResult(root, relPath) {
  try {
    return statSync(join(root, relPath));
  } catch {
    throw new ReadError('result file unreadable');
  }
}

function readResultCases(root, relPath) {
  if (statResult(root, relPath).size > MAX_XML_BYTES) throw new ReadError('result file too large');
  const xml = readCapped(root, relPath, MAX_XML_BYTES);
  if (xml === null) throw new ReadError('result file unreadable');
  try {
    return parseJunit(xml);
  } catch (error) {
    if (error instanceof MalformedXmlError) throw new ReadError(`result file is not valid JUnit XML: ${error.message}`);
    throw error;
  }
}

function capMessage(message) {
  if (message === null || message.length <= MESSAGE_CAP) return message;
  const cut = message.slice(0, MESSAGE_CAP);
  // A cut between the two halves of a surrogate pair would leave an invalid character.
  return /[\ud800-\udbff]$/.test(cut) ? cut.slice(0, -1) : cut;
}

function simpleName(type) {
  return type.slice(Math.max(type.lastIndexOf('.'), type.lastIndexOf('$')) + 1);
}

function matchesExpect(failure, expect) {
  const { type, message, body } = failure;
  return type === expect || (type !== null && simpleName(type) === expect) || (message ?? '').includes(expect) || body.includes(expect);
}

function toPublicCase({ name, outcome, type, message }) {
  return { name, outcome, type, message: capMessage(message) };
}

function countOutcome(cases, outcome) {
  return cases.filter((testCase) => testCase.outcome === outcome).length;
}

function decideStatus(cases) {
  if (cases.some((testCase) => FAILING.has(testCase.outcome))) return 'red';
  return cases.some((testCase) => testCase.outcome === 'passed') ? 'green' : 'no-tests';
}

function buildVerdict(status, files, cases, expect) {
  const failures = cases.filter((testCase) => FAILING.has(testCase.outcome));
  return {
    status,
    files,
    tests: cases.length,
    failures: countOutcome(cases, 'failed'),
    errors: countOutcome(cases, 'error'),
    skipped: countOutcome(cases, 'skipped'),
    cases: cases.map(toPublicCase),
    expectMatched: expect == null ? null : failures.some((failure) => matchesExpect(failure, expect)),
  };
}

/**
 * Decides red or green for one test class from Gradle's JUnit XML under
 * `<root>/<moduleDir>/build/test-results/<testTask>/`. A result file counts only when its mtime is newer than the
 * `after` marker, so an old XML left by an up-to-date task is `stale`, never red. Throws UsageError or ReadError.
 */
export function readVerdict(request) {
  validateRequest(request);
  const { root, expect } = request;
  const markerMtime = readMarkerMtime(request);
  const files = findResultFiles(request);
  if (files.length === 0) return buildVerdict('not-run', files, [], expect);
  if (files.some((file) => statResult(root, file).mtimeMs <= markerMtime)) return buildVerdict('stale', files, [], expect);
  const cases = files.flatMap((file) => readResultCases(root, file));
  return buildVerdict(decideStatus(cases), files, cases, expect);
}
