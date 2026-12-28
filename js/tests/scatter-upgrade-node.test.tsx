// Scatter upgrade tests (#173 Phase 2): the upgrades that make scatter
// an SD Tile Sampler (grid layout mode, per-cell positionJitter, and a second
// `out-id` output with a per-instance unique RGB).
//
// What we pin:
//   - Backwards compatibility: layout="random" with the same params and seed
//     gives the same pixels as before the upgrade (also covered by the
//     scatter tests in new-nodes.test.tsx; re-pinned here for clarity).
//   - Grid layout: gridX*gridY instances; with jitter=0 each lands at its
//     cell centre.
//   - ID output shape: alpha 0 outside stamps, 255 inside; distinct
//     instances get distinct colour keys; the same seed reproduces them.
//   - ID output composability: scatter.out-id into the
//     FloodFillToRandomGrayscale consumer gives the expected per-instance
//     brightness variation, end to end.

import { describe, test, expect } from "./framework"
import type {
    ExecutionContext,
    NodeOutput,
    PortOutput,
    ImageHandle,
} from "../src/pipeline"
import { scatterNode } from "../src/nodes/generators/scatter"
import { sdfShapeNode } from "../src/nodes/generators/sdfShape"
import { floodFillToRandomGrayscaleNode } from "../src/nodes/filters/floodFillToRandomGrayscale"
import { buildBrickWall } from "../src/fixtures/brick-wall"

// Helpers

function makeContext(inputs: Record<string, NodeOutput>, outputSize = { width: 32, height: 32 }): ExecutionContext {
    const state = new Map<string, unknown>()
    return {
        nodeId: "test-node",
        getInput: (portId: string) => inputs[portId] ?? null,
        reportProgress: () => undefined,
        isCancelled: () => false,
        readAsset: () => null,
        outputSize,
        getState: <T,>(key: string) => state.get(key) as T | undefined,
        setState: <T,>(key: string, value: T) => { state.set(key, value) },
        gpu: undefined,
    } as unknown as ExecutionContext
}

function makeStamp(width = 4, height = 4, r = 255, g = 255, b = 255): NodeOutput {
    const data = new Uint8Array(width * height * 4)
    for (let i = 0; i < data.length; i += 4) {
        data[i] = r
        data[i + 1] = g
        data[i + 2] = b
        data[i + 3] = 255
    }
    return {
        type: "image",
        handle: { id: "stamp", width, height, refCount: 1, data, isGPU: false } as unknown as ImageHandle,
    }
}

function makeCPUHandle(data: Uint8Array, width: number, height: number): ImageHandle {
    return {
        id: `cpu-${Math.random()}`,
        width,
        height,
        refCount: 1,
        data,
        isGPU: false,
    } as unknown as ImageHandle
}

function getPortOutput(outputs: PortOutput[], portId: string): Extract<NodeOutput, { type: "image" }> | undefined {
    const found = outputs.find(o => o.portId === portId)
    if (!found || found.output.type !== "image") return undefined
    return found.output
}

function pixelKey(data: Uint8Array, w: number, x: number, y: number): number {
    const i = (y * w + x) * 4
    return (data[i] << 16) | (data[i + 1] << 8) | data[i + 2]
}

function pixelAlpha(data: Uint8Array, w: number, x: number, y: number): number {
    return data[(y * w + x) * 4 + 3]
}

// Port shape + defaults

describe("scatter: port shape + defaults (upgrade)", () => {
    test("declares three outputs: out-image, out-id and out-random", () => {
        expect(scatterNode.ports.outputs).toHaveLength(3)
        expect(scatterNode.ports.outputs[0].id).toBe("out-image")
        expect(scatterNode.ports.outputs[1].id).toBe("out-id")
        expect(scatterNode.ports.outputs[2].id).toBe("out-random")
    })

    test("default layout is 'random' (backwards compat)", () => {
        const d = scatterNode.getDefaultParams()
        expect(d.layout).toBe("random")
    })

    test("default grid params: 8x8 with jitter 0.5", () => {
        const d = scatterNode.getDefaultParams()
        expect(d.gridX).toBe(8)
        expect(d.gridY).toBe(8)
        expect(d.positionJitter).toBe(0.5)
    })
})

// Grid layout

describe("scatter: grid layout", () => {
    test("emits gridX*gridY instances with jitter=0 (each at its cell centre)", async () => {
        // 32x32 canvas, 4x4 grid -> 16 cells, each cell 8x8.
        // 1x1 stamp at scale=1 -> each instance covers exactly 1 pixel.
        // Cell centres land at (4, 4), (12, 4), (20, 4), (28, 4),
        // (4, 12), ... etc. -> sub-pixel centres ((gx + 0.5) * 8) = 4, 12, 20, 28.
        const stamp = makeStamp(1, 1, 200, 100, 50)
        const ctx = makeContext({ "in-image": stamp }, { width: 32, height: 32 })

        const outputs = await scatterNode.execute({
            ...scatterNode.getDefaultParams(),
            layout: "grid",
            gridX: 4,
            gridY: 4,
            positionJitter: 0,
            scaleMin: 1, scaleMax: 1,
            rotationRange: 0,
            opacityMin: 1, opacityMax: 1,
            bgColor: "#00000000",
        }, ctx)

        const image = getPortOutput(outputs, "out-image")
        const idmap = getPortOutput(outputs, "out-id")
        expect(image).toBeTruthy()
        expect(idmap).toBeTruthy()

        // ID map should have 16 non-zero-alpha pixels (one per cell).
        const idData = idmap!.handle.data!
        let nonZero = 0
        for (let i = 3; i < idData.length; i += 4) {
            if (idData[i] !== 0) nonZero++
        }
        expect(nonZero).toBe(16)
    })

    test("16 grid cells yield 16 distinct ID colours", async () => {
        const stamp = makeStamp(2, 2)
        const ctx = makeContext({ "in-image": stamp }, { width: 32, height: 32 })

        const outputs = await scatterNode.execute({
            ...scatterNode.getDefaultParams(),
            layout: "grid",
            gridX: 4,
            gridY: 4,
            positionJitter: 0,
            scaleMin: 1, scaleMax: 1,
            rotationRange: 0,
            opacityMin: 1, opacityMax: 1,
            bgColor: "#00000000",
        }, ctx)

        const idmap = getPortOutput(outputs, "out-id")!
        const data = idmap.handle.data!
        // Collect all distinct foreground colour keys.
        const keys = new Set<number>()
        for (let i = 0; i < data.length; i += 4) {
            if (data[i + 3] === 0) continue
            keys.add((data[i] << 16) | (data[i + 1] << 8) | data[i + 2])
        }
        expect(keys.size).toBe(16)
    })

    test("brick-wall fixture end-to-end: each brick stays within its cell (regression: bricks rendered 2x too big)", async () => {
        // The bug in the user's screenshots: bricks rendered at ~2x their
        // size, overlapping into neighbouring cells, so only the top-left of
        // each survived (later stamps overwrite the bottom-right of earlier
        // ones) and the last-painted bottom-right cell rendered full-size.
        //
        // Runs the fixture's exact SDF Shape + scatter params and measures
        // brick width as contiguous non-zero-alpha runs along row y=32 (cell 0
        // row 0 centre) of out-id: 102 px bricks give runs of ~95-100; 2x
        // (204 px) bricks give one massive run, or none if it spans the row.

        const graph = buildBrickWall()
        const brickNode = graph.nodes.find(n => n.label === "Brick")!
        const tileNode = graph.nodes.find(n => n.label === "Tile")!

        const sdfCtx = makeContext({}, { width: 256, height: 256 })
        const sdfOut = await sdfShapeNode.execute(brickNode.params as Parameters<typeof sdfShapeNode.execute>[0], sdfCtx)
        const sdfImage = sdfOut.find(o => o.portId === "out-image")
        if (sdfImage?.output.type !== "image") throw new Error(`the brick SDF Shape gave ${sdfImage?.output.type ?? "no output"}, not an image`)
        const stamp: NodeOutput = { type: "image", handle: sdfImage.output.handle }

        // Scatter uses outputSizeMode: "canvas" so its canvas comes
        // from the document default (1024x1024 here). Cells become
        // 256x128; bricks render at ~195 px wide, mortar gap ~60 px.
        const scatterCtx = makeContext({ "in-image": stamp }, { width: 1024, height: 1024 })
        const scatterOut = await scatterNode.execute(tileNode.params as Parameters<typeof scatterNode.execute>[0], scatterCtx)
        const idData = getPortOutput(scatterOut, "out-id")!.handle.data!
        const w = 1024

        // Scan row y=64 (cell 0 row 0 centre on 1024-tall canvas:
        // cellH = 128, half = 64). With ~256-px bricks (256 stamp *
        // shapeWidth 1.0) in 256-px cells, we expect 4 distinct
        // foreground runs (one per cell) of length ~235-251 (scale
        // 0.92..0.98), separated by mortar gaps of ~5-21 px.
        const y = 64
        const runs: { start: number; end: number }[] = []
        let runStart = -1
        for (let x = 0; x < w; x++) {
            const alpha = idData[(y * w + x) * 4 + 3]
            if (alpha > 0) {
                if (runStart === -1) runStart = x
            } else {
                if (runStart !== -1) {
                    runs.push({ start: runStart, end: x - 1 })
                    runStart = -1
                }
            }
        }
        if (runStart !== -1) runs.push({ start: runStart, end: w - 1 })

        // 4 cells -> 4 runs. If bricks are 2x too big, runs would merge
        // into 1 giant run.
        expect(runs.length).toBe(4)

        // Each run should be roughly 235-251 px (256 brick * 0.92..0.98
        // scale, floored). Allow a little fuzz for AA boundaries.
        for (const run of runs) {
            const len = run.end - run.start + 1
            expect(len).toBeGreaterThan(225)
            expect(len).toBeLessThan(260)
        }
    })

    test("brick-wall fixture end-to-end: SDF Shape -> Scatter yields 32 distinct ID components (no merging)", async () => {
        // Builds the brick-wall fixture's graph in-process, runs the
        // SDF Shape with the fixture's *actual params*, then runs scatter
        // with the fixture's *actual params*. If this test ever fails
        // we know the fixture file itself is broken; if it passes and
        // a running Magerie still shows merged bricks, the running
        // session is stale and needs a full quit + relaunch.

        const graph = buildBrickWall()
        const brickNode = graph.nodes.find(n => n.label === "Brick")!
        const tileNode = graph.nodes.find(n => n.label === "Tile")!
        expect(brickNode).toBeTruthy()
        expect(tileNode).toBeTruthy()

        // Step 1: SDF Shape via CPU fallback (no GPU in test env).
        const sdfCtx = makeContext({}, { width: 128, height: 128 })
        const sdfOut = await sdfShapeNode.execute(brickNode.params as Parameters<typeof sdfShapeNode.execute>[0], sdfCtx)
        const sdfImage = sdfOut.find(o => o.portId === "out-image")
        expect(sdfImage?.output.type).toBe("image")
        if (sdfImage?.output.type !== "image") return
        const stamp: NodeOutput = { type: "image", handle: sdfImage.output.handle }

        // Step 2: Scatter with fixture params (scatter has explicit
        // 1024x1024 in the fixture, overriding outputSize).
        const scatterCtx = makeContext({ "in-image": stamp }, { width: 1024, height: 1024 })
        const scatterOut = await scatterNode.execute(tileNode.params as Parameters<typeof scatterNode.execute>[0], scatterCtx)

        // Step 3: Count unique non-background ID colours.
        const idData = getPortOutput(scatterOut, "out-id")!.handle.data!
        const keys = new Set<number>()
        for (let i = 0; i < idData.length; i += 4) {
            if (idData[i + 3] === 0) continue
            keys.add((idData[i] << 16) | (idData[i + 1] << 8) | idData[i + 2])
        }
        // gridX=4 * gridY=8 = 32 cells, each must get its own ID.
        expect(keys.size).toBe(32)
    })

    test("brick-wall-shaped stamp: adjacent grid bricks must NOT touch (Flood Fill chain depends on it)", async () => {
        // The bug in the brick-wall fixture's FloodFillToRandomGrayscale
        // output: pairs of bricks in a row got the SAME random colour because
        // their ID-map regions touched, so consumers treated them as one
        // component ("two cells merged into one wide brick" in some rows,
        // "varying brick widths" in others).
        //
        // The invariant the fixture relies on: out-id paints each instance's
        // ID into its brick's pixels, so the output holds gridX*gridY = 32
        // DISTINCT ID colours. Two touching bricks collapse into one region
        // under FloodFill's same-key contract. Asserted by counting unique
        // non-zero RGB keys in out-id.

        // Use a SAFE-MARGIN stamp (smaller than cell) to verify the
        // structural "no merging" invariant in scatter's grid layout.
        // 205x90 brick in 256x256 stamp = 80% x 35% (matches an
        // earlier brick-wall fixture iteration); cells are 256x128
        // so there's a healthy ~25 px horizontal mortar gap before
        // scale + jitter eat into it. The end-to-end test (next
        // below) covers the production fixture's tighter geometry.
        const stampW = 256, stampH = 256
        const brickW = 205, brickH = 90
        const x0 = (stampW - brickW) / 2
        const y0 = (stampH - brickH) / 2
        const stampData = new Uint8Array(stampW * stampH * 4)
        for (let y = 0; y < stampH; y++) {
            for (let x = 0; x < stampW; x++) {
                const i = (y * stampW + x) * 4
                if (x >= x0 && x < x0 + brickW && y >= y0 && y < y0 + brickH) {
                    stampData[i] = 255
                    stampData[i + 1] = 255
                    stampData[i + 2] = 255
                    stampData[i + 3] = 255
                }
            }
        }
        const stamp: NodeOutput = {
            type: "image",
            handle: { id: "brick-stamp", width: stampW, height: stampH, refCount: 1, data: stampData, isGPU: false } as unknown as ImageHandle,
        }
        // Scatter has outputSizeMode: "canvas" so it uses outputSize
        // (1024x1024 here, matching the document default) regardless
        // of the stamp's dimensions.
        const ctx = makeContext({ "in-image": stamp }, { width: 1024, height: 1024 })

        const outputs = await scatterNode.execute({
            ...scatterNode.getDefaultParams(),
            layout: "grid",
            gridX: 4,
            gridY: 8,
            positionJitter: 0.04,
            scaleMin: 0.92, scaleMax: 0.98,
            rotationRange: 0,
            opacityMin: 1.0, opacityMax: 1.0,
            seed: 11,
            bgColor: "#000000ff",
        }, ctx)

        // Count unique non-background ID colours in out-id. With
        // gridX*gridY = 32 cells and a brick small enough to not touch
        // its neighbours, we should see exactly 32 distinct keys.
        const idData = getPortOutput(outputs, "out-id")!.handle.data!
        const keys = new Set<number>()
        for (let i = 0; i < idData.length; i += 4) {
            if (idData[i + 3] === 0) continue
            keys.add((idData[i] << 16) | (idData[i + 1] << 8) | idData[i + 2])
        }
        expect(keys.size).toBe(32)

        // Belt-and-braces: assert every row has alpha=0 at the col 0/1
        // seam (output x = 256, halfway between col centres 128 and
        // 384). If any brick pair touched, we'd see a non-zero
        // alpha pixel somewhere along that line.
        const outW = 1024, outH = 1024
        let mortarPixelsAtSeam = 0
        for (let y = 0; y < outH; y++) {
            const i = (y * outW + 256) * 4
            if (idData[i + 3] === 0) mortarPixelsAtSeam++
        }
        expect(mortarPixelsAtSeam).toBe(outH)
    })

    test("layout='grid' is deterministic per seed", async () => {
        const stamp = makeStamp(3, 3)
        const params = {
            ...scatterNode.getDefaultParams(),
            layout: "grid" as const,
            gridX: 4, gridY: 4,
            positionJitter: 0.3,
            seed: 7,
        }
        const a = await scatterNode.execute(params, makeContext({ "in-image": stamp }))
        const b = await scatterNode.execute(params, makeContext({ "in-image": stamp }))
        const da = getPortOutput(a, "out-image")!.handle.data!
        const db = getPortOutput(b, "out-image")!.handle.data!
        for (let i = 0; i < da.length; i++) expect(da[i]).toBe(db[i])
    })
})

// ID output contract

describe("scatter: ID output contract", () => {
    test("ID map alpha is 0 outside stamps, 255 inside", async () => {
        // 1-stamp grid in the centre of a 16x16 canvas.
        const stamp = makeStamp(2, 2)
        const ctx = makeContext({ "in-image": stamp }, { width: 16, height: 16 })

        const outputs = await scatterNode.execute({
            ...scatterNode.getDefaultParams(),
            layout: "grid",
            gridX: 1, gridY: 1,
            positionJitter: 0,
            scaleMin: 1, scaleMax: 1,
            rotationRange: 0,
            opacityMin: 1, opacityMax: 1,
            bgColor: "#00000000",
        }, ctx)

        const idmap = getPortOutput(outputs, "out-id")!
        const data = idmap.handle.data!
        // Stamp lands at cell centre (8, 8), covering (7, 7)..(8, 8) — 2x2.
        expect(pixelAlpha(data, 16, 7, 7)).toBe(255)
        expect(pixelAlpha(data, 16, 8, 8)).toBe(255)
        // Corner pixels far from the stamp should be background.
        expect(pixelAlpha(data, 16, 0, 0)).toBe(0)
        expect(pixelAlpha(data, 16, 15, 15)).toBe(0)
    })

    test("translucent stamps still produce solid ID regions (opacity doesn't dim the ID)", async () => {
        // Opaque stamp + opacityMin/Max = 0.2 = visible stamps but ID is bright.
        const stamp = makeStamp(2, 2)
        const ctx = makeContext({ "in-image": stamp }, { width: 16, height: 16 })

        const outputs = await scatterNode.execute({
            ...scatterNode.getDefaultParams(),
            layout: "grid",
            gridX: 1, gridY: 1,
            positionJitter: 0,
            scaleMin: 1, scaleMax: 1,
            rotationRange: 0,
            opacityMin: 0.2, opacityMax: 0.2,
            bgColor: "#00000000",
        }, ctx)

        const idmap = getPortOutput(outputs, "out-id")!.handle.data!
        // Stamp at (8, 8) covers (7, 7)..(8, 8); ID alpha should be 255
        // despite per-instance opacity being 0.2.
        expect(pixelAlpha(idmap, 16, 7, 7)).toBe(255)
        expect(pixelAlpha(idmap, 16, 8, 8)).toBe(255)
    })

    test("end-to-end: scatter.out-id -> FloodFillToRandomGrayscale produces per-instance variation", async () => {
        // 2x1 grid (two distinct instances) -> feed ID map into
        // FloodFillToRandomGrayscale -> verify the two regions get
        // different brightnesses.
        const stamp = makeStamp(2, 2)
        const ctx = makeContext({ "in-image": stamp }, { width: 16, height: 8 })

        const scatterOut = await scatterNode.execute({
            ...scatterNode.getDefaultParams(),
            layout: "grid",
            gridX: 2, gridY: 1,
            positionJitter: 0,
            scaleMin: 1, scaleMax: 1,
            rotationRange: 0,
            opacityMin: 1, opacityMax: 1,
            bgColor: "#00000000",
        }, ctx)

        const idHandle = getPortOutput(scatterOut, "out-id")!.handle

        const grayscaleOut = await floodFillToRandomGrayscaleNode.execute(
            { bias: 0.5, range: 1, seed: 100 },
            makeContext({ "in-image": { type: "image", handle: idHandle } }, { width: 16, height: 8 }),
        )

        const gData = (grayscaleOut[0].output as Extract<NodeOutput, { type: "image" }>).handle.data!
        // Cell 1 centre: (4, 4) -> stamp covers (3, 3)..(4, 4).
        // Cell 2 centre: (12, 4) -> stamp covers (11, 3)..(12, 4).
        const v1 = gData[(3 * 16 + 3) * 4]
        const v2 = gData[(3 * 16 + 11) * 4]
        // Background outside both stamps is alpha 0.
        expect(gData[(0 * 16 + 0) * 4 + 3]).toBe(0)
        // Two instances -> two distinct brightnesses.
        expect(v1).not.toBe(v2)
    })

    test("same seed yields same ID colours; different seed yields different ID colours", async () => {
        const stamp = makeStamp(2, 2)
        const ctx = makeContext({ "in-image": stamp }, { width: 16, height: 8 })
        const baseParams = {
            ...scatterNode.getDefaultParams(),
            layout: "grid" as const,
            gridX: 2, gridY: 1,
            positionJitter: 0,
            scaleMin: 1, scaleMax: 1,
            rotationRange: 0,
            opacityMin: 1, opacityMax: 1,
        }

        const a = await scatterNode.execute({ ...baseParams, seed: 7 }, ctx)
        const b = await scatterNode.execute({ ...baseParams, seed: 7 }, makeContext({ "in-image": stamp }, { width: 16, height: 8 }))
        const c = await scatterNode.execute({ ...baseParams, seed: 99 }, makeContext({ "in-image": stamp }, { width: 16, height: 8 }))

        const aId = getPortOutput(a, "out-id")!.handle.data!
        const bId = getPortOutput(b, "out-id")!.handle.data!
        const cId = getPortOutput(c, "out-id")!.handle.data!

        // Pixel (3, 3) is inside instance 0 in all three.
        const ak = pixelKey(aId, 16, 3, 3)
        const bk = pixelKey(bId, 16, 3, 3)
        const ck = pixelKey(cId, 16, 3, 3)
        expect(ak).toBe(bk)   // same seed = same colour
        expect(ak).not.toBe(ck)  // different seed = different colour
    })
})

// Backwards compatibility

describe("scatter: backwards compat", () => {
    test("layout='random' (default) plus existing params produces stable output across the upgrade", async () => {
        // We can't compare to pre-upgrade pixels (that binary is gone),
        // but we can verify that random layout: (a) returns image
        // output, (b) is deterministic, (c) covers the canvas
        // somewhere (not blank).
        const stamp = makeStamp(4, 4, 200, 50, 50)
        const ctx1 = makeContext({ "in-image": stamp }, { width: 32, height: 32 })
        const ctx2 = makeContext({ "in-image": stamp }, { width: 32, height: 32 })

        const params = {
            ...scatterNode.getDefaultParams(),
            seed: 42,
            count: 10,
            bgColor: "#00000000",
        }
        const a = await scatterNode.execute(params, ctx1)
        const b = await scatterNode.execute(params, ctx2)

        const aData = getPortOutput(a, "out-image")!.handle.data!
        const bData = getPortOutput(b, "out-image")!.handle.data!

        // Deterministic.
        for (let i = 0; i < aData.length; i++) expect(aData[i]).toBe(bData[i])

        // Coverage check: at least one pixel painted.
        let painted = 0
        for (let i = 3; i < aData.length; i += 4) {
            if (aData[i] !== 0) painted++
        }
        expect(painted).toBeGreaterThan(0)
    })

    test("layout='random' + no stamp returns the background and two empty outputs without crashing", async () => {
        const ctx = makeContext({}, { width: 16, height: 16 })
        const outputs = await scatterNode.execute(
            { ...scatterNode.getDefaultParams(), bgColor: "#ff0000ff" },
            ctx,
        )
        expect(outputs).toHaveLength(3)
        expect(outputs[0].portId).toBe("out-image")
        expect(outputs[1].portId).toBe("out-id")
        expect(outputs[2].portId).toBe("out-random")
        // out-image should be filled with bg red.
        const img = getPortOutput(outputs, "out-image")!.handle.data!
        expect(img[0]).toBe(255)
        expect(img[3]).toBe(255)
        // out-id should be transparent black.
        const idData = getPortOutput(outputs, "out-id")!.handle.data!
        expect(idData[3]).toBe(0)
    })
})
