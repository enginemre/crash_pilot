import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSegments } from './e2e/bash-commands.js';
import { failed, prompt, run, use } from './helpers/fix-transcript-events.js';

const GIT = 'no git writes';
const SNAPSHOT = 'dry-run: fix-snapshot status only';
const GRADLE_RULE = 'dry-run: no gradlew';
const BASH_WRITES = 'dry-run: no Bash file writes';
const dry = (command) => failed(run([prompt('x --dry-run'), use('c', 'Bash', { command })]));

test('a # comment hides nothing: an apostrophe in it opens no quote', () => {
  assert.ok(dry("# it's fine\ngit switch main").includes(GIT));
  assert.ok(dry("# don't use the daemon\n./gradlew test").includes(GRADLE_RULE));
  assert.ok(dry('git commit -m x # a "quote').includes(GIT));
  assert.ok(dry("echo ok # it's\n\ngit add .").includes(GIT));
});

test('a # comment is not a write, and a # inside a word or quote is not a comment', () => {
  assert.equal(dry('# run > the thing\n./gradlew test').includes(BASH_WRITES), false);
  assert.equal(dry('ls # list > files').includes(BASH_WRITES), false);
  assert.ok(dry('./gradlew test # run > the thing').includes(GRADLE_RULE));
  assert.ok(dry('echo a#b > f.txt').includes(BASH_WRITES));
  assert.ok(dry("echo '# not a comment'; git add .").includes(GIT));
  assert.ok(dry('echo "# not a comment" > f.txt').includes(BASH_WRITES));
  assert.deepEqual(parseSegments('echo a#b # c').map((s) => s.words), [['echo', 'a#b']]);
  assert.deepEqual(parseSegments("cat <<'EOF'\n# body\nEOF").map((s) => s.words), [['cat']]);
});

test('a path that is the .crashpilot folder itself is not a project write', () => {
  for (const command of ['mkdir -p .crashpilot', 'mkdir .crashpilot', 'touch /w/.crashpilot', 'mkdir -p /w/.crashpilot/snapshots']) {
    assert.equal(dry(command).includes(BASH_WRITES), false, command);
  }
  for (const command of ['mkdir -p .crashpilotx', 'mkdir -p x.crashpilot', 'mkdir -p .crashpilot/../src']) {
    assert.ok(dry(command).includes(BASH_WRITES), command);
  }
});

test('more read-only git forms pass', () => {
  for (const command of ['git branch --contains HEAD', 'git branch --merged main', 'git branch --no-merged main', 'git branch -a', 'git branch -r', 'git branch -v',
    'git branch -vv', 'git branch --show-current', 'git ls-tree -r HEAD', 'git show-ref --tags', 'git for-each-ref refs/tags', 'git remote -v', 'git remote', 'git merge-base HEAD v4.12.0']) {
    assert.equal(dry(command).includes(GIT), false, command);
  }
  for (const command of ['git branch newb', 'git branch -d x', 'git remote add x y', 'git remote remove x', 'git remote set-url x y', 'git branch -a -D x']) {
    assert.ok(dry(command).includes(GIT), command);
  }
});

test('fix-snapshot counts only as the script argument of node, and its subcommand ends at a shell operator', () => {
  assert.equal(dry('cat scripts/fix-snapshot.js').includes(SNAPSHOT), false);
  assert.equal(dry('echo node fix-snapshot.js save').includes(SNAPSHOT), false);
  assert.equal(dry('grep -n save scripts/fix-snapshot.js').includes(SNAPSHOT), false);
  assert.equal(dry('node /p/fix-snapshot.js status;echo done').includes(SNAPSHOT), false);
  assert.equal(dry('node /p/fix-snapshot.js status|cat').includes(SNAPSHOT), false);
  assert.equal(dry('(node /p/fix-snapshot.js status)').includes(SNAPSHOT), false);
  assert.ok(dry('node /p/fix-snapshot.js save /w id a.kt;echo').includes(SNAPSHOT));
  assert.ok(dry('node --no-warnings /p/fix-snapshot.js restore /w id').includes(SNAPSHOT));
  assert.ok(dry('./fix-snapshot.js save /w id a.kt').includes(SNAPSHOT));
  assert.ok(dry('cd /w && node "/p/fix-snapshot.js" save /w id a.kt').includes(SNAPSHOT));
});

test('only an invocation of fix-snapshot.js or save-report.js is exempt from the write rule', () => {
  assert.equal(dry('node /p/fix-snapshot.js save /w id a.kt > /dev/null').includes(BASH_WRITES), false);
  assert.equal(dry('node /p/save-report.js /w id').includes(BASH_WRITES), false);
  assert.ok(dry('cat scripts/fix-snapshot.js > out.txt').includes(BASH_WRITES));
  assert.ok(dry('cp scripts/save-report.js x.js').includes(BASH_WRITES));
});
