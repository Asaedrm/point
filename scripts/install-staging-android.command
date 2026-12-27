#!/bin/sh
# Mac helper. Updates the connected Android over USB without clearing app data.
set -eu
cd "$(dirname "$0")/.."
sdk="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Library/Android/sdk}}"
export PATH="$sdk/platform-tools:$PATH"
apk=mobile/build/app/outputs/flutter-apk/app-debug.apk
if ! command -v adb >/dev/null || [ ! -s "$apk" ]; then
  echo 'Falta Android Platform Tools o el APK de staging en esta Mac.' >&2
  exit 1
fi
if ! unzip -p "$apk" assets/flutter_assets/kernel_blob.bin | LC_ALL=C grep -a -q 'https://api\.cobrario\.com'; then
  echo 'No se pudo verificar el destino de pruebas del APK.' >&2
  exit 1
fi
if ! adb -d get-state 2>/dev/null | grep -q '^device$'; then
  echo 'Conecta un solo teléfono Android por USB, desbloquéalo y acepta la depuración USB.' >&2
  exit 1
fi
echo "Actualizando Cobrario en $(adb -d shell getprop ro.product.model)"
adb -d install -r "$apk"
adb -d shell am start -W -n com.point.point/.MainActivity
adb -d shell dumpsys package com.point.point | grep -E 'versionName=|versionCode=|lastUpdateTime='
