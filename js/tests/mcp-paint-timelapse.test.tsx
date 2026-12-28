// A wired Timelapse node follows its source's strokes at once (#845 Win MCP
// hint): one wired before agent strokes read "No paint history yet" until a
// Render. The stroke-end paint signal (#784) re-rendered the slot, but the
// slot's render stopped at the memoized node, so the node never re-read the
// session. The node subscribes itself now. Agent (MCP) and pointer strokes
// both end through usePainting's endStroke. Real board, the node's own lines
// read back, no input after the stroke.

import React, { useRef } from "react"
import { describe, test, expect, beforeEach, mountTestHarness, flushAll, advanceFrames, getText, getRect, settle, pointerSequence, skip, missing } from "./framework"
import { View } from "../src/magerie-react"
import { NodeGraph, createGraphNode } from "../src/node-graph"
import type { Graph, GraphCommandBridge, ToolMode } from "../src/node-graph"
import type { BrushSettings } from "../src/brush"
import { ActionLog } from "../src/actions"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { SettingsProvider, saveSettings, getDefaultSettings } from "../src/settings"
import { ContextMenuProvider } from "../src/components"
import { TooltipProvider } from "../src/tooltip"
import { clearPendingTimelapses, getPaintSession } from "../src/canvas"
import { executePaintRequest } from "../src/mcp/paint"
import type { PaintRequest, PaintResult } from "../src/mcp/types"

const emptyRegistry = new CommandRegistry<{}>()
let bridge: GraphCommandBridge | null = null
let graph: Graph | null = null

const BRUSH: BrushSettings = { size: 12, color: { r: 0.9, g: 0.1, b: 0.1 }, opacity: 1, spacing: 0.05, blendMode: "normal" }

function Board({ toolMode }: { toolMode?: ToolMode }) {
    const initial = useRef<Graph>((() => {
        const img = createGraphNode({ type: "image", id: "img1", x: 60, y: 40 })
        const tl = createGraphNode({ type: "videoTimelapse", id: "tl1", x: 460, y: 40 })
        const from = img.outputs.find(p => p.id.includes("out-image"))!
        const to = tl.inputs.find(p => p.id.includes("in-image"))!
        return {
            nodes: [img, tl],
            connections: [{ id: "c1", fromNodeId: "img1", fromPortId: from.id, toNodeId: "tl1", toPortId: to.id }],
        }
    })()).current
    graph = initial
    const actionLog = useRef(new ActionLog()).current
    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider>
                <SettingsProvider>
                    <ContextMenuProvider>
                        <TooltipProvider>
                            <View style={{ width: 1200, height: 900 }}>
                                <NodeGraph initialGraph={initial} actionLog={actionLog} toolMode={toolMode} brushSettings={BRUSH}
                                    onBridgeReady={b => { if (b) bridge = b }} />
                            </View>
                        </TooltipProvider>
                    </ContextMenuProvider>
                </SettingsProvider>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

function mount(toolMode?: ToolMode): void {
    bridge = null
    mountTestHarness(<Board toolMode={toolMode} />)
    advanceFrames(3)
    flushAll()
}

/** What the session holds, for a timed-out wait. */
function sessionState(): string {
    const s = getPaintSession("img1")
    return s
        ? `history ${s.historySize()}, recording ${s.isTimelapseRecording()}, queued frames ${s.timelapseQueuedFrameCount()}; line "${getText("timelapse-frames-tl1")}"`
        : "no paint session"
}

/** The node leaves "No paint history yet" with no further input. */
async function nodeShowsHistory(): Promise<void> {
    await settle("frames line leaves 'No paint history yet'",
        () => { flushAll(); return getText("timelapse-frames-tl1") !== "No paint history yet" },
        { budgetMs: 2000, diagnose: sessionState })
    expect(getText("timelapse-frames-tl1")).toContain("frames @")
}

function mcpPaint(b: GraphCommandBridge, fy: number): PaintResult {
    const t = b.getPaintTarget("img1")!
    const line = { points: Array.from({ length: 20 }, (_, i) => ({ x: t.texW * (0.1 + 0.8 * i / 19), y: t.texH * fy })) }
    const req = { nodeId: "img1", color: "#ff0000", size: 12, thumbnailSize: 0, strokes: [line] } as PaintRequest
    const out = executePaintRequest(graph!, b, req)
    if (out instanceof Promise) throw new Error("expected an instant call")
    return out
}

describe("a wired Timelapse node follows its source's strokes (#845)", () => {
    beforeEach(() => {
        saveSettings(getDefaultSettings())
        clearPendingTimelapses()
    })

    test("MCP paint: the frames and coverage lines move after each call, no Render", async () => {
        if (!magerie.gpu || !magerie.canvas) return skip(missing("gpu", "canvas"))
        mount()
        const b = bridge as GraphCommandBridge | null
        if (!b) throw new Error("board bridge not ready")
        expect(getText("timelapse-frames-tl1")).toBe("No paint history yet")

        const r1 = mcpPaint(b, 0.3)
        expect(`paint: ${r1.ok ? "ok" : r1.error}`).toBe("paint: ok")
        await nodeShowsHistory()
        const coverage1 = getText("timelapse-coverage-tl1")

        const r2 = mcpPaint(b, 0.7)
        expect(`paint: ${r2.ok ? "ok" : r2.error}`).toBe("paint: ok")
        await settle("coverage line moves", () => { flushAll(); return getText("timelapse-coverage-tl1") !== coverage1 }, { budgetMs: 2000, diagnose: sessionState })
    })

    test("a pointer stroke: the frames line moves after the lift, no Render", async () => {
        if (!magerie.gpu || !magerie.canvas) return skip(missing("gpu", "canvas"))
        mount("brush")
        expect(getText("timelapse-frames-tl1")).toBe("No paint history yet")
        const r = getRect("node-img1")
        const x = r.x + r.width * 0.3, y = r.y + r.height * 0.5
        pointerSequence([{ type: "move", x, y }], { flush: "none" })
        advanceFrames(1)
        pointerSequence([
            { type: "down", x, y },
            ...Array.from({ length: 6 }, (_, i) => ({ type: "move" as const, x: x + (i + 1) * 6, y })),
        ], { flush: "none" })
        pointerSequence([{ type: "up", x: x + 36, y }], { flush: "none" })
        // Liveness: the stroke landed in the session.
        expect((getPaintSession("img1")?.historySize() ?? 0) > 0).toBe(true)
        await nodeShowsHistory()
    })
})
