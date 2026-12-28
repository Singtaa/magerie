// The size rule for a node that mixes image inputs (#875, js/src/nodes/_mixSize.ts):
// the output takes the size of the first input that has one (a 1x1 is a
// constant, not a size), and every other input is stretched to it, corner to
// corner, with bilinear filtering. Most nodes get a 2x1 red|blue B over an 8x4
// A, whose stretched row is known: red 255, 255, 223, 159, 96, 32, 0, 0.

import { describe, test, expect, describeIf } from "./framework"
import { createGPUContext, isGPUAvailable, NativePipelineEngine } from "../src/pipeline"
import type { GPUContext, NodeOutput, ImageHandle, ExecutableNode } from "../src/pipeline"
import type { Connection } from "../src/graph-model"
import { getNodeRegistry } from "../src/nodes"
import { buildScriptAPI, ScriptResourceArena } from "../src/nodes/scriptapi"
import { createMockContext } from "./test-helpers"

const RED_ROW = [255, 255, 223, 159, 96, 32, 0, 0]
const INVERSE_ROW = RED_ROW.map(v => 255 - v)

interface Readback { data: Uint8Array; width: number; height: number }

/** A w x h texture of `pixels`, repeated row-major to fill it. */
function texture(gpu: GPUContext, w: number, h: number, pixels: number[][]): string {
    const bytes = new Uint8Array(w * h * 4)
    for (let i = 0; i < w * h; i++) bytes.set(pixels[i % pixels.length], i * 4)
    const id = gpu.createTextureFromRGBA(bytes, w, h)
    if (!id) throw new Error("createTextureFromRGBA failed")
    return id
}

const BLACK = [0, 0, 0, 255]
const WHITE = [255, 255, 255, 255]
const RED = [255, 0, 0, 255]
const BLUE = [0, 0, 255, 255]

function handle(textureId: string, width: number, height: number): ImageHandle {
    return { id: `in-${textureId}`, width, height, refCount: 1, textureId, isGPU: true }
}

function image(textureId: string, width: number, height: number): NodeOutput {
    return { type: "image", handle: handle(textureId, width, height) }
}

async function runNode(gpu: GPUContext, type: string, params: Record<string, unknown>, inputs: Record<string, NodeOutput>): Promise<Readback> {
    const def = getNodeRegistry().get(type)!
    const outputs = await def.execute(
        { ...(def.getDefaultParams() as Record<string, unknown>), ...params } as never,
        createMockContext({ gpu, nodeId: `mix-${type}`, getInput: (portId: string) => inputs[portId] ?? null }),
    )
    const out = outputs.find(o => o.portId === "out-image")?.output
    if (!out || out.type !== "image" || !out.handle.isGPU) throw new Error(`${type} gave ${out?.type === "error" ? out.message : out?.type}`)
    return readAndRelease(gpu, out.handle.textureId, `${type}:${out.handle.width}x${out.handle.height}`)
}

/** Reads a texture back and frees it; `reported` names the size its handle
 *  claimed, checked against the texture's own. */
function readAndRelease(gpu: GPUContext, textureId: string, reported: string): Readback {
    const rb = gpu.readbackTexture(textureId)
    gpu.releaseTexture(textureId)
    if (!rb) throw new Error(`readback failed for ${reported}`)
    const [, size] = reported.split(":")
    if (size && size !== `${rb.width}x${rb.height}`) throw new Error(`${reported}, but the texture is ${rb.width}x${rb.height}`)
    return rb
}

function row(rb: Readback, y: number, channel: number): number[] {
    const out: number[] = []
    for (let x = 0; x < rb.width; x++) out.push(rb.data[(y * rb.width + x) * 4 + channel])
    return out
}

/** "ok", or what came out against what was wanted. */
function fits(actual: number[], want: number[], tolerance = 2): string {
    const ok = actual.length === want.length && actual.every((v, i) => Math.abs(v - want[i]) <= tolerance)
    return ok ? "ok" : `got [${actual.join(", ")}], want [${want.join(", ")}]`
}

describeIf(isGPUAvailable(), "Mixing nodes stretch every other input to the first (#875)", () => {
    function setup() {
        const gpu = createGPUContext()!
        const a = texture(gpu, 8, 4, [BLACK])
        const b = texture(gpu, 2, 1, [RED, BLUE])
        const done = () => { gpu.releaseTexture(a); gpu.releaseTexture(b) }
        return { gpu, a, b, done }
    }

    test("Blend: B stretched over all of A", async () => {
        const { gpu, a, b, done } = setup()
        const rb = await runNode(gpu, "blend", { mode: "normal", opacity: 1 }, { "in-a": image(a, 8, 4), "in-b": image(b, 2, 1) })
        done()
        expect(`${rb.width}x${rb.height}`).toBe("8x4")
        expect(fits(row(rb, 3, 0), RED_ROW)).toBe("ok")
        expect(fits(row(rb, 3, 2), INVERSE_ROW)).toBe("ok")
    })

    test("Multi Blend: layer 2 stretched over layer 1", async () => {
        const { gpu, a, b, done } = setup()
        const rb = await runNode(gpu, "multiBlend", { mode2: "normal", opacity2: 1 }, { "in-layer1": image(a, 8, 4), "in-layer2": image(b, 2, 1) })
        done()
        expect(`${rb.width}x${rb.height}`).toBe("8x4")
        expect(fits(row(rb, 3, 0), RED_ROW)).toBe("ok")
    })

    test("Channel Math: B stretched before the sum", async () => {
        const { gpu, a, b, done } = setup()
        const rb = await runNode(gpu, "channelMath", { operation: "add", channels: "rgb" }, { "in-a": image(a, 8, 4), "in-b": image(b, 2, 1) })
        done()
        expect(`${rb.width}x${rb.height}`).toBe("8x4")
        expect(fits(row(rb, 3, 0), RED_ROW)).toBe("ok")
    })

    test("Channel Merge: a smaller channel stretched to the first", async () => {
        const { gpu, a, b, done } = setup()
        const rb = await runNode(gpu, "channelMerge", {}, { "in-r": image(a, 8, 4), "in-g": image(b, 2, 1) })
        done()
        expect(`${rb.width}x${rb.height}`).toBe("8x4")
        expect(fits(row(rb, 3, 1), RED_ROW)).toBe("ok")
    })

    test("Color Space Compose: a smaller channel stretched to the first", async () => {
        const { gpu, a, b, done } = setup()
        const white = texture(gpu, 8, 4, [WHITE])
        // HSV with hue 0 and value 1: green is 1 - saturation, and B's red is
        // the saturation.
        const rb = await runNode(gpu, "colorSpaceCompose", { colorSpace: "hsv" }, { "in-c1": image(a, 8, 4), "in-c2": image(b, 2, 1), "in-c3": image(white, 8, 4) })
        gpu.releaseTexture(white)
        done()
        expect(`${rb.width}x${rb.height}`).toBe("8x4")
        expect(fits(row(rb, 3, 1), INVERSE_ROW, 3)).toBe("ok")
    })

    test("Mask: the mask stretched to the image, bilinear", async () => {
        const gpu = createGPUContext()!
        const img = texture(gpu, 8, 4, [WHITE])
        const mask = texture(gpu, 2, 1, [WHITE, BLACK])
        const rb = await runNode(gpu, "mask", { invert: false }, { "in-image": image(img, 8, 4), "in-mask": image(mask, 2, 1) })
        gpu.releaseTexture(img)
        gpu.releaseTexture(mask)
        expect(`${rb.width}x${rb.height}`).toBe("8x4")
        expect(fits(row(rb, 3, 3), RED_ROW)).toBe("ok")
    })

    test("a 1x1 is a constant, not a size: Blend over a 1x1 A takes B's size", async () => {
        const gpu = createGPUContext()!
        const grey = texture(gpu, 1, 1, [[128, 128, 128, 255]])
        const b = texture(gpu, 8, 4, [RED, BLUE])
        const rb = await runNode(gpu, "blend", { mode: "normal", opacity: 1 }, { "in-a": image(grey, 1, 1), "in-b": image(b, 8, 4) })
        gpu.releaseTexture(grey)
        gpu.releaseTexture(b)
        expect(`${rb.width}x${rb.height}`).toBe("8x4")
        expect(row(rb, 0, 0).join(",")).toBe("255,0,255,0,255,0,255,0")
    })

    test("Script blend and mask stretch their second image", () => {
        const { gpu, a, b, done } = setup()
        const arena = new ScriptResourceArena(gpu)
        const api = buildScriptAPI({ gpu, defaultSize: { width: 64, height: 64 }, arena }) as unknown as {
            ops: Record<string, (...args: unknown[]) => { textureId: string; width: number; height: number }>
        }
        const blended = api.ops.blend({ textureId: a, width: 8, height: 4 }, { textureId: b, width: 2, height: 1 }, "normal", 1)
        const blendRb = gpu.readbackTexture(blended.textureId)!
        const white = texture(gpu, 8, 4, [WHITE])
        const mask = texture(gpu, 2, 1, [WHITE, BLACK])
        const masked = api.ops.mask({ textureId: white, width: 8, height: 4 }, { textureId: mask, width: 2, height: 1 })
        const maskRb = gpu.readbackTexture(masked.textureId)!
        arena.releaseAll()
        gpu.releaseTexture(white)
        gpu.releaseTexture(mask)
        done()
        expect(`${blended.width}x${blended.height} ${blendRb.width}x${blendRb.height}`).toBe("8x4 8x4")
        expect(fits(row(blendRb, 3, 0), RED_ROW)).toBe("ok")
        expect(fits(row(maskRb, 3, 3), RED_ROW)).toBe("ok")
    })
})

describeIf(isGPUAvailable(), "Material Blend follows the same rule (#875)", () => {
    function material(gpu: GPUContext, owned: string[], albedo: [number, number, number[][]], roughness: [number, number]): NodeOutput {
        const tex = (w: number, h: number, px: number[][]) => { const id = texture(gpu, w, h, px); owned.push(id); return id }
        return {
            type: "material",
            albedo: handle(tex(albedo[0], albedo[1], albedo[2]), albedo[0], albedo[1]),
            roughness: handle(tex(roughness[0], roughness[1], [[128, 128, 128, 255]]), roughness[0], roughness[1]),
        } as NodeOutput
    }

    async function blendMaterials(gpu: GPUContext, a: NodeOutput, b: NodeOutput) {
        const def = getNodeRegistry().get("materialBlend")!
        const outputs = await def.execute(
            { ...(def.getDefaultParams() as unknown as Record<string, unknown>), mode: "normal", opacity: 1 } as never,
            createMockContext({ gpu, nodeId: "mix-material", getInput: (p: string) => ({ "in-a": a, "in-b": b } as Record<string, NodeOutput>)[p] ?? null }),
        )
        const out = outputs.find(o => o.portId === "out-material")?.output
        if (!out || out.type !== "material") throw new Error(`materialBlend gave ${out?.type === "error" ? out.message : out?.type}`)
        return out
    }

    function release(gpu: GPUContext, out: Extract<NodeOutput, { type: "material" }>, owned: string[]): void {
        for (const ch of [out.albedo, out.normal, out.roughness, out.metallic, out.height, out.ao, out.emissive, out.opacity, out.preview]) {
            if (ch?.isGPU && ch.textureId) gpu.releaseTexture(ch.textureId)
        }
        for (const id of owned) gpu.releaseTexture(id)
    }

    test("a slider constant in A and a 2048 map in B gives 2048", async () => {
        const gpu = createGPUContext()!
        const owned: string[] = []
        const out = await blendMaterials(gpu, material(gpu, owned, [8, 8, [BLACK]], [1, 1]), material(gpu, owned, [8, 8, [BLACK]], [2048, 2048]))
        const size = `${out.roughness?.width}x${out.roughness?.height}`
        release(gpu, out, owned)
        expect(size).toBe("2048x2048")
    })

    test("two real maps take A's size, the larger B stretched down to it", async () => {
        const gpu = createGPUContext()!
        const owned: string[] = []
        const out = await blendMaterials(gpu, material(gpu, owned, [8, 8, [BLACK]], [64, 64]), material(gpu, owned, [8, 8, [BLACK]], [128, 128]))
        const size = `${out.roughness?.width}x${out.roughness?.height}`
        release(gpu, out, owned)
        expect(size).toBe("64x64")
    })

    test("B's albedo stretched over A's", async () => {
        const gpu = createGPUContext()!
        const owned: string[] = []
        const out = await blendMaterials(gpu, material(gpu, owned, [8, 4, [BLACK]], [1, 1]), material(gpu, owned, [2, 1, [RED, BLUE]], [1, 1]))
        const albedo = out.albedo.isGPU ? gpu.readbackTexture(out.albedo.textureId) : null
        release(gpu, out, owned)
        expect(`${albedo?.width}x${albedo?.height}`).toBe("8x4")
        expect(fits(row(albedo!, 3, 0), RED_ROW)).toBe("ok")
    })
})

// The board runs Blend and Composite through their C++ executors.
describeIf(isGPUAvailable(), "Native Blend and Composite stretch too (#875)", () => {
    function execNode(id: string, type: string, params: Record<string, unknown>): ExecutableNode {
        const def = getNodeRegistry().get(type)!
        return {
            id, type, x: 0, y: 0, label: id,
            inputs: def.ports.inputs.map(p => ({ id: `${id}-${p.id}`, name: p.name, type: p.type })),
            outputs: def.ports.outputs.map(p => ({ id: `${id}-${p.id}`, name: p.name, type: p.type })),
            params: { ...(def.getDefaultParams() as Record<string, unknown>), ...params },
        } as unknown as ExecutableNode
    }

    function wire(from: string, fromPort: string, to: string, toPort: string): Connection {
        return { id: `${from}->${to}:${toPort}`, fromNodeId: from, fromPortId: `${from}-${fromPort}`, toNodeId: to, toPortId: `${to}-${toPort}` }
    }

    function outputTexture(engine: NativePipelineEngine, nodeId: string): { textureId: string; width: number; height: number } {
        const out = engine.getNodeOutput(nodeId, "out-image")
        if (!out || out.type !== "image" || !out.handle.isGPU) throw new Error(`no GPU image on ${nodeId}: ${out?.type}`)
        return { textureId: out.handle.textureId, width: out.handle.width, height: out.handle.height }
    }

    for (const [type, aPort, bPort, params] of [
        ["blend", "in-a", "in-b", { mode: "normal", opacity: 1 }],
        ["multiBlend", "in-layer1", "in-layer2", {}],
    ] as const) {
        test(`${type}: equals B resized to A`, async () => {
            const gpu = createGPUContext()!
            const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
            try {
                engine.setGraph([
                    execNode("a", "pattern", { type: "checkerboard", width: 32, height: 16, scale: 4, colorA: "#204060", colorB: "#e0c040" }),
                    execNode("b", "pattern", { type: "checkerboard", width: 8, height: 8, scale: 2, colorA: "#ff0000", colorB: "#0000ff" }),
                    execNode("m", type, params),
                ], [wire("a", "out-image", "m", aPort), wire("b", "out-image", "m", bPort)])
                await engine.execute()
                const b = outputTexture(engine, "b")
                const m = outputTexture(engine, "m")
                const want = gpu.resizeTexture(b.textureId, 32, 16)
                const wantRb = gpu.readbackTexture(want)!
                gpu.releaseTexture(want)
                const got = gpu.readbackTexture(m.textureId)!
                const aRb = gpu.readbackTexture(outputTexture(engine, "a").textureId)!
                expect(`${m.width}x${m.height} ${got.width}x${got.height}`).toBe("32x16 32x16")
                // Liveness: stretched B differs from A, so matching A could not pass.
                expect(fits(Array.from(aRb.data), Array.from(wantRb.data), 2) === "ok").toBe(false)
                let off = 0
                for (let i = 0; i < got.data.length; i++) if (Math.abs(got.data[i] - wantRb.data[i]) > 2) off++
                expect(`${off} of ${got.data.length} bytes off`).toBe(`0 of ${got.data.length} bytes off`)
            } finally {
                engine.dispose()
            }
        })
    }
})

// Windows made Blend's and Composite's (now Multi-Blend's) output texture max(A, B) while the node
// reported A's size; the rule stretches B to A first, so the two agree.
describeIf(isGPUAvailable(), "A mixing node's texture is the size it reports (#875)", () => {
    for (const [type, aPort, bPort] of [["blend", "in-a", "in-b"], ["multiBlend", "in-layer1", "in-layer2"]] as const) {
        test(`${type}: a B taller than A leaves the output at A's size`, async () => {
            const gpu = createGPUContext()!
            const a = texture(gpu, 8, 4, [BLACK])
            const b = texture(gpu, 4, 8, [RED])
            const rb = await runNode(gpu, type, type === "blend" ? { mode: "normal", opacity: 1 } : {}, { [aPort]: image(a, 8, 4), [bPort]: image(b, 4, 8) })
            gpu.releaseTexture(a)
            gpu.releaseTexture(b)
            expect(`${rb.width}x${rb.height}`).toBe("8x4")
            expect(row(rb, 3, 0).join(",")).toBe("255,255,255,255,255,255,255,255")
        })
    }
})

describe("mix size rule: registered", () => {
    test("the nodes under the rule exist", () => {
        for (const type of ["blend", "multiBlend", "channelMath", "channelMerge", "colorSpaceCompose", "mask", "materialBlend"]) {
            expect(`${type} ${getNodeRegistry().get(type) ? "registered" : "missing"}`).toBe(`${type} registered`)
        }
    })
})
