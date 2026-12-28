// Painting Bug Fixes Tests
// C2: paintCanvasTextureId leak on node removal
// C3: assetRef-loaded texture leak in resolveNodeTexture (#80)

import React, { useRef, useCallback, useMemo } from "react"
import { describe, test, expect, beforeEach, mountTestHarness } from "./framework"
import { View } from "magerie-react"
import { usePainting } from "../src/node-graph/hooks"
import type { GraphNode, Connection } from "../src/node-graph/types"
import { PlaybackStore, NativePipelineEngine } from "../src/pipeline"
import type { ExecutableNode } from "../src/pipeline/types"
import { ActionLog } from "../src/actions"
import type { UsePaintingResult } from "../src/node-graph/hooks/types"

// C2: paintCanvasTextureId leak on node removal

function createImageNode(id: string): ExecutableNode {
    return {
        id,
        type: "image",
        x: 0,
        y: 0,
        label: id,
        inputs: [{ id: "in-image", name: "Image", type: "image" }],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
        params: { assetRef: "" },
    } as ExecutableNode
}

describe("C2: paintCanvasTextureId leak on node removal", () => {
    let engine: NativePipelineEngine

    beforeEach(() => {
        engine = new NativePipelineEngine({
            autoExecute: false,
            debounceMs: 0,
        })
    })

    test("removeNode tombstones paintCanvasTextureId (preserves for undo restore)", () => {
        const img = createImageNode("img1")
        engine.setGraph([img], [])

        // Create a paint canvas texture (refcount 1 from createBlankTexture simulates
        // BrushEngine's canvas ownership).
        const paintTex = magerie.gpu.createBlankTexture(64, 64, 1, 0, 0, 1)
        engine.setNodeInstanceState("img1", "paintCanvasTextureId", paintTex)
        expect(magerie.gpu.hasTexture(paintTex)).toBe(true)

        // Remove the node — tombstone takes its own retain (refcount 2)
        engine.removeNode("img1")
        expect(magerie.gpu.hasTexture(paintTex)).toBe(true)

        // dispose() releases the tombstone's retain (refcount 2 → 1, still alive
        // because simulated BrushEngine "still owns" its retain)
        engine.dispose()
        expect(magerie.gpu.hasTexture(paintTex)).toBe(true)

        // Simulate BrushEngine releasing its retain (refcount 1 → 0, freed)
        magerie.gpu.releaseTexture(paintTex)
        expect(magerie.gpu.hasTexture(paintTex)).toBe(false)
    })

    test("removeNode releases snapshotTextureId but tombstones paintCanvasTextureId", () => {
        const img = createImageNode("img1")
        engine.setGraph([img], [])

        const snapTex = magerie.gpu.createBlankTexture(64, 64, 0, 1, 0, 1)
        const paintTex = magerie.gpu.createBlankTexture(64, 64, 1, 0, 0, 1)

        engine.setNodeInstanceState("img1", "snapshotTextureId", snapTex)
        engine.setNodeInstanceState("img1", "paintCanvasTextureId", paintTex)

        engine.removeNode("img1")

        // snapshot released eagerly — not needed for undo (refcount 1 → 0, freed)
        expect(magerie.gpu.hasTexture(snapTex)).toBe(false)
        // paint canvas tombstoned with its own retain (refcount 1 + 1 = 2, alive)
        expect(magerie.gpu.hasTexture(paintTex)).toBe(true)

        engine.dispose()
        // dispose releases tombstone's retain (refcount 2 → 1, still alive)
        expect(magerie.gpu.hasTexture(paintTex)).toBe(true)

        // Simulate BrushEngine dispose
        magerie.gpu.releaseTexture(paintTex)
        expect(magerie.gpu.hasTexture(paintTex)).toBe(false)
    })

    test("removeNode with no paint canvas does not crash", () => {
        const img = createImageNode("img1")
        engine.setGraph([img], [])

        // Only set snapshot, no paint canvas
        const snapTex = magerie.gpu.createBlankTexture(64, 64, 0, 1, 0, 1)
        engine.setNodeInstanceState("img1", "snapshotTextureId", snapTex)

        // This should not throw
        engine.removeNode("img1")

        expect(magerie.gpu.hasTexture(snapTex)).toBe(false)
    })

    test("dispose releases paintCanvasTextureId from all nodes", () => {
        const img1 = createImageNode("img1")
        const img2 = createImageNode("img2")
        engine.setGraph([img1, img2], [])

        const paintTex1 = magerie.gpu.createBlankTexture(64, 64, 1, 0, 0, 1)
        const paintTex2 = magerie.gpu.createBlankTexture(64, 64, 0, 1, 0, 1)

        engine.setNodeInstanceState("img1", "paintCanvasTextureId", paintTex1)
        engine.setNodeInstanceState("img2", "paintCanvasTextureId", paintTex2)
        // The state holds its own reference; the test gives up the one it made.
        magerie.gpu!.releaseTexture(paintTex1)
        magerie.gpu!.releaseTexture(paintTex2)

        expect(magerie.gpu.hasTexture(paintTex1)).toBe(true)
        expect(magerie.gpu.hasTexture(paintTex2)).toBe(true)

        engine.dispose()

        // Both paint canvas textures should be released
        expect(magerie.gpu.hasTexture(paintTex1)).toBe(false)
        expect(magerie.gpu.hasTexture(paintTex2)).toBe(false)
    })

    test("dispose releases both snapshot and paint canvas textures from all nodes", () => {
        const img1 = createImageNode("img1")
        const img2 = createImageNode("img2")
        engine.setGraph([img1, img2], [])

        const snap1 = magerie.gpu.createBlankTexture(64, 64, 1, 0, 0, 1)
        const paint1 = magerie.gpu.createBlankTexture(64, 64, 0, 1, 0, 1)
        const snap2 = magerie.gpu.createBlankTexture(64, 64, 0, 0, 1, 1)
        const paint2 = magerie.gpu.createBlankTexture(64, 64, 1, 1, 0, 1)

        engine.setNodeInstanceState("img1", "snapshotTextureId", snap1)
        engine.setNodeInstanceState("img1", "paintCanvasTextureId", paint1)
        engine.setNodeInstanceState("img2", "snapshotTextureId", snap2)
        engine.setNodeInstanceState("img2", "paintCanvasTextureId", paint2)
        // A snapshot is handed over; paint is retained, so the test gives up its own.
        magerie.gpu!.releaseTexture(paint1)
        magerie.gpu!.releaseTexture(paint2)
        expect(magerie.gpu!.hasTexture(paint1)).toBe(true)

        engine.dispose()

        expect(magerie.gpu.hasTexture(snap1)).toBe(false)
        expect(magerie.gpu.hasTexture(paint1)).toBe(false)
        expect(magerie.gpu.hasTexture(snap2)).toBe(false)
        expect(magerie.gpu.hasTexture(paint2)).toBe(false)
    })
})

// Delete → Undo preserves painted strokes (tombstone restoration)

describe("delete→undo preserves paint state via tombstone", () => {
    let engine: NativePipelineEngine

    beforeEach(() => {
        engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
    })

    test("setGraph restores tombstoned paintCanvasTextureId when node is re-added", () => {
        const img = createImageNode("img1")
        engine.setGraph([img], [])

        const paintTex = magerie.gpu.createBlankTexture(64, 64, 1, 0, 0, 1)
        engine.setNodeInstanceState("img1", "paintCanvasTextureId", paintTex)

        // Delete the node (simulates user pressing Delete key)
        engine.removeNode("img1")
        expect(engine.getNodeInstanceState("img1", "paintCanvasTextureId")).toBe(undefined)
        // But texture is preserved via tombstone
        expect(magerie.gpu.hasTexture(paintTex)).toBe(true)

        // Simulate undo: graph restored via setGraph (what handleGraphReset does)
        engine.setGraph([img], [])

        // Paint canvas should be restored to active instance state
        expect(engine.getNodeInstanceState("img1", "paintCanvasTextureId")).toBe(paintTex)
        expect(magerie.gpu.hasTexture(paintTex)).toBe(true)

        engine.dispose()
    })

    test("addNode restores tombstoned paintCanvasTextureId when same id is re-added", () => {
        const img = createImageNode("img1")
        engine.setGraph([img], [])

        const paintTex = magerie.gpu.createBlankTexture(64, 64, 1, 0, 0, 1)
        engine.setNodeInstanceState("img1", "paintCanvasTextureId", paintTex)

        engine.removeNode("img1")
        // addNode should restore from tombstone (same id re-added)
        engine.addNode(img as ExecutableNode)

        expect(engine.getNodeInstanceState("img1", "paintCanvasTextureId")).toBe(paintTex)
        expect(magerie.gpu.hasTexture(paintTex)).toBe(true)

        engine.dispose()
    })

    test("delete→undo→delete→undo cycle preserves texture across both cycles", () => {
        const img = createImageNode("img1")
        engine.setGraph([img], [])

        const paintTex = magerie.gpu.createBlankTexture(64, 64, 1, 0, 0, 1)
        engine.setNodeInstanceState("img1", "paintCanvasTextureId", paintTex)

        // Cycle 1: delete → undo
        engine.removeNode("img1")
        expect(magerie.gpu.hasTexture(paintTex)).toBe(true)
        engine.setGraph([img], [])
        expect(engine.getNodeInstanceState("img1", "paintCanvasTextureId")).toBe(paintTex)

        // Cycle 2: delete → undo
        engine.removeNode("img1")
        expect(magerie.gpu.hasTexture(paintTex)).toBe(true)
        engine.setGraph([img], [])
        expect(engine.getNodeInstanceState("img1", "paintCanvasTextureId")).toBe(paintTex)

        engine.dispose()
    })

    test("tombstone LRU evicts oldest paint textures past cap of 20", () => {
        // Create 25 nodes, paint each, delete each — oldest 5 should evict.
        // Each texture starts with refcount 1 (creation = "BrushEngine retain").
        // removeNode tombstones → adds 1 retain (refcount 2).
        // LRU eviction releases tombstone's retain (refcount 1).
        const nodeIds: string[] = []
        const paintTextures: string[] = []
        for (let i = 0; i < 25; i++) {
            const id = `img-${i}`
            nodeIds.push(id)
            const img: ExecutableNode = { ...createImageNode(id) }
            engine.addNode(img)

            const tex = magerie.gpu.createBlankTexture(16, 16, 1, 0, 0, 1)
            paintTextures.push(tex)
            engine.setNodeInstanceState(id, "paintCanvasTextureId", tex)
        }

        for (const id of nodeIds) {
            engine.removeNode(id)
        }

        // Release each "BrushEngine retain" to simulate the zombie pool also
        // evicting in lockstep. Now only the tombstone's retain (if any) keeps
        // the texture alive.
        for (const tex of paintTextures) {
            magerie.gpu.releaseTexture(tex)
        }

        // Oldest 5 were evicted from tombstone BEFORE we released — they already
        // lost the tombstone retain + now lost the simulated BrushEngine retain → freed.
        for (let i = 0; i < 5; i++) {
            expect(magerie.gpu.hasTexture(paintTextures[i])).toBe(false)
        }
        // Newest 20 still in tombstone with tombstone retain → alive (refcount 1).
        for (let i = 5; i < 25; i++) {
            expect(magerie.gpu.hasTexture(paintTextures[i])).toBe(true)
        }

        engine.dispose()
        // dispose releases all tombstone retains → remaining 20 freed
        for (let i = 5; i < 25; i++) {
            expect(magerie.gpu.hasTexture(paintTextures[i])).toBe(false)
        }
    })

    test("per-layer paint textures are preserved across delete→undo", () => {
        const img = createImageNode("img1")
        engine.setGraph([img], [])

        const layerA = magerie.gpu.createBlankTexture(64, 64, 1, 0, 0, 1)
        const layerB = magerie.gpu.createBlankTexture(64, 64, 0, 1, 0, 1)
        engine.setNodeInstanceState("img1", "paintCanvasTextureId:layer-a", layerA)
        engine.setNodeInstanceState("img1", "paintCanvasTextureId:layer-b", layerB)

        engine.removeNode("img1")
        expect(magerie.gpu.hasTexture(layerA)).toBe(true)
        expect(magerie.gpu.hasTexture(layerB)).toBe(true)

        engine.setGraph([img], [])
        expect(engine.getNodeInstanceState("img1", "paintCanvasTextureId:layer-a")).toBe(layerA)
        expect(engine.getNodeInstanceState("img1", "paintCanvasTextureId:layer-b")).toBe(layerB)

        engine.dispose()
    })

    test("node with only non-paint state (snapshot) does not tombstone", () => {
        const img = createImageNode("img1")
        engine.setGraph([img], [])

        const snapTex = magerie.gpu.createBlankTexture(64, 64, 1, 0, 0, 1)
        engine.setNodeInstanceState("img1", "snapshotTextureId", snapTex)

        engine.removeNode("img1")

        // No paint state → no tombstone, snapshot released immediately
        expect(magerie.gpu.hasTexture(snapTex)).toBe(false)

        // Re-adding the node does not restore snapshot (it's gone)
        engine.setGraph([img], [])
        expect(engine.getNodeInstanceState("img1", "snapshotTextureId")).toBe(undefined)

        engine.dispose()
    })

    test("delete→undo→delete cycle keeps refcount balanced (no leak)", () => {
        const img = createImageNode("img1")
        engine.setGraph([img], [])

        // Creation retain (simulating BrushEngine).
        const paintTex = magerie.gpu.createBlankTexture(64, 64, 1, 0, 0, 1)
        // setNodeInstanceState takes a JS-side retain for paint keys so
        // the texture survives output-cache evictions during playback
        // (shim's `updatePaintTextureRetain`). The retain moves into the
        // tombstone on remove, and back to active on undo — no net change
        // across each cycle.
        engine.setNodeInstanceState("img1", "paintCanvasTextureId", paintTex)

        // Cycle 1: delete (retain moves to tombstone) → undo (retain back to active)
        engine.removeNode("img1")
        engine.setGraph([img], [])
        expect(engine.getNodeInstanceState("img1", "paintCanvasTextureId")).toBe(paintTex)

        // Cycle 2: same shape — no leaked retains.
        engine.removeNode("img1")
        engine.setGraph([img], [])
        expect(engine.getNodeInstanceState("img1", "paintCanvasTextureId")).toBe(paintTex)

        // Release the shim's retain via dispose() and BrushEngine's
        // creation retain; both together drop the texture to refcount 0.
        engine.dispose()
        magerie.gpu.releaseTexture(paintTex)
        expect(magerie.gpu.hasTexture(paintTex)).toBe(false)
    })

    test("canvasDataAssetId is preserved across delete→undo", () => {
        const img = createImageNode("img1")
        engine.setGraph([img], [])

        // Simulate post-load state: canvasDataAssetId set but paintCanvasTextureId
        // not yet materialized (image node's execute hasn't run yet).
        engine.setNodeInstanceState("img1", "canvasDataAssetId", "/tmp/canvas-img1.png")

        engine.removeNode("img1")

        // Restore via setGraph — canvasDataAssetId should survive
        engine.setGraph([img], [])
        expect(engine.getNodeInstanceState("img1", "canvasDataAssetId")).toBe("/tmp/canvas-img1.png")

        engine.dispose()
    })

    test("per-layer canvasDataAssetId is preserved", () => {
        const img = createImageNode("img1")
        engine.setGraph([img], [])

        engine.setNodeInstanceState("img1", "canvasDataAssetId:layer-a", "/tmp/layer-a.png")

        engine.removeNode("img1")
        engine.setGraph([img], [])
        expect(engine.getNodeInstanceState("img1", "canvasDataAssetId:layer-a")).toBe("/tmp/layer-a.png")

        engine.dispose()
    })

    test("purgeRemovedInstanceStates clears all tombstones and releases textures", () => {
        const img1 = createImageNode("img1")
        const img2 = createImageNode("img2")
        engine.setGraph([img1, img2], [])

        const tex1 = magerie.gpu.createBlankTexture(64, 64, 1, 0, 0, 1)
        const tex2 = magerie.gpu.createBlankTexture(64, 64, 0, 1, 0, 1)
        engine.setNodeInstanceState("img1", "paintCanvasTextureId", tex1)
        engine.setNodeInstanceState("img2", "paintCanvasTextureId", tex2)

        engine.removeNode("img1")
        engine.removeNode("img2")
        // Both tombstoned with retain (refcount 2 each)
        expect(magerie.gpu.hasTexture(tex1)).toBe(true)
        expect(magerie.gpu.hasTexture(tex2)).toBe(true)

        engine.purgeRemovedInstanceStates()
        // Simulating doc switch — tombstone retains released (refcount 1 each)
        // Now simulate BrushEngine release (creation retain gone)
        magerie.gpu.releaseTexture(tex1)
        magerie.gpu.releaseTexture(tex2)
        expect(magerie.gpu.hasTexture(tex1)).toBe(false)
        expect(magerie.gpu.hasTexture(tex2)).toBe(false)

        // After purge, restoring the node doesn't revive paint state
        engine.setGraph([img1], [])
        expect(engine.getNodeInstanceState("img1", "paintCanvasTextureId")).toBe(undefined)

        engine.dispose()
    })

    test("purge prevents cross-document contamination (same node id)", () => {
        // Simulate doc A: node "image-abc" with red paint canvas
        const docA = createImageNode("image-abc")
        engine.setGraph([docA], [])
        const texA = magerie.gpu.createBlankTexture(64, 64, 1, 0, 0, 1)
        engine.setNodeInstanceState("image-abc", "paintCanvasTextureId", texA)
        engine.removeNode("image-abc")

        // User closes doc A, opens doc B which happens to have same node id
        engine.purgeRemovedInstanceStates()
        magerie.gpu.releaseTexture(texA)

        // Doc B has same node id but no paint yet
        const docB = createImageNode("image-abc")
        engine.setGraph([docB], [])

        // Should NOT have doc A's texA restored
        expect(engine.getNodeInstanceState("image-abc", "paintCanvasTextureId")).toBe(undefined)
        expect(magerie.gpu.hasTexture(texA)).toBe(false)

        engine.dispose()
    })

    test("tombstone replacement releases old tombstone's textures", () => {
        const img = createImageNode("img1")
        engine.setGraph([img], [])

        const texA = magerie.gpu.createBlankTexture(64, 64, 1, 0, 0, 1)
        engine.setNodeInstanceState("img1", "paintCanvasTextureId", texA)
        engine.removeNode("img1")  // texA tombstoned (refcount 2)

        // Simulate the node re-entering via setGraph with a DIFFERENT texture
        // then being removed again. Tombstone replaces old texA with new texB.
        engine.setGraph([img], [])  // texA's tombstone-retain released (refcount 1)
        const texB = magerie.gpu.createBlankTexture(64, 64, 0, 1, 0, 1)
        engine.setNodeInstanceState("img1", "paintCanvasTextureId", texB)
        engine.removeNode("img1")  // texB tombstoned (refcount 2)

        // texA: only its creation retain (refcount 1)
        // texB: creation retain + tombstone retain (refcount 2)
        magerie.gpu.releaseTexture(texA)  // simulate BrushEngine dispose for texA
        expect(magerie.gpu.hasTexture(texA)).toBe(false)
        expect(magerie.gpu.hasTexture(texB)).toBe(true)

        engine.dispose()
    })
})

// C3: assetRef-loaded texture leak in resolveNodeTexture (#80)
//
// When a paint stroke targets an Image node whose canvas hasn't been built
// yet but whose `params.assetRef` points at an embedded asset, resolveNode
// Texture loads the asset bytes via gpu.loadImageFromBytes. The returned
// texture is then handed to the BrushEngine constructor, which CLONES it
// into its own canvas — meaning the constructor doesn't take ownership.
// Without an explicit release, that loaded texture leaked once per painted
// asset-backed Image node per session.

let c3HookResult: UsePaintingResult | null = null

function C3TestHarness({
    playbackStore,
    nodes,
    docContext,
}: {
    playbackStore: PlaybackStore
    nodes: GraphNode[]
    docContext: { readAsset: (ref: string) => ArrayBuffer | null } | null
}) {
    const nodesRef = useRef(nodes)
    nodesRef.current = nodes
    const connectionsRef = useRef<Connection[]>([])
    const screenToWorld = useCallback((sx: number, sy: number) => ({ x: sx, y: sy }), [])
    const handleParamChange = useCallback(() => {}, [])
    const actionLog = useMemo(() => new ActionLog(), [])

    const result = usePainting({
        latestNodesRef: nodesRef,
        latestConnectionsRef: connectionsRef,
        playbackStore,
        docContext,
        screenToWorld,
        handleParamChange,
        actionLog,
    })
    c3HookResult = result
    return <View testID="c3-root" style={{ flex: 1 }} />
}

describe("C3: assetRef-loaded texture leak in resolveNodeTexture (#80)", () => {
    beforeEach(() => {
        c3HookResult = null
    })

    test("embedded asset load returns a textureId for caller to release", () => {
        const imageNode: GraphNode = {
            id: "img-c3",
            type: "image",
            x: 0,
            y: 0,
            label: "Image",
            inputs: [{ id: "in-image", name: "Image", type: "image" as any }],
            outputs: [{ id: "out-image", name: "Image", type: "image" as any }],
            params: { assetRef: "assets/c3-test.png" },
        }

        // 1x1 transparent PNG bytes.
        const PNG_1x1 = new Uint8Array([
            0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
            0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
            0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
            0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
            0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41,
            0x54, 0x78, 0x9c, 0x62, 0x00, 0x01, 0x00, 0x00,
            0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
            0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
            0x42, 0x60, 0x82,
        ]).buffer

        const docContext = {
            readAsset: (ref: string) =>
                ref === "assets/c3-test.png" ? PNG_1x1 : null,
        }

        // After #147 R2 the image-node asset-load path no longer pre-creates
        // a JS BrushEngine. resolveNodeTexture returns the loaded textureId
        // and the caller owns its release (or hands it to a native session's
        // syncNativeLayersForNode bootstrap, which blits and releases via
        // its own path).
        const store = new PlaybackStore()
        mountTestHarness(
            <C3TestHarness playbackStore={store} nodes={[imageNode]} docContext={docContext} />
        )
        const out = c3HookResult!.resolveNodeTexture(imageNode)

        // texId is non-empty when the asset loaded.
        expect(typeof out.texId).toBe("string")
        if (out.texId) {
            expect(out.texW).toBeGreaterThan(0)
            expect(out.texH).toBeGreaterThan(0)
            // Caller releases the loaded texture (no leak).
            magerie.gpu.releaseTexture(out.texId)
            expect(magerie.gpu.hasTexture(out.texId)).toBe(false)
        }
    })
})
