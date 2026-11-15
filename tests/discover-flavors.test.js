import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { walkFiles } from '../scripts/lib/walk.js';
import { discoverDeclaredFlavors } from '../scripts/lib/discover-flavors.js';

const GROOVY_FLAVORS = `
plugins {
    id 'com.android.application'
    id 'com.google.gms.google-services'
}
android {
    flavorDimensions "env"
    productFlavors {
        development {
            dimension "env"
            applicationId "com.example.crashpilot.dev"
        }
        stage {
            dimension "env"
            applicationId "com.example.crashpilot.stage"
        }
        production {
            dimension "env"
            applicationId "com.example.crashpilot"
        }
    }
}
`;

function makeTempDir() {
  return mkdtempSync(join(tmpdir(), 'crashpilot-flavors-'));
}

function writeTree(root, relPath, content) {
  const full = join(root, relPath);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
}

function clientJson(appId, packageName) {
  return JSON.stringify({
    client: [{ client_info: { mobilesdk_app_id: appId, android_client_info: { package_name: packageName } } }],
  });
}

function writeConfig(root, relPath) {
  writeTree(root, relPath, clientJson('1:123456789012:android:aaaa0000000000000001', 'com.example.crashpilot'));
}

function run(root) {
  return discoverDeclaredFlavors(root, walkFiles(root));
}

function summary(declaredFlavors) {
  return declaredFlavors.map((f) => [f.module, f.flavor, f.applicationId, f.applicationIdSuffix, f.hasConfig]);
}

test('Groovy flavors: flags the flavor whose config is missing and warns', () => {
  const root = makeTempDir();
  writeTree(root, 'app/build.gradle', GROOVY_FLAVORS);
  writeConfig(root, 'app/src/development/google-services.json');
  writeConfig(root, 'app/src/stage/google-services.json');
  const { declaredFlavors, warnings } = run(root);
  assert.deepEqual(summary(declaredFlavors), [
    ['app', 'development', 'com.example.crashpilot.dev', null, true],
    ['app', 'stage', 'com.example.crashpilot.stage', null, true],
    ['app', 'production', 'com.example.crashpilot', null, false],
  ]);
  assert.ok(declaredFlavors.every((f) => f.platform === 'android' && f.buildFile === 'app/build.gradle'));
  assert.deepEqual(warnings, [
    "app: flavor 'production' has no google-services.json in the repo (likely injected by CI)",
  ]);
});

test('KTS create() and register() forms with applicationId and applicationIdSuffix', () => {
  const root = makeTempDir();
  writeTree(root, 'app/build.gradle.kts', `
android {
    productFlavors {
        create("prod") {
            dimension = "env"
            applicationId = "com.example.crashpilot"
        }
        register("qa") {
            dimension = "env"
            applicationIdSuffix = ".qa"
        }
    }
}
`);
  writeConfig(root, 'app/src/qa/google-services.json');
  const { declaredFlavors, warnings } = run(root);
  assert.deepEqual(summary(declaredFlavors), [
    ['app', 'prod', 'com.example.crashpilot', null, false],
    ['app', 'qa', null, '.qa', true],
  ]);
  assert.deepEqual(warnings, [
    "app: flavor 'prod' has no google-services.json in the repo (likely injected by CI)",
  ]);
});

test('a module-level google-services.json serves every flavor', () => {
  const root = makeTempDir();
  writeTree(root, 'app/build.gradle', GROOVY_FLAVORS);
  writeConfig(root, 'app/google-services.json');
  const { declaredFlavors, warnings } = run(root);
  assert.deepEqual(declaredFlavors.map((f) => f.hasConfig), [true, true, true]);
  assert.deepEqual(warnings, []);
});

test('a config outside src/<flavor>/ does not count as module-level', () => {
  const root = makeTempDir();
  writeTree(root, 'app/build.gradle', GROOVY_FLAVORS);
  writeConfig(root, 'app/google/google-services/release/google-services.json');
  const { declaredFlavors } = run(root);
  assert.deepEqual(declaredFlavors.map((f) => f.hasConfig), [false, false, false]);
});

test('commented-out flavors are ignored', () => {
  const root = makeTempDir();
  writeTree(root, 'app/build.gradle.kts', `
android {
    productFlavors {
        create("prod") { applicationId = "com.example.crashpilot" }
        // create("legacy") { applicationId = "com.example.crashpilot.legacy" }
        /* create("beta") {
            applicationId = "com.example.crashpilot.beta"
        } */
    }
}
`);
  writeConfig(root, 'app/src/prod/google-services.json');
  const { declaredFlavors, warnings } = run(root);
  assert.deepEqual(summary(declaredFlavors), [['app', 'prod', 'com.example.crashpilot', null, true]]);
  assert.deepEqual(warnings, []);
});

test('a module without productFlavors yields no entries', () => {
  const root = makeTempDir();
  writeTree(root, 'app/build.gradle.kts', `
plugins { id("com.google.gms.google-services") }
android { defaultConfig { applicationId = "com.example.crashpilot" } }
`);
  const { declaredFlavors, warnings } = run(root);
  assert.deepEqual(declaredFlavors, []);
  assert.deepEqual(warnings, []);
});

test('skips configuration blocks that do not declare a flavor', () => {
  const root = makeTempDir();
  writeTree(root, 'app/build.gradle.kts', `
android {
    productFlavors {
        all { manifestPlaceholders["env"] = name }
        configureEach { dimension = "env" }
        create("prod") { applicationId = "com.example.crashpilot" }
    }
}
`);
  writeConfig(root, 'app/src/prod/google-services.json');
  const { declaredFlavors } = run(root);
  assert.deepEqual(declaredFlavors.map((f) => f.flavor), ['prod']);
});

test('an unparsable flavor config still counts as present', () => {
  const root = makeTempDir();
  writeTree(root, 'app/build.gradle', GROOVY_FLAVORS);
  writeTree(root, 'app/src/production/google-services.json', '{ not json');
  const { declaredFlavors } = run(root);
  assert.deepEqual(declaredFlavors.map((f) => f.hasConfig), [false, false, true]);
});

test('records null for interpolated applicationId values', () => {
  const root = makeTempDir();
  writeTree(root, 'app/build.gradle', `
android {
    productFlavors {
        prod { applicationId "\${baseId}.prod" }
    }
}
`);
  const { declaredFlavors } = run(root);
  assert.deepEqual(summary(declaredFlavors), [['app', 'prod', null, null, false]]);
});

test('does not mistake a quoted applicationId inside buildConfigField for the flavor id', () => {
  const root = makeTempDir();
  writeTree(root, 'app/build.gradle', `
android {
    productFlavors {
        prod {
            buildConfigField "String", "applicationId", "\\"x\\""
        }
    }
}
`);
  const { declaredFlavors } = run(root);
  assert.deepEqual(summary(declaredFlavors), [['app', 'prod', null, null, false]]);
});

test('emits nothing for a module whose productFlavors block is unbalanced', () => {
  const root = makeTempDir();
  writeTree(root, 'app/build.gradle', `
android {
    productFlavors {
        prod { applicationId "com.example.crashpilot"
`);
  const { declaredFlavors, warnings } = run(root);
  assert.deepEqual(declaredFlavors, []);
  assert.deepEqual(warnings, []);
});

test('emits nothing when flavors are declared under control flow', () => {
  const root = makeTempDir();
  writeTree(root, 'app/build.gradle.kts', `
android {
    productFlavors {
        if (includeProd) {
            create("prod") { applicationId = "com.example.crashpilot" }
        }
        create("dev") { applicationId = "com.example.crashpilot.dev" }
    }
}
`);
  const { declaredFlavors } = run(root);
  assert.deepEqual(declaredFlavors, []);
});

test('reports a flavor of the root project with module "."', () => {
  const root = makeTempDir();
  writeTree(root, 'build.gradle', GROOVY_FLAVORS);
  writeConfig(root, 'google-services.json');
  const { declaredFlavors } = run(root);
  assert.deepEqual(declaredFlavors.map((f) => [f.module, f.hasConfig]), [['.', true], ['.', true], ['.', true]]);
});
