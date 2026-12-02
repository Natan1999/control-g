#!/bin/bash
set -euo pipefail
# Isolated debug-only package: com.drandigital.controlg.nativeqa. Never install
# in place of the existing production app; the QA server only sees fixtures.
export CONTROL_G_NATIVE_QA=true
export VITE_CONTROL_G_NATIVE_QA=true
export VITE_CONTROL_G_BACKEND=native
export VITE_CONTROL_G_NATIVE_API_URL=http://127.0.0.1:8765
export VITE_NATIVE_BUILD=true
npx --no-install tsc --noEmit
npx --no-install vite build --outDir tmp/native-qa-dist
npx --no-install cap sync android
(cd android && ./gradlew --no-daemon testDebugUnitTest assembleDebug)
cp android/app/build/outputs/apk/debug/app-debug.apk tmp/control-g-nativeqa.apk
echo 'APK local de ensayo (no publicar): tmp/control-g-nativeqa.apk'
