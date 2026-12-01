// Decides red or green for one XCTest / Swift Testing case from an .xcresult bundle.
// judge() is pure: it takes parsed xcresulttool output. readVerdict() fetches that output through an injectable runner.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { sanitizeIssueId } from './crashpilot-dir.js';
import { MAX_READ_BYTES, readCappedBuffer } from './read-capped.js';

export class UsageError extends Error {}

const TEST_ID = /^[A-Za-z_][A-Za-z0-9_]*(?:\/[A-Za-z_][A-Za-z0-9_]*)*\(\)$/;
const EXPECT = /^(?:swift-trap|objc-exception:[A-Za-z_][A-Za-z0-9_]*)$/;
const BUNDLE_DIR = '.crashpilot/xcresult';
const RUN_BUNDLE = /^run-(\d+)\.xcresult$/;
const SWIFT_TRAP_TYPES = new Set(['EXC_BREAKPOINT', 'EXC_BAD_INSTRUCTION']);
const TOOL_TIMEOUT_MS = 120_000;
const MAX_MESSAGE = 300;
const FATAL_ERROR = /Fatal error: (.*)/;
const UNCAUGHT_EXCEPTION = /uncaught exception '([A-Za-z_][A-Za-z0-9_]*)'/;
const TEST_STACK_EXCEPTION = /\(([A-Za-z_][A-Za-z0-9_]*Exception)\)$/;

const isDict = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const cap = (text) => (text.length > MAX_MESSAGE ? `${text.slice(0, MAX_MESSAGE)}...` : text);

/** Parses `--expect`: `swift-trap` or `objc-exception:<Name>`. */
export function parseExpect(expect) {
  if (expect === undefined) return null;
  if (!EXPECT.test(expect)) throw new UsageError('--expect must be swift-trap or objc-exception:<Name>');
  return expect === 'swift-trap' ? { kind: 'swift-trap' } : { kind: 'objc-exception', name: expect.slice('objc-exception:'.length) };
}

function findNodes(nodes, predicate, found = []) {
  for (const node of Array.isArray(nodes) ? nodes : []) {
    if (!isDict(node)) continue;
    if (predicate(node)) found.push(node);
    findNodes(node.children, predicate, found);
  }
  return found;
}

/** The test case whose identifier equals testId exactly. A missing case never counts: xcodebuild exits 0 on 0 tests. */
export function findTestCase(testsJson, testId) {
  const [node] = findNodes(testsJson?.testNodes, (n) => n.nodeType === 'Test Case' && n.nodeIdentifier === testId);
  if (!node) return null;
  // test://com.apple.xcode/<project>/<test target>/<type>/<case>
  const target = typeof node.nodeIdentifierURL === 'string' ? (/^test:\/\/[^/]+\/[^/]+\/([^/]+)\//.exec(node.nodeIdentifierURL)?.[1] ?? null) : null;
  return { node, target };
}

function failureMessages(node) {
  return findNodes(node.children, (n) => n.nodeType === 'Failure Message')
    .map((n) => (typeof n.name === 'string' ? n.name : ''))
    .filter(Boolean);
}

/** An .ips file is a JSON header line followed by the report JSON. */
export function parseIps(text) {
  if (typeof text !== 'string') return null;
  const newline = text.indexOf('\n');
  for (const candidate of newline < 0 ? [text] : [text.slice(newline + 1), text]) {
    try {
      const parsed = JSON.parse(candidate);
      if (isDict(parsed) && Array.isArray(parsed.threads)) return parsed;
    } catch {
      // try the next shape
    }
  }
  return null;
}

function isTestImage(imageName, testTarget) {
  if (typeof imageName !== 'string') return false;
  return imageName === testTarget || imageName.endsWith('.xctest') || imageName.endsWith('Tests');
}

/** First frame with a source file that is not in the test bundle: the app code the test drove into the crash. */
function firstAppFrame(frames, ips, testTarget) {
  for (const frame of Array.isArray(frames) ? frames : []) {
    if (!isDict(frame) || typeof frame.sourceFile !== 'string' || !Number.isInteger(frame.sourceLine)) continue;
    if (frame.sourceFile.startsWith('@') || frame.sourceFile.includes('<compiler-generated>')) continue;
    const image = ips.usedImages?.[frame.imageIndex]?.name;
    if (isTestImage(image, testTarget)) continue;
    return { file: posix.basename(frame.sourceFile), line: frame.sourceLine, symbol: typeof frame.symbol === 'string' ? frame.symbol : null };
  }
  return null;
}

function describeCrash(ips, testTarget) {
  const faulting = ips.threads?.[ips.faultingThread];
  // An uncaught NSException aborts in libc; the throw site is in lastExceptionBacktrace.
  const frames = Array.isArray(ips.lastExceptionBacktrace) ? ips.lastExceptionBacktrace : faulting?.frames;
  return {
    exceptionType: typeof ips.exception?.type === 'string' ? ips.exception.type : null,
    signal: typeof ips.exception?.signal === 'string' ? ips.exception.signal : null,
    frame: firstAppFrame(frames, ips, testTarget),
  };
}

function matchKind(expect, { crash, diagnostics, crashed, messages, allowTestStack }) {
  if (expect.kind === 'swift-trap') return crashed && crash !== null && SWIFT_TRAP_TYPES.has(crash.exceptionType);
  if (crashed) return crash?.exceptionType === 'EXC_CRASH' && UNCAUGHT_EXCEPTION.exec(diagnostics ?? '')?.[1] === expect.name;
  // Raised on the test's own stack: an ordinary failure with no app frame, so the line cannot be checked.
  return allowTestStack && messages.some((message) => TEST_STACK_EXCEPTION.exec(message)?.[1] === expect.name);
}

function locationOf(crash, request) {
  if (request.crashFile === undefined || request.crashLine === undefined) return null;
  return crash?.frame?.file === request.crashFile && crash.frame.line === request.crashLine;
}

/**
 * Verdict for one test case.
 * input: { testId, tests (xcresulttool `get test-results tests` JSON), buildFailed, ips (parsed), diagnostics (text) }
 * request: { expect, crashFile, crashLine, allowTestStackException }
 */
export function judge(input, request = {}) {
  const { testId, tests, ips = null, diagnostics = null, buildFailed = false } = input;
  const found = findTestCase(tests, testId);
  const base = { testId, result: null, crashed: false, failureMessages: [], crash: null, fatalMessage: null, expectMatched: null, locationMatched: null, lineChecked: true, reproduces: null };
  if (found === null) return { status: buildFailed ? 'build-failed' : 'not-run', ...base };
  const { node, target } = found;
  const result = typeof node.result === 'string' ? node.result : null;
  if (result === 'Passed') return { status: 'green', ...base, result };
  if (result !== 'Failed') return { status: 'no-tests', ...base, result };
  const messages = failureMessages(node);
  const crashed = messages.some((message) => message.startsWith('Crash:'));
  const crash = crashed && ips !== null ? describeCrash(ips, target) : null;
  const fatalMessage = FATAL_ERROR.exec(diagnostics ?? '')?.[1];
  const verdict = {
    status: 'red', ...base, result, crashed, failureMessages: messages.map(cap), crash, fatalMessage: fatalMessage ? cap(fatalMessage) : null,
  };
  const expect = request.expect ?? null;
  if (expect === null) return verdict;
  const kindMatched = Boolean(matchKind(expect, { crash, diagnostics, crashed, messages, allowTestStack: request.allowTestStackException === true }));
  const onTestStack = expect.kind === 'objc-exception' && !crashed;
  const locationMatched = onTestStack ? null : locationOf(crash, request);
  return {
    ...verdict,
    expectMatched: kindMatched,
    locationMatched,
    lineChecked: !onTestStack,
    reproduces: kindMatched && (onTestStack || locationMatched === true),
  };
}

/** Next unused `.crashpilot/xcresult/<safe-id>/run-<n>.xcresult` path. Reads the directory only; xcodebuild creates the path. */
export function nextBundlePath(root, issueId) {
  const safeId = sanitizeIssueId(issueId);
  const dir = join(root, BUNDLE_DIR, safeId);
  let entries = [];
  try {
    entries = readdirSync(dir);
  } catch {
    entries = [];
  }
  const highest = entries.reduce((max, name) => Math.max(max, Number(RUN_BUNDLE.exec(name)?.[1] ?? 0)), 0);
  return `${BUNDLE_DIR}/${safeId}/run-${highest + 1}.xcresult`;
}

function assertBundlePath(root, bundle) {
  const normalized = typeof bundle === 'string' ? posix.normalize(bundle) : '';
  const parts = normalized.split('/');
  const valid = normalized === bundle && !bundle.includes('\\') && !bundle.startsWith('/') && !parts.includes('..') &&
    normalized.startsWith(`${BUNDLE_DIR}/`) && parts.length === 4 && RUN_BUNDLE.test(parts[3]);
  if (!valid) throw new UsageError('--bundle must be .crashpilot/xcresult/<id>/run-<n>.xcresult');
  return join(root, bundle);
}

export function defaultRunTool(args) {
  return execFileSync('xcrun', ['xcresulttool', ...args], {
    encoding: 'utf8', timeout: TOOL_TIMEOUT_MS, maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'],
  });
}

function tryRun(runTool, args) {
  try {
    return runTool(args);
  } catch {
    return null;
  }
}

function tryJson(text) {
  try {
    return text === null ? null : JSON.parse(text);
  } catch {
    return null;
  }
}

function findFiles(dir, predicate, found = [], depth = 0) {
  if (depth > 4) return found;
  let entries = [];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    if (entry.isDirectory()) findFiles(join(dir, entry.name), predicate, found, depth + 1);
    else if (predicate(entry.name)) found.push(join(dir, entry.name));
  }
  return found;
}

const readText = (path) => readCappedBuffer('/', path, MAX_READ_BYTES)?.toString('utf8') ?? null;

function withTempDir(use) {
  const dir = mkdtempSync(join(tmpdir(), 'crashpilot-xcode-'));
  try {
    return use(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function exportIps(runTool, bundlePath, testId) {
  return withTempDir((dir) => {
    tryRun(runTool, ['export', 'attachments', '--path', bundlePath, '--output-path', dir, '--test-id', testId, '--filter', '*.ips']);
    const [file] = findFiles(dir, (name) => name.endsWith('.ips'));
    return file ? parseIps(readText(file)) : null;
  });
}

function exportDiagnostics(runTool, bundlePath) {
  return withTempDir((dir) => {
    tryRun(runTool, ['export', 'diagnostics', '--path', bundlePath, '--output-path', dir]);
    const [file] = findFiles(dir, (name) => name === 'StandardOutputAndStandardError.txt');
    return file ? readText(file) : null;
  });
}

/** Reads the bundle through xcresulttool and returns the verdict. The bundle must be one `next-bundle` handed out. */
export function readVerdict({ root, bundle, testId, expect, crashFile, crashLine, allowTestStackException }, { runTool = defaultRunTool } = {}) {
  if (!TEST_ID.test(testId ?? '')) throw new UsageError('--test-id must look like Type/name()');
  const parsedExpect = parseExpect(expect);
  if ((crashFile === undefined) !== (crashLine === undefined)) throw new UsageError('--crash-file and --crash-line go together');
  if (crashFile !== undefined && (!/^[A-Za-z0-9_+.-]{1,200}$/.test(crashFile) || !Number.isInteger(crashLine) || crashLine < 1)) {
    throw new UsageError('--crash-file must be a basename and --crash-line a positive integer');
  }
  const bundlePath = assertBundlePath(root, bundle);
  try {
    if (!statSync(bundlePath).isDirectory()) throw new Error('not a bundle');
    if (!realpathSync(bundlePath).startsWith(`${realpathSync(root)}/`)) throw new UsageError('--bundle resolves outside the root');
  } catch (error) {
    if (error instanceof UsageError) throw error;
    return judge({ testId, tests: null }, {});
  }
  const tests = tryJson(tryRun(runTool, ['get', 'test-results', 'tests', '--path', bundlePath, '--format', 'json']));
  const found = tests === null ? null : findTestCase(tests, testId);
  if (found === null) {
    const build = tryJson(tryRun(runTool, ['get', 'build-results', '--path', bundlePath]));
    return judge({ testId, tests, buildFailed: isDict(build) && (build.status === 'failed' || build.errorCount > 0) }, {});
  }
  const crashed = found.node.result === 'Failed' && failureMessages(found.node).some((m) => m.startsWith('Crash:'));
  const ips = crashed ? exportIps(runTool, bundlePath, testId) : null;
  const diagnostics = crashed ? exportDiagnostics(runTool, bundlePath) : null;
  return judge({ testId, tests, ips, diagnostics }, { expect: parsedExpect, crashFile, crashLine, allowTestStackException });
}

