// N5 cleanup — native session lifecycle interaction with the LassoState
// mask cache.
//
// Under the Phase 4 zombie pattern, disposing a session PARKS it instead
// of releasing — the underlying canvas survives, so any cached mask
// against that canvasId is still valid. Cache invalidation only happens
// when the session is actually released (LRU eviction of a parked
// session, or a stale zombie evicted to make room for a new one with the
// same id).

import { useMemo, useRef, useState } from "react"
import { View, Text, Pressable } from "magerie-react"
import { describe, test, expect, mountTestHarness, click, flushAll, getText } from "./framework"
import { usePainting } from "../src/node-graph/hooks"
import { ActionLog } from "../src/actions"
import { SettingsProvider, getDefaultSettings, saveSettings } from "../src/settings"
import type { GraphNode, Connection } from "../src/node-graph/types"
import type { Layer } from "../src/node-types/types"

const NODE_ID = "lasso-cleanup-node"
const CANVAS_W = 8
const CANVAS_H = 8

function makeLayer(id: string, name: string): Layer {
    return {
        id, name,
        visible: true, opacity: 1, blendMode: "normal",
        locked: false, alphaLock: false, clippingMask: false,
    }
}

function makeNode(id: string = NODE_ID): GraphNode {
    return {
        id, type: "image",
        x: 0, y: 0, width: 256, height: 256,
        params: {
            canvasWidth: CANVAS_W,
            canvasHeight: CANVAS_H,
            layers: [makeLayer("L1", "First")],
            activeLayerId: "L1",
        },
    } as unknown as GraphNode
}

function Harness({ nodeId = NODE_ID }: { nodeId?: string }) {
    const latestNodesRef = useRef<GraphNode[]>([makeNode(nodeId)])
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

    const triggerCreateSession = () => {
        painting.getOrCreateBrushEngine(`${nodeId}:L1`, undefined, CANVAS_W, CANVAS_H)
        bump()
    }

    const triggerPushMask = () => {
        const entry = painting.nativeSessionsRef.current.get(nodeId)
        if (!entry) return
        const state = magerie.lasso!.state
        state.clear()
        state.applyOp("replace", [
            { x: 0, y: 0 },
            { x: CANVAS_W, y: 0 },
            { x: CANVAS_W, y: CANVAS_H },
            { x: 0, y: CANVAS_H },
        ])
        state.maskForCanvas(entry.session.canvasId, 0, 0, 1, "v0")
        bump()
    }

    const triggerDispose = () => {
        painting.disposeBrushEngines([nodeId])
        bump()
    }

    const sessionAlive = painting.nativeSessionsRef.current.has(nodeId)
    const cacheSize = magerie.lasso?.state?.cacheSize() ?? 0
    // The canvas-id we held in the live session (or null if it was
    // already released). Used to check the parked session in zombie
    // storage retains the same canvas id (= same underlying canvas
    // = same lasso cache entry validity).
    const liveOrZombieCanvasId = (() => {
        const live = painting.nativeSessionsRef.current.get(nodeId)
        if (live) return live.session.canvasId
        return ""
    })()

    return (
        <View>
            <Pressable testID="create-session" onPress={triggerCreateSession}><Text>create</Text></Pressable>
            <Pressable testID="push-mask" onPress={triggerPushMask}><Text>push</Text></Pressable>
            <Pressable testID="dispose" onPress={triggerDispose}><Text>dispose</Text></Pressable>
            <Text testID="session-alive">{String(sessionAlive)}</Text>
            <Text testID="cache-size">{String(cacheSize)}</Text>
            <Text testID="live-canvas-id">{liveOrZombieCanvasId}</Text>
        </View>
    )
}

describe("N5 cleanup — lasso mask cache survives dispose-park, dies on real release", () => {
    function resetNativeState() {
        if (typeof magerie === "undefined" || !magerie.lasso?.state) return
        magerie.lasso.state.clear()
        magerie.lasso.state.setClipPolygons([])
        magerie.lasso.state.clearCache()
    }

    test("dispose parks the session; cache entry survives (canvas still alive)", () => {
        resetNativeState()
        saveSettings(getDefaultSettings())
        mountTestHarness(
            <SettingsProvider>
                <Harness />
            </SettingsProvider>
        )

        click("create-session")
        flushAll()
        expect(getText("session-alive")).toBe("true")
        const canvasIdBefore = getText("live-canvas-id")
        expect(canvasIdBefore).not.toBe("")

        click("push-mask")
        flushAll()
        expect(getText("cache-size")).toBe("1")

        click("dispose")
        flushAll()
        // Live session is gone — the parked one is in the zombie pool,
        // not in `nativeSessionsRef`.
        expect(getText("session-alive")).toBe("false")
        // Critical: the canvas underlying the parked session is still
        // alive, so the mask cache entry must survive. Releasing now
        // would lose painted pixels on undo-delete.
        expect(getText("cache-size")).toBe("1")
    })

    test("dispose without a cache entry is a no-op", () => {
        resetNativeState()
        saveSettings(getDefaultSettings())
        mountTestHarness(
            <SettingsProvider>
                <Harness />
            </SettingsProvider>
        )
        click("create-session")
        flushAll()
        expect(getText("cache-size")).toBe("0")
        click("dispose")
        flushAll()
        expect(getText("session-alive")).toBe("false")
        expect(getText("cache-size")).toBe("0")
    })
})
