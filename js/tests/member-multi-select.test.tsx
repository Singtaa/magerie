// Member multi-select via Shift+click (field 2026-08-17).
//
// "We should have a way to do multi-select, both on the Frame and in the
// content Hierarchy." Shift+click TOGGLES a member in the selection - on the
// board (paths, images, text, mixable across kinds) and on hierarchy rows
// (Shift joins Cmd/Ctrl, and the panel's set now mirrors to the BOARD
// selection instead of only feeding the Group button). A plain click keeps
// the replace-all convention. The transform box mounts only when exactly ONE
// member is selected across all kinds, and Delete removes a mixed selection
// as a set.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, elementExists, expectElement, getElement, click, pointerSequence } from "./framework"
import { NodeGraphWithProviders, hideFrameContents, selectNode, showFrameContents } from "./node-graph-utils"
import type { NodeGraphAction, Graph } from "../src/node-graph/types"
import type { GraphNode, VectorPath, TextObject, FrameImageElement } from "../src/graph-model"
import { PlaybackStore } from "../src/pipeline"

const SHIFT = { modifiers: magerie.Modifier.Shift }

function frame(id: string, x: number, y: number, w: number, h: number, extraParams: Record<string, unknown> = {}): GraphNode {
    return {
        id, type: "vectorFrame", x, y, label: id,
        inputs: [], outputs: [{ id: `${id}-out-image`, name: "Image", type: "image" }],
        width: w, height: h, params: { width: w, height: h, ...extraParams },
    }
}

function memberRect(id: string, x: number, y: number, size: number, frameId: string): VectorPath {
    const a = (px: number, py: number) => ({ x: px, y: py, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
    return {
        id,
        anchors: [a(x, y), a(x + size, y), a(x + size, y + size), a(x, y + size)],
        closed: true,
        style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 },
        frameId,
    }
}

function textObj(id: string, x: number, y: number, frameId: string): TextObject {
    return { id, x, y, text: "Hello", fontFamily: "Helvetica", fontSize: 24, color: "#ffffff", frameId }
}

function nodeImage(id: string, x: number, y: number, size: number, frameId: string, sourceNodeId: string): FrameImageElement {
    return { id, frameId, x, y, width: size, height: size, source: { kind: "node", nodeId: sourceNodeId } }
}

function texturedStore(srcId: string): PlaybackStore {
    const store = new PlaybackStore()
    const tex = magerie.gpu!.createBlankTexture(64, 64, 1, 0, 0, 1)
    store.update({ ...store.getSnapshot(), nodeOutputTextures: new Map([[srcId, tex]]) })
    return store
}

function tapAt(x: number, y: number, shift = false) {
    pointerSequence([
        { type: "down", x, y, ...(shift ? SHIFT : undefined) },
        { type: "up", x, y, ...(shift ? SHIFT : undefined) },
    ])
}

/** Frame with two paths, one textured image, one text - the mixed fixture. */
function mountMixed(log: NodeGraphAction[] = []) {
    const graph: Graph = {
        nodes: [frame("vf1", 100, 100, 360, 360)],
        connections: [],
        annotations: {
            strokes: [],
            paths: [memberRect("p1", 130, 130, 60, "vf1"), memberRect("p2", 130, 260, 60, "vf1")],
            images: [nodeImage("i1", 260, 130, 60, "vf1", "src1")],
            texts: [textObj("t1", 260, 280, "vf1")],
        },
    }
    magerie.setWindowSize?.(1000, 800)
    mountTestHarness(
        <NodeGraphWithProviders
            initialGraph={graph}
            onAction={(a: NodeGraphAction) => log.push(a)}
            activeDesignTool="pointer"
            playbackStore={texturedStore("src1")}
        />,
    )
    flushAll()
    hideFrameContents()
}

describe("member multi-select - board Shift+click (field)", () => {
    test("Shift+click gathers two paths; a second Shift+click toggles one back off", () => {
        mountMixed()
        tapAt(160, 160)               // select p1 (plain)
        tapAt(160, 290, true)         // Shift: add p2
        // Both carry the multi-select highlight (2+ paths = no edit chrome).
        expectElement("vector-path-selection-p1").toHaveNonZeroSize()
        expectElement("vector-path-selection-p2").toHaveNonZeroSize()

        tapAt(160, 290, true)         // Shift again: toggle p2 off
        // Back to a single selection: p1 gets edit chrome, not the highlight.
        expect(elementExists("vector-path-selection-p2")).toBe(false)
    })

    test("a selection can MIX kinds, and one joint box spans them", () => {
        mountMixed()
        tapAt(290, 160)               // select the image (plain)
        expectElement("frame-image-bounds-i1").toHaveNonZeroSize()
        tapAt(160, 160, true)         // Shift: add p1
        // Both kinds show selected at once...
        expectElement("frame-image-bounds-i1").toHaveNonZeroSize()
        expectElement("vector-path-selection-p1").toHaveNonZeroSize()
        // ...under one joint box, the union of p1 (130..190) and i1 (260..320),
        // not either one's own box.
        const c = (id: string) => { const r = getElement(id)!.getScreenRect(); return [Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2)] }
        const near = (a: number[], b: number[]) => Math.abs(a[0] - b[0]) <= 2 && Math.abs(a[1] - b[1]) <= 2
        expect([near(c("lasso-transform-handle-corner-tl"), [130, 130]), near(c("lasso-transform-handle-corner-br"), [320, 190])]).toEqual([true, true])
    })

    test("a plain click collapses a mixed selection to the clicked member", () => {
        mountMixed()
        tapAt(290, 160)               // image
        tapAt(160, 160, true)         // + p1
        tapAt(160, 160)               // plain click p1: image drops
        expect(elementExists("frame-image-bounds-i1")).toBe(false)
    })

    test("Delete removes a MIXED selection as a set", () => {
        const log: NodeGraphAction[] = []
        mountMixed(log)
        tapAt(290, 160)               // image
        tapAt(160, 160, true)         // + p1
        const t = getElement("text-object-t1")!.getScreenRect()
        tapAt(t.x + t.width / 2, t.y + t.height / 2, true)   // + text
        // Liveness: all three kinds really are selected.
        expectElement("frame-image-bounds-i1").toHaveNonZeroSize()
        expectElement("vector-path-selection-p1").toHaveNonZeroSize()

        magerie.injectKey("Delete", "Delete")
        flushAll()
        expect(log.some(a => a.type === "removeFrameImage" && a.elementId === "i1")).toBe(true)
        expect(log.some(a => a.type === "removeTextObject")).toBe(true)
        expect(log.some(a => (a.type === "removeVectorPath" && a.pathId === "p1")
            || (a.type === "removeVectorPaths" && a.pathIds.includes("p1")))).toBe(true)
    })
})

describe("member multi-select - mixed group drag (field r3)", () => {
    function dragFromTo(x0: number, y0: number, x1: number, y1: number) {
        pointerSequence([
            { type: "down", x: x0, y: y0 },
            { type: "move", x: x1, y: y1 },
        ])
        pointerSequence([{ type: "up", x: x1, y: y1 }])
    }

    test("dragging a PATH of a mixed selection carries the image and text too", () => {
        const log: NodeGraphAction[] = []
        mountMixed(log)
        tapAt(160, 160)               // p1
        tapAt(290, 160, true)         // + image
        const t0 = getElement("text-object-t1")!.getScreenRect()
        tapAt(t0.x + t0.width / 2, t0.y + t0.height / 2, true)   // + text
        const img0 = getElement("frame-image-i1")!.getScreenRect()

        dragFromTo(160, 160, 210, 160)   // drag p1 by +50 x

        // Every kind followed on the BOARD...
        const img1 = getElement("frame-image-i1")!.getScreenRect()
        const t1 = getElement("text-object-t1")!.getScreenRect()
        expect(Math.abs((img1.x - img0.x) - 50) < 6).toBe(true)
        expect(Math.abs((t1.x - t0.x) - 50) < 6).toBe(true)
        // ...and ONE moveSelection carries all the geometry halves.
        const move = log.find(a => a.type === "moveSelection") as Extract<NodeGraphAction, { type: "moveSelection" }> | undefined
        expect(move).toBeTruthy()
        expect(move!.pathIds ?? []).toContain("p1")
        expect(move!.imageIds ?? []).toContain("i1")
        expect(move!.textIds ?? []).toContain("t1")
        // The SELECTION survives the drag (drag != re-pick, the #550 A4
        // convention) - pointer-up must not collapse a mixed selection to
        // the dragged path.
        expect(elementExists("frame-image-bounds-i1")).toBe(true)
    })

    test("dragging the IMAGE of a mixed selection carries the paths", () => {
        const log: NodeGraphAction[] = []
        mountMixed(log)
        tapAt(160, 160)               // p1
        tapAt(160, 290, true)         // + p2
        tapAt(290, 160, true)         // + image
        const p1r0 = getElement("vector-path-selection-p1")!.getScreenRect()

        dragFromTo(290, 160, 290, 210)   // drag the image by +50 y

        const p1r1 = getElement("vector-path-selection-p1")!.getScreenRect()
        expect(Math.abs((p1r1.y - p1r0.y) - 50) < 6).toBe(true)
        const move = log.find(a => a.type === "moveSelection") as Extract<NodeGraphAction, { type: "moveSelection" }> | undefined
        expect(move).toBeTruthy()
        expect(move!.pathIds ?? []).toContain("p1")
        expect(move!.pathIds ?? []).toContain("p2")
        expect(move!.imageIds ?? []).toContain("i1")
    })
})

describe("member multi-select - hierarchy rows (field)", () => {
    test("Shift+click on rows mirrors a multi-selection to the BOARD", () => {
        mountMixed()
        expect(selectNode("vf1")).toBe(true)
        flushAll()
        showFrameContents()
        flushAll()
        expectElement("vfrow-p1").toHaveNonZeroSize()

        const r1 = getElement("vfrow-p1")!.getScreenRect()
        tapAt(r1.x + r1.width / 2, r1.y + r1.height / 2)
        const r2 = getElement("vfrow-i1")!.getScreenRect()
        tapAt(r2.x + r2.width / 2, r2.y + r2.height / 2, true)

        // The BOARD selection carries both - the panel's set used to stop at
        // the Group button.
        expectElement("vector-path-selection-p1").toHaveNonZeroSize()
        expectElement("frame-image-bounds-i1").toHaveNonZeroSize()
    })
})
