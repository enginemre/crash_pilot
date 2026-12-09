import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { assertDocFrontmatter } from './helpers/frontmatter.js';

const repoPath = (path) => new URL(`../${path}`, import.meta.url);
const readRepo = (path) => readFileSync(repoPath(path), 'utf8');
const WORKFLOWS = ['ci.yml', 'evals.yml', 'codeql.yml'];
// Matched as the whole YAML value or the whole markdown autolink, so another host cannot wrap it.
const ADVISORIES_URL = String.raw`https:\/\/github\.com\/enginemre\/crash_pilot\/security\/advisories\/new`;
const ADVISORIES_YAML_VALUE = new RegExp(String.raw`^\s+url: ${ADVISORIES_URL}$`, 'm');
const ADVISORIES_AUTOLINK = new RegExp(String.raw`<${ADVISORIES_URL}>`);
const DATA_CHECKBOX = 'I removed real user data, app ids and crash payloads from this report.';
const DOCS = { 'docs/SECURITY.md': 'reference', 'docs/CONTRIBUTING.md': 'how-to', 'docs/CHANGELOG.md': 'reference' };
const FILES = [
  ...WORKFLOWS.map((name) => `.github/workflows/${name}`), '.github/dependabot.yml',
  '.github/ISSUE_TEMPLATE/bug_report.yml', '.github/ISSUE_TEMPLATE/feature_request.yml', '.github/ISSUE_TEMPLATE/config.yml',
  '.github/pull_request_template.md', ...Object.keys(DOCS),
];

const readmeKnownLimits = () => {
  const section = /^## Known limits\n([\s\S]*?)\n## /m.exec(readRepo('README.md'));
  assert.ok(section, 'README has a Known limits section');
  return section[1].split('\n').filter((line) => line.startsWith('- '));
};

test('every OSS pack file exists', () => {
  for (const path of FILES) assert.ok(existsSync(repoPath(path)), path);
});

test('workflows pin every action to a full commit SHA with its tag and set top-level permissions', () => {
  assert.deepEqual(readdirSync(repoPath('.github/workflows')).sort(), [...WORKFLOWS].sort());
  for (const name of WORKFLOWS) {
    const text = readRepo(`.github/workflows/${name}`);
    const uses = text.split('\n').filter((line) => /^\s*-?\s*uses:/.test(line));
    assert.ok(uses.length >= 1, name);
    for (const line of uses) assert.match(line, /uses: [\w./-]+@[0-9a-f]{40} # v\d/, `${name}: ${line.trim()}`);
    assert.match(text, /^permissions:/m, `${name} has top-level permissions`);
  }
});

test('ci runs the suite on node 20 to 26 and validates the plugin with a pinned CLI', () => {
  const ci = readRepo('.github/workflows/ci.yml');
  for (const version of ['20', '22', '24', '26']) assert.match(ci, new RegExp(`\\b${version}\\b`), `node ${version}`);
  assert.match(ci, /macos-latest/);
  assert.match(ci, /run: npm test$/m);
  assert.match(ci, /run: claude plugin validate \. --strict$/m);
  assert.match(ci, /npm install -g @anthropic-ai\/claude-code@\d+\.\d+\.\d+$/m);
});

test('evals run only on demand, with the scaffold, a threshold and the same pinned CLI', () => {
  const evals = readRepo('.github/workflows/evals.yml');
  const on = /^on:\n((?: .*\n)+)/m.exec(evals);
  assert.ok(on, 'evals.yml has an on: block');
  assert.equal(on[1].trim(), 'workflow_dispatch:');
  assert.match(evals, /claude plugin eval \. .*--scaffold/);
  assert.match(evals, /--threshold 0\.8/);
  assert.match(evals, /--max-cost-usd \d+/);
  assert.match(evals, /ANTHROPIC_API_KEY: \$\{\{ secrets\.ANTHROPIC_API_KEY \}\}/);
  const pin = (text) => /@anthropic-ai\/claude-code@(\d+\.\d+\.\d+)/.exec(text)?.[1];
  assert.equal(pin(evals), pin(readRepo('.github/workflows/ci.yml')));
});

test('codeql scans actions and javascript, and dependabot updates github-actions', () => {
  const codeql = readRepo('.github/workflows/codeql.yml');
  for (const language of ['actions', 'javascript-typescript']) assert.ok(codeql.includes(language), language);
  assert.match(codeql, /security-events: write/);
  assert.match(codeql, /schedule:/);
  const dependabot = readRepo('.github/dependabot.yml');
  assert.match(dependabot, /^version: 2$/m);
  assert.match(dependabot, /package-ecosystem: "?github-actions"?/);
  assert.match(dependabot, /interval: "?weekly"?/);
});

test('issue templates ask for scrubbed data and route vulnerabilities to private advisories', () => {
  const bug = readRepo('.github/ISSUE_TEMPLATE/bug_report.yml');
  assert.ok(bug.includes(DATA_CHECKBOX), 'data checkbox');
  assert.match(bug, /required: true/);
  const config = readRepo('.github/ISSUE_TEMPLATE/config.yml');
  assert.match(config, /^blank_issues_enabled: false$/m);
  assert.match(config, ADVISORIES_YAML_VALUE);
});

test('SECURITY, CONTRIBUTING and CHANGELOG follow the doc standard and are linked', () => {
  const index = readRepo('docs/index.md');
  for (const [path, kind] of Object.entries(DOCS)) {
    assertDocFrontmatter(path, readRepo(path), kind);
    assert.ok(index.includes(`(${path.slice('docs/'.length)})`), `docs/index.md links ${path}`);
  }
  const security = readRepo('docs/SECURITY.md');
  assert.match(security, ADVISORIES_AUTOLINK);
  assert.match(security, /0\.1\.x/);
  const readme = readRepo('README.md');
  for (const path of ['docs/CONTRIBUTING.md', 'docs/SECURITY.md']) assert.ok(readme.includes(`(${path})`), `README links ${path}`);
});

test('the changelog has the 0.1.0 section and repeats the README known limits verbatim', () => {
  const changelog = readRepo('docs/CHANGELOG.md');
  assert.match(changelog, /^## \[0\.1\.0\] - Unreleased$/m);
  const bullets = readmeKnownLimits();
  assert.equal(bullets.length, 4);
  for (const bullet of bullets) assert.ok(changelog.includes(bullet), bullet);
});
