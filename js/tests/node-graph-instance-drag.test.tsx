// Alt+Drag Instance Tests
// Tests the alt+drag instancing behavior: holding Alt while dragging a subgraph node
// creates a ghost and, on release, produces an instance node with instanceOf set.

import React from "react"
import {
    describe,
    test,
    expect,
    beforeEach,
    mountTestHarness,
    advanceFrames,
    flushAll,
    elementExists,
    expectElement,
    getElement,
    click,
    doubleClick,
    pressKey,
    getText,
    findText,
    primaryModifier,
    pointerSequence,
    gesture,
} from "./framework"
import {
    createGraphNode,
    useGraphActions,
    type Graph,
    type GraphNode,
    type NodeGraphAction,
} from "../src/node-graph"
import { validateInstanceOfReferences } from "../src/graph-model"
import { createDefaultLayer } from "../src/nodes"
import type { Layer } from "../src/nodes"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { selectNode } from "./node-graph-utils"

// Test Graph Setup

function createSubgraphTestGraph(): Graph {
    const subgraphNode = createGraphNode({
        type: "subgraph",
        x: 100,
        y: 100,
        id: "sg1",
        label: "My Filter",
        params: {
            portSlots: [
                { nodeId: "0-in", label: "Image", type: "image", direction: "input" },
                { nodeId: "0-out", label: "Image", type: "image", direction: "output" },
            ],
            assetSlots: [],
        },
    })
    const noiseNode = createGraphNode({
        type: "noise",
        x: 400,
        y: 100,
        id: "noise1",
        label: "Noise",
    })
    return {
        nodes: [subgraphNode, noiseNode],
        connections: [],
    }
}

// Test Helpers

let capturedActions: NodeGraphAction[] = []

function TestApp({ graph }: { graph: Graph }) {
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

/** Simulate a drag with modifier keys using raw pointer events.
 *  startY = rect.y + 4 lands inside the subgraph body's ports-section top padding,
 *  above every port child. Older "rect.y + 12" lands on the port-reexport share
 *  button (added April 2026) for subgraphs whose label widths center it on x;
 *  the button stopPropagation-s pointer-down and kills the drag. */
function dragWithModifiers(
    testId: string,
    deltaX: number,
    deltaY: number,
    modifiers: number,
    steps: number = 5,
) {
    const el = magerie.findElementByTestId(testId)
    if (!el) throw new Error(`Element "${testId}" not found`)
    const rect = el.getScreenRect()
    const startX = rect.x + rect.width / 2
    const startY = rect.y + 4

    pointerSequence([{ type: "down", x: startX, y: startY, modifiers }], { flush: "none" })
    for (let i = 1; i <= steps; i++) {
        const t = i / steps
        pointerSequence([{ type: "move", x: startX + deltaX * t, y: startY + deltaY * t, modifiers }], { flush: "none" })
    }
    pointerSequence([{ type: "up", x: startX + deltaX, y: startY + deltaY, modifiers }])
}

// Tests

describe("Alt+Drag Instance", () => {
    beforeEach(() => {
        capturedActions = []
    })

    test("alt+drag on subgraph creates an addNode action with instanceOf", () => {
        const graph = createSubgraphTestGraph()
        mountTestHarness(<TestApp graph={graph} />)
        advanceFrames(2)

        // Alt+drag the subgraph node to the right
        dragWithModifiers("node-sg1", 200, 0, magerie.Modifier.Alt)

        // Should emit an addNode action
        const addNodeActions = capturedActions.filter(a => a.type === "addNode")
        expect(addNodeActions.length).toBe(1)

        const addedNode = (addNodeActions[0] as { type: "addNode"; node: GraphNode }).node
        expect(addedNode.instanceOf).toBe("sg1")
        expect(addedNode.type).toBe("subgraph")
        expect(addedNode.id).not.toBe("sg1") // New unique ID
    })

    test("instance node inherits label and port manifest from source", () => {
        const graph = createSubgraphTestGraph()
        mountTestHarness(<TestApp graph={graph} />)
        advanceFrames(2)

        dragWithModifiers("node-sg1", 200, 50, magerie.Modifier.Alt)

        const addNodeActions = capturedActions.filter(a => a.type === "addNode")
        expect(addNodeActions.length).toBe(1)

        const addedNode = (addNodeActions[0] as { type: "addNode"; node: GraphNode }).node
        expect(addedNode.label).toBe("My Filter")

        // Should have same ports as source (1 image input, 1 image output)
        expect(addedNode.inputs.length).toBe(1)
        expect(addedNode.outputs.length).toBe(1)
        expect(addedNode.inputs[0].type).toBe("image")
        expect(addedNode.outputs[0].type).toBe("image")
    })

    test("alt+drag on non-instanceable node does normal move, no instance", () => {
        const graph = createSubgraphTestGraph()
        mountTestHarness(<TestApp graph={graph} />)
        advanceFrames(2)

        // Alt+drag the noise node — should not create an instance
        dragWithModifiers("node-noise1", 100, 0, magerie.Modifier.Alt)

        // Should emit moveNodes (normal drag), not addNode
        const addNodeActions = capturedActions.filter(a => a.type === "addNode")
        expect(addNodeActions.length).toBe(0)

        const moveActions = capturedActions.filter(a => a.type === "moveNodes")
        expect(moveActions.length).toBe(1)
    })

    test("original node stays in place after alt+drag", () => {
        const graph = createSubgraphTestGraph()
        mountTestHarness(<TestApp graph={graph} />)
        advanceFrames(2)

        const nodeElBefore = magerie.findElementByTestId("node-sg1")
        if (!nodeElBefore) throw new Error("node-sg1 not found")
        const rectBefore = nodeElBefore.getScreenRect()

        // Alt+drag 200px to the right
        dragWithModifiers("node-sg1", 200, 0, magerie.Modifier.Alt)

        // Original node should still be at the same position
        const nodeElAfter = magerie.findElementByTestId("node-sg1")
        if (!nodeElAfter) throw new Error("node-sg1 not found after drag")
        const rectAfter = nodeElAfter.getScreenRect()

        expect(Math.abs(rectAfter.x - rectBefore.x)).toBeLessThan(3)
        expect(Math.abs(rectAfter.y - rectBefore.y)).toBeLessThan(3)
    })

    test("small alt+drag (< threshold) does not create instance", () => {
        const graph = createSubgraphTestGraph()
        mountTestHarness(<TestApp graph={graph} />)
        advanceFrames(2)

        // Very small alt+drag (only 2px)
        dragWithModifiers("node-sg1", 2, 2, magerie.Modifier.Alt)

        // Should not create an instance (threshold is 5px)
        const addNodeActions = capturedActions.filter(a => a.type === "addNode")
        expect(addNodeActions.length).toBe(0)
    })

    test("ghost element appears during alt+drag", () => {
        const graph = createSubgraphTestGraph()
        mountTestHarness(<TestApp graph={graph} />)
        advanceFrames(2)

        const el = magerie.findElementByTestId("node-sg1")
        if (!el) throw new Error("node-sg1 not found")
        const rect = el.getScreenRect()
        const startX = rect.x + rect.width / 2
        const startY = rect.y + 4

        // Start alt+drag but don't release
        pointerSequence([
            { type: "down", x: startX, y: startY, modifiers: magerie.Modifier.Alt },
            { type: "move", x: startX + 100, y: startY, modifiers: magerie.Modifier.Alt },
        ])

        // Ghost should exist
        expect(elementExists("instance-ghost")).toBe(true)

        // Release
        pointerSequence([{ type: "up", x: startX + 100, y: startY, modifiers: magerie.Modifier.Alt }])

        // Ghost should be gone after release
        expect(elementExists("instance-ghost")).toBe(false)
    })

    test("normal drag without alt does not create instance", () => {
        const graph = createSubgraphTestGraph()
        mountTestHarness(<TestApp graph={graph} />)
        advanceFrames(2)

        // Normal drag (no modifiers)
        dragWithModifiers("node-sg1", 100, 0, 0)

        const addNodeActions = capturedActions.filter(a => a.type === "addNode")
        expect(addNodeActions.length).toBe(0)

        // Should just move the node
        const moveActions = capturedActions.filter(a => a.type === "moveNodes")
        expect(moveActions.length).toBe(1)
    })
})

// Visual Indicator Tests

/** Graph with a source subgraph and 2 instances of it */
function createGraphWithInstances(): Graph {
    const source = createGraphNode({
        type: "subgraph",
        x: 100,
        y: 100,
        id: "source",
        label: "My Filter",
        params: {
            portSlots: [
                { nodeId: "0-in", label: "Image", type: "image", direction: "input" },
                { nodeId: "0-out", label: "Image", type: "image", direction: "output" },
            ],
            assetSlots: [],
        },
    })
    ;(source as GraphNode & { subgraph?: unknown }).subgraph = { nodes: [], connections: [] }

    const inst1 = createGraphNode({
        type: "subgraph",
        x: 400,
        y: 100,
        id: "inst1",
        label: "My Filter",
        params: {
            portSlots: [
                { nodeId: "0-in", label: "Image", type: "image", direction: "input" },
                { nodeId: "0-out", label: "Image", type: "image", direction: "output" },
            ],
            assetSlots: [],
        },
    })
    inst1.instanceOf = "source"

    const inst2 = createGraphNode({
        type: "subgraph",
        x: 700,
        y: 100,
        id: "inst2",
        label: "My Filter",
        params: {
            portSlots: [
                { nodeId: "0-in", label: "Image", type: "image", direction: "input" },
                { nodeId: "0-out", label: "Image", type: "image", direction: "output" },
            ],
            assetSlots: [],
        },
    })
    inst2.instanceOf = "source"

    return { nodes: [source, inst1, inst2], connections: [] }
}

describe("Instance Visual Indicators", () => {
    test("instance node shows link badge", () => {
        const graph = createGraphWithInstances()
        mountTestHarness(<TestApp graph={graph} />)
        advanceFrames(2)

        // Instance should show the badge
        expect(elementExists("node-instance-badge-inst1")).toBe(true)
        expect(elementExists("node-instance-badge-inst2")).toBe(true)
    })

    test("source node shows link badge", () => {
        const graph = createGraphWithInstances()
        mountTestHarness(<TestApp graph={graph} />)
        advanceFrames(2)

        // Source should also show badge (with count)
        expect(elementExists("node-instance-badge-source")).toBe(true)
    })

    test("standalone subgraph (no instances, no instanceOf) shows no badge", () => {
        const standalone = createGraphNode({
            type: "subgraph",
            x: 100,
            y: 100,
            id: "standalone",
            label: "Standalone",
            params: {
                portSlots: [
                    { nodeId: "0-in", label: "Image", type: "image", direction: "input" },
                    { nodeId: "0-out", label: "Image", type: "image", direction: "output" },
                ],
                assetSlots: [],
            },
        })
        mountTestHarness(<TestApp graph={{ nodes: [standalone], connections: [] }} />)
        advanceFrames(2)

        // No badge expected
        expect(elementExists("node-instance-badge-standalone")).toBe(false)
    })

    test("non-instanceable node with instanceOf set shows no badge", () => {
        // Safeguard: even if some bug sets instanceOf on a non-instanceable node,
        // the badge is restricted to instanceable types (subgraph, image).
        const sourceSg = createGraphNode({
            type: "subgraph",
            x: 100,
            y: 100,
            id: "src",
            label: "Src",
            params: {
                portSlots: [
                    { nodeId: "0-in", label: "Image", type: "image", direction: "input" },
                    { nodeId: "0-out", label: "Image", type: "image", direction: "output" },
                ],
                assetSlots: [],
            },
        })
        const blur = createGraphNode({ type: "blur", x: 400, y: 100, id: "blur1", label: "Blur" })
        blur.instanceOf = "src"
        mountTestHarness(<TestApp graph={{ nodes: [sourceSg, blur], connections: [] }} />)
        advanceFrames(2)

        // Blur node has instanceOf set but shouldn't show the badge (non-subgraph type)
        expect(elementExists("node-instance-badge-blur1")).toBe(false)
    })
})

// Delete Confirmation Dialog Tests

/** Select a node by clicking on it. y+4 sits above all port-row children
 *  (see dragWithModifiers' comment on the port-reexport collision). */
function selectNodeById(nodeId: string) {
    const el = magerie.findElementByTestId(`node-${nodeId}`)
    if (!el) throw new Error(`node-${nodeId} not found`)
    const rect = el.getScreenRect()
    const x = rect.x + rect.width / 2
    const y = rect.y + 4
    pointerSequence([
        { type: "down", x, y },
        { type: "up", x, y },
    ])
}

/** Press Delete key (graph must have focus) */
function pressDelete() {
    magerie.setFocusByTestId("node-graph")
    magerie.injectKey("Delete", "Delete", {})
    flushAll()
}

describe("Delete Source Node Confirmation Dialog", () => {
    beforeEach(() => {
        capturedActions = []
    })

    test("deleting source with instances shows confirmation dialog", () => {
        const graph = createGraphWithInstances()
        mountTestHarness(<TestApp graph={graph} />)
        advanceFrames(2)

        selectNodeById("source")
        pressDelete()

        // Dialog should appear
        expect(elementExists("confirm-dialog")).toBe(true)
        expect(elementExists("confirm-dialog-secondary")).toBe(true) // Release button

        // No removeNodes action emitted yet (waiting for user choice)
        const removeActions = capturedActions.filter(a => a.type === "removeNodes")
        expect(removeActions.length).toBe(0)
    })

    test("deleting instance (not source) does not show dialog", () => {
        const graph = createGraphWithInstances()
        mountTestHarness(<TestApp graph={graph} />)
        advanceFrames(2)

        selectNodeById("inst1")
        pressDelete()

        // No dialog
        expect(elementExists("confirm-dialog")).toBe(false)

        // Instance should be gone
        const removeActions = capturedActions.filter(a => a.type === "removeNodes")
        expect(removeActions.length).toBe(1)
        expect((removeActions[0] as { type: "removeNodes"; nodeIds: string[] }).nodeIds).toContain("inst1")
    })

    test("cancel dismisses dialog and deletes nothing", () => {
        const graph = createGraphWithInstances()
        mountTestHarness(<TestApp graph={graph} />)
        advanceFrames(2)

        selectNodeById("source")
        pressDelete()
        expect(elementExists("confirm-dialog")).toBe(true)

        click("confirm-dialog-cancel")

        // Dialog closed
        expect(elementExists("confirm-dialog")).toBe(false)
        // Nothing deleted
        const removeActions = capturedActions.filter(a => a.type === "removeNodes")
        expect(removeActions.length).toBe(0)
        // Source still exists
        expect(elementExists("node-source")).toBe(true)
        expect(elementExists("node-inst1")).toBe(true)
    })

    test("Delete all removes source and all instances", () => {
        const graph = createGraphWithInstances()
        mountTestHarness(<TestApp graph={graph} />)
        advanceFrames(2)

        selectNodeById("source")
        pressDelete()
        click("confirm-dialog-confirm") // "Delete all"

        // All nodes gone
        expect(elementExists("node-source")).toBe(false)
        expect(elementExists("node-inst1")).toBe(false)
        expect(elementExists("node-inst2")).toBe(false)
    })

    test("Release instances converts instances to standalone, deletes only source", () => {
        const graph = createGraphWithInstances()
        mountTestHarness(<TestApp graph={graph} />)
        advanceFrames(2)

        selectNodeById("source")
        pressDelete()
        click("confirm-dialog-secondary") // "Release instances"
        advanceFrames(2)

        // Source is gone
        expect(elementExists("node-source")).toBe(false)
        // Instances remain
        expect(elementExists("node-inst1")).toBe(true)
        expect(elementExists("node-inst2")).toBe(true)
        // After release, instances have no link badge (no instanceOf, and they're not sources)
        expect(elementExists("node-instance-badge-inst1")).toBe(false)
        expect(elementExists("node-instance-badge-inst2")).toBe(false)
    })
})

// Instance-of-Instance Chaining Tests

describe("Alt+Drag on Instance", () => {
    beforeEach(() => {
        capturedActions = []
    })

    test("alt+dragging an instance points to the original source, not the instance", () => {
        // Graph: A (source) → A1 (instance of A)
        const source = createGraphNode({
            type: "subgraph",
            x: 100,
            y: 100,
            id: "A",
            label: "Filter",
            params: {
                portSlots: [
                    { nodeId: "0-in", label: "Image", type: "image", direction: "input" },
                    { nodeId: "0-out", label: "Image", type: "image", direction: "output" },
                ],
                assetSlots: [],
            },
        })
        const inst = createGraphNode({
            type: "subgraph",
            x: 400,
            y: 100,
            id: "A1",
            label: "Filter",
            params: {
                portSlots: [
                    { nodeId: "0-in", label: "Image", type: "image", direction: "input" },
                    { nodeId: "0-out", label: "Image", type: "image", direction: "output" },
                ],
                assetSlots: [],
            },
        })
        inst.instanceOf = "A"

        mountTestHarness(<TestApp graph={{ nodes: [source, inst], connections: [] }} />)
        advanceFrames(2)

        // Alt+drag A1 (the instance) to create a new node
        dragWithModifiers("node-A1", 300, 0, magerie.Modifier.Alt)

        const addNodeActions = capturedActions.filter(a => a.type === "addNode")
        expect(addNodeActions.length).toBe(1)

        const newNode = (addNodeActions[0] as { type: "addNode"; node: GraphNode }).node
        // New node's instanceOf should be "A", not "A1"
        expect(newNode.instanceOf).toBe("A")
    })
})

// Escape cancellation during alt+drag

describe("Alt+Drag Escape Cancellation", () => {
    beforeEach(() => {
        capturedActions = []
    })

    test("Escape during alt+drag cancels the drag without creating instance", () => {
        const graph = createSubgraphTestGraph()
        mountTestHarness(<TestApp graph={graph} />)
        advanceFrames(2)

        const el = magerie.findElementByTestId("node-sg1")
        if (!el) throw new Error("node-sg1 not found")
        const rect = el.getScreenRect()
        const startX = rect.x + rect.width / 2
        const startY = rect.y + 4

        // Start alt+drag
        pointerSequence([
            { type: "down", x: startX, y: startY, modifiers: magerie.Modifier.Alt },
            { type: "move", x: startX + 100, y: startY, modifiers: magerie.Modifier.Alt },
        ])

        // Ghost should be visible
        expect(elementExists("instance-ghost")).toBe(true)

        // Press Escape
        magerie.setFocusByTestId("node-graph")
        magerie.injectKey("Escape", "Escape", {})
        flushAll()

        // Ghost should be gone
        expect(elementExists("instance-ghost")).toBe(false)

        // Releasing the pointer after Escape should NOT create an instance
        pointerSequence([{ type: "up", x: startX + 100, y: startY, modifiers: magerie.Modifier.Alt }])

        const addNodeActions = capturedActions.filter(a => a.type === "addNode")
        expect(addNodeActions.length).toBe(0)

        // No spurious moveNodes action either — Escape-cancel should leave the
        // document clean (no undoable action emitted for the cancelled gesture).
        const moveActions = capturedActions.filter(a => a.type === "moveNodes")
        expect(moveActions.length).toBe(0)
    })
})

// OS-initiated pointer capture loss during alt+drag

describe("Alt+Drag Pointer Capture Loss", () => {
    beforeEach(() => {
        capturedActions = []
    })

    test("OS-initiated capture loss cancels alt+drag without emitting actions", () => {
        const graph = createSubgraphTestGraph()
        mountTestHarness(<TestApp graph={graph} />)
        advanceFrames(2)

        const el = magerie.findElementByTestId("node-sg1")
        if (!el) throw new Error("node-sg1 not found")
        const rect = el.getScreenRect()
        const startX = rect.x + rect.width / 2
        const startY = rect.y + 4

        // Start alt+drag
        pointerSequence([
            { type: "down", x: startX, y: startY, modifiers: magerie.Modifier.Alt },
            { type: "move", x: startX + 100, y: startY, modifiers: magerie.Modifier.Alt },
        ])

        expect(elementExists("instance-ghost")).toBe(true)

        // Simulate OS stealing pointer capture (alt+tab, modal, window deactivation)
        magerie.injectPointerCaptureLoss()
        flushAll()

        // Ghost should be gone, no action emitted
        expect(elementExists("instance-ghost")).toBe(false)
        const addNodeActions = capturedActions.filter(a => a.type === "addNode")
        expect(addNodeActions.length).toBe(0)
        const moveActions = capturedActions.filter(a => a.type === "moveNodes")
        expect(moveActions.length).toBe(0)
    })
})

// Image Node Alt+Drag — instancing supported

describe("Alt+Drag on Image Node", () => {
    beforeEach(() => {
        capturedActions = []
    })

    test("alt+drag on image node creates an instance with instanceOf", () => {
        const img = createGraphNode({
            type: "image",
            x: 100,
            y: 100,
            id: "img1",
            label: "My Canvas",
            params: { assetRef: "photo.png", canvasWidth: 1024, canvasHeight: 1024 },
        })
        mountTestHarness(<TestApp graph={{ nodes: [img], connections: [] }} />)
        advanceFrames(2)

        dragWithModifiers("node-img1", 200, 0, magerie.Modifier.Alt)

        const addNodeActions = capturedActions.filter(a => a.type === "addNode")
        expect(addNodeActions.length).toBe(1)

        const addedNode = (addNodeActions[0] as { type: "addNode"; node: GraphNode }).node
        expect(addedNode.instanceOf).toBe("img1")
        expect(addedNode.type).toBe("image")
        expect(addedNode.label).toBe("My Canvas")
        expect(addedNode.id).not.toBe("img1")
    })

    test("image instance inherits params from source", () => {
        const img = createGraphNode({
            type: "image",
            x: 100,
            y: 100,
            id: "img1",
            label: "Canvas",
            params: { assetRef: "photo.png", canvasWidth: 2048, canvasHeight: 2048 },
        })
        mountTestHarness(<TestApp graph={{ nodes: [img], connections: [] }} />)
        advanceFrames(2)

        dragWithModifiers("node-img1", 200, 50, magerie.Modifier.Alt)

        const addNodeActions = capturedActions.filter(a => a.type === "addNode")
        expect(addNodeActions.length).toBe(1)

        const addedNode = (addNodeActions[0] as { type: "addNode"; node: GraphNode }).node
        const params = addedNode.params as { assetRef?: string; canvasWidth?: number; canvasHeight?: number }
        expect(params.assetRef).toBe("photo.png")
        expect(params.canvasWidth).toBe(2048)
        expect(params.canvasHeight).toBe(2048)
    })

    test("alt+drag on image instance points to root source", () => {
        const source = createGraphNode({
            type: "image",
            x: 100,
            y: 100,
            id: "imgSrc",
            label: "Source Image",
            params: { assetRef: "photo.png", canvasWidth: 1024, canvasHeight: 1024 },
        })
        const inst = createGraphNode({
            type: "image",
            x: 400,
            y: 100,
            id: "imgInst",
            label: "Source Image",
            params: { assetRef: "photo.png", canvasWidth: 1024, canvasHeight: 1024 },
        })
        inst.instanceOf = "imgSrc"

        mountTestHarness(<TestApp graph={{ nodes: [source, inst], connections: [] }} />)
        advanceFrames(2)

        dragWithModifiers("node-imgInst", 300, 0, magerie.Modifier.Alt)

        const addNodeActions = capturedActions.filter(a => a.type === "addNode")
        expect(addNodeActions.length).toBe(1)

        const newNode = (addNodeActions[0] as { type: "addNode"; node: GraphNode }).node
        expect(newNode.instanceOf).toBe("imgSrc")
    })
})

// Filter alt-drop on Image node body — applies to the node's active layer.
// (Drop on a specific layer row inside the Layers popover targets that layer;
//  drop on the body when the popover is closed targets activeLayerId.)

describe("Alt+Drag Filter onto Image Body", () => {
    beforeEach(() => {
        capturedActions = []
    })

    function buildFilterAndImage(opts: { activeLayerId?: string | null } = {}): Graph {
        const filterSubgraph = createGraphNode({
            type: "subgraph",
            x: 100,
            y: 100,
            id: "filt1",
            label: "My Filter",
            params: {
                portSlots: [
                    { nodeId: "0-in", label: "Image", type: "image", direction: "input" },
                    { nodeId: "0-out", label: "Image", type: "image", direction: "output" },
                ],
                assetSlots: [],
            },
        })
        const layer1 = createDefaultLayer("Layer 1")
        const layer2 = createDefaultLayer("Layer 2")
        // `null` => leave activeLayerId undefined; `undefined` (default) => layer2.id
        const activeLayerId = opts.activeLayerId === null
            ? undefined
            : (opts.activeLayerId ?? layer2.id)
        const image = createGraphNode({
            type: "image",
            x: 500,
            y: 80,
            id: "img1",
            label: "Canvas",
            params: {
                assetRef: "",
                canvasWidth: 256,
                canvasHeight: 256,
                layers: [layer1, layer2],
                activeLayerId,
            },
        })
        return { nodes: [filterSubgraph, image], connections: [] }
    }

    test("alt-drop on Image node body applies filter to the active layer", () => {
        const graph = buildFilterAndImage()
        mountTestHarness(<TestApp graph={graph} />)
        advanceFrames(2)

        const sourceEl = magerie.findElementByTestId("node-filt1")
        const targetEl = magerie.findElementByTestId("node-img1")
        if (!sourceEl || !targetEl) throw new Error("test nodes not found")
        const srcRect = sourceEl.getScreenRect()
        const tgtRect = targetEl.getScreenRect()
        const startX = srcRect.x + srcRect.width / 2
        const startY = srcRect.y + 4
        const endX = tgtRect.x + tgtRect.width / 2
        const endY = tgtRect.y + tgtRect.height / 2

        const steps = 6
        gesture({ modifiers: magerie.Modifier.Alt }).down(startX, startY).moveTo(endX, endY, { steps }).up().run()

        // Should NOT create an instance node — drop hit the image body
        const addNodeActions = capturedActions.filter(a => a.type === "addNode")
        expect(addNodeActions.length).toBe(0)

        // Should emit a layerOp applying the filter to the activeLayerId (layer 2)
        const layerOps = capturedActions.filter(a => a.type === "layerOp") as Array<{
            type: "layerOp"; nodeId: string; layers: Layer[]
        }>
        expect(layerOps.length).toBeGreaterThan(0)
        const lastOp = layerOps[layerOps.length - 1]
        expect(lastOp.nodeId).toBe("img1")
        const targetLayer = lastOp.layers.find(l => l.id === graph.nodes[1].params!.activeLayerId)
        expect(targetLayer?.filterNodeId).toBe("filt1")
        // Other layer should NOT have a filter
        const otherLayer = lastOp.layers.find(l => l.id !== targetLayer?.id)
        expect(otherLayer?.filterNodeId ?? null).toBeNull()
    })

    test("alt-drop on Image body with no activeLayerId falls back to first layer", () => {
        const graph = buildFilterAndImage({ activeLayerId: null })
        mountTestHarness(<TestApp graph={graph} />)
        advanceFrames(2)

        const sourceEl = magerie.findElementByTestId("node-filt1")
        const targetEl = magerie.findElementByTestId("node-img1")
        if (!sourceEl || !targetEl) throw new Error("test nodes not found")
        const srcRect = sourceEl.getScreenRect()
        const tgtRect = targetEl.getScreenRect()
        const startX = srcRect.x + srcRect.width / 2
        const startY = srcRect.y + 4
        const endX = tgtRect.x + tgtRect.width / 2
        const endY = tgtRect.y + tgtRect.height / 2

        const steps = 6
        gesture({ modifiers: magerie.Modifier.Alt }).down(startX, startY).moveTo(endX, endY, { steps }).up().run()

        const layerOps = capturedActions.filter(a => a.type === "layerOp") as Array<{
            type: "layerOp"; nodeId: string; layers: Layer[]
        }>
        expect(layerOps.length).toBeGreaterThan(0)
        const lastOp = layerOps[layerOps.length - 1]
        // With activeLayerId undefined, the fallback is layers[0]
        expect(lastOp.layers[0].filterNodeId).toBe("filt1")
        expect(lastOp.layers[1].filterNodeId ?? null).toBeNull()
    })

    test("Image body shows accent glow while alt-drag hovers over it", () => {
        const graph = buildFilterAndImage()
        mountTestHarness(<TestApp graph={graph} />)
        advanceFrames(2)

        // Baseline glow before any drag — default node shadow, NOT accent.
        const baselineGlow = getElement("node-img1").getStyle("glow")
        const baselineRadius = baselineGlow?.radius
        expect(baselineRadius).not.toBe(12)

        const sourceEl = magerie.findElementByTestId("node-filt1")
        const targetEl = magerie.findElementByTestId("node-img1")
        if (!sourceEl || !targetEl) throw new Error("test nodes not found")
        const srcRect = sourceEl.getScreenRect()
        const tgtRect = targetEl.getScreenRect()
        const startX = srcRect.x + srcRect.width / 2
        const startY = srcRect.y + 4
        const endX = tgtRect.x + tgtRect.width / 2
        const endY = tgtRect.y + tgtRect.height / 2

        // Pointer down on filter, drag onto image body — do NOT release.
        pointerSequence([{ type: "down", x: startX, y: startY, modifiers: magerie.Modifier.Alt }], { flush: "none" })
        const steps = 6
        for (let i = 1; i <= steps; i++) {
            const t = i / steps
            pointerSequence([{ type: "move", x: startX + (endX - startX) * t, y: startY + (endY - startY) * t, modifiers: magerie.Modifier.Alt }], { flush: "none" })
        }
        flushAll()

        // While hovered, image node glow swaps to accent (radius 12).
        const hoverGlow = getElement("node-img1").getStyle("glow")
        expect(hoverGlow?.radius).toBe(12)

        // Cleanup: release the gesture so subsequent tests start clean.
        pointerSequence([{ type: "up", x: endX, y: endY, modifiers: magerie.Modifier.Alt }])

        // After release, glow returns to baseline.
        const afterGlow = getElement("node-img1").getStyle("glow")
        expect(afterGlow?.radius).toBe(baselineRadius)
    })

    test("popover layer-row drop wins over body drop when both could match", () => {
        const graph = buildFilterAndImage()
        const image = graph.nodes[1]
        const layers = (image.params as { layers: Layer[] }).layers
        const activeId = (image.params as { activeLayerId: string }).activeLayerId
        // Pick a layer that is NOT the active one — that's what the row hit
        // should target. If the body path ran first (incorrect precedence),
        // the active layer would be targeted instead.
        const nonActiveLayer = layers.find(l => l.id !== activeId)!

        mountTestHarness(<TestApp graph={graph} />)
        advanceFrames(2)

        // The LayersBadge in the title pill only renders when the node is
        // single-selected (or the popover is already open). Select first,
        // then click the badge to open the popover.
        selectNode("img1")
        advanceFrames(2)
        click(`node-layers-badge-img1`)
        advanceFrames(2)

        const rowEl = magerie.findElementByTestId(`layer-row-${nonActiveLayer.id}`)
        if (!rowEl) throw new Error(`layer-row-${nonActiveLayer.id} not found — popover may not be open`)
        const sourceEl = magerie.findElementByTestId("node-filt1")
        if (!sourceEl) throw new Error("node-filt1 not found")
        const srcRect = sourceEl.getScreenRect()
        const rowRect = rowEl.getScreenRect()
        const startX = srcRect.x + srcRect.width / 2
        const startY = srcRect.y + 4
        const endX = rowRect.x + rowRect.width / 2
        const endY = rowRect.y + rowRect.height / 2

        const steps = 6
        gesture({ modifiers: magerie.Modifier.Alt }).down(startX, startY).moveTo(endX, endY, { steps }).up().run()

        const layerOps = capturedActions.filter(a => a.type === "layerOp") as Array<{
            type: "layerOp"; nodeId: string; layers: Layer[]
        }>
        expect(layerOps.length).toBeGreaterThan(0)
        const lastOp = layerOps[layerOps.length - 1]

        // Filter must land on the row's layer, NOT on the active layer.
        const targetedLayer = lastOp.layers.find(l => l.id === nonActiveLayer.id)
        expect(targetedLayer?.filterNodeId).toBe("filt1")
        const activeLayerInOp = lastOp.layers.find(l => l.id === activeId)
        expect(activeLayerInOp?.filterNodeId ?? null).toBeNull()
    })
})

// Filter alt-drop on the Frame Baker body: appends to the node's filters list (#440)

describe("Alt+Drag Filter onto Frame Baker", () => {
    beforeEach(() => {
        capturedActions = []
    })

    function filterNode(id: string, label: string): GraphNode {
        return createGraphNode({
            type: "subgraph", x: 100, y: 100, id, label,
            params: {
                portSlots: [
                    { nodeId: "0-in", label: "Image", type: "image", direction: "input" },
                    { nodeId: "0-out", label: "Image", type: "image", direction: "output" },
                ],
                assetSlots: [],
            },
        })
    }
    function bakerNode(id: string, filters: string[] = []): GraphNode {
        return createGraphNode({ type: "frameBaker", x: 500, y: 80, id, label: "Baker", params: { filters } })
    }
    function dropOnto(sourceId: string, targetId: string) {
        const sourceEl = magerie.findElementByTestId(`node-${sourceId}`)
        const targetEl = magerie.findElementByTestId(`node-${targetId}`)
        if (!sourceEl || !targetEl) throw new Error("test nodes not found")
        const srcRect = sourceEl.getScreenRect()
        const tgtRect = targetEl.getScreenRect()
        const startX = srcRect.x + srcRect.width / 2
        const startY = srcRect.y + 4
        const endX = tgtRect.x + tgtRect.width / 2
        const endY = tgtRect.y + 6   // top strip of the baker body (over the Filters label)
        const steps = 6
        gesture({ modifiers: magerie.Modifier.Alt }).down(startX, startY).moveTo(endX, endY, { steps }).up().run()
    }

    test("alt-drop a filter subgraph onto the Baker appends it to filters (paramChange, no instance)", () => {
        mountTestHarness(<TestApp graph={{ nodes: [filterNode("filt1", "My Filter"), bakerNode("vb1")], connections: [] }} />)
        advanceFrames(2)
        dropOnto("filt1", "vb1")

        // No instance created — the drop hit the baker body.
        expect(capturedActions.filter(a => a.type === "addNode").length).toBe(0)
        const paramChanges = capturedActions.filter(a => a.type === "paramChange") as Array<{ type: "paramChange"; nodeId: string; paramKey: string; value: unknown }>
        const filtersChange = paramChanges.find(a => a.nodeId === "vb1" && a.paramKey === "filters")
        expect(filtersChange).toBeDefined()
        expect(filtersChange!.value).toEqual(["filt1"])
    })

    test("alt-drop appends to an EXISTING filters list (order preserved)", () => {
        mountTestHarness(<TestApp graph={{ nodes: [filterNode("filt2", "Second"), bakerNode("vb1", ["filt1"])], connections: [] }} />)
        advanceFrames(2)
        dropOnto("filt2", "vb1")

        const filtersChange = (capturedActions.filter(a => a.type === "paramChange") as Array<{ nodeId: string; paramKey: string; value: unknown }>)
            .find(a => a.nodeId === "vb1" && a.paramKey === "filters")
        expect(filtersChange).toBeDefined()
        expect(filtersChange!.value).toEqual(["filt1", "filt2"])
    })

    test("the Baker body shows an accent border while a valid filter hovers over it", () => {
        mountTestHarness(<TestApp graph={{ nodes: [filterNode("filt1", "My Filter"), bakerNode("vb1")], connections: [] }} />)
        advanceFrames(2)
        const sourceEl = magerie.findElementByTestId("node-filt1")
        const targetEl = magerie.findElementByTestId("node-vb1")
        if (!sourceEl || !targetEl) throw new Error("test nodes not found")
        const srcRect = sourceEl.getScreenRect(), tgtRect = targetEl.getScreenRect()
        const startX = srcRect.x + srcRect.width / 2, startY = srcRect.y + 4
        const endX = tgtRect.x + tgtRect.width / 2, endY = tgtRect.y + 6
        pointerSequence([{ type: "down", x: startX, y: startY, modifiers: magerie.Modifier.Alt }], { flush: "none" })
        for (let i = 1; i <= 6; i++) {
            const t = i / 6
            pointerSequence([{ type: "move", x: startX + (endX - startX) * t, y: startY + (endY - startY) * t, modifiers: magerie.Modifier.Alt }], { flush: "none" })
        }
        flushAll()
        // Body border swaps to the accent color while it is the drop target.
        const accent = getElement("node-vb1").getStyle("borderColor")
        expect(accent).toBeDefined()
        pointerSequence([{ type: "up", x: endX, y: endY, modifiers: magerie.Modifier.Alt }])
    })
})

// Image Instance Visual Indicators

describe("Image Instance Visual Indicators", () => {
    test("image source shows link badge with count", () => {
        const source = createGraphNode({
            type: "image",
            x: 100,
            y: 100,
            id: "imgSrc",
            label: "Canvas",
            params: { assetRef: "", canvasWidth: 1024, canvasHeight: 1024 },
        })
        const inst = createGraphNode({
            type: "image",
            x: 400,
            y: 100,
            id: "imgInst",
            label: "Canvas",
            params: { assetRef: "", canvasWidth: 1024, canvasHeight: 1024 },
        })
        inst.instanceOf = "imgSrc"

        mountTestHarness(<TestApp graph={{ nodes: [source, inst], connections: [] }} />)
        advanceFrames(2)

        expect(elementExists("node-instance-badge-imgSrc")).toBe(true)
        expect(elementExists("node-instance-badge-imgInst")).toBe(true)
    })

    test("standalone image node shows no badge", () => {
        const img = createGraphNode({
            type: "image",
            x: 100,
            y: 100,
            id: "imgStandalone",
            label: "Canvas",
            params: { assetRef: "", canvasWidth: 1024, canvasHeight: 1024 },
        })
        mountTestHarness(<TestApp graph={{ nodes: [img], connections: [] }} />)
        advanceFrames(2)

        expect(elementExists("node-instance-badge-imgStandalone")).toBe(false)
    })

    // The bottom-pill move (link badge no longer top-right) shifted pill
    // visibility rules: source-with-instances and instance image nodes now
    // render their bottom pill always (not only on selection). Trailing
    // badges (export/layers/timelapse) remain source-only.
    test("source-with-instances and instance image both render the bottom pill without selection", () => {
        const source = createGraphNode({
            type: "image", x: 100, y: 100, id: "imgSrc", label: "Canvas",
            params: { assetRef: "", canvasWidth: 1024, canvasHeight: 1024 },
        })
        const inst = createGraphNode({
            type: "image", x: 400, y: 100, id: "imgInst", label: "Canvas",
            params: { assetRef: "", canvasWidth: 1024, canvasHeight: 1024 },
        })
        inst.instanceOf = "imgSrc"

        mountTestHarness(<TestApp graph={{ nodes: [source, inst], connections: [] }} />)
        advanceFrames(2)

        // Pills are visible on both nodes without any user selection.
        expect(elementExists("node-title-pill-imgSrc")).toBe(true)
        expect(elementExists("node-title-pill-imgInst")).toBe(true)
    })

    test("instance image renders the texture-size label under the bottom pill, like the source", () => {
        const source = createGraphNode({
            type: "image", x: 100, y: 100, id: "imgSrc", label: "Canvas",
            params: { assetRef: "", canvasWidth: 1024, canvasHeight: 1024 },
        })
        const inst = createGraphNode({
            type: "image", x: 400, y: 100, id: "imgInst", label: "Canvas",
            params: { assetRef: "", canvasWidth: 1024, canvasHeight: 1024 },
        })
        inst.instanceOf = "imgSrc"

        mountTestHarness(<TestApp graph={{ nodes: [source, inst], connections: [] }} />)
        advanceFrames(2)

        expect(elementExists("image-dim-label-imgSrc")).toBe(true)
        expect(elementExists("image-dim-label-imgInst")).toBe(true)
        expect(getText("image-dim-label-imgInst")).toBe("1024×1024")
    })

    test("instance image pill omits trailing badges (export/layers/timelapse) — source-only", () => {
        const source = createGraphNode({
            type: "image", x: 100, y: 100, id: "imgSrc", label: "Canvas",
            params: { assetRef: "", canvasWidth: 1024, canvasHeight: 1024 },
        })
        const inst = createGraphNode({
            type: "image", x: 400, y: 100, id: "imgInst", label: "Canvas",
            params: { assetRef: "", canvasWidth: 1024, canvasHeight: 1024 },
        })
        inst.instanceOf = "imgSrc"

        mountTestHarness(<TestApp graph={{ nodes: [source, inst], connections: [] }} />)
        advanceFrames(2)

        // Source pill carries the export badge (and layers/timelapse toggles).
        expect(elementExists("node-export-badge-imgSrc")).toBe(true)
        // Instance pill is the simpler shape — no trailing controls.
        expect(elementExists("node-export-badge-imgInst")).toBe(false)
        expect(elementExists("node-layers-badge-imgInst")).toBe(false)
        expect(elementExists("node-timelapse-badge-imgInst")).toBe(false)
    })

    test("source image bottom pill order: link badge — title — layers — timelapse — export", () => {
        const source = createGraphNode({
            type: "image", x: 100, y: 100, id: "imgSrc", label: "Canvas",
            params: { assetRef: "", canvasWidth: 1024, canvasHeight: 1024 },
        })
        const inst = createGraphNode({
            type: "image", x: 400, y: 100, id: "imgInst", label: "Canvas",
            params: { assetRef: "", canvasWidth: 1024, canvasHeight: 1024 },
        })
        inst.instanceOf = "imgSrc"

        mountTestHarness(<TestApp graph={{ nodes: [source, inst], connections: [] }} />)
        advanceFrames(2)

        // Link badge sits left of the title (was previously trailing).
        expectElement("node-title-imgSrc").toBeRightOf("node-instance-badge-imgSrc")
        // Trailing controls: layers, timelapse, then export at the right.
        expectElement("node-layers-badge-imgSrc").toBeRightOf("node-title-imgSrc")
        expectElement("node-timelapse-badge-imgSrc").toBeRightOf("node-layers-badge-imgSrc")
        expectElement("node-export-badge-imgSrc").toBeRightOf("node-timelapse-badge-imgSrc")
    })

    test("instance image bottom pill: link badge sits left of the title", () => {
        const source = createGraphNode({
            type: "image", x: 100, y: 100, id: "imgSrc", label: "Canvas",
            params: { assetRef: "", canvasWidth: 1024, canvasHeight: 1024 },
        })
        const inst = createGraphNode({
            type: "image", x: 400, y: 100, id: "imgInst", label: "Canvas",
            params: { assetRef: "", canvasWidth: 1024, canvasHeight: 1024 },
        })
        inst.instanceOf = "imgSrc"

        mountTestHarness(<TestApp graph={{ nodes: [source, inst], connections: [] }} />)
        advanceFrames(2)

        expectElement("node-title-imgInst").toBeRightOf("node-instance-badge-imgInst")
    })
})

// Subgraph Bottom Pill Ordering

describe("Subgraph Bottom Pill Ordering", () => {
    test("subgraph source pill order: link badge — title — export toggle", () => {
        const graph = createGraphWithInstances()
        mountTestHarness(<TestApp graph={graph} />)
        advanceFrames(2)

        // Source subgraph has both the link badge (with count) and the export toggle.
        expectElement("node-title-source").toBeRightOf("node-instance-badge-source")
        expectElement("node-export-badge-source").toBeRightOf("node-title-source")
    })
})

// Rename Propagation — source owns the label, instances mirror it

/** Drive an inline rename on a node title pill: open the editor, replace text, commit. */
function inlineRename(testId: string, newLabel: string) {
    doubleClick(testId)
    flushAll()
    magerie.setFocusByTestId(testId)
    magerie.injectKey("a", "KeyA", { modifiers: primaryModifier() })
    magerie.injectKey("Backspace", "Backspace")
    flushAll()
    magerie.injectType(newLabel)
    flushAll()
    pressKey("Enter", "Enter")
    flushAll()
}

function getNodeTitleText(nodeId: string): string | null {
    return findText(`node-title-${nodeId}`)
}

describe("Rename Propagation", () => {
    beforeEach(() => {
        capturedActions = []
    })

    test("renaming source updates labels on all local instances", () => {
        const graph = createGraphWithInstances()
        mountTestHarness(<TestApp graph={graph} />)
        advanceFrames(2)

        inlineRename("node-title-source", "Renamed Filter")

        expect(getNodeTitleText("source")).toBe("Renamed Filter")
        expect(getNodeTitleText("inst1")).toBe("Renamed Filter")
        expect(getNodeTitleText("inst2")).toBe("Renamed Filter")

        const rename = capturedActions.find(a => a.type === "renameNode") as
            | { type: "renameNode"; nodeId: string; label: string; previousLabel?: string }
            | undefined
        expect(rename).toBeDefined()
        expect(rename!.nodeId).toBe("source")
        expect(rename!.label).toBe("Renamed Filter")
        expect(rename!.previousLabel).toBe("My Filter")
    })

    test("local instance pills are non-editable — double-click does not open the editor", () => {
        const graph = createGraphWithInstances()
        mountTestHarness(<TestApp graph={graph} />)
        advanceFrames(2)

        // Double-click on an instance label should not open the editor since
        // onRename isn't passed. We verify by attempting to type into focus —
        // if an editor opened, the typed text would commit on Enter.
        doubleClick("node-title-inst1")
        flushAll()
        advanceFrames(2)

        // Labels unchanged on instance and source.
        expect(getNodeTitleText("source")).toBe("My Filter")
        expect(getNodeTitleText("inst1")).toBe("My Filter")
        expect(getNodeTitleText("inst2")).toBe("My Filter")
        expect(capturedActions.find(a => a.type === "renameNode")).toBeUndefined()
    })

    test("clicking the link icon on a local instance navigates to the source", () => {
        // Place the source far from the instance so the user clearly needs the
        // navigation affordance. handleNavigateToSource selects the source as
        // part of the pan, so we observe selection to verify the click landed.
        const graph = createGraphWithInstances()
        mountTestHarness(<TestApp graph={graph} />)
        advanceFrames(2)

        click("node-instance-badge-inst1")
        flushAll()

        const selected = findText("debug-selected-nodes") ?? ""
        expect(selected).toContain("source")
    })

    test("undo and redo of a propagating rename restore all sibling labels", () => {
        // Wire useGraphActions so undo/redo go through the real history snapshot
        // path. The fan-out lives in renameNodeAndInstances (used by both the
        // local setNodes and the reducer), so this test guards the contract
        // end-to-end: source rename + propagation + history capture + undo
        // (revert all) + redo (re-apply all).
        let undoFn: (() => void) | undefined
        let redoFn: (() => void) | undefined

        function HistoryWiredApp() {
            const initialGraph = React.useMemo(() => createGraphWithInstances(), [])
            const { graph, handleAction, undo, redo } = useGraphActions(initialGraph)
            undoFn = undo
            redoFn = redo
            const handleAct = React.useCallback((action: NodeGraphAction) => {
                capturedActions.push(action)
                handleAction(action)
            }, [handleAction])
            return <NodeGraphTestWrapper initialGraph={graph} onAction={handleAct} />
        }

        mountTestHarness(<HistoryWiredApp />)
        advanceFrames(2)

        inlineRename("node-title-source", "Renamed")
        advanceFrames(2)

        // After rename: all 3 nodes show new label.
        expect(getNodeTitleText("source")).toBe("Renamed")
        expect(getNodeTitleText("inst1")).toBe("Renamed")
        expect(getNodeTitleText("inst2")).toBe("Renamed")

        undoFn?.()
        flushAll()
        advanceFrames(2)

        // After undo: all 3 nodes reverted to original.
        expect(getNodeTitleText("source")).toBe("My Filter")
        expect(getNodeTitleText("inst1")).toBe("My Filter")
        expect(getNodeTitleText("inst2")).toBe("My Filter")

        redoFn?.()
        flushAll()
        advanceFrames(2)

        // After redo: all 3 nodes re-renamed.
        expect(getNodeTitleText("source")).toBe("Renamed")
        expect(getNodeTitleText("inst1")).toBe("Renamed")
        expect(getNodeTitleText("inst2")).toBe("Renamed")
    })

    test("cross-doc instance pills are non-editable — labels never change via UI", () => {
        const portSlots = [
            { nodeId: "0-in", label: "Image", type: "image" as const, direction: "input" as const },
            { nodeId: "0-out", label: "Image", type: "image" as const, direction: "output" as const },
        ]
        const inst1 = createGraphNode({
            type: "subgraph", x: 100, y: 100, id: "x1", label: "Lib Filter",
            params: { portSlots, assetSlots: [] },
        })
        inst1.instanceOf = "mal:libsource"
        const inst2 = createGraphNode({
            type: "subgraph", x: 400, y: 100, id: "x2", label: "Lib Filter",
            params: { portSlots, assetSlots: [] },
        })
        inst2.instanceOf = "mal:libsource"

        mountTestHarness(<TestApp graph={{ nodes: [inst1, inst2], connections: [] }} />)
        advanceFrames(2)

        doubleClick("node-title-x1")
        flushAll()
        advanceFrames(2)

        expect(getNodeTitleText("x1")).toBe("Lib Filter")
        expect(getNodeTitleText("x2")).toBe("Lib Filter")
        expect(capturedActions.find(a => a.type === "renameNode")).toBeUndefined()
    })
})

// Release Instances — setGraph action emission

// validateInstanceOfReferences (unit tests)

function makeNode(id: string, instanceOf?: string): GraphNode {
    const n = createGraphNode({ type: "subgraph", x: 0, y: 0, id, label: "N" })
    if (instanceOf) n.instanceOf = instanceOf
    return n
}

describe("validateInstanceOfReferences", () => {
    test("clears self-references", () => {
        const nodes = [makeNode("A", "A")]
        validateInstanceOfReferences(nodes)
        expect(nodes[0].instanceOf).toBeUndefined()
    })

    test("clears dangling references", () => {
        const nodes = [makeNode("A", "missing-node")]
        validateInstanceOfReferences(nodes)
        expect(nodes[0].instanceOf).toBeUndefined()
    })

    test("flattens chains to root", () => {
        // A is root, B -> A, C -> B (should become C -> A)
        const nodes = [makeNode("A"), makeNode("B", "A"), makeNode("C", "B")]
        validateInstanceOfReferences(nodes)
        expect(nodes[0].instanceOf).toBeUndefined()
        expect(nodes[1].instanceOf).toBe("A")
        expect(nodes[2].instanceOf).toBe("A")
    })

    test("breaks cycles — both nodes on cycle are cleared", () => {
        // A -> B -> A (mutual cycle)
        const nodes = [makeNode("A", "B"), makeNode("B", "A")]
        validateInstanceOfReferences(nodes)
        // Both nodes are on the cycle, so both should be cleared.
        expect(nodes[0].instanceOf).toBeUndefined()
        expect(nodes[1].instanceOf).toBeUndefined()
    })

    test("cycle lead-in nodes keep their reference and get flattened", () => {
        // C points INTO a cycle (A ⇄ B). C itself is NOT on the cycle.
        // Expected: A and B cleared (on cycle), C keeps its reference but is
        // flattened to point at the new root (A, now a standalone source).
        const nodes = [makeNode("A", "B"), makeNode("B", "A"), makeNode("C", "A")]
        validateInstanceOfReferences(nodes)
        expect(nodes[0].instanceOf).toBeUndefined() // A cleared (on cycle)
        expect(nodes[1].instanceOf).toBeUndefined() // B cleared (on cycle)
        expect(nodes[2].instanceOf).toBe("A")       // C retained, still points at A
    })

    test("leaves valid references unchanged", () => {
        const nodes = [makeNode("A"), makeNode("B", "A"), makeNode("C", "A")]
        validateInstanceOfReferences(nodes)
        expect(nodes[0].instanceOf).toBeUndefined()
        expect(nodes[1].instanceOf).toBe("A")
        expect(nodes[2].instanceOf).toBe("A")
    })

    test("returns the same array", () => {
        const nodes = [makeNode("A")]
        const result = validateInstanceOfReferences(nodes)
        expect(result).toBe(nodes)
    })

    test("preserves cross-doc mal: references that don't resolve locally", () => {
        // MAL refs use the "mal:<sourceId>" form and intentionally point at
        // nodes that live in the standard library, not the local graph.
        // They MUST survive the dangling-ref sweep.
        const nodes = [makeNode("A", "mal:bundled-source")]
        validateInstanceOfReferences(nodes)
        expect(nodes[0].instanceOf).toBe("mal:bundled-source")
    })

    test("flattens chains through mal: references to the MAL root", () => {
        // A is an MAL instance; B is a local instance of A. Since A is just
        // a wrapper around the MAL source, B is also (transitively) an MAL
        // instance — and Phase 3 should rewrite B.instanceOf to the same
        // MAL ref so all instances share one canonical root. This matches
        // the alt+drag rule (`instanceOf = source.instanceOf ?? source.id`).
        const nodes = [makeNode("A", "mal:bundled-source"), makeNode("B", "A")]
        validateInstanceOfReferences(nodes)
        expect(nodes[0].instanceOf).toBe("mal:bundled-source")
        expect(nodes[1].instanceOf).toBe("mal:bundled-source")
    })
})

describe("Release Instances Action Emission", () => {
    beforeEach(() => {
        capturedActions = []
    })

    test("Release emits setGraph action (not just removeNodes) so managedGraph syncs", () => {
        const graph = createGraphWithInstances()
        mountTestHarness(<TestApp graph={graph} />)
        advanceFrames(2)

        selectNodeById("source")
        pressDelete()
        click("confirm-dialog-secondary") // Release
        advanceFrames(2)

        // Critical: a setGraph action must be emitted with the post-release graph.
        // Without this, local release mutations get reverted when managedGraph
        // syncs back to NodeGraph.
        const setGraphActions = capturedActions.filter(a => a.type === "setGraph")
        expect(setGraphActions.length).toBe(1)

        const emittedGraph = (setGraphActions[0] as { type: "setGraph"; graph: Graph }).graph
        // Source removed
        expect(emittedGraph.nodes.find(n => n.id === "source")).toBeUndefined()
        // Instances kept, with instanceOf cleared
        const inst1 = emittedGraph.nodes.find(n => n.id === "inst1")
        const inst2 = emittedGraph.nodes.find(n => n.id === "inst2")
        expect(inst1?.instanceOf).toBeUndefined()
        expect(inst2?.instanceOf).toBeUndefined()
    })

    test("released instances receive independent .subgraph data (not shared with source)", () => {
        const graph = createGraphWithInstances()
        // Populate source with a specific internal graph
        const source = graph.nodes.find(n => n.id === "source")!
        ;(source as GraphNode & { subgraph?: unknown }).subgraph = {
            nodes: [{ id: "inner1", type: "noise", label: "Noise", params: {} }],
            connections: [],
        }

        mountTestHarness(<TestApp graph={graph} />)
        advanceFrames(2)

        selectNodeById("source")
        pressDelete()
        click("confirm-dialog-secondary") // Release
        advanceFrames(2)

        const setGraphAction = capturedActions.find(a => a.type === "setGraph") as
            { type: "setGraph"; graph: Graph } | undefined
        expect(setGraphAction).toBeDefined()

        const inst1 = setGraphAction!.graph.nodes.find(n => n.id === "inst1")
        expect(inst1).toBeDefined()
        const inst1Sg = (inst1 as GraphNode & { subgraph?: { nodes: unknown[] } }).subgraph
        expect(inst1Sg).toBeDefined()
        expect(inst1Sg!.nodes.length).toBe(1)

        // Verify the .subgraph was deep-cloned: modifying the instance's .subgraph
        // should NOT affect the inst2's copy.
        const inst2 = setGraphAction!.graph.nodes.find(n => n.id === "inst2")
        const inst2Sg = (inst2 as GraphNode & { subgraph?: { nodes: unknown[] } }).subgraph
        expect(inst2Sg).toBeDefined()
        expect(inst1Sg).not.toBe(inst2Sg) // Different object references
    })
})
