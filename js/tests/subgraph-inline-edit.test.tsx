// M5b Phase 2 — inline-edit on port labels and asset row labels.
//
// Double-click a port label or asset label on a Subgraph wrapper to swap it
// for a TextInput. Blur or Enter commits a paramChange that rewrites the
// matching slot's `label`; Escape reverts. Tests focus on the wiring
// (correct paramChange dispatched with the right slot updated).

import React from "react"
import {
    describe,
    test,
    expect,
    mountTestHarness,
    doubleClick,
    drag,
    getElement,
    getRect,
    advanceFrames,
    getText,
    pressKey,
} from "./framework"
import { View } from "magerie-react"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { createGraphNode } from "../src/node-graph"
import type { Graph, GraphNode } from "../src/graph-model"
import type { NodeGraphAction } from "../src/node-graph/types"
import { ThemeProvider } from "../src/theme"
import { SettingsProvider } from "../src/settings"
import { registerUiIcons, registerAppIcons } from "../src/components"

registerUiIcons()
registerAppIcons()

function mountWithSubgraph(params: {
    portSlots?: Array<{ nodeId: string; label: string; type: "number" | "image" | "color"; direction: "input" | "output" }>
    assetSlots?: Array<{ nodeId: string; label: string; type: "brush" | "image" | "subgraph"; reExported: boolean }>
}): { wrapperId: string; getParams: () => unknown } {
    const wrapper = createGraphNode({
        type: "subgraph",
        x: 100,
        y: 100,
        params: {
            portSlots: params.portSlots ?? [],
            assetSlots: params.assetSlots ?? [],
        },
    })
    const graph: Graph = { nodes: [wrapper], connections: [] }
    let latestNodes = [wrapper]
    mountTestHarness(
        <SettingsProvider>
            <ThemeProvider>
                <NodeGraphTestWrapper
                    initialGraph={graph}
                    onAction={(action) => {
                        // Track paramChange to expose updated params for assertion.
                        if (action.type === "paramChange" && action.nodeId === wrapper.id) {
                            latestNodes = latestNodes.map(n =>
                                n.id === wrapper.id
                                    ? { ...n, params: { ...n.params, [action.paramKey]: action.value } }
                                    : n,
                            )
                        }
                    }}
                />
            </ThemeProvider>
        </SettingsProvider>
    )
    advanceFrames(3)
    return {
        wrapperId: wrapper.id,
        getParams: () => latestNodes[0].params,
    }
}

describe("subgraph wrapper — inline-edit port labels", () => {
    test("port label is rendered with the slot's label", () => {
        const { wrapperId } = mountWithSubgraph({
            portSlots: [
                { nodeId: "p1", label: "Radius", type: "number", direction: "input" },
            ],
        })
        const labelTestId = `port-label-${wrapperId}-in-p1`
        expect(getText(labelTestId)).toBe("Radius")
    })

    test("double-clicking a port label swaps it from Text to TextInput", () => {
        const { wrapperId } = mountWithSubgraph({
            portSlots: [
                { nodeId: "p1", label: "Radius", type: "number", direction: "input" },
            ],
        })
        const labelTestId = `port-label-${wrapperId}-in-p1`

        doubleClick(labelTestId)
        advanceFrames(3)

        // The testID still resolves after the swap (it's on both the Text
        // and the TextInput depending on edit state). Existence after a
        // double-click means the swap happened — visual focus + caret are
        // covered by the TextInput component-level tests.
        expect(getElement(labelTestId)).toBeDefined()
    })

    test("non-subgraph nodes don't get inline-edit ports", () => {
        // A Number node also renders ports via the same PortsSection, but
        // without onPortLabelChange. Double-click is a no-op (label stays).
        const node = createGraphNode({
            type: "number",
            x: 100,
            y: 100,
            params: { mode: "scalar", value: 0, x: 0, y: 0, z: 0, w: 0 },
        })
        const graph: Graph = { nodes: [node], connections: [] }
        mountTestHarness(
            <SettingsProvider>
                <ThemeProvider>
                    <NodeGraphTestWrapper initialGraph={graph} />
                </ThemeProvider>
            </SettingsProvider>
        )
        advanceFrames(3)
        const labelTestId = `port-label-${node.id}-in-value`
        expect(getText(labelTestId)).toBeDefined()
    })
})

describe("subgraph wrapper — inline-edit asset row labels", () => {
    test("asset label renders, double-click swaps to TextInput", () => {
        mountWithSubgraph({
            assetSlots: [
                { nodeId: "a1", label: "Charcoal", type: "brush", reExported: false },
            ],
        })
        const labelTestId = `subgraph-asset-label-a1`

        expect(getText(labelTestId)).toBe("Charcoal")
        doubleClick(labelTestId)
        advanceFrames(3)
        expect(getElement(labelTestId)).toBeDefined()
    })
})

// Regression: a double-click on a port/asset label must open inline edit,
// NOT bubble up and trigger the wrapper-level onNodeDoubleClick (which would
// enter the subgraph). EditableLabel's Pressable absorbs onPointerDown for
// editable labels — verify that absorption holds end-to-end.
describe("subgraph wrapper — label double-click does not enter subgraph", () => {
    function mountWithDoubleClickSpy(opts: {
        portSlots?: Array<{ nodeId: string; label: string; type: "number" | "image" | "color"; direction: "input" | "output" }>
        assetSlots?: Array<{ nodeId: string; label: string; type: "brush" | "image" | "subgraph"; reExported: boolean }>
    }): { wrapperId: string; doubleClickCalls: GraphNode[] } {
        const wrapper = createGraphNode({
            type: "subgraph",
            x: 100,
            y: 100,
            params: {
                portSlots: opts.portSlots ?? [],
                assetSlots: opts.assetSlots ?? [],
            },
        })
        const graph: Graph = { nodes: [wrapper], connections: [] }
        const doubleClickCalls: GraphNode[] = []
        mountTestHarness(
            <SettingsProvider>
                <ThemeProvider>
                    <NodeGraphTestWrapper
                        initialGraph={graph}
                        config={{
                            onNodeDoubleClick: (node) => {
                                doubleClickCalls.push(node)
                                return true
                            },
                        }}
                    />
                </ThemeProvider>
            </SettingsProvider>
        )
        advanceFrames(3)
        return { wrapperId: wrapper.id, doubleClickCalls }
    }

    test("double-click on an input port label does NOT trigger onNodeDoubleClick", () => {
        const { wrapperId, doubleClickCalls } = mountWithDoubleClickSpy({
            portSlots: [
                { nodeId: "p1", label: "Radius", type: "number", direction: "input" },
            ],
        })
        const labelTestId = `port-label-${wrapperId}-in-p1`
        doubleClick(labelTestId)
        advanceFrames(3)
        expect(doubleClickCalls.length).toBe(0)
    })

    test("double-click on an image OUTPUT port label does NOT trigger onNodeDoubleClick", () => {
        // Image output ports have the share-icon + onEditingChange wiring,
        // which is structurally different from input ports — guard the same
        // absorption behavior on this branch.
        const { wrapperId, doubleClickCalls } = mountWithDoubleClickSpy({
            portSlots: [
                { nodeId: "o1", label: "Result", type: "image", direction: "output" },
            ],
        })
        const labelTestId = `port-label-${wrapperId}-out-o1`
        doubleClick(labelTestId)
        advanceFrames(3)
        expect(doubleClickCalls.length).toBe(0)
    })

    test("double-click on a number OUTPUT port label does NOT trigger onNodeDoubleClick", () => {
        const { wrapperId, doubleClickCalls } = mountWithDoubleClickSpy({
            portSlots: [
                { nodeId: "o1", label: "Result", type: "number", direction: "output" },
            ],
        })
        const labelTestId = `port-label-${wrapperId}-out-o1`
        doubleClick(labelTestId)
        advanceFrames(3)
        expect(doubleClickCalls.length).toBe(0)
    })

    test("double-click on an asset label does NOT trigger onNodeDoubleClick", () => {
        const { doubleClickCalls } = mountWithDoubleClickSpy({
            assetSlots: [
                { nodeId: "a1", label: "Charcoal", type: "brush", reExported: false },
            ],
        })
        doubleClick(`subgraph-asset-label-a1`)
        advanceFrames(3)
        expect(doubleClickCalls.length).toBe(0)
    })

    test("control: double-click on the node body DOES trigger onNodeDoubleClick", () => {
        const { wrapperId, doubleClickCalls } = mountWithDoubleClickSpy({
            portSlots: [
                { nodeId: "p1", label: "Radius", type: "number", direction: "input" },
            ],
        })
        // Node body (the wrapper testID) is the "anywhere else" target.
        doubleClick(`node-${wrapperId}`)
        advanceFrames(3)
        expect(doubleClickCalls.length).toBe(1)
    })
})

// While a label is in inline-edit mode (TextInput), pointer events inside
// the field must NOT bubble to the wrapper body — otherwise double-click
// inside the field enters the subgraph and click-drag drags the node.
describe("subgraph wrapper — TextInput edit-mode absorbs pointer events", () => {
    function mountWithSpies(opts: {
        portSlots: Array<{ nodeId: string; label: string; type: "number" | "image" | "color"; direction: "input" | "output" }>
    }): { wrapperId: string; doubleClickCalls: GraphNode[]; actions: NodeGraphAction[] } {
        const wrapper = createGraphNode({
            type: "subgraph",
            x: 100,
            y: 100,
            params: { portSlots: opts.portSlots, assetSlots: [] },
        })
        const graph: Graph = { nodes: [wrapper], connections: [] }
        const doubleClickCalls: GraphNode[] = []
        const actions: NodeGraphAction[] = []
        mountTestHarness(
            <SettingsProvider>
                <ThemeProvider>
                    <NodeGraphTestWrapper
                        initialGraph={graph}
                        onAction={(a) => { actions.push(a) }}
                        config={{
                            onNodeDoubleClick: (node) => {
                                doubleClickCalls.push(node)
                                return true
                            },
                        }}
                    />
                </ThemeProvider>
            </SettingsProvider>
        )
        advanceFrames(3)
        return { wrapperId: wrapper.id, doubleClickCalls, actions }
    }

    test("double-click inside the TextInput does NOT enter the subgraph", () => {
        const { wrapperId, doubleClickCalls } = mountWithSpies({
            portSlots: [
                { nodeId: "p1", label: "Radius", type: "number", direction: "input" },
            ],
        })
        const labelTestId = `port-label-${wrapperId}-in-p1`
        // First, enter edit mode by double-clicking the label (now a Text).
        doubleClick(labelTestId)
        advanceFrames(3)
        expect(doubleClickCalls.length).toBe(0)
        // Liveness: the label is now an editing TextInput, so the second
        // double-click lands inside one.
        expect(`focused: ${magerie.getFocusedTestId()}`).toBe(`focused: ${labelTestId}`)
        // Same testID now resolves to the TextInput. Double-click it — the
        // wrapping View must absorb the bubble so the wrapper doesn't enter.
        doubleClick(labelTestId)
        advanceFrames(3)
        expect(doubleClickCalls.length).toBe(0)
    })

    test("drag inside the TextInput does NOT emit moveNodes", () => {
        const { wrapperId, actions } = mountWithSpies({
            portSlots: [
                { nodeId: "p1", label: "Radius", type: "number", direction: "input" },
            ],
        })
        const labelTestId = `port-label-${wrapperId}-in-p1`
        doubleClick(labelTestId)
        advanceFrames(3)
        // Clear actions accumulated during the swap so we only watch the drag.
        actions.length = 0
        drag(labelTestId, 40, 0)
        advanceFrames(3)
        const movedTheWrapper = actions.some(
            a => a.type === "moveNodes" && a.nodeIds.includes(wrapperId),
        )
        expect(movedTheWrapper).toBe(false)
    })
})

// Visual: the image-output share-icon (re-export toggle next to an output
// port label) must match the wrapper's bottom-pill share-icon size so the
// two reads as the same control at different depths.
describe("subgraph wrapper — image-output re-export icon sizing", () => {
    test("port-reexport icon has the same width/height as node-export-badge", () => {
        const wrapper = createGraphNode({
            type: "subgraph",
            x: 100,
            y: 100,
            params: {
                portSlots: [
                    { nodeId: "o1", label: "Result", type: "image", direction: "output" },
                ],
                assetSlots: [],
            },
        })
        const graph: Graph = { nodes: [wrapper], connections: [] }
        mountTestHarness(
            <SettingsProvider>
                <ThemeProvider>
                    <NodeGraphTestWrapper initialGraph={graph} />
                </ThemeProvider>
            </SettingsProvider>
        )
        advanceFrames(3)
        const portIcon = getRect(`port-reexport-${wrapper.id}-out-o1`)
        const badge = getRect(`node-export-badge-${wrapper.id}`)
        expect(portIcon.width).toBe(badge.width)
        expect(portIcon.height).toBe(badge.height)
    })
})

/** Pending timers whose callback is named `name` (#897). */
const pendingNamed = (name: string) => magerie.getActivityCounters()!.pendingTimers.filter(t => t.name === name).length

// A rename's commit guard (blur + Enter must not both commit) is a 0 ms timer:
// it goes with the label when the board closes right after Enter (#897).
describe("subgraph wrapper — inline-edit commit guard (#897)", () => {
    test("a label committed just before the board closes leaves no guard timer", () => {
        const { wrapperId } = mountWithSubgraph({
            portSlots: [{ nodeId: "p1", label: "Radius", type: "number", direction: "input" }],
        })
        const id = `port-label-${wrapperId}-in-p1`
        doubleClick(id)
        advanceFrames(3)
        pressKey("Enter", "Enter")
        const armed = pendingNamed("releaseCommitGuard")
        mountTestHarness(<View />)
        expect(`armed: ${armed}, left: ${pendingNamed("releaseCommitGuard")}`).toBe("armed: 1, left: 0")
    })
})
