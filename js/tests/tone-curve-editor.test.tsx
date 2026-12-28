// Tone-curve editor for the Curves node (#508).
//
// Pins:
//   1. The shared spline math (sampler/LUT identity + monotone no-overshoot,
//      sanitize semantics, v1 string parsing).
//   2. paramsVersion 2 migration (JSON string -> array).
//   3. The STATIC LUT-texture GPU path: one 256x1 upload per execute, the
//      SAME shader source for different curves (no per-curve pipeline
//      compiles at drag-rate - the #507 residual this closes), temp release.
//   4. Real-GPU end-to-end: inverse curve actually inverts pixels.
//   5. The editor in the node body: drag a point (interim stream + final
//      array), canvas-press inserts, right-click deletes.

import React from "react"
import {
    describe, describeIf, test, expect, mountTestHarness, elementExists, getElement,
    clickAt, rightClick, pointerSequence, advanceFrames, flushAll, getRect, readRegion,
} from "./framework"
import { View } from "magerie-react"
import { getCommitCount, getCommitUpdateCount } from "../src/reconciler"
import { createMockContext } from "./test-helpers"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import type { GPUContext, ExecutionContext, NodeOutput, ImageHandle, PortOutput } from "../src/pipeline"
import { curvesNode } from "../src/nodes/filters/curves"
import {
    TONE_CURVE_DEFAULT_POINTS, sanitizeTonePoints, parseTonePoints,
    createToneCurveSampler, buildToneLUT,
} from "../src/nodes"
import { NodeParameters } from "../src/node-graph/controls"

// 1. Shared math

describe("tone-curve math (#508)", () => {
    test("identity points sample as identity; inverse flips", () => {
        const id = createToneCurveSampler(TONE_CURVE_DEFAULT_POINTS)
        for (const t of [0, 0.25, 0.5, 0.9, 1]) {
            expect(Math.abs(id(t) - t) < 1e-9).toBe(true)
        }
        const inv = createToneCurveSampler([[0, 1], [1, 0]])
        expect(Math.abs(inv(0.25) - 0.75) < 1e-9).toBe(true)
    })

    test("monotone spline never overshoots 0..1", () => {
        // A hard S with near-vertical mid segment: classic overshoot bait
        // for non-limited cubics.
        const s = createToneCurveSampler([[0, 0], [0.45, 0.02], [0.55, 0.98], [1, 1]])
        for (let i = 0; i <= 200; i++) {
            const v = s(i / 200)
            expect(v >= 0 && v <= 1).toBe(true)
        }
    })

    test("buildToneLUT matches the sampler at every entry", () => {
        const pts = [[0, 0], [0.3, 0.6], [1, 1]]
        const sample = createToneCurveSampler(pts)
        const lut = buildToneLUT(pts)
        for (let i = 0; i < 256; i += 17) {
            expect(lut[i]).toBe(Math.round(sample(i / 255) * 255))
        }
    })

    test("sanitize clamps, sorts, dedupes; degenerate input falls back to identity", () => {
        expect(sanitizeTonePoints([[1, 0], [0, 1], [0.5, 2]])).toEqual([[0, 1], [0.5, 1], [1, 0]])
        expect(sanitizeTonePoints([[0.5, 0.5]])).toEqual(TONE_CURVE_DEFAULT_POINTS)
        expect(sanitizeTonePoints([])).toEqual(TONE_CURVE_DEFAULT_POINTS)
    })

    test("parseTonePoints accepts arrays and v1 JSON strings, rejects garbage", () => {
        expect(parseTonePoints([[0, 1], [1, 0]])).toEqual([[0, 1], [1, 0]])
        expect(parseTonePoints("[[0,1],[1,0]]")).toEqual([[0, 1], [1, 0]])
        expect(parseTonePoints("not json")).toBe(null)
        expect(parseTonePoints({ nope: true })).toBe(null)
    })
})

// 2. Migration

describe("curves paramsVersion 2 migration (#508)", () => {
    test("v1 JSON string points become arrays; garbage falls back to identity", () => {
        expect(curvesNode.migrateParams!(1, { points: "[[0,1],[1,0]]" }).points).toEqual([[0, 1], [1, 0]])
        expect(curvesNode.migrateParams!(1, { points: "broken" }).points).toEqual(TONE_CURVE_DEFAULT_POINTS)
        expect(curvesNode.migrateParams!(1, {}).points).toEqual(TONE_CURVE_DEFAULT_POINTS)
    })
})

// 3. Static LUT-texture GPU path (mock)

describe("curves static LUT-texture shader (#508 / #507 residual)", () => {
    function run(points: number[][]) {
        const log = { uploads: [] as Array<{ w: number; h: number }>, sources: [] as string[], additional: [] as string[][], released: [] as string[] }
        let nextId = 1
        const gpu = {
            createTextureFromRGBA: (_b: Uint8Array, w: number, h: number) => {
                log.uploads.push({ w, h })
                return `lut-${nextId++}`
            },
            compileAndRunShader: (src: string, _in: string, _w: number, _h: number,
                _x: number, _y: number, _z: number, _wp: number, additional?: string[]) => {
                log.sources.push(src)
                log.additional.push(additional ? [...additional] : [])
                return { textureId: `out-${nextId++}`, error: "" }
            },
            releaseTexture: (id: string) => { log.released.push(id) },
        } as unknown as GPUContext
        const handle = { id: "h", width: 4, height: 4, refCount: 1, textureId: "src", isGPU: true } as ImageHandle
        const ctx = createMockContext({
            nodeId: "c1",
            getInput: (id: string): NodeOutput | null => id === "in-image" ? { type: "image", handle } : null,
            outputSize: { width: 4, height: 4 },
            getState: () => undefined,
            setState: () => undefined,
            gpu,
        })
        return { log, exec: () => curvesNode.execute({ channel: "rgb", preset: "custom", points }, ctx) }
    }

    test("uploads a 256x1 LUT, binds it as the additional texture, releases it", async () => {
        const { log, exec } = run([[0, 1], [1, 0]])
        const outputs = await exec()
        expect(log.uploads).toEqual([{ w: 256, h: 1 }])
        expect(log.additional).toEqual([["lut-1"]])
        expect(log.released).toEqual(["lut-1"])
        const out = (outputs as PortOutput[]).find(o => o.portId === "out-image")
        expect(out?.output.type).toBe("image")
    })

    test("DIFFERENT curves dispatch the SAME shader source (no per-curve compiles)", async () => {
        const a = run([[0, 1], [1, 0]])
        await a.exec()
        const b = run([[0, 0], [0.3, 0.9], [1, 1]])
        await b.exec()
        expect(a.log.sources[0]).toBe(b.log.sources[0])
        // And the LUT values are NOT baked into the source anymore.
        expect(a.log.sources[0].includes("0.0039")).toBe(false)
    })
})

// 4. Real GPU end-to-end

describeIf(isGPUAvailable(), "curves LUT texture: real GPU (#508)", () => {
    test("inverse curve inverts a solid gray", async () => {
        const gpu = createGPUContext()!
        const srcId = gpu.createBlankTexture(4, 4, 128 / 255, 128 / 255, 128 / 255, 1)
        const handle = { id: "h", width: 4, height: 4, refCount: 1, textureId: srcId, isGPU: true } as ImageHandle
        const ctx = createMockContext({
            nodeId: "c1",
            getInput: (id: string): NodeOutput | null => id === "in-image" ? { type: "image", handle } : null,
            outputSize: { width: 4, height: 4 },
            getState: () => undefined,
            setState: () => undefined,
            gpu,
        })
        const outputs = await curvesNode.execute(
            { channel: "rgb", preset: "custom", points: [[0, 1], [1, 0]] }, ctx)
        const out = outputs.find(o => o.portId === "out-image")
        expect(out?.output.type).toBe("image")
        if (out?.output.type !== "image" || !out.output.handle.isGPU) throw new Error("curves produced no GPU image")
        const rb = gpu.readbackTexture(out.output.handle.textureId)
        expect(rb).toBeTruthy()
        if (rb) {
            // 128 -> ~127 through the inverse LUT (1 - 128/255).
            expect(Math.abs(rb.data[0] - 127) <= 1).toBe(true)
        }
        gpu.releaseTexture(srcId)
    })
})

// 5. Editor control (NodeParameters mount, the curve-node test recipe:
// injected pointer coords don't survive the full board's world transform)

describe("tone-curve editor UI (#508)", () => {
    function mountEditor() {
        const changes: Array<{ points: number[][]; interim: boolean }> = []
        mountTestHarness(
            <NodeParameters
                nodeId="c1"
                nodeType="curves"
                params={{
                    channel: "rgb", preset: "custom",
                    points: [[0, 0], [0.25, 0.25], [0.5, 0.5], [0.75, 0.75], [1, 1]],
                }}
                onChange={(key, value, phase) => {
                    if (key === "points") changes.push({ points: value as number[][], interim: phase === "live" })
                }}
            />,
        )
        // Two frames: the canvas onLayout must fire (handles render at
        // measured positions) before pointer injection can hit them.
        advanceFrames(2)
        return changes
    }

    test("dragging the middle point emits an interim stream + a sanitized final", () => {
        const changes = mountEditor()
        expect(elementExists("tone-curve-c1-points-point-2")).toBe(true)
        const p = getElement("tone-curve-c1-points-point-2")!.getScreenRect()
        const canvas = getElement("tone-curve-c1-points-canvas")!.getScreenRect()
        const cx = p.x + p.width / 2
        const cy = p.y + p.height / 2
        const ty = cy - canvas.height * 0.25
        pointerSequence([
            { type: "down", x: cx, y: cy },
            { type: "move", x: cx, y: (cy + ty) / 2 },
            { type: "move", x: cx, y: ty },
            { type: "up", x: cx, y: ty },
        ])
        expect(changes.length > 1).toBe(true)
        expect(changes.some(c => c.interim)).toBe(true)
        const final = changes[changes.length - 1]
        expect(final.interim).toBe(false)
        expect(final.points.length).toBe(5)
        expect(Math.abs(final.points[2][0] - 0.5) < 0.05).toBe(true)
        expect(final.points[2][1] > 0.65).toBe(true)
    })

    test("pressing empty canvas inserts a point; release commits final", () => {
        const changes = mountEditor()
        const canvas = getElement("tone-curve-c1-points-canvas")!.getScreenRect()
        // Press between the first two points, above the curve.
        clickAt(canvas.x + canvas.width * 0.125, canvas.y + canvas.height * 0.3)
        const final = changes[changes.length - 1]
        expect(final.interim).toBe(false)
        expect(final.points.length).toBe(6)
        // The inserted point landed near the pressed fraction.
        expect(Math.abs(final.points[1][0] - 0.125) < 0.06).toBe(true)
        expect(final.points[1][1] > 0.55).toBe(true)
    })

    test("right-clicking a point deletes it (one final commit)", () => {
        const changes = mountEditor()
        rightClick("tone-curve-c1-points-point-1")
        expect(changes.length).toBe(1)
        expect(changes[0].interim).toBe(false)
        expect(changes[0].points.length).toBe(4)
    })

    test("endpoints resist deletion below 2 points", () => {
        const changes: Array<{ points: number[][]; interim: boolean }> = []
        mountTestHarness(
            <NodeParameters
                nodeId="c1"
                nodeType="curves"
                params={{ channel: "rgb", preset: "custom", points: [[0, 0], [1, 1]] }}
                onChange={(key, value, phase) => {
                    if (key === "points") changes.push({ points: value as number[][], interim: phase === "live" })
                }}
            />,
        )
        advanceFrames(2)
        rightClick("tone-curve-c1-points-point-0")
        expect(changes.length).toBe(0)
    })
})

const FIVE = [[0, 0], [0.25, 0.25], [0.5, 0.5], [0.75, 0.75], [1, 1]]

/** NodeParameters over a Curves node; takesCommit: the parent sets the points
 *  on the commit, as NodeGraph does. */
function CurveParams({ takesCommit = false, log }: { takesCommit?: boolean, log: Array<{ points: number[][], live: boolean }> }) {
    const [points, setPoints] = React.useState(FIVE)
    return (
        <NodeParameters
            nodeId="c1"
            nodeType="curves"
            params={{ channel: "rgb", preset: "custom", points }}
            onChange={(key, value, phase) => {
                if (key !== "points") return
                log.push({ points: value as number[][], live: phase === "live" })
                if (takesCommit && phase !== "live") setPoints(value as number[][])
            }}
        />
    )
}

const CANVAS = "tone-curve-c1-points-canvas"
const point = (i: number) => `tone-curve-c1-points-point-${i}`
const centre = (id: string) => { const r = getRect(id); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } }
/** A sum over the canvas, weighted by position: the curve's ink moves it. */
function canvasSum(): number {
    const px = readRegion(CANVAS)
    let t = 0
    for (let i = 0; i < px.data.length; i += 4) t += (px.data[i] * 3 + px.data[i + 1] * 5 + px.data[i + 2] * 7) * ((i >> 2) % 251 + 1)
    return t
}

describe("tone-curve drag: the curve and the point follow every move, natively (#1321, 1f)", () => {
    function mount(takesCommit = false) {
        const log: Array<{ points: number[][], live: boolean }> = []
        mountTestHarness(<CurveParams takesCommit={takesCommit} log={log} />)
        advanceFrames(2)
        return log
    }

    test("dragging a point writes the curve and the point and commits nothing; release shows the parent's curve", () => {
        const log = mount()
        const start = centre(point(2))
        const sum0 = canvasSum()
        const h = getRect(CANVAS).height
        pointerSequence([{ type: "down", x: start.x, y: start.y }])
        const before = { commits: getCommitCount(), updates: getCommitUpdateCount() }
        const seen: string[] = []
        const moves = 12
        for (let i = 1; i <= moves; i++) {
            const y = start.y - (h * 0.3 * i) / moves
            pointerSequence([{ type: "move", x: start.x, y }])
            seen.push(`${Math.abs(centre(point(2)).y - y) < 1.5}`)
        }
        const after = { commits: getCommitCount(), updates: getCommitUpdateCount() }
        flushAll()
        const sumMid = canvasSum()
        // Liveness: every move reached the parent as a live write.
        expect(log.filter((c) => c.live).length).toBe(moves)
        pointerSequence([{ type: "up", x: start.x, y: start.y - h * 0.3 }])
        expect(`point followed ${seen.every((x) => x === "true")}; curve moved ${sumMid !== sum0}; ${after.commits - before.commits} commits, ${after.updates - before.updates} host updates over ${moves} moves`)
            .toBe(`point followed true; curve moved true; 0 commits, 0 host updates over ${moves} moves`)
        expect(log[log.length - 1].live).toBe(false)
        flushAll()
        const back = centre(point(2))
        expect(`point back ${Math.abs(back.y - start.y) < 1}; curve back ${canvasSum() === sum0}`).toBe("point back true; curve back true")
    })

    test("a press on the canvas adds a point (one render), then its drag commits nothing; release shows the parent's five", () => {
        const log = mount()
        const c = getRect(CANVAS)
        const x = c.x + c.width * 0.125, y = c.y + c.height * 0.3
        const c0 = getCommitCount()
        pointerSequence([{ type: "down", x, y }])
        const atPress = getCommitCount() - c0
        // Liveness: the press added a sixth point.
        expect(elementExists(point(5))).toBe(true)
        const c1 = getCommitCount()
        for (let i = 1; i <= 6; i++) pointerSequence([{ type: "move", x, y: y + i * 3 }])
        const mid = getCommitCount() - c1
        expect(Math.abs(centre(point(1)).y - (y + 18)) < 1.5).toBe(true)
        pointerSequence([{ type: "up", x, y: y + 18 }])
        flushAll()
        expect(`commits at the press ${atPress}, during the drag ${mid}; points after ${elementExists(point(5)) ? 6 : 5}; final ${log[log.length - 1].live ? "live" : "commit"}`)
            .toBe("commits at the press 1, during the drag 0; points after 5; final commit")
    })

    type End = "up outside the window" | "the window loses focus" | "unmount"
    for (const end of ["up outside the window", "the window loses focus", "unmount"] as End[]) {
        test(`a point's drag ends (${end}): the editor shows the parent's curve, and the next drag works`, () => {
            const log = mount()
            const start = centre(point(2))
            pointerSequence([{ type: "down", x: start.x, y: start.y }])
            for (const dy of [6, 12, 18]) pointerSequence([{ type: "move", x: start.x, y: start.y - dy }])
            // Liveness: mid-drag the point sits at the drag's value, not the parent's.
            expect(Math.abs(centre(point(2)).y - (start.y - 18)) < 1.5).toBe(true)
            try {
                if (end === "up outside the window") pointerSequence([{ type: "move", x: -60, y: start.y }, { type: "move", x: -120, y: -40 }, { type: "up", x: -120, y: -40 }])
                else if (end === "the window loses focus") expect(magerie.injectWindowDeactivate()).toBe(true)
                else mountTestHarness(<View />)
                flushAll()
                if (end === "unmount") {
                    mountTestHarness(<CurveParams log={log} />)
                    advanceFrames(2)
                } else {
                    expect(log[log.length - 1].live).toBe(false)
                }
                expect(Math.abs(centre(point(2)).y - start.y) < 1).toBe(true)
                // Nothing of the drag is stuck: the next one moves the point and lets go.
                pointerSequence([{ type: "down", x: start.x, y: start.y }, { type: "move", x: start.x, y: start.y - 10 }])
                expect(Math.abs(centre(point(2)).y - (start.y - 10)) < 1.5).toBe(true)
                pointerSequence([{ type: "up", x: start.x, y: start.y - 10 }])
                flushAll()
                expect(Math.abs(centre(point(2)).y - start.y) < 1).toBe(true)
            } finally {
                if (end === "the window loses focus") magerie._sendOSFocusForTests?.(true)
            }
        })
    }

    test("a parent that takes the commit renders once at release, and the point stays where it was dropped", () => {
        const log = mount(true)
        const start = centre(point(2))
        pointerSequence([{ type: "down", x: start.x, y: start.y }])
        for (const dy of [6, 12, 18]) pointerSequence([{ type: "move", x: start.x, y: start.y - dy }])
        const c0 = getCommitCount()
        pointerSequence([{ type: "up", x: start.x, y: start.y - 18 }])
        const commits = getCommitCount() - c0
        flushAll()
        expect(`${log[log.length - 1].live ? "live" : "commit"}; commits at release ${commits}; point at the drop ${Math.abs(centre(point(2)).y - (start.y - 18)) < 1.5}`)
            .toBe("commit; commits at release 1; point at the drop true")
    })
})
