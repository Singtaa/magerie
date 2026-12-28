// Gradient paints, rendered (#639 phase A2 + A4).
//
// Pure half: paintToRamp / paintToImageGradient - the one conversion from a
// VectorGradientPaint to the flat [pos, r, g, b, a] array BOTH renderers take.
//
// Raster half (GPU-gated): gpu.renderVectorPathsToTexture draws the ramp
// clipped to the path, in the batch, over the path's own paint box - and a
// Frame member with a gradient fill comes out of the executor as a gradient.

import React from "react"
import { describe, describeIf, test, expect, beforeEach, skip, mountTestHarness, flushAll, expectElement, getRect, missing, assertGPUPixel } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { paintToRamp, paintToImageGradient, vectorPathToSvgPath } from "../src/vector"
import type { VectorPath, VectorAnchor, VectorGradientPaint, Graph } from "../src/graph-model"
import { computeFrameMembers, buildFrameRenderLists } from "../src/node-graph"
import { vectorFrameNode } from "../src/nodes/io/vectorFrame"
import { createGPUContext, isGPUAvailable, type GPUContext } from "../src/pipeline"
import { createMockContext } from "./test-helpers"

const a = (x: number, y: number): VectorAnchor => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })

const REDBLUE: VectorGradientPaint = {
    kind: "linear",
    stops: [{ position: 0, color: "#ff0000" }, { position: 1, color: "#0000ff" }],
    angle: 0,
}

/** A 100x100 square at (ox, oy) painted with `paint`. */
const square = (paint: VectorGradientPaint | string, ox = 0, oy = 0): VectorPath => ({
    id: "sq",
    anchors: [a(ox, oy), a(ox + 100, oy), a(ox + 100, oy + 100), a(ox, oy + 100)],
    closed: true,
    style: { fill: paint, stroke: "none", strokeWidth: 0 },
})

describe("gradient ramp - the one conversion", () => {
    test("a solid paint has no ramp; a gradient flattens into [pos, r, g, b, a]", () => {
        expect(paintToRamp("#ff0000")).toBe(undefined)
        expect(paintToRamp(undefined)).toBe(undefined)
        const ramp = paintToRamp(REDBLUE)!
        expect(ramp.type).toBe(0)
        expect(ramp.stops).toEqual([0, 1, 0, 0, 1, 1, 0, 0, 1, 1])
    })

    test("a stop's alpha multiplies its colour's own alpha (Lottie's separate ramp)", () => {
        const ramp = paintToRamp({
            kind: "linear",
            stops: [{ position: 0, color: "#ff000080", alpha: 0.5 }, { position: 1, color: "#0000ff" }],
        })!
        // 0x80 / 255 = 0.502..., halved by the alpha ramp.
        expect(Math.abs(ramp.stops[4] - 0.2510) < 0.001).toBe(true)
        expect(ramp.stops[9]).toBe(1)
    })

    test("radial carries its centre, linear its angle, and the stop cap is the kernel's 16", () => {
        const radial = paintToRamp({ kind: "radial", stops: REDBLUE.stops, center: { x: 0.25, y: 0.75 } })!
        expect(radial.type).toBe(1)
        expect(radial.centerX).toBe(0.25)
        expect(radial.centerY).toBe(0.75)
        expect(radial.angle).toBe(undefined)
        const angled = paintToRamp({ ...REDBLUE, angle: Math.PI / 2 })!
        expect(angled.angle).toBe(Math.PI / 2)
        const many = paintToRamp({
            kind: "linear",
            stops: Array.from({ length: 20 }, (_, i) => ({ position: i / 19, color: "#ffffff" })),
        })!
        expect(many.stops.length).toBe(16 * 5)
    })

    test("the <Image gradient> form is the same ramp, in the prop's vocabulary", () => {
        const g = paintToImageGradient({ ...REDBLUE, angle: Math.PI / 2 }, 40, 20)!
        expect(g.type).toBe("linear")
        expect(g.width).toBe(40)
        expect(g.height).toBe(20)
        // The prop is DEGREES where the model and the kernel are radians.
        expect(Math.abs(g.angle - 90) < 1e-6).toBe(true)
        expect(g.stops).toEqual(paintToRamp(REDBLUE)!.stops)
        // A degenerate box has no gradient to draw.
        expect(paintToImageGradient(REDBLUE, 0, 20)).toBe(undefined)
        expect(paintToImageGradient("#ff0000", 40, 20)).toBe(undefined)
    })
})

describeIf(isGPUAvailable(), "gradient paints - the native raster", () => {
    let gpu: GPUContext
    beforeEach(() => { gpu = createGPUContext()! })
    const hasOp = () => typeof magerie.gpu?.renderVectorPathsToTexture === "function"

    test("a linear fill ramps across the path's paint box, clipped to the path", () => {
        if (!hasOp()) return skip(missing("native-vector-raster"))
        const t = gpu.renderVectorPathsToTexture!([{
            d: vectorPathToSvgPath(square(REDBLUE)),
            fill: { r: 1, g: 0, b: 0, a: 1 },
            fillGradient: paintToRamp(REDBLUE),
            paintBounds: [0, 0, 100, 100],
        }], 100, 100, 1)
        expect(t).toBeTruthy()
        // angle 0 is left-to-right: red at the left edge, blue at the right,
        // an even mix in the middle - and nothing outside the 100x100 square.
        assertGPUPixel(t!.textureId, 2, 50, { r: 250, g: 0, b: 5, a: 255 }, 12)
        assertGPUPixel(t!.textureId, 97, 50, { r: 5, g: 0, b: 250, a: 255 }, 12)
        assertGPUPixel(t!.textureId, 50, 50, { r: 127, g: 0, b: 127, a: 255 }, 12)
        gpu.releaseTexture(t!.textureId)
    })

    test("the ramp rides the paint box, not the texture", () => {
        if (!hasOp()) return skip(missing("native-vector-raster"))
        // The same square in the RIGHT half of a 200-wide raster. The ramp
        // spans the path's box, so its midpoint is at x=150, not x=100.
        const t = gpu.renderVectorPathsToTexture!([{
            d: vectorPathToSvgPath(square(REDBLUE, 100, 0)),
            fill: { r: 1, g: 0, b: 0, a: 1 },
            fillGradient: paintToRamp(REDBLUE),
            paintBounds: [100, 0, 100, 100],
        }], 200, 100, 1)
        expect(t).toBeTruthy()
        assertGPUPixel(t!.textureId, 50, 50, { r: 0, g: 0, b: 0, a: 0 }, 4)      // outside the path
        assertGPUPixel(t!.textureId, 102, 50, { r: 250, g: 0, b: 5, a: 255 }, 12)
        assertGPUPixel(t!.textureId, 150, 50, { r: 127, g: 0, b: 127, a: 255 }, 12)
        assertGPUPixel(t!.textureId, 197, 50, { r: 5, g: 0, b: 250, a: 255 }, 12)
        gpu.releaseTexture(t!.textureId)
    })

    test("a gradient STROKE paints the stroked outline and nothing else", () => {
        if (!hasOp()) return skip(missing("native-vector-raster"))
        const t = gpu.renderVectorPathsToTexture!([{
            d: "M 0 50 L 100 50",
            stroke: { r: 1, g: 0, b: 0, a: 1 },
            strokeGradient: paintToRamp(REDBLUE),
            strokeWidth: 20,
            strokeCap: "butt",
            paintBounds: [0, 40, 100, 20],
        }], 100, 100, 1)
        expect(t).toBeTruthy()
        assertGPUPixel(t!.textureId, 2, 50, { r: 250, g: 0, b: 5, a: 255 }, 12)
        assertGPUPixel(t!.textureId, 97, 50, { r: 5, g: 0, b: 250, a: 255 }, 12)
        assertGPUPixel(t!.textureId, 50, 10, { r: 0, g: 0, b: 0, a: 0 }, 4)      // above the stroke
        gpu.releaseTexture(t!.textureId)
    })

    test("a radial fill is brightest at its centre", () => {
        if (!hasOp()) return skip(missing("native-vector-raster"))
        const radial: VectorGradientPaint = { kind: "radial", stops: REDBLUE.stops }
        const t = gpu.renderVectorPathsToTexture!([{
            d: vectorPathToSvgPath(square(radial)),
            fill: { r: 1, g: 0, b: 0, a: 1 },
            fillGradient: paintToRamp(radial),
            paintBounds: [0, 0, 100, 100],
        }], 100, 100, 1)
        expect(t).toBeTruthy()
        assertGPUPixel(t!.textureId, 50, 50, { r: 250, g: 0, b: 5, a: 255 }, 12) // centre: first stop
        assertGPUPixel(t!.textureId, 2, 2, { r: 5, g: 0, b: 250, a: 255 }, 12)   // corner: last stop
        gpu.releaseTexture(t!.textureId)
    })

    test("the board's ramp and the raster's ramp are the SAME ramp, pixel for pixel", () => {
        if (!hasOp() || typeof magerie.gpu?.createGradientTexture !== "function") {
            return skip(missing("native-vector-raster", "gradient-generator"))
        }
        // THE claim phase A2 + A4 rests on, and the one thing neither side's
        // own pins can make: each asserts against its own expectations with a
        // tolerance, so a drift between the CPU port (GradientRamp.h, what the
        // raster draws) and the GPU kernel (GenerateGradientTexture, what the
        // board's <Image gradient> draws) would leave both suites green.
        //
        // Same ramp, same size, both paths, compared per pixel. The raster
        // draws it into a full-bleed rect at scale 1, so there is no resample
        // between them; the 4px inset skips the rect's antialiased edge.
        const W = 128, H = 128
        const cases: Array<{ name: string; paint: VectorGradientPaint; maxDiff: number }> = [
            { name: "linear, axis aligned", paint: REDBLUE, maxDiff: 1 },
            { name: "linear, off axis", paint: { ...REDBLUE, angle: 0.6458 }, maxDiff: 1 },
            { name: "radial", paint: { kind: "radial", stops: REDBLUE.stops }, maxDiff: 1 },
            // A translucent ramp is the one case that can quantize differently:
            // D2D's CPU fallback for GenerateGradientTexture interpolates
            // premultiplied and then UN-premultiplies for a straight upload
            // (#578), where GradientRamp.h stays premultiplied throughout.
            { name: "translucent fade", paint: { kind: "linear", stops: [{ position: 0, color: "#ffffff" }, { position: 1, color: "#ffffff", alpha: 0 }] }, maxDiff: 2 },
        ]
        for (const c of cases) {
            const ramp = paintToRamp(c.paint)!
            const boardId = magerie.gpu.createGradientTexture(W, H, ramp.type, ramp.angle ?? 0, ramp.centerX ?? 0.5, ramp.centerY ?? 0.5, ramp.stops)
            const rast = gpu.renderVectorPathsToTexture!([{
                d: `M 0 0 L ${W} 0 L ${W} ${H} L 0 ${H} Z`,
                fill: { r: 1, g: 0, b: 0, a: 1 },
                fillGradient: ramp,
                paintBounds: [0, 0, W, H],
            }], W, H, 1)!
            const board = gpu.readbackTexture(boardId)!
            const raster = gpu.readbackTexture(rast.textureId)!
            let maxD = 0
            for (let y = 4; y < H - 4; y++) {
                for (let x = 4; x < W - 4; x++) {
                    const i = (y * W + x) * 4
                    for (let ch = 0; ch < 4; ch++) {
                        const d = Math.abs(board.data[i + ch] - raster.data[i + ch])
                        if (d > maxD) maxD = d
                    }
                }
            }
            gpu.releaseTexture(boardId)
            gpu.releaseTexture(rast.textureId)
            // Measured on Mac 2026-09-13: max 1, mean 0.25 on the three opaque
            // cases and mean 0.49 on the fade - last-bit float rounding, not a
            // difference in the maths. A real drift (a dropped pixel-centre
            // offset, a straight-space lerp, a wrong radial t) is tens of levels.
            expect(`${c.name}: max diff ${maxD}`).toBe(`${c.name}: max diff ${Math.min(maxD, c.maxDiff)}`)
        }
    })

    test("a Frame member with a gradient fill comes out of the executor as a gradient", async () => {
        const path: VectorPath = { ...square(REDBLUE, 10, 10), frameId: "vf1" }
        const members = computeFrameMembers({ id: "vf1", x: 0, y: 0 }, [path])
        expect(members).toHaveLength(1)
        // The capture flattens the colour AND carries the ramp + the base box.
        expect(members[0].style.fill).toBe("#ff0000")
        expect(members[0].style.fillGradient?.type).toBe(0)
        expect(members[0].bounds).toEqual({ x: 10, y: 10, width: 100, height: 100 })

        if (!hasOp()) return skip(missing("native-vector-raster"))
        const ctx = createMockContext({ gpu })
        const params = { width: 120, height: 120, backgroundColor: "#ffffff", pixelRatio: 1, _members: members }
        const result = await vectorFrameNode.execute(params as never, ctx)
        expect(result[0].output.type).toBe("image")
        if (result[0].output.type !== "image") return
        const handle = result[0].output.handle as { textureId: string }
        assertGPUPixel(handle.textureId, 12, 60, { r: 250, g: 0, b: 5, a: 255 }, 14)
        assertGPUPixel(handle.textureId, 107, 60, { r: 5, g: 0, b: 250, a: 255 }, 14)
        assertGPUPixel(handle.textureId, 5, 5, { r: 255, g: 255, b: 255, a: 255 }, 8)   // frame background
        gpu.releaseTexture(handle.textureId)
    })
})

describe("gradient paints - the board", () => {
    /** The render list is what the board mounts from - and what the native
     *  playback lane rewrites - so the pins that do not need a GPU live here. */
    const listFor = (paint: VectorGradientPaint | string, style?: Partial<VectorPath["style"]>) =>
        buildFrameRenderLists({ paths: [{ ...square(paint, 200, 200), id: "gp1", ...(style ? { style: { ...square(paint).style, ...style } } : {}) }] })

    test("a gradient blanks the <Path>'s colour - the ramp beside it is what draws it", () => {
        const item = listFor(REDBLUE).flat[0]
        if (!("path" in item)) throw new Error("expected a path item")
        // The flattened colour left here would simply HIDE the ramp, which
        // paints UNDER the <Path> so its stroke can stay on top.
        expect(item.path.style.fill).toBe("none")
        expect(item.path.grad?.fill?.stops).toEqual([0, 1, 0, 0, 1, 1, 0, 0, 1, 1])
        // A solid paint is untouched and carries no gradient block at all.
        const solid = listFor("#ff0000").flat[0]
        if (!("path" in solid)) throw new Error("expected a path item")
        expect(solid.path.style.fill).toBe("#ff0000")
        expect(solid.path.grad).toBe(undefined)
    })

    test("the paint box is the path's own bbox, grown by half a GRADIENT stroke", () => {
        const fill = listFor(REDBLUE).flat[0]
        if (!("path" in fill)) throw new Error("expected a path item")
        expect(fill.path.grad?.box).toEqual({ x: 200, y: 200, width: 100, height: 100 })
        // A gradient STROKE lies half outside the fill bbox; a ramp that
        // stopped at the bbox would clip it.
        const stroked = buildFrameRenderLists({ paths: [{ ...square("none", 200, 200), id: "gp1", style: { fill: "none", stroke: REDBLUE, strokeWidth: 20 } }] }).flat[0]
        if (!("path" in stroked)) throw new Error("expected a path item")
        expect(stroked.path.style.stroke).toBe("none")
        expect(stroked.path.grad?.box).toEqual({ x: 190, y: 190, width: 120, height: 120 })
        // A SOLID stroke does not grow it: only the ramp needs the room.
        const solidStroke = buildFrameRenderLists({ paths: [{ ...square(REDBLUE, 200, 200), id: "gp1", style: { fill: REDBLUE, stroke: "#000000", strokeWidth: 20 } }] }).flat[0]
        if (!("path" in solidStroke)) throw new Error("expected a path item")
        expect(solidStroke.path.grad?.box).toEqual({ x: 200, y: 200, width: 100, height: 100 })
    })

    /** The board draws the ramp as an <Image gradient> inside a View masked by
     *  the path's own coverage. Without a GPU there is no coverage texture and
     *  the ramp does not mount - the pins that need one say so. */
    const graph = (paint: VectorGradientPaint | string): Graph => ({
        nodes: [], connections: [],
        annotations: { paths: [{ ...square(paint, 200, 200), id: "gp1" }], strokes: [] },
    })
    const mount = (g: Graph) => {
        magerie.setWindowSize(900, 700)
        mountTestHarness(<NodeGraphTestWrapper initialGraph={g} activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale: 1 }} />)
        flushAll()
    }

    test("the ramp mounts over the path's paint box, masked by its coverage", () => {
        if (typeof magerie.gpu?.renderVectorPathsToTexture !== "function") return skip(missing("native-vector-raster"))
        mount(graph(REDBLUE))
        // World-space chrome always reads as occluded by the world container,
        // so the pin is geometry: the ramp mounts over the path's paint box.
        expectElement("vector-path-ramp-fill-gp1").toHaveNonZeroSize()
        // The square is at (200, 200), 100x100.
        const rect = getRect("vector-path-ramp-fill-gp1")!
        expect(Math.abs(rect.width - 100) < 2).toBe(true)
        expect(Math.abs(rect.height - 100) < 2).toBe(true)
        // The ramp really RAMPS on screen: red at the box's left edge, blue at
        // its right. A flat <Path> fill would read the same colour at both.
        magerie.forceRender()
        const left = magerie.readPixel(Math.round(rect.x + 4), Math.round(rect.y + rect.height / 2))
        const right = magerie.readPixel(Math.round(rect.x + rect.width - 4), Math.round(rect.y + rect.height / 2))
        expect(!!left && left.r > 180 && left.b < 80).toBe(true)
        expect(!!right && right.b > 180 && right.r < 80).toBe(true)
    })

    test("a solid paint mounts no ramp at all", () => {
        mount(graph(REDBLUE))
        // Liveness: the gradient case DID mount one, so the absence below is
        // the solid paint's doing and not a harness that never rendered.
        if (typeof magerie.gpu?.renderVectorPathsToTexture !== "function") return skip(missing("native-vector-raster"))
        expectElement("vector-path-ramp-fill-gp1").toHaveNonZeroSize()
        mount(graph("#ff0000"))
        expect(!!magerie.findElementByTestId("vector-path-ramp-fill-gp1")).toBe(false)
    })

    test("a gradient STROKE grows the paint box by half the stroke, and rides over the path", () => {
        if (typeof magerie.gpu?.renderVectorPathsToTexture !== "function") return skip(missing("native-vector-raster"))
        const stroked: VectorPath = {
            ...square("#00000000", 200, 200),
            id: "gp1",
            style: { fill: "none", stroke: REDBLUE, strokeWidth: 20 },
        }
        mount({ nodes: [], connections: [], annotations: { paths: [stroked], strokes: [] } })
        expectElement("vector-path-ramp-stroke-gp1").toHaveNonZeroSize()
        // The stroke's outer half lies outside the fill bbox: 100 + 20.
        const rect = getRect("vector-path-ramp-stroke-gp1")!
        expect(Math.abs(rect.width - 120) < 2).toBe(true)
    })
})
