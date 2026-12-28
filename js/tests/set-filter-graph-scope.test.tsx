// setFilter routing: filter add/remove is a graph-level concern, not a
// per-Image-node paint-history event. The buildLayerOpAction for setFilter
// passes `scope: "graph"` so:
//   • Cmd+Z (global undo) reverts the filter assignment.
//   • The per-Image-node scrubber slider (which counts `node:<id>` scope
//     entries) ignores it.
//
// This pins:
//   1. buildLayerOpAction({ scope: "graph" }) creates an Action with
//      scope = "graph" (not the default `node:<id>`).
//   2. After append + apply, the entry lives in `graph` scope, not
//      `node:img1` scope.
//   3. actionLog.undo() reverts the layers param to the pre-filter state
//      (proves Cmd+Z still works for filter add/remove).
//   4. Default scope (no override) still goes to `node:<id>` — the
//      override is opt-in, every other layer op is unaffected.

import React, { useCallback, useMemo, useRef } from "react"
import { describe, test, expect, mountTestHarness } from "./framework"
import { View } from "magerie-react"
import { usePainting } from "../src/node-graph/hooks"
import { ActionLog } from "../src/actions"
import type { GraphNode, Connection } from "../src/node-graph/types"
import type { Layer } from "../src/node-types/types"
import type { UsePaintingResult } from "../src/node-graph/hooks/types"

const NODE_ID = "img1"
const CANVAS_W = 32
const CANVAS_H = 32
const LAYER_ID = "L1"
const FILTER_NODE_ID = "filter-blur-1"

function makeLayer(overrides: Partial<Layer> = {}): Layer {
    return {
        id: LAYER_ID, name: "Layer 1",
        visible: true, opacity: 1, blendMode: "normal",
        locked: false, alphaLock: false, clippingMask: false,
        ...overrides,
    }
}

function makeNode(layers: Layer[]): GraphNode {
    return {
        id: NODE_ID, type: "image",
        x: 0, y: 0, width: 256, height: 256,
        params: {
            canvasWidth: CANVAS_W,
            canvasHeight: CANVAS_H,
            layers,
            activeLayerId: layers[0]?.id ?? "",
        },
    } as unknown as GraphNode
}

interface HarnessAPI {
    painting: () => UsePaintingResult
    actionLog: () => ActionLog
    currentLayers: () => Layer[]
}

let api: HarnessAPI | null = null

function Harness({ initialLayers }: { initialLayers: Layer[] }) {
    const latestNodesRef = useRef<GraphNode[]>([makeNode(initialLayers)])
    const latestConnectionsRef = useRef<Connection[]>([])
    const actionLog = useMemo(() => new ActionLog(), [])
    const handleParamChange = useCallback(() => {}, [])
    const screenToWorld = useCallback((x: number, y: number) => ({ x, y }), [])

    // applyLayerSnapshot mirrors NodeGraph: updates latestNodesRef AND
    // would emit a layerOp upstream (here we just keep the ref in sync —
    // there's no parent useGraphActions in this harness).
    const applyLayerSnapshot = useCallback((
        nodeId: string,
        layers: ReadonlyArray<Layer>,
        activeLayerId: string | undefined,
    ) => {
        latestNodesRef.current = latestNodesRef.current.map(n =>
            n.id === nodeId
                ? {
                    ...n,
                    params: {
                        ...n.params,
                        layers: [...layers],
                        activeLayerId,
                    },
                } as GraphNode
                : n,
        )
    }, [])

    const painting = usePainting({
        latestNodesRef,
        latestConnectionsRef,
        docContext: null,
        screenToWorld,
        handleParamChange,
        applyLayerSnapshot,
        actionLog,
    })

    // Pre-create the native session so layer ops have something to sync.
    painting.getOrCreateBrushEngine(NODE_ID, undefined, CANVAS_W, CANVAS_H)

    api = {
        painting: () => painting,
        actionLog: () => actionLog,
        currentLayers: () =>
            (latestNodesRef.current[0].params as { layers: Layer[] }).layers,
    }

    return <View testID="root" />
}

describe("setFilter graph-scope routing", () => {
    test("buildLayerOpAction with scope='graph' lands in graph scope, not node:<id>", () => {
        api = null
        mountTestHarness(<Harness initialLayers={[makeLayer()]} />)
        if (!api) throw new Error("harness not mounted")

        const before = api.currentLayers()
        const after = before.map(l =>
            l.id === LAYER_ID ? { ...l, filterNodeId: FILTER_NODE_ID } : l,
        )

        const op = api.painting().buildLayerOpAction({
            rawNodeId: NODE_ID,
            label: "Set filter",
            beforeLayers: before,
            beforeActiveId: LAYER_ID,
            afterLayers: after,
            afterActiveId: LAYER_ID,
            scope: "graph",
        })
        expect(op.scope).toBe("graph")

        op.apply()
        api.actionLog().append(op)

        // The entry must land in graph scope, NOT node:<id> scope.
        const log = api.actionLog()
        expect(log.getActionsByScope("graph").length).toBe(1)
        expect(log.getActionsByScope(`node:${NODE_ID}`).length).toBe(0)
    })

    test("default scope (no override) still routes to node:<id> — unrelated layer ops unchanged", () => {
        api = null
        mountTestHarness(<Harness initialLayers={[makeLayer()]} />)
        if (!api) throw new Error("harness not mounted")

        const before = api.currentLayers()
        const after = before.map(l =>
            l.id === LAYER_ID ? { ...l, opacity: 0.5 } : l,
        )
        const op = api.painting().buildLayerOpAction({
            rawNodeId: NODE_ID,
            label: "Set opacity",
            beforeLayers: before,
            beforeActiveId: LAYER_ID,
            afterLayers: after,
            afterActiveId: LAYER_ID,
            // no scope arg
        })
        expect(op.scope).toBe(`node:${NODE_ID}`)

        op.apply()
        api.actionLog().append(op)

        const log = api.actionLog()
        expect(log.getActionsByScope("graph").length).toBe(0)
        expect(log.getActionsByScope(`node:${NODE_ID}`).length).toBe(1)
    })

    test("global undo reverts a graph-scope filter add (Cmd+Z works)", () => {
        api = null
        mountTestHarness(<Harness initialLayers={[makeLayer()]} />)
        if (!api) throw new Error("harness not mounted")

        const before = api.currentLayers()
        expect(before[0].filterNodeId).toBe(undefined)

        const after = before.map(l =>
            l.id === LAYER_ID ? { ...l, filterNodeId: FILTER_NODE_ID } : l,
        )
        const op = api.painting().buildLayerOpAction({
            rawNodeId: NODE_ID,
            label: "Set filter",
            beforeLayers: before,
            beforeActiveId: LAYER_ID,
            afterLayers: after,
            afterActiveId: LAYER_ID,
            scope: "graph",
        })
        op.apply()
        api.actionLog().append(op)

        // Filter assigned.
        expect(api.currentLayers()[0].filterNodeId).toBe(FILTER_NODE_ID)

        // Global undo reverts.
        const undone = api.actionLog().undo()
        expect(undone).not.toBe(null)
        expect(api.currentLayers()[0].filterNodeId).toBe(undefined)

        // Redo reapplies.
        const redone = api.actionLog().redo()
        expect(redone).not.toBe(null)
        expect(api.currentLayers()[0].filterNodeId).toBe(FILTER_NODE_ID)
    })

    test("per-node scrubber length is unaffected by interleaved filter ops", () => {
        // Simulates: paint (or any node-scope op) → setFilter → paint.
        // The scrubber slider (length = node:<id> scope count) should
        // see only the two non-filter ops, not three.
        api = null
        mountTestHarness(<Harness initialLayers={[makeLayer()]} />)
        if (!api) throw new Error("harness not mounted")

        const log = api.actionLog()
        const painting = api.painting()

        // First node-scope op: toggle visibility.
        {
            const before = api.currentLayers()
            const after = before.map(l =>
                l.id === LAYER_ID ? { ...l, visible: false } : l,
            )
            const op = painting.buildLayerOpAction({
                rawNodeId: NODE_ID,
                label: "Toggle visibility",
                beforeLayers: before,
                beforeActiveId: LAYER_ID,
                afterLayers: after,
                afterActiveId: LAYER_ID,
            })
            op.apply()
            log.append(op)
        }

        // Interleaved graph-scope filter op.
        {
            const before = api.currentLayers()
            const after = before.map(l =>
                l.id === LAYER_ID ? { ...l, filterNodeId: FILTER_NODE_ID } : l,
            )
            const op = painting.buildLayerOpAction({
                rawNodeId: NODE_ID,
                label: "Set filter",
                beforeLayers: before,
                beforeActiveId: LAYER_ID,
                afterLayers: after,
                afterActiveId: LAYER_ID,
                scope: "graph",
            })
            op.apply()
            log.append(op)
        }

        // Second node-scope op: toggle visibility again.
        {
            const before = api.currentLayers()
            const after = before.map(l =>
                l.id === LAYER_ID ? { ...l, visible: true } : l,
            )
            const op = painting.buildLayerOpAction({
                rawNodeId: NODE_ID,
                label: "Toggle visibility",
                beforeLayers: before,
                beforeActiveId: LAYER_ID,
                afterLayers: after,
                afterActiveId: LAYER_ID,
            })
            op.apply()
            log.append(op)
        }

        // Per-node scrubber sees exactly the two node-scope ops.
        expect(log.getActionsByScope(`node:${NODE_ID}`).length).toBe(2)
        // Graph-scope sees the filter op.
        expect(log.getActionsByScope("graph").length).toBe(1)
        // Global cursor is at the end of all three.
        expect(log.getActions().length).toBe(3)
    })
})
