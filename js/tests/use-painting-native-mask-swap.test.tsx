// N5 production — getOrBuildLassoMask routes through native maskForCanvas
// when the feature flag is on AND the node has no rotation AND a live
// native session exists. Falls back to the JS rasterizer otherwise.
//
// Proof points:
// - Native path: LassoState mask cache grows by 1 per (canvasId, version,
//   transformHash) tuple; the returned texture id is non-empty.
// - Fallback: rotated nodes / sessionless nodes / flag-off path still
//   produce a valid mask via the JS path.

import { useMemo, useRef, useState } from "react"
import { View, Text, Pressable } from "magerie-react"
import { describe, test, expect, mountTestHarness, click, flushAll, getText } from "./framework"
import { usePainting } from "../src/node-graph/hooks"
import { ActionLog } from "../src/actions"
import { SettingsProvider, getDefaultSettings, saveSettings } from "../src/settings"
import type { GraphNode, Connection } from "../src/node-graph/types"
import type { Layer } from "../src/node-types/types"
import type { Selection, SelectionOp, Vec2 } from "../src/lasso/types"

const CANVAS_W = 16
const CANVAS_H = 16

function makeLayer(id: string, name: string): Layer {
    return {
        id, name,
        visible: true, opacity: 1, blendMode: "normal",
        locked: false, alphaLock: false, clippingMask: false,
    }
}

function makeNode(id: string, opts: { rotation?: number } = {}): GraphNode {
    return {
        id, type: "image",
        x: 0, y: 0, width: 256, height: 256,
        rotation: opts.rotation,
        params: {
            canvasWidth: CANVAS_W,
            canvasHeight: CANVAS_H,
            layers: [makeLayer("L1", "First")],
            activeLayerId: "L1",
        },
    } as unknown as GraphNode
}

// World-space lasso ops aligned to one Image node's canvas extent.
// Node at (0,0) with display 256×256 + canvas 16×16: contain transform
// gives offset (120, 120) (256-16)/2 + scale 1.0 (capped). So canvas
// pixel (0,0) is at world (120, 120) and the canvas occupies the world
// box (120,120) → (136,136).
const SEL_OPS: SelectionOp[] = [{
    type: "replace",
    polygon: [
        { x: 120, y: 120 },
        { x: 136, y: 120 },
        { x: 136, y: 136 },
        { x: 120, y: 136 },
    ],
}]
const CLIP_POLYS: Vec2[][] = [SEL_OPS[0].polygon]

function setupLassoState(version: number = 1): Selection {
    const state = magerie.lasso!.state
    state.clear()
    state.clearCache()
    state.setClipPolygons(CLIP_POLYS)
    for (const op of SEL_OPS) {
        state.applyOp(op.type, op.polygon)
    }
    return { ops: SEL_OPS, version }
}

function Harness({ nodeId, rotation }: { nodeId: string; rotation?: number }) {
    const latestNodesRef = useRef<GraphNode[]>([makeNode(nodeId, { rotation })])
    const latestConnectionsRef = useRef<Connection[]>([])
    const actionLog = useMemo(() => new ActionLog(), [])
    const painting = usePainting({
        latestNodesRef,
        latestConnectionsRef,
        docContext: null,
        screenToWorld: (x: number, y: number) => ({ x, y }),
        handleParamChange: () => { /* no-op */ },
        actionLog,
    })

    const [, setTick] = useState(0)
    const bump = () => setTick(t => t + 1)
    const [maskResult, setMaskResult] = useState<{ kind: "empty" | "null" | "id"; value: string }>({ kind: "empty", value: "" })

    const createSession = () => {
        painting.getOrCreateBrushEngine(`${nodeId}:L1`, undefined, CANVAS_W, CANVAS_H)
        bump()
    }

    const queryMask = () => {
        const node = latestNodesRef.current.find(n => n.id === nodeId)!
        const sel = setupLassoState()
        const id = painting.getOrBuildLassoMask(node, sel, CANVAS_W, CANVAS_H)
        if (id === null) setMaskResult({ kind: "null", value: "" })
        else if (id === "") setMaskResult({ kind: "empty", value: "" })
        else setMaskResult({ kind: "id", value: id })
        bump()
    }

    // Query the mask with a known selection but BEFORE setting up lasso
    // state (selection.version mismatch) — useful for asserting the JS
    // path runs when native fails.
    const queryMaskJSPath = () => {
        const node = latestNodesRef.current.find(n => n.id === nodeId)!
        // Don't push to native lasso state; reset cache so we measure
        // the native side fresh. JS path builds its own clip mask from
        // the local Selection object.
        magerie.lasso?.state?.clear()
        magerie.lasso?.state?.clearCache()
        const sel: Selection = { ops: SEL_OPS, version: 42 }
        const id = painting.getOrBuildLassoMask(node, sel, CANVAS_W, CANVAS_H)
        if (id === null) setMaskResult({ kind: "null", value: "" })
        else if (id === "") setMaskResult({ kind: "empty", value: "" })
        else setMaskResult({ kind: "id", value: id })
        bump()
    }

    const cacheSize = magerie.lasso?.state?.cacheSize() ?? 0

    return (
        <View>
            <Pressable testID="create-session" onPress={createSession}><Text>create</Text></Pressable>
            <Pressable testID="query-mask" onPress={queryMask}><Text>query</Text></Pressable>
            <Pressable testID="query-mask-js" onPress={queryMaskJSPath}><Text>queryJS</Text></Pressable>
            <Text testID="mask-kind">{maskResult.kind}</Text>
            <Text testID="cache-size">{String(cacheSize)}</Text>
        </View>
    )
}

describe("N5 production — getOrBuildLassoMask native vs JS path", () => {
    function resetNativeState() {
        if (typeof magerie === "undefined" || !magerie.lasso?.state) return
        magerie.lasso.state.clear()
        magerie.lasso.state.setClipPolygons([])
        magerie.lasso.state.clearCache()
    }

    test("flag on + session exists + no rotation → native path (cache grows)", () => {
        resetNativeState()
        saveSettings(getDefaultSettings())
        mountTestHarness(
            <SettingsProvider>
                <Harness nodeId="A" />
            </SettingsProvider>
        )
        click("create-session")
        flushAll()
        expect(getText("cache-size")).toBe("0")
        click("query-mask")
        flushAll()
        // Cache should have one entry — proof that maskForCanvas ran.
        expect(getText("cache-size")).toBe("1")
        expect(getText("mask-kind")).toBe("id")
    })

    test("flag on + no session yet → fallback to JS path (cache stays empty)", () => {
        resetNativeState()
        saveSettings(getDefaultSettings())
        mountTestHarness(
            <SettingsProvider>
                <Harness nodeId="A" />
            </SettingsProvider>
        )
        // NO create-session. JS path should run.
        click("query-mask")
        flushAll()
        // Native cache stays at 0 — proof that maskForCanvas did NOT run.
        expect(getText("cache-size")).toBe("0")
        expect(getText("mask-kind")).toBe("id")
    })

    test("rotated node → fallback to JS path even with session", () => {
        resetNativeState()
        saveSettings(getDefaultSettings())
        mountTestHarness(
            <SettingsProvider>
                <Harness nodeId="A" rotation={Math.PI / 4} />
            </SettingsProvider>
        )
        click("create-session")
        click("query-mask")
        flushAll()
        // Rotation breaks native rasterizer's axis-aligned assumption —
        // must skip to JS. Native cache stays empty.
        expect(getText("cache-size")).toBe("0")
        expect(getText("mask-kind")).toBe("id")
    })

    test("repeated native calls hit the cache (size stays at 1)", () => {
        resetNativeState()
        saveSettings(getDefaultSettings())
        mountTestHarness(
            <SettingsProvider>
                <Harness nodeId="A" />
            </SettingsProvider>
        )
        click("create-session")
        click("query-mask")
        flushAll()
        expect(getText("cache-size")).toBe("1")
        click("query-mask")
        click("query-mask")
        flushAll()
        // Same (canvasId, version, transformHash) → cache hits, no growth.
        expect(getText("cache-size")).toBe("1")
    })
})
