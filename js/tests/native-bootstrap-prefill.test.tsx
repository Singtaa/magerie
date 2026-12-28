// Phase 4 — native session layers seeded from JS bootstrap.
//
// syncNativeLayersForNode (in usePainting) creates native layers on
// first paint to mirror the JS layer state. Pre-fix, native layers
// were transparent — so the native composite lost the L1 white
// bootstrap, breaking the pipeline-integration data path (commit
// abab078, reverted as 00aeae5). Pre-fill blits paintCanvasTextureId
// instance state into the freshly-created native layer so the native
// composite includes the same content the JS pipeline composite
// shows.

import { useMemo, useRef, useState } from "react"
import { View, Text, Pressable } from "magerie-react"
import {
    skip,
    describe, test, expect, mountTestHarness, flushAll,
    missing,
} from "./framework"
import { usePainting } from "../src/node-graph/hooks"
import { ActionLog } from "../src/actions"
import {
    SettingsProvider, getDefaultSettings, saveSettings,
} from "../src/settings"
import type { GraphNode, Connection } from "../src/node-graph/types"
import type { Layer } from "../src/node-types/types"
import type { UsePaintingResult } from "../src/node-graph/hooks/types"

const NODE_ID = "img1"
const CANVAS_W = 32
const CANVAS_H = 32

function makeLayer(id: string, name: string): Layer {
    return {
        id, name,
        visible: true, opacity: 1, blendMode: "normal",
        locked: false, alphaLock: false, clippingMask: false,
    }
}

function makeNode(layers: Layer[], activeId: string): GraphNode {
    return {
        id: NODE_ID, type: "image",
        x: 0, y: 0, width: 64, height: 64,
        params: {
            canvasWidth: CANVAS_W,
            canvasHeight: CANVAS_H,
            layers,
            activeLayerId: activeId,
        },
    } as unknown as GraphNode
}

let hookResult: UsePaintingResult | null = null
const instanceStateMap = new Map<string, string>()

function Harness({ initialLayers }: { initialLayers: Layer[] }) {
    const latestNodesRef = useRef<GraphNode[]>([makeNode(initialLayers, initialLayers[0].id)])
    const latestConnectionsRef = useRef<Connection[]>([])
    const actionLog = useMemo(() => new ActionLog(), [])
    const getNodeInstanceState = useMemo(() => {
        return <T,>(nodeId: string, key: string): T | undefined => {
            return instanceStateMap.get(`${nodeId}:${key}`) as T | undefined
        }
    }, [])
    const painting = usePainting({
        latestNodesRef,
        latestConnectionsRef,
        docContext: null,
        screenToWorld: (x: number, y: number) => ({ x, y }),
        handleParamChange: () => {/* no-op */},
        actionLog,
        getNodeInstanceState,
        onRegisterPaintCanvas: (nodeId, textureId, stateKey) => {
            instanceStateMap.set(`${nodeId}:${stateKey ?? "paintCanvasTextureId"}`, textureId)
        },
    })
    hookResult = painting
    const [, setTick] = useState(0)
    return (
        <View>
            <Pressable testID="bump" onPress={() => setTick(t => t + 1)}><Text>b</Text></Pressable>
        </View>
    )
}

function centerPixel(texId: string): { r: number; g: number; b: number; a: number } | null {
    if (!magerie.gpu?.readbackTexture) return null
    if (!magerie.gpu.hasTexture(texId)) return null
    const rb = magerie.gpu.readbackTexture(texId)
    if (!rb) return null
    const cx = Math.floor(rb.width / 2)
    const cy = Math.floor(rb.height / 2)
    const i = (cy * rb.width + cx) * 4
    return { r: rb.data[i], g: rb.data[i + 1], b: rb.data[i + 2], a: rb.data[i + 3] }
}

describe("Native bootstrap pre-fill (Phase 4)", () => {
    test("flag on + L1 bootstrap white in instance state → native L1 layer texture is white after session creation", () => {
        if (!magerie.gpu) return skip(missing("gpu"))
        if (typeof magerie === "undefined" || !magerie.canvas) return skip(missing("canvas"))

        saveSettings(getDefaultSettings())
        hookResult = null
        instanceStateMap.clear()

        // Seed instance state with white bootstrap for L1 (mirrors the
        // pipeline executor's bottom-layer-bootstrap setup).
        const bootstrapWhite = magerie.gpu.createBlankTexture(CANVAS_W, CANVAS_H, 1, 1, 1, 1)
        expect(bootstrapWhite).toBeTruthy()
        instanceStateMap.set(`${NODE_ID}:paintCanvasTextureId:L1`, bootstrapWhite)

        mountTestHarness(
            <SettingsProvider>
                <Harness initialLayers={[makeLayer("L1", "Layer 1"), makeLayer("L2", "Layer 2")]} />
            </SettingsProvider>
        )
        const r = hookResult
        if (!r) throw new Error("hook not initialized")

        // Trigger session creation by getOrCreateBrushEngine on any layer.
        // This invokes syncNativeLayersForNode internally, which now
        // pre-fills native layers from instance state.
        r.getOrCreateBrushEngine(`${NODE_ID}:L1`, undefined, CANVAS_W, CANVAS_H)
        flushAll()

        const entry = r.nativeSessionsRef.current.get(NODE_ID)
        if (!entry) throw new Error("native session not created")
        const nativeL1 = entry.layerMap.get("L1")
        if (!nativeL1) throw new Error("native L1 not mapped")

        // L1's native layer texture should now have the bootstrap white
        // pixels (alpha = 255). Pre-fix it was transparent (alpha = 0).
        const nativeL1Tex = entry.session.layerTextureId(nativeL1)
        const px = centerPixel(nativeL1Tex)
        if (!px) {
            magerie.gpu.releaseTexture(bootstrapWhite)
            throw new Error("no readback of native layer 1")
        }
        if (px.a < 200) {
            throw new Error(
                `Expected native L1 to be opaque white (bootstrap pre-fill); ` +
                `got rgba(${px.r}, ${px.g}, ${px.b}, ${px.a}). ` +
                `Pre-fill did not blit the JS bootstrap into the native layer.`,
            )
        }
        expect(px.r).toBeGreaterThan(200)
        expect(px.g).toBeGreaterThan(200)
        expect(px.b).toBeGreaterThan(200)

        magerie.gpu.releaseTexture(bootstrapWhite)
    })

    test("layer without instance state (freshly added) — native layer stays transparent", () => {
        if (!magerie.gpu) return skip(missing("gpu"))
        if (typeof magerie === "undefined" || !magerie.canvas) return skip(missing("canvas"))

        saveSettings(getDefaultSettings())
        hookResult = null
        instanceStateMap.clear()
        // No instance state for L2 (mimics adding a brand-new layer
        // before any pipeline run / paint has touched it).

        mountTestHarness(
            <SettingsProvider>
                <Harness initialLayers={[makeLayer("L1", "Layer 1"), makeLayer("L2", "Layer 2")]} />
            </SettingsProvider>
        )
        const r = hookResult
        if (!r) throw new Error("hook not initialized")
        r.getOrCreateBrushEngine(`${NODE_ID}:L1`, undefined, CANVAS_W, CANVAS_H)
        flushAll()

        const entry = r.nativeSessionsRef.current.get(NODE_ID)!
        const nativeL2 = entry.layerMap.get("L2")!
        const nativeL2Tex = entry.session.layerTextureId(nativeL2)
        const px = centerPixel(nativeL2Tex)
        if (!px) throw new Error(`no readback of native L2 (${nativeL2Tex})`)
        // L2 had no instance-state bootstrap → native layer default
        // (fully transparent).
        expect(px.a).toBe(0)
    })

})
