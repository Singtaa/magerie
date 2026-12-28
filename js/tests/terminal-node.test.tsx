// Terminal node (#561 P2) - board-hosted PTY terminal.
// Definition/factory tests run everywhere; the live-shell tests are gated on
// engine availability (macOS until the ConPTY engine lands, P3).

import React from "react"
import {
    describe,
    describeIf,
    test,
    expect,
    expectElement,
    mountTestHarness,
    flushAll,
    elementExists,
    click,
    dragFromTo,
    pressKey,
    getElement,
    primaryModifier,
} from "./framework"
import { terminalNode } from "../src/nodes/io/terminal"
import { createGraphNode, calculateNodeMinSize, askToStartIfAdded } from "../src/node-graph"
import type { GraphNode } from "../src/graph-model"

/** A Terminal as the person's add from the menu makes it: it starts its shell
 *  as it mounts (#1384). */
function addedTerminal(opts: { x: number; y: number; id: string; label: string; width?: number; height?: number }): GraphNode {
    const node = createGraphNode({ type: "terminal", ...opts })
    askToStartIfAdded(node)
    return node
}
import { terminalCellSize } from "../src/node-graph/TerminalNode"
import { createMockContext } from "./test-helpers"
import { NodeGraphWithProviders, selectNodes } from "./node-graph-utils"
import { SettingsProvider } from "../src/settings"
import { boardControl } from "../src/board-control"
import { DocumentProvider } from "../src/context"
import type { DocumentHandle } from "../src/document"
import { hasPrompt, shell } from "./terminal-shell"
import type { Graph } from "../src/node-graph/types"
import { isWindowsPlatform } from "../src/utils"

const AVAILABLE =
    typeof magerie.terminal !== "undefined" && magerie.terminal.isAvailable()

function escapeRe(s: string): string {
    // "\\$&" escapes the matched metacharacter. The P2 commit shipped a stray
    // source fragment as the replacement (a "$&" mishap in the editing tool);
    // POSIX temp paths carry no metacharacters, so Mac never noticed, while
    // every backslash in a Windows path became garbage and the cwd pin could
    // not match (#618 P3).
    return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

function typeString(str: string) {
    for (const ch of str) pressKey(ch, ch)
}

async function waitReal(label: string, cond: () => boolean, timeoutMs: number) {
    const start = Date.now()
    while (Date.now() - start < timeoutMs) {
        if (cond()) return
        await new Promise<void>((r) => setTimeout(() => r(), 30))
    }
    throw new Error(`terminal node: timed out waiting for ${label} after ${timeoutMs}ms`)
}

describe("terminal node - definition", () => {
    test("defaults: fontSize 13, and nothing that starts a shell (#1384)", () => {
        const params = terminalNode.getDefaultParams()
        expect(params).toEqual({ fontSize: 13 })
    })

    test("zero ports - deliberately not a pipeline stage", () => {
        expect(terminalNode.ports.inputs.length).toBe(0)
        expect(terminalNode.ports.outputs.length).toBe(0)
    })

    test("userSized capability (resize handle in the body)", () => {
        expect(terminalNode.capabilities?.userSized).toBe(true)
    })

    test("execute returns no outputs", async () => {
        const result = await terminalNode.execute(terminalNode.getDefaultParams(), createMockContext())
        expect(result).toHaveLength(0)
    })

    test("calculateNodeMinSize returns the resize floor", () => {
        const size = calculateNodeMinSize("terminal")
        expect(size.width).toBeGreaterThan(0)
        expect(size.height).toBeGreaterThan(0)
    })

    test("cell metrics derive from live font metrics", () => {
        const cell = terminalCellSize(13)
        expect(cell.width).toBeGreaterThan(0)
        expect(cell.height).toBeGreaterThan(cell.width) // taller than wide, always
    })
})

describe("terminal node - idle state (no live shell)", () => {
    test("a loaded document shows Start, never spawns", () => {
        const term = createGraphNode({ type: "terminal", x: 100, y: 100, id: "t1", label: "Terminal" })
        const graph: Graph = { nodes: [term], connections: [] }
        mountTestHarness(<NodeGraphWithProviders initialGraph={graph} />)
        flushAll()

        expect(elementExists("terminal-view-t1")).toBe(false)
        if (AVAILABLE) {
            expect(elementExists("terminal-start-t1")).toBe(true)
        } else {
            expect(elementExists("terminal-unavailable-t1")).toBe(true)
        }
    })
})

describeIf(AVAILABLE, "terminal node - live shell (#561 P2)", () => {
    test("the person's add spawns a session as it mounts", { timeout: 20000 }, async () => {
        const term = addedTerminal({ x: 100, y: 100, id: "t2", label: "Terminal" })
        const graph: Graph = { nodes: [term], connections: [] }
        mountTestHarness(<NodeGraphWithProviders initialGraph={graph} />)
        flushAll()

        // The terminal view only mounts when createSession returned a real
        // id (the running flag gates on it), so its existence IS the spawn
        // assertion.
        await waitReal("auto-started terminal view", () => elementExists("terminal-view-t2"), 5000)
        expect(elementExists("terminal-start-t2")).toBe(false)
    })

    test("selection owns the keyboard: sole-select focuses, deselect blurs", { timeout: 20000 }, async () => {
        const term = createGraphNode({ type: "terminal", x: 100, y: 100, id: "t3", label: "Terminal" })
        const graph: Graph = { nodes: [term], connections: [] }
        mountTestHarness(<NodeGraphWithProviders initialGraph={graph} />)
        flushAll()

        expect(elementExists("terminal-start-t3")).toBe(true)
        click("terminal-start-t3")
        flushAll()
        await waitReal("started terminal view", () => elementExists("terminal-view-t3"), 5000)

        // One click on the (unselected) node: selects it, and sole selection
        // pulls keyboard focus into the shell (deferred a tick) - selected
        // means typable, no second click needed. The click must not move it.
        const before = magerie.findElementByTestId("node-t3")?.getScreenRect()
        click("node-t3")
        flushAll()
        await waitReal("shell focused on sole select", () =>
            magerie.getFocusedTestId() === "terminal-view-t3", 3000)
        const after = magerie.findElementByTestId("node-t3")?.getScreenRect()
        expect(after?.x).toBe(before?.x)
        expect(after?.y).toBe(before?.y)

        // Deselect (click empty board): focus leaves the shell so board
        // shortcuts un-suppress.
        magerie.injectClick(30, 30)
        flushAll()
        await waitReal("shell blurred on deselect", () =>
            magerie.getFocusedTestId() !== "terminal-view-t3", 3000)
    })

    test("multi-select must NOT steal the keyboard", { timeout: 20000 }, async () => {
        const term = createGraphNode({ type: "terminal", x: 100, y: 100, id: "t5", label: "Terminal" })
        const other = createGraphNode({ type: "markdown", x: 720, y: 100, id: "m5", label: "Markdown" })
        const graph: Graph = { nodes: [term, other], connections: [] }
        // The terminal node is 560 wide at x=100, so m5 at x=720 falls outside
        // the default 800px test window and its click never lands. The
        // selection then silently stays SOLE - which is the one state where
        // grabbing the keyboard is correct - and the assertion below passes
        // for the wrong reason. Widen the window so the group really forms.
        magerie.setWindowSize(1200, 700)
        mountTestHarness(<NodeGraphWithProviders initialGraph={graph} />)
        flushAll()
        click("terminal-start-t5")
        flushAll()
        await waitReal("started terminal view", () => elementExists("terminal-view-t5"), 5000)

        expect(selectNodes(["t5", "m5"])).toBe(true)
        flushAll()
        // Liveness gate: the group MUST actually exist. Without this, a click
        // that misses simply leaves t5 sole-selected and the focus assertion
        // below passes while testing nothing.
        const selected = JSON.parse(
            (getElement("debug-selected-nodes") as unknown as
                { getText(): string | null } | undefined)?.getText() ?? "[]",
        ) as string[]
        expect(selected.length).toBe(2)
        expect(selected.includes("t5") && selected.includes("m5")).toBe(true)
        // Give the (would-be) deferred focus grab a chance to fire wrongly.
        await new Promise<void>((r) => setTimeout(() => r(), 80))
        // A group selection containing a terminal keeps board keys (Delete,
        // shortcuts) - the shell must not have grabbed focus.
        expect(magerie.getFocusedTestId()).not.toBe("terminal-view-t5")
    })

    test("Cmd+= / Cmd+- adjust font size and re-derive the PTY grid", { timeout: 20000 }, async () => {
        const term = addedTerminal({ x: 100, y: 100, id: "t7", label: "Terminal" })
        const graph: Graph = { nodes: [term], connections: [] }
        mountTestHarness(<NodeGraphWithProviders initialGraph={graph} />)
        flushAll()
        await waitReal("auto-started terminal view", () => elementExists("terminal-view-t7"), 5000)
        const sessionId = (getElement("terminal-debug-session-t7") as unknown as
            { getText(): string | null } | undefined)?.getText() ?? ""
        expect(sessionId).not.toBe("")

        // Sole-select -> shell takes the keyboard (deferred a tick).
        click("node-t7")
        flushAll()
        await waitReal("shell focused", () => magerie.getFocusedTestId() === "terminal-view-t7", 3000)

        const before = magerie.terminal.getStatus(sessionId)!
        const colsBefore = before.cols
        const rowsBefore = before.rows
        // Bigger glyphs in the same node box = a smaller grid. WHICH axis
        // shrinks is platform-dependent: CoreText advances are fractional, so
        // one font-size step always moves the column count; DirectWrite
        // quantises the Consolas advance to whole pixels, so 13px and 14px
        // both measure 8px wide and only the row count moves (16px -> 17px).
        // Asserting cols on Windows would be asserting a CoreText artifact.
        pressKey("=", "Equal", primaryModifier())
        flushAll()
        await waitReal("grid re-derived smaller", () => {
            const st = magerie.terminal.getStatus(sessionId)
            if (st === null) return false
            return isWindowsPlatform() ? st.rows < rowsBefore : st.cols < colsBefore
        }, 3000)
        // And back down restores the original grid.
        pressKey("-", "Minus", primaryModifier())
        flushAll()
        await waitReal("grid restored", () => {
            const st = magerie.terminal.getStatus(sessionId)
            return st !== null && st.cols === colsBefore && st.rows === rowsBefore
        }, 3000)
    })

    test("auto-start holds the spawn until the board-control provider answers (#618)", { timeout: 20000 }, async () => {
        // Simulate the app provider (MCPServerBridge): mounted, server down.
        boardControl.setProviderMounted(true)
        boardControl.publishEndpoint(0)
        const phase = () => (getElement("terminal-debug-phase-t8") as unknown as
            { getText(): string | null } | undefined)?.getText() ?? ""
        try {
            const term = addedTerminal({ x: 100, y: 100, id: "t8", label: "Terminal" })
            const graph: Graph = { nodes: [term], connections: [] }
            mountTestHarness(<NodeGraphWithProviders initialGraph={graph} />)
            flushAll()

            // Liveness: the node asked for board control (demand 1, window
            // open) and is visibly waiting - no shell yet.
            expect(boardControl.getState().demand).toBe(1)
            expect(boardControl.getState().resolved).toBe(false)
            expect(phase()).toBe("starting")
            expect(elementExists("terminal-start-t8")).toBe(true)
            await new Promise<void>((r) => setTimeout(() => r(), 250))
            expect(elementExists("terminal-view-t8")).toBe(false)

            // The provider reports its outcome (here: failed to bind). The
            // shell must still spawn - board control is a bonus, not a gate
            // on having a terminal at all.
            boardControl.publishEndpoint(0)
            await waitReal("terminal view after resolution", () => elementExists("terminal-view-t8"), 5000)
            expect(phase()).toBe("running")
            expect(boardControl.getState().demand).toBe(1)

            // Unmounting the node releases its demand.
            mountTestHarness(<NodeGraphWithProviders initialGraph={{ nodes: [], connections: [] }} />)
            flushAll()
            expect(boardControl.getState().demand).toBe(0)
        } finally {
            boardControl.setProviderMounted(false)
            boardControl.publishEndpoint(0)
        }
    })

    test("no robot toggle in the title pill (#618: board control is automatic)", { timeout: 15000 }, async () => {
        const term = addedTerminal({ x: 100, y: 100, id: "t9", label: "Terminal" })
        const graph: Graph = { nodes: [term], connections: [] }
        mountTestHarness(
            <SettingsProvider>
                <NodeGraphWithProviders initialGraph={graph} />
            </SettingsProvider>
        )
        flushAll()
        await waitReal("auto-started terminal view", () => elementExists("terminal-view-t9"), 5000)
        expect(elementExists("terminal-mcp-toggle-t9")).toBe(false)
    })

    test("shell starts in the saved document's folder; drafts start at home (#618 P2)", { timeout: 30000 }, async () => {
        const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-terminal-cwd-test")
        magerie.fs.mkdir(dir, true)
        // A document on a share is open on a working copy elsewhere: the
        // shell starts beside the document, not beside its working copy.
        const handle = {
            filePath: magerie.fs.join(magerie.fs.tempDir, "magerie-terminal-cwd-working", "board.mage"),
            documentPath: magerie.fs.join(dir, "board.mage"),
            readAsset: () => null,
        } as unknown as DocumentHandle
        // Wide node: a tempDir path is long and a wrapped pwd line would
        // split the token the assertion looks for.
        const term = addedTerminal({ x: 20, y: 20, id: "t11", label: "Terminal", width: 1400, height: 300 })
        const graph: Graph = { nodes: [term], connections: [] }
        mountTestHarness(
            <DocumentProvider handle={handle}>
                <NodeGraphWithProviders initialGraph={graph} />
            </DocumentProvider>
        )
        flushAll()
        await waitReal("auto-started terminal view", () => elementExists("terminal-view-t11"), 5000)
        const sessionId = (getElement("terminal-debug-session-t11") as unknown as
            { getText(): string | null }).getText() ?? ""
        await waitReal("shell prompt", () => hasPrompt(magerie.terminal.debugGetScreenText(sessionId) ?? ""), 10000)
        selectNodes(["t11"])
        flushAll()
        await waitReal("shell focused", () => magerie.getFocusedTestId() === "terminal-view-t11", 3000)
        // The echoed command never contains the directory; only pwd's
        // output does. Resolve symlinks (tempDir is /var -> /private/var).
        typeString(shell.pwd)
        pressKey("Enter", "Enter")
        const resolved = magerie.fs.resolve(dir)
        await waitReal("pwd = document folder", () => {
            const txt = magerie.terminal.debugGetScreenText(sessionId) ?? ""
            return new RegExp(`(^|\\n)(${escapeRe(resolved)}|${escapeRe(dir)})( |$)`, "m").test(txt)
        }, 10000)
    })

    test("drag stress: repeated moves stay live, ledger stays clean", { timeout: 30000 }, async () => {
        const term = addedTerminal({ x: 220, y: 160, id: "t6", label: "Terminal" })
        const graph: Graph = { nodes: [term], connections: [] }
        mountTestHarness(<NodeGraphWithProviders initialGraph={graph} />)
        flushAll()
        await waitReal("auto-started terminal view", () => elementExists("terminal-view-t6"), 5000)
        await new Promise<void>((r) => setTimeout(() => r(), 50))

        // Drag the node around repeatedly (owner-reported hang was "just
        // dragging it around a bit"). Each drag starts on the shell area:
        // unselected -> moves the node; subsequent drags happen selected ->
        // start on the pill instead so they keep moving the node.
        for (let i = 0; i < 4; i++) {
            const pill = magerie.findElementByTestId(`node-title-pill-t6`)?.getScreenRect()
            expect(pill !== undefined).toBe(true)
            const sx = Math.round(pill!.x + pill!.width / 2)
            const sy = Math.round(pill!.y + pill!.height / 2)
            dragFromTo(sx, sy, sx + (i % 2 === 0 ? 60 : -60), sy + (i % 2 === 0 ? 40 : -40))
            flushAll()
        }

        // Liveness after the gesture storm: the session still answers and the
        // shell still round-trips a command through native keys.
        const sessionId = (getElement("terminal-debug-session-t6") as unknown as
            { getText(): string | null } | undefined)?.getText() ?? ""
        expect(sessionId).not.toBe("")
        magerie.setFocusByTestId("terminal-view-t6")
        typeString(shell.echoStress)
        pressKey("Enter", "Enter")
        await waitReal("post-drag echo output", () => {
            const t = magerie.terminal.debugGetScreenText(sessionId) ?? ""
            return shell.stressPattern.test(t)
        }, 10000)
    })

    test("unselected shell is transparent: drag moves the node, wheel passes through", { timeout: 20000 }, async () => {
        const term = addedTerminal({ x: 200, y: 150, id: "t4", label: "Terminal" })
        const graph: Graph = { nodes: [term], connections: [] }
        mountTestHarness(<NodeGraphWithProviders initialGraph={graph} />)
        flushAll()
        await waitReal("auto-started terminal view", () => elementExists("terminal-view-t4"), 5000)

        // Wheel over the (unselected) shell: the terminal must not consume it
        // into scrollback - the board handles it (pan). Session offset stays 0.
        const rect0 = magerie.findElementByTestId("terminal-view-t4")!.getScreenRect()
        magerie.injectScroll(
            Math.round(rect0.x + rect0.width / 2),
            Math.round(rect0.y + rect0.height / 2),
            0, 60
        )
        flushAll()
        // (No direct session-id access here; scroll-offset behavior per
        // selection is pinned via the element in the engine suite. The
        // load-bearing assertion is the drag below: transparent hit-testing.)

        // Drag starting ON the shell area moves the NODE (like Text node).
        const before = magerie.findElementByTestId("node-t4")!.getScreenRect()
        const startX = Math.round(before.x + before.width / 2)
        const startY = Math.round(before.y + before.height / 2)
        dragFromTo(startX, startY, startX + 80, startY + 50)
        flushAll()
        const after = magerie.findElementByTestId("node-t4")!.getScreenRect()
        expect(Math.abs(after.x - before.x) > 30).toBe(true)
        expect(Math.abs(after.y - before.y) > 20).toBe(true)
    })
})
