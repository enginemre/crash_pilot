import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { listFixtures } from '../scripts/fixture.js';

const EVALS = new URL('../evals/', import.meta.url);
const cases = readdirSync(EVALS).filter((name) => name !== 'results' && statSync(new URL(name, EVALS)).isDirectory());
const read = (path) => readFileSync(new URL(path, EVALS), 'utf8');
const frontmatter = (text) => {
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
  assert.ok(match, 'frontmatter');
  return { fields: Object.fromEntries(match[1].split('\n').map((line) => [line.slice(0, line.indexOf(':')), line.slice(line.indexOf(':') + 1).trim()])), body: match[2].trim() };
};

test('five cases exist', () => assert.equal(cases.length, 5));

test('each prompt is one /crashpilot:rca turn that needs no Firebase account', () => {
  for (const name of cases) {
    const { fields, body } = frontmatter(read(`${name}/prompt.md`));
    assert.match(fields.max_turns, /^\d+$/, name);
    assert.ok(Number(fields.max_turns) <= 30, name);
    assert.ok(fields.allowed_tools.includes('Skill'), name);
    assert.ok(!/mcp__|crashlytics_/.test(fields.allowed_tools), `${name}: no MCP tool is granted`);
    assert.match(body, /\/crashpilot:rca --fixture [a-z0-9-]+/, name);
    const fixture = /--fixture ([a-z0-9-]+)/.exec(body)[1];
    if (name !== 'rca-fixture-unknown-name') assert.ok(listFixtures().includes(fixture), `${name}: ${fixture}`);
  }
});

test('each case has llm graders with a weight and a concrete criterion', () => {
  for (const name of cases) {
    const graders = readdirSync(new URL(`${name}/graders/`, EVALS)).filter((file) => file.endsWith('.md'));
    assert.ok(graders.length >= 1, name);
    for (const file of graders) {
      const { fields, body } = frontmatter(read(`${name}/graders/${file}`));
      assert.equal(fields.type, 'llm', `${name}/${file}`);
      assert.match(fields.weight, /^[1-9]\d*$/, `${name}/${file}`);
      assert.ok(body.length > 40, `${name}/${file}`);
    }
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
