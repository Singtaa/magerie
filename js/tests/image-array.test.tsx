// imageArray port type plumbing (Phase 1): compatibility matrix, the
// Flipbook out-frames descriptor executor, the Frame Grid layout executor
// (mock GPU — layout math + ownership discipline, no real textures), and
// the materializer's source-resolution ordering. All headless: no mounts,
// no native canvas, so these run in CPU-only environments too.

import { describe, test, expect } from "./framework"
import { createMockContext } from "./test-helpers"
import { arePortTypesCompatible } from "../src/graph-model"
import { flipbookNode, frameGridNode, createDefaultFlipbookParams } from "../src/nodes"
import { materializeImageArrayFrame, releaseMaterializedFrame } from "../src/image-array"
import type { ImageArrayDesc } from "../src/image-array"
import type { ExecutionContext, NodeOutput, GPUContext } from "../src/pipeline"
import type { FlipbookParams } from "../src/video"

function mockContext(
    nodeId: string,
    inputs: Record<string, NodeOutput> = {},
    opts: { readAsset?: (ref: string) => ArrayBuffer | null; gpu?: unknown } = {},
): ExecutionContext {
    return createMockContext({
        nodeId,
        getInput: (portId: string) => inputs[portId] ?? null,
        readAsset: opts.readAsset ?? (() => null),
        outputSize: { width: 512, height: 512 },
        gpu: opts.gpu as ExecutionContext["gpu"],
    })
}

describe("imageArray port type", () => {
    test("compatibility: imageArray isolates to itself + any", () => {
        expect(arePortTypesCompatible("imageArray", "imageArray")).toBe(true)
        expect(arePortTypesCompatible("imageArray", "any")).toBe(true)
        expect(arePortTypesCompatible("any", "imageArray")).toBe(true)
        expect(arePortTypesCompatible("imageArray", "image")).toBe(false)
        expect(arePortTypesCompatible("image", "imageArray")).toBe(false)
        expect(arePortTypesCompatible("imageArray", "video")).toBe(false)
    })
})

describe("Flipbook out-frames descriptor", () => {
    test("emits one live-canvas entry per frame, hold only when > 1", async () => {
        const params: FlipbookParams = createDefaultFlipbookParams()
        params.frames = [{ id: "frame-a", hold: 1 }, { id: "frame-b", hold: 3 }]
        params.width = 800
        params.height = 600

        const outputs = await flipbookNode.execute(params, mockContext("fbX"))
        const framesOut = outputs.find(o => o.portId === "out-frames")
        expect(framesOut !== undefined).toBe(true)
        expect(framesOut!.output.type).toBe("imageArray")
        if (framesOut!.output.type !== "imageArray") return
        const desc = framesOut!.output.descriptor
        expect(desc.width).toBe(800)
        expect(desc.height).toBe(600)
        expect(desc.frames.length).toBe(2)
        expect(desc.frames[0].canvas?.nodeId).toBe("fbX")
        expect(desc.frames[0].canvas?.frameId).toBe("frame-a")
        expect(desc.frames[0].hold).toBe(undefined)
        expect(desc.frames[1].canvas?.frameId).toBe("frame-b")
        expect(desc.frames[1].hold).toBe(3)

        // The un-baked video output has nothing to play and names the
        // Flipbook, so a Monitor offers its Render (#1060).
        const videoOut = outputs.find(o => o.portId === "out-video")
        expect(videoOut!.output.type).toBe("video")
        if (videoOut!.output.type !== "video") return
        expect(videoOut!.output.descriptor.tracks.length).toBe(0)
        expect(videoOut!.output.descriptor.pending?.nodeId).toBe("fbX")
        // ...and carries the selected frame, which a filter below previews.
        expect(videoOut!.output.descriptor.still?.frameId).toBe("frame-a")
    })

    test("empty frame list emits empty", async () => {
        const params: FlipbookParams = createDefaultFlipbookParams()
        params.frames = []
        const outputs = await flipbookNode.execute(params, mockContext("fbY"))
        const framesOut = outputs.find(o => o.portId === "out-frames")
        expect(framesOut!.output.type).toBe("empty")
    })
})

describe("Frame Grid executor (mock GPU)", () => {
    function mockGridGPU() {
        const blits: Array<{ dst: string; src: string; dx: number; dy: number; w: number; h: number }> = []
        const released: string[] = []
        let n = 0
        const gpu = {
            createBlankTexture: (w: number, h: number) => `sheet-${w}x${h}`,
            resizeTexture: (id: string, w: number, h: number) => `rz-${id}-${w}x${h}`,
            blitTexture: (dst: string, src: string, dx: number, dy: number, _sx: number, _sy: number, w: number, h: number) => {
                blits.push({ dst, src, dx, dy, w, h })
            },
            releaseTexture: (id: string) => { released.push(id) },
            hasTexture: () => true,
            getTextureSize: () => null,
            loadImageFromBytes: (_bytes: ArrayBuffer) => ({ textureId: `img-${n++}`, width: 64, height: 64 }),
        }
        return { gpu: gpu as unknown as GPUContext, blits, released }
    }

    function assetDescriptor(count: number): ImageArrayDesc {
        return {
            width: 1024,
            height: 1024,
            revision: 1,
            frames: Array.from({ length: count }, (_, i) => ({ assetRef: `frame-${i}.png` })),
        }
    }

    test("3 frames auto-layout: 2 columns, cells placed row-major, owned textures released", async () => {
        const { gpu, blits, released } = mockGridGPU()
        const ctx = mockContext("grid1", {
            "in-frames": { type: "imageArray", descriptor: assetDescriptor(3) },
        }, { readAsset: () => new ArrayBuffer(4), gpu })

        const outputs = await frameGridNode.execute({ columns: 0, cellSize: 192 }, ctx)
        const out = outputs[0]
        expect(out.output.type).toBe("image")
        if (out.output.type !== "image") return
        // 3 frames -> ceil(sqrt(3)) = 2 cols, 2 rows; square frames keep the
        // 192 cell -> 384x384 sheet.
        expect(out.output.handle.width).toBe(384)
        expect(out.output.handle.height).toBe(384)
        expect(out.output.handle.isGPU && out.output.handle.textureId).toBe("sheet-384x384")

        expect(blits.length).toBe(3)
        expect(blits.map(b => [b.dx, b.dy].join(","))).toEqual(["0,0", "192,0", "0,192"])
        // 64x64 decodes resize up to the 192 cell...
        expect(blits.every(b => b.src.startsWith("rz-img-"))).toBe(true)
        // ...and both the resize temp and the owned decode get released.
        for (let i = 0; i < 3; i++) {
            expect(released.includes(`img-${i}`)).toBe(true)
            expect(released.includes(`rz-img-${i}-192x192`)).toBe(true)
        }
    })

    test("empty / missing input emits empty; CPU-only context (no gpu) emits empty", async () => {
        const { gpu } = mockGridGPU()
        const emptyDesc = await frameGridNode.execute({ columns: 0, cellSize: 192 }, mockContext("grid2", {
            "in-frames": { type: "imageArray", descriptor: { width: 8, height: 8, revision: 0, frames: [] } },
        }, { gpu }))
        expect(emptyDesc[0].output.type).toBe("empty")

        const noInput = await frameGridNode.execute({ columns: 0, cellSize: 192 }, mockContext("grid3", {}, { gpu }))
        expect(noInput[0].output.type).toBe("empty")

        const noGpu = await frameGridNode.execute({ columns: 0, cellSize: 192 }, mockContext("grid4", {
            "in-frames": { type: "imageArray", descriptor: assetDescriptor(1) },
        }))
        expect(noGpu[0].output.type).toBe("empty")
    })
})

describe("imageArray materialization", () => {
    function mockMatGPU(released: string[]) {
        return {
            hasTexture: () => false,
            getTextureSize: () => null,
            loadImageFromBytes: (_bytes: ArrayBuffer) => ({ textureId: "decoded-1", width: 8, height: 8 }),
            releaseTexture: (id: string) => { released.push(id) },
        }
    }

    test("canvas source without a live session falls back to the derived frame asset, asked for by its assets/ ref (the pipeline's reader reads only those, #1327)", () => {
        const reads: string[] = []
        const released: string[] = []
        const ctx = {
            readAsset: (ref: string) => {
                reads.push(ref)
                return ref === "assets/flipbook-matZ-frame-q.png" ? new ArrayBuffer(4) : null
            },
            gpu: mockMatGPU(released),
        }
        const m = materializeImageArrayFrame({ canvas: { nodeId: "matZ", frameId: "frame-q" } }, ctx)
        expect(m !== null).toBe(true)
        expect(m!.owned).toBe(true)
        expect(m!.textureId).toBe("decoded-1")
        expect(reads).toEqual(["assets/flipbook-matZ-frame-q.png"])
        releaseMaterializedFrame(m!, ctx.gpu)
        expect(released).toEqual(["decoded-1"])
    })

    test("explicit assetRef wins over the derived canvas asset; borrowed frames never release", () => {
        const reads: string[] = []
        const released: string[] = []
        const ctx = {
            readAsset: (ref: string) => { reads.push(ref); return new ArrayBuffer(4) },
            gpu: mockMatGPU(released),
        }
        const m = materializeImageArrayFrame(
            { assetRef: "explicit.png", canvas: { nodeId: "matZ", frameId: "frame-q" } },
            ctx,
        )
        expect(reads[0]).toBe("explicit.png")
        expect(m!.owned).toBe(true)

        releaseMaterializedFrame({ textureId: "borrowed-1", width: 8, height: 8, owned: false }, ctx.gpu)
        expect(released.includes("borrowed-1")).toBe(false)
    })

    test("unresolvable frame returns null", () => {
        const released: string[] = []
        const m = materializeImageArrayFrame({ assetRef: "missing.png" }, {
            readAsset: () => null,
            gpu: mockMatGPU(released),
        })
        expect(m).toBe(null)
    })
})
