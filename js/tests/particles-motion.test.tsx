// Particles that move (job D, docs/archive/design/particles-motion-design.md): Still / Flow /
// Burst, closed-form in time. Pins, in the order the design promises them:
//   - Still is today's spray exactly (reference values from the pre-motion
//     code, rounded so a last-bit float difference cannot flake them) and
//     ignores the clock.
//   - Flow and Burst loop exactly at Loop, and move in between.
//   - Motion never touches placement's draws; Count stays index-stable.
//   - Time-dependence is decided PER NODE from params: a Still Particles
//     never re-runs on a playback tick; a moving one does; flipping Motion
//     moves it between the two (the engine refinement).
//   - A playback tick only moves a field built once per (params, size): the
//     GPU gets computeParticles' list bit for bit, in one reused buffer.
//   - A bake-shaped run (setTime(i/fps) -> execute, as useVideoRender does)
//     gives identical pixels at t = 0 and t = Loop.
//   - The panel shows the Motion rows only while moving.

import { describe, test, expect, describeIf, beforeEach, mountTestHarness, expectElement, elementExists, auditLayout } from "./framework"
import { NativePipelineEngine, isGPUAvailable } from "../src/pipeline"
import type { ExecutableNode, GPUContext } from "../src/pipeline/types"
import type { ParticlesParams } from "../src/node-types"
import { createMockContext, createMockGPU } from "./test-helpers"
import type { NodeType, NodeParamsMap } from "../src/document"
import {
    computeParticles, flattenParticles, getNodeRegistry, particlesNode,
    isTimeDependentType, isTimeDependentNode, subgraphHasTimeDependentNodes,
} from "../src/nodes"
import type { Particle } from "../src/nodes"
import { View } from "magerie-react"
import { NodeParameters, calculateNodeMinSize } from "../src/node-graph"

type P = Record<string, unknown>

function maxDiff(a: Particle[], b: Particle[]): number {
    let m = 0
    for (let i = 0; i < a.length; i++) {
        m = Math.max(m, Math.abs(a[i].cx - b[i].cx), Math.abs(a[i].cy - b[i].cy),
            Math.abs(a[i].opacity - b[i].opacity), Math.abs(a[i].rotation - b[i].rotation))
    }
    return m
}

/** Distance between two angles, radians, ignoring whole turns. */
function angleGap(a: number, b: number): number {
    const d = ((a - b) % (2 * Math.PI) + 3 * Math.PI) % (2 * Math.PI) - Math.PI
    return Math.abs(d)
}

// Still: today's spray

describe("particles motion - Still is today's spray", () => {
    // Computed from origin/main's core.ts (before motion) with the same
    // checksum: each flat value rounded to 1e-6, weighted by (i % 7) + 1.
    const REFERENCE: Array<{ p: P; w: number; h: number; n: number; sum: number; head: number[] }> = [
        { p: {}, w: 256, h: 256, n: 4800, sum: 417570.724,
            head: [128.883997, 128.065129, 7.532209, 0.449514, 0.856434, 2.547968, 0, 0.662745, 0.611765, 0.921569, 0, 0] },
        { p: { shape: "streak", count: 900, distribution: "fill", seed: 42, rotationRange: 90, streakLength: 6 }, w: 320, h: 180, n: 10800, sum: 944245.43,
            head: [192.353201, 80.692301, 4.736096, 0.434867, 0.752444, 0.82717, 6, 0.729412, 0.043137, 0.403922, 0, 0] },
        { p: { shape: "ring", count: 50, spread: 0.4, falloff: 0.9, seed: 3, sizeMin: 0.02, sizeMax: 0.1 }, w: 128, h: 200, n: 600, sum: 35004.763,
            head: [63.999379, 99.994878, 7.231408, 0.137464, 0.928902, 3.023346, 0.3, 0.901961, 0.815686, 0.752941, 0, 0] },
    ]

    test("the flat particle list matches the pre-motion code, for three param sets", () => {
        for (const r of REFERENCE) {
            // Motion "still" and the new Origin defaults, spelled out, change nothing.
            for (const p of [r.p, { ...r.p, motion: "still", originX: 0.5, originY: 0.5 }]) {
                const flat = flattenParticles(computeParticles(p as never, r.w, r.h, 0), (r.p.seed as number) ?? 7)
                expect(flat.length).toBe(r.n)
                let sum = 0
                for (let i = 0; i < flat.length; i++) sum += Math.round(flat[i] * 1e6) / 1e6 * ((i % 7) + 1)
                expect(Math.abs(sum - r.sum)).toBeLessThan(0.05)
                for (let i = 0; i < 12; i++) expect(Math.abs(flat[i] - r.head[i])).toBeLessThan(1e-5)
            }
        }
    })

    test("Still ignores the clock", () => {
        const a = computeParticles({} as never, 200, 120, 0)
        const b = computeParticles({} as never, 200, 120, 7.25)
        expect(a.length).toBe(400)
        expect(maxDiff(a, b)).toBe(0)
    })

    test("Origin moves a radial cloud", () => {
        const ps = computeParticles({ originX: 0.2, originY: 0.8, spread: 0.1, count: 300 } as never, 400, 200, 0)
        const mx = ps.reduce((s, q) => s + q.cx, 0) / ps.length
        const my = ps.reduce((s, q) => s + q.cy, 0) / ps.length
        expect(Math.abs(mx - 80)).toBeLessThan(6)
        expect(Math.abs(my - 160)).toBeLessThan(6)
    })
})

// Flow

describe("particles motion - Flow", () => {
    const W = 320, H = 180

    test("loops exactly at Loop, and moves in between", () => {
        for (const p of [
            { motion: "flow", shape: "streak", direction: 100, loop: 4, count: 300 },
            { motion: "flow", direction: 45, sway: 0.03, loop: 6, speedMin: 0.05, speedMax: 0.2, count: 300 },
            { motion: "flow", direction: 90, angleVariation: 360, loop: 5, count: 300 },
        ]) {
            const a = computeParticles(p as never, W, H, 0)
            const mid = computeParticles(p as never, W, H, p.loop / 2)
            const end = computeParticles(p as never, W, H, p.loop)
            expect(maxDiff(a, mid)).toBeGreaterThan(5)       // liveness: it moved
            expect(maxDiff(a, end)).toBeLessThan(1e-6)       // and came back exactly
        }
    })

    test("keeps about Count particles on screen, straight or diagonal", () => {
        for (const direction of [90, 45, 200]) {
            for (const t of [0, 1.7]) {
                const ps = computeParticles({ motion: "flow", direction, count: 300 } as never, W, H, t)
                const on = ps.filter(q => q.cx >= 0 && q.cx < W && q.cy >= 0 && q.cy < H).length
                expect(on).toBeGreaterThan(240)
                expect(on).toBeLessThan(360)
            }
        }
    })

    test("Point Along Motion aims every streak along the Direction", () => {
        const p = { motion: "flow", shape: "streak", direction: 100, angleVariation: 0, count: 200 }
        const ps = computeParticles(p as never, W, H, 1.1)
        for (const q of ps) expect(angleGap(q.rotation, 100 * Math.PI / 180)).toBeLessThan(1e-6)
        // Off: the Rotation Range spin comes back (liveness of the toggle).
        const off = computeParticles({ ...p, alignToMotion: false } as never, W, H, 1.1)
        expect(off.some(q => angleGap(q.rotation, 100 * Math.PI / 180) > 0.2)).toBe(true)
    })

    test("motion never touches a particle's size, softness or opacity", () => {
        const still = computeParticles({ count: 200 } as never, W, H, 0)
        const flow = computeParticles({ count: 200, motion: "flow" } as never, W, H, 2.3)
        for (let i = 0; i < still.length; i++) {
            expect(flow[i].idx).toBe(still[i].idx)
            expect(flow[i].radius).toBe(still[i].radius)
            expect(flow[i].softness).toBe(still[i].softness)
            expect(flow[i].opacity).toBe(still[i].opacity)
        }
    })

    test("changing Count adds or removes particles without moving the rest", () => {
        const a = computeParticles({ motion: "flow", count: 200 } as never, W, H, 1.3)
        const b = computeParticles({ motion: "flow", count: 300 } as never, W, H, 1.3)
        expect(b.length).toBeGreaterThan(a.length)
        expect(maxDiff(a, b.slice(0, a.length))).toBe(0)
    })

    test("the ID colour of a particle does not change as it moves", () => {
        const p = { motion: "flow", count: 50, seed: 11 }
        const f0 = flattenParticles(computeParticles(p as never, W, H, 0), 11)
        const f1 = flattenParticles(computeParticles(p as never, W, H, 3.1), 11)
        let moved = 0
        for (let i = 0; i < f0.length; i += 12) {
            if (f0[i] !== f1[i]) moved++
            expect([f1[i + 7], f1[i + 8], f1[i + 9]]).toEqual([f0[i + 7], f0[i + 8], f0[i + 9]])
        }
        expect(moved).toBeGreaterThan(40)
    })
})

// Burst

describe("particles motion - Burst", () => {
    test("loops exactly at Loop, and moves in between", () => {
        const p = { motion: "burst", shape: "streak", gravity: 1, life: 0.8, loop: 3, angleVariation: 60, direction: 270, originY: 0.9, count: 300 }
        const a = computeParticles(p as never, 320, 180, 0)
        expect(maxDiff(a, computeParticles(p as never, 320, 180, 1.4))).toBeGreaterThan(5)
        expect(maxDiff(a, computeParticles(p as never, 320, 180, 3))).toBeLessThan(1e-6)
    })

    test("a particle launched up rises, falls under gravity, and fades before it is reborn", () => {
        // One particle, fixed speed and heading, a 1 s life on a 1 s loop so
        // its phase is known relative to t.
        const p = { motion: "burst", direction: 270, gravity: 1, life: 1, loop: 1, speedMin: 0.5, speedMax: 0.5, angleVariation: 0, spread: 0.01, count: 1 }
        const at = (t: number) => computeParticles(p as never, 200, 200, t)[0]
        // Sample one life densely and find the top of the arc.
        const ys: number[] = [], ops: number[] = []
        for (let i = 0; i < 100; i++) { const q = at(i / 100); ys.push(q.cy); ops.push(q.opacity) }
        const top = Math.min(...ys)
        const birth = Math.max(...ys)
        expect(birth - top).toBeGreaterThan(10)                // it climbs...
        // ...and the frame after the highest point is lower again (it falls):
        const iTop = ys.indexOf(top)
        expect(ys[(iTop + 10) % 100]).toBeGreaterThan(top + 0.5)
        // Fades: somewhere in its life it is near-invisible (end of life).
        expect(Math.min(...ops)).toBeLessThan(0.1)
        expect(Math.max(...ops)).toBeGreaterThan(0.6)
    })

    test("Origin places the emitter", () => {
        const p = { motion: "burst", originX: 0.25, originY: 0.75, spread: 0.02, speedMin: 0, speedMax: 0, gravity: 0, count: 200 }
        const ps = computeParticles(p as never, 400, 400, 0.37)
        const mx = ps.reduce((s, q) => s + q.cx, 0) / ps.length
        const my = ps.reduce((s, q) => s + q.cy, 0) / ps.length
        expect(Math.abs(mx - 100)).toBeLessThan(4)
        expect(Math.abs(my - 300)).toBeLessThan(4)
    })
})

// Time-dependence per node (the engine refinement)

function particlesExec(id: string, overrides: P = {}): ExecutableNode {
    const def = getNodeRegistry().get("particles")!
    return {
        id, type: "particles" as NodeType, x: 0, y: 0, label: id,
        inputs: def.ports.inputs.map(p => ({ id: p.id, name: p.name, type: p.type })),
        outputs: def.ports.outputs.map(p => ({ id: p.id, name: p.name, type: p.type })),
        params: { ...(def.getDefaultParams() as unknown as P), width: 32, height: 32, count: 40, ...overrides } as NodeParamsMap[NodeType],
    } as ExecutableNode
}

describe("particles motion - time-dependence is decided per node", () => {
    test("the registry reads Motion: Still is static, Flow and Burst read the clock", () => {
        expect(isTimeDependentNode({ type: "particles", params: { motion: "still" } })).toBe(false)
        expect(isTimeDependentNode({ type: "particles", params: {} })).toBe(false)
        expect(isTimeDependentNode({ type: "particles", params: { motion: "flow" } })).toBe(true)
        expect(isTimeDependentNode({ type: "particles", params: { motion: "burst" } })).toBe(true)
        // The type alone is not "always time-dependent"...
        expect(isTimeDependentType("particles")).toBe(false)
        // ...and a boolean type keeps working through the node form.
        expect(isTimeDependentNode({ type: "time" })).toBe(true)
        expect(isTimeDependentNode({ type: "blur" })).toBe(false)
        // Filter interiors see it too.
        expect(subgraphHasTimeDependentNodes([{ type: "blur" }, { type: "particles", params: { motion: "flow" } }])).toBe(true)
        expect(subgraphHasTimeDependentNodes([{ type: "blur" }, { type: "particles", params: { motion: "still" } }])).toBe(false)
    })

    let engine: NativePipelineEngine
    beforeEach(() => {
        engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
    })

    async function tickState(id: string): Promise<string | undefined> {
        await engine.execute()
        expect(engine.getState().nodeStates.get(id)).toBe("clean")    // liveness: it ran
        engine.setIsPlaying(true)
        engine.setTime(1.25)
        engine.invalidateTimeNodes()
        return engine.getState().nodeStates.get(id)
    }

    test("a Still Particles stays clean on a playback tick; a moving one is re-run", async () => {
        engine.setGraph([particlesExec("still")], [])
        expect(await tickState("still")).toBe("clean")
        engine.setGraph([particlesExec("flow", { motion: "flow" })], [])
        expect(await tickState("flow")).toBe("dirty")
        engine.setGraph([particlesExec("burst", { motion: "burst" })], [])
        expect(await tickState("burst")).toBe("dirty")
    })

    test("flipping Motion moves a node into and out of the tick set", async () => {
        engine.addNode(particlesExec("p"))
        expect(await tickState("p")).toBe("clean")
        engine.updateNodeParams("p", { motion: "flow" } as never)
        expect(await tickState("p")).toBe("dirty")
        engine.updateNodeParams("p", { motion: "still" } as never)
        expect(await tickState("p")).toBe("clean")
    })
})

// A tick moves a cached field (#1055)

describe("particles motion - a playback tick moves a cached field", () => {
    // More param sets than the cache holds, so the runs below evict and rebuild.
    const SETS: Array<[P, number, number]> = [
        [{}, 96, 96],
        [{ motion: "flow", shape: "streak", direction: 100, loop: 4, count: 300, sway: 0.02 }, 320, 180],
        [{ motion: "flow", direction: 200, distribution: "fill", count: 250, angleVariation: 90, shape: "ring" }, 211, 133],
        [{ motion: "flow", shape: "streak", count: 200, loop: 2, direction: 80, sway: 0.01, seed: 3 }, 512, 512],
        [{ motion: "burst", shape: "streak", gravity: 1, life: 0.8, loop: 3, angleVariation: 60, direction: 270, originY: 0.9, count: 300, sway: 0.02 }, 320, 180],
        [{ motion: "burst", distribution: "fill", gravity: -0.4, life: 2, count: 250, shape: "ring", alignToMotion: false }, 300, 300],
    ]

    function fullParams(p: P, w: number, h: number): ParticlesParams {
        return { ...particlesNode.getDefaultParams(), ...p, width: w, height: h } as ParticlesParams
    }

    /** The particle list the executor hands the GPU at `time`. */
    async function gpuList(params: ParticlesParams, time: number): Promise<Float32Array | number[]> {
        let list: Float32Array | number[] | null = null
        const { gpu } = createMockGPU({
            applyParticles(_w, _h, particles) {
                list = particles
                return { imageId: "img", idId: "id" }
            },
        })
        await particlesNode.execute(params, createMockContext({ nodeId: "p", time, isPlaying: true, gpu: gpu as GPUContext }))
        if (!list) throw new Error("the executor did not call applyParticles")
        return list
    }

    test("the list a tick hands the GPU is computeParticles' bit for bit, through scrubs and cache evictions", async () => {
        for (const t of [0, 0.37, 1.9, 5.3, 0.2, 3]) {
            for (const [p, w, h] of SETS) {
                const params = fullParams(p, w, h)
                const want = Float32Array.from(flattenParticles(computeParticles(params, w, h, t), params.seed ?? 7))
                const got = Float32Array.from(await gpuList(params, t))
                let differ = 0
                for (let i = 0; i < want.length; i++) if (!Object.is(got[i], want[i])) differ++
                expect(`${JSON.stringify(p)} at ${t}: ${got.length} floats, ${differ} differ`)
                    .toBe(`${JSON.stringify(p)} at ${t}: ${want.length} floats, 0 differ`)
            }
        }
    })

    test("ticks reuse one field: the same buffer, moved; colour keeps it, placement rebuilds it", async () => {
        const params = fullParams({ motion: "flow", shape: "streak", count: 200, loop: 2, direction: 80 }, 128, 128)
        const first = await gpuList(params, 0.1)
        const atFirst = Float32Array.from(first)
        const second = await gpuList(params, 0.2)
        expect(first instanceof Float32Array).toBe(true)
        expect(second).toBe(first)
        let moved = 0
        for (let i = 0; i < atFirst.length; i += 12) if (atFirst[i] !== second[i]) moved++
        expect(moved).toBeGreaterThan(100)
        // Colour and background are not placement.
        expect(await gpuList({ ...params, color: "#ff0000", bgColor: "#000000" }, 0.3)).toBe(first)
        expect(await gpuList({ ...params, speedMax: 0.9 }, 0.3)).not.toBe(first)
    })
})

// A bake-shaped run loops

describeIf(isGPUAvailable(), "particles motion - a video bake of a Loop closes", () => {
    test("pixels at t = 0 and t = Loop are identical; t = Loop / 2 differs", async () => {
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        engine.setGraph([particlesExec("p", { motion: "flow", shape: "streak", direction: 100, loop: 2, count: 60, width: 64, height: 64, sizeMin: 0.03, sizeMax: 0.06 })], [])
        engine.setIsPlaying(true)
        engine.setFixedStepDt(1 / 30)
        const frame = async (t: number): Promise<Uint8Array> => {
            engine.setTime(t)
            engine.invalidateTimeNodes()
            await engine.execute()
            const out = engine.getNodeOutput("p", "out-image")
            if (!out || out.type !== "image" || !out.handle.isGPU) throw new Error("no GPU image")
            const rb = magerie.gpu!.readbackTexture(out.handle.textureId)
            if (!rb) throw new Error("readback failed")
            return new Uint8Array(rb.data)
        }
        const f0 = await frame(0)
        const fMid = await frame(1)
        const fEnd = await frame(2)
        let diffMid = 0, diffEnd = 0, ink = 0
        for (let i = 0; i < f0.length; i++) {
            if (f0[i] !== fMid[i]) diffMid++
            if (f0[i] !== fEnd[i]) diffEnd++
            if ((i & 3) === 3 && f0[i] > 0) ink++
        }
        expect(ink).toBeGreaterThan(50)        // liveness: something is drawn
        expect(diffMid).toBeGreaterThan(100)   // it moved
        expect(diffEnd).toBe(0)                // and the loop closes exactly
    })
})

// The panel

function mountPanel(overrides: P): void {
    const params = { ...(particlesNode.getDefaultParams() as unknown as P), ...overrides }
    // At the node's own spawn width, so the audit sees the real row widths.
    const width = calculateNodeMinSize("particles", params).width
    mountTestHarness(
        <View testID="panel-root" style={{ width }}>
            <NodeParameters nodeId="n1" nodeType="particles" params={params} onChange={() => {}} />
        </View>,
    )
}

describe("particles motion - the panel shows Motion rows only while moving", () => {
    test("Still: no Motion section; Layout and Origin as today", () => {
        mountPanel({})
        expect(elementExists("select-control-n1-motion-value")).toBe(true)
        expect(elementExists("param-group-motion-n1")).toBe(false)
        expect(elementExists("param-track-n1-direction")).toBe(false)
        expect(elementExists("select-control-n1-distribution-value")).toBe(true)
        expect(elementExists("param-track-n1-originX")).toBe(true)
    })

    test("Flow with streaks: Motion rows, no Gravity / Life, Layout folded away; layout is clean", () => {
        mountPanel({ motion: "flow", shape: "streak" })
        expect(elementExists("param-group-motion-n1")).toBe(true)
        for (const id of ["param-track-n1-direction", "param-range-n1-speedMin", "param-track-n1-angleVariation",
            "param-track-n1-sway", "toggle-control-n1-alignToMotion", "param-track-n1-loop"]) {
            expectElement(id).toBeVisible()
            expectElement(id).toBeInsideOf("panel-root")
        }
        expect(elementExists("param-track-n1-gravity")).toBe(false)
        expect(elementExists("param-track-n1-life")).toBe(false)
        expect(elementExists("select-control-n1-distribution-value")).toBe(false)
        expect(elementExists("param-track-n1-originX")).toBe(false)
        expect(auditLayout("panel-root").filter(i => i.severity === "error")).toHaveLength(0)
    })

    test("Burst: Gravity, Life and the emitter's Layout and Origin", () => {
        mountPanel({ motion: "burst" })
        for (const id of ["param-track-n1-gravity", "param-track-n1-life", "param-track-n1-originY"]) {
            expectElement(id).toBeVisible()
        }
        expect(elementExists("select-control-n1-distribution-value")).toBe(true)
        // Point Along Motion is a streak control.
        expect(elementExists("toggle-control-n1-alignToMotion")).toBe(false)
        expect(auditLayout("panel-root").filter(i => i.severity === "error")).toHaveLength(0)
    })

    test("a moving node spawns taller than a still one (sizing counts the Motion rows)", () => {
        const still = calculateNodeMinSize("particles", particlesNode.getDefaultParams() as unknown as P)
        const flow = calculateNodeMinSize("particles", { ...(particlesNode.getDefaultParams() as unknown as P), motion: "flow" })
        expect(still.height).toBeGreaterThan(40)
        expect(flow.height).toBeGreaterThan(still.height)
    })
})
