// The OS key path on Windows (docs/testing-api.md): Terminal chords through
// the real WndProc and TranslateMessage, past what injectKey can reach.
//
// AltGr: never TranslateMessage's own AltGr translation. That needs a
// non-US layout on the UI thread, and switching layouts can leak into the
// person's language bar or typing. Instead: Ctrl+Alt+= on
// the US layout (no character) stays out of Ctrl+='s font exception, and
// the WM_CHAR a German AltGr makes reaches the shell literally.

import React from "react"
import { describeIf, test, expect, mountTestHarness, flushAll, elementExists, click, getElement, settle, wallSleep } from "./framework"
import { createGraphNode, askToStartIfAdded } from "../src/node-graph"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { hasPrompt } from "./terminal-shell"
import type { Graph } from "../src/node-graph/types"

const WINDOWS = magerie.platform === "windows"
const { Ctrl: CTRL, Shift: SHIFT, Alt: ALT } = magerie.Modifier
// mustRun on Windows only: a normal full must pass a mustRun test, and only a
// Windows full can run these (docs/testing-api.md).
const MUST_RUN = { timeout: 20000, ...(WINDOWS ? { mustRun: "the OS key path's Windows proof" } : {}) }

const WM_CHAR = 0x0102
const WM_MAGERIE_TEST_INPUT = 0x8000 + 0x767
const TEST_INPUT_RESET = 0
const TEST_KEY_STATE = 5
const VK_CONTROL = 0x11
const VK_MENU = 0x12
const SC_EQUAL = 0x0D

function osKey(code: string, modifiers = 0): void {
    expect(magerie._sendOSKeyForTests(code, modifiers), `_sendOSKeyForTests(${code}, ${modifiers})`).toBe(true)
}

function sendNative(msg: number, wParam: number, lParam: number): void {
    expect(magerie._sendNativeMessageForTests(msg, wParam, lParam)).toBe(true)
}

/** A focused live Terminal node at its prompt; its session id. */
async function focusedTerminal(id: string): Promise<string> {
    const term = createGraphNode({ type: "terminal", x: 100, y: 100, id, label: "Terminal" })
    // As the person's add from the menu: it starts its shell as it mounts (#1384).
    askToStartIfAdded(term)
    const graph: Graph = { nodes: [term], connections: [] }
    mountTestHarness(<NodeGraphWithProviders initialGraph={graph} />)
    flushAll()
    await settle("terminal view", () => elementExists(`terminal-view-${id}`), { budgetMs: 5000 })
    const sessionId = (getElement(`terminal-debug-session-${id}`) as unknown as
        { getText(): string | null } | undefined)?.getText() ?? ""
    expect(sessionId).not.toBe("")
    await settle("shell prompt", () => hasPrompt(magerie.terminal.debugGetScreenText(sessionId) ?? ""), { budgetMs: 10000 })
    click(`node-${id}`)
    flushAll()
    await settle("shell focused", () => magerie.getFocusedTestId() === `terminal-view-${id}`, { budgetMs: 3000 })
    return sessionId
}

function rows(sessionId: string): number {
    return magerie.terminal.getStatus(sessionId)?.rows ?? -1
}

describeIf(WINDOWS, "OS key path: Terminal chords on Windows", () => {
    // DirectWrite quantises Consolas advances, so a font step moves rows, not cols
    // (terminal-node.test.tsx).
    test("Ctrl+= and Ctrl+- change a focused Terminal's font size", MUST_RUN, async () => {
        const sessionId = await focusedTerminal("ok1")
        const before = rows(sessionId)
        osKey("Equal", CTRL)
        await settle("grid smaller", () => rows(sessionId) < before, { budgetMs: 3000 })
        osKey("Minus", CTRL)
        await settle("grid restored", () => rows(sessionId) === before, { budgetMs: 3000 })
    })

    test("Ctrl+Shift+V pastes into the shell", MUST_RUN, async () => {
        expect(magerie.clipboardIsProcessLocal?.(), "clipboard is process-local").toBe(true)
        const sessionId = await focusedTerminal("ok2")
        magerie.copyToClipboard("oskeypaste42")
        osKey("KeyV", CTRL | SHIFT)
        await settle("pasted text echoed", () => (magerie.terminal.debugGetScreenText(sessionId) ?? "").includes("oskeypaste42"), { budgetMs: 5000 })
    })

    test("AltGr stays literal: Ctrl+Alt+= keeps the font, AltGr's WM_CHAR types", MUST_RUN, async () => {
        const sessionId = await focusedTerminal("ok3")
        const before = rows(sessionId)
        osKey("Equal", CTRL | ALT)
        await wallSleep(300)
        expect(rows(sessionId), "Ctrl+Alt+= left the font alone").toBe(before)
        // German AltGr on the + key: TranslateMessage's WM_CHAR "~", Ctrl and Alt held.
        sendNative(WM_MAGERIE_TEST_INPUT, TEST_KEY_STATE, VK_CONTROL | 0x100)
        sendNative(WM_MAGERIE_TEST_INPUT, TEST_KEY_STATE, VK_MENU | 0x100)
        sendNative(WM_CHAR, "~".charCodeAt(0), 1 | (SC_EQUAL << 16))
        sendNative(WM_MAGERIE_TEST_INPUT, TEST_INPUT_RESET, 0)
        await settle("~ echoed", () => /~\s*$/m.test(magerie.terminal.debugGetScreenText(sessionId) ?? ""), { budgetMs: 5000 })
        // Liveness: the same path with Ctrl alone does change it.
        osKey("Equal", CTRL)
        await settle("grid smaller", () => rows(sessionId) < before, { budgetMs: 3000 })
    })
}, { platformGated: !WINDOWS })
