// Frame States P0 (#536): raster style-forwarding pins.
//
// paintMember used to set only fillStyle/strokeStyle/lineWidth, silently
// dropping fillRule / strokeCap / strokeJoin / strokeDasharray - so the frame
// raster diverged from the on-board <Path> render. These pins hold the
// forwarding contract at the ctx boundary: paintMember must STATE the full
// style. (The current mask-pipeline backend still degrades some of these with
// a warn-once notice; full visual parity lands with the #348 native 2D
// backend, and these pins guarantee the frame picks it up automatically.)

import { describe, test, expect, skip, mountTestHarness, flushAll, missing } from "./framework"
import React from "react"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { computeFrameMembers } from "../src/node-graph"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import { createMockContext } from "./test-helpers"
import type { Graph, VectorPath } from "../src/graph-model"
import { paintMember, paintImageMember, vectorFrameNode } from "../src/nodes/io/vectorFrame"
import type { FrameMember } from "../src/nodes/io/vectorFrame"
import type { CanvasRenderingContext2D } from "../src/canvas2d"

interface RecordedCtx {
    fillStyle?: unknown
    strokeStyle?: unknown
    lineWidth?: number
    lineCap?: string
    lineJoin?: string
    globalAlpha?: number
    dashes: number[][]
    fills: string[]
    strokes: number
    beginPaths: number
    saves: number
    restores: number
    translates: Array<[number, number]>
    rotates: number[]
    scales: Array<[number, number]>
}

/** Minimal structural recorder for the ctx surface paintMember touches. */
function makeRecorder(): { rec: RecordedCtx; ctx: CanvasRenderingContext2D } {
    const rec: RecordedCtx = { dashes: [], fills: [], strokes: 0, beginPaths: 0, saves: 0, restores: 0, translates: [], rotates: [], scales: [] }
    const ctx = {
        beginPath: () => { rec.beginPaths++ },
        moveTo: () => {},
        bezierCurveTo: () => {},
        closePath: () => {},
        save: () => { rec.saves++ },
        restore: () => { rec.restores++ },
        translate: (x: number, y: number) => { rec.translates.push([x, y]) },
        rotate: (r: number) => { rec.rotates.push(r) },
        scale: (x: number, y: number) => { rec.scales.push([x, y]) },
        fill: (rule?: string) => { rec.fills.push(rule ?? "<none>") },
        stroke: () => { rec.strokes++ },
        setLineDash: (segments: number[]) => { rec.dashes.push(segments) },
        set fillStyle(v: unknown) { rec.fillStyle = v },
        set strokeStyle(v: unknown) { rec.strokeStyle = v },
        set lineWidth(v: number) { rec.lineWidth = v },
        set lineCap(v: string) { rec.lineCap = v },
        set lineJoin(v: string) { rec.lineJoin = v },
        set globalAlpha(v: number) { rec.globalAlpha = v },
    }
    return { rec, ctx: ctx as unknown as CanvasRenderingContext2D }
}

function member(style: FrameMember["style"]): FrameMember {
    return {
        anchors: [
            { x: 0, y: 0, inDx: 0, inDy: 0, outDx: 5, outDy: 0 },
            { x: 10, y: 0, inDx: -5, inDy: 0, outDx: 0, outDy: 0 },
            { x: 10, y: 10, inDx: 0, inDy: 0, outDx: 0, outDy: 0 },
        ],
        closed: true,
        style,
    }
}

describe("vectorFrame raster style forwarding (#536)", () => {
    test("full style reaches the ctx: fillRule, cap, join, dash", () => {
        const { rec, ctx } = makeRecorder()
        paintMember(ctx, member({
            fill: "#ff0000",
            fillRule: "evenodd",
            stroke: "#00ff00",
            strokeWidth: 3,
            strokeCap: "round",
            strokeJoin: "bevel",
            strokeDasharray: [4, 2],
        }))
        expect(rec.fills).toEqual(["evenodd"])
        expect(rec.fillStyle).toBe("#ff0000")
        expect(rec.strokes).toBe(1)
        expect(rec.strokeStyle).toBe("#00ff00")
        expect(rec.lineWidth).toBe(3)
        expect(rec.lineCap).toBe("round")
        expect(rec.lineJoin).toBe("bevel")
        expect(rec.dashes).toEqual([[4, 2]])
    })

    test("absent optionals forward the canvas defaults, dash resets to solid", () => {
        const { rec, ctx } = makeRecorder()
        paintMember(ctx, member({ fill: "#123456", stroke: "#654321", strokeWidth: 1 }))
        expect(rec.fills).toEqual(["nonzero"])
        expect(rec.lineCap).toBe("butt")
        expect(rec.lineJoin).toBe("miter")
        // Explicit [] matters: a dashed member painted earlier must not bleed
        // its dash pattern into the next member's solid stroke.
        expect(rec.dashes).toEqual([[]])
    })

    test("fill 'none' skips the fill branch; zero-width stroke skips the stroke branch", () => {
        const { rec, ctx } = makeRecorder()
        paintMember(ctx, member({ fill: "none", stroke: "#ffffff", strokeWidth: 0 }))
        expect(rec.fills).toEqual([])
        expect(rec.strokes).toBe(0)
        expect(rec.beginPaths).toBe(1)
    })

    test("resolved state drives ctx TRS + opacity; hidden members skip entirely", () => {
        const { rec, ctx } = makeRecorder()
        const resolved = {
            transform: { pivot: { x: 10, y: 20 }, translate: { x: 5, y: -3 }, scale: { x: 2, y: 2 }, rotation: Math.PI / 4 },
            opacity: 0.5,
            visible: true,
        }
        paintMember(ctx, member({ fill: "#ffffff", stroke: "none", strokeWidth: 0 }), resolved)
        expect(rec.saves).toBe(1)
        expect(rec.restores).toBe(1)
        // T(pivot + translate) . R . S . T(-pivot)
        expect(rec.translates).toEqual([[15, 17], [-10, -20]])
        expect(rec.rotates).toEqual([Math.PI / 4])
        expect(rec.scales).toEqual([[2, 2]])
        expect(rec.globalAlpha).toBe(0.5)

        const hidden = makeRecorder()
        paintMember(hidden.ctx, member({ fill: "#ffffff", stroke: "none", strokeWidth: 0 }), { ...resolved, visible: false })
        expect(hidden.rec.beginPaths).toBe(0)
        expect(hidden.rec.fills).toEqual([])

        // Identity resolution: no save/restore churn, alpha still set.
        const idle = makeRecorder()
        paintMember(idle.ctx, member({ fill: "#ffffff", stroke: "none", strokeWidth: 0 }), {
            transform: { pivot: { x: 0, y: 0 }, translate: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0 },
            opacity: 1,
            visible: true,
        })
        expect(idle.rec.saves).toBe(0)
        expect(idle.rec.globalAlpha).toBe(1)
    })

    test("member opacity drives globalAlpha; absent opacity resets to 1 (no leak)", () => {
        const { rec, ctx } = makeRecorder()
        const translucent = member({ fill: "#ffffff", stroke: "none", strokeWidth: 0 })
        translucent.opacity = 0.25
        paintMember(ctx, translucent)
        expect(rec.globalAlpha).toBe(0.25)
        // A following opaque member must reset alpha - state cannot bleed.
        paintMember(ctx, member({ fill: "#ffffff", stroke: "none", strokeWidth: 0 }))
        expect(rec.globalAlpha).toBe(1)
    })
})

describe("vectorFrame raster - paintImageMember (#541)", () => {
    function makeImgRecorder() {
        const base = makeRecorder()
        const rec = base.rec as typeof base.rec & { draws: Array<[number, number, number, number]> }
        rec.draws = []
        ;(base.ctx as unknown as { drawImage: (s: unknown, x: number, y: number, w: number, h: number) => void }).drawImage =
            (_s, x, y, w, h) => { rec.draws.push([x, y, w, h]) }
        return { rec, ctx: base.ctx }
    }
    const gpuMock = {
        loadImageFromBytes: () => ({ textureId: "tex-1", width: 64, height: 64 }),
        hasTexture: (id: string) => id === "tex-1",
    }
    const imgMember = {
        anchors: [], closed: false,
        style: { fill: "none", stroke: "none", strokeWidth: 0 },
        image: { rect: { x: 10, y: 20, width: 80, height: 60 }, assetRef: "assets/a" },
        pivot: { x: 50, y: 50 },
    }
    function ctxState() {
        const store = new Map<string, unknown>()
        return {
            getState: <T,>(k: string) => store.get(k) as T | undefined,
            setState: (k: string, v: unknown) => { store.set(k, v) },
        }
    }

    test("draws the rect with resolved TRS + opacity; caches the texture per assetRef", () => {
        const { rec, ctx } = makeImgRecorder()
        let reads = 0
        const context = {
            ...ctxState(),
            gpu: gpuMock,
            readAsset: () => { reads++; return new Uint8Array([1]).buffer },
        } as unknown as import("../src/pipeline").ExecutionContext
        const resolved = {
            transform: { pivot: { x: 50, y: 50 }, translate: { x: 5, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0 },
            opacity: 0.5, visible: true,
        }
        paintImageMember(ctx, imgMember, context, resolved)
        expect(rec.draws).toEqual([[10, 20, 80, 60]])
        expect(rec.translates.length > 0).toBe(true)   // TRS pushed
        expect(rec.globalAlpha).toBe(0.5)
        paintImageMember(ctx, imgMember, context, resolved)
        expect(reads).toBe(1)   // second paint hits the state cache
    })

    test("hidden members skip; missing assets degrade to nothing (no throw)", () => {
        const { rec, ctx } = makeImgRecorder()
        const context = { ...ctxState(), gpu: gpuMock, readAsset: () => null } as unknown as import("../src/pipeline").ExecutionContext
        paintImageMember(ctx, imgMember, context, { transform: { pivot: { x: 0, y: 0 }, translate: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0 }, opacity: 1, visible: false })
        paintImageMember(ctx, imgMember, context)
        expect(rec.draws).toEqual([])
    })
})

// A path drawn in Magerie stores no cap or join (the model's default is
// round). The capture used to pass them through absent, and the raster fell
// back to canvas's butt and miter: a line ended round on the board and square
// in the Frame's render. SVG and Lottie imports always store both.
describe("vectorFrame raster - an unset cap and join render as the board draws them", () => {
    const A = (x: number, y: number) => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
    const line: VectorPath = { id: "m1", anchors: [A(140, 150), A(260, 150)], closed: false, style: { fill: "none", stroke: "#ff0000", strokeWidth: 10 }, frameId: "vf1" }
    const red = (p: { r: number; g: number; b: number } | null | undefined) => !!p && p.r > 200 && p.g < 80 && p.b < 80

    test("the capture states the model's round cap and join", () => {
        const [m] = computeFrameMembers({ id: "vf1", x: 100, y: 100 }, [line])
        expect(m.style.strokeCap).toBe("round")
        expect(m.style.strokeJoin).toBe("round")
        // An explicit choice still wins.
        const [b] = computeFrameMembers({ id: "vf1", x: 100, y: 100 }, [{ ...line, style: { ...line.style, strokeCap: "butt", strokeJoin: "bevel" } }])
        expect(b.style.strokeCap).toBe("butt")
        expect(b.style.strokeJoin).toBe("bevel")
    })

    test("3 px past the line's end is painted in the raster, as on the board", async () => {
        const gpu = isGPUAvailable() ? createGPUContext() : undefined
        if (!gpu) return skip(missing("gpu"))
        if (typeof gpu.renderVectorPathsToTexture !== "function") return skip(missing("native-vector-raster"))
        const members = computeFrameMembers({ id: "vf1", x: 100, y: 100 }, [line])
        const r = await vectorFrameNode.execute({ width: 200, height: 100, backgroundColor: "#ffffff", pixelRatio: 1, _members: members } as never, createMockContext({ gpu }))
        if (r[0].output.type !== "image") throw new Error("expected an image")
        const tex = (r[0].output.handle as { textureId: string }).textureId
        const px = gpu.readbackTexture(tex)!
        const at = (x: number, y: number) => { const i = (y * 200 + x) * 4; return { r: px.data[i], g: px.data[i + 1], b: px.data[i + 2] } }
        expect(red(at(45, 50))).toBe(true)      // liveness: the line itself
        expect(red(at(37, 50))).toBe(true)      // inside the round cap
        expect(red(at(33, 50))).toBe(false)     // past it
        gpu.releaseTexture(tex)

        const graph: Graph = { nodes: [{ id: "vf1", type: "vectorFrame", x: 100, y: 100, width: 200, height: 100, label: "Frame", inputs: [], outputs: [{ id: "out-image", name: "Image", type: "image" }], params: { width: 200, height: 100 } }], connections: [], annotations: { strokes: [], paths: [line] } }
        mountTestHarness(<NodeGraphTestWrapper initialGraph={graph} activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale: 1 }} />)
        flushAll()
        magerie.forceRender()
        expect(red(magerie.readPixel(137, 150))).toBe(true)
        expect(red(magerie.readPixel(133, 150))).toBe(false)
    })
})

describe("vectorFrame raster - node-source members (#541 P5b)", () => {
    test("live input on the synthetic port draws; CPU/empty inputs degrade", () => {
        const makeCtx = (input: unknown) => ({
            getState: () => undefined,
            setState: () => {},
            gpu: { hasTexture: () => true },
            getInput: (portId: string) => (portId === "in-image-el-live" ? input : null),
        }) as unknown as import("../src/pipeline").ExecutionContext
        const member = {
            id: "el-live", anchors: [], closed: false,
            style: { fill: "none", stroke: "none", strokeWidth: 0 },
            image: { rect: { x: 5, y: 5, width: 40, height: 30 }, sourceNodeId: "img-src" },
        }
        const rec: Array<[number, number, number, number]> = []
        const ctx2d = {
            globalAlpha: 1,
            drawImage: (_s: unknown, x: number, y: number, w: number, h: number) => { rec.push([x, y, w, h]) },
            set globalAlphaSet(_v: number) {},
        } as unknown as import("../src/canvas2d").CanvasRenderingContext2D

        paintImageMember(ctx2d, member, makeCtx({ type: "image", handle: { isGPU: true, textureId: "t9", width: 64, height: 64 } }))
        expect(rec).toEqual([[5, 5, 40, 30]])

        paintImageMember(ctx2d, member, makeCtx({ type: "image", handle: { isGPU: false, width: 64, height: 64 } }))
        paintImageMember(ctx2d, member, makeCtx(null))
        expect(rec).toHaveLength(1)
    })
})
