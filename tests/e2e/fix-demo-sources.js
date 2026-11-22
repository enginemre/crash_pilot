// Source text of the gate demo project. All names are synthetic. The two crash lines are pinned to the Crashlytics
// fixtures: CartViewModel.kt:142 in tests/fixtures/rca and CheckoutActivity.kt:57 in tests/fixtures/fix-lifecycle.
export const PACKAGE = 'com.example.crashpilot';
export const CART_PATH = 'app/src/main/java/com/example/crashpilot/checkout/CartViewModel.kt';
export const ACTIVITY_PATH = 'app/src/main/java/com/example/crashpilot/checkout/CheckoutActivity.kt';
export const TEST_PATH = 'app/src/test/java/com/example/crashpilot/checkout/CartViewModelTest.kt';

export const CART_CRASH_LINE = 142;
export const ACTIVITY_CRASH_LINE = 57;
export const COUPON_CHECK = 'check(!expired) { "Coupon expired" }';
export const COUPON_FALLBACK = 'if (expired) return false';
const LIFECYCLE_CHECK = 'check(!stateSaved) { "Can not perform this action after onSaveInstanceState" }';
const SYNTHETIC_NOTE = '// Synthetic demo code: not real application code.';
const BLOCK_LINES = 5;

const joinLines = (lines) => `${lines.join('\n')}\n`;

// Whole blocks first, then blank lines, so the next line lands on exactly `length + 1`.
function padTo(lines, length, block) {
  let count = 1;
  while (lines.length + BLOCK_LINES <= length) lines.push(...block(count++));
  while (lines.length < length) lines.push('');
  return lines;
}

const stepBlock = (n) => [`    fun step${n}(value: Int): Int {`, '        val doubled = value * 2', `        return doubled + ${n}`, '    }', ''];
const traceBlock = (n) => [`    private fun trace${n}(): String {`, `        val label = "checkout-${n}"`, '        return label', '    }', ''];

function assertLine(lines, number, expected) {
  if (lines[number - 1].trim() !== expected) throw new Error(`demo source drifted: line ${number} is not ${expected}`);
}

/** CartViewModel.kt with applyCoupon's first body line (line 142) chosen by `firstLine`; undefined omits it. */
export function cartViewModelSource(firstLine) {
  const header = [
    `package ${PACKAGE}.checkout`, '', SYNTHETIC_NOTE, 'class CartViewModel {',
    '    private val discounts = mapOf("SPRING25" to 25, "WELCOME10" to 10)', '    var appliedPercent: Int = 0', '        private set', '',
  ];
  const doc = ['    // Applies a coupon code at checkout.', '    // Returns false when the code is unknown.'];
  const lines = padTo(header, CART_CRASH_LINE - 2 - doc.length, stepBlock);
  lines.push(...doc, '    fun applyCoupon(code: String, expired: Boolean): Boolean {');
  if (firstLine !== undefined) lines.push(`        ${firstLine}`);
  lines.push('        val percent = discounts[code] ?: return false', '        appliedPercent = percent', '        return true', '    }', '}');
  if (firstLine !== undefined) assertLine(lines, CART_CRASH_LINE, firstLine);
  return joinLines(lines);
}

export function checkoutActivitySource() {
  const header = [
    `package ${PACKAGE}.checkout`, '', 'import android.app.Activity', 'import android.os.Bundle', '', SYNTHETIC_NOTE,
    'class CheckoutActivity : Activity() {', '    private var stateSaved = false', '',
    '    override fun onSaveInstanceState(outState: Bundle) {', '        super.onSaveInstanceState(outState)', '        stateSaved = true', '    }', '',
  ];
  const lines = padTo(header, ACTIVITY_CRASH_LINE - 2, traceBlock);
  lines.push('    override fun onResume() {', `        ${LIFECYCLE_CHECK}`, '        super.onResume()', '    }', '}');
  assertLine(lines, ACTIVITY_CRASH_LINE, LIFECYCLE_CHECK);
  return joinLines(lines);
}

export const cartViewModelTestSource = () => joinLines([
  `package ${PACKAGE}.checkout`, '', 'import org.junit.Assert.assertEquals', 'import org.junit.Assert.assertFalse', 'import org.junit.Assert.assertTrue',
  'import org.junit.Test', '', 'class CartViewModelTest {', '    @Test', '    fun applyCoupon_knownCode_appliesDiscount() {',
  '        val cart = CartViewModel()', '        assertTrue(cart.applyCoupon("SPRING25", expired = false))', '        assertEquals(25, cart.appliedPercent)', '    }', '',
  '    @Test', '    fun applyCoupon_unknownCode_isRejected() {', '        assertFalse(CartViewModel().applyCoupon("NOPE", expired = false))', '    }', '}',
]);

export const GITIGNORE = 'build/\n.gradle/\nlocal.properties\n';

// Just enough for `gradle wrapper` to run in an empty project without resolving any plugin.
export const BOOTSTRAP_SETTINGS = 'rootProject.name = "crashpilot-demo"\n';

export const SETTINGS = joinLines([
  'pluginManagement {', '    repositories {', '        google()', '        mavenCentral()', '        gradlePluginPortal()', '    }', '}', '',
  'dependencyResolutionManagement {', '    repositories {', '        google()', '        mavenCentral()', '    }', '}', '',
  'rootProject.name = "crashpilot-demo"', 'include(":app")',
]);

export const ROOT_BUILD = joinLines(['plugins {', '    id("com.android.application") version "9.4.1" apply false', '}']);

/** The app module build file for one release; AGP 9 compiles the Kotlin sources itself. */
export const appBuild = ({ versionName, versionCode }) => joinLines([
  'plugins {', '    id("com.android.application")', '}', '',
  'android {', `    namespace = "${PACKAGE}"`, '    compileSdk = 36', '',
  '    defaultConfig {', `        applicationId = "${PACKAGE}"`, '        minSdk = 24', '        targetSdk = 36',
  `        versionCode = ${versionCode}`, `        versionName = "${versionName}"`, '    }', '}', '',
  'dependencies {', '    testImplementation("junit:junit:4.13.2")', '}',
]);

export const MANIFEST = joinLines([
  '<?xml version="1.0" encoding="utf-8"?>', '<manifest xmlns:android="http://schemas.android.com/apk/res/android">',
  '    <application android:label="CrashPilot Demo">', '        <activity android:name=".checkout.CheckoutActivity" android:exported="true">',
  '            <intent-filter>', '                <action android:name="android.intent.action.MAIN" />',
  '                <category android:name="android.intent.category.LAUNCHER" />', '            </intent-filter>', '        </activity>', '    </application>', '</manifest>',
]);
