// Blend's Mask (Map Generator, 3 Dec): a picture wired to Mask
// weighs the blend per pixel by its brightness, times the dial, so
// out = lerp(A, blend(A, B), luma(mask) * opacity) in one pass, at the
// precision of A and B. A height chain lerps by a falloff without the four
// float nodes or the Mask node's 8-bit round trip. Pinned on the native executor the
// board runs, with the JS executor held to the same answer.

import { describe, test, expect, describeIf, readTextureFloat } from "./framework"
import { createGPUContext, isGPUAvailable, NativePipelineEngine } from "../src/pipeline"
import type { ExecutableNode, NodeOutput, NodeResolver } from "../src/pipeline"
import type { Connection } from "../src/graph-model"
import { getNodeRegistry } from "../src/nodes"
import { createMockContext } from "./test-helpers"

const W = 256
const H = 4
const BLACK = "#000000"
const WHITE = "#ffffff"
const RED = "#ff0000"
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

/** A flat or ramped float picture: Gradient from `from` (left) to `to` (right). */
function ramp(id: string, from: string, to: string): ExecutableNode {
    return node(id, "gradient", {
        type: "linear", angle: 0, width: W, height: H, bitDepth: "32",
        colors: [{ position: 0, color: from }, { position: 1, color: to }],
    })
}

/** Row 0's red channel, exactly. */
function redRow(textureId: string): number[] {
    return readTextureFloat(textureId).row(0, "r")
}

/** Some value lies between 8-bit steps, which an 8-bit texture cannot hold. */
function pastEightBits(values: number[]): boolean {
    return values.some(v => Math.abs(v * 255 - Math.round(v * 255)) > EXACT)
}

/** "ok", or the first column that misses. */
function matches(got: number[], want: number[]): string {
    if (got.length !== want.length) return `${got.length} columns, want ${want.length}`
    const x = got.findIndex((v, i) => Math.abs(v - want[i]) > EXACT)
    return x < 0 ? "ok" : `column ${x}: ${got[x].toFixed(5)}, want ${want[x].toFixed(5)}`
}

interface Run {
    out: number[]
    float: boolean
    mask: number[]
    /** The JS executor's answer on the same inputs. */
    js: number[]
}

/** A black A, a white B, Blend Normal at `opacity`, and `mask` wired to
 *  Mask (or nothing). */
async function run(mask: ExecutableNode | null, opacity: number): Promise<Run> {
    const registry = getNodeRegistry()
    const resolver: NodeResolver = { getDefinition: (type) => registry.get(type) }
    const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 }, resolver)
    try {
        const nodes = [ramp("a", BLACK, BLACK), ramp("b", WHITE, WHITE), node("mix", "blend", { mode: "normal", opacity })]
        const wires = [wire("a", "mix", "in-a"), wire("b", "mix", "in-b")]
        if (mask) {
            nodes.push(mask)
            wires.push(wire(mask.id, "mix", "in-mask"))
        }
        engine.setGraph(nodes, wires)
        await engine.execute()
        const output = (id: string): { out: NodeOutput; textureId: string } => {
            const out = engine.getNodeOutput(id, "out-image")
            if (!out || out.type !== "image" || !out.handle.isGPU) throw new Error(`${id} output is ${out?.type === "error" ? out.message : out?.type ?? "missing"}`)
            return { out, textureId: out.handle.textureId }
        }
        const mixed = redRow(output("mix").textureId)

        // The JS executor (the fallback where no native one is registered), on the same pictures.
        const inputs: Record<string, NodeOutput> = { "in-a": output("a").out, "in-b": output("b").out }
        if (mask) inputs["in-mask"] = output(mask.id).out
        const def = registry.get("blend")!
        const ran = await def.execute({ mode: "normal", opacity } as never,
            createMockContext({ gpu: createGPUContext()!, nodeId: "mix-js", getInput: (portId: string) => inputs[portId] ?? null }))
        const js = ran.find(o => o.portId === "out-image")?.output
        if (!js || js.type !== "image" || !js.handle.isGPU) throw new Error("the JS executor gave no picture")
        const jsRow = redRow(js.handle.textureId)
        magerie.gpu!.releaseTexture(js.handle.textureId)

        return { out: mixed, float: pastEightBits(mixed), mask: mask ? redRow(output(mask.id).textureId) : [], js: jsRow }
    } finally {
        engine.dispose()
    }
}

describeIf(isGPUAvailable(), "Blend: a Mask weighs the blend per pixel", () => {
    test("a ramp wired to Mask: black keeps A, white is B, between is the lerp, in float", async () => {
        const r = await run(ramp("m", BLACK, WHITE), 1)
        // Liveness: the mask is a ramp across the picture.
        expect(r.mask[0]).toBeLessThan(0.05)
        expect(r.mask[W - 1]).toBeGreaterThan(0.95)
        // Black A to white B by the mask: the output is the mask itself.
        expect(matches(r.out, r.mask)).toBe("ok")
        // Full precision: values between 8-bit steps survive.
        expect(r.float).toBe(true)
        expect(matches(r.js, r.out)).toBe("ok")
    })

    test("the dial scales the picture, and a coloured picture weighs by its brightness", async () => {
        const r = await run(ramp("m", RED, RED), 0.5)
        // Pure red is 0.299 bright; half of it.
        expect(matches(r.out, r.out.map(() => 0.5 * 0.299))).toBe("ok")
        expect(matches(r.js, r.out)).toBe("ok")
    })
})

describeIf(isGPUAvailable(), "Blend: nothing on Mask", () => {
    test("the dial alone sets the blend, as before", async () => {
        const r = await run(null, 0.25)
        expect(matches(r.out, r.out.map(() => 0.25))).toBe("ok")
        expect(matches(r.js, r.out)).toBe("ok")
    })
})

describe("Blend: the Mask port", () => {
    test("sits after A and B, an image", () => {
        const inputs = getNodeRegistry().get("blend")!.ports.inputs.filter(p => !p.id.startsWith("in-param-"))
        // in-param-opacity: the Opacity dial's own number port (it animates).
        expect(inputs.map(p => `${p.id}:${p.name}:${p.type}`).join(" ")).toBe("in-a:A:image in-b:B:image in-mask:Mask:image")
    })
})
