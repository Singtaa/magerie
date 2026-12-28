// Stamp (Map Generator, 3 Dec): one landform on a height. Pinned on the
// pipeline the board runs: the falloff's exact curve, each combine, the rim
// noise that moves only the rim, the footprint's turn and aspect, a Shape
// picture across the footprint, and dials that are shares of the picture, so
// a half-size picture holds the same stamp.

import { describe, test, expect, describeIf, readTextureFloat } from "./framework"
import type { FloatPixels } from "./framework"
import { isGPUAvailable, NativePipelineEngine } from "../src/pipeline"
import type { ExecutableNode, NodeResolver } from "../src/pipeline"
import type { Connection } from "../src/graph-model"
import { getNodeRegistry } from "../src/nodes"
import { createMockContext } from "./test-helpers"

/** One float step past what the kernel's arithmetic can wander. */
const EXACT = 1e-3

function node(id: string, type: string, params: Record<string, unknown>): ExecutableNode {
    const def = getNodeRegistry().get(type)!
    return {
        id, type, x: 0, y: 0, label: id,
        inputs: def.ports.inputs.map(p => ({ id: `${id}-${p.id}`, name: p.name, type: p.type })),
        outputs: def.ports.outputs.map(p => ({ id: `${id}-${p.id}`, name: p.name, type: p.type })),
        params: { ...(def.getDefaultParams() as Record<string, unknown>), ...params },
    } as unknown as ExecutableNode
}

function wire(from: string, to: string, toPort: string): Connection {
    return { id: `${from}->${to}-${toPort}`, fromNodeId: from, fromPortId: `${from}-out-image`, toNodeId: to, toPortId: `${to}-${toPort}` }
}

/** A float picture: Gradient from `from` (left) to `to` (right). */
function ramp(id: string, from: string, to: string, size: number): ExecutableNode {
    return node(id, "gradient", {
        type: "linear", angle: 0, width: size, height: size, bitDepth: "32",
        colors: [{ position: 0, color: from }, { position: 1, color: to }],
    })
}

interface Setup {
    /** A flat height of this grey under the stamp, or none. */
    under?: string
    /** The picture's side (the height's, or the document's with none). */
    size?: number
    /** A picture on Shape. */
    shape?: ExecutableNode
}

/** The stamp's output, and the height under it (null when none). */
async function stamp(params: Record<string, unknown>, setup: Setup = {}): Promise<{ out: FloatPixels; under: FloatPixels | null }> {
    const size = setup.size ?? 256
    const registry = getNodeRegistry()
    const resolver: NodeResolver = { getDefinition: (type) => registry.get(type) }
    const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0, defaultOutputSize: { width: size, height: size } }, resolver)
    try {
        const nodes = [node("st", "stamp", { edgeNoise: 0, ...params })]
        const wires: Connection[] = []
        if (setup.under) {
            nodes.push(ramp("under", setup.under, setup.under, size))
            wires.push(wire("under", "st", "in-image"))
        }
        if (setup.shape) {
            nodes.push(setup.shape)
            wires.push(wire(setup.shape.id, "st", "in-shape"))
        }
        engine.setGraph(nodes, wires)
        await engine.execute()
        const read = (id: string): FloatPixels => {
            const out = engine.getNodeOutput(id, "out-image")
            if (!out || out.type !== "image" || !out.handle.isGPU) throw new Error(`${id} output is ${out?.type === "error" ? out.message : out?.type ?? "missing"}`)
            return readTextureFloat(out.handle.textureId)
        }
        return { out: read("st"), under: setup.under ? read("under") : null }
    } finally {
        engine.dispose()
    }
}

/** The value at whole pixel (x, y). */
function at(p: FloatPixels, x: number, y: number): number {
    return p.row(y, "r")[x]
}

const smooth = (t: number): number => {
    const c = Math.min(1, Math.max(0, t))
    return c * c * (3 - 2 * c)
}

/** "ok", or the first pixel that misses. */
function matches(got: number[], want: number[], tol = EXACT): string {
    if (got.length !== want.length) return `${got.length} values, want ${want.length}`
    const i = got.findIndex((v, k) => Math.abs(v - want[k]) > tol)
    return i < 0 ? "ok" : `at ${i}: ${got[i].toFixed(5)}, want ${want[i].toFixed(5)}`
}

describeIf(isGPUAvailable(), "Stamp: the falloff and the combines", () => {
    test("a radial Max peak: the falloff is the eased share of the radius, exactly", async () => {
        // 256 px, Size 50%: radius 64 px about the middle; the edge eases over half of it.
        const { out, under } = await stamp(
            { shape: "radial", combine: "max", size: 0.5, base: 0, span: 0.6, falloff: 0.5, ease: "smooth" },
            { under: "#333333" },
        )
        const h = at(under!, 10, 10)
        expect(Math.abs(h - 0.2)).toBeLessThan(EXACT)
        const row = out.row(128, "r")
        const want = row.map((_, x) => {
            const d = Math.hypot(x + 0.5 - 128, 0.5) / 64
            return h + (Math.max(h, 0.6) - h) * smooth((1 - d) / 0.5)
        })
        expect(matches(row, want)).toBe("ok")
        // Liveness: the row climbs from the height to the stamp's top.
        expect(row[0]).toBeLessThan(0.21)
        expect(row[128]).toBeGreaterThan(0.59)
    })

    test("Linear ease is a straight ramp", async () => {
        const { out } = await stamp({ combine: "override", size: 0.5, base: 0, span: 1, falloff: 1, ease: "linear" })
        const row = out.row(128, "r")
        const want = row.map((_, x) => Math.max(0, 1 - Math.hypot(x + 0.5 - 128, 0.5) / 64))
        expect(matches(row, want)).toBe("ok")
    })

    test("each combine meets the height under it as named, and Strength goes part way", async () => {
        const got: string[] = []
        let h = 0
        for (const combine of ["override", "max", "min", "add", "subtract", "blend"]) {
            const r = await stamp({ combine, base: 0.1, span: 0.2 }, { under: "#808080" })
            h = at(r.under!, 128, 128)
            got.push(`${combine} ${at(r.out, 128, 128).toFixed(3)}`)
        }
        const s = 0.3
        const want = [["override", s], ["max", Math.max(h, s)], ["min", Math.min(h, s)], ["add", h + s], ["subtract", h - s], ["blend", (h + s) / 2]]
        expect(got.join(", ")).toBe(want.map(([c, v]) => `${c} ${(v as number).toFixed(3)}`).join(", "))

        const half = await stamp({ combine: "override", base: 0.1, span: 0.2, strength: 0.5 }, { under: "#808080" })
        expect(Math.abs(at(half.out, 128, 128) - (h + s) / 2)).toBeLessThan(EXACT)
    })
})

describeIf(isGPUAvailable(), "Stamp: rim noise moves only the rim", () => {
    test("the top and the ground beyond are untouched; the rim wanders, by the seed", async () => {
        const base = { combine: "max", size: 0.5, base: 0, span: 0.8, falloff: 0.3, edgeScale: 6 }
        const clean = (await stamp({ ...base, edgeNoise: 0 }, { under: "#202020" })).out
        const rough = (await stamp({ ...base, edgeNoise: 0.4, seed: 1 }, { under: "#202020" })).out
        const other = (await stamp({ ...base, edgeNoise: 0.4, seed: 2 }, { under: "#202020" })).out
        let top = 0, beyond = 0, rimMoved = 0, rimSeeds = 0, topN = 0, beyondN = 0
        for (let y = 0; y < 256; y += 2) {
            const c = clean.row(y, "r"), r = rough.row(y, "r"), o = other.row(y, "r")
            for (let x = 0; x < 256; x += 2) {
                const d = Math.hypot(x + 0.5 - 128, y + 0.5 - 128) / 64
                const diff = Math.abs(r[x] - c[x])
                // Inside the eased edge (d < 0.7) and past the widest wander (d > 1.4).
                if (d < 0.68) { top = Math.max(top, diff); topN++ }
                else if (d > 1.42) { beyond = Math.max(beyond, diff); beyondN++ }
                else {
                    if (diff > 0.05) rimMoved++
                    if (Math.abs(r[x] - o[x]) > 0.05) rimSeeds++
                }
            }
        }
        expect(topN).toBeGreaterThan(500)
        expect(beyondN).toBeGreaterThan(500)
        expect(top).toBeLessThan(EXACT)
        expect(beyond).toBeLessThan(EXACT)
        expect(rimMoved).toBeGreaterThan(100)
        expect(rimSeeds).toBeGreaterThan(100)
    })
})

describeIf(isGPUAvailable(), "Stamp: the footprint", () => {
    test("Box turns clockwise with Rotation, and Aspect stretches it", async () => {
        // Size 40% of 256: 102.4 px wide, a hard edge, on nothing.
        const hard = { shape: "box", combine: "override", size: 0.4, base: 0, span: 1, falloff: 0 }
        const square = (await stamp({ ...hard })).out
        const turned = (await stamp({ ...hard, rotation: 45 })).out
        // 60 px right of the middle is past the square's side, inside its diagonal once turned.
        expect(`${at(square, 188, 128)} ${at(turned, 188, 128)}`).toBe("0 1")
        // The square's corner direction leaves it once turned.
        expect(`${at(square, 173, 173)} ${at(turned, 173, 173)}`).toBe("1 0")

        // Aspect 3: 102.4 wide, 34 tall; Rotation 90 stands it up.
        const wide = (await stamp({ ...hard, aspect: 3 })).out
        const tall = (await stamp({ ...hard, aspect: 3, rotation: 90 })).out
        expect(`${at(wide, 168, 128)} ${at(wide, 128, 168)}`).toBe("1 0")
        expect(`${at(tall, 168, 128)} ${at(tall, 128, 168)}`).toBe("0 1")
    })

    test("a Shape picture is the stamp's height across the footprint", async () => {
        const { out } = await stamp(
            { shape: "box", combine: "override", size: 0.5, base: 0.2, span: 0.5, falloff: 0 },
            { shape: ramp("shape", "#000000", "#ffffff", 64) },
        )
        // The footprint is x 64..192; a quarter and three quarters across it.
        const q1 = at(out, 96, 128), q3 = at(out, 160, 128)
        expect(Math.abs(q1 - (0.2 + 0.5 * 0.25))).toBeLessThan(0.02)
        expect(Math.abs(q3 - (0.2 + 0.5 * 0.75))).toBeLessThan(0.02)
        expect(at(out, 20, 128)).toBe(0)
    })

    test("dials are shares: a half-size picture holds the same stamp", async () => {
        const params = { combine: "max", centerX: 0.4, centerY: 0.55, size: 0.45, aspect: 1.5, rotation: 20, span: 0.7, falloff: 0.6, edgeNoise: 0.15, edgeScale: 2 }
        const full = (await stamp(params, { under: "#303030", size: 256 })).out
        const half = (await stamp(params, { under: "#303030", size: 128 })).out
        expect(`${full.width} ${half.width}`).toBe("256 128")
        let worst = 0, sum = 0, n = 0
        for (let y = 0; y < 128; y++) {
            const hr = half.row(y, "r"), f0 = full.row(2 * y, "r"), f1 = full.row(2 * y + 1, "r")
            for (let x = 0; x < 128; x++) {
                const mean = (f0[2 * x] + f0[2 * x + 1] + f1[2 * x] + f1[2 * x + 1]) / 4
                const diff = Math.abs(hr[x] - mean)
                worst = Math.max(worst, diff)
                sum += diff
                n++
            }
        }
        expect(sum / n).toBeLessThan(0.003)
        expect(worst).toBeLessThan(0.04)
        // Liveness: the stamp is there.
        expect(at(half, 51, 70)).toBeGreaterThan(0.6)
    })
})

describeIf(isGPUAvailable(), "Stamp: with nothing under it", () => {
    test("it is born at the document's size, in float", async () => {
        const { out } = await stamp({ combine: "max", span: 1, falloff: 1, ease: "linear" }, { size: 200 })
        expect(`${out.width}x${out.height}`).toBe("200x200")
        const row = out.row(100, "r")
        expect(row.some(v => Math.abs(v * 255 - Math.round(v * 255)) > EXACT)).toBe(true)
    })
})

describe("Stamp: the node", () => {
    test("Height and Shape in, Height out", () => {
        const def = getNodeRegistry().get("stamp")!
        const ports = (list: { id: string; name: string; type: string }[]) => list.filter(p => !p.id.startsWith("in-param-")).map(p => `${p.id}:${p.name}:${p.type}`).join(" ")
        expect(ports(def.ports.inputs)).toBe("in-image:Height:image in-shape:Shape:image in-seed:Seed:number")
        expect(ports(def.ports.outputs)).toBe("out-image:Height:image")
    })

    test("without the GPU it says so", async () => {
        const def = getNodeRegistry().get("stamp")!
        const ran = await def.execute(def.getDefaultParams() as never, createMockContext({ nodeId: "st", getInput: () => null }))
        const out = ran.find(o => o.portId === "out-image")?.output
        expect(out?.type === "error" ? out.message : out?.type).toBe("Stamp needs the GPU")
    })
})
