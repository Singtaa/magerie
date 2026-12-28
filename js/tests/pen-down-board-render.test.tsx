// A pen-down renders no NodeGraph (#784 option 2, docs/pen-down-render-design.md).
//
// A pen-down rendered the whole board three times inside the down dispatch:
// setBrushStroking (the cursor's crosshair), QuickShape's phase setState (no
// reader in the app) and the begin-time paintOverlayVersion bump (a brush
// node's preview, an image node under playback with a layer filter), and a
// fourth time on the first move (flushPaintDisplay's bump for the session the
// first dab began). On the Windows Balanced plan the first 20-30 ms after a
// down run at the CPU's floor clock, so those renders took up to 6x longer
// (#784, 8535). Each now reaches only its own consumer: the cursor and the
// debug probe subscribe to the stroke-active channel, QuickShape's phase lives
// in refs, and a session's begin signals only its own slot.
//
// Every case below asserts both halves: zero NodeGraph renders across the
// down, AND the first dab on screen at the down (the node switched to its
// live composite), so "no render" can never pass by painting nothing.
//
// js/tests/pen-down-render-isolation.test.tsx pins the generic "one native
// event, at most one commit" (batching); this file pins the board-specific
// claim.

import React, { useState } from "react"
import { View, Pressable } from "magerie-react"
import { describe, test, expect, advanceFrames, flushAll, pointerSequence } from "./framework"
import { mountTestHarness, getRect, getText } from "./framework/utils"
import { NodeGraph, createGraphNode, getNodeGraphRenderCount } from "../src/node-graph"
import type { Graph, ToolMode } from "../src/node-graph/types"
import type { BrushSettings } from "../src/brush"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { SettingsProvider } from "../src/settings"
import { ContextMenuProvider } from "../src/components"
import { TooltipProvider } from "../src/tooltip"
import { getPaintSession } from "../src/canvas"

const emptyRegistry = new CommandRegistry<{}>()

const BRUSH: BrushSettings = {
    size: 12,
    color: { r: 0.9, g: 0.1, b: 0.1 },
    opacity: 1.0,
    spacing: 0.05,
    blendMode: "normal",
}

function graphOf(...nodes: Graph["nodes"]): Graph {
    return { nodes, connections: [] }
}

function Harness({ graph, isPlaying = false }: { graph: Graph; isPlaying?: boolean }) {
    const [toolMode, setToolMode] = useState<ToolMode>("brush")
    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider>
                <SettingsProvider>
                    <ContextMenuProvider>
                        <TooltipProvider>
                            <View style={{ width: 1200, height: 780 }}>
                                <NodeGraph initialGraph={graph} toolMode={toolMode} brushSettings={BRUSH} isPlaying={isPlaying} />
                                <Pressable testID="pd-set-brush" onPress={() => setToolMode("brush")}>
                                    <View style={{ width: 1, height: 1 }} />
                                </Pressable>
                                <Pressable testID="pd-set-select" onPress={() => setToolMode("select")}>
                                    <View style={{ width: 1, height: 1 }} />
                                </Pressable>
                            </View>
                        </TooltipProvider>
                    </ContextMenuProvider>
                </SettingsProvider>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

const renderCount = () => getNodeGraphRenderCount()

/** Sum of r, g, b at EVERY pixel of a 25x25 px neighbourhood of (x, y), after
 *  a synchronous frame. A neighbourhood, not one pixel: the dabs jitter. Every
 *  pixel, not a grid: a mouse stroke's first dab is its synthetic start-taper
 *  tip, a dot of 1-2 screen px on a brush node's preview, which a step-2 grid
 *  missed about one time in three (the "missing dab" of #786, closed as this
 *  probe's artifact: the composite held the dab every time). */
function lumAround(x: number, y: number): number[] {
    magerie.forceRender()
    const out: number[] = []
    for (let dy = -12; dy <= 12; dy++) {
        for (let dx = -12; dx <= 12; dx++) {
            const p = magerie.readPixel(Math.round(x + dx), Math.round(y + dy))
            if (!p) throw new Error(`readPixel(${x + dx}, ${y + dy}) returned null`)
            out.push(p.r + p.g + p.b)
        }
    }
    return out
}

function stroke(x: number, y: number): void {
    pointerSequence([
        { type: "move", x, y },
        { type: "down", x, y },
    ], { flush: "none" })
    for (let i = 1; i <= 6; i++) magerie.injectPointerEvent("move", x + i * 2, y)
    pointerSequence([{ type: "up", x: x + 12, y }], { flush: "none" })
    advanceFrames(3)
}

function toggleBrushMode(): void {
    magerie.injectClickOnElement("pd-set-select")
    flushAll()
    advanceFrames(3)
    magerie.injectClickOnElement("pd-set-brush")
    flushAll()
    advanceFrames(5)
}

/** Why a dab is missing from the screen: does the node's composite hold it
 *  (a display miss) or not (nothing was stamped)? */
function compositeDetail(nodeId: string): string {
    const session = getPaintSession(nodeId)
    if (!session) return `no paint session for ${nodeId}`
    const tex = session.compositeTextureId
    const rb = tex ? magerie.gpu?.readbackTexture(tex) : undefined
    // Ink = alpha > 64. A brush node paints in its own colour (black by
    // default) on a transparent preview canvas that beginStroke clears.
    let ink = 0
    if (rb) for (let i = 3; i < rb.data.length; i += 4) if (rb.data[i] > 64) ink++
    return `session active ${session.isActive}, composite ${tex || "none"}, ${rb ? `${ink} ink px of ${rb.width}x${rb.height}` : "no readback"}`
}

/** A pen-down at (x, y): returns the board renders it cost, and whether the
 *  first dab is on screen right after it. Lifts and settles afterwards. */
function penDownAt(x: number, y: number, nodeId: string): { boardRenders: number; dabVisible: boolean; detail: string } {
    const blank = lumAround(x, y)
    pointerSequence([{ type: "move", x, y }], { flush: "none" })
    advanceFrames(1)
    const before = renderCount()
    pointerSequence([{ type: "down", x, y }], { flush: "none" })
    const boardRenders = renderCount() - before
    const atDown = lumAround(x, y)
    const change = Math.max(...atDown.map((v, i) => Math.abs(v - blank[i])))
    const dabVisible = change > 30
    const why = dabVisible ? "" : `; ${compositeDetail(nodeId)}`
    // Liveness: the stroke really started in this event.
    expect(getText("debug-brush-stroking")).toBe("true")
    pointerSequence([{ type: "up", x, y }], { flush: "none" })
    advanceFrames(2)
    expect(getText("debug-brush-stroking")).toBe("false")
    return { boardRenders, dabVisible, detail: `largest change ${change} in the 25x25 px around the down, board renders ${boardRenders}${why}` }
}

interface SweepCase {
    name: string
    graph: () => Graph
    isPlaying?: boolean
    /** The canvas element whose rect locates the strokes. */
    canvasTestId: string
    /** The painted node. */
    nodeId: string
    /** Runs before the measured down (an earlier stroke, a mode exit). */
    setup?: (at: (fx: number) => { x: number; y: number }) => void
}

const image = () => createGraphNode({ type: "image", id: "img1", x: 100, y: 100, width: 240, height: 240 })
const brush = () => createGraphNode({ type: "brush", id: "br1", x: 200, y: 160 })
const flipbook = () => createGraphNode({ type: "flipbook", id: "fb1", x: 300, y: 150 })

/** An image node whose visible layer runs a layer filter. During playback
 *  its slot shows the pipeline output until the paint session is active, so
 *  the down has to switch it to the composite (GraphNodeSlot's isPlaying
 *  branch). The filter node need not exist for that branch. */
function imageWithLayerFilter() {
    const node = image()
    const layers = ((node.params as Record<string, unknown>).layers as Array<Record<string, unknown>>)
        .map((l, i) => (i === 0 ? { ...l, visible: true, filterNodeId: "pd-missing-filter" } : l))
    return { ...node, params: { ...node.params, layers } }
}

const SWEEP: SweepCase[] = [
    { name: "image node, first stroke (its session is made by the first dab)", graph: () => graphOf(image()), canvasTestId: "node-img1", nodeId: "img1" },
    {
        name: "image node, a later stroke",
        graph: () => graphOf(image()), canvasTestId: "node-img1", nodeId: "img1",
        setup: (at) => { const p = at(0.2); stroke(p.x, p.y) },
    },
    { name: "image node with a layer filter, during playback", graph: () => graphOf(imageWithLayerFilter()), isPlaying: true, canvasTestId: "node-img1", nodeId: "img1" },
    { name: "brush node, first stroke", graph: () => graphOf(brush()), canvasTestId: "playback-image-br1", nodeId: "br1" },
    {
        // Stroke 2+: the single-layer preview keeps its composite id across
        // begin / commit, so only the session's begin can move the slot.
        name: "brush node, a later stroke in the same paint mode",
        graph: () => graphOf(brush()), canvasTestId: "playback-image-br1", nodeId: "br1",
        setup: (at) => { const p = at(0.2); stroke(p.x, p.y) },
    },
    {
        name: "brush node, a stroke after leaving paint mode (auto-preview showing)",
        graph: () => graphOf(brush()), canvasTestId: "playback-image-br1", nodeId: "br1",
        setup: (at) => { const p = at(0.2); stroke(p.x, p.y); toggleBrushMode() },
    },
    { name: "flipbook node, first stroke", graph: () => graphOf(flipbook()), canvasTestId: "node-fb1", nodeId: "fb1" },
]

describe("pen-down renders no NodeGraph (#784 option 2)", () => {
    for (const c of SWEEP) {
        test(`${c.name}: the first dab shows at the down, the board does not re-render`, () => {
            mountTestHarness(<Harness graph={c.graph()} isPlaying={c.isPlaying} />)
            advanceFrames(3)
            const at = (fx: number) => {
                const r = getRect(c.canvasTestId)
                return { x: r.x + r.width * fx, y: r.y + r.height * 0.62 }
            }
            c.setup?.(at)
            const p = at(0.8)
            const { boardRenders, dabVisible, detail } = penDownAt(p.x, p.y, c.nodeId)
            if (!dabVisible) throw new Error(`the first dab is not on screen at the down (${detail})`)
            expect(boardRenders).toBe(0)
        })
    }

    test("the first move after the down renders no board either", () => {
        mountTestHarness(<Harness graph={graphOf(image())} />)
        advanceFrames(3)
        const r = getRect("node-img1")
        const x = r.x + r.width / 2
        const y = r.y + r.height / 2
        pointerSequence([{ type: "move", x, y }], { flush: "none" })
        advanceFrames(1)
        const before = renderCount()
        pointerSequence([
            { type: "down", x, y },
            { type: "move", x: x + 6, y },
            { type: "move", x: x + 12, y },
        ], { flush: "none" })
        // Liveness, then the claim: flushPaintDisplay's begin signal reached
        // only the painted slot.
        expect(getText("debug-brush-stroking")).toBe("true")
        expect(renderCount() - before).toBe(0)
        pointerSequence([{ type: "up", x: x + 12, y }], { flush: "none" })
        advanceFrames(2)
    })
})
