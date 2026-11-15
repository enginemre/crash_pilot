import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { walkFiles } from '../scripts/lib/walk.js';
import { discoverIosApps, readPlistString } from '../scripts/lib/discover-ios.js';
import { MAX_READ_BYTES } from '../scripts/lib/read-capped.js';

const fixture = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'projects', 'ios-app');

function makeTempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'crashpilot-ios-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeTree(root, relPath, content) {
  const full = join(root, relPath);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
}

function plistXml(appId, bundleId) {
  return `<plist><dict><key>GOOGLE_APP_ID</key><string>${appId}</string><key>BUNDLE_ID</key><string>${bundleId}</string></dict></plist>`;
}

test('finds both plists with variants Prod and Staging', () => {
  const { apps, warnings } = discoverIosApps(fixture, walkFiles(fixture));
  assert.deepEqual(warnings, []);
  assert.deepEqual(apps, [
    {
      platform: 'ios',
      appId: '1:123456789012:ios:bbbb0000000000000001',
      bundleId: 'com.example.crashpilot',
      variant: 'Prod',
      configPath: 'App/Config/Prod/GoogleService-Info.plist',
    },
    {
      platform: 'ios',
      appId: '1:123456789012:ios:bbbb0000000000000002',
      bundleId: 'com.example.crashpilot.staging',
      variant: 'Staging',
      configPath: 'App/Config/Staging/GoogleService-Info.plist',
    },
  ]);
});

test('lists workspace and project, excluding the nested project.xcworkspace', () => {
  const { xcodeProjects } = discoverIosApps(fixture, walkFiles(fixture));
  assert.deepEqual(xcodeProjects, [
    { kind: 'project', path: 'App.xcodeproj' },
    { kind: 'workspace', path: 'App.xcworkspace' },
  ]);
});

test('variant is null for a single plist', (t) => {
  const root = makeTempDir(t);
  writeTree(root, 'GoogleService-Info.plist', plistXml('1:1:ios:a', 'com.example.one'));
  const { apps } = discoverIosApps(root, walkFiles(root));
  assert.equal(apps.length, 1);
  assert.equal(apps[0].variant, null);
});

test('warns on binary plist and continues', (t) => {
  const root = makeTempDir(t);
  writeTree(root, 'A/GoogleService-Info.plist', Buffer.from('bplist00\x00\x01'));
  writeTree(root, 'B/GoogleService-Info.plist', plistXml('1:1:ios:b', 'com.example.b'));
  const { apps, warnings } = discoverIosApps(root, walkFiles(root));
  assert.equal(apps.length, 1);
  assert.equal(apps[0].bundleId, 'com.example.b');
  assert.deepEqual(warnings, [
    'A/GoogleService-Info.plist: binary plist not supported; convert with `plutil -convert xml1`',
  ]);
});

test('warns when GOOGLE_APP_ID or BUNDLE_ID is missing', (t) => {
  const root = makeTempDir(t);
  writeTree(root, 'GoogleService-Info.plist', '<plist><dict><key>BUNDLE_ID</key><string>x.y</string></dict></plist>');
  const { apps, warnings } = discoverIosApps(root, walkFiles(root));
  assert.deepEqual(apps, []);
  assert.deepEqual(warnings, ['GoogleService-Info.plist: missing GOOGLE_APP_ID or BUNDLE_ID']);
});

test('readPlistString returns the value or null', () => {
  const xml = '<dict><key>K</key>\n\t<string>v</string></dict>';
  assert.equal(readPlistString(xml, 'K'), 'v');
  assert.equal(readPlistString(xml, 'Missing'), null);
});

test('reads a UTF-16LE plist with BOM', (t) => {
  const root = makeTempDir(t);
  const body = Buffer.from(plistXml('1:1:ios:u', 'com.example.u'), 'utf16le');
  writeTree(root, 'GoogleService-Info.plist', Buffer.concat([Buffer.from([0xff, 0xfe]), body]));
  const { apps, warnings } = discoverIosApps(root, walkFiles(root));
  assert.deepEqual(warnings, []);
  assert.equal(apps[0].appId, '1:1:ios:u');
  assert.equal(apps[0].bundleId, 'com.example.u');
});

test('reads a UTF-16BE plist with BOM', (t) => {
  const root = makeTempDir(t);
  const body = Buffer.from(plistXml('1:1:ios:be', 'com.example.be'), 'utf16le').swap16();
  writeTree(root, 'GoogleService-Info.plist', Buffer.concat([Buffer.from([0xfe, 0xff]), body]));
  const { apps, warnings } = discoverIosApps(root, walkFiles(root));
  assert.deepEqual(warnings, []);
  assert.equal(apps[0].appId, '1:1:ios:be');
  assert.equal(apps[0].bundleId, 'com.example.be');
});

// Regression pin only: the parser's regex tolerates a leading BOM, so removing the BOM branch is not observable.
test('reads a UTF-8 plist with BOM (regression pin)', (t) => {
  const root = makeTempDir(t);
  const body = Buffer.from(plistXml('1:1:ios:bom', 'com.example.bom'), 'utf8');
  writeTree(root, 'GoogleService-Info.plist', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), body]));
  const { apps, warnings } = discoverIosApps(root, walkFiles(root));
  assert.deepEqual(warnings, []);
  assert.equal(apps[0].appId, '1:1:ios:bom');
  assert.equal(apps[0].bundleId, 'com.example.bom');
});

test('apps and Xcode projects are sorted by code-point path order, not input or locale order', (t) => {
  const root = makeTempDir(t);
  ['beta', 'alpha', 'Zeta'].forEach((dir) => writeTree(root, `${dir}/GoogleService-Info.plist`, plistXml(`1:1:ios:${dir}`, `com.example.${dir}`)));
  ['zed', 'Yak', 'Abe'].forEach((name) => writeTree(root, `${name}.xcodeproj/project.pbxproj`, '{}'));
  const files = walkFiles(root).reverse();
  const { apps, xcodeProjects } = discoverIosApps(root, files);
  assert.deepEqual(apps.map((app) => app.configPath), ['Zeta/GoogleService-Info.plist', 'alpha/GoogleService-Info.plist', 'beta/GoogleService-Info.plist']);
  assert.deepEqual(xcodeProjects.map((p) => p.path), ['Abe.xcodeproj', 'Yak.xcodeproj', 'zed.xcodeproj']);
});

test('a default plist next to a suffixed sibling gets null while another unsuffixed plist gets its folder name', (t) => {
  const root = makeTempDir(t);
  writeTree(root, 'Config/GoogleService-Info.plist', plistXml('1:1:ios:local', 'com.example.local'));
  writeTree(root, 'Config/GoogleService-Info-Prod.plist', plistXml('1:1:ios:prod', 'com.example.prod'));
  writeTree(root, 'Widget/GoogleService-Info.plist', plistXml('1:1:ios:widget', 'com.example.widget'));
  const { apps } = discoverIosApps(root, walkFiles(root));
  assert.deepEqual(apps.map((app) => [app.configPath, app.variant]), [
    ['Config/GoogleService-Info-Prod.plist', 'Prod'],
    ['Config/GoogleService-Info.plist', null],
    ['Widget/GoogleService-Info.plist', 'Widget'],
  ]);
});

test('readPlistString decodes XML entities', () => {
  const xml = '<key>BUNDLE_ID</key><string>com.example.a&amp;b&lt;&#65;&#x42;</string>';
  assert.equal(readPlistString(xml, 'BUNDLE_ID'), 'com.example.a&b<AB');
});

test('readPlistString accepts CDATA', () => {
  const xml = '<key>K</key><string><![CDATA[a&b<c]]></string>';
  assert.equal(readPlistString(xml, 'K'), 'a&b<c');
});

const envFixture = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'projects', 'ios-env-plists');

test('env-suffixed plists give one app each with the suffix as variant; the identical copy is a warning', () => {
  const { apps, warnings } = discoverIosApps(envFixture, walkFiles(envFixture));
  assert.deepEqual(apps, [
    {
      platform: 'ios',
      appId: '1:123456789012:ios:cccc0000000000000001',
      bundleId: 'com.example.crashpilot',
      variant: 'Prod',
      configPath: 'App/Config/GoogleService-Info-Prod.plist',
    },
    {
      platform: 'ios',
      appId: '1:210987654321:ios:cccc0000000000000002',
      bundleId: 'com.example.crashpilot.stage',
      variant: 'Stage',
      configPath: 'App/Config/GoogleService-Info-Stage.plist',
    },
  ]);
  assert.deepEqual(warnings, [
    'App/Config/GoogleService-Info.plist: same app as App/Config/GoogleService-Info-Prod.plist (likely a build-time copy)',
  ]);
});

test('unsuffixed plist that differs from its suffixed siblings is emitted with variant null', (t) => {
  const root = makeTempDir(t);
  writeTree(root, 'Config/GoogleService-Info.plist', plistXml('1:1:ios:local', 'com.example.local'));
  writeTree(root, 'Config/GoogleService-Info-Prod.plist', plistXml('1:1:ios:prod', 'com.example.prod'));
  const { apps, warnings } = discoverIosApps(root, walkFiles(root));
  assert.deepEqual(warnings, []);
  assert.deepEqual(apps.map((app) => [app.configPath, app.variant]), [
    ['Config/GoogleService-Info-Prod.plist', 'Prod'],
    ['Config/GoogleService-Info.plist', null],
  ]);
});

test('same appId but different bundle id is not treated as a copy', (t) => {
  const root = makeTempDir(t);
  writeTree(root, 'GoogleService-Info.plist', plistXml('1:1:ios:same', 'com.example.other'));
  writeTree(root, 'GoogleService-Info-Prod.plist', plistXml('1:1:ios:same', 'com.example.prod'));
  const { apps, warnings } = discoverIosApps(root, walkFiles(root));
  assert.deepEqual(warnings, []);
  assert.equal(apps.length, 2);
});

test('an identical plist in another directory is not treated as a copy', (t) => {
  const root = makeTempDir(t);
  writeTree(root, 'A/GoogleService-Info.plist', plistXml('1:1:ios:p', 'com.example.p'));
  writeTree(root, 'B/GoogleService-Info-Prod.plist', plistXml('1:1:ios:p', 'com.example.p'));
  const { apps, warnings } = discoverIosApps(root, walkFiles(root));
  assert.deepEqual(warnings, []);
  assert.deepEqual(apps.map((app) => [app.configPath, app.variant]), [
    ['A/GoogleService-Info.plist', null],
    ['B/GoogleService-Info-Prod.plist', 'Prod'],
  ]);
});

test('underscore separator and dotted suffixes are matched verbatim', (t) => {
  const root = makeTempDir(t);
  writeTree(root, 'GoogleService-Info_Dev.plist', plistXml('1:1:ios:dev', 'com.example.dev'));
  writeTree(root, 'GoogleService-Info-qa.v2.plist', plistXml('1:1:ios:qa', 'com.example.qa'));
  writeTree(root, 'GoogleService-Info-.plist', plistXml('1:1:ios:x', 'com.example.x'));
  writeTree(root, 'MyGoogleService-Info-Dev.plist', plistXml('1:1:ios:y', 'com.example.y'));
  const { apps } = discoverIosApps(root, walkFiles(root));
  assert.deepEqual(apps.map((app) => [app.configPath, app.variant]), [
    ['GoogleService-Info-qa.v2.plist', 'qa.v2'],
    ['GoogleService-Info_Dev.plist', 'Dev'],
  ]);
});

test('unsuffixed plist is emitted when its suffixed sibling cannot be read', (t) => {
  const root = makeTempDir(t);
  writeTree(root, 'GoogleService-Info.plist', plistXml('1:1:ios:p', 'com.example.p'));
  writeTree(root, 'GoogleService-Info-Prod.plist', Buffer.from('bplist00\x00\x01'));
  const { apps, warnings } = discoverIosApps(root, walkFiles(root));
  assert.deepEqual(apps.map((app) => [app.configPath, app.variant]), [['GoogleService-Info.plist', null]]);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /^GoogleService-Info-Prod\.plist: binary plist/);
});

test('a plist beyond the read cap is reported, not read in full', (t) => {
  const root = makeTempDir(t);
  const padded = plistXml('1:1:ios:big', 'com.example.crashpilot').replace('<dict>', `<dict><!--${' '.repeat(MAX_READ_BYTES)}-->`);
  writeTree(root, 'App/GoogleService-Info.plist', padded);
  const { apps, warnings } = discoverIosApps(root, walkFiles(root));
  assert.deepEqual(apps, []);
  assert.deepEqual(warnings, ['App/GoogleService-Info.plist: missing GOOGLE_APP_ID or BUNDLE_ID']);
});

test('gives a root-level unsuffixed plist no variant even when another unsuffixed plist exists', (t) => {
  const root = makeTempDir(t);
  writeTree(root, 'GoogleService-Info.plist', plistXml('1:123456789012:ios:bbbb0000000000000001', 'com.example.crashpilot'));
  writeTree(root, 'Prod/GoogleService-Info.plist', plistXml('1:123456789012:ios:bbbb0000000000000002', 'com.example.crashpilot.prod'));
  const { apps } = discoverIosApps(root, walkFiles(root));
  assert.deepEqual(apps.map((app) => [app.configPath, app.variant]), [
    ['GoogleService-Info.plist', null],
    ['Prod/GoogleService-Info.plist', 'Prod'],
  ]);
});

test('an unreadable unsuffixed plist does not count toward the several-unsuffixed variant rule', (t) => {
  const root = makeTempDir(t);
  writeTree(root, 'A/GoogleService-Info.plist', plistXml('1:123456789012:ios:bbbb0000000000000001', 'com.example.crashpilot'));
  writeTree(root, 'B/GoogleService-Info.plist', 'garbage');
  const { apps, warnings } = discoverIosApps(root, walkFiles(root));
  assert.deepEqual(apps.map((app) => [app.configPath, app.variant]), [['A/GoogleService-Info.plist', null]]);
  assert.equal(warnings.length, 1);
});

test('decodes plist strings: trims before entity decoding, unwraps every CDATA section', () => {
  assert.equal(readPlistString('<key>K</key><string>  &#32;a&#32;  </string>', 'K'), ' a ');
  assert.equal(readPlistString('<key>K</key><string>a<![CDATA[b<c]]>d<![CDATA[e]]></string>', 'K'), 'ab<cde');
  assert.equal(readPlistString('<key>K</key><string> <![CDATA[x]]> </string>', 'K'), 'x');
});

test('rejects NUL and lone surrogate character references in plist strings', () => {
  assert.equal(readPlistString('<key>K</key><string>a&#0;b</string>', 'K'), null);
  assert.equal(readPlistString('<key>K</key><string>a&#xD800;b</string>', 'K'), null);
  assert.equal(readPlistString('<key>K</key><string>a&#57343;b</string>', 'K'), null);
  assert.equal(readPlistString('<key>K</key><string>a&#x1F600;b</string>', 'K'), 'a\u{1F600}b');
});
