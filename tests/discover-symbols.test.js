import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { walkFiles } from '../scripts/lib/walk.js';
import { detectSymbolUpload, scanPbxprojs, symbolUploadWarnings } from '../scripts/lib/discover-symbols.js';
import { MAX_READ_BYTES, MAX_PBXPROJ_BYTES } from '../scripts/lib/read-capped.js';
import { assertLinearTime } from './helpers/linear-time.js';

const projects = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'projects');

function detectFixture(name) {
  const root = join(projects, name);
  return detectSymbolUpload(root, walkFiles(root));
}

function detectTree(t, tree) {
  const root = mkdtempSync(join(tmpdir(), 'crashpilot-symbols-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [rel, content] of Object.entries(tree)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), content);
  }
  return detectSymbolUpload(root, walkFiles(root));
}

test('android-flavors has plugin and minify but unset mapping upload', () => {
  const { android, ios } = detectFixture('android-flavors');
  assert.deepEqual(android, { crashlyticsPlugin: true, minifyEnabled: true, mappingFileUploadEnabled: 'unset' });
  assert.equal(ios, null);
});

test('ios-app has dSYM format and Crashlytics run script', () => {
  const { android, ios } = detectFixture('ios-app');
  assert.equal(android, null);
  assert.ok(ios.debugInformationFormats.includes('dwarf-with-dsym'));
  assert.equal(ios.crashlyticsRunScript, true);
});

test('cross-platform fixtures do not crash', () => {
  for (const name of ['kmp-app', 'flutter-app', 'rn-app']) {
    const result = detectFixture(name);
    assert.ok('android' in result && 'ios' in result, name);
  }
});

test('groovy syntax and version catalog alias are recognised', (t) => {
  const { android } = detectTree(t, {
    'app/build.gradle': "minifyEnabled true\nmappingFileUploadEnabled false\n",
    'lib/build.gradle.kts': 'plugins { alias(libs.plugins.firebase.crashlytics) }\nmappingFileUploadEnabled = true\n',
  });
  assert.deepEqual(android, { crashlyticsPlugin: true, minifyEnabled: true, mappingFileUploadEnabled: 'true' });
});

test('mapping upload false when only disabled; apply-line plugin', (t) => {
  const { android } = detectTree(t, {
    'build.gradle': "apply plugin: 'com.google.firebase.crashlytics'\nmappingFileUploadEnabled false\n",
  });
  assert.deepEqual(android, { crashlyticsPlugin: true, minifyEnabled: false, mappingFileUploadEnabled: 'false' });
});

test('ios formats are distinct, sorted, and script detected via upload-symbols', (t) => {
  const { ios } = detectTree(t, {
    'A.xcodeproj/project.pbxproj': 'DEBUG_INFORMATION_FORMAT = dwarf;\nDEBUG_INFORMATION_FORMAT = "dwarf-with-dsym";\n',
    'B.xcodeproj/project.pbxproj': 'DEBUG_INFORMATION_FORMAT = dwarf;\nshellScript = "upload-symbols -gsp x";\n',
  });
  assert.deepEqual(ios, {
    debugInformationFormats: ['dwarf', 'dwarf-with-dsym'],
    debugInformationFormatsByConfig: [],
    unparsedPbxproj: ['A.xcodeproj/project.pbxproj', 'B.xcodeproj/project.pbxproj'],
    unparsedPbxprojDetails: [
      { path: 'A.xcodeproj/project.pbxproj', reason: 'unsupported-syntax' },
      { path: 'B.xcodeproj/project.pbxproj', reason: 'unsupported-syntax' },
    ],
    archiveConfigurations: [],
    crashlyticsRunScript: true,
    runScriptSource: 'B.xcodeproj/project.pbxproj',
  });
});

test('empty project yields null platforms', (t) => {
  assert.deepEqual(detectTree(t, { 'README.md': 'x' }), { android: null, ios: null });
});

test('minify only inside a debug block is ignored', (t) => {
  const { android } = detectTree(t, {
    'app/build.gradle.kts': 'buildTypes {\n  debug {\n    isMinifyEnabled = true\n  }\n  getByName("debug") { isMinifyEnabled = true }\n  release { isMinifyEnabled = false }\n}\n',
  });
  assert.equal(android.minifyEnabled, false);
});

test('commented-out minify is ignored', (t) => {
  const { android } = detectTree(t, {
    'app/build.gradle.kts': '// isMinifyEnabled = true\n/* minifyEnabled true */\n',
  });
  assert.equal(android.minifyEnabled, false);
});

test('mapping upload disabled only in debug block stays unset', (t) => {
  const { android } = detectTree(t, {
    'app/build.gradle.kts': 'buildTypes { debug { configure<CrashlyticsExtension> { mappingFileUploadEnabled = false } } }\n',
  });
  assert.equal(android.mappingFileUploadEnabled, 'unset');
});

test('URL strings with // do not break detection', (t) => {
  const { android } = detectTree(t, {
    'app/build.gradle.kts': 'val u = "https://example.com/x" ; isMinifyEnabled = true\n',
  });
  assert.equal(android.minifyEnabled, true);
});

test('root plugin with apply false does not count', (t) => {
  const root = { 'build.gradle.kts': 'plugins { id("com.google.firebase.crashlytics") version "3.0.2" apply false }\n' };
  assert.equal(detectTree(t, root).android.crashlyticsPlugin, false);
  const withApp = { ...root, 'app/build.gradle.kts': 'plugins { id("com.google.firebase.crashlytics") }\n' };
  assert.equal(detectTree(t, withApp).android.crashlyticsPlugin, true);
});

const PBX = 'A.xcodeproj/project.pbxproj';

function phase(shellScript) {
  return `objects = {\n\t\tX = {\n\t\t\tisa = PBXShellScriptBuildPhase;\n\t\t\tshellScript = ${shellScript};\n\t\t};\n\t};\n`;
}

test('SwiftPM Crashlytics run script is detected', (t) => {
  const { ios } = detectTree(t, {
    [PBX]: phase('"\\"${BUILD_DIR%/Build/*}/SourcePackages/checkouts/firebase-ios-sdk/Crashlytics/run\\"\\n"'),
  });
  assert.equal(ios.crashlyticsRunScript, true);
  assert.equal(ios.runScriptSource, PBX);
});

test('Xcode 15 SwiftPM variant without the leading slash is detected', (t) => {
  const { ios } = detectTree(t, {
    [PBX]: phase('"\\"${BUILD_DIR%Build/*}SourcePackages/checkouts/firebase-ios-sdk/Crashlytics/run\\"\\n"'),
  });
  assert.equal(ios.crashlyticsRunScript, true);
});

test('CocoaPods Crashlytics run script is detected', (t) => {
  const { ios } = detectTree(t, { [PBX]: phase('"\\"${PODS_ROOT}/FirebaseCrashlytics/run\\"\\n"') });
  assert.equal(ios.crashlyticsRunScript, true);
});

test('array-form shellScript calling an external script with a case-mismatched dir is followed', () => {
  const { ios } = detectFixture('ios-env-plists');
  assert.deepEqual(ios, {
    debugInformationFormats: ['dwarf-with-dsym'],
    debugInformationFormatsByConfig: [{
      pbxproj: 'App.xcodeproj/project.pbxproj',
      ownerKind: null,
      ownerName: null,
      productType: null,
      orphan: true,
      configuration: 'Release',
      baseConfiguration: null,
      value: 'dwarf-with-dsym',
      unresolved: null,
      line: 34,
    }],
    unparsedPbxproj: [],
    unparsedPbxprojDetails: [],
    archiveConfigurations: [],
    crashlyticsRunScript: true,
    runScriptSource: 'Scripts/upload-dsyms.sh',
  });
});

test('string-form shellScript calling an external script is followed', (t) => {
  const { ios } = detectTree(t, {
    [PBX]: phase('"sh \\"$SRCROOT/Scripts/upload.sh\\"\\n"'),
    'Scripts/upload.sh': 'upload-symbols -gsp x -p ios y\n',
  });
  assert.equal(ios.crashlyticsRunScript, true);
  assert.equal(ios.runScriptSource, 'Scripts/upload.sh');
});

test('SRCROOT is the directory that contains the .xcodeproj', (t) => {
  const { ios } = detectTree(t, {
    'ios/App.xcodeproj/project.pbxproj': phase('"${PROJECT_DIR}/tools/dsym.sh\\n"'),
    'ios/tools/dsym.sh': '"${PODS_ROOT}/FirebaseCrashlytics/run"\n',
    'tools/dsym.sh': 'echo nothing\n',
  });
  assert.equal(ios.runScriptSource, 'ios/tools/dsym.sh');
});

test('array-form elements containing parentheses do not end the array early', (t) => {
  const { ios } = detectTree(t, {
    [PBX]: phase('(\n\t\t\t\t"echo \\"$(date)\\"",\n\t\t\t\t"sh \\"$PROJECT_DIR/Scripts/up.sh\\"",\n\t\t\t)'),
    'Scripts/up.sh': 'upload-symbols\n',
  });
  assert.equal(ios.runScriptSource, 'Scripts/up.sh');
});

test('external script without markers leaves the run script undetected', (t) => {
  const { ios } = detectTree(t, {
    [PBX]: phase('"sh \\"${SRCROOT}/Scripts/lint.sh\\"\\n"'),
    'Scripts/lint.sh': 'swiftlint\n',
  });
  assert.equal(ios.crashlyticsRunScript, false);
  assert.equal(ios.runScriptSource, null);
});

test('a reference escaping the root is not read', (t) => {
  const parent = mkdtempSync(join(tmpdir(), 'crashpilot-symbols-'));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const root = join(parent, 'project');
  mkdirSync(join(root, 'A.xcodeproj'), { recursive: true });
  writeFileSync(join(root, PBX), phase('"sh \\"${SRCROOT}/../outside.sh\\"\\n"'));
  writeFileSync(join(parent, 'outside.sh'), 'upload-symbols\n');
  const { ios } = detectSymbolUpload(root, walkFiles(root));
  assert.equal(ios.crashlyticsRunScript, false);
});

test('a ../ reference is rejected by the resolver itself, not only by the walker', (t) => {
  const parent = mkdtempSync(join(tmpdir(), 'crashpilot-symbols-'));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const root = join(parent, 'project');
  mkdirSync(join(root, 'A.xcodeproj'), { recursive: true });
  writeFileSync(join(root, PBX), phase('"sh \\"${SRCROOT}/../outside.sh\\"\\n"'));
  writeFileSync(join(parent, 'outside.sh'), 'upload-symbols\n');
  // The explicit list bypasses walkFiles, so only the reference resolver can keep the escape out.
  const { ios } = detectSymbolUpload(root, [PBX, '../outside.sh']);
  assert.equal(ios.crashlyticsRunScript, false);
});

test('references containing other variables or globs are skipped', (t) => {
  // Files named literally like the references, so only the guard keeps them from matching.
  const { ios } = detectTree(t, {
    [PBX]: phase('"sh \\"${SRCROOT}/Scripts/${CONFIGURATION}.sh\\"\\nsh ${SRCROOT}/Scripts/*.sh\\n"'),
    'Scripts/${CONFIGURATION}.sh': 'upload-symbols\n',
    'Scripts/*.sh': 'upload-symbols\n',
  });
  assert.equal(ios.crashlyticsRunScript, false);
});

test('a reference with several case-insensitive matches is skipped', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'crashpilot-symbols-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'A.xcodeproj'));
  writeFileSync(join(root, PBX), phase('"sh ${SRCROOT}/run.sh\\n"'));
  writeFileSync(join(root, 'RUN.sh'), 'upload-symbols\n');
  const { ios } = detectSymbolUpload(root, [PBX, 'RUN.sh', 'Run.sh']);
  assert.equal(ios.crashlyticsRunScript, false);
});

test('a script outside the walked files is not read', (t) => {
  const { ios } = detectTree(t, {
    [PBX]: phase('"sh ${SRCROOT}/Pods/dsym.sh\\n"'),
    'Pods/dsym.sh': 'upload-symbols\n',
  });
  assert.equal(ios.crashlyticsRunScript, false);
});

const CONFIGS_PBX = 'App.xcodeproj/project.pbxproj';

const APP_PRODUCT = 'com.apple.product-type.application';

function byConfig(pbxproj, ownerKind, configuration, value, line, unresolved = null) {
  return {
    pbxproj,
    ownerKind,
    ownerName: ownerKind ? 'App' : null,
    productType: ownerKind === 'target' ? APP_PRODUCT : null,
    orphan: ownerKind === null,
    configuration,
    baseConfiguration: null,
    value,
    unresolved,
    line,
  };
}

test('each DEBUG_INFORMATION_FORMAT is attributed to its own configuration and owner', () => {
  const { ios } = detectFixture('ios-build-configs');
  assert.deepEqual(ios.debugInformationFormatsByConfig, [
    byConfig(CONFIGS_PBX, 'project', 'App Store', 'dwarf-with-dsym', 93),
    byConfig(CONFIGS_PBX, 'project', 'Debug', 'dwarf', 55),
    byConfig(CONFIGS_PBX, 'project', 'Release', 'dwarf-with-dsym', 63),
    byConfig(CONFIGS_PBX, 'project', 'Staging', 'dwarf', 72),
    byConfig(CONFIGS_PBX, 'target', 'Debug', 'dwarf-with-dsym', 79),
    byConfig(CONFIGS_PBX, 'target', 'Release', null, null),
    byConfig(CONFIGS_PBX, 'target', 'Staging', 'dwarf-with-dsym', 86),
  ]);
  assert.deepEqual(ios.debugInformationFormats, ['dwarf', 'dwarf-with-dsym']);
});

test('dwarf lines that follow a Release object are not attributed to Release', () => {
  const { ios } = detectFixture('ios-build-configs');
  const dwarf = ios.debugInformationFormatsByConfig.filter((entry) => entry.value === 'dwarf');
  assert.deepEqual(dwarf.map((entry) => [entry.ownerKind, entry.configuration]), [['project', 'Debug'], ['project', 'Staging']]);
});

function configObject(id, name, settings) {
  return `\t\t${id} /* ${name} */ = {\n\t\t\tisa = XCBuildConfiguration;\n`
    + `\t\t\tbuildSettings = {\n${settings}\t\t\t};\n\t\t\tname = ${name};\n\t\t};\n`;
}

function pbxWithObjects(objects) {
  return `// !$*UTF8*$!\n{\n\tobjects = {\n${objects}\t};\n}\n`;
}

test('a configuration without a configuration list has a null owner', (t) => {
  const { ios } = detectTree(t, {
    [PBX]: pbxWithObjects(configObject('E1', 'Release', '\t\t\t\tDEBUG_INFORMATION_FORMAT = "dwarf-with-dsym";\n')),
  });
  assert.deepEqual(ios.debugInformationFormatsByConfig, [byConfig(PBX, null, 'Release', 'dwarf-with-dsym', 7)]);
});

test('a quoted configuration name keeps its space', (t) => {
  const { ios } = detectTree(t, {
    [PBX]: pbxWithObjects(configObject('E1', '"Ad Hoc"', '\t\t\t\tDEBUG_INFORMATION_FORMAT = dwarf;\n')),
  });
  assert.equal(ios.debugInformationFormatsByConfig[0].configuration, 'Ad Hoc');
});

test('an unbalanced or truncated pbxproj yields no per-configuration entries and is listed as unparsed', (t) => {
  const whole = pbxWithObjects(configObject('E1', 'Release', '\t\t\t\tDEBUG_INFORMATION_FORMAT = dwarf;\n'));
  const { ios } = detectTree(t, { [PBX]: whole.slice(0, whole.indexOf('name = Release')) });
  assert.deepEqual(ios.debugInformationFormatsByConfig, []);
  assert.deepEqual(ios.unparsedPbxproj, [PBX]);
  assert.deepEqual(ios.debugInformationFormats, ['dwarf']);
});

function releaseWithFormat(format) {
  return pbxWithObjects(configObject('E1', 'Release', `\t\t\t\tDEBUG_INFORMATION_FORMAT = ${format};\n`));
}

test('$(inherited) and ${inherited} count as not set, keeping the line', (t) => {
  for (const format of ['"$(inherited)"', '"${inherited}"']) {
    const { ios } = detectTree(t, { [PBX]: releaseWithFormat(format) });
    assert.deepEqual(ios.debugInformationFormatsByConfig, [byConfig(PBX, null, 'Release', null, 7)], format);
  }
});

test('any other build-setting reference is reported as unresolved, never as a format', (t) => {
  for (const format of ['"$(DSYM_FORMAT)"', '"${DSYM_FORMAT}"', '"dwarf$(SUFFIX)"']) {
    const raw = format.slice(1, -1);
    const { ios } = detectTree(t, { [PBX]: releaseWithFormat(format) });
    assert.deepEqual(ios.debugInformationFormatsByConfig, [byConfig(PBX, null, 'Release', null, 7, raw)], format);
  }
});

test('a garbled pbxproj and one cut at the read cap are listed next to a parsed one', (t) => {
  const valid = releaseWithFormat('"dwarf-with-dsym"');
  const oversized = valid.replace('{\n', `{\n/* ${'x'.repeat(MAX_PBXPROJ_BYTES)} */\n`);
  const { ios } = detectTree(t, {
    'A.xcodeproj/project.pbxproj': valid,
    'B.xcodeproj/project.pbxproj': '{ objects = { E1 = { isa = XCBuildConfiguration; }; };',
    'C.xcodeproj/project.pbxproj': oversized,
  });
  assert.deepEqual(ios.unparsedPbxproj, ['B.xcodeproj/project.pbxproj', 'C.xcodeproj/project.pbxproj']);
  assert.deepEqual(ios.debugInformationFormatsByConfig.map((entry) => entry.pbxproj), ['A.xcodeproj/project.pbxproj']);
});

test('each unparsed pbxproj becomes a warning', () => {
  const ios = { unparsedPbxprojDetails: [{ path: 'B.xcodeproj/project.pbxproj', reason: 'unsupported-syntax' }] };
  assert.deepEqual(symbolUploadWarnings({ android: null, ios }), [
    'B.xcodeproj/project.pbxproj: build configurations not parsed (unsupported syntax)',
  ]);
  assert.deepEqual(symbolUploadWarnings({ android: null, ios: null }), []);
});

test('per-configuration entries are sorted by pbxproj path first', (t) => {
  const release = configObject('E1', 'Release', '\t\t\t\tDEBUG_INFORMATION_FORMAT = dwarf;\n');
  const { ios } = detectTree(t, {
    'b/B.xcodeproj/project.pbxproj': pbxWithObjects(release),
    'a/A.xcodeproj/project.pbxproj': pbxWithObjects(release),
  });
  assert.deepEqual(ios.debugInformationFormatsByConfig.map((entry) => entry.pbxproj), [
    'a/A.xcodeproj/project.pbxproj',
    'b/B.xcodeproj/project.pbxproj',
  ]);
});

test('quoted-variable and ./ relative run-script calls are followed', (t) => {
  const calls = [
    'sh \\"${SRCROOT}\\"/Scripts/up.sh',
    '\\"$SRCROOT\\"/Scripts/up.sh',
    '\\"${PROJECT_DIR}\\"/Scripts/up.sh',
    './Scripts/up.sh',
    'sh ./Scripts/up.sh',
    'cd \\"$SRCROOT\\" && ./Scripts/up.sh',
  ];
  for (const call of calls) {
    const { ios } = detectTree(t, { [PBX]: phase(`"${call}\\n"`), 'Scripts/up.sh': 'upload-symbols -gsp x -p ios y\n' });
    assert.equal(ios.runScriptSource, 'Scripts/up.sh', call);
  }
});

test('a ../ relative call is not treated as ./', (t) => {
  const { ios } = detectTree(t, { [PBX]: phase('"../Scripts/up.sh\\n"'), 'Scripts/up.sh': 'upload-symbols\n' });
  assert.equal(ios.crashlyticsRunScript, false);
});

test('a pbxproj larger than the general read cap is still parsed in full', (t) => {
  const padding = `/* ${'x'.repeat(MAX_READ_BYTES)} */\n`;
  const runScript = '\t\tP1 = {\n\t\t\tisa = PBXShellScriptBuildPhase;\n'
    + '\t\t\tshellScript = "\\"${PODS_ROOT}/FirebaseCrashlytics/run\\"\\n";\n\t\t};\n';
  const objects = configObject('E1', 'Release', '\t\t\t\tDEBUG_INFORMATION_FORMAT = "dwarf-with-dsym";\n') + runScript;
  const { ios } = detectTree(t, { [PBX]: pbxWithObjects(objects).replace('{\n', `{\n${padding}`) });
  assert.deepEqual(ios.unparsedPbxproj, []);
  assert.equal(ios.debugInformationFormatsByConfig.length, 1);
  assert.equal(ios.runScriptSource, PBX);
});

test('a multi-line plugins entry ending in apply false does not count as applied', (t) => {
  const { android } = detectTree(t, {
    'build.gradle.kts': 'plugins {\n  id("com.google.firebase.crashlytics")\n    version "3.0.0"\n    apply false\n}\n',
  });
  assert.equal(android.crashlyticsPlugin, false);
});

test('apply false of one plugin does not hide another applied Crashlytics plugin', (t) => {
  const { android } = detectTree(t, {
    'build.gradle.kts': 'plugins {\n  id("com.google.gms.google-services") apply false\n  id("com.google.firebase.crashlytics")\n}\n',
  });
  assert.equal(android.crashlyticsPlugin, true);
});

test('debug-only minify and mapping flags in named("debug") blocks do not count', (t) => {
  const { android } = detectTree(t, {
    'app/build.gradle.kts': 'android { buildTypes {\n named("debug") { isMinifyEnabled = true\n mappingFileUploadEnabled = false }\n getByName("release") { isMinifyEnabled = false } } }',
  });
  assert.equal(android.minifyEnabled, false);
  assert.equal(android.mappingFileUploadEnabled, 'unset');
});

function listObject(id, configIds) {
  const items = configIds.map((config) => `\t\t\t\t${config},\n`).join('');
  return `\t\t${id} = {\n\t\t\tisa = XCConfigurationList;\n\t\t\tbuildConfigurations = (\n${items}\t\t\t);\n\t\t};\n`;
}

function ownerObject(id, isa, listId, extra = '') {
  return `\t\t${id} = {\n\t\t\tisa = ${isa};\n\t\t\tbuildConfigurationList = ${listId};\n${extra}\t\t};\n`;
}

const UNIT_TEST_TYPE = 'com.apple.product-type.bundle.unit-test';
const APP_TYPE = 'com.apple.product-type.application';

function commentLessProject() {
  const dsym = '\t\t\t\tDEBUG_INFORMATION_FORMAT = "dwarf-with-dsym";\n';
  return pbxWithObjects(
    ownerObject('P1', 'PBXProject', 'L0')
    + ownerObject('T1', 'PBXNativeTarget', 'L1', `\t\t\tname = App;\n\t\t\tproductType = "${APP_TYPE}";\n`)
    + ownerObject('T2', 'PBXNativeTarget', 'L2', `\t\t\tname = AppTests;\n\t\t\tproductType = "${UNIT_TEST_TYPE}";\n`)
    + listObject('L0', ['E0']) + listObject('L1', ['E1']) + listObject('L2', ['E2'])
    + configObject('E0', 'Release', dsym) + configObject('E1', 'Release', dsym) + configObject('E2', 'Release', dsym),
  );
}

test('owners and product types come from the project and target objects when no comments exist', (t) => {
  const { ios } = detectTree(t, { [PBX]: commentLessProject() });
  assert.deepEqual(
    ios.debugInformationFormatsByConfig.map((e) => [e.ownerKind, e.ownerName, e.productType, e.orphan]),
    [['project', 'A', null, false], ['target', 'App', APP_TYPE, false], ['target', 'AppTests', UNIT_TEST_TYPE, false]],
  );
});

test('a configuration listed in no list is an orphan; a listed one is not', (t) => {
  const orphan = configObject('E9', 'Release', '\t\t\t\tDEBUG_INFORMATION_FORMAT = dwarf;\n');
  const { ios } = detectTree(t, { [PBX]: commentLessProject().replace('\tobjects = {\n', `\tobjects = {\n${orphan}`) });
  const byId = ios.debugInformationFormatsByConfig.map((e) => [e.ownerKind, e.value, e.orphan]);
  assert.ok(byId.some(([kind, value, flag]) => kind === null && value === 'dwarf' && flag === true));
  assert.equal(ios.debugInformationFormatsByConfig.filter((e) => e.orphan).length, 1);
});

test('baseConfiguration names the xcconfig referenced by a configuration', (t) => {
  const ref = '\t\tF1 = {\n\t\t\tisa = PBXFileReference;\n\t\t\tpath = "Config/Release.xcconfig";\n\t\t};\n';
  const withBase = configObject('E1', 'Release', '').replace('\t\t\tbuildSettings', '\t\t\tbaseConfigurationReference = F1;\n\t\t\tbuildSettings');
  const { ios } = detectTree(t, { [PBX]: pbxWithObjects(ref + withBase + configObject('E2', 'Debug', '')) });
  assert.deepEqual(ios.debugInformationFormatsByConfig.map((e) => [e.configuration, e.baseConfiguration]), [
    ['Debug', null], ['Release', 'Config/Release.xcconfig'],
  ]);
});

test('owner names are unescaped, from the object name and from the list comment alike', (t) => {
  const quoted = ownerObject('T1', 'PBXNativeTarget', 'L1', '\t\t\tname = "My \\"App\\"";\n') + listObject('L1', ['E1']);
  const { ios } = detectTree(t, { [PBX]: pbxWithObjects(quoted + configObject('E1', 'Release', '')) });
  assert.equal(ios.debugInformationFormatsByConfig[0].ownerName, 'My "App"');
  const comment = '\t\tL1 /* Build configuration list for PBXNativeTarget "My \\"App\\"" */ = {\n\t\t\tisa = XCConfigurationList;\n\t\t\tbuildConfigurations = (\n\t\t\t\tE1,\n\t\t\t);\n\t\t};\n';
  const fromComment = detectTree(t, { [PBX]: pbxWithObjects(comment + configObject('E1', 'Release', '')) });
  assert.equal(fromComment.ios.debugInformationFormatsByConfig[0].ownerName, 'My "App"');
});

test('a comment in a referenced script is not a run-script marker', (t) => {
  const { ios } = detectTree(t, {
    [PBX]: phase('"sh \\"${SRCROOT}/Scripts/up.sh\\"\\n"'),
    'Scripts/up.sh': '#!/bin/sh\n  # TODO: add upload-symbols later\necho done\n',
  });
  assert.equal(ios.crashlyticsRunScript, false);
  assert.equal(ios.runScriptSource, null);
  const live = detectTree(t, {
    [PBX]: phase('"sh \\"${SRCROOT}/Scripts/up.sh\\"\\n"'),
    'Scripts/up.sh': '# header\nupload-symbols -gsp x # trailing\n',
  });
  assert.equal(live.ios.runScriptSource, 'Scripts/up.sh');
});

const SCHEME = (configuration) => `<Scheme>\n  <ArchiveAction\n     buildConfiguration = "${configuration}"\n     revealArchiveInOrganizer = "YES">\n  </ArchiveAction>\n</Scheme>\n`;

test('archiveConfigurations lists the configuration each scheme archives with', (t) => {
  const { ios } = detectTree(t, {
    [PBX]: pbxWithObjects(''),
    'A.xcodeproj/xcshareddata/xcschemes/App.xcscheme': SCHEME('App Store'),
    'A.xcodeproj/xcshareddata/xcschemes/Tools.xcscheme': '<Scheme><BuildAction/></Scheme>',
  });
  assert.deepEqual(ios.archiveConfigurations, [
    { scheme: 'App', path: 'A.xcodeproj/xcshareddata/xcschemes/App.xcscheme', configuration: 'App Store' },
  ]);
});

test('an unparsed pbxproj reports why: cut at the read cap or unsupported syntax', (t) => {
  const valid = releaseWithFormat('dwarf');
  const oversized = valid.replace('{\n', `{\n/* ${'x'.repeat(MAX_PBXPROJ_BYTES)} */\n`);
  const { ios } = detectTree(t, {
    'B.xcodeproj/project.pbxproj': '{ objects = {',
    'C.xcodeproj/project.pbxproj': oversized,
  });
  assert.deepEqual(ios.unparsedPbxprojDetails, [
    { path: 'B.xcodeproj/project.pbxproj', reason: 'unsupported-syntax' },
    { path: 'C.xcodeproj/project.pbxproj', reason: 'cut-at-read-cap' },
  ]);
  assert.deepEqual(symbolUploadWarnings({ android: null, ios }), [
    'B.xcodeproj/project.pbxproj: build configurations not parsed (unsupported syntax)',
    'C.xcodeproj/project.pbxproj: build configurations not parsed (file cut at 32 MiB)',
  ]);
});

test('with several projects, the first marker wins and every project still contributes its formats', (t) => {
  const { ios } = detectTree(t, {
    'A.xcodeproj/project.pbxproj': releaseWithFormat('dwarf'),
    'B.xcodeproj/project.pbxproj': phase('"upload-symbols"'),
    'C.xcodeproj/project.pbxproj': releaseWithFormat('"dwarf-with-dsym"').replace('Release', 'Beta'),
  });
  assert.equal(ios.runScriptSource, 'B.xcodeproj/project.pbxproj');
  assert.deepEqual(ios.debugInformationFormatsByConfig.map((e) => e.value), ['dwarf', 'dwarf-with-dsym']);
});

test('Crashlytics apply-false detection stays linear on many marker lines', (t) => {
  const line = 'com.google.firebase.crashlytics apply false\n';
  const { android } = detectTree(t, { 'build.gradle': line.repeat(20000) });
  assert.equal(android.crashlyticsPlugin, false);
  const root = mkdtempSync(join(tmpdir(), 'crashpilot-symbols-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const makeSources = (count) => new Map([['build.gradle', line.repeat(count)]]);
  assertLinearTime({ label: 'apply false lines', size: 20_000, makeInput: makeSources, run: (sources) => detectSymbolUpload(root, [], sources), repeat: 3 });
});

test('pbxproj files are read, scanned and released one at a time', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'crashpilot-symbols-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const events = [];
  const read = (_root, path) => { events.push(`read:${path}`); return { content: releaseWithFormat('dwarf'), truncated: false }; };
  scanPbxprojs(root, ['a/A.xcodeproj/project.pbxproj', 'b/B.xcodeproj/project.pbxproj'], [], {
    read,
    onScanned: (path) => events.push(`scan:${path}`),
  });
  assert.deepEqual(events, [
    'read:a/A.xcodeproj/project.pbxproj', 'scan:a/A.xcodeproj/project.pbxproj',
    'read:b/B.xcodeproj/project.pbxproj', 'scan:b/B.xcodeproj/project.pbxproj',
  ]);
});

test('a hostile isa such as constructor or __proto__ never becomes an owner kind', (t) => {
  for (const isa of ['constructor', '__proto__', 'toString']) {
    const owner = ownerObject('T1', isa, 'L1', '\t\t\tname = X;\n') + listObject('L1', ['E1']);
    const { ios } = detectTree(t, { [PBX]: pbxWithObjects(owner + configObject('E1', 'Release', '')) });
    assert.equal(ios.debugInformationFormatsByConfig[0].ownerKind, null, isa);
  }
});
