// Particles node (2026-09): a procedural spray of analytic discs / rings /
// streaks. The kernel-parity fixtures pin exact bytes on both platforms; this
// file pins the CONTRACT - placement determinism, the coverage math, and what
// the real GPU output must look like (softness is exact, rings are hollow,
// streaks are long, blends differ, IDs are distinct, thousands render).

import { describe, test, expect, describeIf, skip, missing, maxAdjacentStep } from "./framework"
import { createMockContext } from "./test-helpers"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import type { ExecutionContext } from "../src/pipeline"
import {
    computeParticles, flattenParticles, particleCoverage, particleExtent,
    PARTICLE_FLOATS, PARTICLE_SHAPE_INDEX, getNodeRegistry, particlesNode,
} from "../src/nodes"
import type { ParticlesParams } from "../src/node-types"
import { createDocument, openDocumentForEdit } from "../src/document"
import type { AnyDocumentNode } from "../src/document"
import { createGraphNode, documentNodesToGraphNodes } from "../src/node-graph"
import { getFS, hasNativeFS } from "../src/fs"

const S = 64

function alphaOf(textureId: string, w = S): { a: number[]; rgb: number[] } {
    const rb = magerie.gpu!.readbackTexture(textureId)
    if (!rb) throw new Error("readback failed")
    const b = new Uint8Array(rb.data)
    const a: number[] = []
    const rgb: number[] = []
    for (let i = 0; i < b.length; i += 4) { a.push(b[i + 3]); rgb.push(b[i], b[i + 1], b[i + 2]) }
    if (a.length !== w * (b.length / 4 / w)) throw new Error("size mismatch")
    return { a, rgb }
}


function partialCount(v: number[]): number {
    let n = 0
    for (const a of v) if (a > 8 && a < 247) n++
    return n
}

/** One particle row, centred, radius r, with the given shape extra. */
function one(radius: number, softness: number, opacity = 1, rotation = 0, extra = 0, cx = S / 2, cy = S / 2): number[] {
    return flattenParticles([{ cx, cy, radius, softness, opacity, rotation, extra, idx: 0 }], 1)
}

// Placement + packing (no device)

describe("particles - placement", () => {
    test("deterministic per seed, count honoured, ranges honoured", () => {
        const a = computeParticles({ seed: 3, count: 500, sizeMin: 0.01, sizeMax: 0.02, softnessMin: 0.2, softnessMax: 0.3, opacityMin: 0.5, opacityMax: 0.6 }, 200, 100)
        const b = computeParticles({ seed: 3, count: 500, sizeMin: 0.01, sizeMax: 0.02, softnessMin: 0.2, softnessMax: 0.3, opacityMin: 0.5, opacityMax: 0.6 }, 200, 100)
        expect(a.length).toBe(500)
        expect(JSON.stringify(a)).toBe(JSON.stringify(b))
        for (const p of a) {
            // Sizes scale with the SHORTER side (100 px here).
            expect(p.radius).toBeGreaterThanOrEqual(1)
            expect(p.radius).toBeLessThanOrEqual(2)
            expect(p.softness).toBeGreaterThanOrEqual(0.2)
            expect(p.softness).toBeLessThanOrEqual(0.3)
            expect(p.opacity).toBeGreaterThanOrEqual(0.5)
            expect(p.opacity).toBeLessThanOrEqual(0.6)
        }
        expect(computeParticles({ seed: 4, count: 500 }, 200, 100)[0].cx).not.toBe(a[0].cx)
    })

    test("changing a range never moves the other particles (fixed draws per particle)", () => {
        const base = computeParticles({ seed: 9, count: 200 }, 300, 300)
        const soft = computeParticles({ seed: 9, count: 200, softnessMin: 0.9, softnessMax: 1 }, 300, 300)
        const ring = computeParticles({ seed: 9, count: 200, shape: "ring", ringThickness: 0.5 }, 300, 300)
        for (let i = 0; i < base.length; i++) {
            expect([soft[i].cx, soft[i].cy, soft[i].radius, soft[i].opacity]).toEqual([base[i].cx, base[i].cy, base[i].radius, base[i].opacity])
            expect([ring[i].cx, ring[i].cy]).toEqual([base[i].cx, base[i].cy])
            expect(ring[i].extra).toBe(0.5)
        }
    })

    test("radial stays inside the spread ellipse and gathers at the centre with falloff", () => {
        const W = 400, H = 200
        const even = computeParticles({ seed: 1, count: 2000, distribution: "radial", spread: 0.8, falloff: 0 }, W, H)
        const dense = computeParticles({ seed: 1, count: 2000, distribution: "radial", spread: 0.8, falloff: 1 }, W, H)
        const norm = (p: { cx: number; cy: number }) => Math.hypot((p.cx - W / 2) / (W / 2), (p.cy - H / 2) / (H / 2))
        for (const p of even) expect(norm(p)).toBeLessThanOrEqual(0.8 + 1e-9)
        const inner = (ps: typeof even) => ps.filter(p => norm(p) < 0.3).length
        // Uniform over the disc puts ~ (0.3/0.8)^2 = 14% inside r < 0.3;
        // full falloff puts most of it there.
        expect(inner(even)).toBeLessThan(2000 * 0.25)
        expect(inner(dense)).toBeGreaterThan(2000 * 0.6)
    })

    test("fill covers the whole output, including the corners", () => {
        const ps = computeParticles({ seed: 5, count: 4000, distribution: "fill" }, 100, 100)
        const corner = ps.filter(p => p.cx < 10 && p.cy < 10).length
        expect(corner).toBeGreaterThan(20)   // ~1% of 4000 = 40 expected
        for (const p of ps) { expect(p.cx).toBeLessThanOrEqual(100); expect(p.cy).toBeLessThanOrEqual(100) }
    })

    test("packing is 12 floats per particle with the ID colour in slots 7..9", () => {
        const flat = flattenParticles(computeParticles({ seed: 2, count: 3 }, 64, 64), 2)
        expect(flat.length).toBe(3 * PARTICLE_FLOATS)
        for (let i = 0; i < 3; i++) {
            const o = i * PARTICLE_FLOATS
            expect(flat[o + 7]).toBeGreaterThanOrEqual(0)
            expect(flat[o + 7]).toBeLessThanOrEqual(1)
            expect([flat[o + 10], flat[o + 11]]).toEqual([0, 0])
        }
        // Distinct IDs per particle.
        const ids = new Set([0, 1, 2].map(i => flat.slice(i * 12 + 7, i * 12 + 10).join(",")))
        expect(ids.size).toBe(3)
    })
})

describe("particles - coverage math", () => {
    const disc = (softness: number) => ({ cx: 0, cy: 0, radius: 10, softness, opacity: 1, rotation: 0, extra: 0, idx: 0 })

    test("a hard disc is 1 inside, 0 outside, with a 1 px anti-aliased edge", () => {
        expect(particleCoverage(disc(0), "disc", 0, 0)).toBe(1)
        expect(particleCoverage(disc(0), "disc", 8.9, 0)).toBe(1)
        expect(particleCoverage(disc(0), "disc", 10.1, 0)).toBe(0)
        const mid = particleCoverage(disc(0), "disc", 9.5, 0)
        expect(mid).toBeGreaterThan(0.4)
        expect(mid).toBeLessThan(0.6)
    })

    test("softness widens the ramp toward the centre; softness 1 ramps from the centre", () => {
        expect(particleCoverage(disc(0.5), "disc", 4.9, 0)).toBe(1)
        expect(particleCoverage(disc(0.5), "disc", 7.5, 0)).toBeGreaterThan(0.4)
        expect(particleCoverage(disc(0.5), "disc", 7.5, 0)).toBeLessThan(0.6)
        expect(particleCoverage(disc(1), "disc", 0.5, 0)).toBeLessThan(1)
        expect(particleCoverage(disc(1), "disc", 5, 0)).toBeGreaterThan(0.4)
        expect(particleCoverage(disc(1), "disc", 5, 0)).toBeLessThan(0.6)
    })

    test("ring is hollow at the centre and covers its mid-circle; streak is long along its rotation", () => {
        const ring = { ...disc(0), extra: 0.4 }
        expect(particleCoverage(ring, "ring", 0, 0)).toBe(0)
        expect(particleCoverage(ring, "ring", 8, 0)).toBe(1)   // mid-circle radius = 10 - 2 = 8
        const streak = { ...disc(0), radius: 3, extra: 5, rotation: 0 }
        expect(particleCoverage(streak, "streak", 12, 0)).toBe(1)   // half-length = 3 * 4 = 12
        expect(particleCoverage(streak, "streak", 0, 4)).toBe(0)
        expect(particleExtent(streak, "streak")).toBe(16)
        expect(particleExtent(streak, "disc")).toBe(4)
    })
})

// Node surface + CPU executor

describe("particles - node", () => {
    test("is registered with two image outputs and the documented defaults", () => {
        const def = getNodeRegistry().get("particles")
        // The registry decorates the definition (the animatable `count` mints
        // an in-param port), so compare identity fields, not the object.
        expect(def?.type).toBe(particlesNode.type)
        expect(def!.ports.outputs.map(p => p.id)).toEqual(["out-image", "out-id"])
        const d = def!.getDefaultParams() as ParticlesParams
        expect(d.shape).toBe("disc")
        expect(d.distribution).toBe("radial")
        expect(d.count).toBe(400)
        expect(PARTICLE_SHAPE_INDEX[d.shape]).toBe(0)
    })

    test("the CPU rasterizer paints a centred disc and its ID", async () => {
        const ctx = createMockContext({ nodeId: "p", outputSize: { width: 32, height: 32 } })
        const params: ParticlesParams = {
            ...particlesNode.getDefaultParams(),
            count: 1, distribution: "radial", spread: 0.01, falloff: 0,
            sizeMin: 0.25, sizeMax: 0.25, softnessMin: 0, softnessMax: 0, opacityMin: 1, opacityMax: 1,
            width: 32, height: 32, bgColor: "#00000000",
        }
        const out = await particlesNode.execute(params, ctx)
        const img = out[0].output
        const id = out[1].output
        if (img.type !== "image" || img.handle.isGPU || id.type !== "image" || id.handle.isGPU) throw new Error("expected CPU images")
        const at = (d: Uint8Array, x: number, y: number) => Array.from(d.slice((y * 32 + x) * 4, (y * 32 + x) * 4 + 4))
        expect(at(img.handle.data, 16, 16)).toEqual([255, 255, 255, 255])
        expect(at(img.handle.data, 1, 1)[3]).toBe(0)
        expect(at(id.handle.data, 16, 16)[3]).toBe(255)
        expect(at(id.handle.data, 1, 1)[3]).toBe(0)
    })
})

// Background: black by default; boards made before keep
// the transparent background they were made with.

function cpuContext(): ExecutionContext {
    return createMockContext({ nodeId: "p", outputSize: { width: 16, height: 16 } })
}

/** The output's pixel at a corner no particle reaches (count 0). */
async function emptyPixel(params: ParticlesParams): Promise<number[]> {
    const out = await particlesNode.execute({ ...params, count: 0, width: 16, height: 16 }, cpuContext())
    const img = out[0].output
    if (img.type !== "image" || img.handle.isGPU) throw new Error("expected a CPU image")
    return Array.from(img.handle.data.slice(0, 4))
}

describe("particles - background", () => {
    test("a new Particles node has an opaque black background", async () => {
        const fresh = createGraphNode({ type: "particles", x: 0, y: 0, id: "p" })
        expect((fresh.params as unknown as ParticlesParams).bgColor).toBe("#000000")
        expect(await emptyPixel(fresh.params as unknown as ParticlesParams)).toEqual([0, 0, 0, 255])
    })

    test("a saved node without the key restores transparent (the default it was made with)", async () => {
        const { bgColor: _drop, ...older } = particlesNode.getDefaultParams()
        const restored = createGraphNode({ type: "particles", x: 0, y: 0, id: "p", params: older, restoring: true })
        expect((restored.params as unknown as ParticlesParams).bgColor).toBe("#00000000")
        expect((await emptyPixel(restored.params as unknown as ParticlesParams))[3]).toBe(0)
    })

    test("an old board opens with its Particles still transparent; set colours stay", () => {
        if (!hasNativeFS()) return skip(missing("fs"))
        const fs = getFS()
        const dir = fs.join(fs.tempDir, `magerie-particles-bg-${Date.now()}-${Math.floor(Math.random() * 10000)}`)
        fs.mkdir(dir)
        const path = fs.join(dir, "old.mage")
        const { bgColor: _drop, ...older } = particlesNode.getDefaultParams()
        const node = (id: string, params: Record<string, unknown>): AnyDocumentNode =>
            ({ id, type: "particles", x: 0, y: 0, label: "Spray", inputs: [], outputs: [], params } as unknown as AnyDocumentNode)
        const created = createDocument(path, "Old")
        if (!created.ok) throw new Error(created.error.message)
        // Three nodes as boards hold them: one saved before the key existed
        // (it falls back), one saved with the old default written out, one
        // with a colour the person set.
        created.value.updateGraph({ nodes: [
            node("missing", older),
            node("explicit", { ...older, bgColor: "#00000000" }),
            node("red", { ...older, bgColor: "#ff0000" }),
        ], connections: [] })
        expect(created.value.save().ok).toBe(true)
        created.value.close()

        const opened = openDocumentForEdit(path, getNodeRegistry())
        expect(opened.ok).toBe(true)
        if (!opened.ok) return
        // The board's nodes, as the app builds them from the opened file.
        const board = documentNodesToGraphNodes(opened.value.document.graph.nodes)
        const bg = (id: string) => (board.find(n => n.id === id)?.params as { bgColor?: string } | undefined)?.bgColor
        expect([bg("missing"), bg("explicit"), bg("red")]).toEqual(["#00000000", "#00000000", "#ff0000"])
        opened.value.close()
        fs.deleteRecursive(dir)
    })

    test("Scatter and Circular Splatter stay transparent by default", () => {
        for (const type of ["scatter", "splatterCircular"]) {
            const n = createGraphNode({ type, x: 0, y: 0, id: type })
            expect((n.params as { bgColor?: string }).bgColor).toBe("#00000000")
        }
    })
})

// The real kernel

describeIf(isGPUAvailable(), "particles - GPU kernel", () => {
    const white = { r: 1, g: 1, b: 1 }
    const clear = { r: 0, g: 0, b: 0, a: 0 }

    function render(particles: Float32Array | number[], shape = 0, blend = 0, w = S, h = S): { a: number[]; rgb: number[]; id: number[] } {
        const gpu = createGPUContext()!
        const res = gpu.applyParticles(w, h, particles, shape, white, clear, blend)
        if (!res) throw new Error("applyParticles failed")
        const img = alphaOf(res.imageId, w)
        const idRb = magerie.gpu!.readbackTexture(res.idId)!
        const id = Array.from(new Uint8Array(idRb.data))
        gpu.releaseTexture(res.imageId); gpu.releaseTexture(res.idId)
        return { a: img.a, rgb: img.rgb, id }
    }

    test("softness is exact and monotone: gentler steps and a wider ramp, still a blob", () => {
        const hard = render(one(16, 0)).a
        const mid = render(one(16, 0.5)).a
        const soft = render(one(16, 1)).a
        expect(maxAdjacentStep(hard, S)).toBeGreaterThan(60)
        expect(maxAdjacentStep(mid, S)).toBeLessThan(maxAdjacentStep(hard, S) * 0.5)
        expect(maxAdjacentStep(soft, S)).toBeLessThan(maxAdjacentStep(mid, S))
        expect(partialCount(mid)).toBeGreaterThan(partialCount(hard) * 2)
        expect(partialCount(soft)).toBeGreaterThan(partialCount(mid))
        // Centre covered, corner clear, and nothing square about it: the
        // pixel on the disc's diagonal at the radius is as clear as on axis.
        expect(soft[(S / 2) * S + S / 2]).toBeGreaterThan(200)
        expect(soft[0]).toBe(0)
        const onAxis = mid[(S / 2) * S + S / 2 + 15]
        const diag = mid[Math.round(S / 2 + 15 / Math.SQRT2) * S + Math.round(S / 2 + 15 / Math.SQRT2)]
        expect(Math.abs(onAxis - diag)).toBeLessThan(40)
    })

    test("a ring is hollow, a streak is long, a disc is neither", () => {
        const disc = render(one(12, 0)).a
        const ring = render(one(12, 0, 1, 0, 0.4), 1).a
        const streak = render(one(3, 0, 1, 0, 6), 2).a
        const c = (S / 2) * S + S / 2
        expect(disc[c]).toBe(255)
        expect(ring[c]).toBe(0)
        expect(ring[c + 10]).toBe(255)     // mid-circle at r - 2.4 = 9.6
        // Streak: 15 px along +x is covered, 6 px along +y is not.
        expect(streak[c + 15]).toBe(255)
        expect(streak[c + 6 * S]).toBe(0)
        // A rotated streak (90 degrees) swaps the axes.
        const vertical = render(one(3, 0, 1, Math.PI / 2, 6), 2).a
        expect(vertical[c + 15 * S]).toBe(255)
        expect(vertical[c + 6]).toBe(0)
    })

    test("blend modes differ where two half-opacity particles overlap; the ID map is later-wins", () => {
        const two = [...one(14, 0, 0.5, 0, 0, 28, 32), ...one(14, 0, 0.5, 0, 0, 36, 32)]
        // Explicit ids: first red, second green.
        two[7] = 1; two[8] = 0; two[9] = 0
        two[12 + 7] = 0; two[12 + 8] = 1; two[12 + 9] = 0
        const over = render(two, 0, 0)
        const max = render(two, 0, 1)
        const add = render(two, 0, 2)
        const c = 32 * S + 32   // inside both
        // over: union of two 0.5 = 0.75; max: 0.75 alpha too but rgb max=0.5;
        // add: 1.0.
        expect(Math.abs(over.a[c] - 191)).toBeLessThanOrEqual(2)
        expect(Math.abs(max.a[c] - 191)).toBeLessThanOrEqual(2)
        expect(Math.abs(max.rgb[c * 3] - 128)).toBeLessThanOrEqual(2)
        expect(add.a[c]).toBe(255)
        // ID: the later (second, green) particle wins the overlap; the first
        // (red) keeps its own left side.
        expect(over.id[c * 4 + 1]).toBe(255)
        expect(over.id[c * 4]).toBe(0)
        const left = 32 * S + 18
        expect(over.id[left * 4]).toBe(255)
        expect(over.id[left * 4 + 1]).toBe(0)
    })

    test("thousands of particles render through the tile cull with distinct IDs", () => {
        const W = 256
        const ps = computeParticles({ seed: 11, count: 3000, distribution: "fill", sizeMin: 0.01, sizeMax: 0.02, softnessMin: 0, softnessMax: 0.5 }, W, W)
        const out = render(flattenParticles(ps, 11), 0, 0, W, W)
        // Coverage: most of the image is touched.
        let covered = 0
        for (const a of out.a) if (a > 0) covered++
        expect(covered).toBeGreaterThan(W * W * 0.5)
        // IDs: many distinct colours survive (later-wins keeps most of them).
        const ids = new Set<string>()
        for (let i = 0; i < out.id.length; i += 4) if (out.id[i + 3] > 0) ids.add(`${out.id[i]},${out.id[i + 1]},${out.id[i + 2]}`)
        expect(ids.size).toBeGreaterThan(1500)
        // Order preservation across a flush: with > 1024 particles per tile
        // region the list flushes mid-way; the LAST particle in the list must
        // still win its centre pixel. Put a red particle first and a green one
        // last at the same spot, on top of the 3000.
        const stacked = [...one(6, 0, 1, 0, 0, 100, 100), ...flattenParticles(ps, 11), ...one(6, 0, 1, 0, 0, 100, 100)]
        stacked[7] = 1; stacked[8] = 0; stacked[9] = 0
        const lastO = stacked.length - 12
        stacked[lastO + 7] = 0; stacked[lastO + 8] = 1; stacked[lastO + 9] = 0
        const st = render(stacked, 0, 0, W, W)
        const pix = (100 * W + 100) * 4
        expect(st.id[pix + 1]).toBe(255)
        expect(st.id[pix]).toBe(0)
    })

    test("a Float32Array list (the executor's, read in place) renders exactly as the plain array does", () => {
        const W = 128
        const flat = flattenParticles(computeParticles({ seed: 5, count: 400, shape: "streak", sizeMin: 0.01, sizeMax: 0.05, streakLength: 3 }, W, W), 5)
        const plain = render(flat, 2, 0, W, W)
        // A view that starts one particle into its buffer: the offset is honoured.
        const padded = new Float32Array(PARTICLE_FLOATS + flat.length)
        padded.set(flat, PARTICLE_FLOATS)
        let ink = 0
        for (const a of plain.a) if (a > 0) ink++
        expect(ink).toBeGreaterThan(W * W * 0.1)
        for (const typed of [Float32Array.from(flat), padded.subarray(PARTICLE_FLOATS)]) {
            const out = render(typed, 2, 0, W, W)
            let differ = 0
            for (let i = 0; i < plain.a.length; i++) if (out.a[i] !== plain.a[i]) differ++
            for (let i = 0; i < plain.id.length; i++) if (out.id[i] !== plain.id[i]) differ++
            expect(differ).toBe(0)
        }
    })

    test("an empty list is just the background", () => {
        const gpu = createGPUContext()!
        const res = gpu.applyParticles(16, 16, [], 0, white, { r: 0.2, g: 0.4, b: 0.6, a: 1 }, 0)
        if (!res) throw new Error("applyParticles failed on an empty list")
        const rb = magerie.gpu!.readbackTexture(res.imageId)!
        const b = new Uint8Array(rb.data)
        expect([b[0], b[1], b[2], b[3]]).toEqual([51, 102, 153, 255])
        gpu.releaseTexture(res.imageId); gpu.releaseTexture(res.idId)
    })
})
