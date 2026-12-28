// Image-on-Image Alt-Drop Composite Tests
//
// Alt+drag an image node onto another image's body (or a Layers popover row)
// composites the source onto the target's chosen layer, centered at the
// source's natural size. Builds on the existing alt-drop-filter machinery —
// shares the hit-test pass, drop-target glow, and instance-drag gesture.
//
// What's pinned here:
//   1. Action wiring: a compositeImage-shaped buildLayerOpAction lands in
//      `node:<id>` scope (pixel mutation = paint history), not `graph`
//      scope (which is reserved for filter add/remove). Same shape my
//      handleLayerAction case uses.
//   2. Idempotent no-op side effects: apply()/revert() under a null-GPU
//      / null-canvas environment must NOT throw — the side effects guard
//      every native call so tests without a real pipeline are safe.
//   3. End-to-end gesture: alt+drag image B onto image A consumes the
//      gesture (no `addNode` instance created). Without a playbackStore
//      the pre-flight bails and no layerOp is emitted either — but the
//      gesture path is taken, which is the regression-prone wiring.
//   4. Self-drag fall-through: alt+drag image A onto its own body is
//      excluded from the hit-test, so the gesture falls through to
//      normal instance creation (matches subgraph alt+drag behavior).

import React, { useCallback, useMemo, useRef } from "react"
import {
    describe,
    test,
    expect,
    beforeEach,
    mountTestHarness,
    advanceFrames,
    pointerSequence,
    gesture,
} from "./framework"
import { View } from "magerie-react"
import { usePainting } from "../src/node-graph/hooks"
import { ActionLog } from "../src/actions"
import { createGraphNode } from "../src/node-graph"
import type { Graph, GraphNode, Connection, NodeGraphAction } from "../src/node-graph"
import type { Layer } from "../src/node-types/types"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import type { UsePaintingResult } from "../src/node-graph/hooks/types"

// Unit-level harness — exercises buildLayerOpAction directly

const NODE_ID = "img-target"
const SOURCE_NODE_ID = "img-source"
const CANVAS_W = 32
const CANVAS_H = 32
const LAYER_ID = "L1"

function makeLayer(overrides: Partial<Layer> = {}): Layer {
    return {
        id: LAYER_ID, name: "Layer 1",
        visible: true, opacity: 1, blendMode: "normal",
        locked: false, alphaLock: false, clippingMask: false,
        ...overrides,
    }
}

function makeImageNode(id: string, layers: Layer[]): GraphNode {
    return {
        id, type: "image",
        x: 0, y: 0, width: 256, height: 256,
        params: {
            canvasWidth: CANVAS_W,
            canvasHeight: CANVAS_H,
            layers,
            activeLayerId: layers[0]?.id ?? "",
        },
    } as unknown as GraphNode
}

interface UnitHarnessAPI {
    painting: () => UsePaintingResult
    actionLog: () => ActionLog
}

let unitApi: UnitHarnessAPI | null = null

function UnitHarness({ initialLayers }: { initialLayers: Layer[] }) {
    const latestNodesRef = useRef<GraphNode[]>([makeImageNode(NODE_ID, initialLayers)])
    const latestConnectionsRef = useRef<Connection[]>([])
    const actionLog = useMemo(() => new ActionLog(), [])
    const handleParamChange = useCallback(() => {}, [])
    const screenToWorld = useCallback((x: number, y: number) => ({ x, y }), [])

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

    painting.getOrCreateBrushEngine(NODE_ID, undefined, CANVAS_W, CANVAS_H)

    unitApi = {
        painting: () => painting,
        actionLog: () => actionLog,
    }

    return <View testID="root" />
}

// E2E harness — full NodeGraph mount, drives alt+drag through pointer events

function createTwoImageGraph(): Graph {
    // Place the two image nodes far apart so an alt+drag between them
    // crosses the gap and the body hit-test on the target fires.
    const imgA = createGraphNode({
        type: "image",
        x: 100, y: 100,
        id: "img-a",
        label: "A",
    })
    const imgB = createGraphNode({
        type: "image",
        x: 600, y: 100,
        id: "img-b",
        label: "B",
    })
    return { nodes: [imgA, imgB], connections: [] }
}

let capturedActions: NodeGraphAction[] = []

function E2EApp({ graph }: { graph: Graph }) {
    const handleAction = React.useCallback((action: NodeGraphAction) => {
        capturedActions.push(action)
    }, [])
    return (
        <NodeGraphTestWrapper
            initialGraph={graph}
            onAction={handleAction}
        />
    )
}

/** Drive an alt+drag from one node's title strip to a screen point.
 *  startY = rect.y + 4 lands above port children — same offset the
 *  existing alt+drag tests use to avoid the port-share button. */
function altDragNodeTo(sourceTestId: string, targetTestId: string, steps = 5) {
    const src = magerie.findElementByTestId(sourceTestId)
    const dst = magerie.findElementByTestId(targetTestId)
    if (!src) throw new Error(`${sourceTestId} not found`)
    if (!dst) throw new Error(`${targetTestId} not found`)
    const sr = src.getScreenRect()
    const dr = dst.getScreenRect()
    const startX = sr.x + sr.width / 2
    const startY = sr.y + 4
    const endX = dr.x + dr.width / 2
    const endY = dr.y + dr.height / 2

    gesture({ modifiers: magerie.Modifier.Alt }).down(startX, startY).moveTo(endX, endY, { steps }).up().run()
}

// Tests

describe("compositeImage action wiring", () => {
    test("buildLayerOpAction with default scope routes to node:<id> (paint history, not graph)", () => {
        unitApi = null
        mountTestHarness(<UnitHarness initialLayers={[makeLayer()]} />)
        if (!unitApi) throw new Error("unit harness not mounted")

        // Mirror the shape my compositeImage case in NodeGraph.tsx builds:
        // beforeLayers === afterLayers (no layer-prop change), no scope
        // override (default = node:<id>), side effects are no-ops in this
        // GPU-less harness.
        const before = [makeLayer()]
        const op = unitApi.painting().buildLayerOpAction({
            rawNodeId: NODE_ID,
            label: "Composite image",
            beforeLayers: before,
            beforeActiveId: LAYER_ID,
            afterLayers: before,
            afterActiveId: LAYER_ID,
            forwardSideEffect: () => {},
            revertSideEffect: () => {},
        })
        expect(op.scope).toBe(`node:${NODE_ID}`)

        op.apply()
        unitApi.actionLog().append(op)

        const log = unitApi.actionLog()
        expect(log.getActionsByScope(`node:${NODE_ID}`).length).toBe(1)
        expect(log.getActionsByScope("graph").length).toBe(0)
    })

    test("apply/revert with no-op side effects do not throw under null GPU/canvas", () => {
        unitApi = null
        mountTestHarness(<UnitHarness initialLayers={[makeLayer()]} />)
        if (!unitApi) throw new Error("unit harness not mounted")

        const before = [makeLayer()]
        const op = unitApi.painting().buildLayerOpAction({
            rawNodeId: NODE_ID,
            label: "Composite image",
            beforeLayers: before,
            beforeActiveId: LAYER_ID,
            afterLayers: before,
            afterActiveId: LAYER_ID,
            forwardSideEffect: () => {
                // Production case guards every magerie.gpu / magerie.canvas
                // call with hasTexture + null checks. Tests without a real
                // pipeline still exercise the action machinery.
            },
            revertSideEffect: () => {},
        })

        expect(() => op.apply()).not.toThrow()
        expect(() => op.revert()).not.toThrow()
        expect(() => op.apply()).not.toThrow()
    })
})

describe("alt+drag image-on-image gesture", () => {
    beforeEach(() => {
        capturedActions = []
    })

    test("alt+drag image B onto image A consumes the gesture (no addNode emitted)", () => {
        // Pre-flight in handleLayerAction bails when source has no output
        // texture (no playbackStore in this harness), so no layerOp is
        // emitted either — but the drop-target branch is what consumes
        // the gesture. If we incorrectly fell through to instance
        // creation, an `addNode` action would land here.
        const graph = createTwoImageGraph()
        mountTestHarness(<E2EApp graph={graph} />)
        advanceFrames(2)

        altDragNodeTo("node-img-b", "node-img-a")

        const addNodes = capturedActions.filter(a => a.type === "addNode")
        expect(addNodes.length).toBe(0)
    })

    test("alt+drag image A onto its own body falls through to instance creation", () => {
        // Self-drag is excluded from the hit-test (sourceCanonicalId
        // guard), so no compositeImage fires. The else branch runs if
        // the drag distance > 5px — produces an `addNode` instance.
        const graph = createTwoImageGraph()
        mountTestHarness(<E2EApp graph={graph} />)
        advanceFrames(2)

        // Drag image A by ~200px to the right — landing within A's
        // own body would normally drop on A's body, but the hit-test
        // excludes A itself. Falls through to instance creation.
        const el = magerie.findElementByTestId("node-img-a")
        if (!el) throw new Error("node-img-a not found")
        const rect = el.getScreenRect()
        const startX = rect.x + rect.width / 2
        const startY = rect.y + 4
        const steps = 5
        pointerSequence([{ type: "down", x: startX, y: startY, modifiers: magerie.Modifier.Alt }], { flush: "none" })
        for (let i = 1; i <= steps; i++) {
            const t = i / steps
            pointerSequence([{ type: "move", x: startX + 200 * t, y: startY, modifiers: magerie.Modifier.Alt }], { flush: "none" })
        }
        pointerSequence([{ type: "up", x: startX + 200, y: startY, modifiers: magerie.Modifier.Alt }])

        // Self-drag fell through to instance creation.
        const addNodes = capturedActions.filter(a => a.type === "addNode")
        expect(addNodes.length).toBe(1)
        const node = (addNodes[0] as { type: "addNode"; node: GraphNode }).node
        expect(node.instanceOf).toBe("img-a")
    })

    test("alt+drag image B onto empty space creates an instance (normal alt+drag still works)", () => {
        const graph = createTwoImageGraph()
        mountTestHarness(<E2EApp graph={graph} />)
        advanceFrames(2)

        // Drag B to a point in empty space (below both nodes, no body
        // under the cursor).
        const el = magerie.findElementByTestId("node-img-b")
        if (!el) throw new Error("node-img-b not found")
        const rect = el.getScreenRect()
        const startX = rect.x + rect.width / 2
        const startY = rect.y + 4
        const steps = 5
        // Drop position: below both nodes, no hit-test target.
        const dx = 0
        const dy = 500
        pointerSequence([{ type: "down", x: startX, y: startY, modifiers: magerie.Modifier.Alt }], { flush: "none" })
        for (let i = 1; i <= steps; i++) {
            const t = i / steps
            pointerSequence([{ type: "move", x: startX + dx * t, y: startY + dy * t, modifiers: magerie.Modifier.Alt }], { flush: "none" })
        }
        pointerSequence([{ type: "up", x: startX + dx, y: startY + dy, modifiers: magerie.Modifier.Alt }])

        const addNodes = capturedActions.filter(a => a.type === "addNode")
        expect(addNodes.length).toBe(1)
        const node = (addNodes[0] as { type: "addNode"; node: GraphNode }).node
        expect(node.instanceOf).toBe("img-b")
        expect(node.type).toBe("image")
    })
})
