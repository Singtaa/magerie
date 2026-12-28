// Windows test-mode output capture (#663).
//
// In test mode the binary writes its output to magerie_test_output.txt, which
// test.ps1 then parses for __TEST_RESULTS_JSON__. Until #663 only the iostream
// side was redirected (a std::cout / std::cerr rdbuf swap), and the CRT streams
// of a GUI-subsystem process launched without a console had nowhere to go:
// `fprintf(stderr, ...)` printed into the void. That is not a missing log line,
// it is a wrong answer - instrumentation that prints nothing reads as a
// disproved hypothesis, which is what happened on #655 before the detector was
// moved to std::cerr.
//
// WinMain announces each channel by name right after the redirect. This suite
// reads the log back and insists all three lines are there, so a regression on
// either channel fails the suite instead of going quiet.
//
// Windows-only by construction: on macOS test.sh inherits stdio from the
// launching terminal and there is no log file to read.

import { describeIf, test, expect } from "./framework"

const IS_WINDOWS = typeof magerie !== "undefined" && magerie.platform === "windows"

// The runner prints this unconditionally before each test (runner.ts "▶ START"),
// through console.log -> std::cout. Finding it proves the log being read is the
// one THIS process is writing, not a file left behind by an earlier run.
const OWN_TEST_NAME = "the log being read is the one this run is writing"

// WinMain exports the resolved path; the relative name is the fallback (the
// runner starts the binary with its own directory as the working directory).
function logPath(): string {
    const fromEnv = magerie.getenv ? magerie.getenv("MAGERIE_TEST_LOG") : ""
    return fromEnv !== "" ? fromEnv : "magerie_test_output.txt"
}

function readLog(): string {
    const path = logPath()
    const res = magerie.fs.readFile(path)
    if (!res.ok) {
        throw new Error(
            `could not read the test log at "${path}" (${res.error.code}: ${res.error.message})`,
        )
    }
    return res.value
}

describeIf(IS_WINDOWS, "windows test-mode output capture (#663)", () => {
    test(OWN_TEST_NAME, () => {
        expect(magerie.fs.exists(logPath())).toBe(true)
        expect(readLog().indexOf(OWN_TEST_NAME)).toBeGreaterThan(-1)
    })

    test("fprintf(stderr) reaches the log, so the CRT stream is redirected", () => {
        const log = readLog()
        // Liveness first: without it, an empty or unreadable log would make the
        // real assertion vacuous rather than red.
        expect(log.indexOf(OWN_TEST_NAME)).toBeGreaterThan(-1)
        expect(log.indexOf("[test-mode] crt stderr captured")).toBeGreaterThan(-1)
    })

    test("std::cout and std::cerr still reach the log, so the iostream side is intact", () => {
        const log = readLog()
        expect(log.indexOf(OWN_TEST_NAME)).toBeGreaterThan(-1)
        expect(log.indexOf("[test-mode] iostream cout captured")).toBeGreaterThan(-1)
        expect(log.indexOf("[test-mode] iostream cerr captured")).toBeGreaterThan(-1)
    })
}, { platformGated: magerie.platform !== "windows" })
