// A Terminal session signals only the shell it still holds (#1286, row 1).
//
// The reader thread reaps a shell that exits (type `exit`, or it dies), but
// the session lives on until the node goes: deleted, its board closed, or the
// app quit. Stopping it sent SIGHUP to the pid the shell had, which by then the
// OS may have handed to any other process of the user's, and a SIGHUP ends a
// process that does not catch it. An unreaped child, live or a zombie, holds
// its pid; a reaped one names nothing. So a session signals its shell only
// while it has not reaped it, under one lock with the reap.
//
// A test cannot make a real pid come round again, so a test-only hook points
// a reaped session's record at a stand-in stranger: another session's live
// shell. The hook refuses a session that is not reaped, so it can never aim a
// signal at a live pid itself. macOS only: Windows holds its child by a
// process handle, not a pid.

import React from "react"
import { describeIf, test, expect, mountTestHarness, pressKey, settle, wallSleep } from "./framework"
import { View } from "../src/magerie-react"
import { hasPrompt } from "./terminal-shell"
import { isWindowsPlatform } from "../src/utils"

const WINDOWS = isWindowsPlatform()
const AVAILABLE = typeof magerie.terminal !== "undefined" && magerie.terminal.isAvailable()

function typeLine(s: string) {
    for (const ch of s) pressKey(ch, ch)
    pressKey("Enter", "Enter")
}

const screen = (id: string) => magerie.terminal.debugGetScreenText(id) ?? ""
const running = (id: string) => magerie.terminal.getStatus(id)?.running === true

describeIf(AVAILABLE && !WINDOWS, "A Terminal session signals only the shell it still holds (#1286)", () => {
    test("stopping a session whose shell was reaped leaves the process now at its pid alone", { timeout: 40000 }, async () => {
        magerie.terminal.debugTakeReapedExitCodes()
        const stranger = magerie.terminal.createSession(60, 12)
        const dead = magerie.terminal.createSession(60, 12)
        expect(stranger).not.toBe("")
        expect(dead).not.toBe("")
        try {
            mountTestHarness(
                <View testID="term-root" style={{ flex: 1, flexDirection: "row" }}>
                    <magerie-terminal testID="term-stranger" sessionId={stranger} fontSize={13} style={{ flex: 1 }} />
                    <magerie-terminal testID="term-dead" sessionId={dead} fontSize={13} style={{ flex: 1 }} />
                </View>
            )
            await settle("both prompts", () => hasPrompt(screen(stranger)) && hasPrompt(screen(dead)), { budgetMs: 15000 })

            // The stranger: a live shell whose pid the dead session will name.
            magerie.setFocusByTestId("term-stranger")
            typeLine("echo PID=$$")
            let pid = 0
            await settle("the stranger's pid", () => {
                const m = /(^|\n)PID=(\d+)/m.exec(screen(stranger))
                if (m) pid = Number(m[2])
                return pid > 1
            }, { budgetMs: 10000 })

            // The dead session: its shell exits and the reader reaps it.
            // `exit 0`, not a bare `exit`: that returns the last command's
            // status, which the person's rc files decide.
            magerie.setFocusByTestId("term-dead")
            typeLine("exit 0")
            await settle("the dead session's shell reaped", () => !running(dead), { budgetMs: 10000 })

            // The hook refuses a live shell, and takes the reaped one.
            expect(magerie.terminal._standInPidForTests!(stranger, pid)).toBe(false)
            expect(magerie.terminal._standInPidForTests!(dead, pid)).toBe(true)

            magerie.terminal.killSession(dead)
            expect(magerie.terminal.debugTakeReapedExitCodes()).toEqual([0])
            await wallSleep(500)
            const alive = running(stranger)
            expect(alive ? "the stranger is alive" : "the stranger was ended").toBe("the stranger is alive")
            // And it still answers.
            magerie.setFocusByTestId("term-stranger")
            typeLine("echo ALIVE-$((2+3))")
            await settle("the stranger answers", () => /(^|\n)ALIVE-5( |$)/m.test(screen(stranger)), { budgetMs: 10000 })

            // Control: the stranger's own session still ends its live shell,
            // by the hang-up: zsh catches SIGHUP and exits 1, a shell that does
            // not exits 128 + SIGHUP. Not 137, the SIGKILL after the 2 s grace.
            magerie.terminal.killSession(stranger)
            const codes = magerie.terminal.debugTakeReapedExitCodes()
            expect(codes.length === 1 && (codes[0] === 1 || codes[0] === 129) ? "ended by the hang-up" : `exit codes ${codes.join(", ")}`).toBe("ended by the hang-up")
        } finally {
            // A no-op for a session already ended.
            magerie.terminal.killSession(stranger)
            magerie.terminal.killSession(dead)
        }
    })
}, { platformGated: WINDOWS })
