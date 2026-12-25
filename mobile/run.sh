#!/bin/sh
set -eu
cd "$(dirname "$0")"
if [ -x ../.tools/flutter/bin/flutter ]; then
  export PATH="$PWD/../.tools/flutter/bin:$PATH"
fi
exec flutter run "$@"
