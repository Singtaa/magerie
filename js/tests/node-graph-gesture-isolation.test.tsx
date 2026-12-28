// Gesture isolation (#267 / AGR P1.5).
//
// Resize and rotate route their per-move wire updates through
// DragConnectionsLayer (the node-move pattern), so a gesture's pointer
// frames must NOT re-run the NodeGraph render body — that was the #267
// regression: setDragRenderTick per move with the element caches force-
// cleared rebuilt every node, port, and wire per frame in QuickJS.
//
// The render count (getNodeGraphRenderCount) pins the isolation; the
// rect + wire-midpoint assertions pin that the gesture still visually
// works (native element resized, wire endpoints tracked it live).

import React from "react"
import { describe, test, expect, mountTestHarness, getRect, elementExists, flushAll, flushAndRender, getText, pointerSequence } from "./framework"
import { NodeGraph, createGraphNode, getNodeGraphRenderCount } from "../src/node-graph"
import { selectNode, getConnectionMidpoint, getPortCenter, DRAG_THRESHOLD } from "./node-graph-utils"
import { TIMELINE_CHROME } from "../src/node-graph/videoNodeShared"
import type { Graph } from "../src/graph-model"
import "../src/nodes"

// #419 V2x: a baked Video Render + a 2-track Timeline for the wire-drag drop preview.
function buildVideoDropGraph(): { graph: Graph; renderOutPort: string } {
    const render = createGraphNode({ type: "videoRender", x: 100, y: 120, id: "vx-render" })
    render.params = { ...(render.params ?? {}), durationSec: 2, fps: 24, assetRef: "assets/vr", sourceGuid: "gX", width: 64, height: 36, bakeDurationSec: 2, bakeFps: 24, lastBakeAt: 1 }
    const timeline = createGraphNode({ type: "videoTimeline", x: 560, y: 120, id: "vx-timeline" })
    timeline.params = { ...(timeline.params ?? {}), tracks: [{ clips: [] }, { clips: [] }], width: 1280, height: 720, fps: 30 }
    return { graph: { nodes: [render, timeline], connections: [] }, renderOutPort: render.outputs[0].id }
}

function buildGraph(): Graph {
    const image = createGraphNode({ type: "image", x: 100, y: 100, id: "iso-img" })
    const blur = createGraphNode({ type: "blur", x: 520, y: 120, id: "iso-blur" })
    // Bystander node: its cached element must survive the gesture.
    const noise = createGraphNode({ type: "noise", x: 100, y: 460, id: "iso-noise" })
    const conn = {
        id: "iso-conn",
        fromNodeId: image.id,
        fromPortId: image.outputs[0].id,
        toNodeId: blur.id,
        toPortId: blur.inputs[0].id,
    }
    return { nodes: [image, blur, noise], connections: [conn] }
}

const renderCount = () => getNodeGraphRenderCount()

describe("gesture isolation (#267): resize via DragConnectionsLayer", () => {
    test("resize moves don't re-render NodeGraph; node + wire still track live", () => {
        magerie.setWindowSize(1024, 800) // port targets sit low; window size is global test state
        mountTestHarness(<NodeGraph initialGraph={buildGraph()} />)
        flushAll()

        // Resize handle only exists on the selected image node.
        selectNode("iso-img")
        flushAll()

        const midBefore = getConnectionMidpoint("iso-conn")
        const rectBefore = getRect("node-iso-img")
        const baseline = renderCount()

        magerie.injectDragOnElement("resize-handle-iso-img", 80, 60, { steps: 20 })
        flushAndRender()

        // Renders come from the gesture START (DragConnectionsLayer mount),
        // and the END (nodes-state commit + action echo) — measured 5 on
        // this fixture. The 20 interim moves must contribute none, so the
        // delta is move-count-independent; pre-#267 it was ~1 per move
        // (>= 21 here) with the element caches cleared each time.
        expect(renderCount() - baseline).toBeLessThanOrEqual(6)

        // The node actually resized (native element mutation applied)...
        const rectAfter = getRect("node-iso-img")
        expect(rectAfter.width).toBeGreaterThan(rectBefore.width)

        // ...and the wire endpoint followed the live geometry.
        const midAfter = getConnectionMidpoint("iso-conn")
        expect(midAfter).not.toBeNull()
        expect(midAfter!.x).not.toBe(midBefore!.x)

        // Committed size survives the gesture end (React state caught up).
        flushAll()
        const rectCommitted = getRect("node-iso-img")
        expect(Math.round(rectCommitted.width)).toBe(Math.round(rectAfter.width))
    })

    test("port dot tracks resize live mid-drag (nudgeNode re-render, no stale position)", () => {
        // Regression: 3429edd1 stopped GraphNodeSlot from re-rendering during
        // resize so port positions froze until mouse-up. nudgeNode increments
        // nudgeVersion in the slice so useSyncExternalStore returns a new
        // reference and the slot re-renders each frame.
        //
        // This test checks the port position MID-DRAG (before pointer-up) to
        // distinguish live tracking from the setNodes commit at gesture end.
        magerie.setWindowSize(1024, 800)
        mountTestHarness(<NodeGraph initialGraph={buildGraph()} />)
        flushAll()

        selectNode("iso-img")
        flushAll()

        // Locate the resize handle and compute a drag start position.
        const handleRect = getRect("resize-handle-iso-img")
        const startX = handleRect.x + handleRect.width / 2
        const startY = handleRect.y + handleRect.height / 2

        const portBefore = getPortCenter("iso-img", "iso-img-out-image")
        expect(portBefore).not.toBeNull()

        // Pointer down on the resize handle.
        pointerSequence([{ type: "down", x: startX, y: startY }])

        // Several move steps — the port should follow each frame.
        const DELTA = 100
        for (let i = 1; i <= 5; i++) {
            pointerSequence([{ type: "move", x: startX + (DELTA * i) / 5, y: startY + (DELTA * i) / 5 }], { flush: "none" })
            flushAndRender()
        }

        // Port position mid-drag — pointer is still down, no setNodes yet.
        const portMid = getPortCenter("iso-img", "iso-img-out-image")
        expect(portMid).not.toBeNull()
        expect(portMid!.x).toBeGreaterThan(portBefore!.x)

        // Release — gesture commit via setNodes.
        pointerSequence([{ type: "up", x: startX + DELTA, y: startY + DELTA }])
    })
})

describe("gesture isolation (#303): box select via marquee layer", () => {
    test("marquee moves don't re-render NodeGraph; selection applies on release", () => {
        magerie.setWindowSize(1024, 800) // port targets sit low; window size is global test state
        mountTestHarness(<NodeGraph initialGraph={buildGraph()} />)
        flushAll()

        const baseline = renderCount()

        // Down on empty board, sweep across the image node, release.
        pointerSequence([{ type: "down", x: 60, y: 60 }])
        for (let i = 1; i <= 15; i++) {
            pointerSequence([{ type: "move", x: 60 + i * 20, y: 60 + i * 20 }], { flush: "none" })
            flushAndRender()
        }
        pointerSequence([{ type: "up", x: 360, y: 360 }])

        // Marquee mount at threshold-cross + release (selection commit,
        // marquee unmount, action echo) — measured 6 on this fixture. The
        // 15 interim moves contribute none (each used to be a full
        // NodeGraph render with element caches cleared), so the delta is
        // move-count-independent; pre-fix it was >= 16 here.
        expect(renderCount() - baseline).toBeLessThanOrEqual(7)

        // The sweep actually selected the node under the rectangle.
        const sel = JSON.parse(getText("debug-selected-nodes")) as string[]
        expect(sel).toContain("iso-img")
    })
})

describe("gesture isolation (#303): connection drag via preview layer", () => {
    test("wire-drag moves don't re-render NodeGraph; targeting still works", () => {
        const graph = buildGraph()
        magerie.setWindowSize(1024, 800)
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        flushAll()

        const noiseOut = graph.nodes.find(n => n.id === "iso-noise")!.outputs[0].id
        const imgIn = graph.nodes.find(n => n.id === "iso-img")!.inputs[0].id
        const from = getPortCenter("iso-noise", noiseOut)!
        const to = getPortCenter("iso-img", imgIn)!
        expect(from).not.toBeNull()
        expect(to).not.toBeNull()

        const baseline = renderCount()
        pointerSequence([{ type: "down", x: from.x, y: from.y }])
        // Cross the drag threshold — promotes pending → active (one render).
        pointerSequence([{ type: "move", x: from.x + DRAG_THRESHOLD + 2, y: from.y }])
        const promoted = renderCount()
        expect(getText("debug-drag-state")).toBe("connection")

        for (let i = 1; i <= 15; i++) {
            const t = i / 15
            const x = from.x + DRAG_THRESHOLD + 2 + (to.x - from.x - DRAG_THRESHOLD - 2) * t
            const y = from.y + (to.y - from.y) * t
            pointerSequence([{ type: "move", x, y }], { flush: "none" })
            flushAndRender()
        }

        // Mid-drag: 15 moves may contribute at most the hover-target
        // transition render (entering the destination port's radius) —
        // not one render per move, and validDropTargets (with its native
        // canConnect calls) ran once at promote, not per move.
        expect(renderCount() - promoted).toBeLessThanOrEqual(2)

        // Proximity targeting still works from the precomputed target set.
        expect(getText("debug-hovered-port")).toContain("iso-img")

        pointerSequence([{ type: "up", x: to.x, y: to.y }])
        expect(getText("debug-drag-state")).toBe("idle")
    })
})

describe("gesture isolation (#419 V2x): timeline drop preview via TimelineDropPreviewLayer", () => {
    // The v2v node-border highlight was invisible in production because a connection
    // drag FREEZES the board (only the preview layer bumps), so the frozen timeline
    // node never repaints mid-drag. This pin proves the FIX the honest way: the ghost
    // follows the cursor across lanes WHILE the NodeGraph render count stays flat -
    // i.e. the OVERLAY (bump-driven) paints it, not the frozen node. flushAndRender
    // flushes the layer's OWN bump; the anti-lie assertion is the flat render delta
    // (a plain setState on the frozen node would spike it, and a flushAll on the node
    // border would be the v2v lie - here neither is what we assert).
    const RULER_H = TIMELINE_CHROME.rulerHeight, LANE_H = TIMELINE_CHROME.laneHeight, GUTTER = TIMELINE_CHROME.gutterWidth
    const laneOf = (debug: string): number => Number(debug.split(":")[1])

    test("the ghost follows the cursor across lanes with the board FROZEN (no flushAll lie) (#419 V2x)", () => {
        magerie.setWindowSize(1024, 800)
        const { graph, renderOutPort } = buildVideoDropGraph()
        mountTestHarness(<NodeGraph initialGraph={graph} />)
        flushAll()

        const from = getPortCenter("vx-render", renderOutPort)!
        expect(from).not.toBeNull()
        const tRect = getRect("node-vx-timeline")
        const midX = tRect.x + GUTTER + 60
        const topLaneY = tRect.y + RULER_H + LANE_H * 0.5   // top visual lane (highest index)
        const botLaneY = tRect.y + RULER_H + LANE_H * 1.5   // bottom visual lane

        // Start the wire drag (down on the out-video port, cross the threshold).
        pointerSequence([{ type: "down", x: from.x, y: from.y }])
        pointerSequence([{ type: "move", x: from.x + DRAG_THRESHOLD + 2, y: from.y }])
        expect(getText("debug-drag-state")).toBe("connection")
        const promoted = renderCount()

        // Over the TOP lane: the ghost appears (overlay output, not the frozen node).
        pointerSequence([{ type: "move", x: midX, y: topLaneY }], { flush: "none" })
        flushAndRender()
        expect(elementExists("timeline-drop-ghost")).toBe(true)
        const laneTop = laneOf(getText("timeline-drop-debug"))

        // Over the BOTTOM lane: the ghost FOLLOWED to a different lane.
        pointerSequence([{ type: "move", x: midX, y: botLaneY }], { flush: "none" })
        flushAndRender()
        const laneBot = laneOf(getText("timeline-drop-debug"))
        expect(laneTop).not.toBe(laneBot)   // ghost tracks the cursor across lanes
        expect(laneTop).toBeGreaterThan(laneBot)   // top visual lane = higher track index

        // ANTI-LIE: all that ghost movement happened WITHOUT re-rendering the board.
        // The overlay repainted via its bump; the frozen timeline node did not. A plain
        // per-move setState (the thing #267 forbids, and the thing that made v2v's node
        // border unpaintable) would have spiked this delta.
        expect(renderCount() - promoted).toBeLessThanOrEqual(2)

        pointerSequence([{ type: "up", x: midX, y: botLaneY }])
        expect(getText("debug-drag-state")).toBe("idle")
    })
})
