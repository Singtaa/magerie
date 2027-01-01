// Terminal engine P1 e2e (#561): spawn the user's default shell in a PTY,
// render it through <magerie-terminal>, drive it with NATIVE key events (the
// only input path - there is no JS write API by design), and assert the
// round-trip on the screen grid plus painted pixels.
//
// Real-thread caveat: PTY output arrives on a reader thread in wall-clock
// time and is drained by App::Update's terminal Tick, so waiting uses real
// setTimeout polling (the script-video-bake-e2e pattern), NOT the synthetic
// advanceTime waitFor.
//
// Runs on macOS (zsh) and Windows (pwsh, #561 P3). Shell-specific command
// strings and the prompt predicate come from ./terminal-shell; the macOS
// branch there is byte-identical to what this suite shipped with.

import React from "react"
import {
    describeIf,
    test,
    expect,
    mountTestHarness,
    pressKey,
    getRect,
    dragFromTo,
    settle,
} from "./framework"
import { View } from "../src/magerie-react"
import { shell, hasPrompt, BANNER_PREFIX } from "./terminal-shell"
import { isWindowsPlatform } from "../src/utils"

const AVAILABLE =
    typeof magerie.terminal !== "undefined" && magerie.terminal.isAvailable()

function typeString(s: string) {
    for (const ch of s) pressKey(ch, ch)
}

// P4's frame-budget contract, shared with the Windows Ctrl+C block below: a
// flood parses at most 256KB per tick and the reader blocks at 1MB queued, so
// the app must stay responsive THROUGHOUT - pinned by interrupting mid-flood
// and requiring the prompt back within an interactive bound, then a normal
// command. Mounts the session's element itself; the caller owns the session.
async function floodThenInterrupt(id: string) {
    mountTestHarness(
        <View testID="term-root" style={{ flex: 1, backgroundColor: "#000000" }}>
            <magerie-terminal testID="term" sessionId={id} fontSize={13} style={{ flex: 1 }} />
        </View>
    )
    await settle("shell prompt", () =>
        hasPrompt(magerie.terminal.debugGetScreenText(id) ?? ""), { budgetMs: 10000 })
    magerie.setFocusByTestId("term")

    typeString(shell.flood)
    pressKey("Enter", "Enter")
    // Liveness gate: the flood is actually flowing (screen shows large
    // sequence numbers scrolling).
    await settle("flood flowing", () => {
        const t = magerie.terminal.debugGetScreenText(id) ?? ""
        return /(^|\n)\d{4,}( |$)/m.test(t)
    }, { budgetMs: 10000 })

    // Interrupt mid-flood: Ctrl+C through the native key path. The prompt
    // must return promptly even with a megabyte queued.
    const interruptAt = Date.now()
    pressKey("c", "KeyC", magerie.Modifier.Ctrl)
    await settle("prompt back after interrupt", () => {
        const rows = (magerie.terminal.debugGetScreenText(id) ?? "").split("\n")
        const last = rows.filter((r) => r.trim().length > 0).pop() ?? ""
        return shell.isPrompt(last)
    }, { budgetMs: 8000, diagnose: () => {
        // #665: "the prompt never came back" and "the flood is still pouring
        // so the prompt scrolled off" look identical from the predicate.
        // These separate them.
        const text = magerie.terminal.debugGetScreenText(id) ?? ""
        const rows = text.split("\n")
        const nonEmpty = rows.filter((r) => r.trim().length > 0)
        const last = nonEmpty.pop() ?? ""
        return {
            lastNonEmptyRow: JSON.stringify(last.slice(-60)),
            looksLikePrompt: shell.isPrompt(last),
            stillFlooding: /(^|\n)\d{4,}( |$)/m.test(text),
            nonEmptyRows: nonEmpty.length + 1,
        }
    } })
    const interruptMs = Date.now() - interruptAt
    // Generous CI bound; interactive feel is the real target (~<1s).
    expect(interruptMs < 6000).toBe(true)

    // And the session is still healthy for normal use.
    typeString(shell.echo42)
    pressKey("Enter", "Enter")
    await settle("post-flood echo", () => {
        const t = magerie.terminal.debugGetScreenText(id) ?? ""
        return /(^|\n)42( |$)/m.test(t)
    }, { budgetMs: 10000 })
}

describeIf(AVAILABLE, "terminal engine P1 (#561)", () => {
    test("shell round-trip: spawn, native-key echo, painted grid, kill", { timeout: 30000 }, async () => {
        const id = magerie.terminal.createSession(60, 12)
        expect(id).not.toBe("")

        mountTestHarness(
            <View testID="term-root" style={{ flex: 1, backgroundColor: "#000000" }}>
                <magerie-terminal testID="term" sessionId={id} fontSize={13} style={{ flex: 1 }} />
            </View>
        )

        // Liveness gate 1: the shell actually started and wrote a prompt.
        await settle("shell prompt", () => {
            const t = magerie.terminal.debugGetScreenText(id) ?? ""
            return hasPrompt(t)
        }, { budgetMs: 10000 })

        // Focus the element and type through the NATIVE key path. The result
        // 42 appears on its own line; the typed line only ever contains the
        // unexpanded "$((6*7))" text, so matching a lone "42" proves the
        // shell executed input that traveled key-by-key through the PTY.
        magerie.setFocusByTestId("term")
        expect(magerie.getFocusedTestId()).toBe("term")
        typeString(shell.echo42)
        pressKey("Enter", "Enter")

        await settle("echo output", () => {
            const t = magerie.terminal.debugGetScreenText(id) ?? ""
            return /(^|\n)42( |$)/m.test(t)
        }, { budgetMs: 10000 })

        // Pixel liveness: the element painted its terminal background
        // (16,16,20) over the pure-black harness root.
        magerie.forceRender()
        const rect = getRect("term")
        const px = magerie.readPixel(
            Math.round(rect.x + rect.width / 2),
            Math.round(rect.y + rect.height / 2)
        )
        expect(px).not.toBe(null)
        expect(Math.abs(px!.r - 16) <= 5).toBe(true)
        expect(Math.abs(px!.g - 16) <= 5).toBe(true)
        expect(Math.abs(px!.b - 20) <= 5).toBe(true)

        // Glyph ink: the prompt/echo text (fg 221,221,221) painted bright
        // pixels somewhere in the first two text rows. Guards against a
        // regression where the grid state is right but glyphs never draw.
        let brightHits = 0
        const inkY0 = Math.round(rect.y + 8)
        const inkY1 = Math.round(rect.y + 40)
        for (let y = inkY0; y <= inkY1 && brightHits < 3; y += 2) {
            for (let x = Math.round(rect.x + 6); x < Math.round(rect.x + 300) && brightHits < 3; x += 2) {
                const p = magerie.readPixel(x, y)
                if (p && p.r + p.g + p.b > 300) brightHits++
            }
        }
        expect(brightHits >= 3).toBe(true)

        const status = magerie.terminal.getStatus(id)
        expect(status !== null).toBe(true)
        expect(status!.running).toBe(true)
        expect(status!.cols).toBe(60)
        expect(status!.rows).toBe(12)

        magerie.terminal.killSession(id)
        expect(magerie.terminal.getStatus(id)).toBe(null)
    })

    test("Cmd+V pastes the native clipboard via bracketed paste (P2)", { timeout: 30000 }, async () => {
        const id = magerie.terminal.createSession(60, 12)
        expect(id).not.toBe("")
        try {
            mountTestHarness(
                <View testID="term-root" style={{ flex: 1, backgroundColor: "#000000" }}>
                    <magerie-terminal testID="term" sessionId={id} fontSize={13} style={{ flex: 1 }} />
                </View>
            )
            await settle("shell prompt", () => {
                return hasPrompt(magerie.terminal.debugGetScreenText(id) ?? "")
            }, { budgetMs: 10000 })

            magerie.setFocusByTestId("term")
            expect(magerie.getFocusedTestId()).toBe("term")

            // The platform paste chord must read the NATIVE clipboard and
            // bracketed-paste it into the PTY; Enter executes. Output "P2-25"
            // only exists if the paste round-trip ran (the pasted line shows
            // the unexpanded arithmetic).
            magerie.copyToClipboard(shell.echoPasted)
            pressKey(...shell.pasteKey())
            pressKey("Enter", "Enter")
            await settle("pasted echo output", () => {
                const t = magerie.terminal.debugGetScreenText(id) ?? ""
                return /(^|\n)P2-25( |$)/m.test(t)
            }, { budgetMs: 10000 })
        } finally {
            magerie.terminal.killSession(id)
        }
    })

    test("a bare modifier keydown writes nothing (#618 P3: Shift typed an S)", { timeout: 30000 }, async () => {
        // Windows delivers WM_KEYDOWN for a modifier press on its own (key
        // "Shift"), and the engine used to take the first letter of any
        // unrecognised key name as printable: every shifted character in a
        // Terminal node arrived with an S in front of it. macOS routes bare
        // modifiers to flagsChanged, so only the injected event reaches the
        // engine there; the pin is platform-neutral by construction.
        const id = magerie.terminal.createSession(60, 12)
        expect(id).not.toBe("")
        try {
            mountTestHarness(
                <View testID="term-root" style={{ flex: 1, backgroundColor: "#000000" }}>
                    <magerie-terminal testID="term" sessionId={id} fontSize={13} style={{ flex: 1 }} />
                </View>
            )
            await settle("shell prompt", () =>
                hasPrompt(magerie.terminal.debugGetScreenText(id) ?? ""), { budgetMs: 10000 })
            magerie.setFocusByTestId("term")
            expect(magerie.getFocusedTestId()).toBe("term")

            // Bare modifiers, then the same command the round-trip test types.
            pressKey("Shift", "ShiftLeft")
            pressKey("Control", "ControlLeft")
            pressKey("CapsLock", "CapsLock")
            typeString(shell.echo42)
            pressKey("Enter", "Enter")
            // Liveness: the command ran and printed 42 on its own line.
            await settle("echo output", () =>
                /(^|\n)42( |$)/m.test(magerie.terminal.debugGetScreenText(id) ?? ""), { budgetMs: 10000 })
            // The claim: no letter was typed by the modifier presses, so the
            // echoed command line starts with the command, not with "SCC".
            const txt = magerie.terminal.debugGetScreenText(id) ?? ""
            const cmdLine = txt.split("\n").find((l) => l.includes(shell.echo42)) ?? ""
            expect(cmdLine.length > 0).toBe(true)
            expect(/[SC]+echo/.test(cmdLine)).toBe(false)
            expect(/(^|\n)[^\n]*SCC[^\n]*\n/m.test(txt)).toBe(false)
        } finally {
            magerie.terminal.killSession(id)
        }
    })

    test("resize propagates to the session grid", { timeout: 15000 }, async () => {
        const id = magerie.terminal.createSession(40, 10)
        expect(id).not.toBe("")
        try {
            expect(magerie.terminal.resizeSession(id, 100, 30)).toBe(true)
            const status = magerie.terminal.getStatus(id)
            expect(status!.cols).toBe(100)
            expect(status!.rows).toBe(30)
        } finally {
            magerie.terminal.killSession(id)
        }
    })

    test("wheel scrolls into scrollback; typing snaps back live (P2)", { timeout: 30000 }, async () => {
        const id = magerie.terminal.createSession(60, 8)
        expect(id).not.toBe("")
        try {
            mountTestHarness(
                <View testID="term-root" style={{ flex: 1, backgroundColor: "#000000" }}>
                    <magerie-terminal testID="term" sessionId={id} fontSize={13} style={{ flex: 1 }} />
                </View>
            )
            await settle("shell prompt", () =>
                hasPrompt(magerie.terminal.debugGetScreenText(id) ?? ""), { budgetMs: 10000 })

            magerie.setFocusByTestId("term")
            typeString(shell.seq40)
            pressKey("Enter", "Enter")
            await settle("seq output scrolled", () => {
                const t = magerie.terminal.debugGetScreenText(id) ?? ""
                return /(^|\n)40( |$)/m.test(t)  // tail of the sequence on screen
            }, { budgetMs: 10000 })
            // 40 lines through an 8-row screen => history exists.
            expect(magerie.terminal.getScrollOffset(id)).toBe(0)

            // Wheel up (positive deltaY = toward history) over the element.
            magerie.forceRender()
            const rect = getRect("term")
            const cx = Math.round(rect.x + rect.width / 2)
            const cy = Math.round(rect.y + rect.height / 2)
            // Scroll far past the clamp: the view pins to the top of history,
            // where the original sequence command line lives (it scrolled off
            // the live screen, so only the history view can show it).
            for (let i = 0; i < 25; i++) magerie.injectScroll(cx, cy, 0, 60)
            const offset = magerie.terminal.getScrollOffset(id)
            const backView = magerie.terminal.debugGetScreenText(id) ?? ""
            expect(offset).toBeGreaterThan(0)
            expect(backView.includes(shell.seq40)).toBe(true)

            // Any key input snaps back to the live screen.
            pressKey("ArrowDown", "ArrowDown")
            expect(magerie.terminal.getScrollOffset(id)).toBe(0)
        } finally {
            magerie.terminal.killSession(id)
        }
    })

    test("drag-select + Cmd+C copies the selected grid text (P2)", { timeout: 30000 }, async () => {
        const id = magerie.terminal.createSession(60, 12)
        expect(id).not.toBe("")
        try {
            mountTestHarness(
                <View testID="term-root" style={{ flex: 1, backgroundColor: "#000000" }}>
                    <magerie-terminal testID="term" sessionId={id} fontSize={13} style={{ flex: 1 }} />
                </View>
            )
            await settle("shell prompt", () =>
                hasPrompt(magerie.terminal.debugGetScreenText(id) ?? ""), { budgetMs: 10000 })

            magerie.setFocusByTestId("term")
            // `clear` pins the layout: row 0 = prompt+command, row 1 = output.
            typeString(shell.clear)
            pressKey("Enter", "Enter")
            await settle("cleared", () => {
                const t = (magerie.terminal.debugGetScreenText(id) ?? "").split("\n")
                return t.length > 0 && shell.isPrompt(t[0]) && !t[0].includes(shell.clear)
            }, { budgetMs: 10000 })
            typeString("echo COPYME-TOKEN")
            pressKey("Enter", "Enter")
            await settle("echo output", () => {
                const lines = (magerie.terminal.debugGetScreenText(id) ?? "").split("\n")
                return lines[1] === "COPYME-TOKEN"
            }, { budgetMs: 10000 })

            // Drag across row 1 (the output row): from col 0 to ~col 20.
            magerie.forceRender()
            const rect = getRect("term")
            const cell = (magerie.findElementByTestId("term") as unknown as {
                getCellSize(): { width: number; height: number } | null
            }).getCellSize()!
            const pad = 6
            const rowMidY = rect.y + pad + cell.height * 1.5
            dragFromTo(rect.x + pad + 1, rowMidY, rect.x + pad + cell.width * 20, rowMidY)

            magerie.copyToClipboard("sentinel-not-overwritten")
            pressKey(...shell.copyKey())
            expect(magerie.getClipboardText()).toBe("COPYME-TOKEN")
        } finally {
            magerie.terminal.killSession(id)
        }
    })

    test("grid alignment: runs and glyphs land exactly on cell boundaries", { timeout: 30000 }, async () => {
        // Pins the #561 spacing class: the element places each attribute run
        // at startCol*cellW, but glyphs INSIDE a run advance at the font's
        // natural pitch. If natural advance != measured cell width the error
        // amplifies across the 20-W run (owner-reported as "spacing issues"
        // on Windows; Mac's CoreText advance matches Measure exactly).
        const id = magerie.terminal.createSession(100, 12)
        expect(id).not.toBe("")
        try {
            mountTestHarness(
                <View testID="term-root" style={{ flex: 1, backgroundColor: "#000000" }}>
                    <magerie-terminal testID="term" sessionId={id} fontSize={13} style={{ flex: 1 }} />
                </View>
            )
            await settle("shell prompt", () =>
                hasPrompt(magerie.terminal.debugGetScreenText(id) ?? ""), { budgetMs: 10000 })
            magerie.setFocusByTestId("term")

            typeString(shell.clear)
            pressKey("Enter", "Enter")
            await settle("cleared", () => {
                const rows = (magerie.terminal.debugGetScreenText(id) ?? "").split("\n")
                return rows.length > 0 && shell.isPrompt(rows[0]) && !rows[0].includes(shell.clear)
            }, { budgetMs: 10000 })
            typeString(shell.alignProbe)
            pressKey("Enter", "Enter")
            await settle("probe output", () => {
                const rows = (magerie.terminal.debugGetScreenText(id) ?? "").split("\n")
                return rows.length > 1 && shell.alignProbePattern.test(rows[1])
            }, { budgetMs: 10000 })

            magerie.forceRender()
            const rect = getRect("term")
            const cell = (magerie.findElementByTestId("term") as unknown as {
                getCellSize(): { width: number; height: number } | null
            }).getCellSize()!
            const pad = 6
            const originX = rect.x + pad
            const rowY = Math.round(rect.y + pad + cell.height * 1.5)  // output row 1

            const isRed = (p: { r: number; g: number; b: number }) => p.r > 120 && p.g < 90 && p.b < 90
            const isBlue = (p: { r: number; g: number; b: number }) => p.b > 120 && p.r < 90 && p.g < 100
            const isInk = (p: { r: number; g: number; b: number }) => p.r + p.g + p.b > 400

            const scanX = (x0: number, x1: number, pred: (p: { r: number; g: number; b: number }) => boolean) => {
                let first = -1
                let last = -1
                for (let x = Math.round(x0); x <= Math.round(x1); x++) {
                    const px = magerie.readPixel(x, rowY)
                    if (px && pred(px)) {
                        if (first < 0) first = x
                        last = x
                    }
                }
                return { first, last }
            }

            const tol = cell.width * 0.45
            const scanEnd = originX + 30 * cell.width

            // Red bg cells occupy grid cols 20-21, blue 22-23.
            const red = scanX(originX, scanEnd, isRed)
            expect(red.first >= 0).toBe(true)
            expect(Math.abs(red.first - (originX + 20 * cell.width)) <= tol).toBe(true)
            const blue = scanX(originX, scanEnd, isBlue)
            expect(blue.first >= 0).toBe(true)
            expect(Math.abs(blue.first - (originX + 22 * cell.width)) <= tol).toBe(true)

            // The 20-glyph W run must END inside its last cell: rightmost W ink
            // sits in [19*cellW, red.first). Natural-advance drift amplifies
            // 20x here and pushes the ink across the boundary.
            const wInk = scanX(originX, red.first - 1, isInk)
            expect(wInk.last >= 0).toBe(true)
            expect(wInk.last >= originX + 19 * cell.width - tol).toBe(true)

            // Y sits alone at grid col 24 (right after the blue cells).
            const yInk = scanX(blue.last + 1, scanEnd, isInk)
            expect(yInk.first >= 0).toBe(true)
            expect(Math.abs(yInk.first - (originX + 24 * cell.width)) <= tol).toBe(true)
        } finally {
            magerie.terminal.killSession(id)
        }
    })

    test("mouse reporting: a click reaches the app as an SGR report (P4)", { timeout: 30000 }, async () => {
        const id = magerie.terminal.createSession(80, 12)
        expect(id).not.toBe("")
        try {
            mountTestHarness(
                <View testID="term-root" style={{ flex: 1, backgroundColor: "#000000" }}>
                    <magerie-terminal testID="term" sessionId={id} fontSize={13} style={{ flex: 1 }} />
                </View>
            )
            await settle("shell prompt", () =>
                hasPrompt(magerie.terminal.debugGetScreenText(id) ?? ""), { budgetMs: 10000 })
            magerie.setFocusByTestId("term")

            // Ask the SHELL to enable click reporting (SGR 1006 + mode 1000),
            // then click grid cell (col 10, row 0). vterm encodes the click
            // per the negotiated protocol and writes it to the PTY; the shell
            // echoes the report bytes into its input line, so the screen dump
            // must contain the 1-based SGR triplet "0;11;1".
            // The rows that show a prompt (the board-control banner, #618,
            // is none). The ack is one more of them, wherever it stands: a
            // long home folder makes the typed command fill its row, and the
            // next prompt then comes a row lower (#1537).
            const prompts = () => (magerie.terminal.debugGetScreenText(id) ?? "").split("\n")
                .filter((l) => !l.startsWith(BANNER_PREFIX) && shell.isPrompt(l)).length
            await settle("the prompt's row", () => prompts() > 0, { budgetMs: 10000 })
            const before = prompts()
            typeString(shell.mouseEnable)
            pressKey("Enter", "Enter")
            // a fresh prompt after the printf line
            await settle("mouse mode ack", () => prompts() > before, { budgetMs: 10000 })

            magerie.forceRender()
            const rect = getRect("term")
            const cell = (magerie.findElementByTestId("term") as unknown as {
                getCellSize(): { width: number; height: number } | null
            }).getCellSize()!
            const clickX = Math.round(rect.x + 6 + cell.width * 10.5)
            const clickY = Math.round(rect.y + 6 + cell.height * 0.5)
            magerie.injectClick(clickX, clickY)

            // Platform-neutral wire assertion (the Windows session's proposed
            // follow-up, now real): debugGetRecentWrites captures the bytes
            // the app actually received on the PTY, so the pin no longer
            // depends on shell echo semantics (zsh echoes unrecognised
            // escapes, PSReadLine swallows them - the old screen-dump
            // read-back only worked on macOS).
            {
                await settle("SGR click report on the wire", () => {
                    const w = magerie.terminal.debugGetRecentWrites(id) ?? ""
                    return w.includes("[<0;11;1M") && w.includes("[<0;11;1m")
                }, { budgetMs: 5000 })
                const status = magerie.terminal.getStatus(id)
                expect(status !== null && status.running).toBe(true)
            }
        } finally {
            magerie.terminal.killSession(id)
        }
    })

    test("a bare CJK echo round-trips as real U+4E2D (#561 P4)", { timeout: 30000 }, async () => {
        // The spawn is what makes this work: a pseudoconsole inherits the
        // system OEM code page, so the shell used to transcode non-ASCII on the
        // way out and this arrived as '?' - one cell wide, from the primary
        // font. No encoding incantation anywhere in this test, by design.
        const id = magerie.terminal.createSession(80, 12)
        expect(id).not.toBe("")
        try {
            mountTestHarness(
                <View testID="term-root" style={{ flex: 1, backgroundColor: "#000000" }}>
                    <magerie-terminal testID="term" sessionId={id} fontSize={13} style={{ flex: 1 }} />
                </View>
            )
            await settle("shell prompt", () =>
                hasPrompt(magerie.terminal.debugGetScreenText(id) ?? ""), { budgetMs: 10000 })
            magerie.setFocusByTestId("term")
            typeString(shell.cjkEcho)
            pressKey("Enter", "Enter")
            await settle("CJK output", () =>
                (magerie.terminal.debugGetScreenText(id) ?? "").includes("\u4e2d"), { budgetMs: 10000 })

            // Assert the CODEPOINT, not merely "some output": a degraded run
            // still prints something, it just prints '?'.
            const text = magerie.terminal.debugGetScreenText(id) ?? ""
            expect(text.includes("\u4e2d")).toBe(true)
        } finally {
            magerie.terminal.killSession(id)
        }
    })

    test("output flood stays bounded: interrupt lands promptly mid-flood (P4)", { timeout: 45000 }, async () => {
        const id = magerie.terminal.createSession(100, 20)
        expect(id).not.toBe("")
        try {
            await floodThenInterrupt(id)
        } finally {
            magerie.terminal.killSession(id)
        }
    })

    test("unknown session ids degrade gracefully", () => {
        expect(magerie.terminal.getStatus("term-nope")).toBe(null)
        expect(magerie.terminal.resizeSession("term-nope", 10, 10)).toBe(false)
        expect(magerie.terminal.debugGetScreenText("term-nope")).toBe("")
        expect(magerie.terminal.debugShellIgnoresCtrlC("term-nope")).toBe(null)
        magerie.terminal.killSession("term-nope") // must not throw
    })
})

// Windows: a launcher can hand Magerie the "ignore Ctrl+C" bit (anything that
// starts it with CREATE_NEW_PROCESS_GROUP, or that ignores Ctrl+C itself), and
// a child inherits it, so a shell spawned straight from such a Magerie never
// sees ^C and P4's interrupt never lands. The spawn clears the bit around
// CreateProcess (ConPty.cpp, "Ctrl+C disposition"). These put the app in that
// state on purpose, so the result does not depend on who launched the run.
describeIf(AVAILABLE && isWindowsPlatform(), "terminal: Ctrl+C reaches the shell whatever launched Magerie (Windows)", () => {
    test("an app that ignores Ctrl+C still spawns a shell that handles it, and P4's interrupt lands", { timeout: 45000 }, async () => {
        const prior = magerie.terminal.debugSetAppIgnoresCtrlC(true)
        expect(prior === null).toBe(false)
        let id = ""
        try {
            // Liveness gate: the app really is in the launcher-handed state.
            expect(magerie.terminal.debugAppIgnoresCtrlC()).toBe(true)
            id = magerie.terminal.createSession(100, 20)
            expect(id).not.toBe("")
            expect(magerie.terminal.debugShellIgnoresCtrlC(id)).toBe(false)
            // The spawn restores the app's own state: it is the launcher's.
            expect(magerie.terminal.debugAppIgnoresCtrlC()).toBe(true)
            await floodThenInterrupt(id)
        } finally {
            if (id) magerie.terminal.killSession(id)
            magerie.terminal.debugSetAppIgnoresCtrlC(prior === true)
        }
    })

    test("an app that handles Ctrl+C spawns a shell that handles it, and stays as it was", { timeout: 30000 }, async () => {
        const prior = magerie.terminal.debugSetAppIgnoresCtrlC(false)
        expect(prior === null).toBe(false)
        let id = ""
        try {
            expect(magerie.terminal.debugAppIgnoresCtrlC()).toBe(false)
            id = magerie.terminal.createSession(60, 12)
            expect(id).not.toBe("")
            expect(magerie.terminal.debugShellIgnoresCtrlC(id)).toBe(false)
            expect(magerie.terminal.debugAppIgnoresCtrlC()).toBe(false)
        } finally {
            if (id) magerie.terminal.killSession(id)
            magerie.terminal.debugSetAppIgnoresCtrlC(prior === true)
        }
    })
}, { platformGated: magerie.platform !== "windows" })

// Mixed-width grid pin. Runs on BOTH platforms since the Windows
// DrawMonospaceCells override landed (#561): CoreText pins clusters with
// glyph-atlas quads at forced pen X, DirectWrite rewrites per-glyph advances
// so each cluster's total advance is its grid span. Either way a wide
// fallback cluster no longer drags the rest of the row off-grid.
describeIf(AVAILABLE, "terminal grid - mixed-width cells (#561)", () => {
    test("CJK cells inside a run land on their grid columns", { timeout: 30000 }, async () => {
        const id = magerie.terminal.createSession(100, 12)
        expect(id).not.toBe("")
        try {
            mountTestHarness(
                <View testID="term-root" style={{ flex: 1, backgroundColor: "#000000" }}>
                    <magerie-terminal testID="term" sessionId={id} fontSize={13} style={{ flex: 1 }} />
                </View>
            )
            await settle("shell prompt", () =>
                hasPrompt(magerie.terminal.debugGetScreenText(id) ?? ""), { budgetMs: 10000 })
            magerie.setFocusByTestId("term")
            typeString(shell.clear)
            pressKey("Enter", "Enter")
            await settle("cleared", () => {
                const rows = (magerie.terminal.debugGetScreenText(id) ?? "").split("\n")
                return rows.length > 0 && shell.isPrompt(rows[0]) && !rows[0].includes(shell.clear)
            }, { budgetMs: 10000 })
            typeString(shell.mixedProbe)
            pressKey("Enter", "Enter")
            // LOCATE the output row rather than assuming row 1: the pwsh form
            // of this probe is long enough to wrap the command line at 100
            // columns, which pushes the output to row 2. zsh's fits on one.
            const probeRow = () => (magerie.terminal.debugGetScreenText(id) ?? "")
                .split("\n").findIndex((r) => r.startsWith("WWWWWWWW"))
            await settle("probe output", () => probeRow() > 0, { budgetMs: 10000 })
            const outRow = probeRow()

            magerie.forceRender()
            const rect = getRect("term")
            const cell = (magerie.findElementByTestId("term") as unknown as {
                getCellSize(): { width: number; height: number } | null
            }).getCellSize()!
            const originX = rect.x + 6
            const rowY = Math.round(rect.y + 6 + cell.height * (outRow + 0.5))
            const scan = (x0: number, x1: number, pred: (p: { r: number; g: number; b: number }) => boolean) => {
                let first = -1
                let last = -1
                for (let x = Math.round(x0); x <= Math.round(x1); x++) {
                    const p = magerie.readPixel(x, rowY)
                    if (p && pred(p)) { if (first < 0) first = x; last = x }
                }
                return { first, last }
            }
            const tol = cell.width * 0.45
            const red = scan(originX, originX + 34 * cell.width, (p) => p.r > 120 && p.g < 90 && p.b < 90)
            expect(red.first >= 0).toBe(true)
            expect(Math.abs(red.first - (originX + 24 * cell.width)) <= tol).toBe(true)
            // The second W block (cols 16-23) must END inside its last cell:
            // fallback-font CJK advancing at natural width instead of 2 cells
            // drags it ~10px left (the pre-fix failure).
            const ink = scan(originX + 16 * cell.width, red.first - 1, (p) => p.r + p.g + p.b > 400)
            expect(ink.last >= 0).toBe(true)
            expect(ink.last >= originX + 23 * cell.width - tol).toBe(true)
            expect(ink.last < red.first).toBe(true)
        } finally {
            magerie.terminal.killSession(id)
        }
    })
})

