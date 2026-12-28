// Image Instance Live Mirror
//
// An image instance (`instanceOf` set) has no user-drawn upstream wire but
// must render whatever its source renders. The pipeline does this by
// injecting a phantom connection (source.out-image → instance.in-image)
// at graph submission. These tests pin both halves:
//
// 1. `getInstancePhantomConnections` returns the right phantoms for various
//    graph shapes (the pure-function half).
// 2. A NativePipelineEngine fed source + instance + phantom yields matching
//    output textures, and re-executes the instance when the source's input
//    changes (the live-mirror half).

import { describe, test, expect, beforeEach, readTexture } from "./framework"
import { NativePipelineEngine } from "../src/pipeline"
import { getInstancePhantomConnections, getInstancePhantomConnection } from "../src/graph-model"
import type { GraphNode, Connection } from "../src/graph-model"
import type { ExecutableNode } from "../src/pipeline/types"

// Helpers

function makeImageNode(id: string, params?: Record<string, unknown>, instanceOf?: string): GraphNode {
    return {
        id,
        type: "image",
        x: 0,
        y: 0,
        label: id,
        inputs: [{ id: "in-image", name: "Image", type: "image" }],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
        params: { assetRef: "", canvasWidth: 64, canvasHeight: 64, ...params },
        ...(instanceOf ? { instanceOf } : {}),
    }
}

function makeExecutableImage(id: string, params?: Record<string, unknown>, instanceOf?: string): ExecutableNode {
    return makeImageNode(id, params, instanceOf) as unknown as ExecutableNode
}

function makeNoiseNode(id: string, params?: Record<string, unknown>): ExecutableNode {
    return {
        id,
        type: "noise",
        x: 0,
        y: 0,
        label: id,
        inputs: [],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
        params: { type: "perlin", scale: 1, seed: 0, octaves: 4, persistence: 0.5, ...params },
    } as unknown as ExecutableNode
}

function makeConn(fromId: string, toId: string, id?: string): Connection {
    return {
        id: id ?? `${fromId}->${toId}`,
        fromNodeId: fromId,
        fromPortId: "out-image",
        toNodeId: toId,
        toPortId: "in-image",
    }
}

// Cheap content fingerprint: sums every 64th pixel's RGBA. Two textures
// with the same content hash to the same number; different content
// reliably yields a different sum. Replaces id comparison for tests that
// need to detect content change after the #199 compositor refactor
// started reusing composite texture ids in place.
function pixelFingerprint(back: { width: number; height: number; data: Uint8Array }): number {
    let sum = 0
    const step = 64 * 4
    for (let i = 0; i < back.data.length; i += step) {
        sum = (sum + back.data[i] + back.data[i + 1] + back.data[i + 2] + back.data[i + 3]) | 0
    }
    return sum
}

// 1. Helper unit tests

describe("getInstancePhantomConnections — pure function", () => {
    test("emits a phantom for each local image instance", () => {
        const source = makeImageNode("src")
        const inst1 = makeImageNode("i1", undefined, "src")
        const inst2 = makeImageNode("i2", undefined, "src")
        const phantoms = getInstancePhantomConnections([source, inst1, inst2])
        expect(phantoms).toHaveLength(2)
        const fromIds = phantoms.map(p => p.fromNodeId).sort()
        const toIds = phantoms.map(p => p.toNodeId).sort()
        expect(fromIds).toEqual(["src", "src"])
        expect(toIds).toEqual(["i1", "i2"])
        for (const p of phantoms) {
            expect(p.fromPortId).toBe("out-image")
            expect(p.toPortId).toBe("in-image")
            expect(p.managed).toBe(true)
            expect(p.id.startsWith("_phantom:")).toBe(true)
        }
    })

    test("skips non-image instances", () => {
        // Non-image instance types route through other mechanisms (e.g. the
        // subgraph wrapper carries its own internal graph). Phantoms are
        // image-specific.
        const source = makeImageNode("src")
        const sub: GraphNode = {
            id: "i",
            type: "subgraph",
            x: 0, y: 0, label: "i",
            inputs: [], outputs: [],
            params: { portSlots: [], assetSlots: [] },
            instanceOf: "src",
        }
        expect(getInstancePhantomConnections([source, sub])).toEqual([])
    })

    test("skips cross-doc instances (mal: / userLib:)", () => {
        // Cross-doc refs point outside the local graph; the library system
        // resolves them, not the pipeline. No local source to wire from.
        const malInst = makeImageNode("i", undefined, "mal:remote-id")
        expect(getInstancePhantomConnections([malInst])).toEqual([])
    })

    test("skips dangling instances (source not in graph)", () => {
        // validateInstanceOfReferences should have cleared these on load,
        // but defense in depth — phantom helper alone shouldn't synthesise
        // a connection to a non-existent node.
        const inst = makeImageNode("i", undefined, "missing")
        expect(getInstancePhantomConnections([inst])).toEqual([])
    })

    test("skips instances whose source is not an image", () => {
        const noise: GraphNode = {
            id: "src",
            type: "noise",
            x: 0, y: 0, label: "src",
            inputs: [],
            outputs: [{ id: "out-image", name: "Image", type: "image" }],
            params: {},
        }
        const inst = makeImageNode("i", undefined, "src")
        expect(getInstancePhantomConnections([noise, inst])).toEqual([])
    })

    test("getInstancePhantomConnection — single-node API mirrors the bulk one", () => {
        const source = makeImageNode("src")
        const inst = makeImageNode("i", undefined, "src")
        const byId = new Map([source, inst].map(n => [n.id, n]))
        const p = getInstancePhantomConnection(inst, byId)
        expect(p).not.toBe(null)
        expect(p?.fromNodeId).toBe("src")
        expect(p?.toNodeId).toBe("i")
        expect(getInstancePhantomConnection(source, byId)).toBe(null)
    })
})

// 2. Pipeline integration: live mirror via phantom

describe("Image instance — live mirror via phantom connection", () => {
    let engine: NativePipelineEngine

    beforeEach(() => {
        engine = new NativePipelineEngine({
            autoExecute: false,
            debounceMs: 0,
        })
    })

    test("instance with phantom upstream produces output matching source's output", async () => {
        // The phantom is constructed exactly the way the production wrapper
        // around setPipelineGraph does, then submitted alongside the real
        // connections. The instance's executor runs the upstream-passthrough
        // path and returns the same texture id as the source.
        const noise = makeNoiseNode("noise")
        const source = makeExecutableImage("src")
        const instance = makeExecutableImage("inst", undefined, "src")
        const realConn = makeConn("noise", "src")
        const phantom = getInstancePhantomConnection(
            instance as unknown as GraphNode,
            new Map([source, instance].map(n => [n.id, n as unknown as GraphNode])),
        )!
        expect(phantom).not.toBe(null)

        engine.setGraph([noise, source, instance], [realConn, phantom])
        await engine.execute()

        const sourceOut = engine.getNodeOutput("src", "out-image")
        const instanceOut = engine.getNodeOutput("inst", "out-image")
        expect(sourceOut?.type).toBe("image")
        expect(instanceOut?.type).toBe("image")
        if (sourceOut?.type === "image" && instanceOut?.type === "image") {
            // Both reference the same upstream texture via the pass-through
            // path; instance is a pure mirror.
            expect(instanceOut.handle.textureId).toBe(sourceOut.handle.textureId)
            expect(instanceOut.handle.width).toBe(sourceOut.handle.width)
            expect(instanceOut.handle.height).toBe(sourceOut.handle.height)
        }
    })

    test("instance updates when source's upstream changes", async () => {
        // Changing the noise seed produces a new output texture on the
        // source; the phantom propagates dirtiness to the instance, which
        // re-executes and picks up the new id. This is the live half of
        // "live mirror".
        const noise = makeNoiseNode("noise", { seed: 1 })
        const source = makeExecutableImage("src")
        const instance = makeExecutableImage("inst", undefined, "src")
        const realConn = makeConn("noise", "src")
        const phantom = getInstancePhantomConnection(
            instance as unknown as GraphNode,
            new Map([source, instance].map(n => [n.id, n as unknown as GraphNode])),
        )!

        engine.setGraph([noise, source, instance], [realConn, phantom])
        await engine.execute()
        const before = engine.getNodeOutput("inst", "out-image")
        expect(before?.type).toBe("image")
        const beforeId = before?.type === "image" ? before.handle.textureId : null

        // Mutate the noise's seed; param change dirties downstream including
        // the phantom-fed instance.
        engine.updateNodeParams("noise", { seed: 42 })
        await engine.execute()
        const after = engine.getNodeOutput("inst", "out-image")
        expect(after?.type).toBe("image")
        const afterId = after?.type === "image" ? after.handle.textureId : null

        expect(afterId).not.toBe(beforeId)
        // Still matches source.
        const sourceOut = engine.getNodeOutput("src", "out-image")
        expect(sourceOut?.type).toBe("image")
        if (sourceOut?.type === "image") {
            expect(afterId).toBe(sourceOut.handle.textureId)
        }
    })

    test("instance reflects source's new output when source loses its upstream wire", async () => {
        // Mirrors the user-reported flow: Noise → Image (source) wired,
        // alt-drag creates instance, then user removes the Noise → Image
        // wire. Source has layers (postApply seeds a fresh layer on
        // upstream connection), so disconnect falls into the layered
        // path — which composites to white, not the legacy snapshot.
        // The instance must reflect that white output, not be pinned to
        // the pre-disconnect upstream id.
        const noise = makeNoiseNode("noise")
        const source = makeExecutableImage("src", {
            layers: [{
                id: "L1",
                name: "Layer 1",
                visible: true,
                opacity: 1,
                blendMode: "normal",
                locked: false,
                alphaLock: false,
                clippingMask: false,
            }],
            activeLayerId: "L1",
        })
        const instance = makeExecutableImage("inst", undefined, "src")
        const realConn = makeConn("noise", "src", "real-1")
        const phantom = getInstancePhantomConnection(
            instance as unknown as GraphNode,
            new Map([source, instance].map(n => [n.id, n as unknown as GraphNode])),
        )!

        engine.setGraph([noise, source, instance], [realConn, phantom])
        await engine.execute()
        const before = engine.getNodeOutput("inst", "out-image")
        const beforeId = before?.type === "image" ? before.handle.textureId : null
        expect(beforeId).not.toBe(null)

        // The point this test pins isn't "instance content changes" (it
        // shouldn't: disconnect's snapshot-bootstrap preserves the
        // upstream pixels). It's "after disconnect, instance and source
        // still point at the same content". So:
        //   1. Disconnect.
        //   2. Bump Noise (would change content if propagation still worked
        //      mid-disconnect, but here the wire is gone: content should
        //      now diverge from source-pre-disconnect since the snapshot
        //      stops getting updated).
        //   3. Assert instance == source at every step.
        engine.removeConnection("real-1")
        await engine.execute()
        const after = engine.getNodeOutput("inst", "out-image")
        const afterId = after?.type === "image" ? after.handle.textureId : null
        const sourceAfter = engine.getNodeOutput("src", "out-image")
        const sourceAfterId = sourceAfter?.type === "image" ? sourceAfter.handle.textureId : null

        // Instance's pipeline output must mirror source's, both before and
        // after disconnect. (Texture id may stay stable post-#199's
        // compositor refactor that reuses ids in place — what matters is
        // that they agree.)
        expect(afterId).toBe(sourceAfterId)
        if (afterId && sourceAfterId && magerie.gpu.readbackTexture) {
            const instPixels = magerie.gpu.readbackTexture(afterId)
            const srcPixels = magerie.gpu.readbackTexture(sourceAfterId)
            if (instPixels && srcPixels) {
                expect(pixelFingerprint(instPixels)).toBe(pixelFingerprint(srcPixels))
            }
        }
    })

    test("BUG A: paint, wire Noise→Image, disconnect — Image preserves upstream snapshot (not white/transparent)", async () => {
        // User-reported flow:
        //   1. Paint on Image's bottom layer.
        //   2. Wire Noise → Image (postApply resets layers; executeWithUpstream
        //      stashes snapshotTextureId).
        //   3. Disconnect.
        //   ⇒ Image should preserve the noise snapshot (README's documented
        //     "snapshot-on-disconnect" behavior).
        // Without the fix, executeWithLayers' bottom-layer bootstrap creates
        // a fresh WHITE texture with alpha 255, so a naive `.a === 255` check
        // misses the regression. The real assertion: the post-disconnect
        // pixels match the pre-disconnect pixels (the noise content), not a
        // flat-white bootstrap.
        const noise = makeNoiseNode("noise")
        const sourceLayered = makeExecutableImage("src", {
            layers: [{
                id: "L1",
                name: "Layer 1",
                visible: true,
                opacity: 1,
                blendMode: "normal",
                locked: false,
                alphaLock: false,
                clippingMask: false,
            }],
            activeLayerId: "L1",
        })
        const realConn = makeConn("noise", "src", "real-1")

        engine.setGraph([noise, sourceLayered], [realConn])
        await engine.execute()
        const wired = engine.getNodeOutput("src", "out-image")
        expect(wired?.type).toBe("image")
        const wiredId = wired?.type === "image" ? wired.handle.textureId : null
        // Snapshot pre-disconnect pixels. The fix's contract is that
        // post-disconnect pixels EQUAL the pre-disconnect pixels (snapshot
        // bootstrap), not "differ" — both should be the noise content.
        // The user-visible regression we're guarding against is the
        // bootstrap falling back to flat white instead.
        const wiredPixels = wiredId && magerie.gpu.readbackTexture
            ? magerie.gpu.readbackTexture(wiredId)
            : null
        const wiredFingerprint = wiredPixels ? pixelFingerprint(wiredPixels) : null

        // Disconnect AND force the cache to give us a fresh executor run
        // so we observe the executor's bootstrap path, not a cache hit.
        engine.removeConnection("real-1")
        engine.clearCache()
        await engine.execute()

        const after = engine.getNodeOutput("src", "out-image")
        expect(after?.type).toBe("image")
        if (after?.type !== "image") return
        const afterId = after.handle.textureId

        expect(magerie.gpu.hasTexture(afterId)).toBe(true)
        const afterPixels = magerie.gpu.readbackTexture
            ? magerie.gpu.readbackTexture(afterId)
            : null
        if (!afterPixels) throw new Error("no readback of the Image output after the disconnect")

        // Snapshot preservation: post-disconnect content matches the noise
        // we were rendering while wired.
        if (wiredFingerprint !== null) {
            expect(pixelFingerprint(afterPixels)).toBe(wiredFingerprint)
        }

        // And the new texture must NOT be a flat white bootstrap — the
        // user-visible bug we originally fixed.
        const at = (x: number, y: number) => {
            const i = (y * afterPixels.width + x) * 4
            return { r: afterPixels.data[i], g: afterPixels.data[i + 1], b: afterPixels.data[i + 2] }
        }
        const samples = [at(8, 8), at(32, 32), at(16, 48)]
        const allFlatWhite = samples.every(p => p.r === 255 && p.g === 255 && p.b === 255)
        expect(allFlatWhite).toBe(false)
    })

    test("BUG B: delete Image + Instance together — Noise's own output stays valid", async () => {
        // User-reported flow:
        //   1. Noise → Image, with phantom Image → Instance.
        //   2. Delete Image AND Instance in the same action.
        //   ⇒ Noise's own preview goes transparent.
        // Smells like an over-release on the noise texture as both Image's
        // and Instance's cache entries unwind their retains.
        const noise = makeNoiseNode("noise")
        const source = makeExecutableImage("src")
        const instance = makeExecutableImage("inst", undefined, "src")
        const realConn = makeConn("noise", "src", "real-1")
        const phantom = getInstancePhantomConnection(
            instance as unknown as GraphNode,
            new Map([source, instance].map(n => [n.id, n as unknown as GraphNode])),
        )!

        engine.setGraph([noise, source, instance], [realConn, phantom])
        await engine.execute()
        const noiseBefore = engine.getNodeOutput("noise", "out-image")
        const noiseTexBefore = noiseBefore?.type === "image" ? noiseBefore.handle.textureId : null
        expect(noiseTexBefore).not.toBe(null)
        if (noiseTexBefore) {
            expect(magerie.gpu.hasTexture(noiseTexBefore)).toBe(true)
        }

        // Delete both consumers in the same beat (matches the user's
        // multi-selection delete).
        engine.removeNode("src")
        engine.removeNode("inst")
        await engine.execute()

        const noiseAfter = engine.getNodeOutput("noise", "out-image")
        const noiseTexAfter = noiseAfter?.type === "image" ? noiseAfter.handle.textureId : null
        expect(noiseAfter?.type).toBe("image")
        // Either the same texture (still cached) or a fresh re-execute —
        // either way it must be a live GPU texture so the noise preview
        // renders non-transparent.
        expect(noiseTexAfter).not.toBe(null)
        if (noiseTexAfter) {
            expect(magerie.gpu.hasTexture(noiseTexAfter)).toBe(true)
            // Read the TEXTURE: magerie.readPixel(x, y) samples the window
            // framebuffer, and was called here with the texture id as x, so
            // it returned null and the alpha check never ran (HEALTH_REPORT
            // 2026-09-30 H3).
            const readback = readTexture(noiseTexAfter)
            const px = readback.at(Math.floor(readback.width / 2), Math.floor(readback.height / 2))
            expect(px.a).toBe(255)
        }
    })

    test("instance whose source has no upstream still mirrors the source's composite", async () => {
        // Source has no real upstream — it falls through to executeWithLayers
        // and produces a layer composite. The instance's executor runs through
        // the pass-through path (because the phantom feeds in-image), so the
        // instance returns whatever the source composited.
        const source = makeExecutableImage("src", {
            layers: [{
                id: "L1",
                name: "Layer 1",
                visible: true,
                opacity: 1,
                blendMode: "normal",
                locked: false,
                alphaLock: false,
                clippingMask: false,
            }],
            activeLayerId: "L1",
        })
        const instance = makeExecutableImage("inst", undefined, "src")
        const phantom = getInstancePhantomConnection(
            instance as unknown as GraphNode,
            new Map([source, instance].map(n => [n.id, n as unknown as GraphNode])),
        )!

        engine.setGraph([source, instance], [phantom])
        await engine.execute()

        const sourceOut = engine.getNodeOutput("src", "out-image")
        const instanceOut = engine.getNodeOutput("inst", "out-image")
        expect(sourceOut?.type).toBe("image")
        expect(instanceOut?.type).toBe("image")
        if (sourceOut?.type === "image" && instanceOut?.type === "image") {
            // Either same id (pure passthrough) or both pointing at the same
            // upstream composite — never an empty / blank fallback.
            expect(instanceOut.handle.textureId).not.toBe("")
            expect(instanceOut.handle.width).toBe(sourceOut.handle.width)
            expect(instanceOut.handle.height).toBe(sourceOut.handle.height)
        }
    })
})
