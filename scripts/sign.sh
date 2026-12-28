#!/bin/bash
set -euo pipefail

# Code-sign Magerie.app for distribution.
#
# Inside-out signing: sign every nested bundle/binary first, then the
# containing framework, then the app bundle. `--deep` is intentionally
# NOT used — Apple has been deprecating it (it can't apply helper-
# specific entitlements and silently re-signs things you didn't intend
# to). Modern guidance from Apple's notarization docs is explicit:
# sign nested code yourself.
#
# Sparkle's helpers (Autoupdate, Updater.app, Downloader.xpc,
# Installer.xpc) ship pre-signed by sparkle-project under their cert.
# Once embedded in our bundle and shipped under our Developer ID,
# Gatekeeper rejects mixed-identity signatures — so we re-sign every
# one under our cert.
#
# Helpers get hardened runtime + secure timestamp, no entitlements
# (they don't need JIT, network, or any other elevated capability).
# The main app gets the same plus Magerie.entitlements (just
# network.client for Sparkle's appcast fetch — no code-generation
# exceptions; QuickJS is a pure interpreter, see Magerie.entitlements).
#
# Usage: sign.sh [DEVELOPER_ID] [APP_PATH]
#   Or set DEVELOPER_ID env var.

DEVELOPER_ID="${1:-${DEVELOPER_ID:?Set DEVELOPER_ID env var or pass as \$1}}"
APP_PATH="${2:-build/Magerie.app}"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ENTITLEMENTS="${SCRIPT_DIR}/../Magerie.entitlements"

if [ ! -d "$APP_PATH" ]; then
    echo "Error: $APP_PATH not found. Build the app first." >&2
    exit 1
fi

if [ ! -f "$ENTITLEMENTS" ]; then
    echo "Error: Entitlements file not found at $ENTITLEMENTS" >&2
    exit 1
fi

echo "▸ Signing $APP_PATH inside-out as: $DEVELOPER_ID"

# Sign a single helper (Mach-O binary or .app/.xpc/.framework bundle)
# with hardened runtime + secure timestamp, no entitlements. Quiet on
# success (codesign is noisy by default).
sign_helper() {
    local path="$1"
    if [ ! -e "$path" ]; then
        return 0
    fi
    echo "  · $(basename "$path")"
    codesign --force \
        --options runtime \
        --timestamp \
        --sign "$DEVELOPER_ID" \
        "$path"
}

SPARKLE_PATH="$APP_PATH/Contents/Frameworks/Sparkle.framework"

if [ -d "$SPARKLE_PATH" ]; then
    SPARKLE_VERSION="$SPARKLE_PATH/Versions/B"

    # 1) XPC services (sandboxed helpers — deepest first)
    sign_helper "$SPARKLE_VERSION/XPCServices/Downloader.xpc"
    sign_helper "$SPARKLE_VERSION/XPCServices/Installer.xpc"

    # 2) Autoupdate (bare Mach-O binary)
    sign_helper "$SPARKLE_VERSION/Autoupdate"

    # 3) Updater.app (UI helper bundle — codesign re-signs its
    #    CFBundleExecutable when signing the bundle itself)
    sign_helper "$SPARKLE_VERSION/Updater.app"

    # 4) Sparkle.framework itself (signs the Versions/B/Sparkle dylib
    #    and reseals the framework structure with all the nested
    #    signatures we just produced)
    sign_helper "$SPARKLE_PATH"
fi

# 5) magerie-route, the shell command's router (Contents/MacOS, beside
#    the app binary; docs/design/driving-magerie.md section 2).
sign_helper "$APP_PATH/Contents/MacOS/magerie-route"

# 6) Voice Notes' speech library (a bare dylib the app loads with dlopen; the
#    hardened runtime's library validation needs it signed by the same team).
sign_helper "$APP_PATH/Contents/Frameworks/libMagerieSpeech.dylib"

# 7) Main app bundle, with our entitlements. codesign re-signs the
#    Magerie executable inside; it doesn't recurse into Frameworks/
#    without --deep, which is what we want — they're already signed.
echo "  · Magerie.app (with entitlements)"
codesign --force \
    --options runtime \
    --timestamp \
    --entitlements "$ENTITLEMENTS" \
    --sign "$DEVELOPER_ID" \
    "$APP_PATH"

echo "▸ Verifying"
codesign --verify --deep --strict --verbose=2 "$APP_PATH" 2>&1 | tail -5

echo "✓ Signing complete."
