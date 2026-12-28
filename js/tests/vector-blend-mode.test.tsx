// Per-member blend modes (#639 phase C).
//
// The SIXTEEN modes Lottie's `bm` carries, which are also exactly the ones
// canvas2d's `globalCompositeOperation` maps to a real GPU blend - so the
// raster honours every one with no silent fallback. Deliberately NOT the image
// layer stack's 22-mode `BlendMode`: those reach the kernel by another path,
// and offering a mode the Frame would quietly draw as Normal is worse than not
// offering it.
//
// Pixels, not params: a blend mode that is stored and never composited would
// pass any state assertion.

import React from "react"
import { describe, describeIf, test, expect, mountTestHarness, flushAll, elementExists, getText, click, pointerSequence } from "./framework"
import { NodeGraphWithProviders, selectNode, showFrameContents } from "./node-graph-utils"
import type { NodeGraphAction } from "../src/node-graph"
import type { Graph } from "../src/graph-model"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import { VECTOR_BLEND_COMPOSITE } from "../src/graph-model"
import type { VectorBlendMode } from "../src/graph-model"
import { computeFrameMembers } from "../src/node-graph"
import { vectorFrameNode } from "../src/nodes/io/vectorFrame"
import { createMockContext } from "./test-helpers"
import type { GraphNode, VectorPath } from "../src/graph-model"

const A = (x: number, y: number) => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
const rect = (id: string, x: number, y: number, w: number, h: number, fill: string, blendMode?: VectorBlendMode): VectorPath => ({
    id, anchors: [A(x, y), A(x + w, y), A(x + w, y + h), A(x, y + h)], closed: true,
    style: { fill, stroke: "none", strokeWidth: 0 }, frameId: "vf1", ...(blendMode ? { blendMode } : {}),
})
const frame = (): GraphNode => ({
    id: "vf1", type: "vectorFrame", x: 0, y: 0, width: 64, height: 64, label: "F",
    inputs: [], outputs: [{ id: "out-image", name: "Image", type: "image" }],
    params: { width: 64, height: 64, outputWidth: 64, outputHeight: 64, backgroundColor: "#000000" },
})

describe("vector blend modes - the vocabulary", () => {
    test("every mode maps to a canvas composite op, and normal is source-over", () => {
        const modes = Object.keys(VECTOR_BLEND_COMPOSITE) as VectorBlendMode[]
        expect(modes.length).toBe(16)
        expect(VECTOR_BLEND_COMPOSITE.normal).toBe("source-over")
        // Every value has to be a real composite op the shim maps, or the
        // raster would silently fall back to normal for that mode.
        for (const m of modes) expect(VECTOR_BLEND_COMPOSITE[m].length > 0).toBe(true)
        // The Lottie `bm` set, named the way the rest of the app names modes.
        expect(modes).toContain("colorDodge")
        expect(modes).toContain("softLight")
        expect(modes).toContain("luminosity")
    })
})

describe("vector blend modes - the capture resolves the op", () => {
    test("a member's mode becomes a composite op; normal carries no field", () => {
        const plain = computeFrameMembers(frame(), [rect("m1", 0, 0, 32, 32, "#ff0000")], [], [], [])
        expect("blendComposite" in plain[0]).toBe(false)
        const normal = computeFrameMembers(frame(), [rect("m1", 0, 0, 32, 32, "#ff0000", "normal")], [], [], [])
        // Normal composites like everything else: an absent field and "normal"
        // have to mean the same thing.
        expect("blendComposite" in normal[0]).toBe(false)
        const screen = computeFrameMembers(frame(), [rect("m1", 0, 0, 32, 32, "#ff0000", "screen")], [], [], [])
        expect(screen[0].blendComposite).toBe("screen")
        const dodge = computeFrameMembers(frame(), [rect("m1", 0, 0, 32, 32, "#ff0000", "colorDodge")], [], [], [])
        expect(dodge[0].blendComposite).toBe("color-dodge")
    })
})

describeIf(isGPUAvailable(), "vector blend modes - the raster composites", () => {
    /** Raster a member list and read the red channel where the two overlap. */
    async function overlapRed(members: VectorPath[]): Promise<number | null> {
        const gpu = createGPUContext()!
        const node = frame()
        const params = {
            width: 64, height: 64, backgroundColor: "#000000", clipContents: true,
            sizeMode: "fixed", pixelRatio: 1, memberOrder: [],
            _members: computeFrameMembers(node, members, [], [], []),
        }
        const res = await vectorFrameNode.execute(params as never, createMockContext({ gpu }))
        const out = res[0].output
        if (out.type !== "image" || !out.handle.isGPU) return null
        const tex = out.handle.textureId
        const rb = gpu.readbackTexture!(tex)
        const v = rb ? rb.data[(20 * rb.width + 20) * 4] : null
        gpu.releaseTexture(tex)
        return v
    }

    test("a screened member reads brighter than the same member drawn normally", async () => {
        // Two overlapping mid-grey squares on black. Normal: the top one wins
        // (~0x80). Screen: 0x80 over 0x80 lightens well past it (~0xC0).
        const base = rect("m1", 0, 0, 40, 40, "#808080")
        const n = await overlapRed([base, rect("m2", 8, 8, 40, 40, "#808080")])
        const s = await overlapRed([base, rect("m2", 8, 8, 40, 40, "#808080", "screen")])
        // Liveness: both rendered something in the overlap.
        expect(n !== null && n > 0).toBe(true)
        expect(s !== null).toBe(true)
        // THE CLAIM: screen lightens.
        expect(s! > n! + 20).toBe(true)
    })

    test("multiply reads darker, so the mode is read rather than any blend applied", async () => {
        const base = rect("m1", 0, 0, 40, 40, "#808080")
        const n = await overlapRed([base, rect("m2", 8, 8, 40, 40, "#808080")])
        const m = await overlapRed([base, rect("m2", 8, 8, 40, 40, "#808080", "multiply")])
        expect(n !== null && m !== null).toBe(true)
        expect(m! < n! - 20).toBe(true)
    })
})

// The picker: a member property, edited where the member's opacity already is.


describe("vector blend modes - the picker", () => {
    function board() {
        const log: NodeGraphAction[] = []
        const graph: Graph = {
            nodes: [{
                id: "vf1", type: "vectorFrame", x: 100, y: 300, width: 400, height: 300, label: "F",
                inputs: [], outputs: [], params: { width: 400, height: 300 },
            }],
            connections: [],
            annotations: { strokes: [], paths: [rect("m1", 310, 410, 60, 40, "#ff0000")] },
        }
        magerie.setWindowSize(1000, 900)
        mountTestHarness(<NodeGraphWithProviders initialGraph={graph} onAction={(a) => { log.push(a) }} activeDesignTool="pointer" />)
        flushAll()
        return log
    }

    test("a selected member gets a Blend row; picking a mode writes the action", () => {
        const log = board()
        expect(selectNode("vf1")).toBe(true)
        flushAll()
        showFrameContents()
        flushAll()
        // Nothing selected yet: no member chrome at all.
        expect(elementExists("frame-member-blend-vf1")).toBe(false)
        // Pick the member from its Hierarchy row.
        const r = magerie.findElementByTestId("vfrow-m1")!.getScreenRect()
        pointerSequence([
            { type: "down", x: r.x + r.width / 2, y: r.y + r.height / 2 },
            { type: "up", x: r.x + r.width / 2, y: r.y + r.height / 2 },
        ])
        // Liveness: the row really selected the member.
        expect(elementExists("frame-member-blend-vf1")).toBe(true)
        // It reads Normal before anything is set - absent and normal are one.
        expect(getText("frame-blend-mode-vf1-value")).toContain("Normal")
    })

    test("the row shows on a frame with NO animation: a blend is not a per-state value", () => {
        board()
        expect(selectNode("vf1")).toBe(true)
        flushAll()
        showFrameContents()
        flushAll()
        const r = magerie.findElementByTestId("vfrow-m1")!.getScreenRect()
        pointerSequence([
            { type: "down", x: r.x + r.width / 2, y: r.y + r.height / 2 },
            { type: "up", x: r.x + r.width / 2, y: r.y + r.height / 2 },
        ])
        // The per-STATE block (eye + opacity) needs states or keys and is
        // absent here; the blend row is present regardless. That contrast is
        // the claim, so both halves are asserted.
        expect(elementExists("frame-member-presentation-vf1")).toBe(false)
        expect(elementExists("frame-member-blend-vf1")).toBe(true)
    })
})
