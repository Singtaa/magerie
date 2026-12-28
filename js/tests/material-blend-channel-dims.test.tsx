// Material Blend: grayscale channel dimensions (review round, 2026-08-22).
//
// blendGrayChannel sized its output to the A side and substituted a 1x1 blank
// for whichever side lacked the channel. Two consequences, both silent:
//
//   1. A slider-driven material (every unconnected roughness / metallic / ao /
//      opacity port is baked to a 1x1 scalar by the Material node) blended
//      against a material carrying a real map produced a 1x1 output - the map
//      was destroyed, and #587 then exported that 1x1 as the channel file.
//   2. blendTextures reads BOTH textures at the same thread id, so even when
//      the output is correctly sized, the smaller side reads out of bounds
//      everywhere except the top-left texel.
//
// These run on the real GPU because the defect is in what the kernel reads,
// not in which arguments the executor passes - a mock would happily report
// success either way.

import { describe, test, expect, describeIf } from "./framework"
import type { NodeOutput, ExecutionContext, ImageHandle } from "../src/pipeline"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import { materialBlendNode } from "../src/nodes/material/materialBlend"

const SIZE = 8

function handle(textureId: string, width: number, height: number): ImageHandle {
    return { id: `h-${textureId}`, width, height, refCount: 1, textureId, isGPU: true }
}

function makeContext(gpu: ReturnType<typeof createGPUContext>, inputs: Record<string, NodeOutput>): ExecutionContext {
    const state = new Map<string, unknown>()
    return {
        nodeId: "blend-dims",
        getInput: (portId: string) => inputs[portId] ?? null,
        reportProgress: () => { /* noop */ },
        isCancelled: () => false,
        readAsset: () => null,
        outputSize: { width: SIZE, height: SIZE },
        getState: <T,>(key: string) => state.get(key) as T | undefined,
        setState: <T,>(key: string, value: T) => { state.set(key, value) },
        gpu,
    } as unknown as ExecutionContext
}

describeIf(isGPUAvailable(), "materialBlend grayscale channel dimensions", () => {
    test("a map on B survives a slider-only A at full resolution", async () => {
        const gpu = createGPUContext()!
        const owned: string[] = []
        const mk = (w: number, h: number, v: number) => {
            const id = gpu.createBlankTexture(w, h, v, v, v, 1)
            owned.push(id)
            return id
        }

        // A is the Material node's ordinary shape: an albedo map plus a 1x1
        // scalar baked from the Roughness slider. B carries a real map.
        const inputs: Record<string, NodeOutput> = {
            "in-a": {
                type: "material",
                albedo: handle(mk(SIZE, SIZE, 0.5), SIZE, SIZE),
                roughness: handle(mk(1, 1, 0.25), 1, 1),
                ao: handle(mk(1, 1, 1.0), 1, 1),
            },
            "in-b": {
                type: "material",
                albedo: handle(mk(SIZE, SIZE, 0.5), SIZE, SIZE),
                roughness: handle(mk(SIZE, SIZE, 0.75), SIZE, SIZE),
                ao: handle(mk(SIZE, SIZE, 0.5), SIZE, SIZE),
            },
        }

        const outputs = await materialBlendNode.execute(
            { mode: "normal", opacity: 1 } as never,
            makeContext(gpu, inputs),
        )
        const out = outputs.find(o => o.portId === "out-material")?.output
        expect(out?.type).toBe("material")
        if (!out || out.type !== "material") return

        try {
            // Liveness: the blend really produced both channels, so the
            // dimension assertions below cannot pass by them being absent.
            expect(out.roughness).toBeTruthy()
            expect(out.ao).toBeTruthy()

            for (const [name, ch] of [["roughness", out.roughness], ["ao", out.ao]] as const) {
                if (!ch) continue
                // The map must survive at its own resolution, not collapse to
                // the 1x1 the slider side contributed.
                expect(`${name}:${ch.width}x${ch.height}`).toBe(`${name}:${SIZE}x${SIZE}`)

                // ...and the pixels must actually be blended everywhere, not
                // just at (0,0). Reading a 1x1 at gid (7,7) returns zero, so a
                // bottom-right black texel is the out-of-bounds signature.
                const rb = gpu.readbackTexture(ch.isGPU ? ch.textureId : "")
                expect(rb).toBeTruthy()
                if (!rb) continue
                const last = ((SIZE * SIZE) - 1) * 4
                expect(`${name} bottom-right`).toBe(`${name} bottom-right`)
                expect(rb.data[last]).toBeGreaterThan(0)
                // Uniform inputs -> uniform output: every texel matches (0,0).
                expect(Math.abs(rb.data[last] - rb.data[0])).toBeLessThanOrEqual(1)
            }
        } finally {
            for (const ch of [out.albedo, out.roughness, out.metallic, out.ao, out.height, out.emissive, out.opacity, out.preview]) {
                if (ch?.isGPU && ch.textureId) gpu.releaseTexture(ch.textureId)
            }
            for (const id of owned) gpu.releaseTexture(id)
        }
    })

    test("a map on A survives a slider-only B, blended across the whole surface", async () => {
        // The mirror case. Output dimensions were already right here, but the
        // 1x1 B side still read out of bounds away from the top-left texel.
        const gpu = createGPUContext()!
        const owned: string[] = []
        const mk = (w: number, h: number, v: number) => {
            const id = gpu.createBlankTexture(w, h, v, v, v, 1)
            owned.push(id)
            return id
        }

        const inputs: Record<string, NodeOutput> = {
            "in-a": {
                type: "material",
                albedo: handle(mk(SIZE, SIZE, 0.5), SIZE, SIZE),
                roughness: handle(mk(SIZE, SIZE, 0.75), SIZE, SIZE),
            },
            "in-b": {
                type: "material",
                albedo: handle(mk(SIZE, SIZE, 0.5), SIZE, SIZE),
                roughness: handle(mk(1, 1, 0.25), 1, 1),
            },
        }

        const outputs = await materialBlendNode.execute(
            { mode: "normal", opacity: 1 } as never,
            makeContext(gpu, inputs),
        )
        const out = outputs.find(o => o.portId === "out-material")?.output
        if (!out || out.type !== "material" || !out.roughness) throw new Error("material blend produced no roughness")
        try {
            expect(`${out.roughness.width}x${out.roughness.height}`).toBe(`${SIZE}x${SIZE}`)
            const rb = gpu.readbackTexture(out.roughness.isGPU ? out.roughness.textureId : "")!
            const last = ((SIZE * SIZE) - 1) * 4
            // Every texel is the same blend of the same two constants.
            expect(Math.abs(rb.data[last] - rb.data[0])).toBeLessThanOrEqual(1)
        } finally {
            for (const ch of [out.albedo, out.roughness, out.metallic, out.ao, out.height, out.emissive, out.opacity, out.preview]) {
                if (ch?.isGPU && ch.textureId) gpu.releaseTexture(ch.textureId)
            }
            for (const id of owned) gpu.releaseTexture(id)
        }
    })
})
