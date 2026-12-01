import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { walkFiles } from '../scripts/lib/walk.js';
import { discoverXcode } from '../scripts/lib/discover-xcode.js';
import { discover } from '../scripts/discovery.js';

const fixture = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'projects', 'ios-xcode-targets');
const tempDirs = [];
after(() => tempDirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function run(root) {
  const files = walkFiles(root);
  const containers = files
    .filter((file) => file.endsWith('.xcodeproj/project.pbxproj'))
    .map((file) => ({ kind: 'project', path: dirname(file) }));
  return discoverXcode(root, files, containers);
}

test('synchronized project: targets with product types, folders and the shared scheme testable', () => {
  const [project] = run(join(fixture, 'synced')).containers;
  assert.equal(project.path, 'DemoShop.xcodeproj');
  assert.deepEqual(project.targets.map((t) => [t.name, t.productType, t.sources]), [
    ['DemoShop', 'app', 'synchronized'],
    ['DemoShopTests', 'unit-test', 'synchronized'],
  ]);
  assert.deepEqual(project.targets[1].synchronizedFolders, [{ path: 'DemoShopTests', excludedFiles: [] }]);
  assert.deepEqual(project.schemes, [{ name: 'DemoShop', testables: [{ target: 'DemoShopTests', project: 'DemoShop.xcodeproj' }] }]);
});

test('classic-group project is reported as classic with no synchronized folders', () => {
  const [project] = run(join(fixture, 'classic')).containers;
  const tests = project.targets.find((t) => t.name === 'DemoShopTests');
  assert.equal(tests.sources, 'classic');
  assert.deepEqual(tests.synchronizedFolders, []);
});

function makeDir(files) {
  const root = mkdtempSync(join(tmpdir(), 'crashpilot-xcode-'));
  tempDirs.push(root);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

const SYNCED_WITH_EXCEPTIONS = `// !$*UTF8*$!
{
  objects = {
    G1 /* App */ = { isa = PBXFileSystemSynchronizedRootGroup; exceptions = ( E1 ); path = App; sourceTree = "<group>"; };
    E1 = { isa = PBXFileSystemSynchronizedBuildFileExceptionSet; membershipExceptions = ( Info.plist, "Odd Name.swift" ); target = T1; };
    T1 /* App */ = { isa = PBXNativeTarget; name = App; productType = "com.apple.product-type.application"; fileSystemSynchronizedGroups = ( G1 ); };
    T2 /* AppUITests */ = { isa = PBXNativeTarget; name = AppUITests; productType = "com.apple.product-type.bundle.ui-testing"; };
    T3 /* Kit */ = { isa = PBXNativeTarget; name = Kit; productType = "com.apple.product-type.framework"; };
  };
}
`;

test('membership exceptions are reported per target; ui-test and framework types map', () => {
  const root = makeDir({ 'App.xcodeproj/project.pbxproj': SYNCED_WITH_EXCEPTIONS });
  const [project] = run(root).containers;
  const byName = Object.fromEntries(project.targets.map((t) => [t.name, t]));
  assert.deepEqual(byName.App.synchronizedFolders, [{ path: 'App', excludedFiles: ['Info.plist', 'Odd Name.swift'] }]);
  assert.equal(byName.AppUITests.productType, 'ui-test');
  assert.equal(byName.Kit.productType, 'framework');
});

test('workspace lists its projects, skipping Pods; unparsable pbxproj has no targets', () => {
  const root = makeDir({
    'App.xcworkspace/contents.xcworkspacedata': '<Workspace><FileRef location = "group:App.xcodeproj"></FileRef><FileRef location = "group:Pods/Pods.xcodeproj"></FileRef></Workspace>',
    'App.xcodeproj/project.pbxproj': 'not a plist {{{',
  });
  const files = walkFiles(root);
  const result = discoverXcode(root, files, [
    { kind: 'workspace', path: 'App.xcworkspace' },
    { kind: 'project', path: 'App.xcodeproj' },
  ]);
  assert.deepEqual(result.containers.find((c) => c.kind === 'workspace').projects, ['App.xcodeproj']);
  assert.deepEqual(result.containers.find((c) => c.kind === 'project').targets, []);
});

test('a skipped testable is not listed; user schemes are ignored', () => {
  const scheme = (skipped) => `<Scheme><TestAction><Testables><TestableReference skipped = "${skipped}"><BuildableReference BlueprintName = "AppTests" ReferencedContainer = "container:App.xcodeproj"></BuildableReference></TestableReference></Testables></TestAction></Scheme>`;
  const root = makeDir({
    'App.xcodeproj/project.pbxproj': SYNCED_WITH_EXCEPTIONS,
    'App.xcodeproj/xcshareddata/xcschemes/App.xcscheme': scheme('YES'),
    'App.xcodeproj/xcuserdata/me.xcuserdatad/xcschemes/Mine.xcscheme': scheme('NO'),
  });
  const [project] = run(root).containers;
  assert.deepEqual(project.schemes, [{ name: 'App', testables: [] }]);
});

test('discovery output exposes the result as `xcode` and leaves xcodeProjects unchanged', () => {
  const result = discover(join(fixture, 'synced'));
  assert.deepEqual(result.xcodeProjects, [{ kind: 'project', path: 'DemoShop.xcodeproj' }]);
  assert.equal(result.xcode[0].targets.length, 2);
});
