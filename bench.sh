#!/bin/bash
# Magerie Benchmark Runner
# Usage: ./bench.sh [options]
#
# Options:
#   --build, -b           Force rebuild of C++ app
#   --filter <pattern>    Only run benchmarks matching pattern
#   --save-baseline       Run benchmarks and save results as baseline
#   --compare             Run benchmarks and compare against saved baseline
#   --runs N              Launch the bench N times; a row's time is its median
#                         across them (default 5 with --save-baseline, 3 with
#                         --compare, else 1)
#   --app                 Real-app timing instead (scripts/bench-app.mjs): agent
#                         edits and hand gestures on a 160-node board in the
#                         real app, arms interleaved; takes --arm NAME=App.app[,bundle.js]
#                         (repeatable), --rounds N, --steps agent,hand, --reps N,
#                         --profile, --keep, --out FILE. macOS.
#   --help, -h            Show this help message

set -e

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
BOLD='\033[1m'
NC='\033[0m' # No Color

# Script directory
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BUILD_DIR="$SCRIPT_DIR/build"
JS_DIR="$SCRIPT_DIR/js"
BASELINE_FILE="$SCRIPT_DIR/.bench-baseline.json"

# Parse arguments
FORCE_BUILD=false
FILTER=""
SAVE_BASELINE=false
COMPARE=false
RUNS=""
APP_MODE=false
APP_ARGS=()
APP_ARMS=false

while [[ $# -gt 0 ]]; do
    case $1 in
        --build|-b)
            FORCE_BUILD=true
            shift
            ;;
        --filter)
            FILTER="$2"
            shift 2
            ;;
        --save-baseline)
            SAVE_BASELINE=true
            shift
            ;;
        --compare)
            COMPARE=true
            shift
            ;;
        --runs)
            RUNS="$2"
            shift 2
            ;;
        --app)
            APP_MODE=true
            shift
            ;;
        --arm|--rounds|--steps|--reps|--out)
            [ "$1" = "--arm" ] && APP_ARMS=true
            APP_ARGS+=("$1" "$2")
            shift 2
            ;;
        --profile|--keep)
            APP_ARGS+=("$1")
            shift
            ;;
        --help|-h)
            echo "Magerie Benchmark Runner"
            echo ""
            echo "Usage: ./bench.sh [options]"
            echo ""
            echo "Options:"
            echo "  --build, -b           Force rebuild of C++ app"
            echo "  --filter <pattern>    Only run benchmarks matching pattern"
            echo "  --save-baseline       Run benchmarks and save results as baseline"
            echo "  --compare             Run benchmarks and compare against saved baseline"
            echo "  --runs N              Launch the bench N times; a row's time is its median across"
            echo "                        them, and a baseline's spread sets each row's threshold"
            echo "                        (default 5 with --save-baseline, 3 with --compare, else 1)"
            echo "  --app                 Real-app timing (scripts/bench-app.mjs): agent edits and"
            echo "                        hand gestures on a 160-node board, arms interleaved."
            echo "                        --arm NAME=App.app[,bundle.js] (repeatable; default:"
            echo "                        build/Magerie.app + js/dist/bundle.js), --rounds N,"
            echo "                        --steps agent,hand (hand: dev builds), --reps N,"
            echo "                        --profile (JS sampler), --keep (scratch world), --out FILE."
            echo "                        App Nap off; pri, power and lock state on every step. macOS."
            echo "                        Stops at a 20% battery floor (BENCH_APP_BATTERY_FLOOR)."
            echo "                        Outside load: a step whose other processes sum to one core"
            echo "                        (100% CPU, BENCH_APP_OUTSIDE_CPU) or more is flagged contaminated:"
            echo "                        the sum, since load beside a run is usually several processes"
            echo "                        at once (tsc + eslint + a build); WindowServer and kernel_task"
            echo "                        (which the app's own frames load) are not counted."
            echo "                        A flagged step that is Spotlight, backupd or softwareupdate is"
            echo "                        real outside load too: re-take the arm; don't raise the threshold."
            echo "                        BENCH_APP_FAKE_BATTERY=<n> is test-only: it replaces the"
            echo "                        battery reading to prove the floor; never set it for a real run."
            echo "                        BENCH_APP_SABOTAGE_SELF=app|sampler is test-only too: it counts"
            echo "                        that process as outside load so the self-exclusion check fails (exit 4)."
            echo "  --help, -h            Show this help message"
            exit 0
            ;;
        *)
            echo -e "${RED}Unknown option: $1${NC}"
            exit 1
            ;;
    esac
done

echo -e "${BOLD}${BLUE}Magerie Benchmark Runner${NC}"
echo ""

if [ "$APP_MODE" = false ] && [ ${#APP_ARGS[@]} -gt 0 ]; then
    echo -e "${RED}${APP_ARGS[0]} belongs to --app (real-app timing)${NC}"
    exit 2
fi

# js/node_modules in step with js/package-lock.json (npm ci when not).
node "$SCRIPT_DIR/scripts/ensure-js-deps.mjs" || exit 1

# Real-app timing (#822 item 16): scripts/bench-app.mjs drives the real app
# through the agent server and the ui verbs. A timed run: the scheduler band
# and Terminal checks golden-path.sh makes come first (scripts/normal-prio.sh
# from an agent session).
if [ "$APP_MODE" = true ]; then
    if [ -n "$FILTER" ] || [ "$SAVE_BASELINE" = true ] || [ "$COMPARE" = true ]; then
        echo -e "${RED}--app takes no --filter, --save-baseline or --compare: interleaved arms are its comparison${NC}"
        exit 2
    fi
    "$SCRIPT_DIR/scripts/sched-band.sh" full $$ "./bench.sh --app ${APP_ARGS[*]}" || exit 1
    if [ "$APP_ARMS" = false ]; then
        # The default arm runs this tree: build/Magerie.app with a fresh js/dist/bundle.js.
        if [ ! -f "$BUILD_DIR/Magerie.app/Contents/MacOS/Magerie" ] || [ "$FORCE_BUILD" = true ]; then
            echo -e "${YELLOW}▸ Building C++ app...${NC}"
            mkdir -p "$BUILD_DIR"
            ( cd "$BUILD_DIR" && cmake -DMAGERIE_STEAM_BUILD=OFF -DMAGERIE_EDGE_BUILD=0 -DMAGERIE_DEV_BUILD=ON -DMAGERIE_HOT_RELOAD=OFF .. > /dev/null && nice -n 10 cmake --build . --parallel "$("$SCRIPT_DIR/scripts/build-jobs.sh")" 2>&1 | tail -5; exit "${PIPESTATUS[0]}" ) || {
                echo -e "${RED}✗ Failed to build C++ app${NC}"
                exit 1
            }
        fi
        echo -e "${YELLOW}▸ Building the JS bundle...${NC}"
        ( cd "$JS_DIR" && nice -n 10 npm run build > /dev/null 2>&1 ) || {
            echo -e "${RED}✗ Failed to build the JS bundle (cd js && npm run build)${NC}"
            exit 1
        }
    fi
    # An idle sleep mid-run lands in whichever step is timing (see below).
    if command -v caffeinate &> /dev/null; then
        ( caffeinate -i -w $$ > /dev/null 2>&1 & )
    fi
    exec node "$SCRIPT_DIR/scripts/bench-app.mjs" "${APP_ARGS[@]}"
fi

# Step 1: Build JS benchmark bundle
BENCH_CMD="npm run build:bench"
if [ -n "$FILTER" ]; then
    BENCH_CMD="node build.js --bench --filter $FILTER"
fi

echo -e "${YELLOW}▸ Building JS benchmark bundle...${NC}"
cd "$JS_DIR"
# pipefail so the npm/node exit code propagates through the `grep` pipes —
# without it a bundle failure silently benches the stale bundle (same class
# as test.sh's npm pipe; #287 item 1).
set -o pipefail
if ! $BENCH_CMD 2>&1 | grep -v "^>" | grep -v "^$"; then
    echo -e "${RED}✗ Failed to build JS benchmark bundle${NC}"
    exit 1
fi
set +o pipefail
echo -e "${GREEN}✓ JS benchmark bundle built${NC}"
echo ""

# Step 2: Build C++ app if needed
APP_PATH="$BUILD_DIR/Magerie.app/Contents/MacOS/Magerie"

if [ ! -f "$APP_PATH" ] || [ "$FORCE_BUILD" = true ]; then
    echo -e "${YELLOW}▸ Building C++ app...${NC}"
    mkdir -p "$BUILD_DIR"
    cd "$BUILD_DIR"

    # A dev build every time, as test.sh configures it.
    cmake -DMAGERIE_STEAM_BUILD=OFF -DMAGERIE_EDGE_BUILD=0 -DMAGERIE_DEV_BUILD=ON -DMAGERIE_HOT_RELOAD=OFF .. > /dev/null || exit 1

    # pipefail: see the npm pipe above — a compile failure must not silently
    # bench the stale binary (#287 item 1).
    set -o pipefail
    # Bounded parallel compile at nice 10 (scripts/build-jobs.sh).
    if ! nice -n 10 cmake --build . --parallel "$("$SCRIPT_DIR/scripts/build-jobs.sh")" 2>&1 | tail -5; then
        echo -e "${RED}✗ Failed to build C++ app${NC}"
        exit 1
    fi
    set +o pipefail
    echo -e "${GREEN}✓ C++ app built${NC}"
    echo ""
else
    echo -e "${BLUE}▸ C++ app exists, skipping build (use --build to force)${NC}"
    echo ""
fi

# Step 3: Swap bench bundle into test-bundle.js location
# The ScriptLoader in debug mode loads from js/dist/test-bundle.js relative paths,
# so we swap it in and restore after running.
echo -e "${YELLOW}▸ Installing benchmark bundle...${NC}"
TEST_BUNDLE="$JS_DIR/dist/test-bundle.js"
BACKUP=""
if [ -f "$TEST_BUNDLE" ]; then
    BACKUP="$JS_DIR/dist/test-bundle.js.bak"
    cp "$TEST_BUNDLE" "$BACKUP"
fi
cp "$JS_DIR/dist/bench-bundle.js" "$TEST_BUNDLE"
echo -e "${GREEN}✓ Benchmark bundle installed${NC}"
echo ""

# Restore test-bundle.js on exit (success or failure)
cleanup() {
    if [ -n "$BACKUP" ] && [ -f "$BACKUP" ]; then
        mv "$BACKUP" "$TEST_BUNDLE"
    elif [ -z "$BACKUP" ]; then
        rm -f "$TEST_BUNDLE"
    fi
}
trap cleanup EXIT

# Hold the Mac awake while benchmarks run: an idle sleep mid-run lands in
# whichever bench is timing and reads as a regression (see test.sh, #704).
if command -v caffeinate &> /dev/null; then
    ( caffeinate -i -w $$ > /dev/null 2>&1 & )
fi

# Step 4: Run benchmarks
echo -e "${YELLOW}▸ Running benchmarks...${NC}"
echo ""

cd "$BUILD_DIR"

# A clone of the built app under its own bundle id (scripts/harness-app.mjs),
# so a bench run never writes the real Magerie's preferences or caches. Made
# here, after the bench bundle is in place (it is a copy).
BENCH_BIN="$(node "$SCRIPT_DIR/scripts/harness-app.mjs" "$BUILD_DIR/Magerie.app" --exe)" || {
    echo -e "${RED}✗ could not make the harness copy of the app${NC}"
    exit 1
}
# App Nap drops a Magerie that is not frontmost to the background band
# (ps pri 4) within about a minute, which roughly doubles the timings and
# makes them bimodal (an A/B showed it). A --test run holds an activity that
# opts it out (main.mm, #820). The app's pri is sampled through the run
# and printed with the results, so a number measured off the normal band
# shows it.
# One line of results per run (#651): a baseline's spread across them sets
# each row's threshold, and a row's time is its median across them. A compare
# takes three: the first launch of a call can run a row twice as slow (cold
# execute-pass 100n read 70-84 ms against 41-43), and one launch must not decide.
if [ -z "$RUNS" ]; then
    if [ "$SAVE_BASELINE" = true ]; then RUNS=5; elif [ "$COMPARE" = true ]; then RUNS=3; else RUNS=1; fi
fi
RESULTS_ALL=""
for ((RUN = 1; RUN <= RUNS; RUN++)); do
    [ "$RUNS" -gt 1 ] && echo -e "${BOLD}Run $RUN of $RUNS${NC}"
    OUT_FILE="$(mktemp -t magerie-bench)"
    "$BENCH_BIN" --test > "$OUT_FILE" 2>&1 &
    RUN_PID=$!
    # Each row's own cap, from its saved wall time, in place of one fixed cap
    # on the launch (scripts/bench-watch.mjs, #1303).
    node "$SCRIPT_DIR/scripts/bench-watch.mjs" --pid "$RUN_PID" --log "$OUT_FILE" --baseline "$BASELINE_FILE" &
    WATCH_PID=$!
    PRIS=""
    while kill -0 "$RUN_PID" 2>/dev/null; do
        PRI="$(ps -o pri= -p "$RUN_PID" 2>/dev/null | tr -d ' ')"
        [ -n "$PRI" ] && PRIS="$PRIS $PRI"
        sleep 2
    done
    wait "$RUN_PID" || true
    WATCH_EXIT=0
    wait "$WATCH_PID" || WATCH_EXIT=$?
    if [ "$WATCH_EXIT" -ne 0 ]; then
        echo -e "${RED}✗ Benchmarks stopped: a row ran past its cap (above), or the watch failed (exit $WATCH_EXIT)${NC}"
        tail -20 "$OUT_FILE"
        rm -f "$OUT_FILE"
        exit 1
    fi
    OUTPUT="$(cat "$OUT_FILE")"
    rm -f "$OUT_FILE"
    # "31x40" = pri 31 for 40 samples, in order.
    PRI_RUNS="$(echo $PRIS | tr ' ' '\n' | grep -v '^$' | uniq -c | awk '{ printf "%s%sx%s", (NR > 1 ? " " : ""), $2, $1 }')"

    # Show the formatted table output (everything between markers)
    echo "$OUTPUT" | sed -n '/Magerie Benchmark Results/,/__BENCH_RESULTS_JSON__/p' | grep -v "__BENCH_RESULTS_JSON__"

    # Show any info lines
    echo "$OUTPUT" | grep "^  \[info\]" || true
    echo "  [info] app pri (every 2 s, value x samples): ${PRI_RUNS:-none sampled}"

    # Extract JSON results
    RESULTS_JSON=$(echo "$OUTPUT" | sed -n '/__BENCH_RESULTS_JSON__/{n;p;}' | head -1)
    [ -n "$RESULTS_JSON" ] && RESULTS_ALL+="$RESULTS_JSON"$'\n'
done

# Step 5: Handle --save-baseline (scripts/bench-baseline.mjs stamps the commit)
if [ "$SAVE_BASELINE" = true ]; then
    echo ""
    if ! printf '%s' "$RESULTS_ALL" | BENCH_FILTER="$FILTER" node "$SCRIPT_DIR/scripts/bench-baseline.mjs" save "$BASELINE_FILE"; then
        exit 1
    fi
fi

# Step 6: Handle --compare: where the baseline is from first (#651), then the
# rows; exits 1 when a row moves past its own threshold
EXIT_CODE=0
# Budgets first, on every run: a row over its ceiling fails (scripts/bench-budget.mjs).
printf '%s' "$RESULTS_ALL" | node "$SCRIPT_DIR/scripts/bench-budget.mjs" || EXIT_CODE=1
if [ "$COMPARE" = true ]; then
    echo ""
    printf '%s' "$RESULTS_ALL" | BENCH_FILTER="$FILTER" node "$SCRIPT_DIR/scripts/bench-baseline.mjs" compare "$BASELINE_FILE" || EXIT_CODE=1

    if [ "$EXIT_CODE" -eq 1 ]; then
        echo ""
        echo -e "${RED}${BOLD}Regressions detected, or no baseline or results to compare.${NC}"
    else
        echo ""
        echo -e "${GREEN}${BOLD}No regressions.${NC}"
    fi
fi

echo ""
echo -e "${GREEN}${BOLD}Done.${NC}"
exit $EXIT_CODE
