#!/usr/bin/env bash
# Builds the Android demo (no Gradle: gradlew is a stub) with a saved synthetic RCA in the empty eval workspace.
set -eu
repo="$(cd "$(dirname "$0")/../.." && pwd)"
node "$repo/tests/e2e/make-fix-demo.js" "$PWD" --with-report
