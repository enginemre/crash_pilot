import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { redactText } from '../scripts/lib/redact-core.js';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const field = (text, key) => new RegExp(`^${key}: (.+)$`, 'm').exec(text)[1].trim();
const SCREENS = [
  ['android-null-pointer', 'examples/rca-android-null-pointer/screen.md'],
  ['android-obfuscated', 'examples/rca-android-obfuscated/screen.md'],
];
const EXAMPLE_FILES = [...SCREENS.map(([, path]) => path), 'examples/rca-android-null-pointer/report.md', 'examples/triage/table.md', 'examples/README.md'];

test('rca screens quote the fixture header and keep to the 40-line budget', () => {
  for (const [name, path] of SCREENS) {
    const issue = read(`fixtures/${name}/get_issue.yaml.txt`);
    const lines = read(path).split('\n');
    assert.equal(lines[0], `${field(issue, 'title')} - ${field(issue, 'subtitle')}`, path);
    const signals = [...issue.matchAll(/^ {2}- (SIGNAL_\w+)$/gm)].map((m) => m[1]).join(', ');
    assert.equal(lines[1], `${field(issue, 'errorType')} | ${signals} | first ${field(issue, 'firstSeenVersion')} | last ${field(issue, 'lastSeenVersion')}`, path);
    assert.ok(lines.length <= 40, `${path}: ${lines.length} lines`);
  }
});

test('every event and breadcrumb an example cites exists in its fixture', () => {
  for (const [name, path] of [...SCREENS, ['android-null-pointer', 'examples/rca-android-null-pointer/report.md']]) {
    const events = read(`fixtures/${name}/list_events.yaml.txt`);
    const text = read(path);
    const cited = [...text.matchAll(/\[event:([0-9a-f]{32})\]/g)].map((m) => m[1]);
    assert.ok(cited.length > 0, path);
    for (const id of cited) assert.ok(events.includes(`eventId: ${id}`), `${path}: unknown event ${id}`);
    for (const [, time] of text.matchAll(/\[crumb:([^\]]+)\]/g)) assert.ok(events.includes(`[${time}]`), `${path}: unknown crumb ${time}`);
  }
});

test('the saved report keeps the keys fix parses, and they match the fixture', () => {
  const report = read('examples/rca-android-null-pointer/report.md');
  const events = read('fixtures/android-null-pointer/list_events.yaml.txt');
  const issue = read('fixtures/android-null-pointer/get_issue.yaml.txt');
  const blamed = /^Blamed exception \(([0-9a-f]{32})\): `(.+)`$/m.exec(report);
  assert.ok(blamed, 'Blamed exception line');
  assert.equal(blamed[1], field(issue, 'sampleEvent').split('/').pop());
  assert.ok(events.includes(`    ${blamed[2]}\n`), 'exception line is the fixture exception');
  assert.match(report, /\| chosen: .* \| found \| /);
  assert.match(report, /^Medium - /m);
  assert.match(report, /boundary [0-9a-f]{40} \(toVersion, fromVersion\)/);
  for (const heading of ['Issue', 'Sampled events', 'Root cause', 'Evidence', 'Frames', 'Candidate commits', 'Git commands run', 'Breadcrumb timeline', 'Confidence', 'Limits', 'Next step']) {
    assert.ok(report.includes(`\n## ${heading}\n`), heading);
  }
});

test('the next step only offers fix for a found, High or Medium result', () => {
  assert.match(read('examples/rca-android-null-pointer/screen.md'), /Next: Save the report, then run `\/crashpilot:fix a7c3e91b5d2f4086b1e4c7a90d3f5b28`\./);
  assert.ok(!/crashpilot:fix/.test(read('examples/rca-android-obfuscated/screen.md')));
});

test('triage rows.json is the current output of triage-score.js on input.json', () => {
  const fresh = execFileSync('node', [new URL('../scripts/triage-score.js', import.meta.url).pathname, new URL('../examples/triage/input.json', import.meta.url).pathname], { encoding: 'utf8' });
  assert.deepEqual(JSON.parse(read('examples/triage/rows.json')), JSON.parse(fresh));
});

test('triage table lists the rows in the script order with the script priority, users and share', () => {
  const { rows } = JSON.parse(read('examples/triage/rows.json'));
  const body = read('examples/triage/table.md').split('\n').filter((line) => /^\| P\d /.test(line));
  assert.equal(body.length, rows.length);
  body.forEach((line, i) => {
    const cells = line.split(' | ').map((cell) => cell.replace(/^\| /, '').replace(/ \|$/, ''));
    const { id, priority, blastRadius: b, confidence } = rows[i];
    assert.equal(cells[0], priority);
    assert.ok(cells[1].startsWith(`\`${id}\``));
    assert.equal(cells[2], String(b.impactedUsers));
    assert.equal(cells[3], `${(b.usersShare * 100).toFixed(1)}%`);
    assert.equal(cells[4], b.regression ? 'yes' : 'no');
    assert.equal(cells[5], b.acceleration === null ? 'n/a' : b.acceleration ? 'yes' : 'no');
    assert.equal(cells[6], b.criticalFlow ?? '–');
    assert.ok(cells[7].startsWith(confidence.level));
  });
});

test('examples carry no unredacted personal data', () => {
  for (const path of EXAMPLE_FILES) {
    const { text } = redactText(read(path));
    assert.equal(text, read(path), path);
  }
});
