// Layer-thumbnail rehydrate after document reload.
//
// Bug: opening a saved .mage doc displays the canvas correctly (because
// `executeWithLayers` lazily decodes each layer's `canvasDataAssetId` PNG
// into `paintCanvasTextureId:<layerId>` instance state) but the layer
// thumbnails in the LayersPopover are blank — pure white for Layer 1,
// pure transparent for Layer 2 etc.
//
// Root cause: `updateLayerThumbnail` only ran when a stroke ended / a
// layer was added / a scrub-commit was cancelled. None of those fire on
// a fresh load. The live `BrushEngine` for a layer is created only on
// first paint (via `getOrCreateBrushEngine`), so right after load there
// is no engine to resize → thumbnail map stayed empty.
//
// Fix: `updateLayerThumbnail` falls back to the pipeline-instance-state
// texture (`paintCanvasTextureId:<layerId>`), and `getLayerThumbnailTextureId`
// lazily generates the thumbnail on first read.

import React, { useRef, useCallback, useEffect } from "react"
import { skip, describe, test, expect, mountTestHarness, missing } from "./framework"
import { View } from "magerie-react"
import { usePainting } from "../src/node-graph/hooks"
import type { GraphNode, Connection } from "../src/node-graph/types"
import { PlaybackStore } from "../src/pipeline"
import { ActionLog } from "../src/actions"
import type { UsePaintingResult } from "../src/node-graph/hooks/types"

interface HarnessProps {
    instanceState: Map<string, string>
}

let hookResult: UsePaintingResult | null = null

function Harness({ instanceState }: HarnessProps) {
    const node: GraphNode = {
        id: "img1",
        type: "image",
        x: 0, y: 0,
        label: "Image",
        inputs: [{ id: "in-image", name: "Image", type: "image" as any }],
        outputs: [{ id: "out-image", name: "Image", type: "image" as any }],
        params: {
            assetRef: "",
            layers: [
                { id: "L1", name: "Layer 1", visible: true, opacity: 1, blendMode: "normal", locked: false, alphaLock: false, clippingMask: false },
            ],
            activeLayerId: "L1",
        },
    }
    const nodesRef = useRef([node])
    const connectionsRef = useRef<Connection[]>([])
    const screenToWorld = useCallback((x: number, y: number) => ({ x, y }), [])
    const handleParamChange = useCallback(() => {}, [])
    const actionLog = useRef(new ActionLog()).current
    const playbackStore = useRef(new PlaybackStore()).current
    const getNodeInstanceState = useCallback(<T,>(nodeId: string, key: string): T | undefined => {
        const v = instanceState.get(`${nodeId}:${key}`)
        return v as T | undefined
    }, [instanceState])

    const result = usePainting({
        latestNodesRef: nodesRef,
        latestConnectionsRef: connectionsRef,
        playbackStore,
        docContext: null,
        screenToWorld,
        handleParamChange,
        actionLog,
        getNodeInstanceState,
    })
    hookResult = result

    useEffect(() => () => { hookResult = null }, [])

    return <View testID="root" style={{ flex: 1 }} />
}

describe("Layer thumbnail rehydrate after reload", () => {
    test("getLayerThumbnailTextureId lazily generates from paintCanvasTextureId instance state when no engine exists", () => {
        if (!magerie.gpu?.resizeTexture) return skip(missing("gpu"))
        // Simulate the post-load state: pipeline has decoded canvasData
        // into a GPU texture and registered it as `paintCanvasTextureId:L1`,
        // but no BrushEngine has been created yet (engines are lazy).
        // The texture is solid red so we can verify the thumbnail
        // actually samples from it (white-default would mask the bug).
        const layerTex = magerie.gpu.createBlankTexture(128, 128, 1, 0, 0, 1)
        const instanceState = new Map<string, string>()
        instanceState.set("img1:paintCanvasTextureId:L1", layerTex)

        mountTestHarness(<Harness instanceState={instanceState} />)
        const result = hookResult
        if (!result) throw new Error("usePainting did not initialize")

        // Before fix: returns undefined → LayersPopover renders blank thumbnail.
        // After fix: returns a valid texture id, sampled from instance state.
        const thumbId = result.getLayerThumbnailTextureId("img1", "L1")
        if (!thumbId) {
            throw new Error(
                "Expected getLayerThumbnailTextureId to lazily generate from instance state, " +
                "but it returned undefined — this is the post-reload empty-thumbnail bug.",
            )
        }

        // Verify the thumbnail is actually backed by a GPU texture.
        expect(magerie.gpu.hasTexture(thumbId)).toBe(true)

        // Verify the thumbnail's pixels match the source. The source was
        // solid red; the resized 64x64 thumbnail should also be solid red.
        const readback = magerie.gpu.readbackTexture?.(thumbId)
        if (readback) {
            // Sample a center pixel.
            const i = (32 * readback.width + 32) * 4
            const r = readback.data[i]
            const g = readback.data[i + 1]
            const b = readback.data[i + 2]
            if (r < 240 || g > 16 || b > 16) {
                throw new Error(
                    `Thumbnail expected solid red; got rgba(${r},${g},${b},${readback.data[i + 3]}). ` +
                    `Source texture wasn't sampled correctly.`,
                )
            }
        }

        magerie.gpu.releaseTexture(layerTex)
    })

    test("updateLayerThumbnail falls back to instance state when no engine; subsequent calls are idempotent (no GPU leak)", () => {
        if (!magerie.gpu?.resizeTexture) return skip(missing("gpu"))
        const layerTex = magerie.gpu.createBlankTexture(64, 64, 0, 1, 0, 1)
        const instanceState = new Map<string, string>()
        instanceState.set("img1:paintCanvasTextureId:L1", layerTex)

        mountTestHarness(<Harness instanceState={instanceState} />)
        const result = hookResult!

        result.updateLayerThumbnail("img1", "L1")
        const thumbId1 = result.getLayerThumbnailTextureId("img1", "L1")
        expect(thumbId1).toBeDefined()

        // Second call should release the previous and produce a new thumb.
        // What we verify is that the previous one is released, not that the
        // new thumb id is identical (it won't be).
        result.updateLayerThumbnail("img1", "L1")
        const thumbId2 = result.getLayerThumbnailTextureId("img1", "L1")
        expect(thumbId2).toBeDefined()
        // The first thumbnail should have been released.
        expect(magerie.gpu.hasTexture(thumbId1!)).toBe(false)
        // The current thumbnail is live.
        expect(magerie.gpu.hasTexture(thumbId2!)).toBe(true)

        magerie.gpu.releaseTexture(layerTex)
    })

    test("getLayerThumbnailTextureId returns undefined when neither engine nor instance state has a texture", () => {
        if (!magerie.gpu?.resizeTexture) return skip(missing("gpu"))
        // Empty instance state — no paintCanvasTextureId for L1.
        const instanceState = new Map<string, string>()
        mountTestHarness(<Harness instanceState={instanceState} />)
        const result = hookResult!

        const thumbId = result.getLayerThumbnailTextureId("img1", "L1")
        expect(thumbId).toBeUndefined()
    })
})
