#!/bin/bash
# Run Magerie with an optional example
#
# Usage:
#   ./run.sh              Build and run the main app
#   ./run.sh my-feature   Build and run an example
#   ./run.sh --prod       Force the PRODUCTION backend (api.magerie.com)
#   ./run.sh --local      Force the LOCAL backend (localhost:8788, wrangler dev)
#   ./run.sh --dev        Build, watch for changes, and run with live reload
#   ./run.sh --dev foo    Same but for an example
#   ./run.sh --port 7897  Override MCP server port (for running multiple instances)
#   ./run.sh --no-build   Skip C++ rebuild (use existing binary)
#   ./run.sh --steam      Build and run the STEAM channel (no updater)
#   ./run.sh --mal        Open assets/mal/library.mage (the bundled Asset Library) for editing
#   ./run.sh --open <f>   Open a specific .mage document (e.g. fixtures/fantasy-button.mage)
#   ./run.sh --dev-ui     Keep the UI injection surface so `magerie ui ...` / the ui_* MCP
#                         tools can see and click the running app (agent loop)
#   ./run.sh --background Open the window without activating the app (no focus steal):
#                         an agent launching Magerie while a person types elsewhere

set -e

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR"

DEV_MODE=false
SKIP_BUILD=false
# Distribution channel (#612): WHERE THE APP CAME FROM. Pinned on every
# configure, as an axis that is not passed keeps whatever the build cache holds.
STEAM_BUILD=false
# Backend target override. Empty = follow build mode (--dev is local, otherwise
# production), which is exactly what every existing command already did.
API_TARGET=""
EXAMPLE=""
MCP_PORT=""
OPEN_FILE=""
DEV_UI=""
BACKGROUND=""

# Parse arguments
while [ $# -gt 0 ]; do
    case "$1" in
        --dev) DEV_MODE=true ;;
        --local) API_TARGET="local" ;;
        --prod) API_TARGET="prod" ;;
        --no-build) SKIP_BUILD=true ;;
        --steam) STEAM_BUILD=true ;;
        --port) MCP_PORT="$2"; shift ;;
        --mal) OPEN_FILE="$SCRIPT_DIR/assets/mal/library.mage" ;;
        --open) OPEN_FILE="$2"; shift ;;
        --dev-ui) DEV_UI="1" ;;
        --background) BACKGROUND="1" ;;
        # An example name never starts with a dash, so an unknown flag is a
        # typo or a removed flag (--draft, #855): refuse it rather than build
        # an example called "--draft". scripts/check-removed-flags.mjs pins it.
        -*) echo "run.sh: unknown option '$1' (the usage at the top of run.sh lists them)" >&2; exit 2 ;;
        *) EXAMPLE="$1" ;;
    esac
    shift
done

if [ -n "$OPEN_FILE" ] && [ ! -f "$OPEN_FILE" ]; then
    echo "ERROR: file not found: $OPEN_FILE"
    exit 1
fi

# js/node_modules in step with js/package-lock.json (npm ci when not).
node "$SCRIPT_DIR/scripts/ensure-js-deps.mjs" || exit 1

# Build C++
BUILD_DIR="$SCRIPT_DIR/build"
APP_PATH="$BUILD_DIR/Magerie.app/Contents/MacOS/Magerie"

# The `|| echo OFF` is load-bearing, not stylistic: a command
# substitution's exit status becomes the assignment's, so the bare
# `&&` form returns 1 whenever the test is false and `set -e` kills the
# script silently. That cost a debugging round on this very line.
STEAM_FLAG=$([ "$STEAM_BUILD" = true ] && echo ON || echo OFF)
# Only non-default axes are named, so a plain run reads exactly as before.
if [ "$STEAM_BUILD" = true ]; then
    BUILD_LABEL="Magerie, Steam"
else
    BUILD_LABEL="Magerie"
fi
PLIST="$BUILD_DIR/Magerie.app/Contents/Info.plist"

# The CHANNEL cannot be read from CFBundleName - a Steam build is still
# called "Magerie" - which is how a stale
# MAGERIE_STEAM_BUILD stayed invisible while the name check printed a
# confident tick (#612). CMake stamps it into the plist (MagerieChannel:
# steam / direct). Sparkle linkage was the signal until dev builds dropped
# Sparkle (2026-10-11): every build this script makes is a dev build, so a
# direct one links no Sparkle either. A Steam build that links it is still
# wrong.
check_channel() {
    [ -f "$APP_PATH" ] || return 0
    local want built linked
    want="$([ "$STEAM_BUILD" = true ] && echo steam || echo direct)"
    built="$(/usr/libexec/PlistBuddy -c 'Print :MagerieChannel' "$PLIST" 2>/dev/null || echo "")"
    if [ "$built" != "$want" ]; then
        echo "ERROR: this is a ${want}-channel run, but build/ holds the '${built:-unstamped}' channel."
        echo "       The build directory was left configured for the other channel, or the"
        echo "       app predates the channel stamp. Drop --no-build."
        exit 1
    fi
    linked="$(otool -L "$APP_PATH" 2>/dev/null | grep -c -i sparkle || true)"
    if [ "$STEAM_BUILD" = true ] && [ "$linked" -ne 0 ]; then
        echo "ERROR: --steam asked for the Steam channel but the binary links Sparkle."
        exit 1
    fi
}

if [ "$SKIP_BUILD" = true ] && [ -f "$APP_PATH" ]; then
    # --no-build reuses whatever is already in build/, which may be the other
    # channel - so ask the bundle rather than assuming it matches.
    check_channel
    # Nor may it be older than src/ (scripts/source-stamp.mjs).
    node "$SCRIPT_DIR/scripts/source-stamp.mjs" --check "$APP_PATH" --how --no-build || exit 1
    echo "Skipping C++ build (--no-build), existing app is $BUILD_LABEL"
else
    echo "Building C++ app ($BUILD_LABEL)..."
    mkdir -p "$BUILD_DIR"
    cd "$BUILD_DIR"
    # Configure EVERY time with the channel pinned. Configuring only when
    # CMakeCache.txt is missing is silently wrong: `./run.sh --steam` then
    # `./run.sh` in the same build dir would reuse the cached
    # MAGERIE_STEAM_BUILD and run the previous channel. ~2s warm, against a
    # class of confusion that costs twenty minutes when it bites. Same
    # reasoning as release-mac.sh. The dev build pinned ON too (item 20): only
    # a dev build honours --dev-ui, and a release lane's OFF must not stick in
    # this cache.
    # Hot reload only for --dev (MAGERIE_HOT_RELOAD in CMakeLists.txt).
    HOT_RELOAD=OFF; [ "$DEV_MODE" = true ] && HOT_RELOAD=ON
    cmake -DMAGERIE_STEAM_BUILD="$STEAM_FLAG" -DMAGERIE_EDGE_BUILD=0 -DMAGERIE_DEV_BUILD=ON -DMAGERIE_HOT_RELOAD="$HOT_RELOAD" .. > /dev/null
    # pipefail so the cmake exit code propagates through the `tail` pipe —
    # without it a compile failure runs the stale binary (see make-fixture.sh
    # for the war story; #287 item 1).
    set -o pipefail
    # Bounded parallel compile at nice 10 (scripts/build-jobs.sh); nice exits
    # with cmake's status, so pipefail still sees a compile error.
    if ! nice -n 10 cmake --build . --parallel "$("$SCRIPT_DIR/scripts/build-jobs.sh")" 2>&1 | tail -5; then
        echo "ERROR: Failed to build C++ app"
        exit 1
    fi
    set +o pipefail
    cd "$SCRIPT_DIR"

    # Ask the built bundle what it is. The flag could be spelled right and
    # still produce the wrong app (a stale cache, a rename that missed a
    # variable); reading the plist is the check that can actually fail.
    check_channel
fi

# Build JS
if [ -n "$EXAMPLE" ]; then
    echo "Building example: $EXAMPLE"
    if [ "$DEV_MODE" = true ]; then
        cd js && node build.js --dev --example "$EXAMPLE" ${API_TARGET:+--api "$API_TARGET"}
    else
        cd js && node build.js --example "$EXAMPLE" ${API_TARGET:+--api "$API_TARGET"}
    fi
    cd ..
else
    echo "Building main app"
    if [ "$DEV_MODE" = true ]; then
        cd js && node build.js --dev ${API_TARGET:+--api "$API_TARGET"}
    else
        cd js && node build.js ${API_TARGET:+--api "$API_TARGET"}
    fi
    cd ..
fi

# Copy bundle to app bundle (fallback for release mode)
if ! cp js/dist/bundle.js build/Magerie.app/Contents/Resources/bundle.js; then
    echo "ERROR: Failed to copy bundle.js to app"
    exit 1
fi

# Sync ONLY delivery:"bundled" on-device AI models into the app bundle, mirroring
# the CMake allowlist (scripts/models.config.json). The CMake POST_BUILD copy only
# runs when the Magerie target relinks, so this also catches a model dropped in
# without a C++ change. assets/models/ holds ALL models (it's the publish source),
# so a blanket copy would wrongly re-bundle download-delivery models — read the
# config and copy only the bundled ones. Reset the dest first so download models
# (and stale copies from older builds) never linger.
if [ -d assets/models ] && [ -f scripts/models.config.json ]; then
    DEST="build/Magerie.app/Contents/Resources/assets/models"
    rm -rf "$DEST"
    mkdir -p "$DEST"
    for pkg in $(node -e 'const c=require("./scripts/models.config.json");for(const m of c.models)if(m.delivery==="bundled")console.log(m.pkg)'); do
        [ -d "assets/models/$pkg" ] && cp -R "assets/models/$pkg" "$DEST/"
    done
fi

# The built app runs as itself: a dev build is com.magerie.app.dev
# (CMakeLists.txt), so agents' runs (--dev-ui drives
# them) never write the real Magerie's preferences, caches or cookies, which
# macOS keys by bundle id, not HOME. Staged builds get the real id back from
# the staging script.
DEV_APP="$BUILD_DIR/Magerie.app"
DEV_EXE="$DEV_APP/Contents/MacOS/Magerie"

# Launch helper. With OPEN_FILE set, dispatch through `open -W -a` so the
# .app bundle's NSDocumentController loads the file via the standard
# openFile protocol; without a file, launch the binary directly (same as
# before — faster startup, no `open` indirection). Both forms block until
# the app exits, so the watcher cleanup trap fires correctly.
launch_magerie() {
    # Say which channel is starting: the window shows no sign of it.
    echo "▸ Launching $BUILD_LABEL"
    [ -n "$DEV_UI" ] && echo "▸ UI injection surface ON (--dev-ui): magerie ui tree / click / type ... work against this run"
    if [ -n "$OPEN_FILE" ]; then
        open -W ${BACKGROUND:+-g} -a "$DEV_APP" --env "MAGERIE_MCP_PORT=$MCP_PORT" --env "MAGERIE_DEV_UI=$DEV_UI" --env "MAGERIE_BACKGROUND=$BACKGROUND" "$OPEN_FILE"
    else
        MAGERIE_MCP_PORT="$MCP_PORT" MAGERIE_DEV_UI="$DEV_UI" MAGERIE_BACKGROUND="$BACKGROUND" "$DEV_EXE"
    fi
}

if [ "$DEV_MODE" = true ]; then
    # Start esbuild watch in background.
    # Use (cd && exec) so the subshell exec's into node — $! captures node's
    # PID directly, not a wrapper subshell that would leave node orphaned on kill.
    echo "Starting file watcher (live reload enabled)..."
    # The watch's first build rewrites the bundle, and an app already up
    # reloads on it before the document it opens (--mal, --open) is open:
    # build.js writes READY_FILE once that build is on disk.
    READY_FILE="$(mktemp -u "${TMPDIR:-/tmp}/magerie-watch-ready.XXXXXX")"
    if [ -n "$EXAMPLE" ]; then
        (cd js && exec node build.js --watch --ready "$READY_FILE" --example "$EXAMPLE" ${API_TARGET:+--api "$API_TARGET"}) &
    else
        (cd js && exec node build.js --watch --ready "$READY_FILE" ${API_TARGET:+--api "$API_TARGET"}) &
    fi
    WATCH_PID=$!

    # Kill watcher when script exits. build.js handles SIGTERM by disposing esbuild.
    # `|| true` on both: under `set -e` a failing command in an EXIT trap
    # overwrites the script's exit status (see test.sh cleanup; #287 item 2).
    trap 'kill $WATCH_PID 2>/dev/null || true; wait $WATCH_PID 2>/dev/null || true; rm -f "$READY_FILE"' EXIT

    # The app starts after the watch's first build: up to 60 s, less if the watcher exits.
    waited=0
    while [ ! -e "$READY_FILE" ] && kill -0 "$WATCH_PID" 2>/dev/null && [ "$waited" -lt 600 ]; do
        sleep 0.1
        waited=$((waited + 1))
    done
    if [ ! -e "$READY_FILE" ]; then
        echo "WARN: the watcher's first build is not on disk; the app may reload once as it starts"
    fi

    # Run the app (blocks until closed)
    launch_magerie
else
    # One-shot: just run the app
    launch_magerie
fi
