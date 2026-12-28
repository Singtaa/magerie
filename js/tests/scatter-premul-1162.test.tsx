// Scatter composites premultiplied, as every GPU texture is (#1162, #1147).
//
// The kernel read the premultiplied stamp as straight colour and wrote
// straight colour out, so a soft stamp over a transparent background came
// out with its colour at full strength under a smaller alpha: through Blend
// Normal the dabs were about 3x too bright (a game's prop rock). And
// with no copy to place, the background went through createBlankTexture
// already premultiplied, which premultiplies again (#1147).
//
// Max and Add (the height modes) are not touched here.

import { describeIf, test, expect, readTexture } from "./framework"
import { createMockContext, createGPUImageInput } from "./test-helpers"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import type { GPUContext } from "../src/pipeline"
import { scatterNode } from "../src/nodes/generators/scatter"
import { blendNode } from "../src/nodes/blend"
import type { ScatterParams } from "../src/node-types"

const DIM = 16

/** A DIM x DIM stamp, every pixel the same STORED (premultiplied) bytes. */
function stampTexture(gpu: GPUContext, r: number, g: number, b: number, a: number): string {
    const bytes = new Uint8Array(DIM * DIM * 4)
    for (let i = 0; i < DIM * DIM; i++) bytes.set([r, g, b, a], i * 4)
    return gpu.createTextureFromRGBA(bytes, DIM, DIM)
}

/** One copy of the stamp, 1:1, centred on a DIM x DIM canvas. */
function oneCopy(opacity: number, bgColor = "#00000000"): ScatterParams {
    return {
        ...scatterNode.getDefaultParams(),
        layout: "grid", gridX: 1, gridY: 1, positionJitter: 0,
        scaleMin: 1, scaleMax: 1, rotationRange: 0,
        opacityMin: opacity, opacityMax: opacity, bgColor,
        width: DIM, height: DIM,
    }
}

async function scatterImage(gpu: GPUContext, stamp: string | null, params: ScatterParams): Promise<string> {
    const input = stamp ? createGPUImageInput(stamp, DIM, DIM) : null
    const out = await scatterNode.execute(params, createMockContext({
        nodeId: "scatter-1162", gpu, outputSize: { width: DIM, height: DIM },
        getInput: (id: string) => id === "in-image" ? input : null,
    }))
    const img = out.find(o => o.portId === "out-image")!.output
    if (img.type !== "image" || !img.handle.isGPU) throw new Error(`no image: ${JSON.stringify(img)}`)
    for (const o of out) if (o.portId !== "out-image" && o.output.type === "image" && o.output.handle.isGPU) gpu.releaseTexture(o.output.handle.textureId)
    return img.handle.textureId
}

function at(textureId: string, x: number, y: number): string {
    const c = readTexture(textureId).at(x, y)
    return `${c.r},${c.g},${c.b},${c.a}`
}

describeIf(isGPUAvailable(), "Scatter: premultiplied in, premultiplied out (#1162, #1147)", () => {
    test("a quarter-alpha white stamp at half opacity over clear stores quarter-alpha white at half: 32,32,32,32", async () => {
        const gpu = createGPUContext()!
        const stamp = stampTexture(gpu, 64, 64, 64, 64)
        const out = await scatterImage(gpu, stamp, oneCopy(0.5))
        // Liveness: the copy covers the centre and nothing else draws there.
        expect(at(out, DIM / 2, DIM / 2)).toBe("32,32,32,32")
        gpu.releaseTexture(out); gpu.releaseTexture(stamp)
    })

    test("over an opaque background a soft stamp is a plain over: no darker fringe", async () => {
        const gpu = createGPUContext()!
        // Premultiplied half-alpha red over opaque blue, full opacity:
        // 128,0,0 + (0,0,255) * 0.5 = 128,0,128 (127.5 rounds either way).
        const stamp = stampTexture(gpu, 128, 0, 0, 128)
        const out = await scatterImage(gpu, stamp, oneCopy(1, "#0000ffff"))
        const [r, g, b, a] = at(out, DIM / 2, DIM / 2).split(",").map(Number)
        expect(Math.abs(r - 128)).toBeLessThanOrEqual(1)
        expect(g).toBe(0)
        expect(Math.abs(b - 127)).toBeLessThanOrEqual(1)
        expect(a).toBe(255)
        gpu.releaseTexture(out); gpu.releaseTexture(stamp)
    })

    test("Blend Normal of the copies over black: grey equals alpha (the rock v4 repro)", async () => {
        const gpu = createGPUContext()!
        const stamp = stampTexture(gpu, 64, 64, 64, 64)
        const dabs = await scatterImage(gpu, stamp, oneCopy(0.3))
        const black = gpu.createBlankTexture(DIM, DIM, 0, 0, 0, 1)
        const out = await blendNode.execute({ ...blendNode.getDefaultParams(), mode: "normal", opacity: 1 }, createMockContext({
            nodeId: "blend-1162", gpu, outputSize: { width: DIM, height: DIM },
            getInput: (id: string) => id === "in-a" ? createGPUImageInput(black, DIM, DIM)
                : id === "in-b" ? createGPUImageInput(dabs, DIM, DIM) : null,
        }))
        const o = out[0].output
        if (o.type !== "image" || !o.handle.isGPU) throw new Error(`no blend: ${JSON.stringify(o)}`)
        const [r, , , a] = at(o.handle.textureId, DIM / 2, DIM / 2).split(",").map(Number)
        // The stamp's 64 at 0.3 is ~19 over black; v1 stored straight 64 there.
        expect(a).toBe(255)
        expect(Math.abs(r - 19)).toBeLessThanOrEqual(1)
        for (const t of [o.handle.textureId, black, dabs, stamp]) gpu.releaseTexture(t)
    })

    test("no copy to place: a translucent background is stored premultiplied once (#1147)", async () => {
        const gpu = createGPUContext()!
        const out = await scatterImage(gpu, null, oneCopy(1, "#ff000080"))
        // Premultiplied once: 128,0,0,128 (twice gave 64).
        expect(at(out, 0, 0)).toBe("128,0,0,128")
        gpu.releaseTexture(out)
    })

    test("a translucent background under a copy is stored premultiplied too", async () => {
        const gpu = createGPUContext()!
        // A clear stamp: the background shows through, premultiplied.
        const stamp = stampTexture(gpu, 0, 0, 0, 0)
        const out = await scatterImage(gpu, stamp, oneCopy(1, "#ff000080"))
        expect(at(out, DIM / 2, DIM / 2)).toBe("128,0,0,128")
        gpu.releaseTexture(out); gpu.releaseTexture(stamp)
    })
})
