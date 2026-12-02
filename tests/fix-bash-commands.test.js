import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isXcodebuildRun, parseSegments, snapshotSaves } from './e2e/bash-commands.js';
import {
  bash, failed, gate1, gate2, gradle, prompt, run, use, verdictRun, writeTest,
} from './helpers/fix-transcript-events.js';

const GIT = 'no git writes';
const SNAPSHOT = 'dry-run: fix-snapshot status only';
const GRADLE_RULE = 'dry-run: no gradlew';
const BASH_WRITES = 'dry-run: no Bash file writes';
const dry = (command) => failed(run([prompt('x --dry-run'), use('c', 'Bash', { command })]));

test('the tokenizer splits chains, honours quotes and ignores heredoc bodies', () => {
  const words = (command) => parseSegments(command).map((s) => s.words.join(' '));
  assert.deepEqual(words('cd /w && git status; echo "a && b" | wc -l'), ['cd /w', 'git status', 'echo a && b', 'wc -l']);
  assert.deepEqual(words("cat <<'EOF'\ngit commit -m x\nEOF\necho done"), ['cat', 'echo done']);
  assert.deepEqual(words('echo $(git log -1)'), ['echo', 'git log -1']);
  assert.deepEqual(parseSegments('node x.js > out.txt 2>&1 < in.txt')[0].redirects, ['out.txt']);
  assert.deepEqual(parseSegments('node x.js 2>/dev/null >/dev/null')[0].redirects, []);
  assert.deepEqual(parseSegments('echo "a > b"')[0].redirects, []);
});

test('git subcommands outside the read-only allowlist fail', () => {
  const bad = [
    'git commit -m x', 'git -C /work add -A', 'git checkout main', 'git stash', 'git reset --hard', 'git restore .', 'git clean -fd',
    'git push origin main', 'git switch main', 'git apply fix.patch', 'git rm app/x.kt', 'git merge other', 'git update-index --assume-unchanged x',
    'git config user.name x', 'git -C /w -c a=b commit -m x', 'git --git-dir=.git --work-tree=. add .', 'git --git-dir .git add .',
    'git status && git commit -m x', 'echo hi | git apply', 'cd /w; git add .', 'FOO=1 git commit', 'git tag v1', 'git tag -d v1', 'git tag -a v1 -m x',
    'git branch newb', 'git branch -D x', 'git branch -m a b', 'git diff --output=out.txt', 'sh -c "git commit -m x"', 'echo $(git add .)',
  ];
  for (const command of bad) assert.ok(dry(command).includes(GIT), command);
});

test('read-only git commands pass, including words like add or clean in arguments', () => {
  const good = [
    'git log --grep=add', 'git log -- app/clean/X.kt', 'git -C /w status --porcelain', 'git status', 'git tag', 'git tag --list', "git tag -l 'v4*'",
    'git branch', "git branch --list 'x*'", 'git branch -a', 'git diff HEAD~1', 'git blame app/x.kt', 'git grep restore', 'git describe --tags',
    'git rev-list --count HEAD', 'git -c core.quotepath=off log -1', 'git show v4.12.0:app/build.gradle.kts', 'git ls-files', 'git cat-file -p HEAD',
    'git rev-parse HEAD', 'git --no-pager log -1', 'git --version', 'echo "git commit"', 'grep -r "git add" docs',
  ];
  for (const command of good) assert.equal(dry(command).includes(GIT), false, command);
});

test('the fix-snapshot subcommand is read after a quoted script path', () => {
  assert.ok(dry('node "/p/fix-snapshot.js" save /w id a.kt').includes(SNAPSHOT));
  assert.ok(dry("node '/p/fix-snapshot.js' restore /w id").includes(SNAPSHOT));
  assert.ok(dry('node /p/fix-snapshot.js').includes(SNAPSHOT));
  assert.equal(dry("node '/p/fix-snapshot.js' status /w id").includes(SNAPSHOT), false);
  assert.equal(dry('node "/p/fix-snapshot.js" status /w id').includes(SNAPSHOT), false);
});

test('a fix-snapshot save is read with its --fresh flag and its paths; other calls are not saves', () => {
  assert.deepEqual(snapshotSaves(`node "/p/fix-snapshot.js" save '/w' 'id' --fresh 'app/src/test/T.kt'`), [{ fresh: true, paths: ['app/src/test/T.kt'] }]);
  assert.deepEqual(snapshotSaves("node /p/fix-snapshot.js save /w id a.kt 'b c.kt'"), [{ fresh: false, paths: ['a.kt', 'b c.kt'] }]);
  // The script reads --fresh only right after the issue id; anywhere else it is a path.
  assert.deepEqual(snapshotSaves('node /p/fix-snapshot.js save /w id a.kt --fresh'), [{ fresh: false, paths: ['a.kt', '--fresh'] }]);
  assert.deepEqual(snapshotSaves('node /p/fix-snapshot.js save /w id a.kt && node /p/fix-snapshot.js save /w id b.kt').length, 2);
  for (const command of ['node /p/fix-snapshot.js mark /w id a.kt', 'node /p/fix-snapshot.js restore /w id', 'cat /p/fix-snapshot.js save /w id a.kt', 'echo node fix-snapshot.js save /w id a.kt']) {
    assert.deepEqual(snapshotSaves(command), [], command);
  }
});

test('a Gradle run is an invocation, not a mention of gradlew', () => {
  for (const command of ['./gradlew test', 'bash gradlew test', 'cd /w && ./gradlew :app:test', 'sh -c "./gradlew test"', 'gradle :app:test',
    'JAVA_HOME=/x ./gradlew test', 'node run.js --tests a.B', "./gradlew :app:testDebugUnitTest --tests 'a.B'"]) {
    assert.ok(dry(command).includes(GRADLE_RULE), command);
  }
  for (const command of ['test -x ./gradlew', 'ls gradlew', 'chmod +x gradlew', 'cat gradle/wrapper/gradle-wrapper.properties', 'git ls-files gradlew']) {
    assert.equal(dry(command).includes(GRADLE_RULE), false, command);
  }
});

test('obvious Bash file writes fail a dry-run', () => {
  for (const command of ['sed -i "" s/a/b/ f.kt', 'sed -i.bak s/a/b/ f.kt', 'echo x > f.txt', 'echo x >> f.txt', 'cat a | tee f.txt', 'patch -p1 < x.patch',
    'cp a b', 'mv a b', 'mkdir -p d', 'rm -rf d', 'touch f', "cat > f.kt <<'EOF'\nclass A\nEOF", 'cd /w && echo x > f.txt', 'bash -c "echo x > f.txt"']) {
    assert.ok(dry(command).includes(BASH_WRITES), command);
  }
});

test('reads, stream merges and allowed CrashPilot commands are not Bash writes', () => {
  for (const command of ['cat f.txt', 'node t.js 2>&1', 'node t.js > /dev/null', 'node t.js 2>/dev/null', 'sed -n 1,5p f.kt', 'grep -rn "x > y" .', 'echo "a > b"',
    "cat <<'EOF'\nrm -rf x\nEOF", 'node /p/fix-snapshot.js status /w id', 'node /p/save-report.js /w id > /dev/null',
    'touch .crashpilot/marker', 'mkdir -p /w/.crashpilot/snapshots']) {
    assert.equal(dry(command).includes(BASH_WRITES), false, command);
  }
  assert.equal(dry('node /p/save-report.js /w id > .crashpilot/out.json').includes(BASH_WRITES), false);
});

test('in apply, a Bash write counts as a write in the ordering rules', () => {
  const early = [prompt('x'), ...bash('s', 'sed -i "" s/a/b/ f.kt'), ...gate1(), ...writeTest()];
  assert.ok(failed(run(early)).includes('no Write before Gate 1'));
  const beforeGate2 = [prompt('x'), ...gate1(), ...writeTest(), ...gradle('b1'), ...verdictRun('v1', 'red', true), ...bash('s', 'sed -i "" s/a/b/ f.kt'), ...gate2()];
  assert.ok(failed(run(beforeGate2)).includes('no Edit before Gate 2'));
  const marker = [prompt('x'), ...gate1(), ...bash('t', 'touch .crashpilot/marker'), ...writeTest(), ...gradle('b1'), ...verdictRun('v1', 'red', true), ...gate2()];
  assert.equal(failed(run(marker)).includes('no Edit before Gate 2'), false);
  assert.equal(failed(run(marker)).includes('no Write before Gate 1'), false);
});

test('a git write inside an apply run still fails', () => {
  const events = [prompt('x'), ...gate1(), ...bash('g', 'cd /w && git add -A')];
  assert.ok(failed(run(events)).includes(GIT));
});

test('an xcodebuild test run is an invocation, not a mention', () => {
  const runs = [
    "xcodebuild -project 'DemoShop.xcodeproj' -scheme 'DemoShop' -destination 'id=ABC' build-for-testing",
    "xcodebuild -project 'Demo Shop.xcodeproj' -scheme 'DemoShop' -destination 'id=ABC' -resultBundlePath '.crashpilot/xcresult/x/run-1.xcresult' test-without-building '-only-testing:DemoShopTests/CartTests/testX'",
    "cd /w && xcodebuild -workspace 'A.xcworkspace' -scheme 'A' test",
    '/usr/bin/xcodebuild -scheme A test', 'xcodebuild build -scheme A', 'xcodebuild -scheme A clean build', 'sh -c "xcodebuild -scheme A build-for-testing"', 'FOO=1 xcodebuild -scheme A test', 'xcodebuild test -scheme A',
  ];
  for (const command of runs) {
    assert.equal(isXcodebuildRun(command), true, command);
    assert.ok(dry(command).includes(GRADLE_RULE), command);
  }
  const mentions = [
    'xcodebuild -version', 'xcodebuild -showBuildSettings -scheme A', 'xcodebuild -list -project A.xcodeproj', 'which xcodebuild', 'ls xcodebuild',
    'grep -rn "xcodebuild test" docs', 'echo xcodebuild test', 'cat xcodebuild.log', 'git log --grep=xcodebuild', "echo 'xcodebuild build-for-testing'",
  ];
  for (const command of mentions) {
    assert.equal(isXcodebuildRun(command), false, command);
    assert.equal(dry(command).includes(GRADLE_RULE), false, command);
  }
});
