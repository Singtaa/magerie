#!/bin/bash
# Magerie Fixture Builder
# Builds a `.mage` document fixture by running the engine in headless
# test mode with a fixture-specific JS bundle. The fixture's builder
# function constructs the document graph in-memory, calls createDocument
# + handle.save, then exits the engine.
#
# Usage:
#   ./make-fixture.sh <name> [--out <path>]
#
# Where <name> matches a key in `js/src/fixtures/index.ts`'s registry
# (and a file at `js/src/fixtures/<name>.ts` exporting a `FixtureSpec`).
#
# Output:
#   With no --out, the .mage lands at the spec's default path (usually
#   `fixtures/<name>.mage` relative to the repo root). With --out, the
#   override wins. The override may be:
#     • a full file path (e.g. ~/boards/my-dirt.mage)
#     • a directory (e.g. ~/Documents/Mage\ files/) — the script appends
#       `<name>.mage` automatically
#   `~` is expanded; the parent directory is created if missing.
#
# See `js/src/fixtures/README.md` for the full subsystem doc.

set -e

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
BOLD='\033[1m'
NC='\033[0m'

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BUILD_DIR="$SCRIPT_DIR/build"
JS_DIR="$SCRIPT_DIR/js"

FIXTURE_NAME=""
OUT_OVERRIDE=""
while [[ $# -gt 0 ]]; do
    case "$1" in
        --out)
            OUT_OVERRIDE="$2"
            shift 2
            ;;
        -h|--help)
            FIXTURE_NAME=""
            break
            ;;
        *)
            if [ -z "$FIXTURE_NAME" ]; then
                FIXTURE_NAME="$1"
            else
                echo "Error: unexpected argument '$1'" >&2
                exit 1
            fi
            shift
            ;;
    esac
done

if [ -z "$FIXTURE_NAME" ]; then
    echo "Magerie Fixture Builder"
    echo ""
    echo "Usage:"
    echo "  ./make-fixture.sh <name> [--out <path>]"
    echo ""
    echo "  <name>           Fixture key (see list below)"
    echo "  --out <path>     Override the fixture's default output path."
    echo "                   Accepts a file path or a directory (with or"
    echo "                   without trailing slash); ~ is expanded; the"
    echo "                   parent directory is created if missing."
    echo ""
    echo "Available fixtures:"
    if [ -d "$JS_DIR/src/fixtures" ]; then
        ls "$JS_DIR/src/fixtures" \
            | grep -E '^[^_].*\.ts$' \
            | grep -vE '^(runner|helpers|index)\.ts$' \
            | sed 's/\.ts$//' \
            | sed 's/^/  - /'
    fi
    exit 0
fi

# Resolve --out: expand ~, treat trailing-slash or existing-directory as
# a destination folder (append <name>.mage), then ensure the parent
# exists so createDocument can write into it.
if [ -n "$OUT_OVERRIDE" ]; then
    # Expand leading ~ (bash doesn't tilde-expand inside a quoted string).
    OUT_OVERRIDE="${OUT_OVERRIDE/#\~/$HOME}"
    if [ -d "$OUT_OVERRIDE" ] || [[ "$OUT_OVERRIDE" == */ ]]; then
        OUT_OVERRIDE="${OUT_OVERRIDE%/}/${FIXTURE_NAME}.mage"
    fi
    mkdir -p "$(dirname "$OUT_OVERRIDE")"
fi

echo -e "${BOLD}${BLUE}Magerie Fixture Builder${NC}"
echo -e "Building fixture: ${BOLD}$FIXTURE_NAME${NC}"
echo ""

# js/node_modules in step with js/package-lock.json (npm ci when not).
node "$SCRIPT_DIR/scripts/ensure-js-deps.mjs" || exit 1

# Step 1: Build the fixtures bundle for the requested name. The --out
# override (if any) is baked into the bundle as a compile-time define so
# the runner can prefer it over the spec's default.
echo -e "${YELLOW}▸ Building JS fixtures bundle...${NC}"
cd "$JS_DIR"
BUILD_ARGS=("$FIXTURE_NAME")
if [ -n "$OUT_OVERRIDE" ]; then
    BUILD_ARGS+=("--out" "$OUT_OVERRIDE")
fi
set -o pipefail
if ! npm run build:fixture -- "${BUILD_ARGS[@]}" 2>&1 | grep -v "^>" | grep -v "^$"; then
    echo -e "${RED}✗ Failed to build fixtures bundle${NC}"
    exit 1
fi
set +o pipefail
echo -e "${GREEN}✓ Fixtures bundle built${NC}"
echo ""

# Step 2: Build the C++ app (incremental — usually a no-op).
# `set -o pipefail` is critical here: without it, the exit code of the
# pipeline below is the exit code of `tail`, not `cmake --build`, so a
# C++ compile failure silently passes through (the bug that bit us when
# ElementPrototypeGraphics.cpp went out of sync with IRenderer.h: the
# script reported success while the binary stayed unlinked and the
# running engine had the old shader source).
APP_PATH="$BUILD_DIR/Magerie.app/Contents/MacOS/Magerie"
echo -e "${YELLOW}▸ Building C++ app...${NC}"
mkdir -p "$BUILD_DIR"
cd "$BUILD_DIR"
# Configured every time as a dev build, like test.sh: without the flag a fresh
# copy builds the real app's identity.
cmake -DMAGERIE_STEAM_BUILD=OFF -DMAGERIE_EDGE_BUILD=0 -DMAGERIE_DEV_BUILD=ON -DMAGERIE_HOT_RELOAD=OFF .. > /dev/null || exit 1
set -o pipefail
# Bounded parallel compile at nice 10 (scripts/build-jobs.sh).
if ! nice -n 10 cmake --build . --parallel "$("$SCRIPT_DIR/scripts/build-jobs.sh")" 2>&1 | tail -20; then
    echo -e "${RED}✗ Failed to build C++ app${NC}"
    exit 1
fi
set +o pipefail
echo -e "${GREEN}✓ C++ app built${NC}"
echo ""

# Step 3: Stage the bundle. The engine looks for test-bundle.js inside
# Magerie.app/Contents/Resources when --test has no explicit path, but we
# pass the path explicitly via --test=<path> so we can keep the fixtures
# bundle separate from the test bundle (and not stomp on it).
FIXTURES_BUNDLE="$JS_DIR/dist/fixtures-bundle.js"
if [ ! -f "$FIXTURES_BUNDLE" ]; then
    echo -e "${RED}✗ Fixtures bundle missing at $FIXTURES_BUNDLE${NC}"
    exit 1
fi

# Step 4: Run the engine headlessly against the fixtures bundle. The
# bundle's index.ts dispatches on the compile-time __FIXTURE_NAME__ and
# calls magerie.exitApp(...) when done — fail-fast posture, exit code
# propagates from the runner.
# A clone of the built app under its own bundle id (scripts/harness-app.mjs),
# so a fixture build never writes the real Magerie's preferences or caches.
MAGERIE_BIN="$(node "$SCRIPT_DIR/scripts/harness-app.mjs" "$BUILD_DIR/Magerie.app" --exe)" || {
    echo -e "${RED}✗ could not make the harness copy of the app${NC}"
    exit 1
}

# cd back to repo root so the fixture's relative outputPath
# ("fixtures/<name>.mage") lands at <repo>/fixtures/<name>.mage.
cd "$SCRIPT_DIR"
mkdir -p fixtures

TIMEOUT_CMD=""
if command -v gtimeout &> /dev/null; then
    TIMEOUT_CMD="gtimeout 60"
elif command -v timeout &> /dev/null; then
    TIMEOUT_CMD="timeout 60"
fi

echo -e "${YELLOW}▸ Running headless engine...${NC}"
echo ""
EXIT_CODE=0
if [ -n "$TIMEOUT_CMD" ]; then
    $TIMEOUT_CMD "$MAGERIE_BIN" --test="$FIXTURES_BUNDLE" --headless || EXIT_CODE=$?
else
    "$MAGERIE_BIN" --test="$FIXTURES_BUNDLE" --headless || EXIT_CODE=$?
fi

echo ""
if [ "$EXIT_CODE" -ne 0 ]; then
    echo -e "${RED}✗ Fixture build failed (engine exit code $EXIT_CODE)${NC}"
    exit "$EXIT_CODE"
fi

echo -e "${GREEN}${BOLD}✓ Fixture built successfully${NC}"
