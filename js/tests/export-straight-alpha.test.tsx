// Alpha as data (friction item 2 of the placeholder ground set, 8 Nov): a
// texture packs height into alpha, so its colour must survive low alpha in
// the file. The pipeline stores premultiplied colour; dividing 8-bit
// premultiplied bytes by an 8-bit alpha keeps only `alpha` levels of it (the
// first grass export was off by up to 89/255 below alpha 32). Alpha Merge now
// writes RGBA16F, and the exporters divide a float texture by alpha in float
// (src/core/renderer/StraightAlpha.h), so the file's colour is the colour.
//
// Production path: NativePipelineEngine runs Solid Color + Gradient -> Alpha
// Merge -> Export, and the PNG is written from the Export node's own output
// with gpu.exportTexture, as its button does. The file is decoded in JS
// (decodePngRGBA): what a game engine reads, not a GPU upload that
// premultiplies it again. The control forces the same pixels through RGBA8
// and has to show the old error.

import { describeIf, test, expect, Pixels } from "./framework"
import { isGPUAvailable, NativePipelineEngine } from "../src/pipeline"
import type { ExecutableNode } from "../src/pipeline"
import type { Connection } from "../src/graph-model"
import { getNodeRegistry } from "../src/nodes"
import { defineFilterKernel } from "../src/nodes/_kernel"
import { ShaderOutputFormat } from "../src/nodes/shaderOutputFormat"
import { decodePngRGBA } from "./test-helpers"
import { gpu } from "./test-helpers/kernelParity"

const W = 256
const H = 4
const COLOUR = [192, 128, 64]   // #c08040

function node(id: string, type: string, params: Record<string, unknown>): ExecutableNode {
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

// The control's RGBA8 hop: the same pixels, stored 8-bit premultiplied.
const COPY_KERNEL = defineFilterKernel({ name: "straightAlphaCopy", body: "WRITE_OUTPUT(READ_INPUT(gid));" })

interface Measure {
    /** Worst |file RGB - the colour| over pixels with alpha >= 1. */
    worst: number
    /** The same over alpha 1..31 only, and how many such pixels there were. */
    worstLow: number
    lowCount: number
}

function measurePng(textureId: string, tag: string): Measure {
    const path = magerie.fs.join(magerie.fs.tempDir, `magerie-straight-alpha-${tag}.png`)
    expect(gpu().exportTexture(textureId, path, "png", 100)).toBe(true)
    const read = magerie.fs.readFileBuffer(path)
    if (!read.ok) throw new Error(`read ${path}: ${read.error.message}`)
    const png = decodePngRGBA(new Uint8Array(read.value))
    const file = new Pixels(png.width, png.height, png.data, path)
    expect(`${file.width}x${file.height}`).toBe(`${W}x${H}`)
    let worst = 0, worstLow = 0, lowCount = 0
    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            const px = file.at(x, y)
            if (px.a === 0) continue
            const err = Math.max(Math.abs(px.r - COLOUR[0]), Math.abs(px.g - COLOUR[1]), Math.abs(px.b - COLOUR[2]))
            worst = Math.max(worst, err)
            if (px.a < 32) { worstLow = Math.max(worstLow, err); lowCount++ }
        }
    }
    return { worst, worstLow, lowCount }
}

describeIf(isGPUAvailable(), "Export: a float texture's colour survives low alpha (alpha as data)", () => {
    test("Alpha Merge -> Export -> PNG keeps the colour at every alpha; an 8-bit hop does not", async () => {
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        let eightBit: string | undefined
        try {
            engine.setGraph([
                node("rgb", "solidColor", { color: "#c08040", width: W, height: H }),
                node("ramp", "gradient", { type: "linear", angle: 0, width: W, height: H }),
                node("am", "alphaMerge", { alphaChannel: "luma" }),
                node("ex", "export", { format: "png" }),
            ], [
                wire("rgb", "out-image", "am", "in-rgb"),
                wire("ramp", "out-image", "am", "in-alpha"),
                wire("am", "out-image", "ex", "in-image"),
            ])
            // A sink: its owned copy reaches the playback store (and the Export
            // button) through nodeComplete, as in production.
            let exportTex: string | undefined
            engine.on("nodeComplete", (r: { nodeId: string; outputs: Array<{ output: { type: string; handle?: { textureId: string } } }> }) => {
                if (r.nodeId === "ex") exportTex = r.outputs.find(o => o.output.type === "image")?.output.handle?.textureId
            })
            await engine.execute()
            if (!exportTex) throw new Error("no export output")
            const out = { handle: { textureId: exportTex } }

            const precise = measurePng(out.handle.textureId, "float")
            const copy = gpu().compileAndRunShader(COPY_KERNEL.forPlatform(), out.handle.textureId, W, H,
                0, 0, 0, 0, undefined, undefined, ShaderOutputFormat.RGBA8)
            eightBit = copy?.textureId
            if (!eightBit) throw new Error(`RGBA8 copy failed: ${copy?.error}`)
            const control = measurePng(eightBit, "rgba8")
            console.log(`[straight-alpha] float: worst ${precise.worst}, below alpha 32 ${precise.worstLow} (${precise.lowCount} px); RGBA8: worst ${control.worst}, below 32 ${control.worstLow}`)

            // Liveness: the ramp reaches low alpha.
            expect(precise.lowCount).toBeGreaterThan(20)
            // Red before the fix: this is what every export did.
            expect(control.worstLow).toBeGreaterThan(8)
            expect(precise.worst).toBeLessThan(2)
        } finally {
            if (eightBit) gpu().releaseTexture(eightBit)
            engine.dispose()
        }
    })
})
