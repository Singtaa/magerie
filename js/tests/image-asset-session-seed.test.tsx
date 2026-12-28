// Asset-backed image node: native session seeding race (P3 field report).
//
// A native paint session created BEFORE the pipeline's async assetRef decode
// has landed finds no `paintCanvasTextureId:<layer>` instance state, so the
// bottom layer seeded EMPTY - permanently. Symptoms: the Layers popover
// thumbnail shows a blank (reads as a pure white square over the row
// backing) while the board composite shows the real pixels, and the FIRST
// stroke on the node replaces the pipeline composite with the empty-canvas
// session, dropping the asset image. Extracted flipbook frames hit this
// reliably because the new Image node is auto-selected at creation.
//
// Root fix: syncNativeLayersForNode seeds the bottom layer synchronously
// from params.assetRef when no state texture exists yet - the same bootstrap
// priority executeWithLayers applies, done eagerly at session creation.

import React, { useCallback, useMemo, useRef } from "react"
import { skip, describe, test, expect, mountTestHarness, missing } from "./framework"
import { View } from "magerie-react"
import { usePainting } from "../src/node-graph/hooks"
import { ActionLog } from "../src/actions"
import type { GraphNode, Connection } from "../src/node-graph/types"
import type { Layer } from "../src/node-types/types"
import type { UsePaintingResult } from "../src/node-graph/hooks/types"

const NODE_ID = "imgSeed1"
const ASSET_REF = "assets/frame-seed-test.png"
const W = 32
const H = 32

function makeLayer(id: string): Layer {
    return {
        id, name: id, visible: true, opacity: 1, blendMode: "normal",
        locked: false, alphaLock: false, clippingMask: false,
    }
}

let api: { painting: () => UsePaintingResult } | null = null

function Harness({ assetBytes }: { assetBytes: ArrayBuffer }) {
    const latestNodesRef = useRef<GraphNode[]>([{
        id: NODE_ID, type: "image", x: 0, y: 0, width: 128, height: 128,
        params: {
            assetRef: ASSET_REF,
            canvasWidth: W,
            canvasHeight: H,
            layers: [makeLayer("L1")],
            activeLayerId: "L1",
        },
    } as unknown as GraphNode])
    const latestConnectionsRef = useRef<Connection[]>([])
    const actionLog = useMemo(() => new ActionLog(), [])
    const handleParamChange = useCallback(() => {}, [])
    const screenToWorld = useCallback((x: number, y: number) => ({ x, y }), [])
    const applyLayerSnapshot = useCallback(() => {}, [])

    const painting = usePainting({
        latestNodesRef,
        latestConnectionsRef,
        // The doc CAN read the asset - only the pipeline's async decode
        // hasn't happened yet (getNodeInstanceState below returns nothing).
        docContext: { readAsset: (ref: string) => (ref === ASSET_REF ? assetBytes : null), handle: null },
        getNodeInstanceState: () => undefined,
        screenToWorld,
        handleParamChange,
        applyLayerSnapshot,
        actionLog,
    })
    api = { painting: () => painting }
    return <View testID="seed-harness-root" style={{ width: 200, height: 200 }} />
}

describe("image node session seeding from assetRef (P3 field bug)", () => {
    test("session created pre-decode still seeds the bottom layer from the asset", () => {
        if (typeof magerie === "undefined" || !magerie.canvas || !magerie.gpu?.encodeTextureToPng || !magerie.gpu.readbackTexture) return skip(missing("canvas", "gpu"))
        const gpu = magerie.gpu

        // Distinctive opaque asset: solid (51, 153, 255).
        const srcTex = gpu.createBlankTexture(W, H, 0.2, 0.6, 1.0, 1.0)
        const encoded = gpu.encodeTextureToPng(srcTex)
        gpu.releaseTexture(srcTex)
        expect(!!encoded).toBe(true)
        const assetBytes = new Uint8Array(encoded!).slice().buffer

        mountTestHarness(<Harness assetBytes={assetBytes} />)
        const painting = api!.painting()

        // Session creation at selection time - BEFORE any pipeline execute
        // wrote paintCanvasTextureId state (getNodeInstanceState is empty).
        const entry = painting.getOrCreateBrushEngine(`${NODE_ID}:L1`, undefined, W, H)
        expect(!!entry).toBe(true)
        const nid = entry!.layerMap.get("L1")
        expect(!!nid).toBe(true)

        const layerTex = entry!.session.layerTextureId(nid!)
        expect(!!layerTex).toBe(true)
        const rb = gpu.readbackTexture(layerTex)
        expect(!!rb).toBe(true)
        const i = ((H / 2) * W + W / 2) * 4
        // Pre-fix: 0,0,0,0 (empty layer). Post-fix: the asset pixels.
        // Tolerance absorbs the PNG encode/decode color-space wobble — the
        // claim under test is "the asset landed", not byte-exact color.
        const near = (v: number, want: number) => Math.abs(v - want) <= 26
        expect(near(rb!.data[i], 51)).toBe(true)
        expect(near(rb!.data[i + 1], 153)).toBe(true)
        expect(near(rb!.data[i + 2], 255)).toBe(true)
        expect(rb!.data[i + 3]).toBe(255)
    })
})
