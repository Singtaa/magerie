// Regression: Image node must preserve a NON-SQUARE image's aspect.
//
// Root cause (workflow diagnosis + verification, 2026-06-16): when an image is
// loaded via a path that does NOT stamp the real dimensions into params
// (asset-picker / ImageControl, MAL "add asset", omni, or a reopened .mage saved
// by those paths), `canvasWidth`/`canvasHeight` keep the square 1024x1024
// default. The PIPELINE output is fine (composeLayers' single-layer fast path
// returns the real-dim layer texture; canvasWidth/Height are only fallbacks).
// The bug lives in the NATIVE paint session:
//
//   1. The bottom-layer bootstrap blit (usePainting.ts syncNativeLayersForNode)
//      copies only a `canvasWidth x canvasHeight` (stale-square) region of the
//      real-dim bootstrap texture into the native layer, cropping the overflow
//      the user calls "the bar". Erasing/painting then composites the native
//      stack and the bar is already gone (S1).
//   2. resolveNodeTexture falls back to the square params for a layer that has
//      no per-layer texture yet (a freshly added / non-bottom layer), so the
//      native session is created square — feeding duplicate an empty square (S2).
//
// These tests pin both. The first (executor) test documents that the pipeline
// half is already correct and must stay that way.

import { describeIf, test, expect, mountTestHarness, wallSleep, settle } from "./framework"
import { createMockContext } from "./test-helpers"
import React, { useCallback, useMemo, useRef } from "react"
import { View } from "magerie-react"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import type { ExecutionContext, GPUContext } from "../src/pipeline"
import type { ImageParams } from "../src/node-types"
import { imageNode } from "../src/nodes/io/image"
import { usePainting } from "../src/node-graph/hooks"
import { ActionLog } from "../src/actions"
import type { GraphNode, Connection } from "../src/node-graph/types"
import type { Layer } from "../src/node-types/types"
import type { UsePaintingResult } from "../src/node-graph/hooks/types"

type Gpu = NonNullable<ReturnType<typeof createGPUContext>>

// Build real PNG bytes for a w×h solid-color image by round-tripping a GPU
// texture through the PNG encoder.
function makePng(gpu: Gpu, w: number, h: number, r: number, g: number, b: number): ArrayBuffer {
    const rgba = new Uint8Array(w * h * 4)
    for (let i = 0; i < w * h; i++) {
        rgba[i * 4 + 0] = r
        rgba[i * 4 + 1] = g
        rgba[i * 4 + 2] = b
        rgba[i * 4 + 3] = 255
    }
    const texId = gpu.createTextureFromRGBA(rgba, w, h)
    const png = gpu.encodeTextureToPng!(texId)!
    gpu.releaseTexture(texId)
    return png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength)
}

// A 64x96 (non-square, tall) texture: rows 0..63 red (inside the square),
// rows 64..95 green ("the bar" beyond a 64x64 square).
function makeTwoToneTall(gpu: Gpu): string {
    const W = 64, H = 96
    const rgba = new Uint8Array(W * H * 4)
    for (let y = 0; y < H; y++) {
        const inBar = y >= 64
        for (let x = 0; x < W; x++) {
            const i = (y * W + x) * 4
            rgba[i + 0] = inBar ? 40 : 200
            rgba[i + 1] = inBar ? 200 : 40
            rgba[i + 2] = 40
            rgba[i + 3] = 255
        }
    }
    return gpu.createTextureFromRGBA(rgba, W, H)
}

function makeContext(gpu: GPUContext | undefined, assets: Map<string, ArrayBuffer>): ExecutionContext {
    return createMockContext({ nodeId: "img-nonsquare-test", readAsset: (ref: string) => assets.get(ref) ?? null, gpu })
}

async function runExecutor(params: ImageParams, ctx: ExecutionContext) {
    let result: Awaited<ReturnType<typeof imageNode.execute>> | null = null
    void imageNode.execute(params, ctx).then((r) => { result = r })
    await settle("imageNode.execute", () => result !== null)
    if (!result) throw new Error("imageNode.execute resolved to nothing")
    return result
}

// EXECUTOR (pipeline output): already correct; guard against regression
describeIf(isGPUAvailable(), "Image node non-square: pipeline output", () => {
    test("composites at the asset's real aspect even when params are a stale square", async () => {
        const gpu = createGPUContext()!
        const assets = new Map<string, ArrayBuffer>()
        // Tall asset (64 wide x 96 tall). The bottom 32 rows are "the bar".
        const ref = "assets/nonsquare-tall.png"
        assets.set(ref, makePng(gpu, 64, 96, 200, 100, 50))

        const params = imageNode.getDefaultParams()
        params.canvasWidth = 64   // stale square
        params.canvasHeight = 64
        params.assetRef = ref

        const ctx = makeContext(gpu, assets)
        const out = await runExecutor(params, ctx)

        const port = out.find((o) => o.portId === "out-image")
        if (!port || port.output.type !== "image") throw new Error("no image output")
        const handle = port.output.handle

        expect(handle.width).toBe(64)
        expect(handle.height).toBe(96)

        const rb = gpu.readbackTexture(handle.textureId)
        if (!rb) throw new Error("readback failed")
        const idx = (88 * rb.width + 32) * 4 // a pixel deep in "the bar"
        expect(rb.data[idx + 3]).toBeGreaterThan(200) // not cropped away
        expect(rb.data[idx + 0]).toBeGreaterThan(150) // ≈ asset red

        gpu.releaseTexture(handle.textureId)
    })
})

// NATIVE SESSION: the actual S1/S2 bug surface
const NODE_ID = "img1"

function makeLayer(id: string, name: string): Layer {
    return {
        id, name, visible: true, opacity: 1, blendMode: "normal",
        locked: false, alphaLock: false, clippingMask: false,
    }
}

// Stale-square params (64x64) but a real, non-square bottom-layer bootstrap.
function makeNode(layers: Layer[], activeId?: string): GraphNode {
    return {
        id: NODE_ID, type: "image",
        x: 0, y: 0, width: 256, height: 256,
        params: {
            canvasWidth: 64,
            canvasHeight: 64,
            layers,
            activeLayerId: activeId ?? layers[0]?.id ?? "",
        },
    } as unknown as GraphNode
}

interface SessionAPI {
    painting: () => UsePaintingResult
    nodeRef: () => GraphNode
}

let sapi: SessionAPI | null = null

function SessionHarness({
    instanceState,
    outputTextures,
}: {
    instanceState: Map<string, string>
    outputTextures: Map<string, string>
}) {
    const layers = useMemo(() => [makeLayer("L1", "L1")], [])
    const latestNodesRef = useRef<GraphNode[]>([makeNode(layers)])
    const latestConnectionsRef = useRef<Connection[]>([])
    const actionLog = useMemo(() => new ActionLog(), [])
    const handleParamChange = useCallback(() => {}, [])
    const applyLayerSnapshot = useCallback(() => {}, [])
    const screenToWorld = useCallback((x: number, y: number) => ({ x, y }), [])

    const getNodeInstanceState = useCallback(<T,>(nodeId: string, key: string): T | undefined => {
        return instanceState.get(`${nodeId}::${key}`) as T | undefined
    }, [instanceState])

    // Minimal playbackStore stub exposing nodeOutputTextures (real-dim output).
    const playbackStore = useMemo(() => ({
        getSnapshot: () => ({ nodeOutputTextures: outputTextures }),
        subscribe: () => () => {},
    }), [outputTextures]) as unknown as Parameters<typeof usePainting>[0]["playbackStore"]

    const painting = usePainting({
        latestNodesRef,
        latestConnectionsRef,
        docContext: null,
        screenToWorld,
        handleParamChange,
        applyLayerSnapshot,
        actionLog,
        getNodeInstanceState,
        playbackStore,
    })

    sapi = { painting: () => painting, nodeRef: () => latestNodesRef.current[0] }
    return <View testID="session-harness" style={{ width: 100, height: 100 }} />
}

describeIf(isGPUAvailable(), "Image node non-square: native session", () => {
    test("bottom-layer bootstrap blit copies the FULL non-square image, not a square crop (S1)", () => {
        const gpu = magerie.gpu!
        // Two-tone bootstrap: rows 0..63 red (inside the square), rows 64..95
        // green ("the bar"). 64x96 — non-square.
        const W = 64, H = 96
        const bootstrapTex = makeTwoToneTall(gpu)

        const instanceState = new Map<string, string>()
        instanceState.set(`${NODE_ID}::paintCanvasTextureId:L1`, bootstrapTex)
        const outputTextures = new Map<string, string>()
        outputTextures.set(NODE_ID, bootstrapTex)

        mountTestHarness(<SessionHarness instanceState={instanceState} outputTextures={outputTextures} />)
        if (!sapi) throw new Error("harness not mounted")
        const painting = sapi.painting()

        // Production sizing: resolveNodeTexture reads the bottom layer's own
        // texture → real non-square dims (this part already works).
        const { texW, texH } = painting.resolveNodeTexture(sapi.nodeRef(), "L1")
        expect(texW).toBe(W)
        expect(texH).toBe(H)

        // Create the native session at those real dims + run the bootstrap blit.
        painting.getOrCreateBrushEngine(`${NODE_ID}:L1`, undefined, texW, texH)
        const entry = painting.nativeSessionsRef.current.get(NODE_ID)
        if (!entry) throw new Error("no native session")
        const nid = entry.layerMap.get("L1")
        if (!nid) throw new Error("no native layer for L1")
        const nativeTex = entry.session.layerTextureId(nid)
        const rb = gpu.readbackTexture(nativeTex)
        if (!rb) throw new Error("native layer readback failed")

        expect(rb.width).toBe(W)
        expect(rb.height).toBe(H)

        // Inside the square (row 30): red, present (was already fine).
        const top = (30 * rb.width + 32) * 4
        expect(rb.data[top + 3]).toBeGreaterThan(200)
        expect(rb.data[top + 0]).toBeGreaterThan(150)

        // "The bar" (row 88): must be the green bootstrap pixels. Pre-fix the
        // blit cropped to canvasWidth/Height=64 so this region was transparent.
        const bar = (88 * rb.width + 32) * 4
        expect(rb.data[bar + 3]).toBeGreaterThan(200) // not cropped away
        expect(rb.data[bar + 1]).toBeGreaterThan(150) // ≈ bar green
        expect(rb.data[bar + 0]).toBeLessThan(120)

        gpu.releaseTexture(bootstrapTex)
    })

    test("resolveNodeTexture sizes a textureless layer from the real output, not the square params (S2)", () => {
        const gpu = magerie.gpu!
        // Real-dim node output texture (e.g. the composited non-square image),
        // but the layer being resolved has NO per-layer paint texture yet — the
        // case for a freshly added / duplicated layer.
        const outTex = gpu.createBlankTexture(64, 96, 0, 0, 0, 0)

        const instanceState = new Map<string, string>() // no paintCanvasTextureId:L1
        const outputTextures = new Map<string, string>()
        outputTextures.set(NODE_ID, outTex)

        mountTestHarness(<SessionHarness instanceState={instanceState} outputTextures={outputTextures} />)
        if (!sapi) throw new Error("harness not mounted")
        const painting = sapi.painting()

        const { texW, texH } = painting.resolveNodeTexture(sapi.nodeRef(), "L1")
        // Pre-fix: 64x64 (the stale square params). Post-fix: 64x96 (real output).
        expect(texW).toBe(64)
        expect(texH).toBe(96)

        gpu.releaseTexture(outTex)
    })

    test("ensureNativeSession sizes from the real output even when the caller passes square dims (lasso / spot-first)", () => {
        const gpu = magerie.gpu!
        // No per-layer texture, but the node has a real-dim composited output.
        const outTex = gpu.createBlankTexture(64, 96, 0, 0, 0, 0)
        const instanceState = new Map<string, string>()
        const outputTextures = new Map<string, string>([[NODE_ID, outTex]])

        mountTestHarness(<SessionHarness instanceState={instanceState} outputTextures={outputTextures} />)
        if (!sapi) throw new Error("harness not mounted")
        const painting = sapi.painting()

        // A non-paint caller (lasso's getActiveLayerTexture / spotHeal) passes
        // the stale-square params; ensureNativeSession must override with the
        // real output size so the session and every layer in it is non-square.
        painting.getOrCreateBrushEngine(`${NODE_ID}:L1`, undefined, 64, 64)
        const entry = painting.nativeSessionsRef.current.get(NODE_ID)
        if (!entry || !magerie.canvas) throw new Error("no native session")
        const handle = magerie.canvas.get(entry.session.canvasId)
        if (!handle) throw new Error("no canvas handle")
        expect(handle.width).toBe(64)
        expect(handle.height).toBe(96)

        gpu.releaseTexture(outTex)
    })

    test("duplicate before first paint: ensuring the session bootstraps full pixels to clone (S2)", () => {
        const gpu = magerie.gpu!
        // Two-tone bootstrap (top red / bar green), no session created yet.
        const bootstrapTex = makeTwoToneTall(gpu)
        const instanceState = new Map<string, string>([[`${NODE_ID}::paintCanvasTextureId:L1`, bootstrapTex]])
        const outputTextures = new Map<string, string>([[NODE_ID, bootstrapTex]])

        mountTestHarness(<SessionHarness instanceState={instanceState} outputTextures={outputTextures} />)
        if (!sapi) throw new Error("harness not mounted")
        const painting = sapi.painting()

        // The fix: handleLayerAction("duplicate") now ensures the session before
        // cloning. Replicate that path — no session exists yet.
        expect(!!painting.nativeSessionsRef.current.get(NODE_ID)).toBe(false)
        painting.getOrCreateBrushEngine(NODE_ID, undefined, 64, 64)
        const entry = painting.nativeSessionsRef.current.get(NODE_ID)
        if (!entry || !magerie.canvas) throw new Error("session not created")

        // Clone the bootstrapped bottom layer into a new layer — what duplicate's
        // forwardSideEffect does. Pre-fix the session never existed at this point
        // so the clone (and dst-layer creation) was a no-op → empty layer.
        const srcNid = entry.layerMap.get("L1")
        if (!srcNid) throw new Error("no src native layer")
        const dstNid = entry.session.addLayer()
        magerie.canvas.clonePixels(entry.session.canvasId, srcNid, entry.session.canvasId, dstNid)
        const rb = gpu.readbackTexture(entry.session.layerTextureId(dstNid))
        if (!rb) throw new Error("dst readback failed")

        // The duplicate is the full non-square image, including the bar — not an
        // empty square.
        expect(rb.width).toBe(64)
        expect(rb.height).toBe(96)
        const bar = (88 * rb.width + 32) * 4
        expect(rb.data[bar + 3]).toBeGreaterThan(200)
        expect(rb.data[bar + 1]).toBeGreaterThan(150) // ≈ bar green

        gpu.releaseTexture(bootstrapTex)
    })

    test("layer thumbnail letterboxes a non-square layer instead of squishing it", () => {
        const gpu = magerie.gpu!
        // Wide (96x48) solid-green layer; the thumbnail is a 64x64 square slot.
        const src = gpu.createBlankTexture(96, 48, 0, 0.8, 0, 1)
        const instanceState = new Map<string, string>([[`${NODE_ID}::paintCanvasTextureId:L1`, src]])
        const outputTextures = new Map<string, string>([[NODE_ID, src]])

        mountTestHarness(<SessionHarness instanceState={instanceState} outputTextures={outputTextures} />)
        if (!sapi) throw new Error("harness not mounted")
        const painting = sapi.painting()

        painting.updateLayerThumbnail(NODE_ID, "L1")
        const thumbId = painting.getLayerThumbnailTextureId(NODE_ID, "L1")
        if (!thumbId) throw new Error("no thumbnail")
        const rb = gpu.readbackTexture(thumbId)
        if (!rb) throw new Error("thumb readback failed")

        // Thumb is the square slot size.
        expect(rb.width).toBe(64)
        expect(rb.height).toBe(64)
        // Wide image → contain-fit to 64x32, centered: rows ~0..15 and ~48..63
        // are transparent letterbox bars; the middle band holds the green image.
        const topBar = (4 * rb.width + 32) * 4
        const center = (32 * rb.width + 32) * 4
        expect(rb.data[topBar + 3]).toBeLessThan(40)       // letterbox bar transparent (not squished green)
        expect(rb.data[center + 3]).toBeGreaterThan(200)   // image present
        expect(rb.data[center + 1]).toBeGreaterThan(150)   // ≈ green

        gpu.releaseTexture(src)
    })
})
