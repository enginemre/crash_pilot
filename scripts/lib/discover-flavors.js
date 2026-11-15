import { posix } from 'node:path';
import { readCapped } from './read-capped.js';
import { parseProductFlavors, stripGradleComments } from './gradle-text.js';

const GRADLE_BUILD_FILE = /(?:^|\/)build\.gradle(?:\.kts)?$/;
const CONFIG_NAME = 'google-services.json';

function modulePrefix(module) {
  return module === '.' ? '' : `${module}/`;
}

/** google-services.json in src/<flavor>/ or at the module root (which serves every flavor). */
function hasFlavorConfig(fileSet, module, flavor) {
  const prefix = modulePrefix(module);
  return fileSet.has(`${prefix}src/${flavor}/${CONFIG_NAME}`) || fileSet.has(`${prefix}${CONFIG_NAME}`);
}

function readFlavors(root, buildFile) {
  const text = readCapped(root, buildFile);
  return text === null ? [] : parseProductFlavors(stripGradleComments(text)) ?? [];
}

function toDeclaredFlavor(flavor, buildFile, fileSet) {
  const module = posix.dirname(buildFile);
  return {
    platform: 'android',
    module,
    flavor: flavor.name,
    applicationId: flavor.applicationId,
    applicationIdSuffix: flavor.applicationIdSuffix,
    buildFile,
    hasConfig: hasFlavorConfig(fileSet, module, flavor.name),
  };
}

function missingConfigWarning({ module, flavor }) {
  return `${module}: flavor '${flavor}' has no google-services.json in the repo (likely injected by CI)`;
}

/** Product flavors declared in Gradle build files, and whether each has a google-services.json in the repo. */
export function discoverDeclaredFlavors(root, files) {
  const fileSet = new Set(files);
  const declaredFlavors = files
    .filter((file) => GRADLE_BUILD_FILE.test(file))
    .flatMap((buildFile) => readFlavors(root, buildFile).map((f) => toDeclaredFlavor(f, buildFile, fileSet)));
  const warnings = declaredFlavors.filter((f) => !f.hasConfig).map(missingConfigWarning);
  return { declaredFlavors, warnings };
}
