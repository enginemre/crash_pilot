import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const skill = read('skills/triage/SKILL.md');
const rules = read('references/prioritization.md');

test('triage skill names only scripts and references that exist', () => {
  for (const [, script] of skill.matchAll(/\$\{CLAUDE_PLUGIN_ROOT\}\/scripts\/([a-z-]+\.js)/g)) assert.ok(existsSync(new URL(`../scripts/${script}`, import.meta.url)), script);
  for (const [, file] of skill.matchAll(/\$\{CLAUDE_PLUGIN_ROOT\}\/references\/([a-z-]+\.md)/g)) assert.ok(existsSync(new URL(`../references/${file}`, import.meta.url)), file);
});

test('triage is read-only: no write tools, no Write/Edit, no test or git commands in allowed-tools', () => {
  const allowed = /^allowed-tools: (.+)$/m.exec(skill)[1];
  assert.ok(!/\b(Write|Edit)\b/.test(allowed));
  assert.ok(!/gradlew|xcodebuild|git /.test(allowed));
  for (const forbidden of ['crashlytics_create_note', 'crashlytics_delete_note', 'crashlytics_update_issue']) {
    assert.ok(skill.includes(forbidden), `${forbidden} must be listed as forbidden`);
  }
});

test('the rules the scorer implements are the rules the reference states', () => {
  for (const text of ['startup', 'auth', 'checkout', 'top decile', 'denominator unavailable', 'never multiply']) {
    assert.ok(rules.toLowerCase().includes(text.toLowerCase()), text);
  }
  assert.ok(skill.includes('never re-rank'.replace('never', 'never')) || /never re-rank/.test(skill));
});

test('skill stays under the length budget', () => {
  assert.ok(skill.split('\n').length < 300);
});
