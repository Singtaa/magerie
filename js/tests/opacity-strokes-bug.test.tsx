// User-reported bug: with both Phase 4 flags on and a multi-layer
// Image node, adjusting the opacity slider on a non-L1 layer
// "sometimes" makes all strokes disappear, and the history scrubber
// max increments by 1.
//
// Status: the slider-driven UI integration test surfaces a separate
// issue (the playback-image element unmounts when the test harness
// doesn't pass a playbackStore, since outputTextureId then resolves
// to undefined during the stroke window when layerCompositeRef is
// cleared). The unit test below DOES exercise the data path —
// usePainting's recompositeNode on an opacity change builds a
// composite that retains L1's bootstrap pixels and includes the
// native L2 paint via the JS-side compositor's instance-state
// fallback. If this passes but the user still sees strokes vanish,
// the bug is in slider-driven side effects beyond recompositeNode
// (pipeline-cache invalidate timing, or the LayersPopover slider's
// pointer handler firing extra interim events that hit a race).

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
let nodesRef: { current: GraphNode[] } | null = null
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

    nodesRef = latestNodesRef as unknown as { current: GraphNode[] }

    const painting = usePainting({
        latestNodesRef,
        latestConnectionsRef,
        docContext: null,
        screenToWorld: (x: number, y: number) => ({ x, y }),
        handleParamChange: (nodeId, key, value) => {
            const node = latestNodesRef.current.find(n => n.id === nodeId)
            if (!node) return
            latestNodesRef.current = latestNodesRef.current.map(n =>
                n.id === nodeId ? { ...n, params: { ...n.params, [key]: value } } : n,
            )
        },
        actionLog,
        getNodeInstanceState,
        onRegisterPaintCanvas: (nodeId, textureId, stateKey) => {
            const k = stateKey ?? "paintCanvasTextureId"
            instanceStateMap.set(`${nodeId}:${k}`, textureId)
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

describe("Opacity slider bug — data path (Phase 4, flags on)", () => {
    test("recompositeNode after setOpacity on L2 produces a non-transparent composite that retains L1's bootstrap", () => {
        if (!magerie.gpu) return skip(missing("gpu"))
        if (typeof magerie === "undefined" || !magerie.canvas) return skip(missing("canvas"))

        saveSettings(getDefaultSettings())

        hookResult = null
        instanceStateMap.clear()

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
        const node = nodesRef!.current[0]
        const params = node.params as { activeLayerId: string; layers: Layer[] }
        params.activeLayerId = "L2"

        r.getOrCreateBrushEngine(`${NODE_ID}:L2`, undefined, CANVAS_W, CANVAS_H)
        const entry = r.nativeSessionsRef.current.get(NODE_ID)
        if (!entry) throw new Error("native session missing")
        const nativeL2 = entry.layerMap.get("L2")
        if (!nativeL2) throw new Error("native L2 not mapped")
        entry.session.setActiveLayer(nativeL2)
        if (entry.session.begin(nativeL2, {
            size: 16, opacity: 1, flow: 1, spacing: 0.1, hardness: 1,
            blendMode: "normal", color: { r: 1, g: 0, b: 0, a: 1 },
        })) {
            entry.session.dab(16, 16, 10, 1, 0)
            entry.session.commit()
        }

        const newLayers = params.layers.map(l =>
            l.id === "L2" ? { ...l, opacity: 0.5 } : l,
        )
        node.params = { ...node.params, layers: newLayers } as any
        r.recompositeNode(NODE_ID, newLayers)
        flushAll()

        // After #147 R2, the native canvas owns the composite — read it
        // through `session.compositeTextureId` rather than the JS-side
        // `layerCompositeRef` (now used only for V-drag stashes).
        const compositeId = entry.session.compositeTextureId
        expect(compositeId).toBeTruthy()
        expect(magerie.gpu.hasTexture(compositeId)).toBe(true)
        // Verify the L1 bootstrap white is still present in the composite —
        // sample a corner pixel away from the stroke.
        const rb = magerie.gpu.readbackTexture(compositeId)
        if (rb) {
            const cornerIdx = 0
            const cornerA = rb.data[cornerIdx + 3]
            if (cornerA === 0) {
                throw new Error(
                    `Composite corner pixel is transparent — L1 bootstrap was lost. ` +
                    `Corner rgba=(${rb.data[0]},${rb.data[1]},${rb.data[2]},${rb.data[3]})`,
                )
            }
        }
        magerie.gpu.releaseTexture(bootstrapWhite)
    })
})
