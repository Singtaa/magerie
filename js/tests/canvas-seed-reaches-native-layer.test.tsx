// Does a seeded canvas reach the NATIVE paint layer, or only the pipeline
// composite?
//
// The symptom: lift a region off a freshly seeded canvas and the hole shows
// the checkerboard, as if the layer had never held pixels. The proposed
// cause: the recorder's `seedCanvas` "registers a texture the node SHOWS
// while the native layer stays transparent", a display-only seed.
//
// Two textures that are easy to confuse:
//
//   - the PIPELINE's per-layer texture, instance state at
//     `paintCanvasTextureId:<layerId>`, which `executeWithLayers` composites
//     into the node's out-image (the preview and every downstream consumer),
//     and
//   - the NATIVE layer's texture, owned by the NativeStrokeSession: what a
//     stroke draws into and what `getActiveLayerTexture` hands the lasso
//     tools to lift, cut and transform.
//
// `seedNativeLayerBootstrap` should carry the first into the second when a
// native layer is created. That is a pixel question, so this reads pixels:
// off the native layer, off the lifted piece, and out of the cut's hole.
//
// It is also an A/B: the image node's own bottom-layer bootstrap
// (definition.ts) mints `createBlankTexture(w, h, 1, 1, 1, 1)` at the same
// instance-state key, so a display-only recorder seed would mean every
// unpainted document is too. A difference between the two is a recorder
// bug; a shared result is the product's real behaviour.

import React, { useCallback, useRef } from "react"
import { View } from "magerie-react"
import { test, expect, describeIf, mountTestHarness, flushAll } from "./framework"
import { NativePipelineEngine, isGPUAvailable } from "../src/pipeline"
import { usePainting } from "../src/node-graph/hooks"
import { ActionLog } from "../src/actions"
import {
    liftFromNodes,
    cutFromSources,
    releaseLiftedSources,
    makeNodeTransform,
    type NodePerSelectionMask,
    type NodeTransform,
    type GetActiveLayerTexture,
    type SetActiveLayerTexture,
    type LiftedSource,
} from "../src/lasso"
import type { ExecutableNode } from "../src/pipeline"
import type { Connection } from "../src/graph-model"
import type { GraphNode } from "../src/node-graph/types"
import type { Layer } from "../src/nodes/io/image/layers"

const W = 64
const H = 64
const NODE = "img-seed"
const LAYER = "layer-1"

/** The selected rect, in canvas pixels. Inset from every edge so "inside"
 *  and "outside" are both sampled far from the boundary. */
const SEL = { x0: 16, y0: 16, x1: 48, y1: 48 }

function makeLayer(id: string): Layer {
    return {
        id,
        name: `Layer ${id}`,
        visible: true,
        opacity: 1,
        blendMode: "normal",
        locked: false,
        alphaLock: false,
        clippingMask: false,
    }
}

function imageExecutable(): ExecutableNode {
    return {
        id: NODE,
        type: "image",
        x: 0,
        y: 0,
        label: NODE,
        inputs: [{ id: "in-image", name: "Image", type: "image" }],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
        params: {
            assetRef: "",
            canvasWidth: W,
            canvasHeight: H,
            layers: [makeLayer(LAYER)],
            activeLayerId: LAYER,
        },
    } as ExecutableNode
}

interface RGBA { r: number; g: number; b: number; a: number }

function pixelOf(textureId: string, x: number, y: number): RGBA {
    const tex = magerie.gpu!.readbackTexture(textureId)
    if (!tex) throw new Error(`readback failed for ${textureId}`)
    const idx = (y * tex.width + x) * 4
    return { r: tex.data[idx], g: tex.data[idx + 1], b: tex.data[idx + 2], a: tex.data[idx + 3] }
}

/** A mask selecting SEL and nothing else, in the per-node form the lasso
 *  tools build from a screen-space path. */
function selectionMask(): NodePerSelectionMask {
    const mask = new Uint8Array(W * H)
    for (let y = SEL.y0; y < SEL.y1; y++) {
        for (let x = SEL.x0; x < SEL.x1; x++) mask[y * W + x] = 255
    }
    return { nodeId: NODE, canvasW: W, canvasH: H, mask }
}

function selectionTransforms(): Map<string, NodeTransform> {
    const node = {
        id: NODE, type: "image", x: 0, y: 0, label: "Image",
        inputs: [], outputs: [], width: W, height: H,
    } as unknown as GraphNode
    return new Map([[NODE, makeNodeTransform(node, { w: W, h: H })]])
}

// The harness
// `usePainting` with the production wiring from GraphContentArea, so the
// native session is created the way the app creates it and
// `getActiveLayerTexture` is the same adapter NodeGraph hands the lasso
// hooks (`useLassoTransform`, `useFloatingPixelDrag`).

let engine: NativePipelineEngine | null = null

interface SeedE2E {
    /** The lasso tools' view of the canvas: the NATIVE layer's texture. */
    activeLayer: () => { textureId: string; layerId: string | null } | null
    /** The write half of the same pair - what `cutFromSources` calls to put
     *  the hole back into the layer. Clones pixels into the native layer
     *  id-stably, so the hole is read off the SAME texture id. */
    setActiveLayer: SetActiveLayerTexture
}

let seedE2E: SeedE2E | null = null

function SeedHarness() {
    const latestNodesRef = useRef<GraphNode[]>([{
        id: NODE, type: "image",
        x: 0, y: 0, width: W, height: H,
        params: {
            canvasWidth: W, canvasHeight: H,
            layers: [makeLayer(LAYER)],
            activeLayerId: LAYER,
        },
    } as unknown as GraphNode])
    const latestConnectionsRef = useRef<Connection[]>([])
    const actionLog = useRef(new ActionLog()).current

    const painting = usePainting({
        latestNodesRef,
        latestConnectionsRef,
        docContext: null,
        screenToWorld: useCallback((x: number, y: number) => ({ x, y }), []),
        handleParamChange: useCallback(() => {}, []),
        applyLayerSnapshot: useCallback(() => {}, []),
        actionLog,
        onRegisterPaintCanvas: useCallback((nodeId: string, textureId: string, stateKey?: string) => {
            engine?.setNodeInstanceState(nodeId, stateKey ?? "paintCanvasTextureId", textureId)
        }, []),
        onPaintStroke: useCallback((nodeId: string, paintVersion: number) => {
            engine?.updateNodeParams(nodeId, { paintVersion })
        }, []),
        getNodeInstanceState: useCallback(<T,>(nodeId: string, key: string): T | undefined =>
            engine?.getNodeInstanceState<T>(nodeId, key), []),
    } as unknown as Parameters<typeof usePainting>[0])

    seedE2E = {
        activeLayer: () => painting.getActiveLayerTexture(NODE),
        setActiveLayer: painting.setActiveLayerTexture,
    }

    return <View testID="seed-harness" style={{ width: 200, height: 200 }} />
}

/** Seed the way the RECORDER does (`seedCanvas` in video-recorder.test.tsx):
 *  a white blank texture written straight to the bottom layer's
 *  instance-state key, with no pipeline execute. */
function seedLikeRecorder(): string {
    const tex = magerie.gpu!.createBlankTexture(W, H, 1, 1, 1, 1)
    engine!.setNodeInstanceState(NODE, `paintCanvasTextureId:${LAYER}`, tex)
    return tex
}

/** Seed the way the APP does: let the image node's own bottom-layer
 *  bootstrap run on first execute. */
async function seedLikeProduction(): Promise<void> {
    await engine!.execute()
}

/** Mount the harness and take the lasso tools' view of the canvas. */
function mountAndReadActiveLayer(): { textureId: string; layerId: string | null } {
    seedE2E = null
    mountTestHarness(<SeedHarness />)
    flushAll()
    const api = seedE2E as SeedE2E | null
    if (!api) throw new Error("seed harness not ready")
    const active = api.activeLayer()
    if (!active) throw new Error("getActiveLayerTexture returned null - no native session or layer")
    return active
}

interface LiftResult { lifted: LiftedSource[]; holeTexture: string }

/** Run the lift the V-tool runs: lift the selection off the active layer,
 *  then cut it out of the source through the REAL setter, so the hole lands
 *  in the native layer exactly as a drag leaves it. `setActiveLayerTexture`
 *  clones pixels id-stably, so the hole is read back off the same texture. */
function liftAndCut(active: { textureId: string; layerId: string | null }): LiftResult {
    const api = seedE2E as SeedE2E
    const getLayer: GetActiveLayerTexture = (id) => (id === NODE ? active : null)
    const lifted = liftFromNodes([selectionMask()], selectionTransforms(), getLayer)
    cutFromSources(lifted, api.setActiveLayer)
    return { lifted, holeTexture: active.textureId }
}

describeIf(isGPUAvailable(), "a seeded canvas reaches the native paint layer", () => {
    const owned: string[] = []

    function cleanup() {
        for (const t of owned) magerie.gpu?.releaseTexture(t)
        owned.length = 0
        engine?.dispose()
        engine = null
        seedE2E = null
    }

    test("the RECORDER's seed lands on the native layer, not just the composite", async () => {
        engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        engine.setGraph([imageExecutable()], [])
        try {
            owned.push(seedLikeRecorder())

            const active = mountAndReadActiveLayer()
            // Liveness before any pixel claim: the adapter handed back a REAL
            // native texture for the layer we seeded. Without this, a white
            // reading could be a readback of the seed texture itself.
            const seedTex = engine.getNodeInstanceState<string>(NODE, `paintCanvasTextureId:${LAYER}`) ?? ""
            expect(active.layerId).toBe(LAYER)
            expect(active.textureId).not.toBe("")
            expect(seedTex).not.toBe("")
            expect(active.textureId).not.toBe(seedTex)

            // The claim under test: "the native layer stays transparent".
            const inside = pixelOf(active.textureId, 32, 32)
            const corner = pixelOf(active.textureId, 2, 2)
            expect(inside.a).toBe(255)
            expect(corner.a).toBe(255)
            expect(inside.r).toBeGreaterThan(200)
            expect(inside.g).toBeGreaterThan(200)
            expect(inside.b).toBeGreaterThan(200)
        } finally {
            cleanup()
        }
    })

    test("a lift off the recorder's seed carries paper, and the hole is the cut - not an empty layer", async () => {
        engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        engine.setGraph([imageExecutable()], [])
        try {
            owned.push(seedLikeRecorder())
            const active = mountAndReadActiveLayer()
            const { lifted, holeTexture } = liftAndCut(active)

            // Liveness: the selection actually lifted something. A lift that
            // silently skipped the node returns [], and every pixel claim
            // below would then be about a texture nobody touched.
            expect(lifted).toHaveLength(1)
            expect(lifted[0].sourceNodeId).toBe(NODE)

            // What moves under the cursor: opaque white paper, not nothing.
            const carried = pixelOf(lifted[0].liftedTextureId, 32, 32)
            expect(carried.a).toBe(255)
            expect(carried.r).toBeGreaterThan(200)
            // ...and only the selection moved: outside the mask the lifted
            // piece is empty, which is what makes the lift a selection.
            expect(pixelOf(lifted[0].liftedTextureId, 4, 4).a).toBe(0)

            // The hole. Transparent INSIDE the selection is the cut doing its
            // job; the test is whether the rest of the layer survived it.
            expect(pixelOf(holeTexture, 32, 32).a).toBe(0)
            const outside = pixelOf(holeTexture, 4, 4)
            expect(outside.a).toBe(255)
            expect(outside.r).toBeGreaterThan(200)

            // `holeTexture` is the NATIVE layer's own texture (the cut is
            // cloned into it id-stably), so it is the session's to release,
            // not ours. Only the lifted piece is ours.
            releaseLiftedSources(lifted)
        } finally {
            cleanup()
        }
    })

    test("the recorder's seed and the app's own bootstrap lift identically", async () => {
        // Path P: the app. No seedCanvas anywhere - the image node's
        // bottom-layer bootstrap runs on first execute, exactly as opening an
        // unpainted document does.
        engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        engine.setGraph([imageExecutable()], [])
        let production: { carried: RGBA; insideHole: RGBA; outsideHole: RGBA }
        try {
            await seedLikeProduction()
            // Liveness: the bootstrap really ran, so this is the app's path
            // and not a second recorder seed by another name.
            const bootstrapped = engine.getNodeInstanceState<string>(NODE, `paintCanvasTextureId:${LAYER}`)
            expect(typeof bootstrapped).toBe("string")

            const active = mountAndReadActiveLayer()
            const { lifted, holeTexture } = liftAndCut(active)
            expect(lifted).toHaveLength(1)
            production = {
                carried: pixelOf(lifted[0].liftedTextureId, 32, 32),
                insideHole: pixelOf(holeTexture, 32, 32),
                outsideHole: pixelOf(holeTexture, 4, 4),
            }
            // `holeTexture` is the NATIVE layer's own texture (the cut is
            // cloned into it id-stably), so it is the session's to release,
            // not ours. Only the lifted piece is ours.
            releaseLiftedSources(lifted)
        } finally {
            cleanup()
        }

        // Path R: the recorder.
        engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        engine.setGraph([imageExecutable()], [])
        try {
            owned.push(seedLikeRecorder())
            const active = mountAndReadActiveLayer()
            const { lifted, holeTexture } = liftAndCut(active)
            expect(lifted).toHaveLength(1)

            // Same pixels, or the recorder is lying about the product.
            const carried = pixelOf(lifted[0].liftedTextureId, 32, 32)
            expect(`carried a=${carried.a} r=${carried.r}`)
                .toBe(`carried a=${production.carried.a} r=${production.carried.r}`)
            expect(`hole-in a=${pixelOf(holeTexture, 32, 32).a}`)
                .toBe(`hole-in a=${production.insideHole.a}`)
            const outside = pixelOf(holeTexture, 4, 4)
            expect(`hole-out a=${outside.a} r=${outside.r}`)
                .toBe(`hole-out a=${production.outsideHole.a} r=${production.outsideHole.r}`)

            // `holeTexture` is the NATIVE layer's own texture (the cut is
            // cloned into it id-stably), so it is the session's to release,
            // not ours. Only the lifted piece is ours.
            releaseLiftedSources(lifted)
        } finally {
            cleanup()
        }
    })

    // The one ordering in which "display-only" is fair, pinned so the
    // constraint is a measurement, not folklore.
    //
    // `seedNativeLayerBootstrap` runs ONCE, when the native layer is created,
    // and reads the instance-state key then. Seed first and the pixels reach
    // the layer (the three tests above). Seed after something already brought
    // the session up (a lasso hover, a layer op, a colour drop: each calls
    // `ensureNativeSession`) and the bootstrap ran against nothing: the
    // composite shows white, since `executeWithLayers` reads the
    // instance-state texture directly, while the layer the lasso lifts from
    // is empty.
    //
    // That is the reported failure. The recorder avoids it by sequence:
    // `seedCanvas` runs in the setup block before frame 0, ahead of any
    // pointer input. A clip that re-seeds mid-take must go through the native
    // layer.
    test("seeding AFTER the session is up is display-only - which is why the seed runs before frame 0", async () => {
        engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        engine.setGraph([imageExecutable()], [])
        try {
            // Session first, with nothing to bootstrap from.
            const active = mountAndReadActiveLayer()
            expect(active.layerId).toBe(LAYER)
            expect(pixelOf(active.textureId, 32, 32).a).toBe(0)

            // Now seed, the way a mid-take re-seed would.
            owned.push(seedLikeRecorder())
            await engine.execute()

            // The COMPOSITE is white: this is the half that shows on camera.
            const out = engine.getNodeOutput(NODE, "out-image")
            if (!out || out.type !== "image" || !out.handle.isGPU) throw new Error("no published out-image")
            const shown = pixelOf(out.handle.textureId, 32, 32)
            expect(shown.a).toBe(255)
            expect(shown.r).toBeGreaterThan(200)

            // The NATIVE layer is not: this is the half a selection reaches.
            const after = seedE2E!.activeLayer()!
            expect(after.textureId).toBe(active.textureId)
            expect(pixelOf(after.textureId, 32, 32).a).toBe(0)

            // ...so the lift comes up empty, which is the reported symptom.
            const { lifted } = liftAndCut(after)
            expect(lifted).toHaveLength(1)
            expect(pixelOf(lifted[0].liftedTextureId, 32, 32).a).toBe(0)
            releaseLiftedSources(lifted)
        } finally {
            cleanup()
        }
    })
})
