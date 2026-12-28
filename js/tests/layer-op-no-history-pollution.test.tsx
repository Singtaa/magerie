// Regression: layer-op actions emitted via `applyLayerSnapshot` must NOT
// add a parallel history entry to useGraphActions' underlying ActionLog.
//
// #151 Phase 2 routes every layer mutation through `buildLayerOpAction`,
// which is appended directly to the per-Image-node ActionLog scope.
// `useGraphActions` also receives a `layerOp` action (used to update its
// canonical graph state), but if useGraphActions THEN runs that action
// through `history.updateGraph(...)` the way it does for paramChange,
// every undo/redo replay during a scrubber drag re-emits the layerOp
// and grows the log without bound — the scrubber's cursor target moves
// out from under it, and the main thread hangs (rainbow umbrella).
//
// The fix lives in useGraphActions.handleAction: layerOp is short-
// circuited the same way `transient` paramChange is, updating
// `latestGraphRef` + `setGraphQuietly` only. This test pins that.

import React, { useMemo } from "react"
import { describe, test, expect, mountTestHarness } from "./framework"
import { View } from "magerie-react"
import { useGraphActions, createGraphNode } from "../src/node-graph"
import type { Graph, NodeGraphAction } from "../src/node-graph"
import type { Layer } from "../src/node-types/types"

let harnessApi: {
    actionLogSize: () => number
    actionLogScopeSize: (scope: string) => number
    emitLayerOp: (nodeId: string, layers: Layer[], activeLayerId: string | undefined) => void
    canUndo: () => boolean
    getCurrentGraph: () => Graph
} | null = null

function makeImageNode(id: string): import("../src/graph-model").GraphNode {
    return {
        ...createGraphNode({ type: "image", x: 0, y: 0, id }),
        params: {
            canvasWidth: 64,
            canvasHeight: 64,
            layers: [
                { id: "L1", name: "L1", visible: true, opacity: 1, blendMode: "normal", locked: false, alphaLock: false, clippingMask: false },
            ],
            activeLayerId: "L1",
        },
    } as import("../src/graph-model").GraphNode
}

function Harness() {
    const initialGraph = useMemo<Graph>(() => ({
        nodes: [makeImageNode("img1")],
        connections: [],
    }), [])

    const result = useGraphActions(initialGraph)

    harnessApi = {
        actionLogSize: () => result.actionLog.getActions().length,
        actionLogScopeSize: (scope: string) =>
            result.actionLog.getActionsByScope(scope as `node:${string}` | "graph").length,
        emitLayerOp: (nodeId, layers, activeLayerId) => {
            const action: NodeGraphAction = {
                type: "layerOp",
                nodeId,
                layers,
                activeLayerId,
            }
            result.handleAction(action)
        },
        canUndo: () => result.actionLog.getState().canUndo,
        getCurrentGraph: () => result.graph,
    }

    return <View testID="harness" style={{ width: 100, height: 100 }} />
}

describe("#151 Phase 2: layerOp actions don't pollute the ActionLog", () => {
    test("a single layerOp does NOT add a graph-snapshot history entry", () => {
        mountTestHarness(<Harness />)
        if (!harnessApi) throw new Error("harness not mounted")
        const before = harnessApi.actionLogSize()
        const before_canUndo = harnessApi.canUndo()
        expect(before).toBe(0)
        expect(before_canUndo).toBe(false)

        const updated: Layer[] = [{
            id: "L1", name: "L1", visible: false /* toggled */, opacity: 1,
            blendMode: "normal", locked: false, alphaLock: false, clippingMask: false,
        }]
        harnessApi.emitLayerOp("img1", updated, "L1")

        // No graph-snapshot entry should have been appended.
        expect(harnessApi.actionLogSize()).toBe(0)
        expect(harnessApi.canUndo()).toBe(false)
    })

    test("100 successive layerOp emits do NOT grow the ActionLog (scrubber-drag scenario)", () => {
        // Simulates what happens during a scrubber drag: every undo
        // replay of a buildLayerOpAction calls applyLayerSnapshot
        // which emits a layerOp action through useGraphActions. Pre-
        // fix, each emit appended a graph-snapshot history entry,
        // growing the ActionLog by 100 entries and moving the
        // scrubber's cursor target out from under it.
        mountTestHarness(<Harness />)
        if (!harnessApi) throw new Error("harness not mounted")
        expect(harnessApi.actionLogSize()).toBe(0)

        for (let i = 0; i < 100; i++) {
            const opacity = i % 2 === 0 ? 0.5 : 1
            const updated: Layer[] = [{
                id: "L1", name: "L1", visible: true, opacity,
                blendMode: "normal", locked: false, alphaLock: false, clippingMask: false,
            }]
            harnessApi.emitLayerOp("img1", updated, "L1")
        }

        expect(harnessApi.actionLogSize()).toBe(0)
        expect(harnessApi.actionLogScopeSize("node:img1")).toBe(0)
        expect(harnessApi.canUndo()).toBe(false)
    })

    test("layerOp does update the canonical graph state (so .mage serialization sees the new layers)", () => {
        mountTestHarness(<Harness />)
        if (!harnessApi) throw new Error("harness not mounted")

        const updated: Layer[] = [{
            id: "L1", name: "Renamed", visible: false, opacity: 0.3,
            blendMode: "multiply", locked: true, alphaLock: false, clippingMask: false,
        }]
        harnessApi.emitLayerOp("img1", updated, "L1")

        const graph = harnessApi.getCurrentGraph()
        const node = graph.nodes.find(n => n.id === "img1")
        expect(node).not.toBe(undefined)
        const params = node?.params as { layers?: Layer[]; activeLayerId?: string }
        expect(params.layers?.[0].name).toBe("Renamed")
        expect(params.layers?.[0].visible).toBe(false)
        expect(params.layers?.[0].opacity).toBe(0.3)
        expect(params.activeLayerId).toBe("L1")
    })
})
