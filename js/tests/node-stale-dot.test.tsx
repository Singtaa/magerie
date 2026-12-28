// The stale dot: the accent dot in the top-right corner of a node that bakes
// (Image to Video, Frame Baker, Timelapse, Flipbook) when what it
// baked is out of date. Nothing said what the little blue dot on its top right
// was for. Pins:
//   1. hovering the dot shows the HUD: "Out of date", and what clears it
//   2. the dot's hover target takes no press of its own: a click, a Cmd-click
//      and a drag on it select and move the node, as on the rest of the node
// The Flipbook's dot (brush mode: no hover target, strokes fall through) is
// pinned in flipbook-node.test.tsx beside its stale cue.

import React from "react"
import {
    describe, test, expect, mountTestHarness, hover, flushAll, advanceFrames, expectElement, clickAt, dragFromTo,
    primaryModifier,
} from "./framework"
import { ContextMenuProvider } from "../src/components"
import { NodeGraphWithProviders, isNodeSelected } from "./node-graph-utils"
import { frameBakerHeight } from "../src/node-graph"
import type { Graph, GraphNode } from "../src/node-graph"
import { videoTimelapseNode } from "../src/nodes"
import { tooltipRegistry, DWELL_DEFAULT_MS } from "../src/tooltip"

const PAST_DWELL = DWELL_DEFAULT_MS + 220

function renderNode(x: number, y: number): GraphNode {
    return {
        id: "vr1", type: "videoRender", x, y, width: 240, height: 392, label: "Render",
        inputs: [{ id: "vr1-in-image", name: "Image", type: "image" }],
        outputs: [{ id: "vr1-out-video", name: "Video", type: "video" }],
        // Baked at 2 s, now 5 s: stale.
        params: { durationSec: 5, fps: 30, assetRef: "assets/baked", sourceGuid: "g", width: 128, height: 72, bakeDurationSec: 2, bakeFps: 30, bakeUpstreamId: "", bakeGraphHash: "", lastBakeAt: 1 },
    } as unknown as GraphNode
}

function bakerNode(x: number, y: number): GraphNode {
    return {
        id: "fb1", type: "frameBaker", x, y, width: 240, height: frameBakerHeight(0), label: "Baker",
        inputs: [{ id: "fb1-in-frames", name: "Frames", type: "imageArray" }],
        outputs: [{ id: "fb1-out-frames", name: "Frames", type: "imageArray" }],
        // Baked from another feed (the stored hash is not the live one): stale.
        params: { filters: [], resultRefs: ["assets/f0"], resultHolds: [1], width: 128, height: 96, bakeSourceRevision: 1, bakeUpstreamId: "", bakeGraphHash: "old", lastBakeAt: 1 },
    } as unknown as GraphNode
}

function timelapseNode(x: number, y: number): GraphNode {
    return {
        id: "tl1", type: "videoTimelapse", x, y,
        width: videoTimelapseNode.width, height: videoTimelapseNode.height, label: "Timelapse",
        inputs: [{ id: "tl1-in-image", name: "Image", type: "image" }],
        outputs: [{ id: "tl1-out-video", name: "Video", type: "video" }],
        // Baked from an image that is no longer wired in: stale.
        params: { ...(videoTimelapseNode.getDefaultParams?.() as unknown as Record<string, unknown>), assetRef: "assets/baked", width: 128, height: 72, bakeUpstreamId: "img-old", lastBakeAt: 1 },
    } as unknown as GraphNode
}

function mountBoard(nodes: GraphNode[]): void {
    const graph: Graph = { nodes, connections: [] }
    mountTestHarness(<ContextMenuProvider><NodeGraphWithProviders initialGraph={graph} /></ContextMenuProvider>)
    advanceFrames(3)
}

function hud(tipId: string): { title: string; description: string } {
    hover(tipId)
    magerie.advanceTime(PAST_DWELL)
    flushAll()
    advanceFrames(2)
    expectElement("tooltip").toBeVisible()
    const text = (id: string) => (magerie.findElementByTestId(id) as { getText?: () => string } | null)?.getText?.() ?? ""
    return { title: text("tooltip-title"), description: text("tooltip-description") }
}

function centre(testId: string): { x: number; y: number } {
    const r = magerie.findElementByTestId(testId)!.getScreenRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
}

describe("Stale dot: the tip", () => {
    test("the registry says what the dot means and what clears it", () => {
        expect(tooltipRegistry["nodeStale.render"].title).toBe("Out of date")
        expect(tooltipRegistry["nodeStale.render"].description).toBe("Render again to update it")
        expect(tooltipRegistry["nodeStale.bake"].title).toBe("Out of date")
        expect(tooltipRegistry["nodeStale.bake"].description).toBe("Bake again to update it")
    })

    test("Timelapse: hovering its stale dot says it is out of date", () => {
        mountBoard([timelapseNode(80, 80)])
        // Drawn where it always was: 7 px, 6 px in from the body's top-right.
        expectElement("timelapse-stale-dot-tl1").toHaveRect({ width: 7, height: 7 })
        const body = magerie.findElementByTestId("node-tl1")!.getScreenRect()
        const dot = magerie.findElementByTestId("timelapse-stale-dot-tl1")!.getScreenRect()
        expect([Math.round(body.x + body.width - dot.x - dot.width), Math.round(dot.y - body.y)]).toEqual([6, 6])
        expectElement("timelapse-stale-dot-tl1").toBeInsideOf("timelapse-stale-dot-tl1-tip")
        expect(hud("timelapse-stale-dot-tl1-tip")).toEqual({ title: "Out of date", description: "Render again to update it" })
    })
})

describe("Stale dot: Image to Video and Frame Baker", () => {
    test("hovering each stale dot says it is out of date, and what clears it", () => {
        mountBoard([renderNode(60, 60), bakerNode(380, 60)])
        expect(hud("video-render-stale-dot-vr1-tip")).toEqual({ title: "Out of date", description: "Render again to update it" })
        expect(hud("frame-baker-stale-dot-fb1-tip")).toEqual({ title: "Out of date", description: "Bake again to update it" })
    })

    test("a click, a Cmd-click and a drag on the dot are the node's", () => {
        mountBoard([renderNode(60, 60), bakerNode(380, 60)])
        const vrDot = centre("video-render-stale-dot-vr1")
        const fbDot = centre("frame-baker-stale-dot-fb1")
        // Liveness: the dot's hover target is what the pointer lands on.
        expect(magerie.hitTestAt(vrDot.x, vrDot.y)).toBe("video-render-stale-dot-vr1-tip")
        expect(magerie.hitTestAt(fbDot.x, fbDot.y)).toBe("frame-baker-stale-dot-fb1-tip")

        clickAt(fbDot.x, fbDot.y)
        expect([isNodeSelected("fb1"), isNodeSelected("vr1")]).toEqual([true, false])
        clickAt(vrDot.x, vrDot.y, { modifiers: primaryModifier() })
        expect([isNodeSelected("fb1"), isNodeSelected("vr1")]).toEqual([true, true])
        clickAt(vrDot.x, vrDot.y)
        expect([isNodeSelected("fb1"), isNodeSelected("vr1")]).toEqual([false, true])

        const before = magerie.findElementByTestId("node-vr1")!.getScreenRect()
        dragFromTo(vrDot.x, vrDot.y, vrDot.x + 80, vrDot.y + 50, { steps: 6 })
        advanceFrames(2)
        const after = magerie.findElementByTestId("node-vr1")!.getScreenRect()
        expect([Math.round(after.x - before.x), Math.round(after.y - before.y)]).toEqual([80, 50])
    })
})
