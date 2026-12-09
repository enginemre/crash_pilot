#!/usr/bin/env node
// Builds the buildable demo iOS project for the user-run iOS `/crashpilot:fix` gate: a git repo whose history
// mirrors the Android demo (v4.10.0, v4.11.0 adds the coupon crash, v4.12.0) so the iOS fake-MCP fixtures match its code.
// `--classic` makes the test target a classic PBXGroup target (new files are NOT compiled; fix must refuse it).
// `--with-report` also saves a synthetic RCA under the git-ignored .crashpilot/, so `/crashpilot:fix` runs without rca first.
// It never runs xcodebuild and never reads or writes the user's git config or identity.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findReleaseBoundary } from '../../scripts/lib/release-boundary.js';
import { saveReport } from '../../scripts/save-report.js';
import { DEMO_ISSUE_ID, buildDemoReport } from './ios-demo-report.js';

const USAGE = 'usage: make-ios-fix-demo.js <outDir> [--classic] [--with-report]';
const FLAGS = ['--classic', '--with-report'];
const MAIN_BRANCH = 'main';
const FIXED_BRANCH = 'already-fixed';
const here = dirname(fileURLToPath(import.meta.url));
const templates = join(here, 'ios-demo-templates');

const GATE_IDENTITY = {
  GIT_AUTHOR_NAME: 'gate', GIT_AUTHOR_EMAIL: 'gate@example.com', GIT_COMMITTER_NAME: 'gate', GIT_COMMITTER_EMAIL: 'gate@example.com',
};
const GIT_ENV = { ...GATE_IDENTITY, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' };

const COUPON_CHECK = '        if expired { fatalError("Coupon expired") }';
const COUPON_FALLBACK = '        if expired { return }';
const RELEASES = [
  { version: '4.10.0', subject: 'Initial cart module', couponLine: undefined },
  { version: '4.11.0', subject: 'Validate coupon state in CartViewModel.applyCoupon', couponLine: COUPON_CHECK },
  { version: '4.12.0', subject: 'Release 4.12.0', couponLine: COUPON_CHECK },
];

const GITIGNORE = '.DS_Store\nDerivedData/\nbuild/\n*.xcuserstate\nxcuserdata/\n.crashpilot/\n';

const APP_SOURCE = `import SwiftUI

@main
struct DemoShopApp: App {
    var body: some Scene {
        WindowGroup {
            Text("DemoShop")
        }
    }
}
`;

// The crash line is line 11, as in the Xcode spike's xcresult samples.
const cartSource = (couponLine) => `import Foundation

enum CartError: Error {
    case checkoutFailed(String)
}

final class CartViewModel {
    var items: [String] = []

    func applyCoupon(expired: Bool) {
${couponLine ?? '        // no coupon validation yet'}
    }

    func total() -> Int { items.count * 10 }
}
`;

const TEST_SOURCE = `import XCTest
@testable import DemoShop

final class CartViewModelTests: XCTestCase {
    func testEmptyCartTotalIsZero() {
        XCTAssertEqual(CartViewModel().total(), 0)
    }
}
`;

class UsageError extends Error {}

function parseArgs(argv) {
  const rest = argv.filter((arg) => !FLAGS.includes(arg));
  if (rest.length !== 1 || rest[0].startsWith('--')) throw new UsageError(USAGE);
  return { outDir: resolve(rest[0]), classic: argv.includes('--classic'), withReport: argv.includes('--with-report') };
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

const readTemplate = (name) => readFileSync(join(templates, name), 'utf8');

function projectFiles(kind) {
  return {
    '.gitignore': GITIGNORE,
    'DemoShopTests/CartViewModelTests.swift': TEST_SOURCE,
    'DemoShop/DemoShopApp.swift': APP_SOURCE,
    'DemoShop.xcodeproj/xcshareddata/xcschemes/DemoShop.xcscheme': readTemplate(`${kind}.xcscheme`),
  };
}

const releaseFiles = (kind, { version, couponLine }) => ({
  'DemoShop.xcodeproj/project.pbxproj': readTemplate(`${kind}.pbxproj`).replaceAll('__MARKETING_VERSION__', version),
  'DemoShop/CartViewModel.swift': cartSource(couponLine),
});

function buildHistory(repo, kind) {
  git(repo, ['init', '-q', '-b', MAIN_BRANCH]);
  RELEASES.forEach((release, index) => {
    writeFiles(repo, { ...(index === 0 ? projectFiles(kind) : {}), ...releaseFiles(kind, release) });
    commitAll(repo, release.subject);
    git(repo, ['tag', `v${release.version}`]);
  });
}

function addAlreadyFixedBranch(repo) {
  git(repo, ['checkout', '-q', '-b', FIXED_BRANCH]);
  writeFiles(repo, { 'DemoShop/CartViewModel.swift': cartSource(COUPON_FALLBACK) });
  commitAll(repo, 'Ignore expired coupons in CartViewModel.applyCoupon');
  git(repo, ['checkout', '-q', MAIN_BRANCH]);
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

function main(argv) {
  const { outDir, classic, withReport } = parseArgs(argv);
  if (existsSync(outDir) && readdirSync(outDir).length > 0) throw new UsageError(`outDir is not empty: ${outDir}`);
  mkdirSync(outDir, { recursive: true });
  buildHistory(outDir, classic ? 'classic' : 'synced');
  addAlreadyFixedBranch(outDir);
  if (withReport) writeDemoReport(outDir);
  console.log([
    `iOS demo project ready: ${outDir} (${classic ? 'classic' : 'synchronized'} test target)`,
    `History on ${MAIN_BRANCH}: ${RELEASES.map((r) => `v${r.version}`).join(', ')} (HEAD = v4.12.0); branch ${FIXED_BRANCH}: applyCoupon returns instead of trapping`,
    'Crash line: DemoShop/CartViewModel.swift:11 (fatalError "Coupon expired")',
    ...(withReport ? [`Saved report: .crashpilot/reports/${DEMO_ISSUE_ID}.md (run /crashpilot:fix ${DEMO_ISSUE_ID} in the demo)`] : []),
    `Build check: cd ${outDir} && xcodebuild test -project DemoShop.xcodeproj -scheme DemoShop -destination "$(node <repo>/scripts/ios-destination.js)" -quiet`,
  ].join('\n'));
}

try {
  main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(error instanceof UsageError ? 2 : 1);
}
