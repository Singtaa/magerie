// Vector Frame Node Tests (Phase 0: node shell)
// Verifies the Vector Frame container node is registered under INPUT, sizes its
// on-board body to its Size params, renders a framed body + title pill, and
// emits a transparent rasterized image at width*pixelRatio x height*pixelRatio.

import React from "react"
import { describe, test, expect, expectElement, getText } from "./framework"
import { mountWithProviders } from "./framework/providers"
import { vectorFrameNode, DEFAULT_FRAME_WIDTH, DEFAULT_FRAME_PIXEL_RATIO, DEFAULT_FRAME_HEIGHT, bakedVideoDimensions } from "../src/nodes/io/vectorFrame"
import { getNodeRegistry, NODE_CATEGORIES } from "../src/nodes"
import { calculateNodeMinSize } from "../src/node-graph"
import { VectorFrameNode } from "../src/node-graph/frame/VectorFrameNode"
import type { GraphNode } from "../src/node-graph"
import type { VectorFrameParams } from "../src/node-types"
import { createMockContext, createMockGPU } from "./test-helpers"

// Structure

describe("vectorFrame - structure", () => {
    test("has correct type, name, and category", () => {
        expect(vectorFrameNode.type).toBe("vectorFrame")
        expect(vectorFrameNode.displayName).toBe("Frame")
        // Renamed from "Vector Frame" (#536): type id must NEVER change (saved
        // docs reference it), and the old name must stay Omni-searchable.
        expect(vectorFrameNode.searchAliases?.includes("vector frame")).toBe(true)
        expect(vectorFrameNode.category).toBe("INPUT")
        // Category must be a real category or the registry throws at register.
        expect((NODE_CATEGORIES as readonly string[]).includes(vectorFrameNode.category)).toBe(true)
    })

    test("no inputs; image output + video output (#539)", () => {
        expect(vectorFrameNode.ports.inputs.length).toBe(0)
        expect(vectorFrameNode.ports.outputs.length).toBe(2)
        expect(vectorFrameNode.ports.outputs[0].id).toBe("out-image")
        expect(vectorFrameNode.ports.outputs[0].type).toBe("image")
        expect(vectorFrameNode.ports.outputs[1].id).toBe("out-video")
        expect(vectorFrameNode.ports.outputs[1].type).toBe("video")
    })

    test("is an image-output node: side-floating, auto-hide ports, user-sized", () => {
        expect(vectorFrameNode.capabilities?.sideFloatingPorts).toBe(true)
        expect(vectorFrameNode.capabilities?.autoHidePorts).toBe(true)
        expect(vectorFrameNode.capabilities?.userSized).toBe(true)
    })

    test("default params", () => {
        const d = vectorFrameNode.getDefaultParams()
        expect(d.width).toBe(DEFAULT_FRAME_WIDTH)
        expect(d.height).toBe(DEFAULT_FRAME_HEIGHT)
        expect(d.clipContents).toBe(true)
        expect(d.sizeMode).toBe("fixed")
        // 2 since #573: a 512pt frame emitting a 512px raster meant vector
        // content lost half its resolution the moment it left the frame.
        expect(d.pixelRatio).toBe(DEFAULT_FRAME_PIXEL_RATIO)
        expect(Array.isArray(d.memberOrder)).toBe(true)
        expect(d.memberOrder?.length).toBe(0)
    })
})

// Registration

describe("vectorFrame - registration", () => {
    test("registered in the node registry", () => {
        const def = getNodeRegistry().get("vectorFrame")
        expect(def).toBeTruthy()
        expect(def?.displayName).toBe("Frame")
    })
})

// Sizing (calculateNodeMinSize)

describe("vectorFrame - sizing", () => {
    test("body sizes to default Size params", () => {
        const size = calculateNodeMinSize("vectorFrame", vectorFrameNode.getDefaultParams() as Record<string, unknown>)
        expect(size.width).toBe(DEFAULT_FRAME_WIDTH)
        expect(size.height).toBe(DEFAULT_FRAME_HEIGHT)
    })

    test("body tracks custom Size params", () => {
        const params: VectorFrameParams = { width: 800, height: 300, clipContents: true, sizeMode: "fixed", pixelRatio: 1, memberOrder: [] }
        const size = calculateNodeMinSize("vectorFrame", params as unknown as Record<string, unknown>)
        expect(size.width).toBe(800)
        expect(size.height).toBe(300)
    })

    test("clamps to the small resize floor", () => {
        const params: VectorFrameParams = { width: 8, height: 8 }
        const size = calculateNodeMinSize("vectorFrame", params as unknown as Record<string, unknown>)
        // definition.minWidth/minHeight = 32
        expect(size.width).toBe(32)
        expect(size.height).toBe(32)
    })
})

// Execution (Phase 0: blank transparent raster)

describe("vectorFrame - execution", () => {
    test("cancellation returns empty", async () => {
        const ctx = createMockContext({ isCancelled: () => true })
        const result = await vectorFrameNode.execute(vectorFrameNode.getDefaultParams(), ctx)
        expect(result[0].portId).toBe("out-image")
        expect(result[0].output.type).toBe("empty")
    })

    test("GPU path allocates the frame fill at Size x pixelRatio (default opaque white)", async () => {
        const { gpu, calls } = createMockGPU()
        const ctx = createMockContext({ gpu })
        const result = await vectorFrameNode.execute(vectorFrameNode.getDefaultParams(), ctx)

        const blank = calls.find(c => c.method === "createBlankTexture")
        expect(blank).toBeTruthy()
        // (w, h, r, g, b, a) — opaque white fill at Size x ratio. Expressed as
        // the RELATIONSHIP rather than baked numbers, so a future ratio change
        // is a one-line edit here instead of a hunt through literals.
        const pr = DEFAULT_FRAME_PIXEL_RATIO
        expect(blank?.args).toEqual([DEFAULT_FRAME_WIDTH * pr, DEFAULT_FRAME_HEIGHT * pr, 1, 1, 1, 1])

        expect(result[0].output.type).toBe("image")
        if (result[0].output.type === "image") {
            expect(result[0].output.handle.isGPU).toBe(true)
            expect(result[0].output.handle.width).toBe(DEFAULT_FRAME_WIDTH * pr)
            expect(result[0].output.handle.height).toBe(DEFAULT_FRAME_HEIGHT * pr)
        }
    })

    test("backgroundColor drives the fill (transparent honored)", async () => {
        const { gpu, calls } = createMockGPU()
        const ctx = createMockContext({ gpu })
        // No explicit pixelRatio: the executor falls back to the default, so
        // the raster is 64 x the default ratio.
        const params: VectorFrameParams = { width: 64, height: 64, backgroundColor: "transparent" }
        await vectorFrameNode.execute(params, ctx)
        const blank = calls.find(c => c.method === "createBlankTexture")
        const px = 64 * DEFAULT_FRAME_PIXEL_RATIO
        expect(blank?.args).toEqual([px, px, 0, 0, 0, 0])
    })

    test("pixelRatio scales the raster resolution", async () => {
        const { gpu, calls } = createMockGPU()
        const ctx = createMockContext({ gpu })
        const params: VectorFrameParams = { width: 100, height: 50, pixelRatio: 2, backgroundColor: "transparent" }
        const result = await vectorFrameNode.execute(params, ctx)

        const blank = calls.find(c => c.method === "createBlankTexture")
        expect(blank?.args).toEqual([200, 100, 0, 0, 0, 0])
        if (result[0].output.type === "image") {
            expect(result[0].output.handle.width).toBe(200)
            expect(result[0].output.handle.height).toBe(100)
        }
    })

    test("CPU fallback (no gpu) returns a transparent image at Size x pixelRatio", async () => {
        const ctx = createMockContext() // no gpu
        const params: VectorFrameParams = { width: 16, height: 8 }
        const result = await vectorFrameNode.execute(params, ctx)
        expect(result[0].output.type).toBe("image")
        if (result[0].output.type === "image") {
            const handle = result[0].output.handle
            const pr = DEFAULT_FRAME_PIXEL_RATIO
            expect(handle.isGPU).toBe(false)
            // The CPU path must size identically to the GPU one, or a
            // no-GPU environment silently produces a different-resolution
            // document from the same params.
            expect(handle.width).toBe(16 * pr)
            expect(handle.height).toBe(8 * pr)
            if (!handle.isGPU) {
                // Zeroed buffer == fully transparent.
                expect(handle.data.length).toBe(16 * pr * 8 * pr * 4)
                expect(handle.data.every(b => b === 0)).toBe(true)
            }
        }
    })
})

// On-board body render

function makeFrameNode(over: Partial<GraphNode> = {}): GraphNode {
    return {
        id: "vf1",
        type: "vectorFrame",
        x: 40,
        y: 40,
        label: "Frame 1",
        inputs: [],
        outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
        width: DEFAULT_FRAME_WIDTH,
        height: DEFAULT_FRAME_HEIGHT,
        params: vectorFrameNode.getDefaultParams(),
        ...over,
    }
}

describe("vectorFrame - on-board body", () => {
    test("renders a framed body sized to the node, plus a title pill", () => {
        const node = makeFrameNode({ width: 256, height: 192 })
        mountWithProviders(
            <VectorFrameNode
                node={node}
                isSelected={false}
                chrome={{ onSelect: () => {}, onMove: () => {} }}
            />,
        )

        expectElement(`node-${node.id}`).toBeVisible()
        expectElement(`node-${node.id}`).toHaveRect({ width: 256, height: 192 })
        // Title pill renders below the body (like Renderer2DNode/ImageNode); it
        // sits just outside the body container's own rect by design, so assert
        // its size + label rather than the clip-sensitive toBeVisible.
        expectElement(`node-title-pill-${node.id}`).toHaveNonZeroSize()
        expect(getText(`node-title-${node.id}`)).toBe("Frame 1")
    })

    test("selected frame body is still visible", () => {
        const node = makeFrameNode()
        mountWithProviders(
            <VectorFrameNode
                node={node}
                isSelected={true}
                chrome={{ onSelect: () => {}, onMove: () => {} }}
            />,
        )
        expectElement(`node-${node.id}`).toBeVisible()
    })
})

// #573 — raster resolution

describe("vectorFrame raster resolution (#573)", () => {
    test("a pre-v2 document's stamped pixelRatio 1 migrates forward", () => {
        // `pixelRatio` has never been user-settable - no in-body param rows, and
        // the pill popover does not expose it - so a stamped 1 is a DEFAULT, not
        // intent. Migrating it is correct where migrating a real user value
        // would not be. Without this, an existing document's frames would emit
        // half-resolution rasters forever while newly created ones did not.
        const migrated = vectorFrameNode.migrateParams!(1, {
            width: 512, height: 512, pixelRatio: 1, memberOrder: [],
        })
        expect(migrated.pixelRatio).toBe(DEFAULT_FRAME_PIXEL_RATIO)
    })

    test("migration leaves a value that is NOT the old default alone", () => {
        // Anything other than 1 could only have come from a script or a future
        // control, i.e. it is intent. The migration must not touch it.
        for (const ratio of [0.5, 3, 4]) {
            const out = vectorFrameNode.migrateParams!(1, { pixelRatio: ratio })
            expect(out.pixelRatio).toBe(ratio)
        }
    })

    test("migration is idempotent and a no-op at the current version", () => {
        const once = vectorFrameNode.migrateParams!(1, { pixelRatio: 1 })
        const twice = vectorFrameNode.migrateParams!(2, { ...once })
        expect(twice.pixelRatio).toBe(DEFAULT_FRAME_PIXEL_RATIO)
    })

    test("the backing cap steps the RATIO down instead of squashing the aspect", async () => {
        const { gpu, calls } = createMockGPU()
        const ctx = createMockContext({ gpu })
        // 8000x1000 at ratio 2 wants 16000x2000. Clamping the axes
        // independently gave 8192x2000 - the long axis squashed to half, the
        // short one untouched. Unreachable while the ratio was pinned at 1,
        // which is why raising the default had to fix it too.
        const params: VectorFrameParams = {
            width: 8000, height: 1000, pixelRatio: 2, backgroundColor: "transparent",
        }
        await vectorFrameNode.execute(params, ctx)
        const blank = calls.find(c => c.method === "createBlankTexture")
        const [w, h] = blank!.args as number[]

        expect(w).toBeLessThanOrEqual(8192)
        expect(h).toBeLessThanOrEqual(8192)
        // Aspect preserved to within a rounding pixel.
        expect(Math.abs(w / h - 8000 / 1000)).toBeLessThan(0.02)
        // ...and it actually used the cap rather than silently dropping to 1x.
        expect(w).toBeGreaterThan(8000)
    })

    test("a frame small enough to fit gets the full requested ratio", async () => {
        const { gpu, calls } = createMockGPU()
        const ctx = createMockContext({ gpu })
        const params: VectorFrameParams = {
            width: 400, height: 200, pixelRatio: 2, backgroundColor: "transparent",
        }
        await vectorFrameNode.execute(params, ctx)
        const blank = calls.find(c => c.method === "createBlankTexture")
        expect((blank!.args as number[]).slice(0, 2)).toEqual([800, 400])
    })
})

// Baked video dimensions vs the pixelRatio migration (review round, 2026-08-22)
//
// out-video used to recompute its composition size from rasterDimensions(),
// which reads the frame's CURRENT pixelRatio. #573's v2 migration rewrites that
// from 1 to 2 on every saved Frame, so a document containing an already-baked
// Frame came back declaring twice the resolution of the MP4 it points at. The
// Monitor composed and the Exporter wrote at the declared size from half-size
// source frames - a soft 2x upscale at 4x the pixel cost, with nothing marking
// the bake stale (the content hash covers states / transitions / members only).

describe("Frame out-video reports the dimensions the MP4 was written at", () => {
    const BAKED: Record<string, unknown> = {
        width: 512,
        height: 512,
        pixelRatio: 1,
        assetRef: "assets/baked-mp4",
        sourceGuid: "guid-1",
        bakeFps: 30,
        bakeDurationSec: 2,
    }

    test("the v2 migration pins an existing bake's size before raising pixelRatio", () => {
        const migrated = vectorFrameNode.migrateParams!(1, { ...BAKED }) as Record<string, unknown>

        // Liveness: the migration really ran and did raise pixelRatio, so the
        // dimension assertions below are not passing on an untouched object.
        expect(migrated.pixelRatio).toBe(DEFAULT_FRAME_PIXEL_RATIO)

        // The bake was written at 512x512 (pixelRatio 1) and still is.
        expect(migrated.bakeWidth).toBe(512)
        expect(migrated.bakeHeight).toBe(512)
    })

    test("an un-baked frame gets no bake dimensions stamped", () => {
        // Nothing to pin, and stamping a size would make a later bake look
        // like it had already recorded one.
        const fresh = vectorFrameNode.migrateParams!(1, {
            width: 512, height: 512, pixelRatio: 1,
        }) as Record<string, unknown>
        expect(fresh.pixelRatio).toBe(DEFAULT_FRAME_PIXEL_RATIO)
        expect(fresh.bakeWidth).toBe(undefined)
        expect(fresh.bakeHeight).toBe(undefined)
    })

    test("a bake that already recorded its size is left alone", () => {
        const explicit = vectorFrameNode.migrateParams!(1, {
            ...BAKED, bakeWidth: 300, bakeHeight: 200,
        }) as Record<string, unknown>
        expect(explicit.bakeWidth).toBe(300)
        expect(explicit.bakeHeight).toBe(200)
    })

    test("the declared size follows the recorded bake, not the current pixelRatio", () => {
        // A migrated document: pixelRatio is now 2, but the file on disk is
        // still the 512-square the bake wrote.
        const migrated = {
            ...BAKED, pixelRatio: DEFAULT_FRAME_PIXEL_RATIO, bakeWidth: 512, bakeHeight: 512,
        } as unknown as VectorFrameParams
        expect(bakedVideoDimensions(migrated)).toEqual({ w: 512, h: 512 })

        // Without recorded dims the formula is the fallback, and at pixelRatio
        // 2 it lands on 1024 - which is exactly the wrong answer this pins
        // against, and why migrateParams stamps the dims for old bakes.
        const unrecorded = { ...BAKED, pixelRatio: DEFAULT_FRAME_PIXEL_RATIO } as unknown as VectorFrameParams
        expect(bakedVideoDimensions(unrecorded)).toEqual({ w: 1024, h: 1024 })

        // The writer's even-clamp still applies to recorded dims.
        const odd = { ...BAKED, bakeWidth: 301, bakeHeight: 7 } as unknown as VectorFrameParams
        expect(bakedVideoDimensions(odd)).toEqual({ w: 300, h: 48 })
    })

    test("a migrated old bake declares its real size end to end", () => {
        // The whole point, in one line: migrate a pre-#573 baked Frame and the
        // declared video size still matches the MP4.
        const migrated = vectorFrameNode.migrateParams!(1, { ...BAKED }) as unknown as VectorFrameParams
        expect(bakedVideoDimensions(migrated)).toEqual({ w: 512, h: 512 })
    })
})
