// Text node (#419) - the gpu.renderTextToTexture binding + the textImage node
// executor + its registration/preview contract. The binding + executor image
// paths are gated on a real GPU (and on the binding existing, so Windows - where
// DirectWrite has no RenderToTexture yet - skips those); the empty-path + shape
// assertions run everywhere.

import { skip, describe, test, expect, missing } from "./framework"
import { createMockContext } from "./test-helpers"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import type { ExecutionContext, NodeOutput } from "../src/pipeline"
import { textImageNode } from "../src/nodes/generators"
import { nodeHasPreview } from "../src/node-graph"
import type { TextImageNodeParams } from "../src/node-types"

function ctxWith(gpu: ExecutionContext["gpu"] | undefined): ExecutionContext {
    return createMockContext({ nodeId: "text-test", gpu })
}

const defaults = (over: Partial<TextImageNodeParams> = {}): TextImageNodeParams => ({
    ...textImageNode.getDefaultParams!(),
    ...over,
})

function firstImage(result: { portId: string; output: NodeOutput }[]): NodeOutput {
    return result[0].output
}

describe("gpu.renderTextToTexture (#419 Text node binding)", () => {
    test("renders non-empty ink with transparent corners and plausible dims", () => {
        if (!isGPUAvailable() || !magerie.gpu?.renderTextToTexture) return skip(missing("gpu"))
        const r = magerie.gpu.renderTextToTexture("Hi", {
            fontSize: 64,
            color: { r: 1, g: 1, b: 1, a: 1 },   // white
            padding: 10,
        })
        expect(r).not.toBe(undefined)
        if (!r) return
        try {
            // Plausible dimensions: a 64pt line is ~1 px/pt tall plus padding.
            expect(r.width > 0).toBe(true)
            expect(r.height >= 40 && r.height <= 260).toBe(true)

            const rb = magerie.gpu.readbackTexture(r.textureId)
            expect(rb).not.toBe(undefined)
            if (!rb) return
            // Alpha is byte 3 regardless of RGB/BGR order. The top-left pixel sits
            // in the 10px transparent margin -> alpha 0.
            expect(rb.data[3]).toBe(0)
            // And SOME pixel carries ink (alpha > 0) - the glyphs.
            let ink = false
            for (let i = 3; i < rb.data.length; i += 4) {
                if (rb.data[i] > 0) { ink = true; break }
            }
            expect(ink).toBe(true)
        } finally {
            magerie.gpu.releaseTexture(r.textureId)
        }
    })

    test("empty / whitespace text yields no texture", () => {
        if (!isGPUAvailable() || !magerie.gpu?.renderTextToTexture) return skip(missing("gpu"))
        expect(magerie.gpu.renderTextToTexture("", { fontSize: 32, color: { r: 1, g: 1, b: 1, a: 1 } })).toBe(undefined)
    })
})

describe("textImage node (#419)", () => {
    test("is registered as a GENERATORS image node with a live preview", () => {
        expect(textImageNode.type).toBe("textImage")
        expect(textImageNode.displayName).toBe("Text Image")
        expect(textImageNode.category).toBe("GENERATORS")
        expect(textImageNode.ports.outputs[0].type).toBe("image")
        // GENERATORS + image output => the standard NodePreview mounts for it.
        expect(nodeHasPreview(textImageNode)).toBe(true)
    })

    test("default params round-trip through the schema", () => {
        const d = defaults()
        expect(d.content.length > 0).toBe(true)
        expect(d.fontSize).toBe(48)
        expect(d.align).toBe("left")
        // Every declared param has a default (mount-completeness contract).
        for (const key of Object.keys(textImageNode.parameters)) {
            expect((d as Record<string, unknown>)[key] !== undefined).toBe(true)
        }
    })

    test("empty content executes to an empty output", async () => {
        const result = await textImageNode.execute(defaults({ content: "" }), ctxWith(undefined))
        expect(firstImage(result).type).toBe("empty")
        const ws = await textImageNode.execute(defaults({ content: "   \n  " }), ctxWith(undefined))
        expect(firstImage(ws).type).toBe("empty")
    })

    test("content executes to an alpha-capable image (transparent corner)", async () => {
        if (!isGPUAvailable()) return skip(missing("gpu"))
        const gpu = createGPUContext()!
        const result = await textImageNode.execute(
            defaults({ content: "Hi", fontSize: 72, color: "#ff2244", padding: 12 }),
            ctxWith(gpu),
        )
        const out = firstImage(result)
        expect(out.type).toBe("image")
        if (out.type !== "image") return
        try {
            expect(out.handle.isGPU).toBe(true)
            expect(out.handle.width > 0 && out.handle.height > 0).toBe(true)
            const rb = gpu.readbackTexture(out.handle.textureId)
            expect(rb).not.toBe(undefined)
            if (!rb) return
            expect(rb.data[3]).toBe(0)   // transparent corner
        } finally {
            gpu.releaseTexture(out.handle.textureId)
        }
    })

    // #419 V2w: the fontSize SLIDER stays 8-200 (comfortable range), but a typed
    // value may go up to 1000 (allowUnbounded "above" + entryMax cap). NodeSliderRow
    // clamps a typed entry to entryMax; values >200 render fine (native clamps the
    // raster at 16384).
    test("fontSize: slider range 8-200, manual entry capped at 1000 (#419 V2w)", () => {
        const fs = textImageNode.parameters.fontSize as { type: string; min: number; max: number; allowUnbounded?: unknown; entryMax?: number }
        expect(fs.type).toBe("slider")
        expect(fs.min).toBe(8)
        expect(fs.max).toBe(200)                 // slider track range
        expect(fs.allowUnbounded).toBe("above")  // typed entry may exceed the slider max
        expect(fs.entryMax).toBe(1000)           // ...clamped at 1000
    })
})

describe("textImage fontFamily (#447)", () => {
    test("fontFamily passes through to the binding; empty means platform default", async () => {
        const captured: Array<Record<string, unknown>> = []
        const gpu = {
            renderTextToTexture: (_text: string, opts: Record<string, unknown>) => {
                captured.push(opts)
                return { textureId: "t1", width: 10, height: 10 }
            },
            registerImageHandle: () => {},
            retainTexture: () => {},
            releaseTexture: () => {},
        } as unknown as ExecutionContext["gpu"]
        const base: TextImageNodeParams = {
            content: "Hi", fontSize: 48, color: "#ffffff", bold: false,
            align: "left", maxWidth: 0, padding: 16, fontFamily: "",
        }
        await textImageNode.execute(base, ctxWith(gpu))
        expect(captured[0].fontFamily).toBe(undefined)          // "" -> platform default
        await textImageNode.execute({ ...base, fontFamily: "Avenir Next" }, ctxWith(gpu))
        expect(captured[1].fontFamily).toBe("Avenir Next")
    })

    test("font select falls back to the static Default option and caches the resolver", () => {
        const spec = textImageNode.parameters?.fontFamily
        expect(spec?.type).toBe("select")
        if (spec?.type !== "select") return
        expect(spec.options[0]).toEqual({ label: "Default", value: "" })
        const a = spec.resolveOptions?.("")
        const b = spec.resolveOptions?.("")
        expect(Array.isArray(a)).toBe(true)
        expect(a).toBe(b)   // process-lifetime cache: same array reference
    })
})
