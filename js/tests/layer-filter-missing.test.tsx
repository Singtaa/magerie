// An Image layer's filter is a Subgraph node beside it on its level. Deleting
// that Subgraph clears the layer's ref in the same step (GraphContentArea's
// postApply); Convert to Subgraph takes the filter inside the new Subgraph and
// leaves the ref behind, naming a node the level does not have. That layer's
// "f" shows missing (#1062), as a Frame Baker's filter row does.

import React from "react"
import { describe, test, expect, afterEach, mountTestHarness, flushAll, advanceFrames, click, elementExists, expectElement, auditLayout } from "./framework"
import { GraphContentAreaBoard, releaseBoard } from "./graph-content-area-harness"
import { createGraphNode, convertSelectionToSubgraph } from "../src/node-graph"
import { createDefaultLayer } from "../src/nodes"
import type { Layer } from "../src/nodes"
import type { Graph, NodeGraphAction } from "../src/node-graph/types"
import type { ElementSnapshot } from "../src/frame-debugger/types"
import { carbonTheme } from "../src/theme"

// The board frames its nodes on open: the filter below the image leaves the
// room the Layers popover opens into inside the window.
function board(opts: { withFilter: boolean }): { graph: Graph; layerId: string } {
    const layer: Layer = { ...createDefaultLayer("Layer 1"), filterNodeId: "filt1" }
    const image = createGraphNode({
        type: "image", id: "img1", label: "Canvas", x: 100, y: 100, width: 240, height: 240,
        params: { assetRef: "", canvasWidth: 256, canvasHeight: 256, layers: [layer], activeLayerId: layer.id },
    })
    const filter = createGraphNode({
        type: "subgraph", id: "filt1", label: "My Filter", x: 100, y: 700,
        params: {
            portSlots: [
                { nodeId: "0-in", label: "Image", type: "image", direction: "input" },
                { nodeId: "0-out", label: "Image", type: "image", direction: "output" },
            ],
            assetSlots: [],
        },
    })
    const below = createGraphNode({ type: "noise", id: "below", x: 400, y: 700 })
    return { graph: { nodes: opts.withFilter ? [image, filter] : [image, below], connections: [] }, layerId: layer.id }
}

const layerOf = (g: Graph): Layer => (g.nodes.find(n => n.id === "img1")!.params as { layers: Layer[] }).layers[0]

/** "r,g,b" of the glyph inside a toggle as it reaches the screen, and of a "#rrggbb" token. */
function glyphInk(toggleTestId: string): string {
    const find = (n: ElementSnapshot, hit: (n: ElementSnapshot) => boolean): ElementSnapshot | null =>
        hit(n) ? n : n.children.map(c => find(c, hit)).find(Boolean) ?? null
    const toggle = find(magerie.snapshotElementTree({ colors: true }) as ElementSnapshot, n => n.testId === toggleTestId)!
    const ink = find(toggle, n => n.type === "Text")!.colors!.runs[0].ink
    return `${ink.r},${ink.g},${ink.b}`
}
const hexRGB = (hex: string): string => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)).join(",")

function mountBoard(graph: Graph) {
    const dispatchRef: React.MutableRefObject<((action: NodeGraphAction) => void) | null> = { current: null }
    const appliedRef: React.MutableRefObject<Graph | null> = { current: null }
    mountTestHarness(<GraphContentAreaBoard graph={graph} activeTool="pointer" dispatchRef={dispatchRef} appliedRef={appliedRef} />)
    advanceFrames(2)
    return { dispatchRef, appliedRef }
}

function openLayers() {
    click("node-img1")
    advanceFrames(2)
    click("node-layers-badge-img1")
    advanceFrames(2)
    expect(elementExists("layers-popover-img1")).toBe(true)
}

describe("an Image layer's filter ref when its Subgraph leaves the level (#1062)", () => {
    afterEach(() => releaseBoard())

    test("deleting the filter Subgraph clears the layer's ref", () => {
        const { graph } = board({ withFilter: true })
        const { dispatchRef, appliedRef } = mountBoard(graph)
        dispatchRef.current!({ type: "removeNodes", nodeIds: ["filt1"] })
        flushAll()
        const after = appliedRef.current!
        // Liveness: the delete applied.
        expect(after.nodes.some(n => n.id === "filt1")).toBe(false)
        expect(layerOf(after).filterNodeId).toBeUndefined()
    })

    // Cmd+G's bridge (useGraphCommandBridge.convertNodesToSubgraph) emits
    // this setGraph with convertSelectionToSubgraph's graph; the board's
    // postApply sees it as the App does.
    test("Convert to Subgraph takes the filter and leaves the layer's ref behind, shown missing", () => {
        const { graph, layerId } = board({ withFilter: true })
        const { dispatchRef, appliedRef } = mountBoard(graph)
        const converted = convertSelectionToSubgraph(graph, new Set(["filt1"]))!
        dispatchRef.current!({ type: "setGraph", graph: converted.graph, label: "Convert to Subgraph" })
        flushAll()
        advanceFrames(2)
        const after = appliedRef.current!
        // Liveness: a Subgraph took the filter into it.
        expect(after.nodes.some(n => n.id === "filt1")).toBe(false)
        expect(after.nodes.some(n => n.id === converted.wrapperId)).toBe(true)
        expect(layerOf(after).filterNodeId).toBe("filt1")
        openLayers()
        expect(elementExists(`layer-filter-${layerId}`)).toBe(true)
        expect(elementExists(`layer-filter-missing-tip-${layerId}`)).toBe(true)
    })

    test("a layer whose filter resolves shows its \"f\" filled", () => {
        const { graph, layerId } = board({ withFilter: true })
        mountBoard(graph)
        openLayers()
        expectElement(`layer-filter-${layerId}`).toBeVisible()
        expectElement(`layer-filter-${layerId}`).toHaveStyle({ backgroundColor: carbonTheme.colors.accentFill })
        expect(elementExists(`layer-filter-missing-tip-${layerId}`)).toBe(false)
    })

    test("a layer whose filter is not on its level shows its \"f\" as missing", () => {
        const { graph, layerId } = board({ withFilter: false })
        mountBoard(graph)
        openLayers()
        const f = `layer-filter-${layerId}`
        // Liveness: the ref is still there, so the "f" renders.
        expectElement(f).toBeVisible()
        expectElement(f).not.toHaveStyle({ backgroundColor: carbonTheme.colors.accentFill })
        expect(glyphInk(f)).toBe(hexRGB(carbonTheme.colors.warning))
        expectElement(f).toMeetWCAG("AA")
        expect(elementExists(`layer-filter-missing-tip-${layerId}`)).toBe(true)
        expectElement(f).toBeInsideOf(`layer-row-${layerId}`)
        // The rule (#1065): the dimmed one-letter "c" and "α" toggles stay
        // at 0.4 opacity, judged as icons at 3:1 (they measure 3.2:1). The
        // audit judges them as text at 4.5:1.
        const dimmedIconToggle1065 = /layer-(clipping|alpha-lock)-/
        expect(auditLayout("layers-popover-img1")
            .filter(i => i.severity === "error")
            .filter(i => !(i.category === "contrast" && dimmedIconToggle1065.test(i.path ?? i.testId ?? "")))).toHaveLength(0)

        // Pressing it clears the dead ref, as on a filled "f".
        click(f)
        flushAll()
        advanceFrames(2)
        expect(elementExists(f)).toBe(false)
    })
})
