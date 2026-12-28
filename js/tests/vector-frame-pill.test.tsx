// Vector Frame Pill + Popover Tests (Phase 2)
// Verifies the member-count badge, the popover toggle, the member rows
// (select / remove-from-frame), and the setVectorFrameSize reducer that keeps
// the node rect and the Size params in lockstep under one undo entry.

import React from "react"
import { describe, test, expect, mountTestHarness, mountWithProviders, flushAll, click, elementExists, getRect, hover, advanceFrames, expectElement, getText } from "./framework"
import { TooltipProvider, tooltipRegistry, DWELL_DEFAULT_MS } from "../src/tooltip"
import { useGraphActions } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph"
import { VectorFrameNode } from "../src/node-graph/frame/VectorFrameNode"
import type { Graph, GraphNode, TextObject, VectorPath } from "../src/graph-model"

// Fixtures

function makePath(id: string, over: Partial<VectorPath> = {}): VectorPath {
    return {
        id,
        anchors: [{ x: 0, y: 0, inDx: 0, inDy: 0, outDx: 10, outDy: 0 }],
        closed: false,
        style: { fill: "#ff8800", stroke: "none", strokeWidth: 1 },
        frameId: "vf1",
        ...over,
    }
}

function makeFrameNode(over: Partial<GraphNode> = {}): GraphNode {
    return {
        id: "vf1",
        type: "vectorFrame",
        x: 0,
        y: 0,
        label: "Frame 1",
        inputs: [],
        outputs: [{ id: "vf1-out-image", name: "Image", type: "image" }],
        width: 512,
        height: 512,
        params: { width: 512, height: 512, clipContents: true, sizeMode: "fixed", pixelRatio: 1, memberOrder: [] },
        ...over,
    }
}

// Reducer: setVectorFrameSize

let harness: { graph: Graph; dispatch: (a: NodeGraphAction) => void } | null = null
function ReducerHarness({ initial }: { initial: Graph }) {
    const { graph, handleAction } = useGraphActions(initial)
    harness = { graph, dispatch: handleAction }
    return null
}
function dispatch(a: NodeGraphAction): void {
    harness!.dispatch(a)
    flushAll()
}

describe("vectorFrame pill - setVectorFrameSize reducer", () => {
    test("updates the node rect AND the Size params together", () => {
        const initial: Graph = { nodes: [makeFrameNode()], connections: [] }
        mountTestHarness(<ReducerHarness initial={initial} />)

        dispatch({ type: "setVectorFrameSize", nodeId: "vf1", width: 800, height: 300 })

        const n = harness!.graph.nodes.find(n => n.id === "vf1")!
        expect(n.width).toBe(800)
        expect(n.height).toBe(300)
        const params = n.params as { width: number; height: number }
        expect(params.width).toBe(800)
        expect(params.height).toBe(300)
    })

    test("clamps to >= 1 and rounds", () => {
        const initial: Graph = { nodes: [makeFrameNode()], connections: [] }
        mountTestHarness(<ReducerHarness initial={initial} />)
        dispatch({ type: "setVectorFrameSize", nodeId: "vf1", width: 0, height: 12.6 })
        const n = harness!.graph.nodes.find(n => n.id === "vf1")!
        expect(n.width).toBe(1)
        expect(n.height).toBe(13)
    })

    test("no-op when unchanged returns the same graph reference", () => {
        const initial: Graph = { nodes: [makeFrameNode()], connections: [] }
        mountTestHarness(<ReducerHarness initial={initial} />)
        const before = harness!.graph
        dispatch({ type: "setVectorFrameSize", nodeId: "vf1", width: 512, height: 512 })
        expect(harness!.graph).toBe(before)
    })
})

// On-board pill badge + popover

describe("vectorFrame pill - badge + popover", () => {
    test("badge shows the member count; popover opens on click", () => {
        const node = makeFrameNode()
        const members = [makePath("pA"), makePath("pB")]
        mountWithProviders(
            <VectorFrameNode node={node} isSelected={false} members={members} chrome={{ onSelect: () => {}, onMove: () => {} }} />,
        )

        expect(getText(`vector-frame-badge-count-${node.id}`)).toBe("2")
        expect(elementExists(`vector-frame-popover-${node.id}`)).toBe(false)

        click(`vector-frame-tab-hierarchy-${node.id}`)
        flushAll()
        expect(elementExists(`vector-frame-popover-${node.id}`)).toBe(true)
        expect(elementExists(`vfrow-pA`)).toBe(true)
        expect(elementExists(`vfrow-pB`)).toBe(true)
    })

    test("badge counts text members too", () => {
        const node = makeFrameNode()
        const texts: TextObject[] = [{ id: "tA", x: 10, y: 10, text: "Hi", fontFamily: "Helvetica", fontSize: 24, color: "#000000", frameId: "vf1" }]
        mountWithProviders(
            <VectorFrameNode node={node} isSelected={false} members={[makePath("pA")]} texts={texts} chrome={{ onSelect: () => {}, onMove: () => {} }} />,
        )
        expect(getText(`vector-frame-badge-count-${node.id}`)).toBe("2")
    })

    test("the row's ✕ deletes the member (#987)", () => {
        const node = makeFrameNode()
        const members = [makePath("pA")]
        const deleted: string[] = []
        mountWithProviders(
            <VectorFrameNode
                node={node}
                isSelected={false}
                members={members}
                chrome={{ onSelect: () => {}, onMove: () => {} }}
                onDeleteVectorPath={(id) => deleted.push(id)}
            />,
        )
        click(`vector-frame-tab-hierarchy-${node.id}`)
        flushAll()
        click(`vfrow-remove-pA`)
        flushAll()
        expect(deleted).toEqual(["pA"])
    })

    test("empty frame shows the empty-state hint", () => {
        const node = makeFrameNode()
        mountWithProviders(
            <VectorFrameNode node={node} isSelected={false} members={[]} chrome={{ onSelect: () => {}, onMove: () => {} }} />,
        )
        expect(getText(`vector-frame-badge-count-${node.id}`)).toBe("0")
        click(`vector-frame-tab-hierarchy-${node.id}`)
        flushAll()
        expect(elementExists(`vector-frame-popover-${node.id}`)).toBe(true)
        expect(elementExists(`vfrow-pA`)).toBe(false)
    })

    test("clicking the frame body deselects any selected vector", () => {
        const node = makeFrameNode()
        const sel: string[] = []
        mountWithProviders(
            <VectorFrameNode
                node={node}
                isSelected={false}
                members={[]}
                chrome={{ onSelect: () => {}, onMove: () => {} }}
                onSelectVectorPath={(id) => sel.push(id)}
            />,
        )
        click(`node-${node.id}`)
        flushAll()
        // "" is the deselect sentinel (the member store's select clears on an empty id).
        expect(sel).toContain("")
    })
})

// Pill tab tooltips (#619 field report: the pill-wide title tip covered the
// buttons, so hovering the layer count / play / kebab never named them)

describe("vectorFrame pill - per-tab tooltips", () => {
    function hudTitleAfterHover(wrapperId: string): string {
        hover(wrapperId)
        magerie.advanceTime(DWELL_DEFAULT_MS + 220)
        flushAll()
        advanceFrames(2)
        expectElement("tooltip").toBeVisible()
        const title = magerie.findElementByTestId("tooltip-title") as { getText?: () => string } | null
        return title?.getText?.() ?? ""
    }

    test("each tab names itself in the HUD", () => {
        const node = makeFrameNode({ label: "painted-landscape" })
        mountWithProviders(
            <TooltipProvider>
                <VectorFrameNode node={node} isSelected={false} members={[makePath("pA")]} chrome={{ onSelect: () => {}, onMove: () => {} }} />
            </TooltipProvider>,
        )
        advanceFrames(2)
        expect(hudTitleAfterHover(`vector-frame-tab-tip-hierarchy-${node.id}`)).toBe(tooltipRegistry["framePill.contents"].title)
        expect(hudTitleAfterHover(`vector-frame-tab-tip-color-${node.id}`)).toBe(tooltipRegistry["framePill.color"].title)
        expect(hudTitleAfterHover(`vector-frame-tab-tip-states-${node.id}`)).toBe(tooltipRegistry["framePill.animate"].title)
        expect(hudTitleAfterHover(`vector-frame-tab-tip-options-${node.id}`)).toBe(tooltipRegistry["framePill.options"].title)
    })
})

// Bottom-right resize handle (field request 2026-09-08): the Image node's
// gesture on the Frame, committed through setVectorFrameSize.

describe("vectorFrame - bottom-right resize handle", () => {
    test("shows only when selected; dragging it commits a larger Size through onSetVectorFrameSize", () => {
        const node = makeFrameNode()
        const sizes: Array<[string, number, number]> = []
        mountWithProviders(
            <VectorFrameNode node={node} isSelected={false} members={[]} chrome={{ onSelect: () => {}, onMove: () => {} }} getScale={() => 1}
                onSetVectorFrameSize={(id, w, h) => sizes.push([id, w, h])} />,
        )
        expect(elementExists(`resize-handle-${node.id}`)).toBe(false)
        mountWithProviders(
            <VectorFrameNode node={node} isSelected={true} members={[]} chrome={{ onSelect: () => {}, onMove: () => {} }} getScale={() => 1}
                onSetVectorFrameSize={(id, w, h) => sizes.push([id, w, h])} />,
        )
        expectElement(`resize-handle-${node.id}`).toBeVisible()
        // It STRADDLES the corner (field 2026-09-12): a Frame's members paint
        // in the overlay above every node slot, so a handle tucked inside the
        // body was buried by the art. Centred on the corner, its outer half is
        // always clear of the contents.
        const bodyRect = getRect(`node-${node.id}`)
        const handleRect = getRect(`resize-handle-${node.id}`)
        expect(Math.abs((handleRect.x + handleRect.width / 2) - (bodyRect.x + bodyRect.width)) <= 1).toBe(true)
        expect(Math.abs((handleRect.y + handleRect.height / 2) - (bodyRect.y + bodyRect.height)) <= 1).toBe(true)
        const before = getRect(`node-${node.id}`)
        expect(magerie.injectDragOnElement(`resize-handle-${node.id}`, 60, 40)).toBe(true)
        flushAll()
        expect(sizes).toHaveLength(1)
        expect(sizes[0][0]).toBe(node.id)
        expect(sizes[0][1] > 512).toBe(true)
        expect(sizes[0][2] > 512).toBe(true)
        expect(before.width).toBe(512)
    })
})
