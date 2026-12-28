// Path (Map Generator, 3 Dec): a line over a picture as a four-channel field.
// Pinned on the real GPU: each channel exact across and past a straight line,
// per-point widths and heights interpolated along it, the grade (Cut, Fill,
// Both) holding Max Slope in both directions, the ground averaged under the
// line, sizes, the thinning of a long line, and the node's waiting and
// no-GPU answers. The board shows the distance as opaque grey (the field's
// alpha is the width, near clear): pinned on the output and on screen, through
// the real pipeline into the node's preview.

import React, { useEffect, useRef } from "react"
import { View } from "magerie-react"
import { describe, test, expect, describeIf, readTextureFloat, readTexture, readRegion, mountTestHarness, settle, elementExists } from "./framework"
import type { FloatPixels, Pixels } from "./framework"
import { createGPUContext, isGPUAvailable, usePipeline } from "../src/pipeline"
import type { PathPoint, ExecutableNode, PortOutput } from "../src/pipeline"
import { getNodeRegistry } from "../src/nodes"
import type { NodeDefinition } from "../src/nodes"
import { NodePreview, createGraphNode } from "../src/node-graph"
import { createMockContext } from "./test-helpers"

/** Float32 arithmetic over a few hundred pixels. */
const EXACT = 1e-5

interface Run { px: FloatPixels; w: number; h: number; preview: Pixels | null }

async function runPath(points: PathPoint[], params: Record<string, unknown>, opts: { size?: [number, number]; ground?: { w: number; h: number; value: (x: number, y: number) => number } } = {}): Promise<Run> {
    const gpu = createGPUContext()!
    const [W, H] = opts.size ?? [200, 100]
    let groundId = ""
    const inputs: Record<string, unknown> = { "in-path": { type: "path", points } }
    if (opts.ground) {
        const g = opts.ground
        const rgba = new Uint8Array(g.w * g.h * 4)
        for (let y = 0; y < g.h; y++) {
            for (let x = 0; x < g.w; x++) {
                const v = Math.round(255 * g.value(x, y)), i = (y * g.w + x) * 4
                rgba[i] = v; rgba[i + 1] = v; rgba[i + 2] = v; rgba[i + 3] = 255
            }
        }
        groundId = gpu.createTextureFromRGBA(rgba, g.w, g.h)
        inputs["in-image"] = { type: "image", handle: { id: groundId, isGPU: true, textureId: groundId, width: g.w, height: g.h, refCount: 1 } }
    }
    const def = getNodeRegistry().get("path")!
    const ctx = createMockContext({ nodeId: "path", gpu, outputSize: { width: W, height: H }, getInput: (id: string) => (inputs[id] ?? null) as never })
    let out: string | undefined
    let shown: string | undefined
    try {
        const [r] = await def.execute({ ...def.getDefaultParams(), ...params } as never, ctx)
        out = r.output.type === "image" && r.output.handle.isGPU ? r.output.handle.textureId : undefined
        shown = r.output.type === "image" && r.output.preview?.isGPU ? r.output.preview.textureId : undefined
        if (!out) throw new Error(`path failed: ${JSON.stringify(r.output)}`)
        const handle = r.output.type === "image" ? r.output.handle : null
        return { px: readTextureFloat(out), w: handle!.width, h: handle!.height, preview: shown ? readTexture(shown) : null }
    } finally {
        if (out) gpu.releaseTexture(out)
        if (shown) gpu.releaseTexture(shown)
        if (groundId) gpu.releaseTexture(groundId)
    }
}

function at(px: FloatPixels, x: number, y: number): [number, number, number, number] {
    const i = (y * px.width + x) * 4
    return [px.data[i], px.data[i + 1], px.data[i + 2], px.data[i + 3]]
}

function near(got: number, want: number, what: string, tol = EXACT): void {
    if (!(Math.abs(got - want) <= tol)) throw new Error(`${what}: got ${got}, want ${want} (within ${tol})`)
}

/** Across a 200 x 100 picture at mid height, 20 px in from each end. */
const ACROSS: PathPoint[] = [{ x: 0.1, y: 0.5 }, { x: 0.9, y: 0.5 }]

describeIf(isGPUAvailable(), "Path: the field's four channels", () => {
    test("across the line and past its end, each channel is exact", async () => {
        const { px } = await runPath(ACROSS, { width: 0.03 })
        // A column through the middle: the centre line at y = 50, the edge 3 px off it.
        for (let y = 0; y < 100; y++) {
            const d = Math.abs(y + 0.5 - 50)
            const [r, g, b, a] = at(px, 100, y)
            near(r, d / 200, `distance at y ${y}`)
            near(g, Math.max(d - 3, 0) / 200, `past the edge at y ${y}`)
            near(b, 0, `height at y ${y}`)
            near(a, 0.03, `width at y ${y}`)
        }
        // Past the right end the nearest point is the end itself: round caps.
        const d = Math.hypot(195.5 - 180, 0.5)
        near(at(px, 195, 50)[0], d / 200, "distance past the end")
        near(at(px, 195, 50)[1], (d - 3) / 200, "past the edge past the end")
    })

    test("a point's own width and height are interpolated along the stretch", async () => {
        const { px } = await runPath([{ x: 0.1, y: 0.5, width: 0.02, height: 0.2 }, { x: 0.9, y: 0.5, width: 0.06, height: 0.3 }], { maxSlope: 4 })
        for (const x of [30, 100, 170]) {
            const t = (x + 0.5 - 20) / 160
            const [, , b, a] = at(px, x, 50)
            near(a, 0.02 + 0.04 * t, `width at x ${x}`)
            near(b, 0.2 + 0.1 * t, `height at x ${x}`)
        }
    })

    test("a wide stretch wins over a narrow one beside it, by the edge", async () => {
        // Two stretches meet at the middle: narrow on the left, wide on the right.
        const { px } = await runPath([{ x: 0.1, y: 0.5, width: 0.01 }, { x: 0.5, y: 0.5, width: 0.01 }, { x: 0.5, y: 0.5, width: 0.1 }, { x: 0.9, y: 0.5, width: 0.1 }], {})
        // 2 px left of the joint, 8 px above: inside the wide cap's reach, far outside the narrow line.
        const [, g, , a] = at(px, 97, 42)
        near(a, 0.1, "the wide stretch's width")
        near(g, 0, "inside the wide stretch's cap")
    })
})

describeIf(isGPUAvailable(), "Path: the grade", () => {
    // Three points 80 px apart on 200 wide: each stretch is 40% of the longer side.
    const SPIKE = (h: [number, number, number]): PathPoint[] => [
        { x: 0.1, y: 0.5, height: h[0] }, { x: 0.5, y: 0.5, height: h[1] }, { x: 0.9, y: 0.5, height: h[2] },
    ]
    const heightAt = (px: FloatPixels, x: number) => at(px, x, 50)[2]

    test("Cut digs through a rise: the highest profile under the targets", async () => {
        // Max Slope 50%: 0.2 over each stretch. A spike to 1 is cut to 0.2.
        const { px } = await runPath(SPIKE([0, 1, 0]), { maxSlope: 0.5, grade: "cut" })
        near(heightAt(px, 99), 0.2 * (99.5 - 20) / 80, "rising to the cut top")
        near(heightAt(px, 20), 0.2 * 0.5 / 80, "the start keeps its height")
        near(heightAt(px, 179), 0.2 * (180 - 179.5) / 80, "the end falls back")
    })

    test("the backward pass works: a high start comes down to meet a low line", async () => {
        // Forward alone keeps a high first point; the backward pass lowers it.
        const { px } = await runPath(SPIKE([1, 0, 0]), { maxSlope: 0.5, grade: "cut" })
        near(heightAt(px, 20), 0.2, "the start cut to one stretch's slope", 2e-3)
        near(heightAt(px, 140), 0, "the rest stays down")
    })

    test("Fill bridges a dip; Both goes halfway; Max Slope 0 is level", async () => {
        const fill = (await runPath(SPIKE([1, 0, 1]), { maxSlope: 0.5, grade: "fill" })).px
        near(heightAt(fill, 99), 1 - 0.2 * (99.5 - 20) / 80, "fill: the dip bridged to 0.8")
        const cut = (await runPath(SPIKE([1, 0, 1]), { maxSlope: 0.5, grade: "cut" })).px
        const both = (await runPath(SPIKE([1, 0, 1]), { maxSlope: 0.5, grade: "both" })).px
        for (const x of [25, 60, 99, 140, 175]) near(heightAt(both, x), (heightAt(cut, x) + heightAt(fill, x)) / 2, `both at x ${x}`)
        const level = (await runPath(SPIKE([0.3, 0.9, 0.3]), { maxSlope: 0, grade: "cut" })).px
        for (const x of [25, 99, 175]) near(heightAt(level, x), 0.3, `level at x ${x}`)
    })

    test("no stretch climbs faster than Max Slope, whatever the grade", async () => {
        const points: PathPoint[] = Array.from({ length: 9 }, (_, i) => ({ x: 0.1 + 0.1 * i, y: 0.5, height: [0, 0.9, 0.1, 0.8, 0.2, 1, 0, 0.6, 0.3][i] }))
        for (const grade of ["cut", "fill", "both"]) {
            const { px } = await runPath(points, { maxSlope: 0.75, grade })
            // 20 px stretches: at most 0.75 * 20 / 200 = 0.075 between neighbours.
            let worst = 0
            for (let i = 0; i < 8; i++) worst = Math.max(worst, Math.abs(heightAt(px, 20 + 20 * (i + 1)) - heightAt(px, 20 + 20 * i)))
            expect(worst <= 0.075 + 1e-3).toBe(true)
            expect(worst > 0.07).toBe(true)
        }
    })
})

describeIf(isGPUAvailable(), "Path: the ground", () => {
    test("a point without a height stands on the ground under it", async () => {
        const { px } = await runPath(ACROSS, { maxSlope: 4 }, { ground: { w: 200, h: 100, value: () => 0.4 } })
        near(at(px, 100, 50)[2], 102 / 255, "height on a flat ground")
    })

    test("the ground is averaged along the arc: one bump under a point is spread", async () => {
        // A ramp left to right, and a narrow spike under the middle point.
        const ground = { w: 200, h: 100, value: (x: number) => (Math.abs(x - 100) <= 1 ? 1 : x / 400) }
        const mid: PathPoint[] = [{ x: 0.1, y: 0.5 }, { x: 0.5, y: 0.5 }, { x: 0.9, y: 0.5 }]
        const { px } = await runPath(mid, { maxSlope: 4 }, { ground })
        // An end averages itself thrice and a quarter and a half of the way
        // to its neighbour, 80 px off.
        near(at(px, 20, 50)[2], (3 * 20 + 40 + 60) / 5 / 400, "the start on the ramp", 0.01)
        near(at(px, 179, 50)[2], (3 * 180 + 160 + 140) / 5 / 400, "the end on the ramp", 0.01)
        const middle = at(px, 100, 50)[2]
        expect(middle > 0.25).toBe(true)
        expect(middle < 0.5).toBe(true)
    })
})

describeIf(isGPUAvailable(), "Path: sizes and long lines", () => {
    test("with no ground, the document's size; with one, the ground's", async () => {
        const bare = await runPath(ACROSS, {}, { size: [64, 48] })
        expect(`${bare.w}x${bare.h}`).toBe("64x48")
        const on = await runPath(ACROSS, {}, { size: [64, 48], ground: { w: 120, h: 90, value: () => 0.5 } })
        expect(`${on.w}x${on.h}`).toBe("120x90")
    })

    test("shares hold at half size: the field reads the same", async () => {
        const full = (await runPath(ACROSS, { width: 0.05 }, { size: [200, 100] })).px
        const half = (await runPath(ACROSS, { width: 0.05 }, { size: [100, 50] })).px
        let worst = 0
        for (let y = 0; y < 50; y++) {
            for (let x = 0; x < 100; x++) {
                const h = at(half, x, y), f = at(full, 2 * x, 2 * y)
                // The half pixel's centre sits between full pixels 2x and 2x + 1.
                worst = Math.max(worst, Math.abs(h[0] - f[0]), Math.abs(h[3] - f[3]))
            }
        }
        expect(worst < 1 / 200 + EXACT).toBe(true)
    })

    test("a line past 160 points is thinned, its ends kept", async () => {
        const many: PathPoint[] = Array.from({ length: 401 }, (_, i) => ({ x: 0.1 + 0.8 * i / 400, y: 0.5 }))
        const { px } = await runPath(many, {})
        const d = Math.hypot(195.5 - 180, 0.5)
        near(at(px, 195, 50)[0], d / 200, "the far end kept")
        near(at(px, 100, 40)[0], 9.5 / 200, "the middle still straight")
    })
})

describeIf(isGPUAvailable(), "Path: the board's preview", () => {
    test("the output's preview is the distance as opaque grey, black on the line, 256 a side at most", async () => {
        const r = await runPath([{ x: 0, y: 0.5 }, { x: 1, y: 0.5 }], {}, { size: [1024, 512] })
        const p = r.preview
        if (!p) throw new Error("no preview")
        expect(`${p.width}x${p.height}`).toBe("256x128")
        const line = p.at(128, 64), top = p.at(128, 0)
        // Row 0 samples the field's row 2: (256 - 2.5) / 1024 = 0.2476, so 63.
        expect(`${top.r} ${top.g} ${top.b} ${top.a}`).toBe("63 63 63 255")
        expect(line.r <= 1 && line.a === 255 ? "black on the line" : JSON.stringify(line)).toBe("black on the line")
        // A small field is shown at its own size.
        const small = await runPath([{ x: 0, y: 0.5 }, { x: 1, y: 0.5 }], {}, { size: [200, 100] })
        expect(small.preview ? `${small.preview.width}x${small.preview.height}` : "none").toBe("200x100")
    })

    test("on the board: the node's body shows the preview, not the near-clear field", async () => {
        // A line source for the test: no node on this branch makes a path yet.
        const registry = getNodeRegistry()
        const lineSource = {
            type: "pathTestLine", displayName: "Test Line", category: "GENERATORS", description: "A straight line for the Path test",
            ports: { inputs: [], outputs: [{ id: "out-path", name: "Path", type: "path" }] },
            parameters: {}, getDefaultParams: () => ({}),
            async execute(): Promise<PortOutput[]> {
                return [{ portId: "out-path", output: { type: "path", points: [{ x: 0, y: 0.5 }, { x: 1, y: 0.5 }] } }]
            },
        } as unknown as NodeDefinition
        registry.register(lineSource)
        try {
            const line = createGraphNode({ type: "pathTestLine" as never, id: "line", x: 0, y: 0 })
            const path = createGraphNode({ type: "path", id: "pv", x: 300, y: 0 })
            const nodes = [line, path] as unknown as ExecutableNode[]
            const connections = [{ id: "c1", fromNodeId: "line", fromPortId: "line-out-path", toNodeId: "pv", toPortId: "pv-in-path" }]
            let board: ReturnType<typeof usePipeline> | null = null
            function Board() {
                const pipe = usePipeline({ autoExecute: true, debounceMs: 0, sliceBudgetMs: 0 })
                const ready = useRef(false)
                useEffect(() => {
                    if (ready.current) return
                    ready.current = true
                    pipe.setGraph(nodes, connections)
                })
                board = pipe
                return (
                    <View testID="path-board" style={{ width: 400, height: 300, backgroundColor: "#000000" }}>
                        <NodePreview nodeId="pv" playbackStore={pipe.playbackStore} size={160} />
                    </View>
                )
            }
            mountTestHarness(<Board />)
            const output = () => board?.getNodeOutput("pv", "out-image") ?? null
            const states = () => JSON.stringify({ states: [...(board?.engine.getState().nodeStates ?? [])], out: output()?.type })
            await settle("the Path runs and its preview is on the board", () => {
                magerie.flushLayout()
                const out = output()
                return elementExists("node-preview-image-pv") && out?.type === "image" && !!out.preview
            }, { pump: "frames", diagnose: states })
            magerie.forceRender()
            // The image fills the box's width, letterboxed: its centre row is
            // the line, its top a quarter of the longer side from it.
            const px = readRegion("node-preview-image-pv")
            const mid = px.at(Math.floor(px.width / 2), Math.floor(px.height / 2))
            const upper = px.at(Math.floor(px.width / 2), Math.floor(px.height * 0.36))
            const why = JSON.stringify({ mid, upper, size: [px.width, px.height] })
            expect(mid.r <= 24 && mid.a === 255 ? "black on the line" : why).toBe("black on the line")
            // Grey, not the checker under a clear field: r = g = b, between black and white.
            expect(upper.r === upper.g && upper.g === upper.b && upper.r > 20 && upper.r < 120 ? "opaque grey" : why).toBe("opaque grey")
        } finally {
            mountTestHarness(<View testID="path-board-done" />)
            registry.unregister("pathTestLine")
        }
    })
})

describe("Path: the node", () => {
    test("ports: a Path and a Height in, a Field out", () => {
        const def = getNodeRegistry().get("path")!
        const wired = def.ports.inputs.filter(p => !p.id.startsWith("in-param-"))
        expect(wired.map(p => `${p.id}:${p.type}`).join(" ")).toBe("in-path:path in-image:image")
        expect(def.ports.outputs.map(p => `${p.id}:${p.type}`).join(" ")).toBe("out-image:image")
    })

    test("with no line it waits for one", async () => {
        const def = getNodeRegistry().get("path")!
        const gpu = isGPUAvailable() ? createGPUContext()! : undefined
        const [r] = await def.execute(def.getDefaultParams() as never, createMockContext({ nodeId: "p", gpu, getInput: () => null }))
        expect(r.output.type).toBe("empty")
        expect(r.output.type === "empty" ? (r.output.waitingFor ?? []).join(",") : "").toBe("in-path")
    })

    test("with no GPU it says so", async () => {
        const def = getNodeRegistry().get("path")!
        const [r] = await def.execute(def.getDefaultParams() as never, createMockContext({ nodeId: "p", getInput: () => null }))
        expect(r.output.type === "error" ? r.output.message : r.output.type).toBe("Path needs the GPU")
    })
})
