// A terminal closed while its shell is still starting.
//
// A Windows screen collected "pwsh.exe - Application Error (0xc0000142)"
// pop-ups for months: 284 'Application Popup' events (System log, id 26)
// since 18 Aug, 36 a day on 10 and 11 Oct, every one a shell Magerie's
// Terminal engine had just spawned. Ending a session closed its
// pseudoconsole first, and a shell still starting attaches to that console
// inside its DLL initialisation: with the console gone the attach fails, the
// loader reports STATUS_DLL_INIT_FAILED (0xC0000142) and Windows raises a
// hard-error pop-up on the desktop. A Terminal node closed right after it
// opened did it; a test run did it several times a second. Measured outside
// Magerie on 2026-10-11 with ConPty.cpp's own spawn: the console closed right
// after the spawn failed the start of 2 shells in 3. The teardown now ends
// the shell first and closes its console after (ConPty.cpp,
// CloseAndTerminate).
//
// Each case opens sessions and kills them at once, the way a Terminal node
// closed right after it opened does (TerminalNode.tsx: createSession, then
// killSession on unmount), and reads the shells' exit codes back.
// debugSetQuietChildErrors keeps a red run off the screen of the person at
// the machine: the shells inherit the app's critical-error mode, so a failed
// start exits 0xC0000142 instead of raising the pop-up, and the exit code is
// what is counted. That switch is test-only; shipped builds never set it, and
// the System log is not read here because it is machine-wide (parallel
// shards and other checkouts on the same box write it too).

import { describeIf, test, expect, wallSleep } from "./framework"
import { isWindowsPlatform } from "../src/utils"

const AVAILABLE =
    typeof magerie !== "undefined" && typeof magerie.terminal !== "undefined" && magerie.terminal.isAvailable() &&
    typeof magerie.terminal.debugTakeReapedExitCodes === "function"

/** STATUS_DLL_INIT_FAILED as the engine's int exit code. */
const DLL_INIT_FAILED = 0xC0000142 | 0

const realSetTimeout = globalThis.setTimeout

function hex(code: number): string {
    return "0x" + (code >>> 0).toString(16).toUpperCase()
}

describeIf(AVAILABLE, "terminal: a session ended while its shell starts", () => {
    test("killed the moment it opens, again and again: no shell fails its start", { timeout: 60000 }, async () => {
        const windows = isWindowsPlatform()
        const priorQuiet = magerie.terminal.debugSetQuietChildErrors(true)
        // Liveness: on Windows the switch exists and is on, so a failed start
        // shows as its exit code, not as a pop-up the test cannot see.
        if (windows) {
            expect(priorQuiet === null).toBe(false)
            expect(magerie.terminal.debugSetQuietChildErrors(true)).toBe(true)
        }
        magerie.terminal.debugTakeReapedExitCodes()   // start from an empty list
        // Delays between open and kill: most at once (the start is still
        // under way), a few later to cover a slower box's start.
        const delaysMs = [0, 0, 0, 0, 0, 0, 0, 0, 10, 25, 50, 100]
        const killMs: number[] = []
        try {
            for (const d of delaysMs) {
                const id = magerie.terminal.createSession(80, 24)
                expect(id).not.toBe("")
                if (d > 0) await wallSleep(d)
                const t0 = Date.now()
                magerie.terminal.killSession(id)
                killMs.push(Date.now() - t0)
            }
        } finally {
            if (windows) magerie.terminal.debugSetQuietChildErrors(priorQuiet === true)
        }
        const codes = magerie.terminal.debugTakeReapedExitCodes()
        const summary = `exit codes ${codes.map(hex).join(" ")}; kill ms ${killMs.join(" ")}`
        console.log(`[terminal-teardown-start] ${summary}`)
        // Liveness: every kill reaped a shell the engine had spawned.
        expect(codes.length).toBe(delaysMs.length)
        const failed = codes.filter((c) => c === DLL_INIT_FAILED).length
        expect(failed === 0 ? "no failed start" : `${failed} of ${codes.length} shells failed their start (${summary})`)
            .toBe("no failed start")
    })
})
