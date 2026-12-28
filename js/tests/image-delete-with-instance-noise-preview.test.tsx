// Bug A + Bug B repro tests against the FULL `usePipeline` hook
// (NativePipelineEngine + the display-layer retain bookkeeping +
// PlaybackStore snapshot fan-out). Engine-only tests proved only the bottom
// of the stack; these mount the hook production uses, so a refcount slip
// anywhere in the display layer shows.
//
// Bug A: paint on Image → wire Noise → Image → disconnect.
//        Pre-fix: source's pipeline output flips to a fresh white
//        bottom-layer bootstrap, masking the painted bottom layer.
//
// Bug B: Noise → Image, alt-drag instance, delete Image + Instance.
//        Pre-fix (user report): Noise's preview goes transparent /
//        checker. At the engine level the texture stays alive; these tests
//        pin that AND walk sibling scenarios that share the same
//        texture-lifetime + postApply assumptions.

import React from "react"
import { describe, test, expect, mountTestHarness, advanceFrames } from "./framework"
import { usePipeline } from "../src/pipeline"
import type { UsePipelineResult, ExecutableNode } from "../src/pipeline"
import { nodeRegistry } from "../src/nodes"
import { getInstancePhantomConnection } from "../src/graph-model"
import type { GraphNode } from "../src/graph-model"

// Mocked-time settle past the pipeline's 32ms throttled flush (a real
// setTimeout in usePipeline). magerie.advanceTime pumps that setTimeout, so a
// frame pump replaces `await new Promise(r => setTimeout(r, N))` - which starves
// under CPU load (#412 r2 / #418 sweep) - while committing the same store state.
async function settle(ms = 60) {
    for (let i = 0, n = Math.max(1, Math.ceil(ms / 16)); i < n; i++) { advanceFrames(1); await Promise.resolve() }
}

function makeImageExec(id: string, instanceOf?: string): ExecutableNode {
    const imageDef = nodeRegistry.get("image")!
    return {
        id,
        type: "image",
        x: 0, y: 0,
        label: id,
        inputs: imageDef.ports!.inputs,
        outputs: imageDef.ports!.outputs,
        params: imageDef.getDefaultParams!() as ExecutableNode["params"],
        ...(instanceOf ? { instanceOf } : {}),
    }
}

function makeNoiseExec(id: string): ExecutableNode {
    const noiseDef = nodeRegistry.get("noise")!
    return {
        id,
        type: "noise",
        x: 0, y: 0,
        label: id,
        inputs: noiseDef.ports!.inputs,
        outputs: noiseDef.ports!.outputs,
        params: noiseDef.getDefaultParams!() as ExecutableNode["params"],
    }
}

// `magerie.readPixel` samples the screen framebuffer, not arbitrary
// textures. Use `gpu.readbackTexture` (full RGBA buffer) and index into
// it instead.
function samplePixel(textureId: string, x: number, y: number)
    : { r: number; g: number; b: number; a: number } | null {
    if (!magerie.gpu.readbackTexture) return null
    const back = magerie.gpu.readbackTexture(textureId)
    if (!back) return null
    const i = (y * back.width + x) * 4
    return { r: back.data[i], g: back.data[i + 1], b: back.data[i + 2], a: back.data[i + 3] }
}

describe("Image instance + delete + disconnect — preview lifetime", () => {
    test("sanity — createBlankTexture round-trips through readbackTexture", () => {
        // Test-env GPU calibration. If this fails the colour-comparison
        // assertions below are not measuring what they claim to measure.
        const tex = magerie.gpu.createBlankTexture(64, 64, 220 / 255, 80 / 255, 140 / 255, 1)
        const px = samplePixel(tex, 32, 32)
        expect(px).not.toBe(null)
        if (px) {
            expect(px.r).toBe(220)
            expect(px.g).toBe(80)
            expect(px.b).toBe(140)
            expect(px.a).toBe(255)
        }
        magerie.gpu.releaseTexture(tex)
    })

    test("BUG B — delete Image + Instance keeps Noise's preview alive", async () => {
        let pipe: UsePipelineResult | null = null
        function Harness() {
            pipe = usePipeline({ autoExecute: false, debounceMs: 0 })
            return null
        }
        mountTestHarness(<Harness />)
        expect(pipe).toBeTruthy()

        const noise = makeNoiseExec("noise")
        const source = makeImageExec("src")
        const instance = makeImageExec("inst", "src")
        const realConn = {
            id: "real-1",
            fromNodeId: "noise", fromPortId: "out-image",
            toNodeId: "src", toPortId: "in-image",
        }
        const phantom = getInstancePhantomConnection(
            instance as unknown as GraphNode,
            new Map([source, instance].map(n => [n.id, n as unknown as GraphNode])),
        )!

        pipe!.setGraph([noise, source, instance], [realConn, phantom])
        await pipe!.execute()
        await settle(60)

        const noiseBefore = pipe!.getNodeOutput("noise", "out-image")
        const noiseTexBefore = noiseBefore?.type === "image" ? noiseBefore.handle.textureId : null
        expect(noiseTexBefore).not.toBe(null)
        if (!noiseTexBefore) { pipe!.dispose(); return }
        expect(magerie.gpu.hasTexture(noiseTexBefore)).toBe(true)
        expect(pipe!.playbackStore.getSnapshot().nodeOutputTextures.get("noise")).toBe(noiseTexBefore)

        const pxBefore = samplePixel(noiseTexBefore, 16, 16)

        pipe!.removeNode("src")
        pipe!.removeNode("inst")
        await pipe!.execute()
        await settle(60)

        const noiseAfter = pipe!.getNodeOutput("noise", "out-image")
        const noiseTexAfter = noiseAfter?.type === "image" ? noiseAfter.handle.textureId : null
        expect(noiseTexAfter).not.toBe(null)
        if (!noiseTexAfter) { pipe!.dispose(); return }
        expect(magerie.gpu.hasTexture(noiseTexAfter)).toBe(true)
        expect(pipe!.playbackStore.getSnapshot().nodeOutputTextures.get("noise")).toBe(noiseTexAfter)

        const pxAfter = samplePixel(noiseTexAfter, 16, 16)
        expect(pxAfter).not.toBe(null)
        if (pxAfter) {
            expect(pxAfter.a).toBe(255)
            // If same id (cache survived), byte-equal to pre-delete.
            if (pxBefore && noiseTexAfter === noiseTexBefore) {
                expect(pxAfter.r).toBe(pxBefore.r)
                expect(pxAfter.g).toBe(pxBefore.g)
                expect(pxAfter.b).toBe(pxBefore.b)
            }
        }

        pipe!.dispose()
    })

    test("wire-add wipes painted layers; wire-remove leaves the upstream snapshot as the canvas", async () => {
        // Per-spec lifecycle:
        //   • addConnection(in-image) → destructively replace layers with a
        //     single fresh blank Layer 1. Original paint state is dropped
        //     deliberately: upstream owns the canvas now.
        //   • removeConnections(in-image) → reset layers AGAIN. The new
        //     fresh layer is bootstrapped from the stashed
        //     snapshotTextureId (executeWithLayers's bottom-layer
        //     bootstrap), so the canvas freezes at the last upstream
        //     frame and the user can keep painting on top of it.
        //
        // (The previous test asserted layer preservation, the wrong UX: we
        // want an explicit wipe + freeze, not implicit preservation.)
        let pipe: UsePipelineResult | null = null
        function Harness() {
            pipe = usePipeline({ autoExecute: false, debounceMs: 0 })
            return null
        }
        mountTestHarness(<Harness />)
        expect(pipe).toBeTruthy()

        const noise = makeNoiseExec("noise")
        const source = makeImageExec("src")
        pipe!.setGraph([noise, source], [])

        const layersBefore = (source.params as { layers?: Array<{ id: string }> }).layers!
        const bottomIdBefore = layersBefore[0].id
        const PAINT_R = 220, PAINT_G = 80, PAINT_B = 140
        const paintedTex = magerie.gpu.createBlankTexture(
            64, 64, PAINT_R / 255, PAINT_G / 255, PAINT_B / 255, 1,
        )
        pipe!.setNodeInstanceState("src", `paintCanvasTextureId:${bottomIdBefore}`, paintedTex)

        await pipe!.execute()

        // The pipeline-managed graph (what the action handler mutates) lives
        // inside the test app's NodeGraph layer in production, but here we
        // verify the executor-visible state directly. Since this test
        // bypasses postApply (it pokes `addConnection` straight into the
        // engine), simulate the destructive-reset semantic by re-pushing
        // the source node with fresh layers, matching what the action
        // handler would do in the real app.
        const { layers: freshLayersOnWire, activeLayerId: freshActiveOnWire } = (() => {
            // Inline copy of initializeLayers so the test stays
            // self-contained and doesn't pull from src/nodes (tests already
            // import enough surface area).
            const id = `layer-${Date.now()}-on-wire`
            return {
                layers: [{
                    id, name: "Layer 1",
                    visible: true, opacity: 1, blendMode: "normal" as const,
                    locked: false, alphaLock: false, clippingMask: false,
                }],
                activeLayerId: id,
            }
        })()
        pipe!.updateNodeParams("src", {
            layers: freshLayersOnWire,
            activeLayerId: freshActiveOnWire,
        } as Record<string, unknown>)
        pipe!.addConnection({
            id: "real-1",
            fromNodeId: "noise", fromPortId: "out-image",
            toNodeId: "src", toPortId: "in-image",
        })
        await pipe!.execute()

        // Paint state on the OLD bottom layer is orphaned (kept in instance
        // state but no longer referenced by `params.layers`). The wired
        // executor goes through executeWithUpstream and returns the noise
        // pass-through.
        const wiredOut = pipe!.getNodeOutput("src", "out-image")
        const wiredTex = wiredOut?.type === "image" ? wiredOut.handle.textureId : null
        expect(wiredTex).not.toBe(null)
        const noiseOut = pipe!.getNodeOutput("noise", "out-image")
        const noiseTex = noiseOut?.type === "image" ? noiseOut.handle.textureId : null
        expect(wiredTex).toBe(noiseTex)

        // Disconnect: simulate the second postApply reset for the new
        // bottom layer that will be snapshot-bootstrapped by executeWithLayers.
        const { layers: freshLayersOnUnwire, activeLayerId: freshActiveOnUnwire } = (() => {
            const id = `layer-${Date.now()}-on-unwire`
            return {
                layers: [{
                    id, name: "Layer 1",
                    visible: true, opacity: 1, blendMode: "normal" as const,
                    locked: false, alphaLock: false, clippingMask: false,
                }],
                activeLayerId: id,
            }
        })()
        pipe!.updateNodeParams("src", {
            layers: freshLayersOnUnwire,
            activeLayerId: freshActiveOnUnwire,
        } as Record<string, unknown>)
        pipe!.removeConnection("real-1")
        await pipe!.execute()

        const srcOut = pipe!.getNodeOutput("src", "out-image")
        const srcTex = srcOut?.type === "image" ? srcOut.handle.textureId : null
        expect(srcTex).not.toBe(null)
        if (!srcTex) { magerie.gpu.releaseTexture(paintedTex); pipe!.dispose(); return }

        // The composite must reflect the SNAPSHOT (noise), NOT the painted
        // pink (wiped on wire-add) and NOT a fresh white bootstrap.
        const px = samplePixel(srcTex, 32, 32)
        expect(px).not.toBe(null)
        if (px) {
            expect(px.a).toBe(255)
            // Not the painted pink.
            const isPaintedPink = px.r === PAINT_R && px.g === PAINT_G && px.b === PAINT_B
            expect(isPaintedPink).toBe(false)
            // Not a flat white.
            const isFlatWhite = px.r === 255 && px.g === 255 && px.b === 255
            expect(isFlatWhite).toBe(false)
        }

        magerie.gpu.releaseTexture(paintedTex)
        pipe!.dispose()
    })

    test("unpainted image: wire Noise then disconnect leaves source composite non-transparent", async () => {
        // The README documents snapshot-on-disconnect for legacy single-layer
        // images. The fix extends this to the layered path: when the user
        // never painted, disconnect should still surface the noise content
        // (via the snapshot-bootstrap fallback in executeWithLayers), not a
        // freshly-created white bootstrap.
        let pipe: UsePipelineResult | null = null
        function Harness() {
            pipe = usePipeline({ autoExecute: false, debounceMs: 0 })
            return null
        }
        mountTestHarness(<Harness />)
        expect(pipe).toBeTruthy()

        const noise = makeNoiseExec("noise")
        const source = makeImageExec("src")
        const realConn = {
            id: "real-1",
            fromNodeId: "noise", fromPortId: "out-image",
            toNodeId: "src", toPortId: "in-image",
        }
        pipe!.setGraph([noise, source], [realConn])
        await pipe!.execute()

        const wired = pipe!.getNodeOutput("src", "out-image")
        const wiredTex = wired?.type === "image" ? wired.handle.textureId : null
        expect(wiredTex).not.toBe(null)
        if (!wiredTex) { pipe!.dispose(); return }

        const wiredCenter = samplePixel(wiredTex, 16, 16)

        pipe!.removeConnection("real-1")
        await pipe!.execute()

        const after = pipe!.getNodeOutput("src", "out-image")
        const afterTex = after?.type === "image" ? after.handle.textureId : null
        expect(afterTex).not.toBe(null)
        if (!afterTex) { pipe!.dispose(); return }
        expect(magerie.gpu.hasTexture(afterTex)).toBe(true)

        const afterCenter = samplePixel(afterTex, 16, 16)
        expect(afterCenter).not.toBe(null)
        if (afterCenter) {
            // Must not be fully transparent (the "checker pattern" the user
            // sees corresponds to alpha 0).
            expect(afterCenter.a).toBe(255)
            // And must mirror the noise we last saw.
            if (wiredCenter) {
                expect(afterCenter.r).toBe(wiredCenter.r)
                expect(afterCenter.g).toBe(wiredCenter.g)
                expect(afterCenter.b).toBe(wiredCenter.b)
            }
        }

        pipe!.dispose()
    })

    test("BUG C: paint stroke on disconnected source propagates to the phantom-fed instance", async () => {
        // After Noise → Image → Instance is set up and the wire is removed,
        // painting on Image should still update Instance (the instance
        // mirrors the source's pipeline output through the phantom
        // connection). Before the dirty-downstream propagation fix this
        // failed: source re-executed on paintVersion bump, produced a new
        // composite, but the instance's cache was just evicted (not marked
        // dirty) so the native scheduler skipped re-running it.
        let pipe: UsePipelineResult | null = null
        function Harness() {
            pipe = usePipeline({ autoExecute: false, debounceMs: 0 })
            return null
        }
        mountTestHarness(<Harness />)
        expect(pipe).toBeTruthy()

        const noise = makeNoiseExec("noise")
        const source = makeImageExec("src")
        const instance = makeImageExec("inst", "src")
        const realConn = {
            id: "real-1",
            fromNodeId: "noise", fromPortId: "out-image",
            toNodeId: "src", toPortId: "in-image",
        }
        const phantom = getInstancePhantomConnection(
            instance as unknown as GraphNode,
            new Map([source, instance].map(n => [n.id, n as unknown as GraphNode])),
        )!

        pipe!.setGraph([noise, source, instance], [realConn, phantom])
        await pipe!.execute()

        // Disconnect Noise → Image. In production the action handler resets
        // the source's layers (postApply) so a fresh blank layer is ready
        // for the snapshot to bootstrap into. Simulate by pushing fresh
        // params here.
        const freshAfterDisconnect = (() => {
            const id = `layer-bug-c-${Date.now()}`
            return {
                layers: [{
                    id, name: "Layer 1",
                    visible: true, opacity: 1, blendMode: "normal" as const,
                    locked: false, alphaLock: false, clippingMask: false,
                }],
                activeLayerId: id,
            }
        })()
        pipe!.updateNodeParams("src", freshAfterDisconnect as Record<string, unknown>)
        pipe!.removeConnection("real-1")
        await pipe!.execute()

        // Simulate the brush stroke: place a red texture at the new bottom
        // layer's paintCanvasTextureId, then bump paintVersion the way
        // handlePaintStroke does (separately for source AND instance).
        const bottomId = freshAfterDisconnect.layers[0].id
        const STROKE_R = 240, STROKE_G = 20, STROKE_B = 20
        const strokeTex = magerie.gpu.createBlankTexture(
            64, 64, STROKE_R / 255, STROKE_G / 255, STROKE_B / 255, 1,
        )
        pipe!.setNodeInstanceState("src", `paintCanvasTextureId:${bottomId}`, strokeTex)
        pipe!.updateNodeParams("src", { paintVersion: 1 } as Record<string, unknown>)
        pipe!.updateNodeParams("inst", { paintVersion: 1 } as Record<string, unknown>)
        await pipe!.execute()

        // Source composite must reflect the stroke.
        const srcOut = pipe!.getNodeOutput("src", "out-image")
        const srcTex = srcOut?.type === "image" ? srcOut.handle.textureId : null
        expect(srcTex).not.toBe(null)
        if (srcTex) {
            const px = samplePixel(srcTex, 32, 32)
            if (px) {
                expect(px.a).toBe(255)
                expect(px.r).toBe(STROKE_R)
                expect(px.g).toBe(STROKE_G)
                expect(px.b).toBe(STROKE_B)
            }
        }

        // Instance's pipeline output must mirror the source's NEW composite.
        const instOut = pipe!.getNodeOutput("inst", "out-image")
        const instTex = instOut?.type === "image" ? instOut.handle.textureId : null
        expect(instTex).not.toBe(null)
        if (instTex && srcTex) {
            // Same id (phantom passes through) OR pixel-equal sample.
            const px = samplePixel(instTex, 32, 32)
            if (px) {
                expect(px.r).toBe(STROKE_R)
                expect(px.g).toBe(STROKE_G)
                expect(px.b).toBe(STROKE_B)
            }
        }

        magerie.gpu.releaseTexture(strokeTex)
        pipe!.dispose()
    })

    test("BUG D EXACT USER SEQUENCE: wire → instance → disconnect → paint → delete-instance → new-instance → paint → re-wire", async () => {
        // User's reported sequence verbatim:
        //   1. Wire Noise → Image
        //   2. Alt-drag Image → Instance1
        //   3. Delete the wire
        //   4. Paint stroke #1 on Image
        //   5. Delete Instance1
        //   6. Alt-drag → Instance2 (fresh id)
        //   7. Paint stroke #2 on Image
        //   8. Wire Noise → Image again
        // After step 8: Noise's preview goes transparent, Image goes grey
        // ("No Image"-style empty render), Instance2 reports "No Image".
        let pipe: UsePipelineResult | null = null
        function Harness() {
            pipe = usePipeline({ autoExecute: false, debounceMs: 0 })
            return null
        }
        mountTestHarness(<Harness />)
        expect(pipe).toBeTruthy()

        const freshLayers = (tag: string) => {
            const id = `layer-${tag}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
            return {
                layers: [{ id, name: "Layer 1", visible: true, opacity: 1, blendMode: "normal" as const, locked: false, alphaLock: false, clippingMask: false }],
                activeLayerId: id,
            }
        }

        const noise = makeNoiseExec("noise")
        const source = makeImageExec("src")
        const inst1 = makeImageExec("inst1", "src")

        // (1) Wire Noise → Image. postApply destructive reset.
        const resetWire1 = freshLayers("wire1")
        source.params = { ...(source.params as object), ...resetWire1 } as ExecutableNode["params"]
        const phantom1 = getInstancePhantomConnection(
            inst1 as unknown as GraphNode,
            new Map([source, inst1].map(n => [n.id, n as unknown as GraphNode])),
        )!
        pipe!.setGraph([noise, source, inst1], [
            { id: "real-1", fromNodeId: "noise", fromPortId: "out-image", toNodeId: "src", toPortId: "in-image" },
            phantom1,
        ])
        await pipe!.execute()

        // (3) Disconnect. postApply reset.
        const resetDis1 = freshLayers("dis1")
        pipe!.removeConnection("real-1")
        pipe!.updateNodeParams("src", resetDis1 as Record<string, unknown>)
        await pipe!.execute()

        // (4) Paint #1.
        const bottomDis1 = resetDis1.layers[0].id
        const stroke1 = magerie.gpu.createBlankTexture(64, 64, 0.9, 0.2, 0.2, 1)
        pipe!.setNodeInstanceState("src", `paintCanvasTextureId:${bottomDis1}`, stroke1)
        pipe!.updateNodeParams("src", { paintVersion: 1 } as Record<string, unknown>)
        pipe!.updateNodeParams("inst1", { paintVersion: 1 } as Record<string, unknown>)
        await pipe!.execute()

        // (5) Delete Instance1.
        pipe!.removeNode("inst1")
        await pipe!.execute()

        // (6) Create Instance2 with a fresh id + phantom.
        const inst2 = makeImageExec("inst2", "src")
        const phantom2 = getInstancePhantomConnection(
            inst2 as unknown as GraphNode,
            new Map([source, inst2].map(n => [n.id, n as unknown as GraphNode])),
        )!
        pipe!.addNode(inst2)
        pipe!.addConnection(phantom2)
        await pipe!.execute()

        // (7) Paint #2.
        const stroke2 = magerie.gpu.createBlankTexture(64, 64, 0.2, 0.9, 0.4, 1)
        pipe!.setNodeInstanceState("src", `paintCanvasTextureId:${bottomDis1}`, stroke2)
        pipe!.updateNodeParams("src", { paintVersion: 2 } as Record<string, unknown>)
        pipe!.updateNodeParams("inst2", { paintVersion: 2 } as Record<string, unknown>)
        await pipe!.execute()

        // (8) Re-wire Noise → Image. postApply reset.
        const resetWire2 = freshLayers("wire2")
        pipe!.addConnection({
            id: "real-2",
            fromNodeId: "noise", fromPortId: "out-image",
            toNodeId: "src", toPortId: "in-image",
        })
        pipe!.updateNodeParams("src", resetWire2 as Record<string, unknown>)
        await pipe!.execute()
        await settle(60)

        // All three nodes must have live outputs after the full sequence.
        const noiseOut = pipe!.getNodeOutput("noise", "out-image")
        const srcOut = pipe!.getNodeOutput("src", "out-image")
        const inst2Out = pipe!.getNodeOutput("inst2", "out-image")
        expect(noiseOut?.type).toBe("image")
        expect(srcOut?.type).toBe("image")
        expect(inst2Out?.type).toBe("image")

        const noiseTex = noiseOut?.type === "image" ? noiseOut.handle.textureId : null
        const srcTex = srcOut?.type === "image" ? srcOut.handle.textureId : null
        const inst2Tex = inst2Out?.type === "image" ? inst2Out.handle.textureId : null
        expect(noiseTex && magerie.gpu.hasTexture(noiseTex)).toBe(true)
        expect(srcTex && magerie.gpu.hasTexture(srcTex)).toBe(true)
        expect(inst2Tex && magerie.gpu.hasTexture(inst2Tex)).toBe(true)

        // Store snapshot fans out the same ids — this is what NodePreview /
        // ImageNode actually read.
        const snap = pipe!.playbackStore.getSnapshot()
        expect(snap.nodeOutputTextures.get("noise")).toBe(noiseTex)
        expect(snap.nodeOutputTextures.get("src")).toBe(srcTex)
        expect(snap.nodeOutputTextures.get("inst2")).toBe(inst2Tex)

        // Noise preview must NOT be transparent. Sample multiple points so a
        // single-pixel coincidence can't false-pass.
        if (noiseTex) {
            for (const [x, y] of [[8, 8], [16, 16], [32, 32], [48, 48]] as const) {
                const px = samplePixel(noiseTex, x, y)
                expect(px?.a).toBe(255)
            }
        }

        magerie.gpu.releaseTexture(stroke1)
        magerie.gpu.releaseTexture(stroke2)
        pipe!.dispose()
    })

    test("BUG D: paint → disconnect → paint → re-wire — Noise, Image, and Instance all still render correctly", async () => {
        // User-reported sequence: wire Noise → Image, alt-drag Instance,
        // disconnect, paint on Image (stroke now propagates after BUG C
        // fix), delete & recreate Instance, paint again, RE-WIRE Noise.
        // Pre-fix observed symptoms: Noise's preview goes transparent,
        // Image goes grey, Instance reports "No Image".
        //
        // This test runs through the same sequence (minus the inst delete /
        // recreate detour, which is purely an Instance lifecycle thing and
        // shouldn't matter for the texture-lifetime question) and verifies
        // every node has a live, correctly-resolved output.
        let pipe: UsePipelineResult | null = null
        function Harness() {
            pipe = usePipeline({ autoExecute: false, debounceMs: 0 })
            return null
        }
        mountTestHarness(<Harness />)
        expect(pipe).toBeTruthy()

        const noise = makeNoiseExec("noise")
        const source = makeImageExec("src")
        const instance = makeImageExec("inst", "src")
        const phantom = getInstancePhantomConnection(
            instance as unknown as GraphNode,
            new Map([source, instance].map(n => [n.id, n as unknown as GraphNode])),
        )!

        // Setup: Noise → src wired, phantom src → inst.
        pipe!.setGraph([noise, source, instance], [
            { id: "real-1", fromNodeId: "noise", fromPortId: "out-image", toNodeId: "src", toPortId: "in-image" },
            phantom,
        ])
        await pipe!.execute()

        // Disconnect — postApply reset.
        const resetA = (() => {
            const id = `layer-bug-d-a-${Date.now()}`
            return {
                layers: [{ id, name: "Layer 1", visible: true, opacity: 1, blendMode: "normal" as const, locked: false, alphaLock: false, clippingMask: false }],
                activeLayerId: id,
            }
        })()
        pipe!.updateNodeParams("src", resetA as Record<string, unknown>)
        pipe!.removeConnection("real-1")
        await pipe!.execute()

        // Paint.
        const bottomA = resetA.layers[0].id
        const paintTex = magerie.gpu.createBlankTexture(64, 64, 0.3, 0.7, 0.9, 1)
        pipe!.setNodeInstanceState("src", `paintCanvasTextureId:${bottomA}`, paintTex)
        pipe!.updateNodeParams("src", { paintVersion: 1 } as Record<string, unknown>)
        pipe!.updateNodeParams("inst", { paintVersion: 1 } as Record<string, unknown>)
        await pipe!.execute()

        // Re-wire Noise. postApply destructive reset fires again. Match
        // production's action-handler order: addConnection BEFORE
        // syncImageLayerReset (the updateNodeParams call), then execute.
        const resetB = (() => {
            const id = `layer-bug-d-b-${Date.now()}`
            return {
                layers: [{ id, name: "Layer 1", visible: true, opacity: 1, blendMode: "normal" as const, locked: false, alphaLock: false, clippingMask: false }],
                activeLayerId: id,
            }
        })()
        pipe!.addConnection({
            id: "real-2",
            fromNodeId: "noise", fromPortId: "out-image",
            toNodeId: "src", toPortId: "in-image",
        })
        pipe!.updateNodeParams("src", resetB as Record<string, unknown>)
        await pipe!.execute()
        await settle(60)

        // ALL THREE nodes must have live outputs after the re-wire.
        const noiseOut = pipe!.getNodeOutput("noise", "out-image")
        const srcOut = pipe!.getNodeOutput("src", "out-image")
        const instOut = pipe!.getNodeOutput("inst", "out-image")

        expect(noiseOut?.type).toBe("image")
        expect(srcOut?.type).toBe("image")
        expect(instOut?.type).toBe("image")

        const noiseTex = noiseOut?.type === "image" ? noiseOut.handle.textureId : null
        const srcTex = srcOut?.type === "image" ? srcOut.handle.textureId : null
        const instTex = instOut?.type === "image" ? instOut.handle.textureId : null

        expect(noiseTex).not.toBe(null)
        expect(srcTex).not.toBe(null)
        expect(instTex).not.toBe(null)
        if (!noiseTex || !srcTex || !instTex) { magerie.gpu.releaseTexture(paintTex); pipe!.dispose(); return }

        // Live on the GPU.
        expect(magerie.gpu.hasTexture(noiseTex)).toBe(true)
        expect(magerie.gpu.hasTexture(srcTex)).toBe(true)
        expect(magerie.gpu.hasTexture(instTex)).toBe(true)

        // Source + instance are the noise pass-through. NodePreview reads
        // store snapshots; assert those line up too.
        const snap = pipe!.playbackStore.getSnapshot()
        expect(snap.nodeOutputTextures.get("noise")).toBe(noiseTex)
        expect(snap.nodeOutputTextures.get("src")).toBe(srcTex)
        expect(snap.nodeOutputTextures.get("inst")).toBe(instTex)

        // Sample a centre pixel on noise. The user's symptom was a flat-
        // alpha-0 (transparent) read — this asserts opaque content.
        const noisePx = samplePixel(noiseTex, 16, 16)
        expect(noisePx).not.toBe(null)
        if (noisePx) expect(noisePx.a).toBe(255)

        magerie.gpu.releaseTexture(paintTex)
        pipe!.dispose()
    })

    test("full user sequence: paint → wire → disconnect → delete (Image+Instance). Noise survives.", async () => {
        let pipe: UsePipelineResult | null = null
        function Harness() {
            pipe = usePipeline({ autoExecute: false, debounceMs: 0 })
            return null
        }
        mountTestHarness(<Harness />)
        expect(pipe).toBeTruthy()

        const noise = makeNoiseExec("noise")
        const source = makeImageExec("src")
        const instance = makeImageExec("inst", "src")
        const phantom = getInstancePhantomConnection(
            instance as unknown as GraphNode,
            new Map([source, instance].map(n => [n.id, n as unknown as GraphNode])),
        )!

        pipe!.setGraph([noise, source, instance], [phantom])
        const layers = (source.params as { layers?: Array<{ id: string }> }).layers!
        const bottomId = layers[0].id
        const paintedTex = magerie.gpu.createBlankTexture(64, 64, 0.5, 0.5, 0.5, 1)
        pipe!.setNodeInstanceState("src", `paintCanvasTextureId:${bottomId}`, paintedTex)

        pipe!.addConnection({
            id: "real-1",
            fromNodeId: "noise", fromPortId: "out-image",
            toNodeId: "src", toPortId: "in-image",
        })
        await pipe!.execute()
        pipe!.removeConnection("real-1")
        await pipe!.execute()

        pipe!.removeNode("src")
        pipe!.removeNode("inst")
        await pipe!.execute()
        await settle(60)

        const noiseOut = pipe!.getNodeOutput("noise", "out-image")
        const noiseTex = noiseOut?.type === "image" ? noiseOut.handle.textureId : null
        expect(noiseTex).not.toBe(null)
        if (!noiseTex) { magerie.gpu.releaseTexture(paintedTex); pipe!.dispose(); return }
        expect(magerie.gpu.hasTexture(noiseTex)).toBe(true)
        expect(pipe!.playbackStore.getSnapshot().nodeOutputTextures.get("noise")).toBe(noiseTex)

        const px = samplePixel(noiseTex, 16, 16)
        expect(px).not.toBe(null)
        if (px) expect(px.a).toBe(255)

        magerie.gpu.releaseTexture(paintedTex)
        pipe!.dispose()
    })
})
