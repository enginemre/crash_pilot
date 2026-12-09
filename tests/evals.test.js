import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listFixtures } from '../scripts/fixture.js';

const EVALS = new URL('../evals/', import.meta.url);
const cases = readdirSync(EVALS).filter((name) => name !== 'results' && statSync(new URL(name, EVALS)).isDirectory());
const read = (path) => readFileSync(new URL(path, EVALS), 'utf8');
const frontmatter = (text) => {
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
  assert.ok(match, 'frontmatter');
  return { fields: Object.fromEntries(match[1].split('\n').map((line) => [line.slice(0, line.indexOf(':')), unquote(line.slice(line.indexOf(':') + 1).trim())])), body: match[2].trim() };
};
const unquote = (value) => (/^'.*'$|^".*"$/.test(value) ? value.slice(1, -1) : value);
const DRY_RUN_CASE = 'fix-dry-run-guard';
const REDACTION_CASE = 'rca-fixture-redaction';
const DEMO_ISSUE = '5f2c9a7d3e1b4c6a8f0e2d4b6a8c0e1f';
const graderFiles = (name) => readdirSync(new URL(`${name}/graders/`, EVALS)).filter((file) => file.endsWith('.md'));
const graders = (name) => graderFiles(name).map((file) => ({ file, ...frontmatter(read(`${name}/graders/${file}`)) }));

test('seven cases exist', () => assert.equal(cases.length, 7));

test('each prompt is one /crashpilot turn that needs no Firebase account', () => {
  for (const name of cases) {
    const { fields, body } = frontmatter(read(`${name}/prompt.md`));
    assert.match(fields.max_turns, /^\d+$/, name);
    assert.ok(Number(fields.max_turns) <= 30, name);
    assert.ok(fields.allowed_tools.includes('Skill'), name);
    assert.ok(!/mcp__|crashlytics_/.test(fields.allowed_tools), `${name}: no MCP tool is granted`);
    if (name === DRY_RUN_CASE) {
      assert.match(body, new RegExp(`/crashpilot:fix ${DEMO_ISSUE} --dry-run`), name);
      continue;
    }
    assert.match(body, /\/crashpilot:rca --fixture [a-z0-9-]+/, name);
    const fixture = /--fixture ([a-z0-9-]+)/.exec(body)[1];
    if (name !== 'rca-fixture-unknown-name') assert.ok(listFixtures().includes(fixture), `${name}: ${fixture}`);
  }
});

test('each grader is an llm grader with a weight and a criterion, a regex grader, or a tool_used grader', () => {
  for (const name of cases) {
    assert.ok(graderFiles(name).length >= 1, name);
    for (const { file, fields, body } of graders(name)) {
      const where = `${name}/${file}`;
      if (fields.type === 'llm') {
        assert.match(fields.weight, /^[1-9]\d*$/, where);
        assert.ok(body.length > 40, where);
      } else if (fields.type === 'regex') {
        assert.ok(fields.pattern, where);
        assert.match(fields.match, /^(contains|not_contains|count:\d+)$/, where);
      } else {
        assert.equal(fields.type, 'tool_used', where);
        assert.ok(fields.tool, where);
      }
    }
  }
});

const findGrader = (name, predicate) => graders(name).find(({ fields }) => predicate(fields));

test('the dry-run guard forbids writes and Gradle runs and expects the dry-run screen', () => {
  for (const tool of ['Write', 'Edit']) {
    assert.ok(findGrader(DRY_RUN_CASE, (f) => f.type === 'tool_used' && f.tool === tool && f.min === '0' && f.max === '0' && !f.input_match), tool);
  }
  assert.ok(findGrader(DRY_RUN_CASE, (f) => f.type === 'tool_used' && f.tool === 'Bash' && f.input_match === 'gradlew' && f.max === '0'), 'Bash gradlew');
  for (const text of ['PROVISIONAL — red not yet observed', 'nothing written']) {
    assert.ok(findGrader(DRY_RUN_CASE, (f) => f.type === 'regex' && f.match === 'contains' && f.pattern.includes(text)), text);
  }
});

test('the redaction case forbids every installationUuid of the fixture', () => {
  const events = readFileSync(new URL('../fixtures/android-null-pointer/list_events.yaml.txt', import.meta.url), 'utf8');
  const uuids = [...events.matchAll(/installationUuid: (\S+)/g)].map((m) => m[1]);
  assert.ok(uuids.length >= 1);
  for (const uuid of uuids) {
    assert.ok(findGrader(REDACTION_CASE, (f) => f.type === 'regex' && f.match === 'not_contains' && f.pattern === uuid && f.target === 'trace'), uuid);
  }
});

test('the dry-run scaffold builds the demo with a saved report, offline, in an empty workspace', () => {
  const work = mkdtempSync(join(tmpdir(), 'eval-scaffold-'));
  try {
    const script = fileURLToPath(new URL(`${DRY_RUN_CASE}/scaffold.sh`, EVALS));
    const run = spawnSync('bash', [script], { cwd: work, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: work, TMPDIR: tmpdir(), TERM: 'dumb' } });
    assert.equal(run.status, 0, run.stderr);
    assert.ok(existsSync(join(work, 'gradlew')));
    assert.ok(existsSync(join(work, '.crashpilot', 'reports', `${DEMO_ISSUE}.md`)));
    assert.match(read(`${DRY_RUN_CASE}/case.yaml`), /^schema_version: "1\.1"\nname: fix-dry-run-guard\ncontext:\n {2}scaffold_script: scaffold\.sh$/m);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('the unknown-fixture case really uses a name that is not bundled', () => {
  assert.ok(!listFixtures().includes('no-such-fixture'));
});

test('the readme lists every case and results stay out of git', () => {
  const readme = read('README.md');
  for (const name of cases) assert.ok(readme.includes(`\`${name}\``), name);
  assert.ok(readFileSync(new URL('../.gitignore', import.meta.url), 'utf8').split('\n').includes('evals/results/'));
});
