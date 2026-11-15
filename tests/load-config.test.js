import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../scripts/lib/load-config.js';

function projectWith(t, content) {
  const dir = mkdtempSync(join(tmpdir(), 'crashpilot-config-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  if (content !== undefined) writeFileSync(join(dir, '.crashpilot.json'), content);
  return dir;
}

test('loads a valid config without warnings', (t) => {
  const config = {
    defaultFlavor: 'prod',
    criticalFlows: ['checkout', 'login'],
    testing: { framework: 'junit4', mockingLibrary: 'mockk', testCommand: './gradlew test', testDirectory: 'app/src/test' },
    apps: { android: 'com.example.app', ios: 'com.example.ios' },
  };
  const result = loadConfig(projectWith(t, JSON.stringify(config)));
  assert.deepEqual(result, { config, warnings: [] });
});

test('warns about unknown keys and keeps valid ones', (t) => {
  const raw = JSON.stringify({ defaultFlavor: 'prod', color: 'red', testing: { framework: 'x', speed: 1 }, apps: { web: 'a' } });
  const { config, warnings } = loadConfig(projectWith(t, raw));
  assert.deepEqual(config, { defaultFlavor: 'prod', testing: { framework: 'x' }, apps: {} });
  assert.deepEqual(warnings, [
    '.crashpilot.json: unknown key "color"',
    '.crashpilot.json: unknown key "testing.speed"',
    '.crashpilot.json: unknown key "apps.web"',
  ]);
});

test('drops keys with a wrong type and warns', (t) => {
  const raw = JSON.stringify({ defaultFlavor: 3, criticalFlows: ['a', 2], testing: 'junit', apps: { android: 1, ios: 'i' } });
  const { config, warnings } = loadConfig(projectWith(t, raw));
  assert.deepEqual(config, { apps: { ios: 'i' } });
  assert.deepEqual(warnings, [
    '.crashpilot.json: "defaultFlavor" must be a string',
    '.crashpilot.json: "criticalFlows" must be an array of strings',
    '.crashpilot.json: "testing" must be an object',
    '.crashpilot.json: "apps.android" must be a string',
  ]);
});

test('returns null config and a warning for invalid JSON', (t) => {
  const { config, warnings } = loadConfig(projectWith(t, '{ nope'));
  assert.equal(config, null);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /^\.crashpilot\.json: invalid JSON \(.+\)$/);
});

test('returns null config and no warning when the file is missing', (t) => {
  assert.deepEqual(loadConfig(projectWith(t)), { config: null, warnings: [] });
});

test('rejects a non-object top level', (t) => {
  const { config, warnings } = loadConfig(projectWith(t, '[1]'));
  assert.equal(config, null);
  assert.deepEqual(warnings, ['.crashpilot.json: "(root)" must be an object']);
});
