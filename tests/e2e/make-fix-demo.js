#!/usr/bin/env node
// Builds the buildable demo Android project for the user-run `/crashpilot:fix` gate: a git repo whose history
// mirrors the slice-2 gate (v4.10.0, v4.11.0 adds the coupon check, v4.12.0), so the fake-MCP fixtures in
// tests/fixtures/rca and tests/fixtures/fix-lifecycle match its code. It never runs Gradle itself except
// `<gradle> wrapper`, and never reads or writes the user's git config or identity. Without `--gradle` it commits a
// `gradlew` stub instead, so rca and `fix --dry-run` work offline; `--with-report` also saves a synthetic RCA under the
// git-ignored .crashpilot/, so `/crashpilot:fix` runs without rca first.
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ACTIVITY_PATH, CART_PATH, COUPON_CHECK, COUPON_FALLBACK, GITIGNORE, MANIFEST, ROOT_BUILD, SETTINGS, BOOTSTRAP_SETTINGS, TEST_PATH,
  appBuild, cartViewModelSource, cartViewModelTestSource, checkoutActivitySource,
} from './fix-demo-sources.js';
import { findReleaseBoundary } from '../../scripts/lib/release-boundary.js';
import { saveReport } from '../../scripts/save-report.js';
import { DEMO_ISSUE_ID, buildDemoReport } from './android-demo-report.js';

const USAGE = 'usage: make-fix-demo.js <outDir> [--gradle <path to a gradle 9.6.0 binary or its bin directory>] [--with-report]';
const STUB_MESSAGE = 'This demo was made without Gradle: rca and fix --dry-run work, tests do not run. Rerun make-fix-demo.js with --gradle to run them.';
const GRADLEW_STUB = `#!/bin/sh\necho '${STUB_MESSAGE}' >&2\nexit 1\n`;
const GRADLE_VERSION = '9.6.0';
const MAIN_BRANCH = 'main';
const FIXED_BRANCH = 'already-fixed';
const here = dirname(fileURLToPath(import.meta.url));
const lifecycleFixtures = resolve(here, '..', 'fixtures', 'fix-lifecycle');
const rcaFixtures = resolve(here, '..', 'fixtures', 'rca');

// The commit identity is fixed here and git's own config is switched off, so the user's identity is never used.
const GATE_IDENTITY = {
  GIT_AUTHOR_NAME: 'gate', GIT_AUTHOR_EMAIL: 'gate@example.com', GIT_COMMITTER_NAME: 'gate', GIT_COMMITTER_EMAIL: 'gate@example.com',
};
const GIT_ENV = { ...GATE_IDENTITY, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' };

const RELEASES = [
  { version: '4.10.0', code: 4100, subject: 'Initial cart module', couponLine: undefined },
  { version: '4.11.0', code: 4110, subject: 'Validate coupon state in CartViewModel.applyCoupon', couponLine: COUPON_CHECK },
  { version: '4.12.0', code: 4120, subject: 'Release 4.12.0', couponLine: COUPON_CHECK },
];

class UsageError extends Error {}

function parseArgs(argv) {
  const options = { outDir: undefined, gradlePath: undefined, withReport: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--with-report') options.withReport = true;
    else if (arg === '--gradle' && argv[i + 1] && !argv[i + 1].startsWith('--') && !options.gradlePath) options.gradlePath = argv[(i += 1)];
    else if (!arg.startsWith('--') && !options.outDir) options.outDir = arg;
    else throw new UsageError(USAGE);
  }
  if (!options.outDir) throw new UsageError(USAGE);
  return { outDir: resolve(options.outDir), gradle: options.gradlePath && resolveGradle(resolve(options.gradlePath)), withReport: options.withReport };
}

function resolveGradle(path) {
  const binary = existsSync(path) && statSync(path).isDirectory() ? join(path, 'gradle') : path;
  if (!existsSync(binary) || !statSync(binary).isFile()) throw new UsageError(`--gradle is not a file: ${binary}`);
  return binary;
}

function assertEmptyOutDir(outDir) {
  if (existsSync(outDir) && readdirSync(outDir).length > 0) throw new UsageError(`outDir is not empty: ${outDir}`);
}

function git(repo, args) {
  return execFileSync('git', ['-C', repo, ...args], { env: { ...process.env, ...GIT_ENV }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function writeFiles(repo, files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  }
}

function commitAll(repo, subject) {
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', subject]);
}

// Lightweight tags need no identity and no signing.
const tagHead = (repo, version) => git(repo, ['tag', `v${version}`]);

// Without Gradle the demo still needs a gradlew that fails loudly, so a test run never looks like it passed.
function writeGradlewStub(repo) {
  writeFiles(repo, { gradlew: GRADLEW_STUB });
  chmodSync(join(repo, 'gradlew'), 0o755);
}

function createWrapper(repo, gradle) {
  if (!gradle) return writeGradlewStub(repo);
  writeFiles(repo, { 'settings.gradle.kts': BOOTSTRAP_SETTINGS });
  const run = spawnSync(gradle, ['wrapper', '--gradle-version', GRADLE_VERSION], { cwd: repo, encoding: 'utf8' });
  if (run.status !== 0) throw new Error(`gradle wrapper failed (exit ${run.status ?? run.error?.code}): ${(run.stderr ?? '').trim().split('\n').at(-1)}`);
  if (!existsSync(join(repo, 'gradlew'))) throw new Error('gradle wrapper did not create gradlew');
}

const releaseFiles = ({ version, code, couponLine }) => ({
  'app/build.gradle.kts': appBuild({ versionName: version, versionCode: code }),
  [CART_PATH]: cartViewModelSource(couponLine),
});

const projectFiles = () => ({
  '.gitignore': GITIGNORE,
  'settings.gradle.kts': SETTINGS,
  'build.gradle.kts': ROOT_BUILD,
  'app/src/main/AndroidManifest.xml': MANIFEST,
  [ACTIVITY_PATH]: checkoutActivitySource(),
  [TEST_PATH]: cartViewModelTestSource(),
});

function buildHistory(repo, gradle) {
  git(repo, ['init', '-q', '-b', MAIN_BRANCH]);
  writeFiles(repo, { '.gitignore': GITIGNORE });
  createWrapper(repo, gradle);
  RELEASES.forEach((release, index) => {
    writeFiles(repo, { ...(index === 0 ? projectFiles() : {}), ...releaseFiles(release) });
    commitAll(repo, release.subject);
    tagHead(repo, release.version);
  });
}

function addAlreadyFixedBranch(repo) {
  git(repo, ['checkout', '-q', '-b', FIXED_BRANCH]);
  writeFiles(repo, { [CART_PATH]: cartViewModelSource(COUPON_FALLBACK) });
  commitAll(repo, 'Return false for expired coupons in CartViewModel.applyCoupon');
  git(repo, ['checkout', '-q', MAIN_BRANCH]);
}

// Not committed: local.properties is ignored. Without ANDROID_HOME the user must point Gradle at an SDK.
function writeLocalProperties(repo) {
  const sdk = process.env.ANDROID_HOME;
  if (!sdk) return false;
  writeFileSync(join(repo, 'local.properties'), `sdk.dir=${sdk}\n`);
  return true;
}

// The boundary commits only exist once the history is built, so the report is composed from the finished repo.
function readReportHistory(repo) {
  const candidate = findReleaseBoundary(repo, '4.11.0');
  const [date, author, subject] = git(repo, ['log', '-1', '--format=%cs%x1f%an%x1f%s', candidate.boundary.commit]).trim().split('\x1f');
  return { toBoundary: findReleaseBoundary(repo, '4.12.0'), fromBoundary: candidate, candidate: { commit: candidate.boundary.commit, date, author, subject } };
}

function writeDemoReport(repo) {
  saveReport(repo, DEMO_ISSUE_ID, buildDemoReport(readReportHistory(repo)));
}

function describeDemo({ outDir, gradle, withReport }, hasSdk) {
  return [
    `Demo project ready: ${outDir}`,
    `History on ${MAIN_BRANCH}: ${RELEASES.map((r) => `v${r.version}`).join(', ')} (HEAD = v4.12.0); branch ${FIXED_BRANCH}: applyCoupon returns false for expired coupons`,
    `Crash fixtures: ${rcaFixtures} (CartViewModel.kt:142), ${lifecycleFixtures} (CheckoutActivity.kt:57)`,
    hasSdk ? 'local.properties written from ANDROID_HOME (ignored by git)' : 'No local.properties: set ANDROID_HOME and rerun, or write sdk.dir yourself',
    ...(withReport ? [`Saved report: .crashpilot/reports/${DEMO_ISSUE_ID}.md (run /crashpilot:fix ${DEMO_ISSUE_ID} in the demo)`] : []),
    gradle ? `Build check: cd ${outDir} && ./gradlew :app:testDebugUnitTest` : 'No Gradle: gradlew is a stub, so only rca and fix --dry-run work. Rerun with --gradle to run tests.',
  ].join('\n');
}

function main(argv) {
  const options = parseArgs(argv);
  const { outDir, gradle, withReport } = options;
  assertEmptyOutDir(outDir);
  mkdirSync(outDir, { recursive: true });
  buildHistory(outDir, gradle);
  addAlreadyFixedBranch(outDir);
  if (withReport) writeDemoReport(outDir);
  console.log(describeDemo(options, writeLocalProperties(outDir)));
}

try {
  main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(error instanceof UsageError ? 2 : 1);
}
