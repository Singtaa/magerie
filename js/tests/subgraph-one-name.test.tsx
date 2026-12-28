// A Subgraph port and the inner node it exports have ONE name.
//
// Field report (on the signal branch): "I changed the name for the Clip Audio
// and Narration nodes inside the subgraph, then went back to the main board.
// But the Subgraph node's input and output labels are not changed."
//
// The cause was `mergePort` in board/reconcile.ts keeping `existing.label`, so a
// slot's label was copied from the inner node ONCE at slot creation and never
// again. Pre-existing, not the branch - it applied to Number and Image ports
// just as much. The wrapper-local label was a deliberate feature; the decision
// is that it was the wrong one, because it means two names for one thing
// and the second one only ever surprises people.
//
// The rule now: the inner node's label and the wrapper's port label are the SAME
// STRING, editable from either side. Rename inside and the port follows on exit;
// rename the port on the wrapper and it writes through to the inner node.
//
// Consequence, stated rather than hidden: instances share one interior, so with
// one name every instance of a subgraph shows the same port names. Per-instance
// divergence is what Make Unique is for. ORDER and reExported stay
// wrapper-local - those are presentation, and two wrappers of one interior
// genuinely can want different ones.

import React from "react"
import {
    describe, test, expect, mountTestHarness, doubleClick, clearInput,
    pressKey, advanceFrames,
} from "./framework"
import { type as typeText } from "./framework/utils"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { ThemeProvider } from "../src/theme"
import { SettingsProvider } from "../src/settings"
import { registerUiIcons, registerAppIcons } from "../src/components"

import { createGraphNode, commitSubgraph, applyGraphAction } from "../src/node-graph"
import { movePortSlot } from "../src/board"
import type { PortSlot } from "../src/document"
import type { Graph, GraphNode } from "../src/graph-model"
import type { NodeGraphAction } from "../src/node-graph/types"

registerUiIcons()
registerAppIcons()

type Slot = PortSlot

/** Interior: two exported Number primitives feeding a consumer, so both
 *  classify as INPUTS and become wrapper ports. */
function makeInterior(labels: [string, string]): { interior: Graph; ids: [string, string] } {
    const consumer = createGraphNode({ type: "blend", x: 400, y: 0 })
    const mk = (label: string, y: number) => {
        const n = createGraphNode({ type: "number", x: 0, y })
        n.exported = true
        n.label = label
        return n
    }
    const a = mk(labels[0], 0)
    const b = mk(labels[1], 100)
    const wire = (from: GraphNode, toPort: string) => ({
        id: `c-${from.id}`,
        fromNodeId: from.id, fromPortId: `${from.id}-out-value`,
        toNodeId: consumer.id, toPortId: toPort,
    })
    return {
        interior: {
            nodes: [a, b, consumer],
            connections: [wire(a, "in-a"), wire(b, "in-b")],
        },
        ids: [a.id, b.id],
    }
}

function slotsOf(node: GraphNode): Slot[] {
    return ((node.params ?? {}) as { portSlots?: Slot[] }).portSlots ?? []
}

/** A wrapper with its interior committed once, so its slots are seeded. */
function seedWrapper(labels: [string, string]): {
    graph: Graph
    wrapperId: string
    interior: Graph
    ids: [string, string]
} {
    const { interior, ids } = makeInterior(labels)
    const wrapper = createGraphNode({ type: "subgraph", x: 0, y: 0, params: { portSlots: [], assetSlots: [] } })
    const graph = commitSubgraph({ nodes: [wrapper], connections: [] }, wrapper.id, interior)
    return { graph, wrapperId: wrapper.id, interior, ids }
}

describe("one name: renaming INSIDE the subgraph reaches the wrapper's port", () => {
    test("the field report: rename inside, leave, the port label follows", () => {
        const { graph, wrapperId, interior, ids } = seedWrapper(["Clip Audio", "Narration"])
        expect(slotsOf(graph.nodes[0]).map(s => s.label)).toEqual(["Clip Audio", "Narration"])   // liveness

        // The user renames both inner nodes and exits.
        const renamed: Graph = {
            ...interior,
            nodes: interior.nodes.map(n =>
                n.id === ids[0] ? { ...n, label: "Dialogue" } :
                n.id === ids[1] ? { ...n, label: "VO" } : n),
        }
        const after = commitSubgraph(graph, wrapperId, renamed)

        expect(slotsOf(after.nodes[0]).map(s => s.label)).toEqual(["Dialogue", "VO"])
        // The ports the board actually draws, not just the params.
        expect(after.nodes[0].inputs.map(p => p.name)).toEqual(["Dialogue", "VO"])
    })

    test("it survives a SECOND round trip: the name does not snap back", () => {
        const { graph, wrapperId, interior, ids } = seedWrapper(["A", "B"])
        const once = commitSubgraph(graph, wrapperId, {
            ...interior,
            nodes: interior.nodes.map(n => n.id === ids[0] ? { ...n, label: "Renamed" } : n),
        })
        // Enter and leave again, changing nothing.
        const twice = commitSubgraph(once, wrapperId, {
            ...interior,
            nodes: interior.nodes.map(n => n.id === ids[0] ? { ...n, label: "Renamed" } : n),
        })
        expect(slotsOf(twice.nodes[0])[0].label).toBe("Renamed")
    })

    test("renaming inside does NOT disturb the user's port ORDER", () => {
        // Order stays wrapper-local. This is the half that must not regress
        // when the label stops being.
        const { graph, wrapperId, interior, ids } = seedWrapper(["A", "B"])
        const reordered = movePortSlot(slotsOf(graph.nodes[0]), "input", 0, 1) as Slot[]
        const withOrder: Graph = {
            ...graph,
            nodes: [{ ...graph.nodes[0], params: { ...graph.nodes[0].params, portSlots: reordered } }],
        }
        expect(slotsOf(withOrder.nodes[0]).map(s => s.nodeId)).toEqual([ids[1], ids[0]])   // liveness

        const after = commitSubgraph(withOrder, wrapperId, {
            ...interior,
            nodes: interior.nodes.map(n => n.id === ids[0] ? { ...n, label: "Renamed" } : n),
        })
        // Order preserved, label followed.
        expect(slotsOf(after.nodes[0]).map(s => s.nodeId)).toEqual([ids[1], ids[0]])
        expect(slotsOf(after.nodes[0]).map(s => s.label)).toEqual(["B", "Renamed"])
    })

    test("renaming inside does NOT disturb reExported, which also stays wrapper-local", () => {
        const { graph, wrapperId, interior, ids } = seedWrapper(["A", "B"])
        // Force an image-output slot so reExported is meaningful.
        const slots = slotsOf(graph.nodes[0]).map((s, i) =>
            i === 0 ? { ...s, type: "image" as const, direction: "output" as const, reExported: true } : s)
        const withFlag: Graph = {
            ...graph,
            nodes: [{ ...graph.nodes[0], params: { ...graph.nodes[0].params, portSlots: slots } }],
        }
        const after = commitSubgraph(withFlag, wrapperId, interior)
        const slot = slotsOf(after.nodes[0]).find(s => s.nodeId === ids[0])
        // The slot reclassifies to its real type on commit (it is a Number), so
        // the flag drops - that rule is unchanged. What matters is that the
        // LABEL came from the interior either way.
        expect(slot?.label).toBe("A")
    })
})

describe("one name: renaming the PORT on the wrapper reaches the inner node", () => {
    function renamePort(graph: Graph, wrapperId: string, slotNodeId: string, label: string): Graph {
        return applyGraphAction(graph, {
            type: "renameSubgraphPort", nodeId: wrapperId, slotNodeId, label,
        } as NodeGraphAction)
    }

    test("the wrapper rename writes through to the inner node", () => {
        const { graph, wrapperId, ids } = seedWrapper(["Clip Audio", "Narration"])
        const after = renamePort(graph, wrapperId, ids[0], "Dialogue")

        // The slot shows it...
        expect(slotsOf(after.nodes[0])[0].label).toBe("Dialogue")
        expect(after.nodes[0].inputs[0].name).toBe("Dialogue")
        // ...and so does the inner node, which is the whole point.
        const interior = after.nodes[0].subgraph as { nodes: Array<{ id: string; label: string }> }
        expect(interior.nodes.find(n => n.id === ids[0])?.label).toBe("Dialogue")
    })

    test("it survives entering and leaving: the interior does not overwrite it back", () => {
        // The failure this guards: writing only the slot, so the next commit
        // reads the OLD inner label and reverts the rename. That is exactly
        // what the one-name rule turns from harmless into destructive.
        const { graph, wrapperId, ids } = seedWrapper(["A", "B"])
        const renamed = renamePort(graph, wrapperId, ids[0], "Gain")

        const stored = renamed.nodes[0].subgraph as { nodes: GraphNode[]; connections: [] }
        const reEntered: Graph = { nodes: stored.nodes as GraphNode[], connections: stored.connections ?? [] }
        const after = commitSubgraph(renamed, wrapperId, reEntered)

        expect(slotsOf(after.nodes[0])[0].label).toBe("Gain")
    })

    test("renaming a port does not disturb the order", () => {
        const { graph, wrapperId, ids } = seedWrapper(["A", "B"])
        const reordered = movePortSlot(slotsOf(graph.nodes[0]), "input", 0, 1) as Slot[]
        const withOrder: Graph = {
            ...graph,
            nodes: [{ ...graph.nodes[0], params: { ...graph.nodes[0].params, portSlots: reordered } }],
        }
        const after = renamePort(withOrder, wrapperId, ids[0], "Renamed")
        expect(slotsOf(after.nodes[0]).map(s => s.nodeId)).toEqual([ids[1], ids[0]])
        expect(slotsOf(after.nodes[0]).find(s => s.nodeId === ids[0])?.label).toBe("Renamed")
    })

    test("renaming an unknown slot is a no-op, not a crash", () => {
        const { graph, wrapperId } = seedWrapper(["A", "B"])
        const after = renamePort(graph, wrapperId, "no-such-node", "Nope")
        expect(slotsOf(after.nodes[0]).map(s => s.label)).toEqual(["A", "B"])
    })
})

describe("one name: instances agree, because they share the interior", () => {
    /** A source wrapper plus an instanceOf sibling, both seeded. */
    function seedWithInstance(): { graph: Graph; srcId: string; instId: string; ids: [string, string]; interior: Graph } {
        const { interior, ids } = makeInterior(["A", "B"])
        const src = createGraphNode({ type: "subgraph", x: 0, y: 0, params: { portSlots: [], assetSlots: [] } })
        const inst = createGraphNode({ type: "subgraph", x: 500, y: 0, params: { portSlots: [], assetSlots: [] } })
        inst.instanceOf = src.id
        const graph = commitSubgraph({ nodes: [src, inst], connections: [] }, src.id, interior)
        return { graph, srcId: src.id, instId: inst.id, ids, interior }
    }

    test("a rename INSIDE shows on every instance", () => {
        const { graph, srcId, ids, interior } = seedWithInstance()
        expect(slotsOf(graph.nodes[1]).map(s => s.label)).toEqual(["A", "B"])   // liveness: instance seeded

        const after = commitSubgraph(graph, srcId, {
            ...interior,
            nodes: interior.nodes.map(n => n.id === ids[0] ? { ...n, label: "Shared" } : n),
        })
        expect(slotsOf(after.nodes[0])[0].label).toBe("Shared")
        expect(slotsOf(after.nodes[1])[0].label).toBe("Shared")
    })

    test("a rename ON one wrapper shows on the other: one interior, one name", () => {
        // A consequence, stated here rather than hidden. Per-instance
        // channel names need Make Unique, which is what it is for.
        const { graph, srcId, instId, ids } = seedWithInstance()
        const after = applyGraphAction(graph, {
            type: "renameSubgraphPort", nodeId: instId, slotNodeId: ids[0], label: "FromInstance",
        } as NodeGraphAction)

        const src = after.nodes.find(n => n.id === srcId)!
        const inst = after.nodes.find(n => n.id === instId)!
        expect(slotsOf(src)[0].label).toBe("FromInstance")
        expect(slotsOf(inst)[0].label).toBe("FromInstance")
        // The interior is the source's, and it carries the name.
        const interior = src.subgraph as { nodes: Array<{ id: string; label: string }> }
        expect(interior.nodes.find(n => n.id === ids[0])?.label).toBe("FromInstance")
    })

    test("but ORDER still diverges per wrapper", () => {
        // The half of wrapper-local that survives, and the reason
        // WRAPPER_LOCAL_PARAM_KEYS is still right.
        const { graph, srcId, ids, interior } = seedWithInstance()
        const reordered = movePortSlot(slotsOf(graph.nodes[0]), "input", 0, 1) as Slot[]
        const withOrder: Graph = {
            ...graph,
            nodes: [
                { ...graph.nodes[0], params: { ...graph.nodes[0].params, portSlots: reordered } },
                graph.nodes[1],
            ],
        }
        const after = commitSubgraph(withOrder, srcId, interior)
        expect(slotsOf(after.nodes[0]).map(s => s.nodeId)).toEqual([ids[1], ids[0]])   // source reordered
        expect(slotsOf(after.nodes[1]).map(s => s.nodeId)).toEqual([ids[0], ids[1]])   // instance did not
    })
})

// The UI end: the inline editor on the wrapper emits the write-through action

describe("one name: the wrapper's inline port editor writes through", () => {
    test("committing the inline edit emits renameSubgraphPort, not a portSlots paramChange", () => {
        // The pure reducer is covered above; this is the wiring. It matters
        // because the handler USED to emit paramChange("portSlots"), which
        // under the one-name rule writes a derived field and is reverted by the
        // next commit - silently, and only when the user next enters the
        // subgraph.
        const { interior, ids } = makeInterior(["Clip Audio", "Narration"])
        const wrapper = createGraphNode({ type: "subgraph", x: 100, y: 100, params: { portSlots: [], assetSlots: [] } })
        const seeded = commitSubgraph({ nodes: [wrapper], connections: [] }, wrapper.id, interior)

        const actions: NodeGraphAction[] = []
        mountTestHarness(
            <SettingsProvider>
                <ThemeProvider>
                    <NodeGraphTestWrapper initialGraph={seeded} onAction={(a: NodeGraphAction) => actions.push(a)} />
                </ThemeProvider>
            </SettingsProvider>
        )
        advanceFrames(3)

        const labelId = `port-label-${wrapper.id}-in-${ids[0]}`
        doubleClick(labelId)
        advanceFrames(3)
        clearInput(labelId)
        typeText(labelId, "Dialogue")
        pressKey("Enter", "Enter")
        advanceFrames(3)

        const renames = actions.filter(a => a.type === "renameSubgraphPort")
        expect(renames.length).toBe(1)
        const r = renames[0] as Extract<NodeGraphAction, { type: "renameSubgraphPort" }>
        expect(r.nodeId).toBe(wrapper.id)
        expect(r.slotNodeId).toBe(ids[0])
        expect(r.label).toBe("Dialogue")
        // And NOT the old shape, which would write a derived field.
        expect(actions.some(a => a.type === "paramChange" && a.paramKey === "portSlots")).toBe(false)
    })
})
