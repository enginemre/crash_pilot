#!/usr/bin/env node
// Builds the buildable demo Android project for the user-run `/crashpilot:fix` gate: a git repo whose history
// mirrors the slice-2 gate (v4.10.0, v4.11.0 adds the coupon check, v4.12.0), so the fake-MCP fixtures in
// tests/fixtures/rca and tests/fixtures/fix-lifecycle match its code. It never runs Gradle itself except
// `<gradle> wrapper`, and never reads or writes the user's git config or identity.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ACTIVITY_PATH, CART_PATH, COUPON_CHECK, COUPON_FALLBACK, GITIGNORE, MANIFEST, ROOT_BUILD, SETTINGS, BOOTSTRAP_SETTINGS, TEST_PATH,
  appBuild, cartViewModelSource, cartViewModelTestSource, checkoutActivitySource,
} from './fix-demo-sources.js';

const USAGE = 'usage: make-fix-demo.js <outDir> --gradle <path to a gradle 9.6.0 binary or its bin directory>';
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
  const [outArg, flag, gradleArg, ...rest] = argv;
  if (!outArg || outArg.startsWith('--') || flag !== '--gradle' || !gradleArg || rest.length > 0) throw new UsageError(USAGE);
  return { outDir: resolve(outArg), gradle: resolveGradle(resolve(gradleArg)) };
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

function createWrapper(repo, gradle) {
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

function describeDemo(outDir, hasSdk) {
  return [
    `Demo project ready: ${outDir}`,
    `History on ${MAIN_BRANCH}: ${RELEASES.map((r) => `v${r.version}`).join(', ')} (HEAD = v4.12.0); branch ${FIXED_BRANCH}: applyCoupon returns false for expired coupons`,
    `Crash fixtures: ${rcaFixtures} (CartViewModel.kt:142), ${lifecycleFixtures} (CheckoutActivity.kt:57)`,
    hasSdk ? 'local.properties written from ANDROID_HOME (ignored by git)' : 'No local.properties: set ANDROID_HOME and rerun, or write sdk.dir yourself',
    `Build check: cd ${outDir} && ./gradlew :app:testDebugUnitTest`,
  ].join('\n');
}

function main(argv) {
  const { outDir, gradle } = parseArgs(argv);
  assertEmptyOutDir(outDir);
  mkdirSync(outDir, { recursive: true });
  buildHistory(outDir, gradle);
  addAlreadyFixedBranch(outDir);
  console.log(describeDemo(outDir, writeLocalProperties(outDir)));
}

try {
  main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(error instanceof UsageError ? 2 : 1);
}
