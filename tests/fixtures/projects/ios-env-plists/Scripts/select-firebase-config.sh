#!/bin/sh
# Copies the environment's Firebase config over the default plist before the build.
cp "${SRCROOT}/App/Config/GoogleService-Info-${APP_ENV}.plist" "${SRCROOT}/App/Config/GoogleService-Info.plist"
