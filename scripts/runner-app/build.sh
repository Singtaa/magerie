#!/bin/bash
# Builds MagerieRunner.app (README.md here) once, outside every checkout, at
# ~/Library/Application Support/Magerie/MagerieRunner.app (NP_RUNNER overrides). Its audio grant
# belongs to this build's signature, so a built copy is kept: --force replaces it, and then the
# grant has to be given again (README.md, "The grant").
#
#   scripts/runner-app/build.sh [--force]
set -eu
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEST="${NP_RUNNER:-$HOME/Library/Application Support/Magerie/MagerieRunner.app}"
[ "$(uname)" = Darwin ] || { echo "runner-app: macOS only" >&2; exit 2; }
if [ -e "$DEST" ] && [ "${1:-}" != --force ]; then
    echo "runner-app: $DEST is built; --force replaces it, and its audio grant must then be given again" >&2
    exit 2
fi
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
app="$tmp/MagerieRunner.app"
mkdir -p "$app/Contents/MacOS"
cp "$DIR/Info.plist" "$app/Contents/Info.plist"
clang -fobjc-arc -O2 -framework AppKit "$DIR/main.m" -o "$app/Contents/MacOS/MagerieRunner"
codesign -s - --force "$app" 2> /dev/null
mkdir -p "$(dirname "$DEST")"
rm -rf "$DEST" "$DEST.granted"
mv "$app" "$DEST"
echo "runner-app: built $DEST; normal-prio.sh uses it once a verified run grants it (scripts/runner-app/verify.sh)"
