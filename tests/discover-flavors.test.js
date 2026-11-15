import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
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

const tempDirs = [];
after(() => tempDirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function makeTempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'crashpilot-flavors-'));
  tempDirs.push(dir);
  return dir;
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

test('KTS maybeCreate() and the .apply suffix declare flavors', () => {
  const root = makeTempDir();
  writeTree(root, 'app/build.gradle.kts', `
android {
    productFlavors {
        maybeCreate("lazy") {
            applicationIdSuffix = ".lazy"
        }
        create("applied").apply {
            applicationIdSuffix = ".applied"
        }
        register("both").apply {
            applicationIdSuffix = ".both"
        }
    }
}
`);
  const { declaredFlavors } = run(root);
  assert.deepEqual(
    declaredFlavors.map((f) => [f.flavor, f.applicationIdSuffix]),
    [['lazy', '.lazy'], ['applied', '.applied'], ['both', '.both']],
  );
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

const MIRRORED_FLAVORS = `
    productFlavors {
        create("development") { dimension = "env" }
        create("production") { dimension = "env" }
    }
`;

test('skips a com.android.test module that mirrors the app flavors', () => {
  const root = makeTempDir();
  writeTree(root, 'benchmark/build.gradle.kts', `plugins { id("com.android.test") }\nandroid {${MIRRORED_FLAVORS}}\n`);
  const { declaredFlavors, warnings } = run(root);
  assert.deepEqual(declaredFlavors, []);
  assert.deepEqual(warnings, []);
});

test('skips library modules applied by id, catalog alias or Groovy apply plugin', () => {
  const root = makeTempDir();
  writeTree(root, 'core/build.gradle.kts', `plugins { id("com.android.library") }\nandroid {${MIRRORED_FLAVORS}}\n`);
  writeTree(root, 'data/build.gradle.kts', `plugins { alias(libs.plugins.android.library) }\nandroid {${MIRRORED_FLAVORS}}\n`);
  writeTree(root, 'ui/build.gradle', `apply plugin: 'com.android.library'\nandroid {${MIRRORED_FLAVORS}}\n`);
  writeTree(root, 'macro/build.gradle.kts', `plugins { alias(libs.plugins.android.test) }\nandroid {${MIRRORED_FLAVORS}}\n`);
  writeTree(root, 'feature/build.gradle.kts', `plugins { alias(libs.plugins.example.android.library) }\nandroid {${MIRRORED_FLAVORS}}\n`);
  const { declaredFlavors, warnings } = run(root);
  assert.deepEqual(declaredFlavors, []);
  assert.deepEqual(warnings, []);
});

test('still counts an app module applied through a convention plugin', () => {
  const root = makeTempDir();
  writeTree(root, 'app/build.gradle.kts', `plugins { alias(libs.plugins.example.android.application) }\nandroid {${MIRRORED_FLAVORS}}\n`);
  writeConfig(root, 'app/src/development/google-services.json');
  const { declaredFlavors } = run(root);
  assert.deepEqual(declaredFlavors.map((f) => [f.module, f.flavor, f.hasConfig]), [
    ['app', 'development', true],
    ['app', 'production', false],
  ]);
});

const TWO_DIMENSIONS = `
android {
    flavorDimensions "env", "tier"
    productFlavors {
        dev { dimension "env" }
        prod { dimension "env" }
        free { dimension "tier" }
        paid { dimension "tier" }
    }
}
`;

test('a secondary dimension is served by the configs of the dimension that holds them', () => {
  const root = makeTempDir();
  writeTree(root, 'app/build.gradle', TWO_DIMENSIONS);
  writeConfig(root, 'app/src/dev/google-services.json');
  writeConfig(root, 'app/src/prod/google-services.json');
  const { declaredFlavors, warnings } = run(root);
  assert.deepEqual(declaredFlavors.map((f) => [f.flavor, f.dimension, f.hasConfig]), [
    ['dev', 'env', true],
    ['prod', 'env', true],
    ['free', 'tier', true],
    ['paid', 'tier', true],
  ]);
  assert.deepEqual(warnings, []);
});

test('with several dimensions, still warns for a flavor whose dimension siblings have configs', () => {
  const root = makeTempDir();
  writeTree(root, 'app/build.gradle', TWO_DIMENSIONS);
  writeConfig(root, 'app/src/dev/google-services.json');
  const { declaredFlavors, warnings } = run(root);
  assert.deepEqual(declaredFlavors.map((f) => [f.flavor, f.hasConfig]), [
    ['dev', true], ['prod', false], ['free', true], ['paid', true],
  ]);
  assert.deepEqual(warnings, [
    "app: flavor 'prod' has no google-services.json in the repo (likely injected by CI)",
  ]);
});

test('a flavor without a dimension joins the only named dimension', () => {
  const root = makeTempDir();
  writeTree(root, 'app/build.gradle', `
android {
    flavorDimensions "env"
    productFlavors {
        dev { dimension "env" }
        prod { applicationId "com.example.crashpilot" }
    }
}
`);
  writeConfig(root, 'app/src/dev/google-services.json');
  const { declaredFlavors } = run(root);
  assert.deepEqual(declaredFlavors.map((f) => [f.flavor, f.dimension, f.hasConfig]), [
    ['dev', 'env', true],
    ['prod', null, false],
  ]);
});

test('configs in build-type dirs serve every flavor', () => {
  const root = makeTempDir();
  writeTree(root, 'app/build.gradle', GROOVY_FLAVORS);
  writeConfig(root, 'app/src/debug/google-services.json');
  writeConfig(root, 'app/src/release/google-services.json');
  const { declaredFlavors, warnings } = run(root);
  assert.deepEqual(declaredFlavors.map((f) => f.hasConfig), [true, true, true]);
  assert.deepEqual(warnings, []);
});

test('combined and nested variant dirs count for the flavor they name', () => {
  const root = makeTempDir();
  writeTree(root, 'app/build.gradle', GROOVY_FLAVORS);
  writeConfig(root, 'app/src/developmentDebug/google-services.json');
  writeConfig(root, 'app/src/stage/release/google-services.json');
  const { declaredFlavors, warnings } = run(root);
  assert.deepEqual(declaredFlavors.map((f) => [f.flavor, f.hasConfig]), [
    ['development', true], ['stage', true], ['production', false],
  ]);
  assert.deepEqual(warnings, [
    "app: flavor 'production' has no google-services.json in the repo (likely injected by CI)",
  ]);
});

test('a build-type dir nesting a flavor dir counts for that flavor only', () => {
  const root = makeTempDir();
  writeTree(root, 'app/build.gradle', TWO_DIMENSIONS);
  writeConfig(root, 'app/src/release/prod/google-services.json');
  writeConfig(root, 'app/src/freeDevDebug/google-services.json');
  const { declaredFlavors } = run(root);
  assert.deepEqual(declaredFlavors.map((f) => [f.flavor, f.hasConfig]), [
    ['dev', true], ['prod', true], ['free', true], ['paid', false],
  ]);
});

test('a non-literal dimension suppresses coverage warnings for the module and warns once', () => {
  const root = makeTempDir();
  writeTree(root, 'app/build.gradle.kts', `
android {
    flavorDimensions += listOf(Dims.TIER, "env")
    productFlavors {
        create("free") { dimension = Dims.TIER }
        create("paid") { dimension = Dims.TIER }
        create("dev") { dimension = "env" }
    }
}
`);
  writeConfig(root, 'app/src/dev/google-services.json');
  const { declaredFlavors, warnings } = run(root);
  assert.equal(declaredFlavors.length, 3);
  assert.deepEqual(warnings, ['app: flavor dimensions not resolved (a flavor sets dimension from a non-literal value); config coverage not checked']);
});

test('flavorDimensions literals give dimension-less flavors their only dimension', () => {
  const root = makeTempDir();
  writeTree(root, 'app/build.gradle', `
android {
    flavorDimensions "env"
    productFlavors {
        dev { applicationId "com.example.crashpilot.dev" }
        prod { applicationId "com.example.crashpilot" }
    }
}
`);
  writeConfig(root, 'app/src/dev/google-services.json');
  const { declaredFlavors } = run(root);
  assert.deepEqual(declaredFlavors.map((f) => [f.flavor, f.hasConfig]), [['dev', true], ['prod', false]]);
});

test('skips KTS apply(plugin = "...") library modules and dynamic-feature modules', () => {
  const root = makeTempDir();
  const flavors = 'android { productFlavors { create("free") { } } }';
  writeTree(root, 'lib/build.gradle.kts', `apply(plugin = "com.android.library")\n${flavors}`);
  writeTree(root, 'feature/build.gradle.kts', `plugins { id("com.android.dynamic-feature") }\n${flavors}`);
  writeTree(root, 'feature2/build.gradle', `apply plugin: 'com.android.dynamic-feature'\n${flavors}`);
  const { declaredFlavors, warnings } = run(root);
  assert.deepEqual(declaredFlavors, []);
  assert.deepEqual(warnings, []);
});

test('a typo directory does not serve every flavor; main and declared build types do', () => {
  const root = makeTempDir();
  writeTree(root, 'app/build.gradle', GROOVY_FLAVORS);
  writeConfig(root, 'app/src/prdo/google-services.json');
  assert.deepEqual(run(root).declaredFlavors.map((f) => f.hasConfig), [false, false, false]);
  const main = makeTempDir();
  writeTree(main, 'app/build.gradle', GROOVY_FLAVORS);
  writeConfig(main, 'app/src/main/google-services.json');
  assert.deepEqual(run(main).declaredFlavors.map((f) => f.hasConfig), [true, true, true]);
  const custom = makeTempDir();
  writeTree(custom, 'app/build.gradle', GROOVY_FLAVORS.replace('productFlavors {', 'buildTypes { staging { } }\n    productFlavors {'));
  writeConfig(custom, 'app/src/staging/google-services.json');
  assert.deepEqual(run(custom).declaredFlavors.map((f) => f.hasConfig), [true, true, true]);
});
