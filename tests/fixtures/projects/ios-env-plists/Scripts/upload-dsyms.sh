#!/bin/sh
# Uploads dSYMs for the built configuration.
"${BUILD_DIR%/Build/*}/SourcePackages/checkouts/firebase-ios-sdk/Crashlytics/upload-symbols" -gsp "${SRCROOT}/App/Config/GoogleService-Info.plist" -p ios "${DWARF_DSYM_FOLDER_PATH}"
