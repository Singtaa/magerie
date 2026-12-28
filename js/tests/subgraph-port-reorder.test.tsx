// Subgraph wrapper: drag-to-reorder I/O ports.
//
// The wrapper's `params.portSlots` array IS the display order: portSlotsToPorts
// walks it and pushes each slot onto inputs or outputs, so a slot's row is its
// index among its own direction. Reordering is therefore a permutation of that
// array, persisted like any other param, and reconcileSubgraphSlots already
// preserves it across subgraph commits ("existing order first, new slots
// appended").
//
// Three layers, each with its own failure mode:
//   1. `movePortSlot`: the pure permutation. Must not disturb the OTHER
//      direction's slots, which interleave freely in the same array.
//   2. The drag gesture: grab handle, live preview, one committed paramChange.
//   3. The keyboard alternative: focus a handle, Arrow keys move the slot.

import React from "react"
import {
    describe,
    test,
    expect,
    mountTestHarness,
    drag,
    pointerSequence,
    pressKey,
    getRect,
    elementExists,
    advanceFrames,
} from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { createGraphNode, applyGraphAction, commitSubgraph } from "../src/node-graph"
import { movePortSlot, portSlotDirectionIndex } from "../src/board"
import type { PortSlot } from "../src/document"
import type { Graph } from "../src/graph-model"
import type { NodeGraphAction } from "../src/node-graph/types"
import { ThemeProvider } from "../src/theme"
import { SettingsProvider } from "../src/settings"
import { registerUiIcons, registerAppIcons } from "../src/components"

registerUiIcons()
registerAppIcons()

type Slot = PortSlot

function slot(nodeId: string, label: string, direction: "input" | "output", type: Slot["type"] = "number"): Slot {
    return { nodeId, label, type, direction }
}

// 1. The pure permutation

describe("movePortSlot — permutes one direction, leaves the other alone", () => {
    test("moves an input down among inputs", () => {
        const slots = [slot("a", "A", "input"), slot("b", "B", "input"), slot("c", "C", "input")]
        const next = movePortSlot(slots, "input", 0, 2)
        expect(next.map(s => s.nodeId)).toEqual(["b", "c", "a"])
    })

    test("moves an input up among inputs", () => {
        const slots = [slot("a", "A", "input"), slot("b", "B", "input"), slot("c", "C", "input")]
        const next = movePortSlot(slots, "input", 2, 0)
        expect(next.map(s => s.nodeId)).toEqual(["c", "a", "b"])
    })

    test("INTERLEAVED: moving an input does not disturb the outputs", () => {
        // The failure this test exists for: rewriting the array as
        // [...inputs, ...outputs] passes a naive "inputs are in the right
        // order" assertion while silently reordering every output.
        const slots = [
            slot("i1", "In 1", "input"),
            slot("o1", "Out 1", "output"),
            slot("i2", "In 2", "input"),
            slot("o2", "Out 2", "output"),
            slot("i3", "In 3", "input"),
        ]
        const next = movePortSlot(slots, "input", 0, 2)
        // Inputs permuted...
        expect(next.filter(s => s.direction === "input").map(s => s.nodeId)).toEqual(["i2", "i3", "i1"])
        // ...outputs untouched, and still at the SAME array positions.
        expect(next.filter(s => s.direction === "output").map(s => s.nodeId)).toEqual(["o1", "o2"])
        expect(next[1].nodeId).toBe("o1")
        expect(next[3].nodeId).toBe("o2")
    })

    test("indices are direction-relative, not array-absolute", () => {
        // Output 0 is at array index 1. Moving "output 0 -> output 1" must
        // read those as output positions.
        const slots = [
            slot("i1", "In 1", "input"),
            slot("o1", "Out 1", "output"),
            slot("o2", "Out 2", "output"),
        ]
        const next = movePortSlot(slots, "output", 0, 1)
        expect(next.map(s => s.nodeId)).toEqual(["i1", "o2", "o1"])
    })

    test("a no-op or out-of-range move returns the SAME reference, so callers can skip the paramChange", () => {
        const slots = [slot("a", "A", "input"), slot("b", "B", "input")]
        expect(movePortSlot(slots, "input", 1, 1)).toBe(slots)
        expect(movePortSlot(slots, "input", 0, 5)).toBe(slots)
        expect(movePortSlot(slots, "input", -1, 0)).toBe(slots)
        expect(movePortSlot(slots, "output", 0, 1)).toBe(slots)   // no outputs at all
    })

    test("portSlotDirectionIndex counts within the direction only", () => {
        const slots = [
            slot("i1", "In 1", "input"),
            slot("o1", "Out 1", "output"),
            slot("i2", "In 2", "input"),
        ]
        expect(portSlotDirectionIndex(slots, "input", "i2")).toBe(1)
        expect(portSlotDirectionIndex(slots, "output", "o1")).toBe(0)
        expect(portSlotDirectionIndex(slots, "input", "o1")).toBe(-1)
        expect(portSlotDirectionIndex(slots, "input", "nope")).toBe(-1)
    })
})

// 2 + 3. The wrapper on the board

function mountWrapper(portSlots: Slot[], scale?: number): {
    wrapperId: string
    slots: () => Slot[]
    paramChanges: () => Array<Extract<NodeGraphAction, { type: "paramChange" }>>
} {
    const wrapper = createGraphNode({
        type: "subgraph",
        x: 120,
        y: 120,
        params: { portSlots, assetSlots: [] },
    })
    const graph: Graph = { nodes: [wrapper], connections: [] }
    let current = portSlots
    const changes: Array<Extract<NodeGraphAction, { type: "paramChange" }>> = []
    mountTestHarness(
        <SettingsProvider>
            <ThemeProvider>
                <NodeGraphTestWrapper
                    initialGraph={graph}
                    initialViewport={scale === undefined ? undefined : { x: 0, y: 0, scale }}
                    onAction={(action: NodeGraphAction) => {
                        if (action.type === "paramChange" && action.nodeId === wrapper.id && action.paramKey === "portSlots") {
                            changes.push(action)
                            current = action.value as Slot[]
                        }
                    }}
                />
            </ThemeProvider>
        </SettingsProvider>
    )
    advanceFrames(3)
    return { wrapperId: wrapper.id, slots: () => current, paramChanges: () => changes }
}

/** Vertical pitch between two port rows, measured rather than assumed: the row
 *  height is a theme constant and Windows text metrics move it. */
function rowPitch(wrapperId: string, aSuffix: string, bSuffix: string): number {
    return getRect(`port-reorder-handle-${wrapperId}-${bSuffix}`).y
        - getRect(`port-reorder-handle-${wrapperId}-${aSuffix}`).y
}

describe("subgraph wrapper — the reorder grab affordance", () => {
    test("every port row on a side with more than one port has a reorder handle", () => {
        const { wrapperId } = mountWrapper([
            slot("i1", "In 1", "input"),
            slot("i2", "In 2", "input"),
            slot("o1", "Out 1", "output"),
            slot("o2", "Out 2", "output"),
        ])
        for (const suffix of ["in-i1", "in-i2", "out-o1", "out-o2"]) {
            expect(elementExists(`port-reorder-handle-${wrapperId}-${suffix}`)).toBe(true)
        }
    })

    test("a lone port on its side has NO handle: there is nowhere to move it", () => {
        // Not cosmetic. A handle that cannot do anything is a control the user
        // tries, and a drag that always no-ops reads as a broken affordance.
        const { wrapperId } = mountWrapper([
            slot("i1", "In 1", "input"),
            slot("o1", "Out 1", "output"),
            slot("o2", "Out 2", "output"),
        ])
        expect(elementExists(`port-reorder-handle-${wrapperId}-in-i1`)).toBe(false)
        expect(elementExists(`port-reorder-handle-${wrapperId}-out-o1`)).toBe(true)
        expect(elementExists(`port-reorder-handle-${wrapperId}-out-o2`)).toBe(true)
    })

    test("a non-subgraph node's ports get no handles at all", () => {
        const blur = createGraphNode({ type: "blur", x: 100, y: 100 })
        const graph: Graph = { nodes: [blur], connections: [] }
        mountTestHarness(
            <SettingsProvider>
                <ThemeProvider>
                    <NodeGraphTestWrapper initialGraph={graph} />
                </ThemeProvider>
            </SettingsProvider>
        )
        advanceFrames(3)
        for (const p of [...blur.inputs, ...blur.outputs]) {
            expect(elementExists(`port-reorder-handle-${p.id}`)).toBe(false)
        }
    })
})

describe("subgraph wrapper — drag to reorder", () => {
    test("a port and its handle follow one row of pointer travel on a zoomed-out board", () => {
        const { wrapperId, slots } = mountWrapper([
            slot("i1", "In 1", "input"),
            slot("o1", "Out 1", "output"),
            slot("i2", "In 2", "input"),
            slot("i3", "In 3", "input"),
        ], 0.4)
        const handle = `port-reorder-handle-${wrapperId}-in-i1`
        const port = `port-${wrapperId}-${wrapperId}-in-i1`
        const start = getRect(handle)
        const portStart = getRect(port).y
        const pitch = rowPitch(wrapperId, "in-i1", "in-i2")
        expect(pitch).toBeGreaterThan(5)
        expect(pitch).toBeLessThan(12)

        const x = start.x + start.width / 2
        const y = start.y + start.height / 2
        pointerSequence([{ type: "down", x, y }, { type: "move", x, y: y + pitch }])
        const handleTravel = getRect(handle).y - start.y
        const portTravel = getRect(port).y - portStart
        pointerSequence([{ type: "up", x, y: y + pitch }])

        expect(slots().map(s => s.nodeId)).toEqual(["i2", "o1", "i1", "i3"])
        expect(handleTravel).toBeCloseTo(pitch, 1)
        expect(portTravel).toBeCloseTo(pitch, 1)
    })

    test("dragging an input handle down past one row commits the new order", () => {
        const { wrapperId, slots, paramChanges } = mountWrapper([
            slot("i1", "In 1", "input"),
            slot("i2", "In 2", "input"),
            slot("i3", "In 3", "input"),
        ])
        const handle = `port-reorder-handle-${wrapperId}-in-i1`
        const rowHeight = rowPitch(wrapperId, "in-i1", "in-i2")
        expect(rowHeight).toBeGreaterThan(0)   // liveness: the rows really are stacked

        // Exactly one row. The hook rounds dy/rowHeight, so the slot flips once
        // the pointer passes the halfway mark - 1.5 rows would be a TWO-slot
        // move, which is correct behaviour and a different assertion.
        expect(drag(handle, 0, rowHeight)).toBe(true)
        advanceFrames(3)

        expect(slots().map(s => s.nodeId)).toEqual(["i2", "i1", "i3"])
    })

    test("the whole drag is ONE undo entry", () => {
        const { wrapperId, paramChanges } = mountWrapper([
            slot("i1", "In 1", "input"),
            slot("i2", "In 2", "input"),
            slot("i3", "In 3", "input"),
        ])
        const handle = `port-reorder-handle-${wrapperId}-in-i1`
        const rowHeight = rowPitch(wrapperId, "in-i1", "in-i2")

        // Across TWO rows, so a naive implementation that commits per crossed
        // row would record two entries.
        expect(drag(handle, 0, Math.round(rowHeight * 2.5))).toBe(true)
        advanceFrames(3)

        const recorded = paramChanges().filter(c => !c.interim)
        expect(recorded.length).toBe(1)
    })

    test("half a row past the neighbour is enough; one and a half rows moves TWO", () => {
        // The rounding contract, pinned on purpose: a reorder that only
        // committed after a FULL row felt unresponsive, and one that committed
        // on the first pixel jitters. Round(dy / rowHeight) is the midpoint rule
        // every reorder list uses.
        const { wrapperId, slots } = mountWrapper([
            slot("i1", "In 1", "input"),
            slot("i2", "In 2", "input"),
            slot("i3", "In 3", "input"),
        ])
        const rowHeight = rowPitch(wrapperId, "in-i1", "in-i2")
        expect(drag(`port-reorder-handle-${wrapperId}-in-i1`, 0, Math.round(rowHeight * 1.5))).toBe(true)
        advanceFrames(3)
        expect(slots().map(s => s.nodeId)).toEqual(["i2", "i3", "i1"])
    })

    test("a drag that ends where it started commits nothing", () => {
        const { wrapperId, paramChanges } = mountWrapper([
            slot("i1", "In 1", "input"),
            slot("i2", "In 2", "input"),
        ])
        expect(drag(`port-reorder-handle-${wrapperId}-in-i1`, 0, 2)).toBe(true)
        advanceFrames(3)
        expect(paramChanges().filter(c => !c.interim).length).toBe(0)
    })

    test("dragging an OUTPUT handle reorders outputs and leaves inputs alone", () => {
        const { wrapperId, slots } = mountWrapper([
            slot("i1", "In 1", "input"),
            slot("o1", "Out 1", "output"),
            slot("i2", "In 2", "input"),
            slot("o2", "Out 2", "output"),
        ])
        const rowHeight = rowPitch(wrapperId, "out-o1", "out-o2")
        expect(drag(`port-reorder-handle-${wrapperId}-out-o1`, 0, rowHeight)).toBe(true)
        advanceFrames(3)

        expect(slots().filter(s => s.direction === "output").map(s => s.nodeId)).toEqual(["o2", "o1"])
        expect(slots().filter(s => s.direction === "input").map(s => s.nodeId)).toEqual(["i1", "i2"])
    })

    test("the committed action rebuilds the wrapper's ports, which is what repaints", () => {
        // The committed param is not the whole claim - the ports the board
        // draws are a DERIVED view (portSlotsToPorts -> node.inputs), so a
        // commit that never rebuilds them would read green on params and wrong
        // on the board.
        //
        // Driven through `applyGraphAction` rather than by re-measuring rects,
        // because that IS the production path and the test harness is not:
        // NodeGraphTestWrapper holds NodeGraph's own state and never round-trips
        // an emitted action back through the reducer, so nothing in the harness
        // rebuilds ports. Asserting rects here would test the harness's gap.
        const wrapper = createGraphNode({
            type: "subgraph",
            x: 0, y: 0,
            params: {
                portSlots: [slot("i1", "Alpha", "input"), slot("i2", "Beta", "input")],
                assetSlots: [],
            },
        })
        expect(wrapper.inputs.map(p => p.name)).toEqual(["Alpha", "Beta"])   // liveness

        const reordered = movePortSlot(
            (wrapper.params as { portSlots: Slot[] }).portSlots, "input", 0, 1,
        )
        const next = applyGraphAction(
            { nodes: [wrapper], connections: [] },
            { type: "paramChange", nodeId: wrapper.id, paramKey: "portSlots", value: reordered, interim: false },
        )
        const updated = next.nodes[0]
        expect(updated.inputs.map(p => p.name)).toEqual(["Beta", "Alpha"])
        // Port IDENTITY is the inner node's UUID, not the row - so a reorder
        // cannot orphan a wire.
        expect(updated.inputs.map(p => p.id)).toEqual([`${wrapper.id}-in-i2`, `${wrapper.id}-in-i1`])
    })
})

describe("subgraph wrapper — keyboard reorder", () => {
    test("focusing a handle and pressing ArrowDown moves the port down one row", () => {
        const { wrapperId, slots } = mountWrapper([
            slot("i1", "In 1", "input"),
            slot("i2", "In 2", "input"),
            slot("i3", "In 3", "input"),
        ])
        const handle = `port-reorder-handle-${wrapperId}-in-i1`
        expect(magerie.setFocusByTestId(handle)).toBe(true)   // liveness: it really is focusable
        pressKey("ArrowDown", "ArrowDown")
        advanceFrames(3)
        expect(slots().map(s => s.nodeId)).toEqual(["i2", "i1", "i3"])
    })

    test("ArrowUp moves it back", () => {
        const { wrapperId, slots } = mountWrapper([
            slot("i1", "In 1", "input"),
            slot("i2", "In 2", "input"),
        ])
        const handle = `port-reorder-handle-${wrapperId}-in-i2`
        expect(magerie.setFocusByTestId(handle)).toBe(true)
        pressKey("ArrowUp", "ArrowUp")
        advanceFrames(3)
        expect(slots().map(s => s.nodeId)).toEqual(["i2", "i1"])
    })

    test("ArrowUp at the top and ArrowDown at the bottom do nothing", () => {
        const { wrapperId, slots, paramChanges } = mountWrapper([
            slot("i1", "In 1", "input"),
            slot("i2", "In 2", "input"),
        ])
        expect(magerie.setFocusByTestId(`port-reorder-handle-${wrapperId}-in-i1`)).toBe(true)
        pressKey("ArrowUp", "ArrowUp")
        advanceFrames(2)
        expect(magerie.setFocusByTestId(`port-reorder-handle-${wrapperId}-in-i2`)).toBe(true)
        pressKey("ArrowDown", "ArrowDown")
        advanceFrames(2)
        expect(slots().map(s => s.nodeId)).toEqual(["i1", "i2"])
        expect(paramChanges().filter(c => !c.interim).length).toBe(0)
    })

    test("each key press is its own undo entry", () => {
        const { wrapperId, paramChanges } = mountWrapper([
            slot("i1", "In 1", "input"),
            slot("i2", "In 2", "input"),
            slot("i3", "In 3", "input"),
        ])
        expect(magerie.setFocusByTestId(`port-reorder-handle-${wrapperId}-in-i1`)).toBe(true)
        pressKey("ArrowDown", "ArrowDown")
        advanceFrames(2)
        pressKey("ArrowDown", "ArrowDown")
        advanceFrames(2)
        expect(paramChanges().filter(c => !c.interim).length).toBe(2)
    })
})

// Instances keep their OWN slots
//
// Found while auditing the workflow around the reorder. `commitSubgraph`
// reconciles EACH wrapper against its own previous slot state, and says so:
// "two instanceOf-linked wrappers can keep separate slot customizations even
// though they share the internal graph". The subgraph README states the same
// rule. But `NodeGraph.handleParamChange` echoes EVERY param write to every
// instanceOf node, so a rename or a reorder on the source overwrote each
// instance's whole array - three places documenting wrapper-local slots, and a
// fourth quietly making them global.
//
// It matters beyond tidiness: an output port's NAME is about to be a signal
// channel name, so two instances of one subgraph have to be able to publish
// different channels.

describe("subgraph wrapper — port slots are wrapper-local, even across instances", () => {
    function mountSourceAndInstance(): {
        srcId: string
        instId: string
        writes: () => string[]
    } {
        const slots = [slot("a", "A", "input"), slot("b", "B", "input")]
        const src = createGraphNode({ type: "subgraph", x: 60, y: 60, params: { portSlots: slots, assetSlots: [] } })
        const inst = createGraphNode({ type: "subgraph", x: 520, y: 60, params: { portSlots: slots, assetSlots: [] } })
        inst.instanceOf = src.id
        const writes: string[] = []
        mountTestHarness(
            <SettingsProvider>
                <ThemeProvider>
                    <NodeGraphTestWrapper
                        initialGraph={{ nodes: [src, inst], connections: [] }}
                        onAction={(a: NodeGraphAction) => {
                            if (a.type === "paramChange" && a.paramKey === "portSlots") {
                                writes.push(a.nodeId === src.id ? "src" : a.nodeId === inst.id ? "instance" : "other")
                            }
                        }}
                    />
                </ThemeProvider>
            </SettingsProvider>
        )
        advanceFrames(3)
        return { srcId: src.id, instId: inst.id, writes: () => writes }
    }

    test("reordering the SOURCE's ports does not write to the instance's slots", () => {
        const { srcId, writes } = mountSourceAndInstance()
        const handle = `port-reorder-handle-${srcId}-in-a`
        const pitch = rowPitch(srcId, "in-a", "in-b")
        expect(pitch).toBeGreaterThan(0)                 // liveness: rows are stacked
        expect(drag(handle, 0, pitch)).toBe(true)
        advanceFrames(3)

        // Liveness first: the reorder really happened...
        expect(writes().filter(w => w === "src").length).toBe(1)
        // ...and nothing was written to the instance.
        expect(writes().filter(w => w === "instance")).toEqual([])
    })

    test("the instance still renders its own order", () => {
        const { srcId, instId } = mountSourceAndInstance()
        const topBefore = getRect(`port-label-${instId}-in-a`).y
        expect(drag(`port-reorder-handle-${srcId}-in-a`, 0, rowPitch(srcId, "in-a", "in-b"))).toBe(true)
        advanceFrames(3)
        // "A" is still the instance's top row.
        expect(getRect(`port-label-${instId}-in-a`).y).toBe(topBefore)
    })
})

// The round trip: a reorder has to survive entering and leaving the subgraph
//
// This is the load-bearing one for anything that treats an output port's NAME
// as an identifier. `reconcileSubgraphSlots` rebuilds the array from the
// interior on every commit; it merges "existing order first, new slots
// appended", and that merge is the only thing standing between a user's order
// and the interior's Y-sorted default.

describe("subgraph wrapper — reorder and rename survive a subgraph commit", () => {
    /** Interior with three exported Number primitives feeding one consumer, so
     *  all three classify as INPUTS. Y positions are deliberately in the
     *  OPPOSITE order to the wrapper's, because the reconcile's default for a
     *  newly-discovered slot is interior Y - if the merge ever stopped
     *  preserving order, the result would be the Y order and this would fail. */
    function interiorWithThreeInputs(): { interior: Graph; ids: string[] } {
        const consumer = createGraphNode({ type: "blend", x: 400, y: 200 })
        const mk = (y: number) => {
            const n = createGraphNode({ type: "number", x: 0, y })
            n.exported = true
            return n
        }
        const a = mk(300), b = mk(200), c = mk(100)
        const wire = (from: typeof a, toPort: string) => ({
            id: `c-${from.id}`,
            fromNodeId: from.id, fromPortId: `${from.id}-out-value`,
            toNodeId: consumer.id, toPortId: toPort,
        })
        return {
            interior: {
                nodes: [a, b, c, consumer],
                connections: [
                    wire(a, consumer.inputs[0]?.id ?? "in-a"),
                    wire(b, consumer.inputs[1]?.id ?? "in-b"),
                    wire(c, consumer.inputs[2]?.id ?? "in-c"),
                ],
            },
            ids: [a.id, b.id, c.id],
        }
    }

    test("the user's order survives, and is NOT re-sorted by interior position", () => {
        const { interior, ids } = interiorWithThreeInputs()
        const [a, b, c] = ids
        const wrapper = createGraphNode({ type: "subgraph", x: 0, y: 0, params: { portSlots: [], assetSlots: [] } })
        const parent: Graph = { nodes: [wrapper], connections: [] }

        // First commit seeds the slots from the interior.
        const seeded = commitSubgraph(parent, wrapper.id, interior)
        const seededSlots = (seeded.nodes[0].params as { portSlots: Slot[] }).portSlots
        const seededOrder = seededSlots.map(s => s.nodeId)
        expect(seededSlots.length).toBe(3)

        // The user reorders: move whatever is first to last.
        const reordered = movePortSlot(seededSlots, "input", 0, 2) as Slot[]
        const userOrder = reordered.map(s => s.nodeId)
        expect(userOrder).not.toEqual(seededOrder)   // liveness: the move did something

        const afterEdit: Graph = {
            ...seeded,
            nodes: [{ ...seeded.nodes[0], params: { ...seeded.nodes[0].params, portSlots: reordered } }],
        }

        // Enter, change nothing, leave: commit runs again.
        const recommitted = commitSubgraph(afterEdit, wrapper.id, interior)
        const finalSlots = (recommitted.nodes[0].params as { portSlots: Slot[] }).portSlots
        expect(finalSlots.map(s => s.nodeId)).toEqual(userOrder)
        // ...and the ports the board draws follow it.
        expect(recommitted.nodes[0].inputs.map(p => p.id.replace(`${wrapper.id}-in-`, ""))).toEqual(userOrder)
    })

    test("PIN CHANGED 2026-09-16: a slot label written on its OWN is transient, by design", () => {
        // This case used to assert the opposite (a wrapper-local label edit
        // survived a commit), because `mergePort` preserved the wrapper-local
        // slot label. The cost showed on the signal branch: after renaming the
        // nodes inside a subgraph and coming back out, the wrapper's ports
        // still showed the old names, with nothing to say which was real.
        //
        // The rule now is ONE name (subgraph-one-name.test.tsx): the slot label
        // is DERIVED from the inner node, so writing it alone writes a cache
        // the next commit correctly overwrites. The real rename path is the
        // `renameSubgraphPort` action, which writes the inner node and does
        // survive; this file hands that case off.
        const { interior } = interiorWithThreeInputs()
        const wrapper = createGraphNode({ type: "subgraph", x: 0, y: 0, params: { portSlots: [], assetSlots: [] } })
        const seeded = commitSubgraph({ nodes: [wrapper], connections: [] }, wrapper.id, interior)
        const seededSlots = (seeded.nodes[0].params as { portSlots: Slot[] }).portSlots
        const innerLabel = seededSlots[0].label

        const renamed = seededSlots.map((s, i) => i === 0 ? { ...s, label: "Gain" } : s)
        const afterEdit: Graph = {
            ...seeded,
            nodes: [{ ...seeded.nodes[0], params: { ...seeded.nodes[0].params, portSlots: renamed } }],
        }
        const recommitted = commitSubgraph(afterEdit, wrapper.id, interior)
        const finalSlots = (recommitted.nodes[0].params as { portSlots: Slot[] }).portSlots
        expect(finalSlots[0].label).toBe(innerLabel)
        expect(recommitted.nodes[0].inputs[0].name).toBe(innerLabel)
    })

    test("a slot added inside later lands at the END, not in the middle of the user's order", () => {
        const { interior, ids } = interiorWithThreeInputs()
        const wrapper = createGraphNode({ type: "subgraph", x: 0, y: 0, params: { portSlots: [], assetSlots: [] } })
        const seeded = commitSubgraph({ nodes: [wrapper], connections: [] }, wrapper.id, interior)
        const seededSlots = (seeded.nodes[0].params as { portSlots: Slot[] }).portSlots
        const reordered = movePortSlot(seededSlots, "input", 0, 2) as Slot[]
        const afterEdit: Graph = {
            ...seeded,
            nodes: [{ ...seeded.nodes[0], params: { ...seeded.nodes[0].params, portSlots: reordered } }],
        }

        // A fourth exported input appears inside, positioned at the TOP in
        // interior Y - so a reconcile that re-sorted would put it first.
        const extra = createGraphNode({ type: "number", x: 0, y: -100 })
        extra.exported = true
        const consumerId = interior.nodes[3].id
        const grown: Graph = {
            nodes: [...interior.nodes, extra],
            connections: [
                ...interior.connections,
                { id: "c-extra", fromNodeId: extra.id, fromPortId: `${extra.id}-out-value`, toNodeId: consumerId, toPortId: "in-extra" },
            ],
        }
        const recommitted = commitSubgraph(afterEdit, wrapper.id, grown)
        const finalOrder = (recommitted.nodes[0].params as { portSlots: Slot[] }).portSlots.map(s => s.nodeId)
        expect(finalOrder.slice(0, 3)).toEqual(reordered.map(s => s.nodeId))
        expect(finalOrder[3]).toBe(extra.id)
    })
})
