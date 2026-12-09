// The synthetic saved RCA for the iOS demo, in the "Saved report template" of references/rca-template.md, so the user can
// run `/crashpilot:fix` on the demo without running rca first. Values match fixtures/ios-swift-trap/; the only value
// known at generation time is the boundary commits of the demo's git history, which the caller passes in.
export const DEMO_ISSUE_ID = '9a8b7c6d5e4f30211203f4e5d6c7b8a9';
const APP_ID = '1:123456789012:ios:0a1b2c3d4e5f6a7b';
const CONSOLE_URI = `https://console.firebase.google.com/project/crashpilot-synthetic/crashlytics/app/${APP_ID}/issues/${DEMO_ISSUE_ID}`;
const TITLE = '[DemoShop] CartViewModel.swift - CartViewModel.applyCoupon(expired:)';
const SAMPLE_EVENT = '6931204857710293846';
const MAPPED_PATH = 'DemoShop/CartViewModel.swift';
const CRASH_LINE = 11;
const SYMBOL = 'CartViewModel.applyCoupon(expired:)';
const HASH_LENGTH = 7;

const row = (...cells) => `| ${cells.join(' | ')} |`;

const ISSUE_SECTION = [
  '## Issue',
  `- title: ${TITLE}`,
  '- subtitle: SIGTRAP',
  '- errorType: FATAL',
  '- signals: SIGNAL_FRESH',
  '- state: OPEN',
  '- first seen: 4.11.0 at 2025-10-28T09:14:02.000Z; last seen: 4.12.0 at 2025-10-30T06:56:43.147Z',
  `- Console uri: ${CONSOLE_URI}`,
];

const EVENTS_SECTION = [
  '## Sampled events',
  row('Event ID', 'Time', 'Version', 'Device', 'OS'),
  row('---', '---', '---', '---', '---'),
  row(SAMPLE_EVENT, '2025-10-30T06:56:43.147Z', '4.12.0 (4120)', 'iPhone16,2', 'iOS 26.1'),
  row('6931198402236651908', '2025-10-30T05:12:09.420Z', '4.12.0 (4120)', 'iPhone15,3', 'iOS 26.0.1'),
  row('6918773350192846521', '2025-10-28T09:14:02.000Z', '4.11.0 (4110)', 'iPhone17,1', 'iOS 26.1'),
];

const ROOT_CAUSE_SECTION = [
  '## Root cause',
  `\`${SYMBOL}\` ends in \`fatalError("Coupon expired")\` when it is called with \`expired == true\`, so the process traps with SIGTRAP [event:${SAMPLE_EVENT}] [file:${MAPPED_PATH}:${CRASH_LINE}].`,
  `The crash comes 47 ms after the user tapped apply on a coupon entered 2.6 s earlier [crumb:2025-10-30T06:56:43.100Z] [crumb:2025-10-30T06:56:40.500Z] [event:${SAMPLE_EVENT}].`,
  '',
  '## Evidence',
  row('Claim', 'Evidence'),
  row('---', '---'),
  row(`Blamed frame is in-app, owner DEVELOPER, line ${CRASH_LINE}`, `[event:${SAMPLE_EVENT}]`),
  row('`CartViewModel.swift` exists once, at the mapped path', `[file:${MAPPED_PATH}:${CRASH_LINE}]`),
];

const FRAMES_SECTION = [
  '## Frames',
  `Blamed exception (${SAMPLE_EVENT}): \`SIGTRAP\``,
  row('Frame', 'File:line', 'Owner', 'Chosen', 'Locate status', 'Mapped path'),
  row('---', '---', '---', '---', '---', '---'),
  row('`_assertionFailure(_:_:file:line:flags:)`', '-', 'SYSTEM', '-', '-', '-'),
  row(`\`${SYMBOL}\``, `CartViewModel.swift:${CRASH_LINE}`, 'DEVELOPER', 'chosen - blamed frame, in-app', 'found', MAPPED_PATH),
  row('`closure #1 in CheckoutView.body.getter`', '-', 'DEVELOPER', '-', '-', '-'),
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
    row(`locate-frame.js '<repo>' --symbol '${SYMBOL}' --file CartViewModel.swift --line ${CRASH_LINE}`, `found, ${MAPPED_PATH}, line ${CRASH_LINE} in range`),
    boundaryRow(toBoundary, 'toVersion'),
    boundaryRow(fromBoundary, 'fromVersion'),
    row(`git show ${toBoundary.boundary.commit.slice(0, HASH_LENGTH)}:${MAPPED_PATH}`, `line ${CRASH_LINE} is the fatalError("Coupon expired") line`),
  ];
}

const TAIL_SECTION = [
  '## Breadcrumb timeline',
  '[crumb:2025-10-30T06:56:38.000Z] cart_opened { items: 3 }',
  '[crumb:2025-10-30T06:56:40.500Z] coupon_entered { code: SPRING25 }',
  '[crumb:2025-10-30T06:56:43.100Z] coupon_apply_tapped { screen: checkout }',
  '',
  '## Confidence',
  `High - the frame is mapped to one file, the boundary is a tag, and the diff of the sampled build shows the trap at line ${CRASH_LINE}.`,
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
    [`# RCA ${DEMO_ISSUE_ID}: ${TITLE}`], ISSUE_SECTION, EVENTS_SECTION, ROOT_CAUSE_SECTION, FRAMES_SECTION,
    candidateSection(history), gitSection(history), TAIL_SECTION,
  ];
  return `${sections.map((lines) => lines.join('\n')).join('\n\n')}\n`;
}
