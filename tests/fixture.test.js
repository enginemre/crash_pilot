import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listFixtures, showFixture, TOOLS } from '../scripts/fixture.js';
import { redactText } from '../scripts/lib/redact-core.js';

const SCRIPT = new URL('../scripts/fixture.js', import.meta.url).pathname;
const FIXTURES = new URL('../fixtures/', import.meta.url).pathname;
const run = (...args) => spawnSync('node', [SCRIPT, ...args], { encoding: 'utf8' });
const raw = (name, tool) => readFileSync(join(FIXTURES, name, `${tool}.yaml.txt`), 'utf8');
const field = (text, key) => new RegExp(`^${key}: (.+)$`, 'm').exec(text)?.[1].trim();

test('the three Android fixtures are bundled and listed', () => {
  assert.deepEqual(listFixtures(), ['android-illegal-state', 'android-null-pointer', 'android-obfuscated']);
  assert.equal(run('list').stdout, 'android-illegal-state\nandroid-null-pointer\nandroid-obfuscated\n');
});

test('each fixture is one consistent issue: events belong to it and its sample event is among them', () => {
  for (const name of listFixtures()) {
    const issue = raw(name, 'get_issue');
    const events = raw(name, 'list_events');
    const id = field(issue, 'id');
    assert.match(id, /^[0-9a-f]{32}$/, name);
    const names = [...events.matchAll(/^- name: (.+)$/gm)].map((m) => m[1]);
    assert.ok(names.length >= 1 && names.length <= 3, `${name}: 1 to 3 events`);
    assert.equal(names[0], field(issue, 'sampleEvent'), `${name}: sample event comes first`);
    for (const match of events.matchAll(/^ {4}id: (\S+)$/gm)) assert.equal(match[1], id, name);
    assert.ok(/^ {2}blameFrame:$/m.test(events) && /^ {2}exceptions: \|-$/m.test(events), name);
    assert.ok(field(issue, 'uri').includes('/app/android:com.example.crashpilot/'), name);
  }
});

test('fixtures hold synthetic values only: example package, placeholder project, no contact data', () => {
  for (const name of listFixtures()) {
    for (const tool of TOOLS) {
      const text = raw(name, tool);
      for (const id of text.matchAll(/projects\/(\d+)\/apps\/1:(\d+):/g)) assert.equal(id[1], '123456789012', name);
      assert.ok(!/@|https?:\/\/(?!console\.firebase\.google\.com\/project\/crashpilot-synthetic\/)/.test(text), `${name}/${tool}: no email or foreign URL`);
      assert.ok(!/\bcom\.(?!example\.crashpilot|android|google\.android)[a-z]+\.[a-z]+/.test(text.replace(/java\.lang/g, '')), `${name}/${tool}: foreign package`);
    }
  }
});

test('shown output is redacted like a real Crashlytics result: only the installation uuid changes', () => {
  for (const name of listFixtures()) {
    const shown = showFixture(name, 'list_events');
    const original = raw(name, 'list_events');
    const changed = original.split('\n').map((line, i) => [line, shown.split('\n')[i]]).filter(([a, b]) => a !== b);
    assert.ok(changed.length >= 1, `${name}: uuid is masked`);
    for (const [before] of changed) assert.match(before, /installationUuid:/, name);
    assert.equal(redactText(shown).text, shown, `${name}: output is stable under redaction`);
  }
});

test('the obfuscated fixture trips the guardrail signature; the others carry a mappable in-app frame', () => {
  assert.match(raw('android-obfuscated', 'list_events'), /at a\.b\.c\.d\(SourceFile:12\)/);
  assert.match(raw('android-illegal-state', 'list_events'), /CartViewModel\.kt:142/);
  assert.match(raw('android-null-pointer', 'list_events'), /ProfileViewModel\.kt:64/);
});

test('show prints the fixture and exits 0', () => {
  const result = run('show', 'android-null-pointer', 'get_issue');
  assert.equal(result.status, 0);
  assert.ok(result.stdout.startsWith('id: a7c3e91b5d2f4086b1e4c7a90d3f5b28\n'));
});

test('an unknown fixture exits 1 with a fixed line that names the available fixtures', () => {
  const result = run('show', 'no-such-fixture', 'get_issue');
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, 'crashpilot-fixture: unknown fixture; available: android-illegal-state, android-null-pointer, android-obfuscated\n');
});

test('bad usage exits 2 and a hostile name never reaches the file system', () => {
  for (const args of [[], ['show'], ['show', 'android-null-pointer'], ['show', 'android-null-pointer', 'batch_get_events'], ['show', '../tests', 'get_issue'], ['show', 'Android-Null-Pointer', 'get_issue'], ['show', '-x', 'get_issue'], ['list', 'extra'], ['bogus']]) {
    const result = run(...args);
    assert.equal(result.status, 2, args.join(' '));
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^crashpilot-fixture: usage: /);
  }
});

test('a directory missing one payload is not a fixture', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cp-fixture-'));
  try {
    mkdirSync(join(dir, 'half'));
    writeFileSync(join(dir, 'half', 'get_issue.yaml.txt'), 'id: x\n');
    assert.deepEqual(listFixtures(dir), []);
    assert.throws(() => showFixture('half', 'get_issue', dir), /unknown fixture; available: none/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('rca skill: fixture mode is wired, read-only and still within the length budget', () => {
  const skill = readFileSync(new URL('../skills/rca/SKILL.md', import.meta.url), 'utf8');
  const allowed = /^allowed-tools: (.+)$/m.exec(skill)[1];
  assert.ok(allowed.includes('scripts/fixture.js'));
  assert.match(skill, /argument-hint: .*--fixture <name>/);
  for (const tool of TOOLS) assert.ok(skill.includes(`fixture.js" show '<fixture>' ${tool}`), tool);
  for (const [, script] of skill.matchAll(/\$\{CLAUDE_PLUGIN_ROOT\}\/scripts\/([a-z-]+\.js)/g)) assert.ok(existsSync(new URL(`../scripts/${script}`, import.meta.url)), script);
  assert.ok(skill.split('\n').length < 300);
});
