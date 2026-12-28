#!/bin/bash
# Magerie Test Runner
# Usage: ./test.sh [options]
#
# Options:
#   --no-build            Skip C++ rebuild (use existing binary)
#   --js-only             Only rebuild JS test bundle (skip C++ build entirely)
#   --steam               Build and test the STEAM channel (no updater)
#   --filter "pattern"    Only run tests/suites whose TITLE contains pattern
#                         (case-insensitive), OR name test files exactly
#                         (--filter graph-model, --filter "a.test.tsx,b") to
#                         bundle and run just those files (file mode, ~1s).
#                         A filtered run is the FAST LANE: only tsc gates it;
#                         lint + the static check scripts are skipped.
#   --repeat N            Run the filtered files (or one --shard) N times, each a
#                         fresh process over the one bundle: "3x alone" in one
#                         call, without N bundle builds and tsc runs. Prints each
#                         run's counts; the summary adds them up.
#   --gates               Run every gate on a filtered run too
#   --parallel N          Run N test shards in parallel. A full run (no
#                         --filter) defaults to 4; a filtered run to 1.
#   --serial              One process, no shards (same as --parallel 1)
#   --explore             Run explore tests with full output (AI agent exploration)
#   --lane                The FILTERED LANE: a run that may go beside a full
#                         suite in another checkout. Needs
#                         --filter <test files> and --no-build; runs at nice 10;
#                         refuses files that bind a fixed test port or post
#                         system notifications (see LANE below). Also runs the
#                         tests type-drift ratchet on exactly those files.
#   --metal-debug         Metal API validation in every test process (macOS):
#                         errors logged, warnings off. It sees a bind shorter
#                         than the kernel's argument, a missing bind, and bytes
#                         on a writable argument, at dispatch. Red (metal-debug)
#                         on any validation error, or on a process that did not
#                         report the layer active. About free on a full (#934).
#   --shader-validation   --metal-debug plus Metal shader validation, the GPU
#                         side: a load or store out of bounds inside a kernel.
#                         About 1.2x a full. Tests whose claim is wall time skip
#                         under it ("timing-instrumented"), and declare
#                         mustRun, so the merge wants a normal full that passed
#                         them.
#   --help, -h           Show this help message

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
# The command line as given, for the scheduler-band guard's fix line.
ORIG_ARGS="$(printf ' %q' "$@")"
BUILD_DIR="$SCRIPT_DIR/build"
JS_DIR="$SCRIPT_DIR/js"

# The temp root every step and test process inherits, chosen here, not taken
# from the launcher (#985): the MCP path jail refuses a hidden path component,
# so tests whose fixtures live under magerie.fs.tempDir pass or fail on
# whether the launching session's TMPDIR sits under a dot folder. The
# per-user temp dir is what a Terminal or Finder launch gets; each test
# process still makes its own magerie-test-<pid> folder under it (#697).
if [ "$(uname)" = "Darwin" ]; then
    TMPDIR="$(getconf DARWIN_USER_TEMP_DIR)"
else
    TMPDIR="/tmp/"
fi
[ -n "$TMPDIR" ] || TMPDIR="/tmp/"
export TMPDIR

# The verdict as data for the merge (scripts/run-verdict.mjs). Every exit
# writes one, so a file from an earlier run never stands in for this one.
VERDICT_FILE="$BUILD_DIR/test-verdict.json"
VERDICT_REASONS=()
VERDICT_INSTRUMENTS=()
VERDICT_PRI=()
VERDICT_DONE=false
VERDICT_NOTE=""
DEBUG_DUMP=""
rm -f "$VERDICT_FILE"
red_reason() { VERDICT_REASONS+=(--reason "$@"); }
write_verdict() {
    local mode=full
    [ -n "${TEST_FILTER:-}" ] && mode=filtered
    [ -n "${SHARD_ONE:-}" ] && mode=shard
    # --affected with no test to run: the gates alone are the verdict (#1425).
    [ -n "${VERDICT_MODE:-}" ] && mode=$VERDICT_MODE
    VERDICT_DONE=true
    if printf '%s' "${OUTPUT:-}" | node "$SCRIPT_DIR/scripts/run-verdict.mjs" test --out "$VERDICT_FILE" --input - --mode "$mode" \
        --shard "${SHARD_ONE:-}" --filter "${TEST_FILTER:-}" --parallel "${PARALLEL:-1}" --repeat "${REPEAT:-1}" \
        "${VERDICT_INSTRUMENTS[@]}" "${VERDICT_PRI[@]}" "${VERDICT_REASONS[@]}"; then
        VERDICT_NOTE="  verdict: build/test-verdict.json"
    else
        VERDICT_NOTE="  (verdict not written)"
    fi
}
# A red run's output outlives the next run (#964; test.ps1's Save-RedLogs):
# every process's output as the summary read it, stderr included, a timed-out
# run's dump, and the verdict, copied to build/test-logs/red/<time>. The
# newest 20 copies stay. OUTPUT and DEBUG_DUMP are empty until this run's
# tests ran, so nothing older is kept.
save_red_logs() {
    [ -n "${OUTPUT:-}${DEBUG_DUMP:-}" ] || return 0
    local root="$BUILD_DIR/test-logs/red" dir
    dir="$root/$(date +%Y%m%d-%H%M%S)"
    mkdir -p "$dir" || return 0
    [ -n "${OUTPUT:-}" ] && printf '%s\n' "$OUTPUT" > "$dir/output.txt" || true
    [ -n "${DEBUG_DUMP:-}" ] && [ -f "$DEBUG_DUMP" ] && cp "$DEBUG_DUMP" "$dir/timed-out-run.txt" || true
    [ -d "${HANG_SAMPLES_DIR:-}" ] && cp -R "$HANG_SAMPLES_DIR" "$dir/hang-samples" || true
    [ -f "$VERDICT_FILE" ] && cp "$VERDICT_FILE" "$dir/" || true
    { ls -1d "$root"/*/ 2>/dev/null | sort -r | tail -n +21 | while IFS= read -r old; do rm -rf "$old"; done; } || true
    echo -e "${YELLOW}This red run's output, kept past the next run: ${dir#"$SCRIPT_DIR"/}${NC}"
}
# A run that counted no test judged nothing (run-verdict.mjs's ranNothing): its
# last line says no verdict, not a red of the tree, in test.ps1's words (31 Oct,
# a 0/0/0 full).
no_verdict_line() {
    local kinds
    [ -f "$VERDICT_FILE" ] || return 0
    kinds=$(node -e 'const v = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); if (v.ranNothing) console.log(v.reasons.map(r => r.kind).join(", "))' "$VERDICT_FILE" 2>/dev/null) || return 0
    [ -n "$kinds" ] && echo -e "${RED}${BOLD}✗ NO VERDICT (exit $1): ran nothing (${kinds})${NC}"
    return 0
}
# A run that stops before its verdict line is red with what it knew.
verdict_on_exit() {
    if [ "$VERDICT_DONE" = true ] || [ "$1" = "0" ]; then return 0; fi
    if [ ${#VERDICT_REASONS[@]} -eq 0 ]; then red_reason aborted "code=$1"; fi
    write_verdict
    echo "${VERDICT_NOTE#  }"
    save_red_logs
    no_verdict_line "$1"
}
trap 'verdict_on_exit $?' EXIT

# Parse arguments
SKIP_BUILD=false
JS_ONLY=false
# Distribution channel (#612): WHERE THE APP CAME FROM. The suite is the gate
# here - there is no CI - so which binary it ran against has to be decided by
# this script and stated in the output, never inherited from whatever the
# build directory's cache happens to hold.
STEAM_BUILD=false
TEST_FILTER=""
SHARD_ONE=""
REPEAT=1
PARALLEL=0
PARALLEL_SET=false
EXPLORE=false
RUN_GATES=false
LANE=false
AFFECTED=false
AFFECTED_BASE=origin/main
# --metal-debug: api; --shader-validation: shader (#934).
METAL_DEBUG=""
# --timing: wall-time budgets assert, in a lane timing-test job (#1163).
TIMING_RUN=false

while [[ $# -gt 0 ]]; do
    case $1 in
        --no-build)
            SKIP_BUILD=true
            shift
            ;;
        --js-only)
            JS_ONLY=true
            shift
            ;;
        --steam)
            STEAM_BUILD=true
            shift
            ;;
        --filter)
            TEST_FILTER="$2"
            shift 2
            ;;
        --explore)
            EXPLORE=true
            TEST_FILTER="explore"
            shift
            ;;
        --parallel)
            PARALLEL="$2"
            PARALLEL_SET=true
            shift 2
            ;;
        --serial)
            PARALLEL=1
            PARALLEL_SET=true
            shift
            ;;
        --shard)
            SHARD_ONE="$2"
            shift 2
            ;;
        --repeat)
            REPEAT="$2"
            shift 2
            ;;
        --gates)
            RUN_GATES=true
            shift
            ;;
        --lane)
            LANE=true
            shift
            ;;
        --affected)
            AFFECTED=true
            shift
            ;;
        --affected-base)
            AFFECTED=true
            AFFECTED_BASE="$2"
            shift 2
            ;;
        --metal-debug)
            [ "$METAL_DEBUG" = shader ] || METAL_DEBUG=api
            shift
            ;;
        --shader-validation)
            METAL_DEBUG=shader
            shift
            ;;
        --timing)
            TIMING_RUN=true
            shift
            ;;
        --help|-h)
            echo "Magerie Test Runner"
            echo ""
            echo "Usage: ./test.sh [options]"
            echo ""
            echo "Options:"
            echo "  --no-build            Skip C++ rebuild (use existing binary)"
            echo "  --js-only             Only rebuild JS test bundle (skip C++ build entirely)"
            echo "  --steam               Build and test the STEAM channel (no updater)"
            echo "  --filter \"pattern\"    Only run tests/suites whose title contains pattern, OR"
            echo "                        name test files exactly to run just those files (~1s)"
            echo "  --gates               Run lint + every static check on a filtered run too"
            echo "  --parallel N          Run N test shards in parallel. A full run (no --filter)"
            echo "                        defaults to 4 shards; a filtered run to 1"
            echo "  --serial              One process, no shards (same as --parallel 1)"
            echo "  --shard i/N           Run shard i of a full N-shard run ALONE, same plan and order:"
            echo "                        the first step on a red full run (deterministic or load?)"
            echo "  --repeat N            Run the filtered files (or the --shard) N times, a fresh process each,"
            echo "                        over one bundle: \"3x alone\" in one call"
            echo "  --explore            Run explore tests with full output (AI agent exploration)"
            echo "  --affected            The test files nearest this branch's changes against origin/main"
            echo "                        (scripts/affected-tests.mjs), with the gates: what to run before the"
            echo "                        gate instead of a full. --affected-base <ref> for another base"
            echo "  --lane                Filtered lane beside ANOTHER session's full suite: needs --filter <files>"
            echo "                        and --no-build; nice 10; refuses port/system-notification files."
            echo "                        In your own claimed slot, run plain --filter instead"
            echo "  --metal-debug         Metal API validation in every test process; red on any error (#934)"
            echo "  --shader-validation   Plus Metal shader validation (out-of-bounds loads/stores in a kernel), ~1.2x;"
            echo "                        wall-time tests skip under it and must pass in a normal full;"
            echo "                        a full skips lint + the static gates (the plain full runs them; --gates here too)"
            echo "  --timing              Wall-time budgets assert (on the Mac every other run skips them as"
            echo "                        'run: shared machine'); only inside a lane --needs timing job (#1163):"
            echo "                        lane.mjs run --kind timing-test --needs timing -- ./test.sh --timing --filter <file>"
            echo "                        Past the load threshold (the lane's wait ran out, or a 30 s sample went over)"
            echo "                        the run is NOT JUDGED, exit 4: its results record neither a pass nor a fail"
            echo "  --help, -h            Show this help message"
            echo ""
            echo "Examples:"
            echo "  ./test.sh --filter graph-model        Run js/tests/graph-model.test.tsx (file mode)"
            echo "  ./test.sh --filter \"a.test.tsx,b\"     Run two files"
            echo "  ./test.sh --filter \"Graph Model\"      Run suites/tests whose title matches"
            echo "  ./test.sh --filter foo --gates        Filtered run with every gate"
            echo "  ./test.sh --serial                    Full run in one process"
            echo "  ./test.sh --no-build --shard 3/4      Rerun a full run's shard 3 alone"
            echo "  ./test.sh --filter foo --repeat 3     Run foo.test.tsx alone three times"
            exit 0
            ;;
        *)
            # An unknown flag was skipped once, so a misspelt flag ran another
            # suite than the one asked for, green (#822 item 12). A removed
            # flag lands here too (--draft, #855): scripts/check-removed-flags.mjs.
            echo "test.sh: unknown option '$1' (./test.sh --help lists them)" >&2
            exit 2
            ;;
    esac
done

# Any test run can write diagnostic screenshots. Keep a day of captures.
SCREENSHOT_DIR="$BUILD_DIR/explore-screenshots"
if [ "$EXPLORE" = true ]; then
    mkdir -p "$SCREENSHOT_DIR"
fi
if [ -d "$SCREENSHOT_DIR" ]; then
    find "$SCREENSHOT_DIR" -type f -name '*.png' ! -newermt '24 hours ago' -delete 2>/dev/null || true
fi

# --shard i/N: one shard of a full N-shard run, alone (docs/merge-gate.md:
# the first step on a red full run). The same build and plan as the full run
# (build.js --shards N), so the shard holds the same suites in the same order;
# only the other shards are not running beside it. Like a filtered run it is
# PARTIAL: it keeps no suite times, and the full-run-only guards stay off.
# --affected: the test files nearest this branch's changes, the run before the
# gate (fewer, smarter test runs; the gate's full is the proof).
# scripts/affected-tests.mjs picks them; they run in file mode, in
# shards when there are many and no --lane, plus every gate when anything
# outside js/src and js/tests changed. Nothing to run: the gates alone.
if [ "$AFFECTED" = true ]; then
    if [ -n "$TEST_FILTER" ] || [ -n "$SHARD_ONE" ] || [ "$EXPLORE" = true ]; then
        echo -e "${RED}--affected picks the files itself: it takes no --filter, --shard or --explore.${NC}"
        exit 2
    fi
    AFFECTED_OUT=$(node "$SCRIPT_DIR/scripts/affected-tests.mjs" --shell --base "$AFFECTED_BASE") || { echo -e "${RED}--affected: scripts/affected-tests.mjs failed (above).${NC}"; exit 2; }
    AFFECTED_MODE=$(sed -n 's/^AFFECTED_MODE=//p' <<< "$AFFECTED_OUT")
    AFFECTED_COUNT=$(sed -n 's/^AFFECTED_COUNT=//p' <<< "$AFFECTED_OUT")
    AFFECTED_FILES=$(sed -n 's/^AFFECTED_FILES=//p' <<< "$AFFECTED_OUT")
    if [ "$(sed -n 's/^AFFECTED_GATES=//p' <<< "$AFFECTED_OUT")" = 1 ]; then RUN_GATES=true; fi
    case "$AFFECTED_MODE" in
        all)
            echo -e "${YELLOW}▸ --affected: the change reaches every test bundle (above): that is the gate's full, not a run before it.${NC}"
            exit 3
            ;;
        none)
            echo -e "${BLUE}▸ --affected: no test reaches these changes; the gates alone.${NC}"
            GATES_DIR="$BUILD_DIR/gates-affected"
            VERDICT_MODE=gates
            rm -rf "$GATES_DIR" && mkdir -p "$GATES_DIR"
            node "$SCRIPT_DIR/scripts/run-gates.mjs" run --dir "$GATES_DIR" --skip harnessid > "$GATES_DIR/run.log" 2>&1
            if node "$SCRIPT_DIR/scripts/run-gates.mjs" report --dir "$GATES_DIR" --style sh --skip harnessid; then
                write_verdict
                echo -e "${GREEN}${BOLD}✓ GATES GREEN${NC} (no test file to run)${VERDICT_NOTE}"
                exit 0
            fi
            while read -r r; do red_reason gate "label=$r"; done < "$GATES_DIR/red"
            write_verdict
            echo -e "${RED}${BOLD}✗ GATES RED${NC} (no test file to run)${VERDICT_NOTE}"
            exit 1
            ;;
    esac
    TEST_FILTER="$AFFECTED_FILES"
    echo -e "${BLUE}▸ --affected: ${AFFECTED_COUNT} test file(s) near this branch's changes (scripts/affected-tests.mjs --why <file> says why)${NC}"
    # Many files: shards, as a full would (file mode shards since build.js --shards takes a list).
    if [ "$PARALLEL_SET" = false ] && [ "$LANE" = false ] && [ "$AFFECTED_COUNT" -gt 40 ]; then
        PARALLEL=4
        PARALLEL_SET=true
    fi
fi

PARTIAL=false
if [ -n "$TEST_FILTER" ]; then PARTIAL=true; fi
if [ -n "$SHARD_ONE" ]; then
    if [[ ! "$SHARD_ONE" =~ ^([1-9][0-9]*)/([1-9][0-9]*)$ ]] || [ "${BASH_REMATCH[1]}" -gt "${BASH_REMATCH[2]}" ]; then
        echo -e "${RED}--shard takes i/N with 1 <= i <= N (got \"${SHARD_ONE}\"), e.g. --shard 3/4.${NC}"
        exit 2
    fi
    SHARD_INDEX=$((BASH_REMATCH[1] - 1))
    SHARD_COUNT="${BASH_REMATCH[2]}"
    if [ -n "$TEST_FILTER" ] || [ "$PARALLEL_SET" = true ] || [ "$LANE" = true ]; then
        echo -e "${RED}--shard runs one shard of the full plan: it takes no --filter, --parallel, --serial or --lane.${NC}"
        exit 2
    fi
    PARTIAL=true
fi

# --repeat N: the same files (or shard), N fresh processes, one bundle. Only a
# partial run repeats: N full runs are N separate ./test.sh calls.
if [[ ! "$REPEAT" =~ ^[1-9][0-9]?$ ]]; then
    echo -e "${RED}--repeat takes a whole number of runs from 1 to 99 (got \"${REPEAT}\").${NC}"
    exit 2
fi
if [ "$REPEAT" -gt 1 ]; then
    if [ "$PARTIAL" = false ]; then
        echo -e "${RED}--repeat needs --filter <files> or --shard i/N: it repeats a partial run, not the whole suite.${NC}"
        exit 2
    fi
    if [ "$PARALLEL_SET" = true ] && [ "$PARALLEL" -gt 1 ]; then
        echo -e "${RED}--repeat runs one process at a time: it takes no --parallel ${PARALLEL}.${NC}"
        exit 2
    fi
fi

# Scheduler band (#772): a full run in the darwin background band (pri 4,
# anything started from a background agent session) measures the scheduler,
# not the app, so it refuses with the fix (scripts/normal-prio.sh); a
# filtered run warns. Before the lane's renice, which does not move the band.
SCHED_MODE=full
if [ "$PARTIAL" = true ]; then SCHED_MODE=filtered; fi
"$SCRIPT_DIR/scripts/sched-band.sh" "$SCHED_MODE" $$ "./test.sh$ORIG_ARGS" || { red_reason setup "message=run environment (scripts/sched-band.sh)"; exit 1; }

# LANE: one filtered run may go beside a full suite on this Mac (rule set
# 2026-10-10 from measurement: a full --parallel 4 run with a nice-10 filtered
# video loop beside it stayed green, while two full suites at once went red).
# The reds were machine-wide resources two test processes cannot share: the
# fixed ports in js/tests/ports.ts and video-system-sleep's real sleep/wake
# notifications. js/build.js refuses a lane bundle that pulls either in (it
# sees every module the bundle imports); this block pins the rest of the rule.
if [ "$LANE" = true ]; then
    if [ -z "$TEST_FILTER" ]; then
        echo -e "${RED}--lane needs --filter naming test files: the lane runs files, never the whole suite.${NC}"
        exit 2
    fi
    if [ "$SKIP_BUILD" = false ]; then
        echo -e "${RED}--lane needs --no-build: a lane runs beside another session's suite, and no build may run beside one. In your own claimed slot, drop --lane and run plain --filter (it builds).${NC}"
        exit 2
    fi
    if [ "$PARALLEL_SET" = true ] && [ "$PARALLEL" -gt 1 ]; then
        echo -e "${RED}--lane is one process: --parallel ${PARALLEL} would take cores from the suite beside it.${NC}"
        exit 2
    fi
    # The lane and the suite beside it must be different checkouts: one
    # checkout's runs share js/dist, the harness app's bundle and the test log
    # (matches test.ps1). The harness and the app both live under build/.
    # A lane run that just ended can leave its harness exiting for a moment,
    # so back-to-back lane runs wait up to 10 s for it before refusing.
    for _ in $(seq 1 20); do
        LIVE_PIDS=""
        while read -r pid comm; do
            case "$comm" in "$BUILD_DIR"/*) LIVE_PIDS="$LIVE_PIDS $pid" ;; esac
        done < <(ps -axo pid=,comm=)
        [ -z "$LIVE_PIDS" ] && break
        sleep 0.5
    done
    if [ -n "$LIVE_PIDS" ]; then
        echo -e "${RED}--lane: this checkout's build is running (pid$LIVE_PIDS). Run the lane from another checkout.${NC}"
        exit 2
    fi
    renice -n 10 $$ > /dev/null
    export MAGERIE_TEST_LANE=1
fi

# Fast lane (agent iteration loop). A filtered run is somebody iterating on
# one thing; the static gates below (lint, DAG, deep-imports, kernel parity,
# test quality, doc tokens, bundled assets, the tests-tsc ratchet) check the
# WHOLE tree and were adding ~8s of wait to a ~4s loop. tsc still runs: a type
# error in the file being edited is exactly what the loop is for. A full
# `./test.sh` (no filter) runs everything, as does --gates.
FAST_LANE=false
if [ "$PARTIAL" = true ] && [ "$RUN_GATES" = false ]; then
    FAST_LANE=true
fi
# A --shader-validation full skips lint and the static gates: the plain full
# on the same tree runs them, and the merge takes them from it (kit-verdicts.mjs
# refuses a shader verdict that skipped them without that full). Its verdict
# says so (staticGates: "skipped"). --gates runs them here too.
SHADER_SKIPS_GATES=false
if [ "$METAL_DEBUG" = shader ] && [ "$PARTIAL" = false ] && [ "$RUN_GATES" = false ]; then
    SHADER_SKIPS_GATES=true
fi
RUN_STATIC_GATES=true
if [ "$FAST_LANE" = true ] || [ "$SHADER_SKIPS_GATES" = true ]; then
    RUN_STATIC_GATES=false
fi

# A full run defaults to 4 shards. Measured 2026-09-23 on one sha: serial
# 361-406s, --parallel 4 82-109s, the same 10,981 tests with the same statuses
# and the same gates (docs/testing-api.md, "Full suite: serial vs --parallel
# 4"). A filtered run stays one process: file mode cannot be sharded, and a
# small run gains nothing. --serial / --parallel 1 still runs a full suite in
# one process.
if [ "$PARALLEL_SET" = false ] && [ "$PARTIAL" = false ]; then
    PARALLEL=4
fi

# The kernel-parity record sentinel turns every parity test into a pass that
# rewrites its baseline (js/tests/framework/kernel-parity.ts). Record with a
# filtered run; a full run refuses while it exists (#822 item 11).
if [ "$PARTIAL" = false ] && [ -e "$SCRIPT_DIR/js/tests/fixtures/kernel-parity/.record" ]; then
    echo "test.sh: js/tests/fixtures/kernel-parity/.record exists, so every parity test would re-record instead of checking. Remove it, or record with --filter kernel-parity." >&2
    exit 2
fi

# js/node_modules in step with js/package-lock.json (npm ci when not).
node "$SCRIPT_DIR/scripts/ensure-js-deps.mjs" || { red_reason setup "message=js/node_modules (scripts/ensure-js-deps.mjs)"; exit 1; }

# Cleanup trap: remove temp files and kill background processes on exit
TSC_PID=""
TSC_OUTPUT_FILE=""
TESTSTSC_PID=""
TESTSTSC_OUTPUT_FILE=""
BG_CHECKS="TSC TESTSTSC"
# The static gates run through scripts/run-gates.mjs (#822 item 23): one run
# before the C++ build, one for harness-identity after it, both writing into
# GATES_DIR. Stopping a run stops the gates it started.
GATES_DIR=""
GATES_PID=""
GATES_POST_PID=""
SHARD_OUTPUTS_TO_CLEAN=""
# The harness processes still running, " pid pid ": under GNU timeout each one
# leads a process group of its own, so a TERM or Ctrl-C to this script's group
# never reaches it (a cancelled lane full left its shards running, m167).
# cleanup TERMs them; timeout passes it on to the app.
LIVE_SHARDS=""
PRI_SAMPLES=""
PRI_JSON=""
PRI_SAMPLER=""
HANG_SAMPLER=""
# A kill in cleanup is aimed only at a running job of this shell (#1286 A10-A12).
# bash reaps a background process the moment it ends, often long before a
# `wait` asks for it, and from then on its pid is free for any later process.
# A pid the job table still lists as running is not reaped yet, so it is still
# the job's. Call it as a command, never inside $( ): there it runs in a
# subshell, whose job table is empty.
own_job() {
    local p
    for p in $(jobs -rp); do [ "$p" = "$1" ] && return 0; done
    return 1
}
cleanup() {
    # Every command here must be failure-proof: under `set -e`, a failing
    # command in an EXIT trap aborts the trap AND overwrites the script's
    # exit status. `kill` on the already-reaped tsc PID did exactly that,
    # turning every green run's exit 0 into exit 1. (#287 item 2)
    # Every background check started below, by its variable prefix (#822
    # item 17), and both gate runs, which stop their own gates on SIGTERM.
    local status=$?
    local n pid out
    # A stop can end the reader of our stdout first (a Ctrl-C ends the tee
    # test.sh prints through). A print below would then take SIGPIPE and end
    # this trap before it stops the shards, which gtimeout keeps in a process
    # group of their own: they ran on. Ignored, a print fails and the trap
    # goes on.
    trap '' PIPE
    verdict_on_exit "$status" || true
    for n in $BG_CHECKS; do
        pid="${n}_PID"; out="${n}_OUTPUT_FILE"
        # Reaped here, or bash's "Terminated" notice lands after the verdict line.
        if [ -n "${!pid:-}" ] && own_job "${!pid}" && kill "${!pid}" 2>/dev/null; then wait "${!pid}" 2>/dev/null || true; fi
        if [ -n "${!out:-}" ]; then rm -f "${!out}" "${!out}.exit"; fi
    done
    for pid in $GATES_PID $GATES_POST_PID; do own_job "$pid" && kill "$pid" 2>/dev/null || true; done
    if [ -n "$GATES_DIR" ]; then rm -rf "$GATES_DIR"; fi
    for pid in $LIVE_SHARDS; do own_job "$pid" && kill "$pid" 2>/dev/null || true; done
    for f in $SHARD_OUTPUTS_TO_CLEAN; do rm -f "$f"; done
    if [ -n "$PRI_SAMPLER" ] && own_job "$PRI_SAMPLER"; then kill "$PRI_SAMPLER" 2>/dev/null || true; fi
    if [ -n "$HANG_SAMPLER" ] && own_job "$HANG_SAMPLER"; then kill "$HANG_SAMPLER" 2>/dev/null || true; fi
    rm -f "$PRI_SAMPLES" "$PRI_JSON" 2>/dev/null || true
    if [ -n "$TAP_OUT" ]; then rm -f "$TAP_OUT"; fi
    if [ -n "$PORT_SLOT_DIR" ]; then rm -rf "$PORT_SLOT_DIR" 2>/dev/null || true; fi
}
trap cleanup EXIT

# A test port slot for this run (js/tests/ports.ts): a second run on this
# machine (another checkout, a filtered run beside a full) takes the next slot,
# and its suites bind the table moved by MAGERIE_TEST_PORT_OFFSET, so two runs
# never fight over a port. A slot is a directory holding its owner's pid; one
# whose owner is gone is taken over. Slot 0 is the table as written.
PORT_SLOT_DIR=""
if [ -z "${MAGERIE_TEST_PORT_OFFSET:-}" ]; then
    PORT_SLOTS="${TMPDIR%/}/magerie-test-port-slots"
    mkdir -p "$PORT_SLOTS"
    for n in 0 1 2 3 4; do
        d="$PORT_SLOTS/slot-$n"
        if ! mkdir "$d" 2>/dev/null; then
            owner=$(cat "$d/pid" 2>/dev/null || true)
            if [ -n "$owner" ] && ! kill -0 "$owner" 2>/dev/null; then rm -rf "$d"; mkdir "$d" 2>/dev/null || continue; else continue; fi
        fi
        echo $$ > "$d/pid"
        PORT_SLOT_DIR="$d"
        export MAGERIE_TEST_PORT_OFFSET=$(( n * 10000 ))
        break
    done
    if [ -z "$PORT_SLOT_DIR" ]; then
        echo -e "${RED}✗ all 5 test port slots in $PORT_SLOTS are held by live runs: wait for one, or set MAGERIE_TEST_PORT_OFFSET${NC}"
        exit 2
    fi
    [ "$MAGERIE_TEST_PORT_OFFSET" = 0 ] || echo -e "${BLUE}▸ Test port slot ${PORT_SLOT_DIR##*-} (another run holds slot 0): ports +$MAGERIE_TEST_PORT_OFFSET${NC}"
fi

# Hold the Mac awake for the whole run (#704, #706). A laptop on battery
# idle-sleeps even under full CPU load, and a sleep mid-run is invisible:
# the test in flight "takes" 15-20 minutes of Date.now and still passes,
# while gtimeout's timer does not count sleep, so it never fires. pmset -g
# log matched both #704 "stalls" (902 s, 1085 s) to Idle Sleep -> DarkWake
# gaps (903 s, 1074 s) to the second. A sleep also fails async tests
# spuriously: the runner's 30 s deadline reads Date.now.
# The display too only for a run that needs the screen, and only unlocked:
# a full run (its shard 1) or --shard 1/N alone. Filtered and shard 2-4 runs
# hold the system alone, so no run can keep an unattended Mac from locking
# (#1007, scripts/display-hold.sh).
HOLD_SCREEN=""
if [ "$PARTIAL" = false ] || [ "${SHARD_INDEX:-}" = 0 ]; then HOLD_SCREEN=--screen; fi
"$SCRIPT_DIR/scripts/display-hold.sh" $HOLD_SCREEN $$
# The lock's three signals as the hold reads them, for the run context below, so
# a screen run's red can be read against the console it ran on.
CONSOLE_SIGNALS=""
[ "$(uname)" = Darwin ] && CONSOLE_SIGNALS=$("$SCRIPT_DIR/scripts/display-hold.sh" --signals)

echo -e "${BOLD}${BLUE}Magerie Test Runner${NC}"
echo ""

# Step 1: Build JS test bundle(s)
cd "$JS_DIR"
# Array, not a string: a multi-word filter (`--filter "QuickShape live edit"`)
# word-splits on unquoted expansion, so the bundler saw only the first word
# and silently built a DIFFERENT test set — a false green.
FILTER_ARGS=()
if [ -n "$TEST_FILTER" ]; then
    FILTER_ARGS=(--filter "$TEST_FILTER")
fi

# `set -o pipefail` so the npm exit code propagates through the `grep` pipe.
# Without it, `npm run build:test … | grep …` always reports grep's status,
# which is 0 whenever grep prints any line — even when the build itself
# failed. That regression (silent stale-bundle runs) bit us during #142 G5;
# the bundle errored on a deleted symbol while the runner happily reran the
# previous on-disk test-bundle.js.
set -o pipefail
if [ "$PARALLEL" -gt 1 ] 2>/dev/null; then
    # One build for every shard (build.js --shards): the shard bundles differ
    # only in the shard value, which build.js writes into each copy and
    # checks appears exactly once. Byte-identical to N --shard builds.
    echo -e "${YELLOW}▸ Building $PARALLEL JS test bundles (one build)...${NC}"
    if ! npm run build:test -- "${FILTER_ARGS[@]}" --shards "$PARALLEL" 2>&1 | grep -v "^>" | grep -v "^$"; then
        echo -e "${RED}✗ Failed to build the JS test bundles${NC}"
        red_reason build "message=JS test bundles"
        exit 1
    fi
elif [ -n "$SHARD_ONE" ]; then
    # The full run's build (every shard bundle from one build); one is run.
    echo -e "${YELLOW}▸ Building the ${SHARD_COUNT}-shard JS test bundles (one build) for shard ${SHARD_ONE}...${NC}"
    if ! npm run build:test -- --shards "$SHARD_COUNT" 2>&1 | grep -v "^>" | grep -v "^$"; then
        echo -e "${RED}✗ Failed to build the JS test bundles${NC}"
        red_reason build "message=JS test bundles"
        exit 1
    fi
else
    echo -e "${YELLOW}▸ Building JS test bundle...${NC}"
    if ! npm run build:test -- "${FILTER_ARGS[@]}" 2>&1 | grep -v "^>" | grep -v "^$"; then
        echo -e "${RED}✗ Failed to build JS test bundle${NC}"
        red_reason build "message=JS test bundle"
        exit 1
    fi
fi
set +o pipefail
echo -e "${GREEN}✓ JS test bundle built${NC}"
# The app's own bundle too (a fraction of a second): the background-export
# tests start the harness app headless (record-export-background), and that
# child boots bundle.js, not the test bundle. Installed beside the test
# bundle below, so a --no-build run boots this tree's JS as well.
if ! (cd "$JS_DIR" && node build.js > /dev/null); then
    echo -e "${RED}✗ Failed to build js/dist/bundle.js (cd js && node build.js shows why)${NC}"
    red_reason build "message=js/dist/bundle.js"
    exit 1
fi
echo ""

# Step 1a: Start type check in background (runs in parallel with test execution)
# A tsc cache built at another commit can flip a checker limit (TS2859) on a
# tree a fresh check passes: drop it at a new HEAD (scripts/tsc-buildinfo.mjs).
node "$SCRIPT_DIR/scripts/tsc-buildinfo.mjs" "$JS_DIR/dist/.tsbuildinfo"
cd "$JS_DIR"
TSC_OUTPUT_FILE=$(mktemp)
(npx tsc --noEmit > "$TSC_OUTPUT_FILE" 2>&1; echo $? > "${TSC_OUTPUT_FILE}.exit") &
TSC_PID=$!
echo -e "${BLUE}▸ Type checking (background)...${NC}"

if [ "$SHADER_SKIPS_GATES" = true ]; then
echo -e "${BLUE}▸ Lint + static gates skipped: a --shader-validation full; the plain full on this tree runs them (--gates runs them here)${NC}"
elif [ "$FAST_LANE" = false ]; then
# Step 1a-2: lint and the static gates, in parallel, from the one list in
# scripts/run-gates.mjs (#822 item 23; test.ps1 runs the same list). Each
# writes <key>.out / <key>.exit into GATES_DIR; the report after the tests
# reads them and counts a gate with no exit file as red. harness-identity
# starts after the C++ build (below).
GATES_DIR=$(mktemp -d)
PRECHECK_ARGS=()
if [ -n "${MAGERIE_PRECHECK_GATES:-}" ]; then
    PRECHECK_ARGS=(--reuse-prechecks "$MAGERIE_PRECHECK_GATES")
fi
node "$SCRIPT_DIR/scripts/run-gates.mjs" run --dir "$GATES_DIR" --phase pre-build "${PRECHECK_ARGS[@]}" > "$GATES_DIR/run.log" 2>&1 &
GATES_PID=$!
echo -e "${BLUE}▸ Lint + static gates (background, scripts/run-gates.mjs)...${NC}"
else
echo -e "${BLUE}▸ Fast lane: lint + static checks skipped (filtered run)${NC}"
fi

# The filtered lane proves files before they go to the gate, so it also runs
# the tests type-drift ratchet, scoped to exactly the files it bundled: the
# list build.js writes in file mode (js/dist/test-bundle.files). Fail closed:
# no list is a red ratchet, never a skipped one.
LANE_TSC=false
if [ "$LANE" = true ] && [ "$FAST_LANE" = true ]; then
    LANE_TSC=true
    TESTSTSC_OUTPUT_FILE=$(mktemp)
    LANE_FILES=$(paste -sd, "$JS_DIR/dist/test-bundle.files" 2>/dev/null || true)
    if [ -z "$LANE_FILES" ]; then
        echo "check-tests-tsc: build.js wrote no file list (js/dist/test-bundle.files)" > "$TESTSTSC_OUTPUT_FILE"
        echo 1 > "${TESTSTSC_OUTPUT_FILE}.exit"
    else
        (node "$SCRIPT_DIR/scripts/check-tests-tsc.mjs" --check --files "$LANE_FILES" > "$TESTSTSC_OUTPUT_FILE" 2>&1; echo $? > "${TESTSTSC_OUTPUT_FILE}.exit") &
        TESTSTSC_PID=$!
    fi
    echo -e "${BLUE}▸ Tests type-drift ratchet, scoped to the lane's files (background)...${NC}"
fi

# Step 1b: Check for unregistered test files
# One set difference, not one grep per file: the per-file loop spawned ~700
# processes and cost 4.8s of every run (measured 2026-09-10), more than the
# build and the filtered tests together.
# Scratch probes are intentionally
# unregistered and must not red-light the suite.
REGISTERED=$(grep -oE 'import "\./[^"]+"' "$JS_DIR/tests/index.tsx" | sed -E 's/^import "\.\/(.*)"$/\1/' | sort -u)
PRESENT=$(ls "$JS_DIR/tests" | grep -E '\.test\.tsx?$' | grep -v '^_scratch-' | sed -E 's/\.(tsx|ts)$//' | sort -u)
UNREGISTERED=$(comm -23 <(printf '%s\n' "$PRESENT") <(printf '%s\n' "$REGISTERED") | sed 's/^/  - /')
if [ -n "$UNREGISTERED" ]; then
    echo -e "${RED}ERROR: Unregistered test files found:${NC}"
    echo "$UNREGISTERED"
    echo "Register them in js/tests/index.tsx"
    red_reason unregistered "files=$(printf '%s\n' "$UNREGISTERED" | sed 's/^  - //' | paste -sd, -)"
    exit 1
fi

# The channel this run is for. The summary line names only the non-default
# one: the plain direct build is the overwhelming majority of runs, so
# tagging it would be noise forever.
if [ "$STEAM_BUILD" = true ]; then
    STEAM_FLAG="ON"
    FLAVOR_TAG=" ${BOLD}[Steam]${NC}"
    BUILD_LABEL="Magerie, Steam"
else
    STEAM_FLAG="OFF"
    FLAVOR_TAG=""
    BUILD_LABEL="Magerie"
fi
# A repeated run's counts are its runs' sum; the summary says how many.
if [ "$REPEAT" -gt 1 ]; then FLAVOR_TAG+=" ${BLUE}(${REPEAT} runs)${NC}"; fi
PLIST="$BUILD_DIR/Magerie.app/Contents/Info.plist"

# Verify the CHANNEL from the artifact. CFBundleName cannot see it - a Steam
# build is still called "Magerie" - which is exactly how a stale
# MAGERIE_STEAM_BUILD stayed invisible while a name check printed a
# confident tick (#612). CMake stamps the channel into the
# plist (MagerieChannel: steam / direct). Sparkle linkage was the signal
# until dev builds dropped Sparkle (2026-10-11): every build this script
# makes is a dev build, so a direct one links no Sparkle either. A Steam
# build that links Sparkle is still wrong.
check_channel() {
    local exe="$BUILD_DIR/Magerie.app/Contents/MacOS/Magerie"
    [ -f "$exe" ] || return 0
    local want built linked
    want="$([ "$STEAM_BUILD" = true ] && echo steam || echo direct)"
    built="$(/usr/libexec/PlistBuddy -c 'Print :MagerieChannel' "$PLIST" 2>/dev/null || echo "")"
    if [ "$built" != "$want" ]; then
        echo -e "${RED}✗ this is a ${want}-channel run, but build/ holds the '${built:-unstamped}' channel${NC}"
        echo "  The build directory was left configured for the other channel, or the"
        echo "  app predates the channel stamp. Drop --no-build/--js-only so it gets rebuilt."
        return 1
    fi
    linked="$(otool -L "$exe" 2>/dev/null | grep -c -i sparkle || true)"
    if [ "$STEAM_BUILD" = true ] && [ "$linked" -ne 0 ]; then
        echo -e "${RED}✗ --steam asked for the Steam channel but the binary links Sparkle${NC}"
        return 1
    fi
    return 0
}

# And the native sources it was built from: the build compiles in a content
# hash of them (scripts/source-stamp.mjs), so a binary older than src/, an
# uncommitted edit included, is refused instead of tested (#922 M18).
check_source_stamp() {
    local exe="$BUILD_DIR/Magerie.app/Contents/MacOS/Magerie" why
    [ -f "$exe" ] || return 0
    why="$(node "$SCRIPT_DIR/scripts/source-stamp.mjs" --check "$exe" --how "$1" 2>&1)" && return 0
    echo -e "${RED}✗ ${why}${NC}"
    return 1
}

# Step 2: Build C++ app if needed
if [ "$JS_ONLY" = false ]; then
    # Check if app exists
    APP_PATH="$BUILD_DIR/Magerie.app/Contents/MacOS/Magerie"

    if [ "$SKIP_BUILD" = true ] && [ -f "$APP_PATH" ]; then
        # --no-build tests whatever is already in build/, which may be the
        # other channel. A suite that silently runs against the wrong binary
        # still prints a normal-looking pass count, so this has to be an error.
        check_channel || { red_reason build "message=build/ holds the other channel's app"; exit 1; }
        check_source_stamp --no-build || { red_reason build "message=build/ holds a binary built from other native sources"; exit 1; }
        echo -e "${BLUE}▸ Skipping C++ build (--no-build), existing app is $BUILD_LABEL${NC}"
        echo ""
    else
        echo -e "${YELLOW}▸ Building C++ app ($BUILD_LABEL)...${NC}"
        mkdir -p "$BUILD_DIR"
        cd "$BUILD_DIR"

        # Configure EVERY time with the channel pinned. Configuring only when
        # CMakeCache.txt is missing is silently wrong: after any Steam
        # configure, a plain ./test.sh would build and TEST the Steam binary
        # and report a perfectly ordinary pass count. run.sh puts a window on
        # screen, so a wrong build there can announce itself; a suite only
        # prints a number, and green against the wrong binary looks exactly
        # like green against the right one. The dev build pinned ON too
        # (item 20): only a dev build honours --dev-ui, and a release lane's
        # OFF must not stick in this cache.
        cmake -DMAGERIE_STEAM_BUILD="$STEAM_FLAG" -DMAGERIE_EDGE_BUILD=0 -DMAGERIE_DEV_BUILD=ON -DMAGERIE_HOT_RELOAD=OFF .. > /dev/null

        # pipefail again: without it the pipeline's status is `tail`'s (always
        # 0), so a C++ compile error scrolls by and the suite runs against the
        # stale binary. Same regression class as the npm pipe above; the
        # original war story is documented in make-fixture.sh. (#287 item 1)
        # --parallel: the Makefiles generator is serial without it. Bounded
        # and at nice 10 (scripts/build-jobs.sh); nice exits with cmake's
        # status, so pipefail still sees a compile error.
        set -o pipefail
        if ! nice -n 10 cmake --build . --parallel "$("$SCRIPT_DIR/scripts/build-jobs.sh")" 2>&1 | tail -5; then
            echo -e "${RED}✗ Failed to build C++ app${NC}"
            red_reason build "message=C++ app"
            exit 1
        fi
        set +o pipefail

        # The flag being spelled right does not prove the binary is right.
        # Read it back before a single test runs against it.
        check_channel || { red_reason build "message=build/ holds the other channel's app"; exit 1; }
        echo -e "${GREEN}✓ C++ app built ($BUILD_LABEL)${NC}"
        echo ""
    fi
else
    # --js-only skips the C++ build entirely, so the suite runs against
    # whatever channel is already sitting in build/. Same trap, quieter door.
    if [ -f "$PLIST" ]; then
        check_channel || { red_reason build "message=build/ holds the other channel's app"; exit 1; }
    fi
    check_source_stamp --js-only || { red_reason build "message=build/ holds a binary built from other native sources"; exit 1; }
fi

# Harness identity gate: every harness launches the scripts/harness-app.mjs
# clone (its own bundle id), never build/Magerie.app itself: macOS keys
# preferences and caches by bundle id, not HOME, and a dev build's id
# (com.magerie.app.dev since 2026-10-11, the real Magerie's before) is
# still run.sh's. Started
# after the C++ build, as it reads build/Magerie.app: started beside the
# build it read the previous app, or a half-written one (#822 item 18).
if [ "$RUN_STATIC_GATES" = true ]; then
    node "$SCRIPT_DIR/scripts/run-gates.mjs" run --dir "$GATES_DIR" --phase post-build > "$GATES_DIR/run-post.log" 2>&1 &
    GATES_POST_PID=$!
    echo -e "${BLUE}▸ Harness identity check (background)...${NC}"
fi

# Step 3: Install test bundle(s)
RESOURCES_DIR="$BUILD_DIR/Magerie.app/Contents/Resources"
mkdir -p "$RESOURCES_DIR"
# The app bundle built above: a headless child a test starts boots it.
cp "$JS_DIR/dist/bundle.js" "$RESOURCES_DIR/bundle.js"

# The tests launch a clone of the built app under its own bundle id
# (scripts/harness-app.mjs): macOS keys an app's preferences, caches and
# cookies by bundle id, not HOME, so running build/Magerie.app itself wrote the
# real Magerie's data. Made once the test bundle is in place (it is a copy).
harness_exe() {
    node "$SCRIPT_DIR/scripts/harness-app.mjs" "$BUILD_DIR/Magerie.app" --exe
}

# Use gtimeout (from coreutils) to prevent hanging if the app gets stuck.
# Budget note (2026-07-07): the full suite is ~90s of pure test time (7.8k
# tests incl. real H.264 bake e2es) and the parallel type check (step 1a)
# competes for cores, so 120s started killing HEALTHY runs mid-suite (dies
# in whatever file is executing, no summary, exit 1 - looks like a crash).
# Keep the budget at ~3x current wall so a hang still dies fast.
#
# Re-measured 2026-08-27 for #559, which reported this killing healthy serial
# runs again. The rule above was right; the number just never moved as the
# suite grew. Measured on a green run: 9,649 tests, ~122s of pure test time
# (was ~90s at 7.8k), ~48s of build, ~178s total wall. So "3x current wall"
# now means ~530s, not 300s.
#
# Machine load is the other half. This checkout shares a box with sibling
# sessions running their own builds, and the SAME green suite measured 178s
# idle and blew past 300s under load - so 300s was not a hang detector any
# more, it was a coin flip on how busy the machine was. 600s keeps a real
# hang dying fast (a deadlocked run never finishes at all) while healthy runs
# stop being reported as failures.
# MAGERIE_TEST_TIMEOUT overrides the budget for runs that are legitimately
# long rather than hung. The demo-video recorder is the case that forced this:
# rendering a 66s hero is ~4000 frames of forceRender + framebuffer capture and
# takes ~15 minutes, which is healthy work, not a deadlock.
TEST_TIMEOUT="${MAGERIE_TEST_TIMEOUT:-600}"
TIMEOUT_CMD=""
if command -v gtimeout &> /dev/null; then
    TIMEOUT_CMD="gtimeout $TEST_TIMEOUT"
elif command -v timeout &> /dev/null; then
    TIMEOUT_CMD="timeout $TEST_TIMEOUT"
fi

# Every failed test with its Error: block, uncapped. The result stream below
# is cut at 200 lines, and the raw binary output is a temp file this script
# deletes, so a failure past the cut would otherwise lose its message for good
# (the #455/#456 flakes at 11e9fa50 were recorded without their numbers).
# An Error: block runs until the next result line, Stack:, the diagnostics, or
# the next test's START beacon; at most 20 continuation lines per failure,
# and the test's captured console errors after them, which the runner caps at
# 20 plus a count of the rest (#922 H4). Each failure first gets its test's
# own line ("    At: js/tests/<file>:<line>:<col>") from the bundle's map
# (scripts/map-test-stack.mjs); a mapper that fails leaves the text as is.
TEST_MAP="$JS_DIR/dist/test-bundle.js.map"
map_failures() {
    local text mapped
    text=$(cat)
    if mapped=$(node "$SCRIPT_DIR/scripts/map-test-stack.mjs" "$TEST_MAP" <<< "$text" 2>/dev/null); then
        printf '%s\n' "$mapped"
    else
        printf '%s\n' "$text"
    fi
}
print_failures() {
    map_failures | awk '
        /^  ✗/ { print; inerr = 0; next }
        /^    Error:/ { print; inerr = 1; n = 0; cap = 20; next }
        inerr && /^(  (✓|○|⚡)|    Stack:|    Available testIDs:|    Focused element:|  ▶ START)/ { inerr = 0; next }
        inerr && /^    Console errors \(/ { print; n = 0; cap = 21; next }
        inerr { n++; if (n <= cap) print; else if (n == cap + 1) print "    ... (error message cut at " cap " lines)" }
    '
}

# Mute the test binaries (macOS). Tests that play video or audio for real
# would otherwise sound through the speakers or headphones of whoever sits
# at the Mac. scripts/app-audio-tap.m gives every process below this script
# that plays audio a muted Core Audio tap (the shards, any timeout wrapper's
# child, the serial binary), and leaves when this script does. Started like
# caffeinate, out of the job table. MAGERIE_TEST_AUDIBLE=1 skips it;
# MAGERIE_TEST_AUDIO_LOG=<file> logs every moment of sound per process.
# The tap holds no grant outside Terminal or a granted runner app
# (scripts/sched-band.sh, scripts/runner-app/README.md): it is denied
# and the sound is heard. There, no tap and no marker, so the binaries silence
# every start (#1004) and the runner lists each file that played sound; the run
# goes red with the rerun to make (24 Oct: plain runs from agent sessions).
TAP_OUT=""
unset MAGERIE_TEST_AUDIO_MUTED MAGERIE_TEST_NO_TAP
if [ "$(uname)" = "Darwin" ] && [ "${MAGERIE_TEST_AUDIBLE:-}" != "1" ] && ! "$SCRIPT_DIR/scripts/sched-band.sh" terminal $$; then
    # The tapped case (test-audio-silenced) reads why it is not in this run.
    export MAGERIE_TEST_NO_TAP="outside Terminal"
    echo -e "${BLUE}▸ Test audio: not inside Terminal, so no muted tap (it would be denied and the sound heard): every audio start is silenced, and a file that plays sound fails and is listed for a rerun${NC}"
elif [ "$(uname)" = "Darwin" ] && [ "${MAGERIE_TEST_AUDIBLE:-}" != "1" ]; then
    TAP_BIN="$BUILD_DIR/app-audio-tap"
    TAP_SRC="$SCRIPT_DIR/scripts/app-audio-tap.m"
    if [ ! -x "$TAP_BIN" ] || [ "$TAP_SRC" -nt "$TAP_BIN" ]; then
        clang -fobjc-arc -O2 -framework Foundation -framework CoreAudio "$TAP_SRC" -o "$TAP_BIN" 2>/dev/null || rm -f "$TAP_BIN"
    fi
    if [ -x "$TAP_BIN" ]; then
        TAP_OUT=$(mktemp)
        TAP_ARGS=(--descendants-of $$)
        if [ -n "${MAGERIE_TEST_AUDIO_LOG:-}" ]; then TAP_ARGS+=(--log "$MAGERIE_TEST_AUDIO_LOG"); fi
        ( "$TAP_BIN" "${TAP_ARGS[@]}" < /dev/null > "$TAP_OUT" 2>&1 & )
        # The binaries play sound only under this tap: without the marker a
        # --test run is silenced and fails (src/core/runtime/TestConfig.h).
        export MAGERIE_TEST_AUDIO_MUTED=1
    else
        echo -e "${YELLOW}▸ scripts/app-audio-tap.m did not build: the tests are silenced and any that play sound fail (MAGERIE_TEST_AUDIBLE=1 to hear them)${NC}"
    fi
fi

# Step 4: Run tests
echo -e "${YELLOW}▸ Running tests...${NC}"
echo ""

# The real home's top level, to compare once the test processes end: a run
# leaves nothing new there (scripts/home-entries.mjs).
HOME_BEFORE=$(mktemp)
HOME_ENTRIES_EXIT=0
node "$SCRIPT_DIR/scripts/home-entries.mjs" snapshot --out "$HOME_BEFORE" || HOME_ENTRIES_EXIT=$?

cd "$BUILD_DIR"
START_TIME=$(date +%s)
SHARD_PLAN_EXIT=0

# Every run prints its context (#961), so a red that might be the box has
# it: each test process's scheduling priority and nice (an agent session's
# launch can run at PRI 4), what launched the run (#1313: the lane and
# normal-prio's runner gave different frames, so a timing table compares
# arms from one launcher only; scripts/run-launcher.sh), and the power
# source and low power mode.
run_context() {
    local procs="" p launcher
    for p in "$@"; do
        procs+="${procs:+, }$p $(ps -o pri=,nice= -p "$p" 2>/dev/null | awk '{print "pri " $1 " nice " $2}')"
    done
    local power mode
    power=$(pmset -g batt 2>/dev/null | head -1 | sed -E "s/^Now drawing from '(.*)'$/\1/")
    # powermode 0 automatic, 1 low power, 2 high power; older macOS: lowpowermode 0/1.
    mode=$(pmset -g 2>/dev/null | awk '$1 == "powermode" { split("automatic,low power,high power", m, ","); print m[$2 + 1] } $1 == "lowpowermode" { print ($2 == 1 ? "low power" : "automatic") }' | head -1)
    launcher=$("$SCRIPT_DIR/scripts/run-launcher.sh" $$ 2>/dev/null)
    echo -e "${BLUE}▸ Run context: test processes ${procs}; launched by ${launcher:-unknown}; power ${power:-unknown}, ${mode:-unknown} mode${CONSOLE_SIGNALS:+; ${CONSOLE_SIGNALS}}${NC}"
}

# And each harness process's priority across a full run, or one shard of it
# (--shard, a full split over the lock), not only at spawn, which comes
# before the app holds its activity (main.mm): every 5 s until this script
# ends, "<pid> <shard> <pri>" for every process of this run's harness binary,
# the shard read from its bundle name (test-bundle-i-N.js is i+1/N,
# test-bundle.js is 1/1). scripts/run-pri.mjs reads them back.
start_pri_sampler() {
    [ "$PARTIAL" = false ] || [ -n "$SHARD_ONE" ] || return 0
    PRI_SAMPLES=$(mktemp)
    (
        while kill -0 $$ 2>/dev/null; do
            ps -axo pid=,pri=,args= | MB="$MAGERIE_BIN" awk '
                { pid = $1; pri = $2; sub(/^[ \t]*[0-9]+[ \t]+[0-9]+[ \t]+/, "") }
                index($0, ENVIRON["MB"] " --test=") == 1 {
                    b = $0; sub(/.* --test=/, "", b); n = split(b, part, "/"); label = "1/1"
                    if (match(part[n], /-[0-9]+-[0-9]+\.js$/)) { split(substr(part[n], RSTART + 1, RLENGTH - 4), ij, "-"); label = (ij[1] + 1) "/" ij[2] }
                    print pid, label, pri
                }' >> "$PRI_SAMPLES"
            sleep 5
        done
    ) &
    PRI_SAMPLER=$!
}
stop_pri_sampler() {
    [ -n "$PRI_SAMPLER" ] || return 0
    kill "$PRI_SAMPLER" 2>/dev/null || true
    wait "$PRI_SAMPLER" 2>/dev/null || true
    PRI_SAMPLER=""
}

# Where a hung test process is stuck (#1270): a shard that hangs is killed at
# TEST_TIMEOUT with only its last START line, so the hang names a test and no
# cause. Every 5 s this looks at each process of this run's harness binary,
# and one that has run to within HANG_LEAD seconds of the timeout gets a 3 s
# /usr/bin/sample, once, into build/test-output/hang-samples/<shard>-<pid>.txt:
# every thread's stack, the main thread's first. A healthy run never comes
# that close, and a long one that does (MAGERIE_TEST_TIMEOUT raised for it)
# only leaves a file nobody reads. save_red_logs keeps the files with the red.
HANG_LEAD=25
HANG_SAMPLES_DIR="$BUILD_DIR/test-output/hang-samples"
start_hang_sampler() {
    [ -x /usr/bin/sample ] && [ "$TEST_TIMEOUT" -gt $((HANG_LEAD * 2)) ] 2>/dev/null || return 0
    rm -rf "$HANG_SAMPLES_DIR"
    (
        seen=" "
        while kill -0 $$ 2>/dev/null; do
            while read -r pid label; do
                case "$seen" in *" $pid "*) continue ;; esac
                seen="$seen$pid "
                mkdir -p "$HANG_SAMPLES_DIR"
                /usr/bin/sample "$pid" 3 -mayDie -file "$HANG_SAMPLES_DIR/shard-${label/\//-of-}-$pid.txt" > /dev/null 2>&1 &
            done < <(ps -axo pid=,etime=,args= | MB="$MAGERIE_BIN" LIMIT=$((TEST_TIMEOUT - HANG_LEAD)) awk '
                { pid = $1; et = $2; sub(/^[ \t]*[0-9]+[ \t]+[0-9:-]+[ \t]+/, "") }
                index($0, ENVIRON["MB"] " --test=") == 1 {
                    days = 0; if (split(et, d, "-") == 2) { days = d[1]; et = d[2] }
                    n = split(et, t, ":"); secs = 0; for (i = 1; i <= n; i++) secs = secs * 60 + t[i]
                    if (secs + days * 86400 < ENVIRON["LIMIT"]) next
                    b = $0; sub(/.* --test=/, "", b); n = split(b, part, "/"); label = "1/1"
                    if (match(part[n], /-[0-9]+-[0-9]+\.js$/)) { split(substr(part[n], RSTART + 1, RLENGTH - 4), ij, "-"); label = (ij[1] + 1) "/" ij[2] }
                    print pid, label
                }')
            sleep 5
        done
    ) &
    HANG_SAMPLER=$!
}
stop_hang_sampler() {
    [ -n "$HANG_SAMPLER" ] || return 0
    kill "$HANG_SAMPLER" 2>/dev/null || true
    wait "$HANG_SAMPLER" 2>/dev/null || true
    HANG_SAMPLER=""
}
# After a timeout: say where the samples are.
hang_samples_line() {
    local n
    n=$(ls -1 "$HANG_SAMPLES_DIR" 2>/dev/null | wc -l | tr -d ' ')
    if [ "${n:-0}" -gt 0 ]; then
        echo -e "${YELLOW}Where it was stuck: $n process sample(s), taken $HANG_LEAD s before the kill, in ${HANG_SAMPLES_DIR#"$SCRIPT_DIR"/} (the main thread's stack is the first)${NC}"
    fi
}

# --metal-debug / --shader-validation (#934): Metal's validation layers in every
# test process, set here so only the test binary gets them. Errors are logged,
# not asserted, so one run counts all of them; warnings (redundant state, unused
# bindings) are off: 450k lines a full, none of them a bug. Without
# REPORT_TO_STDERR shader validation reports nothing outside Xcode.
if [ -n "$METAL_DEBUG" ]; then
    if [ "$(uname)" != "Darwin" ]; then
        echo -e "${RED}✗ --metal-debug / --shader-validation need macOS (Windows: .\\\\test.ps1 -D3DDebug)${NC}"
        red_reason setup "message=metal validation needs macOS"
        exit 1
    fi
    export MTL_DEBUG_LAYER=1 MTL_DEBUG_LAYER_ERROR_MODE=nslog MTL_DEBUG_LAYER_WARNING_MODE=ignore
    VERDICT_INSTRUMENTS=(--instrument metal-api)
    if [ "$METAL_DEBUG" = shader ]; then
        export MTL_SHADER_VALIDATION=1 MTL_SHADER_VALIDATION_REPORT_TO_STDERR=1
        VERDICT_INSTRUMENTS+=(--instrument metal-shader)
        if [ "$SHADER_SKIPS_GATES" = true ]; then VERDICT_INSTRUMENTS+=(--static-gates skipped); fi
    fi
    echo -e "${YELLOW}  Metal validation on: API$([ "$METAL_DEBUG" = shader ] && echo " + shader")${NC}"
fi

# --timing (#1163): the run measures wall time, so the machine must be quiet:
# only a lane job that holds it (--needs timing) may ask. The verdict says so
# (instrument "timing"), and the merge takes its budget passes from it.
if [ "$TIMING_RUN" = true ]; then
    if [ "${LANE_JOB_NEEDS:-}" != timing ]; then
        echo -e "${RED}✗ --timing measures wall time: run it in a lane job that holds the machine:${NC}"
        red_reason setup "message=--timing outside a lane timing job"
        exit 1
    fi
    export MAGERIE_TIMING_RUN=1
    VERDICT_INSTRUMENTS+=(--instrument timing)
    # The 1-minute load at the start, every 30 s and at the end (#1261): a run whose peak passes
    # the threshold, or that the lane started past its load wait (LANE_TIMING_JUDGED=0), is not
    # judged. The sampler ends with this shell.
    TIMING_LOAD_MAX="${LANE_TIMING_LOAD_MAX:-$(sysctl -n hw.ncpu 2>/dev/null || nproc 2>/dev/null || echo 1)}"
    TIMING_LOAD_FILE=$(mktemp "${TMPDIR:-/tmp}/magerie-timing-load.XXXXXX")
    timing_load() { uptime | sed -E 's/.*load averages?: //' | awk '{ gsub(",", "", $1); print $1 }'; }
    timing_load >> "$TIMING_LOAD_FILE"
    ( while kill -0 $$ 2>/dev/null; do sleep 30; timing_load >> "$TIMING_LOAD_FILE"; done ) > /dev/null 2>&1 &
    TIMING_LOAD_PID=$!
    # Its own job, so killing it at the end prints no "Terminated" notice into the log.
    disown "$TIMING_LOAD_PID" 2>/dev/null || true
    echo -e "${YELLOW}  Timing run: wall-time budgets assert (lane job ${LANE_JOB_ID:-?}), load at start: $(uptime | sed -E 's/.*load averages?: //')${NC}"
fi

# The last run's raw output, every shard and every --repeat run in its own
# section, kept after the run (#922 H4): the temp files below are deleted.
# test.ps1 keeps the same file.
LAST_RUN_LOG="$BUILD_DIR/test-output/last-run.log"
mkdir -p "$(dirname "$LAST_RUN_LOG")"
: > "$LAST_RUN_LOG"

if [ "$PARALLEL" -gt 1 ] 2>/dev/null; then
    # Parallel mode: run N shards simultaneously
    MAGERIE_BIN="$(harness_exe)" || { echo -e "${RED}✗ could not make the harness copy of the app${NC}"; red_reason setup "message=harness copy of the app"; exit 1; }
    SHARD_PIDS=()
    SHARD_OUTPUTS=()
    for i in $(seq 0 $((PARALLEL-1))); do
        SHARD_FILE=$(mktemp)
        SHARD_OUTPUTS+=("$SHARD_FILE")
        SHARD_OUTPUTS_TO_CLEAN+=" $SHARD_FILE"
        BUNDLE_PATH="$JS_DIR/dist/test-bundle-${i}-${PARALLEL}.js"
        if [ -n "$TIMEOUT_CMD" ]; then
            $TIMEOUT_CMD "$MAGERIE_BIN" --test="$BUNDLE_PATH" > "$SHARD_FILE" 2>&1 &
        else
            "$MAGERIE_BIN" --test="$BUNDLE_PATH" > "$SHARD_FILE" 2>&1 &
        fi
        SHARD_PIDS+=($!)
        LIVE_SHARDS+=" $! "
    done
    run_context "${SHARD_PIDS[@]}"
    start_pri_sampler
    start_hang_sampler
    PRI_EXPECT=$(seq -s, -f "%g/$PARALLEL" 1 "$PARALLEL" | sed 's/,$//')

    # Wait for all shards. A shard exits non-zero whenever one of its tests
    # fails. That is an ordinary red run, and it falls through to the totals
    # and every gate below exactly as a serial run does: exiting here printed
    # the failures but no totals and no gate lines, so a red parallel run said
    # nothing about tsc / lint / the checks. EXIT_CODE carries the first
    # non-zero shard code into the verdict, like the serial binary's.
    EXIT_CODE=0
    SHARD_CODES=()
    for i in $(seq 0 $((PARALLEL-1))); do
        SHARD_CODE=0
        wait ${SHARD_PIDS[$i]} || SHARD_CODE=$?
        LIVE_SHARDS="${LIVE_SHARDS/ ${SHARD_PIDS[$i]} / }"
        SHARD_CODES+=("$SHARD_CODE")
        if [ "$SHARD_CODE" != "0" ] && [ "$EXIT_CODE" = "0" ]; then
            EXIT_CODE=$SHARD_CODE
        fi
    done

    # Merge shard outputs. Fail closed only on a shard that emitted no
    # results (a crash, a runner abort, a timeout): its tests would otherwise
    # vanish from the totals and read as a smaller green run. (#287 item 2)
    OUTPUT=""
    SHARD_DEAD=false
    SHARD_TIMES=""
    SHARD_PLANS=()
    for i in $(seq 0 $((PARALLEL-1))); do
        SHARD_OUT="$(cat "${SHARD_OUTPUTS[$i]}")"
        OUTPUT+="$SHARD_OUT"$'\n'
        printf '[test.sh] shard %d/%d (exit %s)\n%s\n' $((i+1)) "$PARALLEL" "${SHARD_CODES[$i]}" "$SHARD_OUT" >> "$LAST_RUN_LOG"
        # Each shard's own time (the runner's "Duration:" line) and its part of
        # the shard plan (TestOutput.shardPlan: "i/N mine/all hash").
        SHARD_MS=$(grep -E '^Duration: [0-9]+ms$' <<< "$SHARD_OUT" | tail -1 | grep -oE '[0-9]+' || true)
        SHARD_TIMES+="${SHARD_TIMES:+, }$((i+1))/${PARALLEL} $(( ${SHARD_MS:-0} / 1000 ))s"
        SHARD_PLANS+=("$(grep -oE '"shardPlan":"[^"]*"' <<< "$SHARD_OUT" | tail -1 | sed -E 's/^"shardPlan":"(.*)"$/\1/' || true)")
        if ! grep -q "__TEST_RESULTS_JSON__" <<< "$SHARD_OUT"; then
            SHARD_DEAD=true
            if [ "${SHARD_CODES[$i]}" = "124" ]; then
                echo -e "${RED}${BOLD}✗ Shard $((i+1))/${PARALLEL} timed out after ${TEST_TIMEOUT}s${NC}"
                hang_samples_line
                HUNG_FULL=$(grep "▶ START:" <<< "$SHARD_OUT" | tail -1 | sed 's/^[[:space:]]*▶ START: //')
                red_reason timeout "shard=$((i+1))/${PARALLEL}" "test=$HUNG_FULL"
                if [ -n "$HUNG_FULL" ]; then
                    echo -e "${RED}${BOLD}Likely culprit (last test to start, never finished):${NC} ${YELLOW}${HUNG_FULL}${NC}"
                fi
            else
                echo -e "${RED}${BOLD}✗ Shard $((i+1))/${PARALLEL} exited (code ${SHARD_CODES[$i]}) without emitting test results${NC}"
                red_reason no-results "shard=$((i+1))/${PARALLEL}" "code=${SHARD_CODES[$i]}"
            fi
            echo -e "${YELLOW}Last 30 lines of that shard's output:${NC}"
            tail -30 <<< "$SHARD_OUT"
        fi
    done
    for f in "${SHARD_OUTPUTS[@]}"; do rm -f "$f"; done
    SHARD_OUTPUTS_TO_CLEAN=""

    if [ "$SHARD_DEAD" = true ]; then
        echo "$OUTPUT" | print_failures
        if grep -qE '"failed"\s*:\s*[1-9]' <<< "$OUTPUT"; then red_reason tests; fi
        exit 1
    fi

    echo -e "${BLUE}▸ Shard times: ${SHARD_TIMES}${NC}"

    # Fail closed on the shard PLAN (js/tests/framework/shard-plan.ts): each
    # shard ran its part of one plan (one suite count, one hash), the shard
    # indices are 0..N-1 once each, and the parts add up to every suite. A
    # shard that planned over a different suite list, or a bundle that lost
    # its shard, would otherwise run some suites twice and others never.
    SHARD_PLAN_PROBLEM=""
    PLAN_FIRST=""
    PLAN_SUM=0
    PLAN_SEEN=" "
    PLAN_RE='^([0-9]+)/([0-9]+) ([0-9]+)/([0-9]+) ([0-9a-f]+)$'
    for p in "${SHARD_PLANS[@]}"; do
        if [[ ! "$p" =~ $PLAN_RE ]]; then
            SHARD_PLAN_PROBLEM="a shard reported no plan (\"$p\")"
            break
        fi
        P_INDEX="${BASH_REMATCH[1]}"; P_TOTAL="${BASH_REMATCH[2]}"; P_MINE="${BASH_REMATCH[3]}"; P_KEY="${BASH_REMATCH[4]} ${BASH_REMATCH[5]}"
        [ -z "$PLAN_FIRST" ] && PLAN_FIRST="$P_KEY"
        if [ "$P_TOTAL" != "$PARALLEL" ]; then SHARD_PLAN_PROBLEM="a shard planned for ${P_TOTAL} shards, not ${PARALLEL}"; break; fi
        if [ "$P_KEY" != "$PLAN_FIRST" ]; then SHARD_PLAN_PROBLEM="the shards planned differently (${PLAN_FIRST} vs ${P_KEY})"; break; fi
        case "$PLAN_SEEN" in *" $P_INDEX "*) SHARD_PLAN_PROBLEM="shard index ${P_INDEX} ran twice"; break ;; esac
        PLAN_SEEN+="$P_INDEX "
        PLAN_SUM=$((PLAN_SUM + P_MINE))
    done
    if [ -z "$SHARD_PLAN_PROBLEM" ]; then
        if [ "${#SHARD_PLANS[@]}" != "$PARALLEL" ]; then
            SHARD_PLAN_PROBLEM="${#SHARD_PLANS[@]} shard plans for ${PARALLEL} shards"
        elif [ "$PLAN_SUM" != "${PLAN_FIRST%% *}" ]; then
            SHARD_PLAN_PROBLEM="the shards ran ${PLAN_SUM} suites of ${PLAN_FIRST%% *} planned"
        fi
    fi
    if [ -n "$SHARD_PLAN_PROBLEM" ]; then
        SHARD_PLAN_EXIT=1
        echo -e "${RED}${BOLD}✗ Shard plan: ${SHARD_PLAN_PROBLEM}${NC}"
    else
        echo -e "${GREEN}✓ Shard plan: ${PLAN_SUM} suites across ${PARALLEL} shards, each exactly once (plan ${PLAN_FIRST#* })${NC}"
    fi
else
    # Single process mode: a filtered run, --serial / --parallel 1, or --shard
    TEST_BUNDLE_SRC="$JS_DIR/dist/test-bundle.js"
    if [ -n "$SHARD_ONE" ]; then
        TEST_BUNDLE_SRC="$JS_DIR/dist/test-bundle-${SHARD_INDEX}-${SHARD_COUNT}.js"
        # The shard bundles share the one build's map (TEST_MAP above); there
        # is no per-shard map.
        echo -e "${BLUE}▸ Shard ${SHARD_ONE} alone: the full run's plan, no other shard beside it${NC}"
    fi
    cp "$TEST_BUNDLE_SRC" "$RESOURCES_DIR/test-bundle.js"
    # Name the bundle, as the parallel path does: a bare --test loads
    # js/dist/test-bundle.js before the Resources copy (ScriptLoader.cpp), so
    # --shard i/N ran the last filtered bundle and called it the shard.
    MAGERIE_BIN="$(harness_exe)" || { echo -e "${RED}✗ could not make the harness copy of the app${NC}"; red_reason setup "message=harness copy of the app"; exit 1; }
    # The test process runs in the foreground and inherits this script's.
    run_context $$
    start_pri_sampler
    start_hang_sampler
    PRI_EXPECT=${SHARD_ONE:-1/1}
    # --repeat N: N fresh processes over the one bundle, each run's counts
    # printed; OUTPUT holds every run's, so the summary below adds them up.
    ALL_OUTPUT=""
    for ((RUN = 1; RUN <= REPEAT; RUN++)); do
        RUN_OF=""
        [ "$REPEAT" -gt 1 ] && RUN_OF=" (run ${RUN} of ${REPEAT})"
        OUTPUT_FILE=$(mktemp)
        # Preserve binary's exit code without tripping `set -e` when tests fail.
        # The script parses test output to show pass/fail summary — a non-zero exit
        # from the binary (tests failed) must not terminate before that runs.
        EXIT_CODE=0
        if [ -n "$TIMEOUT_CMD" ]; then
            # In the background and waited for: bash runs a trap only once its
            # foreground job ends, and timeout's own group never gets the TERM.
            $TIMEOUT_CMD "$MAGERIE_BIN" --test="$TEST_BUNDLE_SRC" > "$OUTPUT_FILE" 2>&1 &
            LIVE_SHARDS=" $! "
            wait $! || EXIT_CODE=$?
            LIVE_SHARDS=""
            if [ $EXIT_CODE -eq 124 ]; then
                # On timeout, preserve whatever stdout the binary did emit before
                # being killed. Without this we'd delete the file and lose any
                # boot-trace logs that pinpoint where the bundle stalled.
                DEBUG_DUMP="/tmp/magerie-test-timeout.log"
                cp "$OUTPUT_FILE" "$DEBUG_DUMP"
                { echo "[test.sh] run ${RUN} of ${REPEAT} (timed out after ${TEST_TIMEOUT}s)"; cat "$OUTPUT_FILE"; } >> "$LAST_RUN_LOG"
                rm -f "$OUTPUT_FILE"
                echo -e "${RED}${BOLD}✗ Tests timed out after ${TEST_TIMEOUT}s!${NC}"
                hang_samples_line
                # Each test prints "▶ START: <name>" before its body runs (runner.ts).
                # A START with no matching PASS/FAIL is the test that wedged the
                # runner — a synchronous infinite loop or native deadlock the
                # per-test timeout can't catch. Name it so the fix isn't a 454-file
                # bisect.
                HUNG_FULL=$(grep "▶ START:" "$DEBUG_DUMP" | tail -1 | sed 's/^[[:space:]]*▶ START: //')
                red_reason timeout "test=$HUNG_FULL" "run=$RUN"
                if [ -n "$HUNG_FULL" ]; then
                    HUNG_LEAF=$(printf '%s' "$HUNG_FULL" | sed 's/.*> //')
                    echo -e "${RED}${BOLD}Likely culprit (last test to start, never finished):${NC} ${YELLOW}${HUNG_FULL}${NC}"
                    echo -e "${YELLOW}Isolate it: ./test.sh --filter \"${HUNG_LEAF}\"  (a sync infinite loop or native deadlock in that test)${NC}"
                else
                    echo -e "${YELLOW}No test reached its start beacon — the JS bundle likely stalled at bootstrap. Try: cd js && npm run build:test${NC}"
                fi
                echo -e "${YELLOW}Captured pre-timeout stdout (last 50 lines) — full dump at $DEBUG_DUMP:${NC}"
                tail -50 "$DEBUG_DUMP"
                exit 1
            fi
        else
            "$MAGERIE_BIN" --test="$TEST_BUNDLE_SRC" > "$OUTPUT_FILE" 2>&1 || EXIT_CODE=$?
        fi
        OUTPUT=$(cat "$OUTPUT_FILE")
        rm -f "$OUTPUT_FILE"
        printf '[test.sh] run %d of %d (exit %s)\n%s\n' "$RUN" "$REPEAT" "$EXIT_CODE" "$OUTPUT" >> "$LAST_RUN_LOG"

        # Fail closed when the binary died before emitting results: a segfault, a
        # runner abort (magerie.exitApp(1) emits no JSON), or any early exit would
        # otherwise parse as "0 passed, 0 failed" and report success. (#287 item 2)
        if ! grep -q "__TEST_RESULTS_JSON__" <<< "$OUTPUT"; then
            echo -e "${RED}${BOLD}✗ Test binary exited (code ${EXIT_CODE}) without emitting test results${RUN_OF}${NC}"
            red_reason no-results "code=${EXIT_CODE}" "run=$RUN"
            echo -e "${YELLOW}Last 30 lines of output:${NC}"
            tail -30 <<< "$OUTPUT"
            exit 1
        fi
        if [ "$REPEAT" -gt 1 ]; then
            RUN_COUNTS=$(grep -oE '"(passed|failed|skipped)"\s*:\s*[0-9]+' <<< "$OUTPUT" | tr -d ' "' | tr '\n' ' ')
            echo -e "${BLUE}▸ Run ${RUN} of ${REPEAT}: ${RUN_COUNTS}${NC}"
        fi
        ALL_OUTPUT+="$OUTPUT"$'\n'
    done
    OUTPUT="$ALL_OUTPUT"
fi
stop_pri_sampler
stop_hang_sampler
if [ "$HOME_ENTRIES_EXIT" = "0" ]; then
    HOME_ENTRIES_OUT=$(node "$SCRIPT_DIR/scripts/home-entries.mjs" check --before "$HOME_BEFORE") || HOME_ENTRIES_EXIT=$?
else
    HOME_ENTRIES_OUT="✗ could not list the home before the run"
fi
rm -f "$HOME_BEFORE"

END_TIME=$(date +%s)
ELAPSED=$((END_TIME - START_TIME))

# The [shard-budget] lines the shards wrote: a suite or a shard well past its
# plan, by name. A full run keeps its per-suite times (`node
# scripts/suite-timings.mjs --update` turns them into the committed column)
# and refreshes build/suite-timings.local.json, this machine's own timings,
# which build.js lays over the committed table for the next plan (as
# test.ps1 does: the macOS column named 935 of 4049 suites on 5 Nov, and
# the rest were planned at 10 ms).
BUDGET_LINES=$(grep -F '[shard-budget]' <<< "$OUTPUT" | sed -E 's/^[[:space:]]+//' || true)
if [ -n "$BUDGET_LINES" ]; then
    echo -e "${YELLOW}! $(wc -l <<< "$BUDGET_LINES" | tr -d ' ') past the shard plan:${NC}"
    sed 's/^/  /' <<< "$BUDGET_LINES"
fi
if [ "$PARTIAL" = false ]; then
    grep -E '(^|[[:space:]])((✓|✗) .* passed|· .* \(no tests,).*ms\)$' <<< "$OUTPUT" > "$BUILD_DIR/last-suite-times.txt" || true
    node "$SCRIPT_DIR/scripts/suite-timings.mjs" --local 2>&1 | sed 's/^/> /' || true
fi

# What the audio tap did: a test binary it could not mute played aloud, and
# one whose output already ran before its tap (pre=1) could be heard.
if [ -n "$TAP_OUT" ]; then
    TAP_MUTED=$(grep -c "^muted " "$TAP_OUT" 2>/dev/null || true)
    TAP_EARLY=$(grep -c "^muted .* pre=1" "$TAP_OUT" 2>/dev/null || true)
    if grep -q "^error " "$TAP_OUT" 2>/dev/null; then
        echo -e "${YELLOW}▸ Test audio: could not mute $(grep -c "^error " "$TAP_OUT") process(es), they played aloud: $(grep "^error " "$TAP_OUT" | head -3 | tr '\n' ';')${NC}"
    elif [ "${TAP_EARLY:-0}" != "0" ]; then
        echo -e "${YELLOW}▸ Test audio: ${TAP_EARLY} of ${TAP_MUTED} test process(es) were already playing when tapped (could be heard)${NC}"
    elif [ "${TAP_MUTED:-0}" != "0" ]; then
        echo -e "${BLUE}▸ Test audio: ${TAP_MUTED} test process(es) played sound, muted; none playing before its tap${NC}"
    fi
fi

# Wait for background type check + lint to complete.
# `wait` returns the subprocess exit code, which trips `set -e` if tsc found
# errors — so swallow its exit and read the real status from the file.
# Missing exit file reads as failure (fail closed, #287 item 2).
wait $TSC_PID 2>/dev/null || true
TSC_EXIT=$(cat "${TSC_OUTPUT_FILE}.exit" 2>/dev/null || echo "1")
TESTSTSC_EXIT=0
if [ "$FAST_LANE" = true ]; then
if [ "$LANE_TSC" = true ]; then
    if [ -n "${TESTSTSC_PID:-}" ]; then wait "$TESTSTSC_PID" 2>/dev/null || true; fi
    TESTSTSC_EXIT=$(cat "${TESTSTSC_OUTPUT_FILE}.exit" 2>/dev/null || echo "1")
fi
else
for pid in $GATES_PID $GATES_POST_PID; do wait "$pid" 2>/dev/null || true; done
if [ -n "$GATES_DIR" ] && [ -s "$GATES_DIR/run.log" ]; then cat "$GATES_DIR/run.log"; fi
fi

# Extract pass/fail/skip counts from JSON (sum across all shards if parallel)
# Handles both compact ("passed":N) and pretty ("passed": N) JSON formats
PASSED=0
FAILED=0
SKIPPED=0
for val in $(echo "$OUTPUT" | grep -oE '"passed"\s*:\s*[0-9]+' | grep -oE '[0-9]+'); do
    PASSED=$((PASSED + val))
done
for val in $(echo "$OUTPUT" | grep -oE '"failed"\s*:\s*[0-9]+' | grep -oE '[0-9]+'); do
    FAILED=$((FAILED + val))
done
for val in $(echo "$OUTPUT" | grep -oE '"skipped"\s*:\s*[0-9]+' | grep -oE '[0-9]+'); do
    SKIPPED=$((SKIPPED + val))
done
# #437: capability-gated (describeIf) suite coverage. Bundle-global (identical
# across shards), so take the MAX, not the sum.
COND_SKIPPED=0
COND_RAN=0
for val in $(echo "$OUTPUT" | grep -oE '"conditionalSkipped"\s*:\s*[0-9]+' | grep -oE '[0-9]+$'); do
    [ "$val" -gt "$COND_SKIPPED" ] && COND_SKIPPED=$val
done
for val in $(echo "$OUTPUT" | grep -oE '"conditionalRan"\s*:\s*[0-9]+' | grep -oE '[0-9]+$'); do
    [ "$val" -gt "$COND_RAN" ] && COND_RAN=$val
done
COND_NAMES=$(echo "$OUTPUT" | grep -oE 'Skipped capability suites: .*' | head -1 | sed 's/Skipped capability suites: //')
# Declared platform gates ({ platformGated } true on this platform) — informational only.
PLAT_GATED=0
for val in $(echo "$OUTPUT" | grep -oE '"platformGatedSkipped"\s*:\s*[0-9]+' | grep -oE '[0-9]+$'); do
    [ "$val" -gt "$PLAT_GATED" ] && PLAT_GATED=$val
done
PLAT_NAMES=$(echo "$OUTPUT" | grep -oE 'Platform-gated suites skipped by design: .*' | head -1 | sed 's/Platform-gated suites skipped by design: //')

# Zero parsed tests means the suite ran nothing — most likely a typo'd
# --filter. A green "0 passed, 0 failed" is exactly the ghost pass an agent
# can't catch, so fail closed. (#287 item 2)
if [ "$PASSED" = "0" ] && [ "$FAILED" = "0" ] && [ "$SKIPPED" = "0" ]; then
    echo -e "${RED}${BOLD}✗ No tests ran${NC}"
    red_reason no-tests "filter=$TEST_FILTER"
    if [ -n "$TEST_FILTER" ]; then
        echo -e "${YELLOW}Filter \"$TEST_FILTER\" matched no tests or suites.${NC}"
        echo -e "${YELLOW}--filter matches describe/test TITLES, or an exact test file name (file mode).${NC}"
        FIRST_WORD=$(printf '%s' "$TEST_FILTER" | tr 'A-Z ' 'a-z-' | cut -d- -f1)
        SIMILAR=$(ls "$JS_DIR/tests" 2>/dev/null | grep -i -- "$FIRST_WORD" | grep -E '\.test\.tsx?$' | sed -E 's/\.test\.tsx?$//' | head -8 | tr '\n' ' ')
        if [ -n "$SIMILAR" ]; then
            echo -e "${YELLOW}Test files with a similar name (use one as the filter): $SIMILAR${NC}"
        fi
    fi
    exit 1
fi

# Show test output
if [ "$EXPLORE" = true ]; then
    # Exploration mode: show all output (except JSON markers)
    echo "$OUTPUT" | grep -v "__TEST_RESULTS_JSON__"
else
    # Normal mode: filter to just the test results, not JSON.
    # 2>/dev/null: when head cuts at 200 lines, echo gets EPIPE and prints
    # "write error: Broken pipe" — harmless, but it reads like a failure.
    echo "$OUTPUT" 2>/dev/null | grep -E "^(  ✓|  ✗|  ○|  ⚡|    Error:|    Available testIDs:|    Focused element:|Magerie Test Runner|=)" | head -200
    # Each process's report of the timers its tests left pending (#897):
    # the header line and its indented rows, which the filter above drops.
    # Its "made at" rows' bundle frames read as source lines (map_failures).
    echo "$OUTPUT" | awk '/^Timers left pending at a test.s end/ { p = 1; print; next } p && /^  [^ ]/ { print; next } { p = 0 }' | map_failures
fi

echo ""
echo "─────────────────────────────────────────────────"

# Where the suite's time goes (full runs only; a filtered run is short).
if [ "$FAST_LANE" = false ]; then
    echo "$OUTPUT" | node "$SCRIPT_DIR/scripts/slow-tests.mjs" 10 2>/dev/null || true
    echo ""
    # What suites left alive for the runner's texture sweep (#1271).
    echo "$OUTPUT" | node "$SCRIPT_DIR/scripts/swept-textures.mjs" 10 2>/dev/null || true
fi
# Where its disk writes go, and a full holds their budget (#1158).
WRITES_EXIT=0
if [ "$FAST_LANE" = false ]; then
    WRITES_BUDGET=""
    if [ "$PARTIAL" = false ]; then WRITES_BUDGET="--budget"; fi
    echo "$OUTPUT" | node "$SCRIPT_DIR/scripts/test-writes.mjs" $WRITES_BUDGET || WRITES_EXIT=$?
    echo ""
fi

# Report test summary
if [ "$FAILED" = "0" ]; then
    if [ "$SKIPPED" = "0" ]; then
        echo -e "${GREEN}${BOLD}✓ All tests passed!${NC} ${GREEN}($PASSED passed, $FAILED failed) ${BLUE}${ELAPSED}s${NC}${FLAVOR_TAG}"
    else
        echo -e "${GREEN}${BOLD}✓ All tests passed!${NC} ${GREEN}($PASSED passed, $FAILED failed, ${YELLOW}$SKIPPED skipped${NC}${GREEN}) ${BLUE}${ELAPSED}s${NC}${FLAVOR_TAG}"
    fi
else
    echo -e "${RED}${BOLD}✗ Some tests failed${NC} ${RED}($PASSED passed, $FAILED failed) ${BLUE}${ELAPSED}s${NC}${FLAVOR_TAG}"
    echo ""
    echo "Failed tests:"
    echo "$OUTPUT" | print_failures
fi

# A test that skipped because the display was asleep (or the screen locked)
# proved nothing about vsync: name it under the pass line as skipped, never
# passed. Read from the results JSON, so quiet suites count too. Same line
# as test.ps1's.
ASLEEP_SKIPS=$(echo "$OUTPUT" | grep -oE '"name":"([^"\\]|\\.)*","status":"skipped","reason":"([^"\\]|\\.)*"' \
    | grep -iE '"reason":"([^"\\]|\\.)*(display (is )?asleep|screen is locked)' \
    | sed -E 's/^"name":"(([^"\\]|\\.)*)",.*/\1/')
if [ -n "$ASLEEP_SKIPS" ]; then
    ASLEEP_COUNT=$(printf '%s\n' "$ASLEEP_SKIPS" | wc -l | tr -d ' ')
    ASLEEP_NAMES=$(printf '%s\n' "$ASLEEP_SKIPS" | paste -sd ';' - | sed 's/;/; /g')
    echo -e "${YELLOW}!! ${ASLEEP_COUNT} test(s) skipped with the display asleep or the screen locked (skipped, not passed): ${ASLEEP_NAMES}${NC}"
fi

# Report type check result (shown after tests so test summary isn't buried)
if [ "$TSC_EXIT" != "0" ]; then
    echo ""
    echo -e "${RED}✗ TypeScript type errors found${NC}"
    cat "$TSC_OUTPUT_FILE"
else
    echo -e "${GREEN}✓ Type check passed${NC}"
fi

if [ "$FAST_LANE" = true ]; then
    echo -e "${YELLOW}⚡ Fast lane: lint + the static checks skipped (filtered run; tsc ran). Full ./test.sh or --gates runs them.${NC}"
    if [ "$LANE_TSC" = true ]; then
        if [ "$TESTSTSC_EXIT" != "0" ]; then
            echo ""
            echo -e "${RED}✗ Tests type-drift ratchet (the lane's files): new type errors${NC}"
            cat "$TESTSTSC_OUTPUT_FILE"
        else
            echo -e "${GREEN}✓ $(tail -1 "$TESTSTSC_OUTPUT_FILE")${NC}"
        fi
        rm -f "$TESTSTSC_OUTPUT_FILE" "${TESTSTSC_OUTPUT_FILE}.exit"
    fi
elif [ "$SHADER_SKIPS_GATES" = true ]; then
    echo -e "${YELLOW}▸ Lint + the static gates skipped (a --shader-validation full): the plain full on this tree runs them; the verdict says staticGates skipped${NC}"
else
# Lint and the static gates (scripts/run-gates.mjs). GATES_RED is the red
# labels in list order. The report exits 0 with an empty red list or 1 with
# the labels in it; anything else (no red file, a crash, an exit that
# disagrees with the list) is the report failing, and that is red too.
REPORT_EXIT=0
node "$SCRIPT_DIR/scripts/run-gates.mjs" report --dir "$GATES_DIR" --style sh || REPORT_EXIT=$?
GATES_RED=$(cat "$GATES_DIR/red" 2>/dev/null || true)
case "$REPORT_EXIT:$([ -f "$GATES_DIR/red" ] && echo file)${GATES_RED:+:labels}" in
    0:file|1:file:labels) ;;
    *) GATES_RED="static-gates-report" ;;
esac
fi

# Fail closed if the binary itself exited non-zero beyond reported test
# failures (e.g. a crash during shutdown after results were written).
# Under --parallel, EXIT_CODE is the first non-zero shard's code. (#287 item 2)
if [ "${EXIT_CODE:-0}" != "0" ] && [ "$FAILED" = "0" ]; then
    echo ""
    echo -e "${RED}✗ Test binary exited with code ${EXIT_CODE} despite 0 reported failures${NC}"
fi

# #437: capability-suite coverage gate. A green run that silently skipped whole
# describeIf categories (GPU / native FS / archive) is under-covering, which reads
# as "verified" when it isn't. Enforce only on a FULL run (a --filter run legitimately
# under-covers); MAGERIE_HEADLESS=1 acknowledges a genuinely capability-less CI box.
GATE_EXIT=0
echo -e "${GREEN}✓ Capability suites (describeIf): ran ${COND_RAN}, skipped ${COND_SKIPPED}${NC}"
if [ "$PLAT_GATED" -gt 0 ]; then
    echo -e "${YELLOW}  ${PLAT_GATED} platform-gated suite(s) skipped by design: ${PLAT_NAMES}${NC}"
fi
# Why single tests skipped: each shard prints its own skip(reason) tally,
# which never reaches the console from a sharded run (#899 sweep). A full run
# holds it against the baseline (#922 M12).
SKIP_BASELINE=""
if [ "$PARTIAL" = false ]; then SKIP_BASELINE="$SCRIPT_DIR/scripts/skip-baseline.mac.json"; fi
SKIP_BASELINE_EXIT=0
SKIP_REASONS=$(echo "$OUTPUT" | node "$SCRIPT_DIR/scripts/skip-reasons.mjs" ${SKIP_BASELINE:+--baseline "$SKIP_BASELINE"} 2>&1) || SKIP_BASELINE_EXIT=$?
if [ -z "$SKIP_BASELINE" ]; then SKIP_BASELINE_EXIT=0; fi
if [ -n "$SKIP_REASONS" ]; then
    if [ "$SKIP_BASELINE_EXIT" = "0" ]; then echo -e "${YELLOW}${SKIP_REASONS}${NC}"; else echo -e "${RED}${SKIP_REASONS}${NC}"; fi
fi
if [ "$COND_SKIPPED" -gt 0 ]; then
    if [ "$PARTIAL" = true ]; then
        echo -e "${YELLOW}  (filtered or single-shard run — capability-skip guard not enforced)${NC}"
    elif [ "${MAGERIE_HEADLESS:-}" = "1" ]; then
        echo -e "${YELLOW}  MAGERIE_HEADLESS=1 set — ${COND_SKIPPED} capability suite(s) skipped, not enforced${NC}"
    else
        echo ""
        echo -e "${RED}${BOLD}✗ ${COND_SKIPPED} capability suite(s) SKIPPED on a full run — UNDER-COVERAGE${NC}"
        echo -e "${RED}  A native capability (GPU / FS / archive) was unavailable at test-host startup,${NC}"
        echo -e "${RED}  so these describeIf suites did not run (skipped != failed = a silent green):${NC}"
        echo -e "${YELLOW}  ${COND_NAMES}${NC}"
        echo -e "${YELLOW}  The skip may be transient (re-run) or DETERMINISTIC on this box: a vendored${NC}"
        echo -e "${YELLOW}  dependency or hardware the suite needs is absent. Check the skipped test file's${NC}"
        echo -e "${YELLOW}  header comment for the remedy (e.g. inference-onnx-runtime.test.tsx documents${NC}"
        echo -e "${YELLOW}  scripts/fetch-onnxruntime.ps1 + a cmake reconfigure). Genuinely headless box:${NC}"
        echo -e "${YELLOW}  set MAGERIE_HEADLESS=1.${NC}"
        GATE_EXIT=1
    fi
fi

# --metal-debug tally (#934), the twin of test.ps1's -D3DDebug one: every test
# process must say its layers are on (MetalRenderer's [metal-debug] line, from
# the device chain; no marker = a silent fallback, red), and any validation
# error is red. A process is one results block (one per shard and per repeat;
# a process that died has none, and is red as no-results anyway).
METAL_DEBUG_EXIT=0
METAL_DEBUG_PROBLEM=""
if [ -n "$METAL_DEBUG" ]; then
    METAL_PROCS=$(grep -cE '^[[:space:]]*__TEST_RESULTS_JSON__[[:space:]]*$' <<< "$OUTPUT" || true)
    [ "$METAL_PROCS" -gt 0 ] || METAL_PROCS=1
    METAL_WANT='^\[metal-debug\] Metal validation api=on'
    [ "$METAL_DEBUG" = shader ] && METAL_WANT='^\[metal-debug\] Metal validation api=on shader=on'
    METAL_ON=$(grep -c "$METAL_WANT" <<< "$OUTPUT" || true)
    # One line per error. An API error is a "<what> Validation" log line with
    # its message on the next line; shader validation names the kernel itself.
    METAL_ERRORS=$(awk '
        /Magerie\[[0-9]+:[0-9]+\] [A-Za-z ]+ Validation$/ { sub(/^.*Magerie\[[0-9]+:[0-9]+\] /, ""); h = $0; if ((getline m) > 0) print h ": " m; else print h; next }
        /(Compute|Vertex|Fragment|Tile) Function\(/ { sub(/^.*Magerie\[[0-9]+:[0-9]+\] /, ""); print; next }
        /Invalid device (load|store) at offset/ || /failed assertion/ { print }
    ' <<< "$OUTPUT" | sed -E 's/0x[0-9a-f]+/0x_/g')
    METAL_COUNT=$(grep -c . <<< "$METAL_ERRORS" || true)
    if [ "$METAL_ON" -lt "$METAL_PROCS" ]; then
        METAL_DEBUG_PROBLEM="$([ "$METAL_DEBUG" = shader ] && echo "API + shader" || echo API) validation on in ${METAL_ON} of ${METAL_PROCS} test process(es)"
        echo -e "${RED}✗ Metal validation: ${METAL_DEBUG_PROBLEM}${NC}"
        METAL_DEBUG_EXIT=1
    elif [ "$METAL_COUNT" -gt 0 ]; then
        echo -e "${RED}✗ Metal validation: ${METAL_COUNT} error(s)${NC}"
        sort <<< "$METAL_ERRORS" | uniq -c | sort -rn | head -12 | cut -c1-220
        METAL_DEBUG_PROBLEM="${METAL_COUNT} error(s); first: $(head -1 <<< "$METAL_ERRORS" | cut -c1-300)"
        METAL_DEBUG_EXIT=1
    else
        echo -e "${GREEN}✓ Metal validation: no errors (${METAL_ON} process(es))${NC}"
    fi
fi

# Every run: a compute kernel refused for reading past its binds
# (MetalComputePass, #934; test.ps1 does the same for D2D's DispatchCompute).
COMPUTE_CB=$(grep -E '^\[compute-cb\] ' <<< "$OUTPUT" | sort -u || true)
COMPUTE_CB_COUNT=0
if [ -n "$COMPUTE_CB" ]; then
    COMPUTE_CB_COUNT=$(wc -l <<< "$COMPUTE_CB" | tr -d ' ')
    echo -e "${RED}✗ ${COMPUTE_CB_COUNT} compute kernel(s) read past their binds:${NC}"
    sed 's/^/  /' <<< "$COMPUTE_CB"
fi

# H4: the overall verdict is the LAST line, always. The "All tests passed"
# headline above is printed before the tsc / lint / checker / capability gates
# run, so a run can be green by headline and red by exit code ~150 lines later
# (the under-coverage gate did exactly that and got relayed as green). Every
# gate contributes a reason so the tail says WHICH one went red; the earlier
# lines stay as they are because other tooling greps them. Same shape and
# wording as test.ps1.
# add_red: the line's words, then the verdict file's reason (kind, fields).
RED_REASONS=""
add_red() { RED_REASONS="${RED_REASONS:+${RED_REASONS}, }$1"; shift; red_reason "$@"; }
# A timing run past the load threshold is not judged (#1261): its tests' results,
# timed or not, are neither a pass nor a fail, so they add no reason, and the verdict says so
# (timing.judged false, green null). Windows judges the same tests in its full of main.
TIMING_NOT_JUDGED=""
if [ "$TIMING_RUN" = true ]; then
    kill "$TIMING_LOAD_PID" 2>/dev/null || true
    timing_load >> "$TIMING_LOAD_FILE"
    TIMING_LOAD_PEAK=$(sort -n "$TIMING_LOAD_FILE" | tail -1)
    rm -f "$TIMING_LOAD_FILE"
    if [ "${LANE_TIMING_JUDGED:-}" = 0 ]; then
        TIMING_NOT_JUDGED="the lane's load wait ran out at load ${LANE_TIMING_LOAD:-?} (over ${TIMING_LOAD_MAX})"
    elif awk -v l="$TIMING_LOAD_PEAK" -v m="$TIMING_LOAD_MAX" 'BEGIN { exit !(l > m) }'; then
        TIMING_NOT_JUDGED="the load peaked at ${TIMING_LOAD_PEAK} (over ${TIMING_LOAD_MAX})"
    fi
    VERDICT_INSTRUMENTS+=(--timing "judged=$([ -n "$TIMING_NOT_JUDGED" ] && echo false || echo true)" "load=${TIMING_LOAD_PEAK}" "max=${TIMING_LOAD_MAX}" "waited=${LANE_TIMING_WAITED_MIN:-0}")
fi
[ "$FAILED" != "0" ] && [ -z "$TIMING_NOT_JUDGED" ] && add_red "${FAILED} test(s) failed" tests
[ "$TSC_EXIT" != "0" ] && add_red "tsc" tsc
if [ "$RUN_STATIC_GATES" = true ]; then
    for r in $GATES_RED; do add_red "$r" gate "label=$r"; done
fi
[ "$TESTSTSC_EXIT" != "0" ] && add_red "tests-tsc-ratchet" tests-tsc-ratchet
[ "$GATE_EXIT" != "0" ] && add_red "under-coverage" under-coverage
[ "$SKIP_BASELINE_EXIT" != "0" ] && add_red "skip-baseline" skip-baseline
[ "$WRITES_EXIT" != "0" ] && add_red "disk-writes" disk-writes
if [ "$HOME_ENTRIES_EXIT" = "0" ]; then
    echo -e "${BLUE}▸ ${HOME_ENTRIES_OUT#✓ }${NC}"
else
    echo -e "${RED}${HOME_ENTRIES_OUT}${NC}"
    add_red "home-entries" home-entries "message=$(sed -n '2s/^ *//p' <<< "$HOME_ENTRIES_OUT")"
fi
[ "$METAL_DEBUG_EXIT" != "0" ] && add_red "metal-debug" metal-debug "message=$METAL_DEBUG_PROBLEM"
[ "$SHARD_PLAN_EXIT" != "0" ] && add_red "shard-plan" shard-plan "message=$SHARD_PLAN_PROBLEM"
[ "$COMPUTE_CB_COUNT" != "0" ] && add_red "compute-cb" compute-cb "message=${COMPUTE_CB_COUNT} kernel(s); first: $(head -1 <<< "$COMPUTE_CB")"
# The files whose sound the binaries silenced for want of the muted tap (outside
# Terminal, no tap: see the tap above), each named by the runner.
SILENCED_FILES=$(grep -oE '^✗ AUDIO SILENCED: [^ ]+' <<< "$OUTPUT" | sed -e 's/^✗ AUDIO SILENCED: //' -e 's#.*/##' -e 's/\.tsx$//' -e 's/\.test$//' | sort -u | paste -sd, - || true)
if [ -n "$SILENCED_FILES" ]; then
    echo -e "${RED}✗ Audio silenced, no muted tap outside Terminal: ${SILENCED_FILES}${NC}"
    echo "  Rerun them inside Terminal: scripts/normal-prio.sh ./test.sh --no-build --filter ${SILENCED_FILES}"
    add_red "audio silenced" audio-silenced "files=${SILENCED_FILES}"
fi
# Each harness process's priority across the run (start_pri_sampler), one
# line: a process held below the normal band, or a shard never sampled, is
# red, so a timing red can be read against the priority it ran at.
if [ -n "$PRI_SAMPLES" ]; then
    PRI_JSON=$(mktemp)
    PRI_EXIT=0
    PRI_OUT=$(node "$SCRIPT_DIR/scripts/run-pri.mjs" --samples "$PRI_SAMPLES" --expect "${PRI_EXPECT:-}" --out "$PRI_JSON") || PRI_EXIT=$?
    if [ "$PRI_EXIT" = 0 ]; then
        echo -e "${BLUE}▸ ${PRI_OUT}${NC}"
    else
        echo -e "${RED}✗ ${PRI_OUT}${NC}"
        add_red "test process pri" low-pri "message=$(sed -n '2s/^ *//p' <<< "$PRI_OUT")"
    fi
    VERDICT_PRI=(--pri "$PRI_JSON")
fi
# Exit 1 is the failed tests' own code: in a run not judged, no more a red than they are.
if [ "${EXIT_CODE:-0}" != "0" ] && ! { [ -n "$TIMING_NOT_JUDGED" ] && [ "$EXIT_CODE" = 1 ] && [ "$FAILED" != "0" ]; }; then
    add_red "binary exit ${EXIT_CODE}" binary-exit "code=${EXIT_CODE}"
fi

# Each test process writes its scratch to its own magerie-test-<pid> folder
# (#697), named by the runner's __TEST_TEMP_DIR__ line. A green run removes
# them; a red run keeps them to inspect, and the next run's dead-pid prune
# sweeps them. Only a folder named magerie-test-<digits> is ever removed.
RUN_TEMP_DIRS=$(echo "$OUTPUT" | grep -oE '__TEST_TEMP_DIR__ .+' | sed 's/^__TEST_TEMP_DIR__ //' | sort -u || true)

# A timing run prints the load beside its result (#1261), so a red under load reads as one.
if [ "$TIMING_RUN" = true ]; then echo -e "${YELLOW}  Timing run: load at end: $(uptime | sed -E 's/.*load averages?: //')${NC}"; fi
write_verdict
echo ""
if [ -n "$RED_REASONS" ]; then
    if [ -n "$RUN_TEMP_DIRS" ]; then
        echo -e "${YELLOW}Kept for inspection (removed by the next run):${NC}"
        echo "$RUN_TEMP_DIRS" | sed 's/^/  /'
    fi
    save_red_logs
    echo -e "${RED}${BOLD}✗ SUITE RED (exit 1): ${RED_REASONS}${NC}${FLAVOR_TAG}${VERDICT_NOTE}"
    no_verdict_line 1
    exit 1
fi
while IFS= read -r dir; do
    [ -z "$dir" ] && continue
    base=$(basename "${dir%/}")
    if [[ "$base" =~ ^magerie-test-[0-9]+$ ]] && [ -d "$dir" ]; then
        rm -rf "$dir" || true
    fi
done <<< "$RUN_TEMP_DIRS"
if [ -n "$TIMING_NOT_JUDGED" ]; then
    echo -e "${YELLOW}${BOLD}◦ NOT JUDGED (exit 4): ${TIMING_NOT_JUDGED}; ${PASSED} passed and ${FAILED} failed count as neither${NC}${FLAVOR_TAG}${VERDICT_NOTE}"
    exit 4
fi
echo -e "${GREEN}${BOLD}✓ SUITE GREEN (exit 0)${NC}${FLAVOR_TAG}${VERDICT_NOTE}"
exit 0
