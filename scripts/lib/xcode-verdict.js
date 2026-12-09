// Decides red or green for one XCTest / Swift Testing case from an .xcresult bundle, and built or not for a build bundle.
// judge() and judgeBuild() are pure: they take parsed xcresulttool output. readVerdict() and readBuildResult() fetch that output through an injectable runner.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { sanitizeIssueId } from './crashpilot-dir.js';
import { parseIosSymbol } from './locate-frame-ios.js';
import { MAX_READ_BYTES, readCappedBuffer } from './read-capped.js';

export class UsageError extends Error {}

const TEST_ID = /^[A-Za-z_][A-Za-z0-9_]*(?:\/[A-Za-z_][A-Za-z0-9_]*)*\(\)$/;
const EXPECT = /^(?:swift-trap|objc-exception:[A-Za-z_][A-Za-z0-9_]*)$/;
const BUNDLE_DIR = '.crashpilot/xcresult';
const RUN_BUNDLE = /^run-(\d+)\.xcresult$/;
const SWIFT_TRAP_TYPES = new Set(['EXC_BREAKPOINT', 'EXC_BAD_INSTRUCTION']);
const TOOL_TIMEOUT_MS = 120_000;
const MAX_MESSAGE = 300;
const MAX_SYMBOL = 300;
const CRASH_FILE = /^[A-Za-z0-9_+. -]{1,200}$/;
const CANCELLED_BY_BUILD = 'Testing cancelled because the build failed.';
const STARTING_LINE = /(?:^|&)StartingLineNumber=(\d+)(?:&|$)/;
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

const testStackMessage = (messages, name) => messages.find((message) => TEST_STACK_EXCEPTION.exec(message)?.[1] === name);

function matchKind(expect, { crash, diagnostics, crashed, messages, allowTestStack }) {
  if (expect.kind === 'swift-trap') return crashed && crash !== null && SWIFT_TRAP_TYPES.has(crash.exceptionType);
  if (crashed) return crash?.exceptionType === 'EXC_CRASH' && UNCAUGHT_EXCEPTION.exec(diagnostics ?? '')?.[1] === expect.name;
  // Raised on the test's own stack: an ordinary failure with no app frame, so the line cannot be checked.
  return allowTestStack && testStackMessage(messages, expect.name) !== undefined;
}

/** File match, plus the line when one was asked for. */
function locationOf(crash, request) {
  if (request.crashFile === undefined) return null;
  const frame = crash?.frame;
  if (frame?.file !== request.crashFile) return false;
  return request.crashLine === undefined || frame.line === request.crashLine;
}

/** Same innermost type and same method; an ObjC symbol has no method, so only its type counts. */
function symbolsMatch(left, right) {
  const parsedLeft = parseIosSymbol(left);
  const parsedRight = parseIosSymbol(right);
  if (parsedLeft === null || parsedRight === null) return false;
  return parsedLeft.types[0] === parsedRight.types[0] && parsedLeft.method === parsedRight.method;
}

const symbolOf = (crash, request) => (request.crashSymbol === undefined ? null : symbolsMatch(crash?.frame?.symbol, request.crashSymbol));

function stackReasonOf(messages, name) {
  const message = testStackMessage(messages, name);
  return message === undefined ? null : cap(message.replace(TEST_STACK_EXCEPTION, '').trim()) || null;
}

function assessExpectation(expect, context, request) {
  const kindMatched = Boolean(matchKind(expect, context));
  const onTestStack = expect.kind === 'objc-exception' && !context.crashed;
  const locationMatched = onTestStack ? null : locationOf(context.crash, request);
  const symbolMatched = onTestStack ? null : symbolOf(context.crash, request);
  return {
    expectMatched: kindMatched,
    locationMatched,
    symbolMatched,
    lineChecked: !onTestStack && request.crashLine !== undefined,
    testStackReason: onTestStack && kindMatched ? stackReasonOf(context.messages, expect.name) : null,
    reproduces: kindMatched && (onTestStack || (locationMatched === true && symbolMatched !== false)),
  };
}

/** A crash whose evidence could not be read is neither red nor green, so a caller cannot mistake it for a different failure. */
function isCrashUnreadable(crashed, expect, { ips, diagnostics }) {
  if (!crashed) return false;
  return ips === null || (expect?.kind === 'objc-exception' && diagnostics === null);
}

/**
 * Verdict for one test case.
 * input: { testId, tests (xcresulttool `get test-results tests` JSON), buildFailed, ips (parsed), diagnostics (text) }
 * request: { expect, crashFile, crashLine, crashSymbol, allowTestStackException }
 */
export function judge(input, request = {}) {
  const { testId, tests, ips = null, diagnostics = null, buildFailed = false } = input;
  const found = findTestCase(tests, testId);
  const base = {
    testId, result: null, crashed: false, failureMessages: [], crash: null, fatalMessage: null,
    expectMatched: null, locationMatched: null, symbolMatched: null, lineChecked: true, testStackReason: null, reproduces: null,
  };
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
  if (isCrashUnreadable(crashed, expect, { ips, diagnostics })) return { ...verdict, status: 'crash-unreadable' };
  if (expect === null) return verdict;
  const allowTestStack = request.allowTestStackException === true;
  return { ...verdict, ...assessExpectation(expect, { crash, diagnostics, crashed, messages, allowTestStack }, request) };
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

/** The bundle's path under root, or null when it is not there. Throws UsageError for a bad or escaping path. */
function resolveBundle(root, bundle) {
  const bundlePath = assertBundlePath(root, bundle);
  try {
    if (!statSync(bundlePath).isDirectory()) throw new Error('not a bundle');
    if (!realpathSync(bundlePath).startsWith(`${realpathSync(root)}/`)) throw new UsageError('--bundle resolves outside the root');
  } catch (error) {
    if (error instanceof UsageError) throw error;
    return null;
  }
  return bundlePath;
}

function assertCrashRequest({ crashFile, crashLine, crashSymbol }) {
  if (crashFile === undefined && crashLine !== undefined) throw new UsageError('--crash-line needs --crash-file');
  if (crashFile !== undefined && !CRASH_FILE.test(crashFile)) throw new UsageError('--crash-file must be a basename');
  if (crashLine !== undefined && (!Number.isInteger(crashLine) || crashLine < 1)) throw new UsageError('--crash-line must be a positive integer');
  if (crashSymbol !== undefined && (typeof crashSymbol !== 'string' || crashSymbol.length < 1 || crashSymbol.length > MAX_SYMBOL || /['\r\n]/.test(crashSymbol))) {
    throw new UsageError('--crash-symbol must be 1-300 characters without a quote or newline');
  }
}

/** Reads the bundle through xcresulttool and returns the verdict. The bundle must be one `next-bundle` handed out. */
export function readVerdict({ root, bundle, testId, expect, crashFile, crashLine, crashSymbol, allowTestStackException }, { runTool = defaultRunTool } = {}) {
  if (!TEST_ID.test(testId ?? '')) throw new UsageError('--test-id must look like Type/name()');
  const parsedExpect = parseExpect(expect);
  assertCrashRequest({ crashFile, crashLine, crashSymbol });
  const bundlePath = resolveBundle(root, bundle);
  if (bundlePath === null) return judge({ testId, tests: null }, {});
  const tests = tryJson(tryRun(runTool, ['get', 'test-results', 'tests', '--path', bundlePath, '--format', 'json']));
  const found = tests === null ? null : findTestCase(tests, testId);
  if (found === null) {
    const build = tryJson(tryRun(runTool, ['get', 'build-results', '--path', bundlePath]));
    return judge({ testId, tests, buildFailed: isDict(build) && (build.status === 'failed' || build.errorCount > 0) }, {});
  }
  const crashed = found.node.result === 'Failed' && failureMessages(found.node).some((m) => m.startsWith('Crash:'));
  const ips = crashed ? exportIps(runTool, bundlePath, testId) : null;
  const diagnostics = crashed ? exportDiagnostics(runTool, bundlePath) : null;
  return judge({ testId, tests, ips, diagnostics }, { expect: parsedExpect, crashFile, crashLine, crashSymbol, allowTestStackException });
}

/** `<basename>:<one-based line>` from an xcresulttool sourceURL, or null when it has no usable file. Never a directory part. */
function describeSourceUrl(sourceURL) {
  if (typeof sourceURL !== 'string') return null;
  const hash = sourceURL.indexOf('#');
  const path = hash < 0 ? sourceURL : sourceURL.slice(0, hash);
  let decoded = path;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    // keep the raw path
  }
  const name = posix.basename(decoded);
  if (name === '') return null;
  // StartingLineNumber is zero-based.
  const line = STARTING_LINE.exec(hash < 0 ? '' : sourceURL.slice(hash + 1))?.[1];
  return line === undefined ? name : `${name}:${Number(line) + 1}`;
}

function describeBuildError(error) {
  const message = cap(typeof error.message === 'string' ? error.message : '');
  const location = describeSourceUrl(error.sourceURL);
  return location === null ? message : `${location}: ${message}`;
}

function firstBuildError(errors) {
  const located = errors.find((error) => describeSourceUrl(error.sourceURL) !== null);
  if (located) return describeBuildError(located);
  const other = errors.find((error) => typeof error.message === 'string' && error.message !== CANCELLED_BY_BUILD);
  return other ? cap(other.message) : null;
}

/** Judges `xcresulttool get build-results` output: built, build-failed (with the first real error), or unreadable. */
export function judgeBuild(buildJson) {
  if (!isDict(buildJson)) return { status: 'unreadable', errorCount: 0, firstError: null };
  const errors = Array.isArray(buildJson.errors) ? buildJson.errors.filter(isDict) : [];
  const errorCount = Number.isInteger(buildJson.errorCount) ? buildJson.errorCount : errors.length;
  if (buildJson.status !== 'failed' && errorCount === 0) return { status: 'built', errorCount, firstError: null };
  return { status: 'build-failed', errorCount, firstError: firstBuildError(errors) };
}

/** Reads a build bundle through xcresulttool. The bundle must be one `next-bundle` handed out. */
export function readBuildResult({ root, bundle }, { runTool = defaultRunTool } = {}) {
  const bundlePath = resolveBundle(root, bundle);
  if (bundlePath === null) return judgeBuild(null);
  return judgeBuild(tryJson(tryRun(runTool, ['get', 'build-results', '--path', bundlePath, '--format', 'json'])));
}
