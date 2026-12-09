// The synthetic saved RCA for the Android demo, in the "Saved report template" of references/rca-template.md, so the user
// can run `/crashpilot:fix` on the demo without running rca first. Values match tests/fixtures/rca/ with every PII value
// left out; the only value known at generation time is the boundary commits of the demo's git history, which the caller passes in.
export const DEMO_ISSUE_ID = '5f2c9a7d3e1b4c6a8f0e2d4b6a8c0e1f';
const CONSOLE_URI = `https://console.firebase.google.com/project/crashpilot-synthetic/crashlytics/app/android:com.example.crashpilot/issues/${DEMO_ISSUE_ID}`;
const TITLE = 'java.lang.IllegalStateException';
const SAMPLE_EVENT = '67a3b2c1000000011b2c3d4e5f607182';
const MAPPED_PATH = 'app/src/main/java/com/example/crashpilot/checkout/CartViewModel.kt';
const CRASH_LINE = 142;
const SYMBOL = 'com.example.crashpilot.checkout.CartViewModel.applyCoupon';
const HASH_LENGTH = 7;

const row = (...cells) => `| ${cells.join(' | ')} |`;

const ISSUE_SECTION = [
  '## Issue',
  `- title: ${TITLE}`,
  '- subtitle: Coupon expired before checkout completed',
  '- errorType: FATAL',
  '- signals: SIGNAL_FRESH, SIGNAL_REGRESSED',
  '- state: OPEN',
  '- first seen: 4.11.0 (4110) at 2025-10-28T09:14:02.000Z; last seen: 4.12.0 (4120) at 2025-10-30T06:56:43.147Z',
  `- Console uri: ${CONSOLE_URI}`,
];

const EVENTS_SECTION = [
  '## Sampled events',
  row('Event ID', 'Time', 'Version', 'Device', 'OS'),
  row('---', '---', '---', '---', '---'),
  row(SAMPLE_EVENT, '2025-10-30T06:56:43.147Z', '4.12.0 (4120)', 'Pixel 8', 'Android 14'),
  row('9c10d2e3f4a5b6c7d8e9f0a1b2c3d4e5', '2025-10-30T05:12:09.420Z', '4.12.0 (4120)', 'SM-S911B', 'Android 13'),
  row('b7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2', '2025-10-29T18:40:55.903Z', '4.11.0 (4110)', 'CPH2449', 'Android 14'),
];

const rootCauseSection = ({ candidate, toBoundary }) => [
  '## Root cause',
  `\`CartViewModel.applyCoupon\` runs \`check(!expired) { "Coupon expired" }\`, so an expired coupon throws IllegalStateException [event:${SAMPLE_EVENT}] [file:${MAPPED_PATH}:${CRASH_LINE}].`,
  `The crash comes 47 ms after the user tapped apply on a coupon entered 2.6 s earlier [crumb:2025-10-30T06:56:43.100Z] [crumb:2025-10-30T06:56:40.500Z] [event:${SAMPLE_EVENT}].`,
  '',
  '## Evidence',
  row('Claim', 'Evidence'),
  row('---', '---'),
  row(`Blamed frame is in-app, owner DEVELOPER, line ${CRASH_LINE}`, `[event:${SAMPLE_EVENT}]`),
  row('`CartViewModel.kt` exists once, at the mapped path', `[file:${MAPPED_PATH}:${CRASH_LINE}]`),
  row('The 4.11.0 commit adds the `check(!expired)` line, and 4.11.0 is the first version with the crash', `[commit:${candidate.commit}]`),
  row(`The 4.12.0 build still has the check at line ${CRASH_LINE}`, `[commit:${toBoundary.boundary.commit}]`),
];

const FRAMES_SECTION = [
  '## Frames',
  `Blamed exception (${SAMPLE_EVENT}): \`java.lang.IllegalStateException: Coupon expired\``,
  row('Frame', 'File:line', 'Owner', 'Chosen', 'Locate status', 'Mapped path'),
  row('---', '---', '---', '---', '---', '---'),
  row(`\`${SYMBOL}\``, `CartViewModel.kt:${CRASH_LINE}`, 'DEVELOPER', 'chosen - blamed frame, in-app', 'found', MAPPED_PATH),
  row('`com.example.crashpilot.checkout.CartScreenKt$CartScreen$1.invoke`', '-', 'DEVELOPER', '-', '-', '-'),
  row('`android.os.Handler.handleCallback`', '-', 'PLATFORM', '-', '-', '-'),
];

function candidateSection({ candidate }) {
  return [
    '## Candidate commits',
    row('Commit', 'Date', 'Author', 'Subject', 'Score', 'Rules fired', 'Path'),
    row('---', '---', '---', '---', '---', '---', '---'),
    row(candidate.commit.slice(0, HASH_LENGTH), candidate.date, candidate.author, candidate.subject, '7', 'touches file, names applyCoupon', MAPPED_PATH),
  ];
}

// The result of a release-boundary.js row starts `boundary <hash>` with a marker, as the template says; fix parses it.
const boundaryRow = ({ version, boundary, notes }, marker) => row(
  `release-boundary.js '<repo>' ${version}`,
  `boundary ${boundary.commit} (${marker}), source ${boundary.source}, ref ${boundary.ref}, notes ${notes.length === 0 ? 'none' : notes.join('; ')}`,
);

function gitSection({ toBoundary, fromBoundary }) {
  return [
    '## Git commands run',
    row('Command', 'Result summary'),
    row('---', '---'),
    row(`locate-frame.js '<repo>' --symbol '${SYMBOL}' --file CartViewModel.kt --line ${CRASH_LINE}`, `found, ${MAPPED_PATH}, line ${CRASH_LINE} in range`),
    boundaryRow(toBoundary, 'toVersion'),
    boundaryRow(fromBoundary, 'fromVersion'),
    row(`git show ${toBoundary.boundary.commit.slice(0, HASH_LENGTH)}:${MAPPED_PATH}`, `line ${CRASH_LINE} is the check(!expired) line`),
  ];
}

const TAIL_SECTION = [
  '## Breadcrumb timeline',
  '[crumb:2025-10-30T06:56:38.000Z] cart_opened { items: 3 }',
  '[crumb:2025-10-30T06:56:40.500Z] coupon_entered { code: SPRING25 }',
  '[crumb:2025-10-30T06:56:43.100Z] coupon_apply_tapped { screen: checkout }',
  '',
  '## Confidence',
  `High - the frame is mapped to one file, the boundary is a tag, and the diff of the sampled build shows the check at line ${CRASH_LINE}.`,
  '',
  '## Limits',
  'Synthetic report for the demo project: three events sampled, nothing cut by Crashlytics.',
  '',
  '## Next step',
  `Run \`/crashpilot:fix ${DEMO_ISSUE_ID}\`.`,
];

/** The demo's saved report. `history` holds the release-boundary results of 4.12.0 (`toBoundary`) and 4.11.0 (`fromBoundary`), and the 4.11.0 `candidate` commit. */
export function buildDemoReport(history) {
  const sections = [
    [`# RCA ${DEMO_ISSUE_ID}: ${TITLE}`], ISSUE_SECTION, EVENTS_SECTION, rootCauseSection(history), FRAMES_SECTION,
    candidateSection(history), gitSection(history), TAIL_SECTION,
  ];
  return `${sections.map((lines) => lines.join('\n')).join('\n\n')}\n`;
}
