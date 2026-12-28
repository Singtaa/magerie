// Compound paths + the native vector raster (#619 / #620).
//
// Pure half: contourRanges / vectorPathToSvgPath / flattenVectorPathContours
// / pathToFillOps on a path with `newSubpath` breaks.
//
// GPU half: magerie.gpu.renderVectorPathsToTexture (CoreGraphics on Mac,
// Direct2D on Windows per #625) pins even-odd holes, nonzero fill, dashed
// strokes, the transform, and opacity; then the Frame executor's native run
// batching: a compound member keeps its hole in `out-image`, and a frame of
// several hundred members rasters in ONE native call, not one per member.

import { describe, describeIf, test, expect, beforeEach, skip, missing, assertGPUPixel } from "./framework"
import { contourRanges, vectorPathToSvgPath, flattenVectorPathContours, flattenVectorPath, pathToFillOps } from "../src/vector"
import type { VectorPath, VectorAnchor } from "../src/graph-model"
import { paintToSolid } from "../src/graph-model"
import { computeFrameMembers } from "../src/node-graph"
import { vectorFrameNode, paintMember } from "../src/nodes/io/vectorFrame"
import { CanvasRenderingContext2D } from "../src/canvas2d"
import { createGPUContext, isGPUAvailable, type GPUContext } from "../src/pipeline"
import { createMockContext } from "./test-helpers"

const a = (x: number, y: number, newSubpath = false): VectorAnchor =>
    ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0, ...(newSubpath ? { newSubpath: true } : {}) })

/** A 100x100 square with a 50x50 square hole, both contours in the same winding. */
function ring(fillRule: "nonzero" | "evenodd", ox = 0, oy = 0): VectorPath {
    return {
        id: "ring",
        anchors: [
            a(ox, oy), a(ox + 100, oy), a(ox + 100, oy + 100), a(ox, oy + 100),
            a(ox + 25, oy + 25, true), a(ox + 75, oy + 25), a(ox + 75, oy + 75), a(ox + 25, oy + 75),
        ],
        closed: true,
        style: { fill: "#ff0000", stroke: "none", strokeWidth: 0, fillRule },
    }
}

describe("compound paths - pure helpers", () => {
    test("contourRanges splits on newSubpath and ignores a flag on the first anchor", () => {
        expect(contourRanges(ring("evenodd").anchors)).toEqual([[0, 3], [4, 7]])
        expect(contourRanges([a(0, 0, true), a(1, 1)])).toEqual([[0, 1]])
        expect(contourRanges([])).toEqual([])
    })

    test("the d-string emits one M per contour and closes each", () => {
        const d = vectorPathToSvgPath(ring("evenodd"))
        expect((d.match(/M /g) ?? []).length).toBe(2)
        expect((d.match(/Z/g) ?? []).length).toBe(2)
        // Single-contour paths emit exactly what they did before (#350).
        const single = vectorPathToSvgPath({ ...ring("evenodd"), anchors: ring("evenodd").anchors.slice(0, 4) })
        expect(single.startsWith("M 0 0 C ")).toBe(true)
        expect((single.match(/Z/g) ?? []).length).toBe(1)
    })

    test("flattening keeps contours apart; the concatenation has no bridge segment", () => {
        const polys = flattenVectorPathContours(ring("evenodd"), 4)
        expect(polys).toHaveLength(2)
        for (const p of polys[1]) {
            expect(p.x >= 25 && p.x <= 75 && p.y >= 25 && p.y <= 75).toBe(true)
        }
        const flat = flattenVectorPath(ring("evenodd"), 4)
        expect(flat.length).toBe(polys[0].length + polys[1].length)
    })

    test("bake ops: even-odd contours xor, nonzero contours union", () => {
        const eo = pathToFillOps(ring("evenodd"), 4)
        expect(eo.map(o => o.type)).toEqual(["replace", "xor"])
        const nz = pathToFillOps(ring("nonzero"), 4)
        expect(nz.map(o => o.type)).toEqual(["replace", "union"])
    })
})

describe("mask rasterizer - xor op is exact even-odd (#620)", () => {
    test("replace + xor of a nested square leaves the hole empty; a third nested contour fills it again", () => {
        const sq = (x0: number, y0: number, x1: number, y1: number) => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }]
        const bytes = magerie.lasso.rasterizeOpsToMask([
            { type: "replace", polygon: sq(0, 0, 100, 100) },
            { type: "xor", polygon: sq(25, 25, 75, 75) },
            { type: "xor", polygon: sq(40, 40, 60, 60) },
        ], 0, 0, 1, 100, 100)
        const at = (x: number, y: number) => bytes[y * 100 + x]
        expect(at(10, 10)).toBe(255)   // outer ring
        expect(at(30, 30)).toBe(0)     // hole
        expect(at(50, 50)).toBe(255)   // island inside the hole (odd parity again)
    })
})

describeIf(isGPUAvailable(), "canvas2d shim - fill(evenodd) keeps holes (#620 Windows fallback route)", () => {
    let gpu: GPUContext
    beforeEach(() => { gpu = createGPUContext()! })
    test("paintMember of a compound even-odd member through the shim leaves the centre transparent", () => {
        const target = gpu.createBlankTexture(100, 100, 0, 0, 0, 0)!
        const ctx = new CanvasRenderingContext2D(gpu, { outputTextureId: target, width: 100, height: 100 })
        const r = ring("evenodd")
        // The executor takes FLAT paints (#639 A1) - the graph->pipeline sync
        // flattens; here the fixture does the same one step.
        const style = { ...r.style, fill: paintToSolid(r.style.fill), stroke: paintToSolid(r.style.stroke) }
        paintMember(ctx, { id: r.id, anchors: r.anchors, closed: true, style })
        const tex = ctx.getTextureId()
        assertGPUPixel(tex, 10, 10, { r: 255, g: 0, b: 0, a: 255 }, 8)
        assertGPUPixel(tex, 50, 50, { r: 0, g: 0, b: 0, a: 0 }, 8)
        gpu.releaseTexture(tex)
    })
})

describeIf(isGPUAvailable(), "native vector raster - gpu.renderVectorPathsToTexture", () => {
    let gpu: GPUContext
    beforeEach(() => { gpu = createGPUContext()! })

    test("even-odd leaves the hole transparent; nonzero fills it", () => {
        const eo = gpu.renderVectorPathsToTexture!([{ d: vectorPathToSvgPath(ring("evenodd")), fill: { r: 1, g: 0, b: 0, a: 1 }, fillRule: "evenodd" }], 100, 100, 1)
        expect(eo).toBeTruthy()
        assertGPUPixel(eo!.textureId, 10, 10, { r: 255, g: 0, b: 0, a: 255 }, 8)
        assertGPUPixel(eo!.textureId, 50, 50, { r: 0, g: 0, b: 0, a: 0 }, 8)
        gpu.releaseTexture(eo!.textureId)
        const nz = gpu.renderVectorPathsToTexture!([{ d: vectorPathToSvgPath(ring("nonzero")), fill: { r: 1, g: 0, b: 0, a: 1 } }], 100, 100, 1)
        expect(nz).toBeTruthy()
        assertGPUPixel(nz!.textureId, 50, 50, { r: 255, g: 0, b: 0, a: 255 }, 8)
        gpu.releaseTexture(nz!.textureId)
    })

    test("scale, transform, opacity and a dashed stroke", () => {
        // A 10x10 user-unit square at scale 4 with translate(5,5): pixels 20..60.
        const sq = "M 0 0 L 10 0 L 10 10 L 0 10 Z"
        const t = gpu.renderVectorPathsToTexture!([{ d: sq, fill: { r: 0, g: 0, b: 1, a: 1 }, transform: [1, 0, 0, 1, 5, 5], opacity: 0.5 }], 80, 80, 4)
        expect(t).toBeTruthy()
        assertGPUPixel(t!.textureId, 40, 40, { r: 0, g: 0, b: 128, a: 128 }, 12) // premultiplied half-alpha blue
        assertGPUPixel(t!.textureId, 10, 10, { r: 0, g: 0, b: 0, a: 0 }, 4)
        gpu.releaseTexture(t!.textureId)
        // Dashed horizontal stroke: 20 on / 20 off along y = 10, width 8.
        const dash = gpu.renderVectorPathsToTexture!([{ d: "M 0 10 L 100 10", stroke: { r: 0, g: 1, b: 0, a: 1 }, strokeWidth: 8, strokeCap: "butt", strokeDash: [20, 20] }], 100, 20, 1)
        expect(dash).toBeTruthy()
        assertGPUPixel(dash!.textureId, 10, 10, { r: 0, g: 255, b: 0, a: 255 }, 8)
        assertGPUPixel(dash!.textureId, 30, 10, { r: 0, g: 0, b: 0, a: 0 }, 8)
        gpu.releaseTexture(dash!.textureId)
    })
})

describeIf(isGPUAvailable(), "vectorFrame raster - native run batching", () => {
    let gpu: GPUContext
    beforeEach(() => { gpu = createGPUContext()! })

    test("a compound even-odd member keeps its hole in out-image", async () => {
        const frame = { id: "vf1", x: 0, y: 0 }
        const members = computeFrameMembers(frame, [{ ...ring("evenodd"), frameId: "vf1" }])
        expect(members).toHaveLength(1)
        const ctx = createMockContext({ gpu })
        const params = { width: 100, height: 100, backgroundColor: "#ffffff", clipContents: true, pixelRatio: 1, _members: members }
        const result = await vectorFrameNode.execute(params as never, ctx)
        expect(result[0].output.type).toBe("image")
        if (result[0].output.type !== "image") return
        const handle = result[0].output.handle as { textureId: string }
        assertGPUPixel(handle.textureId, 10, 10, { r: 255, g: 0, b: 0, a: 255 }, 8)
        // The hole shows the frame background, not the fill. (Canvas2d
        // fallback platforms fill it red until #625: skip the pin there.)
        if (typeof magerie.gpu?.renderVectorPathsToTexture === "function") {
            assertGPUPixel(handle.textureId, 50, 50, { r: 255, g: 255, b: 255, a: 255 }, 8)
        }
        gpu.releaseTexture(handle.textureId)
    })

    test("z-order: a vector run, an image-free later member, all in list order", async () => {
        // Two overlapping members: red square then blue square on top.
        const red: VectorPath = { id: "r", anchors: [a(0, 0), a(60, 0), a(60, 60), a(0, 60)], closed: true, style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId: "vf1" }
        const blue: VectorPath = { id: "b", anchors: [a(30, 30), a(90, 30), a(90, 90), a(30, 90)], closed: true, style: { fill: "#0000ff", stroke: "none", strokeWidth: 0 }, frameId: "vf1" }
        const members = computeFrameMembers({ id: "vf1", x: 0, y: 0 }, [red, blue])
        const ctx = createMockContext({ gpu })
        const params = { width: 100, height: 100, backgroundColor: "#ffffff", pixelRatio: 1, _members: members }
        const result = await vectorFrameNode.execute(params as never, ctx)
        expect(result[0].output.type).toBe("image")
        if (result[0].output.type !== "image") return
        const handle = result[0].output.handle as { textureId: string }
        assertGPUPixel(handle.textureId, 10, 10, { r: 255, g: 0, b: 0, a: 255 }, 8)
        assertGPUPixel(handle.textureId, 45, 45, { r: 0, g: 0, b: 255, a: 255 }, 8)  // overlap: blue wins
        assertGPUPixel(handle.textureId, 80, 80, { r: 0, g: 0, b: 255, a: 255 }, 8)
        gpu.releaseTexture(handle.textureId)
    })

    test("several hundred members raster in one native call", async () => {
        if (typeof magerie.gpu?.renderVectorPathsToTexture !== "function") return skip(missing("gpu"))
        const paths: VectorPath[] = []
        for (let i = 0; i < 400; i++) {
            const x = (i % 20) * 50, y = Math.floor(i / 20) * 50
            paths.push({ id: `p${i}`, anchors: [a(x, y), a(x + 40, y), a(x + 40, y + 40), a(x, y + 40)], closed: true,
                style: { fill: "#00ff00", stroke: "#000000", strokeWidth: 2 }, frameId: "vf1" })
        }
        const members = computeFrameMembers({ id: "vf1", x: 0, y: 0 }, paths)
        // Count the WORK, not the wall clock (#691). The shim route measured
        // 8.5 s for 351 members at this size (#619) because it pays one CPU
        // mask round trip per member; the native route is one raster for the
        // whole run. A fallback to the shim reads 0 native calls, a run broken
        // per member reads 400: both fail here, under any load.
        const rasterPathCounts: number[] = []
        const counted: GPUContext = {
            ...gpu,
            renderVectorPathsToTexture: (specs, w, h, scale) => {
                rasterPathCounts.push(specs.length)
                return gpu.renderVectorPathsToTexture!(specs, w, h, scale)
            },
        }
        const ctx = createMockContext({ gpu: counted })
        const params = { width: 1000, height: 1000, backgroundColor: "#ffffff", pixelRatio: 2, _members: members }
        const result = await vectorFrameNode.execute(params as never, ctx)
        expect(result[0].output.type).toBe("image")
        if (result[0].output.type !== "image") return
        const handle = result[0].output.handle as { textureId: string }
        assertGPUPixel(handle.textureId, 40, 40, { r: 0, g: 255, b: 0, a: 255 }, 8)
        gpu.releaseTexture(handle.textureId)
        expect(rasterPathCounts).toEqual([400])
    })
})
