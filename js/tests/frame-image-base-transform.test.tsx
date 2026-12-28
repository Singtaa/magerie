// Frame image members - BASE-STATE transform handles + rotation (#558).
//
// Before this arc an image member could not be resized after the drop: the
// member transform box (#550 A2) mounted only with a NON-base state active,
// and the base state had no affordance at all. These tests pin:
//   1. Model: `updateFrameImage` carries rotation; the move path (which omits
//      it) preserves the stored value; computeFrameMembers threads rotation
//      into the raster's member data.
//   2. e2e: with the BASE state active (stateless frame), tap-selecting an
//      image member mounts the non-modal box; a corner drag grows the member
//      LIVE and commits exactly ONE updateFrameImage; the rotate handle
//      writes rotation. No state override is ever written from base.
//   3. e2e regression: with a non-base state active the same gesture still
//      writes the per-state override (the #550 A2 contract, now for images).
//
// Image members only render with a texture; the harness has no document
// assets, so members here use a NODE source resolved through a real
// PlaybackStore snapshot (`nodeOutputTextures`) with a real GPU texture.

import React from "react"
import { describe, describeIf, test, expect, mountTestHarness, flushAll, advanceFrames, elementExists, expectElement, getElement, assertGPUPixel, pointerSequence } from "./framework"
import { NodeGraphWithProviders, hideFrameContents } from "./node-graph-utils"
import { applyGraphAction, computeFrameMembers, getNodeGraphRenderCount } from "../src/node-graph"
import type { NodeGraphAction, Graph } from "../src/node-graph/types"
import type { GraphNode, FrameImageElement } from "../src/graph-model"
import type { FrameState } from "../src/node-types"
import { PlaybackStore, createGPUContext, isGPUAvailable } from "../src/pipeline"
import { vectorFrameNode } from "../src/nodes/io/vectorFrame"
import { createMockContext, createGPUImageInput } from "./test-helpers"

function frame(id: string, x: number, y: number, w: number, h: number, extraParams: Record<string, unknown> = {}): GraphNode {
    return {
        id, type: "vectorFrame", x, y, label: id,
        inputs: [], outputs: [{ id: `${id}-out-image`, name: "Image", type: "image" }],
        width: w, height: h, params: { width: w, height: h, ...extraParams },
    }
}

function nodeImage(id: string, x: number, y: number, size: number, frameId: string, sourceNodeId: string): FrameImageElement {
    return { id, frameId, x, y, width: size, height: size, source: { kind: "node", nodeId: sourceNodeId } }
}

/** PlaybackStore whose snapshot serves a real GPU texture for `srcId`, so the
 *  member actually renders (and is tappable) in the harness. */
function texturedStore(srcId: string): PlaybackStore {
    const store = new PlaybackStore()
    const tex = magerie.gpu!.createBlankTexture(64, 64, 1, 0, 0, 1)
    store.update({ ...store.getSnapshot(), nodeOutputTextures: new Map([[srcId, tex]]) })
    return store
}

function updates(log: NodeGraphAction[]) {
    return log.filter(a => a.type === "updateFrameImage") as Array<Extract<NodeGraphAction, { type: "updateFrameImage" }>>
}

function stateWrites(log: NodeGraphAction[]) {
    return log.filter(a => a.type === "paramChange" && a.paramKey === "states")
}

// Model

describe("frame image rotation - model (#558)", () => {
    const GRAPH: Graph = {
        nodes: [frame("vf1", 100, 100, 300, 300)],
        connections: [],
        annotations: {
            strokes: [],
            images: [{ id: "i1", frameId: "vf1", x: 150, y: 150, width: 80, height: 80, rotation: 0.4, source: { kind: "asset", assetRef: "assets/a" } }],
        },
    }

    test("updateFrameImage WITH rotation overwrites it", () => {
        const next = applyGraphAction(GRAPH, { type: "updateFrameImage", elementId: "i1", x: 10, y: 20, width: 40, height: 50, rotation: 1.1 })
        expect(next.annotations?.images?.[0]).toEqual({
            id: "i1", frameId: "vf1", x: 10, y: 20, width: 40, height: 50, rotation: 1.1, source: { kind: "asset", assetRef: "assets/a" },
        })
    })

    test("updateFrameImage WITHOUT rotation preserves the stored value (the move-path contract)", () => {
        const next = applyGraphAction(GRAPH, { type: "updateFrameImage", elementId: "i1", x: 10, y: 20, width: 80, height: 80 })
        expect(next.annotations?.images?.[0].rotation).toBe(0.4)
    })

    test("computeFrameMembers threads rotation into the raster member data", () => {
        const members = computeFrameMembers(
            { id: "vf1", x: 100, y: 100, params: {} },
            [], [],
            [
                { id: "rot", frameId: "vf1", x: 120, y: 110, width: 80, height: 60, rotation: 0.7, source: { kind: "asset", assetRef: "assets/a" } },
                { id: "flat", frameId: "vf1", x: 0, y: 0, width: 10, height: 10, source: { kind: "asset", assetRef: "assets/a" } },
            ],
        )
        expect(members.find(m => m.id === "rot")!.image?.rotation).toBe(0.7)
        expect(members.find(m => m.id === "flat")!.image?.rotation).toBe(undefined)
    })
})

// Raster - the bake states the same rotation the board previews (real GPU)

describeIf(isGPUAvailable(), "frame image rotation - raster (#558)", () => {
    test("a 90-degree member paints its ROTATED footprint, not the base rect", async () => {
        const gpu = createGPUContext()!
        // Solid red source; the member is a TALL 16x56 strip centred in a
        // 64x64 frame. Rotated 90 degrees about its centre it becomes a WIDE
        // 56x16 strip - the two footprints overlap only near the centre, so
        // each probe below is discriminating.
        const srcTex = gpu.createBlankTexture(16, 16, 1, 0, 0, 1)
        const ctx = createMockContext({
            gpu,
            getInput: (portId: string) => portId === "in-image-i1" ? createGPUImageInput(srcTex, 16, 16) : null,
        })
        const member = {
            id: "i1", anchors: [], closed: false,
            style: { fill: "none", stroke: "none", strokeWidth: 0 },
            image: { rect: { x: 24, y: 4, width: 16, height: 56 }, rotation: Math.PI / 2, sourceNodeId: "src1" },
        }
        const params = { width: 64, height: 64, backgroundColor: "transparent", clipContents: true, sizeMode: "fixed", pixelRatio: 1, memberOrder: [], _members: [member] }
        const result = await vectorFrameNode.execute(params as never, ctx)

        expect(result[0].output.type).toBe("image")
        if (result[0].output.type !== "image") return
        const handle = result[0].output.handle
        expect("textureId" in handle).toBe(true)
        if (!("textureId" in handle)) return
        const tex = handle.textureId
        assertGPUPixel(tex, 32, 32, { r: 255, g: 0, b: 0, a: 255 }, 16)  // centre: red either way (sanity)
        assertGPUPixel(tex, 8, 32, { r: 255, g: 0, b: 0, a: 255 }, 16)   // rotated footprint ONLY
        assertGPUPixel(tex, 32, 8, { r: 0, g: 0, b: 0, a: 0 }, 16)       // base footprint ONLY -> empty
        gpu.releaseTexture(tex)
        gpu.releaseTexture(srcTex)
    })
})

// e2e - base state

/** Mounts a frame with one textured node-source image member and tap-selects
 *  it. Returns the action log. */
function mountAndSelect(extraParams: Record<string, unknown> = {}) {
    const log: NodeGraphAction[] = []
    const graph: Graph = {
        nodes: [frame("vf1", 100, 100, 300, 300, extraParams)],
        connections: [],
        annotations: { strokes: [], images: [nodeImage("i1", 150, 150, 80, "vf1", "src1")] },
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

    // Tap = select (the one-motion convention). Member spans 150..230.
    pointerSequence([
        { type: "down", x: 190, y: 190 },
        { type: "up", x: 190, y: 190 },
    ])
    return log
}

describe("frame image base-state transform box (#558)", () => {
    test("selecting an image member in the BASE state mounts the non-modal box", () => {
        mountAndSelect()
        // Liveness: the member is really rendered (texture resolved).
        expectElement("frame-image-i1").toHaveNonZeroSize()
        // THE CLAIM (#558): the box mounts with NO states at all - base is
        // where sizing lives. Non-modal: no board-wide input layer.
        expectElement("lasso-transform-handle-corner-br").toHaveNonZeroSize()
        expect(elementExists("lasso-transform-input-layer")).toBe(false)
    })

    test("a corner drag grows the member LIVE and commits ONE updateFrameImage", () => {
        const log = mountAndSelect()
        const atRest = getElement("frame-image-i1")!.getScreenRect()

        const r = getElement("lasso-transform-handle-corner-br")!.getScreenRect()
        const cx = r.x + r.width / 2
        const cy = r.y + r.height / 2
        pointerSequence([
            { type: "down", x: cx, y: cy },
            { type: "move", x: cx + 40, y: cy + 40 },
        ])

        // MID-DRAG: the member itself must already be bigger (the live
        // channel - an interim write never reaches the UI on its own).
        const midDrag = getElement("frame-image-i1")!.getScreenRect()
        expect(midDrag.width > atRest.width + 10).toBe(true)
        // ...and no history entry yet.
        expect(updates(log)).toHaveLength(0)

        pointerSequence([{ type: "up", x: cx + 40, y: cy + 40 }])

        // ONE undo entry per gesture, carrying the dragged size.
        const ups = updates(log)
        expect(ups).toHaveLength(1)
        expect(ups[0].elementId).toBe("i1")
        expect(ups[0].width > 100).toBe(true)
        expect(ups[0].height > 100).toBe(true)
        // Base-state gestures write GEOMETRY, never a state override.
        expect(stateWrites(log)).toHaveLength(0)
    })

    test("the rotate handle writes the element's own rotation", () => {
        const log = mountAndSelect()
        expectElement("lasso-transform-hit-rotate").toHaveNonZeroSize()

        const rot = getElement("lasso-transform-hit-rotate")!.getScreenRect()
        const cx = rot.x + rot.width / 2
        const cy = rot.y + rot.height / 2
        pointerSequence([{ type: "down", x: cx, y: cy }], { flush: "none" })
        // Orbit sideways around the pivot (member centre at 190,190).
        pointerSequence([{ type: "move", x: cx + 50, y: cy + 25 }])
        pointerSequence([{ type: "up", x: cx + 50, y: cy + 25 }])

        const ups = updates(log)
        expect(ups).toHaveLength(1)
        expect(Math.abs(ups[0].rotation ?? 0) > 0.05).toBe(true)
        // Size unchanged by a pure rotation (centre-pivot, no scale).
        expect(Math.abs(ups[0].width - 80) < 0.5).toBe(true)
        expect(Math.abs(ups[0].height - 80) < 0.5).toBe(true)
        expect(stateWrites(log)).toHaveLength(0)
        // AND THE BOARD SHOWS IT: getScreenRect is the transformed AABB, so a
        // rotated 80x80 square must report wider than its base box - this
        // pins the FrameImageView rotation render, not just the data write.
        const after = getElement("frame-image-i1")!.getScreenRect()
        expect(after.width > 85).toBe(true)
    })

    // #838: a pinch re-renders neither NodeGraph nor, by itself, the memoized
    // overlay, so a size read from the scale at render time keeps the old one.
    test("a pinch zoom keeps the handles and hit targets screen-sized, without re-rendering NodeGraph", () => {
        mountAndSelect()
        const hit0 = getElement("lasso-transform-handle-corner-br")!.getScreenRect()
        const handle0 = getElement("lasso-transform-handle-corner-br")!.getScreenRect()
        const member0 = getElement("frame-image-i1")!.getScreenRect()
        const renders0 = getNodeGraphRenderCount()

        magerie.injectMagnifyOnElement?.("node-graph", 0.5)   // scale 1 -> 1.5
        flushAll()
        advanceFrames(3)

        // Liveness: the board really zoomed.
        expect(getElement("frame-image-i1")!.getScreenRect().width / member0.width).toBeGreaterThan(1.4)
        const hit1 = getElement("lasso-transform-handle-corner-br")!.getScreenRect()
        const handle1 = getElement("lasso-transform-handle-corner-br")!.getScreenRect()
        expect(Math.abs(handle1.width - handle0.width)).toBeLessThan(2)
        expect(Math.abs(hit1.width - hit0.width)).toBeLessThan(2)
        expect(getNodeGraphRenderCount() - renders0).toBe(0)
    })
})

// e2e - FIELD 2026-08-17

describe("frame image body drag under an override (field)", () => {
    test("dragging a ROTATED member follows the cursor, not R*delta", () => {
        // Same fault class as the text body drag: the image move's live
        // preview was "mirror base+delta with the gesture-start override
        // frozen on top", which is translate-only - under a 90-degree
        // override a rightward drag slid the member downward.
        const seededStates: FrameState[] = [
            { id: "s0", holdSec: 0.5, overrides: {} },
            {
                id: "s1", holdSec: 0.5, overrides: {
                    // 90 degrees about the member's centre (frame-local 90,90
                    // for the 80x80 member at world 150,150 in a frame at 100,100).
                    i1: { transform: { pivot: { x: 90, y: 90 }, translate: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: Math.PI / 2 } },
                },
            },
        ]
        const log: NodeGraphAction[] = []
        const graph: Graph = {
            nodes: [frame("vf1", 100, 100, 300, 300, { states: seededStates, activeState: 1 })],
            connections: [],
            annotations: { strokes: [], images: [nodeImage("i1", 150, 150, 80, "vf1", "src1")] },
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

        const before = getElement("frame-image-i1")!.getScreenRect()
        const cx = before.x + before.width / 2
        const cy = before.y + before.height / 2
        pointerSequence([
            { type: "down", x: cx, y: cy },
            { type: "move", x: cx + 60, y: cy },
        ])

        const mid = getElement("frame-image-i1")!.getScreenRect()
        expect(Math.abs((mid.x + mid.width / 2) - (cx + 60)) < 8).toBe(true)
        expect(Math.abs((mid.y + mid.height / 2) - cy) < 8).toBe(true)

        pointerSequence([{ type: "up", x: cx + 60, y: cy }])
        const writes = stateWrites(log) as Array<Extract<NodeGraphAction, { type: "paramChange" }>>
        expect(writes.length > 0).toBe(true)
        const t = (writes[writes.length - 1].value as FrameState[])[1].overrides.i1?.transform
        expect(t).toBeTruthy()
        expect(Math.abs(t!.translate.x - 60) < 8).toBe(true)
        expect(Math.abs(t!.translate.y) < 8).toBe(true)
    })
})

describe("frame image members STRETCH to their box (field)", () => {
    test("a non-uniform box stretches the pixels - board matches the raster's drawImage", () => {
        // "The image stays in the original aspect no matter how I resize."
        // The Image component defaults to resizeMode="cover" (aspect-
        // preserving crop), but the raster's drawImage STRETCHES to the rect,
        // so a resized member showed different pixels on the board than in
        // the bake. Pin with a two-tone source: 20x10, red ONLY in the
        // leftmost 5px. Stretched into a TALL 20x40 box the left edge stays
        // red at every y; under "cover" (scale 4, centre crop) the visible
        // strip starts at source x=7.5 - all blue at the box's left edge.
        const gpu = magerie.gpu!
        const srcTex = gpu.createBlankTexture(20, 10, 0, 0, 1, 1)
        const red = gpu.createBlankTexture(5, 10, 1, 0, 0, 1)
        gpu.blitTexture(srcTex, red, 0, 0, 0, 0, 5, 10, 0, 1)
        gpu.releaseTexture(red)
        const store = new PlaybackStore()
        store.update({ ...store.getSnapshot(), nodeOutputTextures: new Map([["src1", srcTex]]) })

        const graph: Graph = {
            nodes: [frame("vf1", 100, 100, 300, 300)],
            connections: [],
            annotations: {
                strokes: [],
                images: [{ id: "i1", frameId: "vf1", x: 150, y: 150, width: 20, height: 40, source: { kind: "node", nodeId: "src1" } }],
            },
        }
        magerie.setWindowSize?.(1000, 800)
        mountTestHarness(
            <NodeGraphWithProviders initialGraph={graph} activeDesignTool="pointer" playbackStore={store} />,
        )
        flushAll()
        magerie.forceRender()
        hideFrameContents()

        const r = getElement("frame-image-i1")!.getScreenRect()
        // Near the left edge, near the bottom: red under stretch, blue under
        // cover (and the raster is red there by construction).
        const px = magerie.readPixel(Math.round(r.x + 2), Math.round(r.y + r.height - 5))
        expect(px).not.toBeNull()
        expect(px!.r > 150).toBe(true)
        expect(px!.b < 100).toBe(true)
    })
})

// e2e - non-base regression guard

describe("frame image non-base transform still writes overrides (#550 A2)", () => {
    test("with state 2 active, a corner drag writes the per-state scale, not geometry", () => {
        const seededStates: FrameState[] = [
            { id: "s0", holdSec: 0.5, overrides: {} },
            { id: "s1", holdSec: 0.5, overrides: {} },
        ]
        const log = mountAndSelect({ states: seededStates, activeState: 1 })
        expectElement("lasso-transform-handle-corner-br").toHaveNonZeroSize()

        const r = getElement("lasso-transform-handle-corner-br")!.getScreenRect()
        const cx = r.x + r.width / 2
        const cy = r.y + r.height / 2
        pointerSequence([
            { type: "down", x: cx, y: cy },
            { type: "move", x: cx + 40, y: cy + 40 },
        ])
        pointerSequence([{ type: "up", x: cx + 40, y: cy + 40 }])

        const writes = stateWrites(log)
        expect(writes.length > 0).toBe(true)
        const last = writes[writes.length - 1] as Extract<NodeGraphAction, { type: "paramChange" }>
        const sc = (last.value as FrameState[])[1].overrides.i1?.transform?.scale
        expect(sc).toBeTruthy()
        expect(sc!.x > 1).toBe(true)
        expect(sc!.y > 1).toBe(true)
        // The override path never touches base geometry.
        expect(updates(log)).toHaveLength(0)
    })
})
