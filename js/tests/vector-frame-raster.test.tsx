// Vector Frame Raster Output Tests (Phase 5)
// - computeFrameMembers: filter-by-frameId + world->frame-local conversion (the
//   transient `_members` the pipeline injects into the frame node).
// - execute(): rasterizes injected members into the output texture at Size
//   (real GPU), and emits a transparent texture when empty.

import { describe, describeIf, test, beforeEach, expect, assertGPUPixel } from "./framework"
import { createGPUContext, isGPUAvailable, type GPUContext } from "../src/pipeline"
import { computeFrameMembers } from "../src/node-graph"
import { vectorFrameNode } from "../src/nodes/io/vectorFrame"
import type { VectorPath, VectorPathStyle } from "../src/graph-model"
import { createMockContext } from "./test-helpers"

const STYLE: VectorPathStyle = { fill: "#ff8800", stroke: "none", strokeWidth: 0 }

// computeFrameMembers (pure)

describe("vectorFrame raster - computeFrameMembers", () => {
    test("filters by frameId and converts anchors to frame-local", () => {
        const frame = { id: "vf1", x: 100, y: 100 }
        const paths: VectorPath[] = [
            { id: "m1", anchors: [{ x: 150, y: 130, inDx: 0, inDy: 0, outDx: 5, outDy: -3 }], closed: false, style: STYLE, frameId: "vf1" },
            { id: "w1", anchors: [{ x: 600, y: 600, inDx: 0, inDy: 0, outDx: 0, outDy: 0 }], closed: false, style: STYLE },
            { id: "m2", anchors: [{ x: 100, y: 100, inDx: 0, inDy: 0, outDx: 0, outDy: 0 }], closed: true, style: STYLE, frameId: "vf1" },
        ]
        const members = computeFrameMembers(frame, paths)
        expect(members).toHaveLength(2) // m1, m2 (not the wild w1)
        // m1: world (150,130) -> local (50,30); relative handles preserved.
        expect(members[0].anchors[0].x).toBe(50)
        expect(members[0].anchors[0].y).toBe(30)
        expect(members[0].anchors[0].outDx).toBe(5)
        expect(members[0].anchors[0].outDy).toBe(-3)
        // m2 at the frame origin -> local (0,0); order preserved (document order).
        expect(members[1].anchors[0].x).toBe(0)
        expect(members[1].anchors[0].y).toBe(0)
        expect(members[1].closed).toBe(true)
    })

    test("no members -> empty list", () => {
        const frame = { id: "vf1", x: 0, y: 0 }
        expect(computeFrameMembers(frame, [])).toHaveLength(0)
    })
})

// execute() rasterizes members (real GPU)

describeIf(isGPUAvailable(), "vectorFrame raster - execute rasterizes members", () => {
    let gpu: GPUContext
    beforeEach(() => { gpu = createGPUContext()! })

    test("a filled member renders into the output at Size", async () => {
        const ctx = createMockContext({ gpu })
        // A filled triangle in frame-local coords (straight segments: zero handles).
        const member = {
            anchors: [
                { x: 8, y: 8, inDx: 0, inDy: 0, outDx: 0, outDy: 0 },
                { x: 56, y: 8, inDx: 0, inDy: 0, outDx: 0, outDy: 0 },
                { x: 32, y: 56, inDx: 0, inDy: 0, outDx: 0, outDy: 0 },
            ],
            closed: true,
            style: { fill: "#ff8800", stroke: "none", strokeWidth: 0 },
        }
        // Transparent fill so the assertions isolate the member.
        const params = { width: 64, height: 64, backgroundColor: "transparent", clipContents: true, sizeMode: "fixed", pixelRatio: 1, memberOrder: [], _members: [member] }
        const result = await vectorFrameNode.execute(params as never, ctx)

        expect(result[0].output.type).toBe("image")
        if (result[0].output.type !== "image") return
        const tex = result[0].output.handle.textureId
        expect(result[0].output.handle.width).toBe(64)
        assertGPUPixel(tex, 32, 20, { r: 255, g: 136, b: 0, a: 255 }, 16) // inside the triangle
        assertGPUPixel(tex, 4, 60, { r: 0, g: 0, b: 0, a: 0 }, 16)        // outside -> transparent
        gpu.releaseTexture(tex)
    })

    test("background fill renders when there are no members", async () => {
        const ctx = createMockContext({ gpu })
        const params = { width: 32, height: 32, backgroundColor: "#ff0000", pixelRatio: 1, _members: [] }
        const result = await vectorFrameNode.execute(params as never, ctx)
        expect(result[0].output.type).toBe("image")
        if (result[0].output.type !== "image") return
        const tex = result[0].output.handle.textureId
        assertGPUPixel(tex, 16, 16, { r: 255, g: 0, b: 0, a: 255 }, 8) // opaque red fill
        gpu.releaseTexture(tex)
    })

    test("transparent backgroundColor yields a transparent canvas", async () => {
        const ctx = createMockContext({ gpu })
        const params = { width: 32, height: 32, backgroundColor: "transparent", pixelRatio: 1, _members: [] }
        const result = await vectorFrameNode.execute(params as never, ctx)
        expect(result[0].output.type).toBe("image")
        if (result[0].output.type !== "image") return
        const tex = result[0].output.handle.textureId
        assertGPUPixel(tex, 16, 16, { r: 0, g: 0, b: 0, a: 0 }, 8)
        gpu.releaseTexture(tex)
    })
})
